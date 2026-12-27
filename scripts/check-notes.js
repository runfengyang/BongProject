const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalNotesService } = require('../electron/services/local-notes-service')
const { BongMasterService } = require('../electron/services/bongmaster-service')
const { syncProjects, migrateProjectNotes } = require('../electron/services/project-sync-service')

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-notes-'))
const bmPath = path.join(tmp, 'bongmaster.db')
const bmDb = new Database(bmPath)
bmDb.exec(`
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    status TEXT DEFAULT '未开始',
    priority TEXT DEFAULT '中',
    start_date DATE,
    due_date DATE,
    is_ongoing BOOLEAN DEFAULT 0,
    overview TEXT,
    progress TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    uuid TEXT,
    deleted_at TEXT
  );
  CREATE TABLE desktop_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    content TEXT NOT NULL,
    category TEXT DEFAULT '',
    is_pinned BOOLEAN DEFAULT 0,
    is_archived BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    uuid TEXT,
    deleted_at TEXT
  );
  CREATE TABLE note_project_links (
    note_id INTEGER NOT NULL,
    project_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    uuid TEXT,
    deleted_at TEXT,
    PRIMARY KEY (note_id, project_id)
  );
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    uuid TEXT,
    deleted_at TEXT,
    sync_version INTEGER DEFAULT 1,
    last_modified_at TEXT,
    sync_state TEXT DEFAULT 'clean'
  );
`)
bmDb.close()
const bongmaster = new BongMasterService(bmPath)

const promoted = database.saveProject({ name: '准备转正', status: '探索中' })
notes.createNote(promoted.id, { title: '转正笔记', content: '转正后的正式内容', category: '结论' })
const pushed = bongmaster.createProjectWithNotes({
  name: promoted.name,
  description: promoted.description,
  status: '进行中',
  priority: promoted.priority,
  start_date: promoted.start_date,
  due_date: promoted.due_date,
  overview: promoted.overview,
  progress: promoted.progress,
  is_ongoing: Boolean(promoted.focus)
}, notes.listNotes(promoted.id))
assert.ok(pushed.projectId > 0)
assert.equal(pushed.noteIds.length, 1)
const linked = database.exploreProject(promoted.id, 'promote', '', pushed.projectId)
assert.equal(linked.bongmaster_id, pushed.projectId)
assert.equal(linked.status, '进行中')
assert.deepEqual(notes.listNotes(promoted.id), [])
const formal = bongmaster.listNotes(pushed.projectId)
assert.equal(formal.length, 1)
assert.equal(formal[0].title, '转正笔记')
assert.equal(formal[0].content, '转正后的正式内容')
assert.equal(formal[0].category, '结论')

const updatedFormal = bongmaster.updateProject(pushed.projectId, {
  name: '准备转正（改名）',
  description: '新描述',
  status: '已暂停',
  priority: '高',
  start_date: '2026-12-01',
  due_date: '2026-12-31',
  overview: '新概览',
  progress: '50%',
  is_ongoing: 1
})
assert.equal(updatedFormal.name, '准备转正（改名）')
assert.equal(updatedFormal.description, '新描述')
assert.equal(updatedFormal.status, '已暂停')
assert.equal(updatedFormal.priority, '高')
assert.equal(updatedFormal.start_date, '2026-12-01')
assert.equal(updatedFormal.due_date, '2026-12-31')
assert.equal(updatedFormal.overview, '新概览')
assert.equal(updatedFormal.progress, '50%')
assert.equal(updatedFormal.is_ongoing, 1)
assert.throws(() => bongmaster.updateProject(999999, { name: '不存在' }), /不存在/)

bongmaster.deleteProject(pushed.projectId, pushed.noteIds)
assert.deepEqual(bongmaster.listNotes(pushed.projectId), [])
assert.equal(bongmaster.ensure().prepare('SELECT id FROM projects WHERE id = ?').get(pushed.projectId), undefined)

// 同步推送新项目时，本地便签必须跟着一起迁移到 BongMaster，否则关联后便签页读不到。
const syncResult = syncProjects(database, bongmaster)
assert.ok(syncResult.notesMigrated >= 2)
for (const local of [database.getProject(edited.id), database.getProject(failed.id)]) {
  assert.ok(local.bongmaster_id > 0)
  assert.deepEqual(notes.listNotes(local.id), [])
}
assert.equal(bongmaster.listNotes(database.getProject(edited.id).bongmaster_id)[0].content, '编辑状态不迁移')
assert.equal(bongmaster.listNotes(database.getProject(failed.id).bongmaster_id)[0].title, '探索笔记')

// 老数据：项目已在 BongMaster 关联但便签还留在 local_notes，打开便签页时迁移且不重复导入。
const legacyRemote = bongmaster.insertProject({ name: '已关联项目', status: '进行中' })
const legacyLocal = database.saveProject({ name: '已关联项目', status: '进行中' })
database.linkBongmasterProject(legacyLocal.id, legacyRemote)
notes.createNote(legacyLocal.id, { title: '旧本地便签', content: '同步 bug 修复', category: '研究资料' })
const linkedLegacy = database.getProject(legacyLocal.id)
assert.equal(migrateProjectNotes(database, bongmaster, linkedLegacy), 1)
assert.deepEqual(notes.listNotes(legacyLocal.id), [])
assert.deepEqual(bongmaster.listNotes(legacyRemote).map(note => note.title), ['旧本地便签'])
assert.equal(migrateProjectNotes(database, bongmaster, linkedLegacy), 0)
assert.equal(bongmaster.listNotes(legacyRemote).length, 1)

// 便签导出 PDF：打印 HTML 需要转义标题、保留正文并内联 KaTeX（字体改为 file:// 绝对路径）
const { buildNotePrintHtml, sanitizePdfFilename } = require('../electron/services/note-pdf-service')
const printHtml = buildNotePrintHtml({ title: '测试 <标题>', html: '<p>正文内容</p>' })
assert.ok(printHtml.includes('<h1>测试 &lt;标题&gt;</h1>'))
assert.ok(printHtml.includes('<p>正文内容</p>'))
assert.ok(printHtml.includes('.katex-display'))
assert.ok(!/url\(["']?fonts\//.test(printHtml), 'KaTeX 字体应重写为 file:// 绝对路径')
assert.equal(sanitizePdfFilename('报告/2026:总结*?'), '报告-2026-总结--')

bongmaster.db.close()
database.db.close()
fs.rmSync(tmp, { recursive: true, force: true })
console.log('notes check passed')
