const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { SubmissionService, classify, normalizeEMSite, normalizeS1Site, parseEMDate, EM_TABLE, mergeScholarOneRows, S1_STATE } = require('../electron/services/submission-service')
const { toIsoDate, decodeHtmlBuffer, parseEditorialHtml, normalizeExtracted, inspectPage } = require('../electron/services/submission-custom-link')
const { createServices } = require('../mcp/context')

assert.equal(classify('Under review'), 'pending')
assert.equal(classify('Accepted'), 'accepted')
assert.equal(classify('Reject'), 'rejected')
assert.equal(classify('Withdrawn'), 'withdrawn')
assert.equal(normalizeEMSite('jbf'), 'jbf')
assert.equal(normalizeEMSite('https://www.editorialmanager.com/jbf/default.aspx'), 'jbf')
assert.equal(normalizeEMSite('https://example.com/jbf'), '')
assert.equal(normalizeS1Site('ms'), 'ms')
assert.equal(normalizeS1Site('https://mc.manuscriptcentral.com/ms'), 'ms')
assert.equal(normalizeS1Site('https://example.com/ms'), '')
assert.equal(parseEMDate('21 Dec 2026'), '2026-12-21')
assert.equal(parseEMDate('deadline'), '')

assert.equal(toIsoDate('October 14, 2026'), '2026-10-14')
assert.equal(toIsoDate('01-Apr-2026'), '2026-04-01')
assert.equal(toIsoDate('2026-3-5'), '2026-03-05')
assert.equal(toIsoDate('14 Oct 2026'), '2026-10-14')

const latinHtml = Buffer.from('<html><head><title>Status of submission 20260326 to Review of Asset Pricing Studies</title></head><body><p>This submission is <b>Under review</b>.</p><p>It was submitted on October 14, 2026 and has been under consideration for a total of 72 days.</p><p>The editor in charge of your submission is Norman Sch\xe4rhoff.</p></body></html>', 'latin1')
const decoded = decodeHtmlBuffer(latinHtml, 'text/html', 'https://editorialexpress.com/cgi-bin/e-editor/e-checksub.cgi')
const eeParsed = parseEditorialHtml(decoded)
assert.equal(eeParsed.editor, 'Norman Schärhoff')
assert.equal(eeParsed.status, 'Under review')
assert.equal(eeParsed.journal, 'Review of Asset Pricing Studies')
assert.equal(eeParsed.date, '2026-10-14')
const utf8Html = Buffer.from('<html><head><title>Status of submission 20260326 to Review of Asset Pricing Studies</title></head><body><p>This submission is <b>Under review</b>.</p><p>It was submitted on October 14, 2026 and has been under consideration.</p><p>The editor in charge of your submission is Norman Schärhoff.</p></body></html>', 'utf8')
const eeUtf8 = parseEditorialHtml(decodeHtmlBuffer(utf8Html, 'text/html', 'https://editorialexpress.com/x'))
assert.equal(eeUtf8.editor, 'Norman Schärhoff')
assert.equal(eeUtf8.status, 'Under review')
assert.equal(eeUtf8.editor.startsWith('>'), false)

const nx = normalizeExtracted({ status: 'Under Review', journal: 'Test Journal', manuscript: 'M-9', date: 'Oct 14, 2026' })
assert.deepEqual(nx, { venue: 'Test Journal', number: 'M-9', date: '2026-10-14', status: 'pending', detail: 'Under Review' })
assert.deepEqual(normalizeExtracted('{"status":"accepted"}'), { status: 'accepted', detail: 'Accepted' })
assert.deepEqual(normalizeExtracted('Revise and Resubmit'), { detail: 'Revise and Resubmit', status: 'pending' })

