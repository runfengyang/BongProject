const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { ChatService } = require('../electron/services/chat-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-chat-sync-'))
const home = path.join(tmp, 'home')
const sessionDir = path.join(home, '.kimi-code', 'sessions', 'wd_demo', 'session_demo')
const wire = path.join(sessionDir, 'agents', 'main', 'wire.jsonl')
fs.mkdirSync(path.dirname(wire), { recursive: true })
fs.writeFileSync(path.join(sessionDir, 'state.json'), JSON.stringify({ title: 'Demo', cwd: '/tmp/demo' }))
const userLine = text => JSON.stringify({ type: 'context.append_message', time: 1700000001000, message: { role: 'user', origin: { kind: 'user' }, content: [{ type: 'text', text }] } }) + '\n'
fs.writeFileSync(wire, JSON.stringify({ type: 'metadata', created_at: 1700000000000 }) + '\n' + userLine('hello'))

const db = new DatabaseService(path.join(tmp, 'chat.db'))
const chat = new ChatService(db, { home })
chat.importTokenMonitor = () => 0

;(async () => {
  const first = await chat.scan({ force: true })
  assert.equal(first.updated, 1)
  let row = db.db.prepare('SELECT id, title, message_count FROM chat_sessions').get()
  assert.equal(row.id, 'kimi:session_demo')
  assert.equal(row.title, 'Demo')
  assert.equal(row.message_count, 1)

  fs.appendFileSync(wire, userLine('second'))
  chat.dirtyKimi.add(wire)
  const second = await chat.scan()
  assert.equal(second.updated, 1)
  row = db.db.prepare('SELECT message_count FROM chat_sessions').get()
  assert.equal(row.message_count, 2)

  fs.writeFileSync(path.join(sessionDir, 'state.json'), JSON.stringify({ title: 'Renamed', cwd: '/tmp/demo' }))
  chat.dirtyTitles.add(path.join(sessionDir, 'state.json'))
  const third = await chat.scan()
  assert.equal(third.updated, 1)
  row = db.db.prepare('SELECT title FROM chat_sessions').get()
  assert.equal(row.title, 'Renamed')

  fs.rmSync(wire)
  chat.dirtyKimi.add(wire)
  const fourth = await chat.scan()
  assert.equal(fourth.updated, 1)
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM chat_sessions').get().n, 0)
  console.log('chat sync check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  db.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
