import fs from 'node:fs'
import path from 'node:path'
import { buildHubButtonCss, HUB_CSS_BANNER } from '../src/utils/hub-button-spacing.mjs'
const outPath = path.resolve('src/styles/hub-button-spacing.css')
const content = HUB_CSS_BANNER + '\n' + buildHubButtonCss() + '\n'
fs.writeFileSync(outPath, content, 'utf8')
console.log('wrote src/styles/hub-button-spacing.css')
