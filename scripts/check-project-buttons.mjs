import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  buildProjectButtonCss, projectRulePlans,
  PROJECT_SCOPE, TASK_DETAIL_SCOPE, PROJECT_CSS_BANNER
} from '../src/utils/project-button-spacing.mjs'

const cssFile = 'src/styles/project-button-spacing.css'
const css = buildProjectButtonCss()
assert.equal(fs.readFileSync(cssFile, 'utf8'), PROJECT_CSS_BANNER + '\n' + css + '\n', `${cssFile} out of date; run npm run sync:proj-buttons`)

assert.ok(!/(^|[\s;{])\s*(min-|max-)?(width|height)\s*:/i.test(css), 'project rules must never override width/height/min-width/max-width/min-height/max-height')
assert.ok(!/(^|[\s;{])\s*line-height\s*:/i.test(css), 'project rules must not override line-height (keeps original click height exact)')

const plans = projectRulePlans()
for (const p of plans.text) {
  assert.equal(p.top, p.expectedPt)
  assert.equal(p.bottom, p.expectedPb)
  assert.ok(p.left > 0 && p.left === p.right, `text button horizontal padding symmetric positive: ${p.sel}`)
}
for (const p of plans.iconText) {
  assert.equal(p.top, p.expectedPt)
  assert.equal(p.bottom, p.expectedPb)
  assert.ok(p.left > 0 && p.right > 0 && p.gap > 0, `icon+text paddings/gap positive: ${p.sel}`)
  if (p.trailing) {
    assert.ok(p.left > p.right, `trailing icon must mirror (textOuter left > iconOuter right): ${p.sel}`)
    assert.ok(p.sel.includes(':has(> span + svg)'), `trailing selector must use > span + svg: ${p.sel}`)
  } else if (p.sel.includes(':has(')) {
    assert.ok(p.left < p.right, `left icon must have compact left & wider text side: ${p.sel}`)
    assert.ok(p.sel.includes(':has(> svg + span)'), `left icon selector must use > svg + span: ${p.sel}`)
  }
}

for (const rawLine of css.split('\n')) {
  const line = rawLine.trim()
  if (!line || line.startsWith('/*') || line.startsWith('@container') || line === '}') continue
  const selPart = line.split('{')[0].trim()
  for (const single of selPart.split(',').map(s => s.trim())) {
    assert.ok(single.startsWith(PROJECT_SCOPE + ' ') || single.startsWith(TASK_DETAIL_SCOPE + ' '), `rule not scoped to project non-LaTeX sections: ${single}`)
    assert.ok(!single.includes('bp-latex-section') && !single.includes('.bp-tc-'), `must never target LaTeX view: ${single}`)
    assert.ok(!single.includes(':last-child'), `never use :last-child for icon side: ${single}`)
    assert.ok(!single.includes('.rm-check'), `never target checkboxes: ${single}`)
  }
}

console.log('project optical button check passed')
