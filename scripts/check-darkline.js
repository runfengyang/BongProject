const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const service = require('../electron/services/darkline-service')

const root = path.join(__dirname, '..')
const tmp = fs.mkdtempSync('/tmp/bong-dl-')
const original = path.join(tmp, 'paper.pdf')
const copy = path.join(tmp, 'note.txt')

function fakeDialog(choice, savePath) {
  return {
    calls: [],
    async showMessageBox(options) { this.calls.push(['box', options]); return { response: choice } },
    async showSaveDialog(options) { this.calls.push(['save', options]); return { canceled: !savePath, filePath: savePath } }
  }
}

;(async () => {
  const realBinary = service.resolveBinary({ resourcesPath: '', appRoot: root })
  assert.ok(realBinary && fs.existsSync(realBinary), 'vendor/darkline/Darkline.app should be fetched')
  assert.equal(service.resolveBinary({ resourcesPath: path.join(tmp, 'none'), appRoot: path.join(tmp, 'none') }), '')
  const packaged = path.join(tmp, 'resources')
  const packagedBinary = path.join(packaged, 'darkline', 'Darkline.app', 'Contents', 'MacOS', 'Darkline')
  fs.mkdirSync(path.dirname(packagedBinary), { recursive: true })
  fs.writeFileSync(packagedBinary, '')
  fs.chmodSync(packagedBinary, 0o755)
  assert.equal(service.resolveBinary({ resourcesPath: packaged, appRoot: '' }), packagedBinary)

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.ok(pkg.build.extraResources.some(item => item.from === 'vendor/darkline' && item.to === 'darkline'))

  fs.writeFileSync(original, 'original-pdf')
  const working = await service.prepareWorkingCopy(original, path.join(tmp, 'work'))
  assert.equal(fs.readFileSync(working, 'utf8'), 'original-pdf')
  assert.notEqual(working, original)

  const rootDir = path.join(tmp, 'root')
  fs.mkdirSync(path.join(rootDir, 'state', 'anomaly.darkline'), { recursive: true })
  fs.writeFileSync(path.join(rootDir, 'state', 'anomaly.darkline', 'session.json'), '{}')
  service.clearSession(rootDir)
  assert.equal(fs.existsSync(path.join(rootDir, 'state', 'anomaly.darkline', 'session.json')), false)

  const rootPath = service.darklineRoot(path.join(tmp, 'userdata'))
  assert.equal(rootPath, path.join(tmp, 'userdata', 'dl'))
  assert.ok(Buffer.byteLength(path.join(rootPath, 'cache', 'anomaly.darkline', 'agents', 'mcp.sock')) < 104)
  assert.throws(() => service.darklineRoot(path.join(tmp, 'x'.repeat(60))), /路径过长/)

  const prefRoot = path.join(tmp, 'pref-root')
  const settings = service.ensureAgentPref(prefRoot)
  assert.equal(settings, path.join(prefRoot, 'config', 'anomaly.darkline', 'settings.toml'))
  assert.match(fs.readFileSync(settings, 'utf8'), /agents\.local = true/)
  fs.writeFileSync(settings, '# keep me\nversion = 1\n')
  service.ensureAgentPref(prefRoot)
  service.ensureAgentPref(prefRoot)
  const settingsText = fs.readFileSync(settings, 'utf8')
  assert.match(settingsText, /# keep me/)
  assert.equal(settingsText.match(/agents\.local = true/g).length, 1)

  let unchanged = await service.finishEdit({ original, workingCopy: working, dialog: fakeDialog(0), binary: 'x', root: rootDir, tempDir: tmp, launchFile: async () => {} })
  assert.deepEqual(unchanged, { changed: false })

  const edit = target => async () => fs.writeFileSync(target, 'edited-pdf')
  const overwrite = await service.finishEdit({ original, workingCopy: working, dialog: fakeDialog(0), binary: 'x', root: rootDir, tempDir: tmp, launchFile: edit(working) })
  assert.deepEqual(overwrite, { changed: true, saved: original, replaced: true })
  assert.equal(fs.readFileSync(original, 'utf8'), 'edited-pdf')

  fs.writeFileSync(working, 'edited-again')
  const savePath = path.join(tmp, 'copy-out.pdf')
  const saveAs = await service.finishEdit({ original, workingCopy: working, dialog: fakeDialog(1, savePath), binary: 'x', root: rootDir, tempDir: tmp, launchFile: async () => {} })
  assert.deepEqual(saveAs, { changed: true, saved: savePath, replaced: false })
  assert.equal(fs.readFileSync(savePath, 'utf8'), 'edited-again')
  assert.equal(fs.readFileSync(original, 'utf8'), 'edited-pdf')

  const discard = await service.finishEdit({ original, workingCopy: working, dialog: fakeDialog(2), binary: 'x', root: rootDir, tempDir: tmp, launchFile: async () => {} })
  assert.deepEqual(discard, { changed: false, discarded: true })

  await assert.rejects(() => service.finishEdit({ original, workingCopy: working, dialog: fakeDialog(1, original), binary: 'x', root: rootDir, tempDir: tmp, launchFile: async () => {} }), /不能覆盖原文件/)

  fs.writeFileSync(original, 'fresh')
  const userData = path.join(tmp, 'userdata')
  let launched = null
  const result = await service.editPdf({
    original,
    userData,
    binary: 'x',
    dialog: fakeDialog(0),
    launchFile: async (bin, file) => { launched = file; assert.notEqual(file, original); fs.writeFileSync(file, 'via-edit') }
  })
  assert.equal(result.replaced, true)
  assert.equal(fs.readFileSync(original, 'utf8'), 'via-edit')
  assert.ok(launched && !fs.existsSync(launched), 'working copy should be cleaned up')

  fs.writeFileSync(copy, 'not a pdf')
  await assert.rejects(() => service.editPdf({ original: copy, userData, binary: 'x' }), /不是 PDF/)
  console.log('darkline check passed')
})().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})
