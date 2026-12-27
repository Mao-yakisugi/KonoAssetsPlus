use std::{
    fs,
    io::{self, Read, Write},
    mem::DropGuard,
    path::{Component, Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    thread,
};

use sync_zip::ZipArchive;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::extractor::error::ZipExtractError;

type Result<T> = std::result::Result<T, ZipExtractError>;

pub async fn extract_zip<P, Q>(
    src: P,
    dest: Q,
    progress_callback: impl Fn(f32, String),
) -> std::result::Result<(), String>
where
    P: AsRef<Path>,
    Q: AsRef<Path>,
{
    let src = src.as_ref().to_path_buf();
    let dest = dest.as_ref().to_path_buf();

    let (tx, mut rx) = unbounded_channel();
    let task = tokio::task::spawn_blocking(move || extract_zip_blocking(&src, &dest, &tx));
    tokio::pin!(task);

    loop {
        tokio::select! {
            biased;
            // 進捗情報がある場合は recv して progress_callback に流す
            msg = rx.recv() => {
                match msg {
                    Some((progress, name)) => progress_callback(progress, name),
                    None => break,
                }
            }
            // 展開スレッドの完了を待つ
            res = &mut task => {
                while let Ok((progress, name)) = rx.try_recv() {
                    progress_callback(progress, name);
                }
                return res.map_err(|e| e.to_string())?.map_err(|e| e.to_string());
            }
        }
    }

    task.await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

struct FileJob {
    index: usize,
    path: PathBuf,
    name: String,
}

#[derive(Clone, Copy, Debug)]
struct ExtractLimits {
    max_entries: usize,
    max_file_size: u64,
    max_total_size: u64,
}

const MAX_ZIP_ENTRIES: usize = 50_000;
const MAX_ZIP_FILE_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB
const MAX_ZIP_TOTAL_BYTES: u64 = 20 * 1024 * 1024 * 1024; // 20 GiB

const DEFAULT_LIMITS: ExtractLimits = ExtractLimits {
    max_entries: MAX_ZIP_ENTRIES,
    max_file_size: MAX_ZIP_FILE_BYTES,
    max_total_size: MAX_ZIP_TOTAL_BYTES,
};

fn extract_zip_blocking(
    src: &Path,
    dest: &Path,
    progress: &UnboundedSender<(f32, String)>,
) -> Result<()> {
    extract_zip_blocking_with_limits(src, dest, progress, DEFAULT_LIMITS)
}

fn extract_zip_blocking_with_limits(
    src: &Path,
    dest: &Path,
    progress: &UnboundedSender<(f32, String)>,
    limits: ExtractLimits,
) -> Result<()> {
    let dest = std::path::absolute(dest)?;
    if dest.is_file() {
        return Err(ZipExtractError::Unknown(format!(
            "Invalid path: {}",
            dest.display()
        )));
    }

    // 展開のために必要なエントリ単位の job などを集計する
    let (dirs, files, catalog_bytes) = {
        let mut archive = ZipArchive::new(fs::File::open(src)?)?;
        if archive.len() > limits.max_entries {
            return Err(ZipExtractError::Unknown(format!(
                "ZIP archive exceeds maximum entry count ({} > {})",
                archive.len(),
                limits.max_entries
            )));
        }

        let mut dirs = Vec::new();
        let mut files = Vec::new();
        let mut used_file_keys = std::collections::HashSet::new();
        let mut name_bytes = 0u64;
        let mut declared_total = 0u64;

        for index in 0..archive.len() {
            let (raw_name, is_dir, declared_size) = {
                let file = archive.by_index(index)?;
                if file.is_symlink() {
                    return Err(ZipExtractError::Unknown(format!(
                        "Symlink entry is not allowed in ZIP: {}",
                        decode_name(file.name_raw())
                    )));
                }

                let raw_name = file.name_raw().to_vec();
                name_bytes += raw_name.len() as u64;

                (raw_name, file.is_dir(), file.size())
            };

            let decoded = decode_name(&raw_name);
            reject_raw_traversal(&decoded)?;
            let is_dir_entry = is_dir || decoded.ends_with('/') || decoded.ends_with('\\');
            let filename = sanitize_name(&decoded);
            if filename.is_empty() {
                log::warn!("Ignoring empty filename");
                continue;
            }

            let path = checked_path(&dest, &filename)?;

            if is_dir_entry {
                dirs.push((path, filename));
            } else {
                if declared_size > limits.max_file_size {
                    return Err(ZipExtractError::Unknown(format!(
                        "ZIP entry exceeds maximum file size ({declared_size} > {}): {filename}",
                        limits.max_file_size
                    )));
                }
                declared_total = declared_total.saturating_add(declared_size);
                if declared_total > limits.max_total_size {
                    return Err(ZipExtractError::Unknown(format!(
                        "ZIP archive exceeds maximum total unpacked size ({declared_total} > {})",
                        limits.max_total_size
                    )));
                }
                let unique_filename = deduplicate_zip_file_name(&filename, &mut used_file_keys);
                let unique_path = checked_path(&dest, &unique_filename)?;
                files.push(FileJob {
                    index,
                    path: unique_path,
                    name: unique_filename,
                });
            }
        }

        let catalog_bytes = (archive.len() as u64)
            .saturating_mul(ENTRY_METADATA_ESTIMATE)
            .saturating_add(name_bytes);
        (dirs, files, catalog_bytes)
    };

    let total = dirs.len() + files.len();
    let done = AtomicUsize::new(0);

    // ディレクトリが元から存在しなかった場合は展開後に自動で削除する
    let guard = (!fs::exists(&dest)?).then(|| {
        DropGuard::new(dest.clone(), |dest| {
            let _ = fs::remove_dir_all(dest);
        })
    });
    fs::create_dir_all(&dest)?;
    let canonical_dest = fs::canonicalize(&dest)?;

    // ディレクトリを先に作成する
    for (path, name) in dirs {
        ensure_path_within_canonical_dest(&path, &canonical_dest)?;
        fs::create_dir_all(&path)?;
        ensure_existing_dir_within_canonical_dest(&path, &canonical_dest)?;
        report(&done, total, &name, progress);
    }

    // ファイルを展開する
    extract_files(
        src,
        &files,
        &canonical_dest,
        total,
        catalog_bytes,
        &done,
        progress,
        limits,
    )?;

    // 完了した場合はディレクトリの自動削除をキャンセル
    if let Some(guard) = guard {
        DropGuard::dismiss(guard);
    }

    Ok(())
}

const ENTRY_METADATA_ESTIMATE: u64 = 1024;
const INFLIGHT_SCRATCH: u64 = 256 * 1024;

#[allow(clippy::too_many_arguments)]
fn extract_files(
    src: &Path,
    jobs: &[FileJob],
    canonical_dest: &Path,
    total: usize,
    catalog_bytes: u64,
    done: &AtomicUsize,
    progress: &UnboundedSender<(f32, String)>,
    limits: ExtractLimits,
) -> Result<()> {
    if jobs.is_empty() {
        return Ok(());
    }

    // 利用可能なスレッド数や利用可能なメモリ量を参考に worker の数を調整
    let cores = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let workers = workers_for(cores, jobs.len(), available_memory_bytes(), catalog_bytes);

    let next = AtomicUsize::new(0);
    let total_written = AtomicU64::new(0);
    let error = Mutex::new(None);

    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                // 各スレッドで個別に archive を開く
                let mut archive = match fs::File::open(src).and_then(|file| {
                    ZipArchive::new(file).map_err(|e| io::Error::other(e.to_string()))
                }) {
                    Ok(archive) => archive,
                    Err(e) => {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(ZipExtractError::from(e));
                        return;
                    }
                };

                loop {
                    // 他のスレッドがエラーを吐いている場合は処理をせずに終了する
                    if error.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                        return;
                    }

                    // AtomicUsize をインクリメントして処理すべき Job を取得
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(job) = jobs.get(index) else {
                        return;
                    };

                    // エントリを展開する
                    if let Err(e) = write_file(&mut archive, job, canonical_dest, &total_written, limits) {
                        *error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
                        return;
                    }

                    report(done, total, &job.name, progress);
                }
            });
        }
    });

    match error.into_inner().unwrap_or_else(|e| e.into_inner()) {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

/// 展開を行うスレッド数を決める.
///
fn workers_for(cores: usize, jobs: usize, available_ram: Option<u64>, catalog_bytes: u64) -> usize {
    let by_cpu = cores.max(1).min(jobs.max(1));

    // 空きメモリが取得できない場合はコア数を最大スレッド数にする
    let Some(available_ram) = available_ram else {
        return by_cpu;
    };

    // 空きメモリの90%をスレッド数の上限とし、 1 worker あたりの展開サイズを考慮してスレッド数を決める
    let soft_limit = available_ram.saturating_mul(9) / 10;
    let per_worker = catalog_bytes.saturating_add(INFLIGHT_SCRATCH).max(1);
    let fit = usize::try_from(soft_limit / per_worker).unwrap_or(usize::MAX);

    by_cpu.min(fit.max(1))
}

fn available_memory_bytes() -> Option<u64> {
    let system = sysinfo::System::new_with_specifics(
        sysinfo::RefreshKind::nothing()
            .with_memory(sysinfo::MemoryRefreshKind::nothing().with_ram()),
    )
    .ok()?;
    Some(system.available_memory())
}

/// 指定したエントリを archive から展開して、job に指定されたパスに配置する
fn write_file(
    archive: &mut ZipArchive<fs::File>,
    job: &FileJob,
    canonical_dest: &Path,
    total_written: &AtomicU64,
    limits: ExtractLimits,
) -> Result<()> {
    let file = archive.by_index(job.index)?;
    if file.is_symlink() {
        return Err(ZipExtractError::Unknown(format!(
            "Symlink entry is not allowed in ZIP: {}",
            job.name
        )));
    }

    // ディレクトリがない場合は作成し、既存シンボリックリンク／ジャンクション経由の脱出を拒否する
    if let Some(parent) = job.path.parent() {
        ensure_path_within_canonical_dest(parent, canonical_dest)?;
        fs::create_dir_all(parent)?;
        ensure_existing_dir_within_canonical_dest(parent, canonical_dest)?;
    }

    // ファイルを展開（1ファイル上限および累計上限を実展開バイト数で厳密に強制する）
    let mut outfile = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&job.path)?;

    let mut limited = file.take(limits.max_file_size.saturating_add(1));
    let mut buf = [0u8; 64 * 1024];
    let mut file_written = 0u64;

    loop {
        let n = limited.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let n_u64 = n as u64;
        file_written = file_written.saturating_add(n_u64);
        if file_written > limits.max_file_size {
            drop(outfile);
            let _ = fs::remove_file(&job.path);
            return Err(ZipExtractError::Unknown(format!(
                "ZIP entry exceeds maximum unpacked file size ({} bytes): {}",
                limits.max_file_size, job.name
            )));
        }
        let prev_total = total_written.fetch_add(n_u64, Ordering::Relaxed);
        if prev_total.saturating_add(n_u64) > limits.max_total_size {
            drop(outfile);
            let _ = fs::remove_file(&job.path);
            return Err(ZipExtractError::Unknown(format!(
                "ZIP archive exceeds maximum total unpacked size ({} bytes)",
                limits.max_total_size
            )));
        }
        outfile.write_all(&buf[..n])?;
    }

    Ok(())
}

