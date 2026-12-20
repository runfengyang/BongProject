const { validId } = require('./database-service')

const KINDS = new Set(['bookmark', 'highlight', 'note'])
const COLORS = new Set(['yellow', 'green', 'blue', 'pink'])

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''

function mapMark(row) {
  let rects = []
  try {
    const parsed = JSON.parse(row.rects_json || '[]')
    if (Array.isArray(parsed)) {
      rects = parsed
        .filter(rect => rect && Number.isSafeInteger(Number(rect.page)) && Number(rect.page) > 0)
        .map(rect => ({
          page: Number(rect.page),
          x: Math.max(0, Number(rect.x) || 0),
          y: Math.max(0, Number(rect.y) || 0),
          w: Math.max(1, Number(rect.w) || 1),
          h: Math.max(1, Number(rect.h) || 1)
        }))
        .slice(0, 800)
    }
  } catch { rects = [] }
  return {
    id: row.id,
    kind: row.kind,
    path: row.path,
    page: row.page,
    offset: Number(row.offset) || 0,
    text: row.text,
    note: row.note,
    color: row.color,
    rects,
    created_at: row.created_at,
    updated_at: row.updated_at
  }
}

class PdfMarkService {
  constructor(database) {
    this.db = database.db
  }

  list(projectId, path) {
    const project = validId(Number(projectId))
    const filePath = text(path, 4096)
    if (!filePath) throw new Error('缺少文件路径')
    return this.db.prepare(`
      SELECT * FROM pdf_marks
      WHERE project_id = ? AND path = ? AND deleted_at IS NULL
      ORDER BY page, created_at, id
    `).all(project, filePath).map(mapMark)
  }

  save(projectId, input = {}) {
    const project = validId(Number(projectId))
    const filePath = text(input.path, 4096)
    if (!filePath) throw new Error('缺少文件路径')
    const kind = KINDS.has(input.kind) ? input.kind : 'bookmark'
    const page = Math.max(1, Math.floor(Number(input.page) || 1))
    const offset = Math.max(0, Number(input.offset) || 0)
    const body = text(input.text, 4000)
    const note = text(input.note, 8000)
    const color = COLORS.has(input.color) ? input.color : 'yellow'
    const rects = Array.isArray(input.rects) ? input.rects.slice(0, 800) : []
    if (kind !== 'bookmark' && !rects.length && !body) throw new Error('没有可保存的选区')
    const now = Date.now()
    const result = this.db.prepare(`
      INSERT INTO pdf_marks (project_id, path, kind, page, offset, text, note, color, rects_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(project, filePath, kind, page, offset, body, note, color, JSON.stringify(rects), now, now)
    return mapMark(this.db.prepare('SELECT * FROM pdf_marks WHERE id = ?').get(result.lastInsertRowid))
  }

  update(projectId, markId, input = {}) {
    const project = validId(Number(projectId))
    const id = validId(Number(markId))
    const row = this.db.prepare('SELECT * FROM pdf_marks WHERE id = ? AND project_id = ? AND deleted_at IS NULL').get(id, project)
    if (!row) throw new Error('未找到该批注')
    const note = input.note == null ? row.note : text(input.note, 8000)
    const color = COLORS.has(input.color) ? input.color : row.color
    const label = input.text == null ? row.text : text(input.text, 200)
    this.db.prepare('UPDATE pdf_marks SET note = ?, color = ?, text = ?, updated_at = ? WHERE id = ?').run(note, color, label, Date.now(), id)
    return mapMark(this.db.prepare('SELECT * FROM pdf_marks WHERE id = ?').get(id))
  }

  remove(projectId, markId) {
    const project = validId(Number(projectId))
    const id = validId(Number(markId))
    const now = Date.now()
    const result = this.db.prepare('UPDATE pdf_marks SET deleted_at = ?, updated_at = ? WHERE id = ? AND project_id = ? AND deleted_at IS NULL').run(now, now, id, project)
    if (!result.changes) throw new Error('未找到该批注')
    return { id }
  }
}

module.exports = { PdfMarkService }
