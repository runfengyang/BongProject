const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { app } = require('electron')

const TEX_BIN = ['/Library/TeX/texbin', '/usr/local/bin', '/opt/homebrew/bin']
const START_TIMEOUT = 90_000

function resolveRuntime(options = {}) {
  const candidates = [
    options.resourcesPath ? path.join(options.resourcesPath, 'papilot') : '',
    options.appRoot ? path.join(options.appRoot, 'vendor', 'papilot') : ''
  ].filter(Boolean)
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'dist', 'index.html')) && fs.existsSync(path.join(dir, 'node_modules', 'tsx', 'dist', 'cli.mjs'))) return dir
  }
  return ''
}

function childEnv(dataDir, extra = {}) {
  const pathValue = [TEX_BIN.join(path.delimiter), process.env.PATH || ''].filter(Boolean).join(path.delimiter)
  return {
    ...process.env,
    ...extra,
    ELECTRON_RUN_AS_NODE: '1',
    PAPILOT_DATA: dataDir,
    PAPILOT_PORT: '0',
    PAPILOT_FAST_START: '1',
    PAPILOT_PUBLIC_ORIGIN: '',
    // 锁定使用随应用打包的 Papilot 版本：不检查/下载/激活自更新，避免后台自我重启打断同步。
    PAPILOT_INSTALL_METHOD: 'managed',
    PATH: pathValue
  }
}

function parseServerUrl(text) {
  const match = /Papilot is running at (http:\/\/127\.0\.0\.1:\d+)/.exec(String(text || ''))
  return match ? `${match[1]}/` : ''
}

function relativeToRoot(root, file) {
  const relative = path.relative(root, file)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return ''
  return relative.split(path.sep).join('/')
}

function gitRootOf(directory) {
  const result = spawnSync('git', ['-C', directory, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' })
  const top = result.status === 0 ? String(result.stdout || '').trim() : ''
  if (!top) return ''
  try { return fs.realpathSync(top) } catch { return path.resolve(top) }
}

function hasRootDocumentInDir(dir) {
  let names = []
  try { names = fs.readdirSync(dir) } catch { return false }
  for (const name of names) {
    if (!/\.tex$/i.test(name)) continue
    const full = path.join(dir, name)
    try { if (!fs.statSync(full).isFile()) continue } catch { continue }
    if (/\\documentclass/.test(readHead(full))) return true
  }
  return false
}

// 未显式指定 sourceRoot 时推断单个 .tex 所属的小项目根：
// 文件自身含 \documentclass 就用它所在目录；子文件向上最多 6 层找根文档 / latexmkrc / .git，找不到就停在文件所在目录，
// 绝不直接跳到外层大 Git 仓库根（否则 Overleaf 子目录里的 main_v6.tex 会把整个外层仓库当项目扫一遍）。
function texRootForFile(file) {
  const dir = path.dirname(file)
  if (/\\documentclass/.test(readHead(file))) return dir
  let current = dir
  for (let depth = 0; depth < 6; depth++) {
    if (hasRootDocumentInDir(current) || fs.existsSync(path.join(current, '.latexmkrc')) || fs.existsSync(path.join(current, 'latexmkrc'))) return current
    if (fs.existsSync(path.join(current, '.git'))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dir
}

// 根目录优先级：显式指定的 sourceRoot（侧栏文件夹标签 / 来源根 / Overleaf 文件夹）优先；
// 否则按文件所属 LaTeX 目录（texRootForFile）→ Git 仓库根 → 文件所在目录推断，避免 Overleaf 子文件夹的 .tex 被错开到外层 Git 根目录。
function resolveProjectRoot({ file, sourceRoot } = {}) {
  const base = sourceRoot ? path.resolve(String(sourceRoot)) : process.cwd()
  let target = file ? path.resolve(path.isAbsolute(String(file)) ? String(file) : path.join(base, String(file))) : ''
  if (target) { try { target = fs.realpathSync(target) } catch { try { target = path.join(fs.realpathSync(path.dirname(target)), path.basename(target)) } catch { /* 保留原路径 */ } } }
  const candidates = []
  if (sourceRoot) candidates.push(path.resolve(String(sourceRoot)))
  if (target) {
    const isDir = fs.existsSync(target) && fs.statSync(target).isDirectory()
    const dir = isDir ? target : path.dirname(target)
    if (!sourceRoot && !isDir && /\.tex$/i.test(target)) candidates.push(texRootForFile(target))
    const gitRoot = gitRootOf(dir)
    if (gitRoot) candidates.push(gitRoot)
    candidates.push(dir)
  }
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      const realDir = (() => { try { return fs.realpathSync(dir) } catch { return dir } })()
      return { root: realDir, file: target, relative: target ? relativeToRoot(realDir, target) : '' }
    }
  }
  throw new Error('无法定位 LaTeX 项目目录')
}

// 没有 Git 仓库、又太大的目录：Papilot 打开它时会在目录里 git init 再 git add --all 做全量快照，
// 几十 GB 的资料项目会卡住很久（中途中断还会留下 .git/index.lock 让下次报 File exists）。
// 这类目录不给 Papilot 建项目，只以「本地模式」在 TeXCraft 里打开：可查看、可编辑，不能编译。
const LOCAL_MAX_FILES = 4000
const LOCAL_MAX_BYTES = 512 * 1024 * 1024

function hasGitDir(dir) {
  let current = path.resolve(String(dir || ''))
  for (let depth = 0; depth < 16; depth++) {
    if (!current) return false
    if (fs.existsSync(path.join(current, '.git'))) return true
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return false
}

function tooLargeForGitSnapshot(root) {
  if (!root || !fs.existsSync(root)) return false
  try { if (!fs.statSync(root).isDirectory()) return false } catch { return false }
  if (hasGitDir(root)) return false
  let files = 0
  let bytes = 0
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name !== '.git') stack.push(path.join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      if (++files > LOCAL_MAX_FILES) return true
      try { bytes += fs.statSync(path.join(dir, entry.name)).size } catch { /* ignore */ }
      if (bytes > LOCAL_MAX_BYTES) return true
    }
  }
  return false
}

function readHead(file) {
  try {
    const handle = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(300_000)
      const read = fs.readSync(handle, buffer, 0, buffer.length, 0)
      return buffer.subarray(0, read).toString('utf8')
    } finally { fs.closeSync(handle) }
  } catch { return '' }
}

