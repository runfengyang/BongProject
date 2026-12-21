export interface Settings {
  repo: string
  branch: string
  source_mode: string
  clone_path: string
  github_token: string
  concurrency: number
  timeout_secs: number
  max_pages_per_author: number
  stale_days: number
  auto_sync_on_launch: boolean
  daily_check: boolean
  notification: boolean
  export_dir: string
  auto_approve: boolean
  auto_approve_score: number
  ai_base_url: string
  ai_api_key: string
  ai_model: string
  ai_temperature: number
  ai_confidence: number
  ai_auto_approve: boolean
  ai_api_type: string
}

export interface CountItem {
  key: string
  label: string
  count: number
}

export interface JournalCount {
  code: string
  name: string
  field: string
  core: boolean
  count: number
  rr_count: number
}

export interface RunRow {
  id: number
  mode: string
  started_at: string
  finished_at: string
  status: string
  sources: number
  fetched: number
  failed: number
  new_papers: number
  changed_papers: number
  candidates: number
  error: string
}

export interface RunDetail {
  run: RunRow
  report: unknown
}

export interface ChangeRow {
  id: number
  paper_id: number
  title: string
  journal: string
  event_type: string
  old_status: string
  new_status: string
  detail: string
  seen_on: string
}

export interface Dashboard {
  total_papers: number
  unique_papers: number
  by_dataset: CountItem[]
  active_rr: number
  reject_rr: number
  authors: number
  active_authors: number
  upstream_authors: number
  pending_review: number
  journals: JournalCount[]
  recent_events: ChangeRow[]
  last_sync: RunRow | null
  last_scan: RunRow | null
  upstream_sha: string
  last_sync_at: string
  meta: Record<string, unknown> | null
  week_new_papers: number
  week_new_rr: number
  daily_changes: DailyChange[]
}

export interface DailyChange {
  date: string
  added: number
  removed: number
}

export interface PaperRow {
  row_id: number
  dataset: string
  datasets: string[]
  upstream_id: string
  title: string
  authors: string[]
  journal: string
  journal_name: string
  status: string
  status_group: string
  evidence_url: string
  paper_url: string
  ssrn_url: string
  source_author: string
  source_scope: string
  first_seen: string
  last_verified: string
  last_attempted: string
  source_updated: string
  evidence_excerpt: string
  verification_status: string
  upstream_present: boolean
  source: string
  updated_at: string
}

export interface PaperDetail {
  paper: PaperRow
  title_aliases: string[]
  topics: string[]
  eligibility: Record<string, unknown> | null
  raw: Record<string, unknown> | null
  events: EventRow[]
}

export interface EventRow {
  id: number
  paper_id: number
  title: string
  journal: string
  event_type: string
  old_status: string
  new_status: string
  detail: string
  seen_on: string
}

export interface PaperPage {
  items: PaperRow[]
  total: number
  page: number
  page_size: number
}

export interface PaperFilter {
  dataset?: string
  journal?: string
  status?: string
  year?: string
  query?: string
  page?: number
  page_size?: number
  include_absent?: boolean
}

export interface AuthorRow {
  id: number
  name: string
  name_key: string
  aliases: string[]
  homepage_url: string
  alternate_urls: string[]
  identity_evidence_url: string
  field: string
  active: boolean
  source: string
  notes: string
  upstream_id: string | null
  last_scanned: string
  scan_status: string
  scan_error: string
  paper_count: number
  created_at: string
  updated_at: string
}

export interface AuthorPage {
  items: AuthorRow[]
  total: number
  page: number
  page_size: number
}

export interface AuthorFilter {
  query?: string
  field?: string
  active?: boolean
  source?: string
  page?: number
  page_size?: number
}

export interface AuthorInput {
  id?: number | null
  name: string
  aliases: string[]
  homepage_url: string
  alternate_urls: string[]
  identity_evidence_url: string
  field: string
  active: boolean
  notes: string
}

export interface UpstreamAuthorRow {
  upstream_id: string
  name: string
  name_keys: string[]
  aliases: string[]
  homepage_url: string
  alternate_urls: string[]
  identity_evidence_url: string
  homepage_status: string
  source_class: string
  in_my_authors: boolean
}

