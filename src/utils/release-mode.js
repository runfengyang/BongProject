import pkg from '../../package.json'

// 公开 Release 版关闭 BongMaster 模块（同步/导入/连接 BongMaster 库）；这是个人版与公开版唯一的模块差异。
export const OPENCODE_ONLY = import.meta.env.VITE_BONGPROJECT_OPENCODE_ONLY === '1'

// 个人版与公开版都只启用 OpenCode 内核；需要恢复 Kimi 内核时把 package.json 的 kimiKernel 改为 true 并重新打包（主进程读取同一开关）。
export const CHAT_OPENCODE_ONLY = pkg.kimiKernel !== true

// 投稿进展模块（SubmissionCard / 投稿抓取）默认不随包发布；需要时把 package.json 的 submissionTracking 改为 true 并重新 build
// （vite.config.js 在构建时把该开关注入成 import.meta.env.VITE_BONGPROJECT_SUBMISSION_TRACKING；主进程和 MCP 读同一个 package.json 开关）。
export const SUBMISSION_TRACKING = import.meta.env.VITE_BONGPROJECT_SUBMISSION_TRACKING === '1'
