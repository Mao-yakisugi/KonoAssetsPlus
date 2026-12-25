use super::{Context, Result, Value, compat, json, load_groups, load_rules, string, values};
use crate::{config, protection::check_path, store};
use std::{cmp::Reverse, collections::HashSet, fs, path::Path};

#[derive(Default)]
struct Hints {
    names: String,
    extensions: HashSet<String>,
}

fn hints(root: &Path, id: &str) -> Result<Hints> {
    let mut result = Hints::default();
    if id.is_empty() || id.contains(['/', '\\', ':']) || matches!(id, "." | "..") {
        return Ok(result);
    }
    let folder = root.join("data").join(id);
    check_path(root, &folder)?;
    if !folder.is_dir() {
        return Ok(result);
    }
    let mut dirs = vec![folder];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.ends_with(":Zone.Identifier") || check_path(&dir, &path).is_err() {
                continue;
            }
            let ty = entry.file_type()?;
            if ty.is_dir() {
                dirs.push(path)
            } else if ty.is_file() {
                if !result.names.is_empty() {
                    result.names.push(' ')
                }
                result.names.push_str(&name.to_lowercase());
                if let Some(ext) = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .filter(|e| !e.is_empty())
                {
                    result.extensions.insert(format!(".{}", ext.to_lowercase()));
                }
            }
        }
    }
    Ok(result)
}

struct Hit<'a> {
    category: &'a str,
    group: &'a str,
    score: usize,
    name_hit: bool,
    reasons: Vec<String>,
}

fn score<'a>(rule: &'a Value, name: &str, context: &[String], files: &Hints) -> Option<Hit<'a>> {
    let category = string(&rule["category"]).trim();
    if category.is_empty() {
        return None;
    }
    let group = match string(&rule["group"]) {
        "" => category.split('・').next().unwrap_or(category),
        g => g,
    };
    let mut hit = Hit {
        category,
        group,
        score: 0,
        name_hit: false,
        reasons: vec![],
    };
    for kw in values(&rule["keywords"]).iter().map(string) {
        let (weight, reason) = if compat::matches(kw, name, false) {
            hit.name_hit = true;
            (3, "名前")
        } else if context.iter().any(|s| compat::matches(kw, s, false)) {
            (2, "タグ/メモ")
        } else if compat::matches(kw, &files.names, false) {
            (1, "ファイル")
        } else {
            continue;
        };
        hit.score += weight;
        hit.reasons.push(format!("{reason}:{kw}"));
    }
    for ext in values(&rule["extensions"]) {
        let ext = string(ext).to_lowercase();
        if files.extensions.contains(&ext) {
            hit.score += 2;
            hit.reasons.push(format!("拡張子:{ext}"));
        }
    }
    hit.reasons.truncate(4);
    (hit.score > 0).then_some(hit)
}

pub(crate) fn suggest_import(
    asset: &Value,
    rules: &[Value],
    known: &[&str],
    groups: &[Value],
) -> Value {
    suggest(asset, &Hints::default(), rules, known, groups)
}

fn suggest(
    asset: &Value,
    files: &Hints,
    rules: &[Value],
    known: &[&str],
    groups: &[Value],
) -> Value {
    let desc = &asset["description"];
    let name = string(&desc["name"]);
    let lower = name.to_lowercase();
    let tags = values(&desc["tags"])
        .iter()
        .map(string)
        .collect::<Vec<_>>()
        .join(" ");
    let memo = string(&desc["memo"]);
    let category = string(&asset["category"]).trim();
    let context = [
        tags.to_lowercase(),
        memo.to_lowercase(),
        category.to_lowercase(),
    ];
    let hits: Vec<_> = rules
        .iter()
        .filter_map(|r| score(r, &lower, &context, files))
        .collect();
    let specific: HashSet<_> = hits
        .iter()
        .filter(|h| h.category.contains('・'))
        .map(|h| h.group)
        .collect();
    let filtered: Vec<_> = hits
        .iter()
        .filter(|h| {
            h.category.contains('・') || h.category != h.group || !specific.contains(h.group)
        })
        .collect();
    let chain: Vec<_> = filtered.iter().map(|h| h.category).collect();
    let best = filtered.iter().min_by_key(|h| {
        (
            !(h.name_hit && matches!(h.group, "衣装" | "髪型" | "アクセサリー")),
            Reverse(h.score),
            !h.category.contains('・'),
        )
    });
    let primary = best.map_or("", |h| h.category);
    let mut reasons = vec![];
    for reason in hits.iter().take(4).flat_map(|h| &h.reasons) {
        if !reasons.contains(&reason) {
            reasons.push(reason)
        }
    }
    reasons.truncate(6);
    let blob = format!("{name} {tags} {memo}").to_lowercase();
    let mut result = compat::resolve(&blob, known, primary, &chain, groups);
    let kind = string(&asset["assetType"]);
    let Value::Object(summary) = json!({
        "assetId":asset["id"],"assetType":kind,"name":name,"creator":desc.get("creator").cloned().unwrap_or(json!("")),
        "currentCategory":category,"suggestedCategory":primary,"genreChain":chain,
        "score":best.map_or(0,|h|h.score),"matchedReasons":reasons,
        "canApply":matches!(kind,"AvatarWearable"|"WorldObject"|"OtherAsset"),
    }) else {
        unreachable!()
    };
    if let Some(obj) = result.as_object_mut() {
        obj.extend(summary);
    }
    result
}

pub(super) fn preview(ctx: &Context, only_unclassified: bool) -> Result<Value> {
    let plugin = config::plugin(&ctx.config);
    let rules = load_rules(&plugin)?;
    let groups = load_groups(&plugin)?;
    let all = store::list_all_assets(&ctx.library_root)?;
    let known: Vec<_> = all
        .iter()
        .filter(|a| a["assetType"] == "Avatar")
        .map(|a| string(&a["description"]["name"]).trim())
        .collect();
    let mut items = vec![];
    for asset in &all {
        if asset["assetType"] == "Avatar"
            || (only_unclassified && !string(&asset["category"]).trim().is_empty())
        {
            continue;
        }
        let files = hints(&ctx.library_root, string(&asset["id"]))?;
        items.push(suggest(asset, &files, &rules, &known, &groups));
    }
    let cats: Vec<_> = rules
        .iter()
        .map(|r| string(&r["category"]))
        .filter(|s| !s.is_empty())
        .collect();
    let count = items
        .iter()
        .filter(|i| i["suggestedCategory"] != "")
        .count();
    Ok(
        json!({"totalEvaluated":items.len(),"matchedCount":count,"availableCategories":cats,"items":items}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn category_specificity_and_priority() {
        let rules = json!([{"category":"衣装","keywords":["服"]},{"category":"衣装・靴","keywords":["靴"]},
            {"category":"素材","keywords":["画像","背景","模様"]}]);
        let asset = json!({"assetType":"AvatarWearable","description":{"name":"服 靴","memo":"画像 背景 模様"}});
        let result = suggest(&asset, &Hints::default(), values(&rules), &[], &[]);
        assert_eq!(result["genreChain"], json!(["衣装・靴", "素材"]));
        assert_eq!(result["suggestedCategory"], "衣装・靴");
    }
}
