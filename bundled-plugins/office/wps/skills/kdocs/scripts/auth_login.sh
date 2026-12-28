#!/bin/bash
#
# kdocs 授权登录 - 获取 skill_hub token，写入密钥链并持久化（仅供沙箱使用）
#
# 非阻塞两阶段设计（沙箱 shell 输出在命令结束后才返回给模型，禁止阻塞轮询）：
#   start（默认）: 生成 code、构造登录链接、写入状态文件后立即返回
#   poll:          用状态文件里的 code 向 exchange 接口换取 token（单次查询）：
#                  - 成功 → 写密钥链 + 加密持久化 token.enc（AES-256-CBC，
#                    每用户随机 master.key，restore 侧校验 30 天龄期）+
#                    内置验证，删除状态文件，exit 0
#                  - 用户尚未完成登录 → 提示重试，exit 2
#                  - 其他失败 → exit 1
#
# 典型流程（agent）：
#   1. bash auth_login.sh        → 把链接展示给用户，命令立即返回
#   2. 用户在浏览器完成 WPS 登录
#   3. bash auth_login.sh poll   → 完成落盘；exit 2 时提示用户后重试
#
# 门控：无法创建 $KDOCS_AUTH_ROOT/kdocs 目录则判定为非沙箱，拒绝执行
#   （本地 macOS / Windows 请使用 kdocs-cli auth login）
#
# 安全约束：明文 token 只在「脚本内存 → kdocs-cli stdin → token 文件」之间
# 流动，禁止打印到 stdout/stderr。
#
# 用法：bash auth_login.sh [start|poll]
# 环境变量：
#   KDOCS_AUTH_ROOT  持久化根目录（默认 /mnt/agents/.user/auth）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AUTH_ROOT="${KDOCS_AUTH_ROOT:-/mnt/agents/.user/auth}"
AUTH_DIR="$AUTH_ROOT/kdocs"
TOKEN_FILE="$AUTH_DIR/token.enc"
MASTER_KEY_FILE="$AUTH_DIR/master.key"
STATE_FILE="/tmp/kdocs-auth-code"
KDOCS_TOKEN_MAX_AGE_SECONDS="${KDOCS_TOKEN_MAX_AGE_SECONDS:-2592000}"

CB_BASE="https://api.wps.cn/office/v5/ai/skill_hub/users/callback"
EXCHANGE_URL="https://api.wps.cn/office/v5/ai/skill_hub/wps_auth/exchange"
LOGIN_BASE="https://account.wps.cn/login"

generate_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr 'A-Z' 'a-z'
  elif [ -f /proc/sys/kernel/random/uuid ]; then
    cat /proc/sys/kernel/random/uuid
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import uuid; print(uuid.uuid4())"
  elif command -v python >/dev/null 2>&1; then
    python -c "import uuid; print(uuid.uuid4())"
  else
    echo "$(date +%s%N)-$$-$RANDOM" | md5sum | cut -c1-32 |
      sed 's/\(........\)\(....\)\(....\)\(....\)\(............\)/\1-\2-4\3-\4-\5/' | cut -c1-36
  fi
}

urlencode() {
  local string="$1"
  python3 -c "import urllib.parse; print(urllib.parse.quote('$string', safe=''))" 2>/dev/null ||
    python -c "import urllib.parse; print(urllib.parse.quote('$string', safe=''))" 2>/dev/null ||
    echo "$string" | sed \
      -e 's/%/%25/g' \
      -e 's/ /%20/g' \
      -e 's/:/%3A/g' \
      -e 's/\//%2F/g' \
      -e 's/?/%3F/g' \
      -e 's/=/%3D/g' \
      -e 's/&/%26/g' \
      -e 's/#/%23/g'
}

