use std::{
    fs,
    path::{Path, PathBuf},
};

fn symlink_abort_message(lang: &str) -> &'static str {
    let lang = lang.to_ascii_lowercase();
    if lang.starts_with("ja") {
        "リンクを含むため中止しました"
    } else if lang.starts_with("ko") {
        "심볼릭 링크가 포함되어 중단되었습니다"
    } else if lang.starts_with("zh") {
        if ["tw", "hk", "mo", "hant"].iter().any(|v| lang.contains(v)) {
            "因包含連結而已中止"
        } else {
            "因包含链接而中止"
        }
    } else {
        "Aborted because a symlink or reparse point was detected"
    }
}

fn copy_tree(source: &Path, target: &Path, locale: &str) -> Result<(), String> {
    fs::create_dir(target).map_err(|e| format!("{}: {e}", target.display()))?;
    for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if entry.file_name() == ".konoasset-plus.uuid" {
            continue;
        }
        let dest = target.join(entry.file_name());
        let pre_meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if file::is_disallowed_reparse_point(&path, &pre_meta) {
            return Err(format!(
                "{}: {}",
                symlink_abort_message(locale),
                path.display()
            ));
        }
        if kind.is_dir() {
            copy_tree(&path, &dest, locale)?;
        } else if kind.is_file() {
            #[cfg(windows)]
            let mut input = {
                use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
                const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                let is_cloud_file = (pre_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
                if is_cloud_file {
                    // OneDrive Cloud Files (Files On-Demand) はハイドレーション読込のため通常オープンし、
                    // オープン後も非禁止リパースポイントかつ通常ファイルであることを再検証する。
                    let file = fs::File::open(&path).map_err(|e| e.to_string())?;
                    let post_meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
                    let handle_meta = file.metadata().map_err(|e| e.to_string())?;
                    if !handle_meta.is_file() || file::is_disallowed_reparse_point(&path, &post_meta)
                    {
                        return Err(format!(
                            "{}: {}",
                            symlink_abort_message(locale),
                            path.display()
                        ));
                    }
                    file
                } else {
                    let file = fs::OpenOptions::new()
                        .read(true)
                        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                        .open(&path)
                        .map_err(|e| e.to_string())?;
                    let meta = file.metadata().map_err(|e| e.to_string())?;
                    if !meta.is_file() || file::is_disallowed_reparse_point(&path, &meta) {
                        return Err(format!(
                            "{}: {}",
                            symlink_abort_message(locale),
                            path.display()
                        ));
                    }
                    file
                }
            };
            #[cfg(not(windows))]
            let mut input = fs::File::open(&path).map_err(|e| e.to_string())?;
            let mut output = fs::File::create_new(dest).map_err(|e| e.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
        } else {
            return Err(format!(
                "{}: {}",
                symlink_abort_message(locale),
                path.display()
            ));
        }
    }
    Ok(())
}

const ID_FILE: &str = ".konoasset-plus.uuid";
const STATE: &str = "library-selection.json";

pub fn is_cancelled_error(err: &str) -> bool {
    matches!(err.trim(), "キャンセル" | "Cancel" | "취소" | "取消")
}

fn has_original_library(source: &Path) -> bool {
    source.join("metadata").is_dir()
}

fn labels(lang: &str) -> [&'static str; 4] {
    let lang = lang.to_ascii_lowercase();
    if lang.starts_with("ja") {
        [
            "本家を終了してください。共有すると編集が本家にも反映されます。",
            "本家と共有",
            "Plus専用にコピー",
            "キャンセル",
        ]
    } else if lang.starts_with("ko") {
        [
            "원본 앱을 종료하세요. 공유하면 변경 사항이 원본에도 반영됩니다.",
            "원본과 공유",
            "Plus 전용으로 복사",
            "취소",
        ]
    } else if lang.starts_with("zh") {
        if ["tw", "hk", "mo", "hant"].iter().any(|v| lang.contains(v)) {
            [
                "請關閉原版程式。共用時，變更也會套用至原版。",
                "與原版共用",
                "複製為 Plus 專用",
                "取消",
            ]
        } else {
            [
                "请关闭原版程序。共享时，更改也会应用到原版。",
                "与原版共享",
                "复制为 Plus 专用",
                "取消",
            ]
        }
    } else {
        [
            "Close the original app. Sharing applies edits to the original too.",
            "Share with original",
            "Copy for Plus",
            "Cancel",
        ]
    }
}

fn choose_shared(app: &tauri::AppHandle, source: &Path, target: &Path) -> Result<bool, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let locale = dialog_locale(&crate::app_paths::local_data_dir(app).map_err(|e| e.to_string())?);
    let [message, share, copy, cancel] = labels(&locale);
    let result = app
        .dialog()
        .message(format!(
            "{message}\n\n{share}   {}\n{copy}   {}",
            source.display(),
            target.display()
        ))
        .title("KonoAsset+Plus")
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            share.into(),
            copy.into(),
            cancel.into(),
        ))
        .blocking_show_with_result();
    match result {
        MessageDialogResult::Yes => Ok(true),
        MessageDialogResult::No => Ok(false),
        MessageDialogResult::Custom(label) if label == share => Ok(true),
        MessageDialogResult::Custom(label) if label == copy => Ok(false),
        _ => Err(cancel.into()),
    }
}

