const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { protocol, ipcMain, WebContentsView, dialog } = require('electron')

const SCHEME = 'bong-darkline'
const HOST = 'app'
const ORIGIN = `${SCHEME}://${HOST}`
const PRELOAD = path.join(__dirname, '..', 'darkline-web-preload.js')
const BRIDGE = path.join(__dirname, '..', 'darkline-web-bridge.js')
const INDEX_BRIDGE_TAG = '<script src="./bong-bridge.js"></script>\n'
// Darkline 顶部标签栏高度（macOS TITLEBAR_H = 36 加 8 的内边距，实际行高 44pt）。
const TAB_BAR_H = 44

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.brotli': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8'
}

let schemeRegistered = false
let protocolRegistered = false
let ipcRegistered = false
let activeService = null

function registerScheme() {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } }
  ])
}

function resolveWebRoot(options = {}) {
  const candidates = [
    path.join(options.resourcesPath || '', 'darkline-web'),
    path.join(options.appRoot || '', 'vendor', 'darkline-web')
  ]
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'index.html'))) return dir
  }
  return ''
}

function contentType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
}

function normalizeBounds(input = {}) {
  const number = value => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0
  return {
    x: Math.max(0, number(input.x)),
    y: Math.max(0, number(input.y)),
    width: Math.max(0, number(input.width)),
    height: Math.max(0, number(input.height))
  }
}

function registerIpc() {
  if (ipcRegistered) return
  ipcRegistered = true
  const current = event => {
    const service = activeService
    if (!service || !service.session || event.sender !== service.session.contents) throw new Error('请求来源无效')
    return service
  }
  ipcMain.handle('darkline-web:initialDocument', event => current(event).initialDocument())
  ipcMain.handle('darkline-web:pickSaveTarget', (event, payload) => current(event).pickSaveTarget(payload || {}))
  ipcMain.handle('darkline-web:writeTarget', (event, id, data) => current(event).writeTarget(id, data))
  ipcMain.handle('darkline-web:readTarget', (event, id) => current(event).readTarget(id))
  ipcMain.handle('darkline-web:requestClose', event => {
    const service = activeService
    if (!service || !service.session || event.sender !== service.session.contents) throw new Error('请求来源无效')
    return service.requestClose()
  })
}

registerScheme()

class DarklineWebService {
  constructor(options = {}) {
    this.getWindow = options.getWindow || (() => null)
    this.resourcesPath = options.resourcesPath || ''
    this.appRoot = options.appRoot || path.join(__dirname, '..', '..')
    this.webRoot = resolveWebRoot({ resourcesPath: this.resourcesPath, appRoot: this.appRoot })
    this.session = null
    this.indexHtml = ''
    activeService = this
    registerIpc()
    this.registerProtocol()
  }

  registerProtocol() {
    if (protocolRegistered) return
    protocolRegistered = true
    protocol.handle(SCHEME, request => this.handleRequest(request))
  }

  async handleRequest(request) {
    const method = String(request.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return new Response('method not allowed', { status: 405 })
    let pathname = ''
    try { pathname = decodeURIComponent(new URL(request.url).pathname) } catch { return new Response('bad request', { status: 400 }) }
    let relative = pathname.replace(/^\/+/, '') || 'index.html'
    if (relative === 'sw.js') return new Response('', { status: 404 })
    if (relative === 'bong-bridge.js') {
      try {
        const bridge = await fsp.readFile(BRIDGE)
        return new Response(bridge, { status: 200, headers: { 'content-type': MIME_TYPES['.js'], 'cache-control': 'no-cache' } })
      } catch {
        return new Response('not found', { status: 404 })
      }
    }
    if (!this.webRoot) return new Response('Darkline Web 资源未安装', { status: 404 })
    if (relative === 'index.html') {
      if (!this.indexHtml) {
        const raw = await fsp.readFile(path.join(this.webRoot, 'index.html'), 'utf8')
        const tag = '<script type="module" src="./pwa.js"></script>'
        this.indexHtml = raw.includes(tag) ? raw.replace(tag, `${INDEX_BRIDGE_TAG}${tag}`) : raw.replace('</head>', `${INDEX_BRIDGE_TAG}</head>`)
      }
      return new Response(this.indexHtml, { status: 200, headers: { 'content-type': MIME_TYPES['.html'], 'cache-control': 'no-cache' } })
    }
    const root = path.resolve(this.webRoot)
    const filePath = path.resolve(root, relative)
    if (filePath !== root && !filePath.startsWith(root + path.sep)) return new Response('forbidden', { status: 403 })
    try {
      const buffer = await fsp.readFile(filePath)
      return new Response(buffer, { status: 200, headers: { 'content-type': contentType(filePath), 'cache-control': 'no-cache' } })
    } catch {
      return new Response('not found', { status: 404 })
    }
  }

  open({ projectId, ref, filePath, bounds }) {
    if (!this.webRoot) throw new Error('Darkline Web 尚未打包：请先运行 npm run fetch:darkline-web')
    const window = this.getWindow()
    if (!window || window.isDestroyed()) throw new Error('工作台窗口不可用')
    if (path.extname(filePath).toLowerCase() !== '.pdf') throw new Error('该文件不是 PDF')
    this.destroy()
    const bytes = fs.readFileSync(filePath)
    const view = new WebContentsView({
      webPreferences: {
        preload: PRELOAD,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false
      }
    })
    view.setBackgroundColor('#fbfbfa')
    const contents = view.webContents
    const session = {
      view,
      contents,
      projectId: Number(projectId),
      ref,
      originalPath: filePath,
      name: path.basename(filePath),
      bytes,
      targets: new Map(),
      bounds: { x: 0, y: 0, width: 0, height: 0 }
    }
    this.session = session
    window.contentView.addChildView(view)
    this.setBounds(bounds)
    contents.once('destroyed', () => {
      if (this.session === session) this.session = null
    })
    contents.loadURL(`${ORIGIN}/index.html`).catch(() => {})
    return { name: session.name }
  }

  initialDocument() {
    const session = this.session
    if (!session) return null
    return { name: session.name, data: new Uint8Array(session.bytes) }
  }

  setBounds(bounds) {
    const session = this.session
    if (!session) return false
    const rect = normalizeBounds(bounds)
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      const [width, height] = window.getContentSize()
      rect.width = Math.min(rect.width, Math.max(0, width - rect.x))
      rect.height = Math.min(rect.height, Math.max(0, height - rect.y))
    }
    session.bounds = rect
    // 视图向上偏移 TAB_BAR_H 并相应加高：Rune 拉起的整窗画布由窗口裁掉顶部标签栏，
    // 底部多出的 TAB_BAR_H 恰好由页脚占位，页面内容区与可见区域完全对齐。
    const viewRect = { x: rect.x, y: rect.y - TAB_BAR_H, width: rect.width, height: rect.height + TAB_BAR_H }
    session.view.setBounds(viewRect)
    session.view.setVisible(rect.width > 0 && rect.height > 0)
    return true
  }

