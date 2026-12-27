#!/bin/bash
set -euo pipefail

VERSION="${1:-}"
NOTES="${2:-}"

if [ -z "$VERSION" ]; then
  echo '用法: npm run release -- 1.0.9 "本次更新说明"'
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
git push origin HEAD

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

gh release create "v$VERSION" --repo "$REPO" --target main --title "BongProject v$VERSION" --notes-file "$NOTES_FILE" "$PUBLIC_ZIP" "$PERSONAL_ZIP"
gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,assets --jq '{tag: .tagName, draft: .isDraft, assets: [.assets[] | {name, size}]}'
