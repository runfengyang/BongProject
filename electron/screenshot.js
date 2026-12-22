(() => {
  const api = window.screenshotAPI
  if (!api) return

  const els = {
    stage: document.getElementById('stage'),
    shot: document.getElementById('shot'),
    shade: document.getElementById('shade'),
    sel: document.getElementById('sel'),
    handles: document.getElementById('handles'),
    snap: document.getElementById('snap'),
    snapLabel: document.getElementById('snapLabel'),
    crossX: document.getElementById('crossX'),
    crossY: document.getElementById('crossY'),
    size: document.getElementById('size'),
    helper: document.getElementById('helper'),
    helperMain: document.getElementById('helperMain'),
    snapState: document.getElementById('snapState'),
    composeMask: document.getElementById('composeMask')
  }

  const HANDLE_CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
    n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize'
  }
  const HANDLE_POINTS = [
    ['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5],
    ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5]
  ]

  let config = null
  let bounds = { x: 0, y: 0, width: 1, height: 1 }
  let displays = []
  let unionRect = { x: 0, y: 0, width: 1, height: 1 }
  let windows = []
  let pixelRatio = 1
  let selection = null
  let isOwner = false
  let drag = null
  let hoverWindow = null
  let pointer = null
  let snapMode = 'window'
  let submitted = false
  let composing = false
  let hasFrame = false

  const anno = window.ShotAnnotator ? window.ShotAnnotator.create({
    getBounds: () => bounds,
    getImage: () => els.shot,
    getRatio: () => pixelRatio,
    getSelection: () => selection,
    cancel: () => cancel(),
    finish: action => finishCapture(action),
    requestDraw: () => render()
  }) : null

  function editingAllowed() {
    return Boolean(anno && isOwner && selection && selectionInsideDisplay() && !submitted && !composing)
  }

  function normalizeRect(rect) {
    if (!rect) return null
    let x = Number(rect.x)
    let y = Number(rect.y)
    let width = Number(rect.width)
    let height = Number(rect.height)
    if (![x, y, width, height].every(Number.isFinite)) return null
    if (width < 0) { x += width; width = -width }
    if (height < 0) { y += height; height = -height }
    return { x, y, width, height }
  }

  function intersect(a, b) {
    if (!a || !b) return null
    const x = Math.max(a.x, b.x)
    const y = Math.max(a.y, b.y)
    const x2 = Math.min(a.x + a.width, b.x + b.width)
    const y2 = Math.min(a.y + a.height, b.y + b.height)
    if (x2 <= x || y2 <= y) return null
    return { x, y, width: x2 - x, height: y2 - y }
  }

  function contains(rect, pt) {
    if (!rect || !pt) return false
    return pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height
  }

  function clamp(value, min, max) {
    if (max < min) return min
    return Math.max(min, Math.min(max, value))
  }

  function unionOf(list) {
    const items = list.filter(Boolean)
    if (!items.length) return { x: 0, y: 0, width: 1, height: 1 }
    const x = Math.min(...items.map(item => item.x))
    const y = Math.min(...items.map(item => item.y))
    const x2 = Math.max(...items.map(item => item.x + item.width))
    const y2 = Math.max(...items.map(item => item.y + item.height))
    return { x, y, width: x2 - x, height: y2 - y }
  }

  function globalPoint(event) {
    return { x: bounds.x + event.clientX, y: bounds.y + event.clientY }
  }

  function clampToUnion(pt) {
    return {
      x: clamp(pt.x, unionRect.x, unionRect.x + unionRect.width),
      y: clamp(pt.y, unionRect.y, unionRect.y + unionRect.height)
    }
  }

  function localRect(rect) {
    if (!rect) return null
    return { x: rect.x - bounds.x, y: rect.y - bounds.y, width: rect.width, height: rect.height }
  }

  function selectionInsideDisplay() {
    return Boolean(selection) && selection.x >= bounds.x - 0.01 && selection.y >= bounds.y - 0.01 &&
      selection.x + selection.width <= bounds.x + bounds.width + 0.01 &&
      selection.y + selection.height <= bounds.y + bounds.height + 0.01
  }

  function windowAtPoint(pt) {
    for (const win of windows) {
      if (pt.x >= win.x && pt.x <= win.x + win.width && pt.y >= win.y && pt.y <= win.y + win.height) return win
    }
    return null
  }

  function windowLabel(win) {
    if (!win) return ''
    const owner = String(win.owner || '').trim()
    const name = String(win.name || '').trim()
    if (owner && name && name !== owner) return `${owner} · ${name}`
    return owner || name || '窗口'
  }

  function hitHandle(ptGlobal) {
    if (!selection || !selectionInsideDisplay()) return ''
    const local = localRect(intersect(selection, bounds))
    if (!local) return ''
    const x = ptGlobal.x - bounds.x
    const y = ptGlobal.y - bounds.y
    for (const [name, fx, fy] of HANDLE_POINTS) {
      const hx = local.x + local.width * fx
      const hy = local.y + local.height * fy
      if (Math.abs(x - hx) <= 7 && Math.abs(y - hy) <= 7) return name
    }
    const edge = 5
    const inX = x >= local.x - edge && x <= local.x + local.width + edge
    const inY = y >= local.y - edge && y <= local.y + local.height + edge
    if (inX && Math.abs(y - local.y) <= edge) return 'n'
    if (inX && Math.abs(y - (local.y + local.height)) <= edge) return 's'
    if (inY && Math.abs(x - local.x) <= edge) return 'w'
    if (inY && Math.abs(x - (local.x + local.width)) <= edge) return 'e'
    return ''
  }

  function resizeRect(orig, handle, pt) {
    const minX = unionRect.x
    const maxX = unionRect.x + unionRect.width
    const minY = unionRect.y
    const maxY = unionRect.y + unionRect.height
    let left = orig.x
    let top = orig.y
    let right = orig.x + orig.width
    let bottom = orig.y + orig.height
    const px = clamp(pt.x, minX, maxX)
    const py = clamp(pt.y, minY, maxY)
    if (handle.includes('w')) left = Math.min(px, right - 1)
    if (handle.includes('e')) right = Math.max(px, left + 1)
    if (handle.includes('n')) top = Math.min(py, bottom - 1)
    if (handle.includes('s')) bottom = Math.max(py, top + 1)
    return normalizeRect({ x: left, y: top, width: right - left, height: bottom - top })
  }

  function rectFromPoints(start, end, square) {
    let dx = end.x - start.x
    let dy = end.y - start.y
    if (square) {
      const side = Math.max(Math.abs(dx), Math.abs(dy))
      dx = (dx < 0 ? -1 : 1) * side
      dy = (dy < 0 ? -1 : 1) * side
    }
    const corner = clampToUnion({ x: start.x + dx, y: start.y + dy })
    return normalizeRect({
      x: Math.min(start.x, corner.x),
      y: Math.min(start.y, corner.y),
      width: Math.abs(corner.x - start.x),
      height: Math.abs(corner.y - start.y)
    })
  }

  function publishSelection() {
    api.syncSelection(selection ? { ...selection } : null)
  }

  function updateHover() {
    if (snapMode !== 'window' || selection || drag || !pointer) {
      hoverWindow = null
      return
    }
    hoverWindow = windowAtPoint(pointer)
  }

  function render() {
    if (!config) return
    const localSel = selection ? intersect(selection, bounds) : null

    els.shade.hidden = !hasFrame || Boolean(localSel)
    if (localSel) {
      const rect = localRect(localSel)
      els.sel.hidden = false
      els.sel.style.left = `${rect.x}px`
      els.sel.style.top = `${rect.y}px`
      els.sel.style.width = `${rect.width}px`
      els.sel.style.height = `${rect.height}px`
    } else {
      els.sel.hidden = true
    }

    const showHandles = Boolean(localSel) && isOwner && selectionInsideDisplay() && (!drag || drag.type !== 'new')
    els.handles.hidden = !showHandles

    const snapRect = (!selection && !drag && snapMode === 'window' && hoverWindow) ? intersect(hoverWindow, bounds) : null
    if (snapRect) {
      const rect = localRect(snapRect)
      els.snap.hidden = false
      els.snap.style.left = `${rect.x}px`
      els.snap.style.top = `${rect.y}px`
      els.snap.style.width = `${rect.width}px`
      els.snap.style.height = `${rect.height}px`
      els.snapLabel.textContent = windowLabel(hoverWindow)
    } else {
      els.snap.hidden = true
    }

    const showCross = !selection && !drag && pointer && contains(bounds, pointer) && !submitted
    els.crossX.hidden = !showCross
    els.crossY.hidden = !showCross
    if (showCross) {
      els.crossX.style.left = `${pointer.x - bounds.x}px`
      els.crossY.style.top = `${pointer.y - bounds.y}px`
    }

    if (selection && localSel && !submitted) {
      const local = localRect(localSel)
      const w = Math.max(1, Math.round(selection.width * pixelRatio))
      const h = Math.max(1, Math.round(selection.height * pixelRatio))
      els.size.hidden = false
      els.size.textContent = `${w} × ${h}`
      const badgeWidth = els.size.offsetWidth || 80
      const left = clamp(local.x + local.width / 2 - badgeWidth / 2, 6, Math.max(6, bounds.width - badgeWidth - 6))
      let top = local.y - 34
      if (top < 6) top = local.y + 8
      els.size.style.left = `${left}px`
      els.size.style.top = `${Math.max(4, top)}px`
    } else {
      els.size.hidden = true
    }

    if (anno) anno.draw({ editable: editingAllowed(), selection })
    renderHelper()
  }

  function renderHelper() {
    if (submitted || !hasFrame) {
      els.helper.hidden = true
      return
    }
    els.helper.hidden = false
    if (selection) {
      els.helper.classList.add('is-subtle')
      if (editingAllowed()) els.helperMain.textContent = '拖拽绘制标注 · 拖动边框调整选区 · ↵ 复制 · ⌘S 保存 · Esc 取消'
      else els.helperMain.textContent = isOwner
        ? '拖动边框调整 · 拖动内部移动 · 双击或 ↵ 完成 · Esc 取消'
        : '双击或 ↵ 完成 · Esc 取消'
      return
    }
    els.helper.classList.remove('is-subtle')
    els.helperMain.textContent = snapMode === 'window'
      ? '点击窗口选中 · 拖拽选择区域 · F 全屏 · Esc 取消'
      : '拖拽选择区域 · 点击全屏捕获 · F 全屏 · Esc 取消'
    els.snapState.textContent = snapMode === 'window' ? '窗口' : '关闭'
    els.snapState.classList.toggle('is-window', snapMode === 'window')
    els.snapState.classList.toggle('is-off', snapMode !== 'window')
  }

  function updateCursor() {
    let cursor = 'crosshair'
    if (isOwner && selection && pointer) {
      if (selectionInsideDisplay()) {
        const handle = hitHandle(pointer)
        if (handle) cursor = HANDLE_CURSORS[handle] || 'crosshair'
      }
      if (editingAllowed()) {
        if (!cursor || cursor === 'crosshair') {
          cursor = contains(selection, pointer) && anno ? anno.cursorAt(pointer, true) : 'default'
        }
      } else if (cursor === 'crosshair' && contains(selection, pointer)) cursor = 'move'
    }
    els.stage.style.cursor = cursor
  }

  function finishCapture(action) {
    if (submitted || composing || !selection) return
    if (editingAllowed() && anno) {
      submitted = true
      render()
      anno.renderFinal(action).then(bytes => {
        if (bytes && bytes.length) api.final(action, bytes)
        else { submitted = false; render() }
      }).catch(() => {
        submitted = false
        render()
      })
      return
    }
    confirm()
  }

  function confirm() {
    if (submitted || !selection || composing) return
    const rect = normalizeRect(selection)
    if (!rect || rect.width < 1 || rect.height < 1) return
    submitted = true
    els.helper.hidden = true
    els.size.hidden = true
    els.handles.hidden = true
    els.snap.hidden = true
    els.crossX.hidden = true
    els.crossY.hidden = true
    api.confirm({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
  }

  function cancel() {
    api.cancel()
  }

  function onPointerDown(event) {
    if (event.button !== 0 || submitted || composing) return
    if (event.target && event.target.closest && event.target.closest('.tl-root')) return
    api.focusWindow()
    const pt = clampToUnion(globalPoint(event))
    pointer = pt
    if (isOwner && selection) {
      const handle = selectionInsideDisplay() ? hitHandle(pt) : ''
      if (handle) {
        drag = { type: 'resize', handle, orig: { ...selection }, start: pt }
        try { els.stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
        hoverWindow = null
        render()
        event.preventDefault()
        return
      }
      if (editingAllowed() && anno) {
        if (anno.isTextEditing()) {
          anno.commitText()
          render()
          event.preventDefault()
          return
        }
        if (contains(selection, pt)) {
          if (anno.hasOpenPopover()) {
            render()
            event.preventDefault()
            return
          }
          if (anno.isMoveMode()) {
            drag = { type: 'move', orig: { ...selection }, offsetX: pt.x - selection.x, offsetY: pt.y - selection.y }
            try { els.stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
            hoverWindow = null
            render()
            event.preventDefault()
            return
          }
          const started = anno.begin(pt, event)
          if (started) {
            drag = { type: 'anno' }
            try { els.stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
          }
          hoverWindow = null
          render()
          event.preventDefault()
          return
        }
        if (anno.hasOpenPopover()) { render(); event.preventDefault(); return }
        event.preventDefault()
        return
      }
      if (contains(selection, pt)) {
        drag = { type: 'move', orig: { ...selection }, offsetX: pt.x - selection.x, offsetY: pt.y - selection.y }
        try { els.stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
        hoverWindow = null
        render()
        event.preventDefault()
        return
      }
    }
    if (anno) anno.reset()
    const clickWindow = (!selection && snapMode === 'window') ? windowAtPoint(pt) : null
    isOwner = true
    drag = { type: 'new', start: pt, moved: false, clickWindow }
    selection = null
    hoverWindow = null
    publishSelection()
    try { els.stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    render()
    event.preventDefault()
  }

  function onPointerMove(event) {
    if (submitted || composing) return
    const pt = clampToUnion(globalPoint(event))
    pointer = pt
    if (drag) {
      if (drag.type === 'anno') {
        if (anno) anno.move(pt, event)
        render()
        return
      }
      if (drag.type === 'new') {
        const moved = Math.abs(pt.x - drag.start.x) > 2 || Math.abs(pt.y - drag.start.y) > 2
        if (moved) drag.moved = true
        if (drag.moved) {
          selection = rectFromPoints(drag.start, pt, event.shiftKey)
          publishSelection()
        }
      } else if (drag.type === 'move') {
        const nx = clamp(pt.x - drag.offsetX, unionRect.x, unionRect.x + unionRect.width - drag.orig.width)
        const ny = clamp(pt.y - drag.offsetY, unionRect.y, unionRect.y + unionRect.height - drag.orig.height)
        selection = { x: nx, y: ny, width: drag.orig.width, height: drag.orig.height }
        publishSelection()
      } else if (drag.type === 'resize') {
        selection = resizeRect(drag.orig, drag.handle, pt)
        publishSelection()
      }
      render()
      return
    }
    updateHover()
    updateCursor()
    render()
  }

  function onPointerUp(event) {
    if (!drag) return
    const finished = drag
    drag = null
    try { els.stage.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    if (finished.type === 'anno') {
      if (anno) anno.end(clampToUnion(globalPoint(event)), event)
      updateCursor()
      render()
      return
    }
    if (finished.type === 'new') {
      if (!finished.moved || !selection || selection.width < 2 || selection.height < 2) {
        const win = finished.clickWindow || (snapMode === 'window' ? windowAtPoint(finished.start) : null)
        if (win) {
          const clipped = intersect(win, unionRect) || intersect(win, bounds)
          selection = clipped ? normalizeRect(clipped) : { ...bounds }
        } else {
          selection = { ...bounds }
        }
      }
      selection = normalizeRect(selection)
      isOwner = true
      publishSelection()
    }
    updateCursor()
    render()
  }

  function onDblClick(event) {
    if (submitted || composing) return
    if (event.target && event.target.closest && event.target.closest('.tl-root')) return
    const pt = globalPoint(event)
    if (!selection || !contains(selection, pt)) return
    api.focusWindow()
    if (editingAllowed() && anno) {
      if (anno.canQuickCopy()) finishCapture('both')
      return
    }
    confirm()
  }

  function onKeyDown(event) {
    if (submitted || composing) return
    if (event.target && event.target.closest && event.target.closest('.tl-text-input')) return
    const key = event.key
    const keyLower = String(key || '').toLowerCase()
    const mod = event.metaKey || event.ctrlKey
    const editing = editingAllowed() && anno
    if (editing) {
      if (mod && keyLower === 'z') {
        event.preventDefault()
        if (event.shiftKey) anno.redo(); else anno.undo()
        render()
        return
      }
      if (mod && keyLower === 'y') { event.preventDefault(); anno.redo(); render(); return }
      if (mod && keyLower === 'c') { event.preventDefault(); finishCapture('copy'); return }
      if (mod && keyLower === 's') { event.preventDefault(); finishCapture('save'); return }
      if (key === 'Enter') {
        event.preventDefault()
        if (!anno.isTextEditing()) finishCapture('both')
        return
      }
      if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault()
        if (anno.deleteSelected()) render()
        return
      }
    }
    if (key === 'Escape') {
      event.preventDefault()
      if (anno && anno.isTextEditing()) { anno.cancelText(); render(); return }
      if (anno && anno.hasOpenPopover()) { render(); return }
      cancel()
      return
    }
    if (key === 'Tab' && !selection) {
      event.preventDefault()
      snapMode = snapMode === 'window' ? 'off' : 'window'
      hoverWindow = null
      updateHover()
      render()
      return
    }
    if ((key === 'f' || key === 'F') && !mod && !event.altKey && !selection) {
      event.preventDefault()
      selection = { ...bounds }
      isOwner = true
      publishSelection()
      render()
      return
    }
    if (key === 'Enter' && !editing) {
      event.preventDefault()
      if (selection && selection.width >= 1 && selection.height >= 1) {
        confirm()
      } else {
        selection = { ...bounds }
        isOwner = true
        publishSelection()
        render()
      }
      return
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
      if (!selection || !isOwner) return
      event.preventDefault()
      const step = event.shiftKey ? 10 : 1
      let dx = 0
      let dy = 0
      if (key === 'ArrowLeft') dx = -step
      if (key === 'ArrowRight') dx = step
      if (key === 'ArrowUp') dy = -step
      if (key === 'ArrowDown') dy = step
      const nx = clamp(selection.x + dx, unionRect.x, unionRect.x + unionRect.width - selection.width)
      const ny = clamp(selection.y + dy, unionRect.y, unionRect.y + unionRect.height - selection.height)
      selection = { ...selection, x: nx, y: ny }
      publishSelection()
      render()
    }
  }

  function onContextMenu(event) {
    event.preventDefault()
    if (!submitted) cancel()
  }

  window.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  window.addEventListener('dblclick', onDblClick)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('contextmenu', onContextMenu)

  api.onSync(payload => {
    if (drag) return
    selection = payload.selection ? normalizeRect(payload.selection) : null
    isOwner = false
    hoverWindow = null
    render()
  })

  api.onCompose(async payload => {
    composing = true
    submitted = true
    els.composeMask.hidden = false
    els.helper.hidden = true
    els.size.hidden = true
    els.sel.hidden = true
    els.snap.hidden = true
    els.crossX.hidden = true
    els.crossY.hidden = true
    try {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Number(payload.width) || 1)
      canvas.height = Math.max(1, Number(payload.height) || 1)
      const ctx = canvas.getContext('2d')
      for (const part of payload.parts || []) {
        const img = new Image()
        img.src = part.dataUrl
        try { await img.decode() } catch { /* skip broken part */ }
        if (!img.naturalWidth || !img.naturalHeight) continue
        ctx.drawImage(img, Number(part.x) || 0, Number(part.y) || 0, Math.max(1, Number(part.width) || 1), Math.max(1, Number(part.height) || 1))
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const buffer = await blob.arrayBuffer()
      api.composed(new Uint8Array(buffer))
    } catch {
      api.composed(new Uint8Array())
    }
  })

  api.onInit(async payload => {
    config = payload
    bounds = payload.display?.bounds || bounds
    displays = Array.isArray(payload.displays) ? payload.displays : []
    unionRect = unionOf(displays.map(item => item.bounds))
    if (!displays.length) unionRect = { ...bounds }
    windows = Array.isArray(payload.windows) ? payload.windows : []
    pixelRatio = (Number(payload.pixelWidth) || bounds.width) / Math.max(1, bounds.width)
    render()
    api.shown()
  })

  api.onFrame(async payload => {
    if (!payload || !payload.png) return
    const blob = new Blob([payload.png], { type: 'image/png' })
    const url = URL.createObjectURL(blob)
    els.shot.src = url
    try { await els.shot.decode() } catch { /* render anyway */ }
    if (payload.pixelWidth) pixelRatio = Number(payload.pixelWidth) / Math.max(1, bounds.width)
    hasFrame = true
    els.shot.classList.add('is-ready')
    render()
  })

  api.onWindows(payload => {
    windows = Array.isArray(payload.windows) ? payload.windows : []
    updateHover()
    render()
  })

  api.loaded()
})()
