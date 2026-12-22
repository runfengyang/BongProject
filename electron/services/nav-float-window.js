const { BrowserWindow, ipcMain, screen } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const MARGIN = 4
const DEFAULT_WIDTH = 68
const DEFAULT_HEIGHT = 58
// focusable: false 的透明子窗口在 macOS 上收不到 mousemove，CSS :hover 不会随光标更新；
// 菜单打开期间改由主进程轮询屏幕光标位置，把命中的菜单项序号发给子窗口高亮。
const HOVER_POLL_MS = 30

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// 浮动项目按钮：独立的透明子窗口，层级在 BrowserService 的原生 WebContentsView 之上，
// 所以可以盖在网页上任意摆放、拖动。位置按主窗口内容区的比例保存（userData/nav-float.json）。
class NavFloatWindow {
  constructor({ mainWindow, userDataDir, htmlPath, preloadPath }) {
    this.menuOpen = false
    this.menuSize = null
    this.menuItems = []
    this.menuOrigin = { x: 0, y: 0 }
    this.hoverIndex = -2
    this.hoverTimer = null
    this.buttonBounds = null
    this.mainWindow = mainWindow
    this.file = path.join(userDataDir, 'nav-float.json')
    this.htmlPath = htmlPath
    this.preloadPath = preloadPath
    this.win = null
    this.loaded = false
    this.size = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }
    this.ratio = this.readRatio()
    this.state = { visible: false, running: false, accent: '#2e6e8e', errorCount: 0, doneCount: 0, active: false, title: '' }
    this.handlers = null
    this.mainMinimized = false
    this.layoutListener = () => this.layout()
    this.minimizeListener = () => {
      this.mainMinimized = true
      this.closeMenu()
      const win = this.win
      if (win && !win.isDestroyed() && win.isVisible()) win.hide()
    }
    this.restoreListener = () => {
      this.mainMinimized = false
      const main = this.mainWindow
      if (!main || main.isDestroyed()) return
      this.layout()
      const win = this.win
      if (this.state.visible && win && !win.isDestroyed() && this.loaded && !win.isVisible()) win.showInactive()
    }
    mainWindow.on('resize', this.layoutListener)
    mainWindow.on('move', this.layoutListener)
    mainWindow.on('enter-full-screen', this.layoutListener)
    mainWindow.on('leave-full-screen', this.layoutListener)
    mainWindow.on('minimize', this.minimizeListener)
    mainWindow.on('restore', this.restoreListener)
    mainWindow.on('show', () => {
      this.layout()
      const win = this.win
      if (this.state.visible && win && !win.isDestroyed() && this.loaded && !this.mainMinimized && !win.isVisible()) win.showInactive()
    })
    mainWindow.on('closed', () => this.destroy())
    this.registerIpc()
  }

  readRatio() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (raw && Number.isFinite(Number(raw.rx)) && Number.isFinite(Number(raw.ry))) {
        return { rx: clamp(Number(raw.rx), 0, 1), ry: clamp(Number(raw.ry), 0, 1) }
      }
    } catch { /* 首次运行或文件损坏时使用默认位置 */ }
    return null
  }

  persistRatio() {
    if (!this.ratio) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.ratio))
    } catch { /* 写入失败不影响本次会话位置 */ }
  }

  registerIpc() {
    const valid = sender => Boolean(this.win && !this.win.isDestroyed() && sender === this.win.webContents)
    this.handlers = {
      'nav-float:resize': (event, size) => {
        if (!valid(event.sender) || !size) return
        const width = Math.max(1, Math.round(Number(size.width) || 0))
        const height = Math.max(1, Math.round(Number(size.height) || 0))
        if (!width || !height || (width === this.size.width && height === this.size.height)) return
        this.size = { width, height }
        this.layout()
      },
      'nav-float:dragMove': (event, pos) => {
        if (!valid(event.sender) || !pos) return
        const screenX = Number(pos.screenX)
        const screenY = Number(pos.screenY)
        if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return
        const main = this.mainWindow
        if (!main || main.isDestroyed()) return
        const content = main.getContentBounds()
        const width = this.size.width
        const height = this.size.height
        const minX = content.x + MARGIN
        const minY = content.y + MARGIN
        const maxX = Math.max(minX, content.x + content.width - width - MARGIN)
        const maxY = Math.max(minY, content.y + content.height - height - MARGIN)
        const x = Math.round(clamp(screenX - (Number(pos.offsetX) || 0), minX, maxX))
        const y = Math.round(clamp(screenY - (Number(pos.offsetY) || 0), minY, maxY))
        if (!this.win || this.win.isDestroyed()) return
        this.win.setBounds({ x, y, width, height })
        this.ratio = {
          rx: clamp((x - content.x) / Math.max(1, content.width), 0, 1),
          ry: clamp((y - content.y) / Math.max(1, content.height), 0, 1)
        }
      },
      'nav-float:dragEnd': event => {
        if (!valid(event.sender)) return
        this.persistRatio()
      },
      'nav-float:click': event => {
        if (!valid(event.sender)) return
        const main = this.mainWindow
        if (main && !main.isDestroyed()) main.webContents.send('app:nav-float-click')
      },
      'nav-float:contextmenu': () => {
        if (this.win && !this.win.isDestroyed() && this.loaded) this.win.webContents.send('nav-float:menuMode', { open: true })
      },
      'nav-float:menuOpen': (event, size) => {
        if (!valid(event.sender)) return
        this.openMenu(size || {})
      },
      'nav-float:menuAction': (event, payload) => {
        if (!valid(event.sender)) return
        this.closeMenu()
        const main = this.mainWindow
        if (main && !main.isDestroyed()) main.webContents.send('app:nav-float-action', payload || {})
      }
    }
    for (const [channel, handler] of Object.entries(this.handlers)) ipcMain.on(channel, handler)
  }

  // 右键菜单渲染在同一透明子窗口里（DOM 菜单，样式与原来的 .bp-cmenu 一致）。
  // 菜单打开时按钮保持可见：窗口临时扩大到「按钮 + 菜单」的并集，再把各自的偏移发给子窗口。
  openMenu(size) {
    const win = this.win
    const main = this.mainWindow
    if (!win || win.isDestroyed() || !main || main.isDestroyed() || !this.loaded || this.mainMinimized) return
    const menuWidth = Math.max(80, Math.round(Number(size?.width) || 128))
    const menuHeight = Math.max(24, Math.round(Number(size?.height) || 40))
    if (!this.menuOpen) this.buttonBounds = { ...win.getBounds() }
    const button = this.buttonBounds
    if (!button) return
    const content = main.getContentBounds()
    const pad = 20
    const inset = 10
    const vis = { x: button.x + inset, y: button.y + inset, w: button.width - inset * 2, h: button.height - inset * 2 }
    let menuX = vis.x + vis.w - 14
    let menuY = vis.y + vis.h - 6
    menuX = Math.round(clamp(menuX, content.x + pad, Math.max(content.x + pad, content.x + content.width - menuWidth - pad)))
    menuY = Math.round(clamp(menuY, content.y + pad, Math.max(content.y + pad, content.y + content.height - menuHeight - pad)))
    const left = Math.round(Math.min(vis.x, menuX) - pad)
    const top = Math.round(Math.min(vis.y, menuY) - pad)
    const right = Math.round(Math.max(vis.x + vis.w, menuX + menuWidth) + pad)
    const bottom = Math.round(Math.max(vis.y + vis.h, menuY + menuHeight) + pad)
    const width = right - left
    const height = bottom - top
    this.menuOpen = true
    this.menuSize = { width, height }
    this.menuOrigin = { x: Math.round(menuX - left), y: Math.round(menuY - top) }
    this.menuItems = Array.isArray(size?.items)
      ? size.items.map(item => ({
        x: Number(item?.x) || 0,
        y: Number(item?.y) || 0,
        w: Number(item?.w) || 0,
        h: Number(item?.h) || 0
      }))
      : []
    this.hoverIndex = -2
    win.setBounds({ x: left, y: top, width, height })
    win.webContents.send('nav-float:menuLayout', {
      open: true,
      width,
      height,
      button: { x: Math.round(vis.x - left), y: Math.round(vis.y - top) },
      menu: this.menuOrigin
    })
    this.startHoverTracking()
  }

  startHoverTracking() {
    if (this.hoverTimer) return
    this.hoverTimer = setInterval(() => this.pollHover(), HOVER_POLL_MS)
  }

  stopHoverTracking() {
    if (!this.hoverTimer) return
    clearInterval(this.hoverTimer)
    this.hoverTimer = null
  }

  pollHover() {
    const win = this.win
    if (!this.menuOpen || !win || win.isDestroyed()) {
      this.stopHoverTracking()
      return
    }
    const point = screen.getCursorScreenPoint()
    const bounds = win.getBounds()
    const x = point.x - bounds.x - this.menuOrigin.x
    const y = point.y - bounds.y - this.menuOrigin.y
    let index = -1
    for (let i = 0; i < this.menuItems.length; i++) {
      const item = this.menuItems[i]
      if (x >= item.x && x < item.x + item.w && y >= item.y && y < item.y + item.h) {
        index = i
        break
      }
    }
    if (index === this.hoverIndex) return
    this.hoverIndex = index
    if (this.loaded) win.webContents.send('nav-float:hover', { index })
  }

  closeMenu() {
    if (!this.menuOpen) return
    this.menuOpen = false
    this.menuSize = null
    this.menuItems = []
    this.hoverIndex = -2
    this.stopHoverTracking()
    const win = this.win
    const button = this.buttonBounds
    this.buttonBounds = null
    if (win && !win.isDestroyed()) {
      if (this.loaded) win.webContents.send('nav-float:menuLayout', { open: false })
      if (button) win.setBounds(button)
      else this.layout()
    }
  }

  ensureWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win
    const main = this.mainWindow
    if (!main || main.isDestroyed()) return null
    const win = new BrowserWindow({
      width: this.size.width,
      height: this.size.height,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      roundedCorners: false,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      acceptFirstMouse: true,
      parent: main,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    win.setMenu?.(null)
    this.win = win
    this.loaded = false
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.loaded = false
      }
    })
    win.webContents.on('did-finish-load', () => {
      if (this.win !== win) return
      this.loaded = true
      this.pushState()
      if (this.state.visible) this.show()
    })
    win.loadFile(this.htmlPath).catch(() => {})
    return win
  }

  pushState() {
    const win = this.win
    if (!win || win.isDestroyed() || !this.loaded) return
    win.webContents.send('nav-float:state', this.state)
  }

  layout() {
    const win = this.win
    const main = this.mainWindow
    if (!win || win.isDestroyed() || !main || main.isDestroyed()) return
    if (this.mainMinimized || main.isMinimized()) return
    if (this.menuOpen) { this.closeMenu(); return }
    const content = main.getContentBounds()
    const { width, height } = this.size
    const minX = content.x + MARGIN
    const minY = content.y + MARGIN
    const maxX = Math.max(minX, content.x + content.width - width - MARGIN)
    const maxY = Math.max(minY, content.y + content.height - height - MARGIN)
    let x
    let y
    if (this.ratio) {
      x = content.x + this.ratio.rx * content.width
      y = content.y + this.ratio.ry * content.height
    } else {
      x = content.x + content.width - content.width * 0.036 - width
      y = content.y + content.height * 0.23
    }
    win.setBounds({
      x: Math.round(clamp(x, minX, maxX)),
      y: Math.round(clamp(y, minY, maxY)),
      width,
      height
    })
  }

  show() {
    if (!this.state.visible || this.mainMinimized) return
    const main = this.mainWindow
    if (main && !main.isDestroyed() && main.isMinimized()) return
    const win = this.ensureWindow()
    if (!win || !this.loaded) return
    if (this.menuOpen) return
    this.layout()
    if (!win.isVisible()) win.showInactive()
  }

  update(patch = {}) {
    const next = { ...this.state }
    if (typeof patch.visible === 'boolean') next.visible = patch.visible
    if (typeof patch.running === 'boolean') next.running = patch.running
    if (typeof patch.active === 'boolean') next.active = patch.active
    if (typeof patch.accent === 'string' && patch.accent) next.accent = patch.accent
    if (Number.isFinite(Number(patch.errorCount))) next.errorCount = Math.max(0, Math.trunc(Number(patch.errorCount)))
    if (Number.isFinite(Number(patch.doneCount))) next.doneCount = Math.max(0, Math.trunc(Number(patch.doneCount)))
    if (typeof patch.title === 'string') next.title = patch.title
    if (Array.isArray(patch.menu)) next.menu = patch.menu
    this.state = next
    if (next.visible) {
      if (!this.win || this.win.isDestroyed()) this.ensureWindow()
      if (this.loaded && !this.mainMinimized) this.show()
    } else if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.closeMenu()
      this.win.hide()
    }
    this.pushState()
  }

  destroy() {
    this.stopHoverTracking()
    const main = this.mainWindow
    if (main && !main.isDestroyed()) {
      main.removeListener('resize', this.layoutListener)
      main.removeListener('move', this.layoutListener)
      main.removeListener('enter-full-screen', this.layoutListener)
      main.removeListener('leave-full-screen', this.layoutListener)
      main.removeListener('minimize', this.minimizeListener)
      main.removeListener('restore', this.restoreListener)
      main.removeListener('show', this.layoutListener)
    }
    if (this.handlers) {
      for (const [channel, handler] of Object.entries(this.handlers)) ipcMain.removeListener(channel, handler)
      this.handlers = null
    }
    const win = this.win
    this.win = null
    this.loaded = false
    if (win && !win.isDestroyed()) win.destroy()
  }
}

module.exports = { NavFloatWindow }
