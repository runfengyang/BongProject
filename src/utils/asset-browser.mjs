const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })
const compareName = (a, b) => collator.compare(a.name, b.name)

export function parentAssetPath(path) {
  const value = String(path || '')
  return value.includes('/') ? value.slice(0, value.lastIndexOf('/')) : ''
}

function sortNode(node) {
  if (node.type === 'file') return node
  const children = [...node.children.values()]
    .sort((a, b) => a.type === b.type ? compareName(a, b) : a.type === 'folder' ? -1 : 1)
    .map(sortNode)
  return { ...node, children }
}

function ensureFolderNode(root, sourceId, path, folderMeta = null) {
  let node = root
  let prefix = ''
  for (const segment of String(path || '').split('/').filter(Boolean)) {
    prefix = prefix ? `${prefix}/${segment}` : segment
    const key = `f:${sourceId}:${prefix}`
    const meta = folderMeta?.get(`${sourceId}:${prefix}`)
    if (!node.children.has(key)) {
      node.children.set(key, { key, type: 'folder', name: segment, path: prefix, modified_at: meta?.modified_at || 0, source: root.source, children: new Map() })
    } else if (meta?.modified_at) {
      node.children.get(key).modified_at = meta.modified_at
    }
    node = node.children.get(key)
  }
  return node
}

export function buildAssetTree(sources, assets, folders = []) {
  const roots = sources.map(source => ({ key: `s:${source.id}`, type: 'folder', name: source.name, path: '', modified_at: 0, source, children: new Map() }))
  const bySource = new Map(roots.map(root => [root.source.id, root]))
  const folderMeta = new Map(folders.map(folder => [`${folder.source_id}:${folder.path}`, folder]))
  for (const folder of folders) {
    const root = bySource.get(folder.source_id)
    if (root) ensureFolderNode(root, folder.source_id, folder.path, folderMeta)
  }
  for (const file of assets) {
    const root = bySource.get(file.source_id)
    if (!root) continue
    const segments = String(file.path || '').split('/').filter(Boolean)
    const parent = ensureFolderNode(root, file.source_id, segments.slice(0, -1).join('/'), folderMeta)
    parent.children.set(`a:${file.id}`, { key: `a:${file.id}`, type: 'file', name: file.name, file })
  }
  return roots.map(sortNode)
}

export function findAssetNode(forest, sourceId, path = '') {
  let node = forest.find(root => root.source.id === sourceId) || null
  if (!node || !path) return node
  for (const segment of path.split('/')) {
    node = node.children.find(child => child.type === 'folder' && child.name === segment) || null
    if (!node) return null
  }
  return node
}

function insertTreeNode(children, node) {
  let low = 0
  let high = children.length
  while (low < high) {
    const middle = (low + high) >> 1
    const current = children[middle]
    const order = current.type === node.type ? compareName(current, node) : current.type === 'folder' ? -1 : 1
    if (order <= 0) low = middle + 1
    else high = middle
  }
  children.splice(low, 0, node)
}

export function buildAssetIndex(forest) {
  const index = new Map()
  const walk = node => {
    index.set(node.key, node)
    for (const child of node.children || []) if (child.type === 'folder') walk(child)
  }
  for (const root of forest || []) walk(root)
  return index
}

export function ensureTreeFolder(index, sourceId, folderPath, meta = null) {
  let node = index.get(`s:${sourceId}`)
  if (!node) return null
  let prefix = ''
  for (const segment of String(folderPath || '').split('/').filter(Boolean)) {
    prefix = prefix ? `${prefix}/${segment}` : segment
    const key = `f:${sourceId}:${prefix}`
    let next = index.get(key)
    if (!next) {
      next = { key, type: 'folder', name: segment, path: prefix, modified_at: meta?.modified_at || 0, source: node.source, children: [] }
      index.set(key, next)
      insertTreeNode(node.children, next)
    } else if (meta?.modified_at) {
      next.modified_at = meta.modified_at
    }
    node = next
  }
  return node
}

