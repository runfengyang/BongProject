import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WECHAT_EMOJI, WECHAT_EMOJI_GROUPS, parseWechatEmoji, wechatEmojiById, wechatEmojiName, wechatEmojiValue } from '../src/utils/wechat-emoji.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
assert.equal(WECHAT_EMOJI.length, 105)
assert.equal(new Set(WECHAT_EMOJI.map(item => item.id)).size, 105)
assert.equal(new Set(WECHAT_EMOJI.map(item => item.value)).size, 105)
for (const item of WECHAT_EMOJI) {
  assert.ok(item.name && item.value === `wechat:${item.id}`)
  const file = path.join(root, 'public', 'wechat-emoji', `Expression_${item.id}@2x.png`)
  assert.ok(fs.existsSync(file) && fs.statSync(file).size > 0, `missing emoji asset ${item.id}`)
}
assert.equal(WECHAT_EMOJI_GROUPS.reduce((total, group) => total + group.items.length, 0), 105)
assert.equal(parseWechatEmoji('wechat:14'), 14)
assert.equal(parseWechatEmoji('wechat:999'), null)
assert.equal(parseWechatEmoji(''), null)
assert.equal(parseWechatEmoji('smile'), null)
assert.equal(wechatEmojiById(81).name, '弱')
assert.equal(wechatEmojiValue(105), 'wechat:105')
assert.equal(wechatEmojiValue(106), '')
assert.equal(wechatEmojiName('wechat:38'), '骷髅')
console.log('wechat emoji check passed')
