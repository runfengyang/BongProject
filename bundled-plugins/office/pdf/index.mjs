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
  const entry = path.join(skillDir, 'scripts', 'pdf.py')
  const head = [
    '> 本机运行环境（路径已解析为绝对路径）：',
    `> - 技能根目录：\`${skillDir}\`（routes/ 子文件用 \`read\` 工具从这个绝对目录下读取）。`,
    `> - 专用 Python 解释器（已装 reportlab、pypdf、pdfplumber、pikepdf、markdown2、pygments 等）：\`${py}\`（若该路径不存在可临时用 \`python3\`）。`,
    `> - PDF 主脚本：\`${py} "${entry}" <子命令> ...\`，inspect 检查也用该解释器。`,
    '> - 本机 PDF 首选 ReportLab 或本机 LaTeX/MacTeX 路线（已有 MacTeX 时 latex 路线可用）；不安装浏览器栈，不走需要 Kimi 云端令牌的步骤，不要自行 pip install。',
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
        description: 'PDF 创建、文本与表格提取、合并拆分、表单填写与页面处理工具。',
        path: skillFile,
        content
      })
    })
  }
}
