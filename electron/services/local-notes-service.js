const crypto = require('node:crypto')

const hashNoteContent = content => crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')

class LocalNotesService {
  constructor(db, options = {}) {
    this.db = db
    this.hub = Boolean(options?.hub)
    this.notesTable = this.hub ? 'hub_notes' : 'local_notes'
    this.categoriesTable = this.hub ? 'hub_note_categories' : 'local_note_categories'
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
      uuid: row.uuid || '',
      content_hash: hashNoteContent(row.content),
      ...(this.hub ? {
        apple_note_id: row.apple_note_id || '',
        apple_note_title: row.apple_note_title || '',
        apple_note_last_synced_at: row.apple_note_last_synced_at || null
      } : {})
    }
  }

  listNotes(projectId) {
    if (this.hub) {
      const rows = this.db.prepare(`
        SELECT n.*, l.apple_note_id, l.apple_note_title, l.last_synced_at AS apple_note_last_synced_at
        FROM hub_notes n
        LEFT JOIN hub_apple_note_links l ON l.note_id = n.id
        WHERE n.deleted_at IS NULL
        ORDER BY n.is_pinned DESC, n.updated_at DESC, n.id DESC
      `).all()
      return rows.map(row => this.notePayload(row))
    }
    const rows = this.db.prepare(`
      SELECT * FROM local_notes
      WHERE project_id = ? AND deleted_at IS NULL
      ORDER BY is_pinned DESC, updated_at DESC, id DESC
    `).all(Number(projectId))
    return rows.map(row => this.notePayload(row))
  }

  listCategories(projectId) {
    const pid = Number(projectId)
    const stored = this.db.prepare(this.hub
      ? `SELECT name FROM ${this.categoriesTable}`
      : `SELECT name FROM ${this.categoriesTable} WHERE project_id = ?`).all(...(this.hub ? [] : [pid])).map(row => String(row.name || ''))
    const used = this.db.prepare(this.hub
      ? `SELECT DISTINCT category FROM ${this.notesTable} WHERE deleted_at IS NULL AND category <> ''`
      : `SELECT DISTINCT category FROM ${this.notesTable} WHERE project_id = ? AND deleted_at IS NULL AND category <> ''`).all(...(this.hub ? [] : [pid])).map(row => String(row.category || ''))
    return [...new Set([...stored, ...used].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }

  ensureCategory(projectId, name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) return
    if (this.hub) {
      this.db.prepare(`INSERT OR IGNORE INTO ${this.categoriesTable} (name) VALUES (?)`).run(value)
    } else {
      this.db.prepare(`INSERT OR IGNORE INTO ${this.categoriesTable} (project_id, name) VALUES (?, ?)`).run(Number(projectId), value)
    }
  }

  createCategory(projectId, name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) throw new Error('分类名称不能为空')
    const pid = Number(projectId)
    const existing = this.db.prepare(this.hub
      ? `SELECT name FROM ${this.categoriesTable} WHERE name = ?`
      : `SELECT name FROM ${this.categoriesTable} WHERE project_id = ? AND name = ?`).get(...(this.hub ? [value] : [pid, value]))
    const used = this.db.prepare(this.hub
      ? `SELECT 1 FROM ${this.notesTable} WHERE deleted_at IS NULL AND category = ? LIMIT 1`
      : `SELECT 1 FROM ${this.notesTable} WHERE project_id = ? AND deleted_at IS NULL AND category = ? LIMIT 1`).get(...(this.hub ? [value] : [pid, value]))
    if (existing || used) throw new Error('分类已存在')
    this.ensureCategory(projectId, value)
    return this.listCategories(projectId)
  }

  deleteCategory(projectId, name) {
    const value = String(name || '').trim()
    if (!value) return { deleted: false }
    if (this.hub) {
      this.db.prepare(`DELETE FROM ${this.categoriesTable} WHERE name = ?`).run(value)
      const result = this.db.prepare(`UPDATE ${this.notesTable} SET category = '', updated_at = CURRENT_TIMESTAMP WHERE category = ? AND deleted_at IS NULL`).run(value)
      return { deleted: true, changed: result.changes }
    }
    this.db.prepare(`DELETE FROM ${this.categoriesTable} WHERE project_id = ? AND name = ?`).run(Number(projectId), value)
    const result = this.db.prepare(`
      UPDATE ${this.notesTable} SET category = '', updated_at = CURRENT_TIMESTAMP
      WHERE project_id = ? AND category = ? AND deleted_at IS NULL
    `).run(Number(projectId), value)
    return { deleted: true, changed: result.changes }
  }

  getNote(projectId, noteId) {
    const row = this.hub
      ? this.db.prepare(`
        SELECT n.*, l.apple_note_id, l.apple_note_title, l.last_synced_at AS apple_note_last_synced_at
        FROM hub_notes n
        LEFT JOIN hub_apple_note_links l ON l.note_id = n.id
        WHERE n.id = ? AND n.deleted_at IS NULL
      `).get(Number(noteId))
      : this.db.prepare(`SELECT * FROM ${this.notesTable} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).get(Number(noteId), Number(projectId))
    return row ? this.notePayload(row) : null
  }

  getAppleNoteLink(noteId) {
    if (!this.hub) return null
    const row = this.db.prepare('SELECT * FROM hub_apple_note_links WHERE note_id = ?').get(Number(noteId))
    return row ? { ...row } : null
  }

  upsertAppleNoteLink(noteId, data = {}) {
    if (!this.hub) throw new Error('仅主页便签支持 Apple Notes 关联')
    this.db.prepare(`
      INSERT INTO hub_apple_note_links (
        note_id, apple_note_id, apple_note_title, last_synced_at, last_synced_hash, last_synced_apple_hash, updated_at
      )
      VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(note_id) DO UPDATE SET
        apple_note_id = excluded.apple_note_id,
        apple_note_title = excluded.apple_note_title,
        last_synced_at = CURRENT_TIMESTAMP,
        last_synced_hash = excluded.last_synced_hash,
        last_synced_apple_hash = excluded.last_synced_apple_hash,
        updated_at = CURRENT_TIMESTAMP
    `).run(Number(noteId), String(data.apple_note_id || ''), String(data.apple_note_title || ''), String(data.last_synced_hash || ''), String(data.last_synced_apple_hash || ''))
    return this.getAppleNoteLink(noteId)
  }

  createNote(projectId, input = {}) {
    const title = String(input.title || '').slice(0, 300)
    const content = String(input.content || '')
    const category = String(input.category || '').slice(0, 80)
    if (category) this.ensureCategory(projectId, category)
    const uuid = crypto.randomUUID()
    const result = this.hub
      ? this.db.prepare(`INSERT INTO ${this.notesTable} (title, content, category, is_pinned, is_archived, created_at, updated_at, uuid) VALUES (?, ?, ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)`).run(title, content, category, uuid)
      : this.db.prepare(`INSERT INTO ${this.notesTable} (project_id, title, content, category, is_pinned, is_archived, created_at, updated_at, uuid) VALUES (?, ?, ?, ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)`).run(Number(projectId), title, content, category, uuid)
    return this.getNote(projectId, result.lastInsertRowid)
  }

  updateNote(projectId, noteId, input = {}, expectedHash) {
    const existing = this.getNote(projectId, noteId)
    if (!existing) throw new Error('便签不存在或已删除')
    if (expectedHash && hashNoteContent(existing.content) !== expectedHash) {
      return { conflict: true, note: existing }
    }
    const title = input.title !== undefined ? String(input.title).slice(0, 300) : existing.title
    const content = input.content !== undefined ? String(input.content) : existing.content
    const category = input.category !== undefined ? String(input.category).slice(0, 80) : existing.category
    if (category) this.ensureCategory(projectId, category)
    const isPinned = input.is_pinned !== undefined ? (input.is_pinned ? 1 : 0) : (existing.is_pinned ? 1 : 0)
    const isArchived = input.is_archived !== undefined ? (input.is_archived ? 1 : 0) : (existing.is_archived ? 1 : 0)
    if (this.hub) {
      this.db.prepare(`UPDATE ${this.notesTable} SET title = ?, content = ?, category = ?, is_pinned = ?, is_archived = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(title, content, category, isPinned, isArchived, Number(noteId))
    } else {
      this.db.prepare(`UPDATE ${this.notesTable} SET title = ?, content = ?, category = ?, is_pinned = ?, is_archived = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?`)
        .run(title, content, category, isPinned, isArchived, Number(noteId), Number(projectId))
    }
    return { conflict: false, note: this.getNote(projectId, noteId) }
  }

  deleteNote(projectId, noteId) {
    if (!this.getNote(projectId, noteId)) return { deleted: false }
    if (this.hub) {
      this.db.prepare(`UPDATE ${this.notesTable} SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(Number(noteId))
    } else {
      this.db.prepare(`UPDATE ${this.notesTable} SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?`).run(Number(noteId), Number(projectId))
    }
    return { deleted: true }
  }

  restoreNote(projectId, noteId) {
    const row = this.db.prepare(`SELECT id FROM ${this.notesTable} WHERE id = ?${this.hub ? '' : ' AND project_id = ?'}`)
      .get(...(this.hub ? [Number(noteId)] : [Number(noteId), Number(projectId)]))
    if (!row) throw new Error('便签不存在')
    this.db.prepare(`UPDATE ${this.notesTable} SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(Number(noteId))
    return this.getNote(projectId, noteId)
  }
}

module.exports = { LocalNotesService }
