use std::sync::Arc;

use model::preference::PreferenceStore;
use task::TaskContainer;
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::updater::update_handler::{
    ManualUpdateCheckResult, PlusUpdaterStatus, UpdateHandler, enabled_channel,
    ensure_download_allowed, sanitize_error_message,
};

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[tauri::command]
#[specta::specta]
pub async fn check_for_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<bool, String> {
    // 設定のロックを解放してから更新処理のロックを取る。
    let channel = {
        let preference = preference.lock().await;
        let Some(channel) = enabled_channel(&preference) else {
            return Ok(false);
        };
        channel
    };

    let prepared = {
        let mut handler = update_handler.lock().await;
        if !handler.show_notification().await {
            return Ok(false);
        }
        let Some(prepared) = handler.prepare_startup_check(channel) else {
            return Ok(handler.update_available());
        };
        prepared
    };

    // ネットワーク I/O は Mutex ロック外で実行する。
    let fetched =
        UpdateHandler::fetch_update_with_timeout(&prepared.app_handle, prepared.endpoints, false)
            .await;

    let mut handler = update_handler.lock().await;
    match fetched {
        Ok(update) => handler.apply_checked_update(update, false),
        Err(err) => log::warn!("Update check skipped: {err}"),
    }

    Ok(handler.update_available())
}

#[tauri::command]
#[specta::specta]
pub async fn get_plus_updater_status(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<PlusUpdaterStatus, String> {
    let (auto_update, update_channel) = {
        let preference = preference.lock().await;
        (preference.auto_update, preference.update_channel)
    };
    let handler = update_handler.lock().await;

    Ok(PlusUpdaterStatus {
        current_version: VERSION.to_string(),
        configured: handler.is_configured(),
        auto_update,
        update_channel,
        update_available: handler.update_available(),
        available_version: handler.update_version().map(str::to_owned),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn check_for_update_manual(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<ManualUpdateCheckResult, String> {
    // 設定のロックを解放してから更新処理のロックを取る。
    let (auto_update, channel) = {
        let preference = preference.lock().await;
        (preference.auto_update, preference.update_channel)
    };

    let prepared = {
        let handler = update_handler.lock().await;
        if !handler.is_configured() {
            return Ok(ManualUpdateCheckResult::NotConfigured {
                current_version: VERSION.to_string(),
                reason: "Updater endpoint or public key is not configured yet.".to_string(),
            });
        }
        if !auto_update {
            return Ok(ManualUpdateCheckResult::Disabled {
                current_version: VERSION.to_string(),
            });
        }
        match handler.prepare_manual_check(channel) {
            Ok(prepared) => prepared,
            Err(result) => return Ok(result),
        }
    };

    // ネットワーク I/O は Mutex ロック外で実行する。
    let fetched =
        UpdateHandler::fetch_update_with_timeout(&prepared.app_handle, prepared.endpoints, true)
            .await;

    match fetched {
        Ok(Some(update)) => {
            let latest_version = update.version.clone();
            let mut handler = update_handler.lock().await;
            handler.apply_checked_update(Some(update), true);
            Ok(ManualUpdateCheckResult::UpdateAvailable {
                current_version: VERSION.to_string(),
                latest_version,
            })
        }
        Ok(None) => {
            let mut handler = update_handler.lock().await;
            handler.apply_checked_update(None, false);
            Ok(ManualUpdateCheckResult::UpToDate {
                current_version: VERSION.to_string(),
            })
        }
        Err(err) => {
            log::warn!("Manual update check failed: {err}");
            Ok(ManualUpdateCheckResult::Error {
                current_version: VERSION.to_string(),
                message: sanitize_error_message(&err.to_string()),
            })
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn download_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
    task_container: State<'_, Arc<Mutex<TaskContainer>>>,
) -> Result<Uuid, String> {
    // 設定のロックを解放してから更新処理のロックを取る。
    {
        let preference = preference.lock().await;
        if let Err(err) = ensure_download_allowed(&preference) {
            log::info!("{}", err);
            return Err(err);
        }
    }

    {
        let handler = update_handler.lock().await;

        if !handler.update_available() {
            let err = "No update available.".to_string();
            log::error!("{}", err);
            return Err(err);
        }
    }

    let cloned_update_handler = (*update_handler).clone();
    let cloned_preference = (*preference).clone();

    task_container.lock().await.run(async move {
        {
            let preference = cloned_preference.lock().await;
            ensure_download_allowed(&preference)?;
        }
        let prepared = {
            let mut handler = cloned_update_handler.lock().await;
            handler.take_for_download()
        };
        let Some((update, app_handle)) = prepared else {
            return Ok(());
        };
        let result = UpdateHandler::run_download(&update, &app_handle).await;
        let mut handler = cloned_update_handler.lock().await;
        match result {
            Ok(data) => {
                handler.restore_after_download(update, Some(data));
                Ok(())
            }
            Err(e) => {
                handler.restore_after_download(update, None);
                Err(format!("Failed to download update: {:?}", e))
            }
        }
    })
}

#[tauri::command]
#[specta::specta]
pub async fn install_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    preference: State<'_, Arc<Mutex<PreferenceStore>>>,
) -> Result<(), String> {
    let handler = Arc::clone(&update_handler);
    let preference = Arc::clone(&preference);
    // 待機中にコマンドが中断されても、取り出しから失敗時の復旧までを完結させる。
    tokio::task::spawn_blocking(move || {
        {
            let preference = preference.blocking_lock();
            ensure_download_allowed(&preference)?;
        }
        let (update, data, _guard) = handler.blocking_lock().take_for_install()?;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| update.install(&data)))
            .map_err(|_| "Update installer panicked".to_string())
            .and_then(|result| result.map_err(|e| format!("Failed to install update: {e:?}")));
        if result.is_err() {
            handler.blocking_lock().restore_after_download(update, Some(data));
        }
        result
    })
    .await
    .map_err(|e| format!("Failed to run update installer: {e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn do_not_notify_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
) -> Result<bool, String> {
    let mut handler = update_handler.lock().await;

    handler.set_show_notification(false).await;
    Ok(true)
}
