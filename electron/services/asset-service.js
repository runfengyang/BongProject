const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { fileURLToPath } = require('node:url')
const { validId } = require('./database-service')
const { pinyinSearchText } = require('../shared/asset-query.mjs')

const FOLDER_SIZE_CACHE_LIMIT = 500

const KINDS = {
  paper: /\.(pdf|md|txt|docx?|rtf|tex|pages|odt)$/i,
  data: /\.(csv|tsv|parquet|feather|dta|sav|rds|xlsx?|numbers|jsonl?|sqlite3?|db|h5|mat|arrow)$/i,
  code: /\.(py|r|do|m|jl|ipynb|c|cpp|rs|js|ts|sql|sas|sh|toml|ya?ml)$/i,
  output: /\.(png|jpe?g|gif|webp|tiff?|eps|svg|pptx?|key|html|mp4|mov)$/i
}
const SKIP_FOLDER = /^(node_modules|__pycache__)$|\.(app|bundle|photoslibrary)$/i
const SCAN_TIMEOUT = 120000
const AUTO_RECOVERY_COOLDOWN = 5 * 60 * 1000
const execFileAsync = promisify(execFile)

async function exists(candidate) {
  try { await fs.lstat(candidate); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

async function uniqueDestination(directory, name, isDirectory) {
  let candidate = path.join(directory, name)
  if (!await exists(candidate)) return candidate
  const index = isDirectory ? -1 : name.lastIndexOf('.')
  const stem = index > 0 ? name.slice(0, index) : name
  const extension = index > 0 ? name.slice(index) : ''
  for (let copy = 1; copy < 10000; copy += 1) {
    candidate = path.join(directory, `${stem} copy${copy > 1 ? ` ${copy}` : ''}${extension}`)
    if (!await exists(candidate)) return candidate
  }
  throw new Error('目标目录里同名副本过多')
}

function deadline(promise, milliseconds) {
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('路径响应超时'), { code: 'ETIMEDOUT' })), milliseconds) })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function inspectRoot(candidate, kind, device) {
  const root = await fs.realpath(candidate)
  const stat = await fs.lstat(root)
  if (!(kind === 'directory' ? stat.isDirectory() : stat.isFile())) throw new Error('选择的位置类型不正确')
  if (device !== undefined && candidate !== root) throw new Error('此位置可能已更换，请确认后重新连接')
  return { root, stat }
}

function fileRow(root, candidate, stat) {
  const name = path.basename(candidate)
  return { path: path.relative(root, candidate) || '.', name, kind: Object.keys(KINDS).find(kind => KINDS[kind].test(name)) || 'other', size: stat.size, modified_at: Math.trunc(stat.mtimeMs), cloud_only: stat.size > 0 && stat.blocks === 0 ? 1 : 0, pinyin: pinyinSearchText(name) }
}

async function scan(root, kind, device, signal, baseRoot = root) {
  const { stat } = await inspectRoot(root, kind)
  const scanDevice = String(stat.dev)
  if (kind === 'file') return { rows: [fileRow(baseRoot, root, stat)], folders: [], issue: '', device: scanDevice }
  let issue = ''
  const rows = []
  const folders = []
  const queue = [root]
  const STAT_BATCH = 24
  // ponytail: bounded parallel lstat batches; the 120s deadline remains the ceiling for pathological trees.
  const statBatch = async items => {
    for (let index = 0; index < items.length; index += STAT_BATCH) {
      if (signal.aborted) return
      await Promise.all(items.slice(index, index + STAT_BATCH).map(item => item()))
    }
  }
  while (queue.length && !signal.aborted) {
    const folder = queue.pop()
    let entries
    try {
      if (folder !== await fs.realpath(folder)) { issue ||= '部分子目录路径已变更'; continue }
      entries = await fs.readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (folder === root) throw error
      if (error.code !== 'ENOENT') issue ||= '部分子目录不可访问；保留上次记录'
      continue
    }
    const subdirs = []
    const files = []
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const candidate = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_FOLDER.test(entry.name)) subdirs.push({ candidate, name: entry.name })
      } else if (entry.isFile()) {
        files.push({ candidate })
      }
    }
    await statBatch(subdirs.map(item => async () => {
      try {
        const info = await fs.lstat(item.candidate)
        if (!info.isDirectory()) return
        folders.push({ path: path.relative(baseRoot, item.candidate), name: item.name, modified_at: Math.trunc(info.mtimeMs) })
        queue.push(item.candidate)
      } catch { /* keep going; backfill retries later */ }
    }))
    await statBatch(files.map(item => async () => {
      try {
        const info = await fs.lstat(item.candidate)
        if (info.isFile() && String(info.dev) === scanDevice) rows.push(fileRow(baseRoot, item.candidate, info))
      } catch (error) {
        if (error.code !== 'ENOENT') issue ||= '部分文件不可访问；保留上次记录'
      }
    }))
  }
  signal.throwIfAborted()
  await inspectRoot(root, kind)
  return { rows, folders, issue, device: scanDevice }
}

// Walks a folder on disk and sums file sizes (adapted from Arke's dirsize.rs): links are not
// followed, unreadable subfolders mark the result partial instead of failing, and the walk
// checks for cancellation once per batch. Skips what the scanner skips: hidden names and
// SKIP_FOLDER (node_modules / __pycache__ / bundles).
async function walkFolderSize(root, signal) {
  const out = { bytes: 0, files: 0, folders: 0, partial: false }
  const stack = [root]
  const BATCH = 32
  while (stack.length) {
    if (signal?.aborted) return null
    const dir = stack.pop()
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (dir === root && !out.files && !out.folders) throw error
      out.partial = true
      continue
    }
    const files = []
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!SKIP_FOLDER.test(entry.name)) {
          out.folders += 1
          stack.push(path.join(dir, entry.name))
        }
      } else if (entry.isFile()) {
        files.push(path.join(dir, entry.name))
      }
    }
    for (let index = 0; index < files.length; index += BATCH) {
      if (signal?.aborted) return null
      await Promise.all(files.slice(index, index + BATCH).map(async candidate => {
        try {
          const info = await fs.lstat(candidate)
          if (info.isFile()) { out.bytes += info.size; out.files += 1 }
        } catch { out.partial = true }
      }))
    }
  }
  return out
}

class AssetService {
  constructor(database, options = {}) {
    this.database = database
    this.db = database.db
    this.scans = new Set()
    this.scanTasks = new Map()
    this.dirTasks = new Map()
    this.lastAutoRecovery = new Map()
    this.folderSizes = new Map()
    this.sizeTasks = new Map()
    this.sizeControllers = new Map()
    this.onSourceScan = typeof options.onSourceScan === 'function' ? options.onSourceScan : null
  }

