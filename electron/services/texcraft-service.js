const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { app, shell, session, BrowserWindow, WebContentsView } = require('electron')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const reviewStore = require('./latex-review-store')
const { resolveProjectRoot } = require('./papilot-service')
const { LatexAiProgress } = require('./latex-ai-progress')

const PRELOAD = path.join(__dirname, '..', 'texcraft-preload.js')
const BOOTSTRAP = path.join(__dirname, '..', 'texcraft-bootstrap.js')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2'
}
const IGNORED_DIRS = new Set(['.git', '.texcraft', '.retex', 'node_modules', '.vscode', '.idea', 'build', 'out'])
const IGNORED_EXT = new Set(['.aux', '.log', '.out', '.toc', '.lof', '.lot', '.fls', '.fdb_latexmk', '.synctex.gz', '.bbl', '.blg', '.nav', '.snm', '.xdv', '.dvi'])
// TeXCraft 的项目快照会把文件 base64 后经 IPC 送进渲染层并存入 IndexedDB；BongProject 的项目
// 目录常常是几十 GB 的数据仓库（parquet/.venv/data 等）。只带 LaTeX 工程用到的文件并限制总量：
// 文本优先（编辑用），其次是图片/PDF；单文件 4 MB、总计 16 MB、最多 400 个。
// ponytail: 白名单扩展名；若将来要编辑别的文本类型，加到 PROJECT_TEXT_EXT 即可。
const PROJECT_TEXT_EXT = new Set(['.tex', '.ltx', '.typ', '.sty', '.cls', '.bib', '.bst', '.bbx', '.cbx', '.def', '.cfg', '.clo', '.fd', '.txt', '.md'])
const PROJECT_ASSET_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.svg', '.eps', '.gif', '.webp', '.bmp'])
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'venv', 'env', 'dist', 'out', 'build'])
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_PROJECT_BYTES = 16 * 1024 * 1024
const MAX_PROJECT_FILES = 400
// LaTeX AI 修改的思考强度：默认低（更快，改一段 LaTeX 足够）；'' 表示跟随模型默认。
const LATEX_AI_THINKING_LEVELS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'max']
const LATEX_AI_DEFAULT_THINKING = 'low'
const LATEX_AI_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/
// 内嵌 AI 修改直接拿模型输出的文本流式替换选区：会话只允许只读检索，禁止写文件/跑 shell，
// 避免模型在磁盘上到处探索改文件，再把磁盘 diff 回编辑器（既慢又会和编辑器快照互相覆盖）。
const LATEX_AI_READONLY_PERMISSIONS = [
  { action: '*', resource: '*', effect: 'deny' },
  { action: 'read', resource: '*', effect: 'allow' },
  { action: 'glob', resource: '*', effect: 'allow' },
  { action: 'grep', resource: '*', effect: 'allow' }
]
const LATEX_AI_STALL_MS = 150_000
// Overleaf 的 Cookie 名（overleaf.com、社区版与改名前的域名）与本应用的登录窗口分区。
const OVERLEAF_ORIGIN = 'https://www.overleaf.com'
const OVERLEAF_COOKIE_NAMES = /^(overleaf_session2|overleaf\.sid|sharelatex\.sid)$/
const OVERLEAF_LOGIN_PARTITION = 'persist:overleaf-login'

// Overleaf 项目名 → 本机文件夹名（去掉路径分隔符等非法字符，过长截断）。
function safeOverleafFolderName(name) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
  return cleaned.slice(0, 60).trim() || 'Overleaf'
}

function resolveWebRoot(options = {}) {
  const candidates = [
    options.resourcesPath ? path.join(options.resourcesPath, 'texcraft-web') : '',
    options.appRoot ? path.join(options.appRoot, 'vendor', 'texcraft-web') : ''
  ].filter(Boolean)
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir
  }
  return ''
}

function normalizeBounds(input = {}) {
  const number = value => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0
  return {
    x: Math.max(0, number(input.x)),
    y: Math.max(0, number(input.y)),
    width: Math.max(0, number(input.width)),
    height: Math.max(0, number(input.height))
  }
}

function ignoredFile(name) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.synctex.gz')) return true
  return IGNORED_EXT.has(path.extname(lower))
}

// ponytail: 广度优先 + 扫描预算（先浅层后深层、先文件后子目录，边遍历边限量）。即使误打开大目录也只扫几千个条目就返回，
// 根目录的 main.tex / .bib 永远优先进入快照；未进快照的磁盘文件不会被删除（prune 只删 diskBaseline / knownFiles 里的项）。
function validProjectRel(rel) {
  const text = String(rel || '')
  return Boolean(text) && text.length <= 1024 && !text.includes(':') && !text.includes('\\') && !text.includes('\0')
    && !text.startsWith('/') && text.split('/').every(part => part && part !== '.' && part !== '..')
}

function walkProject(root, { maxFiles = MAX_PROJECT_FILES, maxScan = 8000 } = {}) {
  const candidates = []
  const queue = [{ dir: root, relative: '' }]
  let scanned = 0
  while (queue.length && candidates.length < maxFiles * 2 && scanned < maxScan) {
    const { dir, relative } = queue.shift()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    const dirs = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && !SKIP_DIRS.has(entry.name)) dirs.push(entry.name)
        continue
      }
      if (!entry.isFile() || ignoredFile(entry.name)) continue
      const ext = path.extname(entry.name).toLowerCase()
      const text = PROJECT_TEXT_EXT.has(ext)
      if (!text && !PROJECT_ASSET_EXT.has(ext)) continue
      if (++scanned > maxScan) break
      const abs = path.join(dir, entry.name)
      const rel = relative ? `${relative}/${entry.name}` : entry.name
      if (!validProjectRel(rel)) continue
      try {
        const stat = fs.statSync(abs)
        if (stat.size > MAX_FILE_BYTES) continue
        candidates.push({ path: rel, abs, size: stat.size, rank: text ? 0 : 1 })
      } catch { /* 忽略不可读文件 */ }
    }
    dirs.sort().forEach(name => queue.push({ dir: path.join(dir, name), relative: relative ? `${relative}/${name}` : name }))
  }
  candidates.sort((a, b) => a.rank - b.rank || a.path.split('/').length - b.path.split('/').length || a.size - b.size || a.path.localeCompare(b.path))
  const files = []
  let total = 0
  for (const item of candidates) {
    if (files.length >= maxFiles) break
    if (total + item.size > MAX_PROJECT_BYTES) continue
    try {
      files.push({ path: item.path, data: fs.readFileSync(item.abs) })
      total += item.size
    } catch { /* 忽略不可读文件 */ }
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return files
}

function detectMain(root, files, preferred) {
  if (preferred && files.some(file => file.path === preferred)) return preferred
  const candidates = []
  for (const file of files) {
    if (!/\.(tex|typ)$/i.test(file.path)) continue
    let head = ''
    try { head = file.data.subarray(0, 200_000).toString('utf8') } catch { head = '' }
    if (file.path.endsWith('.typ')) { candidates.push({ path: file.path, weight: 1 }); continue }
    if (/\\documentclass/.test(head) && /\\begin\s*\{document\}/.test(head)) {
      const base = path.posix.basename(file.path).toLowerCase()
      const weight = ['main.tex', 'paper.tex', 'manuscript.tex', 'thesis.tex'].includes(base) ? 0 : 1
      candidates.push({ path: file.path, weight })
    }
  }
  candidates.sort((a, b) => a.weight - b.weight || a.path.split('/').length - b.path.split('/').length)
  if (candidates.length) return candidates[0].path
  const anyTex = files.find(file => /\.tex$/i.test(file.path))
  return anyTex?.path || ''
}

function encodeBase64(buffer) {
  return Buffer.from(buffer).toString('base64')
}

function decodeBase64(value) {
  return Buffer.from(String(value || ''), 'base64')
}

function safeInside(root, relative) {
  const cleaned = String(relative || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned || cleaned.split('/').some(part => part === '..' || part === '')) return ''
  const target = path.resolve(root, cleaned)
  if (target !== root && !target.startsWith(root + path.sep)) return ''
  return target
}

function realPathOfPath(target) {
  const abs = path.resolve(String(target || ''))
  const tail = []
  let cur = abs
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail) } catch { /* climb to nearest existing ancestor */ }
    const parent = path.dirname(cur)
    if (parent === cur) return abs
    tail.unshift(path.basename(cur))
    cur = parent
  }
}

function resolveRealTarget(target) {
  const abs = path.resolve(String(target || ''))
  try { return fs.realpathSync(abs) } catch { /* 新文件还不存在：解析父目录的真实路径 */ }
  try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)) } catch { return abs }
}

function isInsideDir(parent, child) {
  const d = realPathOfPath(parent)
  const c = realPathOfPath(child)
  return Boolean(d && c && (c === d || c.startsWith(d + path.sep)))
}

function dirHasTex(dir) {
  try { return fs.readdirSync(dir).some(name => /\.tex$/i.test(name)) } catch { return false }
}

function ttcFaceNames(buffer) {
  const names = []
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return names
  const isTtc = buffer.toString('ascii', 0, 4) === 'ttcf'
  const count = isTtc ? buffer.readUInt32BE(8) : 1
  for (let i = 0; i < count; i++) {
    const offset = isTtc ? buffer.readUInt32BE(12 + i * 4) : 0
    let postscript = ''
    try {
      const tables = buffer.readUInt16BE(offset + 4)
      let nameOff = 0
      for (let t = 0; t < tables; t++) {
        const o = offset + 12 + t * 16
        if (buffer.toString('ascii', o, o + 4) === 'name') { nameOff = buffer.readUInt32BE(o + 8); break }
      }
      if (nameOff) {
        const records = buffer.readUInt16BE(nameOff + 2)
        const strings = nameOff + buffer.readUInt16BE(nameOff + 4)
        for (let r = 0; r < records; r++) {
          const rec = nameOff + 6 + r * 12
          const platform = buffer.readUInt16BE(rec)
          const nameId = buffer.readUInt16BE(rec + 6)
          if (nameId !== 6) continue
          const len = buffer.readUInt16BE(rec + 8)
          const at = strings + buffer.readUInt16BE(rec + 10)
          if (at + len > buffer.length) continue
          if (platform === 3 || platform === 0) {
            const bytes = Buffer.from(buffer.subarray(at, at + len))
            for (let k = 0; k + 1 < bytes.length; k += 2) { const tmp = bytes[k]; bytes[k] = bytes[k + 1]; bytes[k + 1] = tmp }
            postscript = bytes.toString('utf16le')
          } else {
            postscript = buffer.toString('latin1', at, at + len)
          }
          break
        }
      }
    } catch { /* ignore malformed face */ }
    names.push(postscript)
  }
  return names
}

function findPingFang() {
  const direct = ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Supplemental/PingFang.ttc']
  for (const file of direct) { if (fs.existsSync(file)) return file }
  const roots = ['/System/Library/AssetsV2', '/System/Library/Assets']
  for (const root of roots) {
    let dirs = []
    try { dirs = fs.readdirSync(root).filter(name => /MobileAsset_Font/i.test(name)) } catch { continue }
    for (const dir of dirs) {
      let entries = []
      try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true, recursive: true }) } catch { continue }
      for (const entry of entries) {
        if (entry.isFile() && entry.name === 'PingFang.ttc') return path.join(entry.parentPath || entry.path, entry.name)
      }
    }
  }
  return ''
}

function buildAiPrompt({ relative, text, beforeContext = '', afterContext = '', instruction }) {
  const parts = [
    '你是 LaTeX 行内改写助手。用户选中了一段 LaTeX 源码并提出修改要求，你给出的回答会被逐字流式写进编辑器、直接替换这段选区。',
    '必须遵守：',
    '1. 只输出用来替换选区的 LaTeX 源码本身：不要 Markdown 代码围栏（不要输出 ``` 或 ```tex），不要任何解释、前言、后记或“好的/修改如下/改完了”之类的话。',
    '2. 只改与要求相关的部分，保持原有写作语言与风格、格式和 LaTeX 命令；不要破坏标签、引用、公式结构，除非要求里明确要改。',
    '3. 不要调用写文件、编辑文件或执行命令的工具去改磁盘文件；前后上下文已给出，一般也不需要再读文件。',
    '4. 输出片段必须能无缝接回「前文上下文」和「后文上下文」，不要把上下文里的文字重复输出（除非它就在选区里）。',
    ''
  ]
  if (relative) parts.push(`文件：${relative}`)
  if (beforeContext) parts.push('前文上下文（仅供衔接参考，不要输出）：', '```tex', String(beforeContext).slice(-2000), '```')
  parts.push('选中的原文（要被替换的部分，输出长度按修改要求决定，不要省略）：', String(text).slice(0, 30000))
  if (afterContext) parts.push('后文上下文（仅供衔接参考，不要输出）：', '```tex', String(afterContext).slice(0, 2000), '```')
  parts.push('', '修改要求：', String(instruction).slice(0, 3000))
  return parts.join('\n')
}

// 从 Papilot 的构建缓存里取这次编译写出的 SyncTeX 与 .aux。
// 注意：Papilot `GET manuscript` 返回的 build.key 是 previewKey（sha256("<缓存目录名>:<相对PDF路径>") 前 16 位），
// 不是 cache/builds 的目录名；主文档在子目录（如 第一章-导论/main.tex）时产物在 <build>/src/<子目录>/build/ 下。
// 这里用 previewKey 公式精确反查本次构建目录，再以 result.json 的 pdf/cwd/root 定位真实 outDir 与路径映射。
const buildDirByPreviewKey = new Map()

function papilotBuildsDir(root) {
  const cp = require('node:child_process')
  let gitDir = ''
  try {
    gitDir = String(cp.execFileSync('git', ['-C', root, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim()
  } catch { gitDir = '' }
  const builds = gitDir
    ? path.join(gitDir, 'papilot', 'cache', 'builds')
    : [path.join(root, '.git', 'papilot', 'cache', 'builds'), path.join(root, '.papilot', 'cache', 'builds')].find(dir => fs.existsSync(dir))
  return builds && fs.existsSync(builds) ? builds : ''
}

function previewKeyOfBuild(buildKey, info) {
  const crypto = require('node:crypto')
  if (!info || !info.root || !info.pdf) return ''
  const folder = path.dirname(path.resolve(String(info.root)))
  const relative = path.relative(folder, path.resolve(String(info.pdf)))
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return ''
  return crypto.createHash('sha256').update(`${buildKey}:${relative.replace(/\\/g, '/')}`).digest('hex').slice(0, 16)
}

function locateBuildOutput(root, main, previewKey = '') {
  try {
    const builds = papilotBuildsDir(root)
    if (!builds) return null
    const mainPosix = String(main || '').replace(/\\/g, '/')
    const ext = path.posix.extname(mainPosix)
    const jobName = path.posix.basename(mainPosix, ext)
    if (!jobName) return null
    const dirMain = path.posix.dirname(mainPosix)
    const dirRel = dirMain && dirMain !== '.' ? `${dirMain}/` : ''

    const loadCandidates = () => {
      const out = []
      let entries = []
      try { entries = fs.readdirSync(builds, { withFileTypes: true }) } catch { return out }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = path.join(builds, entry.name)
        let info = null
        try { info = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')) } catch { continue }
        if (!info || !info.pdf) continue
        let at = 0
        try { at = fs.statSync(dir).mtimeMs } catch { /* ignore */ }
        out.push({ key: entry.name, dir, info, at })
      }
      return out.sort((a, b) => b.at - a.at).slice(0, 300)
    }

    const finish = candidate => {
      if (!candidate) return null
      const outDir = path.dirname(path.resolve(String(candidate.info.pdf)))
      const pdfBase = path.basename(String(candidate.info.pdf)).replace(/\.pdf$/i, '')
      const srcRoot = path.resolve(String(candidate.info.root || path.join(candidate.dir, 'src')))
      const mainCwd = path.resolve(String(candidate.info.cwd || path.join(srcRoot, dirMain && dirMain !== '.' ? dirMain : '')))
      return { dir: candidate.dir, outDir, job: pdfBase || jobName, srcRoot, mainCwd }
    }

    const wantKey = String(previewKey || '').trim()
    if (wantKey) {
      const cacheKey = `${builds}:${wantKey}`
      const cachedDir = buildDirByPreviewKey.get(cacheKey)
      if (cachedDir) {
        let info = null
        try { info = JSON.parse(fs.readFileSync(path.join(cachedDir, 'result.json'), 'utf8')) } catch { info = null }
        if (info && (wantKey === path.basename(cachedDir) || previewKeyOfBuild(path.basename(cachedDir), info) === wantKey)) return finish({ key: path.basename(cachedDir), dir: cachedDir, info })
        buildDirByPreviewKey.delete(cacheKey)
      }
    }

    const candidates = loadCandidates()
    let hit = null
    if (wantKey) {
      hit = candidates.find(c => c.key === wantKey) || candidates.find(c => previewKeyOfBuild(c.key, c.info) === wantKey) || null
      if (hit) {
        buildDirByPreviewKey.set(`${builds}:${wantKey}`, hit.dir)
        if (buildDirByPreviewKey.size > 100) buildDirByPreviewKey.delete(buildDirByPreviewKey.keys().next().value)
        return finish(hit)
      }
    }

    const wantRelToSrc = `${dirRel}build/${jobName}.pdf`
    const relToSrc = c => path.relative(path.resolve(String(c.info.root)), path.resolve(String(c.info.pdf))).replace(/\\/g, '/')
    hit = candidates.find(c => relToSrc(c) === wantRelToSrc)
      || candidates.find(c => { const r = relToSrc(c); return r.endsWith(`/${wantRelToSrc}`) || path.basename(r) === `${jobName}.pdf` })
      || null
    if (!hit) {
      let latest = ''
      try { latest = JSON.parse(fs.readFileSync(path.join(builds, 'latest.json'), 'utf8')).key || '' } catch { latest = '' }
      if (latest) hit = candidates.find(c => c.key === latest) || null
    }
    return finish(hit)
  } catch { return null }
}

function isCleanRelativePath(rel) {
  return Boolean(rel && rel !== '.' && rel !== '..' && !rel.startsWith('/') && !rel.startsWith('../') && !rel.includes('/../'))
}

// Input 路径改成相对 TeX 工作目录（主文档目录）的干净相对路径，与 TeXCraft retex-synctex 的 document_name /
// Sync::source(main_dir 前缀) / Sync::locate(strip main_dir) 约定一致。
// 编译在外部 outDir 进行时会从 outDir 读回 .bbl/.fff/.ttt 等生成物，它们的绝对路径不在 srcRoot 下；若原样保留，
// TeXCraft Sync::source 的 ProjectPath::new 会拒绝绝对路径导致参考文献/清单区域反向定位报「未知该位置对应的源代码行」。
// 因此 outDir 内的读入文件统一映射到主文档源码名；系统 TeX 树的 .sty/.cls 不在 outDir 也不在 srcRoot，保持原绝对路径不动。
function rewriteSynctexInputs(text, { mainCwd, srcRoot, outDir, jobName }) {
  const toPosix = s => s.replace(/\\/g, '/')
  const cwdReal = realPathOfPath(mainCwd)
  const srcReal = realPathOfPath(srcRoot)
  const outReal = outDir ? realPathOfPath(outDir) : ''
  const mainName = `${jobName}.tex`
  const mainMapped = isCleanRelativePath(mainName) ? mainName : ''
  return String(text || '').split('\n').map(line => {
    if (!line.startsWith('Input:')) return line
    const sep = line.indexOf(':', 6)
    if (sep < 0) return line
    const tag = line.slice(6, sep)
    const raw = line.slice(sep + 1).trim()
    if (!raw) return line
    const abs = realPathOfPath(path.resolve(cwdReal, raw))
    const relOut = outReal ? path.relative(outReal, abs) : ''
    if (relOut && relOut !== '..' && !relOut.startsWith(`..${path.sep}`) && !path.isAbsolute(relOut) && mainMapped) {
      return `Input:${tag}:${toPosix(mainMapped)}`
    }
    const relSrc = path.relative(srcReal, abs)
    if (!isCleanRelativePath(relSrc)) return line
    const relCwd = path.relative(cwdReal, abs)
    const mapped = isCleanRelativePath(relCwd) ? relCwd : relSrc
    return `Input:${tag}:${toPosix(mapped)}`
  }).join('\n')
}

function readSynctex(root, main, key = '') {
  try {
    const found = locateBuildOutput(root, main, key)
    if (!found) return ''
    const candidates = [
      path.join(found.outDir, `${found.job}.synctex.gz`),
      path.join(found.outDir, `${found.job}.synctex`),
      path.join(found.dir, 'src', 'build', `${found.job}.synctex.gz`),
      path.join(found.dir, 'build', `${found.job}.synctex.gz`)
    ]
    const file = candidates.find(f => fs.existsSync(f))
    if (!file) return ''
    let bytes = fs.readFileSync(file)
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes)
    const text = rewriteSynctexInputs(bytes.toString('utf8'), { mainCwd: found.mainCwd, srcRoot: found.srcRoot, outDir: found.outDir, jobName: found.job })
    return Buffer.from(text, 'utf8').toString('base64')
  } catch { return '' }
}

// 编译出的 .aux（编号、引用、引文样式）：TeXCraft 的已格式化视图用它显示 (1)、[2] 等编号。
// 主文档的 .aux 排最前，并合并 outDir 下（含一级子目录）其他 .aux（\include 的章节文件），
// 使章节内的 \label 也能在 \ref 悬停/编号和 LSP symbols 记录里找到。
function readAux(root, main, key = '') {
  try {
    const found = locateBuildOutput(root, main, key)
    if (!found) return ''
    const dirs = [...new Set([found.outDir, found.mainCwd, path.join(found.dir, 'src'), found.dir].filter(Boolean))]
    const files = new Set()
    for (const dir of dirs) {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.toLowerCase().endsWith('.aux')) {
            files.add(path.join(dir, entry.name))
          } else if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git' && entry.name !== '__pycache__') {
            try {
              for (const sub of fs.readdirSync(path.join(dir, entry.name), { withFileTypes: true })) {
                if (sub.isFile() && sub.name.toLowerCase().endsWith('.aux')) files.add(path.join(dir, entry.name, sub.name))
              }
            } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }
    if (!files.size) return ''
    const mainStem = String(main || '').replace(/\.[^./]+$/, '').split('/').pop()
    const mainNames = new Set([`${found.job}.aux`, `${mainStem}.aux`, 'main.aux'].map(n => n.toLowerCase()))
    const list = [...files].sort((a, b) => {
      const am = mainNames.has(path.basename(a).toLowerCase()) ? 0 : 1
      const bm = mainNames.has(path.basename(b).toLowerCase()) ? 0 : 1
      return am - bm || a.localeCompare(b)
    }).slice(0, 60)
    const parts = []
    for (const file of list) {
      try {
        const text = fs.readFileSync(file, 'utf8')
        if (text.trim()) parts.push(text)
      } catch { /* ignore */ }
    }
    return parts.join('\n')
  } catch { return '' }
}

const TEX_BIN_DIRS = ['/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin', '/usr/local/bin', '/opt/homebrew/bin']

function findTexBinary(name) {
  const dirs = [...new Set([...TEX_BIN_DIRS, ...(process.env.PATH || '').split(path.delimiter)].filter(Boolean))]
  for (const dir of dirs) {
    const target = path.join(dir, name)
    try {
      fs.accessSync(target, fs.constants.X_OK)
      if (fs.statSync(target).isFile()) return target
    } catch { /* next candidate */ }
  }
  return ''
}

// 引擎选择：% !TEX program 魔法注释 > .latexmkrc $pdf_mode > 去注释后的 fontspec/xeCJK/ctex > pdflatex。
function detectTexEngine(mainAbs, root) {
  let raw = ''
  try { raw = fs.readFileSync(mainAbs).subarray(0, 65536).toString('utf8') } catch { return 'pdflatex' }
  const magic = /^%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(pdflatex|xelatex|lualatex)\b/im.exec(raw)
  if (magic) return magic[1].toLowerCase()
  const mainDir = path.dirname(mainAbs)
  const dirs = root && path.resolve(root) !== mainDir ? [mainDir, path.resolve(root)] : [mainDir]
  for (const dir of dirs) {
    for (const file of ['.latexmkrc', 'latexmkrc']) {
      let text = ''
      try { text = fs.readFileSync(path.join(dir, file), 'utf8') } catch { continue }
      const m = /\$pdf_mode\s*=\s*(\d)/.exec(text)
      if (m) return m[1] === '5' ? 'xelatex' : m[1] === '4' ? 'lualatex' : 'pdflatex'
    }
  }
  const uncommented = raw.replace(/(^|[^\\])%[^\n]*/g, '$1')
  if (/luatexja/i.test(uncommented)) return 'lualatex'
  if (/xeCJK|ctex|fontspec|unicode-math/i.test(uncommented)) return 'xelatex'
  return 'pdflatex'
}

function synctexFromOutDir(outDir, jobName, mainCwd, srcRoot) {
  try {
    const file = [`${jobName}.synctex.gz`, `${jobName}.synctex`].map(n => path.join(outDir, n)).find(f => fs.existsSync(f))
    if (!file) return ''
    let bytes = fs.readFileSync(file)
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes)
    const text = rewriteSynctexInputs(bytes.toString('utf8'), { mainCwd, srcRoot, outDir, jobName })
    return Buffer.from(text, 'utf8').toString('base64')
  } catch { return '' }
}

