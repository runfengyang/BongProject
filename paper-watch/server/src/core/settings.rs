use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub repo: String,
    pub branch: String,
    pub source_mode: String,
    pub clone_path: String,
    pub github_token: String,
    pub concurrency: usize,
    pub timeout_secs: u64,
    pub max_pages_per_author: usize,
    pub stale_days: i64,
    pub auto_sync_on_launch: bool,
    pub daily_check: bool,
    pub notification: bool,
    pub export_dir: String,
    #[serde(default = "default_auto_approve")]
    pub auto_approve: bool,
    #[serde(default = "default_auto_score")]
    pub auto_approve_score: i32,
    #[serde(default = "default_ai_base")]
    pub ai_base_url: String,
    #[serde(default)]
    pub ai_api_key: String,
    #[serde(default = "default_ai_model")]
    pub ai_model: String,
    #[serde(default = "default_ai_temperature")]
    pub ai_temperature: f64,
    #[serde(default = "default_ai_confidence")]
    pub ai_confidence: f64,
    #[serde(default)]
    pub ai_auto_approve: bool,
    #[serde(default = "default_ai_type")]
    pub ai_api_type: String,
}

fn default_ai_type() -> String {
    "openai".to_string()
}

fn default_ai_base() -> String {
    "https://api.moonshot.cn/v1".to_string()
}

fn default_ai_model() -> String {
    "kimi-k2-0905-preview".to_string()
}

fn default_ai_temperature() -> f64 {
    0.2
}

fn default_ai_confidence() -> f64 {
    0.7
}

fn default_auto_approve() -> bool {
    true
}

fn default_auto_score() -> i32 {
    6
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn expand_home(value: &str) -> PathBuf {
    if let Some(rest) = value.strip_prefix("~/") {
        home().join(rest)
    } else if value == "~" {
        home()
    } else {
        PathBuf::from(value)
    }
}

impl Default for Settings {
    fn default() -> Self {
        let clone = home().join("Projects/TianTao");
        let export = home().join("Documents/RR Watch");
        Self {
            repo: "lafeloder/TianTao".to_string(),
            branch: "main".to_string(),
            source_mode: "auto".to_string(),
            clone_path: clone.to_string_lossy().to_string(),
            github_token: String::new(),
            concurrency: 8,
            timeout_secs: 20,
            max_pages_per_author: 8,
            stale_days: 7,
            auto_sync_on_launch: true,
            daily_check: true,
            notification: true,
            export_dir: export.to_string_lossy().to_string(),
            auto_approve: true,
            auto_approve_score: 6,
            ai_base_url: default_ai_base(),
            ai_api_key: String::new(),
            ai_model: default_ai_model(),
            ai_temperature: 0.2,
            ai_confidence: 0.7,
            ai_auto_approve: false,
            ai_api_type: default_ai_type(),
        }
    }
}

pub fn load(conn: &Connection) -> Result<Settings> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'settings'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let mut settings = raw
        .as_deref()
        .and_then(|value| serde_json::from_str::<Settings>(value).ok())
        .unwrap_or_default();
    if settings.concurrency == 0 {
        settings.concurrency = 8;
    }
    if settings.timeout_secs == 0 {
        settings.timeout_secs = 20;
    }
    if settings.max_pages_per_author == 0 {
        settings.max_pages_per_author = 8;
    }
    Ok(settings)
}

pub fn save(conn: &Connection, settings: &Settings) -> Result<()> {
    let value = serde_json::to_string(settings)?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('settings', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [value],
    )?;
    Ok(())
}

pub fn detect_clone(settings: &Settings) -> Option<PathBuf> {
    let path = expand_home(&settings.clone_path);
    if path.join("content/watchlists/rr.json").exists() {
        Some(path)
    } else {
        None
    }
}
