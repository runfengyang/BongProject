// Shared by the renderer (Vite import) and the main process (require/import).
// Ideas adapted from Arke (Koimsurai/Arke, AGPL-3.0) — query syntax, pinyin matching,
// match-class ranking with frecency, multi-key natural sorting, per-folder view memory.

import { PRIMARY, POLY } from './pinyin-data.mjs'

export const KB = 1024
export const MB = KB * 1024
export const GB = MB * 1024
export const TB = GB * 1024

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/

export const SORT_COLUMNS = ['name', 'size', 'kind', 'modified']
const DEFAULT_DIRECTION = { name: 'asc', kind: 'asc', size: 'desc', modified: 'desc' }
const MAX_SORT_KEYS = 3

/* ------------------------------------------------------------------ */
/* pinyin                                                              */
/* ------------------------------------------------------------------ */

let pinyinTable = null

function loadPinyinTable() {
  if (pinyinTable) return pinyinTable
  const table = new Map()
  for (const line of PRIMARY.split('\n')) {
    const space = line.indexOf(' ')
    if (space <= 0) continue
    const reading = line.slice(0, space)
    for (const ch of line.slice(space + 1)) {
      if (!table.has(ch)) table.set(ch, [reading])
    }
  }
  for (const line of POLY.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 3) continue
    const [ch, ...readings] = parts
    const existing = table.get(ch) || []
    table.set(ch, [...new Set([...existing, ...readings])])
  }
  pinyinTable = table
  return table
}

const spellingCache = new Map()

// Full pinyin and initials of the Han characters in a name, keeping everything else as typed.
// 报告.docx → ["baogao.docx", "bg.docx"]; polyphones add up to two extra readings.
export function spellingsOf(text) {
  const value = String(text || '')
  if (!HAN.test(value)) return []
  const cached = spellingCache.get(value)
  if (cached) return cached
  if (spellingCache.size > 8000) spellingCache.clear()
  const table = loadPinyinTable()
  const variantsOf = ch => table.get(ch) || null
  let full = ''
  let initials = ''
  const alternatives = []
  for (const ch of value) {
    const readings = variantsOf(ch)
    if (!readings) {
      const lower = ch.toLowerCase()
      full += lower
      initials += lower
      continue
    }
    full += readings[0]
    initials += readings[0][0]
    if (readings.length > 1) alternatives.push({ at: full.length - readings[0].length, initAt: initials.length - 1, primary: readings[0], readings })
  }
  const out = new Set([full, initials])
  for (const alt of alternatives.slice(0, 2)) {
    for (const reading of alt.readings.slice(1, 3)) {
      if (out.size >= 8) break
      out.add(full.slice(0, alt.at) + reading + full.slice(alt.at + alt.primary.length))
      if (reading[0] !== initials[alt.initAt]) out.add(initials.slice(0, alt.initAt) + reading[0] + initials.slice(alt.initAt + 1))
    }
  }
  const list = [...out].filter(Boolean)
  spellingCache.set(value, list)
  return list
}

// Value stored in the assets/folders `pinyin` column for whole-project search.
export function pinyinSearchText(name) {
  const spellings = spellingsOf(name)
  return spellings.length ? spellings.join(' ') : ''
}

/* ------------------------------------------------------------------ */
/* name matching                                                       */
/* ------------------------------------------------------------------ */

export const MATCH_EXACT = 4
export const MATCH_PREFIX = 3
export const MATCH_CONTAINS = 2
export const MATCH_FUZZY = 1

const SCORE = { exact: 100, prefix: 80, contains: 60, wildcard: 70, pinyinExact: 45, pinyinPrefix: 40, pinyinContains: 30, fuzzy: 10 }

function escapeRegex(value) {
  return String(value).replace(/[.*+^${}()|[\]\\]/g, '\\$&')
}

export function wildcardToRegExp(pattern) {
  const source = String(pattern).split('').map(ch => ch === '*' ? '.*' : ch === '?' ? '.' : escapeRegex(ch)).join('')
  return new RegExp(`^${source}$`, 'i')
}

