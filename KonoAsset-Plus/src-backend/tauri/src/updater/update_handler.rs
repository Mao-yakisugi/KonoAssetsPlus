use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use changelog::ChangelogVersion;
use minisign_verify::PublicKey;
use model::preference::{PreferenceStore, UpdateChannel};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Config, Update, UpdaterExt};
use tauri_specta::Event;

const STARTUP_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const MANUAL_CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_SANITIZED_ERROR_CHARS: usize = 160;

const PLACEHOLDER_TOKENS: &[&str] = &[
    "your_owner",
    "your_repo",
    "your_pubkey",
    "replace_with_owner",
    "replace_with_repo",
    "replace_with_konoasset_plus",
];

fn is_disallowed_endpoint(url: &Url) -> bool {
    if url.scheme() != "https" {
        return true;
    }

    let Some(raw_host) = url.host_str() else {
        return true;
    };
    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host == "konoasset.dev" || host.ends_with(".konoasset.dev") {
        return true;
    }

    // 生の URL と各デコード段階を確認し、入力に比例しない反復を避ける。
    // LOW-03: verify-updater-config.mjs / updater_config.rs と一貫して本家オーナー配下の
    // `siloneco/konoasset*` 参照をすべて拒否する。
    let mut current = url.as_str().to_ascii_lowercase();
    for depth in 0..=3 {
        if current.contains("konoasset.dev")
            || current.contains("siloneco/konoasset")
            || PLACEHOLDER_TOKENS.iter().any(|token| current.contains(token))
            || current
                .split(['/', '\\', '?', '#', '&', '='])
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .windows(2)
                .any(|pair| pair[0] == "siloneco" && pair[1].starts_with("konoasset"))
        {
            return true;
        }
        if depth == 3 {
            break;
        }
        let decoded = percent_decode_str(&current).decode_utf8_lossy();
        if decoded == current {
            break;
        }
        current = decoded.to_ascii_lowercase();
    }
    false
}

// プラグイン登録前に、Updater と同じ設定型と公開鍵形式で検査する。
pub fn configured_endpoints(value: Option<&Value>) -> Option<Vec<Url>> {
    let config: Config = serde_json::from_value(value?.clone()).ok()?;
    if config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
        || config.endpoints.is_empty()
        || config.endpoints.iter().any(is_disallowed_endpoint)
    {
        return None;
    }

    let pubkey_lower = config.pubkey.to_ascii_lowercase();
    if PLACEHOLDER_TOKENS
        .iter()
        .any(|token| pubkey_lower.contains(token))
    {
        return None;
    }

    let key = STANDARD.decode(config.pubkey).ok()?;
    PublicKey::decode(std::str::from_utf8(&key).ok()?).ok()?;
    Some(config.endpoints)
}

pub fn enabled_channel(preference: &PreferenceStore) -> Option<UpdateChannel> {
    (preference.auto_update && !cfg!(feature = "e2e")).then_some(preference.update_channel)
}

pub fn ensure_download_allowed(preference: &PreferenceStore) -> Result<(), String> {
    if enabled_channel(preference).is_none() {
        return Err("Auto-update is disabled.".to_string());
    }
    Ok(())
}

pub fn sanitize_error_message(raw: &str) -> String {
    let normalized: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = normalized.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut truncated: String = collapsed.chars().take(MAX_SANITIZED_ERROR_CHARS).collect();
    if collapsed.chars().count() > MAX_SANITIZED_ERROR_CHARS {
        truncated.push_str("...");
    }
    if truncated.is_empty() {
        "Unknown updater error".to_string()
    } else {
        truncated
    }
}

fn resolve_endpoints(endpoints: Option<Vec<Url>>, channel: UpdateChannel) -> Option<Vec<Url>> {
    let resolved: Vec<Url> = endpoints?
        .into_iter()
        .map(|url| {
            // Url はパス中の波括弧をパーセントエンコードする。
            let resolved = url
                .as_str()
                .replace("%7Bchannel%7D", channel.as_str())
                .replace("{channel}", channel.as_str());
            Url::parse(&resolved).ok()
        })
        .collect::<Option<Vec<_>>>()?;

    if resolved.is_empty() || resolved.iter().any(is_disallowed_endpoint) {
        return None;
    }

    Some(resolved)
}

