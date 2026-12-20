const assert = require('node:assert/strict')
const { cleanupTranscript, MODELS, DEFAULT_MODEL_ID, resolveModel } = require('../electron/services/voice-service')

assert.equal(cleanupTranscript('[BLANK_AUDIO]\n你好 ， 世界'), '你好，世界')
assert.equal(cleanupTranscript('第一行\n第二行'), '第一行 第二行')
assert.equal(cleanupTranscript('(音乐)\n[SOUND]'), '')
assert.equal(cleanupTranscript(''), '')
assert.equal(cleanupTranscript('这个检验的核心是双重差分,处理组是2019年之后实施改革的公司。'), '这个检验的核心是双重差分，处理组是2019年之后实施改革的公司。')
assert.equal(cleanupTranscript('Non-GAAP EPS, ROE, and Tobin Q'), 'Non-GAAP EPS, ROE, and Tobin Q')
assert.equal(cleanupTranscript('优优独播剧场——YoYo Television Series Exclusive'), '')
assert.equal(cleanupTranscript('请不吝点赞 订阅 转发 打赏支持明镜与点点栏目'), '')
assert.equal(cleanupTranscript('未经许可，不得翻唱或使用'), '')
assert.equal(cleanupTranscript('感谢观看。'), '')
assert.equal(cleanupTranscript('Hello\n优优独播剧场——YoYo Television Series Exclusive'), 'Hello')

assert.ok(MODELS.length >= 2)
assert.equal(new Set(MODELS.map(model => model.id)).size, MODELS.length)
assert.ok(MODELS.some(model => model.id === DEFAULT_MODEL_ID))
for (const model of MODELS) {
  assert.ok(model.file.endsWith('.bin'))
  assert.ok(model.url.endsWith(`/${model.file}`))
  assert.ok(model.bytes > 0)
  assert.ok(model.label && model.summary)
}
assert.equal(resolveModel('missing-model').id, DEFAULT_MODEL_ID)
assert.equal(resolveModel('small').id, 'small')

console.log('voice check passed')
