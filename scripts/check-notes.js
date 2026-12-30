const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalNotesService } = require('../electron/services/local-notes-service')
const { BongMasterService } = require('../electron/services/bongmaster-service')
const { PlannerHubService } = require('../electron/services/planner-hub-service')
const { LocalTaskService } = require('../electron/services/local-task-service')

const database = new DatabaseService(':memory:')
const project = database.saveProject({ name: '探索便签', status: '探索中' })
const other = database.saveProject({ name: '另一个项目', status: '进行中' })
const notes = new LocalNotesService(database.db)

const created = notes.createNote(project.id, { title: '假设', content: '第一版', category: '证据' })
assert.ok(created.id > 0)
assert.equal(created.title, '假设')
assert.equal(created.content, '第一版')
assert.equal(created.content_hash.length, 64)
assert.deepEqual(notes.listNotes(project.id).map(note => note.id), [created.id])
assert.deepEqual(notes.listCategories(project.id), ['证据'])
assert.deepEqual(notes.listNotes(other.id), [])

const updated = notes.updateNote(project.id, created.id, { content: '第二版' }, created.content_hash)
assert.equal(updated.conflict, false)
assert.equal(updated.note.content, '第二版')
assert.notEqual(updated.note.content_hash, created.content_hash)

const conflict = notes.updateNote(project.id, created.id, { content: '第三版' }, created.content_hash)
assert.equal(conflict.conflict, true)
assert.equal(conflict.note.content, '第二版')

assert.throws(() => notes.updateNote(other.id, created.id, { content: '越权' }), /便签不存在/)

notes.deleteNote(project.id, created.id)
assert.deepEqual(notes.listNotes(project.id), [])
assert.equal(notes.restoreNote(project.id, created.id).id, created.id)
assert.deepEqual(notes.listNotes(project.id).map(note => note.id), [created.id])

const edited = database.saveProject({ name: '手动改状态', status: '探索中' })
notes.createNote(edited.id, { title: '保留', content: '编辑状态不迁移' })
database.saveProject({ id: edited.id, status: '进行中' })
assert.equal(notes.listNotes(edited.id).length, 1)

const failed = database.saveProject({ name: '失败留档', status: '探索中' })
notes.createNote(failed.id, { title: '探索笔记', content: '失败时保留' })
database.exploreProject(failed.id, 'fail', '证据不足')
assert.equal(notes.listNotes(failed.id).length, 1)

// 主页便签：独立 hub_notes 表，与项目便签彻底隔离
const hubNotes = new LocalNotesService(database.db, { hub: true })
const hubCreated = hubNotes.createNote(0, { title: '杂项备忘', content: '水电费缴费时间', category: '生活' })
assert.ok(hubCreated.id > 0)
assert.deepEqual(hubNotes.listNotes(0).map(n => n.id), [hubCreated.id])
assert.deepEqual(hubNotes.listCategories(0), ['生活'])
assert.ok(!notes.listNotes(project.id).some(n => n.id === hubCreated.id && n.title === '杂项备忘'), '主页便签不出现在项目便签里')
assert.ok(!hubNotes.listNotes(0).some(n => n.title === '假设'), '项目便签不出现在主页便签里')
assert.notEqual(notes.getNote(project.id, hubCreated.id)?.title, '杂项备忘', '同数字 id 不会跨表串数据')

const hubPin = hubNotes.updateNote(0, hubCreated.id, { content: '水电费改到月底', is_pinned: true, is_archived: true }, hubCreated.content_hash)
assert.equal(hubPin.conflict, false)
assert.equal(hubPin.note.is_pinned, true)
assert.equal(hubPin.note.is_archived, true)
assert.equal(hubNotes.updateNote(0, hubCreated.id, { content: 'x' }, hubCreated.content_hash).conflict, true)
assert.throws(() => hubNotes.updateNote(project.id, hubCreated.id + 999, { content: 'x' }), /便签不存在/)
assert.deepEqual(hubNotes.createCategory(0, '灵感'), ['灵感', '生活'].sort((a, b) => a.localeCompare(b, 'zh-CN')))
assert.throws(() => hubNotes.createCategory(0, '灵感'), /分类已存在/)
assert.deepEqual(hubNotes.deleteCategory(0, '生活'), { deleted: true, changed: 1 })
assert.equal(hubNotes.getNote(0, hubCreated.id).category, '')

