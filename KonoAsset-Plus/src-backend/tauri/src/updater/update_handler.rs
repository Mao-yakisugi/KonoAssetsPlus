use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use changelog::ChangelogVersion;
use minisign_verify::PublicKey;
use model::preference::{PreferenceStore, UpdateChannel};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Config, Update, UpdaterExt};
use tauri_specta::Event;

// プラグイン登録前に、Updater と同じ設定型と公開鍵形式で検査する。
pub fn configured_endpoints(value: Option<&Value>) -> Option<Vec<Url>> {
    let config: Config = serde_json::from_value(value?.clone()).ok()?;
    if config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
        || config.endpoints.is_empty()
        || config.endpoints.iter().any(|url| {
            let address = url.as_str().to_ascii_lowercase();
            url.scheme() != "https"
                || address.contains("your_owner")
                || address.contains("your_repo")
        })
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

fn resolve_endpoints(endpoints: Option<Vec<Url>>, channel: UpdateChannel) -> Option<Vec<Url>> {
    endpoints?
        .into_iter()
        .map(|url| {
            // Url はパス中の波括弧をパーセントエンコードする。
            let resolved = url
                .as_str()
                .replace("%7Bchannel%7D", channel.as_str())
                .replace("{channel}", channel.as_str());
            Url::parse(&resolved).ok()
        })
        .collect()
}

pub struct UpdateHandler {
    app_handle: AppHandle,
    pending_endpoints: Option<Vec<Url>>,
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
        Self {
            app_handle,
            pending_endpoints: endpoints,
            update_handler: None,

            downloaded_update_data: None,
            changelog: None,

            show_notification: true,
        }
    }

    pub async fn check_for_update(&mut self, channel: UpdateChannel) -> bool {
        // 有効な状態で最初に呼ばれた時だけ通信し、失敗時も次回起動まで再試行しない。
        if let Some(endpoints) = resolve_endpoints(self.pending_endpoints.take(), channel) {
            match self.fetch_update(endpoints).await {
                Ok(update) => self.update_handler = update,
                Err(err) => log::warn!("Update check skipped: {err}"),
            }
        }
        self.update_available()
    }

    async fn fetch_update(
        &self,
        endpoints: Vec<Url>,
    ) -> tauri_plugin_updater::Result<Option<Update>> {
        self.app_handle
            .updater_builder()
            .endpoints(endpoints)?
            .timeout(Duration::from_secs(5))
            .build()?
            .check()
            .await
    }

    pub async fn download_update(&mut self) -> tauri_plugin_updater::Result<()> {
        if self.downloaded_update_data.is_some() {
            log::info!("Update already downloaded, skipping download.");
            return Ok(());
        }

        if let Some(update) = &self.update_handler {
            let mut downloaded = 0;

            log::info!("Downloading update...");

            let downloaded_data = update
                .download(
                    |chunk_length, content_length| {
                        downloaded += chunk_length;

                        let progress = if let Some(len) = content_length {
                            downloaded as f32 / len as f32
                        } else {
                            0f32
                        };

                        log::debug!("Downloaded {downloaded} bytes ({:.1}%)", progress * 100.0);

                        if let Err(e) = UpdateProgress::new(progress).emit(&self.app_handle) {
                            log::error!("failed to emit update progress: {:?}", e);
                        }
                    },
                    || {
                        log::info!("Update download completed");
                        if let Err(e) = UpdateProgress::new(100f32).emit(&self.app_handle) {
                            log::error!("Failed to emit update progress: {:?}", e);
                        }
                    },
                )
                .await?;

            self.downloaded_update_data = Some(downloaded_data);
        }

        Ok(())
    }

    pub fn install_update(&self) -> Result<(), String> {
        if self.update_handler.is_none() {
            return Err("No update available".to_string());
        }
        if self.downloaded_update_data.is_none() {
            return Err("No update downloaded".to_string());
        }

        let update = self.update_handler.as_ref().unwrap();
        let data = self.downloaded_update_data.as_ref().unwrap();

        update
            .install(data)
            .map_err(|e| format!("Failed to install update: {:?}", e))?;

        Ok(())
    }

    pub fn update_available(&self) -> bool {
        self.update_handler.is_some()
    }

    pub fn update_version(&self) -> Option<&str> {
        self.update_handler
            .as_ref()
            .map(|update| update.version.as_str())
    }

    pub fn get_changelog(&self) -> Option<&Vec<ChangelogVersion>> {
        self.changelog.as_ref()
    }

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

    fn test_config() -> Value {
        // パーサーのテスト専用。署名や通信は行わない。
        let mut key = [1_u8; 42];
        key[..2].copy_from_slice(b"Ed");
        let pubkey = STANDARD.encode(format!("untrusted comment: test\n{}", STANDARD.encode(key)));
        json!({
            "pubkey": pubkey,
            "endpoints": ["https://updates.example.org/{channel}.json"]
        })
    }

    #[test]
    fn skips_missing_or_malformed_keys() {
        assert!(configured_endpoints(None).is_none());
        let mut config = test_config();
        for key in [
            json!(null),
            json!(""),
            json!("YOUR_PUBKEY"),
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
}
