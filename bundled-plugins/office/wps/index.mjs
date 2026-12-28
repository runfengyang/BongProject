import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
const skillId = pkg.officeSkillId
const skillDir = path.join(dir, 'skills', skillId)
const skillFile = path.join(skillDir, 'SKILL.md')
const userData = path.resolve(dir, '..', '..', '..')
const managedCli = path.join(userData, 'kdocs-cli', 'bin', 'kdocs-cli')
const managedCliDir = path.dirname(managedCli)
const scriptsDir = path.join(skillDir, 'scripts')
const authRoot = path.join(userData, 'kdocs-auth')

function resolveCli() {
  if (fs.existsSync(managedCli)) return managedCli
  const userKimiCli = path.join(process.env.HOME || '', '.kimi-work', 'bin', 'kdocs-cli')
  if (fs.existsSync(userKimiCli)) return userKimiCli
  return managedCli
}

function buildContent() {
  const cli = resolveCli()
  const raw = fs.readFileSync(skillFile, 'utf8').split('{skill_path}').join(skillDir)
  const head = [
    '> 本机运行环境（路径已解析为绝对路径，覆盖下文里的默认安装目录与环境变量默认值）：',
    `> - 技能根目录：\`${skillDir}\`（references/ 与 scripts/ 都在此目录下，用绝对路径读取/执行）。`,
    `> - kdocs-cli 可执行文件：\`${cli}\`（用 \`"${cli}" ...\` 调用，不要依赖全局 PATH）。若该文件不存在，先运行 \`KDOCS_CLI_DIR="${managedCliDir}" bash "${path.join(scriptsDir, 'setup.sh')}"\` 安装（官方脚本自带 SHA256 校验）。`,
    `> - 所有 bash 调用统一带上环境变量 \`KDOCS_AUTH_ROOT="${authRoot}" KDOCS_CLI_DIR="${managedCliDir}"\`（持久化与密钥链相关脚本均使用本应用目录，绝不写 /mnt/agents）。`,
    `> - 认证（本地 macOS，不走云端沙箱）：先运行 \`"${cli}" auth status\` 检查；未登录时优先用两步无阻塞脚本 \`KDOCS_AUTH_ROOT="${authRoot}" bash "${path.join(scriptsDir, 'auth_login.sh')}"\` 生成浏览器登录链接给用户打开，再用 \`... auth_login.sh poll\` 轮询落盘（exit 2 表示用户尚未完成，稍后重试，不要死循环），或直接引导用户运行 \`"${cli}" auth login\`。Token 绝不打印到对话里。`,
    `> - 下文里 ~/.kimi-work/bin/kdocs-cli 或 kdocs-cli 相对路径均以本说明的绝对路径为准；如需升级用 \`"${cli}" upgrade -y\`。`,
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
        description: 'WPS 云文档 / 金山文档工具：在线创建、读取、编辑、搜索、分享云文档、表格、PPT 与知识库。',
        path: skillFile,
        content
      })
    })
  }
}
