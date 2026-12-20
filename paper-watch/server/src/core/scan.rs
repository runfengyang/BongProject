use crate::core::crawler::{Crawler, CrawlerConfig};
use crate::core::machine;
use crate::core::models::{Progress, ScanSummary};
use crate::core::settings::Settings;
use crate::core::text::{now_iso, revision_title_key, today};
use crate::core::{authors, db, journals, papers, review, runs};
use anyhow::Result;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ScanScope {
    pub author_ids: Option<Vec<i64>>,
    pub stale_days: Option<i64>,
    pub limit: Option<usize>,
    #[serde(default)]
    pub all: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceResult {
    pub url: String,
    pub result: String,
    pub error: String,
}

#[derive(Debug, Clone, Default)]
pub struct AuthorScanResult {
    pub author_id: i64,
    pub author_name: String,
    pub fetched: usize,
    pub failed: usize,
    pub verified: usize,
    pub changed: usize,
    pub candidates: usize,
    pub auto_approved: usize,
    pub discarded: usize,
    pub sources: Vec<SourceResult>,
    pub error: String,
}

#[derive(Clone)]
struct AuthorTarget {
    id: i64,
    name: String,
    name_key: String,
    homepage: String,
    alternates: Vec<String>,
    identity_evidence_url: String,
}

pub async fn scan(
    db: &db::Db,
    settings: &Settings,
    scope: &ScanScope,
    progress: Arc<dyn Fn(Progress) + Send + Sync>,
    cancel: Arc<AtomicBool>,
) -> Result<ScanSummary> {
    let conn = db.open()?;
    let run_id = runs::start_run(&conn, "scan")?;
    let result = scan_inner(db, settings, scope, run_id, &progress, cancel.clone()).await;
    match result {
        Ok(summary) => {
            runs::finish_run(
                &conn,
                run_id,
                runs::RunFinish {
                    status: if cancel.load(Ordering::Relaxed) { "cancelled" } else { "ok" },
                    sources: (summary.fetched + summary.failed) as i64,
                    fetched: summary.fetched as i64,
                    failed: summary.failed as i64,
                    new_papers: summary.auto_approved as i64,
                    changed_papers: summary.changed as i64,
                    candidates: summary.candidates as i64,
                    error: "",
                    report: summary.report.clone(),
                },
            )?;
            Ok(ScanSummary { run_id, ..summary })
        }
        Err(error) => {
            let message = format!("{error:#}");
            runs::finish_run(
                &conn,
                run_id,
                runs::RunFinish {
                    status: "error",
                    sources: 0,
                    fetched: 0,
                    failed: 1,
                    new_papers: 0,
                    changed_papers: 0,
                    candidates: 0,
                    error: &message,
                    report: Some(serde_json::json!({ "error": message })),
                },
            )?;
            Err(error)
        }
    }
}

async fn scan_inner(
    db: &db::Db,
    settings: &Settings,
    scope: &ScanScope,
    run_id: i64,
    progress: &Arc<dyn Fn(Progress) + Send + Sync>,
    cancel: Arc<AtomicBool>,
) -> Result<ScanSummary> {
    let conn = db.open()?;
    let (targets, skipped) = select_targets(&conn, scope)?;
    let total = targets.len();
    if total == 0 {
        return Ok(ScanSummary {
            run_id,
            authors: 0,
            fetched: 0,
            failed: 0,
            verified: 0,
            changed: 0,
            candidates: 0,
            auto_approved: 0,
            discarded: 0,
            message: if skipped > 0 {
                format!("没有需要扫描的作者（{skipped} 位仍在冷却期，或未启用主页）")
            } else {
                "没有启用扫描且填写了主页的作者".to_string()
            },
            report: None,
        });
    }

    let matcher = Arc::new(journals::JournalMatcher::from_rows(&db::journal_rows(&conn)?));
    let crawler = Arc::new(Crawler::new(
        CrawlerConfig {
            timeout: Duration::from_secs(settings.timeout_secs.clamp(5, 120)),
            max_pages_per_author: settings.max_pages_per_author.clamp(1, 20),
        },
        cancel.clone(),
    )?);
    let concurrency = settings.concurrency.clamp(1, 24);
    let db_path = db.path.clone();
    let matcher_for_tasks = matcher.clone();
    let crawler_for_tasks = crawler.clone();
    let settings_for_tasks = Arc::new(settings.clone());

    let mut stream = futures::stream::iter(targets.into_iter().map(|target| {
        let db_path = db_path.clone();
        let matcher = matcher_for_tasks.clone();
        let crawler = crawler_for_tasks.clone();
        let cancel = cancel.clone();
        let settings = settings_for_tasks.clone();
        async move {
            if cancel.load(Ordering::Relaxed) {
                return AuthorScanResult {
                    author_id: target.id,
                    author_name: target.name,
                    error: "cancelled".to_string(),
                    ..Default::default()
                };
            }
            let db = db::Db::new(db_path);
            match scan_author(&db, &target, crawler, matcher, &settings).await {
                Ok(result) => result,
                Err(error) => AuthorScanResult {
                    author_id: target.id,
                    author_name: target.name,
                    failed: 1,
                    sources: vec![SourceResult {
                        url: target.homepage.clone(),
                        result: "failed".to_string(),
                        error: format!("{error:#}"),
                    }],
                    error: format!("{error:#}"),
                    ..Default::default()
                },
            }
        }
    }))
    .buffer_unordered(concurrency);

    let mut done = 0;
    let mut authors_total = 0;
    let mut fetched = 0;
    let mut failed = 0;
    let mut verified = 0;
    let mut changed = 0;
    let mut candidates = 0;
    let mut auto_approved = 0;
    let mut discarded = 0;
    let mut sources = Vec::new();
    use futures::StreamExt;
    while let Some(result) = stream.next().await {
        done += 1;
        authors_total += 1;
        fetched += result.fetched;
        failed += result.failed;
        verified += result.verified;
        changed += result.changed;
        candidates += result.candidates;
        auto_approved += result.auto_approved;
        discarded += result.discarded;
        sources.extend(result.sources.iter().cloned());
        if sources.len() > 6000 {
            sources.truncate(6000);
        }
        progress(Progress {
            phase: "scanning".to_string(),
            done,
            total,
            current: result.author_name.clone(),
            fetched,
            failed,
            candidates,
        });
        if cancel.load(Ordering::Relaxed) {
            break;
        }
    }

    let report = serde_json::json!({
        "authors_scanned": authors_total,
        "sources": sources,
        "fetched": fetched,
        "failed": failed,
        "verified": verified,
        "changed": changed,
        "candidates": candidates,
        "auto_approved": auto_approved,
        "discarded": discarded,
        "finished_at": now_iso(),
    });
    let message = format!(
        "{} 位作者，{} 个来源成功 / {} 个失败，核验 {} 条，状态变化 {} 条，机器通过 {} 条，待人工 {} 条，机器丢弃 {} 条{}",
        authors_total,
        fetched,
        failed,
        verified,
        changed,
        auto_approved,
        candidates,
        discarded,
        if cancel.load(Ordering::Relaxed) { "（已取消）" } else { "" }
    );
    Ok(ScanSummary {
        run_id,
        authors: authors_total,
        fetched,
        failed,
        verified,
        changed,
        candidates,
        auto_approved,
        discarded,
        message,
        report: Some(report),
    })
}

fn push_unique(urls: &mut Vec<String>, url: &str) {
    if url.starts_with("https://") && !urls.iter().any(|item| item == url) {
        urls.push(url.to_string());
    }
}

fn select_targets(conn: &Connection, scope: &ScanScope) -> Result<(Vec<AuthorTarget>, usize)> {
    let mut sql = String::from(
        "SELECT id, name, name_key, homepage_url, alternate_urls_json, identity_evidence_url
         FROM authors WHERE active = 1 AND homepage_url != ''",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(ids) = scope.author_ids.as_ref().filter(|ids| !ids.is_empty()) {
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND id IN ({placeholders})"));
        for id in ids {
            args.push(Box::new(*id));
        }
    }
    let stale_days = scope.stale_days.unwrap_or(0);
    if stale_days > 0 {
        let cutoff = chrono::Local::now()
            .date_naive()
            .checked_sub_days(chrono::Days::new(stale_days as u64))
            .unwrap_or_else(|| chrono::Local::now().date_naive())
            .format("%Y-%m-%d")
            .to_string();
        sql.push_str(" AND (last_scanned IS NULL OR last_scanned < ?)");
        args.push(Box::new(cutoff));
    }
    sql.push_str(" ORDER BY last_scanned IS NOT NULL, last_scanned, name COLLATE NOCASE");
    if let Some(limit) = scope.limit.filter(|limit| *limit > 0) {
        sql.push_str(" LIMIT ?");
        args.push(Box::new(limit as i64));
    }
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            let alternates: String = row.get(4)?;
            Ok(AuthorTarget {
                id: row.get(0)?,
                name: row.get(1)?,
                name_key: row.get(2)?,
                homepage: row.get(3)?,
                alternates: serde_json::from_str(&alternates).unwrap_or_default(),
                identity_evidence_url: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let skipped = if scope.all || scope.author_ids.is_some() {
        0
    } else {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM authors WHERE active = 1 AND homepage_url != ''",
            [],
            |row| row.get(0),
        )?;
        (total as usize).saturating_sub(rows.len())
    };
    Ok((rows, skipped))
}

async fn scan_author(
    db: &db::Db,
    target: &AuthorTarget,
    crawler: Arc<Crawler>,
    matcher: Arc<journals::JournalMatcher>,
    settings: &Settings,
) -> Result<AuthorScanResult> {
    let conn = db.open()?;
    let mut result = AuthorScanResult {
        author_id: target.id,
        author_name: target.name.clone(),
        ..Default::default()
    };

    let mut page_urls = Vec::new();
    push_unique(&mut page_urls, &target.homepage);
    for alternate in target.alternates.iter().take(2) {
        push_unique(&mut page_urls, alternate);
    }

    let existing_papers = {
        let mut stmt = conn.prepare(
            "SELECT row_id, title, journal, evidence_url FROM papers
             WHERE source_author_key = ? AND evidence_url LIKE 'https://%' AND upstream_present = 1
             ORDER BY last_verified DESC LIMIT 12",
        )?;
        let rows = stmt.query_map([&target.name_key], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (_, _, _, evidence_url) in &existing_papers {
        push_unique(&mut page_urls, evidence_url);
    }

    let mut pages: Vec<(String, String)> = Vec::new();
    let mut seen_pages = HashSet::new();
    let max_pages = crawler.max_pages().max(1);
    let mut index = 0;
    while index < page_urls.len() && index < max_pages {
        let url = page_urls[index].clone();
        index += 1;
        if !seen_pages.insert(url.clone()) {
            continue;
        }
        match crawler.fetch(&url).await {
            Ok(page) => {
                result.fetched += 1;
                result.sources.push(SourceResult {
                    url: url.clone(),
                    result: "fetched".to_string(),
                    error: String::new(),
                });
                if pages.is_empty() {
                    let links = crawler.research_links(&page);
                    for link in links {
                        if page_urls.len() < max_pages && !page_urls.contains(&link) {
                            page_urls.push(link);
                        }
                    }
                }
                pages.push((url.clone(), page.body));
            }
            Err(error) => {
                result.failed += 1;
                result.sources.push(SourceResult {
                    url: url.clone(),
                    result: "failed".to_string(),
                    error: format!("{error:#}"),
                });
            }
        }
    }

    let fetched_urls = pages.iter().map(|(url, _)| url.clone()).collect::<HashSet<_>>();
    let mut matched = HashSet::new();
    for (url, body) in &pages {
        for candidate in crate::core::parser::rr_blocks(body, url, &matcher, true) {
            let key = format!(
                "{}|{}",
                revision_title_key(&candidate.title),
                candidate.journal
            );
            if let Some((paper_id, _, _, _)) =
                papers::paper_by_title_journal(&conn, &candidate.title, &candidate.journal)?
            {
                matched.insert(key);
                let changed = papers::mark_verification(
                    &conn,
                    paper_id,
                    &candidate.status,
                    &candidate.evidence_excerpt,
                    "primary_confirmed",
                    "local scan confirmed on author page",
                )?;
                result.verified += 1;
                if changed {
                    result.changed += 1;
                }
            } else {
                let mut decision = machine::evaluate(
                    &candidate,
                    &target.homepage,
                    &target.identity_evidence_url,
                    &matcher,
                    settings,
                );
                if let Some((other_id, _, other_journal, _)) =
                    papers::paper_by_title_any_journal(&conn, &candidate.title)?
                {
                    if other_journal != candidate.journal {
                        decision.verdict = "manual".to_string();
                        decision.score -= 2;
                        decision.reason.push_str(&format!(
                            "；人工：已有同标题论文在 {other_journal}（#{other_id}），期刊冲突"
                        ));
                    }
                }
                let candidate_id = review::insert_candidate(
                    &conn,
                    &candidate,
                    Some(target.id),
                    &target.name,
                    &decision,
                )?;
                if candidate_id > 0 {
                    match decision.verdict.as_str() {
                        "auto" => {
                            review::approve_candidate_auto(&conn, candidate_id)?;
                            result.auto_approved += 1;
                        }
                        "discard" => {
                            result.discarded += 1;
                        }
                        _ => {
                            result.candidates += 1;
                        }
                    }
                }
            }
        }
    }

    for (row_id, title, journal, evidence_url) in existing_papers {
        if !fetched_urls.contains(&evidence_url) {
            continue;
        }
        let key = format!("{}|{}", revision_title_key(&title), journal);
        if !matched.contains(&key) {
            papers::mark_recheck_failed(&conn, row_id)?;
        }
    }

    let scan_status = if result.failed > 0 && result.fetched == 0 {
        "failed"
    } else if result.failed > 0 {
        "partial"
    } else {
        "scanned"
    };
    let error_summary = result
        .sources
        .iter()
        .filter(|source| source.result == "failed")
        .map(|source| format!("{}: {}", source.url, source.error))
        .collect::<Vec<_>>()
        .join(" | ");
    authors::update_scan_result(
        &conn,
        target.id,
        scan_status,
        &error_summary.chars().take(1000).collect::<String>(),
        &today(),
    )?;
    Ok(result)
}

pub fn map_scan_scope(value: Option<Value>) -> ScanScope {
    value
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}
