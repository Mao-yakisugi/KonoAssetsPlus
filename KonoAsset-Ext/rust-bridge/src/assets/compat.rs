use super::{Value, clean, defaults::*, flag, json, string, values};
use std::collections::{HashMap, HashSet};

// Python の前後の [a-z0-9] 否定。日本語や _ は英数字の境界として扱う。
pub(super) fn matches(word: &str, text: &str, alias: bool) -> bool {
    let w = if alias { word.trim() } else { word }.to_lowercase();
    if w.is_empty() || (alias && w.chars().count() < 2) {
        return false;
    }
    let bounded = w.bytes().any(|b| b.is_ascii_alphanumeric())
        && w.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b' ' || (alias && matches!(b, b'-' | b'_')));
    if !bounded {
        return text.contains(&w);
    }
    text.match_indices(&w).any(|(i, _)| {
        !i.checked_sub(1)
            .and_then(|j| text.as_bytes().get(j))
            .is_some_and(u8::is_ascii_alphanumeric)
            && !text
                .as_bytes()
                .get(i + w.len())
                .is_some_and(u8::is_ascii_alphanumeric)
    })
}

fn add_unique(out: &mut Vec<String>, seen: &mut HashSet<String>, name: &str) {
    if !name.is_empty() && seen.insert(name.to_lowercase()) {
        out.push(name.to_owned())
    }
}

pub(super) fn suggested(name: &str, groups: &[Value]) -> Vec<String> {
    let name = name.trim();
    if name.is_empty() {
        return vec![];
    }
    let lower = name.to_lowercase();
    let mut out = vec![name.to_owned()];
    let mut seen = HashSet::from([lower.clone()]);
    for group in groups {
        let members = values(&group["members"]);
        if !flag(group, "autoExpand", true)
            || !members.iter().any(|m| {
                std::iter::once(&m["name"])
                    .chain(values(&m["aliases"]))
                    .map(string)
                    .any(|al| matches(al, &lower, true) || al.to_lowercase() == lower)
            })
        {
            continue;
        }
        for v in std::iter::once(&group["name"])
            .chain(values(&group["groupAliases"]))
            .chain(members.iter().map(|m| &m["name"]))
        {
            add_unique(&mut out, &mut seen, string(v).trim());
        }
    }
    out
}

pub(super) fn compatible(all: Vec<Value>, id: &str, include: bool) -> Option<Value> {
    let target = all.iter().find(|a| a["id"] == id)?;
    let saved = target["extra"]["avatar_compat_tags"].clone();
    let suggested = Value::from(values(&target["suggestedCompatTags"]).to_vec());
    let name = string(&target["description"]["name"]).to_owned();
    let tags = if !values(&saved).is_empty() {
        clean(&saved)
    } else if !values(&suggested).is_empty() {
        clean(&suggested)
    } else {
        clean(&json!([name]))
    };
    let lower: Vec<_> = tags.iter().map(|s| s.to_lowercase()).collect();
    let mut items = vec![];
    let mut direct = 0;
    for asset in all {
        if asset["id"] == id || asset["assetType"] == "Avatar" {
            continue;
        }
        let manual = flag(&asset["extra"], "manual_fit", false);
        let haystack: Vec<_> = values(&asset["supportedAvatars"])
            .iter()
            .chain(values(&asset["description"]["tags"]))
            .map(|v| string(v).to_lowercase())
            .collect();
        let title = string(&asset["description"]["name"]).to_lowercase();
        let mut matched: Vec<_> = tags
            .iter()
            .zip(&lower)
            .filter_map(|(raw, s)| {
                (haystack.iter().any(|h| h.contains(s)) || matches(raw, &title, true))
                    .then_some(raw.as_str())
            })
            .collect();
        let kind = if !matched.is_empty() {
            direct += 1;
            if manual {
                "direct_and_manual"
            } else {
                "direct"
            }
        } else if manual && include {
            matched.push("手動フィット");
            "manual_fit_only"
        } else {
            continue;
        };
        let mut item = json!({"matchType":kind,"matchedBy":matched,"isManualFit":manual});
        item["asset"] = asset;
        items.push(item);
    }
    Some(
        json!({"avatarId":id,"avatarName":name,"savedCompatTags":saved,"suggestedCompatTags":suggested,
        "queryTags":tags,"includeManualFit":include,"totalCount":items.len(),"directCount":direct,
        "manualFitOnlyCount":items.len()-direct,"items":items}),
    )
}

