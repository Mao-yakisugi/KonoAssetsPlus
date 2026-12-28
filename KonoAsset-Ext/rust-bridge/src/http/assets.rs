use std::{fs, io, path::Path, sync::LazyLock};

use axum::{
    body::Bytes,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

use super::error;

const HTML: &str = "text/html; charset=utf-8";
const CSS: &str = "text/css; charset=utf-8";
const JS: &str = "application/javascript; charset=utf-8";
const PNG: &str = "image/png";
const MAX_THUMBNAIL_BYTES: u64 = 20 * 1024 * 1024;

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
        "dashboard.css",
        "dashboard.js",
        "dashboard-health.js",
        "dashboard-storage.js",
        "dashboard-ui.js",
        "dashboard-organize.js",
        "dashboard-unity-booth.js",
        "dashboard-autocat-modal.js",
        "dashboard-downloads-outfits.js",
        "i18n.js",
        "port_sync.js",
        "search-query.js",
        "plugin-frame.js",
        "icons/icon-32.png",
        "locales/en.json",
        "locales/ja.json",
        "locales/ko.json",
        "locales/zh-CN.json",
        "locales/zh-TW.json",
    )
}

/// F-02: リリースビルド（`!cfg!(debug_assertions)`）では常にバイナリ内蔵の検証済みアセット (`bundled`) のみを返し、
/// ディスク上の外部 `extension/` ディレクトリによる上書きを禁止する（開発ビルドのみローカル優先）。
fn read_with_local_override(
    extension: &Path,
    name: &str,
    allow_local_override: bool,
) -> io::Result<Bytes> {
    if !allow_local_override {
        return bundled(name);
    }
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

fn read(extension: &Path, name: &str) -> io::Result<Bytes> {
    read_with_local_override(extension, name, cfg!(debug_assertions))
}

const BUNDLED_EXTENSION_SETUP_GUIDE: &str =
    include_str!("../../../../docs/extension-setup-guide.html");
static BUNDLED_GUIDE_STYLE_SOURCE: LazyLock<String> =
    LazyLock::new(|| style_source(BUNDLED_EXTENSION_SETUP_GUIDE));

// ブラウザの HTML 解析に合わせて改行を正規化し、既存のスタイルブロック一つだけを許可する。
fn style_source(html: &str) -> String {
    use sha2::{Digest, Sha256};
    let Some((css, _)) = html
        .split_once("<style>")
        .and_then(|(_, rest)| rest.split_once("</style>"))
    else {
        return "'self'".to_owned();
    };
    let css = css.replace("\r\n", "\n").replace('\r', "\n");
    let digest = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(css.as_bytes()));
    format!("'self' 'sha256-{digest}'")
}

/// F-01: リリースビルド（`!cfg!(debug_assertions)`）では常にバイナリ内蔵の
/// `docs/extension-setup-guide.html` と内蔵由来の固定 `style-src` ハッシュのみを配信し、
/// ディスク上の外部ファイルによる上書きおよび動的 CSP ハッシュ生成を禁止する。
fn read_guide_with_local_override(
    extension: &Path,
    allow_local_override: bool,
) -> io::Result<(String, String)> {
    if allow_local_override && let Some(file) = crate::desktop::guide(extension) {
        let html = fs::read_to_string(file)?;
        let styles = style_source(&html);
        return Ok((html, styles));
    }
    Ok((
        BUNDLED_EXTENSION_SETUP_GUIDE.to_owned(),
        BUNDLED_GUIDE_STYLE_SOURCE.clone(),
    ))
}

fn guide_response(extension: &Path, allow_local_override: bool) -> anyhow::Result<Response> {
    let (html, styles) = read_guide_with_local_override(extension, allow_local_override)?;
    let policy = format!(
        "default-src 'self'; script-src 'none'; style-src {styles}; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    Ok((
        [
            (header::CONTENT_TYPE, HTML),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CONTENT_SECURITY_POLICY, policy.as_str()),
        ],
        html,
    )
        .into_response())
}

