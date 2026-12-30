// config::patch が受け付ける非特権キーだけを明示する。将来追加されるキーも既定で拒否。
pub(crate) const USER_CONFIG_KEYS: &[&str] = &[
    "ui_lang",
    "ui_lang_auto",
    "ui_theme",
    "watch_extensions",
    "max_backups",
    "booth_auto_mode",
    "booth_auto_register_purchased",
    "booth_capture_unpurchased",
    "auto_flush_on_exit",
    "allow_write_while_running",
];

// 公式ブラウザ拡張（manifest.json の公開鍵 "key" から一意に決まる固定拡張 ID）。
#[allow(dead_code)]
pub(crate) const OFFICIAL_EXTENSION_ID: &str = "mkbmfgiodgebomknolkageifhimohlak";
