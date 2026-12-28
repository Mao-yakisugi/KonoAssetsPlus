use super::*;
use std::io::{Cursor, Read};

const MAX_BYTES: u64 = 25 * 1024 * 1024;
const MAX_FILES: usize = 200;

fn reject(path: &Path, native: bool) -> Result<()> {
    let suffix = ext(path);
    ensure!(
        !(matches!(
            suffix.as_str(),
            "pyw"
                | "pyc"
                | "bat"
                | "cmd"
                | "ps1"
                | "vbs"
                | "sh"
                | "dll"
                | "so"
                | "dylib"
                | "msi"
                | "scr"
                | "com"
        ) || !native && matches!(suffix.as_str(), "py" | "exe")),
        "Executable file not allowed in plugin: {}",
        filename(path)
    );
    if native {
        executable(path)?;
    }
    Ok(())
}

struct Stage {
    root: tempfile::TempDir,
    count: usize,
    total: u64,
    allow: bool,
}

impl Stage {
    fn add(&mut self, name: &str, reader: impl Read) -> Result<Option<PathBuf>> {
        let normalized = name.replace('\\', "/");
        let rel = relative(&normalized)?;
        if rel
            .split('/')
            .any(|p| matches!(p, "__pycache__" | "__MACOSX"))
        {
            return Ok(None);
        }
        let path = self.root.path().join(rel);
        reject(&path, self.allow)?;
        self.count += 1;
        ensure!(
            self.count <= MAX_FILES,
            "Plugin exceeds max file count (200)"
        );
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut dest = fs::File::create_new(&path)?;
        self.total += std::io::copy(&mut reader.take(MAX_BYTES - self.total + 1), &mut dest)?;
        ensure!(
            self.total <= MAX_BYTES,
            "Plugin exceeds max unpacked size (26214400 bytes)"
        );
        Ok(Some(path))
    }

    fn zip(&mut self, body: &Value) -> Result<()> {
        let encoded = text(&body["zipBase64"]);
        ensure!(!encoded.is_empty(), "zipBase64 is required");
        let bytes = BASE64.decode(encoded)?;
        ensure!(!bytes.is_empty(), "ZIP payload is empty");
        ensure!(
            bytes.len() <= 10 * MIB,
            "ZIP exceeds maximum allowed size (10485760 bytes)"
        );
        let mut archive =
            zip::ZipArchive::new(Cursor::new(bytes)).context("Invalid ZIP archive")?;
        ensure!(
            archive.len() <= MAX_FILES,
            "ZIP exceeds max file count (200)"
        );
        let mut declared = 0;
        for i in 0..archive.len() {
            let file = archive.by_index(i)?;
            ensure!(
                !file.is_symlink(),
                "Symlink entry not allowed in ZIP: {}",
                file.name()
            );
            if file.is_dir() {
                relative(file.name().replace('\\', "/").trim_end_matches('/'))?;
                continue;
            }
            ensure!(
                file.size() <= MAX_BYTES - declared,
                "ZIP exceeds max unpacked size (26214400 bytes)"
            );
            declared += file.size();
            let name = file.name().to_owned();
            self.add(&name, file)?;
        }
        Ok(())
    }

