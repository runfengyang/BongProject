#!/bin/bash
set -euo pipefail

VERSION="${1:-}"
NOTES="${2:-}"

if [ -z "$VERSION" ]; then
  echo '用法: npm run release -- 1.0.10 "本次更新说明"'
  echo '只构建并把公开版 zip 上传到 GitHub Releases；个人完整版用 npm run install:personal 在本地构建后直接替换安装。'
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo '工作区有未提交改动，请先提交后再发布。'
  exit 1
fi

export GIT_TERMINAL_PROMPT=0
REPO="${GH_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner </dev/null)}"

if [ "$(node -p "require('./package.json').version")" != "$VERSION" ]; then
  npm version "$VERSION" --no-git-tag-version
fi
npm run build:release:mac -- --variant=public
git add package.json package-lock.json
git diff --cached --quiet || git commit -m "chore: release v$VERSION"

PUBLIC_ZIP="dist-electron/BongProject-${VERSION}-arm64-mac.zip"
if [ ! -s "$PUBLIC_ZIP" ]; then
  echo "缺少发布安装包: $PUBLIC_ZIP"
  exit 1
fi

NOTES_FILE="$(mktemp -t bongproject-release-notes)"
trap 'rm -f "$NOTES_FILE"' EXIT
trap 'rm -f "$NOTES_FILE"; exit 130' INT TERM

{
  if [ -n "$NOTES" ]; then
    printf '%s\n\n' "$NOTES"
  else
    printf '## 变更记录\n\n'
    git log --oneline "$(git describe --tags --abbrev=0 HEAD 2>/dev/null || echo HEAD~1)"..HEAD 2>/dev/null || git log -10 --oneline
    printf '\n\n'
  fi
  cat <<EOF
## 安装包说明

\`BongProject-${VERSION}-arm64-mac.zip\` 是 **macOS Apple Silicon 公开版**：便签、任务、提醒、日历、习惯打卡全部使用应用内置的本地数据库（无 BongMaster 同步耦合），其余功能与在线更新能力完整。支持 GitHub 在线更新（自动检查 + 系统通知推送 + 右上角「更新」胶囊，点击后自动下载、校验签名、覆盖并重启）。

## 首次安装（重要：避免「未验证开发者 / 恶意软件」拦截）

安装包使用自签名证书（\`BongMaster Local\`）签名、未经 Apple 公证。用浏览器下载 zip 后，请在「终端」执行下面一行：

\`\`\`bash
sudo ditto -x -k ~/Downloads/BongProject-${VERSION}-arm64-mac.zip /Applications && xattr -dr com.apple.quarantine /Applications/BongProject.app && open /Applications/BongProject.app
\`\`\`

- 请不要直接从 zip 里双击 \`.app\`（会触发 macOS App Translocation 只读沙盒）。
- 新电脑首次使用录屏（截图）或麦克风时，macOS 会按系统规定要求授权一次；以后应用内在线更新会保持相同路径与同一签名证书，不会再弹「恶意软件」拦截，也不会重复要求授权。
EOF
} > "$NOTES_FILE"

git push origin HEAD < /dev/null

if gh release view "v$VERSION" --repo "$REPO" --json tagName >/dev/null 2>&1 </dev/null; then
  echo "Release v$VERSION 已存在，复用并更新资产"
else
  gh release create "v$VERSION" --repo "$REPO" --target main --title "BongProject v$VERSION" --notes-file "$NOTES_FILE" < /dev/null
fi

python3 "$PWD/scripts/github-upload-asset.py" "$REPO" "v$VERSION" "$PUBLIC_ZIP"
gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,assets --jq '{tag: .tagName, draft: .isDraft, assets: [.assets[] | {name, size}]}' < /dev/null
