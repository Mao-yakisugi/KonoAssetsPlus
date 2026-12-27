//! アセット健全性チェック & 導入前プレビュー共用安全解析コア（完全読み取り専用）。
//! 既存依存クレート（`flate2`, `serde_json`, `zip`）のみを使用し、展開書き込みは行わない。

use crate::assets::{archive, local, string, values};
use crate::protection::check_path;
use crate::{Context, store};
use anyhow::Result;
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use zip::ZipArchive;

pub const MAX_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const MAX_RATIO_CHECK_MIN_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_COMPRESSION_RATIO: f64 = 100.0;
pub const MAX_ARCHIVE_ENTRIES: usize = 50_000;
pub const MAX_PREVIEW_ENTRIES: usize = 200;
pub const MAX_WINDOWS_PATH_CHARS: usize = 240;
const MAX_UNITYPACKAGE_META_READ: u64 = 64 * 1024;
const MAX_DIR_WALK_DEPTH: usize = 16;

const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn issue(code: &str, severity: &str, path: &str, message: impl Into<String>) -> Value {
    json!({
        "code": code,
        "severity": severity,
        "path": path,
        "message": message.into(),
    })
}

fn validate_entry_path(raw: &str, issues: &mut Vec<Value>) {
    if raw.chars().any(|c| (c as u32) <= 0x1f || c == '\x7f') {
        issues.push(issue(
            "path_traversal",
            "critical",
            &raw.replace('\0', "\\0"),
            "Entry path contains NUL or control characters.",
        ));
        return;
    }
    let bytes = raw.as_bytes();
    let is_unc = raw.starts_with("\\\\") || raw.starts_with("//");
    let is_abs = raw.starts_with('/') || raw.starts_with('\\');
    let is_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if is_unc || is_abs || is_drive {
        issues.push(issue(
            "path_traversal",
            "critical",
            raw,
            "Entry path is absolute, UNC, or contains a drive letter.",
        ));
        return;
    }
    if raw.split(['/', '\\']).any(|seg| seg == "..") {
        issues.push(issue(
            "path_traversal",
            "critical",
            raw,
            "Entry path contains parent directory traversal ('..').",
        ));
        return;
    }
    if raw.chars().count() > MAX_WINDOWS_PATH_CHARS {
        issues.push(issue(
            "invalid_windows_path",
            "warning",
            raw,
            format!("Path exceeds {MAX_WINDOWS_PATH_CHARS} characters."),
        ));
    }
    for seg in raw.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        let stem = seg
            .split('.')
            .next()
            .unwrap_or(seg)
            .trim_end_matches([' ', '.']);
        if WINDOWS_RESERVED
            .iter()
            .any(|r| r.eq_ignore_ascii_case(stem))
        {
            issues.push(issue(
                "invalid_windows_path",
                "warning",
                raw,
                format!("Segment '{seg}' uses a Windows reserved device name."),
            ));
            break;
        }
    }
}

fn path_depth(raw: &str) -> usize {
    raw.split(['/', '\\'])
        .filter(|s| !s.is_empty() && *s != ".")
        .count()
}

fn record_ext(counts: &mut BTreeMap<&'static str, u64>, path: &str) {
    let lower = path.to_ascii_lowercase();
    let key = if lower.ends_with(".prefab") {
        ".prefab"
    } else if lower.ends_with(".fbx") {
        ".fbx"
    } else if lower.ends_with(".mat") {
        ".mat"
    } else if lower.ends_with(".shader") || lower.ends_with(".hlsl") || lower.ends_with(".cginc") {
        ".shader"
    } else if lower.ends_with(".png") {
        ".png"
    } else if lower.ends_with(".cs") {
        ".cs"
    } else if lower.ends_with(".anim") {
        ".anim"
    } else if lower.ends_with(".controller") {
        ".controller"
    } else if lower.ends_with(".unitypackage") {
        ".unitypackage"
    } else {
        "other"
    };
    *counts.entry(key).or_insert(0) += 1;
}

