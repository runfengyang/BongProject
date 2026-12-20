use crate::core::authors;
use crate::core::db;
use crate::core::models::ImportSummary;
use crate::core::papers;
use anyhow::{Context, Result};
use flate2::read::GzDecoder;
use rusqlite::Connection;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Bundle {
    pub source: String,
    pub sha: String,
    pub datasets: Vec<(String, Value)>,
    pub authors: Vec<Value>,
    pub homepages: Vec<Value>,
    pub meta: Option<Value>,
}

pub fn read_json_any(path: &Path) -> Result<Value> {
    let (bytes, label) = if path.exists() {
        (std::fs::read(path)?, path.display().to_string())
    } else {
        let gz = PathBuf::from(format!("{}.gz", path.display()));
        if gz.exists() {
            (std::fs::read(&gz)?, gz.display().to_string())
        } else {
            anyhow::bail!("missing data file {}", path.display());
        }
    };
    if bytes.starts_with(&[0x1f, 0x8b]) {
        let mut decoder = GzDecoder::new(bytes.as_slice());
        let mut output = Vec::new();
        decoder.read_to_end(&mut output)?;
        serde_json::from_slice(&output).with_context(|| format!("parse {label}"))
    } else {
        serde_json::from_slice(&bytes).with_context(|| format!("parse {label}"))
    }
}

fn as_array(value: &Value) -> Option<&Vec<Value>> {
    value.as_array()
}

pub fn load_records(dir: &Path, file: &str) -> Result<(Vec<Value>, Option<Value>)> {
    let index = read_json_any(&dir.join(file))?;
    if let Some(shards) = index.get("record_shards").and_then(as_array) {
        let mut records = Vec::new();
        for shard in shards {
            let shard = shard
                .as_str()
                .with_context(|| format!("{file}: invalid shard path"))?;
            let path = dir.join(shard);
            let value = read_json_any(&path)?;
            let items = value
                .as_array()
                .with_context(|| format!("{file}: shard {shard} is not an array"))?;
            records.extend(items.iter().cloned());
        }
        if let Some(expected) = index.get("record_count").and_then(Value::as_u64) {
            if records.len() as u64 != expected {
                anyhow::bail!(
                    "{file}: shard count {} does not match record_count {}",
                    records.len(),
                    expected
                );
            }
        }
        Ok((records, index.get("metadata").cloned()))
    } else {
        let key = index
            .get("record_key")
            .and_then(Value::as_str)
            .unwrap_or("authors");
        let records = index
            .get(key)
            .and_then(as_array)
            .cloned()
            .unwrap_or_default();
        Ok((records, index.get("metadata").cloned()))
    }
}

pub fn git_head(dir: &Path) -> String {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "HEAD"])
        .output();
    match output {
        Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout).trim().to_string(),
        _ => String::new(),
    }
}

pub fn load_bundle_from_dir(dir: &Path) -> Result<Bundle> {
    let datasets = [
        ("finance", "rr.json"),
        ("economics", "economics-rr.json"),
        ("accounting", "accounting-rr.json"),
        ("management", "management-rr.json"),
    ];
    let mut loaded = Vec::new();
    for (dataset, file) in datasets {
        let value = read_json_any(&dir.join(file))
            .with_context(|| format!("load {dataset} from {}", dir.display()))?;
        if value.get("items").and_then(as_array).is_none() {
            anyhow::bail!("{file}: missing items array");
        }
        loaded.push((dataset.to_string(), value));
    }
    let (authors, _author_meta) = load_records(dir, "author-watchlist.json")?;
    let (homepages, _homepage_meta) = load_records(dir, "homepages.json")?;
    let meta = read_json_any(&dir.join("meta.json")).ok();
    Ok(Bundle {
        source: "clone".to_string(),
        sha: git_head(dir),
        datasets: loaded,
        authors,
        homepages,
        meta,
    })
}