assert.equal(hubNotes.deleteNote(0, hubCreated.id).deleted, true)
assert.equal(hubNotes.getNote(0, hubCreated.id), null)
assert.equal(hubNotes.restoreNote(0, hubCreated.id).id, hubCreated.id)

const doomed = database.saveProject({ name: '即将删除的项目', status: '进行中' })
notes.createNote(doomed.id, { title: '项目随删便签', content: 'cascade' })
const projectCountBefore = database.db.prepare('SELECT count(*) AS c FROM local_notes WHERE project_id = ?').get(doomed.id).c
database.db.prepare('DELETE FROM projects WHERE id = ?').run(doomed.id)
assert.ok(projectCountBefore === 1)
assert.equal(database.db.prepare('SELECT count(*) AS c FROM local_notes WHERE project_id = ?').get(doomed.id).c, 0, '删项目级联删除项目便签')
assert.equal(hubNotes.listNotes(0).length, 1, '删项目绝不影响主页便签')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-notes-'))
const bmPath = path.join(tmp, 'bongmaster.db')
const bmDb = new Database(bmPath)
bmDb.exec(`
  CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, deleted_at TEXT);
  CREATE TABLE desktop_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, content TEXT NOT NULL, category TEXT DEFAULT '',
    is_pinned BOOLEAN DEFAULT 0, is_archived BOOLEAN DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, uuid TEXT, deleted_at TEXT
  );
  CREATE TABLE note_project_links (note_id INTEGER NOT NULL, project_id INTEGER NOT NULL, deleted_at TEXT, PRIMARY KEY (note_id, project_id));
  CREATE TABLE reminder_lists (id INTEGER PRIMARY KEY, name TEXT, color TEXT, icon TEXT, icon_type TEXT, kind TEXT, sort_order INTEGER, is_pinned INTEGER, deleted_at TEXT);
  CREATE TABLE reminder_sections (id INTEGER PRIMARY KEY, list_id INTEGER, name TEXT, sort_order INTEGER, is_collapsed INTEGER, deleted_at TEXT);
  CREATE TABLE daily_tasks (
    id INTEGER PRIMARY KEY, title TEXT, date TEXT, is_completed INTEGER DEFAULT 0, priority TEXT, sort_order INTEGER DEFAULT 0,
    is_pinned INTEGER DEFAULT 0, is_flagged INTEGER DEFAULT 0, tags TEXT, notes TEXT, url TEXT, completed_at TEXT,
    due_time TEXT, remind_time TEXT, recurrence_type TEXT, recurrence_value TEXT, recurrence_end_date TEXT,
    repeat_from_completion INTEGER DEFAULT 0, recurrence_source_id INTEGER, list_id INTEGER, section_id INTEGER,
    project_id INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT
  );
  CREATE TABLE daily_task_subtasks (id INTEGER PRIMARY KEY, daily_task_id INTEGER, title TEXT, is_completed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, is_pinned INTEGER DEFAULT 0, deleted_at TEXT);
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT, status TEXT, priority TEXT, assignee TEXT, due_date TEXT,
    description TEXT, tags TEXT, sort_order INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0,
    estimated_minutes INTEGER DEFAULT 0, time_spent_minutes INTEGER DEFAULT 0, completed_at TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT
  );
  CREATE TABLE calendar_calendars (id INTEGER PRIMARY KEY, name TEXT, color TEXT, is_visible INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0);
  CREATE TABLE calendar_events (
    id INTEGER PRIMARY KEY, calendar_id INTEGER, title TEXT, kind TEXT DEFAULT 'event', start_date TEXT, end_date TEXT,
    start_time TEXT, end_time TEXT, all_day INTEGER DEFAULT 1, location TEXT, notes TEXT, recurrence_type TEXT DEFAULT 'none',
    recurrence_value TEXT, recurrence_end_date TEXT, created_at TEXT, updated_at TEXT
  );
  CREATE TABLE calendar_event_overrides (id INTEGER PRIMARY KEY, event_id INTEGER, occurrence_date TEXT, is_cancelled INTEGER DEFAULT 0, calendar_id INTEGER, title TEXT, kind TEXT, start_date TEXT, end_date TEXT, start_time TEXT, end_time TEXT, all_day INTEGER, location TEXT, notes TEXT);
  CREATE TABLE habits (id INTEGER PRIMARY KEY, name TEXT, color TEXT, icon TEXT, sort_order INTEGER DEFAULT 0, is_archived INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
  CREATE TABLE habit_checkins (id INTEGER PRIMARY KEY, habit_id INTEGER, checkin_date TEXT, level INTEGER, note TEXT, created_at TEXT, updated_at TEXT);
  CREATE TABLE work_attendance (id INTEGER PRIMARY KEY, work_date TEXT UNIQUE, check_in_at TEXT, check_out_at TEXT, note TEXT, created_at TEXT, updated_at TEXT, pauses TEXT);
  CREATE TABLE work_attendance_settings (id INTEGER PRIMARY KEY, work_start TEXT, work_end TEXT, workdays TEXT, grace_minutes INTEGER, lunch_break_minutes INTEGER);
  INSERT INTO projects (id, name) VALUES (701, '历史关联项目');
  INSERT INTO desktop_notes (id, title, content, category, is_pinned, uuid) VALUES (801, 'BM历史便签A', '历史正文A', '旧分类', 1, 'bm-note-uuid-1');
  INSERT INTO note_project_links (note_id, project_id) VALUES (801, 701);
  INSERT INTO reminder_lists (id, name, color, icon, sort_order) VALUES (501, '历史提醒列表', 'blue', 'list', 1);
  INSERT INTO reminder_sections (id, list_id, name) VALUES (502, 501, '历史分区');
  INSERT INTO daily_tasks (id, title, date, is_completed, priority, list_id, section_id, project_id, recurrence_type) VALUES (601, 'BM历史提醒', '2026-12-29', 0, '中', 501, 502, 701, 'none');
  INSERT INTO daily_task_subtasks (id, daily_task_id, title) VALUES (701, 601, 'BM历史提醒子任务');
  INSERT INTO tasks (id, project_id, name, status, priority, due_date) VALUES (611, 701, 'BM历史正式任务', '进行中', '高', '2026-12-30');
  INSERT INTO calendar_calendars (id, name, color, sort_order) VALUES (601, '历史日历', '#3b82f6', 2);
  INSERT INTO calendar_events (id, calendar_id, title, kind, start_date, end_date, all_day, recurrence_type, notes) VALUES (621, 601, 'BM历史日程', 'event', '2026-12-30', '2026-12-30', 1, 'none', '#历史关联项目');
  INSERT INTO habits (id, name, color) VALUES (701, '早睡', '#10b981');
  INSERT INTO habit_checkins (id, habit_id, checkin_date, level) VALUES (701, 701, '2026-12-27', 2);
  INSERT INTO work_attendance (id, work_date, check_in_at, pauses) VALUES (701, '2026-12-27', '09:00', '[]');
  INSERT INTO work_attendance_settings (id, work_start, work_end, workdays) VALUES (1, '09:00', '18:00', '1,2,3,4,5');
`)
bmDb.close()
const bongmaster = new BongMasterService(bmPath)

