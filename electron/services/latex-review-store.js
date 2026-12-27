// TeXCraft 审阅（.texcraft/review/*.json，格式 v1）的读写：给 MCP 提供写评论/建议的入口。
// 位置偏移与 TeXCraft 一致：Unicode 码点（不是 UTF-16 单元），从 0 起，end 不包含。
const fs = require('node:fs')
const path = require('node:path')

const REVIEW_DIR = '.texcraft/review'
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function ulid() {
  let time = Date.now()
  let out = ''
  for (let i = 0; i < 10; i++) { out = ALPHABET[time % 32] + out; time = Math.floor(time / 32) }
  const bytes = require('node:crypto').randomBytes(16)
  for (let i = 0; i < 16; i++) out += ALPHABET[bytes[i] % 32]
  return out
}

function reviewFolder(root) { return path.join(root, REVIEW_DIR) }

function stateOf(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value.state === 'string') return value.state
  return 'open'
}

function list(root) {
  const dir = reviewFolder(root)
  let names = []
  try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort() } catch { return [] }
  const out = []
  for (const name of names) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      const anchor = raw.anchor || {}
      const quote = anchor.quote || {}
      const messages = Array.isArray(raw.messages) ? raw.messages : []
      out.push({
        id: String(raw.id || name.replace(/\.json$/, '')),
        kind: raw.kind === 'suggestion' ? 'suggestion' : 'thread',
        path: String(anchor.path || ''),
        start: Number(anchor.start) || 0,
        end: Number(anchor.end) || 0,
        line: Number(quote.line) || 0,
        quote: String(quote.exact || ''),
        state: stateOf(raw.state),
        text: messages.map(m => String(m.text || '')).filter(Boolean).join('\n'),
        replacement: raw.kind === 'suggestion' && typeof raw.suggestion?.replacement === 'string' ? raw.suggestion.replacement : undefined,
        overleaf: raw.overleaf || undefined
      })
    } catch { /* 跳过写了一半的文件 */ }
  }
  return out
}

function anchorOf(text, start, end) {
  const chars = Array.from(text)
  const from = Math.max(0, Math.min(Number(start) || 0, chars.length))
  const to = Math.max(from, Math.min(Number(end) || from, chars.length))
  const quote = chars.slice(from, to).join('')
  const prefix = chars.slice(Math.max(0, from - 32), from).join('')
  const suffix = chars.slice(to, to + 32).join('')
  const line = chars.slice(0, from).join('').split('\n').length
  return { anchor: { start: from, end: to, quote: { exact: quote, prefix, suffix, line } }, quote }
}

function save(root, record) {
  const dir = reviewFolder(root)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2) + '\n')
  return record.id
}

function addComment(root, { path: rel, start, end, text, author }) {
  const target = safeFile(root, rel)
  if (!target) return { ok: false, error: `文件不在项目里：${rel}` }
  if (!String(text || '').trim()) return { ok: false, error: '评论不能为空' }
  const source = fs.readFileSync(target, 'utf8')
  const { anchor, quote } = anchorOf(source, start, end)
  const id = ulid()
  const now = new Date().toISOString()
  const who = { name: String(author || 'Agent'), key: '' }
  const record = {
    version: 1, kind: 'thread', id,
    anchor: { path: rel, start: anchor.start, end: anchor.end, quote: anchor.quote },
    state: { state: 'open' },
    messages: [{ id: ulid(), author: who, time: now, text: String(text) }]
  }
  save(root, record)
  return { ok: true, id, quote, line: anchor.quote.line, overleaf: false }
}

