use crate::core::ai::AiVerdict;
use crate::core::machine::MachineDecision;
use crate::core::models::{ActionResult, Candidate, ReviewFilter, ReviewInput, ReviewRow};
use crate::core::papers;
use crate::core::text::{name_key, now_iso, revision_title_key, sha256_hex, status_group, today};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};

pub fn insert_candidate(
    conn: &Connection,
    candidate: &Candidate,
    author_id: Option<i64>,
    author_name: &str,
    machine: &MachineDecision,
) -> Result<i64> {
    let title_key = revision_title_key(&candidate.title);
    if title_key.is_empty() {
        return Ok(0);
    }
    let journal = crate::core::journals::canonical_code(&candidate.journal);
    let journal_name = if candidate.journal_name.is_empty() {
        crate::core::journals::journal_name(&journal)
    } else {
        candidate.journal_name.clone()
    };
    let matched = papers::paper_by_title_journal(conn, &candidate.title, &journal)?;
    let matched_id = matched.as_ref().map(|item| item.0);
    let queue_status = if machine.verdict == "discard" {
        "discarded"
    } else {
        "pending"
    };
    conn.execute(
        "INSERT INTO review_queue (
           title, title_key, journal, journal_name, candidate_status, paper_url, evidence_url,
           evidence_excerpt, author_id, author_name, discovered_on, status, matched_paper_id,
           note, machine_score, machine_verdict, machine_reason, raw_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
         ON CONFLICT(title_key, journal, evidence_url) DO UPDATE SET
           evidence_excerpt = CASE WHEN review_queue.status = 'pending' THEN excluded.evidence_excerpt ELSE review_queue.evidence_excerpt END,
           discovered_on = CASE WHEN review_queue.status = 'pending' THEN excluded.discovered_on ELSE review_queue.discovered_on END,
           author_id = COALESCE(review_queue.author_id, excluded.author_id),
           author_name = CASE WHEN review_queue.author_name = '' THEN excluded.author_name ELSE review_queue.author_name END,
           machine_score = CASE WHEN review_queue.status = 'pending' THEN excluded.machine_score ELSE review_queue.machine_score END,
           machine_verdict = CASE WHEN review_queue.status = 'pending' THEN excluded.machine_verdict ELSE review_queue.machine_verdict END,
           machine_reason = CASE WHEN review_queue.status = 'pending' THEN excluded.machine_reason ELSE review_queue.machine_reason END",
        params![
            candidate.title,
            title_key,
            journal,
            journal_name,
            candidate.status,
            candidate.paper_url,
            candidate.evidence_url,
            candidate.evidence_excerpt,
            author_id,
            author_name,
            today(),
            queue_status,
            matched_id,
            machine.score,
            machine.verdict,
            machine.reason,
            serde_json::to_string(candidate)?
        ],
    )?;
    let id = conn.query_row(
        "SELECT id FROM review_queue WHERE title_key = ? AND journal = ? AND evidence_url = ?",
        params![title_key, journal, candidate.evidence_url],
        |row| row.get(0),
    )?;
    Ok(id)
}

