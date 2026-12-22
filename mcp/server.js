const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { z } = require('zod')
const { McpServer, ResourceTemplate } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { ocrPdf, ocrText } = require('../electron/services/pdf-ocr-service')
const { normalizeExternalUrl, openExternalBrowser, requestBrowserOpen } = require('../electron/services/browser-bridge-service')
const { requestPdfEdit } = require('../electron/services/pdf-edit-bridge-service')
const { createServices, resolveConfig } = require('./context')

if (process.versions.electron && process.env.ELECTRON_RUN_AS_NODE !== '1') {
  try {
    const { app } = require('electron')
    const hideDock = () => {
      try { app.setActivationPolicy?.('accessory'); app.dock?.hide?.() } catch { /* ignore */ }
    }
    hideDock()
    app.whenReady?.().then(hideDock).catch(() => {})
  } catch { /* 非 Electron 主进程时忽略 */ }
}

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.tex', '.bib', '.txt', '.py', '.r', '.do', '.m', '.jl', '.c', '.cpp', '.h', '.rs', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.sql', '.sas', '.sh', '.zsh', '.toml', '.yaml', '.yml', '.json', '.log', '.html', '.css', '.scss', '.xml', '.ini', '.cfg', '.conf', '.rmd', '.qmd', '.ipynb'])
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
const PDF_METHODS = ['annotate', 'pages', 'pageplan', 'reorder', 'extract', 'text.edit', 'forms.fill', 'forms.flatten', 'redact.apply']
const PDF_SUFFIX = { annotate: '-annotated', pages: '-edited', pageplan: '-edited', reorder: '-edited', extract: '-extracted', 'text.edit': '-text-edited', 'forms.fill': '-filled', 'forms.flatten': '-flattened', 'redact.apply': '-redacted' }

const id = description => z.number().int().positive().describe(description)
const fileRef = z.object({
  type: z.enum(['asset', 'literature']).describe('asset：项目资产；literature：文献附件'),
  assetId: id('资产 ID').optional(),
  itemId: id('文献 ID').optional()
}).superRefine((value, ctx) => {
  if (value.type === 'asset' && !value.assetId) ctx.addIssue({ code: 'custom', message: 'asset 引用需要 assetId' })
  if (value.type === 'literature' && !value.itemId) ctx.addIssue({ code: 'custom', message: 'literature 引用需要 itemId' })
})
const sessionChanges = z.object({
  title: z.string().min(1).max(200).optional(),
  is_pinned: z.boolean().optional(),
  is_archived: z.boolean().optional()
}).refine(value => Object.keys(value).length > 0, '至少提供一个修改字段')

function jsonText(value) {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}
function ok(value) {
  return { content: [{ type: 'text', text: jsonText(value) }] }
}
function fail(error) {
  return { content: [{ type: 'text', text: `错误：${String(error?.message || error)}` }], isError: true }
}
function registerTool(server, name, config, handler) {
  server.registerTool(name, {
    title: config.title || name,
    description: config.description,
    inputSchema: config.inputSchema || {},
    annotations: config.annotations
  }, async (args, extra) => {
    try {
      return ok(await handler(args, extra))
    } catch (error) {
      return fail(error)
    }
  })
}
function resourceText(uri, value) {
  return { contents: [{ uri: uri.href, mimeType: 'application/json', text: jsonText(value) }] }
}
function resolveRef(context, projectId, ref) {
  if (!ref || !['asset', 'literature'].includes(ref.type)) throw new Error('无效的文件引用')
  return ref.type === 'asset'
    ? context.assets.resolveAsset(projectId, ref.assetId)
    : context.literature.resolveAttachment(projectId, ref.itemId)
}
function assertOutput(input, output) {
  if (!output) throw new Error('缺少输出路径')
  if (path.resolve(input) === path.resolve(output)) throw new Error('不能覆盖原文件，请选择其他输出路径')
}
async function ensureParent(filePath) {
  await fsp.mkdir(path.dirname(path.resolve(filePath)), { recursive: true })
}
function defaultOutput(input, suffix, extension = '') {
  const base = path.basename(input, path.extname(input))
  return path.join(path.dirname(input), `${base}${suffix}${extension}`)
}
async function resolvePdf(context, projectId, ref) {
  const file = await resolveRef(context, projectId, ref)
  if (path.extname(file.path).toLowerCase() !== '.pdf') throw new Error('该引用不是 PDF 文件')
  return file
}
function readOcrConfig(context) {
  try { return JSON.parse(fs.readFileSync(path.join(context.config.userData, 'pdf-ocr.json'), 'utf8')) } catch { return {} }
}
function ocrFontFor(languages) {
  return [
    languages.includes('chi_sim') ? '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' : '',
    path.join(process.resourcesPath || '', 'pdf-engine', 'fonts', 'LiberationSans-Regular.ttf'),
    path.join(__dirname, '..', 'pdf-engine', 'publish', 'fonts', 'LiberationSans-Regular.ttf')
  ].filter(Boolean).find(candidate => fs.existsSync(candidate)) || ''
}
function ocrModelsFor(directory, languages) {
  return directory ? languages.filter(language => fs.existsSync(path.join(directory, `${language}.kpocr`))) : []
}
function toolAvailable(context, name) {
  return [
    path.join(process.resourcesPath || '', 'ocr', 'bin', name),
    path.join(__dirname, '..', 'ocr-runtime', 'bin', name),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ].some(candidate => fs.existsSync(candidate.endsWith(name) ? candidate : path.join(candidate, name))) || false
}
function openTarget(context, action, target) {
  const command = process.platform === 'darwin' ? (action === 'reveal' ? '/usr/bin/open' : '/usr/bin/open') : (process.platform === 'win32' ? 'explorer' : 'xdg-open')
  const args = action === 'reveal' && process.platform === 'darwin' ? ['-R', target] : [target]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
  return { opened: true, action, path: target }
}
function projectOverview(context, projectId) {
  const project = context.database.getProject(projectId)
  const workspace = context.database.getWorkspace(projectId)
  const assets = context.database.listAssets(projectId, { page: 1 })
  const literature = context.literature.listItems(projectId)
  const notes = context.notes.list(projectId)
  const chats = context.chats.listSessions(projectId)
  return {
    project,
    sources: workspace.sources,
    counts: {
      assets: assets.total,
      literature: literature.length,
      notes: notes.notes.length,
      chats: chats.length,
      chatsArchived: chats.filter(item => item.is_archived).length
    },
    recentAssets: assets.assets.slice(0, 12),
    literature: literature.slice(0, 12),
    notes: {
      linked: notes.linked,
      available: notes.available,
      error: notes.error,
      items: notes.notes.slice(0, 12).map(note => ({ id: note.id, title: note.title, category: note.category, is_pinned: note.is_pinned, is_archived: note.is_archived, updated_at: note.updated_at }))
    },
    chats: chats.slice(0, 12)
  }
}


