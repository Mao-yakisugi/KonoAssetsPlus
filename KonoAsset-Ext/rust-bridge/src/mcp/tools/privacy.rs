use super::{Value, json, string, values};
use crate::boxes::Filter;
use regex::Regex;
use std::sync::LazyLock;

pub(super) static DEFAULT: LazyLock<Filter> = LazyLock::new(|| Filter::new(&Value::Null));
static SHOP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^https?://(?:(?:[a-zA-Z0-9-]+\.)?booth\.pm(?:/(?:[a-z]{2}/)?items/\d+)?|shop\.vtyle\.com/(?:[a-z]{2}/)?products/[A-Za-z0-9_-]+)/?$",
    )
    .expect("valid SHOP regex literal")
});
static FILE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\.(?:psd|psb|clip|fbx|blend\d*|unitypackage|zip|7z|rar|png|jpg|jpeg|webp|tga|wav|mp3|ogg|vrm|glb|gltf|obj|prefab|asset|unity|mat|meta|anim|controller|shader|txt|json|yaml|csv|pdf|dll|exe|cs|py|html|md|tar|gz|mp4|mov|gif|bmp|tiff?|svg|aep|sai2?|kra|xcf|ai|eps|xml|ini|db|sqlite|log|bat|ps1|js)(?:$|[^a-z0-9])",
    )
    .expect("valid FILE regex literal")
});

pub(super) fn shop(raw: &str) -> &str {
    let url = raw.split(['?', '#']).next().unwrap_or_default().trim();
    if SHOP.is_match(url) { url } else { "" }
}

// 空白入りパスや相対パスの断片を残さないため、疑わしい自由記述は項目ごと伏せる。
pub(super) fn scrub(s: &str) -> &str {
    if crate::config::secrets::contains_credential(s) {
        return "[redacted]";
    }
    if SHOP.is_match(s) {
        return s;
    }
    let lower = s.to_ascii_lowercase();
    if s.contains(['\\', '/'])
        || lower.contains("file:")
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        "[local-path-redacted]"
    } else if FILE.is_match(s) || lower.contains("%2e") {
        "[file-redacted]"
    } else {
        s
    }
}

pub(super) fn clean(item: &Value) -> &str {
    scrub(string(item))
}

pub(super) fn texts(items: &Value) -> Vec<&str> {
    values(items)
        .iter()
        .filter(|x| x.is_string())
        .map(clean)
        .collect()
}

pub(super) fn check_text(filter: &Filter, text: &str) -> bool {
    let normalized = crate::boxes::filter::normalize_for_filter(text);
    let entry = json!({"name": normalized});
    DEFAULT.sensitive(&entry) || filter.sensitive(&entry)
}

static LOOPBACK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^https?://(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?/?$")
        .expect("valid LOOPBACK regex literal")
});

fn internal(key: &str) -> bool {
    let key = key.to_ascii_lowercase().replace(['_', '-'], "");
    key.ends_with("path")
        || key.ends_with("paths")
        || key.ends_with("filename")
        || key.ends_with("token")
        || crate::config::secrets::is_secret_field(&key)
        || key.ends_with("directory")
        || key.ends_with("dir")
        || matches!(
            key.as_str(),
            "files"
                | "filenames"
                | "filelist"
                | "file"
                | "localfiles"
                | "layers"
                | "layernames"
                | "archive"
                | "archives"
                | "archiveentries"
                | "entries"
                | "contents"
                | "psd"
                | "metadata"
                | "meta"
                | "extra"
                | "license"
                | "dependencies"
                | "imagedata"
                | "blob"
                | "resource"
                | "resources"
                | "binary"
                | "password"
                | "secret"
        )
}

// プラグインの宣言と JSON 本文にも同じ規則を再帰的に適用する。R18/センシティブ遮断が発生した場合 true を返す。
pub(super) fn sanitize(v: &mut Value, filter: &Filter) -> bool {
    let mut r18_blocked = false;
    match v {
        Value::Array(a) => {
            for entry in a.iter_mut() {
                r18_blocked |= sanitize(entry, filter);
            }
        }
        Value::Object(obj) => {
            if ["isAdult", "is_adult", "aiHidden", "ai_hidden"]
                .iter()
                .any(|k| obj.get(*k).is_some_and(|v| v == true || v == 1))
            {
                *v = Value::Null;
                return true;
            }
            obj.retain(|key, item| {
                if check_text(filter, key) {
                    r18_blocked = true;
                    return false;
                }
                if internal(key) || scrub(key) != key {
                    return false;
                }
                r18_blocked |= sanitize(item, filter);
                true
            });
        }
        Value::String(s) => {
            if check_text(filter, s) {
                *s = "[redacted]".into();
                r18_blocked = true;
            } else if !LOOPBACK.is_match(s) {
                let public = scrub(s);
                if public != s {
                    *s = public.to_owned();
                }
            }
        }
        _ => {}
    }
    r18_blocked
}