pub struct InFlightGuard {
    flag: Arc<AtomicBool>,
}

impl InFlightGuard {
    pub fn try_acquire(flag: &Arc<AtomicBool>) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self {
                flag: Arc::clone(flag),
            })
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

pub struct PreparedUpdateCheck {
    pub app_handle: AppHandle,
    pub endpoints: Vec<Url>,
    pub _guard: InFlightGuard,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PlusUpdaterStatus {
    pub current_version: String,
    pub configured: bool,
    pub auto_update: bool,
    pub update_channel: UpdateChannel,
    pub update_available: bool,
    pub available_version: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ManualUpdateCheckResult {
    UpToDate {
        #[serde(rename = "currentVersion")]
        current_version: String,
    },
    UpdateAvailable {
        #[serde(rename = "currentVersion")]
        current_version: String,
        #[serde(rename = "latestVersion")]
        latest_version: String,
    },
    NotConfigured {
        #[serde(rename = "currentVersion")]
        current_version: String,
        reason: String,
    },
    Disabled {
        #[serde(rename = "currentVersion")]
        current_version: String,
    },
    AlreadyChecking {
        #[serde(rename = "currentVersion")]
        current_version: String,
    },
    Error {
        #[serde(rename = "currentVersion")]
        current_version: String,
        message: String,
    },
}

pub struct UpdateHandler {
    app_handle: AppHandle,
    configured_endpoints: Option<Vec<Url>>,
    startup_check_pending: bool,
    check_in_flight: Arc<AtomicBool>,
    update_handler: Option<Update>,

    downloaded_update_data: Option<Vec<u8>>,
    changelog: Option<Vec<ChangelogVersion>>,

    show_notification: bool,
}

#[derive(Serialize, Debug, Clone, Copy, specta::Type, tauri_specta::Event)]
pub struct UpdateProgress {
    pub progress: f32,
}

impl UpdateProgress {
    pub fn new(progress: f32) -> Self {
        Self { progress }
    }
}

impl UpdateHandler {
    pub fn new(app_handle: AppHandle, endpoints: Option<Vec<Url>>) -> Self {
        let has_endpoints = endpoints.is_some();
        Self {
            app_handle,
            configured_endpoints: endpoints,
            startup_check_pending: has_endpoints,
            check_in_flight: Arc::new(AtomicBool::new(false)),
            update_handler: None,

            downloaded_update_data: None,
            changelog: None,

            show_notification: true,
        }
    }

    pub fn is_configured(&self) -> bool {
        !cfg!(feature = "e2e") && self.configured_endpoints.is_some()
    }

    pub fn prepare_startup_check(&mut self, channel: UpdateChannel) -> Option<PreparedUpdateCheck> {
        if !self.startup_check_pending || !self.is_configured() {
            return None;
        }
        let endpoints = resolve_endpoints(self.configured_endpoints.clone(), channel)?;
        let guard = InFlightGuard::try_acquire(&self.check_in_flight)?;
        // 有効な状態で最初に呼ばれた時だけ通信し、失敗時も次回起動まで再試行しない。
        self.startup_check_pending = false;
        Some(PreparedUpdateCheck {
            app_handle: self.app_handle.clone(),
            endpoints,
            _guard: guard,
        })
    }

    pub fn prepare_manual_check(
        &self,
        channel: UpdateChannel,
    ) -> Result<PreparedUpdateCheck, ManualUpdateCheckResult> {
        let current_version = env!("CARGO_PKG_VERSION").to_string();
        if !self.is_configured() {
            return Err(ManualUpdateCheckResult::NotConfigured {
                current_version,
                reason: "Updater endpoint or public key is not configured yet.".to_string(),
            });
        }
        let Some(endpoints) = resolve_endpoints(self.configured_endpoints.clone(), channel) else {
            return Err(ManualUpdateCheckResult::NotConfigured {
                current_version,
                reason: "Updater endpoint is invalid or points to a disallowed host.".to_string(),
            });
        };
        let Some(guard) = InFlightGuard::try_acquire(&self.check_in_flight) else {
            return Err(ManualUpdateCheckResult::AlreadyChecking { current_version });
        };
        Ok(PreparedUpdateCheck {
            app_handle: self.app_handle.clone(),
            endpoints,
            _guard: guard,
        })
    }

    pub fn apply_checked_update(&mut self, update: Option<Update>, reset_notification: bool) {
        match update {
            Some(new_update) => {
                let same_downloaded_version = self
                    .update_handler
                    .as_ref()
                    .is_some_and(|existing| existing.version == new_update.version)
                    && self.downloaded_update_data.is_some();

                if !same_downloaded_version {
                    self.downloaded_update_data = None;
                    self.changelog = None;
                }
                self.update_handler = Some(new_update);
                if reset_notification {
                    self.show_notification = true;
                }
            }
            None => {
                self.update_handler = None;
                self.downloaded_update_data = None;
                self.changelog = None;
            }
        }
    }

    pub async fn fetch_update_with_timeout(
        app_handle: &AppHandle,
        endpoints: Vec<Url>,
        manual: bool,
    ) -> tauri_plugin_updater::Result<Option<Update>> {
        let timeout = if manual {
            MANUAL_CHECK_TIMEOUT
        } else {
            STARTUP_CHECK_TIMEOUT
        };
        app_handle
            .updater_builder()
            .endpoints(endpoints)?
            .timeout(timeout)
            .build()?
            .check()
            .await
    }

    pub fn take_for_download(&mut self) -> Option<(Update, AppHandle)> {
        if self.downloaded_update_data.is_some() {
            log::info!("Update already downloaded, skipping download.");
            return None;
        }
        let update = self.update_handler.take()?;
        Some((update, self.app_handle.clone()))
    }

    pub fn restore_after_download(
        &mut self,
        update: Update,
        downloaded_data: Option<Vec<u8>>,
    ) {
        self.update_handler = Some(update);
        if let Some(data) = downloaded_data {
            self.downloaded_update_data = Some(data);
        }
    }

    pub async fn run_download(
        update: &Update,
        app_handle: &AppHandle,
    ) -> tauri_plugin_updater::Result<Vec<u8>> {
        let mut downloaded = 0;

        log::info!("Downloading update...");

        update
            .download(
                |chunk_length, content_length| {
                    downloaded += chunk_length;

                    let progress = if let Some(len) = content_length {
                        downloaded as f32 / len as f32
                    } else {
                        0f32
                    };

                    log::debug!("Downloaded {downloaded} bytes ({:.1}%)", progress * 100.0);

                    if let Err(e) = UpdateProgress::new(progress).emit(app_handle) {
                        log::error!("failed to emit update progress: {:?}", e);
                    }
                },
                || {
                    log::info!("Update download completed");
                    if let Err(e) = UpdateProgress::new(100f32).emit(app_handle) {
                        log::error!("Failed to emit update progress: {:?}", e);
                    }
                },
            )
            .await
    }

    #[allow(dead_code)]
    pub async fn download_update(&mut self) -> tauri_plugin_updater::Result<()> {
        let Some((update, app_handle)) = self.take_for_download() else {
            return Ok(());
        };
        let result = Self::run_download(&update, &app_handle).await;
        match result {
            Ok(data) => {
                self.restore_after_download(update, Some(data));
                Ok(())
            }
            Err(err) => {
                self.restore_after_download(update, None);
                Err(err)
            }
        }
    }

    pub fn take_for_install(&mut self) -> Result<(Update, Vec<u8>, InFlightGuard), String> {
        // 確認中の更新との入れ替わりを防ぎ、復旧が終わるまで次の確認を開始させない。
        let guard = InFlightGuard::try_acquire(&self.check_in_flight)
            .ok_or("Update operation already in progress")?;
        let update = self.update_handler.take().ok_or("No update available")?;
        let Some(data) = self.downloaded_update_data.take() else {
            self.update_handler = Some(update);
            return Err("No update downloaded".to_string());
        };
        Ok((update, data, guard))
    }

    pub fn update_available(&self) -> bool {
        self.update_handler.is_some()
    }

    pub fn update_version(&self) -> Option<&str> {
        self.update_handler
            .as_ref()
            .map(|update| update.version.as_str())
    }

    #[allow(dead_code)]
    pub fn get_changelog(&self) -> Option<&Vec<ChangelogVersion>> {
        self.changelog.as_ref()
    }

    #[allow(dead_code)]
    pub fn set_changelog(&mut self, changelog: Vec<ChangelogVersion>) {
        self.changelog = Some(changelog);
    }

    pub async fn show_notification(&self) -> bool {
        self.show_notification
    }

    pub async fn set_show_notification(&mut self, show_notification: bool) {
        self.show_notification = show_notification;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn test_pubkey() -> String {
        // パーサーのテスト専用。署名や通信は行わない。
        let mut key = [1_u8; 42];
        key[..2].copy_from_slice(b"Ed");
        STANDARD.encode(format!("untrusted comment: test\n{}", STANDARD.encode(key)))
    }

    fn test_config() -> Value {
        json!({
            "pubkey": test_pubkey(),
            "endpoints": ["https://updates.example.org/{channel}.json"]
        })
    }

    fn make_https(host: &str, path: &str) -> String {
        format!("https://{host}/{path}")
    }

    #[test]
    fn skips_missing_or_malformed_keys() {
        assert!(configured_endpoints(None).is_none());
        let mut config = test_config();
        for key in [
            json!(null),
            json!(""),
            json!("YOUR_PUBKEY"),
            json!("REPLACE_WITH_KONOASSET_PLUS_TAURI_UPDATER_PUBKEY"),
            json!(STANDARD.encode("dummy")),
        ] {
            config["pubkey"] = key;
            assert!(configured_endpoints(Some(&config)).is_none());
        }
    }

    #[test]
    fn rejects_incomplete_or_insecure_endpoints() {
        let mut config = test_config();
        for endpoints in [
            json!([]),
            json!(["https://github.com/YOUR_OWNER/YOUR_REPO/releases/latest/download/latest.json"]),
            json!([make_https("github.com", "REPLACE_WITH_OWNER/REPLACE_WITH_REPO/releases/latest/download/latest.json")]),
            json!([make_https("github.com", "my-org/REPLACE_WITH_REPO/releases/latest/download/latest.json")]),
            json!(["https://updates.example.org/latest.json", "malformed"]),
            json!(["http://updates.example.org/latest.json"]),
        ] {
            config["endpoints"] = endpoints;
            assert!(configured_endpoints(Some(&config)).is_none());
        }
        let mut config = test_config();
        config["dangerousAcceptInvalidCerts"] = json!(true);
        assert!(configured_endpoints(Some(&config)).is_none());
    }

    #[test]
    fn rejects_upstream_konoasset_endpoints_even_with_obfuscation() {
        let mut config = test_config();
        let disallowed = [
            make_https("github.com", "siloneco/KonoAsset/releases/latest/download/latest.json"),
            make_https("github.com", "SILONECO/konoasset/releases/latest/download/latest.json"),
            make_https("github.com", "siloneco/konoasset-plus/releases/latest/download/latest.json"),
            make_https("api.github.com", "repos/siloneco/KonoAsset/releases/latest"),
            make_https("github.com", "siloneco%2fKonoAsset/releases/latest/download/latest.json"),
            make_https("github.com", "/siloneco//KonoAsset/releases/latest/download/latest.json"),
            make_https("releases.konoasset.dev", "manifests/stable.json"),
            make_https("releases.konoasset.dev.", "manifests/stable.json"),
            make_https("konoasset.dev", "latest.json"),
        ];
        for endpoint in disallowed {
            config["endpoints"] = json!([endpoint]);
            assert!(
                configured_endpoints(Some(&config)).is_none(),
                "must reject upstream endpoint: {}",
                endpoint
            );
        }
    }

    #[test]
    fn rejects_repeatedly_encoded_endpoints() {
        for path in [
            "siloneco%252fKonoAsset/latest.json",
            "SILONECO%25252fKono%2541sset/latest.json",
            "latest.json?next=konoasset%252edev",
            "your%255Frepo/latest.json",
            "%252572eplace_with_owner/latest.json",
        ] {
            let url = Url::parse(&make_https("updates.example.org", path)).unwrap();
            assert!(is_disallowed_endpoint(&url), "{path}");
        }
    }

    #[test]
    fn accepts_valid_konoasset_plus_endpoints() {
        let allowed = [
            make_https("updates.example.org", "releases/latest/download/latest.json"),
            make_https("updates.example.org", "releases/latest/download/{channel}.json"),
            make_https(
                "github.com",
                "Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/{channel}.json",
            ),
        ];
        for url in allowed {
            let config = json!({
                "pubkey": test_pubkey(),
                "endpoints": [url]
            });
            let endpoints = configured_endpoints(Some(&config));
            assert!(endpoints.is_some(), "should accept valid endpoint: {url}");
            assert!(resolve_endpoints(endpoints.clone(), UpdateChannel::Stable).is_some());
            assert!(resolve_endpoints(endpoints, UpdateChannel::PreRelease).is_some());
        }
    }

    #[test]
    fn release_config_uses_the_plus_signing_key_and_manifest() {
        let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json"))
            .expect("tauri.conf.json must be valid JSON");
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], true);
        let endpoints = configured_endpoints(conf.pointer("/plugins/updater"))
            .expect("署名公開鍵と更新先を読み込めること");
        assert_eq!(endpoints.len(), 1);
        assert_eq!(
            endpoints[0].as_str(),
            "https://github.com/Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/%7Bchannel%7D.json"
        );
        let stable = resolve_endpoints(Some(endpoints.clone()), UpdateChannel::Stable)
            .expect("Stable チャンネル URL を解決できること");
        assert_eq!(
            stable[0].as_str(),
            "https://github.com/Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/stable.json"
        );
        let prerelease = resolve_endpoints(Some(endpoints), UpdateChannel::PreRelease)
            .expect("PreRelease チャンネル URL を解決できること");
        assert_eq!(
            prerelease[0].as_str(),
            "https://github.com/Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/pre-release.json"
        );
    }

    #[test]
    fn manual_config_disables_update_checks() {
        let manual = json!({"pubkey": "", "endpoints": []});
        assert!(configured_endpoints(Some(&manual)).is_none());
    }

    #[test]
    fn respects_setup_changes_before_the_first_check() {
        let mut preference = PreferenceStore::default("preferences.json", ".");
        preference.auto_update = false;
        assert_eq!(enabled_channel(&preference), None);
        preference.auto_update = true;
        preference.update_channel = UpdateChannel::PreRelease;
        assert_eq!(
            enabled_channel(&preference),
            (!cfg!(feature = "e2e")).then_some(UpdateChannel::PreRelease)
        );
        preference.auto_update = false;
        assert_eq!(enabled_channel(&preference), None);
        assert!(ensure_download_allowed(&preference).is_err());
    }

    #[test]
    fn rechecks_auto_update_before_downloading() {
        let mut preference = PreferenceStore::default("preferences.json", ".");
        preference.auto_update = true;
        if cfg!(feature = "e2e") {
            assert!(ensure_download_allowed(&preference).is_err());
        } else {
            assert!(ensure_download_allowed(&preference).is_ok());
        }
        preference.auto_update = false;
        assert!(ensure_download_allowed(&preference).is_err());
    }

    #[test]
    fn resolves_channels_only_when_configured() {
        let endpoints = configured_endpoints(Some(&test_config()));
        assert!(resolve_endpoints(None, UpdateChannel::Stable).is_none());
        for (channel, path) in [
            (UpdateChannel::Stable, "/stable.json"),
            (UpdateChannel::PreRelease, "/pre-release.json"),
        ] {
            let resolved = resolve_endpoints(endpoints.clone(), channel).unwrap();
            assert_eq!(resolved[0].path(), path);
        }
    }

    #[test]
    fn in_flight_guard_prevents_concurrent_checks_and_releases_on_drop() {
        let flag = Arc::new(AtomicBool::new(false));
        {
            let guard = InFlightGuard::try_acquire(&flag);
            assert!(guard.is_some());
            assert!(InFlightGuard::try_acquire(&flag).is_none());
        }
        assert!(InFlightGuard::try_acquire(&flag).is_some());
    }

    #[test]
    fn sanitizes_error_messages_safely_with_multibyte_chars() {
        let long_ja = "エラー\n詳細\t".repeat(40);
        let sanitized = sanitize_error_message(&long_ja);
        assert!(!sanitized.contains('\n'));
        assert!(!sanitized.contains('\t'));
        assert!(sanitized.ends_with("..."));
        assert!(sanitized.chars().count() <= MAX_SANITIZED_ERROR_CHARS + 3);
        assert_eq!(sanitize_error_message("   \n\t "), "Unknown updater error");
    }
}
