//! 専用・共有・テストの各保存先を既存の識別台帳と照合する。
use crate::{config, db, resolve};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

const MARKER: &str = ".konoasset-plus.uuid";
static IDENTITY_LOCK: Mutex<()> = Mutex::new(());
type Records = BTreeMap<String, String>;

fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn local_dir() -> Option<PathBuf> {
    env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(|v| PathBuf::from(v).join("dev.konoassets.plus.app"))
}

pub fn managed_files() -> bool {
    local_dir().is_some_and(|dir| {
        [
            "library-selection.json",
            "private-library.txt",
            "preference.json",
        ]
        .iter()
        .any(|file| dir.join(file).try_exists().unwrap_or(true))
    })
}

#[cfg(windows)]
fn birth_ns(path: &Path) -> Result<i128> {
    use std::os::windows::fs::MetadataExt;
    // FILETIME は 1601 年基準、100 ns 単位。台帳は Unix 時刻の ns 単位。
    Ok((i128::from(fs::metadata(path)?.creation_time()) - 116444736000000000) * 100)
}

#[cfg(windows)]
fn folder_key(path: &Path, mode: &str) -> Result<String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FileIdInfo,
        GetFileInformationByHandleEx,
    };
    let file = fs::File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut info = FILE_ID_INFO::default();
    // SAFETY: file は呼び出し中有効。指定した情報クラスに対応する構造体とサイズを渡す。
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut info).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let inode = u128::from_le_bytes(info.FileId.Identifier);
    Ok(format!(
        "{mode}:{}:{inode}:{}",
        info.VolumeSerialNumber,
        birth_ns(path)?
    ))
}

#[cfg(unix)]
fn folder_key(path: &Path, mode: &str) -> Result<String> {
    use std::os::unix::fs::MetadataExt;
    let stat = fs::metadata(path)?;
    Ok(format!("{mode}:{}:{}:0", stat.dev(), stat.ino()))
}

struct Approved {
    path: PathBuf,
    state: Value,
}

fn read_approval(dir: &Path) -> Result<Option<Approved>> {
    let state_file = dir.join("library-selection.json");
    let prefs = dir.join("preference.json");
    if !state_file.is_file() || !prefs.is_file() {
        return Ok(None);
    }
    let (Ok(state), Ok(raw)) = (
        serde_json::from_slice::<Value>(&fs::read(state_file)?),
        serde_json::from_slice::<Value>(&fs::read(prefs)?),
    ) else {
        return Ok(None);
    };
    let Some(path) = raw.get("data").unwrap_or(&raw)["dataDirPath"]
        .as_str()
        .map(PathBuf::from)
    else {
        return Ok(None);
    };
    if !matches!(state["updating"], Value::Null | Value::Bool(false)) || !path.is_absolute() {
        return Ok(None);
    }
    ensure!(
        path.is_dir(),
        "既存の保存先に接続できません。Plus本体で再接続してください"
    );
    let (Some(chosen), Some(shared)) = (state["path"].as_str(), state["shared"].as_bool()) else {
        return Ok(None);
    };
    let target = resolve(&path)?;
    if target != resolve(Path::new(chosen))? {
        return Ok(None);
    }
    let marker = dir.join("private-library.txt");
    let private = marker.is_file() && resolve(Path::new(&fs::read_to_string(marker)?))? == target;
    if private == shared {
        return Ok(None);
    }
    if shared {
        if !state["uuid"].is_null() {
            return Ok(None);
        }
        #[cfg(windows)]
        if state["created"] != birth_ns(&target)?.to_string() {
            return Ok(None);
        }
    } else {
        let identity = target.join(MARKER);
        if !identity.is_file() || state["uuid"] != fs::read_to_string(identity)?.trim() {
            return Ok(None);
        }
    }
    Ok(Some(Approved { path, state }))
}

pub fn selection() -> Result<Option<Value>> {
    let Some(dir) = local_dir() else {
        return Ok(None);
    };
    Ok(read_approval(&dir)?.map(|approved| {
        json!({
            "konoasset_data_dir": approved.path, "share_original": approved.state["shared"]
        })
    }))
}

