//! 強化検索エンジン（タグ AND/OR/NOT、メタデータ複合フィルタ、内容ファイル名検索、クエリ構文）。

use super::{list_enriched_assets, string, values};
use crate::Context;
use anyhow::Result;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

#[derive(Default, Debug)]
struct ParsedQuery {
    text_tokens: Vec<String>,
    tags_all: Vec<String>,
    tags_any: Vec<String>,
    tags_exclude: Vec<String>,
    categories: Vec<String>,
    asset_types: Vec<String>,
    supported_avatars: Vec<String>,
    file_query: Option<String>,
    source: Option<String>,
    booth_item_id: Option<String>,
    license_commercial: Option<bool>,
    license_modify: Option<bool>,
    has_memo: Option<bool>,
    only_unclassified: bool,
    r18_mode: Option<String>,
}

fn push_strings(dst: &mut Vec<String>, val: Option<&Value>) {
    if let Some(arr) = val.and_then(Value::as_array) {
        for item in arr {
            if let Some(s) = item.as_str() {
                let t = s.trim().to_lowercase();
                if !t.is_empty() {
                    dst.push(t);
                }
            }
        }
    }
}

fn parse_query_string(raw: &str, out: &mut ParsedQuery) {
    for token in raw.split_whitespace() {
        let lower = token.to_lowercase();
        if let Some(rest) = lower.strip_prefix("-tag:") {
            if !rest.is_empty() {
                out.tags_exclude.push(rest.to_owned());
            }
        } else if let Some(rest) = lower.strip_prefix("tag:") {
            if !rest.is_empty() {
                out.tags_all.push(rest.to_owned());
            }
        } else if let Some(rest) = lower.strip_prefix("cat:") {
            if !rest.is_empty() {
                out.categories.push(rest.to_owned());
            }
        } else if let Some(rest) = lower.strip_prefix("file:") {
            if !rest.is_empty() {
                out.file_query = Some(rest.to_owned());
            }
        } else if let Some(rest) = lower.strip_prefix("source:") {
            if !rest.is_empty() {
                out.source = Some(rest.to_owned());
            }
        } else if let Some(rest) = lower.strip_prefix("type:") {
            if !rest.is_empty() {
                out.asset_types.push(rest.to_owned());
            }
        } else {
            out.text_tokens.push(lower);
        }
    }
}

impl ParsedQuery {
    fn from_json(body: &Value) -> Self {
        let mut q = Self::default();
        if let Some(raw) = body.get("query").and_then(Value::as_str) {
            parse_query_string(raw, &mut q);
        }
        push_strings(&mut q.tags_all, body.get("tagsAll"));
        push_strings(&mut q.tags_any, body.get("tagsAny"));
        push_strings(&mut q.tags_exclude, body.get("tagsExclude"));
        push_strings(&mut q.categories, body.get("categories"));
        push_strings(&mut q.asset_types, body.get("assetTypes"));
        push_strings(&mut q.supported_avatars, body.get("supportedAvatars"));
        if let Some(s) = body.get("fileQuery").and_then(Value::as_str) {
            let t = s.trim().to_lowercase();
            if !t.is_empty() {
                q.file_query = Some(t);
            }
        }
        if let Some(s) = body.get("source").and_then(Value::as_str) {
            let t = s.trim().to_lowercase();
            if !t.is_empty() {
                q.source = Some(t);
            }
        }
        if let Some(v) = body.get("boothItemId") {
            if let Some(n) = v.as_i64() {
                q.booth_item_id = Some(n.to_string());
            } else if let Some(s) = v.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    q.booth_item_id = Some(t.to_owned());
                }
            }
        }
        q.license_commercial = body.get("licenseCommercial").and_then(Value::as_bool);
        q.license_modify = body.get("licenseModify").and_then(Value::as_bool);
        q.has_memo = body.get("hasMemo").and_then(Value::as_bool);
        q.only_unclassified = body
            .get("onlyUnclassified")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        q.r18_mode = body
            .get("r18Mode")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());
        q
    }

    fn from_query(query: &str) -> Self {
        let mut q = Self::default();
        for pair in query.split('&') {
            let Some((k, v)) = pair.split_once('=') else {
                continue;
            };
            let key = crate::percent_decode_query(k);
            let val = crate::percent_decode_query(v);
            match key.as_str() {
                "q" | "query" => parse_query_string(&val, &mut q),
                "file" | "fileQuery" => {
                    let t = val.trim().to_lowercase();
                    if !t.is_empty() {
                        q.file_query = Some(t);
                    }
                }
                "tag" => {
                    let t = val.trim().to_lowercase();
                    if !t.is_empty() {
                        q.tags_all.push(t);
                    }
                }
                "cat" | "category" => {
                    let t = val.trim().to_lowercase();
                    if !t.is_empty() {
                        q.categories.push(t);
                    }
                }
                "source" => {
                    let t = val.trim().to_lowercase();
                    if !t.is_empty() {
                        q.source = Some(t);
                    }
                }
                _ => {}
            }
        }
        q
    }
}

