const fs = require('node:fs')
const fsp = require('node:fs/promises')
const crypto = require('node:crypto')
const Database = require('better-sqlite3')

const hashNoteContent = content => crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')

function projectTagPattern(projectName) {
  const name = String(projectName || '').trim()
  if (!name) return null
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[\\s,，;；、])#${escaped}(?=$|[\\s,，;；。、])`)
}

function hasProjectTag(notes, projectName) {
  const pattern = projectTagPattern(projectName)
  return Boolean(pattern && pattern.test(String(notes || '')))
}

function appendProjectTag(notes, projectName) {
  const name = String(projectName || '').trim()
  if (!name) return String(notes || '')
  const text = String(notes || '').trim()
  if (hasProjectTag(text, name)) return text
  return text ? `${text}\n#${name}` : `#${name}`
}

class BongMasterService {
  constructor(dbPath) {
    this.dbPath = dbPath
    this.db = null
    this.error = ''
    this.timer = null
    this.lastVersion = null
    this.listeners = new Set()
  }

  ensure() {
    if (this.db) return this.db
    if (!fs.existsSync(this.dbPath)) throw new Error('没有找到 BongMaster 数据库')
    this.db = new Database(this.dbPath, { timeout: 3000 })
    this.db.pragma('busy_timeout = 3000')
    this.db.pragma('journal_mode = WAL')
    this.db.prepare('SELECT 1 FROM desktop_notes LIMIT 1').get()
    return this.db
  }

  status() {
    try {
      this.ensure()
      return { available: true, path: this.dbPath, error: '' }
    } catch (failure) {
      return { available: false, path: this.dbPath, error: String(failure?.message || failure) }
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.db) this.db.close()
    this.db = null
  }

  dataVersion() {
    return this.ensure().pragma('data_version', { simple: true })
  }

  listProjectsForSync() {
    const db = this.ensure()
    try {
      return db.prepare(`SELECT id, name, description, status, priority, start_date, due_date, is_ongoing, overview, progress, updated_at
        FROM projects WHERE deleted_at IS NULL ORDER BY id`).all()
    } catch {
      return db.prepare('SELECT id, name, description, status, updated_at FROM projects WHERE deleted_at IS NULL ORDER BY id').all()
    }
  }

  watch(callback) {
    this.listeners.add(callback)
    if (!this.timer) {
      this.timer = setInterval(() => {
        try {
          const version = this.dataVersion()
          if (this.lastVersion === null) this.lastVersion = version
          else if (version !== this.lastVersion) {
            this.lastVersion = version
            for (const listener of this.listeners) listener()
          }
        } catch (failure) {
          this.error = String(failure?.message || failure)
        }
      }, 800)
      this.timer.unref?.()
    }
    return () => {
      this.listeners.delete(callback)
      if (!this.listeners.size && this.timer) {
        clearInterval(this.timer)
        this.timer = null
      }
    }
  }

  notePayload(row) {
    return {
      id: row.id,
      title: row.title || '',
      content: row.content || '',
      category: row.category || '',
      is_pinned: Boolean(row.is_pinned),
      is_archived: Boolean(row.is_archived),
      created_at: row.created_at,
      updated_at: row.updated_at,
      content_hash: hashNoteContent(row.content)
    }
  }

  taskLists() {
    return this.ensure().prepare('SELECT id, name, kind FROM reminder_lists WHERE deleted_at IS NULL ORDER BY is_pinned DESC, sort_order, id').all()
  }

  taskRow(row, lists) {
    const list = lists.find(item => item.id === row.list_id)
    return {
      id: row.id,
      title: row.title || '',
      date: row.date || '',
      due_time: row.due_time || '',
      remind_time: row.remind_time || '',
      is_completed: Boolean(row.is_completed),
      is_flagged: Boolean(row.is_flagged),
      priority: row.priority || '中',
      tags: row.tags || '',
      url: row.url || '',
      notes: row.notes || '',
      recurrence_type: row.recurrence_type || 'none',
      recurrence_value: row.recurrence_value || '',
      recurrence_end_date: row.recurrence_end_date || '',
      repeat_from_completion: Boolean(row.repeat_from_completion),
      list_id: row.list_id || null,
      list_name: list?.name || '',
      project_id: row.project_id || null,
      subtask_count: Number(row.subtask_count) || 0,
      attachment_count: Number(row.attachment_count) || 0,
      completed_at: row.completed_at || '',
      updated_at: row.updated_at || ''
    }
  }

