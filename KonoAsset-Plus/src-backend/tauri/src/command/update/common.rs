use std::sync::Arc;

use model::preference::PreferenceStore;
use task::TaskContainer;
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::updater::update_handler::{UpdateHandler, enabled_channel};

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
    let mut handler = update_handler.lock().await;

    if !handler.show_notification().await {
        return Ok(false);
    }

    Ok(handler.check_for_update(channel).await)
}

#[tauri::command]
#[specta::specta]
pub async fn download_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
    task_container: State<'_, Arc<Mutex<TaskContainer>>>,
) -> Result<Uuid, String> {
    {
        let handler = update_handler.lock().await;

        if !handler.update_available() {
            let err = "No update available.".to_string();
            log::error!("{}", err);
            return Err(err);
        }
    }

    let cloned_update_handler = (*update_handler).clone();

    task_container.lock().await.run(async move {
        let mut handler = cloned_update_handler.lock().await;

        handler
            .download_update()
            .await
            .map_err(|e| format!("Failed to download update: {:?}", e))
    })
}

#[tauri::command]
#[specta::specta]
pub async fn install_update(
    update_handler: State<'_, Arc<Mutex<UpdateHandler>>>,
) -> Result<(), String> {
    let handler = update_handler.lock().await;

    if let Err(e) = handler.install_update() {
        log::error!("{}", e);
        return Err(e);
    }

    Ok(())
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
