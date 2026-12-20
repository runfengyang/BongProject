use crate::core::settings::Settings;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiVerdict {
    pub is_rr: bool,
    pub title: String,
    pub journal: String,
    pub status: String,
    pub paper_url: String,
    pub confidence: f64,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiReviewSummary {
    pub title: String,
    pub journal: String,
    pub status: String,
    pub confidence: f64,
    pub reason: String,
    pub approved: bool,
}

#[derive(Debug, Clone)]
pub struct AiCandidate {
    pub title: String,
    pub journal: String,
    pub status: String,
    pub evidence_excerpt: String,
    pub evidence_url: String,
    pub author_name: String,
}

pub fn api_root(value: &str) -> String {
    value
        .trim()
        .trim_end_matches('/')
        .trim_end_matches("/chat/completions")
        .trim_end_matches('/')
        .to_string()
}

pub fn normalize_base(value: &str) -> String {
    format!("{}/chat/completions", api_root(value))
}

fn ensure_key(settings: &Settings) -> Result<()> {
    let key = settings.ai_api_key.trim();
    if key.is_empty() {
        anyhow::bail!("AI 审核未继承到 AI 对话凭据，请确认 BongProject 的 AI 对话默认模型可用");
    }
    if key.starts_with("http://") || key.starts_with("https://") {
        anyhow::bail!(
            "API Key 现在填的是网址（{key}）。Key 应形如 sk-…；网址填在 Base URL（{}）",
            settings.ai_base_url
        );
    }
    Ok(())
}

fn system_prompt() -> String {
    let codes = crate::core::journals::CORE_JOURNALS
        .iter()
        .map(|item| format!("{}={}", item.code, item.name))
        .collect::<Vec<_>>()
        .join("; ");
    format!(
        "You are a conservative research-data reviewer. You receive one candidate revise-and-resubmit record scraped from an author page.\n\
         Decide whether it is a genuine R&R at a top journal. Do not infer a journal that is not stated. Do not invent authors or links.\n\
         Return ONLY one JSON object, no markdown, with exactly these keys:\n\
         is_rr (boolean), title (string, cleaned paper title), journal (one of: {codes}, or empty if not stated),\n\
         status (exactly \"R&R\" or \"Reject & Resubmit\"), paper_url (string, https or empty), confidence (0..1), reason (short Chinese explanation).\n\
         If the evidence is a section heading, a person name, a CV navigation item, or otherwise not a paper, set is_rr=false and explain why."
    )
}

fn user_prompt(candidate: &AiCandidate) -> String {
    format!(
        "Title as scraped: {}\nJournal as scraped: {}\nStatus as scraped: {}\nSource author: {}\nEvidence page: {}\nEvidence excerpt: {}\n\nReturn the JSON verdict.",
        candidate.title,
        candidate.journal,
        candidate.status,
        candidate.author_name,
        candidate.evidence_url,
        candidate.evidence_excerpt
    )
}

fn extract_response_text(payload: &Value) -> Option<String> {
    if let Some(text) = payload.get("output_text").and_then(Value::as_str) {
        if !text.trim().is_empty() {
            return Some(text.to_string());
        }
    }
    if let Some(text) = payload
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(Value::as_str)
    {
        return Some(text.to_string());
    }
    let mut parts = Vec::new();
    if let Some(output) = payload.get("output").and_then(Value::as_array) {
        for item in output {
            if let Some(content) = item.get("content").and_then(Value::as_array) {
                for part in content {
                    if let Some(text) = part.get("text").and_then(Value::as_str) {
                        parts.push(text.to_string());
                    }
                }
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(""))
    }
}

pub async fn review(settings: &Settings, candidate: &AiCandidate) -> Result<AiVerdict> {
    ensure_key(settings)?;
    if settings.ai_model.trim().is_empty() {
        anyhow::bail!("AI 审核未继承到 AI 对话默认模型，请确认 BongProject 的 AI 对话默认模型可用");
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()?;
    let (endpoint, body) = if settings.ai_api_type.trim() == "openai_responses" {
        (
            format!("{}/responses", api_root(&settings.ai_base_url)),
            serde_json::json!({
                "model": settings.ai_model.trim(),
                "max_output_tokens": 700,
                "input": [
                    {"role": "system", "content": [{"type": "input_text", "text": system_prompt()}]},
                    {"role": "user", "content": [{"type": "input_text", "text": user_prompt(candidate)}]}
                ]
            }),
        )
    } else {
        (
            normalize_base(&settings.ai_base_url),
            serde_json::json!({
                "model": settings.ai_model.trim(),
                "temperature": settings.ai_temperature.clamp(0.0, 1.0),
                "max_tokens": 700,
                "messages": [
                    {"role": "system", "content": system_prompt()},
                    {"role": "user", "content": user_prompt(candidate)}
                ]
            }),
        )
    };
    let response = client
        .post(&endpoint)
        .bearer_auth(settings.ai_api_key.trim())
        .json(&body)
        .send()
        .await
        .context("call AI API")?;
    let status = response.status();
    let text = response.text().await?;
    if !status.is_success() {
        anyhow::bail!("AI API {status}: {}", text.chars().take(500).collect::<String>());
    }
    let payload: Value = serde_json::from_str(&text).context("parse AI API response")?;
    let content = extract_response_text(&payload)
        .context("AI response missing output text")?;
    parse_verdict(&content)
}

pub fn parse_verdict(content: &str) -> Result<AiVerdict> {
    let json = extract_json(content).context("AI did not return a JSON object")?;
    let value: Value = serde_json::from_str(&json).context("parse AI JSON")?;
    let mut journal = value
        .get("journal")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !journal.is_empty() {
        journal = crate::core::journals::canonical_code(&journal);
        if !crate::core::journals::is_core(&journal) {
            journal.clear();
        }
    }
    let status = value
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("R&R")
        .trim()
        .to_string();
    let status = if status.eq_ignore_ascii_case("reject & resubmit")
        || status.eq_ignore_ascii_case("reject and resubmit")
    {
        "Reject & Resubmit".to_string()
    } else {
        "R&R".to_string()
    };
    let paper_url = value
        .get("paper_url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let paper_url = if paper_url.starts_with("https://") {
        paper_url
    } else {
        String::new()
    };
    Ok(AiVerdict {
        is_rr: value.get("is_rr").and_then(Value::as_bool).unwrap_or(false),
        title: value
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        journal,
        status,
        paper_url,
        confidence: value
            .get("confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .clamp(0.0, 1.0),
        reason: value
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(600)
            .collect(),
    })
}

fn extract_json(content: &str) -> Option<String> {
    let trimmed = content.trim();
    if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            if end > start {
                return Some(trimmed[start..=end].to_string());
            }
        }
    }
    None
}

pub async fn list_models(settings: &Settings) -> Result<Vec<String>> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()?;
    let response = client
        .get(format!("{}/models", api_root(&settings.ai_base_url)))
        .bearer_auth(settings.ai_api_key.trim())
        .send()
        .await
        .context("call AI models API")?;
    let status = response.status();
    let text = response.text().await?;
    if !status.is_success() {
        anyhow::bail!("AI API {status}: {}", text.chars().take(500).collect::<String>());
    }
    let payload: Value = serde_json::from_str(&text).context("parse AI models response")?;
    Ok(payload
        .get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default())
}

pub async fn test(settings: &Settings) -> Result<String> {
    ensure_key(settings)?;
    if settings.ai_model.trim().is_empty() {
        anyhow::bail!("AI 审核未继承到 AI 对话默认模型，请确认 BongProject 的 AI 对话默认模型可用");
    }
    let model = settings.ai_model.trim().to_string();
    if settings.ai_api_type.trim() == "openai_responses" {
        return Ok(format!("已继承 AI 对话模型 {model}"));
    }
    match list_models(settings).await {
        Ok(models) if !models.is_empty() => {
            if !models.iter().any(|item| item == &model) {
                anyhow::bail!("模型 `{model}` 不在该账号的可用列表里。可用：{}", models.join(", "));
            }
        }
        Ok(_) => {}
        Err(error) => {
            let message = format!("{error:#}");
            if message.contains("AI API 401") || message.contains("AI API 403") {
                anyhow::bail!(
                    "API Key 被拒绝（{}），请确认 Key 与 Base URL 属于同一平台。原始返回：{message}",
                    if message.contains("401") { "401" } else { "403" }
                );
            }
            // 部分兼容实现没有 /models，直接继续对话测试
        }
    }
    let candidate = AiCandidate {
        title: "Bank Regulation and Market Discipline".to_string(),
        journal: "JF".to_string(),
        status: "R&R".to_string(),
        evidence_excerpt: "Revise and Resubmit, Journal of Finance".to_string(),
        evidence_url: "https://example.edu/research".to_string(),
        author_name: "Test Author".to_string(),
    };
    let verdict = review(settings, &candidate).await?;
    Ok(format!(
        "连接成功（{model}）：{} / {} / 置信度 {:.2}",
        verdict.title, verdict.journal, verdict.confidence
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_base_urls() {
        assert_eq!(normalize_base("https://api.deepseek.com"), "https://api.deepseek.com/chat/completions");
        assert_eq!(normalize_base("https://api.deepseek.com/chat/completions"), "https://api.deepseek.com/chat/completions");
        assert_eq!(normalize_base("https://api.moonshot.cn/v1/"), "https://api.moonshot.cn/v1/chat/completions");
        assert_eq!(api_root("https://api.moonshot.cn/v1/chat/completions"), "https://api.moonshot.cn/v1");
    }

    #[test]
    fn rejects_url_as_api_key() {
        let mut settings = crate::core::settings::Settings::default();
        settings.ai_api_key = "https://api.deepseek.com".to_string();
        let error = ensure_key(&settings).unwrap_err().to_string();
        assert!(error.contains("网址"));
    }

    #[test]
    fn parses_fenced_json() {
        let content = "```json\n{\"is_rr\": true, \"title\": \"A Real Paper Title\", \"journal\": \"JF\", \"status\": \"R&R\", \"paper_url\": \"https://example.edu/p.pdf\", \"confidence\": 0.9, \"reason\": \"ok\"}\n```";
        let verdict = parse_verdict(content).unwrap();
        assert!(verdict.is_rr);
        assert_eq!(verdict.journal, "JF");
        assert_eq!(verdict.status, "R&R");
        assert_eq!(verdict.confidence, 0.9);
    }

    #[test]
    fn rejects_non_core_journal() {
        let content = r#"{"is_rr": true, "title": "A Real Paper Title", "journal": "Journal of Public Economics", "status": "R&R", "confidence": 0.8, "reason": "ok"}"#;
        let verdict = parse_verdict(content).unwrap();
        assert_eq!(verdict.journal, "");
    }
}