  listProjectTasks(project) {
    const db = this.ensure()
    const name = String(project?.name || '').trim()
    const linkedId = Number.isInteger(project?.bongmaster_id) ? project.bongmaster_id : null
    if (!name && !linkedId) return []
    const needle = name.toLowerCase()
    const tokens = [...new Set(String(name).split(/[\s_\-/·()（）]+/).map(token => token.trim()).filter(token => token.length >= 5).map(token => token.toLowerCase()))]
    const needed = Math.min(2, tokens.length)
    const lists = this.taskLists()
    return db.prepare(`SELECT dt.*,
        (SELECT count(*) FROM daily_task_subtasks s WHERE s.daily_task_id = dt.id AND s.deleted_at IS NULL) AS subtask_count,
        (SELECT count(*) FROM reminder_attachments a WHERE a.daily_task_id = dt.id AND a.deleted_at IS NULL) AS attachment_count
      FROM daily_tasks dt WHERE dt.deleted_at IS NULL
      ORDER BY dt.is_completed ASC, CASE WHEN dt.date IS NULL OR dt.date = '' THEN 1 ELSE 0 END, dt.date ASC, dt.id DESC LIMIT 500`)
      .all()
      .filter(row => {
        if (String(row.title || '').startsWith('项目标签：')) return false
        if (linkedId && row.project_id === linkedId) return true
        const tags = String(row.tags || '').split(/[,，]/).map(tag => tag.trim())
        if (name && tags.includes(name)) return true
        const title = String(row.title || '').toLowerCase()
        if (needle && (title.includes(needle) || tags.join(' ').toLowerCase().includes(needle))) return true
        if (!needed) return false
        return tokens.filter(token => title.includes(token)).length >= needed
      })
      .map(row => this.taskRow(row, lists))
  }

  ensureProjectTags(projects) {
    const db = this.ensure()
    const lists = this.taskLists()
    const defaultList = lists.find(list => list.name === '提醒事项')?.id ?? lists[0]?.id ?? null
    const tagsInUse = new Set()
    for (const row of db.prepare('SELECT tags FROM daily_tasks WHERE deleted_at IS NULL').all()) {
      for (const tag of String(row.tags || '').split(/[,，]/)) {
        const value = tag.trim()
        if (value) tagsInUse.add(value)
      }
    }
    let created = 0
    let tagged = 0
    for (const project of projects) {
      const name = String(project?.name || '').trim()
      if (!name || tagsInUse.has(name)) continue
      const linked = Number.isInteger(project?.bongmaster_id)
        ? db.prepare(`SELECT id, tags FROM daily_tasks WHERE deleted_at IS NULL AND project_id = ?
            ORDER BY is_completed ASC, id DESC LIMIT 1`).get(project.bongmaster_id)
        : null
      if (linked) {
        const nextTags = [String(linked.tags || '').trim(), name].filter(Boolean).join(', ')
        db.prepare(`UPDATE daily_tasks SET tags = ?, updated_at = CURRENT_TIMESTAMP, last_modified_at = ?,
          sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE id = ?`)
          .run(nextTags, new Date().toISOString(), linked.id)
        tagged += 1
      } else {
        this.createTask({ name, bongmaster_id: project.bongmaster_id || null }, {
          kind: 'reminder',
          title: `项目标签：${name}`,
          list_id: defaultList,
          completed: true
        })
        created += 1
      }
      tagsInUse.add(name)
    }
    return { created, tagged }
  }

