const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseService } = require('../electron/services/database-service')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')
const { createServices } = require('../mcp/context')
const { createMcpServer } = require('../mcp/server')
const { listenForBrowserOpens } = require('../electron/services/browser-bridge-service')
const { listenForPdfEditRequests } = require('../electron/services/pdf-edit-bridge-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-mcp-'))
const dbPath = path.join(tmp, 'database.db')
const sourcePath = path.join(tmp, 'source')
fs.mkdirSync(sourcePath, { recursive: true })
fs.writeFileSync(path.join(sourcePath, 'notes.md'), '# MCP source\n\nhello')

;(async () => {
  const seed = new DatabaseService(dbPath)
  seed.db.close()
  const context = createServices({
    appData: tmp,
    userData: tmp,
    dbPath,
    bongmasterPath: path.join(tmp, 'missing-bongmaster.db'),
    repoRoot: path.resolve(__dirname, '..'),
    pdfEngineBinary: '',
    ocrModels: ''
  })
  const externalOpens = []
  const server = createMcpServer(context, { openExternal: async url => { externalOpens.push(url); return { opened: true, target: 'external', url } } })
  const client = new Client({ name: 'bongproject-check', version: '0.0.1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])

  const textValue = result => {
    const block = result.content?.find(item => item.type === 'text')
    return block ? block.text : ''
  }
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    if (result.isError) throw new Error(`${name}: ${textValue(result)}`)
    return JSON.parse(textValue(result))
  }

  const listed = await client.listTools()
  const names = new Set(listed.tools.map(tool => tool.name))
  assert.ok(names.size >= 40, `expected a broad tool set, got ${names.size}`)
  for (const name of ['project_list', 'project_save', 'source_add', 'asset_list', 'literature_save', 'literature_rename_attachment', 'note_save', 'chat_get', 'pdf_edit', 'pdf_open_editor', 'workbench_save', 'bookmark_list', 'bookmark_save', 'bookmark_delete', 'bookmark_folder', 'file_read', 'paper_search', 'paper_get', 'paper_library_stats', 'paper_save_to_project']) {
    assert.ok(names.has(name), `missing tool ${name}`)
  }
  const promptList = await client.listPrompts()
  assert.deepEqual(promptList.prompts.map(prompt => prompt.name).sort(), ['literature-review', 'project-briefing'])
  const templates = await client.listResourceTemplates()
  assert.ok(templates.resourceTemplates.length >= 7)

  const project = await call('project_save', { name: 'MCP Check', status: '进行中', priority: '高' })
  assert.equal(project.name, 'MCP Check')
  assert.equal((await call('project_list'))[0].id, project.id)
  assert.equal((await call('project_get', { projectId: project.id })).id, project.id)

  const workspace = await call('source_add', { projectId: project.id, path: sourcePath, kind: 'directory' })
  assert.equal(workspace.sources.length, 1)
  const assets = await call('asset_list', { projectId: project.id })
  assert.equal(assets.total, 1)
  assert.equal(assets.assets[0].name, 'notes.md')
  const resolved = await call('asset_resolve_path', { projectId: project.id, path: 'notes.md', sourceId: workspace.sources[0].id })
  assert.equal(resolved.name, 'notes.md')
  const read = await call('file_read', { projectId: project.id, ref: resolved })
  assert.match(read.text, /hello/)
  const written = await call('file_write', { projectId: project.id, ref: resolved, text: 'updated' })
  assert.equal(written.size, 7)
  assert.equal(fs.readFileSync(path.join(sourcePath, 'notes.md'), 'utf8'), 'updated')
  const renamed = await call('asset_rename', { projectId: project.id, sourceId: workspace.sources[0].id, path: 'notes.md', newName: 'renamed.md' })
  assert.ok(renamed.undo?.token)
  assert.ok(fs.existsSync(path.join(sourcePath, 'renamed.md')))
  const undone = await call('asset_undo', { projectId: project.id, token: renamed.undo.token })
  assert.equal(undone.relativePath, 'notes.md')
  assert.ok(fs.existsSync(path.join(sourcePath, 'notes.md')))

  fs.writeFileSync(path.join(sourcePath, 'mcp-paper.pdf'), '%PDF-1.4\n%%EOF\n')
  await call('source_refresh', { projectId: project.id })
  const pdfAsset = (await call('asset_list', { projectId: project.id })).assets.find(file => file.name === 'mcp-paper.pdf')
  assert.ok(pdfAsset, 'refreshed source should index mcp-paper.pdf')
  const pdfRequests = []
  const editBridge = await listenForPdfEditRequests(tmp, async input => { pdfRequests.push(input); return { delivered: true, name: 'mcp-paper.pdf' } })
  try {
    const opened = await call('pdf_open_editor', { projectId: project.id, ref: { type: 'asset', assetId: pdfAsset.id } })
    assert.equal(opened.opened, true)
    assert.equal(opened.editor, 'darkline-embedded')
    assert.deepEqual(pdfRequests, [{ projectId: project.id, ref: { type: 'asset', assetId: pdfAsset.id } }])
  } finally {
    await editBridge.close()
  }
  const noEditor = await client.callTool({ name: 'pdf_open_editor', arguments: { projectId: project.id, ref: { type: 'asset', assetId: pdfAsset.id } } })
  assert.equal(noEditor.isError, true)
  assert.match(textValue(noEditor), /未运行|没有响应/)

  const literature = await call('literature_save', { projectId: project.id, title: 'MCP Paper', authors: 'Yang', year: 2026 })
  assert.equal(literature.title, 'MCP Paper')
  assert.deepEqual((await call('literature_collections', { projectId: project.id, action: 'create', name: 'Methods' })).name, 'Methods')
  assert.equal((await call('literature_list', { projectId: project.id, query: 'paper' })).total, 1)
  const attached = await call('literature_attach', { projectId: project.id, itemId: literature.id, filePath: path.join(sourcePath, 'mcp-paper.pdf') })
  assert.equal(attached.attachments.length, 1)
  const renamedAttachment = await call('literature_rename_attachment', { projectId: project.id, itemId: literature.id, attachmentId: attached.attachments[0].id, name: 'renamed-paper' })
  assert.equal(renamedAttachment.attachments[0].name, 'renamed-paper.pdf')

  const paperStats = await call('paper_library_stats')
  assert.equal(typeof paperStats.papers, 'number')
  await context.paperWatch.invoke('save_local_paper', { input: { title: 'MCP Paper Watch Test', authors: ['Yang'], journal: 'RFS', status: 'R&R' } })
  const paperPage = await call('paper_search', { query: 'MCP Paper Watch Test', page_size: 5 })
  assert.equal(paperPage.total, 1)
  assert.match(paperPage.items[0].id, /^rr:/)
  const paperDetail = await call('paper_get', { id: paperPage.items[0].id })
  assert.equal(paperDetail.title, 'MCP Paper Watch Test')
  assert.equal(paperDetail.journal, 'Review of Financial Studies')
  const savedPaper = await call('paper_save_to_project', { projectId: project.id, paperId: paperPage.items[0].id })
  assert.equal(savedPaper.duplicate, false)
  assert.equal(savedPaper.item.journal, 'Working Paper')
  assert.equal(savedPaper.item.tags, 'Paper Watch')
  const duplicatePaper = await call('paper_save_to_project', { projectId: project.id, paperId: paperPage.items[0].id })
  assert.equal(duplicatePaper.duplicate, true)
  assert.equal(duplicatePaper.item.id, savedPaper.item.id)

  context.database.db.prepare(`INSERT INTO library_papers (id, title, title_key, authors_json, authors_text, journal, journal_code, field, year, doi, abstract, url, fetched_at, updated_at, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('mcp-lib-1', 'MCP Library Paper', 'mcp library paper', '["Yang"]', 'Yang', 'Journal of Finance', 'JF', 'Finance', 2025, '10.9999/mcp-test', 'Abstract text', 'https://example.com/paper', '2026-01-01', '2026-01-01', '{}')
  const libraryPage = await call('paper_search', { query: 'MCP Library Paper', journal: 'JF', page_size: 5 })
  assert.equal(libraryPage.total, 1)
  assert.equal(libraryPage.items[0].id, 'mcp-lib-1')
  const libraryDetail = await call('paper_get', { id: 'mcp-lib-1' })
  assert.equal(libraryDetail.journal, 'Journal of Finance')
  assert.equal(libraryDetail.doi, '10.9999/mcp-test')
  const savedLibrary = await call('paper_save_to_project', { projectId: project.id, paperId: 'mcp-lib-1' })
  assert.equal(savedLibrary.duplicate, false)
  assert.equal(savedLibrary.item.journal, 'Journal of Finance')
  assert.equal(savedLibrary.item.tags, 'Paper Watch, JF')

  const hubCol = await call('literature_collections', { projectId: 0, action: 'create', name: 'MCP 关注分类' })
  assert.equal(hubCol.project_id, 0)
  const hubSavedPaper = await call('paper_save_to_project', { projectId: 0, paperId: paperPage.items[0].id })
  assert.equal(hubSavedPaper.duplicate, false)
  assert.equal(hubSavedPaper.item.project_id, 0)
  assert.equal(hubSavedPaper.project.name, '关注文献')
  const hubDupPaper = await call('paper_save_to_project', { projectId: 0, paperId: paperPage.items[0].id })
  assert.equal(hubDupPaper.duplicate, true)
  const hubLitList = await call('literature_list', { projectId: 0, query: 'MCP Paper Watch Test' })
  assert.equal(hubLitList.total, 1)
  const projLitList = await call('literature_list', { projectId: project.id, query: 'MCP Paper Watch Test' })
  assert.equal(projLitList.total, 1)
  assert.ok(projLitList.items.every(item => item.project_id === project.id), 'projectId=0 的 MCP 文献不写入项目文献表')

  const note = await call('note_save', { projectId: project.id, title: 'MCP Note', content: 'hello' })
  assert.equal(note.title, 'MCP Note')
  assert.deepEqual((await call('note_categories', { projectId: project.id })), [])
  assert.equal((await call('note_list', { projectId: project.id })).notes.length, 1)

  // projectId = 0 走独立 hub_notes 表（主页杂项便签），不碰项目便签
  const hubNote = await call('note_save', { projectId: 0, title: '主页杂项', content: 'via bongproject MCP', category: '杂记' })
  assert.equal(hubNote.title, '主页杂项')
  assert.deepEqual(await call('note_categories', { projectId: 0 }), ['杂记'])
  assert.deepEqual(await call('note_categories', { projectId: project.id }), [], '主页便签分类不污染项目分类')
  assert.equal((await call('note_list', { projectId: 0 })).notes.length, 1)
  assert.equal((await call('note_get', { projectId: 0, noteId: hubNote.id })).content, 'via bongproject MCP')
  assert.equal((await call('note_list', { projectId: project.id })).notes.length, 1, '项目便签数量不受主页便签影响')
  await call('note_delete', { projectId: 0, noteId: hubNote.id })
  assert.equal((await call('note_list', { projectId: 0 })).notes.length, 0)
  await call('note_restore', { projectId: 0, noteId: hubNote.id })
  assert.equal((await call('note_list', { projectId: 0 })).notes.length, 1)

  const workbench = await call('workbench_save', { projectId: project.id, state: { files: [{ type: 'asset', assetId: assets.assets[0].id, name: 'notes.md', kind: 'paper', path: 'notes.md' }], active: 'asset:' + assets.assets[0].id } })
  assert.equal(workbench.files.length, 1)
  assert.equal((await call('workbench_get', { projectId: project.id })).active, workbench.active)

  const folder = await call('bookmark_folder', { projectId: project.id, action: 'create', name: '论文工具' })
  assert.equal(folder.created, true)
  const createdBookmark = await call('bookmark_save', { projectId: project.id, url: 'https://www.example.com/paper', name: 'Example 论文', folderId: folder.folder.id })
  assert.equal(createdBookmark.created, true)
  assert.equal(createdBookmark.bookmark.folder, '论文工具')
  const renamedBookmark = await call('bookmark_save', { projectId: project.id, key: createdBookmark.bookmark.key, name: 'Example 论文（改）' })
  assert.equal(renamedBookmark.created, false)
  assert.equal(renamedBookmark.bookmark.name, 'Example 论文（改）')
  const listedBookmarks = await call('bookmark_list', { projectId: project.id })
  assert.equal(listedBookmarks.folders.length, 1)
  assert.equal(listedBookmarks.bookmarks.length, 1)
  assert.equal(listedBookmarks.bookmarks[0].folderId, folder.folder.id)
  const renamedFolder = await call('bookmark_folder', { projectId: project.id, action: 'rename', folderId: folder.folder.id, name: '期刊工具' })
  assert.equal(renamedFolder.folder.name, '期刊工具')
  assert.equal((await call('bookmark_list', { projectId: project.id })).bookmarks[0].folder, '期刊工具')
  const deletedBookmark = await call('bookmark_delete', { projectId: project.id, url: 'https://www.example.com/paper' })
  assert.equal(deletedBookmark.deleted, true)
  assert.equal((await call('bookmark_list', { projectId: project.id })).bookmarks.length, 0)
  const removedFolder = await call('bookmark_folder', { projectId: project.id, action: 'delete', folderId: folder.folder.id })
  assert.equal(removedFolder.deleted, true)
  assert.equal((await call('bookmark_folder', { projectId: project.id, action: 'list' })).length, 0)

  const browserRequests = []
  const bridge = await listenForBrowserOpens(tmp, async input => { browserRequests.push(input); return true })
  try {
    const opened = await call('open_external', { url: 'https://example.com/docs', projectId: project.id })
    assert.equal(opened.target, 'workbench')
    assert.equal(opened.projectId, project.id)
    assert.deepEqual(browserRequests, [{ url: 'https://example.com/docs', projectId: project.id }])
  } finally {
    await bridge.close()
  }
  const failingBridge = await listenForBrowserOpens(tmp, async () => { throw new Error('stale project') })
  try {
    const bridgeFailure = await call('open_external', { url: 'https://example.com/bridge-error', projectId: project.id })
    assert.equal(bridgeFailure.target, 'external')
  } finally {
    await failingBridge.close()
  }
  const fallback = await call('open_external', { url: 'https://example.com/offline' })
  assert.equal(fallback.target, 'external')
  assert.deepEqual(externalOpens, ['https://example.com/bridge-error', 'https://example.com/offline'])
  const invalidBrowserProject = await client.callTool({ name: 'open_external', arguments: { url: 'https://example.com', projectId: 999999 } })
  assert.equal(invalidBrowserProject.isError, true)
  assert.match(textValue(invalidBrowserProject), /未找到该项目/)

  const overview = await call('project_overview', { projectId: project.id })
  assert.equal(overview.counts.assets, 2)
  assert.equal(overview.counts.literature, 3)
  assert.equal(overview.counts.notes, 1)
  assert.deepEqual(await call('chat_list', { projectId: project.id }), [])
  const pdfStatus = await call('pdf_status')
  assert.equal(typeof pdfStatus.engine.available, 'boolean')
  assert.equal(typeof pdfStatus.tesseract.available, 'boolean')

  const projectsResource = await client.readResource({ uri: 'bongproject://projects' })
  assert.match(projectsResource.contents[0].text, /MCP Check/)
  const sourcesResource = await client.readResource({ uri: `bongproject://projects/${project.id}/sources` })
  assert.match(sourcesResource.contents[0].text, /source/)
  const prompt = await client.getPrompt({ name: 'project-briefing', arguments: { projectId: String(project.id), goal: 'summarize' } })
  assert.match(prompt.messages[0].content.text, /MCP Check/)

  const missing = await client.callTool({ name: 'project_get', arguments: { projectId: 999999 } })
  assert.equal(missing.isError, true)
  assert.match(textValue(missing), /未找到该项目/)

  await client.close()
  await server.close()
  context.close()

  const stdio = new StdioClientTransport({
    command: path.join(__dirname, '..', 'scripts', 'bongproject-mcp'),
    args: ['--db', dbPath, '--bongmaster-db', path.join(tmp, 'missing-bongmaster.db')],
    stderr: 'pipe'
  })
  const stdioClient = new Client({ name: 'bongproject-stdio-check', version: '0.0.1' })
  await stdioClient.connect(stdio)
  const stdioTools = await stdioClient.listTools()
  assert.ok(stdioTools.tools.some(tool => tool.name === 'asset_undo'))
  const stdioHubNotes = await stdioClient.callTool({ name: 'note_list', arguments: { projectId: 0 } })
  const parsedStdioHub = JSON.parse(stdioHubNotes.content.find(c => c.type === 'text').text)
  assert.equal(parsedStdioHub.notes.length, 1, '跨进程 stdio MCP 同样读到同一条主页便签')
  assert.equal(parsedStdioHub.notes[0].title, '主页杂项')
  await stdioClient.close()
  console.log('mcp check passed')
})().catch(failure => {
  console.error(failure)
  process.exitCode = 1
}).finally(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})
