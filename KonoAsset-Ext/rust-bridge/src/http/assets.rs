use std::{fs, io, path::Path};

use axum::{
    body::Bytes,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

use super::error;

const HTML: &str = "text/html; charset=utf-8";
const JS: &str = "application/javascript; charset=utf-8";

// 配布版では実行ファイル内の資材を使い、開発時は指定されたフォルダーを優先する。
fn bundled(name: &str) -> io::Result<Bytes> {
    macro_rules! files {
        ($($file:literal),+ $(,)?) => {
            match name {
                $($file => Ok(Bytes::from_static(include_bytes!(concat!("../../../extension/", $file)))),)+
                _ => Err(io::ErrorKind::NotFound.into()),
            }
        };
    }
    files!(
        "dashboard.html",
        "dashboard.js",
        "dashboard-health.js",
        "dashboard-storage.js",
        "i18n.js",
        "plugin-frame.js",
        "locales/en.json",
        "locales/ja.json",
        "locales/ko.json",
        "locales/zh-CN.json",
        "locales/zh-TW.json",
    )
}

fn read(extension: &Path, name: &str) -> io::Result<Bytes> {
    match extension.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return bundled(name),
        Err(e) => return Err(e),
        Ok(_) => (),
    }
    // 実行ファイルの親だけを正規化し、配信フォルダー以下の転送は各階層で拒否する。
    let (Some(parent), Some(folder)) = (extension.parent(), extension.file_name()) else {
        return Err(io::ErrorKind::NotFound.into());
    };
    let mut expected = parent.canonicalize()?.join(folder);
    for component in Path::new(name) {
        if expected.canonicalize()? != expected {
            return Err(io::ErrorKind::NotFound.into());
        }
        expected.push(component);
    }
    if expected.canonicalize()? != expected || !expected.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    fs::read(expected).map(Bytes::from)
}

pub(super) fn get(
    extension: &Path,
    path: &str,
    token: &str,
    frame_policy: &str,
) -> anyhow::Result<Response> {
    if path == "/extension-setup-guide.html" {
        let Some(file) = crate::desktop::guide(extension) else {
            return Ok(error(
                StatusCode::NOT_FOUND,
                "Extension setup guide not found",
            ));
        };
        return Ok(([
            (header::CONTENT_TYPE, HTML),
            (header::CONTENT_SECURITY_POLICY, "default-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"),
        ], fs::read(file)?).into_response());
    }
    let name = match path {
        "/" | "/dashboard.html" => "dashboard.html",
        "/dashboard.js" | "/dashboard-health.js" | "/dashboard-storage.js" | "/i18n.js" => {
            &path[1..]
        }
        "/plugin-frame" => "plugin-frame.js",
        _ => {
            if let Some(name) = path.strip_prefix("/locales/") {
                return locale(extension, name);
            }
            return Ok(super::unknown_endpoint(path));
        }
    };
    let bytes = match read(extension, name) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(error(
                StatusCode::NOT_FOUND,
                format!("File not found: {name}"),
            ));
        }
        Err(e) => return Err(e.into()),
    };
    if name == "plugin-frame.js" {
        return plugin_frame(std::str::from_utf8(&bytes)?);
    }
    if name != "dashboard.html" {
        return Ok(([(header::CONTENT_TYPE, JS)], bytes).into_response());
    }
    let html = insert_token(std::str::from_utf8(&bytes)?, token);
    Ok((
        [
            (header::CONTENT_TYPE, HTML),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CONTENT_SECURITY_POLICY, frame_policy),
        ],
        html,
    )
        .into_response())
}

fn insert_token(html: &str, token: &str) -> String {
    if token.is_empty() {
        return html.to_owned();
    }
    let escaped = token
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#x27;");
    html.replacen(
        "</head>",
        &format!("  <meta name=\"kap-api-token\" content=\"{escaped}\">\n</head>"),
        1,
    )
}

