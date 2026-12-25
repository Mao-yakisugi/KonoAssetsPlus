use std::sync::Arc;

use changelog::LocalizedChanges;
use model::preference::PreferenceStore;
use tauri::State;
use tokio::sync::Mutex;

use crate::updater::update_handler::{UpdateHandler, enabled_channel};

fn plus_changelog_entries(
    auto_update_enabled: bool,
    update_available: bool,
) -> Vec<LocalizedChanges> {
    // KonoAsset+Plus は本家 KonoAsset (releases.konoasset.dev) の changelog.json を誤取得しないよう遮断する。
    let _ = (auto_update_enabled, update_available);
    Vec::new()
}

#[tauri::command]
#[specta::specta]
pub async fn get_changelog(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<Vec<LocalizedChanges>, String> {
    let enabled = {
        let preference = preference.lock().await;
        enabled_channel(&preference).is_some()
    };
    if !enabled {
        return Ok(Vec::new());
    }
    let handler = update_handler.lock().await;
    Ok(plus_changelog_entries(enabled, handler.update_available()))
}

#[cfg(test)]
mod tests {
    use super::plus_changelog_entries;

    #[test]
    fn never_fetches_upstream_changelog() {
        assert!(plus_changelog_entries(false, false).is_empty());
        assert!(plus_changelog_entries(true, true).is_empty());
    }
}
