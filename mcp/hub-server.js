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
  tool('hub_overview', '主页「大总管」管理总览：一次返回插件（含就绪状态与失败原因）、连接器、工具集权限、已学技能、资料库统计、我的 AI 统计。建议先调用它了解现状。', {}, 'hub_overview', { readOnly: true })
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
