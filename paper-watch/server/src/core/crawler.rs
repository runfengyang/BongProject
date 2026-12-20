use anyhow::{Context, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use url::Url;

pub const USER_AGENT: &str = "RRWatch/0.1 (+local research watchlist)";
const MAX_BYTES: usize = 8_000_000;

static RESEARCH_LINK_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(research|working papers?|publications?|papers?|manuscripts?)\b")
        .expect("research link regex")
});

#[derive(Debug, Clone)]
pub struct FetchedPage {
    pub url: String,
    pub body: String,
    pub is_pdf: bool,
}

#[derive(Debug, Clone)]
pub struct CrawlerConfig {
    pub timeout: Duration,
    pub max_pages_per_author: usize,
}

pub struct Crawler {
    client: reqwest::Client,
    config: CrawlerConfig,
    robots: Mutex<HashMap<String, Arc<String>>>,
    host_gates: Mutex<HashMap<String, Arc<Mutex<Instant>>>>,
    cancel: Arc<AtomicBool>,
    pdftotext: Option<PathBuf>,
}

impl Crawler {
    pub fn new(config: CrawlerConfig, cancel: Arc<AtomicBool>) -> Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(config.timeout)
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()?;
        let pdftotext = which("pdftotext");
        Ok(Self {
            client,
            config,
            robots: Mutex::new(HashMap::new()),
            host_gates: Mutex::new(HashMap::new()),
            cancel,
            pdftotext,
        })
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn max_pages(&self) -> usize {
        self.config.max_pages_per_author
    }

    pub async fn fetch(&self, raw_url: &str) -> Result<FetchedPage> {
        if self.is_cancelled() {
            anyhow::bail!("scan cancelled");
        }
        let url = Url::parse(raw_url).with_context(|| format!("invalid URL {raw_url}"))?;
        if url.scheme() != "https" || url.host_str().is_none() {
            anyhow::bail!("only public HTTPS sources are supported");
        }
        self.check_robots(&url).await?;
        self.wait_for_host(&url).await;

        let response = self
            .client
            .get(url.as_str())
            .header("Accept", "text/html,application/pdf")
            .send()
            .await
            .with_context(|| format!("fetch {raw_url}"))?;
        let status = response.status();
        if !status.is_success() {
            anyhow::bail!("HTTP {status} for {raw_url}");
        }
        let final_url = response.url().clone();
        if final_url.scheme() != "https" {
            anyhow::bail!("redirected to non-HTTPS URL {final_url}");
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if let Some(length) = response.content_length() {
            if length as usize > MAX_BYTES {
                anyhow::bail!("source too large ({length} bytes)");
            }
        }
        let bytes = response.bytes().await?;
        if bytes.len() > MAX_BYTES {
            anyhow::bail!("source too large ({} bytes)", bytes.len());
        }
        let is_pdf = content_type.contains("pdf") || bytes.starts_with(b"%PDF");
        let body = if is_pdf {
            self.extract_pdf(&bytes).await?
        } else {
            String::from_utf8_lossy(&bytes).to_string()
        };
        Ok(FetchedPage {
            url: final_url.to_string(),
            body,
            is_pdf,
        })
    }

    async fn extract_pdf(&self, bytes: &[u8]) -> Result<String> {
        if let Ok(text) = pdf_extract::extract_text_from_mem(bytes) {
            let text = text.trim().to_string();
            if !text.is_empty() {
                return Ok(text);
            }
        }
        if let Some(pdftotext) = &self.pdftotext {
            if let Ok(text) = self.pdftotext(pdftotext, bytes).await {
                if !text.trim().is_empty() {
                    return Ok(text);
                }
            }
        }
        anyhow::bail!("PDF text extraction failed")
    }

    async fn pdftotext(&self, binary: &PathBuf, bytes: &[u8]) -> Result<String> {
        let mut child = tokio::process::Command::new(binary)
            .args(["-", "-"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(bytes).await?;
            stdin.shutdown().await?;
        }
        let output = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
            .await
            .context("pdftotext timeout")??;
        if !output.status.success() {
            anyhow::bail!("pdftotext exited with {}", output.status);
        }
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }

    async fn check_robots(&self, url: &Url) -> Result<()> {
        let host = url.host_str().unwrap_or("");
        let key = format!("{}://{}", url.scheme(), host);
        let cached = {
            let cache = self.robots.lock().await;
            cache.get(&key).cloned()
        };
        let body = if let Some(body) = cached {
            body
        } else {
            let robots_url = format!("{key}/robots.txt");
            let response = self
                .client
                .get(&robots_url)
                .timeout(Duration::from_secs(10))
                .send()
                .await;
            let body = match response {
                Ok(response) if response.status().is_success() => {
                    let bytes = response.bytes().await?;
                    String::from_utf8_lossy(&bytes[..bytes.len().min(500_000)]).to_string()
                }
                Ok(response)
                    if response.status() == reqwest::StatusCode::NOT_FOUND
                        || response.status() == reqwest::StatusCode::GONE =>
                {
                    String::new()
                }
                Ok(response) => {
                    anyhow::bail!("robots.txt returned {}", response.status());
                }
                Err(error) => {
                    anyhow::bail!("robots.txt unavailable: {error}");
                }
            };
            let body = Arc::new(body);
            self.robots.lock().await.insert(key.clone(), body.clone());
            body
        };
        let mut matcher = robotstxt::DefaultMatcher::default();
        if !matcher.one_agent_allowed_by_robots(&body, USER_AGENT, url.as_str()) {
            anyhow::bail!("robots.txt disallows {url}");
        }
        Ok(())
    }

    async fn wait_for_host(&self, url: &Url) {
        let host = url.host_str().unwrap_or("").to_string();
        let gate = {
            let mut gates = self.host_gates.lock().await;
            gates
                .entry(host)
                .or_insert_with(|| {
                    Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)))
                })
                .clone()
        };
        let mut last = gate.lock().await;
        let elapsed = last.elapsed();
        let minimum = Duration::from_millis(200);
        if elapsed < minimum {
            tokio::time::sleep(minimum - elapsed).await;
        }
        *last = Instant::now();
    }

    pub fn research_links(&self, page: &FetchedPage) -> Vec<String> {
        if page.is_pdf {
            return Vec::new();
        }
        let document = scraper::Html::parse_document(&page.body);
        let selector = scraper::Selector::parse("a[href]").expect("anchor selector");
        let base = Url::parse(&page.url).ok();
        let mut links = Vec::new();
        for anchor in document.select(&selector) {
            let text = anchor.text().collect::<Vec<_>>().join(" ");
            if !RESEARCH_LINK_RE.is_match(&text) {
                continue;
            }
            let Some(href) = anchor.value().attr("href") else {
                continue;
            };
            let Some(base) = &base else {
                continue;
            };
            if let Ok(url) = base.join(href) {
                if url.scheme() == "https" {
                    let value = url.to_string();
                    if !links.contains(&value) {
                        links.push(value);
                    }
                }
            }
        }
        links
    }
}

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn research_links_are_relative_safe() {
        let crawler = Crawler::new(
            CrawlerConfig {
                timeout: Duration::from_secs(5),
                max_pages_per_author: 8,
            },
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let page = FetchedPage {
            url: "https://example.com/".to_string(),
            body: r#"<a href="/research.html">Research</a><a href="papers.html">Working Papers</a><a href="https://other.example/x">Teaching</a>"#.to_string(),
            is_pdf: false,
        };
        let links = crawler.research_links(&page);
        assert_eq!(links.len(), 2);
        assert!(links[0].starts_with("https://example.com/"));
    }
}
