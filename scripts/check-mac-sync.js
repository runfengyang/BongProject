const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalTaskService } = require('../electron/services/local-task-service')
const { PlannerHubService } = require('../electron/services/planner-hub-service')

// In-memory fake of macOS Reminders (AppleScript bridge contract): active pull + completedIds + list writes.
function createMockReminders() {
  const lists = new Map()
  const items = new Map()
  let seq = 100
  let clock = Date.now()
  const nextId = prefix => `${prefix}_${++seq}`
  const nextStamp = () => { clock += 1000; return clock }

  const pull = async ({ mappedListIds = [], listNames = [], mappedIds = [] } = {}) => {
    const relList = l => mappedListIds.includes(l.id) || listNames.includes(l.name)
    const rows = []
    for (const it of items.values()) {
      const l = lists.get(it.listId)
      if (!l || !relList(l) || it.completed) continue
      rows.push({ ...it, listName: l.name })
    }
    const allMacIds = rows.map(r => r.id)
    const missing = mappedIds.filter(id => !allMacIds.includes(id))
    const completedIds = missing.filter(id => items.get(id)?.completed)
    return {
      lists: [...lists.values()].map(l => ({ id: l.id, name: l.name })),
      reminders: rows,
      completedIds
    }
  }

  const applyLists = async ({ creates = [], renames = [] } = {}) => {
    const createdIds = []
    for (const item of creates) {
      const name = typeof item === 'string' ? item : item?.name
      let existing = [...lists.values()].find(l => l.name === name)
      if (!existing && name) {
        existing = { id: nextId('ml'), name }
        lists.set(existing.id, existing)
      }
      createdIds.push(existing ? existing.id : '')
    }
    for (const item of renames) {
      const l = lists.get(String(item.macListId))
      if (l) l.name = item.name
    }
    return { createdIds }
  }

  const applyChanges = async ({ creates = [], updates = [], deletes = [] } = {}) => {
    const createdIds = []
    for (const { listName, payload } of creates) {
      let l = [...lists.values()].find(x => x.name === listName)
      if (!l) { l = { id: nextId('ml'), name: listName }; lists.set(l.id, l) }
      const dueKind = payload.date ? (payload.is_all_day ? 2 : 1) : 0
      const id = nextId('mr')
      items.set(id, {
        id,
        listId: l.id,
        name: payload.title || '',
        body: payload.notes || '',
        completed: Boolean(payload.is_completed),
        completionDate: payload.is_completed ? '2026-12-28 10:00:00' : null,
        dueKind,
        dueDate: payload.date || null,
        dueTime: dueKind === 1 ? (payload.due_time || null) : null,
        priority: payload.priorityNumber || 0,
        flagged: Boolean(payload.is_flagged),
        modifiedMs: nextStamp()
      })
      createdIds.push(id)
    }
    for (const { macId, payload } of updates) {
      const it = items.get(String(macId))
      if (!it) continue
      it.name = payload.title || ''
      it.body = payload.notes || ''
      it.completed = Boolean(payload.is_completed)
      it.completionDate = it.completed ? (it.completionDate || '2026-12-28 10:00:00') : null
      it.flagged = Boolean(payload.is_flagged)
      it.priority = payload.priorityNumber || 0
      const dueKind = payload.date ? (payload.is_all_day ? 2 : 1) : 0
      it.dueKind = dueKind
      it.dueDate = payload.date || null
      it.dueTime = dueKind === 1 ? (payload.due_time || null) : null
      it.modifiedMs = nextStamp()
    }
    for (const { macId } of deletes) items.delete(String(macId))
    return { createdIds }
  }

  return {
    lists, items, pull, applyLists, applyChanges,
    seedList(name) { const l = { id: nextId('ml'), name }; lists.set(l.id, l); return l },
    seedItem(listId, fields) {
      const id = nextId('mr')
      items.set(id, { id, listId, name: '', body: '', completed: false, completionDate: null, dueKind: 0, dueDate: null, dueTime: null, priority: 0, flagged: false, modifiedMs: nextStamp(), ...fields })
      return items.get(id)
    }
  }
}

