use std::ffi::c_void;

const MB_YESNO: u32 = 0x0000_0004;
const MB_ICONWARNING: u32 = 0x0000_0030;
const MB_DEFBUTTON2: u32 = 0x0000_0100;
const MB_TOPMOST: u32 = 0x0004_0000;
const IDYES: i32 = 6;
#[link(name = "user32")]
unsafe extern "system" {
    fn MessageBoxW(
        hwnd: *mut c_void,
        lp_text: *const u16,
        lp_caption: *const u16,
        u_type: u32,
    ) -> i32;
}
pub(super) fn confirm_native_action(title: &str, body: &str) -> bool {
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let body_w: Vec<u16> = body.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: title_w と body_w は NUL 終端された有効な UTF-16 文字列。
    let choice = unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body_w.as_ptr(),
            title_w.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_TOPMOST,
        )
    };
    choice == IDYES
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ `reveal_mcp_token` を許可する。
pub fn confirm_reveal_mcp_token(kind: &str) -> bool {
    let (title, body) = if kind == "local_full" {
        (
            "KonoAsset-Plus — local_full MCP トークン取得の確認",
            concat!(
                "local_full（書き込み可能）MCP トークンを表示・コピーしますか？\n\n",
                "このトークンを持つ外部プロセスはアセットの編集・インポート等の書き込み操作が可能になります。\n",
                "ユーザー自身が操作した場合のみ「はい」を選択してください。"
            ),
        )
    } else {
        (
            "KonoAsset-Plus — MCP トークン取得の確認",
            concat!(
                "読み取り専用 MCP トークンを表示・コピーしますか？\n\n",
                "ユーザー自身が操作した場合のみ「はい」を選択してください。"
            ),
        )
    };
    confirm_native_action(title, body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ MCP Kill Switch 実行を許可する。
pub fn confirm_mcp_kill_switch() -> bool {
    confirm_native_action(
        "KonoAsset-Plus — MCP 緊急停止の確認",
        concat!(
            "MCP / REST API を緊急停止し、すべてのトークンを再生成しますか？\n\n",
            "外部 AI / MCP クライアントは現在のトークンで接続できなくなります。\n",
            "ユーザー自身が操作した場合のみ「はい」を選択してください。"
        ),
    )
}

pub fn confirm_bridge_port_change(previous_port: u16, port: u16) -> bool {
    let body = format!(
        "ローカルブリッジのポート設定を更新しますか？\n\n現在のポート: {previous_port}\n変更後のポート: {port}\n\n必要に応じてブリッジを再起動します。接続中の処理が中断される場合があります。"
    );
    confirm_native_action("KonoAsset-Plus — ポート変更の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみネイティブプラグイン実行ポリシー変更を許可する。
pub fn confirm_native_plugin_policy(allow: bool) -> bool {
    let (title, body) = if allow {
        (
            "KonoAsset-Plus — ネイティブプラグイン実行許可の確認",
            concat!(
                "ネイティブプラグインの実行枠を有効化しますか？\n\n",
                "ネイティブプラグインはローカル PC 上で外部プロセスを実行します。信頼できるプラグインのみ承認してください。\n",
                "ユーザー自身が操作した場合のみ「はい」を選択してください。"
            ),
        )
    } else {
        (
            "KonoAsset-Plus — ネイティブプラグイン実行停止の確認",
            concat!(
                "ネイティブプラグインの実行枠を無効化し、稼働中のネイティブプラグインプロセスを停止しますか？\n\n",
                "ユーザー自身が操作した場合のみ「はい」を選択してください。"
            ),
        )
    };
    confirm_native_action(title, body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみプラグイン承認を許可する。
pub fn confirm_plugin_approve(plugin_id: &str, enable: bool) -> bool {
    let plugin_id = sanitize_dialog_text(plugin_id, 49);
    let mode_note = if enable {
        "承認と同時に有効化されます。"
    } else {
        "承認のみ行います。"
    };
    let body = format!(
        "プラグイン「{plugin_id}」を信頼済みとして承認しますか？\n\n{mode_note}\nネイティブプラグインの場合は外部プロセス実行が可能になります。\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — プラグイン承認の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみネイティブプラグインの起動・有効化を許可する。
pub fn confirm_native_plugin_toggle(plugin_id: &str, enabled: bool) -> bool {
    let plugin_id = sanitize_dialog_text(plugin_id, 49);
    let body = if enabled {
        format!(
            "ネイティブプラグイン「{plugin_id}」を有効化してローカルプロセスを起動しますか？\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
        )
    } else {
        format!(
            "ネイティブプラグイン「{plugin_id}」を無効化しますか？\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
        )
    };
    confirm_native_action("KonoAsset-Plus — ネイティブプラグイン切替の確認", &body)
}

fn sanitize_dialog_multiline(raw: &str, max_lines: usize, max_line_chars: usize) -> String {
    raw.lines()
        .take(max_lines)
        .map(|line| sanitize_dialog_text(line, max_line_chars))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn format_plugin_install_confirmation_body(mode: &str, target_summary: &str) -> String {
    let source = match mode {
        "zip" => "ZIP パッケージ",
        "files" => "ローカルフォルダ",
        "bundled" => "同梱プラグイン",
        _ => "プラグイン",
    };
    let target = sanitize_dialog_multiline(target_summary, 10, 256);
    let target_block = if target.is_empty() {
        String::new()
    } else {
        format!("\n\n{target}")
    };
    format!(
        "{source}からプラグインをインストール／更新しますか？{target_block}\n\n信頼できる配布元のパッケージのみ導入してください。\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    )
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみプラグインのインストールを許可する。
pub fn confirm_plugin_install(mode: &str, target_summary: &str) -> bool {
    let body = format_plugin_install_confirmation_body(mode, target_summary);
    confirm_native_action("KonoAsset-Plus — プラグイン導入の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ MCP / セキュリティ設定変更を許可する。
pub fn confirm_mcp_config_update(summary: &str) -> bool {
    let summary = sanitize_dialog_text(summary, 512);
    let body = format!(
        "MCP / 外部 API のセキュリティ設定を変更しますか？\n\n変更項目: {summary}\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — MCP 設定変更の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ local_full トークンのローテーション・無効化を許可する。
pub fn confirm_mcp_local_token_action(action: &str) -> bool {
    let action = sanitize_dialog_text(action, 64);
    let body = format!(
        "local_full MCP トークンの操作（{action}）を実行しますか？\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — local_full トークン操作の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ読み取り専用 MCP トークンの再生成を許可する。
pub fn confirm_mcp_token_rotate() -> bool {
    confirm_native_action(
        "KonoAsset-Plus — MCP トークン再生成の確認",
        concat!(
            "読み取り専用 MCP トークンを再生成しますか？\n\n",
            "既存の外部 AI / MCP クライアントは新しいトークンへ更新するまで接続できなくなります。\n",
            "ユーザー自身が操作した場合のみ「はい」を選択してください。"
        ),
    )
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ MCP 監査ログ消去を許可する。
pub fn confirm_mcp_audit_clear() -> bool {
    confirm_native_action(
        "KonoAsset-Plus — MCP 監査ログ消去の確認",
        "MCP / REST API の監査ログをすべて消去しますか？\n\nユーザー自身が操作した場合のみ「はい」を選択してください。",
    )
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみバックアップ復元（インポート）を許可する。
pub fn confirm_migration_import(mode: &str) -> bool {
    let desc = if mode == "replace" {
        "上書き復元（現在のボックス・コーデ・プラグイン設定を置き換え）"
    } else {
        "マージ復元（バックアップ内容を取り込み）"
    };
    let body = format!(
        "バックアップデータの復元を実行しますか？\n\nモード: {desc}\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — バックアップ復元の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ丸ごとバックアップの一括書き出し（エクスポート）を許可する。
pub fn confirm_migration_export() -> bool {
    confirm_native_action(
        "KonoAsset-Plus — バックアップ書き出しの確認",
        concat!(
            "ボックス・コーデ・設定・プラグイン設定を含むバックアップデータを一括書き出ししますか？\n\n",
            "ユーザー自身が操作した場合のみ「はい」を選択してください。"
        ),
    )
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみプラグインのアンインストールを許可する。
pub fn confirm_plugin_uninstall(plugin_id: &str, delete_storage: bool) -> bool {
    let plugin_id = sanitize_dialog_text(plugin_id, 49);
    let scope = if delete_storage {
        "プラグイン本体と保存データを完全削除"
    } else {
        "プラグイン本体のみ削除（保存データは保持）"
    };
    let body = format!(
        "プラグイン「{plugin_id}」をアンインストールしますか？\n\n操作: {scope}\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — プラグイン削除の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ孤立プラグイン保存データの完全削除を許可する。
pub fn confirm_plugin_purge_storage(plugin_id: &str) -> bool {
    let plugin_id = sanitize_dialog_text(plugin_id, 49);
    let body = format!(
        "プラグイン「{plugin_id}」の保存データを完全に削除しますか？\n\nこの操作は取り消せません。ユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — プラグインデータ完全削除の確認", &body)
}

fn sanitize_dialog_text(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { ' ' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() > max_chars {
        let mut out: String = trimmed.chars().take(max_chars).collect();
        out.push('…');
        out
    } else {
        trimmed.to_string()
    }
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ Unity プロジェクト一覧の保存を許可する。
pub fn confirm_unity_projects_save(paths: &[String]) -> bool {
    let title = "KonoAsset-Plus — Unity プロジェクト保存の確認";
    if paths.is_empty() {
        return confirm_native_action(title, "Unity プロジェクト一覧をすべて消去しますか？");
    }
    // 長い一覧でも後半のパスを省略せず、全ページに承認が必要。
    let pages = paths.chunks(5);
    let total = pages.len();
    pages.enumerate().all(|(index, page)| {
        let preview = page.iter().map(|p| sanitize_dialog_text(p, 1024)).collect::<Vec<_>>().join("\n");
        let body = format!(
            "Unity プロジェクト一覧を保存しますか？（全 {} 件、{}/{total} ページ）\n\n{preview}\n\nユーザー自身が操作した場合のみ「はい」を選択してください。",
            paths.len(), index + 1
        );
        confirm_native_action(title, &body)
    })
}

pub fn confirm_unity_send(mode: &str, project_path: &str, asset_id: &str, rel_path: &str) -> bool {
    let safe_mode = sanitize_dialog_text(mode, 32);
    let safe_project = if project_path.is_empty() {
        "OS の関連付けで起動".to_string()
    } else {
        sanitize_dialog_text(project_path, 1024)
    };
    let safe_id = sanitize_dialog_text(asset_id, 128);
    let safe_rel = sanitize_dialog_text(rel_path, 1024);
    let body = format!(
        "Unity への送信を実行しますか？\n\nモード: {safe_mode}\n送信先: {safe_project}\nアセット ID: {safe_id}\n対象: {safe_rel}\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — Unity 送信の確認", &body)
}

pub fn confirm_unity_outfit_send(outfit_id: &str, project_path: &str) -> bool {
    let safe_id = sanitize_dialog_text(outfit_id, 128);
    let safe_project = sanitize_dialog_text(project_path, 1024);
    let body = format!(
        "衣装セットを Unity プロジェクトへ送信しますか？\n\n衣装 ID: {safe_id}\n送信先: {safe_project}\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — Unity 衣装送信の確認", &body)
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみブリッジ特権設定（監視フォルダ・共有設定・拡張 ID 等）の保存を許可する。
pub fn confirm_bridge_config_save(summary: &str) -> bool {
    let safe_summary = summary
        .lines()
        .take(12)
        .map(|line| sanitize_dialog_text(line, 256))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let body = format!(
        "ローカルブリッジの設定を変更しますか？\n\n{safe_summary}\n\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — ブリッジ設定変更の確認", &body)
}

/// Chrome 拡張とのペアリング用に API トークンを表示・コピーする前のネイティブ確認。
pub fn confirm_reveal_bridge_api_token() -> bool {
    let body = "ブラウザ拡張機能と接続するためのローカルブリッジ API トークンを表示・コピーしますか？\n\nこのトークンは拡張機能のポップアップ設定欄にのみ貼り付け、第三者へ共有しないでください。\n\nユーザー自身が操作した場合のみ「はい」を選択してください。";
    confirm_native_action("KonoAsset-Plus — ブラウザ拡張トークン表示の確認", body)
}

/// 公式プラグイン等の確認付きアセット一括タグ更新（本体稼働中）のネイティブ確認。
pub fn confirm_plugin_bulk_update(asset_count: usize, summary: &str) -> bool {
    let safe_summary = sanitize_dialog_text(summary, 512);
    let body = format!(
        "KonoAsset+Plus 稼働中にアセット情報の一括更新を実行しますか？\n\n対象アセット数: {asset_count} 件\n内容: {safe_summary}\n\n更新前にバックアップが自動作成され、完了後にアプリ表示へ反映されます。\nユーザー自身が操作した場合のみ「はい」を選択してください。"
    );
    confirm_native_action("KonoAsset-Plus — アセット一括更新の確認", &body)
}

#[test]
fn dialog_text_removes_controls_and_limits_length() {
    assert_eq!(
        sanitize_dialog_text("a\nb\0c\u{202e}d\u{2028}e", 20),
        "a b c d e"
    );
    assert_eq!(sanitize_dialog_text("あいう", 2), "あい…");
}

#[test]
fn plugin_install_dialog_includes_sanitized_target_summary() {
    let body = format_plugin_install_confirmation_body(
        "zip",
        "プラグイン ID: demo-plugin\n実行環境: native\n参考（申告ファイル名）: demo\r\u{202e}evil.zip",
    );
    assert!(body.contains("ZIP パッケージからプラグインをインストール／更新しますか？"));
    assert!(body.contains("プラグイン ID: demo-plugin\n実行環境: native\n参考（申告ファイル名）: demo  evil.zip"));
    assert!(!body.contains('\u{202e}'));
    assert!(!body.contains('\r'));

    let bundled = format_plugin_install_confirmation_body(
        "bundled",
        "対象プラグイン: 2 件 (official-theme-pack, official-asset-notes)",
    );
    assert!(bundled.contains("同梱プラグイン"));
    assert!(bundled.contains("対象プラグイン: 2 件 (official-theme-pack, official-asset-notes)"));
}
