---
name: kimi-ppt
description: 创建、编辑与预览 PPT（.pptx）演示文稿。新建幻灯片、把文档或大纲做成 PPT、修改现有 PPT 文字、导出页面图片检查排版时使用。
---

# PPT 制作与精修

本插件使用本地工具链生成与修改真实 `.pptx` 文件，全程离线可用。交付物必须是 `.pptx` 文件，不要把 `.md`、`.html` 或脚本文件当成 PPT 交付。

## 运行环境（绝对路径，直接照抄使用）

- Python 解释器：`__PYTHON__`
- MCP 脚本：`__MCP_SCRIPT__`
- 插件目录：`__PLUGIN_DIR__`
- 本地渲染器：`__SLIDES_BIN__`

工具由 MCP 服务器 `kimi-ppt` 提供（`ppt_create` / `ppt_outline` / `ppt_edit` / `ppt_render`）。如果当前会话开启 codemode，在 `execute` 中调用这些 MCP 工具；如果工具列表里暂时看不到它们，直接用下面的命令行方式调用（效果完全一致，最稳）：

```bash
# 方式 A：stdin 传 JSON（推荐，内容长或含引号时用 heredoc）
__PYTHON__ __MCP_SCRIPT__ --dir "__PLUGIN_DIR__" --call ppt_create <<'JSON'
{ "output": "/abs/out.pptx", "title": "标题", "slides": [ ... ] }
JSON

# 方式 B：--json 传单行参数
__PYTHON__ __MCP_SCRIPT__ --dir "__PLUGIN_DIR__" --call ppt_outline --json '{"path":"/abs/out.pptx"}'
```

以上命令已自动找到本地渲染器，无需手动传 `--slides-bin`。优先直接调用 MCP 工具；工具列表里没看到 MCP 工具时用上面任一 CLI 方式即可。

## 四种工具与参数

### 1. 新建 PPT：`ppt_create`
输入：
- `output`（必填）：绝对路径 `.pptx`。
- `title`：文档标题元数据。
- `theme`（可选）：`{ "primary": "#1F4E79", "accent": "#2E86DE", "bg": "#FFFFFF", "text": "#1F2328", "muted": "#5B6470", "soft": "#EEF3FA", "font": "PingFang SC" }`。
- `slides`（必填）：页面数组，第一页默认封面。每页支持字段：
  - `layout`：`title`（封面）、`section`（章节页）、`content`（要点页，默认）、`two_col`（左右双栏）、`table`（表格页）、`image`（图片页）、`quote`（金句/引用页）。
  - 通用字段：`title`、`subtitle`、`lead`（标题下引导句）、`takeaway`（底部要点框文字）、`notes`（演讲者备注）。
  - `title`：`subtitle`。
  - `section`：`title`、`subtitle`、`num`（章节序号如 `"01"`）。
  - `content`：`bullets`（数组，元素为字符串或 `{"text":"...", "level":0|1|2, "bold":true}`，支持多级要点）。
  - `two_col`：`left` 与 `right`（字符串数组，或 `{"title":"栏标题","bullets":[...]}`）。
  - `table`：`headers`（表头数组）、`rows`（二维数组）、`col_widths`（可选列宽比例数组，如 `[2,1,1]`）。
  - `image`：`image`（本地图片绝对路径）、`bullets`（可选左侧要点）、`caption`（图注）。图片必须真实存在，不要拉伸。
  - `quote`：`quote`（或 `text`）、`source`（出处）。

### 2. 修改现有 PPT：先 `ppt_outline` 再 `ppt_edit`
1. 先调 `ppt_outline`（参数 `{"path":"/abs/a.pptx"}`，可选 `slide` 指定页码）拿到每段文字的稳定地址 `s1#p0` 和特殊部件提醒。
2. 再调 `ppt_edit`：`{"path":"/abs/a.pptx", "ops":[{"id":"s1#p0","text":"新标题"}]}`，或按页查找替换 `{"slide":2,"find":"旧词","replace":"新词"}`（注意 `find` 替换必须同时给 `slide` 页码；要跨页全改就用多个 `id` 操作各写一条）。`dry_run:true` 可先空跑预览。
3. 这套 surgical 编辑逐字节保留未改动部件（think-cell、内嵌工作簿、字体、批注不丢），编辑后自带结构校验；除非用户明确要求重建，不要直接用 `ppt_create` 覆盖用户原文件。

### 3. 视觉验收：`ppt_render`
生成或修改后调 `ppt_render`（`{"path":"/abs/out.pptx","pages":"all"}`），返回 PNG 路径列表。用图像查看能力逐张（或先拼缩略图）检查：文字是否溢出/重叠、中文是否正常显示、配色是否统一、图表是否清晰，有问题就修改后重新渲染，至少保证无明显溢出再交付。

## 设计与内容规范

1. 动手前先读 `skills/kimi-ppt/reference/slides_categories.md`，并按场景阅读 `reference/slides_categories/` 下对应文档（路径基于 `__PLUGIN_DIR__`）。根据场景选配色与版式，不要所有 PPT 都套同一个蓝色模板。
2. 每页一个核心观点，标题直接写结论或主题；一页要点控制在 3–6 条，单条尽量不超过两行，避免整段长文塞满页面。
3. 报告/论文/学术类 PPT 多用数据表、对比栏、真实截图或图来说明，少堆空泛口号；语言具体、自然，避免「赋能、闭环、抓手、不言而喻」等套话。
4. 交付时给出 `.pptx` 的完整路径、页数，并如实说明是否已通过截图检查（若本机无渲染工具则如实说明未自动截图）。
