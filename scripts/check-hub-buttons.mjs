import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildHubButtonCss, hubRulePlans, HUB_SCOPE, HUB_CSS_BANNER } from '../src/utils/hub-button-spacing.mjs'

const cssFile = 'src/styles/hub-button-spacing.css'
const expected = HUB_CSS_BANNER + '\n' + buildHubButtonCss() + '\n'
assert.equal(fs.readFileSync(cssFile, 'utf8'), expected, 'src/styles/hub-button-spacing.css out of date; run npm run sync:hub-buttons')

assert.ok(!/(^|[\s;{])(height|width)\s*:/.test(buildHubButtonCss()), 'hub button rules must never override button height or width (preserves click ranges & bar layouts)')

const plans = hubRulePlans()
for (const group of [plans.seg, plans.chip, plans.text, plans.iconText]) {
  for (const p of group) {
    assert.ok(Math.abs(p.top + p.bottom + p.lineHeight + p.border - p.expectedHeight) < 0.03, `vertical sum mismatch on ${p.sel}: got total ${p.top + p.bottom + p.lineHeight + p.border}, expected ${p.expectedHeight}`)
    assert.ok(p.top >= 0 && p.bottom >= 0 && p.left !== undefined, `negative padding on ${p.sel}`)
  }
}

for (const rawLine of buildHubButtonCss().split('\n')) {
  const line = rawLine.trim()
  if (!line || line.startsWith('/*')) continue
  const selPart = line.split('{')[0].trim()
  for (const single of selPart.split(',').map(s => s.trim())) {
    assert.ok(single.startsWith(HUB_SCOPE + ' '), `rule not scoped to hub pages: ${single}`)
    assert.ok(!single.includes(':last-child') || single.includes('span'), `avoid bare icon :last-child selector: ${single}`)
  }
}
assert.ok(plans.iconOnly.every(p => buildHubButtonCss().includes(`${p.sel} { display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1; }`)), 'icon-only buttons centered with zero padding')

console.log('hub optical button check passed')