pub(crate) fn dialog_locale(local: &Path) -> String {
    if let Some(raw) = fs::read(local.join("preference.json"))
        .ok()
        .and_then(|v| serde_json::from_slice::<serde_json::Value>(&v).ok())
    {
        let language = &raw.get("data").unwrap_or(&raw)["language"];
        if let Some(code) = language
            .as_str()
            .or_else(|| language["user-provided"].as_str())
        {
            return code.to_owned();
        }
    }
    let mut locale = String::from("en");
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetUserDefaultLocaleName(name: *mut u16, count: i32) -> i32;
        }
        let mut buffer = [0u16; 85];
        // Windows writes at most the supplied number of UTF-16 units including NUL.
        let count = unsafe { GetUserDefaultLocaleName(buffer.as_mut_ptr(), buffer.len() as i32) };
        if count > 1 {
            locale = String::from_utf16_lossy(&buffer[..count as usize - 1]);
        }
    }
    locale
}

fn private_id(target: &Path, previous: &serde_json::Value) -> Result<String, String> {
    let marker = target.join(ID_FILE);
    let existing = match fs::read(&marker) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    if let Some(uuid) = existing
        .as_deref()
        .and_then(|b| std::str::from_utf8(b).ok())
        .and_then(|s| uuid::Uuid::parse_str(s.trim()).ok())
    {
        return Ok(uuid.to_string());
    }
    let same = previous["path"] == serde_json::json!(target)
        && previous["shared"] == false
        && stamp(target).is_some_and(|s| previous["created"] == s);
    let recovered = if same {
        previous["uuid"]
            .as_str()
            .and_then(|v| uuid::Uuid::parse_str(v).ok())
    } else {
        None
    };
    if let Some(bytes) = existing {
        use std::io::Write;
        if recovered.is_none() {
            return Err("UUIDが不完全で保存先を確認できません".into());
        }
        let backup = target.join(format!(".uuid-incomplete-{}", uuid::Uuid::new_v4()));
        fs::File::create_new(backup)
            .and_then(|mut f| f.write_all(&bytes))
            .map_err(|e| e.to_string())?;
    }
    let id = recovered.unwrap_or_else(uuid::Uuid::new_v4).to_string();
    atomic(&marker, id.as_bytes())?;
    Ok(id)
}

fn read_path(file: &Path) -> Result<PathBuf, String> {
    let raw: serde_json::Value =
        serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let path = PathBuf::from(
        raw.get("data").unwrap_or(&raw)["dataDirPath"]
            .as_str()
            .ok_or("保存先を確認できません")?,
    );
    if !path.is_absolute() {
        return Err("保存先が不正です".into());
    }
    Ok(path)
}

fn original(local: &Path, default: &Path) -> Result<PathBuf, String> {
    let prefs = local
        .with_file_name("dev.konoasset.app")
        .join("preference.json");
    if prefs.try_exists().map_err(|e| e.to_string())? {
        read_path(&prefs)
    } else {
        Ok(default.with_file_name("KonoAsset"))
    }
}