async function fetchPaper(context, paperId) {
  const raw = String(paperId || '').trim()
  if (!raw) throw new Error('缺少论文 ID（paper_search 返回的 id）')
  if (raw.startsWith('rr:')) {
    const rowId = Number(raw.slice(3))
    if (!Number.isSafeInteger(rowId) || rowId <= 0) throw new Error('无效的论文 ID')
    const detail = await context.paperWatch.invoke('get_paper', { rowId })
    const paper = detail?.paper
    if (!paper) throw new Error('没有找到这篇论文')
    return {
      id: raw,
      title: paper.title,
      authors: paper.authors || [],
      journal: paper.journal_name || paper.journal || 'Working Paper',
      journal_code: paper.journal || 'WP',
      year: null,
      doi: '',
      url: paper.paper_url || paper.ssrn_url || '',
      bibtex_url: '',
      volume: '',
      issue: '',
      pages: '',
      open_access: false,
      rr_status: paper.status || '',
      rr_row_id: paper.row_id,
      abstract: paper.evidence_excerpt || '',
      rr: {
        row_id: paper.row_id,
        status: paper.status || '',
        status_group: paper.status_group || '',
        evidence_url: paper.evidence_url || '',
        paper_url: paper.paper_url || '',
        first_seen: paper.first_seen || '',
        source_author: paper.source_author || ''
      }
    }
  }
  const detail = await context.paperWatch.invoke('get_library_paper', { id: raw })
  const paper = detail?.paper
  if (!paper) throw new Error('没有找到这篇论文')
  const journalCode = paper.journal_code || ''
  const isWorkingPaper = journalCode === 'WP' || paper.journal === 'Working Paper'
  return {
    id: paper.id,
    title: paper.title,
    authors: paper.authors || [],
    journal: isWorkingPaper ? 'Working Paper' : paper.journal || journalCode,
    journal_code: journalCode,
    year: paper.year ?? null,
    doi: paper.doi || '',
    url: detail.url || (paper.doi ? `https://doi.org/${paper.doi}` : ''),
    bibtex_url: detail.bibtex_url || '',
    volume: detail.volume || '',
    issue: detail.issue || '',
    pages: detail.pages || '',
    open_access: Boolean(paper.open_access),
    rr_status: paper.rr_status || '',
    rr_row_id: paper.rr_row_id ?? null,
    abstract: detail.abstract_text || paper.abstract_text || '',
    rr: detail.rr || null
  }
}

const BOOKMARK_LIMIT = 600
const BOOKMARK_FOLDER_LIMIT = 40
function normalizeBookmarkUrl(value) {
  const raw = String(value || '').trim()
  if (!raw) throw new Error('请提供网址 url')
  let parsed
  try { parsed = new URL(raw) } catch { throw new Error(`无效的网址：${raw}`) }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('书签只支持 http/https 网址')
  return parsed.href
}
function bookmarkView(state) {
  const folderName = new Map((state.bookmarkFolders || []).map(folder => [folder.id, folder.name]))
  return {
    projectId: state.projectId,
    folders: (state.bookmarkFolders || []).map(folder => ({
      id: folder.id,
      name: folder.name,
      count: state.bookmarks.filter(item => item.folderId === folder.id).length
    })),
    bookmarks: state.bookmarks.map(item => ({
      key: item.key,
      type: item.type,
      name: item.name || '',
      url: item.url || '',
      folderId: item.folderId && folderName.has(item.folderId) ? item.folderId : '',
      folder: item.folderId && folderName.has(item.folderId) ? folderName.get(item.folderId) : '',
      ...(item.path ? { path: item.path } : {})
    })),
    total: state.bookmarks.length
  }
}
function saveBookmarks(context, projectId, state) {
  context.database.saveWorkbench(projectId, {
    files: state.files,
    active: state.active,
    history: state.history,
    cursor: state.cursor,
    bookmarks: state.bookmarks,
    bookmarkFolders: state.bookmarkFolders,
    importedChromeUrls: state.importedChromeUrls,
    webHistory: state.webHistory,
    scroll: state.scroll
  })
  return context.database.getWorkbench(projectId)
}
function findBookmark(state, { key, url }) {
  if (key) return state.bookmarks.find(item => item.key === key) || null
  if (url) {
    const target = String(url).trim().toLowerCase()
    return state.bookmarks.find(item => String(item.url || '').toLowerCase() === target) || null
  }
  return null
}

