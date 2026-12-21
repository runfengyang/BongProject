use crate::core::journals::{journal_field, journal_name, CORE_JOURNALS};
use crate::core::authors;
use crate::core::settings::{self, Settings};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub struct Db {
    pub path: PathBuf,
}

impl Db {
    pub fn from_env() -> Self {
        if let Ok(path) = std::env::var("RRWATCH_DB_PATH") {
            let path = path.trim();
            if !path.is_empty() {
                return Self::new(PathBuf::from(path));
            }
        }
        let dir = std::env::var("RRWATCH_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                dirs::data_dir()
                    .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
                    .join("com.rrwatch.desktop")
            });
        Self::new(dir.join("rrwatch.sqlite"))
    }

    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn open(&self) -> Result<Connection> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("create data dir {}", parent.display()))?;
        }
        let conn = Connection::open(&self.path)
            .with_context(|| format!("open database {}", self.path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(conn)
    }

    pub fn init(&self) -> Result<()> {
        let conn = self.open()?;
        conn.execute_batch("PRAGMA temp_store = MEMORY; PRAGMA cache_size = -131072;")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        crate::core::library::ensure_search_index(&conn)?;
        migrate_journal_codes(&conn)?;
        seed_journals(&conn)?;
        if get_meta(&conn, "initial_events_cleaned")?.is_none() {
            conn.execute(
                "DELETE FROM paper_events WHERE event_type = 'discovered' AND detail LIKE 'imported from %'",
                [],
            )?;
            set_meta(&conn, "initial_events_cleaned", "1")?;
        }
        conn.execute(
            "UPDATE sync_runs SET changed_papers = 0 WHERE typeof(changed_papers) != 'integer'",
            [],
        )?;
        conn.execute(
            "UPDATE sync_runs SET status = 'cancelled', finished_at = COALESCE(finished_at, ?)
             WHERE status = 'running'",
            [crate::core::text::now_iso()],
        )?;
        conn.execute(
            "DELETE FROM paper_events WHERE paper_id IN
             (SELECT row_id FROM papers WHERE journal = 'Unspecified')",
            [],
        )?;
        conn.execute("DELETE FROM papers WHERE journal = 'Unspecified'", [])?;
        conn.execute("DELETE FROM journals WHERE code = 'Unspecified'", [])?;
        conn.execute(
            "UPDATE review_queue SET status = 'discarded', note = 'cleaned: journal unspecified'
             WHERE journal = 'Unspecified' AND status = 'pending'",
            [],
        )?;
        let upstream_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM upstream_authors", [], |row| row.get(0))?;
        if upstream_count > 0 && get_meta(&conn, "all_upstream_authors_imported")?.is_none() {
            let added = authors::add_all_upstream_authors(&conn)?;
            set_meta(&conn, "all_upstream_authors_imported", &added.to_string())?;
        }
        if settings::load(&conn)?.repo.is_empty() {
            settings::save(&conn, &Settings::default())?;
        }
        Ok(())
    }

    pub fn settings(&self) -> Result<Settings> {
        let conn = self.open()?;
        settings::load(&conn)
    }

    pub fn save_settings(&self, value: &Settings) -> Result<()> {
        let conn = self.open()?;
        settings::save(&conn, value)
    }

    pub fn meta(&self, key: &str) -> Result<Option<String>> {
        let conn = self.open()?;
        Ok(conn
            .query_row("SELECT value FROM meta WHERE key = ?", [key], |row| row.get(0))
            .optional()?)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.open()?;
        set_meta(&conn, key, value)
    }
}

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

pub fn get_meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key = ?", [key], |row| row.get(0))
        .optional()?)
}

fn seed_journals(conn: &Connection) -> Result<()> {
    for def in CORE_JOURNALS {
        let aliases = serde_json::to_string(def.aliases)?;
        conn.execute(
            "INSERT INTO journals (code, name, field, core, aliases_json) VALUES (?, ?, ?, 1, ?)
             ON CONFLICT(code) DO UPDATE SET name = excluded.name, field = excluded.field, core = 1, aliases_json = excluded.aliases_json",
            (def.code, def.name, def.field, aliases),
        )?;
    }
    Ok(())
}

/// JAE/AOS now belong to Journal of Applied Econometrics / Annals of Statistics.
/// Move the old Accounting journals (and every reference to them) to JOAE/AOSTAT once.
fn migrate_journal_codes(conn: &Connection) -> Result<()> {
    if get_meta(conn, "journal_code_migration_202612")?.is_some() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    for (old, new_code, legacy_name) in [
        ("JAE", "JOAE", "Journal of Accounting and Economics"),
        ("AOS", "AOSTAT", "Accounting, Organizations and Society"),
    ] {
        let current: Option<String> = tx
            .query_row("SELECT name FROM journals WHERE code = ?", [old], |row| row.get(0))
            .optional()?;
        if current.as_deref() == Some(legacy_name) {
            tx.execute("UPDATE journals SET code = ? WHERE code = ?", params![new_code, old])?;
            tx.execute("UPDATE library_papers SET journal_code = ? WHERE journal_code = ?", params![new_code, old])?;
            tx.execute("UPDATE papers SET journal = ? WHERE journal = ?", params![new_code, old])?;
            tx.execute("UPDATE review_queue SET journal = ? WHERE journal = ?", params![new_code, old])?;
        }
    }
    set_meta(&tx, "journal_code_migration_202612", "1")?;
    tx.commit()?;
    Ok(())
}

