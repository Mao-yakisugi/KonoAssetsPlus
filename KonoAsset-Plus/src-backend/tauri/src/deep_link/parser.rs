use std::path::PathBuf;

use tauri::Url;

use super::definitions::{AddAssetDeepLink, DeepLinkAction};

pub fn parse(args: &[String]) -> Vec<DeepLinkAction> {
    if args.len() < 2 {
        return vec![];
    }

    let mut deep_links = vec![];

    for i in 1..args.len() {
        let arg = &args[i];

        let Ok(url) = Url::parse(arg) else {
            continue;
        };
        if !url.scheme().eq_ignore_ascii_case("konoassets-plus") {
            log::warn!("Ignored unexpected deep link scheme: {}", url.scheme());
            continue;
        }
        let Some(domain) = url.domain() else {
            continue;
        };

        match domain {
            "add-asset" | "addAsset" => {
                let deep_link_info = parse_as_add_asset(&url);

                if let Some(info) = deep_link_info {
                    deep_links.push(DeepLinkAction::AddAsset(info));
                }
            }
            _ => {
                log::warn!("Unknown domain: {}", domain);
            }
        }
    }

    deep_links
}

fn is_windows_reserved_device_name(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_lowercase();
    matches!(
        stem.as_str(),
        "con" | "nul" | "prn" | "aux" | "conin$" | "conout$"
    ) || ["com", "lpt"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            (n.len() == 1 && n.as_bytes()[0].is_ascii_digit()) || matches!(n, "¹" | "²" | "³")
        })
    })
}

