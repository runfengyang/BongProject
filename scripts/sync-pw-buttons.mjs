import fs from 'node:fs'
import path from 'node:path'
import { buildPaperWatchButtonCss } from '../src/utils/optical-button.mjs'

const file = path.resolve('src/styles/paper-watch.css')
let css = fs.readFileSync(file, 'utf8')
const startTag = '/* optical-buttons:start'
const endTag = '/* optical-buttons:end */'
const start = css.indexOf(startTag)
const generated = buildPaperWatchButtonCss()
if (start >= 0) {
  const end = css.indexOf(endTag, start)
  if (end < 0) throw new Error('missing end marker for optical-buttons block')
  css = css.slice(0, start) + generated + css.slice(end + endTag.length)
} else {
  css = css.trimEnd() + '\n\n' + generated + '\n'
}
fs.writeFileSync(file, css, 'utf8')
console.log('synced optical-buttons block in src/styles/paper-watch.css')
