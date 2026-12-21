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
  const kimiKernelEnabled = require('../package.json').kimiKernel === true
  const chats = new ChatService(database, { dataDir: config.userData, excludeKimiUsage: !kimiKernelEnabled, skipKimiScan: !kimiKernelEnabled })
  const pdfEngine = new PdfEngineService({ binary: config.pdfEngineBinary })
  const paperWatch = new PaperWatchService({ databasePath: config.dbPath })

  function noteBackend(projectId) {
    const project = database.getProject(projectId)
    if (!project.bongmaster_id) return { type: 'local', project, service: localNotes }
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
      if (backend.type === 'local') return { linked: false, local: true, available: true, error: '', path: '' }
      return { linked: true, local: false, ...backend.service.status() }
    },
    list(projectId) {
      const backend = noteBackend(projectId)
      const status = notes.status(projectId)
      const rows = backend.type === 'bongmaster'
        ? (status.available ? bongmaster.listNotes(backend.projectId) : [])
        : localNotes.listNotes(projectId)
      return { ...status, notes: rows, categories: backend.type === 'bongmaster'
        ? (status.available ? bongmaster.listCategories() : [])
        : localNotes.listCategories(projectId) }
    },
    get(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type === 'local') return localNotes.getNote(projectId, noteId)
      if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
      return bongmaster.getNote(noteId)
    },
    create(projectId, input) {
      const backend = noteBackend(projectId)
      return backend.type === 'bongmaster'
        ? bongmaster.createNote(backend.projectId, input)
        : localNotes.createNote(projectId, input)
    },
    update(projectId, noteId, input, expectedHash) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.updateNote(noteId, input, expectedHash)
      }
      return localNotes.updateNote(projectId, noteId, input, expectedHash)
    },
    delete(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.deleteNote(noteId)
      }
      return localNotes.deleteNote(projectId, noteId)
    },
    restore(projectId, noteId) {
      const backend = noteBackend(projectId)
      if (backend.type === 'bongmaster') {
        if (!bongmasterNote(projectId, noteId)) throw new Error('便签不存在或不属于该项目')
        return bongmaster.restoreNote(noteId)
      }
      return localNotes.restoreNote(projectId, noteId)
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
    chats,
    notes,
    undo,
    pdfEngine,
    paperWatch,
    ocrModelDirectory: () => ocrModelDirectory(config),
    close
  }
}

module.exports = { cliOption, createServices, ocrModelDirectory, platformAppData, resolveConfig }
