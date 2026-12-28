use super::*;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, Weak},
};

const STATE: &str = "plugins_state.json";

type PluginStateLocks = HashMap<PathBuf, Weak<Mutex<()>>>;
static STATE_LOCKS: LazyLock<Mutex<PluginStateLocks>> = LazyLock::new(Mutex::default);

/// `plugins_dir` 単位の排他ロックを返す。
/// ロック順序規約: `state_lock(dir)` -> `app.lock()` -> `native.state`。
pub(super) fn state_lock(dir: &Path) -> Result<Arc<Mutex<()>>> {
    check_path(dir, dir)?;
    fs::create_dir_all(dir)?;
    let key = crate::resolve(dir)?;
    let mut locks = STATE_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(Mutex::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}

pub(super) fn state_locked(dir: &Path) -> Result<Value> {
    let state_path = dir.join(STATE);
    check_path(dir, &state_path)?;
    fs::create_dir_all(dir)?;
    let mut data = match fs::read(&state_path) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).map_err(|e| {
            CorruptedState(format!(
                "プラグイン設定ファイル ({}) が破損しているため読み込みと変更を中止しました ({e})。ファイルをバックアップしたうえで JSON を修復するか、別名に退避して再読み込みしてください。",
                state_path.display()
            ))
        })?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(e.into()),
    };
    let Some(items) = data.as_object_mut() else {
        return Err(CorruptedState(format!(
            "プラグイン設定ファイル ({}) の形式が不正（ルートが JSON オブジェクトではありません）なため読み込みと変更を中止しました。ファイルをバックアップしたうえで JSON を修復するか、別名に退避して再読み込みしてください。",
            state_path.display()
        ))
        .into());
    };
    for (pid, item) in items.iter_mut() {
        let Some(obj) = item.as_object_mut() else {
            return Err(CorruptedState(format!(
                "プラグイン設定ファイル ({}) 内の '{pid}' エントリが不正なため読み込みと変更を中止しました。ファイルをバックアップして修復してください。",
                state_path.display()
            ))
            .into());
        };
        if let Some(storage) = obj.get("storage")
            && !storage.is_null()
            && !storage.is_object()
        {
            return Err(CorruptedState(format!(
                "プラグイン設定ファイル ({}) 内の '{pid}.storage' が不正なため読み込みと変更を中止しました。ファイルをバックアップして修復してください。",
                state_path.display()
            ))
            .into());
        }
        let enabled = obj.get("enabled").is_some_and(|v| v == true);
        obj.insert("enabled".into(), json!(enabled));
        if !obj.get("storage").is_some_and(Value::is_object) {
            obj.insert("storage".into(), json!({}));
        }
        if !obj.get("trust").is_some_and(Value::is_object) {
            obj.remove("trust");
        }
    }
    Ok(data)
}

pub(super) fn save_locked(dir: &Path, data: &Value) -> Result<()> {
    crate::config::save(&dir.join(STATE), data)
}

#[cfg(test)]
pub(super) fn state(dir: &Path) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    state_locked(dir)
}

#[cfg(test)]
pub(super) fn save(dir: &Path, data: &Value) -> Result<()> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    save_locked(dir, data)
}

#[cfg(test)]
pub(super) fn approve(dir: &Path, pid: &str, body: &Value, allow: bool) -> Result<Value> {
    approve_with_policy(dir, pid, body, allow, || Ok(()))
}

pub(super) fn entry<'a>(data: &'a mut Value, pid: &str) -> &'a mut Value {
    if data[pid].is_null() {
        data[pid] = json!({"enabled":false,"storage":{}});
    }
    &mut data[pid]
}

pub(super) fn dirs(dir: &Path) -> Result<Vec<PathBuf>> {
    check_path(dir, dir)?;
    let mut paths = vec![];
    if dir.is_dir() {
        for e in fs::read_dir(dir)? {
            let p = e?.path();
            let name = filename(&p);
            if !name.starts_with('.') && name != "__pycache__" && p.is_dir() {
                paths.push(p);
            }
        }
    }
    paths.sort();
    Ok(paths)
}

pub(super) fn find(dir: &Path, pid: &str) -> Result<PathBuf> {
    let direct = dir.join(id(pid)?);
    check_path(dir, &direct)?;
    if direct.is_dir() && direct.join("manifest.json").is_file() {
        check_path(dir, &direct.join("manifest.json"))?;
        if let Ok(r) = raw(&direct) {
            ensure!(text(&r["id"]) == pid, "Plugin id mismatch: {pid}");
        }
        return Ok(direct);
    }
    for p in dirs(dir)? {
        if raw(&p).is_ok_and(|r| text(&r["id"]) == pid) {
            return Ok(p);
        }
    }
    Err(missing(format!("Plugin not found: {pid}")))
}

