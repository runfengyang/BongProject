const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const STATUS_TTL = 2500
const HEARTBEAT_STALE = 3 * 60 * 1000
const REQUEST_TIMEOUT = 15000
const SERVER_START_TIMEOUT = 30000
const SERVER_RETRY_COOLDOWN = 30000
const UPLOAD_LIMIT = 200 * 1024 * 1024
const MAX_CACHED_MEDIA = 200 * 1024 * 1024
const FILE_ID = /^[A-Za-z0-9_-]+$/

function enrichedPath() {
  const home = os.homedir()
  const extra = [path.join(home, '.kimi-code', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, '.npm-global/bin')]
  const current = process.env.PATH || ''
  return [...new Set([...extra, ...current.split(':').filter(Boolean)])].join(':')
}

function resolveKimiBinary() {
  const home = os.homedir()
  const candidates = [
    process.env.KIMI_BIN,
    path.join(home, '.kimi-code', 'bin', 'kimi'),
    '/opt/homebrew/bin/kimi',
    '/usr/local/bin/kimi'
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch { /* 尝试下一个位置 */ }
  }
  try {
    const found = execFileSync('which', ['kimi'], { encoding: 'utf8', env: { ...process.env, PATH: enrichedPath() } }).trim()
    if (found) return found
  } catch { /* 走统一报错 */ }
  throw new Error('未找到 Kimi Code CLI，请先安装或更新 kimi（~/.kimi-code/bin/kimi）')
}

const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip'
}

const ERROR_MESSAGES = {
  40101: 'Kimi 本地服务 token 不匹配，请在 Kimi 设置中重启本地服务，或执行 kimi web rotate-token',
  40001: '请求参数不合法',
  40401: '找不到这条 Kimi 会话，可能已被删除',
  40407: '附件不存在或已过期',
  40409: '工作目录不存在',
  40410: '找不到这个工作目录',
  40901: '会话正在运行，请稍后再试',
  40912: '这个 skill 不能在当前会话激活',
  40110: 'Kimi 还没有配置模型，请登录或添加 Provider',
  40111: '模型缺少凭据，请先配置 Provider',
  40112: '模型凭据被拒绝，请重新登录 Kimi',
  40113: '无法解析模型，请在 Kimi 中重新选择'
}

class KimiApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'KimiApiError'
    this.code = options.code || 0
    this.status = options.status || 0
    this.details = options.details
  }
}

function apiMessage(code, fallback) {
  return ERROR_MESSAGES[code] || String(fallback || 'Kimi 请求失败')
}

function normalizeRoot(value) {
  return String(value || '').replace(/\/+$/, '') || '/'
}

