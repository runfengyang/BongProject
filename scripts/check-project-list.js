const assert = require('node:assert/strict')
const { DatabaseService } = require('../electron/services/database-service')

const db = new DatabaseService(':memory:')
const project = db.saveProject({ name: 'List check', status: '进行中' })
const source = db.db.prepare(`INSERT INTO sources (project_id, name, path, kind, device, state)
  VALUES (?, ?, ?, 'directory', 'local', 'available')`).run(project.id, 'src', '/tmp/src').lastInsertRowid
const insert = db.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present)
  VALUES (?, ?, ?, 'data', 1, ?, ?, 1)`)
for (let i = 0; i < 12; i += 1) insert.run(source, `f${i}.txt`, `f${i}.txt`, 1000 + i, Date.now())

const row = db.listProjects().find(item => item.id === project.id)
assert.equal(row.recent_files.length, 8)
assert.deepEqual(row.recent_files.map(file => file.name), ['f11.txt', 'f10.txt', 'f9.txt', 'f8.txt', 'f7.txt', 'f6.txt', 'f5.txt', 'f4.txt'])
assert.equal(row.recent.name, 'f11.txt')
assert.equal(row.asset_count, 12)

const indexes = new Set(db.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all().map(row => row.name))
for (const name of ['idx_assets_source_present_modified_id', 'idx_assets_present_modified', 'idx_sources_project', 'idx_literature_project']) {
  assert.ok(indexes.has(name), `missing index ${name}`)
}

db.db.close()
console.log('project list check passed')