fn report(done: &AtomicUsize, total: usize, name: &str, progress: &UnboundedSender<(f32, String)>) {
    if total == 0 {
        return;
    }

    let finished = done.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = progress.send((finished as f32 / total as f32, name.to_string()));
}

/// エントリ名をデコードする.
/// 古いソフトウェアで圧縮したファイルは shift-jis でエンコードされているケースがあるため、
/// デコード時の fallback 先を shift-jis としている
fn decode_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(name) => name.to_string(),
        Err(_) => encoding_rs::SHIFT_JIS.decode(raw).0.into_owned(),
    }
}

fn reject_raw_traversal(decoded: &str) -> Result<()> {
    let normalized = decoded.replace('\\', "/");
    if normalized.split('/').any(|seg| seg == "..") {
        return Err(ZipExtractError::Unknown(format!(
            "Path traversal entry is not allowed in ZIP: {decoded}"
        )));
    }
    Ok(())
}

fn ensure_path_within_canonical_dest(path: &Path, canonical_dest: &Path) -> Result<()> {
    let mut ancestor = Some(path);
    while let Some(cur) = ancestor {
        if cur.exists() {
            return ensure_existing_dir_within_canonical_dest(cur, canonical_dest);
        }
        ancestor = cur.parent();
    }
    Ok(())
}

