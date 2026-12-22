(() => {
  const ICON_PATHS = {
    select: '<path d="M6 3.5 18 12l-5.2 1.2L15.5 19l-2 .9-2.8-5.7L6 17.5Z" fill="currentColor" stroke="none"/>',
    pencil: '<path d="M4 20l1.1-4.1L16.2 4.8a2 2 0 0 1 2.9 0l.1.1a2 2 0 0 1 0 2.9L8 18.9Z"/><path d="m14.6 6.4 3 3"/>',
    line: '<path d="M5 19 19 5"/>',
    arrow: '<path d="M5 19 19 5M19 5h-6M19 5v6"/>',
    rectangle: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6.5"/>',
    marker: '<path d="M9 15 4 20l1-4 9.5-9.5a1.6 1.6 0 0 1 2.3 0l.7.7a1.6 1.6 0 0 1 0 2.3Z"/><path d="M8 9h8M11 5v8" opacity=".55"/>',
    text: '<path d="M5 6V4.5h14V6M12 4.5V20M9.5 20h5"/>',
    number: '<circle cx="12" cy="12" r="8.2"/><path d="M11 8.6 12.6 7.4V16"/>',
    censor: '<rect x="4" y="4" width="7" height="7" fill="currentColor" stroke="none"/><rect x="13" y="4" width="7" height="7"/><rect x="4" y="13" width="7" height="7"/><rect x="13" y="13" width="7" height="7" fill="currentColor" stroke="none"/>',
    highlight: '<circle cx="12" cy="12" r="3.4"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/>',
    loupe: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/>',
    stamp: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 10h.01M15.5 10h.01M8 14.5c1 1.3 2.3 2 4 2s3-.7 4-2"/>',
    colorSampler: '<path d="m14.5 5.5 4 4M5 19l1-4 8.2-8.2a1.8 1.8 0 0 1 2.6 0l.4.4a1.8 1.8 0 0 1 0 2.6L9 18Z"/>',
    measure: '<rect x="3" y="9" width="18" height="6" rx="1.2"/><path d="M7 9v2.4M10.5 9v3.4M14 9v2.4M17.5 9v3.4"/>',
    undo: '<path d="M9 7 5 11l4 4"/><path d="M5 11h8.5a4.5 4.5 0 0 1 0 9H11"/>',
    redo: '<path d="m15 7 4 4-4 4"/><path d="M19 11h-8.5a4.5 4.5 0 0 0 0 9H13"/>',
    cancel: '<path d="m6 6 12 12M18 6 6 18"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    save: '<path d="M12 4v10m0 0-3.5-3.5M12 14l3.5-3.5M5 17v2.5h14V17"/>',
    move: '<path d="M12 3v18M3 12h18M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>'
  }

  const LAST_TOOL_KEY = 'bongshot.lastTool'
  function loadLastTool() {
    try {
      const saved = window.localStorage.getItem(LAST_TOOL_KEY)
      return TOOLS.some(([id]) => id === saved) ? saved : 'select'
    } catch { return 'select' }
  }
  function saveLastTool(tool) {
    try { window.localStorage.setItem(LAST_TOOL_KEY, tool) } catch { /* 无存储时只保留本次会话 */ }
  }

  const TOOLS = [
    ['select', '选择/移动标注'],
    ['pencil', '画笔'],
    ['line', '直线'],
    ['arrow', '箭头'],
    ['rectangle', '矩形'],
    ['ellipse', '椭圆'],
    ['marker', '马克笔'],
    ['text', '文字'],
    ['number', '编号'],
    ['censor', '遮挡（马赛克/模糊/纯色/擦除）'],
    ['highlight', '聚光灯'],
    ['loupe', '放大镜'],
    ['stamp', '贴纸/表情'],
    ['colorSampler', '取色器'],
    ['measure', '测量']
  ]

  const PALETTE = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#5856d6', '#af52de', '#ff2d55', '#ffffff', '#c7c7cc', '#8e8e93', '#1c1c1e']
  const EMOJIS = ['😀', '😅', '👍', '👎', '✅', '❌', '❤️', '⭐', '🔥', '💡', '⚠️', '❓', '❗', '🎯', '🚀', '📌']
  const LINE_STYLES = [['solid', '实线'], ['dashed', '虚线'], ['dotted', '点线']]
  const ARROW_STYLES = [['single', '→'], ['thick', '➤'], ['double', '↔'], ['open', '›'], ['tail', '○→'], ['sketchy', '~→']]
  const FILL_STYLES = [['stroke', '描边'], ['strokeAndFill', '描边+填充'], ['fill', '填充']]
  const CENSOR_MODES = [['pixelate', '马赛克'], ['blur', '模糊'], ['solid', '纯色'], ['erase', '擦除']]
  const NUMBER_FORMATS = [['decimal', '1'], ['roman', 'I'], ['alpha', 'A'], ['alphaLower', 'a']]
  const TEXT_ALIGNS = [['left', '左'], ['center', '中'], ['right', '右']]

  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`
  }
  function clamp(v, min, max) { return max < min ? min : Math.max(min, Math.min(max, v)) }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y) }
  function normRect(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }
  }
  function hexToRgb(hex) {
    const value = String(hex || '#000000').replace('#', '')
    const full = value.length === 3 ? value.split('').map(c => c + c).join('') : value.padEnd(6, '0').slice(0, 6)
    const n = parseInt(full, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  function withAlpha(hex, alpha) {
    const [r, g, b] = hexToRgb(hex)
    return `rgba(${r},${g},${b},${clamp(Number(alpha) || 0, 0, 1)})`
  }
  function rgbToHex(r, g, b) {
    const h = v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')
    return `#${h(r)}${h(g)}${h(b)}`
  }
  function luminance(hex) {
    const [r, g, b] = hexToRgb(hex)
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255
  }
  function roman(n) {
    const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
    let value = Math.max(1, Math.min(3999, Math.round(n)))
    let out = ''
    for (const [num, sym] of table) while (value >= num) { out += sym; value -= num }
    return out
  }
  function alphaLabel(n, upper) {
    const idx = (Math.max(1, Math.round(n)) - 1) % 26
    return String.fromCharCode((upper ? 65 : 97) + idx)
  }
  function formatNumber(n, format) {
    if (format === 'roman') return roman(n)
    if (format === 'alpha') return alphaLabel(n, true)
    if (format === 'alphaLower') return alphaLabel(n, false)
    return String(n)
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(Math.max(0, r || 0), Math.min(w, h) / 2)
    ctx.beginPath()
    ctx.moveTo(x + rad, y)
    ctx.arcTo(x + w, y, x + w, y + h, rad)
    ctx.arcTo(x + w, y + h, x, y + h, rad)
    ctx.arcTo(x, y + h, x, y, rad)
    ctx.arcTo(x, y, x + w, y, rad)
    ctx.closePath()
  }
  function setLineDash(ctx, style, width) {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (style === 'dashed') ctx.setLineDash([Math.max(1, width * 3), Math.max(1, width * 2)])
    else if (style === 'dotted') { ctx.lineCap = 'round'; ctx.setLineDash([0, Math.max(6, width * 2)]) }
    else ctx.setLineDash([])
  }
  function chaikin(points, iterations = 2) {
    let pts = points
    for (let it = 0; it < iterations; it += 1) {
      if (pts.length < 3) break
      const out = [pts[0]]
      for (let i = 0; i < pts.length - 1; i += 1) {
        const p = pts[i]
        const q = pts[i + 1]
        out.push({ x: p.x * 0.75 + q.x * 0.25, y: p.y * 0.75 + q.y * 0.25 })
        out.push({ x: p.x * 0.25 + q.x * 0.75, y: p.y * 0.25 + q.y * 0.75 })
      }
      out.push(pts[pts.length - 1])
      pts = out
    }
    return pts
  }
  function constrainSquare(start, end) {
    let dx = end.x - start.x
    let dy = end.y - start.y
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    dx = (dx < 0 ? -1 : 1) * side
    dy = (dy < 0 ? -1 : 1) * side
    return { x: start.x + dx, y: start.y + dy }
  }
  function snap45(start, end) {
    const angle = Math.atan2(end.y - start.y, end.x - start.x)
    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4)
    const len = dist(start, end)
    return { x: start.x + Math.cos(snapped) * len, y: start.y + Math.sin(snapped) * len }
  }
  function defaultFont(bold, italic, size) {
    return `${italic ? 'italic ' : ''}${bold ? '700' : '400'} ${size}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif`
  }

  // ---------------------------------------------------------------------
  // Drawing (Canvas 2D port of macshot's Annotation.draw)
  // ---------------------------------------------------------------------

  let samplerCache = { image: null, width: 0, height: 0, ctx: null }

  function pixelAt(env, gx, gy) {
    const image = env.image
    if (!image || !image.naturalWidth) return null
    if (samplerCache.image !== image || samplerCache.width !== image.naturalWidth || samplerCache.height !== image.naturalHeight) {
      const c = document.createElement('canvas')
      c.width = image.naturalWidth
      c.height = image.naturalHeight
      const cctx = c.getContext('2d', { willReadFrequently: true })
      cctx.drawImage(image, 0, 0)
      samplerCache = { image, width: c.width, height: c.height, ctx: cctx }
    }
    const px = clamp(Math.floor((gx - env.bounds.x) * env.ratio), 0, samplerCache.width - 1)
    const py = clamp(Math.floor((gy - env.bounds.y) * env.ratio), 0, samplerCache.height - 1)
    try {
      const data = samplerCache.ctx.getImageData(px, py, 1, 1).data
      return [data[0], data[1], data[2], data[3]]
    } catch { return null }
  }

  function sampleRgb(env, gx, gy) {
    const p = pixelAt(env, gx, gy)
    return p ? [p[0], p[1], p[2]] : [128, 128, 128]
  }
  function avgRgb(list) {
    const total = list.reduce((acc, c) => [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2]], [0, 0, 0])
    return total.map(v => v / Math.max(1, list.length))
  }

  function drawFreeform(ctx, ann, alpha, width) {
    const pts = ann.points || []
    if (!pts.length) return
    const color = withAlpha(ann.color, 1)
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = width
    setLineDash(ctx, ann.lineStyle, width)
    if (pts.length === 1) {
      ctx.beginPath()
      ctx.arc(pts[0].x, pts[0].y, width / 2, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      return
    }
    ctx.beginPath()
    ctx.moveTo(pts[0].x, pts[0].y)
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y)
    ctx.stroke()
    ctx.restore()
  }

  function drawLine(ctx, ann) {
    const color = withAlpha(ann.color, ann.opacity)
    const sw = ann.strokeWidth
    const draw = () => {
      ctx.beginPath()
      ctx.moveTo(ann.start.x, ann.start.y)
      ctx.lineTo(ann.end.x, ann.end.y)
    }
    ctx.save()
    if (ann.outlineEnabled) {
      draw()
      ctx.setLineDash([])
      ctx.lineWidth = sw + 6
      ctx.strokeStyle = 'rgba(255,255,255,.95)'
      ctx.lineCap = 'round'
      ctx.stroke()
    }
    draw()
    ctx.lineWidth = sw
    ctx.strokeStyle = color
    setLineDash(ctx, ann.lineStyle, sw)
    ctx.stroke()
    ctx.restore()
  }

  function arrowPolyline(ctx, pts, width, style) {
    ctx.beginPath()
    ctx.moveTo(pts[0].x, pts[0].y)
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y)
    ctx.lineWidth = width
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.setLineDash([])
    ctx.strokeStyle = style
    ctx.stroke()
  }

  function drawArrow(ctx, ann) {
    const color = withAlpha(ann.color, ann.opacity)
    const sw = ann.strokeWidth
    const first = ann.arrowReversed ? ann.end : ann.start
    const last = ann.arrowReversed ? ann.start : ann.end
    const totalLen = dist(first, last)
    if (totalLen < 1) return
    const style = ann.arrowStyle || 'single'

    if (style === 'thick') {
      const rawTailHalf = Math.max(2, sw * 0.5)
      const rawShaftHalf = Math.max(4, sw * 1.5)
      const rawHeadHalf = rawShaftHalf * 2
      const fitScale = Math.min(1, totalLen / Math.max(1, rawHeadHalf * 2 * 1.5))
      const tailHalf = rawTailHalf * fitScale
      const shaftHalf = rawShaftHalf * fitScale
      const headHalf = rawHeadHalf * fitScale
      const headLen = Math.min(totalLen * 0.35, headHalf * 1.8)
      const dir = { x: (last.x - first.x) / totalLen, y: (last.y - first.y) / totalLen }
      const perp = { x: -dir.y, y: dir.x }
      const headBase = { x: last.x - dir.x * headLen, y: last.y - dir.y * headLen }
      const points = [
        { x: first.x + perp.x * tailHalf, y: first.y + perp.y * tailHalf },
        { x: headBase.x + perp.x * shaftHalf, y: headBase.y + perp.y * shaftHalf },
        { x: headBase.x + perp.x * headHalf, y: headBase.y + perp.y * headHalf },
        last,
        { x: headBase.x - perp.x * headHalf, y: headBase.y - perp.y * headHalf },
        { x: headBase.x - perp.x * shaftHalf, y: headBase.y - perp.y * shaftHalf },
        { x: first.x - perp.x * tailHalf, y: first.y - perp.y * tailHalf }
      ]
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(points[0].x, points[0].y)
      for (const p of points.slice(1)) ctx.lineTo(p.x, p.y)
      ctx.closePath()
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      if (ann.outlineEnabled) {
        ctx.lineWidth = 6
        ctx.strokeStyle = 'rgba(255,255,255,.95)'
        ctx.stroke()
      }
      ctx.fillStyle = color
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = color
      ctx.stroke()
      ctx.restore()
      return
    }

    if (style === 'sketchy') {
      const seed = ann.seed || 1
      const wobbleAmp = Math.min(Math.max(sw * 0.18, 0.45), 1.8)
      const phaseA = (seed % 1000) / 1000 * Math.PI * 2
      const phaseB = ((seed >> 3) % 1000) / 1000 * Math.PI * 2
      const nx0 = -(last.y - first.y) / totalLen
      const ny0 = (last.x - first.x) / totalLen
      const headLen = Math.min(Math.max(Math.max(1.2, sw) * 4.3, 13), totalLen * 0.27)
      const shaftEnd = Math.max(0, totalLen - headLen - Math.min(2, totalLen * 0.025))
      const steps = Math.max(10, Math.min(100, Math.round(totalLen / 6)))
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.lineWidth = Math.max(1.2, sw)
      ctx.beginPath()
      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps
        const distance = shaftEnd * t
        const x = first.x + (last.x - first.x) * (distance / totalLen)
        const y = first.y + (last.y - first.y) * (distance / totalLen)
        const taper = Math.pow(Math.sin(t * Math.PI), 0.85)
        const wobble = Math.sin(t * 8.5 + phaseA) * wobbleAmp + Math.sin(t * 19 + phaseB) * wobbleAmp * 0.24
        const px = x + nx0 * wobble * taper
        const py = y + ny0 * wobble * taper
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py)
      }
      ctx.stroke()
      const dx = (last.x - first.x) / totalLen
      const dy = (last.y - first.y) / totalLen
      const nx = -dy
      const ny = dx
      const spread = Math.max(sw * 2.6, 8)
      const leftBase = { x: last.x - dx * headLen + nx * spread, y: last.y - dy * headLen + ny * spread }
      const rightBase = { x: last.x - dx * headLen - nx * spread * 0.88, y: last.y - dy * headLen - ny * spread * 0.88 }
      ctx.beginPath()
      ctx.moveTo(leftBase.x, leftBase.y)
      ctx.lineTo(last.x, last.y)
      ctx.lineTo(rightBase.x, rightBase.y)
      ctx.lineWidth = Math.max(1.2, sw) * 0.92
      ctx.stroke()
      ctx.restore()
      return
    }

    const arrowLen = Math.min(Math.max(14, sw * 5), Math.max(4, totalLen * 0.45))
    const headAngle = Math.PI / 6
    const endAngle = Math.atan2(last.y - first.y, last.x - first.x)
    const ep1 = { x: last.x - arrowLen * Math.cos(endAngle - headAngle), y: last.y - arrowLen * Math.sin(endAngle - headAngle) }
    const ep2 = { x: last.x - arrowLen * Math.cos(endAngle + headAngle), y: last.y - arrowLen * Math.sin(endAngle + headAngle) }
    const endBase = { x: (ep1.x + ep2.x) / 2, y: (ep1.y + ep2.y) / 2 }
    let startBase = first
    let sp1 = first
    let sp2 = first
    const isDouble = style === 'double'
    if (isDouble) {
      const startAngle = Math.atan2(first.y - last.y, first.x - last.x)
      sp1 = { x: first.x - arrowLen * Math.cos(startAngle - headAngle), y: first.y - arrowLen * Math.sin(startAngle - headAngle) }
      sp2 = { x: first.x - arrowLen * Math.cos(startAngle + headAngle), y: first.y - arrowLen * Math.sin(startAngle + headAngle) }
      startBase = { x: (sp1.x + sp2.x) / 2, y: (sp1.y + sp2.y) / 2 }
    }
    const lineStart = isDouble ? startBase : first
    const tailRadius = Math.max(4, sw * 2)
    ctx.save()
    const shaft = () => {
      ctx.beginPath()
      ctx.moveTo(lineStart.x, lineStart.y)
      ctx.lineTo(endBase.x, endBase.y)
    }
    if (ann.outlineEnabled) {
      shaft()
      ctx.setLineDash([])
      ctx.lineWidth = sw + 6
      ctx.strokeStyle = 'rgba(255,255,255,.95)'
      ctx.lineWidth = sw + 6
      ctx.stroke()
    }
    shaft()
    ctx.lineWidth = sw
    ctx.strokeStyle = color
    setLineDash(ctx, ann.lineStyle, sw)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = color
    ctx.strokeStyle = color
    const fillHead = (tip, a, b) => {
      ctx.beginPath()
      ctx.moveTo(tip.x, tip.y)
      ctx.lineTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.closePath()
      ctx.fill()
    }
    if (style === 'open') {
      ctx.beginPath()
      ctx.moveTo(ep1.x, ep1.y)
      ctx.lineTo(last.x, last.y)
      ctx.lineTo(ep2.x, ep2.y)
      ctx.lineWidth = sw
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke()
    } else {
      fillHead(last, ep1, ep2)
      if (isDouble) fillHead(first, sp1, sp2)
    }
    if (style === 'tail') {
      ctx.beginPath()
      ctx.arc(first.x, first.y, tailRadius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  function drawShape(ctx, ann, ellipse) {
    const r = normRect(ann.start, ann.end)
    if (r.width < 0.5 || r.height < 0.5) return
    const color = withAlpha(ann.color, ann.opacity)
    const sw = ann.strokeWidth
    const fillStyle = ann.rectFillStyle || 'stroke'
    const path = () => {
      if (ellipse) {
        ctx.beginPath()
        ctx.ellipse(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2, 0, 0, Math.PI * 2)
      } else {
        const radius = Math.min(ann.cornerRadius || 0, Math.min(r.width, r.height) / 2)
        roundRectPath(ctx, r.x, r.y, r.width, r.height, radius)
      }
    }
    ctx.save()
    if (fillStyle === 'fill' || ann.tool === 'filledRectangle') {
      if (ann.outlineEnabled) {
        path()
        ctx.setLineDash([])
        ctx.lineWidth = sw + 6
        ctx.strokeStyle = 'rgba(255,255,255,.95)'
        ctx.lineJoin = 'round'
        ctx.stroke()
      }
      path()
      ctx.fillStyle = color
      ctx.fill()
      ctx.restore()
      return
    }
    if (fillStyle === 'strokeAndFill') {
      path()
      ctx.fillStyle = withAlpha(ann.color, ann.opacity * 0.5)
      ctx.fill()
    }
    if (ann.outlineEnabled) {
      path()
      ctx.setLineDash([])
      ctx.lineWidth = sw + 6
      ctx.strokeStyle = 'rgba(255,255,255,.95)'
      ctx.lineJoin = 'round'
      ctx.stroke()
    }
    path()
    ctx.lineWidth = sw
    ctx.strokeStyle = color
    setLineDash(ctx, ann.lineStyle, sw)
    ctx.stroke()
    ctx.restore()
  }

  function measureTextBlock(ctx, ann) {
    ctx.save()
    ctx.font = defaultFont(ann.bold, ann.italic, ann.fontSize)
    const lines = String(ann.text || '').split('\n')
    const widths = lines.map(line => ctx.measureText(line || ' ').width)
    ctx.restore()
    return { lines, widths, width: Math.max(1, ...widths), lineHeight: ann.fontSize * 1.3 }
  }

  function drawText(ctx, ann) {
    const text = String(ann.text || '')
    if (!text) return
    const { lines, widths, width, lineHeight } = measureTextBlock(ctx, ann)
    const height = lines.length * lineHeight
    const x = ann.start.x
    const y = ann.start.y
    ctx.save()
    if (ann.textBg) {
      ctx.fillStyle = 'rgba(0,0,0,.5)'
      roundRectPath(ctx, x - 4, y - 4, width + 8, height + 8, 4)
      ctx.fill()
    }
    ctx.font = defaultFont(ann.bold, ann.italic, ann.fontSize)
    ctx.textBaseline = 'top'
    const color = withAlpha(ann.color, ann.opacity)
    lines.forEach((line, i) => {
      let drawX = x
      let align = 'left'
      if (ann.align === 'center') { drawX = x + width / 2; align = 'center' }
      else if (ann.align === 'right') { drawX = x + width; align = 'right' }
      ctx.textAlign = align
      const drawY = y + i * lineHeight
      if (ann.textOutline) {
        ctx.lineWidth = 3
        ctx.strokeStyle = 'rgba(255,255,255,.92)'
        ctx.lineJoin = 'round'
        ctx.strokeText(line, drawX, drawY)
      }
      ctx.fillStyle = color
      ctx.fillText(line, drawX, drawY)
    })
    ctx.restore()
  }

  function drawNumber(ctx, ann) {
    const radius = 8 + ann.strokeWidth * 3
    const center = ann.start
    const end = ann.end
    const color = withAlpha(ann.color, ann.opacity)
    const dark = luminance(ann.color) > 0.6
    ctx.save()
    const dx = end.x - center.x
    const dy = end.y - center.y
    const d = Math.hypot(dx, dy)
    if (d > radius + 3) {
      const angle = Math.atan2(dy, dx)
      const perp = angle + Math.PI / 2
      const baseHalf = radius * 0.55
      const p1 = { x: center.x + Math.cos(perp) * baseHalf, y: center.y + Math.sin(perp) * baseHalf }
      const p2 = { x: center.x - Math.cos(perp) * baseHalf, y: center.y - Math.sin(perp) * baseHalf }
      ctx.beginPath()
      ctx.moveTo(p1.x, p1.y)
      ctx.lineTo(end.x, end.y)
      ctx.lineTo(p2.x, p2.y)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
    }
    ctx.beginPath()
    ctx.arc(center.x, center.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
    ctx.font = `700 ${radius * 1.1}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = dark ? '#000' : '#fff'
    ctx.fillText(formatNumber(ann.number || 1, ann.numberFormat || 'decimal'), center.x, center.y + 1)
    ctx.restore()
  }

  function drawCensor(ctx, ann, env) {
    const r = normRect(ann.start, ann.end)
    if (r.width < 1 || r.height < 1) return
    const mode = ann.censorMode || 'pixelate'
    if (mode === 'solid') {
      ctx.save()
      ctx.fillStyle = withAlpha(ann.color, 1)
      ctx.fillRect(r.x, r.y, r.width, r.height)
      ctx.restore()
      return
    }
    const img = env.image
    if (!img || !img.naturalWidth) return
    const ib = env.bounds
    const ratio = env.ratio
    const sx = (r.x - ib.x) * ratio
    const sy = (r.y - ib.y) * ratio
    const sw = r.width * ratio
    const sh = r.height * ratio
    ctx.save()
    ctx.beginPath()
    ctx.rect(r.x, r.y, r.width, r.height)
    ctx.clip()
    if (mode === 'pixelate') {
      const tinyW = Math.max(1, Math.ceil(r.width / 4))
      const tinyH = Math.max(1, Math.ceil(r.height / 4))
      const tiny = document.createElement('canvas')
      tiny.width = tinyW
      tiny.height = tinyH
      const tctx = tiny.getContext('2d')
      tctx.drawImage(img, sx, sy, sw, sh, 0, 0, tinyW, tinyH)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(tiny, r.x, r.y, r.width, r.height)
      ctx.imageSmoothingEnabled = true
    } else if (mode === 'blur') {
      const blur = Math.max(10, Math.min(r.width, r.height) * 0.03)
      const margin = Math.min(40, blur)
      ctx.filter = `blur(${blur}px)`
      ctx.drawImage(img, sx - margin * ratio, sy - margin * ratio, sw + margin * 2 * ratio, sh + margin * 2 * ratio,
        r.x - margin, r.y - margin, r.width + margin * 2, r.height + margin * 2)
      ctx.filter = 'none'
    } else if (mode === 'erase') {
      const tl = sampleRgb(env, r.x, r.y)
      const tr = sampleRgb(env, r.x + r.width, r.y)
      const bl = sampleRgb(env, r.x, r.y + r.height)
      const br = sampleRgb(env, r.x + r.width, r.y + r.height)
      const left = avgRgb([tl, bl])
      const right = avgRgb([tr, br])
      const top = avgRgb([tl, tr])
      const bottom = avgRgb([bl, br])
      const gradH = ctx.createLinearGradient(r.x, 0, r.x + r.width, 0)
      gradH.addColorStop(0, `rgb(${left.map(Math.round).join(',')})`)
      gradH.addColorStop(1, `rgb(${right.map(Math.round).join(',')})`)
      ctx.fillStyle = gradH
      ctx.fillRect(r.x, r.y, r.width, r.height)
      const gradV = ctx.createLinearGradient(0, r.y, 0, r.y + r.height)
      gradV.addColorStop(0, `rgba(${top.map(Math.round).join(',')},.45)`)
      gradV.addColorStop(1, `rgba(${bottom.map(Math.round).join(',')},.45)`)
      ctx.fillStyle = gradV
      ctx.fillRect(r.x, r.y, r.width, r.height)
    }
    ctx.restore()
  }

  function drawHighlight(ctx, ann) {
    const r = normRect(ann.start, ann.end)
    if (r.width < 1 || r.height < 1) return
    ctx.save()
    ctx.strokeStyle = 'rgba(255,255,255,.65)'
    ctx.lineWidth = 1.5
    ctx.setLineDash(ann.lineStyle === 'solid' ? [] : [4, 4])
    ctx.strokeRect(r.x, r.y, r.width, r.height)
    ctx.restore()
  }

  function drawMeasure(ctx, ann, env) {
    const d = dist(ann.start, ann.end)
    if (d < 1) return
    const color = withAlpha(ann.color, ann.opacity)
    const dx = ann.end.x - ann.start.x
    const dy = ann.end.y - ann.start.y
    const angle = Math.atan2(dy, dx)
    const perp = angle + Math.PI / 2
    const cap = 6
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(ann.start.x, ann.start.y)
    ctx.lineTo(ann.end.x, ann.end.y)
    ctx.moveTo(ann.start.x - Math.cos(perp) * cap, ann.start.y - Math.sin(perp) * cap)
    ctx.lineTo(ann.start.x + Math.cos(perp) * cap, ann.start.y + Math.sin(perp) * cap)
    ctx.moveTo(ann.end.x - Math.cos(perp) * cap, ann.end.y - Math.sin(perp) * cap)
    ctx.lineTo(ann.end.x + Math.cos(perp) * cap, ann.end.y + Math.sin(perp) * cap)
    ctx.stroke()
    const ratio = env.ratio || 1
    const px = Math.round(Math.abs(dx) * ratio)
    const py = Math.round(Math.abs(dy) * ratio)
    let label
    if (px < 3) label = `${py}px`
    else if (py < 3) label = `${px}px`
    else label = `${Math.round(d * ratio)}px (${px} × ${py})`
    ctx.font = '600 11px ui-monospace, "SF Mono", Menlo, monospace'
    const w = ctx.measureText(label).width
    const pad = 4
    const lx = (ann.start.x + ann.end.x) / 2 + Math.cos(perp) * 12 - w / 2
    const ly = (ann.start.y + ann.end.y) / 2 + Math.sin(perp) * 12 - 7
    ctx.fillStyle = 'rgba(0,0,0,.75)'
    roundRectPath(ctx, lx - pad, ly - pad / 2, w + pad * 2, 18, 4)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(label, lx, ly + 1)
    ctx.restore()
  }

  function drawLoupe(ctx, ann, env) {
    const img = env.image
    if (!img || !img.naturalWidth) return
    const size = ann.lensSize || 120
    const mag = Math.max(1.1, ann.mag || 2)
    const center = ann.start
    const ratio = env.ratio
    const ib = env.bounds
    const src = ann.source
    const sampleCenter = src ? { x: src.x, y: src.y } : center
    const sampleSize = size / mag
    ctx.save()
    if (src && src.size > 2) {
      const srcR = src.size / 2
      const lensR = size / 2
      const dx = center.x - src.x
      const dy = center.y - src.y
      const d = Math.hypot(dx, dy)
      if (d > srcR + lensR) {
        const ux = dx / d
        const uy = dy / d
        ctx.beginPath()
        ctx.moveTo(src.x + ux * srcR, src.y + uy * srcR)
        ctx.lineTo(center.x - ux * lensR, center.y - uy * lensR)
        ctx.lineWidth = 2
        ctx.strokeStyle = 'rgba(255,255,255,.95)'
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(src.x, src.y, srcR, 0, Math.PI * 2)
      ctx.lineWidth = 2
      ctx.strokeStyle = 'rgba(255,255,255,.95)'
      ctx.stroke()
    }
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,.35)'
    ctx.shadowBlur = 12
    ctx.shadowOffsetY = 3
    ctx.beginPath()
    ctx.arc(center.x, center.y, size / 2, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'
    ctx.fill()
    ctx.restore()
    const rect = { x: center.x - size / 2, y: center.y - size / 2, width: size, height: size }
    ctx.save()
    ctx.beginPath()
    ctx.arc(center.x, center.y, size / 2, 0, Math.PI * 2)
    ctx.clip()
    const sX = (sampleCenter.x - sampleSize / 2 - ib.x) * ratio
    const sY = (sampleCenter.y - sampleSize / 2 - ib.y) * ratio
    const sSize = sampleSize * ratio
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(img, sX, sY, sSize, sSize, rect.x, rect.y, size, size)
    ctx.restore()
    ctx.beginPath()
    ctx.arc(center.x, center.y, size / 2 - 2, 0, Math.PI * 2)
    ctx.lineWidth = 3
    ctx.strokeStyle = 'rgba(255,255,255,.95)'
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(center.x, center.y, size / 2 + 0.5, 0, Math.PI * 2)
    ctx.lineWidth = 1
    ctx.strokeStyle = 'rgba(0,0,0,.28)'
    ctx.stroke()
    ctx.restore()
  }

  function drawStamp(ctx, ann) {
    ctx.save()
    ctx.font = `${ann.stampSize || 48}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(ann.stampEmoji || '😀', ann.start.x, ann.start.y)
    ctx.restore()
  }

  function drawAnnotation(ctx, ann, env) {
    switch (ann.tool) {
      case 'pencil': drawFreeform(ctx, ann, ann.opacity, ann.strokeWidth); break
      case 'marker': drawFreeform(ctx, ann, 0.35, ann.strokeWidth * 6); break
      case 'line': drawLine(ctx, ann); break
      case 'arrow': drawArrow(ctx, ann); break
      case 'rectangle': case 'filledRectangle': drawShape(ctx, ann, false); break
      case 'ellipse': drawShape(ctx, ann, true); break
      case 'text': drawText(ctx, ann); break
      case 'number': drawNumber(ctx, ann); break
      case 'censor': drawCensor(ctx, ann, env); break
      case 'highlight': drawHighlight(ctx, ann); break
      case 'measure': drawMeasure(ctx, ann, env); break
      case 'loupe': drawLoupe(ctx, ann, env); break
      case 'stamp': drawStamp(ctx, ann); break
      default: break
    }
  }

  function drawHighlightDim(ctx, highlights, selection) {
    const canvas = ctx.canvas
    const off = document.createElement('canvas')
    off.width = canvas.width
    off.height = canvas.height
    const octx = off.getContext('2d')
    octx.setTransform(ctx.getTransform())
    let opacity = 0
    for (const ann of highlights) opacity = Math.max(opacity, ann.dimOpacity ?? 0.55)
    octx.fillStyle = `rgba(0,0,0,${clamp(opacity, 0, 1)})`
    octx.fillRect(selection.x, selection.y, selection.width, selection.height)
    octx.globalCompositeOperation = 'destination-out'
    octx.fillStyle = '#000'
    for (const ann of highlights) {
      const r = normRect(ann.start, ann.end)
      if (r.width > 0 && r.height > 0) octx.fillRect(r.x, r.y, r.width, r.height)
    }
    octx.globalCompositeOperation = 'source-over'
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(off, 0, 0)
    ctx.restore()
  }

  function drawSelectionBox(ctx, ann) {
    const b = annotationBounds(ann)
    if (!b) return
    ctx.save()
    ctx.strokeStyle = 'rgba(10,132,255,.95)'
    ctx.lineWidth = 1.5
    ctx.setLineDash([5, 4])
    ctx.strokeRect(b.x - 4, b.y - 4, b.width + 8, b.height + 8)
    ctx.restore()
  }

  function drawAnnotations(ctx, list, selection, env, opts = {}) {
    for (const ann of list) if (ann.tool === 'censor') drawAnnotation(ctx, ann, env)
    const highlights = list.filter(ann => ann.tool === 'highlight')
    if (highlights.length) drawHighlightDim(ctx, highlights, selection)
    for (const ann of list) {
      if (ann.tool === 'censor') continue
      drawAnnotation(ctx, ann, env)
    }
    if (opts.selected) {
      const selected = list.find(ann => ann.id === opts.selected)
      if (selected) drawSelectionBox(ctx, selected)
    }
  }

  function annotationBounds(ann) {
    if (ann.tool === 'pencil' || ann.tool === 'marker') {
      const pts = ann.points || []
      if (!pts.length) return null
      const xs = pts.map(p => p.x)
      const ys = pts.map(p => p.y)
      const pad = (ann.tool === 'marker' ? ann.strokeWidth * 6 : ann.strokeWidth) / 2 + 2
      return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, width: Math.max(...xs) - Math.min(...xs) + pad * 2, height: Math.max(...ys) - Math.min(...ys) + pad * 2 }
    }
    if (ann.tool === 'text') {
      const { width, height } = textBoundsCache(ann)
      return { x: ann.start.x - 4, y: ann.start.y - 4, width: width + 8, height: height + 8 }
    }
    if (ann.tool === 'number') {
      const r = 8 + ann.strokeWidth * 3 + 2
      return { x: ann.start.x - r, y: ann.start.y - r, width: r * 2 + Math.abs(ann.end.x - ann.start.x), height: r * 2 + Math.abs(ann.end.y - ann.start.y) }
    }
    if (ann.tool === 'stamp') {
      const s = ann.stampSize || 48
      return { x: ann.start.x - s / 2, y: ann.start.y - s / 2, width: s, height: s }
    }
    if (ann.tool === 'loupe') {
      const s = ann.lensSize || 120
      return { x: ann.start.x - s / 2, y: ann.start.y - s / 2, width: s, height: s }
    }
    const r = normRect(ann.start, ann.end)
    const pad = Math.max(4, (ann.strokeWidth || 3) / 2 + 2)
    return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 }
  }

  let measureCanvas = null
  function textBoundsCache(ann) {
    if (!measureCanvas) measureCanvas = document.createElement('canvas')
    const ctx = measureCanvas.getContext('2d')
    const block = measureTextBlock(ctx, ann)
    return { width: block.width, height: block.lines.length * block.lineHeight }
  }

  function hitAnnotation(ann, pt, env) {
    const threshold = 8
    switch (ann.tool) {
      case 'pencil': case 'marker': {
        const pts = ann.points || []
        const radius = (ann.tool === 'marker' ? ann.strokeWidth * 6 : ann.strokeWidth) / 2
        const limit = Math.max(threshold, radius)
        for (const p of pts) if (Math.hypot(p.x - pt.x, p.y - pt.y) <= limit) return true
        if (pts.length > 1) {
          for (let i = 0; i < pts.length - 1; i += 1) if (distanceToSegment(pt, pts[i], pts[i + 1]) <= limit) return true
        }
        return false
      }
      case 'line': case 'arrow': case 'measure':
        return distanceToSegment(pt, ann.start, ann.end) <= Math.max(threshold, ann.strokeWidth / 2 + 4)
      case 'number':
        return Math.hypot(pt.x - ann.start.x, pt.y - ann.start.y) <= 8 + ann.strokeWidth * 3 + 4
      case 'text': {
        const { width, height } = textBoundsCache(ann)
        return pt.x >= ann.start.x - 4 && pt.x <= ann.start.x + width + 4 && pt.y >= ann.start.y - 4 && pt.y <= ann.start.y + height + 4
      }
      case 'stamp': {
        const s = (ann.stampSize || 48) / 2
        return Math.abs(pt.x - ann.start.x) <= s && Math.abs(pt.y - ann.start.y) <= s
      }
      case 'loupe': {
        const s = (ann.lensSize || 120) / 2
        return Math.hypot(pt.x - ann.start.x, pt.y - ann.start.y) <= s || (ann.source && Math.hypot(pt.x - ann.source.x, pt.y - ann.source.y) <= ann.source.size / 2)
      }
      default: {
        const b = annotationBounds(ann)
        return Boolean(b) && pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height
      }
    }
  }

  function distanceToSegment(p, a, b) {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (!len2) return Math.hypot(p.x - a.x, p.y - a.y)
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
  }

  // ---------------------------------------------------------------------
  // Annotator controller
  // ---------------------------------------------------------------------

  window.ShotAnnotator = {
    create(deps) {
      const state = {
        tool: loadLastTool(),
        moveSelection: false,
        color: '#ff3b30',
        opacity: 1,
        strokeWidth: 3,
        markerSize: 3,
        numberSize: 3,
        loupeSize: 120,
        loupeMag: 2,
        cornerRadius: 0,
        highlightDim: 0.55,
        fontSize: 20,
        stampSize: 48,
        lineStyle: 'solid',
        arrowStyle: 'single',
        arrowReversed: false,
        rectFillStyle: 'stroke',
        outlineEnabled: false,
        censorMode: 'pixelate',
        numberFormat: 'decimal',
        bold: false,
        italic: false,
        textAlign: 'left',
        textBg: false,
        textOutline: false,
        stampEmoji: '😀'
      }
      let annotations = []
      let undoStack = []
      let redoStack = []
      let current = null
      let drag = null
      let pendingSnapshot = ''
      let selectedId = ''
      let editingText = null
      let colorPopOpen = false
      let seq = 1
      let toastTimer = null

      const stage = document.getElementById('stage')
      const canvas = document.createElement('canvas')
      canvas.className = 'anno-canvas'
      stage.appendChild(canvas)

      const root = document.createElement('div')
      root.className = 'tl-root'
      root.innerHTML = `
        <div class="tl-strip tl-bottom tl-chrome" id="tlBottom" hidden></div>
        <div class="tl-strip tl-right tl-chrome" id="tlRight" hidden></div>
        <div class="tl-opt-row tl-chrome" id="tlOptRow" hidden></div>
        <div class="tl-pop tl-color-pop tl-chrome" id="tlColorPop" hidden></div>
        <div class="tl-toast" id="tlToast" hidden></div>
        <textarea class="tl-text-input" id="tlTextInput" hidden spellcheck="false" wrap="off"></textarea>
      `
      document.body.appendChild(root)
      const bottom = document.getElementById('tlBottom')
      const right = document.getElementById('tlRight')
      const optRow = document.getElementById('tlOptRow')
      const colorPop = document.getElementById('tlColorPop')
      const toastEl = document.getElementById('tlToast')
      const textInput = document.getElementById('tlTextInput')
      let editingTextSnapshot = ''

      root.addEventListener('pointerdown', event => {
        if (event.target === textInput) return
        const chromeTarget = event.target.closest('.tl-chrome, .tl-pop')
        if (!chromeTarget) return
        // 正在编辑文字时点工具栏按钮不要抢走输入框焦点；滑块/取色器保持默认行为
        if (editingText && event.target.closest('button')) event.preventDefault()
      })

      function showToast(text) {
        toastEl.textContent = text
        toastEl.hidden = false
        clearTimeout(toastTimer)
        toastTimer = setTimeout(() => { toastEl.hidden = true }, 1600)
      }

      function snapshot() { return JSON.stringify(annotations) }
      function pushUndo(snap) {
        undoStack.push(snap)
        if (undoStack.length > 120) undoStack.shift()
        redoStack = []
      }

      function nextNumber() {
        const existing = annotations.filter(a => a.tool === 'number').map(a => a.number || 0)
        return existing.length ? Math.max(...existing) + 1 : 1
      }

      function baseAnnotation(tool, pt) {
        const ann = {
          id: `a${seq++}`,
          tool,
          start: { x: pt.x, y: pt.y },
          end: { x: pt.x, y: pt.y },
          color: state.color,
          opacity: state.opacity,
          strokeWidth: tool === 'marker' ? state.markerSize : (tool === 'number' ? state.numberSize : state.strokeWidth),
          lineStyle: state.lineStyle,
          arrowStyle: state.arrowStyle,
          arrowReversed: state.arrowReversed,
          rectFillStyle: state.rectFillStyle,
          cornerRadius: state.cornerRadius,
          outlineEnabled: state.outlineEnabled,
          censorMode: state.censorMode,
          seed: Math.floor(Math.random() * 100000) + 1
        }
        return ann
      }

      function makeAnnotation(tool, pt) {
        const ann = baseAnnotation(tool, pt)
        if (tool === 'pencil' || tool === 'marker') { ann.points = [{ x: pt.x, y: pt.y }] }
        if (tool === 'number') { ann.number = nextNumber(); ann.numberFormat = state.numberFormat }
        if (tool === 'highlight') { ann.dimOpacity = state.highlightDim; ann.lineStyle = 'dashed' }
        if (tool === 'loupe') { ann.lensSize = state.loupeSize; ann.mag = state.loupeMag; ann.source = null; ann.anchor = { x: pt.x, y: pt.y } }
        if (tool === 'stamp') { ann.stampEmoji = state.stampEmoji; ann.stampSize = state.stampSize }
        if (tool === 'text') {
          ann.text = ''
          ann.fontSize = state.fontSize
          ann.bold = state.bold
          ann.italic = state.italic
          ann.align = state.textAlign
          ann.textBg = state.textBg
          ann.textOutline = state.textOutline
        }
        return ann
      }

      // ---------- chrome ----------

      function rebuildBottom() {
        const toolButtons = TOOLS.map(([id, label]) => (
          `<button type="button" class="tl-btn${state.tool === id && !state.moveSelection ? ' is-active' : ''}" data-tool="${id}" title="${label}" aria-label="${label}">${icon(id)}</button>`
        )).join('')
        const colorBtn = `<button type="button" class="tl-btn tl-color-btn" data-action="color" title="颜色" aria-label="颜色"><span class="tl-color-dot" id="tlColorDot"></span></button>`
        const undoDisabled = undoStack.length ? '' : ' disabled'
        const redoDisabled = redoStack.length ? '' : ' disabled'
        bottom.innerHTML = `${toolButtons}<span class="tl-sep"></span>${colorBtn}<button type="button" class="tl-btn" data-action="undo" title="撤销 (⌘Z)" aria-label="撤销"${undoDisabled}>${icon('undo')}</button><button type="button" class="tl-btn" data-action="redo" title="重做 (⇧⌘Z)" aria-label="重做"${redoDisabled}>${icon('redo')}</button>`
        const dot = bottom.querySelector('#tlColorDot')
        if (dot) dot.style.backgroundColor = state.color
      }

      function rebuildRight() {
        right.innerHTML = `
          <button type="button" class="tl-btn" data-action="cancel" title="取消 (Esc)" aria-label="取消">${icon('cancel')}</button>
          <button type="button" class="tl-btn${state.moveSelection ? ' is-active' : ''}" data-action="move" title="移动选区" aria-label="移动选区">${icon('move')}</button>
          <button type="button" class="tl-btn" data-action="copy" title="复制到剪贴板 (⌘C / ↵)" aria-label="复制">${icon('copy')}</button>
          <button type="button" class="tl-btn" data-action="save" title="保存到文件 (⌘S)" aria-label="保存">${icon('save')}</button>
        `
      }

      function segHtml(opt, options, current) {
        return `<div class="tl-seg">${options.map(([value, label]) => `<button type="button" class="tl-seg-btn${current === value ? ' is-active' : ''}" data-opt="${opt}" data-value="${value}">${label}</button>`).join('')}</div>`
      }
      function toggleHtml(opt, label, active) {
        return `<button type="button" class="tl-opt-btn tl-toggle${active ? ' is-active' : ''}" data-opt="${opt}">${label}</button>`
      }
      function sliderHtml(opt, name, value, min, max, step, format) {
        return `<label class="tl-opt-name">${name}</label><input type="range" class="tl-range" data-opt="${opt}" min="${min}" max="${max}" step="${step}" value="${value}"><span class="tl-opt-val" data-val="${opt}">${format(Number(value))}</span>`
      }
      function rangeText(opt, value) {
        if (opt === 'highlightDim') return `${Math.round(value * 100)}%`
        if (opt === 'loupeMag') return `${Number(value).toFixed(1)}x`
        if (opt === 'cornerRadius') return `${Math.round(value)}px`
        if (opt === 'fontSize') return `${Math.round(value)}px`
        if (opt === 'loupeSize' || opt === 'stampSize') return `${Math.round(value)}`
        return `${Math.round(value)}pt`
      }

      function rebuildOptions() {
        if (state.moveSelection) { optRow.hidden = true; optRow.innerHTML = ''; return }
        const tool = state.tool
        const parts = []
        const add = html => parts.push(html)
        const sep = () => add('<span class="tl-opt-sep"></span>')
        const hasStroke = ['pencil', 'line', 'arrow', 'rectangle', 'ellipse', 'marker', 'number'].includes(tool)
        if (hasStroke) {
          if (tool === 'marker') add(sliderHtml('markerSize', '粗细', state.markerSize, 1, 30, 1, v => rangeText('markerSize', v)))
          else if (tool === 'number') add(sliderHtml('numberSize', '大小', state.numberSize, 1, 30, 1, v => rangeText('numberSize', v)))
          else add(sliderHtml('strokeWidth', '描边', state.strokeWidth, 1, 30, 1, v => rangeText('strokeWidth', v)))
        }
        if (['line', 'arrow', 'pencil', 'rectangle', 'ellipse'].includes(tool)) {
          if (parts.length) sep()
          add(segHtml('lineStyle', LINE_STYLES, state.lineStyle))
        }
        if (tool === 'arrow') {
          sep(); add(segHtml('arrowStyle', ARROW_STYLES, state.arrowStyle))
          sep(); add(toggleHtml('arrowReversed', '反向', state.arrowReversed))
        }
        if (tool === 'rectangle' || tool === 'ellipse') {
          sep(); add(segHtml('rectFillStyle', FILL_STYLES, state.rectFillStyle))
        }
        if (tool === 'rectangle') {
          sep(); add(sliderHtml('cornerRadius', '圆角', state.cornerRadius, 0, 30, 1, v => rangeText('cornerRadius', v)))
        }
        if (['line', 'arrow', 'rectangle', 'ellipse', 'number'].includes(tool)) {
          sep(); add(toggleHtml('outlineEnabled', '轮廓', state.outlineEnabled))
        }
        if (tool === 'censor') {
          add(segHtml('censorMode', CENSOR_MODES, state.censorMode))
        }
        if (tool === 'highlight') {
          add(sliderHtml('highlightDim', '变暗', state.highlightDim, 0.1, 0.95, 0.05, v => rangeText('highlightDim', v)))
        }
        if (tool === 'text') {
          add(sliderHtml('fontSize', '字号', state.fontSize, 12, 72, 1, v => rangeText('fontSize', v)))
          sep(); add(toggleHtml('bold', 'B', state.bold)); add(toggleHtml('italic', 'I', state.italic))
          sep(); add(segHtml('textAlign', TEXT_ALIGNS, state.textAlign))
          sep(); add(toggleHtml('textBg', '背景', state.textBg)); add(toggleHtml('textOutline', '描边', state.textOutline))
        }
        if (tool === 'number') {
          sep(); add(segHtml('numberFormat', NUMBER_FORMATS, state.numberFormat))
        }
        if (tool === 'loupe') {
          add(sliderHtml('loupeSize', '大小', state.loupeSize, 40, 320, 4, v => rangeText('loupeSize', v)))
          sep(); add(sliderHtml('loupeMag', '倍率', state.loupeMag, 1.1, 6, 0.1, v => rangeText('loupeMag', v)))
        }
        if (tool === 'stamp') {
          add(EMOJIS.map(e => `<button type="button" class="tl-emoji${state.stampEmoji === e ? ' is-active' : ''}" data-opt="stampEmoji" data-value="${e}">${e}</button>`).join(''))
        }
        if (tool === 'select') add('<span class="tl-opt-hint">点击选中标注，拖动移动，Delete 删除</span>')
        if (tool === 'measure') add('<span class="tl-opt-hint">拖动测量距离（显示输出像素）</span>')
        optRow.innerHTML = parts.join('')
        optRow.hidden = parts.length === 0
      }

      function rebuildColorPop() {
        const swatches = PALETTE.map(c => `<button type="button" class="tl-swatch${state.color.toLowerCase() === c ? ' is-active' : ''}" data-color="${c}" title="${c}" aria-label="颜色 ${c}"></button>`).join('')
        colorPop.innerHTML = `
          <div class="tl-color-title">颜色</div>
          <div class="tl-swatches">${swatches}</div>
          <div class="tl-color-row"><span>不透明度</span><input type="range" class="tl-range" data-color-opacity min="10" max="100" step="5" value="${Math.round(state.opacity * 100)}"><span id="tlOpacityVal">${Math.round(state.opacity * 100)}%</span></div>
          <div class="tl-color-row"><span>自定义</span><input type="color" class="tl-color-input" value="${state.color}"></div>
        `
        const buttons = [...colorPop.querySelectorAll('.tl-swatch')]
        buttons.forEach((btn, index) => { btn.style.backgroundColor = PALETTE[index] })
      }

      function rebuildAll() {
        rebuildBottom()
        rebuildRight()
        rebuildOptions()
        if (colorPopOpen) {
          rebuildColorPop()
          colorPop.hidden = false
        } else colorPop.hidden = true
      }

      function setTool(tool) {
        commitText()
        if (colorPopOpen) { colorPopOpen = false; colorPop.hidden = true }
        state.moveSelection = false
        state.tool = tool
        saveLastTool(tool)
        rebuildBottom()
        rebuildOptions()
        deps.requestDraw()
      }

      bottom.addEventListener('click', event => {
        const toolBtn = event.target.closest('button[data-tool]')
        if (toolBtn) { setTool(toolBtn.dataset.tool); return }
        const actionBtn = event.target.closest('button[data-action]')
        if (!actionBtn) return
        const action = actionBtn.dataset.action
        if (action === 'color') {
          colorPopOpen = !colorPopOpen
          if (colorPopOpen) rebuildColorPop()
          colorPop.hidden = !colorPopOpen
          deps.requestDraw()
          return
        }
        if (action === 'undo') { undo(); return }
        if (action === 'redo') { redo(); return }
      })

      right.addEventListener('click', event => {
        const btn = event.target.closest('button[data-action]')
        if (!btn) return
        const action = btn.dataset.action
        if (action === 'cancel') { deps.cancel(); return }
        if (action === 'move') {
          commitText()
          if (colorPopOpen) { colorPopOpen = false; colorPop.hidden = true }
          state.moveSelection = !state.moveSelection
          rebuildRight()
          rebuildOptions()
          deps.requestDraw()
          return
        }
        if (action === 'copy') { deps.finish('copy'); return }
        if (action === 'save') { deps.finish('save'); return }
      })

      optRow.addEventListener('click', event => {
        const btn = event.target.closest('button[data-opt]')
        if (!btn) return
        const opt = btn.dataset.opt
        const value = btn.dataset.value
        if (opt === 'stampEmoji') state.stampEmoji = value
        else if (opt === 'lineStyle') state.lineStyle = value
        else if (opt === 'arrowStyle') state.arrowStyle = value
        else if (opt === 'rectFillStyle') state.rectFillStyle = value
        else if (opt === 'censorMode') state.censorMode = value
        else if (opt === 'numberFormat') state.numberFormat = value
        else if (opt === 'textAlign') state.textAlign = value
        else if (opt === 'arrowReversed' || opt === 'outlineEnabled' || opt === 'bold' || opt === 'italic' || opt === 'textBg' || opt === 'textOutline') state[opt] = !state[opt]
        rebuildOptions()
        updateTextStyle()
        deps.requestDraw()
      })

      optRow.addEventListener('input', event => {
        const range = event.target.closest('input[type=range]')
        if (!range) return
        const opt = range.dataset.opt
        const value = Number(range.value)
        if (opt === 'highlightDim') state.highlightDim = value
        else state[opt] = value
        const valEl = optRow.querySelector(`[data-val="${opt}"]`)
        if (valEl) valEl.textContent = rangeText(opt, value)
        updateTextStyle()
        deps.requestDraw()
      })

      colorPop.addEventListener('click', event => {
        const swatch = event.target.closest('.tl-swatch')
        if (!swatch) return
        state.color = swatch.dataset.color
        rebuildColorPop()
        rebuildBottom()
        updateTextStyle()
        deps.requestDraw()
      })
      colorPop.addEventListener('input', event => {
        if (event.target.matches('input[data-color-opacity]')) {
          state.opacity = clamp(Number(event.target.value) / 100, 0.1, 1)
          const label = colorPop.querySelector('#tlOpacityVal')
          if (label) label.textContent = `${Math.round(state.opacity * 100)}%`
          updateTextStyle()
          deps.requestDraw()
        } else if (event.target.matches('input[type=color]')) {
          state.color = event.target.value
          rebuildColorPop()
          rebuildBottom()
          updateTextStyle()
          deps.requestDraw()
        }
      })

      window.addEventListener('pointerdown', event => {
        if (!colorPopOpen) return
        if (event.target.closest('#tlColorPop')) return
        colorPopOpen = false
        colorPop.hidden = true
        deps.requestDraw()
      }, true)

      // ---------- text editing ----------

      function updateTextStyle() {
        if (!editingText) return
        const bounds = deps.getBounds()
        textInput.style.left = `${editingText.at.x - bounds.x}px`
        textInput.style.top = `${editingText.at.y - bounds.y}px`
        textInput.style.fontSize = `${state.fontSize}px`
        textInput.style.fontWeight = state.bold ? '700' : '400'
        textInput.style.fontStyle = state.italic ? 'italic' : 'normal'
        textInput.style.textAlign = state.textAlign
        textInput.style.color = state.color
        textInput.style.background = state.textBg ? 'rgba(0,0,0,.5)' : 'transparent'
        resizeTextInput()
      }

      function resizeTextInput() {
        if (!editingText) return
        textInput.style.height = 'auto'
        const h = Math.max(state.fontSize * 1.3 + 8, textInput.scrollHeight)
        textInput.style.height = `${h}px`
        textInput.style.width = '10px'
        const lines = textInput.value.split('\n')
        let maxWidth = 0
        for (const line of lines) maxWidth = Math.max(maxWidth, Number(measureCanvasWidth(line, state)) || 0)
        textInput.style.width = `${Math.max(80, Math.min(420, maxWidth + 24))}px`
      }
      function measureCanvasWidth(line, s) {
        if (!measureCanvas) measureCanvas = document.createElement('canvas')
        const c = measureCanvas.getContext('2d')
        c.font = defaultFont(s.bold, s.italic, s.fontSize)
        return c.measureText(line || '').width
      }

      function openText(pt) {
        commitText()
        editingTextSnapshot = snapshot()
        editingText = { at: { x: pt.x, y: pt.y } }
        textInput.value = ''
        textInput.hidden = false
        updateTextStyle()
        textInput.focus()
      }

      function closeTextInput() {
        editingText = null
        textInput.hidden = true
        textInput.value = ''
      }

      function commitText() {
        if (!editingText) return
        const value = textInput.value.replace(/\s+$/, '')
        const at = editingText.at
        closeTextInput()
        if (!value) return
        const ann = makeAnnotation('text', at)
        ann.text = value
        ann.fontSize = state.fontSize
        ann.bold = state.bold
        ann.italic = state.italic
        ann.align = state.textAlign
        ann.textBg = state.textBg
        ann.textOutline = state.textOutline
        pushUndo(editingTextSnapshot)
        annotations.push(ann)
        deps.requestDraw()
      }

      function cancelText() {
        if (!editingText) return
        closeTextInput()
        deps.requestDraw()
      }

      textInput.addEventListener('input', resizeTextInput)
      textInput.addEventListener('keydown', event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); cancelText() }
        else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commitText(); deps.requestDraw() }
      })

      // ---------- drawing & layout ----------

      function getDpr() { return window.devicePixelRatio || 1 }

      function draw(opts) {
        const bounds = deps.getBounds()
        const dpr = getDpr()
        const cw = Math.max(1, Math.round(bounds.width * dpr))
        const ch = Math.max(1, Math.round(bounds.height * dpr))
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw
          canvas.height = ch
          canvas.style.width = `${bounds.width}px`
          canvas.style.height = `${bounds.height}px`
        }
        const ctx = canvas.getContext('2d')
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, cw, ch)
        const editable = Boolean(opts && opts.editable && opts.selection)
        if (!editable) {
          bottom.hidden = true
          right.hidden = true
          optRow.hidden = true
          colorPop.hidden = true
          colorPopOpen = false
          return
        }
        const selection = opts.selection
        ctx.save()
        ctx.setTransform(dpr, 0, 0, dpr, -bounds.x * dpr, -bounds.y * dpr)
        ctx.beginPath()
        ctx.rect(selection.x, selection.y, selection.width, selection.height)
        ctx.clip()
        const env = { image: deps.getImage(), bounds, ratio: deps.getRatio() }
        drawAnnotations(ctx, annotations, selection, env, { selected: selectedId })
        if (current) drawAnnotation(ctx, current, env)
        ctx.restore()

        bottom.hidden = false
        right.hidden = false
        optRow.hidden = state.moveSelection || !optRow.innerHTML.trim()
        layout(ctx, selection, bounds)
      }

      function layout(ctx, selection, bounds) {
        const localSel = { x: selection.x - bounds.x, y: selection.y - bounds.y, width: selection.width, height: selection.height }
        const W = bounds.width
        const H = bounds.height
        const bw = bottom.offsetWidth
        const bh = bottom.offsetHeight
        const optVisible = !optRow.hidden && optRow.innerHTML.trim().length > 0
        const ow = optVisible ? optRow.offsetWidth : 0
        const oh = optVisible ? optRow.offsetHeight : 0
        const totalH = bh + (optVisible ? 4 + oh : 0)
        let bx = clamp(localSel.x + localSel.width / 2 - bw / 2, 4, W - bw - 4)
        let by = localSel.y + localSel.height + 8
        if (by + totalH > H - 4) {
          const above = localSel.y - 8 - totalH
          if (above >= 4) by = above
          else by = clamp(H - totalH - 4, 4, Math.max(4, H - totalH - 4))
        }
        bottom.style.left = `${bx}px`
        bottom.style.top = `${by}px`
        if (optVisible) {
          optRow.style.left = `${clamp(bx + bw / 2 - ow / 2, 4, Math.max(4, W - ow - 4))}px`
          optRow.style.top = `${by + bh + 4}px`
        }
        const rw = right.offsetWidth
        const rh = right.offsetHeight
        let rx = localSel.x + localSel.width + 8
        if (rx + rw > W - 4) {
          const left = localSel.x - rw - 8
          rx = left >= 4 ? left : clamp(localSel.x + localSel.width - rw, 4, Math.max(4, W - rw - 4))
        }
        let ry = clamp(localSel.y, 4, Math.max(4, H - rh - 4))
        // 选区高度小于右侧工具栏时，工具栏仍贴在选区右侧；和底部工具栏重叠时往上让，不要跳到下面去。
        if (rx < bx + bw && rx + rw > bx && ry < by + totalH && ry + rh > by) {
          const above = by - rh - 8
          if (above >= 4) ry = above
        }
        right.style.left = `${rx}px`
        right.style.top = `${ry}px`
        if (colorPopOpen) {
          const colorBtn = bottom.querySelector('.tl-color-btn')
          const rect = colorBtn ? colorBtn.getBoundingClientRect() : { left: bx + 500, top: by, width: 32, height: 32 }
          const pw = colorPop.offsetWidth
          const ph = colorPop.offsetHeight
          let px = clamp(rect.left + rect.width / 2 - pw / 2, 4, W - pw - 4)
          let py = rect.top - ph - 8
          if (py < 4) py = rect.top + rect.height + 8
          colorPop.style.left = `${px}px`
          colorPop.style.top = `${Math.min(py, H - ph - 4)}px`
        }
      }

      // ---------- annotation interaction ----------

      function nextSelectionPoint(start, end, shift, tool) {
        let pt = end
        if (shift) {
          if (['line', 'arrow', 'measure'].includes(tool)) pt = snap45(start, end)
          else if (['rectangle', 'ellipse', 'censor'].includes(tool)) pt = constrainSquare(start, end)
        }
        return pt
      }

      function begin(pt, event) {
        if (drag) return true
        if (state.moveSelection) return false
        const tool = state.tool
        if (tool === 'select') {
          let hit = null
          for (let i = annotations.length - 1; i >= 0; i -= 1) {
            if (hitAnnotation(annotations[i], pt, { image: deps.getImage(), bounds: deps.getBounds(), ratio: deps.getRatio() })) { hit = annotations[i]; break }
          }
          selectedId = hit ? hit.id : ''
          if (hit) drag = { type: 'select', id: hit.id, startPt: { ...pt }, orig: JSON.parse(JSON.stringify(hit)), snapshot: snapshot(), moved: false }
          deps.requestDraw()
          return true
        }
        if (tool === 'colorSampler') {
          const env = { image: deps.getImage(), bounds: deps.getBounds(), ratio: deps.getRatio() }
          const px = pixelAt(env, pt.x, pt.y)
          if (px) {
            const hex = rgbToHex(px[0], px[1], px[2])
            state.color = hex
            state.opacity = 1
            rebuildBottom()
            if (colorPopOpen) rebuildColorPop()
            showToast(`已取色 ${hex}`)
          }
          return true
        }
        if (tool === 'text') { openText(pt); return true }
        const ann = makeAnnotation(tool, pt)
        pendingSnapshot = snapshot()
        current = ann
        drag = { type: 'draw' }
        deps.requestDraw()
        return true
      }

      function move(pt, event) {
        if (!drag) return
        const shift = Boolean(event && event.shiftKey)
        if (drag.type === 'draw' && current) {
          const ann = current
          if (ann.tool === 'pencil' || ann.tool === 'marker') {
            const last = ann.points[ann.points.length - 1]
            if (!last || dist(last, pt) > 0.6) ann.points.push({ x: pt.x, y: pt.y })
          } else if (ann.tool === 'loupe') {
            const anchor = ann.anchor
            const d = dist(anchor, pt)
            if (d > 6) {
              const size = ann.lensSize
              const mag = ann.mag
              ann.source = { x: anchor.x, y: anchor.y, size: size / mag }
              ann.start = { x: pt.x, y: pt.y }
              ann.end = { x: pt.x, y: pt.y }
            } else {
              ann.source = null
              ann.start = { x: anchor.x, y: anchor.y }
              ann.end = { x: anchor.x, y: anchor.y }
            }
          } else if (ann.tool === 'stamp' || ann.tool === 'number') {
            ann.end = ann.tool === 'number' ? { ...pt } : { ...pt }
            if (ann.tool === 'stamp') {
              const size = Math.max(24, Math.min(160, dist(ann.start, pt) * 2))
              if (dist(ann.start, pt) > 10) ann.stampSize = size
            }
          } else {
            ann.end = nextSelectionPoint(ann.start, pt, shift, ann.tool)
          }
          deps.requestDraw()
          return
        }
        if (drag.type === 'select') {
          const ann = annotations.find(a => a.id === drag.id)
          if (!ann) return
          const dx = pt.x - drag.startPt.x
          const dy = pt.y - drag.startPt.y
          if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) drag.moved = true
          if (drag.orig.tool === 'pencil' || drag.orig.tool === 'marker') {
            ann.points = drag.orig.points.map(p => ({ x: p.x + dx, y: p.y + dy }))
            ann.start = { x: drag.orig.start.x + dx, y: drag.orig.start.y + dy }
            ann.end = { x: drag.orig.end.x + dx, y: drag.orig.end.y + dy }
          } else {
            ann.start = { x: drag.orig.start.x + dx, y: drag.orig.start.y + dy }
            ann.end = { x: drag.orig.end.x + dx, y: drag.orig.end.y + dy }
            if (ann.source) ann.source = { ...drag.orig.source, x: drag.orig.source.x + dx, y: drag.orig.source.y + dy }
          }
          deps.requestDraw()
        }
      }

      function end(pt, event) {
        if (!drag) return
        const active = drag
        drag = null
        if (active.type === 'draw' && current) {
          const ann = current
          current = null
          let valid = true
          const d = dist(ann.start, ann.end)
          if (ann.tool === 'pencil' || ann.tool === 'marker') {
            const pts = ann.points || []
            if (pts.length > 1) ann.points = chaikin(pts, 2)
          } else if (['line', 'arrow', 'rectangle', 'ellipse', 'censor', 'highlight', 'measure'].includes(ann.tool)) {
            const r = normRect(ann.start, ann.end)
            valid = ann.tool === 'line' || ann.tool === 'arrow' || ann.tool === 'measure' ? d > 2 : (r.width > 2 || r.height > 2)
          }
          if (valid) {
            pushUndo(pendingSnapshot)
            annotations.push(ann)
            rebuildBottom()
          }
          deps.requestDraw()
          return
        }
        if (active.type === 'select') {
          if (active.moved) pushUndo(active.snapshot)
          rebuildBottom()
          deps.requestDraw()
        }
      }

      function undo() {
        if (!undoStack.length) return
        redoStack.push(snapshot())
        annotations = JSON.parse(undoStack.pop())
        selectedId = ''
        rebuildBottom()
        deps.requestDraw()
      }
      function redo() {
        if (!redoStack.length) return
        undoStack.push(snapshot())
        annotations = JSON.parse(redoStack.pop())
        selectedId = ''
        rebuildBottom()
        deps.requestDraw()
      }
      function deleteSelected() {
        if (!selectedId) return false
        const index = annotations.findIndex(a => a.id === selectedId)
        if (index < 0) return false
        pushUndo(snapshot())
        annotations.splice(index, 1)
        selectedId = ''
        rebuildBottom()
        deps.requestDraw()
        return true
      }

      // ---------- final output ----------

      async function renderFinal(action) {
        commitText()
        const sel = deps.getSelection()
        const bounds = deps.getBounds()
        const image = deps.getImage()
        const ratio = deps.getRatio()
        const w = Math.max(1, Math.round(sel.width * ratio))
        const h = Math.max(1, Math.round(sel.height * ratio))
        const out = document.createElement('canvas')
        out.width = w
        out.height = h
        const ctx = out.getContext('2d')
        if (image && image.naturalWidth) {
          const iw = image.naturalWidth
          const ih = image.naturalHeight
          let sx = (sel.x - bounds.x) * ratio
          let sy = (sel.y - bounds.y) * ratio
          let sw = sel.width * ratio
          let sh = sel.height * ratio
          const dx = 0
          const dy = 0
          if (sx < 0) { sw += sx; sx = 0 }
          if (sy < 0) { sh += sy; sy = 0 }
          sw = Math.max(0, Math.min(sw, iw - sx))
          sh = Math.max(0, Math.min(sh, ih - sy))
          if (sw > 0 && sh > 0) ctx.drawImage(image, sx, sy, sw, sh, dx, dy, w, h)
        }
        ctx.save()
        ctx.setTransform(ratio, 0, 0, ratio, -sel.x * ratio, -sel.y * ratio)
        ctx.beginPath()
        ctx.rect(sel.x, sel.y, sel.width, sel.height)
        ctx.clip()
        const env = { image, bounds, ratio }
        drawAnnotations(ctx, annotations, sel, env)
        ctx.restore()
        const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'))
        if (!blob) return new Uint8Array()
        const buffer = await blob.arrayBuffer()
        return new Uint8Array(buffer)
      }

      function reset() {
        annotations = []
        undoStack = []
        redoStack = []
        current = null
        drag = null
        selectedId = ''
        colorPopOpen = false
        colorPop.hidden = true
        closeTextInput()
        rebuildAll()
        const ctx = canvas.getContext('2d')
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        bottom.hidden = true
        right.hidden = true
        optRow.hidden = true
      }

      rebuildAll()

      return {
        draw,
        reset,
        begin,
        move,
        end,
        undo,
        redo,
        deleteSelected,
        renderFinal,
        commitText,
        cancelText,
        isTextEditing: () => Boolean(editingText),
        isMoveMode: () => state.moveSelection,
        canQuickCopy: () => !editingText && (state.moveSelection || state.tool === 'select'),
        cursorAt(pt, inside) {
          if (state.moveSelection) return inside ? 'move' : 'default'
          if (state.tool === 'text' && inside) return 'text'
          if (state.tool === 'select' && inside) return 'default'
          return 'crosshair'
        },
        hasOpenPopover() {
          if (colorPopOpen) { colorPopOpen = false; colorPop.hidden = true; deps.requestDraw(); return true }
          return false
        }
      }
    }
  }
})()
