# BongProject 项目总览与资产工作台 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for inline execution. Track steps with checkboxes. User already chose A + all-project overview and requested execution.

**Goal:** 交付一个可运行的 BongProject macOS 应用，从所有项目直接进入选定项目的多来源资产工作台。

**Architecture:** Electron main → scoped preload IPC → Vue 3 / Vue Router (hash) / Pinia; SQLite 只存项目、来源、文件元数据。可选单向导入 BongMaster 名称、简介、状态；不给 BongMaster 写数据。

**Tech Stack:** Reuse BongMaster's Electron 41, Vite 8, Vue 3.5, Pinia 3, Vue Router 4, better-sqlite3 and its CSS.

**Spec:** 最新确认：只有「所有项目概览」和「资产工作台」；视觉参考 `prototypes/assets.html`，底层复用 `/Users/yangrunfeng/BongMaster-Vue/src/styles/bongmaster.css`。

## Global Constraints

- 不做研究案卷、周期、便签或日历联动。保留旧原型文件作参考，不打包进应用。
- 不搬动、复制、删除文件；不哈希、不读文件内容做索引，不跟随目录内符号链接。仅索引用户通过系统选择器选中的位置。
- 不改 BongMaster 项目、应用或数据库。主动导入使用只读连接；重复导入不覆盖本机项目修改。
- 新项目无既有测试，验证以可重复的本地临时目录断言和实机操作进行；不建测试框架。工作区不是 Git 仓库，不建分支或提交。

## Review Focus

- 根目录拔出后索引保留；重新选定原目录或迁移位置后继续使用相对引用。
- 文件删除与目录离线可区分；部分扫描不误标缺失。
- 符号链接不能跳出已授权来源；解除关联不碰原件。
- 重启后保留项目和来源；从 BongMaster 重复导入不重复、不覆盖。
- 搜索、来源筛选、分页与选择不因同名文件混淆，窄窗口可键盘滚动表格。

## Task 1: Persist projects and index user-selected sources

**Files:** `electron/services/database-service.js`, `electron/services/asset-service.js`, `electron/main.js`, `electron/preload.js`, `package.json`.

- [x] 临时断言：创建项目；挂接目录（`paper.md`、`data.csv`、外指 symlink）；索引 2 条；移动目录后两条仍存在且有效状态为 `offline`；重连并移除一个原件后状态为 `missing`；移除来源后原文件尚在；只读项目导入两次仅添加一次。
- [x] 用 `new DatabaseService(dbPath)`、`new AssetService(database)` 提供 `listProjects/saveProject/importProjects`、`getWorkspace/listAssets/link/refresh/reconnect/unlink/resolveAsset`，保持来源 ID 和相对路径；所有原生交互经主进程系统选择器。
- [x] 在 Electron ABI 下跑回临时断言，逐项通过。

## Task 2: Ship the two approved views

**Files:** `src/App.vue`, `src/router/index.js`, `src/stores/project-store.js`, `src/views/ProjectOverviewView.vue`, `src/views/AssetWorkspaceView.vue`, `src/components/ProjectDialog.vue`, `src/styles/bongmaster.css`, `src/styles/workspace.css`, `src/main.js`, `index.html`, `vite.config.js`.

- [x] 在 `#/` 提供分状态的项目总览、项目搜索、创建编辑和资产统计；点项目进 `#/projects/:id`。
- [x] 在资产页实现来源列表、支持搜索和分类过滤的语义文件表、原件详情及刷新/重连/打开/预览/Finder 定位。复用实际 BongMaster CSS 及主题选择。
- [x] `npm run build` 与 `codesign --verify --deep --strict` 通过。已启动打包应用，在隔离测试库验证总览可进入双来源工作台并显示原件详情；实目录断言覆盖筛选、离线、重连和存储恢复。`npm run check:storage` 可重复验证基础索引。
