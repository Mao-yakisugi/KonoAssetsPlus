#[cfg(windows)]
use super::win32;
use super::{Context, Result, Value, config, ensure, isolated, json, text};
use anyhow::bail;
use std::sync::{Arc, Mutex};

#[derive(Clone, PartialEq, Eq, Debug)]
pub(super) struct Hotkey {
    pub label: String,
    pub modifiers: u32,
    pub vk: u32,
}

fn parse(raw: &str) -> Result<Hotkey> {
    let raw = raw.trim();
    ensure!(
        !raw.is_empty(),
        "ショートカットキーが空です（例: F9, Alt+Q）"
    );
    let mut modifiers = 0;
    let mut key = None;
    for part in raw.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        let token = part.to_ascii_uppercase();
        modifiers |= match token.as_str() {
            "CTRL" | "CONTROL" => 2,
            "ALT" => 1,
            "SHIFT" => 4,
            "WIN" | "META" | "SUPER" => 8,
            _ => {
                ensure!(
                    key.replace(token).is_none(),
                    "メインキーを複数指定できません: {raw}"
                );
                0
            }
        }
    }
    ensure!(
        key.is_some() || modifiers != 0,
        "ショートカットキーの形式が不正です"
    );
    let Some(key) = key else {
        bail!("修飾キーだけでなくメインキーも指定してください（例: F9, Alt+Q）")
    };
    let (label, vk, standalone) = match key.as_str() {
        "PAUSE" => ("Pause", 0x13, true),
        "INS" | "INSERT" => ("Insert", 0x2D, true),
        "SCROLL" | "SCRLK" | "SCROLLLOCK" => ("ScrollLock", 0x91, true),
        "SPACE" => ("Space", 0x20, false),
        "TAB" => ("Tab", 9, false),
        "TILDE" | "BACKQUOTE" | "~" | "`" => ("Backquote", 0xc0, false),
        s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphanumeric() => {
            (s, u32::from(s.as_bytes()[0]), false)
        }
        s => {
            let n = s
                .strip_prefix('F')
                .and_then(|n| n.parse::<u32>().ok())
                .unwrap_or_default();
            ensure!(
                (1..=12).contains(&n) && s == format!("F{n}"),
                "未対応のキーです: '{key}'（F1〜F12 / Pause / Insert / 英数字+修飾キーに対応）"
            );
            (s, 0x6f + n, true)
        }
    };
    ensure!(
        standalone || modifiers != 0,
        "文字キー '{}' 単体は誤操作防止のため指定できません。F1〜F12 単体、または Alt/Ctrl/Shift との組み合わせを指定してください。",
        label.to_ascii_uppercase()
    );
    let mut canonical = String::new();
    for (bit, name) in [(2, "Ctrl+"), (1, "Alt+"), (4, "Shift+"), (8, "Win+")] {
        if modifiers & bit != 0 {
            canonical.push_str(name);
        }
    }
    canonical.push_str(label);
    Ok(Hotkey {
        label: canonical,
        modifiers,
        vk,
    })
}

fn binding(config: &Value) -> (bool, Hotkey) {
    match parse(text(&config["unity_toggle_hotkey"])) {
        Ok(key) => (config["unity_toggle_hotkey_enabled"] == true, key),
        Err(_) => (
            false,
            parse("F9").expect("valid fallback hotkey literal F9"),
        ),
    }
}

#[derive(Default)]
pub(super) struct Switcher {
    #[cfg(windows)]
    worker: Option<win32::Worker>,
    #[cfg(windows)]
    started: bool,
    state: Arc<Mutex<Windows>>,
    error: Option<String>,
}

impl Context {
    pub fn start_desktop(&mut self) {
        #[cfg(windows)]
        {
            self.desktop.shortcuts.started = true;
        }
        self.configure_desktop();
    }

    pub fn stop_desktop(&mut self) {
        #[cfg(windows)]
        {
            self.desktop.shortcuts.started = false;
            self.desktop.shortcuts.worker = None;
        }
    }

    pub(crate) fn configure_desktop(&mut self) {
        #[cfg(windows)]
        {
            let manager = &mut self.desktop.shortcuts;
            let (enabled, key) = binding(&self.config);
            if !manager.started || isolated(&self.config) {
                manager.worker = None;
                manager.error = None;
                return;
            }
            manager.rebind(enabled.then_some(key));
        }
    }
}

