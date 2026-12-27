use super::*;
use std::{io, sync::LazyLock};

fn permitted(ctx: &Context, path: &Path) -> bool {
    allowed(ctx, path)
        && matches!(
            extension(path).as_str(),
            ".zip"
                | ".7z"
                | ".rar"
                | ".unitypackage"
                | ".vrm"
                | ".fbx"
                | ".psd"
                | ".blend"
                | ".png"
                | ".jpg"
                | ".jpeg"
                | ".webp"
                | ".obj"
                | ".glb"
                | ".gltf"
                | ".wav"
                | ".mp3"
                | ".ogg"
                | ".pdf"
        )
}

struct Copy {
    src: PathBuf,
    dest: PathBuf,
    sha: String,
    removed: bool,
}

// 保存が完了するまで新規ファイルを記録する。失敗時にも既存ファイルを上書きしない。
struct Pending<'a> {
    ctx: &'a Context,
    dirs: Vec<PathBuf>,
    files: Vec<Copy>,
    committed: bool,
}

impl<'a> Pending<'a> {
    fn new(ctx: &'a Context) -> Self {
        Self {
            ctx,
            dirs: vec![],
            files: vec![],
            committed: false,
        }
    }
    fn check(&self, path: &Path) -> Result<()> {
        if path.starts_with(&self.ctx.library_root) {
            check_path(&self.ctx.library_root, path)
        } else {
            ensure!(allowed(self.ctx, path), "許可された保存先の範囲外です");
            Ok(())
        }
    }
    fn directory(&mut self, dir: &Path, exclusive: bool) -> Result<()> {
        self.check(dir)?;
        if exclusive || !dir.exists() {
            self.ctx.check_import()?;
            let parent = dir.parent().context("保存先が不正です")?;
            fs::create_dir_all(parent)?;
            self.check(dir)?;
            fs::create_dir(dir)?;
            self.dirs.push(dir.to_owned());
        }
        self.check(dir)
    }
    fn copy(&mut self, src: &Path, dir: &Path, sha: &str) -> Result<PathBuf> {
        self.directory(dir, false)?;
        ensure!(permitted(self.ctx, src), "Source changed during copy");
        self.ctx.check_import()?;
        let dest = copy_unique(src, dir)?;
        self.files.push(Copy {
            src: src.to_owned(),
            dest: dest.clone(),
            sha: sha.to_owned(),
            removed: false,
        });
        self.check(&dest)?;
        ensure!(hash(&dest)? == sha, "Source changed during copy");
        Ok(dest)
    }
    fn remove_source(&mut self, index: usize) -> Result<()> {
        let copy = &self.files[index];
        self.check(&copy.dest)?;
        ensure!(
            permitted(self.ctx, &copy.src)
                && hash(&copy.dest)? == copy.sha
                && hash(&copy.src)? == copy.sha,
            "Source changed during copy"
        );
        self.ctx.check_import()?;
        ensure!(permitted(self.ctx, &copy.src), "Source changed during copy");
        fs::remove_file(&copy.src)?;
        self.files[index].removed = true;
        Ok(())
    }
    fn restore(&self, copy: &Copy) -> Result<()> {
        ensure!(permitted(self.ctx, &copy.src), "復元先が変更されました");
        let mut file =
            tempfile::NamedTempFile::new_in(copy.src.parent().context("復元先が不正です")?)?;
        io::copy(&mut fs::File::open(&copy.dest)?, &mut file)?;
        file.as_file().sync_all()?;
        ensure!(hash(file.path())? == copy.sha, "復元元が変更されました");
        file.persist_noclobber(&copy.src)?;
        Ok(())
    }
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if self.committed || self.ctx.check_import().is_err() {
            return;
        }
        for copy in self.files.iter().rev() {
            if self.check(&copy.dest).is_ok()
                && hash(&copy.dest).is_ok_and(|h| h == copy.sha)
                && (!copy.removed || self.restore(copy).is_ok())
            {
                let _ = fs::remove_file(&copy.dest);
            }
        }
        for path in self.dirs.iter().rev() {
            if self.check(path).is_ok() {
                let _ = fs::remove_dir(path);
            }
        }
    }
}

