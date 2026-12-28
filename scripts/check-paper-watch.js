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
  const overview = await call('journal_overview')
  const jasa = overview.result.find(item => item.code === 'JASA')
  assert.ok(jasa, 'JASA should be seeded')
  assert.equal(jasa.enabled, true)
  assert.equal(jasa.field, 'Statistics')
  assert.ok(overview.result.find(item => item.code === 'AOS' && item.name === 'Annals of Statistics'))
  assert.ok(overview.result.find(item => item.code === 'JOAE' && item.name === 'Journal of Accounting and Economics'))
  assert.ok(overview.result.find(item => item.code === 'AOSTAT' && item.name === 'Accounting, Organizations and Society'))
  const disabled = await call('set_journal_enabled', { code: 'JASA', enabled: false })
  assert.equal(disabled.result.find(item => item.code === 'JASA').enabled, false)
  const stats = await call('library_stats')
  assert.equal(stats.result.by_journal.find(item => item.code === 'JASA').enabled, false)
  const filtered = await call('list_library', { filter: { field: 'Statistics', page: 1, page_size: 5 } })
  assert.deepEqual(filtered.result.items, [])
  const restored = await call('set_journal_enabled', { code: 'JASA', enabled: true })
  assert.equal(restored.result.find(item => item.code === 'JASA').enabled, true)
  const missing = await call('set_journal_enabled', { code: 'NOPE', enabled: true })
  assert.match(missing.error, /未找到期刊/)
  const batchOff = await call('set_journals_enabled', { codes: ['JASA', 'AOS', 'JECO', 'JBES'], enabled: false })
  for (const code of ['JASA', 'AOS', 'JECO', 'JBES']) {
    assert.equal(batchOff.result.find(item => item.code === code).enabled, false, code)
  }
  assert.equal(batchOff.result.find(item => item.code === 'JF').enabled, true)
  const batchStats = await call('library_stats')
  assert.deepEqual(
    batchStats.result.by_journal
      .filter(item => item.field === 'Econometrics' && item.enabled)
      .map(item => item.code)
      .sort(),
    ['ECOTH', 'JAE'],
  )
  const batchOn = await call('set_journals_enabled', { codes: ['JASA', 'AOS', 'JECO', 'JBES'], enabled: true })
  for (const code of ['JASA', 'AOS', 'JECO', 'JBES']) {
    assert.equal(batchOn.result.find(item => item.code === code).enabled, true, code)
  }
  const emptyBatch = await call('set_journals_enabled', { codes: [], enabled: true })
  assert.match(emptyBatch.error, /没有指定期刊/)
  const unknown = await call('does_not_exist')
  assert.match(unknown.error, /未知命令/)
  // Renderer guard: Electron does not support window.prompt (throws synchronously), so 忽略 must use inline Modal + confirmReject.
  const reviewVue = fs.readFileSync(path.join(__dirname, '..', 'src', 'paper-watch', 'views', 'ReviewView.vue'), 'utf8')
  assert.ok(!reviewVue.includes('window.prompt('), 'ReviewView must not call window.prompt (unsupported in Electron)')
  assert.ok(reviewVue.includes('confirmReject') && reviewVue.includes('api.rejectCandidate'), 'ReviewView ignore uses Modal + confirmReject -> api.rejectCandidate')
  console.log('paper watch check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  child.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})
