#!/bin/bash
#
# kdocs 登录态恢复 - 从加密的持久化 token 文件恢复到系统密钥链
#
# 场景：新沙箱会话开始 / 换沙箱后首次使用 kdocs-cli 前执行（幂等）。
#   0. 门控：$KDOCS_AUTH_ROOT/kdocs 目录不存在 → 区分「沙箱但从未登录」
#      与「非沙箱」给出提示，退出 0（不阻塞会话）
#   1. 密钥链已认证 → 直接返回
#   2. 未认证且 token.enc 存在 → 校验龄期（默认 30 天）→ 解密后经 stdin
#      恢复到密钥链并验证；过期/损坏则删除文件并提示重新登录
#   3. 目录存在但文件不存在 → 提示运行 auth_login.sh，退出 0
#
# 安全约束：明文 token 只在「token.enc 解密 → kdocs-cli stdin」之间流动，
# 禁止打印到 stdout/stderr。
#
# 用法：bash auth_restore.sh
# 环境变量：
#   KDOCS_AUTH_ROOT  持久化根目录（默认 /mnt/agents/.user/auth）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AUTH_ROOT="${KDOCS_AUTH_ROOT:-/mnt/agents/.user/auth}"
AUTH_DIR="$AUTH_ROOT/kdocs"
TOKEN_FILE="$AUTH_DIR/token.enc"
MASTER_KEY_FILE="$AUTH_DIR/master.key"
KDOCS_TOKEN_MAX_AGE_SECONDS="${KDOCS_TOKEN_MAX_AGE_SECONDS:-2592000}"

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

# 门控：本脚本仅供沙箱使用。kdocs 持久化目录存在才需要恢复；
# 目录不存在时区分「沙箱但从未登录」与「非沙箱」给出不同提示。
if [ ! -d "$AUTH_DIR" ]; then
  if [ -d "$AUTH_ROOT" ]; then
    echo "提示: 沙箱环境，但 kdocs 尚未登录过（${AUTH_DIR} 不存在）"
    echo "请运行: bash $SCRIPT_DIR/auth_login.sh"
  else
    echo "提示: 非沙箱环境（${AUTH_ROOT} 不存在），跳过恢复"
    echo "本地未登录时请使用: kdocs-cli auth login"
  fi
  exit 0
fi

if ! command -v kdocs-cli >/dev/null 2>&1; then
  echo "警告: 未找到 kdocs-cli，请先运行: bash $SCRIPT_DIR/setup.sh"
  exit 0
fi

STATUS=$(kdocs-cli auth status 2>/dev/null || true)
if is_authenticated "$STATUS"; then
  echo "kdocs 已登录（密钥链），无需恢复"
  exit 0
fi

if [ ! -s "$TOKEN_FILE" ]; then
  echo "提示: kdocs 未登录，且未找到持久化 token（${TOKEN_FILE}）"
  echo "请运行: bash $SCRIPT_DIR/auth_login.sh"
  exit 0
fi

echo "检测到持久化 token，正在解密恢复..."
IFS=':' read -r ENC_VER ENC_TS ENC_CT <"$TOKEN_FILE"
if [ "$ENC_VER" != "v1" ] || [[ ! "$ENC_TS" =~ ^[0-9]+$ ]] || [ -z "$ENC_CT" ]; then
  echo "提示: ${TOKEN_FILE} 格式不受支持或已损坏" >&2
  rm -f "$TOKEN_FILE" "$MASTER_KEY_FILE"
  echo "请运行: bash $SCRIPT_DIR/auth_login.sh 重新登录"
  exit 0
fi

ENC_AGE=$(( $(date +%s) - ENC_TS ))
if [ "$ENC_AGE" -gt "$KDOCS_TOKEN_MAX_AGE_SECONDS" ]; then
  echo "提示: 持久化 token 已保存 $((ENC_AGE / 86400)) 天，超过 $((KDOCS_TOKEN_MAX_AGE_SECONDS / 86400)) 天上限"
  rm -f "$TOKEN_FILE" "$MASTER_KEY_FILE"
  echo "请运行: bash $SCRIPT_DIR/auth_login.sh 重新登录"
  exit 0
fi

if [ ! -s "$MASTER_KEY_FILE" ]; then
  echo "提示: ${MASTER_KEY_FILE} 缺失，无法解密持久化 token" >&2
  rm -f "$TOKEN_FILE"
  echo "请运行: bash $SCRIPT_DIR/auth_login.sh 重新登录"
  exit 0
fi

# AES-256-CBC 解密（仅依赖 openssl）
TOKEN=""
TOKEN=$(printf '%s' "$ENC_CT" | openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
  -base64 -A -pass "file:${MASTER_KEY_FILE}" 2>/dev/null) || TOKEN=""

if [ -z "$TOKEN" ]; then
  echo "提示: 解密失败（文件可能已损坏）" >&2
  rm -f "$TOKEN_FILE" "$MASTER_KEY_FILE"
  echo "请运行: bash $SCRIPT_DIR/auth_login.sh 重新登录"
  exit 0
fi

if ! printf '%s' "$TOKEN" | kdocs-cli auth set-token - >/dev/null; then
  echo "错误: kdocs-cli auth set-token 失败" >&2
  exit 1
fi

STATUS=$(kdocs-cli auth status 2>/dev/null || true)
if is_authenticated "$STATUS"; then
  echo "kdocs 登录态已从持久化 token 恢复"
  exit 0
fi

echo "错误: 恢复后仍未通过认证验证，持久化 token 可能已过期" >&2
echo "请运行: bash $SCRIPT_DIR/auth_login.sh 重新登录" >&2
exit 1
