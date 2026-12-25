//! KAPB 共有コードの変換。URL はメタデータとして扱い、外部と通信しない。
use super::{array, clip, flag, s};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::{
    Compression,
    read::{DeflateDecoder, GzDecoder, ZlibDecoder},
    write::DeflateEncoder,
};
use regex::Regex;
use serde_json::{Value, json};
use std::{collections::HashSet, io::Read, sync::LazyLock};

const MAX_ITEMS: usize = 500;
const MAX_TOKEN: usize = 256 * 1024;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_NAME: &str = "共有ボックス";
static BOOTH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)https?://(?:[a-z0-9-]+\.)?booth\.pm/(?:[a-z-]+/)?items/([0-9]+)[^\s)\]】」>"']*"#,
    )
    .expect("static BOOTH regex must compile")
});
static CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"KAPB[0-9]*:([A-Za-z0-9_-]{8,})").expect("static CODE regex must compile")
});

pub(super) fn scrub(text: &str) -> String {
    static WIN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"[a-zA-Z]:\\[^\s"'<>|]+"#).expect("static WIN regex must compile")
    });
    static UNIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?:^|\s)/(?:Users|home|mnt|var|tmp|opt)/[^\s"'<>|]+"#)
            .expect("static UNIX regex must compile")
    });
    static FILE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\b[^\s/\\:"']*?\.(?:psd|psb|clip|fbx|blend|unitypackage|zip|7z|rar|png|jpg|jpeg|webp|tga|wav|mp3|ogg)\b"#)
            .expect("static FILE regex must compile")
    });
    let cleaned = WIN.replace_all(text, "[local-path-redacted]");
    let cleaned = UNIX.replace_all(&cleaned, " [local-path-redacted]");
    FILE.replace_all(&cleaned, "[file-redacted]").into_owned()
}

fn first<'a>(v: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .map(|&k| s(&v[k]))
        .find(|x| !x.is_empty())
        .unwrap_or_default()
}
pub(super) fn url(raw: &str) -> String {
    let raw = raw.trim();
    if raw.split_once("://").is_some_and(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
    }) {
        clip(raw, 512)
    } else {
        String::new()
    }
}
pub(super) fn canonical(id: i64) -> String {
    format!("https://booth.pm/ja/items/{id}")
}
pub(super) fn booth_id(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| s(v).trim().parse().ok())
        .filter(|&id| id > 0)
}
fn strings(raw: &Value, keys: &[&str]) -> Vec<String> {
    let mut seen = HashSet::new();
    keys.iter()
        .find_map(|&k| raw.get(k))
        .map(array)
        .unwrap_or_default()
        .iter()
        .map(|v| clip(s(v), 64))
        .filter(|x| !x.is_empty() && seen.insert(x.clone()))
        .take(40)
        .collect()
}
fn item(v: &Value) -> Option<Value> {
    let mut link = if v.is_object() {
        url(first(v, &["boothUrl", "booth_url", "url", "u"]))
    } else {
        BOOTH
            .find(s(v))
            .map(|m| url(m.as_str()))
            .unwrap_or_default()
    };
    let id = if v.is_object() {
        ["boothItemId", "booth_id", "b"]
            .iter()
            .find_map(|&key| booth_id(&v[key]))
    } else {
        booth_id(v)
    }
    .or_else(|| BOOTH.captures(&link)?[1].parse().ok());
    let mut name = clip(first(v, &["name", "title", "n"]), 120);
    if let Some(id) = id {
        if name.is_empty() {
            name = format!("BOOTH #{id}");
        }
        if link.is_empty() {
            link = canonical(id);
        }
    }
    if name.is_empty() {
        name = clip(&link, 80);
    }
    if name.is_empty() {
        return None;
    }
    Some(json!({"name":name,"boothItemId":id,"boothUrl":link,
        "creator":clip(first(v,&["creator","author","c"]),80),
        "assetType":clip(first(v,&["assetType","type","t"]),40),
        "category":clip(first(v,&["category","k"]),60),
        "tags":strings(v,&["tags","g"]),"supportedAvatars":strings(v,&["supportedAvatars","avatars","v"]),
        "memo":scrub(&clip(first(v,&["memo","m"]),500))}))
}