impl Switcher {
    #[cfg(windows)]
    fn rebind(&mut self, next: Option<Hotkey>) {
        if self
            .worker
            .as_ref()
            .is_some_and(|w| w.key == next && w.running() && self.error.is_none())
        {
            return;
        }
        // 登録したスレッドで先に解除を済ませてから、新しい設定で登録する。
        self.worker = None;
        match win32::Worker::start(next, self.state.clone()) {
            Ok((worker, error)) => {
                self.worker = Some(worker);
                self.error = error;
            }
            Err(error) => self.error = Some(error.to_string()),
        }
    }
    pub(super) fn toggle(&self, isolated: bool) -> Value {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .toggle(isolated)
    }
    fn status(&self, cfg: &Value) -> Value {
        let (enabled, key) = binding(cfg);
        #[cfg(windows)]
        let running = self.worker.as_ref().is_some_and(win32::Worker::running);
        #[cfg(not(windows))]
        let running = false;
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (kono, unity) = state.list(super::simulated(cfg));
        let take = |windows: Vec<Window>| {
            windows
                .into_iter()
                .take(3)
                .map(|w| json!({"title":w.title,"process":w.process}))
                .collect::<Vec<_>>()
        };
        json!({"platformSupported":cfg!(windows),"enabled":enabled,"hotkey":key.label,
            "running":running,"registered":running&&enabled&&self.error.is_none(),"registerError":self.error,
            "detectedKonoAsset":take(kono),"detectedUnity":take(unity),"lastToggle":state.last})
    }
}

pub(super) struct Window {
    pub handle: usize,
    pub title: String,
    pub process: String,
    pub minimized: bool,
}

#[derive(Default)]
pub(super) struct Windows {
    unity: usize,
    last: Value,
}

impl Windows {
    fn classify(&self, windows: Vec<Window>) -> (Vec<Window>, Vec<Window>) {
        let (mut kono, mut unity) = (Vec::new(), Vec::new());
        for w in windows {
            let proc = w.process.to_ascii_lowercase();
            let title = w.title.to_ascii_lowercase();
            if proc == "unity.exe" {
                unity.push(w);
            } else if proc.contains("konoasset")
                || (title.contains("konoasset")
                    && !title.contains("bridge")
                    && !title.contains("devtools")
                    && !matches!(
                        proc.as_str(),
                        "cmd.exe"
                            | "powershell.exe"
                            | "pwsh.exe"
                            | "conhost.exe"
                            | "windowsterminal.exe"
                    ))
            {
                kono.push(w);
            }
        }
        kono.sort_by_key(|w| {
            (
                !w.process.to_ascii_lowercase().contains("konoasset"),
                w.minimized,
            )
        });
        unity.sort_by_key(|w| (w.handle != self.unity, w.minimized));
        (kono, unity)
    }
    fn list(&self, _isolated: bool) -> (Vec<Window>, Vec<Window>) {
        #[cfg(windows)]
        if !_isolated {
            return self.classify(win32::enumerate());
        }
        self.classify(Vec::new())
    }
    pub fn toggle(&mut self, isolated: bool) -> Value {
        let (kono, unity) = self.list(isolated);
        #[cfg(windows)]
        let fg = if isolated { 0 } else { win32::foreground() };
        #[cfg(not(windows))]
        let fg = 0;
        let to_unity = kono.iter().any(|w| w.handle == fg);
        if unity.iter().any(|w| w.handle == fg) {
            self.unity = fg;
        }
        let (target, name, app) = if to_unity {
            (unity.first(), "unity", "Unity")
        } else {
            (kono.first(), "konoasset", "KonoAsset+Plus")
        };
        let mut res = json!({"action":format!("to_{name}"),"timestamp":chrono::Utc::now().timestamp_micros() as f64/1e6});
        if let Some(w) = target {
            if to_unity {
                self.unity = w.handle;
            }
            #[cfg(windows)]
            let ok = win32::focus(w);
            #[cfg(not(windows))]
            let ok = false;
            res["targetTitle"] = json!(w.title);
            res["targetProcess"] = json!(w.process);
            res["ok"] = json!(ok);
            res["reason"] = if ok {
                Value::Null
            } else {
                json!("focus_failed")
            };
            res["message"] = json!(if ok {
                format!("{app} へ切り替えました: {}", w.title)
            } else {
                format!("{app} ウィンドウの前面化に失敗しました")
            });
        } else {
            res["ok"] = json!(false);
            res["reason"] = json!(format!("{name}_not_running"));
            res["message"] = json!(if to_unity {
                "起動中の Unity Editor ウィンドウが見つかりません"
            } else {
                "起動中の KonoAsset+Plus ウィンドウが見つかりません"
            });
        }
        self.last = res.clone();
        res
    }
}

fn defaults() -> Value {
    json!({"search":"Ctrl+K","searchAlt":"/","openSettings":"Alt+P","openDashboard":"Alt+D","openPlugins":"Alt+L","openHelp":"?"})
}

