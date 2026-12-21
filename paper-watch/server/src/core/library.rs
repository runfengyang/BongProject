use crate::core::db::{get_meta, set_meta, Db};
use crate::core::journals::{journal_field, journal_issn};
use crate::core::text::{name_key, now_iso, title_key};
use anyhow::{bail, Context, Result};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const MCP_URL: &str = "https://phds.io/mcp";
const PER_PAGE: i64 = 50;

#[derive(Debug, Clone, Serialize, Default)]
pub struct LibraryProgress {
    pub phase: String,
    pub done: i64,
    pub total: i64,
    pub current: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibrarySyncSummary {
    pub total: i64,
    pub upserted: i64,
    pub journals: i64,
    pub skipped: Vec<String>,
    pub message: String,
    pub elapsed_secs: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
struct PhdsAuthor {
    #[serde(default)]
    given: Option<String>,
    #[serde(default)]
    family: Option<String>,
    #[serde(default)]
    orcid: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct PhdsPaper {
    id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    authors: Vec<PhdsAuthor>,
    #[serde(default)]
    journal: Option<String>,
    #[serde(default)]
    year: Option<i64>,
    #[serde(default)]
    volume: Option<String>,
    #[serde(default)]
    issue: Option<String>,
    #[serde(default)]
    pages: Option<String>,
    #[serde(default)]
    doi: Option<String>,
    #[serde(default, rename = "abstract")]
    abstract_text: Option<String>,
    #[serde(default)]
    open_access: bool,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    bibtex_url: Option<String>,
    #[serde(default, rename = "type")]
    kind: Option<String>,
}

fn text(value: &Option<String>) -> String {
    value.clone().unwrap_or_default()
}

#[derive(Debug, Deserialize, Clone)]
struct Envelope {
    #[serde(default)]
    total: i64,
    #[serde(default)]
    pages: i64,
    #[serde(default)]
    papers: Vec<PhdsPaper>,
    #[serde(default)]
    unmatched_journals: Option<Vec<String>>,
}

fn client() -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("RRWatch/0.1 (local research dataset)")
        .build()
        .context("build phds client")
}

fn mcp_call(client: &reqwest::blocking::Client, name: &str, arguments: Value) -> Result<Value> {
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": name, "arguments": arguments }
    });
    let mut attempt = 0u32;
    let (status, text) = loop {
        match client.post(MCP_URL).json(&body).send() {
            Ok(response) => {
                let status = response.status();
                let text = response.text().unwrap_or_default();
                if (status.is_server_error() || status.as_u16() == 429) && attempt < 4 {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(700 * attempt as u64));
                    continue;
                }
                break (status, text);
            }
            Err(error) if attempt < 4 => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(700 * attempt as u64));
                let _ = error;
            }
            Err(error) => {
                return Err(error).context("call phds.io MCP (after retries)");
            }
        }
    };
    if !status.is_success() {
        bail!("phds.io {}: {}", status, text.chars().take(300).collect::<String>());
    }
    let payload: Value = serde_json::from_str(&text).context("parse MCP envelope")?;
    if let Some(error) = payload.get("error") {
        bail!("phds.io MCP error: {error}");
    }
    let result = payload.get("result").context("MCP response missing result")?;
    if result.get("isError").and_then(Value::as_bool).unwrap_or(false) {
        let message = result
            .get("content")
            .and_then(Value::as_array)
            .and_then(|items| items.first())
            .and_then(|item| item.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("unknown MCP tool error");
        bail!("phds.io 返回错误：{message}");
    }
    let content = result
        .get("content")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .and_then(|item| item.get("text"))
        .and_then(Value::as_str)
        .context("MCP response missing content text")?;
    serde_json::from_str(content.trim()).context("parse phds.io JSON payload")
}

fn search(client: &reqwest::blocking::Client, journals: &[String], page: i64) -> Result<Envelope> {
    let value = mcp_call(
        client,
        "search_papers",
        json!({
            "journals": journals,
            "page": page,
            "per_page": PER_PAGE,
            "sort": "oldest"
        }),
    )?;
    serde_json::from_value(value).context("decode phds.io search result")
}

/// phds.io resolves journal names itself; these are the names it actually knows.
fn phds_journal_name(name: &str) -> String {
    let key = name_key(name);
    match key.as_str() {
        "aejmacroeconomics" => "American Economic Journal: Macroeconomics".to_string(),
        "contemporaryaccountingreview" => "Contemporary Accounting Research".to_string(),
        "jeea" => "Journal of the European Economic Association".to_string(),
        "jpemicro" => "Journal of Political Economy Microeconomics".to_string(),
        "thejournalofeuropeaneconomicreview" | "journalofeuropeaneconomicreview" => {
            "European Economic Review".to_string()
        }
        _ => name.to_string(),
    }
}

fn journal_table(conn: &Connection) -> Result<Vec<(String, String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT code, name, field FROM journals WHERE code != 'Unspecified' ORDER BY core DESC, name",
    )?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn enabled_journal_table(conn: &Connection) -> Result<Vec<(String, String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT code, name, field FROM journals WHERE code != 'Unspecified' AND enabled = 1 ORDER BY core DESC, name",
    )?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn set_journal_enabled(conn: &Connection, code: &str, enabled: bool) -> Result<()> {
    set_journals_enabled(conn, &[code.to_string()], enabled)
}

pub fn set_journals_enabled(conn: &Connection, codes: &[String], enabled: bool) -> Result<()> {
    if codes.is_empty() {
        bail!("没有指定期刊");
    }
    let tx = conn.unchecked_transaction()?;
    for code in codes {
        let changed = tx.execute(
            "UPDATE journals SET enabled = ? WHERE code = ?",
            params![enabled as i64, code],
        )?;
        if changed == 0 {
            bail!("未找到期刊 {code}");
        }
    }
    tx.commit()?;
    Ok(())
}

fn journal_code_map(conn: &Connection) -> Result<HashMap<String, (String, String)>> {
    let mut map = HashMap::new();
    for (code, name, field) in journal_table(conn)? {
        map.entry(name_key(&name)).or_insert((code.clone(), field.clone()));
        map.entry(name_key(&code)).or_insert((code, field));
    }
    Ok(map)
}

fn author_parts(author: &PhdsAuthor) -> Option<(String, String, String, String, String)> {
    let given = author.given.clone().unwrap_or_default().trim().to_string();
    let family = author.family.clone().unwrap_or_default().trim().to_string();
    let orcid = author.orcid.clone().unwrap_or_default().trim().to_string();
    if given.is_empty() && family.is_empty() {
        return None;
    }
    let name = format!("{given} {family}").trim().to_string();
    let family_key = name_key(&family);
    if family_key == "anonymous" || family_key == "unknown" {
        return None;
    }
    let key = if orcid.is_empty() {
        format!("name:{}|{}", name_key(&family), name_key(&given))
    } else {
        format!("orcid:{orcid}")
    };
    Some((key, name, given, family, orcid))
}