    fn folder(&mut self, body: &Value) -> Result<()> {
        let name = text(&body["folderPath"]);
        ensure!(!name.is_empty(), "folderPath is required");
        let path = Path::new(name);
        ensure!(
            path.is_absolute(),
            "Absolute source folder path is required"
        );
        let root = path
            .ancestors()
            .last()
            .context("Invalid source folder root")?;
        check_path(root, path)?;
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(missing(format!("Source folder not found: {name}")));
            }
            Err(e) => return Err(e.into()),
        };
        ensure!(!meta.is_symlink(), "Symlink folder is not allowed");
        if !meta.is_dir() {
            return Err(missing(format!("Source folder not found: {name}")));
        }
        let src = crate::resolve(path)?;
        validate_source_folder(&src)?;
        ensure!(
            !self.root.path().starts_with(&src),
            "Cannot stage a parent of the temporary directory"
        );
        walk(&src, |rel, p| {
            if !hidden(rel) {
                check_path(&src, p)?;
                if let Some(dest) = self.add(rel, fs::File::open(p)?)? {
                    fs::set_permissions(dest, p.metadata()?.permissions())?;
                }
            }
            Ok(())
        })
    }

    fn files(&mut self, body: &Value) -> Result<()> {
        let files = body["files"]
            .as_array()
            .filter(|v| !v.is_empty())
            .context("No files provided")?;
        ensure!(files.len() <= MAX_FILES, "Too many files (max 200)");
        for e in files {
            ensure!(e.is_object(), "Invalid file entry");
            let name = text(&e["path"]);
            if let Some(b64) = e["contentBase64"].as_str() {
                let data = BASE64
                    .decode(b64)
                    .with_context(|| format!("Invalid base64 for {name}"))?;
                self.add(name, &data[..])?;
            } else {
                let s = e["text"]
                    .as_str()
                    .with_context(|| format!("Missing content for {name}"))?;
                self.add(name, s.as_bytes())?;
            }
        }
        Ok(())
    }

    fn locate(&self) -> Result<PathBuf> {
        let root = self.root.path();
        if root.join("manifest.json").is_file() {
            return Ok(root.to_owned());
        }
        let mut entries = fs::read_dir(root)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| !hidden(filename(p)));
        if let Some(p) = entries.next()
            && entries.next().is_none()
            && p.join("manifest.json").is_file()
        {
            return Ok(p);
        }
        bail!("manifest.json not found at root or single top-level folder")
    }
}

pub(super) fn upload_with_policy(
    dir: &Path,
    method: &str,
    body: &Value,
    allow: bool,
    check_commit: impl FnOnce(bool) -> Result<()>,
) -> Result<Value> {
    let mut stage = Stage {
        root: tempfile::Builder::new()
            .prefix(&format!("kap_{method}_stage_"))
            .tempdir()?,
        count: 0,
        total: 0,
        allow,
    };
    match method {
        "folder" => stage.folder(body)?,
        "files" => stage.files(body)?,
        "zip" => stage.zip(body)?,
        _ => bail!("Unsupported installation method"),
    }
    commit_with_policy(
        dir,
        &stage.locate()?,
        body["overwrite"] == true,
        allow,
        CommitOrigin::Manual,
        check_commit,
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CommitOrigin {
    Bundled,
    Manual,
}

fn parse_version_parts(raw: &str) -> Option<(Vec<u64>, Option<Vec<String>>)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    if trimmed.is_empty() {
        return None;
    }
    let no_build = trimmed.split('+').next()?;
    let (core, pre) = match no_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (no_build, None),
    };
    let nums: Vec<u64> = core
        .split('.')
        .map(|part| part.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    if nums.is_empty() {
        return None;
    }
    let pre_parts = pre.map(|p| p.split('.').map(str::to_owned).collect::<Vec<_>>());
    Some((nums, pre_parts))
}

fn compare_versions(installed: &str, bundled: &str) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering;
    let (a_nums, a_pre) = parse_version_parts(installed)?;
    let (b_nums, b_pre) = parse_version_parts(bundled)?;
    let len = a_nums.len().max(b_nums.len());
    for i in 0..len {
        let av = *a_nums.get(i).unwrap_or(&0);
        let bv = *b_nums.get(i).unwrap_or(&0);
        match av.cmp(&bv) {
            Ordering::Equal => continue,
            ord => return Some(ord),
        }
    }
    match (a_pre, b_pre) {
        (None, None) => Some(Ordering::Equal),
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(_), None) => Some(Ordering::Less),
        (Some(ap), Some(bp)) => {
            for (ai, bi) in ap.iter().zip(bp.iter()) {
                let ord = match (ai.parse::<u64>(), bi.parse::<u64>()) {
                    (Ok(an), Ok(bn)) => an.cmp(&bn),
                    _ => ai.cmp(bi),
                };
                if ord != Ordering::Equal {
                    return Some(ord);
                }
            }
            Some(ap.len().cmp(&bp.len()))
        }
    }
}

