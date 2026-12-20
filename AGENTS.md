# BongProject Development & Release Notes

BongProject is a local-first Electron + Vue 3 (Vite, Pinia, better-sqlite3) workbench for projects, files/assets, workbench tabs, literature, notes, tasks/calendar, OpenCode conversations, and Paper Watch.

## Two build variants (do not mix them)

| | Personal full build (local use) | Public release build (GitHub Release) |
|---|---|---|
| Purpose | Day-to-day build on this machine | What users download from GitHub |
| AI UI | Kimi + OpenCode, with mode switch | **OpenCode only** (Kimi UI/settings/mode switch hidden) |
| BongMaster | Full sync / import / notes / tasks / calendars | **Sync and import disabled** |
| Auto-update | Disabled (`reason: 'personal-build'`) | Enabled (GitHub latest release) |
| Flag | `OPENCODE_ONLY = false`; `package.json` has no `releaseMode` | `OPENCODE_ONLY = true`, `package.json.releaseMode = "opencode"` |
| Build command | `npm run build:vite` then `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir` | `npm run build:release:mac` |

Keep the installed personal app and the release artifact separate. Never replace `/Applications/BongProject.app` with the release zip unless intentionally testing the public build; the personal app is built from the same source with the full feature set and included runtimes.

Important: `npm run build:release:mac` leaves `dist/` compiled with `VITE_BONGPROJECT_OPENCODE_ONLY=1` (OpenCode-only renderer). Before building the personal `--mac dir` app after a release build, always re-run plain `npm run build:vite` (without the env flag); otherwise the "personal" app ships the release renderer (no Kimi UI / mode switch). Check `dist/renderer/assets/index-*.js` contains `KimiSettingsDialog-` in its `__vite__mapDeps` list to confirm a personal renderer build.

### How the release gate works

- Renderer: `src/utils/release-mode.js` exports `OPENCODE_ONLY = import.meta.env.VITE_BONGPROJECT_OPENCODE_ONLY === '1'`. Vite inlines this at build time. It is used in:
  - `src/views/AiChatView.vue`: forces `chatMode = 'opencode'`, hides Kimi status badge, refresh scan button, mode toggle, jump marks, Kimi kernel menu, and Kimi settings dialog; `KimiSettingsDialog` is lazy-loaded only when not release.
  - `src/views/ProjectOverviewView.vue`: hides the BongMaster sync button and no-ops `syncProjects()`.
- Main process: `electron/main.js` `opencodeOnlyMode()` returns true when `BONGPROJECT_OPENCODE_ONLY=1` or `package.json.releaseMode === 'opencode'`. It:
  - forces chat kernel mode to `opencode` (`readChatKernelMode`, `kimi:setMode`);
  - skips BongMaster project sync in `saveProjectWithSync`, `setProjectFocusWithSync`, `promoteProject`, and skips `bongmaster.ensureProjectTags`;
  - rejects `project:importBongMaster` and `project:syncBongMaster`;
  - disables update check/download (`update:check` returns `reason: 'personal-build'`).
- Do not use Vite `define` in `vite.config.js` for this: Vue SFC templates/scripts did not pick it up reliably in the current setup. Use `import.meta.env.VITE_BONGPROJECT_OPENCODE_ONLY`.

## Release build & package.json warning

`npm run build:release:mac` runs `scripts/build-release.mjs`, which:

1. runs `VITE_BONGPROJECT_OPENCODE_ONLY=1 npm run build:vite`;
2. runs `electron-builder --mac zip --arm64 -c.extraMetadata.releaseMode=opencode --publish never`;
3. **restores `package.json` from an in-memory backup in `finally`**.

`electron-builder` rewrites the project's `package.json` in place when `-c.extraMetadata` is passed on the CLI (this once wiped `scripts`, `devDependencies`, and `build`). If you run electron-builder manually with `-c.extraMetadata`, back up `package.json` first and restore it. Prefer `scripts/build-release.mjs` or `npm run release`.