pub(super) fn auto_link(ctx: &Context, body: &Value) -> Result<(u16, Value)> {
    static ITEM: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"/items/([0-9]+)").expect("valid BOOTH item regex literal")
    });
    let bad = |error: &str| Ok((400, json!({"ok":false,"error":error})));
    let filename = string(&body["filename"]).trim();
    if filename.is_empty() {
        return bad("filename is required");
    }
    let src = local(filename);
    if !permitted(ctx, &src) {
        return bad("source path is outside allowed directories");
    }
    if !src.is_file() {
        return bad(&format!("file not found: {}", src.display()));
    }
    let id = ["referrer", "url"]
        .into_iter()
        .find_map(|k| ITEM.captures(string(&body[k])).map(|m| m[1].to_owned()));
    let sha = hash(&src)?;
    let plugin = config::plugin(&ctx.config);
    let base = plugin
        .join("libraries")
        .join(ctx.library_id.as_deref().context("ライブラリ未接続")?);
    let log = base.join("auto_linked_downloads.json");
    check_path(&plugin, &log)?;
    let before = if log.try_exists()? {
        Some(fs::read(&log)?)
    } else {
        None
    };
    let mut records: Vec<Value> = before
        .as_deref()
        .map(serde_json::from_slice)
        .transpose()
        .context("Cannot read download history")?
        .unwrap_or_default();
    if records.iter().any(|item| item["sha256"] == sha) {
        return Ok((
            200,
            json!({"ok":true,"duplicate":true,"sha256":sha,"booth_id":id}),
        ));
    }
    let mode = string(&body["mode"]);
    let mode = if mode.is_empty() { "copy" } else { mode };
    if !matches!(mode, "copy" | "move" | "move_backup") {
        return bad(&format!("invalid mode: {mode}"));
    }
    ctx.check_import()?;
    let mut pending = Pending::new(ctx);
    let dir = base.join("inbox_downloads").join(
        id.as_ref()
            .map(|id| format!("booth_{id}"))
            .unwrap_or_else(|| "other".into()),
    );
    let dest = pending.copy(&src, &dir, &sha)?;
    if mode == "move_backup" {
        let original = src
            .parent()
            .context("コピー元が不正です")?
            .join("_KonoAssets_originals");
        pending.copy(&src, &original, &sha)?;
    }
    let entry =
        json!({"timestamp":crate::now(),"booth_id":id,"stored_path":dest,"sha256":sha,"mode":mode});
    records.insert(0, entry.clone());
    let mut tmp = tempfile::NamedTempFile::new_in(&base)?;
    serde_json::to_writer_pretty(&mut tmp, &records)?;
    tmp.as_file().sync_all()?;
    if mode != "copy" {
        pending.remove_source(0)?;
    }
    ctx.check_import()?;
    check_path(&plugin, &log)?;
    if let Some(original) = before {
        ensure!(fs::read(&log)? == original, "外部で履歴が変更されました");
        tmp.persist(log)?;
    } else {
        tmp.persist_noclobber(log)?;
    }
    pending.committed = true;
    Ok((200, json!({"ok":true,"duplicate":false,"entry":entry})))
}