fn same_library(path: &Path, original: &Path) -> bool {
    let canonical = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let lhs = canonical(path);
    let rhs = canonical(original);
    file::path_starts_with_normalized(&lhs, &rhs)
}

fn stamp(path: &Path) -> Option<String> {
    let created = fs::metadata(path).ok()?.created().ok()?;
    Some(
        created
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_nanos()
            .to_string(),
    )
}

fn approved(local: &Path, source: &Path) -> bool {
    let Some(raw) = fs::read(local.join(STATE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return false;
    };
    raw["shared"] == true
        && raw["path"] == serde_json::json!(source)
        && stamp(source).is_some_and(|s| raw["created"] == s)
}

fn stage_copy(source: &Path, dest: &Path, locale: &str) -> Result<(), String> {
    if dest.try_exists().map_err(|e| e.to_string())? {
        return Err(format!("保存先が既に存在します {}", dest.display()));
    }
    let parent = dest.parent().ok_or("保存先が不正です")?;
    if same_library(parent, source) {
        return Err("本家の内部にはコピーできません".into());
    }
    let stage = parent.join(format!(".plus-copy-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let work = stage.join("data");
    let result = copy_tree(source, &work, locale)
        .and_then(|_| fs::rename(&work, dest).map_err(|e| e.to_string()));
    // Only remove the temporary directory we created, never the user's destination.
    let _ = fs::remove_dir_all(stage);
    result
}

fn atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    file::write_atomic(path, |w| w.write_all(bytes)).map_err(|e| e.to_string())
}

fn commit(
    local: &Path,
    target: &Path,
    shared: bool,
    prefs: Option<&model::preference::PreferenceStore>,
    migrate: bool,
    staged: Option<&mut storage::asset_storage::AssetStorage>,
) -> Result<(), String> {
    fs::create_dir_all(local).map_err(|e| e.to_string())?;
    let marker = local.join("private-library.txt");
    let state = local.join(STATE);
    let config = local.join("preference.json");
    let mut saved = Vec::new();
    for path in [&state, &marker, &config] {
        let bytes = if path.try_exists().map_err(|e| e.to_string())? {
            Some(fs::read(path).map_err(|e| e.to_string())?)
        } else {
            None
        };
        saved.push((path, bytes));
    }
    let previous: serde_json::Value = fs::read(&state)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let id = if shared {
        None
    } else {
        if !target.is_dir() {
            if config.exists() && read_path(&config)? == target {
                return Err("既存ライブラリに接続できません".into());
            }
            fs::create_dir_all(target).map_err(|e| e.to_string())?;
        }
        Some(private_id(target, &previous)?)
    };
    let mut ancestors = Vec::new();
    if !shared
        && previous["shared"] == false
        && (migrate || previous["uuid"] == serde_json::json!(id))
    {
        if migrate && let Some(old) = previous["uuid"].as_str() {
            ancestors.push(old.to_owned());
        }
        if let Some(ids) = previous["ancestors"].as_array() {
            ancestors.extend(ids.iter().filter_map(|v| v.as_str().map(str::to_owned)));
        }
    }
    let chosen = serde_json::json!({"path":target,"shared":shared,"uuid":id,
        "created":stamp(target), "ancestors":ancestors});
    let private = if shared {
        ""
    } else {
        target.to_str().ok_or("保存先が不正です")?
    };
    let result = (|| {
        let changed =
            previous != chosen || fs::read_to_string(&marker).ok().as_deref() != Some(private);
        // Invalidate the former approval until both settings are committed.
        if changed && state.is_file() {
            let mut pending = previous.clone();
            if !pending.is_object() {
                pending = serde_json::json!({});
            }
            pending["updating"] = true.into();
            atomic(&state, pending.to_string().as_bytes())?;
        }
        if fs::read_to_string(&marker).ok().as_deref() != Some(private) {
            atomic(&marker, private.as_bytes())?;
        }
        if let Some(pref) = prefs {
            loader::wrapper::save_preference_store(pref).map_err(|e| e.to_string())?;
        }
        if let Some(store) = staged {
            if shared {
                store.check_identity()?;
            } else {
                store.bind_private_marker()?;
            }
        }
        if fs::read_to_string(&state).ok() != Some(chosen.to_string()) {
            atomic(&state, chosen.to_string().as_bytes())?;
        }
        Ok(())
    })();
    if result.is_err() {
        for (path, bytes) in saved.into_iter().rev() {
            if let Some(data) = bytes {
                if fs::read(path).ok().as_ref() != Some(&data) {
                    atomic(path, &data)?;
                }
            } else if path.is_file() {
                fs::remove_file(path).map_err(|e| e.to_string())?;
            }
        }
    }
    result
}

pub fn initial_path(
    app: &tauri::AppHandle,
    local: &Path,
    default: PathBuf,
) -> Result<PathBuf, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
    let config = local.join("preference.json");
    if config.try_exists().map_err(|e| e.to_string())? {
        let current = read_path(&config)?;
        while !current.is_dir() {
            let locale = dialog_locale(local);
            let [msg, reconnect, locate, create] = match &locale.to_lowercase()[..] {
                l if l.starts_with("ja") => [
                    "保存先に接続できません",
                    "再接続",
                    "移動先を指定",
                    "新規作成",
                ],
                l if l.starts_with("ko") => [
                    "저장 위치에 연결할 수 없습니다",
                    "다시 연결",
                    "이동 위치 선택",
                    "새로 만들기",
                ],
                l if l.starts_with("zh")
                    && labels(l)[3] == "取消"
                    && (l.contains("tw") || l.contains("hant") || l.contains("hk")) =>
                {
                    ["無法連接儲存位置", "重新連接", "選取新位置", "建立新資料庫"]
                }
                l if l.starts_with("zh") => {
                    ["无法连接存储位置", "重新连接", "选择新位置", "新建资料库"]
                }
                _ => [
                    "Library unavailable",
                    "Reconnect",
                    "Locate library",
                    "Create new",
                ],
            };
            let result = app
                .dialog()
                .message(format!("{msg}\n{}", current.display()))
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    reconnect.into(),
                    format!("{locate} / {create}"),
                    labels(&locale)[3].into(),
                ))
                .blocking_show_with_result();
            if matches!(result, MessageDialogResult::Yes)
                || matches!(&result,MessageDialogResult::Custom(v) if v==reconnect)
            {
                continue;
            }
            if !matches!(result, MessageDialogResult::No)
                && !matches!(&result, MessageDialogResult::Custom(v) if v==&format!("{locate} / {create}"))
            {
                return Err(labels(&locale)[3].into());
            }
            let result = app
                .dialog()
                .message(format!("{msg}\n{}", current.display()))
                .buttons(MessageDialogButtons::YesNoCancelCustom(
                    locate.into(),
                    create.into(),
                    labels(&locale)[3].into(),
                ))
                .blocking_show_with_result();
            let target = if matches!(result, MessageDialogResult::Yes)
                || matches!(&result,MessageDialogResult::Custom(v) if v==locate)
            {
                let found = app
                    .dialog()
                    .file()
                    .blocking_pick_folder()
                    .ok_or("キャンセル")?
                    .into_path()
                    .map_err(|e| e.to_string())?;
                let state: serde_json::Value = serde_json::from_slice(
                    &fs::read(local.join(STATE)).map_err(|e| e.to_string())?,
                )
                .map_err(|e| e.to_string())?;
                if state["shared"] == false {
                    let id = fs::read_to_string(found.join(ID_FILE)).map_err(|e| e.to_string())?;
                    if state["uuid"] != id.trim() || !found.join("metadata").is_dir() {
                        return Err("ライブラリUUIDが一致しません".into());
                    }
                } else if !same_library(&found, &original(local, &default)?) {
                    return Err("本家の設定と移動先が一致しません".into());
                }
                found
            } else if matches!(result, MessageDialogResult::No)
                || matches!(&result,MessageDialogResult::Custom(v) if v==create)
            {
                let mut next = copy_destination(&default);
                if next == current {
                    next = copy_destination(&default.with_file_name("KonoAssetPlus-New"));
                }
                if same_library(&next, &original(local, &default)?) {
                    return Err("本家の内部には作成できません".into());
                }
                fs::create_dir(&next).map_err(|e| e.to_string())?;
                next
            } else {
                return Err("キャンセル".into());
            };
            let (target, shared) = prepare_target(app, target, false)?;
            let mut prefs = loader::wrapper::load_preference_store(&config, &current)
                .map_err(|e| e.to_string())?;
            prefs.set_data_dir(target.clone());
            change_target(&prefs, shared, false)?;
            return Ok(target);
        }
    }
    select_path(local, default, |src, dst| choose_shared(app, src, dst))
}

