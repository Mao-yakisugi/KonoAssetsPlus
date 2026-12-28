//! アセット健全性チェック & 導入前プレビュー共用安全解析コア（完全読み取り専用）。
//! 既存依存クレート（`flate2`, `serde_json`, `zip`）のみを使用し、展開書き込みは行わない。

use crate::assets::{archive, local, string};
use crate::protection::check_path;
use crate::{Context, store};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const MAX_RATIO_CHECK_MIN_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_COMPRESSION_RATIO: f64 = 100.0;
pub const MAX_ARCHIVE_ENTRIES: usize = 50_000;
pub const MAX_PREVIEW_ENTRIES: usize = 200;
pub const MAX_WINDOWS_PATH_CHARS: usize = 240;
pub(super) const MAX_UNITYPACKAGE_META_READ: u64 = 64 * 1024;
const MAX_DIR_WALK_DEPTH: usize = 16;

const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

pub(super) fn issue(code: &str, severity: &str, path: &str, message: impl Into<String>) -> Value {
    json!({
        "code": code,
        "severity": severity,
        "path": path,
        "message": message.into(),
    })
}

pub(super) fn validate_entry_path(raw: &str, issues: &mut Vec<Value>) {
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

pub(super) fn path_depth(raw: &str) -> usize {
    raw.split(['/', '\\'])
        .filter(|s| !s.is_empty() && *s != ".")
        .count()
}

pub(super) fn record_ext(counts: &mut BTreeMap<&'static str, u64>, path: &str) {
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

pub(super) fn check_bomb(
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

pub(super) fn status_from(issues: &[Value]) -> &'static str {
    if issues.iter().any(|i| string(&i["severity"]) == "critical") {
        "critical"
    } else if !issues.is_empty() {
        "warning"
    } else {
        "healthy"
    }
}

#[cfg(test)]
mod tests;
mod unitypackage;
mod zip_scan;

use unitypackage::analyze_unitypackage;
use zip_scan::analyze_zip;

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
    scan_truncated: bool,
    depth_limit_hit: bool,
    entry_limit_hit: bool,
}

fn walk_dir_entries(base: &Path, dir: &Path, depth: usize, state: &mut DirWalkState) {
    if depth > MAX_DIR_WALK_DEPTH {
        state.truncated = true;
        state.scan_truncated = true;
        state.depth_limit_hit = true;
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for item in read.flatten() {
        if state.total_files.saturating_add(state.total_dirs) >= MAX_ARCHIVE_ENTRIES as u64 {
            state.truncated = true;
            state.scan_truncated = true;
            state.entry_limit_hit = true;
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
    if state.scan_truncated {
        let mut reasons = Vec::new();
        if state.depth_limit_hit {
            reasons.push(format!("depth exceeded limit ({MAX_DIR_WALK_DEPTH})"));
        }
        if state.entry_limit_hit {
            reasons.push(format!("entries exceeded limit ({MAX_ARCHIVE_ENTRIES})"));
        }
        let detail = if reasons.is_empty() {
            "Directory scan reached traversal limits; some nested items were not inspected."
                .to_owned()
        } else {
            format!(
                "Directory scan stopped early ({}); some nested items were not inspected.",
                reasons.join(", ")
            )
        };
        state
            .issues
            .push(issue("incomplete_scan", "warning", &label, detail));
    }
    let status = status_from(&state.issues);
    json!({
        "ok": true,
        "path": label,
        "kind": "directory",
        "status": status,
        "healthy": status == "healthy",
        "incompleteScan": state.scan_truncated,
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
            "scanTruncated": state.scan_truncated,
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
        query: String,
        body: Option<&'a Value>,
    },
}

// 認可時の保存先を固定し、Context を借用せずにロック外で検査する。
pub(crate) fn prepare_inspection<'a>(
    ctx: &Context,
    path: &str,
    query: &str,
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
            query: query.to_owned(),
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
            Self::HealthCheck {
                library_root,
                query,
                body,
            } => health_check_route(&library_root, &query, body),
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

fn has_query_param(query: &str, keys: &[&str]) -> bool {
    query.split('&').any(|pair| {
        let raw_key = pair.split_once('=').map_or(pair, |(k, _)| k);
        let decoded = crate::percent_decode_query(raw_key);
        keys.iter().any(|k| decoded.eq_ignore_ascii_case(k))
    })
}

fn health_check_route(
    library_root: &Path,
    query: &str,
    body: Option<&Value>,
) -> Result<(u16, Value)> {
    // GET・POST ともに URL クエリでの assetIds / assetId 指定を黙って無視して全件走査するのを防ぐため 400 を返す。
    if has_query_param(query, &["assetIds", "assetId"]) {
        return Ok((
            400,
            json!({
                "ok": false,
                "error": "Query parameters 'assetIds' and 'assetId' are not accepted on /api/assets/health-check. Use POST /api/assets/health-check with JSON body {\"assetIds\": [...]} for targeted scans."
            }),
        ));
    }

    // POST ボディの厳格検証:
    // - ボディは JSON オブジェクトのみ許可
    // - 単数形 'assetId' はタイポによる意図しない全件診断を防ぐため 400
    // - 'assetIds' が省略または null のときは全件診断
    // - 'assetIds' が配列なら全要素が非空文字列であることを必須とし、型混在・空文字は 400（明示的な空配列 [] は 0 件）
    let filter_ids: Option<BTreeSet<String>> = match body {
        None => None,
        Some(Value::Object(map)) => {
            if map.contains_key("assetId") {
                return Ok((
                    400,
                    json!({
                        "ok": false,
                        "error": "Use plural 'assetIds' (array of asset ID strings) instead of 'assetId'"
                    }),
                ));
            }
            match map.get("assetIds") {
                None | Some(Value::Null) => None,
                Some(Value::Array(arr)) => {
                    let mut ids = BTreeSet::new();
                    for item in arr {
                        let Some(raw) = item.as_str() else {
                            return Ok((
                                400,
                                json!({
                                    "ok": false,
                                    "error": "'assetIds' must contain only non-empty asset ID strings"
                                }),
                            ));
                        };
                        let trimmed = raw.trim();
                        if trimmed.is_empty() {
                            return Ok((
                                400,
                                json!({
                                    "ok": false,
                                    "error": "'assetIds' must contain only non-empty asset ID strings"
                                }),
                            ));
                        }
                        ids.insert(trimmed.to_owned());
                    }
                    Some(ids)
                }
                Some(_) => {
                    return Ok((
                        400,
                        json!({
                            "ok": false,
                            "error": "'assetIds' must be an array of asset ID strings"
                        }),
                    ));
                }
            }
        }
        Some(_) => {
            return Ok((
                400,
                json!({
                    "ok": false,
                    "error": "Request body must be a JSON object"
                }),
            ));
        }
    };

    let assets = store::list_all_assets(library_root)?;
    let data_root = library_root.join("data");
    let mut results = Vec::new();
    let mut healthy_count = 0u64;
    let mut warning_count = 0u64;
    let mut critical_count = 0u64;
    let mut incomplete_count = 0u64;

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
                "incompleteScan": false,
                "issues": [issue("path_traversal", "critical", id, "Asset ID resolves outside library data root.")],
                "preview": null
            })
        } else {
            preview_path(&dir)
        };
        let is_incomplete = report["incompleteScan"] == true
            || report["preview"]["scanTruncated"] == true;
        if is_incomplete {
            incomplete_count += 1;
        }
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
            "incompleteScan": is_incomplete,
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
                "critical": critical_count,
                "incomplete": incomplete_count
            },
            "items": results
        }),
    ))
}

