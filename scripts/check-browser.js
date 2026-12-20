const assert = require('node:assert/strict')
const { DatabaseService } = require('../electron/services/database-service')

async function modelCheck() {
  const { normalizeWebUrl, createWebFile, normalizeWebHistory, updateWebHistory } = await import('../src/utils/web-tab.mjs')
  assert.equal(normalizeWebUrl(' example.com '), 'https://example.com/')
  assert.equal(normalizeWebUrl('http://localhost:3000/docs'), 'http://localhost:3000/docs')
  for (const url of ['javascript:alert(1)', 'file:///tmp/private', 'data:text/html,hello', '', 'x'.repeat(4097)]) {
    assert.throws(() => normalizeWebUrl(url), /不支持|无效|过长|请输入/)
  }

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
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, userAgent: request.headers['user-agent'] || '' })
    if (request.url === '/download') {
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

    await service.navigate({ ...shown, url: `${origin}/check` })
    await waitFor(() => current('web:first').url === `${origin}/check` && !current('web:first').loading)
    const page = webContents.getAllWebContents().find(contents => contents.getURL() === `${origin}/check`)
    assert.ok(page)
    const capabilities = await page.executeJavaScript('({ua:navigator.userAgent,api:typeof window.electronAPI,node:typeof process,cookie:document.cookie})')
    assert.match(capabilities.ua, new RegExp(`Chrome/${process.versions.chrome.replaceAll('.', '\\.')}`))
    assert.doesNotMatch(capabilities.ua, /Electron|BongProject/)
    assert.equal(capabilities.api, 'undefined')
    assert.equal(capabilities.node, 'undefined')
    assert.match(capabilities.cookie, /browser_check=present/)
    assert.ok(requests.some(request => request.userAgent.includes(`Chrome/${process.versions.chrome}`) && !/Electron|BongProject/.test(request.userAgent)))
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