/// MEDIUM-02: Deep Link 経由のパスはローカル絶対ドライブパス（`[A-Za-z]:\` または `[A-Za-z]:/`）に限定し、
/// UNC・デバイスパス・相対/ドライブ相対パス・`..`・制御文字・NTFS ADS（ドライブ部以外の `:`）・
/// Windows 予約デバイス名・末尾ドット/空白セグメントを一律拒否する。
fn is_safe_add_asset_path(raw: &str) -> bool {
    if raw.is_empty() || raw != raw.trim() || raw.chars().any(char::is_control) {
        return false;
    }
    let normalized = raw.replace('/', r"\");
    let bytes = normalized.as_bytes();
    // 絶対ドライブパス `[A-Za-z]:\` のみを許可（UNC `\\...`, `\\?\`, `\\.\`, 相対・ドライブ相対 `C:foo`, `\foo` を一律拒否）
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || bytes[2] != b'\\'
    {
        return false;
    }
    let rest = &normalized[3..];
    // ドライブ部以外の `:` (NTFS ADS) や Windows 禁止文字を拒否
    if rest.contains([':', '<', '>', '"', '|', '?', '*']) {
        return false;
    }
    // Path::components() は途中の `.` を省略するため、生セグメントでも `.` / `..` 等を明示拒否する
    let mut has_normal_segment = false;
    for seg in rest.trim_end_matches('\\').split('\\') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.ends_with(['.', ' '])
            || is_windows_reserved_device_name(seg)
        {
            return false;
        }
        has_normal_segment = true;
    }
    if !has_normal_segment {
        return false;
    }
    for comp in std::path::Path::new(&normalized).components() {
        match comp {
            std::path::Component::Prefix(prefix)
                if matches!(prefix.kind(), std::path::Prefix::Disk(_)) => {}
            std::path::Component::RootDir => {}
            std::path::Component::Normal(seg) => {
                let Some(name) = seg.to_str() else {
                    return false;
                };
                if name.is_empty()
                    || name.ends_with(['.', ' '])
                    || is_windows_reserved_device_name(name)
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn parse_as_add_asset(url: &Url) -> Option<AddAssetDeepLink> {
    let queries = url.query_pairs();

    let mut path = vec![];
    let mut booth_item_id = None;

    for (key, value) in queries {
        match key.to_ascii_lowercase().as_ref() {
            "path" | "dir" | "file" => {
                if !is_safe_add_asset_path(value.as_ref()) {
                    log::warn!("Rejected unsafe path in add-asset deep link");
                    continue;
                }
                let value = PathBuf::from(value.as_ref());
                path.push(value);
            }
            "id" | "boothid" | "boothitemid" => match value.parse::<u64>() {
                Ok(parsed_id) => booth_item_id = Some(parsed_id),
                Err(e) => {
                    log::error!(
                        "Unable to parse {} into booth item id: {}",
                        value.as_ref(),
                        e
                    );
                }
            },
            _ => {}
        }
    }

    if path.is_empty() {
        log::error!("Path is not specified in add-asset deep link");
        return None;
    }

    Some(AddAssetDeepLink::new(path, booth_item_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse() {
        let parsed = parse(&[
            "konoasset.exe".to_string(),
            "konoassets-plus://add-asset?path=C%3A%5CAssets%5Ctest1.txt&path=D%3A%2FAssets%2Ftest2.txt&boothItemId=123"
                .to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        assert!(matches!(parsed[0], DeepLinkAction::AddAsset(_)));

        let DeepLinkAction::AddAsset(info) = &parsed[0];

        let expected_path = vec![
            PathBuf::from(r"C:\Assets\test1.txt"),
            PathBuf::from("D:/Assets/test2.txt"),
        ];
        assert_eq!(info.path, expected_path);
        assert_eq!(info.booth_item_id, Some(123));
    }

    #[test]
    fn test_parse_rejects_unexpected_scheme() {
        let parsed = parse(&[
            "konoasset.exe".to_string(),
            "konoasset://add-asset?path=C%3A%5CAssets%5Ctest1.txt".to_string(),
            "https://add-asset?path=C%3A%5CAssets%5Ctest2.txt".to_string(),
            "file://add-asset?path=C%3A%5CAssets%5Ctest3.txt".to_string(),
            "KONOASSETS-PLUS://add-asset?path=C%3A%5CAssets%5Callowed.txt&boothItemId=42"
                .to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        let DeepLinkAction::AddAsset(info) = &parsed[0];
        assert_eq!(info.path, vec![PathBuf::from(r"C:\Assets\allowed.txt")]);
        assert_eq!(info.booth_item_id, Some(42));
    }

    #[test]
    fn test_parse_rejects_unc_and_parent_traversal() {
        let parsed = parse(&[
            "konoasset.exe".to_string(),
            "konoassets-plus://add-asset?path=%5C%5Cattacker%5Cshare%5Ca.zip".to_string(),
            "konoassets-plus://add-asset?path=%2F%2Fattacker%2Fshare%2Fb.zip".to_string(),
            "konoassets-plus://add-asset?path=%5C%2Fattacker%5Cshare%5Cc.zip".to_string(),
            "konoassets-plus://add-asset?path=%2F%5Cattacker%5Cshare%5Cd.zip".to_string(),
            "konoassets-plus://add-asset?path=C%3A%5CAssets%5C..%5Cescape.zip".to_string(),
            "konoassets-plus://add-asset?path=C%3A%5CAssets%5Cfoo%00bar.zip".to_string(),
            "konoassets-plus://add-asset?path=%5C%5Cattacker%5Cshare%5Cbad.zip&path=C%3A%5CAssets%5Csafe.zip"
                .to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        let DeepLinkAction::AddAsset(info) = &parsed[0];
        assert_eq!(info.path, vec![PathBuf::from(r"C:\Assets\safe.zip")]);
    }

    #[test]
    fn test_parse_rejects_relative_ads_reserved_devices_and_control_chars() {
        for unsafe_path in [
            "",
            "   ",
            "./relative.zip",
            "relative.zip",
            r"sub\relative.zip",
            r"\root-relative.zip",
            "C:drive-relative.zip",
            r"C:sub\drive-relative.zip",
            r"C:\",
            r"\\?\C:\Assets\a.zip",
            r"\\.\C:\Assets\a.zip",
            r"C:\Assets\a.zip:Zone.Identifier",
            r"C:\Assets\a.zip::$DATA",
            r"C:\dir:stream\a.zip",
            r"C:\Assets\CON",
            r"C:\Assets\nul.txt",
            r"C:\Assets\AUX.zip",
            r"C:\Assets\PRN",
            r"C:\Assets\COM1",
            r"C:\Assets\LPT9.tar",
            r"C:\CON\file.zip",
            r"C:\Assets\trailing.",
            r"C:\Assets\trailing ",
            r"C:\dir.\file.zip",
            "C:\\Assets\\bad\nline.zip",
            "C:\\Assets\\bad\x07bell.zip",
            " C:\\Assets\\padded.zip",
            "C:\\Assets\\padded.zip ",
            r"C:\Assets\.\curdir.zip",
        ] {
            assert!(
                !is_safe_add_asset_path(unsafe_path),
                "expected unsafe deep-link path to be rejected: {unsafe_path:?}"
            );
        }

        for safe_path in [
            r"C:\Assets\sample.zip",
            "D:/Assets/folder/avatar.unitypackage",
            r"E:\VRChat\com10\item.zip",
            r"C:\Users\demo\日本語ファイル.zip",
        ] {
            assert!(
                is_safe_add_asset_path(safe_path),
                "expected valid absolute path to be accepted: {safe_path:?}"
            );
        }
    }
}