  async pickSaveTarget(payload = {}) {
    const session = this.session
    if (!session) return { cancelled: true }
    const window = this.getWindow()
    const options = {
      type: 'question',
      title: '保存修改',
      message: `「${session.name}」已被修改`,
      detail: '覆盖原文件会立即写回项目中的 PDF；也可以另存为新的副本。',
      buttons: ['覆盖原文件', '另存为副本…', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    }
    const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
    if (response === 2) return { cancelled: true }
    let targetPath = session.originalPath
    if (response === 1) {
      const base = path.basename(session.originalPath, path.extname(session.originalPath))
      const saveOptions = {
        title: '另存编辑后的 PDF',
        defaultPath: path.join(path.dirname(session.originalPath), `${base}-edited.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      }
      const { canceled, filePath } = window && !window.isDestroyed() ? await dialog.showSaveDialog(window, saveOptions) : await dialog.showSaveDialog(saveOptions)
      if (canceled || !filePath) return { cancelled: true }
      targetPath = /\.pdf$/i.test(filePath) ? filePath : `${filePath}.pdf`
    }
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const name = path.basename(targetPath)
    const replaced = path.resolve(targetPath) === path.resolve(session.originalPath)
    session.targets.set(id, { targetPath, name, replaced })
    return { id, name }
  }

  async writeTarget(id, data) {
    const session = this.session
    if (!session) throw new Error('PDF 编辑器已关闭')
    const target = session.targets.get(String(id))
    if (!target) throw new Error('保存目标已失效')
    const buffer = Buffer.from(data)
    await fsp.writeFile(target.targetPath, buffer)
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send('darkline-web:saved', {
        projectId: session.projectId,
        ref: session.ref,
        path: target.targetPath,
        name: target.name,
        replaced: target.replaced,
        bytes: buffer.length
      })
    }
    return { path: target.targetPath, name: target.name, replaced: target.replaced, bytes: buffer.length }
  }

  async readTarget(id) {
    const session = this.session
    const target = session && session.targets.get(String(id))
    if (!target) return null
    try { return new Uint8Array(await fsp.readFile(target.targetPath)) } catch { return null }
  }

  async requestClose() {
    const session = this.session
    if (!session) return { closed: true }
    let dirty = false
    try { dirty = Boolean(await session.contents.executeJavaScript('window.__bongDarklineClient && window.__bongDarklineClient.isDirty()')) } catch { dirty = false }
    if (dirty) {
      const window = this.getWindow()
      const options = {
        type: 'question',
        title: '关闭 PDF 编辑器',
        message: `「${session.name}」有未保存的修改`,
        detail: '关闭后这些修改会丢失。',
        buttons: ['继续编辑', '放弃修改并关闭'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      }
      const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
      if (response !== 1) return { closed: false }
    }
    this.destroy()
    const mainWindow = this.getWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('darkline-web:closed')
    return { closed: true }
  }

  destroy() {
    const session = this.session
    if (!session) return
    this.session = null
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      try { window.contentView.removeChildView(session.view) } catch { /* view already detached */ }
    }
    if (!session.contents.isDestroyed()) {
      try { session.view.webContents.destroy() } catch { /* ignore */ }
    }
  }

  dispose() {
    this.destroy()
    if (activeService === this) activeService = null
  }
}

module.exports = { DarklineWebService, resolveWebRoot, normalizeBounds, SCHEME, ORIGIN }