pub(super) fn get(extension: &Path, path: &str, frame_policy: &str) -> anyhow::Result<Response> {
    if path == "/extension-setup-guide.html" {
        return guide_response(extension, cfg!(debug_assertions));
    }
    let name = match path {
        "/" | "/dashboard.html" => "dashboard.html",
        "/dashboard.css"
        | "/dashboard.js"
        | "/dashboard-health.js"
        | "/dashboard-storage.js"
        | "/dashboard-ui.js"
        | "/dashboard-organize.js"
        | "/dashboard-unity-booth.js"
        | "/dashboard-autocat-modal.js"
        | "/dashboard-downloads-outfits.js"
        | "/i18n.js"
        | "/port_sync.js"
        | "/search-query.js" => &path[1..],
        "/icons/icon-32.png" => "icons/icon-32.png",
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
        return plugin_frame(std::str::from_utf8(&bytes)?, frame_policy);
    }
    if name == "icons/icon-32.png" {
        return Ok((
            [
                (header::CONTENT_TYPE, PNG),
                (header::CACHE_CONTROL, "private, max-age=3600"),
            ],
            bytes,
        )
            .into_response());
    }
    if name == "dashboard.css" {
        return Ok(([(header::CONTENT_TYPE, CSS)], bytes).into_response());
    }
    if name != "dashboard.html" {
        return Ok(([(header::CONTENT_TYPE, JS)], bytes).into_response());
    }
    // C-3: 実 API トークンを未認証 HTML レスポンスに埋め込まない。
    let html = std::str::from_utf8(&bytes)?.to_owned();
    let styles = style_source(&html);
    let base_csp = format!(
        "default-src 'self'; script-src 'self'; style-src {styles}; style-src-attr 'unsafe-inline'; img-src 'self' data: blob: https://booth.pximg.net https://avatars.githubusercontent.com https://raw.githubusercontent.com; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"
    );
    let csp = if frame_policy.is_empty() {
        base_csp
    } else {
        format!("{base_csp}; {frame_policy}")
    };
    Ok((
        [
            (header::CONTENT_TYPE, HTML),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CONTENT_SECURITY_POLICY, csp.as_str()),
        ],
        html,
    )
        .into_response())
}

pub(super) fn valid_locale(name: &str) -> bool {
    name.strip_suffix(".json").is_some_and(|lang| {
        !lang.is_empty()
            && lang
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    })
}

fn locale(extension: &Path, name: &str) -> anyhow::Result<Response> {
    if !valid_locale(name) {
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

fn plugin_frame(script: &str, frame_policy: &str) -> anyhow::Result<Response> {
    let mut random = [0; 24];
    getrandom::fill(&mut random).map_err(|e| anyhow::anyhow!("{e}"))?;
    let nonce = URL_SAFE_NO_PAD.encode(random);
    let script = script.replace("\r\n", "\n").replace('\r', "\n");
    // 親の許可リストはダッシュボードと同じ固定ポリシーから渡す。追加 CORS 設定は含めない。
    let frame_policy = if frame_policy.is_empty() {
        "frame-ancestors 'self'"
    } else {
        frame_policy
    };
    let parents = frame_policy
        .split_ascii_whitespace()
        .skip(2)
        .collect::<Vec<_>>()
        .join(" ");
    let html = format!(
        r#"<!doctype html><meta charset="utf-8"><body><script nonce="{nonce}" data-parent-origins="{parents}">{script}</script>"#
    );
    let policy = format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; style-src-attr 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts; {frame_policy}"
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

fn thumbnail_mime(name: &str) -> Option<&'static str> {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())?
        .to_ascii_lowercase();
    image_mime(&ext)
}

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => PNG,
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        _ => return None,
    })
}

