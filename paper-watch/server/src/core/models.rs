use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaperRecord {
    pub dataset: String,
    pub upstream_id: String,
    pub canonical_key: String,
    pub title: String,
    pub title_key: String,
    pub title_aliases: Vec<String>,
    pub authors: Vec<String>,
    pub journal: String,
    pub journal_name: String,
    pub status: String,
    pub status_group: String,
    pub evidence_url: String,
    pub paper_url: String,
    pub ssrn_url: String,
    pub source_author: String,
    pub source_author_key: String,
    pub source_scope: String,
    pub first_seen: String,
    pub last_verified: String,
    pub last_attempted: String,
    pub source_updated: String,
    pub evidence_excerpt: String,
    pub verification_status: String,
    pub eligibility: Option<Value>,
    pub topics: Vec<String>,
    pub raw_json: String,
    pub upstream_hash: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaperRow {
    pub row_id: i64,
    pub dataset: String,
    pub datasets: Vec<String>,
    pub upstream_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub journal: String,
    pub journal_name: String,
    pub status: String,
    pub status_group: String,
    pub evidence_url: String,
    pub paper_url: String,
    pub ssrn_url: String,
    pub source_author: String,
    pub source_scope: String,
    pub first_seen: String,
    pub last_verified: String,
    pub last_attempted: String,
    pub source_updated: String,
    pub evidence_excerpt: String,
    pub verification_status: String,
    pub upstream_present: bool,
    pub source: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaperDetail {
    pub paper: PaperRow,
    pub title_aliases: Vec<String>,
    pub topics: Vec<String>,
    pub eligibility: Option<Value>,
    pub raw: Option<Value>,
    pub events: Vec<EventRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EventRow {
    pub id: i64,
    pub paper_id: i64,
    pub title: String,
    pub journal: String,
    pub event_type: String,
    pub old_status: String,
    pub new_status: String,
    pub detail: String,
    pub seen_on: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct PaperFilter {
    pub dataset: Option<String>,
    pub journal: Option<String>,
    pub status: Option<String>,
    pub year: Option<String>,
    pub query: Option<String>,
    pub page: Option<u32>,
    pub page_size: Option<u32>,
    pub include_absent: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaperPage {
    pub items: Vec<PaperRow>,
    pub total: usize,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthorRow {
    pub id: i64,
    pub name: String,
    pub name_key: String,
    pub aliases: Vec<String>,
    pub homepage_url: String,
    pub alternate_urls: Vec<String>,
    pub identity_evidence_url: String,
    pub field: String,
    pub active: bool,
    pub source: String,
    pub notes: String,
    pub upstream_id: Option<String>,
    pub last_scanned: String,
    pub scan_status: String,
    pub scan_error: String,
    pub paper_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthorPage {
    pub items: Vec<AuthorRow>,
    pub total: usize,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AuthorFilter {
    pub query: Option<String>,
    pub field: Option<String>,
    pub active: Option<bool>,
    pub source: Option<String>,
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorInput {
    pub id: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub homepage_url: String,
    #[serde(default)]
    pub alternate_urls: Vec<String>,
    #[serde(default)]
    pub identity_evidence_url: String,
    #[serde(default)]
    pub field: String,
    #[serde(default = "default_true")]
    pub active: bool,
    #[serde(default)]
    pub notes: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct UpstreamAuthorRow {
    pub upstream_id: String,
    pub name: String,
    pub name_keys: Vec<String>,
    pub aliases: Vec<String>,
    pub homepage_url: String,
    pub alternate_urls: Vec<String>,
    pub identity_evidence_url: String,
    pub homepage_status: String,
    pub source_class: String,
    pub in_my_authors: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpstreamAuthorPage {
    pub items: Vec<UpstreamAuthorRow>,
    pub total: usize,
    pub page: u32,
    pub page_size: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpstreamAuthorFilter {
    pub query: Option<String>,
    pub linked_only: Option<bool>,
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReviewRow {
    pub id: i64,
    pub title: String,
    pub journal: String,
    pub journal_name: String,
    pub evidence_url: String,
    pub evidence_excerpt: String,
    pub author_id: Option<i64>,
    pub author_name: String,
    pub discovered_on: String,
    pub status: String,
    pub candidate_status: String,
    pub paper_url: String,
    pub matched_paper_id: Option<i64>,
    pub matched_title: String,
    pub matched_dataset: String,
    pub note: String,
    pub machine_score: i64,
    pub machine_verdict: String,
    pub machine_reason: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReviewInput {
    pub id: i64,
    pub title: String,
    pub journal: String,
    pub status: String,
    #[serde(default)]
    pub paper_url: String,
    pub evidence_url: String,
    #[serde(default)]
    pub evidence_excerpt: String,
    #[serde(default)]
    pub author_name: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReviewFilter {
    pub status: Option<String>,
    pub query: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunRow {
    pub id: i64,
    pub mode: String,
    pub started_at: String,
    pub finished_at: String,
    pub status: String,
    pub sources: i64,
    pub fetched: i64,
    pub failed: i64,
    pub new_papers: i64,
    pub changed_papers: i64,
    pub candidates: i64,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunDetail {
    pub run: RunRow,
    pub report: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CountItem {
    pub key: String,
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct JournalCount {
    pub code: String,
    pub name: String,
    pub field: String,
    pub core: bool,
    pub count: i64,
    pub rr_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeRow {
    pub id: i64,
    pub paper_id: i64,
    pub title: String,
    pub journal: String,
    pub event_type: String,
    pub old_status: String,
    pub new_status: String,
    pub detail: String,
    pub seen_on: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyChange {
    pub date: String,
    pub added: i64,
    pub removed: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Dashboard {
    pub total_papers: i64,
    pub unique_papers: i64,
    pub by_dataset: Vec<CountItem>,
    pub active_rr: i64,
    pub reject_rr: i64,
    pub authors: i64,
    pub active_authors: i64,
    pub upstream_authors: i64,
    pub pending_review: i64,
    pub journals: Vec<JournalCount>,
    pub recent_events: Vec<ChangeRow>,
    pub last_sync: Option<RunRow>,
    pub last_scan: Option<RunRow>,
    pub upstream_sha: String,
    pub last_sync_at: String,
    pub meta: Option<Value>,
    pub week_new_papers: i64,
    pub week_new_rr: i64,
    pub daily_changes: Vec<DailyChange>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncSummary {
    pub run_id: i64,
    pub source: String,
    pub source_sha: String,
    pub papers: usize,
    pub new_papers: usize,
    pub changed: usize,
    pub removed: usize,
    pub authors: usize,
    pub seed_authors: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanSummary {
    pub run_id: i64,
    pub authors: usize,
    pub fetched: usize,
    pub failed: usize,
    pub verified: usize,
    pub changed: usize,
    pub candidates: usize,
    pub auto_approved: usize,
    pub discarded: usize,
    pub message: String,
    #[serde(skip)]
    pub report: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportSummary {
    pub papers: usize,
    pub new_papers: usize,
    pub changed: usize,
    pub removed: usize,
    pub authors: usize,
    pub seed_authors: usize,
    pub sha: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub current: String,
    pub fetched: usize,
    pub failed: usize,
    pub candidates: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Candidate {
    pub title: String,
    pub journal: String,
    pub journal_name: String,
    pub status: String,
    pub paper_url: String,
    pub evidence_url: String,
    pub evidence_excerpt: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LocalPaperInput {
    pub row_id: Option<i64>,
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    pub journal: String,
    pub status: String,
    #[serde(default)]
    pub evidence_url: String,
    #[serde(default)]
    pub paper_url: String,
    #[serde(default)]
    pub ssrn_url: String,
    #[serde(default)]
    pub source_author: String,
    #[serde(default)]
    pub dataset: String,
}
