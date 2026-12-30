const fs = require('node:fs/promises')
const fsSync = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')
const { validId } = require('./database-service')
const { readPdfMetadata, titleFromFilename } = require('./pdf-metadata')

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''

const cleanBib = value => String(value || '')
  .replace(/[{}]/g, '')
  .replace(/\\&/g, '&')
  .replace(/\\%/g, '%')
  .replace(/\\_/g, '_')
  .replace(/---/g, '—')
  .replace(/--/g, '–')
  .replace(/~+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

const withCollections = item => ({
  ...item,
  collection_ids: item.collection_ids ? item.collection_ids.split(',').map(Number) : []
})

function withAttachments(item, attachments) {
  const list = (attachments || []).filter(row => row && row.path)
  const legacyPath = item.attachment_path || ''
  if (legacyPath && !list.some(row => row.path === legacyPath)) {
    list.unshift({ id: null, path: legacyPath, name: item.attachment_name || path.basename(legacyPath), created_at: item.created_at, updated_at: item.updated_at })
  }
  const first = list[0]
  return {
    ...item,
    attachment_path: item.attachment_path || first?.path || '',
    attachment_name: item.attachment_name || first?.name || '',
    attachments: list
  }
}

function bibEscape(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/[{}]/g, '\\$1').replace(/\r?\n/g, ' ').trim()
}

function bibKey(item) {
  const author = String(item.authors || '').split(/[;；]/)[0].trim()
  const surname = author.split(/\s+/).pop() || ''
  const year = item.year ? String(item.year) : ''
  const titleWord = (String(item.title || '').match(/[A-Za-z][A-Za-z0-9]+/) || [''])[0]
  const key = `${surname}${year}${titleWord}`.replace(/[^A-Za-z0-9:_-]/g, '')
  return key || `item-${item.id}`
}

function bibEntry(item, key) {
  const fields = []
  if (item.title) fields.push(`  title = {${bibEscape(item.title)}}`)
  if (item.authors) fields.push(`  author = {${bibEscape(item.authors.replace(/\s*[;；]\s*/g, ' and '))}}`)
  if (item.year) fields.push(`  year = {${item.year}}`)
  if (item.journal) fields.push(`  journal = {${bibEscape(item.journal)}}`)
  if (item.doi) fields.push(`  doi = {${bibEscape(item.doi)}}`)
  if (item.url) fields.push(`  url = {${bibEscape(item.url)}}`)
  if (item.abstract) fields.push(`  abstract = {${bibEscape(item.abstract)}}`)
  if (item.tags) fields.push(`  keywords = {${bibEscape(item.tags)}}`)
  if (item.notes) fields.push(`  note = {${bibEscape(item.notes)}}`)
  return `@article{${key},\n${fields.join(',\n')}\n}`
}

const bibYear = fields => {
  const value = String(fields.year || fields.date || '')
  const match = value.match(/\d{4}/)
  const year = match ? Number(match[0]) : null
  return Number.isInteger(year) && year >= 1000 && year <= 3000 ? year : null
}

