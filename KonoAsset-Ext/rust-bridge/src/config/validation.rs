use std::{
    env, fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use axum::http::Uri;
use serde_json::Value;

use super::{is_test_port, plugin, root};
use crate::resolve;

#[cfg(windows)]
#[path = "../../../../shared/bridge_security/safe_path.rs"]
mod safe_path;

#[path = "../../../../shared/bridge_security/origin.rs"]
mod origin;

pub(crate) fn validate_allowed_origin(origin: &str) -> Result<String> {
    origin::validate(origin).map_err(anyhow::Error::msg)
}

pub(super) fn is_valid_extension_id_entry(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 256 || raw.trim() != raw {
        return false;
    }
    let body = raw
        .strip_prefix("chrome-extension://")
        .or_else(|| raw.strip_prefix("moz-extension://"))
        .unwrap_or(raw);
    if body.is_empty() || body == "." || body == ".." || body.contains("://") {
        return false;
    }
    if body.split('.').any(str::is_empty) {
        return false;
    }
    body.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

pub(super) fn is_valid_mcp_tool_name(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 128 || raw.trim() != raw {
        return false;
    }
    let Some(rest) = raw.strip_prefix("plugin.") else {
        return false;
    };
    let segments: Vec<&str> = rest.split('.').collect();
    segments.len() >= 2
        && segments.iter().all(|seg| {
            !seg.is_empty()
                && seg
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        })
}

pub(super) fn validate_string_allowlist(
    cfg: &Value,
    key: &str,
    validator: fn(&str) -> bool,
) -> Result<()> {
    let arr = cfg[key]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("設定項目 {key} は文字列配列である必要があります"))?;
    for item in arr {
        let s = item
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("設定項目 {key} の要素は文字列である必要があります"))?;
        ensure!(
            validator(s),
            "設定項目 {key} に不正な値が含まれています: {s}"
        );
    }
    Ok(())
}

pub(crate) fn check_project_path(cfg: &Value, patch: &Value) -> Result<()> {
    if is_test_port(cfg)
        && let Some(path) = patch["projectPath"].as_str().filter(|s| !s.is_empty())
    {
        let project = resolve(Path::new(path))?;
        ensure!(
            project.starts_with(resolve(&root(cfg))?)
                || project.starts_with(resolve(&plugin(cfg))?),
            "テスト環境外のパスは使用できません"
        );
    }
    Ok(())
}

fn preference_path(file: &Path) -> Result<PathBuf> {
    let raw: Value = serde_json::from_slice(&fs::read(file)?)?;
    let data = raw.get("data").unwrap_or(&raw);
    Ok(PathBuf::from(
        data["dataDirPath"]
            .as_str()
            .context("保存先を取得できません")?,
    ))
}

#[cfg(any(test, debug_assertions, feature = "test-mode"))]
pub(super) fn verify_test(cfg: &Value, target: &Path, base: &Path) -> Result<()> {
    let base = resolve(base)?;
    let data = base.join("test_konoasset_data");
    let plugin_dir = base.join("plugin_data_test");
    ensure!(
        resolve(target)? == data
            && resolve(&root(cfg))? == data
            && resolve(&plugin(cfg))? == plugin_dir,
        "テスト保存先が一致しません"
    );
    let watch = cfg["watch_dirs"]
        .as_array()
        .context("watch_dirs が不正です")?;
    let projects = cfg["unity_projects"]
        .as_array()
        .context("unity_projects が不正です")?;
    for entry in watch.iter().chain(projects.iter().map(|p| &p["path"])) {
        let path = resolve(Path::new(entry.as_str().context("パスが不正です")?))?;
        ensure!(
            path.starts_with(&data) || path.starts_with(&plugin_dir),
            "テスト環境外のパスは使用できません"
        );
    }
    Ok(())
}

pub fn verify_target(cfg: &Value, target: &Path) -> Result<()> {
    #[cfg(any(test, debug_assertions, feature = "test-mode"))]
    if is_test_port(cfg) {
        let base =
            env::var_os("KONOASSET_TEST_ROOT").context("KONOASSET_TEST_ROOT が未設定です")?;
        return verify_test(cfg, target, Path::new(&base));
    }
    let local = PathBuf::from(env::var_os("LOCALAPPDATA").context("LOCALAPPDATA が未設定です")?);
    let plus = local.join("dev.konoassets.plus.app");
    let prefs = plus.join("preference.json");
    ensure!(
        prefs.is_file(),
        "Plus本体で保存先を設定してから再試行してください"
    );
    let path = preference_path(&prefs)?;
    let target = resolve(target)?;
    ensure!(
        path.is_absolute() && resolve(&path)? == target,
        "本体とブリッジの保存先が一致しません"
    );

    let selected = plus.join("library-selection.json").try_exists()?;
    if selected {
        let approved = crate::identity::selection()?;
        ensure!(
            approved.is_some_and(|s| s["share_original"] == cfg["share_original"]),
            "本体の共有承認・保存先を確認してください"
        );
    }
    let original = local.join("dev.konoasset.app").join("preference.json");
    if cfg["share_original"] == true {
        ensure!(
            selected || !original.try_exists()?,
            "Plus本体で共有を承認してください"
        );
        return Ok(());
    }
    if original.try_exists()? {
        let source = preference_path(&original)?;
        ensure!(
            source.is_absolute() && !target.starts_with(resolve(&source)?),
            "本家との共有設定を確認してください"
        );
    }
    let marker = plus.join("private-library.txt");
    ensure!(
        marker.is_file() && resolve(Path::new(&fs::read_to_string(marker)?))? == target,
        "専用フォルダー以外への書き込みには共有の明示設定が必要です"
    );
    Ok(())
}

pub(super) fn validate_dir_path(key: &str, raw: &str, check_writable: bool) -> Result<()> {
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "{key} を空にはできません");

    let p = Path::new(raw);
    #[cfg(windows)]
    safe_path::validate_local_safe_dir(p).map_err(|e| {
        anyhow::anyhow!("{key} に安全なローカルドライブの絶対パスを指定してください ({e})")
    })?;
    #[cfg(not(windows))]
    {
        ensure!(p.is_absolute(), "{key} には絶対パスを指定してください");
        ensure!(
            !p.components()
                .any(|c| matches!(c, std::path::Component::ParentDir)),
            "{key} に '..' は指定できません"
        );
    }

    // is_dir() でリンクを辿る前に、親鎖を含めたシンボリックリンク／リパースポイントを拒否する
    let root = p
        .ancestors()
        .last()
        .with_context(|| format!("{key} のルートディレクトリを取得できません"))?;
    crate::protection::check_path(root, p).with_context(|| {
        format!("{key} に危険なパス（シンボリックリンク／リパースポイント等）は指定できません")
    })?;

    ensure!(p.is_dir(), "{key} には既存のディレクトリを指定してください");

    #[cfg(windows)]
    {
        let canonical =
            dunce::canonicalize(p).with_context(|| format!("{key} の正規化に失敗しました"))?;
        ensure!(
            matches!(
                canonical.components().next(),
                Some(std::path::Component::Prefix(prefix))
                    if matches!(prefix.kind(), std::path::Prefix::Disk(_))
            ),
            "{key} の実体パスがローカルドライブではありません"
        );
    }

    if check_writable {
        // SEC-03: PID 固定名を廃止し、ランダム名＋自動削除 RAII の NamedTempFile を使用する
        tempfile::NamedTempFile::new_in(p)
            .with_context(|| format!("{key} に書き込み権限がありません"))?;
    }

    Ok(())
}
