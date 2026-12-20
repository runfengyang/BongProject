use crate::core::models::*;
use crate::core::text::{
    is_strong_status, name_key, now_iso, revision_title_key, sha256_hex, status_group, title_key,
    today,
};
use crate::core::{journals, settings};
use anyhow::{Context, Result};
use chrono::{Duration, Local};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub fn value_str(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

pub fn value_strings(value: &Value, key: &str) -> Vec<String> {
    match value.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str())
            .map(|item| item.trim().to_string())
            .filter(|item| !item.is_empty())
            .collect(),
        Some(Value::String(item)) => {
            let item = item.trim();
            if item.is_empty() {
                Vec::new()
            } else {
                vec![item.to_string()]
            }
        }
        _ => Vec::new(),
    }
}

pub fn record_from_item(dataset: &str, item: &Value) -> Result<PaperRecord> {
    let title = value_str(item, "title");
    let raw_journal = value_str(item, "journal");
    let journal = journals::canonical_code(&raw_journal);
    let journal = if journal.is_empty() {
        "Unspecified".to_string()
    } else {
        journal
    };
    let journal_name = {
        let explicit = value_str(item, "journal_name");
        if explicit.is_empty() {
            journals::journal_name(&journal)
        } else {
            explicit
        }
    };
    let upstream_id = {
        let id = value_str(item, "id");
        if id.is_empty() {
            format!(
                "legacy-{}",
                &sha256_hex(&format!("{dataset}|{title}|{journal}"))[..16]
            )
        } else {
            id
        }
    };
    let title_key = title_key(&title);
    let canonical_key = format!("{title_key}|{journal}");
    let authors = value_strings(item, "authors");
    let source_author = value_str(item, "source_author");
    let mut topics = value_strings(item, "topics");
    topics.extend(value_strings(item, "keywords"));
    topics.extend(value_strings(item, "fields"));
    topics.extend(value_strings(item, "field"));
    topics.sort();
    topics.dedup();
    let raw_json = serde_json::to_string(item)?;
    let status = value_str(item, "status");
    Ok(PaperRecord {
        dataset: dataset.to_string(),
        upstream_id,
        canonical_key,
        title,
        title_key,
        title_aliases: value_strings(item, "title_aliases"),
        authors,
        journal,
        journal_name,
        status_group: status_group(&status).to_string(),
        status,
        evidence_url: value_str(item, "evidence_url"),
        paper_url: value_str(item, "paper_url"),
        ssrn_url: value_str(item, "ssrn_url"),
        source_author_key: name_key(&source_author),
        source_author,
        source_scope: value_str(item, "source_scope"),
        first_seen: value_str(item, "first_seen"),
        last_verified: value_str(item, "last_verified"),
        last_attempted: value_str(item, "last_attempted"),
        source_updated: value_str(item, "source_updated"),
        evidence_excerpt: value_str(item, "evidence_excerpt"),
        verification_status: value_str(item, "verification_status"),
        eligibility: item
            .get("eligibility")
            .cloned()
            .filter(|value| !value.is_null()),
        topics,
        raw_json,
        upstream_hash: String::new(),
    })
}

