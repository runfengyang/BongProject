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
function samplePdf(title, author) {
  const stream = 'BT /F1 24 Tf 72 720 Td (Sample) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${title}) /Author (${author}) >>`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}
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

  const workbenchPdf = path.join(tmp, 'workbench-save.pdf')
  fs.writeFileSync(workbenchPdf, samplePdf('Saved From Workbench', 'Ada Lovelace'))
  const pdfMeta = await service.pdfFileMeta(workbenchPdf, 'workbench-save.pdf')
  assert.equal(pdfMeta.meta.title, 'Saved From Workbench')
  assert.equal(pdfMeta.meta.authors, 'Ada Lovelace')
  const savedPdf = await service.savePdfFile(project.id, workbenchPdf, { collectionId: collectionA.id })
  assert.equal(savedPdf.duplicate, false)
  assert.equal(savedPdf.attached, true)
  assert.equal(savedPdf.item.title, 'Saved From Workbench')
  assert.equal(savedPdf.item.attachments.length, 1)
  assert.equal(savedPdf.item.attachments[0].name, 'workbench-save.pdf')
  assert.ok(savedPdf.item.attachments[0].path.startsWith(`${libraryDir}${path.sep}`), '保存到文献库时应同时复制 PDF 到库内')
  assert.deepEqual(savedPdf.item.collection_ids, [collectionA.id])
  const savedAgain = await service.savePdfFile(project.id, workbenchPdf)
  assert.equal(savedAgain.duplicate, true)
  assert.equal(savedAgain.item.id, savedPdf.item.id)
  assert.equal(savedAgain.attached, false)

  const attachmentId = savedPdf.item.attachments[0].id
  const renamedAttachment = service.renameAttachment(project.id, savedPdf.item.id, attachmentId, 'Renamed Paper')
  assert.equal(renamedAttachment.attachments[0].name, 'Renamed Paper.pdf', '未填写扩展名时应沿用原扩展名')
  assert.equal(renamedAttachment.attachment_name, 'Renamed Paper.pdf')
  const renamedWithExt = service.renameAttachment(project.id, savedPdf.item.id, attachmentId, 'Another.pdf')
  assert.equal(renamedWithExt.attachments[0].name, 'Another.pdf')
  assert.equal(service.getItem(project.id, savedPdf.item.id).attachments[0].name, 'Another.pdf')
  assert.throws(() => service.renameAttachment(project.id, savedPdf.item.id, attachmentId, '   '), /不能为空/)
  assert.throws(() => service.renameAttachment(project.id, savedPdf.item.id, 999999, 'x.pdf'), /未找到该附件/)
  const legacyRenamed = service.renameAttachment(project.id, legacy.id, 0, 'legacy renamed')
  assert.equal(legacyRenamed.attachments[0].name, 'legacy renamed.pdf')
  assert.equal(legacyRenamed.attachment_name, 'legacy renamed.pdf')
  // ---------- hub 关注文献库（projectId = 0）隔离与完整 CRUD ----------
  assert.deepEqual(service.listItems(0), [])
  assert.deepEqual(service.listCollections(0), [])
  const projectBeforeCount = service.listItems(project.id).length
  const hubCol = service.createCollection(0, '跨项目关注')
  assert.equal(hubCol.project_id, 0)
  assert.throws(() => service.createCollection(0, '跨项目关注'), /已存在同名分类/)
  const hubBib = path.join(tmp, 'hub.bib')
  fs.writeFileSync(hubBib, `@article{hub1, title = {Hub Paper One}, author = {Li and Wang}, year = {2025}, doi = {10.1234/hub1}, journal = {JFQA}}
@article{hub2, title = {Hub Paper One}, doi = {10.1234/hub1}}`)
  const hubBibRes = await service.importBib(0, hubBib, hubCol.id)
  assert.equal(hubBibRes.imported, 1)
  assert.equal(hubBibRes.skipped, 1)
  const hubPdfPath = path.join(tmp, 'hub-paper.pdf')
  fs.writeFileSync(hubPdfPath, samplePdf('Hub Pdf Paper', 'Chen'))
  const hubPdfRes = await service.importPdf(0, hubPdfPath, hubCol.id)
  assert.equal(hubPdfRes.created, true)
  assert.equal(hubPdfRes.item.project_id, 0)
  assert.ok(hubPdfRes.item.attachments.length === 1 && hubPdfRes.item.attachments[0].id > 0, 'hub importPdf 生成真实附件行 id')
  assert.equal(service.listItems(0).length, 2)
  assert.equal(service.listItems(project.id).length, projectBeforeCount, 'hub 文献不混入项目文献')
  assert.equal(service.listCollections(project.id).some(c => c.name === '跨项目关注'), false, 'hub 分类不混入项目分类')

  const hubItemId = hubPdfRes.item.id
  const resolvedHub = await service.resolveAttachment(0, hubItemId)
  assert.equal(path.dirname(fs.realpathSync(resolvedHub.path)), fs.realpathSync(libraryDir), 'hub 附件存入内容寻址库目录')
  const attRowId = hubPdfRes.item.attachments[0].id
  service.renameAttachment(0, hubItemId, attRowId, 'Renamed Hub')
  assert.equal(service.getItem(0, hubItemId).attachment_name, 'Renamed Hub.pdf')
  service.detach(0, hubItemId, attRowId)
  assert.equal(service.getItem(0, hubItemId).attachment_path, '', 'hub detach 清理主附件')
  await service.attachPath(0, hubItemId, hubPdfPath, 'Reattached.pdf')
  assert.equal(service.getItem(0, hubItemId).attachment_name, 'Reattached.pdf')

  assert.equal(service.listCollections(0).find(c => c.id === hubCol.id).item_count, 2)
  service.setCollections(0, [hubPdfRes.item.id], [hubCol.id], 'remove')
  assert.equal(service.listCollections(0).find(c => c.id === hubCol.id).item_count, 1)
  service.setCollections(0, service.listItems(0).map(i => i.id), [], 'clear')
  assert.equal(service.listCollections(0).find(c => c.id === hubCol.id).item_count, 0)
  service.setCollections(0, [hubPdfRes.item.id], [hubCol.id], 'add')
  assert.equal(service.listCollections(0).find(c => c.id === hubCol.id).item_count, 1)

  // 同数字 id 跨表也不串：project.id 维度查不到 hub 数据、0 维度拿不到项目数据
  const hubBibItem = service.listItems(0).find(i => i.doi === '10.1234/hub1')
  const hubIds = new Set(service.listItems(0).map(i => i.id))
  for (const item of service.listItems(project.id)) {
    if (hubIds.has(item.id)) assert.notEqual(service.getItem(0, item.id).title, item.title, '同 id 时 projectId=0 只返回 hub 文献')
    else assert.throws(() => service.getItem(0, item.id), /未找到该文献/, 'hub 表无此 id 时不回退到项目文献')
  }
  const projIds = new Set(service.listItems(project.id).map(i => i.id))
  if (projIds.has(hubBibItem.id)) assert.notEqual(service.getItem(project.id, hubBibItem.id).title, hubBibItem.title)
  else assert.throws(() => service.getItem(project.id, hubBibItem.id), /未找到该文献/)
  assert.throws(() => service.getItem(999999, hubBibItem.id), /不存在|未找到/)
  const dupHub = service.saveFromBrowser(0, { title: 'Hub Paper One', doi: 'https://doi.org/10.1234/hub1' })
  assert.equal(dupHub.duplicate, true, 'hub saveFromBrowser 按 DOI 去重')

  service.deleteItem(0, hubItemId)
  assert.equal(service.getItem ? service.listItems(0).length : 2, 1)
  service.restoreItem(0, hubItemId)
  assert.equal(service.listItems(0).length, 2)

  // 直接删除项目（外键 ON DELETE CASCADE 开启）：hub 文献完全不受影响
  db.pragma('foreign_keys = ON')
  db.prepare('DELETE FROM projects WHERE id = ?').run(project.id)
  assert.equal(service.listItems(0).length, 2, '删除项目不级联删除关注文献')
  assert.equal(service.listCollections(0).length, 1, '删除项目不级联删除关注文献分类')
  assert.throws(() => service.listItems(project.id))
  console.log('literature library check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
