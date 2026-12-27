use super::*;
use axum::body::Body;
use std::io::{Seek, SeekFrom, Write};

pub(super) fn mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "js" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    })
}

fn kind(ext: &str) -> Option<(&'static str, usize)> {
    Some(match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" => ("image", 25),
        "mp4" | "webm" => ("video", 60),
        "woff2" | "woff" | "ttf" | "otf" => ("font", 25),
        _ => return None,
    })
}

fn validate(suffix: &str, data: &[u8]) -> Result<()> {
    ensure!(!data.is_empty(), "Empty media upload");
    ensure!(data.len() >= 4, "Media file is empty or truncated");
    let (valid, format) = match suffix {
        "png" => (data.starts_with(b"\x89PNG\r\n\x1a\n"), "PNG file"),
        "jpg" | "jpeg" => (data.starts_with(b"\xff\xd8\xff"), "JPEG file"),
        "gif" => (
            data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
            "GIF file",
        ),
        "webp" => (
            data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
            "WebP file",
        ),
        "mp4" => (data.len() >= 12 && &data[4..8] == b"ftyp", "MP4 file"),
        "webm" => (data.starts_with(b"\x1a\x45\xdf\xa3"), "WebM file"),
        "woff2" => (data.starts_with(b"wOF2"), "WOFF2 font"),
        "woff" => (data.starts_with(b"wOFF"), "WOFF font"),
        "ttf" => (
            matches!(&data[..4], b"\0\x01\0\0" | b"true" | b"typ1"),
            "TTF font",
        ),
        "otf" => (matches!(&data[..4], b"\0\x01\0\0" | b"OTTO"), "OTF font"),
        _ => bail!("Unsupported media file type"),
    };
    ensure!(valid, "Invalid {format} header");
    Ok(())
}

fn directory(dir: &Path, pid: &str) -> Result<PathBuf> {
    let path = dir.join(".plugin_media").join(id(pid)?);
    check_path(dir, &path)?;
    Ok(path)
}

fn slot_name(slot: &str) -> Result<String> {
    let value = slot.trim().to_ascii_lowercase();
    ensure!(
        valid_key(&value, 32) && relative(&value).is_ok(),
        "Invalid media slot name: '{slot}'"
    );
    Ok(value)
}

fn remove(path: &Path, slot: &str, keep: Option<&Path>) -> Result<()> {
    if !path.is_dir() {
        return Ok(());
    }
    let prefix = format!("{slot}.");
    for e in fs::read_dir(path)? {
        let p = e?.path();
        if filename(&p).starts_with(&prefix) && p.is_file() && Some(p.as_path()) != keep {
            if keep.is_some() && filename(&p) == format!("{slot}.meta.json") {
                continue;
            }
            check_path(path, &p)?;
            fs::remove_file(p)?;
        }
    }
    Ok(())
}

pub(super) fn delete(dir: &Path, pid: &str, slot: Option<&str>) -> Result<Value> {
    let path = directory(dir, pid)?;
    if let Some(s) = slot {
        let slot = slot_name(s)?;
        remove(&path, &slot, None)?;
        return Ok(json!({"ok":true,"id":pid,"slot":slot,"deleted":true}));
    }
    if path.is_dir() {
        fs::remove_dir_all(path)?;
    }
    Ok(json!({"ok":true,"id":pid,"deletedAll":true}))
}

