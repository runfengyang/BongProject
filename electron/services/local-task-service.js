const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')

const TASK_FIELDS = ['title', 'notes', 'tags', 'date', 'due_time', 'remind_time', 'priority', 'is_completed', 'is_flagged', 'url', 'recurrence_type', 'recurrence_value', 'recurrence_end_date', 'repeat_from_completion']

class LocalTaskService {
  constructor(db, baseDir) {
    this.db = db
    this.attachmentsDir = path.join(baseDir, 'local-task-attachments')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL DEFAULT '',
        due_time TEXT NOT NULL DEFAULT '',
        remind_time TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT '中',
        is_completed INTEGER NOT NULL DEFAULT 0,
        is_flagged INTEGER NOT NULL DEFAULT 0,
        url TEXT NOT NULL DEFAULT '',
        recurrence_type TEXT NOT NULL DEFAULT 'none',
        recurrence_value TEXT NOT NULL DEFAULT '',
        recurrence_end_date TEXT NOT NULL DEFAULT '',
        repeat_from_completion INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id, is_completed, date);
      CREATE TABLE IF NOT EXISTS project_task_subtasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        is_completed INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS project_task_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        filename TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `)
  }

  taskRow(row) {
    return {
      id: row.id,
      title: row.title,
      notes: row.notes || '',
      tags: row.tags || '',
      date: row.date || '',
      due_time: row.due_time || '',
      remind_time: row.remind_time || '',
      priority: row.priority || '中',
      is_completed: Boolean(row.is_completed),
      is_flagged: Boolean(row.is_flagged),
      url: row.url || '',
      recurrence_type: row.recurrence_type || 'none',
      recurrence_value: row.recurrence_value || '',
      recurrence_end_date: row.recurrence_end_date || '',
      repeat_from_completion: Boolean(row.repeat_from_completion),
      list_id: null,
      list_name: '',
      subtask_count: Number(row.subtask_count) || 0,
      attachment_count: Number(row.attachment_count) || 0,
      updated_at: row.updated_at || ''
    }
  }

  list(projectId) {
    return this.db.prepare(`SELECT t.*,
        (SELECT count(*) FROM project_task_subtasks s WHERE s.task_id = t.id) AS subtask_count,
        (SELECT count(*) FROM project_task_attachments a WHERE a.task_id = t.id) AS attachment_count
      FROM project_tasks t WHERE t.project_id = ?
      ORDER BY t.is_completed ASC, CASE WHEN t.date = '' THEN 1 ELSE 0 END, t.date ASC, t.id DESC`)
      .all(Number(projectId)).map(row => this.taskRow(row))
  }

  task(projectId, taskId) {
    const row = this.db.prepare('SELECT * FROM project_tasks WHERE id = ? AND project_id = ?').get(Number(taskId), Number(projectId))
    if (!row) throw new Error('本地任务不存在')
    return row
  }

  get(projectId, taskId) {
    const row = this.task(projectId, taskId)
    return { task: this.taskRow(row), subtasks: this.listSubtasks(taskId), attachments: this.listAttachments(taskId) }
  }

  create(projectId, input = {}) {
    const title = String(input.title || '').trim().slice(0, 300)
    if (!title) throw new Error('请填写任务标题')
    const result = this.db.prepare(`INSERT INTO project_tasks (project_id, title, notes, tags, date, due_time, remind_time, priority,
      is_completed, is_flagged, url, recurrence_type, recurrence_value, recurrence_end_date, repeat_from_completion)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      Number(projectId),
      title,
      String(input.notes || ''),
      String(input.tags || '').slice(0, 500),
      String(input.date || ''),
      String(input.due_time || ''),
      String(input.remind_time || ''),
      String(input.priority || '中'),
      input.is_completed ? 1 : 0,
      input.is_flagged ? 1 : 0,
      String(input.url || '').slice(0, 2000),
      String(input.recurrence_type || 'none'),
      String(input.recurrence_value || ''),
      String(input.recurrence_end_date || ''),
      input.repeat_from_completion ? 1 : 0
    )
    return this.taskRow(this.db.prepare('SELECT * FROM project_tasks WHERE id = ?').get(result.lastInsertRowid))
  }

  update(projectId, taskId, patch = {}) {
    const row = this.task(projectId, taskId)
    const columns = []
    const values = []
    const set = (column, value) => { columns.push(`${column} = ?`); values.push(value) }
    if (patch.title !== undefined) {
      const title = String(patch.title).trim().slice(0, 300)
      if (!title) throw new Error('标题不能为空')
      set('title', title)
    }
    for (const field of ['notes', 'tags', 'date', 'due_time', 'remind_time', 'priority', 'url', 'recurrence_type', 'recurrence_value', 'recurrence_end_date']) {
      if (patch[field] !== undefined) set(field, String(patch[field] ?? ''))
    }
    if (patch.is_completed !== undefined) set('is_completed', patch.is_completed ? 1 : 0)
    if (patch.is_flagged !== undefined) set('is_flagged', patch.is_flagged ? 1 : 0)
    if (patch.repeat_from_completion !== undefined) set('repeat_from_completion', patch.repeat_from_completion ? 1 : 0)
    if (!columns.length) return this.taskRow(row)
    columns.push('updated_at = CURRENT_TIMESTAMP')
    values.push(row.id)
    this.db.prepare(`UPDATE project_tasks SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return this.taskRow(this.db.prepare('SELECT * FROM project_tasks WHERE id = ?').get(row.id))
  }

  setCompleted(projectId, taskId, completed) {
    const row = this.task(projectId, taskId)
    this.db.prepare('UPDATE project_tasks SET is_completed = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(completed ? 1 : 0, row.id)
    return { id: row.id, is_completed: Boolean(completed) }
  }

  remove(projectId, taskId) {
    const row = this.task(projectId, taskId)
    for (const attachment of this.listAttachments(taskId)) {
      try { fs.rmSync(attachment.path, { force: true }) } catch { /* 文件已不存在 */ }
    }
    this.db.prepare('DELETE FROM project_task_attachments WHERE task_id = ?').run(row.id)
    this.db.prepare('DELETE FROM project_task_subtasks WHERE task_id = ?').run(row.id)
    this.db.prepare('DELETE FROM project_tasks WHERE id = ?').run(row.id)
    return { deleted: true }
  }

  listSubtasks(taskId) {
    return this.db.prepare('SELECT * FROM project_task_subtasks WHERE task_id = ? ORDER BY sort_order ASC, id ASC').all(Number(taskId))
      .map(row => ({ id: row.id, title: row.title, is_completed: Boolean(row.is_completed), sort_order: row.sort_order }))
  }

  createSubtask(projectId, taskId, title) {
    const task = this.task(projectId, taskId)
    const value = String(title || '').trim().slice(0, 300)
    if (!value) throw new Error('子任务标题不能为空')
    const order = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM project_task_subtasks WHERE task_id = ?').get(task.id).next
    const result = this.db.prepare('INSERT INTO project_task_subtasks (task_id, title, sort_order) VALUES (?, ?, ?)').run(task.id, value, order)
    return this.db.prepare('SELECT * FROM project_task_subtasks WHERE id = ?').get(result.lastInsertRowid)
  }

  updateSubtask(projectId, subtaskId, patch = {}) {
    const row = this.db.prepare(`SELECT s.* FROM project_task_subtasks s JOIN project_tasks t ON t.id = s.task_id
      WHERE s.id = ? AND t.project_id = ?`).get(Number(subtaskId), Number(projectId))
    if (!row) throw new Error('子任务不存在')
    const columns = []
    const values = []
    if (patch.title !== undefined) {
      const title = String(patch.title).trim().slice(0, 300)
      if (!title) throw new Error('子任务标题不能为空')
      columns.push('title = ?'); values.push(title)
    }
    if (patch.is_completed !== undefined) { columns.push('is_completed = ?'); values.push(patch.is_completed ? 1 : 0) }
    if (!columns.length) return row
    columns.push('updated_at = CURRENT_TIMESTAMP')
    values.push(row.id)
    this.db.prepare(`UPDATE project_task_subtasks SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return this.db.prepare('SELECT * FROM project_task_subtasks WHERE id = ?').get(row.id)
  }

  deleteSubtask(projectId, subtaskId) {
    const row = this.db.prepare(`SELECT s.id FROM project_task_subtasks s JOIN project_tasks t ON t.id = s.task_id
      WHERE s.id = ? AND t.project_id = ?`).get(Number(subtaskId), Number(projectId))
    if (!row) return { deleted: false }
    this.db.prepare('DELETE FROM project_task_subtasks WHERE id = ?').run(row.id)
    return { deleted: true }
  }

  attachmentDir(taskId) { return path.join(this.attachmentsDir, String(Number(taskId))) }

  attachmentPayload(row) {
    return {
      id: row.id,
      original_filename: row.original_filename,
      file_size: row.file_size,
      mime_type: row.mime_type,
      path: path.join(this.attachmentDir(row.task_id), path.basename(row.filename))
    }
  }

  listAttachments(taskId) {
    return this.db.prepare('SELECT * FROM project_task_attachments WHERE task_id = ? ORDER BY created_at ASC, id ASC').all(Number(taskId))
      .map(row => this.attachmentPayload(row))
  }

  async addAttachment(projectId, taskId, file = {}) {
    const task = this.task(projectId, taskId)
    const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer || [])
    if (!buffer.length) throw new Error('附件内容为空')
    const safeName = String(file.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 160) || 'file'
    const dir = this.attachmentDir(task.id)
    await fsp.mkdir(dir, { recursive: true })
    const filename = `${crypto.randomUUID()}_${safeName}`
    await fsp.writeFile(path.join(dir, filename), buffer)
    const result = this.db.prepare('INSERT INTO project_task_attachments (task_id, filename, original_filename, file_size, mime_type) VALUES (?, ?, ?, ?, ?)')
      .run(task.id, filename, safeName, buffer.length, file.mime || 'application/octet-stream')
    return this.attachmentPayload(this.db.prepare('SELECT * FROM project_task_attachments WHERE id = ?').get(result.lastInsertRowid))
  }

  attachmentPath(projectId, attachmentId) {
    const row = this.db.prepare(`SELECT a.* FROM project_task_attachments a JOIN project_tasks t ON t.id = a.task_id
      WHERE a.id = ? AND t.project_id = ?`).get(Number(attachmentId), Number(projectId))
    return row ? this.attachmentPayload(row).path : null
  }

  deleteAttachment(projectId, attachmentId) {
    const row = this.db.prepare(`SELECT a.* FROM project_task_attachments a JOIN project_tasks t ON t.id = a.task_id
      WHERE a.id = ? AND t.project_id = ?`).get(Number(attachmentId), Number(projectId))
    if (!row) return { deleted: false }
    try { fs.rmSync(this.attachmentPayload(row).path, { force: true }) } catch { /* 文件已不存在 */ }
    this.db.prepare('DELETE FROM project_task_attachments WHERE id = ?').run(row.id)
    return { deleted: true }
  }
}

module.exports = { LocalTaskService }
