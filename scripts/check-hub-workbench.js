const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseService } = require('../electron/services/database-service')
const { BrowserService } = require('../electron/services/browser-service')

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-hub-wb-check-'))
  try {
    const dbFile = path.join(tmp, 'database.db')
    const db = new DatabaseService(dbFile)
    const project = db.saveProject({ name: 'HubWbCheck', status: '进行中' })

    const hubInput = {
      files: [
        { type: 'local', path: '/tmp/report.html', name: 'report.html', kind: 'html' },
        { type: 'dir', path: '/tmp/outputs', name: 'outputs' },
        { type: 'web', key: 'web:hub-1', url: 'https://example.com/docs' }
      ],
      active: 'local:/tmp/report.html'
    }
    const savedHub = db.saveWorkbench(0, hubInput)
    assert.equal(savedHub.files.length, 3)
    assert.equal(db.db.prepare('SELECT count(*) AS c FROM project_workspaces WHERE project_id = 0').get().c, 0)

    const loadedHub = db.getWorkbench(0)
    assert.deepEqual(loadedHub.files.map(f => f.type), ['local', 'dir', 'web'])
    assert.equal(loadedHub.active, 'local:/tmp/report.html')
    assert.equal(loadedHub.files[0].name, 'report.html')
    assert.equal(loadedHub.files[1].path, '/tmp/outputs')

    db.saveWorkbench(project.id, {
      files: [{ type: 'local', path: '/tmp/local-note.md', name: 'local-note.md' }, { type: 'dir', path: '/tmp/sub' }],
      active: 'dir:/tmp/sub'
    })
    const loadedProject = db.getWorkbench(project.id)
    assert.deepEqual(loadedProject.files.map(f => f.type), ['local', 'dir'])
    assert.equal(loadedProject.files[0].key, 'local:/tmp/local-note.md')
    db.db.close()

    const reopened = new DatabaseService(dbFile)
    assert.equal(reopened.getWorkbench(0).files.length, 3)
    assert.equal(reopened.getWorkbench(0).files[0].path, '/tmp/report.html')
    reopened.db.close()

    const mem = new DatabaseService(':memory:')
    assert.equal(mem.saveWorkbench(0, hubInput).files.length, 3)
    assert.equal(mem.getWorkbench(0).files.length, 0)
    mem.db.close()

    const idOf = BrowserService.prototype.id
    assert.equal(idOf.call(null, 0, 'web:a'), '0:web:a')
    assert.equal(idOf.call(null, 1, 'web:a'), '1:web:a')
    assert.throws(() => idOf.call(null, -1, 'web:a'), /无效的网页标签/)

    const { renderChatMarkdownSource } = await import(pathToFileURL(path.join(__dirname, '../src/utils/chat-markdown.mjs')).href)
    const spacedPath = '/Users/test/Library/Application Support/hub-ai/report.html'
    const html = renderChatMarkdownSource(`文件 \`${spacedPath}\` 与 [打开](file://${encodeURI(spacedPath)})，普通 \`npm run dev\` 和 [站](https://example.com)`)
    const encoded = [...html.matchAll(/data-chat-file="([^"]+)"/g)].map(m => decodeURIComponent(m[1]))
    assert.deepEqual(encoded, [spacedPath, spacedPath])
    assert.ok(html.includes('href="https://example.com"'))
    assert.ok(html.includes('<code>npm run dev</code>'))
    assert.ok(html.includes('<code>'))

    const { Worker } = require('node:worker_threads')
    const Database = require('better-sqlite3')
    const searchDbFile = path.join(tmp, 'search-worker.db')
    const wdb = new Database(searchDbFile)
    wdb.exec('CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, project_id INTEGER, is_hub INTEGER, parser_version INTEGER, title TEXT, custom_title TEXT, source TEXT, agent_kind TEXT)')
    wdb.exec('CREATE TABLE chat_messages (id INTEGER PRIMARY KEY, session_id TEXT, seq INTEGER, role TEXT, content TEXT)')
    wdb.prepare('INSERT INTO chat_sessions (id, project_id, is_hub, parser_version, title, source, agent_kind) VALUES (?,?,?,?,?,?,?)')
      .run('s-hub-1', null, 1, 11, '冬夏特效讨论', 'opencode', 'main')
    wdb.prepare('INSERT INTO chat_messages (session_id, seq, role, content) VALUES (?,?,?,?)')
      .run('s-hub-1', 1, 'user', '背景介绍'.repeat(30) + '冬季雪帽贴合圆角后效果更好，再检查一下细节。')
    wdb.prepare('INSERT INTO chat_sessions (id, project_id, is_hub, parser_version, title, source, agent_kind) VALUES (?,?,?,?,?,?,?)')
      .run('s-proj-1', project.id, 0, 11, '项目内讨论雪帽', 'opencode', 'main')
    wdb.close()

    const workerResult = await new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, '../electron/services/chat-search-worker.js'), { workerData: { dbPath: searchDbFile } })
      const timer = setTimeout(() => { w.terminate(); reject(new Error('search worker timeout')) }, 5000)
      w.on('message', msg => { clearTimeout(timer); w.terminate(); msg.ok ? resolve(msg.result) : reject(new Error(msg.error)) })
      w.on('error', err => { clearTimeout(timer); reject(err) })
      w.postMessage({ id: 1, projectId: 0, query: '雪帽', withSnippets: true, limit: 10 })
    })
    assert.deepEqual(workerResult.sessionIds, ['s-hub-1'], 'hub search only matches hub sessions')
    const segs = workerResult.snippets['s-hub-1']
    assert.ok(Array.isArray(segs) && segs.some(s => s.hit && s.text === '雪帽'), 'snippet contains highlighted 雪帽 hit segment')
    assert.ok(segs.every(s => typeof s.text === 'string' && typeof s.hit === 'boolean'))
    assert.ok(segs[0].text.startsWith('…'), 'long message snippet has leading ellipsis')

    console.log('hub workbench & chat search check passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
