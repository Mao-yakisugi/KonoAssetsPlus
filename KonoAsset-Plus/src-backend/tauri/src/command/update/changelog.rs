use std::sync::Arc;

use changelog::{LocalizedChanges, fetch_and_parse_changelog, pick_changes_in_preferred_lang};
use model::preference::{PreferenceStore, UpdateChannel};
use tauri::State;
use tokio::sync::Mutex;

use crate::updater::update_handler::{UpdateHandler, enabled_channel};

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[tauri::command]
#[specta::specta]
pub async fn get_changelog(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<Vec<LocalizedChanges>, String> {
    let (preferred_language, skip_pre_releases) = {
        let preference = preference.lock().await;
        let Some(channel) = enabled_channel(&preference) else {
            return Ok(Vec::new());
        };
        (
            preference.language.clone(),
            channel == UpdateChannel::Stable,
        )
    };
    let mut handler = update_handler.lock().await;

    let target_version = handler
        .update_version()
        .ok_or_else(|| "No update available.".to_string())?
        .to_owned();

    let raw_changelog = if let Some(changelog) = handler.get_changelog() {
        changelog.clone()
    } else {
        let changelog = fetch_and_parse_changelog(VERSION).await.map_err(|e| {
            let err = format!("Failed to fetch and parse changelog: {}", e);
            log::error!("{}", err);
            err
        })?;

        handler.set_changelog(changelog.clone());

        changelog
    };

    let changelog = pick_changes_in_preferred_lang(
        raw_changelog,
        VERSION,
        &target_version,
        &preferred_language,
        skip_pre_releases,
    )
    .await
    .map_err(|e| {
        let err = format!("Failed to pick changes in preferred language: {}", e);
        log::error!("{}", err);
        err
    })?;

    Ok(changelog)
}