pub fn upsert_paper(conn: &Connection, mut record: PaperRecord, emit_events: bool) -> Result<(i64, bool, bool)> {
    record.upstream_hash = sha256_hex(&record.raw_json);
    let existing = conn
        .query_row(
            "SELECT row_id, upstream_hash, status, verification_status, last_verified, upstream_present
             FROM papers WHERE dataset = ? AND upstream_id = ?",
            params![record.dataset, record.upstream_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?;

    let now = now_iso();
    let today = today();

    if let Some((row_id, old_hash, old_status, old_verification, old_verified, old_present)) = existing
    {
        let changed = old_hash != record.upstream_hash;
        conn.execute(
            "UPDATE papers SET
               canonical_key = ?, title = ?, title_key = ?, title_aliases_json = ?, authors_json = ?,
               journal = ?, journal_name = ?, status = ?, status_group = ?, evidence_url = ?,
               paper_url = ?, ssrn_url = ?, source_author = ?, source_author_key = ?, source_scope = ?,
               first_seen = ?, last_verified = ?, last_attempted = ?, source_updated = ?,
               evidence_excerpt = ?, verification_status = ?, eligibility_json = ?, topics_json = ?,
               raw_json = ?, upstream_hash = ?, upstream_present = 1, updated_at = ?
             WHERE row_id = ?",
            params![
                record.canonical_key,
                record.title,
                record.title_key,
                serde_json::to_string(&record.title_aliases)?,
                serde_json::to_string(&record.authors)?,
                record.journal,
                record.journal_name,
                record.status,
                record.status_group,
                record.evidence_url,
                record.paper_url,
                record.ssrn_url,
                record.source_author,
                record.source_author_key,
                record.source_scope,
                record.first_seen,
                record.last_verified,
                record.last_attempted,
                record.source_updated,
                record.evidence_excerpt,
                record.verification_status,
                record
                    .eligibility
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                serde_json::to_string(&record.topics)?,
                record.raw_json,
                record.upstream_hash,
                now,
                row_id
            ],
        )?;

        if old_status != record.status {
            insert_event(
                conn,
                row_id,
                "status_changed",
                &old_status,
                &record.status,
                "upstream record changed status",
                &today,
            )?;
        } else if old_verification != record.verification_status
            || old_verified != record.last_verified
        {
            insert_event(
                conn,
                row_id,
                "verified",
                &old_status,
                &record.status,
                "upstream verification date changed",
                &today,
            )?;
        } else if changed {
            insert_event(
                conn,
                row_id,
                "updated",
                &old_status,
                &record.status,
                "upstream record metadata changed",
                &today,
            )?;
        }
        if old_present == 0 {
            insert_event(
                conn,
                row_id,
                "upstream_restored",
                &old_status,
                &record.status,
                "record reappeared upstream",
                &today,
            )?;
        }
        Ok((row_id, false, changed))
    } else {
        conn.execute(
            "INSERT INTO papers (
               dataset, upstream_id, canonical_key, title, title_key, title_aliases_json,
               authors_json, journal, journal_name, status, status_group, evidence_url, paper_url,
               ssrn_url, source_author, source_author_key, source_scope, first_seen, last_verified,
               last_attempted, source_updated, evidence_excerpt, verification_status, eligibility_json,
               topics_json, raw_json, upstream_hash, upstream_present, source, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'upstream', ?, ?)",
            params![
                record.dataset,
                record.upstream_id,
                record.canonical_key,
                record.title,
                record.title_key,
                serde_json::to_string(&record.title_aliases)?,
                serde_json::to_string(&record.authors)?,
                record.journal,
                record.journal_name,
                record.status,
                record.status_group,
                record.evidence_url,
                record.paper_url,
                record.ssrn_url,
                record.source_author,
                record.source_author_key,
                record.source_scope,
                record.first_seen,
                record.last_verified,
                record.last_attempted,
                record.source_updated,
                record.evidence_excerpt,
                record.verification_status,
                record
                    .eligibility
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                serde_json::to_string(&record.topics)?,
                record.raw_json,
                record.upstream_hash,
                now,
                now
            ],
        )?;
        let row_id = conn.last_insert_rowid();
        if emit_events {
            insert_event(
                conn,
                row_id,
                "discovered",
                "",
                &record.status,
                &format!("imported from {}", record.dataset),
                &today,
            )?;
        }
        Ok((row_id, true, false))
    }
}

pub fn insert_event(
    conn: &Connection,
    paper_id: i64,
    event_type: &str,
    old_status: &str,
    new_status: &str,
    detail: &str,
    seen_on: &str,
) -> Result<()> {
    conn.execute(
        "INSERT INTO paper_events (paper_id, event_type, old_status, new_status, detail, seen_on)
         VALUES (?, ?, ?, ?, ?, ?)",
        params![paper_id, event_type, old_status, new_status, detail, seen_on],
    )?;
    Ok(())
}

pub fn apply_dataset(
    conn: &Connection,
    dataset: &str,
    payload: &Value,
    emit_events: bool,
) -> Result<(usize, usize, usize, usize)> {
    let items = payload
        .get("items")
        .and_then(|items| items.as_array())
        .with_context(|| format!("{dataset}: missing items array"))?;
    let mut ids = HashSet::new();
    let mut new_count = 0;
    let mut changed_count = 0;
    let mut total = 0;
    for item in items {
        let record = record_from_item(dataset, item)?;
        if record.title_key.is_empty()
            || record.journal.trim().is_empty()
            || record.journal.eq_ignore_ascii_case("Unspecified")
        {
            continue;
        }
        if !ids.insert(record.upstream_id.clone()) {
            anyhow::bail!("{dataset}: duplicate upstream id {}", record.upstream_id);
        }
        let (_, is_new, changed) = upsert_paper(conn, record, emit_events)?;
        if is_new {
            new_count += 1;
        } else if changed {
            changed_count += 1;
        }
        total += 1;
    }

    let mut removed = 0;
    let existing = {
        let mut stmt = conn.prepare(
            "SELECT row_id, upstream_id FROM papers
             WHERE dataset = ? AND source = 'upstream' AND upstream_present = 1",
        )?;
        let rows = stmt.query_map([dataset], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (row_id, upstream_id) in existing {
        if ids.contains(&upstream_id) {
            continue;
        }
        conn.execute(
            "UPDATE papers SET upstream_present = 0, updated_at = ? WHERE row_id = ?",
            params![now_iso(), row_id],
        )?;
        insert_event(
            conn,
            row_id,
            "upstream_removed",
            "",
            "",
            "record no longer present upstream",
            &today(),
        )?;
        removed += 1;
    }
    Ok((total, new_count, changed_count, removed))
}

fn row_to_paper(row: &Row<'_>) -> rusqlite::Result<PaperRow> {
    let authors_json: String = row.get("authors_json")?;
    let authors = serde_json::from_str::<Vec<String>>(&authors_json).unwrap_or_default();
    let dataset: String = row.get("dataset")?;
    Ok(PaperRow {
        row_id: row.get("row_id")?,
        datasets: vec![dataset.clone()],
        dataset,
        upstream_id: row.get("upstream_id")?,
        title: row.get("title")?,
        authors,
        journal: row.get("journal")?,
        journal_name: row.get("journal_name")?,
        status: row.get("status")?,
        status_group: row.get("status_group")?,
        evidence_url: row.get("evidence_url")?,
        paper_url: row.get("paper_url")?,
        ssrn_url: row.get("ssrn_url")?,
        source_author: row.get("source_author")?,
        source_scope: row.get("source_scope")?,
        first_seen: row.get("first_seen")?,
        last_verified: row.get("last_verified")?,
        last_attempted: row.get("last_attempted")?,
        source_updated: row.get("source_updated")?,
        evidence_excerpt: row.get("evidence_excerpt")?,
        verification_status: row.get("verification_status")?,
        upstream_present: row.get::<_, i64>("upstream_present")? != 0,
        source: row.get("source")?,
        updated_at: row.get("updated_at")?,
    })
}

fn status_rank(status: &str) -> u8 {
    match status {
        "Published" => 9,
        "Accepted" => 8,
        "Conditionally Accepted" => 7,
        "Forthcoming" => 6,
        "R&R" => 5,
        "Reject & Resubmit" => 4,
        "Retired" => 2,
        "Unverified" => 1,
        _ => 0,
    }
}

pub fn list_papers(conn: &Connection, filter: &PaperFilter) -> Result<PaperPage> {
    let dataset = filter.dataset.clone().unwrap_or_else(|| "all".to_string());
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 500) as usize;
    let include_absent = filter.include_absent.unwrap_or(false);

    let mut sql = String::from("SELECT * FROM papers WHERE 1 = 1");
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if dataset != "all" {
        sql.push_str(" AND dataset = ?");
        args.push(Box::new(dataset.clone()));
    }
    if !include_absent {
        sql.push_str(" AND upstream_present = 1");
    }
    if let Some(journal) = filter.journal.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        sql.push_str(" AND journal = ?");
        args.push(Box::new(journal.clone()));
    }
    if let Some(status) = filter.status.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        if status == "active_rr" || status == "accepted" || status == "published" {
            sql.push_str(" AND status_group = ?");
        } else {
            sql.push_str(" AND status = ?");
        }
        args.push(Box::new(status.clone()));
    }
    if let Some(year) = filter.year.as_ref().filter(|value| !value.is_empty()) {
        sql.push_str(" AND (substr(first_seen, 1, 4) = ? OR substr(last_verified, 1, 4) = ? OR substr(source_updated, 1, 4) = ?)");
        args.push(Box::new(year.clone()));
        args.push(Box::new(year.clone()));
        args.push(Box::new(year.clone()));
    }
    if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
        let like = format!("%{query}%");
        sql.push_str(
            " AND (title LIKE ? OR authors_json LIKE ? OR source_author LIKE ? OR journal_name LIKE ?)",
        );
        for _ in 0..4 {
            args.push(Box::new(like.clone()));
        }
    }
    sql.push_str(" ORDER BY row_id DESC");

    let mut stmt = conn.prepare(&sql)?;
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let rows = stmt
        .query_map(param_refs.as_slice(), row_to_paper)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut grouped: HashMap<String, PaperRow> = HashMap::new();
    if dataset == "all" {
        for row in rows {
            let key = {
                let title_key = title_key(&row.title);
                let journal = &row.journal;
                format!("{title_key}|{journal}")
            };
            match grouped.get_mut(&key) {
                None => {
                    grouped.insert(key, row);
                }
                Some(current) => {
                    if !current.datasets.contains(&row.dataset) {
                        current.datasets.push(row.dataset.clone());
                    }
                    if status_rank(&row.status) > status_rank(&current.status) {
                        let mut merged = row;
                        merged.datasets = current.datasets.clone();
                        if !merged.datasets.contains(&merged.dataset) {
                            merged.datasets.push(merged.dataset.clone());
                        }
                        grouped.insert(key, merged);
                    }
                }
            }
        }
    } else {
        for row in rows {
            grouped.insert(format!("{}|{}", row.row_id, row.dataset), row);
        }
    }

    let mut items = grouped.into_values().collect::<Vec<_>>();
    items.sort_by(|a, b| {
        b.last_verified
            .cmp(&a.last_verified)
            .then_with(|| b.row_id.cmp(&a.row_id))
    });
    let total = items.len();
    let start = ((page - 1) as usize * page_size).min(total);
    let end = (start + page_size).min(total);
    Ok(PaperPage {
        items: items[start..end].to_vec(),
        total,
        page,
        page_size: page_size as u32,
    })
}

