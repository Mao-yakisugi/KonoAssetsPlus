use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use file::DeleteOnDrop;
use reqwest::Client;

use crate::{PximgResolveError, PximgResolverValidationError};

use super::client::get_pximg_client;

const MAX_PXIMG_BYTES: usize = 30 * 1024 * 1024;

type ImageUrl = String;
type Filename = String;

pub struct PximgResolver {
    client: reqwest::Client,
    images_dir: PathBuf,
    file_map: HashMap<ImageUrl, Filename>,
}

impl PximgResolver {
    pub fn new<P, S>(images_dir: P, version: S) -> Self
    where
        P: AsRef<Path>,
        S: AsRef<str>,
    {
        Self {
            client: get_pximg_client(version).expect("Failed to create reqwest client"),
            images_dir: images_dir.as_ref().to_path_buf(),
            file_map: HashMap::new(),
        }
    }

    pub fn change_images_dir<P>(&mut self, images_dir: P)
    where
        P: AsRef<Path>,
    {
        self.images_dir = images_dir.as_ref().to_path_buf();
        self.file_map.clear();
    }

    pub async fn resolve(&mut self, url: &str) -> Result<String, PximgResolveError> {
        if let Some(filename) = self.file_map.get(url) {
            if self.images_dir.join(filename).is_file() {
                return Ok(filename.clone());
            }
            self.file_map.remove(url);
        }

        log::info!("Resolving image from URL: {}", url);

        let bytes = fetch_image(&self.client, url).await?;
        self.encode_and_save_image(&bytes, url.to_string()).await
    }

    async fn encode_and_save_image(
        &mut self,
        bytes: &[u8],
        string_url: String,
    ) -> Result<String, PximgResolveError> {
        let filename = format!("temp_{}.jpg", uuid::Uuid::new_v4());
        let original_path = self.images_dir.join(&filename);

        // 元のファイルはリサイズが終わったら自動で削除する
        let _cleanup = DeleteOnDrop::new(original_path.clone());

        {
            if let Some(parent) = original_path.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }

            let mut file = std::fs::File::create(&original_path)?;
            file.write_all(bytes)?;
            file.flush()?;
        }

        log::info!("Resolved and saved image to {}", original_path.display());

        let resized_filename = format!("temp_{}.jpg", uuid::Uuid::new_v4());
        let resized_path = self.images_dir.join(&resized_filename);

        file::resize_and_encode_with_jpeg(&original_path, &resized_path)?;

        self.file_map.insert(string_url, resized_filename.clone());
        Ok(resized_filename)
    }
}