fn fallback<'a>(entry: &'a Value, key: &str, default: &'a str) -> &'a str {
    entry[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .unwrap_or(default)
        .trim()
}

pub(super) fn import(ctx: &Context, body: &Value) -> Result<(u16, Value)> {
    let entries = body["entries"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    ensure!(
        !flag(body, "entries", false) || body["entries"].is_array(),
        "entries must be a list"
    );
    let kind = fallback(body, "assetType", "AvatarWearable");
    let archive = flag(body, "archiveOriginal", true);
    let moved = flag(body, "moveOriginal", false);
    ctx.check_import()?;
    ensure!(
        store::ASSET_TYPE_FILES
            .iter()
            .any(|(name, _)| *name == kind),
        "Unknown assetType: {kind}"
    );
    let root = &ctx.library_root;
    let all = store::list_all_assets(root)?;
    let known: Vec<_> = all
        .iter()
        .filter(|a| a["assetType"] == "Avatar")
        .map(|a| string(&a["description"]["name"]).trim())
        .collect();
    let plugin = config::plugin(&ctx.config);
    let rules = assets::load_rules(&plugin)?;
    let groups = assets::load_groups(&plugin)?;
    let default_filter = crate::boxes::Filter::new(&Value::Null);
    let filter = crate::boxes::Filter::new(&ctx.config);
    let mut snapshot = store::load_raw(root, kind)?;
    let created_at = chrono::Utc::now().timestamp_millis();
    let mut imported = vec![];
    let mut pending = Pending::new(ctx);
    let mut count = 0;
    for entry in entries {
        ensure!(entry.is_object(), "entries must be a list of objects");
        let existing = string(&entry["existingAssetId"]).trim();
        if !existing.is_empty()
            && (uuid::Uuid::parse_str(existing).is_err()
                || !all.iter().any(|a| a["id"] == existing))
        {
            return Ok((
                404,
                json!({"error":format!("Asset not found in KonoAsset: {existing}")}),
            ));
        }
        let raw = string(&entry["localPath"]).trim();
        let path = if raw.is_empty() {
            PathBuf::new()
        } else {
            local(raw)
        };
        if !raw.is_empty()
            && ((archive && !permitted(ctx, &path))
                || (crate::config::is_test_port(&ctx.config) && !allowed(ctx, &path)))
        {
            return Ok((
                400,
                json!({"error":"source path is outside allowed directories"}),
            ));
        }
        let filename = fallback(
            entry,
            "fileName",
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default(),
        );
        let title = fallback(
            entry,
            "title",
            Path::new(filename)
                .file_stem()
                .and_then(|n| n.to_str())
                .unwrap_or("Imported Asset"),
        );
        let creator = fallback(entry, "creator", "Unknown");
        let shop = fallback(entry, "shopType", "unknown");
        let bid = booth::booth_id(&entry["boothItemId"]);
        let mut source = string(&entry["sourceUrl"]).trim().to_owned();
        if shop == "booth" || bid.is_some() {
            source = booth::normalize_url(&source, bid);
        }
        let id = if existing.is_empty() {
            let tags = if matches!(shop, "booth" | "vtyle") {
                vec![format!("shop:{}", shop.to_uppercase())]
            } else {
                vec![]
            };
            let pseudo = json!({"id":"","assetType":kind,"category":"","description":{"name":title,"creator":creator,"tags":tags,"memo":source}});
            let auto = assets::suggest_import(&pseudo, &rules, &known, &groups);
            let mut tags = vec!["DL自動インポート"];
            if shop == "vtyle" {
                tags.push("shop:VTYLE")
            }
            let prefix = match shop {
                "booth" => "BOOTH",
                "vtyle" => "VTYLE",
                _ => "URL",
            };
            let memo = if source.is_empty() {
                String::new()
            } else {
                format!("{prefix}: {source}")
            };
            let record = booth::record(
                kind,
                json!({"name":title,"creator":creator,"tags":tags,"memo":memo,"boothItemId":bid,"createdAt":created_at}),
                string(&auto["suggestedCategory"]),
                &auto,
                true,
            );
            let id = string(&record["id"]).to_owned();
            pending.directory(&root.join("data").join(&id), true)?;
            snapshot.data["data"]
                .as_array_mut()
                .context("Invalid v3 data")?
                .push(record);
            count += 1;
            id
        } else {
            existing.to_owned()
        };
        let sensitive = json!({"name":title,"tags":[filename],"memo":source});
        let adult = flag(entry, "isAdult", false)
            || flag(entry, "is_adult", false)
            || default_filter.sensitive(&sensitive)
            || filter.sensitive(&sensitive);
        imported.push(json!({"assetId":id,"createdNew":existing.is_empty(),"name":title,"shopType":shop,"sourceUrl":source,"localPath":path,
            "downloadDate":string(&entry["downloadDate"]).trim(),"isAdult":adult}));
    }
    let mut archived = vec![];
    let tx = ctx.conn()?.unchecked_transaction()?;
    for item in &imported {
        let id = string(&item["assetId"]);
        let mut patch = json!({});
        for (key, column) in [
            ("sourceUrl", "booth_shop_url"),
            ("downloadDate", "purchase_date"),
            ("isAdult", "is_adult"),
        ] {
            if flag(item, key, false) {
                patch[column] = item[key].clone();
            }
        }
        if patch != json!({}) {
            assets::upsert_extra(&tx, id, &patch)?;
        }
        if item["isAdult"] == true {
            booth::mark_adult(&tx, id)?;
        }
        let src = Path::new(string(&item["localPath"]));
        if archive && !src.as_os_str().is_empty() && permitted(ctx, src) && src.is_file() {
            let dir = root.join("data").join(id).join("_originals");
            let sha = hash(src)?;
            let size = src.metadata()?.len();
            let dest = pending.copy(src, &dir, &sha)?;
            if moved {
                pending.remove_source(pending.files.len() - 1)?;
            }
            archived.push(json!({"assetId":id,"srcPath":src,"destPath":dest,
                "fileName":dest.file_name().unwrap_or_default().to_string_lossy(),"moved":moved,"sizeBytes":size,"sha256":sha}));
        }
    }
    let backup = if count > 0 {
        ctx.save_raw(kind, &snapshot, "download_history_import", false, true)?
    } else {
        Value::Null
    };
    if let Err(err) = ctx.check_import().and_then(|_| Ok(tx.commit()?)) {
        if count > 0 {
            pending.committed = true;
            ctx.rollback_raw(kind, &snapshot, false)?;
            pending.committed = false;
        }
        return Err(err);
    }
    pending.committed = true;
    Ok((
        200,
        json!({"importedCount":imported.len(),"createdNewCount":count,"archivedFilesCount":archived.len(),
        "items":imported,"archivedFiles":archived,"backup":backup}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_link_rejects_outside_paths_and_disallowed_extensions() -> Result<()> {
        let _lock = crate::config::TEST_ROOT_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let temp = tempfile::tempdir()?;
        let prev = std::env::var_os("KONOASSET_TEST_ROOT");
        unsafe {
            std::env::set_var("KONOASSET_TEST_ROOT", temp.path());
        }
        struct Guard(Option<std::ffi::OsString>);
        impl Drop for Guard {
            fn drop(&mut self) {
                unsafe {
                    match &self.0 {
                        Some(v) => std::env::set_var("KONOASSET_TEST_ROOT", v),
                        None => std::env::remove_var("KONOASSET_TEST_ROOT"),
                    }
                }
            }
        }
        let _guard = Guard(prev);

        let lib = temp.path().join("test_konoasset_data");
        let plugin = temp.path().join("plugin_data_test");
        let watch = plugin.join("watch_downloads");
        fs::create_dir_all(lib.join("metadata"))?;
        fs::create_dir_all(&plugin)?;
        fs::create_dir_all(&watch)?;
        let cfg_path = temp.path().join("config.json");
        fs::write(
            &cfg_path,
            serde_json::to_vec_pretty(&json!({
                "konoasset_data_dir": lib,
                "plugin_data_dir": plugin,
                "port": 18322,
                "watch_dirs": [watch],
                "unity_projects": []
            }))?,
        )?;
        let ctx = Context::open(cfg_path)?;

        // 1. 許可ディレクトリ外のファイルは 400 で拒否
        let outside_dir = tempfile::tempdir()?;
        let outside_zip = outside_dir.path().join("outside.zip");
        fs::write(&outside_zip, b"outside-zip")?;
        let (status, body) = auto_link(&ctx, &json!({"filename": outside_zip}))?;
        assert_eq!(status, 400);
        assert_eq!(body["ok"], false);

        // 2. 許可ディレクトリ内でも実行可能拡張子 (.exe) は 400 で拒否
        let inside_exe = watch.join("payload.exe");
        fs::write(&inside_exe, b"MZ")?;
        let (status_exe, body_exe) = auto_link(&ctx, &json!({"filename": inside_exe}))?;
        assert_eq!(status_exe, 400);
        assert_eq!(body_exe["ok"], false);

        // 3. 許可ディレクトリ内の .zip は 200 で取り込まれる
        let inside_zip = watch.join("item_12345.zip");
        fs::write(&inside_zip, b"zipdata-ok")?;
        let (status_ok, body_ok) = auto_link(
            &ctx,
            &json!({
                "filename": inside_zip,
                "referrer": concat!("https", "://example.booth.pm/items/12345"),
                "mode": "copy"
            }),
        )?;
        assert_eq!(status_ok, 200);
        assert_eq!(body_ok["ok"], true);
        assert_eq!(body_ok["entry"]["booth_id"], "12345");
        Ok(())
    }
}
