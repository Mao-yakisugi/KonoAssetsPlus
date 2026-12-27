use super::*;
use tempfile::tempdir;

#[test]
fn new_file_and_authentication_migration() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("設定").join("config.json");
    let mut cfg = load(&path)?;
    assert_eq!(
        cfg["watch_extensions"],
        json!([".zip", ".unitypackage", ".7z", ".rar", ".fbx", ".vrm"])
    );
    assert_eq!(cfg["ui_lang"], "ja");
    assert_eq!(cfg["ui_lang_auto"], true);
    assert_eq!(cfg["require_auth_token"], true);
    let first = cfg["api_token"].as_str().unwrap().to_owned();
    assert_eq!(URL_SAFE_NO_PAD.decode(&first)?.len(), 24);
    assert_eq!(load(&path)?, cfg);

    cfg["require_auth_token"] = json!(false);
    save(&path, &cfg)?;
    let kept_false = load(&path)?;
    assert_eq!(kept_false["require_auth_token"], false);
    assert_eq!(kept_false["api_token"], first);
    assert_eq!(load(&path)?, kept_false);

    cfg["require_auth_token"] = json!(true);
    save(&path, &cfg)?;
    let kept_true = load(&path)?;
    assert_eq!(kept_true["require_auth_token"], true);
    assert_eq!(kept_true["api_token"], first);
    assert_eq!(load(&path)?, kept_true);
    assert_eq!(fs::read_dir(parent(&path))?.count(), 1);
    Ok(())
}

#[test]
fn old_settings_are_completed_without_rewriting() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("config.json");
    let original = json!({
        "konoasset_data_dir": temp.path(),
        "plugin_data_dir": temp.path(),
        "api_token": "existing",
        "ui_lang": "unknown",
        "unrecognized": "ignored",
        "app_shortcut_bindings": {
            "openHelp": "cmd+CONTROL+shift+ctrl+alt+esc",
            "searchAlt": "cmd + CONTROL + shift + ctrl + option + esc",
            "openSettings": "A+B",
            "search": "ctrl",
            "openDashboard": "",
            "openPlugins": "f09",
            "unknown": "b"
        }
    })
    .to_string();
    fs::write(&path, &original)?;
    let cfg = load(&path)?;
    assert_eq!(cfg["api_token"], "existing");
    assert_eq!(cfg["ui_lang"], "ja");
    assert_eq!(cfg["max_backups"], 30);
    assert_eq!(
        cfg["app_shortcut_bindings"],
        json!({
            "openHelp": "Ctrl+Alt+Shift+Meta+Escape", "openDashboard": "", "openPlugins": "F9"
        })
    );
    assert!(cfg.get("unrecognized").is_none());
    assert_eq!(fs::read_to_string(&path)?, original);
    Ok(())
}

#[test]
fn broken_file_is_not_replaced() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("config.json");
    for contents in ["{", "null", "{}", r#"{"plugin_data_dir":123}"#] {
        fs::write(&path, contents)?;
        assert!(load(&path).is_err());
        assert_eq!(fs::read_to_string(&path)?, contents);
    }
    Ok(())
}

#[test]
fn locale_aliases_and_auto_detection() -> Result<()> {
    let cfg = defaults();
    for (input, expected) in [
        ("ja-JP", "ja"),
        (" EN_us ", "en"),
        ("ko_KR", "ko"),
        ("zh", "zh-CN"),
        ("zh_sg", "zh-CN"),
        ("zh-Hans", "zh-CN"),
        ("ZH_hk", "zh-TW"),
        ("zh-mo", "zh-TW"),
        ("zh-Hant", "zh-TW"),
    ] {
        let (updated, rebuild) = patch(&cfg, &json!({"ui_lang": input}))?;
        assert_eq!(updated["ui_lang"], expected);
        assert_eq!(updated["ui_lang_auto"], false);
        assert!(!rebuild);
    }
    let (updated, _) = patch(&cfg, &json!({"ui_lang": "en", "ui_lang_auto": true}))?;
    assert_eq!(updated["ui_lang_auto"], true);
    for (bad, expected) in [
        (json!(""), "Unsupported ui_lang: ''"),
        (json!(" \t"), "Unsupported ui_lang: ' \\t'"),
        (
            json!(" fr "),
            "Unsupported ui_lang: 'fr' (allowed: ja, en, ko, zh-CN, zh-TW)",
        ),
        (Value::Null, "Unsupported ui_lang: None"),
    ] {
        let error = patch(&cfg, &json!({"ui_lang": bad})).unwrap_err();
        assert_eq!(error.to_string(), expected);
    }
    Ok(())
}