fn select_path(
    local: &Path,
    default: PathBuf,
    choose: impl FnOnce(&Path, &Path) -> Result<bool, String>,
) -> Result<PathBuf, String> {
    let config = local.join("preference.json");
    let first = !config.try_exists().map_err(|e| e.to_string())?;
    let current = if first {
        default.clone()
    } else {
        read_path(&config)?
    };
    if !first && !current.is_dir() {
        return Err("既存ライブラリに接続できません".into());
    }
    let source = original(local, &default)?;
    let shared = same_library(&current, &source);
    let mut target = current.clone();
    let mut sharing = shared;
    if shared || (first && has_original_library(&source) && !is_private(local, &default)) {
        let src = if shared { &current } else { &source };
        if !src.is_dir() {
            return Err("本家の保存先に接続できません".into());
        }
        let destination = copy_destination(&default);
        sharing = (!first && approved(local, src)) || choose(src, &destination)?;
        if sharing {
            target = src.clone();
        } else {
            target = destination;
            let locale = dialog_locale(local);
            stage_copy(src, &target, &locale)?;
        }
    }
    let mut changed = None;
    if !first && current != target {
        let mut prefs =
            loader::wrapper::load_preference_store(&config, &current).map_err(|e| e.to_string())?;
        prefs.set_data_dir(target.clone());
        changed = Some(prefs);
    }
    commit(local, &target, sharing, changed.as_ref(), false, None)?;
    Ok(target)
}