fn check_bomb(
    total_uncompressed: u64,
    total_compressed: u64,
    entry_count: usize,
    label: &str,
    issues: &mut Vec<Value>,
) {
    if entry_count > MAX_ARCHIVE_ENTRIES {
        issues.push(issue(
            "zip_bomb_risk",
            "critical",
            label,
            format!("Archive exceeds {MAX_ARCHIVE_ENTRIES} entries."),
        ));
    }
    if total_uncompressed > MAX_UNCOMPRESSED_BYTES {
        issues.push(issue(
            "zip_bomb_risk",
            "critical",
            label,
            "Total uncompressed size exceeds 4 GiB limit.",
        ));
    }
    if total_uncompressed > MAX_RATIO_CHECK_MIN_BYTES {
        let ratio = total_uncompressed as f64 / total_compressed.max(1) as f64;
        if ratio > MAX_COMPRESSION_RATIO {
            issues.push(issue(
                "zip_bomb_risk",
                "critical",
                label,
                format!("High compression ratio ({ratio:.1}x) detected."),
            ));
        }
    }
}

fn status_from(issues: &[Value]) -> &'static str {
    if issues.iter().any(|i| string(&i["severity"]) == "critical") {
        "critical"
    } else if !issues.is_empty() {
        "warning"
    } else {
        "healthy"
    }
}

fn parse_tar_octal(field: &[u8]) -> Option<u64> {
    // GNU base-256 fallback
    if field.first().copied() == Some(0x80) {
        let mut val = 0u64;
        for &b in &field[1..] {
            val = val.checked_shl(8)?.checked_add(b as u64)?;
        }
        return Some(val);
    }
    let s = field
        .iter()
        .take_while(|&&b| b != 0)
        .copied()
        .collect::<Vec<_>>();
    let text = std::str::from_utf8(&s).ok()?.trim();
    if text.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(text, 8).ok()
}

fn read_tar_string(field: &[u8]) -> String {
    let end = field.iter().position(|&b| b == 0).unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

fn extract_top_unity_folder(unity_path: &str) -> Option<String> {
    let norm = unity_path.replace('\\', "/");
    let trimmed = norm.trim_start_matches("./");
    let mut parts = trimmed.split('/').filter(|s| !s.is_empty());
    let first = parts.next()?;
    if first.eq_ignore_ascii_case("Assets") {
        if let Some(second) = parts.next() {
            return Some(format!("Assets/{second}"));
        }
        return Some("Assets".to_owned());
    }
    Some(first.to_owned())
}

fn analyze_zip(path: &Path, archive_size: u64) -> Value {
    let label = path.to_string_lossy().into_owned();
    let mut issues = Vec::new();
    let mut entries = Vec::new();
    let mut ext_counts = BTreeMap::new();
    let mut total_files = 0u64;
    let mut total_dirs = 0u64;
    let mut total_uncompressed = 0u64;
    let mut max_depth = 0usize;
    let mut truncated = false;

    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) => {
            issues.push(issue("missing_file", "critical", &label, e.to_string()));
            return json!({"ok":true,"path":label,"kind":"zip","status":"critical","healthy":false,"issues":issues,"preview":null});
        }
    };
    let mut archive = match ZipArchive::new(file) {
        Ok(a) => a,
        Err(e) => {
            issues.push(issue(
                "corrupt_archive",
                "critical",
                &label,
                format!("Invalid ZIP header: {e}"),
            ));
            return json!({"ok":true,"path":label,"kind":"zip","status":"critical","healthy":false,"issues":issues,"preview":null});
        }
    };

    let count = archive.len();
    if count == 0 {
        issues.push(issue(
            "empty_archive",
            "warning",
            &label,
            "ZIP archive is empty.",
        ));
    }
    let mut sum_compressed = 0u64;
    for i in 0..count {
        if i >= MAX_ARCHIVE_ENTRIES {
            issues.push(issue(
                "zip_bomb_risk",
                "critical",
                &label,
                format!("Archive exceeds {MAX_ARCHIVE_ENTRIES} entries."),
            ));
            truncated = true;
            break;
        }
        let entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(e) => {
                issues.push(issue(
                    "corrupt_archive",
                    "critical",
                    &label,
                    format!("Corrupt entry #{i}: {e}"),
                ));
                break;
            }
        };
        let name = entry.name().to_owned();
        let is_dir = entry.is_dir();
        let size = entry.size();
        let csize = entry.compressed_size();
        validate_entry_path(&name, &mut issues);
        max_depth = max_depth.max(path_depth(&name));
        if is_dir {
            total_dirs += 1;
        } else {
            total_files += 1;
            total_uncompressed = total_uncompressed.saturating_add(size);
            sum_compressed = sum_compressed.saturating_add(csize);
            record_ext(&mut ext_counts, &name);
        }
        if entries.len() < MAX_PREVIEW_ENTRIES {
            entries.push(json!({"path":name,"isDir":is_dir,"size":size,"compressedSize":csize}));
        } else {
            truncated = true;
        }
    }
    check_bomb(
        total_uncompressed,
        sum_compressed.max(archive_size),
        count,
        &label,
        &mut issues,
    );
    let status = status_from(&issues);
    json!({
        "ok": true,
        "path": label,
        "kind": "zip",
        "status": status,
        "healthy": status == "healthy",
        "issues": issues,
        "preview": {
            "totalFiles": total_files,
            "totalDirs": total_dirs,
            "totalUncompressedBytes": total_uncompressed,
            "totalCompressedBytes": archive_size,
            "maxDepth": max_depth,
            "extensionCounts": ext_counts,
            "entries": entries,
            "truncated": truncated,
            "unityPaths": [],
            "affectedTopFolders": []
        }
    })
}