/// 同梱公式プラグインの自動同期および `updateAvailable` 判定の単一正本。
/// - 手動導入済み（`installOrigin == "manual"`）は保護
/// - 作者（出所）が異なる場合は保護
/// - 導入済みバージョンが新しい（または比較不能）場合はダウングレード防止で保護
/// - 前回配布した公式ハッシュ（`bundledHash`）から変更されている場合はユーザー改変として保護
/// - 同一バージョンかつ `bundledHash` 未記録（旧形式）の場合は旧公式版とユーザー改変を区別できないため自動置換を保留
fn is_safe_bundled_update(
    inst_m: &Value,
    bundled_m: &Value,
    inst_hash: Option<&str>,
    bundled_hash: Option<&str>,
    state_entry: &Value,
) -> bool {
    if state_entry["installOrigin"] == "manual" {
        return false;
    }
    let inst_author = text(&inst_m["author"]);
    let bundled_author = text(&bundled_m["author"]);
    if inst_author != bundled_author {
        return false;
    }
    if let (Some(ih), Some(bh)) = (inst_hash, bundled_hash)
        && ih == bh
    {
        return false;
    }
    let recorded = state_entry["bundledHash"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match compare_versions(text(&inst_m["version"]), text(&bundled_m["version"])) {
        Some(std::cmp::Ordering::Less) => recorded.is_none() || inst_hash == recorded,
        Some(std::cmp::Ordering::Equal) => recorded.is_some() && inst_hash == recorded,
        _ => false,
    }
}

fn backup_legacy_plugin_dir(dir: &Path, pid: &str, version: &str, src: &Path) -> Result<PathBuf> {
    let backups_root = dir.join(".bundled_backups");
    fs::create_dir_all(&backups_root)?;
    let safe_ver: String = version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut backup_dir = backups_root.join(format!("{pid}_{safe_ver}_{ts}"));
    let mut seq = 1u32;
    while backup_dir.exists() {
        backup_dir = backups_root.join(format!("{pid}_{safe_ver}_{ts}_{seq}"));
        seq += 1;
    }
    check_path(dir, &backup_dir)?;
    fs::create_dir_all(&backup_dir)?;
    walk(src, |rel, p| {
        relative(rel)?;
        let dst = backup_dir.join(rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(p, &dst)?;
        Ok(())
    })?;
    Ok(backup_dir)
}

fn record_bundled_origin(dir: &Path, pid: &str, digest: &str) -> Result<()> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut data = state_locked(dir)?;
    let item = entry(&mut data, pid);
    if item["installOrigin"] == "manual" {
        return Ok(());
    }
    if item["installOrigin"] != "bundled" || item["bundledHash"] != digest {
        item["installOrigin"] = json!("bundled");
        item["bundledHash"] = json!(digest);
        save_locked(dir, &data)?;
    }
    Ok(())
}

fn summary(m: &Value) -> Value {
    json!({"id":m["id"],"name":m["name"],"version":m["version"],"author":m["author"],
        "homepage":m["homepage"],"sourceKind":m["sourceKind"],"permissions":m["permissions"]})
}

fn commit(
    dir: &Path,
    root: &Path,
    overwrite: bool,
    allow: bool,
    origin: CommitOrigin,
) -> Result<Value> {
    commit_with_policy(dir, root, overwrite, allow, origin, |_| Ok(()))
}

fn commit_with_policy(
    dir: &Path,
    root: &Path,
    overwrite: bool,
    allow: bool,
    origin: CommitOrigin,
    check_commit: impl FnOnce(bool) -> Result<()>,
) -> Result<Value> {
    let (manifest, warnings) = parse(root)?;
    let native = manifest["runtime"] == "native";
    ensure!(
        !native || allow,
        "Native plugins require enabling 'Allow native plugins' in settings before installation"
    );
    let pid = text(&manifest["id"]);
    let dest = dir.join(pid);
    check_path(dir, &dest)?;
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let existed = dest.exists();
    if existed && !overwrite {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("Plugin '{pid}' is already installed"),
        )
        .into());
    }
    ensure!(!existed || dest.is_dir(), "Destination must be a directory");
    let tmp = tempfile::Builder::new()
        .prefix(".install_")
        .tempdir_in(dir)?;
    let new = tmp.path().join(pid);
    let backup = tmp.path().join("backup-dir.old");
    fs::create_dir(&new)?;
    let mut count = 0;
    let mut bytes = 0;
    walk(root, |rel, p| {
        relative(rel)?;
        reject(p, native)?;
        let suffix = ext(p);
        let copy = media::mime(&suffix).is_some()
            || matches!(suffix.as_str(), "md" | "txt")
            || native && matches!(suffix.as_str(), "py" | "exe" | "mjs" | "cjs");
        if hidden(rel) || !copy {
            return Ok(());
        }
        count += 1;
        ensure!(count <= MAX_FILES, "Plugin exceeds max file count (200)");
        ensure!(
            p.metadata()?.len() <= MAX_BYTES - bytes,
            "Plugin exceeds max unpacked size (26214400 bytes)"
        );
        let path = new.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        bytes += fs::copy(p, path)?;
        ensure!(
            bytes <= MAX_BYTES,
            "Plugin exceeds max unpacked size (26214400 bytes)"
        );
        Ok(())
    })?;
    ensure!(
        parse(&new)?.0 == manifest,
        "Manifest changed during installation"
    );
    let digest = hash(&new)?;
    #[cfg(test)]
    crate::library_io::pause_for_test("plugins_install_before_commit");
    check_commit(native)?;
    let mut data = state_locked(dir)?;
    let item = entry(&mut data, pid);
    if !existed || native || item.get("trust").is_some() {
        *item = json!({"enabled":false,"storage":item["storage"]});
        if existed && native {
            item["trust"] = json!({"runtime":"native","approved":false});
        }
    }
    match origin {
        CommitOrigin::Bundled => {
            item["installOrigin"] = json!("bundled");
            item["bundledHash"] = json!(digest);
        }
        CommitOrigin::Manual => {
            item["installOrigin"] = json!("manual");
            if let Some(obj) = item.as_object_mut() {
                obj.remove("bundledHash");
            }
        }
    }
    let enabled = item["enabled"] == true;
    if existed {
        fs::rename(&dest, &backup)?;
    }
    let outcome = (|| -> Result<()> {
        fs::rename(&new, &dest)?;
        if let Err(e) = save_locked(dir, &data) {
            fs::rename(&dest, &new)?;
            return Err(e);
        }
        Ok(())
    })();
    if let Err(e) = outcome {
        if existed && let Err(restore) = fs::rename(&backup, &dest) {
            let kept = tmp.keep();
            bail!(
                "Rollback failed: {restore}. Backup retained at {}",
                kept.display()
            );
        }
        return Err(e);
    }
    let mut result = summary(&manifest);
    let fields = json!({"ok":true,"runtime":manifest["runtime"],"provenance":provenance(&manifest,false),
        "enabled":enabled,"overwritten":existed,"contentHash":digest,"warnings":warnings});
    if let (Some(dst), Some(src)) = (result.as_object_mut(), fields.as_object()) {
        dst.extend(src.clone());
    }
    Ok(result)
}