fn copy_destination(default: &Path) -> PathBuf {
    if !default.exists() {
        return default.to_owned();
    }
    let mut n = 2;
    loop {
        let path = default.with_file_name(format!("KonoAssetPlus-{n}"));
        if !path.exists() {
            return path;
        }
        n += 1;
    }
}

pub fn prepare_target(
    app: &tauri::AppHandle,
    target: PathBuf,
    migrate: bool,
) -> Result<(PathBuf, bool), String> {
    use tauri::Manager;
    let local = crate::app_paths::local_data_dir(app).map_err(|e| e.to_string())?;
    let default = app
        .path()
        .document_dir()
        .map_err(|e| e.to_string())?
        .join("KonoAssetPlus");
    let source = original(&local, &default)?;
    if !same_library(&target, &source) {
        return Ok((target, false));
    }
    if migrate || !target.join("metadata").is_dir() {
        return Err("本家への移行はできません".into());
    }
    let dest = copy_destination(&default);
    if approved(&local, &target) || choose_shared(app, &target, &dest)? {
        return Ok((target, true));
    }
    let locale = dialog_locale(&local);
    stage_copy(&target, &dest, &locale)?;
    Ok((dest, false))
}

pub fn change_target(
    prefs: &model::preference::PreferenceStore,
    shared: bool,
    migrate: bool,
) -> Result<(), String> {
    commit_target(prefs, shared, migrate, None)
}

pub fn commit_target(
    prefs: &model::preference::PreferenceStore,
    shared: bool,
    migrate: bool,
    staged: Option<&mut storage::asset_storage::AssetStorage>,
) -> Result<(), String> {
    let local = prefs.file_path.parent().ok_or("設定保存先が不正です")?;
    commit(
        local,
        prefs.get_data_dir(),
        shared,
        Some(prefs),
        migrate,
        staged,
    )
}

pub fn is_private(local: &Path, data: &Path) -> bool {
    fs::read_to_string(local.join("private-library.txt")).is_ok_and(|p| Path::new(&p) == data)
        && data.join(ID_FILE).is_file()
}

