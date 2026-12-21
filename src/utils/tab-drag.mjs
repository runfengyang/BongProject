const SPRING_K = 380
const SPRING_C = 28

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function smoothstep(from, to, value) {
  const t = clamp((value - from) / (to - from), 0, 1)
  return t * t * (3 - 2 * t)
}

function stepSpring(spring, dt, eps = 0.05, veps = 0.3, k = SPRING_K, c = SPRING_C) {
  const accel = -k * (spring.x - spring.target) - c * spring.v
  spring.v += accel * dt
  spring.x += spring.v * dt
  return Math.abs(spring.x - spring.target) < eps && Math.abs(spring.v) < veps
}

function easeOutCubic(value) {
  const t = clamp(value, 0, 1)
  const inverted = 1 - t
  return 1 - inverted * inverted * inverted
}

export function settleDuration(from, to) {
  return clamp(100 + Math.abs(to - from) * 0.5, 110, 230)
}

/**
 * Release tween: cubic Hermite from `from` to `to` in `dur` ms, starting with `v0` px/s
 * and coming to rest on arrival. Replaces the spring settle so the drag ends in a fixed,
 * short time instead of waiting for an exponential tail (~400ms) to cross a sub-pixel
 * threshold, which read as a stall before the order committed.
 */
export function settleValue(from, to, v0, dur, t) {
  const s = clamp(t / dur, 0, 1)
  const span = Math.abs(to - from)
  const maxV = span < 4 ? 0 : (span * 1.5 + 24) / (dur / 1000)
  const v = clamp(v0, -maxV, maxV)
  const s2 = s * s
  const s3 = s2 * s
  return (2 * s3 - 3 * s2 + 1) * from + (s3 - 2 * s2 + s) * (dur / 1000) * v + (3 * s2 - 2 * s3) * to
}

export function tabInsertionIndex(slots, index, center) {
  let ins = 0
  for (let i = 0; i < slots.length; i++) {
    if (i === index) continue
    if (slots[i].center < center) ins++
  }
  return ins
}

export function tabShiftTargets(slots, index, ins) {
  const targets = new Array(slots.length).fill(0)
  for (let i = 0; i < slots.length; i++) {
    if (i === index) continue
    const j = i < index ? i : i - 1
    const finalIdx = j < ins ? j : j + 1
    targets[i] = slots[finalIdx].left - slots[i].left
  }
  return targets
}

export function cardPath(x, y, w, h, p) {
  const rt = 6 + 2.4 * p
  const rb = 6 + 8 * p
  const x0 = x
  const x1 = x + w
  const y0 = y
  const y1 = y + h
  return [
    `M ${x0 + rt} ${y0}`,
    `L ${x1 - rt} ${y0}`,
    `Q ${x1} ${y0} ${x1} ${y0 + rt}`,
    `L ${x1} ${y1 - rb}`,
    `Q ${x1} ${y1} ${x1 - rb} ${y1}`,
    `L ${x0 + rb} ${y1}`,
    `Q ${x0} ${y1} ${x0} ${y1 - rb}`,
    `L ${x0} ${y0 + rt}`,
    `Q ${x0} ${y0} ${x0 + rt} ${y0}`,
    'Z'
  ].join(' ')
}

/**
 * Pointer-driven floating-card drag reorder for tab strips.
 * DOM order stays untouched while dragging; the final order is committed through
 * `onReorder(keys)` (return a Promise, e.g. Vue `nextTick()`, so the ghost can hand
 * off to the real DOM nodes on the same frame).
 */
