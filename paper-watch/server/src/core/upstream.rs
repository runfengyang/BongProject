use crate::core::import::{self, Bundle};
use crate::core::models::{Progress, SyncSummary};
use crate::core::settings::{self, Settings};
use crate::core::{db, runs};
use anyhow::{Context, Result};
use sha2::{Digest, Sha256};
use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

const USER_AGENT: &str = "RRWatch/0.1 (+local research watchlist)";

pub async fn sync(
    db: &db::Db,
    settings: &Settings,
    force: bool,
    progress: impl Fn(Progress) + Send + Sync,
) -> Result<SyncSummary> {
    let (bundle, pull_note) = load_source(settings, &progress).await?;
    progress(Progress {
        phase: "applying".to_string(),
        done: 0,
        total: 1,
        current: "写入 SQLite".to_string(),
        fetched: 0,
        failed: 0,
        candidates: 0,
    });
    let db_path = db.path.clone();
    let summary = tokio::task::spawn_blocking(move || {
        apply_loaded(&db_path, &bundle, force, &pull_note)
    })
    .await
    .context("sync worker failed")??;
    Ok(summary)
}

async fn load_source(
    settings: &Settings,
    progress: &(impl Fn(Progress) + Send + Sync),
) -> Result<(Bundle, String)> {
    let clone = settings::detect_clone(settings);
    let use_clone = match settings.source_mode.as_str() {
        "clone" => true,
        "github" => false,
        _ => clone.is_some(),
    };
    if use_clone {
        let path = clone
            .clone()
            .or_else(|| Some(settings::expand_home(&settings.clone_path)))
            .context("没有可用的上游 clone，请检查设置里的 clone 路径")?;
        progress(Progress {
            phase: "pulling".to_string(),
            done: 0,
            total: 1,
            current: path.display().to_string(),
            fetched: 0,
            failed: 0,
            candidates: 0,
        });
        let note = pull_clone(&path).await;
        progress(Progress {
            phase: "loading".to_string(),
            done: 0,
            total: 1,
            current: "读取 content/watchlists".to_string(),
            fetched: 0,
            failed: 0,
            candidates: 0,
        });
        let watchlists = if path.join("content/watchlists/rr.json").exists() {
            path.join("content/watchlists")
        } else {
            path.clone()
        };
        let bundle = import::load_bundle_from_dir(&watchlists)?;
        Ok((bundle, note))
    } else {
        progress(Progress {
            phase: "checking".to_string(),
            done: 0,
            total: 1,
            current: format!("{}/{}", settings.repo, settings.branch),
            fetched: 0,
            failed: 0,
            candidates: 0,
        });
        download_bundle(settings).await
    }
}