Bundled runtime resources are intentionally git-ignored and must exist locally for packaging: `vendor/opencode-runtime`, `vendor/paper-watch`, `vendor/deepseek-harness-runtime` (optional local), `ocr-runtime`, `voice-runtime`, `pdf-engine/publish`. They are listed in `package.json.build.extraResources`.

## Release flow

- Repo: `https://github.com/runfengyang/BongProject` (owner `runfengyang`, default branch `main`).
- `scripts/release.sh` / `npm run release -- 1.0.0 "notes"`:
  - requires a clean working tree;
  - `npm version <ver> --no-git-tag-version`, builds the release zip via `npm run build:release:mac`, commits `package.json`/`package-lock.json`, pushes `main`;
  - `gh release create v<ver> --target main --title "BongProject v<ver>" ... dist-electron/BongProject-<ver>-arm64-mac.zip`.
- Release asset naming matters: the updater expects `BongProject-<version>-arm64-mac.zip` (or `*-mac.zip.partNN` parts). Do not rename the zip.
- Published placeholders/unfinished drafts: check `gh release view vX.Y.Z` before trusting; uploads take time (~90s for ~400 MB).

## Auto-update logic

Files:

- `electron/services/update-service.js`
  - `checkForUpdates({ force })`: `GET https://api.github.com/repos/runfengyang/BongProject/releases/latest` (Accept `application/vnd.github+json`, 20s timeout). Caches results for 60s unless forced. Compares `tag_name` with `app.getVersion()` using semver-like comparison.
  - Asset selection: first `/arm64.*\.zip$/i` excluding `.blockmap`, `.yml`, `.partNN`, else `/-mac\.zip$/i`, else `-mac.zip.partNN` parts. Returns `{ available, currentVersion, latestVersion, releaseUrl, notes, publishedAt, asset|parts, packaged, platform }` or `reason: 'no-release'` / `error`.
  - `downloadAndInstall(sender)`: macOS + packaged only; streams asset to a temp dir, sends `update:progress` on the sender (`downloading` percent, `installing`, `error`); downloads parts with retries if split; runs a detached `install.sh` that waits for the old process to exit, unzips with `ditto`, replaces the app bundle at `../..` from the executable path, removes quarantine, reopens the app; then `app.quit()` after ~1.2s.
- `electron/main.js`
  - `update:check` (force boolean) → guarded by `opencodeOnlyMode()`: personal build returns `{ available: false, disabled: true, reason: 'personal-build', ... }`; release build calls updater.
  - `update:version` → `app.getVersion()`.
  - `update:download` → validated sender, calls updater (release build only).
  - Help menu includes `检查更新…` → `triggerUpdateCheck()` focuses/creates the window and sends `update:open` to the renderer.
- `electron/preload.js`: exposes `getAppVersion()`, `checkForUpdates(force)`, `downloadUpdate()`, `onUpdateProgress(cb)`, `onUpdateOpen(cb)`.
- `src/components/UpdateButton.vue` (mounted globally in `App.vue` inside `.bp-update-anchor`, fixed top-right):
  - Hidden unless a newer release is available, a download/install is in progress, or the panel was opened manually.
  - On mount reads version, subscribes to `update:progress` + `update:open`, runs a check after 1.5s and every 30 minutes; menu event opens panel and force-checks.
  - Pill text: `更新` / `下载中 N%` / `正在解压` / `正在安装`; panel shows version, notes, `下载更新` and `查看 Release`; no-release/personal-build/error states are displayed.
- Initial v1.0.0 release: `https://github.com/runfengyang/BongProject/releases/tag/v1.0.0`, asset `BongProject-1.0.0-arm64-mac.zip`.

If you bump the update endpoint/owner, update `REPO_OWNER` / `REPO_NAME` in `update-service.js` and the release docs together.

## Other recent behaviors

