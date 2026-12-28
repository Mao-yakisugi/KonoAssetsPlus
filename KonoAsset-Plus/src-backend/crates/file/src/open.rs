use std::path::Path;

pub fn open_in_file_manager<P>(path: P) -> Result<(), String>
where
    P: AsRef<Path>,
{
    let path = path.as_ref();

    if !path.exists() {
        return Err("File or directory does not exist".into());
    }

    let result = if path.is_dir() {
        opener::open(path)
    } else {
        opener::reveal(path)
    };

    result.map_err(|e| e.to_string())
}

pub(crate) fn validate_https_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return Err("Only https:// URLs are allowed".into());
    }
    if trimmed.len() <= "https://".len()
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\0')
    {
        return Err("Invalid external URL".into());
    }
    Ok(trimmed)
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let valid = validate_https_url(url)?;
    opener::open_browser(valid).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::validate_https_url;

    #[test]
    fn validates_only_clean_https_urls() {
        assert_eq!(
            validate_https_url("https://booth.pm/ja/items/123456"),
            Ok("https://booth.pm/ja/items/123456")
        );
        assert!(validate_https_url("http://booth.pm/ja/items/123456").is_err());
        assert!(validate_https_url("javascript:alert(1)").is_err());
        assert!(validate_https_url("file:///C:/Windows/calc.exe").is_err());
        assert!(validate_https_url("https://booth.pm/ja/items/123 456").is_err());
        assert!(validate_https_url("https://").is_err());
    }
}