pub const MAX_FILE_SEARCH_DEPTH: usize = 6;

fn dir_contains_filename(dir: &Path, needle_lower: &str, depth: usize) -> bool {
    if depth > MAX_FILE_SEARCH_DEPTH {
        return false;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return false;
    };
    for entry in read.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            if dir_contains_filename(&entry.path(), needle_lower, depth + 1) {
                return true;
            }
        } else if ft.is_file() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.contains(needle_lower) {
                return true;
            }
        }
    }
    false
}

fn matches_asset(asset: &Value, q: &ParsedQuery, data_root: &Path) -> bool {
    let desc = &asset["description"];
    let id = string(&asset["id"]);
    let asset_type_lower = string(&asset["assetType"]).to_lowercase();
    let cat_lower = string(&asset["category"]).to_lowercase();
    let name_lower = string(&desc["name"]).to_lowercase();
    let creator_lower = string(&desc["creator"]).to_lowercase();
    let memo_trimmed = string(&desc["memo"]).trim();
    let tags_lower: Vec<String> = values(&desc["tags"])
        .iter()
        .filter_map(|v| v.as_str())
        .map(|s| s.to_lowercase())
        .collect();
    let avatars_lower: Vec<String> = values(&asset["supportedAvatars"])
        .iter()
        .filter_map(|v| v.as_str())
        .map(|s| s.to_lowercase())
        .collect();

    if !q.asset_types.is_empty() && !q.asset_types.contains(&asset_type_lower) {
        return false;
    }
    if !q.categories.is_empty() && !q.categories.iter().any(|c| cat_lower.contains(c)) {
        return false;
    }
    if !q.tags_all.is_empty()
        && !q
            .tags_all
            .iter()
            .all(|req| tags_lower.iter().any(|t| t == req || t.contains(req)))
    {
        return false;
    }
    if !q.tags_any.is_empty()
        && !q
            .tags_any
            .iter()
            .any(|req| tags_lower.iter().any(|t| t == req || t.contains(req)))
    {
        return false;
    }
    if !q.tags_exclude.is_empty()
        && q.tags_exclude
            .iter()
            .any(|ex| tags_lower.iter().any(|t| t == ex || t.contains(ex)))
    {
        return false;
    }
    if !q.supported_avatars.is_empty()
        && !q
            .supported_avatars
            .iter()
            .any(|av| avatars_lower.iter().any(|a| a.contains(av)))
    {
        return false;
    }
    if let Some(ref src) = q.source {
        let meta_src = string(&asset["meta"]["source"]).to_lowercase();
        let extra_src = string(&asset["extra"]["source"]).to_lowercase();
        let shop_tag = format!("shop:{src}");
        let inferred_booth = src == "booth"
            && (desc["boothItemId"].as_i64().is_some_and(|n| n > 0)
                || desc["boothItemId"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty()));
        if meta_src != *src
            && extra_src != *src
            && !tags_lower.iter().any(|t| t == &shop_tag)
            && !inferred_booth
        {
            return false;
        }
    }
    if let Some(ref bid) = q.booth_item_id {
        let found = desc["boothItemId"]
            .as_i64()
            .map(|n| n.to_string())
            .unwrap_or_default();
        if found != *bid {
            return false;
        }
    }
    if let Some(need_comm) = q.license_commercial {
        let ok = string(&asset["license"]["allow_commercial"]) == "ok";
        if ok != need_comm {
            return false;
        }
    }
    if let Some(need_mod) = q.license_modify {
        let ok = string(&asset["license"]["allow_modify"]) == "ok";
        if ok != need_mod {
            return false;
        }
    }
    if let Some(need_memo) = q.has_memo {
        let has = !memo_trimmed.is_empty();
        if has != need_memo {
            return false;
        }
    }
    if q.only_unclassified && values(&asset["missingFields"]).is_empty() {
        return false;
    }
    if let Some(ref mode) = q.r18_mode {
        let is_adult = asset["extra"]["is_adult"].as_bool().unwrap_or(false)
            || tags_lower
                .iter()
                .any(|t| t == "r18" || t == "r-18" || t == "nsfw");
        if mode == "exclude" && is_adult {
            return false;
        }
        if mode == "only" && !is_adult {
            return false;
        }
    }
    for tok in &q.text_tokens {
        let hit = name_lower.contains(tok)
            || creator_lower.contains(tok)
            || cat_lower.contains(tok)
            || tags_lower.iter().any(|t| t.contains(tok))
            || avatars_lower.iter().any(|a| a.contains(tok));
        if !hit {
            return false;
        }
    }
    if let Some(ref fq) = q.file_query {
        let dir = data_root.join(id);
        if crate::protection::check_path(data_root, &dir).is_err()
            || !dir.is_dir()
            || !dir_contains_filename(&dir, fq, 0)
        {
            return false;
        }
    }
    true
}

