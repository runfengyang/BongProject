import fs from 'node:fs'
import path from 'node:path'
import { buildProjectButtonCss, PROJECT_CSS_BANNER } from '../src/utils/project-button-spacing.mjs'

const outPath = path.resolve('src/styles/project-button-spacing.css')
fs.writeFileSync(outPath, PROJECT_CSS_BANNER + '\n' + buildProjectButtonCss() + '\n', 'utf8')
console.log('wrote src/styles/project-button-spacing.css')
