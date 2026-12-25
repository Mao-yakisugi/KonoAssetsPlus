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

fn is_safe_add_asset_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return false;
    }
    let normalized = trimmed.replace('/', r"\");
    // 混在スラッシュ (\/, /\) を含む UNC / デバイスパス (\\server, \\?\, \\.\) を一律拒否する
    if normalized.starts_with(r"\\") {
        return false;
    }
    !std::path::Path::new(&normalized)
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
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
            "konoassets-plus://add-asset?path=.%2Ftest1.txt&path=.%2Ftest2.txt&boothItemId=123"
                .to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        assert!(matches!(parsed[0], DeepLinkAction::AddAsset(_)));

        let DeepLinkAction::AddAsset(info) = &parsed[0];

        let expected_path = vec![PathBuf::from("./test1.txt"), PathBuf::from("./test2.txt")];
        assert_eq!(info.path, expected_path);
        assert_eq!(info.booth_item_id, Some(123));
    }

    #[test]
    fn test_parse_rejects_unexpected_scheme() {
        let parsed = parse(&[
            "konoasset.exe".to_string(),
            "konoasset://add-asset?path=.%2Ftest1.txt".to_string(),
            "https://add-asset?path=.%2Ftest2.txt".to_string(),
            "file://add-asset?path=.%2Ftest3.txt".to_string(),
            "KONOASSETS-PLUS://add-asset?path=.%2Fallowed.txt&boothItemId=42".to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        let DeepLinkAction::AddAsset(info) = &parsed[0];
        assert_eq!(info.path, vec![PathBuf::from("./allowed.txt")]);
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
            "konoassets-plus://add-asset?path=..%2Fescape.zip".to_string(),
            "konoassets-plus://add-asset?path=foo%00bar.zip".to_string(),
            "konoassets-plus://add-asset?path=%5C%5Cattacker%5Cshare%5Cbad.zip&path=.%2Fsafe.zip"
                .to_string(),
        ]);

        assert_eq!(parsed.len(), 1);
        let DeepLinkAction::AddAsset(info) = &parsed[0];
        assert_eq!(info.path, vec![PathBuf::from("./safe.zip")]);
    }
}