pub(crate) fn search_route(
    ctx: &Context,
    query: &str,
    body: Option<&Value>,
) -> Result<(u16, Value)> {
    let parsed = match body {
        Some(b) => ParsedQuery::from_json(b),
        None => ParsedQuery::from_query(query),
    };
    let all = list_enriched_assets(ctx)?;
    let data_root = ctx.library_root.join("data");
    let matched: Vec<Value> = all
        .into_iter()
        .filter(|a| matches_asset(a, &parsed, &data_root))
        .collect();
    Ok((
        200,
        json!({
            "ok": true,
            "count": matched.len(),
            "fileSearchMaxDepth": MAX_FILE_SEARCH_DEPTH,
            "items": matched
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_compound_query_syntax() {
        let mut q = ParsedQuery::default();
        parse_query_string(
            "tag:衣装 -tag:R18 file:.unitypackage cat:ドレス sailor",
            &mut q,
        );
        assert_eq!(q.tags_all, vec!["衣装"]);
        assert_eq!(q.tags_exclude, vec!["r18"]);
        assert_eq!(q.file_query.as_deref(), Some(".unitypackage"));
        assert_eq!(q.categories, vec!["ドレス"]);
        assert_eq!(q.text_tokens, vec!["sailor"]);
    }

    #[test]
    fn filters_tags_and_exclude() {
        let tmp = tempfile::tempdir().unwrap();
        let asset = json!({
            "id": "a1",
            "assetType": "AvatarWearable",
            "category": "ドレス",
            "description": { "name": "Sailor Dress", "creator": "Alice", "tags": ["衣装", "かわいい"], "memo": "" },
            "supportedAvatars": ["Shinano"],
            "missingFields": [],
            "license": { "allow_commercial": "ok", "allow_modify": "ng" },
            "extra": { "is_adult": false }
        });
        let q_ok = ParsedQuery::from_json(&json!({"query": "tag:衣装 -tag:R18 sailor"}));
        let q_ng = ParsedQuery::from_json(&json!({"query": "tag:衣装 -tag:かわいい"}));
        assert!(matches_asset(&asset, &q_ok, tmp.path()));
        assert!(!matches_asset(&asset, &q_ng, tmp.path()));
    }

    #[test]
    fn get_query_decodes_plus_as_space_and_preserves_encoded_plus() {
        let tmp = tempfile::tempdir().unwrap();
        let asset_en = json!({
            "id": "a1",
            "assetType": "AvatarWearable",
            "category": "Tops",
            "description": { "name": "Sky Hoodie", "creator": "Alice", "tags": ["Casual"], "memo": "" },
            "supportedAvatars": [],
            "missingFields": [],
            "extra": {}
        });
        let asset_ja = json!({
            "id": "a2",
            "assetType": "AvatarWearable",
            "category": "Hat",
            "description": { "name": "青い 帽子", "creator": "Bob", "tags": ["冬"], "memo": "" },
            "supportedAvatars": [],
            "missingFields": [],
            "extra": {}
        });
        let asset_plus = json!({
            "id": "a3",
            "assetType": "Tool",
            "category": "Dev",
            "description": { "name": "C++ Helper", "creator": "Carol", "tags": [], "memo": "" },
            "supportedAvatars": [],
            "missingFields": [],
            "extra": {}
        });

        // 空白を '+' で送る URLSearchParams 形式と '%20' 形式、POST がすべて一致する
        for raw_qs in [
            "q=Sky+Hoodie",
            "q=Sky%20Hoodie",
            "q=tag%3ACasual+Sky",
            "q=Sky+-tag%3ASummer",
        ] {
            let q = ParsedQuery::from_query(raw_qs);
            assert!(matches_asset(&asset_en, &q, tmp.path()), "failed for {raw_qs}");
        }
        let q_post = ParsedQuery::from_json(&json!({"query": "tag:Casual Sky"}));
        assert!(matches_asset(&asset_en, &q_post, tmp.path()));

        // 日本語の複数語（'+' 区切り）
        let q_ja_plus = ParsedQuery::from_query("q=%E9%9D%92%E3%81%84+%E5%B8%BD%E5%AD%90");
        let q_ja_pct20 = ParsedQuery::from_query("q=%E9%9D%92%E3%81%84%20%E5%B8%BD%E5%AD%90");
        assert!(matches_asset(&asset_ja, &q_ja_plus, tmp.path()));
        assert!(matches_asset(&asset_ja, &q_ja_pct20, tmp.path()));

        // 文字としての '+'（%2B）と区切りの '+' を正しく区別する
        let q_cpp = ParsedQuery::from_query("q=C%2B%2B+Helper");
        assert_eq!(q_cpp.text_tokens, vec!["c++", "helper"]);
        assert!(matches_asset(&asset_plus, &q_cpp, tmp.path()));
        assert!(!matches_asset(&asset_en, &q_cpp, tmp.path()));
    }

    #[test]
    fn type_category_and_source_queries_match_dashboard_semantics() {
        let tmp = tempfile::tempdir().unwrap();
        let assets = [
            json!({
                "id": "blue-sky",
                "assetType": "Avatar",
                "category": "",
                "description": { "name": "Blue Sky", "creator": "A", "tags": ["blue"], "boothItemId": 123456 },
                "supportedAvatars": [],
                "extra": {}
            }),
            json!({
                "id": "green-cpp",
                "assetType": "Avatar",
                "category": "",
                "description": { "name": "Green C++", "creator": "B", "tags": ["shop:github"] },
                "supportedAvatars": [],
                "extra": {}
            }),
            json!({
                "id": "red-boots",
                "assetType": "AvatarWearable",
                "category": "Boots",
                "description": { "name": "Red Boots", "creator": "C", "tags": ["red"] },
                "supportedAvatars": [],
                "extra": {}
            }),
            json!({
                "id": "blue-shirt",
                "assetType": "AvatarWearable",
                "category": "Shirt",
                "description": { "name": "Blue Shirt", "creator": "D", "tags": ["blue"] },
                "supportedAvatars": [],
                "extra": {}
            }),
        ];
        let run = |raw: &str| -> Vec<&str> {
            let q = ParsedQuery::from_json(&json!({"query": raw}));
            assets
                .iter()
                .filter(|a| matches_asset(a, &q, tmp.path()))
                .filter_map(|a| a["id"].as_str())
                .collect()
        };

        assert_eq!(run("type:avatar"), vec!["blue-sky", "green-cpp"]);
        assert_eq!(
            run("type:avatar type:avatarwearable"),
            vec!["blue-sky", "green-cpp", "red-boots", "blue-shirt"]
        );
        assert_eq!(run("cat:boots cat:shirt"), vec!["red-boots", "blue-shirt"]);
        assert_eq!(run("source:github"), vec!["green-cpp"]);
        assert_eq!(run("source:booth"), vec!["blue-sky"]);
        assert_eq!(run("tag:blue Sky"), vec!["blue-sky"]);
        assert_eq!(run("C++"), vec!["green-cpp"]);
        assert_eq!(run("tag:blue -tag:red"), vec!["blue-sky", "blue-shirt"]);
    }

    #[test]
    fn file_search_ignores_empty_directory_names_and_enforces_depth_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let data_root = tmp.path();

        // 1) 空フォルダー folderonly.fbx には一致しない
        fs::create_dir_all(data_root.join("dir-only").join("folderonly.fbx")).unwrap();

        // 2) 深さ 6 の実ファイルには一致する（直下=深さ 0 → d1..d6 の 6 階層下にファイル）
        let d6 = data_root
            .join("depth-6")
            .join("d1")
            .join("d2")
            .join("d3")
            .join("d4")
            .join("d5")
            .join("d6");
        fs::create_dir_all(&d6).unwrap();
        fs::write(d6.join("target.fbx"), b"ok").unwrap();

        // 3) 深さ 7 の実ファイルは上限超過のため一致しない
        let d7 = data_root
            .join("depth-7")
            .join("d1")
            .join("d2")
            .join("d3")
            .join("d4")
            .join("d5")
            .join("d6")
            .join("d7");
        fs::create_dir_all(&d7).unwrap();
        fs::write(d7.join("target.fbx"), b"too deep").unwrap();

        let mk = |id: &str| {
            json!({
                "id": id,
                "assetType": "AvatarWearable",
                "category": "Tops",
                "description": { "name": id, "creator": "A", "tags": [] },
                "supportedAvatars": [],
                "extra": {}
            })
        };

        let q_folder = ParsedQuery::from_json(&json!({"query": "file:folderonly.fbx"}));
        assert!(
            !matches_asset(&mk("dir-only"), &q_folder, data_root),
            "empty directory name must not match file: query"
        );

        let q_target = ParsedQuery::from_json(&json!({"query": "file:target.fbx"}));
        assert!(
            matches_asset(&mk("depth-6"), &q_target, data_root),
            "file at depth 6 must match file: query"
        );
        assert!(
            !matches_asset(&mk("depth-7"), &q_target, data_root),
            "file at depth 7 must not match beyond MAX_FILE_SEARCH_DEPTH"
        );
    }
}