pub(super) fn encode(meta: &Value, items: &[Value], compact: bool) -> Result<String> {
    let mut wire = json!({"n":meta["name"]});
    if !s(&meta["icon"]).is_empty() {
        wire["i"] = meta["icon"].clone();
    }
    let mut ids = Vec::new();
    let mut entries = Vec::new();
    for it in items.iter().take(MAX_ITEMS).filter_map(item) {
        let mut entry = json!({});
        let id = booth_id(&it["boothItemId"]);
        if let Some(id) = id {
            if compact {
                if !ids.contains(&id) {
                    ids.push(id);
                }
                continue;
            }
            entry["b"] = json!(id);
        }
        if id.is_none_or(|i| it["name"] != format!("BOOTH #{i}")) {
            entry["n"] = it["name"].clone();
        }
        if !s(&it["creator"]).is_empty() {
            entry["c"] = it["creator"].clone();
        }
        if !compact {
            for (k, short) in [
                ("assetType", "t"),
                ("category", "k"),
                ("tags", "g"),
                ("supportedAvatars", "v"),
                ("memo", "m"),
            ] {
                if !s(&it[k]).is_empty() || !array(&it[k]).is_empty() {
                    entry[short] = it[k].clone();
                }
            }
        }
        if !s(&it["boothUrl"]).is_empty() && id.is_none_or(|i| it["boothUrl"] != canonical(i)) {
            entry["u"] = it["boothUrl"].clone();
        }
        if entry != json!({}) {
            entries.push(entry);
        }
    }
    if !ids.is_empty() {
        wire["ids"] = json!(ids);
    }
    if !entries.is_empty() {
        wire["a"] = Value::Array(entries);
    }
    let mut enc = DeflateEncoder::new(Vec::new(), Compression::best());
    serde_json::to_writer(&mut enc, &wire)?;
    Ok(format!("KAPB:{}", URL_SAFE_NO_PAD.encode(enc.finish()?)))
}

fn decode(token: &str) -> Result<Value> {
    ensure!(token.len() <= MAX_TOKEN, "共有コードが長すぎます");
    let bytes = URL_SAFE_NO_PAD
        .decode(token)
        .map_err(|e| anyhow::anyhow!("共有コードのBase64形式が不正です: {e}"))?;
    let bytes = bytes.as_slice();
    let readers: [Box<dyn Read + '_>; 3] = [
        Box::new(DeflateDecoder::new(bytes)),
        Box::new(ZlibDecoder::new(bytes)),
        Box::new(GzDecoder::new(bytes)),
    ];
    for r in readers {
        let mut data = Vec::new();
        let result = r.take(MAX_BYTES as u64 + 1).read_to_end(&mut data);
        ensure!(
            data.len() <= MAX_BYTES,
            "共有コードの展開サイズが上限を超えています"
        );
        if result.is_ok() {
            let v: Value = serde_json::from_slice(&data)
                .map_err(|e| anyhow::anyhow!("共有コード内のJSON解析に失敗しました: {e}"))?;
            ensure!(v.is_object(), "共有コードのデータ形式が不正です");
            return Ok(v);
        }
    }
    bail!("共有コードの復号に失敗しました")
}

pub(super) struct Input {
    pub kind: &'static str,
    pub name: String,
    pub icon: String,
    pub hidden: bool,
    pub items: Vec<Value>,
}
fn normalize(v: &Value, kind: &'static str) -> Result<Input> {
    let meta = &v["box"];
    ensure!(
        !flag(&meta["isR18"]) && !flag(&v["isR18"]) && !flag(&v["r"]),
        "制限対象の共有データは取り込めません"
    );
    let mut name = clip(s(&meta["name"]), 40);
    if name.is_empty() {
        name = clip(first(v, &["boxName", "name", "n"]), 40);
    }
    if name.is_empty() {
        name = DEFAULT_NAME.into();
    }
    let mut icon = clip(s(&meta["icon"]), 8);
    if icon.is_empty() {
        icon = clip(first(v, &["boxIcon", "icon", "i"]), 8);
    }
    let mut seen = HashSet::new();
    let items = array(v)
        .iter()
        .chain(
            ["ids", "items", "assets", "a"]
                .into_iter()
                .flat_map(|k| array(&v[k])),
        )
        .filter_map(item)
        .filter(|it| {
            let id = booth_id(&it["boothItemId"]);
            let key = if id.is_some() {
                None
            } else {
                Some(["name", "creator", "boothUrl"].map(|k| s(&it[k]).to_lowercase()))
            };
            seen.insert((id, key))
        })
        .take(MAX_ITEMS)
        .collect();
    Ok(Input {
        kind,
        name,
        icon,
        hidden: flag(&meta["aiHidden"]) || flag(&v["aiHidden"]),
        items,
    })
}