#[cfg(test)]
mod route_tests {
    use super::*;

    #[test]
    fn health_check_empty_asset_ids_returns_zero_while_omitted_checks_all() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let lib = tmp.path();
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(lib.join("data").join("asset-1"))?;
        fs::write(lib.join("data").join("asset-1").join("sample.txt"), b"ok")?;
        fs::write(
            lib.join("metadata").join("avatars.json"),
            serde_json::to_vec(&json!({
                "version": 3,
                "data": [{
                    "id": "asset-1",
                    "description": { "name": "Test Avatar", "creator": "Alice", "tags": [] }
                }]
            }))?,
        )?;

        // 省略時（None / {}）は全件診断
        let (st_none, body_none) = health_check_route(lib, "", None)?;
        assert_eq!(st_none, 200);
        assert_eq!(body_none["summary"]["total"], 1);

        // GET で assetIds クエリを指定した場合は意図しない全件走査を防ぐため 400 Bad Request
        for qs in ["assetIds=asset-1", "assetIds=%5B%5D", "assetId=asset-1"] {
            let (st_get_q, body_get_q) = health_check_route(lib, qs, None)?;
            assert_eq!(st_get_q, 400, "GET ?{qs} should be rejected");
            assert_eq!(body_get_q["ok"], false);
        }

        let (st_omitted, body_omitted) = health_check_route(lib, "", Some(&json!({})))?;
        assert_eq!(st_omitted, 200);
        assert_eq!(body_omitted["summary"]["total"], 1);

        // 明示的な空配列 {"assetIds": []} は 0 件（意図しない全件処理を防止）
        let (st_empty, body_empty) = health_check_route(lib, "", Some(&json!({"assetIds": []})))?;
        assert_eq!(st_empty, 200);
        assert_eq!(body_empty["summary"]["total"], 0);
        assert_eq!(body_empty["items"].as_array().map(Vec::len), Some(0));

        // 配列以外（文字列など）を渡した場合は 400 Bad Request
        let (st_bad_type, body_bad_type) =
            health_check_route(lib, "", Some(&json!({"assetIds": "asset-1"})))?;
        assert_eq!(st_bad_type, 400);
        assert_eq!(body_bad_type["ok"], false);

        // POST でも URL クエリで assetIds / assetId を渡した場合は 400 Bad Request
        for qs in ["assetIds=asset-1", "assetId=asset-1"] {
            let (st_post_q, body_post_q) = health_check_route(lib, qs, Some(&json!({})))?;
            assert_eq!(st_post_q, 400, "POST ?{qs} should be rejected");
            assert_eq!(body_post_q["ok"], false);
        }

        // 単数形 assetId や配列内の非文字列・空文字混在、非オブジェクトボディも 400 Bad Request
        for bad_body in [
            json!({"assetId": "asset-1"}),
            json!({"assetIds": [42]}),
            json!({"assetIds": ["asset-1", 42]}),
            json!({"assetIds": ["asset-1", null]}),
            json!({"assetIds": [""]}),
            json!(["asset-1"]),
        ] {
            let (st_bad, body_bad) = health_check_route(lib, "", Some(&bad_body))?;
            assert_eq!(st_bad, 400, "bad body {bad_body} should be rejected");
            assert_eq!(body_bad["ok"], false);
        }

        // 明示的な ID 指定は該当件数のみ
        let (st_one, body_one) =
            health_check_route(lib, "", Some(&json!({"assetIds": ["asset-1"]})))?;
        assert_eq!(st_one, 200);
        assert_eq!(body_one["summary"]["total"], 1);
        Ok(())
    }
}
