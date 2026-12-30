const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalTaskService } = require('../electron/services/local-task-service')
const { LocalNotesService } = require('../electron/services/local-notes-service')
const { PlannerHubService } = require('../electron/services/planner-hub-service')
const { LearningService } = require('../electron/services/learning-service')
const { HubCapabilitiesService } = require('../electron/services/hub-capabilities-service')
const { listenForHubBridge } = require('../electron/services/hub-bridge-service')
const { createHubBridgeHandler } = require('../electron/services/hub-mcp-actions')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hub-mcp-check-'))
  let database
  let bridge
  let client
  try {
    database = new DatabaseService(path.join(tmp, 'database.db'))
    const localTasks = new LocalTaskService(database.db, tmp)
    const learningService = new LearningService({ kernel: null, skillsDir: path.join(tmp, 'proj-skill'), hubSkillsDir: path.join(tmp, 'hub-ai', 'learned', 'skill'), dataDir: path.join(tmp, 'learning') })
    let globalCfg = { $schema: 'https://opencode.ai/config.json', mcp: { bongproject: { type: 'local', command: ['x'] } } }
    const fakeKernel = {
      profileDir: path.join(tmp, 'oc-profile'),
      readConfigFile: () => globalCfg,
      request: async () => ({}),
      apiData: async (method, route) => {
        if (route === '/api/plugin' || route === '/api/mcp' || route === '/api/skill') return []
        return []
      }
    }
    const hubCapabilities = new HubCapabilitiesService({ kernel: fakeKernel, learningService, userData: tmp, home: tmp, tokenUsage: () => ({ total: 12345, today: 100, activeDays: 3, peak: 5000, models: [{ model: 'm', tokens: 12345, share: 1 }], days: [{ day: '2026-12-28', tokens: 12345 }] }) })
    const plannerEvents = []
    const plannerHub = new PlannerHubService(database, { bongmaster: null, localTasks, userData: tmp, onChange: scope => plannerEvents.push(scope) })
    const hubNotes = new LocalNotesService(database.db, { hub: true })

    // Workspace root sample file -> 资料库产物
    fs.writeFileSync(path.join(hubCapabilities.workspaceDir, 'deck-output.pptx'), 'fake-pptx-content-for-library-check')

    let changedEvents = 0
    const changeDomains = []
    bridge = await listenForHubBridge(tmp, createHubBridgeHandler({
      getHubCapabilities: () => hubCapabilities,
      getLearning: () => learningService,
      getPlannerHub: () => plannerHub,
      getHubNotes: () => hubNotes,
      emitChange: domain => { changedEvents += 1; changeDomains.push(domain) }
    }))
    assert.ok(bridge.available && fs.existsSync(bridge.path), 'hub bridge socket listening')

    const hubMcpPath = path.resolve(__dirname, '../mcp/hub-server.js')
    client = new Client({ name: 'check-hub-mcp', version: '0.0.1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [hubMcpPath],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BONGPROJECT_USER_DATA: tmp },
      stderr: 'pipe'
    })
    await client.connect(transport)
    const textOf = r => (r.content || []).find(c => c.type === 'text')?.text || ''
    const call = async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args })
      const text = textOf(r)
      if (r.isError) throw new Error(`${name} failed: ${text}`)
      try { return JSON.parse(text) } catch { return text }
    }

    const listed = await client.listTools()
    const names = new Set(listed.tools.map(t => t.name))
    for (const expected of [
      'hub_overview', 'hub_plugin_install', 'hub_plugin_repair', 'hub_plugin_set_icon', 'hub_skill_edit', 'hub_connector_save', 'hub_toolset_set_permission', 'hub_library_list', 'hub_library_set_hidden', 'hub_ai_profile', 'hub_memory_update',
      'hub_reminder_list', 'hub_reminder_create', 'hub_reminder_update', 'hub_reminder_complete', 'hub_reminder_delete', 'hub_reminder_restore',
      'hub_reminder_list_create', 'hub_reminder_list_update', 'hub_reminder_list_delete', 'hub_reminder_section_save', 'hub_reminder_section_delete',
      'hub_reminder_subtask_save', 'hub_reminder_subtask_delete',
      'hub_calendar_events', 'hub_calendar_event_create', 'hub_calendar_event_update', 'hub_calendar_event_delete', 'hub_calendar_event_restore',
      'hub_calendar_create', 'hub_calendar_update', 'hub_calendar_delete',
      'hub_task_list', 'hub_task_create', 'hub_task_update', 'hub_task_delete',
      'hub_note_list', 'hub_note_get', 'hub_note_save', 'hub_note_delete', 'hub_note_restore',
      'hub_note_categories', 'hub_note_category_create', 'hub_note_category_delete'
    ]) {
      assert.ok(names.has(expected), `MCP server exposes ${expected}`)
    }

    const beforeWrites = changedEvents
    const overview = await call('hub_overview')
    assert.ok(Array.isArray(overview.plugins) && Array.isArray(overview.toolsets) && overview.libraryCounts, 'hub_overview returns structured sections')
    assert.equal(overview.tokenUsage, undefined) // overview embeds stats summary
    assert.equal(changedEvents, beforeWrites, 'read-only tools do not fire write change notifications')

    // Connector CRUD through MCP -> bridge -> hub workspace opencode.json (never global)
    await call('hub_connector_save', { name: 'demo-remote', type: 'remote', url: 'https://example.com/mcp', enabled: true })
    const cfgText = fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8')
    assert.ok(cfgText.includes('demo-remote'), 'connector persisted to hub workspace config')
    assert.ok(!JSON.stringify(globalCfg).includes('demo-remote'), 'connector never written to global config')
    assert.ok(changedEvents > beforeWrites, 'write action emits hub change notification')
    let cl = await call('hub_connector_list')
    assert.ok(cl.servers.some(s => s.name === 'demo-remote'))
    await call('hub_connector_set_enabled', { name: 'demo-remote', enabled: false })
    await call('hub_connector_remove', { name: 'demo-remote' })

    // Toolset permission only hub-scoped
    await call('hub_toolset_set_permission', { id: 'shell', effect: 'ask' })
    const ts = await call('hub_toolset_list')
    assert.equal(ts.groups.find(g => g.id === 'shell').effect, 'ask')
    assert.ok(!globalCfg.permissions, 'toolset permission never writes global permissions')

    // Memory & learned-skill scope isolation via MCP
    await call('hub_memory_update', { target: 'user', mode: 'set', content: '喜欢简洁回复' })
    assert.ok(learningService.sessionContext({ hub: true }).includes('喜欢简洁回复'), 'hub memory contains new content')
    assert.ok(!learningService.sessionContext().includes('喜欢简洁回复'), 'project memory NOT polluted by hub memory edit')

    // Skill edit in learning dir
    const lRoot = hubCapabilities.hubLearningDir()
    fs.mkdirSync(path.join(lRoot, 'my-learned'), { recursive: true })
    fs.writeFileSync(path.join(lRoot, 'my-learned', 'SKILL.md'), '---\nname: my-learned\ndescription: old\n---\n\n# Old\n')
    await call('hub_skill_edit', { id: 'my-learned', kind: 'learning', description: '新描述' })
    assert.ok(fs.readFileSync(path.join(lRoot, 'my-learned', 'SKILL.md'), 'utf8').includes('新描述'))
    await assert.rejects(call('hub_skill_edit', { id: '../../outside', kind: 'learning', description: 'x' }), '路径穿越被拒绝')
    assert.ok(changedEvents > beforeWrites + 3)

    // Library list & hide via MCP
    const lib = await call('hub_library_list', { kind: 'artifact' })
    assert.ok(lib.items.some(i => i.name === 'deck-output.pptx'), '资料库列出工作目录产物文件')
    const item = lib.items.find(i => i.name === 'deck-output.pptx')
    await call('hub_library_set_hidden', { paths: [item.path], hidden: true })
    const libAfter = await call('hub_library_list', { kind: 'artifact' })
    assert.ok(!libAfter.items.some(i => i.name === 'deck-output.pptx'), '资料库隐藏生效')
    assert.ok(fs.existsSync(item.path), 'hub_library_set_hidden 默认不删磁盘文件')

    // Plugin icon customization via MCP (emoji / local image / preset / reset, persisted & survives service reload)
    {
      const iconDir = path.join(tmp, 'icon-fixture')
      fs.mkdirSync(iconDir, { recursive: true })
      fs.writeFileSync(path.join(iconDir, 'package.json'), JSON.stringify({ name: 'icon-fixture', displayName: '图标夹具', version: '1.0.0' }))
      fs.writeFileSync(path.join(iconDir, 'index.mjs'), 'export default { id: "icon-fixture", async setup() {} }\n')
      hubCapabilities.writeHubConfig({ ...hubCapabilities.readHubConfig(), plugins: [iconDir] })

      const rEmoji = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: '🚀' })
      assert.ok(rEmoji.ok && rEmoji.icon === '🚀', 'emoji icon set via MCP')
      let listed = await call('hub_plugin_list')
      assert.equal(listed.plugins.find(p => p.packageName === 'icon-fixture')?.icon, '🚀', 'hub_plugin_list returns custom icon')
      assert.equal(JSON.parse(fs.readFileSync(hubCapabilities.statePath, 'utf8')).pluginIcons['icon-fixture'], '🚀', 'icon persisted in skills-state.json')

      const pngPath = path.join(tmp, 'custom-icon.png')
      const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
      fs.writeFileSync(pngPath, pngBytes)
      const rImg = await call('hub_plugin_set_icon', { packageName: '图标夹具', icon: pngPath })
      assert.ok(rImg.ok && rImg.icon.startsWith('data:image/png;base64,'), 'local image file converted to data URL')
      const freshSvc = new HubCapabilitiesService({ kernel: fakeKernel, learningService, userData: tmp, home: tmp })
      assert.ok(String(freshSvc.state.pluginIcons['icon-fixture'] || '').startsWith('data:image/png;base64,'), 'custom icon survives service reload')
      assert.equal(freshSvc.pluginsOverview && (await freshSvc.pluginsOverview()).plugins.find(p => p.packageName === 'icon-fixture')?.icon, rImg.icon)

      const rPreset = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: 'ppt' })
      assert.equal(rPreset.icon, 'ppt', 'preset glyph key accepted')
      const rReset = await call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: '' })
      assert.equal(rReset.icon, '', 'empty icon restores default')
      await assert.rejects(call('hub_plugin_set_icon', { packageName: 'icon-fixture', icon: path.join(tmp, 'missing-icon.png') }), 'missing image path rejected')
      await assert.rejects(call('hub_plugin_set_icon', { packageName: 'no-such-plugin-xyz', icon: '🚀' }), 'unknown plugin rejected')

      const { pluginEntryFromText, stripAttachmentContext } = require('../electron/services/opencode-kernel-service')
      const blockText = `<bongproject_plugin>\n${JSON.stringify({ packageName: 'icon-fixture', label: '图标夹具', icon: '🚀' })}\n</bongproject_plugin>`
      assert.deepEqual(pluginEntryFromText(blockText), { packageName: 'icon-fixture', label: '图标夹具', icon: '🚀' }, 'pluginEntryFromText carries icon for message bubble')
      assert.equal(stripAttachmentContext(`你好\n${blockText}`), '你好', 'plugin block still stripped from visible text')
    }

    // aiProfile tokenUsage injected
    const prof = await call('hub_ai_profile')
    assert.ok(prof.tokenUsage && prof.tokenUsage.total === 12345, 'aiProfile 返回 hub tokenUsage')
    assert.ok(prof.heatmaps.length > 350 && Array.isArray(prof.timeline), 'aiProfile 返回热力图与成长时间线')

    // ---- 主页提醒 / 日历 / 任务看板 MCP 全链路（stdio MCP -> unix socket -> PlannerHubService -> 本地 SQLite） ----
    {
      const today = new Date().toLocaleDateString('sv-SE')
      const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
      const plannerChangedBefore = plannerEvents.length
      const toolChangedBefore = changedEvents

      // 提醒默认今日 + 默认列表；列表/日期/优先级/子任务/分组/完成重复下一条/软删恢复/列表移动兜底
      const r1 = await call('hub_reminder_create', { title: '吃晚饭' })
      assert.equal(r1.date, today, 'hub_reminder_create 不传 date 默认今天')
      assert.ok(r1.list_id > 0 && r1.list_id === r1.list_id, '默认进入本地提醒列表')
      assert.deepEqual(r1.subtasks, [])

      const rl = await call('hub_reminder_list', { date: today })
      assert.equal(rl.today, today)
      assert.ok(rl.reminders.some(r => r.id === r1.id && r.title === '吃晚饭'), 'hub_reminder_list 按今日日期能查到新提醒')
      assert.ok(rl.lists.some(l => l.id === r1.list_id), 'hub_reminder_list 同时返回提醒列表 lists')

      const list1 = await call('hub_reminder_list_create', { name: '工作提醒', color: 'red' })
      const r2 = await call('hub_reminder_create', { title: '写周报', listName: '工作提醒', date: today, dueTime: '18:00', priority: '高', recurrenceType: 'daily', notes: '本周进展' })
      assert.equal(r2.list_id, list1.id, 'listName 解析为列表 id')
      assert.equal(r2.list_name, '工作提醒')
      assert.equal(r2.due_time, '18:00')
      assert.equal(r2.priority, '高')
      await assert.rejects(call('hub_reminder_create', { title: '坏列表', listName: '不存在列表xyz' }), '未知 listName 报错')
      await assert.rejects(call('hub_reminder_create', { title: '坏时间', dueTime: '25:00' }), '非法 dueTime 报错')
      await assert.rejects(call('hub_reminder_create', { title: '坏日期', date: '12月28日' }), '非 YYYY-MM-DD date 报错')

      const s1 = await call('hub_reminder_subtask_save', { reminderId: r2.id, title: '汇总数据' })
      const s1Done = await call('hub_reminder_subtask_save', { id: s1.id, isCompleted: true })
      assert.ok(s1Done.is_completed, '子任务可标记完成')
      let singleR = (await call('hub_reminder_list', { id: r2.id })).reminders[0]
      assert.equal(singleR.subtasks.length, 1)
      assert.equal(singleR.subtasks[0].title, '汇总数据')
      await call('hub_reminder_subtask_delete', { id: s1.id })
      singleR = (await call('hub_reminder_list', { id: r2.id })).reminders[0]
      assert.equal(singleR.subtasks.length, 0, '子任务删除后不再返回')

      const sec = await call('hub_reminder_section_save', { listId: list1.id, name: '本周' })
      const r2sec = await call('hub_reminder_update', { id: r2.id, sectionId: sec.id })
      assert.equal(r2sec.section_id, sec.id)
      assert.equal(r2sec.section_name, '本周')
      const sec2 = await call('hub_reminder_section_save', { id: sec.id, name: '下周' })
      assert.equal(sec2.name, '下周')
      await call('hub_reminder_section_delete', { id: sec.id })
      singleR = (await call('hub_reminder_list', { id: r2.id })).reminders[0]
      assert.equal(singleR.section_id, null, '删除分组后提醒保留但 section_id 清空')

      await call('hub_reminder_update', { id: r1.id, listName: '工作提醒', title: '吃晚饭（改）' })
      assert.equal((await call('hub_reminder_list', { query: '吃晚饭' })).reminders[0].title, '吃晚饭（改）')
      assert.equal((await call('hub_reminder_list', { listId: list1.id, completed: 'open' })).total, 2, '按列表+未完成过滤正确')
      assert.equal((await call('hub_reminder_list', { completed: 'done' })).total, 0)

      const doneR2 = await call('hub_reminder_complete', { id: r2.id })
      assert.equal(doneR2.reminder.is_completed, true)
      assert.ok(doneR2.next && doneR2.next.date === tomorrow && !doneR2.next.is_completed && doneR2.next.title === '写周报', '每日重复提醒完成时自动生成明天的新提醒')
      const undoneR2 = await call('hub_reminder_complete', { id: r2.id, completed: false })
      assert.equal(undoneR2.reminder.is_completed, false)

      await call('hub_reminder_delete', { id: r1.id })
      assert.equal((await call('hub_reminder_list', { completed: 'all', query: '吃晚饭' })).total, 0, '软删后提醒列表查不到')
      const restoredR = await call('hub_reminder_restore', { id: r1.id })
      assert.equal(restoredR.restored, 1)
      assert.equal((await call('hub_reminder_list', { completed: 'all', query: '吃晚饭' })).total, 1, '恢复后可查到')

      await call('hub_reminder_list_update', { id: list1.id, name: '工作清单' })
      assert.ok((await call('hub_reminder_list', {})).lists.some(l => l.id === list1.id && l.name === '工作清单'))
      await call('hub_reminder_list_delete', { id: list1.id })
      assert.ok(!(await call('hub_reminder_list', {})).lists.some(l => l.id === list1.id), '删除提醒列表后列表消失')
      const r2AfterListDel = await call('hub_reminder_list', { id: r2.id })
      assert.ok(r2AfterListDel.reminders[0].list_id !== list1.id && r2AfterListDel.reminders[0].list_id > 0, '删除列表后原提醒移到兜底列表而不被删除')
      assert.equal(plannerEvents.length > plannerChangedBefore, true, 'PlannerHubService 自身发出 reminders 变更事件驱动 UI 刷新')
      assert.equal(changedEvents, toolChangedBefore, 'planner 写操作不重复发 hub-tools 广播')

      // 日历：分类 CRUD、计时/全天/跨午夜默认结束时间、重复单次取消与整系列删除恢复
      const cal2 = await call('hub_calendar_create', { name: '工作日历', color: '#ff0000' })
      const ev1 = await call('hub_calendar_event_create', { title: '下午会', startDate: today, startTime: '15:00', calendarName: '工作日历' })
      assert.equal(ev1.end_time, '16:00', '只给 startTime 时默认结束时间 +1 小时')
      assert.equal(ev1.all_day, false)
      assert.equal(ev1.calendar_id, cal2.id)
      const evAllDay = await call('hub_calendar_event_create', { title: '交报告', startDate: today })
      assert.equal(evAllDay.all_day, true, '未给时间默认全天日程')
      const evCross = await call('hub_calendar_event_create', { title: '跨午夜', startDate: today, startTime: '23:30' })
      assert.equal(evCross.end_time, '00:00')
      assert.equal(evCross.end_date, tomorrow, '跨午夜日程结束日期自动顺延到次日')
      await assert.rejects(call('hub_calendar_event_create', { title: '坏时间', startDate: today, startTime: '25:00' }), '非法 startTime 报错')
      await assert.rejects(call('hub_calendar_event_create', { title: '无日期日程' }), '缺 startDate 报错')
      const evKindRem = await call('hub_calendar_event_create', { title: '日历提醒条目', startDate: today, kind: 'reminder', startTime: '09:00' })
      assert.equal(evKindRem.all_day, true)

      const dayEvents = await call('hub_calendar_events', { startDate: today, endDate: today })
      assert.ok(dayEvents.events.some(e => e.id === ev1.id && e.calendar_name === '工作日历'), '日历区间查询返回事件并带日历名')
      assert.ok(dayEvents.calendars.some(c => c.id === cal2.id))
      const qEvents = await call('hub_calendar_events', { startDate: today, endDate: today, query: '下午会' })
      assert.equal(qEvents.total, 1)

      const updEv = await call('hub_calendar_event_update', { id: ev1.id, startTime: '16:30', endTime: '17:30', location: '会议室A' })
      assert.equal(updEv.start_time, '16:30')
      assert.equal(updEv.end_time, '17:30')
      assert.equal(updEv.location, '会议室A')

      const standup = await call('hub_calendar_event_create', { title: '每日站会', startDate: today, startTime: '09:30', recurrenceType: 'daily' })
      const delThis = await call('hub_calendar_event_delete', { id: standup.id, scope: 'this', occurrenceDate: today })
      assert.equal(delThis.type, 'override')
      const afterSkip = await call('hub_calendar_events', { startDate: today, endDate: today })
      assert.ok(afterSkip.overrides.some(o => Number(o.event_id) === standup.id && Number(o.is_cancelled) === 1), '重复日程单次取消写入 is_cancelled override')
      await call('hub_calendar_event_restore', { snapshot: delThis })

      const delAll = await call('hub_calendar_event_delete', { id: standup.id })
      assert.equal(delAll.type, 'all')
      assert.equal((await call('hub_calendar_events', { query: '每日站会' })).total, 0)
      const restoredEv = await call('hub_calendar_event_restore', { snapshot: delAll })
      assert.equal(restoredEv.ok, true)
      assert.ok((await call('hub_calendar_events', { query: '每日站会' })).events.some(e => e.id === standup.id), '整系列删除后可通过 snapshot 恢复')

      const updCal = await call('hub_calendar_update', { id: cal2.id, name: '工作日历改' })
      assert.equal(updCal.name, '工作日历改')
      assert.equal(await call('hub_calendar_delete', { id: cal2.id }), true)
      const evMoved = await call('hub_calendar_events', { query: '下午会' })
      assert.equal(evMoved.total, 1, '删除日历分类后原日程移到其他分类保留')
      assert.notEqual(evMoved.events[0].calendar_id, cal2.id)
      assert.ok(plannerEvents.includes('calendar'), '日历写操作触发 calendar 实时事件')

      // 任务看板
      database.saveProject({ name: 'AI 测试项目' })
      const projRow = plannerHub.getAllProjects().find(p => p.name === 'AI 测试项目')
      assert.ok(projRow?.id > 0)
      const t1 = await call('hub_task_create', { name: '整理文献', projectName: 'AI 测试项目', dueDate: today, priority: '高' })
      assert.equal(t1.project_id, projRow.id)
      assert.equal(t1.project_name, 'AI 测试项目')
      assert.equal(t1.status, '待办')
      assert.equal((await call('hub_task_list', { projectId: projRow.id, status: '待办' })).total, 1)
      const t1Done = await call('hub_task_update', { id: t1.id, status: '已完成' })
      assert.equal(t1Done.status, '已完成')
      assert.equal((await call('hub_task_list', { status: '已完成' })).total >= 1, true)
      await call('hub_task_delete', { id: t1.id })
      assert.equal((await call('hub_task_list', { query: '整理文献' })).total, 0, '任务软删后列表不显示')
      await call('hub_task_update', { id: t1.id, restore: true })
      assert.equal((await call('hub_task_list', { query: '整理文献' })).total, 1, '任务恢复后可查到')
      assert.ok(plannerEvents.includes('tasks'), '任务写操作触发 tasks 实时事件')

      const ovAfter = await call('hub_overview')
      assert.ok(ovAfter.planner && ovAfter.planner.today === today && typeof ovAfter.planner.openReminders === 'number', 'hub_overview 带提醒概况')
    }

    // 主页「便签」（杂项便签）：真实 stdio MCP → Unix socket → LocalNotesService(hub) → 独立 hub_notes 表
    {
      const beforeNoteWrites = changedEvents
      assert.ok(!(await call('hub_note_list', { includeContent: true })).notes.length, '初始无主页便签')
      const created = (await call('hub_note_save', { title: '报销票据归档', content: '12 月差旅票据放在 NAS', category: '财务' })).note
      assert.ok(created.id > 0 && created.content === '12 月差旅票据放在 NAS')
      assert.deepEqual(await call('hub_note_categories'), { categories: ['财务'] })
      const projectSeed = new LocalNotesService(database.db)
      const proj = database.saveProject({ name: '便签隔离项目' })
      projectSeed.createNote(proj.id, { title: '项目内便签', content: '不应混入主页' })
      assert.equal(projectSeed.listNotes(proj.id).length, 1)
      assert.equal((await call('hub_note_list')).total, 1, '主页便签只列 hub_notes')

      const listRes = await call('hub_note_list', { query: '差旅' })
      assert.equal(listRes.total, 1)
      assert.equal(listRes.notes[0].preview.includes('12 月'), true)
      assert.equal(listRes.notes[0].content, undefined, '默认列表不带全文，防上下文膨胀')
      assert.equal(listRes.notes[0].contentLength > 5, true)
      const full = await call('hub_note_get', { id: created.id })
      assert.equal(full.content, '12 月差旅票据放在 NAS')

      const upd = await call('hub_note_save', { id: created.id, isPinned: true, isArchived: true })
      assert.equal(upd.conflict, false)
      assert.equal(upd.note.is_pinned, true)
      assert.equal(upd.note.is_archived, true)
      assert.equal((await call('hub_note_list')).total, 0, '归档后 active 默认不显示')
      assert.equal((await call('hub_note_list', { archived: 'all' })).total, 1)
      assert.equal((await call('hub_note_list', { archived: 'archived' })).total, 1)
      await call('hub_note_save', { id: created.id, isArchived: false, content: '更新后的票据说明' })
      assert.equal((await call('hub_note_get', { noteId: created.id })).content, '更新后的票据说明')
      assert.equal((await call('hub_note_save', { id: created.id, content: '冲突写', expectedHash: 'bad-hash' })).conflict, true)

      assert.deepEqual(await call('hub_note_category_create', { name: '随手记' }), { categories: ['随手记', '财务'].sort((a, b) => a.localeCompare(b, 'zh-CN')) })
      const catDel = await call('hub_note_category_delete', { name: '财务' })
      assert.equal(catDel.deleted, true)
      assert.equal((await call('hub_note_get', { id: created.id })).category, '', '删分类不删便签')

      await call('hub_note_delete', { id: created.id })
      assert.equal((await call('hub_note_list')).total, 0, '软删后主页便签列表为空')
      await assert.rejects(() => call('hub_note_get', { id: created.id }), /不存在|已删除/)
      const restored = await call('hub_note_restore', { id: created.id })
      assert.equal(restored.ok, true)
      assert.equal((await call('hub_note_get', { id: created.id })).title, '报销票据归档')
      assert.ok(changedEvents > beforeNoteWrites, '主页便签写操作发出 hub-tools 变更通知')
      assert.ok(changeDomains.includes('notes'), '主页便签写操作 domain 为 notes')
      assert.equal(projectSeed.listNotes(proj.id).length, 1, '项目便签未受主页便签增删改影响')
    }

    // Static wiring guards: main.js passes getPlannerHub + correct hubCtx guidance; GlobalHubRail screenshot right-click menu
    {
      const mainSrc = fs.readFileSync(path.resolve(__dirname, '../electron/main.js'), 'utf8')
      assert.ok(mainSrc.includes('getPlannerHub: () => plannerHub'), 'main.js passes getPlannerHub to hub bridge handler')
      assert.ok(mainSrc.includes('getHubNotes: () => hubNotes'), 'main.js passes getHubNotes to hub bridge handler')
      assert.ok(mainSrc.includes('hub_reminder_*') && mainSrc.includes('hub_calendar_*'), 'hub AI context mentions hub_reminder_*/hub_calendar_* tools')
      assert.ok(mainSrc.includes('hub_note_save') && mainSrc.includes('hub_note_*'), 'hub AI context guides notes to hub_note_*')
      assert.ok(!mainSrc.includes('你可以通过 bongproject MCP 工具查询和管理项目、文献、资产、任务、提醒、日历与笔记'), 'hub AI context no longer misleads model to bongproject MCP for reminders/calendar')
      const railSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/GlobalHubRail.vue'), 'utf8')
      assert.ok(railSrc.includes('@contextmenu.prevent.stop="openShotMenu"'), 'GlobalHubRail screenshot button has contextmenu handler')
      assert.ok(railSrc.includes('bp-shot-context-menu') && railSrc.includes('隐藏窗口截图') && railSrc.includes('hideMainWindow: true'), 'GlobalHubRail screenshot context menu offers hidden-window capture')
      assert.ok(railSrc.includes('watch(() => route.fullPath, closeShotMenu)'), 'GlobalHubRail persistent rail closes shot menu on route change')
      assert.ok(railSrc.includes("label: '便签'") && railSrc.includes("to: '/hub/notes'") && railSrc.includes("route.name === 'HubNotes'"), 'GlobalHubRail exposes 便签 tab for /hub/notes')
      const routerSrc = fs.readFileSync(path.resolve(__dirname, '../src/router/index.js'), 'utf8')
      assert.ok(routerSrc.includes("path: '/hub/notes'") && routerSrc.includes("name: 'HubNotes'"), 'router registers /hub/notes HubNotes')
      const notesViewSrc = fs.readFileSync(path.resolve(__dirname, '../src/views/NotesView.vue'), 'utf8')
      assert.ok(notesViewSrc.includes('props.projectId === 0') && notesViewSrc.includes("domain === 'notes'"), 'NotesView hub mode subscribes notes domain changes')
    }

    // hub-tools MCP config only in hub workspace and preserves disabled flag
    const entry = { command: ['/usr/bin/true'], environment: { BONGPROJECT_USER_DATA: tmp, ELECTRON_RUN_AS_NODE: '1' } }
    hubCapabilities.ensureHubToolsMcpConfig(entry)
    const wsCfg = JSON.parse(fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8'))
    assert.ok(wsCfg.mcp?.servers?.['hub-tools'], 'hub-tools MCP written into workspace mcp.servers')
    assert.ok(!JSON.stringify(globalCfg.mcp.servers || {}).includes('hub-tools'), 'hub-tools never written to global mcp')
    wsCfg.mcp.servers['hub-tools'].disabled = true
    fs.writeFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), JSON.stringify(wsCfg, null, 2))
    hubCapabilities.ensureHubToolsMcpConfig(entry)
    assert.equal(JSON.parse(fs.readFileSync(path.join(hubCapabilities.workspaceDir, 'opencode.json'), 'utf8')).mcp.servers['hub-tools'].disabled, true, 'user disabled flag preserved')

    await client.close()
    client = null
    console.log('hub-mcp check passed')
  } finally {
    try { await client?.close() } catch { /* ignore */ }
    try { await bridge?.close() } catch { /* ignore */ }
    try { database?.db?.close() } catch { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
