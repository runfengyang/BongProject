use crate::core::models::PaperRow;
use anyhow::{Context, Result};
use rusqlite::Connection;
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ExportRow {
    pub scope: String,
    pub id: String,
    pub status: String,
    pub journal: String,
    pub journal_name: String,
    pub title: String,
    pub authors: String,
    pub n_authors: usize,
    pub authors_complete: String,
    pub field: String,
    pub topics: String,
    pub ssrn_url: String,
    pub paper_url: String,
    pub evidence_url: String,
    pub source_author: String,
    pub first_seen: String,
    pub last_verified: String,
    pub source_updated: String,
    pub evidence_excerpt: String,
    pub verification_status: String,
    pub eligibility_journal: String,
    pub eligibility_doi: String,
    pub eligibility_year: String,
    pub dataset_views: String,
}

const COLUMNS: &[&str] = &[
    "scope",
    "id",
    "status",
    "journal",
    "journal_name",
    "title",
    "authors",
    "n_authors",
    "authors_complete",
    "field",
    "topics",
    "ssrn_url",
    "paper_url",
    "evidence_url",
    "source_author",
    "first_seen",
    "last_verified",
    "source_updated",
    "evidence_excerpt",
    "verification_status",
    "eligibility_journal",
    "eligibility_doi",
    "eligibility_year",
    "dataset_views",
];

