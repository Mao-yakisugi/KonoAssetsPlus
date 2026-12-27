use super::{
    MAX_ARCHIVE_ENTRIES, MAX_COMPRESSION_RATIO, MAX_PREVIEW_ENTRIES, MAX_RATIO_CHECK_MIN_BYTES,
    MAX_UNCOMPRESSED_BYTES, MAX_UNITYPACKAGE_META_READ, check_bomb, issue, path_depth, record_ext,
    status_from, validate_entry_path,
};
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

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

pub(super) fn analyze_unitypackage(path: &Path, archive_size: u64) -> Value {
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
