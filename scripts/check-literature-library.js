const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { LiteratureService } = require('../electron/services/literature-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-lit-'))
const userData = path.join(tmp, 'userData')
const libraryDir = path.join(userData, 'literature')
const sourceA = path.join(tmp, 'paper.pdf')
const sourceB = path.join(tmp, 'paper-copy.pdf')
const sourceC = path.join(tmp, 'extra.pdf')
const bytes = Buffer.from(`%PDF-1.4\n${'x'.repeat(4096)}`)
fs.writeFileSync(sourceA, bytes)
fs.writeFileSync(sourceB, bytes)
fs.writeFileSync(sourceC, Buffer.from(`%PDF-1.4\n${'y'.repeat(2048)}`))

const database = new DatabaseService(':memory:')
const project = database.saveProject({ name: '文献库 A', status: '进行中' })
const other = database.saveProject({ name: '文献库 B', status: '进行中' })
const service = new LiteratureService(database, userData)
const db = database.db

;(async () => {
  const first = await service.importPdf(project.id, sourceA)
  assert.equal(first.created, true)
  const stored = first.item.attachment_path
  assert.ok(stored.startsWith(`${libraryDir}${path.sep}`), 'import 后路径应指向文献库副本')
  assert.deepEqual(fs.readFileSync(stored), bytes)

  fs.rmSync(sourceA)
  const resolved = await service.resolveAttachment(project.id, first.item.id)
  assert.equal(resolved.path, fs.realpathSync(stored), '源文件删除后应从库内副本读取')
  assert.deepEqual(fs.readFileSync(resolved.path), bytes)

  const duplicate = await service.importPdf(project.id, sourceB)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.item.id, first.item.id)

  const cross = await service.importPdf(other.id, sourceB)
  assert.equal(cross.item.attachment_path, stored, '不同项目同一份 PDF 应共用同一副本')
  assert.equal(fs.readdirSync(libraryDir).length, 1, '同一内容只存一份文件')

  const item = await service.saveItem(project.id, { title: '带附件的文献' })
  const attached = await service.attach(project.id, item.id, sourceC)
  assert.ok(attached.attachment_path.startsWith(`${libraryDir}${path.sep}`))
  assert.deepEqual(fs.readFileSync(attached.attachment_path), fs.readFileSync(sourceC))

  const storedPath = attached.attachments[0].path
  service.detach(project.id, item.id, attached.attachments[0].id)
  const reattached = await service.attach(project.id, item.id, storedPath, 'extra.pdf')
  assert.equal(reattached.attachment_name, 'extra.pdf', '撤销移除时应保留原文件名')

  const legacySource = path.join(tmp, 'legacy.pdf')
  const legacyBytes = Buffer.from('%PDF-1.4 legacy')
  fs.writeFileSync(legacySource, legacyBytes)
  const legacy = await service.saveItem(project.id, { title: '旧路径文献' })
  const now = Date.now()
  db.prepare('INSERT INTO literature_attachments (project_id, item_id, path, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(project.id, legacy.id, legacySource, 'legacy.pdf', now, now)
  db.prepare('UPDATE literature_items SET attachment_path = ?, attachment_name = ? WHERE id = ?').run(legacySource, 'legacy.pdf', legacy.id)
  db.prepare('INSERT INTO pdf_marks (project_id, path, kind, page, offset, text, note, color, rects_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(project.id, legacySource, 'highlight', 1, 0, 'marked', '', 'yellow', '[]', now, now)

  const migration = await service.migrateLibrary()
  assert.ok(migration.migrated >= 1)
  const migrated = service.getItem(project.id, legacy.id)
  const migratedPath = migrated.attachments[0].path
  assert.ok(migratedPath.startsWith(`${libraryDir}${path.sep}`), '旧的源路径应迁移为库内副本')
  assert.deepEqual(fs.readFileSync(migratedPath), legacyBytes)
  const markPaths = db.prepare('SELECT path FROM pdf_marks WHERE project_id = ?').all(project.id).map(row => row.path)
  assert.deepEqual(markPaths, [migratedPath], '批注应跟随迁移后的路径')
  fs.rmSync(legacySource)
  assert.equal((await service.resolveAttachment(project.id, legacy.id)).path, fs.realpathSync(migratedPath))

  const collectionA = service.createCollection(project.id, '分类 A')
  const collectionB = service.createCollection(project.id, '分类 B')
  let moved = service.setCollections(project.id, [item.id, first.item.id], [collectionA.id], 'add')
  assert.equal(moved.length, 2)
  assert.ok(moved.every(entry => entry.collection_ids.includes(collectionA.id)))
  moved = service.setCollections(project.id, [item.id], [collectionA.id, collectionB.id], 'add')
  assert.deepEqual(moved[0].collection_ids.sort((a, b) => a - b), [collectionA.id, collectionB.id].sort((a, b) => a - b))
  moved = service.setCollections(project.id, [item.id], [collectionA.id], 'remove')
  assert.deepEqual(moved[0].collection_ids, [collectionB.id])
  moved = service.setCollections(project.id, [item.id], [], 'clear')
  assert.deepEqual(moved[0].collection_ids, [])
  assert.throws(() => service.setCollections(project.id, [999999], [collectionA.id], 'add'), /未找到/)
  assert.throws(() => service.setCollections(other.id, [item.id], [collectionA.id], 'add'), /分类不存在|未找到/)
  console.log('literature library check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