struct BoundedGzReader<R> {
    inner: R,
    archive_size: u64,
    bytes_read: u64,
    bomb_detected: bool,
}

impl<R: Read> BoundedGzReader<R> {
    fn new(inner: R, archive_size: u64) -> Self {
        Self {
            inner,
            archive_size: archive_size.max(1),
            bytes_read: 0,
            bomb_detected: false,
        }
    }

    fn exceeded(&self) -> bool {
        self.bytes_read > MAX_UNCOMPRESSED_BYTES
            || (self.bytes_read > MAX_RATIO_CHECK_MIN_BYTES
                && (self.bytes_read as f64 / self.archive_size as f64) > MAX_COMPRESSION_RATIO)
    }
}

impl<R: Read> Read for BoundedGzReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.bomb_detected {
            return Err(io::Error::other("zip_bomb_risk"));
        }
        let n = self.inner.read(buf)?;
        self.bytes_read = self.bytes_read.saturating_add(n as u64);
        if self.exceeded() {
            self.bomb_detected = true;
            return Err(io::Error::other("zip_bomb_risk"));
        }
        Ok(n)
    }
}

fn push_unitypackage_bomb_issue(label: &str, issues: &mut Vec<Value>) {
    issues.push(issue(
        "zip_bomb_risk",
        "critical",
        label,
        "Archive exceeded uncompressed size or compression ratio limit during scan.",
    ));
}