function addSuggestion(root, { path: rel, start, end, text, author }) {
  const target = safeFile(root, rel)
  if (!target) return { ok: false, error: `文件不在项目里：${rel}` }
  const source = fs.readFileSync(target, 'utf8')
  const { anchor, quote } = anchorOf(source, start, end)
  if (quote === String(text ?? '')) return { ok: false, error: '建议没有改动任何文字' }
  const id = ulid()
  const now = new Date().toISOString()
  const record = {
    version: 1, kind: 'suggestion', id,
    anchor: { path: rel, start: anchor.start, end: anchor.end, quote: anchor.quote },
    state: { state: 'open' },
    suggestion: { author: { name: String(author || 'Agent'), key: '' }, time: now, replacement: String(text ?? '') },
    messages: []
  }
  save(root, record)
  return { ok: true, id, quote, replacement: String(text ?? ''), line: anchor.quote.line }
}

function safeFile(root, rel) {
  const cleaned = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned || cleaned.split('/').some(part => part === '..' || part === '')) return ''
  if (cleaned.startsWith('.texcraft/')) return ''
  const target = path.resolve(root, cleaned)
  if (!target.startsWith(root + path.sep)) return ''
  return fs.existsSync(target) && fs.statSync(target).isFile() ? target : ''
}

function listRaw(root) {
  const dir = reviewFolder(root)
  let names = []
  try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort() } catch { return [] }
  const out = []
  for (const name of names) {
    try { out.push({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') }) } catch { /* 跳过读不了的文件 */ }
  }
  return out
}

// 用 TeXCraft 页面里存的审阅记录覆盖磁盘上的 .texcraft/review：内容变的写回，没有了的删掉。
function writeAll(root, record) {
  const dir = reviewFolder(root)
  const wanted = record && typeof record === 'object' ? record : {}
  const names = Object.keys(wanted).filter(name => /^[A-Za-z0-9_-]+\.json$/.test(name))
  if (names.length) fs.mkdirSync(dir, { recursive: true })
  for (const name of names) {
    const text = String(wanted[name] ?? '')
    const file = path.join(dir, name)
    try {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue
      fs.writeFileSync(file, text)
    } catch { /* ignore */ }
  }
  let existing = []
  try { existing = fs.readdirSync(dir).filter(name => name.endsWith('.json')) } catch { existing = [] }
  for (const name of existing) {
    if (names.includes(name)) continue
    try { fs.rmSync(path.join(dir, name), { force: true }) } catch { /* ignore */ }
  }
  if (!names.length) {
    // 审阅清空后不留空目录。
    try { fs.rmdirSync(dir) } catch { /* ignore */ }
    try { fs.rmdirSync(path.dirname(dir)) } catch { /* ignore */ }
  }
  return { ok: true, written: names.length }
}

// 增量写：只写 changed 里明确给出的文件、只删 removed 里明确列出的文件名。
// 页面（IndexedDB）和宿主（Overleaf 拉取 / MCP）双写者并存时，绝不用一侧快照去整目录覆盖另一侧。
function writeDelta(root, { changed = {}, removed = [] } = {}) {
  const dir = reviewFolder(root)
  const entries = changed && typeof changed === 'object' && !Array.isArray(changed) ? Object.entries(changed) : []
  let written = 0
  for (const [name, rawText] of entries) {
    if (!/^[A-Za-z0-9_-]+\.json$/.test(name)) continue
    const text = String(rawText || '')
    try { const parsed = JSON.parse(text); if (!parsed || typeof parsed !== 'object') continue } catch { continue }
    try {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, name)
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, text)
      fs.renameSync(tmp, file)
      written++
    } catch { /* 单个文件写入失败不影响其余 */ }
  }
  let removedCount = 0
  for (const item of Array.isArray(removed) ? removed : []) {
    const name = String(item || '')
    if (!/^[A-Za-z0-9_-]+\.json$/.test(name)) continue
    try { fs.rmSync(path.join(dir, name), { force: true }); removedCount++ } catch { /* ignore */ }
  }
  return { ok: true, written, removed: removedCount }
}

module.exports = { list, listRaw, writeAll, writeDelta, addComment, addSuggestion, REVIEW_DIR }