pub fn get_paper(conn: &Connection, row_id: i64) -> Result<PaperDetail> {
    let paper = conn
        .query_row("SELECT * FROM papers WHERE row_id = ?", [row_id], row_to_paper)
        .optional()?
        .with_context(|| format!("paper {row_id} not found"))?;
    let mut datasets = {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT dataset FROM papers WHERE title_key = ? AND journal = ? AND upstream_present = 1",
        )?;
        stmt.query_map(params![title_key(&paper.title), paper.journal], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    datasets.sort();
    datasets.dedup();
    let mut paper = paper;
    paper.datasets = datasets;

    let title_aliases = conn
        .query_row(
            "SELECT title_aliases_json FROM papers WHERE row_id = ?",
            [row_id],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|value| serde_json::from_str::<Vec<String>>(&value).ok())
        .unwrap_or_default();
    let (topics, eligibility, raw) = conn.query_row(
        "SELECT topics_json, eligibility_json, raw_json FROM papers WHERE row_id = ?",
        [row_id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
            ))
        },
    )?;
    let topics = serde_json::from_str::<Vec<String>>(&topics).unwrap_or_default();
    let eligibility = eligibility.and_then(|value| serde_json::from_str::<Value>(&value).ok());
    let raw = serde_json::from_str::<Value>(&raw).ok();

    let mut stmt = conn.prepare(
        "SELECT e.id, e.paper_id, p.title, p.journal, e.event_type, e.old_status, e.new_status,
                e.detail, e.seen_on
         FROM paper_events e JOIN papers p ON p.row_id = e.paper_id
         WHERE e.paper_id = ? ORDER BY e.id DESC LIMIT 100",
    )?;
    let events = stmt
        .query_map([row_id], |row| {
            Ok(EventRow {
                id: row.get(0)?,
                paper_id: row.get(1)?,
                title: row.get(2)?,
                journal: row.get(3)?,
                event_type: row.get(4)?,
                old_status: row.get(5)?,
                new_status: row.get(6)?,
                detail: row.get(7)?,
                seen_on: row.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(PaperDetail {
        paper,
        title_aliases,
        topics,
        eligibility,
        raw,
        events,
    })
}

pub fn seed_authors_from_papers(conn: &Connection) -> Result<usize> {
    let existing: i64 = conn.query_row("SELECT COUNT(*) FROM authors", [], |row| row.get(0))?;
    if existing > 0 {
        return Ok(0);
    }
    let mut stmt = conn.prepare(
        "SELECT source_author, source_author_key, dataset, evidence_url
         FROM papers WHERE source_author != '' AND upstream_present = 1",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut grouped: HashMap<String, (String, HashSet<String>, Vec<String>)> = HashMap::new();
    for (name, key, dataset, evidence) in rows {
        if key.is_empty() {
            continue;
        }
        let entry = grouped
            .entry(key)
            .or_insert_with(|| (name.clone(), HashSet::new(), Vec::new()));
        entry.1.insert(dataset);
        if !evidence.is_empty() && !entry.2.contains(&evidence) {
            entry.2.push(evidence);
        }
    }
    let now = now_iso();
    let mut inserted = 0;
    for (key, (name, datasets, urls)) in grouped {
        let exists: Option<i64> = conn
            .query_row("SELECT id FROM authors WHERE name_key = ? LIMIT 1", [&key], |row| {
                row.get(0)
            })
            .optional()?;
        if exists.is_some() {
            continue;
        }
        let preferred = urls
            .iter()
            .find(|url| !crate::core::text::looks_like_pdf(url))
            .cloned()
            .or_else(|| urls.first().cloned())
            .unwrap_or_default();
        let field = if datasets.len() == 1 {
            datasets.iter().next().cloned().unwrap_or_default()
        } else {
            "multiple".to_string()
        };
        conn.execute(
            "INSERT INTO authors (
               name, name_key, aliases_json, homepage_url, alternate_urls_json,
               identity_evidence_url, field, active, source, notes, last_scanned,
               scan_status, scan_error, created_at, updated_at
             ) VALUES (?, ?, '[]', ?, ?, ?, ?, 1, 'paper_seed', '', NULL, '', '', ?, ?)",
            params![
                name,
                key,
                preferred,
                serde_json::to_string(
                    &urls.iter().skip(1).cloned().collect::<Vec<_>>()
                )?,
                preferred,
                field,
                now,
                now
            ],
        )?;
        inserted += 1;
    }
    Ok(inserted)
}

pub fn journal_counts(conn: &Connection) -> Result<Vec<JournalCount>> {
    let mut stmt = conn.prepare(
        "SELECT j.code, j.name, j.field, j.core,
                (SELECT COUNT(*) FROM papers p WHERE p.journal = j.code AND p.upstream_present = 1) AS count,
                (SELECT COUNT(*) FROM papers p WHERE p.journal = j.code AND p.status_group = 'active_rr' AND p.upstream_present = 1) AS rr_count
         FROM journals j
         ORDER BY j.core DESC, count DESC, j.code",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(JournalCount {
                code: row.get(0)?,
                name: row.get(1)?,
                field: row.get(2)?,
                core: row.get::<_, i64>(3)? != 0,
                count: row.get(4)?,
                rr_count: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn register_extended_journals(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT journal, MAX(journal_name) FROM papers
         WHERE journal != '' AND journal != 'Unspecified' GROUP BY journal",
    )?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (code, name) in rows {
        super::db::register_journal(conn, &code, &name)?;
    }
    Ok(())
}

pub fn paper_by_title_journal(
    conn: &Connection,
    title: &str,
    journal: &str,
) -> Result<Option<(i64, String, String, String)>> {
    let key = revision_title_key(title);
    let mut stmt = conn.prepare(
        "SELECT row_id, title, status, dataset FROM papers
         WHERE title_key = ? AND journal = ? AND upstream_present = 1
         ORDER BY row_id LIMIT 1",
    )?;
    let found = stmt
        .query_row(params![key, journal], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()?;
    Ok(found)
}

pub fn paper_by_title_any_journal(
    conn: &Connection,
    title: &str,
) -> Result<Option<(i64, String, String, String)>> {
    let key = revision_title_key(title);
    let mut stmt = conn.prepare(
        "SELECT row_id, title, journal, status FROM papers
         WHERE title_key = ? AND upstream_present = 1
         ORDER BY row_id LIMIT 1",
    )?;
    let found = stmt
        .query_row([key], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()?;
    Ok(found)
}

pub fn mark_verification(
    conn: &Connection,
    row_id: i64,
    status: &str,
    excerpt: &str,
    verification: &str,
    note: &str,
) -> Result<bool> {
    let (old_status, old_verification, old_verified) = conn.query_row(
        "SELECT status, verification_status, last_verified FROM papers WHERE row_id = ?",
        [row_id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        },
    )?;
    let today = today();
    let strong = is_strong_status(&old_status);
    let new_status = if strong && !is_strong_status(status) {
        old_status.clone()
    } else {
        status.to_string()
    };
    conn.execute(
        "UPDATE papers SET status = ?, status_group = ?, last_verified = ?, last_attempted = ?,
           evidence_excerpt = ?, verification_status = ?, updated_at = ? WHERE row_id = ?",
        params![
            new_status,
            status_group(&new_status),
            today,
            today,
            excerpt,
            verification,
            now_iso(),
            row_id
        ],
    )?;
    let changed = old_status != new_status;
    if changed {
        insert_event(
            conn,
            row_id,
            "status_changed",
            &old_status,
            &new_status,
            note,
            &today,
        )?;
    } else if old_verification != verification || old_verified != today {
        insert_event(
            conn,
            row_id,
            "verified",
            &old_status,
            &new_status,
            note,
            &today,
        )?;
    }
    Ok(changed)
}

pub fn mark_recheck_failed(conn: &Connection, row_id: i64) -> Result<()> {
    conn.execute(
        "UPDATE papers SET last_attempted = ?, verification_status =
           CASE WHEN last_verified = '' THEN 'reference_only' ELSE 'needs_recheck' END,
           updated_at = ? WHERE row_id = ?",
        params![today(), now_iso(), row_id],
    )?;
    Ok(())
}

pub fn dashboard(conn: &Connection, _db: &super::db::Db) -> Result<Dashboard> {
    let total_papers: i64 = conn.query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))?;
    let unique_papers: i64 = conn.query_row(
        "SELECT COUNT(DISTINCT canonical_key) FROM papers WHERE upstream_present = 1",
        [],
        |row| row.get(0),
    )?;
    let labels = [
        ("finance", "Finance"),
        ("economics", "Economics"),
        ("accounting", "Accounting"),
        ("management", "Management"),
        ("local", "Local"),
    ];
    let mut by_dataset = Vec::new();
    for (key, label) in labels {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM papers WHERE dataset = ? AND upstream_present = 1",
            [key],
            |row| row.get(0),
        )?;
        by_dataset.push(CountItem {
            key: key.to_string(),
            label: label.to_string(),
            count,
        });
    }
    let active_rr: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE status IN ('R&R', 'Invited revision') AND upstream_present = 1",
        [],
        |row| row.get(0),
    )?;
    let reject_rr: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE status = 'Reject & Resubmit' AND upstream_present = 1",
        [],
        |row| row.get(0),
    )?;
    let authors: i64 = conn.query_row("SELECT COUNT(*) FROM authors", [], |row| row.get(0))?;
    let active_authors: i64 =
        conn.query_row("SELECT COUNT(*) FROM authors WHERE active = 1", [], |row| row.get(0))?;
    let upstream_authors: i64 =
        conn.query_row("SELECT COUNT(*) FROM upstream_authors", [], |row| row.get(0))?;
    let pending_review: i64 = conn.query_row(
        "SELECT COUNT(*) FROM review_queue WHERE status = 'pending'",
        [],
        |row| row.get(0),
    )?;
    let journals = journal_counts(conn)?;

    let mut stmt = conn.prepare(
        "SELECT e.id, e.paper_id, p.title, p.journal, e.event_type, e.old_status, e.new_status,
                e.detail, e.seen_on
         FROM paper_events e JOIN papers p ON p.row_id = e.paper_id
         ORDER BY e.id DESC LIMIT 40",
    )?;
    let recent_events = stmt
        .query_map([], |row| {
            Ok(ChangeRow {
                id: row.get(0)?,
                paper_id: row.get(1)?,
                title: row.get(2)?,
                journal: row.get(3)?,
                event_type: row.get(4)?,
                old_status: row.get(5)?,
                new_status: row.get(6)?,
                detail: row.get(7)?,
                seen_on: row.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let last_sync = last_run(conn, "upstream")?;
    let last_scan = last_run(conn, "scan")?;
    let upstream_sha = super::db::get_meta(conn, "upstream_sha")?.unwrap_or_default();
    let last_sync_at = super::db::get_meta(conn, "last_sync_at")?.unwrap_or_default();
    let meta = super::db::get_meta(conn, "upstream_meta")?
        .and_then(|value| serde_json::from_str::<Value>(&value).ok());

    let today_date = Local::now().date_naive();
    let week_start = (today_date - Duration::days(6)).format("%Y-%m-%d").to_string();
    let week_new_papers: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE upstream_present = 1 AND substr(first_seen, 1, 10) >= ?",
        [&week_start],
        |row| row.get(0),
    )?;
    let week_new_rr: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE upstream_present = 1 AND status_group = 'active_rr' AND substr(first_seen, 1, 10) >= ?",
        [&week_start],
        |row| row.get(0),
    )?;
    let mut daily_changes = Vec::with_capacity(14);
    let start_date = today_date - Duration::days(13);
    for offset in 0..14 {
        let date = (start_date + Duration::days(offset)).format("%Y-%m-%d").to_string();
        let added: i64 = conn.query_row(
            "SELECT COUNT(*) FROM papers WHERE upstream_present = 1 AND substr(first_seen, 1, 10) = ?",
            [&date],
            |row| row.get(0),
        )?;
        let removed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM paper_events WHERE event_type IN ('upstream_removed', 'removed') AND substr(seen_on, 1, 10) = ?",
            [&date],
            |row| row.get(0),
        )?;
        daily_changes.push(DailyChange { date, added, removed });
    }

    Ok(Dashboard {
        total_papers,
        unique_papers,
        by_dataset,
        active_rr,
        reject_rr,
        authors,
        active_authors,
        upstream_authors,
        pending_review,
        journals,
        recent_events,
        last_sync,
        last_scan,
        upstream_sha,
        last_sync_at,
        meta,
        week_new_papers,
        week_new_rr,
        daily_changes,
    })
}

fn last_run(conn: &Connection, mode: &str) -> Result<Option<RunRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, mode, started_at, COALESCE(finished_at, ''), status, sources, fetched, failed,
                new_papers, changed_papers, candidates, error
         FROM sync_runs WHERE mode IN (?, 'import') ORDER BY id DESC LIMIT 1",
    )?;
    let mut rows = stmt.query_map([mode], |row| {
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
    })?;
    Ok(rows.next().transpose()?)
}