- Asset folder index auto-refresh: `asset:getDirectory` accepts `options.refresh`; when true it awaits `AssetService.refreshDirectory(projectId, sourceId, path)` before reading rows. This reindexes only the immediate children of that folder (files/folders via lstat, marks missing entries absent, removes stale entries, updates source state) — not the full source. `AssetWorkspaceView.vue` `loadDirectory({ refresh = true })` passes `refresh: true` on normal navigation/activation; mutation/refresh flows pass `refresh: false`. The toolbar refresh button and blank-area context menu `刷新索引` item were removed; `⌘R` / `F5` still invoke `refresh()` for a full source rescan, and local-folder context menu `刷新` remains for raw local paths.
  - Performance note: queries must keep using index-friendly path ranges (`directRangeCondition` / `subtreeRangeCondition`: `path >= 'rel/' AND path < 'rel0'` plus the direct-child `instr(substr(path, n), '/') = 0` filter). Never filter direct children with only `substr()`/`instr()` on `path` — on the 1.38M-asset source `Projects-invest_platform` that scans every row (~2.2 s per folder). Root-level (`relative === ''`) direct children use a covering-index scan on `(source_id, path)` to get ids then fetch by id (`directChildrenQuery`). `refreshDirectory` computes stale ids against the same range/covering scan and updates by id.
  - Workbench folder tabs (`type: 'dir'` / `'local'`) are handled in `WorkbenchView.vue`/`WorkbenchFileView.vue`. Asset-interface zoom (`⌘+`/`⌘-`/`⌘0`/Ctrl-wheel, persisted as `bongproject:asset-zoom`) applies only to the file-list body (`.bp-finder-list-body` in `AssetWorkspaceView.vue`), not the sidebar/tabbar/footer; marquee and column-resize math still divide by `assetZoom`. Workbench clone pane keys are isolated from the main pane in `src/stores/workbench-store.js` (`cloneStates` has its own `files/active/history/cursor`).
