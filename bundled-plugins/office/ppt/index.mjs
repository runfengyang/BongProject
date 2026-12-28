import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.join(dir, 'skills', 'kimi-ppt')
const skillFile = path.join(skillDir, 'SKILL.md')
const mcpScript = path.join(dir, 'mcp_server.py')
const venvPython = path.resolve(dir, '..', '..', '..', 'office-plugins-venv', 'bin', 'python')

function ensurePythonEnv() {
  return fs.existsSync(venvPython) ? venvPython : 'python3'
}

function resolveSlidesBin() {
  const candidates = [
    path.resolve(dir, '..', 'bin', 'kimi-slides'),
    '/Applications/Kimi.app/Contents/Resources/resources/kimi-slides'
  ]
  for (const p of candidates) if (fs.existsSync(p)) return p
  return ''
}

function buildSkillContent(py) {
  const slidesBin = resolveSlidesBin()
  const raw = fs.readFileSync(skillFile, 'utf8')
  return raw
    .replaceAll('__PYTHON__', py)
    .replaceAll('__MCP_SCRIPT__', mcpScript)
    .replaceAll('__PLUGIN_DIR__', dir)
    .replaceAll('__SLIDES_BIN__', slidesBin || '（本机未找到 kimi-slides 渲染二进制）')
}

export default {
  id: 'kimi-ppt',
  async setup(ctx) {
    const py = ensurePythonEnv()
    const mcpArgs = ['--dir', dir]
    const slidesBin = resolveSlidesBin()
    if (slidesBin) mcpArgs.push('--slides-bin', slidesBin)
    if (ctx.mcp?.transform) {
      await ctx.mcp.transform(editor => {
        editor.set('kimi-ppt', { type: 'local', command: [py, mcpScript, ...mcpArgs] })
      })
    }
    if (ctx.skill?.transform) {
      const content = buildSkillContent(py)
      await ctx.skill.transform(editor => {
        editor.add({
          id: 'kimi-ppt',
          name: 'kimi-ppt',
          description: '创建、编辑与预览 PPT（.pptx）演示文稿。生成幻灯片、把文档做成 PPT、修改 PPT 文字、检查页面排版时使用。',
          path: skillFile,
          content
        })
      })
    }
    if (ctx.command?.transform) {
      await ctx.command.transform(editor => {
        editor.add({
          name: 'ppt',
          description: '创建或编辑一份 PPT 演示文稿',
          execute: async ({ sessionID, prompt, delivery }) => {
            await ctx.session.prompt({
              ...prompt,
              sessionID,
              text: `请加载并遵循 kimi-ppt 技能，用本地 PPT 工具完成以下演示文稿任务：${prompt.text}`,
              delivery
            })
          }
        })
      })
    }
  }
}
