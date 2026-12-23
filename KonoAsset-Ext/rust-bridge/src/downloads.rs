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
};

mod history;
mod imports;
mod watcher;
pub(crate) use watcher::Cache;
pub use watcher::watch;

fn extension(path: &Path) -> String {
    path.extension()
        .map(|s| format!(".{}", s.to_string_lossy().to_lowercase()))
        .unwrap_or_default()
}

pub(crate) fn route(
    ctx: &mut Context,
    path: &str,
    query: &str,
    body: Option<&Value>,
) -> Result<Option<(u16, Value)>> {
    let response = match (path, body) {
        ("/api/watcher/queue", None) => (200, watcher::list(ctx, query)?),
        ("/api/watcher/scan", Some(_)) => (200, watcher::scan(ctx)?),
        (p, Some(body)) if p.starts_with("/api/watcher/queue/") && p.ends_with("/status") => {
            let id = p
                .trim_start_matches("/api/watcher/queue/")
                .trim_end_matches("/status")
                .trim_matches('/');
            watcher::status(ctx, id, string(&body["status"]))?
        }
        ("/api/downloads/history-dbs", None) => (200, json!({"items":history::discover(ctx)})),
        ("/api/downloads/scan", Some(body)) => (200, history::scan(ctx, body)?),
        ("/api/downloads/import", Some(body)) => imports::import(ctx, body)?,
        ("/api/downloads/auto-link", Some(body)) => imports::auto_link(ctx, body)?,
        _ => return Ok(None),
    };
    Ok(Some(response))
}
