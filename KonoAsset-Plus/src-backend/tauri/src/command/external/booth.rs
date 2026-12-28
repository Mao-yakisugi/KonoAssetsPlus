use std::sync::Arc;

use booth::{BoothAssetInfo, BoothFetcher, PximgResolver};
use model::preference::PreferenceStore;
use storage::asset_storage::AssetStorage;
use tauri::{State, async_runtime::Mutex};

#[tauri::command]
#[specta::specta]
pub async fn get_asset_info_from_booth(
    booth_fetcher: State<'_, Mutex<BoothFetcher>>,
    booth_item_id: u64,
) -> Result<BoothAssetInfo, String> {
    log::info!(
        "Fetching asset description from Booth (Booth Item ID = {:?})",
        booth_item_id
    );

    let result = {
        let mut fetcher = booth_fetcher.lock().await;
        fetcher.fetch(booth_item_id).await
    };

    if let Ok(info) = &result {
        log::info!(
            "Successfully fetched asset description from Booth (Booth Item ID = {:?})",
            booth_item_id
        );
        log::debug!("Fetched info: {:?}", info);
    } else {
        log::error!("Failed to fetch asset description from Booth: {:?}", result);
    }

    result.map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_pximg_filename(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    pximg_resolver: State<'_, Arc<Mutex<PximgResolver>>>,
    url: String,
) -> Result<String, String> {
    basic_store.lock().await.check_write_access()?;

    let result = {
        let mut resolver = pximg_resolver.lock().await;
        resolver.resolve(&url).await
    };

    result.map_err(|e| {
        log::error!("Failed to resolve pximg filename: {}", e);
        e.to_string()
    })
}

fn build_booth_item_url(booth_lang_code: &str, id: u64) -> Result<String, String> {
    if id == 0 {
        return Err("Invalid BOOTH item ID".to_string());
    }
    let lang = booth_lang_code.trim();
    if lang.is_empty() || !lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid BOOTH language code".to_string());
    }
    Ok(format!("https://booth.pm/{}/items/{}", lang, id))
}

#[tauri::command]
#[specta::specta]
pub async fn get_booth_url(
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    id: u64,
) -> Result<String, String> {
    let app_lang_code = {
        let preference = preference.lock().await;
        preference.language.clone()
    };

    let booth_lang_code = app_lang_code.booth_lang_code();
    build_booth_item_url(booth_lang_code, id)
}

#[tauri::command]
#[specta::specta]
pub async fn open_booth_url(
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    id: u64,
) -> Result<(), String> {
    let app_lang_code = {
        let preference = preference.lock().await;
        preference.language.clone()
    };

    let booth_url = build_booth_item_url(app_lang_code.booth_lang_code(), id)?;
    file::open_external_url(&booth_url)
}

#[cfg(test)]
mod tests {
    use super::build_booth_item_url;

    #[test]
    fn builds_valid_booth_item_url_and_rejects_zero_id() {
        assert_eq!(
            build_booth_item_url("ja", 6833178),
            Ok("https://booth.pm/ja/items/6833178".to_string())
        );
        assert_eq!(
            build_booth_item_url("en", 12345),
            Ok("https://booth.pm/en/items/12345".to_string())
        );
        assert!(build_booth_item_url("ja", 0).is_err());
        assert!(build_booth_item_url("../evil", 12345).is_err());
    }
}