pub fn ensure_search_index(conn: &Connection) -> Result<()> {
    if get_meta(conn, "library_authors_text_backfilled")?.is_none() {
        let tx = conn.unchecked_transaction()?;
        let rows = {
            let mut stmt = tx.prepare("SELECT id, authors_json FROM library_papers WHERE authors_text = ''")?;
            stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        {
            let mut update = tx.prepare("UPDATE library_papers SET authors_text = ? WHERE id = ?")?;
            for (id, authors_json) in rows {
                let authors_text = authors_from_json(&authors_json).join("; ");
                update.execute(params![authors_text, id])?;
            }
        }
        tx.commit()?;
        set_meta(conn, "library_authors_text_backfilled", "1")?;
    }

    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
            title, authors_text, abstract, doi,
            content='library_papers', content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS library_fts_ai AFTER INSERT ON library_papers BEGIN
            INSERT INTO library_fts(rowid, title, authors_text, abstract, doi)
            VALUES (new.rowid, new.title, new.authors_text, new.abstract, new.doi);
        END;
        CREATE TRIGGER IF NOT EXISTS library_fts_ad AFTER DELETE ON library_papers BEGIN
            INSERT INTO library_fts(library_fts, rowid, title, authors_text, abstract, doi)
            VALUES ('delete', old.rowid, old.title, old.authors_text, old.abstract, old.doi);
        END;
        CREATE TRIGGER IF NOT EXISTS library_fts_au AFTER UPDATE ON library_papers BEGIN
            INSERT INTO library_fts(library_fts, rowid, title, authors_text, abstract, doi)
            VALUES ('delete', old.rowid, old.title, old.authors_text, old.abstract, old.doi);
            INSERT INTO library_fts(rowid, title, authors_text, abstract, doi)
            VALUES (new.rowid, new.title, new.authors_text, new.abstract, new.doi);
        END;
        CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
            title, authors_json, evidence_excerpt,
            content='papers', content_rowid='row_id',
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS papers_fts_ai AFTER INSERT ON papers BEGIN
            INSERT INTO papers_fts(rowid, title, authors_json, evidence_excerpt)
            VALUES (new.row_id, new.title, new.authors_json, new.evidence_excerpt);
        END;
        CREATE TRIGGER IF NOT EXISTS papers_fts_ad AFTER DELETE ON papers BEGIN
            INSERT INTO papers_fts(papers_fts, rowid, title, authors_json, evidence_excerpt)
            VALUES ('delete', old.row_id, old.title, old.authors_json, old.evidence_excerpt);
        END;
        CREATE TRIGGER IF NOT EXISTS papers_fts_au AFTER UPDATE ON papers BEGIN
            INSERT INTO papers_fts(papers_fts, rowid, title, authors_json, evidence_excerpt)
            VALUES ('delete', old.row_id, old.title, old.authors_json, old.evidence_excerpt);
            INSERT INTO papers_fts(rowid, title, authors_json, evidence_excerpt)
            VALUES (new.row_id, new.title, new.authors_json, new.evidence_excerpt);
        END;",
    )?;

    let papers: i64 = conn.query_row("SELECT COUNT(*) FROM library_papers", [], |row| row.get(0))?;
    let indexed: i64 = conn.query_row("SELECT COUNT(*) FROM library_fts_docsize", [], |row| row.get(0))?;
    if papers != indexed {
        conn.execute("INSERT INTO library_fts(library_fts) VALUES('rebuild')", [])?;
    }

    let rr_papers: i64 = conn.query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))?;
    let rr_indexed: i64 = conn.query_row("SELECT COUNT(*) FROM papers_fts_docsize", [], |row| row.get(0))?;
    if rr_papers != rr_indexed {
        conn.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild')", [])?;
    }
    Ok(())
}

fn upsert_page(conn: &mut Connection, papers: &[PhdsPaper], codes: &HashMap<String, (String, String)>, stamp: &str) -> Result<usize> {
    let tx = conn.transaction()?;
    let mut count = 0usize;
    for paper in papers {
        let title = text(&paper.title);
        let journal = text(&paper.journal);
        if paper.id.trim().is_empty() || title.trim().is_empty() {
            continue;
        }
        let (code, field) = codes
            .get(&name_key(&journal))
            .cloned()
            .unwrap_or_else(|| (journal.clone(), "Extended".to_string()));
        let authors_json = serde_json::to_string(&paper.authors)?;
        let authors_text = authors_from_json(&authors_json).join("; ");
        let raw = serde_json::to_string(paper)?;
        tx.execute(
            "INSERT INTO library_papers
             (id, title, title_key, authors_json, authors_text, journal, journal_code, field, year, volume, issue, pages,
              doi, abstract, open_access, url, bibtex_url, type, fetched_at, updated_at, raw_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19, ?20)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               title_key = excluded.title_key,
               authors_json = excluded.authors_json,
               authors_text = excluded.authors_text,
               journal = excluded.journal,
               journal_code = excluded.journal_code,
               field = excluded.field,
               year = excluded.year,
               volume = excluded.volume,
               issue = excluded.issue,
               pages = excluded.pages,
               doi = excluded.doi,
               abstract = excluded.abstract,
               open_access = excluded.open_access,
               url = excluded.url,
               bibtex_url = excluded.bibtex_url,
               type = excluded.type,
               fetched_at = excluded.fetched_at,
               updated_at = excluded.updated_at,
               raw_json = excluded.raw_json",
            params![
                paper.id,
                title,
                title_key(&title),
                authors_json,
                authors_text,
                journal,
                code,
                field,
                paper.year,
                text(&paper.volume),
                text(&paper.issue),
                text(&paper.pages),
                text(&paper.doi),
                text(&paper.abstract_text),
                paper.open_access as i64,
                text(&paper.url),
                text(&paper.bibtex_url),
                text(&paper.kind),
                stamp,
                raw
            ],
        )?;
        tx.execute("DELETE FROM library_paper_authors WHERE paper_id = ?", [&paper.id])?;
        for (index, author) in paper.authors.iter().enumerate() {
            if let Some((key, name, given, family, orcid)) = author_parts(author) {
                tx.execute(
                    "INSERT OR REPLACE INTO library_paper_authors
                     (paper_id, author_key, name, given, family, orcid, position)
                     VALUES (?, ?, ?, ?, ?, ?, ?)",
                    params![paper.id, key, name, given, family, orcid, index as i64],
                )?;
            }
        }
        count += 1;
    }
    tx.commit()?;
    Ok(count)
}

pub fn rebuild_authors(conn: &Connection) -> Result<i64> {
    let stamp = now_iso();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM library_paper_authors WHERE TRIM(name) = ''
         OR LOWER(TRIM(family)) IN ('anonymous', 'unknown')",
        [],
    )?;
    tx.execute("DELETE FROM library_authors", [])?;
    tx.execute(
        "INSERT INTO library_authors
         (author_key, name, given, family, orcid, papers, first_year, last_year, updated_at)
         SELECT pa.author_key,
                MAX(pa.name),
                MAX(pa.given),
                MAX(pa.family),
                COALESCE(MAX(NULLIF(pa.orcid, '')), ''),
                COUNT(DISTINCT pa.paper_id),
                MIN(lp.year),
                MAX(lp.year),
                ?1
         FROM library_paper_authors pa
         JOIN library_papers lp ON lp.id = pa.paper_id
         GROUP BY pa.author_key",
        [stamp],
    )?;
    let count: i64 = tx.query_row("SELECT COUNT(*) FROM library_authors", [], |row| row.get(0))?;
    tx.commit()?;
    Ok(count)
}

