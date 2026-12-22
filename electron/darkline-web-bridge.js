(() => {
  const api = window.__bongDarkline
  if (!api) return
  try { globalThis.__readerOcrBase = new URL('./ocr-models/', document.baseURI).href } catch { /* ignore */ }
  // 跳过网页版的首次访问提示卡（「Runs locally in your browser」）。
  try { localStorage.setItem(`reader-app:${new URL('./', document.baseURI).pathname}:notice:v1`, '1') } catch { /* ignore */ }

  let dirty = false
  let storedPwa
  try {
    Object.defineProperty(globalThis, '__readerPwa', {
      configurable: true,
      get() { return storedPwa },
      set(value) {
        storedPwa = value
        if (value && typeof value.setDirty === 'function' && !value.__bongWrapped) {
          const original = value.setDirty.bind(value)
          value.setDirty = next => { dirty = Boolean(next); try { return original(next) } catch { /* ignore */ } }
          try { value.__bongWrapped = true } catch { /* ignore */ }
        }
      }
    })
  } catch { /* ignore */ }
  window.__bongDarklineClient = { isDirty: () => dirty }

  // 内嵌编辑器只服务当前这一个 PDF：把 Darkline 自己的顶部标签栏（44px）整页上移裁掉，
  // 改用 BongProject 弹窗的标题栏。上移在页面内完成，原生 WebContentsView 不再越出弹窗。
  const CROP_TOP = 44
  function installCropStyle() {
    if (document.getElementById('bong-crop-style')) return
    const style = document.createElement('style')
    style.id = 'bong-crop-style'
    style.textContent = `
      body > canvas, body > div:has(> nav) { height: calc(100% + ${CROP_TOP}px) !important; transform: translateY(-${CROP_TOP}px) !important; }
    `
    ;(document.head || document.documentElement).appendChild(style)
  }
  installCropStyle()
  // 用与工具栏同色的小块盖住左侧「边栏」开关（上移后位于顶部 8px）。
  function installMask() {
    if (!document.body || document.getElementById('bong-sidebar-mask')) return
    const style = document.createElement('style')
    style.id = 'bong-chrome-style'
    style.textContent = `
      #bong-sidebar-mask { position: fixed; left: 8px; top: 8px; width: 36px; height: 39px; z-index: 2147483647; background: #ffffff; }
      @media (prefers-color-scheme: dark) { #bong-sidebar-mask { background: #161616; } }
    `
    document.head.append(style)
    const mask = document.createElement('div')
    mask.id = 'bong-sidebar-mask'
    mask.setAttribute('aria-hidden', 'true')
    document.body.append(mask)
  }
  window.addEventListener('load', () => { try { window.dispatchEvent(new Event('resize')) } catch { /* ignore */ } })
  // 内嵌编辑器只打开当前这一个文件：拦截「打开 PDF」（文件选择框）和拖入其他文件。
  let initialDrop = false
  function guardOpen() {
    document.addEventListener('click', event => {
      const target = event.target
      if (target && target.tagName === 'INPUT' && target.type === 'file') {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }, true)
    window.addEventListener('dragover', event => {
      if (initialDrop) return
      if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }, true)
    window.addEventListener('drop', event => {
      if (initialDrop) return
      const files = event.dataTransfer && event.dataTransfer.files
      if (files && files.length) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }, true)
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => { installMask(); guardOpen() }, { once: true })
  else { installMask(); guardOpen() }

  // Esc 关闭编辑器（当前文件窗口的快捷键，与 Darkline 的弹窗取消一致：先关工具/弹窗，再关窗口）。
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
    event.preventDefault()
    event.stopImmediatePropagation()
    try { Promise.resolve(api.close()).catch(() => {}) } catch { /* ignore */ }
  }, true)

  const toBytes = async chunk => {
    if (chunk == null) return new Uint8Array(0)
    if (typeof chunk === 'string') return new TextEncoder().encode(chunk)
    if (chunk instanceof Uint8Array) return chunk
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk)
    if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    if (typeof chunk.arrayBuffer === 'function') return new Uint8Array(await chunk.arrayBuffer())
    return new Uint8Array(0)
  }
  const concat = parts => {
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const part of parts) { out.set(part, offset); offset += part.byteLength }
    return out
  }

  const savePicker = async (options = {}) => {
    const target = await api.pickSaveTarget({ suggestedName: String(options?.suggestedName || '') })
    if (!target || target.cancelled) throw new DOMException('The user aborted a request.', 'AbortError')
    let lastBytes = null
    const name = target.name || 'document.pdf'
    return {
      kind: 'file',
      name,
      async getFile() {
        const bytes = lastBytes || (await api.readTarget(target.id)) || new Uint8Array(0)
        return new File([bytes], name, { type: 'application/pdf' })
      },
      async isSameEntry() { return false },
      async createWritable() {
        let parts = []
        let closed = false
        return {
          async write(chunk) { parts.push(await toBytes(chunk)) },
          async seek() {},
          async truncate() {},
          async close() {
            if (closed) return
            closed = true
            const data = concat(parts)
            parts = []
            lastBytes = data
            await api.writeTarget(target.id, data)
          },
          async abort() { parts = []; closed = true }
        }
      }
    }
  }
  try { Object.defineProperty(globalThis, 'showSaveFilePicker', { value: savePicker, configurable: true, writable: true }) } catch { globalThis.showSaveFilePicker = savePicker }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  async function waitForReadyCanvas() {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const canvas = document.querySelector('canvas')
      const boot = document.getElementById('boot')
      if (canvas && (!boot || boot.classList.contains('gone'))) return canvas
      await sleep(100)
    }
    return document.querySelector('canvas')
  }

  function dropFile(canvas, file) {
    const transfer = new DataTransfer()
    transfer.items.add(file)
    const rect = canvas.getBoundingClientRect()
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      dataTransfer: transfer,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    }
    canvas.dispatchEvent(new DragEvent('dragenter', init))
    canvas.dispatchEvent(new DragEvent('dragover', init))
    canvas.dispatchEvent(new DragEvent('drop', init))
  }

  async function openInitial() {
    try {
      let doc = null
      try { doc = await api.initialDocument() } catch { doc = null }
      if (!doc || !doc.data) return
      await waitForReadyCanvas()
      await sleep(200)
      const bytes = doc.data instanceof Uint8Array ? doc.data : new Uint8Array(doc.data)
      const name = doc.name || 'document.pdf'
      const file = new File([bytes], name, { type: 'application/pdf' })
      // 首帧之后 Rune 会重建画布、拖放监听也才挂好：每轮重新取当前画布，直到标题出现文件名。
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (document.title.includes(name)) return
        const canvas = document.querySelector('canvas')
        if (canvas) {
          try {
            initialDrop = true
            dropFile(canvas, file)
          } catch { /* 下一次重试 */ } finally { initialDrop = false }
        }
        await sleep(300)
        if (document.title.includes(name)) return
      }
    } catch { /* 页面无法打开时保持空白编辑器 */ }
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', openInitial, { once: true })
  else openInitial()
})()
