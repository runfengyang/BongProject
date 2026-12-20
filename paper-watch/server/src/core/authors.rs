use crate::core::models::*;
use crate::core::text::{name_key, now_iso};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashSet;

fn row_to_author(row: &Row<'_>) -> rusqlite::Result<AuthorRow> {
    let aliases: String = row.get("aliases_json")?;
    let alternates: String = row.get("alternate_urls_json")?;
    Ok(AuthorRow {
        id: row.get("id")?,
        name: row.get("name")?,
        name_key: row.get("name_key")?,
        aliases: serde_json::from_str(&aliases).unwrap_or_default(),
        homepage_url: row.get("homepage_url")?,
        alternate_urls: serde_json::from_str(&alternates).unwrap_or_default(),
        identity_evidence_url: row.get("identity_evidence_url")?,
        field: row.get("field")?,
        active: row.get::<_, i64>("active")? != 0,
        source: row.get("source")?,
        notes: row.get("notes")?,
        upstream_id: row.get("upstream_id")?,
        last_scanned: row.get::<_, Option<String>>("last_scanned")?.unwrap_or_default(),
        scan_status: row.get("scan_status")?,
        scan_error: row.get("scan_error")?,
        paper_count: row.get("paper_count")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn list_authors(conn: &Connection, filter: &AuthorFilter) -> Result<AuthorPage> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 500);
    let mut where_sql = String::from(" WHERE 1 = 1");
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
        let like = format!("%{query}%");
        where_sql.push_str(" AND (name LIKE ? OR aliases_json LIKE ? OR homepage_url LIKE ?)");
        for _ in 0..3 {
            args.push(Box::new(like.clone()));
        }
    }
    if let Some(field) = filter.field.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        where_sql.push_str(" AND field = ?");
        args.push(Box::new(field.clone()));
    }
    if let Some(active) = filter.active {
        where_sql.push_str(" AND active = ?");
        args.push(Box::new(if active { 1 } else { 0 }));
    }
    if let Some(source) = filter.source.as_ref().filter(|value| !value.is_empty() && *value != "all") {
        where_sql.push_str(" AND source = ?");
        args.push(Box::new(source.clone()));
    }

    let count_sql = format!("SELECT COUNT(*) FROM authors{where_sql}");
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let total: i64 = conn.query_row(&count_sql, param_refs.as_slice(), |row| row.get(0))?;

    let sql = format!(
        "SELECT *, (SELECT COUNT(*) FROM papers p WHERE p.source_author_key = authors.name_key) AS paper_count
         FROM authors{where_sql}
         ORDER BY active DESC, last_scanned DESC, name COLLATE NOCASE
         LIMIT ? OFFSET ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut all_args = args;
    all_args.push(Box::new(page_size as i64));
    all_args.push(Box::new(((page - 1) as i64) * page_size as i64));
    let param_refs = all_args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let items = stmt
        .query_map(param_refs.as_slice(), row_to_author)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(AuthorPage {
        items,
        total: total as usize,
        page,
        page_size: page_size as u32,
    })
}

pub fn get_author(conn: &Connection, id: i64) -> Result<AuthorRow> {
    conn.query_row(
        "SELECT *, (SELECT COUNT(*) FROM papers p WHERE p.source_author_key = authors.name_key) AS paper_count
         FROM authors WHERE id = ?",
        [id],
        row_to_author,
    )
    .optional()?
    .with_context(|| format!("author {id} not found"))
}

pub fn save_author(conn: &Connection, input: &AuthorInput) -> Result<AuthorRow> {
    let name = input.name.trim();
    if name.is_empty() {
        anyhow::bail!("作者姓名不能为空");
    }
    let key = name_key(name);
    let aliases = serde_json::to_string(&input.aliases)?;
    let alternates = serde_json::to_string(&input.alternate_urls)?;
    let now = now_iso();
    if let Some(id) = input.id {
        conn.execute(
            "UPDATE authors SET name = ?, name_key = ?, aliases_json = ?, homepage_url = ?,
               alternate_urls_json = ?, identity_evidence_url = ?, field = ?, active = ?, notes = ?,
               updated_at = ? WHERE id = ?",
            params![
                name,
                key,
                aliases,
                input.homepage_url.trim(),
                alternates,
                input.identity_evidence_url.trim(),
                input.field.trim(),
                if input.active { 1 } else { 0 },
                input.notes.trim(),
                now,
                id
            ],
        )?;
        get_author(conn, id)
    } else {
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM authors WHERE name_key = ? AND homepage_url = ? LIMIT 1",
                params![key, input.homepage_url.trim()],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return get_author(conn, id);
        }
        conn.execute(
            "INSERT INTO authors (
               name, name_key, aliases_json, homepage_url, alternate_urls_json,
               identity_evidence_url, field, active, source, notes, last_scanned,
               scan_status, scan_error, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', '', NULL, '', '', ?, ?)",
            params![
                name,
                key,
                aliases,
                input.homepage_url.trim(),
                alternates,
                input.identity_evidence_url.trim(),
                input.field.trim(),
                if input.active { 1 } else { 0 },
                now,
                now
            ],
        )?;
        get_author(conn, conn.last_insert_rowid())
    }
}

