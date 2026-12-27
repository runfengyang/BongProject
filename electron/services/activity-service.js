const DAY = 86400000

function localDayStart(value) {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function dateKey(value) {
  if (value === null || value === undefined || value === '') return ''
  let date
  if (typeof value === 'number') {
    const ms = value > 1e11 ? value : value * 1000
    date = new Date(ms)
  } else {
    const text = String(value)
    date = new Date(text.includes('T') ? text : text.replace(' ', 'T'))
  }
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('sv-SE')
}

class ActivityService {
  constructor(database, bongmaster) {
    this.database = database
    this.bongmaster = bongmaster
  }

  projectActivity(projectId, days = 180) {
    const project = this.database.getProject(projectId)
    const span = Math.max(7, Math.min(365, Math.trunc(Number(days)) || 180))
    const today = localDayStart(Date.now())
    const start = today - (span - 1) * DAY
    const rows = new Map()

    const addAt = (key, type, count = 1) => {
      if (!key) return
      const at = new Date(`${key}T00:00:00`).getTime()
      if (!Number.isFinite(at) || at < start || at > today) return
      const row = rows.get(key) || { date: key, files: 0, chats: 0, tasks: 0, count: 0 }
      row[type] += count
      row.count += count
      rows.set(key, row)
    }
    const add = (value, type, count = 1) => addAt(dateKey(value), type, count)

    const files = this.database.db.prepare(`
      SELECT a.modified_at
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE s.project_id = ? AND a.present = 1
        AND CASE WHEN a.modified_at > 100000000000 THEN a.modified_at ELSE a.modified_at * 1000 END >= ?
    `).all(project.id, start)
    for (const file of files) add(file.modified_at, 'files')

    const messages = this.database.db.prepare(`
      SELECT m.session_id AS sessionId, m.created_at AS createdAt
      FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.project_id = ? AND m.created_at IS NOT NULL
        AND CASE WHEN m.created_at > 100000000000 THEN m.created_at ELSE m.created_at * 1000 END >= ?
    `).all(project.id, start)
    const chatDays = new Map()
    for (const message of messages) {
      const key = dateKey(message.createdAt)
      if (!key) continue
      const sessions = chatDays.get(key) || new Set()
      sessions.add(message.sessionId)
      chatDays.set(key, sessions)
    }
    for (const [key, sessions] of chatDays) addAt(key, 'chats', sessions.size)

    const localTasks = this.database.db.prepare(`
      SELECT updated_at FROM project_tasks WHERE project_id = ? AND is_completed = 1 AND list_id IS NULL
    `).all(project.id)
    for (const task of localTasks) add(task.updated_at, 'tasks')

    let partial = false
    if (project.bongmaster_id) {
      try {
        const bmTasks = [
          ...this.bongmaster.listProjectTasks(project),
          ...this.bongmaster.listFormalTasks(project)
        ]
        for (const task of bmTasks) {
          if (!task.is_completed) continue
          add(task.completed_at || task.updated_at, 'tasks')
        }
      } catch {
        partial = true
      }
    }

    const data = [...rows.values()].sort((a, b) => a.date.localeCompare(b.date))
    const totals = data.reduce((sum, row) => ({
      files: sum.files + row.files,
      chats: sum.chats + row.chats,
      tasks: sum.tasks + row.tasks,
      count: sum.count + row.count
    }), { files: 0, chats: 0, tasks: 0, count: 0 })

    return { days: span, startDate: dateKey(start), endDate: dateKey(today), data, totals, partial }
  }
}

module.exports = { ActivityService }