// MCP のテキスト本体のみを対象にし、埋め込みリソース・診断情報は転送しない。
pub(super) fn native_result(result: Value, filter: &Filter) -> (Value, bool) {
    let mut content = vec![];
    let mut r18_blocked = false;
    if result["isError"] != true {
        for block in values(&result["content"]) {
            if block["type"] == "text"
                && let Some(s) = block["text"].as_str()
            {
                let text = if let Ok(mut v) = serde_json::from_str::<Value>(s) {
                    r18_blocked |= sanitize(&mut v, filter);
                    v.to_string()
                } else {
                    let mut v = json!(s);
                    r18_blocked |= sanitize(&mut v, filter);
                    string(&v).to_owned()
                };
                content.push(json!({"type":"text","text":text}));
            }
        }
    }
    let payload = if content.is_empty() {
        super::tool_error("No public text returned by plugin")
    } else {
        json!({"content":content})
    };
    (payload, r18_blocked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_files() {
        for s in [
            r"C:\Users\name with spaces\File.psd",
            r"\\server\private",
            "/tmp/private",
            "files/subfolder",
            "c%3A%5Cprivate",
            "private%2Epsd",
            "abc.zip",
            "服.PSD",
            "file:///mnt/test",
            "prefab.unitypackage",
        ] {
            assert_ne!(scrub(s), s);
        }
        assert_eq!(scrub("衣装 v1.2"), "衣装 v1.2");
        assert_eq!(shop("file:///tmp/local"), "");
        assert_eq!(
            shop("https://booth.pm/ja/items/123?x=secret"),
            "https://booth.pm/ja/items/123"
        );
    }

    #[test]
    fn dashboard_credentials_do_not_reach_rest_errors_or_plugin_output() {
        assert_eq!(scrub("kap_dash_example"), "[redacted]");
        assert_eq!(scrub("Bearer dummy"), "[redacted]");
        let mut data = json!([{
            "dashboard_session":"dummy",
            "dashboardSession":"dummy",
            "approvalToken":"dummy",
            "note":"prefix kap_dash_example",
            "name":"ok"
        }]);
        sanitize(&mut data, &DEFAULT);
        assert_eq!(data, json!([{"name":"ok","note":"[redacted]"}]));
    }

    #[test]
    fn nested_plugin_outputs() {
        let mut data = json!(["http://127.0.0.1:6034",{"name":"ok","files":["private"],"nested":[{"localPath":"private","description":"private.psd"}]},{"isAdult":true,"title":"private"}]);
        sanitize(&mut data, &DEFAULT);
        assert_eq!(data[0], "http://127.0.0.1:6034");
        assert_eq!(data[1]["name"], "ok");
        assert!(!data.to_string().contains("private"));
    }

    #[test]
    fn native_result_is_text_only() {
        let (result, r18_blocked) = native_result(
            json!({"content":[{"type":"text","text":"Hello!"},{"type":"text","text":"private.psd"},
            {"type":"resource","resource":{"uri":"file:///tmp/private"}}],"structuredContent":{"files":["file"]}}),
            &DEFAULT,
        );
        assert!(!r18_blocked);
        assert_eq!(result["content"][0]["text"], "Hello!");
        assert!(!result.to_string().contains("private"));
        assert!(result.get("structuredContent").is_none());

        let (_adult_res, adult_blocked) = native_result(
            json!({"content":[{"type":"text","text":"{\"isAdult\":true,\"title\":\"secret\"}"}]}),
            &DEFAULT,
        );
        assert!(adult_blocked);
    }

    #[test]
    fn unicode_and_invisible_char_bypass_is_blocked() {
        let custom =
            Filter::new(&json!({"sensitive_keywords": ["r-18", "nsfw", "18禁", "センシティブ"]}));
        for bypass in [
            "Ｒ－１８",
            "Ｒ１８",
            "ＮＳＦＷ",
            "１８禁",
            "R\u{200B}18",
            "r-\u{00AD}18",
            "n\u{200C}s\u{200D}f\u{FEFF}w",
            "18\u{200B}禁",
            "成人\u{2060}向け",
            "ｾﾝｼﾃｨﾌﾞ",
            "𝐑𝟏𝟖",
            "⑱禁",
            "R\u{0301}18",
        ] {
            assert!(
                check_text(&custom, bypass),
                "expected sensitive bypass to be blocked: {bypass:?}"
            );
        }
        for safe in ["衣装 v1.2", "AvatarWearable", "パーカー", "通常アセット"] {
            assert!(
                !check_text(&custom, safe),
                "expected safe text not to be blocked: {safe:?}"
            );
        }
        // sanitize でも全角・不可視文字バイパスが伏せられることを確認
        let mut payload = json!({"title": "Ｒ\u{200B}－１８ 衣装", "ok": "通常"});
        assert!(sanitize(&mut payload, &custom));
        assert_eq!(payload["title"], "[redacted]");
        assert_eq!(payload["ok"], "通常");
    }
}
