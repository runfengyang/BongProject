const fs = require('node:fs')
const path = require('node:path')

const SAFE_ID = /^[a-z0-9][a-z0-9._-]*$/i

function safeSkillTarget(root, id) {
  const dir = String(id || '').trim()
  if (!dir || !SAFE_ID.test(dir)) throw new Error('无效的技能 id')
  const full = path.join(root, dir)
  if (path.dirname(full) !== root) throw new Error('无效的技能路径')
  if (!fs.existsSync(path.join(full, 'SKILL.md'))) throw new Error(`找不到技能「${dir}」`)
  return full
}

function updateSkillMarkdown(raw, { description, content }) {
  const match = String(raw || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  let fm = match ? match[1] : ''
  let body = match ? match[2] : String(raw || '')
  if (typeof description === 'string') {
    const esc = JSON.stringify(description)
    if (/^description:\s*.*$/m.test(fm)) fm = fm.replace(/^description:\s*.*$/m, `description: ${esc}`)
    else fm = `${fm ? fm.trimEnd() + '\n' : ''}description: ${esc}`
  }
  if (typeof content === 'string') {
    const c = content.trim()
    body = c.startsWith('---') ? c : `${c}\n`
    if (body.startsWith('---')) return `${body.endsWith('\n') ? body : `${body}\n`}`
  }
  return `---\n${fm.trim()}\n---\n\n${body.replace(/^\n+/, '')}`
}

const pickField = (obj, ...keys) => {
  for (const k of keys) if (obj?.[k] !== undefined) return obj[k]
  return undefined
}

const localTodayKey = () => new Date().toLocaleDateString('sv-SE')

function checkDateKey(value, field) {
  if (value === undefined) return undefined
  if (value === null || value === '') return ''
  const s = String(value).trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${field} 日期格式应为 YYYY-MM-DD`)
  return s
}

function checkClockTime(value, field) {
  if (value === undefined) return undefined
  if (value === null || value === '') return ''
  const s = String(value).trim()
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new Error(`${field} 时间格式应为 24 小时制 HH:mm`)
  return s
}

function shiftKeyDays(dateKey, days) {
  const ms = Date.parse(`${dateKey}T00:00:00Z`) + days * 86400000
  return new Date(ms).toISOString().slice(0, 10)
}

function resolveNamedId(items, id, name, label) {
  if (id !== undefined && id !== null && id !== '') return Number(id)
  if (name !== undefined && name !== null && String(name).trim()) {
    const needle = String(name).trim().toLowerCase()
    const hit = items.find(i => String(i.name || '').toLowerCase() === needle)
      || items.find(i => String(i.name || '').toLowerCase().includes(needle))
    if (!hit) throw new Error(`${label}「${name}」不存在，可选：${items.map(i => i.name).join('、') || '（空）'}`)
    return Number(hit.id)
  }
  return undefined
}

function noteIdsFrom(args = {}) {
  const raw = args.ids !== undefined ? args.ids : (args.id ?? args.noteId)
  const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw])
  const ids = list.map(Number).filter(n => Number.isInteger(n) && n > 0)
  if (!ids.length || ids.length !== list.length) throw new Error('缺少有效的便签 id 或 ids（正整数）')
  return [...new Set(ids)]
}

function hubIdsFrom(args = {}) {
  const raw = args.ids !== undefined ? args.ids : (args.id !== undefined ? [args.id] : [])
  const ids = (Array.isArray(raw) ? raw : [raw]).map(Number).filter(n => Number.isInteger(n) && n > 0)
  if (!ids.length) throw new Error('缺少有效的 id 或 ids（正整数）')
  return ids
}

const REMINDER_PRIORITIES = new Set(['无', '低', '中', '高'])
function normalizeReminderPriority(value) {
  if (value === undefined) return undefined
  const raw = String(value).trim()
  const alias = { none: '无', low: '低', medium: '中', high: '高' }[raw.toLowerCase()] || raw
  if (!REMINDER_PRIORITIES.has(alias)) throw new Error('priority 只能是 无 / 低 / 中 / 高')
  return alias
}

function reminderPatchFrom(args = {}) {
  const patch = {}
  const put = (k, v) => { if (v !== undefined) patch[k] = v }
  if (args.title !== undefined) put('title', String(args.title).trim())
  put('list_id', pickField(args, 'listId', 'list_id'))
  put('section_id', pickField(args, 'sectionId', 'section_id'))
  put('date', checkDateKey(args.date, 'date'))
  put('due_time', checkClockTime(pickField(args, 'dueTime', 'due_time'), 'dueTime'))
  put('remind_time', checkClockTime(pickField(args, 'remindTime', 'remind_time'), 'remindTime'))
  put('priority', normalizeReminderPriority(args.priority))
  put('notes', args.notes !== undefined ? String(args.notes) : undefined)
  put('tags', args.tags !== undefined ? String(args.tags) : undefined)
  put('url', args.url !== undefined ? String(args.url) : undefined)
  const flagged = pickField(args, 'isFlagged', 'is_flagged')
  if (flagged !== undefined) put('is_flagged', Boolean(flagged))
  const completed = pickField(args, 'isCompleted', 'is_completed')
  if (completed !== undefined) put('is_completed', Boolean(completed))
  put('recurrence_type', pickField(args, 'recurrenceType', 'recurrence_type'))
  put('recurrence_value', pickField(args, 'recurrenceValue', 'recurrence_value'))
  put('recurrence_end_date', checkDateKey(pickField(args, 'recurrenceEndDate', 'recurrence_end_date'), 'recurrenceEndDate'))
  put('project_id', pickField(args, 'projectId', 'project_id'))
  return patch
}

function reminderView(r) {
  return {
    id: r.id,
    title: r.title,
    date: r.date || '',
    due_time: r.due_time || '',
    remind_time: r.remind_time || '',
    is_completed: Boolean(r.is_completed),
    priority: r.priority || '无',
    is_flagged: Boolean(r.is_flagged),
    list_id: r.list_id ?? null,
    list_name: r.list_name || '',
    section_id: r.section_id ?? null,
    section_name: r.section_name || '',
    tags: r.tags || '',
    notes: r.notes || '',
    url: r.url || '',
    recurrence_type: r.recurrence_type || 'none',
    recurrence_value: r.recurrence_value || '',
    recurrence_end_date: r.recurrence_end_date || '',
    project_id: r.project_id || 0
  }
}

function attachReminderSubtasks(p, views) {
  if (!views.length) return views
  const map = new Map()
  for (const s of p.getDailySubtasksByTaskIds(views.map(v => v.id))) {
    const key = Number(s.daily_task_id)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push({ id: s.id, reminder_id: key, title: s.title, is_completed: Boolean(s.is_completed) })
  }
  for (const v of views) v.subtasks = map.get(Number(v.id)) || []
  return views
}

function eventPatchFrom(args = {}) {
  const patch = {}
  const put = (k, v) => { if (v !== undefined) patch[k] = v }
  if (args.title !== undefined) put('title', String(args.title).trim())
  put('kind', args.kind)
  put('calendar_id', pickField(args, 'calendarId', 'calendar_id'))
  put('start_date', checkDateKey(pickField(args, 'startDate', 'start_date'), 'startDate'))
  put('end_date', checkDateKey(pickField(args, 'endDate', 'end_date'), 'endDate'))
  put('start_time', checkClockTime(pickField(args, 'startTime', 'start_time'), 'startTime'))
  put('end_time', checkClockTime(pickField(args, 'endTime', 'end_time'), 'endTime'))
  const allDay = pickField(args, 'allDay', 'all_day')
  if (allDay !== undefined) put('all_day', Boolean(allDay))
  put('location', args.location !== undefined ? String(args.location) : undefined)
  put('notes', args.notes !== undefined ? String(args.notes) : undefined)
  put('recurrence_type', pickField(args, 'recurrenceType', 'recurrence_type'))
  put('recurrence_value', pickField(args, 'recurrenceValue', 'recurrence_value'))
  const recEnd = pickField(args, 'recurrenceEndDate', 'recurrence_end_date')
  if (recEnd !== undefined) put('recurrence_end_date', checkDateKey(recEnd, 'recurrenceEndDate') || null)
  return patch
}

function eventView(e, calMap) {
  return {
    id: e.id,
    calendar_id: e.calendar_id,
    calendar_name: calMap?.get(Number(e.calendar_id)) || '',
    title: e.title,
    kind: e.kind || 'event',
    start_date: e.start_date,
    end_date: e.end_date || e.start_date,
    start_time: e.start_time || '',
    end_time: e.end_time || '',
    all_day: Boolean(e.all_day),
    location: e.location || '',
    notes: e.notes || '',
    recurrence_type: e.recurrence_type || 'none',
    recurrence_value: e.recurrence_value || '',
    recurrence_end_date: e.recurrence_end_date || null,
    project_id: e.project_id || 0
  }
}

function taskPatchFrom(args = {}) {
  const patch = {}
  const put = (k, v) => { if (v !== undefined) patch[k] = v }
  const name = pickField(args, 'name', 'title')
  if (name !== undefined) put('name', String(name).trim())
  put('project_id', pickField(args, 'projectId', 'project_id'))
  put('status', args.status)
  put('priority', args.priority)
  put('due_date', checkDateKey(pickField(args, 'dueDate', 'due_date'), 'dueDate'))
  const desc = pickField(args, 'description', 'notes')
  if (desc !== undefined) put('description', String(desc))
  put('tags', args.tags !== undefined ? String(args.tags) : undefined)
  const est = pickField(args, 'estimatedMinutes', 'estimated_minutes')
  if (est !== undefined) put('estimated_minutes', Number(est) || 0)
  put('assignee', args.assignee !== undefined ? String(args.assignee) : undefined)
  const completed = pickField(args, 'isCompleted', 'is_completed')
  if (completed !== undefined) put('is_completed', Boolean(completed))
  return patch
}

function taskView(t) {
  return {
    id: t.id,
    project_id: t.project_id,
    project_name: t.project_name || '',
    name: t.name,
    status: t.status,
    priority: t.priority,
    due_date: t.due_date || '',
    description: t.description || '',
    tags: t.tags || '',
    assignee: t.assignee || '',
    estimated_minutes: t.estimated_minutes || 0,
    is_archived: Boolean(t.is_archived)
  }
}

function reminderListPayloadFrom(args = {}) {
  const out = {}
  if (args.name !== undefined) out.name = String(args.name).trim()
  if (args.color !== undefined) out.color = String(args.color)
  if (args.icon !== undefined) out.icon = String(args.icon)
  const iconType = pickField(args, 'iconType', 'icon_type')
  if (iconType !== undefined) out.icon_type = iconType
  if (args.kind !== undefined) out.kind = args.kind
  const pinned = pickField(args, 'isPinned', 'is_pinned')
  if (pinned !== undefined) out.is_pinned = Boolean(pinned)
  const order = pickField(args, 'sortOrder', 'sort_order')
  if (order !== undefined) out.sort_order = Number(order) || 0
  return out
}

// 供主进程桥接调用：主页 AI 专属 MCP 的全部动作都映射到主进程里的实时服务。
// 绝不读写 BongMaster 库；技能/插件/连接器/工具集改动都只作用于大总管 workspace / hub 目录。
function createHubBridgeHandler({ getHubCapabilities, getLearning, getPlannerHub, getHubNotes, emitChange = () => {} }) {
  const svc = () => {
    const s = getHubCapabilities()
    if (!s) throw new Error('主页 AI 工具服务尚未就绪')
    return s
  }
  const learning = () => {
    const l = getLearning()
    if (!l) throw new Error('学习服务尚未就绪')
    return l
  }
  const hubNotesSvc = () => {
    const s = getHubNotes?.()
    if (!s) throw new Error('主页便签服务尚未就绪')
    return s
  }
  const planner = () => {
    const p = typeof getPlannerHub === 'function' ? getPlannerHub() : null
    if (!p) throw new Error('主页提醒/日历服务尚未就绪')
    return p
  }

  const actions = {
    hub_overview: {
      run: async () => {
        const h = svc()
        const [plugins, mcps, toolsets] = await Promise.all([h.pluginsOverview(), h.mcpsOverview(), Promise.resolve(h.toolsetsOverview())])
        const info = learning().info({ hub: true })
        const counts = h.libraryItems({ limit: 1 }).counts
        const profile = h.aiProfile()
        let plannerSummary = null
        try {
          if (typeof getPlannerHub === 'function' && getPlannerHub()) {
            const p = getPlannerHub()
            const t = localTodayKey()
            const rems = p.getReminders()
            plannerSummary = {
              today: t,
              openReminders: rems.filter(r => !r.is_completed).length,
              todayReminders: rems.filter(r => !r.is_completed && r.date === t).length,
              openTasks: p.getAllTasks().filter(x => x.status !== '已完成' && !x.is_archived).length
            }
          }
        } catch { plannerSummary = null }
        return {
          plugins: plugins.plugins,
          connectors: mcps.servers,
          toolsets: toolsets.groups,
          skills: { learnedCount: info.learned?.length || 0, learned: (info.learned || []).map(s => ({ dir: s.dir, name: s.name, description: s.description })) },
          learningEnabled: info.enabled,
          libraryCounts: counts,
          aiProfile: profile.stats,
          planner: plannerSummary
        }
      }
    },

    hub_plugin_list: { run: async ({ marketQuery = '' } = {}) => {
      const h = svc()
      const out = await h.pluginsOverview()
      if (marketQuery) out.market = (await h.pluginsMarket({ query: String(marketQuery).slice(0, 100) })).rows.slice(0, 20)
      return out
    } },
    hub_plugin_install: { write: true, domain: 'plugins', timeoutMs: 100000, run: async ({ spec } = {}) => {
      const r = await svc().installPlugin(String(spec || ''))
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_uninstall: { write: true, domain: 'plugins', timeoutMs: 80000, run: async ({ packageName } = {}) => {
      const r = await svc().removePlugin(String(packageName || ''))
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_set_enabled: { write: true, domain: 'plugins', timeoutMs: 80000, run: async ({ packageName, enabled } = {}) => {
      const r = await svc().setPluginEnabled({ packageName: String(packageName || ''), enabled: Boolean(enabled) })
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_plugin_repair: { write: true, domain: 'plugins', timeoutMs: 120000, run: async ({ packageName } = {}) => svc().repairPlugin({ packageName: String(packageName || '') }) },
    hub_plugin_set_icon: { write: true, domain: 'plugins', run: async ({ packageName, icon } = {}) => svc().setPluginIcon({ packageName, icon }) },

    hub_skill_list: { run: async () => ({ skills: svc().listSkills() }) },
    hub_skill_market: { run: async ({ query = '', limit = 30 } = {}) => {
      const cat = await svc().skillsCatalog({ refresh: false })
      const needle = String(query || '').trim().toLowerCase()
      const rows = (Array.isArray(cat.rows) ? cat.rows : []).filter(row => {
        if (!needle) return true
        const hay = `${row.id || ''} ${row.name || ''} ${row.description || ''} ${row.title || ''} ${(row.category || '')} ${(Array.isArray(row.tags) ? row.tags.join(' ') : '')}`.toLowerCase()
        return needle.split(/\s+/).every(part => hay.includes(part))
      })
      return { total: rows.length, items: rows.slice(0, Math.min(80, Math.max(1, Number(limit) || 30))).map(r => ({ id: r.id, name: r.name, title: r.title || '', description: r.description || '', category: r.category || '', source: r.source || '' })) }
    } },
    hub_skill_install: { write: true, domain: 'skills', timeoutMs: 120000, run: async ({ skillId } = {}) => {
      const needle = String(skillId || '').trim()
      const cat = await svc().skillsCatalog({ refresh: false })
      const row = (cat.rows || []).find(r => r.id === needle || r.name === needle)
      if (!row) throw new Error(`技能市场里没有找到「${needle}」，请先用 hub_skill_market 搜索确认 id`)
      return svc().installSkill(row)
    } },
    hub_skill_set_enabled: { write: true, domain: 'skills', run: async ({ id, kind = 'hub', enabled } = {}) => {
      const r = await svc().setSkillEnabled(String(id || ''), Boolean(enabled), kind === 'learning' ? 'learning' : 'hub')
      await svc().refreshPluginSkillIds().catch(() => [])
      return r
    } },
    hub_skill_delete: { write: true, domain: 'skills', timeoutMs: 90000, run: async ({ id, kind = 'hub' } = {}) => svc().deleteSkill(String(id || ''), kind === 'learning' ? 'learning' : 'hub') },
    hub_skill_edit: { write: true, domain: 'skills', run: async ({ id, kind = 'hub', description, content } = {}) => {
      const h = svc()
      const root = kind === 'learning' ? h.hubLearningDir() : h.skillsDir
      if (!root) throw new Error('技能目录不可用')
      const dir = safeSkillTarget(root, id)
      if (description === undefined && content === undefined) throw new Error('至少提供 description 或 content 一项')
      const file = path.join(dir, 'SKILL.md')
      fs.writeFileSync(file, updateSkillMarkdown(fs.readFileSync(file, 'utf8'), { description, content }), 'utf8')
      await h.refreshSkillRuntime().catch(() => {})
      return { ok: true, id: String(id), kind }
    } },

    hub_connector_list: { run: async () => svc().mcpsOverview() },
    hub_connector_save: { write: true, domain: 'connectors', run: async args => {
      const input = { ...args }
      if (input.headers && typeof input.headers !== 'object') delete input.headers
      if (input.environment && typeof input.environment !== 'object') delete input.environment
      return svc().saveMcp(input)
    } },
    hub_connector_remove: { write: true, domain: 'connectors', run: async ({ name } = {}) => svc().removeMcp(String(name || '')) },
    hub_connector_set_enabled: { write: true, domain: 'connectors', run: async ({ name, enabled } = {}) => svc().toggleMcp({ name: String(name || ''), enabled: Boolean(enabled) }) },

    hub_toolset_list: { run: async () => svc().toolsetsOverview() },
    hub_toolset_set_permission: { write: true, domain: 'toolsets', run: async ({ id, effect } = {}) => svc().setToolsetPermission({ id: String(id || ''), effect: String(effect || '') }) },

    hub_learning_set_enabled: { write: true, domain: 'learning', run: async ({ enabled } = {}) => {
      const info = learning().setEnabled(Boolean(enabled), { hub: true })
      return { enabled: info.enabled }
    } },
    hub_skill_consolidate: { write: true, domain: 'learning', timeoutMs: 200000, run: async ({ full = false } = {}) => learning().consolidate({ full: Boolean(full), hub: true }) },
    hub_memory_update: { write: true, domain: 'learning', run: async ({ target = 'user', mode = 'set', content = '' } = {}) => {
      const l = learning()
      const root = l.hubSkillsDir
      if (!root) throw new Error('主页记忆目录不可用')
      const t = ['user', 'memory', 'all'].includes(target) ? target : 'user'
      const m = ['set', 'append', 'clear'].includes(mode) ? mode : 'set'
      if (m === 'clear' || t === 'all') {
        if (m === 'clear') return { memory: l.clearMemory(t, { hub: true }) }
      }
      const dir = path.join(root, '.learning')
      fs.mkdirSync(dir, { recursive: true })
      const targets = t === 'all' ? ['user', 'memory'] : [t]
      for (const key of targets) {
        const file = path.join(dir, key === 'user' ? 'USER.md' : 'MEMORY.md')
        const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
        const next = m === 'append' ? `${prev.replace(/\s*$/, '')}\n${String(content || '').trim()}\n` : `${String(content || '').trim()}\n`
        fs.writeFileSync(file, next, 'utf8')
      }
      return { ok: true, memory: l.readMemory(root) }
    } },

    hub_library_list: { run: async args => svc().libraryItems(args || {}) },
    hub_library_set_hidden: { write: true, domain: 'library', run: async ({ paths, hidden = true } = {}) => svc().librarySetHidden({ paths, hidden }) },
    hub_library_delete_file: { write: true, domain: 'library', run: async ({ path: filePath } = {}) => svc().libraryDeleteFile(filePath) },

    // ---- 主页「提醒」「日历」「任务看板」：直接走 PlannerHubService（本地库，服务自身 emit 触发 hub:changed 刷新界面，勿重复 emitChange） ----
    hub_reminder_list: { run: async (args = {}) => {
      const p = planner()
      const lists = p.getReminderLists()
      const sections = p.getReminderSections().map(s => ({ id: s.id, list_id: s.list_id, name: s.name, sort_order: s.sort_order, is_collapsed: s.is_collapsed }))
      if (args.id !== undefined && args.id !== null && args.id !== '') {
        const r = p.getReminderByHubId(Number(args.id))
        if (!r || r.deleted_at) throw new Error(`提醒不存在或已删除：${args.id}`)
        return { today: localTodayKey(), lists, sections, total: 1, reminders: attachReminderSubtasks(p, [reminderView(r)]) }
      }
      const completed = args.completed || 'open'
      const date = args.date ? checkDateKey(args.date, 'date') : ''
      const from = args.from ? checkDateKey(args.from, 'from') : ''
      const to = args.to ? checkDateKey(args.to, 'to') : ''
      const needle = String(args.query || '').trim().toLowerCase()
      let rows = p.getReminders().filter(r => {
        if (completed === 'open' && r.is_completed) return false
        if (completed === 'done' && !r.is_completed) return false
        if (args.listId !== undefined && Number(r.list_id) !== Number(args.listId)) return false
        if (args.sectionId !== undefined && Number(r.section_id) !== Number(args.sectionId)) return false
        if (date && r.date !== date) return false
        if ((from || to) && !r.date) return false
        if (from && r.date < from) return false
        if (to && r.date > to) return false
        if (needle && !`${r.title} ${r.notes} ${r.tags}`.toLowerCase().includes(needle)) return false
        return true
      })
      if (date || from || to) {
        rows = [...rows].sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')) || String(a.due_time || '99:99').localeCompare(String(b.due_time || '99:99')))
      }
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 200))
      const total = rows.length
      rows = rows.slice(0, limit)
      return { today: localTodayKey(), lists, sections, total, reminders: attachReminderSubtasks(p, rows.map(reminderView)) }
    } },
    hub_reminder_create: { run: async (args = {}) => {
      const p = planner()
      const data = reminderPatchFrom(args)
      if (!data.title) throw new Error('提醒标题 title 不能为空')
      if (args.date === undefined) data.date = localTodayKey()
      const listId = resolveNamedId(p.getReminderLists(), data.list_id, args.listName ?? args.list_name, '提醒列表')
      if (listId !== undefined) data.list_id = listId
      const created = p.createReminder(data)
      return attachReminderSubtasks(p, [reminderView(created)])[0]
    } },
    hub_reminder_update: { run: async (args = {}) => {
      const p = planner()
      const id = Number(args.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的提醒 id')
      const patch = reminderPatchFrom(args)
      if (args.listName !== undefined || args.list_name !== undefined) {
        patch.list_id = resolveNamedId(p.getReminderLists(), undefined, args.listName ?? args.list_name, '提醒列表')
      }
      if (!Object.keys(patch).length) {
        const cur = p.getReminderByHubId(id)
        if (!cur || cur.deleted_at) throw new Error(`提醒不存在：${id}`)
        return attachReminderSubtasks(p, [reminderView(cur)])[0]
      }
      const updated = p.updateReminder(id, patch)
      if (!updated) throw new Error(`提醒不存在：${id}`)
      return attachReminderSubtasks(p, [reminderView(updated)])[0]
    } },
    hub_reminder_complete: { run: async (args = {}) => {
      const p = planner()
      const id = Number(args.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的提醒 id')
      const res = p.toggleReminderComplete(id, args.completed !== undefined ? Boolean(args.completed) : true)
      if (!res) throw new Error(`提醒不存在：${id}`)
      return { reminder: reminderView(res.reminder), next: res.next ? reminderView(res.next) : null }
    } },
    hub_reminder_delete: { run: async (args = {}) => {
      const p = planner()
      const ids = hubIdsFrom(args)
      for (const id of ids) p.deleteReminder(id)
      return { ok: true, deletedIds: ids }
    } },
    hub_reminder_restore: { run: async (args = {}) => {
      const p = planner()
      return p.restoreReminders(hubIdsFrom(args))
    } },
    hub_reminder_list_create: { run: async (args = {}) => planner().createReminderList(reminderListPayloadFrom(args)) },
    hub_reminder_list_update: { run: async (args = {}) => {
      const updated = planner().updateReminderList(Number(args.id), reminderListPayloadFrom(args))
      if (!updated) throw new Error(`提醒列表不存在：${args.id}`)
      return updated
    } },
    hub_reminder_list_delete: { run: async (args = {}) => planner().deleteReminderList(Number(args.id)) },
    hub_reminder_section_save: { run: async (args = {}) => {
      const p = planner()
      if (args.id !== undefined && args.id !== null && args.id !== '') {
        const patch = {}
        if (args.name !== undefined) patch.name = String(args.name).trim()
        if (args.isCollapsed !== undefined || args.is_collapsed !== undefined) patch.is_collapsed = Boolean(pickField(args, 'isCollapsed', 'is_collapsed')) ? 1 : 0
        const updated = p.updateReminderSection(Number(args.id), patch)
        if (!updated) throw new Error(`提醒分组不存在：${args.id}`)
        return updated
      }
      const listId = resolveNamedId(p.getReminderLists(), args.listId ?? args.list_id, args.listName ?? args.list_name, '提醒列表')
      if (!listId) throw new Error('新建提醒分组需要 listId 或 listName')
      return p.createReminderSection(listId, { name: String(args.name || '分组').trim() || '分组' })
    } },
    hub_reminder_section_delete: { run: async (args = {}) => planner().deleteReminderSection(Number(args.id)) },
    hub_reminder_subtask_save: { run: async (args = {}) => {
      const p = planner()
      if (args.id !== undefined && args.id !== null && args.id !== '') {
        const patch = {}
        if (args.title !== undefined) patch.title = String(args.title).trim()
        const completed = pickField(args, 'isCompleted', 'is_completed')
        if (completed !== undefined) patch.is_completed = completed ? 1 : 0
        const updated = p.updateDailySubtask(Number(args.id), patch)
        if (!updated) throw new Error(`子任务不存在：${args.id}`)
        return updated
      }
      const reminderId = Number(args.reminderId ?? args.reminder_id)
      if (!Number.isInteger(reminderId) || reminderId <= 0) throw new Error('新建子任务需要所属提醒的 reminderId')
      return p.createDailySubtask(reminderId, { title: String(args.title || '').trim(), is_completed: pickField(args, 'isCompleted', 'is_completed') ? 1 : 0 })
    } },
    hub_reminder_subtask_delete: { run: async (args = {}) => planner().deleteDailySubtask(Number(args.id)) },

    hub_calendar_events: { run: async (args = {}) => {
      const p = planner()
      const today = localTodayKey()
      const startDate = checkDateKey(pickField(args, 'startDate', 'start_date', 'from'), 'startDate') || today
      const endDate = checkDateKey(pickField(args, 'endDate', 'end_date', 'to'), 'endDate') || shiftKeyDays(startDate, 13)
      const data = p.getCalendarData(startDate, endDate)
      const calMap = new Map((data.calendars || []).map(c => [Number(c.id), c.name || '']))
      const calendarId = pickField(args, 'calendarId', 'calendar_id')
      const needle = String(args.query || '').trim().toLowerCase()
      const events = (data.events || []).filter(e => {
        if (calendarId !== undefined && Number(e.calendar_id) !== Number(calendarId)) return false
        if (args.kind && e.kind !== args.kind) return false
        if (needle && !`${e.title} ${e.notes} ${e.location}`.toLowerCase().includes(needle)) return false
        return true
      }).map(e => eventView(e, calMap))
      const overrides = (data.overrides || []).filter(o => !o.occurrence_date || (o.occurrence_date >= startDate && o.occurrence_date <= endDate))
      return { today, startDate, endDate, calendars: data.calendars || [], total: events.length, events, overrides }
    } },
    hub_calendar_event_create: { run: async (args = {}) => {
      const p = planner()
      const data = eventPatchFrom(args)
      if (!data.title) throw new Error('日程标题 title 不能为空')
      if (!data.start_date) throw new Error('开始日期 startDate 必填（YYYY-MM-DD）')
      data.end_date = data.end_date || data.start_date
      const calId = resolveNamedId(p.calendarList(), data.calendar_id, args.calendarName ?? args.calendar_name, '日历分类')
      if (calId !== undefined) data.calendar_id = calId
      if (data.all_day === undefined) data.all_day = data.kind === 'reminder' ? true : !data.start_time
      if (data.all_day !== true && data.start_time && !data.end_time) {
        const [h, m] = data.start_time.split(':').map(Number)
        const total = h * 60 + m + 60
        if (total < 1440) data.end_time = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
        else {
          data.end_time = '00:00'
          data.end_date = shiftKeyDays(data.end_date || data.start_date, 1)
        }
      }
      return eventView(p.createCalendarEvent(data))
    } },
    hub_calendar_event_update: { run: async (args = {}) => {
      const p = planner()
      const id = Number(args.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的日程 id')
      const data = eventPatchFrom(args)
      if (args.calendarName !== undefined || args.calendar_name !== undefined) {
        data.calendar_id = resolveNamedId(p.calendarList(), undefined, args.calendarName ?? args.calendar_name, '日历分类')
      }
      if ((data.start_time || data.end_time) && data.all_day === undefined) data.all_day = false
      const updated = p.updateCalendarEvent(id, data, {
        scope: args.scope || 'all',
        occurrenceDate: args.occurrenceDate ?? args.occurrence_date
      })
      const calMap = new Map(p.calendarList().map(c => [Number(c.id), c.name || '']))
      return updated && updated.id !== undefined && updated.start_date !== undefined ? eventView(updated, calMap) : updated
    } },
    hub_calendar_event_delete: { run: async (args = {}) => {
      const p = planner()
      const id = Number(args.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的日程 id')
      return p.deleteCalendarEvent(id, { scope: args.scope || 'all', occurrenceDate: args.occurrenceDate ?? args.occurrence_date })
    } },
    hub_calendar_event_restore: { run: async (args = {}) => {
      const snapshot = args.snapshot && typeof args.snapshot === 'object' ? args.snapshot : null
      if (!snapshot) throw new Error('需要 hub_calendar_event_delete 返回的 snapshot 对象')
      return { ok: Boolean(planner().restoreCalendarEvents(snapshot)) }
    } },
    hub_calendar_create: { run: async (args = {}) => planner().createCalendar({
      name: String(args.name || '').trim(),
      color: args.color || '#3b82f6',
      ...(args.isVisible !== undefined || args.is_visible !== undefined ? { is_visible: Boolean(pickField(args, 'isVisible', 'is_visible')) } : {})
    }) },
    hub_calendar_update: { run: async (args = {}) => {
      const data = {}
      if (args.name !== undefined) data.name = String(args.name).trim()
      if (args.color !== undefined) data.color = String(args.color)
      if (args.isVisible !== undefined || args.is_visible !== undefined) data.is_visible = Boolean(pickField(args, 'isVisible', 'is_visible')) ? 1 : 0
      const updated = planner().updateCalendar(Number(args.id), data)
      if (!updated) throw new Error(`日历分类不存在：${args.id}`)
      return updated
    } },
    hub_calendar_delete: { run: async (args = {}) => planner().deleteCalendar(Number(args.id)) },

    hub_task_list: { run: async (args = {}) => {
      const p = planner()
      const needle = String(args.query || '').trim().toLowerCase()
      const status = args.status || 'all'
      let rows = p.getAllTasks().filter(t => {
        if (!args.includeArchived && t.is_archived) return false
        if (status !== 'all' && t.status !== status) return false
        if (args.projectId !== undefined && Number(t.project_id) !== Number(args.projectId)) return false
        if (needle && !`${t.name} ${t.description} ${t.tags} ${t.project_name}`.toLowerCase().includes(needle)) return false
        return true
      })
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 200))
      const total = rows.length
      rows = rows.slice(0, limit).map(taskView)
      return { total, tasks: rows }
    } },
    hub_task_create: { run: async (args = {}) => {
      const p = planner()
      const data = taskPatchFrom(args)
      if (!data.name) throw new Error('任务名称 name 不能为空')
      const pid = resolveNamedId(p.getAllProjects(), data.project_id, args.projectName ?? args.project_name, '项目')
      data.project_id = pid || 0
      return taskView(p.createTask(data))
    } },
    hub_task_update: { run: async (args = {}) => {
      const p = planner()
      if (args.restore) return p.restoreEntities('tasks', hubIdsFrom(args))
      const id = Number(args.id)
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的任务 id')
      const data = taskPatchFrom(args)
      if (args.projectName !== undefined || args.project_name !== undefined) {
        data.project_id = resolveNamedId(p.getAllProjects(), undefined, args.projectName ?? args.project_name, '项目')
      }
      if (!Object.keys(data).length) {
        const cur = p.getAllTasks().find(t => Number(t.id) === id)
        if (!cur) throw new Error(`任务不存在：${id}`)
        return taskView(cur)
      }
      const updated = p.updateTask(id, data)
      if (!updated) throw new Error(`任务不存在：${id}`)
      return taskView(updated)
    } },
    hub_task_delete: { run: async (args = {}) => {
      const p = planner()
      const ids = hubIdsFrom(args)
      for (const id of ids) p.deleteTask(id)
      return { ok: true, deletedIds: ids }
    } },

    // ---- 主页「便签」（/hub/notes，杂项便签，独立 hub_notes 表，与项目便签隔离） ----
    hub_note_list: { run: async (args = {}) => {
      const s = hubNotesSvc()
      const scope = args.archived || 'active'
      if (!['active', 'archived', 'all'].includes(scope)) throw new Error('archived 只能是 active / archived / all')
      const cat = args.category !== undefined ? String(args.category) : ''
      const needle = String(args.query || '').trim().toLowerCase()
      const includeContent = Boolean(args.includeContent ?? args.include_content)
      const all = s.listNotes(0).filter(n => {
        if (scope === 'active' && n.is_archived) return false
        if (scope === 'archived' && !n.is_archived) return false
        if (cat && n.category !== cat) return false
        if (needle && !`${n.title}\n${n.content}`.toLowerCase().includes(needle)) return false
        return true
      })
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 100))
      const notes = all.slice(0, limit).map(n => {
        if (includeContent) return n
        const { content, ...rest } = n
        return { ...rest, preview: String(content || '').slice(0, 240), contentLength: String(content || '').length }
      })
      return { total: all.length, categories: s.listCategories(0), notes }
    } },
    hub_note_get: { run: async (args = {}) => {
      const id = Number(pickField(args, 'id', 'noteId'))
      if (!Number.isInteger(id) || id <= 0) throw new Error('缺少有效的便签 id')
      const note = hubNotesSvc().getNote(0, id)
      if (!note) throw new Error(`主页便签不存在或已删除：${id}`)
      return note
    } },
    hub_note_save: { write: true, domain: 'notes', run: async (args = {}) => {
      const s = hubNotesSvc()
      const rawId = pickField(args, 'id', 'noteId')
      const patch = {}
      if (args.title !== undefined) patch.title = String(args.title)
      if (args.content !== undefined) patch.content = String(args.content)
      if (args.category !== undefined) patch.category = String(args.category)
      const pin = pickField(args, 'isPinned', 'is_pinned')
      const arc = pickField(args, 'isArchived', 'is_archived')
      if (pin !== undefined) patch.is_pinned = Boolean(pin)
      if (arc !== undefined) patch.is_archived = Boolean(arc)
      if (rawId === undefined || rawId === null || rawId === '') {
        let note = s.createNote(0, { title: patch.title || '', content: patch.content || '', category: patch.category || '' })
        if (patch.is_pinned !== undefined || patch.is_archived !== undefined) {
          note = s.updateNote(0, note.id, { is_pinned: patch.is_pinned, is_archived: patch.is_archived }).note
        }
        return { conflict: false, note }
      }
      const id = Number(rawId)
      if (!Number.isInteger(id) || id <= 0) throw new Error('无效的便签 id')
      return s.updateNote(0, id, patch, args.expectedHash ?? args.expected_hash)
    } },
    hub_note_delete: { write: true, domain: 'notes', run: async (args = {}) => {
      const s = hubNotesSvc()
      const ids = noteIdsFrom(args)
      for (const id of ids) {
        if (!s.deleteNote(0, id).deleted) throw new Error(`主页便签不存在或已删除：${id}`)
      }
      return { ok: true, deletedIds: ids }
    } },
    hub_note_restore: { write: true, domain: 'notes', run: async (args = {}) => {
      const s = hubNotesSvc()
      const ids = noteIdsFrom(args)
      return { ok: true, restored: ids.map(id => s.restoreNote(0, id)) }
    } },
    hub_note_categories: { run: async () => ({ categories: hubNotesSvc().listCategories(0) }) },
    hub_note_category_create: { write: true, domain: 'notes', run: async (args = {}) => {
      return { categories: hubNotesSvc().createCategory(0, args.name) }
    } },
    hub_note_category_delete: { write: true, domain: 'notes', run: async (args = {}) => {
      const s = hubNotesSvc()
      const res = s.deleteCategory(0, args.name)
      return { ...res, categories: s.listCategories(0) }
    } },

    hub_ai_profile: { run: async () => svc().aiProfile() }
  }

  return async function handleHubBridgeRequest({ action, args } = {}) {
    const spec = actions[String(action || '')]
    if (!spec) throw new Error(`不支持的主页工具动作：${action}`)
    const result = await spec.run(args || {})
    if (spec.write) emitChange(spec.domain || 'hub-tools')
    return result
  }
}

module.exports = { createHubBridgeHandler }
