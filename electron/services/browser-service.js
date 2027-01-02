const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { pathToFileURL, fileURLToPath } = require('node:url')
const { app, dialog, Menu, clipboard, session, shell, WebContentsView } = require('electron')
const { readPdfMetadata, titleFromFilename } = require('./pdf-metadata')

const PARTITION = 'persist:workbench-browser'
const MAX_PDF_BYTES = 200 * 1024 * 1024

const LITERATURE_META_SCRIPT = `(() => {
  const text = value => String(value || '').replace(/\\s+/g, ' ').trim()
  const metas = name => Array.from(document.querySelectorAll('meta[name="' + name + '" i],meta[property="' + name + '" i]')).map(node => node.content).filter(Boolean)
  const first = (...names) => {
    for (const name of names) {
      const value = metas(name)[0]
      if (value) return text(value)
    }
    return ''
  }
  let records = []
  try {
    records = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).flatMap(script => {
      const value = JSON.parse(script.textContent || 'null')
      if (!value) return []
      if (Array.isArray(value)) return value
      return Array.isArray(value['@graph']) ? value['@graph'] : [value]
    })
  } catch (error) { records = [] }
  const article = records.find(item => /ScholarlyArticle|Article|Book|Report|Chapter/i.test(String(item && item['@type'] || ''))) || {}
  const person = value => typeof value === 'string' ? value : text(value && (value.name || [value.givenName, value.familyName].filter(Boolean).join(' ')))
  const authors = [...metas('citation_author'), ...metas('dc.creator'), ...metas('DC.creator')]
  if (!authors.length && article.author) authors.push(...(Array.isArray(article.author) ? article.author : [article.author]).map(person))
  if (!authors.length) {
    const fallback = first('article:author', 'author')
    if (fallback) authors.push(fallback)
  }
  const rawIdentifier = article.identifier
  const identifierText = typeof rawIdentifier === 'string' ? rawIdentifier : Array.isArray(rawIdentifier)
    ? rawIdentifier.map(item => typeof item === 'string' ? item : item && item.value).filter(Boolean).join(' ')
    : text(rawIdentifier && rawIdentifier.value || '')
  const doiSource = first('citation_doi', 'dc.identifier', 'DC.identifier', 'prism.doi', 'doi') || identifierText
  const doiMatch = doiSource.match(/10\\.\\d{4,9}\\/[^\\s"'<>]+/i)
  const dateSource = first('citation_publication_date', 'citation_date', 'citation_year', 'dc.date', 'DC.date', 'article:published_time', 'og:published_time') || text(article.datePublished)
  const year = (dateSource.match(/\\d{4}/) || [])[0] || ''
  return {
    title: first('citation_title', 'dc.title', 'DC.title', 'og:title', 'twitter:title') || text(article.headline || article.name) || document.title,
    authors: [...new Set(authors.map(text).filter(Boolean))].join('; '),
    year: year ? Number(year) : null,
    journal: first('citation_journal_title', 'prism.publicationName', 'citation_conference_title', 'og:site_name') || text(article.isPartOf && article.isPartOf.name || article.publisher && article.publisher.name),
    doi: doiMatch ? doiMatch[0].replace(/[.,;]+$/, '') : '',
    url: location.href,
    abstract: first('citation_abstract', 'dc.description', 'DC.description', 'og:description', 'twitter:description') || text(article.abstract || article.description),
    tags: first('citation_keywords', 'keywords', 'dc.subject') || (Array.isArray(article.keywords) ? article.keywords.join(', ') : text(article.keywords)),
    pdfUrl: first('citation_pdf_url', 'eprints.document_url') || '',
    isPdfDocument: document.contentType === 'application/pdf',
    site: first('og:site_name')
  }
})()`

// 浏览器打开的 PDF（Chromium PDF 查看器）主世界 DOM 里没有标题、作者等元数据；
// 链接还可能带 #page=147 之类片段，所以按 pathname 判断并按去掉片段的地址作为文献 URL。
function pdfUrlBase(input) {
  try {
    const url = new URL(String(input || ''))
    if (!/\.pdf$/i.test(decodeURIComponent(url.pathname))) return ''
    url.hash = ''
    return url.href
  } catch {
    return ''
  }
}

