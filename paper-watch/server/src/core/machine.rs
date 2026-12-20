use crate::core::journals::JournalMatcher;
use crate::core::models::Candidate;
use crate::core::settings::Settings;
use url::Url;

#[derive(Debug, Clone)]
pub struct MachineDecision {
    pub score: i64,
    pub verdict: String,
    pub reason: String,
}

fn host(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(|value| value.to_ascii_lowercase())
}

fn same_site(left: &str, right: &str) -> bool {
    let left = host(left);
    let right = host(right);
    match (left, right) {
        (Some(left), Some(right)) => {
            left == right
                || left.ends_with(&format!(".{right}"))
                || right.ends_with(&format!(".{left}"))
        }
        _ => false,
    }
}

fn word_count(value: &str) -> usize {
    value.split_whitespace().filter(|word| word.chars().any(char::is_alphanumeric)).count()
}

pub fn evaluate(
    candidate: &Candidate,
    author_homepage: &str,
    author_identity: &str,
    matcher: &JournalMatcher,
    settings: &Settings,
) -> MachineDecision {
    let mut score: i64 = 0;
    let mut reasons: Vec<String> = Vec::new();
    let core = crate::core::journals::is_core(&candidate.journal);
    let same_home = same_site(&candidate.evidence_url, author_homepage);
    let same_identity = !author_identity.is_empty()
        && same_site(&candidate.evidence_url, author_identity)
        && same_site(author_identity, author_homepage) == false;
    let is_pdf = crate::core::text::looks_like_pdf(&candidate.evidence_url);
    let has_link = !candidate.paper_url.is_empty();
    let words = word_count(&candidate.title);
    let title_len = candidate.title.chars().count();
    let excerpt_lower = candidate.evidence_excerpt.to_ascii_lowercase();
    let explicit_phrase = excerpt_lower.contains("revise and resubmit")
        || excerpt_lower.contains("revise & resubmit");

    if same_home {
        score += 2;
        reasons.push("+2 证据页与作者主页同站".to_string());
    } else if same_identity {
        score += 1;
        reasons.push("+1 证据页与作者身份页同站".to_string());
    } else {
        reasons.push("0 证据页不在作者主页同站".to_string());
    }
    if has_link {
        score += 2;
        reasons.push("+2 有论文链接".to_string());
    }
    if is_pdf {
        score -= 2;
        reasons.push("-2 证据是 PDF（CV 邻近风险）".to_string());
    } else {
        score += 1;
        reasons.push("+1 证据是 HTML".to_string());
    }
    if core {
        score += 1;
        reasons.push("+1 核心期刊".to_string());
    } else {
        score -= 2;
        reasons.push("-2 扩展期刊".to_string());
    }
    if title_len >= 20 {
        score += 1;
        reasons.push("+1 标题足够长".to_string());
    }
    if words >= 4 {
        score += 1;
        reasons.push("+1 标题至少 4 词".to_string());
    } else if words < 3 {
        score -= 2;
        reasons.push("-2 标题少于 3 词".to_string());
    }
    if explicit_phrase {
        score += 1;
        reasons.push("+1 明写 revise and resubmit".to_string());
    }
    if !author_identity.is_empty() {
        score += 1;
        reasons.push("+1 作者有身份证据".to_string());
    }
    if candidate.evidence_excerpt.chars().count() < 30 {
        score -= 1;
        reasons.push("-1 摘录过短".to_string());
    }
    if matcher.is_journal_title(&candidate.title) {
        score -= 3;
        reasons.push("-3 标题疑似期刊名".to_string());
    }

    let junk_title = crate::core::parser::is_junk_title(&candidate.title);
    let hard_ok = core
        && !is_pdf
        && !junk_title
        && (same_home || same_identity)
        && has_link
        && words >= 4
        && (explicit_phrase || words >= 6);
    let verdict = if !settings.auto_approve {
        "manual".to_string()
    } else if score <= settings.auto_approve_score.max(1) as i64 - 4 {
        "discard".to_string()
    } else if !hard_ok {
        "manual".to_string()
    } else if score >= settings.auto_approve_score.max(1) as i64 {
        "auto".to_string()
    } else {
        "manual".to_string()
    };
    if !hard_ok {
        if !core {
            reasons.push("人工：非核心期刊".to_string());
        }
        if is_pdf {
            reasons.push("人工：PDF 证据".to_string());
        }
        if !(same_home || same_identity) {
            reasons.push("人工：证据页不在作者主页同站".to_string());
        }
        if !has_link {
            reasons.push("人工：没有论文链接".to_string());
        }
        if words < 4 {
            reasons.push("人工：标题少于 4 词".to_string());
        }
        if !explicit_phrase && words < 6 {
            reasons.push("人工：只有 R&R 缩写且标题偏短".to_string());
        }
        if junk_title {
            reasons.push("人工：标题像栏目标题".to_string());
        }
    }
    if verdict == "discard" {
        reasons.push("机器丢弃：分数过低".to_string());
    }
    MachineDecision {
        score,
        verdict,
        reason: reasons.join("；"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::journals::JournalMatcher;
    use crate::core::models::Candidate;

    fn candidate() -> Candidate {
        Candidate {
            title: "Bank Regulation and Market Discipline".to_string(),
            journal: "JF".to_string(),
            journal_name: "Journal of Finance".to_string(),
            status: "R&R".to_string(),
            paper_url: "https://example.edu/paper.pdf".to_string(),
            evidence_url: "https://example.edu/research".to_string(),
            evidence_excerpt: "Revise and Resubmit, Journal of Finance".to_string(),
        }
    }

    #[test]
    fn auto_approves_strong_same_site_candidate() {
        let mut settings = Settings::default();
        settings.auto_approve_score = 6;
        let decision = evaluate(
            &candidate(),
            "https://example.edu/",
            "https://example.edu/",
            &JournalMatcher::core(),
            &settings,
        );
        assert_eq!(decision.verdict, "auto", "{}", decision.reason);
        assert!(decision.score >= 6);
    }

    #[test]
    fn pdf_candidate_stays_manual() {
        let mut value = candidate();
        value.evidence_url = "https://example.edu/cv.pdf".to_string();
        let decision = evaluate(
            &value,
            "https://example.edu/",
            "https://example.edu/",
            &JournalMatcher::core(),
            &Settings::default(),
        );
        assert_eq!(decision.verdict, "manual");
    }

    #[test]
    fn low_score_is_discarded() {
        let mut value = candidate();
        value.title = "A Note".to_string();
        value.paper_url.clear();
        value.evidence_excerpt = "R&R, Journal of Finance".to_string();
        value.journal = "JPE Micro".to_string();
        let decision = evaluate(
            &value,
            "https://example.edu/",
            "https://example.edu/",
            &JournalMatcher::core(),
            &Settings::default(),
        );
        assert_eq!(decision.verdict, "discard", "{}", decision.reason);
    }
}
