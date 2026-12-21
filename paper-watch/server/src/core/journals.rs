use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy)]
pub struct JournalDef {
    pub code: &'static str,
    pub name: &'static str,
    pub field: &'static str,
    pub aliases: &'static [&'static str],
    /// Non-empty = synced from CrossRef by ISSN; empty = synced from phds.io.
    pub issn: &'static str,
}

pub static CORE_JOURNALS: &[JournalDef] = &[
    JournalDef { code: "JF", name: "Journal of Finance", field: "Finance", aliases: &["The Journal of Finance", "Journal of Finance (JF)"], issn: "" },
    JournalDef { code: "JFE", name: "Journal of Financial Economics", field: "Finance", aliases: &[], issn: "" },
    JournalDef { code: "RFS", name: "Review of Financial Studies", field: "Finance", aliases: &["The Review of Financial Studies"], issn: "" },
    JournalDef { code: "RF", name: "Review of Finance", field: "Finance", aliases: &[], issn: "" },
    JournalDef { code: "JFQA", name: "Journal of Financial and Quantitative Analysis", field: "Finance", aliases: &[], issn: "" },
    JournalDef { code: "MS", name: "Management Science", field: "Finance & Management", aliases: &[], issn: "" },
    JournalDef { code: "AER", name: "American Economic Review", field: "Economics", aliases: &["The American Economic Review"], issn: "" },
    JournalDef { code: "ECTA", name: "Econometrica", field: "Economics", aliases: &[], issn: "" },
    JournalDef { code: "JPE", name: "Journal of Political Economy", field: "Economics", aliases: &[], issn: "" },
    JournalDef { code: "QJE", name: "Quarterly Journal of Economics", field: "Economics", aliases: &["The Quarterly Journal of Economics"], issn: "" },
    JournalDef { code: "RESTUD", name: "Review of Economic Studies", field: "Economics", aliases: &["The Review of Economic Studies", "ReStud", "Review of Economic Studies (RESTUD)"], issn: "" },
    JournalDef { code: "TAR", name: "The Accounting Review", field: "Accounting", aliases: &["Accounting Review"], issn: "" },
    JournalDef { code: "JAR", name: "Journal of Accounting Research", field: "Accounting", aliases: &[], issn: "" },
    JournalDef { code: "JOAE", name: "Journal of Accounting and Economics", field: "Accounting", aliases: &[], issn: "" },
    JournalDef { code: "CAR", name: "Contemporary Accounting Research", field: "Accounting", aliases: &[], issn: "" },
    JournalDef { code: "AOSTAT", name: "Accounting, Organizations and Society", field: "Accounting", aliases: &["Accounting Organizations and Society"], issn: "" },
    JournalDef { code: "RAST", name: "Review of Accounting Studies", field: "Accounting", aliases: &[], issn: "" },
    JournalDef { code: "AMJ", name: "Academy of Management Journal", field: "Management", aliases: &[], issn: "" },
    JournalDef { code: "AMR", name: "Academy of Management Review", field: "Management", aliases: &[], issn: "" },
    JournalDef { code: "ASQ", name: "Administrative Science Quarterly", field: "Management", aliases: &[], issn: "" },
    JournalDef { code: "OS", name: "Organization Science", field: "Management", aliases: &[], issn: "" },
    JournalDef { code: "SMJ", name: "Strategic Management Journal", field: "Management", aliases: &[], issn: "" },
    JournalDef { code: "JASA", name: "Journal of the American Statistical Association", field: "Statistics", aliases: &["JASA", "Journal of the American Statistical Association (JASA)"], issn: "0162-1459" },
    JournalDef { code: "AOS", name: "Annals of Statistics", field: "Statistics", aliases: &["The Annals of Statistics", "AoS"], issn: "0090-5364" },
    JournalDef { code: "BIOMK", name: "Biometrika", field: "Statistics", aliases: &[], issn: "0006-3444" },
    JournalDef { code: "JRSSB", name: "Journal of the Royal Statistical Society: Series B", field: "Statistics", aliases: &["Journal of the Royal Statistical Society Series B: Statistical Methodology", "Journal of the Royal Statistical Society. Series B, Statistical methodology", "Journal of the Royal Statistical Society. Series B (Statistical Methodology)", "The Journal of the Royal Statistical Society. Series B, Statistical methodology", "JRSS-B"], issn: "1369-7412" },
    JournalDef { code: "BIOM", name: "Biometrics", field: "Statistics", aliases: &[], issn: "0006-341X" },
    JournalDef { code: "SINICA", name: "Statistica Sinica", field: "Statistics", aliases: &[], issn: "1017-0405" },
    JournalDef { code: "SJS", name: "Scandinavian Journal of Statistics", field: "Statistics", aliases: &[], issn: "0303-6898" },
    JournalDef { code: "BERNOULLI", name: "Bernoulli", field: "Statistics", aliases: &[], issn: "1350-7265" },
    JournalDef { code: "JECO", name: "Journal of Econometrics", field: "Econometrics", aliases: &[], issn: "0304-4076" },
    JournalDef { code: "JBES", name: "Journal of Business & Economic Statistics", field: "Econometrics", aliases: &["Journal of Business and Economic Statistics", "JBES"], issn: "0735-0015" },
    JournalDef { code: "JAE", name: "Journal of Applied Econometrics", field: "Econometrics", aliases: &[], issn: "0883-7252" },
    JournalDef { code: "ECOTH", name: "Econometric Theory", field: "Econometrics", aliases: &[], issn: "0266-4666" },
];