pub fn backup_path(root: &Path, data: &Path) -> Result<PathBuf, String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let marker = data.join(ID_FILE);
    if marker.is_file() {
        let id = uuid::Uuid::parse_str(
            fs::read_to_string(marker)
                .map_err(|e| e.to_string())?
                .trim(),
        )
        .map_err(|e| e.to_string())?;
        return Ok(root.join(id.to_string()).join("snapshots"));
    }
    let canonical = data.canonicalize().map_err(|e| e.to_string())?;
    let mut hasher = DefaultHasher::new();
    canonical.hash(&mut hasher);
    let dir = root.join(format!("{:016x}", hasher.finish()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let owner = dir.join("owner.txt");
    if !owner.exists() {
        fs::write(&owner, canonical.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
    }
    if Path::new(&fs::read_to_string(owner).map_err(|e| e.to_string())?) != canonical {
        return Err("バックアップの保存先が一致しません".into());
    }
    Ok(dir.join("snapshots"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_preferences_require_approval_and_survive_restart() {
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("dev.konoassets.plus.app");
        let old = root.path().join("dev.konoasset.app");
        let data = root.path().join("original");
        let default = root.path().join("KonoAssetPlus");
        for dir in [&old, &local, &data] {
            fs::create_dir(dir).unwrap();
        }
        let config = local.join("preference.json");
        let mut prefs = model::preference::PreferenceStore::default(&config, &data);
        loader::wrapper::save_preference_store(&prefs).unwrap();
        fs::copy(&config, old.join("preference.json")).unwrap();
        let before = fs::read(&config).unwrap();
        fs::write(local.join("private-library.txt"), "stale").unwrap();
        assert!(select_path(&local, default.clone(), |_, _| Err("cancel".into())).is_err());
        assert_eq!(fs::read(&config).unwrap(), before);
        assert!(!local.join(STATE).exists());
        assert_eq!(
            select_path(&local, default.clone(), |_, _| Ok(true)).unwrap(),
            data
        );
        assert_eq!(
            select_path(&local, default.clone(), |_, _| panic!("approved")).unwrap(),
            data
        );
        assert!(!data.join(ID_FILE).exists());
        fs::remove_file(local.join(STATE)).unwrap();
        let copied = select_path(&local, default.clone(), |_, _| Ok(false)).unwrap();
        assert_eq!(read_path(&config).unwrap(), copied);
        let next = root.path().join("new");
        prefs.set_data_dir(next.clone());
        change_target(&prefs, false, true).unwrap();
        let id = fs::read(next.join(ID_FILE)).unwrap();
        assert_eq!(
            select_path(&local, default, |_, _| panic!("private")).unwrap(),
            next
        );
        assert_eq!(read_path(&config).unwrap(), next);
        assert!(is_private(&local, &next));
        assert_eq!(fs::read(next.join(ID_FILE)).unwrap(), id);
        assert!(!data.join(ID_FILE).exists());
    }

    #[test]
    fn reconnect_keeps_identity_and_repairs_incomplete_uuid() {
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("local");
        let path = root.path().join("external");
        fs::create_dir(&local).unwrap();
        let prefs =
            model::preference::PreferenceStore::default(local.join("preference.json"), &path);
        change_target(&prefs, false, false).unwrap();
        let marker = path.join(ID_FILE);
        let id = fs::read(&marker).unwrap();
        let offline = root.path().join("offline");
        fs::rename(&path, &offline).unwrap();
        assert!(select_path(&local, path.clone(), |_, _| panic!()).is_err());
        assert!(!path.exists());
        fs::rename(&offline, &path).unwrap();
        fs::write(&marker, b"partial").unwrap();
        select_path(&local, path.clone(), |_, _| panic!()).unwrap();
        assert_eq!(fs::read(&marker).unwrap(), id);
        fs::write(
            local.join("preference.json"),
            br#"{"data":{"language":{"user-provided":"ko-KR"}}}"#,
        )
        .unwrap();
        assert_eq!(dialog_locale(&local), "ko-KR");
    }

    #[test]
    fn interrupted_copy_is_retryable() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("source");
        let target = root.path().join("plus");
        assert!(stage_copy(&original, &target, "ja-JP").is_err());
        assert!(!target.exists());
        fs::create_dir(&original).unwrap();
        fs::write(original.join("a"), b"copy").unwrap();
        stage_copy(&original, &target, "ja-JP").unwrap();
        assert_eq!(fs::read(target.join("a")).unwrap(), b"copy");
        assert!(stage_copy(&original, &target, "ja-JP").is_err());
        assert_eq!(fs::read(original.join("a")).unwrap(), b"copy");
    }

    #[cfg(windows)]
    #[test]
    fn copy_tree_rejects_reparse_point_using_supplied_locale() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("source");
        let outside = root.path().join("outside");
        let target = root.path().join("plus");
        fs::create_dir_all(&original).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.txt"), b"nope").unwrap();
        let link = original.join("linked_dir");
        let status = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap();
        assert!(status.status.success(), "{status:?}");

        let err_ko = stage_copy(&original, &target, "ko-KR").unwrap_err();
        assert!(err_ko.contains("심볼릭 링크"), "err={err_ko}");
        assert!(!target.exists());

        let err_en = stage_copy(&original, &target, "en-US").unwrap_err();
        assert!(err_en.contains("reparse point"), "err={err_en}");
        let _ = fs::remove_dir(&link);
    }

    #[test]
    fn isolated_library_selection() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let original = root.join("dev.konoasset.app");
        let local = root.join("dev.konoassets.plus.app");
        let data = root.join("custom");
        let private = root.join("KonoAssetPlus");
        fs::create_dir_all(&original).unwrap();
        fs::create_dir_all(data.join("metadata")).unwrap();
        let asset = data.join("metadata/avatars.json");
        fs::write(&asset, b"original").unwrap();
        let prefs = serde_json::json!({"data":{"dataDirPath":data}});
        fs::write(original.join("preference.json"), prefs.to_string()).unwrap();
        assert!(select_path(&local, private.clone(), |_, _| Err("cancel".into())).is_err());
        assert!(!private.exists());
        assert_eq!(
            select_path(&local, private.clone(), |_, _| Ok(true)).unwrap(),
            data
        );
        assert!(!is_private(&local, &data));
        assert_eq!(
            select_path(&local, private.clone(), |_, _| Ok(false)).unwrap(),
            private
        );
        assert!(is_private(&local, &private));
        assert_eq!(
            fs::read(private.join("metadata/avatars.json")).unwrap(),
            b"original"
        );
        fs::write(private.join("metadata/avatars.json"), b"plus").unwrap();
        assert_eq!(fs::read(asset).unwrap(), b"original");
        assert_ne!(
            backup_path(&local, &private).unwrap(),
            backup_path(&local, &data).unwrap()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn orphan_original_dir_without_metadata_starts_standalone_private() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("dev.konoasset.app");
        let local = root.path().join("dev.konoassets.plus.app");
        let data = root.path().join("KonoAsset");
        let private = root.path().join("KonoAssetPlus");
        fs::create_dir_all(&original).unwrap();
        fs::create_dir_all(&local).unwrap();
        // 本家アンインストール後に images のみ残り metadata が無い残骸フォルダを模擬
        fs::create_dir_all(data.join("images")).unwrap();
        let prefs = serde_json::json!({"data":{"dataDirPath":data}});
        fs::write(original.join("preference.json"), prefs.to_string()).unwrap();
        // リセット前の古い共有状態が残っていても上書きされること
        fs::write(
            local.join(STATE),
            serde_json::json!({"path":data,"shared":true,"uuid":null}).to_string(),
        )
        .unwrap();

        let selected = select_path(&local, private.clone(), |_, _| {
            panic!("should not prompt for orphan original dir without metadata")
        })
        .unwrap();
        assert_eq!(selected, private);
        assert!(is_private(&local, &private));
        let state: serde_json::Value =
            serde_json::from_slice(&fs::read(local.join(STATE)).unwrap()).unwrap();
        assert_eq!(state["shared"], false);
        assert_eq!(state["path"], serde_json::json!(private));
    }

    #[test]
    fn recognizes_localized_cancel_errors() {
        for msg in ["キャンセル", "Cancel", "취소", "取消", " キャンセル "] {
            assert!(is_cancelled_error(msg), "expected cancel for {msg:?}");
        }
        assert!(!is_cancelled_error("保存先に接続できません"));
        assert!(!is_cancelled_error(""));
    }
}