pub fn sync(
    db: &Db,
    max_pages: Option<i64>,
    cancel: Arc<AtomicBool>,
    progress: Arc<dyn Fn(LibraryProgress) + Send + Sync>,
) -> Result<LibrarySyncSummary> {
    let started = Instant::now();
    let mut conn = db.open()?;
    let table = enabled_journal_table(&conn)?;
    if table.is_empty() {
        bail!("期刊表为空或已全部停用");
    }
    let phds_journals: Vec<(String, String, String)> = table
        .iter()
        .filter(|(code, _, _)| journal_issn(code).is_empty())
        .cloned()
        .collect();
    let crossref_journals: Vec<(String, String, String)> = table
        .iter()
        .filter(|(code, _, _)| !journal_issn(code).is_empty())
        .cloned()
        .collect();
    let mut wanted = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (_code, name, _field) in &phds_journals {
        let phds_name = phds_journal_name(name);
        if seen.insert(phds_name.clone()) {
            wanted.push(phds_name);
        }
    }

    let http = client()?;
    let mut unmatched: Vec<String> = Vec::new();
    let mut pages = 0i64;
    let mut first_total = 0i64;
    if !wanted.is_empty() {
        progress(LibraryProgress {
            phase: "probe".into(),
            done: 0,
            total: 0,
            current: "连接 phds.io".into(),
        });
        let mut first = search(&http, &wanted, 1)?;
        unmatched = first.unmatched_journals.clone().unwrap_or_default();
        if !unmatched.is_empty() {
            wanted.retain(|name| !unmatched.iter().any(|item| item.eq_ignore_ascii_case(name)));
            if !wanted.is_empty() {
                first = search(&http, &wanted, 1)?;
            }
        }
        first_total = first.total;
        pages = if first.pages > 0 {
            first.pages
        } else {
            (first.total + PER_PAGE - 1) / PER_PAGE
        };
    }

    // Ascending order keeps page boundaries stable, so a cancelled full sync can
    // resume from the last committed page instead of starting over.
    let signature = crate::core::text::short_hash(&wanted.join("|"), 16);
    let saved_signature = get_meta(&conn, "library_sync_signature")?;
    let saved_page: i64 = get_meta(&conn, "library_sync_page")?
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let resume = if !wanted.is_empty() && saved_signature.as_deref() == Some(signature.as_str()) {
        saved_page.clamp(0, pages)
    } else {
        0
    };
    let start_page = resume + 1;
    let end_page = match max_pages {
        Some(limit) => (start_page + limit.max(1) - 1).min(pages),
        None => pages,
    };

    let codes = journal_code_map(&conn)?;
    let run_id: i64 = {
        let stamp = now_iso();
        conn.execute(
            "INSERT INTO sync_runs (mode, started_at, status, sources) VALUES ('library', ?, 'running', ?)",
            params![stamp, (wanted.len() + crossref_journals.len()) as i64],
        )?;
        conn.last_insert_rowid()
    };
    set_meta(&conn, "library_sync_signature", &signature)?;

    let mut upserted = 0i64;
    let mut cancelled = false;
    let mut error_text = String::new();
    let stamp = now_iso();
    if !wanted.is_empty() && start_page <= end_page {
        for page in start_page..=end_page {
            if cancel.load(Ordering::SeqCst) {
                cancelled = true;
                break;
            }
            let envelope = match search(&http, &wanted, page) {
                Ok(value) => value,
                Err(error) => {
                    error_text = format!("{error:#}");
                    break;
                }
            };
            upserted += upsert_page(&mut conn, &envelope.papers, &codes, &stamp)? as i64;
            set_meta(&conn, "library_sync_page", &page.to_string())?;
            progress(LibraryProgress {
                phase: "fetch".into(),
                done: page,
                total: pages,
                current: format!("第 {page}/{pages} 页 · 本次 {upserted} 篇"),
            });
            if page < end_page {
                std::thread::sleep(Duration::from_millis(80));
            }
        }
    }

    let mut crossref_completed = 0usize;
    let mut crossref_total = 0i64;
    let mut crossref_error = String::new();
    if !cancelled && !crossref_journals.is_empty() {
        let journal_count = crossref_journals.len();
        for (index, (code, name, _field)) in crossref_journals.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                cancelled = true;
                break;
            }
            let issn = journal_issn(code);
            if issn.is_empty() {
                continue;
            }
            let meta_key = format!("crossref_synced_{code}");
            let from_date = get_meta(&conn, &meta_key)?
                .and_then(|value| chrono::NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d").ok())
                .map(|date| (date - chrono::Duration::days(7)).format("%Y-%m-%d").to_string());
            let mut cursor = "*".to_string();
            let mut journal_upserted = 0i64;
            let mut journal_total = 0i64;
            let mut journal_ok = true;
            loop {
                if cancel.load(Ordering::SeqCst) {
                    cancelled = true;
                    break;
                }
                let envelope = match crossref_page(&http, issn, &cursor, from_date.as_deref()) {
                    Ok(value) => value,
                    Err(error) => {
                        journal_ok = false;
                        crossref_error = format!("{name}：{error:#}");
                        break;
                    }
                };
                journal_total = envelope.message.total_results;
                if envelope.message.items.is_empty() {
                    break;
                }
                let papers: Vec<PhdsPaper> = envelope
                    .message
                    .items
                    .iter()
                    .filter_map(|item| crossref_paper(item, name))
                    .collect();
                let count = upsert_page(&mut conn, &papers, &codes, &stamp)? as i64;
                upserted += count;
                journal_upserted += count;
                progress(LibraryProgress {
                    phase: "crossref".into(),
                    done: index as i64,
                    total: journal_count as i64,
                    current: format!(
                        "CrossRef {}/{} · {name} · 本次 {journal_upserted} 篇",
                        index + 1,
                        journal_count
                    ),
                });
                let next = envelope.message.next_cursor.unwrap_or_default();
                if next.is_empty() || next == cursor {
                    break;
                }
                cursor = next;
                std::thread::sleep(Duration::from_millis(120));
            }
            if journal_ok && !cancelled {
                let today = chrono::Local::now().format("%Y-%m-%d").to_string();
                set_meta(&conn, &meta_key, &today)?;
                crossref_total += journal_total;
                crossref_completed += 1;
                progress(LibraryProgress {
                    phase: "crossref".into(),
                    done: (index + 1) as i64,
                    total: journal_count as i64,
                    current: format!("CrossRef {}/{} · {name} · 完成", index + 1, journal_count),
                });
            } else if !journal_ok {
                break;
            }
        }
    }

    let author_count = if upserted > 0
        || cancelled
        || !error_text.is_empty()
        || !crossref_error.is_empty()
    {
        rebuild_authors(&conn)?
    } else {
        let existing: i64 =
            conn.query_row("SELECT COUNT(*) FROM library_authors", [], |row| row.get(0))?;
        if existing == 0 {
            rebuild_authors(&conn)?
        } else {
            existing
        }
    };
    let library_total: i64 =
        conn.query_row("SELECT COUNT(*) FROM library_papers", [], |row| row.get(0))?;
    let finished = !cancelled
        && error_text.is_empty()
        && crossref_error.is_empty()
        && end_page >= pages
        && crossref_completed == crossref_journals.len();
    if finished {
        set_meta(&conn, "library_synced_at", &now_iso())?;
        set_meta(&conn, "library_total", &library_total.to_string())?;
        set_meta(&conn, "library_sync_page", &pages.to_string())?;
    }
    let combined_error = [error_text.clone(), crossref_error.clone()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("；");
    let status = if cancelled {
        "cancelled"
    } else if !combined_error.is_empty() {
        "error"
    } else {
        "ok"
    };
    conn.execute(
        "UPDATE sync_runs SET finished_at = ?, status = ?, fetched = ?, failed = 0,
         new_papers = ?, error = ?, report_json = ? WHERE id = ?",
        params![
            now_iso(),
            status,
            upserted,
            upserted,
            combined_error,
            json!({
                "authors": author_count,
                "journals": wanted.len() + crossref_journals.len(),
                "skipped": unmatched,
                "crossref_journals": crossref_completed,
                "start_page": start_page,
                "end_page": end_page
            })
            .to_string(),
            run_id
        ],
    )?;

    let elapsed_secs = started.elapsed().as_secs() as i64;
    let mut message = format!(
        "顶刊库：本次 {upserted} 篇，库内 {library_total} 篇 / {} 本期刊 / {author_count} 位作者",
        wanted.len() + crossref_journals.len()
    );
    if !finished && !cancelled && combined_error.is_empty() {
        message.push_str(&format!("（已到页数上限，下次从第 {} 页继续）", end_page + 1));
    }
    if !unmatched.is_empty() {
        message.push_str(&format!("；phds.io 未收录：{}", unmatched.join("、")));
    }
    if cancelled {
        message.push_str("（已取消，保留已同步部分）");
    }
    if !combined_error.is_empty() {
        message.push_str(&format!("；中断：{combined_error}"));
    }
    Ok(LibrarySyncSummary {
        total: first_total + crossref_total,
        upserted,
        journals: (wanted.len() + crossref_journals.len()) as i64,
        skipped: unmatched,
        message,
        elapsed_secs,
    })
}

const CROSSREF_MAILTO: &str = "rrwatch@example.com";