export function insertTreeFile(index, file) {
  const parent = ensureTreeFolder(index, file.source_id, parentAssetPath(file.path))
  if (!parent) return
  insertTreeNode(parent.children, { key: `a:${file.id}`, type: 'file', name: file.name, file })
}

export function removeTreePath(index, sourceId, relativePath) {
  const rootKey = `s:${sourceId}`
  if (!index.has(rootKey)) return
  if (!relativePath) {
    index.get(rootKey).children = []
    for (const key of [...index.keys()]) if (key.startsWith(`f:${sourceId}:`)) index.delete(key)
    return
  }
  for (const key of [...index.keys()]) {
    if (key === `f:${sourceId}:${relativePath}` || key.startsWith(`f:${sourceId}:${relativePath}/`)) index.delete(key)
  }
  const parentPath = parentAssetPath(relativePath)
  const parent = index.get(parentPath ? `f:${sourceId}:${parentPath}` : rootKey)
  if (!parent) return
  parent.children = parent.children.filter(child => child.type === 'folder' ? child.path !== relativePath : child.file.path !== relativePath)
}

export function pruneAssetHistory(history, forest) {
  return (Array.isArray(history) ? history : []).filter(entry => {
    if (typeof entry?.localPath === 'string') return entry.localPath.startsWith('/')
    return entry?.sourceId === null || Boolean(findAssetNode(forest, entry?.sourceId, entry?.path || ''))
  })
}

const FILE_TYPE_LABELS = {
  pdf: 'PDF',
  md: 'Markdown',
  markdown: 'Markdown',
  qmd: 'Markdown',
  rmd: 'Markdown',
  tex: 'LaTeX',
  bib: 'BibTeX',
  txt: '文本',
  rtf: 'RTF',
  doc: 'Word',
  docx: 'Word',
  odt: 'OpenDocument',
  pages: 'Pages',
  csv: 'CSV',
  tsv: 'TSV',
  parquet: 'Parquet',
  feather: 'Feather',
  dta: 'Stata 数据',
  sav: 'SPSS 数据',
  rds: 'R 数据',
  xls: 'Excel',
  xlsx: 'Excel',
  numbers: 'Numbers',
  json: 'JSON',
  jsonl: 'JSON Lines',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  py: 'Python',
  ipynb: 'Jupyter Notebook',
  r: 'R',
  do: 'Stata 脚本',
  m: 'MATLAB',
  jl: 'Julia',
  c: 'C',
  h: 'C 头文件',
  cpp: 'C++',
  rs: 'Rust',
  js: 'JavaScript',
  mjs: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  sql: 'SQL',
  sh: 'Shell 脚本',
  png: 'PNG 图片',
  jpg: 'JPEG 图片',
  jpeg: 'JPEG 图片',
  gif: 'GIF 图片',
  webp: 'Web 图片',
  tif: 'TIFF 图片',
  tiff: 'TIFF 图片',
  svg: 'SVG 图片',
  eps: 'EPS 图片',
  ppt: 'PowerPoint',
  pptx: 'PowerPoint',
  key: 'Keynote',
  mp4: '视频',
  mov: '视频',
  webm: '视频',
  zip: 'ZIP 压缩包',
  tar: 'TAR 压缩包',
  gz: 'GZ 压缩包',
  db: '数据库',
  sqlite: '数据库',
  sqlite3: '数据库',
  h5: 'HDF5',
  mat: 'MAT 数据'
}

export function assetTypeLabel(file) {
  const name = String(file?.name || '')
  const index = name.lastIndexOf('.')
  const extension = index > 0 ? name.slice(index + 1).toLowerCase() : ''
  if (extension && FILE_TYPE_LABELS[extension]) return FILE_TYPE_LABELS[extension]
  const kinds = { paper: '文稿', data: '数据', code: '代码', output: '产出', other: '文件' }
  return kinds[file?.kind] || '文件'
}