fn pack(root: &Path) -> Result<(PathBuf, Value)> {
    let mut dir = root.to_owned();
    check_path(root, root).context("Invalid bundled plugin directory")?;
    let nested = root.join("bundled_plugins");
    if !dir.join("pack.json").is_file()
        && check_path(root, &nested).is_ok()
        && nested.join("pack.json").is_file()
    {
        dir = nested;
    }
    let file = dir.join("pack.json");
    check_path(&dir, &file).context("Invalid bundled plugin index")?;
    let meta=fs::read(file).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).filter(Value::is_object)
        .unwrap_or_else(||json!({"description":"本家 KonoAsset のアップデート互換性を保ったまま便利機能を追加できる公式同梱プラグイン集です。"}));
    Ok((dir, meta))
}

pub(super) fn official(bundled: Option<&Path>) -> BTreeMap<String, String> {
    let Some((dir, _)) = bundled.and_then(|root| pack(root).ok()) else {
        return BTreeMap::new();
    };
    dirs(&dir)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| {
            let (m, _) = parse(&path).ok()?;
            Some((text(&m["id"]).to_owned(), hash(&path).ok()?))
        })
        .collect()
}

fn is_retired(meta: &Value, pid: &str) -> bool {
    meta["plugins"][pid]["retired"] == true
}