  source(projectId, sourceId) {
    const source = this.db.prepare('SELECT * FROM sources WHERE project_id = ? AND id = ?').get(validId(projectId), validId(sourceId))
    if (!source) throw new Error('未找到该来源')
    return source
  }

  async link(projectId, candidate, kind, options = {}) {
    this.database.getProject(projectId)
    if (!['directory', 'file'].includes(kind)) throw new Error('未知的位置类型')
    const { root, stat } = await deadline(inspectRoot(candidate, kind), 5000)
    if (kind === 'directory' && (root === path.parse(root).root || root === '/Volumes' || /^\/Volumes\/[^/]+\/?$/.test(root))) {
      throw new Error('请选择项目子目录，而不是整个磁盘')
    }
    this.db.prepare(`INSERT INTO sources (project_id, name, path, kind, device) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (project_id, path) DO NOTHING`).run(projectId, path.basename(root), root, kind, String(stat.dev))
    const id = this.db.prepare('SELECT id FROM sources WHERE project_id = ? AND path = ?').get(projectId, root).id
    if (options.background && kind === 'directory') {
      this.db.prepare("UPDATE sources SET issue = ? WHERE id = ? AND scan_at IS NULL").run('正在后台建立索引…', id)
      this.refresh(projectId, id)
        .catch(() => {})
        .finally(() => {
          try { this.onSourceScan?.({ projectId: Number(projectId), sourceId: Number(id) }) } catch { /* ignore listener failures */ }
        })
    } else {
      await this.refresh(projectId, id)
    }
    return id
  }

  async linkExternal(projectId, paths, options = {}) {
    this.database.getProject(projectId)
    const list = (Array.isArray(paths) ? paths : []).filter(item => typeof item === 'string' && item).slice(0, 50)
    if (!list.length) throw new Error('没有可添加的文件或文件夹')
    const added = []
    const failed = []
    for (const raw of list) {
      try {
        if (!path.isAbsolute(raw)) throw new Error('只能添加绝对路径')
        const stat = await fs.lstat(raw)
        if (stat.isSymbolicLink()) throw new Error('不支持添加符号链接')
        if (!stat.isFile() && !stat.isDirectory()) throw new Error('只支持文件或文件夹')
        const kind = stat.isDirectory() ? 'directory' : 'file'
        const sourceId = await this.link(projectId, raw, kind, { background: Boolean(options.background) })
        added.push({ sourceId, kind, name: path.basename(raw) })
      } catch (error) {
        failed.push({ path: raw, name: path.basename(String(raw || '')) || '项目', message: error?.message || String(error) })
      }
    }
    if (!added.length && failed.length) throw new Error(failed[0].message)
    const tree = this.database.getTree(projectId)
    const keys = []
    for (const item of added) {
      if (item.kind === 'directory') keys.push(`folder:${item.sourceId}:`)
      else {
        const asset = tree.assets.find(file => file.source_id === item.sourceId)
        if (asset) keys.push(`file:${asset.id}`)
      }
    }
    return { added, failed, keys }
  }

  async localInspect(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(item => typeof item === 'string' && item).slice(0, 50)
    const results = []
    for (const raw of list) {
      if (!path.isAbsolute(raw)) continue
      try {
        const absolute = await fs.realpath(raw)
        const stat = await fs.stat(absolute)
        if (!stat.isFile() && !stat.isDirectory()) continue
        results.push({
          path: absolute,
          name: path.basename(absolute) || absolute,
          isDirectory: stat.isDirectory(),
          isFile: stat.isFile()
        })
      } catch { /* skip missing or inaccessible paths */ }
    }
    return results
  }