pub(super) fn upload(dir: &Path, pid: &str, slot: &str, name: &str, data: &[u8]) -> Result<Value> {
    let slot = slot_name(slot)?;
    let leaf = name.rsplit(['\\', '/']).next().unwrap_or_default().trim();
    let suffix = ext(Path::new(leaf));
    let extension = if suffix.is_empty() {
        "(none)".into()
    } else {
        format!(".{suffix}")
    };
    let (category,limit)=kind(&suffix).with_context(||format!("Unsupported media file type: {extension} (allowed: .gif, .jpeg, .jpg, .mp4, .otf, .png, .ttf, .webm, .webp, .woff, .woff2)"))?;
    ensure!(
        data.len() <= limit * MIB,
        "Media file exceeds size limit ({limit} MB)"
    );
    validate(&suffix, data)?;
    let p = directory(dir, pid)?;
    fs::create_dir_all(&p)?;
    let meta = p.join(format!("{slot}.meta.json"));
    let dest = p.join(format!("{slot}{extension}"));
    check_path(&p, &meta)?;
    check_path(&p, &dest)?;
    let slots = fs::read_dir(&p)?
        .flatten()
        .filter(|e| filename(&e.path()).ends_with(".meta.json"))
        .count();
    ensure!(
        meta.exists() || slots < 8,
        "Too many media slots for plugin (max 8)"
    );
    static INVALID_FILENAME: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"[\x00-\x1f<>:"/\\|?*]+"#).expect("valid filename pattern")
    });
    let mut clean = INVALID_FILENAME.replace_all(leaf, "_").into_owned();
    if clean.chars().count() > 120 {
        clean = clean.chars().take(96).collect::<String>() + &extension;
    }
    let mut item = json!({"slot":slot,"filename":clean,"ext":extension,"kind":category,"mime":mime(&suffix),
        "size":data.len(),"updatedAt":chrono::Utc::now().timestamp_millis()});
    let mut file = tempfile::NamedTempFile::new_in(&p)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist(&dest)?;
    crate::config::save(&meta, &item)?;
    remove(&p, &slot, Some(&dest))?;
    item["ok"] = json!(true);
    item["id"] = json!(pid);
    Ok(item)
}

fn metadata(dir: &Path, slot: &str) -> Result<(PathBuf, Value)> {
    let meta = dir.join(format!("{slot}.meta.json"));
    check_path(dir, &meta)?;
    if !meta.is_file() {
        return Err(missing(format!("Plugin media not found: {slot}")));
    }
    let raw: Value =
        serde_json::from_slice(&fs::read(meta)?).context("Corrupted media metadata")?;
    let extension = text(&raw["ext"]).to_ascii_lowercase();
    let suffix = extension.strip_prefix('.').unwrap_or_default();
    let (category, limit) =
        kind(suffix).with_context(|| format!("Unsupported media extension: {extension}"))?;
    let name = format!("{slot}{extension}");
    let path = dir.join(&name);
    check_path(dir, &path)?;
    if !path.is_file() {
        return Err(missing(format!("Plugin media binary not found: {slot}")));
    }
    let size = path.metadata()?.len();
    ensure!(
        size <= (limit * MIB) as u64,
        "Plugin media exceeds maximum allowed size"
    );
    Ok((
        path,
        json!({"slot":slot,"filename":default(&raw["filename"],&name),"ext":extension,"kind":category,
        "mime":mime(suffix),"size":size,"updatedAt":raw["updatedAt"].as_i64().unwrap_or_default()}),
    ))
}

pub(super) fn list_slots(dir: &Path, pid: &str) -> Result<Value> {
    let p = directory(dir, pid)?;
    let mut items = json!({});
    if p.is_dir() {
        for e in fs::read_dir(&p)? {
            let path = e?.path();
            if let Some(slot) = filename(&path).strip_suffix(".meta.json")
                && slot_name(slot).is_ok()
                && let Ok((_, item)) = metadata(&p, slot)
            {
                items[slot] = item;
            }
        }
    }
    Ok(json!({"id":pid,"media":items}))
}

fn byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let (a, b) = header
        .trim()
        .strip_prefix("bytes=")?
        .split(',')
        .next()?
        .trim()
        .split_once('-')?;
    if a.is_empty() {
        let suffix = b.parse::<u64>().ok()?;
        return (suffix > 0).then_some((total.saturating_sub(suffix), total - 1));
    }
    let start = a.parse().ok()?;
    let end = if b.is_empty() {
        total - 1
    } else {
        b.parse::<u64>().ok()?.min(total - 1)
    };
    Some((start, end))
}