function cleanError(error) {
  return String(error?.message || error || '未知错误')
}

function processCommand(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  return result.status === 0 ? String(result.stdout || '').trim() : ''
}

function killProcess(pid, signal) {
  try { process.kill(pid, signal) } catch { /* 已经退出 */ }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function childPidsOf(pid) {
  try {
    const out = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
    return String(out.stdout || '').split(/\s+/).map(Number).filter(n => Number.isSafeInteger(n) && n > 0)
  } catch { return [] }
}

// 只按传入的具体 pid 树清理本实例自己拉起的子进程；绝不重读 server.json（可能已被别的实例更新）。
function killOwnTree(pids) {
  const all = new Set()
  const collect = pid => {
    if (all.has(pid)) return
    all.add(pid)
    for (const child of childPidsOf(pid)) collect(child)
  }
  for (const pid of pids) if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) collect(pid)
  for (const pid of [...all].reverse()) killProcess(pid, 'SIGTERM')
  for (let attempt = 0; attempt < 15 && [...all].some(processCommand); attempt++) sleepSync(100)
  for (const pid of [...all].reverse()) if (processCommand(pid)) killProcess(pid, 'SIGKILL')
}

// 上一次实例异常退出（崩溃或 SIGTERM）时，Papilot 子进程可能还占着数据目录锁。
function killStaleServer(dataDir) {
  let pid = 0
  try { pid = Number(JSON.parse(fs.readFileSync(path.join(dataDir, 'server.json'), 'utf8')).pid) } catch { pid = 0 }
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return
  const command = processCommand(pid)
  if (!/tsx|papilot|server\/main\.ts/i.test(command)) return
  killProcess(pid, 'SIGTERM')
  for (let attempt = 0; attempt < 20 && processCommand(pid); attempt++) sleepSync(100)
  if (processCommand(pid)) killProcess(pid, 'SIGKILL')
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class PapilotService {
  constructor(options = {}) {
    this.resourcesPath = options.resourcesPath || process.resourcesPath || ''
    this.appRoot = options.appRoot || path.join(__dirname, '..', '..')
    this.runtimeRoot = resolveRuntime({ resourcesPath: this.resourcesPath, appRoot: this.appRoot })
    this.dataDir = options.dataDir || path.join(app.getPath('userData'), 'papilot')
    this.mappingFile = path.join(this.dataDir, 'bong-projects.json')
    this.logFile = path.join(this.dataDir, 'server.log')
    this.child = null
    this.starting = null
    this.baseUrl = ''
    this.csrf = ''
    // adopted=true 表示复用同一个 userData 下已在运行的 Papilot：本实例退出时不杀它。
    this.adopted = false
  }

  runtimeError() {
    if (this.runtimeRoot) return ''
    return 'Papilot 运行时未安装：请在项目目录运行 npm run fetch:papilot'
  }

  appendLog(text) {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      if (fs.existsSync(this.logFile) && fs.statSync(this.logFile).size > 2_000_000) fs.renameSync(this.logFile, `${this.logFile}.1`)
      fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${text}\n`)
    } catch { /* 日志不可写不影响启动 */ }
  }

  // 若同 userData 下已有健康的 Papilot 在跑，直接接管复用（返回其 baseUrl），不另起进程也不杀它。
  // 否则多个 BongProject 实例（dev / 安装版）会互相 killStaleServer 杀掉对方的 Papilot，
  // 造成 server.log 里每隔几分钟一次 exit 0 重启、Overleaf 全量 reconcile 重写本地文件。
  async adoptRunningServer() {
    let info = null
    try { info = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'server.json'), 'utf8')) } catch { return '' }
    const port = Number(info?.port)
    if (!Number.isSafeInteger(port) || port <= 0) return ''
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(3000) })
      if (!response.ok) return ''
      const state = await response.json()
      if (!state || typeof state !== 'object') return ''
      this.csrf = String(state.csrf || '')
      this.adopted = true
      this.appendLog(`adopt running Papilot at http://127.0.0.1:${port}/ (pid ${info.pid || '?'})`)
      return `http://127.0.0.1:${port}/`
    } catch { return '' }
  }

  ensureServer() {
    if (this.baseUrl) return Promise.resolve(this.baseUrl)
    if (this.starting) return this.starting
    const runtimeError = this.runtimeError()
    if (runtimeError) return Promise.reject(new Error(runtimeError))
    this.starting = this.adoptRunningServer()
      .then(adoptedUrl => adoptedUrl || this.spawnWithLock())
      .then(async url => {
        this.baseUrl = url
        await this.readState()
        return url
      })
      .catch(error => {
        this.starting = null
        this.baseUrl = ''
        this.csrf = ''
        if (this.child) { killOwnTree([this.child.pid]); this.child = null }
        this.adopted = false
        throw error
      })
    return this.starting
  }

  // 跨进程启动互斥（目录 mkdir 原子）：拿到锁后再看一眼是否已有实例把 Papilot 起好了。
  async spawnWithLock() {
    fs.mkdirSync(this.dataDir, { recursive: true })
    const lockDir = path.join(this.dataDir, 'server-start.lock')
    const deadline = Date.now() + 45_000
    for (;;) {
      try {
        fs.mkdirSync(lockDir)
        try {
          const adopted = await this.adoptRunningServer()
          if (adopted) return adopted
          return await this.spawnServer()
        } finally {
          try { fs.rmSync(lockDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        try {
          const st = fs.statSync(lockDir)
          if (Date.now() - st.mtimeMs > 60_000) { fs.rmSync(lockDir, { recursive: true, force: true }); continue }
        } catch { continue }
        if (Date.now() > deadline) {
          const adopted = await this.adoptRunningServer()
          if (adopted) return adopted
          throw new Error('等待另一个 BongProject 实例启动 Papilot 超时')
        }
        await sleep(300)
      }
    }
  }

  spawnServer() {
    return new Promise((resolve, reject) => {
      fs.mkdirSync(this.dataDir, { recursive: true })
      killStaleServer(this.dataDir)
      this.adopted = false
      this.appendLog(`start tsx src/server/main.ts in ${this.runtimeRoot}`)
      const child = this.child = spawn(
        process.execPath,
        [path.join(this.runtimeRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/server/main.ts'],
        { cwd: this.runtimeRoot, env: childEnv(this.dataDir), stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let settled = false
      let output = ''
      const finish = (error, url) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(url)
      }
      const timer = setTimeout(() => { finish(new Error(`Papilot 启动超时。\n${output.slice(-1200)}`)) }, START_TIMEOUT)
      const onData = chunk => {
        const text = String(chunk)
        output = (output + text).slice(-6000)
        this.appendLog(text.trimEnd())
        const url = parseServerUrl(output)
        if (url) finish(null, url)
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      child.once('error', error => finish(new Error(`Papilot 启动失败：${error.message}`)))
      child.once('exit', (code, signal) => {
        this.appendLog(`server exit code=${code} signal=${signal}`)
        if (this.child === child) { this.child = null; this.starting = null; this.baseUrl = ''; this.csrf = ''; this.adopted = false }
        finish(new Error(`Papilot 服务已退出（${signal || code}）。\n${output.slice(-1200)}`))
      })
    })
  }

  async readState() {
    if (!this.baseUrl) await this.ensureServer()
    const response = await fetch(`${this.baseUrl}api/state`)
    if (!response.ok) throw new Error(`Papilot 状态读取失败（HTTP ${response.status}）`)
    const state = await response.json()
    if (state.csrf) this.csrf = state.csrf
    return state
  }

  async request(route, { method = 'GET', body, raw = false, text = false, timeout = 60_000 } = {}) {
    if (!this.baseUrl) await this.ensureServer()
    const target = `${this.baseUrl}api/${String(route).replace(/^\/+/, '')}`
    const send = () => fetch(target, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-papilot-token': this.csrf },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout)
    })
    let response
    try {
      response = await send()
    } catch (error) {
      // 接管的服务或自己的子进程可能刚刚退出：清掉旧地址重新接管/启动一次再试。
      if (error?.name === 'TimeoutError') throw error
      this.baseUrl = ''
      this.csrf = ''
      this.starting = null
      this.adopted = false
      await this.ensureServer()
      response = await send()
    }
    if (raw) {
      if (!response.ok) throw new Error(`Papilot 请求失败（HTTP ${response.status}）`)
      return new Uint8Array(await response.arrayBuffer())
    }
    if (text) {
      if (!response.ok) throw new Error(`Papilot 请求失败（HTTP ${response.status}）`)
      return response.text()
    }
    const value = await response.json().catch(() => null)
    if (!response.ok) {
      const error = new Error(value?.error || `Papilot 请求失败（HTTP ${response.status}）`)
      error.status = response.status
      if (value?.signIn) error.signIn = value.signIn
      throw error
    }
    return value
  }

  readMapping() {
    try { return JSON.parse(fs.readFileSync(this.mappingFile, 'utf8')) || {} } catch { return {} }
  }

  writeMapping(mapping) {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      fs.writeFileSync(this.mappingFile, JSON.stringify(mapping, null, 2) + '\n')
    } catch { /* 映射只用于快速重连，写失败时仍可通过 state 查找 */ }
  }

  async ensureProject(projectId, { file, sourceRoot } = {}) {
    const resolved = resolveProjectRoot({ file, sourceRoot })
    const state = await this.readState()
    const projects = state.projects || []
    const real = value => { try { return fs.realpathSync(value) } catch { return path.resolve(value) } }
    const existing = projects.find(project => path.resolve(project.path) === resolved.root)
      || projects.find(project => real(project.path) === real(resolved.root))
    let project = existing
    const requestedRoot = resolved.relative && path.extname(resolved.relative).toLowerCase() === '.tex'
      && resolved.file && fs.existsSync(resolved.file) && /\\documentclass/.test(readHead(resolved.file))
    if (!project) {
      if (tooLargeForGitSnapshot(resolved.root)) {
        this.appendLog(`local-only (large folder, no git): ${resolved.root}`)
        return { ...resolved, papilotId: '', document: null, localOnly: true }
      }
      const body = { path: resolved.root }
      if (requestedRoot) body.main = resolved.relative
      const opened = await this.request('projects/open', { method: 'POST', body })
      project = opened?.project
      if (!project && opened?.candidates?.length) {
        const preferred = opened.candidates.find(item => /^(main|paper|manuscript)\.tex$/i.test(path.posix.basename(item)))
        const main = opened.candidates.includes(resolved.relative) ? resolved.relative : (preferred || opened.candidates[0])
        const retried = await this.request('projects/open', { method: 'POST', body: { path: resolved.root, main } })
        project = retried?.project
      }
      if (!project) throw new Error('Papilot 未能打开这个 LaTeX 项目')
    }
    // 只有请求的文件本身是根文档（含 \documentclass）时才切换 Papilot 的编译根文档
    if (requestedRoot) {
      try { await this.request(`projects/${project.id}/document`, { method: 'POST', body: { main: resolved.relative } }) } catch { /* 保持原主文档，仅打开文件 */ }
    }
    const mapping = this.readMapping()
    mapping[`bong:${projectId}`] = { papilotId: project.id, root: resolved.root, updatedAt: Date.now() }
    this.writeMapping(mapping)
    return { ...resolved, papilotId: project.id, document: project.document || null }
  }

  async listFiles(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/files`)
  }

  async openProject({ projectId, file, sourceRoot } = {}) {
    const id = Number(projectId)
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效的项目')
    const project = await this.ensureProject(id, { file, sourceRoot })
    if (project.localOnly) return { ...project, document: '', files: [], folders: [] }
    let files = null
    try { files = await this.listFiles(project.papilotId) } catch { /* 文件列表失败不阻塞打开 */ }
    return { ...project, document: files?.document || project.document || '', files: files?.files || [], folders: files?.folders || [] }
  }

  async compile(papilotId, timeout = 240_000) {
    const id = encodeURIComponent(papilotId)
    await this.request(`projects/${id}/manuscript`, { method: 'POST', body: {}, timeout: 90_000 })
    const deadline = Date.now() + timeout
    let state = null
    while (Date.now() < deadline) {
      state = await this.request(`projects/${id}/manuscript`, { timeout: 60_000 })
      const status = state?.build?.status
      if (status && status !== 'building') break
      await sleep(400)
    }
    const build = state?.build || null
    if (build && build.status === 'building') throw new Error('LaTeX 编译超时')
    let problems = []
    if (build && (build.status === 'failed' || build.problems)) {
      try {
        const report = await this.request(`projects/${id}/manuscript/problems`, { timeout: 30_000 })
        problems = Array.isArray(report?.problems) ? report.problems : []
      } catch { problems = [] }
    }
    return { build, problems }
  }

  async manuscriptLog(papilotId) {
    const id = encodeURIComponent(papilotId)
    return this.request(`projects/${id}/manuscript/log`, { text: true, timeout: 30_000 })
  }

  async pdf(papilotId, key) {
    const id = encodeURIComponent(papilotId)
    const query = key ? `?key=${encodeURIComponent(key)}` : ''
    return this.request(`projects/${id}/manuscript.pdf${query}`, { raw: true, timeout: 120_000 })
  }

  async readSource(papilotId, file) {
    const id = encodeURIComponent(papilotId)
    return this.request(`projects/${id}/manuscript/source?file=${encodeURIComponent(String(file || ''))}`)
  }

  async saveSource(papilotId, input = {}) {
    const id = encodeURIComponent(papilotId)
    return this.request(`projects/${id}/manuscript/source`, { method: 'POST', body: input, timeout: 60_000 })
  }

  overleafState() {
    return this.request('overleaf')
  }

  overleafProjects(origin) {
    return this.request(`overleaf/projects?origin=${encodeURIComponent(origin || '')}`)
  }

  overleafBrowsers(origin) {
    return this.request('overleaf/browsers', { method: 'POST', body: { origin } })
  }

  overleafSignIn(input = {}) {
    return this.request('overleaf/sign-in', { method: 'POST', body: input, timeout: 120_000 })
  }

  overleafCompare(papilotId, url) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/compare`, { method: 'POST', body: { url }, timeout: 120_000 })
  }

  overleafLink(papilotId, input = {}) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/link`, { method: 'POST', body: input, timeout: 120_000 })
  }

  overleafUnlink(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/unlink`, { method: 'POST', body: {} })
  }

  overleafRetry(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/retry`, { method: 'POST', body: {} })
  }

  overleafSignOut(origin = 'https://www.overleaf.com') {
    return this.request('overleaf/sign-out', { method: 'POST', body: { origin }, timeout: 60_000 })
  }

  // Downloads an Overleaf project into a new paper folder, builds it once (so the import is ready),
  // registers it as a Papilot project and attaches the Overleaf sync link. `destination`（可选）让
  // Papilot 直接把项目下载到这个新文件夹（BongProject 用它把 Overleaf 文件夹建在项目来源根目录下）。
  async overleafImport(url, destination = '', timeout = 300_000) {
    const value = String(url || '').trim()
    if (!value) throw new Error('请输入 Overleaf 项目链接')
    const target = String(destination || '').trim()
    const created = await this.request('imports', { method: 'POST', body: { url: value, sync: true, ...(target ? { destination: target } : {}) }, timeout: 150_000 })
    const id = String(created?.id || '')
    if (!id) throw new Error('Papilot 没有返回导入记录')
    const main = String(created?.main || '')
    if (!main) throw new Error('这个 Overleaf 项目里没有找到 .tex 源文件')
    const engine = ['pdflatex', 'xelatex', 'lualatex'].includes(created?.engine) ? created.engine : 'pdflatex'
    await this.request(`imports/${id}/build`, { method: 'POST', body: { main, engine }, timeout: 90_000 })
    const deadline = Date.now() + timeout
    let state = created
    while (Date.now() < deadline) {
      state = await this.request(`imports/${id}`, { timeout: 30_000 })
      if (!['building', 'repairing'].includes(state?.phase)) break
      await sleep(500)
    }
    if (state?.phase !== 'ready') throw new Error(state?.error || 'Overleaf 项目导入失败')
    const project = await this.request(`imports/${id}/finish`, { method: 'POST', body: {}, timeout: 120_000 })
    const root = String(project?.path || state.path || '')
    if (!root) throw new Error('Papilot 没有返回导入的项目目录')
    return {
      papilotId: String(project?.id || ''),
      root,
      name: String(project?.name || state.name || path.basename(root)),
      document: main
    }
  }

  overleafReviewPush(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/review/push`, { method: 'POST', body: {}, timeout: 120_000 })
  }

  overleafReviewPull(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/review/pull`, { method: 'POST', body: {}, timeout: 120_000 })
  }

  overleafReviewSync(papilotId) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/review/sync`, { method: 'POST', body: {}, timeout: 150_000 })
  }

  overleafTrackedChanges(papilotId, fresh = false) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/tracked-changes${fresh ? '?fresh=1' : ''}`, { timeout: 30_000 })
  }

  overleafChangeAction(papilotId, input = {}) {
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/tracked-changes/action`, { method: 'POST', body: input, timeout: 90_000 })
  }

  overleafConflict(papilotId, conflict, action) {
    const suffix = action === 'use-mine' ? 'use-mine' : 'dismiss'
    return this.request(`projects/${encodeURIComponent(papilotId)}/overleaf/conflicts/${encodeURIComponent(conflict)}/${suffix}`, { method: 'POST', body: {} })
  }

  dispose() {
    const child = this.child
    const adopted = this.adopted
    const ownPids = child ? [child.pid, ...childPidsOf(child.pid)] : []
    this.child = null
    this.starting = null
    this.baseUrl = ''
    this.csrf = ''
    this.adopted = false
    // 接管的服务留给其他窗口继续用；只清理本实例自己 spawn 的进程树。
    if (!adopted && ownPids.length) killOwnTree(ownPids)
  }
}

module.exports = { PapilotService, resolveRuntime, resolveProjectRoot, parseServerUrl, relativeToRoot, childEnv, killStaleServer, cleanError, TEX_BIN }
