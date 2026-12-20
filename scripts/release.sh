#!/bin/bash
set -euo pipefail

VERSION="${1:-}"
NOTES="${2:-}"

if [ -z "$VERSION" ]; then
  echo '用法: npm run release -- 1.0.0 "本次更新说明"'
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

ASSETS=()
for f in dist-electron/BongProject-"$VERSION"-arm64-mac.zip; do
  [ -f "$f" ] && ASSETS+=("$f")
done

if [ -n "$NOTES" ]; then
  gh release create "v$VERSION" --target main --title "BongProject v$VERSION" --notes "$NOTES" "${ASSETS[@]}"
else
  gh release create "v$VERSION" --target main --title "BongProject v$VERSION" --generate-notes "${ASSETS[@]}"
fi
