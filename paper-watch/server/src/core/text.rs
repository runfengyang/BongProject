use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

pub fn clean_ws(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn name_key(value: &str) -> String {
    value
        .nfkd()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase()
}

pub fn title_key(value: &str) -> String {
    name_key(value)
}

fn strip_numbering() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"^\s*\[\s*\d+\s*\]\s*["“]?"#).expect("numbering regex"))
}

fn strip_labels() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\[\s*(?:SSRN|Slides?|PDF|Paper|Download|Online appendix)\s*\]")
            .expect("label regex")
    })
}

pub fn revision_title_key(value: &str) -> String {
    let stripped = strip_numbering().replace(value, "");
    let stripped = strip_labels().replace_all(&stripped, "");
    title_key(&stripped)
}

pub fn sha256_hex(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn short_hash(value: &str, len: usize) -> String {
    sha256_hex(value).chars().take(len).collect()
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn truncate_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    value.chars().take(max).collect()
}

pub fn looks_like_pdf(url: &str) -> bool {
    url.to_ascii_lowercase().contains(".pdf")
}

pub fn status_group(status: &str) -> &'static str {
    match status {
        "R&R" | "Reject & Resubmit" | "Invited revision" => "active_rr",
        "Accepted" | "Conditionally Accepted" | "Forthcoming" => "accepted",
        "Published" => "published",
        "Retired" | "Unverified" => "inactive",
        _ => "other",
    }
}

pub fn is_strong_status(status: &str) -> bool {
    matches!(
        status_group(status),
        "accepted" | "published"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_keys_ignore_accents_and_punctuation() {
        assert_eq!(name_key("Müller, J.-P."), "mullerjp");
        assert_eq!(name_key("A. Max Reppen"), "amaxreppen");
    }

    #[test]
    fn revision_titles_strip_link_labels() {
        assert_eq!(
            revision_title_key("[2] “Some Paper [SSRN]”"),
            title_key("Some Paper")
        );
    }

    #[test]
    fn status_groups_match_upstream_vocabulary() {
        assert_eq!(status_group("R&R"), "active_rr");
        assert_eq!(status_group("Reject & Resubmit"), "active_rr");
        assert_eq!(status_group("Conditionally Accepted"), "accepted");
        assert_eq!(status_group("Published"), "published");
        assert_eq!(status_group("Retired"), "inactive");
    }
}