fn analyze_unitypackage(path: &Path, archive_size: u64) -> Value {
    let label = path.to_string_lossy().into_owned();
    let mut issues = Vec::new();
    let mut entries = Vec::new();
    let mut ext_counts = BTreeMap::new();
    let mut unity_paths = Vec::new();
    let mut top_folders = BTreeSet::new();
    let mut total_files = 0u64;
    let mut total_uncompressed = 0u64;
    let mut max_depth = 0usize;
    let mut truncated = false;
    let mut entry_count = 0usize;
    let mut long_name: Option<String> = None;

    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) => {
            issues.push(issue("missing_file", "critical", &label, e.to_string()));
            return json!({"ok":true,"path":label,"kind":"unitypackage","status":"critical","healthy":false,"issues":issues,"preview":null});
        }
    };
    let mut gz = BoundedGzReader::new(GzDecoder::new(file), archive_size);
    let mut header = [0u8; 512];

    loop {
        match gz.read_exact(&mut header) {
            Ok(()) => {}
            Err(_) if gz.bomb_detected => {
                push_unitypackage_bomb_issue(&label, &mut issues);
                truncated = true;
                break;
            }
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => {
                if entry_count == 0 {
                    issues.push(issue(
                        "corrupt_archive",
                        "critical",
                        &label,
                        "Truncated gzip/tar header.",
                    ));
                }
                break;
            }
            Err(e) => {
                issues.push(issue(
                    "corrupt_archive",
                    "critical",
                    &label,
                    format!("Invalid gzip/tar stream: {e}"),
                ));
                break;
            }
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }
        entry_count += 1;
        if entry_count > MAX_ARCHIVE_ENTRIES {
            issues.push(issue(
                "zip_bomb_risk",
                "critical",
                &label,
                format!("Archive exceeds {MAX_ARCHIVE_ENTRIES} tar entries."),
            ));
            truncated = true;
            break;
        }
        let size = match parse_tar_octal(&header[124..136]) {
            Some(s) => s,
            None => {
                issues.push(issue(
                    "corrupt_archive",
                    "critical",
                    &label,
                    "Invalid tar entry size field.",
                ));
                break;
            }
        };
        let typeflag = header[156];
        let name = if let Some(ln) = long_name.take() {
            ln
        } else {
            let prefix = read_tar_string(&header[345..500]);
            let base = read_tar_string(&header[0..100]);
            if prefix.is_empty() {
                base
            } else {
                format!("{prefix}/{base}")
            }
        };

        let pad = (512 - (size % 512)) % 512;
        if typeflag == b'L' {
            if size > MAX_UNITYPACKAGE_META_READ {
                issues.push(issue(
                    "corrupt_archive",
                    "critical",
                    &label,
                    "Oversized GNU long-name header in tar archive.",
                ));
                break;
            }
            let mut buf = vec![0u8; size as usize];
            if gz.read_exact(&mut buf).is_err() {
                if gz.bomb_detected {
                    push_unitypackage_bomb_issue(&label, &mut issues);
                    truncated = true;
                } else {
                    issues.push(issue(
                        "corrupt_archive",
                        "critical",
                        &label,
                        "Unexpected EOF inside GNU long-name tar entry.",
                    ));
                }
                break;
            }
            long_name = Some(read_tar_string(&buf));
            if io::copy(&mut gz.by_ref().take(pad), &mut io::sink()).is_err() && gz.bomb_detected {
                push_unitypackage_bomb_issue(&label, &mut issues);
                truncated = true;
                break;
            }
            continue;
        }

        validate_entry_path(&name, &mut issues);
        total_uncompressed = total_uncompressed.saturating_add(size);
        let observed_uncompressed = total_uncompressed.max(gz.bytes_read);
        let ratio_exceeded = observed_uncompressed > MAX_RATIO_CHECK_MIN_BYTES
            && (observed_uncompressed as f64 / archive_size.max(1) as f64) > MAX_COMPRESSION_RATIO;
        if observed_uncompressed > MAX_UNCOMPRESSED_BYTES || ratio_exceeded {
            push_unitypackage_bomb_issue(&label, &mut issues);
            truncated = true;
            break;
        }
        let is_pathname = name.ends_with("/pathname") || name == "pathname";
        if is_pathname && size <= MAX_UNITYPACKAGE_META_READ {
            let mut buf = vec![0u8; size as usize];
            if gz.read_exact(&mut buf).is_err() {
                if gz.bomb_detected {
                    push_unitypackage_bomb_issue(&label, &mut issues);
                    truncated = true;
                } else {
                    issues.push(issue(
                        "corrupt_archive",
                        "critical",
                        &label,
                        "Unexpected EOF inside unitypackage pathname entry.",
                    ));
                }
                break;
            }
            let first_line = String::from_utf8_lossy(&buf)
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_owned();
            if !first_line.is_empty() {
                validate_entry_path(&first_line, &mut issues);
                max_depth = max_depth.max(path_depth(&first_line));
                record_ext(&mut ext_counts, &first_line);
                if let Some(top) = extract_top_unity_folder(&first_line) {
                    top_folders.insert(top);
                }
                if unity_paths.len() < MAX_PREVIEW_ENTRIES {
                    unity_paths.push(first_line);
                } else {
                    truncated = true;
                }
            }
        } else if io::copy(&mut gz.by_ref().take(size), &mut io::sink()).is_err() {
            if gz.bomb_detected {
                push_unitypackage_bomb_issue(&label, &mut issues);
                truncated = true;
            } else {
                issues.push(issue(
                    "corrupt_archive",
                    "critical",
                    &label,
                    "Unexpected EOF inside tar entry body.",
                ));
            }
            break;
        }
        if io::copy(&mut gz.by_ref().take(pad), &mut io::sink()).is_err() && gz.bomb_detected {
            push_unitypackage_bomb_issue(&label, &mut issues);
            truncated = true;
            break;
        }

        if typeflag != b'5' {
            total_files += 1;
        }
        if entries.len() < MAX_PREVIEW_ENTRIES {
            entries
                .push(json!({"path":name,"isDir":typeflag == b'5',"size":size,"compressedSize":0}));
        } else {
            truncated = true;
        }
    }

    if entry_count == 0 && issues.is_empty() {
        issues.push(issue(
            "empty_archive",
            "warning",
            &label,
            "Archive is empty.",
        ));
    }
    let effective_uncompressed = total_uncompressed.max(gz.bytes_read);
    if !issues.iter().any(|i| i["code"] == "zip_bomb_risk") {
        check_bomb(
            effective_uncompressed,
            archive_size,
            entry_count,
            &label,
            &mut issues,
        );
    }
    let status = status_from(&issues);
    json!({
        "ok": true,
        "path": label,
        "kind": "unitypackage",
        "status": status,
        "healthy": status == "healthy",
        "issues": issues,
        "preview": {
            "totalFiles": total_files,
            "totalDirs": 0,
            "totalUncompressedBytes": total_uncompressed,
            "totalCompressedBytes": archive_size,
            "maxDepth": max_depth,
            "extensionCounts": ext_counts,
            "entries": entries,
            "truncated": truncated,
            "unityPaths": unity_paths,
            "affectedTopFolders": top_folders.into_iter().collect::<Vec<_>>()
        }
    })
}