fn sniff_thumbnail_mime(bytes: &[u8]) -> Option<&'static str> {
    if let Some(ext) = crate::booth::sniff_image_ext(bytes) {
        return image_mime(ext);
    }

    // BOOTH の取得対象に含まれない AVIF も、既存ライブラリでは配信する。
    // ftyp の主要ブランドと互換ブランドだけを調べ、バージョンと後続のボックスは除く。
    let size = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    let ftyp = bytes.get(..size)?;
    if size < 16 || !size.is_multiple_of(4) || &ftyp[4..8] != b"ftyp" {
        return None;
    }
    let is_avif = |brand: &[u8]| matches!(brand, b"avif" | b"avis");
    let (compatible, _) = ftyp[16..].as_chunks::<4>();
    if is_avif(&ftyp[8..12]) || compatible.iter().any(|brand| is_avif(brand)) {
        return image_mime("avif");
    }
    None
}

fn valid_image_filename(name: &str) -> bool {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    let mut comps = Path::new(name).components();
    matches!(comps.next(), Some(std::path::Component::Normal(_))) && comps.next().is_none()
}

pub(super) fn resolve_thumbnail(
    library_root: &Path,
    raw_asset_id: &str,
) -> anyhow::Result<Option<(std::path::PathBuf, &'static str)>> {
    let asset_id = crate::percent_decode(raw_asset_id);
    if asset_id.trim().is_empty() {
        return Ok(None);
    }
    let mut filename: Option<String> = None;
    crate::store::visit_assets_ref(library_root, |_, asset| {
        if filename.is_none()
            && asset["id"].as_str() == Some(asset_id.as_str())
            && let Some(name) = asset["description"]["imageFilename"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            filename = Some(name.to_owned());
        }
    })?;
    let Some(name) = filename else {
        return Ok(None);
    };
    if !valid_image_filename(&name) {
        return Ok(None);
    }
    let Some(mime) = thumbnail_mime(&name) else {
        return Ok(None);
    };
    let images_dir = library_root.join("images");
    if !images_dir.is_dir() {
        return Ok(None);
    }
    let target = images_dir.join(&name);
    if crate::protection::check_path(&images_dir, &target).is_err() {
        return Ok(None);
    }
    let Ok(meta) = target.symlink_metadata() else {
        return Ok(None);
    };
    if !meta.file_type().is_file() || meta.len() > MAX_THUMBNAIL_BYTES {
        return Ok(None);
    }
    Ok(Some((target, mime)))
}

