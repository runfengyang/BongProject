export const INK_TOOLS = ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'eraser']
export const INK_PALETTE = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#5856d6', '#1c1c1e']
export const INK_LABELS = { pen: '画笔', marker: '马克笔', line: '直线', arrow: '箭头', rect: '矩形', ellipse: '椭圆', eraser: '橡皮' }
export const INK_WIDTHS = [[2, '细'], [4, '中'], [7, '粗']]

const MAX_STROKES = 2000
const MAX_POINTS = 4000

export function normalizeInkStrokes(raw) {
  if (!Array.isArray(raw)) return []
  const strokes = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const page = Math.floor(Number(item.page))
    if (!(page > 0)) continue
    const tool = item.tool !== 'eraser' && INK_TOOLS.includes(item.tool) ? item.tool : 'pen'
    const color = typeof item.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(item.color) ? item.color : INK_PALETTE[0]
    const width = Math.min(24, Math.max(0.5, Number(item.width) || 3))
    const points = (Array.isArray(item.points) ? item.points : [])
      .slice(0, MAX_POINTS)
      .map(point => ({ x: Number(point?.x) || 0, y: Number(point?.y) || 0 }))
    if (!points.length) continue
    strokes.push({ page, tool, color, width, points })
  }
  return strokes.slice(-MAX_STROKES)
}

function arrowHead(ctx, a, b, size) {
  const angle = Math.atan2(b.y - a.y, b.x - a.x)
  ctx.beginPath()
  ctx.moveTo(b.x, b.y)
  ctx.lineTo(b.x - size * Math.cos(angle - 0.42), b.y - size * Math.sin(angle - 0.42))
  ctx.moveTo(b.x, b.y)
  ctx.lineTo(b.x - size * Math.cos(angle + 0.42), b.y - size * Math.sin(angle + 0.42))
  ctx.stroke()
}

export function paintInkStroke(ctx, stroke) {
  const points = stroke?.points
  if (!points?.length) return
  const width = Math.max(0.5, Number(stroke.width) || 3)
  const tool = stroke.tool
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  if (tool === 'marker') { ctx.globalAlpha = 0.34; ctx.lineWidth = width * 4.2 } else ctx.lineWidth = width
  if (tool === 'pen' || tool === 'marker') {
    if (points.length < 2) {
      ctx.beginPath()
      ctx.arc(points[0].x, points[0].y, ctx.lineWidth / 2, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      return
    }
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let index = 1; index < points.length - 1; index += 1) {
      const midX = (points[index].x + points[index + 1].x) / 2
      const midY = (points[index].y + points[index + 1].y) / 2
      ctx.quadraticCurveTo(points[index].x, points[index].y, midX, midY)
    }
    const last = points[points.length - 1]
    ctx.lineTo(last.x, last.y)
    ctx.stroke()
  } else if (tool === 'line' || tool === 'arrow') {
    const a = points[0]
    const b = points[points.length - 1]
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    if (tool === 'arrow') arrowHead(ctx, a, b, Math.max(11, width * 3.4))
  } else if (tool === 'rect') {
    const a = points[0]
    const b = points[points.length - 1]
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  } else if (tool === 'ellipse') {
    const a = points[0]
    const b = points[points.length - 1]
    const radiusX = Math.abs(b.x - a.x) / 2
    const radiusY = Math.abs(b.y - a.y) / 2
    if (radiusX >= 0.5 && radiusY >= 0.5) {
      ctx.beginPath()
      ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, radiusX, radiusY, 0, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}

function segmentDistance(point, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

export function inkStrokeHits(stroke, point, radius = 0) {
  const points = stroke?.points
  if (!points?.length) return false
  const width = Math.max(0.5, Number(stroke.width) || 3)
  const pad = radius + (stroke.tool === 'marker' ? width * 2.1 : width / 2)
  if (stroke.tool === 'pen' || stroke.tool === 'marker') {
    return points.some(item => Math.hypot(item.x - point.x, item.y - point.y) <= pad)
  }
  const a = points[0]
  const b = points[points.length - 1]
  if (stroke.tool === 'line' || stroke.tool === 'arrow') return segmentDistance(point, a, b) <= pad
  return point.x >= Math.min(a.x, b.x) - pad && point.x <= Math.max(a.x, b.x) + pad
    && point.y >= Math.min(a.y, b.y) - pad && point.y <= Math.max(a.y, b.y) + pad
}
