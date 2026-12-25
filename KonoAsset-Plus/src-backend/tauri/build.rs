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

/// M-04: リリースビルド時に Updater の仮プレースホルダー誤出荷を防止し、未設定ビルドでも警告を明示する。
fn verify_release_updater_config() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-env-changed=KAP_ENFORCE_UPDATER_CONFIG");
    let Ok(raw) = std::fs::read_to_string("tauri.conf.json") else {
        return;
    };
    let is_release = std::env::var("PROFILE").as_deref() == Ok("release");
    let enforced = std::env::var("KAP_ENFORCE_UPDATER_CONFIG").as_deref() == Ok("1");
    let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    let updater_artifacts_enabled = compact.contains("\"createUpdaterArtifacts\":true");
    let raw_lower = raw.to_ascii_lowercase();
    let remaining: Vec<&str> = [
        "your_pubkey",
        "your_owner",
        "your_repo",
        "replace_with_owner",
        "replace_with_repo",
        "replace_with_konoasset_plus",
    ]
    .into_iter()
    .filter(|placeholder| raw_lower.contains(placeholder))
    .collect();
    if !remaining.is_empty() {
        let joined = remaining.join(", ");
        if (is_release && updater_artifacts_enabled) || enforced {
            panic!(
                "Release updater build blocked: tauri.conf.json still contains placeholder(s) [{joined}]. Follow RELEASE_UPDATER_SETUP.md before shipping."
            );
        }
        println!(
            "cargo:warning=KonoAsset+Plus auto-updater is DISABLED (manual updates only): tauri.conf.json still contains placeholder(s) [{joined}]. See RELEASE_UPDATER_SETUP.md to enable signed updates."
        );
    }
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