- Long markdown notes: `MarkdownPreviewPane.vue` switches to chunked virtualized rendering when `isLongMarkdown(content)` (`src/utils/markdown.js`, threshold `LONG_MARKDOWN_CHARS = 50000`). `prepareMarkdownChunks` lexes the whole document once with `marked.lexer` (so link defs/block boundaries stay intact), splits at top-level block/heading boundaries (~12k chars per chunk) and `renderMarkdownChunk` renders+sanitizes only chunks near the viewport (`.md-chunk` placeholders keep estimated/measured heights; buffer of 1 chunk above / 2 below rendered; scroll anchoring preserves the visible chunk). Editable preview is disabled for chunked notes with a hint (`chunked && editable`), so preview mode is read-only for long docs; edits happen in 编辑/分屏 (textarea). `NotesView.vue` also truncates list-preview input to 2000 chars. Undo in chat (`kimi.undo()` in `kimi-live-store.js`) returns `restoredText` via `withdrawnUserText(turn)` (`utils/kimi-live-transcript.mjs`) and `KimiComposer.restoreText` puts the withdrawn message back into the composer (Kimi Code undo behavior); `scripts/check-chat.js` asserts it.
- Notes sidebar collapse: `NotesView.vue` has a `.np-rail-toggle` pill on the sidebar border (same pattern as the AI chat rail toggle); collapsed state persisted in `localStorage` `bongproject:notes-sidebar-collapsed` (and in per-note UI state `sidebarCollapsed`), sidebar width animates to 0 + `inert`, editor gets 24px left margin.
- Workbench tab context menu: right-clicking a `.wb-chrome-tab` (`openTabMenu` in `WorkbenchView.vue`) opens `.wb-tab-menu` (`bp-cmenu`, fixed positioned, closes on outside click/Esc). Main-pane tabs offer「在右侧分身中打开」→ `parallelView.openInCloneWorkbench(file)` (injected from `ProjectWorkspaceView`; creates/switches the right clone to workbench and opens the file there; falls back to `workbenchStore.open(projectId, file, 'clone')` when no provider). Clone-pane tabs offer「在主工作台打开」→ `workbenchStore.open(projectId, file, 'main')`. Asset tabs (`file.type === 'asset'`) also offer「在资产界面中显示」: `requestAssetFocus(projectId, assetId)` (`src/utils/asset-focus.mjs`) + `bp:asset-focus` window event + `router.push` to the assets section; `AssetWorkspaceView.vue` consumes the pending focus on activation/event (`resolvePendingFocus` → `api.getAsset` → navigate to the file's source/parent folder → `applyPendingFocusSelection` selects the row (`a:<assetId>`), raises `visibleLimit` to all when the file is past the first page, and scrolls it into view). Every tab menu ends with「关闭标签」→ `closeFile(key)` (also closes the native browser view for web tabs).
- Left rail blank-area context menu: `ProjectWorkspaceView.onRailBlankContextMenu` dispatches `bp:open-navbar-menu` with `{x,y}`; `App.vue` `openNavbarMenuFromRail` opens `.bp-rail-float-menu` (same `bp-cmenu bp-nav-float-menu` skin and `navFloatMenuModel` data as the floating button: 项目概况 + recent projects + running/error/done statuses), positioned with `avoidMenuOverWebview`; closes on Esc/outside pointerdown/route change/blur/resize. Right-click on a rail icon still opens the clone menu (`openRailMenu`).
- OpenCode provider list (`OpenCodeKernelService.listIntegrations`) marks `kimi-code-plan-global` / `kimi-code-plan-cn` as preferred so Kimi appears in the "添加内置 Provider" list without searching; the other Kimi/Moonshot entries (`moonshotai`, `moonshotai-cn`) are still searchable.
- Project mounted-directory context in OpenCode chats: new drafts carry `projectId` (`startDraft` in `src/stores/kimi-live-store.js`, passed from `AiChatView.vue`), and `kimi:session:create` in `electron/main.js` calls `projectSessionContext(projectId, cwd)` after creating an OpenCode session. When the project has 2+ existing directory sources it injects a per-session OpenCode instruction entry (`bongproject-project-context` via `OpenCodeKernelService.setInstructionEntry` → `PUT /api/experimental/session/{id}/instructions/entries/{key}`), which OpenCode renders into that session's system prompt as `<context key="bongproject-project-context">`. It is a creation-time snapshot, project-scoped (only that project's `sources`), and does not touch global `opencode.json`. The Kimi kernel has no equivalent per-session instruction API, so injection only applies to OpenCode sessions. `npm run check:opencode-kernel` asserts the instruction entry reaches the model request.
- Floating project button is its own transparent child window so it can sit/drag over native web views (a DOM button can never be above a `WebContentsView`):
  - `electron/services/nav-float-window.js` `NavFloatWindow`: frameless transparent `BrowserWindow` with `parent: mainWindow`, `showInactive()`, bounds kept in main-window content coordinates (ratio persisted in `userData/nav-float.json`), listens to main window resize/move/fullscreen/show; IPC `nav-float:resize|dragMove|dragEnd|click|contextmenu` from the child, sends `nav-float:state` back, and sends `app:nav-float-click` / `app:nav-float-action` to the main renderer.
  - `electron/nav-float.html` + `electron/nav-float-preload.js` (`window.navFloat`): button UI copied from the old DOM `.bp-nav-float` styles (hover animations, running ring, done/error badge), drag via `screenX/screenY` IPC, click/contextmenu.
  - Right-click menu: rendered inside the same child window (DOM `.bp-overview-menu.bp-cmenu.bp-nav-float-menu` copied into `electron/nav-float.html`, same look as the old menu: 项目概况 icon row + recent projects + running/error/done statuses with muted meta, name fade mask). On `nav-float:contextmenu` the child shows the menu (button stays visible), measures it, sends `nav-float:menuOpen { width, height, items }`; the main process expands the child window to the union of the button and the menu (clamped to the main window content area, 20px padding) and sends `nav-float:menuLayout { open, button, menu }` for positioning. Item click sends `nav-float:menuAction` → `closeMenu` (window restored to button bounds) → `app:nav-float-action` (`home`/`recent`/`status`) to `App.vue`. Clicking in the main window / main window blur / Escape / resize sends `app:nav-float:closemenu` → `closeMenu`. A native `Menu.popup` was tried first and looked wrong (default macOS menu styling) — keep the DOM menu.
  - Menu hover highlight: the child window is `focusable: false`, so macOS never delivers mousemove and CSS `:hover` does not follow the cursor. While the menu is open, `NavFloatWindow` polls `screen.getCursorScreenPoint()` every 30ms (`pollHover`), hit-tests the menu item rects, and sends `nav-float:hover { index }`; the child toggles `.is-hover` on that button (CSS also keeps `:hover`). Menu items re-render from `nav-float:state` (`App.vue` `navFloatState.menu`, built from recent projects/status computed values), so an open menu reflects recent-project/status changes.
  - `App.vue` keeps `navFloatState` watcher → `window.electronAPI.updateNavFloat(state)` (`app:nav-float:update` in `main.js`, forwarded only from the main frame); the DOM `.bp-nav-float` button was removed; the old `nativeWebviewSuspended` approach is gone.
