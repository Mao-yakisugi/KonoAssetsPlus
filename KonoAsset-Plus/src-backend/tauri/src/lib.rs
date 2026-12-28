#[cfg(any(test, all(debug_assertions, not(feature = "e2e"))))]
use std::path::PathBuf;
use std::{path::Path, sync::Arc};

use booth::{BoothFetcher, PximgResolver};
use command::generate_tauri_specta_builder;
#[cfg(all(desktop, not(feature = "e2e")))]
use deep_link::execute_deep_links;
use deep_link::{
    definitions::{AddAssetDeepLink, StartupDeepLinkStore},
    parse_args_to_deep_links,
};
use definitions::entities::{InitialSetup, LoadResult, ProgressEvent};
use language::LocalizationData;
use model::preference::PreferenceStore;
use state::StateHandler;
use statistics::{AssetVolumeEstimatedEvent, AssetVolumeStatisticsCache};
use storage::{asset_storage::AssetStorage, delete::clean_temporary_images};
use task::{TaskContainer, TaskStatusChanged};
use tauri::{AppHandle, Manager, async_runtime::Mutex};
#[cfg(all(any(windows, target_os = "linux"), not(feature = "e2e")))]
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_window_state::StateFlags;
use tauri_specta::{Event, collect_events};
use updater::update_handler::{UpdateHandler, UpdateProgress, configured_endpoints};

#[cfg(any(test, all(debug_assertions, not(feature = "e2e"))))]
use specta_typescript::Typescript;

mod adapter;
mod app_paths;
mod bridge_types;
mod command;
mod deep_link;
mod definitions;
mod image_protocol;
mod importer;
#[cfg_attr(feature = "e2e", allow(dead_code))]
mod library;
#[cfg(all(windows, not(feature = "e2e")))]
mod local_bridge;
#[cfg(windows)]
#[path = "../../../../shared/bridge_security/safe_path.rs"]
pub(crate) mod safe_path;
mod statistics;
mod tray;
mod updater;
#[cfg(test)]
#[path = "../updater_config.rs"]
mod updater_config;

#[cfg(feature = "e2e")]
mod e2e;

// M-02 / H-02 / F-04: Tauri CSP (`tauri.conf.json`) の強化方針・残存理由と代替多層防御:
// - `script-src 'self'`, `script-src-attr 'none'`, `worker-src 'self' blob:`, `frame-ancestors 'none'`,
//   `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` を設定し、
//   `connect-src` / `img-src` / `media-src` / `font-src` のすべてから `http://127.0.0.1:*` を完全除外済み。
//   （アセット画像は `konoasset-image:`、プラグインアイコン・テーマ背景画像/動画・カスタムフォントは
//   検証済み Tauri IPC (`local_bridge_fetch` / `read_plugin_media_chunk`) 経由で取得して `blob:` / `data:` として描画する。）
// - `style-src 'self' 'unsafe-inline'` は React/Radix/shadcn のインライン style 属性および
//   `public/konoasset-plus.js` のテーマ切替 `<style>` 注入との互換性のため WebView 制約上維持している
//   （インラインスクリプト実行は `script-src 'self'; script-src-attr 'none'` で厳格に遮断）。
// - `connect-src` は `'self' ipc: http://ipc.localhost` に固定し、ループバック直接通信を遮断している。
// - `frame-src` の `http://127.0.0.1:*` のみ、ユーザーがローカルブリッジポートを
//   1024..=65535（18322 除外）で変更でき、かつポート占有時に `local_bridge::resolve_launch_port` が
//   空きループバックポートへ動的退避起動する設計のため、静的 JSON の CSP で単一ポートへ固定できないため最小範囲として維持している。
// - 代替多層防御として:
//   (1) Rust 側 `command/bridge.rs` は `local_bridge::verified_managed_port()` で自アプリ管理下の生存子プロセスが
//       検証できない限り `X-KonoAsset-Token` 送出および iframe 認証をフェイルクローズで拒否し、
//       WebView 側（`StatusBarBridgeControl.tsx` / `public/konoasset-plus.js`）も検証済み管理ポートと完全一致する
//       `http://127.0.0.1:<port>` オリジン以外への `kp-iframe` 生成・`postMessage` 送信を遮断する。
//   (2) 汎用プロキシ `local_bridge_fetch` から `/api/mcp/token/reveal`, `/api/mcp/local-token/reveal`,
//       `/api/mcp/kill-switch`, `/api/plugins/*/uninstall`, `/api/plugins/*/purge-storage`,
//       `/api/migration/export` 等の高権限・破壊的・一括出力パスを遮断し、ネイティブ確認付き専用 Tauri コマンドへ分離している。
//   (3) rust-bridge 側で Host ループバック＋実待ち受けポート一致検証、Origin 許可リスト検証、
//       全状態変更 (POST/PUT/DELETE/PATCH) への X-KonoAsset-Token 常時必須化を実施している。
const VERSION: &str = env!("CARGO_PKG_VERSION");
const UPSTREAM_BASE_VERSION: &str = "1.2.7-rc.1";

fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    generate_tauri_specta_builder()
        .events(collect_events![
            ProgressEvent,
            TaskStatusChanged,
            AddAssetDeepLink,
            UpdateProgress,
            AssetVolumeEstimatedEvent,
        ])
        .dangerously_cast_bigints_to_number()
}

#[cfg(any(test, all(debug_assertions, not(feature = "e2e"))))]
fn export_bindings(builder: &tauri_specta::Builder<tauri::Wry>) {
    builder
        .export(
            Typescript::default().header("/* eslint-disable */\n// @ts-nocheck"),
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../src/lib/bindings.ts"),
        )
        .expect("Failed to export typescript bindings");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    #[cfg(all(debug_assertions, not(feature = "e2e")))]
    export_bindings(&builder);

    let mut tauri_builder = tauri::Builder::default();
    if std::env::var_os("KAP_NO_EXT").is_some() || std::env::args_os().any(|arg| arg == "--no-ext")
    {
        tauri_builder = tauri_builder.plugin(
            tauri::plugin::Builder::<_, ()>::new("plus-safe-mode")
                .js_init_script("window.__KAP_NO_EXT__ = true;")
                .build(),
        );
    }

    #[cfg(all(desktop, not(feature = "e2e")))]
    let tauri_builder = tauri_builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        let deep_links = parse_args_to_deep_links(&args);
        if (!deep_links.is_empty() || !tray::has_minimized_arg(&args))
            && let Err(err) = tray::show_and_focus_main_window(app)
        {
            log::warn!("Main window not found on single-instance callback: {err}");
        }
        execute_deep_links(app, &deep_links);
    }));

    let window_state_flags = StateFlags::SIZE | StateFlags::MAXIMIZED | StateFlags::POSITION;
    let window_state = tauri_plugin_window_state::Builder::new()
        .with_state_flags(window_state_flags)
        .skip_initial_state("main");

    #[cfg(feature = "e2e")]
    let window_state = window_state.with_filename(
        e2e::root()
            .join("window-state.json")
            .to_string_lossy()
            .into_owned(),
    );

    let context = tauri::generate_context!();
    #[cfg(feature = "e2e")]
    let context = e2e::configure_context(context);

    #[cfg(feature = "e2e")]
    let dialog_plugin = e2e::dialog_plugin();
    #[cfg(not(feature = "e2e"))]
    let dialog_plugin = tauri_plugin_dialog::init();

    let update_endpoints = configured_endpoints(context.config().plugins.0.get("updater"));
    let tauri_builder = if update_endpoints.is_some() {
        tauri_builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        tauri_builder
    };

    let app = tauri_builder
        .plugin(window_state.build())
        .register_asynchronous_uri_scheme_protocol("konoasset-image", image_protocol::handle)
        .plugin(dialog_plugin)
        .plugin(tauri_plugin_deep_link::init())
        .on_window_event(tray::handle_window_event)
        .invoke_handler(builder.invoke_handler())
        .manage(Mutex::new(BoothFetcher::new(VERSION)))
        .manage(arc_mutex(LocalizationData::default()))
        .manage(arc_mutex(AssetVolumeStatisticsCache::new()))
        .setup(move |app| {
            let log_dir = app_paths::log_dir(app.handle())
                .unwrap_or_else(|_| std::env::temp_dir().join("KonoAssetPlus").join("logs"));
            logging::initialize_logger(log_dir);
            builder.mount_events(app);

            #[cfg(feature = "e2e")]
            e2e::create_window(app)?;

            let no_ext_mode = std::env::var_os("KAP_NO_EXT").is_some()
                || std::env::args_os().any(|arg| arg == "--no-ext");

            #[cfg(all(windows, not(feature = "e2e")))]
            if !no_ext_mode {
                let resources = app_paths::resource_dir(app.handle()).ok();
                let local_data = app_paths::local_data_dir(app.handle()).ok();
                std::thread::spawn(move || local_bridge::run(resources, local_data));
            }

            set_window_title(
                app.handle(),
                format!(
                    "KonoAsset+Plus v{} (Base v{})",
                    app.package_info().version,
                    UPSTREAM_BASE_VERSION
                ),
            );

            app.manage(app.handle().clone());

            let app_handle = app.handle().clone();
            app.manage(arc_mutex(TaskContainer::new(Arc::new(
                move |id, status| {
                    if let Err(e) = TaskStatusChanged::new(id, status).emit(&app_handle) {
                        log::error!("Failed to emit TaskStatusChanged event: {}", e);
                    }
                },
            ))));

            #[cfg(all(any(windows, target_os = "linux"), not(feature = "e2e")))]
            {
                if let Err(e) = app.deep_link().register_all() {
                    log::error!("Failed to register deep links: {}", e);
                }
            }

            let args = std::env::args().collect::<Vec<_>>();
            let deep_links = parse_args_to_deep_links(&args);
            let has_startup_deep_links = !deep_links.is_empty();
            let deep_links = StartupDeepLinkStore::new(deep_links);

            app.manage(arc_mutex(deep_links));

            let app_local_data_dir = match app_paths::local_data_dir(app.handle()) {
                Ok(dir) => dir,
                Err(e) => {
                    let error = format!("Failed to get app local data directory: {}", e);
                    log::error!("{}", error);
                    let fallback_dir = std::env::temp_dir().join("KonoAssetPlus");
                    app.manage(tray::TrayRuntimeState::new(
                        &fallback_dir,
                        tray::TraySettings::default(),
                        window_state_flags,
                    ));
                    let _ = tray::show_and_focus_main_window(app.handle());
                    app.manage(LoadResult::error(false, error));

                    // Err を返すとアプリケーションが終了してしまうため Ok を返す
                    return Ok(());
                }
            };

            let preference_file_path = app_local_data_dir.join("preference.json");
            let initial_setup_required = !preference_file_path.exists();
            let state_file_path = app_local_data_dir.join("state.json");

            let tray_settings = tray::load_tray_settings(&app_local_data_dir);
            let start_hidden = tray::should_start_minimized(
                &tray_settings,
                &args,
                initial_setup_required,
                has_startup_deep_links,
                no_ext_mode,
            );
            app.manage(tray::TrayRuntimeState::new(
                &app_local_data_dir,
                tray_settings,
                window_state_flags,
            ));

            app.manage(arc_mutex(InitialSetup::new(preference_file_path)));

            let pref_store = match load_preference_store(app.handle(), &app_local_data_dir) {
                Ok(pref_store) => pref_store,
                Err(err) => {
                    if library::is_cancelled_error(&err) {
                        log::info!(
                            "Startup cancelled by user during library selection; exiting cleanly."
                        );
                        #[cfg(all(windows, not(feature = "e2e")))]
                        local_bridge::shutdown_managed_bridge();
                        app.handle().exit(0);
                        return Ok(());
                    }
                    log::error!("{}", err);
                    if let Err(tray_err) = tray::setup_tray(
                        app.handle(),
                        &tray_settings,
                        false,
                        &model::preference::LanguageCode::JaJp,
                    ) {
                        log::warn!("Failed to initialize tray icon: {}", tray_err);
                    }
                    let _ = tray::show_and_focus_main_window(app.handle());
                    app.manage(LoadResult::error(false, err));

                    // Err を返すとアプリケーションが終了してしまうため Ok を返す
                    return Ok(());
                }
            };

            if let Err(tray_err) =
                tray::setup_tray(app.handle(), &tray_settings, start_hidden, &pref_store.language)
            {
                log::warn!("Failed to initialize tray icon: {}", tray_err);
                tray::show_and_focus_main_window(app.handle())
                    .inspect_err(|e| log::error!("{}", e))?;
            } else if !start_hidden {
                tray::show_and_focus_main_window(app.handle())
                    .inspect_err(|e| log::error!("{}", e))?;
            } else {
                log::info!("Starting minimized to system tray");
            }

            let data_dir = pref_store.get_data_dir().clone();
            let state_handler = StateHandler::load_or_default(state_file_path);

            let pximg_resolver = PximgResolver::new(data_dir.join("images"), VERSION);

            app.manage(arc_mutex(pref_store));
            app.manage(arc_mutex(pximg_resolver));
            app.manage(arc_mutex(UpdateHandler::new(
                app.handle().clone(),
                update_endpoints,
            )));
            app.manage(arc_mutex(state_handler));

            let store_provider = match load_store_provider(&data_dir, &app_local_data_dir) {
                Ok(store_provider) => store_provider,
                Err(err) => {
                    log::error!("{}", err);
                    let _ = tray::show_and_focus_main_window(app.handle());
                    app.manage(LoadResult::error(true, err));

                    // Err を返すとアプリケーションが終了してしまうため Ok を返す
                    return Ok(());
                }
            };

            if library::is_private(&app_local_data_dir, &data_dir) {
                cleanup_images_dir(&store_provider);
            }
            app.manage(arc_mutex(store_provider));
            app.manage(LoadResult::success());

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application");

    app.run(|_app, event| {
        #[cfg(all(windows, not(feature = "e2e")))]
        if let tauri::RunEvent::Exit = event {
            local_bridge::shutdown_managed_bridge();
        }
        #[cfg(not(all(windows, not(feature = "e2e"))))]
        let _ = event;
    });
}

fn set_window_title<S>(app: &AppHandle, title: S)
where
    S: AsRef<str>,
{
    if let Some(window) = app.get_webview_window("main") {
        let result = window.set_title(title.as_ref());

        if let Err(err) = result {
            log::warn!("Failed to set window title: {}", err);
        }
    }
}

fn load_preference_store(
    _app: &AppHandle,
    app_local_data_dir: &Path,
) -> Result<PreferenceStore, String> {
    let preference_path = app_local_data_dir.join("preference.json");

    #[cfg(feature = "e2e")]
    let default_data_dir_path = e2e::root().join("assets");
    #[cfg(not(feature = "e2e"))]
    let default_data_dir_path = match _app.path().document_dir() {
        Ok(dir) => dir.join("KonoAssetPlus"),
        Err(e) => {
            log::error!(
                "Failed to get document directory. Falling back to app local data directory: {}",
                e
            );

            app_local_data_dir.join("KonoAssetPlus")
        }
    };

    #[cfg(not(feature = "e2e"))]
    let default_data_dir_path =
        library::initial_path(_app, app_local_data_dir, default_data_dir_path)?;

    loader::wrapper::load_preference_store(preference_path, default_data_dir_path)
        .map_err(|err| format!("Failed to load preference.json: {}", err))
}

fn load_store_provider(data_dir: &Path, app_local_dir: &Path) -> Result<AssetStorage, String> {
    let private = cfg!(feature = "e2e") || library::is_private(app_local_dir, data_dir);
    if !private && !data_dir.join("metadata").is_dir() {
        return Err("共有先の metadata が見つかりません".into());
    }
    let result = AssetStorage::create(data_dir);

    let mut store_provider = match result {
        Ok(store_provider) => store_provider,
        Err(err) => {
            return Err(format!("Failed to create store provider: {}", err));
        }
    };

    store_provider.set_shared(!private);
    let store_provider_ref = &mut store_provider;

    let metadata_backup_dir = app_local_dir.join("backups").join("metadata");

    let result = tauri::async_runtime::block_on(async move {
        if !private {
            return store_provider_ref.load_all_assets_from_files().await;
        }
        let metadata_backup_dir = library::backup_path(&metadata_backup_dir, data_dir)?;
        store_provider_ref.load_all_assets_from_files().await?;
        store_provider_ref.create_backup(metadata_backup_dir).await
    });

    if let Err(err) = result {
        return Err(format!("Failed to load metadata: {}", err));
    }

    Ok(store_provider)
}

fn cleanup_images_dir(store: &AssetStorage) {
    tauri::async_runtime::block_on(async move {
        if let Err(e) = clean_temporary_images(&store.data_dir(), || store.check_identity()).await {
            log::warn!("Failed to delete temporary images: {}", e);
        }
    });
}

fn arc_mutex<T>(value: T) -> Arc<Mutex<T>> {
    Arc::new(Mutex::new(value))
}

#[cfg(test)]
mod tests {
    use super::{export_bindings, specta_builder};

    #[test]
    #[ignore = "regenerates src/lib/bindings.ts"]
    fn regenerate_bindings() {
        export_bindings(&specta_builder());
    }
}
