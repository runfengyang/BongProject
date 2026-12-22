# BongProject MCP

BongProject 的本地 MCP Server，直接复用应用现有数据库和服务层，覆盖项目、来源、资产、工作台、文献、便签、对话和 PDF/OCR。

- **62 个工具**
- **8 个资源模板**
- **2 个提示词**
- **stdio 传输**，适配 Kimi Code、Claude Desktop、Cursor 等 MCP 客户端

## 快速接入

项目已经包含两处 Kimi Code 项目级配置：

- `Project_mgmt/.kimi-code/mcp.json`：当前工作区根目录，供在 `Project_mgmt` 新建的会话使用。
- `BongProject/.kimi-code/mcp.json`：直接在 BongProject 目录新建会话时使用。

新建 Kimi Code 会话后执行 `/mcp` 应能看到 `bongproject`。工具默认按需加载，首次使用某个工具时再加载完整 schema。当前已打开的旧会话不会自动加载新配置。

其他 MCP 客户端可直接使用这个配置：

```json
{
  "mcpServers": {
    "bongproject": {
      "command": "/Volumes/file3/Projects/Project_mgmt/BongProject/scripts/bongproject-mcp",
      "cwd": "/Volumes/file3/Projects/Project_mgmt/BongProject",
      "toolTimeoutMs": 1800000
    }
  }
}
```

如果项目目录移动，需要同步修改 `.kimi-code/mcp.json` 和上面的绝对路径。

## 手动启动

```bash
npm run mcp
# 或
scripts/bongproject-mcp
```

stdio 服务启动后会把 stdout 留给 MCP 协议；日志只写 stderr。

检查服务：

```bash
scripts/bongproject-mcp --help
npm run check:mcp
```

`check:mcp` 会同时验证内存传输和真实 stdio 子进程。

## 数据位置

默认读取应用正在使用的数据：

| 数据 | 默认路径 |
| --- | --- |
| BongProject 用户数据 | `~/Library/Application Support/BongProject` |
| 项目数据库 | `~/Library/Application Support/BongProject/database.db` |
| BongMaster 数据库 | `~/Library/Application Support/bongmaster-vue/database.db` |
| PDF 引擎 | `pdf-engine/publish/BongPdfEngine` |
| OCR 模型 | 用户数据目录或 `pdf-engine/models` 中的 `.kpocr` |

命令行参数：

```text
--db PATH
--user-data-dir PATH
--bongmaster-db PATH
--pdf-engine PATH
--ocr-models PATH
```

对应环境变量：

```text
BONGPROJECT_DB
BONGPROJECT_USER_DATA
BONGMASTER_DB_PATH
BONG_PDF_ENGINE_BINARY
BONG_PDF_OCR_MODELS
```

## 工具组

| 领域 | 工具 |
| --- | --- |
| 项目 | `project_list` `project_get` `project_save` `project_explore` `project_focus` `project_import_bongmaster` `project_overview` |
| 来源 | `source_list` `source_add` `source_reconnect` `source_unlink` `source_refresh` `source_check` |
| 资产 | `asset_list` `asset_transfer` `asset_rename` `asset_compress` `asset_trash` `asset_undo` `asset_restore` `asset_pull` `asset_resolve_path` |
| 文件与工作台 | `file_resolve` `file_read` `file_write` `file_action` `open_external` `workbench_get` `workbench_save` |
| 书签 | `bookmark_list` `bookmark_save` `bookmark_delete` `bookmark_folder` |
| 顶刊检索 | `paper_search` `paper_get` `paper_library_stats` `paper_save_to_project` |
| 文献 | `literature_collections` `literature_list` `literature_get` `literature_save` `literature_delete` `literature_restore` `literature_import_bib` `literature_import_pdf` `literature_attach` `literature_resolve_attachment` |
| 便签 | `note_list` `note_get` `note_save` `note_delete` `note_restore` `note_categories` |
| 对话 | `chat_scan` `chat_list` `chat_get` `chat_update` `chat_resolve_file` |
| PDF/OCR | `pdf_status` `pdf_query` `pdf_edit` `pdf_open_editor` `pdf_convert` `pdf_merge` `pdf_ocr` `pdf_ocr_text` |

`pdf_open_editor` 接收 `projectId` 和 PDF 文件引用（`ref`），通过 BongProject 桌面应用的本地桥接在窗口内嵌的 Darkline 编辑器中打开该 PDF，AI 在后台调用后会弹出应用内编辑界面，由用户交互编辑并保存（保存时询问覆盖原文件或另存为副本）。应用未运行时返回错误，不会排队。

`open_external` 接收 `url` 和可选 `projectId`。HTTP(S) 链接优先进入指定项目或当前项目的工作台，返回 `target: "workbench"`；应用未运行、没有当前项目或本机桥接不可用时回退到 Google Chrome／系统默认浏览器，返回 `target: "external"`。请求不会排队，`mailto:` 始终交给系统。网页标签和收藏按项目隔离，Cookie/缓存使用工作台自己的共享浏览器会话，不读取系统 Chrome 配置。

书签工具操作项目工作台的书签栏（与从 Chrome/Edge 增量导入的书签合并保存在同一空间）：`bookmark_list` 列出书签和文件夹（含所属文件夹），`bookmark_save` 按 `url` 新建或按 `key`/`url` 修改名称、网址、所属文件夹（`folderId` 支持文件夹 ID 或名称，空字符串表示根级），`bookmark_delete` 按 `key` 或 `url` 删除书签，`bookmark_folder` 管理文件夹（`list`/`create`/`rename`/`delete`，删除文件夹时其中书签移到根级）。桌面应用运行时修改后书签栏会自动刷新。

文件工具统一使用工作台引用：

```json
{ "type": "asset", "assetId": 123 }
```

```json
{ "type": "literature", "itemId": 45 }
```

PDF 输出默认写回原目录的副本，也可传 `output`；不允许覆盖输入文件。

资产复制、移动、重命名、压缩、废纸篓操作会返回 `undo.token`，可调用 `asset_undo` 回退。该 token 只在当前 MCP 进程内有效。

## 资源

- `bongproject://projects`
- `bongproject://projects/{projectId}`
- `bongproject://projects/{projectId}/sources`
- `bongproject://projects/{projectId}/assets`
- `bongproject://projects/{projectId}/literature`
- `bongproject://projects/{projectId}/notes`
- `bongproject://projects/{projectId}/chats`
- `bongproject://projects/{projectId}/workbench`

## 提示词

- `project-briefing`：组装项目、来源、资产、文献、便签、对话上下文，可附加本次目标。
- `literature-review`：围绕指定主题生成文献综述提纲、分歧和检索问题。

## 安全

- MCP 进程与应用使用同一 SQLite 数据库；写操作会立即反映到应用。
- 删除类工具为软删除或移入系统废纸篓，可按工具说明恢复。
- `file_write` 和 PDF 编辑会修改/生成本机文件，客户端应保留审批规则。
- Kimi Code 的工具名格式为 `mcp__bongproject__<tool>`，可用 `mcp__bongproject__*` 配置权限。
- 项目级 stdio MCP 会在会话启动时执行本地命令，只应在可信工作区启用。

参考：[Kimi Code MCP 文档](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/mcp.html)
