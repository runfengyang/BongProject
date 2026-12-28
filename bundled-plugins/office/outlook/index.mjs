import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.join(dir, 'skills', 'outlook')
const skillFile = path.join(skillDir, 'SKILL.md')
const runtimeFile = path.join(dir, '.runtime-mcp.json')

function readMcpConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'))
    if (j?.outlook?.command) return j.outlook
  } catch { /* fall through */ }
  return null
}

function buildContent() {
  const raw = fs.readFileSync(skillFile, 'utf8')
  return `> 本机运行环境：Outlook 工具通过 MCP 服务器 \`outlook\` 提供（基于 Microsoft Graph 与 MSAL 本地授权，token 缓存在应用隔离目录，不走 Kimi 桥）。优先直接调用 \`outlook\` MCP 工具（或 codemode execute 中的 tools["outlook"] 工具）。\n>\n> 登录流程：未登录或报 No valid token found 时调用一次 \`login\`。\`login\` 正常返回 \`error: "device_code_required"\` 时，其 \`message\` 字段里含有微软登录网址和用户码——**立即把登录网址和用户码清楚地展示给用户**，请用户在浏览器打开网址输入用户码完成授权（不要说「登录卡住了」）。用户在浏览器授权后 MSAL 会在本进程后台轮询并保存 token，等用户说已完成（或隔十几秒）再调用 \`verify-login\` 确认登录结果。若 \`login\` 返回 \`Authentication failed: network_error\` / \`fetch failed\`，说明当前网络或代理节点到 \`login.microsoftonline.com\` 的 443 端口不通，直接如实告诉用户需要切换代理节点或检查代理规则，**不要连续重试 \`login\`**。\n\n` + raw
}

export default {
  id: 'outlook',
  async setup(ctx) {
    const cfg = readMcpConfig()
    if (cfg && ctx.mcp?.transform) {
      await ctx.mcp.transform(editor => {
        const { enabled, ...fileCfg } = cfg
        editor.set('outlook', { ...fileCfg })
      })
    }
    if (ctx.skill?.transform) {
      await ctx.skill.transform(editor => {
        editor.add({
          id: 'outlook',
          name: 'outlook',
          description: '读取、搜索与汇总 Outlook 邮件，起草/回复/发送邮件，查询与管理 Outlook 日历与日程（Microsoft 账号授权后使用）。',
          path: skillFile,
          content: buildContent()
        })
      })
    }
  }
}
