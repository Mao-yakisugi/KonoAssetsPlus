pub mod adapter;
pub mod bulk_update;
pub mod create;
pub mod delete;
pub mod filter;
pub mod get;
pub mod reload;
pub mod statistics;
pub mod status;
pub mod update;

fn warning_locale(app: &tauri::AppHandle) -> String {
    crate::app_paths::local_data_dir(app)
        .map(|path| crate::library::dialog_locale(&path))
        .unwrap_or_else(|_| "en".into())
        .to_ascii_lowercase()
}

fn warning_text(locale: &str, text: &str) -> String {
    let translations = match locale {
        l if l.starts_with("ja") => return text.to_owned(),
        l if l.starts_with("ko") => [
            "변경 사항을 저장했습니다.",
            "이전 이미지 정리를 보류했습니다.",
            "종속 항목을 정리하지 못했습니다.",
            "일부 파일을 삭제한 후 실패했습니다.",
            "누락 또는 확인 불가",
            "남은 파일",
            "변경되었거나 사용 중인 이미지",
            "개",
        ],
        l if l.starts_with("zh") && ["hant", "tw", "hk", "mo"].iter().any(|s| l.contains(s)) => [
            "已儲存變更。",
            "已暫緩清理舊圖片。",
            "無法清理相依項目。",
            "已刪除部分檔案，後續刪除失敗。",
            "遺失或無法確認",
            "剩餘檔案",
            "圖片已變更或使用中",
            "個",
        ],
        l if l.starts_with("zh") => [
            "已保存更改。",
            "已暂停清理旧图片。",
            "无法清理依赖项。",
            "已删除部分文件，后续删除失败。",
            "缺失或无法确认",
            "剩余文件",
            "图片已更改或正在使用",
            "个",
        ],
        _ => [
            "Changes saved.",
            "Old image cleanup deferred.",
            "Dependency cleanup failed.",
            "Deletion failed partway through.",
            "Missing or unverified",
            "Remaining",
            "Changed or busy image",
            "files",
        ],
    };
    let keys = [
        "変更は保存されました。",
        "古い画像の整理を保留しました。",
        "依存関係を整理できませんでした。",
        "削除途中で失敗しました。",
        "欠損・確認不能",
        "残存",
        "変更または使用中の画像",
    ];
    text.lines()
        .map(|line| {
            for (index, key) in keys.iter().enumerate() {
                if let Some(rest) = line.strip_prefix(key) {
                    if matches!(index, 4 | 5) {
                        let unit = format!(" {} ", translations[7]);
                        return format!(
                            "{}{}",
                            translations[index],
                            rest.replacen(" 件 ", &unit, 1)
                        );
                    }
                    let detail = if index == 1 {
                        rest.replacen(
                            keys[6],
                            translations[6],
                            usize::from(rest.starts_with(keys[6])),
                        )
                    } else {
                        rest.to_owned()
                    };
                    return format!("{} {detail}", translations[index]);
                }
            }
            line.to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn show_cleanup_warnings(app: &tauri::AppHandle, warnings: Vec<String>) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    if !warnings.is_empty() {
        let text = format!("変更は保存されました。\n{}", warnings.join("\n"));
        let text = warning_text(&warning_locale(app), &text);
        log::warn!("{text}");
        app.dialog()
            .message(text)
            .kind(MessageDialogKind::Warning)
            .show(|_| {});
    }
}

#[test]
fn warning_languages() {
    for (lang, prefix) in [
        ("ja", "変更"),
        ("ko", "변경"),
        ("en", "Changes"),
        ("zh-cn", "已保存"),
        ("zh-tw", "已儲存"),
    ] {
        let message = warning_text(
            lang,
            "変更は保存されました。\n古い画像の整理を保留しました。変更または使用中の画像 残存.jpg",
        );
        assert!(message.starts_with(prefix) && message.ends_with("残存.jpg"));
        if lang != "ja" {
            assert!(!message.contains("保留"));
        }
    }
}
