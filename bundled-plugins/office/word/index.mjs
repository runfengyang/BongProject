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
  const head = [
    '> 本机运行环境（路径已解析为绝对路径）：',
    `> - 技能根目录：\`${skillDir}\``,
    `> - 专用 Python 解释器（已预装依赖）：\`${py}\`（若该路径不存在可临时用 \`python3\`）。所有 Python 脚本都用 \`${py} <脚本绝对路径>\` 调用，不要执行 \`pip install --user\`（环境已装好依赖），不要走需要 Kimi 云端 IPC/令牌的脚本步骤。`,
    `> - 渲染预览脚本若依赖 Kimi 桌面进程，跳过该预览步骤，保留 docx 文件本身交付即可。`,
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
        description: '创建、编辑、审阅与修复 Word（.docx）文档，支持批注、修订、Markdown 转 Word 与本地脚本处理。',
        path: skillFile,
        content
      })
    })
  }
}