#[derive(Default)]
struct DirWalkState {
    issues: Vec<Value>,
    entries: Vec<Value>,
    ext_counts: BTreeMap<&'static str, u64>,
    total_files: u64,
    total_dirs: u64,
    total_bytes: u64,
    max_depth: usize,
    truncated: bool,
}

fn walk_dir_entries(base: &Path, dir: &Path, depth: usize, state: &mut DirWalkState) {
    if depth > MAX_DIR_WALK_DEPTH {
        state.truncated = true;
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for item in read.flatten() {
        if state.total_files.saturating_add(state.total_dirs) >= MAX_ARCHIVE_ENTRIES as u64 {
            state.truncated = true;
            return;
        }
        let Ok(ft) = item.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let p = item.path();
        let rel = p
            .strip_prefix(base)
            .unwrap_or(&p)
            .to_string_lossy()
            .replace('\\', "/");
        validate_entry_path(&rel, &mut state.issues);
        state.max_depth = state.max_depth.max(depth + 1);
        if ft.is_dir() {
            state.total_dirs += 1;
            walk_dir_entries(base, &p, depth + 1, state);
        } else {
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            state.total_files += 1;
            state.total_bytes = state.total_bytes.saturating_add(meta.len());
            record_ext(&mut state.ext_counts, &rel);
            if state.entries.len() < MAX_PREVIEW_ENTRIES {
                state.entries.push(json!({
                    "path": rel,
                    "isDir": false,
                    "size": meta.len(),
                    "compressedSize": meta.len()
                }));
            } else {
                state.truncated = true;
            }
        }
    }
}

fn analyze_dir(root: &Path) -> Value {
    let label = root.to_string_lossy().into_owned();
    let mut state = DirWalkState::default();
    walk_dir_entries(root, root, 0, &mut state);
    if state.total_files == 0 && state.total_dirs == 0 {
        state.issues.push(issue(
            "empty_archive",
            "warning",
            &label,
            "Directory is empty.",
        ));
    }
    let status = status_from(&state.issues);
    json!({
        "ok": true,
        "path": label,
        "kind": "directory",
        "status": status,
        "healthy": status == "healthy",
        "issues": state.issues,
        "preview": {
            "totalFiles": state.total_files,
            "totalDirs": state.total_dirs,
            "totalUncompressedBytes": state.total_bytes,
            "totalCompressedBytes": state.total_bytes,
            "maxDepth": state.max_depth,
            "extensionCounts": state.ext_counts,
            "entries": state.entries,
            "truncated": state.truncated,
            "unityPaths": [],
            "affectedTopFolders": []
        }
    })
}

fn analyze_single_file(path: &Path, size: u64) -> Value {
    let label = path.to_string_lossy().into_owned();
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&label)
        .to_owned();
    let mut issues = Vec::new();
    let mut ext_counts = BTreeMap::new();
    validate_entry_path(&name, &mut issues);
    record_ext(&mut ext_counts, &name);
    let status = status_from(&issues);
    json!({
        "ok": true,
        "path": label,
        "kind": "file",
        "status": status,
        "healthy": status == "healthy",
        "issues": issues,
        "preview": {
            "totalFiles": 1,
            "totalDirs": 0,
            "totalUncompressedBytes": size,
            "totalCompressedBytes": size,
            "maxDepth": 1,
            "extensionCounts": ext_counts,
            "entries": [{"path": name, "isDir": false, "size": size, "compressedSize": size}],
            "truncated": false,
            "unityPaths": [],
            "affectedTopFolders": []
        }
    })
}

