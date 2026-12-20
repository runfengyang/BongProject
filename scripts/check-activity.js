const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { LocalTaskService } = require('../electron/services/local-task-service')
const { ActivityService } = require('../electron/services/activity-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-activity-'))
const database = new DatabaseService(':memory:')
const project = database.saveProject({ name: '活动统计', status: '进行中' })
database.db.prepare('UPDATE projects SET bongmaster_id = 1 WHERE id = ?').run(project.id)

const today = new Date()
today.setHours(0, 0, 0, 0)
const keyOf = offset => {
  const date = new Date(today)
  date.setDate(date.getDate() - offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const dayOne = keyOf(1)
const dayTwo = keyOf(2)
const at = (key, hour = 12) => new Date(`${key}T${String(hour).padStart(2, '0')}:00:00`).getTime()

const sourceId = Number(database.db.prepare("INSERT INTO sources (project_id, name, path, kind, device, state) VALUES (?, 'src', '/tmp/src', 'directory', 'test', 'available')").run(project.id).lastInsertRowid)
database.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present)
  VALUES (?, 'paper.md', 'paper.md', 'other', 10, ?, ?, 1)`).run(sourceId, at(dayOne, 10), at(dayOne, 10))

database.db.prepare(`INSERT INTO chat_sessions (id, source, source_session_id, title, project_id, file_path, indexed_at, parser_version)
  VALUES ('s1', 'kimi', 's1', '对话', ?, '/tmp/s1', ?, 1)`).run(project.id, at(dayOne, 11))
database.db.prepare(`INSERT INTO chat_messages (session_id, seq, role, content, created_at) VALUES ('s1', 0, 'user', 'hi', ?)`).run(at(dayOne, 11))

const localTasks = new LocalTaskService(database.db, tmp)
const localTask = localTasks.create(project.id, { title: '本地任务', is_completed: true })
database.db.prepare('UPDATE project_tasks SET updated_at = ? WHERE id = ?').run(`${dayOne} 12:00:00`, localTask.id)

const bongmaster = {
  listProjectTasks: () => [
    { is_completed: true, completed_at: `${dayOne}T09:00:00`, updated_at: '' },
    { is_completed: true, completed_at: `${dayTwo}T09:00:00`, updated_at: '' }
  ],
  listFormalTasks: () => []
}

const activity = new ActivityService(database, bongmaster)
const result = activity.projectActivity(project.id, 30)
assert.equal(result.partial, false)
assert.equal(result.totals.files, 1)
assert.equal(result.totals.chats, 1)
assert.equal(result.totals.tasks, 3)
assert.equal(result.totals.count, 5)
const first = result.data.find(row => row.date === dayOne)
assert.ok(first)
assert.equal(first.files, 1)
assert.equal(first.chats, 1)
assert.equal(first.tasks, 2)
assert.equal(first.count, 4)
const second = result.data.find(row => row.date === dayTwo)
assert.ok(second)
assert.equal(second.tasks, 1)

const partial = new ActivityService(database, {
  listProjectTasks: () => { throw new Error('offline') },
  listFormalTasks: () => { throw new Error('offline') }
}).projectActivity(project.id, 30)
assert.equal(partial.partial, true)
assert.equal(partial.totals.files, 1)
assert.equal(partial.totals.chats, 1)
assert.equal(partial.totals.tasks, 1)

database.db.close()
fs.rmSync(tmp, { recursive: true, force: true })
console.log('activity check passed')
