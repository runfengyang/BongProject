// LaTeX 工作区桥接：MCP 进程（独立进程）通过 userData 下的 unix socket 访问主进程里的
// TexcraftService（编译、编译结果、版本历史/恢复、Overleaf 同步）。
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const MAX_REQUEST = 256 * 1024
const MAX_RESPONSE = 8 * 1024 * 1024

function endpointFor(userData) {
  return path.join(path.resolve(String(userData || '')), 'texcraft.sock')
}

function probe(endpoint) {
  return new Promise(resolve => {
    const socket = net.connect(endpoint)
    const timer = setTimeout(() => { socket.destroy(); resolve(false) }, 150)
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true) })
    socket.once('error', () => { clearTimeout(timer); resolve(false) })
  })
}

async function listenForTexcraftRequests(userData, handler) {
  if (process.platform === 'win32') return { available: false, close: async () => {} }
  const endpoint = endpointFor(userData)
  fs.mkdirSync(path.dirname(endpoint), { recursive: true })
  if (fs.existsSync(endpoint)) {
    if (await probe(endpoint)) throw new Error('LaTeX 桥接已在运行')
    fs.rmSync(endpoint, { force: true })
  }
  const sockets = new Set()
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let buffer = ''
    let responding = false
    socket.on('data', chunk => {
      if (responding) return
      buffer += chunk.toString('utf8')
      if (buffer.length > MAX_REQUEST) { socket.destroy(); return }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      responding = true
      const line = buffer.slice(0, newline)
      Promise.resolve().then(async () => JSON.parse(line)).then(input => handler(input || {})).catch(error => ({ ok: false, error: String(error?.message || error) })).then(response => {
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

function requestTexcraft(userData, input, timeoutMs = 180000) {
  if (process.platform === 'win32') return Promise.resolve({ ok: false, error: '仅支持 macOS' })
  const endpoint = endpointFor(userData)
  return new Promise(resolve => {
    let settled = false
    let timer = null
    const socket = net.connect(endpoint)
    const finish = response => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      socket.destroy()
      resolve(response)
    }
    timer = setTimeout(() => finish({ ok: false, error: 'LaTeX 工作区没有响应（超时）' }), timeoutMs)
    socket.once('error', () => finish({ ok: false, error: 'BongProject 的 LaTeX 工作区未打开：请先在应用里打开 LaTeX 标签页' }))
    socket.once('connect', () => { socket.write(`${JSON.stringify(input || {})}\n`) })
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8')
      if (buffer.length > MAX_RESPONSE) { finish({ ok: false, error: 'LaTeX 工作区响应过大' }); return }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      try { finish(JSON.parse(buffer.slice(0, newline))) } catch (error) { finish({ ok: false, error: `LaTeX 工作区响应无法解析：${error.message}` }) }
    })
  })
}

module.exports = { endpointFor, listenForTexcraftRequests, requestTexcraft }
