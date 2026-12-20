# BongProject

把项目、文件资产、文献库、便签、任务日程和 AI 对话放进同一个窗口的本地工作台。所有数据都保存在自己的电脑里。

## 功能

- **项目概况**：按状态分组管理项目，汇总进行中 / 焦点 / 久未更新项目，显示当前焦点的进度、任务和 Token 用量。
- **文件资产**：把本机目录或单个文件挂接为项目来源，树形浏览、搜索、拖拽整理、复制、移动、重命名、压缩和废纸篓恢复；每次进入文件夹都会静默刷新当前目录索引。
- **工作台**：多标签打开文件、网页和浏览器，内置网页浏览器支持收藏夹（可合并 Chrome 收藏）、阅读。支持分屏与侧边聊天。
- **文献库**：按分类管理文献条目，记录元数据、笔记和附件，支持 PDF 阅读与标注。
- **便签**：Markdown 编辑 / 分屏预览，分类、归档、图片粘贴与预览，支持撤回删除。
- **任务与日程**：项目任务、提醒、日历视图，本地存储。
- **AI 对话**：集成 OpenCode，支持自定义 Provider（Base URL、模型、上下文长度、思考档位等），支持项目内会话列表、侧边聊天、分叉对话、文件改动查看。
- **Paper Watch**：顶刊论文检索、推荐与追踪。
- **PDF / OCR**：内置 PDF 引擎与 OCR 工具链，支持合并、拆分、转换、OCR 等操作。

## 系统要求

- macOS（Apple Silicon）
- Node.js 22+

## 开发

```bash
npm install
npm run dev          # 前端开发服务器
npm run dev:desktop  # 构建前端并用 Electron 启动
```

## 打包

```bash
npm run build        # 本地完整版（macOS dir）
npm run build:release:mac  # 发布版（仅 OpenCode AI 界面，macOS zip）
```

发布版（GitHub Release）与个人完整版相互独立：发布版只包含 OpenCode 对话界面，不包含 Kimi 界面与 BongMaster 同步功能，并启用自动更新检查；个人完整版不会参与自动更新。

## 更新逻辑

- 仅公开的 Release 版启用自动更新：启动 1.5 秒后检查一次，之后每 30 分钟检查一次；检测到新版本时右上角出现「更新」胶囊，展开后可查看更新说明、下载并自动替换重启。
- 菜单栏「帮助 → 检查更新…」可手动检查并打开更新面板。
- 更新源为 GitHub Releases（`runfengyang/BongProject`）的最新 release，下载资产名需为 `BongProject-<版本>-arm64-mac.zip`（或分卷 `.partNN`）。
- 个人完整版不参与自动更新。
- 发布流程、`releaseMode=opencode` 打包开关、`package.json` 被 electron-builder 改写等注意事项见根目录 `AGENTS.md`。

## 第三方组件

见 `THIRD_PARTY_NOTICES.md`。

## 许可

MIT