pub fn register_journal(conn: &Connection, code: &str, name: &str) -> Result<()> {
    if code.trim().is_empty() || code.eq_ignore_ascii_case("Unspecified") {
        return Ok(());
    }
    let code = crate::core::journals::canonical_code(code);
    let name = if name.trim().is_empty() {
        journal_name(&code)
    } else {
        name.trim().to_string()
    };
    let field = journal_field(&code);
    conn.execute(
        "INSERT INTO journals (code, name, field, core, aliases_json) VALUES (?, ?, ?, ?, '[]')
         ON CONFLICT(code) DO UPDATE SET
           name = CASE WHEN journals.name = '' THEN excluded.name ELSE journals.name END",
        (code.clone(), name, field, if crate::core::journals::is_core(&code) { 1 } else { 0 }),
    )?;
    Ok(())
}

pub fn journal_rows(conn: &Connection) -> Result<Vec<(String, String, Vec<String>)>> {
    let mut stmt = conn.prepare("SELECT code, name, aliases_json FROM journals ORDER BY core DESC, code")?;
    let rows = stmt
        .query_map([], |row| {
            let code: String = row.get(0)?;
            let name: String = row.get(1)?;
            let aliases: String = row.get(2)?;
            Ok((code, name, aliases))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(code, name, aliases)| {
            let aliases = serde_json::from_str::<Vec<String>>(&aliases).unwrap_or_default();
            (code, name, aliases)
        })
        .collect())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .any(|name| name == column);
    Ok(exists)
}