- Browser favorites import is now multi-browser: `ChromeImportService` is constructed twice in `electron/main.js` (`browserImports = { chrome, edge }`, `browser: 'edge'` uses `EDGE_ROOT` = `~/Library/Application Support/Microsoft Edge`, `edge-import.json`, labels 收藏夹栏/其他收藏夹/移动设备收藏夹). IPC renamed to `browser:import:{state,browserState,profiles,import,pick,revealApp,sync,clear,permission}` (preload `browser.imports.*`, event `browser:import:state`); `mergeImportStates` feeds `browser.import:state` (single browser keeps its root labels, both imported prefixes roots with `Chrome · ` / `Edge · `). `BrowserSettingsDialog.vue` has Chrome/Edge tabs in 收藏夹与导入. `scripts/check-chrome-import.js` covers Edge profiles/import/HTML export/merge. Quota settings Sub2API fields show hints for copying `auth_token` / `refresh_token` from the Sub2API console Local Storage (F12 → Application → Local Storage).
- Chrome bookmark import: `electron/services/chrome-import-service.js` reads Chrome's `Bookmarks`/`Preferences` when Full Disk Access is granted, and also parses Chrome-exported Netscape bookmark HTML (`parseBookmarkHtml`, `importFromFile` accepts a Bookmarks file or `.html` export via "手动选择 Bookmarks 或书签 HTML"). This avoids the Full Disk Access dead-end.
- `THIRD_PARTY_NOTICES.md` covers Kimi UI adaptation, OpenCode runtime (2.6.4), whisper.cpp; keep it in sync with bundled runtimes.

- OpenCode provider OAuth login (e.g. OpenAI "Sign in with ChatGPT"): `OpenCodeSettingsDialog.vue` lists `methods` with `type: 'oauth'` from `/api/integration` and calls `window.electronAPI.opencode.connectOAuth(id, methodID)`; main process (`opencode:connectOAuth`) calls `OpenCodeKernelService.connectIntegrationOAuth` → `POST /api/integration/:id/connect/oauth`, then opens `attempt.url` with `shell.openExternal` (if it throws, the attempt carries `openError` and the dialog shows a hint). The dialog polls `opencode:oauthStatus` every ~1.5s until `status === 'complete'` (`failed`/`expired` show an error), can paste a callback URL/code via `opencode:oauthComplete` (`POST .../connect/oauth/:attemptID/complete`, body `{ code }`), and cancels via `opencode:oauthCancel` (`DELETE .../connect/oauth/:attemptID`) on 取消登录 / dialog close / switching provider. After success it refreshes status and models. Do not intercept `shell.openExternal` in the main process while QA-testing OAuth — it must open the system browser.

## Local QA conventions

- Use an isolated profile: `npx electron . --user-data-dir=/tmp/bp-xxx --remote-debugging-port=9224` (or built app binary with the same flags), never CDP against the user's running app.
- No test framework is configured; scripts under `scripts/check-*.js` are run via `ELECTRON_RUN_AS_NODE=1 electron <script>` or `npm run check:*`. Do not modify the user's real BongMaster DB; copy it for tests.
