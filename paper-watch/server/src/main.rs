mod core;

use crate::core::ai::{self, AiCandidate};
use crate::core::models::*;
use crate::core::scan::ScanScope;
use crate::core::{authors, db, export, import, library, papers, review, runs, scan, settings, upstream};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use tokio::io::{AsyncBufReadExt, BufReader};

struct AppState {
    db: db::Db,
    settings: RwLock<settings::Settings>,
    scan_cancel: Arc<AtomicBool>,
    scan_running: Arc<AtomicBool>,
    sync_running: Arc<AtomicBool>,
    library_running: Arc<AtomicBool>,
    library_cancel: Arc<AtomicBool>,
}

impl AppState {
    fn from_db(db: db::Db) -> anyhow::Result<Self> {
        let value = db.settings()?;
        Ok(Self {
            db,
            settings: RwLock::new(value),
            scan_cancel: Arc::new(AtomicBool::new(false)),
            scan_running: Arc::new(AtomicBool::new(false)),
            sync_running: Arc::new(AtomicBool::new(false)),
            library_running: Arc::new(AtomicBool::new(false)),
            library_cancel: Arc::new(AtomicBool::new(false)),
        })
    }

    fn settings(&self) -> settings::Settings {
        self.settings.read().expect("settings lock").clone()
    }
}

fn output() -> &'static Mutex<std::io::Stdout> {
    static OUT: OnceLock<Mutex<std::io::Stdout>> = OnceLock::new();
    OUT.get_or_init(|| Mutex::new(std::io::stdout()))
}

fn write_json(value: &Value) {
    if let Ok(mut out) = output().lock() {
        use std::io::Write;
        let _ = writeln!(out, "{}", value);
        let _ = out.flush();
    }
}

fn emit_event(name: &str, payload: &impl Serialize) {
    write_json(&json!({
        "type": "event",
        "event": name,
        "payload": serde_json::to_value(payload).unwrap_or(Value::Null),
    }));
}

fn emit_notify(title: &str, body: &str) {
    write_json(&json!({ "type": "notify", "title": title, "body": body }));
}

fn err(error: impl std::fmt::Display) -> String {
    format!("{error:#}")
}

fn arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    let value = args
        .get(key)
        .ok_or_else(|| format!("missing argument: {key}"))?;
    serde_json::from_value(value.clone()).map_err(|error| format!("invalid argument {key}: {error}"))
}

fn opt_arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<Option<T>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|error| format!("invalid argument {key}: {error}")),
    }
}

fn to_value<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(err)
}