#[derive(Debug, Deserialize)]
struct CrossrefMessage {
    #[serde(default, rename = "total-results")]
    total_results: i64,
    #[serde(default, rename = "next-cursor")]
    next_cursor: Option<String>,
    #[serde(default)]
    items: Vec<Value>,
}

#[derive(Debug, Deserialize)]
struct CrossrefEnvelope {
    message: CrossrefMessage,
}

fn crossref_page(
    client: &reqwest::blocking::Client,
    issn: &str,
    cursor: &str,
    from_date: Option<&str>,
) -> Result<CrossrefEnvelope> {
    let mut filter = String::from("type:journal-article");
    if let Some(date) = from_date {
        filter.push_str(&format!(",from-pub-date:{date}"));
    }
    let url = format!("https://api.crossref.org/journals/{issn}/works");
    let mut attempt = 0u32;
    let body = loop {
        let response = client
            .get(&url)
            .query(&[
                ("filter", filter.as_str()),
                ("rows", "500"),
                ("cursor", cursor),
                (
                    "select",
                    "DOI,title,author,issued,published,volume,issue,page,abstract,type",
                ),
                ("mailto", CROSSREF_MAILTO),
            ])
            .send();
        match response {
            Ok(response) => {
                let status = response.status();
                if (status.is_server_error() || status.as_u16() == 429) && attempt < 4 {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(800 * attempt as u64));
                    continue;
                }
                if !status.is_success() {
                    let text = response.text().unwrap_or_default();
                    bail!(
                        "crossref {}: {}",
                        status,
                        text.chars().take(200).collect::<String>()
                    );
                }
                break response.text().context("read crossref response")?;
            }
            Err(error) if attempt < 4 => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(800 * attempt as u64));
                let _ = error;
            }
            Err(error) => return Err(error).context("call crossref works API (after retries)"),
        }
    };
    serde_json::from_str(&body).context("parse crossref payload")
}

