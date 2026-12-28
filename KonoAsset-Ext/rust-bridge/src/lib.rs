use anyhow::{Context as _, Result, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
};

mod assets;
pub mod background;
mod booth;
mod boxes;
pub mod config;
pub mod db;
mod desktop;
mod downloads;
pub mod http;
pub mod identity;
mod mcp;
mod migration;
mod plugins;
pub use mcp::stdio::run as mcp_stdio;

pub fn set_parent_approval_secret(secret: String) -> bool {
    mcp::set_parent_approval_secret(secret)
}
pub mod protection;
#[cfg(windows)]
#[path = "../../../shared/bridge_security/safe_path.rs"]
pub(crate) mod safe_path;
mod stats;
#[cfg(test)]
mod stopped_tests;
mod storage;
pub mod store;
mod web;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub type App = Arc<Mutex<Context>>;

mod library_io;

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Micros, false)
}

fn percent_decode(value: &str) -> String {
    percent_encoding::percent_decode_str(value)
        .decode_utf8_lossy()
        .into_owned()
}

fn percent_decode_query(value: &str) -> String {
    let spaces = value.replace('+', " ");
    percent_encoding::percent_decode_str(&spaces)
        .decode_utf8_lossy()
        .into_owned()
}

/// Path.resolve(strict=False) と同様、まだ存在しない末尾部分を保持する。
pub fn resolve(path: &Path) -> Result<PathBuf> {
    let absolute = std::path::absolute(if path.as_os_str().is_empty() {
        Path::new(".")
    } else {
        path
    })?;
    let mut base = absolute.as_path();
    loop {
        match dunce::canonicalize(base) {
            Ok(mut root) => {
                for part in absolute.strip_prefix(base)?.components() {
                    match part {
                        std::path::Component::ParentDir => {
                            root.pop();
                        }
                        _ => root.push(part),
                    }
                }
                return Ok(root);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                base = base.parent().context(err)?;
            }
            Err(err) => return Err(err.into()),
        }
    }
}

#[derive(Clone, Default)]
pub struct ReadSnapshot {
    pub config: Value,
    pub library_id: Option<String>,
    pub managed: bool,
    pub library_root: PathBuf,
}

impl ReadSnapshot {
    pub fn connection_config(&self) -> Value {
        let matches = self.library_id.as_ref().is_some_and(|id| {
            config::verify_target(&self.config, &self.library_root).is_ok()
                && (!self.managed || identity::selection().is_ok_and(|s| s.is_some()))
                && identity::identify(
                    &config::root(&self.config),
                    &config::plugin(&self.config),
                    config::environment(&self.config),
                )
                .is_ok_and(|now| now == *id)
        });
        json!({
            "environment": config::environment(&self.config),
            "libraryId": self.library_id,
            "targetMatch": matches,
        })
    }
}

pub struct Context {
    pub config: Value,
    pub library_id: Option<String>,
    pub managed: bool,
    path: PathBuf,
    db: Option<Connection>,
    library_root: PathBuf,
    desktop: desktop::Desktop,
    watch_cache: downloads::Cache,
    settings_changed: tokio::sync::watch::Sender<()>,
    read_snapshot: Arc<RwLock<ReadSnapshot>>,
}

impl Context {
    fn conn(&self) -> Result<&Connection> {
        self.db.as_ref().context("SQLite未接続")
    }

    fn backups_dir(&self) -> Result<PathBuf> {
        let base = config::plugin(&self.config);
        let dir = base
            .join("libraries")
            .join(self.library_id.as_ref().context("ライブラリ未接続")?)
            .join("backups");
        protection::check_path(&base, &dir)?;
        Ok(dir)
    }

    fn check_identity(&self) -> Result<()> {
        if !config::is_test_port(&self.config) && (self.managed || identity::managed_files()) {
            ensure!(
                identity::selection()?.is_some(),
                "Plus本体の保存先と共有承認を確認してください"
            );
            config::verify_target(&self.config, &self.library_root)?;
        }
        ensure!(
            self.library_id.as_ref() == Some(&self.current_id(&self.config)?),
            "ライブラリが入れ替わりました。再読み込みしてください"
        );
        Ok(())
    }

    fn check_write(&self, allow: bool) -> Result<()> {
        self.check_write_with_running(store::is_konoasset_running(), allow)
    }

    pub(crate) fn check_write_with_running(
        &self,
        running: Option<bool>,
        allow: bool,
    ) -> Result<()> {
        self.check_identity()?;
        ensure!(
            self.library_root.is_dir(),
            std::io::Error::new(std::io::ErrorKind::NotFound, "保存先に再接続してください")
        );
        config::verify_target(&self.config, &self.library_root)?;
        // 呼び出し側の指定にかかわらず、保存直前の設定で許可を再確認する。
        let effective_allow = allow && self.config["allow_write_while_running"] == true;
        protection::permit_write(running, effective_allow)
    }