// 网页里的 PDF 链接不一定以 .pdf 结尾（如 /pdf/2501.00001、/pdfft?...），
// 内置 PDF 查看器里 document.contentType 为 application/pdf，按去掉片段的地址取 PDF。
function stripUrlHash(input) {
  try {
    const url = new URL(String(input || ''))
    url.hash = ''
    return url.href
  } catch {
    return ''
  }
}

function filenameFromDisposition(value) {
  const header = String(value || '')
  const star = header.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)
  const plain = header.match(/filename\s*=\s*("([^"]+)"|[^;]+)/i)
  const raw = (star ? star[1] : (plain ? (plain[2] || plain[1]) : '')).trim().replace(/^"|"$/g, '')
  if (!raw) return ''
  try { return decodeURIComponent(raw) } catch { return raw }
}

function pdfDownloadName(disposition, url) {
  let rawName = filenameFromDisposition(disposition)
  if (!rawName) {
    try {
      const segment = new URL(url).pathname.split('/').filter(Boolean).pop() || ''
      rawName = decodeURIComponent(segment)
    } catch { rawName = '' }
  }
  const cleaned = String(rawName || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 200)
  const base = cleaned || 'paper'
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`
}

function cleanupRecordPdf(record) {
  const temp = record?.pdfTemp
  if (!temp) return
  record.pdfTemp = null
  Promise.resolve(temp.promise).then(pdf => {
    if (pdf?.path) return fs.promises.rm(pdf.path, { force: true }).catch(() => {})
  }).catch(() => {})
}

function managedBlobDir() {
  const base = app?.getPath ? app.getPath('temp') : os.tmpdir()
  return path.join(base, 'bongproject-blobs')
}

function isManagedBlobFileUrl(url) {
  if (!url || url.protocol !== 'file:') return false
  try {
    const dir = path.resolve(managedBlobDir())
    const target = path.resolve(fileURLToPath(url))
    return target.startsWith(`${dir}${path.sep}`)
  } catch { return false }
}

function pageFallbackTitle(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '') || '文件'
    return u.hostname || '网页'
  } catch { return '网页' }
}

function normalizeBrowserUrl(input, allowMailto = false) {
  const value = String(input || '').trim()
  if (!value || value.length > 4096) throw new Error('无效的网址')
  const scheme = value.match(/^[a-z][a-z\d+.-]*:/i)
  const hostPort = scheme && /^\d/.test(value.slice(scheme[0].length))
  const url = new URL(scheme && !hostPort ? value : `https://${value}`)
  const protocols = allowMailto ? ['http:', 'https:', 'mailto:', 'file:'] : ['http:', 'https:', 'file:']
  if (!protocols.includes(url.protocol)) throw new Error('不支持此网页链接')
  if (url.protocol === 'file:' && !isManagedBlobFileUrl(url)) throw new Error('不支持此网页链接')
  return url.href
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

function chromeUserAgent(userAgent) {
  return String(userAgent).replace(/\s+(?:BongProject|Electron)\/[^\s]+/g, '').trim()
}

function installedChromeVersion() {
  for (const directory of ['/Applications/Google Chrome.app', path.join(os.homedir(), 'Applications/Google Chrome.app')]) {
    try {
      const plist = fs.readFileSync(path.join(directory, 'Contents/Info.plist'), 'utf8')
      const match = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)
      if (match && /^\d+(?:\.\d+)+$/.test(match[1])) return match[1]
    } catch { /* 未安装或不可读 */ }
  }
  return String(process.versions.chrome || '120.0.0.0')
}

function installedChromeMajor() {
  return installedChromeVersion().split('.')[0]
}