pub fn apply_bundle(conn: &Connection, bundle: &Bundle, emit_events: bool) -> Result<ImportSummary> {
    let tx = conn.unchecked_transaction()?;
    let mut total = 0;
    let mut new_papers = 0;
    let mut changed = 0;
    let mut removed = 0;
    for (dataset, payload) in &bundle.datasets {
        let (dataset_total, dataset_new, dataset_changed, dataset_removed) =
            papers::apply_dataset(&tx, dataset, payload, emit_events)?;
        total += dataset_total;
        new_papers += dataset_new;
        changed += dataset_changed;
        removed += dataset_removed;
    }

    let homepage_map = homepage_map(&bundle.homepages);
    let now = crate::core::text::now_iso();
    for author in &bundle.authors {
        let name = papers::value_str(author, "name");
        if name.is_empty() {
            continue;
        }
        let key = crate::core::text::name_key(&name);
        let upstream_id = {
            let id = papers::value_str(author, "id");
            if id.is_empty() {
                format!("upstream-{}", &crate::core::text::sha256_hex(&key)[..12])
            } else {
                id
            }
        };
        let mut homepage = papers::value_str(author, "homepage_url");
        if homepage.is_empty() {
            if let Some(found) = homepage_map.get(&key) {
                homepage = found.0.clone();
            }
        }
        let alternate = papers::value_strings(author, "alternate_urls");
        let name_keys = papers::value_strings(author, "name_keys");
        let aliases = papers::value_strings(author, "name_aliases");
        let identity = {
            let value = papers::value_str(author, "identity_evidence_url");
            if value.is_empty() {
                homepage.clone()
            } else {
                value
            }
        };
        tx.execute(
            "INSERT INTO upstream_authors (
               upstream_id, name, name_key, name_keys_json, aliases_json, homepage_url,
               alternate_urls_json, identity_evidence_url, homepage_status, source_class, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(upstream_id) DO UPDATE SET
               name = excluded.name, name_key = excluded.name_key,
               name_keys_json = excluded.name_keys_json, aliases_json = excluded.aliases_json,
               homepage_url = CASE WHEN excluded.homepage_url != '' THEN excluded.homepage_url ELSE upstream_authors.homepage_url END,
               alternate_urls_json = CASE WHEN excluded.alternate_urls_json != '[]' THEN excluded.alternate_urls_json ELSE upstream_authors.alternate_urls_json END,
               identity_evidence_url = CASE WHEN excluded.identity_evidence_url != '' THEN excluded.identity_evidence_url ELSE upstream_authors.identity_evidence_url END,
               homepage_status = excluded.homepage_status, source_class = excluded.source_class,
               updated_at = excluded.updated_at",
            rusqlite::params![
                upstream_id,
                name,
                key,
                serde_json::to_string(&name_keys)?,
                serde_json::to_string(&aliases)?,
                homepage,
                serde_json::to_string(&alternate)?,
                identity,
                papers::value_str(author, "homepage_status"),
                papers::value_str(author, "source_class"),
                now
            ],
        )?;
        tx.execute(
            "UPDATE authors SET upstream_id = COALESCE(upstream_id, ?),
               homepage_url = CASE WHEN homepage_url = '' THEN ? ELSE homepage_url END,
               alternate_urls_json = CASE WHEN alternate_urls_json = '[]' THEN ? ELSE alternate_urls_json END,
               updated_at = ? WHERE name_key = ?",
            rusqlite::params![
                upstream_id,
                homepage,
                serde_json::to_string(&alternate)?,
                now,
                key
            ],
        )?;
    }

    papers::register_extended_journals(&tx)?;
    let seed_authors = papers::seed_authors_from_papers(&tx)?;
    let _added_upstream = authors::add_all_upstream_authors(&tx)?;
    let mut authors = bundle.authors.len();
    if authors == 0 {
        authors = tx.query_row("SELECT COUNT(*) FROM upstream_authors", [], |row| {
            row.get::<_, i64>(0)
        })? as usize;
    }
    db::set_meta(&tx, "upstream_sha", &bundle.sha)?;
    db::set_meta(&tx, "last_sync_at", &now)?;
    db::set_meta(&tx, "upstream_source", &bundle.source)?;
    db::set_meta(&tx, "upstream_author_count", &authors.to_string())?;
    if let Some(meta) = &bundle.meta {
        db::set_meta(&tx, "upstream_meta", &serde_json::to_string(meta)?)?;
    }
    tx.commit()?;

    let message = format!(
        "{} source ({}), {} papers, {} new, {} changed, {} removed, {} authors",
        bundle.source,
        if bundle.sha.is_empty() { "no sha" } else { &bundle.sha[..bundle.sha.len().min(8)] },
        total,
        new_papers,
        changed,
        removed,
        authors
    );
    Ok(ImportSummary {
        papers: total,
        new_papers,
        changed,
        removed,
        authors,
        seed_authors,
        sha: bundle.sha.clone(),
        message,
    })
}

fn homepage_map(homepages: &[Value]) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    for record in homepages {
        let name = papers::value_str(record, "name");
        let url = papers::value_str(record, "url");
        if name.is_empty() || url.is_empty() {
            continue;
        }
        let key = crate::core::text::name_key(&name);
        let approved = record
            .get("approved")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let entry = map.entry(key).or_insert_with(|| (url.clone(), String::new()));
        if approved && entry.1.is_empty() {
            entry.0 = url;
            entry.1 = "approved".to_string();
        }
    }
    map
}

pub fn import_from_dir(db: &db::Db, dir: &Path) -> Result<(ImportSummary, i64)> {
    let bundle = load_bundle_from_dir(dir)?;
    let conn = db.open()?;
    let existing: i64 = conn.query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))?;
    let summary = apply_bundle(&conn, &bundle, existing > 0)?;
    let started = crate::core::text::now_iso();
    conn.execute(
        "INSERT INTO sync_runs (mode, started_at, finished_at, status, sources, fetched, failed,
            new_papers, changed_papers, candidates, error, report_json)
         VALUES ('import', ?, ?, 'ok', ?, ?, 0, ?, ?, 0, '', ?)",
        rusqlite::params![
            started,
            crate::core::text::now_iso(),
            summary.papers as i64,
            summary.papers as i64,
            summary.new_papers as i64,
            summary.changed as i64,
            serde_json::to_string(&serde_json::json!({
                "source": bundle.source,
                "sha": bundle.sha,
                "papers": summary.papers,
                "authors": summary.authors,
                "seed_authors": summary.seed_authors
            }))?
        ],
    )?;
    Ok((summary, conn.last_insert_rowid()))
}
