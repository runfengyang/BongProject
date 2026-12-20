const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

function normalizeExternalUrl(input) {
  const url = new URL(String(input || ''))
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) throw new Error('不支持此外部链接')
  return url.href
}

function endpointFor(userData) {
  return path.join(path.resolve(String(userData || '')), 'browser-open.sock')
}

function probe(endpoint) {
  return new Promise(resolve => {
    const socket = net.connect(endpoint)
    const timer = setTimeout(() => { socket.destroy(); resolve(false) }, 150)
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true) })
    socket.once('error', () => { clearTimeout(timer); resolve(false) })
  })
}

async function listenForBrowserOpens(userData, handler) {
  if (process.platform !== 'darwin') return { available: false, close: async () => {} }
  const endpoint = endpointFor(userData)
  fs.mkdirSync(path.dirname(endpoint), { recursive: true })
  if (fs.existsSync(endpoint)) {
    if (await probe(endpoint)) throw new Error('工作台浏览器桥接已在运行')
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
        const delivered = await handler({ url: input.url, projectId: input.projectId })
        return { delivered: Boolean(delivered) }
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

async function requestBrowserOpen(userData, input) {
  if (process.platform !== 'darwin') return false
  const url = normalizeExternalUrl(input?.url)
  if (new URL(url).protocol === 'mailto:') return false
  const projectId = input?.projectId == null ? null : Number(input.projectId)
  if (projectId !== null && (!Number.isSafeInteger(projectId) || projectId <= 0)) throw new Error('无效的项目 ID')
  const endpoint = endpointFor(userData)
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = net.connect(endpoint)
    const finish = (delivered, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(delivered)
    }
    const timer = setTimeout(() => finish(false), 750)
    socket.once('connect', () => socket.write(`${JSON.stringify({ url, ...(projectId === null ? {} : { projectId }) })}\n`))
    socket.on('data', chunk => {
      try {
        const response = JSON.parse(chunk.toString('utf8').split('\n')[0])
        if (response.error) finish(false, new Error(response.error))
        else finish(Boolean(response.delivered))
      } catch { finish(false) }
    })
    socket.once('error', () => finish(false))
    socket.once('close', () => finish(false))
  })
}

async function openExternalBrowser(input) {
  const url = normalizeExternalUrl(input)
  let command = process.platform === 'darwin' ? '/usr/bin/open' : (process.platform === 'win32' ? 'explorer' : 'xdg-open')
  let args = [url]
  let target = 'external'
  if (process.platform === 'darwin' && new URL(url).protocol !== 'mailto:') {
    const chrome = ['/Applications/Google Chrome.app', path.join(os.homedir(), 'Applications/Google Chrome.app')].some(directory => fs.existsSync(directory))
    if (chrome) { args = ['-a', 'Google Chrome', url]; target = 'chrome' }
  }
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
  return { opened: true, target, url }
}

module.exports = { endpointFor, listenForBrowserOpens, normalizeExternalUrl, openExternalBrowser, requestBrowserOpen }