pub fn preview_path(path: &Path) -> Value {
    if !path.exists() {
        let label = path.to_string_lossy().into_owned();
        return json!({
            "ok": true,
            "path": label,
            "kind": "missing",
            "status": "critical",
            "healthy": false,
            "issues": [issue("missing_file", "critical", &label, "File or directory not found.")],
            "preview": null
        });
    }
    let Ok(meta) = fs::metadata(path) else {
        let label = path.to_string_lossy().into_owned();
        return json!({
            "ok": true,
            "path": label,
            "kind": "missing",
            "status": "critical",
            "healthy": false,
            "issues": [issue("missing_file", "critical", &label, "Failed to read file metadata.")],
            "preview": null
        });
    };
    if meta.is_dir() {
        return analyze_dir(path);
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.ends_with(".zip") {
        analyze_zip(path, meta.len())
    } else if name.ends_with(".unitypackage") || name.ends_with(".tar.gz") || name.ends_with(".tgz")
    {
        analyze_unitypackage(path, meta.len())
    } else {
        analyze_single_file(path, meta.len())
    }
}

pub(crate) enum AssetInspection<'a> {
    Preview {
        dirs: Vec<PathBuf>,
        body: &'a Value,
    },
    HealthCheck {
        library_root: PathBuf,
        body: Option<&'a Value>,
    },
}

// 認可時の保存先を固定し、Context を借用せずにロック外で検査する。
pub(crate) fn prepare_inspection<'a>(
    ctx: &Context,
    path: &str,
    body: Option<&'a Value>,
) -> Option<AssetInspection<'a>> {
    match (path, body) {
        ("/api/assets/preview-archive", Some(body)) => {
            let mut dirs = archive::allowed_dirs(ctx);
            if !dirs.contains(&ctx.library_root) {
                dirs.push(ctx.library_root.clone());
            }
            Some(AssetInspection::Preview { dirs, body })
        }
        ("/api/assets/health-check", body) => Some(AssetInspection::HealthCheck {
            library_root: ctx.library_root.clone(),
            body,
        }),
        _ => None,
    }
}

impl AssetInspection<'_> {
    pub(crate) fn run(self) -> Result<(u16, Value)> {
        #[cfg(test)]
        crate::stopped_tests::on_inspection();
        match self {
            Self::Preview { dirs, body } => Ok(preview_route(&dirs, body)),
            Self::HealthCheck { library_root, body } => health_check_route(&library_root, body),
        }
    }
}

fn preview_route(dirs: &[PathBuf], body: &Value) -> (u16, Value) {
    let raw = string(&body["path"]).trim();
    if raw.is_empty() {
        return (400, json!({"ok":false,"error":"Missing 'path'"}));
    }
    let target = local(raw);
    if !archive::allowed_in(dirs, &target) {
        return (
            403,
            json!({"ok":false,"error":"Path is outside allowed directories"}),
        );
    }
    (200, preview_path(&target))
}

