const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

function endpointFor(userData) {
  return path.join(path.resolve(String(userData || '')), 'pdf-edit.sock')
}

function probe(endpoint) {
  return new Promise(resolve => {
    const socket = net.connect(endpoint)
    const timer = setTimeout(() => { socket.destroy(); resolve(false) }, 150)
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true) })
    socket.once('error', () => { clearTimeout(timer); resolve(false) })
  })
}

async function listenForPdfEditRequests(userData, handler) {
  if (process.platform !== 'darwin') return { available: false, close: async () => {} }
  const endpoint = endpointFor(userData)
  fs.mkdirSync(path.dirname(endpoint), { recursive: true })
  if (fs.existsSync(endpoint)) {
    if (await probe(endpoint)) throw new Error('PDF 编辑器桥接已在运行')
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
      if (buffer.length > 65536) { socket.destroy(); return }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      responding = true
      const line = buffer.slice(0, newline)
      Promise.resolve().then(async () => {
        const input = JSON.parse(line)
        return await handler({ projectId: input.projectId, ref: input.ref })
      }).catch(error => ({ delivered: false, error: String(error?.message || error) })).then(response => {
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

async function requestPdfEdit(userData, input) {
  if (process.platform !== 'darwin') return { delivered: false, error: '仅支持 macOS' }
  const projectId = Number(input?.projectId)
  if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new Error('无效的项目 ID')
  if (!input?.ref || !['asset', 'literature'].includes(input.ref.type)) throw new Error('无效的 PDF 引用')
  const endpoint = endpointFor(userData)
  return new Promise(resolve => {
    let settled = false
    const socket = net.connect(endpoint)
    const finish = response => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(response)
    }
    const timer = setTimeout(() => finish({ delivered: false, error: 'BongProject 窗口没有响应' }), 1500)
    socket.once('connect', () => socket.write(`${JSON.stringify({ projectId, ref: input.ref })}\n`))
    socket.on('data', chunk => {
      try { finish(JSON.parse(chunk.toString('utf8').split('\n')[0])) } catch { finish({ delivered: false, error: '响应格式错误' }) }
    })
    socket.once('error', () => finish({ delivered: false, error: 'BongProject 桌面应用未运行' }))
    socket.once('close', () => finish({ delivered: false, error: 'BongProject 桌面应用未运行' }))
  })
}

module.exports = { endpointFor, listenForPdfEditRequests, requestPdfEdit }