fn locale(extension: &Path, name: &str) -> anyhow::Result<Response> {
    let valid = name.strip_suffix(".json").is_some_and(|lang| {
        !lang.is_empty()
            && lang
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    });
    if !valid {
        return Ok(error(StatusCode::BAD_REQUEST, "Invalid locale path"));
    }
    Ok(match read(extension, &format!("locales/{name}")) {
        Ok(bytes) => ([(header::CONTENT_TYPE, super::JSON)], bytes).into_response(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            error(StatusCode::NOT_FOUND, format!("Locale not found: {name}"))
        }
        Err(e) => return Err(e.into()),
    })
}

fn plugin_frame(script: &str) -> anyhow::Result<Response> {
    let mut random = [0; 24];
    getrandom::fill(&mut random).map_err(|e| anyhow::anyhow!("{e}"))?;
    let nonce = URL_SAFE_NO_PAD.encode(random);
    let script = script.replace("\r\n", "\n").replace('\r', "\n");
    let html = format!(
        r#"<!doctype html><meta charset="utf-8"><body><script nonce="{nonce}">{script}</script>"#
    );
    let policy = format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts"
    );
    Ok((
        [
            (header::CONTENT_TYPE, HTML),
            (header::CONTENT_SECURITY_POLICY, &policy),
        ],
        html,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dashboard_escapes_token_once() {
        let html = insert_token("</head></head>", "&\"<>'");
        assert_eq!(
            html,
            "  <meta name=\"kap-api-token\" content=\"&amp;&quot;&lt;&gt;&#x27;\">\n</head></head>"
        );
    }

    #[tokio::test]
    async fn bundled_pages_use_fresh_nonces_and_prefer_local_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("extension");
        let frame = get(&root, "/plugin-frame", "", "").unwrap();
        let policy = frame.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        let nonce = policy
            .split("'nonce-")
            .nth(1)
            .unwrap()
            .split('\'')
            .next()
            .unwrap()
            .to_owned();
        assert_eq!(nonce.len(), 32);
        assert!(
            !get(&root, "/plugin-frame", "", "").unwrap().headers()
                [header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .contains(&nonce)
        );
        let bytes = axum::body::to_bytes(frame.into_body(), usize::MAX)
            .await
            .unwrap();
        assert!(
            std::str::from_utf8(&bytes)
                .unwrap()
                .contains(&format!("nonce=\"{nonce}\""))
        );
        assert_eq!(
            locale(&root, "zh-CN.json").unwrap().status(),
            StatusCode::OK
        );
        fs::create_dir(&root).unwrap();
        fs::write(root.join("dashboard.js"), b"local").unwrap();
        assert_eq!(read(&root, "dashboard.js").unwrap().as_ref(), b"local");
    }

    #[test]
    fn rejects_redirected_directories_and_assets() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("extension");
        let outside = dir.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(outside.join("ja.json"), b"{}").unwrap();
        fs::write(outside.join("dashboard.js"), b"outside").unwrap();
        let alias = dir.path().join("alias");
        symlink_dir(&outside, &alias).unwrap();
        symlink_dir(&outside, root.join("locales")).unwrap();
        assert_eq!(
            get(&alias, "/dashboard.js", "", "").unwrap().status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            locale(&root, "ja.json").unwrap().status(),
            StatusCode::NOT_FOUND
        );
        for name in ["dashboard.js", "dashboard.html", "plugin-frame.js"] {
            symlink_file(outside.join("dashboard.js"), root.join(name)).unwrap();
            assert_eq!(
                read(&root, name).unwrap_err().kind(),
                io::ErrorKind::NotFound
            );
        }
    }

    #[test]
    fn locale_rejects_subpaths_and_encoded_names() {
        for path in [
            "../en.json",
            "ja\\ko.json",
            ".json",
            "x%2Fja.json",
            "bad.json.json",
        ] {
            assert_eq!(
                locale(Path::new("."), path).unwrap().status(),
                StatusCode::BAD_REQUEST
            );
        }
    }
}