fn health_check_route(library_root: &Path, body: Option<&Value>) -> Result<(u16, Value)> {
    let filter_ids: Option<BTreeSet<String>> = body
        .and_then(|b| b.get("assetIds"))
        .map(|v| {
            values(v)
                .iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .filter(|s: &BTreeSet<String>| !s.is_empty());

    let assets = store::list_all_assets(library_root)?;
    let data_root = library_root.join("data");
    let mut results = Vec::new();
    let mut healthy_count = 0u64;
    let mut warning_count = 0u64;
    let mut critical_count = 0u64;

    for asset in &assets {
        let id = string(&asset["id"]);
        if let Some(ref allow) = filter_ids
            && !allow.contains(id)
        {
            continue;
        }
        let dir = data_root.join(id);
        let report = if check_path(&data_root, &dir).is_err() {
            json!({
                "ok": true,
                "path": id,
                "kind": "missing",
                "status": "critical",
                "healthy": false,
                "issues": [issue("path_traversal", "critical", id, "Asset ID resolves outside library data root.")],
                "preview": null
            })
        } else {
            preview_path(&dir)
        };
        match string(&report["status"]) {
            "healthy" => healthy_count += 1,
            "warning" => warning_count += 1,
            _ => critical_count += 1,
        }
        results.push(json!({
            "id": id,
            "name": string(&asset["description"]["name"]),
            "assetType": string(&asset["assetType"]),
            "status": report["status"],
            "issues": report["issues"],
            "preview": report["preview"]
        }));
    }

    Ok((
        200,
        json!({
            "ok": true,
            "summary": {
                "total": results.len(),
                "healthy": healthy_count,
                "warning": warning_count,
                "critical": critical_count
            },
            "items": results
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assets::prepare_inspection;

    use crate::stopped_tests::inspection_context;

    #[test]
    fn health_check_reads_the_approved_library_after_context_changes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("first");
        let mut ctx = inspection_context(&root);
        let body = json!({"assetIds": ["keep"]});
        let check = prepare_inspection(&ctx, "/api/assets/health-check", Some(&body)).unwrap();
        let all = prepare_inspection(&ctx, "/api/assets/health-check", None).unwrap();
        ctx.library_root = temp.path().join("second");

        // 準備後に作ったメタデータを実行時に読み、別の保存先には切り替えない。
        fs::create_dir_all(root.join("metadata"))?;
        fs::write(
            root.join("metadata/avatars.json"),
            r#"{"version":3,"data":[{"id":"keep"},{"id":"skip"}]}"#,
        )?;
        let (status, report) = check.run()?;
        assert_eq!(status, 200);
        assert_eq!(report["summary"]["total"], 1);
        assert_eq!(report["items"][0]["id"], "keep");
        assert_eq!(all.run()?.1["summary"]["total"], 2);
        Ok(())
    }

    #[test]
    fn archive_preview_uses_only_the_original_allowed_dirs() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        let mut ctx = inspection_context(&first);
        let path = "/api/assets/preview-archive";
        let allowed = json!({"path": first.join("avatar.fbx")});
        let outside = json!({"path": second.join("avatar.fbx")});
        let preview = prepare_inspection(&ctx, path, Some(&allowed)).unwrap();
        let denied = prepare_inspection(&ctx, path, Some(&outside)).unwrap();
        assert!(prepare_inspection(&ctx, path, None).is_none());
        assert_eq!(
            prepare_inspection(&ctx, path, Some(&json!({})))
                .unwrap()
                .run()?
                .0,
            400
        );
        ctx.library_root = second;

        fs::create_dir(&first)?;
        fs::write(first.join("avatar.fbx"), b"fbx")?;
        let (status, report) = preview.run()?;
        assert_eq!(status, 200);
        assert_eq!(report["kind"], "file");
        assert_eq!(denied.run()?.0, 403);
        Ok(())
    }

    #[test]
    fn detects_path_traversal_and_reserved_names() {
        let mut issues = Vec::new();
        validate_entry_path("../secret.txt", &mut issues);
        validate_entry_path("C:\\Windows\\System32\\cmd.exe", &mut issues);
        validate_entry_path("folder/CON.txt", &mut issues);
        assert!(issues.iter().any(|i| i["code"] == "path_traversal"));
        assert!(issues.iter().any(|i| i["code"] == "invalid_windows_path"));
    }

    #[test]
    fn missing_and_empty_dir_reports() {
        let tmp = tempfile::tempdir().unwrap();
        let miss = preview_path(&tmp.path().join("nope.zip"));
        assert_eq!(miss["status"], "critical");
        let empty = preview_path(tmp.path());
        assert_eq!(empty["status"], "warning");
    }

    #[test]
    fn zip_bomb_guard_flags_ratio() {
        let mut issues = Vec::new();
        check_bomb(200 * 1024 * 1024, 1024, 10, "bomb.zip", &mut issues);
        assert!(issues.iter().any(|i| i["code"] == "zip_bomb_risk"));
    }

    #[test]
    fn single_file_and_valid_unitypackage_preview() {
        use flate2::Compression;
        use flate2::write::GzEncoder;
        use std::io::Write;

        let tmp = tempfile::tempdir().unwrap();
        let fbx = tmp.path().join("avatar.fbx");
        fs::write(&fbx, b"dummy fbx bytes").unwrap();
        let single = preview_path(&fbx);
        assert_eq!(single["kind"], "file");
        assert_eq!(single["status"], "healthy");
        assert_eq!(single["preview"]["extensionCounts"][".fbx"], 1);

        // Minimal tar-in-gzip unitypackage with pathname entry
        let pkg = tmp.path().join("sample.unitypackage");
        let file = File::create(&pkg).unwrap();
        let mut gz = GzEncoder::new(file, Compression::default());
        let payload = b"Assets/MyOutfit/Prefabs/Dress.prefab\n";
        let mut hdr = [0u8; 512];
        let name = b"abc123/pathname";
        hdr[..name.len()].copy_from_slice(name);
        hdr[100..108].copy_from_slice(b"0000644\0");
        hdr[108..116].copy_from_slice(b"0000000\0");
        hdr[116..124].copy_from_slice(b"0000000\0");
        let size_oct = format!("{:011o}\0", payload.len());
        hdr[124..136].copy_from_slice(size_oct.as_bytes());
        hdr[136..148].copy_from_slice(b"00000000000\0");
        hdr[148..156].copy_from_slice(b"        ");
        hdr[156] = b'0';
        let cksum: u32 = hdr.iter().map(|&b| b as u32).sum();
        let cksum_str = format!("{cksum:06o}\0 ");
        hdr[148..156].copy_from_slice(cksum_str.as_bytes());
        gz.write_all(&hdr).unwrap();
        gz.write_all(payload).unwrap();
        let pad = (512 - (payload.len() % 512)) % 512;
        gz.write_all(&vec![0u8; pad]).unwrap();
        gz.write_all(&[0u8; 1024]).unwrap();
        gz.finish().unwrap();

        let up = preview_path(&pkg);
        assert_eq!(up["kind"], "unitypackage");
        assert_eq!(up["status"], "healthy");
        assert_eq!(
            up["preview"]["affectedTopFolders"],
            json!(["Assets/MyOutfit"])
        );
        assert_eq!(up["preview"]["extensionCounts"][".prefab"], 1);
    }

    #[test]
    fn unitypackage_gzip_bomb_and_zero_size_header_flood_are_stopped_by_stream_limit() {
        use flate2::Compression;
        use flate2::write::GzEncoder;
        use std::io::Write;

        fn make_tar_header(name: &[u8], size: u64, typeflag: u8) -> [u8; 512] {
            let mut hdr = [0u8; 512];
            hdr[..name.len()].copy_from_slice(name);
            hdr[100..108].copy_from_slice(b"0000644\0");
            hdr[108..116].copy_from_slice(b"0000000\0");
            hdr[116..124].copy_from_slice(b"0000000\0");
            let size_oct = format!("{size:011o}\0");
            hdr[124..136].copy_from_slice(size_oct.as_bytes());
            hdr[136..148].copy_from_slice(b"00000000000\0");
            hdr[148..156].copy_from_slice(b"        ");
            hdr[156] = typeflag;
            let cksum: u32 = hdr.iter().map(|&b| b as u32).sum();
            let cksum_str = format!("{cksum:06o}\0 ");
            hdr[148..156].copy_from_slice(cksum_str.as_bytes());
            hdr
        }

        let tmp = tempfile::tempdir().unwrap();

        // 1) 12 MiB の高圧縮ゼロ埋めペイロード（50 MiB 未満だが 10 MiB・100x 超過で即停止）
        let body_bomb = tmp.path().join("body_bomb.unitypackage");
        {
            let file = File::create(&body_bomb).unwrap();
            let mut gz = GzEncoder::new(file, Compression::best());
            let size = 12 * 1024 * 1024u64;
            gz.write_all(&make_tar_header(b"abc/asset", size, b'0'))
                .unwrap();
            let zeros = [0u8; 64 * 1024];
            for _ in 0..(size / zeros.len() as u64) {
                gz.write_all(&zeros).unwrap();
            }
            gz.write_all(&[0u8; 1024]).unwrap();
            gz.finish().unwrap();
        }
        let report = preview_path(&body_bomb);
        assert_eq!(report["status"], "critical");
        assert!(
            report["issues"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["code"] == "zip_bomb_risk"),
            "expected zip_bomb_risk in {report}"
        );

        // 2) サイズ 0 エントリの 512B ヘッダ連続（宣言合計 0B でも実展開 11.2 MiB で即停止）
        let header_bomb = tmp.path().join("header_bomb.unitypackage");
        {
            let file = File::create(&header_bomb).unwrap();
            let mut gz = GzEncoder::new(file, Compression::best());
            let hdr = make_tar_header(b"dir/empty", 0, b'5');
            for _ in 0..22_000 {
                gz.write_all(&hdr).unwrap();
            }
            gz.write_all(&[0u8; 1024]).unwrap();
            gz.finish().unwrap();
        }
        let header_report = preview_path(&header_bomb);
        assert_eq!(header_report["status"], "critical");
        assert!(
            header_report["issues"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["code"] == "zip_bomb_risk"),
            "expected zip_bomb_risk for header flood in {header_report}"
        );
    }
}
