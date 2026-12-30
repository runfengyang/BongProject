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
const { requestTexcraft } = require('../electron/services/texcraft-bridge-service')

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
  const literatureProjectId = z.number().int().min(0).describe('项目 ID；传 0 表示 Paper Watch「文献管理 / 关注文献」库（与项目文献隔离）')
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
  if (context.bongmasterEnabled !== false) {
    registerTool(server, 'project_import_bongmaster', {
      title: '从 BongMaster 导入项目', description: '从本机 BongMaster 数据库导入项目元数据，不读取便签或文件。', annotations: write
    }, () => {
      if (!fs.existsSync(context.config.bongmasterPath)) throw new Error(`找不到 BongMaster 数据库：${context.config.bongmasterPath}`)
      return context.database.importProjects(context.config.bongmasterPath)
    })
  }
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
      projectId: literatureProjectId,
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
    title: '搜索文献库', description: '列出文献，可按关键词、分类、标签、附件过滤；projectId=0 查询 Paper Watch「关注文献」库。', inputSchema: {
      projectId: literatureProjectId,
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
    title: '读取文献', description: '读取一条文献的完整元数据、笔记和分类。', inputSchema: { projectId: literatureProjectId, itemId: id('文献 ID') }, annotations: read
  }, ({ projectId, itemId }) => context.literature.getItem(projectId, itemId))
  registerTool(server, 'literature_save', {
    title: '新建或更新文献', description: '保存文献元数据；传 id 表示更新。', inputSchema: {
      projectId: literatureProjectId,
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
    title: '删除文献', description: '软删除一条文献，可用 literature_restore 恢复。', inputSchema: { projectId: literatureProjectId, itemId: id('文献 ID') }, annotations: destructive
  }, ({ projectId, itemId }) => { context.literature.deleteItem(projectId, itemId); return { deleted: true } })
  registerTool(server, 'literature_restore', {
    title: '恢复文献', description: '恢复软删除的文献。', inputSchema: { projectId: literatureProjectId, itemId: id('文献 ID') }, annotations: write
  }, ({ projectId, itemId }) => context.literature.restoreItem(projectId, itemId))
  registerTool(server, 'literature_import_bib', {
    title: '导入 BibTeX', description: '从本机 .bib 文件导入文献，可指定分类。', inputSchema: { projectId: literatureProjectId, filePath: z.string(), collectionId: id('分类 ID').optional() }, annotations: write
  }, ({ projectId, filePath, collectionId }) => context.literature.importBibPath(projectId, filePath, collectionId ?? null))
  registerTool(server, 'literature_import_pdf', {
    title: '导入 PDF 文献', description: '把本机 PDF 导入文献库，可指定分类。', inputSchema: { projectId: literatureProjectId, filePath: z.string(), collectionId: id('分类 ID').optional() }, annotations: write
  }, ({ projectId, filePath, collectionId }) => context.literature.importPdf(projectId, filePath, collectionId ?? null))
  registerTool(server, 'literature_attach', {
    title: '挂接文献附件', description: '把本机文件挂到一条文献上。', inputSchema: { projectId: literatureProjectId, itemId: id('文献 ID'), filePath: z.string() }, annotations: write
  }, ({ projectId, itemId, filePath }) => context.literature.attachPath(projectId, itemId, filePath))
  registerTool(server, 'literature_rename_attachment', {
    title: '重命名文献附件', description: '修改文献附件的显示文件名，可指定附件 ID；省略时重命名第一篇附件。', inputSchema: {
      projectId: literatureProjectId, itemId: id('文献 ID'), attachmentId: id('附件 ID').optional(), name: z.string().min(1).max(300)
    }, annotations: write
  }, ({ projectId, itemId, attachmentId, name }) => context.literature.renameAttachment(projectId, itemId, attachmentId ?? 0, name))
  registerTool(server, 'literature_resolve_attachment', {
    title: '解析文献附件', description: '返回文献附件的绝对路径和文件名。', inputSchema: { projectId: literatureProjectId, itemId: id('文献 ID') }, annotations: read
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
    title: '存入项目或关注文献库', description: '把 paper_search 检索到的论文存入指定项目的文献库；projectId=0 时存入 Paper Watch「关注文献」库（与项目无关的感兴趣文献）。R&R 记录（rr: 开头）按 Working Paper、标签 Paper Watch 存入；按 DOI 或标题去重。', inputSchema: {
      projectId: literatureProjectId,
      paperId: z.string().min(1).describe('paper_search 返回的论文 id')
    }, annotations: write
  }, async ({ projectId, paperId }) => {
    const project = Number(projectId) === 0 ? { id: 0, name: '关注文献' } : context.database.getProject(projectId)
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

  const noteProjectId = z.number().int().min(0).describe('项目 ID（正整数）；传 0 表示主页便签（杂项便签，存独立表，不属于任何项目）')
  registerTool(server, 'note_list', {
    title: '列出便签', description: '列出项目便签（projectId>0）或主页便签（projectId=0）、分类。', inputSchema: { projectId: noteProjectId }, annotations: read
  }, ({ projectId }) => context.notes.list(projectId))
  registerTool(server, 'note_get', {
    title: '读取便签', description: '读取一条便签的完整内容（projectId=0 时读主页便签）。', inputSchema: { projectId: noteProjectId, noteId: id('便签 ID') }, annotations: read
  }, ({ projectId, noteId }) => context.notes.get(projectId, noteId))
  registerTool(server, 'note_save', {
    title: '新建或更新便签', description: '新建或更新便签（projectId>0 写项目便签；projectId=0 写主页杂项便签）；可传 expectedHash 做冲突保护。', inputSchema: {
      projectId: noteProjectId,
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
    title: '删除便签', description: '软删除便签（projectId=0 时操作主页便签）。', inputSchema: { projectId: noteProjectId, noteId: id('便签 ID') }, annotations: destructive
  }, ({ projectId, noteId }) => context.notes.delete(projectId, noteId))
  registerTool(server, 'note_restore', {
    title: '恢复便签', description: '恢复软删除的便签（projectId=0 时恢复主页便签）。', inputSchema: { projectId: noteProjectId, noteId: id('便签 ID') }, annotations: write
  }, ({ projectId, noteId }) => context.notes.restore(projectId, noteId))
  registerTool(server, 'note_categories', {
    title: '列出便签分类', description: '列出项目便签（projectId>0）或主页便签（projectId=0）使用的分类。', inputSchema: { projectId: noteProjectId }, annotations: read
  }, ({ projectId }) => context.notes.list(projectId).categories)


  // 投稿进展模块默认不进构建；package.json 的 submissionTracking 改为 true 并重新打包后才会注册这些工具。
  if (require('../package.json').submissionTracking === true) {
    registerTool(server, 'submission_list', {
      title: '列出投稿进展',
      description: '列出投稿进展记录（title、venue、source、status、detail、number、date、abs、note、projectId、statusUrl、extractScript）。可按 projectId 过滤；读取后可用 submission_save 编辑元数据或自定义抓取脚本。',
      inputSchema: { projectId: z.number().int().positive().describe('可选：只看这个项目的投稿').optional() },
      annotations: read
    }, ({ projectId }) => context.submissions.list(projectId))
    registerTool(server, 'submission_get', {
      title: '读取单条投稿',
      description: '按 id 读取一条投稿的完整元数据（含 statusUrl 与自定义抓取脚本 extractScript）。',
      inputSchema: { id: z.string().min(1).describe('投稿 id（submission_list 返回）') },
      annotations: read
    }, ({ id }) => context.submissions.get(id))
    registerTool(server, 'submission_save', {
      title: '编辑投稿元数据或抓取脚本',
      description: '更新一条已存在投稿的字段（只传要改的字段）：title（手动指定后不会被后续自动刷新覆盖）、venue、number、status（pending/accepted/rejected/withdrawn）、detail（状态原文，如 Under Review）、date（YYYY-MM-DD 或可识别英文日期）、abs（4*/4/3/2/1 或空）、note、projectId（null 取消关联）、extractScript（自定义页面提取脚本，传空字符串清除）。记录不存在时需先用 submission_add_link 建档。',
      inputSchema: {
        id: z.string().min(1).describe('投稿 id'),
        title: z.string().max(500).optional(),
        venue: z.string().max(200).optional(),
        number: z.string().max(80).optional(),
        status: z.enum(['pending', 'accepted', 'rejected', 'withdrawn']).optional(),
        detail: z.string().max(200).optional(),
        date: z.string().max(40).optional(),
        abs: z.string().max(4).optional(),
        note: z.string().max(4000).optional(),
        projectId: z.number().int().positive().nullable().optional(),
        extractScript: z.string().max(20000).optional()
      },
      annotations: write
    }, input => context.submissions.save(input))
    registerTool(server, 'submission_add_link', {
      title: '添加投稿状态链接（支持自定义抓取）',
      description: '用状态链接给期刊建档并抓取状态。内置支持 Editorial Express e-checksub 与 Elsevier Track 链接；其他任意 https 链接也可传入——若各投稿系统页面不同，可先调 submission_inspect_page 查看页面结构并试跑 script，再把自定义 script 一起传入（脚本会存到该记录，之后 submission_refresh 自动复用）。同时支持直接传 title/venue/number/date 一次填全元数据。返回记录上若带 warning 字段表示已建档但自动抓取未成功，可据提示用 submission_inspect_page 调试脚本。',
      inputSchema: {
        url: z.string().min(1).describe('投稿状态链接（https；支持任意期刊状态页）'),
        projectId: z.number().int().positive().describe('可选：关联项目 id').optional(),
        title: z.string().max(500).describe('可选：论文标题（传入后锁定，不被自动抓取覆盖）').optional(),
        venue: z.string().max(200).describe('可选：期刊名').optional(),
        number: z.string().max(80).describe('可选：稿件编号').optional(),
        date: z.string().max(40).describe('可选：投稿日期（如 2026-10-14 或 October 14, 2026）').optional(),
        script: z.string().max(20000).describe('可选：自定义提取脚本。在页面上下文执行的 JS 表达式/IIFE，返回对象、JSON 字符串或状态文字；对象字段支持 title、venue（或 journal）、number（或 manuscript）、status（pending/accepted/rejected/withdrawn 或 Under Review 等文字）、detail、date（或 submitted）。例：(() => ({ title: document.querySelector("h1")?.textContent?.trim(), status: document.querySelector(".status")?.textContent?.trim() }))()').optional()
      },
      annotations: write
    }, ({ url, projectId, title, venue, number, date, script }) => context.submissions.addLink(url, projectId ?? null, { title, venue, number, date, script }))
    registerTool(server, 'submission_inspect_page', {
      title: '查看投稿页面结构 / 试跑自定义抓取脚本',
      description: '让 AI 为不同投稿系统编写抓取方案：① 只传 url → 用无头 Chrome 打开页面，返回正文 text、表格 tables、键值对 fields、可选选择器线索 domHints、链接 links 和 loginWall（是否有密码框）；② 传 url + script → 在页面里试跑该脚本并返回 result（不写入任何投稿记录），返回空会自动轮询约 20 秒适应异步加载。调通后再用 submission_add_link 的 script 或 submission_save 的 extractScript 保存。注意：脚本只访问页面 DOM（安全沙箱），脚本需要有登录态的页面请在应用内登录平台同步；这里适合带 token/uuid/password 参数的免登录状态链接或公开页面。',
      inputSchema: {
        url: z.string().min(1).describe('要查看或试跑的页面链接（http/https）'),
        script: z.string().max(20000).describe('可选：试跑的 JS 表达式/IIFE，建议返回 { title, venue, number, status, detail, date } 对象').optional(),
        maxChars: z.number().int().min(1000).max(20000).optional(),
        timeoutMs: z.number().int().min(5000).max(45000).optional()
      },
      annotations: read
    }, ({ url, script, maxChars, timeoutMs }) => context.submissions.inspect(url, { script, maxChars, timeoutMs }))
    registerTool(server, 'submission_refresh', {
      title: '刷新链接类投稿状态',
      description: '重新抓取链接类投稿（优先执行该记录保存的自定义脚本 extractScript，否则按 Editorial Express / Elsevier 内置规则抓取）。可选传 script 与 id 一起：先更新这条记录的抓取脚本再立即执行。登录账号类（EM/ScholarOne/OpenReview）的同步在应用内点「刷新」。',
      inputSchema: {
        id: z.string().min(1).describe('可选：只刷新这条投稿；不传则刷新全部链接类记录（最多前 40 条）').optional(),
        script: z.string().max(20000).describe('可选：新的自定义提取脚本（需同时传 id）').optional()
      },
      annotations: write
    }, ({ id, script }) => context.submissions.refresh(id, script))
    registerTool(server, 'submission_delete', {
      title: '删除投稿记录',
      description: '删除一条投稿记录（仅删除本地记录）。',
      inputSchema: { id: z.string().min(1).describe('投稿 id') },
      annotations: destructive
    }, ({ id }) => context.submissions.remove(id))
  }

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

  // ── LaTeX 工作区（TeXCraft 编辑器 + 本机 MacTeX/Papilot 后端 + Overleaf 双向审阅）────────────
  // OpenCode 每次 tools/call 在 _meta["ai.opencode/sessionID"] 传会话 ID：据此查 chat_sessions 得到
  // 该对话所属的 BongProject 项目 ID 与工作目录 cwd，自动注入 latex_* 请求；不再跟随共享编辑器当前打开的项目。
  const resolveLatexSessionContext = extra => {
    const empty = { projectId: 0, cwd: '' }
    try {
      const sid = String(extra?._meta?.['ai.opencode/sessionID'] || extra?.meta?.['ai.opencode/sessionID'] || '').trim()
      if (!sid) return empty
      const row = context.database.db.prepare(
        "SELECT project_id, cwd FROM chat_sessions WHERE source_session_id = ? OR id = ? OR id = ? ORDER BY CASE WHEN project_id IS NULL THEN 1 ELSE 0 END, updated_at DESC LIMIT 1"
      ).get(sid, sid, 'opencode:' + sid)
      const cwd = String(row?.cwd || '').replace(/\/+$/, '')
      const pid = Number(row?.project_id) || 0
      if (pid) return { projectId: pid, cwd }
      if (cwd) {
        let best = null
        for (const project of context.database.listProjects() || []) {
          const sources = context.database.getWorkspace(project.id).sources || []
          for (const source of sources) {
            if (source.kind !== 'directory' || !source.path) continue
            const root = String(source.path).replace(/\/+$/, '')
            if (cwd === root || cwd.startsWith(root + '/')) {
              if (!best || root.length > best.len) best = { projectId: Number(project.id), len: root.length }
            }
          }
        }
        if (best) return { projectId: best.projectId, cwd }
        return { projectId: 0, cwd }
      }
    } catch { /* 查询失败时回退到桥接默认解析 */ }
    return empty
  }
  const latex = async (method, params = {}, extra) => {
    const merged = { ...params }
    const session = resolveLatexSessionContext(extra)
    if (!merged.projectId && session.projectId) merged.projectId = session.projectId
    if (!merged.cwd && session.cwd) merged.cwd = session.cwd
    const result = await requestTexcraft(context.config.userData, { method, params: merged }, method === 'compile' ? 300000 : 180000)
    if (!result?.ok) {
      const hint = result?.signIn ? '（需要先登录 Overleaf：请用户在 BongProject 的 LaTeX 标签页里点开 Overleaf 对话框登录）' : ''
      throw new Error(`${result?.error || 'LaTeX 操作失败'}${hint}`)
    }
    return result
  }
  const textArg = description => z.string().describe(description)
  const latexPid = id('可选：BongProject 项目 ID；默认自动取当前对话所属的项目（不需要 TeXCraft 窗口打开这个项目）').optional()
  const latexRoot = textArg('可选：锁定 LaTeX 目标目录的绝对路径（如主稿所在子文件夹）。优先级最高，不受共享 TeXCraft 窗口被其他会话切换的影响').optional()
  const bridgeTargetFields = input => ({
    ...(input?.projectId ? { projectId: input.projectId } : {}),
    ...(input?.root ? { root: String(input.root) } : {})
  })

  registerTool(server, 'latex_status', {
    title: 'LaTeX 工作区状态',
    description: '读取当前对话所属 BongProject 项目的 LaTeX 状态：目标根目录 root、主文件 main、Overleaf 同步状态摘要、最近编译结果，以及 TeXCraft 编辑器窗口当前打开的目录（editorOpenRoot）。即使共享编辑器打开了别的项目/目录，本工具也按本项目（或显式 root）返回，不需要切换编辑器。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('status', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_compile', {
    title: '编译 LaTeX',
    description: '用本机 MacTeX（Papilot 后端）编译目标项目的 LaTeX：若目标目录正在 TeXCraft 打开则编译编辑器项目并刷新预览，否则直接在目标目录编译（不切换、不重载编辑器）。返回编译状态、页数、耗时、问题列表（severity/message/file/line）和日志尾部。多目录项目可传 root 锁定主稿所在目录。',
    inputSchema: {
      main: textArg('可选：主文档相对目标 root 的路径（也支持 root 内的绝对路径），默认目标目录的主文档').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ main, ...rest }, extra) => latex('compile', { ...(main ? { main } : {}), ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_build_result', {
    title: '读取编译结果',
    description: '读取目标项目最近一次 LaTeX 编译的结果（状态、页数、问题列表、日志尾部），不会重新编译。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('buildResult', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_history', {
    title: '列出 LaTeX 历史版本',
    description: '列出目标 LaTeX 项目的可恢复历史版本（id、时间、作者、说明、涉及文件），按时间倒序。版本由 TeXCraft 保存时自动记录（按项目名存于 IndexedDB）。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('history', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_restore_version', {
    title: '恢复 LaTeX 历史版本',
    description: '把目标项目恢复到指定历史版本（用 latex_history 取 id）：把该版本的文件写回目标目录磁盘；若该目录正在编辑器打开，原地合并刷新（不整页重载）。',
    inputSchema: { id: textArg('要恢复的版本 id（来自 latex_history）'), projectId: latexPid, root: latexRoot },
    annotations: destructive
  }, ({ id: versionId, ...rest }, extra) => latex('restoreVersion', { id: versionId, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_sync', {
    title: '同步磁盘改动到 TeXCraft',
    description: '把磁盘上的最新改动增量合并进正在打开的 TeXCraft 编辑器（原地合并，不重载页面，保留光标与未保存输入）。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: write
  }, (input, extra) => latex('sync', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_overleaf_status', {
    title: 'Overleaf 同步状态',
    description: '读取项目的 Overleaf 同步状态（value.syncs 列表及 activePapilotId 字段，activePapilotId 对应该项目的 Overleaf 目录对应的 Papilot 项目 id；syncs 里 projectId 等于它的那一项就是本项目的同步状态）。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('overleafStatus', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_overleaf_projects', {
    title: '列出 Overleaf 项目',
    description: '列出已登录 Overleaf 账号里的项目（用来选择要关联的项目）。',
    inputSchema: {
      origin: textArg('可选：Overleaf 站点地址，默认 https://www.overleaf.com').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: read
  }, ({ origin }, extra) => latex('overleafProjects', origin ? { origin } : {}, extra))
  registerTool(server, 'latex_overleaf_compare', {
    title: '比较 Overleaf 项目（只读）',
    description: '把目标文件夹与指定 Overleaf 项目做只读比较：返回相同/仅 Overleaf/仅本地/内容不同的文件清单。绑定 Overleaf 请用 latex_overleaf_import（新建独立文件夹）。',
    inputSchema: {
      url: textArg('Overleaf 项目链接，例如 https://www.overleaf.com/project/...'),
      projectId: latexPid, root: latexRoot
    },
    annotations: read
  }, ({ url, ...rest }, extra) => latex('overleafCompare', { url, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_overleaf_link', {
    title: '绑定 Overleaf 项目（新建文件夹）',
    description: '在项目第一个来源的根目录下新建一个文件夹，把 Overleaf 项目下载进去并开始双向同步（不会和本地已有目录比较/合并）。等价于 latex_overleaf_import。',
    inputSchema: {
      url: textArg('Overleaf 项目链接'),
      choice: z.enum(['overleaf', 'local']).describe('已不再使用，仅为兼容保留').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ url }, extra) => latex('overleafImport', { url }, extra))
  registerTool(server, 'latex_overleaf_unlink', {
    title: '停止 Overleaf 同步',
    description: '解除目标目录与 Overleaf 的关联并停止同步（不会删除本地或 Overleaf 的文件）。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: destructive
  }, (input, extra) => latex('overleafUnlink', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_overleaf_retry', {
    title: '重试 Overleaf 同步',
    description: '对离线/无权限/登录失效的 Overleaf 同步执行重试。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: write
  }, (input, extra) => latex('overleafRetry', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_overleaf_conflict', {
    title: '处理 Overleaf 冲突',
    description: '处理一个同步冲突：action=use-mine 保留本地版本，action=dismiss 保留 Overleaf 的版本。conflict 是 latex_overleaf_status 里 activePapilotId 对应 sync 项的冲突 id。',
    inputSchema: {
      conflict: textArg('冲突 id（来自 latex_overleaf_status）'),
      action: z.enum(['use-mine', 'dismiss']).describe('use-mine 保留我的；dismiss 保留 Overleaf 的'),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ conflict, action, ...rest }, extra) => latex('overleafConflict', { conflict, action, ...bridgeTargetFields(rest) }, extra))

  registerTool(server, 'latex_files', {
    title: '列出 LaTeX 项目文件',
    description: '列出目标项目目录（root）下的文件（相对路径、字节数）和主文档路径。不需要该目录正在 TeXCraft 中打开。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('files', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_read_file', {
    title: '读取 LaTeX 文件',
    description: '读取目标 LaTeX 项目目录里的一个文本文件（相对目标根 root 的路径，或 root 内的绝对路径）。不需要该目录正在 TeXCraft 中打开；共享编辑器打开别的目录也不受影响。',
    inputSchema: {
      path: textArg('相对目标根目录的文件路径（如 main.tex），或 root 内的绝对路径'),
      projectId: latexPid, root: latexRoot
    },
    annotations: read
  }, ({ path, ...rest }, extra) => latex('readFile', { path, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_write_file', {
    title: '写入 LaTeX 文件',
    description: '把内容写入目标 LaTeX 项目目录的文件（相对 root 的路径或 root 内的绝对路径，不存在则新建）并写盘。若该目录正在 TeXCraft 打开，会实时原地合并进编辑器（不重载页面）；Overleaf 绑定目录的改动由 Papilot 自动同步到 Overleaf。',
    inputSchema: {
      path: textArg('相对目标根目录 root 的文件路径，或 root 内的绝对路径'),
      content: textArg('完整的新文件内容（UTF-8 文本）'),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ path, content, ...rest }, extra) => latex('writeFile', { path, content, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_save', {
    title: '保存 TeXCraft 编辑器改动',
    description: '把当前在 TeXCraft 里打开的编辑器尚未写盘的改动立即写回磁盘。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: write
  }, (input, extra) => latex('flush', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_folders', {
    title: '列出 LaTeX 项目文件夹',
    description: '列出目标 BongProject 项目在 TeXCraft 侧栏里的文件夹（本地文件夹、Overleaf 绑定的文件夹、固定文件夹），active 为当前目标根目录。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('folders', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_open_folder', {
    title: '切换 TeXCraft 打开的文件夹',
    description: '把共享 TeXCraft 编辑器窗口切换到指定文件夹（会切换编辑器显示的目录）。只是读文件/编译/写评论不需要调用它。',
    inputSchema: { root: textArg('文件夹的绝对路径'), projectId: latexPid },
    annotations: write
  }, ({ root, ...rest }, extra) => latex('openFolder', { root, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_overleaf_push', {
    title: '推送改动到 Overleaf',
    description: '把编辑器改动写盘，并把本地评论/建议同步到 Overleaf（评论成 Overleaf 评论线程，建议成 tracked change），然后等 Overleaf 同步把本地文本改动发送出去（最多等 timeoutMs），返回同步状态、冲突与评论推送结果。',
    inputSchema: {
      timeoutMs: z.number().int().min(2000).max(120000).describe('等待同步完成的毫秒数，默认 20000').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ timeoutMs, ...rest }, extra) => latex('overleafPush', { ...(timeoutMs ? { timeoutMs } : {}), ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_review_list', {
    title: '列出 LaTeX 审阅（评论与建议）',
    description: '列出目标项目 .texcraft/review/ 里的评论线程与修改建议（id、kind=thread/suggestion、文件路径、起止字符偏移、原文、状态、评论文字/建议替换文字、overleaf 映射）。不需要 TeXCraft 打开该目录。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: read
  }, (input, extra) => latex('reviewList', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_review_comment', {
    title: '给 LaTeX 文字添加评论',
    description: '在目标项目的源文件上，对字符区间 start..end（Unicode 码点，从 0 起，end 不含）添加一条审阅评论：原地显示到 TeXCraft 审阅面板（不重载编辑器）；若目录已绑定 Overleaf，几秒内自动推送到 Overleaf 成为评论线程。',
    inputSchema: {
      path: textArg('相对项目根目录的源文件路径，如 main.tex'),
      start: z.number().int().min(0).describe('选区起始字符偏移（Unicode 码点，从 0 起）'),
      end: z.number().int().min(0).describe('选区结束字符偏移（不含）'),
      text: textArg('评论内容'),
      author: textArg('可选：作者名，默认 Agent').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ path: filePath, start, end, text, author, ...rest }, extra) => latex('reviewComment', { path: filePath, start, end, text, ...(author ? { author } : {}), ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_review_suggest', {
    title: '给 LaTeX 文字添加修改建议',
    description: '在目标项目的源文件上，对字符区间 start..end（Unicode 码点，从 0 起，end 不含）提出替换建议 text（空字符串表示删除，start=end 表示插入）：原地显示到 TeXCraft 审阅面板（不重载编辑器）；若目录已绑定 Overleaf，几秒内自动作为 Overleaf tracked-change（审阅建议）推送，Overleaf 上会显示建议。',
    inputSchema: {
      path: textArg('相对项目根目录的源文件路径，如 main.tex'),
      start: z.number().int().min(0).describe('选区起始字符偏移（Unicode 码点，从 0 起）'),
      end: z.number().int().min(0).describe('选区结束字符偏移（不含）'),
      text: textArg('建议替换成什么（空字符串表示删除）'),
      author: textArg('可选：作者名，默认 Agent').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ path: filePath, start, end, text, author, ...rest }, extra) => latex('reviewSuggest', { path: filePath, start, end, text, ...(author ? { author } : {}), ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_overleaf_push_review', {
    title: '推送评论和建议到 Overleaf',
    description: '把目标项目的 TeXCraft 审阅（.texcraft/review/ 中未推过的评论与建议，以及已推送评论的新回复/状态）推到已关联的 Overleaf 项目：评论走 comments/threads 接口建成 Overleaf 评论线程，建议通过 OT 以真正的 tracked-change（即使账号 Track Changes 开关关闭也带跟踪标记）发送。返回每条结果与中文汇总 message。',
    inputSchema: { projectId: latexPid, root: latexRoot },
    annotations: write
  }, (input, extra) => latex('overleafPushReview', bridgeTargetFields(input), extra))
  registerTool(server, 'latex_review_sync', {
    title: '同步 Overleaf 评论与修订',
    description: '同步目标 Overleaf 目录的评论、回复、解决状态和修订：type=sync（默认，先推后拉）/ push（只推到 Overleaf）/ pull（只从 Overleaf 拉取新评论和回复到本地审阅面板）。',
    inputSchema: {
      type: z.enum(['sync', 'push', 'pull']).describe('sync=双向同步（默认）；push=推到 Overleaf；pull=从 Overleaf 拉取').optional(),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ type, ...rest }, extra) => latex('overleafReviewSync', { type: type || 'sync', ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_overleaf_merge', {
    title: '合并 Overleaf 冲突',
    description: '一次性处理目标项目的全部 Overleaf 冲突：strategy=local 全部保留本地版本，strategy=overleaf 全部保留 Overleaf 版本。没有冲突时返回 resolved: 0。',
    inputSchema: {
      strategy: z.enum(['local', 'overleaf']).describe('local 全部保留本地；overleaf 全部保留 Overleaf').default('local'),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ strategy, ...rest }, extra) => latex('overleafMerge', { strategy, ...bridgeTargetFields(rest) }, extra))
  registerTool(server, 'latex_overleaf_import', {
    title: '导入 Overleaf 项目为项目里的独立文件夹',
    description: '在 BongProject 项目第一个来源的根目录下新建一个文件夹，把 Overleaf 项目下载进去并建立 Overleaf 同步（独立文件夹，不和本地目录比较/合并）。',
    inputSchema: {
      url: textArg('Overleaf 项目链接，例如 https://www.overleaf.com/project/...'),
      projectId: latexPid, root: latexRoot
    },
    annotations: write
  }, ({ url }, extra) => latex('overleafImport', { url }, extra))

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