pub fn journal_issn(code: &str) -> &'static str {
    CORE_JOURNALS
        .iter()
        .find(|def| def.code.eq_ignore_ascii_case(code))
        .map(|def| def.issn)
        .unwrap_or("")
}

fn normalized_label(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase()
}

static LABEL_TO_CODE: Lazy<HashMap<String, String>> = Lazy::new(|| {
    let mut map = HashMap::new();
    for def in CORE_JOURNALS {
        map.entry(normalized_label(def.code)).or_insert_with(|| def.code.to_string());
        map.entry(normalized_label(def.name)).or_insert_with(|| def.code.to_string());
        for alias in def.aliases {
            map.entry(normalized_label(alias)).or_insert_with(|| def.code.to_string());
        }
    }
    map
});

pub fn canonical_code(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(code) = LABEL_TO_CODE.get(&normalized_label(trimmed)) {
        return code.clone();
    }
    trimmed.to_string()
}

pub fn journal_name(code: &str) -> String {
    CORE_JOURNALS
        .iter()
        .find(|def| def.code.eq_ignore_ascii_case(code))
        .map(|def| def.name.to_string())
        .unwrap_or_else(|| code.to_string())
}

pub fn journal_field(code: &str) -> String {
    CORE_JOURNALS
        .iter()
        .find(|def| def.code.eq_ignore_ascii_case(code))
        .map(|def| def.field.to_string())
        .unwrap_or_else(|| "Extended".to_string())
}

pub fn is_core(code: &str) -> bool {
    CORE_JOURNALS
        .iter()
        .any(|def| def.code.eq_ignore_ascii_case(code))
}

fn escaped_char_pattern(word: &str) -> String {
    word.chars()
        .map(|ch| regex::escape(&ch.to_string()))
        .collect::<Vec<_>>()
        .join(r"\s*")
}

fn phrase_pattern(phrase: &str) -> String {
    let words = phrase.split_whitespace().collect::<Vec<_>>();
    let mut out = String::new();
    for (index, word) in words.iter().enumerate() {
        if index > 0 {
            out.push_str(r"\s*");
        }
        if word.eq_ignore_ascii_case("and") {
            out.push_str("(?:and|&)");
        } else {
            out.push_str(&escaped_char_pattern(word));
        }
    }
    out
}

#[derive(Debug)]
struct Entry {
    code: String,
    name: String,
    pattern: Regex,
}

#[derive(Debug)]
pub struct JournalMatcher {
    entries: Vec<Entry>,
}

