const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, dialog } = require('electron')
const serviceModule = require('../electron/services/darkline-web-service')

const root = path.join(__dirname, '..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function samplePdf() {
  const stream = 'BT /F1 18 Tf 72 700 Td (Darkline web check) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'ascii')
}

async function waitFor(fn, timeoutMs = 20000, intervalMs = 150) {
  const start = Date.now()
  for (;;) {
    const value = await fn().catch(() => null)
    if (value) return value
    if (Date.now() - start > timeoutMs) return null
    await sleep(intervalMs)
  }
}

async function main() {
  const packagedRoot = path.join(root, 'tmp-darkline-web-check')
  const resolved = serviceModule.resolveWebRoot({ resourcesPath: '', appRoot: root })
  assert.ok(resolved && fs.existsSync(path.join(resolved, 'index.html')), 'vendor/darkline-web 缺失，请运行 npm run fetch:darkline-web')
  assert.equal(serviceModule.resolveWebRoot({ resourcesPath: packagedRoot, appRoot: path.join(root, 'missing') }), '')
  const packagedBundle = path.join(packagedRoot, 'darkline-web')
  fs.mkdirSync(packagedBundle, { recursive: true })
  fs.writeFileSync(path.join(packagedBundle, 'index.html'), '<!doctype html>')
  assert.equal(serviceModule.resolveWebRoot({ resourcesPath: packagedRoot, appRoot: root }), packagedBundle)
  fs.rmSync(packagedRoot, { recursive: true, force: true })

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.ok(pkg.build.extraResources.some(item => item.from === 'vendor/darkline-web' && item.to === 'darkline-web'))
  assert.ok(pkg.scripts['fetch:darkline-web'])
  assert.ok(pkg.scripts['fetch:opencode'])

  await app.whenReady()
  const tmp = fs.mkdtempSync('/tmp/bong-dlwc-')
  const original = path.join(tmp, 'sample.pdf')
  const copy = path.join(tmp, 'sample-copy.pdf')
  fs.writeFileSync(original, samplePdf())
  const window = new BrowserWindow({ width: 1100, height: 760, show: true })
  await window.loadURL('data:text/html,<body style="margin:0"></body>')
  let messageResponse = 0
  dialog.showMessageBox = async () => ({ response: messageResponse })
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: copy })

  const service = new serviceModule.DarklineWebService({ getWindow: () => window, resourcesPath: '', appRoot: root })
  try {
    service.open({ projectId: 1, ref: { type: 'asset', assetId: 1 }, filePath: original, bounds: { x: 0, y: 0, width: 1000, height: 640 } })
    const contents = service.session.contents
    const title = await waitFor(async () => {
      const value = await contents.executeJavaScript('document.title')
      return /sample\.pdf/.test(value) ? value : ''
    })
    assert.ok(title && title.includes('sample.pdf'), `Darkline Web 未打开示例 PDF，标题：${title}`)

    const state = await contents.executeJavaScript(`({
      bridge: Boolean(window.__bongDarkline),
      client: Boolean(window.__bongDarklineClient),
      pwa: typeof window.__readerPwa,
      ocrBase: String(globalThis.__readerOcrBase || '')
    })`)
    assert.equal(state.bridge, true)
    assert.equal(state.client, true)
    assert.equal(state.pwa, 'object')
    assert.match(state.ocrBase, /^bong-darkline:\/\/app\/ocr-models\/$/)

    const assets = await contents.executeJavaScript(`(async () => ({
      wasm: await fetch(new URL('./ocr/ocr_bg.wasm', document.baseURI)).then(r => r.status + ':' + r.headers.get('content-type')),
      model: String(await fetch(new URL('./ocr-models/ff8cc3111288b0b1c2c364a5c9c0f4187278a701c9874718ce6eccbc00e76a8f/PP-OCRv6_tiny_det-fp16.onnx', document.baseURI)).then(r => r.status)),
      sw: String(await fetch(new URL('./sw.js', document.baseURI)).then(r => r.status)),
      traversal: String(await fetch(new URL('./..%2f..%2fpackage.json', document.baseURI)).then(r => r.status))
    }))()`)
    assert.equal(assets.wasm, '200:application/wasm')
    assert.equal(assets.model, '200')
    assert.equal(assets.sw, '404')
    assert.equal(assets.traversal, '403')

    messageResponse = 1
    const saveName = await contents.executeJavaScript(`(async () => {
      const handle = await window.showSaveFilePicker({ suggestedName: 'sample.pdf' })
      const writable = await handle.createWritable()
      await writable.write(new TextEncoder().encode('%PDF-1.7 copy'))
      await writable.close()
      return handle.name
    })()`)
    assert.equal(saveName, 'sample-copy.pdf')
    assert.equal(fs.readFileSync(copy, 'utf8'), '%PDF-1.7 copy')
    assert.match(fs.readFileSync(original).toString(), /^%PDF-/)

    messageResponse = 0
    await contents.executeJavaScript(`(async () => {
      const handle = await window.showSaveFilePicker({ suggestedName: 'sample.pdf' })
      const writable = await handle.createWritable()
      await writable.write(new TextEncoder().encode('%PDF-1.7 overwritten'))
      await writable.close()
    })()`)
    assert.equal(fs.readFileSync(original, 'utf8'), '%PDF-1.7 overwritten')

    const dirty = await contents.executeJavaScript(`(() => {
      window.__readerPwa = { setDirty(value) { this.value = value } }
      window.__readerPwa.setDirty(true)
      return window.__bongDarklineClient.isDirty()
    })()`)
    assert.equal(dirty, true)
    messageResponse = 0
    assert.deepEqual(await service.requestClose(), { closed: false })
    assert.ok(service.session, '取消关闭时应保留编辑器')
    await contents.executeJavaScript('window.__readerPwa.setDirty(false)')
    assert.deepEqual(await service.requestClose(), { closed: true })
    assert.equal(service.session, null)

    service.open({ projectId: 1, ref: { type: 'asset', assetId: 1 }, filePath: original, bounds: { x: 0, y: 0, width: 1000, height: 640 } })
    const session = service.session
    service.setBounds({ x: 10, y: 20, width: 500, height: 400 })
    assert.deepEqual(session.view.getBounds(), { x: 10, y: 20, width: 500, height: 400 })
    const chrome = await waitFor(() => session.contents.executeJavaScript(`(() => {
      if (!document.getElementById('bong-sidebar-mask')) return null
      const input = document.createElement('input')
      input.type = 'file'
      document.body.append(input)
      const click = new MouseEvent('click', { bubbles: true, cancelable: true })
      input.dispatchEvent(click)
      input.remove()
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array([1])], 'other.pdf', { type: 'application/pdf' }))
      const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })
      document.body.dispatchEvent(drop)
      return {
        header: Boolean(document.getElementById('bong-editor-header')),
        mask: Boolean(document.getElementById('bong-sidebar-mask')),
        crop: Boolean(document.getElementById('bong-crop-style')),
        notice: document.documentElement.classList.contains('notice'),
        fileClickBlocked: click.defaultPrevented,
        foreignDropBlocked: drop.defaultPrevented
      }
    })()`))
    assert.deepEqual(chrome, { header: false, mask: true, crop: true, notice: false, fileClickBlocked: true, foreignDropBlocked: true })
    const titleAfter = await waitFor(async () => {
      const value = await session.contents.executeJavaScript('document.title')
      return /sample\.pdf/.test(value) ? value : ''
    })
    assert.match(titleAfter, /sample\.pdf/, '拖入其他文件不应替换当前文档')
    await session.contents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
    const closedByEsc = await waitFor(async () => !service.session, 5000)
    assert.equal(closedByEsc, true, 'Esc 应关闭编辑器')
  } finally {
    service.dispose()
    if (!window.isDestroyed()) window.destroy()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  console.log('darkline web check passed')
}

main().then(() => app.quit()).catch(error => {
  console.error(error)
  app.exit(1)
})