fn strip_markup(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn crossref_year(item: &Value) -> Option<i64> {
    for field in ["issued", "published", "published-print", "published-online"] {
        if let Some(year) = item
            .get(field)
            .and_then(|value| value.get("date-parts"))
            .and_then(Value::as_array)
            .and_then(|parts| parts.first())
            .and_then(Value::as_array)
            .and_then(|first| first.first())
            .and_then(Value::as_i64)
        {
            return Some(year);
        }
    }
    None
}

fn crossref_paper(item: &Value, journal_name: &str) -> Option<PhdsPaper> {
    let doi = item
        .get("DOI")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if doi.is_empty() {
        return None;
    }
    let title = item
        .get("title")
        .and_then(Value::as_array)
        .and_then(|titles| titles.first())
        .and_then(Value::as_str)
        .map(strip_markup)
        .unwrap_or_default();
    if title.is_empty() {
        return None;
    }
    let authors = item
        .get("author")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|author| {
                    let given = author.get("given").and_then(Value::as_str).map(str::to_string);
                    let family = author.get("family").and_then(Value::as_str).map(str::to_string);
                    let orcid = author
                        .get("ORCID")
                        .and_then(Value::as_str)
                        .map(|value| {
                            value
                                .trim_start_matches("https://orcid.org/")
                                .trim_start_matches("http://orcid.org/")
                                .to_string()
                        });
                    if given.is_none() && family.is_none() {
                        return None;
                    }
                    Some(PhdsAuthor { given, family, orcid })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let field = |name: &str| item.get(name).and_then(Value::as_str).map(str::to_string);
    let abstract_text = item
        .get("abstract")
        .and_then(Value::as_str)
        .map(strip_markup)
        .filter(|value| !value.is_empty());
    Some(PhdsPaper {
        id: format!("doi:{}", doi.to_lowercase()),
        title: Some(title),
        authors,
        journal: Some(journal_name.to_string()),
        year: crossref_year(item),
        volume: field("volume"),
        issue: field("issue"),
        pages: field("page"),
        doi: Some(doi.clone()),
        abstract_text,
        open_access: false,
        url: Some(format!("https://doi.org/{doi}")),
        bibtex_url: None,
        kind: field("type"),
    })
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LibraryFilter {
    pub query: Option<String>,
    pub journal: Option<String>,
    pub field: Option<String>,
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
    pub open_access: Option<bool>,
    pub rr_only: Option<bool>,
    pub scope: Option<String>,
    pub sort: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryRow {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub abstract_text: String,
    pub journal: String,
    pub journal_code: String,
    pub year: Option<i64>,
    pub doi: String,
    pub open_access: bool,
    pub has_pdf: bool,
    pub rr_status: String,
    pub rr_row_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryPage {
    pub items: Vec<LibraryRow>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct LibraryJournalCount {
    pub code: String,
    pub name: String,
    pub field: String,
    pub enabled: bool,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct LibraryYearCount {
    pub year: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct LibraryStats {
    pub papers: i64,
    pub authors: i64,
    pub journals: i64,
    pub first_year: i64,
    pub last_year: i64,
    pub open_access: i64,
    pub rr_linked: i64,
    pub rr_records: i64,
    pub synced_at: String,
    pub by_journal: Vec<LibraryJournalCount>,
    pub by_year: Vec<LibraryYearCount>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct RrLink {
    pub row_id: i64,
    pub status: String,
    pub status_group: String,
    pub evidence_url: String,
    pub paper_url: String,
    pub first_seen: String,
    pub source_author: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryDetail {
    pub paper: LibraryRow,
    pub abstract_text: String,
    pub url: String,
    pub bibtex_url: String,
    pub volume: String,
    pub issue: String,
    pub pages: String,
    pub kind: String,
    pub pdf_path: String,
    pub rr: Option<RrLink>,
}

fn authors_from_json(value: &str) -> Vec<String> {
    if let Ok(names) = serde_json::from_str::<Vec<String>>(value) {
        return names.into_iter().filter(|name| !name.trim().is_empty()).collect();
    }
    serde_json::from_str::<Vec<PhdsAuthor>>(value)
        .unwrap_or_default()
        .into_iter()
        .map(|author| {
            let given = author.given.unwrap_or_default();
            let family = author.family.unwrap_or_default();
            format!("{given} {family}").trim().to_string()
        })
        .filter(|name| !name.is_empty())
        .collect()
}

fn row_from_query(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryRow> {
    let authors_json: String = row.get(2)?;
    Ok(LibraryRow {
        id: row.get(0)?,
        title: row.get(1)?,
        authors: authors_from_json(&authors_json),
        abstract_text: row.get(3)?,
        journal: row.get(4)?,
        journal_code: row.get(5)?,
        year: row.get(6)?,
        doi: row.get(7)?,
        open_access: row.get::<_, i64>(8)? != 0,
        has_pdf: row.get::<_, i64>(9)? != 0,
        rr_status: row.get::<_, Option<String>>(10)?.unwrap_or_default(),
        rr_row_id: row.get(11)?,
    })
}

const ROW_COLUMNS: &str = "lp.id, lp.title, lp.authors_json, substr(lp.abstract, 1, 700), lp.journal, lp.journal_code, lp.year, lp.doi, lp.open_access, (lp.pdf_path != ''),
    (SELECT p.status FROM papers p WHERE p.title_key = lp.title_key AND p.journal = lp.journal_code AND p.upstream_present = 1 ORDER BY p.row_id DESC LIMIT 1),
    (SELECT p.row_id FROM papers p WHERE p.title_key = lp.title_key AND p.journal = lp.journal_code AND p.upstream_present = 1 ORDER BY p.row_id DESC LIMIT 1)";

const COMBINED_RR_CTE: &str = "rr AS (
    SELECT title_key, journal, status, row_id FROM (
        SELECT p.title_key, p.journal, p.status, p.row_id,
               ROW_NUMBER() OVER (PARTITION BY p.title_key, p.journal ORDER BY p.row_id DESC) AS rn
        FROM papers p WHERE p.upstream_present = 1
    ) WHERE rn = 1
)";

const COMBINED_CTES: &str = "rr AS (
    SELECT title_key, journal, status, row_id FROM (
        SELECT p.title_key, p.journal, p.status, p.row_id,
               ROW_NUMBER() OVER (PARTITION BY p.title_key, p.journal ORDER BY p.row_id DESC) AS rn
        FROM papers p WHERE p.upstream_present = 1
    ) WHERE rn = 1
),
combined AS (
    SELECT lp.rowid AS rid, lp.id AS id, lp.title AS title, lp.authors_json AS authors_json, lp.field AS field, lp.journal AS journal,
           lp.journal_code AS journal_code, lp.year AS year, lp.doi AS doi, lp.open_access AS open_access,
           (lp.pdf_path != '') AS has_pdf, lp.abstract AS abstract, 'library' AS source, rr.status AS rr_status, rr.row_id AS rr_row_id
    FROM library_papers lp
    LEFT JOIN rr ON rr.title_key = lp.title_key AND rr.journal = lp.journal_code
    UNION ALL
    SELECT NULL AS rid, 'rr:' || p.row_id AS id, p.title AS title, p.authors_json AS authors_json,
           COALESCE((SELECT j.field FROM journals j WHERE j.code = p.journal LIMIT 1), '') AS field,
           COALESCE(NULLIF(p.journal_name, ''), p.journal) AS journal, p.journal AS journal_code,
           NULL AS year, '' AS doi, 0 AS open_access, 0 AS has_pdf,
           p.evidence_excerpt AS abstract, 'rr' AS source, p.status AS rr_status, p.row_id AS rr_row_id
    FROM papers p
    WHERE p.upstream_present = 1
      AND NOT EXISTS (SELECT 1 FROM library_papers lp2 WHERE lp2.title_key = p.title_key AND lp2.journal_code = p.journal)
)";

fn search_terms(query: &str) -> Vec<String> {
    let mut terms = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in query.chars() {
        match ch {
            '"' => {
                if !current.trim().is_empty() {
                    terms.push(current.trim().to_string());
                    current.clear();
                }
                quoted = !quoted;
            }
            c if c.is_whitespace() && !quoted => {
                if !current.trim().is_empty() {
                    terms.push(current.trim().to_string());
                    current.clear();
                }
            }
            c => current.push(c),
        }
    }
    if !current.trim().is_empty() {
        terms.push(current.trim().to_string());
    }
    terms
}

struct QueryTerm {
    text: String,
    phrase: bool,
}

fn parse_query_terms(query: &str) -> Vec<QueryTerm> {
    let mut terms = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in query.chars() {
        if ch == '"' {
            let text = current.trim().to_string();
            if !text.is_empty() {
                terms.push(QueryTerm { text, phrase: quoted });
            }
            current.clear();
            quoted = !quoted;
            continue;
        }
        if ch.is_whitespace() && !quoted {
            let text = current.trim().to_string();
            if !text.is_empty() {
                terms.push(QueryTerm { text, phrase: false });
                current.clear();
            }
            continue;
        }
        current.push(ch);
    }
    let text = current.trim().to_string();
    if !text.is_empty() {
        terms.push(QueryTerm { text, phrase: quoted });
    }
    terms
}

fn fts_expression(query: &str) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    for term in parse_query_terms(query) {
        if !term.text.chars().any(|c| c.is_alphanumeric()) {
            continue;
        }
        let escaped = term.text.replace('"', "\"\"");
        let alnum_only = term.text.chars().all(|c| c.is_alphanumeric() || c == '_');
        let len = term.text.chars().filter(|c| c.is_alphanumeric()).count();
        let part = if term.phrase {
            format!("\"{escaped}\"")
        } else if term.text.eq_ignore_ascii_case("ai") {
            "(\"ai\" OR \"artificial intelligence\")".to_string()
        } else if alnum_only && len >= 3 {
            format!("\"{escaped}\"*")
        } else {
            format!("\"{escaped}\"")
        };
        parts.push(part);
        if parts.len() >= 16 {
            break;
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

fn escape_like(value: &str) -> String {
    value.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

fn where_clause(filter: &LibraryFilter, fts_active: bool) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
    let mut sql = String::from(" WHERE 1 = 1");
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if !fts_active {
        if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
            let terms = search_terms(query);
            if !terms.is_empty() {
                let mut groups = Vec::new();
                let mut like_args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
                for term in &terms {
                    let like = format!("%{}%", escape_like(term));
                    groups.push(
                        "(c.title LIKE ? ESCAPE '\\' OR c.authors_json LIKE ? ESCAPE '\\' \
                         OR c.abstract LIKE ? ESCAPE '\\' OR c.doi LIKE ? ESCAPE '\\')"
                            .to_string(),
                    );
                    for _ in 0..4 {
                        like_args.push(Box::new(like.clone()));
                    }
                }
                sql.push_str(&format!(" AND ({})", groups.join(" AND ")));
                args.extend(like_args);
            }
        }
    }
    if let Some(journal) = filter.journal.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        sql.push_str(" AND c.journal_code = ?");
        args.push(Box::new(journal.clone()));
    }
    sql.push_str(" AND c.journal_code NOT IN (SELECT code FROM journals WHERE enabled = 0)");
    if let Some(field) = filter.field.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        sql.push_str(" AND c.field = ?");
        args.push(Box::new(field.clone()));
    }
    if let Some(year) = filter.year_from {
        sql.push_str(" AND c.year >= ?");
        args.push(Box::new(year));
    }
    if let Some(year) = filter.year_to {
        sql.push_str(" AND c.year <= ?");
        args.push(Box::new(year));
    }
    if filter.open_access.unwrap_or(false) {
        sql.push_str(" AND c.open_access = 1");
    }
    if filter.rr_only.unwrap_or(false) {
        sql.push_str(" AND c.rr_status != ''");
    }
    match filter.scope.as_deref() {
        Some("library") => sql.push_str(" AND c.source = 'library'"),
        Some("rr") => sql.push_str(" AND c.rr_status != ''"),
        _ => {}
    }
    (sql, args)
}

pub fn list(conn: &Connection, filter: &LibraryFilter) -> Result<LibraryPage> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let query_text = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|query| !query.is_empty());
    let rr_scope = filter.rr_only.unwrap_or(false) || filter.scope.as_deref() == Some("rr");
    if rr_scope || query_text.is_some() {
        return list_legacy(conn, filter, page, page_size);
    }
    list_fast(conn, filter, page, page_size)
}

fn disabled_journal_codes(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT code FROM journals WHERE enabled = 0")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn push_disabled_filter(
    sql: &mut String,
    column: &str,
    disabled: &[String],
    args: &mut Vec<SqlValue>,
) {
    if disabled.is_empty() {
        return;
    }
    let placeholders = vec!["?"; disabled.len()].join(", ");
    sql.push_str(&format!(" AND {column} NOT IN ({placeholders})"));
    for code in disabled {
        args.push(SqlValue::Text(code.clone()));
    }
}

fn list_fast(
    conn: &Connection,
    filter: &LibraryFilter,
    page: i64,
    page_size: i64,
) -> Result<LibraryPage> {
    let disabled = disabled_journal_codes(conn)?;
    let offset = (page - 1) * page_size;
    let branch_limit = offset + page_size;
    let journal = filter
        .journal
        .as_ref()
        .filter(|value| !value.is_empty() && *value != "all");
    let field = filter
        .field
        .as_ref()
        .filter(|value| !value.is_empty() && *value != "all");
    let open_access = filter.open_access.unwrap_or(false);

    let mut lib_where = String::from(" WHERE 1 = 1");
    let mut lib_args: Vec<SqlValue> = Vec::new();
    push_disabled_filter(&mut lib_where, "lp.journal_code", &disabled, &mut lib_args);
    if let Some(journal) = journal {
        lib_where.push_str(" AND lp.journal_code = ?");
        lib_args.push(SqlValue::Text(journal.clone()));
    }
    if let Some(field) = field {
        lib_where.push_str(" AND lp.field = ?");
        lib_args.push(SqlValue::Text(field.clone()));
    }
    if let Some(year) = filter.year_from {
        lib_where.push_str(" AND lp.year >= ?");
        lib_args.push(SqlValue::Integer(year));
    }
    if let Some(year) = filter.year_to {
        lib_where.push_str(" AND lp.year <= ?");
        lib_args.push(SqlValue::Integer(year));
    }
    if open_access {
        lib_where.push_str(" AND lp.open_access = 1");
    }

    let include_rr = filter.scope.as_deref() != Some("library")
        && !open_access
        && filter.year_from.is_none()
        && filter.year_to.is_none();
    let mut rr_where = String::from(" WHERE p.upstream_present = 1");
    let mut rr_args: Vec<SqlValue> = Vec::new();
    if include_rr {
        push_disabled_filter(&mut rr_where, "p.journal", &disabled, &mut rr_args);
        rr_where.push_str(
            " AND NOT EXISTS (SELECT 1 FROM library_papers lp2
               WHERE lp2.title_key = p.title_key AND lp2.journal_code = p.journal)",
        );
        if let Some(journal) = journal {
            rr_where.push_str(" AND p.journal = ?");
            rr_args.push(SqlValue::Text(journal.clone()));
        }
        if let Some(field) = field {
            rr_where.push_str(" AND p.journal IN (SELECT j.code FROM journals j WHERE j.field = ?)");
            rr_args.push(SqlValue::Text(field.clone()));
        }
    }

    let sort = filter.sort.as_deref();
    let (lib_order, outer_order) = match sort {
        Some("oldest") => (
            "(lp.year IS NULL), lp.year ASC, lp.title COLLATE NOCASE ASC",
            "(c.year IS NULL), c.year ASC, c.title COLLATE NOCASE ASC",
        ),
        Some("title") => ("lp.title COLLATE NOCASE ASC", "c.title COLLATE NOCASE ASC"),
        _ => (
            "(lp.year IS NULL), lp.year DESC, lp.title COLLATE NOCASE ASC",
            "(c.year IS NULL), c.year DESC, c.title COLLATE NOCASE ASC",
        ),
    };

    let count_sql = format!("SELECT COUNT(*) FROM library_papers lp{lib_where}");
    let lib_count: i64 = {
        let refs: Vec<&dyn rusqlite::ToSql> =
            lib_args.iter().map(|value| value as &dyn rusqlite::ToSql).collect();
        conn.query_row(&count_sql, refs.as_slice(), |row| row.get(0))?
    };

    if include_rr {
        let count_rr_sql = format!("SELECT COUNT(*) FROM papers p{rr_where}");
        let rr_count: i64 = {
            let refs: Vec<&dyn rusqlite::ToSql> =
                rr_args.iter().map(|value| value as &dyn rusqlite::ToSql).collect();
            conn.query_row(&count_rr_sql, refs.as_slice(), |row| row.get(0))?
        };
        let lib_keys = format!(
            "SELECT lp.rowid AS rid, lp.year AS year, lp.title AS title
             FROM library_papers lp{lib_where} ORDER BY {lib_order} LIMIT ?"
        );
        let rr_keys = format!(
            "SELECT p.row_id AS rid, p.title AS title FROM papers p{rr_where} ORDER BY p.title COLLATE NOCASE ASC LIMIT ?"
        );
        let keys_sql = format!(
            "SELECT c.source, c.rid FROM (
               SELECT 0 AS source, rid, year, title FROM ({lib_keys})
               UNION ALL
               SELECT 1 AS source, rid, NULL AS year, title FROM ({rr_keys})
             ) c ORDER BY {outer_order} LIMIT ? OFFSET ?"
        );
        let mut args = lib_args;
        args.push(SqlValue::Integer(branch_limit));
        args.extend(rr_args);
        args.push(SqlValue::Integer(branch_limit));
        args.push(SqlValue::Integer(page_size));
        args.push(SqlValue::Integer(offset));
        let refs: Vec<&dyn rusqlite::ToSql> =
            args.iter().map(|value| value as &dyn rusqlite::ToSql).collect();
        let mut stmt = conn.prepare(&keys_sql)?;
        let keys = stmt
            .query_map(refs.as_slice(), |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut items = Vec::with_capacity(keys.len());
        let lib_detail_sql = format!("SELECT {ROW_COLUMNS} FROM library_papers lp WHERE lp.rowid = ?");
        for (source, rid) in keys {
            if source == 1 {
                let row = conn.query_row(
                    "SELECT 'rr:' || p.row_id, p.title, p.authors_json, substr(p.evidence_excerpt, 1, 700),
                            COALESCE(NULLIF(p.journal_name, ''), p.journal), p.journal, NULL, '', 0, 0, p.status, p.row_id
                     FROM papers p WHERE p.row_id = ?",
                    [rid],
                    row_from_query,
                )?;
                items.push(row);
            } else {
                let row = conn.query_row(&lib_detail_sql, [rid], row_from_query)?;
                items.push(row);
            }
        }
        return Ok(LibraryPage {
            items,
            total: lib_count + rr_count,
            page,
            page_size,
        });
    }

    let lib_select = format!(
        "SELECT lp.id AS id, lp.title AS title, lp.authors_json AS authors_json, substr(lp.abstract, 1, 700) AS abstract,
                lp.journal AS journal, lp.journal_code AS journal_code, lp.year AS year, lp.doi AS doi,
                lp.open_access AS open_access, (lp.pdf_path != '') AS has_pdf,
                (SELECT p.status FROM papers p WHERE p.title_key = lp.title_key AND p.journal = lp.journal_code AND p.upstream_present = 1 ORDER BY p.row_id DESC LIMIT 1) AS rr_status,
                (SELECT p.row_id FROM papers p WHERE p.title_key = lp.title_key AND p.journal = lp.journal_code AND p.upstream_present = 1 ORDER BY p.row_id DESC LIMIT 1) AS rr_row_id
         FROM library_papers lp{lib_where} ORDER BY {lib_order} LIMIT ? OFFSET ?"
    );
    let mut args = lib_args;
    args.push(SqlValue::Integer(page_size));
    args.push(SqlValue::Integer(offset));
    let refs: Vec<&dyn rusqlite::ToSql> =
        args.iter().map(|value| value as &dyn rusqlite::ToSql).collect();
    let mut stmt = conn.prepare(&lib_select)?;
    let items = stmt
        .query_map(refs.as_slice(), row_from_query)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(LibraryPage {
        items,
        total: lib_count,
        page,
        page_size,
    })
}

fn list_legacy(
    conn: &Connection,
    filter: &LibraryFilter,
    page: i64,
    page_size: i64,
) -> Result<LibraryPage> {
    let fts = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|query| !query.is_empty())
        .and_then(fts_expression);

    let (base, mut args, table) = if let Some(expression) = &fts {
        let base = format!(
            "WITH hits AS (
                SELECT rowid AS rid, bm25(library_fts, 10.0, 5.0, 1.0, 4.0) AS score
                FROM library_fts WHERE library_fts MATCH ?
             ),
             rr_hits AS (
                SELECT rowid AS rid, bm25(papers_fts, 10.0, 5.0, 1.0) AS score
                FROM papers_fts WHERE papers_fts MATCH ?
             ),
             {COMBINED_RR_CTE},
             searchable AS (
                SELECT h.score AS score, lp.id AS id, lp.title AS title, lp.authors_json AS authors_json,
                       lp.field AS field, lp.journal AS journal, lp.journal_code AS journal_code,
                       lp.year AS year, lp.doi AS doi, lp.open_access AS open_access,
                       (lp.pdf_path != '') AS has_pdf, lp.abstract AS abstract, 'library' AS source,
                       rr.status AS rr_status, rr.row_id AS rr_row_id
                FROM hits h
                JOIN library_papers lp ON lp.rowid = h.rid
                LEFT JOIN rr ON rr.title_key = lp.title_key AND rr.journal = lp.journal_code
                UNION ALL
                SELECT r.score AS score, 'rr:' || p.row_id AS id, p.title AS title, p.authors_json AS authors_json,
                       COALESCE((SELECT j.field FROM journals j WHERE j.code = p.journal LIMIT 1), '') AS field,
                       COALESCE(NULLIF(p.journal_name, ''), p.journal) AS journal, p.journal AS journal_code,
                       NULL AS year, '' AS doi, 0 AS open_access, 0 AS has_pdf,
                       p.evidence_excerpt AS abstract, 'rr' AS source, p.status AS rr_status, p.row_id AS rr_row_id
                FROM rr_hits r
                JOIN papers p ON p.row_id = r.rid
                WHERE p.upstream_present = 1
                  AND NOT EXISTS (SELECT 1 FROM library_papers lp2 WHERE lp2.title_key = p.title_key AND lp2.journal_code = p.journal)
             )"
        );
        (
            base,
            vec![
                Box::new(expression.clone()) as Box<dyn rusqlite::ToSql>,
                Box::new(expression.clone()),
            ],
            "searchable",
        )
    } else {
        (format!("WITH {COMBINED_CTES}"), Vec::new(), "combined")
    };

    let (where_sql, mut where_args) = where_clause(filter, fts.is_some());
    args.append(&mut where_args);

    let order = match filter.sort.as_deref() {
        Some("relevance") if fts.is_some() => {
            "ORDER BY c.score ASC, (c.year IS NULL), c.year DESC, c.title COLLATE NOCASE ASC"
        }
        Some("newest") => "ORDER BY (c.year IS NULL), c.year DESC, c.title COLLATE NOCASE ASC",
        Some("oldest") => "ORDER BY (c.year IS NULL), c.year ASC, c.title COLLATE NOCASE ASC",
        Some("title") => "ORDER BY c.title COLLATE NOCASE ASC",
        _ if fts.is_some() => {
            "ORDER BY c.score ASC, (c.year IS NULL), c.year DESC, c.title COLLATE NOCASE ASC"
        }
        _ => "ORDER BY (c.year IS NULL), c.year DESC, c.title COLLATE NOCASE ASC",
    };

    let total = {
        let param_refs = args
            .iter()
            .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
            .collect::<Vec<_>>();
        let count_sql = format!("{base} SELECT COUNT(*) FROM {table} c{where_sql}");
        conn.query_row(&count_sql, param_refs.as_slice(), |row| row.get(0))?
    };

    let sql = format!(
        "{base} SELECT c.id, c.title, c.authors_json, substr(c.abstract, 1, 700), c.journal, c.journal_code, c.year, c.doi, c.open_access, c.has_pdf, c.rr_status, c.rr_row_id FROM {table} c{where_sql} {order} LIMIT ? OFFSET ?"
    );
    let mut all_args = args;
    all_args.push(Box::new(page_size));
    all_args.push(Box::new((page - 1) * page_size));
    let param_refs = all_args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let mut stmt = conn.prepare(&sql)?;
    let items = stmt
        .query_map(param_refs.as_slice(), row_from_query)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(LibraryPage { items, total, page, page_size })
}

pub fn detail(conn: &Connection, id: &str) -> Result<Option<LibraryDetail>> {
    let sql = format!(
        "SELECT {ROW_COLUMNS}, lp.abstract, lp.url, lp.bibtex_url, lp.volume, lp.issue, lp.pages, lp.type, lp.pdf_path
         FROM library_papers lp WHERE lp.id = ?"
    );
    let found = conn
        .query_row(&sql, [id], |row| {
            let paper = row_from_query(row)?;
            Ok(LibraryDetail {
                paper,
                abstract_text: row.get(12)?,
                url: row.get(13)?,
                bibtex_url: row.get(14)?,
                volume: row.get(15)?,
                issue: row.get(16)?,
                pages: row.get(17)?,
                kind: row.get(18)?,
                pdf_path: row.get(19)?,
                rr: None,
            })
        })
        .optional()?;
    let Some(mut detail) = found else { return Ok(None) };
    if let Some(row_id) = detail.paper.rr_row_id {
        detail.rr = conn
            .query_row(
                "SELECT row_id, status, status_group, evidence_url, paper_url, first_seen, source_author
                 FROM papers WHERE row_id = ?",
                [row_id],
                |row| {
                    Ok(RrLink {
                        row_id: row.get(0)?,
                        status: row.get(1)?,
                        status_group: row.get(2)?,
                        evidence_url: row.get(3)?,
                        paper_url: row.get(4)?,
                        first_seen: row.get(5)?,
                        source_author: row.get(6)?,
                    })
                },
            )
            .optional()?;
    }
    Ok(Some(detail))
}

pub fn stats(conn: &Connection) -> Result<LibraryStats> {
    let papers: i64 = conn.query_row("SELECT COUNT(*) FROM library_papers", [], |row| row.get(0))?;
    let authors: i64 = conn.query_row("SELECT COUNT(*) FROM library_authors", [], |row| row.get(0))?;
    let journals: i64 =
        conn.query_row("SELECT COUNT(DISTINCT journal_code) FROM library_papers", [], |row| row.get(0))?;
    let first_year: i64 = conn
        .query_row("SELECT COALESCE(MIN(year), 0) FROM library_papers", [], |row| row.get(0))?;
    let last_year: i64 = conn
        .query_row("SELECT COALESCE(MAX(year), 0) FROM library_papers", [], |row| row.get(0))?;
    let open_access: i64 =
        conn.query_row("SELECT COUNT(*) FROM library_papers WHERE open_access = 1", [], |row| row.get(0))?;
    let rr_linked: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (SELECT DISTINCT title_key, journal FROM papers WHERE upstream_present = 1) k
         JOIN library_papers lp ON lp.title_key = k.title_key AND lp.journal_code = k.journal",
        [],
        |row| row.get(0),
    )?;
    let rr_records: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE upstream_present = 1",
        [],
        |row| row.get(0),
    )?;
    let synced_at = get_meta(conn, "library_synced_at")?.unwrap_or_default();

    let mut stmt = conn.prepare(
        "SELECT j.code, j.name, j.enabled,
           (SELECT COUNT(*) FROM library_papers lp WHERE lp.journal_code = j.code) +
           (SELECT COUNT(*) FROM papers p
             WHERE p.upstream_present = 1 AND p.journal = j.code
               AND NOT EXISTS (SELECT 1 FROM library_papers l2
                 WHERE l2.title_key = p.title_key AND l2.journal_code = p.journal))
         FROM journals j WHERE j.code != 'Unspecified'
         ORDER BY 4 DESC, j.name",
    )?;
    let by_journal = stmt
        .query_map([], |row| {
            let code: String = row.get(0)?;
            Ok(LibraryJournalCount {
                field: journal_field(&code),
                code,
                name: row.get(1)?,
                enabled: row.get::<_, i64>(2)? != 0,
                count: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut stmt = conn.prepare(
        "SELECT year, COUNT(*) FROM library_papers WHERE year IS NOT NULL AND year >= 1960
         GROUP BY year ORDER BY year",
    )?;
    let by_year = stmt
        .query_map([], |row| {
            Ok(LibraryYearCount {
                year: row.get(0)?,
                count: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(LibraryStats {
        papers,
        authors,
        journals,
        first_year,
        last_year,
        open_access,
        rr_linked,
        rr_records,
        synced_at,
        by_journal,
        by_year,
    })
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct PdfScanSummary {
    pub scanned: i64,
    pub matched: i64,
    pub copied: i64,
    pub already: i64,
    pub missing: i64,
    pub message: String,
}

pub fn scan_pdfs(conn: &Connection, app_dir: &Path) -> Result<PdfScanSummary> {
    let source = std::env::var("FINANCE_LIBRARY_DB")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            dirs::home_dir()
                .unwrap_or_default()
                .join("finance_library")
                .join("data")
                .join("library.db")
        });
    if !source.is_file() {
        bail!("找不到 finance_library 数据库：{}", source.display());
    }
    let src = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .with_context(|| format!("打开 {}", source.display()))?;
    let root = source
        .parent()
        .and_then(Path::parent)
        .unwrap_or(Path::new("."))
        .to_path_buf();
    let pdf_dir = app_dir.join("pdfs");
    std::fs::create_dir_all(&pdf_dir)
        .with_context(|| format!("创建 {}", pdf_dir.display()))?;

    let mut by_doi = conn.prepare("SELECT id FROM library_papers WHERE lower(trim(doi)) = ? LIMIT 1")?;
    let mut by_title = conn.prepare("SELECT id FROM library_papers WHERE title_key = ? LIMIT 1")?;
    let mut update = conn.prepare("UPDATE library_papers SET pdf_path = ? WHERE id = ?")?;
    let mut scan = src.prepare(
        "SELECT title, COALESCE(doi, ''), pdf_path FROM rc_papers
         WHERE pdf_path IS NOT NULL AND trim(pdf_path) <> ''",
    )?;

    let mut summary = PdfScanSummary::default();
    let rows = scan.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (title, doi, raw_path) = row?;
        summary.scanned += 1;
        let mut file = PathBuf::from(raw_path.trim());
        if !file.is_absolute() {
            file = root.join(&file);
        }
        if !file.is_file() {
            summary.missing += 1;
            continue;
        }
        let doi_key = doi
            .trim()
            .trim_start_matches("https://doi.org/")
            .trim_start_matches("http://doi.org/")
            .trim_start_matches("doi:")
            .trim()
            .to_lowercase();
        let mut id = if doi_key.is_empty() {
            None
        } else {
            by_doi.query_row([doi_key.as_str()], |row| row.get::<_, String>(0)).optional()?
        };
        if id.is_none() {
            let key = title_key(&title);
            if !key.is_empty() {
                id = by_title.query_row([key.as_str()], |row| row.get::<_, String>(0)).optional()?;
            }
        }
        let Some(id) = id else { continue };
        summary.matched += 1;
        let dest = pdf_dir.join(format!("{id}.pdf"));
        let exists = std::fs::metadata(&dest).map(|meta| meta.len() > 0).unwrap_or(false);
        if exists {
            summary.already += 1;
        } else {
            std::fs::copy(&file, &dest)
                .with_context(|| format!("复制 {} 到 {}", file.display(), dest.display()))?;
            summary.copied += 1;
        }
        update.execute(params![dest.to_string_lossy().to_string(), id])?;
    }
    summary.message = format!(
        "扫描 {} 条 · 匹配 {} · 复制 {} · 已存在 {} · 文件缺失 {}",
        summary.scanned, summary.matched, summary.copied, summary.already, summary.missing
    );
    Ok(summary)
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LibraryAuthorFilter {
    pub query: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryAuthorRow {
    pub author_key: String,
    pub name: String,
    pub given: String,
    pub family: String,
    pub orcid: String,
    pub papers: i64,
    pub first_year: Option<i64>,
    pub last_year: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryAuthorPage {
    pub items: Vec<LibraryAuthorRow>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryAuthorDetail {
    pub author: LibraryAuthorRow,
    pub papers: Vec<LibraryRow>,
}

fn author_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryAuthorRow> {
    Ok(LibraryAuthorRow {
        author_key: row.get(0)?,
        name: row.get(1)?,
        given: row.get(2)?,
        family: row.get(3)?,
        orcid: row.get(4)?,
        papers: row.get(5)?,
        first_year: row.get(6)?,
        last_year: row.get(7)?,
    })
}

pub fn list_authors(conn: &Connection, filter: &LibraryAuthorFilter) -> Result<LibraryAuthorPage> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let mut where_sql = String::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
        where_sql.push_str(" WHERE name LIKE ? OR family LIKE ? OR orcid LIKE ?");
        let like = format!("%{query}%");
        for _ in 0..3 {
            args.push(Box::new(like.clone()));
        }
    }
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM library_authors{where_sql}"),
        param_refs.as_slice(),
        |row| row.get(0),
    )?;
    let mut all_args = args;
    all_args.push(Box::new(page_size));
    all_args.push(Box::new((page - 1) * page_size));
    let param_refs = all_args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let mut stmt = conn.prepare(&format!(
        "SELECT author_key, name, given, family, orcid, papers, first_year, last_year
         FROM library_authors{where_sql} ORDER BY papers DESC, name ASC LIMIT ? OFFSET ?"
    ))?;
    let items = stmt
        .query_map(param_refs.as_slice(), author_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(LibraryAuthorPage { items, total, page, page_size })
}

pub fn author_detail(conn: &Connection, key: &str) -> Result<Option<LibraryAuthorDetail>> {
    let author = conn
        .query_row(
            "SELECT author_key, name, given, family, orcid, papers, first_year, last_year
             FROM library_authors WHERE author_key = ?",
            [key],
            author_from_row,
        )
        .optional()?;
    let Some(author) = author else { return Ok(None) };
    let sql = format!(
        "SELECT {ROW_COLUMNS} FROM library_papers lp
         JOIN library_paper_authors pa ON pa.paper_id = lp.id
         WHERE pa.author_key = ?
         ORDER BY (lp.year IS NULL), lp.year DESC, lp.title LIMIT 300"
    );
    let mut stmt = conn.prepare(&sql)?;
    let papers = stmt
        .query_map([key], row_from_query)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Some(LibraryAuthorDetail { author, papers }))
}

#[derive(Debug, Clone, Serialize)]
pub struct JournalOverview {
    pub code: String,
    pub name: String,
    pub field: String,
    pub core: bool,
    pub enabled: bool,
    pub library_count: i64,
    pub rr_count: i64,
    pub first_year: Option<i64>,
    pub last_year: Option<i64>,
}

pub fn journal_overview(conn: &Connection) -> Result<Vec<JournalOverview>> {
    let mut stmt = conn.prepare(
        "SELECT j.code, j.name, j.field, j.core, j.enabled,
           (SELECT COUNT(*) FROM library_papers lp WHERE lp.journal_code = j.code),
           (SELECT COUNT(DISTINCT p.canonical_key) FROM papers p WHERE p.journal = j.code AND p.upstream_present = 1),
           (SELECT MIN(lp.year) FROM library_papers lp WHERE lp.journal_code = j.code),
           (SELECT MAX(lp.year) FROM library_papers lp WHERE lp.journal_code = j.code)
         FROM journals j WHERE j.code != 'Unspecified'
         ORDER BY j.core DESC, j.field, j.name",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(JournalOverview {
                code: row.get(0)?,
                name: row.get(1)?,
                field: row.get(2)?,
                core: row.get::<_, i64>(3)? != 0,
                enabled: row.get::<_, i64>(4)? != 0,
                library_count: row.get(5)?,
                rr_count: row.get(6)?,
                first_year: row.get(7)?,
                last_year: row.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

#[cfg(test)]
mod search_tests {
    use super::*;

    #[test]
    fn ai_matches_the_token_not_substrings() {
        assert_eq!(
            fts_expression("AI").unwrap(),
            "(\"ai\" OR \"artificial intelligence\")"
        );
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE VIRTUAL TABLE t USING fts5(text);
             INSERT INTO t(text) VALUES ('portfolio gains'), ('AI and risk');",
        )
        .unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM t WHERE t MATCH ?",
                [fts_expression("AI").unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn prefix_only_for_long_single_tokens() {
        assert_eq!(fts_expression("risk").unwrap(), "\"risk\"*");
        assert_eq!(fts_expression("ml").unwrap(), "\"ml\"");
        assert_eq!(
            fts_expression("\"artificial intelligence\"").unwrap(),
            "\"artificial intelligence\""
        );
        assert_eq!(
            fts_expression("AI Risk").unwrap(),
            "(\"ai\" OR \"artificial intelligence\") AND \"Risk\"*"
        );
    }
}