fn ensure_existing_dir_within_canonical_dest(dir: &Path, canonical_dest: &Path) -> Result<()> {
    let canonical = fs::canonicalize(dir)?;
    if !canonical.starts_with(canonical_dest) {
        return Err(ZipExtractError::Unknown(format!(
            "Extraction path escapes destination directory: {}",
            dir.display()
        )));
    }
    Ok(())
}

fn sanitize_name(name: &str) -> String {
    let normalized = name.replace('\\', "/");
    // 先頭スラッシュ（絶対パス）は checked_path で確実に拒否させるため保持する
    if normalized.starts_with('/') {
        return normalized;
    }
    normalized
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .map(sanitize_filename::sanitize)
        .filter(|seg| !seg.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

fn deduplicate_zip_file_name(
    filename: &str,
    used: &mut std::collections::HashSet<String>,
) -> String {
    let key_of = |s: &str| {
        #[cfg(windows)]
        {
            s.to_lowercase()
        }
        #[cfg(not(windows))]
        {
            s.to_string()
        }
    };
    if used.insert(key_of(filename)) {
        return filename.to_string();
    }
    let (dir, leaf) = match filename.rsplit_once('/') {
        Some((d, f)) => (Some(d), f),
        None => (None, filename),
    };
    let (stem, ext) = match leaf.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, Some(e)),
        _ => (leaf, None),
    };
    let mut counter = 1usize;
    loop {
        let candidate_leaf = match ext {
            Some(e) => format!("{stem} ({counter}).{e}"),
            None => format!("{stem} ({counter})"),
        };
        let candidate = match dir {
            Some(d) => format!("{d}/{candidate_leaf}"),
            None => candidate_leaf,
        };
        if used.insert(key_of(&candidate)) {
            return candidate;
        }
        counter += 1;
    }
}

