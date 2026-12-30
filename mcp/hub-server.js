#!/usr/bin/env node
// 主页「大总管 AI」专属 MCP 服务器：只写在大总管 workspace 的 mcp.servers['hub-tools']，项目会话不会加载。
// 独立运行在 ELECTRON_RUN_AS_NODE=1 下，通过 hub-tools.sock 桥接调用主进程的实时服务（插件内核状态、重载、MCP 重连等）。
const os = require('node:os')
const path = require('node:path')
const { z } = require('zod')
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { requestHubBridge } = require('../electron/services/hub-bridge-service')

function resolveUserData() {
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--user-data-dir') return path.resolve(argv[i + 1] || '')
    if (argv[i].startsWith('--user-data-dir=')) return path.resolve(argv[i].slice('--user-data-dir='.length))
  }
  return path.resolve(process.env.BONGPROJECT_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'BongProject'))
}

const userData = resolveUserData()
const ok = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] })
const fail = error => ({ content: [{ type: 'text', text: `错误：${String(error?.message || error)}` }], isError: true })

function createHubMcpServer() {
  const server = new McpServer({ name: 'bongproject-hub-tools', version: '1.0.0' })
  const tool = (name, description, inputSchema, action, { readOnly = false, destructive = false, timeoutMs = 60000 } = {}) => {
    server.registerTool(name, {
      title: name,
      description,
      inputSchema: inputSchema || {},
      annotations: { readOnlyHint: readOnly, destructiveHint: destructive, openWorldHint: false }
    }, async args => {
      try { return ok(await requestHubBridge(userData, action, args || {}, { timeoutMs })) }
      catch (error) { return fail(error) }
    })
  }

  // ---- 只读：查看各页面信息 ----
  tool('hub_overview', '主页「大总管」管理总览：一次返回插件（含就绪状态与失败原因）、连接器、工具集权限、已学技能、资料库统计、我的 AI 统计及提醒概况（planner）。提醒/日历/任务明细与增删改请用 hub_reminder_* / hub_calendar_* / hub_task_*。', {}, 'hub_overview', { readOnly: true })
  tool('hub_plugin_list', '列出主页 AI 已配置的 OpenCode 插件及其真实状态（ready、icon 当前图标、postinstall 二进制安装结果、MCP 连接状态与错误原因）；传 marketQuery 可同时搜索 npm 插件市场。', {
    marketQuery: z.string().optional().describe('可选：要搜索的插件市场关键词')
  }, 'hub_plugin_list', { readOnly: true })
  tool('hub_skill_list', '列出主页 AI 当前安装的技能（普通技能 + 主页学到的技能）及启用状态、来源、描述。', {}, 'hub_skill_list', { readOnly: true })
  tool('hub_skill_market', '搜索技能市场目录，返回可安装技能的 id、名称、描述、分类，供 hub_skill_install 使用。', {
    query: z.string().optional().describe('搜索关键词，可留空看热门'),
    limit: z.number().int().min(1).max(80).optional().describe('返回条数，默认 30')
  }, 'hub_skill_market', { readOnly: true, timeoutMs: 90000 })
  tool('hub_connector_list', '列出主页 AI 的连接器（MCP）：内置、自定义以及插件自带的 MCP，包含启用状态、连接状态（connected/failed 等）和错误信息。', {}, 'hub_connector_list', { readOnly: true })
  tool('hub_toolset_list', '查看主页 AI 工具集权限档位（default/allow/ask/deny；只影响大总管，不影响项目 AI）。', {}, 'hub_toolset_list', { readOnly: true })
  tool('hub_library_list', '查询主页「资料库」：主界面 AI 对话产出的文件（artifact）与用户上传的文件（upload），支持关键词搜索和分页。', {
    kind: z.enum(['all', 'artifact', 'upload']).optional().describe('产物 artifact / 上传文件 upload / 全部 all，默认 all'),
    query: z.string().optional().describe('按文件名、路径或来源对话标题过滤'),
    limit: z.number().int().min(1).max(120).optional(),
    offset: z.number().int().min(0).optional()
  }, 'hub_library_list', { readOnly: true })
  tool('hub_ai_profile', '查看「我的 AI」页面信息：陪伴天数、对话次数、连续活跃天数、已学技能数、学习与复盘热力图、成长日志（journal）、学到的技能列表和 Token 用量统计。', {}, 'hub_ai_profile', { readOnly: true })

  // ---- 插件管理 ----
  tool('hub_plugin_install', '为「主页 AI」安装 OpenCode 插件（npm 包名如 officekit-opencode，或本地插件绝对路径）。写入大总管专属插件配置并自动补跑 postinstall 二进制下载脚本、重连 MCP（不影响项目 AI）。', {
    spec: z.string().min(1).describe('npm 包名（可带版本，如 xxx@latest）或本地插件目录/入口绝对路径')
  }, 'hub_plugin_install', { timeoutMs: 100000 })
  tool('hub_plugin_uninstall', '卸载主页 AI 的指定 OpenCode 插件（只从大总管插件配置移除，不动项目配置）。', {
    packageName: z.string().min(1).describe('插件包名')
  }, 'hub_plugin_uninstall', { destructive: true })
  tool('hub_plugin_set_enabled', '启用或停用主页 AI 的指定插件（只影响大总管，不影响项目 AI）。', {
    packageName: z.string().min(1),
    enabled: z.boolean()
  }, 'hub_plugin_set_enabled', { timeoutMs: 90000 })
  tool('hub_plugin_repair', '修复主页插件：重跑 postinstall 安装脚本并检查插件加载与 MCP 状态（仅当插件模块缺失/失败或安装脚本新修复时才重载配置，不会重开健康的 MCP）；返回最新就绪状态与失败原因。', {
    packageName: z.string().min(1).describe('插件包名')
  }, 'hub_plugin_repair', { timeoutMs: 120000 })
  tool('hub_plugin_set_icon', '设置或恢复主页 AI 插件的图标（立即在插件卡片、对话框 + 菜单、输入框胶囊与消息气泡中生效并持久化保存）。', {
    packageName: z.string().min(1).describe('插件包名、displayName/label 或名称（先用 hub_plugin_list 查询）'),
    icon: z.string().describe('图标值：预设 key（pdf/excel/word/ppt/outlook/wps/generic）、一个 emoji（如 🚀）、本机图片绝对路径（png/jpg/svg/webp/gif，≤512KB，自动转 data URL）或 data:image/...;base64 字符串；传空字符串 "" 恢复默认图标')
  }, 'hub_plugin_set_icon')

  // ---- 技能管理 ----
  tool('hub_skill_install', '从技能市场安装技能到主页技能库（先用 hub_skill_market 找到 id，再把 id 传到这里）。安装后主页会话可用，项目 AI 不会获得。', {
    skillId: z.string().min(1).describe('技能市场返回的技能 id 或名称')
  }, 'hub_skill_install', { timeoutMs: 120000 })
  tool('hub_skill_set_enabled', '启用或停用主页 AI 的技能（kind=hub 为普通/市场技能，kind=learning 为主页学到的技能）。', {
    id: z.string().min(1).describe('技能目录 id（不是显示名称，先用 hub_skill_list 查看）'),
    kind: z.enum(['hub', 'learning']).optional().describe('默认 hub'),
    enabled: z.boolean()
  }, 'hub_skill_set_enabled')
  tool('hub_skill_delete', '删除主页 AI 的指定技能（kind=learning 删除学到的技能并记录墓碑防止 Hermes 重新导入复活；只删主页目录，不影响项目学到的技能）。', {
    id: z.string().min(1).describe('技能目录 id'),
    kind: z.enum(['hub', 'learning']).optional()
  }, 'hub_skill_delete', { destructive: true, timeoutMs: 90000 })
  tool('hub_skill_edit', '编辑主页已安装技能的描述或正文（SKILL.md）。改 description 或提供新正文 content，修改只作用于主页技能目录并立即重载。', {
    id: z.string().min(1).describe('技能目录 id'),
    kind: z.enum(['hub', 'learning']).optional(),
    description: z.string().optional().describe('新的 frontmatter description（可选）'),
    content: z.string().optional().describe('新的正文 Markdown（不含 frontmatter 时自动保留原有 frontmatter；可选）')
  }, 'hub_skill_edit')

  // ---- 连接器（MCP）管理 ----
  tool('hub_connector_save', '新增或修改主页 AI 的自定义 MCP 连接器（本地 stdio command 或远程 url），只写在大总管 workspace 配置，不影响项目 AI。', {
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,48}$/).describe('连接器名称（字母数字开头，可含 - _）'),
    type: z.enum(['local', 'remote']).describe('local 本地命令 / remote 远程 http(s)'),
    command: z.array(z.string()).optional().describe('type=local 时的启动命令数组，如 ["npx","-y","xxx-mcp"]'),
    url: z.string().optional().describe('type=remote 时的 http(s) 地址'),
    environment: z.record(z.string(), z.string()).optional().describe('local 环境变量键值对'),
    headers: z.record(z.string(), z.string()).optional().describe('remote 请求头键值对'),
    enabled: z.boolean().optional().describe('是否启用，默认 true')
  }, 'hub_connector_save', { timeoutMs: 90000 })
  tool('hub_connector_remove', '删除主页 AI 的自定义 MCP 连接器（内置和插件自带连接器不能删除，只能停用）。', {
    name: z.string().min(1)
  }, 'hub_connector_remove', { destructive: true })
  tool('hub_connector_set_enabled', '启用/停用或连接/断开主页 AI 的连接器（内置、自定义、插件自带的 MCP 均可；插件自带连接器通过运行时连接/断开来控制）。', {
    name: z.string().min(1),
    enabled: z.boolean()
  }, 'hub_connector_set_enabled', { timeoutMs: 90000 })

  // ---- 工具集权限 ----
  tool('hub_toolset_set_permission', '设置主页 AI 某组工具集权限（只影响大总管会话，不影响项目 AI）：shell 终端 / edit 文件修改 / read 读取 / search 检索 / webfetch 网页 / websearch 搜索 / task 子任务 / question 提问。', {
    id: z.enum(['shell', 'edit', 'read', 'search', 'webfetch', 'websearch', 'task', 'question']),
    effect: z.enum(['default', 'allow', 'ask', 'deny']).describe('default 跟随权限模式 / allow 允许 / ask 询问 / deny 拒绝')
  }, 'hub_toolset_set_permission', { timeoutMs: 90000 })

  // ---- 我的 AI / 学习与记忆 / 资料库 ----
  tool('hub_learning_set_enabled', '开启或关闭主页 AI 的自动学习（回合后复盘写技能/记忆）。', {
    enabled: z.boolean()
  }, 'hub_learning_set_enabled')
  tool('hub_skill_consolidate', '立即整理主页学到的技能库（curator：备份、合并同类、压缩超长描述与正文），返回整理结果与备份路径。', {
    full: z.boolean().optional().describe('true 为全量整理，默认 false 只整理需要改进的')
  }, 'hub_skill_consolidate', { timeoutMs: 200000 })
  tool('hub_memory_update', '编辑主页「我的 AI」长期记忆文件（user=用户偏好 USER.md，memory=环境经验 MEMORY.md；set 覆盖 / append 追加 / clear 清空）。新建的大总管会话会自动注入这份记忆。', {
    target: z.enum(['user', 'memory']).describe('记忆类型'),
    mode: z.enum(['set', 'append', 'clear']),
    content: z.string().optional().describe('mode 为 set 或 append 时要写入的内容')
  }, 'hub_memory_update')
  tool('hub_library_set_hidden', '把指定文件从主页「资料库」列表隐藏（不删除磁盘文件，默认安全），或传 hidden=false 恢复显示。', {
    paths: z.array(z.string()).min(1).describe('资料库条目的绝对文件路径列表'),
    hidden: z.boolean().optional().describe('默认 true 隐藏，false 恢复')
  }, 'hub_library_set_hidden')
  tool('hub_library_delete_file', '【会真实删除磁盘文件且不可恢复】只有用户明确要求删除该文件本身时才调用；若只是从资料库列表移除请改用 hub_library_set_hidden。', {
    path: z.string().min(1).describe('要删除的本地文件绝对路径')
  }, 'hub_library_delete_file', { destructive: true })

  // ---- 主页「提醒」（提醒事项 / reminder / todo）与「日历」（日程 / calendar / event）与「任务看板」（task） ----
  // 这些数据就是左侧全局导航「提醒」页（/hub/reminders）、「日历」页（/hub/calendar）、「任务看板」页（/hub/tasks）看到的数据。
  const idOrIds = {
    id: z.number().int().positive().optional().describe('单条 id'),
    ids: z.array(z.number().int().positive()).optional().describe('多条 id 数组（与 id 二选一）')
  }
  const reminderCommon = {
    title: z.string().optional().describe('提醒标题'),
    listId: z.number().int().positive().optional().describe('所属提醒列表 id（从 hub_reminder_list 的 lists 里查）'),
    listName: z.string().optional().describe('所属提醒列表名称（与 listId 二选一；名称不存在会报错并列出可选列表）'),
    sectionId: z.number().int().positive().nullable().optional().describe('列表内分组 section id（可选，null 清除分组）'),
    date: z.string().optional().describe('提醒日期 YYYY-MM-DD；不传默认今天，传空字符串 "" 表示无日期'),
    dueTime: z.string().optional().describe('截止时间 HH:mm（24 小时制，如 18:30）'),
    remindTime: z.string().optional().describe('提醒时间 HH:mm（24 小时制）'),
    priority: z.enum(['无', '低', '中', '高']).optional().describe('优先级，默认 无'),
    notes: z.string().optional().describe('备注'),
    tags: z.string().optional().describe('标签，多个用逗号分隔'),
    url: z.string().optional().describe('相关链接'),
    isFlagged: z.boolean().optional().describe('是否旗标/重要标记'),
    isCompleted: z.boolean().optional().describe('是否已完成（勾选完成推荐用 hub_reminder_complete，重复提醒会自动排下一次）'),
    recurrenceType: z.enum(['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'custom']).optional().describe('重复规则：none 不重复 / daily 每天 / weekdays 工作日 / weekly 每周 / monthly 每月 / yearly 每年 / custom 自定义间隔'),
    recurrenceValue: z.string().optional().describe('weekly 时填星期几（周一=1…周日=7，逗号分隔如 "1,3,5"）；custom 时填 "间隔:单位"（单位 days/weeks/months/years，如 "2:weeks"）'),
    recurrenceEndDate: z.string().optional().describe('重复截止日期 YYYY-MM-DD'),
    projectId: z.number().int().nonnegative().optional().describe('关联项目 id（默认 0 不关联具体项目）')
  }
  tool('hub_reminder_list', '查询主页「提醒」页的提醒事项（只读；同时返回提醒列表 lists、分组 sections 和 reminders，每条自带 subtasks 子任务）。支持按日期、区间、列表、完成状态、关键词筛选。提醒 reminder / todo / 待办 / 今日提醒 都查这个；新建用 hub_reminder_create。返回的 today 是本地今天日期 YYYY-MM-DD。', {
    id: z.number().int().positive().optional().describe('指定提醒 id 精确查询单条'),
    listId: z.number().int().positive().optional().describe('只看某个提醒列表'),
    sectionId: z.number().int().positive().optional().describe('只看某个分组'),
    date: z.string().optional().describe('只看某一天 YYYY-MM-DD（如今日提醒传 today）'),
    from: z.string().optional().describe('起始日期 YYYY-MM-DD（含当天，按提醒 date 过滤）'),
    to: z.string().optional().describe('截止日期 YYYY-MM-DD（含当天）'),
    completed: z.enum(['open', 'done', 'all']).optional().describe('open 未完成（默认）/ done 已完成 / all 全部'),
    query: z.string().optional().describe('关键词，匹配标题、备注、标签'),
    limit: z.number().int().min(1).max(1000).optional().describe('最多返回条数，默认 200')
  }, 'hub_reminder_list', { readOnly: true })
  tool('hub_reminder_create', '在主页「提醒」页新建一条提醒事项（reminder / todo / 提醒我… / 今日提醒）。例如「今天提醒我吃晚饭」→ title="吃晚饭"，date 传今天日期。默认进默认提醒列表，可用 listId 或 listName 指定列表。', {
    ...reminderCommon,
    title: z.string().min(1).describe('提醒标题')
  }, 'hub_reminder_create')
  tool('hub_reminder_update', '修改主页「提醒」页已有提醒的标题、日期、时间、优先级、所属列表、备注、标签、重复规则等（只传要改的字段）。勾选完成/取消完成请用 hub_reminder_complete（会处理重复提醒下一条）。', {
    id: z.number().int().positive().describe('要修改的提醒 id'),
    ...reminderCommon
  }, 'hub_reminder_update')
  tool('hub_reminder_complete', '完成或取消完成主页「提醒」页的某条提醒（toggle complete / mark done）。重复提醒在完成时会按规则自动生成下一次提醒并一并返回 next。', {
    id: z.number().int().positive().describe('提醒 id'),
    completed: z.boolean().optional().describe('true 标记完成（默认），false 取消完成恢复未完成')
  }, 'hub_reminder_complete')
  tool('hub_reminder_delete', '删除主页「提醒」页的提醒（软删除，会进入提醒页「最近删除」，可用 hub_reminder_restore 恢复）。', idOrIds, 'hub_reminder_delete', { destructive: true })
  tool('hub_reminder_restore', '恢复主页「提醒」页最近删除的提醒。', idOrIds, 'hub_reminder_restore')
  tool('hub_reminder_list_create', '在主页「提醒」页左侧新建一个提醒列表（list / 清单，如「购物」「工作」）。注意这是提醒列表，不是新建提醒本身（新建提醒用 hub_reminder_create）。', {
    name: z.string().min(1).describe('列表名称'),
    color: z.string().optional().describe('颜色 key（如 blue/red/green 等，默认 blue）'),
    icon: z.string().optional().describe('图标名或 emoji'),
    iconType: z.enum(['list', 'emoji']).optional(),
    kind: z.enum(['standard', 'shopping']).optional().describe('standard 普通列表 / shopping 购物清单'),
    isPinned: z.boolean().optional().describe('是否置顶列表')
  }, 'hub_reminder_list_create')
  tool('hub_reminder_list_update', '重命名或修改主页「提醒」页的提醒列表属性（颜色、图标、置顶等）。', {
    id: z.number().int().positive().describe('提醒列表 id'),
    name: z.string().optional(),
    color: z.string().optional(),
    icon: z.string().optional(),
    iconType: z.enum(['list', 'emoji']).optional(),
    kind: z.enum(['standard', 'shopping']).optional(),
    isPinned: z.boolean().optional(),
    sortOrder: z.number().int().optional()
  }, 'hub_reminder_list_update')
  tool('hub_reminder_list_delete', '删除主页「提醒」页的一个提醒列表分类（列表里的提醒不会被删，会自动移到兜底默认列表）。', {
    id: z.number().int().positive().describe('提醒列表 id')
  }, 'hub_reminder_list_delete', { destructive: true })
  tool('hub_reminder_section_save', '新建或重命名提醒列表内的分组（section）：传 id 修改已有分组，不传 id 则传 listId（或 listName）新建分组。', {
    id: z.number().int().positive().optional().describe('已有分组 id（不传则新建）'),
    listId: z.number().int().positive().optional().describe('新建时所属提醒列表 id'),
    listName: z.string().optional().describe('新建时所属提醒列表名称'),
    name: z.string().optional().describe('分组名称'),
    isCollapsed: z.boolean().optional().describe('是否折叠（仅修改时有效）')
  }, 'hub_reminder_section_save')
  tool('hub_reminder_section_delete', '删除提醒列表内的分组（分组内提醒不会被删，只清除分组归属）。', {
    id: z.number().int().positive().describe('分组 id')
  }, 'hub_reminder_section_delete', { destructive: true })
  tool('hub_reminder_subtask_save', '给某条提醒添加子任务（subtask 步骤），或更新已有子任务的标题/完成状态：传 id 更新，不传 id 用 reminderId + title 新建。', {
    id: z.number().int().positive().optional().describe('已有子任务 id（不传则新建）'),
    reminderId: z.number().int().positive().optional().describe('所属提醒 id（新建时必填）'),
    title: z.string().optional().describe('子任务标题'),
    isCompleted: z.boolean().optional().describe('子任务是否完成')
  }, 'hub_reminder_subtask_save')
  tool('hub_reminder_subtask_delete', '删除提醒下的某个子任务。', {
    id: z.number().int().positive().describe('子任务 id')
  }, 'hub_reminder_subtask_delete', { destructive: true })

  const eventCommon = {
    title: z.string().optional().describe('日程标题'),
    kind: z.enum(['event', 'class', 'reminder']).optional().describe('event 普通日程（默认）/ class 课程 / reminder 日历里的提醒条目（强制全天；若要建「提醒」页的提醒请用 hub_reminder_create）'),
    calendarId: z.number().int().positive().optional().describe('日历分类 id（从 hub_calendar_events 的 calendars 里查）'),
    calendarName: z.string().optional().describe('日历分类名称（与 calendarId 二选一）'),
    startDate: z.string().optional().describe('开始日期 YYYY-MM-DD'),
    endDate: z.string().optional().describe('结束日期 YYYY-MM-DD，默认等于 startDate'),
    startTime: z.string().optional().describe('开始时间 HH:mm（24 小时制；提供时间则默认非全天）'),
    endTime: z.string().optional().describe('结束时间 HH:mm（未传时新建默认开始后 1 小时）'),
    allDay: z.boolean().optional().describe('是否全天；不传时有 startTime 则 false、否则 true（kind=reminder 恒为 true）'),
    location: z.string().optional().describe('地点'),
    notes: z.string().optional().describe('日程备注/描述'),
    recurrenceType: z.enum(['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'lunarYearly']).optional().describe('重复：none 不重复 / daily 每天 / weekdays 工作日 / weekly 每周 / monthly 每月 / yearly 每年 / lunarYearly 农历每年'),
    recurrenceValue: z.string().optional().describe('weekly 时星期几 1-7 逗号分隔（如 "1,3,5"）；lunarYearly 时 "农历月,日"（如 "8,15"）'),
    recurrenceEndDate: z.string().optional().describe('重复截止日期 YYYY-MM-DD')
  }
  const eventScopeFields = {
    scope: z.enum(['all', 'this', 'future']).optional().describe('重复日程作用范围：all 整个系列（默认）/ this 仅这一次 / future 这次及以后（后两者需传 occurrenceDate）'),
    occurrenceDate: z.string().optional().describe('原发生日期 YYYY-MM-DD（重复日程修改/取消单次或本次及以后时必填）')
  }
  tool('hub_calendar_events', '查询主页「日历」页的日程与日历分类（calendar / event / schedule / 日程 / 日历事件）。返回 calendars 日历分类、events 原始日程（重复日程带 recurrence_type 规则）与 overrides 单次例外/取消记录。默认查今天起 14 天。注意：日历页叠加显示的「提醒」和「任务」分别用 hub_reminder_list / hub_task_list 查询。', {
    startDate: z.string().optional().describe('区间开始 YYYY-MM-DD（默认今天）'),
    endDate: z.string().optional().describe('区间结束 YYYY-MM-DD（默认开始后 14 天；查整月可传月初到月末）'),
    calendarId: z.number().int().positive().optional().describe('只查某个日历分类 id'),
    kind: z.enum(['event', 'class', 'reminder']).optional().describe('只查某种类型'),
    query: z.string().optional().describe('关键词，匹配标题、备注、地点')
  }, 'hub_calendar_events', { readOnly: true })
  tool('hub_calendar_event_create', '在主页「日历」页新建日程 / 会议 / 课程 / 日历提醒（create calendar event / schedule / 添加日程）。日期用 YYYY-MM-DD，时间用 24 小时 HH:mm；不给时间就按全天日程创建（如「周五交报告」），给 startTime 就按计时日程创建（如「明天下午3点开会」→ startTime="15:00"）。', {
    ...eventCommon,
    title: z.string().min(1).describe('日程标题'),
    startDate: z.string().min(10).describe('开始日期 YYYY-MM-DD')
  }, 'hub_calendar_event_create')
  tool('hub_calendar_event_update', '修改主页「日历」页的日程（update calendar event / 改期 / 调整时间）。重复日程默认改整个系列（scope=all），只改单次传 scope="this" + occurrenceDate，改本次及以后传 scope="future" + occurrenceDate。', {
    id: z.number().int().positive().describe('日程 id'),
    ...eventCommon,
    ...eventScopeFields
  }, 'hub_calendar_event_update')
  tool('hub_calendar_event_delete', '删除主页「日历」页的日程（delete calendar event）。重复日程可用 scope 只取消单次或取消本次及以后。返回的 snapshot 可传给 hub_calendar_event_restore 撤销恢复。', {
    id: z.number().int().positive().describe('日程 id'),
    ...eventScopeFields
  }, 'hub_calendar_event_delete', { destructive: true })
  tool('hub_calendar_event_restore', '恢复刚通过 hub_calendar_event_delete 删除的日程（传入其返回的 snapshot 对象）。', {
    snapshot: z.record(z.string(), z.any()).describe('hub_calendar_event_delete 返回的完整快照对象')
  }, 'hub_calendar_event_restore')
  tool('hub_calendar_create', '在主页「日历」新建一个日历分类（calendar category，如「工作」「健身」，带颜色），不是新建日程事件（新建日程用 hub_calendar_event_create）。', {
    name: z.string().min(1).describe('日历分类名称'),
    color: z.string().optional().describe('颜色 hex，如 #3b82f6'),
    isVisible: z.boolean().optional().describe('默认是否可见')
  }, 'hub_calendar_create')
  tool('hub_calendar_update', '重命名日历分类或修改颜色、可见性（calendar category）。', {
    id: z.number().int().positive().describe('日历分类 id'),
    name: z.string().optional(),
    color: z.string().optional(),
    isVisible: z.boolean().optional()
  }, 'hub_calendar_update')
  tool('hub_calendar_delete', '删除一个日历分类（calendar category）：分类里的日程会自动移到其他保留的日历分类，不会删除日程本身；至少要保留一个日历分类。', {
    id: z.number().int().positive().describe('日历分类 id')
  }, 'hub_calendar_delete', { destructive: true })

  const taskCommon = {
    name: z.string().optional().describe('任务名称'),
    projectId: z.number().int().nonnegative().optional().describe('所属项目 id（0 表示不关联项目）'),
    projectName: z.string().optional().describe('所属项目名称（与 projectId 二选一）'),
    status: z.enum(['待办', '进行中', '已完成']).optional().describe('任务状态'),
    priority: z.enum(['高', '中', '低']).optional().describe('优先级'),
    dueDate: z.string().optional().describe('截止日期 YYYY-MM-DD'),
    description: z.string().optional().describe('任务描述'),
    tags: z.string().optional().describe('标签，逗号分隔'),
    estimatedMinutes: z.number().int().nonnegative().optional().describe('预计耗时（分钟）'),
    assignee: z.string().optional().describe('负责人')
  }
  tool('hub_task_list', '查询主页「任务看板」页的任务（task / 项目任务，区别于「提醒」页的提醒事项；日历页叠加显示的任务也在这里）。', {
    projectId: z.number().int().nonnegative().optional().describe('只看某个项目的任务'),
    status: z.enum(['待办', '进行中', '已完成', 'all']).optional().describe('按状态筛选，默认 all 全部'),
    includeArchived: z.boolean().optional().describe('是否包含已归档任务，默认 false'),
    query: z.string().optional().describe('关键词，匹配名称、描述、标签、项目名'),
    limit: z.number().int().min(1).max(1000).optional().describe('最多返回条数，默认 200')
  }, 'hub_task_list', { readOnly: true })
  tool('hub_task_create', '在主页「任务看板」新建任务（create task；要建带提醒日期的提醒事项请用 hub_reminder_create，要建日历日程请用 hub_calendar_event_create）。', {
    ...taskCommon,
    name: z.string().min(1).describe('任务名称')
  }, 'hub_task_create')
  tool('hub_task_update', '修改任务看板任务的名称、状态（待办/进行中/已完成）、截止日期、优先级、所属项目、描述等；传 restore=true 可恢复已删除任务。', {
    id: z.number().int().positive().optional().describe('任务 id（restore 多条时可用 ids）'),
    ids: z.array(z.number().int().positive()).optional(),
    restore: z.boolean().optional().describe('true 表示恢复已软删的任务（配 id 或 ids）'),
    ...taskCommon
  }, 'hub_task_update')
  tool('hub_task_delete', '删除任务看板的任务（软删除，可用 hub_task_update 传 restore=true 恢复）。', idOrIds, 'hub_task_delete', { destructive: true })

  // ---- 主页「便签」（左侧导航「便签」/hub/notes，记录杂项事项，与项目便签完全隔离，不需要 projectId） ----
  // 用户说「写便签 / 记个便签 / 便签里记一下」且未指定具体项目时用这组工具，不要用 note_* 或提醒/任务代替。
  tool('hub_note_list', '查询主页「便签」页（杂项便签，不属于任何项目，区别于项目便签 note_*）。默认只返回未归档便签的摘要（preview 前 240 字 + contentLength），完整正文用 hub_note_get 或传 includeContent=true；同时返回分类 categories。', {
    category: z.string().optional().describe('只看某个分类（精确匹配分类名）'),
    query: z.string().optional().describe('关键词，匹配标题和正文'),
    archived: z.enum(['active', 'archived', 'all']).optional().describe('active 未归档（默认）/ archived 已归档 / all 全部'),
    includeContent: z.boolean().optional().describe('true 返回完整正文 content（默认 false 只返回摘要）'),
    limit: z.number().int().min(1).max(1000).optional().describe('最多返回条数，默认 100')
  }, 'hub_note_list', { readOnly: true })
  tool('hub_note_get', '读取主页「便签」页某条便签的完整内容（含正文 content 和 content_hash，更新时可传 expectedHash 做冲突保护）。', {
    id: z.number().int().positive().optional().describe('便签 id'),
    noteId: z.number().int().positive().optional().describe('便签 id（与 id 二选一）')
  }, 'hub_note_get', { readOnly: true })
  tool('hub_note_save', '在主页「便签」页新建或更新杂项便签（记便签 / 写便签 / 把…记到便签里）。不传 id 新建，传 id 更新（只传要改的字段）。支持 Markdown 正文、分类、置顶、归档。', {
    id: z.number().int().positive().optional().describe('要更新的便签 id（不传则新建）'),
    noteId: z.number().int().positive().optional().describe('同 id（兼容字段）'),
    title: z.string().max(300).optional().describe('便签标题'),
    content: z.string().optional().describe('便签正文（支持 Markdown）'),
    category: z.string().max(80).optional().describe('分类名称（自动归入或创建该分类；传空字符串清除分类）'),
    isPinned: z.boolean().optional().describe('是否置顶'),
    isArchived: z.boolean().optional().describe('是否归档'),
    expectedHash: z.string().optional().describe('可选：基于某次读取的 content_hash 做冲突保护')
  }, 'hub_note_save')
  tool('hub_note_delete', '软删除主页「便签」页的便签（可用 hub_note_restore 恢复，不会触碰任何项目便签）。', {
    id: z.number().int().positive().optional().describe('单条便签 id'),
    noteId: z.number().int().positive().optional().describe('单条便签 id（同 id）'),
    ids: z.array(z.number().int().positive()).optional().describe('多条便签 id 数组')
  }, 'hub_note_delete', { destructive: true })
  tool('hub_note_restore', '恢复主页「便签」页已软删除的便签。', {
    id: z.number().int().positive().optional().describe('单条便签 id'),
    ids: z.array(z.number().int().positive()).optional().describe('多条便签 id 数组')
  }, 'hub_note_restore')
  tool('hub_note_categories', '列出主页「便签」页的所有分类名称。', {}, 'hub_note_categories', { readOnly: true })
  tool('hub_note_category_create', '在主页「便签」页新建一个便签分类。', {
    name: z.string().min(1).describe('分类名称')
  }, 'hub_note_category_create')
  tool('hub_note_category_delete', '删除主页「便签」页的一个分类（该分类下的便签不会被删除，只变为无分类）。', {
    name: z.string().min(1).describe('分类名称')
  }, 'hub_note_category_delete', { destructive: true })

  return server
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write('BongProject Hub AI MCP Server\n\n用法: ELECTRON_RUN_AS_NODE=1 electron hub-server.js [--user-data-dir PATH]\n')
    return
  }
  const server = createHubMcpServer()
  const transport = new StdioServerTransport()
  let shuttingDown = false
  const shutdown = async () => {
    if (shuttingDown) return
    shuttingDown = true
    try { await server.close() } catch { /* ignore */ }
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('uncaughtException', error => { console.error(error); shutdown() })
  process.on('unhandledRejection', error => { console.error(error); shutdown() })
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  await server.connect(transport)
}

if (require.main === module) {
  main().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { createHubMcpServer }
