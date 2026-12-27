// 設定のキー表記と HTTP ヘッダー名の大文字・区切り文字の差を吸収する。
const SECRET_FIELDS: &[&str] = &[
    "apitoken",
    "mcptoken",
    "mcplocalfulltoken",
    "approvaltoken",
    "dashboardsession",
    "sessiontoken",
    "xkonoassettoken",
    "xkonoassetapprovaltoken",
    "approvalsecret",
    "parentapprovalsecret",
    "kapapprovalsecret",
    "authorization",
    "bearer",
];

fn normalized(text: &str) -> String {
    let mut key = text.to_ascii_lowercase();
    key.retain(|c| !matches!(c, '_' | '-'));
    key
}

pub(crate) fn is_secret_field(key: &str) -> bool {
    SECRET_FIELDS.contains(&normalized(key).as_str())
}

pub(crate) const DASHBOARD_SESSION_PREFIX: &str = "kap_dash_";

pub(crate) fn contains_credential(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains(DASHBOARD_SESSION_PREFIX)
        || lower.contains("bearer ")
        || lower.contains("bearer\t")
}
