const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

function endpointFor(userData) {
  return path.join(path.resolve(String(userData || '')), 'hub-tools.sock')
}

function probe(endpoint) {
  return new Promise(resolve => {
    const socket = net.connect(endpoint)
    const timer = setTimeout(() => { socket.destroy(); resolve(false) }, 150)
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true) })
    socket.once('error', () => { clearTimeout(timer); resolve(false) })
  })
}

// 主进程监听 hub-tools.sock，把「主页 AI 专属 MCP」的请求交给主进程里的实时服务执行。
// 按换行缓冲完整 JSON 帧，避免大响应被 TCP 分片截断。
async function listenForHubBridge(userData, handler) {
  if (process.platform !== 'darwin') return { available: false, close: async () => {} }
  const endpoint = endpointFor(userData)
  fs.mkdirSync(path.dirname(endpoint), { recursive: true })
  if (fs.existsSync(endpoint)) {
    if (await probe(endpoint)) throw new Error('主页 AI 工具桥接已在运行')
    fs.rmSync(endpoint, { force: true })
  }
  const sockets = new Set()
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let buffer = ''
    let handled = false
    socket.on('data', chunk => {
      if (handled) return
      buffer += chunk.toString('utf8')
      if (buffer.length > 32 * 1024 * 1024) { socket.destroy(); return }
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      handled = true
      const line = buffer.slice(0, nl)
      Promise.resolve().then(async () => {
        const input = JSON.parse(line)
        const value = await handler({ action: String(input.action || ''), args: input.args && typeof input.args === 'object' ? input.args : {} })
        return { ok: true, value }
      }).catch(error => ({ ok: false, error: String(error?.message || error) })).then(response => {
        if (!socket.destroyed) socket.end(`${JSON.stringify(response)}\n`)
      })
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(endpoint, resolve)
  })
  server.on('error', () => {})
  fs.chmodSync(endpoint, 0o600)
  let closed = false
  return {
    available: true,
    path: endpoint,
    close: () => new Promise(resolve => {
      if (closed) { resolve(); return }
      closed = true
      for (const socket of sockets) socket.destroy()
      server.close(() => { fs.rmSync(endpoint, { force: true }); resolve() })
    })
  }
}

async function requestHubBridge(userData, action, args = {}, { timeoutMs = 60000 } = {}) {
  if (process.platform !== 'darwin') throw new Error('主页 AI 专属工具目前仅在 macOS 可用')
  const endpoint = endpointFor(userData)
  return new Promise((resolve, reject) => {
    let settled = false
    let buffer = ''
    const socket = net.connect(endpoint)
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('BongProject 主进程响应超时')), timeoutMs)
    socket.once('connect', () => socket.write(`${JSON.stringify({ action, args })}\n`))
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8')
      if (buffer.length > 32 * 1024 * 1024) { finish(new Error('桥接响应过大')); return }
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      try {
        const parsed = JSON.parse(buffer.slice(0, nl))
        if (parsed.ok === false) finish(new Error(parsed.error || '操作失败'))
        else finish(null, parsed.value)
      } catch (err) { finish(new Error(`桥接响应格式错误：${err.message}`)) }
    })
    socket.once('error', () => finish(new Error('BongProject 桌面应用未运行，请先在桌面打开应用后再执行该工具')))
    socket.once('close', () => finish(new Error('桥接连接已关闭')))
  })
}

module.exports = { endpointFor, listenForHubBridge, requestHubBridge }