pub(super) fn require(dir: &Path, pid: &str, permission: &str) -> Result<()> {
    let (m, _) = parse(&find(dir, pid)?)?;
    let perms = m["permissions"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Invalid permissions manifest for plugin: {pid}"))?;
    ensure!(
        perms.iter().any(|v| v == permission),
        "Permission required: {permission}"
    );
    Ok(())
}

// Python json.dumps の既定の区切り文字には空白が1文字付く。
fn size(value: &Value) -> usize {
    fn spaces(v: &Value) -> usize {
        match v {
            Value::Object(m) => {
                m.len() + m.len().saturating_sub(1) + m.values().map(spaces).sum::<usize>()
            }
            Value::Array(a) => a.len().saturating_sub(1) + a.iter().map(spaces).sum::<usize>(),
            _ => 0,
        }
    }
    value.to_string().len() + spaces(value)
}

pub(super) fn info(storage: &Value) -> Value {
    let keys: Vec<_> = storage
        .as_object()
        .into_iter()
        .flat_map(|m| m.keys())
        .collect();
    json!({"hasData":!keys.is_empty(),"keyCount":keys.len(),"sizeBytes":if keys.is_empty(){0}else{size(storage)},
        "keysPreview":keys.iter().take(6).collect::<Vec<_>>()})
}

pub(super) fn storage(dir: &Path, pid: &str, body: Option<&Value>) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    require(dir, pid, "storage")?;
    let mut data = state_locked(dir)?;
    let storage = &mut entry(&mut data, pid)["storage"];
    let Some(body) = body else {
        return Ok(json!({"id":pid,"storage":storage}));
    };
    let key = text(&body["key"]);
    ensure!(
        (1..=128).contains(&key.chars().count()),
        "Invalid storage key (1..128 chars)"
    );
    if body["value"].is_null() {
        if let Some(obj) = storage.as_object_mut() {
            obj.remove(key);
        }
    } else {
        storage[key] = body["value"].clone();
    }
    let len = size(storage);
    ensure!(
        len <= 256 * 1024,
        "Plugin storage exceeds limit (262144 bytes)"
    );
    #[cfg(test)]
    crate::library_io::pause_for_test("plugins_storage_before_save");
    save_locked(dir, &data)?;
    Ok(json!({"ok":true,"id":pid,"key":key,"sizeBytes":len}))
}

fn orphans(data: &Value, installed: &HashSet<String>) -> Vec<Value> {
    let mut items = vec![];
    let Some(map) = data.as_object() else {
        return items;
    };
    for (pid, v) in map {
        if installed.contains(pid) {
            continue;
        }
        let mut item = info(&v["storage"]);
        if item["hasData"] == true {
            item["id"] = json!(pid);
            items.push(item);
        }
    }
    items.sort_by(|a, b| text(&a["id"]).cmp(text(&b["id"])));
    items
}

pub(super) fn orphaned(dir: &Path) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let installed = dirs(dir)?
        .into_iter()
        .map(|p| {
            parse(&p)
                .map(|(m, _)| text(&m["id"]).to_owned())
                .unwrap_or_else(|_| filename(&p).to_owned())
        })
        .collect();
    let items = orphans(&state_locked(dir)?, &installed);
    Ok(json!({"count":items.len(),"items":items}))
}

pub(super) fn purge(dir: &Path, pid: &str) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut data = state_locked(dir)?;
    if data[pid].is_null() {
        return Err(missing(format!("Saved data not found for plugin: {pid}")));
    }
    let installed = match find(dir, pid) {
        Ok(_) => {
            data[pid]["storage"] = json!({});
            true
        }
        Err(e) if is_missing(&e) => {
            if let Some(obj) = data.as_object_mut() {
                obj.remove(pid);
            }
            false
        }
        Err(e) => return Err(e),
    };
    save_locked(dir, &data)?;
    media::delete(dir, pid, None)?;
    Ok(json!({"ok":true,"id":pid,"purged":true,"pluginInstalled":installed}))
}

pub(super) fn uninstall(dir: &Path, pid: &str, delete: bool) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let path = find(dir, pid)?;
    let mut data = state_locked(dir)?;
    let summary = info(&data[pid]["storage"]);
    let keep = !delete && summary["hasData"] == true;
    fs::remove_dir_all(path)?;
    if keep {
        data[pid]["enabled"] = json!(false);
        if let Some(obj) = data[pid].as_object_mut() {
            obj.remove("trust");
        }
    } else if let Some(obj) = data.as_object_mut() {
        obj.remove(pid);
    }
    save_locked(dir, &data)?;
    if delete {
        media::delete(dir, pid, None)?;
    }
    Ok(
        json!({"ok":true,"id":pid,"deletedStorage":delete,"keptStorage":keep,
        "storageInfo":if keep{summary}else{info(&Value::Null)}}),
    )
}