function createMcpServer(context, options = {}) {
  const server = new McpServer({ name: 'bongproject', version: '0.1.0' }, {
    instructions: 'BongProject 本地项目工作台。先调用 project_overview 获取项目上下文；文件统一用 {type:"asset",assetId} 或 {type:"literature",itemId} 引用通过 file_* 工具读写。删除类资产操作返回 undo.token，可用 asset_undo 回退。'
  })
  const projectId = id('项目 ID')
  const read = { readOnlyHint: true, openWorldHint: false }
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

  registerTool(server, 'project_list', {
    title: '列出项目', description: '列出 BongProject 中全部项目、状态、焦点、最近文件和统计。', annotations: read
  }, () => context.database.listProjects())
  registerTool(server, 'project_get', {
    title: '读取项目', description: '读取单个项目详情。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => context.database.getProject(projectId))
  registerTool(server, 'project_save', {
    title: '新建或更新项目', description: '新建项目或更新现有项目；传 id 表示更新。', inputSchema: {
      id: id('项目 ID，更新时传入').optional(),
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(2000).optional(),
      status: z.enum(['探索中', '未开始', '进行中', '已暂停', '已完成']).optional(),
      priority: z.enum(['高', '中', '低']).optional(),
      overview: z.string().max(50000).optional(),
      progress: z.string().max(50000).optional(),
      start_date: z.string().nullable().optional(),
      due_date: z.string().nullable().optional()
    }, annotations: write
  }, input => context.database.saveProject(input))
  registerTool(server, 'project_explore', {
    title: '推进探索项目', description: 'promote 孵化探索，fail 结束探索并记录原因，reopen 重新探索。', inputSchema: {
      projectId,
      action: z.enum(['promote', 'fail', 'reopen']),
      reason: z.string().max(500).optional()
    }, annotations: write
  }, ({ projectId, action, reason }) => context.database.exploreProject(projectId, action, reason))
  registerTool(server, 'project_focus', {
    title: '设置焦点项目', description: '设置或取消项目焦点。', inputSchema: { projectId, focused: z.boolean() }, annotations: write
  }, ({ projectId, focused }) => context.database.setProjectFocus(projectId, focused))
  registerTool(server, 'project_import_bongmaster', {
    title: '从 BongMaster 导入项目', description: '从本机 BongMaster 数据库导入项目元数据，不读取便签或文件。', annotations: write
  }, () => {
    if (!fs.existsSync(context.config.bongmasterPath)) throw new Error(`找不到 BongMaster 数据库：${context.config.bongmasterPath}`)
    return context.database.importProjects(context.config.bongmasterPath)
  })
  registerTool(server, 'project_overview', {
    title: '项目工作区总览', description: '汇总项目、来源、资产、文献、便签、对话和最近内容，适合作为 AI 上下文入口。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => projectOverview(context, projectId))

  registerTool(server, 'source_list', {
    title: '列出项目来源', description: '列出项目关联的目录/文件来源和状态。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => context.database.getWorkspace(projectId))
  registerTool(server, 'source_add', {
    title: '添加项目来源', description: '将本机目录或文件关联到项目并建立索引，不需要文件选择框。', inputSchema: {
      projectId,
      path: z.string().describe('本机绝对路径'),
      kind: z.enum(['directory', 'file'])
    }, annotations: write
  }, async ({ projectId, path: candidate, kind }) => {
    const sourceId = await context.assets.link(projectId, candidate, kind)
    return { ...context.database.getWorkspace(projectId), selectedId: sourceId }
  })
  registerTool(server, 'source_reconnect', {
    title: '重连项目来源', description: '把已有来源重新指向新的本机路径并重建索引。', inputSchema: { projectId, sourceId: id('来源 ID'), path: z.string() }, annotations: write
  }, async ({ projectId, sourceId, path: candidate }) => {
    await context.assets.reconnect(projectId, sourceId, candidate)
    return context.database.getWorkspace(projectId)
  })
  registerTool(server, 'source_unlink', {
    title: '解除项目来源', description: '解除目录/文件关联，不会删除原件。', inputSchema: { projectId, sourceId: id('来源 ID') }, annotations: destructive
  }, ({ projectId, sourceId }) => {
    context.assets.unlink(projectId, sourceId)
    return context.database.getWorkspace(projectId)
  })
  registerTool(server, 'source_refresh', {
    title: '刷新来源索引', description: '重新扫描一个来源或全部来源。', inputSchema: { projectId, sourceId: id('来源 ID').optional() }, annotations: write
  }, async ({ projectId, sourceId }) => {
    await context.assets.refresh(projectId, sourceId ?? null)
    return context.database.getWorkspace(projectId)
  })
  registerTool(server, 'source_check', {
    title: '检查来源可用性', description: '检查来源路径、设备和在线状态。', inputSchema: { projectId }, annotations: read
  }, async ({ projectId }) => {
    await context.assets.check(projectId)
    return context.database.getWorkspace(projectId)
  })

  registerTool(server, 'asset_list', {
    title: '分页列出资产', description: '按来源、类型和关键词搜索项目文件，每页最多 80 条。', inputSchema: {
      projectId,
      sourceId: id('来源 ID').optional(),
      kind: z.enum(['paper', 'data', 'code', 'output', 'other']).optional(),
      query: z.string().max(200).optional(),
      page: z.number().int().positive().optional()
    }, annotations: read
  }, ({ projectId, ...filter }) => context.database.listAssets(projectId, filter))
  registerTool(server, 'asset_transfer', {
    title: '复制或移动文件', description: '在项目来源之间复制或移动文件/文件夹。', inputSchema: {
      projectId,
      operation: z.enum(['copy', 'move']),
      sourceId: id('来源 ID'),
      path: z.string().describe('来源内相对路径'),
      targetSourceId: id('目标来源 ID'),
      targetPath: z.string().describe('目标文件夹相对路径，根目录传空字符串').optional()
    }, annotations: write
  }, async ({ projectId, operation, ...input }) => {
    const result = operation === 'copy' ? await context.assets.copyEntry(projectId, input) : await context.assets.moveEntry(projectId, input)
    const unchanged = operation === 'move' && input.sourceId === result.sourceId && input.path === result.relativePath
    const undo = unchanged ? null : context.undo.register(projectId, operation === 'copy'
      ? { type: 'discard', sourceId: result.sourceId, path: result.relativePath }
      : { type: 'move', sourceId: result.sourceId, path: result.relativePath, targetSourceId: input.sourceId, targetPath: path.dirname(input.path) === '.' ? '' : path.dirname(input.path), name: path.basename(input.path) }, `${operation === 'copy' ? '复制' : '移动'}「${result.name}」`)
    return { ...result, undo }
  })
  registerTool(server, 'asset_rename', {
    title: '重命名文件', description: '重命名项目来源内的文件或文件夹。', inputSchema: {
      projectId, sourceId: id('来源 ID'), path: z.string(), newName: z.string()
    }, annotations: write
  }, async ({ projectId, ...input }) => {
    const result = await context.assets.renameEntry(projectId, input)
    return { ...result, undo: input.path === result.relativePath ? null : context.undo.register(projectId, { type: 'rename', sourceId: result.sourceId, path: result.relativePath, name: path.basename(input.path) }, `重命名「${result.name}」`) }
  })
  registerTool(server, 'asset_compress', {
    title: '压缩文件', description: '将文件或文件夹压缩为同目录 ZIP。', inputSchema: { projectId, sourceId: id('来源 ID'), path: z.string() }, annotations: write
  }, async ({ projectId, ...input }) => {
    const result = await context.assets.compressEntry(projectId, input)
    return { ...result, undo: context.undo.register(projectId, { type: 'discard', sourceId: result.sourceId, path: result.relativePath }, `压缩「${result.name}」`) }
  })
  registerTool(server, 'asset_trash', {
    title: '移到废纸篓', description: '把项目来源内文件/文件夹移到系统废纸篓，并返回恢复所需路径。', inputSchema: { projectId, sourceId: id('来源 ID'), path: z.string() }, annotations: destructive
  }, async ({ projectId, ...input }) => {
    const result = await context.assets.trashEntry(projectId, input)
    return { ...result, undo: context.undo.register(projectId, { type: 'restore', sourceId: result.sourceId, path: result.relativePath, trashedPath: result.trashedPath }, `移到废纸篓「${result.name}」`) }
  })
  registerTool(server, 'asset_undo', {
    title: '撤销资产操作', description: '使用复制、移动、重命名、压缩或废纸篓操作返回的 undo.token 回退；令牌仅在当前 MCP 进程内有效。', inputSchema: { projectId, token: z.string() }, annotations: write
  }, ({ projectId, token }) => context.undo.execute(projectId, token))
  registerTool(server, 'asset_restore', {
    title: '恢复废纸篓文件', description: '将之前 asset_trash 移走的文件恢复到原路径。', inputSchema: {
      projectId, sourceId: id('来源 ID'), path: z.string(), trashedPath: z.string()
    }, annotations: write
  }, ({ projectId, ...input }) => context.assets.restoreTrashedEntry(projectId, input))
  registerTool(server, 'asset_pull', {
    title: '下载云端占位文件', description: '触发云盘文件按需下载并更新本地状态。', inputSchema: { projectId, sourceId: id('来源 ID'), path: z.string() }, annotations: write
  }, ({ projectId, ...input }) => context.assets.pullToLocal(projectId, input))
  registerTool(server, 'asset_resolve_path', {
    title: '把路径解析为资产', description: '在项目已关联来源内解析相对/绝对路径，新文件会自动补索引，返回工作台文件引用。', inputSchema: {
      projectId, path: z.string(), sourceId: id('用于解析相对路径的来源 ID').optional()
    }, annotations: read
  }, async ({ projectId, path: value, sourceId }) => {
    let baseDir = ''
    if (sourceId) baseDir = context.assets.source(projectId, sourceId).path
    return context.assets.resolveFilePath(projectId, value, baseDir)
  })

  registerTool(server, 'file_resolve', {
    title: '解析文件引用', description: '把 asset/literature 引用解析为绝对路径、名称和是否存在。', inputSchema: { projectId, ref: fileRef }, annotations: read
  }, async ({ projectId, ref }) => {
    const file = await resolveRef(context, projectId, ref)
    return { path: file.path, name: file.name, exists: fs.existsSync(file.path), ext: path.extname(file.path).toLowerCase() }
  })
  registerTool(server, 'file_read', {
    title: '读取文件内容', description: '读取文本内容；binary base64 或 metadata 模式读取 PDF/Office/图片等。默认只返回元数据。', inputSchema: {
      projectId, ref: fileRef,
      encoding: z.enum(['auto', 'text', 'base64', 'metadata']).optional(),
      maxBytes: z.number().int().min(1024).max(20 * 1024 * 1024).optional()
    }, annotations: read
  }, async ({ projectId, ref, encoding = 'auto', maxBytes = 256 * 1024 }) => {
    const file = await resolveRef(context, projectId, ref)
    const stat = await fsp.stat(file.path)
    const ext = path.extname(file.path).toLowerCase()
    const mime = MIME[ext] || 'application/octet-stream'
    const mode = encoding === 'auto' ? (TEXT_EXTENSIONS.has(ext) ? 'text' : 'metadata') : encoding
    if (mode === 'metadata') return { type: 'metadata', path: file.path, name: file.name, ext, mime, size: stat.size }
    if (mode === 'base64') {
      if (stat.size > maxBytes) throw new Error(`文件 ${stat.size} 字节，超过 maxBytes ${maxBytes}；请提高上限或使用 file_action 打开`)
      return { type: 'base64', path: file.path, name: file.name, ext, mime, size: stat.size, data: (await fsp.readFile(file.path)).toString('base64') }
    }
    if (!TEXT_EXTENSIONS.has(ext)) throw new Error('这不是文本文件；请用 metadata/base64 模式，或 pdf_* 工具')
    const handle = await fsp.open(file.path, 'r')
    try {
      const length = Math.min(stat.size, maxBytes)
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, 0)
      return { type: 'text', path: file.path, name: file.name, ext, size: stat.size, truncated: stat.size > length, text: buffer.toString('utf8') }
    } finally {
      await handle.close()
    }
  })
  registerTool(server, 'file_write', {
    title: '写入文件', description: '写入项目资产或文献附件。文本文件用 text，Office/二进制用 dataBase64；会覆盖目标文件。', inputSchema: {
      projectId, ref: fileRef,
      text: z.string().optional(),
      dataBase64: z.string().optional()
    }, annotations: write
  }, async ({ projectId, ref, text, dataBase64 }) => {
    if (text === undefined && dataBase64 === undefined) throw new Error('请提供 text 或 dataBase64')
    if (text !== undefined && dataBase64 !== undefined) throw new Error('text 和 dataBase64 只能二选一')
    const file = await resolveRef(context, projectId, ref)
    const buffer = dataBase64 !== undefined ? Buffer.from(dataBase64, 'base64') : Buffer.from(text, 'utf8')
    if (buffer.length > 20 * 1024 * 1024) throw new Error('单次写入不能超过 20MB')
    await fsp.writeFile(file.path, buffer)
    return { path: file.path, name: file.name || path.basename(file.path), size: buffer.length }
  })
  registerTool(server, 'file_action', {
    title: '打开或定位文件', description: '用系统默认应用打开文件，或在 Finder/文件管理器中定位。可传 ref 或绝对 path。', inputSchema: {
      action: z.enum(['open', 'reveal']),
      ref: fileRef.optional(),
      path: z.string().optional(),
      projectId: projectId.optional()
    }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  }, async ({ action, ref, path: target, projectId }) => {
    let filePath = target
    if (ref) {
      if (!projectId) throw new Error('使用 ref 时必须提供 projectId')
      filePath = (await resolveRef(context, projectId, ref)).path
    }
    if (!filePath) throw new Error('请提供 ref 或 path')
    const resolved = path.resolve(filePath)
    if (!fs.existsSync(resolved)) throw new Error('文件不存在')
    return openTarget(context, action, resolved)
  })
  registerTool(server, 'open_external', {
    title: '打开外部链接', description: '优先在当前或指定项目的工作台内打开 http/https 链接；工作台不可用时回退到 Google Chrome 或系统默认浏览器。mailto 始终交给系统。', inputSchema: {
      url: z.string().url(),
      projectId: projectId.optional()
    }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  }, async ({ url, projectId }) => {
    const parsed = normalizeExternalUrl(url)
    if (projectId !== undefined) context.database.getProject(projectId)
    const delivered = await requestBrowserOpen(context.config.userData, { url: parsed, projectId }).catch(() => false)
    if (delivered) return { opened: true, target: 'workbench', ...(projectId === undefined ? {} : { projectId }), url: parsed }
    const opener = options.openExternal || openExternalBrowser
    await opener(parsed)
    return { opened: true, target: 'external', ...(projectId === undefined ? {} : { projectId }), url: parsed }
  })
  registerTool(server, 'workbench_get', {
    title: '读取工作台状态', description: '读取项目工作台的打开文件、活动标签、历史、书签和滚动位置。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => context.database.getWorkbench(projectId))
  registerTool(server, 'workbench_save', {
    title: '保存工作台状态', description: '保存项目工作台状态，结构遵循 files/active/history/cursor/bookmarks/bookmarkFolders/webHistory/scroll；webHistory 是当前项目的网页访问记录。', inputSchema: {
      projectId, state: z.record(z.string(), z.any())
    }, annotations: write
  }, ({ projectId, state }) => context.database.saveWorkbench(projectId, state))

  registerTool(server, 'bookmark_list', {
    title: '列出书签', description: '列出项目工作台的网页书签、书签文件夹以及每个书签所属文件夹。书签与从 Chrome/Edge 导入的书签合并保存在同一空间。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => {
    const state = context.database.getWorkbench(projectId)
    return bookmarkView({ ...state, projectId })
  })
  registerTool(server, 'bookmark_save', {
    title: '新建或修改书签', description: '新建书签（传 url），或修改已有书签的名称/网址/所属文件夹（传 key 或 url 定位）。folderId 传空字符串 "" 表示移出文件夹放到书签栏根级；传文件夹名也可定位（见 bookmark_list）。', inputSchema: {
      projectId,
      key: z.string().min(1).max(600).describe('书签 key（bookmark_list 返回），修改已有书签时可传').optional(),
      url: z.string().url().describe('书签网址 http/https').optional(),
      name: z.string().min(1).max(300).describe('书签名称').optional(),
      folderId: z.string().max(80).describe('文件夹 ID 或名称；空字符串表示根级').optional()
    }, annotations: write
  }, ({ projectId, key, url, name, folderId }) => {
    const state = context.database.getWorkbench(projectId)
    const folders = state.bookmarkFolders || []
    const resolveFolder = value => {
      if (value === undefined) return undefined
      const text = String(value || '').trim()
      if (!text) return ''
      const match = folders.find(folder => folder.id === text || folder.name === text)
      if (!match) throw new Error(`找不到书签文件夹：${text}（可用 bookmark_list 查看）`)
      return match.id
    }
    const nextFolder = resolveFolder(folderId)
    const existing = findBookmark(state, { key, url: key ? '' : url })
    if (existing) {
      const next = { ...existing }
      if (name !== undefined) next.name = String(name).trim().slice(0, 300)
      if (url !== undefined) {
        if (existing.type !== 'web') throw new Error('只有网页书签可以修改网址')
        next.url = normalizeBookmarkUrl(url)
      }
      if (nextFolder !== undefined) next.folderId = nextFolder
      state.bookmarks = state.bookmarks.map(item => (item.key === existing.key ? next : item))
      const saved = saveBookmarks(context, projectId, state)
      return { created: false, updated: true, bookmark: bookmarkView({ ...saved, projectId }).bookmarks.find(item => item.key === existing.key) }
    }
    if (!url) throw new Error('新建书签需要提供 url')
    const normalizedUrl = normalizeBookmarkUrl(url)
    if (state.bookmarks.length >= BOOKMARK_LIMIT) throw new Error(`书签数量已达上限 ${BOOKMARK_LIMIT}`)
    const parsedHost = new URL(normalizedUrl).hostname.replace(/^www\./, '')
    const bookmark = {
      type: 'web',
      key: `web:${randomUUID()}`,
      name: String(name || parsedHost || normalizedUrl).trim().slice(0, 300),
      kind: 'web',
      url: normalizedUrl,
      ...(nextFolder ? { folderId: nextFolder } : {})
    }
    state.bookmarks = [...state.bookmarks, bookmark]
    const saved = saveBookmarks(context, projectId, state)
    return { created: true, updated: false, bookmark: bookmarkView({ ...saved, projectId }).bookmarks.find(item => item.key === bookmark.key) }
  })
  registerTool(server, 'bookmark_delete', {
    title: '删除书签', description: '按 key 或 url 删除一个书签；不会删除文件夹。', inputSchema: {
      projectId,
      key: z.string().min(1).max(600).optional(),
      url: z.string().min(1).max(2000).optional()
    }, annotations: destructive
  }, ({ projectId, key, url }) => {
    if (!key && !url) throw new Error('请提供要删除书签的 key 或 url')
    const state = context.database.getWorkbench(projectId)
    const target = findBookmark(state, { key, url })
    if (!target) throw new Error('找不到这个书签')
    state.bookmarks = state.bookmarks.filter(item => item.key !== target.key)
    saveBookmarks(context, projectId, state)
    return { deleted: true, bookmark: { key: target.key, name: target.name || '', url: target.url || '' } }
  })
  registerTool(server, 'bookmark_folder', {
    title: '管理书签文件夹', description: '列出、新建、重命名或删除书签文件夹。删除文件夹时，其中的书签会移动到书签栏根级而不会删除。', inputSchema: {
      projectId,
      action: z.enum(['list', 'create', 'rename', 'delete']),
      name: z.string().min(1).max(120).optional(),
      folderId: z.string().min(1).max(80).describe('文件夹 ID（bookmark_list 返回）或名称').optional()
    }, annotations: write
  }, ({ projectId, action, name, folderId }) => {
    const state = context.database.getWorkbench(projectId)
    const folders = [...(state.bookmarkFolders || [])]
    if (action === 'list') return bookmarkView({ ...state, projectId }).folders
    if (action === 'create') {
      const folderName = String(name || '').trim().slice(0, 120)
      if (!folderName) throw new Error('请提供文件夹名称 name')
      if (folders.length >= BOOKMARK_FOLDER_LIMIT) throw new Error(`书签文件夹数量已达上限 ${BOOKMARK_FOLDER_LIMIT}`)
      const duplicate = folders.find(folder => folder.name === folderName)
      if (duplicate) return { created: false, folder: duplicate }
      const folder = { id: `bmf:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`, name: folderName }
      state.bookmarkFolders = [...folders, folder]
      saveBookmarks(context, projectId, state)
      return { created: true, folder }
    }
    if (!folderId) throw new Error('请提供文件夹 folderId 或名称')
    const text = String(folderId).trim()
    const target = folders.find(folder => folder.id === text || folder.name === text)
    if (!target) throw new Error(`找不到书签文件夹：${text}`)
    if (action === 'rename') {
      const folderName = String(name || '').trim().slice(0, 120)
      if (!folderName) throw new Error('请提供新名称 name')
      state.bookmarkFolders = folders.map(folder => (folder.id === target.id ? { ...folder, name: folderName } : folder))
      saveBookmarks(context, projectId, state)
      return { renamed: true, folder: { id: target.id, name: folderName } }
    }
    state.bookmarkFolders = folders.filter(folder => folder.id !== target.id)
    state.bookmarks = state.bookmarks.map(item => {
      if (item.folderId !== target.id) return item
      const { folderId: _removed, ...rest } = item
      return rest
    })
    saveBookmarks(context, projectId, state)
    return { deleted: true, folderId: target.id, name: target.name }
  })

  registerTool(server, 'literature_collections', {
    title: '管理文献分类', description: '列出、新建、删除或恢复文献分类（软删除）。', inputSchema: {
      projectId,
      action: z.enum(['list', 'create', 'delete', 'restore']),
      name: z.string().min(1).max(80).optional(),
      collectionId: id('分类 ID').optional()
    }, annotations: write
  }, ({ projectId, action, name, collectionId }) => {
    if (action === 'list') return context.literature.listCollections(projectId)
    if (action === 'create') return context.literature.createCollection(projectId, name)
    if (action === 'delete') { context.literature.deleteCollection(projectId, collectionId); return { deleted: true } }
    context.literature.restoreCollection(projectId, collectionId)
    return { restored: true }
  })
  registerTool(server, 'literature_list', {
    title: '搜索文献库', description: '列出文献，可按关键词、分类、标签、附件过滤。', inputSchema: {
      projectId,
      query: z.string().max(300).optional(),
      collectionId: id('分类 ID').optional(),
      tag: z.string().optional(),
      attachedOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(2000).optional()
    }, annotations: read
  }, ({ projectId, query, collectionId, tag, attachedOnly, limit = 500 }) => {
    const needle = String(query || '').trim().toLocaleLowerCase()
    const rows = context.literature.listItems(projectId).filter(item => {
      if (collectionId && !item.collection_ids.includes(collectionId)) return false
      if (tag && !String(item.tags || '').split(/[,，;；]/).map(value => value.trim()).includes(tag)) return false
      if (attachedOnly && !item.attachment_name) return false
      if (!needle) return true
      return `${item.title} ${item.authors} ${item.journal} ${item.doi} ${item.tags} ${item.abstract} ${item.notes} ${item.attachment_name}`.toLocaleLowerCase().includes(needle)
    })
    return { total: rows.length, items: rows.slice(0, limit) }
  })
  registerTool(server, 'literature_get', {
    title: '读取文献', description: '读取一条文献的完整元数据、笔记和分类。', inputSchema: { projectId, itemId: id('文献 ID') }, annotations: read
  }, ({ projectId, itemId }) => context.literature.getItem(projectId, itemId))
  registerTool(server, 'literature_save', {
    title: '新建或更新文献', description: '保存文献元数据；传 id 表示更新。', inputSchema: {
      projectId,
      id: id('文献 ID').optional(),
      title: z.string().min(1).max(300),
      authors: z.string().max(500).optional(),
      year: z.number().int().min(1000).max(3000).nullable().optional(),
      journal: z.string().max(200).optional(),
      doi: z.string().max(200).optional(),
      url: z.string().max(1000).optional(),
      abstract: z.string().max(20000).optional(),
      tags: z.string().max(1000).optional(),
      notes: z.string().max(20000).optional(),
      collection_ids: z.array(id('分类 ID')).optional()
    }, annotations: write
  }, ({ projectId, ...input }) => context.literature.saveItem(projectId, input))
  registerTool(server, 'literature_delete', {
    title: '删除文献', description: '软删除一条文献，可用 literature_restore 恢复。', inputSchema: { projectId, itemId: id('文献 ID') }, annotations: destructive
  }, ({ projectId, itemId }) => { context.literature.deleteItem(projectId, itemId); return { deleted: true } })
  registerTool(server, 'literature_restore', {
    title: '恢复文献', description: '恢复软删除的文献。', inputSchema: { projectId, itemId: id('文献 ID') }, annotations: write
  }, ({ projectId, itemId }) => context.literature.restoreItem(projectId, itemId))
  registerTool(server, 'literature_import_bib', {
    title: '导入 BibTeX', description: '从本机 .bib 文件导入文献，可指定分类。', inputSchema: { projectId, filePath: z.string(), collectionId: id('分类 ID').optional() }, annotations: write
  }, ({ projectId, filePath, collectionId }) => context.literature.importBibPath(projectId, filePath, collectionId ?? null))
  registerTool(server, 'literature_import_pdf', {
    title: '导入 PDF 文献', description: '把本机 PDF 导入文献库，可指定分类。', inputSchema: { projectId, filePath: z.string(), collectionId: id('分类 ID').optional() }, annotations: write
  }, ({ projectId, filePath, collectionId }) => context.literature.importPdf(projectId, filePath, collectionId ?? null))
  registerTool(server, 'literature_attach', {
    title: '挂接文献附件', description: '把本机文件挂到一条文献上。', inputSchema: { projectId, itemId: id('文献 ID'), filePath: z.string() }, annotations: write
  }, ({ projectId, itemId, filePath }) => context.literature.attachPath(projectId, itemId, filePath))
  registerTool(server, 'literature_resolve_attachment', {
    title: '解析文献附件', description: '返回文献附件的绝对路径和文件名。', inputSchema: { projectId, itemId: id('文献 ID') }, annotations: read
  }, async ({ projectId, itemId }) => context.literature.resolveAttachment(projectId, itemId))

  registerTool(server, 'paper_search', {
    title: '检索顶刊论文', description: '检索 PaperWatch 顶刊论文库与 R&R 记录（Finance / Economics / Accounting / Management 顶刊及扩展期刊）。query 支持关键词（空格为 AND）和带引号短语；返回 { total, page, page_size, items }，items 的 id 可传给 paper_get 或 paper_save_to_project（R&R 记录 id 以 rr: 开头）。', inputSchema: {
      query: z.string().max(300).optional().describe('检索词；空格分隔为 AND，可用引号短语'),
      journal: z.string().max(60).optional().describe('期刊代码，如 JF、RFS、JFE、AER、QJE、MS'),
      field: z.enum(['Finance', 'Economics', 'Accounting', 'Management', 'Finance & Management', 'Extended']).optional().describe('领域'),
      year_from: z.number().int().min(1800).max(3000).optional(),
      year_to: z.number().int().min(1800).max(3000).optional(),
      open_access: z.boolean().optional(),
      rr_only: z.boolean().optional().describe('只看有关联 R&R 状态的记录'),
      scope: z.enum(['all', 'library', 'rr']).optional().describe('all=顶刊库+R&R，library=仅顶刊库，rr=仅 R&R'),
      sort: z.enum(['relevance', 'newest', 'oldest', 'title']).optional(),
      page: z.number().int().min(1).optional(),
      page_size: z.number().int().min(1).max(50).optional()
    }, annotations: read
  }, ({ query, journal, field, year_from, year_to, open_access, rr_only, scope, sort, page = 1, page_size = 10 }) => context.paperWatch.invoke('list_library', {
    filter: { query, journal, field, year_from, year_to, open_access, rr_only, scope, sort, page, page_size }
  }))
  registerTool(server, 'paper_get', {
    title: '读取论文详情', description: '按 paper_search 返回的 id 读取论文详情：作者、期刊、年份、DOI、完整摘要、链接、卷期页码和 R&R 状态。', inputSchema: {
      id: z.string().min(1).describe('paper_search 返回的论文 id（R&R 记录以 rr: 开头）')
    }, annotations: read
  }, ({ id }) => fetchPaper(context, id))
  registerTool(server, 'paper_library_stats', {
    title: '顶刊文献库统计', description: '读取 PaperWatch 顶刊文献库统计：论文/作者/期刊数量、年份范围、OA 数、关联 R&R 数、按期刊与年份分布及最近同步时间。', annotations: read
  }, () => context.paperWatch.invoke('library_stats'))
  registerTool(server, 'paper_save_to_project', {
    title: '存入项目文献库', description: '把 paper_search 检索到的论文存入指定项目的文献库。R&R 记录（rr: 开头）按 Working Paper、标签 Paper Watch 存入；按 DOI 或标题去重。', inputSchema: {
      projectId,
      paperId: z.string().min(1).describe('paper_search 返回的论文 id')
    }, annotations: write
  }, async ({ projectId, paperId }) => {
    const project = context.database.getProject(projectId)
    const paper = await fetchPaper(context, paperId)
    const isWorkingPaper = paper.id.startsWith('rr:')
    const doi = String(paper.doi || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
    const normalizeTitle = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
    const existing = context.literature.listItems(projectId)
    const duplicate = existing.find(item => (
      (doi && item.doi && String(item.doi).toLowerCase() === doi.toLowerCase())
      || normalizeTitle(item.title) === normalizeTitle(paper.title)
    ))
    if (duplicate) return { duplicate: true, project: { id: project.id, name: project.name }, item: duplicate }
    const item = context.literature.saveItem(projectId, {
      title: paper.title,
      authors: (paper.authors || []).join('; '),
      year: paper.year ?? null,
      journal: isWorkingPaper ? 'Working Paper' : paper.journal || paper.journal_code || '',
      doi,
      url: paper.url || (doi ? `https://doi.org/${doi}` : ''),
      abstract: paper.abstract || '',
      tags: isWorkingPaper ? 'Paper Watch' : ['Paper Watch', paper.journal_code].filter(Boolean).join(', '),
      notes: '',
      collection_ids: []
    })
    return { duplicate: false, project: { id: project.id, name: project.name }, item }
  })

  registerTool(server, 'note_list', {
    title: '列出便签', description: '列出项目便签、分类和与 BongMaster 的连接状态。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => context.notes.list(projectId))
  registerTool(server, 'note_get', {
    title: '读取便签', description: '读取一条便签的完整内容。', inputSchema: { projectId, noteId: id('便签 ID') }, annotations: read
  }, ({ projectId, noteId }) => context.notes.get(projectId, noteId))
  registerTool(server, 'note_save', {
    title: '新建或更新便签', description: '新建便签或更新便签；可传 expectedHash 做冲突保护。', inputSchema: {
      projectId,
      noteId: id('便签 ID，更新时传入').optional(),
      title: z.string().max(300).optional(),
      content: z.string().optional(),
      category: z.string().max(80).optional(),
      is_pinned: z.boolean().optional(),
      is_archived: z.boolean().optional(),
      expectedHash: z.string().optional()
    }, annotations: write
  }, ({ projectId, noteId, expectedHash, ...input }) => noteId
    ? context.notes.update(projectId, noteId, input, expectedHash)
    : context.notes.create(projectId, input))
  registerTool(server, 'note_delete', {
    title: '删除便签', description: '软删除便签。', inputSchema: { projectId, noteId: id('便签 ID') }, annotations: destructive
  }, ({ projectId, noteId }) => context.notes.delete(projectId, noteId))
  registerTool(server, 'note_restore', {
    title: '恢复便签', description: '恢复软删除的便签。', inputSchema: { projectId, noteId: id('便签 ID') }, annotations: write
  }, ({ projectId, noteId }) => context.notes.restore(projectId, noteId))
  registerTool(server, 'note_categories', {
    title: '列出便签分类', description: '列出当前项目便签使用的分类。', inputSchema: { projectId }, annotations: read
  }, ({ projectId }) => context.notes.list(projectId).categories)

  registerTool(server, 'chat_scan', {
    title: '扫描对话索引', description: '扫描本机 Kimi/Codex 会话，更新项目关联、标题和可见消息。', annotations: write
  }, () => context.chats.scan())
  registerTool(server, 'chat_list', {
    title: '列出对话', description: '列出项目关联的 Kimi/Codex 会话，可按标题或正文搜索。', inputSchema: { projectId, query: z.string().max(200).optional() }, annotations: read
  }, ({ projectId, query }) => context.chats.listSessions(projectId, query || ''))
  registerTool(server, 'chat_get', {
    title: '读取对话', description: '读取对话消息，可分页并选择是否返回工具元数据。', inputSchema: {
      projectId,
      sessionId: z.string(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      includeMetadata: z.boolean().optional()
    }, annotations: read
  }, ({ projectId, sessionId, offset = 0, limit = 200, includeMetadata = false }) => {
    const session = context.chats.getSession(projectId, sessionId)
    const messages = session.messages.slice(offset, offset + limit).map(message => includeMetadata
      ? { seq: message.seq, role: message.role, content: message.content, created_at: message.created_at, tool_name: message.tool_name, metadata: message.metadata }
      : { seq: message.seq, role: message.role, content: message.content, created_at: message.created_at, tool_name: message.tool_name })
    return { ...session, messages, message_total: session.messages.length, offset, limit }
  })
  registerTool(server, 'chat_update', {
    title: '管理对话', description: '重命名、置顶、归档一个或多个对话。sessionId 与 sessionIds 二选一。', inputSchema: {
      projectId,
      sessionId: z.string().optional(),
      sessionIds: z.array(z.string()).min(1).max(500).optional(),
      changes: sessionChanges
    }, annotations: write
  }, ({ projectId, sessionId, sessionIds, changes }) => {
    if (sessionId && sessionIds) throw new Error('sessionId 与 sessionIds 只能二选一')
    if (sessionIds) return context.chats.updateSessions(projectId, sessionIds, changes)
    if (!sessionId) throw new Error('请提供 sessionId 或 sessionIds')
    return context.chats.updateSession(projectId, sessionId, changes)
  })
  registerTool(server, 'chat_resolve_file', {
    title: '解析对话交付文件', description: '把对话中的相对路径、绝对路径或 file:// 链接解析为工作台文件引用。', inputSchema: { projectId, sessionId: z.string(), href: z.string() }, annotations: read
  }, ({ projectId, sessionId, href }) => {
    const session = context.chats.getSession(projectId, sessionId)
    return context.assets.resolveFilePath(projectId, href, session.cwd)
  })

  registerTool(server, 'pdf_status', {
    title: '检查 PDF/OCR 环境', description: '检查 PDF 引擎、OCR 模型和 Tesseract/ Poppler 可用性。', annotations: read
  }, () => {
    const directory = context.ocrModelDirectory()
    const languages = directory ? fs.readdirSync(directory).filter(name => name.endsWith('.kpocr')).map(name => name.replace(/\.kpocr$/, '')) : []
    const configured = readOcrConfig(context).modelDir || ''
    return {
      engine: { binary: context.pdfEngine.binary, available: Boolean(context.pdfEngine.binary && fs.existsSync(context.pdfEngine.binary)) },
      ocr: { directory, configured, languages },
      tesseract: { available: toolAvailable(context, 'tesseract') && toolAvailable(context, 'pdftoppm') },
      userData: context.config.userData
    }
  })
  registerTool(server, 'pdf_query', {
    title: '查询 PDF', description: '查询 PDF 信息、表单或脱敏计划。', inputSchema: {
      projectId, ref: fileRef,
      method: z.enum(['info', 'forms.read', 'redact.plan']),
      params: z.record(z.string(), z.any()).optional()
    }, annotations: read
  }, async ({ projectId, ref, method, params }) => {
    const file = await resolvePdf(context, projectId, ref)
    return context.pdfEngine.request(method, { ...params, input: file.path })
  })
  registerTool(server, 'pdf_edit', {
    title: '编辑 PDF', description: '标注、页面整理、重排、提取、文本编辑、表单、脱敏；输出不能覆盖原文件。', inputSchema: {
      projectId, ref: fileRef,
      method: z.enum(PDF_METHODS),
      params: z.record(z.string(), z.any()).optional(),
      output: z.string().optional()
    }, annotations: write
  }, async ({ projectId, ref, method, params, output }) => {
    const file = await resolvePdf(context, projectId, ref)
    const target = path.resolve(output || defaultOutput(file.path, PDF_SUFFIX[method] || '-edited', '.pdf'))
    assertOutput(file.path, target)
    await ensureParent(target)
    return { ...(await context.pdfEngine.request(method, { ...params, input: file.path, output: target })), output: target }
  })
  registerTool(server, 'pdf_open_editor', {
    title: '在 BongProject 中打开 PDF 编辑器',
    description: '在 BongProject 桌面窗口内嵌的 Darkline PDF 编辑器中打开项目的 PDF，供用户交互标注、改文字、整理页面、表单、签名并保存。这是应用内编辑器（AI 在后台调用后会在 BongProject 窗口弹出编辑界面），与无头的 pdf_edit 不同：它不直接改写文件，而是打开编辑器等待用户操作。',
    inputSchema: { projectId, ref: fileRef },
    annotations: write
  }, async ({ projectId, ref }) => {
    const file = await resolvePdf(context, projectId, ref)
    const response = await requestPdfEdit(context.config.userData, { projectId, ref })
    if (!response?.delivered) throw new Error(response?.error || 'BongProject 桌面窗口未运行或未响应，请先打开 BongProject 应用')
    return {
      opened: true,
      editor: 'darkline-embedded',
      name: response.name || file.name,
      message: '已在 BongProject 窗口内打开内嵌的 Darkline PDF 编辑器（AI 在后台调用的是应用内编辑器），等待用户在窗口中编辑并保存。'
    }
  })
  registerTool(server, 'pdf_convert', {
    title: '转换 PDF', description: '导出为 text、markdown、html、json、docx、xlsx、pptx 或 epub。', inputSchema: {
      projectId, ref: fileRef,
      format: z.enum(['text', 'markdown', 'html', 'json', 'docx', 'xlsx', 'pptx', 'epub']),
      pages: z.union([z.string(), z.array(z.number().int().positive())]).optional(),
      output: z.string().optional()
    }, annotations: write
  }, async ({ projectId, ref, format, pages, output }) => {
    const file = await resolvePdf(context, projectId, ref)
    const extension = { text: 'txt', markdown: 'md', html: 'html', json: 'json', docx: 'docx', xlsx: 'xlsx', pptx: 'pptx', epub: 'epub' }[format]
    const target = path.resolve(output || defaultOutput(file.path, '', `.${extension}`))
    assertOutput(file.path, target)
    await ensureParent(target)
    return { ...(await context.pdfEngine.request('convert', { input: file.path, output: target, format, pages })), output: target }
  })
  registerTool(server, 'pdf_merge', {
    title: '合并 PDF', description: '合并多个项目文件引用和/或本机 PDF 路径，输出新文件。', inputSchema: {
      projectId,
      refs: z.array(fileRef).optional(),
      paths: z.array(z.string()).optional(),
      output: z.string().optional()
    }, annotations: write
  }, async ({ projectId, refs = [], paths = [], output }) => {
    if (!refs.length && !paths.length) throw new Error('请提供 refs 或 paths')
    const files = []
    for (const ref of refs) files.push((await resolvePdf(context, projectId, ref)).path)
    for (const filePath of paths) {
      const resolved = path.resolve(filePath)
      if (path.extname(resolved).toLowerCase() !== '.pdf' || !fs.existsSync(resolved)) throw new Error(`不是可用的 PDF：${filePath}`)
      files.push(resolved)
    }
    if (files.length < 2) throw new Error('至少需要两个 PDF 才能合并')
    const target = path.resolve(output || defaultOutput(files[0], '-merged', '.pdf'))
    if (files.some(filePath => path.resolve(filePath) === target)) throw new Error('不能覆盖参与合并的原文件')
    await ensureParent(target)
    return { ...(await context.pdfEngine.request('merge', { inputs: files, output: target })), output: target }
  })
  registerTool(server, 'pdf_ocr', {
    title: 'OCR 生成可搜索 PDF', description: '优先使用内置 OCR 引擎，否则使用 Tesseract/Poppler，输出可搜索 PDF。', inputSchema: {
      projectId, ref: fileRef,
      languages: z.string().optional(),
      output: z.string().optional()
    }, annotations: write
  }, async ({ projectId, ref, languages = 'eng+chi_sim', output }) => {
    const file = await resolvePdf(context, projectId, ref)
    const requested = String(languages).split('+').filter(Boolean)
    const directory = context.ocrModelDirectory()
    const models = ocrModelsFor(directory, requested)
    const target = path.resolve(output || defaultOutput(file.path, '-ocr', '.pdf'))
    assertOutput(file.path, target)
    await ensureParent(target)
    if (directory && models.length === requested.length) {
      const result = await context.pdfEngine.request('ocr.recognize', { input: file.path, output: target, modelDir: directory, languages: requested, fontPath: ocrFontFor(requested) })
      return { ...result, output: target, provider: 'engine' }
    }
    const result = await ocrPdf({ input: file.path, output: target, languages, engine: context.pdfEngine })
    return { ...result, output: target, provider: 'tesseract' }
  })
  registerTool(server, 'pdf_ocr_text', {
    title: 'OCR 提取文字', description: '对 PDF 做 OCR 并返回文字，不生成文件。', inputSchema: {
      projectId, ref: fileRef, languages: z.string().optional(), maxChars: z.number().int().min(1000).max(2000000).optional()
    }, annotations: read
  }, async ({ projectId, ref, languages = 'eng+chi_sim', maxChars = 100000 }) => {
    const file = await resolvePdf(context, projectId, ref)
    const requested = String(languages).split('+').filter(Boolean)
    const directory = context.ocrModelDirectory()
    const models = ocrModelsFor(directory, requested)
    const text = directory && models.length === requested.length
      ? (await context.pdfEngine.request('ocr.recognize', { input: file.path, modelDir: directory, languages: requested })).text
      : await ocrText({ input: file.path, languages })
    return { provider: directory && models.length === requested.length ? 'engine' : 'tesseract', totalChars: text.length, truncated: text.length > maxChars, text: text.slice(0, maxChars) }
  })

  server.registerResource('projects', 'bongproject://projects', {
    title: '项目列表', description: 'BongProject 全部项目及统计。', mimeType: 'application/json'
  }, async uri => resourceText(uri, context.database.listProjects()))

  const projectTemplate = (name, title, description, reader) => {
    server.registerResource(name, new ResourceTemplate(`bongproject://projects/{projectId}/${name}`, { list: undefined }), {
      title, description, mimeType: 'application/json'
    }, async (uri, variables) => resourceText(uri, await reader(Number(variables.projectId), uri)))
  }

  server.registerResource('project', new ResourceTemplate('bongproject://projects/{projectId}', { list: undefined }), {
    title: '项目总览', description: '单个项目、来源、资产、文献、便签、对话摘要。', mimeType: 'application/json'
  }, async (uri, variables) => resourceText(uri, projectOverview(context, Number(variables.projectId))))
  projectTemplate('sources', '项目来源', '项目关联目录/文件及在线状态。', projectId => context.database.getWorkspace(projectId))
  projectTemplate('assets', '项目资产', '项目资产第一页索引。', projectId => context.database.listAssets(projectId, { page: 1 }))
  projectTemplate('literature', '项目文献', '项目文献与分类。', projectId => ({ collections: context.literature.listCollections(projectId), items: context.literature.listItems(projectId) }))
  projectTemplate('notes', '项目便签', '项目便签、分类和连接状态。', projectId => context.notes.list(projectId))
  projectTemplate('chats', '项目对话', '项目关联的 Kimi/Codex 会话。', projectId => context.chats.listSessions(projectId))
  projectTemplate('workbench', '项目工作台', '项目工作台状态。', projectId => context.database.getWorkbench(projectId))

  server.registerPrompt('project-briefing', {
    title: '项目上下文简报', description: '基于项目、来源、文献、便签和对话生成 AI 工作上下文。',
    argsSchema: { projectId: z.string().describe('项目 ID'), goal: z.string().optional().describe('本次要完成的目标') }
  }, async ({ projectId, goal = '' }) => {
    const overview = projectOverview(context, Number(projectId))
    return {
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `请基于以下 BongProject 工作区上下文协助我。${goal ? `本次目标：${goal}` : ''}\n\n${jsonText(overview)}`
        }
      }]
    }
  })
  server.registerPrompt('literature-review', {
    title: '文献综述准备', description: '基于项目文献库生成文献综述工作提示。',
    argsSchema: { projectId: z.string(), topic: z.string().optional() }
  }, async ({ projectId, topic = '' }) => {
    const collections = context.literature.listCollections(Number(projectId))
    const items = context.literature.listItems(Number(projectId))
    return {
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text: `请整理以下文献库，${topic ? `围绕“${topic}”` : '按主题'} 生成综述提纲、关键分歧和后续检索问题。\n\n${jsonText({ collections, items })}`
        }
      }]
    }
  })

  server.onerror = error => {
    if (options.onError) options.onError(error)
    else console.error(error)
  }
  return server
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write('BongProject MCP Server\n\n用法: bongproject-mcp [--db PATH] [--user-data-dir PATH] [--bongmaster-db PATH] [--pdf-engine PATH] [--ocr-models PATH]\n')
    return
  }
  const config = resolveConfig(args)
  const context = createServices(config)
  const server = createMcpServer(context)
  const transport = new StdioServerTransport()
  let shuttingDown = false
  const shutdown = async () => {
    if (shuttingDown) return
    shuttingDown = true
    try { await server.close() } catch { /* ignore */ }
    context.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('uncaughtException', error => { console.error(error); shutdown() })
  process.on('unhandledRejection', error => { console.error(error); shutdown() })
  // 客户端退出后 stdin 会关闭；没有这一步，服务器进程会一直挂着占内存。
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  await server.connect(transport)
}

if (require.main === module) {
  main().catch(error => {
    console.error(error)
    process.exit(1)
  })
}

module.exports = { createMcpServer, projectOverview }