// 探索转正保留本地便签，不向 BongMaster 推送也不清空 local_notes。
const keepPromote = database.saveProject({ name: '保留便签转正', status: '探索中' })
notes.createNote(keepPromote.id, { title: '转正保留的便签', content: '保留在本地库' })
const graduated = database.exploreProject(keepPromote.id, 'promote')
assert.equal(graduated.status, '进行中')
assert.equal(graduated.bongmaster_id, null)
assert.equal(notes.listNotes(keepPromote.id).length, 1, 'promote must keep local notes')
assert.equal(bongmaster.listNotes(701).length, 1, 'no BM note pushed')

const linkedLegacy = database.saveProject({ name: '历史关联项目', status: '进行中' })
database.linkBongmasterProject(linkedLegacy.id, 701)
const localTasks = new LocalTaskService(database.db, tmp)
const migrator = new PlannerHubService(database, { bongmaster, localTasks, userData: tmp, onChange: () => {} })
const migrated = migrator.migrateLocalFromBongMasterOnce({ localNotes: notes })
assert.ok(migrated.notes === 1 && migrated.reminders === 1 && migrated.tasks === 1 && migrated.events === 1 && migrated.lists === 1 && migrated.subtasks === 1, `migration copied rows: ${JSON.stringify(migrated)}`)
const localRows = notes.listNotes(linkedLegacy.id)
assert.ok(localRows.some(n => n.title === 'BM历史便签A' && n.content === '历史正文A' && n.category === '旧分类' && n.is_pinned), 'BM note copied into local_notes')
assert.ok(bongmaster.listNotes(701).some(n => n.title === 'BM历史便签A'), 'BongMaster source note is untouched (read-only)')
assert.ok(localTasks.listReminders(linkedLegacy.id).some(r => r.title === 'BM历史提醒'), 'migrated reminder visible in local task store')
assert.ok(localTasks.list(linkedLegacy.id).some(t => t.title === 'BM历史正式任务'), 'migrated formal task visible in local task store')
assert.ok(localTasks.listEvents(linkedLegacy.id).some(e => e.title === 'BM历史日程'), 'migrated calendar event visible in local task store')
assert.equal(migrator.migrateLocalFromBongMasterOnce({ localNotes: notes }).skipped, true, 'second migration run is skipped')
assert.equal(notes.listNotes(linkedLegacy.id).length, 1, 'no duplicate notes after repeat call')