fn scope(cat: &str, chain: &[&str], text: &str) -> (&'static str, &'static str) {
    let outfit = |s: &str| {
        BODY_SHARED_PREFIXES
            .iter()
            .any(|prefix| s.starts_with(prefix))
    };
    if HEAD_ONLY_CATEGORIES.contains(&cat) {
        (
            "head_only",
            "顔・頭専用パーツのため個別アバター限定（共通素体へ展開しません）",
        )
    } else if outfit(cat) {
        (
            "body_shared",
            "体パーツ（衣装系）のため共通素体グループへ自動展開",
        )
    } else if HEAD_ONLY_KEYWORDS.iter().any(|k| matches(k, text, true)) {
        (
            "head_only",
            "表情・顔/頭向けパーツのため個別アバター限定（共通素体へ展開しません）",
        )
    } else if HEAD_ADJUST_CATEGORIES.contains(&cat)
        || (cat.starts_with("アクセサリー")
            && HEAD_ADJUST_KEYWORDS.iter().any(|k| matches(k, text, true)))
    {
        (
            "head_adjust",
            "帽子・頭周辺アクセは共通素体でも首/頭の位置調整が必要なため自動展開を保留",
        )
    } else if cat == "アクセサリー" || chain.iter().any(|s| outfit(s)) {
        (
            "body_shared",
            "体向けパーツのため共通素体グループへ自動展開",
        )
    } else {
        (
            "generic",
            "アバター非依存・または個別限定カテゴリのため共通素体展開なし",
        )
    }
}

pub(super) fn resolve(
    text: &str,
    known: &[&str],
    cat: &str,
    chain: &[&str],
    groups: &[Value],
) -> Value {
    let (scope, note) = scope(cat, chain, text);
    let mut detected = vec![];
    let mut seen = HashSet::new();
    for &av in known.iter().chain(COMMON_VRCHAT_AVATARS) {
        let av = av.trim();
        if av.chars().count() >= 2 && text.contains(&av.to_lowercase()) {
            add_unique(&mut detected, &mut seen, av);
        }
    }
    let mut direct = vec![];
    let mut canon = HashMap::new();
    let mut unique = HashSet::new();
    let mut matched = vec![];
    let mut names = HashSet::new();
    for group in groups {
        let name = string(&group["name"]).trim();
        let mut hit = values(&group["groupAliases"])
            .iter()
            .any(|v| matches(string(v), text, true));
        for member in values(&group["members"]) {
            let member_name = string(&member["name"]).trim();
            let aliases = values(&member["aliases"]);
            let mut found = false;
            for alias in if aliases.is_empty() {
                std::slice::from_ref(&member["name"])
            } else {
                aliases
            } {
                let alias = string(alias);
                let lower = alias.to_lowercase();
                found |= seen.contains(&lower) || matches(alias, text, true);
                canon.insert(lower, member_name);
            }
            if found && !name.is_empty() {
                add_unique(&mut direct, &mut unique, member_name);
                hit = true;
            }
        }
        if hit && !name.is_empty() && names.insert(name) {
            matched.push(group)
        }
    }
    for av in &detected {
        add_unique(
            &mut direct,
            &mut unique,
            canon.get(&av.to_lowercase()).copied().unwrap_or(av),
        );
    }
    let mut siblings = vec![];
    let mut tags = vec![];
    let mut cautions = vec![];
    let mut expanded = vec![];
    let mut matched_names = vec![];
    for group in matched {
        let name = string(&group["name"]);
        matched_names.push(name);
        let caution = string(&group["caution"]).trim();
        if !caution.is_empty() {
            cautions.push(format!("{name}: {caution}"))
        }
        if scope == "body_shared" && flag(group, "autoExpand", true) {
            expanded.push(name);
            tags.push(format!("素体:{name}"));
            for m in values(&group["members"]) {
                add_unique(&mut siblings, &mut unique, string(&m["name"]).trim());
            }
        }
    }
    if !siblings.is_empty() {
        tags.extend(direct.iter().map(|av| format!("元対応:{av}")))
    }
    let mut notes = vec![note.to_owned()];
    if !expanded.is_empty() {
        notes.push(format!("展開素体: {}", expanded.join(", ")))
    }
    notes.extend(cautions.iter().cloned());
    json!({"detectedAvatars":direct,"sharedBodyAvatars":siblings,
        "effectiveAvatars":direct.iter().chain(&siblings).collect::<Vec<_>>(),
        "sharedBodyGroups":matched_names,"expandedBodyGroups":expanded,"sharedBodyTags":tags,
        "compatibilityScope":scope,"compatibilityNote":notes.join(" / "),"cautions":cautions})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ascii_boundaries_and_head_scope() {
        assert!(!matches("hat", "vrchat", false));
        assert!(matches("Hat", "衣装_hat", false));
        assert!(!matches("a", "a", true));
        let groups =
            json!([{"name":"Group","members":[{"name":"Foo","aliases":["ff"]},{"name":"Bar"}]}]);
        let check = |cat| resolve("ff", &[], cat, &[], values(&groups));
        assert_eq!(
            check("衣装・靴")["sharedBodyTags"],
            json!(["素体:Group", "元対応:Foo"])
        );
        assert_eq!(check("髪型")["effectiveAvatars"], json!(["Foo"]));
    }
}
