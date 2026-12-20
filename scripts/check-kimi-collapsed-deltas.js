const assert = require('node:assert/strict')

;(async () => {
  const { createCollapsedDeltaBuffer } = await import('../src/utils/kimi-delta-buffer.mjs')
  const buffer = createCollapsedDeltaBuffer()
  const state = {
    turns: [{
      turn_id: 't1',
      items: [
        { item_id: 'r1', type: 'reasoning', text: '先想' },
        { item_id: 'a1', type: 'assistant_message', text: '答案' },
        { item_id: 'c1', type: 'tool_call', output: '' }
      ]
    }]
  }
  const delta = (item_id, text, extra = {}) => ({ type: 'item.delta', turn_id: 't1', item_id, field: 'text', delta: text, ...extra })

  assert.equal(buffer.buffer(state, delta('a1', '继续'), 'main'), false)
  assert.equal(buffer.buffer(state, delta('r1', '一步'), 'main'), true)
  assert.equal(buffer.buffer(state, delta('r1', '两步'), 'main'), true)
  assert.equal(buffer.buffer(state, delta('c1', 'out', { field: 'output' }), 'main'), true)
  assert.equal(state.turns[0].items[0].text, '先想')

  const flushed = buffer.setOpen('main', 'reasoning-t1', true)
  assert.deepEqual(flushed.map(item => [item.itemId, item.delta]), [['r1', '一步两步']])
  assert.equal(buffer.buffer(state, delta('r1', '展开时直通'), 'main'), false)
  assert.deepEqual(buffer.setOpen('main', 'reasoning-t1', false), [])

  buffer.buffer(state, delta('r1', '收起后缓存'), 'main')
  buffer.dropItem('main', 't1', 'r1')
  assert.deepEqual(buffer.setOpen('main', 'reasoning-t1', true), [])

  const activity = buffer.setOpen('main', 'activity-t1', true)
  assert.deepEqual(activity.map(item => [item.itemId, item.delta]), [['c1', 'out']])

  buffer.buffer(state, { ...delta('r1', '旧'), turn_id: 't1' }, 'main')
  buffer.clearBuffers('main')
  buffer.clearOpen('main')
  assert.deepEqual(buffer.setOpen('main', 'reasoning-t1', true), [])
  console.log('kimi collapsed deltas check passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