pub fn list_review(conn: &Connection, filter: &ReviewFilter) -> Result<Vec<ReviewRow>> {
    let status = filter.status.as_deref().unwrap_or("pending");
    let mut sql = String::from(
        "SELECT q.id, q.title, q.journal, q.journal_name, q.evidence_url, q.evidence_excerpt,
                q.author_id, q.author_name, q.discovered_on, q.status, q.candidate_status,
                q.paper_url, q.matched_paper_id,
                COALESCE(p.title, ''), COALESCE(p.dataset, ''), q.note,
                q.machine_score, q.machine_verdict, q.machine_reason
         FROM review_queue q LEFT JOIN papers p ON p.row_id = q.matched_paper_id
         WHERE 1 = 1",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    match status {
        "approved" => {
            sql.push_str(" AND q.status IN ('approved', 'auto_approved', 'ai_approved')");
        }
        "rejected" => {
            sql.push_str(" AND q.status IN ('rejected', 'discarded')");
        }
        "all" => {}
        other => {
            sql.push_str(" AND q.status = ?");
            args.push(Box::new(other.to_string()));
        }
    }
    if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
        let like = format!("%{query}%");
        sql.push_str(" AND (q.title LIKE ? OR q.journal LIKE ? OR q.author_name LIKE ? OR q.evidence_url LIKE ?)");
        for _ in 0..4 {
            args.push(Box::new(like.clone()));
        }
    }
    sql.push_str(" ORDER BY q.id DESC LIMIT 500");
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            Ok(ReviewRow {
                id: row.get(0)?,
                title: row.get(1)?,
                journal: row.get(2)?,
                journal_name: row.get(3)?,
                evidence_url: row.get(4)?,
                evidence_excerpt: row.get(5)?,
                author_id: row.get(6)?,
                author_name: row.get(7)?,
                discovered_on: row.get(8)?,
                status: row.get(9)?,
                candidate_status: row.get(10)?,
                paper_url: row.get(11)?,
                matched_paper_id: row.get(12)?,
                matched_title: row.get(13)?,
                matched_dataset: row.get(14)?,
                note: row.get(15)?,
                machine_score: row.get(16)?,
                machine_verdict: row.get(17)?,
                machine_reason: row.get(18)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn update_candidate(conn: &Connection, input: &ReviewInput) -> Result<ActionResult> {
    let title = input.title.trim();
    if title.is_empty() {
        anyhow::bail!("标题不能为空");
    }
    let journal = crate::core::journals::canonical_code(&input.journal);
    let journal_name = crate::core::journals::journal_name(&journal);
    let title_key = revision_title_key(title);
    let status = if input.status.trim().is_empty() {
        "R&R"
    } else {
        input.status.trim()
    };
    let matched = papers::paper_by_title_journal(conn, title, &journal)?;
    let matched_id = matched.as_ref().map(|item| item.0);
    conn.execute(
        "UPDATE review_queue SET title = ?, title_key = ?, journal = ?, journal_name = ?,
           candidate_status = ?, paper_url = ?, evidence_url = ?, evidence_excerpt = ?,
           author_name = ?, note = ?, matched_paper_id = ? WHERE id = ?",
        params![
            title,
            title_key,
            journal,
            journal_name,
            status,
            input.paper_url.trim(),
            input.evidence_url.trim(),
            input.evidence_excerpt.trim(),
            input.author_name.trim(),
            input.note.trim(),
            matched_id,
            input.id
        ],
    )?;
    Ok(ActionResult {
        ok: true,
        message: "候选已更新".to_string(),
    })
}

pub fn approve_candidate(conn: &Connection, id: i64) -> Result<ActionResult> {
    approve_candidate_with(conn, id, "user")
}

pub fn approve_candidate_auto(conn: &Connection, id: i64) -> Result<ActionResult> {
    approve_candidate_with(conn, id, "machine")
}

pub fn approve_candidate_ai(conn: &Connection, id: i64) -> Result<ActionResult> {
    approve_candidate_with(conn, id, "ai")
}

fn approve_candidate_with(conn: &Connection, id: i64, mode: &str) -> Result<ActionResult> {
    let (title, journal, journal_name, status, paper_url, evidence_url, excerpt, author_id, author_name, raw_json, machine_reason) =
        conn.query_row(
            "SELECT title, journal, journal_name, candidate_status, paper_url, evidence_url,
                    evidence_excerpt, author_id, author_name, COALESCE(raw_json, '{}'),
                    machine_reason
             FROM review_queue WHERE id = ?",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<i64>>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                ))
            },
        )
        .with_context(|| format!("review candidate {id} not found"))?;

    let (verification, note, queue_status) = match mode {
        "machine" => (
            "machine_confirmed",
            format!("machine auto-approved: {machine_reason}"),
            "auto_approved",
        ),
        "ai" => (
            "ai_confirmed",
            format!("AI approved: {machine_reason}"),
            "ai_approved",
        ),
        _ => (
            "primary_confirmed",
            "approved from local scan review".to_string(),
            "approved",
        ),
    };

    let matched = papers::paper_by_title_journal(conn, &title, &journal)?;
    if let Some((paper_id, _, _, _)) = matched {
        let changed = papers::mark_verification(
            conn,
            paper_id,
            &status,
            &excerpt,
            verification,
            &note,
        )?;
        conn.execute(
            "UPDATE review_queue SET status = ?, matched_paper_id = ? WHERE id = ?",
            params![queue_status, paper_id, id],
        )?;
        return Ok(ActionResult {
            ok: true,
            message: if changed {
                format!("已核验并更新论文 #{paper_id} 的状态")
            } else {
                format!("已核验论文 #{paper_id}")
            },
        });
    }

    let dataset = match author_id {
        Some(author_id) => conn
            .query_row("SELECT field FROM authors WHERE id = ?", [author_id], |row| {
                row.get::<_, String>(0)
            })
            .optional()?
            .filter(|field| matches!(field.as_str(), "finance" | "economics" | "accounting" | "management"))
            .unwrap_or_else(|| "local".to_string()),
        None => "local".to_string(),
    };
    let title_key = revision_title_key(&title);
    let canonical_key = format!("{title_key}|{journal}");
    let upstream_id = format!(
        "local-{}",
        &sha256_hex(&format!("{title_key}|{journal}|{evidence_url}"))[..16]
    );
    let now = now_iso();
    let today = today();
    let authors_json = serde_json::to_string(&if author_name.is_empty() {
        Vec::<String>::new()
    } else {
        vec![author_name.clone()]
    })?;
    let raw = if raw_json == "{}" {
        serde_json::to_string(&serde_json::json!({
            "title": title,
            "journal": journal,
            "status": status,
            "paper_url": paper_url,
            "evidence_url": evidence_url,
            "evidence_excerpt": excerpt,
            "source_author": author_name,
            "machine_reason": machine_reason
        }))?
    } else {
        raw_json
    };
    conn.execute(
        "INSERT INTO papers (
           dataset, upstream_id, canonical_key, title, title_key, title_aliases_json, authors_json,
           journal, journal_name, status, status_group, evidence_url, paper_url, ssrn_url,
           source_author, source_author_key, source_scope, first_seen, last_verified, last_attempted,
           source_updated, evidence_excerpt, verification_status, eligibility_json, topics_json,
           raw_json, upstream_hash, upstream_present, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'local', ?, ?, ?, '', ?, ?,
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
            status_group(&status),
            evidence_url,
            paper_url,
            author_name,
            name_key(&author_name),
            today,
            today,
            today,
            excerpt,
            verification,
            raw,
            sha256_hex(&raw),
            now,
            now
        ],
    )?;
    let paper_id = conn.last_insert_rowid();
    papers::insert_event(
        conn,
        paper_id,
        "discovered",
        "",
        &status,
        &note,
        &today,
    )?;
    conn.execute(
        "UPDATE review_queue SET status = ?, matched_paper_id = ? WHERE id = ?",
        params![queue_status, paper_id, id],
    )?;
    Ok(ActionResult {
        ok: true,
        message: match mode {
            "machine" => format!("机器通过，已新建本地论文 #{paper_id}"),
            "ai" => format!("AI 通过，已新建本地论文 #{paper_id}"),
            _ => format!("已新建本地论文 #{paper_id}"),
        },
    })
}