function pickInitialMain({ requestedRootTex = '', lastBuiltMain = '', existingDoc = '', data = [] }) {
  const has = rel => Boolean(rel && data.some(item => item.path === rel))
  if (requestedRootTex) return requestedRootTex
  if (has(lastBuiltMain)) return lastBuiltMain
  if (has(existingDoc)) return existingDoc
  return ''
}

function auxFromOutDir(outDir, jobName) {
  try {
    const files = new Set()
    for (const dir of [outDir, ...(() => {
      try { return fs.readdirSync(outDir, { withFileTypes: true }).filter(e => e.isDirectory() && e.name !== '.git').map(e => path.join(outDir, e.name)) } catch { return [] }
    })()]) {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.toLowerCase().endsWith('.aux')) files.add(path.join(dir, entry.name))
        }
      } catch { /* ignore */ }
    }
    if (!files.size) return ''
    const mainAux = `${jobName}.aux`.toLowerCase()
    const list = [...files].sort((a, b) => {
      const am = path.basename(a).toLowerCase() === mainAux ? 0 : 1
      const bm = path.basename(b).toLowerCase() === mainAux ? 0 : 1
      return am - bm || a.localeCompare(b)
    }).slice(0, 60)
    const parts = []
    for (const file of list) {
      try {
        const text = fs.readFileSync(file, 'utf8')
        if (text.trim()) parts.push(text)
      } catch { /* ignore */ }
    }
    return parts.join('\n')
  } catch { return '' }
}