const emCells = ['Action', 'JBF-D-26-00060', 'Sector Structure in Digital Asset Returns', '05 Apr 2026', '05 Apr 2026', 'Completed - Reject', '05 Apr 2026', 'Reject'].map(innerText => ({ innerText }))
const emHeaders = ['Action', 'Manuscript Number', 'Title', 'Initial Date Submitted', 'Status Date', 'Current Status', 'Date Final Disposition Set', 'Final Disposition'].map(innerText => ({ innerText }))
const emTable = {
  innerText: 'Manuscript Number Current Status',
  querySelectorAll(selector) {
    if (selector === 'thead th, thead td') return emHeaders
    if (selector === 'tbody tr, tr') return [{ querySelectorAll: () => emCells }]
    return []
  }
}
const emDocument = {
  getElementById: () => null,
  querySelector: selector => selector === 'table#datatable' ? emTable : null,
  querySelectorAll: selector => selector === 'table' ? [emTable] : []
}
const emResult = JSON.parse(vm.runInNewContext(EM_TABLE, { document: emDocument }))
assert.equal(emResult.rows[0].final, 'Reject')
assert.equal(classify(emResult.rows[0].final), 'rejected')

assert.equal(typeof S1_STATE, 'string')
new Function('return ' + S1_STATE)
const merged = mergeScholarOneRows([
  { label: 'Active', rows: [{ id: 'A', title: 'Paper A', status: 'Under Review' }] },
  { label: 'Manuscripts with a Decision', rows: [{ id: 'A', title: 'Paper A', status: 'Reject' }, { id: 'B', title: 'Paper B', status: 'Reject' }] }
])
assert.deepEqual(merged.map(row => row.id + ':' + row.status), ['A:Reject', 'B:Reject'])

