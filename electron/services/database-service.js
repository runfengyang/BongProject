const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')
const assetQuery = require('../shared/asset-query.mjs')

const PROJECT_STATUSES = ['探索中', '未开始', '进行中', '已暂停', '已完成']
const FILE_KINDS = ['paper', 'data', 'code', 'output', 'other']
const PAGE_SIZE = 80
const PULSE_DAYS = 14
const DAY = 86400000
const { ASSET_STATE, searchAssetsWithDb } = require('./asset-search')
const assetCollator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })
const ASSET_TYPE_LABELS = {
  pdf: 'PDF', md: 'Markdown', markdown: 'Markdown', qmd: 'Markdown', rmd: 'Markdown', tex: 'LaTeX', bib: 'BibTeX', txt: '文本', rtf: 'RTF',
  doc: 'Word', docx: 'Word', odt: 'OpenDocument', pages: 'Pages', csv: 'CSV', tsv: 'TSV', parquet: 'Parquet', feather: 'Feather', dta: 'Stata 数据',
  sav: 'SPSS 数据', rds: 'R 数据', xls: 'Excel', xlsx: 'Excel', numbers: 'Numbers', json: 'JSON', jsonl: 'JSON Lines', yaml: 'YAML', yml: 'YAML',
  toml: 'TOML', xml: 'XML', html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'SCSS', py: 'Python', ipynb: 'Jupyter Notebook', r: 'R', do: 'Stata 脚本',
  m: 'MATLAB', jl: 'Julia', c: 'C', h: 'C 头文件', cpp: 'C++', rs: 'Rust', js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  sql: 'SQL', sh: 'Shell 脚本', png: 'PNG 图片', jpg: 'JPEG 图片', jpeg: 'JPEG 图片', gif: 'GIF 图片', webp: 'Web 图片', tif: 'TIFF 图片', tiff: 'TIFF 图片',
  svg: 'SVG 图片', eps: 'EPS 图片', ppt: 'PowerPoint', pptx: 'PowerPoint', key: 'Keynote', mp4: '视频', mov: '视频', webm: '视频', zip: 'ZIP 压缩包',
  tar: 'TAR 压缩包', gz: 'GZ 压缩包', db: '数据库', sqlite: '数据库', sqlite3: '数据库', h5: 'HDF5', mat: 'MAT 数据'
}
const FILE_KIND_LABELS = { paper: '文稿', data: '数据', code: '代码', output: '产出', other: '文件' }
function assetTypeLabel(file) {
  const name = String(file?.name || '')
  const index = name.lastIndexOf('.')
  const extension = index > 0 ? name.slice(index + 1).toLowerCase() : ''
  if (extension && ASSET_TYPE_LABELS[extension]) return ASSET_TYPE_LABELS[extension]
  return FILE_KIND_LABELS[file?.kind] || '文件'
}
function normalizeRelativePath(value) {
  const raw = String(value || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!raw) return ''
  const segments = raw.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) throw new Error('无效的文件夹路径')
  return segments.join('/')
}
// '/' (0x2f) 的下一个字符是 '0' (0x30)，用 BINARY 范围比较即可走 (source_id, path) 索引，
// 避免在百万级索引表上用 substr() 做全表扫描。
function subtreeRangeCondition(column, relative) {
  if (!relative) return { sql: '1 = 1', params: [] }
  const prefix = `${relative}/`
  const upper = `${relative}0`
  return {
    sql: `(${column} >= ? AND ${column} < ?)`,
    params: [prefix, upper]
  }
}
function sortDirectoryRows(rows, sortKey = 'name', sortDirection = 'asc') {
  const factor = sortDirection === 'desc' ? -1 : 1
  const items = rows.map((row, index) => {
    const value = row.type === 'folder'
      ? sortKey === 'modified' ? (Number(row.modified_at) || 0) : sortKey === 'size' ? 0 : sortKey === 'kind' ? '文件夹' : row.name
      : sortKey === 'size' ? row.file.size : sortKey === 'modified' ? row.file.modified_at : sortKey === 'kind' ? assetTypeLabel(row.file) : row.name
    return { row, index, value, name: row.name }
  })
  items.sort((left, right) => {
    const compared = typeof left.value === 'number' && typeof right.value === 'number'
      ? left.value - right.value
      : assetCollator.compare(String(left.value), String(right.value))
    if (compared) return compared * factor
    const byName = assetCollator.compare(left.name, right.name)
    return byName || left.index - right.index
  })
  return items.map(item => item.row)
}
function sliceQueryRows(rows, options = {}) {
  const sorted = sortDirectoryRows(rows, options.sortKey || 'name', options.sortDirection === 'desc' ? 'desc' : 'asc')
  const total = sorted.length
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(total, Math.floor(options.limit)) : total
  return { rows: sorted.slice(0, limit), total }
}

const localDayStart = value => {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function validId(value) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('无效的记录 ID')
  return value
}

function normalizeWorkbenchUrl(input) {
  const value = String(input || '').trim()
  if (!value || value.length > 4096) throw new Error('无效的网页地址')
  const scheme = value.match(/^[a-z][a-z\d+.-]*:/i)
  const hostPort = scheme && /^\d/.test(value.slice(scheme[0].length))
  const url = new URL(scheme && !hostPort ? value : `https://${value}`)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('不支持此网页链接')
  return url.href
}

function normalizeWorkbenchHistory(input) {
  if (!Array.isArray(input)) return []
  const entries = input.flatMap(entry => {
    try {
      return [{
        url: normalizeWorkbenchUrl(entry?.url),
        title: String(entry.title || '').slice(0, 300),
        lastVisitedAt: Math.max(0, Math.floor(Number(entry.lastVisitedAt) || 0)),
        visitCount: Math.max(1, Math.min(1000000, Math.floor(Number(entry.visitCount) || 1)))
      }]
    } catch { return [] }
  }).sort((left, right) => right.lastVisitedAt - left.lastVisitedAt)
  const seen = new Map()
  for (const entry of entries) {
    const previous = seen.get(entry.url)
    if (previous) previous.visitCount = Math.min(1000000, previous.visitCount + entry.visitCount)
    else seen.set(entry.url, { ...entry, title: entry.title || new URL(entry.url).hostname })
  }
  return [...seen.values()].sort((left, right) => right.lastVisitedAt - left.lastVisitedAt).slice(0, 200)
}

function directRangeCondition(column, relative) {
  const prefix = `${relative}/`
  return {
    sql: `(${column} >= ? AND ${column} < ? AND instr(substr(${column}, ?), '/') = 0)`,
    params: [prefix, `${relative}0`, prefix.length + 1]
  }
}