// 本机 MacTeX / TeX Live 编译：直接在源目录读源码，所有 .aux/.log/.synctex 等中间产物写到外部 outDir（userData 下），
// 不经过 Papilot、不 git init、不写 .git/papilot 快照缓存、不在源目录留编译垃圾。
function runLatexmkBuild({ root, mainAbs, outDir, timeoutMs = 240_000 }) {
  const latexmkBin = findTexBinary('latexmk')
  const engine = detectTexEngine(mainAbs, root)
  const engineBin = findTexBinary(engine)
  if (!latexmkBin || !engineBin) {
    return Promise.resolve({ ok: false, code: 'NO_TEXLIVE', error: `未检测到本机 LaTeX 环境（需要 latexmk 与 ${engine}）` })
  }
  const mainDir = path.dirname(mainAbs)
  const jobName = path.basename(mainAbs).replace(/\.[^./]+$/, '')
  const engineArg = engine === 'xelatex' ? '-xelatex' : engine === 'lualatex' ? '-pdflua' : '-pdf'
  const args = ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-synctex=1', `-outdir=${outDir}`, engineArg, path.basename(mainAbs)]
  const env = {
    ...process.env,
    PATH: [...TEX_BIN_DIRS, process.env.PATH || ''].filter(Boolean).join(path.delimiter)
  }
  for (const key of ['TEXINPUTS', 'BIBINPUTS', 'BSTINPUTS']) {
    env[key] = [mainDir, root, process.env[key] || ''].filter(Boolean).join(path.delimiter) + path.delimiter
  }
  try { fs.mkdirSync(outDir, { recursive: true }) } catch (failure) {
    return Promise.resolve({ ok: false, error: `无法创建构建目录：${failure?.message || failure}` })
  }
  const started = Date.now()
  return new Promise(resolve => {
    let childOut = ''
    let timedOut = false
    let child
    const finish = (code, errorMessage = '') => {
      clearTimeout(timer)
      const seconds = (Date.now() - started) / 1000
      let logText = ''
      try { logText = fs.readFileSync(path.join(outDir, `${jobName}.log`), 'utf8').slice(0, 3 * 1024 * 1024) } catch { /* 无 log 时看 stdout */ }
      const log = logText || childOut || errorMessage
      const pdfFile = path.join(outDir, `${jobName}.pdf`)
      let pdfBytes = null
      try { if (fs.existsSync(pdfFile)) pdfBytes = fs.readFileSync(pdfFile) } catch { pdfBytes = null }
      let pages = 0
      for (const m of `${logText}\n${childOut}`.matchAll(/\((\d+)\s+pages?\b/g)) pages = Number(m[1]) || pages
      const mainRel = path.relative(root, mainAbs).split(path.sep).join('/')
      const problems = []
      const seen = new Set()
      const pushProblem = (severity, message, file, line) => {
        const text = String(message || '').trim().slice(0, 500)
        if (!text || problems.length >= 200) return
        const key = `${severity}:${file}:${line}:${text}`
        if (seen.has(key)) return
        seen.add(key)
        problems.push({ severity, message: text, file: file || null, line: Number.isFinite(Number(line)) && Number(line) > 0 ? Number(line) : null })
      }
      const parseText = `${logText}\n${childOut}`
      for (const m of parseText.matchAll(/^([^\n]+?\.(?:tex|sty|cls|ltx|bib|def|cfg)):(\d+):\s*(.+)$/gm)) {
        const rawFile = m[1].trim()
        const absFile = path.isAbsolute(rawFile) ? rawFile : path.resolve(mainDir, rawFile)
        if (absFile.startsWith(outDir + path.sep)) continue
        const relFile = absFile.startsWith(root + path.sep) ? path.relative(root, absFile).split(path.sep).join('/') : rawFile
        pushProblem('error', m[3], relFile, Number(m[2]))
      }
      for (const m of parseText.matchAll(/^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+Warning:\s*(.+)$/gm)) {
        const msg = m[1].trim()
        const lm = /(?:on line|lines)\s+(\d+)/i.exec(msg)
        pushProblem('warning', msg, mainRel, lm ? Number(lm[1]) : null)
      }
      const status = code === 0 && pdfBytes && !timedOut && !errorMessage ? 'ready' : 'failed'
      const pdf = pdfBytes ? encodeBase64(pdfBytes) : null
      const synctex = pdfBytes ? synctexFromOutDir(outDir, jobName, mainDir, root) : ''
      const aux = auxFromOutDir(outDir, jobName)
      const lines = []
      for (const p of problems) {
        lines.push(JSON.stringify({ type: 'diagnostic', severity: p.severity === 'error' ? 'error' : p.severity === 'warning' ? 'warning' : 'note', message: p.message, origin: 'LaTeX', file: p.file, line: p.line, column: null, end_column: null, notes: [], help: [], fixes: [] }))
      }
      if (pages) lines.push(JSON.stringify({ type: 'finished', status: status === 'failed' ? 'errors' : 'ok', pages, seconds }))
      lines.push(String(log || '').slice(-40000))
      resolve({
        ok: true,
        status,
        pdf,
        synctex,
        aux,
        output: lines.join('\n'),
        log: String(log || '').slice(-120000),
        seconds,
        pages,
        problems,
        errorMessage: errorMessage || undefined
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* ignore */ } }
    }, timeoutMs)
    try {
      child = spawn(latexmkBin, args, { cwd: mainDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (failure) {
      clearTimeout(timer)
      return resolve({ ok: false, error: String(failure?.message || failure) })
    }
    child.stdout?.on('data', chunk => { childOut = (childOut + chunk.toString('utf8')).slice(-400000) })
    child.stderr?.on('data', chunk => { childOut = (childOut + chunk.toString('utf8')).slice(-400000) })
    child.once('error', failure => finish(1, String(failure?.message || failure)))
    child.once('close', code => finish(typeof code === 'number' ? code : 1))
  })
}

class TexcraftService {
  constructor(options = {}) {
    this.getWindow = options.getWindow || (() => null)
    this.getPapilot = options.getPapilot || (() => null)
    this.linkProjectSource = options.linkProjectSource || null
    this.listProjectFolders = options.listProjectFolders || (() => [])
    this.projectNameOf = options.projectNameOf || (() => '')
    this.getMainWindow = options.getMainWindow || (() => null)
    this.getKernel = options.getKernel || (() => null)
    this.resourcesPath = options.resourcesPath || process.resourcesPath || ''
    this.appRoot = options.appRoot || path.join(__dirname, '..', '..')
    this.dataDir = options.dataDir || path.join(app.getPath('userData'), 'texcraft')
    this.webRoot = resolveWebRoot({ resourcesPath: this.resourcesPath, appRoot: this.appRoot })
    this.server = null
    this.origin = ''
    // 所有 BongProject 项目共用一个 TeXCraft 编辑器（一个 WebContentsView、一个 WASM 实例）：
    // 切换项目 = 把新项目的文件快照写进 IndexedDB 并让 TeXCraft 重新载入（切换「打开的索引」）。
    // 不再为每个项目各开一个实例——同时开几个项目时那样内存会暴涨甚至崩溃。
    this.entry = null
    this.hideSeq = 0
    this.openChain = Promise.resolve()
    this.localCompileChains = new Map()
    this.aiSessions = new Map()
    this.aiModels = []
    this.aiModelsAt = 0
    this.aiModelsPending = null
    // Overleaf 账号（设置页与 Overleaf 视图共用）：状态由 Papilot 的 overleafState 缓存，登录窗
    // 由这里管理（应用内登录 → 读到 Cookie 后自动登录并关闭）。
    this.overleaf = { account: null, busy: '', error: '', at: 0, pending: null, loginWindow: null, loginPoll: null }
    // 侧栏「文件夹」：BongProject 项目的目录来源 + 固定的目录；Overleaf 绑定的目录打标。
    this.overleafRoots = new Map()
    this.overleafRootsAt = 0
    this.pinnedFoldersCache = null
    this.formulaJobs = new Map()
    // BongProject 主题的主色（--bm-primary）：TeXCraft 里激活的图标按钮用它做底色（与 AI 对话页新建对话按钮一致）。
    this.hostThemeState = {}
    // 「一个 Overleaf 项目只能关联一个 BongProject 项目」：<userData>/latex-overleaf-links.json
    this.overleafLinksCache = null
    this.missingPackagesList = []
    this.missingPackagesAt = 0
    this.missingPackagesLog = ''
    this.packageJob = null
    this.lastBuilds = new Map()
    this.reviewUiByRoot = new Map()
    this.reviewAutoPushTimers = new Map()
    this.reviewWatchTimer = null
    this.reviewWatchBusy = false
    this.reviewPullToggle = false
    this.overleafRootToPapilotId = new Map()
    this.overleafRootSync = new Map()
    this.findProjectByPath = options.findProjectByPath || null
  }

  runtimeError() {
    if (!this.webRoot) return 'TeXCraft 运行时未安装：请在项目目录运行 npm run fetch:texcraft'
    return ''
  }

  startServer() {
    if (this.server) return Promise.resolve(this.origin)
    const listen = port => new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => this.serve(request, response))
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        this.server = server
        resolve(server)
      })
    })
    // 固定端口段：同一来源（origin）才能让 TeXCraft 的 IndexedDB 在重启后保留版本历史与设置。
    return (async () => {
      for (let port = 47800; port < 47820; port++) {
        try {
          await listen(port)
          this.origin = `http://127.0.0.1:${port}`
          return this.origin
        } catch { /* 端口被占用，试下一个 */ }
      }
      await listen(0)
      this.origin = `http://127.0.0.1:${this.server.address().port}`
      return this.origin
    })()
  }

  serve(request, response) {
    try {
      const url = new URL(request.url, 'http://127.0.0.1')
      let pathname = decodeURIComponent(url.pathname)
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return }
      if (pathname.startsWith('/__bong/fonts/')) {
        const key = pathname.slice('/__bong/fonts/'.length)
        const files = this.fontFiles()
        const file = files[key]
        if (!file || !fs.existsSync(file.file)) { response.writeHead(404); response.end(); return }
        const body = fs.readFileSync(file.file)
        response.writeHead(200, { 'content-type': 'font/ttf', 'content-length': body.length, 'cache-control': 'no-store' })
        response.end(request.method === 'HEAD' ? undefined : body)
        return
      }
      if (pathname === '/__bong/bootstrap.js') {
        const body = fs.readFileSync(BOOTSTRAP)
        response.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' })
        response.end(request.method === 'HEAD' ? undefined : body)
        return
      }
      if (pathname === '/' || pathname === '') pathname = '/index.html'
      if (pathname === '/index.html') {
        const raw = fs.readFileSync(path.join(this.webRoot, 'index.html'), 'utf8')
        const marker = '<script type="module">'
        const patched = raw.includes(marker)
          ? raw.replace(marker, `${marker}\nimport '/__bong/bootstrap.js';`)
          : raw
        response.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' })
        response.end(request.method === 'HEAD' ? undefined : patched)
        return
      }
      const target = path.resolve(this.webRoot, `.${pathname}`)
      if (target !== this.webRoot && !target.startsWith(this.webRoot + path.sep)) { response.writeHead(403); response.end(); return }
      const stat = fs.statSync(target)
      if (!stat.isFile()) { response.writeHead(404); response.end(); return }
      response.writeHead(200, {
        'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'content-length': stat.size,
        'cache-control': 'no-store'
      })
      if (request.method === 'HEAD') { response.end(); return }
      fs.createReadStream(target).pipe(response)
    } catch {
      response.writeHead(404)
      response.end()
    }
  }

  activeEntry() {
    return this.entry
  }

  entryForSender(sender) {
    return this.entry && this.entry.contents === sender ? this.entry : null
  }

  createEntry() {
    const window = this.getWindow()
    if (!window || window.isDestroyed()) throw new Error('工作台窗口不可用')
    const view = new WebContentsView({
      webPreferences: {
        preload: PRELOAD,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false
      }
    })
    view.setBackgroundColor('#f4f5f7')
    const contents = view.webContents
    const entry = { view, contents, current: null, seed: null, visible: false, loaded: false, bounds: normalizeBounds({}), aiJob: null, lastBuild: null }
    contents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url)
        if (target.protocol !== this.origin) {
          if (target.protocol === 'http:' || target.protocol === 'https:') shell.openExternal(url).catch(() => {})
          return { action: 'deny' }
        }
      } catch { /* ignore */ }
      return { action: 'deny' }
    })
    contents.on('did-finish-load', () => { entry.loaded = true; void this.afterLoad(entry) })
    // Cmd+W inside the editor closes the file in TeXCraft (not the BongProject window): without
    // this, Electron's window menu would close the whole window, which looks like the app quit.
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const meta = process.platform === 'darwin' ? input.meta : input.control
      if (meta && String(input.key || '').toLowerCase() === 'w') event.preventDefault()
    })
    contents.on('destroyed', () => {
      if (this.entry === entry) this.entry = null
    })
    window.contentView.addChildView(view)
    view.setVisible(false)
    this.entry = entry
    return entry
  }

  disposeEntry(entry) {
    if (!entry) return
    if (this.entry === entry) this.entry = null
    if (entry.aiJob) {
      const job = entry.aiJob
      entry.aiJob = null
      if (this.lastAiJob === job) this.lastAiJob = null
      if (job.stallTimer) clearInterval(job.stallTimer)
      this.emitAiStatus(entry, 'idle', job.projectId)
      const kernel = this.getKernel?.()
      if (kernel && job.sessionId) kernel.abortPrompt(job.sessionId, job.promptId || '').catch(() => {})
    }
    const window = this.getWindow()
    if (window && !window.isDestroyed()) { try { window.contentView.removeChildView(entry.view) } catch { /* ignore */ } }
    if (entry.contents && !entry.contents.isDestroyed()) { try { entry.contents.destroy() } catch { /* ignore */ } }
  }

  emitError(message) {
    const window = this.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send('texcraft:error', { message: String(message || '') })
  }

  async afterLoad(entry) {
    const contents = entry.contents
    if (!contents || contents.isDestroyed()) return
    let ready = false
    for (let attempt = 0; attempt < 120; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 300))
      if (entry.contents !== contents || contents.isDestroyed()) return
      try {
        ready = await contents.executeJavaScript(`document.getElementById('loading') === null && document.querySelectorAll('canvas').length > 0`)
      } catch { ready = false }
      if (ready) break
    }
    if (!ready) { this.emitError('TeX 页面未能就绪') }
  }

  seedPayload(entry) {
    if (entry?.seed && entry.current?.root) {
      try { entry.seed.review = reviewStore.listRaw(entry.current.root) } catch { /* ignore */ }
      entry.seed.layout = entry.layout || 'split'
    }
    return entry?.seed || null
  }

  // 切换编辑器布局（editor / split / preview）：发给页面由 Rust 原地切换，不重新加载页面。
  setLayoutMode(layout) {
    const mode = layout === 'editor' || layout === 'preview' ? layout : 'split'
    const entry = this.entry
    if (!entry) return false
    entry.layout = mode
    if (entry.seed) entry.seed.layout = mode
    if (entry.contents && !entry.contents.isDestroyed() && entry.loaded !== false) {
      try { entry.contents.send('texcraft:layout', mode) } catch { /* ignore */ }
    }
    return true
  }

  currentSeedFor(sender) {
    return this.seedPayload(this.entryForSender(sender))
  }

  // 所有项目共用一个编辑器：切换项目 = 重新写入项目快照并载入页面。并发到达的 open 串行处理，
  // 最后一个生效，避免快速的 tab 切换互相覆盖。
  open(input = {}) {
    const run = this.openChain.then(() => this.openNow(input))
    this.openChain = run.then(() => {}, () => {})
    return run
  }

  async openNow({ projectId, file, sourceRoot, bounds, layout } = {}) {
    const hideSeqAtStart = this.hideSeq
    const runtimeError = this.runtimeError()
    if (runtimeError) throw new Error(runtimeError)
    const id = Number(projectId)
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效的项目')
    await this.startServer()
    let entry = this.entry
    if (!entry) entry = this.createEntry()
    entry.bounds = normalizeBounds(bounds)
    const wantedLayout = layout === 'editor' || layout === 'preview' ? layout : (layout === 'split' ? 'split' : (entry.layout || 'split'))
    // 复用 key 按真实路径归一：侧栏文件夹打开（file=''）与切回 tab 时按 root 重开能命中同一入口，不整页重载。
    const normSource = sourceRoot ? this.realPathOf(path.resolve(String(sourceRoot))) : ''
    const normFile = file
      ? this.realPathOf(path.isAbsolute(String(file)) ? String(file) : path.resolve(normSource || process.cwd(), String(file)))
      : ''
    const requested = normFile ? `file:${normFile}` : (normSource ? `root:${normSource}` : 'default')
    // 编辑器里已经是这个项目的这个入口（切走 tab 又切回来、或同一页面 resize/滚动）：不重新载入。
    if (entry.current && entry.current.bongProjectId === id && entry.current.requested === requested && entry.loaded) {
      if (layout && entry.layout !== wantedLayout) this.setLayoutMode(wantedLayout)
      if (this.hideSeq === hideSeqAtStart) this.activate(entry)
      return {
        root: entry.current.root,
        name: entry.current.name,
        main: entry.current.main,
        file: entry.current.file || '',
        papilotId: entry.current.papilotId,
        relative: entry.current.relative || '',
        layout: entry.layout || 'split',
        ...(entry.current.localOnly ? { localOnly: true } : {}),
        ...(entry.current.boundPapilotId ? { boundPapilotId: entry.current.boundPapilotId } : {})
      }
    }
    // 重新载入前先藏起原生 WebContentsView，让 Vue 的加载/错误界面可见，避免旧页或白屏原生视图盖在上面。
    entry.visible = false
    this.syncVisibility(entry)
    entry.layout = wantedLayout
    // 本地纯只读解析根目录与主文档：绝不调用 Papilot projects/open（那会在没有 HEAD 的目录里 git init、写 .gitignore、git add 全量）。
    const resolved = resolveProjectRoot({ file, sourceRoot })
    const root = resolved.root
    const name = path.basename(root) || 'latex'
    const relative = resolved.relative && validProjectRel(resolved.relative) ? resolved.relative : ''
    const projectFile = relative ? resolved.file : ''
    const data = walkProject(root)
    for (const rel of [relative].filter(Boolean)) {
      if (data.some(item => item.path === rel)) continue
      const abs = safeInside(root, rel)
      if (!abs) continue
      try {
        const st = fs.statSync(abs)
        if (st.isFile() && st.size <= MAX_FILE_BYTES) data.unshift({ path: rel, data: fs.readFileSync(abs) })
      } catch { /* 读不到就不强塞 */ }
    }
    const requestedRootTex = relative && /\.tex$/i.test(relative) && data.some(item => item.path === relative)
      && /\\documentclass/.test(String(data.find(item => item.path === relative).data.subarray(0, 200_000).toString('utf8')))
      ? relative
      : ''
    // 只有该目录已经是 Papilot 注册过的项目时才复用它的 papilotId（保住已有 Overleaf 同步面板），全程只读 list/readState，绝不触发建项目/建 Git。
    const papilot = this.getPapilot?.() || null
    let papilotId = ''
    let existingDoc = ''
    if (papilot) {
      try {
        const mapping = papilot.readMapping?.() || {}
        for (const value of Object.values(mapping)) {
          if (value?.root && value.papilotId && this.realPathOf(value.root) === root) { papilotId = String(value.papilotId); break }
        }
        if (!papilotId && typeof papilot.readState === 'function') {
          const state = await papilot.readState()
          const found = (Array.isArray(state?.projects) ? state.projects : []).find(item => item?.path && this.realPathOf(item.path) === root)
          if (found?.id) papilotId = String(found.id)
        }
        if (papilotId && typeof papilot.listFiles === 'function') {
          try {
            const files = await papilot.listFiles(papilotId)
            existingDoc = String(files?.document || '')
          } catch { /* 取不到就用本地检测 */ }
        }
      } catch { papilotId = '' }
    }
    const lastBuiltMain = String(this.lastBuilds.get(root)?.main || '')
    const main = pickInitialMain({ requestedRootTex, lastBuiltMain, existingDoc, data }) || detectMain(root, data)
    if (validProjectRel(main) && !data.some(item => item.path === main)) {
      const mainAbs = safeInside(root, main)
      try {
        if (mainAbs && fs.statSync(mainAbs).isFile() && fs.statSync(mainAbs).size <= MAX_FILE_BYTES) data.unshift({ path: main, data: fs.readFileSync(mainAbs) })
      } catch { /* ignore */ }
    }
    const localOnly = false
    // 项目绑定的 Overleaf 文件夹（独立于当前打开的文件夹）：Overleaf 面板按它显示同步状态/停止同步。
    const boundPapilotId = await this.boundOverleafPapilotId(id)
    // 换项目/文件夹前：把旧页面里还没写盘的改动刷回旧项目目录，并暂停旧页面的自动保存，
    // 免得旧项目的快照在 current 换掉之后写进新目录里。
    if (entry.current && entry.loaded && entry.contents && !entry.contents.isDestroyed()) {
      try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ }
      try { await this.script(entry, 'window.bongPauseSync ? window.bongPauseSync() : null') } catch { /* ignore */ }
    }
    entry.current = {
      bongProjectId: id,
      papilotId,
      boundPapilotId,
      localOnly,
      root,
      name,
      main,
      file: projectFile,
      relative,
      requested,
      knownFiles: data.map(file => file.path),
      comments: []
    }
    entry.seed = { name, root, main, layout: wantedLayout, files: data.map(file => ({ path: file.path, b64: encodeBase64(file.data) })), review: reviewStore.listRaw(root) }
    entry.reviewDiskBaseline = new Map((entry.seed.review || []).map(item => [item.name, item.text]))
    entry.compiledPdfs = new Map()
    entry.lastBuild = this.lastBuilds.get(root) || null
    this.refreshDiskStamps(entry)
    this.ensureDiskWatch()
    this.ensureReviewWatch()
    entry.loaded = false
    this.overleafRootsAt = 0
    await entry.contents.loadURL(`${this.origin}/index.html`)
    // did-finish-load 后页面自带 #loading 进度条，再显示原生视图；若加载期间收到过 hide（用户已切走）则保持隐藏。
    if (this.hideSeq === hideSeqAtStart && Number(entry.current?.bongProjectId) === id && entry.current?.root === root) this.activate(entry)
    const context = { root, name, main, file: projectFile, papilotId, relative, layout: wantedLayout, ...(localOnly ? { localOnly: true } : {}), ...(boundPapilotId ? { boundPapilotId } : {}) }
    this.emitContext(entry, context)
    // 载入完成后把该文件夹的 Overleaf 审阅/修订状态推给侧栏审阅面板（后台拉取，不阻塞打开）。
    setTimeout(() => {
      if (entry.contents && !entry.contents.isDestroyed() && entry.current?.root === root) void this.refreshReviewUiQuiet(root).catch(() => {})
    }, 1800)
    // 切回一个还有 AI 修改在跑的项目：AI 修改是宿主侧的任务，与页面无关，把进度重新推给新页面。
    const job = entry.aiJob
    if (job && Number(job.projectId) === id) {
      try { this.emitAi(entry, this.aiJobPayload(job, 'running')) } catch { /* ignore */ }
    }
    return context
  }

  // 在 TeXCraft 里切换文件夹后，渲染层的 Overleaf 对话框等需要知道新的项目上下文。
  emitContext(entry, context) {
    const window = this.getMainWindow()
    const projectId = Number(entry?.current?.bongProjectId || 0)
    if (!window || window.isDestroyed() || !projectId) return
    try { window.webContents.send('texcraft:context', { projectId, context }) } catch { /* ignore */ }
  }

  activate(entry) {
    const target = entry || this.entry
    if (!target) return
    target.visible = true
    this.syncVisibility(target)
  }

  setBounds(bounds, input) {
    const entry = this.entry
    if (!entry) return false
    // 迟到的 setBounds 来自已经切走的项目：不能把它套到当前显示的项目上。
    if (input && Number(input.projectId) > 0 && Number(entry.current?.bongProjectId) !== Number(input.projectId)) return false
    entry.bounds = normalizeBounds(bounds || {})
    this.syncVisibility(entry)
    return true
  }

  // TeXCraft 是浮在 DOM 之上的原生 WebContentsView：只有主窗口确实停在对应项目的 LaTeX 路由时才允许显示，
  // 否则切到主页 / Paper Watch / 其他项目 / 其他分区后一旦晚到的 show/activate 落地就会盖住主页面。
  isHostLatexRoute(projectId) {
    const window = this.getWindow()
    if (!window || window.isDestroyed?.()) return true
    const contents = window.webContents
    if (!contents || contents.isDestroyed?.() || typeof contents.getURL !== 'function') return true
    const url = String(contents.getURL() || '')
    if (!url) return true
    const hashIndex = url.indexOf('#')
    const hash = hashIndex >= 0 ? url.slice(hashIndex + 1) : ''
    if (!hash.startsWith('/')) return false
    const match = hash.split('?')[0].match(/^\/projects\/(\d+)\/([a-z]+)$/)
    return Boolean(match && Number(match[1]) === Number(projectId) && match[2] === 'latex')
  }

  syncVisibility(entry) {
    if (!entry || !entry.view) return
    const window = this.getWindow()
    const bounds = { ...entry.bounds }
    if (window && !window.isDestroyed()) {
      const [width, height] = window.getContentSize()
      bounds.width = Math.min(bounds.width, Math.max(0, width - bounds.x))
      bounds.height = Math.min(bounds.height, Math.max(0, height - bounds.y))
    }
    entry.view.setBounds(bounds)
    const visible = entry.visible && bounds.width > 0 && bounds.height > 0 && this.isHostLatexRoute(entry.current?.bongProjectId)
    entry.view.setVisible(visible)
  }

  show(input) {
    const entry = this.entry
    if (!entry) return false
    if (input && Number(input.projectId) > 0 && Number(entry.current?.bongProjectId) !== Number(input.projectId)) return false
    entry.visible = true
    this.syncVisibility(entry)
    return true
  }

  hide() {
    // 共享编辑器只有一个原生视图：任何调用方要求隐藏都立即隐藏并推进 hideSeq，取消在途 open 的自动弹出。
    this.hideSeq += 1
    const entry = this.entry
    if (!entry) return false
    entry.visible = false
    try { entry.view.setVisible(false) } catch { /* ignore */ }
    return true
  }

  async writeFiles(entry, snapshot) {
    const current = entry?.current
    if (!current) throw new Error('LaTeX 项目尚未打开')
    const names = Array.isArray(snapshot?.names) ? snapshot.names : []
    const contents = Array.isArray(snapshot?.contents) ? snapshot.contents : []
    // prune=true 只由读 IndexedDB 完整项目快照的 poll / bongFlushNow 传入：代表左侧文件树（新建/改名/移动/删除）
    // 已落到编辑器快照。编译 payload（job.names）不带 prune，绝不据它删除磁盘文件。
    const prune = snapshot?.prune === true
    const skip = new Set((Array.isArray(snapshot?.skip) ? snapshot.skip : []).map(item => String(item || '').replace(/\\/g, '/')))
    const job = entry?.aiJob
    const aiBaseline = job && job.before && job.root && this.realPathOf(job.root) === this.realPathOf(current.root) ? job.before : null
    if (!entry.compiledPdfs) entry.compiledPdfs = new Map()
    const present = new Set()
    const incoming = new Map()
    for (let index = 0; index < names.length; index++) {
      const relative = String(names[index] || '').replace(/\\/g, '/')
      const target = safeInside(current.root, relative)
      if (!target) continue
      present.add(relative)
      if (skip.has(relative)) continue
      const bytes = Buffer.isBuffer(contents[index]) ? contents[index] : decodeBase64(contents[index])
      incoming.set(relative, bytes)
    }
    const previous = new Set(Array.isArray(current.knownFiles) ? current.knownFiles : [])
    let removedCount = 0
    let renamedCount = 0
    const removedActual = []
    const renamedTargets = new Set()

    const changedFilter = Array.isArray(snapshot?.changedPaths) ? new Set(snapshot.changedPaths.map(String)) : null
    if (prune) {
      // 优先用 bootstrap 按 diskBaseline 算出的 removedPaths：只有编辑器里真正删掉的文件才会被删到磁盘，
      // 外部进程新建/放入磁盘但还没进编辑器的文件绝不在此列。
      const removed = (Array.isArray(snapshot?.removedPaths)
        ? snapshot.removedPaths.map(item => String(item || '').replace(/\\/g, '/'))
        : [...previous].filter(item => !present.has(item))
      ).filter(item => !present.has(item))
      const candidateTargets = [...incoming.keys()].filter(item => !previous.has(item))
      const usedTargets = new Set()
      for (const oldRel of removed) {
        const oldAbs = safeInside(current.root, oldRel)
        if (!oldAbs || !fs.existsSync(oldAbs)) continue
        let moved = false
        try {
          if (!fs.statSync(oldAbs).isFile()) continue
          const oldBytes = fs.readFileSync(oldAbs)
          // 改名 / 移动：旧路径消失、出现一个内容完全一致的新路径 → 直接在磁盘上 rename（保留 inode 与属性）。
          for (const newRel of candidateTargets) {
            if (usedTargets.has(newRel) || !incoming.get(newRel).equals(oldBytes)) continue
            const newAbs = safeInside(current.root, newRel)
            if (!newAbs) continue
            if (fs.existsSync(newAbs) && oldAbs !== newAbs) continue
            fs.mkdirSync(path.dirname(newAbs), { recursive: true })
            fs.renameSync(oldAbs, newAbs)
            usedTargets.add(newRel)
            renamedTargets.add(newRel)
            renamedCount++
            moved = true
            removedActual.push(oldRel)
            break
          }
          if (moved) continue
          // 删除：优先移到 macOS 废纸篓（可恢复）；测试环境无 shell 时直接删。
          if (shell && typeof shell.trashItem === 'function') {
            try { await shell.trashItem(oldAbs) } catch { fs.rmSync(oldAbs, { force: true }) }
          } else {
            fs.rmSync(oldAbs, { force: true })
          }
          removedCount++
          removedActual.push(oldRel)
        } catch { /* 单个文件处理失败不影响其余 */ }
      }
      current.knownFiles = [...present]
    } else {
      current.knownFiles = [...new Set([...previous, ...present])]
    }

    let written = 0
    for (const [relative, bytes] of incoming) {
      if (renamedTargets.has(relative)) continue
      // changedFilter：只写编辑器相对上次同步基线真正改过的文件；快照里没动过的旧文件不碰磁盘。
      if (changedFilter && !changedFilter.has(relative) && !renamedTargets.has(relative)) continue
      // 编译产物 PDF 以磁盘上的编译结果为准：IndexedDB 快照里存的旧 PDF 不能把它盖回去。
      if (entry.compiledPdfs.has(relative)) continue
      const target = safeInside(current.root, relative)
      if (!target) continue
      try {
        const existing = fs.existsSync(target) ? fs.readFileSync(target) : null
        if (existing && existing.equals(bytes)) continue
        if (aiBaseline && aiBaseline.has(relative)) {
          const base = Buffer.from(String(aiBaseline.get(relative) || ''), 'utf8')
          if (existing && !existing.equals(base)) continue
        }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, bytes)
        written++
      } catch { /* 忽略单个文件写入失败 */ }
    }
    // 让 seed 与磁盘保持同步，并刷新磁盘时间戳，免得下一次磁盘扫描把宿主自己的写入当成外部改动。
    if (entry.seed && Array.isArray(entry.seed.files)) {
      const removedSet = new Set(removedActual)
      entry.seed.files = entry.seed.files.filter(item => !removedSet.has(item.path))
      for (const [relative, bytes] of incoming) {
        if (entry.compiledPdfs.has(relative)) continue
        const found = entry.seed.files.find(item => item.path === relative)
        const b64 = encodeBase64(bytes)
        if (found) found.b64 = b64
        else if (!changedFilter || changedFilter.has(relative) || renamedTargets.has(relative)) entry.seed.files.push({ path: relative, b64 })
      }
    }
    this.refreshDiskStamps(entry)
    return { written, removed: removedCount, renamed: renamedCount }
  }

  // 扫描项目目录里文本文件与 PDF 的时间戳（只 stat 不读内容，跳过依赖/缓存目录），用来识别外部修改。
  scanDiskStamps(root) {
    // ponytail: 同样按目录广度优先并限制目录项扫描总数（8000），避免大仓库里纯递归遍历耗尽主进程时间。
    const textStamps = new Map()
    const pdfStamps = new Map()
    let seen = 0
    let visited = 0
    const queue = [{ dir: root, relative: '' }]
    while (queue.length && seen <= 1200 && visited < 8000) {
      const { dir, relative } = queue.shift()
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      const dirs = []
      for (const entry of entries) {
        if (++visited > 8000) break
        if (entry.name.startsWith('.')) continue
        const abs = path.join(dir, entry.name)
        const rel = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name) && !SKIP_DIRS.has(entry.name)) dirs.push(entry.name)
          continue
        }
        if (!entry.isFile()) continue
        const ext = path.extname(entry.name).toLowerCase()
        const isText = PROJECT_TEXT_EXT.has(ext) || ext === '.typ'
        const isPdf = ext === '.pdf'
        if (!isText && !isPdf) continue
        try {
          const st = fs.statSync(abs)
          if (!st.isFile() || st.size > MAX_FILE_BYTES) continue
          seen++
          if (isText) textStamps.set(rel, `${st.mtimeMs}:${st.size}`)
          else pdfStamps.set(rel, `${st.mtimeMs}:${st.size}`)
        } catch { /* 忽略不可读文件 */ }
      }
      dirs.sort().forEach(name => queue.push({ dir: path.join(dir, name), relative: relative ? `${relative}/${name}` : name }))
    }
    return { textStamps, pdfStamps }
  }

  refreshDiskStamps(entry) {
    const root = entry?.current?.root
    if (!root) return
    const { textStamps, pdfStamps } = this.scanDiskStamps(root)
    entry.textStamps = textStamps
    entry.pdfStamps = pdfStamps
  }

  // 外部 AI 对话、git、Overleaf、别的编辑器在磁盘上改了 .tex 或编译了 PDF：发现后推给 TeXCraft 页面实时合并。
  // 宿主自己 writeFiles / compile 写盘时会刷新时间戳，因此不会把自写误判成外部改动。
  // force=true 时不按 mtime 提前跳过（用于 MCP writeFile / 手动同步后立刻比对内容增量合并），同样不整页重载。
  async checkExternalDisk(entryArg, options = {}) {
    const entry = entryArg || this.entry
    const current = entry?.current
    const force = options.force === true
    if (!current?.root || entry.aiJob || entry.externalChecking) return false
    if (entry.contents?.isDestroyed?.() || entry.contents?.isLoading?.() || entry.loaded === false) return false
    entry.externalChecking = true
    try {
      const oldText = entry.textStamps || new Map()
      const oldPdf = entry.pdfStamps || new Map()
      const { textStamps, pdfStamps } = this.scanDiskStamps(current.root)
      const seedMap = new Map((entry.seed?.files || []).map(item => [item.path, item.b64]))
      const changed = []
      const removed = []
      for (const [rel, stamp] of textStamps) {
        if (!force && oldText.get(rel) === stamp) continue
        const abs = safeInside(current.root, rel)
        if (!abs) continue
        try {
          const bytes = fs.readFileSync(abs)
          const b64 = encodeBase64(bytes)
          if (seedMap.get(rel) !== b64) changed.push({ path: rel, b64, bytes })
        } catch { /* 正在写入中的文件下一轮再读 */ }
      }
      for (const rel of oldText.keys()) {
        if (!textStamps.has(rel)) removed.push(rel)
      }
      const pdfChanged = [...pdfStamps.keys()].some(rel => oldPdf.get(rel) !== pdfStamps.get(rel)) || [...oldPdf.keys()].some(rel => !pdfStamps.has(rel))
      // 外部直接改 .texcraft/review/*.json（例如脚本/外部编辑器写入）：增量推给会话原地更新。
      let revUpserts = [], revRemoves = []
      if (!entry.reviewDiskBaseline) entry.reviewDiskBaseline = new Map()
      try {
        const diskReview = reviewStore.listRaw(current.root)
        const diskMap = new Map(diskReview.map(item => [item.name, item.text]))
        revUpserts = diskReview.filter(item => entry.reviewDiskBaseline.get(item.name) !== item.text).map(item => ({ name: item.name, text: item.text }))
        revRemoves = [...entry.reviewDiskBaseline.keys()].filter(name => !diskMap.has(name))
        entry.reviewDiskBaseline = diskMap
        if (entry.seed) entry.seed.review = diskReview
      } catch { /* ignore */ }
      entry.textStamps = textStamps
      entry.pdfStamps = pdfStamps
      if (revUpserts.length || revRemoves.length) this.sendReviewToPage(entry, { upserts: revUpserts, removes: revRemoves, touchBaseline: false })
      if (!changed.length && !removed.length && !pdfChanged) return Boolean(revUpserts.length || revRemoves.length)

      // 更新 seed 的文件快照（文本 + 变化了的 PDF），下次重载或 seedPayload 直接拿到最新内容。
      if (entry.seed && Array.isArray(entry.seed.files)) {
        const remSet = new Set(removed)
        entry.seed.files = entry.seed.files.filter(item => !remSet.has(item.path))
        for (const item of changed) {
          const found = entry.seed.files.find(file => file.path === item.path)
          if (found) found.b64 = item.b64
          else entry.seed.files.push({ path: item.path, b64: item.b64 })
        }
        for (const pdfRel of pdfStamps.keys()) {
          if (oldPdf.get(pdfRel) === pdfStamps.get(pdfRel)) continue
          const abs = safeInside(current.root, pdfRel)
          try {
            if (abs && fs.existsSync(abs)) {
              const b64 = encodeBase64(fs.readFileSync(abs))
              const found = entry.seed.files.find(file => file.path === pdfRel)
              if (found) found.b64 = b64
              else entry.seed.files.push({ path: pdfRel, b64 })
            }
          } catch { /* 忽略 */ }
        }
      }
      const payload = { root: current.root, changed: changed.map(item => ({ path: item.path, b64: item.b64 })), removed, rebuild: changed.length > 0 }
      if (entry.contents && !entry.contents.isDestroyed()) entry.contents.send('texcraft:external', payload)
      return true
    } catch {
      return false
    } finally {
      entry.externalChecking = false
    }
  }

  ensureDiskWatch() {
    if (this.diskTimer) return
    this.diskTimer = setInterval(() => { void this.checkExternalDisk(this.entry) }, 1500)
    if (typeof this.diskTimer.unref === 'function') this.diskTimer.unref()
  }

  writeFilesFor(sender, snapshot) {
    return this.writeFiles(this.entryForSender(sender), snapshot)
  }

  async compileFor(sender, job) {
    return this.compile(this.entryForSender(sender), job)
  }

  // 编译状态给渲染层用（左侧 LaTeX tab 图标的花瓣编译动画）：compiling → done / error。
  emitCompile(entry, status, projectId) {
    const window = this.getMainWindow()
    const pid = Number(projectId || entry?.current?.bongProjectId || 0)
    if (!window || window.isDestroyed() || !pid) return
    try { window.webContents.send('texcraft:compile-status', { projectId: pid, status: String(status || '') }) } catch { /* ignore */ }
  }

  // 按 outDir 串行执行本机 latexmk 编译：防止自动编译与手动编译并发写同一个外部构建目录。
  runLocalCompile(root, mainAbs) {
    const realRoot = this.realPathOf(root) || root
    const outDir = path.join(this.dataDir, 'latex-builds', crypto.createHash('sha256').update(`${realRoot}\0${path.relative(realRoot, mainAbs)}`).digest('hex').slice(0, 24))
    const prev = this.localCompileChains.get(outDir) || Promise.resolve()
    const run = prev.catch(() => {}).then(() => runLatexmkBuild({ root: realRoot, mainAbs, outDir }))
    this.localCompileChains.set(outDir, run.catch(() => {}))
    return run
  }

  async compile(entry, job = {}) {
    const current = entry?.current
    if (!current) return { ok: false, error: '未找到该项目的 LaTeX 编辑器' }
    this.emitCompile(entry, 'compiling', current.bongProjectId)
    const names = Array.isArray(job.names) ? job.names : []
    const contents = Array.isArray(job.contents) ? job.contents : []
    try {
      // 编译只把编辑器相对磁盘基线真正改过的文件写盘：磁盘上刚由外部（Overleaf/AI/git）更新的文件不被旧快照盖回。
      const seedB64 = new Map((entry.seed?.files || []).map(item => [item.path, item.b64]))
      const dirtyPaths = []
      for (let index = 0; index < names.length; index++) {
        const rel = String(names[index] || '').replace(/\\/g, '/')
        const b64 = encodeBase64(Buffer.isBuffer(contents[index]) ? contents[index] : decodeBase64(contents[index]))
        if (seedB64.get(rel) !== b64) dirtyPaths.push(rel)
      }
      await this.writeFiles(entry, { names, contents, changedPaths: dirtyPaths })
      const mainRelative = job.dir ? `${job.dir}/${job.main}` : job.main
      const mainAbs = safeInside(current.root, mainRelative) || safeInside(current.root, current.main)
      if (!mainAbs || !fs.existsSync(mainAbs)) throw new Error('找不到主文档')

      const built = await this.runLocalCompile(current.root, mainAbs)
      // 本机没有 MacTeX / TeX Live：交回页面 bootstrap，由 TeXCraft 自带 retex WASM 引擎兜底编译（同样不建 Git、不写 Papilot 缓存）。
      if (built.code === 'NO_TEXLIVE') {
        this.emitCompile(entry, 'idle', current.bongProjectId)
        return { ok: false, code: 'NO_TEXLIVE', error: built.error || '未检测到本机 LaTeX 环境' }
      }
      if (!built.ok) throw new Error(built.error || '编译失败')

      const builtMainRel = path.relative(current.root, mainAbs).split(path.sep).join('/')
      current.main = builtMainRel || current.main
      // 成功时把 PDF 写到主文档旁并登记为编译产物，防止 IndexedDB 旧快照回写覆盖；中间文件全部留在外部 outDir。
      if (built.status === 'ready' && built.pdf) {
        const bytes = Buffer.from(built.pdf, 'base64')
        const pdfRel = `${(builtMainRel || 'main.tex').replace(/\.[^./]+$/, '')}.pdf`
        const pdfTarget = safeInside(current.root, pdfRel)
        if (pdfTarget && bytes.length) {
          fs.mkdirSync(path.dirname(pdfTarget), { recursive: true })
          fs.writeFileSync(pdfTarget, bytes)
          if (!entry.compiledPdfs) entry.compiledPdfs = new Map()
          entry.compiledPdfs.set(pdfRel, bytes)
          if (entry.seed && Array.isArray(entry.seed.files)) {
            const b64 = encodeBase64(bytes)
            const found = entry.seed.files.find(item => item.path === pdfRel)
            if (found) found.b64 = b64
            else entry.seed.files.push({ path: pdfRel, b64 })
          }
          this.refreshDiskStamps(entry)
        }
      }
      const status = built.status || (built.pdf ? 'ready' : 'failed')
      const log = built.log || ''
      const problems = Array.isArray(built.problems) ? built.problems : []
      const missing = []
      const text = `${log}\n${problems.map(item => item?.message || '').join('\n')}`
      for (const match of text.matchAll(/File `([^`']+?\.(?:sty|cls|def|cfg|clo|fd|bbl))' not found/g)) {
        const file = match[1]
        const base = file.split('/').pop().replace(/\.(sty|cls|def|cfg|clo|fd|bbl)$/i, '')
        if (base && !missing.includes(base)) missing.push(base)
      }
      this.missingPackagesList = missing
      this.missingPackagesAt = Date.now()
      this.missingPackagesLog = String(log || '').slice(-4000)
      const pages = built.pages || 0
      const seconds = built.seconds || 0
      entry.lastBuild = { projectId: current.bongProjectId, root: current.root, at: Date.now(), main: current.main, status, pages, seconds, problems, log }
      this.lastBuilds.set(current.root, entry.lastBuild)
      this.emitCompile(entry, status === 'ready' ? 'done' : 'error', current.bongProjectId)
      return {
        ok: true,
        status,
        pdf: built.pdf || null,
        synctex: built.synctex || '',
        aux: built.aux || '',
        output: built.output || log,
        log,
        seconds,
        pages,
        problems
      }
    } catch (failure) {
      const message = String(failure?.message || failure || '编译失败')
      entry.lastBuild = { projectId: current.bongProjectId, root: current.root, at: Date.now(), main: current.main, status: 'failed', pages: 0, seconds: 0, problems: [], log: message }
      this.lastBuilds.set(current.root, entry.lastBuild)
      this.emitCompile(entry, 'error', current.bongProjectId)
      return { ok: false, error: message }
    }
  }

  bridgeCall(request = {}) {
    return this.handleBridge(request).catch(error => ({ ok: false, error: String(error?.message || error || 'LaTeX 操作失败') }))
  }

  // MCP / 外部桥接调用的目标目录解析。
  // 优先级：显式 params.root > 绝对 params.path 所在的最具体已知目录 > 会话 params.cwd（属于本项目时）> 项目自身的
  // 固定目录 / Overleaf 目录 / 含 .tex 的来源目录。只有调用方完全没给 projectId/root/path/cwd 时才回退共享编辑器，
  // 绝不因为共享编辑器被别的页面或会话切走（例如切到 git 仓库根目录）而串台。
  async resolveTargetForBridge(method, params = {}) {
    const entry = this.activeEntry()
    const cur = entry?.current
    let projectId = Number(params?.projectId) || 0
    if (!Number.isSafeInteger(projectId) || projectId <= 0) projectId = 0

    const cwdHint = params?.cwd ? resolveRealTarget(String(params.cwd)) : ''
    const rawPathParam = String(params?.path || '')
    const absPathParam = path.isAbsolute(rawPathParam) ? resolveRealTarget(rawPathParam) : ''
    const rawRootParam = String(params?.root || '')
    const requestedRoot = rawRootParam
      ? (path.isAbsolute(rawRootParam) ? path.resolve(rawRootParam) : path.resolve(cwdHint || process.cwd(), rawRootParam))
      : ''

    if (!projectId && this.findProjectByPath) {
      const hint = requestedRoot || absPathParam || cwdHint
      if (hint) {
        try { projectId = Number(this.findProjectByPath(hint)?.projectId) || 0 } catch { projectId = 0 }
      }
    }

    const hasOwnHint = Boolean(requestedRoot || absPathParam || cwdHint || projectId)
    const overleafRoot = projectId ? await this.overleafRootForProject(projectId).catch(() => '') : ''
    let sources = []
    try { sources = projectId ? (this.listProjectFolders(projectId) || []).filter(item => item?.root) : [] } catch { sources = [] }
    const pinned = []
    if (projectId) {
      try { for (const item of this.pinnedFolders(projectId) || []) pinned.push(item) } catch { /* ignore */ }
    }
    const papilot = this.getPapilot?.() || null
    let papProjects = []
    if (papilot) {
      try { papProjects = (await papilot.readState())?.projects || [] } catch { papProjects = [] }
    }
    // 该项目上次实际打开/编译的 LaTeX 根（papilot/bong-projects.json 按 bong:<projectId> 记录），
    // 对「来源挂在仓库根、主稿在子目录」的项目能直接命中主稿目录，而不是外层仓库根。
    let mappedRoot = ''
    if (projectId && papilot && typeof papilot.readMapping === 'function') {
      try {
        const mapped = papilot.readMapping()?.[`bong:${projectId}`]?.root
        const real = mapped && fs.existsSync(mapped) ? realPathOfPath(mapped) : ''
        if (real && (sources.length === 0 || sources.some(s => isInsideDir(s.root, real)) || (overleafRoot && this.realPathOf(overleafRoot) === real))) mappedRoot = real
      } catch { mappedRoot = '' }
    }
    const papSubRoots = []
    for (const proj of papProjects) {
      if (!proj?.path || !fs.existsSync(proj.path)) continue
      if (sources.some(s => isInsideDir(s.root, proj.path))) {
        const real = realPathOfPath(proj.path)
        if (!papSubRoots.includes(real)) papSubRoots.push(real)
      }
    }

    const realCurRoot = cur?.root ? this.realPathOf(cur.root) : ''
    const curInSources = Boolean(realCurRoot && (
      sources.some(s => isInsideDir(s.root, realCurRoot)) ||
      (overleafRoot && this.realPathOf(overleafRoot) === realCurRoot)
    ))
    const curBelongsToProject = Boolean(realCurRoot && projectId && Number(cur?.bongProjectId) === projectId && curInSources)

    // 已知属于本项目的候选根目录（用于把绝对 path / cwd 映射到最具体的 LaTeX 根，而不是外层仓库根）。
    const candidateRoots = []
    const addCandidate = value => {
      if (!value) return
      const real = realPathOfPath(value)
      if (!real || candidateRoots.includes(real)) return
      candidateRoots.push(real)
    }
    if (cwdHint) addCandidate(cwdHint)
    if (mappedRoot) addCandidate(mappedRoot)
    for (const item of pinned) addCandidate(item)
    for (const item of papSubRoots) addCandidate(item)
    if (overleafRoot) addCandidate(overleafRoot)
    for (const item of sources) addCandidate(item.root)
    if (curBelongsToProject) addCandidate(realCurRoot)

    const cwdRelevant = Boolean(cwdHint && (!projectId || sources.length === 0 || sources.some(s => isInsideDir(s.root, cwdHint))))

    let root = ''
    if (requestedRoot) {
      root = realPathOfPath(requestedRoot)
    } else if (absPathParam) {
      const containing = candidateRoots.filter(dir => isInsideDir(dir, absPathParam))
      containing.sort((a, b) => b.length - a.length)
      root = containing[0] || resolveRealTarget(path.dirname(absPathParam))
    } else if (cwdRelevant && (dirHasTex(cwdHint) || pinned.some(item => this.realPathOf(item) === cwdHint))) {
      root = cwdHint
    } else if (projectId) {
      const pinnedExisting = pinned.map(item => realPathOfPath(item)).filter(dir => fs.existsSync(dir))
      const sourceTex = sources.map(s => realPathOfPath(s.root)).filter(dir => fs.existsSync(dir) && dirHasTex(dir))
      // mapping 会被 UI 打开外层目录覆盖，所以只有顶层直接含 .tex 时才采纳；Papilot 子项目根同理过滤并排序保证确定性。
      const mappedTexRoot = mappedRoot && dirHasTex(mappedRoot) ? mappedRoot : ''
      const papTexSubRoots = [...papSubRoots].filter(dir => dirHasTex(dir)).sort()
      if (method.startsWith('overleaf') && overleafRoot) root = this.realPathOf(overleafRoot)
      else if (pinnedExisting.find(dir => dirHasTex(dir))) root = pinnedExisting.find(dir => dirHasTex(dir))
      else if (curBelongsToProject && dirHasTex(realCurRoot)) root = realCurRoot
      else if (mappedTexRoot) root = mappedTexRoot
      else if (sourceTex.length) root = sourceTex[0]
      else if (papTexSubRoots.length) root = papTexSubRoots[0]
      else if (overleafRoot) root = this.realPathOf(overleafRoot)
      else if (pinnedExisting.length) root = pinnedExisting[0]
      else if (sources.length) root = realPathOfPath(sources[0].root)
    }

    if (!root) {
      if (!hasOwnHint && cur?.root) {
        root = realCurRoot || cur.root
        projectId = Number(cur.bongProjectId) || 0
      } else if (!requestedRoot && !absPathParam && cwdHint && fs.existsSync(cwdHint)) {
        root = cwdHint
      }
    }

    let main = '', papilotId = '', localOnly = false
    const boundPapilotId = projectId ? (await this.boundOverleafPapilotId(projectId).catch(() => '')) : ''
    const sameAsCur = Boolean(realCurRoot && root && this.realPathOf(root) === realCurRoot)
    if (root) {
      if (sameAsCur) {
        main = cur.main || ''
        papilotId = cur.papilotId || ''
        localOnly = Boolean(cur.localOnly)
        root = cur.root
      } else {
        root = this.realPathOf(root) || root
        const proj = papProjects.find(item => item?.path && this.realPathOf(item.path) === this.realPathOf(root))
        papilotId = String(proj?.id || '')
        localOnly = Boolean(proj?.localOnly)
        if (papilotId && papilot && typeof papilot.listFiles === 'function') {
          try {
            const files = await papilot.listFiles(papilotId)
            if (files?.document) main = String(files.document)
          } catch { /* ignore */ }
        }
        if (!main && proj?.document) main = String(proj.document)
        if (!main) {
          try { main = detectMain(root, walkProject(root)) || '' } catch { main = '' }
        }
      }
    }
    const name = root ? (path.basename(root) || 'latex') : ''
    return {
      projectId,
      root,
      name,
      main,
      relative: sameAsCur ? String(cur.relative || '') : '',
      papilotId,
      boundPapilotId: boundPapilotId || '',
      localOnly
    }
  }

  // 把桥接参数里的 path（相对 root 或绝对路径）规整为 root 内的相对路径与绝对全路径；越界返回 error。
  bridgeRelativePath(root, rawPath) {
    const raw = String(rawPath || '').trim()
    if (!raw) return { relative: '', full: '', error: '缺少文件路径' }
    if (!path.isAbsolute(raw)) {
      const full = safeInside(root, raw)
      if (!full) return { relative: '', full: '', error: `无效的文件路径：${raw}` }
      const relative = path.relative(root, full).split(path.sep).join('/')
      return { relative, full }
    }
    const rootReal = this.realPathOf(root)
    const full = resolveRealTarget(raw)
    const rel = path.relative(rootReal, full)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return { relative: '', full: '', error: `绝对路径不在目标目录 ${root} 内：${raw}（请改用相对路径，或把 root 设为包含它的目录）` }
    }
    return { relative: rel.split(path.sep).join('/'), full }
  }

  bridgeMainParam(root, rawMain) {
    const raw = String(rawMain || '').trim()
    if (!raw) return ''
    if (!path.isAbsolute(raw)) return raw.replace(/^\/+/, '')
    const info = this.bridgeRelativePath(root, raw)
    return info.error ? '' : info.relative
  }

  async overleafRootForProject(projectId) {
    const papilot = this.getPapilot?.()
    if (!papilot || !projectId) return ''
    try {
      const links = this.overleafLinks()
      let papilotId = ''
      for (const value of Object.values(links || {})) {
        if (Number(value?.projectId) === Number(projectId)) {
          if (value?.papilotId) { papilotId = String(value.papilotId); break }
          papilotId = papilotId || ''
        }
      }
      if (!papilotId) papilotId = await this.boundOverleafPapilotId(projectId).catch(() => '')
      if (!papilotId) return ''
      const state = await papilot.readState()
      const proj = (state?.projects || []).find(item => String(item.id || '') === String(papilotId))
      if (proj?.path && fs.existsSync(proj.path)) return this.realPathOf(proj.path) || String(proj.path)
      // links 里没存 papilotId 或路径没匹配上：按 Overleaf 文件夹名在项目来源下找同步目录。
      await this.refreshOverleafRoots().catch(() => {})
      for (const [, root] of this.overleafRoots || new Map()) {
        const real = this.realPathOf(root)
        for (const src of this.listProjectFolders(projectId) || []) {
          const s = this.realPathOf(src.root)
          if (s && (real === s || real.startsWith(s + path.sep))) {
            const olInfo = await this.overleafSyncForRoot(real)
            if (olInfo?.papilotId === String(papilotId)) return real
          }
        }
      }
    } catch { /* ignore */ }
    return ''
  }

  async overleafSyncForRoot(root, force = false) {
    if (!root) return null
    if (force || !this.overleafRootsAt || Date.now() - this.overleafRootsAt > 5000) {
      this.overleafRootsAt = Date.now()
      await this.refreshOverleafRoots().catch(() => {})
    }
    const real = this.realPathOf(root)
    const papilotId = this.overleafRootToPapilotId.get(real) || ''
    const sync = this.overleafRootSync.get(real) || null
    return papilotId && sync ? { papilotId, sync, root: this.overleafRoots.get(real) || root, overleafId: sync.overleafId } : null
  }

  // 目标文件夹对应的已关联 Overleaf 的 Papilot projectId（syncs[].projectId）。未关联返回 ''。
  async overleafPapilotIdForTarget(target, { allowBoundFallback = true } = {}) {
    const info = await this.overleafSyncForRoot(target.root)
    if (info?.papilotId) return info.papilotId
    const papilot = this.getPapilot?.()
    if (!papilot) return ''
    try {
      const state = await papilot.overleafState()
      const syncs = Array.isArray(state?.syncs) ? state.syncs : []
      if (target.papilotId && syncs.some(item => String(item?.projectId || '') === String(target.papilotId))) return String(target.papilotId)
      if (allowBoundFallback && target.boundPapilotId && syncs.some(item => String(item?.projectId || '') === String(target.boundPapilotId))) return String(target.boundPapilotId)
    } catch { /* ignore */ }
    return ''
  }

  async handleBridge(request = {}) {
    const method = String(request.method || '')
    const params = request.params && typeof request.params === 'object' ? request.params : {}
    const entry = this.activeEntry()
    const cur = entry?.current

    // 包管理与设置不依赖项目根目录。
    if (method === 'texInfo') return { ok: true, ...this.texInfo() }
    if (method === 'missingPkgs') return { ok: true, ...this.missingPackages() }
    if (method === 'installPkg') return this.installPackage(params.name)
    if (method === 'pkgStatus') return { ok: true, ...this.packageStatus() }
    if (method === 'overleafImport') {
      const projectId = Number(params.projectId) || Number(cur?.bongProjectId) || 0
      if (!projectId) return { ok: false, error: '请提供 projectId 以绑定 Overleaf 项目' }
      try {
        const result = await this.overleafImport({ projectId, url: String(params.url || '') })
        return { ok: true, ...result }
      } catch (failure) { return { ok: false, error: String(failure?.message || failure || 'Overleaf 项目导入失败'), ...(failure?.signIn ? { signIn: String(failure.signIn) } : {}) } }
    }

    const target = await this.resolveTargetForBridge(method, params)
    if (method === 'status') {
      const olPid = target.root ? await this.overleafPapilotIdForTarget(target) : ''
      const last = (target.root && this.lastBuilds.get(target.root)) || (cur && target.root === cur.root ? entry.lastBuild : null)
      let overleaf = null
      if (olPid) {
        try {
          const state = await this.getPapilot()?.overleafState()
          const sync = (state?.syncs || []).find(item => String(item?.projectId || '') === String(olPid))
          if (sync) overleaf = { papilotId: olPid, overleafId: sync.overleafId || '', state: sync.state || '', pending: Number(sync.pending) || 0, tracking: Boolean(sync.tracking), conflicts: Array.isArray(sync.conflicts) ? sync.conflicts.length : 0 }
        } catch { /* ignore */ }
      }
      return {
        ok: true,
        open: Boolean(target.root),
        root: target.root || '',
        name: target.name || '',
        main: target.main || '',
        relative: target.relative || '',
        projectId: target.projectId || 0,
        papilotId: target.papilotId || '',
        boundPapilotId: target.boundPapilotId || '',
        editorOpenRoot: cur?.root || '',
        editorShowsThisFolder: Boolean(cur?.root && target.root && this.realPathOf(cur.root) === this.realPathOf(target.root)),
        overleaf,
        lastBuild: last ? { ...last, log: String(last.log || '').slice(-1200) } : null,
        note: cur?.root && target.root && this.realPathOf(cur.root) !== this.realPathOf(target.root)
          ? '以上是你当前对话所属项目的 LaTeX 状态（目录 root）。TeXCraft 编辑器窗口当前打开的是另一个目录（见 editorOpenRoot），不影响本项目读写、编译和审阅。'
          : ''
      }
    }

    if (!target.root || !fs.existsSync(target.root)) return { ok: false, error: '未找到目标项目的 LaTeX 目录：可传 projectId 或 root 参数指定' }
    const papilot = this.getPapilot()
    const sameAsEditor = Boolean(cur?.root && this.realPathOf(cur.root) === this.realPathOf(target.root))
    const papilotCall = async fn => {
      try { return { ok: true, value: await fn() } } catch (error) { return { ok: false, error: String(error?.message || error || 'Overleaf 操作失败'), status: Number(error?.status) || 0, signIn: String(error?.signIn || '') } }
    }

    if (method === 'compile') {
      const mainParam = this.bridgeMainParam(target.root, params.main)
      if (params.main && !mainParam) return { ok: false, root: target.root, error: `主文档路径不在目标目录内：${params.main}` }
      if (sameAsEditor && entry) {
        const data = walkProject(target.root)
        const result = await this.compile(entry, { names: data.map(file => file.path), contents: data.map(file => encodeBase64(file.data)), main: mainParam || target.main })
        if (!result.ok) return { ok: false, error: result.error || '编译失败', root: target.root }
        return {
          ok: true,
          root: target.root,
          status: result.status,
          main: mainParam || target.main || cur?.main || '',
          pages: result.pages || 0,
          seconds: result.seconds,
          problems: result.problems || [],
          log: String(result.log || '').slice(-4000)
        }
      }
      try { return await this.compileHeadless(target, mainParam) } catch (error) { return { ok: false, root: target.root, error: String(error?.message || error || '编译失败') } }
    }
    if (method === 'buildResult') {
      const last = this.lastBuilds.get(target.root) || (sameAsEditor ? entry?.lastBuild : null)
      if (!last) return { ok: true, none: true, root: target.root, projectId: target.projectId, error: '还没有编译结果' }
      return { ok: true, ...last, log: String(last.log || '').slice(-4000) }
    }
    if (method === 'history') {
      if (!entry?.contents || entry.contents.isDestroyed()) return { ok: false, error: 'TeXCraft 页面尚未运行，请先在应用里打开一次 LaTeX 标签页后再读历史版本' }
      const raw = await this.script(entry, `window.__bongVersions ? window.__bongVersions(${JSON.stringify(target.name)}) : "[]"`)
      let versions = []
      try { versions = JSON.parse(raw || '[]') } catch { versions = [] }
      return { ok: true, root: target.root, main: target.main, versions }
    }
    if (method === 'restoreVersion') {
      const id = String(params.id || '')
      if (!id) return { ok: false, error: '缺少版本 id（先用 latex_history 列出）' }
      if (!entry?.contents || entry.contents.isDestroyed()) return { ok: false, error: 'TeXCraft 页面尚未运行，无法读取历史版本' }
      const raw = await this.script(entry, `window.__bongVersionData ? window.__bongVersionData(${JSON.stringify(id)}, ${JSON.stringify(target.name)}) : "null"`)
      let payload = null
      try { payload = JSON.parse(raw || 'null') } catch { payload = null }
      if (!payload || !Array.isArray(payload.files)) return { ok: false, error: `找不到版本 ${id}` }
      let written = 0
      const writtenFiles = []
      for (const file of payload.files) {
        const relative = String(file.path || '').replace(/\\/g, '/')
        const targetPath = safeInside(target.root, relative)
        if (!targetPath) continue
        const bytes = Buffer.from(String(file.b64 || ''), 'base64')
        try {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true })
          fs.writeFileSync(targetPath, bytes)
          written++
          writtenFiles.push({ path: relative, bytes })
        } catch { /* 忽略单个文件写入失败 */ }
      }
      if (sameAsEditor && writtenFiles.length) this.pushFilesToPage(entry, writtenFiles, [])
      this.refreshDiskStampsIfEditor(entry, target.root)
      return { ok: true, id, root: target.root, restoredFiles: written, note: sameAsEditor ? '已把该版本的文件写回磁盘并原地合并进编辑器（未整页重载）' : '已把该版本的文件写回项目目录' }
    }
    if (method === 'sync') {
      // 不再 location.reload：外部磁盘改动通过外部合并原地进编辑器，保留光标/滚动/未保存输入。
      if (sameAsEditor && entry) await this.checkExternalDisk(entry, { force: true })
      return { ok: true, root: target.root, note: sameAsEditor ? '已把磁盘上的最新改动增量同步到编辑器（未整页重载）' : '目标目录未在编辑器窗口打开，磁盘内容已保持最新（未重载编辑器）' }
    }
    if (method === 'overleafStatus') {
      const result = await papilotCall(() => papilot.overleafState())
      const olPid = await this.overleafPapilotIdForTarget(target, { allowBoundFallback: false })
      if (result.ok && result.value && typeof result.value === 'object') {
        result.value = { ...result.value, activePapilotId: olPid || '' }
        result.activePapilotId = olPid || ''
      }
      return result
    }
    if (method === 'overleafProjects') return papilotCall(() => papilot.overleafProjects(String(params.origin || 'https://www.overleaf.com')))
    if (method === 'overleafCompare') {
      const pid = target.papilotId || await this.overleafPapilotIdForTarget(target, { allowBoundFallback: true })
      if (!pid) return { ok: false, error: '目标文件夹尚未关联 Papilot 项目' }
      return papilotCall(() => papilot.overleafCompare(pid, String(params.url || '')))
    }
    if (method === 'overleafLink') {
      if (!target.papilotId) return { ok: false, error: '目标文件夹尚未在 Papilot 中打开，无法直接 link；请用 overleafImport 新建文件夹绑定' }
      const url = String(params.url || '')
      const blocked = this.checkOverleafLinkAllowed(target.papilotId, url)
      if (blocked) return { ok: false, error: blocked.error, code: 'overleaf-bound-elsewhere', boundProjectId: blocked.boundProjectId, boundName: blocked.boundName }
      const result = await papilotCall(() => papilot.overleafLink(target.papilotId, { url, choice: params.choice === 'local' ? 'local' : 'overleaf' }))
      if (result.ok) { this.recordOverleafLink(target.papilotId, url); this.overleafRootsAt = 0 }
      return result
    }
    if (method === 'overleafUnlink') {
      const olPid = await this.overleafPapilotIdForTarget(target, { allowBoundFallback: true }) || target.papilotId
      if (!olPid) return { ok: false, error: '目标文件夹还没有关联 Overleaf' }
      const result = await papilotCall(() => papilot.overleafUnlink(olPid))
      if (result.ok) { this.forgetOverleafLink(olPid); this.overleafRootsAt = 0 }
      return result
    }
    if (method === 'overleafRetry') {
      const olPid = await this.overleafPapilotIdForTarget(target, { allowBoundFallback: true })
      if (!olPid) return { ok: false, error: '目标文件夹还没有关联 Overleaf' }
      return papilotCall(() => papilot.overleafRetry(olPid))
    }
    if (method === 'overleafConflict') {
      const olPid = await this.overleafPapilotIdForTarget(target, { allowBoundFallback: true })
      if (!olPid) return { ok: false, error: '目标文件夹还没有关联 Overleaf' }
      return papilotCall(() => papilot.overleafConflict(olPid, String(params.conflict || ''), String(params.action || 'use-mine')))
    }
    if (method === 'overleafPushReview') {
      const olPid = await this.overleafPapilotIdForTarget(target)
      if (!olPid) return { ok: false, error: '目标文件夹还没有关联 Overleaf 同步（先用 latex_overleaf_link / 绑定 Overleaf）' }
      const r = await this.runOverleafReviewAction({ type: 'push', root: target.root, papilotId: olPid }, target.projectId)
      return { ok: r.ok !== false, value: r.push || r, message: r.message || '', ...(r.error ? { error: r.error } : {}) }
    }
    if (method === 'overleafReviewSync') {
      const olPid = await this.overleafPapilotIdForTarget(target)
      if (!olPid) return { ok: false, error: '目标文件夹还没有关联 Overleaf 同步' }
      return this.runOverleafReviewAction({ type: String(params.type || 'sync'), root: target.root, papilotId: olPid }, target.projectId)
    }
    if (method === 'folders') {
      const pseudo = { ...(entry || {}), current: { ...(cur || {}), bongProjectId: target.projectId, root: target.root, name: target.name } }
      return { ok: true, folders: this.foldersFor(pseudo) }
    }
    if (method === 'files') {
      const files = walkProject(target.root).map(file => ({ path: file.path, size: file.data.length }))
      return { ok: true, root: target.root, main: target.main, files }
    }
    if (method === 'readFile') {
      const info = this.bridgeRelativePath(target.root, params.path)
      let targetPath = info.error ? '' : info.full
      let usedRelative = info.relative
      // AI 有时按会话 cwd 或外层仓库根写相对路径：root 下找不到时，若 cwd 下存在该文件则按 cwd 兜底读取。
      if ((!targetPath || !fs.existsSync(targetPath)) && params.path && !path.isAbsolute(String(params.path)) && params.cwd) {
        const alt = path.resolve(String(params.cwd), String(params.path))
        if (fs.existsSync(alt) && fs.statSync(alt).isFile()) { targetPath = alt; usedRelative = path.relative(target.root, alt).split(path.sep).join('/') }
      }
      if (!targetPath || !fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) return { ok: false, root: target.root, error: info.error || `找不到文件：${params.path || ''}（相对目录 ${target.root}）` }
      if (fs.statSync(targetPath).size > 5 * 1024 * 1024) return { ok: false, error: '文件超过 5MB，无法读取' }
      return { ok: true, root: target.root, path: usedRelative, absolutePath: targetPath, text: fs.readFileSync(targetPath, 'utf8') }
    }
    if (method === 'writeFile') {
      const info = this.bridgeRelativePath(target.root, params.path)
      if (info.error) return { ok: false, error: info.error }
      const relative = info.relative
      const targetPath = info.full
      const bytes = params.base64 ? Buffer.from(String(params.content || ''), 'base64') : Buffer.from(String(params.content ?? ''), 'utf8')
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      fs.writeFileSync(targetPath, bytes)
      // 原地合并进编辑器（通过外部改动通道 file.edit，不 location.reload）。AI 内嵌修改进行中时由其结束时统一推送。
      let pushed = false
      if (sameAsEditor && entry && !entry.aiJob) pushed = this.pushFilesToPage(entry, [{ path: relative, bytes }], [])
      else if (!sameAsEditor && entry) this.refreshDiskStampsIfEditor(entry, target.root)
      return { ok: true, path: relative, absolutePath: targetPath, root: target.root, bytes: bytes.length, note: pushed ? '已写入磁盘并实时合并进编辑器（未整页重载）' : '已写入项目目录' }
    }
    if (method === 'flush') {
      if (sameAsEditor && entry) {
        try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ }
        return { ok: true, note: '已把编辑器里未保存的改动写回磁盘' }
      }
      return { ok: true, note: '目标目录未在编辑器窗口打开，磁盘文件已是最新' }
    }
    if (method === 'overleafPush') {
      return this.pushOverleaf(entry, Number(params.timeoutMs) || 20000, target)
    }
    if (method === 'overleafMerge') return this.mergeOverleaf(entry, String(params.strategy || 'local'), target)
    if (method === 'reviewList') {
      return { ok: true, root: target.root, items: reviewStore.list(target.root), overleafLinked: Boolean(await this.overleafSyncForRoot(target.root)) }
    }
    if (method === 'reviewComment' || method === 'reviewSuggest') {
      const info = this.bridgeRelativePath(target.root, params.path)
      if (info.error) return { ok: false, root: target.root, error: info.error }
      if (sameAsEditor && entry) { try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ } }
      const input = { path: info.relative, start: params.start, end: params.end, text: params.text, author: params.author }
      const result = method === 'reviewComment' ? reviewStore.addComment(target.root, input) : reviewStore.addSuggestion(target.root, input)
      if (result.ok) {
        const name = `${result.id}.json`
        let text = ''
        try { text = fs.readFileSync(path.join(target.root, reviewStore.REVIEW_DIR, name), 'utf8') } catch { text = (reviewStore.listRaw(target.root).find(item => item.name === name) || {}).text || '' }
        if (text && sameAsEditor && entry) this.sendReviewToPage(entry, { upserts: [{ name, text }] })
        const olLinked = Boolean(await this.overleafSyncForRoot(target.root))
        if (olLinked) this.scheduleReviewAutoPush(target.root)
        return {
          ...result,
          root: target.root,
          overleaf: olLinked,
          note: olLinked
            ? '已添加并原地显示到审阅面板（未重载编辑器）；已绑定 Overleaf，几秒内自动推送到 Overleaf'
            : '已添加并原地显示到审阅面板（未重载编辑器）；当前目录未绑定 Overleaf，不会自动同步'
        }
      }
      return result
    }
    if (method === 'openFolder') {
      const requested = String(params.root || '')
      const openRoot = requested ? (path.isAbsolute(requested) ? path.resolve(requested) : path.resolve(target.root, requested)) : target.root
      if (!entry || !cur) return { ok: false, error: 'LaTeX 编辑器尚未打开，请先在应用里打开 LaTeX 标签页' }
      return this.openFolderForEntry(entry, openRoot, target.projectId || cur.bongProjectId)
    }
    return { ok: false, error: `未知的 LaTeX 桥接方法：${method}` }
  }

  refreshDiskStampsIfEditor(entry, root) {
    if (entry?.current?.root && root && this.realPathOf(entry.current.root) === this.realPathOf(root)) this.refreshDiskStamps(entry)
  }

  // 直接把已知磁盘文本变更推给编辑器原地合并（走 bongExternalPoll → file.edit），同时更新 seed 与时间戳，不整页重载。
  pushFilesToPage(entry, changed = [], removed = []) {
    const current = entry?.current
    if (!current?.root || !entry?.contents || entry.contents.isDestroyed()) return false
    const payloadChanged = []
    for (const item of Array.isArray(changed) ? changed : []) {
      const rel = String(item?.path || '').replace(/\\/g, '/')
      if (!rel) continue
      const bytes = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(String(item.b64 || ''), 'base64')
      const b64 = encodeBase64(bytes)
      payloadChanged.push({ path: rel, b64 })
      if (entry.seed && Array.isArray(entry.seed.files)) {
        const found = entry.seed.files.find(file => file.path === rel)
        if (found) found.b64 = b64
        else entry.seed.files.push({ path: rel, b64 })
      }
    }
    const removedList = (Array.isArray(removed) ? removed : []).map(String).filter(Boolean)
    if (entry.seed && Array.isArray(entry.seed.files) && removedList.length) {
      const drop = new Set(removedList)
      entry.seed.files = entry.seed.files.filter(file => !drop.has(file.path))
    }
    this.refreshDiskStamps(entry)
    if (!payloadChanged.length && !removedList.length) return true
    try {
      entry.contents.send('texcraft:external', { root: current.root, changed: payloadChanged, removed: removedList, rebuild: payloadChanged.length > 0 })
      return true
    } catch { return false }
  }

  // 当目标目录不在共享编辑器里时，直接在目标目录磁盘上编译（不碰编辑器、不重载、不切编辑器项目）。
  async compileHeadless(target, mainParam = '') {
    const mainRel = String(mainParam || target.main || '').replace(/^\/+/, '')
    const mainAbs = mainRel ? safeInside(target.root, mainRel) : null
    if (!mainAbs || !fs.existsSync(mainAbs)) throw new Error(`找不到主文档：${mainRel || '未指定'}（目录 ${target.root}）`)
    this.emitCompile(null, 'compiling', target.projectId)
    try {
      const built = await this.runLocalCompile(target.root, mainAbs)
      const finalMain = path.relative(target.root, mainAbs).split(path.sep).join('/') || mainRel
      if (built.code === 'NO_TEXLIVE') {
        this.emitCompile(null, 'error', target.projectId)
        return { ok: false, code: 'NO_TEXLIVE', root: target.root, main: finalMain, error: '未检测到本机 LaTeX（latexmk / MacTeX），无界面调用无法回退 WASM 编译；请在装有 MacTeX 的环境运行或改用编辑器编译' }
      }
      if (!built.ok) throw new Error(built.error || '编译失败')
      if (built.status === 'ready' && built.pdf) {
        try {
          const pdfRel = `${String(finalMain || 'main.tex').replace(/\.[^./]+$/, '')}.pdf`
          const pdfTarget = safeInside(target.root, pdfRel)
          if (pdfTarget) {
            fs.mkdirSync(path.dirname(pdfTarget), { recursive: true })
            fs.writeFileSync(pdfTarget, Buffer.from(built.pdf, 'base64'))
          }
        } catch { /* PDF 写回失败不影响返回编译结果 */ }
      }
      this.refreshDiskStampsIfEditor(this.entry, target.root)
      const status = built.status || 'failed'
      const pages = built.pages || 0
      const seconds = built.seconds || 0
      const problems = Array.isArray(built.problems) ? built.problems : []
      const log = built.log || ''
      const lastBuild = { projectId: target.projectId, root: target.root, at: Date.now(), main: finalMain, status, pages, seconds, problems, log }
      this.lastBuilds.set(target.root, lastBuild)
      this.emitCompile(null, status === 'ready' ? 'done' : 'error', target.projectId)
      return { ok: true, root: target.root, main: finalMain, status, pages, seconds, problems, log: String(log).slice(-4000) }
    } catch (failure) {
      const message = String(failure?.message || failure || '编译失败')
      this.lastBuilds.set(target.root, { projectId: target.projectId, root: target.root, at: Date.now(), main: mainRel, status: 'failed', pages: 0, seconds: 0, problems: [], log: message })
      this.emitCompile(null, 'error', target.projectId)
      throw failure
    }
  }

  script(entry, code) {
    const contents = entry?.contents
    if (!contents || contents.isDestroyed()) throw new Error('TeX 页面尚未就绪')
    return contents.executeJavaScript(code, true)
  }

  // 页面（IndexedDB）回写磁盘：只写增量 changed、只删明确 removed，绝不整目录覆盖，保留宿主刚写入的其他评论文件。
  setReviewsFor(sender, record) {
    const entry = this.entryForSender(sender)
    const current = entry?.current
    if (!current?.root) return { ok: false }
    const isDelta = record && typeof record === 'object' && ('changed' in record || 'removed' in record)
    const changed = isDelta ? (record.changed || {}) : (record || {})
    const removed = isDelta ? (record.removed || []) : []
    const result = reviewStore.writeDelta(current.root, { changed, removed })
    if (!entry.reviewDiskBaseline) entry.reviewDiskBaseline = new Map()
    for (const [name, text] of Object.entries(changed || {})) entry.reviewDiskBaseline.set(String(name), String(text))
    for (const name of Array.isArray(removed) ? removed : []) entry.reviewDiskBaseline.delete(String(name))
    if (entry.seed) entry.seed.review = reviewStore.listRaw(current.root)
    this.scheduleReviewAutoPush(current.root)
    return { ok: true, written: result.written, removed: result.removed }
  }

  setCommentsFor(sender, list) {
    const entry = this.entryForSender(sender)
    const current = entry?.current
    if (!current) return
    current.comments = Array.isArray(list) ? list : []
    const window = this.getMainWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send('texcraft:comments', { projectId: current.bongProjectId, comments: current.comments })
    }
  }

  // 把外部来源的审阅（Overleaf 拉取、MCP 新增）推给 TeXCraft 页面由 review.import 原地进会话（不重载页面）。
  // touchBaseline：同时记录到磁盘基线，避免磁盘监听器把同一份内容再推一次。
  sendReviewToPage(entry, { upserts = [], removes = [], ui, touchBaseline = true } = {}) {
    const target = entry || this.entry
    const current = target?.current
    const ups = (Array.isArray(upserts) ? upserts : []).map(item => ({ name: String(item?.name || ''), text: String(item?.text || '') })).filter(item => item.name && item.text)
    const rem = (Array.isArray(removes) ? removes : []).map(String).filter(Boolean)
    if (!target || !target.contents || target.contents.isDestroyed()) return false
    if (current?.root && touchBaseline) {
      if (!target.reviewDiskBaseline) target.reviewDiskBaseline = new Map()
      for (const item of ups) target.reviewDiskBaseline.set(item.name, item.text)
      for (const name of rem) target.reviewDiskBaseline.delete(name)
    }
    if (current?.root && target.seed && (ups.length || rem.length) && target === this.entry) {
      try { target.seed.review = reviewStore.listRaw(current.root) } catch { /* ignore */ }
    }
    try {
      const msg = {}
      if (ups.length) msg.upserts = ups
      if (rem.length) msg.removes = rem
      if (ui) msg.ui = ui
      target.contents.send('texcraft:reviewState', msg)
      return true
    } catch { return false }
  }

  pushReviewUi(root, uiPatch = {}, sendToPage = true) {
    const prev = this.reviewUiByRoot.get(root) || { linked: false, busy: false, message: '', changes: [] }
    const next = {
      linked: uiPatch.linked !== undefined ? Boolean(uiPatch.linked) : prev.linked,
      busy: uiPatch.busy !== undefined ? Boolean(uiPatch.busy) : prev.busy,
      message: uiPatch.message !== undefined ? String(uiPatch.message || '') : prev.message,
      changes: Array.isArray(uiPatch.changes) ? uiPatch.changes : (Array.isArray(prev.changes) ? prev.changes : [])
    }
    this.reviewUiByRoot.set(root, next)
    if (sendToPage && this.entry?.current?.root && this.realPathOf(this.entry.current.root) === this.realPathOf(root)) {
      this.sendReviewToPage(this.entry, { ui: next })
    }
    const window = this.getMainWindow()
    if (window && !window.isDestroyed()) {
      try { window.webContents.send('texcraft:overleafReviewUi', { root, ui: next }) } catch { /* ignore */ }
    }
    return next
  }

  async refreshReviewUiQuiet(root) {
    if (!root) return
    const papilot = this.getPapilot?.()
    if (!papilot) return
    const info = await this.overleafSyncForRoot(root, true)
    if (!info?.papilotId) {
      this.pushReviewUi(root, { linked: false, busy: false, message: '当前文件夹未绑定 Overleaf：评论和建议只保存在本地（绑定 Overleaf 后可双向同步）。', changes: [] }, false)
      if (this.entry?.current?.root && this.realPathOf(this.entry.current.root) === this.realPathOf(root)) this.sendReviewToPage(this.entry, { ui: this.reviewUiByRoot.get(root) })
      return
    }
    const tc = await papilot.overleafTrackedChanges(info.papilotId, false).catch(() => null)
    const prev = this.reviewUiByRoot.get(root)
    const message = prev?.message || '已连接 Overleaf：本地评论/建议会自动推送，远端评论会自动拉回；也可点上方按钮立即同步。'
    this.pushReviewUi(root, { linked: true, busy: Boolean(prev?.busy), message, changes: tc?.changes || [] })
  }

  // 手动按钮与面板入口统一的 Overleaf 审阅动作：type = sync | push | pull | change。
  async runOverleafReviewAction(input = {}, projectIdHint = 0) {
    const entry = this.entry
    let root = String(input.root || entry?.current?.root || '')
    const papilot = this.getPapilot?.()
    if (!papilot) return { ok: false, error: 'LaTeX 服务尚未就绪' }
    if (!root || !fs.existsSync(root) || (input.papilotId && !input.root && input.papilotId !== entry?.current?.papilotId)) {
      const givenPid = String(input.papilotId || '')
      if (givenPid) {
        try {
          const st = await papilot.readState()
          const proj = (st?.projects || []).find(item => String(item.id || '') === givenPid)
          if (proj?.path) root = String(proj.path)
        } catch { /* ignore */ }
      }
    }
    if (!root || !fs.existsSync(root)) return { ok: false, error: '当前没有可操作的 LaTeX 目录' }

    // 找到目标目录对应的 Overleaf sync（syncs[].projectId 即 Papilot projectId）。
    let olPid = String(input.papilotId || '')
    if (olPid) {
      try {
        const st = await papilot.overleafState()
        if (!(st?.syncs || []).some(item => String(item?.projectId || '') === olPid)) olPid = ''
      } catch { olPid = '' }
    }
    if (!olPid) olPid = await this.overleafPapilotIdForTarget({ root, papilotId: '', boundPapilotId: '' }, { allowBoundFallback: false })
    if (!olPid && projectIdHint) {
      const bound = await this.boundOverleafPapilotId(projectIdHint).catch(() => '')
      if (bound) olPid = await this.overleafPapilotIdForTarget({ root, papilotId: '', boundPapilotId: bound }) || ''
    }
    if (!olPid) {
      const message = '当前文件夹尚未绑定 Overleaf，无法同步评论/建议。请先点击右上角 Overleaf 图标绑定项目。'
      this.pushReviewUi(root, { linked: false, busy: false, message, changes: [] })
      return { ok: false, root, error: message }
    }

    const type = String(input.type || 'sync')
    const prevUi = this.reviewUiByRoot.get(root)
    const changesBefore = Array.isArray(prevUi?.changes) ? prevUi.changes : []

    if (type === 'change') {
      this.pushReviewUi(root, { linked: true, busy: true, changes: changesBefore })
      try {
        const action = input.action === 'reject' ? 'reject' : 'accept'
        const res = await papilot.overleafChangeAction(olPid, { docId: input.docId, changeId: input.changeId, changeIds: input.changeIds, action })
        const tc = await papilot.overleafTrackedChanges(olPid, true).catch(() => null)
        const changes = tc?.changes || res?.changes || []
        const failed = Array.isArray(res?.failed) ? res.failed : []
        const message = failed.length
          ? `${action === 'reject' ? '拒绝' : '接受'}修订失败：${failed[0]?.error || '未知原因'}`
          : (action === 'reject' ? '已拒绝该修订（文档已同步更新）' : '已在 Overleaf 接受该修订')
        this.pushReviewUi(root, { linked: true, busy: false, message, changes })
        return { ok: failed.length === 0, root, changes, message }
      } catch (failure) {
        const message = `操作修订失败：${String(failure?.message || failure || '未知错误')}`
        this.pushReviewUi(root, { linked: true, busy: false, message, changes: changesBefore })
        return { ok: false, root, error: message, message }
      }
    }

    this.pushReviewUi(root, { linked: true, busy: true, changes: changesBefore })
    const currentRoot = entry?.current?.root || ''
    const isCurrentRoot = Boolean(currentRoot && this.realPathOf(currentRoot) === this.realPathOf(root))
    if (isCurrentRoot && entry) {
      try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ }
      await new Promise(resolve => setTimeout(resolve, 300))
    }

    let push = null
    let pull = null
    if (type !== 'pull') push = await papilot.overleafReviewPush(olPid).catch(error => ({ error: String(error?.message || error || '推送失败') }))
    if (type !== 'push') pull = await papilot.overleafReviewPull(olPid).catch(error => ({ error: String(error?.message || error || '拉取失败') }))

    // 合并需要刷新到会话的审阅文件（按文件名去重，pull 的结果在最后以反映合并后的最终磁盘文本）。
    const byName = new Map()
    for (const item of Array.isArray(push?.updated) ? push.updated : []) if (item?.name) byName.set(String(item.name), String(item.text || ''))
    for (const item of Array.isArray(pull?.upserts) ? pull.upserts : []) if (item?.name) byName.set(String(item.name), String(item.text || ''))
    const upserts = [...byName.entries()].map(([name, text]) => ({ name, text }))
    const removes = Array.isArray(pull?.removes) ? pull.removes.map(String) : []
    if (isCurrentRoot && (upserts.length || removes.length)) {
      this.sendReviewToPage(entry, { upserts, removes })
    }

    const tc = await papilot.overleafTrackedChanges(olPid, true).catch(() => null)
    const changes = tc?.changes || []
    const pushedN = push ? Number(push.pushedCount || 0) : 0
    const pulledN = (pull ? Number(pull.pulled || 0) : 0) + (pull ? Number(pull.merged || 0) : 0)
    const errors = []
    if (push?.error) errors.push(String(push.error))
    if (pull?.error) errors.push(String(pull.error))
    for (const c of (push?.comments || [])) if (!c.ok && c.error) errors.push(String(c.error))
    for (const s of (push?.suggestions || [])) if (!s.ok && s.error) errors.push(String(s.error))
    const message = errors.length
      ? `部分同步未完成（${errors[0]}）；本次新推送 ${pushedN} 条，拉取/合并 ${pulledN} 条`
      : `同步完成：新推送 ${pushedN} 条评论/回复/建议，拉取/合并 ${pulledN} 条评论，Overleaf 待处理修订 ${changes.length} 条`
    this.pushReviewUi(root, { linked: true, busy: false, message, changes })
    return { ok: errors.length === 0, root, push, pull, changes, message }
  }

  reviewActionFor(sender, input = {}) {
    const entry = this.entryForSender(sender)
    const root = String(input.root || entry?.current?.root || '')
    return this.runOverleafReviewAction({ ...input, root }, Number(entry?.current?.bongProjectId) || 0)
      .catch(error => ({ ok: false, error: String(error?.message || error || '审阅同步失败') }))
  }

  // 渲染层 Overleaf 面板调用（带 projectId 与可选 papilotId/root）。
  async overleafReviewFromRenderer(projectId, input = {}) {
    const pid = Number(projectId) || Number(this.entry?.current?.bongProjectId) || 0
    let root = String(input.root || '')
    if (!root && input.papilotId) {
      try {
        const state = await this.getPapilot()?.readState()
        const proj = (state?.projects || []).find(item => String(item.id || '') === String(input.papilotId))
        if (proj?.path) root = String(proj.path)
      } catch { /* ignore */ }
    }
    if (!root) root = this.entry?.current?.root || ''
    return this.runOverleafReviewAction({ ...input, root, ...(input.papilotId ? { papilotId: input.papilotId } : {}) }, pid)
      .catch(error => ({ ok: false, error: String(error?.message || error || '审阅同步失败') }))
  }

  overleafTrackedChangesForRenderer(projectId, fresh = false) {
    return (async () => {
      const root = this.entry?.current?.root || ''
      let olPid = await this.overleafPapilotIdForTarget({ root, papilotId: this.entry?.current?.papilotId || '', boundPapilotId: this.entry?.current?.boundPapilotId || '' }, { allowBoundFallback: true })
      if (!olPid && projectId) {
        const info = await this.overleafSyncForRoot(await this.overleafRootForProject(Number(projectId)))
        if (info?.papilotId) olPid = info.papilotId
      }
      if (!olPid) return { ok: true, linked: false, changes: [], root }
      const tc = await this.getPapilot().overleafTrackedChanges(olPid, Boolean(fresh)).catch(error => ({ error: String(error?.message || error) }))
      if (tc?.error) return { ok: false, linked: true, error: tc.error, changes: [] }
      return { ok: true, linked: true, root, ...tc }
    })().catch(error => ({ ok: false, error: String(error?.message || error) }))
  }

  // 本地新建/修改的评论与建议在 Overleaf 绑定目录里自动防抖推送（3.5s），不用用户找按钮。
  scheduleReviewAutoPush(root) {
    if (!root) return
    const prev = this.reviewAutoPushTimers.get(root)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      this.reviewAutoPushTimers.delete(root)
      void this.runAutoReviewPush(root).catch(() => {})
    }, 3500)
    if (typeof timer.unref === 'function') timer.unref()
    this.reviewAutoPushTimers.set(root, timer)
  }

  async runAutoReviewPush(root) {
    const entry = this.entry
    if (entry?.aiJob || this.reviewWatchBusy || this.reviewUiByRoot.get(root)?.busy) {
      this.scheduleReviewAutoPush(root)
      return
    }
    const info = await this.overleafSyncForRoot(root)
    if (!info?.papilotId) return
    this.reviewWatchBusy = true
    try {
      const push = await this.getPapilot().overleafReviewPush(info.papilotId).catch(() => null)
      if (!push) return
      const updated = Array.isArray(push.updated) ? push.updated : []
      const isCurrentRoot = Boolean(entry?.current?.root && this.realPathOf(entry.current.root) === this.realPathOf(root))
      if (updated.length && isCurrentRoot) this.sendReviewToPage(entry, { upserts: updated })
      const pushedN = Number(push.pushedCount || 0)
      if (pushedN > 0) {
        const tc = await this.getPapilot().overleafTrackedChanges(info.papilotId, false).catch(() => null)
        const prev = this.reviewUiByRoot.get(root)
        this.pushReviewUi(root, {
          linked: true,
          busy: false,
          message: `已自动推送到 Overleaf：${pushedN} 条新评论/回复/建议${tc?.changes ? `（Overleaf 修订 ${tc.changes.length} 条）` : ''}`,
          ...(tc?.changes ? { changes: tc.changes } : { changes: prev?.changes || [] })
        })
      }
    } finally {
      this.reviewWatchBusy = false
    }
  }

  // 后台每 12s 检查一次当前打开的 Overleaf 目录：刷新待处理修订列表，远端有新评论时自动拉回审阅面板（原地，不重载）。
  ensureReviewWatch() {
    if (this.reviewWatchTimer) return
    this.reviewWatchTimer = setInterval(() => { void this.tickReviewWatch().catch(() => {}) }, 12_000)
    if (typeof this.reviewWatchTimer.unref === 'function') this.reviewWatchTimer.unref()
  }

  async tickReviewWatch() {
    const entry = this.entry
    const root = entry?.current?.root
    if (!root || entry.aiJob || this.reviewWatchBusy || entry.contents?.isDestroyed?.() || entry.loaded === false) return
    if (this.reviewUiByRoot.get(root)?.busy) return
    const info = await this.overleafSyncForRoot(root)
    if (!info?.papilotId) return
    this.reviewWatchBusy = true
    try {
      const tc = await this.getPapilot().overleafTrackedChanges(info.papilotId, false).catch(() => null)
      const prev = this.reviewUiByRoot.get(root)
      if (tc && JSON.stringify(tc.changes || []) !== JSON.stringify(prev?.changes || [])) {
        this.pushReviewUi(root, { linked: true, busy: false, changes: tc.changes || [] })
      } else if (!prev || !prev.linked) {
        this.pushReviewUi(root, { linked: true })
      }
      // 远端评论拉取：每隔一轮（约 24s）或 reviewRevision 变化时拉一次；空闲时才跑，不打扰正在输入的用户。
      this.reviewPullToggle = !this.reviewPullToggle
      if (this.reviewPullToggle || (tc && tc.reviewRevision !== prev?.lastReviewRevision)) {
        const pull = await this.getPapilot().overleafReviewPull(info.papilotId).catch(() => null)
        if (pull?.upserts?.length || pull?.removes?.length) {
          this.sendReviewToPage(entry, { upserts: pull.upserts || [], removes: pull.removes || [] })
        }
        if (this.reviewUiByRoot.get(root)) this.reviewUiByRoot.get(root).lastReviewRevision = tc?.reviewRevision
      }
    } finally {
      this.reviewWatchBusy = false
    }
  }

  syncFromDisk() {
    return this.syncFromDiskFor(this.activeEntry())
  }

  // 默认增量同步磁盘改动进编辑器（file.edit 原地合并，不 location.reload，保留光标/滚动/未保存输入）。
  // 只有显式 options.reload === true（内部极特殊场景）才走整页刷新。
  async syncFromDiskFor(entry, options = {}) {
    const contents = entry?.contents
    if (!contents || contents.isDestroyed()) return false
    const current = entry?.current
    if (options.reload !== true) {
      if (!current?.root) return true
      if (entry.aiJob) return true
      await this.checkExternalDisk(entry, { force: true })
      return true
    }
    if (!current?.root) { contents.send('texcraft:sync'); return true }
    const skip = (Array.isArray(options.skip) ? options.skip : []).map(item => String(item || '')).filter(Boolean)
    if (options.flush !== false) {
      try { await this.script(entry, `window.bongFlushNow ? window.bongFlushNow(${JSON.stringify(skip)}) : null`) } catch { /* 刷盘失败时以磁盘现有内容为准 */ }
    }
    this.refreshSeed(entry)
    contents.send('texcraft:sync')
    return true
  }

  // 项目快照（entry.seed）从磁盘重新读。
  refreshSeed(entry) {
    const current = entry?.current
    if (!current?.root || !entry.seed) return
    try {
      const data = walkProject(current.root)
      const rawReview = reviewStore.listRaw(current.root)
      entry.seed = {
        ...entry.seed,
        files: data.map(file => ({ path: file.path, b64: encodeBase64(file.data) })),
        review: rawReview
      }
      entry.reviewDiskBaseline = new Map(rawReview.map(item => [item.name, item.text]))
      current.knownFiles = data.map(file => file.path)
    } catch { /* 读失败时保留原快照 */ }
  }

  // 推送改动到 Overleaf：先把编辑器改动写盘并推送审阅（评论线程 + 建议转 tracked change），再等同步清空 pending。
  async pushOverleaf(entry, timeoutMs = 20000, target = null) {
    const current = entry?.current
    const root = target?.root || current?.root || ''
    const projectId = Number(target?.projectId || current?.bongProjectId || 0)
    const papilot = this.getPapilot?.()
    if (!root || !papilot) return { ok: false, error: 'LaTeX 工作区尚未打开' }
    const olPid = target
      ? await this.overleafPapilotIdForTarget(target)
      : await this.overleafPapilotIdForTarget({ root, papilotId: current?.papilotId || '', boundPapilotId: current?.boundPapilotId || '' })
    if (!olPid) return { ok: false, error: '这个目录还没有关联 Overleaf' }

    if (current?.root && this.realPathOf(current.root) === this.realPathOf(root)) {
      try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ }
    }
    // 先把审阅里的评论和建议推到 Overleaf（评论 → 线程；建议 → 真正的 tracked change）。
    let review = null
    try { review = await papilot.overleafReviewPush(olPid) } catch (failure) { review = { error: String(failure?.message || failure) } }
    const updated = Array.isArray(review?.updated) ? review.updated : []
    if (updated.length && current?.root && this.realPathOf(current.root) === this.realPathOf(root)) {
      this.sendReviewToPage(entry, { upserts: updated })
    }
    const withReview = extra => ({ ...extra, ...(review ? { review } : {}) })
    const deadline = Date.now() + Math.max(2000, timeoutMs)
    let sync = null
    while (Date.now() < deadline) {
      try {
        const state = await papilot.overleafState()
        sync = (Array.isArray(state?.syncs) ? state.syncs : []).find(item => String(item.projectId || '') === String(olPid))
        if (!sync) return withReview({ ok: false, error: '这个目录还没有关联 Overleaf', sync: null })
        if (sync.state === 'synced' && !Number(sync.pending)) return withReview({ ok: true, root, projectId, sync })
        if (['signed-out', 'no-access'].includes(sync.state)) return withReview({ ok: false, error: sync.message || 'Overleaf 登录已失效', sync })
      } catch (failure) {
        return withReview({ ok: false, error: String(failure?.message || failure || 'Overleaf 状态读取失败') })
      }
      await new Promise(resolve => setTimeout(resolve, 600))
    }
    return withReview({ ok: Boolean(sync && sync.state === 'synced'), root, projectId, sync, pending: true, note: sync?.state === 'syncing' || Number(sync?.pending) ? '仍在同步中，稍后可用 latex_overleaf_status 再看' : '' })
  }

  async mergeOverleaf(entry, strategy = 'local', target = null) {
    const current = entry?.current
    const root = target?.root || current?.root || ''
    const papilot = this.getPapilot?.()
    if (!root || !papilot) return { ok: false, error: 'LaTeX 工作区尚未打开' }
    const olPid = target
      ? await this.overleafPapilotIdForTarget(target, { allowBoundFallback: true })
      : await this.overleafPapilotIdForTarget({ root, papilotId: current?.papilotId || '', boundPapilotId: current?.boundPapilotId || '' }, { allowBoundFallback: true })
    if (!olPid) return { ok: false, error: '这个目录还没有关联 Overleaf' }
    const action = strategy === 'overleaf' ? 'dismiss' : 'use-mine'
    try {
      const state = await papilot.overleafState()
      const sync = (Array.isArray(state?.syncs) ? state.syncs : []).find(item => String(item.projectId || '') === String(olPid))
      if (!sync) return { ok: false, error: '这个目录还没有关联 Overleaf' }
      const conflicts = Array.isArray(sync.conflicts) ? sync.conflicts : []
      if (!conflicts.length) return { ok: true, resolved: 0, sync }
      for (const conflict of conflicts) {
        await papilot.overleafConflict(olPid, String(conflict.id), action)
      }
      const after = await papilot.overleafState()
      const updated = (Array.isArray(after?.syncs) ? after.syncs : []).find(item => String(item.projectId || '') === String(olPid)) || null
      return { ok: true, resolved: conflicts.length, strategy: action === 'dismiss' ? 'overleaf' : 'local', sync: updated }
    } catch (failure) {
      return { ok: false, error: String(failure?.message || failure || 'Overleaf 合并失败') }
    }
  }

  emitAi(entry, payload) {
    const contents = entry?.contents
    if (!contents || contents.isDestroyed()) return
    // 共用编辑器里显示的是别的项目时，不要把这次 AI 修改的状态推给那个项目的页面。
    if (payload && payload.projectId && Number(entry.current?.bongProjectId) !== Number(payload.projectId)) return
    try { contents.send('texcraft:ai', payload) } catch { /* ignore */ }
  }

  // LaTeX AI 的工作状态只给侧边栏的 LaTeX 图标圆点用（顶部项目标签栏和悬浮小按钮不显示）。
  emitAiStatus(entry, status, projectId) {
    const window = this.getMainWindow()
    const pid = Number(projectId || entry?.current?.bongProjectId || 0)
    if (!window || window.isDestroyed() || !pid) return
    try { window.webContents.send('texcraft:ai-status', { projectId: pid, status: String(status || '') }) } catch { /* ignore */ }
  }

  aiSettings() {
    // The TeXCraft settings page reads this synchronously every frame; refresh the model list in
    // the background so its model select fills in shortly after opening.
    this.refreshAiModels().catch(() => {})
    if (this.aiSettingsCache) return this.aiSettingsCache
    const fallback = { keepSessions: false, thinking: LATEX_AI_DEFAULT_THINKING, model: '' }
    try {
      const file = path.join(app.getPath('userData'), 'latex-ai.json')
      const data = JSON.parse(fs.readFileSync(file, 'utf8') || '{}') || {}
      const thinking = data.thinking === undefined
        ? LATEX_AI_DEFAULT_THINKING
        : (LATEX_AI_THINKING_LEVELS.includes(String(data.thinking)) ? String(data.thinking) : LATEX_AI_DEFAULT_THINKING)
      const model = typeof data.model === 'string' && (data.model === '' || LATEX_AI_MODEL_PATTERN.test(data.model)) ? data.model : ''
      this.aiSettingsCache = { keepSessions: Boolean(data.keepSessions), thinking, model }
      return this.aiSettingsCache
    } catch {
      this.aiSettingsCache = fallback
      return fallback
    }
  }

  setAiSettings(input = {}) {
    const current = this.aiSettings()
    const keepSessions = input?.keepSessions === undefined ? current.keepSessions : Boolean(input.keepSessions)
    const thinking = input?.thinking === undefined
      ? current.thinking
      : (LATEX_AI_THINKING_LEVELS.includes(String(input.thinking)) ? String(input.thinking) : current.thinking)
    const model = input?.model === undefined
      ? current.model
      : (String(input.model) === '' || LATEX_AI_MODEL_PATTERN.test(String(input.model)) ? String(input.model) : current.model)
    this.aiSettingsCache = { keepSessions, thinking, model }
    try {
      fs.writeFileSync(path.join(app.getPath('userData'), 'latex-ai.json'), JSON.stringify({ keepSessions, thinking, model }, null, 2))
    } catch { /* ignore */ }
    return this.aiSettingsCache
  }

  // The OpenCode kernel's model list for the LaTeX AI settings page (cached; refreshed at most
  // every few seconds while the settings are being shown).
  async refreshAiModels(force = false) {
    const kernel = this.getKernel?.()
    if (!kernel || typeof kernel.listModels !== 'function') return this.aiModels
    if (this.aiModelsPending) return this.aiModelsPending
    if (!force && this.aiModelsAt && Date.now() - this.aiModelsAt < 4000) return this.aiModels
    this.aiModelsPending = Promise.resolve()
      .then(() => kernel.listModels())
      .then(list => {
        this.aiModels = (Array.isArray(list) ? list : [])
          .filter(item => item?.model)
          .map(item => ({
            model: String(item.model),
            label: item.display_name && item.provider_name ? `${item.display_name} · ${item.provider_name}` : String(item.display_name || item.model)
          }))
        this.aiModelsAt = Date.now()
        return this.aiModels
      })
      .catch(() => this.aiModels)
      .finally(() => { this.aiModelsPending = null })
    return this.aiModelsPending
  }

  // AI 修改的会话默认不进 AI 对话列表：用 metadata.bongproject.side 让内核把它当作隐藏会话，
  // 本轮结束后再删除；用户在对话设置里打开「保留」才让它正常显示。所有项目共用同一个 OpenCode 内核。
  async ensureAiSession(kernel, current, settings) {
    const keep = Boolean(settings?.keepSessions)
    const thinking = String(settings?.thinking || '')
    const model = String(settings?.model || '')
    const rootKey = current.root
    const key = `${rootKey}\nreadonly-selection-v1`
    const applyReadonly = async sessionId => {
      try {
        await kernel.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { body: { permissions: LATEX_AI_READONLY_PERMISSIONS } })
      } catch { /* 即使 PATCH 失败，后续也有 prompt 约束，且不再按磁盘 diff 应用 */ }
      try { kernel.setPermissionMode?.(sessionId, 'manual') } catch { /* ignore */ }
    }
    const cached = this.aiSessions.get(key)
    if (cached && cached.keep === keep && cached.model === model && cached.thinking === thinking) {
      const existing = await kernel.getSession(cached.id).catch(() => null)
      if (existing?.id) {
        await applyReadonly(cached.id)
        return cached.id
      }
      this.aiSessions.delete(key)
    } else if (cached) {
      this.aiSessions.delete(key)
      this.dropAiSession(cached.id)
    }
    // bongproject.latex 让渲染层不把 LaTeX AI 的工作/完成状态算进项目运行指示（顶部标签栏、
    // 悬浮小按钮）；默认再用 side 让会话不出现在 AI 对话列表。
    const input = {
      cwd: rootKey,
      projectId: current.bongProjectId,
      title: 'LaTeX AI 修改',
      agentConfig: { permission_mode: 'auto', ...(thinking ? { thinking } : {}), ...(model ? { model } : {}) },
      metadata: { bongproject: { ...(keep ? {} : { side: true }), latex: true } }
    }
    const session = await kernel.createSession(input)
    if (!session?.id) throw new Error('OpenCode 没有返回新会话')
    await applyReadonly(session.id)
    if (!keep) this.markHidden(kernel, session.id)
    this.aiSessions.set(key, { id: session.id, keep, thinking, model })
    return session.id
  }

  // 让内核的缓存里带上隐藏标记：新建/删除会话的全局事件都不会发到渲染层，AI 对话列表也不会
  // 因为这次删除弹提示或刷新出已删除的对话。
  markHidden(kernel, sessionId) {
    try {
      const cache = kernel?.sessionCache
      const cached = cache?.get?.(String(sessionId || ''))
      if (cached) cached.metadata = { ...(cached.metadata || {}), bongproject: { ...(cached.metadata?.bongproject || {}), side: true } }
    } catch { /* ignore */ }
  }

  async aiEditFor(sender, job = {}) {
    return this.aiEdit(this.entryForSender(sender), job)
  }

  async aiAbortFor(sender) {
    return this.aiAbort(this.entryForSender(sender))
  }

  async aiEdit(entry, job = {}) {
    if (job && job.action === 'stop') { await this.aiAbort(entry); return { ok: true } }
    const current = entry?.current
    if (!current) return { ok: false, error: 'LaTeX 项目尚未打开' }
    const kernel = this.getKernel?.()
    if (!kernel) return { ok: false, error: 'OpenCode 内核尚未就绪' }
    const id = String(job?.id || '')
    const instruction = String(job?.instruction || '').trim()
    if (!id || !instruction) return { ok: false, error: '缺少修改说明' }
    if (entry.aiJob) await this.aiAbort(entry)
    const targetPath = String(job?.path || '').replace(/\\/g, '/').replace(/^\.\//, '')
    const openPath = targetPath && safeInside(current.root, targetPath) ? targetPath : (current.relative || current.main)
    const prompt = buildAiPrompt({
      relative: openPath,
      text: String(job.text || ''),
      beforeContext: String(job.beforeContext || ''),
      afterContext: String(job.afterContext || ''),
      instruction
    })
    const promptId = `msg_${require('node:crypto').randomUUID().replace(/-/g, '')}`
    const settings = this.aiSettings()
    const keep = settings.keepSessions
    const ai = { entry, id, projectId: current.bongProjectId, root: current.root, openPath, sessionId: '', promptId, text: '', textItemId: '', lastFrameAt: Date.now(), stallTimer: null, error: '', keep, before: null, progress: new LatexAiProgress(current.root) }
    entry.aiJob = ai
    this.lastAiJob = ai
    try {
      ai.sessionId = await this.ensureAiSession(kernel, current, settings)
      if (entry.aiJob !== ai) return { ok: false, error: 'AI 任务已被取消' }
      ai.stallTimer = setInterval(() => {
        if (entry.aiJob !== ai) { clearInterval(ai.stallTimer); ai.stallTimer = null; return }
        if (Date.now() - ai.lastFrameAt < LATEX_AI_STALL_MS) return
        entry.aiJob = null
        if (this.lastAiJob === ai) this.lastAiJob = null
        clearInterval(ai.stallTimer)
        ai.stallTimer = null
        try { this.getKernel?.()?.abortPrompt(ai.sessionId, ai.promptId || '').catch(() => {}) } catch { /* ignore */ }
        const message = 'AI 长时间无响应（可能内核连接中断），已停止并还原选中原文'
        ai.progress.finish('error', message)
        this.emitAi(entry, { ...this.aiJobPayload(ai, 'error'), error: message })
        this.emitAiStatus(entry, 'idle', ai.projectId)
        if (!ai.keep) this.dropAiSession(ai.sessionId)
      }, 10_000)
      if (typeof ai.stallTimer.unref === 'function') ai.stallTimer.unref()
      this.emitAi(entry, this.aiJobPayload(ai, 'running'))
      this.emitAiStatus(entry, 'running', current.bongProjectId)
      await kernel.subscribe(ai.sessionId, ['main'])
      const result = await kernel.submitPrompt(ai.sessionId, { content: [{ type: 'text', text: prompt }], promptId })
      if (entry.aiJob === ai && result?.prompt_id) ai.promptId = result.prompt_id
      return { ok: true, id }
    } catch (failure) {
      if (ai.stallTimer) { clearInterval(ai.stallTimer); ai.stallTimer = null }
      if (entry.aiJob === ai) entry.aiJob = null
      if (this.lastAiJob === ai) this.lastAiJob = null
      const message = String(failure?.message || failure || 'AI 请求失败')
      ai.progress.finish('error', message)
      this.emitAi(entry, { ...this.aiJobPayload(ai, 'error'), error: message })
      this.emitAiStatus(entry, 'idle', current.bongProjectId)
      return { ok: false, error: message }
    }
  }

  aiJobPayload(job, status, extra = {}) {
    return {
      id: job.id,
      status,
      text: job.text,
      projectId: job.projectId,
      ...(job.progress ? job.progress.snapshot() : {}),
      ...extra
    }
  }

  async aiAbort(entry) {
    const ai = entry?.aiJob
    if (!entry) return { ok: true }
    entry.aiJob = null
    if (!ai) return { ok: true }
    if (this.lastAiJob === ai) this.lastAiJob = null
    if (ai.stallTimer) { clearInterval(ai.stallTimer); ai.stallTimer = null }
    ai.progress?.finish('stopped')
    try { await this.getKernel?.()?.abortPrompt(ai.sessionId, ai.promptId || '') } catch { /* ignore */ }
    this.emitAi(entry, this.aiJobPayload(ai, 'stopped'))
    this.emitAiStatus(entry, 'idle', ai.projectId)
    return { ok: true }
  }

  handleKernelEvent(sessionId, frame) {
    if (!sessionId || !frame) return
    const job = [this.entry?.aiJob, this.lastAiJob].find(item => item && item.sessionId === sessionId)
    if (!job) return
    const entry = job.entry || this.entry
    job.lastFrameAt = Date.now()
    if (frame.type === 'item.delta' && frame.item_type === 'assistant_message' && typeof frame.delta === 'string') {
      // 只保留最新一段 assistant 正文：若模型先输出了过程说明再调用只读工具，最终答案在它自己的 text 块里。
      const itemId = String(frame.item_id || '')
      if (itemId && itemId !== job.textItemId) {
        if (job.textItemId) job.text = ''
        job.textItemId = itemId
      }
      job.text += frame.delta
      job.progress?.onFrame(frame)
      this.emitAi(entry, this.aiJobPayload(job, 'running'))
      return
    }
    if (frame.type === 'item.ended' && frame.item?.type === 'assistant_message' && typeof frame.item.text === 'string') {
      const itemId = String(frame.item_id || '')
      if (!itemId || !job.textItemId || itemId === job.textItemId) {
        job.text = String(frame.item.text)
        if (itemId) job.textItemId = itemId
        this.emitAi(entry, this.aiJobPayload(job, 'running'))
      }
      job.progress?.onFrame(frame)
      return
    }
    if (frame.type === 'notice' && frame.level === 'error') {
      job.error = String(frame.detail || frame.title || '')
      job.progress?.onFrame(frame)
      return
    }
    const ended = frame.type === 'turn.ended' || (frame.type === 'session' && frame.turn_ended)
    if (!ended) {
      if (job.progress?.onFrame(frame)) this.emitAi(entry, this.aiJobPayload(job, 'running'))
      return
    }
    const outcome = String(frame.turn?.outcome || frame.outcome || frame.session?.last_turn_outcome || 'completed')
    if (entry.aiJob === job) entry.aiJob = null
    if (this.lastAiJob === job) this.lastAiJob = null
    if (job.stallTimer) { clearInterval(job.stallTimer); job.stallTimer = null }
    if (outcome === 'completed' || outcome === 'success' || outcome === 'succeeded') {
      job.progress?.finish('done')
      this.emitAi(entry, this.aiJobPayload(job, 'done'))
      this.emitAiStatus(entry, 'done', job.projectId)
      // TeXCraft 收到 done 后把流式替换的最终文本写进编辑器会话并 project.write 到 IndexedDB；
      // 这里延迟把编辑器快照刷回磁盘（并同步 seed/时间戳），让磁盘上的 .tex 也拿到替换结果，全程不重载页面。
      const contents = entry.contents
      setTimeout(() => {
        if (!contents || contents.isDestroyed() || entry.aiJob) return
        if (Number(entry.current?.bongProjectId) !== Number(job.projectId)) return
        this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null').catch(() => {})
      }, 1800)
      if (!job.keep) this.dropAiSession(job.sessionId)
    } else {
      const message = job.error || (outcome === 'interrupted'
        ? 'AI 本轮被中断（内核重启或连接断开），未替换选区，原文已还原'
        : outcome === 'failed' ? 'AI 修改失败，未替换选区，原文已还原' : `OpenCode 未完成（${outcome}），原文已还原`)
      job.progress?.finish('error', message)
      this.emitAi(entry, { ...this.aiJobPayload(job, 'error'), error: message })
      this.emitAiStatus(entry, 'idle', job.projectId)
      if (!job.keep) this.dropAiSession(job.sessionId)
    }
  }

  dropAiSession(sessionId) {
    const kernel = this.getKernel?.()
    if (!kernel || !sessionId) return
    for (const [key, item] of [...this.aiSessions.entries()]) {
      if (item?.id === sessionId) this.aiSessions.delete(key)
    }
    this.markHidden(kernel, sessionId)
    setTimeout(() => {
      this.markHidden(kernel, sessionId)
      kernel.deleteSession(sessionId).catch(() => {})
    }, 600)
  }

  // ── Overleaf 账号设置（TeXCraft 设置页「Overleaf」与 Overleaf 视图共用）────────────────
  overleafSettings() {
    this.refreshOverleafSettings().catch(() => {})
    const account = this.overleaf.account
    return {
      signedIn: Boolean(account?.email),
      email: account?.email || '',
      origin: account?.origin || '',
      busy: this.overleaf.busy,
      error: this.overleaf.error,
      loginOpen: Boolean(this.overleaf.loginWindow && !this.overleaf.loginWindow.isDestroyed())
    }
  }

  // `force`: drop the cache and any fetch already in flight, then wait for a fresh answer (after
  // sign-in or sign-out a stale cache would make the UI miss the change).
  async refreshOverleafSettings(force = false) {
    if (!force) {
      if (this.overleaf.pending) return this.overleaf.account
      if (this.overleaf.at && Date.now() - this.overleaf.at < 2500) return this.overleaf.account
    }
    const papilot = this.getPapilot?.()
    if (!papilot) return this.overleaf.account
    const serial = (this.overleaf.serial = (this.overleaf.serial || 0) + 1)
    if (force) this.overleaf.at = 0
    const run = Promise.resolve()
      .then(() => papilot.overleafState())
      .then(state => {
        if (serial !== this.overleaf.serial) return this.overleaf.account
        const accounts = Array.isArray(state?.accounts) ? state.accounts : []
        const account = accounts[0] || null
        this.overleaf.account = account ? { email: String(account.email || ''), origin: String(account.origin || OVERLEAF_ORIGIN) } : null
        this.overleaf.at = Date.now()
        return this.overleaf.account
      })
      .catch(() => this.overleaf.account)
      .finally(() => { if (this.overleaf.pending === run) this.overleaf.pending = null })
    this.overleaf.pending = run
    return run
  }

  async overleafCookies() {
    for (const partition of ['persist:workbench-browser', OVERLEAF_LOGIN_PARTITION]) {
      try {
        const list = await session.fromPartition(partition).cookies.get({ url: `${OVERLEAF_ORIGIN}/` })
        const jar = (list || []).filter(cookie => OVERLEAF_COOKIE_NAMES.test(cookie.name) && cookie.value)
          .map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
        if (jar) return { cookies: jar, source: partition === OVERLEAF_LOGIN_PARTITION ? 'app-login' : 'app-browser' }
      } catch { /* 该分区还没有会话时跳过 */ }
    }
    return { cookies: '', source: '' }
  }

  startOverleafLogin() {
    const existing = this.overleaf.loginWindow
    if (existing && !existing.isDestroyed()) { existing.focus(); return { ok: true } }
    this.overleaf.error = ''
    this.overleaf.busy = 'login'
    const win = new BrowserWindow({
      width: 1080,
      height: 780,
      title: '登录 Overleaf',
      autoHideMenuBar: true,
      webPreferences: { partition: OVERLEAF_LOGIN_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true }
    })
    this.overleaf.loginWindow = win
    win.loadURL(`${OVERLEAF_ORIGIN}/login`).catch(() => {})
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\/(www\.)?overleaf\.com\//i.test(url)) return { action: 'allow' }
      try { shell.openExternal(url) } catch { /* ignore */ }
      return { action: 'deny' }
    })
    // 登录页在登录成功后写入会话 Cookie：看到它就去 Papilot 登录并关掉窗口。
    this.overleaf.loginPoll = setInterval(async () => {
      if (!this.overleaf.loginWindow || this.overleaf.loginWindow.isDestroyed()) {
        this.stopOverleafLoginPoll()
        return
      }
      const found = await this.overleafCookies()
      if (!found.cookies) return
      this.stopOverleafLoginPoll()
      this.overleaf.busy = 'signing-in'
      try {
        const papilot = this.getPapilot?.()
        if (!papilot) throw new Error('Overleaf 服务尚未就绪')
        await papilot.overleafSignIn({ origin: OVERLEAF_ORIGIN, cookies: found.cookies })
        this.overleaf.error = ''
        await this.refreshOverleafSettings(true)
        const close = this.overleaf.loginWindow
        if (close && !close.isDestroyed()) close.close()
        this.overleafChanged()
      } catch (failure) {
        this.overleaf.error = String(failure?.message || failure || 'Overleaf 登录失败')
      } finally {
        this.overleaf.busy = ''
      }
    }, 1500)
    win.on('closed', () => {
      this.stopOverleafLoginPoll()
      this.overleaf.loginWindow = null
      if (this.overleaf.busy === 'login') this.overleaf.busy = ''
    })
    return { ok: true }
  }

  stopOverleafLoginPoll() {
    if (this.overleaf.loginPoll) { clearInterval(this.overleaf.loginPoll); this.overleaf.loginPoll = null }
  }

  stopOverleafLogin() {
    this.stopOverleafLoginPoll()
    const win = this.overleaf.loginWindow
    if (win && !win.isDestroyed()) win.close()
    this.overleaf.loginWindow = null
    if (this.overleaf.busy === 'login') this.overleaf.busy = ''
    return { ok: true }
  }

  async overleafSignOut() {
    const papilot = this.getPapilot?.()
    const origin = this.overleaf.account?.origin || OVERLEAF_ORIGIN
    this.overleaf.busy = 'signing-out'
    try {
      if (papilot) await papilot.overleafSignOut(origin)
      this.overleaf.account = null
      await this.refreshOverleafSettings(true)
      this.overleaf.error = ''
      this.overleafChanged()
    } catch (failure) {
      this.overleaf.error = String(failure?.message || failure || '退出 Overleaf 登录失败')
    } finally {
      this.overleaf.busy = ''
    }
    return this.overleafSettings()
  }

  // 绑定 Overleaf 用的新文件夹：项目第一个目录来源根目录下的 <Overleaf 项目名>。
  // 已存在且非空时改用「名字 2」「名字 3」…，Overleaf 文件夹始终单独成侧栏里的一个文件夹，不和本地目录合并。
  async overleafFolderDestination(projectId, url) {
    const sources = typeof this.listProjectFolders === 'function' ? (this.listProjectFolders(projectId) || []) : []
    const first = sources.find(item => item?.root && fs.existsSync(item.root))
    if (!first) return ''
    const text = String(url || '').trim()
    let origin = OVERLEAF_ORIGIN
    try { origin = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`).origin } catch { /* 用默认站点 */ }
    let name = ''
    const overleafId = this.overleafIdFromUrl(url)
    if (overleafId) {
      try {
        const list = await this.getPapilot?.()?.overleafProjects(origin)
        const found = (Array.isArray(list?.projects) ? list.projects : []).find(item => String(item?.id || '').toLowerCase() === overleafId)
        if (found?.name) name = String(found.name)
      } catch (failure) { if (failure?.signIn || Number(failure?.status) === 401) throw failure }
    }
    const base = safeOverleafFolderName(name)
    const root = path.resolve(String(first.root))
    let destination = path.join(root, base)
    for (let n = 2; fs.existsSync(destination); n++) {
      try { if (fs.statSync(destination).isDirectory() && fs.readdirSync(destination).length === 0) break } catch { /* 当作已占用 */ }
      destination = path.join(root, `${base} ${n}`)
    }
    return destination
  }

  // 绑定 / 「添加 Overleaf 项目」：在项目第一个来源根目录下新建文件夹，把 Overleaf 项目下载进去并登记为 Papilot 项目、
  // 建立同步（独立文件夹，不和本地目录比较/合并）。项目还没有目录来源时才退回把下载目录挂成项目来源。
  async overleafImport(input = {}) {
    const papilot = this.getPapilot?.()
    if (!papilot) throw new Error('Overleaf 服务尚未就绪')
    const projectId = Number(input?.projectId)
    const url = String(input?.url || '').trim()
    // 一个 Overleaf 项目只能关联一个 BongProject 项目：已关联到别的项目就拒绝导入。
    const blocked = this.checkOverleafLinkAllowedForProject(projectId, url)
    if (blocked) throw new Error(blocked.error)
    const validProject = Number.isSafeInteger(projectId) && projectId > 0
    const destination = validProject ? await this.overleafFolderDestination(projectId, url) : ''
    const result = await papilot.overleafImport(url, destination)
    if (validProject) {
      if (!destination && typeof this.linkProjectSource === 'function') {
        try { await this.linkProjectSource(projectId, result.root, result.name) } catch { /* 目录已在来源里时忽略 */ }
      }
      this.recordOverleafLinkForProject(projectId, url, result.name, result.papilotId)
    }
    this.overleaf.at = 0
    this.overleafRootsAt = 0
    return {
      ...result,
      ...(destination ? { destination } : {}),
      file: result.document ? path.join(result.root, result.document) : result.root,
      relative: result.document || ''
    }
  }

  overleafAction(input = {}) {
    const action = String(input?.action || '')
    if (action === 'login') return this.startOverleafLogin()
    if (action === 'stop-login') return this.stopOverleafLogin()
    if (action === 'sign-out') { this.overleafSignOut().catch(() => {}); return { ok: true } }
    if (action === 'refresh') { this.overleaf.at = 0; this.refreshOverleafSettings().catch(() => {}); return { ok: true } }
    return { ok: false, error: '未知操作' }
  }

  // 登录状态变了：通知渲染层刷新 Overleaf 视图。
  overleafChanged() {
    const window = this.getMainWindow()
    if (window && !window.isDestroyed()) {
      try { window.webContents.send('texcraft:overleafChanged') } catch { /* ignore */ }
    }
  }

  // ── 已格式化视图的公式排版：用本机 MacTeX 把公式排成紧贴内容的 PDF 页 ──────────
  formulaDir() { return path.join(app.getPath('userData'), 'latex-formulas') }

  formulaEngineFor(preamble) {
    return /\\(?:usepackage(?:\[[^\]]*\])?\{[^}]*\b(?:fontspec|xeCJK|unicode-math|polyglossia)\b|documentclass(?:\[[^\]]*\])?\{ctex)/.test(String(preamble || '')) ? 'xelatex' : 'pdflatex'
  }

  // 引擎每帧同步问一次：开始一批公式的排版（返回 'ok' 或错误文本），再按 id 轮询结果。
  formulaStart(payload = {}) {
    const id = String(payload.id || '')
    const formulas = Array.isArray(payload.formulas) ? payload.formulas : []
    if (!id) return 'missing formula id'
    if (!formulas.length) return 'empty formula batch'
    const preamble = String(payload.preamble || '')
    const dir = path.join(this.formulaDir(), `${Date.now().toString(36)}-${id.replace(/[^a-z0-9_-]/gi, '')}`)
    try { fs.mkdirSync(dir, { recursive: true }) } catch (failure) { return String(failure?.message || failure || 'cannot create the formula folder') }
    // preview 的选项在导言区前传进去：导言区已加载 preview 时不会冲突。
    let sheet = `\\PassOptionsToPackage{active,tightpage}{preview}\n${preamble}\n\\usepackage{preview}\n\\setlength\\PreviewBorder{0pt}\n\\begin{document}\n`
    formulas.forEach((item, k) => {
      const math = String(item?.source || '')
      const style = item?.display ? '\\displaystyle ' : ''
      sheet += `\\begin{preview}\n\\setbox0=\\hbox{$${style}${math}$}\\typeout{BONGFORMULA ${k}: \\the\\wd0|\\the\\ht0|\\the\\dp0}\\usebox0\n\\end{preview}\n`
    })
    sheet += '\\end{document}\n'
    try { fs.writeFileSync(path.join(dir, 'sheet.tex'), sheet) } catch (failure) { return String(failure?.message || failure || 'cannot write the formula sheet') }
    const engine = this.formulaEngineFor(preamble)
    const binary = `/Library/TeX/texbin/${engine}`
    const job = { state: 'running', pdf: '', pages: [], error: '', at: Date.now() }
    this.formulaJobs.set(id, job)
    for (const [oldId, oldJob] of this.formulaJobs) {
      if (Date.now() - oldJob.at > 120000) this.formulaJobs.delete(oldId)
    }
    try {
      const child = spawn(fs.existsSync(binary) ? binary : engine, ['-interaction=nonstopmode', '-halt-on-error', 'sheet.tex'], {
        cwd: dir,
        env: { ...process.env, PATH: `/Library/TeX/texbin:${process.env.PATH || ''}` }
      })
      child.on('error', error => { job.state = 'error'; job.error = String(error?.message || error || 'LaTeX 无法启动') })
      child.on('close', code => {
        if (job.state === 'error') return
        try {
          const log = fs.existsSync(path.join(dir, 'sheet.log')) ? fs.readFileSync(path.join(dir, 'sheet.log'), 'latin1') : ''
          if (code !== 0) {
            const message = /^! (.*)$/m.exec(log)
            job.state = 'error'; job.error = message ? message[1].trim() : 'LaTeX 无法排版公式'
            return
          }
          const pages = []
          const re = /BONGFORMULA (\d+): ([\d.]+)pt\|([\d.]+)pt\|([\d.]+)pt/g
          let match
          while ((match = re.exec(log))) pages[Number(match[1])] = { width: Number(match[2]), height: Number(match[3]), depth: Number(match[4]) }
          const pdf = fs.readFileSync(path.join(dir, 'sheet.pdf'))
          if (pages.filter(Boolean).length < formulas.length) { job.state = 'error'; job.error = '公式排版结果不完整'; return }
          job.pages = formulas.map((_, k) => pages[k] || { width: 0, height: 0, depth: 0 })
          job.pdf = pdf.toString('base64')
          job.state = 'done'
        } catch (failure) { job.state = 'error'; job.error = String(failure?.message || failure || '公式排版失败') }
      })
    } catch (failure) { job.state = 'error'; job.error = String(failure?.message || failure || '公式排版失败') }
    return 'ok'
  }

  formulaPoll(id) {
    const job = this.formulaJobs.get(String(id || ''))
    if (!job) return { state: 'error', error: '公式排版任务不存在' }
    if (job.state === 'done') return { state: 'done', pdf: job.pdf, pages: job.pages }
    if (job.state === 'error') return { state: 'error', error: job.error || '公式排版失败' }
    return { state: 'running' }
  }

  // ── 侧栏文件夹（多根目录）──────────────────────────────────────────────
  realPathOf(target) {
    try { return fs.realpathSync(String(target || '')) } catch { return path.resolve(String(target || '')) }
  }

  pinnedFoldersFile() { return path.join(app.getPath('userData'), 'latex-folders.json') }

  pinnedFolders(projectId) {
    if (this.pinnedFoldersCache === null) {
      try { this.pinnedFoldersCache = JSON.parse(fs.readFileSync(this.pinnedFoldersFile(), 'utf8') || '{}') || {} } catch { this.pinnedFoldersCache = {} }
    }
    const list = this.pinnedFoldersCache[String(projectId)]
    return Array.isArray(list) ? list.filter(item => typeof item === 'string' && item) : []
  }

  savePinnedFolders(projectId, list) {
    if (this.pinnedFoldersCache === null) this.pinnedFolders(projectId)
    this.pinnedFoldersCache[String(projectId)] = [...new Set(list.filter(item => typeof item === 'string' && item))]
    try { fs.writeFileSync(this.pinnedFoldersFile(), JSON.stringify(this.pinnedFoldersCache, null, 2)) } catch { /* ignore */ }
  }

  // 从侧栏移除的文件夹（不是固定文件夹；固定文件夹用取消固定）：按项目记在 latex-folders.json 的 hidden 下。
  hiddenFolders(projectId) {
    if (this.pinnedFoldersCache === null) this.pinnedFolders(projectId)
    const hidden = this.pinnedFoldersCache.hidden
    const list = hidden && typeof hidden === 'object' && !Array.isArray(hidden) ? hidden[String(projectId)] : null
    return Array.isArray(list) ? list.filter(item => typeof item === 'string' && item) : []
  }

  saveHiddenFolders(projectId, list) {
    if (this.pinnedFoldersCache === null) this.pinnedFolders(projectId)
    const hidden = this.pinnedFoldersCache.hidden && typeof this.pinnedFoldersCache.hidden === 'object' && !Array.isArray(this.pinnedFoldersCache.hidden)
      ? this.pinnedFoldersCache.hidden
      : {}
    hidden[String(projectId)] = [...new Set(list.filter(item => typeof item === 'string' && item))]
    this.pinnedFoldersCache.hidden = hidden
    try { fs.writeFileSync(this.pinnedFoldersFile(), JSON.stringify(this.pinnedFoldersCache, null, 2)) } catch { /* ignore */ }
  }

  hideFolderFor(sender, root) {
    const entry = this.entryForSender(sender)
    const current = entry?.current
    if (!entry || !current) return []
    const projectId = current.bongProjectId
    const real = this.realPathOf(String(root || ''))
    if (!real) return this.foldersFor(entry)
    const wasActive = this.realPathOf(current.root) === real
    const target = this.pinnedFolders(projectId).filter(item => this.realPathOf(item) !== real)
    this.savePinnedFolders(projectId, target)
    const list = this.hiddenFolders(projectId)
    if (!list.some(item => this.realPathOf(item) === real)) list.push(real)
    this.saveHiddenFolders(projectId, list)
    const folders = this.foldersFor(entry)
    // 移除的是当前打开的文件夹：切到剩下的第一个可见文件夹。
    if (wasActive && folders.length) {
      const next = folders.find(item => !item.active) || folders[0]
      this.overleafRootsAt = 0
      setTimeout(() => { void this.openFolderForEntry(entry, next.root).catch(() => {}) }, 50)
    }
    return folders
  }

  // 哪些目录是 Overleaf 同步的根：Papilot 的 overleafState().syncs 的 projectId 对应 projects[].path。
  async refreshOverleafRoots() {
    const papilot = this.getPapilot?.()
    if (!papilot) return
    try {
      const [state, ol] = await Promise.all([papilot.readState(), papilot.overleafState()])
      const byId = new Map((Array.isArray(state?.projects) ? state.projects : []).map(item => [String(item.id || ''), item]))
      const roots = new Map()
      const toPapilotId = new Map()
      const byRootSync = new Map()
      for (const sync of Array.isArray(ol?.syncs) ? ol.syncs : []) {
        const project = byId.get(String(sync?.projectId || ''))
        const root = project?.path || sync?.path || ''
        if (root) {
          const real = this.realPathOf(root)
          roots.set(real, root)
          toPapilotId.set(real, String(sync.projectId || ''))
          byRootSync.set(real, sync)
        }
      }
      this.overleafRoots = roots
      this.overleafRootToPapilotId = toPapilotId
      this.overleafRootSync = byRootSync
    } catch { /* ignore */ }
  }

  // TeXCraft 侧栏的文件列表顶部按这些「文件夹」切换项目根目录；active 是当前打开的那个。
  foldersFor(entry) {
    const current = entry?.current
    const projectId = Number(current?.bongProjectId || 0)
    if (!projectId) return []
    if (Date.now() - this.overleafRootsAt > 3000) {
      this.overleafRootsAt = Date.now()
      this.refreshOverleafRoots().catch(() => {})
    }
    const activeReal = current?.root ? this.realPathOf(current.root) : ''
    const pinned = this.pinnedFolders(projectId)
    const hiddenReal = new Set(this.hiddenFolders(projectId).map(item => this.realPathOf(item)))
    const pinnedReal = new Set(pinned.map(item => this.realPathOf(item)))
    const entries = []
    const seen = new Set()
    const add = (root, name, isPinned, isOverleaf) => {
      if (!root) return
      const real = this.realPathOf(root)
      if (seen.has(real)) return
      if (!fs.existsSync(real)) return
      if (hiddenReal.has(real)) return
      seen.add(real)
      entries.push({
        root: real,
        name: String(name || path.basename(real) || 'LaTeX'),
        overleaf: Boolean(isOverleaf || this.overleafRoots.has(real)),
        pinned: Boolean(isPinned || pinnedReal.has(real)),
        active: real === activeReal
      })
    }
    const sources = []
    try { for (const item of this.listProjectFolders(projectId) || []) if (item?.root) sources.push(item) } catch { /* ignore */ }
    for (const source of sources) {
      const real = this.realPathOf(source.root)
      let hasTex = false
      try { hasTex = fs.readdirSync(real).some(name => /\.tex$/i.test(name)) } catch { hasTex = false }
      if (hasTex || real === activeReal || pinnedReal.has(real)) add(source.root, source.name, false, false)
    }
    // Overleaf 绑定的目录若不在上面（例如某个来源的子目录），作为固定文件夹追加在后面。
    for (const [real, root] of this.overleafRoots) {
      if (seen.has(real)) continue
      const inside = sources.some(source => { const s = this.realPathOf(source.root); return real === s || real.startsWith(`${s}${path.sep}`) })
      if (inside) add(root, path.basename(root), false, true)
    }
    for (const root of pinned) add(root, path.basename(root), true, false)
    if (activeReal && !seen.has(activeReal) && !hiddenReal.has(activeReal)) add(current.root, current.name || '', false, false)
    return entries
  }

  // 点击侧栏的文件夹图标：先把编辑器内容写回磁盘，再把 TeXCraft 切到那个目录（重新载入该项目）。
  async openFolderFor(sender, root) {
    return this.openFolderForEntry(this.entryForSender(sender), root)
  }

  async openFolderForEntry(entry, root, projectId) {
    const current = entry?.current
    if (!entry || !current) return { ok: false, error: 'LaTeX 项目尚未打开' }
    const target = String(root || '')
    if (!target || !fs.existsSync(target)) return { ok: false, error: '文件夹不存在' }
    if (this.realPathOf(target) === this.realPathOf(current.root) && Number(projectId || current.bongProjectId) === Number(current.bongProjectId)) return { ok: true }
    try { await this.script(entry, 'window.bongFlushNow ? window.bongFlushNow() : null') } catch { /* ignore */ }
    await this.open({ projectId: Number(projectId) || current.bongProjectId, sourceRoot: target, file: '', bounds: { ...entry.bounds }, ...(entry.layout ? { layout: entry.layout } : {}) })
    return { ok: true }
  }

  // 右键固定/取消固定文件夹（rel 是相对当前项目根的路径，根目录传 ""）。
  toggleFolderPinFor(sender, input = {}) {
    const entry = this.entryForSender(sender)
    const current = entry?.current
    if (!entry || !current) return []
    const projectId = current.bongProjectId
    const rel = String(input?.path || '')
    const target = rel ? path.resolve(current.root, rel) : current.root
    const real = this.realPathOf(target)
    if (!fs.existsSync(real)) return this.foldersFor(entry)
    const list = this.pinnedFolders(projectId)
    const index = list.findIndex(item => this.realPathOf(item) === real)
    if (index >= 0) list.splice(index, 1)
    else {
      list.push(real)
      const hidden = this.hiddenFolders(projectId).filter(item => this.realPathOf(item) !== real)
      this.saveHiddenFolders(projectId, hidden)
    }
    this.savePinnedFolders(projectId, list)
    return this.foldersFor(entry)
  }

  unpinFolderFor(sender, root) {
    const entry = this.entryForSender(sender)
    const current = entry?.current
    if (!entry || !current) return []
    const projectId = current.bongProjectId
    const real = this.realPathOf(String(root || ''))
    const list = this.pinnedFolders(projectId).filter(item => this.realPathOf(item) !== real)
    this.savePinnedFolders(projectId, list)
    return this.foldersFor(entry)
  }

  // ── 一个 Overleaf 项目只关联一个 BongProject 项目 ──────────────────────
  overleafLinksFile() { return path.join(app.getPath('userData'), 'latex-overleaf-links.json') }

  overleafLinks() {
    if (this.overleafLinksCache) return this.overleafLinksCache
    try {
      const data = JSON.parse(fs.readFileSync(this.overleafLinksFile(), 'utf8') || '{}')
      this.overleafLinksCache = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch { this.overleafLinksCache = {} }
    return this.overleafLinksCache
  }

  saveOverleafLinks(map) {
    this.overleafLinksCache = map
    try { fs.writeFileSync(this.overleafLinksFile(), JSON.stringify(map, null, 2)) } catch { /* ignore */ }
  }

  overleafIdFromUrl(url) {
    const match = /\/project\/([a-f0-9]{24})/i.exec(String(url || ''))
    return match ? match[1].toLowerCase() : ''
  }

  // BongProject 项目绑定的 Overleaf 文件夹对应的 Papilot 项目 id（Overleaf 面板 / 停止同步用）。
  // 优先按 latex-overleaf-links.json 里的 overleafId（记录里存了 papilotId）；旧记录再退回 Papilot 项目映射。
  async boundOverleafPapilotId(projectId) {
    const papilot = this.getPapilot?.()
    if (!papilot) return ''
    const id = Number(projectId)
    try {
      const state = await papilot.overleafState()
      const syncs = Array.isArray(state?.syncs) ? state.syncs : []
      const links = this.overleafLinks()
      for (const sync of syncs) {
        const link = links[String(sync?.overleafId || '').toLowerCase()]
        if (!link || Number(link.projectId) !== id) continue
        if (!link.papilotId || String(link.papilotId) === String(sync.projectId)) return String(sync.projectId)
      }
      for (const sync of syncs) {
        const owner = this.bongProjectForPapilot(sync.projectId)
        if (owner && Number(owner.projectId) === id) return String(sync.projectId)
      }
    } catch { /* ignore */ }
    return ''
  }

  bongProjectForPapilot(papilotId) {
    const id = String(papilotId || '')
    if (!id) return null
    const opened = this.entry?.current
    if (opened?.papilotId === id) return { projectId: Number(opened.bongProjectId), name: opened.name || '' }
    try {
      const mapping = this.getPapilot?.()?.readMapping?.() || {}
      for (const [key, value] of Object.entries(mapping)) {
        if (String(value?.papilotId || '') !== id) continue
        const projectId = Number(String(key).replace(/^bong:/, ''))
        if (!Number.isSafeInteger(projectId) || projectId <= 0) continue
        return { projectId, name: '' }
      }
    } catch { /* ignore */ }
    return null
  }

  markOverleafRootsStale() { this.overleafRootsAt = 0 }

  // 返回 null 表示可以关联；否则返回 { error } 或 { boundProjectId, boundName }。
  checkOverleafLinkAllowed(papilotId, url) {
    const overleafId = this.overleafIdFromUrl(url)
    if (!overleafId) return null
    const bound = this.overleafLinks()[overleafId]
    if (!bound) return null
    const owner = this.bongProjectForPapilot(papilotId)
    if (owner && Number(owner.projectId) === Number(bound.projectId)) return null
    const name = String(bound.name || this.projectNameOf(bound.projectId) || `项目 ${bound.projectId}`)
    return { error: `这个 Overleaf 项目已经关联到 BongProject 项目「${name}」；一个 Overleaf 项目只能关联一个项目。`, boundProjectId: bound.projectId, boundName: name }
  }

  checkOverleafLinkAllowedForProject(projectId, url) {
    const overleafId = this.overleafIdFromUrl(url)
    if (!overleafId) return null
    const bound = this.overleafLinks()[overleafId]
    if (!bound) return null
    if (Number(bound.projectId) === Number(projectId)) return null
    const name = String(bound.name || this.projectNameOf(bound.projectId) || `项目 ${bound.projectId}`)
    return { error: `这个 Overleaf 项目已经关联到 BongProject 项目「${name}」；一个 Overleaf 项目只能关联一个项目。`, boundProjectId: bound.projectId, boundName: name }
  }

  recordOverleafLink(papilotId, url, projectName = '') {
    const overleafId = this.overleafIdFromUrl(url)
    const owner = this.bongProjectForPapilot(papilotId)
    if (!overleafId || !owner) return
    const links = { ...this.overleafLinks() }
    // 同一个 BongProject 项目改绑到另一个 Overleaf 项目时，旧的绑定让出来。
    for (const [id, value] of Object.entries(links)) {
      if (Number(value?.projectId) === Number(owner.projectId) && id !== overleafId) delete links[id]
    }
    links[overleafId] = { projectId: owner.projectId, name: projectName || this.projectNameOf(owner.projectId) || owner.name || '', at: Date.now(), papilotId: String(papilotId) }
    this.saveOverleafLinks(links)
  }

  recordOverleafLinkForProject(projectId, url, projectName = '', papilotId = '') {
    const overleafId = this.overleafIdFromUrl(url)
    const id = Number(projectId)
    if (!overleafId || !Number.isSafeInteger(id) || id <= 0) return
    const links = { ...this.overleafLinks() }
    for (const [key, value] of Object.entries(links)) {
      if (Number(value?.projectId) === id && key !== overleafId) delete links[key]
    }
    links[overleafId] = { projectId: id, name: String(projectName || ''), at: Date.now(), ...(papilotId ? { papilotId: String(papilotId) } : {}) }
    this.saveOverleafLinks(links)
  }

  // 解绑：映射（bong-projects.json 每个 BongProject 只有一个 papilotId）可能已被别的文件夹覆盖，
  // 所以先按记录里的 papilotId 清，再退回 BongProject 映射。
  forgetOverleafLink(papilotId) {
    const id = String(papilotId || '')
    if (!id) return
    const links = { ...this.overleafLinks() }
    let changed = false
    for (const [key, value] of Object.entries(links)) {
      if (String(value?.papilotId || '') === id) { delete links[key]; changed = true }
    }
    if (changed) { this.saveOverleafLinks(links); return }
    const owner = this.bongProjectForPapilot(id)
    if (owner) this.forgetOverleafLinkForProject(owner.projectId)
  }

  forgetOverleafLinkForProject(projectId) {
    const id = Number(projectId)
    if (!Number.isSafeInteger(id) || id <= 0) return
    const links = { ...this.overleafLinks() }
    let changed = false
    for (const [key, value] of Object.entries(links)) {
      if (Number(value?.projectId) === id) { delete links[key]; changed = true }
    }
    if (changed) this.saveOverleafLinks(links)
  }

  hostTheme() { return this.hostThemeState || {} }

  setHostTheme(input = {}) {
    this.hostThemeState = {
      theme: String(input.theme || ''),
      primary: String(input.primary || ''),
      accent: String(input.accent || ''),
      text: String(input.text || '')
    }
    const entry = this.entry
    if (entry?.loaded && entry.contents && !entry.contents.isDestroyed?.()) {
      // 让 egui 重新画一帧，读到新的主题色。
      entry.contents.executeJavaScript('window.dispatchEvent(new Event("resize"))').catch(() => {})
    }
  }

  fontFiles() {
    if (this.fontCache !== undefined) return this.fontCache
    const exists = file => file && fs.existsSync(file)
    const files = {
      ui: { file: '/System/Library/Fonts/SFNS.ttf' },
      italic: { file: '/System/Library/Fonts/SFNSItalic.ttf' },
      mono: { file: '/System/Library/Fonts/SFNSMono.ttf' }
    }
    const pingFang = findPingFang()
    if (exists(pingFang)) {
      let names = []
      try { names = ttcFaceNames(fs.readFileSync(pingFang)) } catch { names = [] }
      const regular = names.findIndex(name => /^PingFangSC-Regular$/i.test(name))
      const semibold = names.findIndex(name => /^PingFangSC-Semibold$/i.test(name))
      files.han = { file: pingFang, index: regular >= 0 ? regular : 0, boldIndex: semibold >= 0 ? semibold : regular >= 0 ? regular : 0 }
    } else if (exists('/System/Library/Fonts/Hiragino Sans GB.ttc')) {
      files.han = { file: '/System/Library/Fonts/Hiragino Sans GB.ttc', index: 0, boldIndex: 2 }
    }
    for (const key of Object.keys(files)) { if (!exists(files[key].file)) delete files[key] }
    this.fontCache = files
    return files
  }

  // ── TeX 包管理（设置页「TeX 包」）────────────────────────────────────────────
  texInfo() {
    if (this.texInfoCache !== undefined) return this.texInfoCache
    const bin = ['/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin', '/usr/local/bin'].find(dir => fs.existsSync(path.join(dir, 'tlmgr')) || fs.existsSync(path.join(dir, 'latexmk'))) || ''
    let version = ''
    let tlmgr = false
    if (bin) {
      try {
        const tlmgrPath = path.join(bin, 'tlmgr')
        tlmgr = fs.existsSync(tlmgrPath)
        if (tlmgr) {
          version = String(require('node:child_process').execFileSync(tlmgrPath, ['--version'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH || ''}` }, timeout: 8000 }).toString() || '').split('\n')[0].trim()
        }
      } catch { /* 版本读取失败不影响安装 */ }
    }
    this.texInfoCache = {
      bin: bin || '/Library/TeX/texbin',
      version,
      tlmgr,
      latexmk: findTexBinary('latexmk') || '',
      pdflatex: findTexBinary('pdflatex') || '',
      xelatex: findTexBinary('xelatex') || '',
      lualatex: findTexBinary('lualatex') || ''
    }
    return this.texInfoCache
  }

  missingPackages() {
    return { list: this.missingPackagesList || [], at: this.missingPackagesAt || 0, log: this.missingPackagesLog || '' }
  }

  installPackage(name) {
    const pkg = String(name || '').trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(pkg)) return { ok: false, error: '包名只能包含字母、数字、点、下划线和加号' }
    if (this.packageJob && this.packageJob.state === 'running') return { ok: false, error: `正在安装 ${this.packageJob.name}，请稍候` }
    const info = this.texInfo()
    if (!info.tlmgr) return { ok: false, error: '未找到 tlmgr（需要安装 MacTeX 或 TeX Live）' }
    const job = this.packageJob = { name: pkg, state: 'running', message: '', startedAt: Date.now() }
    const child = require('node:child_process').spawn(path.join(info.bin, 'tlmgr'), ['install', pkg], {
      env: { ...process.env, PATH: `${info.bin}:${process.env.PATH || ''}` }
    })
    let output = ''
    const append = chunk => { output += String(chunk || ''); if (output.length > 20000) output = output.slice(-20000) }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 180000)
    child.once('error', error => {
      clearTimeout(timer)
      job.state = 'error'
      job.message = String(error?.message || error)
    })
    child.once('exit', code => {
      clearTimeout(timer)
      if (job.state === 'running') {
        job.state = code === 0 ? 'done' : 'error'
        job.message = code === 0 ? `已安装 ${pkg}` : (output.trim().split('\n').slice(-6).join('\n') || `tlmgr 退出码 ${code}`)
      }
    })
    return { ok: true, name: pkg }
  }

  packageStatus() {
    const job = this.packageJob
    if (!job) return { state: 'idle', name: '', message: '' }
    return { state: job.state, name: job.name, message: job.message }
  }

  openOverleaf() {
    const window = this.getMainWindow()
    if (window && !window.isDestroyed()) window.webContents.send('texcraft:openOverleaf')
    return { ok: true }
  }

  dispose() {
    if (this.diskTimer) { clearInterval(this.diskTimer); this.diskTimer = null }
    if (this.reviewWatchTimer) { clearInterval(this.reviewWatchTimer); this.reviewWatchTimer = null }
    for (const timer of this.reviewAutoPushTimers.values()) clearTimeout(timer)
    this.reviewAutoPushTimers.clear()
    this.stopOverleafLogin()
    this.disposeEntry(this.entry)
    this.entry = null
    if (this.server) { try { this.server.close() } catch { /* ignore */ } this.server = null; this.origin = '' }
    this.aiSessions.clear()
  }
}

module.exports = { TexcraftService, resolveWebRoot, walkProject, detectMain, safeInside, normalizeBounds, readSynctex, readAux, findTexBinary, detectTexEngine, runLatexmkBuild, rewriteSynctexInputs, pickInitialMain }