fn checked_path(dest: &Path, filename: &str) -> Result<PathBuf> {
    let relative = Path::new(filename);
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(ZipExtractError::Unknown(format!(
            "Invalid path: {filename}"
        )));
    }

    let path = dest.join(relative);
    if !path.starts_with(dest) {
        return Err(ZipExtractError::Unknown(format!(
            "Invalid path: {}",
            path.display()
        )));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        io::Write,
        path::{Path, PathBuf},
    };

    use sync_zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    async fn extract_at(
        src: impl AsRef<Path>,
        dest: impl AsRef<Path>,
    ) -> std::result::Result<(), String> {
        super::extract_zip(src, dest, |_, _| {}).await
    }

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "konoasset-new-extractor-{}-{label}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn root_absolute_entry(path: &Path) -> String {
        let parts: Vec<_> = path
            .components()
            .filter_map(|component| match component {
                std::path::Component::Normal(part) => Some(part.to_string_lossy()),
                _ => None,
            })
            .collect();
        format!("/{}", parts.join("/"))
    }

    fn write_zip(path: &Path, build: impl FnOnce(&mut ZipWriter<fs::File>)) {
        let file = fs::File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        build(&mut writer);
        writer.finish().unwrap();
    }

    fn stored_zip_with_flipped_payload(marker: &[u8], entries: &[(&str, &[u8])]) -> Vec<u8> {
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            for (name, bytes) in entries {
                writer.start_file(*name, stored).unwrap();
                writer.write_all(bytes).unwrap();
            }
            writer.finish().unwrap();
        }
        let mut zip = cursor.into_inner();
        let at = zip
            .windows(marker.len())
            .position(|window| window == marker)
            .unwrap();
        zip[at] ^= 0xff;
        zip
    }

    #[tokio::test]
    async fn extracts_fixture_files_and_directories() {
        let tmp = TestDir::new("fixture");
        let dest = tmp.path().join("dest");

        let saw_end = std::sync::atomic::AtomicBool::new(false);
        super::extract_zip("test/normal.zip", &dest, |progress, _| {
            if progress == 1.0 {
                saw_end.store(true, std::sync::atomic::Ordering::Relaxed);
            }
        })
        .await
        .unwrap();
        assert!(saw_end.load(std::sync::atomic::Ordering::Relaxed));

        assert!(dest.join("dummy-dir").is_dir());
        assert_eq!(fs::read(dest.join("dummy1.txt")).unwrap(), b"dummy1");
        assert_eq!(
            fs::read(dest.join("dummy-dir/dummy2.txt")).unwrap(),
            b"dummy2"
        );
    }

    #[tokio::test]
    async fn extracts_many_entries_with_same_bytes() {
        let tmp = TestDir::new("many");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");

        let files: Vec<(String, Vec<u8>)> = (0..64usize)
            .map(|i| {
                let name = format!("dir-{}/file-{i}.bin", i % 8);
                let bytes = (0..i * 4099).map(|j| (j * 31 + i * 7) as u8).collect();
                (name, bytes)
            })
            .collect();
        write_zip(&src, |writer| {
            writer
                .add_directory("empty-dir/", SimpleFileOptions::default())
                .unwrap();
            for (name, bytes) in &files {
                writer
                    .start_file(name, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(bytes).unwrap();
            }
        });

        extract_at(&src, &dest).await.unwrap();

        assert!(dest.join("empty-dir").is_dir());
        for (name, bytes) in &files {
            assert_eq!(&fs::read(dest.join(name)).unwrap(), bytes, "{name}");
        }
    }

    #[tokio::test]
    async fn removes_dest_it_created_when_an_entry_is_corrupt() {
        let tmp = TestDir::new("rollback");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");
        let marker = b"bytes-that-will-not-match-their-checksum";
        fs::write(
            &src,
            stored_zip_with_flipped_payload(
                marker,
                &[
                    ("first.txt", b"first"),
                    ("nested/second.txt", b"second"),
                    ("corrupt.txt", marker),
                ],
            ),
        )
        .unwrap();

        extract_at(&src, &dest).await.unwrap_err();

        assert!(!dest.exists());
    }

    #[tokio::test]
    async fn keeps_preexisting_dest_when_extraction_fails() {
        let tmp = TestDir::new("keep");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("keep.txt"), b"keep").unwrap();
        write_zip(&src, |writer| {
            writer
                .start_file("../evil.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"evil").unwrap();
        });

        extract_at(&src, &dest).await.unwrap_err();

        assert_eq!(fs::read(dest.join("keep.txt")).unwrap(), b"keep");
        assert!(!tmp.path().join("evil.txt").exists());
    }

    #[tokio::test]
    async fn rejects_entry_escaping_dest_without_writing_outside_it() {
        let tmp = TestDir::new("escape");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            writer
                .start_file("inside.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"inside").unwrap();
            writer
                .start_file("../escaped.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"escaped").unwrap();
        });

        extract_at(&src, &dest).await.unwrap_err();

        assert!(!dest.exists());
        let mut left: Vec<_> = fs::read_dir(tmp.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        left.sort();
        assert_eq!(left, ["archive.zip"]);
    }

    #[tokio::test]
    async fn rejects_absolute_path_that_shares_dest_prefix() {
        let tmp = TestDir::new("prefix");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("extract");
        let outside = tmp.path().join("extract-evil").join("pwned.txt");
        // `C:\...` は `:` が消えて相対パスになる。ドライブを除いた `/...` は両 OS でルートのまま残る。
        let entry = root_absolute_entry(&outside);

        write_zip(&src, |writer| {
            writer
                .start_file(entry, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"pwned").unwrap();
        });

        extract_at(&src, &dest).await.unwrap_err();

        assert!(!outside.exists());
        assert!(!dest.exists());
        let mut left: Vec<_> = fs::read_dir(tmp.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        left.sort();
        assert_eq!(left, ["archive.zip"]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn rejects_symlink_that_escapes_dest() {
        let tmp = TestDir::new("symlink");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            writer
                .add_symlink("escape-link", "..", SimpleFileOptions::default())
                .unwrap();
            writer
                .start_file("escape-link/pwned.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"pwned").unwrap();
        });

        extract_at(&src, &dest).await.unwrap_err();

        assert!(!dest.exists());
        assert!(!tmp.path().join("pwned.txt").exists());
    }

    #[test]
    fn reads_available_memory() {
        let bytes = super::available_memory_bytes();
        assert!(bytes.is_some_and(|n| n > 0), "{bytes:?}");
    }

    #[test]
    fn soft_limit_caps_workers_and_keeps_one() {
        let catalog = 1024 * 1024 * 1024;
        let available = 2 * 1024 * 1024 * 1024;
        assert_eq!(super::workers_for(10, 8, Some(available), catalog), 1);
        assert_eq!(super::workers_for(4, 8, None, catalog), 4);
        assert_eq!(super::workers_for(4, 2, Some(u64::MAX), 1024), 2);
    }

    #[tokio::test]
    async fn extracts_shift_jis_names() {
        let tmp = TestDir::new("shift-jis");
        let dest = tmp.path().join("dest");

        extract_at("test/shift-jis.zip", &dest).await.unwrap();

        let file1 = "これはShift-JISでエンコードされたファイル名が正しくデコードされるかを確認するためのファイル1.txt";
        let file2 = "確認用フォルダ/これはShift-JISでエンコードされたファイル名が正しくデコードされるかを確認するためのファイル2.txt";
        assert_eq!(fs::read(dest.join(file1)).unwrap(), b"dummy1");
        assert_eq!(fs::read(dest.join(file2)).unwrap(), b"dummy2");
    }

    #[test]
    fn rejects_zip_exceeding_entry_limit() {
        let tmp = TestDir::new("entry-limit");
        let src = tmp.path().join("many.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            for i in 0..5 {
                writer
                    .start_file(format!("file-{i}.txt"), SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(b"ok").unwrap();
            }
        });
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let limits = super::ExtractLimits {
            max_entries: 3,
            max_file_size: 1024,
            max_total_size: 4096,
        };
        let err = super::extract_zip_blocking_with_limits(&src, &dest, &tx, limits).unwrap_err();
        assert!(err.to_string().contains("entry count"), "unexpected: {err}");
        assert!(!dest.exists());
    }

    #[test]
    fn rejects_zip_exceeding_file_size_limit() {
        let tmp = TestDir::new("file-size-limit");
        let src = tmp.path().join("big.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            writer
                .start_file("big.bin", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(&vec![b'A'; 2048]).unwrap();
        });
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let limits = super::ExtractLimits {
            max_entries: 10,
            max_file_size: 1024,
            max_total_size: 8192,
        };
        let err = super::extract_zip_blocking_with_limits(&src, &dest, &tx, limits).unwrap_err();
        assert!(err.to_string().contains("file size"), "unexpected: {err}");
        assert!(!dest.exists());
    }

    #[test]
    fn rejects_zip_exceeding_total_unpacked_size_limit() {
        let tmp = TestDir::new("total-size-limit");
        let src = tmp.path().join("bomb.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            for i in 0..4 {
                writer
                    .start_file(format!("part-{i}.bin"), SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(&vec![b'B'; 600]).unwrap();
            }
        });
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let limits = super::ExtractLimits {
            max_entries: 10,
            max_file_size: 1024,
            max_total_size: 1500,
        };
        let err = super::extract_zip_blocking_with_limits(&src, &dest, &tx, limits).unwrap_err();
        assert!(
            err.to_string().contains("total unpacked size"),
            "unexpected: {err}"
        );
        assert!(!dest.exists());
    }

    #[tokio::test]
    async fn rejects_any_symlink_entry_cross_platform() {
        let tmp = TestDir::new("symlink-cross");
        let src = tmp.path().join("symlink.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            writer
                .add_symlink("link.txt", "target.txt", SimpleFileOptions::default())
                .unwrap();
        });
        let err = extract_at(&src, &dest).await.unwrap_err();
        assert!(err.contains("Symlink"), "unexpected: {err}");
        assert!(!dest.exists());
    }

    #[tokio::test]
    async fn extracts_dot_slash_entries_and_deduplicates_collisions() {
        let tmp = TestDir::new("dot-slash-dedup");
        let src = tmp.path().join("archive.zip");
        let dest = tmp.path().join("dest");
        write_zip(&src, |writer| {
            writer
                .start_file("./dir/hello.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"first").unwrap();
            writer
                .start_file("dir/HELLO.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"second").unwrap();
        });

        extract_at(&src, &dest).await.unwrap();
        assert_eq!(fs::read(dest.join("dir").join("hello.txt")).unwrap(), b"first");
        #[cfg(windows)]
        assert_eq!(
            fs::read(dest.join("dir").join("HELLO (1).txt")).unwrap(),
            b"second"
        );
    }

    #[tokio::test]
    async fn rejects_mid_path_and_backslash_traversal_entries() {
        for bad_entry in ["sub/../escaped.txt", "..\\escaped.txt", "sub\\..\\escaped.txt"] {
            let tmp = TestDir::new("mid-traversal");
            let src = tmp.path().join("traversal.zip");
            let dest = tmp.path().join("dest");
            write_zip(&src, |writer| {
                writer
                    .start_file(bad_entry, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(b"evil").unwrap();
            });
            let err = extract_at(&src, &dest).await.unwrap_err();
            assert!(
                err.contains("traversal") || err.contains("Invalid path"),
                "expected traversal rejection for {bad_entry}, got: {err}"
            );
            assert!(!dest.exists());
            assert!(!tmp.path().join("escaped.txt").exists());
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn rejects_writing_through_preexisting_junction_inside_dest() {
        let tmp = TestDir::new("junction-escape");
        let outside = tmp.path().join("outside");
        let dest = tmp.path().join("dest");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(&dest).unwrap();
        let link = dest.join("sub");
        let status = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(&link)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(status.success());

        let src = tmp.path().join("archive.zip");
        write_zip(&src, |writer| {
            writer
                .start_file("sub/pwned.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"pwned").unwrap();
        });

        let err = extract_at(&src, &dest).await.unwrap_err();
        assert!(err.contains("escapes destination"), "unexpected: {err}");
        assert!(!outside.join("pwned.txt").exists());
    }
}