async fn dispatch(state: &Arc<AppState>, cmd: &str, args: Value) -> Result<Value, String> {
    match cmd {
        "get_settings" => to_value(state.settings()),
        "save_settings" => {
            let mut value: settings::Settings = arg(&args, "value")?;
            value.concurrency = value.concurrency.clamp(1, 24);
            value.timeout_secs = value.timeout_secs.clamp(5, 120);
            value.max_pages_per_author = value.max_pages_per_author.clamp(1, 20);
            state.db.save_settings(&value).map_err(err)?;
            *state.settings.write().expect("settings lock") = value.clone();
            to_value(value)
        }
        "apply_ai_config" => {
            let config: Value = arg(&args, "config")?;
            let read = |key: &str| {
                config
                    .get(key)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string()
            };
            let mut value = state.settings();
            value.ai_base_url = read("base_url");
            value.ai_api_key = read("api_key");
            value.ai_model = read("model");
            let api_type = read("api_type");
            value.ai_api_type = if api_type.is_empty() { "openai".to_string() } else { api_type };
            if let Some(temperature) = config.get("temperature").and_then(Value::as_f64) {
                value.ai_temperature = temperature;
            }
            state.db.save_settings(&value).map_err(err)?;
            *state.settings.write().expect("settings lock") = value.clone();
            to_value(ActionResult {
                ok: true,
                message: format!("AI 审核已继承模型 {}", value.ai_model),
            })
        }
        "get_dashboard" => {
            let conn = state.db.open().map_err(err)?;
            to_value(papers::dashboard(&conn, &state.db).map_err(err)?)
        }
        "list_papers" => {
            let filter: PaperFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(papers::list_papers(&conn, &filter).map_err(err)?)
        }
        "get_paper" => {
            let row_id: i64 = arg(&args, "row_id")?;
            let conn = state.db.open().map_err(err)?;
            to_value(papers::get_paper(&conn, row_id).map_err(err)?)
        }
        "save_local_paper" => {
            let input: LocalPaperInput = arg(&args, "input")?;
            let conn = state.db.open().map_err(err)?;
            let row_id = papers::save_local_paper(&conn, &input).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: format!("已保存论文 #{row_id}"),
            })
        }
        "delete_local_paper" => {
            let row_id: i64 = arg(&args, "row_id")?;
            let conn = state.db.open().map_err(err)?;
            let source: String = conn
                .query_row("SELECT source FROM papers WHERE row_id = ?", [row_id], |row| row.get(0))
                .map_err(err)?;
            if source != "local" {
                return Err("只能删除本地新增的论文".to_string());
            }
            conn.execute("DELETE FROM paper_events WHERE paper_id = ?", [row_id]).map_err(err)?;
            conn.execute("DELETE FROM papers WHERE row_id = ?", [row_id]).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: "已删除本地论文".to_string(),
            })
        }
        "list_journals" => {
            let conn = state.db.open().map_err(err)?;
            to_value(papers::journal_counts(&conn).map_err(err)?)
        }
        "list_authors" => {
            let filter: AuthorFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(authors::list_authors(&conn, &filter).map_err(err)?)
        }
        "save_author" => {
            let input: AuthorInput = arg(&args, "input")?;
            let conn = state.db.open().map_err(err)?;
            to_value(authors::save_author(&conn, &input).map_err(err)?)
        }
        "delete_author" => {
            let id: i64 = arg(&args, "id")?;
            let conn = state.db.open().map_err(err)?;
            authors::delete_author(&conn, id).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: "已删除作者".to_string(),
            })
        }
        "toggle_author" => {
            let id: i64 = arg(&args, "id")?;
            let active: bool = arg(&args, "active")?;
            let conn = state.db.open().map_err(err)?;
            authors::set_active(&conn, id, active).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: if active { "已启用扫描" } else { "已暂停扫描" }.to_string(),
            })
        }
        "import_authors_csv" => {
            let path: String = arg(&args, "path")?;
            let conn = state.db.open().map_err(err)?;
            let count = authors::import_csv(&conn, Path::new(&path)).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: format!("导入 {count} 位作者"),
            })
        }
        "list_upstream_authors" => {
            let filter: UpstreamAuthorFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(authors::list_upstream_authors(&conn, &filter).map_err(err)?)
        }
        "add_upstream_author" => {
            let upstream_id: String = arg(&args, "upstream_id")?;
            let conn = state.db.open().map_err(err)?;
            to_value(authors::add_upstream_author(&conn, &upstream_id).map_err(err)?)
        }
        "add_all_upstream_authors" => {
            let conn = state.db.open().map_err(err)?;
            let count = authors::add_all_upstream_authors(&conn).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: format!("已加入 {count} 位上游作者"),
            })
        }
        "add_author_from_paper" => {
            let row_id: i64 = arg(&args, "row_id")?;
            let author_name: String = arg(&args, "author_name")?;
            let conn = state.db.open().map_err(err)?;
            to_value(authors::add_author_from_paper(&conn, row_id, &author_name).map_err(err)?)
        }
        "list_review" => {
            let filter: ReviewFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(review::list_review(&conn, &filter).map_err(err)?)
        }
        "ai_review_candidate" => {
            let id: i64 = arg(&args, "id")?;
            let candidate = {
                let conn = state.db.open().map_err(err)?;
                conn.query_row(
                    "SELECT title, journal, candidate_status, evidence_excerpt, evidence_url, author_name
                     FROM review_queue WHERE id = ?",
                    [id],
                    |row| {
                        Ok(AiCandidate {
                            title: row.get(0)?,
                            journal: row.get(1)?,
                            status: row.get(2)?,
                            evidence_excerpt: row.get(3)?,
                            evidence_url: row.get(4)?,
                            author_name: row.get(5)?,
                        })
                    },
                )
                .map_err(err)?
            };
            let settings = state.settings();
            let verdict = ai::review(&settings, &candidate).await.map_err(err)?;
            let conn = state.db.open().map_err(err)?;
            to_value(
                review::apply_ai(
                    &conn,
                    id,
                    &verdict,
                    settings.ai_auto_approve,
                    settings.ai_confidence as f64,
                )
                .map_err(err)?,
            )
        }
        "ai_test" => {
            let settings: settings::Settings =
                opt_arg(&args, "settings_input")?.unwrap_or_else(|| state.settings());
            match ai::test(&settings).await {
                Ok(message) => to_value(ActionResult { ok: true, message }),
                Err(error) => Err(err(error)),
            }
        }
        "update_candidate" => {
            let input: ReviewInput = arg(&args, "input")?;
            let conn = state.db.open().map_err(err)?;
            to_value(review::update_candidate(&conn, &input).map_err(err)?)
        }
        "approve_candidate" => {
            let id: i64 = arg(&args, "id")?;
            let conn = state.db.open().map_err(err)?;
            to_value(review::approve_candidate(&conn, id).map_err(err)?)
        }
        "reject_candidate" => {
            let id: i64 = arg(&args, "id")?;
            let note: String = arg(&args, "note")?;
            let conn = state.db.open().map_err(err)?;
            to_value(review::reject_candidate(&conn, id, &note).map_err(err)?)
        }
        "list_runs" => {
            let limit: Option<usize> = opt_arg(&args, "limit")?;
            let conn = state.db.open().map_err(err)?;
            to_value(runs::list_runs(&conn, limit.unwrap_or(50)).map_err(err)?)
        }
        "get_run" => {
            let id: i64 = arg(&args, "id")?;
            let conn = state.db.open().map_err(err)?;
            to_value(runs::get_run(&conn, id).map_err(err)?)
        }
        "sync_now" => {
            if state.sync_running.swap(true, Ordering::SeqCst) {
                return Err("同步已经在运行".to_string());
            }
            let settings = state.settings();
            let progress = |value: Progress| emit_event("sync-progress", &value);
            let result = upstream::sync(&state.db, &settings, false, progress).await;
            state.sync_running.store(false, Ordering::SeqCst);
            match result {
                Ok(summary) => {
                    emit_event("sync-done", &summary);
                    if settings.notification && (summary.new_papers > 0 || summary.changed > 0) {
                        emit_notify("Paper Watch 同步完成", &summary.message);
                    }
                    to_value(summary)
                }
                Err(error) => {
                    let message = err(error);
                    emit_event("sync-error", &message);
                    Err(message)
                }
            }
        }
        "start_scan" => {
            if state.scan_running.swap(true, Ordering::SeqCst) {
                return Err("扫描已经在运行".to_string());
            }
            state.scan_cancel.store(false, Ordering::Relaxed);
            let db_path = state.db.path.clone();
            let settings = state.settings();
            let cancel = state.scan_cancel.clone();
            let running = state.scan_running.clone();
            let scope: ScanScope = opt_arg(&args, "scope")?.unwrap_or_default();
            tokio::spawn(async move {
                let db = db::Db::new(db_path);
                let progress = Arc::new(|value: Progress| emit_event("scan-progress", &value));
                let result = scan::scan(&db, &settings, &scope, progress, cancel).await;
                running.store(false, Ordering::SeqCst);
                match result {
                    Ok(summary) => {
                        emit_event("scan-done", &summary);
                        if settings.notification && (summary.changed > 0 || summary.candidates > 0) {
                            emit_notify("Paper Watch 扫描完成", &summary.message);
                        }
                    }
                    Err(error) => {
                        emit_event("scan-error", &err(error));
                    }
                }
            });
            to_value(ActionResult {
                ok: true,
                message: "扫描已开始".to_string(),
            })
        }
        "scan_one" => {
            let author_id: i64 = arg(&args, "author_id")?;
            if state.scan_running.swap(true, Ordering::SeqCst) {
                return Err("扫描已经在运行".to_string());
            }
            state.scan_cancel.store(false, Ordering::Relaxed);
            let settings = state.settings();
            let scope = ScanScope {
                author_ids: Some(vec![author_id]),
                stale_days: Some(0),
                limit: None,
                all: true,
            };
            let progress = Arc::new(|value: Progress| emit_event("scan-progress", &value));
            let result = scan::scan(
                &state.db,
                &settings,
                &scope,
                progress,
                state.scan_cancel.clone(),
            )
            .await;
            state.scan_running.store(false, Ordering::SeqCst);
            to_value(result.map_err(err)?)
        }
        "cancel_scan" => {
            state.scan_cancel.store(true, Ordering::Relaxed);
            to_value(ActionResult {
                ok: true,
                message: "正在停止扫描".to_string(),
            })
        }
        "bootstrap" => {
            let conn = state.db.open().map_err(err)?;
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))
                .map_err(err)?;
            if count > 0 {
                return to_value(ActionResult {
                    ok: true,
                    message: "数据库已有数据".to_string(),
                });
            }
            let settings = state.settings();
            let Some(clone) = settings::detect_clone(&settings) else {
                return to_value(ActionResult {
                    ok: false,
                    message: "没有找到上游 clone，请在设置里指定路径或从 GitHub 同步".to_string(),
                });
            };
            let (summary, _) = import::import_from_dir(&state.db, &clone).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: summary.message,
            })
        }
        "import_from_dir" => {
            let path: String = arg(&args, "path")?;
            let path = PathBuf::from(&path);
            let watchlists = if path.join("content/watchlists/rr.json").exists() {
                path.join("content/watchlists")
            } else {
                path
            };
            let (summary, _) = import::import_from_dir(&state.db, &watchlists).map_err(err)?;
            to_value(ActionResult {
                ok: true,
                message: summary.message,
            })
        }
        "export_data" => {
            let format: String = arg(&args, "format")?;
            let path: String = arg(&args, "path")?;
            let conn = state.db.open().map_err(err)?;
            if format == "csv" {
                let dir = if path.trim().is_empty() {
                    export::default_export_dir(&state.settings())
                } else {
                    PathBuf::from(path)
                };
                let count = export::export_csv(&conn, &dir).map_err(err)?;
                to_value(ActionResult {
                    ok: true,
                    message: format!("已导出 {count} 条到 {}", dir.display()),
                })
            } else if format == "xlsx" {
                let target = if path.trim().is_empty() {
                    export::default_export_dir(&state.settings()).join("top5rr.xlsx")
                } else {
                    PathBuf::from(path)
                };
                let count = export::export_xlsx(&conn, &target).map_err(err)?;
                to_value(ActionResult {
                    ok: true,
                    message: format!("已导出 {count} 条到 {}", target.display()),
                })
            } else {
                Err("未知导出格式，使用 csv 或 xlsx".to_string())
            }
        }
        "data_dir" => to_value(
            state
                .db
                .path
                .parent()
                .unwrap_or(Path::new("."))
                .to_string_lossy()
                .to_string(),
        ),
        "library_stats" => {
            let conn = state.db.open().map_err(err)?;
            to_value(library::stats(&conn).map_err(err)?)
        }
        "list_library" => {
            let filter: library::LibraryFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(library::list(&conn, &filter).map_err(err)?)
        }
        "get_library_paper" => {
            let id: String = arg(&args, "id")?;
            let conn = state.db.open().map_err(err)?;
            to_value(library::detail(&conn, &id).map_err(err)?)
        }
        "list_library_authors" => {
            let filter: library::LibraryAuthorFilter = arg(&args, "filter")?;
            let conn = state.db.open().map_err(err)?;
            to_value(library::list_authors(&conn, &filter).map_err(err)?)
        }
        "journal_overview" => {
            let conn = state.db.open().map_err(err)?;
            to_value(library::journal_overview(&conn).map_err(err)?)
        }
        "set_journal_enabled" => {
            let code: String = arg(&args, "code")?;
            let enabled: bool = arg(&args, "enabled")?;
            let conn = state.db.open().map_err(err)?;
            library::set_journal_enabled(&conn, &code, enabled).map_err(err)?;
            to_value(library::journal_overview(&conn).map_err(err)?)
        }
        "set_journals_enabled" => {
            let codes: Vec<String> = arg(&args, "codes")?;
            let enabled: bool = arg(&args, "enabled")?;
            let conn = state.db.open().map_err(err)?;
            library::set_journals_enabled(&conn, &codes, enabled).map_err(err)?;
            to_value(library::journal_overview(&conn).map_err(err)?)
        }
        "get_library_author" => {
            let key: String = arg(&args, "key")?;
            let conn = state.db.open().map_err(err)?;
            to_value(library::author_detail(&conn, &key).map_err(err)?)
        }
        "start_library_sync" => {
            if state.library_running.swap(true, Ordering::SeqCst) {
                return Err("顶刊库同步已经在运行".to_string());
            }
            state.library_cancel.store(false, Ordering::SeqCst);
            let settings = state.settings();
            let db = state.db.clone();
            let cancel = state.library_cancel.clone();
            let running = state.library_running.clone();
            let max_pages: Option<i64> = opt_arg(&args, "max_pages")?;
            tokio::spawn(async move {
                let result = tokio::task::spawn_blocking(move || {
                    let progress =
                        Arc::new(|value: library::LibraryProgress| emit_event("library-progress", &value));
                    library::sync(&db, max_pages, cancel, progress)
                })
                .await;
                running.store(false, Ordering::SeqCst);
                match result {
                    Ok(Ok(summary)) => {
                        emit_event("library-done", &summary);
                        if settings.notification {
                            emit_notify("Paper Watch 顶刊库同步完成", &summary.message);
                        }
                    }
                    Ok(Err(error)) => {
                        emit_event("library-error", &err(error));
                    }
                    Err(error) => {
                        emit_event("library-error", &err(error));
                    }
                }
            });
            to_value(ActionResult {
                ok: true,
                message: "顶刊库同步已开始".to_string(),
            })
        }
        "cancel_library_sync" => {
            state.library_cancel.store(true, Ordering::SeqCst);
            to_value(ActionResult {
                ok: true,
                message: "已请求停止顶刊库同步".to_string(),
            })
        }
        _ => Err(format!("未知命令: {cmd}")),
    }
}