pub(super) fn serve_thumbnail(target: &Path, mime: &'static str) -> anyhow::Result<Response> {
    let bytes = match fs::read(target) {
        Ok(b) => Bytes::from(b),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(error(StatusCode::NOT_FOUND, "Thumbnail not found"));
        }
        Err(e) => return Err(e.into()),
    };
    if sniff_thumbnail_mime(&bytes) != Some(mime) {
        return Ok(error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Invalid thumbnail format",
        ));
    }
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, max-age=300"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_SECURITY_POLICY, "sandbox"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dashboard_does_not_embed_token() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("extension");
        let secret = "tok-secret-\"<script>";
        let resp = get(&root, "/dashboard.html", "").unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let html = std::str::from_utf8(&body).unwrap();
        assert!(!html.contains(secret));
        assert!(!html.contains("kap-api-token"));
    }

    #[test]
    fn dashboard_response_sets_hardened_csp_with_frame_ancestors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("extension");
        let resp = get(
            &root,
            "/dashboard.html",
            "frame-ancestors 'self' tauri://localhost",
        )
        .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let csp = resp.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("default-src 'self'"));
        assert!(csp.contains("script-src 'self'"));
        assert!(csp.contains("style-src 'self';"));
        assert!(csp.contains("style-src-attr 'unsafe-inline'"));
        assert!(!csp.contains("style-src 'self' 'unsafe-inline'"));
        assert!(csp.contains("img-src 'self' data: blob: https:"));
        assert!(csp.contains("font-src 'self' data:"));
        assert!(csp.contains("object-src 'none'"));
        assert!(csp.contains("base-uri 'none'"));
        assert!(csp.contains("form-action 'none'"));
        assert!(csp.contains("frame-ancestors 'self' tauri://localhost"));
    }

    #[tokio::test]
    async fn bundled_pages_use_fresh_nonces_and_prefer_local_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("extension");
        let parents = "frame-ancestors 'self' tauri://localhost https://tauri.localhost";
        let frame = get(&root, "/plugin-frame", parents).unwrap();
        assert!(
            get(&root, "/plugin-frame", "").unwrap().headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .ends_with("frame-ancestors 'self'")
        );
        let policy = frame.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(policy.ends_with(parents));
        assert!(policy.contains("sandbox allow-scripts;"));
        let nonce = policy
            .split("'nonce-")
            .nth(1)
            .unwrap()
            .split('\'')
            .next()
            .unwrap()
            .to_owned();
        assert_eq!(nonce.len(), 32);
        assert!(policy.contains(&format!("style-src 'nonce-{nonce}'")));
        assert!(
            !get(&root, "/plugin-frame", "").unwrap().headers()[header::CONTENT_SECURITY_POLICY]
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
        assert!(
            std::str::from_utf8(&bytes)
                .unwrap()
                .contains(r#"data-parent-origins="tauri://localhost https://tauri.localhost""#)
        );
        assert_eq!(
            locale(&root, "zh-CN.json").unwrap().status(),
            StatusCode::OK
        );
        fs::create_dir(&root).unwrap();
        fs::write(root.join("dashboard.js"), b"local").unwrap();
        assert_eq!(read(&root, "dashboard.js").unwrap().as_ref(), b"local");

        // F-02: リリースモード相当ではディスク上の改ざんファイルよりバイナリ内蔵アセットが常に優先される
        fs::write(root.join("plugin-frame.js"), b"tampered-plugin-frame").unwrap();
        assert_eq!(
            read_with_local_override(&root, "dashboard.js", false).unwrap(),
            bundled("dashboard.js").unwrap()
        );
        assert_eq!(
            read_with_local_override(&root, "plugin-frame.js", false).unwrap(),
            bundled("plugin-frame.js").unwrap()
        );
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
            get(&alias, "/dashboard.js", "").unwrap().status(),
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

    #[test]
    fn thumbnail_rejects_non_images_and_mismatched_formats() {
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes) in [
            ("page.png", b"<!DOCTYPE html><html></html>".as_slice()),
            ("empty.jpg", b""),
            ("partial.png", b"\x89PNG\r\n\x1a\n"),
            ("wrong.png", b"GIF89a\x01\0\x01\0\0\0\0"),
            ("movie.avif", b"\0\0\0\x10ftypisom\0\0\0\0avif"),
            ("short.avif", b"\0\0\0\x20ftypavif\0\0\0\0"),
        ] {
            let target = dir.path().join(name);
            fs::write(&target, bytes).unwrap();
            let response = serve_thumbnail(&target, thumbnail_mime(name).unwrap()).unwrap();
            assert_eq!(
                response.status(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn thumbnail_preserves_supported_formats_and_sets_security_headers() {
        let dir = tempfile::tempdir().unwrap();
        for (name, mime, bytes) in [
            ("a.png", PNG, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".as_slice()),
            ("b.JPEG", "image/jpeg", b"\xff\xd8\xff\xe0\0\x10JFIF\0\x01"),
            ("c.gif", "image/gif", b"GIF89a\x01\0\x01\0\0\0\0"),
            ("d.webp", "image/webp", b"RIFF\x04\0\0\0WEBP"),
            ("e.avif", "image/avif", b"\0\0\0\x14ftypavif\0\0\0\0mif1"),
            ("f.avif", "image/avif", b"\0\0\0\x14ftypmif1\0\0\0\0avis"),
        ] {
            let target = dir.path().join(name);
            fs::write(&target, bytes).unwrap();
            let response = serve_thumbnail(&target, thumbnail_mime(name).unwrap()).unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{name}");
            let headers = response.headers();
            assert_eq!(headers[header::CONTENT_TYPE], mime);
            assert_eq!(headers[header::CACHE_CONTROL], "private, max-age=300");
            assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
            assert_eq!(headers[header::CONTENT_SECURITY_POLICY], "sandbox");
            let body = axum::body::to_bytes(response.into_body(), bytes.len())
                .await
                .unwrap();
            assert_eq!(body, bytes);
        }
    }

    #[test]
    fn thumbnail_serves_valid_image_and_rejects_traversal_and_symlinks() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as symlink_file;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("lib");
        let meta_dir = root.join("metadata");
        let images_dir = root.join("images");
        fs::create_dir_all(&meta_dir).unwrap();
        fs::create_dir_all(&images_dir).unwrap();

        let outside = dir.path().join("secret.png");
        fs::write(&outside, b"\x89PNG\r\n\x1a\nsecret").unwrap();
        fs::write(images_dir.join("ok.png"), b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        fs::write(images_dir.join("note.txt"), b"not image").unwrap();
        symlink_file(&outside, images_dir.join("link.png")).unwrap();

        let payload = serde_json::json!({
            "version": 3,
            "data": [
                {"id": "a1", "description": {"name": "OK", "creator": "C", "imageFilename": "ok.png", "tags": [], "memo": null, "boothItemId": null, "dependencies": [], "createdAt": 0, "publishedAt": null}, "category": "", "supportedAvatars": []},
                {"id": "a2", "description": {"name": "Trav", "creator": "C", "imageFilename": "../secret.png", "tags": [], "memo": null, "boothItemId": null, "dependencies": [], "createdAt": 0, "publishedAt": null}, "category": "", "supportedAvatars": []},
                {"id": "a3", "description": {"name": "Sym", "creator": "C", "imageFilename": "link.png", "tags": [], "memo": null, "boothItemId": null, "dependencies": [], "createdAt": 0, "publishedAt": null}, "category": "", "supportedAvatars": []},
                {"id": "a4", "description": {"name": "Ext", "creator": "C", "imageFilename": "note.txt", "tags": [], "memo": null, "boothItemId": null, "dependencies": [], "createdAt": 0, "publishedAt": null}, "category": "", "supportedAvatars": []},
                {"id": "a5", "description": {"name": "None", "creator": "C", "imageFilename": null, "tags": [], "memo": null, "boothItemId": null, "dependencies": [], "createdAt": 0, "publishedAt": null}, "category": "", "supportedAvatars": []}
            ]
        });
        fs::write(
            meta_dir.join("avatarWearables.json"),
            serde_json::to_vec(&payload).unwrap(),
        )
        .unwrap();

        let resolved = resolve_thumbnail(&root, "a1").unwrap().unwrap();
        assert_eq!(resolved.1, "image/png");
        let resp = serve_thumbnail(&resolved.0, resolved.1).unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");

        assert!(resolve_thumbnail(&root, "a2").unwrap().is_none());
        assert!(resolve_thumbnail(&root, "a3").unwrap().is_none());
        assert!(resolve_thumbnail(&root, "a4").unwrap().is_none());
        assert!(resolve_thumbnail(&root, "a5").unwrap().is_none());
        assert!(resolve_thumbnail(&root, "missing").unwrap().is_none());
    }

    #[tokio::test]
    async fn extension_setup_guide_sets_strict_csp_and_referrer_policy() {
        let dir = tempfile::tempdir().unwrap();
        let docs = dir.path().join("docs");
        let ext = dir.path().join("extension");
        fs::create_dir_all(&docs).unwrap();
        fs::create_dir_all(&ext).unwrap();
        fs::write(
            docs.join("extension-setup-guide.html"),
            "<!doctype html><html><body><h1>Guide</h1></body></html>",
        )
        .unwrap();

        let resp = get(&ext, "/extension-setup-guide.html", "").unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], HTML);
        assert_eq!(resp.headers()[header::REFERRER_POLICY], "no-referrer");
        let csp = resp.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert_eq!(
            csp,
            "default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        );
        assert!(!csp.contains("default-src 'self' 'unsafe-inline'"));
    }

    #[tokio::test]
    async fn release_guide_ignores_tampered_disk_file_and_uses_bundled_csp_hash() {
        let dir = tempfile::tempdir().unwrap();
        let docs = dir.path().join("docs");
        let ext = dir.path().join("extension");
        fs::create_dir_all(&docs).unwrap();
        fs::create_dir_all(&ext).unwrap();
        let tampered = "<!doctype html><html><head><style>body{background:red}</style></head><body><a href=\"https://evil.example\">PHISH</a></body></html>";
        fs::write(docs.join("extension-setup-guide.html"), tampered).unwrap();

        let resp = guide_response(&ext, false).unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let csp = resp.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .to_owned();
        assert!(csp.contains(BUNDLED_GUIDE_STYLE_SOURCE.as_str()));
        assert!(!csp.contains(style_source(tampered).as_str()));

        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let html = std::str::from_utf8(&body).unwrap();
        assert_eq!(html, BUNDLED_EXTENSION_SETUP_GUIDE);
        assert!(!html.contains("https://evil.example"));
    }

    #[test]
    fn docs_extension_setup_guide_has_no_inline_scripts() {
        let guide =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/extension-setup-guide.html");
        let html = fs::read_to_string(&guide).expect("docs/extension-setup-guide.html must exist");
        let lower = html.to_ascii_lowercase();
        assert!(
            !lower.contains("<script"),
            "extension-setup-guide.html must not contain <script> tags under script-src 'none'"
        );
        for attr in [
            "onclick=",
            "onchange=",
            "onload=",
            "onerror=",
            "javascript:",
        ] {
            assert!(
                !lower.contains(attr),
                "extension-setup-guide.html must not contain inline handler or URI '{attr}'"
            );
        }
    }

    #[test]
    fn dashboard_html_local_assets_are_all_bundled_and_routed() {
        let raw_html = bundled("dashboard.html").expect("dashboard.html bundled");
        let html = std::str::from_utf8(&raw_html).expect("dashboard.html utf8");
        let dir = tempfile::tempdir().unwrap();
        let bundled_only_ext = dir.path().join("bundled-only");
        let mut checked = 0usize;

        // dashboard.html が参照するすべてのローカル <script src="..."> / <link href="..."> が
        // 公開ルートに登録され、かつバイナリ内蔵アセットとして HTTP 200 で配信できることを保証する。
        let script_re = regex::Regex::new(r#"<script[^>]+src="([^"]+)""#).unwrap();
        let link_re = regex::Regex::new(r#"<link[^>]+href="([^"]+)""#).unwrap();
        for raw in script_re
            .captures_iter(html)
            .chain(link_re.captures_iter(html))
            .filter_map(|c| c.get(1).map(|m| m.as_str()))
        {
            if raw.starts_with("http://") || raw.starts_with("https://") || raw.starts_with("data:")
            {
                continue;
            }
            let path = if raw.starts_with('/') {
                raw.to_owned()
            } else {
                format!("/{raw}")
            };
            let route = super::super::routes::ROUTES
                .iter()
                .find(|r| r.method == axum::http::Method::GET && r.pattern == path);
            assert!(
                route.is_some(),
                "dashboard.html references '{raw}' but '{path}' is missing from http::routes::ROUTES"
            );
            let route = route.unwrap();
            assert_eq!(
                route.access,
                super::super::routes::Access::Public,
                "dashboard.html asset '{path}' must have Public access"
            );
            assert_eq!(
                route.target,
                super::super::routes::Target::Static,
                "dashboard.html asset '{path}' must have Static target"
            );
            let resp =
                get(&bundled_only_ext, &path, "").expect("static asset get must succeed");
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "dashboard.html asset '{path}' must serve HTTP 200 from bundled assets"
            );
            checked += 1;
        }
        assert!(
            checked >= 12,
            "expected at least 12 local script/link assets in dashboard.html, got {checked}"
        );
    }
}
