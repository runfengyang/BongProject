const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { DatabaseService } = require('../electron/services/database-service')
const { AssetService } = require('../electron/services/asset-service')
const { LiteratureService } = require('../electron/services/literature-service')
const { BongMasterService } = require('../electron/services/bongmaster-service')
const { LocalNotesService } = require('../electron/services/local-notes-service')
const { ChatService } = require('../electron/services/chat-service')
const { PdfEngineService } = require('../electron/services/pdf-engine-service')
const { PaperWatchService } = require('../electron/services/paper-watch-service')
const { ensureSubmissionColumns, classify: subClassify, toIsoDate: subIsoDate, decodeHtmlBuffer, parseEditorialHtml, normalizeExtracted, runScriptOnUrl, inspectPage: inspectLinkPage, linkIdForUrl, CHROME_UA } = require('../electron/services/submission-custom-link')
const submissionPortals = require('../electron/services/submission-portals')

function platformAppData() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
}

function cliOption(argv, name) {
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === `--${name}`) return argv[index + 1] || ''
    if (value.startsWith(`--${name}=`)) return value.slice(name.length + 3)
  }
  return ''
}

function resolveConfig(argv = process.argv.slice(2)) {
  const appData = platformAppData()
  const userData = path.resolve(cliOption(argv, 'user-data-dir') || process.env.BONGPROJECT_USER_DATA || path.join(appData, 'BongProject'))
  const dbPath = path.resolve(cliOption(argv, 'db') || process.env.BONGPROJECT_DB || path.join(userData, 'database.db'))
  const bongmasterPath = path.resolve(cliOption(argv, 'bongmaster-db') || process.env.BONGMASTER_DB_PATH || path.join(appData, 'bongmaster-vue', 'database.db'))
  const repoRoot = path.resolve(__dirname, '..')
  return {
    appData,
    userData,
    dbPath,
    bongmasterPath,
    repoRoot,
    pdfEngineBinary: cliOption(argv, 'pdf-engine') || process.env.BONG_PDF_ENGINE_BINARY || '',
    ocrModels: cliOption(argv, 'ocr-models') || process.env.BONG_PDF_OCR_MODELS || ''
  }
}

function hasOcrModels(directory) {
  try {
    return fs.statSync(directory).isDirectory() && fs.readdirSync(directory).some(name => name.endsWith('.kpocr'))
  } catch {
    return false
  }
}

function readOcrConfig(userData) {
  try { return JSON.parse(fs.readFileSync(path.join(userData, 'pdf-ocr.json'), 'utf8')) } catch { return {} }
}

function ocrModelDirectory(config) {
  const configured = readOcrConfig(config.userData).modelDir
  return [
    config.ocrModels,
    configured,
    path.join(config.userData, 'pdf-ocr-models'),
    path.join(config.repoRoot, 'pdf-engine', 'models')
  ].filter(Boolean).find(hasOcrModels) || ''
}