    // 共有保存先でも稼働中の書き込みは設定と処理側の両方が許可した場合に限る。
    pub(crate) fn check_import_with(&self, allow_if_running: bool) -> Result<()> {
        self.check_write(allow_if_running)
    }

    // Phase 3 の取り込み既定 (downloads/imports 等) では稼働時の上書きを許可しない。
    fn check_import(&self) -> Result<()> {
        self.check_import_with(false)
    }

    pub fn read_snapshot(&self) -> Arc<RwLock<ReadSnapshot>> {
        Arc::clone(&self.read_snapshot)
    }

    pub(crate) fn sync_read_snapshot(&self) {
        let mut guard = self
            .read_snapshot
            .write()
            .unwrap_or_else(|e| e.into_inner());
        guard.config = self.config.clone();
        guard.library_id = self.library_id.clone();
        guard.managed = self.managed;
        guard.library_root = self.library_root.clone();
    }

    pub fn open(path: PathBuf) -> Result<Self> {
        let cfg = config::load(&path)?;
        let read_snapshot = Arc::new(RwLock::new(ReadSnapshot {
            config: cfg.clone(),
            library_id: None,
            managed: false,
            library_root: PathBuf::new(),
        }));
        let mut ctx = Self {
            config: cfg,
            path,
            library_id: None,
            managed: false,
            db: None,
            desktop: desktop::Desktop::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            library_root: PathBuf::new(),
            read_snapshot,
        };
        // 保存先が一時的に切断されていても、起動確認と再接続を受け付ける。
        if let Err(err) = ctx.snapshot() {
            eprintln!("[konoasset-ext] library unavailable: {err}");
        }
        ctx.sync_read_snapshot();
        Ok(ctx)
    }

    // 本体が選択を変更したときだけ新しい設定一式を作る。
    fn approved_change(&mut self) -> Result<Option<Value>> {
        if config::is_test_port(&self.config) || !(self.managed || identity::managed_files()) {
            return Ok(None);
        }
        self.managed = true;
        let patch = identity::selection()?
            .context("Plus本体で保存先と共有承認を確認し、再接続してください")?;
        if ["konoasset_data_dir", "share_original"]
            .iter()
            .all(|key| self.config[*key] == patch[*key])
        {
            config::verify_target(&self.config, &config::root(&self.config))?;
            return Ok(None);
        }
        let (cfg, _) = config::patch(&self.config, &patch)?;
        config::verify_target(&cfg, &config::root(&cfg))?;
        Ok(Some(cfg))
    }

    fn activate(&mut self, cfg: Value) -> Result<()> {
        let root = resolve(&config::root(&cfg))?;
        let save = (cfg != self.config).then_some((self.path.as_path(), &cfg));
        let (id, db) = identity::activate(
            &root,
            &config::plugin(&cfg),
            config::environment(&cfg),
            save,
        )?;
        self.watch_cache = Default::default();
        self.db = Some(db);
        self.library_id = Some(id);
        self.library_root = root;
        self.config = cfg;
        self.sync_read_snapshot();
        self.settings_changed.send_replace(());
        Ok(())
    }

    fn current_id(&self, cfg: &Value) -> Result<String> {
        identity::identify(
            &config::root(cfg),
            &config::plugin(cfg),
            config::environment(cfg),
        )
    }

    pub fn snapshot(&mut self) -> Result<()> {
        match self.approved_change() {
            Ok(Some(cfg)) => return self.activate(cfg),
            Ok(None) => {}
            // 既存の接続は維持し、connection_config で targetMatch=false を返す。
            Err(_) if self.library_id.is_some() => return Ok(()),
            Err(err) => return Err(err),
        }
        let attach = match self.library_id.as_deref() {
            None => true,
            Some(id) => identity::registration_needed(
                &config::root(&self.config),
                &config::plugin(&self.config),
                config::environment(&self.config),
                id,
            )?,
        };
        if attach {
            self.activate(self.config.clone())?;
        }
        Ok(())
    }

    pub fn connection_config(&self) -> Value {
        let matches = self.library_id.as_ref().is_some_and(|id| {
            config::verify_target(&self.config, &self.library_root).is_ok()
                && (!self.managed || identity::selection().is_ok_and(|s| s.is_some()))
                && self.current_id(&self.config).is_ok_and(|now| now == *id)
        });
        json!({"environment": config::environment(&self.config), "libraryId": self.library_id, "targetMatch": matches})
    }

    pub fn public_config(&self) -> Result<Value> {
        let mut data = config::public(&self.config);
        data["libraryManaged"] = self.managed.into();
        data["pendingCount"] = match &self.db {
            None => Value::Null,
            Some(db) => db.query_row(
                "SELECT COUNT(*) FROM booth_crawl_list WHERE list_type='purchased' AND status='pending'",
                [], |r| r.get::<_, i64>(0))?.into(),
        };
        let connection = self.connection_config();
        for field in ["environment", "libraryId", "targetMatch"] {
            data[field] = connection[field].clone();
        }
        Ok(data)
    }

