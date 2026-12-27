//! ダウンロード候補の検出とライブラリごとの監視キュー。
use crate::{
    Context,
    assets::{self, allowed, copy_unique, flag, hash, local, string, values},
    booth, config,
    protection::check_path,
    store,
};
use anyhow::{Context as _, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::MutexGuard,
};

mod history;
mod imports;
mod watcher;
pub(crate) use watcher::Cache;
pub use watcher::watch;

// 履歴コピーや外部通信の間に認可設定・保存先が変わった場合は結果を採用しない。
pub(crate) struct DownloadTarget {
    config: Value,
    library_id: Option<String>,
    library_root: PathBuf,
}

impl DownloadTarget {
    pub(crate) fn read(ctx: &Context) -> Self {
        Self {
            config: ctx.config.clone(),
            library_id: ctx.library_id.clone(),
            library_root: ctx.library_root.clone(),
        }
    }

    pub(crate) fn verify(&self, ctx: &Context) -> Result<()> {
        ensure!(
            self.library_id == ctx.library_id
                && self.library_root == ctx.library_root
                && self.config == ctx.config,
            "ライブラリまたは設定が変更されました。再実行してください"
        );
        ctx.check_identity()
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|s| format!(".{}", s.to_string_lossy().to_lowercase()))
        .unwrap_or_default()
}

pub(crate) fn route(
    app: &crate::App,
    ctx: MutexGuard<'_, Context>,
    path: &str,
    query: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let response = match (path, body) {
        ("/api/watcher/queue", None) => (200, watcher::list(&ctx, query)?),
        ("/api/watcher/scan", Some(_)) => (200, watcher::scan(app, ctx)?),
        (p, Some(body)) if p.starts_with("/api/watcher/queue/") && p.ends_with("/status") => {
            let id = p
                .trim_start_matches("/api/watcher/queue/")
                .trim_end_matches("/status")
                .trim_matches('/');
            watcher::status(&ctx, id, string(&body["status"]))?
        }
        ("/api/downloads/history-dbs", None) => {
            (200, json!({"items":history::discover(&ctx.config)}))
        }
        ("/api/downloads/scan", Some(body)) => (200, history::scan(app, ctx, body)?),
        ("/api/downloads/import", Some(body)) => imports::import(&ctx, body)?,
        ("/api/downloads/auto-link", Some(body)) => imports::auto_link(&ctx, body)?,
        _ => return Ok(None),
    };
    Ok(Some(response))
}