pub fn delete_author(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM authors WHERE id = ?", [id])?;
    Ok(())
}

pub fn set_active(conn: &Connection, id: i64, active: bool) -> Result<()> {
    conn.execute(
        "UPDATE authors SET active = ?, updated_at = ? WHERE id = ?",
        params![if active { 1 } else { 0 }, now_iso(), id],
    )?;
    Ok(())
}

pub fn update_scan_result(
    conn: &Connection,
    id: i64,
    status: &str,
    error: &str,
    scanned_on: &str,
) -> Result<()> {
    conn.execute(
        "UPDATE authors SET last_scanned = ?, scan_status = ?, scan_error = ?, updated_at = ? WHERE id = ?",
        params![scanned_on, status, error, now_iso(), id],
    )?;
    Ok(())
}

pub fn import_csv(conn: &Connection, path: &std::path::Path) -> Result<usize> {
    let mut reader = csv::ReaderBuilder::new().flexible(true).from_path(path)?;
    let headers = reader.headers()?.clone();
    let index = |names: &[&str]| {
        headers
            .iter()
            .position(|header| names.iter().any(|name| header.eq_ignore_ascii_case(name)))
    };
    let name_idx = index(&["name", "姓名"]).context("CSV 缺少 name 列")?;
    let homepage_idx = index(&["homepage", "homepage_url", "url", "主页"]);
    let field_idx = index(&["field", "领域"]);
    let aliases_idx = index(&["aliases", "别名"]);
    let mut inserted = 0;
    let mut seen = HashSet::new();
    for record in reader.records() {
        let record = record?;
        let name = record.get(name_idx).unwrap_or("").trim();
        if name.is_empty() {
            continue;
        }
        let key = name_key(name);
        if !seen.insert(key.clone()) {
            continue;
        }
        let homepage = homepage_idx
            .and_then(|idx| record.get(idx))
            .unwrap_or("")
            .trim();
        let field = field_idx.and_then(|idx| record.get(idx)).unwrap_or("").trim();
        let aliases = aliases_idx
            .and_then(|idx| record.get(idx))
            .unwrap_or("")
            .split([';', ','])
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        let exists: Option<i64> = conn
            .query_row(
                "SELECT id FROM authors WHERE name_key = ? AND homepage_url = ? LIMIT 1",
                params![key, homepage],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_some() {
            continue;
        }
        let now = now_iso();
        conn.execute(
            "INSERT INTO authors (
               name, name_key, aliases_json, homepage_url, alternate_urls_json,
               identity_evidence_url, field, active, source, notes, last_scanned,
               scan_status, scan_error, created_at, updated_at
             ) VALUES (?, ?, ?, ?, '[]', ?, ?, 1, 'csv', '', NULL, '', '', ?, ?)",
            params![
                name,
                key,
                serde_json::to_string(&aliases)?,
                homepage,
                homepage,
                field,
                now,
                now
            ],
        )?;
        inserted += 1;
    }
    Ok(inserted)
}

pub fn add_upstream_author(conn: &Connection, upstream_id: &str) -> Result<AuthorRow> {
    let row = conn
        .query_row(
            "SELECT name, name_key, name_keys_json, aliases_json, homepage_url,
                    alternate_urls_json, identity_evidence_url
             FROM upstream_authors WHERE upstream_id = ?",
            [upstream_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()?
        .with_context(|| format!("upstream author {upstream_id} not found"))?;
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM authors WHERE name_key = ? LIMIT 1",
            [&row.1],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        conn.execute(
            "UPDATE authors SET upstream_id = COALESCE(upstream_id, ?), updated_at = ? WHERE id = ?",
            params![upstream_id, now_iso(), id],
        )?;
        return get_author(conn, id);
    }
    let now = now_iso();
    let mut aliases = serde_json::from_str::<Vec<String>>(&row.3).unwrap_or_default();
    aliases.extend(serde_json::from_str::<Vec<String>>(&row.2).unwrap_or_default());
    aliases.sort();
    aliases.dedup();
    conn.execute(
        "INSERT INTO authors (
           name, name_key, aliases_json, homepage_url, alternate_urls_json,
           identity_evidence_url, field, active, source, notes, upstream_id, last_scanned,
           scan_status, scan_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'finance', 1, 'upstream_import', '', ?, NULL, '', '', ?, ?)",
        params![
            row.0,
            row.1,
            serde_json::to_string(&aliases)?,
            row.4,
            row.5,
            row.6,
            upstream_id,
            now,
            now
        ],
    )?;
    get_author(conn, conn.last_insert_rowid())
}