export function createFloatingTabDrag(container, options = {}) {
  if (!container) return { destroy() {} }
  const {
    itemSelector,
    ignoreSelector = '',
    layerClass = '',
    accent = '#2e6e8e',
    getZoom = () => 1,
    getAccent = () => accent,
    canDrag = () => true,
    isDisabled = () => false,
    onDragStart,
    onReorder,
    onCleanup
  } = options

  let pending = null
  let drag = null
  let settle = null
  let raf = 0
  let lastT = 0
  let suppressClickUntil = 0
  let committing = false
  let destroyed = false

  function onPointerDown(event) {
    if (event.button !== 0 || drag || settle || pending || committing || isDisabled()) return
    if (ignoreSelector && event.target.closest?.(ignoreSelector)) return
    const item = event.target.closest?.(itemSelector)
    if (!item || !container.contains(item)) return
    if (container.querySelectorAll(itemSelector).length < 2) return
    if (!canDrag(item, event)) return
    const rect = item.getBoundingClientRect()
    pending = {
      item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabDX: event.clientX - rect.left
    }
    const captureEl = event.target instanceof Element ? event.target : item
    try { captureEl.setPointerCapture(event.pointerId) } catch { /* synthetic pointer */ }
  }

  function onPointerMove(event) {
    if (pending && !drag) {
      if (event.pointerId !== pending.pointerId) return
      if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) < 5) return
      const p = pending
      pending = null
      startDrag(p.item, p.startX, p.startY, p.grabDX)
    }
    if (drag) moveDrag(event.clientX, event.clientY)
  }

  function onPointerUp(event) {
    if (pending && pending.pointerId === event.pointerId) pending = null
    if (drag) {
      suppressClickUntil = performance.now() + 320
      endDrag()
    }
  }

  function onClickCapture(event) {
    if (performance.now() < suppressClickUntil) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  function startDrag(item, startX, startY, grabDX) {
    const items = [...container.querySelectorAll(itemSelector)]
    const index = items.indexOf(item)
    if (index < 0) return
    const slots = items.map(node => {
      const r = node.getBoundingClientRect()
      return { node, left: r.left, top: r.top, width: r.width, height: r.height, center: r.left + r.width / 2 }
    })
    const base = slots[index]
    const zoom = Math.max(0.1, Number(getZoom()) || 1)

    const layer = document.createElement('div')
    layer.className = 'floating-tab-layer' + (layerClass ? ` ${layerClass}` : '')
    layer.innerHTML = '<svg class="floating-tab-svg" aria-hidden="true"><path class="floating-tab-shape"></path></svg>'

    const wrap = document.createElement('div')
    wrap.className = 'floating-tab-ghost-wrap'
    wrap.style.width = `${base.width}px`
    wrap.style.height = `${base.height}px`

    const ghost = item.cloneNode(true)
    ghost.classList.remove('active', 'dragging', 'drop-before', 'drop-after', 'is-copy-target', 'floating-tab-source')
    ghost.classList.add('floating-tab-ghost')
    ghost.removeAttribute('draggable')
    ghost.style.width = `${base.width / zoom}px`
    ghost.style.height = `${base.height / zoom}px`
    if (zoom !== 1) ghost.style.zoom = String(zoom)
    wrap.appendChild(ghost)
    layer.appendChild(wrap)

    const itemAccent = getAccent(item) || accent
    const path = layer.querySelector('.floating-tab-shape')
    path.style.fill = `color-mix(in srgb, ${itemAccent} 9%, #fff)`
    path.style.stroke = `color-mix(in srgb, ${itemAccent} 30%, transparent)`
    document.body.appendChild(layer)
    onDragStart?.(item)

    const springs = new Map()
    for (const node of items) {
      if (node === item) continue
      springs.set(node, { x: 0, v: 0, target: 0 })
    }
    item.classList.add('floating-tab-source')
    container.classList.add('is-floating-tab-dragging')
    document.documentElement.classList.add('is-floating-tab-dragging')

    drag = {
      item,
      items,
      slots,
      base,
      index,
      grabDX,
      startPointerY: startY,
      gx: base.left,
      gy: base.top,
      vx: 0,
      lastX: startX,
      lastXTime: performance.now(),
      springY: { x: base.top, v: 0, target: base.top - 4 },
      springP: { x: 0, v: 0, target: 0 },
      ins: index,
      layer,
      wrap,
      ghost,
      path,
      springs
    }
    updateShifts()
    ensureLoop()
  }

  function moveDrag(x, y) {
    const d = drag
    if (!d) return
    const now = performance.now()
    const dt = Math.max(1, now - d.lastXTime)
    d.vx = (x - d.lastX) / (dt / 1000)
    d.lastX = x
    d.lastXTime = now
    d.gx = x - d.grabDX
    const pull = clamp(d.startPointerY - y, -3, 28)
    d.springY.target = d.base.top - (4 + pull)
    updateShifts()
  }

  function updateShifts() {
    const d = drag
    if (!d) return
    const center = d.gx + d.base.width / 2
    d.ins = tabInsertionIndex(d.slots, d.index, center)
    const targets = tabShiftTargets(d.slots, d.index, d.ins)
    for (let i = 0; i < d.items.length; i++) {
      if (i === d.index) continue
      const spring = d.springs.get(d.items[i])
      if (spring) spring.target = targets[i]
    }
  }

  function endDrag() {
    const d = drag
    if (!d) return
    drag = null
    const target = d.slots[d.ins]
    const fromX = d.gx
    const duration = settleDuration(fromX, target.left)
    for (const spring of d.springs.values()) {
      spring.from = spring.x
      spring.to = spring.target
    }
    settle = {
      ...d,
      settleStart: performance.now(),
      settleDur: duration,
      fromX,
      fromVX: d.vx,
      fromY: d.gy,
      toX: target.left,
      toY: target.top,
      fromP: clamp(d.springP.x, 0, 1)
    }
    ensureLoop()
  }

  function renderGhost(d, p) {
    d.wrap.style.transform = `translate3d(${d.gx.toFixed(2)}px, ${d.gy.toFixed(2)}px, 0)`
    d.path.setAttribute('d', cardPath(d.gx, d.gy, d.base.width, d.base.height, p))
  }

  function ensureLoop() {
    if (raf || destroyed) return
    lastT = performance.now()
    const tick = now => {
      raf = 0
      const dt = clamp((now - lastT) / 1000, 0.001, 0.033)
      lastT = now
      let alive = false
      if (drag) {
        const cur = drag
        for (const [node, spring] of cur.springs) {
          const done = stepSpring(spring, dt)
          node.style.transform = `translateX(${spring.x.toFixed(2)}px)`
          if (!done) alive = true
        }
        if (now - cur.lastXTime > 70) cur.vx *= Math.pow(0.0001, dt)
        stepSpring(cur.springY, dt)
        cur.gy = cur.springY.x
        const lift = cur.base.top - cur.gy
        cur.springP.x = smoothstep(0.2, 3.5, lift)
        cur.springP.v = 0
        renderGhost(cur, clamp(cur.springP.x, 0, 1))
        alive = true
      } else if (settle) {
        const cur = settle
        const t = now - cur.settleStart
        const eased = easeOutCubic(t / cur.settleDur)
        cur.gx = settleValue(cur.fromX, cur.toX, cur.fromVX, cur.settleDur, t)
        cur.gy = cur.fromY + (cur.toY - cur.fromY) * eased
        renderGhost(cur, clamp(cur.fromP * (1 - eased), 0, 1))
        for (const [node, spring] of cur.springs) {
          const x = spring.from + (spring.to - spring.from) * eased
          node.style.transform = `translateX(${x.toFixed(2)}px)`
        }
        if (t >= cur.settleDur) {
          cur.gx = cur.toX
          cur.gy = cur.toY
          renderGhost(cur, 0)
          commitSettle()
        } else {
          alive = true
        }
      }
      if (alive && (drag || settle)) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
  }

  async function commitSettle() {
    if (!settle || committing || destroyed) return
    committing = true
    const d = settle
    const ordered = d.items.filter(node => node !== d.item)
    ordered.splice(d.ins, 0, d.item)
    const keys = ordered.map(node => node.dataset.dragKey)
    suppressClickUntil = performance.now() + 280
    try {
      await onReorder?.(keys)
    } catch { /* keep the strip usable even if reordering fails */ }
    if (destroyed) {
      committing = false
      return
    }
    for (const node of d.items) node.style.transform = ''
    d.item.classList.remove('floating-tab-source')
    d.layer.remove()
    container.classList.remove('is-floating-tab-dragging')
    document.documentElement.classList.remove('is-floating-tab-dragging')
    settle = null
    committing = false
    onCleanup?.()
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    pending = null
    for (const d of [drag, settle]) {
      if (!d) continue
      for (const node of d.items) node.style.transform = ''
      d.item?.classList.remove('floating-tab-source')
      d.layer?.remove()
    }
    drag = null
    settle = null
    container.classList.remove('is-floating-tab-dragging')
    document.documentElement.classList.remove('is-floating-tab-dragging')
    container.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    container.removeEventListener('click', onClickCapture, true)
  }

  container.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  container.addEventListener('click', onClickCapture, true)

  return { destroy }
}
