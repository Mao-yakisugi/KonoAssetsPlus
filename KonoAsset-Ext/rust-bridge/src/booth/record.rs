use super::{Value, clean, flag, json, string};
use crate::assets::normalize_meta;
use regex::Regex;
use std::sync::LazyLock;

static BOOTH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:https?://(?:[a-zA-Z0-9-]+\.)?booth\.pm/(?:[a-z]{2}/)?items/|^\s*)([0-9]{4,12})(?:[/?#\s]|$)",
    )
    .expect("static BOOTH item URL regex must be valid")
});
static VTYLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"https?://shop\.vtyle\.com/(?:[a-z]{2}/)?products/([A-Za-z0-9_-]+)")
        .expect("static VTYLE product URL regex must be valid")
});

pub(crate) fn parse_booth(url: &str) -> Option<i64> {
    BOOTH.captures(url)?[1].parse().ok()
}
pub(crate) fn parse_vtyle(url: &str) -> Option<&str> {
    Some(VTYLE.captures(url)?.get(1)?.as_str())
}
pub(crate) fn booth_id(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| {
            let s = v.as_str()?.trim();
            s.bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| s.parse().ok())?
        })
        .filter(|i| *i > 0)
}
fn url_parts(raw: &str) -> Option<(&str, &str)> {
    let (scheme, rest) = raw.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")) {
        return None;
    }
    let host = rest.split('/').next()?;
    if host.is_empty() || host.contains(['@', '\\']) {
        return None;
    }
    Some((host, &rest[host.len()..]))
}
pub(super) fn shop_url(url: &str) -> bool {
    static PATH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"/(?:[a-z]{2}/)?items/[0-9]{4,12}(?:[/?#]|$)")
            .expect("static BOOTH shop path regex must be valid")
    });
    let Some((host, path)) = url_parts(url) else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    host.ends_with(".booth.pm")
        && !matches!(host.as_str(), "www.booth.pm" | "accounts.booth.pm")
        && PATH.is_match(path)
}
pub(crate) fn normalize_url(url: &str, id: Option<i64>) -> String {
    let raw = url.split(['?', '#']).next().unwrap_or_default().trim();
    if let Some((host, path)) = url_parts(raw) {
        let lower = host.to_ascii_lowercase();
        if lower != "booth.pm" && !lower.ends_with(".booth.pm") {
            return raw.to_owned();
        }
        let path = path.trim_end_matches('/');
        if !path.is_empty() {
            return format!("https://{host}{path}");
        }
    }
    id.filter(|b| *b > 0)
        .map(|b| format!("https://booth.pm/ja/items/{b}"))
        .unwrap_or_default()
}
pub(crate) fn preferred_url(existing: &str, incoming: &str, id: Option<i64>) -> String {
    let ex = normalize_url(existing, if existing.trim().is_empty() { None } else { id });
    let inc = normalize_url(incoming, if incoming.trim().is_empty() { None } else { id });
    if shop_url(&inc) || (!inc.is_empty() && !shop_url(&ex)) {
        inc
    } else if !ex.is_empty() {
        ex
    } else {
        normalize_url("", id)
    }
}

pub(super) fn meta(raw: &Value, source: &str, price: &Value) -> Value {
    let mut m = if raw.is_object() {
        raw.clone()
    } else {
        json!({})
    };
    if !flag(&m, "source", false) {
        m["source"] = json!(source);
    }
    if m["price"].is_null() || m["price"].is_boolean() {
        m["price"] = price.clone();
    }
    normalize_meta(&m)
}

pub(super) fn avatars(auto: &Value, expand: bool) -> Vec<String> {
    let mut names = clean(
        &auto[if expand {
            "effectiveAvatars"
        } else {
            "detectedAvatars"
        }],
    );
    names.sort();
    names.dedup();
    names
}

pub(crate) fn record(kind: &str, desc: Value, category: &str, auto: &Value, expand: bool) -> Value {
    let mut tags = Vec::new();
    for tag in clean(&desc["tags"]) {
        if tags.len() >= 30 {
            break;
        }
        if !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    for tag in clean(&auto["genreChain"])
        .into_iter()
        .map(|g| format!("genre:{g}"))
        .chain(
            clean(&auto["sharedBodyTags"])
                .into_iter()
                .filter(|_| expand),
        )
    {
        if !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    let mut item = json!({"id":uuid::Uuid::new_v4().to_string(),"description":{
        "name":string(&desc["name"]), "creator":string(&desc["creator"]),
        "imageFilename":desc["imageFilename"],"tags":tags,"memo":string(&desc["memo"]),
        "boothItemId":booth_id(&desc["boothItemId"]),"dependencies":[],
        "createdAt":desc["createdAt"].as_i64().unwrap_or_else(||chrono::Utc::now().timestamp_millis()),
        "publishedAt":desc["publishedAt"]
    }});
    if kind != "Avatar" {
        item["category"] = json!(category);
    }
    if kind == "AvatarWearable" {
        item["supportedAvatars"] = json!(avatars(auto, expand));
    }
    item
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_shop() {
        let shop = "http://sample.booth.pm/items/12345/?t=abc";
        assert_eq!(parse_booth(shop), Some(12345));
        assert_eq!(
            preferred_url(shop, "https://booth.pm/ja/items/12345", Some(12345)),
            "https://sample.booth.pm/items/12345"
        );
        assert_eq!(parse_booth("https://notbooth.pm/items/12345"), None);
        assert_eq!(
            parse_vtyle("https://shop.vtyle.com/en/products/a-b_1?x=1"),
            Some("a-b_1")
        );
        assert_eq!(booth_id(&json!(true)), None);
        assert_eq!(booth_id(&json!(" 00344 ")), Some(344));
    }
    #[test]
    fn merge_and_expand() {
        let auto = json!({"genreChain":["服"],"sharedBodyTags":["素体:A"],"detectedAvatars":["B"],"effectiveAvatars":["B","A","A"]});
        let d = json!({"tags":["A","A "," B"]});
        let a = record("AvatarWearable", d.clone(), "", &auto, true);
        assert_eq!(
            a["description"]["tags"],
            json!(["A", "B", "genre:服", "素体:A"])
        );
        assert_eq!(a["supportedAvatars"], json!(["A", "B"]));
        let a = record("AvatarWearable", d, "", &auto, false);
        assert_eq!(a["supportedAvatars"], json!(["B"]));
        assert_eq!(a["description"]["tags"], json!(["A", "B", "genre:服"]));
    }
}
