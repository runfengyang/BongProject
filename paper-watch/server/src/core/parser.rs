use crate::core::journals::JournalMatcher;
use crate::core::models::Candidate;
use crate::core::text::{clean_ws, name_key, revision_title_key, truncate_chars};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use std::collections::HashSet;
use url::Url;

static RR_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(?:revise[\s-]*(?:and|&)[\s-]*resubmit|R\s*&\s*R)\b").expect("rr regex")
});
static REJECT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\breject[\s-]*(?:and|&)[\s-]*resubmit\b").expect("reject regex")
});
static REVISION_SIGNAL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)resubmit|R\s*(?:&amp;|&#0*38;|&#x0*26;|&)\s*R").expect("revision signal"));
static HTML_STRIP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)<(?:script|style|noscript)\b[^>]*>.*?</(?:script|style|noscript)\s*>").expect("strip regex")
});
static BLOCK_SELECTOR: Lazy<Selector> = Lazy::new(|| {
    Selector::parse("li, article, p, div, h2, h3, h4, h5").expect("block selector")
});
static HEADING_SELECTOR: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h1, h2, h3, h4, h5").expect("heading selector"));
static ANCHOR_SELECTOR: Lazy<Selector> =
    Lazy::new(|| Selector::parse("a[href]").expect("anchor selector"));
static PAPER_LINK_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\.pdf(?:$|\?)|ssrn\.com|/papers?/").expect("paper link regex")
});
static CITATION_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\(\s*(?:19|20)\d{2}\s*\)\s*:\s*(.+)$").expect("citation regex")
});
static DATED_TITLE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)^(.+?)\s*\((?:19|20)\d{2}\)\s+(?:joint\s+)?with\s+\S")
        .expect("dated title regex")
});
static WITH_SUFFIX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)\s*\((?:joint\s+)?with\b.*$").expect("with suffix regex")
});
static LEADING_NUMBER: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\d+[.)]?\s*").expect("leading number regex"));
static BRACKET_SUFFIX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*\[[^\]]{1,80}\]\s*$").expect("bracket suffix regex"));
static TRAILING_YEAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r",?\s*(?:19|20)\d{2}\s*$").expect("trailing year regex"));
static CITATION_PREFIX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(?:(?:[A-Z][\p{L}'’\-]+,\s+[A-Z]\.(?:\s*[A-Z]\.)?(?:,\s*(?:and\s+)?|\s+and\s+|\s*&\s*))+)\s*")
        .expect("citation prefix regex")
});
static JUNK_SUFFIX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\.\s*(?:Availab\w*|Available|Forthcoming|Working paper|Job market paper|Mimeo|Unpublished).*$")
        .expect("junk suffix regex")
});
static JUNK_TITLE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^(?:draft\b|internet appendix\b|online appendix\b|appendix\b|supplementary appendix\b|active working papers\b|working papers?\b|research papers?\b|publications?\b|selected publications?\b|research\b|papers\b|current research\b|recent papers\b|journal publications\b|book chapters\b|work in progress\b|downloads?\b|download\b|ssrn\b|cv\b|curriculum vitae\b|about me\b|teaching\b|seminars?\b|media\b|awards?\b|grants?\b|research interests\b|publication list\b)")
        .expect("junk title regex")
});
static BAD_TITLE_START: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^(?:https?://|doi:|10\.\d{4,9}/|with\b|joint with|working papers?$|publications?$|research papers?$|selected research$|download paper$|most recent version$)")
        .expect("bad title regex")
});

pub fn parse_html_text(body: &str) -> String {
    clean_ws(&Html::parse_document(body).root_element().text().collect::<Vec<_>>().join(" "))
}

pub fn has_revision_signal(body: &str) -> bool {
    REVISION_SIGNAL.is_match(body)
}

fn next_element<'a>(element: &ElementRef<'a>) -> Option<ElementRef<'a>> {
    let mut node = element.next_sibling();
    while let Some(current) = node {
        if let Some(found) = ElementRef::wrap(current.clone()) {
            return Some(found);
        }
        node = current.next_sibling();
    }
    None
}

