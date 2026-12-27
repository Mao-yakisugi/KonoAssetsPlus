mod updater_config;
use std::env;
use std::fs;
use std::path::Path;
use tauri_build::WindowsAttributes;

fn main() {
    verify_release_updater_config();

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .windows_attributes(WindowsAttributes::new_without_app_manifest()),
    )
    .expect("failed to run tauri-build");

    // workaround needed to prevent `STATUS_ENTRYPOINT_NOT_FOUND` error in tests
    // see https://github.com/tauri-apps/tauri/pull/4383#issuecomment-1212221864
    let target_os = std::env::var("CARGO_CFG_TARGET_OS")
        .expect("CARGO_CFG_TARGET_OS must be set by Cargo during build script execution");
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV");
    let is_tauri_workspace = std::env::var("__TAURI_WORKSPACE__").is_ok_and(|v| v == "true");
    if is_tauri_workspace && target_os == "windows" && Ok("msvc") == target_env.as_deref() {
        embed_manifest_for_tests();
    }
}

/// M-04 / REL-02: リリースビルド時に Updater の未設定（空文字・空配列）・プレースホルダ・
/// 非 HTTPS・本家ドメイン誤設定による誤出荷を防止し、矛盾する設定は開発ビルドでも拒否する。
fn verify_release_updater_config() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-env-changed=KAP_ENFORCE_UPDATER_CONFIG");

    let enforced = matches!(
        env::var("KAP_ENFORCE_UPDATER_CONFIG")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );

    let raw = fs::read_to_string(Path::new("tauri.conf.json"))
        .unwrap_or_else(|e| panic!("failed to read tauri.conf.json: {e}"));
    let root: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("failed to parse tauri.conf.json: {e}"));
    updater_config::validate(&root, enforced).unwrap_or_else(|reason| {
        panic!("Release updater build blocked: invalid updater configuration ({reason}). Follow RELEASE_UPDATER_SETUP.md before shipping.")
    });
}

fn embed_manifest_for_tests() {
    static WINDOWS_MANIFEST_FILE: &str = "windows-app-manifest.xml";

    let manifest = std::env::current_dir()
        .expect("failed to resolve current working directory for Windows manifest")
        .join(WINDOWS_MANIFEST_FILE);

    println!("cargo:rerun-if-changed={}", manifest.display());
    // Embed the Windows application manifest file.
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
        manifest
            .to_str()
            .expect("Windows manifest path must be valid UTF-8")
    );
    // Turn linker warnings into errors.
    println!("cargo:rustc-link-arg=/WX");
}