pub fn add_all_upstream_authors(conn: &Connection) -> Result<usize> {
    let now = now_iso();
    let changed = conn.execute(
        "INSERT INTO authors (
           name, name_key, aliases_json, homepage_url, alternate_urls_json,
           identity_evidence_url, field, active, source, notes, upstream_id, last_scanned,
           scan_status, scan_error, created_at, updated_at
         )
         SELECT u.name, u.name_key,
                (SELECT json_group_array(value) FROM (
                   SELECT value FROM json_each(u.aliases_json)
                   UNION SELECT value FROM json_each(u.name_keys_json)
                )),
                u.homepage_url, u.alternate_urls_json, u.identity_evidence_url,
                'finance', 1, 'upstream_import', '', u.upstream_id, NULL, '', '', ?, ?
         FROM upstream_authors u
         WHERE u.name_key NOT IN (SELECT name_key FROM authors)
           AND NOT EXISTS (
             SELECT 1 FROM authors a WHERE a.name_key = u.name_key
           )",
        params![now, now],
    )?;
    Ok(changed)
}

pub fn add_author_from_paper(
    conn: &Connection,
    paper_row_id: i64,
    author_name: &str,
) -> Result<AuthorRow> {
    let (evidence_url, dataset, source_author) = conn
        .query_row(
            "SELECT evidence_url, dataset, source_author FROM papers WHERE row_id = ?",
            [paper_row_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .with_context(|| format!("paper {paper_row_id} not found"))?;
    let name = if author_name.trim().is_empty() {
        source_author
    } else {
        author_name.trim().to_string()
    };
    if name.is_empty() {
        anyhow::bail!("无法确定作者姓名");
    }
    let key = name_key(&name);
    if let Some(id) = conn
        .query_row("SELECT id FROM authors WHERE name_key = ? LIMIT 1", [&key], |row| {
            row.get::<_, i64>(0)
        })
        .optional()?
    {
        return get_author(conn, id);
    }
    let now = now_iso();
    conn.execute(
        "INSERT INTO authors (
           name, name_key, aliases_json, homepage_url, alternate_urls_json,
           identity_evidence_url, field, active, source, notes, last_scanned,
           scan_status, scan_error, created_at, updated_at
         ) VALUES (?, ?, '[]', ?, '[]', ?, ?, 1, 'paper_seed', '', NULL, '', '', ?, ?)",
        params![name, key, evidence_url, evidence_url, dataset, now, now],
    )?;
    get_author(conn, conn.last_insert_rowid())
}

pub fn list_upstream_authors(
    conn: &Connection,
    filter: &UpstreamAuthorFilter,
) -> Result<UpstreamAuthorPage> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 500);
    let mut where_sql = String::from(" WHERE 1 = 1");
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(query) = filter.query.as_ref().map(|value| value.trim()).filter(|value| !value.is_empty()) {
        let like = format!("%{query}%");
        where_sql.push_str(" AND (name LIKE ? OR name_keys_json LIKE ? OR aliases_json LIKE ? OR homepage_url LIKE ?)");
        for _ in 0..4 {
            args.push(Box::new(like.clone()));
        }
    }
    if filter.linked_only.unwrap_or(false) {
        where_sql.push_str(" AND homepage_url != ''");
    }
    let count_sql = format!("SELECT COUNT(*) FROM upstream_authors{where_sql}");
    let param_refs = args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let total: i64 = conn.query_row(&count_sql, param_refs.as_slice(), |row| row.get(0))?;
    let sql = format!(
        "SELECT u.*, EXISTS(SELECT 1 FROM authors a WHERE a.name_key = u.name_key) AS in_my
         FROM upstream_authors u{where_sql}
         ORDER BY u.homepage_url != '' DESC, u.name COLLATE NOCASE
         LIMIT ? OFFSET ?"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut all_args = args;
    all_args.push(Box::new(page_size as i64));
    all_args.push(Box::new(((page - 1) as i64) * page_size as i64));
    let param_refs = all_args
        .iter()
        .map(|value| value.as_ref() as &dyn rusqlite::ToSql)
        .collect::<Vec<_>>();
    let items = stmt
        .query_map(param_refs.as_slice(), |row| {
            Ok(UpstreamAuthorRow {
                upstream_id: row.get("upstream_id")?,
                name: row.get("name")?,
                name_keys: serde_json::from_str(&row.get::<_, String>("name_keys_json")?)
                    .unwrap_or_default(),
                aliases: serde_json::from_str(&row.get::<_, String>("aliases_json")?)
                    .unwrap_or_default(),
                homepage_url: row.get("homepage_url")?,
                alternate_urls: serde_json::from_str(
                    &row.get::<_, String>("alternate_urls_json")?,
                )
                .unwrap_or_default(),
                identity_evidence_url: row.get("identity_evidence_url")?,
                homepage_status: row.get("homepage_status")?,
                source_class: row.get("source_class")?,
                in_my_authors: row.get::<_, i64>("in_my")? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(UpstreamAuthorPage {
        items,
        total: total as usize,
        page,
        page_size: page_size as u32,
    })
}