    fn save_settings(&mut self, candidate: Value) -> Result<()> {
        if candidate != self.config {
            config::save(&self.path, &candidate)?;
            self.config = candidate;
            self.sync_read_snapshot();
            self.settings_changed.send_replace(());
        }
        Ok(())
    }

    pub fn update_config(&mut self, patch: Value) -> Result<Value> {
        let (candidate, rebuild) = config::patch(&self.config, &patch)?;
        if rebuild || self.library_id.as_ref() != Some(&self.current_id(&candidate)?) {
            let change = self.approved_change()?;
            if self.managed {
                let approved = change.as_ref().unwrap_or(&self.config);
                for key in ["konoasset_data_dir", "share_original"] {
                    ensure!(
                        approved[key] == candidate[key],
                        "保存先と共有区分はPlus本体で変更してください"
                    );
                }
            }
            ensure!(
                config::root(&candidate).is_absolute(),
                "保存先には絶対パスを指定してください"
            );
            self.activate(candidate)?;
        } else {
            self.save_settings(candidate)?;
        }
        self.configure_desktop();
        self.public_config()
    }
}

pub(crate) fn resolve_allow_if_running(config: &Value, body: &Value) -> bool {
    if config["allow_write_while_running"] != true {
        return false;
    }
    body.get("allowIfRunning")
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

#[cfg(test)]
mod allow_write_while_running_tests {
    use super::*;

    #[test]
    fn resolve_never_overrides_disabled_config_with_body_true() {
        let cfg_on = json!({"allow_write_while_running": true});
        let cfg_off = json!({"allow_write_while_running": false});
        assert!(!resolve_allow_if_running(
            &cfg_off,
            &json!({"allowIfRunning": true})
        ));
        assert!(resolve_allow_if_running(
            &cfg_on,
            &json!({"allowIfRunning": true})
        ));
        assert!(!resolve_allow_if_running(
            &cfg_on,
            &json!({"allowIfRunning": false})
        ));
    }

    #[test]
    fn resolve_falls_back_to_config_when_missing_or_null() {
        let cfg_on = json!({"allow_write_while_running": true});
        let cfg_off = json!({"allow_write_while_running": false});
        assert!(resolve_allow_if_running(&cfg_on, &json!({})));
        assert!(resolve_allow_if_running(
            &cfg_on,
            &json!({"allowIfRunning": null})
        ));
        assert!(resolve_allow_if_running(&cfg_on, &Value::Null));
        assert!(!resolve_allow_if_running(&cfg_off, &json!({})));
        assert!(!resolve_allow_if_running(
            &cfg_off,
            &json!({"allowIfRunning": null})
        ));
        assert!(!resolve_allow_if_running(&json!({}), &json!({})));
    }

    #[test]
    fn resolve_ignores_non_bool_values_and_uses_config() {
        let cfg_off = json!({"allow_write_while_running": false});
        let cfg_on = json!({"allow_write_while_running": true});
        assert!(!resolve_allow_if_running(
            &cfg_off,
            &json!({"allowIfRunning": "true"})
        ));
        assert!(resolve_allow_if_running(
            &cfg_on,
            &json!({"allowIfRunning": "false"})
        ));
    }

    #[test]
    fn permit_write_allows_running_only_when_explicitly_enabled() {
        assert!(protection::permit_write(Some(true), true).is_ok());
        assert!(protection::permit_write(Some(true), false).is_err());
        assert!(protection::permit_write(None, true).is_err());
        assert!(protection::permit_write(None, false).is_err());
        assert!(protection::permit_write(Some(false), false).is_ok());
        assert!(protection::permit_write(Some(false), true).is_ok());
    }

    #[test]
    fn m01_test_port_helper_matches_18322_in_test_builds() {
        assert!(config::is_test_port_num(config::TEST_PORT));
        assert!(!config::is_test_port_num(18321));
        assert!(config::is_test_port(&json!({"port": 18322})));
        assert!(!config::is_test_port(&json!({"port": 18321})));
    }

    #[test]
    fn l02_read_snapshot_does_not_block_while_context_mutex_is_held() {
        let snap = Arc::new(RwLock::new(ReadSnapshot {
            config: json!({"port": 18321, "share_original": false}),
            library_id: Some("lib-1".to_string()),
            managed: false,
            library_root: PathBuf::new(),
        }));
        let ctx = Context {
            config: json!({"port": 18321, "share_original": false}),
            library_id: Some("lib-1".to_string()),
            managed: false,
            path: PathBuf::new(),
            db: None,
            library_root: PathBuf::new(),
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Arc::clone(&snap),
        };
        let app: App = Arc::new(Mutex::new(ctx));
        let _held = app.lock().unwrap();
        let guard = snap
            .try_read()
            .expect("read_snapshot must not block on Mutex<Context>");
        assert_eq!(guard.library_id.as_deref(), Some("lib-1"));
        assert_eq!(config::environment(&guard.config), "PLUS");
    }
}
