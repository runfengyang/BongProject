const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const Database = require('better-sqlite3')
const { DatabaseService } = require('./database-service')
const { CHAT_PARSER_VERSION } = require('./chat-service')

const ARCHIVE_FORMAT = 'bongproject-backup'
const ARCHIVE_VERSION = 2

// 资产索引（assets/folders）和 Paper Watch 论文库不随备份迁移：
// 前者按本机绝对路径建立、体量巨大，进入文件夹时会自动重建；后者由 Paper Watch 自己的同步维护。
const EXPORT_TABLES = [
  'projects', 'sources',
  'literature_collections', 'literature_items', 'literature_item_collections', 'literature_attachments', 'pdf_marks',
  'hub_literature_collections', 'hub_literature_items', 'hub_literature_item_collections', 'hub_literature_attachments',
  'local_notes', 'local_note_categories', 'hub_notes', 'hub_note_categories', 'hub_apple_note_links',
  'project_tasks', 'project_task_subtasks', 'project_task_attachments', 'project_events',
  'submissions', 'submission_accounts',
  'project_workspaces',
  'chat_sessions', 'chat_messages',
  'token_usage', 'token_usage_import',
  'token_monitor_days', 'token_monitor_daily', 'token_monitor_sessions', 'token_monitor_spend',
  'settings'
]

const SETTINGS_FILES = [
  'browser-settings.json',
  'chat-kernel.json',
  'codex-providers.json',
  'chrome-import.json',
  'nav-float.json',
  'quota-settings.json',
  'quota-credentials.json',
  'quota-deepseek-balance.json',
  'quota-thirdparty-balance.json',
  'quota-mimo-spend.json',
  'pdf-ocr.json',
  'learning/config.json',
  'opencode-kernel/permission-modes.json',
  'opencode-kernel/config/opencode/opencode.json'
]

const SETTINGS_DIRS = [
  'opencode-kernel/config/opencode/skill',
  'opencode-kernel/config/opencode/skills'
]

const PRIVATE_SETTINGS = new Set(['quota-credentials.json'])

const SETTINGS_DDL = 'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { maxBuffer: 8 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || error.message || error).trim().slice(0, 500) || `${command} 执行失败`
        reject(new Error(message))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

const tick = () => new Promise(resolve => setImmediate(resolve))

function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function copyFileFast(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE)
}

function tableExists(db, table, schema = 'main') {
  return Boolean(db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table))
}

function columnsOf(db, schema, table) {
  return db.prepare(`PRAGMA ${schema}.table_info(${quoteIdent(table)})`).all().map(row => row.name)
}

function listFilesRecursive(root) {
  const out = []
  const walk = dir => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  walk(root)
  return out
}

// 去掉对话消息里的图片引用（images 数组与 kind=image 的附件），其余字段保持不变。
function stripImageMetadata(raw) {
  let meta
  try { meta = JSON.parse(raw || '{}') } catch { return null }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null
  let changed = false
  if (Array.isArray(meta.images) && meta.images.length) {
    delete meta.images
    changed = true
  }
  if (Array.isArray(meta.attachments)) {
    const next = meta.attachments.filter(item => item?.kind !== 'image')
    if (next.length !== meta.attachments.length) {
      meta.attachments = next
      changed = true
    }
  }
  return changed ? JSON.stringify(meta) : null
}

function stripImagesInDatabase(db) {
  const rows = db.prepare(`SELECT id, metadata_json FROM chat_messages
    WHERE metadata_json LIKE '%"images":%' OR metadata_json LIKE '%"kind":"image"%'`).all()
  if (!rows.length) return 0
  const update = db.prepare('UPDATE chat_messages SET metadata_json = ? WHERE id = ?')
  let stripped = 0
  db.transaction(() => {
    for (const row of rows) {
      const next = stripImageMetadata(row.metadata_json)
      if (next === null) continue
      update.run(next, row.id)
      stripped += 1
    }
  })()
  return stripped
}

// 导入的会话加上 imported 标记：OpenCode 内核同步时不会被 prune 删掉，
// 项目归属也不会被目录匹配覆盖；OpenCode 内核里不存在的会话由界面按只读历史展示。
function markImportedSessions(db) {
  db.prepare("UPDATE chat_sessions SET link_mode = 'imported' WHERE link_mode NOT IN ('manual', 'imported')").run()
  db.prepare('UPDATE chat_sessions SET parser_version = ? WHERE parser_version != ?').run(CHAT_PARSER_VERSION, CHAT_PARSER_VERSION)
  const rows = db.prepare("SELECT id, file_path FROM chat_sessions WHERE file_path != ''").all()
  if (!rows.length) return
  const clear = db.prepare("UPDATE chat_sessions SET file_path = '', file_size = 0, file_mtime = 0 WHERE id = ?")
  for (const row of rows) {
    if (!fs.existsSync(row.file_path)) clear.run(row.id)
  }
}

