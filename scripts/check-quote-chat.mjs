import assert from 'node:assert/strict'
import { QUOTE_MAX_CHARS, buildQuoteMessage, lineRangeFromText } from '../src/utils/quote-to-chat.mjs'

assert.deepEqual(lineRangeFromText('l1\nl2\n', 'l1\nl2\nl3\nl4'), { startLine: 3, endLine: 4 })
assert.deepEqual(lineRangeFromText('l1\nl2\n', 'l1\nl2\nl3\nl4\n'), { startLine: 3, endLine: 4 })
assert.deepEqual(lineRangeFromText('', 'l1 partial'), { startLine: 1, endLine: 1 })
assert.deepEqual(lineRangeFromText('l1\nl2pre', 'l1\nl2pre tail'), { startLine: 2, endLine: 2 })
assert.deepEqual(lineRangeFromText('a\nb\nc\n', 'a\nb\nc\n'), { startLine: 4, endLine: 4 })

assert.equal(
  buildQuoteMessage({ text: 'hello\nworld', source: { kind: 'code', label: '/tmp/a.py', startLine: 12, endLine: 18 } }),
  '> hello\n> world\n\n—— 引用自 `/tmp/a.py` · 第 12–18 行'
)
assert.equal(
  buildQuoteMessage({ text: 'single', source: { kind: 'code', label: 'a.R', startLine: 3, endLine: 3 } }),
  '> single\n\n—— 引用自 `a.R` · 第 3 行'
)
assert.equal(
  buildQuoteMessage({ text: 'paper text', source: { kind: 'pdf', label: '/tmp/p.pdf', page: 3, endPage: 3 } }),
  '> paper text\n\n—— 引用自 `/tmp/p.pdf` · 第 3 页'
)
assert.equal(
  buildQuoteMessage({ text: 'paper text', source: { kind: 'pdf', label: '/tmp/p.pdf', page: 3, endPage: 5 } }),
  '> paper text\n\n—— 引用自 `/tmp/p.pdf` · 第 3–5 页'
)
assert.equal(
  buildQuoteMessage({ text: 'web text', source: { kind: 'web', title: 'Example', url: 'https://example.com/a' } }),
  '> web text\n\n—— 引用自 Example（https://example.com/a）'
)
assert.equal(
  buildQuoteMessage({ text: 'no title', source: { kind: 'web', title: '', url: 'https://example.com/a' } }),
  '> no title\n\n—— 引用自 https://example.com/a'
)
assert.equal(buildQuoteMessage({ text: '   \n  ', source: { kind: 'file', label: 'a.txt' } }), '')
assert.equal(buildQuoteMessage({ text: 'a\r\n\r\nb\r\n', source: { kind: 'file', label: 'notes.md' } }), '> a\n>\n> b\n\n—— 引用自 `notes.md`')

const clipped = buildQuoteMessage({ text: '0123456789', source: { kind: 'file', label: 'x.txt' } }, 5)
assert.equal(clipped, '> 01234…\n\n（引用内容过长，已截断为前 5 个字符）\n\n—— 引用自 `x.txt`')
assert.equal(QUOTE_MAX_CHARS, 10000)
console.log('quote chat check passed')
