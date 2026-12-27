import assert from 'node:assert/strict'
import {
  PASTE_COLLAPSE_CHARS,
  PASTE_COLLAPSE_LINES,
  blockExcerpt,
  blockStats,
  formatCharCount,
  makePasteBlock,
  makeQuoteBlock,
  shouldCollapsePaste
} from '../src/utils/paste-block.mjs'

assert.equal(shouldCollapsePaste('a'.repeat(PASTE_COLLAPSE_CHARS)), false)
assert.equal(shouldCollapsePaste('a'.repeat(PASTE_COLLAPSE_CHARS + 1)), true)
assert.equal(shouldCollapsePaste(Array.from({ length: PASTE_COLLAPSE_LINES }, () => 'x').join('\n')), false)
assert.equal(shouldCollapsePaste(Array.from({ length: PASTE_COLLAPSE_LINES + 1 }, () => 'x').join('\n')), true)

const crlf = makePasteBlock('第一行\r\n\r\n第二行\r\n')
assert.equal(crlf.content, '第一行\n\n第二行')
assert.equal(crlf.title, '粘贴的文本')
assert.deepEqual(blockStats(crlf.content), { lines: 3, chars: 8 })
assert.equal(blockExcerpt('\n  \n  开始打个人完整版   （保留）\n第二行', 8), '开始打个人完整版…')
assert.equal(blockExcerpt('   ', 10), '文本片段')
assert.equal(formatCharCount(2276), '2,276')

const emojiStats = blockStats('😀😀\nx')
assert.equal(emojiStats.chars, 4)
assert.equal(emojiStats.lines, 2)

const q = makeQuoteBlock({
  rawText: '第一段原文\n第二段原文\n',
  source: { kind: 'pdf', label: 'paper.pdf', page: 3, endPage: 4 }
})
assert.equal(q.title, '引用文本')
assert.equal(q.content, '第一段原文\n第二段原文')
assert.equal(q.originLabel, 'paper.pdf · 第 3–4 页')
assert.ok(q.promptText.includes('> 第一段原文') && q.promptText.includes('—— 引用自 `paper.pdf` · 第 3–4 页'), q.promptText)
assert.equal(q.promptText, makeQuoteBlock({ rawText: '第一段原文\n第二段原文\n', formatted: q.promptText, source: { kind: 'pdf', label: 'paper.pdf', page: 3, endPage: 4 } }).promptText)

const singlePage = makeQuoteBlock({ rawText: 'abc', source: { kind: 'pdf', label: 'a.pdf', page: 2 } })
assert.equal(singlePage.originLabel, 'a.pdf · 第 2 页')

console.log('paste-block check passed')
