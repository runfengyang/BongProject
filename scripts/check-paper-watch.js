const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const binary = path.join(__dirname, '..', 'vendor', 'paper-watch', 'rrwatch-server')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-paper-watch-'))
const child = spawn(binary, [], { env: { ...process.env, RRWATCH_DATA_DIR: tmp }, stdio: ['pipe', 'pipe', 'inherit'] })
const pending = new Map()
let buffer = ''
let nextId = 1
child.stdout.on('data', chunk => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.type === 'response' && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
})
function call(cmd, args = {}) {
  const id = nextId++
  return new Promise(resolve => {
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ id, cmd, args }) + '\n')
  })
}
;(async () => {
  const settings = await call('get_settings')
  assert.equal(settings.result.repo, 'lafeloder/TianTao')
  const dir = await call('data_dir')
  assert.equal(dir.result, tmp)
  const dashboard = await call('get_dashboard')
  assert.equal(typeof dashboard.result.total_papers, 'number')
  const library = await call('list_library', { filter: { page: 1, page_size: 5 } })
  assert.deepEqual(library.result.items, [])
  const unknown = await call('does_not_exist')
  assert.match(unknown.error, /未知命令/)
  console.log('paper watch check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  child.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})