function mediaTypeOf(name, fallback) {
  if (fallback) return fallback
  return MEDIA_TYPES[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream'
}

class KimiLiveService {
  constructor(options = {}) {
    this.home = options.home || process.env.HOME || ''
    this.fetchImpl = options.fetch || globalThis.fetch
    this.WebSocketImpl = options.WebSocket || globalThis.WebSocket
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {}
    this.instancesDir = path.join(this.home, '.kimi-code', 'server', 'instances')
    this.tokenPath = path.join(this.home, '.kimi-code', 'server.token')
    this.mediaDir = options.mediaDir || path.join(this.home, '.kimi-code', 'cache', 'bongproject-media')
    this.statusCache = null
    this.statusAt = 0
    this.tokenCache = { value: '', mtime: 0 }
    this.socket = null
    this.socketReady = null
    this.socketOrigin = ''
    this.socketPort = 0
    this.socketLastFrame = 0
    this.socketAttempts = 0
    this.socketTimer = null
    this.socketAliveTimer = null
    this.subscriptions = new Map()
    this.pending = new Map()
    this.requestSeq = 0
    this.cacheJobs = new Map()
    this.globalWanted = false
    this.spawnServer = options.spawnServer !== false
    this.serverChild = null
    this.serverInstance = null
    this.serverStarting = null
    this.serverToken = ''
    this.serverCooldownUntil = 0
  }

  pidAlive(pid) {
    const value = Number(pid)
    if (!Number.isInteger(value) || value <= 0) return false
    try {
      process.kill(value, 0)
      return true
    } catch (error) {
      return error.code === 'EPERM'
    }
  }

  readInstances() {
    let entries = []
    try { entries = fs.readdirSync(this.instancesDir, { withFileTypes: true }) } catch { return [] }
    const rows = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      try {
        const data = JSON.parse(fs.readFileSync(path.join(this.instancesDir, entry.name), 'utf8'))
        if (!data || !data.port || !data.host) continue
        rows.push(data)
      } catch { /* skip corrupt instance file */ }
    }
    return rows.sort((a, b) => {
      const cli = Number(b.product === 'kimi-code-cli') - Number(a.product === 'kimi-code-cli')
      return cli || Number(b.heartbeat_at || 0) - Number(a.heartbeat_at || 0)
    })
  }

  readToken() {
    if (this.serverToken) return this.serverToken
    try {
      const stat = fs.statSync(this.tokenPath)
      if (this.tokenCache.value && this.tokenCache.mtime === stat.mtimeMs) return this.tokenCache.value
      const value = fs.readFileSync(this.tokenPath, 'utf8').trim()
      this.tokenCache = { value, mtime: stat.mtimeMs }
      return value
    } catch {
      return ''
    }
  }

  removeInstanceForPid(pid) {
    let entries = []
    try { entries = fs.readdirSync(this.instancesDir) } catch { return }
    for (const name of entries) {
      if (!name.endsWith('.json')) continue
      const file = path.join(this.instancesDir, name)
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (Number(data.pid) === Number(pid)) fs.rmSync(file, { force: true })
      } catch { /* 忽略损坏或已删除的实例文件 */ }
    }
  }

  spawnLocalServer() {
    return new Promise((resolve, reject) => {
      let binary
      try { binary = resolveKimiBinary() } catch (error) { reject(error); return }
      const home = this.home || os.homedir()
      const child = spawn(binary, ['web', '--port', '0', '--no-open', '--log-level', 'error'], {
        cwd: home,
        env: { ...process.env, HOME: home, PATH: enrichedPath() },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      this.serverChild = child
      let settled = false
      let output = ''
      const timer = setTimeout(() => fail('Kimi 本地服务启动超时'), SERVER_START_TIMEOUT)
      const cleanup = () => {
        clearTimeout(timer)
        child.stdout.off('data', onStdout)
        child.stderr.off('data', onStderr)
      }
      const finish = instance => {
        if (settled) return
        settled = true
        cleanup()
        this.serverInstance = instance
        this.serverToken = instance.token
        resolve(instance)
      }
      const fail = message => {
        if (settled) return
        settled = true
        cleanup()
        if (this.serverChild === child) { this.serverChild = null; this.serverInstance = null; this.serverToken = '' }
        try { child.kill() } catch { /* 忽略已退出的进程 */ }
        reject(new Error(message))
      }
      const onStdout = chunk => {
        output = `${output}${chunk}`.slice(-8000)
        const match = output.match(/Kimi server:\s+(https?:\/\/[^\s#]+)[^\s]*#token=([A-Za-z0-9_-]+)/)
        if (!match) return
        let url
        try { url = new URL(match[1]) } catch { return }
        finish({ pid: child.pid, host: url.hostname, port: Number(url.port), token: match[2] })
      }
      const onStderr = chunk => { output = `${output}${chunk}`.slice(-8000) }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', onStdout)
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', onStderr)
      child.once('error', error => fail(`Kimi CLI 启动失败：${error.message}`))
      child.once('exit', (code, signal) => {
        if (this.serverChild === child) { this.serverChild = null; this.serverInstance = null; this.serverToken = '' }
        if (!settled) fail(`Kimi 本地服务已退出（${signal || code}）`)
      })
    })
  }

  async ensureLocalServer() {
    if (!this.spawnServer) return null
    if (this.serverChild && this.serverInstance) {
      if (this.pidAlive(this.serverChild.pid)) return this.serverInstance
      this.stopLocalServer()
    }
    if (this.serverStarting) return this.serverStarting
    if (Date.now() < this.serverCooldownUntil) return null
    this.serverStarting = this.spawnLocalServer()
      .catch(error => {
        this.serverCooldownUntil = Date.now() + SERVER_RETRY_COOLDOWN
        throw error
      })
      .finally(() => { this.serverStarting = null })
    return this.serverStarting
  }

  stopLocalServer() {
    const child = this.serverChild
    const instance = this.serverInstance
    this.serverChild = null
    this.serverInstance = null
    this.serverToken = ''
    if (!child) return
    try { child.kill() } catch { /* 已经退出 */ }
    const force = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* 已经退出 */ }
    }, 3000)
    if (force.unref) force.unref()
    if (instance?.pid) {
      const timer = setTimeout(() => this.removeInstanceForPid(instance.pid), 800)
      if (timer.unref) timer.unref()
    }
  }

  restartServer() {
    this.stopLocalServer()
    this.statusCache = null
    this.statusAt = 0
    this.serverCooldownUntil = 0
    if (this.socket) {
      try { this.socket.close() } catch { /* 断开后会自动重连到新的实例 */ }
      this.socket = null
      this.socketReady = null
      this.socketPort = 0
    }
    return this.discover(true)
  }

  async fetchJson(url, options = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeout || REQUEST_TIMEOUT)
    try {
      const response = await this.fetchImpl(url, { ...options, signal: controller.signal })
      const text = await response.text()
      let data = null
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      if (!response.ok) {
        const code = Number(data?.code) || response.status
        throw new KimiApiError(apiMessage(code, data?.msg || `HTTP ${response.status}`), { code, status: response.status, details: data })
      }
      if (data && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, 'code')) {
        if (Number(data.code) !== 0) throw new KimiApiError(apiMessage(data.code, data.msg), { code: Number(data.code), status: response.status, details: data.details })
        return data.data
      }
      return data
    } catch (error) {
      if (error?.name === 'AbortError') throw new KimiApiError('Kimi 本地服务响应超时', { code: 0 })
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async probeInstance(instance) {
    const host = instance.host || '127.0.0.1'
    const port = Number(instance.port)
    if (!port) return null
    if (instance.product !== 'bongproject-spawned' && !this.pidAlive(instance.pid)) return { error: 'Kimi 进程已退出' }
    const origin = `http://${host}:${port}`
    try {
      const health = await this.fetchJson(`${origin}/api/v1/healthz`, { timeout: 2500 })
      if (!health || health.ok !== true) return { error: '本地服务健康检查失败' }
    } catch {
      return { error: '本地服务无响应' }
    }
    const token = this.readToken()
    let meta = null
    let authError = ''
    if (token) {
      try {
        meta = await this.fetchJson(`${origin}/api/v1/meta`, { timeout: 3000, headers: { authorization: `Bearer ${token}` } })
      } catch (error) {
        authError = error.code === 40101 ? ERROR_MESSAGES[40101] : String(error.message || error)
      }
    } else {
      authError = '找不到 Kimi 本地服务访问 token'
    }
    return {
      connected: true,
      authenticated: Boolean(meta),
      product: instance.product || '',
      host,
      port,
      version: meta?.server_version || instance.host_version || '',
      pid: Number(instance.pid) || 0,
      serverId: meta?.server_id || instance.server_id || '',
      startedAt: meta?.started_at || '',
      capabilities: meta?.capabilities || {},
      experimentalFlags: meta?.experimental_flags || {},
      heartbeatAt: Number(instance.heartbeat_at) || 0,
      error: authError
    }
  }

  async discover(force = false) {
    if (!force && this.statusCache && Date.now() - this.statusAt < STATUS_TTL) return this.statusCache
    // 一旦选中某个 Kimi 实例就固定使用它：HTTP 与事件流必须落在同一个进程，
    // 否则会话状态和 agent 事件会对不上（压缩状态丢失、模型没被恢复）。
    const previous = this.statusCache?.connected && this.statusCache.authenticated ? this.statusCache : null
    if (previous) {
      const again = await this.probeInstance({
        server_id: previous.serverId || `kimi-${previous.port}`,
        pid: previous.pid,
        host: previous.host,
        port: previous.port,
        heartbeat_at: previous.heartbeatAt || Date.now(),
        host_version: previous.version || '',
        product: previous.product === 'bongproject-spawned' ? 'bongproject-spawned' : 'kimi-code-cli'
      })
      if (again?.connected && again.authenticated) {
        this.statusCache = again
        this.statusAt = Date.now()
        return again
      }
      this.statusCache = null
      this.statusAt = 0
    }
    const instances = this.readInstances().filter(instance => instance.product !== 'kimi-code-desktop')
    if (this.serverInstance?.port) {
      instances.unshift({
        server_id: this.serverInstance.serverId || `bongproject-${this.serverInstance.pid}`,
        pid: this.serverInstance.pid,
        host: this.serverInstance.host,
        port: this.serverInstance.port,
        heartbeat_at: Date.now(),
        host_version: '',
        product: 'bongproject-spawned'
      })
    }
    let failure = ''
    const probed = await Promise.all(instances.slice(0, 6).map(instance => this.probeInstance(instance)))
    for (const status of probed) {
      if (!status) continue
      if (status.connected) {
        this.statusCache = status
        this.statusAt = Date.now()
        return status
      }
      failure = status.error || failure
    }
    // 没有可用实例时由 BongProject 自己启动 kimi web，不再要求用户打开 Kimi Code Desktop。
    if (this.spawnServer) {
      try {
        const spawned = await this.ensureLocalServer()
        if (spawned) {
          const status = await this.probeInstance({
            server_id: spawned.serverId || `bongproject-${spawned.pid}`,
            pid: spawned.pid,
            host: spawned.host,
            port: spawned.port,
            heartbeat_at: Date.now(),
            product: 'bongproject-spawned'
          })
          if (status?.connected) {
            this.statusCache = status
            this.statusAt = Date.now()
            return status
          }
          if (status?.error) failure = status.error
        }
      } catch (error) {
        failure = error?.message || String(error)
      }
    }
    const status = { connected: false, authenticated: false, product: '', host: '', port: 0, version: '', pid: 0, error: failure || '未检测到 Kimi 本地服务' }
    this.statusCache = status
    this.statusAt = Date.now()
    return status
  }

  async status(force = false) {
    return this.discover(force)
  }

  async request(route, options = {}) {
    const status = await this.discover()
    if (!status.connected) throw new KimiApiError(status.error || 'Kimi 本地服务未运行', { code: 0 })
    if (!status.authenticated) throw new KimiApiError(status.error || ERROR_MESSAGES[40101], { code: 40101 })
    const token = this.readToken()
    const headers = { authorization: `Bearer ${token}` }
    let body
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    return this.fetchJson(`http://${status.host}:${status.port}/api/v1${route}`, {
      method: options.method || 'GET',
      headers,
      body,
      timeout: options.timeout || REQUEST_TIMEOUT
    })
  }

  listModels() {
    return this.request('/models').then(data => data?.items || [])
  }

  listProviders() {
    return this.request('/providers').then(data => data?.items || [])
  }

  authStatus() {
    return this.request('/auth')
  }

  startOauthLogin(region) {
    const body = {}
    if (region) body.region = String(region)
    return this.request('/oauth/login', { method: 'POST', body, timeout: 20000 })
  }

  pollOauthLogin() {
    return this.request('/oauth/login')
  }

  cancelOauthLogin() {
    return this.request('/oauth/login', { method: 'DELETE' })
  }

  logout() {
    return this.request('/oauth/logout', { method: 'POST', body: {} })
  }

  oauthUsage() {
    return this.request('/oauth/usage')
  }

  oauthUserinfo() {
    return this.request('/oauth/userinfo')
  }

  providerDetail(id) {
    return this.request(`/providers/${encodeURIComponent(id)}`)
  }

  async createProvider(input) {
    const result = await this.request('/providers', { method: 'POST', body: input, timeout: 30000 })
    await this.reconcileProviderOverrides(result, input).catch(() => {})
    return result
  }

  async updateProvider(id, input) {
    const result = await this.request(`/providers/${encodeURIComponent(id)}`, { method: 'PUT', body: input, timeout: 30000 })
    await this.reconcileProviderOverrides(result, { ...input, id: input?.id || id }).catch(() => {})
    return result
  }

  deleteProvider(id) {
    return this.request(`/providers/${encodeURIComponent(id)}`, { method: 'DELETE', timeout: 30000 })
  }

  kimiConfigPath() {
    const home = process.env.KIMI_CODE_HOME ? path.resolve(process.env.KIMI_CODE_HOME) : path.join(this.home, '.kimi-code')
    return path.join(home, 'config.toml')
  }

  clearModelOverrideFields(aliases, fields) {
    const targets = new Set((aliases || []).map(String).filter(Boolean))
    if (!targets.size) return false
    const file = this.kimiConfigPath()
    let text = ''
    try { text = fs.readFileSync(file, 'utf8') } catch { return false }
    const fieldSet = new Set(fields)
    const blocks = []
    let current = { header: '', lines: [] }
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) {
        blocks.push(current)
        current = { header: line.trim(), lines: [] }
      } else {
        current.lines.push(line)
      }
    }
    blocks.push(current)
    let changed = false
    const kept = []
    for (const block of blocks) {
      const match = /^\[models\.["'](.+?)["']\.overrides\]$/.exec(block.header)
      if (!match || !targets.has(match[1])) {
        kept.push(block)
        continue
      }
      let removed = false
      const lines = []
      for (const line of block.lines) {
        const keyMatch = /^\s*([A-Za-z0-9_]+)\s*=/.exec(line)
        if (keyMatch && fieldSet.has(keyMatch[1])) {
          removed = true
          continue
        }
        lines.push(line)
      }
      if (!removed) {
        kept.push(block)
        continue
      }
      changed = true
      const hasContent = lines.some(line => line.trim() && !line.trim().startsWith('#'))
      if (hasContent) kept.push({ header: block.header, lines })
    }
    if (!changed) return false
    const chunks = kept.map(block => block.header ? [block.header, ...block.lines].join('\n') : block.lines.join('\n'))
    const next = `${chunks.join('\n')}${chunks.length && !chunks[chunks.length - 1].endsWith('\n') ? '\n' : ''}`
    fs.writeFileSync(file, next, 'utf8')
    return true
  }

  async reconcileProviderOverrides(provider, input) {
    const models = Array.isArray(input?.models) ? input.models : []
    const providerId = String(provider?.id || input?.id || '')
    const aliases = Array.isArray(provider?.models) && provider.models.length
      ? provider.models.map(String)
      : models.map(model => `${providerId}/${String(model?.model || model || '')}`).filter(alias => !alias.endsWith('/'))
    if (!aliases.length) return
    const changed = this.clearModelOverrideFields(aliases, ['max_context_size', 'support_efforts', 'default_effort'])
    if (!changed) return
    const expected = new Map(models.map(model => [`${providerId}/${String(model?.model || '')}`, model]))
    const deadline = Date.now() + 2000
    await new Promise(resolve => setTimeout(resolve, 220))
    while (Date.now() < deadline) {
      let rows = []
      try { rows = await this.listModels() } catch { rows = [] }
      const ready = aliases.every(alias => {
        const want = expected.get(alias)
        if (!want) return true
        const row = rows.find(item => String(item.model) === alias || `${item.provider}/${item.model}` === alias)
        if (!row) return false
        if (Number(want.max_context_size) > 0 && Number(row.max_context_size) !== Number(want.max_context_size)) return false
        const wantEfforts = Array.isArray(want.support_efforts) ? want.support_efforts : []
        const gotEfforts = Array.isArray(row.support_efforts) ? row.support_efforts : []
        if (wantEfforts.length && wantEfforts.join(',') !== gotEfforts.join(',')) return false
        return true
      })
      if (ready) return
      await new Promise(resolve => setTimeout(resolve, 120))
    }
  }

  async listSessions() {
    const items = []
    for (let page = 1; page <= 10; page += 1) {
      const data = await this.request(`/sessions?page_size=100&include_archive=true&page=${page}`)
      const batch = data?.items || []
      items.push(...batch)
      if (!data?.has_more) break
    }
    return items
  }

  getSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}`)
  }

  sanitizeAgentConfig(input) {
    if (!input || typeof input !== 'object') return undefined
    const config = { ...input }
    if (config.thinking === '' || config.thinking === null) delete config.thinking
    return config
  }

  createSession(input = {}) {
    const body = {}
    if (input.workspaceId) body.workspace_id = input.workspaceId
    if (input.cwd) body.workspace_root = input.cwd
    if (input.title) body.title = input.title
    const agentConfig = this.sanitizeAgentConfig(input.agentConfig)
    if (agentConfig && Object.keys(agentConfig).length) body.agent_config = agentConfig
    return this.request('/sessions', { method: 'POST', body, timeout: 30000 })
  }

  updateSession(sessionId, input = {}) {
    const body = {}
    if (input.title !== undefined) body.title = input.title
    if (input.metadata !== undefined) body.metadata = input.metadata
    if (input.agentConfig !== undefined) {
      const agentConfig = this.sanitizeAgentConfig(input.agentConfig)
      if (agentConfig !== undefined) body.agent_config = agentConfig
    }
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/profile`, { method: 'POST', body })
  }

  forkSession(sessionId, input = {}) {
    const body = {}
    if (input.title) body.title = input.title
    if (Number.isInteger(input.turnIndex)) body.turn_index = input.turnIndex
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:fork`, { method: 'POST', body })
  }

  getTurns(sessionId, options = {}) {
    const agentId = options.agentId || 'main'
    const params = new URLSearchParams()
    if (options.pageSize) params.set('page_size', String(options.pageSize))
    if (Number.isInteger(options.beforeOrdinal)) params.set('before_ordinal', String(options.beforeOrdinal))
    const query = params.toString()
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/turns${query ? `?${query}` : ''}`)
  }

  submitPrompt(sessionId, input = {}) {
    const body = { content: input.content || [] }
    if (input.agentId) body.agent_id = input.agentId
    if (input.promptId) body.prompt_id = input.promptId
    if (input.model) body.model = input.model
    if (input.thinking) body.thinking = input.thinking
    if (Array.isArray(input.skills) && input.skills.length) body.skills = input.skills
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/prompts`, { method: 'POST', body, timeout: 45000 })
  }

  steerPrompt(sessionId, input = {}) {
    const body = { content: input.content || [] }
    if (input.agentId) body.agent_id = input.agentId
    if (input.model) body.model = input.model
    if (input.thinking) body.thinking = input.thinking
    if (Array.isArray(input.skills) && input.skills.length) body.skills = input.skills
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/steer`, { method: 'POST', body })
  }

  listPrompts(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/prompts`)
  }

  steerPrompts(sessionId, promptIds) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/prompts:steer`, { method: 'POST', body: { prompt_ids: promptIds } })
  }

  abortPrompt(sessionId, promptId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/prompts/${encodeURIComponent(promptId)}:abort`, { method: 'POST', body: {} })
  }

  cancelSession(sessionId, agentId) {
    const body = agentId ? { agent_id: agentId } : {}
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:cancel`, { method: 'POST', body })
  }

  continueSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:continue`, { method: 'POST', body: {} })
  }

  startSideChat(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:btw`, { method: 'POST', body: {} })
  }

  closeAgent(sessionId, agentId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}:close`, { method: 'POST', body: {} })
  }

  deleteSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:delete`, { method: 'POST', body: {} })
  }

  listSkills(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/skills`).then(data => data?.skills || [])
  }

  activateSkill(sessionId, input = {}) {
    const body = { args: String(input.args || '') }
    if (Array.isArray(input.attachments) && input.attachments.length) body.attachments = input.attachments
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/skills/${encodeURIComponent(input.name)}:activate`, { method: 'POST', body })
  }

  listWorkspaceSkills(workspaceId) {
    return this.request(`/workspaces/${encodeURIComponent(workspaceId)}/skills`).then(data => data?.skills || [])
  }

  async ensureWorkspace(root) {
    const target = normalizeRoot(root)
    const data = await this.request('/workspaces', { timeout: 30000 })
    const matches = (data?.items || []).filter(item => normalizeRoot(item.root) === target)
    const existing = matches.find(item => item.kind === 'managed') || matches[0]
    if (existing) return existing
    return this.request('/workspaces', {
      method: 'POST',
      body: { root: target, name: path.basename(target) || target, idempotency_key: `bongproject-${crypto.createHash('sha1').update(target).digest('hex')}` }
    })
  }

  listInteractions(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/interactions`).then(data => data?.items || [])
  }

  resolveInteraction(sessionId, interactionId, body) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`, { method: 'POST', body })
  }

  async taskCommand(type, input = {}) {
    const allowed = new Set(['task.watch', 'task.unwatch', 'task.stop', 'task.background'])
    if (!allowed.has(type)) throw new KimiApiError('不支持的任务操作')
    const sessionId = String(input.sessionId || '')
    const taskId = String(input.taskId || '')
    if (!sessionId || !taskId) throw new KimiApiError('缺少任务 id')
    if (!this.socket || this.socket.readyState !== 1) await this.ensureSocket()
    const requestId = this.nextRequestId()
    let pending = null
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new KimiApiError('任务操作超时'))
      }, 8000)
      pending = { sessionId, resolve, reject, timer, kind: 'task' }
      this.pending.set(requestId, pending)
    })
    const frame = { type, request_id: requestId, session_id: sessionId, agent_id: String(input.agentId || 'main'), task_id: taskId }
    if (type === 'task.watch' && Number.isFinite(Number(input.tailBytes))) frame.tail_bytes = Math.min(1048576, Math.max(1, Math.round(Number(input.tailBytes))))
    if (!this.send(frame)) {
      this.pending.delete(requestId)
      if (pending?.timer) clearTimeout(pending.timer)
      pending?.reject(new KimiApiError('Kimi 事件连接尚未就绪'))
    }
    return promise
  }

  suggestFiles(input = {}) {
    return this.request('/workspace/fs:suggest', {
      method: 'POST',
      body: {
        workspace: input.workspace,
        query: input.query || '',
        limit: Math.min(200, Math.max(1, Number(input.limit) || 30)),
        follow_gitignore: input.followGitignore !== false
      }
    })
  }

  async compactSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:compact`, { method: 'POST', body: {} })
  }

  getContextSummary(sessionId, agentId = 'main') {
    const params = new URLSearchParams({ agent_id: agentId || 'main' })
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/context/summary?${params}`)
  }

  getContextItems(sessionId, options = {}) {
    const params = new URLSearchParams()
    params.set('agent_id', options.agentId || 'main')
    if (options.role) params.set('role', String(options.role))
    if (options.offset) params.set('offset', String(options.offset))
    if (options.limit) params.set('limit', String(options.limit))
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/context/items?${params}`)
  }

  async undoSession(sessionId, input = {}) {
    const turnId = String(input.turnId || '')
    if (!turnId) throw new KimiApiError('缺少要撤回的回合')
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:undo`, {
      method: 'POST',
      body: { turn_id: turnId, agent_id: String(input.agentId || 'main') },
      timeout: 30000
    })
  }

  async archiveSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:archive`, { method: 'POST', body: {} })
  }

  async restoreSession(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}:restore`, { method: 'POST', body: {} })
  }

  async generateTitle(sessionId) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/title/generate`, { method: 'POST', body: { source: 'user_prompts' } })
  }

  async uploadFile(input = {}) {
    const status = await this.discover()
    if (!status.authenticated) throw new KimiApiError(status.error || ERROR_MESSAGES[40101], { code: status.connected ? 40101 : 0 })
    let data
    let name = String(input.name || '')
    if (input.filePath) {
      const stat = await fsp.stat(input.filePath)
      if (!stat.isFile()) throw new KimiApiError('只能上传文件')
      if (stat.size > UPLOAD_LIMIT) throw new KimiApiError('附件不能超过 200 MB')
      data = await fsp.readFile(input.filePath)
      name = name || path.basename(input.filePath)
    } else if (input.buffer) {
      data = Buffer.from(input.buffer)
      if (data.length > UPLOAD_LIMIT) throw new KimiApiError('附件不能超过 200 MB')
      name = name || 'attachment'
    } else {
      throw new KimiApiError('没有可上传的文件')
    }
    const mediaType = input.mediaType || mediaTypeOf(name)
    const form = new FormData()
    form.append('file', new Blob([data], { type: mediaType }), name)
    if (input.name) form.append('name', String(input.name))
    const response = await this.fetchImpl(`http://${status.host}:${status.port}/api/v1/files`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.readToken()}` },
      body: form
    })
    const text = await response.text()
    let payload = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = null }
    if (!response.ok) throw new KimiApiError(apiMessage(payload?.code || response.status, payload?.msg), { code: payload?.code || response.status, status: response.status, details: payload })
    if (payload && payload.code !== 0) throw new KimiApiError(apiMessage(payload.code, payload.msg), { code: payload.code, status: response.status, details: payload.details })
    return payload?.data
  }

  async cacheMedia(input = {}) {
    const fileId = String(input.fileId || '')
    if (!FILE_ID.test(fileId)) throw new KimiApiError('无效的附件 id')
    const status = await this.discover()
    if (!status.authenticated) throw new KimiApiError(status.error || ERROR_MESSAGES[40101], { code: status.connected ? 40101 : 0 })
    const key = `${input.sessionId || ''}:${fileId}`
    if (this.cacheJobs.has(key)) return this.cacheJobs.get(key)
    const job = (async () => {
      const route = input.sessionId
        ? `/sessions/${encodeURIComponent(input.sessionId)}/media/${encodeURIComponent(fileId)}`
        : `/files/${encodeURIComponent(fileId)}`
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 30000)
      try {
        const response = await this.fetchImpl(`http://${status.host}:${status.port}/api/v1${route}`, {
          headers: { authorization: `Bearer ${this.readToken()}` },
          signal: controller.signal
        })
        if (!response.ok) throw new KimiApiError('附件下载失败', { status: response.status })
        const buffer = Buffer.from(await response.arrayBuffer())
        if (buffer.length > MAX_CACHED_MEDIA) throw new KimiApiError('附件过大')
        await fsp.mkdir(this.mediaDir, { recursive: true })
        const ext = path.extname(String(input.name || '')).toLowerCase() || ''
        const target = path.join(this.mediaDir, `${crypto.createHash('sha1').update(key).digest('hex')}${ext}`)
        await fsp.writeFile(target, buffer)
        return { path: target, url: pathToFileURL(target).href }
      } catch (error) {
        if (error?.name === 'AbortError') throw new KimiApiError('附件下载超时')
        throw error
      } finally {
        clearTimeout(timer)
      }
    })()
    this.cacheJobs.set(key, job)
    try { return await job } finally { this.cacheJobs.delete(key) }
  }

  socketUrl(status) {
    return `ws://${status.host}:${status.port}/api/v1/ws`
  }

  send(frame) {
    if (!this.socket || this.socket.readyState !== 1) return false
    try {
      this.socket.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  nextRequestId() {
    this.requestSeq += 1
    return `bong_${Date.now()}_${this.requestSeq}`
  }

  async ensureSocket() {
    const pinned = await this.discover()
    if (this.socket?.readyState === 1) {
      if (!this.socketPort || this.socketPort === pinned.port) return
      try { this.socket.close() } catch { /* 重连到当前固定实例 */ }
      this.socket = null
      this.socketReady = null
    }
    if (this.socket?.readyState === 0 && this.socketReady) return this.socketReady
    if (this.socketReady) return this.socketReady
    this.socketReady = (async () => {
      const status = pinned.authenticated ? pinned : await this.discover()
      if (!status.authenticated) throw new KimiApiError(status.error || ERROR_MESSAGES[40101], { code: status.connected ? 40101 : 0 })
      const token = this.readToken()
      this.socketOrigin = status.host
      this.socketPort = status.port
      const socket = new this.WebSocketImpl(this.socketUrl(status), [`kimi-code.bearer.${token}`])
      this.socket = socket
      this.socketLastFrame = Date.now()
      socket.onopen = () => {
        if (this.socket !== socket) return
        this.socketAttempts = 0
        this.socketLastFrame = Date.now()
        for (const [sessionId, agentIds] of this.subscriptions) {
          this.onEvent(sessionId, { type: 'profile.reset', session_id: sessionId })
          this.sendSubscribe(sessionId, agentIds).catch(error => {
            this.onEvent(sessionId, { type: 'subscribe.error', session_id: sessionId, code: error.code || 0, message: error.message })
          })
        }
        this.startAliveCheck()
      }
      socket.onmessage = event => {
        if (this.socket !== socket) return
        this.socketLastFrame = Date.now()
        let frame
        try { frame = JSON.parse(String(event.data)) } catch { return }
        if (!frame || !frame.type) return
        if (frame.type === 'ping') { this.send({ type: 'pong' }); return }
        if (frame.type === 'response') {
          const pending = this.pending.get(frame.request_id)
          if (pending) {
            this.pending.delete(frame.request_id)
            if (pending.timer) clearTimeout(pending.timer)
            if (frame.code === 0) pending.resolve(frame)
            else {
              const error = new KimiApiError(apiMessage(frame.code, frame.msg), { code: frame.code, details: frame })
              pending.reject(error)
              if (pending.kind !== 'task') {
                this.onEvent(pending.sessionId, { type: 'subscribe.error', session_id: pending.sessionId, code: frame.code, message: error.message })
              }
            }
          }
          return
        }
        const sessionId = String(frame.session_id || frame.sessionId || '')
        if (sessionId) {
          if (this.subscriptions.has(sessionId)) this.onEvent(sessionId, frame)
        } else if (frame.type === 'session') {
          this.onEvent('', frame)
        }
      }
      socket.onclose = () => {
        if (this.socket !== socket) return
        this.socket = null
        this.socketReady = null
        this.stopAliveCheck()
        this.scheduleReconnect()
      }
      socket.onerror = () => { /* onclose handles reconnect */ }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new KimiApiError('Kimi 事件连接超时')), 5000)
        const done = () => { clearTimeout(timer); resolve() }
        if (socket.readyState === 1) done()
        else socket.addEventListener('open', done, { once: true })
        socket.addEventListener('error', () => { clearTimeout(timer); reject(new KimiApiError('无法连接 Kimi 事件流')) }, { once: true })
      })
    })()
    try { return await this.socketReady } catch (error) { this.socketReady = null; throw error }
  }

  scheduleReconnect() {
    if (this.socketTimer) return
    if (!this.globalWanted && !this.subscriptions.size) return
    const delay = Math.min(30000, 1000 * 2 ** this.socketAttempts) + Math.floor(Math.random() * 250)
    this.socketAttempts += 1
    this.socketTimer = setTimeout(() => {
      this.socketTimer = null
      if (!this.globalWanted && !this.subscriptions.size) return
      this.ensureSocket().catch(() => this.scheduleReconnect())
    }, delay)
  }

  startAliveCheck() {
    this.stopAliveCheck()
    this.socketAliveTimer = setInterval(() => {
      if (!this.socket) return
      if (Date.now() - this.socketLastFrame > 30000) {
        try { this.socket.close() } catch { /* reconnect follows */ }
      }
    }, 5000)
  }

  stopAliveCheck() {
    if (this.socketAliveTimer) { clearInterval(this.socketAliveTimer); this.socketAliveTimer = null }
  }

  sendSubscribe(sessionId, agentIds) {
    const requestId = this.nextRequestId()
    let timer = null
    const promise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new KimiApiError('订阅会话超时'))
      }, 8000)
      this.pending.set(requestId, { sessionId, resolve, reject, timer, kind: 'subscribe' })
    })
    if (!this.send({ type: 'subscribe', request_id: requestId, session_id: sessionId, agent_ids: agentIds })) {
      this.pending.delete(requestId)
      if (timer) clearTimeout(timer)
      return Promise.reject(new KimiApiError('Kimi 事件连接尚未就绪'))
    }
    return promise
  }

  async connect() {
    this.globalWanted = true
    await this.ensureSocket()
    return true
  }

  async subscribe(sessionId, agentIds = ['main']) {
    const normalized = [String(sessionId || '')].filter(Boolean)
    if (!normalized.length) throw new KimiApiError('缺少会话 id')
    const existing = this.subscriptions.get(sessionId) || []
    const ids = [...new Set([...existing, ...agentIds.map(String).filter(Boolean)])]
    this.subscriptions.set(sessionId, ids)
    if (!this.socket || this.socket.readyState !== 1) await this.ensureSocket()
    else await this.sendSubscribe(sessionId, ids)
  }

  unsubscribe(sessionId) {
    const id = String(sessionId || '')
    if (!id || !this.subscriptions.has(id)) return
    this.subscriptions.delete(id)
    if (this.socket && this.socket.readyState === 1) {
      this.send({ type: 'unsubscribe', request_id: this.nextRequestId(), session_id: id })
    }
    if (!this.subscriptions.size && !this.globalWanted) this.stopAliveCheck()
  }

  dispose() {
    this.globalWanted = false
    this.stopLocalServer()
    if (this.socketTimer) { clearTimeout(this.socketTimer); this.socketTimer = null }
    this.stopAliveCheck()
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.reject(new KimiApiError('Kimi 连接已关闭'))
    }
    this.pending.clear()
    this.subscriptions.clear()
    try { this.socket?.close() } catch { /* ignore */ }
    this.socket = null
    this.socketReady = null
  }
}

module.exports = { KimiLiveService, KimiApiError, apiMessage }