impl JournalMatcher {
    pub fn core() -> Self {
        let rows = CORE_JOURNALS
            .iter()
            .map(|def| {
                (
                    def.code.to_string(),
                    def.name.to_string(),
                    def.aliases.iter().map(|alias| alias.to_string()).collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>();
        Self::from_rows(&rows)
    }

    pub fn from_rows(rows: &[(String, String, Vec<String>)]) -> Self {
        let mut entries = Vec::new();
        for (code, name, aliases) in rows {
            let code = code.trim();
            if code.is_empty() || code.eq_ignore_ascii_case("unspecified") {
                continue;
            }
            let mut phrases = Vec::new();
            if !name.trim().is_empty() {
                phrases.push(name.trim().to_string());
            }
            phrases.push(code.to_string());
            for alias in aliases {
                if !alias.trim().is_empty() {
                    phrases.push(alias.trim().to_string());
                }
            }
            phrases.sort();
            phrases.dedup();
            let alternatives = phrases
                .iter()
                .map(|phrase| phrase_pattern(phrase))
                .collect::<Vec<_>>()
                .join("|");
            let pattern = format!(r"(?i)\b(?:{alternatives})\b");
            if let Ok(regex) = Regex::new(&pattern) {
                entries.push(Entry {
                    code: code.to_string(),
                    name: name.clone(),
                    pattern: regex,
                });
            }
        }
        Self { entries }
    }

    pub fn find(&self, text: &str) -> Option<(usize, usize, String)> {
        let mut best: Option<(usize, usize, String)> = None;
        for entry in &self.entries {
            for found in entry.pattern.find_iter(text) {
                let candidate = (found.start(), found.end(), entry.code.clone());
                best = match best {
                    None => Some(candidate),
                    Some(current) => {
                        let current_len = current.1 - current.0;
                        let candidate_len = candidate.1 - candidate.0;
                        if candidate.0 < current.0
                            || (candidate.0 == current.0 && candidate_len > current_len)
                        {
                            Some(candidate)
                        } else {
                            Some(current)
                        }
                    }
                };
            }
        }
        best
    }

    pub fn find_last(&self, text: &str) -> Option<(usize, usize, String)> {
        let mut best: Option<(usize, usize, String)> = None;
        for entry in &self.entries {
            if let Some(found) = entry.pattern.find_iter(text).last() {
                let candidate = (found.start(), found.end(), entry.code.clone());
                best = match best {
                    None => Some(candidate),
                    Some(current) => {
                        if candidate.1 > current.1 {
                            Some(candidate)
                        } else {
                            Some(current)
                        }
                    }
                };
            }
        }
        best
    }

    pub fn is_journal_title(&self, title: &str) -> bool {
        let key = normalized_label(title);
        self.entries
            .iter()
            .any(|entry| normalized_label(&entry.name) == key || normalized_label(&entry.code) == key)
    }

    pub fn name_for(&self, code: &str) -> String {
        self.entries
            .iter()
            .find(|entry| entry.code.eq_ignore_ascii_case(code))
            .map(|entry| entry.name.clone())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| journal_name(code))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_names_and_aliases_to_codes() {
        assert_eq!(canonical_code("Journal of Finance"), "JF");
        assert_eq!(canonical_code("ReStud"), "RESTUD");
        assert_eq!(canonical_code("The Accounting Review"), "TAR");
        assert_eq!(canonical_code("JPE Micro"), "JPE Micro");
    }

    #[test]
    fn maps_statistics_and_econometrics_journals() {
        assert_eq!(canonical_code("Journal of the American Statistical Association"), "JASA");
        assert_eq!(canonical_code("Annals of Statistics"), "AOS");
        assert_eq!(canonical_code("Biometrika"), "BIOMK");
        assert_eq!(canonical_code("Journal of the Royal Statistical Society: Series B"), "JRSSB");
        assert_eq!(canonical_code("Biometrics"), "BIOM");
        assert_eq!(canonical_code("Statistica Sinica"), "SINICA");
        assert_eq!(canonical_code("Scandinavian Journal of Statistics"), "SJS");
        assert_eq!(canonical_code("Bernoulli"), "BERNOULLI");
        assert_eq!(canonical_code("Journal of Econometrics"), "JECO");
        assert_eq!(canonical_code("Journal of Business & Economic Statistics"), "JBES");
        assert_eq!(canonical_code("Journal of Applied Econometrics"), "JAE");
        assert_eq!(canonical_code("Econometric Theory"), "ECOTH");
        assert_eq!(canonical_code("Journal of Accounting and Economics"), "JOAE");
        assert_eq!(canonical_code("Accounting, Organizations and Society"), "AOSTAT");
        assert_eq!(journal_issn("JASA"), "0162-1459");
        assert_eq!(journal_issn("JF"), "");
        assert_eq!(journal_field("JASA"), "Statistics");
        assert_eq!(journal_field("JECO"), "Econometrics");
    }

    #[test]
    fn matcher_finds_all_core_journals() {
        let matcher = JournalMatcher::core();
        let cases = [
            ("Revise and Resubmit at the Journal of Finance", "JF"),
            ("R&R, Review of Financial Studies", "RFS"),
            ("R&R at The Quarterly Journal of Economics", "QJE"),
            ("revise and resubmit - Review of Economic Studies", "RESTUD"),
            ("R&R at Contemporary Accounting Research", "CAR"),
            ("R&R, Accounting, Organizations and Society", "AOSTAT"),
            ("R&R at Journal of Applied Econometrics", "JAE"),
            ("R&R at Academy of Management Journal", "AMJ"),
            ("R&R at Organization Science", "OS"),
            ("R&R at Strategic Management Journal", "SMJ"),
            ("R&R at Management Science", "MS"),
        ];
        for (text, code) in cases {
            assert_eq!(matcher.find(text).map(|item| item.2), Some(code.to_string()), "{text}");
        }
    }

    #[test]
    fn matcher_tolerates_spaced_pdf_letters() {
        let matcher = JournalMatcher::core();
        let text = "R&R at J o u r n a l  o f  F i n a n c e";
        assert_eq!(matcher.find(text).map(|item| item.2), Some("JF".to_string()));
    }

    #[test]
    fn matcher_prefers_longer_name_at_same_position() {
        let matcher = JournalMatcher::core();
        let found = matcher.find("R&R at Review of Finance").unwrap();
        assert_eq!(found.2, "RF");
    }
}