pub fn apply_ai(
    conn: &Connection,
    id: i64,
    verdict: &AiVerdict,
    auto_approve: bool,
    confidence_threshold: f64,
) -> Result<crate::core::ai::AiReviewSummary> {
    let current = conn
        .query_row(
            "SELECT title, journal, candidate_status, machine_reason FROM review_queue WHERE id = ?",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .with_context(|| format!("review candidate {id} not found"))?;
    let title = if verdict.title.trim().chars().count() >= 12 {
        verdict.title.trim().to_string()
    } else {
        current.0
    };
    let journal = if verdict.journal.is_empty() {
        current.1
    } else {
        verdict.journal.clone()
    };
    let status = if verdict.status.is_empty() {
        current.2
    } else {
        verdict.status.clone()
    };
    let title_key = revision_title_key(&title);
    let journal_name = crate::core::journals::journal_name(&journal);
    let matched = papers::paper_by_title_journal(conn, &title, &journal)?;
    let matched_id = matched.as_ref().map(|item| item.0);
    let reason = format!("AI: {}", verdict.reason);
    conn.execute(
        "UPDATE review_queue SET title = ?, title_key = ?, journal = ?, journal_name = ?,
           candidate_status = ?, paper_url = CASE WHEN ? != '' THEN ? ELSE paper_url END,
           matched_paper_id = ?, machine_score = ?, machine_verdict = 'ai', machine_reason = ?,
           note = ? WHERE id = ?",
        params![
            title,
            title_key,
            journal,
            journal_name,
            status,
            verdict.paper_url,
            verdict.paper_url,
            matched_id,
            (verdict.confidence * 10.0).round() as i64,
            reason,
            reason,
            id
        ],
    )?;
    let approved = verdict.is_rr && auto_approve && verdict.confidence >= confidence_threshold;
    if approved {
        approve_candidate_with(conn, id, "ai")?;
    }
    Ok(crate::core::ai::AiReviewSummary {
        title: conn
            .query_row("SELECT title FROM review_queue WHERE id = ?", [id], |row| row.get(0))
            .unwrap_or_default(),
        journal: conn
            .query_row("SELECT journal FROM review_queue WHERE id = ?", [id], |row| row.get(0))
            .unwrap_or_default(),
        status: conn
            .query_row("SELECT candidate_status FROM review_queue WHERE id = ?", [id], |row| row.get(0))
            .unwrap_or_default(),
        confidence: verdict.confidence,
        reason: verdict.reason.clone(),
        approved,
    })
}

pub fn reject_candidate(conn: &Connection, id: i64, note: &str) -> Result<ActionResult> {
    conn.execute(
        "UPDATE review_queue SET status = 'rejected', note = ? WHERE id = ?",
        params![note, id],
    )?;
    Ok(ActionResult {
        ok: true,
        message: "已忽略该候选".to_string(),
    })
}

pub fn pending_count(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM review_queue WHERE status = 'pending'",
        [],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::authors::save_author;
    use crate::core::models::{AuthorInput, ReviewInput};
    use crate::core::db::Db;
    use crate::core::machine::evaluate;
    use crate::core::models::Candidate;
    use crate::core::settings::Settings;
    use crate::core::journals::JournalMatcher;

    #[test]
    fn auto_approved_candidate_becomes_machine_confirmed_paper() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::new(dir.path().join("test.sqlite"));
        db.init().unwrap();
        let conn = db.open().unwrap();
        let author = save_author(
            &conn,
            &AuthorInput {
                id: None,
                name: "Test Author".to_string(),
                aliases: vec![],
                homepage_url: "https://example.edu/".to_string(),
                alternate_urls: vec![],
                identity_evidence_url: "https://example.edu/".to_string(),
                field: "finance".to_string(),
                active: true,
                notes: String::new(),
            },
        )
        .unwrap();
        let candidate = Candidate {
            title: "Bank Regulation and Market Discipline".to_string(),
            journal: "JF".to_string(),
            journal_name: "Journal of Finance".to_string(),
            status: "R&R".to_string(),
            paper_url: "https://example.edu/paper.pdf".to_string(),
            evidence_url: "https://example.edu/research".to_string(),
            evidence_excerpt: "Revise and Resubmit, Journal of Finance".to_string(),
        };
        let decision = evaluate(
            &candidate,
            "https://example.edu/",
            "https://example.edu/",
            &JournalMatcher::core(),
            &Settings::default(),
        );
        assert_eq!(decision.verdict, "auto", "{}", decision.reason);
        let id = insert_candidate(&conn, &candidate, Some(author.id), "Test Author", &decision).unwrap();
        update_candidate(
            &conn,
            &ReviewInput {
                id,
                title: "Corrected Machine Title".to_string(),
                journal: "JF".to_string(),
                status: "R&R".to_string(),
                paper_url: "https://example.edu/paper.pdf".to_string(),
                evidence_url: "https://example.edu/research".to_string(),
                evidence_excerpt: "Revise and Resubmit, Journal of Finance".to_string(),
                author_name: "Test Author".to_string(),
                note: "edited before approval".to_string(),
            },
        )
        .unwrap();
        let edited_title: String = conn
            .query_row("SELECT title FROM review_queue WHERE id = ?", [id], |row| row.get(0))
            .unwrap();
        assert_eq!(edited_title, "Corrected Machine Title");
        approve_candidate_auto(&conn, id).unwrap();
        let (source, verification, status): (String, String, String) = conn
            .query_row(
                "SELECT source, verification_status, status FROM papers WHERE title = ?",
                ["Corrected Machine Title"],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(source, "local");
        assert_eq!(verification, "machine_confirmed");
        assert_eq!(status, "R&R");
        let queue_status: String = conn
            .query_row("SELECT status FROM review_queue WHERE id = ?", [id], |row| row.get(0))
            .unwrap();
        assert_eq!(queue_status, "auto_approved");
    }
}