pub(super) fn bundled_list(dir: &Path, bundled: &Path) -> Result<Value> {
    let (root, meta) = pack(bundled)?;
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let data = state_locked(dir)?;
    let installed = dirs(dir)?
        .into_iter()
        .filter_map(|p| {
            let (m, _) = parse(&p).ok()?;
            let digest = hash(&p).ok();
            Some((text(&m["id"]).to_owned(), (m, digest)))
        })
        .collect::<BTreeMap<_, _>>();
    let mut items = vec![];
    for p in dirs(&root)? {
        let Ok((m, warnings)) = parse(&p) else {
            continue;
        };
        let pid = text(&m["id"]);
        if is_retired(&meta, pid) {
            continue;
        }
        let extra = &meta["plugins"][pid];
        let inst = installed.get(pid);
        let version = inst.map(|(v, _)| text(&v["version"])).unwrap_or_default();
        let bundled_digest = hash(&p).ok();
        let update_available = inst.is_some_and(|(inst_m, inst_digest)| {
            is_safe_bundled_update(
                inst_m,
                &m,
                inst_digest.as_deref(),
                bundled_digest.as_deref(),
                &data[pid],
            )
        });
        let mut item = summary(&m);
        let fields = json!({"description":m["description"],"permissionDetails":details(&m),
            "category":default(&extra["category"],"utility"),"defaultEnabled":extra["defaultEnabled"].as_bool().unwrap_or(true),
            "installed":inst.is_some(),"installedVersion":version,"updateAvailable":update_available,
            "enabled":inst.is_some()&&data[pid]["enabled"]==true,"storageInfo":info(&data[pid]["storage"]),"warnings":warnings});
        let item_obj = item
            .as_object_mut()
            .ok_or_else(|| anyhow::anyhow!("Plugin summary is not a JSON object"))?;
        let fields_obj = fields
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("Plugin fields is not a JSON object"))?;
        item_obj.extend(fields_obj.clone());
        items.push(item);
    }
    Ok(
        json!({"packId":default(&meta["packId"],"konoasset-plus-official-pack"),"name":default(&meta["name"],"公式プラグインまとめセット"),
        "version":default(&meta["version"],"1.0.0"),"description":text(&meta["description"]),"bundledDir":root,
        "items":items,"installedCount":items.iter().filter(|v|v["installed"]==true).count(),"totalCount":items.len()}),
    )
}

pub(super) fn bundled_install(dir: &Path, bundled: &Path, body: &Value) -> Result<Value> {
    let (root, meta) = pack(bundled)?;
    if !root.is_dir() {
        return Err(missing(format!(
            "Bundled plugins directory not found: {}",
            root.display()
        )));
    }
    let mut available = BTreeMap::new();
    for p in dirs(&root)? {
        if !p.join("manifest.json").is_file() {
            continue;
        }
        let (m, _) = parse(&p)?;
        let pid = text(&m["id"]);
        ensure!(
            available.insert(pid.to_owned(), p).is_none(),
            "Duplicate bundled plugin ID: {pid}"
        );
    }
    let ids = if body["pluginIds"].is_null() {
        available
            .keys()
            .map(String::as_str)
            .filter(|pid| !is_retired(&meta, pid))
            .collect::<Vec<_>>()
    } else {
        body["pluginIds"]
            .as_array()
            .context("pluginIds must be an array")?
            .iter()
            .map(|v| id(text(v)))
            .collect::<Result<Vec<_>>>()?
    };
    let mut installed = vec![];
    let mut skipped = vec![];
    for pid in ids {
        let path = available
            .get(pid)
            .ok_or_else(|| missing(format!("Bundled plugin not found: {pid}")))?;
        let mut item = match commit(
            dir,
            path,
            body["overwrite"] != false,
            false,
            CommitOrigin::Bundled,
        ) {
            Ok(item) => item,
            Err(e) if is_conflict(&e) => {
                skipped.push(pid);
                continue;
            }
            Err(e) => return Err(e),
        };
        if body["enable"]
            .as_bool()
            .unwrap_or(meta["plugins"][pid]["defaultEnabled"] != false)
        {
            enable(dir, pid, true, false)?;
            item["enabled"] = json!(true);
        }
        installed.push(item);
    }
    Ok(json!({"ok":true,"installed":installed,"installedCount":installed.len(),"skipped":skipped}))
}

