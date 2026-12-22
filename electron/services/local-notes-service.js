const crypto = require('node:crypto')

const hashNoteContent = content => crypto.createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex')

class LocalNotesService {
  constructor(db) {
    this.db = db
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
      content_hash: hashNoteContent(row.content)
    }
  }

  listNotes(projectId) {
    const rows = this.db.prepare(`
      SELECT * FROM local_notes
      WHERE project_id = ? AND deleted_at IS NULL
      ORDER BY is_pinned DESC, updated_at DESC, id DESC
    `).all(Number(projectId))
    return rows.map(row => this.notePayload(row))
  }

  listCategories(projectId) {
    const stored = this.db.prepare(`
      SELECT name FROM local_note_categories WHERE project_id = ?
    `).all(Number(projectId)).map(row => String(row.name || ''))
    const used = this.db.prepare(`
      SELECT DISTINCT category FROM local_notes
      WHERE project_id = ? AND deleted_at IS NULL AND category <> ''
    `).all(Number(projectId)).map(row => String(row.category || ''))
    return [...new Set([...stored, ...used].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }

  ensureCategory(projectId, name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) return
    this.db.prepare('INSERT OR IGNORE INTO local_note_categories (project_id, name) VALUES (?, ?)').run(Number(projectId), value)
  }

  createCategory(projectId, name) {
    const value = String(name || '').trim().slice(0, 80)
    if (!value) throw new Error('分类名称不能为空')
    const existing = this.db.prepare('SELECT name FROM local_note_categories WHERE project_id = ? AND name = ?').get(Number(projectId), value)
    const used = this.db.prepare('SELECT 1 FROM local_notes WHERE project_id = ? AND deleted_at IS NULL AND category = ? LIMIT 1').get(Number(projectId), value)
    if (existing || used) throw new Error('分类已存在')
    this.ensureCategory(projectId, value)
    return this.listCategories(projectId)
  }

  deleteCategory(projectId, name) {
    const value = String(name || '').trim()
    if (!value) return { deleted: false }
    this.db.prepare('DELETE FROM local_note_categories WHERE project_id = ? AND name = ?').run(Number(projectId), value)
    const result = this.db.prepare(`
      UPDATE local_notes SET category = '', updated_at = CURRENT_TIMESTAMP
      WHERE project_id = ? AND category = ? AND deleted_at IS NULL
    `).run(Number(projectId), value)
    return { deleted: true, changed: result.changes }
  }

  getNote(projectId, noteId) {
    const row = this.db.prepare(`
      SELECT * FROM local_notes
      WHERE id = ? AND project_id = ? AND deleted_at IS NULL
    `).get(Number(noteId), Number(projectId))
    return row ? this.notePayload(row) : null
  }

  createNote(projectId, input = {}) {
    const title = String(input.title || '').slice(0, 300)
    const content = String(input.content || '')
    const category = String(input.category || '').slice(0, 80)
    if (category) this.ensureCategory(projectId, category)
    const result = this.db.prepare(`
      INSERT INTO local_notes (project_id, title, content, category, is_pinned, is_archived, created_at, updated_at, uuid)
      VALUES (?, ?, ?, ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)
    `).run(Number(projectId), title, content, category, crypto.randomUUID())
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
    this.db.prepare(`
      UPDATE local_notes
      SET title = ?, content = ?, category = ?, is_pinned = ?, is_archived = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND project_id = ?
    `).run(title, content, category, isPinned, isArchived, Number(noteId), Number(projectId))
    return { conflict: false, note: this.getNote(projectId, noteId) }
  }

  deleteNote(projectId, noteId) {
    if (!this.getNote(projectId, noteId)) return { deleted: false }
    this.db.prepare(`
      UPDATE local_notes SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND project_id = ?
    `).run(Number(noteId), Number(projectId))
    return { deleted: true }
  }

  restoreNote(projectId, noteId) {
    const row = this.db.prepare('SELECT id FROM local_notes WHERE id = ? AND project_id = ?').get(Number(noteId), Number(projectId))
    if (!row) throw new Error('便签不存在')
    this.db.prepare('UPDATE local_notes SET deleted_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?').run(Number(noteId), Number(projectId))
    return this.getNote(projectId, noteId)
  }
}

module.exports = { LocalNotesService }