// 当前文件夹的直接子项（不含子文件夹）。子目录用 (source_id, path) 索引的范围扫描，
// 根目录只做覆盖索引扫描拿 id 再回表，避免百万级来源的 substr 全表扫描。
function directChildrenQuery(db, source, relative) {
  if (!relative) {
    const ids = db.prepare("SELECT id FROM assets WHERE source_id = ? AND instr(path, '/') = 0").all(source.id).map(row => row.id)
    const files = []
    for (let index = 0; index < ids.length; index += 500) {
      const chunk = ids.slice(index, index + 500)
      files.push(...db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
        FROM assets a JOIN sources s ON s.id = a.source_id
        WHERE a.id IN (${chunk.map(() => '?').join(',')}) AND (a.present = 1 OR s.kind = 'file')`).all(...chunk))
    }
    files.sort((a, b) => {
      const left = String(a.path || '').toLowerCase()
      const right = String(b.path || '').toLowerCase()
      return left < right ? -1 : left > right ? 1 : a.id - b.id
    })
    const folders = db.prepare("SELECT * FROM folders WHERE source_id = ? AND present = 1 AND instr(path, '/') = 0 ORDER BY path COLLATE NOCASE").all(source.id)
    return { files, folders }
  }
  const fileCondition = directRangeCondition('a.path', relative)
  const folderCondition = directRangeCondition('path', relative)
  const files = db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
    FROM assets a JOIN sources s ON s.id = a.source_id
    WHERE a.source_id = ? AND (a.present = 1 OR s.kind = 'file') AND ${fileCondition.sql}
    ORDER BY a.path COLLATE NOCASE, a.id`).all(source.id, ...fileCondition.params)
  const folders = db.prepare(`SELECT * FROM folders
    WHERE source_id = ? AND present = 1 AND ${folderCondition.sql}
    ORDER BY path COLLATE NOCASE`).all(source.id, ...folderCondition.params)
  return { files, folders }
}

class DatabaseService {
  constructor(dbPath) {
    this.dbPath = dbPath
    this.db = new Database(dbPath)
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('journal_mode = WAL')
    this.watchListeners = new Set()
    this.watchTimer = null
    this.lastDataVersion = null
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK(status IN ('探索中', '未开始', '进行中', '已暂停', '已完成')),
        priority TEXT NOT NULL DEFAULT '中',
        start_date TEXT,
        due_date TEXT,
        overview TEXT NOT NULL DEFAULT '',
        progress TEXT NOT NULL DEFAULT '',
        bongmaster_id INTEGER UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('directory', 'file')),
        device TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'partial' CHECK(state IN ('available', 'offline', 'partial')),
        issue TEXT NOT NULL DEFAULT '',
        checked_at INTEGER,
        scan_at INTEGER,
        UNIQUE (project_id, path)
      );
      CREATE TABLE IF NOT EXISTS assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('paper', 'data', 'code', 'output', 'other')),
        size INTEGER NOT NULL,
        modified_at INTEGER NOT NULL,
        seen_at INTEGER NOT NULL,
        present INTEGER NOT NULL DEFAULT 1,
        cloud_only INTEGER NOT NULL DEFAULT 0,
        UNIQUE (source_id, path)
      );
      CREATE TABLE IF NOT EXISTS folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        modified_at INTEGER NOT NULL DEFAULT 0,
        seen_at INTEGER NOT NULL,
        present INTEGER NOT NULL DEFAULT 1,
        UNIQUE (source_id, path)
      );
      CREATE TABLE IF NOT EXISTS literature_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (project_id, name)
      );
      CREATE TABLE IF NOT EXISTS literature_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        authors TEXT NOT NULL DEFAULT '',
        year INTEGER,
        journal TEXT NOT NULL DEFAULT '',
        doi TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        abstract TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        attachment_path TEXT NOT NULL DEFAULT '',
        attachment_name TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS literature_item_collections (
        item_id INTEGER NOT NULL REFERENCES literature_items(id) ON DELETE CASCADE,
        collection_id INTEGER NOT NULL REFERENCES literature_collections(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, collection_id)
      );
      CREATE TABLE IF NOT EXISTS literature_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        item_id INTEGER NOT NULL REFERENCES literature_items(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        UNIQUE (item_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_literature_attachments_item ON literature_attachments(item_id, deleted_at);
      CREATE TABLE IF NOT EXISTS pdf_marks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        page INTEGER NOT NULL,
        offset REAL NOT NULL DEFAULT 0,
        text TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'yellow',
        rects_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_pdf_marks_file ON pdf_marks(project_id, path, deleted_at);
      INSERT INTO literature_attachments (project_id, item_id, path, name, created_at, updated_at)
        SELECT project_id, id, attachment_path, attachment_name, created_at, updated_at
        FROM literature_items
        WHERE attachment_path <> ''
          AND NOT EXISTS (
            SELECT 1 FROM literature_attachments la
            WHERE la.item_id = literature_items.id AND la.path = literature_items.attachment_path AND la.deleted_at IS NULL
          );
      CREATE TABLE IF NOT EXISTS project_workspaces (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        files_json TEXT NOT NULL DEFAULT '[]',
        layout_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TEXT,
        uuid TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_local_notes_project ON local_notes(project_id, updated_at);
      CREATE TABLE IF NOT EXISTS local_note_categories (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (project_id, name)
      );
      CREATE TABLE IF NOT EXISTS hub_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at TEXT,
        uuid TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_hub_notes_updated ON hub_notes(updated_at);
      CREATE TABLE IF NOT EXISTS hub_note_categories (
        name TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS hub_apple_note_links (
        note_id INTEGER PRIMARY KEY REFERENCES hub_notes(id) ON DELETE CASCADE,
        apple_note_id TEXT NOT NULL,
        apple_note_title TEXT,
        last_synced_at DATETIME,
        last_synced_hash TEXT,
        last_synced_apple_hash TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS hub_literature_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        deleted_at TEXT,
        UNIQUE (project_id, name)
      );
      CREATE TABLE IF NOT EXISTS hub_literature_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        authors TEXT NOT NULL DEFAULT '',
        year INTEGER,
        journal TEXT NOT NULL DEFAULT '',
        doi TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        abstract TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        attachment_path TEXT NOT NULL DEFAULT '',
        attachment_name TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_hub_literature_items_project ON hub_literature_items(project_id, deleted_at);
      CREATE TABLE IF NOT EXISTS hub_literature_item_collections (
        item_id INTEGER NOT NULL REFERENCES hub_literature_items(id) ON DELETE CASCADE,
        collection_id INTEGER NOT NULL REFERENCES hub_literature_collections(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, collection_id)
      );
      CREATE TABLE IF NOT EXISTS hub_literature_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL DEFAULT 0,
        item_id INTEGER NOT NULL REFERENCES hub_literature_items(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        UNIQUE (item_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_hub_literature_attachments_item ON hub_literature_attachments(item_id, deleted_at);
      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        link_mode TEXT NOT NULL DEFAULT '',
        parent_id TEXT,
        agent_kind TEXT NOT NULL DEFAULT 'main',
        agent_name TEXT NOT NULL DEFAULT '',
        started_at INTEGER,
        updated_at INTEGER,
        message_count INTEGER NOT NULL DEFAULT 0,
        file_path TEXT NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        file_mtime INTEGER NOT NULL DEFAULT 0,
        indexed_at INTEGER NOT NULL,
        parser_version INTEGER NOT NULL DEFAULT 0,
        custom_title TEXT NOT NULL DEFAULT '',
        emoji TEXT NOT NULL DEFAULT '',
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        is_hub INTEGER NOT NULL DEFAULT 0,
        sync_meta TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        created_at INTEGER,
        tool_name TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE(session_id, seq)
      );
      CREATE TABLE IF NOT EXISTS token_usage (
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, day, model)
      );
      CREATE TABLE IF NOT EXISTS token_usage_import (
        source TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        project_id INTEGER,
        day TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source, source_session_id, model)
      );
      CREATE INDEX IF NOT EXISTS idx_chat_sessions_project ON chat_sessions(project_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, seq);
      CREATE INDEX IF NOT EXISTS idx_token_usage_session ON token_usage(session_id);
      CREATE INDEX IF NOT EXISTS idx_token_usage_import_project ON token_usage_import(project_id, day);
      CREATE TABLE IF NOT EXISTS token_monitor_days (
        day TEXT PRIMARY KEY,
        active_ms INTEGER NOT NULL DEFAULT 0,
        observations_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS token_monitor_daily (
        day TEXT NOT NULL,
        client TEXT NOT NULL,
        model TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        components_available INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, client, model)
      );
      CREATE INDEX IF NOT EXISTS idx_token_monitor_daily_day ON token_monitor_daily(day);
      CREATE TABLE IF NOT EXISTS token_monitor_sessions (
        session_key TEXT PRIMARY KEY,
        client TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL DEFAULT '',
        captured_at TEXT NOT NULL DEFAULT '',
        day TEXT NOT NULL DEFAULT '',
        month TEXT NOT NULL DEFAULT '',
        last_used_at TEXT NOT NULL DEFAULT '',
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        project_label TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 0,
        entry_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_token_monitor_sessions_day ON token_monitor_sessions(day);
      CREATE TABLE IF NOT EXISTS token_monitor_spend (
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        currency TEXT NOT NULL,
        day TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (provider, account_key, currency, day)
      );
      CREATE INDEX IF NOT EXISTS idx_assets_source_present_modified_id ON assets(source_id, present, modified_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_assets_present_modified ON assets(present, modified_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sources_project ON sources(project_id, state);
    `)
    const projectColumns = new Set(this.db.prepare('PRAGMA table_info(projects)').all().map(column => column.name))
    for (const [name, definition] of [
      ['priority', "TEXT NOT NULL DEFAULT '中'"],
      ['start_date', 'TEXT'],
      ['due_date', 'TEXT'],
      ['overview', "TEXT NOT NULL DEFAULT ''"],
      ['progress', "TEXT NOT NULL DEFAULT ''"],
      ['explore_state', "TEXT NOT NULL DEFAULT ''"],
      ['explore_reason', "TEXT NOT NULL DEFAULT ''"],
      ['explore_started_at', 'INTEGER'],
      ['explore_closed_at', 'INTEGER'],
      ['focus', 'INTEGER NOT NULL DEFAULT 0']
    ]) {
      if (!projectColumns.has(name)) this.db.exec(`ALTER TABLE projects ADD COLUMN ${name} ${definition}`)
    }
    this.db.exec("UPDATE projects SET priority = COALESCE(priority, '中'), overview = COALESCE(overview, ''), progress = COALESCE(progress, '') WHERE priority IS NULL OR overview IS NULL OR progress IS NULL")
    this.db.exec("UPDATE projects SET explore_state = 'exploring', explore_started_at = COALESCE(explore_started_at, created_at) WHERE status = '探索中' AND explore_state = ''")
    const projectsSql = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()?.sql || ''
    if (!projectsSql.includes("'探索中'")) {
      this.db.pragma('foreign_keys = OFF')
      try {
        this.db.exec(`
          BEGIN;
          CREATE TABLE projects_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL CHECK(status IN ('探索中', '未开始', '进行中', '已暂停', '已完成')),
            bongmaster_id INTEGER UNIQUE,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            priority TEXT NOT NULL DEFAULT '中',
            start_date TEXT,
            due_date TEXT,
            overview TEXT NOT NULL DEFAULT '',
            progress TEXT NOT NULL DEFAULT ''
          );
          INSERT INTO projects_new (id, name, description, status, bongmaster_id, created_at, updated_at, priority, start_date, due_date, overview, progress)
            SELECT id, name, description, status, bongmaster_id, created_at, updated_at, priority, start_date, due_date, overview, progress FROM projects;
          DROP TABLE projects;
          ALTER TABLE projects_new RENAME TO projects;
          COMMIT;
        `)
      } catch (failure) {
        try { this.db.exec('ROLLBACK') } catch { /* keep the original error */ }
        this.db.pragma('foreign_keys = ON')
        throw failure
      }
      this.db.pragma('foreign_keys = ON')
    }
    for (const table of ['literature_collections', 'literature_items']) {
      const columns = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name))
      if (!columns.has('deleted_at')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`)
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_literature_project ON literature_items(project_id, deleted_at)')
    this.db.exec('DROP INDEX IF EXISTS idx_assets_source_present_modified')
    const chatColumns = new Set(this.db.prepare('PRAGMA table_info(chat_sessions)').all().map(column => column.name))
    for (const [name, definition] of [
      ['parent_id', 'TEXT'],
      ['agent_kind', "TEXT NOT NULL DEFAULT 'main'"],
      ['agent_name', "TEXT NOT NULL DEFAULT ''"],
      ['parser_version', 'INTEGER NOT NULL DEFAULT 0'],
      ['custom_title', "TEXT NOT NULL DEFAULT ''"],
      ['emoji', "TEXT NOT NULL DEFAULT ''"],
      ['is_pinned', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_archived', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_hub', 'INTEGER NOT NULL DEFAULT 0'],
      ['sync_meta', "TEXT NOT NULL DEFAULT ''"]
    ]) {
      if (!chatColumns.has(name)) this.db.exec(`ALTER TABLE chat_sessions ADD COLUMN ${name} ${definition}`)
    }
    const chatMessageColumns = new Set(this.db.prepare('PRAGMA table_info(chat_messages)').all().map(column => column.name))
    if (!chatMessageColumns.has('metadata_json')) this.db.exec("ALTER TABLE chat_messages ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'")
    const assetColumns = new Set(this.db.prepare('PRAGMA table_info(assets)').all().map(column => column.name))
    if (!assetColumns.has('cloud_only')) this.db.exec('ALTER TABLE assets ADD COLUMN cloud_only INTEGER NOT NULL DEFAULT 0')
    if (!assetColumns.has('pinyin')) this.db.exec('ALTER TABLE assets ADD COLUMN pinyin TEXT')
    const folderColumns = new Set(this.db.prepare('PRAGMA table_info(folders)').all().map(column => column.name))
    if (!folderColumns.has('modified_at')) this.db.exec('ALTER TABLE folders ADD COLUMN modified_at INTEGER NOT NULL DEFAULT 0')
    if (!folderColumns.has('pinyin')) this.db.exec('ALTER TABLE folders ADD COLUMN pinyin TEXT')
    const workbenchColumns = new Set(this.db.prepare('PRAGMA table_info(project_workspaces)').all().map(column => column.name))
    for (const [name, definition] of [
      ['active_key', "TEXT NOT NULL DEFAULT ''"],
      ['history_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['cursor', 'INTEGER NOT NULL DEFAULT -1'],
      ['bookmarks_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['web_history_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['scroll_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['bookmark_folders_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['bookmark_layout_json', "TEXT NOT NULL DEFAULT '{}'"]
    ]) {
      if (!workbenchColumns.has(name)) this.db.exec(`ALTER TABLE project_workspaces ADD COLUMN ${name} ${definition}`)
    }
  }

  dataVersion() {
    return this.db.pragma('data_version', { simple: true })
  }

  watch(callback) {
    this.watchListeners.add(callback)
    if (!this.watchTimer) {
      this.watchTimer = setInterval(() => {
        try {
          const version = this.dataVersion()
          if (this.lastDataVersion === null) this.lastDataVersion = version
          else if (version !== this.lastDataVersion) {
            this.lastDataVersion = version
            for (const listener of this.watchListeners) listener()
          }
        } catch { /* 数据库关闭后停止通知 */ }
      }, 800)
      this.watchTimer.unref?.()
    }
    return () => {
      this.watchListeners.delete(callback)
      if (!this.watchListeners.size && this.watchTimer) {
        clearInterval(this.watchTimer)
        this.watchTimer = null
        this.lastDataVersion = null
      }
    }
  }

  hubWorkbenchPath() {
    const dbPath = String(this.db?.name || '')
    if (!dbPath || dbPath === ':memory:' || !path.isAbsolute(dbPath)) return null
    return path.join(path.dirname(dbPath), 'hub-ai', 'workbench.json')
  }

  getWorkbench(projectId) {
    if (Number(projectId) === 0) {
      const file = this.hubWorkbenchPath()
      if (!file) return this.normalizeWorkbenchState({})
      try { return this.normalizeWorkbenchState(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return this.normalizeWorkbenchState({}) }
    }
    this.getProject(projectId)
    const row = this.db.prepare(`SELECT files_json, active_key, history_json, cursor, bookmarks_json, bookmark_folders_json, bookmark_layout_json, web_history_json, scroll_json
      FROM project_workspaces WHERE project_id = ?`).get(projectId)
    if (!row) return this.normalizeWorkbenchState({})
    const parse = (value, fallback) => { try { return JSON.parse(value) } catch { return fallback } }
    return this.normalizeWorkbenchState({
      files: parse(row.files_json, []),
      active: row.active_key,
      history: parse(row.history_json, []),
      cursor: row.cursor,
      bookmarks: parse(row.bookmarks_json, []),
      bookmarkFolders: parse(row.bookmark_folders_json, []),
      importedChromeUrls: parse(row.bookmark_layout_json, {})?.importedUrls || [],
      webHistory: parse(row.web_history_json, []),
      scroll: parse(row.scroll_json, {})
    })
  }

  normalizeWorkbenchFiles(files, limit = 24) {
    if (!Array.isArray(files)) return []
    const seen = new Set()
    return files.flatMap(file => {
      if (file?.type === 'web') {
        try {
          const key = String(file.key || '')
          const url = normalizeWorkbenchUrl(file.url)
          if (!key.startsWith('web:') || key.length > 4500 || seen.has(key)) return []
          seen.add(key)
          return [{ type: 'web', key, name: String(file.name || new URL(url).hostname).slice(0, 300), kind: 'web', url }]
        } catch { return [] }
      }
      if (file?.type === 'blank') {
        const key = String(file.key || '')
        if (!key.startsWith('blank:') || seen.has(key)) return []
        seen.add(key)
        return [{ type: 'blank', key, name: '新标签页', kind: 'blank', path: '' }]
      }
      if (file?.type === 'local' || file?.type === 'dir') {
        const target = String(file.path || '')
        if (!target || !path.isAbsolute(target)) return []
        const key = `${file.type}:${target}`
        if (seen.has(key)) return []
        seen.add(key)
        const isDir = file.type === 'dir'
        return [{
          type: file.type, key,
          name: String(file.name || path.basename(target) || (isDir ? '文件夹' : '文件')).slice(0, 300),
          kind: isDir ? 'folder' : String(file.kind || 'other').slice(0, 20),
          path: target.slice(0, 2000)
        }]
      }
      if (!file || !['asset', 'literature'].includes(file.type)) return []
      const idField = file.type === 'asset' ? 'assetId' : 'itemId'
      const id = Number(file[idField])
      if (!Number.isSafeInteger(id) || id <= 0) return []
      const attachmentId = file.type === 'literature' ? Number(file.attachmentId) || 0 : 0
      const key = file.type === 'asset' ? `asset:${id}` : `literature:${id}:${attachmentId}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{ type: file.type, [idField]: id, ...(file.type === 'literature' ? { attachmentId } : {}), key, name: String(file.name || '').slice(0, 300), kind: String(file.kind || 'other').slice(0, 20), path: String(file.path || '').slice(0, 2000) }]
    }).slice(0, limit)
  }

  normalizeWorkbenchState(input = {}) {
    const files = this.normalizeWorkbenchFiles(input.files)
    const openKeys = new Set(files.map(file => file.key))
    const rawFolders = (Array.isArray(input.bookmarkFolders) ? input.bookmarkFolders : [])
      .map(folder => ({
        id: String(folder?.id || '').trim().slice(0, 80),
        name: String(folder?.name || '').trim().slice(0, 120),
        parentId: String(folder?.parentId || '').trim().slice(0, 80)
      }))
      .filter(folder => folder.id && folder.name)
      .filter((folder, index, list) => list.findIndex(item => item.id === folder.id) === index)
      .slice(0, 80)
    const folderIds = new Set(rawFolders.map(folder => folder.id))
    const parentIds = new Map(rawFolders.map(folder => [folder.id, folder.parentId]))
    const bookmarkFolders = rawFolders.map(folder => {
      const direct = folderIds.has(folder.parentId) && folder.parentId !== folder.id ? folder.parentId : ''
      if (!direct) return { id: folder.id, name: folder.name }
      let cursor = direct
      let steps = 0
      while (cursor && steps < rawFolders.length + 1) {
        if (cursor === folder.id) return { id: folder.id, name: folder.name }
        cursor = folderIds.has(parentIds.get(cursor)) ? parentIds.get(cursor) : ''
        steps += 1
      }
      return { id: folder.id, name: folder.name, parentId: direct }
    })
    const folderByKey = new Map()
    for (const item of Array.isArray(input.bookmarks) ? input.bookmarks : []) {
      const key = String(item?.key || '')
      const folderId = String(item?.folderId || '')
      if (key && folderIds.has(folderId)) folderByKey.set(key, folderId)
    }
    const bookmarks = this.normalizeWorkbenchFiles(input.bookmarks, 600)
      .map(item => (folderByKey.has(item.key) ? { ...item, folderId: folderByKey.get(item.key) } : item))
    const importedChromeUrls = (Array.isArray(input.importedChromeUrls) ? input.importedChromeUrls : [])
      .map(item => String(item || '').slice(0, 2000)).filter(Boolean).slice(0, 6000)
    const webHistory = normalizeWorkbenchHistory(input.webHistory)
    const active = openKeys.has(String(input.active || '')) ? String(input.active) : (files[0]?.key || '')
    let history = Array.isArray(input.history)
      ? input.history.map(String).filter(key => openKeys.has(key))
      : []
    history = history.filter((key, index) => index === 0 || key !== history[index - 1])
    if (active && history[history.length - 1] !== active) history.push(active)
    let cursor = Number.isInteger(Number(input.cursor)) ? Number(input.cursor) : history.length - 1
    cursor = history.length ? Math.max(0, Math.min(history.length - 1, cursor)) : -1
    if (active && history[cursor] !== active) {
      const index = history.lastIndexOf(active)
      cursor = index >= 0 ? index : history.length - 1
    }
    const scroll = {}
    if (input.scroll && typeof input.scroll === 'object') {
      for (const [key, value] of Object.entries(input.scroll)) {
        if (openKeys.has(key) && Number.isFinite(Number(value))) scroll[key] = Math.max(0, Number(value))
      }
    }
    return { files, active, history, cursor, bookmarks, bookmarkFolders, importedChromeUrls, webHistory, scroll }
  }

  saveWorkbench(projectId, input) {
    const state = this.normalizeWorkbenchState(input)
    if (Number(projectId) === 0) {
      const file = this.hubWorkbenchPath()
      if (file) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true })
          const tmp = `${file}.tmp`
          fs.writeFileSync(tmp, JSON.stringify(state), 'utf8')
          fs.renameSync(tmp, file)
        } catch { /* 内存状态保留，写盘失败不阻断 */ }
      }
      return state
    }
    this.getProject(projectId)
    const now = Date.now()
    const bookmarkLayout = { importedUrls: state.importedChromeUrls }
    this.db.prepare(`INSERT INTO project_workspaces
      (project_id, files_json, layout_json, active_key, history_json, cursor, bookmarks_json, bookmark_folders_json, bookmark_layout_json, web_history_json, scroll_json, updated_at)
      VALUES (?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        files_json = excluded.files_json, active_key = excluded.active_key, history_json = excluded.history_json,
        cursor = excluded.cursor, bookmarks_json = excluded.bookmarks_json, bookmark_folders_json = excluded.bookmark_folders_json,
        bookmark_layout_json = excluded.bookmark_layout_json,
        web_history_json = excluded.web_history_json, scroll_json = excluded.scroll_json, updated_at = excluded.updated_at`)
      .run(projectId, JSON.stringify(state.files), state.active, JSON.stringify(state.history), state.cursor, JSON.stringify(state.bookmarks), JSON.stringify(state.bookmarkFolders), JSON.stringify(bookmarkLayout), JSON.stringify(state.webHistory), JSON.stringify(state.scroll), now)
    return state
  }

  normalizeDate(value) {
    if (value == null || value === '') return null
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('日期格式应为 YYYY-MM-DD')
    return value
  }

  listProjects() {
    const projects = this.db.prepare(`SELECT p.*,
      (SELECT s.path FROM sources s WHERE s.project_id = p.id AND s.kind = 'directory' ORDER BY s.id LIMIT 1) AS path,
      (SELECT count(*) FROM sources s WHERE s.project_id = p.id) AS source_count,
      (SELECT count(*) FROM sources s WHERE s.project_id = p.id AND s.state = 'offline') AS offline_count,
      (SELECT count(*) FROM sources s WHERE s.project_id = p.id AND s.state = 'partial') AS partial_count,
      (SELECT count(*) FROM assets a JOIN sources s ON s.id = a.source_id WHERE s.project_id = p.id) AS asset_count,
      (SELECT count(*) FROM literature_items l WHERE l.project_id = p.id AND l.deleted_at IS NULL) AS literature_count,
      (SELECT max(a.modified_at) FROM assets a WHERE a.present = 1 AND a.source_id IN (SELECT id FROM sources WHERE project_id = p.id)) AS last_file_at
      FROM projects p ORDER BY CASE p.status WHEN '探索中' THEN 0 WHEN '进行中' THEN 1 WHEN '未开始' THEN 2 WHEN '已暂停' THEN 3 ELSE 4 END, p.updated_at DESC, p.id DESC`).all()
    const rangeStart = localDayStart(Date.now()) - (PULSE_DAYS - 1) * DAY
    const pulses = new Map()
    const activity = this.db.prepare(`SELECT s.project_id AS projectId, a.modified_at AS modifiedAt
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE a.present = 1 AND a.modified_at >= ?`).all(rangeStart)
    for (const row of activity) {
      const index = Math.round((localDayStart(row.modifiedAt) - rangeStart) / DAY)
      if (index < 0 || index >= PULSE_DAYS) continue
      const counts = pulses.get(row.projectId) || Array(PULSE_DAYS).fill(0)
      counts[index] += 1
      pulses.set(row.projectId, counts)
    }
    // ponytail: 每个来源各取 8 条（走 source/present/modified 索引），再按项目合并。
    // 单条窗口查询会在 45 万条 assets 上全量排序，实测约 800ms。
    const sources = this.db.prepare('SELECT id, project_id FROM sources').all()
    const topAssets = this.db.prepare(`SELECT a.id, a.name, a.path, a.modified_at, s.name AS source_name, ${ASSET_STATE} AS state
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE a.source_id = ? AND a.present = 1
      ORDER BY a.modified_at DESC, a.id DESC LIMIT 8`)
    const recentByProject = new Map()
    for (const source of sources) {
      for (const row of topAssets.all(source.id)) {
        const list = recentByProject.get(source.project_id) || []
        list.push(row)
        recentByProject.set(source.project_id, list)
      }
    }
    for (const list of recentByProject.values()) {
      list.sort((a, b) => (b.modified_at - a.modified_at) || (b.id - a.id))
      list.length = Math.min(list.length, 8)
    }
    return projects.map(project => {
      const files = recentByProject.get(project.id) || []
      return {
        ...project,
        pulse: pulses.get(project.id) || Array(PULSE_DAYS).fill(0),
        recent: files[0] || null,
        recent_files: files
      }
    })
  }

  getProject(id) {
    const project = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(validId(id))
    if (!project) throw new Error('未找到该项目')
    return project
  }

  saveProject(input) {
    const existing = input?.id != null ? this.getProject(input.id) : null
    const name = input?.name !== undefined ? String(input.name).trim() : existing?.name ?? ''
    const description = input?.description !== undefined ? String(input.description).trim() : existing?.description ?? ''
    const status = input?.status !== undefined ? input.status : existing?.status ?? '未开始'
    const priority = input?.priority !== undefined ? input.priority : existing?.priority ?? '中'
    const overview = input?.overview !== undefined ? String(input.overview) : existing?.overview ?? ''
    const progress = input?.progress !== undefined ? String(input.progress) : existing?.progress ?? ''
    const startDate = input?.start_date !== undefined ? this.normalizeDate(input.start_date) : existing?.start_date ?? null
    const dueDate = input?.due_date !== undefined ? this.normalizeDate(input.due_date) : existing?.due_date ?? null
    if (!name || name.length > 120 || description.length > 2000 || !PROJECT_STATUSES.includes(status) || !['高', '中', '低'].includes(priority) || overview.length > 50000 || progress.length > 50000) {
      throw new Error('请输入有效的项目名称、简介、状态和优先级')
    }
    const now = Date.now()
    let exploreState = existing?.explore_state || ''
    let exploreStartedAt = existing?.explore_started_at ?? null
    let exploreClosedAt = existing?.explore_closed_at ?? null
    if (status === '探索中') {
      if (exploreState !== 'exploring') {
        exploreState = 'exploring'
        exploreStartedAt = now
        exploreClosedAt = null
      }
    } else if (exploreState === 'exploring') {
      exploreState = 'graduated'
      exploreClosedAt = now
    } else if (exploreState === 'failed' && (status === '进行中' || status === '已完成')) {
      exploreState = 'graduated'
      exploreClosedAt = now
    }
    if (existing) {
      this.db.prepare(`UPDATE projects SET name = ?, description = ?, status = ?, priority = ?, start_date = ?, due_date = ?, overview = ?, progress = ?, explore_state = ?, explore_started_at = ?, explore_closed_at = ?, updated_at = ? WHERE id = ?`)
        .run(name, description, status, priority, startDate, dueDate, overview, progress, exploreState, exploreStartedAt, exploreClosedAt, now, existing.id)
      return this.getProject(existing.id)
    }
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO projects (name, description, status, priority, start_date, due_date, overview, progress, explore_state, explore_started_at, explore_closed_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, description, status, priority, startDate, dueDate, overview, progress, exploreState, exploreStartedAt, exploreClosedAt, now, now)
    return this.getProject(lastInsertRowid)
  }

  setProjectFocus(projectId, focused) {
    const project = this.getProject(projectId)
    if (project.explore_state === 'failed') throw new Error('探索失败的项目不能设为焦点')
    if (focused) {
      this.db.prepare('UPDATE projects SET focus = 1 WHERE id = ?').run(projectId)
    } else {
      this.db.prepare('UPDATE projects SET focus = 0 WHERE id = ?').run(projectId)
    }
    return this.getProject(projectId)
  }

  exploreProject(projectId, action, reason = '', bongmasterId = null) {
    const project = this.getProject(projectId)
    const now = Date.now()
    if (!['promote', 'fail', 'reopen'].includes(action)) throw new Error('未知的探索操作')
    if (action === 'fail') {
      if (project.explore_state !== 'exploring') throw new Error('这个项目不在探索中')
      const note = String(reason || '').trim().slice(0, 500)
      if (!note) throw new Error('请填写失败原因')
      this.db.prepare("UPDATE projects SET status = '已暂停', explore_state = 'failed', explore_reason = ?, explore_closed_at = ?, updated_at = ? WHERE id = ?").run(note, now, now, projectId)
    } else if (action === 'promote') {
      if (project.explore_state !== 'exploring') throw new Error('这个项目不在探索中')
      const promote = this.db.transaction(() => {
        this.db.prepare("UPDATE projects SET status = '进行中', explore_state = 'graduated', explore_reason = '', explore_closed_at = ?, updated_at = ?, bongmaster_id = COALESCE(?, bongmaster_id) WHERE id = ?").run(now, now, bongmasterId ? Number(bongmasterId) : null, projectId)
      })
      promote()
    } else {
      if (project.explore_state !== 'failed') throw new Error('只有探索失败的项目可以重新探索')
      this.db.prepare("UPDATE projects SET status = '探索中', explore_state = 'exploring', explore_reason = '', explore_started_at = ?, explore_closed_at = NULL, updated_at = ? WHERE id = ?").run(now, now, projectId)
    }
    return this.getProject(projectId)
  }

  importProjects(dbPath) {
    const source = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 1200 })
    let rows
    try {
      source.pragma('query_only = ON')
      source.pragma('trusted_schema = OFF')
      if (!source.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'projects' AND type = 'table'").get()) throw new Error('未找到 BongMaster 项目表')
      try {
        rows = source.prepare('SELECT id, name, description, status, priority, start_date, due_date, overview, progress FROM projects ORDER BY id').all()
      } catch {
        rows = source.prepare('SELECT id, name, description, status FROM projects ORDER BY id').all()
      }
    } finally {
      source.close()
    }
    const result = this.db.transaction(() => {
      let imported = 0
      const now = Date.now()
      for (const row of rows) {
        imported += this.importProjectRow(row, now)
      }
      return { imported, skipped: rows.length - imported }
    })()
    this.db.exec("UPDATE projects SET explore_state = 'exploring', explore_started_at = COALESCE(explore_started_at, created_at) WHERE status = '探索中' AND explore_state = ''")
    return result
  }

  importProjectRow(row, now = Date.now()) {
    if (!Number.isSafeInteger(row?.id) || row.id <= 0 || typeof row.name !== 'string' || !row.name.trim()) return 0
    const importDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
    return this.db.prepare(`INSERT INTO projects (bongmaster_id, name, description, status, priority, start_date, due_date, overview, progress, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bongmaster_id) DO NOTHING`).run(
      row.id,
      row.name.trim().slice(0, 120),
      String(row.description ?? '').trim().slice(0, 2000),
      PROJECT_STATUSES.includes(row.status) ? row.status : '未开始',
      ['高', '中', '低'].includes(row.priority) ? row.priority : '中',
      importDate(row.start_date),
      importDate(row.due_date),
      String(row.overview ?? '').slice(0, 50000),
      String(row.progress ?? '').slice(0, 50000),
      now,
      now
    ).changes
  }

  linkBongmasterProject(projectId, bongmasterId) {
    const id = validId(projectId)
    const remoteId = Number(bongmasterId)
    if (!Number.isSafeInteger(remoteId) || remoteId <= 0) throw new Error('BongMaster 项目编号无效')
    this.getProject(id)
    this.db.prepare('UPDATE projects SET bongmaster_id = ? WHERE id = ?').run(remoteId, id)
    return this.getProject(id)
  }

  getWorkspace(projectId) {
    const project = this.getProject(projectId)
    const sources = this.db.prepare('SELECT * FROM sources WHERE project_id = ? ORDER BY id').all(projectId)
    return { project, sources }
  }

  getTree(projectId) {
    const workspace = this.getWorkspace(projectId)
    if (!workspace.sources.length) return { ...workspace, assets: [], folders: [] }
    const ids = workspace.sources.map(source => source.id)
    const assets = this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE s.project_id = ? AND s.id IN (${ids.map(() => '?').join(',')})
        AND (a.present = 1 OR s.kind = 'file')
      ORDER BY a.path COLLATE NOCASE, a.id`).all(projectId, ...ids)
    const folders = this.db.prepare(`SELECT * FROM folders
      WHERE source_id IN (${ids.map(() => '?').join(',')}) AND present = 1
      ORDER BY path COLLATE NOCASE`).all(...ids)
    return { ...workspace, assets, folders }
  }

  getDirectory(projectId, sourceId, path = '', options = {}) {
    const source = this.db.prepare('SELECT * FROM sources WHERE id = ? AND project_id = ?').get(validId(sourceId), validId(projectId))
    if (!source) throw new Error('未找到该文件来源')
    const relative = normalizeRelativePath(path)
    let rows = []
    let exists = true
    if (source.kind === 'file') {
      const file = this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
        FROM assets a JOIN sources s ON s.id = a.source_id
        WHERE a.source_id = ? AND s.project_id = ? LIMIT 1`).get(source.id, validId(projectId))
      if (file) rows.push({ type: 'file', key: `a:${file.id}`, name: file.name, file })
    } else {
      if (relative) {
        exists = Boolean(this.db.prepare('SELECT 1 FROM folders WHERE source_id = ? AND path = ? AND present = 1').get(source.id, relative))
      }
      if (!exists) {
        rows = []
      } else {
        const direct = directChildrenQuery(this.db, source, relative)
        rows = [
          ...direct.folders.map(folder => ({ type: 'folder', key: `f:${source.id}:${folder.path}`, name: folder.name, path: folder.path, modified_at: folder.modified_at || 0 })),
          ...direct.files.map(file => ({ type: 'file', key: `a:${file.id}`, name: file.name, file }))
        ]
      }
    }
    const needle = String(options.query || '').trim().toLocaleLowerCase()
    if (needle) {
      rows = rows.filter(row => {
        if (row.type === 'folder') return row.name.toLocaleLowerCase().includes(needle)
        return `${row.file.name} ${row.file.path}`.toLocaleLowerCase().includes(needle)
      })
    }
    const result = sliceQueryRows(rows, options)
    return { sourceId: source.id, path: relative, exists, ...result }
  }

  searchAssets(projectId, query, options = {}) {
    const needle = String(query || '').trim()
    if (!needle) return { rows: [], total: 0 }
    const escaped = needle.replace(/[\\%_]/g, ch => `\\${ch}`)
    const pattern = `%${escaped}%`
    const files = this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE s.project_id = ? AND (a.present = 1 OR s.kind = 'file')
        AND (a.name LIKE ? ESCAPE '\\' OR a.path LIKE ? ESCAPE '\\' OR s.name LIKE ? ESCAPE '\\')
      ORDER BY a.path COLLATE NOCASE, a.id`).all(validId(projectId), pattern, pattern, pattern)
    const rows = files.map(file => ({ type: 'file', key: `a:${file.id}`, name: file.name, file }))
    return sliceQueryRows(rows, options)
  }

  // Whole-project search with the shared query engine (also used by the asset search worker thread):
  // SQL narrows candidates (terms, wildcards, pinyin column, ext/type/size/dm/folder filters), then JS
  // ranks by match class and frecency. Candidate rows are capped so huge match sets stay fast.
  searchAssetsAdvanced(projectId, parsed, options = {}) {
    return searchAssetsWithDb(this.db, projectId, parsed, options)
  }

  // One-time background migration for databases created before the pinyin column existed.
  // Processes at most `limit` rows per call so the caller can yield to the event loop.
  backfillAssetPinyin(limit = 2000) {
    let changed = 0
    try {
      for (const table of ['assets', 'folders']) {
        if (changed >= limit) break
        const batch = this.db.prepare(`SELECT id, name FROM ${table} WHERE pinyin IS NULL LIMIT ?`).all(limit - changed)
        if (!batch.length) continue
        const update = this.db.prepare(`UPDATE ${table} SET pinyin = @pinyin WHERE id = @id`)
        this.db.transaction(() => {
          for (const row of batch) update.run({ id: row.id, pinyin: assetQuery.pinyinSearchText(row.name) })
        })()
        changed += batch.length
      }
    } catch { /* migration is best-effort */ }
    return changed
  }

  getAsset(projectId, assetId) {
    return this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE a.id = ? AND s.project_id = ?`).get(validId(assetId), validId(projectId)) || null
  }

  getFolderSummary(projectId, sourceId, path = '') {
    const source = this.db.prepare('SELECT * FROM sources WHERE id = ? AND project_id = ?').get(validId(sourceId), validId(projectId))
    if (!source) throw new Error('未找到该文件来源')
    const relative = normalizeRelativePath(path)
    if (source.kind === 'file') {
      const row = this.db.prepare('SELECT coalesce(sum(size), 0) AS bytes FROM assets WHERE source_id = ?').get(source.id)
      return { direct: 1, folders: 0, files: 1, bytes: Number(row?.bytes) || 0, modified_at: 0 }
    }
    const direct = directChildrenQuery(this.db, source, relative)
    const directFiles = direct.files.length
    const directFolders = direct.folders.length
    const fileScope = subtreeRangeCondition('path', relative)
    const folderScope = subtreeRangeCondition('path', relative)
    const fileTotals = this.db.prepare(`SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes FROM assets WHERE source_id = ? AND present = 1 AND ${fileScope.sql}`).get(source.id, ...fileScope.params)
    let folders
    if (!relative) {
      folders = this.db.prepare('SELECT count(*) AS total FROM folders WHERE source_id = ? AND present = 1').get(source.id).total
    } else {
      folders = this.db.prepare(`SELECT count(*) AS total FROM folders WHERE source_id = ? AND present = 1 AND ${folderScope.sql}`)
        .get(source.id, ...folderScope.params).total
    }
    const folderRecord = relative
      ? this.db.prepare('SELECT modified_at FROM folders WHERE source_id = ? AND path = ? AND present = 1').get(source.id, relative)
      : null
    return {
      direct: Number(directFiles) + Number(directFolders),
      folders: Number(folders) || 0,
      files: Number(fileTotals?.files) || 0,
      bytes: Number(fileTotals?.bytes) || 0,
      modified_at: folderRecord?.modified_at || 0
    }
  }

  hasOnlineFiles(projectId, sourceId, path = '') {
    const source = this.db.prepare('SELECT * FROM sources WHERE id = ? AND project_id = ?').get(validId(sourceId), validId(projectId))
    if (!source) throw new Error('未找到该文件来源')
    const relative = normalizeRelativePath(path)
    if (source.kind === 'file') {
      return Boolean(this.db.prepare('SELECT 1 FROM assets WHERE source_id = ? AND cloud_only = 1 LIMIT 1').get(source.id))
    }
    const scope = subtreeRangeCondition('path', relative)
    return Boolean(this.db.prepare(`SELECT 1 FROM assets WHERE source_id = ? AND present = 1 AND cloud_only = 1 AND ${scope.sql} LIMIT 1`).get(source.id, ...scope.params))
  }

  getSubtree(projectId, sourceId, path = '') {
    const source = this.db.prepare('SELECT * FROM sources WHERE id = ? AND project_id = ?').get(validId(sourceId), validId(projectId))
    if (!source) throw new Error('未找到该文件来源')
    const relative = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const args = relative ? { projectId, sourceId, relative, prefix: `${relative}/`, upper: `${relative}0` } : { projectId, sourceId }
    const scope = column => relative ? `(${column} = @relative OR (${column} >= @prefix AND ${column} < @upper))` : '1 = 1'
    const files = this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE a.source_id = @sourceId AND s.project_id = @projectId AND (a.present = 1 OR s.kind = 'file')
        AND ${scope('a.path')}
      ORDER BY a.path COLLATE NOCASE, a.id`).all(args)
    const folders = this.db.prepare(`SELECT * FROM folders
      WHERE source_id = @sourceId AND present = 1 AND ${scope('path')}
      ORDER BY path COLLATE NOCASE`).all(args)
    return { files, folders }
  }

  getAssetsByIds(projectId, assetIds) {
    const ids = (Array.isArray(assetIds) ? assetIds : []).map(Number).filter(Number.isSafeInteger)
    if (!ids.length) return []
    return this.db.prepare(`SELECT a.id, a.path, s.path AS source_path, s.kind AS source_kind
      FROM assets a JOIN sources s ON s.id = a.source_id
      WHERE s.project_id = ? AND a.id IN (${ids.map(() => '?').join(',')})`).all(validId(projectId), ...ids)
  }

  listAssets(projectId, { sourceId = null, kind = null, query = '', page = 1 } = {}) {
    this.getProject(projectId)
    if (sourceId !== null) validId(sourceId)
    if (kind !== null && !FILE_KINDS.includes(kind)) throw new Error('无效的文件分类')
    const source = `FROM assets a JOIN sources s ON s.id = a.source_id WHERE s.project_id = @projectId
      AND (@sourceId IS NULL OR a.source_id = @sourceId) AND (@kind IS NULL OR a.kind = @kind)
      AND (instr(lower(a.name), @query) > 0 OR instr(lower(a.path), @query) > 0 OR instr(lower(s.name), @query) > 0)`
    const args = { projectId, sourceId, kind, query: String(query).trim().slice(0, 200).toLowerCase() }
    const total = this.db.prepare(`SELECT count(*) AS total ${source}`).get(args).total
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    const current = Math.min(pages, Math.max(1, Number.isSafeInteger(page) ? page : 1))
    const assets = this.db.prepare(`SELECT a.*, s.name AS source_name, ${ASSET_STATE} AS state
      ${source} ORDER BY a.modified_at DESC, a.id DESC LIMIT ${PAGE_SIZE} OFFSET @offset`).all({ ...args, offset: (current - 1) * PAGE_SIZE })
    return { assets, total, page: current, pages }
  }

  exportData(filePath) {
    const target = path.resolve(String(filePath || ''))
    if (!target) throw new Error('请选择保存位置')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const temp = `${target}.export-${Date.now()}`
    try {
      this.db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`)
      fs.rmSync(target, { force: true })
      fs.renameSync(temp, target)
      const projectCount = this.db.prepare('SELECT count(*) AS count FROM projects').get().count
      return { success: true, path: target, projectCount }
    } catch (error) {
      try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw error
    }
  }

  importData(filePath) {
    const source = path.resolve(String(filePath || ''))
    const stat = fs.statSync(source)
    if (!stat.isFile()) throw new Error('请选择备份文件')
    const temp = `${this.dbPath}.import-${Date.now()}`
    fs.copyFileSync(source, temp)
    let imported = null
    let projectCount = 0
    try {
      imported = new Database(temp, { readonly: true, fileMustExist: true })
      const tables = new Set(imported.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name))
      if (!tables.has('projects')) throw new Error('不是有效的 BongProject 备份：缺少 projects 表')
      projectCount = imported.prepare('SELECT count(*) AS count FROM projects').get().count
    } catch (error) {
      try { imported?.close() } catch { /* ignore */ }
      fs.rmSync(temp, { force: true })
      throw error
    }
    try { imported.close() } catch { /* ignore */ }

    const backup = `${this.dbPath}.backup-${Date.now()}`
    let closed = false
    try {
      fs.copyFileSync(this.dbPath, backup)
      this.db.close()
      closed = true
      for (const suffix of ['-wal', '-shm']) {
        try { fs.rmSync(`${this.dbPath}${suffix}`, { force: true }) } catch { /* ignore */ }
      }
      fs.copyFileSync(temp, this.dbPath)
      fs.rmSync(temp, { force: true })
      return { success: true, projectCount, backup }
    } catch (error) {
      if (closed) {
        try { fs.copyFileSync(backup, this.dbPath) } catch { /* restore best effort */ }
        error.afterClose = true
      }
      try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
      throw error
    }
  }
}

module.exports = { DatabaseService, validId, assetTypeLabel }
