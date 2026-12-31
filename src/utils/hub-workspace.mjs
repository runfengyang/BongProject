export function normHubDir(value) {
  return String(value || '').trim().replace(/^\/private(?=\/tmp\/)/, '').replace(/\/+$/, '')
}

// 内部按会话分配的 workspace/chats/<id> 只是任务的隔离工作目录，不是用户选择的项目文件夹。
export function isUnboundHubCwd(cwd, hubRoot) {
  const dir = normHubDir(cwd)
  if (!dir) return true
  const root = normHubDir(hubRoot)
  if (root && (dir === root || dir.startsWith(`${root}/chats/`))) return true
  return dir.endsWith('/hub-ai/workspace') || dir.includes('/hub-ai/workspace/chats/')
}
