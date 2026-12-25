//! 外部取得はサービスごとの固定ホストに限定する。ローカル API のヘッダーは転送しない。
use anyhow::{Context, Result, bail, ensure};
use axum::http::Uri;
use regex::{Captures, Regex};
use serde_json::{Value, json};
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

#[cfg(windows)]
pub(crate) mod winhttp;

#[derive(Clone, Copy)]
enum Service {
    Booth,
    Vtyle,
    Image,
}
impl Service {
    fn limit(self) -> usize {
        match self {
            Self::Image => 10 * 1024 * 1024,
            _ => 4 * 1024 * 1024,
        }
    }
    fn url(self, raw: &str) -> Result<Uri> {
        const INVALID: &str = "許可されていない取得先です";
        ensure!(
            raw.len() <= 8192 && !raw.contains(['\\', '#']) && raw.is_ascii(),
            INVALID
        );
        let uri: Uri = raw.parse().context(INVALID)?;
        let authority = uri
            .authority()
            .context(INVALID)?
            .as_str()
            .to_ascii_lowercase();
        let host = authority.strip_suffix(":443").unwrap_or(&authority);
        ensure!(
            uri.scheme_str() == Some("https")
                && host.len() <= 253
                && host.split('.').all(|s| (1..=63).contains(&s.len())
                    && !s.starts_with('-')
                    && !s.ends_with('-')
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')),
            INVALID
        );
        let booth = host == "booth.pm" || host.ends_with(".booth.pm");
        let booth_cdn = host == "booth.pximg.net";
        let vtyle = host == "shop.vtyle.com";
        ensure!(
            match self {
                Self::Booth => booth,
                Self::Vtyle => vtyle,
                Self::Image => booth || booth_cdn || vtyle,
            },
            INVALID
        );
        Ok(uri)
    }

    fn redirect(self, base: &Uri, location: &str) -> Result<Uri> {
        let authority = base.authority().context("転送元が不正です")?;
        if location.starts_with("//") {
            self.url(&format!("https:{location}"))
        } else if location.starts_with('/') {
            self.url(&format!("https://{authority}{location}"))
        } else if !location.contains(':') && !location.is_empty() {
            let dir = base.path().rsplit_once('/').map_or("", |(dir, _)| dir);
            self.url(&format!("https://{authority}{dir}/{location}"))
        } else {
            self.url(location)
        }
    }
}
enum Reply {
    Redirect(String),
    Body(String, Vec<u8>),
}

fn fetch(service: Service, raw: &str, fixture: &str) -> Result<(String, Vec<u8>)> {
    let mut uri = service.url(raw)?;
    if let Some(root) = std::env::var_os("KAP_TEST_WEB_FIXTURES") {
        ensure!(
            cfg!(debug_assertions),
            "配布版ではテスト用取得を利用できません"
        );
        use std::io::Read;
        let base = std::path::PathBuf::from(root);
        let path = base.join(fixture);
        crate::protection::check_path(&base, &path)?;
        let mut contents = Vec::new();
        std::fs::File::open(path)?
            .take(service.limit() as u64 + 1)
            .read_to_end(&mut contents)?;
        ensure!(
            contents.len() <= service.limit(),
            "取得サイズが上限を超えました"
        );
        return Ok(("image/png".into(), contents));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    for _ in 0..=3 {
        ensure!(Instant::now() < deadline, "取得がタイムアウトしました");
        match request(service, &uri, deadline)? {
            Reply::Redirect(target) => uri = service.redirect(&uri, &target)?,
            Reply::Body(kind, bytes) => return Ok((kind, bytes)),
        }
    }
    bail!("転送回数が上限を超えました")
}

#[cfg(windows)]
use winhttp::request;
#[cfg(not(windows))]
fn request(_: Service, _: &Uri, _: Instant) -> Result<Reply> {
    bail!("外部取得は Windows でのみ利用できます")
}

pub(crate) fn booth(id: i64) -> Result<Value> {
    ensure!(id > 0, "BOOTH ID が不正です");
    let (_, bytes) = fetch(
        Service::Booth,
        &format!("https://booth.pm/ja/items/{id}.json"),
        &format!("booth-{id}.json"),
    )?;
    let data: Value = serde_json::from_slice(&bytes)?;
    ensure!(data.is_object(), "BOOTH の応答が不正です");
    Ok(data)
}

pub(crate) fn image(url: &str) -> Result<(String, Vec<u8>)> {
    fetch(Service::Image, url, "image.png")
}

pub(crate) fn vtyle(id: &str) -> Result<Value> {
    ensure!(
        (1..=200).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
        "VTYLE ID が不正です"
    );
    let url = format!("https://shop.vtyle.com/products/{id}");
    let (_, bytes) = fetch(
        Service::Vtyle,
        &format!("{url}?hl=ja"),
        &format!("vtyle-{id}.html"),
    )?;
    Ok(meta(id, &url, &String::from_utf8_lossy(&bytes)))
}

fn unescape(raw: &str) -> String {
    static ENTITY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"&(#(?:[0-9]{1,8}|[xX][0-9a-fA-F]{1,8})|amp|quot|apos|lt|gt|nbsp|copy);")
            .expect("static HTML entity regex must be valid")
    });
    ENTITY
        .replace_all(raw.trim(), |cap: &Captures<'_>| match &cap[1] {
            "amp" => "&".into(),
            "quot" => "\"".into(),
            "apos" => "'".into(),
            "lt" => "<".into(),
            "gt" => ">".into(),
            "nbsp" => "\u{a0}".into(),
            "copy" => "©".into(),
            n => {
                let n = &n[1..];
                let code = if n.starts_with(['x', 'X']) {
                    u32::from_str_radix(&n[1..], 16)
                } else {
                    n.parse()
                };
                code.ok()
                    .and_then(char::from_u32)
                    .unwrap_or('\u{fffd}')
                    .to_string()
            }
        })
        .trim()
        .to_owned()
}

