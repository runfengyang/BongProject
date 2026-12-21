import pkg from '../../package.json'

export const OPENCODE_ONLY = import.meta.env.VITE_BONGPROJECT_OPENCODE_ONLY === '1'

// 个人版与公开版都只启用 OpenCode 内核；需要恢复 Kimi 内核时把 package.json 的 kimiKernel 改为 true 并重新打包（主进程读取同一开关）。
export const CHAT_OPENCODE_ONLY = pkg.kimiKernel !== true