fn migrate(conn: &Connection) -> Result<()> {
    let columns = [
        ("review_queue", "machine_score", "ALTER TABLE review_queue ADD COLUMN machine_score INTEGER NOT NULL DEFAULT 0"),
        ("review_queue", "machine_verdict", "ALTER TABLE review_queue ADD COLUMN machine_verdict TEXT NOT NULL DEFAULT 'manual'"),
        ("review_queue", "machine_reason", "ALTER TABLE review_queue ADD COLUMN machine_reason TEXT NOT NULL DEFAULT ''"),
        ("library_papers", "pdf_path", "ALTER TABLE library_papers ADD COLUMN pdf_path TEXT NOT NULL DEFAULT ''"),
        ("library_papers", "authors_text", "ALTER TABLE library_papers ADD COLUMN authors_text TEXT NOT NULL DEFAULT ''"),
        ("journals", "enabled", "ALTER TABLE journals ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1"),
    ];
    for (table, column, ddl) in columns {
        if !column_exists(conn, table, column)? {
            conn.execute(ddl, [])?;
        }
    }
    Ok(())
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journals (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  field TEXT NOT NULL,
  core INTEGER NOT NULL DEFAULT 0,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS papers (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset TEXT NOT NULL,
  upstream_id TEXT NOT NULL,
  canonical_key TEXT NOT NULL,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL,
  title_aliases_json TEXT NOT NULL DEFAULT '[]',
  authors_json TEXT NOT NULL DEFAULT '[]',
  journal TEXT NOT NULL,
  journal_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  status_group TEXT NOT NULL,
  evidence_url TEXT NOT NULL DEFAULT '',
  paper_url TEXT NOT NULL DEFAULT '',
  ssrn_url TEXT NOT NULL DEFAULT '',
  source_author TEXT NOT NULL DEFAULT '',
  source_author_key TEXT NOT NULL DEFAULT '',
  source_scope TEXT NOT NULL DEFAULT '',
  first_seen TEXT NOT NULL DEFAULT '',
  last_verified TEXT NOT NULL DEFAULT '',
  last_attempted TEXT NOT NULL DEFAULT '',
  source_updated TEXT NOT NULL DEFAULT '',
  evidence_excerpt TEXT NOT NULL DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT '',
  eligibility_json TEXT,
  topics_json TEXT NOT NULL DEFAULT '[]',
  raw_json TEXT NOT NULL,
  upstream_hash TEXT NOT NULL,
  upstream_present INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'upstream',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(dataset, upstream_id)
);
CREATE INDEX IF NOT EXISTS papers_journal ON papers(journal);
CREATE INDEX IF NOT EXISTS papers_status ON papers(status_group);
CREATE INDEX IF NOT EXISTS papers_title_key ON papers(title_key);
CREATE INDEX IF NOT EXISTS papers_canonical ON papers(canonical_key);
CREATE INDEX IF NOT EXISTS papers_source_author ON papers(source_author_key);
CREATE INDEX IF NOT EXISTS papers_evidence ON papers(evidence_url);
CREATE INDEX IF NOT EXISTS papers_dataset ON papers(dataset);

CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  homepage_url TEXT NOT NULL DEFAULT '',
  alternate_urls_json TEXT NOT NULL DEFAULT '[]',
  identity_evidence_url TEXT NOT NULL DEFAULT '',
  field TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual',
  notes TEXT NOT NULL DEFAULT '',
  upstream_id TEXT,
  last_scanned TEXT,
  scan_status TEXT NOT NULL DEFAULT '',
  scan_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS authors_name_key ON authors(name_key);
CREATE INDEX IF NOT EXISTS authors_field ON authors(field);
CREATE INDEX IF NOT EXISTS authors_active ON authors(active);

CREATE TABLE IF NOT EXISTS upstream_authors (
  upstream_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name_keys_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  homepage_url TEXT NOT NULL DEFAULT '',
  alternate_urls_json TEXT NOT NULL DEFAULT '[]',
  identity_evidence_url TEXT NOT NULL DEFAULT '',
  homepage_status TEXT NOT NULL DEFAULT '',
  source_class TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS upstream_authors_name_key ON upstream_authors(name_key);

CREATE TABLE IF NOT EXISTS review_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL,
  journal TEXT NOT NULL,
  journal_name TEXT NOT NULL DEFAULT '',
  candidate_status TEXT NOT NULL DEFAULT 'R&R',
  paper_url TEXT NOT NULL DEFAULT '',
  evidence_url TEXT NOT NULL,
  evidence_excerpt TEXT NOT NULL DEFAULT '',
  author_id INTEGER,
  author_name TEXT NOT NULL DEFAULT '',
  discovered_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  matched_paper_id INTEGER,
  note TEXT NOT NULL DEFAULT '',
  machine_score INTEGER NOT NULL DEFAULT 0,
  machine_verdict TEXT NOT NULL DEFAULT 'manual',
  machine_reason TEXT NOT NULL DEFAULT '',
  raw_json TEXT,
  UNIQUE(title_key, journal, evidence_url)
);
CREATE INDEX IF NOT EXISTS review_status ON review_queue(status);
CREATE INDEX IF NOT EXISTS review_discovered ON review_queue(discovered_on);

CREATE TABLE IF NOT EXISTS paper_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  paper_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  old_status TEXT NOT NULL DEFAULT '',
  new_status TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  seen_on TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_paper ON paper_events(paper_id);
CREATE INDEX IF NOT EXISTS events_seen ON paper_events(seen_on);

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  sources INTEGER NOT NULL DEFAULT 0,
  fetched INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  new_papers INTEGER NOT NULL DEFAULT 0,
  changed_papers INTEGER NOT NULL DEFAULT 0,
  candidates INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  report_json TEXT
);

CREATE TABLE IF NOT EXISTS library_papers (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL,
  authors_json TEXT NOT NULL DEFAULT '[]',
  authors_text TEXT NOT NULL DEFAULT '',
  journal TEXT NOT NULL,
  journal_code TEXT NOT NULL,
  field TEXT NOT NULL DEFAULT '',
  year INTEGER,
  volume TEXT NOT NULL DEFAULT '',
  issue TEXT NOT NULL DEFAULT '',
  pages TEXT NOT NULL DEFAULT '',
  doi TEXT NOT NULL DEFAULT '',
  abstract TEXT NOT NULL DEFAULT '',
  open_access INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  bibtex_url TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  pdf_path TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  raw_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS library_journal ON library_papers(journal_code);
CREATE INDEX IF NOT EXISTS library_year ON library_papers(year);
CREATE INDEX IF NOT EXISTS library_title_key ON library_papers(title_key);
CREATE INDEX IF NOT EXISTS library_doi ON library_papers(doi);
CREATE INDEX IF NOT EXISTS library_open_access ON library_papers(open_access);
CREATE INDEX IF NOT EXISTS library_sort_newest ON library_papers((year IS NULL), year DESC, title COLLATE NOCASE, journal_code, field, open_access);
CREATE INDEX IF NOT EXISTS library_sort_oldest ON library_papers((year IS NULL), year ASC, title COLLATE NOCASE, journal_code, field, open_access);
CREATE INDEX IF NOT EXISTS library_sort_title ON library_papers(title COLLATE NOCASE, journal_code, field, open_access);

CREATE TABLE IF NOT EXISTS library_paper_authors (
  paper_id TEXT NOT NULL,
  author_key TEXT NOT NULL,
  name TEXT NOT NULL,
  given TEXT NOT NULL DEFAULT '',
  family TEXT NOT NULL DEFAULT '',
  orcid TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (paper_id, author_key)
);
CREATE INDEX IF NOT EXISTS library_pa_author ON library_paper_authors(author_key);

CREATE TABLE IF NOT EXISTS library_authors (
  author_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  given TEXT NOT NULL DEFAULT '',
  family TEXT NOT NULL DEFAULT '',
  orcid TEXT NOT NULL DEFAULT '',
  papers INTEGER NOT NULL DEFAULT 0,
  first_year INTEGER,
  last_year INTEGER,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS library_authors_papers ON library_authors(papers DESC);
"#;

pub fn database_exists(path: &Path) -> bool {
    path.exists()
}