fn optional_bytes(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

struct Plan {
    id: String,
    registry: PathBuf,
    previous: Option<Vec<u8>>,
    changes: Option<Records>,
}

fn inherit_uuid(records: &mut Records, key: &str, root: &Path, local: &Path) -> Result<()> {
    let Some(approved) = read_approval(local)? else {
        return Ok(());
    };
    if approved.state["uuid"] != key[5..] || resolve(&approved.path)? != root {
        return Ok(());
    }
    if let Some(ids) = approved.state["ancestors"].as_array() {
        for id in ids {
            let old = Uuid::parse_str(id.as_str().context("移行元 UUID が不正です")?)?;
            if let Some(previous) = records.remove(&format!("uuid:{old}")) {
                records.insert(key.to_owned(), previous);
                break;
            }
        }
    }
    Ok(())
}

fn plan(root: &Path, plugin: &Path, mode: &str) -> Result<Plan> {
    let registry = plugin.join("libraries").join("identities.json");
    crate::protection::check_path(plugin, &registry)?;
    let previous = optional_bytes(&registry)?;
    let mut records: Records = serde_json::from_slice(previous.as_deref().unwrap_or(b"{}"))
        .context("ライブラリ識別情報が不正です")?;
    ensure!(
        records
            .values()
            .all(|id| id.len() == 64 && id.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))),
        "ライブラリ識別情報が不正です"
    );
    let path = root.to_string_lossy();
    #[cfg(windows)]
    let path = path.replace('/', "\\").to_lowercase();
    let pending = format!("missing:{}", digest(&format!("{mode}:{path}")));
    let mut key = pending.clone();
    let mut folder = None;
    if root.try_exists()? {
        ensure!(root.is_dir(), "ライブラリの保存先が不正です");
        let marker = root.join(MARKER);
        if mode == "PLUS" && marker.is_file() {
            let id = Uuid::parse_str(fs::read_to_string(marker)?.trim())?;
            key = format!("uuid:{id}");
            if !records.contains_key(&key) {
                folder = Some(folder_key(root, mode)?);
            }
        } else {
            key = folder_key(root, mode)?;
        }
    }
    if let Some(id) = records.get(&key) {
        return Ok(Plan {
            id: id.clone(),
            registry,
            previous,
            changes: None,
        });
    }
    if let Some(old) = folder {
        if let Some(local) = local_dir() {
            inherit_uuid(&mut records, &key, root, &local)?;
        }
        if !records.contains_key(&key)
            && let Some(prior) = records.remove(&old)
        {
            records.insert(key.clone(), prior);
        }
    }
    if !records.contains_key(&key) {
        let id = records.remove(&pending).unwrap_or_else(|| {
            let candidate = digest(&format!("library:{key}"));
            if records.values().any(|id| id == &candidate) {
                digest(&format!("new:{key}:{}", records.len()))
            } else {
                candidate
            }
        });
        records.insert(key.clone(), id);
    }
    Ok(Plan {
        id: records[&key].clone(),
        registry,
        previous,
        changes: Some(records),
    })
}

pub fn identify(root: &Path, plugin: &Path, mode: &str) -> Result<String> {
    let _guard = IDENTITY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Ok(plan(&resolve(root)?, plugin, mode)?.id)
}

pub fn registration_needed(root: &Path, plugin: &Path, mode: &str, active: &str) -> Result<bool> {
    let _guard = IDENTITY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let planned = plan(&resolve(root)?, plugin, mode)?;
    Ok(planned.id != active || planned.changes.is_some())
}

fn claim_owner(tx: &rusqlite::Transaction<'_>, id: &str, root: &Path, mode: &str) -> Result<()> {
    let mut statement = tx.prepare("SELECT id, destination FROM library_owner")?;
    let mut owners = statement.query([])?;
    let destination = root.to_string_lossy();
    if let Some(row) = owners.next()? {
        ensure!(
            row.get::<_, String>(0)? == id,
            "SQLiteの所有者が一致しません"
        );
        let old: String = row.get(1)?;
        ensure!(owners.next()?.is_none(), "SQLiteの所有者が複数あります");
        if old == destination {
            return Ok(());
        }
        if mode == "PLUS" {
            let prior = resolve(Path::new(&old))?;
            let before = prior.join(MARKER);
            let after = root.join(MARKER);
            if prior != root && before.is_file() && after.is_file() {
                let old_uuid = Uuid::parse_str(fs::read_to_string(before)?.trim())?;
                let new_uuid = Uuid::parse_str(fs::read_to_string(after)?.trim())?;
                ensure!(
                    old_uuid != new_uuid,
                    "別の保存先に同じライブラリUUIDがあります"
                );
            }
        }
    }
    tx.execute(
        "INSERT INTO library_owner (id,destination) VALUES (?1,?2)
        ON CONFLICT(id) DO UPDATE SET destination=excluded.destination",
        params![id, destination.as_ref()],
    )?;
    Ok(())
}

