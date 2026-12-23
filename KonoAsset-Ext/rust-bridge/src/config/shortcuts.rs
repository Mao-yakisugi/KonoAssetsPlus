use serde_json::{Value, json};

const ACTIONS: &[&str] = &[
    "search",
    "searchAlt",
    "openSettings",
    "openDashboard",
    "openPlugins",
    "openHelp",
];

// 設定には上書き分だけを保存する。空文字は個別の無効化として有効。
pub(crate) fn clean(raw: &Value) -> Value {
    let mut result = json!({});
    for &action in ACTIONS {
        let key = match &raw[action] {
            Value::Null => continue,
            Value::String(s) => s.clone(),
            Value::Bool(true) => "True".into(),
            Value::Bool(false) => String::new(),
            Value::Number(n) if n.as_f64() == Some(0.0) => String::new(),
            other => other.to_string(),
        };
        if let Some(normalized) = normalize(key.trim()) {
            result[action] = json!(normalized);
        }
    }
    result
}

fn normalize(raw: &str) -> Option<String> {
    if raw.chars().count() > 32 || raw.chars().any(|c| c < ' ') {
        return None;
    }
    if raw == "+" {
        return Some(raw.into());
    }
    let mut modifiers = [false; 4];
    let mut key = None;
    for part in raw.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        let lower = part.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => modifiers[0] = true,
            "alt" | "option" => modifiers[1] = true,
            "shift" => modifiers[2] = true,
            "meta" | "cmd" | "win" => modifiers[3] = true,
            _ if key.is_some() => return None,
            _ => key = Some(main_key(part, &lower)),
        }
    }
    let mut result = String::new();
    for (enabled, name) in modifiers
        .into_iter()
        .zip(["Ctrl+", "Alt+", "Shift+", "Meta+"])
    {
        if enabled {
            result.push_str(name);
        }
    }
    if let Some(key) = key {
        result.push_str(&key);
    } else if !result.is_empty() {
        return None;
    }
    Some(result)
}

fn main_key(part: &str, lower: &str) -> String {
    if part.chars().count() == 1 {
        return part.to_uppercase();
    }
    if let Some(n @ 1..=24) = lower.strip_prefix('f').and_then(|s| s.parse::<u8>().ok()) {
        return format!("F{n}");
    }
    match lower {
        "esc" | "escape" => "Escape",
        "space" => "Space",
        "tab" => "Tab",
        "enter" => "Enter",
        "backspace" => "Backspace",
        "delete" | "del" => "Delete",
        "insert" | "ins" => "Insert",
        "home" => "Home",
        "end" => "End",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        "arrowup" => "ArrowUp",
        "arrowdown" => "ArrowDown",
        "arrowleft" => "ArrowLeft",
        "arrowright" => "ArrowRight",
        _ => part,
    }
    .to_owned()
}
