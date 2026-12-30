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
  const { makeProjectFolderAt, defaultProjectParent } = require('../electron/shared/project-folder.cjs')
  const projBase = path.join(tmp, 'projects-parent')
  const made = makeProjectFolderAt(projBase, '  New Paper Project  ')
  assert.equal(made, path.join(projBase, 'New Paper Project'))
  assert.ok(fs.statSync(made).isDirectory())
  makeProjectFolderAt(projBase, 'New Paper Project') // existing empty folder is allowed
  assert.throws(() => makeProjectFolderAt(projBase, '   '), /项目名称/)
  assert.throws(() => makeProjectFolderAt(projBase, '../escape'), /项目名称/)
  assert.throws(() => makeProjectFolderAt(projBase, 'a/b'), /项目名称/)
  fs.writeFileSync(path.join(made, 'readme.txt'), 'x')
  assert.throws(() => makeProjectFolderAt(projBase, 'New Paper Project'), /不为空/)
  assert.equal(defaultProjectParent('/Users/x/Documents'), path.join('/Users/x/Documents', 'BongProject'))

  const pwView = fs.readFileSync(path.join(__dirname, '..', 'src', 'paper-watch', 'PaperWatchView.vue'), 'utf8')
  assert.ok(pwView.includes("label: '文献管理'") && pwView.includes("path: '/paper-watch/literature'") && pwView.includes("icon: 'lit-star'"), 'Paper Watch dock has 文献管理 tab')
  assert.ok(pwView.includes("'is-literature': activeView === 'literature'"), 'literature workspace layout class wired')
  const pwIcons = fs.readFileSync(path.join(__dirname, '..', 'src', 'paper-watch', 'lib', 'icons.ts'), 'utf8')
  assert.ok(pwIcons.includes("'lit-star'") && pwIcons.includes('pw-ico-star') && pwIcons.includes('pw-ico-ribbon'), 'lit-star functional icon glyph registered')
  const pwCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'paper-watch.css'), 'utf8')
  assert.ok(pwCss.includes('--pw-primary: var(--bm-primary)') && pwCss.includes('--pw-accent-soft: color-mix(in srgb, var(--bm-accent-blue)'), 'theme button tokens mapped to --bm-*')
  const btnPrimaryRule = /\.pw-btn\.primary\s*\{([^}]*)\}/.exec(pwCss)?.[1] || ''
  assert.ok(btnPrimaryRule.includes('background: var(--pw-primary)') && !btnPrimaryRule.includes('var(--pw-ink)'), 'primary button no longer hardcoded black')
  const dockOnRule = /\.pw-dock-btn\.on,\s*\.pw-dock-btn\.on:hover\s*\{([^}]*)\}/.exec(pwCss)?.[1] || ''
  assert.ok(dockOnRule.includes('var(--pw-accent-soft)') && !dockOnRule.includes('var(--pw-ink)'), 'active dock button follows theme accent')
  assert.ok(pwCss.includes('.pw-dock-btn:hover .pw-ico-star') && pwCss.includes('prefers-reduced-motion'), 'icon micro-motion with reduced-motion guard')
  assert.ok(pwCss.includes('.pw-workspace.is-literature'), 'full-height literature layout rule present')
  const hubLitShell = fs.readFileSync(path.join(__dirname, '..', 'src', 'hub', 'views', 'HubLiteratureView.vue'), 'utf8')
  assert.ok(hubLitShell.includes('<LiteratureView :project-id="0" />'), 'HubLiteratureView reuses LiteratureView with projectId=0')
  const saveDlg = fs.readFileSync(path.join(__dirname, '..', 'src', 'paper-watch', 'components', 'SaveToProjectDialog.vue'), 'utf8')
  assert.ok(saveDlg.includes('savePaperToHub') && saveDlg.includes('关注文献'), 'SaveToProjectDialog supports 关注文献')
  assert.ok(!saveDlg.includes('暂不归属具体项目'), 'no explanatory subtitle in save dialog (Bencho clean rows)')
  const mcpServerSrc = fs.readFileSync(path.join(__dirname, '..', 'mcp', 'server.js'), 'utf8')
  assert.ok(mcpServerSrc.includes('literatureProjectId') && mcpServerSrc.includes("name: '关注文献'"), 'MCP literature_* and paper_save_to_project support projectId=0')
  const { pathToFileURL } = require('node:url')
  const hubMod = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'last-hub-tab.mjs')).href)
  assert.equal(hubMod.hubTabForRoute({ name: 'Project', path: '/projects/5/chat', fullPath: '/projects/5/chat' }), null)
  assert.equal(hubMod.hubTabForRoute({ name: 'PaperWatchLiterature', path: '/paper-watch/literature', fullPath: '/paper-watch/literature' }).id, 'paperwatch')
  assert.equal(hubMod.hubTabForRoute({ name: 'HubNotes', path: '/hub/notes', fullPath: '/hub/notes' }).label, '便签')
  const memStore = { data: {}, getItem(k) { return this.data[k] ?? null }, setItem(k, v) { this.data[k] = v } }
  const savedTab = hubMod.hubTabForRoute({ name: 'PaperWatchLiterature', path: '/paper-watch/literature', fullPath: '/paper-watch/literature' })
  hubMod.saveLastHubTab(memStore, savedTab)
  assert.deepEqual(hubMod.loadLastHubTab(memStore), savedTab, 'last hub tab persists exact fullPath and icon')
  assert.equal(hubMod.loadLastHubTab({ getItem() { return '{bad' } }).id, 'overview', 'corrupt cache falls back to overview')
  console.log('paper watch check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  child.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})
