import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  CJK_METRICS,
  buildPaperWatchButtonCss,
  opticalVertical,
  textButtonPadding,
  iconTextButtonPadding
} from '../src/utils/optical-button.mjs'

for (const [fsKey, m] of Object.entries(CJK_METRICS)) {
  assert.ok(Math.abs(m.gTop + m.gBot + m.inkH - m.L) < 0.02, `metrics do not sum to line box for ${fsKey}`)
}

for (const [h, fs, b] of [[32, 13.5, 2], [28, 12.5, 2], [36, 13.5, 2], [24, 13, 0], [20, 12, 0]]) {
  const v = opticalVertical({ height: h, fontSize: fs, border: b })
  assert.ok(Math.abs(v.top + v.bottom + v.lineHeight + b - h) < 1e-9, `total height must stay ${h}`)
  assert.ok(Math.abs(v.visualTop - v.visualBot) < 0.03, `optical top/bottom whitespace mismatch at ${h}`)
  const t = textButtonPadding({ height: h, fontSize: fs, border: b })
  assert.ok(t.left === t.right && t.left > 0, 'text horizontal insets symmetric and positive')
}

const ico = iconTextButtonPadding({ height: 32, fontSize: 13.5, iconSize: 14 })
assert.ok(Math.abs(ico.visualIconOuter - 10) <= 0.05, `visual icon outer should be ~10px, got ${ico.visualIconOuter}`)
assert.ok(Math.abs(ico.visualGap - 10) <= 0.05, `visual icon-text gap should be ~10px, got ${ico.visualGap}`)
assert.ok(Math.abs(ico.right - 16) <= 0.01, `text outer should be 16px, got ${ico.right}`)

const cssFile = path.resolve('src/styles/paper-watch.css')
const css = fs.readFileSync(cssFile, 'utf8')
const expected = buildPaperWatchButtonCss()
assert.ok(css.includes(expected), 'paper-watch.css optical-buttons block is out of date; run node scripts/sync-pw-buttons.mjs')
assert.ok(css.includes('.pw-app .icon:not(button)'), 'icon glyph rule must exclude buttons (.pw-btn.icon collision)')
assert.ok(css.includes('.pw-app .pw-btn:not(.icon):has(> span + .icon)'), 'trailing-icon buttons must use element sibling selector')
assert.ok(!css.includes('> .icon:last-child'), 'never distinguish icon side via :last-child on icon (text nodes are ignored)')

// Template contract: icon+text labels are wrapped in <span> so sibling selectors work.
const btnRe = /<button\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/button>/g
for (const f of walkVue(path.resolve('src/paper-watch'))) {
  const t = fs.readFileSync(f, 'utf8')
  for (const m of t.matchAll(btnRe)) {
    const tagOpen = m[0].slice(0, m[0].indexOf('>') + 1)
    const inner = m[1]
    if (!/class="[^"]*pw-btn/.test(tagOpen) || inner.includes('<div') || !/<Icon\b/i.test(inner)) continue
    const bareText = inner.replace(/<Icon\b[^>]*\/>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '')
    if (bareText || inner.trim()) {
      if (bareText) assert.ok(inner.includes('<span'), `unwrapped label text in ${f}: ${inner.trim().slice(0, 50)}`)
    }
  }
}

function walkVue(dir) {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walkVue(p))
    else if (e.name.endsWith('.vue')) out.push(p)
  }
  return out
}
assert.ok(!/\.pw-app \.pw-tgl[^{]*\{[^}]*padding/.test(expected), 'toggle switch geometry must not be touched by button spacing')
assert.ok(!/\.pw-app \.pw-save-hub-row[^{]*\{[^}]*padding/.test(expected), 'full-width save hub row padding untouched')

console.log('paper watch optical button check passed')