fn meta(id: &str, url: &str, html: &str) -> Value {
    static META: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"(?i)<meta[^>]+(?:property|name)=["']([^"']+)["'][^>]+content=["']([^"']*)["']"#,
        )
        .expect("static HTML meta tag regex must be valid")
    });
    static TITLE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("(?is)<title[^>]*>(.*?)</title>")
            .expect("static HTML title tag regex must be valid")
    });
    static SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\s*[-|]\s*VTYLE\s*Shop.*$")
            .expect("static VTYLE title suffix regex must be valid")
    });
    let (mut title, mut description, mut fallback, mut thumbnail) = Default::default();
    for cap in META.captures_iter(html) {
        match cap[1].to_ascii_lowercase().as_str() {
            "og:title" => title = unescape(&cap[2]),
            "og:description" => description = unescape(&cap[2]),
            "description" => fallback = unescape(&cap[2]),
            "og:image" => thumbnail = unescape(&cap[2]),
            _ => (),
        }
    }
    if title.is_empty()
        && let Some(cap) = TITLE.captures(html)
    {
        title = unescape(&cap[1]);
    }
    title = SUFFIX.replace(&title, "").trim().to_owned();
    if title.is_empty() {
        title = format!("VTYLE Product {id}");
    }
    if description.is_empty() {
        description = fallback;
    }
    json!({"productId":id,"url":url,"title":title,"description":description,"thumbnailUrl":thumbnail,"creator":"VTYLE Shop"})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redirect_rechecks_authority_and_service() {
        let base = Service::Booth
            .url("https://BOOTH.pm:443/ja/items/1.json")
            .unwrap();
        for s in [
            "//localhost/x",
            "https://booth.pm.other.org/",
            "http://booth.pm",
            "https://booth.pm@localhost",
            "https://127.0.0.1",
            "https://[::1]/",
            "https://.booth.pm",
            "https://booth.pm:444",
            "https://a\\@booth.pm",
            "https://a%2ebooth.pm",
            "https://shop.vtyle.com",
            "file:///x",
            "///127.0.0.1/x",
        ] {
            assert!(Service::Booth.redirect(&base, s).is_err(), "{s}");
        }
        for s in [
            "//images.booth.pm/a.png",
            "/foo",
            "item.json",
            "https://shop.booth.pm/items/1",
        ] {
            assert!(Service::Booth.redirect(&base, s).is_ok(), "{s}");
        }
        assert!(
            Service::Vtyle
                .url("https://shop.vtyle.com/products/1")
                .is_ok()
        );
        assert!(
            Service::Vtyle
                .url("https://shop.vtyle.com.fake.org")
                .is_err()
        );
        assert!(vtyle("../foo").is_err());
    }
    #[test]
    fn title_and_description() {
        let data = meta(
            "x",
            "url",
            r#"<title>Test &#x41; | VTYLE Shop</title><meta name="description" content="A &amp; B">"#,
        );
        assert_eq!(data["title"], "Test A");
        assert_eq!(data["description"], "A & B");
    }

    #[test]
    fn image_allows_booth_pximg_https_only() {
        assert!(
            Service::Image
                .url("https://booth.pximg.net/c/620x620/01234567/item.jpg")
                .is_ok()
        );
        assert!(Service::Image.url("https://booth.pm/items/12345").is_ok());
        for bad in [
            "https://evil-booth.pximg.net/item.jpg",
            "https://pximg.net/item.jpg",
            "http://booth.pximg.net/item.jpg",
            "https://booth.pximg.net:8443/item.jpg",
            "https://127.0.0.1/item.jpg",
        ] {
            assert!(Service::Image.url(bad).is_err(), "{bad}");
        }
        assert!(
            Service::Booth
                .url("https://booth.pximg.net/c/620x620/item.jpg")
                .is_err()
        );
    }
}