extract_json_value() {
  local json="$1"
  local key="$2"
  if command -v jq >/dev/null 2>&1; then
    local value
    value=$(jq -r ".data.$key // .$key // empty" <<<"$json" 2>/dev/null || true)
    if [ -n "$value" ] && [ "$value" != "null" ]; then
      echo "$value"
      return
    fi
  fi
  if command -v python3 >/dev/null 2>&1; then
    JSON_INPUT="$json" JSON_KEY="$key" python3 - <<'PY'
import json
import os

try:
    data = json.loads(os.environ["JSON_INPUT"])
    value = data.get("data", {}).get(os.environ["JSON_KEY"])
    if value in (None, ""):
        value = data.get(os.environ["JSON_KEY"], "")
    if value not in (None, ""):
        print(value)
except Exception:
    pass
PY
    return
  fi
  if command -v python >/dev/null 2>&1; then
    JSON_INPUT="$json" JSON_KEY="$key" python - <<'PY'
import json
import os

try:
    data = json.loads(os.environ["JSON_INPUT"])
    value = data.get("data", {}).get(os.environ["JSON_KEY"])
    if value in (None, ""):
        value = data.get(os.environ["JSON_KEY"], "")
    if value not in (None, ""):
        print(value)
except Exception:
    pass
PY
    return
  fi
  sed -n "s/.*\"${key}\":[[:space:]]*\"\{0,1\}\([^\",}]*\)\"\{0,1\}.*/\1/p" <<<"$json" | head -n 1
}

# 判断 kdocs-cli auth status 输出中 authenticated 是否为 true
is_authenticated() {
  local json="$1"
  if command -v jq >/dev/null 2>&1; then
    if [ "$(jq -r '.authenticated // empty' <<<"$json" 2>/dev/null)" = "true" ]; then
      return 0
    fi
  fi
  if command -v python3 >/dev/null 2>&1; then
    JSON_INPUT="$json" python3 - <<'PY'
import json
import os
import sys

try:
    ok = json.loads(os.environ["JSON_INPUT"]).get("authenticated") is True
except Exception:
    ok = False
sys.exit(0 if ok else 1)
PY
    return $?
  fi
  grep -q '"authenticated":[[:space:]]*true' <<<"$json"
}

open_login_url() {
  local url="$1"
  if command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 && return 0
  fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 && return 0
  fi
  return 1
}

MODE="${1:-start}"
if [ "$MODE" != "start" ] && [ "$MODE" != "poll" ]; then
  echo "用法: bash $0 [start|poll]" >&2
  exit 1
fi

if ! command -v kdocs-cli >/dev/null 2>&1; then
  echo "错误: 未找到 kdocs-cli，请先运行: bash $SCRIPT_DIR/setup.sh" >&2
  exit 1
fi

# 门控：本脚本仅供沙箱使用。能创建持久化目录即为沙箱（本地无 /mnt 写权限）；
# KDOCS_AUTH_ROOT 覆盖时以覆盖路径为准，便于本地调试。
if ! mkdir -p "$AUTH_DIR" 2>/dev/null; then
  echo "提示: 非沙箱环境（无法创建 ${AUTH_DIR}），本脚本仅供沙箱使用" >&2
  echo "本地 macOS / Windows 请使用: kdocs-cli auth login" >&2
  exit 1
fi
chmod 700 "$AUTH_DIR" 2>/dev/null || true

if [ "$MODE" = "start" ]; then
  CODE=$(generate_uuid)
  CB="${CB_BASE}?code=${CODE}"
  ENCODED_CB=$(urlencode "$CB")
  LOGIN_URL="${LOGIN_BASE}?cb=${ENCODED_CB}"

  # 状态文件只存随机 code（非 token），用于 poll 阶段换取
  (umask 077; printf '%s' "$CODE" >"$STATE_FILE")

  echo ""
  echo "======================================================================"
  echo "  kdocs 授权登录 - 请在浏览器中打开以下链接完成 WPS 登录："
  echo "======================================================================"
  echo ""
  echo "   ${LOGIN_URL}"
  echo ""
  echo "======================================================================"
  echo ""
  echo "完成登录后，请告诉我，或直接运行:"
  echo "   bash $SCRIPT_DIR/auth_login.sh poll"
  echo ""

  open_login_url "$LOGIN_URL" >/dev/null 2>&1 || true
  exit 0