async function checkLoadPageSubframeFailure(service) {
  const webContents = new EventEmitter()
  const fakeWin = {
    webContents: Object.assign(webContents, { loadURL: async () => {} }),
    loadURL(url) { return this.webContents.loadURL(url) }
  }
  const pending = service.loadPage(fakeWin, 'https://example.test/page', 1000)
  webContents.emit('did-fail-load', {}, -27, 'ERR_BLOCKED_BY_RESPONSE', 'https://third-party.test/signout', false)
  webContents.emit('did-finish-load')
  await assert.doesNotReject(pending)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-submissions-'))
const dbPath = path.join(dir, 'database.db')
const database = new DatabaseService(dbPath)
const service = new SubmissionService(database)
const project = database.saveProject({ name: 'Check', status: '进行中' })

const editorial = 'https://editorialexpress.com/cgi-bin/e-editor/e-checksub.cgi?dbase=raps&user_id=gghu&manuscript=20260326&password=2uVqW6Fh'
const parsed = service.parseLink(editorial)
assert.equal(parsed.source, 'Editorial Express')
assert.equal(parsed.number, '20260326')
assert.equal(parsed.venue, 'Review of Asset Pricing Studies')
const linked = service.addLink(editorial, project.id)
assert.equal(linked.number, '20260326')
assert.equal(linked.abs, '3')
assert.throws(() => service.parseLink('https://example.com/x'), /仅支持/)

service.upsert({ id: 'OpenReview|X/2026|12', title: 'Paper A', venue: 'ICML 2026', source: 'OpenReview', status: 'pending', number: '12', abs: '4*' })
service.save({ id: 'OpenReview|X/2026|12', projectId: project.id, note: 'hello', title: 'Manual Kept Title' })
service.upsert({ id: 'OpenReview|X/2026|12', title: 'Platform Should Not Overwrite', venue: 'ICML 2026', source: 'OpenReview', status: 'pending', number: '12' })
const row = service.list().submissions.find(item => item.id === 'OpenReview|X/2026|12')
assert.equal(row.title, 'Manual Kept Title')
assert.equal(row.projectId, project.id)
assert.equal(row.note, 'hello')
assert.equal(row.abs, '4*')
const accounts = Object.fromEntries(service.list().accounts.map(item => [item.id, item]))
assert.equal(accounts['Editorial Express'].linkOnly, true)
assert.equal(accounts['OpenReview'].linkOnly, false)
assert.equal(accounts['Editorial Manager'].multiSite, true)
assert.equal(accounts['ScholarOne'].multiSite, true)

database.db.close()

let server = null
let mcpContext = null
async function main() {
  await checkLoadPageSubframeFailure(service)

  // Local status page whose status updates asynchronously after 300ms (per-session counter via header or global)
  let pageStatus = 'Under Review'
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><head><title>Custom Journal Portal</title></head><body>
      <h1 id="venue">Journal of Custom Systems</h1>
      <div id="paper" data-id="C-2026-99"><span class="t">Dynamic Signal Extraction</span></div>
      <div class="st">Loading…</div>
      <table><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody><tr><td>Manuscript</td><td>C-2026-99</td></tr></tbody></table>
      <script>setTimeout(() => { document.querySelector('.st').textContent = ${JSON.stringify(pageStatus)} }, 300)</script>
    </body></html>`)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${server.address().port}/status/1`
  const script = `(() => { const s = document.querySelector('.st')?.textContent?.trim() || ''; if (!s || s.includes('Loading')) return {}; return { title: document.querySelector('#paper .t')?.textContent?.trim(), venue: document.querySelector('#venue')?.textContent?.trim(), number: document.querySelector('#paper')?.dataset.id, status: s, date: '14 Oct 2026' } })()`

  const inspected = await inspectPage(baseUrl, { userDataDir: path.join(dir, 'chrome-prof'), script, timeoutMs: 10000 })
  assert.equal(inspected.ok, true)
  assert.equal(inspected.result.status, 'Under Review')
  assert.equal(inspected.result.title, 'Dynamic Signal Extraction')

  // Full MCP context on isolated temp DBs (never touches real user DB or BongMaster DB)
  const mcpDbDir = path.join(dir, 'mcp')
  fs.mkdirSync(mcpDbDir, { recursive: true })
  const mcpDbPath = path.join(mcpDbDir, 'database.db')
  const seedDb = new DatabaseService(mcpDbPath)
  const mcpProject = seedDb.saveProject({ name: 'MCP Project', status: '进行中' })
  seedDb.db.close()

  mcpContext = createServices({
    appData: dir, userData: path.join(mcpDbDir, 'userData'), dbPath: mcpDbPath,
    bongmasterPath: path.join(mcpDbDir, 'nonexistent-bongmaster.db'),
    repoRoot: path.resolve(__dirname, '..'), pdfEngineBinary: '', ocrModels: ''
  })

  const added = await mcpContext.submissions.addLink(baseUrl, mcpProject.id, { script, title: 'AI Supplied Title' })
  assert.equal(added.warning, undefined)
  assert.equal(added.title, 'AI Supplied Title')
  assert.equal(added.venue, 'Journal of Custom Systems')
  assert.equal(added.number, 'C-2026-99')
  assert.equal(added.status, 'pending')
  assert.equal(added.detail, 'Under Review')
  assert.equal(added.date, '2026-10-14')
  assert.equal(added.abs, '')
  assert.ok(!('roles' in added), 'MCP row must not expose roles')
  assert.ok(added.extractScript.includes('querySelector'))

  pageStatus = 'Reject'
  const refreshed = await mcpContext.submissions.refresh(added.id)
  assert.equal(refreshed.succeeded, 1)
  assert.deepEqual(refreshed.errors, [])
  const afterRefresh = mcpContext.submissions.get(added.id)
  assert.equal(afterRefresh.detail, 'Reject')
  assert.equal(afterRefresh.status, 'rejected')
  assert.equal(afterRefresh.title, 'AI Supplied Title', 'manual/AI-supplied title protected on refresh')

  const savedMeta = mcpContext.submissions.save({ id: added.id, abs: '3', projectId: mcpProject.id, roles: ['第一作者'], extractScript: script })
  assert.equal(savedMeta.abs, '3')
  assert.ok(!('roles' in savedMeta))

  // Generic https URL without script is accepted (not rejected by link whitelist) — use loopback http without script via inspect? subParseLink loopback accepts http
  const inspectSummary = await mcpContext.submissions.inspect(baseUrl, { maxChars: 2000 })
  assert.equal(inspectSummary.ok, true)
  assert.ok(inspectSummary.headings.length >= 1)
  assert.ok(inspectSummary.tables.length >= 1)

  mcpContext.close()
  mcpContext = null
  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('submissions check passed')
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error)
  try { mcpContext?.close() } catch {}
  try { server?.close() } catch {}
  process.exit(1)
})
