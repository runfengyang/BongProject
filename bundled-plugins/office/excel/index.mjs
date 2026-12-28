import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
const skillId = pkg.officeSkillId
const skillDir = path.join(dir, 'skills', skillId)
const skillFile = path.join(skillDir, 'SKILL.md')

function resolvePython() {
  const py = path.resolve(dir, '..', '..', '..', 'office-plugins-venv', 'bin', 'python')
  return fs.existsSync(py) ? py : 'python3'
}

function buildContent() {
  const py = resolvePython()
  const raw = fs.readFileSync(skillFile, 'utf8').split('{skill_path}').join(skillDir)
  const gate = path.join(skillDir, 'scripts', 'xlsx_tools.py')
  const head = [
    '> 本机运行环境（路径已解析为绝对路径）：',
    `> - 技能根目录：\`${skillDir}\``,
    `> - 专用 Python 解释器（已装 openpyxl、pandas、xlsxwriter 等）：\`${py}\`（若该路径不存在可临时用 \`python3\`）。`,
    `> - 公式重算与验证门控脚本直接运行：\`${py} "${gate}" recalc <file.xlsx>\` 与 \`${py} "${gate}" verify <file.xlsx>\`。`,
    '> - 若本机没有 LibreOffice 导致重算 deferred 或缺 formulas，按技能的 independent-QA 规则独立计算核对，绝不反复 pip 安装或编造验证通过；写工作簿脚本也一律用上述解释器执行。',
    ''
  ].join('\n')
  return head + '\n' + raw + `\n\n## 插件要求\n\n${pkg.officeSkillInstructions}\n`
}

export default {
  id: skillId,
  async setup(ctx) {
    if (!ctx.skill?.transform) return
    const content = buildContent()
    await ctx.skill.transform(editor => {
      editor.add({
        id: skillId,
        name: skillId,
        description: '创建与分析 Excel（.xlsx/.csv）电子表格，支持公式、图表、条件格式与财务模型。',
        path: skillFile,
        content
      })
    })
  }
}