/// 初回導入・アップデート時の増分公式プラグイン配布を行う。
/// ユーザーが手動で削除した過去配布済みプラグインは復活させず、
/// 未配布の新規公式プラグイン追加と、既存インストール済み公式プラグインのバージョン更新のみ実行する。
pub(super) fn bundled_sync(
    dir: &Path,
    bundled: &Path,
    already_initialized: bool,
    seeded_ids: &[String],
) -> Result<(Vec<String>, bool)> {
    let (root, meta) = pack(bundled)?;
    if !root.is_dir() {
        return Ok((seeded_ids.to_vec(), false));
    }
    let mut prev: std::collections::BTreeSet<String> = seeded_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let mut seeded = prev.clone();
    if already_initialized && seeded.is_empty() {
        if let Some(plugins) = meta["plugins"].as_object() {
            for (pid, info) in plugins {
                if info["legacyInitial"] == true {
                    seeded.insert(pid.clone());
                }
            }
        }
        for p in dirs(dir)? {
            if let Ok((m, _)) = parse(&p) {
                let pid = text(&m["id"]);
                if !pid.is_empty() {
                    seeded.insert(pid.to_owned());
                }
            }
        }
    }
    let mut touched = false;
    for p in dirs(&root)? {
        if !p.join("manifest.json").is_file() {
            continue;
        }
        let Ok((m, _)) = parse(&p) else {
            continue;
        };
        let pid = text(&m["id"]);
        if pid.is_empty() {
            continue;
        }
        if is_retired(&meta, pid) {
            seeded.insert(pid.to_owned());
            continue;
        }
        let dest = dir.join(pid);
        if dest.is_dir() {
            seeded.insert(pid.to_owned());
            if let Ok((inst_m, _)) = parse(&dest) {
                let inst_digest = hash(&dest).ok();
                let bundled_digest = hash(&p).ok();
                let state_entry = {
                    let lock = state_lock(dir)?;
                    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    state_locked(dir)?[pid].clone()
                };
                if is_safe_bundled_update(
                    &inst_m,
                    &m,
                    inst_digest.as_deref(),
                    bundled_digest.as_deref(),
                    &state_entry,
                ) {
                    let has_recorded_hash = state_entry["bundledHash"]
                        .as_str()
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty());
                    if !has_recorded_hash {
                        let _ = backup_legacy_plugin_dir(dir, pid, text(&inst_m["version"]), &dest)?;
                    }
                    commit(dir, &p, true, false, CommitOrigin::Bundled)?;
                    touched = true;
                } else if inst_digest.is_some()
                    && inst_digest == bundled_digest
                    && text(&inst_m["author"]) == text(&m["author"])
                    && state_entry["installOrigin"] != "manual"
                    && let Some(ref digest) = bundled_digest
                {
                    record_bundled_origin(dir, pid, digest)?;
                }
            }
            continue;
        }
        if !seeded.contains(pid) {
            commit(dir, &p, false, false, CommitOrigin::Bundled)?;
            if meta["plugins"][pid]["defaultEnabled"] != false {
                enable(dir, pid, true, false)?;
            }
            seeded.insert(pid.to_owned());
            touched = true;
        }
    }
    if !already_initialized {
        prev.clear();
    }
    let changed = !already_initialized || touched || seeded != prev;
    Ok((seeded.into_iter().collect(), changed))
}

