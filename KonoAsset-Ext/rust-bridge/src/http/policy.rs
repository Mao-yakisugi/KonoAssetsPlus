#[path = "../../../../shared/bridge_security/config_keys.rs"]
mod config_keys;

use axum::http::{HeaderMap, Method, StatusCode, header, request::Parts, uri::Authority};
use serde_json::Value;
use subtle::ConstantTimeEq;

use super::{
    TOKEN,
    routes::{Access, Resolution, Route},
    sessions::{DASHBOARD_COOKIE_TTL_SECS, DashboardSessions, ExchangeResult},
};
use sha2::{Digest, Sha256};

pub(super) const DASHBOARD_COOKIE_NAME: &str = "kap_dash_session";
const DASHBOARD_COOKIE_PREFIX: &str = "kap_dash_v2_";

fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        key_block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut o_key_pad = [0x5cu8; BLOCK_SIZE];
    let mut i_key_pad = [0x36u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        o_key_pad[i] ^= key_block[i];
        i_key_pad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_key_pad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_key_pad);
    outer.update(inner_hash);
    let digest = outer.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

type Denial = (StatusCode, &'static str);
const ORIGIN_DENIED: Denial = (StatusCode::FORBIDDEN, "Origin not allowed");
const TOKEN_DENIED: Denial = (
    StatusCode::UNAUTHORIZED,
    "Invalid or missing X-KonoAsset-Token",
);

pub(super) struct Policy {
    port: u16,
    clients: Vec<&'static str>,
    origins: Vec<String>,
    extra: std::sync::RwLock<Vec<String>>,
    allowed_extensions: std::sync::RwLock<Vec<String>>,
    test_mode: bool,
    pub(super) frame_policy: String,
    token: std::sync::RwLock<String>,
    require_token: std::sync::atomic::AtomicBool,
    dashboard_sessions: std::sync::Mutex<DashboardSessions>,
}

impl Policy {
    pub(super) fn new(config: &Value, port: u16, dev: bool) -> Self {
        let test_mode = crate::config::is_test_port(config);
        let mut clients = Vec::new();
        let origins = vec![
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ];
        if !test_mode {
            clients.extend([
                "tauri://localhost",
                "http://tauri.localhost",
                "https://tauri.localhost",
            ]);
            if dev {
                clients.push("http://localhost:1420");
            }
        }
        let frame_policy = std::iter::once("frame-ancestors 'self'")
            .chain(clients.iter().copied())
            .collect::<Vec<_>>()
            .join(" ");
        Self {
            port,
            clients,
            origins,
            extra: std::sync::RwLock::new(Self::extra_origins(config)),
            allowed_extensions: std::sync::RwLock::new(Self::extension_origins(config)),
            test_mode,
            frame_policy,
            token: std::sync::RwLock::new(
                config["api_token"].as_str().unwrap_or_default().to_owned(),
            ),
            require_token: std::sync::atomic::AtomicBool::new(
                config["require_auth_token"].as_bool().unwrap_or(true),
            ),
            dashboard_sessions: std::sync::Mutex::new(DashboardSessions::default()),
        }
    }

    #[cfg(test)]
    pub(super) fn current_token(&self) -> String {
        self.token.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(super) fn requires_token(&self) -> bool {
        // 通常ポートでは設定ファイルや設定再読込による認証の無効化を許可しない。
        !self.test_mode
            || self
                .require_token
                .load(std::sync::atomic::Ordering::Acquire)
    }

    pub(super) fn sync_from_config(&self, config: &Value) {
        *self.extra.write().unwrap_or_else(|e| e.into_inner()) = Self::extra_origins(config);
        *self
            .allowed_extensions
            .write()
            .unwrap_or_else(|e| e.into_inner()) = Self::extension_origins(config);
        if let Some(next_token) = config["api_token"].as_str() {
            let mut guard = self.token.write().unwrap_or_else(|e| e.into_inner());
            if *guard != next_token {
                *guard = next_token.to_owned();
                self.dashboard_sessions
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clear();
            }
        }
        if let Some(req) = config["require_auth_token"].as_bool() {
            self.require_token
                .store(req, std::sync::atomic::Ordering::Release);
        }
    }

    fn extra_origins(config: &Value) -> Vec<String> {
        config["allowed_origins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|s| !s.starts_with("chrome-extension://") && !s.starts_with("moz-extension://"))
            .filter(|s| crate::config::validate_allowed_origin(s).is_ok())
            .map(str::to_owned)
            .collect()
    }

    fn extension_origins(config: &Value) -> Vec<String> {
        let mut out = Vec::new();
        // 公式ブラウザ拡張（manifest.json の公開鍵による固定 ID）は既定で許可する。
        for official in [
            format!("chrome-extension://{}", config_keys::OFFICIAL_EXTENSION_ID),
            format!("moz-extension://{}", config_keys::OFFICIAL_EXTENSION_ID),
        ] {
            if !out.contains(&official) {
                out.push(official);
            }
        }
        for id in config["allowed_extension_ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if id.starts_with("chrome-extension://") || id.starts_with("moz-extension://") {
                if crate::config::validate_allowed_origin(id).is_ok() {
                    out.push(id.to_owned());
                }
            } else {
                let chrome = format!("chrome-extension://{id}");
                if crate::config::validate_allowed_origin(&chrome).is_ok() {
                    out.push(chrome);
                }
                let moz = format!("moz-extension://{id}");
                if crate::config::validate_allowed_origin(&moz).is_ok() {
                    out.push(moz);
                }
            }
        }
        for o in config["allowed_origins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|s| s.starts_with("chrome-extension://") || s.starts_with("moz-extension://"))
            .filter(|s| crate::config::validate_allowed_origin(s).is_ok())
        {
            out.push(o.to_owned());
        }
        out
    }

    pub(super) fn is_official_extension_origin(&self, origin: &str) -> bool {
        origin == format!("chrome-extension://{}", config_keys::OFFICIAL_EXTENSION_ID)
            || origin == format!("moz-extension://{}", config_keys::OFFICIAL_EXTENSION_ID)
    }

    pub(super) fn is_allowed_extension_origin(&self, origin: &str) -> bool {
        (origin.starts_with("chrome-extension://") || origin.starts_with("moz-extension://"))
            && self
                .allowed_extensions
                .read()
                .is_ok_and(|list| list.iter().any(|o| o == origin))
    }

    pub(super) fn has_valid_master_token(&self, headers: &HeaderMap) -> bool {
        let token = self.token.read().unwrap_or_else(|e| e.into_inner());
        if token.is_empty() {
            return false;
        }
        let supplied = single(headers, TOKEN).unwrap_or_default();
        bool::from(supplied.as_bytes().ct_eq(token.as_bytes()))
    }

    pub(super) fn issue_persistent_dashboard_cookie(&self) -> anyhow::Result<Option<String>> {
        let token = self.token.read().unwrap_or_else(|e| e.into_inner());
        if token.is_empty() {
            return Ok(None);
        }
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce).map_err(|e| anyhow::anyhow!("RNG error: {e}"))?;
        let mut nonce_hex = String::with_capacity(32);
        for b in nonce {
            use std::fmt::Write as _;
            let _ = write!(&mut nonce_hex, "{b:02x}");
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let exp = now.saturating_add(DASHBOARD_COOKIE_TTL_SECS);
        let msg = format!("konoasset-dash-cookie-v2:{exp}:{nonce_hex}");
        let sig = hmac_sha256_hex(token.as_bytes(), msg.as_bytes());
        Ok(Some(format!("{DASHBOARD_COOKIE_PREFIX}{exp}_{nonce_hex}_{sig}")))
    }

    fn verify_persistent_dashboard_cookie(&self, raw: &str) -> bool {
        let Some(rest) = raw.strip_prefix(DASHBOARD_COOKIE_PREFIX) else {
            return false;
        };
        let mut parts = rest.split('_');
        let (Some(exp_str), Some(nonce_hex), Some(sig_hex), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return false;
        };
        if nonce_hex.len() != 32
            || !nonce_hex.bytes().all(|b| b.is_ascii_hexdigit())
            || sig_hex.len() != 64
            || !sig_hex.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return false;
        }
        let Ok(exp) = exp_str.parse::<u64>() else {
            return false;
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        if exp <= now {
            return false;
        }
        let token = self.token.read().unwrap_or_else(|e| e.into_inner());
        if token.is_empty() {
            return false;
        }
        let msg = format!("konoasset-dash-cookie-v2:{exp}:{nonce_hex}");
        let expected = hmac_sha256_hex(token.as_bytes(), msg.as_bytes());
        bool::from(sig_hex.as_bytes().ct_eq(expected.as_bytes()))
    }

    fn extract_dashboard_cookie<'a>(&self, headers: &'a HeaderMap) -> Option<&'a str> {
        for value in headers.get_all(header::COOKIE).iter() {
            let Ok(text) = value.to_str() else {
                continue;
            };
            for pair in text.split(';') {
                let Some((k, v)) = pair.trim().split_once('=') else {
                    continue;
                };
                if k.trim() == DASHBOARD_COOKIE_NAME {
                    let trimmed = v.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed);
                    }
                }
            }
        }
        None
    }

    pub(super) fn has_valid_dashboard_session(&self, headers: &HeaderMap) -> bool {
        let supplied = single(headers, TOKEN).unwrap_or_default();
        if !supplied.is_empty()
            && self
                .dashboard_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_valid_session(supplied)
        {
            return true;
        }
        if let Some(cookie_val) = self.extract_dashboard_cookie(headers) {
            if self.verify_persistent_dashboard_cookie(cookie_val) {
                return true;
            }
            if self
                .dashboard_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_valid_session(cookie_val)
            {
                return true;
            }
        }
        false
    }

    pub(super) fn open_extension_pairing_window(&self) {
        self.dashboard_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .open_extension_pairing();
    }

    pub(super) fn claim_extension_pairing_token(&self) -> Option<String> {
        let claimed = self
            .dashboard_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .claim_extension_pairing();
        if !claimed {
            return None;
        }
        let token = self.token.read().unwrap_or_else(|e| e.into_inner()).clone();
        (!token.is_empty()).then_some(token)
    }

    pub(super) fn health_challenge_proof(&self, challenge: &str) -> Option<String> {
        let token = self.token.read().unwrap_or_else(|e| e.into_inner());
        if token.is_empty() {
            return None;
        }
        let msg = format!("konoasset-bridge-health-v1:{challenge}:{}", self.port);
        Some(hmac_sha256_hex(token.as_bytes(), msg.as_bytes()))
    }

    pub(super) fn issue_dashboard_code(&self) -> anyhow::Result<String> {
        self.dashboard_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .issue_code()
    }

    pub(super) fn exchange_dashboard_code(&self, code: &str) -> anyhow::Result<ExchangeResult> {
        self.dashboard_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .exchange_code(code)
    }

    pub(super) fn is_local_admin_origin(&self, origin: &str) -> bool {
        self.clients.contains(&origin) || self.origins.iter().any(|o| o == origin)
    }

    pub(super) fn allows(&self, origin: &str) -> bool {
        !matches!(origin, "" | "null")
            && (self.is_local_admin_origin(origin)
                || (!self.test_mode
                    && self
                        .extra
                        .read()
                        .is_ok_and(|list| list.iter().any(|o| o == origin))))
    }

    #[cfg(test)]
    pub(super) fn allows_with_headers(
        &self,
        origin: &str,
        method: &Method,
        path: &str,
        headers: &HeaderMap,
    ) -> bool {
        Self::validate_and_normalize_path(path).is_ok_and(|path| {
            self.cors_allowed(
                origin,
                method,
                super::routes::resolve(method, &path, headers),
                headers,
            )
        })
    }

    pub(super) fn cors_allowed(
        &self,
        origin: &str,
        method: &Method,
        resolution: Resolution,
        headers: &HeaderMap,
    ) -> bool {
        let Resolution::Known(route) = resolution else {
            return false;
        };
        if matches!(route.access, Access::Admin | Access::Exchange) {
            return self.is_local_admin_origin(origin);
        }
        if route.access == Access::ExtensionPair {
            return !self.test_mode && self.is_official_extension_origin(origin);
        }
        self.allows(origin)
            || (!self.test_mode
                && self.is_allowed_extension_origin(origin)
                && (method == Method::OPTIONS
                    || route.access == Access::Health
                    || self.has_valid_master_token(headers)))
    }

    #[cfg(test)]
    pub(super) fn authorize(&self, parts: &Parts, origin: &str) -> Result<(), Denial> {
        let normalized = Self::validate_and_normalize_path(parts.uri.path())
            .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request path"))?;
        let resolution = super::routes::resolve(&parts.method, &normalized, &parts.headers);
        self.authorize_normalized(parts, origin, resolution)
            .map(|_| ())
    }

    pub(super) fn authorize_normalized(
        &self,
        parts: &Parts,
        origin: &str,
        resolution: Resolution,
    ) -> Result<&'static Route, Denial> {
        let headers = &parts.headers;
        if !valid_host(headers, self.port) {
            return Err((StatusCode::FORBIDDEN, "Invalid Host header"));
        }
        let local = origin.is_empty() || self.is_local_admin_origin(origin);
        let extension = !self.test_mode && self.is_allowed_extension_origin(origin);
        let allowed = local || extension || self.allows(origin);
        let route = match resolution {
            Resolution::Known(route) => route,
            Resolution::Disabled => {
                return Err((
                    StatusCode::FORBIDDEN,
                    "Session endpoint disabled; use Tauri IPC",
                ));
            }
            // 未定義の外部経路は実行に渡さず、Bearer 検査と監査を経てから 404 を返す。
            Resolution::UnknownExternal if allowed => {
                return Err((StatusCode::NOT_FOUND, "Unknown external endpoint"));
            }
            Resolution::UnknownExternal => return Err(ORIGIN_DENIED),
            Resolution::Unknown if !local => return Err(ORIGIN_DENIED),
            Resolution::Unknown if !self.has_valid_master_token(headers) => {
                return Err(TOKEN_DENIED);
            }
            Resolution::Unknown => return Err((StatusCode::NOT_FOUND, "Unknown endpoint")),
        };
        if matches!(route.access, Access::Admin | Access::Exchange) && !local {
            return Err((StatusCode::FORBIDDEN, "Origin not allowed for local action"));
        }
        if route.access == Access::ExtensionPair {
            if self.test_mode || !self.is_official_extension_origin(origin) {
                return Err(ORIGIN_DENIED);
            }
            return Ok(route);
        }
        if parts.method == Method::OPTIONS {
            return allowed.then_some(route).ok_or(ORIGIN_DENIED);
        }
        match route.access {
            Access::Dashboard => {
                self.check_navigation(headers, origin)?;
                return Ok(route);
            }
            Access::Public => return Ok(route),
            _ if !allowed => return Err(ORIGIN_DENIED),
            // Bearer は ReadSnapshot と実行直前の検査に委ねる。交換コードは使い切り。
            Access::Health | Access::Exchange | Access::ExtensionPair | Access::Bearer => {
                return Ok(route);
            }
            Access::Read if !self.requires_token() && !extension => return Ok(route),
            Access::Read | Access::Write | Access::Admin => (),
        }
        if self.has_valid_master_token(headers) {
            return Ok(route);
        }
        if extension
            || route.target == super::routes::Target::ExtensionIssueCode
            || !self.has_valid_dashboard_session(headers)
        {
            return Err(TOKEN_DENIED);
        }
        if route.access == Access::Admin {
            return Err((
                StatusCode::FORBIDDEN,
                "Dashboard session scope cannot access privileged admin endpoint",
            ));
        }
        Ok(route)
    }

    fn check_navigation(&self, headers: &HeaderMap, origin: &str) -> Result<(), Denial> {
        if !origin.is_empty() && !self.allows(origin) {
            return Err(ORIGIN_DENIED);
        }
        if headers.contains_key("sec-fetch-site")
            && single(headers, "sec-fetch-site")
                .is_none_or(|site| site.eq_ignore_ascii_case("cross-site"))
        {
            return Err((StatusCode::FORBIDDEN, "Cross-site dashboard fetch denied"));
        }
        if headers.contains_key("sec-fetch-dest")
            && single(headers, "sec-fetch-dest").is_none_or(|dest| {
                !dest.eq_ignore_ascii_case("document") && !dest.eq_ignore_ascii_case("iframe")
            })
        {
            return Err((
                StatusCode::FORBIDDEN,
                "Dashboard requires document or iframe navigation",
            ));
        }
        Ok(())
    }

    pub(super) fn check_config(&self, headers: &HeaderMap, body: &Value) -> Result<(), Denial> {
        if !body.as_object().is_some_and(|obj| {
            obj.keys()
                .any(|k| k != "libraryId" && !config_keys::USER_CONFIG_KEYS.contains(&k.as_str()))
        }) {
            return Ok(());
        }
        let origin = request_origin(headers);
        if !origin.is_empty() && !self.is_local_admin_origin(origin) {
            return Err((
                StatusCode::FORBIDDEN,
                "Origin not allowed to modify security configuration",
            ));
        }
        if !self.has_valid_master_token(headers) {
            return Err(if self.has_valid_dashboard_session(headers) {
                (
                    StatusCode::FORBIDDEN,
                    "Dashboard session scope cannot modify security configuration",
                )
            } else {
                TOKEN_DENIED
            });
        }
        Ok(())
    }
}

pub(super) fn request_origin(headers: &HeaderMap) -> &str {
    if headers.contains_key(header::ORIGIN) {
        single(headers, "origin")
            .filter(|v| !v.is_empty())
            .unwrap_or("null")
    } else {
        ""
    }
}

pub(crate) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?.trim();
    values.next().is_none().then_some(first)
}

fn valid_host(headers: &HeaderMap, expected_port: u16) -> bool {
    if !headers.contains_key(header::HOST) {
        return false;
    }
    let Some(host) = single(headers, "host") else {
        return false;
    };
    let Ok(authority) = host.parse::<Authority>() else {
        return false;
    };
    if host.contains('@') {
        return false;
    }
    if !matches!(
        authority.host().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "[::1]"
    ) {
        return false;
    }
    match authority.port_u16() {
        Some(port) => port == expected_port,
        None => expected_port == 80,
    }
}