function isWildcardTerm(text) {
  return /[*?]/.test(text) && !/[:\\/"]/.test(text)
}

function fuzzyScore(lowerName, term) {
  if (term.length < 2) return 0
  let pos = 0
  let score = 0
  for (const ch of term) {
    const at = lowerName.indexOf(ch, pos)
    if (at < 0) return 0
    if (at === pos) score += 2
    else score += 0
    pos = at + 1
  }
  return score
}

// Best match of one term against one name. `options`: { exact, wildcard, allowPinyin, allowFuzzy }.
export function matchName(name, term, options = {}) {
  const raw = String(name || '')
  const lower = raw.toLowerCase()
  const needle = String(term || '').toLowerCase()
  if (!needle) return null
  if (options.wildcard) {
    try {
      return wildcardToRegExp(needle).test(lower) ? { matchClass: MATCH_PREFIX, score: SCORE.wildcard, pinyin: false } : null
    } catch { return null }
  }
  const dot = lower.lastIndexOf('.')
  const stem = dot > 0 ? lower.slice(0, dot) : lower
  if (options.exact) {
    return lower === needle || stem === needle ? { matchClass: MATCH_EXACT, score: SCORE.exact + 10, pinyin: false } : null
  }
  if (lower === needle || stem === needle) return { matchClass: MATCH_EXACT, score: SCORE.exact, pinyin: false }
  if (lower.startsWith(needle)) return { matchClass: MATCH_PREFIX, score: SCORE.prefix, pinyin: false }
  if (lower.includes(needle)) return { matchClass: MATCH_CONTAINS, score: SCORE.contains, pinyin: false }
  if (options.allowPinyin !== false && HAN.test(raw)) {
    const spellings = spellingsOf(raw)
    for (const spelling of spellings) {
      if (spelling === needle) return { matchClass: MATCH_PREFIX, score: SCORE.pinyinExact, pinyin: true }
    }
    for (const spelling of spellings) {
      if (spelling.startsWith(needle)) return { matchClass: MATCH_CONTAINS, score: SCORE.pinyinPrefix, pinyin: true }
    }
    for (const spelling of spellings) {
      if (spelling.includes(needle)) return { matchClass: MATCH_CONTAINS, score: SCORE.pinyinContains, pinyin: true }
    }
  }
  if (options.allowFuzzy !== false && needle.length >= 2) {
    const score = fuzzyScore(lower, needle)
    if (score) return { matchClass: MATCH_FUZZY, score: SCORE.fuzzy + score, pinyin: false }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* query parsing                                                       */
/* ------------------------------------------------------------------ */

export const TYPE_EXTENSIONS = {
  folder: [],
  document: ['pdf', 'doc', 'docx', 'md', 'txt', 'tex', 'rtf', 'odt', 'pages', 'xls', 'xlsx', 'csv', 'pptx', 'ppt', 'key', 'numbers', 'bib', 'qmd', 'rmd'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'tif', 'tiff', 'svg', 'bmp', 'heic', 'ico', 'eps'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'wma'],
  video: ['mp4', 'mov', 'webm', 'avi', 'mkv', 'm4v', 'wmv'],
  archive: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz'],
  code: ['py', 'r', 'do', 'm', 'jl', 'ipynb', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'c', 'h', 'cpp', 'rs', 'go', 'java', 'sql', 'sh', 'bash', 'toml', 'yaml', 'yml', 'json', 'xml', 'html', 'htm', 'css', 'scss', 'vue', 'sas', 'swift', 'mat'],
  data: ['csv', 'tsv', 'parquet', 'feather', 'dta', 'sav', 'rds', 'xlsx', 'xls', 'json', 'jsonl', 'sqlite', 'sqlite3', 'db', 'h5', 'mat', 'arrow'],
  app: ['app', 'exe', 'dmg', 'pkg', 'msi', 'deb', 'rpm']
}

const TYPE_ALIASES = {
  folder: 'folder', folders: 'folder', dir: 'folder',
  document: 'document', documents: 'document', doc: 'document', docs: 'document',
  image: 'image', images: 'image', picture: 'image', pictures: 'image', pic: 'image', photo: 'image',
  audio: 'audio', music: 'audio', sound: 'audio',
  video: 'video', videos: 'video', movie: 'video',
  archive: 'archive', archives: 'archive', zip: 'archive', compressed: 'archive',
  code: 'code', source: 'code',
  data: 'data', dataset: 'data',
  app: 'app', apps: 'app', exe: 'app', executable: 'app', program: 'app'
}

export function fileExtension(name) {
  const value = String(name || '')
  const dot = value.lastIndexOf('.')
  return dot > 0 ? value.slice(dot + 1).toLowerCase() : ''
}

export function parseSize(value) {
  const text = String(value || '').trim().toLowerCase()
  const match = /^([\d.]+)\s*(b|k|kb|m|mb|g|gb|t|tb)?$/.exec(text)
  if (!match) return null
  const number = Number(match[1])
  if (!Number.isFinite(number)) return null
  const mult = { '': 1, b: 1, k: KB, kb: KB, m: MB, mb: MB, g: GB, gb: GB, t: TB, tb: TB }[match[2] || '']
  return Math.floor(number * mult)
}

export function parseSizeFilter(value) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return null
  const named = {
    empty: [0, 0],
    tiny: [1, 10 * KB],
    small: [10 * KB + 1, 100 * KB],
    medium: [100 * KB + 1, MB],
    large: [MB + 1, 16 * MB],
    huge: [16 * MB + 1, 128 * MB],
    gigantic: [128 * MB + 1, Number.MAX_SAFE_INTEGER]
  }[text]
  if (named) return named
  const MAX = Number.MAX_SAFE_INTEGER
  if (text.includes('..')) {
    const [a, b] = text.split('..')
    const min = parseSize(a)
    const max = parseSize(b)
    return min === null || max === null ? null : [min, max]
  }
  if (text.startsWith('>=')) { const v = parseSize(text.slice(2)); return v === null ? null : [v, MAX] }
  if (text.startsWith('<=')) { const v = parseSize(text.slice(2)); return v === null ? null : [0, v] }
  if (text.startsWith('>')) { const v = parseSize(text.slice(1)); return v === null ? null : [v + 1, MAX] }
  if (text.startsWith('<')) { const v = parseSize(text.slice(1)); return v === null ? null : [0, Math.max(0, v - 1)] }
  const v = parseSize(text.replace(/^=/, ''))
  return v === null ? null : [v, v]
}

const DAY = 24 * 3600 * 1000

function dayStart(date) {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy.getTime()
}

function parseDateSpan(value, now) {
  const text = String(value || '').trim().toLowerCase()
  const date = new Date(now)
  const today = dayStart(date)
  const words = {
    today: [today, today + DAY],
    今天: [today, today + DAY],
    yesterday: [today - DAY, today],
    昨天: [today - DAY, today],
    thisweek: (() => { const day = date.getDay(); const offset = (day + 6) % 7; return [today - offset * DAY, today - offset * DAY + 7 * DAY] })(),
    本周: (() => { const day = date.getDay(); const offset = (day + 6) % 7; return [today - offset * DAY, today - offset * DAY + 7 * DAY] })(),
    thismonth: (() => { const start = new Date(date.getFullYear(), date.getMonth(), 1).getTime(); const end = new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime(); return [start, end] })(),
    本月: (() => { const start = new Date(date.getFullYear(), date.getMonth(), 1).getTime(); const end = new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime(); return [start, end] })(),
    thisyear: [new Date(date.getFullYear(), 0, 1).getTime(), new Date(date.getFullYear() + 1, 0, 1).getTime()],
    今年: [new Date(date.getFullYear(), 0, 1).getTime(), new Date(date.getFullYear() + 1, 0, 1).getTime()]
  }
  if (words[text]) return words[text]
  const relative = /^(\d+)([dhw])$/.exec(text)
  if (relative) {
    const unit = { d: DAY, h: 3600 * 1000, w: 7 * DAY }[relative[2]]
    return [now - Number(relative[1]) * unit, Number.MAX_SAFE_INTEGER]
  }
  const parts = text.split(/[-/.]/).map(part => Number(part))
  if (parts.some(part => !Number.isInteger(part))) return null
  if (parts.length === 1 && parts[0] >= 1970) return [new Date(parts[0], 0, 1).getTime(), new Date(parts[0] + 1, 0, 1).getTime()]
  if (parts.length === 2 && parts[1] >= 1 && parts[1] <= 12) {
    return [new Date(parts[0], parts[1] - 1, 1).getTime(), new Date(parts[0], parts[1], 1).getTime()]
  }
  if (parts.length === 3 && parts[1] >= 1 && parts[1] <= 12 && parts[2] >= 1 && parts[2] <= 31) {
    const start = new Date(parts[0], parts[1] - 1, parts[2]).getTime()
    return [start, start + DAY]
  }
  return null
}

export function parseDateFilter(value, now = Date.now()) {
  const text = String(value || '').trim().toLowerCase()
  if (!text) return null
  const MAX = Number.MAX_SAFE_INTEGER
  const MIN = 0
  if (text.includes('..')) {
    const [a, b] = text.split('..')
    const left = parseDateSpan(a, now)
    const right = parseDateSpan(b, now)
    return left && right ? [left[0], right[1]] : null
  }
  if (text.startsWith('>=')) { const span = parseDateSpan(text.slice(2), now); return span ? [span[0], MAX] : null }
  if (text.startsWith('<=')) { const span = parseDateSpan(text.slice(2), now); return span ? [MIN, span[1]] : null }
  if (text.startsWith('>')) { const span = parseDateSpan(text.slice(1), now); return span ? [span[1], MAX] : null }
  if (text.startsWith('<')) { const span = parseDateSpan(text.slice(1), now); return span ? [MIN, span[0]] : null }
  const span = parseDateSpan(text.replace(/^=/, ''), now)
  return span || null
}

function tokenize(input) {
  const tokens = []
  let current = ''
  let quoted = false
  let wasQuoted = false
  let started = false
  for (const ch of String(input || '')) {
    if (ch === '"') {
      quoted = !quoted
      wasQuoted = true
      started = true
      continue
    }
    if (!quoted && /\s/.test(ch)) {
      if (started && current) tokens.push({ text: current, quoted: wasQuoted })
      current = ''
      started = false
      wasQuoted = false
      continue
    }
    current += ch
    started = true
  }
  if (started && current) tokens.push({ text: current, quoted: wasQuoted })
  return tokens
}

export function parseAssetQuery(input, now = Date.now()) {
  const raw = String(input || '').trim()
  const terms = []
  const filters = { scope: null, types: [], exts: [], size: null, dm: null, folders: [] }
  if (!raw) return { raw, terms, filters, exact: false, hasFilters: false, empty: true }
  for (const token of tokenize(raw)) {
    let text = token.text
    if (!token.quoted && text.includes(':')) {
      const colon = text.indexOf(':')
      const key = text.slice(0, colon).toLowerCase()
      const value = text.slice(colon + 1)
      if (key === 'file' && value === '') { filters.scope = 'file'; continue }
      if (key === 'folder' && value === '') { filters.scope = 'folder'; continue }
      if (key === 'folder' && value) { filters.folders.push(value.toLowerCase()); continue }
      if (key === 'ext' && value) {
        for (const piece of value.split(/[;,]/)) {
          const ext = piece.trim().replace(/^\./, '').toLowerCase()
          if (ext) filters.exts.push(ext)
        }
        continue
      }
      if (key === 'type' && value) {
        let recognized = false
        for (const piece of value.split(/[;,]/)) {
          const type = TYPE_ALIASES[piece.trim().toLowerCase()]
          if (type) { filters.types.push(type); recognized = true }
        }
        if (recognized) continue
      }
      if (key === 'size') {
        const range = parseSizeFilter(value)
        if (range) { filters.size = range; continue }
      }
      if ((key === 'dm' || key === 'datemodified')) {
        const range = parseDateFilter(value, now)
        if (range) { filters.dm = range; continue }
      }
    }
    if (!token.quoted && isWildcardTerm(text)) {
      terms.push({ text: text.toLowerCase(), exact: false, wildcard: true })
      continue
    }
    let exact = false
    if (!token.quoted && text.startsWith("'") && text.length > 1) { text = text.slice(1); exact = true }
    const lowered = text.toLowerCase()
    if (lowered) terms.push({ text: lowered, exact, wildcard: false })
  }
  const hasFilters = filters.scope !== null || filters.types.length > 0 || filters.exts.length > 0 || Boolean(filters.size) || Boolean(filters.dm) || filters.folders.length > 0
  return { raw, terms, filters, exact: terms.some(term => term.exact), hasFilters, empty: terms.length === 0 && !hasFilters }
}

/* ------------------------------------------------------------------ */
/* rows                                                                */
/* ------------------------------------------------------------------ */

export function rowName(row) {
  return String(row?.type === 'folder' ? (row.name || '') : (row?.file?.name || row?.name || ''))
}

export function rowPath(row) {
  return String(row?.type === 'folder' ? (row.path || '') : (row?.file?.path || row?.path || ''))
}

export function rowModified(row) {
  return Number(row?.type === 'folder' ? row.modified_at : row?.file?.modified_at ?? row?.modified_at) || 0
}

export function rowIsFolder(row) {
  return row?.type === 'folder'
}

function rowFileSize(row) {
  if (row?.type === 'folder') return Number(row.folderSize ?? row.size) || 0
  return Number(row?.file?.size) || 0
}

export function matchesFilters(row, filters) {
  const folder = rowIsFolder(row)
  if (filters.scope === 'file' && folder) return false
  if (filters.scope === 'folder' && !folder) return false
  if (filters.types.length) {
    if (folder) {
      if (!filters.types.includes('folder')) return false
    } else {
      const ext = fileExtension(rowName(row))
      const ok = filters.types.some(type => type !== 'folder' && (TYPE_EXTENSIONS[type] || []).includes(ext))
      if (!ok) return false
    }
  }
  if (filters.exts.length) {
    if (folder) return false
    if (!filters.exts.includes(fileExtension(rowName(row)))) return false
  }
  if (filters.size) {
    if (folder && filters.size[1] !== 0) return false
    const size = folder ? 0 : rowFileSize(row)
    if (size < filters.size[0] || size > filters.size[1]) return false
  }
  if (filters.dm) {
    const time = rowModified(row)
    if (time < filters.dm[0] || time > filters.dm[1]) return false
  }
  if (filters.folders.length) {
    const segments = rowPath(row).toLowerCase().split('/').slice(0, -1)
    for (const wanted of filters.folders) {
      if (!segments.some(segment => segment.includes(wanted))) return false
    }
  }
  return true
}

export function matchRow(row, parsed, options = {}) {
  if (!parsed || parsed.empty) return { matchClass: 0, score: 0 }
  if (!matchesFilters(row, parsed.filters)) return null
  if (!parsed.terms.length) return { matchClass: 0, score: 0 }
  const name = rowName(row)
  const path = rowPath(row)
  let minClass = 99
  let total = 0
  for (const term of parsed.terms) {
    let best = matchName(name, term.text, { exact: term.exact, wildcard: term.wildcard, allowPinyin: !term.exact, allowFuzzy: !term.exact })
    if (!best && options.includePath && path && path !== name) {
      const onPath = matchName(path, term.text, { exact: term.exact, wildcard: term.wildcard, allowPinyin: true, allowFuzzy: false })
      if (onPath) best = { matchClass: Math.min(onPath.matchClass, MATCH_CONTAINS), score: onPath.score * 0.5, pinyin: onPath.pinyin }
    }
    if (!best) return null
    if (best.matchClass < minClass) minClass = best.matchClass
    total += best.score
  }
  return { matchClass: minClass, score: total / parsed.terms.length }
}

// Filter rows by a parsed query, preserving input order (caller sorts afterwards).
export function filterAssetRows(rows, parsed, options = {}) {
  if (!parsed || parsed.empty) return [...(rows || [])]
  const out = []
  for (const row of rows || []) {
    if (matchRow(row, parsed, options)) out.push(row)
  }
  return out
}

export function frecencyWeightOf(snapshot, path) {
  if (!snapshot) return 0
  if (snapshot instanceof Map) return Number(snapshot.get(path)) || 0
  const value = snapshot[path]
  return Number(value) || 0
}

// Filter + rank: match class first (exact > prefix > contains > fuzzy), then match score
// plus a capped frecency bonus, then shorter path, then name.
export function rankAssetRows(rows, parsed, options = {}) {
  if (!parsed || parsed.empty) return [...(rows || [])]
  const frecency = options.frecency || null
  const matched = []
  let index = 0
  for (const row of rows || []) {
    const match = matchRow(row, parsed, options)
    if (match) {
      const bonus = frecency && parsed.terms.length ? Math.min(20, frecencyWeightOf(frecency, rowPath(row)) * 20) : 0
      matched.push({ row, matchClass: match.matchClass, score: match.score + bonus, pathLength: rowPath(row).length, index })
    }
    index += 1
  }
  if (parsed.terms.length) {
    matched.sort((a, b) => b.matchClass - a.matchClass
      || b.score - a.score
      || a.pathLength - b.pathLength
      || collator.compare(rowName(a.row), rowName(b.row))
      || a.index - b.index)
  } else {
    matched.sort((a, b) => a.index - b.index)
  }
  return matched.map(item => item.row)
}

/* ------------------------------------------------------------------ */
/* sorting                                                             */
/* ------------------------------------------------------------------ */

export function defaultSortDirection(key) {
  return DEFAULT_DIRECTION[key] || 'asc'
}

export function normalizeSortKeys(input = {}) {
  let keys = []
  if (Array.isArray(input.sortKeys) && input.sortKeys.length) keys = input.sortKeys
  else if (input.sortKey) keys = [{ key: input.sortKey, direction: input.sortDirection }]
  const seen = new Set()
  const out = []
  for (const item of keys) {
    const key = String(item?.key || '')
    if (!SORT_COLUMNS.includes(key) || seen.has(key)) continue
    seen.add(key)
    out.push({ key, direction: item?.direction === 'desc' ? 'desc' : 'asc' })
    if (out.length === MAX_SORT_KEYS) break
  }
  return out
}

function sortValue(row, key, labelOf) {
  if (key === 'name') return rowName(row)
  if (key === 'modified') return rowModified(row)
  if (key === 'size') return rowFileSize(row)
  if (key === 'kind') {
    if (rowIsFolder(row)) return '文件夹'
    if (typeof labelOf === 'function') return String(labelOf(row.file) || '')
    return String(row?.file?.kind || '')
  }
  return ''
}

function compareValue(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a < b ? -1 : 1
  return collator.compare(String(a), String(b))
}

// spec: { sortKey, sortDirection } or { sortKeys: [{key,direction}], foldersFirst, labelOf }
export function sortRows(rows, spec = {}) {
  const keys = normalizeSortKeys(spec)
  const items = (rows || []).map((row, index) => ({ row, index }))
  if (!keys.length) return items.map(item => item.row)
  const foldersFirst = spec.foldersFirst === true
  const labelOf = spec.labelOf
  items.sort((left, right) => {
    if (foldersFirst) {
      const leftFolder = rowIsFolder(left.row)
      const rightFolder = rowIsFolder(right.row)
      if (leftFolder !== rightFolder) return leftFolder ? -1 : 1
    }
    for (const { key, direction } of keys) {
      const compared = compareValue(sortValue(left.row, key, labelOf), sortValue(right.row, key, labelOf))
      if (compared) return direction === 'desc' ? -compared : compared
    }
    const byName = collator.compare(rowName(left.row), rowName(right.row))
    return byName || left.index - right.index
  })
  return items.map(item => item.row)
}

/* ------------------------------------------------------------------ */
/* per-folder view memory                                             */
/* ------------------------------------------------------------------ */

const VIEW_MEMORY_LIMIT = 1000

export function folderViewLocationKey({ localPath = '', sourceId = null, path = '' } = {}) {
  if (localPath) return `local:${localPath}`
  if (sourceId === null || sourceId === undefined) return 'src:all'
  return `src:${sourceId}:${path || ''}`
}

export function normalizeFolderViews(input, limit = VIEW_MEMORY_LIMIT) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const out = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof key !== 'string' || !key || key.length > 2000) continue
    const sortKeys = normalizeSortKeys(value)
    if (!sortKeys.length) continue
    out[key] = { sortKeys }
  }
  const keys = Object.keys(out)
  if (keys.length > limit) {
    return Object.fromEntries(keys.slice(keys.length - limit).map(key => [key, out[key]]))
  }
  return out
}

export function resolveFolderView(views, key) {
  if (!views || typeof views !== 'object' || !key) return null
  if (views[key]) return { ...views[key] }
  if (key.startsWith('local:')) {
    let path = key.slice('local:'.length).replace(/\/+$/, '') || '/'
    while (path.length > 1) {
      const slash = path.lastIndexOf('/')
      if (slash < 0) break
      path = slash === 0 ? '/' : path.slice(0, slash)
      const candidate = views[`local:${path}`]
      if (candidate) return { ...candidate }
    }
    return null
  }
  const match = /^src:(\d+):(.*)$/.exec(key)
  if (match) {
    let path = match[2]
    while (path) {
      const slash = path.lastIndexOf('/')
      path = slash >= 0 ? path.slice(0, slash) : ''
      const candidate = views[`src:${match[1]}:${path}`]
      if (candidate) return { ...candidate }
    }
  }
  return null
}

export function recordFolderView(views, key, view, limit = VIEW_MEMORY_LIMIT) {
  const next = { ...(views || {}) }
  delete next[key]
  next[key] = { sortKeys: normalizeSortKeys(view) }
  const keys = Object.keys(next)
  if (keys.length > limit) for (const old of keys.slice(0, keys.length - limit)) delete next[old]
  return next
}