async function main() {
  await import('./reminder-mac-sync-test.mjs')
  await import('./calendar-mac-sync-test.mjs')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-mac-sync-check-'))
  let database
  try {
    database = new DatabaseService(path.join(tmp, 'database.db'))
    const localTasks = new LocalTaskService(database.db, tmp)
    const macReminders = createMockReminders()
    const calendarCalls = { pulls: [], applies: [] }
    const mockCalendar = {
      pullMonth: async payload => { calendarCalls.pulls.push(payload); return { calendar: '日程', calendars: [{ name: '日程', writable: true }], events: [] } },
      applyChanges: async payload => { calendarCalls.applies.push(payload); return { creates: 1, updates: 0, deletes: 0 } }
    }
    const hub = new PlannerHubService(database, {
      bongmaster: null,
      localTasks,
      userData: tmp,
      macRemindersService: macReminders,
      macCalendarService: mockCalendar
    })

    // Calendar bookkeeping + bridge delegation
    assert.deepEqual(hub.getMacSyncRecords(), [])
    hub.saveMacSyncRecords([{ local_key: '10:2026-12-28', mac_uid: 'uid-1', mac_calendar: '日程', last_local_updated: '100', last_mac_updated: '200' }])
    assert.equal(hub.getMacSyncRecords().length, 1)
    hub.saveMacSyncRecords([{ local_key: '10:2026-12-28', mac_uid: 'uid-2', mac_calendar: '日程', last_local_updated: '110', last_mac_updated: '210' }])
    assert.equal(hub.getMacSyncRecords()[0].mac_uid, 'uid-2')
    await hub.pullCalendarFromMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendarNames: ['日程'] })
    assert.equal(calendarCalls.pulls.length, 1)
    await hub.applyMacCalendarChanges({ creates: [{ title: 'x', startDate: '2026-12-28' }], updates: [], deletes: [] })
    assert.equal(calendarCalls.applies.length, 1)
    hub.deleteMacSyncRecords(['10:2026-12-28'])
    assert.deepEqual(hub.getMacSyncRecords(), [])

    // Seed local lists, reminders, and a project task (list_id NULL -> must NEVER sync to macOS Reminders).
    const workList = hub.createReminderList({ name: 'MacSyncWork' })
    const workListId = Number(workList.id)
    const rLocal = hub.createReminder({ title: '本地第一条', list_id: workListId, date: '2026-12-30', due_time: '09:30', priority: '高', notes: 'n1' })
    const localTask = localTasks.create(0, { title: '项目任务不应进Mac提醒', project_id: 0 })
    assert.ok(localTask?.task?.id || localTask?.id)
    // Ensure it really has list_id NULL in project_tasks.
    const taskRow = database.db.prepare('SELECT id, list_id FROM project_tasks WHERE title = ?').get('项目任务不应进Mac提醒')
    assert.ok(taskRow && taskRow.list_id === null, 'project task row has list_id NULL')

    // Pass 1: local -> mac push + list creation + mappings
    const s1 = await hub.syncRemindersWithMac()
    assert.ok(s1.macCreated >= 1, `pass1 should push local reminders to mac: ${JSON.stringify(s1)}`)
    assert.ok([...macReminders.items.values()].some(it => it.name === '本地第一条'))
    assert.ok(![...macReminders.items.values()].some(it => it.name === '项目任务不应进Mac提醒'), 'project task (list_id NULL) must not be pushed to macOS Reminders')
    assert.ok(macReminders.lists.size >= 2, 'mac lists created from local lists')

    // Pass 2: immediate second sync must be a pure no-op (idempotency / timestamp agreement)
    const s2 = await hub.syncRemindersWithMac()
    assert.deepEqual(s2, { listsCreated: 0, listsRenamed: 0, macCreated: 0, macUpdated: 0, macDeleted: 0, localCreated: 0, localUpdated: 0, localDeleted: 0, localCompleted: 0 }, `second sync must be no-op: ${JSON.stringify(s2)}`)

    // Mac -> local update
    const localRow1 = database.db.prepare('SELECT id FROM project_tasks WHERE title = ?').get('本地第一条')
    const macRec1 = database.db.prepare('SELECT mac_id FROM reminder_mac_sync WHERE local_id = ?').get(localRow1.id)
    assert.ok(macRec1, 'sync record saved for local reminder')
    const macItem1 = macReminders.items.get(macRec1.mac_id)
    macReminders.items.set(macItem1.id, { ...macItem1, name: 'Mac侧修改标题', modifiedMs: Date.now() + 3600_000 })
    const s3 = await hub.syncRemindersWithMac()
    assert.equal(s3.localUpdated, 1, `mac edit should update 1 local reminder: ${JSON.stringify(s3)}`)
    assert.equal(hub.getReminderByHubId(localRow1.id).title, 'Mac侧修改标题')
    const s3b = await hub.syncRemindersWithMac()
    assert.equal(s3b.localUpdated + s3b.macUpdated, 0, 'no loop after mac->local update')

    // Local -> mac update
    await new Promise(r => setTimeout(r, 1100))
    hub.updateReminder(localRow1.id, { title: '本地再改标题' })
    const s4 = await hub.syncRemindersWithMac()
    assert.equal(s4.macUpdated, 1, `local edit should update 1 mac reminder: ${JSON.stringify(s4)}`)
    assert.equal(macReminders.items.get(macRec1.mac_id).name, '本地再改标题')

    // Mac -> local create into mapped list
    macReminders.seedItem(macItem1.listId, { name: 'Mac新建提醒', dueKind: 1, dueDate: '2026-12-29', dueTime: '14:00' })
    const s5 = await hub.syncRemindersWithMac()
    assert.equal(s5.localCreated, 1, `new mac reminder should create local: ${JSON.stringify(s5)}`)
    const createdLocal = database.db.prepare('SELECT id, list_id, due_time FROM project_tasks WHERE title = ? AND deleted_at IS NULL').get('Mac新建提醒')
    assert.ok(createdLocal && Number(createdLocal.list_id) === workListId, 'imported reminder mapped to correct local list')

    // Mac complete -> local complete (non-recurring)
    const rec5 = database.db.prepare('SELECT mac_id FROM reminder_mac_sync WHERE local_id = ?').get(createdLocal.id)
    assert.ok(rec5, 'imported reminder got sync pair record')
    const macItem5 = macReminders.items.get(rec5.mac_id)
    macReminders.items.set(macItem5.id, { ...macItem5, completed: true, completionDate: '2026-12-28 11:00:00', modifiedMs: Date.now() + 7200_000 })
    const s6 = await hub.syncRemindersWithMac()
    assert.equal(s6.localCompleted, 1, `mac completion should complete local reminder: ${JSON.stringify(s6)}`)
    assert.equal(Number(hub.getReminderByHubId(createdLocal.id).is_completed), 1)

    // Local delete -> mac delete
    const macCountBeforeDelete = macReminders.items.size
    hub.deleteReminder(localRow1.id)
    const s7 = await hub.syncRemindersWithMac()
    assert.equal(s7.macDeleted, 1, `local soft-delete should delete mac reminder: ${JSON.stringify(s7)}`)
    assert.equal(macReminders.items.size, macCountBeforeDelete - 1)
    assert.ok(!database.db.prepare('SELECT local_id FROM reminder_mac_sync WHERE local_id = ?').get(localRow1.id), 'stale sync record removed after delete')

    // AppleScript script builders smoke check (no shell execution): escaping & list filter args
    const macCalMod = require('../electron/services/macos-calendar-service')
    const macRemMod = require('../electron/services/macos-reminders-service')
    const pullScript = macCalMod.buildPullScript('2026-12-01', '2026-12-31', ['日程'])
    assert.ok(pullScript.includes('tell application "Calendar"') && pullScript.includes('"日程"'))
    const remScript = macRemMod.buildApplyScript({ creates: [{ listName: '工作', payload: { title: 'a"b', notes: 'line1\nline2', date: '2026-12-28', is_all_day: true, priorityNumber: 1 } }], updates: [], deletes: [] })
    assert.ok(remScript.includes('tell application "Reminders"') && remScript.includes('ASCII character 10'))
    assert.ok(remScript.includes('allday due date:dueD0'))

    // Calendar frontend sync orchestration end-to-end against real PlannerHubService local CRUD + fake mac Calendar store.
    const calModulePath = path.resolve(__dirname, '../src/hub/services/mac-calendar-sync.js')
    const calUtilUrl = require('node:url').pathToFileURL(path.resolve(__dirname, '../src/hub/utils/calendar-mac-sync.js')).href
    const calSource = fs.readFileSync(calModulePath, 'utf8').replace("'@utils/calendar-mac-sync.js'", JSON.stringify(calUtilUrl))
    const { syncCalendarWithMac } = await import(`data:text/javascript;base64,${Buffer.from(calSource).toString('base64')}`)

    const macCalState = { calendars: [{ name: '日程', writable: true }], events: [] }
    let calUidSeq = 1
    const macCalBridge = {
      pullMonth: async ({ calendarNames = [] } = {}) => ({
        calendar: '日程',
        calendars: macCalState.calendars.map(c => ({ ...c })),
        events: macCalState.events.filter(e => !calendarNames.length || calendarNames.includes(e.calendarName)).map(e => ({ ...e }))
      }),
      applyChanges: async ({ creates = [], updates = [], deletes = [] } = {}) => {
        const nowStamp = () => {
          const d = new Date()
          const p = n => String(n).padStart(2, '0')
          return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
        }
        for (const item of deletes) {
          const uid = typeof item === 'string' ? item : item?.uid
          macCalState.events = macCalState.events.filter(e => e.uid !== uid)
        }
        for (const u of updates) {
          const ev = macCalState.events.find(e => e.uid === u.uid)
          if (!ev) continue
          const p = u.payload || u
          Object.assign(ev, {
            title: p.title, startDate: p.startDate, endDate: p.endDate || p.startDate,
            startTime: p.allDay ? null : (p.startTime || null), endTime: p.allDay ? null : (p.endTime || null),
            allDay: Boolean(p.allDay), location: p.location || '', description: (p.marker ? `[${p.marker}] ` : '') + (p.notes || ''), stamp: nowStamp()
          })
        }
        for (const c of creates) {
          const calName = c.calendarName || '日程'
          if (!macCalState.calendars.some(item => item.name === calName)) macCalState.calendars.push({ name: calName, writable: true })
          macCalState.events.push({
            uid: `mac_uid_${calUidSeq++}`, calendarName: c.calendarName || '日程', title: c.title,
            startDate: c.startDate, endDate: c.endDate || c.startDate,
            startTime: c.allDay ? null : (c.startTime || '09:00'), endTime: c.allDay ? null : (c.endTime || '10:00'),
            allDay: Boolean(c.allDay), location: c.location || '',
            description: (c.marker ? `[${c.marker}] ` : '') + (c.notes || ''), stamp: nowStamp()
          })
        }
        return { creates: creates.length, updates: updates.length, deletes: deletes.length }
      }
    }
    hub.macCalendarService = macCalBridge

    globalThis.window = {
      electronAPI: {
        hub: {
          pullCalendarFromMac: p => hub.pullCalendarFromMac(p),
          applyMacCalendarChanges: p => hub.applyMacCalendarChanges(p),
          getMacSyncRecords: () => hub.getMacSyncRecords(),
          saveMacSyncRecords: r => hub.saveMacSyncRecords(r),
          deleteMacSyncRecords: k => hub.deleteMacSyncRecords(k),
          updateCalendarEvent: (id, p, o) => hub.updateCalendarEvent(id, p, o),
          deleteCalendarEvent: (id, o) => hub.deleteCalendarEvent(id, o),
          createCalendarEvent: p => hub.createCalendarEvent(p)
        }
      }
    }

    hub.createCalendar({ name: '日程' })
    const scheduleCal = hub.calendarList().find(c => c.name === '日程')
    const localEv = hub.createCalendarEvent({ calendar_id: scheduleCal.id, title: '本地同步日程', start_date: '2026-12-28', end_date: '2026-12-28', start_time: '10:00', end_time: '11:00', all_day: 0, location: 'CSU' })

    const loadLocalItems = async () => {
      const data = hub.getCalendarData('2026-12-01', '2026-12-31')
      const { expandOccurrences } = await import(require('node:url').pathToFileURL(path.resolve(__dirname, '../src/hub/utils/calendar-recurrence.js')).href)
      return expandOccurrences(data.events, data.overrides, '2026-12-01', '2026-12-31')
    }
    const c1 = await syncCalendarWithMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendars: hub.calendarList(), loadLocalItems })
    assert.equal(c1.summary.macCreated, 1, `calendar pass1 should push local event to mac: ${JSON.stringify(c1)}`)
    assert.ok(macCalState.events.some(e => e.title === '本地同步日程'))

    const c2 = await syncCalendarWithMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendars: hub.calendarList(), loadLocalItems })
    assert.deepEqual(c2.summary, { macCreated: 0, macUpdated: 0, macDeleted: 0, localCreated: 0, localUpdated: 0, localDeleted: 0 }, `calendar second sync should be no-op: ${JSON.stringify(c2.summary)}`)

    // Mac -> local create and update
    macCalState.events.push({ uid: 'mac_only_1', calendarName: '日程', title: 'Mac新建日程', startDate: '2026-12-29', endDate: '2026-12-29', startTime: '14:00', endTime: '15:00', allDay: false, description: '', location: '图书馆', stamp: '2026-12-28 12:00:00' })
    const c3 = await syncCalendarWithMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendars: hub.calendarList(), loadLocalItems })
    assert.equal(c3.summary.localCreated, 1, `mac event should be imported locally: ${JSON.stringify(c3.summary)}`)
    assert.ok(hub.getCalendarData('2026-12-01', '2026-12-31').events.some(e => e.title === 'Mac新建日程' && e.location === '图书馆'))
    const c3b = await syncCalendarWithMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendars: hub.calendarList(), loadLocalItems })
    assert.deepEqual(c3b.summary, { macCreated: 0, macUpdated: 0, macDeleted: 0, localCreated: 0, localUpdated: 0, localDeleted: 0 }, `calendar after import sync no-op: ${JSON.stringify(c3b.summary)}`)

    // Local delete -> mac delete
    hub.deleteCalendarEvent(localEv.id)
    const c4 = await syncCalendarWithMac({ startDate: '2026-12-01', endDate: '2026-12-31', calendars: hub.calendarList(), loadLocalItems })
    assert.equal(c4.summary.macDeleted, 1, `local delete should delete mac event: ${JSON.stringify(c4.summary)}`)

    console.log('mac-sync check passed')
  } finally {
    try { database?.db?.close() } catch { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
