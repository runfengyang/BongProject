import assert from 'node:assert/strict'
import { cardPath, settleDuration, settleValue, tabInsertionIndex, tabShiftTargets } from '../src/utils/tab-drag.mjs'

// Floating card outline: 6px radius at rest (p=0) grows to 14px when floating (p=1), never any liquid feet.
const rest = cardPath(10, 20, 100, 30, 0)
const floated = cardPath(10, 20, 100, 30, 1)
assert.match(rest, /Q 110 20 110 26 /)
assert.match(floated, /Q 110 20 110 28\.4 /)
assert.match(rest, /Q 110 50 104 50 /)
assert.match(floated, /Q 110 50 96 50 /)
assert.doesNotMatch(rest, / C /)
assert.doesNotMatch(floated, / C /)

// Slots: [100..210] [210..320] [320..430] [430..540]
const slots = [0, 1, 2, 3].map(i => ({ left: 100 + i * 110, center: 155 + i * 110 }))
assert.equal(tabInsertionIndex(slots, 0, 140), 0)
assert.equal(tabInsertionIndex(slots, 0, 270), 1)
assert.equal(tabInsertionIndex(slots, 0, 500), 3)
assert.deepEqual(tabShiftTargets(slots, 0, 3), [0, -110, -110, -110])
assert.deepEqual(tabShiftTargets(slots, 1, 0), [110, 0, 0, 0])
assert.deepEqual(tabShiftTargets(slots, 2, 2), [0, 0, 0, 0])
assert.deepEqual(tabShiftTargets(slots, 1, 2), [0, 0, -110, 0])

// Release settle must finish in a short, bounded time and land exactly on the slot.
for (const [from, to, v0] of [[100, 130, 0], [100, 130, 1800], [100, 60, -1200], [100, 250, 3000], [100, 100, 500]]) {
  const dur = settleDuration(from, to)
  assert.ok(dur >= 110 && dur <= 230, `settle duration ${dur} out of range`)
  assert.equal(settleValue(from, to, v0, dur, 0), from)
  assert.equal(settleValue(from, to, v0, dur, dur), to)
  let low = Infinity
  let high = -Infinity
  for (let t = 0; t <= dur; t += 8) {
    const x = settleValue(from, to, v0, dur, t)
    low = Math.min(low, x)
    high = Math.max(high, x)
  }
  assert.ok(high <= Math.max(from, to) + 0.01, `overshoot high ${high}`)
  assert.ok(low >= Math.min(from, to) - 0.01, `overshoot low ${low}`)
}
assert.equal(settleValue(100, 100, 500, settleDuration(100, 100), 40), 100)

console.log('tab drag check passed')