function findMatch(text, start, open) {
  const close = open === '{' ? '}' : ')'
  let depth = 0
  let quoted = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') { index += 1; continue }
    if (char === '"') quoted = !quoted
    if (quoted) continue
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function parseBibEntry(type, body) {
  const comma = body.indexOf(',')
  const key = (comma === -1 ? '' : body.slice(0, comma)).trim()
  const rest = comma === -1 ? '' : body.slice(comma + 1)
  const fields = {}
  let index = 0
  while (index < rest.length) {
    while (index < rest.length && /[\s,]/.test(rest[index])) index += 1
    if (index >= rest.length) break
    const match = /^([A-Za-z][\w-]*)\s*=/.exec(rest.slice(index))
    if (!match) { index += 1; continue }
    const name = match[1].toLowerCase()
    index += match[0].length
    while (index < rest.length && /\s/.test(rest[index])) index += 1
    let value = ''
    if (rest[index] === '{') {
      const end = findMatch(rest, index, '{')
      if (end === -1) break
      value = rest.slice(index + 1, end)
      index = end + 1
    } else if (rest[index] === '"') {
      let end = index + 1
      while (end < rest.length && rest[end] !== '"') {
        if (rest[end] === '\\') end += 1
        end += 1
      }
      value = rest.slice(index + 1, end)
      index = end + 1
    } else {
      let end = index
      while (end < rest.length && rest[end] !== ',') end += 1
      value = rest.slice(index, end)
      index = end
    }
    fields[name] = value
    const next = rest.indexOf(',', index)
    if (next === -1) break
    index = next + 1
  }
  return { type, key, fields }
}

function parseBib(content) {
  const entries = []
  const types = new Set(['article', 'book', 'inproceedings', 'conference', 'incollection', 'phdthesis', 'mastersthesis', 'techreport', 'misc', 'unpublished'])
  let index = 0
  while (index < content.length) {
    const at = content.indexOf('@', index)
    if (at === -1) break
    const match = /^@([A-Za-z]+)\s*([{(])/.exec(content.slice(at))
    if (!match) { index = at + 1; continue }
    const type = match[1].toLowerCase()
    const openIndex = at + match[0].length - 1
    const closeIndex = findMatch(content, openIndex, match[2])
    if (closeIndex === -1) break
    if (types.has(type)) entries.push(parseBibEntry(type, content.slice(openIndex + 1, closeIndex)))
    index = closeIndex + 1
  }
  return entries
}


const PROJECT_TABLES = Object.freeze({
  collections: 'literature_collections',
  items: 'literature_items',
  itemCollections: 'literature_item_collections',
  attachments: 'literature_attachments'
})
const HUB_TABLES = Object.freeze({
  collections: 'hub_literature_collections',
  items: 'hub_literature_items',
  itemCollections: 'hub_literature_item_collections',
  attachments: 'hub_literature_attachments'
})

class LiteratureService {
  constructor(database, userData = '') {
    this.database = database
    this.db = database.db
    this.libraryDir = userData ? path.join(path.resolve(String(userData)), 'literature') : ''
  }

  isLibraryPath(filePath) {
    if (!this.libraryDir) return false
    return path.dirname(path.resolve(String(filePath || ''))) === path.resolve(this.libraryDir)
  }

  digestFile(filePath) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256')
      const stream = fsSync.createReadStream(filePath)
      stream.on('error', reject)
      stream.on('data', chunk => hash.update(chunk))
      stream.on('end', () => resolve(hash.digest('hex')))
    })
  }

  async storeCopy(filePath) {
    const realPath = await fs.realpath(filePath)
    const stat = await fs.lstat(realPath)
    if (!stat.isFile()) throw new Error('附件不是文件')
    if (this.isLibraryPath(realPath)) return { path: realPath, name: path.basename(realPath), size: stat.size }
    if (!this.libraryDir) throw new Error('文献库存储目录不可用')
    const digest = await this.digestFile(realPath)
    const rawExt = path.extname(realPath).toLowerCase()
    const ext = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : ''
    await fs.mkdir(this.libraryDir, { recursive: true })
    const target = path.join(this.libraryDir, `${digest}${ext}`)
    const found = await fs.lstat(target).catch(() => null)
    if (!found?.isFile()) {
      const tmp = `${target}.${process.pid}-${Date.now()}.tmp`
      await fs.copyFile(realPath, tmp)
      await fs.rename(tmp, target).catch(async error => {
        await fs.rm(tmp, { force: true }).catch(() => {})
        const retry = await fs.lstat(target).catch(() => null)
        if (!retry?.isFile()) throw error
      })
    }
    return { path: target, name: path.basename(realPath), size: stat.size }
  }

  // ponytail: 单进程顺序迁移即可；文献附件约百份量级，量大再改成并发队列。
  async migrateLibrary() {
    if (!this.libraryDir) return { migrated: 0 }
    let migrated = 0
    for (const T of [PROJECT_TABLES, HUB_TABLES]) {
      const rows = this.db.prepare(`SELECT id, project_id, item_id, path, name FROM ${T.attachments} WHERE deleted_at IS NULL`).all()
      for (const row of rows) {
        if (!row.path || this.isLibraryPath(row.path)) continue
        let stored
        try { stored = await this.storeCopy(row.path) } catch { continue }
        const name = row.name || stored.name
        const now = Date.now()
        this.db.transaction(() => {
          this.db.prepare(`UPDATE ${T.attachments} SET path = ?, name = ?, updated_at = ? WHERE id = ?`).run(stored.path, name, now, row.id)
          this.db.prepare(`UPDATE ${T.items} SET attachment_path = ?, attachment_name = ?, updated_at = ? WHERE id = ? AND attachment_path = ?`).run(stored.path, name, now, row.item_id, row.path)
          if (Number(row.project_id) > 0) this.db.prepare('UPDATE pdf_marks SET path = ? WHERE project_id = ? AND path = ?').run(stored.path, row.project_id, row.path)
        })()
        migrated += 1
      }
    }
    return { migrated }
  }

  scope(projectId) {
    if (Number(projectId) === 0) return { pid: 0, T: HUB_TABLES }
    const project = this.database.getProject(projectId)
    return { pid: Number(project.id), T: PROJECT_TABLES }
  }

  listCollections(projectId) {
    const { pid, T } = this.scope(projectId)
    return this.db.prepare(`SELECT c.*, (SELECT count(DISTINCT ic.item_id) FROM ${T.itemCollections} ic
        JOIN ${T.items} i ON i.id = ic.item_id AND i.deleted_at IS NULL AND i.project_id = c.project_id
        WHERE ic.collection_id = c.id) AS item_count
      FROM ${T.collections} c WHERE c.project_id = ? AND c.deleted_at IS NULL ORDER BY c.name COLLATE NOCASE`).all(pid)
  }

  createCollection(projectId, name) {
    const { pid, T } = this.scope(projectId)
    const value = text(name, 80)
    if (!value) throw new Error('分类名称不能为空')
    const existing = this.db.prepare(`SELECT * FROM ${T.collections} WHERE project_id = ? AND name = ? COLLATE NOCASE`).get(pid, value)
    if (existing) {
      if (!existing.deleted_at) throw new Error('已存在同名分类')
      this.db.prepare(`UPDATE ${T.collections} SET deleted_at = NULL, name = ? WHERE id = ?`).run(value, existing.id)
      return this.db.prepare(`SELECT * FROM ${T.collections} WHERE id = ?`).get(existing.id)
    }
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO ${T.collections} (project_id, name, created_at) VALUES (?, ?, ?)`).run(pid, value, Date.now())
    return this.db.prepare(`SELECT * FROM ${T.collections} WHERE id = ?`).get(lastInsertRowid)
  }

  collection(projectId, collectionId) {
    const { pid, T } = this.scope(projectId)
    const found = this.db.prepare(`SELECT id, name FROM ${T.collections} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).get(validId(collectionId), pid)
    if (!found) throw new Error('分类不存在或不属于该项目')
    return found
  }

  linkCollection(itemId, collectionId, T = PROJECT_TABLES) {
    if (collectionId == null) return
    this.db.prepare(`INSERT OR IGNORE INTO ${T.itemCollections} (item_id, collection_id) VALUES (?, ?)`).run(itemId, collectionId)
  }

  deleteCollection(projectId, collectionId) {
    const { pid, T } = this.scope(projectId)
    const { changes } = this.db.prepare(`UPDATE ${T.collections} SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).run(validId(collectionId), pid)
    if (!changes) throw new Error('未找到该分类')
  }

  restoreCollection(projectId, collectionId) {
    const { pid, T } = this.scope(projectId)
    const { changes } = this.db.prepare(`UPDATE ${T.collections} SET deleted_at = NULL WHERE id = ? AND project_id = ?`).run(validId(collectionId), pid)
    if (!changes) throw new Error('未找到该分类')
  }

  listItems(projectId) {
    const { pid, T } = this.scope(projectId)
    const rows = this.db.prepare(`SELECT i.*, (
        SELECT group_concat(ic.collection_id)
        FROM ${T.itemCollections} ic
        JOIN ${T.collections} c ON c.id = ic.collection_id AND c.project_id = i.project_id AND c.deleted_at IS NULL
        WHERE ic.item_id = i.id
      ) AS collection_ids
      FROM ${T.items} i
      WHERE i.project_id = ? AND i.deleted_at IS NULL
      ORDER BY i.title COLLATE NOCASE, i.id`).all(pid)
    const attachmentRows = this.db.prepare(`SELECT id, item_id, path, name, created_at, updated_at
      FROM ${T.attachments} WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at, id`).all(pid)
    const grouped = new Map()
    for (const row of attachmentRows) {
      if (!grouped.has(row.item_id)) grouped.set(row.item_id, [])
      grouped.get(row.item_id).push(row)
    }
    return rows.map(item => withAttachments(withCollections(item), grouped.get(item.id) || []))
  }

  getItem(projectId, itemId) {
    const { pid, T } = this.scope(projectId)
    const item = this.db.prepare(`SELECT i.*, (
        SELECT group_concat(ic.collection_id)
        FROM ${T.itemCollections} ic
        JOIN ${T.collections} c ON c.id = ic.collection_id AND c.project_id = i.project_id AND c.deleted_at IS NULL
        WHERE ic.item_id = i.id
      ) AS collection_ids
      FROM ${T.items} i
      WHERE i.id = ? AND i.project_id = ? AND i.deleted_at IS NULL`).get(validId(itemId), pid)
    if (!item) throw new Error('未找到该文献')
    const attachments = this.db.prepare(`SELECT id, item_id, path, name, created_at, updated_at
      FROM ${T.attachments} WHERE project_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at, id`).all(pid, item.id)
    return withAttachments(withCollections(item), attachments)
  }

  saveItem(projectId, input) {
    const { pid, T } = this.scope(projectId)
    const title = text(input?.title, 300)
    if (!title) throw new Error('文献标题不能为空')
    const authors = text(input?.authors, 500)
    const journal = text(input?.journal, 200)
    const doi = text(input?.doi, 200)
    const url = text(input?.url, 1000)
    const abstract = text(input?.abstract, 20000)
    const tags = text(input?.tags, 1000)
    const notes = text(input?.notes, 20000)
    const year = input?.year === '' || input?.year == null ? null : Number(input.year)
    if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 3000)) throw new Error('年份格式不正确')
    const collectionIds = [...new Set(Array.isArray(input?.collection_ids) ? input.collection_ids.map(Number).filter(Number.isSafeInteger) : [])]
    if (collectionIds.length) {
      const found = this.db.prepare(`SELECT id FROM ${T.collections} WHERE project_id = ? AND deleted_at IS NULL AND id IN (${collectionIds.map(() => '?').join(',')})`).all(pid, ...collectionIds)
      if (found.length !== collectionIds.length) throw new Error('分类不存在或不属于该项目')
    }
    const now = Date.now()
    return this.db.transaction(() => {
      let itemId = input?.id != null ? validId(input.id) : null
      if (itemId) {
        const existing = this.db.prepare(`SELECT id FROM ${T.items} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).get(itemId, pid)
        if (!existing) throw new Error('未找到该文献')
        this.db.prepare(`UPDATE ${T.items} SET title = ?, authors = ?, year = ?, journal = ?, doi = ?, url = ?, abstract = ?, tags = ?, notes = ?, updated_at = ? WHERE id = ?`)
          .run(title, authors, year, journal, doi, url, abstract, tags, notes, now, itemId)
      } else {
        itemId = Number(this.db.prepare(`INSERT INTO ${T.items} (project_id, title, authors, year, journal, doi, url, abstract, tags, notes, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pid, title, authors, year, journal, doi, url, abstract, tags, notes, now, now).lastInsertRowid)
      }
      this.db.prepare(`DELETE FROM ${T.itemCollections}
        WHERE item_id = ? AND collection_id IN (
          SELECT id FROM ${T.collections} WHERE project_id = ? AND deleted_at IS NULL
        )`).run(itemId, pid)
      const link = this.db.prepare(`INSERT OR IGNORE INTO ${T.itemCollections} (item_id, collection_id) VALUES (?, ?)`)
      for (const collectionId of collectionIds) link.run(itemId, collectionId)
      return this.getItem(pid, itemId)
    })()
  }

  setCollections(projectId, itemIds, collectionIds = [], mode = 'add') {
    const { pid, T } = this.scope(projectId)
    const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [itemIds]).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
    if (!ids.length) throw new Error('请先选择文献')
    const action = ['add', 'remove', 'clear'].includes(mode) ? mode : 'add'
    const targetIds = action === 'clear'
      ? []
      : [...new Set((Array.isArray(collectionIds) ? collectionIds : [collectionIds]).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
    if (action !== 'clear' && targetIds.length) {
      const found = this.db.prepare(`SELECT id FROM ${T.collections} WHERE project_id = ? AND deleted_at IS NULL AND id IN (${targetIds.map(() => '?').join(',')})`).all(pid, ...targetIds)
      if (found.length !== targetIds.length) throw new Error('分类不存在或不属于该项目')
    }
    const now = Date.now()
    return this.db.transaction(() => {
      const exists = this.db.prepare(`SELECT id FROM ${T.items} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`)
      for (const itemId of ids) {
        if (!exists.get(itemId, pid)) throw new Error('未找到该文献')
      }
      const clear = this.db.prepare(`DELETE FROM ${T.itemCollections}
        WHERE item_id = ? AND collection_id IN (
          SELECT id FROM ${T.collections} WHERE project_id = ? AND deleted_at IS NULL
        )`)
      const unlink = this.db.prepare(`DELETE FROM ${T.itemCollections} WHERE item_id = ? AND collection_id = ?`)
      const link = this.db.prepare(`INSERT OR IGNORE INTO ${T.itemCollections} (item_id, collection_id) VALUES (?, ?)`)
      const touch = this.db.prepare(`UPDATE ${T.items} SET updated_at = ? WHERE id = ? AND project_id = ?`)
      for (const itemId of ids) {
        if (action === 'clear') clear.run(itemId, pid)
        else if (action === 'remove') for (const collectionId of targetIds) unlink.run(itemId, collectionId)
        else if (targetIds.length) for (const collectionId of targetIds) link.run(itemId, collectionId)
        touch.run(now, itemId, pid)
      }
      return ids.map(itemId => this.getItem(pid, itemId))
    })()
  }

  saveFromBrowser(projectId, input = {}) {
    const { pid, T } = this.scope(projectId)
    const title = text(input?.title, 300) || text(input?.url, 300)
    if (!title) throw new Error('未能识别网页标题')
    const doi = text(input?.doi, 200).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
    const url = text(input?.url, 1000)
    const findByDoi = doi
      ? this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND doi <> '' AND lower(doi) = lower(?) LIMIT 1`)
      : null
    const findByUrl = url
      ? this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND url <> '' AND lower(url) = lower(?) LIMIT 1`)
      : null
    const findByTitle = this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND lower(title) = lower(?) LIMIT 1`)
    const existing = findByDoi?.get(pid, doi) || findByUrl?.get(pid, url) || findByTitle.get(pid, title.toLocaleLowerCase())
    const collectionIds = [...new Set(Array.isArray(input?.collection_ids) ? input.collection_ids.map(Number).filter(Number.isSafeInteger) : [])]
    if (existing) {
      for (const collectionId of collectionIds) {
        this.collection(pid, collectionId)
        this.linkCollection(existing.id, collectionId, T)
      }
      return { item: this.getItem(pid, existing.id), duplicate: true }
    }
    const year = input?.year === '' || input?.year == null ? null : Number(input.year)
    const item = this.saveItem(pid, {
      title,
      authors: text(input?.authors, 500),
      year: Number.isInteger(year) && year >= 1000 && year <= 3000 ? year : null,
      journal: text(input?.journal, 200),
      doi,
      url,
      abstract: text(input?.abstract, 20000),
      tags: text(input?.tags, 1000),
      notes: '',
      collection_ids: collectionIds
    })
    return { item, duplicate: false }
  }

  deleteItem(projectId, itemId) {
    const { pid, T } = this.scope(projectId)
    const { changes } = this.db.prepare(`UPDATE ${T.items} SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).run(validId(itemId), pid)
    if (!changes) throw new Error('未找到该文献')
  }

  restoreItem(projectId, itemId) {
    const { pid, T } = this.scope(projectId)
    const { changes } = this.db.prepare(`UPDATE ${T.items} SET deleted_at = NULL WHERE id = ? AND project_id = ?`).run(validId(itemId), pid)
    if (!changes) throw new Error('未找到该文献')
    return this.getItem(pid, itemId)
  }

  async importBib(projectId, filePath, collectionId = null) {
    const { pid, T } = this.scope(projectId)
    const target = collectionId == null ? null : this.collection(pid, collectionId)
    const content = await fs.readFile(filePath, 'utf8')
    const entries = parseBib(content)
    const findByDoi = this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND doi <> '' AND lower(doi) = lower(?) LIMIT 1`)
    const findByTitle = this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND lower(title) = lower(?) LIMIT 1`)
    const insert = this.db.prepare(`INSERT INTO ${T.items}
      (project_id, title, authors, year, journal, doi, url, abstract, tags, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`)
    const link = this.db.prepare(`INSERT OR IGNORE INTO ${T.itemCollections} (item_id, collection_id) VALUES (?, ?)`)
    const now = Date.now()
    const ids = []
    let imported = 0
    let skipped = 0
    const seenDoi = new Set()
    const seenTitle = new Set()
    const run = this.db.transaction(() => {
      for (const entry of entries) {
        const fields = entry.fields || {}
        const title = text(cleanBib(fields.title), 300)
        if (!title) { skipped += 1; continue }
        const rawDoi = text(cleanBib(fields.doi), 200).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
        const doi = rawDoi
        const titleKey = title.toLocaleLowerCase()
        const doiKey = doi.toLocaleLowerCase()
        if ((doiKey && seenDoi.has(doiKey)) || seenTitle.has(titleKey)) { skipped += 1; continue }
        if (doiKey && findByDoi.get(pid, doiKey)) { skipped += 1; continue }
        if (findByTitle.get(pid, titleKey)) { skipped += 1; continue }
        const authors = text(cleanBib(fields.author).replace(/\s+and\s+/gi, '; '), 500)
        const journal = text(cleanBib(fields.journal || fields.booktitle || fields.publisher || fields.school || fields.institution || fields.howpublished), 200)
        const url = text(cleanBib(fields.url), 1000)
        const abstract = text(cleanBib(fields.abstract), 20000)
        const tags = text([...new Set(String(fields.keywords || '').split(/[,;]/).map(item => cleanBib(item)).filter(item => item && !/^metadata:/i.test(item)))].join(', '), 1000)
        const { lastInsertRowid } = insert.run(pid, title, authors, bibYear(fields), journal, doi, url, abstract, tags, now, now)
        const itemId = Number(lastInsertRowid)
        ids.push(itemId)
        if (target) link.run(itemId, target.id)
        if (doiKey) seenDoi.add(doiKey)
        seenTitle.add(titleKey)
        imported += 1
      }
    })
    run()
    return { total: entries.length, imported, skipped, file: path.basename(filePath), ids }
  }

  importBibPath(projectId, filePath, collectionId = null) {
    return this.importBib(projectId, filePath, collectionId)
  }

  async importPdf(projectId, filePath, collectionId = null) {
    const { pid, T } = this.scope(projectId)
    const target = collectionId == null ? null : this.collection(pid, collectionId)
    const realPath = await fs.realpath(filePath)
    const stat = await fs.lstat(realPath)
    if (!stat.isFile()) throw new Error('请拖入 PDF 文件')
    if (path.extname(realPath).toLowerCase() !== '.pdf') throw new Error('只支持 PDF 文件')
    const stored = await this.storeCopy(realPath)
    const existingByStored = this.db.prepare(`SELECT i.id FROM ${T.items} i
      WHERE i.project_id = ? AND i.deleted_at IS NULL AND (
        i.attachment_path = ? OR EXISTS (
          SELECT 1 FROM ${T.attachments} a
          WHERE a.item_id = i.id AND a.project_id = i.project_id AND a.path = ? AND a.deleted_at IS NULL
        )
      ) LIMIT 1`).get(pid, stored.path, stored.path)
    const existingBySource = this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND attachment_path = ? AND deleted_at IS NULL`).get(pid, realPath)
    if (existingByStored || existingBySource) {
      const itemId = (existingByStored || existingBySource).id
      if (!existingByStored) await this.attach(pid, itemId, realPath)
      if (target) this.linkCollection(itemId, target.id, T)
      return { item: this.getItem(pid, itemId), duplicate: true }
    }
    const name = stored.name
    const title = text(name.replace(/\.pdf$/i, ''), 300)
    const matching = this.db.prepare(`SELECT id FROM ${T.items} WHERE project_id = ? AND deleted_at IS NULL AND attachment_path = '' AND lower(title) = lower(?) LIMIT 1`).get(pid, title)
    if (matching) {
      const item = await this.attach(pid, matching.id, realPath)
      if (target) this.linkCollection(matching.id, target.id, T)
      return { item, attached: true }
    }
    const now = Date.now()
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO ${T.items}
      (project_id, title, authors, year, journal, doi, url, abstract, tags, notes, attachment_path, attachment_name, created_at, updated_at)
      VALUES (?, ?, '', NULL, '', '', '', '', '', '', ?, ?, ?, ?)`).run(pid, title, stored.path, name, now, now)
    const itemId = Number(lastInsertRowid)
    this.db.prepare(`INSERT OR IGNORE INTO ${T.attachments} (project_id, item_id, path, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(pid, itemId, stored.path, name, now, now)
    if (target) this.linkCollection(itemId, target.id, T)
    return { item: this.getItem(pid, itemId), created: true }
  }

  async pdfFileMeta(filePath, name = '') {
    const realPath = await fs.realpath(filePath)
    const stat = await fs.lstat(realPath)
    if (!stat.isFile()) throw new Error('PDF 不是文件')
    if (path.extname(realPath).toLowerCase() !== '.pdf') throw new Error('只支持 PDF 文件')
    const fileName = text(name, 300) || path.basename(realPath)
    const fields = await readPdfMetadata(realPath)
    return {
      path: realPath,
      name: fileName,
      meta: {
        title: fields?.title || titleFromFilename(fileName) || path.basename(realPath, path.extname(realPath)),
        authors: fields?.authors || '',
        year: fields?.year || null,
        journal: fields?.journal || '',
        doi: fields?.doi || '',
        url: '',
        abstract: fields?.abstract || '',
        tags: fields?.tags || '',
        kind: fields?.kind || 'pdf',
        isbn: fields?.isbn || ''
      }
    }
  }

  async savePdfFile(projectId, filePath, options = {}) {
    const { pid } = this.scope(projectId)
    const file = await this.pdfFileMeta(filePath, options.name)
    const rawCollections = Array.isArray(options.collection_ids) ? options.collection_ids : (options.collectionId ? [options.collectionId] : [])
    const collectionIds = [...new Set(rawCollections.map(Number).filter(Number.isSafeInteger))]
    const saved = this.saveFromBrowser(pid, { ...file.meta, collection_ids: collectionIds })
    let item = saved.item
    let attached = false
    if (options.attachPdf !== false && !item.attachment_path) {
      item = await this.attachPath(pid, item.id, file.path, file.name)
      attached = true
    }
    return { item, duplicate: saved.duplicate, attached }
  }

  attachPath(projectId, itemId, filePath, name = '') {
    return this.attach(projectId, itemId, filePath, name)
  }

  async attach(projectId, itemId, filePath, preferredName = '') {
    const { pid, T } = this.scope(projectId)
    this.getItem(pid, itemId)
    const realPath = await fs.realpath(filePath)
    const stored = await this.storeCopy(realPath)
    const now = Date.now()
    let name = text(preferredName, 300) || stored.name
    if (!text(preferredName, 300) && this.isLibraryPath(realPath)) {
      const known = this.db.prepare(`SELECT name FROM ${T.attachments} WHERE path = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`).get(realPath)
        || this.db.prepare(`SELECT attachment_name AS name FROM ${T.items} WHERE attachment_path = ? AND attachment_name <> '' ORDER BY updated_at DESC LIMIT 1`).get(realPath)
      if (known?.name) name = known.name
    }
    const existing = this.db.prepare(`SELECT id FROM ${T.attachments} WHERE project_id = ? AND item_id = ? AND path = ? AND deleted_at IS NULL`).get(pid, itemId, stored.path)
    if (existing) {
      this.db.prepare(`UPDATE ${T.attachments} SET name = ?, updated_at = ? WHERE id = ?`).run(name, now, existing.id)
    } else {
      const legacy = realPath === stored.path ? null : this.db.prepare(`SELECT id FROM ${T.attachments} WHERE project_id = ? AND item_id = ? AND path = ? AND deleted_at IS NULL`).get(pid, itemId, realPath)
      if (legacy) {
        this.db.prepare(`UPDATE ${T.attachments} SET path = ?, name = ?, updated_at = ? WHERE id = ?`).run(stored.path, name, now, legacy.id)
      } else {
        this.db.prepare(`INSERT INTO ${T.attachments} (project_id, item_id, path, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(pid, itemId, stored.path, name, now, now)
      }
    }
    if (pid > 0 && realPath !== stored.path) {
      this.db.prepare('UPDATE pdf_marks SET path = ? WHERE project_id = ? AND path = ?').run(stored.path, pid, realPath)
    }
    const current = this.db.prepare(`SELECT attachment_path FROM ${T.items} WHERE id = ? AND project_id = ?`).get(itemId, pid)
    if (!current?.attachment_path || current.attachment_path === realPath) {
      this.db.prepare(`UPDATE ${T.items} SET attachment_path = ?, attachment_name = ?, updated_at = ? WHERE id = ? AND project_id = ?`).run(stored.path, name, now, itemId, pid)
    }
    return this.getItem(pid, itemId)
  }

  renameAttachment(projectId, itemId, attachmentId, name) {
    const { pid, T } = this.scope(projectId)
    this.getItem(pid, itemId)
    const value = text(name, 300)
    if (!value) throw new Error('附件名称不能为空')
    const keepExtension = (next, current) => {
      const ext = path.extname(String(current || ''))
      return ext && !path.extname(next) ? `${next}${ext}` : next
    }
    const now = Date.now()
    const attachmentRowId = Number(attachmentId)
    if (Number.isSafeInteger(attachmentRowId) && attachmentRowId > 0) {
      const row = this.db.prepare(`SELECT id, path, name FROM ${T.attachments} WHERE id = ? AND item_id = ? AND project_id = ? AND deleted_at IS NULL`).get(validId(attachmentRowId), itemId, pid)
      if (!row) throw new Error('未找到该附件')
      const nextName = keepExtension(value, row.name)
      this.db.prepare(`UPDATE ${T.attachments} SET name = ?, updated_at = ? WHERE id = ?`).run(nextName, now, row.id)
      this.db.prepare(`UPDATE ${T.items} SET attachment_name = ?, updated_at = ? WHERE id = ? AND project_id = ? AND attachment_path = ?`).run(nextName, now, itemId, pid, row.path)
    } else {
      const item = this.db.prepare(`SELECT attachment_path, attachment_name FROM ${T.items} WHERE id = ? AND project_id = ? AND deleted_at IS NULL`).get(validId(itemId), pid)
      if (!item?.attachment_path) throw new Error('该文献还没有附件')
      const nextName = keepExtension(value, item.attachment_name)
      this.db.prepare(`UPDATE ${T.items} SET attachment_name = ?, updated_at = ? WHERE id = ? AND project_id = ?`).run(nextName, now, itemId, pid)
      this.db.prepare(`UPDATE ${T.attachments} SET name = ?, updated_at = ? WHERE project_id = ? AND item_id = ? AND path = ? AND deleted_at IS NULL`).run(nextName, now, pid, itemId, item.attachment_path)
    }
    return this.getItem(pid, itemId)
  }

  detach(projectId, itemId, attachmentId = null) {
    const { pid, T } = this.scope(projectId)
    this.getItem(pid, itemId)
    const attachmentRowId = Number(attachmentId)
    if (Number.isSafeInteger(attachmentRowId) && attachmentRowId > 0) {
      this.db.prepare(`DELETE FROM ${T.attachments} WHERE id = ? AND item_id = ? AND project_id = ?`).run(validId(attachmentRowId), itemId, pid)
    } else {
      this.db.prepare(`DELETE FROM ${T.attachments} WHERE item_id = ? AND project_id = ?`).run(itemId, pid)
    }
    const next = this.db.prepare(`SELECT path, name FROM ${T.attachments} WHERE item_id = ? AND project_id = ? AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`).get(itemId, pid)
    this.db.prepare(`UPDATE ${T.items} SET attachment_path = ?, attachment_name = ?, updated_at = ? WHERE id = ? AND project_id = ?`)
      .run(next?.path || '', next?.name || '', Date.now(), itemId, pid)
    return this.getItem(pid, itemId)
  }

  async resolveAttachment(projectId, itemId, attachmentId = null) {
    const { pid, T } = this.scope(projectId)
    this.getItem(pid, itemId)
    let file
    const attachmentRowId = Number(attachmentId)
    if (Number.isSafeInteger(attachmentRowId) && attachmentRowId > 0) {
      file = this.db.prepare(`SELECT path, name FROM ${T.attachments} WHERE id = ? AND item_id = ? AND project_id = ? AND deleted_at IS NULL`).get(validId(attachmentRowId), itemId, pid)
      if (!file) throw new Error('未找到该附件')
    } else {
      const item = this.db.prepare(`SELECT attachment_path, attachment_name FROM ${T.items} WHERE id = ? AND project_id = ?`).get(itemId, pid)
      if (item?.attachment_path) file = { path: item.attachment_path, name: item.attachment_name }
      else file = this.db.prepare(`SELECT path, name FROM ${T.attachments} WHERE item_id = ? AND project_id = ? AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`).get(itemId, pid)
      if (!file) throw new Error('该文献还没有附件')
    }
    const realPath = await fs.realpath(file.path)
    const stat = await fs.lstat(realPath)
    if (!stat.isFile()) throw new Error('附件不是文件')
    return { path: realPath, name: file.name || path.basename(realPath) }
  }

  exportBibText(items) {
    const used = new Set()
    const entries = items.map(item => {
      const base = bibKey(item)
      let key = base
      let index = 1
      while (used.has(key)) { index += 1; key = `${base}-${index}` }
      used.add(key)
      return bibEntry(item, key)
    })
    return `${entries.join('\n\n')}\n`
  }
}

module.exports = { LiteratureService }