fn is_system_dir(path: &Path) -> bool {
    if path.parent().is_none() {
        return true;
    }
    #[cfg(windows)]
    {
        let norm = path.to_string_lossy().to_ascii_lowercase();
        let norm = norm.strip_prefix(r"\\?\").unwrap_or(&norm);
        let mut forbidden: Vec<String> = [
            "WINDIR",
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramData",
        ]
        .into_iter()
        .filter_map(|k| std::env::var(k).ok())
        .map(|v| v.to_ascii_lowercase())
        .collect();
        forbidden.extend([
            r"c:\windows".to_owned(),
            r"c:\program files".to_owned(),
            r"c:\program files (x86)".to_owned(),
            r"c:\programdata".to_owned(),
        ]);
        forbidden.iter().any(|sys| {
            let sys = sys.trim_end_matches(['\\', '/']);
            !sys.is_empty()
                && (norm == sys
                    || norm
                        .strip_prefix(sys)
                        .is_some_and(|rest| rest.starts_with('\\') || rest.starts_with('/')))
        })
    }
    #[cfg(not(windows))]
    {
        const FORBIDDEN: &[&str] = &[
            "/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/proc", "/sys", "/dev", "/var",
            "/boot", "/root", "/System", "/Library",
        ];
        FORBIDDEN.iter().any(|sys| path.starts_with(sys))
    }
}

fn validate_source_folder(src: &Path) -> Result<()> {
    ensure!(
        !is_system_dir(src),
        "System directory or drive root is not allowed"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage() -> Result<Stage> {
        Ok(Stage {
            root: tempfile::tempdir()?,
            count: 0,
            total: 0,
            allow: false,
        })
    }

    #[test]
    fn stage_reports_written_files_and_skips_metadata() -> Result<()> {
        let mut stage = stage()?;
        for name in ["__MACOSX/data.txt", "pkg/__pycache__/data.txt"] {
            assert!(stage.add(name, &b"ignored"[..])?.is_none());
            assert!(!stage.root.path().join(name).exists());
        }
        assert_eq!((stage.count, stage.total), (0, 0));
        let dest = stage.add("pkg/data.txt", &b"ok"[..])?.unwrap();
        assert_eq!(dest, stage.root.path().join("pkg/data.txt"));
        assert_eq!(fs::read(dest)?, b"ok");
        assert_eq!((stage.count, stage.total), (1, 2));
        Ok(())
    }

    #[test]
    fn folder_copies_permissions_only_for_staged_files() -> Result<()> {
        let source = tempfile::tempdir()?;
        let file = source.path().join("manifest.json");
        fs::write(&file, b"{}")?;
        fs::create_dir(source.path().join("__MACOSX"))?;
        fs::write(source.path().join("__MACOSX/metadata.txt"), b"ignored")?;
        let original = file.metadata()?.permissions();
        let mut readonly = original.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&file, readonly)?;
        let mut stage = stage()?;
        let result = stage.folder(&json!({"folderPath":source.path()}));
        fs::set_permissions(&file, original.clone())?;
        result?;
        let dest = stage.root.path().join("manifest.json");
        let copied = dest.metadata()?.permissions();
        fs::set_permissions(dest, original)?;
        assert!(copied.readonly());
        assert!(!stage.root.path().join("__MACOSX").exists());
        assert_eq!(stage.count, 1);
        Ok(())
    }

    #[test]
    fn folder_install_rejects_linked_parent_before_staging() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let parent = tmp.path().join("parent");
        let link = tmp.path().join("link");
        fs::create_dir_all(parent.join("source"))?;
        fs::write(parent.join("source/manifest.json"), b"{}")?;
        #[cfg(windows)]
        {
            let result = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/j"])
                .arg(&link)
                .arg(&parent)
                .output()?;
            assert!(result.status.success(), "mklink /j failed: {result:?}");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&parent, &link)?;
        let mut stage = stage()?;
        let result = stage.folder(&json!({"folderPath":link.join("source")}));
        #[cfg(windows)]
        fs::remove_dir(&link)?;
        assert!(result.is_err());
        assert_eq!(stage.count, 0);
        stage.folder(&json!({"folderPath":parent.join("source")}))?;
        assert_eq!(stage.count, 1);
        Ok(())
    }

    #[test]
    fn folder_install_rejects_drive_root_system_dir_and_symlinks() -> Result<()> {
        let mut stage = stage()?;
        #[cfg(windows)]
        {
            assert!(stage.folder(&json!({"folderPath": "C:\\"})).is_err());
            assert!(stage.folder(&json!({"folderPath": "C:\\Windows"})).is_err());
        }
        #[cfg(not(windows))]
        {
            assert!(stage.folder(&json!({"folderPath": "/"})).is_err());
            assert!(stage.folder(&json!({"folderPath": "/etc"})).is_err());
        }
        let tmp = tempfile::tempdir()?;
        let src = tmp.path().join("plugin_src");
        fs::create_dir_all(&src)?;
        let file = src.join("manifest.json");
        fs::write(&file, b"{}")?;
        fs::hard_link(&file, tmp.path().join("hardlink.json"))?;
        assert!(stage.folder(&json!({"folderPath": src})).is_err());
        Ok(())
    }
}