  async localDirectory(candidate) {
    if (typeof candidate !== 'string' || !candidate || !path.isAbsolute(candidate)) throw new Error('路径必须是绝对路径')
    const absolute = await fs.realpath(candidate)
    const stat = await fs.stat(absolute)
    if (!stat.isDirectory()) throw new Error('这不是文件夹')
    const entries = []
    for await (const entry of await fs.opendir(absolute)) {
      if (entry.name.startsWith('.')) continue
      try {
        const full = path.join(absolute, entry.name)
        const info = await fs.lstat(full)
        if (info.isSymbolicLink()) continue
        if (!info.isFile() && !info.isDirectory()) continue
        entries.push({
          name: entry.name,
          path: full,
          isDirectory: info.isDirectory(),
          size: info.isFile() ? info.size : 0,
          modifiedAt: Math.trunc(info.mtimeMs),
          kind: info.isDirectory() ? 'folder' : (Object.keys(KINDS).find(kind => KINDS[kind].test(entry.name)) || 'other')
        })
      } catch { /* skip unreadable entries */ }
    }
    entries.sort((a, b) => a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }))
    return {
      path: absolute,
      name: path.basename(absolute) || absolute,
      parent: path.dirname(absolute) === absolute ? '' : path.dirname(absolute),
      entries
    }
  }

  async importExternal(projectId, input = {}) {
    const target = await this.resolveTargetDirectory(projectId, input.sourceId, input.path || '')
    const list = (Array.isArray(input.paths) ? input.paths : []).filter(item => typeof item === 'string' && item).slice(0, 200)
    if (!list.length) throw new Error('没有可复制到这里的文件')
    const copied = []
    const failed = []
    for (const raw of list) {
      try {
        if (!path.isAbsolute(raw)) throw new Error('只能复制绝对路径')
        const originalStat = await fs.lstat(raw)
        if (originalStat.isSymbolicLink()) throw new Error('不支持复制符号链接')
        const absolute = await fs.realpath(raw)
        const stat = await fs.lstat(absolute)
        if (!stat.isFile() && !stat.isDirectory()) throw new Error('只支持复制文件或文件夹')
        const isDirectory = stat.isDirectory()
        if (isDirectory && (target.absolute === absolute || target.absolute.startsWith(absolute + path.sep))) throw new Error('不能复制到自身内部')
        const destination = await uniqueDestination(target.absolute, path.basename(absolute), isDirectory)
        await this.copyPath({ absolute, isDirectory }, destination)
        try { await this.indexSubtree(target.source, destination) } catch { /* 手动刷新会补齐 */ }
        copied.push({ sourceId: target.source.id, relativePath: path.relative(target.source.path, destination), name: path.basename(destination), kind: isDirectory ? 'folder' : 'file' })
      } catch (error) {
        failed.push({ path: raw, name: path.basename(String(raw || '')) || '项目', message: error?.message || String(error) })
      }
    }
    if (!copied.length && failed.length) throw new Error(failed[0].message)
    return { copied, failed }
  }

  async localCopyInto(targetDirectory, paths) {
    if (typeof targetDirectory !== 'string' || !targetDirectory || !path.isAbsolute(targetDirectory)) throw new Error('目标路径必须是绝对路径')
    const target = await fs.realpath(targetDirectory)
    if (!(await fs.stat(target)).isDirectory()) throw new Error('目标不是文件夹')
    const list = (Array.isArray(paths) ? paths : []).filter(item => typeof item === 'string' && item).slice(0, 200)
    if (!list.length) throw new Error('没有可复制的文件')
    const copied = []
    const failed = []
    for (const raw of list) {
      try {
        if (!path.isAbsolute(raw)) throw new Error('只能复制绝对路径')
        const originalStat = await fs.lstat(raw)
        if (originalStat.isSymbolicLink()) throw new Error('不支持复制符号链接')
        const absolute = await fs.realpath(raw)
        const stat = await fs.lstat(absolute)
        if (!stat.isFile() && !stat.isDirectory()) throw new Error('只支持复制文件或文件夹')
        const isDirectory = stat.isDirectory()
        if (isDirectory && (target === absolute || target.startsWith(absolute + path.sep))) throw new Error('不能复制到自身内部')
        const destination = await uniqueDestination(target, path.basename(absolute), isDirectory)
        await this.copyPath({ absolute, isDirectory }, destination)
        copied.push({ path: destination, name: path.basename(destination), kind: isDirectory ? 'folder' : 'file' })
      } catch (error) {
        failed.push({ path: raw, name: path.basename(String(raw || '')) || '文件', message: error?.message || String(error) })
      }
    }
    if (!copied.length && failed.length) throw new Error(failed[0].message)
    return { copied, failed }
  }

  async backfillFolderTimes(projectId) {
    const rows = this.db.prepare(`SELECT f.id, f.path, s.path AS source_path FROM folders f
      JOIN sources s ON s.id = f.source_id
      WHERE s.project_id = ? AND f.present = 1 AND f.modified_at = 0 AND s.state <> 'offline'`).all(validId(projectId))
    if (!rows.length) return
    const update = this.db.prepare('UPDATE folders SET modified_at = ? WHERE id = ?')
    const BATCH = 64
    for (let index = 0; index < rows.length; index += BATCH) {
      await Promise.all(rows.slice(index, index + BATCH).map(async row => {
        try {
          const stat = await fs.lstat(path.join(row.source_path, row.path))
          if (stat.isDirectory()) update.run(Math.trunc(stat.mtimeMs), row.id)
        } catch { /* skip missing or inaccessible folders */ }
      }))
      if (index + BATCH < rows.length) await new Promise(resolve => setImmediate(resolve))
    }
  }

  async check(projectId, { waitForScan = true } = {}) {
    const { sources } = this.database.getWorkspace(projectId)
    await Promise.all(sources.map(async source => {
      if (this.scans.has(source.id)) return
      try {
        const { stat } = await deadline(inspectRoot(source.path, source.kind, source.device), 2200)
        const device = String(stat.dev)
        const needsRecovery = source.device !== device || source.state === 'offline' || (source.state === 'partial' && source.scan_at == null)
        if (needsRecovery) {
          const now = Date.now()
          if (now - (this.lastAutoRecovery.get(source.id) || 0) < AUTO_RECOVERY_COOLDOWN) return
          this.lastAutoRecovery.set(source.id, now)
          this.db.prepare("UPDATE sources SET device = ?, state = 'partial', issue = ?, scan_at = NULL, checked_at = ? WHERE id = ? AND path = ?").run(device, '来源已重新连接，正在后台恢复索引…', now, source.id, source.path)
          const recovery = this.refresh(projectId, source.id).catch(() => {})
          if (waitForScan) await recovery
        } else {
          this.db.prepare('UPDATE sources SET checked_at = ? WHERE id = ? AND path = ?').run(Date.now(), source.id, source.path)
        }
      } catch (error) {
        await this.recordFailure(source, error)
      }
    }))
    await this.backfillFolderTimes(projectId)
  }

  async recordFailure(source, error) {
    let state = 'offline'
    let issue = error.code === 'ENOENT' ? '路径不可用；保留现有索引' : error.code === 'EACCES' || error.code === 'EPERM' ? '没有访问权限；保留现有索引' : error.code ? '无法检查来源；保留现有索引' : error.message
    if (error.code === 'ETIMEDOUT') {
      state = 'partial'
      issue = '位置响应慢，可稍后刷新或尝试访问原件'
    }
    if (source.kind === 'file' && error.code === 'ENOENT') {
      try {
        await deadline(inspectRoot(path.dirname(source.path), 'directory', source.device), 2200)
        state = 'available'
        issue = '文件缺失；可重新连接到新的原件位置'
      } catch (failure) {
        if (failure.code === 'ETIMEDOUT') { state = 'partial'; issue = '位置响应慢，可稍后刷新' }
      }
    }
    this.db.transaction(() => {
      const { changes } = this.db.prepare('UPDATE sources SET state = ?, issue = ?, checked_at = ?, scan_at = NULL WHERE id = ? AND path = ?').run(state, issue, Date.now(), source.id, source.path)
      if (changes && state === 'available') this.db.prepare('UPDATE assets SET present = 0 WHERE source_id = ?').run(source.id)
    })()
    return state
  }

  async refresh(projectId, sourceId = null) {
    const sources = sourceId === null ? this.database.getWorkspace(projectId).sources : [this.source(projectId, sourceId)]
    for (const source of sources) {
      const running = this.scanTasks.get(source.id)
      if (running) {
        await running.catch(() => {})
        continue
      }
      const controller = new AbortController()
      this.scans.add(source.id)
      const task = scan(source.path, source.kind, source.device, controller.signal).finally(() => this.scans.delete(source.id))
      const job = (async () => {
        try {
          await this.saveScan(source, await deadline(task, SCAN_TIMEOUT))
        } catch (error) {
          controller.abort()
          await this.recordFailure(source, error)
        }
      })().finally(() => {
        if (this.scanTasks.get(source.id) === job) this.scanTasks.delete(source.id)
      })
      this.scanTasks.set(source.id, job)
      await job
    }
  }

  async refreshDirectory(projectId, sourceId, relativePath = '') {
    const source = this.source(projectId, sourceId)
    if (source.kind !== 'directory') return { refreshed: false }
    const relative = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const folder = relative ? path.resolve(source.path, relative) : source.path
    if (folder !== source.path && !folder.startsWith(source.path + path.sep)) throw new Error('文件夹不在来源内')
    const key = `${source.id}:${relative}`
    const running = this.dirTasks.get(key)
    if (running) {
      await running.catch(() => {})
      return { refreshed: true }
    }
    const job = this.reindexDirectory(source, folder, relative).finally(() => {
      if (this.dirTasks.get(key) === job) this.dirTasks.delete(key)
    })
    this.dirTasks.set(key, job)
    await job
    return { refreshed: true }
  }

  async reindexDirectory(source, folder, relative) {
    const now = Date.now()
    let entries = null
    try {
      const info = await fs.lstat(folder)
      if (!info.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOENT' })
      entries = await fs.readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      if (!relative) throw error
      const prefix = `${relative}/`
      this.db.transaction(() => {
        this.db.prepare(`DELETE FROM assets WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
          .run(source.id, relative, relative.length, relative.length + 1, prefix)
        this.db.prepare(`DELETE FROM folders WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
          .run(source.id, relative, relative.length, relative.length + 1, prefix)
      })()
      return
    }
    const dirs = []
    const files = []
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const candidate = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_FOLDER.test(entry.name)) dirs.push({ candidate, name: entry.name })
      } else if (entry.isFile()) {
        files.push({ candidate })
      }
    }
    const rows = []
    const folders = []
    const STAT_BATCH = 24
    for (let index = 0; index < files.length; index += STAT_BATCH) {
      await Promise.all(files.slice(index, index + STAT_BATCH).map(async item => {
        try {
          const info = await fs.lstat(item.candidate)
          if (info.isFile() && String(info.dev) === String(source.device)) rows.push(fileRow(source.path, item.candidate, info))
        } catch { /* vanished while scanning */ }
      }))
    }
    for (let index = 0; index < dirs.length; index += STAT_BATCH) {
      await Promise.all(dirs.slice(index, index + STAT_BATCH).map(async item => {
        try {
          const info = await fs.lstat(item.candidate)
          if (info.isDirectory()) folders.push({ path: path.relative(source.path, item.candidate), name: item.name, modified_at: Math.trunc(info.mtimeMs) })
        } catch { /* vanished while scanning */ }
      }))
    }
    const upsertFile = this.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present, cloud_only, pinyin)
      VALUES (@sourceId, @path, @name, @kind, @size, @modified_at, @now, 1, @cloud_only, @pinyin)
      ON CONFLICT (source_id, path) DO UPDATE SET name = excluded.name, kind = excluded.kind, size = excluded.size,
      modified_at = excluded.modified_at, seen_at = excluded.seen_at, present = 1, cloud_only = excluded.cloud_only, pinyin = excluded.pinyin`)
    const upsertFolder = this.db.prepare(`INSERT INTO folders (source_id, path, name, modified_at, seen_at, present, pinyin)
      VALUES (@sourceId, @path, @name, @modified_at, @now, 1, @pinyin)
      ON CONFLICT (source_id, path) DO UPDATE SET name = excluded.name,
      modified_at = CASE WHEN excluded.modified_at > 0 THEN excluded.modified_at ELSE folders.modified_at END,
      seen_at = excluded.seen_at, present = 1, pinyin = excluded.pinyin`)
    this.db.transaction(() => {
      for (const row of rows) upsertFile.run({ ...row, sourceId: source.id, now })
      for (const item of folders) upsertFolder.run({ ...item, pinyin: pinyinSearchText(item.name), modified_at: item.modified_at || 0, sourceId: source.id, now })
      if (relative) {
        upsertFolder.run({ sourceId: source.id, path: relative, name: path.basename(folder), pinyin: pinyinSearchText(path.basename(folder)), modified_at: 0, now })
      }
      // 只标记当前文件夹这一层里已不存在的旧条目；根目录走覆盖索引拿 id，子目录走 path 范围索引。
      const seenFiles = new Set(rows.map(row => row.path))
      const existingFiles = relative
        ? this.db.prepare(`SELECT id, path FROM assets WHERE source_id = ? AND path >= ? AND path < ? AND instr(substr(path, ?), '/') = 0`)
          .all(source.id, `${relative}/`, `${relative}0`, `${relative}/`.length + 1)
        : this.db.prepare("SELECT id, path FROM assets WHERE source_id = ? AND instr(path, '/') = 0").all(source.id)
      const staleFiles = existingFiles.filter(item => !seenFiles.has(item.path)).map(item => item.id)
      for (let index = 0; index < staleFiles.length; index += 500) {
        const chunk = staleFiles.slice(index, index + 500)
        this.db.prepare(`UPDATE assets SET present = 0 WHERE id IN (${chunk.map(() => '?').join(',')})`).run(...chunk)
      }
      const seenFolders = new Set(folders.map(item => item.path))
      const existingFolders = relative
        ? this.db.prepare(`SELECT id, path FROM folders WHERE source_id = ? AND path >= ? AND path < ? AND instr(substr(path, ?), '/') = 0`)
          .all(source.id, `${relative}/`, `${relative}0`, `${relative}/`.length + 1)
        : this.db.prepare("SELECT id, path FROM folders WHERE source_id = ? AND instr(path, '/') = 0").all(source.id)
      const staleFolders = existingFolders.filter(item => !seenFolders.has(item.path)).map(item => item.id)
      for (let index = 0; index < staleFolders.length; index += 500) {
        const chunk = staleFolders.slice(index, index + 500)
        this.db.prepare(`UPDATE folders SET present = 0 WHERE id IN (${chunk.map(() => '?').join(',')})`).run(...chunk)
      }
      this.db.prepare("UPDATE sources SET state = 'available', issue = '', checked_at = ? WHERE id = ?").run(now, source.id)
    })()
  }

  async saveScan(source, { rows, folders = [], issue, device }) {
    const now = Date.now()
    const upsert = this.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present, cloud_only, pinyin)
      VALUES (@sourceId, @path, @name, @kind, @size, @modified_at, @now, 1, @cloud_only, @pinyin)
      ON CONFLICT (source_id, path) DO UPDATE SET name = excluded.name, kind = excluded.kind, size = excluded.size,
      modified_at = excluded.modified_at, seen_at = excluded.seen_at, present = 1, cloud_only = excluded.cloud_only, pinyin = excluded.pinyin`)
    const current = this.db.prepare('SELECT path FROM sources WHERE id = ?').get(source.id)
    if (current?.path !== source.path) return
    // ponytail: batches + setImmediate yield keep a large reconnect scan from freezing the UI; raise 400 if large NAS trees still stutter.
    const BATCH_SIZE = 400
    for (let index = 0; index < rows.length; index += BATCH_SIZE) {
      const chunk = rows.slice(index, index + BATCH_SIZE)
      this.db.transaction(() => {
        for (const row of chunk) upsert.run({ ...row, sourceId: source.id, now })
      })()
      if (index + BATCH_SIZE < rows.length) await new Promise(resolve => setImmediate(resolve))
    }
    this.upsertFolders(source, folders)
    this.db.transaction(() => {
      if (!issue) {
        this.db.prepare('UPDATE assets SET present = 0 WHERE source_id = ? AND present = 1 AND seen_at < ?').run(source.id, now)
        this.db.prepare('UPDATE folders SET present = 0 WHERE source_id = ? AND present = 1 AND seen_at < ?').run(source.id, now)
      }
      this.db.prepare('UPDATE sources SET device = ?, state = ?, issue = ?, checked_at = ?, scan_at = ? WHERE id = ?')
        .run(device || source.device, issue ? 'partial' : 'available', issue, now, now, source.id)
    })()
    this.lastAutoRecovery.delete(source.id)
  }

  upsertFolders(source, folders) {
    if (!folders.length) return
    const now = Date.now()
    const upsert = this.db.prepare(`INSERT INTO folders (source_id, path, name, modified_at, seen_at, present, pinyin)
      VALUES (@sourceId, @path, @name, @modified_at, @now, 1, @pinyin)
      ON CONFLICT (source_id, path) DO UPDATE SET name = excluded.name,
      modified_at = CASE WHEN excluded.modified_at > 0 THEN excluded.modified_at ELSE folders.modified_at END,
      seen_at = excluded.seen_at, present = 1, pinyin = excluded.pinyin`)
    this.db.transaction(() => {
      for (const folder of folders) upsert.run({ ...folder, pinyin: pinyinSearchText(folder.name), modified_at: folder.modified_at || 0, sourceId: source.id, now })
    })()
  }

  async reconnect(projectId, sourceId, candidate) {
    const source = this.source(projectId, sourceId)
    const { root, stat } = await deadline(inspectRoot(candidate, source.kind), 5000)
    if (source.kind === 'directory' && (root === path.parse(root).root || root === '/Volumes' || /^\/Volumes\/[^/]+\/?$/.test(root))) throw new Error('请选择项目子目录，而不是整个磁盘')
    if (this.db.prepare('SELECT 1 FROM sources WHERE project_id = ? AND path = ? AND id != ?').get(projectId, root, sourceId)) throw new Error('该位置已经挂接到此项目')
    this.db.prepare("UPDATE sources SET name = ?, path = ?, device = ?, state = 'partial', scan_at = NULL WHERE id = ?").run(path.basename(root), root, String(stat.dev), sourceId)
    await this.refresh(projectId, sourceId)
  }

  unlink(projectId, sourceId) {
    const source = this.source(projectId, sourceId)
    this.lastAutoRecovery.delete(source.id)
    this.db.prepare('DELETE FROM sources WHERE id = ?').run(source.id)
  }

  async resolveMutableEntry(projectId, sourceId, relativePath) {
    const source = this.source(projectId, sourceId)
    if (source.kind !== 'directory') throw new Error('单文件来源不支持文件操作，请改为添加目录来源')
    const relative = String(relativePath || '')
    if (!relative || relative === '.') throw new Error('不能操作来源根目录')
    if (path.isAbsolute(relative)) throw new Error('文件路径必须位于来源内')
    const candidate = path.resolve(source.path, relative)
    if (!candidate.startsWith(source.path + path.sep)) throw new Error('文件路径不在来源内')
    let real
    let stat
    try {
      real = await fs.realpath(candidate)
      stat = await fs.lstat(candidate)
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('找不到这个文件或文件夹')
      throw error
    }
    if (real !== candidate || stat.isSymbolicLink()) throw new Error('不允许操作符号链接')
    return { source, absolute: real, relativePath: path.relative(source.path, real), stat, isDirectory: stat.isDirectory() }
  }

  async resolveTargetDirectory(projectId, sourceId, relativePath = '') {
    const source = this.source(projectId, sourceId)
    if (source.kind !== 'directory') throw new Error('单文件来源不能作为粘贴目标')
    const relative = String(relativePath || '')
    if (path.isAbsolute(relative)) throw new Error('目标路径必须位于来源内')
    const candidate = relative ? path.resolve(source.path, relative) : source.path
    if (candidate !== source.path && !candidate.startsWith(source.path + path.sep)) throw new Error('目标路径不在来源内')
    let real
    let stat
    try {
      real = await fs.realpath(candidate)
      stat = await fs.lstat(candidate)
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('目标文件夹不存在')
      throw error
    }
    if (real !== candidate || stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('目标不是可用的文件夹')
    return { source, absolute: real, relativePath: relative }
  }

  async copyPath(entry, destination) {
    if (entry.isDirectory) {
      await fs.cp(entry.absolute, destination, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    } else {
      await fs.copyFile(entry.absolute, destination)
    }
  }

  upsertRows(source, rows) {
    if (!rows.length) return
    const now = Date.now()
    const upsert = this.db.prepare(`INSERT INTO assets (source_id, path, name, kind, size, modified_at, seen_at, present, cloud_only, pinyin)
      VALUES (@sourceId, @path, @name, @kind, @size, @modified_at, @now, 1, @cloud_only, @pinyin)
      ON CONFLICT (source_id, path) DO UPDATE SET name = excluded.name, kind = excluded.kind, size = excluded.size,
      modified_at = excluded.modified_at, seen_at = excluded.seen_at, present = 1, cloud_only = excluded.cloud_only, pinyin = excluded.pinyin`)
    this.db.transaction(() => {
      for (const row of rows) upsert.run({ ...row, pinyin: row.pinyin ?? pinyinSearchText(row.name), sourceId: source.id, now })
      this.db.prepare('UPDATE sources SET checked_at = ? WHERE id = ?').run(now, source.id)
    })()
  }

  async indexFile(source, absolute) {
    const stat = await fs.lstat(absolute)
    if (!stat.isFile()) return
    this.upsertRows(source, [fileRow(source.path, absolute, stat)])
  }

  async indexSubtree(source, absolute) {
    const stat = await fs.lstat(absolute)
    if (stat.isSymbolicLink()) throw new Error('不允许索引符号链接')
    if (stat.isFile()) { this.upsertRows(source, [fileRow(source.path, absolute, stat)]); return }
    if (!stat.isDirectory()) return
    const relative = path.relative(source.path, absolute)
    if (relative) this.upsertFolders(source, [{ path: relative, name: path.basename(absolute), modified_at: Math.trunc(stat.mtimeMs) }])
    const result = await scan(absolute, 'directory', String(stat.dev), new AbortController().signal, source.path)
    this.upsertRows(source, result.rows)
    this.upsertFolders(source, result.folders)
  }

  syncMovedIndex(sourceProjectId, sourceId, oldPath, targetProjectId, targetSourceId, newPath, isDirectory) {
    this.source(sourceProjectId, sourceId)
    this.source(targetProjectId, targetSourceId)
    const oldRelative = String(oldPath).replace(/\\/g, '/')
    const prefix = `${oldRelative}/`
    const newPrefix = `${newPath}/`
    this.db.transaction(() => {
      if (isDirectory) {
        this.db.prepare(`DELETE FROM assets WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))
          AND NOT (source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?)))`)
          .run(targetSourceId, newPath, newPath.length, newPath.length + 1, newPrefix, sourceId, oldRelative, oldRelative.length, oldRelative.length + 1, prefix)
        this.db.prepare(`UPDATE assets SET source_id = ?, path = ? || substr(path, ?)
          WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
          .run(targetSourceId, newPath, oldRelative.length + 1, sourceId, oldRelative, oldRelative.length, oldRelative.length + 1, prefix)
        this.db.prepare(`DELETE FROM folders WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))
          AND NOT (source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?)))`)
          .run(targetSourceId, newPath, newPath.length, newPath.length + 1, newPrefix, sourceId, oldRelative, oldRelative.length, oldRelative.length + 1, prefix)
        this.db.prepare(`UPDATE folders SET source_id = ?, path = ? || substr(path, ?),
          name = CASE WHEN path = ? THEN ? ELSE name END
          WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
          .run(targetSourceId, newPath, oldRelative.length + 1, oldRelative, path.basename(newPath), sourceId, oldRelative, oldRelative.length, oldRelative.length + 1, prefix)
      } else {
        this.db.prepare('DELETE FROM assets WHERE source_id = ? AND path = ? AND NOT (source_id = ? AND path = ?)')
          .run(targetSourceId, newPath, sourceId, oldRelative)
        this.db.prepare('UPDATE assets SET source_id = ?, path = ?, name = ? WHERE source_id = ? AND path = ?')
          .run(targetSourceId, newPath, path.basename(newPath), sourceId, oldRelative)
      }
    })()
  }

  removeIndexedPaths(projectId, sourceId, relativePath, isDirectory) {
    this.source(projectId, sourceId)
    const relative = String(relativePath).replace(/\\/g, '/')
    this.db.prepare(`DELETE FROM assets WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
      .run(sourceId, relative, relative.length, relative.length + 1, `${relative}/`)
    this.db.prepare(`DELETE FROM folders WHERE source_id = ? AND (path = ? OR (length(path) > ? AND substr(path, 1, ?) = ?))`)
      .run(sourceId, relative, relative.length, relative.length + 1, `${relative}/`)
  }

  async trashDirectoryFor(absolute) {
    const root = path.parse(absolute).root
    const [rootStat, homeStat] = await Promise.all([fs.stat(root), fs.stat(os.homedir())])
    const directory = rootStat.dev === homeStat.dev ? path.join(os.homedir(), '.Trash') : path.join(root, '.Trashes', String(process.getuid()))
    try {
      const stat = await fs.stat(directory)
      if (!stat.isDirectory()) throw new Error('当前磁盘没有可用的废纸篓')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await fs.mkdir(directory, { recursive: true })
    }
    return directory
  }

  async trashEntry(projectId, input) {
    const entry = await this.resolveMutableEntry(projectId, input.sourceId, input.path)
    const trashDirectory = await this.trashDirectoryFor(entry.absolute)
    const destination = await uniqueDestination(trashDirectory, path.basename(entry.absolute), entry.isDirectory)
    try {
      await fs.rename(entry.absolute, destination)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      await this.copyPath(entry, destination)
      await fs.rm(entry.absolute, { recursive: entry.isDirectory, force: false })
    }
    this.removeIndexedPaths(projectId, entry.source.id, entry.relativePath, entry.isDirectory)
    return { sourceId: entry.source.id, relativePath: entry.relativePath, name: path.basename(entry.absolute), trashedPath: destination }
  }

  async restoreTrashedEntry(projectId, input) {
    const source = this.source(projectId, input.sourceId)
    if (source.kind !== 'directory') throw new Error('单文件来源不支持恢复')
    const relative = String(input.path || '')
    if (!relative || relative === '.' || path.isAbsolute(relative)) throw new Error('恢复路径无效')
    const target = path.resolve(source.path, relative)
    if (!target.startsWith(source.path + path.sep)) throw new Error('恢复路径不在来源内')
    const targetParent = path.dirname(target)
    if (await fs.realpath(targetParent) !== targetParent) throw new Error('恢复路径包含符号链接，已拒绝')
    if (await exists(target)) throw new Error('原位置已经有同名文件，无法撤销')
    const trashDirectory = await this.trashDirectoryFor(source.path)
    if (path.dirname(input.trashedPath) !== trashDirectory || !(await exists(input.trashedPath))) throw new Error('废纸篓中的原件已不可用')
    const stat = await fs.lstat(input.trashedPath)
    if (stat.isSymbolicLink()) throw new Error('不允许恢复符号链接')
    try {
      await fs.rename(input.trashedPath, target)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      const restored = { absolute: input.trashedPath, isDirectory: stat.isDirectory() }
      await this.copyPath(restored, target)
      await fs.rm(input.trashedPath, { recursive: stat.isDirectory(), force: false })
    }
    try { await this.indexSubtree(source, target) } catch { /* 手动刷新会补齐 */ }
    return { sourceId: source.id, relativePath: relative, name: path.basename(target) }
  }

  async pullToLocal(projectId, input) {
    const source = this.source(projectId, input.sourceId)
    if (source.kind !== 'directory') throw new Error('单文件来源不支持下载到本地')
    const relative = String(input.path || '')
    let target = ''
    if (relative && relative !== '.') {
      if (path.isAbsolute(relative)) throw new Error('文件路径必须位于来源内')
      const candidate = path.resolve(source.path, relative)
      if (!candidate.startsWith(source.path + path.sep)) throw new Error('文件路径不在来源内')
      target = path.relative(source.path, candidate)
    }
    const rows = this.db.prepare('SELECT id, path FROM assets WHERE source_id = ? AND present = 1 AND cloud_only = 1').all(source.id)
      .filter(row => !target || row.path === target || row.path.startsWith(target + '/'))
    const markLocal = this.db.prepare('UPDATE assets SET cloud_only = 0 WHERE id = ?')
    let pulled = 0
    let failed = 0
    for (const row of rows) {
      const file = path.resolve(source.path, row.path)
      try {
        const handle = await fs.open(file, 'r')
        try { await handle.read(Buffer.alloc(1), 0, 1, 0) } finally { await handle.close() }
        markLocal.run(row.id)
        pulled += 1
      } catch {
        failed += 1
      }
    }
    return { pulled, failed, total: rows.length }
  }

  async copyEntry(projectId, input) {
    const sourceProjectId = input.sourceProjectId ? validId(input.sourceProjectId) : projectId
    const entry = await this.resolveMutableEntry(sourceProjectId, input.sourceId, input.path)
    const target = await this.resolveTargetDirectory(projectId, input.targetSourceId, input.targetPath)
    if (entry.isDirectory && (target.absolute === entry.absolute || target.absolute.startsWith(entry.absolute + path.sep))) throw new Error('不能复制到自身内部')
    const destination = await uniqueDestination(target.absolute, path.basename(entry.absolute), entry.isDirectory)
    await this.copyPath(entry, destination)
    try { await this.indexSubtree(target.source, destination) } catch { /* 手动刷新会补齐 */ }
    return { sourceId: target.source.id, relativePath: path.relative(target.source.path, destination), name: path.basename(destination), kind: entry.isDirectory ? 'folder' : 'file' }
  }

  async createFolder(projectId, input) {
    const target = await this.resolveTargetDirectory(projectId, input.sourceId, input.path)
    const destination = await uniqueDestination(target.absolute, '新建文件夹', true)
    await fs.mkdir(destination)
    const createdStat = await fs.lstat(destination)
    const relativePath = path.relative(target.source.path, destination)
    this.upsertFolders(target.source, [{ path: relativePath, name: path.basename(destination), modified_at: Math.trunc(createdStat.mtimeMs) }])
    return { sourceId: target.source.id, relativePath, name: path.basename(destination), kind: 'folder' }
  }

  async moveEntry(projectId, input) {
    const sourceProjectId = input.sourceProjectId ? validId(input.sourceProjectId) : projectId
    const entry = await this.resolveMutableEntry(sourceProjectId, input.sourceId, input.path)
    const target = await this.resolveTargetDirectory(projectId, input.targetSourceId, input.targetPath)
    if (entry.isDirectory && (target.absolute === entry.absolute || target.absolute.startsWith(entry.absolute + path.sep))) throw new Error('不能移动到自身内部')
    if (path.dirname(entry.absolute) === target.absolute) return { sourceId: target.source.id, relativePath: entry.relativePath, name: path.basename(entry.absolute), kind: entry.isDirectory ? 'folder' : 'file' }
    const destination = await uniqueDestination(target.absolute, path.basename(entry.absolute), entry.isDirectory)
    try {
      await fs.rename(entry.absolute, destination)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      await this.copyPath(entry, destination)
      await fs.rm(entry.absolute, { recursive: entry.isDirectory, force: false })
    }
    const relativePath = path.relative(target.source.path, destination)
    this.syncMovedIndex(sourceProjectId, entry.source.id, entry.relativePath, projectId, target.source.id, relativePath, entry.isDirectory)
    return { sourceId: target.source.id, relativePath, name: path.basename(destination), kind: entry.isDirectory ? 'folder' : 'file' }
  }

  async moveEntryExact(projectId, input) {
    const targetProjectId = input.targetProjectId ? validId(input.targetProjectId) : projectId
    const entry = await this.resolveMutableEntry(projectId, input.sourceId, input.path)
    const target = await this.resolveTargetDirectory(targetProjectId, input.targetSourceId, input.targetPath)
    const name = String(input.name || path.basename(entry.absolute)).trim()
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0') || path.basename(name) !== name) throw new Error('目标名称无效')
    if (entry.isDirectory && (target.absolute === entry.absolute || target.absolute.startsWith(entry.absolute + path.sep))) throw new Error('不能移动到自身内部')
    const destination = path.join(target.absolute, name)
    if (await exists(destination)) throw new Error('原位置已经有同名文件，无法撤销')
    try {
      await fs.rename(entry.absolute, destination)
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
      await this.copyPath(entry, destination)
      await fs.rm(entry.absolute, { recursive: entry.isDirectory, force: false })
    }
    const relativePath = path.relative(target.source.path, destination)
    this.syncMovedIndex(projectId, entry.source.id, entry.relativePath, targetProjectId, target.source.id, relativePath, entry.isDirectory)
    return { sourceId: target.source.id, relativePath, name, kind: entry.isDirectory ? 'folder' : 'file' }
  }

  async renameEntry(projectId, input) {
    const entry = await this.resolveMutableEntry(projectId, input.sourceId, input.path)
    const name = String(input.newName || '').trim()
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0') || path.basename(name) !== name) throw new Error('名称不能包含路径分隔符')
    if (name === path.basename(entry.absolute)) return { sourceId: entry.source.id, relativePath: entry.relativePath, name, kind: entry.isDirectory ? 'folder' : 'file' }
    const destination = path.join(path.dirname(entry.absolute), name)
    const currentName = path.basename(entry.absolute)
    const siblings = await fs.readdir(path.dirname(entry.absolute))
    const conflict = siblings.find(item => item.toLowerCase() === name.toLowerCase() && item !== currentName)
    if (conflict) throw new Error('同名文件或文件夹已经存在')
    await fs.rename(entry.absolute, destination)
    const relativePath = path.relative(entry.source.path, destination)
    this.syncMovedIndex(projectId, entry.source.id, entry.relativePath, projectId, entry.source.id, relativePath, entry.isDirectory)
    return { sourceId: entry.source.id, relativePath, name, kind: entry.isDirectory ? 'folder' : 'file' }
  }

  async compressEntry(projectId, input) {
    const entry = await this.resolveMutableEntry(projectId, input.sourceId, input.path)
    const destination = await uniqueDestination(path.dirname(entry.absolute), `${path.basename(entry.absolute)}.zip`, false)
    try {
      await execFileAsync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', entry.absolute, destination], { maxBuffer: 1024 * 1024 })
    } catch (error) {
      await fs.rm(destination, { force: true }).catch(() => {})
      throw new Error(`压缩失败：${String(error.stderr || error.message).trim()}`)
    }
    try { await this.indexFile(entry.source, destination) } catch { /* 手动刷新会补齐 */ }
    return { sourceId: entry.source.id, relativePath: path.relative(entry.source.path, destination), name: path.basename(destination), kind: 'output' }
  }

  async resolveFilePath(projectId, value, baseDir = '') {
    const href = String(value || '').trim()
    if (!href || href.includes('\0')) throw new Error('无效的文件链接')
    let target
    try {
      target = href.startsWith('file://') ? fileURLToPath(href) : decodeURIComponent(href.split('#')[0].split('?')[0])
    } catch {
      throw new Error('无效的文件链接')
    }
    target = path.resolve(path.isAbsolute(target) ? target : path.join(baseDir, target))
    let realTarget
    try { realTarget = await fs.realpath(target) } catch { throw new Error('这个文件不在项目已关联的目录中') }
    const stat = await fs.lstat(realTarget)
    if (!stat.isFile()) throw new Error('这个文件不在项目已关联的目录中')
    const sources = this.db.prepare('SELECT * FROM sources WHERE project_id = ? ORDER BY length(path) DESC').all(validId(projectId))
    for (const source of sources) {
      let root
      try { root = await fs.realpath(source.path) } catch { continue }
      const relative = path.relative(root, realTarget)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
      let file = this.db.prepare('SELECT id, path, name, kind FROM assets WHERE source_id = ? AND path = ?').get(source.id, relative)
      if (!file) {
        await this.indexFile(source, realTarget)
        file = this.db.prepare('SELECT id, path, name, kind FROM assets WHERE source_id = ? AND path = ?').get(source.id, relative)
      }
      if (file) return { type: 'asset', assetId: file.id, name: file.name, kind: file.kind, path: file.path, absolute: realTarget }
    }
    throw new Error('这个文件不在项目已关联的目录中')
  }

  async resolveAsset(projectId, assetId) {
    const file = this.db.prepare(`SELECT a.*, s.path AS source_path, s.kind AS source_kind
      FROM assets a JOIN sources s ON s.id = a.source_id WHERE a.id = ? AND s.project_id = ?`).get(validId(assetId), validId(projectId))
    if (!file) throw new Error('未找到该文件引用')
    const source = this.source(projectId, file.source_id)
    let rootStat
    try {
      const inspected = await deadline(inspectRoot(source.path, source.kind, source.device), 2200)
      rootStat = inspected.stat
    } catch (error) {
      const state = await this.recordFailure(source, error)
      throw new Error(state === 'partial' ? '来源响应超时，请稍后重试' : state === 'available' ? '找不到已关联的原件' : '来源不可访问，请重连或刷新索引')
    }
    const device = String(rootStat.dev)
    if (source.device !== device) this.db.prepare('UPDATE sources SET device = ? WHERE id = ? AND path = ?').run(device, source.id, source.path)
    const candidate = source.kind === 'file' ? source.path : path.resolve(source.path, file.path)
    if (source.kind === 'directory' && !candidate.startsWith(source.path + path.sep)) throw new Error('原件不在已挂接的位置内')
    try {
      const realPath = await deadline(fs.realpath(candidate), 2200)
      const stat = await deadline(fs.lstat(candidate), 2200)
      if (realPath !== candidate || !stat.isFile()) throw new Error('原件路径变更，请刷新索引')
      return { path: realPath, name: path.basename(realPath) }
    } catch (error) {
      if (error.code === 'ENOENT') this.db.prepare('UPDATE assets SET present = 0 WHERE id = ?').run(file.id)
      throw new Error('找不到可访问的原件，请检查目录或刷新索引')
    }
  }

  resolveFolderForSize(projectId, sourceId, relativePath = '') {
    const source = this.source(projectId, sourceId)
    if (source.kind !== 'directory') throw new Error('这个来源不是文件夹')
    const relative = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const folder = relative ? path.resolve(source.path, relative) : source.path
    if (folder !== source.path && !folder.startsWith(source.path + path.sep)) throw new Error('文件夹不在来源内')
    return { source, relative, folder }
  }

  rememberFolderSize(folder, signature, result) {
    this.folderSizes.delete(folder)
    this.folderSizes.set(folder, { signature, result })
    while (this.folderSizes.size > FOLDER_SIZE_CACHE_LIMIT) {
      const oldest = this.folderSizes.keys().next().value
      this.folderSizes.delete(oldest)
    }
  }

  async measureFolder(folder) {
    let stat
    try { stat = await fs.lstat(folder) } catch { throw new Error('文件夹不存在') }
    if (!stat.isDirectory()) throw new Error('这不是一个文件夹')
    const signature = `${stat.mtimeMs}:${stat.size}:${stat.ino}`
    const cached = this.folderSizes.get(folder)
    if (cached && cached.signature === signature) {
      this.folderSizes.delete(folder)
      this.folderSizes.set(folder, cached)
      return { ...cached.result, cached: true }
    }
    const running = this.sizeTasks.get(folder)
    if (running) return running
    const controller = new AbortController()
    this.sizeControllers.set(folder, controller)
    const job = (async () => {
      const result = await walkFolderSize(folder, controller.signal)
      if (!result) throw Object.assign(new Error('已取消计算'), { cancelled: true })
      try {
        const after = await fs.lstat(folder)
        if (after.mtimeMs === stat.mtimeMs) this.rememberFolderSize(folder, signature, result)
      } catch { /* moved while measuring: skip cache */ }
      return { ...result, cached: false }
    })().finally(() => {
      if (this.sizeTasks.get(folder) === job) this.sizeTasks.delete(folder)
      if (this.sizeControllers.get(folder) === controller) this.sizeControllers.delete(folder)
    })
    this.sizeTasks.set(folder, job)
    return job
  }

  async folderSize(projectId, sourceId, relativePath = '') {
    const { source, relative, folder } = this.resolveFolderForSize(projectId, sourceId, relativePath)
    return { ...(await this.measureFolder(folder)), sourceId: source.id, path: relative }
  }

  async localFolderSize(target) {
    const folder = path.resolve(String(target || ''))
    return { ...(await this.measureFolder(folder)), path: folder }
  }

  cancelFolderSizes(projectId, sourceId, relativePath = '') {
    try {
      const { folder } = this.resolveFolderForSize(projectId, sourceId, relativePath)
      this.sizeControllers.get(folder)?.abort()
    } catch { /* invalid target: nothing to cancel */ }
    return true
  }
}

module.exports = { AssetService }
