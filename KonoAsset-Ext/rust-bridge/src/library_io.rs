use crate::{App, Context, config, protection::check_path};
use anyhow::{Context as _, Result, ensure};
use rusqlite::{Connection, OpenFlags};
use std::{path::PathBuf, sync::MutexGuard};

/// 検証済みの選択を固定する。共有 Context のガードや書き込み用接続を持ち出さない。
pub(crate) struct LibraryIo {
    view: Context,
    database: Option<PathBuf>,
}

impl LibraryIo {
    pub fn capture(ctx: &Context) -> Self {
        Self {
            view: Context {
                config: ctx.config.clone(),
                library_id: ctx.library_id.clone(),
                managed: ctx.managed,
                path: ctx.path.clone(),
                db: None,
                library_root: ctx.library_root.clone(),
                desktop: Default::default(),
                watch_cache: Default::default(),
                settings_changed: tokio::sync::watch::channel(()).0,
                read_snapshot: Default::default(),
            },
            database: ctx
                .db
                .as_ref()
                .and_then(Connection::path)
                .map(PathBuf::from),
        }
    }

    pub fn view(&self) -> &Context {
        &self.view
    }

    pub fn open_reader(&mut self) -> Result<()> {
        let Some(path) = &self.database else {
            return Ok(());
        };
        let db = self.open_existing(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("BEGIN DEFERRED")?;
        self.verify_owner(&db)?;
        self.view.db = Some(db);
        Ok(())
    }

    // 既存の接続を共有せず、移行専用のトランザクションを使う。DB の新規作成は禁止。
    pub fn migration_writer(&self) -> Result<Connection> {
        let path = self.database.as_deref().context("SQLite未接続")?;
        self.open_existing(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
    }

    fn open_existing(&self, path: &std::path::Path, flags: OpenFlags) -> Result<Connection> {
        let base = config::plugin(&self.view.config);
        for suffix in ["", "-wal", "-shm", "-journal"] {
            check_path(
                &base,
                &path.with_file_name(format!("sidecar.sqlite3{suffix}")),
            )?;
        }
        ensure!(path.ends_with("sidecar.sqlite3"), "Invalid sidecar path");
        Ok(Connection::open_with_flags(path, flags)?)
    }

    pub fn verify_owner(&self, db: &Connection) -> Result<()> {
        let id = self
            .view
            .library_id
            .as_deref()
            .context("ライブラリ未接続")?;
        let root = self.view.library_root.to_string_lossy();
        let matches: bool = db.query_row(
            "SELECT count(*) = 1 AND count(CASE WHEN id = ? AND destination = ? THEN 1 END) = 1 FROM library_owner",
            rusqlite::params![id, root.as_ref()],
            |row| row.get(0),
        )?;
        ensure!(matches, "SQLiteの所有者が一致しません");
        Ok(())
    }

    pub fn verify(&self, ctx: &Context) -> Result<()> {
        ensure!(
            self.view.library_id == ctx.library_id
                && self.view.library_root == ctx.library_root
                && self.view.config == ctx.config
                && self.view.managed == ctx.managed
                && self.view.path == ctx.path,
            "ライブラリまたは設定が変更されました。再読み込みしてください"
        );
        Ok(())
    }

    pub fn current<'a>(&self, app: &'a App) -> Result<MutexGuard<'a, Context>> {
        let ctx = app
            .lock()
            .map_err(|_| anyhow::anyhow!("設定を取得できません"))?;
        self.verify(&ctx)?;
        Ok(ctx)
    }
}

#[cfg(test)]
thread_local! {
    pub(crate) static IO_PAUSE: std::cell::RefCell<Option<IoPause>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) type IoPause = (&'static str, Box<dyn FnOnce()>);

#[cfg(test)]
pub(crate) fn pause_for_test(stage: &str) {
    if let Some((target, pause)) = IO_PAUSE.take() {
        if target == stage {
            pause();
        } else {
            IO_PAUSE.set(Some((target, pause)));
        }
    }
}
