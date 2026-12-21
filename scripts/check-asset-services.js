const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { AssetService } = require('../electron/services/asset-service')
const { FrecencyService } = require('../electron/services/frecency-service')
const { AssetWatchService } = require('../electron/services/asset-watch-service')
const assetQuery = require('../electron/shared/asset-query.mjs')

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(fn, timeout = 4000, interval = 50) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (await fn()) return true
    await wait(interval)
  }
  return false
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-asset-services-'))
  const root = path.join(tmp, 'source')
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  fs.mkdirSync(path.join(root, 'img'), { recursive: true })
  fs.mkdirSync(path.join(root, 'docs', 'nested'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs', '报告.docx'), Buffer.alloc(2048, 1))
  fs.writeFileSync(path.join(root, 'docs', 'nested', '银行流水.xlsx'), Buffer.alloc(5 * 1024 * 1024, 2))
  fs.writeFileSync(path.join(root, 'img', 'bg.png'), Buffer.alloc(1200, 3))
  fs.writeFileSync(path.join(root, 'report-2026.pdf'), Buffer.alloc(300000, 4))
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'ignored.js'), 'ignored')
  fs.writeFileSync(path.join(root, '.hidden', 'secret.txt'), 'hidden')
  fs.symlinkSync(path.join(root, 'docs', '报告.docx'), path.join(root, 'link.docx'))

  const database = new DatabaseService(':memory:')
  try {
    const project = database.saveProject({ name: 'Arke Checks', status: '进行中' })
    const assets = new AssetService(database)
    const sourceId = await assets.link(project.id, root, 'directory')
    assert.ok(sourceId > 0)

    // pinyin column populated at index time
    const stored = database.db.prepare("SELECT pinyin FROM assets WHERE name = '报告.docx'").get()
    assert.ok(stored && stored.pinyin.includes('baogao') && stored.pinyin.includes('bg'))
    const folder = database.db.prepare("SELECT pinyin FROM folders WHERE name = 'docs'").get()
    assert.equal(folder.pinyin, '', 'ascii names keep an empty pinyin value')

    // whole-project search: pinyin, filters, ranking
    let result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('baogao'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['报告.docx'], 'pinyin full spelling finds the Chinese file')
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('yhls'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['银行流水.xlsx'], 'pinyin initials + polyphone')
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('ext:png'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['bg.png'])
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('size:>1mb'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['银行流水.xlsx'])
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('folder:nested'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['银行流水.xlsx'])
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('type:document report'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['report-2026.pdf'])
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('*.pdf'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['report-2026.pdf'], 'wildcard search')
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery("'report"))
    assert.deepEqual(result.rows, [], 'exact mode does not match prefix')
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery("'report-2026.pdf"))
    assert.deepEqual(result.rows.map(row => row.file.name), ['report-2026.pdf'], 'exact name match')
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('report'), { frecency: { [path.join(root, 'report-2026.pdf')]: 1 } })
    assert.equal(result.rows[0].file.name, 'report-2026.pdf')

    // backfill: clear pinyin then fill in bounded batches
    database.db.prepare('UPDATE assets SET pinyin = NULL').run()
    database.db.prepare('UPDATE folders SET pinyin = NULL').run()
    assert.ok(database.backfillAssetPinyin(2) > 0)
    let guard = 0
    while (database.backfillAssetPinyin(2) > 0 && guard < 50) guard += 1
    assert.ok(database.db.prepare("SELECT pinyin FROM assets WHERE name = '报告.docx'").get().pinyin.includes('baogao'))
    result = database.searchAssetsAdvanced(project.id, assetQuery.parseAssetQuery('baogao'))
    assert.deepEqual(result.rows.map(row => row.file.name), ['报告.docx'])

    // folder size: same filters as the scanner (hidden, node_modules, symlinks skipped)
    const measured = await assets.folderSize(project.id, sourceId, 'docs')
    assert.equal(measured.files, 2)
    assert.equal(measured.folders, 1)
    assert.equal(measured.bytes, 2048 + 5 * 1024 * 1024)
    assert.equal(measured.partial, false)
    assert.equal(measured.cached, false)
    const again = await assets.folderSize(project.id, sourceId, 'docs')
    assert.equal(again.cached, true, 'second measurement inside the same folder mtime is cached')
    const rootSize = await assets.localFolderSize(root)
    assert.equal(rootSize.files, 4)
    assert.equal(rootSize.bytes, 2048 + 5 * 1024 * 1024 + 1200 + 300000)
    assert.equal(rootSize.folders, 3)

    // cancellation
    const big = path.join(tmp, 'big')
    fs.mkdirSync(big, { recursive: true })
    for (let i = 0; i < 4000; i += 1) fs.writeFileSync(path.join(big, `f${i}.txt`), 'x')
    const pending = assets.localFolderSize(big)
    await waitFor(() => assets.sizeControllers.size > 0, 1000, 1)
    for (const controller of assets.sizeControllers.values()) controller.abort()
    await assert.rejects(pending, error => Boolean(error?.cancelled))
    assert.throws(() => assets.resolveFolderForSize(project.id, sourceId, '../outside'), /不在来源内/)

    // frecency: decay, repeat gap, cap, persistence
    let clock = 1_700_000_000_000
    const frecencyDir = path.join(tmp, 'frecency')
    fs.mkdirSync(frecencyDir, { recursive: true })
    const frecency = new FrecencyService({ dataDir: frecencyDir, now: () => clock, halfLifeMs: 14 * 24 * 3600 * 1000, maxItems: 3 })
    assert.equal(frecency.record('/a'), true)
    assert.equal(frecency.record('/a'), false, 'repeat within 30s counts once')
    clock += 60 * 1000
    assert.equal(frecency.record('/a'), true)
    assert.ok(frecency.score('/a') > 1.9 && frecency.score('/a') < 2.01)
    clock += 14 * 24 * 3600 * 1000
    assert.ok(Math.abs(frecency.score('/a') - 1) < 0.01, 'one half-life halves the weight')
    clock += 60 * 1000
    frecency.record('/b')
    clock += 60 * 1000
    frecency.record('/c')
    clock += 60 * 1000
    frecency.record('/d')
    assert.ok(!('/b' in frecency.snapshot()) || frecency.snapshot()['/d'], 'max items kept')
    assert.ok(Object.keys(frecency.snapshot()).length <= 3)
    frecency.flush()
    const reloaded = new FrecencyService({ dataDir: frecencyDir, now: () => clock, halfLifeMs: 14 * 24 * 3600 * 1000 })
    assert.ok(reloaded.score('/d') > 0.9, 'persisted weights reload')
    assert.equal(reloaded.score('/a'), 0, 'weakest entry was dropped by the item cap')
    frecency.dispose()

    // watcher hub: debounce, batch names, oversized batch becomes rescan, unsubscribe
    // (macOS FSEvents can drop or split events right after a watch starts, so retry a few times)
    const batches = []
    const watchService = new AssetWatchService({ debounce: 40, maxLatency: 120, maxBatch: 4, onBatch: payload => batches.push(payload) })
    const sender = { send() {}, isDestroyed: () => false }
    const watch = watchService.subscribe(sender, { projectId: project.id, sourceId, relativePath: 'docs', dirPath: path.join(root, 'docs') })
    assert.ok(watch.id)
    await wait(150)
    let observed = null
    for (let attempt = 0; attempt < 4 && !observed; attempt += 1) {
      const names = [`probe${attempt}-a.txt`, `probe${attempt}-b.txt`]
      for (const name of names) fs.writeFileSync(path.join(root, 'docs', name), 'a')
      await waitFor(() => {
        observed = batches.find(payload => names.every(name => payload.names.includes(name)))
        return Boolean(observed)
      }, 600, 25)
    }
    assert.ok(observed, 'watch batch fires with written names')
    assert.equal(observed.projectId, project.id)
    assert.equal(observed.sourceId, sourceId)
    assert.equal(observed.relativePath, 'docs')
    assert.equal(observed.rescan, false)
    const before = batches.length
    for (let attempt = 0; attempt < 3; attempt += 1) {
      for (let i = 0; i < 16; i += 1) fs.writeFileSync(path.join(root, 'docs', `many${attempt}-${i}.txt`), 'c')
      if (await waitFor(() => batches.slice(before).some(payload => payload.rescan), 700, 25)) break
    }
    assert.ok(batches.slice(before).some(payload => payload.rescan), 'oversized batch asks for a rescan')
    assert.equal(watchService.unsubscribe(watch.id), true)
    await wait(80)
    const afterStop = batches.length
    fs.writeFileSync(path.join(root, 'docs', 'late.txt'), 'z')
    await wait(200)
    assert.equal(batches.length, afterStop, 'unsubscribed watch is silent')
    watchService.dispose()

    console.log('asset services check passed')
  } finally {
    database.db.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
