use std::process::Command;

// Python は既存実装を正解として照合するテストでのみ使用する。
fn compare(scenario: &str) {
    let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args([
            "-X",
            "utf8",
            "-B",
            "tests/compare.py",
            env!("CARGO_BIN_EXE_KonoAsset-Bridge"),
            scenario,
        ])
        .status()
        .expect("互換性テストには Python 3 が必要です");
    assert!(status.success(), "互換テスト失敗 {scenario}");
}

#[test]
fn http_and_python_sidecar() {
    compare("http");
}

#[test]
fn managed_offline_and_reconnect() {
    compare("managed");
}

#[test]
fn parent_eof_and_duplicate_start() {
    compare("lifecycle");
}

#[test]
fn test_environment_isolation() {
    compare("isolation");
}

#[test]
fn concurrent_updates_and_failed_save() {
    compare("settings");
}

#[test]
fn boxes() {
    compare("boxes");
}
#[test]
fn assets() {
    compare("assets");
}
#[test]
fn storage() {
    compare("storage");
}
#[test]
fn migration() {
    compare("migration");
}
#[test]
fn guards() {
    compare("guards");
}

#[test]
fn booth_vtyle_updates() {
    compare("booth");
}

#[test]
fn downloads_watcher() {
    compare("downloads");
}

#[test]
fn unity_shortcuts_extension() {
    compare("desktop");
}

#[test]
fn plugins() {
    compare("plugins");
}

#[test]
fn native() {
    compare("native");
}

#[test]
fn mcp() {
    compare("mcp");
}

#[test]
fn hub() {
    compare("hub");
}
