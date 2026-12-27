use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

pub(super) const DASHBOARD_CODE_TTL: Duration = Duration::from_secs(30);
const DASHBOARD_SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const MAX_DASHBOARD_CODES: usize = 16;
const MAX_DASHBOARD_SESSIONS: usize = 32;
pub(super) use crate::config::secrets::DASHBOARD_SESSION_PREFIX;

fn generate_hex_secret() -> anyhow::Result<String> {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).map_err(|e| anyhow::anyhow!("RNG error: {e}"))?;
    let mut out = String::with_capacity(64);
    for b in buf {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

#[derive(Default)]
pub(super) struct DashboardSessions {
    codes: HashMap<String, Instant>,
    sessions: HashMap<String, Instant>,
}

impl DashboardSessions {
    fn prune(&mut self, now: Instant) {
        self.codes.retain(|_, exp| *exp > now);
        self.sessions.retain(|_, exp| *exp > now);
    }

    pub(super) fn issue_code(&mut self) -> anyhow::Result<String> {
        let now = Instant::now();
        self.prune(now);
        while self.codes.len() >= MAX_DASHBOARD_CODES {
            if let Some(oldest) = self
                .codes
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                self.codes.remove(&oldest);
            } else {
                break;
            }
        }
        let code = generate_hex_secret()?;
        self.codes.insert(code.clone(), now + DASHBOARD_CODE_TTL);
        Ok(code)
    }

    pub(super) fn exchange_code(&mut self, supplied: &str) -> anyhow::Result<Option<String>> {
        let supplied = supplied.trim();
        if supplied.is_empty() {
            return Ok(None);
        }
        let now = Instant::now();
        self.prune(now);
        let mut matched: Option<String> = None;
        for k in self.codes.keys() {
            if bool::from(k.as_bytes().ct_eq(supplied.as_bytes())) {
                matched = Some(k.clone());
            }
        }
        let Some(key) = matched else {
            return Ok(None);
        };
        self.codes.remove(&key);
        while self.sessions.len() >= MAX_DASHBOARD_SESSIONS {
            if let Some(oldest) = self
                .sessions
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                self.sessions.remove(&oldest);
            } else {
                break;
            }
        }
        let session = format!("{DASHBOARD_SESSION_PREFIX}{}", generate_hex_secret()?);
        self.sessions
            .insert(session.clone(), now + DASHBOARD_SESSION_TTL);
        Ok(Some(session))
    }

    pub(super) fn is_valid_session(&mut self, supplied: &str) -> bool {
        if !supplied.starts_with(DASHBOARD_SESSION_PREFIX) {
            return false;
        }
        let now = Instant::now();
        self.prune(now);
        let mut found = false;
        for k in self.sessions.keys() {
            if bool::from(k.as_bytes().ct_eq(supplied.as_bytes())) {
                found = true;
            }
        }
        found
    }

    pub(super) fn clear(&mut self) {
        self.codes.clear();
        self.sessions.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_or_evicted_credentials_are_not_accepted() {
        let mut store = DashboardSessions::default();
        let code = store.issue_code().unwrap();
        store.codes.insert(code.clone(), Instant::now());
        assert!(store.exchange_code(&code).unwrap().is_none());

        let mut first = String::new();
        for i in 0..=MAX_DASHBOARD_SESSIONS {
            let code = store.issue_code().unwrap();
            let token = store.exchange_code(&code).unwrap().unwrap();
            assert!(store.is_valid_session(&token));
            if i == 0 {
                first = token;
                store
                    .sessions
                    .insert(first.clone(), Instant::now() + Duration::from_secs(60));
            }
        }
        assert_eq!(store.sessions.len(), MAX_DASHBOARD_SESSIONS);
        assert!(!store.is_valid_session(&first));

        let token = store.sessions.keys().next().unwrap().clone();
        store.sessions.insert(token.clone(), Instant::now());
        assert!(!store.is_valid_session(&token));
        for _ in 0..=MAX_DASHBOARD_CODES {
            store.issue_code().unwrap();
        }
        assert_eq!(store.codes.len(), MAX_DASHBOARD_CODES);
        store.clear();
        assert!(store.sessions.is_empty() && store.codes.is_empty());
    }
}