fn restore(path: &Path, old: Option<Vec<u8>>) -> Result<()> {
    if let Some(bytes) = old {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().context("保存先が不正です")?)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub fn activate(
    root: &Path,
    plugin: &Path,
    mode: &str,
    save: Option<(&Path, &Value)>,
) -> Result<(String, Connection)> {
    let _guard = IDENTITY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = resolve(root)?;
    let dir = plugin.join("libraries");
    crate::protection::check_path(plugin, &dir.join(".identities.lock"))?;
    fs::create_dir_all(&dir)?;
    // ほかのプロセスが別のライブラリを開く場合も台帳の更新が衝突しないようにする。
    let registry_lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(".identities.lock"))?;
    registry_lock
        .try_lock()
        .context("識別台帳のロックを取得できません")?;
    let plan = plan(&root, plugin, mode)?;
    let owner = dir.join(&plan.id);
    for name in [
        "sidecar.sqlite3",
        "sidecar.sqlite3-wal",
        "sidecar.sqlite3-shm",
        "sidecar.sqlite3-journal",
    ] {
        crate::protection::check_path(plugin, &owner.join(name))?;
    }
    let mut db = db::connect(&owner.join("sidecar.sqlite3"))?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    db::initialize(&tx)?;
    claim_owner(&tx, &plan.id, &root, mode)?;
    let current = self::plan(&root, plugin, mode)?;
    ensure!(
        current.id == plan.id && current.previous == plan.previous,
        "ライブラリが変更されました。再試行してください"
    );
    // 各ファイルは一時ファイルから置換し、置換に成功した分だけ逆順に復元する。
    let mut undo = Vec::new();
    let result = (|| -> Result<()> {
        if let Some((path, cfg)) = save {
            let old = optional_bytes(path)?;
            config::save(path, cfg)?;
            undo.push((path, old));
        }
        if let Some(records) = plan.changes {
            config::save(&plan.registry, &serde_json::to_value(records)?)?;
            undo.push((&plan.registry, plan.previous));
        }
        tx.commit()?;
        Ok(())
    })();
    if let Err(err) = result {
        let mut failures = vec![];
        for (path, old) in undo.into_iter().rev() {
            if let Err(e) = restore(path, old) {
                failures.push(format!("{} {e}", path.display()));
            }
        }
        if !failures.is_empty() {
            return Err(err.context(format!("復元に失敗しました {}", failures.join(", "))));
        }
        return Err(err);
    }
    Ok((plan.id, db))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_use_rename_and_owner_conflicts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("data");
        let plugin = tmp.path().join("plugin");
        let registry = plugin.join("libraries/identities.json");
        let id = identify(&root, &plugin, "PLUS")?;
        assert!(!plugin.exists());
        assert_eq!(activate(&root, &plugin, "PLUS", None)?.0, id);
        assert!(!registration_needed(&root, &plugin, "PLUS", &id)?);
        fs::create_dir(&root)?;
        assert_eq!(identify(&root, &plugin, "PLUS")?, id);
        assert!(registration_needed(&root, &plugin, "PLUS", &id)?);
        assert_eq!(activate(&root, &plugin, "PLUS", None)?.0, id);
        assert!(!registration_needed(&root, &plugin, "PLUS", &id)?);
        assert!(registration_needed(&root, &plugin, "PLUS", "stale")?);
        assert_ne!(identify(&root, &plugin, "TEST")?, id);
        let marker = Uuid::new_v4().to_string();
        fs::write(root.join(MARKER), &marker)?;
        assert_eq!(activate(&root, &plugin, "PLUS", None)?.0, id);
        let prior = fs::read(&registry)?;
        let moved = tmp.path().join("moved");
        fs::create_dir(&moved)?;
        fs::write(moved.join(MARKER), marker.to_uppercase())?;
        let cfg = tmp.path().join("config.json");
        fs::write(&cfg, b"{}")?;
        assert!(activate(&moved, &plugin, "PLUS", Some((&cfg, &json!({"x":1})))).is_err());
        assert_eq!(fs::read(&cfg)?, b"{}");
        assert_eq!(fs::read(&registry)?, prior);

        fs::remove_file(root.join(MARKER))?;
        let (same, db) = activate(&moved, &plugin, "PLUS", None)?;
        assert_eq!(same, id);
        db.execute("UPDATE library_owner SET id='wrong'", [])?;
        assert!(activate(&moved, &plugin, "PLUS", None).is_err());
        Ok(())
    }

    #[test]
    fn approval_required_to_inherit_an_ancestor() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let local = tmp.path();
        let root = resolve(local)?;
        let marker = Uuid::new_v4().to_string();
        let ancestor = Uuid::new_v4().to_string();
        fs::write(root.join(MARKER), &marker)?;
        fs::write(
            local.join("private-library.txt"),
            root.to_string_lossy().as_bytes(),
        )?;
        config::save(
            &local.join("preference.json"),
            &json!({"data":{"dataDirPath": root}}),
        )?;
        let selection = local.join("library-selection.json");
        let mut state = json!({"path":root,"shared":false,"uuid":marker,"ancestors":[ancestor],"updating":true});
        config::save(&selection, &state)?;
        let old = format!("uuid:{ancestor}");
        let new = format!("uuid:{marker}");
        let mut records = Records::from([(old.clone(), digest("owner"))]);
        inherit_uuid(&mut records, &new, &root, local)?;
        assert!(records.contains_key(&old));
        state["updating"] = json!(false);
        config::save(&selection, &state)?;
        inherit_uuid(&mut records, &new, &root, local)?;
        assert_eq!(records.get(&new), Some(&digest("owner")));
        assert!(!records.contains_key(&old));
        Ok(())
    }

    #[test]
    #[cfg(windows)]
    fn shared_approval_requires_matching_birth_and_no_private_marker() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = resolve(tmp.path())?;
        config::save(&root.join("preference.json"), &json!({"dataDirPath":root}))?;
        let state = root.join("library-selection.json");
        let mut choice = json!({"path":root, "shared":true,"created":"stale"});
        config::save(&state, &choice)?;
        assert!(read_approval(&root)?.is_none());
        choice["created"] = json!(birth_ns(&root)?.to_string());
        config::save(&state, &choice)?;
        assert!(read_approval(&root)?.is_some());
        fs::write(
            root.join("private-library.txt"),
            root.to_string_lossy().as_bytes(),
        )?;
        assert!(read_approval(&root)?.is_none());
        Ok(())
    }

    #[test]
    fn busy_registry_fails_without_publishing() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("libraries");
        fs::create_dir(&dir)?;
        let lock = fs::File::create(dir.join(".identities.lock"))?;
        lock.try_lock()?;
        assert!(activate(temp.path(), temp.path(), "TEST", None).is_err());
        assert!(!dir.join("identities.json").exists());
        Ok(())
    }

    #[test]
    fn failed_save_rolls_back_ownership_and_keeps_registry() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("data");
        let plugin = tmp.path().join("plugin");
        fs::create_dir(&root)?;
        let (_, db) = activate(&root, &plugin, "TEST", None)?;
        let registry = plugin.join("libraries/identities.json");
        let before = fs::read(&registry)?;
        db.execute("UPDATE library_owner SET destination='prior'", [])?;
        assert!(activate(&root, &plugin, "TEST", Some((&root, &json!({})))).is_err());
        let after: String = db.query_row("SELECT destination FROM library_owner", [], |row| {
            row.get(0)
        })?;
        assert_eq!(after, "prior");
        assert_eq!(fs::read(&registry)?, before);
        fs::write(&registry, br#"{"x":"../escape"}"#)?;
        assert!(identify(&root, &plugin, "TEST").is_err());
        Ok(())
    }
}
