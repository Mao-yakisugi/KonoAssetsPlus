pub(super) fn validate(value: &str) -> Option<&str> {
    let s = value.trim();
    (s.len() >= 2 && valid_key(s, 49) && safe_name(s)).then_some(s)
}

pub(crate) fn valid_key(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.bytes().enumerate().all(|(i, c)| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || i > 0 && matches!(c, b'_' | b'-')
        })
}

pub(super) fn safe_name(s: &str) -> bool {
    let first = s
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_lowercase();
    !s.is_empty()
        && !s.ends_with(['.', ' '])
        && !s.contains([':', '\\', '\0', '/'])
        && !matches!(
            first.as_str(),
            "con" | "nul" | "prn" | "aux" | "conin$" | "conout$"
        )
        && !["com", "lpt"].iter().any(|p| {
            first.strip_prefix(p).is_some_and(|n| {
                n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
            })
        })
}