async fn fetch_image(client: &Client, url: &str) -> Result<Vec<u8>, PximgResolveError> {
    validate_url(url)?;

    let mut response = client.get(url).send().await?.error_for_status()?;
    validate_url(response.url().as_str())?;
    if let Some(len) = response.content_length()
        && len as usize > MAX_PXIMG_BYTES
    {
        return Err(PximgResolveError::IoError(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("Image exceeds maximum size of {MAX_PXIMG_BYTES} bytes"),
        )));
    }
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if buf.len().saturating_add(chunk.len()) > MAX_PXIMG_BYTES {
            return Err(PximgResolveError::IoError(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("Image exceeds maximum size of {MAX_PXIMG_BYTES} bytes"),
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

fn validate_url(url: &str) -> Result<(), PximgResolverValidationError> {
    let url = url
        .parse::<reqwest::Url>()
        .map_err(|e| PximgResolverValidationError::ParseError(e.to_string()))?;

    if url.scheme() != "https" {
        return Err(PximgResolverValidationError::InvalidScheme(
            url.scheme().to_string(),
        ));
    }

    let domain = url.domain();
    if domain != Some("booth.pximg.net") {
        return Err(PximgResolverValidationError::InvalidDomain(format!(
            "{:?}",
            domain
        )));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_encode_and_save_image() {
        let temp_dir = PathBuf::from("test/temp/pximg-encode-test/");

        if std::fs::exists(&temp_dir).unwrap() {
            std::fs::remove_dir_all(&temp_dir).unwrap();
        }
        std::fs::create_dir_all(&temp_dir).unwrap();

        let mut resolver = PximgResolver::new(temp_dir.clone(), "0.0.0+cargo-test");

        let bytes = include_bytes!("../../../test/images/thumbnail.jpg");
        let string_url = "https://dummy.konoasset.dev/dummy-path.jpg";

        let filename = resolver
            .encode_and_save_image(bytes, string_url.into())
            .await
            .unwrap();

        let encoded_image_path = temp_dir.join(&filename);

        // エンコードしたファイルがあることを確認
        assert!(std::fs::exists(&encoded_image_path).unwrap());
        // オリジナルファイルが削除されていることを確認
        assert_eq!(std::fs::read_dir(&temp_dir).unwrap().count(), 1);

        let file_size = encoded_image_path.metadata().unwrap().len();
        let size_100kb = 1024 * 100;

        // サイズが 0KB より大きく、100KB 未満であることを確認
        assert!(file_size > 0);
        assert!(file_size < size_100kb);
    }

    #[tokio::test]
    async fn test_encode_and_save_invalid_image() {
        let temp_dir = PathBuf::from("test/temp/pximg-invalid-encode-test/");

        if std::fs::exists(&temp_dir).unwrap() {
            std::fs::remove_dir_all(&temp_dir).unwrap();
        }
        std::fs::create_dir_all(&temp_dir).unwrap();

        let mut resolver = PximgResolver::new(temp_dir.clone(), "0.0.0+cargo-test");

        let bytes = b"";
        let string_url = "https://dummy.konoasset.dev/dummy-path.jpg";

        let result = resolver
            .encode_and_save_image(bytes, string_url.into())
            .await;

        assert!(matches!(result, Err(PximgResolveError::EncodeError(_))));
    }

    #[tokio::test]
    async fn test_change_images_dir_clears_cache() {
        let dir1 = PathBuf::from("test/temp/pximg-dir-switch-1/");
        let dir2 = PathBuf::from("test/temp/pximg-dir-switch-2/");
        for d in [&dir1, &dir2] {
            if std::fs::exists(d).unwrap() {
                std::fs::remove_dir_all(d).unwrap();
            }
            std::fs::create_dir_all(d).unwrap();
        }
        let mut resolver = PximgResolver::new(dir1.clone(), "0.0.0+cargo-test");
        let bytes = include_bytes!("../../../test/images/thumbnail.jpg");
        let url = "https://booth.pximg.net/dummy-switch.jpg";
        let _ = resolver.encode_and_save_image(bytes, url.into()).await.unwrap();
        assert!(resolver.file_map.contains_key(url));
        resolver.change_images_dir(dir2.clone());
        assert!(!resolver.file_map.contains_key(url));
    }

    #[test]
    fn test_validate_url() {
        // 適切
        assert!(validate_url("https://booth.pximg.net/dummy-path.jpg").is_ok());
        assert!(validate_url("https://booth.pximg.net/path1/path2/something.png").is_ok());

        // ドメインが不適
        assert!(matches!(
            validate_url("https://dummy.konoasset.dev/dummy-path.jpg"),
            Err(PximgResolverValidationError::InvalidDomain(_))
        ));
        assert!(matches!(
            validate_url("https://i.pximg.net/dummy-path.jpg"),
            Err(PximgResolverValidationError::InvalidDomain(_))
        ));
        assert!(matches!(
            validate_url("https://pximg.net/path1/path2/dummy-path.png"),
            Err(PximgResolverValidationError::InvalidDomain(_))
        ));

        // プロトコルが不適
        assert!(matches!(
            validate_url("http://booth.pximg.net/dummy-path.jpg"),
            Err(PximgResolverValidationError::InvalidScheme(_))
        ));
        assert!(matches!(
            validate_url("ftp://booth.pximg.net/dummy-path.jpg"),
            Err(PximgResolverValidationError::InvalidScheme(_))
        ));
        assert!(matches!(
            validate_url("file://dummy.konoasset.dev/dummy-path.jpg"),
            Err(PximgResolverValidationError::InvalidScheme(_))
        ));
    }
}