fn migrate_legacy(db: &db::Db) -> anyhow::Result<()> {
    use anyhow::Context;
    use rusqlite::OptionalExtension;
    let Ok(value) = std::env::var("RRWATCH_LEGACY_DB") else {
        return Ok(());
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(());
    }
    let legacy_path = PathBuf::from(value);
    if !legacy_path.is_file() || legacy_path == db.path {
        return Ok(());
    }
    let conn = db.open()?;
    let marker: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'legacy_merge_done'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if marker.is_some() {
        return Ok(());
    }
    let existing: i64 = conn.query_row(
        "SELECT (SELECT COUNT(*) FROM papers)
              + (SELECT COUNT(*) FROM library_papers)
              + (SELECT COUNT(*) FROM authors)
              + (SELECT COUNT(*) FROM review_queue)
              + (SELECT COUNT(*) FROM upstream_authors)",
        [],
        |row| row.get(0),
    )?;
    if existing > 0 {
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_merge_done', ?1)",
            [crate::core::text::now_iso()],
        )?;
        return Ok(());
    }
    conn.execute(
        "ATTACH DATABASE ?1 AS legacy",
        [legacy_path.to_string_lossy().as_ref()],
    )
    .with_context(|| format!("attach legacy {}", legacy_path.display()))?;
    let tx = conn.unchecked_transaction()?;
    const TABLES: [&str; 12] = [
        "journals",
        "papers",
        "authors",
        "upstream_authors",
        "review_queue",
        "paper_events",
        "sync_runs",
        "library_papers",
        "library_paper_authors",
        "library_authors",
        "settings",
        "meta",
    ];
    for table in TABLES.iter().rev() {
        tx.execute(&format!("DELETE FROM main.\"{table}\""), [])?;
    }
    for table in TABLES {
        let main_cols: Vec<String> = {
            let mut stmt = tx.prepare(&format!("PRAGMA main.table_info(\"{table}\")"))?;
            let columns = stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            columns
        };
        let legacy_cols: Vec<String> = {
            let mut stmt = tx.prepare(&format!("PRAGMA legacy.table_info(\"{table}\")"))?;
            let columns = stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            columns
        };
        if legacy_cols.is_empty() {
            continue;
        }
        let legacy_set: std::collections::HashSet<String> = legacy_cols.into_iter().collect();
        let columns: Vec<String> = main_cols
            .into_iter()
            .filter(|column| legacy_set.contains(column))
            .collect();
        if columns.is_empty() {
            continue;
        }
        let list = columns
            .iter()
            .map(|column| format!("\"{column}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "INSERT INTO main.\"{table}\" ({list}) SELECT {list} FROM legacy.\"{table}\" ORDER BY rowid"
        );
        tx.execute(&sql, [])
            .with_context(|| format!("copy legacy table {table}"))?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_merge_done', ?1)",
        [crate::core::text::now_iso()],
    )?;
    tx.commit()?;
    let _ = conn.execute("DETACH DATABASE legacy", []);
    Ok(())
}

#[tokio::main]
async fn main() {
    let db = db::Db::from_env();
    if let Err(error) = db.init() {
        eprintln!("paper-watch server init failed: {error:#}");
        std::process::exit(1);
    }
    if let Err(error) = migrate_legacy(&db) {
        eprintln!("paper-watch legacy migration failed: {error:#}");
        std::process::exit(1);
    }
    let state = match AppState::from_db(db) {
        Ok(state) => Arc::new(state),
        Err(error) => {
            eprintln!("paper-watch server init failed: {error:#}");
            std::process::exit(1);
        }
    };
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim().to_string();
        if line.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(error) => {
                write_json(&json!({
                    "type": "response",
                    "id": Value::Null,
                    "error": format!("invalid request: {error}"),
                }));
                continue;
            }
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let cmd = request
            .get("cmd")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let args = request.get("args").cloned().unwrap_or_else(|| json!({}));
        let state = state.clone();
        tokio::spawn(async move {
            match dispatch(&state, &cmd, args).await {
                Ok(result) => write_json(&json!({ "type": "response", "id": id, "result": result })),
                Err(error) => write_json(&json!({ "type": "response", "id": id, "error": error })),
            }
        });
    }
}