#[test]
fn only_allowed_updates_and_no_tokens_in_response() -> Result<()> {
    let mut cfg = defaults();
    cfg["api_token"] = json!("secret");
    cfg["mcp_token"] = json!("secret-mcp");
    let (updated, rebuild) = patch(
        &cfg,
        &json!({
            "ui_theme": "discord", "api_token": "replace", "require_auth_token": false,
            "mcp_enabled": true, "mcp_token": "new", "mcp_local_full_token": "new",
            "host": "0.0.0.0", "port": 18322, "watch_interval_sec": 1, "unknown": true
        }),
    )?;
    assert!(!rebuild);
    cfg["ui_theme"] = json!("discord");
    assert_eq!(updated, cfg);
    let data = public(&updated);
    for key in ["api_token", "mcp_token", "mcp_local_full_token"] {
        assert!(data.get(key).is_none());
    }
    assert_eq!(data["mcp_token_configured"], true);
    assert_eq!(data["mcp_local_full_token_configured"], false);
    Ok(())
}

#[test]
fn changes_requiring_rebuild_and_invalid_patches() -> Result<()> {
    let mut cfg = defaults();
    cfg["konoasset_data_dir"] = json!(env::current_dir()?);
    assert_eq!(environment(&cfg), "PLUS");
    let (updated, rebuild) = patch(&cfg, &json!({"share_original": true}))?;
    assert!(rebuild);
    assert_eq!(environment(&updated), "SHARED");
    assert!(!patch(&updated, &json!({"share_original": true}))?.1);
    assert!(patch(&cfg, &json!({"max_backups": 4}))?.1);
    assert!(patch(&cfg, &json!({"max_backups": 1}))?.1);
    assert!(patch(&cfg, &json!({"max_backups": 200}))?.1);
    for invalid in [
        json!({"share_original": 1}),
        json!({"watch_dirs": [true]}),
        json!({"konoasset_data_dir": "relative"}),
        json!({"unity_projects": [{}]}),
        json!({"max_backups": "10"}),
        json!({"max_backups": 0}),
        json!({"max_backups": -1}),
        json!({"max_backups": 201}),
        json!({"max_backups": 10.5}),
        json!([]),
    ] {
        assert!(
            patch(&cfg, &invalid).is_err(),
            "patch should reject invalid payload: {invalid}"
        );
    }
    Ok(())
}

#[test]
fn test_environment_checks_directories_and_projects() -> Result<()> {
    let temp = tempdir()?;
    let base = temp.path();
    let data = base.join("test_konoasset_data");
    let plugin = base.join("plugin_data_test");
    let mut cfg = defaults();
    cfg["port"] = json!(18322);
    cfg["konoasset_data_dir"] = json!(data);
    cfg["plugin_data_dir"] = json!(plugin);
    cfg["watch_dirs"] = json!([data.join("downloads")]);
    cfg["unity_projects"] = json!([{"path":plugin.join("project")}]);
    assert_eq!(environment(&cfg), "TEST");
    verify_test(&cfg, &data, base)?;
    assert!(verify_test(&cfg, base, base).is_err());
    cfg["watch_dirs"] = json!([base.join("test_konoasset_data_other")]);
    assert!(verify_test(&cfg, &data, base).is_err());
    cfg["watch_dirs"] = json!([]);
    cfg["unity_projects"] = json!([{"path":base.join("other")}]);
    assert!(verify_test(&cfg, &data, base).is_err());
    Ok(())
}

