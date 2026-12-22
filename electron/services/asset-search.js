const assetQuery = require('../shared/asset-query.mjs')

const ASSET_STATE = `CASE
  WHEN s.state = 'offline' THEN 'offline'
  WHEN s.state = 'partial' AND (s.scan_at IS NULL OR a.seen_at < s.scan_at) THEN 'available'
  WHEN a.present = 0 THEN 'missing'
  WHEN a.cloud_only = 1 THEN 'online'
  ELSE 'available' END`

// 候选上限：命中过多时（例如 "data" 命中上百万行）不再全量排序，按 SQLite 选定的索引顺序
//（最近修改优先）取前 N 条，返回 truncated 让 UI 提示缩小范围。排名 12k 行约 40ms。
const SEARCH_CANDIDATE_LIMIT = 12000
const NON_ASCII_PATTERN = /[^\x00-\x7F]/

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, ch => `\\${ch}`)
}

function buildSearchClauses(parsed) {
  const clauses = []
  const params = []
  for (const term of parsed.terms) {
    if (term.wildcard) {
      const pattern = escapeLike(term.text).replace(/\*/g, '%').replace(/\?/g, '_')
      clauses.push("(lower(a.name) LIKE ? ESCAPE '\\' OR lower(a.path) LIKE ? ESCAPE '\\')")
      params.push(pattern, pattern)
    } else if (term.exact) {
      clauses.push("(a.name LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\')")
      params.push(term.text, `${escapeLike(term.text)}.%`)
    } else {
      const pattern = `%${escapeLike(term.text)}%`
      // pinyin 列只存 ASCII 拼音，中文/非 ASCII 关键词不可能命中，省掉一次百万行 LIKE。
      if (NON_ASCII_PATTERN.test(term.text)) {
        clauses.push("(a.name LIKE ? ESCAPE '\\' OR a.path LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')")
        params.push(pattern, pattern, pattern)
      } else {
        clauses.push("(a.name LIKE ? ESCAPE '\\' OR a.path LIKE ? ESCAPE '\\' OR a.pinyin LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')")
        params.push(pattern, pattern, pattern, pattern)
      }
    }
  }
  const filters = parsed.filters
  if (filters.types.length) {
    const exts = [...new Set(filters.types.flatMap(type => assetQuery.TYPE_EXTENSIONS[type] || []))]
    if (!exts.length) return { empty: true }
    clauses.push(`(${exts.map(() => "lower(a.name) LIKE ? ESCAPE '\\'").join(' OR ')})`)
    for (const ext of exts) params.push(`%.${escapeLike(ext)}`)
  }
  if (filters.exts.length) {
    clauses.push(`(${filters.exts.map(() => "lower(a.name) LIKE ? ESCAPE '\\'").join(' OR ')})`)
    for (const ext of filters.exts) params.push(`%.${escapeLike(ext)}`)
  }
  if (filters.size) {
    clauses.push('a.size >= ? AND a.size <= ?')
    params.push(filters.size[0], filters.size[1])
  }
  if (filters.dm) {
    clauses.push('a.modified_at >= ? AND a.modified_at <= ?')
    params.push(filters.dm[0], filters.dm[1])
  }
  for (const folder of filters.folders) {
    clauses.push("lower(a.path) LIKE ? ESCAPE '\\'")
    params.push(`%/${escapeLike(folder)}/%`)
  }
  return { clauses, params }
}

function searchAssetsWithDb(db, projectId, parsed, options = {}) {
  if (!parsed || parsed.empty) return { rows: [], total: 0, truncated: false }
  if (parsed.filters?.scope === 'folder') return { rows: [], total: 0, truncated: false }
  const built = buildSearchClauses(parsed)
  if (built.empty) return { rows: [], total: 0, truncated: false }
  const id = Number(projectId)
  if (!Number.isSafeInteger(id) || id <= 0) return { rows: [], total: 0, truncated: false }
  const where = built.clauses.length ? `AND ${built.clauses.join(' AND ')}` : ''
  // 不加 ORDER BY：JS 侧 rankAssetRows/sortRows 会重新排序；省掉 ORDER BY 后 SQLite 可在凑够
  // LIMIT 候选时提前结束扫描（命中很多的搜索不再全表扫描 + 临时排序）。
  const files = db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
    FROM assets a JOIN sources s ON s.id = a.source_id
    WHERE s.project_id = ? AND (a.present = 1 OR s.kind = 'file') ${where}
    LIMIT ?`).all(id, ...built.params, SEARCH_CANDIDATE_LIMIT + 1)
  const truncated = files.length > SEARCH_CANDIDATE_LIMIT
  if (truncated) files.length = SEARCH_CANDIDATE_LIMIT
  const rows = files.map(file => ({ type: 'file', key: `a:${file.id}`, name: file.name, file }))
  const engine = parsed.terms.length
    ? assetQuery.rankAssetRows(rows, parsed, { includePath: true, frecency: options.frecency })
    : assetQuery.sortRows(rows, { sortKeys: options.sortKeys, sortKey: options.sortKey, sortDirection: options.sortDirection, foldersFirst: false })
  const total = engine.length
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(total, Math.floor(options.limit)) : total
  return { rows: engine.slice(0, limit), total, truncated, candidateLimit: SEARCH_CANDIDATE_LIMIT }
}

module.exports = { ASSET_STATE, SEARCH_CANDIDATE_LIMIT, searchAssetsWithDb }