fn permissions(v: &Value) -> Vec<&str> {
    let mut perms = v
        .as_array()
        .into_iter()
        .flatten()
        .map(text)
        .collect::<Vec<_>>();
    perms.sort_unstable();
    perms
}

fn trust(m: &Value, digest: &str, item: &Value, allow: bool) -> (&'static str, Value) {
    if m["runtime"] != "native" {
        return ("sandbox", json!({"runtime":"sandbox","approved":true}));
    }
    let t = &item["trust"];
    if t["approved"] != true {
        return (
            if allow {
                "unapproved"
            } else {
                "native_disabled"
            },
            json!({"runtime":"native","approved":false,"currentHash":digest}),
        );
    }
    if t["approvedHash"] != digest
        || permissions(&t["approvedPermissions"]) != permissions(&m["permissions"])
        || t["approvedCommand"] != m["backend"]["commandPreview"]
    {
        return (
            "tampered",
            json!({"runtime":"native","approved":false,"previouslyApproved":true,
            "approvedHash":t["approvedHash"],"currentHash":digest,"approvedAt":t["approvedAt"]}),
        );
    }
    (
        if allow { "approved" } else { "native_disabled" },
        t.clone(),
    )
}

fn invalidate(item: &mut Value) {
    item["enabled"] = json!(false);
    item["trust"]["approved"] = json!(false);
    item["trust"]["tamperedAt"] = json!(crate::now());
}

pub(crate) fn list(dir: &Path, allow: bool, bundled: Option<&Path>) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut data = state_locked(dir)?;
    let mut dirty = false;
    let hashes = install::official(bundled);
    let mut seen = HashSet::new();
    let mut trusted = HashSet::new();
    let mut plugins = vec![];
    for p in dirs(dir)? {
        let name = filename(&p);
        let result = (|| -> Result<Value> {
            let (mut m, mut warnings) = parse(&p)?;
            let pid = text(&m["id"]);
            ensure!(seen.insert(pid.to_owned()), "Duplicate plugin id: {pid}");
            let digest = hash(&p)?;
            let (status, t) = trust(&m, &digest, &data[pid], allow);
            if m["runtime"] == "native" && t["approved"] == true {
                trusted.insert(pid.to_owned());
            } else if data[pid]["trust"]["approved"] == true {
                invalidate(&mut data[pid]);
                dirty = true;
                warnings.push(
                    "Plugin files changed since approval; auto-disabled until re-approved".into(),
                );
            }
            let enabled = data[pid]["enabled"] == true && matches!(status, "sandbox" | "approved");
            let fields = json!({"permissionDetails":details(&m),"contentHash":digest,"trustStatus":status,"trust":t,
                "provenance":provenance(&m,hashes.get(pid)==Some(&digest)),"process":null,"storageInfo":info(&data[pid]["storage"]),
                "dirName":name,"enabled":enabled,"error":null,"warnings":warnings});
            if let (Some(dst), Some(src)) = (m.as_object_mut(), fields.as_object()) {
                dst.extend(src.clone());
            }
            Ok(m)
        })();
        plugins.push(result.unwrap_or_else(|e|json!({"id":name,"runtime":"sandbox","name":name,"version":"","author":"",
            "homepage":"","sourceKind":"","description":"","minAppVersion":"","icon":null,"injects":{},"permissions":[],
            "permissionDetails":[],"mcp":{"tools":[]},"backend":null,"contentHash":"","trustStatus":"error",
            "trust":{"runtime":"sandbox","approved":false},"provenance":provenance(&Value::Null,false),"process":null,
            "dirName":name,"enabled":false,"error":e.to_string(),"warnings":[]})));
    }
    // 読み取れないマニフェストや削除済みの実体に承認を残さない。
    if let Some(map) = data.as_object_mut() {
        for (pid, item) in map {
            if item["trust"]["approved"] == true && !trusted.contains(pid) {
                invalidate(item);
                dirty = true;
            }
        }
    }
    if dirty {
        save_locked(dir, &data)?;
    }
    Ok(
        json!({"pluginsDir":dir,"allowNativePlugins":allow,"plugins":plugins,
        "enabledCount":plugins.iter().filter(|v|v["enabled"]==true).count(),
        "errorCount":plugins.iter().filter(|v|!v["error"].is_null()).count(),"orphanedStorage":orphans(&data,&seen)}),
    )
}