#[test]
fn load_validates_allowed_origins_and_rejects_unsafe_entries() -> Result<()> {
    let temp = tempdir()?;
    let path = temp.path().join("config.json");
    let valid = json!({
        "konoasset_data_dir": temp.path(),
        "plugin_data_dir": temp.path(),
        "api_token": "existing",
        "allowed_origins": [
            concat!("http", "://localhost:3000"),
            concat!("http", "://127.0.0.1:8080"),
            concat!("https", "://[::1]:8443"),
            concat!("tauri", "://localhost"),
            concat!("chrome-extension", "://abcdefghijklmnop"),
            concat!("moz-extension", "://1234-abcd")
        ]
    });
    fs::write(&path, serde_json::to_vec_pretty(&valid)?)?;
    let loaded = load(&path)?;
    assert_eq!(loaded["allowed_origins"], valid["allowed_origins"]);

    let mut mixed = valid.clone();
    mixed["allowed_origins"] = json!([
        "HTTP://LOCALHOST:80",
        "https://[::1]:443",
        "http://LOCALHOST:03000",
        "https://127.0.0.1:80",
        "tauri://LOCALHOST"
    ]);
    fs::write(&path, serde_json::to_vec(&mixed)?)?;
    let normalized = load(&path)?;
    assert_eq!(
        normalized["allowed_origins"],
        json!([
            concat!("http", "://localhost"),
            "https://[::1]",
            concat!("http", "://localhost:3000"),
            "https://127.0.0.1:80",
            "tauri://localhost"
        ])
    );
    save(&path, &normalized)?;
    assert_eq!(
        load(&path)?["allowed_origins"],
        normalized["allowed_origins"]
    );

    for bad_origin in [
        concat!("https", "://evil.test"),
        concat!("http", "://192.168.1.10:3000"),
        "*",
        concat!("https", "://*.localhost"),
        concat!("http", "://localhost:"),
        concat!("http", "://localhost:65536"),
        concat!("http", "://localhost:bad"),
        "tauri://localhost:bad",
        concat!("http", "://user@localhost:3000"),
        concat!("http", "://localhost:3000/path"),
        concat!("http", "://localhost:3000/"),
        concat!("https", "://localhost:8443?a=1"),
        concat!("https", "://localhost:8443#frag"),
        "javascript:alert(1)",
        concat!("tauri", "://evil.test"),
        concat!("chrome-extension", "://abc:1234"),
        concat!("chrome-extension", "://.."),
    ] {
        let bad = json!({
            "konoasset_data_dir": temp.path(),
            "plugin_data_dir": temp.path(),
            "api_token": "existing",
            "allowed_origins": [bad_origin]
        });
        fs::write(&path, serde_json::to_vec_pretty(&bad)?)?;
        assert!(
            load(&path).is_err(),
            "config::load() must reject unsafe allowed_origins entry: {bad_origin}"
        );
    }
    Ok(())
}

#[test]
fn public_config_recursively_removes_approval_and_session_credentials() {
    let config = json!({
        "api_token": "secret",
        "approvalToken": "secret",
        "PARENT_APPROVAL_SECRET": "secret",
        "dashboard_session": "secret",
        "extra": [{"sessionToken": "secret", "authorization": "secret", "X-KonoAsset-Token": "secret"}],
        "session": "kap_dash_secret",
        "mcp_local_full_token_enabled": true,
        "mcp_local_full_token": "secret",
    });
    let data = public(&config);
    assert!(!data.to_string().contains("secret"));
    assert_eq!(data["extra"], json!([{}]));
    assert_eq!(data["mcp_local_full_token_enabled"], true);
    assert_eq!(data["mcp_local_full_token_configured"], true);
}