pub(super) fn parse(body: &Value) -> Result<Input> {
    let v = &body["payload"];
    if v.is_array() || v.is_object() {
        let parsed = normalize(v, "json")?;
        if !parsed.items.is_empty() || v["ids"].is_array() {
            return Ok(parsed);
        }
    }
    let text = first(body, &["shareCode", "shareJson", "shareText"]).trim();
    ensure!(
        !text.is_empty(),
        "共有コード（KAPB:...）、共有JSON、または共有テキスト（BOOTH URL一覧）を入力してください"
    );
    if let Some(code) = CODE.captures(text) {
        return normalize(&decode(&code[1])?, "code");
    }
    let candidate = text
        .strip_prefix("```")
        .map(|t| {
            t.trim_start_matches(|ch: char| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
                .trim_end_matches("```")
                .trim()
        })
        .unwrap_or(text);
    if candidate.starts_with(['{', '[']) {
        let v: Value = serde_json::from_str(candidate)
            .map_err(|e| anyhow::anyhow!("共有JSONの形式が正しくありません: {e}"))?;
        let parsed = normalize(&v, "json")?;
        if !parsed.items.is_empty()
            || ["items", "assets", "a", "ids"]
                .iter()
                .any(|&k| v[k].is_array())
        {
            return Ok(parsed);
        }
    }
    parse_text(text)
}
fn parse_text(text: &str) -> Result<Input> {
    static MARKDOWN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")
            .expect("static MARKDOWN regex must compile")
    });
    static BULLET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:\d+[.):]|[-*・•])\s*").expect("static BULLET regex must compile")
    });
    static COUNT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[（(]\s*\d+\s*件.*$").expect("static COUNT regex must compile")
    });
    let mut lines = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .peekable();
    let mut input = Input {
        kind: "text",
        name: DEFAULT_NAME.into(),
        icon: String::new(),
        hidden: false,
        items: vec![],
    };
    if let Some(&first) = lines
        .peek()
        .filter(|l| !BOOTH.is_match(l) && !BULLET.is_match(l))
    {
        let header = COUNT.replace(first, "");
        let header = header.trim();
        if let Some((icon, name)) = header
            .split_once(char::is_whitespace)
            .filter(|(i, _)| i.chars().count() <= 4 && !i.is_ascii())
        {
            input.icon = icon.to_owned();
            input.name = clip(name, 40);
        } else if !header.is_empty() {
            input.name = clip(header, 40);
        }
        lines.next();
    }
    let mut seen = HashSet::new();
    for line in lines {
        if input.items.len() >= MAX_ITEMS {
            break;
        }
        let mut add = |name: &str, creator: &str, link: &str| {
            if input.items.len() < MAX_ITEMS
                && let Some(it) = item(&json!({"name":name,"creator":creator,"url":link}))
                && seen.insert((
                    booth_id(&it["boothItemId"]),
                    name.to_lowercase(),
                    creator.to_lowercase(),
                ))
            {
                input.items.push(it);
            }
        };
        if MARKDOWN.is_match(line) {
            for cap in MARKDOWN.captures_iter(line) {
                add(&cap[1], "", &cap[2]);
            }
            continue;
        }
        let mut urls = BOOTH
            .find_iter(line)
            .map(|m| {
                m.as_str()
                    .trim_end_matches(['.', ',', ';', ')', ']', '】', '」', '>'])
            })
            .peekable();
        let link = urls.next().unwrap_or_default();
        if urls.peek().is_some() {
            add("", "", link);
            for u in urls {
                add("", "", u);
            }
            continue;
        }
        let body = BOOTH.replace(line, "");
        let body = BULLET.replace(body.trim(), "");
        let body = body.trim_matches(|c| "[]()（）-ー:： ".contains(c));
        let (name, creator) = body.rsplit_once(" / ").unwrap_or((body, ""));
        add(name, creator, link);
    }
    ensure!(
        !input.items.is_empty(),
        "有効な共有コード（KAPB:...）、共有JSON、またはBOOTH URL付きリストが見つかりませんでした"
    );
    Ok(input)
}
