const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const Database = require('better-sqlite3')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalTaskService } = require('../electron/services/local-task-service')
const { BongMasterService } = require('../electron/services/bongmaster-service')
const { PlannerHubService } = require('../electron/services/planner-hub-service')

function createBmFixture(filePath) {
  const db = new Database(filePath)
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, deleted_at TEXT);
    CREATE TABLE desktop_notes (id INTEGER PRIMARY KEY);
    CREATE TABLE reminder_lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, color TEXT DEFAULT 'blue', icon TEXT DEFAULT 'list', icon_type TEXT DEFAULT 'list', kind TEXT DEFAULT 'standard', sort_order INTEGER DEFAULT 0, is_pinned INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE reminder_sections (id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER, name TEXT, sort_order INTEGER DEFAULT 0, is_collapsed INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE daily_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, date TEXT DEFAULT '', due_time TEXT, is_completed INTEGER DEFAULT 0, priority TEXT DEFAULT '中', sort_order INTEGER DEFAULT 0, is_pinned INTEGER DEFAULT 0, is_flagged INTEGER DEFAULT 0, tags TEXT DEFAULT '', notes TEXT DEFAULT '', url TEXT DEFAULT '', completed_at TEXT, list_id INTEGER, section_id INTEGER, remind_time TEXT, reminded_at TEXT, recurrence_type TEXT DEFAULT 'none', recurrence_value TEXT DEFAULT '', recurrence_end_date TEXT, repeat_from_completion INTEGER DEFAULT 0, recurrence_source_id INTEGER, project_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE daily_task_subtasks (id INTEGER PRIMARY KEY AUTOINCREMENT, daily_task_id INTEGER, title TEXT, is_completed INTEGER DEFAULT 0, is_pinned INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE reminder_attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, daily_task_id INTEGER, filename TEXT, original_filename TEXT, file_size INTEGER DEFAULT 0, mime_type TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, name TEXT, estimated_minutes INTEGER DEFAULT 0, time_spent_minutes INTEGER DEFAULT 0, status TEXT DEFAULT '待办', priority TEXT DEFAULT '中', assignee TEXT DEFAULT '', due_date TEXT, description TEXT DEFAULT '', tags TEXT DEFAULT '', sort_order INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0, completed_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT);
    CREATE TABLE calendar_calendars (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, color TEXT DEFAULT '#3b82f6', is_visible INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE calendar_events (id INTEGER PRIMARY KEY AUTOINCREMENT, calendar_id INTEGER, title TEXT, kind TEXT DEFAULT 'event', start_date TEXT, end_date TEXT, start_time TEXT, end_time TEXT, all_day INTEGER DEFAULT 0, location TEXT DEFAULT '', notes TEXT DEFAULT '', recurrence_type TEXT DEFAULT 'none', recurrence_value TEXT DEFAULT '', recurrence_end_date TEXT, reminder_done INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE calendar_event_overrides (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER, occurrence_date TEXT, is_cancelled INTEGER DEFAULT 0, calendar_id INTEGER, title TEXT, kind TEXT, start_date TEXT, end_date TEXT, start_time TEXT, end_time TEXT, all_day INTEGER, location TEXT, notes TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE work_attendance (id INTEGER PRIMARY KEY AUTOINCREMENT, work_date TEXT NOT NULL UNIQUE, check_in_at TEXT, check_out_at TEXT, note TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, pauses TEXT DEFAULT '[]');
    CREATE TABLE work_attendance_settings (id INTEGER PRIMARY KEY CHECK (id = 1), work_start TEXT DEFAULT '09:00', work_end TEXT DEFAULT '18:00', workdays TEXT DEFAULT '1,2,3,4,5', grace_minutes INTEGER DEFAULT 5, lunch_break_minutes INTEGER DEFAULT 0);
    INSERT OR IGNORE INTO work_attendance_settings (id) VALUES (1);
    UPDATE work_attendance_settings SET work_start = '09:30', work_end = '18:30', workdays = '1,2,3,4,5,6', grace_minutes = 10, lunch_break_minutes = 30 WHERE id = 1;
    INSERT INTO work_attendance (work_date, check_in_at, check_out_at, pauses, note) VALUES ('2026-12-27', '2026-12-27 09:30:11', '2026-12-27 18:30:00', '[]', ''), ('2026-12-26', '2026-12-26 08:58:42', '2026-12-26 18:00:00', '[{"start":"2026-12-26 12:00:00","end":"2026-12-26 12:30:00"}]', '加班') ON CONFLICT(work_date) DO NOTHING;
    CREATE TABLE habits (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, color TEXT DEFAULT '#10b981', icon TEXT DEFAULT 'fa-fire', sort_order INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE habit_checkins (id INTEGER PRIMARY KEY AUTOINCREMENT, habit_id INTEGER, checkin_date TEXT, level INTEGER DEFAULT 1, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
  `)
  db.prepare("INSERT INTO projects (id, name) VALUES (101, 'AlphaBM'), (102, 'OnlyBM')").run()
  db.prepare("INSERT INTO reminder_lists (id, name, color, sort_order) VALUES (1, '提醒事项', 'blue', 0), (2, '购物清单', 'orange', 1)").run()
  db.prepare("INSERT INTO reminder_sections (id, list_id, name) VALUES (10, 1, '工作分区')").run()
  db.prepare("INSERT INTO daily_tasks (id, title, date, list_id, project_id, tags, priority) VALUES (11, 'BM提醒Alpha', '2026-12-28', 1, 101, '', '高'), (12, 'BM提醒无项目', '', 2, NULL, '工作', '中')").run()
  db.prepare("INSERT INTO daily_task_subtasks (daily_task_id, title) VALUES (11, 'BM子任务1')").run()
  db.prepare("INSERT INTO tasks (project_id, name, status, due_date) VALUES (101, 'BM正式任务A', '进行中', '2026-12-29'), (102, 'OnlyBM任务', '待办', NULL)").run()
  db.prepare("INSERT INTO calendar_calendars (id, name, color) VALUES (1, 'BM日程', '#8b5cf6')").run()
  db.prepare("INSERT INTO calendar_events (id, calendar_id, title, start_date, end_date) VALUES (21, 1, 'BM周会', '2026-12-28', '2026-12-28')").run()
  db.prepare("INSERT INTO habits (id, name, color, icon, sort_order, is_archived) VALUES (1, '早起', '#10b981', 'fas fa-sun', 0, 0), (2, '阅读 1 小时', '#3b82f6', 'fas fa-book', 1, 0), (3, '旧习惯归档', '#999999', 'fas fa-box', 2, 1)").run()
  db.prepare("INSERT INTO habit_checkins (habit_id, checkin_date, level, note) VALUES (1, '2026-12-27', 2, '6:30'), (1, '2026-12-26', 3, ''), (2, '2026-12-27', 4, '30页'), (2, '2026-12-25', 1, ''), (1, '2026-12-25', 2, '')").run()
  return db
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hub-check-'))
  const bpDbPath = path.join(tmp, 'bp.db')
  const bmDbPath = path.join(tmp, 'bm.db')
  const bmRaw = createBmFixture(bmDbPath)
  bmRaw.close()

  const database = new DatabaseService(bpDbPath)
  const localTasks = new LocalTaskService(database.db, path.join(tmp, 'userdata'))
  const bongmaster = new BongMasterService(bmDbPath)
  const scopes = []
  const svc = new PlannerHubService(database, {
    bongmaster, localTasks, userData: path.join(tmp, 'userdata'),
    onChange: scope => scopes.push(scope)
  })

  try {
    const pAlpha = database.saveProject({ name: 'Alpha', status: '进行中', bongmaster_id: 101 })
    database.db.prepare('UPDATE projects SET bongmaster_id = ? WHERE id = ?').run(101, pAlpha.id)
    pAlpha.bongmaster_id = 101
    const pBeta = database.saveProject({ name: 'Beta', status: '进行中' })
    const pGamma = database.saveProject({ name: 'Gamma', status: '探索中' })

    // 1. Projects come from BongProject (not BM)
    const hubProjects = svc.getAllProjects()
    assert.deepEqual(hubProjects.map(p => p.id).sort((a, b) => a - b), [pAlpha.id, pBeta.id, pGamma.id].sort((a, b) => a - b))
    const cwds = svc.getProjectCwds()
    assert.ok(Array.isArray(cwds))

    // 2. Habits migrated into local BongProject tables + idempotent re-sync
    const m1 = svc.syncHabits()
    assert.equal(m1.available, true)
    assert.equal(m1.habitsAdded, 3)
    assert.equal(m1.checkinsAdded, 5)
    assert.equal(svc.getAllHabits().length, 3)
    assert.equal(svc.getAllCheckins().length, 5)
    const m2 = svc.syncHabits()
    assert.equal(m2.habitsAdded, 0)
    assert.equal(m2.checkinsAdded, 0)

    const newHabit = svc.createHabit({ name: '冥想', color: '#8b5cf6' })
    const today = new Date().toLocaleDateString('sv-SE')
    const todayCk = svc.createHabitCheckin({ habit_id: newHabit.id, checkin_date: today, level: 3, note: '15分钟' })
    assert.equal(todayCk.level, 3)
    const upCk = svc.createHabitCheckin({ habit_id: newHabit.id, checkin_date: today, level: 4, note: '20分钟' })
    assert.equal(upCk.id, todayCk.id, '同日重复打卡 upsert 保持同一行 id')
    assert.equal(upCk.level, 4)
    svc.syncHabits()
    assert.equal(svc.getAllCheckins().filter(c => c.habit_id === newHabit.id).length, 1, '再次同步不覆盖本地打卡')
    svc.updateHabitCheckin(upCk.id, { level: 1, note: '5分钟' })
    assert.equal(svc.getCheckinByDate(newHabit.id, today).level, 1)
    svc.deleteHabitCheckin(upCk.id)
    assert.equal(svc.getCheckinByDate(newHabit.id, today), null)

    // 2b. Work attendance migration + settings seed + check-in/pause/resume/check-out flow
    svc.syncWorkAttendance()
    const ws0 = svc.getWorkAttendanceSettings()
    assert.equal(ws0.workdays, '1,2,3,4,5,6', '首次迁移拷贝 BongMaster 工时设置')
    assert.equal(ws0.work_start, '09:30')
    const wRange = svc.getWorkAttendanceRange('2026-12-20', '2026-12-31')
    assert.equal(wRange.length, 2, '迁移两条历史上下班记录到本地表')
    const againWork = svc.syncWorkAttendance()
    assert.equal(againWork.workAdded, 0, '上下班记录按 work_date 幂等迁移')
    // Local setting change is not overwritten by periodic sync
    svc.saveWorkAttendanceSettings({ work_start: '09:00', work_end: '19:00', workdays: '1,2,3,4,5', grace_minutes: 5, lunch_break_minutes: 0 })
    svc.syncWorkAttendance()
    assert.equal(svc.getWorkAttendanceSettings().work_end, '19:00', '本地修改工时设置后不被重复迁移覆盖')

    const d1 = '2026-12-29'
    svc.checkInWork(d1, '2026-12-29 09:00:00')
    assert.throws(() => svc.pauseWork(d1, '2026-12-29 08:00:00'), /晚于上班/)
    svc.pauseWork(d1, '2026-12-29 12:00:00')
    assert.throws(() => svc.pauseWork(d1, '2026-12-29 12:05:00'), /已在暂停中/)
    svc.resumeWork(d1, '2026-12-29 12:30:00')
    svc.pauseWork(d1, '2026-12-29 15:00:00')
    const doneW = svc.checkOutWork(d1, '2026-12-29 18:30:00')
    const parsedPauses = JSON.parse(doneW.pauses)
    assert.equal(parsedPauses.length, 2)
    assert.ok(parsedPauses.every(p => p.end), '下班自动闭合未结束暂停段')
    svc.deleteWorkAttendance(doneW.id)
    assert.equal(svc.getWorkAttendanceRange(d1, d1).length, 0)

    // 3. Tasks: federated read, BM formal updates write back to BM, local tasks stay local
    let tasks = svc.getAllTasks()
    const bmTaskA = tasks.find(t => t.name === 'BM正式任务A')
    assert.ok(bmTaskA && bmTaskA.id >= 200_000_000)
    assert.equal(bmTaskA.project_id, pAlpha.id, 'BM 正式任务 project_id 映射为 BongProject 项目 id')
    const onlyBmTask = tasks.find(t => t.name === 'OnlyBM任务')
    assert.equal(onlyBmTask.project_id, 0)
    assert.equal(onlyBmTask.project_name, 'OnlyBM')

    const upBmTask = svc.updateTask(bmTaskA.id, { status: '已完成' })
    assert.equal(upBmTask.status, '已完成')
    const bmCheck = new Database(bmDbPath, { readonly: true })
    assert.equal(bmCheck.prepare('SELECT status FROM tasks WHERE id = ?').get(bmTaskA.id - 200_000_000).status, '已完成')
    bmCheck.close()

    const localTask = svc.createTask({ project_id: pBeta.id, name: '本地看板任务', status: '进行中', due_date: '2026-12-29' })
    assert.ok(localTask.id < 100_000_000)
    assert.equal(localTask.status, '进行中')
    assert.ok(localTasks.list(pBeta.id).some(t => t.id === localTask.id), 'hub 新建看板任务同时出现在项目任务列表')
    assert.ok(!localTasks.listReminders(pBeta.id).some(t => t.id === localTask.id), '看板任务不混入提醒')

    svc.updateTask(localTask.id, { status: '已完成' })
    assert.equal(localTasks.list(pBeta.id).find(t => t.id === localTask.id).is_completed, true)
    svc.deleteTask(localTask.id)
    assert.ok(!localTasks.list(pBeta.id).some(t => t.id === localTask.id), '软删除后不再出现在项目任务列表')
    assert.ok(!svc.getAllTasks().some(t => t.id === localTask.id))
    svc.restoreEntities('tasks', [localTask.id])
    assert.ok(svc.getAllTasks().some(t => t.id === localTask.id))

    // 4. Reminders: lists/sections ID namespacing, cross-store move, recurrence, subtasks
    const lists = svc.getReminderLists()
    assert.ok(lists.some(l => l.id === 1 && l.name === '默认列表'))
    assert.ok(lists.some(l => l.id === 1 + 100_000 && l.name === '提醒事项'))
    assert.ok(lists.some(l => l.id === 2 + 100_000 && l.name === '购物清单'))
    const secs = svc.getReminderSections()
    assert.ok(secs.some(s => s.id === 10 + 100_000 && s.list_id === 1 + 100_000 && s.name === '工作分区'))

    let rems = svc.getReminders()
    const bmR1 = rems.find(r => r.title === 'BM提醒Alpha')
    assert.equal(bmR1.id, 11 + 100_000_000)
    assert.equal(bmR1.list_id, 100001)
    assert.equal(bmR1.project_id, pAlpha.id)

    const localRem = svc.createReminder({ title: '本地提醒X', list_id: 1, project_id: pBeta.id, date: '2026-12-29', tags: '测试' })
    assert.ok(localRem.id < 100_000_000)
    assert.ok(localTasks.listReminders(pBeta.id).some(r => r.id === localRem.id), '本地提醒同时出现在项目提醒列表')
    assert.ok(!localTasks.list(pBeta.id).some(r => r.id === localRem.id), '提醒不混入项目正式任务')

    const inBmList = svc.createReminder({ title: '写进BM列表的提醒', list_id: 100002, project_id: pAlpha.id, section_id: null })
    assert.ok(inBmList.id >= 100_000_000 && inBmList.id < 200_000_000)
    assert.equal(inBmList.list_id, 100002)
    assert.equal(inBmList.project_id, pAlpha.id)

    // Cross-store move: local -> BM list 1 -> back to local
    const movedToBm = svc.updateReminder(localRem.id, { list_id: 100001 })
    assert.ok(movedToBm.id >= 100_000_000, '跨库移动返回新 id')
    assert.notEqual(movedToBm.id, localRem.id)
    assert.equal(movedToBm.list_id, 100001)
    rems = svc.getReminders()
    assert.equal(rems.filter(r => r.title === '本地提醒X').length, 1, '跨库移动后不产生重复项')

    const movedBack = svc.updateReminder(movedToBm.id, { list_id: 1 })
    assert.ok(movedBack.id < 100_000_000)
    assert.equal(svc.getReminders().filter(r => r.title === '本地提醒X').length, 1)

    // Section CRUD + delete/restore round-trip with encoded reminder ids
    const section = svc.createReminderSection(1, { name: '本地分区' })
    const remInSec = svc.createReminder({ title: '分区内提醒', list_id: 1, section_id: section.id })
    const delSec = svc.deleteReminderSection(section.id)
    assert.deepEqual(delSec.reminderIds, [remInSec.id])
    assert.equal(svc.getReminders().find(r => r.id === remInSec.id).section_id, null)
    svc.restoreReminderSection(section.id, delSec.reminderIds)
    assert.equal(svc.getReminders().find(r => r.id === remInSec.id).section_id, section.id)

    // Recurrence toggle creates next occurrence in same store
    const rec = svc.createReminder({ title: '每日复盘', list_id: 1, date: today, recurrence_type: 'daily' })
    const tog = svc.toggleReminderComplete(rec.id, true)
    assert.ok(tog.reminder.is_completed)
    assert.ok(tog.next && tog.next.date && !tog.next.is_completed)
    const expectedNext = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE')
    assert.equal(tog.next.date, expectedNext, '循环提醒下次日期 +1 天')

    // Subtask IDs namespace & parent routing even with colliding raw ids
    const localSub = svc.createDailySubtask(movedBack.id, { title: '本地子任务A' })
    const bmParent = 11 + 100_000_000
    // Force a BM subtask with the same raw numeric id as localSub.id
    bongmaster.ensure().prepare('INSERT INTO daily_task_subtasks (id, daily_task_id, title) VALUES (?, 11, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, daily_task_id = 11, deleted_at = NULL').run(localSub.id, '同号BM子任务')
    const batchSubs = svc.getDailySubtasksByTaskIds([movedBack.id, bmParent])
    assert.ok(batchSubs.some(s => s.title === '本地子任务A' && s.daily_task_id === movedBack.id))
    assert.ok(batchSubs.some(s => s.title === '同号BM子任务' && s.daily_task_id === bmParent))
    const subIds = batchSubs.map(s => s.id)
    assert.equal(new Set(subIds).size, subIds.length, '子任务 hub id 全部唯一')
    const collidingBmSub = batchSubs.find(s => s.title === '同号BM子任务')
    svc.updateDailySubtask(collidingBmSub.id, { is_completed: true, title: '同号BM子任务' })
    assert.equal(svc.getDailySubtasks(movedBack.id).find(s => s.id === localSub.id).is_completed, 0, '更新 BM 子任务不影响同号本地子任务')

    // Soft delete / restore / recently deleted / clear completed
    svc.deleteReminder(remInSec.id)
    assert.ok(!svc.getReminders().some(r => r.id === remInSec.id))
    assert.ok(svc.getRecentlyDeletedReminders().some(r => r.id === remInSec.id))
    svc.restoreReminders([remInSec.id])
    assert.ok(svc.getReminders().some(r => r.id === remInSec.id))
    const cleared = svc.clearCompletedReminders(1, null)
    assert.ok(Array.isArray(cleared.ids) && cleared.ids.includes(rec.id), '清除已完成返回被清理的 hub ids')
    assert.ok(!svc.getReminders().some(r => r.id === rec.id))

    // 5. Calendar: namespaced calendar_ids, overrides with scope this, restore all
    const calData = svc.getCalendarData('2026-12-01', '2026-12-31')
    assert.ok(calData.calendars.some(c => c.id === 1))
    assert.ok(calData.calendars.some(c => c.id === 1 + 100_000))
    const bmEv = calData.events.find(e => e.title === 'BM周会')
    assert.equal(bmEv.id, 21 + 300_000_000)
    assert.equal(bmEv.calendar_id, 100_000 + 1)

    const localEv = svc.createCalendarEvent({ title: '本地每天晨会', calendar_id: 1, project_id: pBeta.id, start_date: '2026-12-20', end_date: '2026-12-20', all_day: 1, recurrence_type: 'daily' })
    assert.ok(localTasks.listEvents(pBeta.id).some(e => e.id === localEv.id), '本地日程同时出现在项目日程中')
    svc.updateCalendarEvent(localEv.id, { title: '晨会改期特别场' }, { scope: 'this', occurrenceDate: '2026-12-28' })
    let evData = svc.getCalendarData('2026-12-20', '2026-12-31')
    const baseEv = evData.events.find(e => e.id === localEv.id)
    assert.equal(baseEv.title, '本地每天晨会', '单次修改不改主系列标题')
    assert.ok(evData.overrides.some(o => Number(o.event_id) === localEv.id && o.occurrence_date === '2026-12-28'))

    const delSnap = svc.deleteCalendarEvent(localEv.id, { scope: 'this', occurrenceDate: '2026-12-29' })
    assert.equal(delSnap.type, 'override')
    evData = svc.getCalendarData('2026-12-20', '2026-12-31')

    const { expandOccurrences } = await import(pathToFileURL(path.resolve('src/hub/utils/calendar-recurrence.js')).href)
    const occurrences = expandOccurrences(evData.events, evData.overrides, '2026-12-20', '2026-12-31').filter(o => o.eventId === localEv.id)
    const on28 = occurrences.find(o => o.occurrenceDate === '2026-12-28')
    assert.equal(on28?.title, '晨会改期特别场', 'expandOccurrences 正确应用 hub 桥接返回的单次修改 override')
    assert.ok(!occurrences.some(o => o.occurrenceDate === '2026-12-29'), '被取消日期不产生 occurrence')
    assert.ok(occurrences.some(o => o.occurrenceDate === '2026-12-27'), '其余日期循环正常')

    svc.restoreCalendarEvents(delSnap)
    evData = svc.getCalendarData('2026-12-20', '2026-12-31')
    assert.ok(expandOccurrences(evData.events, evData.overrides, '2026-12-20', '2026-12-31').some(o => o.eventId === localEv.id && o.occurrenceDate === '2026-12-29'), '撤回取消后 12-29 occurrence 恢复')

    const allDel = svc.deleteCalendarEvent(localEv.id, { scope: 'all' })
    assert.equal(allDel.type, 'all')
    assert.ok(!svc.getCalendarData('2026-12-20', '2026-12-31').events.some(e => e.id === localEv.id))
    svc.restoreCalendarEvents(allDel)
    assert.ok(svc.getCalendarData('2026-12-20', '2026-12-31').events.some(e => e.id === localEv.id), '整体删除后快照恢复保留原 id')

    // 6. Mac sync bridge validation/delegation + stats shape
    assert.deepEqual(svc.getMacSyncRecords(), [])
    await assert.rejects(svc.pullCalendarFromMac(), /同步日期无效/)
    svc.macCalendarService = { pullMonth: async payload => ({ calendar: '日程', calendars: [], events: [], payload }) }
    const bridgedPull = await svc.pullCalendarFromMac({ startDate: '2026-12-01', endDate: '2026-12-31' })
    assert.equal(bridgedPull.calendar, '日程')
    assert.deepEqual(bridgedPull.payload, { startDate: '2026-12-01', endDate: '2026-12-31' })
    const stats = svc.getDailyTaskHistoryStats(today)
    for (const k of ['todayCompleted', 'weeklyDailyAverage', 'overdueCount', 'completionSampleCount']) assert.equal(typeof stats[k], 'number')

    assert.ok(scopes.length > 10, '变更事件已广播')

    // 7. Reopen on same DB file — migrations are idempotent and data persists
    const database2 = new DatabaseService(bpDbPath)
    const svc2 = new PlannerHubService(database2, { bongmaster, localTasks, userData: path.join(tmp, 'userdata2') })
    assert.ok(svc2.getAllHabits().some(h => h.name === '冥想'))
    assert.ok(svc2.getReminders().some(r => r.title === '本地提醒X'))
    database2.db.close()

    console.log('check-hub passed: habits migration/CRUD, federated tasks & reminders, cross-store moves, subtasks, calendar overrides + expandOccurrences, idempotent reopen')
  } finally {
    try { bongmaster.close() } catch { /* ignore */ }
    database.db.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