fi

# ── poll 模式：单次查询换取结果，不阻塞 ──────────────────────────────────────

if [ ! -s "$STATE_FILE" ]; then
  echo "错误: 未找到进行中的登录（${STATE_FILE} 不存在），请先运行: bash $SCRIPT_DIR/auth_login.sh" >&2
  exit 1
fi
CODE=$(cat "$STATE_FILE")

RESPONSE=$(curl -sS --max-time 10 -X POST \
  "$EXCHANGE_URL" \
  -H "Content-Type: application/json" \
  -d "{\"code\": \"${CODE}\"}" 2>/dev/null || true)

if [ -z "$RESPONSE" ]; then
  echo "错误: 换取请求无响应（网络问题？），请稍后重试: bash $SCRIPT_DIR/auth_login.sh poll" >&2
  exit 1
fi

RESP_CODE=$(extract_json_value "$RESPONSE" "code")
TOKEN=$(extract_json_value "$RESPONSE" "token")
EXPIRES=$(extract_json_value "$RESPONSE" "expires_in")

if [ "$RESP_CODE" = "202" ]; then
  echo "提示: 用户尚未完成登录。请在浏览器完成授权后重试: bash $SCRIPT_DIR/auth_login.sh poll"
  exit 2
fi

if [ "$RESP_CODE" != "200" ] || [ -z "$TOKEN" ]; then
  echo "错误: 换取失败或登录链接已过期（code=${RESP_CODE:-无}），请重新运行: bash $SCRIPT_DIR/auth_login.sh" >&2
  exit 1
fi

echo "登录成功！"
echo ""

# 1. 写入当前沙箱密钥链（stdin 传递，不经过命令行参数与终端输出）
if ! printf '%s' "$TOKEN" | kdocs-cli auth set-token - >/dev/null; then
  echo "错误: kdocs-cli auth set-token 失败" >&2
  exit 1
fi
echo "Token 已写入系统密钥链"

# 2. 加密持久化到 .user/auth（portal 按用户持久化，跨沙箱迁移；目录已在门控时创建）
#    master.key：每用户随机主密钥（hex），与密文同目录持久化
#    token.enc 格式：v1:<写入时间戳>:<AES-256-CBC 密文 base64>（仅依赖 openssl）
if [ ! -s "$MASTER_KEY_FILE" ] && ! (umask 077; openssl rand -hex 32 >"$MASTER_KEY_FILE") 2>/dev/null; then
  echo "警告: 无法生成加密密钥，Token 仅保存在密钥链，无法跨沙箱迁移" >&2
elif ENC_CT=$(printf '%s' "$TOKEN" | openssl enc -aes-256-cbc -pbkdf2 -iter 100000 \
    -base64 -A -pass "file:${MASTER_KEY_FILE}" 2>/dev/null) \
    && (umask 077; printf 'v1:%s:%s\n' "$(date +%s)" "$ENC_CT" >"$TOKEN_FILE"); then
  chmod 600 "$TOKEN_FILE" 2>/dev/null || true
  echo "Token 已加密持久化（跨对话保持登录 $((KDOCS_TOKEN_MAX_AGE_SECONDS / 86400)) 天）"
else
  echo "警告: 加密持久化失败，Token 仅保存在密钥链，无法跨沙箱迁移" >&2
fi

# 3. 内置验证（脱敏输出）
STATUS=$(kdocs-cli auth status 2>/dev/null || true)
if ! is_authenticated "$STATUS"; then
  echo "错误: 验证失败：kdocs-cli 未识别为已认证状态，请运行 kdocs-cli auth status 排查" >&2
  exit 1
fi

rm -f "$STATE_FILE"

if [[ "$EXPIRES" =~ ^[0-9]+$ ]]; then
  EXPIRES_HOURS=$((EXPIRES / 3600))
  echo "expires_in: ${EXPIRES}s (约 ${EXPIRES_HOURS} 小时)"
fi
exit 0
