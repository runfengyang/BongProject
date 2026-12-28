const assert = require('node:assert/strict')
const { DatabaseService } = require('../electron/services/database-service')

function samplePdf(title, author) {
  // fetchPdf 拒绝小于 1KB 的文件，样例 PDF 用注释补足大小
  const stream = `BT /F1 24 Tf 72 720 Td (Sample) Tj ET\n% ${'p'.repeat(2048)}`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${title}) /Author (${author}) >>`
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
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

async function modelCheck() {
  const { normalizeWebUrl, createWebFile, normalizeWebHistory, updateWebHistory } = await import('../src/utils/web-tab.mjs')
  assert.equal(normalizeWebUrl(' example.com '), 'https://example.com/')
  assert.equal(normalizeWebUrl('http://localhost:3000/docs'), 'http://localhost:3000/docs')
  for (const url of ['javascript:alert(1)', 'file:///tmp/private', 'file:///tmp/bongproject-blobs-evil/x.pdf', 'data:text/html,hello', '', 'x'.repeat(4097)]) {
    assert.throws(() => normalizeWebUrl(url), /不支持|无效|过长|请输入/)
  }
  assert.equal(normalizeWebUrl('file:///tmp/bongproject-blobs/sample.pdf'), 'file:///tmp/bongproject-blobs/sample.pdf')
  const tempWebFile = createWebFile('file:///tmp/bongproject-blobs/sample.pdf')
  assert.equal(tempWebFile.type, 'web')
  assert.ok(tempWebFile.name.endsWith('.pdf'))

  const first = createWebFile('https://example.com/docs', 'web:first')
  assert.deepEqual(first, { type: 'web', key: 'web:first', name: 'example.com', kind: 'web', url: 'https://example.com/docs' })
  assert.match(createWebFile('https://example.com').key, /^web:/)
  let webHistory = updateWebHistory([], { url: first.url, title: 'First title', visit: true, now: 1000 })
  webHistory = updateWebHistory(webHistory, { url: first.url, title: 'First title', visit: true, now: 2000 })
  assert.equal(webHistory.length, 1)
  assert.equal(webHistory[0].visitCount, 2)
  assert.equal(webHistory[0].lastVisitedAt, 2000)
  webHistory = updateWebHistory(webHistory, { url: first.url, title: 'Renamed title', visit: false, now: 3000 })
  assert.equal(webHistory[0].visitCount, 2)
  assert.equal(webHistory[0].title, 'Renamed title')
  assert.equal(webHistory[0].lastVisitedAt, 2000)
  assert.equal(normalizeWebHistory([...webHistory, { url: 'javascript:alert(1)', title: 'bad' }]).length, 1)

  const db = new DatabaseService(':memory:')
  try {
    const project = db.saveProject({ name: 'Browser model', status: '进行中' })
    const input = {
      files: [
        { type: 'blank', key: 'blank:1' },
        { type: 'asset', assetId: 7, name: 'paper.pdf', kind: 'paper', path: 'paper.pdf' },
        { type: 'literature', itemId: 8, attachmentId: 2, key: 'literature:8:2', name: 'book-a.pdf', kind: 'pdf', path: 'book-a.pdf' },
        { type: 'literature', itemId: 8, attachmentId: 3, key: 'literature:8:3', name: 'book-b.pdf', kind: 'pdf', path: 'book-b.pdf' },
        first,
        { ...first, name: 'duplicate' },
        { type: 'web', key: 'web:bad', name: 'bad', url: 'javascript:alert(1)' }
      ],
      active: 'literature:8:3',
      bookmarks: [{ ...first, name: 'Saved title' }, { type: 'literature', itemId: 8, attachmentId: 3, key: 'literature:8:3', name: 'book-b.pdf', kind: 'pdf', path: 'book-b.pdf' }],
      webHistory,
      history: ['blank:1', 'literature:8:2', 'literature:8:3'],
      cursor: 2,
      scroll: {}
    }
    const saved = db.saveWorkbench(project.id, input)
    assert.equal(saved.files.length, 5)
    assert.equal(saved.files[0].type, 'blank')
    assert.equal(saved.files[1].assetId, 7)
    assert.equal(saved.files[2].key, 'literature:8:2')
    assert.equal(saved.files[2].attachmentId, 2)
    assert.equal(saved.files[3].key, 'literature:8:3')
    assert.equal(saved.files[3].attachmentId, 3)
    assert.equal(saved.files[4].url, first.url)
    assert.equal(saved.bookmarks[0].name, 'Saved title')
    assert.equal(saved.bookmarks[1].attachmentId, 3)
    assert.deepEqual(saved.history, ['blank:1', 'literature:8:2', 'literature:8:3'])
    assert.equal(saved.webHistory[0].title, 'Renamed title')
    assert.equal(saved.webHistory[0].visitCount, 2)
    assert.equal(db.getWorkbench(project.id).active, 'literature:8:3')
    assert.equal(db.getWorkbench(project.id).webHistory[0].url, first.url)
  } finally {
    db.db.close()
  }
  console.log('browser model check passed')
}

async function chromiumCheck() {
  const fs = require('node:fs')
  const http = require('node:http')
  const os = require('node:os')
  const path = require('node:path')
  const { app, BrowserWindow, dialog, webContents } = require('electron')
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-browser-view-'))
  app.setPath('userData', userData)
  await app.whenReady()
  const { BrowserService } = require('../electron/services/browser-service')
  const requests = []
  const pdfBytes = samplePdf('Browser Check Paper', 'Ada Lovelace')
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, userAgent: request.headers['user-agent'] || '' })
    if (request.url === '/paper.pdf' || request.url === '/view?id=1') {
      response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdfBytes.length })
      response.end(pdfBytes)
    } else if (request.url === '/download') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="browser-check.txt"' })
      response.end('browser download check')
    } else if (request.url === '/one') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'browser_check=present; Path=/' })
      response.end('<title>First page</title><h1>First</h1>')
    } else if (request.url === '/two') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<title>Second page</title><h1>Second</h1>')
    } else if (request.url === '/popup') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<title>Popup source</title><a id="open" href="/two" target="_blank">open</a>')
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<title>Browser check</title><h1>Check</h1>')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const states = []
  const opened = []
  const notices = []
  let window
  let service
  try {
    window = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } })
    await window.loadURL('about:blank')
    service = new BrowserService({
      window,
      onState: (projectId, key, state) => states.push({ projectId, key, ...state }),
      onOpenTab: (projectId, url, scope) => opened.push({ projectId, url, scope }),
      onNotice: message => notices.push(message)
    })
    const waitFor = async predicate => {
      const deadline = Date.now() + 8000
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error(`等待浏览器状态超时：${JSON.stringify(states.at(-1) || null)}`)
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
    const current = key => states.findLast(state => state.key === key) || {}
    const shown = { projectId: 1, key: 'web:first', bounds: { x: 0, y: 0, width: 800, height: 600 } }
    await service.show({ ...shown, url: `${origin}/one`, scope: 'clone' })
    await waitFor(() => current('web:first').title === 'First page' && !current('web:first').loading)
    assert.equal(current('web:first').url, `${origin}/one`)
    await service.navigate({ ...shown, url: `${origin}/two` })
    await waitFor(() => current('web:first').title === 'Second page' && !current('web:first').loading)
    assert.equal(current('web:first').canBack, true)
    await service.action({ ...shown, action: 'back' })
    await waitFor(() => current('web:first').title === 'First page' && !current('web:first').loading)
    assert.equal(current('web:first').canForward, true)
    await service.action({ ...shown, action: 'forward' })
    await waitFor(() => current('web:first').title === 'Second page' && !current('web:first').loading)

    await service.navigate({ ...shown, url: `${origin}/popup` })
    await waitFor(() => current('web:first').title === 'Popup source' && !current('web:first').loading)
    const popupContents = webContents.getAllWebContents().find(contents => contents.getURL() === `${origin}/popup`)
    assert.ok(popupContents)
    await popupContents.executeJavaScript("document.querySelector('#open').click()")
    await waitFor(() => opened.length === 1)
    assert.deepEqual(opened[0], { projectId: 1, url: `${origin}/two`, scope: 'clone' })

    // about:blank 弹窗（先开空窗再跳转，常见登录/SSO/新页按钮）：必须转成一个工作台新标签，且不残留隐藏窗口。
    const beforeBlankNav = opened.length
    const blankHandle = await popupContents.executeJavaScript(`(() => {
      const w = window.open('about:blank', '_blank')
      if (!w) return 'no-handle'
      setTimeout(() => { w.location.href = '${origin}/two' }, 60)
      return 'started'
    })()`, true)
    assert.equal(blankHandle, 'started')
    await waitFor(() => opened.length === beforeBlankNav + 1)
    assert.equal(opened.at(-1).url, `${origin}/two`)
    assert.equal(opened.at(-1).scope, 'clone')
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(BrowserWindow.getAllWindows().filter(item => item !== window).length, 0, 'about:blank popup BrowserWindow should be closed after adopting URL')

    // window.open() 空参 + document.write 写 HTML：落盘为受管临时 HTML 并用新标签打开。
    const beforeWrite = opened.length
    const writeHandle = await popupContents.executeJavaScript(`(() => {
      const w = window.open()
      if (!w) return 'no-handle'
      setTimeout(() => {
        w.document.open()
        w.document.write('<!doctype html><html><head><title>Written Popup</title></head><body><h1>WrittenBodyMarker</h1></body></html>')
        w.document.close()
      }, 60)
      return 'started'
    })()`, true)
    assert.equal(writeHandle, 'started')
    await waitFor(() => opened.length === beforeWrite + 1)
    const writtenUrl = opened.at(-1).url
    assert.ok(writtenUrl.startsWith('file:') && writtenUrl.includes('/bongproject-blobs/'), `written popup should open as managed temp file URL, got ${writtenUrl}`)
    const { fileURLToPath } = require('node:url')
    const writtenPath = fileURLToPath(writtenUrl)
    assert.ok(fs.existsSync(writtenPath) && fs.readFileSync(writtenPath, 'utf8').includes('WrittenBodyMarker'), 'written popup temp HTML should contain document.write content')
    await service.show({ ...shown, key: 'web:written-check', url: writtenUrl })
    await waitFor(() => states.some(state => state.key === 'web:written-check' && state.url === writtenUrl))

    // blob: PDF 新标签：抓取当前会话 blob 字节落盘为 .pdf 临时文件并打开工作台标签。
    const beforeBlob = opened.length
    const blobBytesBase64 = pdfBytes.toString('base64')
    await popupContents.executeJavaScript(`(async () => {
      const bin = atob(${JSON.stringify(blobBytesBase64)})
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
      window.open(blobUrl, '_blank')
      return blobUrl
    })()`, true)
    await waitFor(() => opened.length === beforeBlob + 1)
    const blobUrl = opened.at(-1).url
    assert.ok(blobUrl.startsWith('file:') && blobUrl.endsWith('.pdf') && blobUrl.includes('/bongproject-blobs/'), `blob: popup should become managed temp PDF URL, got ${blobUrl}`)
    assert.equal(fs.readFileSync(fileURLToPath(blobUrl)).subarray(0, 5).toString(), '%PDF-')
    await service.show({ ...shown, key: 'web:blob-check', url: blobUrl })
    await waitFor(() => states.some(state => state.key === 'web:blob-check' && state.url === blobUrl))

    // 通过网页链接打开 PDF：.pdf 结尾与不带扩展名的 PDF 查看器链接都要能识别元数据并取到 PDF 附件。
    await service.navigate({ ...shown, url: `${origin}/paper.pdf` })
    await waitFor(() => current('web:first').url === `${origin}/paper.pdf` && !current('web:first').loading)
    const pdfMeta = await service.captureLiterature(1, 'web:first')
    assert.equal(pdfMeta.title, 'Browser Check Paper')
    assert.equal(pdfMeta.authors, 'Ada Lovelace')
    assert.equal(pdfMeta.isPdf, true)
    assert.equal(pdfMeta.pdfUrl, `${origin}/paper.pdf`)
    assert.equal(pdfMeta.pdfName, 'paper.pdf')
    const pdfFile = await service.fetchPdf(1, 'web:first', pdfMeta.pdfUrl)
    assert.ok(pdfFile?.path && fs.existsSync(pdfFile.path))
    assert.equal(fs.readFileSync(pdfFile.path).subarray(0, 5).toString(), '%PDF-')

    await service.navigate({ ...shown, url: `${origin}/view?id=1` })
    await waitFor(() => current('web:first').url === `${origin}/view?id=1` && !current('web:first').loading)
    const viewerMeta = await service.captureLiterature(1, 'web:first')
    assert.equal(viewerMeta.title, 'Browser Check Paper', '不带 .pdf 的链接应从 PDF 元数据取标题')
    assert.equal(viewerMeta.authors, 'Ada Lovelace')
    assert.equal(viewerMeta.isPdf, true)
    assert.equal(viewerMeta.pdfUrl, `${origin}/view?id=1`)
    assert.equal(viewerMeta.pdfName, 'Browser Check Paper.pdf')
    const viewerPdf = await service.fetchPdf(1, 'web:first', viewerMeta.pdfUrl)
    assert.ok(viewerPdf?.path && fs.existsSync(viewerPdf.path), '不带扩展名的 PDF 链接也应能取到 PDF 文件')

    await service.navigate({ ...shown, url: `${origin}/check` })
    await waitFor(() => current('web:first').url === `${origin}/check` && !current('web:first').loading)
    const page = webContents.getAllWebContents().find(contents => contents.getURL() === `${origin}/check`)
    assert.ok(page)
    const capabilities = await page.executeJavaScript('({ua:navigator.userAgent,api:typeof window.electronAPI,node:typeof process,cookie:document.cookie})')
    assert.match(capabilities.ua, new RegExp(`Chrome/${process.versions.chrome.split('.')[0]}\\.0\\.0\\.0`))
    assert.doesNotMatch(capabilities.ua, /Electron|BongProject/)
    assert.equal(capabilities.api, 'undefined')
    assert.equal(capabilities.node, 'undefined')
    assert.match(capabilities.cookie, /browser_check=present/)
    assert.ok(requests.some(request => request.userAgent.includes(`Chrome/${process.versions.chrome.split('.')[0]}.0.0.0`) && !/Electron|BongProject/.test(request.userAgent)))
    await assert.rejects(service.show({ ...shown, key: 'web:bad', url: 'file:///etc/passwd' }), /不支持/)
    await assert.rejects(service.show({ ...shown, key: 'web:bad', url: 'javascript:alert(1)' }), /不支持/)

    const downloadPath = path.join(userData, 'download-check.txt')
    const originalSaveDialog = dialog.showSaveDialogSync
    dialog.showSaveDialogSync = () => downloadPath
    try {
      page.downloadURL(`${origin}/download`)
      await waitFor(() => notices.some(message => message.includes('下载已保存到')))
      assert.equal(fs.readFileSync(downloadPath, 'utf8'), 'browser download check')
    } finally {
      dialog.showSaveDialogSync = originalSaveDialog
    }

    const stale = page
    service.close({ projectId: 1, key: 'web:first' })
    await waitFor(() => stale.isDestroyed())
    service.close({ projectId: 1, key: 'web:written-check' })
    service.close({ projectId: 1, key: 'web:blob-check' })
    await waitFor(() => !fs.existsSync(writtenPath) && !fs.existsSync(fileURLToPath(blobUrl)))
    const count = states.length
    stale.emit('page-title-updated', {}, 'Stale title')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(states.length, count)
    assert.equal(states.some(state => state.title === 'Stale title'), false)
    console.log('browser chromium check passed')
  } finally {
    service?.dispose()
    if (window && !window.isDestroyed()) window.destroy()
    await new Promise(resolve => server.close(resolve))
    app.quit()
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

async function main() {
  if (process.argv.includes('--model')) return modelCheck()
  return chromiumCheck()
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
  const { app } = require('electron')
  if (app?.quit) app.quit()
})
