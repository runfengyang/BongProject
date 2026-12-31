export function normalizeRotation(value) {
  const rounded = Math.round((Number(value) || 0) / 90) * 90
  return ((rounded % 360) + 360) % 360
}

export function rotateRect(rect, rotation, boxWidth, boxHeight) {
  const r = normalizeRotation(rotation)
  const x = Number(rect?.x) || 0
  const y = Number(rect?.y) || 0
  const w = Number(rect?.w) || 0
  const h = Number(rect?.h) || 0
  if (r === 90) return { x: boxHeight - y - h, y: x, w: h, h: w }
  if (r === 180) return { x: boxWidth - x - w, y: boxHeight - y - h, w, h }
  if (r === 270) return { x: y, y: boxWidth - x - w, w: h, h: w }
  return { x, y, w, h }
}

export function rotatePoint(point, rotation, boxWidth, boxHeight) {
  const r = normalizeRotation(rotation)
  const x = Number(point?.x) || 0
  const y = Number(point?.y) || 0
  if (r === 90) return { x: boxHeight - y, y: x }
  if (r === 180) return { x: boxWidth - x, y: boxHeight - y }
  if (r === 270) return { x: y, y: boxWidth - x }
  return { x, y }
}

export function layerRotationTransform(rotation) {
  const r = normalizeRotation(rotation)
  if (r === 90) return 'rotate(90deg) translateY(-100%)'
  if (r === 180) return 'rotate(180deg) translate(-100%, -100%)'
  if (r === 270) return 'rotate(-90deg) translateX(-100%)'
  return ''
}
