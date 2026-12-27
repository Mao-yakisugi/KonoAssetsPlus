use std::{
    collections::{HashMap, VecDeque},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

pub(super) const DASHBOARD_CODE_TTL: Duration = Duration::from_secs(30);
const DASHBOARD_SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
pub(super) const DASHBOARD_COOKIE_TTL_SECS: u64 = 30 * 24 * 60 * 60;
pub(super) const EXTENSION_PAIRING_TTL: Duration = Duration::from_secs(60);
const MAX_DASHBOARD_CODES: usize = 16;
const MAX_DASHBOARD_SESSIONS: usize = 32;
pub(super) const EXCHANGE_RATE_WINDOW: Duration = Duration::from_secs(10);
pub(super) const MAX_EXCHANGE_FAILURES_PER_WINDOW: usize = 10;
pub(super) use crate::config::secrets::DASHBOARD_SESSION_PREFIX;

#[derive(Debug, Eq, PartialEq)]
pub(super) enum ExchangeResult {
    Issued(String),
    Invalid,
    RateLimited,
}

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
    failed_exchanges: VecDeque<Instant>,
    extension_pair_until: Option<Instant>,
}

impl DashboardSessions {
    fn prune(&mut self, now: Instant) {
        self.codes.retain(|_, exp| *exp > now);
        self.sessions.retain(|_, exp| *exp > now);
        if self.extension_pair_until.is_some_and(|exp| exp <= now) {
            self.extension_pair_until = None;
        }
        self.prune_failures(now);
    }

    pub(super) fn open_extension_pairing(&mut self) {
        self.open_extension_pairing_at(Instant::now());
    }

    pub(super) fn open_extension_pairing_at(&mut self, now: Instant) {
        self.prune(now);
        self.extension_pair_until = Some(now + EXTENSION_PAIRING_TTL);
    }

    pub(super) fn claim_extension_pairing(&mut self) -> bool {
        self.claim_extension_pairing_at(Instant::now())
    }

    pub(super) fn claim_extension_pairing_at(&mut self, now: Instant) -> bool {
        self.prune(now);
        if self.extension_pair_until.take().is_some_and(|exp| exp > now) {
            true
        } else {
            false
        }
    }

    fn prune_failures(&mut self, now: Instant) {
        while let Some(&at) = self.failed_exchanges.front() {
            if now.saturating_duration_since(at) >= EXCHANGE_RATE_WINDOW {
                self.failed_exchanges.pop_front();
            } else {
                break;
            }
        }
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

    pub(super) fn exchange_code(&mut self, supplied: &str) -> anyhow::Result<ExchangeResult> {
        self.exchange_code_at(supplied, Instant::now())
    }

    fn exchange_code_at(&mut self, supplied: &str, now: Instant) -> anyhow::Result<ExchangeResult> {
        self.prune(now);
        // F-05: 連続失敗時のクールダウン（ロック競合および総当たり試行を抑止）。
        if self.failed_exchanges.len() >= MAX_EXCHANGE_FAILURES_PER_WINDOW {
            return Ok(ExchangeResult::RateLimited);
        }
        let supplied = supplied.trim();
        if supplied.is_empty() {
            self.failed_exchanges.push_back(now);
            return Ok(ExchangeResult::Invalid);
        }
        let mut matched: Option<String> = None;
        for k in self.codes.keys() {
            if bool::from(k.as_bytes().ct_eq(supplied.as_bytes())) {
                matched = Some(k.clone());
            }
        }
        let Some(key) = matched else {
            self.failed_exchanges.push_back(now);
            return Ok(ExchangeResult::Invalid);
        };
        self.codes.remove(&key);
        self.failed_exchanges.clear();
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
        Ok(ExchangeResult::Issued(session))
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
        self.failed_exchanges.clear();
        self.extension_pair_until = None;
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
        assert_eq!(store.exchange_code(&code).unwrap(), ExchangeResult::Invalid);

        let mut first = String::new();
        for i in 0..=MAX_DASHBOARD_SESSIONS {
            let code = store.issue_code().unwrap();
            let ExchangeResult::Issued(token) = store.exchange_code(&code).unwrap() else {
                panic!("expected issued session token");
            };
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

    #[test]
    fn f05_exchange_code_rate_limits_consecutive_failures_and_recovers_after_window() {
        let mut store = DashboardSessions::default();
        let valid_code = store.issue_code().unwrap();
        let t0 = Instant::now();

        for i in 0..MAX_EXCHANGE_FAILURES_PER_WINDOW {
            assert_eq!(
                store
                    .exchange_code_at("invalid-code", t0 + Duration::from_millis(i as u64 * 100))
                    .unwrap(),
                ExchangeResult::Invalid
            );
        }

        // 上限到達後は有効なコードであってもクールダウン中は 429 相当で拒否し、コードも消費しない
        assert_eq!(
            store
                .exchange_code_at(&valid_code, t0 + Duration::from_secs(2))
                .unwrap(),
            ExchangeResult::RateLimited
        );

        // ウィンドウ経過後は再試行でき、有効なコードでセッションが発行される
        let after_window = t0 + EXCHANGE_RATE_WINDOW + Duration::from_secs(2);
        let res = store.exchange_code_at(&valid_code, after_window).unwrap();
        assert!(matches!(res, ExchangeResult::Issued(_)));
    }

    #[test]
    fn extension_pairing_window_is_single_use_and_expires() {
        let mut store = DashboardSessions::default();
        let t0 = Instant::now();
        // 未開放時は拒否
        assert!(!store.claim_extension_pairing_at(t0));

        // 開放後は 1 回だけ成功し、2 回目は消費済みで拒否
        store.open_extension_pairing_at(t0);
        assert!(store.claim_extension_pairing_at(t0 + Duration::from_secs(5)));
        assert!(!store.claim_extension_pairing_at(t0 + Duration::from_secs(6)));

        // TTL 超過後は自動で失効
        store.open_extension_pairing_at(t0);
        assert!(!store.claim_extension_pairing_at(t0 + EXTENSION_PAIRING_TTL + Duration::from_secs(1)));
    }
}