pub fn clone_path_from_settings(settings: &settings::Settings) -> Option<std::path::PathBuf> {
    settings::detect_clone(settings)
}

pub fn save_local_paper(conn: &Connection, input: &LocalPaperInput) -> Result<i64> {
    let title = input.title.trim();
    if title.is_empty() {
        anyhow::bail!("标题不能为空");
    }
    let journal = journals::canonical_code(&input.journal);
    let journal = if journal.is_empty() {
        "Unspecified".to_string()
    } else {
        journal
    };
    let journal_name = journals::journal_name(&journal);
    let title_key = title_key(title);
    let canonical_key = format!("{title_key}|{journal}");
    let status = input.status.trim();
    let status = if status.is_empty() { "R&R" } else { status };
    let status_group = status_group(status);
    let authors_json = serde_json::to_string(&input.authors)?;
    let source_author_key = name_key(&input.source_author);
    let now = now_iso();
    let today = today();

    if let Some(row_id) = input.row_id {
        let source: String = conn
            .query_row("SELECT source FROM papers WHERE row_id = ?", [row_id], |row| {
                row.get(0)
            })
            .with_context(|| format!("paper {row_id} not found"))?;
        if source != "local" {
            anyhow::bail!("只能编辑本地新增的论文");
        }
        conn.execute(
            "UPDATE papers SET canonical_key = ?, title = ?, title_key = ?, authors_json = ?,
               journal = ?, journal_name = ?, status = ?, status_group = ?, evidence_url = ?,
               paper_url = ?, ssrn_url = ?, source_author = ?, source_author_key = ?, updated_at = ?
             WHERE row_id = ?",
            params![
                canonical_key,
                title,
                title_key,
                authors_json,
                journal,
                journal_name,
                status,
                status_group,
                input.evidence_url.trim(),
                input.paper_url.trim(),
                input.ssrn_url.trim(),
                input.source_author.trim(),
                source_author_key,
                now,
                row_id
            ],
        )?;
        insert_event(
            conn,
            row_id,
            "updated",
            status,
            status,
            "local paper edited by user",
            &today,
        )?;
        return Ok(row_id);
    }

    let dataset = if matches!(
        input.dataset.as_str(),
        "finance" | "economics" | "accounting" | "management"
    ) {
        input.dataset.as_str()
    } else {
        "local"
    };
    let upstream_id = format!(
        "local-{}",
        &sha256_hex(&format!("{title_key}|{journal}|{}", now_iso()))[..16]
    );
    let raw = serde_json::to_string(&serde_json::json!({
        "id": upstream_id,
        "title": title,
        "authors": input.authors,
        "journal": journal,
        "journal_name": journal_name,
        "status": status,
        "evidence_url": input.evidence_url,
        "paper_url": input.paper_url,
        "ssrn_url": input.ssrn_url,
        "source_author": input.source_author,
    }))?;
    conn.execute(
        "INSERT INTO papers (
           dataset, upstream_id, canonical_key, title, title_key, title_aliases_json, authors_json,
           journal, journal_name, status, status_group, evidence_url, paper_url, ssrn_url,
           source_author, source_author_key, source_scope, first_seen, last_verified, last_attempted,
           source_updated, evidence_excerpt, verification_status, eligibility_json, topics_json,
           raw_json, upstream_hash, upstream_present, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, ?, ?, '', '', 'manual',
           NULL, '[]', ?, ?, 1, 'local', ?, ?)",
        params![
            dataset,
            upstream_id,
            canonical_key,
            title,
            title_key,
            authors_json,
            journal,
            journal_name,
            status,
            status_group,
            input.evidence_url.trim(),
            input.paper_url.trim(),
            input.ssrn_url.trim(),
            input.source_author.trim(),
            source_author_key,
            today,
            today,
            today,
            raw,
            sha256_hex(&raw),
            now,
            now
        ],
    )?;
    let row_id = conn.last_insert_rowid();
    insert_event(conn, row_id, "discovered", "", status, "added manually", &today)?;
    Ok(row_id)
}
