use super::super::*;
use super::ThumbCache;
use crate::{boxes::R18, protection::check_path};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub(crate) fn mark_adult(db: &Connection, aid: &str) -> Result<()> {
    ensure!(
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM boxes WHERE id=? AND is_r18_default=1 AND ai_hidden=1)",
            [R18],
            |r| r.get::<_, bool>(0)
        )?,
        "保護用ボックスの設定を確認できないため、登録を中止しました"
    );
    db.execute(
        "INSERT OR IGNORE INTO asset_boxes(box_id,asset_id,added_at)
        SELECT id,?,? FROM boxes WHERE id=? AND is_r18_default=1",
        params![aid, crate::now(), R18],
    )?;
    Ok(())
}

// この登録で作成した空フォルダーと画像だけを、失敗時に破棄する。
pub(super) struct Staged<'a> {
    pub(super) ctx: &'a Context,
    pub(super) allow_if_running: bool,
    pub(super) folders: Vec<PathBuf>,
    pub(super) images: Vec<(PathBuf, [u8; 32])>,
    pub(super) committed: bool,
}
impl Drop for Staged<'_> {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        for (path, digest) in &self.images {
            if unchanged_image(&self.ctx.library_root, path, digest)
                && self.ctx.check_import_with(self.allow_if_running).is_ok()
                && check_path(&self.ctx.library_root, path).is_ok()
            {
                let _ = fs::remove_file(path);
            }
        }
        for path in &self.folders {
            if self.ctx.check_import_with(self.allow_if_running).is_ok()
                && check_path(&self.ctx.library_root, path).is_ok()
            {
                let _ = fs::remove_dir(path);
            }
        }
    }
}
pub(super) fn unchanged_image(root: &Path, path: &Path, expected: &[u8; 32]) -> bool {
    use std::io::Read;
    if check_path(root, path).is_err() {
        return false;
    }
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut hash = Sha256::new();
    std::io::copy(&mut file.take(10 * 1024 * 1024 + 1), &mut hash).is_ok()
        && &<[u8; 32]>::from(hash.finalize()) == expected
}
const MIN_IMAGE_BYTES: usize = 128;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

/// バイナリ先頭のマジックバイトから許可する画像拡張子を判定する。
/// KonoAsset-Plus の image_protocol.rs と整合し、HTML エラーページや SVG を除外する。
pub(crate) fn sniff_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

/// KonoAsset-Plus の image_protocol.rs と同じ制約でファイル名単体・実在・非0バイトを検証する。
pub(crate) fn is_valid_image_file(images_dir: &Path, filename: &str) -> bool {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || matches!(trimmed, "." | "..")
        || trimmed.contains(['/', '\\', ':', '\0'])
    {
        return false;
    }
    match fs::metadata(images_dir.join(trimmed)) {
        Ok(meta) => meta.is_file() && meta.len() > 0,
        Err(_) => false,
    }
}

/// BOOTH CDN のリサイズURL（`/c/72x72/...` や `/c/128x128_a2/...`）が極小サムネイルかを判定する。
pub(crate) fn is_low_res_booth_thumbnail(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let Some(pos) = lower.find("/c/") else {
        return false;
    };
    let rest = &lower[pos + 3..];
    let Some(end) = rest.find('/') else {
        return false;
    };
    let seg = &rest[..end];
    let dim_part = seg.split('_').next().unwrap_or(seg);
    let Some((w_str, h_str)) = dim_part.split_once('x') else {
        return false;
    };
    let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>()) else {
        return false;
    };
    w.max(h) < 200
}

pub(super) fn thumbnail_candidates_from_booth_json(raw: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(first) = raw
        .get("images")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
    else {
        return out;
    };
    for key in ["original", "resized"] {
        if let Some(u) = first.get(key).and_then(Value::as_str) {
            let trimmed = u.trim();
            if trimmed.starts_with("https://") && !out.iter().any(|x| x == trimmed) {
                out.push(trimmed.to_owned());
            }
        }
    }
    out
}

fn download_verified_image(url: &str) -> Option<(&'static str, Vec<u8>)> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return None;
    }
    let (mime, bytes) = match web::image(trimmed) {
        Ok(res) => res,
        Err(err) => {
            eprintln!("[booth-thumbnail] download failed: url={trimmed} err={err}");
            return None;
        }
    };
    if !(MIN_IMAGE_BYTES..=MAX_IMAGE_BYTES).contains(&bytes.len()) {
        eprintln!(
            "[booth-thumbnail] invalid byte length: url={trimmed} len={} mime={mime}",
            bytes.len()
        );
        return None;
    }
    let Some(ext) = sniff_image_ext(&bytes) else {
        eprintln!(
            "[booth-thumbnail] rejected non-image bytes: url={trimmed} mime={mime} len={}",
            bytes.len()
        );
        return None;
    };
    Some((ext, bytes))
}

pub(crate) fn fetch_thumbnail_with_fallback(
    bid: i64,
    primary_url: &str,
) -> Option<(&'static str, Vec<u8>)> {
    let primary = primary_url.trim();
    let primary_low_res = !primary.is_empty() && is_low_res_booth_thumbnail(primary);
    if !primary.is_empty()
        && !primary_low_res
        && let Some(img) = download_verified_image(primary)
    {
        return Some(img);
    }
    if bid > 0 {
        match web::booth(bid) {
            Ok(raw) => {
                for candidate in thumbnail_candidates_from_booth_json(&raw) {
                    if !primary_low_res && candidate == primary {
                        continue;
                    }
                    if let Some(img) = download_verified_image(&candidate) {
                        return Some(img);
                    }
                }
            }
            Err(err) => {
                eprintln!("[booth-thumbnail] booth json fallback failed: id={bid} err={err}");
            }
        }
    }
    if primary_low_res {
        return download_verified_image(primary);
    }
    None
}

impl Staged<'_> {
    pub(super) fn create_folder(&mut self, id: &str) -> Result<()> {
        let root = &self.ctx.library_root;
        let dir = root.join("data");
        let path = dir.join(id);
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir_all(dir)?;
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir(&path)?;
        self.folders.push(path);
        Ok(())
    }

    pub(super) fn save_image_bytes(&mut self, ext: &str, bytes: &[u8]) -> Result<String> {
        let name = format!("{}.{ext}", uuid::Uuid::new_v4());
        let root = &self.ctx.library_root;
        let dir = root.join("images");
        let path = dir.join(&name);
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        fs::create_dir_all(&dir)?;
        check_path(root, &path)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        self.ctx.check_import_with(self.allow_if_running)?;
        check_path(root, &path)?;
        tmp.persist_noclobber(&path)?;
        self.images.push((path, Sha256::digest(bytes).into()));
        Ok(name)
    }

    pub(super) fn registration_thumbnail(
        &mut self,
        id: Option<i64>,
        item: &Value,
        prefetched: Option<&ThumbCache>,
    ) -> Result<Option<String>> {
        let Some(bid) = id else {
            return Ok(None);
        };
        if let Some(thumbs) = prefetched {
            return thumbs
                .get(&bid)
                .and_then(Option::as_ref)
                .map(|(ext, bytes)| self.save_image_bytes(ext, bytes))
                .transpose();
        }
        let url = string(&item["thumbnail_url"]).trim();
        let Some((ext, bytes)) = fetch_thumbnail_with_fallback(bid, url) else {
            return Ok(None);
        };
        Ok(Some(self.save_image_bytes(ext, &bytes)?))
    }
}
