import assert from 'node:assert/strict'
import { rotatePoint, rotateRect } from '../src/utils/pdf-rotation.mjs'
import { INK_LABELS, INK_TOOLS, inkStrokeHits, normalizeInkStrokes, paintInkStroke } from '../src/utils/pdf-ink.mjs'

for (const rotation of [0, 90, 180, 270]) {
  const corner = rotateRect({ x: 40, y: 130, w: 0, h: 0 }, rotation, 612, 792)
  assert.deepEqual(rotatePoint({ x: 40, y: 130 }, rotation, 612, 792), { x: corner.x, y: corner.y }, `rotatePoint matches rotateRect at ${rotation}`)
  const boxWidth = rotation % 180 === 0 ? 612 : 792
  const boxHeight = rotation % 180 === 0 ? 792 : 612
  for (const point of [{ x: 100, y: 200 }, { x: 0, y: 0 }, { x: 612, y: 792 }]) {
    const display = rotatePoint(point, rotation, 612, 792)
    const back = rotatePoint(display, (360 - rotation) % 360, boxWidth, boxHeight)
    assert.ok(Math.abs(back.x - point.x) < 1e-9 && Math.abs(back.y - point.y) < 1e-9, `rotatePoint round trip at ${rotation}`)
  }
}

const pen = { page: 1, tool: 'pen', color: '#ff3b30', width: 4, points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }] }
assert.equal(inkStrokeHits(pen, { x: 50, y: 1 }, 0), true)
assert.equal(inkStrokeHits(pen, { x: 50, y: 8 }, 0), false)
assert.equal(inkStrokeHits(pen, { x: 50, y: 10 }, 9), true)

const line = { page: 1, tool: 'line', color: '#000000', width: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }
assert.equal(inkStrokeHits(line, { x: 50, y: 1 }, 0), true)
assert.equal(inkStrokeHits(line, { x: 50, y: 5 }, 0), false)

const rect = { page: 1, tool: 'rect', color: '#000000', width: 2, points: [{ x: 10, y: 10 }, { x: 110, y: 110 }] }
assert.equal(inkStrokeHits(rect, { x: 60, y: 60 }, 0), true)
assert.equal(inkStrokeHits(rect, { x: 5, y: 5 }, 0), false)

const normalized = normalizeInkStrokes([
  { page: '2', tool: 'marker', color: 'red', width: '99', points: [{ x: '1', y: '2' }] },
  { page: 0, tool: 'pen', color: '#000', width: 3, points: [{ x: 1, y: 1 }] },
  { page: 1, tool: 'eraser', color: '#000', width: 3, points: [{ x: 1, y: 1 }] },
  { page: 1, tool: 'pen', color: '#000', width: 3, points: [] },
  'bad'
])
assert.equal(normalized.length, 2)
assert.deepEqual(normalized[0], { page: 2, tool: 'marker', color: '#ff3b30', width: 24, points: [{ x: 1, y: 2 }] })
assert.equal(normalized[1].tool, 'pen')
assert.deepEqual(normalizeInkStrokes(null), [])

function mockContext() {
  const calls = []
  const store = {}
  const ctx = new Proxy(store, {
    get(target, prop) {
      if (prop === 'calls') return calls
      if (prop in target) return target[prop]
      return (...args) => calls.push([prop, ...args])
    },
    set(target, prop, value) {
      target[prop] = value
      calls.push([`=${String(prop)}`, value])
      return true
    }
  })
  return ctx
}

for (const tool of INK_TOOLS) {
  if (tool === 'eraser') continue
  assert.ok(INK_LABELS[tool], `label for ${tool}`)
  const cases = [
    { page: 1, tool, color: '#007aff', width: 3, points: [{ x: 10, y: 10 }, { x: 60, y: 40 }, { x: 90, y: 80 }] },
    { page: 1, tool, color: '#007aff', width: 3, points: [{ x: 10, y: 10 }] }
  ]
  for (const stroke of cases) {
    const ctx = mockContext()
    paintInkStroke(ctx, stroke)
    const saves = ctx.calls.filter(call => call[0] === 'save').length
    const restores = ctx.calls.filter(call => call[0] === 'restore').length
    assert.equal(saves, 1, `${tool} saves once`)
    assert.equal(restores, 1, `${tool} restores once`)
  }
}

const markerCtx = mockContext()
paintInkStroke(markerCtx, { page: 1, tool: 'marker', color: '#ffcc00', width: 4, points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] })
assert.ok(markerCtx.calls.some(call => call[0] === '=globalAlpha' && call[1] === 0.34))
assert.ok(markerCtx.calls.some(call => call[0] === '=lineWidth' && Math.abs(call[1] - 16.8) < 1e-9))

const dotCtx = mockContext()
paintInkStroke(dotCtx, { page: 1, tool: 'pen', color: '#007aff', width: 6, points: [{ x: 5, y: 5 }] })
assert.ok(dotCtx.calls.some(call => call[0] === 'arc' && call[3] === 3))
assert.ok(dotCtx.calls.some(call => call[0] === 'fill'))

const rectCtx = mockContext()
paintInkStroke(rectCtx, { page: 1, tool: 'rect', color: '#007aff', width: 3, points: [{ x: 30, y: 40 }, { x: 10, y: 20 }] })
assert.deepEqual(rectCtx.calls.find(call => call[0] === 'strokeRect'), ['strokeRect', 10, 20, 20, 20])

const arrowCtx = mockContext()
paintInkStroke(arrowCtx, { page: 1, tool: 'arrow', color: '#007aff', width: 3, points: [{ x: 10, y: 10 }, { x: 60, y: 40 }] })
assert.equal(arrowCtx.calls.filter(call => call[0] === 'stroke').length, 2)

console.log('pdf ink check passed')
