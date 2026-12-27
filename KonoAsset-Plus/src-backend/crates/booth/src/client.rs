use std::time::Duration;

pub fn get_reqwest_client<S: AsRef<str>>(version: S) -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .user_agent(format!("KonoAsset/{}", version.as_ref()))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
}

/// 画像取得専用クライアント（リダイレクト先も `https://booth.pximg.net` に限定・最大 5 ホップ）
pub fn get_pximg_client<S: AsRef<str>>(version: S) -> Result<reqwest::Client, reqwest::Error> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        let url = attempt.url();
        if url.scheme() != "https" || url.domain() != Some("booth.pximg.net") {
            return attempt.error("redirect to disallowed host");
        }
        attempt.follow()
    });
    reqwest::Client::builder()
        .user_agent(format!("KonoAsset/{}", version.as_ref()))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .redirect(policy)
        .build()
}