// 覆盖导入时，把备份里旧数据目录下的文献路径改写为当前 userData/literature 下的文件
function relocateLibraryPaths(db, libraryDir) {
  if (!libraryDir) return
  const targetPath = raw => {
    const value = String(raw || '')
    if (!value) return raw
    const base = path.basename(value)
    if (!base) return raw
    const candidate = path.join(libraryDir, base)
    return fs.existsSync(candidate) ? candidate : raw
  }
  const update = (table, column) => {
    if (!tableExists(db, table)) return
    const rows = db.prepare(`SELECT id, ${column} AS path FROM ${table} WHERE ${column} != ''`).all()
    const statement = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`)
    for (const row of rows) {
      const next = targetPath(row.path)
      if (next !== row.path) statement.run(next, row.id)
    }
  }
  update('literature_items', 'attachment_path')
  update('literature_attachments', 'path')
  update('hub_literature_items', 'attachment_path')
  update('hub_literature_attachments', 'path')
  update('pdf_marks', 'path')
}

// 合并设置 JSON：以现有配置为准，只补齐缺失（或为空）的键，数组与标量不覆盖。
function mergeJsonMissing(target, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false
  let changed = false
  for (const [key, value] of Object.entries(source)) {
    const current = target[key]
    const missing = current === undefined || current === null || current === ''
    if (missing && value !== undefined && value !== null && value !== '') {
      target[key] = value
      changed = true
    } else if (current && value && typeof current === 'object' && typeof value === 'object' && !Array.isArray(current) && !Array.isArray(value)) {
      if (mergeJsonMissing(current, value)) changed = true
    }
  }
  return changed
}

class BackupService {
  constructor(options = {}) {
    this.userData = options.userData || ''
    this.dbPath = options.dbPath || (this.userData ? path.join(this.userData, 'database.db') : '')
    this.database = options.database || null
    this.appVersion = options.appVersion || ''
    this.literatureDir = this.userData ? path.join(this.userData, 'literature') : ''
    this.taskAttachmentsDir = this.userData ? path.join(this.userData, 'local-task-attachments') : ''
  }

  /* ------------------------------------------------------------------ */
  /* export                                                              */
  /* ------------------------------------------------------------------ */

  async exportArchive(outputPath, options = {}) {
    const report = typeof options.onProgress === 'function' ? options.onProgress : () => {}
    let target = path.resolve(String(outputPath || ''))
    if (!target) throw new Error('请选择保存位置')
    if (!/\.zip$/i.test(target)) target = `${target}.zip`
    const db = this.database?.db
    if (!db) throw new Error('数据库尚未就绪')
    fs.mkdirSync(path.dirname(target), { recursive: true })

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bongproject-export-'))
    try {
      report({ stage: 'database', message: '正在整理数据库…' })
      await tick()
      const exportDbPath = path.join(tempDir, 'database.db')
      const schema = new DatabaseService(exportDbPath)
      try {
        schema.db.exec(SETTINGS_DDL)
        // 任务表等由各服务自己建表，DatabaseService 的 schema 里没有：从当前库补齐建表语句
        for (const table of EXPORT_TABLES) {
          if (!tableExists(db, table) || tableExists(schema.db, table)) continue
          const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql
          if (ddl) schema.db.exec(ddl)
          for (const index of db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table)) {
            try { schema.db.exec(index.sql) } catch { /* 索引尽力创建 */ }
          }
        }
        try { schema.db.pragma('wal_checkpoint(TRUNCATE)') } catch { /* ignore */ }
        schema.db.pragma('journal_mode = DELETE')
      } finally {
        schema.db.close()
      }

      const counts = {}
      db.prepare('ATTACH DATABASE ? AS dst').run(exportDbPath)
      try {
        for (const table of EXPORT_TABLES) {
          await tick()
          if (!tableExists(db, table, 'main') || !tableExists(db, table, 'dst')) continue
          const dstColumns = new Set(columnsOf(db, 'dst', table))
          const columns = columnsOf(db, 'main', table).filter(column => dstColumns.has(column))
          if (!columns.length) continue
          const list = columns.map(quoteIdent).join(', ')
          db.exec(`INSERT INTO dst.${quoteIdent(table)} (${list}) SELECT ${list} FROM main.${quoteIdent(table)}`)
          counts[table] = db.prepare(`SELECT count(*) AS count FROM dst.${quoteIdent(table)}`).get().count
        }
      } finally {
        try { db.exec('DETACH DATABASE dst') } catch { /* ignore */ }
      }

      report({ stage: 'database', message: '正在移除对话中的图片引用…' })
      await tick()
      const clean = new Database(exportDbPath)
      try {
        clean.pragma('journal_mode = DELETE')
        stripImagesInDatabase(clean)
      } finally {
        clean.close()
      }

      report({ stage: 'files', message: '正在收集文献附件与设置…' })
      await tick()
      const filesDir = path.join(tempDir, 'files')
      const literatureFiles = this.collectLiteratureFiles(filesDir)
      if (this.taskAttachmentsDir && fs.existsSync(this.taskAttachmentsDir)) {
        fs.cpSync(this.taskAttachmentsDir, path.join(filesDir, 'local-task-attachments'), { recursive: true, dereference: false })
      }
      const settingsFiles = this.collectSettings(tempDir)

      const manifest = {
        format: ARCHIVE_FORMAT,
        version: ARCHIVE_VERSION,
        appVersion: this.appVersion,
        exportedAt: new Date().toISOString(),
        counts: {
          projects: counts.projects || 0,
          sources: counts.sources || 0,
          literature: counts.literature_items || 0,
          literatureAttachments: counts.literature_attachments || 0,
          notes: (counts.local_notes || 0) + (counts.hub_notes || 0),
          tasks: counts.project_tasks || 0,
          chatSessions: counts.chat_sessions || 0,
          chatMessages: counts.chat_messages || 0,
          tokenMonitorSessions: counts.token_monitor_sessions || 0,
          literatureFiles,
          settingsFiles
        },
        tableCounts: counts,
        excluded: ['assets', 'folders', 'paper-watch-library', 'media-files', 'runtimes'],
        notes: '对话中的图片引用已移除；资产索引不随备份迁移，进入项目文件夹时会自动重建。'
      }
      fs.writeFileSync(path.join(tempDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

      report({ stage: 'compress', message: '正在压缩备份包…' })
      await tick()
      const partial = `${target}.partial-${process.pid}.zip`
      fs.rmSync(partial, { force: true })
      try {
        await this.createZip(tempDir, partial)
        fs.rmSync(target, { force: true })
        fs.renameSync(partial, target)
      } catch (error) {
        fs.rmSync(partial, { force: true })
        throw error
      }
      report({ stage: 'done', message: '导出完成' })
      return {
        success: true,
        path: target,
        size: fs.statSync(target).size,
        projectCount: manifest.counts.projects,
        counts: manifest.counts
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }

  collectLiteratureFiles(filesDir) {
    if (!this.literatureDir || !fs.existsSync(this.literatureDir)) return 0
    const destDir = path.join(filesDir, 'literature')
    const db = this.database.db
    const paths = new Set()
    const libraryRoot = path.resolve(this.literatureDir)
    const add = value => {
      const raw = String(value || '').trim()
      if (!raw) return
      const resolved = path.resolve(raw)
      if (path.dirname(resolved) !== libraryRoot) return
      if (!fs.existsSync(resolved)) return
      paths.add(resolved)
    }
    try {
      for (const row of db.prepare("SELECT attachment_path AS path FROM literature_items WHERE attachment_path != ''").all()) add(row.path)
    } catch { /* 表可能不存在 */ }
    try {
      for (const row of db.prepare('SELECT path FROM literature_attachments WHERE deleted_at IS NULL').all()) add(row.path)
    } catch { /* 表可能不存在 */ }
    try {
      for (const row of db.prepare("SELECT attachment_path AS path FROM hub_literature_items WHERE attachment_path != ''").all()) add(row.path)
      for (const row of db.prepare('SELECT path FROM hub_literature_attachments WHERE deleted_at IS NULL').all()) add(row.path)
    } catch { /* 表可能不存在 */ }
    let copied = 0
    for (const file of paths) {
      fs.mkdirSync(destDir, { recursive: true })
      const target = path.join(destDir, path.basename(file))
      if (!fs.existsSync(target)) fs.copyFileSync(file, target)
      copied += 1
    }
    return copied
  }

  collectSettings(stagingDir) {
    if (!this.userData) return 0
    const settingsDir = path.join(stagingDir, 'settings')
    let copied = 0
    const copyOne = (relative, source) => {
      const target = path.join(settingsDir, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
      copied += 1
    }
    for (const relative of SETTINGS_FILES) {
      const source = path.join(this.userData, relative)
      try {
        if (fs.statSync(source).isFile()) copyOne(relative, source)
      } catch { /* 文件不存在时跳过 */ }
    }
    for (const relative of SETTINGS_DIRS) {
      const root = path.join(this.userData, relative)
      try {
        if (!fs.statSync(root).isDirectory()) continue
      } catch { continue }
      for (const file of listFilesRecursive(root)) {
        copyOne(path.join(relative, path.relative(root, file)), file)
      }
    }
    return copied
  }

  async createZip(sourceDir, destPath) {
    if (fs.existsSync('/usr/bin/ditto')) {
      await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', sourceDir, destPath])
      if (fs.existsSync(destPath)) return
    }
    await run('zip', ['-r', '-q', '-6', destPath, '.'], { cwd: sourceDir })
  }

  /* ------------------------------------------------------------------ */
  /* import                                                              */
  /* ------------------------------------------------------------------ */

  async importArchive(inputPath, options = {}) {
    const mode = options.mode === 'merge' ? 'merge' : 'replace'
    const report = typeof options.onProgress === 'function' ? options.onProgress : () => {}
    const source = path.resolve(String(inputPath || ''))
    if (!source || !fs.existsSync(source)) throw new Error('找不到备份文件')
    if (mode === 'merge') return this.mergeImport(source, report)
    return this.replaceImport(source, report)
  }

  isZipFile(file) {
    if (/\.zip$/i.test(file)) return true
    try {
      const fd = fs.openSync(file, 'r')
      const head = Buffer.alloc(4)
      fs.readSync(fd, head, 0, 4, 0)
      fs.closeSync(fd)
      return head[0] === 0x50 && head[1] === 0x4b
    } catch {
      return false
    }
  }

  async extractZip(archivePath, destDir) {
    try {
      await this.extractZipRaw(archivePath, destDir)
    } catch (error) {
      if (/不安全的路径/.test(String(error?.message || ''))) throw error
      throw new Error('不是有效的 BongProject 备份包：无法解压备份文件')
    }
  }

  async extractZipRaw(archivePath, destDir) {
    if (fs.existsSync('/usr/bin/unzip')) {
      const listing = await run('/usr/bin/unzip', ['-Z1', archivePath])
      for (const line of listing.stdout.split(/\r?\n/)) {
        const entry = line.trim()
        if (!entry) continue
        if (entry.startsWith('/') || entry.split(/[\\/]/).includes('..')) {
          throw new Error('备份包包含不安全的路径，已取消导入')
        }
      }
      await run('/usr/bin/unzip', ['-q', '-o', archivePath, '-d', destDir])
      return
    }
    await run('/usr/bin/ditto', ['-x', '-k', archivePath, destDir])
  }

  async openArchive(source, report) {
    if (this.isZipFile(source)) {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bongproject-import-'))
      try {
        report({ stage: 'extract', message: '正在解压备份包…' })
        await this.extractZip(source, tempDir)
        const dbFile = path.join(tempDir, 'database.db')
        if (!fs.existsSync(dbFile)) throw new Error('备份包中没有找到 database.db')
        const manifest = readJsonFile(path.join(tempDir, 'manifest.json'))
        return { root: tempDir, dbFile, manifest, legacy: false, cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }) }
      } catch (error) {
        fs.rmSync(tempDir, { recursive: true, force: true })
        throw error
      }
    }
    // 旧版单文件 .db 备份：复制到临时目录再处理，避免直接改动用户选中的文件
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bongproject-import-'))
    const dbFile = path.join(tempDir, 'database.db')
    copyFileFast(source, dbFile)
    return { root: '', dbFile, manifest: null, legacy: true, cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }) }
  }

  validateDatabase(dbFile) {
    let check
    try {
      check = new Database(dbFile, { readonly: true, fileMustExist: true })
      const tables = new Set(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name))
      if (!tables.has('projects')) throw new Error('不是有效的 BongProject 备份：缺少 projects 表')
      return { projectCount: check.prepare('SELECT count(*) AS count FROM projects').get().count }
    } catch (error) {
      if (/不是有效的 BongProject 备份/.test(String(error?.message || ''))) throw error
      throw new Error('不是有效的 BongProject 备份文件')
    } finally {
      try { check?.close() } catch { /* ignore */ }
    }
  }

  async replaceImport(source, report) {
    const archive = await this.openArchive(source, report)
    try {
      report({ stage: 'validate', message: '正在校验备份文件…' })
      await tick()
      const info = this.validateDatabase(archive.dbFile)
      const incoming = new Database(archive.dbFile)
      try {
        incoming.pragma('journal_mode = DELETE')
        stripImagesInDatabase(incoming)
        markImportedSessions(incoming)
        incoming.pragma('wal_checkpoint(TRUNCATE)')
      } finally {
        incoming.close()
      }

      const stamp = Date.now()
      const backupDb = `${this.dbPath}.backup-${stamp}`
      const backups = { db: backupDb, literature: '', taskAttachments: '', settings: '' }
      let closed = false
      try {
        report({ stage: 'database', message: '正在备份当前数据并写入导入数据…' })
        await tick()
        try { this.database.db.pragma('wal_checkpoint(TRUNCATE)') } catch { /* ignore */ }
        fs.copyFileSync(this.dbPath, backupDb, fs.constants.COPYFILE_FICLONE)
        this.database.db.close()
        closed = true
        this.database.db = null
        for (const suffix of ['-wal', '-shm']) fs.rmSync(`${this.dbPath}${suffix}`, { force: true })
        copyFileFast(archive.dbFile, this.dbPath)

        report({ stage: 'files', message: '正在恢复文献附件与设置…' })
        await tick()
        const incomingLiterature = archive.root ? path.join(archive.root, 'files', 'literature') : ''
        if (incomingLiterature && fs.existsSync(incomingLiterature)) {
          if (fs.existsSync(this.literatureDir)) {
            backups.literature = `${this.literatureDir}.backup-${stamp}`
            fs.renameSync(this.literatureDir, backups.literature)
          }
          fs.cpSync(incomingLiterature, this.literatureDir, { recursive: true })
        }
        if (fs.existsSync(this.literatureDir)) {
          const restored = new Database(this.dbPath)
          try { relocateLibraryPaths(restored, this.literatureDir) } finally { restored.close() }
        }
        const incomingTasks = archive.root ? path.join(archive.root, 'files', 'local-task-attachments') : ''
        if (incomingTasks && fs.existsSync(incomingTasks)) {
          if (fs.existsSync(this.taskAttachmentsDir)) {
            backups.taskAttachments = `${this.taskAttachmentsDir}.backup-${stamp}`
            fs.renameSync(this.taskAttachmentsDir, backups.taskAttachments)
          }
          fs.cpSync(incomingTasks, this.taskAttachmentsDir, { recursive: true })
        }
        const incomingSettings = archive.root ? path.join(archive.root, 'settings') : ''
        if (incomingSettings && fs.existsSync(incomingSettings)) {
          const settingsBackup = path.join(this.userData, `settings-backup-${stamp}`)
          let backedUp = false
          for (const file of listFilesRecursive(incomingSettings)) {
            const relative = path.relative(incomingSettings, file)
            const target = path.join(this.userData, relative)
            if (fs.existsSync(target)) {
              copyFileFast(target, path.join(settingsBackup, relative))
              backedUp = true
            }
            copyFileFast(file, target)
            if (PRIVATE_SETTINGS.has(relative)) {
              try { fs.chmodSync(target, 0o600) } catch { /* 权限尽力而为 */ }
            }
          }
          if (backedUp) backups.settings = settingsBackup
        }
        report({ stage: 'done', message: '导入完成' })
        return {
          success: true,
          mode: 'replace',
          projectCount: info.projectCount,
          backup: backupDb,
          backups,
          files: Boolean(archive.root)
        }
      } catch (error) {
        if (closed) {
          try {
            if (fs.existsSync(backupDb)) {
              for (const suffix of ['-wal', '-shm']) fs.rmSync(`${this.dbPath}${suffix}`, { force: true })
              fs.copyFileSync(backupDb, this.dbPath)
            }
            if (backups.literature && fs.existsSync(backups.literature) && !fs.existsSync(this.literatureDir)) fs.renameSync(backups.literature, this.literatureDir)
            if (backups.taskAttachments && fs.existsSync(backups.taskAttachments) && !fs.existsSync(this.taskAttachmentsDir)) fs.renameSync(backups.taskAttachments, this.taskAttachmentsDir)
            if (backups.settings && fs.existsSync(backups.settings)) {
              for (const file of listFilesRecursive(backups.settings)) copyFileFast(file, path.join(this.userData, path.relative(backups.settings, file)))
            }
          } catch { /* 恢复旧数据尽力而为 */ }
          error.afterClose = true
        }
        throw error
      }
    } finally {
      archive.cleanup()
    }
  }

  async mergeImport(source, report) {
    const archive = await this.openArchive(source, report)
    const copyOps = []
    const queuedTargets = new Set()
    const queueCopy = (from, to) => {
      if (!from || !to || queuedTargets.has(to)) return
      queuedTargets.add(to)
      copyOps.push({ from, to })
    }
    const backupLitFiles = archive.root ? path.join(archive.root, 'files', 'literature') : ''
    const backupTaskDir = archive.root ? path.join(archive.root, 'files', 'local-task-attachments') : ''
    let db = null
    let attached = false
    let stats = null
    try {
      report({ stage: 'validate', message: '正在校验备份文件…' })
      this.validateDatabase(archive.dbFile)
      db = this.database?.db
      if (!db) throw new Error('数据库尚未就绪')
      if (this.literatureDir) fs.mkdirSync(this.literatureDir, { recursive: true })

      // 备份里的文献路径来自另一台机器（或旧目录），统一解析为当前 userData/literature 下的文件
      const resolveLibraryFile = (rawPath, { keepOriginalIfMissing = true } = {}) => {
        const raw = String(rawPath || '').trim()
        if (!raw) return ''
        const base = path.basename(raw)
        const from = backupLitFiles ? path.join(backupLitFiles, base) : ''
        if (base && from && fs.existsSync(from)) {
          const to = path.join(this.literatureDir, base)
          if (!fs.existsSync(to)) queueCopy(from, to)
          return to
        }
        if (keepOriginalIfMissing && fs.existsSync(raw)) return raw
        return ''
      }

      db.prepare('ATTACH DATABASE ? AS src').run(archive.dbFile)
      attached = true
      // 目标库可能还没建某些服务自管的表（任务/设置等），按备份里的建表语句补齐
      for (const table of ['settings', 'project_tasks', 'project_task_subtasks', 'project_task_attachments', 'project_events', 'local_note_categories', 'pdf_marks']) {
        if (tableExists(db, table, 'main') || !tableExists(db, table, 'src')) continue
        const ddl = db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql
        if (!ddl) continue
        try {
          db.exec(ddl)
          for (const index of db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table)) {
            try { db.exec(index.sql) } catch { /* 索引尽力创建 */ }
          }
        } catch { /* 建表失败时后续步骤会跳过该表 */ }
      }
      db.exec('CREATE TEMP TABLE IF NOT EXISTS imported_sessions (id TEXT PRIMARY KEY)')
      db.exec('DELETE FROM temp.imported_sessions')

      stats = {
        mode: 'merge',
        projectsAdded: 0, projectsUpdated: 0, projectsMatched: 0,
        sourcesAdded: 0,
        literatureAdded: 0, literatureMatched: 0, literatureAttachmentsAdded: 0,
        notesAdded: 0, tasksAdded: 0,
        chatSessionsAdded: 0, chatMessagesAdded: 0,
        workspacesAdded: 0, tokenRowsAdded: 0, settingsAdded: 0,
        filesCopied: 0
      }

      db.transaction(() => {
        /* ---------- projects ---------- */
        const existingProjects = new Map(db.prepare('SELECT id, name, updated_at FROM projects').all()
          .map(row => [String(row.name || '').trim().toLowerCase(), row]))
        const projectMap = new Map()
        const insertProject = db.prepare(`INSERT INTO projects
          (name, description, status, priority, start_date, due_date, overview, progress, explore_state, explore_reason, explore_started_at, explore_closed_at, focus, created_at, updated_at)
          VALUES (@name, @description, @status, @priority, @start_date, @due_date, @overview, @progress, @explore_state, @explore_reason, @explore_started_at, @explore_closed_at, 0, @created_at, @updated_at)`)
        const updateProject = db.prepare(`UPDATE projects SET description = @description, status = @status, priority = @priority,
          start_date = @start_date, due_date = @due_date, overview = @overview, progress = @progress,
          explore_state = @explore_state, explore_reason = @explore_reason, explore_started_at = @explore_started_at,
          explore_closed_at = @explore_closed_at, updated_at = @updated_at WHERE id = @id`)
        for (const row of db.prepare('SELECT * FROM src.projects ORDER BY id').all()) {
          const name = String(row.name || '').trim()
          if (!name) continue
          const key = name.toLowerCase()
          const existing = existingProjects.get(key)
          const now = Date.now()
          const data = {
            name,
            description: String(row.description || ''),
            status: ['探索中', '未开始', '进行中', '已暂停', '已完成'].includes(row.status) ? row.status : '未开始',
            priority: ['高', '中', '低'].includes(row.priority) ? row.priority : '中',
            start_date: row.start_date || null,
            due_date: row.due_date || null,
            overview: String(row.overview || ''),
            progress: String(row.progress || ''),
            explore_state: String(row.explore_state || ''),
            explore_reason: String(row.explore_reason || ''),
            explore_started_at: row.explore_started_at ?? null,
            explore_closed_at: row.explore_closed_at ?? null,
            created_at: Number(row.created_at) || now,
            updated_at: Number(row.updated_at) || now
          }
          if (existing) {
            projectMap.set(row.id, existing.id)
            if (data.updated_at > Number(existing.updated_at || 0)) {
              updateProject.run({ ...data, id: existing.id })
              existing.updated_at = data.updated_at
              stats.projectsUpdated += 1
            } else {
              stats.projectsMatched += 1
            }
          } else {
            const info = insertProject.run(data)
            const id = Number(info.lastInsertRowid)
            projectMap.set(row.id, id)
            existingProjects.set(key, { id, name, updated_at: data.updated_at })
            stats.projectsAdded += 1
          }
        }

        /* ---------- sources ---------- */
        if (tableExists(db, 'sources', 'src')) {
          const insertSource = db.prepare(`INSERT OR IGNORE INTO sources (project_id, name, path, kind, device, state, issue, checked_at, scan_at)
            VALUES (?, ?, ?, ?, ?, 'partial', '', NULL, NULL)`)
          for (const row of db.prepare('SELECT * FROM src.sources ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId || !row.path) continue
            const info = insertSource.run(projectId, String(row.name || path.basename(row.path)), String(row.path), row.kind === 'file' ? 'file' : 'directory', String(row.device || ''))
            if (info.changes) stats.sourcesAdded += 1
          }
        }

        /* ---------- literature ---------- */
        const collectionMap = new Map()
        const itemMap = new Map()
        const attachmentMap = new Map()
        const hubCollectionMap = new Map()
        const hubItemMap = new Map()
        if (tableExists(db, 'literature_collections', 'src')) {
          const findCollection = db.prepare('SELECT id FROM literature_collections WHERE project_id = ? AND name = ?')
          const insertCollection = db.prepare('INSERT INTO literature_collections (project_id, name, created_at, deleted_at) VALUES (?, ?, ?, ?)')
          for (const row of db.prepare('SELECT * FROM src.literature_collections ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId) continue
            let found = findCollection.get(projectId, row.name)
            if (!found) {
              const info = insertCollection.run(projectId, row.name, Number(row.created_at) || Date.now(), row.deleted_at ?? null)
              found = { id: Number(info.lastInsertRowid) }
            }
            collectionMap.set(row.id, found.id)
          }
        }
        if (tableExists(db, 'literature_items', 'src')) {
          const findItemByDoi = db.prepare('SELECT id FROM literature_items WHERE project_id = ? AND deleted_at IS NULL AND lower(doi) = lower(?) ORDER BY id LIMIT 1')
          const findItemByTitle = db.prepare('SELECT id FROM literature_items WHERE project_id = ? AND deleted_at IS NULL AND lower(title) = lower(?) AND COALESCE(year, -1) = COALESCE(?, -1) ORDER BY id LIMIT 1')
          const insertItem = db.prepare(`INSERT INTO literature_items
            (project_id, title, authors, year, journal, doi, url, abstract, tags, notes, attachment_path, attachment_name, created_at, updated_at, deleted_at)
            VALUES (@project_id, @title, @authors, @year, @journal, @doi, @url, @abstract, @tags, @notes, @attachment_path, @attachment_name, @created_at, @updated_at, @deleted_at)`)
          for (const row of db.prepare('SELECT * FROM src.literature_items WHERE deleted_at IS NULL ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId) continue
            const doi = String(row.doi || '').trim()
            const title = String(row.title || '')
            const year = row.year == null ? null : Number(row.year)
            const existing = (doi && findItemByDoi.get(projectId, doi)) || findItemByTitle.get(projectId, title, year)
            if (existing) {
              itemMap.set(row.id, existing.id)
              stats.literatureMatched += 1
              continue
            }
            const attachmentPath = resolveLibraryFile(row.attachment_path)
            const info = insertItem.run({
              project_id: projectId,
              title,
              authors: String(row.authors || ''),
              year: Number.isFinite(year) ? year : null,
              journal: String(row.journal || ''),
              doi,
              url: String(row.url || ''),
              abstract: String(row.abstract || ''),
              tags: String(row.tags || ''),
              notes: String(row.notes || ''),
              attachment_path: attachmentPath,
              attachment_name: attachmentPath ? String(row.attachment_name || path.basename(attachmentPath)) : '',
              created_at: Number(row.created_at) || Date.now(),
              updated_at: Number(row.updated_at) || Date.now(),
              deleted_at: row.deleted_at ?? null
            })
            itemMap.set(row.id, Number(info.lastInsertRowid))
            stats.literatureAdded += 1
          }
        }
        if (tableExists(db, 'literature_attachments', 'src')) {
          const findAttachment = db.prepare('SELECT id FROM literature_attachments WHERE item_id = ? AND path = ? AND deleted_at IS NULL')
          const insertAttachment = db.prepare(`INSERT INTO literature_attachments (project_id, item_id, path, name, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)`)
          for (const row of db.prepare('SELECT * FROM src.literature_attachments WHERE deleted_at IS NULL ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            const itemId = itemMap.get(row.item_id)
            if (!projectId || !itemId) continue
            const targetPath = resolveLibraryFile(row.path)
            if (!targetPath) continue
            const existing = findAttachment.get(itemId, targetPath)
            if (existing) {
              attachmentMap.set(row.id, existing.id)
              continue
            }
            const info = insertAttachment.run(projectId, itemId, targetPath, String(row.name || path.basename(targetPath)), Number(row.created_at) || Date.now(), Number(row.updated_at) || Date.now())
            attachmentMap.set(row.id, Number(info.lastInsertRowid))
            stats.literatureAttachmentsAdded += 1
          }
        }
        if (tableExists(db, 'literature_item_collections', 'src')) {
          const insertLink = db.prepare('INSERT OR IGNORE INTO literature_item_collections (item_id, collection_id) VALUES (?, ?)')
          for (const row of db.prepare('SELECT * FROM src.literature_item_collections').all()) {
            const itemId = itemMap.get(row.item_id)
            const collectionId = collectionMap.get(row.collection_id)
            if (itemId && collectionId) insertLink.run(itemId, collectionId)
          }
        }
        if (tableExists(db, 'pdf_marks', 'src')) {
          const findMark = db.prepare('SELECT id FROM pdf_marks WHERE project_id = ? AND path = ? AND kind = ? AND page = ? AND offset = ? AND deleted_at IS ? LIMIT 1')
          const insertMark = db.prepare(`INSERT INTO pdf_marks (project_id, path, kind, page, offset, text, note, color, rects_json, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          for (const row of db.prepare('SELECT * FROM src.pdf_marks ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId) continue
            const targetPath = resolveLibraryFile(row.path, { keepOriginalIfMissing: true }) || String(row.path || '')
            if (!targetPath) continue
            if (findMark.get(projectId, targetPath, row.kind, row.page, row.offset ?? 0, row.deleted_at ?? null)) continue
            insertMark.run(projectId, targetPath, row.kind, row.page, row.offset ?? 0, String(row.text || ''), String(row.note || ''), String(row.color || 'yellow'), String(row.rects_json || '[]'), Number(row.created_at) || Date.now(), Number(row.updated_at) || Date.now(), row.deleted_at ?? null)
          }
        }

        /* ---------- hub literature (关注文献) ---------- */
        if (tableExists(db, 'hub_literature_collections', 'src')) {
          const findCollection = db.prepare('SELECT id FROM hub_literature_collections WHERE project_id = 0 AND name = ?')
          const insertCollection = db.prepare('INSERT INTO hub_literature_collections (project_id, name, created_at, deleted_at) VALUES (0, ?, ?, ?)')
          for (const row of db.prepare('SELECT * FROM src.hub_literature_collections ORDER BY id').all()) {
            let found = findCollection.get(row.name)
            if (!found) {
              const info = insertCollection.run(row.name, Number(row.created_at) || Date.now(), row.deleted_at ?? null)
              found = { id: Number(info.lastInsertRowid) }
            }
            hubCollectionMap.set(row.id, found.id)
          }
        }
        if (tableExists(db, 'hub_literature_items', 'src')) {
          const findItemByDoi = db.prepare("SELECT id FROM hub_literature_items WHERE project_id = 0 AND deleted_at IS NULL AND doi <> '' AND lower(doi) = lower(?) ORDER BY id LIMIT 1")
          const findItemByTitle = db.prepare('SELECT id FROM hub_literature_items WHERE project_id = 0 AND deleted_at IS NULL AND lower(title) = lower(?) AND COALESCE(year, -1) = COALESCE(?, -1) ORDER BY id LIMIT 1')
          const insertItem = db.prepare(`INSERT INTO hub_literature_items
            (project_id, title, authors, year, journal, doi, url, abstract, tags, notes, attachment_path, attachment_name, created_at, updated_at, deleted_at)
            VALUES (0, @title, @authors, @year, @journal, @doi, @url, @abstract, @tags, @notes, @attachment_path, @attachment_name, @created_at, @updated_at, @deleted_at)`)
          for (const row of db.prepare('SELECT * FROM src.hub_literature_items WHERE deleted_at IS NULL ORDER BY id').all()) {
            const doi = String(row.doi || '').trim()
            const title = String(row.title || '')
            const year = row.year == null ? null : Number(row.year)
            const existing = (doi && findItemByDoi.get(doi)) || findItemByTitle.get(title, year)
            if (existing) {
              hubItemMap.set(row.id, existing.id)
              continue
            }
            const attachmentPath = resolveLibraryFile(row.attachment_path)
            const info = insertItem.run({
              title,
              authors: String(row.authors || ''),
              year: Number.isFinite(year) ? year : null,
              journal: String(row.journal || ''),
              doi,
              url: String(row.url || ''),
              abstract: String(row.abstract || ''),
              tags: String(row.tags || ''),
              notes: String(row.notes || ''),
              attachment_path: attachmentPath,
              attachment_name: attachmentPath ? String(row.attachment_name || path.basename(attachmentPath)) : '',
              created_at: Number(row.created_at) || Date.now(),
              updated_at: Number(row.updated_at) || Date.now(),
              deleted_at: row.deleted_at ?? null
            })
            hubItemMap.set(row.id, Number(info.lastInsertRowid))
            stats.literatureAdded += 1
          }
        }
        if (tableExists(db, 'hub_literature_attachments', 'src')) {
          const findAttachment = db.prepare('SELECT id FROM hub_literature_attachments WHERE item_id = ? AND path = ? AND deleted_at IS NULL')
          const insertAttachment = db.prepare(`INSERT INTO hub_literature_attachments (project_id, item_id, path, name, created_at, updated_at, deleted_at)
            VALUES (0, ?, ?, ?, ?, ?, NULL)`)
          for (const row of db.prepare('SELECT * FROM src.hub_literature_attachments WHERE deleted_at IS NULL ORDER BY id').all()) {
            const itemId = hubItemMap.get(row.item_id)
            if (!itemId) continue
            const targetPath = resolveLibraryFile(row.path)
            if (!targetPath) continue
            if (findAttachment.get(itemId, targetPath)) continue
            insertAttachment.run(itemId, targetPath, String(row.name || path.basename(targetPath)), Number(row.created_at) || Date.now(), Number(row.updated_at) || Date.now())
            stats.literatureAttachmentsAdded += 1
          }
        }
        if (tableExists(db, 'hub_literature_item_collections', 'src')) {
          const insertLink = db.prepare('INSERT OR IGNORE INTO hub_literature_item_collections (item_id, collection_id) VALUES (?, ?)')
          for (const row of db.prepare('SELECT * FROM src.hub_literature_item_collections').all()) {
            const itemId = hubItemMap.get(row.item_id)
            const collectionId = hubCollectionMap.get(row.collection_id)
            if (itemId && collectionId) insertLink.run(itemId, collectionId)
          }
        }

        /* ---------- notes ---------- */
        if (tableExists(db, 'local_notes', 'src')) {
          const columns = new Set(columnsOf(db, 'src', 'local_notes'))
          const findUuid = columns.has('uuid') ? db.prepare('SELECT id FROM local_notes WHERE uuid = ?') : null
          const findSame = db.prepare('SELECT id FROM local_notes WHERE project_id = ? AND title = ? AND created_at = ?')
          const insertNote = db.prepare(`INSERT INTO local_notes (project_id, title, content, category, is_pinned, is_archived, created_at, updated_at, deleted_at, uuid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          const nowText = new Date().toISOString()
          for (const row of db.prepare('SELECT * FROM src.local_notes ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId) continue
            if (row.uuid && findUuid?.get(row.uuid)) continue
            if (!row.uuid && findSame.get(projectId, String(row.title || ''), String(row.created_at || ''))) continue
            insertNote.run(
              projectId,
              String(row.title || ''),
              String(row.content || ''),
              String(row.category || ''),
              Number(row.is_pinned) ? 1 : 0,
              Number(row.is_archived) ? 1 : 0,
              String(row.created_at || nowText),
              String(row.updated_at || nowText),
              row.deleted_at ?? null,
              String(row.uuid || randomUUID())
            )
            stats.notesAdded += 1
          }
        }
        if (tableExists(db, 'local_note_categories', 'src')) {
          const insertCategory = db.prepare('INSERT OR IGNORE INTO local_note_categories (project_id, name, created_at) VALUES (?, ?, ?)')
          for (const row of db.prepare('SELECT * FROM src.local_note_categories').all()) {
            const projectId = projectMap.get(row.project_id)
            if (projectId) insertCategory.run(projectId, row.name, String(row.created_at || new Date().toISOString()))
          }
        }
        const hubNoteIdMap = new Map()
        if (tableExists(db, 'hub_notes', 'src')) {
          const columns = new Set(columnsOf(db, 'src', 'hub_notes'))
          const findUuid = columns.has('uuid') ? db.prepare('SELECT id FROM hub_notes WHERE uuid = ?') : null
          const findSame = db.prepare('SELECT id FROM hub_notes WHERE title = ? AND created_at = ?')
          const insertNote = db.prepare(`INSERT INTO hub_notes (title, content, category, is_pinned, is_archived, created_at, updated_at, deleted_at, uuid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          const nowText = new Date().toISOString()
          for (const row of db.prepare('SELECT * FROM src.hub_notes ORDER BY id').all()) {
            const byUuid = row.uuid ? findUuid?.get(row.uuid) : null
            const bySame = !row.uuid ? findSame.get(String(row.title || ''), String(row.created_at || '')) : null
            const matched = byUuid || bySame
            if (matched) { hubNoteIdMap.set(row.id, matched.id); continue }
            const inserted = insertNote.run(
              String(row.title || ''),
              String(row.content || ''),
              String(row.category || ''),
              Number(row.is_pinned) ? 1 : 0,
              Number(row.is_archived) ? 1 : 0,
              String(row.created_at || nowText),
              String(row.updated_at || nowText),
              row.deleted_at ?? null,
              String(row.uuid || randomUUID())
            )
            hubNoteIdMap.set(row.id, Number(inserted.lastInsertRowid))
            stats.notesAdded += 1
          }
        }
        if (tableExists(db, 'hub_note_categories', 'src')) {
          const insertCategory = db.prepare('INSERT OR IGNORE INTO hub_note_categories (name, created_at) VALUES (?, ?)')
          for (const row of db.prepare('SELECT * FROM src.hub_note_categories').all()) {
            insertCategory.run(row.name, String(row.created_at || new Date().toISOString()))
          }
        }
        if (tableExists(db, 'hub_apple_note_links', 'src')) {
          const insertLink = db.prepare(`INSERT OR IGNORE INTO hub_apple_note_links
            (note_id, apple_note_id, apple_note_title, last_synced_at, last_synced_hash, last_synced_apple_hash, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          const nowText = new Date().toISOString()
          for (const row of db.prepare('SELECT * FROM src.hub_apple_note_links').all()) {
            const mappedNoteId = hubNoteIdMap.get(row.note_id) || row.note_id
            if (!mappedNoteId || !db.prepare('SELECT 1 FROM hub_notes WHERE id = ?').get(mappedNoteId)) continue
            insertLink.run(
              mappedNoteId,
              String(row.apple_note_id || ''),
              row.apple_note_title ?? null,
              row.last_synced_at ?? nowText,
              row.last_synced_hash ?? null,
              row.last_synced_apple_hash ?? null,
              String(row.created_at || nowText),
              String(row.updated_at || nowText)
            )
          }
        }

        /* ---------- tasks ---------- */
        if (tableExists(db, 'project_tasks', 'src')) {
          if (!db.prepare('PRAGMA main.table_info(project_tasks)').all().some(col => col.name === 'list_id')) {
            db.exec('ALTER TABLE project_tasks ADD COLUMN list_id INTEGER')
          }
          const findTask = db.prepare('SELECT id FROM project_tasks WHERE project_id = ? AND title = ? AND date = ? AND COALESCE(list_id, 0) = COALESCE(?, 0)')
          const insertTask = db.prepare(`INSERT INTO project_tasks
            (project_id, list_id, title, notes, tags, date, due_time, remind_time, priority, is_completed, is_flagged, url, recurrence_type, recurrence_value, recurrence_end_date, repeat_from_completion, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          const insertSubtask = db.prepare(`INSERT INTO project_task_subtasks (task_id, title, is_completed, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
          const insertAttachment = db.prepare(`INSERT INTO project_task_attachments (task_id, filename, original_filename, file_size, mime_type, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
          const srcSubtasks = tableExists(db, 'project_task_subtasks', 'src')
            ? db.prepare('SELECT * FROM src.project_task_subtasks WHERE task_id = ? ORDER BY sort_order, id')
            : null
          const srcAttachments = tableExists(db, 'project_task_attachments', 'src')
            ? db.prepare('SELECT * FROM src.project_task_attachments WHERE task_id = ? ORDER BY id')
            : null
          for (const row of db.prepare('SELECT * FROM src.project_tasks ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId) continue
            const listId = row.list_id ? Number(row.list_id) : null
            if (findTask.get(projectId, String(row.title || ''), String(row.date || ''), listId)) continue
            const info = insertTask.run(
              projectId,
              listId,
              String(row.title || ''),
              String(row.notes || ''),
              String(row.tags || ''),
              String(row.date || ''),
              String(row.due_time || ''),
              String(row.remind_time || ''),
              String(row.priority || '中'),
              Number(row.is_completed) ? 1 : 0,
              Number(row.is_flagged) ? 1 : 0,
              String(row.url || ''),
              String(row.recurrence_type || 'none'),
              String(row.recurrence_value || ''),
              String(row.recurrence_end_date || ''),
              Number(row.repeat_from_completion) ? 1 : 0,
              String(row.created_at || new Date().toISOString()),
              String(row.updated_at || new Date().toISOString())
            )
            const taskId = Number(info.lastInsertRowid)
            stats.tasksAdded += 1
            for (const sub of srcSubtasks ? srcSubtasks.all(row.id) : []) {
              insertSubtask.run(taskId, String(sub.title || ''), Number(sub.is_completed) ? 1 : 0, Number(sub.sort_order) || 0, String(sub.created_at || new Date().toISOString()), String(sub.updated_at || new Date().toISOString()))
            }
            for (const attachment of srcAttachments ? srcAttachments.all(row.id) : []) {
              insertAttachment.run(taskId, String(attachment.filename || ''), String(attachment.original_filename || ''), Number(attachment.file_size) || 0, String(attachment.mime_type || 'application/octet-stream'), String(attachment.created_at || new Date().toISOString()))
              const from = backupTaskDir ? path.join(backupTaskDir, String(row.id), String(attachment.filename || '')) : ''
              const to = path.join(this.taskAttachmentsDir, String(taskId), String(attachment.filename || ''))
              if (from && fs.existsSync(from)) queueCopy(from, to)
            }
          }
        }
        if (tableExists(db, 'project_events', 'src') && tableExists(db, 'project_events', 'main')) {
          const findEvent = db.prepare('SELECT id FROM project_events WHERE project_id = ? AND title = ? AND start_date = ?')
          const insertEvent = db.prepare(`INSERT INTO project_events
            (project_id, calendar_id, title, kind, start_date, end_date, start_time, end_time, all_day, location, notes, recurrence_type, recurrence_value, recurrence_end_date, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          for (const row of db.prepare('SELECT * FROM src.project_events ORDER BY id').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId || findEvent.get(projectId, String(row.title || ''), String(row.start_date || ''))) continue
            insertEvent.run(
              projectId, Number(row.calendar_id) || 1, String(row.title || ''), String(row.kind || 'event'),
              String(row.start_date || ''), String(row.end_date || ''), String(row.start_time || ''), String(row.end_time || ''),
              Number(row.all_day) ? 1 : 0, String(row.location || ''), String(row.notes || ''),
              String(row.recurrence_type || 'none'), String(row.recurrence_value || ''), String(row.recurrence_end_date || ''),
              String(row.created_at || new Date().toISOString()), String(row.updated_at || new Date().toISOString())
            )
          }
        }

        /* ---------- chat sessions & messages ---------- */
        let importedSessions = []
        if (tableExists(db, 'chat_sessions', 'src')) {
          const findById = db.prepare('SELECT id FROM chat_sessions WHERE id = ?')
          const findBySource = db.prepare('SELECT id FROM chat_sessions WHERE source = ? AND source_session_id = ?')
          const insertSession = db.prepare(`INSERT INTO chat_sessions
            (id, source, source_session_id, title, cwd, model, project_id, link_mode, parent_id, agent_kind, agent_name,
             started_at, updated_at, message_count, file_path, file_size, file_mtime, indexed_at, parser_version, custom_title, is_pinned, is_archived)
            VALUES (@id, @source, @source_session_id, @title, @cwd, @model, @project_id, @link_mode, @parent_id, @agent_kind, @agent_name,
             @started_at, @updated_at, @message_count, @file_path, @file_size, @file_mtime, @indexed_at, @parser_version, @custom_title, @is_pinned, @is_archived)`)
          const markImported = db.prepare('INSERT OR IGNORE INTO temp.imported_sessions (id) VALUES (?)')
          const sessionColumns = new Set(columnsOf(db, 'src', 'chat_sessions'))
          for (const row of db.prepare('SELECT * FROM src.chat_sessions ORDER BY updated_at DESC, id').all()) {
            const id = String(row.id || '')
            if (!id) continue
            if (row.project_id != null) {
              const projectId = projectMap.get(row.project_id)
              if (!projectId) continue
            }
            if (findById.get(id) || findBySource.get(String(row.source || ''), String(row.source_session_id || ''))) continue
            const projectId = row.project_id == null ? null : projectMap.get(row.project_id) || null
            const filePath = String(row.file_path || '')
            const keepFile = filePath && fs.existsSync(filePath)
            insertSession.run({
              id,
              source: String(row.source || ''),
              source_session_id: String(row.source_session_id || ''),
              title: String(row.title || ''),
              cwd: String(row.cwd || ''),
              model: String(row.model || ''),
              project_id: projectId,
              link_mode: row.link_mode === 'manual' ? 'manual' : 'imported',
              parent_id: row.parent_id ?? null,
              agent_kind: String(row.agent_kind || 'main'),
              agent_name: String(row.agent_name || ''),
              started_at: row.started_at ?? null,
              updated_at: row.updated_at ?? null,
              message_count: Number(row.message_count) || 0,
              file_path: keepFile ? filePath : '',
              file_size: keepFile ? Number(row.file_size) || 0 : 0,
              file_mtime: keepFile ? Number(row.file_mtime) || 0 : 0,
              indexed_at: Number(row.indexed_at) || Date.now(),
              parser_version: CHAT_PARSER_VERSION,
              custom_title: sessionColumns.has('custom_title') ? String(row.custom_title || '') : '',
              is_pinned: Number(row.is_pinned) || 0,
              is_archived: Number(row.is_archived) || 0
            })
            markImported.run(id)
            importedSessions.push(id)
            stats.chatSessionsAdded += 1
          }
        }
        if (importedSessions.length && tableExists(db, 'chat_messages', 'src')) {
          const inserted = db.prepare(`INSERT OR IGNORE INTO chat_messages (session_id, seq, role, content, created_at, tool_name, metadata_json)
            SELECT m.session_id, m.seq, m.role, m.content, m.created_at, m.tool_name, m.metadata_json
            FROM src.chat_messages m JOIN temp.imported_sessions i ON i.id = m.session_id`).run()
          const imageRows = db.prepare(`SELECT m.session_id, m.seq, m.metadata_json FROM src.chat_messages m
            JOIN temp.imported_sessions i ON i.id = m.session_id
            WHERE m.metadata_json LIKE '%"images":%' OR m.metadata_json LIKE '%"kind":"image"%'`).all()
          const updateMessage = db.prepare('UPDATE chat_messages SET metadata_json = ? WHERE session_id = ? AND seq = ?')
          for (const row of imageRows) {
            const next = stripImageMetadata(row.metadata_json)
            if (next !== null) updateMessage.run(next, row.session_id, row.seq)
          }
          db.exec(`UPDATE chat_sessions SET message_count = (SELECT count(*) FROM chat_messages m WHERE m.session_id = chat_sessions.id)
            WHERE id IN (SELECT id FROM temp.imported_sessions)`)
          stats.chatMessagesAdded = inserted.changes
        }
        if (importedSessions.length && tableExists(db, 'token_usage', 'src')) {
          const info = db.prepare(`INSERT OR IGNORE INTO token_usage (session_id, day, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
            SELECT u.session_id, u.day, u.model, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens
            FROM src.token_usage u JOIN temp.imported_sessions i ON i.id = u.session_id`).run()
          stats.tokenRowsAdded += info.changes
        }
        if (tableExists(db, 'token_usage_import', 'src') && tableExists(db, 'token_usage_import', 'main')) {
          const insertImport = db.prepare(`INSERT OR IGNORE INTO token_usage_import (source, source_session_id, project_id, day, model, tokens) VALUES (?, ?, ?, ?, ?, ?)`)
          for (const row of db.prepare('SELECT * FROM src.token_usage_import ORDER BY day').all()) {
            const projectId = row.project_id == null ? null : projectMap.get(row.project_id) || null
            if (row.project_id != null && !projectId) continue
            stats.tokenRowsAdded += insertImport.run(String(row.source || ''), String(row.source_session_id || ''), projectId, String(row.day || ''), String(row.model || ''), Number(row.tokens) || 0).changes
          }
        }
        for (const table of ['token_monitor_days', 'token_monitor_daily', 'token_monitor_sessions', 'token_monitor_spend']) {
          if (!tableExists(db, table, 'src') || !tableExists(db, table, 'main')) continue
          const sourceColumns = columnsOf(db, 'src', table)
          const targetColumns = new Set(columnsOf(db, 'main', table))
          const columns = sourceColumns.filter(column => targetColumns.has(column))
          if (!columns.length) continue
          const list = columns.map(quoteIdent).join(', ')
          stats.tokenRowsAdded += db.prepare(`INSERT OR IGNORE INTO main.${quoteIdent(table)} (${list}) SELECT ${list} FROM src.${quoteIdent(table)}`).run().changes
        }
        if (tableExists(db, 'settings', 'src')) {
          if (!tableExists(db, 'settings', 'main')) db.exec(SETTINGS_DDL)
          stats.settingsAdded += db.prepare('INSERT OR IGNORE INTO settings (key, value) SELECT key, value FROM src.settings').run().changes
        }

        /* ---------- workbench state ---------- */
        if (tableExists(db, 'project_workspaces', 'src') && tableExists(db, 'project_workspaces', 'main')) {
          const workspaceExists = db.prepare('SELECT 1 FROM project_workspaces WHERE project_id = ?')
          const assetExists = db.prepare('SELECT 1 FROM assets WHERE id = ?')
          const parse = (value, fallback) => { try { return JSON.parse(value) } catch { return fallback } }
          const remapFile = file => {
            if (!file || typeof file !== 'object') return null
            if (file.type === 'literature') {
              const itemId = itemMap.get(Number(file.itemId))
              if (!itemId) return null
              const attachmentId = attachmentMap.get(Number(file.attachmentId)) || 0
              return { ...file, itemId, attachmentId, key: `literature:${itemId}:${attachmentId}` }
            }
            if (file.type === 'asset') {
              const assetId = Number(file.assetId)
              if (!Number.isSafeInteger(assetId) || assetId <= 0 || !assetExists.get(assetId)) return null
              return file
            }
            return file
          }
          const remapList = (value, limit) => {
            const list = parse(value, [])
            if (!Array.isArray(list)) return []
            return list.map(remapFile).filter(Boolean).slice(0, limit)
          }
          for (const row of db.prepare('SELECT * FROM src.project_workspaces').all()) {
            const projectId = projectMap.get(row.project_id)
            if (!projectId || workspaceExists.get(projectId)) continue
            const files = remapList(row.files_json, 24)
            if (!files.length) continue
            const keys = new Set(files.map(file => file.key))
            const oldActive = String(row.active_key || '')
            const rawFiles = parse(row.files_json, [])
            let active = ''
            if (Array.isArray(rawFiles)) {
              const activeIndex = rawFiles.findIndex(file => file?.key === oldActive)
              if (activeIndex >= 0 && rawFiles[activeIndex]) active = remapFile(rawFiles[activeIndex])?.key || ''
            }
            if (!active || !keys.has(active)) active = files[0].key
            const history = parse(row.history_json, [])
            const mappedHistory = []
            if (Array.isArray(history)) {
              for (const entry of history) {
                const index = Array.isArray(rawFiles) ? rawFiles.findIndex(file => file?.key === entry) : -1
                const mapped = index >= 0 ? remapFile(rawFiles[index]) : null
                if (mapped?.key && keys.has(mapped.key) && mappedHistory[mappedHistory.length - 1] !== mapped.key) mappedHistory.push(mapped.key)
              }
            }
            if (mappedHistory[mappedHistory.length - 1] !== active) mappedHistory.push(active)
            try {
              this.database.saveWorkbench(projectId, {
                files,
                active,
                history: mappedHistory,
                cursor: mappedHistory.length - 1,
                bookmarks: remapList(row.bookmarks_json, 60),
                webHistory: parse(row.web_history_json, []),
                scroll: parse(row.scroll_json, {})
              })
              stats.workspacesAdded += 1
            } catch (failure) {
              console.warn('[BackupService] workbench merge skipped:', failure?.message || failure)
            }
          }
        }
      })()

      report({ stage: 'files', message: '正在复制文献附件与设置…' })
      for (const op of copyOps) {
        try {
          if (fs.existsSync(op.to)) continue
          copyFileFast(op.from, op.to)
          stats.filesCopied += 1
        } catch { /* 单个文件复制失败不影响其余导入 */ }
      }

      const incomingSettings = archive.root ? path.join(archive.root, 'settings') : ''
      if (incomingSettings && fs.existsSync(incomingSettings)) {
        for (const file of listFilesRecursive(incomingSettings)) {
          const relative = path.relative(incomingSettings, file)
          const target = path.join(this.userData, relative)
          try {
            if (!fs.existsSync(target)) {
              copyFileFast(file, target)
              stats.settingsAdded += 1
            } else if (/\.json$/i.test(relative)) {
              const sourceJson = readJsonFile(file)
              const targetJson = readJsonFile(target)
              if (!sourceJson || !targetJson) continue
              const before = JSON.stringify(targetJson)
              mergeJsonMissing(targetJson, sourceJson)
              if (JSON.stringify(targetJson) !== before) {
                fs.writeFileSync(target, `${JSON.stringify(targetJson, null, 2)}\n`)
                if (PRIVATE_SETTINGS.has(relative)) {
                  try { fs.chmodSync(target, 0o600) } catch { /* 权限尽力而为 */ }
                }
                stats.settingsAdded += 1
              }
            }
          } catch { /* 单个设置合并失败不影响其余导入 */ }
        }
      }

      report({ stage: 'done', message: '增量导入完成' })
      return { success: true, mode: 'merge', stats }
    } finally {
      if (attached) {
        try { db?.exec('DROP TABLE IF EXISTS temp.imported_sessions') } catch { /* ignore */ }
        try { db?.exec('DETACH DATABASE src') } catch { /* ignore */ }
      }
      archive.cleanup()
    }
  }
}

module.exports = { BackupService, ARCHIVE_FORMAT, ARCHIVE_VERSION }
