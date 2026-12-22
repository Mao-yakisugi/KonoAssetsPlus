use anyhow::{Context as _, Result, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub mod config;
pub mod db;
pub mod http;
pub mod identity;
pub mod protection;
mod stats;
pub mod store;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub type App = Arc<Mutex<Context>>;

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

pub struct Context {
    pub config: Value,
    pub library_id: Option<String>,
    pub managed: bool,
    path: PathBuf,
    db: Option<Connection>,
    library_root: PathBuf,
}

impl Context {
    pub fn open(path: PathBuf) -> Result<Self> {
        let mut ctx = Self {
            config: config::load(&path)?,
            path,
            library_id: None,
            managed: false,
            db: None,
            library_root: PathBuf::new(),
        };
        // 保存先が一時的に切断されていても、起動確認と再接続を受け付ける。
        if let Err(err) = ctx.snapshot() {
            eprintln!("[konoasset-ext] library unavailable: {err}");
        }
        Ok(ctx)
    }

    // 本体が選択を変更したときだけ新しい設定一式を作る。
    fn approved_change(&mut self) -> Result<Option<Value>> {
        if self.config["port"] == 18322 || !(self.managed || identity::managed_files()) {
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
        self.db = Some(db);
        self.library_id = Some(id);
        self.library_root = root;
        self.config = cfg;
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
        } else if self.config != candidate {
            config::save(&self.path, &candidate)?;
            self.config = candidate;
        }
        self.public_config()
    }
}