pub(super) fn serve(
    dir: &Path,
    pid: &str,
    name: &str,
    headers: Option<&HeaderMap>,
) -> Result<Response> {
    let path = if headers.is_some() {
        require(dir, pid, "theme")?;
        metadata(&directory(dir, pid)?, &slot_name(name)?)?.0
    } else {
        let (_, path) = resolve_file(&find(dir, pid)?, name, None)?;
        if !path.is_file() {
            return Err(missing(format!("Plugin asset not found: {name}")));
        }
        ensure!(
            path.metadata()?.len() <= 5 * MIB as u64,
            "Plugin asset exceeds maximum allowed size"
        );
        path
    };
    let mut file = fs::File::open(&path)?;
    let metadata = file.metadata()?;
    let total = metadata.len();
    let limit = if headers.is_some() {
        kind(&ext(&path)).context("Unknown media type")?.1
    } else {
        5
    };
    ensure!(
        total <= (limit * MIB) as u64,
        "Plugin file exceeds maximum allowed size"
    );
    let suffix = ext(&path);
    let mut res = Response::builder()
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox")
        .header("content-type", mime(&suffix).context("Unknown asset type")?);
    if suffix == "svg" {
        res = res.header("content-disposition", "attachment");
    }
    let mut len = total;
    if let Some(h) = headers {
        res = res.header("accept-ranges", "bytes");
        let range = header(h, "range");
        if range.starts_with("bytes=") {
            let Some((start, end)) =
                byte_range(range, total).filter(|(start, end)| start <= end && *start < total)
            else {
                return Ok(Response::builder()
                    .status(416)
                    .header("content-range", format!("bytes */{total}"))
                    .header("content-length", "0")
                    .body(Body::empty())?);
            };
            let revision = metadata
                .modified()?
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos();
            res = res
                .header("x-kap-media-revision", revision.to_string())
                .status(206)
                .header("content-range", format!("bytes {start}-{end}/{total}"));
            file.seek(SeekFrom::Start(start))?;
            len = end - start + 1;
        }
    }
    Ok(res
        .header("content-length", len)
        .body(crate::http::file_body(file, len))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serve_plugin_svg_sets_sandbox_csp_and_attachment_disposition() -> Result<()> {
        let root = tempfile::tempdir()?;
        let plugin_dir = root.path().join("demo");
        fs::create_dir_all(&plugin_dir)?;
        fs::write(
            plugin_dir.join("manifest.json"),
            r#"{"id":"demo","name":"Demo","version":"1.0.0","runtime":"sandbox","permissions":["ui:panel"]}"#,
        )?;
        fs::write(
            plugin_dir.join("icon.svg"),
            r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#,
        )?;
        let res = serve(root.path(), "demo", "icon.svg", None)?;
        assert_eq!(res.status(), 200);
        assert_eq!(
            res.headers()
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok()),
            Some("sandbox")
        );
        assert_eq!(
            res.headers()
                .get("content-disposition")
                .and_then(|v| v.to_str().ok()),
            Some("attachment")
        );
        assert_eq!(
            res.headers()
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        Ok(())
    }

    #[test]
    fn ranges_and_signatures() {
        assert_eq!(byte_range("bytes=-12", 10), Some((0, 9)));
        assert_eq!(byte_range("bytes=1-200", 10), Some((1, 9)));
        assert_eq!(byte_range("bytes=2-,3-5", 10), Some((2, 9)));
        assert_eq!(byte_range("bytes=-0", 10), None);
        assert!(validate("png", b"GIF89a").is_err());
        assert!(validate("webp", b"RIFF....WEBP").is_ok());
    }

    #[test]
    fn upload_sanitizes_filename_and_persists_media() -> Result<()> {
        let root = tempfile::tempdir()?;
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        let item = upload(
            root.path(),
            "demo",
            "bg_img",
            "bad<>:\"|?*\x01name.png",
            png,
        )?;
        assert_eq!(item["ok"], true);
        assert_eq!(item["filename"], "bad_name.png");
        assert_eq!(item["ext"], ".png");
        let saved = root.path().join(".plugin_media/demo/bg_img.png");
        assert_eq!(fs::read(&saved)?, png);
        let listed = list_slots(root.path(), "demo")?;
        assert_eq!(listed["media"]["bg_img"]["filename"], "bad_name.png");
        Ok(())
    }
}
