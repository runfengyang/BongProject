use crate::core::models::{RunDetail, RunRow};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

fn row_to_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunRow> {
    Ok(RunRow {
        id: row.get(0)?,
        mode: row.get(1)?,
        started_at: row.get(2)?,
        finished_at: row.get(3)?,
        status: row.get(4)?,
        sources: row.get(5)?,
        fetched: row.get(6)?,
        failed: row.get(7)?,
        new_papers: row.get(8)?,
        changed_papers: row.get(9)?,
        candidates: row.get(10)?,
        error: row.get(11)?,
    })
}

pub fn start_run(conn: &Connection, mode: &str) -> Result<i64> {
    conn.execute(
        "INSERT INTO sync_runs (mode, started_at, status) VALUES (?, ?, 'running')",
        params![mode, crate::core::text::now_iso()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub struct RunFinish<'a> {
    pub status: &'a str,
    pub sources: i64,
    pub fetched: i64,
    pub failed: i64,
    pub new_papers: i64,
    pub changed_papers: i64,
    pub candidates: i64,
    pub error: &'a str,
    pub report: Option<Value>,
}

pub fn finish_run(conn: &Connection, id: i64, finish: RunFinish<'_>) -> Result<()> {
    conn.execute(
        "UPDATE sync_runs SET finished_at = ?, status = ?, sources = ?, fetched = ?, failed = ?,
           new_papers = ?, changed_papers = ?, candidates = ?, error = ?, report_json = ?
         WHERE id = ?",
        params![
            crate::core::text::now_iso(),
            finish.status,
            finish.sources,
            finish.fetched,
            finish.failed,
            finish.new_papers,
            finish.changed_papers,
            finish.candidates,
            finish.error,
            finish.report.map(|value| serde_json::to_string(&value)).transpose()?,
            id
        ],
    )?;
    Ok(())
}

pub fn list_runs(conn: &Connection, limit: usize) -> Result<Vec<RunRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, mode, started_at, COALESCE(finished_at, ''), status, sources, fetched, failed,
                new_papers, changed_papers, candidates, error
         FROM sync_runs ORDER BY id DESC LIMIT ?",
    )?;
    let rows = stmt
        .query_map([limit as i64], row_to_run)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn get_run(conn: &Connection, id: i64) -> Result<RunDetail> {
    let run = conn
        .query_row(
            "SELECT id, mode, started_at, COALESCE(finished_at, ''), status, sources, fetched, failed,
                    new_papers, changed_papers, candidates, error
             FROM sync_runs WHERE id = ?",
            [id],
            row_to_run,
        )
        .optional()?
        .with_context(|| format!("run {id} not found"))?;
    let report = conn
        .query_row("SELECT report_json FROM sync_runs WHERE id = ?", [id], |row| {
            row.get::<_, Option<String>>(0)
        })
        .ok()
        .flatten()
        .and_then(|value| serde_json::from_str::<Value>(&value).ok());
    Ok(RunDetail { run, report })
}