function chromeUserAgentForVersion(version) {
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`
}

function setRequestHeader(headers, name, value) {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) delete headers[key]
  }
  headers[name] = value
}

class BrowserService {
  constructor({ window, onState = () => {}, onOpenTab = () => {}, onNotice = () => {}, onAction = () => {}, onQuote = () => {}, onToggleNavbar = () => {}, getDownloadDirectory = () => app.getPath('downloads') }) {
    if (!window || window.isDestroyed()) throw new Error('工作台窗口不可用')
    this.window = window
    this.onState = onState
    this.onOpenTab = onOpenTab
    this.onNotice = onNotice
    this.onAction = onAction
    this.onQuote = onQuote
    this.onToggleNavbar = onToggleNavbar
    this.getDownloadDirectory = getDownloadDirectory
    this.views = new Map()
    this.tempBlobUrls = new Map()
    this.activeId = ''
    this.chromeVersion = String(process.versions.chrome || '120.0.0.0')
    this.chromeMajor = this.chromeVersion.split('.')[0]
    this.chromeUa = chromeUserAgentForVersion(this.chromeMajor)
    this.session = session.fromPartition(PARTITION)
    this.session.setUserAgent(this.chromeUa, `zh-CN,zh;q=0.9,en;q=0.8`)
    this.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders || {}
      setRequestHeader(headers, 'User-Agent', this.chromeUa)
      setRequestHeader(headers, 'Sec-CH-UA', `"Chromium";v="${this.chromeMajor}", "Not?A_Brand";v="24"`)
      setRequestHeader(headers, 'Sec-CH-UA-Mobile', '?0')
      setRequestHeader(headers, 'Sec-CH-UA-Platform', '"macOS"')
      setRequestHeader(headers, 'Sec-CH-UA-Full-Version-List', `"Chromium";v="${this.chromeVersion}", "Not?A_Brand";v="24.0.0.0"`)
      callback({ requestHeaders: headers })
    })
    this.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    this.session.setPermissionCheckHandler(() => false)
    this.downloadListener = (event, item, contents) => {
      if (![...this.views.values()].some(record => record.contents === contents)) {
        event.preventDefault()
        return
      }
      const filePath = dialog.showSaveDialogSync(this.window, {
        title: '保存网页下载',
        defaultPath: path.join(this.getDownloadDirectory(), item.getFilename())
      })
      if (!filePath) {
        event.preventDefault()
        return
      }
      item.setSavePath(filePath)
      item.once('done', (_event, state) => {
        this.onNotice(state === 'completed' ? `下载已保存到 ${filePath}` : '下载未完成')
      })
    }
    this.session.on('will-download', this.downloadListener)
  }

  recordForSender(contents) {
    if (!contents) return null
    for (const record of this.views.values()) {
      if (record.contents === contents) return record
    }
    return null
  }

  recordForKey(projectId, key) {
    try {
      return this.views.get(this.id(projectId, key)) || null
    } catch {
      return null
    }
  }

  ownsSender(contents) {
    return Boolean(this.recordForSender(contents))
  }

  id(projectId, key) {
    const id = Number(projectId)
    const value = String(key || '')
    if (!Number.isSafeInteger(id) || id < 0 || !value.startsWith('web:') || value.length > 4500) throw new Error('无效的网页标签')
    return `${id}:${value}`
  }

  emit(record) {
    if (record.closed || record.contents.isDestroyed() || this.views.get(record.id) !== record) return
    const { contents } = record
    this.onState(record.projectId, record.key, {
      url: contents.getURL() || record.url,
      title: contents.getTitle() || pageFallbackTitle(record.url),
      loading: contents.isLoading(),
      canBack: contents.navigationHistory.canGoBack(),
      canForward: contents.navigationHistory.canGoForward(),
      error: record.error
    })
  }

  create(projectId, key, url, scope = 'main') {
    const id = this.id(projectId, key)
    const view = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        preload: path.join(__dirname, '..', 'browser-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })
    view.setBackgroundColor('#ffffff')
    const contents = view.webContents
    const record = { id, projectId, key, url, scope: scope === 'clone' ? 'clone' : 'main', view, contents, zoom: 1, error: '', closed: false, listeners: [], pendingBlankPopups: 0 }
    const on = (event, listener) => {
      contents.on(event, listener)
      record.listeners.push([event, listener])
    }
    const applyZoom = value => {
      const next = Math.max(0.25, Math.min(5, Math.round(value * 10) / 10))
      record.zoom = next
      contents.setZoomFactor(next)
      this.onNotice(`缩放 ${Math.round(next * 100)}%`)
    }
    const zoomBy = delta => applyZoom((record.zoom || 1) + delta)
    on('did-start-loading', () => { record.error = ''; this.emit(record) })
    on('did-stop-loading', () => this.emit(record))
    on('did-finish-load', () => { if (record.zoom && record.zoom !== 1) contents.setZoomFactor(record.zoom) })
    on('did-navigate', (_event, target) => {
      const previous = record.url
      record.url = target
      cleanupRecordPdf(record)
      if (previous && previous !== target && this.tempBlobUrls.has(previous)) this.removeTempBlob(previous)
      this.emit(record)
    })
    on('did-navigate-in-page', (_event, target) => { record.url = target; this.emit(record) })
    on('page-title-updated', () => this.emit(record))
    const sendAction = action => this.onAction(projectId, key, action)
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = String(input.key || '').toLowerCase()
      if (key === 'f5' && !input.control && !input.meta && !input.alt) {
        event.preventDefault()
        contents.reload()
        return
      }
      if ((input.meta || input.control) && !input.alt && ['=', '+', '-', '_', '0'].includes(key)) {
        event.preventDefault()
        if (key === '0') applyZoom(1)
        else if (key === '=' || key === '+') zoomBy(0.1)
        else zoomBy(-0.1)
        return
      }
      const modifier = process.platform === 'darwin' ? input.meta : input.control
      if (!modifier) return
      if (input.shift && key === 's') { event.preventDefault(); sendAction('save-literature'); return }
      if (input.shift && key === 'b') { event.preventDefault(); sendAction('bookmarks'); return }
      if (input.shift && key === 'm') { event.preventDefault(); this.onToggleNavbar(); return }
      const shortcuts = {
        d: () => sendAction('bookmark'),
        l: () => sendAction('address'),
        t: () => sendAction('new-tab'),
        w: () => sendAction('close-tab'),
        r: () => contents.reload(),
        '[': () => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack() },
        ']': () => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward() }
      }
      const handler = shortcuts[key]
      if (!handler) return
      event.preventDefault()
      handler()
    })
    contents.on('context-menu', (_event, params) => {
      const template = []
      const quoteText = String(params.selectionText || '').trim()
      if (quoteText) {
        template.push(
          {
            label: '引用到 AI 对话',
            click: () => this.onQuote(projectId, key, {
              text: quoteText,
              url: contents.getURL() || record.url,
              title: contents.getTitle() || '',
              scope: record.scope
            })
          },
          { type: 'separator' }
        )
      }
      if (params.linkURL) {
        template.push(
          { label: '在新标签页中打开链接', click: () => this.onOpenTab(projectId, params.linkURL, record.scope) },
          { label: '复制链接地址', click: () => clipboard.writeText(params.linkURL) },
          { type: 'separator' }
        )
      }
      if (params.isEditable) {
        template.push(
          { label: '撤销', enabled: params.editFlags?.canUndo !== false, click: () => contents.undo() },
          { label: '重做', enabled: params.editFlags?.canRedo !== false, click: () => contents.redo() },
          { type: 'separator' },
          { label: '剪切', enabled: params.editFlags?.canCut !== false, click: () => contents.cut() },
          { label: '复制', enabled: params.editFlags?.canCopy !== false, click: () => contents.copy() },
          { label: '粘贴', enabled: params.editFlags?.canPaste !== false, click: () => contents.paste() },
          { label: '全选', enabled: params.editFlags?.canSelectAll !== false, click: () => contents.selectAll() }
        )
      } else {
        if (params.selectionText) template.push({ label: '复制', click: () => contents.copy() }, { type: 'separator' })
        template.push(
          { label: '后退', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
          { label: '前进', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
          { label: '重新加载', click: () => contents.reload() }
        )
      }
      template.push(
        { type: 'separator' },
        { label: '收藏此页', accelerator: 'CmdOrCtrl+D', click: () => sendAction('bookmark') },
        { label: '保存到文献库', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendAction('save-literature') },
        { type: 'separator' },
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => zoomBy(0.1) },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-0.1) },
        { label: '重置缩放', accelerator: 'CmdOrCtrl+0', click: () => applyZoom(1) },
        { type: 'separator' },
        { label: '在 Chrome 中打开', click: () => this.openExternal(contents.getURL()).catch(() => {}) }
      )
      Menu.buildFromTemplate(template).popup({ window: this.window })
    })
    on('did-fail-load', (_event, errorCode, description, _validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return
      record.error = description || '网页加载失败'
      this.emit(record)
    })
    const restrict = (event, target) => {
      try { normalizeBrowserUrl(target) } catch {
        event.preventDefault()
        record.error = '不支持此网页链接'
        this.emit(record)
      }
    }
    on('will-navigate', restrict)
    on('will-redirect', restrict)
    contents.setWindowOpenHandler(({ url: target }) => {
      const raw = String(target || '').trim()
      // about:blank / window.open() 空参弹窗（常用来先拿窗口句柄再赋 location 或 document.write）：
      // 放一个不可见的原生弹窗接住它，随后转交给工作台新标签并销毁弹窗，绝不残留可见窗口。
      if (/^about:blank(?:[?#].*)?$/i.test(raw)) {
        record.pendingBlankPopups += 1
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            show: false,
            width: 900,
            height: 700,
            autoHideMenuBar: true,
            skipTaskbar: true,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            webPreferences: {
              partition: PARTITION,
              preload: path.join(__dirname, '..', 'browser-preload.js'),
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true
            }
          }
        }
      }
      if (raw.startsWith('blob:')) {
        setImmediate(() => { this.openBlobPopup(raw, record).catch(() => {}) })
        return { action: 'deny' }
      }
      try {
        const normalized = normalizeBrowserUrl(raw, true)
        if (new URL(normalized).protocol === 'mailto:') setImmediate(() => this.openExternal(normalized).catch(() => {}))
        else setImmediate(() => this.onOpenTab(projectId, normalized, record.scope))
      } catch { /* 非网页协议不打开 */ }
      return { action: 'deny' }
    })
    on('did-create-window', (childWindow) => {
      if (record.pendingBlankPopups > 0) {
        record.pendingBlankPopups -= 1
        this.adoptBlankPopup(childWindow, record)
      } else if (childWindow && !childWindow.isDestroyed()) childWindow.destroy()
    })
    contents.once('destroyed', () => {
      record.closed = true
      if (this.views.get(id) === record) this.views.delete(id)
      if (this.activeId === id) this.activeId = ''
    })
    this.views.set(id, record)
    return record
  }

  record(projectId, key) {
    const record = this.views.get(this.id(projectId, key))
    return record && !record.closed && !record.contents.isDestroyed() ? record : null
  }

  async writeTempBlob(buffer, ext = '.bin') {
    const dir = managedBlobDir()
    await fs.promises.mkdir(dir, { recursive: true })
    const filePath = path.join(dir, `${crypto.randomUUID()}${ext}`)
    await fs.promises.writeFile(filePath, buffer)
    const url = pathToFileURL(filePath).href
    this.tempBlobUrls.set(url, filePath)
    return url
  }

  removeTempBlob(url) {
    const filePath = this.tempBlobUrls.get(url)
    if (!filePath) return
    this.tempBlobUrls.delete(url)
    fs.promises.rm(filePath, { force: true }).catch(() => {})
  }

  async openBlobPopup(blobUrl, record) {
    const scope = record.scope
    if (!record || record.closed || record.contents.isDestroyed()) return
    const script = `(async () => {
      try {
        const r = await fetch(${JSON.stringify(blobUrl)})
        if (!r.ok) return null
        const b = await r.blob()
        if (b.size > 50 * 1024 * 1024) return null
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader()
          fr.onload = () => resolve(String(fr.result || ''))
          fr.onerror = () => reject(new Error('blob read failed'))
          fr.readAsDataURL(b)
        })
        return { dataUrl, type: b.type || r.headers.get('content-type') || '' }
      } catch { return null }
    })()`
    const result = await record.contents.executeJavaScript(script, true).catch(() => null)
    const match = result?.dataUrl && /^data:([^;,]*)(;base64)?,(.*)$/s.exec(result.dataUrl)
    if (!match) { this.onNotice('这个附件新窗口内容读取失败'); return }
    const mime = String(match[1] || result.type || '').split(';')[0].trim().toLowerCase()
    const buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'utf8')
    if (!buffer.length) { this.onNotice('这个附件新窗口内容为空'); return }
    const extMap = { 'application/pdf': '.pdf', 'text/html': '.html', 'text/plain': '.txt', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'application/json': '.json' }
    const ext = extMap[mime] || (mime.endsWith('+json') ? '.json' : '.bin')
    const url = await this.writeTempBlob(buffer, ext)
    this.onOpenTab(record.projectId, url, scope)
  }

  adoptBlankPopup(childWindow, record) {
    if (!childWindow || childWindow.isDestroyed()) return
    const contents = childWindow.webContents
    childWindow.hide()
    let settled = false
    let timer = null
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      timer = null
      try { contents.removeListener('will-navigate', onWillNavigate) } catch { /* ignore */ }
      if (!childWindow.isDestroyed()) childWindow.destroy()
    }
    const finish = url => {
      if (settled) return
      settled = true
      cleanup()
      this.onOpenTab(record.projectId, url, record.scope)
    }
    const onWillNavigate = (event, targetUrl) => {
      const raw = String(targetUrl || '').trim()
      event.preventDefault()
      if (settled) return
      if (raw.startsWith('blob:')) {
        settled = true
        cleanup()
        this.openBlobPopup(raw, record).catch(() => {})
        return
      }
      try { finish(normalizeBrowserUrl(raw)) } catch { /* 非网页地址继续在空窗里忽略 */ }
    }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', onWillNavigate)
    childWindow.once('closed', () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      timer = null
    })
    timer = setTimeout(async () => {
      if (settled || contents.isDestroyed()) return
      const current = contents.getURL()
      try { finish(normalizeBrowserUrl(current)); return } catch { /* 仍是 about:blank，看是否有 document.write 内容 */ }
      try {
        const rawHtml = await contents.executeJavaScript('document.documentElement.outerHTML', true)
        if (settled || !rawHtml) { settled = true; cleanup(); return }
        const bodyText = String(rawHtml).replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, '').trim()
        if (!bodyText && !/<(img|svg|canvas|iframe|table)\b/i.test(rawHtml)) { settled = true; cleanup(); return }
        const baseTag = `<base href="${String(record.url || '').replace(/"/g, '&quot;')}">`
        const html = /<head[^>]*>/i.test(rawHtml) ? rawHtml.replace(/<head[^>]*>/i, tag => `${tag}${baseTag}`) : `${baseTag}${rawHtml}`
        const url = await this.writeTempBlob(Buffer.from(`<!doctype html>\n${html}`, 'utf8'), '.html')
        finish(url)
      } catch { settled = true; cleanup() }
    }, 3000)
  }

  async captureLiterature(projectId, key) {
    const record = this.record(projectId, key)
    if (!record) throw new Error('网页标签不存在')
    const liveUrl = record.contents.getURL() || record.url
    const pdfUrl = pdfUrlBase(liveUrl)
    if (pdfUrl) return this.pdfLiterature(record, pdfUrl)
    const meta = await record.contents.executeJavaScript(LITERATURE_META_SCRIPT, true)
    if (!meta || typeof meta !== 'object') throw new Error('未能读取网页信息')
    // 通过普通网页链接打开的 PDF（地址未必以 .pdf 结尾）：内置 PDF 查看器里拿不到 HTML 元数据。
    if (meta.isPdfDocument) return this.pdfLiterature(record, stripUrlHash(liveUrl) || liveUrl)
    return {
      ...meta,
      url: liveUrl || meta.url || record.url,
      title: String(meta.title || record.contents.getTitle() || '').trim()
    }
  }

  async pdfLiterature(record, pdfUrl) {
    // PDF 查看器页面读不到 HTML 元数据：下载到临时文件，从 PDF 内嵌信息 / 首页标题取元数据。
    const pdf = await this.fetchPdf(record.projectId, record.key, pdfUrl)
    const embedded = pdf ? await readPdfMetadata(pdf.path) : null
    const fields = embedded || { title: '', authors: '', year: null, journal: '', doi: '', abstract: '', tags: '', kind: 'pdf', isbn: '' }
    const viewerTitle = String(record.contents.getTitle?.() || '').trim()
    const urlFilenameTitle = pdfUrlBase(pdfUrl) ? titleFromFilename(pdf?.name || new URL(pdfUrl).pathname.split('/').pop() || '') : ''
    const title = fields.title || urlFilenameTitle || (viewerTitle && !/^https?:/i.test(viewerTitle) ? viewerTitle : '') || titleFromFilename(pdf?.name || '') || pdfUrl
    const cleanTitle = String(fields.title || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 200)
    // 地址没有 .pdf 的文件名时（如 /pdfft、/pdf/2501.00001），用文献标题作附件名，避免「pdfft.pdf」这类名字。
    const preferredName = !pdfUrlBase(pdfUrl) && cleanTitle ? `${cleanTitle}.pdf` : (pdf?.name || '')
    return {
      title,
      authors: fields.authors || '',
      year: fields.year || null,
      journal: fields.journal || '',
      doi: fields.doi || '',
      url: pdfUrl,
      abstract: fields.abstract || '',
      tags: fields.tags || '',
      kind: fields.kind || 'pdf',
      isbn: fields.isbn || '',
      pdfUrl,
      pdfName: preferredName || '',
      isPdf: true,
      site: ''
    }
  }

  async fetchPdf(projectId, key, input) {
    const record = this.record(projectId, key)
    if (!record || !input) return null
    const url = normalizeBrowserUrl(input)
    // 预览读元数据和保存附件共用同一份临时 PDF，避免重复下载大文件；导航或关闭标签时清理。
    if (record.pdfTemp?.url === url) return record.pdfTemp.promise
    const promise = (async () => {
      const response = await record.contents.session.fetch(url, { redirect: 'follow' })
      if (!response.ok) return null
      const length = Number(response.headers.get('content-length')) || 0
      if (length > MAX_PDF_BYTES) return null
      const buffer = Buffer.from(await response.arrayBuffer())
      // 不依赖扩展名或 Content-Type：很多 PDF 链接以 /pdf/... 或 octet-stream 返回，按文件头确认。
      if (buffer.length < 1024 || buffer.length > MAX_PDF_BYTES || buffer.subarray(0, 5).toString() !== '%PDF-') return null
      const name = pdfDownloadName(response.headers.get('content-disposition'), url)
      const filePath = path.join(app.getPath('temp'), `bong-browser-${crypto.randomUUID()}.pdf`)
      await fs.promises.writeFile(filePath, buffer)
      return { path: filePath, name }
    })().catch(() => null)
    record.pdfTemp = { url, promise }
    return promise
  }

  async show({ projectId, key, url, bounds, scope: inputScope }) {
    if (this.window.isDestroyed()) throw new Error('工作台窗口不可用')
    const normalized = normalizeBrowserUrl(url)
    const id = this.id(projectId, key)
    const scope = inputScope === 'clone' ? 'clone' : 'main'
    const record = this.views.get(id) || this.create(projectId, key, normalized, scope)
    if (!record.closed) record.scope = scope
    for (const [existingId, existing] of this.views) {
      if (existingId !== id && !existing.contents.isDestroyed()) this.window.contentView.removeChildView(existing.view)
    }
    this.window.contentView.addChildView(record.view)
    const rectangle = normalizeBounds(bounds)
    record.view.setBounds(rectangle)
    record.view.setVisible(rectangle.width > 0 && rectangle.height > 0)
    this.activeId = rectangle.width > 0 && rectangle.height > 0 ? id : ''
    if (record.contents.getURL() === '') await record.contents.loadURL(normalized)
    this.emit(record)
  }

  async navigate({ projectId, key, url }) {
    const record = this.views.get(this.id(projectId, key))
    if (!record || record.closed || record.contents.isDestroyed()) throw new Error('网页标签不存在')
    const normalized = normalizeBrowserUrl(url)
    record.error = ''
    await record.contents.loadURL(normalized)
    this.emit(record)
  }

  action({ projectId, key, action }) {
    const record = this.views.get(this.id(projectId, key))
    if (!record || record.closed || record.contents.isDestroyed()) return false
    const { contents } = record
    if (action === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
    else if (action === 'forward' && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
    else if (action === 'reload') contents.reload()
    else if (action === 'stop') contents.stop()
    else if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') this.setZoom(record, action === 'zoom-reset' ? 1 : (record.zoom || 1) + (action === 'zoom-in' ? 0.1 : -0.1))
    else if (!['back', 'forward'].includes(action)) throw new Error('不支持的网页操作')
    this.emit(record)
    return true
  }

  setZoom(record, value) {
    if (!record || record.closed || record.contents.isDestroyed()) return
    const next = Math.max(0.25, Math.min(5, Math.round(value * 10) / 10))
    record.zoom = next
    record.contents.setZoomFactor(next)
    this.onNotice(`缩放 ${Math.round(next * 100)}%`)
    this.emit(record)
  }

  hide(input = {}) {
    if (this.window.isDestroyed()) return
    const key = String(input?.key || '')
    const id = key.startsWith('web:') ? this.id(input.projectId, key) : this.activeId
    if (!id) return
    const record = this.views.get(id)
    if (record) this.window.contentView.removeChildView(record.view)
    if (this.activeId === id) this.activeId = ''
  }

  close({ projectId, key }) {
    const id = this.id(projectId, key)
    const record = this.views.get(id)
    if (!record) return
    if (this.activeId === id) this.hide()
    record.closed = true
    this.removeTempBlob(record.url)
    if (!record.contents.isDestroyed()) this.removeTempBlob(record.contents.getURL())
    cleanupRecordPdf(record)
    for (const [event, listener] of record.listeners) record.contents.removeListener(event, listener)
    this.views.delete(id)
    if (!record.contents.isDestroyed()) record.contents.destroy()
  }

  closeProject(projectId) {
    for (const record of [...this.views.values()]) {
      if (record.projectId === Number(projectId)) this.close(record)
    }
  }

  async openExternal(input) {
    const url = normalizeBrowserUrl(input, true)
    if (new URL(url).protocol === 'file:') {
      await shell.openPath(fileURLToPath(url))
      return { opened: true, target: 'system', url }
    }
    if (process.platform === 'darwin' && new URL(url).protocol !== 'mailto:') {
      const chrome = ['/Applications/Google Chrome.app', path.join(os.homedir(), 'Applications/Google Chrome.app')].some(directory => fs.existsSync(directory))
      if (chrome) {
        await new Promise((resolve, reject) => {
          const child = spawn('/usr/bin/open', ['-a', 'Google Chrome', url], { detached: true, stdio: 'ignore' })
          child.once('error', reject)
          child.once('spawn', () => { child.unref(); resolve() })
        })
        return { opened: true, target: 'chrome', url }
      }
    }
    await shell.openExternal(url)
    return { opened: true, target: 'external', url }
  }

  dispose() {
    this.hide()
    for (const record of [...this.views.values()]) this.close(record)
    for (const url of [...this.tempBlobUrls.keys()]) this.removeTempBlob(url)
    this.session.removeListener('will-download', this.downloadListener)
  }
}

module.exports = { BrowserService, chromeUserAgent, chromeUserAgentForVersion, installedChromeVersion, installedChromeMajor, normalizeBounds, normalizeBrowserUrl, pdfUrlBase }