export interface UpstreamAuthorPage {
  items: UpstreamAuthorRow[]
  total: number
  page: number
  page_size: number
}

export interface UpstreamAuthorFilter {
  query?: string
  linked_only?: boolean
  page?: number
  page_size?: number
}

export interface ReviewRow {
  id: number
  title: string
  journal: string
  journal_name: string
  evidence_url: string
  evidence_excerpt: string
  author_id: number | null
  author_name: string
  discovered_on: string
  status: string
  candidate_status: string
  paper_url: string
  matched_paper_id: number | null
  matched_title: string
  matched_dataset: string
  note: string
  machine_score: number
  machine_verdict: string
  machine_reason: string
}

export interface AiReviewSummary {
  title: string
  journal: string
  status: string
  confidence: number
  reason: string
  approved: boolean
}

export interface ReviewInput {
  id: number
  title: string
  journal: string
  status: string
  paper_url: string
  evidence_url: string
  evidence_excerpt: string
  author_name: string
  note: string
}

export interface ReviewFilter {
  status?: string
  query?: string
}

export interface ScanScope {
  author_ids?: number[]
  stale_days?: number
  limit?: number
  all?: boolean
}

export interface Progress {
  phase: string
  done: number
  total: number
  current: string
  fetched: number
  failed: number
  candidates: number
}

export interface SyncSummary {
  run_id: number
  source: string
  source_sha: string
  papers: number
  new_papers: number
  changed: number
  removed: number
  authors: number
  seed_authors: number
  message: string
}

export interface ScanSummary {
  run_id: number
  authors: number
  fetched: number
  failed: number
  verified: number
  changed: number
  candidates: number
  auto_approved: number
  discarded: number
  message: string
}

export interface ActionResult {
  ok: boolean
  message: string
}

export interface LocalPaperInput {
  row_id?: number | null
  title: string
  authors: string[]
  journal: string
  status: string
  evidence_url: string
  paper_url: string
  ssrn_url: string
  source_author: string
  dataset: string
}

export interface LibraryRow {
  id: string
  title: string
  authors: string[]
  abstract_text: string
  journal: string
  journal_code: string
  year: number | null
  doi: string
  open_access: boolean
  rr_status: string
  rr_row_id: number | null
}

export interface LibraryFilter {
  query?: string
  journal?: string
  year_from?: number
  year_to?: number
  field?: string
  open_access?: boolean
  rr_only?: boolean
  scope?: string
  sort?: string
  page?: number
  page_size?: number
}

export interface LibraryPage {
  items: LibraryRow[]
  total: number
  page: number
  page_size: number
}

export interface LibraryJournalCount {
  code: string
  name: string
  field: string
  enabled: boolean
  count: number
}

export interface LibraryYearCount {
  year: number
  count: number
}

export interface LibraryStats {
  papers: number
  authors: number
  journals: number
  first_year: number
  last_year: number
  open_access: number
  rr_linked: number
  rr_records: number
  synced_at: string
  by_journal: LibraryJournalCount[]
  by_year: LibraryYearCount[]
}

export interface RrLink {
  row_id: number
  status: string
  status_group: string
  evidence_url: string
  paper_url: string
  first_seen: string
  source_author: string
}

export interface LibraryDetail {
  paper: LibraryRow
  abstract_text: string
  url: string
  bibtex_url: string
  volume: string
  issue: string
  pages: string
  kind: string
  rr: RrLink | null
}

export interface LibraryAuthorRow {
  author_key: string
  name: string
  given: string
  family: string
  orcid: string
  papers: number
  first_year: number | null
  last_year: number | null
}

export interface LibraryAuthorPage {
  items: LibraryAuthorRow[]
  total: number
  page: number
  page_size: number
}

export interface LibraryAuthorDetail {
  author: LibraryAuthorRow
  papers: LibraryRow[]
}

export interface LibraryProgress {
  phase: string
  done: number
  total: number
  current: string
}

export interface LibrarySyncSummary {
  total: number
  upserted: number
  journals: number
  skipped: string[]
  message: string
  elapsed_secs: number
}

export interface JournalOverview {
  code: string
  name: string
  field: string
  core: boolean
  enabled: boolean
  library_count: number
  rr_count: number
  first_year: number | null
  last_year: number | null
}
