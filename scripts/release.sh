#!/bin/bash
set -euo pipefail

VERSION="${1:-}"
NOTES="${2:-}"

if [ -z "$VERSION" ]; then
  echo '用法: npm run release -- 1.0.9 "本次更新说明"'
  echo '如本机代理（Shadowrocket）导致大包上传断流，可加 PAUSE_SHADOWROCKET_VPN=1：仅在上传阶段短暂断开并在结束后自动重连。'
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo '工作区有未提交改动，请先提交后再发布。'
  exit 1
fi

REPO="${GH_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"

npm version "$VERSION" --no-git-tag-version
npm run build:release:mac
git add package.json package-lock.json
git commit -m "chore: release v$VERSION"

PUBLIC_ZIP="dist-electron/BongProject-${VERSION}-arm64-mac.zip"
PERSONAL_ZIP="dist-electron/BongProject-${VERSION}-personal-arm64-mac.zip"
for f in "$PUBLIC_ZIP" "$PERSONAL_ZIP"; do
  if [ ! -s "$f" ]; then
    echo "缺少发布安装包: $f"
    exit 1
  fi
done

NOTES_FILE="$(mktemp -t bongproject-release-notes)"
trap 'rm -f "$NOTES_FILE"' EXIT

{
  if [ -n "$NOTES" ]; then
    printf '%s\n\n' "$NOTES"
  fi
  cat <<EOF
## 下载哪个包

| 文件 | 适用对象 |
|---|---|
| \`BongProject-${VERSION}-arm64-mac.zip\` | **公开版（大多数用户选这个）**：BongMaster 模块关闭，便签/任务/日程用内置本地存储，其余功能与自动更新完全相同 |
| \`BongProject-${VERSION}-personal-arm64-mac.zip\` | **个人完整版**：额外包含 BongMaster 模块（与 BongMaster 同步/导入、连接 BongMaster 数据库的便签/任务/日历） |

两个版本都支持 GitHub 在线更新（启动后及每 30 分钟自动检查，发现新版本推送系统通知并在右上角显示「更新」胶囊，点击后自动下载、校验签名、覆盖并重启，且各自只更新自己通道的包，不会互相覆盖）。

## 首次安装（macOS Apple Silicon，重要）

应用使用本机自签名证书（\`BongMaster Local\`）签名、未经 Apple 公证，直接用浏览器下载后双击可能提示「未验证开发者 / 无法检查是否包含恶意软件」。请在终端执行下面一行（把路径换成你下载到的 zip 路径），解压即不带隔离属性，直接可打开，后续在线更新不再弹此提示：

\`\`\`bash
sudo ditto -x -k ~/Downloads/BongProject-${VERSION}-arm64-mac.zip /Applications && xattr -dr com.apple.quarantine /Applications/BongProject.app && open /Applications/BongProject.app
\`\`\`

个人完整版首次安装请改用 \`BongProject-${VERSION}-personal-arm64-mac.zip\`。

---

EOF
  if [ -z "$NOTES" ]; then
    printf '## 变更记录\n\n'
    git log --oneline "$(git describe --tags --abbrev=0 HEAD 2>/dev/null || echo HEAD~1)"..HEAD 2>/dev/null || git log -10 --oneline
    printf '\n'
  fi
} > "$NOTES_FILE"

publish_remote() {
  git push origin HEAD
  gh release create "v$VERSION" --repo "$REPO" --target main --title "BongProject v$VERSION" --notes-file "$NOTES_FILE"
  gh release upload "v$VERSION" --repo "$REPO" --clobber "$PUBLIC_ZIP" "$PERSONAL_ZIP"
  python3 - "$REPO" "v$VERSION" "$PUBLIC_ZIP" "$PERSONAL_ZIP" <<'PY'
import json, os, subprocess, sys
repo, tag, *paths = sys.argv[1:]
out = subprocess.check_output(['gh', 'release', 'view', tag, '--repo', repo, '--json', 'tagName,isDraft,assets'], text=True)
info = json.loads(out)
remote = {a['name']: a['size'] for a in info['assets']}
for p in paths:
    name = os.path.basename(p)
    local_size = os.path.getsize(p)
    assert remote.get(name) == local_size, f'远端资产大小不一致或缺失: {name} remote={remote.get(name)} local={local_size}'
assert not info['isDraft'], 'release 仍是草稿'
print(json.dumps({'tag': info['tagName'], 'assets': [{'name': n, 'size': s} for n, s in remote.items()]}, ensure_ascii=False))
PY
}

if [ "${PAUSE_SHADOWROCKET_VPN:-0}" = "1" ] && command -v scutil >/dev/null 2>&1; then
  VPN_ID="$(scutil --nc list 2>/dev/null | grep 'Shadowrocket' | grep -oE '[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}' | head -1)"
  if [ -n "$VPN_ID" ]; then
    restore_vpn() { scutil --nc start "$VPN_ID" >/dev/null 2>&1 || true; }
    trap 'restore_vpn; rm -f "$NOTES_FILE"' EXIT INT TERM
    echo "[release] 上传期间暂停 Shadowrocket VPN ($VPN_ID)，完成后自动重连"
    scutil --nc stop "$VPN_ID"
    for _ in $(seq 1 30); do
      IFACE="$(route -n get github.com 2>/dev/null | awk '/interface:/{print $2}')"
      [ -n "$IFACE" ] && [ "${IFACE#utun}" = "$IFACE" ] && break
      sleep 0.5
    done
    dscacheutil -flushcache 2>/dev/null || true
    READY=0
    for _ in $(seq 1 40); do
      IFACE="$(route -n get github.com 2>/dev/null | awk '/interface:/{print $2}')"
      if [ -n "$IFACE" ] && [ "${IFACE#utun}" = "$IFACE" ] && git ls-remote origin HEAD >/dev/null 2>&1; then
        READY=1
        break
      fi
      sleep 1
    done
    if [ "$READY" != "1" ]; then
      echo '[release] 直连 GitHub 未就绪，已取消上传'
      exit 1
    fi
    publish_remote
    restore_vpn
    for _ in $(seq 1 30); do
      [ "$(scutil --nc status "$VPN_ID" 2>/dev/null | head -1)" = 'Connected' ] && break
      sleep 0.5
    done
    trap 'rm -f "$NOTES_FILE"' EXIT
    echo "[release] VPN 已恢复: $(scutil --nc status "$VPN_ID" 2>/dev/null | head -1)"
  else
    publish_remote
  fi
else
  publish_remote
fi