// 运行期纯本地 PlannerHubService（bongmaster: null）能读到刚迁入的数据（含列表/分区映射）。
const pureLocalHub = new PlannerHubService(database, { bongmaster: null, localTasks, userData: tmp, onChange: () => {} })
const hubRem = pureLocalHub.getReminders().find(r => r.title === 'BM历史提醒')
assert.ok(hubRem && hubRem.list_name === '历史提醒列表' && hubRem.section_name === '历史分区', `reminder list/section mapped: ${JSON.stringify(hubRem)}`)
assert.equal(pureLocalHub.getDailySubtasks(hubRem.id).length, 1)
assert.ok(pureLocalHub.getAllTasks().some(t => t.name === 'BM历史正式任务' && t.project_id === linkedLegacy.id))
assert.ok(pureLocalHub.getCalendarData('2026-12-01', '2026-12-31').events.some(e => e.title === 'BM历史日程'))
assert.equal(pureLocalHub.getAllHabits().filter(h => h.name === '早睡').length, 1)
migrator.bongmaster = null

// 便签导出 PDF：打印 HTML 需要转义标题、保留正文并内联 KaTeX（字体改为 file:// 绝对路径）
const { buildNotePrintHtml, sanitizePdfFilename } = require('../electron/services/note-pdf-service')
const printHtml = buildNotePrintHtml({ title: '测试 <标题>', html: '<p>正文内容</p>' })
assert.ok(printHtml.includes('<h1>测试 &lt;标题&gt;</h1>'))
assert.ok(printHtml.includes('<p>正文内容</p>'))
assert.ok(printHtml.includes('.katex-display'))
assert.ok(!/url\(["']?fonts\//.test(printHtml), 'KaTeX 字体应重写为 file:// 绝对路径')
assert.equal(sanitizePdfFilename('报告/2026:总结*?'), '报告-2026-总结--')

// 主页便签推送到 Apple Notes（备忘录）：payload 构建 + 冲突/重建状态机 + 关联表持久化（mock bridge，绝不触碰真实备忘录）
async function runAppleNotesChecks() {
  const { AppleNotesService, syncNoteToAppleNotes } = require('../electron/services/apple-notes-service')
  const svc = new AppleNotesService({ imageBaseDir: path.join(tmp, 'note-images') })
  const targetNote = hubNotes.createNote(0, {
    title: '差旅记录',
    content: '# 差旅记录\n\n报销金额 $x^2$ 元\n\n$$\\sum_{i=1}^n x_i$$\n\n![票据](/notepad/hub-1/receipt 1.png)',
    category: '财务'
  })
  const payload = svc.buildPayload(targetNote, { mathMode: 'latex' })
  assert.equal(payload.title, '差旅记录')
  assert.ok(payload.body.includes('language-latex') && payload.body.includes('\\sum_{i=1}^n x_i'), '块级公式转 LaTeX 代码块')
  assert.ok(payload.body.includes('<code>x^2</code>'), '行内公式转 LaTeX 行内代码')
  assert.ok(payload.body.includes('file://') && payload.body.includes('/note-images/notepad/hub-1/receipt%201.png'), '图片转 note-images 下的 file:// 绝对路径')
  assert.ok(payload.body.includes('<strong>BongProject</strong>') && payload.body.includes('分类: 财务') && !payload.body.includes('BongMaster'))
  const scriptPayload = svc.buildPayload({ id: 999, title: 'x', content: '<script>alert(1)</script><p>hi</p>' }, { mathMode: 'latex' })
  assert.ok(!scriptPayload.body.includes('<script'), 'HTML 脚本被清理')
  assert.ok(svc.formatAutomationError('Not authorized to send Apple events (-1743)').includes('BongProject'))
  assert.ok(svc.formatAutomationError('Not authorized (-1743)').includes('自动化'))

  const assertLinksBefore = hubNotes.getNote(0, targetNote.id)
  assert.equal(assertLinksBefore.apple_note_id, '', '未推送时 apple_note_id 为空')
  assert.equal(hubNotes.getAppleNoteLink(targetNote.id), null)

  const appleSide = new Map()
  let seq = 0
  let updates = 0
  svc.createNote = async p => {
    const appleNoteId = `ic-note-${++seq}`
    appleSide.set(appleNoteId, { title: p.title, body: p.body })
    return { success: true, appleNoteId, title: p.title, body: p.body, appleHash: svc.hashSnapshot(p.title, p.body) }
  }
  svc.getNote = async id => {
    const row = appleSide.get(id)
    if (!row) return { success: false, status: 'not_found' }
    return { success: true, appleNoteId: id, title: row.title, body: row.body, appleHash: svc.hashSnapshot(row.title, row.body) }
  }
  svc.updateNote = async (id, p) => {
    if (!appleSide.has(id)) return { success: false, status: 'not_found' }
    updates += 1
    appleSide.set(id, { title: p.title, body: p.body })
    return { success: true, appleNoteId: id, title: p.title, body: p.body, appleHash: svc.hashSnapshot(p.title, p.body) }
  }

  const r1 = await syncNoteToAppleNotes({ service: svc, note: targetNote, link: null })
    assert.equal(r1.result.status, 'created')
    hubNotes.upsertAppleNoteLink(targetNote.id, r1.linkData)
    const linked1 = hubNotes.getNote(0, targetNote.id)
    assert.equal(linked1.apple_note_id, r1.result.appleNoteId)
    assert.ok(linked1.apple_note_last_synced_at)

    let link = hubNotes.getAppleNoteLink(targetNote.id)
    const r2 = await syncNoteToAppleNotes({ service: svc, note: targetNote, link })
    assert.equal(r2.result.status, 'updated')
    assert.equal(updates, 1)

    // Apple 端被外部改动 -> conflict，不覆盖；force=true 才覆盖
    appleSide.get(link.apple_note_id).body = '<p>Apple 外部修改</p>'
    const conflictRes = await syncNoteToAppleNotes({ service: svc, note: targetNote, link })
    assert.equal(conflictRes.result.status, 'conflict')
    assert.equal(conflictRes.linkData, null)
    assert.equal(updates, 1, '冲突未确认前绝不写入 Apple 端')
    assert.equal(appleSide.get(link.apple_note_id).body, '<p>Apple 外部修改</p>')
    const forceRes = await syncNoteToAppleNotes({ service: svc, note: targetNote, link, options: { force: true } })
    assert.equal(forceRes.result.status, 'updated')
    assert.equal(updates, 2)

    // Apple 端被删 -> not_found；recreate=true 新建并更新原关联
    const oldAppleId = link.apple_note_id
    appleSide.delete(oldAppleId)
    const goneRes = await syncNoteToAppleNotes({ service: svc, note: targetNote, link })
    assert.equal(goneRes.result.status, 'not_found')
    const recreateRes = await syncNoteToAppleNotes({ service: svc, note: targetNote, link, options: { recreate: true } })
    assert.equal(recreateRes.result.status, 'recreated')
    hubNotes.upsertAppleNoteLink(targetNote.id, recreateRes.linkData)
    const linkedAfter = hubNotes.getNote(0, targetNote.id)
    assert.ok(linkedAfter.apple_note_id && linkedAfter.apple_note_id !== oldAppleId, '重建后关联指向新的 Apple Note id')
  assert.equal(hubNotes.listNotes(0).find(n => n.id === targetNote.id).apple_note_id, linkedAfter.apple_note_id, '列表 LEFT JOIN 带出关联信息')
}

runAppleNotesChecks().then(() => {
  bongmaster.db.close()
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('notes check passed')
}).catch(error => {
  console.error(error)
  process.exit(1)
})