fn apply_loaded(
    db_path: &Path,
    bundle: &Bundle,
    force: bool,
    pull_note: &str,
) -> Result<SyncSummary> {
    let db = db::Db::new(db_path.to_path_buf());
    let conn = db.open()?;
    let run_id = runs::start_run(&conn, "upstream")?;
    let result = (|| -> Result<SyncSummary> {
        if !force && !bundle.sha.is_empty() {
            if let Some(stored) = db::get_meta(&conn, "upstream_sha")? {
                if stored == bundle.sha {
                    let message = format!("已是最新 ({})", &bundle.sha[..8.min(bundle.sha.len())]);
                    return Ok(SyncSummary {
                        run_id,
                        source: bundle.source.clone(),
                        source_sha: bundle.sha.clone(),
                        papers: 0,
                        new_papers: 0,
                        changed: 0,
                        removed: 0,
                        authors: 0,
                        seed_authors: 0,
                        message,
                    });
                }
            }
        }
        let summary = import::apply_bundle(&conn, bundle, true)?;
        let message = if pull_note.is_empty() {
            summary.message.clone()
        } else {
            format!("{}；{}", summary.message, pull_note)
        };
        Ok(SyncSummary {
            run_id,
            source: bundle.source.clone(),
            source_sha: bundle.sha.clone(),
            papers: summary.papers,
            new_papers: summary.new_papers,
            changed: summary.changed,
            removed: summary.removed,
            authors: summary.authors,
            seed_authors: summary.seed_authors,
            message,
        })
    })();

    match result {
        Ok(summary) => {
            runs::finish_run(
                &conn,
                run_id,
                runs::RunFinish {
                    status: "ok",
                    sources: 1,
                    fetched: summary.papers as i64,
                    failed: 0,
                    new_papers: summary.new_papers as i64,
                    changed_papers: summary.changed as i64,
                    candidates: 0,
                    error: "",
                    report: Some(serde_json::json!({
                        "source": summary.source,
                        "sha": summary.source_sha,
                        "papers": summary.papers,
                        "new_papers": summary.new_papers,
                        "changed": summary.changed,
                        "removed": summary.removed,
                        "authors": summary.authors,
                        "seed_authors": summary.seed_authors,
                        "message": summary.message,
                    })),
                },
            )?;
            Ok(summary)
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

async fn pull_clone(dir: &Path) -> String {
    if std::env::var("RRWATCH_NO_PULL").is_ok() {
        return "已跳过 git pull".to_string();
    }
    if !dir.join(".git").exists() {
        return "本地目录不是 git clone；使用当前快照".to_string();
    }
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(dir)
        .args(["pull", "--ff-only"])
        .kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(120), command.output()).await {
        Ok(Ok(output)) if output.status.success() => "git pull --ff-only 完成".to_string(),
        Ok(Ok(output)) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            format!("git pull 失败，使用当前快照：{}", trim_output(&stderr))
        }
        Ok(Err(error)) => format!("git pull 无法执行，使用当前快照：{error}"),
        Err(_) => "git pull 超时，使用当前快照".to_string(),
    }
}

fn trim_output(value: &str) -> String {
    let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
    value.chars().take(300).collect()
}

async fn download_bundle(settings: &Settings) -> Result<(Bundle, String)> {
    if settings.repo.trim().is_empty() {
        anyhow::bail!("上游 repo 未配置");
    }
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(120))
        .build()?;
    let api = format!(
        "https://api.github.com/repos/{}/commits/{}",
        settings.repo.trim(),
        settings.branch.trim()
    );
    let mut request = client
        .get(&api)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if !settings.github_token.trim().is_empty() {
        request = request.bearer_auth(settings.github_token.trim());
    }
    let (revision, mut sha, note) = match request.send().await {
        Ok(response) if response.status().is_success() => {
            let commit: Value = response.json().await?;
            let sha = commit
                .get("sha")
                .and_then(Value::as_str)
                .context("GitHub commit response missing sha")?
                .to_string();
            (sha.clone(), sha, String::new())
        }
        Ok(response) => {
            let status = response.status();
            (
                settings.branch.trim().to_string(),
                String::new(),
                format!("GitHub API 返回 {status}（可能触发限额），改用 branch 原始文件"),
            )
        }
        Err(error) => (
            settings.branch.trim().to_string(),
            String::new(),
            format!("GitHub API 不可用（{error}），改用 branch 原始文件"),
        ),
    };

    let datasets = [
        ("finance", "rr.json"),
        ("economics", "economics-rr.json"),
        ("accounting", "accounting-rr.json"),
        ("management", "management-rr.json"),
    ];
    let mut loaded = Vec::new();
    let mut hasher = Sha256::new();
    for (dataset, file) in datasets {
        let bytes = fetch_raw(&client, settings, &revision, file).await?;
        hasher.update(dataset.as_bytes());
        hasher.update(&bytes);
        let value: Value = serde_json::from_slice(&bytes)
            .with_context(|| format!("parse {file} at {revision}"))?;
        loaded.push((dataset.to_string(), value));
    }
    let authors = fetch_sharded(&client, settings, &revision, "author-watchlist.json").await?;
    let homepages = fetch_sharded(&client, settings, &revision, "homepages.json").await?;
    let meta = fetch_raw(&client, settings, &revision, "meta.json")
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let mut source = "github".to_string();
    if sha.is_empty() {
        sha = format!("content-{}", hex::encode(hasher.finalize()));
        source = "github-branch".to_string();
    }
    Ok((
        Bundle {
            source,
            sha,
            datasets: loaded,
            authors,
            homepages,
            meta,
        },
        note,
    ))
}

async fn fetch_raw(
    client: &reqwest::Client,
    settings: &Settings,
    sha: &str,
    file: &str,
) -> Result<Vec<u8>> {
    let url = format!(
        "https://raw.githubusercontent.com/{}/{}/content/watchlists/{}",
        settings.repo.trim(),
        sha,
        file
    );
    let response = client.get(&url).send().await?.error_for_status()?;
    Ok(response.bytes().await?.to_vec())
}

async fn fetch_sharded(
    client: &reqwest::Client,
    settings: &Settings,
    sha: &str,
    file: &str,
) -> Result<Vec<Value>> {
    let bytes = fetch_raw(client, settings, sha, file).await?;
    let index: Value = serde_json::from_slice(&bytes).with_context(|| format!("parse {file}"))?;
    let mut records = Vec::new();
    if let Some(shards) = index.get("record_shards").and_then(Value::as_array) {
        for shard in shards {
            let shard = shard.as_str().context("invalid shard path")?;
            let bytes = fetch_raw(client, settings, sha, shard).await?;
            let bytes = if bytes.starts_with(&[0x1f, 0x8b]) {
                let mut decoder = flate2::read::GzDecoder::new(bytes.as_slice());
                let mut output = Vec::new();
                decoder
                    .read_to_end(&mut output)
                    .with_context(|| format!("decompress shard {shard}"))?;
                output
            } else {
                bytes
            };
            let value: Value = serde_json::from_slice(&bytes)
                .with_context(|| format!("parse shard {shard}"))?;
            let items = value
                .as_array()
                .with_context(|| format!("shard {shard} is not an array"))?;
            records.extend(items.iter().cloned());
        }
        if let Some(expected) = index.get("record_count").and_then(Value::as_u64) {
            if records.len() as u64 != expected {
                anyhow::bail!(
                    "{file}: downloaded {} records, expected {}",
                    records.len(),
                    expected
                );
            }
        }
    } else {
        let key = index
            .get("record_key")
            .and_then(Value::as_str)
            .unwrap_or("authors");
        records = index
            .get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
    }
    Ok(records)
}