fn element_text(element: &ElementRef<'_>) -> String {
    clean_ws(&element.text().collect::<Vec<_>>().join(" "))
}

fn heading_text(element: &ElementRef<'_>) -> String {
    let name = element.value().name();
    if matches!(name, "h1" | "h2" | "h3" | "h4" | "h5") {
        let mut pieces = vec![element_text(element)];
        let mut node = element.next_sibling();
        while let Some(current) = node {
            if let Some(found) = ElementRef::wrap(current.clone()) {
                if matches!(found.value().name(), "h1" | "h2" | "h3" | "h4" | "h5") {
                    break;
                }
                pieces.push(element_text(&found));
            } else if let Some(text) = current.value().as_text() {
                pieces.push(text.to_string());
            }
            if pieces.join(" ").chars().count() > 1600 {
                break;
            }
            node = current.next_sibling();
        }
        return clean_ws(&pieces.join(" "));
    }
    String::new()
}

fn paper_links<'a>(element: &ElementRef<'a>) -> Vec<ElementRef<'a>> {
    element
        .select(&ANCHOR_SELECTOR)
        .filter(|anchor| {
            let href = anchor.attr("href").unwrap_or("");
            let text = element_text(anchor);
            PAPER_LINK_RE.is_match(href) && (12..=240).contains(&text.chars().count())
        })
        .collect()
}

fn citation_title(text: &str, decision: &Regex) -> String {
    let matches = decision.find_iter(text).collect::<Vec<_>>();
    if matches.len() != 1 || text.chars().count() > 800 {
        return String::new();
    }
    let prefix = text[..matches[0].start()].trim();
    let title = CITATION_RE
        .captures(prefix)
        .and_then(|captures| captures.get(1).map(|match_| match_.as_str().trim().to_string()))
        .or_else(|| {
            DATED_TITLE_RE
                .captures(prefix)
                .and_then(|captures| captures.get(1).map(|match_| match_.as_str().trim().to_string()))
        })
        .unwrap_or_default();
    let title = title.trim_end_matches([' ', '.', ',', '(', ';', ':']).to_string();
    if (12..=240).contains(&title.chars().count()) && !title.is_empty() {
        title
    } else {
        String::new()
    }
}

fn after_decision(text: &str, end: usize) -> String {
    text[end..].chars().take(130).collect()
}

fn before_decision(text: &str, start: usize) -> String {
    let prefix = &text[..start];
    prefix.chars().rev().take(130).collect::<String>().chars().rev().collect()
}

fn revision_journal(
    text: &str,
    decision: &regex::Match<'_>,
    matcher: &JournalMatcher,
) -> Option<String> {
    let after = after_decision(text, decision.end());
    let mut cleaned = after.trim_start();
    cleaned = cleaned.trim_start_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | ';' | ':' | '(' | ')' | '.' | '-')
    });
    if cleaned.to_ascii_lowercase().starts_with("at ") {
        cleaned = &cleaned[3..];
    }
    if cleaned.to_ascii_lowercase().starts_with("the ") {
        cleaned = &cleaned[4..];
    }
    if cleaned
        .to_ascii_lowercase()
        .starts_with("review of corporate finance studies")
    {
        return None;
    }
    if let Some((_, _, code)) = matcher.find(&after) {
        return Some(code);
    }
    let before = before_decision(text, decision.start());
    matcher.find_last(&before).map(|(_, _, code)| code)
}

fn anchor_url(base: &str, anchor: Option<ElementRef<'_>>) -> String {
    let Some(anchor) = anchor else {
        return String::new();
    };
    let href = anchor.attr("href").unwrap_or("");
    if href.is_empty() {
        return String::new();
    }
    let Ok(base_url) = Url::parse(base) else {
        return String::new();
    };
    base_url
        .join(href)
        .ok()
        .filter(|url| url.scheme() == "https")
        .map(|url| url.to_string())
        .unwrap_or_default()
}

