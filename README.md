# BongProject

把项目、文件资产、文献库、便签、任务日程、LaTeX 写作和 AI 对话放进同一个窗口的本地工作台。数据保存在你自己的电脑上。

## 功能

- **项目概况**：按状态分组管理项目（进行中 / 探索中 / 已完成），支持焦点项目、置顶与分屏双页面。
- **文件资产**：把本机目录或单个文件挂接为项目来源，树形浏览、拼音/条件搜索、拖拽整理、复制移动、重命名、压缩、废纸篓恢复、收藏夹与标签页分身。
- **工作台**：多标签打开文件、代码、PDF、网页和内置浏览器，支持收藏夹栏（可手动导入 Chrome / Edge 收藏）、分屏与侧边聊天。
- **LaTeX / TeXCraft**：内置源码 + PDF 预览编辑器，本机 MacTeX `latexmk` 编译（无 MacTeX 时自动回退内置 WASM 引擎），本地评论与修改建议（suggestion）、引用/标签跳转、可选 Overleaf 同步。
- **文献库**：分类、标签、元数据与附件管理、BibTeX 导入、PDF 阅读与标注、嵌入 PDF 编辑器。
- **便签**：Markdown 编辑 / 分屏预览、长文分块虚拟滚动、分类归档、图片粘贴与预览、导出 PDF。
- **任务与日程**：项目任务、提醒、子任务、附件与日历视图。
- **AI 对话（OpenCode 内核）**：内置 OpenCode 运行时，支持自定义 Provider（API Key、Base URL、模型、上下文长度、思考档位、OAuth 登录）、权限档位、微信 Emoji 会话标记、侧边聊天、Codex 会话导入、自动技能学习与整理、技能/MCP 挂载。
- **Paper Watch**：顶刊论文检索、关注作者、推荐与追踪。
- **投稿进展**：投稿记录、投稿门户状态追踪与自定义链接。
- **PDF / OCR / 截图**：内置 PDF 引擎、OCR、Darkline 编辑器，以及带标注工具栏的屏幕区域截图（`⌘⇧X`）。

## 下载与安装（macOS Apple Silicon）

前往 [GitHub Releases](https://github.com/runfengyang/BongProject/releases) 下载 `BongProject-<版本>-arm64-mac.zip`（**公开版**）。公开版不启用 BongMaster 模块：便签、任务、提醒、日历全部使用应用内置的本地数据库；OpenCode AI 对话、LaTeX、文献库、Paper Watch、投稿进展、PDF 编辑、截图标注等其余功能完整。

本仓库另有**个人完整版**（额外启用 BongMaster 模块：项目同步/导入、连接 BongMaster 数据库的便签/任务/日历）。除 **BongMaster 模块**外，个人版与公开版的功能完全一致。个人版不上传到 GitHub，由作者在本地构建后直接替换安装。

### 首次安装（重要：绕过 Gatekeeper「未验证开发者」提示）

安装包使用自签名证书（`BongMaster Local`）签名，未经 Apple 公证。用浏览器下载 zip 后直接双击解压打开，macOS 可能拦截。下载后在「终端」执行一行命令即可干净解压并打开（`ditto` 解压不会给 `.app` 附加 quarantine 属性）：

```bash
sudo ditto -x -k ~/Downloads/BongProject-<版本>-arm64-mac.zip /Applications && xattr -dr com.apple.quarantine /Applications/BongProject.app && open /Applications/BongProject.app
```

> 新电脑首次使用录屏、麦克风等系统权限时，macOS 会要求授权一次；只要应用路径（`/Applications/BongProject.app`）和签名证书不变，之后更新不会再重复要求授权。不要从 zip 里直接双击运行 `.app`（会进入 App Translocation 只读沙盒路径）。

## 更新方式

- **公开版（GitHub 在线更新）**：启动后约 1.5–8 秒检查一次，之后每 30 分钟自动检查 [Releases](https://github.com/runfengyang/BongProject/releases) 最新版本。检测到新版本时系统推送一条 macOS 原生通知（点击打开更新面板），同时窗口右上角出现「更新」胶囊。点「下载并更新」后自动下载、解压、`codesign` 签名校验、覆盖原路径并重启。若代理共享出口 IP 的 GitHub API 未认证额度用尽（返回 403），会自动切换到 Releases 网页跳转 + Atom Feed 通道检测与下载，更新不受影响。
- **个人完整版（本地直接替换更新）**：作者发版时不把个人包上传线上，个人版也不做线上更新推送；更新时在源码目录运行 `npm run install:personal`（自动构建 personal zip、预检签名并直接替换 `/Applications/BongProject.app`、自动重启），或对已有 zip 运行 `npm run install:personal -- --zip <zip路径>`。
- 两个版本都支持菜单栏「帮助 → 从本地安装包更新…」（或更新面板底部「本地 zip 更新…」）手动选 zip 覆盖更新。更新全程在原应用路径完成并去除 quarantine，签名校验失败会自动回滚或拒绝安装。

## 从源码开发

环境要求：macOS（Apple Silicon）、Node.js 22+。

```bash
npm install
npm run dev          # 前端 Vite 开发服务器
npm run dev:desktop  # 构建前端并用 Electron 启动
```

### 打包

内置运行时目录（`vendor/`、`ocr-runtime/`、`voice-runtime/`、`pdf-engine/publish/` 等）已在 `.gitignore` 中忽略，打包前需要在本机准备齐全（下载/安装脚本见 `scripts/fetch-*.mjs`、`scripts/setup-magic-scraper.mjs`、`package.json` 中的 `build:engine` / `build:paper-watch` 等命令；目录清单见 `package.json` 的 `build.extraResources`）。官方 Release 压缩包已内置全部运行时，普通用户无需自己打包。

```bash
# 本地个人完整版（macOS dir，启用 BongMaster 模块）
npm run build

# 构建个人完整版 zip 并直接替换安装到 /Applications/BongProject.app（不上传线上）
npm run install:personal
# 已有个人 zip 时直接安装（可加 -- --app <目标.app>）
npm run install:personal -- --zip dist-electron/BongProject-<版本>-personal-arm64-mac.zip

# 构建 zip（公开版 / 个人版 / 两者）
node scripts/build-release.mjs --variant=public
node scripts/build-release.mjs --variant=personal
npm run build:release:mac

# 发布公开版到 GitHub Releases（只上传公开 zip；要求工作区已提交干净）
npm run release -- 1.0.10 "本次更新说明"
```

`releaseMode = "opencode"`（主进程）与 `VITE_BONGPROJECT_OPENCODE_ONLY=1`（渲染层）控制 BongMaster 模块开关；`package.json` 的 `kimiKernel` 控制 Kimi 内核（默认关闭，统一使用 OpenCode）。更多架构与发布细节见 [`AGENTS.md`](./AGENTS.md)。

## 第三方组件

见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。

## 许可

[MIT](./LICENSE)