function createServices(config = resolveConfig()) {
  if (!fs.existsSync(config.dbPath)) {
    throw new Error(`找不到 BongProject 数据库：${config.dbPath}。请先打开应用，或通过 --db/BONGPROJECT_DB 指定路径。`)
  }
  const database = new DatabaseService(config.dbPath)
  const assets = new AssetService(database)
  const literature = new LiteratureService(database, config.userData)
  const bongmaster = new BongMasterService(config.bongmasterPath)
  const localNotes = new LocalNotesService(database.db)
  const hubNotes = new LocalNotesService(database.db, { hub: true })
  // 便签统一存 BongProject 本地库（个人版与公开版一致，不再连接 BongMaster 数据库）。
  const bongmasterEnabled = false
  const kimiKernelEnabled = require('../package.json').kimiKernel === true
  const chats = new ChatService(database, { dataDir: config.userData, excludeKimiUsage: !kimiKernelEnabled, skipKimiScan: !kimiKernelEnabled })
  const pdfEngine = new PdfEngineService({ binary: config.pdfEngineBinary })
  const paperWatch = new PaperWatchService({ databasePath: config.dbPath })

  function noteBackend(projectId) {
    if (Number(projectId) === 0) return { type: 'hub', projectId: 0, service: hubNotes }
    const project = database.getProject(projectId)
    if (!bongmasterEnabled || !project.bongmaster_id) return { type: 'local', project, service: localNotes }
    return { type: 'bongmaster', project, service: bongmaster, projectId: project.bongmaster_id }
  }

  function bongmasterNote(projectId, noteId) {
    const backend = noteBackend(projectId)
    if (backend.type !== 'bongmaster') return null
    backend.service.ensure()
    return backend.service.db.prepare(`SELECT dn.* FROM desktop_notes dn
      JOIN note_project_links npl ON npl.note_id = dn.id
      WHERE dn.id = ? AND npl.project_id = ? LIMIT 1`).get(Number(noteId), backend.projectId)
  }

  const undoJournal = new Map()
  const undo = {
    register(projectId, descriptor, label) {
      const token = randomUUID()
      undoJournal.set(token, { projectId, descriptor, label })
      if (undoJournal.size > 100) undoJournal.delete(undoJournal.keys().next().value)
      return { token, label }
    },
    async execute(projectId, token) {
      const record = undoJournal.get(token)
      if (!record || record.projectId !== projectId) throw new Error('撤销记录已失效')
      const descriptor = record.descriptor
      let result
      if (descriptor.type === 'discard') result = await assets.trashEntry(projectId, { sourceId: descriptor.sourceId, path: descriptor.path })
      else if (descriptor.type === 'move') result = await assets.moveEntryExact(projectId, descriptor)
      else if (descriptor.type === 'rename') result = await assets.renameEntry(projectId, { sourceId: descriptor.sourceId, path: descriptor.path, newName: descriptor.name })
      else if (descriptor.type === 'restore') result = await assets.restoreTrashedEntry(projectId, descriptor)
      else throw new Error('未知的撤销操作')
      undoJournal.delete(token)
      return result
    }
  }

  const notes = {
    status(projectId) {
      const backend = noteBackend(projectId)
      if (backend.type !== 'bongmaster') return { linked: false, local: true, available: true, error: '', path: '' }
      return { linked: true, local: false, ...backend.service.status() }
    },
    list(projectId) {
      const backend = noteBackend(projectId)
      const status = notes.status(projectId)
      const rows = backend.type === 'bongmaster'
        ? (status.available ? bongmaster.listNotes(backend.projectId) : [])
        : backend.service.listNotes(projectId)
      return { ...status, notes: rows, categories: backend.type === 'bongmaster'
        ? (status.available ? bongmaster.listCategories() : [])
        : backend.service.listCategories(projectId) }
    },
    get(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type !== 'bongmaster') return backend.service.getNote(projectId, noteId)
      if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
      return bongmaster.getNote(noteId)
    },
    create(projectId, input) {
      const backend = noteBackend(projectId)
      return backend.type === 'bongmaster'
        ? bongmaster.createNote(backend.projectId, input)
        : backend.service.createNote(projectId, input)
    },
    update(projectId, noteId, input, expectedHash) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.updateNote(noteId, input, expectedHash)
      }
      return backend.service.updateNote(projectId, noteId, input, expectedHash)
    },
    delete(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.deleteNote(noteId)
      }
      return backend.service.deleteNote(projectId, noteId)
    },
    restore(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.restoreNote(noteId)
      }
      return backend.service.restoreNote(projectId, noteId)
    }
  }


  const SUB_ABS = { 'journal of finance': '4*', 'journal of financial economics': '4*', 'review of financial studies': '4*', 'management science': '4*', 'journal of financial and quantitative analysis': '4', 'review of finance': '4', 'review of asset pricing studies': '3', 'journal of banking & finance': '3', 'journal of corporate finance': '3', 'annals of operations research': '3', 'ecological economics': '3' }
  const SUB_VENUES = { raps: 'Review of Asset Pricing Studies', jf: 'Journal of Finance', rfs: 'Review of Financial Studies', jfe: 'Journal of Financial Economics', jfqa: 'Journal of Financial and Quantitative Analysis', rf: 'Review of Finance' }
  const SUB_STATUS = ['pending', 'accepted', 'rejected', 'withdrawn']
  const SUB_ABS_VALUES = ['4*', '4', '3', '2', '1', '']

  function subEnsure() {
    database.db.exec(`
      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', venue TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending', number TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
        roles_json TEXT NOT NULL DEFAULT '[]', date TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', abs TEXT NOT NULL DEFAULT '',
        status_url TEXT NOT NULL DEFAULT '', project_id INTEGER, raw_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS submission_accounts (
        platform TEXT PRIMARY KEY, account TEXT NOT NULL DEFAULT '', connected INTEGER NOT NULL DEFAULT 0, synced_at INTEGER, error TEXT NOT NULL DEFAULT ''
      );
    `)
    ensureSubmissionColumns(database.db)
  }

  function chromeProfileDir() {
    const dir = path.join(config.userData, 'submission-mcp-chrome')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  function subRow(row) {
    if (!row) return null
    const project = row.project_id ? database.getProject(row.project_id) : null
    return {
      id: row.id, title: row.title, venue: row.venue, source: row.source, status: row.status, number: row.number,
      detail: row.detail, date: row.date, note: row.note, abs: row.abs, statusUrl: row.status_url,
      extractScript: row.extract_script || '', projectId: row.project_id || null, projectName: project?.name || '', updatedAt: row.updated_at
    }
  }

  function sourceForHost(hostname) {
    const h = String(hostname || '').toLowerCase()
    if (h.endsWith('editorialmanager.com')) return 'Editorial Manager'
    if (h.endsWith('manuscriptcentral.com')) return 'ScholarOne'
    if (h.endsWith('openreview.net')) return 'OpenReview'
    if (h.endsWith('springernature.com')) return 'Springer Nature'
    if (h.endsWith('researchexchange.com')) return 'IEEE'
    if (h.endsWith('editorialexpress.com')) return 'Editorial Express'
    return h.replace(/^www\./, '') || '状态链接'
  }

  function subParseLink(rawUrl) {
    let url
    try { url = new URL(String(rawUrl || '').trim()) } catch { throw new Error('无效的链接') }
    const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !loopback) throw new Error('只支持 https 链接（本机 127.0.0.1/localhost 自测地址除外）')
    if (/(^|\.)editorialexpress\.com$/i.test(url.hostname) && /e-checksub/i.test(url.pathname)) {
      const manuscript = url.searchParams.get('manuscript') || ''
      const dbase = (url.searchParams.get('dbase') || '').toLowerCase()
      if (!manuscript) throw new Error('Editorial Express 状态链接缺少 manuscript 参数')
      const venue = SUB_VENUES[dbase] || (dbase ? dbase.toUpperCase() : '')
      return { source: 'Editorial Express', id: `Editorial Express|${dbase}|${manuscript}`, number: manuscript, venue, url: url.href }
    }
    if (/(^|\.)authorhub\.elsevier\.com$/i.test(url.hostname)) {
      const uuid = url.searchParams.get('uuid') || ''
      if (!uuid) throw new Error('Elsevier 追踪链接缺少 uuid 参数')
      return { source: 'Elsevier', id: `Elsevier|${uuid}`, number: '', venue: '', url: url.href }
    }
    return { source: sourceForHost(url.hostname), id: linkIdForUrl(url.href), number: '', venue: '', url: url.href }
  }

  const subGetRow = id => database.db.prepare('SELECT * FROM submissions WHERE id = ?').get(String(id || ''))

  function applyExtractedFields(rowId, ex = {}, opts = {}) {
    const existing = subGetRow(rowId)
    if (!existing) return null
    const title = (existing.title_manual && !opts.forceTitle) ? existing.title : (ex.title || existing.title)
    const venue = ex.venue || existing.venue
    const number = ex.number || existing.number
    const detail = ex.detail !== undefined ? ex.detail : existing.detail
    const status = SUB_STATUS.includes(ex.status) ? ex.status : existing.status
    const date = ex.date || existing.date
    const note = existing.note || (opts.editorNote ? opts.editorNote : existing.note)
    const abs = existing.abs || SUB_ABS[String(venue || '').toLowerCase()] || ''
    database.db.prepare('UPDATE submissions SET title = ?, venue = ?, number = ?, detail = ?, status = ?, date = ?, note = ?, abs = ?, updated_at = ? WHERE id = ?')
      .run(title, venue, number, detail, status, date, note, abs, Date.now(), rowId)
    return subGetRow(rowId)
  }

  async function subFetchEditorial(row) {
    const res = await fetch(row.status_url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': CHROME_UA } })
    if (!res.ok) throw new Error('Editorial Express 状态页返回 HTTP ' + res.status)
    const html = decodeHtmlBuffer(await res.arrayBuffer(), res.headers.get('content-type') || '', row.status_url)
    const d = parseEditorialHtml(html)
    if (!d.status && !d.journal) throw new Error('状态页未包含 Editorial Express 投稿状态（链接可能已失效）')
    return applyExtractedFields(row.id, {
      venue: d.journal || undefined, number: d.manuscript || undefined,
      detail: d.status || undefined, status: d.status ? subClassify(d.status) : undefined, date: d.date || undefined
    }, { editorNote: d.editor ? 'Editor in charge: ' + d.editor : '' })
  }

  async function subFetchElsevier(row) {
    const r = await runScriptOnUrl(row.status_url, submissionPortals.ELSEVIER, { userDataDir: chromeProfileDir(), timeoutMs: 25000 })
    let val = r.value
    if (typeof val === 'string') { try { val = JSON.parse(val) } catch { /* keep */ } }
    if (val?.error) throw new Error(String(val.error))
    const paper = val?.paper
    if (!paper) throw new Error('Elsevier 页面未返回稿件字段（链接可能已失效或页面结构已变化，可改用自定义 script）')
    return applyExtractedFields(row.id, {
      title: paper.title, venue: paper.publication, number: paper.number,
      detail: paper.status, status: subClassify(paper.status), date: subIsoDate(paper.submittedOn)
    })
  }

  async function subRunCustomScript(row) {
    const script = String(row.extract_script || '').trim()
    if (!script) throw new Error('这条记录没有自定义脚本')
    const r = await runScriptOnUrl(row.status_url, script, { userDataDir: chromeProfileDir(), timeoutMs: 22000 })
    const ex = normalizeExtracted(r.value)
    if (!Object.keys(ex).length) throw new Error('自定义脚本返回为空，没有可写入的字段')
    const editor = r.value && typeof r.value === 'object' ? String(r.value.editor || '').trim() : ''
    return applyExtractedFields(row.id, ex, { editorNote: editor ? 'Editor in charge: ' + editor : '' })
  }

  async function fetchLinkRow(row) {
    if (String(row.extract_script || '').trim()) return subRunCustomScript(row)
    if (row.source === 'Editorial Express') return subFetchEditorial(row)
    if (row.source === 'Elsevier') return subFetchElsevier(row)
    return null
  }

  const submissions = {
    list(projectId) {
      subEnsure()
      const rows = projectId ? database.db.prepare('SELECT * FROM submissions WHERE project_id = ? ORDER BY updated_at DESC').all(Number(projectId)) : database.db.prepare('SELECT * FROM submissions ORDER BY updated_at DESC').all()
      return { submissions: rows.map(subRow), total: rows.length, accounts: database.db.prepare('SELECT * FROM submission_accounts').all() }
    },
    get(id) {
      subEnsure()
      const row = subGetRow(id)
      if (!row) throw new Error('投稿记录不存在（先用 submission_list 查看 id）')
      return subRow(row)
    },
    save(patch = {}) {
      subEnsure()
      const id = String(patch.id || '')
      const existing = subGetRow(id)
      if (!existing) throw new Error('投稿记录不存在（先用 submission_list 查看 id）')
      const pick = (key, current, fallback) => patch[key] !== undefined ? patch[key] : (current ?? fallback)
      const absInput = patch.abs !== undefined ? String(patch.abs).trim().slice(0, 4) : existing.abs
      const abs = absInput || SUB_ABS[String(patch.venue !== undefined ? patch.venue : existing.venue || '').toLowerCase()] || ''
      const dateRaw = patch.date !== undefined ? patch.date : existing.date
      const date = patch.date !== undefined ? (subIsoDate(dateRaw) || String(dateRaw || '').slice(0, 10)) : existing.date
      const next = {
        title: String(pick('title', existing.title, '')).trim().slice(0, 500),
        venue: String(pick('venue', existing.venue, '')).trim().slice(0, 200),
        number: String(pick('number', existing.number, '')).trim().slice(0, 80),
        status: SUB_STATUS.includes(patch.status) ? patch.status : existing.status,
        detail: String(pick('detail', existing.detail, '')).trim().slice(0, 200),
        date,
        abs,
        note: String(pick('note', existing.note, '')).slice(0, 4000),
        extract_script: patch.extractScript !== undefined ? String(patch.extractScript || '').slice(0, 20000) : (existing.extract_script || ''),
        title_manual: patch.title !== undefined && String(patch.title).trim() ? 1 : (existing.title_manual || 0),
        project_id: patch.projectId !== undefined ? (patch.projectId ? Number(patch.projectId) : null) : existing.project_id
      }
      if (next.project_id !== null) database.getProject(next.project_id)
      database.db.prepare(`UPDATE submissions SET title = ?, venue = ?, number = ?, status = ?, detail = ?, date = ?, abs = ?, note = ?, extract_script = ?, title_manual = ?, project_id = ?, updated_at = ? WHERE id = ?`)
        .run(next.title, next.venue, next.number, next.status, next.detail, next.date, next.abs, next.note, next.extract_script, next.title_manual, next.project_id, Date.now(), id)
      return subRow(subGetRow(id))
    },
    async addLink(rawUrl, projectId = null, extra = {}) {
      subEnsure()
      const parsed = subParseLink(rawUrl)
      if (projectId) database.getProject(projectId)
      const existing = subGetRow(parsed.id)
      const now = Date.now()
      const venue = extra.venue !== undefined && extra.venue !== '' ? String(extra.venue).trim() : (parsed.venue || existing?.venue || '')
      const number = extra.number !== undefined && extra.number !== '' ? String(extra.number).trim() : (parsed.number || existing?.number || '')
      const title = extra.title !== undefined && String(extra.title).trim()
        ? String(extra.title).trim().slice(0, 500)
        : (existing?.title || `${venue || parsed.source} 投稿 ${number || ''}`.trim())
      const date = extra.date ? (subIsoDate(extra.date) || String(extra.date).slice(0, 10)) : (existing?.date || '')
      const script = extra.script !== undefined ? String(extra.script || '').slice(0, 20000) : (existing?.extract_script || '')
      const titleManual = extra.title !== undefined && String(extra.title).trim() ? 1 : (existing?.title_manual || 0)
      const status = extra.status && SUB_STATUS.includes(extra.status) ? extra.status : (existing?.status || 'pending')
      const detail = extra.detail !== undefined ? String(extra.detail).slice(0, 200) : (existing?.detail || '')
      database.db.prepare(`INSERT INTO submissions (id, title, venue, source, status, number, detail, roles_json, date, note, abs, status_url, project_id, raw_json, extract_script, title_manual, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, venue = excluded.venue, source = excluded.source, number = excluded.number,
          detail = CASE WHEN ? THEN excluded.detail ELSE submissions.detail END,
          status = CASE WHEN ? THEN excluded.status ELSE submissions.status END,
          date = CASE WHEN excluded.date <> '' THEN excluded.date ELSE submissions.date END,
          extract_script = excluded.extract_script, title_manual = excluded.title_manual,
          project_id = COALESCE(excluded.project_id, submissions.project_id), updated_at = excluded.updated_at`)
        .run(parsed.id, title, venue, parsed.source, status, number, detail, existing?.roles_json || '[]', date, existing?.note || '',
          extra.abs !== undefined ? String(extra.abs).slice(0, 4) : (existing?.abs || SUB_ABS[venue.toLowerCase()] || ''),
          parsed.url, projectId || existing?.project_id || null, script, titleManual, existing?.created_at || now, now,
          extra.detail !== undefined || !existing ? 1 : 0, extra.status ? 1 : 0)
      let warning = ''
      const row = subGetRow(parsed.id)
      if (script.trim() || row.source === 'Editorial Express' || row.source === 'Elsevier') {
        try { await fetchLinkRow(row) } catch (e) { warning = String(e?.message || e).slice(0, 400) }
      } else {
        warning = '该站点没有内置解析器，已先按给定信息建档。可调用 submission_inspect_page 读取页面结构并试跑 script，再用 submission_save 的 extractScript 保存自定义抓取规则。'
      }
      const out = subRow(subGetRow(parsed.id))
      if (warning) out.warning = warning
      return out
    },
    async refresh(id, script) {
      subEnsure()
      if (script !== undefined && script !== null && String(script).trim()) {
        if (!id) throw new Error('指定 script 刷新时必须同时传入 id')
        if (!subGetRow(id)) throw new Error('投稿记录不存在')
        database.db.prepare('UPDATE submissions SET extract_script = ?, updated_at = ? WHERE id = ?').run(String(script).slice(0, 20000), Date.now(), String(id))
      }
      const rows = id
        ? [subGetRow(id)].filter(Boolean)
        : database.db.prepare("SELECT * FROM submissions WHERE status_url <> '' ORDER BY updated_at DESC LIMIT 40").all()
      if (id && !rows.length) throw new Error('投稿记录不存在')
      let updated = 0, succeeded = 0, skipped = 0
      const errors = []
      for (const row of rows) {
        if (!row.extract_script && !['Editorial Express', 'Elsevier'].includes(row.source)) { skipped += 1; continue }
        const before = [row.title, row.venue, row.number, row.status, row.detail, row.date].join('|')
        try {
          await fetchLinkRow(row)
          succeeded += 1
          const after = subGetRow(row.id)
          if ([after.title, after.venue, after.number, after.status, after.detail, after.date].join('|') !== before) updated += 1
        } catch (e) {
          errors.push(`${row.id}: ${String(e?.message || e).slice(0, 220)}`)
        }
      }
      return { checked: rows.length, updated, succeeded, skipped, errors }
    },
    inspect(url, options = {}) {
      const raw = String(url || '').trim()
      if (!/^https?:\/\//i.test(raw)) throw new Error('url 必须是 http(s) 链接')
      return inspectLinkPage(raw, {
        script: options.script,
        maxChars: options.maxChars,
        timeoutMs: options.timeoutMs,
        userDataDir: chromeProfileDir()
      })
    },
    remove(id) {
      subEnsure()
      const result = database.db.prepare('DELETE FROM submissions WHERE id = ?').run(String(id || ''))
      return { removed: result.changes }
    }
  }

  function close() {
    try { pdfEngine.stop() } catch { /* process is closing */ }
    try { paperWatch.dispose() } catch { /* process is closing */ }
    try { bongmaster.close() } catch { /* process is closing */ }
    try { database.db.close() } catch { /* process is closing */ }
  }

  return {
    config,
    database,
    assets,
    literature,
    bongmaster,
    bongmasterEnabled,
    chats,
    notes,
    submissions,
    undo,
    pdfEngine,
    paperWatch,
    ocrModelDirectory: () => ocrModelDirectory(config),
    close
  }
}

module.exports = { cliOption, createServices, ocrModelDirectory, platformAppData, resolveConfig }