fn title_is_journal(title: &str, matcher: &JournalMatcher) -> bool {
    matcher.is_journal_title(title)
}

fn normalize_title(title: &str) -> String {
    let title = WITH_SUFFIX.replace(title, "");
    let title = BRACKET_SUFFIX.replace(&title, "");
    let title = JUNK_SUFFIX.replace(&title, "");
    let title = CITATION_PREFIX.replace(&title, "");
    let title = LEADING_NUMBER.replace(title.trim(), "");
    let title = TRAILING_YEAR.replace(&title, "");
    clean_ws(title.trim().trim_matches(['"', '\'', '“', '”', '.', ',', ';', ':']))
}

pub fn is_junk_title(title: &str) -> bool {
    JUNK_TITLE.is_match(title.trim())
}

pub fn rr_blocks(
    body: &str,
    evidence_url: &str,
    matcher: &JournalMatcher,
    include_reject: bool,
) -> Vec<Candidate> {
    if !has_revision_signal(body) {
        return Vec::new();
    }
    let cleaned = HTML_STRIP.replace_all(body, " ");
    let document = Html::parse_document(&cleaned);
    let root = document.root_element();
    let decision_pattern = if include_reject {
        static COMBINED: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r"(?i)\b(?:revise[\s-]*(?:and|&)[\s-]*resubmit|R\s*&\s*R|reject[\s-]*(?:and|&)[\s-]*resubmit)\b")
                .expect("combined decision regex")
        });
        &COMBINED
    } else {
        &RR_RE
    };
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for tag in root.select(&BLOCK_SELECTOR) {
        let name = tag.value().name();
        let mut text = if name.starts_with('h') {
            heading_text(&tag)
        } else {
            element_text(&tag)
        };
        if text.chars().count() > 1600 {
            continue;
        }

        if name == "li" && !decision_pattern.is_match(&text) {
            if tag.select(&ANCHOR_SELECTOR).next().is_some() {
                let mut following = next_element(&tag);
                if following.is_none() {
                    if let Some(parent) = tag.parent().and_then(ElementRef::wrap) {
                        if matches!(parent.value().name(), "ol" | "ul") {
                            following = next_element(&parent);
                        }
                    }
                }
                if let Some(following) = following {
                    let extra = element_text(&following);
                    let new_title = following.select(&HEADING_SELECTOR).next().is_some()
                        || following
                            .select(&ANCHOR_SELECTOR)
                            .any(|anchor| {
                                let text = element_text(&anchor);
                                text.chars().count() > 20 && matcher.find(&text).is_none()
                            });
                    if decision_pattern.is_match(&extra)
                        && extra.chars().count() <= 600
                        && matcher.find(&extra).is_some()
                        && !new_title
                    {
                        text = clean_ws(&format!("{text} {extra}"));
                    }
                }
            }
        }

        if !decision_pattern.is_match(&text) {
            continue;
        }
        if !include_reject && REJECT_RE.is_match(&text) {
            continue;
        }

        let links = paper_links(&tag);
        let mut plain_title = String::new();
        if name == "p" || name == "div" {
            if text.chars().count() > 1600 {
                continue;
            }
            if name == "p" && links.is_empty() {
                plain_title = citation_title(&text, decision_pattern);
            }
            if links.len() != 1 && plain_title.is_empty() {
                continue;
            }
            if decision_pattern.find_iter(&text).count() != 1 {
                continue;
            }
        }

        let decision_matches = decision_pattern.find_iter(&text).collect::<Vec<_>>();
        let Some(decision) = decision_matches.first() else {
            continue;
        };
        let Some(journal) = revision_journal(&text, decision, matcher) else {
            continue;
        };
        let journal_name = matcher.name_for(&journal);
        let status = if include_reject && REJECT_RE.is_match(&text) {
            "Reject & Resubmit"
        } else {
            "R&R"
        };

        let mut anchor = if name == "p" || name == "div" {
            links.first().copied()
        } else {
            tag.select(&ANCHOR_SELECTOR).next()
        };
        let heading = if name.starts_with('h') {
            Some(tag)
        } else {
            tag.select(&HEADING_SELECTOR).next()
        };
        let mut title = if let Some(heading) = heading {
            element_text(&heading)
        } else if let Some(anchor) = anchor {
            element_text(&anchor)
        } else {
            String::new()
        };
        if title.is_empty() && (name == "p" || name == "li") {
            title = citation_title(&text, decision_pattern);
        }
        if title.is_empty() {
            title = plain_title;
        }
        title = normalize_title(&title);
        if title.is_empty() {
            continue;
        }
        if let Some(heading) = heading {
            let exact = heading
                .select(&ANCHOR_SELECTOR)
                .find(|anchor| name_key(&element_text(anchor)) == name_key(&title));
            if exact.is_some() {
                anchor = exact;
            }
        }
        let title_len = title.chars().count();
        if !(12..=240).contains(&title_len)
            || RR_RE.is_match(&title)
            || REJECT_RE.is_match(&title)
            || BAD_TITLE_START.is_match(&title)
            || is_junk_title(&title)
            || title_is_journal(&title, matcher)
        {
            continue;
        }
        let paper_url = anchor_url(evidence_url, anchor);
        let excerpt = format!("{}, {}", clean_ws(decision.as_str()), journal_name);
        let dedupe_key = format!("{}{}", revision_title_key(&title), journal);
        if !seen.insert(dedupe_key) {
            continue;
        }
        candidates.push(Candidate {
            title: truncate_chars(&title, 240),
            journal,
            journal_name,
            status: status.to_string(),
            paper_url,
            evidence_url: evidence_url.to_string(),
            evidence_excerpt: truncate_chars(&excerpt, 300),
        });
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    fn core() -> JournalMatcher {
        JournalMatcher::core()
    }

    #[test]
    fn parses_li_with_link_and_status() {
        let html = r#"
        <html><body>
          <ul>
            <li><a href="https://example.com/paper.pdf">Bank Regulation and Market Discipline</a>
                <span>Revise and Resubmit, Journal of Finance</span></li>
          </ul>
        </body></html>"#;
        let blocks = rr_blocks(html, "https://example.com", &core(), false);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].journal, "JF");
        assert_eq!(blocks[0].status, "R&R");
        assert_eq!(blocks[0].paper_url, "https://example.com/paper.pdf");
    }

    #[test]
    fn parses_google_sites_adjacent_status_list() {
        let html = r#"
        <html><body>
          <ul>
            <li><a href="https://example.com/a.pdf">The Value of Financial Advice</a></li>
            <li>R&amp;R at The Review of Financial Studies</li>
          </ul>
        </body></html>"#;
        let blocks = rr_blocks(html, "https://example.com", &core(), false);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].journal, "RFS");
    }

    #[test]
    fn parses_citation_paragraph() {
        let html = r#"
        <html><body>
          <p>Selected publications: (2024): “Bank Capital and Liquidity Creation”. R&amp;R at the Journal of Financial Economics.</p>
        </body></html>"#;
        let blocks = rr_blocks(html, "https://example.com", &core(), false);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].journal, "JFE");
    }

    #[test]
    fn excludes_reject_and_resubmit_from_rr_mode() {
        let html = r#"
        <html><body>
          <li><a href="https://example.com/a.pdf">A Paper About Banking Regulation</a> Reject and Resubmit at the Journal of Finance</li>
        </body></html>"#;
        assert!(rr_blocks(html, "https://example.com", &core(), false).is_empty());
        let with_reject = rr_blocks(html, "https://example.com", &core(), true);
        assert_eq!(with_reject.len(), 1);
        assert_eq!(with_reject[0].status, "Reject & Resubmit");
    }

    #[test]
    fn binds_journal_after_decision_not_before() {
        let html = r#"
        <html><body>
          <li><a href="https://example.com/a.pdf">Household Finance and Asset Prices</a>
              R&amp;R at the Review of Financial Studies; earlier grant from the Journal of Finance</li>
        </body></html>"#;
        let blocks = rr_blocks(html, "https://example.com", &core(), false);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].journal, "RFS");
    }

    #[test]
    fn strips_link_labels_and_citation_prefixes() {
        let html = r#"
        <html><body>
          <li><a href="https://example.com/a.pdf">Garel, A., Michaely, R., and Romec, A., Climate Disclosure and Director Elections. Available at SSRN.</a>
              R&amp;R at the Journal of Finance</li>
          <li><a href="https://example.com/b.pdf">Gender Mix and Team Performance: Evidence from Obstetrics [ NBER WP LINK]</a>
              R&amp;R at Management Science</li>
        </body></html>"#;
        let blocks = rr_blocks(html, "https://example.com", &core(), false);
        let titles = blocks.iter().map(|item| item.title.as_str()).collect::<Vec<_>>();
        assert!(titles.contains(&"Climate Disclosure and Director Elections"));
        assert!(titles.contains(&"Gender Mix and Team Performance: Evidence from Obstetrics"));
    }

    #[test]
    fn rejects_section_headings() {
        for title in ["Active Working Papers", "Internet Appendix", "draft, 08/2026", "Publications"] {
            let html = format!(
                "<html><body><li><a href=\"https://example.com/a.pdf\">{title}</a> R&amp;R at the Journal of Finance</li></body></html>"
            );
            assert!(rr_blocks(&html, "https://example.com", &core(), false).is_empty(), "{title}");
        }
    }

    #[test]
    fn parses_all_core_journals() {
        let cases = [
            ("Journal of Finance", "JF"),
            ("Journal of Financial Economics", "JFE"),
            ("Review of Financial Studies", "RFS"),
            ("Review of Finance", "RF"),
            ("Journal of Financial and Quantitative Analysis", "JFQA"),
            ("Management Science", "MS"),
            ("American Economic Review", "AER"),
            ("Econometrica", "ECTA"),
            ("Journal of Political Economy", "JPE"),
            ("Quarterly Journal of Economics", "QJE"),
            ("Review of Economic Studies", "RESTUD"),
            ("The Accounting Review", "TAR"),
            ("Journal of Accounting Research", "JAR"),
            ("Journal of Accounting and Economics", "JOAE"),
            ("Contemporary Accounting Research", "CAR"),
            ("Accounting, Organizations and Society", "AOSTAT"),
            ("Review of Accounting Studies", "RAST"),
            ("Academy of Management Journal", "AMJ"),
            ("Academy of Management Review", "AMR"),
            ("Administrative Science Quarterly", "ASQ"),
            ("Organization Science", "OS"),
            ("Strategic Management Journal", "SMJ"),
            ("Journal of the American Statistical Association", "JASA"),
            ("Annals of Statistics", "AOS"),
            ("Biometrika", "BIOMK"),
            ("Biometrics", "BIOM"),
            ("Statistica Sinica", "SINICA"),
            ("Scandinavian Journal of Statistics", "SJS"),
            ("Bernoulli", "BERNOULLI"),
            ("Journal of Econometrics", "JECO"),
            ("Journal of Business and Economic Statistics", "JBES"),
            ("Journal of Applied Econometrics", "JAE"),
            ("Econometric Theory", "ECOTH"),
        ];
        for (name, code) in cases {
            let html = format!(
                "<html><body><li><a href=\"https://example.com/a.pdf\">A Sufficiently Long Paper Title</a> R&amp;R at {name}</li></body></html>"
            );
            let blocks = rr_blocks(&html, "https://example.com", &core(), false);
            assert_eq!(blocks.first().map(|item| item.journal.as_str()), Some(code), "{name}");
        }
    }
}
