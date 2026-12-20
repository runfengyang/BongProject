const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { DatabaseService } = require('../electron/services/database-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-db-watch-'))
const dbPath = path.join(tmp, 'database.db')
const database = new DatabaseService(dbPath)
const project = database.saveProject({ name: '实时刷新', status: '进行中' })

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

;(async () => {
  let hits = 0
  const stop = database.watch(() => { hits += 1 })
  await wait(1000)
  const external = new Database(dbPath)
  external.prepare('UPDATE projects SET name = ? WHERE id = ?').run('外部改名', project.id)
  external.close()
  await wait(1800)
  stop()
  assert.ok(hits >= 1, `expected a change event, got ${hits}`)
  assert.equal(database.getProject(project.id).name, '外部改名')
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('db watch check passed')
})().catch(error => {
  console.error(error)
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exitCode = 1
})
