const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-backup-'))
const sourcePath = path.join(tmp, 'source.db')
const targetPath = path.join(tmp, 'target.db')
const backupPath = path.join(tmp, 'backup.db')

try {
  const source = new DatabaseService(sourcePath)
  source.saveProject({ name: '备份项目', status: '进行中' })
  const exported = source.exportData(backupPath)
  assert.equal(exported.projectCount, 1)
  assert.ok(fs.existsSync(backupPath))
  source.db.close()

  const target = new DatabaseService(targetPath)
  target.saveProject({ name: '将被替换', status: '未开始' })
  const imported = target.importData(backupPath)
  assert.equal(imported.projectCount, 1)
  assert.ok(fs.existsSync(imported.backup))

  const check = new DatabaseService(targetPath)
  const projects = check.listProjects()
  assert.equal(projects.length, 1)
  assert.equal(projects[0].name, '备份项目')
  check.db.close()

  const bad = path.join(tmp, 'bad.db')
  fs.writeFileSync(bad, 'not a database')
  const other = new DatabaseService(path.join(tmp, 'other.db'))
  try {
    assert.throws(() => other.importData(bad), /projects|database|数据库/i)
  } finally {
    other.db.close()
  }
  assert.ok(fs.existsSync(path.join(tmp, 'other.db')))
  console.log('backup check passed')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