pub fn all_rows(conn: &Connection) -> Result<Vec<ExportRow>> {
    let mut stmt = conn.prepare(
        "SELECT dataset, upstream_id, status, journal, journal_name, title, authors_json,
                raw_json, topics_json, ssrn_url, paper_url, evidence_url, source_author,
                first_seen, last_verified, source_updated, evidence_excerpt, verification_status,
                eligibility_json
         FROM papers WHERE upstream_present = 1 ORDER BY dataset, row_id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            let dataset: String = row.get(0)?;
            let authors_json: String = row.get(6)?;
            let raw_json: String = row.get(7)?;
            let topics_json: String = row.get(8)?;
            let eligibility_json: Option<String> = row.get(18)?;
            let authors = serde_json::from_str::<Vec<String>>(&authors_json).unwrap_or_default();
            let raw = serde_json::from_str::<Value>(&raw_json).unwrap_or(Value::Null);
            let topics = serde_json::from_str::<Vec<String>>(&topics_json).unwrap_or_default();
            let eligibility = eligibility_json
                .and_then(|value| serde_json::from_str::<Value>(&value).ok())
                .unwrap_or(Value::Null);
            let authors_complete = raw
                .get("authors_complete")
                .map(|value| match value {
                    Value::Bool(value) => value.to_string(),
                    Value::String(value) => value.clone(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                })
                .unwrap_or_default();
            let field = raw
                .get("field")
                .or_else(|| raw.get("fields"))
                .map(|value| match value {
                    Value::Array(values) => values
                        .iter()
                        .filter_map(|item| item.as_str())
                        .collect::<Vec<_>>()
                        .join("; "),
                    Value::String(value) => value.clone(),
                    other => other.to_string(),
                })
                .unwrap_or_default();
            Ok(ExportRow {
                scope: dataset,
                id: row.get(1)?,
                status: row.get(2)?,
                journal: row.get(3)?,
                journal_name: row.get(4)?,
                title: row.get(5)?,
                n_authors: authors.len(),
                authors: authors.join("; "),
                authors_complete,
                field,
                topics: topics.join("; "),
                ssrn_url: row.get(9)?,
                paper_url: row.get(10)?,
                evidence_url: row.get(11)?,
                source_author: row.get(12)?,
                first_seen: row.get(13)?,
                last_verified: row.get(14)?,
                source_updated: row.get(15)?,
                evidence_excerpt: row.get(16)?,
                verification_status: row.get(17)?,
                eligibility_journal: eligibility
                    .get("journal")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                eligibility_doi: eligibility
                    .get("doi")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                eligibility_year: eligibility
                    .get("published")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .chars()
                    .take(4)
                    .collect(),
                dataset_views: String::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn csv_row(row: &ExportRow) -> Vec<String> {
    vec![
        row.scope.clone(),
        row.id.clone(),
        row.status.clone(),
        row.journal.clone(),
        row.journal_name.clone(),
        row.title.clone(),
        row.authors.clone(),
        row.n_authors.to_string(),
        row.authors_complete.clone(),
        row.field.clone(),
        row.topics.clone(),
        row.ssrn_url.clone(),
        row.paper_url.clone(),
        row.evidence_url.clone(),
        row.source_author.clone(),
        row.first_seen.clone(),
        row.last_verified.clone(),
        row.source_updated.clone(),
        row.evidence_excerpt.clone(),
        row.verification_status.clone(),
        row.eligibility_journal.clone(),
        row.eligibility_doi.clone(),
        row.eligibility_year.clone(),
        row.dataset_views.clone(),
    ]
}

fn write_csv(path: &Path, rows: &[ExportRow]) -> Result<()> {
    let mut writer = csv::WriterBuilder::new()
        .from_path(path)
        .with_context(|| format!("create {}", path.display()))?;
    writer.write_record(COLUMNS)?;
    for row in rows {
        writer.write_record(csv_row(row))?;
    }
    writer.flush()?;
    Ok(())
}

pub fn export_csv(conn: &Connection, out_dir: &Path) -> Result<usize> {
    std::fs::create_dir_all(out_dir)?;
    let rows = all_rows(conn)?;
    write_csv(&out_dir.join("top5rr_all.csv"), &rows)?;
    for dataset in ["finance", "economics", "accounting", "management", "local"] {
        let subset = rows
            .iter()
            .filter(|row| row.scope == dataset)
            .cloned()
            .collect::<Vec<_>>();
        if subset.is_empty() {
            continue;
        }
        write_csv(&out_dir.join(format!("top5rr_{dataset}.csv")), &subset)?;
    }
    Ok(rows.len())
}

pub fn export_xlsx(conn: &Connection, path: &Path) -> Result<usize> {
    let rows = all_rows(conn)?;
    let mut workbook = rust_xlsxwriter::Workbook::new();
    for dataset in ["finance", "economics", "accounting", "management", "local"] {
        let subset = rows
            .iter()
            .filter(|row| row.scope == dataset)
            .cloned()
            .collect::<Vec<_>>();
        if subset.is_empty() {
            continue;
        }
        let worksheet = workbook.add_worksheet();
        worksheet.set_name(&dataset[..dataset.len().min(31)])?;
        for (col, header) in COLUMNS.iter().enumerate() {
            worksheet.write_string(0, col as u16, *header)?;
        }
        for (row_index, row) in subset.iter().enumerate() {
            for (col, value) in csv_row(row).iter().enumerate() {
                worksheet.write_string((row_index + 1) as u32, col as u16, value)?;
            }
        }
        worksheet.set_freeze_panes(1, 0)?;
        worksheet.autofilter(0, 0, subset.len() as u32, (COLUMNS.len() - 1) as u16)?;
        let widths = [12, 26, 20, 10, 34, 70, 45, 8, 10, 22, 24, 45, 50, 45, 22, 12, 12, 14, 50, 20, 10, 24, 8, 18];
        for (col, width) in widths.iter().enumerate() {
            worksheet.set_column_width(col as u16, *width)?;
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    workbook.save(path)?;
    Ok(rows.len())
}

pub fn default_export_dir(settings: &crate::core::settings::Settings) -> PathBuf {
    crate::core::settings::expand_home(&settings.export_dir)
}

pub fn rows_count(conn: &Connection) -> Result<usize> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE upstream_present = 1",
        [],
        |row| row.get::<_, i64>(0),
    )? as usize)
}

pub fn paper_row_placeholder(_row: &PaperRow) {}