  createTask(project, input = {}) {
    const db = this.ensure()
    const title = String(input.title || '').trim().slice(0, 300)
    if (!title) throw new Error('请填写任务标题')
    const kind = input.kind === 'reminder' ? 'reminder' : 'task'
    const dateValue = kind === 'task'
      ? String(input.date || '').trim() || new Date().toLocaleDateString('sv-SE')
      : String(input.date || '').trim()
    if (dateValue && !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) throw new Error('日期格式应为 YYYY-MM-DD')
    let listId = null
    if (kind === 'reminder') {
      const lists = this.taskLists()
      listId = lists.find(item => item.id === Number(input.list_id))?.id ?? lists[0]?.id ?? null
    }
    const tags = [String(project?.name || '').trim(), ...String(input.tags || '').split(/[,，]/).map(item => item.trim())]
      .filter(Boolean).join(', ').slice(0, 500)
    const device = db.prepare('SELECT updated_device_id AS device FROM daily_tasks WHERE updated_device_id IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.device || crypto.randomUUID()
    const completed = input.completed ? 1 : 0
    const now = new Date().toISOString()
    const id = Number(db.prepare(`INSERT INTO daily_tasks (title, date, is_completed, completed_at, priority, tags, notes, list_id, project_id,
      due_time, is_flagged, url, remind_time, recurrence_type, recurrence_value, recurrence_end_date, repeat_from_completion,
      created_at, updated_at, uuid, created_device_id, updated_device_id, sync_version, last_modified_at, sync_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, 1, ?, 'dirty')`).run(
      title,
      dateValue,
      completed,
      completed ? now : null,
      String(input.priority || '中').slice(0, 10),
      tags,
      String(input.notes || ''),
      listId,
      Number.isInteger(project?.bongmaster_id) ? project.bongmaster_id : null,
      String(input.due_time || ''),
      input.is_flagged ? 1 : 0,
      String(input.url || '').slice(0, 2000),
      String(input.remind_time || ''),
      String(input.recurrence_type || 'none'),
      String(input.recurrence_value || ''),
      String(input.recurrence_end_date || ''),
      input.repeat_from_completion ? 1 : 0,
      crypto.randomUUID(),
      device,
      device,
      now
    ).lastInsertRowid)
    return this.taskRow(db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(id), this.taskLists())
  }

  deleteTask(taskId) {
    const db = this.ensure()
    const row = db.prepare('SELECT id FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!row) return { deleted: false }
    db.prepare(`UPDATE daily_tasks SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, last_modified_at = ?,
      sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE id = ?`).run(new Date().toISOString(), row.id)
    return { deleted: true }
  }

  setTaskCompleted(taskId, completed) {
    const db = this.ensure()
    const row = db.prepare('SELECT id FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!row) throw new Error('任务不存在或已删除')
    const done = completed ? 1 : 0
    db.prepare(`UPDATE daily_tasks SET is_completed = ?, completed_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END,
      updated_at = CURRENT_TIMESTAMP, last_modified_at = ?, sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty'
      WHERE id = ?`).run(done, done, new Date().toISOString(), row.id)
    return { id: row.id, is_completed: Boolean(done) }
  }

  taskBundle(taskId) {
    const db = this.ensure()
    const row = db.prepare('SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!row) throw new Error('任务不存在或已删除')
    return {
      task: this.taskRow(row, this.taskLists()),
      subtasks: this.listSubtasks(taskId),
      attachments: this.listAttachments(taskId)
    }
  }

  updateTask(taskId, patch = {}) {
    const db = this.ensure()
    const row = db.prepare('SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!row) throw new Error('任务不存在或已删除')
    const columns = []
    const values = []
    const set = (column, value) => { columns.push(`${column} = ?`); values.push(value) }
    if (patch.title !== undefined) {
      const title = String(patch.title).trim().slice(0, 300)
      if (!title) throw new Error('标题不能为空')
      set('title', title)
    }
    if (patch.notes !== undefined) set('notes', String(patch.notes))
    if (patch.tags !== undefined) set('tags', String(patch.tags).slice(0, 500))
    if (patch.date !== undefined) {
      const date = String(patch.date || '').trim()
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式应为 YYYY-MM-DD')
      set('date', date)
    }
    if (patch.due_time !== undefined) {
      const time = String(patch.due_time || '').trim()
      if (time && !/^\d{2}:\d{2}$/.test(time)) throw new Error('时间格式应为 HH:MM')
      set('due_time', time)
    }
    if (patch.remind_time !== undefined) {
      const time = String(patch.remind_time || '').trim()
      if (time && !/^\d{2}:\d{2}$/.test(time)) throw new Error('提醒时间格式应为 HH:MM')
      set('remind_time', time)
    }
    if (patch.list_id !== undefined) {
      const listId = patch.list_id === null || patch.list_id === '' ? null : Number(patch.list_id)
      if (listId !== null) {
        const list = db.prepare('SELECT id FROM reminder_lists WHERE id = ? AND deleted_at IS NULL').get(listId)
        if (!list) throw new Error('提醒列表不存在')
      }
      set('list_id', listId)
      set('section_id', null)
    }
    if (patch.priority !== undefined) set('priority', String(patch.priority || '中').slice(0, 10))
    if (patch.is_flagged !== undefined) set('is_flagged', patch.is_flagged ? 1 : 0)
    if (patch.url !== undefined) set('url', String(patch.url || '').slice(0, 2000))
    if (patch.recurrence_type !== undefined) set('recurrence_type', String(patch.recurrence_type || 'none'))
    if (patch.recurrence_value !== undefined) set('recurrence_value', String(patch.recurrence_value || ''))
    if (patch.recurrence_end_date !== undefined) {
      const date = String(patch.recurrence_end_date || '').trim()
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('重复截止日期格式应为 YYYY-MM-DD')
      set('recurrence_end_date', date)
    }
    if (patch.repeat_from_completion !== undefined) set('repeat_from_completion', patch.repeat_from_completion ? 1 : 0)
    if (!columns.length) return this.taskRow(row, this.taskLists())
    columns.push('updated_at = CURRENT_TIMESTAMP', 'last_modified_at = ?', 'sync_version = COALESCE(sync_version, 1) + 1', "sync_state = 'dirty'")
    values.push(new Date().toISOString(), row.id)
    db.prepare(`UPDATE daily_tasks SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return this.taskRow(db.prepare('SELECT * FROM daily_tasks WHERE id = ?').get(row.id), this.taskLists())
  }

  listSubtasks(taskId) {
    return this.ensure().prepare(`SELECT * FROM daily_task_subtasks WHERE daily_task_id = ? AND deleted_at IS NULL
      ORDER BY sort_order ASC, id ASC`).all(Number(taskId))
      .map(row => ({ id: row.id, title: row.title, is_completed: Boolean(row.is_completed), sort_order: row.sort_order }))
  }

  createSubtask(taskId, title) {
    const db = this.ensure()
    const parent = db.prepare('SELECT id FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!parent) throw new Error('任务不存在或已删除')
    const value = String(title || '').trim().slice(0, 300)
    if (!value) throw new Error('子任务标题不能为空')
    const order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM daily_task_subtasks WHERE daily_task_id = ? AND deleted_at IS NULL').get(Number(taskId)).next
    const device = db.prepare('SELECT updated_device_id AS device FROM daily_tasks WHERE updated_device_id IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.device || crypto.randomUUID()
    const result = db.prepare(`INSERT INTO daily_task_subtasks (daily_task_id, title, is_completed, sort_order, created_at, updated_at,
      uuid, created_device_id, updated_device_id, sync_version, last_modified_at, sync_state)
      VALUES (?, ?, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?, ?, 1, ?, 'dirty')`)
      .run(Number(taskId), value, order, crypto.randomUUID(), device, device, new Date().toISOString())
    return db.prepare('SELECT * FROM daily_task_subtasks WHERE id = ?').get(result.lastInsertRowid)
  }

  updateSubtask(subtaskId, patch = {}) {
    const db = this.ensure()
    const row = db.prepare('SELECT * FROM daily_task_subtasks WHERE id = ? AND deleted_at IS NULL').get(Number(subtaskId))
    if (!row) throw new Error('子任务不存在或已删除')
    const columns = []
    const values = []
    if (patch.title !== undefined) {
      const title = String(patch.title).trim().slice(0, 300)
      if (!title) throw new Error('子任务标题不能为空')
      columns.push('title = ?'); values.push(title)
    }
    if (patch.is_completed !== undefined) {
      columns.push('is_completed = ?'); values.push(patch.is_completed ? 1 : 0)
    }
    if (!columns.length) return row
    columns.push('updated_at = CURRENT_TIMESTAMP', 'last_modified_at = ?', 'sync_version = COALESCE(sync_version, 1) + 1', "sync_state = 'dirty'")
    values.push(new Date().toISOString(), row.id)
    db.prepare(`UPDATE daily_task_subtasks SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return db.prepare('SELECT * FROM daily_task_subtasks WHERE id = ?').get(row.id)
  }

  deleteSubtask(subtaskId) {
    const db = this.ensure()
    const row = db.prepare('SELECT id FROM daily_task_subtasks WHERE id = ? AND deleted_at IS NULL').get(Number(subtaskId))
    if (!row) return { deleted: false }
    db.prepare(`UPDATE daily_task_subtasks SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, last_modified_at = ?,
      sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE id = ?`).run(new Date().toISOString(), row.id)
    return { deleted: true }
  }

  attachmentDir(taskId) {
    return path.join(path.dirname(this.dbPath), 'uploads', 'reminders', String(Number(taskId)))
  }

  attachmentPayload(row) {
    return {
      id: row.id,
      original_filename: row.original_filename,
      file_size: row.file_size,
      mime_type: row.mime_type,
      path: path.join(this.attachmentDir(row.daily_task_id), path.basename(row.filename))
    }
  }

  listAttachments(taskId) {
    return this.ensure().prepare(`SELECT * FROM reminder_attachments WHERE daily_task_id = ? AND deleted_at IS NULL
      ORDER BY created_at ASC, id ASC`).all(Number(taskId)).map(row => this.attachmentPayload(row))
  }

  async addAttachment(taskId, file = {}) {
    const db = this.ensure()
    const parent = db.prepare('SELECT id FROM daily_tasks WHERE id = ? AND deleted_at IS NULL').get(Number(taskId))
    if (!parent) throw new Error('任务不存在或已删除')
    const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer || [])
    if (!buffer.length) throw new Error('附件内容为空')
    const safeName = String(file.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 160) || 'file'
    const dir = this.attachmentDir(taskId)
    await fsp.mkdir(dir, { recursive: true })
    const filename = `${crypto.randomUUID()}_${safeName}`
    await fsp.writeFile(path.join(dir, filename), buffer)
    const result = db.prepare(`INSERT INTO reminder_attachments (daily_task_id, filename, original_filename, file_size, mime_type)
      VALUES (?, ?, ?, ?, ?)`).run(Number(taskId), filename, safeName, buffer.length, file.mime || 'application/octet-stream')
    return this.attachmentPayload(db.prepare('SELECT * FROM reminder_attachments WHERE id = ?').get(result.lastInsertRowid))
  }

  attachmentById(attachmentId) {
    const row = this.ensure().prepare('SELECT * FROM reminder_attachments WHERE id = ? AND deleted_at IS NULL').get(Number(attachmentId))
    return row ? this.attachmentPayload(row) : null
  }

  deleteAttachment(attachmentId) {
    const db = this.ensure()
    const row = db.prepare('SELECT * FROM reminder_attachments WHERE id = ? AND deleted_at IS NULL').get(Number(attachmentId))
    if (!row) return { deleted: false }
    try { fs.rmSync(this.attachmentPayload(row).path, { force: true }) } catch { /* 文件已不存在 */ }
    db.prepare('UPDATE reminder_attachments SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.id)
    return { deleted: true }
  }

  insertProject(input = {}) {
    const name = String(input.name || '').trim().slice(0, 120)
    if (!name) throw new Error('项目名称不能为空')
    const db = this.ensure()
    const result = db.prepare(`
      INSERT INTO projects (name, description, status, priority, start_date, due_date, is_ongoing, overview, progress, uuid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      String(input.description || ''),
      String(input.status || '进行中'),
      String(input.priority || '中'),
      input.start_date || null,
      input.due_date || null,
      input.is_ongoing ? 1 : 0,
      String(input.overview || ''),
      String(input.progress || ''),
      crypto.randomUUID()
    )
    return Number(result.lastInsertRowid)
  }

  updateProject(projectId, input = {}) {
    const db = this.ensure()
    const id = Number(projectId)
    const existing = db.prepare('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL').get(id)
    if (!existing) throw new Error('BongMaster 项目不存在或已删除')
    const name = input.name !== undefined ? String(input.name).trim().slice(0, 120) : existing.name
    if (!name) throw new Error('项目名称不能为空')
    const description = input.description !== undefined ? String(input.description) : existing.description ?? ''
    const status = input.status !== undefined ? String(input.status) : existing.status ?? '未开始'
    const priority = input.priority !== undefined ? String(input.priority) : existing.priority ?? '中'
    const startDate = input.start_date !== undefined ? input.start_date || null : existing.start_date ?? null
    const dueDate = input.due_date !== undefined ? input.due_date || null : existing.due_date ?? null
    const isOngoing = input.is_ongoing !== undefined ? (input.is_ongoing ? 1 : 0) : existing.is_ongoing ?? 0
    const overview = input.overview !== undefined ? String(input.overview) : existing.overview ?? ''
    const progress = input.progress !== undefined ? String(input.progress) : existing.progress ?? ''
    db.prepare(`
      UPDATE projects SET name = ?, description = ?, status = ?, priority = ?, start_date = ?, due_date = ?,
        is_ongoing = ?, overview = ?, progress = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(name, description, status, priority, startDate, dueDate, isOngoing, overview, progress, id)
    return db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  }

  insertNote(projectId, note = {}) {
    const db = this.ensure()
    const title = String(note.title || '').slice(0, 300)
    const content = String(note.content || '')
    const category = String(note.category || '').slice(0, 80)
    if (category) this.ensureCategory(category)
    const result = db.prepare(`
      INSERT INTO desktop_notes (title, content, category, is_pinned, is_archived, created_at, updated_at, uuid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      title,
      content,
      category,
      note.is_pinned ? 1 : 0,
      note.is_archived ? 1 : 0,
      note.created_at || new Date().toISOString(),
      note.updated_at || new Date().toISOString(),
      note.uuid || crypto.randomUUID()
    )
    const noteId = Number(result.lastInsertRowid)
    db.prepare('INSERT INTO note_project_links (note_id, project_id, created_at, uuid) VALUES (?, ?, CURRENT_TIMESTAMP, ?)')
      .run(noteId, Number(projectId), crypto.randomUUID())
    return noteId
  }

  createProjectWithNotes(projectInput, notes = []) {
    const db = this.ensure()
    const create = db.transaction(() => {
      const projectId = this.insertProject(projectInput)
      const noteIds = notes.map(note => this.insertNote(projectId, note))
      return { projectId, noteIds }
    })
    return create()
  }

  linkExistingNote(noteId, projectId) {
    const db = this.ensure()
    const link = db.prepare('SELECT note_id, deleted_at FROM note_project_links WHERE note_id = ? AND project_id = ?')
      .get(Number(noteId), Number(projectId))
    if (!link) {
      db.prepare('INSERT INTO note_project_links (note_id, project_id, created_at, uuid) VALUES (?, ?, CURRENT_TIMESTAMP, ?)')
        .run(Number(noteId), Number(projectId), crypto.randomUUID())
      return
    }
    if (link.deleted_at) db.prepare('UPDATE note_project_links SET deleted_at = NULL WHERE note_id = ? AND project_id = ?').run(Number(noteId), Number(projectId))
  }

  importNotes(projectId, notes = []) {
    const db = this.ensure()
    const importAll = db.transaction(() => notes.map(note => {
      if (note.uuid) {
        const existing = db.prepare('SELECT id, deleted_at FROM desktop_notes WHERE uuid = ?').get(String(note.uuid))
        if (existing) {
          if (existing.deleted_at) db.prepare('UPDATE desktop_notes SET deleted_at = NULL WHERE id = ?').run(existing.id)
          this.linkExistingNote(existing.id, projectId)
          return existing.id
        }
      }
      return this.insertNote(projectId, note)
    }))
    return importAll()
  }

  deleteProject(projectId, noteIds = []) {
    const db = this.ensure()
    const remove = db.transaction(() => {
      for (const noteId of noteIds) {
        db.prepare('DELETE FROM note_project_links WHERE note_id = ? AND project_id = ?').run(Number(noteId), Number(projectId))
        db.prepare('DELETE FROM desktop_notes WHERE id = ?').run(Number(noteId))
      }
      db.prepare('DELETE FROM note_project_links WHERE project_id = ?').run(Number(projectId))
      db.prepare('DELETE FROM projects WHERE id = ?').run(Number(projectId))
    })
    remove()
  }

  calendarList() {
    return this.ensure().prepare('SELECT id, name, color FROM calendar_calendars WHERE is_visible = 1 ORDER BY sort_order, id').all()
  }

  nameTokens(name) {
    return [...new Set(String(name || '').split(/[\s_\-/·()（）]+/).map(token => token.trim()).filter(token => token.length >= 5).map(token => token.toLowerCase()))]
  }

  eventRow(row, calendars) {
    return {
      id: row.id,
      source: 'calendar',
      calendar_id: row.calendar_id,
      calendar_name: calendars.find(item => item.id === row.calendar_id)?.name || '',
      calendar_color: calendars.find(item => item.id === row.calendar_id)?.color || '#3b82f6',
      title: row.title || '',
      kind: row.kind || 'event',
      start_date: row.start_date || '',
      end_date: row.end_date || '',
      start_time: row.start_time || '',
      end_time: row.end_time || '',
      all_day: Boolean(row.all_day),
      location: row.location || '',
      notes: row.notes || '',
      tags: '',
      recurrence_type: row.recurrence_type || 'none',
      recurrence_value: row.recurrence_value || '',
      recurrence_end_date: row.recurrence_end_date || ''
    }
  }

  listProjectEvents(project) {
    const name = String(project?.name || '').trim()
    if (!name) return []
    const calendars = this.calendarList()
    return this.ensure().prepare('SELECT * FROM calendar_events ORDER BY start_date ASC, start_time ASC, id ASC LIMIT 500').all()
      .filter(row => hasProjectTag(row.notes, name))
      .map(row => this.eventRow(row, calendars))
  }

  createEvent(input = {}, project = null) {
    const db = this.ensure()
    const title = String(input.title || '').trim().slice(0, 300)
    if (!title) throw new Error('请填写日程标题')
    const startDate = String(input.start_date || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error('开始日期格式应为 YYYY-MM-DD')
    const endDate = String(input.end_date || startDate).trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new Error('结束日期格式应为 YYYY-MM-DD')
    const calendarId = Number(input.calendar_id) || 1
    const calendar = db.prepare('SELECT id FROM calendar_calendars WHERE id = ?').get(calendarId)
    if (!calendar) throw new Error('日历不存在')
    const result = db.prepare(`INSERT INTO calendar_events (calendar_id, title, kind, start_date, end_date, start_time, end_time, all_day,
      location, notes, recurrence_type, recurrence_value, recurrence_end_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      calendarId,
      title,
      String(input.kind || 'event'),
      startDate,
      endDate,
      String(input.start_time || '') || null,
      String(input.end_time || '') || null,
      input.all_day ? 1 : 0,
      String(input.location || ''),
      appendProjectTag(input.notes, project?.name),
      String(input.recurrence_type || 'none'),
      String(input.recurrence_value || ''),
      String(input.recurrence_end_date || '') || null
    )
    return this.eventRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(result.lastInsertRowid), this.calendarList())
  }

  updateEvent(eventId, patch = {}) {
    const db = this.ensure()
    const row = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(Number(eventId))
    if (!row) throw new Error('日程不存在')
    const columns = []
    const values = []
    if (patch.title !== undefined) {
      const title = String(patch.title).trim().slice(0, 300)
      if (!title) throw new Error('标题不能为空')
      columns.push('title = ?'); values.push(title)
    }
    if (patch.calendar_id !== undefined) {
      const calendarId = Number(patch.calendar_id)
      if (!db.prepare('SELECT id FROM calendar_calendars WHERE id = ?').get(calendarId)) throw new Error('日历不存在')
      columns.push('calendar_id = ?'); values.push(calendarId)
    }
    for (const field of ['kind', 'start_date', 'end_date', 'start_time', 'end_time', 'location', 'notes', 'recurrence_type', 'recurrence_value', 'recurrence_end_date']) {
      if (patch[field] !== undefined) { columns.push(`${field} = ?`); values.push(String(patch[field] ?? '')) }
    }
    if (patch.all_day !== undefined) { columns.push('all_day = ?'); values.push(patch.all_day ? 1 : 0) }
    if (!columns.length) return this.eventRow(row, this.calendarList())
    columns.push('updated_at = CURRENT_TIMESTAMP')
    values.push(row.id)
    db.prepare(`UPDATE calendar_events SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return this.eventRow(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(row.id), this.calendarList())
  }

  deleteEvent(eventId) {
    const db = this.ensure()
    const row = db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(Number(eventId))
    if (!row) return { deleted: false }
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(row.id)
    return { deleted: true }
  }

  formalTaskRow(row) {
    return {
      id: row.id,
      source: 'bm-task',
      title: row.name || '',
      status: row.status || '待办',
      priority: row.priority || '中',
      assignee: row.assignee || '',
      date: row.due_date || '',
      notes: row.description || '',
      tags: row.tags || '',
      is_completed: row.status === '已完成',
      is_archived: Boolean(row.is_archived),
      completed_at: row.completed_at || '',
      updated_at: row.updated_at || ''
    }
  }

  listFormalTasks(project) {
    if (!Number.isInteger(project?.bongmaster_id)) return []
    return this.ensure().prepare(`SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL
      ORDER BY CASE status WHEN '进行中' THEN 0 WHEN '待办' THEN 1 ELSE 2 END, due_date, id DESC`)
      .all(project.bongmaster_id).map(row => this.formalTaskRow(row))
  }

  formalTask(project, taskId) {
    if (!Number.isInteger(project?.bongmaster_id)) throw new Error('这个项目还没有关联 BongMaster 项目')
    const row = this.ensure().prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ? AND deleted_at IS NULL')
      .get(Number(taskId), project.bongmaster_id)
    if (!row) throw new Error('任务不存在或已删除')
    return row
  }

  createFormalTask(project, input = {}) {
    if (!Number.isInteger(project?.bongmaster_id)) throw new Error('这个项目还没有关联 BongMaster 项目')
    const db = this.ensure()
    const name = String(input.title || input.name || '').trim().slice(0, 300)
    if (!name) throw new Error('请填写任务名称')
    const device = db.prepare('SELECT updated_device_id AS device FROM tasks WHERE updated_device_id IS NOT NULL ORDER BY id DESC LIMIT 1').get()?.device || crypto.randomUUID()
    const now = new Date().toISOString()
    const status = ['待办', '进行中', '已完成'].includes(input.status) ? input.status : '待办'
    const result = db.prepare(`INSERT INTO tasks (project_id, name, status, priority, assignee, due_date, description, tags,
      sort_order, is_archived, uuid, created_device_id, updated_device_id, sync_version, last_modified_at, sync_state, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 1, ?, 'dirty', ?)`).run(
      project.bongmaster_id,
      name,
      status,
      String(input.priority || '中'),
      String(input.assignee || ''),
      String(input.date || '') || null,
      String(input.notes || ''),
      String(input.tags || '').slice(0, 500),
      crypto.randomUUID(),
      device,
      device,
      now,
      status === '已完成' ? now : null
    )
    return this.formalTaskRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(result.lastInsertRowid))
  }

  updateFormalTask(project, taskId, patch = {}) {
    const db = this.ensure()
    const row = this.formalTask(project, taskId)
    const columns = []
    const values = []
    const set = (column, value) => { columns.push(`${column} = ?`); values.push(value) }
    if (patch.title !== undefined) {
      const name = String(patch.title).trim().slice(0, 300)
      if (!name) throw new Error('任务名称不能为空')
      set('name', name)
    }
    if (patch.status !== undefined) {
      const status = ['待办', '进行中', '已完成'].includes(patch.status) ? patch.status : row.status
      set('status', status)
      set('completed_at', status === '已完成' ? (row.completed_at || new Date().toISOString()) : null)
    }
    if (patch.priority !== undefined) set('priority', String(patch.priority || '中'))
    if (patch.assignee !== undefined) set('assignee', String(patch.assignee || ''))
    if (patch.date !== undefined) set('due_date', String(patch.date || '') || null)
    if (patch.notes !== undefined) set('description', String(patch.notes || ''))
    if (patch.tags !== undefined) set('tags', String(patch.tags || '').slice(0, 500))
    if (!columns.length) return this.formalTaskRow(row)
    columns.push('updated_at = CURRENT_TIMESTAMP', 'last_modified_at = ?', 'sync_version = COALESCE(sync_version, 1) + 1', "sync_state = 'dirty'")
    values.push(new Date().toISOString(), row.id)
    db.prepare(`UPDATE tasks SET ${columns.join(', ')} WHERE id = ?`).run(...values)
    return this.formalTaskRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(row.id))
  }

  deleteFormalTask(project, taskId) {
    const db = this.ensure()
    const row = this.formalTask(project, taskId)
    db.prepare(`UPDATE tasks SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, last_modified_at = ?,
      sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE id = ?`).run(new Date().toISOString(), row.id)
    return { deleted: true }
  }

  listNotes(projectId) {
    const rows = this.ensure().prepare(`
      SELECT dn.* FROM desktop_notes dn
      JOIN note_project_links npl ON npl.note_id = dn.id AND npl.deleted_at IS NULL
      WHERE npl.project_id = ? AND dn.deleted_at IS NULL
      ORDER BY dn.is_pinned DESC, dn.updated_at DESC, dn.id DESC
    `).all(Number(projectId))
    return rows.map(row => this.notePayload(row))
  }

  listCategories() {
    return this.ensure().prepare('SELECT name FROM categories WHERE deleted_at IS NULL ORDER BY name').all().map(row => row.name)
  }

  ensureCategory(name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) return
    const db = this.ensure()
    const existing = db.prepare('SELECT id, deleted_at FROM categories WHERE name = ?').get(value)
    if (existing) {
      if (existing.deleted_at) {
        try {
          db.prepare("UPDATE categories SET deleted_at = NULL, sync_version = COALESCE(sync_version, 1) + 1, last_modified_at = ?, sync_state = 'dirty' WHERE id = ?")
            .run(new Date().toISOString(), existing.id)
        } catch {
          db.prepare('UPDATE categories SET deleted_at = NULL WHERE id = ?').run(existing.id)
        }
      }
      return
    }
    try {
      db.prepare("INSERT INTO categories (name, uuid, sync_version, last_modified_at, sync_state) VALUES (?, ?, 1, ?, 'dirty')")
        .run(value, crypto.randomUUID(), new Date().toISOString())
    } catch {
      db.prepare('INSERT OR IGNORE INTO categories (name) VALUES (?)').run(value)
    }
  }

  createCategory(name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) throw new Error('分类名称不能为空')
    const db = this.ensure()
    const existing = db.prepare('SELECT id, deleted_at FROM categories WHERE name = ?').get(value)
    if (existing && !existing.deleted_at) throw new Error('分类已存在')
    this.ensureCategory(value)
    return this.listCategories()
  }

  deleteCategory(name) {
    const value = String(name || '').trim()
    if (!value) return { deleted: false, changed: 0 }
    const db = this.ensure()
    const now = new Date().toISOString()
    let changed = 0
    const remove = db.transaction(() => {
      try {
        const notes = db.prepare('SELECT id FROM desktop_notes WHERE category = ? AND deleted_at IS NULL').all(value)
        const update = db.prepare("UPDATE desktop_notes SET category = '', updated_at = CURRENT_TIMESTAMP, last_modified_at = ?, sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE category = ? AND deleted_at IS NULL")
        changed = update.run(now, value).changes
      } catch {
        const update = db.prepare("UPDATE desktop_notes SET category = '', updated_at = CURRENT_TIMESTAMP WHERE category = ? AND deleted_at IS NULL")
        changed = update.run(value).changes
      }
      try {
        db.prepare("UPDATE categories SET deleted_at = CURRENT_TIMESTAMP, last_modified_at = ?, sync_version = COALESCE(sync_version, 1) + 1, sync_state = 'dirty' WHERE name = ? AND deleted_at IS NULL")
          .run(now, value)
      } catch {
        db.prepare('DELETE FROM categories WHERE name = ?').run(value)
      }
    })
    remove()
    return { deleted: true, changed }
  }

  getNote(noteId) {
    const row = this.ensure().prepare('SELECT * FROM desktop_notes WHERE id = ? AND deleted_at IS NULL').get(Number(noteId))
    return row ? this.notePayload(row) : null
  }

  createNote(projectId, input = {}) {
    const db = this.ensure()
    const title = String(input.title || '').slice(0, 300)
    const content = String(input.content || '')
    const category = String(input.category || '').slice(0, 80)
    if (category) this.ensureCategory(category)
    const create = db.transaction(() => {
      const result = db.prepare(`INSERT INTO desktop_notes (title, content, category, is_pinned, is_archived, created_at, updated_at, uuid)
        VALUES (?, ?, ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)`).run(title, content, category, crypto.randomUUID())
      const noteId = Number(result.lastInsertRowid)
      db.prepare('INSERT INTO note_project_links (note_id, project_id, created_at, uuid) VALUES (?, ?, CURRENT_TIMESTAMP, ?)')
        .run(noteId, Number(projectId), crypto.randomUUID())
      return noteId
    })
    return this.getNote(create())
  }

  updateNote(noteId, input = {}, expectedHash) {
    const existing = this.getNote(noteId)
    if (!existing) throw new Error('便签不存在或已删除')
    if (expectedHash && hashNoteContent(existing.content) !== expectedHash) {
      return { conflict: true, note: existing }
    }
    const title = input.title !== undefined ? String(input.title).slice(0, 300) : existing.title
    const content = input.content !== undefined ? String(input.content) : existing.content
    const category = input.category !== undefined ? String(input.category).slice(0, 80) : existing.category
    if (category) this.ensureCategory(category)
    const isPinned = input.is_pinned !== undefined ? (input.is_pinned ? 1 : 0) : (existing.is_pinned ? 1 : 0)
    const isArchived = input.is_archived !== undefined ? (input.is_archived ? 1 : 0) : (existing.is_archived ? 1 : 0)
    this.ensure().prepare(`UPDATE desktop_notes SET title = ?, content = ?, category = ?, is_pinned = ?, is_archived = ?,
      updated_at = CURRENT_TIMESTAMP, last_modified_at = CURRENT_TIMESTAMP,
      sync_version = COALESCE(sync_version, 1) + 1 WHERE id = ?`).run(title, content, category, isPinned, isArchived, Number(noteId))
    return { conflict: false, note: this.getNote(noteId) }
  }

  restoreNote(noteId) {
    const db = this.ensure()
    const id = Number(noteId)
    const note = db.prepare('SELECT id FROM desktop_notes WHERE id = ?').get(id)
    if (!note) throw new Error('便签不存在')
    const restore = db.transaction(() => {
      db.prepare('UPDATE desktop_notes SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id)
      db.prepare('UPDATE note_project_links SET deleted_at = NULL WHERE note_id = ?').run(id)
    })
    restore()
    return this.getNote(id)
  }

  deleteNote(noteId) {
    const db = this.ensure()
    const id = Number(noteId)
    const note = db.prepare('SELECT id FROM desktop_notes WHERE id = ? AND deleted_at IS NULL').get(id)
    if (!note) return { deleted: false }
    const remove = db.transaction(() => {
      db.prepare('UPDATE note_project_links SET deleted_at = CURRENT_TIMESTAMP WHERE note_id = ? AND deleted_at IS NULL').run(id)
      db.prepare('UPDATE desktop_notes SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id)
    })
    remove()
    return { deleted: true }
  }
}

module.exports = { BongMasterService }
