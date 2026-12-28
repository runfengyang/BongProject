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

// 活动统计只读本地库，绝不访问 BongMaster 数据库。
const bongmaster = {
  listProjectTasks: () => { throw new Error('activity must not read BongMaster') },
  listFormalTasks: () => { throw new Error('activity must not read BongMaster') }
}
const activity = new ActivityService(database, bongmaster)
const result = activity.projectActivity(project.id, 30)
assert.equal(result.partial, false)
assert.equal(result.totals.files, 1)
assert.equal(result.totals.chats, 1)
assert.equal(result.totals.tasks, 1)
assert.equal(result.totals.count, 3)
const first = result.data.find(row => row.date === dayOne)
assert.ok(first)
assert.equal(first.files, 1)
assert.equal(first.chats, 1)
assert.equal(first.tasks, 1)
assert.equal(first.count, 3)

// 本地提醒与日程回退（无 BongMaster / release 模式使用）：与本地任务表隔离、不混入任务统计。
const reminder = localTasks.create(project.id, { title: '本地提醒', list_id: 1, date: dayOne, is_completed: true })
database.db.prepare('UPDATE project_tasks SET updated_at = ? WHERE id = ?').run(`${dayOne} 12:00:00`, reminder.id)
assert.equal(localTasks.list(project.id).length, 1, 'reminders do not mix into local task list')
assert.equal(localTasks.listReminders(project.id).length, 1)
assert.equal(localTasks.listReminders(project.id)[0].list_id, 1)
assert.ok(localTasks.listReminders(project.id)[0].list_name)
assert.equal(localTasks.get(project.id, reminder.id).task.title, '本地提醒')
localTasks.createSubtask(project.id, reminder.id, '子步骤')
assert.equal(localTasks.get(project.id, reminder.id).subtasks.length, 1, 'reminder supports subtasks via shared task id')
localTasks.setCompleted(project.id, reminder.id, true)
localTasks.update(project.id, reminder.id, { is_flagged: true, priority: '高' })
assert.equal(localTasks.get(project.id, reminder.id).task.priority, '高')
assert.equal(activity.projectActivity(project.id, 30).totals.tasks, 1, 'completed local reminder is not counted as a completed task')

const ev = localTasks.createEvent(project.id, { title: '组会', start_date: dayOne, end_date: dayOne, all_day: true })
assert.equal(ev.source, 'calendar')
assert.equal(ev.calendar_name, '默认日历')
assert.ok(ev.calendar_color)
assert.equal(localTasks.listEvents(project.id).length, 1)
assert.equal(localTasks.updateEvent(project.id, ev.id, { location: 'A101' }).location, 'A101')
assert.equal(localTasks.deleteEvent(project.id, ev.id).deleted, true)
assert.equal(localTasks.listEvents(project.id).length, 0)

// 重复实例化走迁移分支（list_id 已存在时不重复 ALTER）。
new LocalTaskService(database.db, tmp)
assert.equal(localTasks.list(project.id).length, 1)

// 项目内创建提醒（list_id 非空）自动带上项目名标签；普通本地任务不自动加
const taggedReminder = localTasks.create(project.id, { title: '带标签提醒', list_id: 1, tags: '重点, #自定义' })
const taggedReminderTags = String(taggedReminder.tags).split(',').map(s => s.trim())
assert.ok(taggedReminderTags.includes('重点') && taggedReminderTags.includes('自定义'), '保留用户原有标签并去掉多余 # 前缀')
assert.ok(taggedReminderTags.includes(project.name), '提醒自动加入项目名标签（侧边栏显示为 #项目名）')
const dupTagReminder = localTasks.create(project.id, { title: '已有项目标签', list_id: 1, tags: project.name })
assert.equal(String(dupTagReminder.tags).split(',').map(s => s.trim()).filter(t => t === project.name).length, 1, '项目标签已存在时不重复追加')
const plainTask = localTasks.create(project.id, { title: '纯本地任务' })
assert.ok(!String(plainTask.tags).split(',').map(s => s.trim()).includes(project.name), '不带 list_id 的本地任务不自动加项目标签')

database.db.close()
fs.rmSync(tmp, { recursive: true, force: true })
console.log('activity check passed')