pub(super) fn status(ctx: &Context) -> Value {
    let mut merged = defaults();
    if let (Some(target), Some(overrides)) = (
        merged.as_object_mut(),
        ctx.config["app_shortcut_bindings"].as_object(),
    ) {
        target.extend(overrides.clone());
    }
    json!({"appShortcutsEnabled":ctx.config["app_shortcuts_enabled"],"appShortcutBindings":merged,
        "defaultAppShortcutBindings":defaults(),"unityToggle":ctx.desktop.shortcuts.status(&ctx.config)})
}

pub(super) fn update(ctx: &mut Context, b: &Value) -> Result<Value> {
    let mut cfg = ctx.config.clone();
    if !b["unityToggleHotkey"].is_null() {
        cfg["unity_toggle_hotkey"] = json!(parse(text(&b["unityToggleHotkey"]))?.label);
    }
    for (key, field) in [
        ("unityToggleEnabled", "unity_toggle_hotkey_enabled"),
        ("appShortcutsEnabled", "app_shortcuts_enabled"),
    ] {
        if b[key].is_boolean() {
            cfg[field] = b[key].clone();
        }
    }
    let overrides = &mut cfg["app_shortcut_bindings"];
    if b["resetAppShortcuts"] == true {
        *overrides = json!({});
    } else if let Some(bindings) = b["appShortcutBindings"].as_object() {
        let cleaned = config::shortcuts::clean(&b["appShortcutBindings"]);
        let actions = defaults();
        for (key, value) in bindings {
            if actions.get(key).is_none() {
                continue;
            }
            if value.is_null() {
                if let Some(map) = overrides.as_object_mut() {
                    map.remove(key);
                }
            } else {
                if cleaned[key].is_null() {
                    let raw = text(value).trim();
                    let reason = if raw.chars().count() > 32 || raw.chars().any(|c| c < ' ') {
                        "Invalid app shortcut key"
                    } else if raw.split('+').any(|s| {
                        !matches!(
                            s.trim().to_ascii_lowercase().as_str(),
                            "" | "ctrl"
                                | "control"
                                | "alt"
                                | "option"
                                | "shift"
                                | "meta"
                                | "cmd"
                                | "win"
                        )
                    }) {
                        "Multiple main keys in app shortcut"
                    } else {
                        "Missing main key in app shortcut"
                    };
                    bail!("{reason}: '{raw}'")
                }
                overrides[key] = cleaned[key].clone();
            }
        }
    }
    config::save(&ctx.path, &cfg)?;
    ctx.config = cfg;
    ctx.configure_desktop();
    let mut result = status(ctx);
    result["ok"] = json!(true);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn rebind_releases_previous_registration_without_focusing() {
        let first = Some(parse("Ctrl+Alt+Shift+F8").unwrap());
        let next = Some(parse("Ctrl+Alt+Shift+F7").unwrap());
        let mut manager = Switcher::default();
        let mut probe = Switcher::default();
        manager.rebind(first.clone());
        assert!(manager.worker.as_ref().unwrap().running());
        if let Some(error) = &manager.error {
            // 実行環境でキーを取得できなければ、無効化でエラーが解除されることを確認。
            assert!(error.contains("使用中") || error.contains("WinError"));
            manager.rebind(None);
            assert!(manager.error.is_none());
            return;
        }
        probe.rebind(first.clone());
        assert!(probe.error.as_ref().is_some_and(|e| e.contains("使用中")));
        manager.rebind(next.clone());
        probe.rebind(first);
        assert!(probe.error.is_none());
        if manager.error.is_none() {
            probe.rebind(next.clone());
            assert!(probe.error.is_some());
            drop(manager);
            probe.rebind(next);
            assert!(probe.error.is_none());
        }
    }
    #[test]
    fn keys() {
        assert_eq!(
            parse("shift + CTRL + alt + ctrl + ~").unwrap(),
            Hotkey {
                label: "Ctrl+Alt+Shift+Backquote".into(),
                modifiers: 7,
                vk: 0xc0
            }
        );
        assert_eq!(parse("scrlk").unwrap().label, "ScrollLock");
        for key in ["", "a", "Tab", "Ctrl", "F0", "F13", "F01", "Ctrl+A+B"] {
            assert!(parse(key).is_err());
        }
    }
    #[test]
    fn prefer_native_and_last_unity() {
        let mut state = Windows {
            unity: 4,
            ..Default::default()
        };
        let window = |handle, process: &str| Window {
            handle,
            title: "KonoAsset".into(),
            process: process.into(),
            minimized: handle == 4,
        };
        let (a, b) = state.classify(vec![
            window(1, "Chrome.exe"),
            window(2, "KonoAsset.exe"),
            window(3, "Unity.exe"),
            window(4, "Unity.exe"),
            window(5, "pwsh.exe"),
        ]);
        assert_eq!((a.len(), a[0].handle, b[0].handle), (2, 2, 4));
        assert_eq!(state.toggle(true)["reason"], "konoasset_not_running");
    }
}
