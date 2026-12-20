import assert from 'node:assert/strict'
import { htmlToMarkdown } from '../src/utils/chat-copy.mjs'

const text = value => ({ nodeType: 3, nodeValue: value })
const el = (tag, attrs = {}, children = []) => {
  const node = {
    nodeType: 1,
    nodeName: tag,
    childNodes: children,
    getAttribute: name => attrs[name] ?? null
  }
  node.textContent = children.map(child => (child.nodeType === 3 ? child.nodeValue : child.textContent || '')).join('')
  return node
}
const root = (...children) => el('DIV', {}, children)

assert.equal(
  htmlToMarkdown(root(el('P', {}, [text('Hello '), el('STRONG', {}, [text('world')]), text(' and '), el('CODE', {}, [text('x=1')])]))),
  'Hello **world** and `x=1`'
)
assert.equal(
  htmlToMarkdown(root(el('UL', {}, [el('LI', {}, [text('one')]), el('LI', {}, [text('two')])]))),
  '- one\n- two'
)
assert.equal(
  htmlToMarkdown(root(el('BLOCKQUOTE', {}, [el('P', {}, [text('quoted')])]))),
  '> quoted'
)
assert.equal(
  htmlToMarkdown(root(el('P', {}, [text('see '), el('A', { href: 'https://example.com' }, [text('docs')])]))),
  'see [docs](https://example.com)'
)
assert.equal(
  htmlToMarkdown(root(el('P', {}, [text('a')]), el('P', { class: 'bp-chat-actions' }, [el('BUTTON', {}, [text('复制')])]))),
  'a'
)

console.log('chat copy markdown check passed')
