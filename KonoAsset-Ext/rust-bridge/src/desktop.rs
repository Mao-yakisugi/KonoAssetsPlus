use crate::{Context, config, protection::check_path};
use anyhow::{Result, ensure};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Value, json};
#[cfg(not(windows))]
use std::process::Command;
use std::{
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
};

mod shortcuts;
mod unity;
#[cfg(windows)]
mod win32;

#[derive(Default)]
pub(crate) struct Desktop {
    last_seen: Option<DateTime<Utc>>,
    browser: String,
    version: String,
    shortcuts: shortcuts::Switcher,
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn isolated(cfg: &Value) -> bool {
    cfg["port"] == 18322
        || cfg!(test)
        || (cfg!(debug_assertions) && env::var_os("KAP_TEST_WEB_FIXTURES").is_some())
}

pub(crate) fn simulated(cfg: &Value) -> bool {
    isolated(cfg) || env::var("KONOASSET_DISABLE_OS_OPEN").as_deref() == Ok("1")
}

// 引数には検証済みの絶対パスまたはガイドの固定URLだけを渡す。
#[cfg(windows)]
pub(crate) fn open(target: &OsStr) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let wide_target: Vec<u16> = target.encode_wide().collect();
    ensure!(
        !wide_target.is_empty() && !wide_target.contains(&0),
        "Invalid OS open target"
    );
    let mut target_z = wide_target;
    target_z.push(0);
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    // SAFETY: verb と target_z は NUL 終端された有効な UTF-16 文字列ポインタ。
    let res = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            target_z.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    ensure!(
        (res as isize) > 32,
        "ShellExecuteW failed with code {}",
        res as isize
    );
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn open(target: &OsStr) -> Result<()> {
    #[cfg(target_os = "macos")]
    let opener = "/usr/bin/open";
    #[cfg(not(target_os = "macos"))]
    let opener = "xdg-open";
    let mut child = Command::new(opener).arg(target).spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub(crate) fn guide(extension: &Path) -> Option<PathBuf> {
    let file = "extension-setup-guide.html";
    let docs = extension
        .ancestors()
        .skip(1)
        .take(2)
        .map(|base| (base, base.join("docs").join(file)));
    docs.chain([(extension, extension.join(file))])
        .find(|(base, path)| check_path(base, path).is_ok() && path.is_file())
        .map(|(_, path)| path)
}

const EXTENSION_ONLINE_WINDOW_SECS: i64 = 300;
const EXTENSION_RECENT_WINDOW_HOURS: i64 = 24;

impl Desktop {
    fn status(&self) -> Value {
        let now = Utc::now();
        let connected = self.last_seen.is_some_and(|t| {
            let elapsed = now.signed_duration_since(t);
            elapsed >= chrono::Duration::zero()
                && elapsed <= chrono::Duration::seconds(EXTENSION_ONLINE_WINDOW_SECS)
        });
        let recently_seen = self.last_seen.is_some_and(|t| {
            let elapsed = now.signed_duration_since(t);
            elapsed >= chrono::Duration::zero()
                && elapsed <= chrono::Duration::hours(EXTENSION_RECENT_WINDOW_HOURS)
        });
        json!({
            "connected": connected,
            "recentlySeen": recently_seen,
            "onlineWindowSec": EXTENSION_ONLINE_WINDOW_SECS,
            "lastSeenAt": self.last_seen.map(|t| t.to_rfc3339_opts(SecondsFormat::Secs, false)),
            "version": self.version,
            "browser": self.browser
        })
    }

    fn ping(&mut self, body: &Value) -> Value {
        self.last_seen = Some(Utc::now());
        for (field, extra, out) in [
            ("version", "._+-", &mut self.version),
            ("browser", " ._-", &mut self.browser),
        ] {
            let safe: String = text(&body[field])
                .trim()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || extra.contains(*c))
                .take(32)
                .collect();
            if !safe.is_empty() {
                *out = safe;
            }
        }
        json!({"ok":true,"browserExtension":self.status()})
    }
}

pub(crate) fn route(
    ctx: &mut Context,
    path: &str,
    _query: &str,
    body: Option<&Value>,
    extension: &Path,
    port: u16,
) -> Result<Option<(u16, Value)>> {
    let guide_url = || format!("http://127.0.0.1:{port}/extension-setup-guide.html");
    let simulated = simulated(&ctx.config);
    let result = match (path, body) {
        ("/api/extension/setup-info", None) => {
            let manifest = extension.join("manifest.json");
            let exists = check_path(extension, &manifest).is_ok() && manifest.is_file();
            json!({"ok":true,"extensionDir":extension,"manifestPath":manifest,"manifestExists":exists,
                "guideAvailable":guide(extension).is_some(),"guideUrl":guide_url(),"browserExtension":ctx.desktop.status()})
        }
        ("/api/extension/ping", Some(b)) => ctx.desktop.ping(b),
        ("/api/extension/open-folder", Some(_)) => {
            let manifest = extension.join("manifest.json");
            if check_path(extension, &manifest).is_err() || !manifest.is_file() {
                return Ok(Some((
                    404,
                    json!({"ok":false,"error":"Extension folder or manifest.json not found"}),
                )));
            }
            ensure!(extension.is_absolute(), "拡張機能のパスが不正です");
            if !simulated {
                open(extension.as_os_str())?;
            }
            json!({"ok":true,"path":extension,"simulated":simulated})
        }
        ("/api/extension/open-guide", Some(b)) => {
            if guide(extension).is_none() {
                return Ok(Some((
                    404,
                    json!({"ok":false,"error":"Extension setup guide not found"}),
                )));
            }
            let lang = match text(&b["lang"]).trim() {
                s @ ("en" | "ko" | "zh-CN" | "zh-TW") => s,
                _ => "ja",
            };
            let url = format!("{}?lang={lang}", guide_url());
            if !simulated {
                open(OsStr::new(&url))?;
            }
            json!({"ok":true,"url":url,"simulated":simulated})
        }
        ("/api/shortcuts/status", None) => shortcuts::status(ctx),
        ("/api/shortcuts/config", Some(b)) => shortcuts::update(ctx, b)?,
        ("/api/shortcuts/toggle-unity", Some(_)) => ctx.desktop.shortcuts.toggle(simulated),
        _ => return unity::route(ctx, path, body),
    };
    Ok(Some((200, result)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_only_opens_the_local_guide_and_ignores_linked_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let ext = root.path().join("app/extension");
        let docs = root.path().join("docs");
        std::fs::create_dir_all(&ext)?;
        std::fs::create_dir(&docs)?;
        let guide_file = docs.join("extension-setup-guide.html");
        std::fs::write(&guide_file, "guide")?;
        std::fs::write(ext.join("manifest.json"), "{}")?;
        let mut ctx = Context {
            config: json!({"port":18322}),
            library_id: None,
            managed: false,
            path: root.path().join("config.json"),
            db: None,
            library_root: root.path().to_path_buf(),
            desktop: Desktop::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
        };
        let mut call = |path: &str, b: &Value| -> Result<(u16, Value)> {
            route(&mut ctx, path, "", Some(b), &ext, 18322)?
                .ok_or_else(|| anyhow::anyhow!("応答なし"))
        };
        let guide_path = "/api/extension/open-guide";
        let (status, body) = call(guide_path, &json!({"lang":"en&url=bad"}))?;
        assert_eq!(status, 200);
        assert_eq!(
            body["url"],
            "http://127.0.0.1:18322/extension-setup-guide.html?lang=ja"
        );
        assert_eq!(body["simulated"], true);
        assert_eq!(
            call("/api/extension/open-folder", &json!({}))?.1["path"],
            json!(ext)
        );
        std::fs::hard_link(guide_file, root.path().join("other"))?;
        assert_eq!(call(guide_path, &json!({}))?.0, 404);
        assert!(
            call("/api/unity/send", &json!({"mode":"open_in_unity"}))
                .unwrap_err()
                .to_string()
                .contains("テスト環境")
        );
        Ok(())
    }
    #[test]
    fn ping_filters_fields_and_expires() {
        let mut desktop = Desktop::default();
        desktop.ping(&json!({"browser":" <Chrome> ","version":"v.1-+<>"}));
        desktop.ping(&json!({"browser":"!"}));
        let state = desktop.status();
        assert_eq!(state["browser"], "Chrome");
        assert_eq!(state["version"], "v.1-+");
        assert_eq!(state["connected"], true);
        assert_eq!(state["recentlySeen"], true);
        assert!(state["lastSeenAt"].is_string());

        // 10分前は「直近オンライン(connected)」は false だが、過去検出(recentlySeen/lastSeenAt)は保持する
        desktop.last_seen = Some(Utc::now() - chrono::Duration::minutes(10));
        let stale = desktop.status();
        assert_eq!(stale["connected"], false);
        assert_eq!(stale["recentlySeen"], true);
        assert!(stale["lastSeenAt"].is_string());

        // 24時間超はどちらも false
        desktop.last_seen = Some(Utc::now() - chrono::Duration::seconds(86401));
        let expired = desktop.status();
        assert_eq!(expired["connected"], false);
        assert_eq!(expired["recentlySeen"], false);
        assert!(expired["lastSeenAt"].is_string());
    }
}