export function sortAssetRows(rows, key = 'name', direction = 'asc') {
  const factor = direction === 'desc' ? -1 : 1
  const items = rows.map((row, index) => {
    const value = row.type === 'folder'
      ? key === 'modified' ? Number(row.modified_at) || 0 : key === 'size' ? 0 : key === 'kind' ? '文件夹' : row.name
      : key === 'size' ? row.file.size : key === 'modified' ? row.file.modified_at : key === 'kind' ? assetTypeLabel(row.file) : row.name
    return { row, index, value, name: row.name }
  })
  items.sort((left, right) => {
    const compared = typeof left.value === 'number' && typeof right.value === 'number'
      ? left.value - right.value
      : collator.compare(String(left.value), String(right.value))
    if (compared) return compared * factor
    const byName = collator.compare(left.name, right.name)
    return byName || left.index - right.index
  })
  return items.map(item => item.row)
}

export function moveArrayItem(items, from, to) {
  if (!Array.isArray(items) || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) return [...(Array.isArray(items) ? items : [])]
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export function favoriteWorkbenchTarget(item, sources = []) {
  if (!item) return null
  if (item.type === 'local-file' || item.type === 'local-dir') {
    const path = String(item.path || '')
    if (!path.startsWith('/')) return null
    return { type: item.type === 'local-dir' ? 'dir' : 'local', path, name: item.name || '' }
  }
  if (item.type === 'file' && item.file) {
    const file = item.file
    if (file.state !== 'available' && file.state !== 'unknown') return null
    return { type: 'asset', assetId: file.id, name: file.name, kind: file.kind, path: file.path }
  }
  if (item.type === 'folder' && item.node) {
    const source = (Array.isArray(sources) ? sources : []).find(entry => entry.id === (item.node.sourceId ?? item.node.source?.id))
    if (!source || source.state === 'offline') return null
    const relative = String(item.node.path || '')
    const path = relative ? `${String(source.path || '').replace(/\/+$/, '')}/${relative}` : source.path
    return { type: 'dir', path, name: item.node.name || relative.split('/').pop() || source.name }
  }
  return null
}

export function folderWorkbenchTarget(node, sources = []) {
  if (!node) return null
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry.id === (node.sourceId ?? node.source?.id))
  if (!source || !source.path) return null
  const relative = String(node.path || '')
  const path = relative ? `${String(source.path).replace(/\/+$/, '')}/${relative}` : source.path
  return { type: 'dir', path, name: node.name || relative.split('/').pop() || source.name }
}

export function targetWorkbenchTarget(target, sources = []) {
  if (!target) return null
  if (target.type === 'file' && target.file) {
    const file = target.file
    return { type: 'asset', assetId: file.id, name: file.name, kind: file.kind, path: file.path }
  }
  if (target.type === 'folder') return folderWorkbenchTarget(target.node, sources)
  if (target.type === 'localRow' && target.row) {
    const row = target.row
    const path = String(row.type === 'folder' ? (row.localPath || row.path || '') : (row.localPath || row.file?.path || row.path || ''))
    if (!path.startsWith('/')) return null
    return { type: row.type === 'folder' ? 'dir' : 'local', path, name: row.name || '' }
  }
  if (target.type === 'favorite') return favoriteWorkbenchTarget(target.item, sources)
  return null
}

export function normalizeAssetBrowserState(input = {}) {
  const favorites = []
  const seen = new Set()
  for (const key of Array.isArray(input.favorites) ? input.favorites : []) {
    if (typeof key !== 'string' || key.length > 2000 || seen.has(key)) continue
    const file = /^file:[1-9]\d*$/.test(key)
    const folder = /^folder:([1-9]\d*):(.*)$/.exec(key)
    const folderPath = folder ? folder[2] : ''
    const validFolder = folder && (folderPath === '' || folderPath.split('/').every(segment => segment && segment !== '.' && segment !== '..'))
    const local = /^local-(dir|file):\/.+/.test(key) && !key.includes('\0')
    if (!file && !validFolder && !local) continue
    seen.add(key)
    favorites.push(key)
    if (favorites.length === 60) break
  }
  return { favorites, inspector: input.inspector === true }
}
