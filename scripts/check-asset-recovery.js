const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { AssetService } = require('../electron/services/asset-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-asset-recovery-'))
const root = path.join(tmp, 'root')
fs.mkdirSync(root)
fs.writeFileSync(path.join(root, 'paper.md'), 'hello')

const database = new DatabaseService(':memory:')
const project = database.saveProject({ name: '索引恢复', status: '进行中' })

;(async () => {
  const service = new AssetService(database)
  const sourceId = await service.link(project.id, root, 'directory')
  const source = database.db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId)
  const currentDevice = String(fs.statSync(source.path).dev)
  assert.equal(source.device, currentDevice)
  assert.equal(database.db.prepare('SELECT count(*) AS total FROM assets WHERE source_id = ?').get(sourceId).total, 1)

  database.db.prepare("UPDATE sources SET device = 'stale-device', state = 'offline', issue = '此位置可能已更换' WHERE id = ?").run(sourceId)
  await service.check(project.id)
  const recovered = database.db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId)
  assert.equal(recovered.device, currentDevice)
  assert.equal(recovered.state, 'available')
  assert.equal(recovered.issue, '')
  assert.equal(database.db.prepare('SELECT present FROM assets WHERE source_id = ?').get(sourceId).present, 1)

  database.db.prepare("UPDATE sources SET device = 'stale-device' WHERE id = ?").run(sourceId)
  const asset = database.db.prepare('SELECT id FROM assets WHERE source_id = ?').get(sourceId)
  const resolved = await service.resolveAsset(project.id, asset.id)
  assert.equal(resolved.path, path.join(source.path, 'paper.md'))
  assert.equal(database.db.prepare('SELECT device FROM sources WHERE id = ?').get(sourceId).device, currentDevice)

  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('asset recovery check passed')
})().catch(error => {
  console.error(error)
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exitCode = 1
})
