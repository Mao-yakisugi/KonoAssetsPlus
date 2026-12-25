use super::definitions::ChangelogVersion;
// Cargo.lock の変更を避け --locked を維持するため依存参照のみ保持（外部通信は行わない）
use reqwest as _;

pub async fn fetch_and_parse_changelog<S: AsRef<str>>(
    _version: S,
) -> Result<Vec<ChangelogVersion>, String> {
    Err("Upstream changelog fetch is disabled in KonoAsset+Plus".to_string())
}

#[cfg(test)]
pub(crate) async fn parse_changelog<S>(text: S) -> Result<Vec<ChangelogVersion>, String>
where
    S: AsRef<str>,
{
    let changelog = serde_json::from_str(text.as_ref())
        .map_err(|e| format!("Failed to parse changelog: {}", e))?;

    Ok(changelog)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_changelog_json() {
        let text_changelog = include_str!("../../../../changelog.json");
        parse_changelog(text_changelog).await.unwrap();
    }
}
