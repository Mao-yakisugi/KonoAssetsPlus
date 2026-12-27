use super::{
    MAX_ARCHIVE_ENTRIES, MAX_PREVIEW_ENTRIES, check_bomb, issue, path_depth, record_ext,
    status_from, validate_entry_path,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::File;
use std::path::Path;
use zip::ZipArchive;

pub(super) fn analyze_zip(path: &Path, archive_size: u64) -> Value {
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