fn verified_locked(dir: &Path, pid: &str, allow: bool) -> Result<Value> {
    ensure!(allow, "Native plugins are disabled by policy");
    let path = find(dir, pid)?;
    let (m, _) = parse(&path)?;
    ensure!(
        m["runtime"] == "native",
        "Plugin '{pid}' is not a native plugin"
    );
    let digest = hash(&path)?;
    let mut data = state_locked(dir)?;
    let (status, _) = trust(&m, &digest, &data[pid], allow);
    if status == "tampered" {
        invalidate(&mut data[pid]);
        save_locked(dir, &data)?;
        bail!("Native plugin files changed since approval; re-approval required");
    }
    ensure!(
        status == "approved",
        "Native plugin requires explicit user approval before enabling"
    );
    let backend = &m["backend"];
    Ok(
        json!({"id":pid,"pluginDir":path,"manifest":m,"backend":backend,"entryPath":path.join(text(&backend["entry"])),"contentHash":digest}),
    )
}

pub(crate) fn verified(dir: &Path, pid: &str, allow: bool) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    verified_locked(dir, pid, allow)
}

pub(super) fn approve_with_policy(
    dir: &Path,
    pid: &str,
    body: &Value,
    allow: bool,
    check_commit: impl FnOnce() -> Result<()>,
) -> Result<Value> {
    ensure!(
        allow,
        "Native plugins are disabled by policy. Enable the master switch first."
    );
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let p = find(dir, pid)?;
    let (m, warnings) = parse(&p)?;
    ensure!(
        m["runtime"] == "native",
        "Plugin '{pid}' is not a native plugin"
    );
    let digest = hash(&p)?;
    ensure!(
        digest == text(&body["expectedHash"]),
        "Plugin files changed during approval (hash mismatch); please review again"
    );
    if let Some(expected) = body.get("expectedPermissions") {
        ensure!(
            expected
                .as_array()
                .is_some_and(|list| list.iter().all(Value::is_string)),
            "expectedPermissions must be an array of strings"
        );
        ensure!(
            permissions(&body["expectedPermissions"]) == permissions(&m["permissions"]),
            "Plugin permissions changed during approval; please review again"
        );
    }
    #[cfg(test)]
    crate::library_io::pause_for_test("plugins_approve_before_commit");
    check_commit()?;
    let mut data = state_locked(dir)?;
    let trust = json!({"runtime":"native","approved":true,"approvedHash":digest,"approvedPermissions":m["permissions"],
        "approvedCommand":m["backend"]["commandPreview"],"approvedAt":crate::now()});
    entry(&mut data, pid)["trust"] = trust.clone();
    save_locked(dir, &data)?;
    Ok(json!({"ok":true,"id":pid,"trustStatus":"approved","trust":trust,"warnings":warnings}))
}

pub(super) fn revoke(dir: &Path, pid: &str) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut data = state_locked(dir)?;
    let item = entry(&mut data, pid);
    item["enabled"] = json!(false);
    item["trust"]["approved"] = json!(false);
    save_locked(dir, &data)?;
    Ok(json!({"ok":true,"id":pid,"enabled":false,"approved":false}))
}

pub(super) fn enable(dir: &Path, pid: &str, on: bool, allow: bool) -> Result<Value> {
    enable_checked_with_policy(dir, pid, on, allow, None, |_| Ok(()))
}

pub(super) fn enable_checked_with_policy(
    dir: &Path,
    pid: &str,
    on: bool,
    allow: bool,
    expected: Option<(&str, Option<&str>)>,
    check_commit: impl FnOnce(bool) -> Result<()>,
) -> Result<Value> {
    let lock = state_lock(dir)?;
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let path = find(dir, pid)?;
    let (m, warnings) = parse(&path)?;
    if let Some((runtime, digest)) = expected
        && (m["runtime"] != runtime || (digest.is_some() && digest != Some(hash(&path)?.as_str())))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "プラグインの種類または内容が変更されました。一覧を更新してください",
        )
        .into());
    }
    let is_native = m["runtime"] == "native";
    #[cfg(test)]
    crate::library_io::pause_for_test("plugins_toggle_before_commit");
    if on {
        check_commit(is_native)?;
    }
    if on && is_native {
        verified_locked(dir, pid, allow)?;
    }
    let mut data = state_locked(dir)?;
    entry(&mut data, pid)["enabled"] = json!(on);
    save_locked(dir, &data)?;
    Ok(json!({"ok":true,"id":pid,"runtime":m["runtime"],"enabled":on,"warnings":warnings}))
}
