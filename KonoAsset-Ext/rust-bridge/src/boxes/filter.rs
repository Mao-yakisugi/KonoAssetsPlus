use super::{R18, array, codec, flag, s, storage};
use crate::{Context, assets};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULTS: &[&str] = &[
    "r-18",
    "r18",
    "r-18g",
    "r18g",
    "18禁",
    "nsfw",
    "成人向け",
    "成年向け",
    "erotic",
    "hentai",
    "センシティブ",
];
fn is_invisible_or_combining(c: char) -> bool {
    c.is_control()
        || matches!(
            c as u32,
            0x00AD
                | 0x0300..=0x036F
                | 0x061C
                | 0x115F..=0x1160
                | 0x17B4..=0x17B5
                | 0x180E
                | 0x200B..=0x200F
                | 0x202A..=0x202E
                | 0x2060..=0x206F
                | 0xFE00..=0xFE0F
                | 0xFEFF
                | 0xFFF9..=0xFFFB
                | 0xE0100..=0xE01EF
        )
}

fn map_math_alphanumeric(cp: u32) -> Option<char> {
    let offset = |start: u32, len: u32, base: u8| -> Option<char> {
        if cp >= start && cp < start + len {
            Some((base + (cp - start) as u8) as char)
        } else {
            None
        }
    };
    // Mathematical Bold / Italic / Bold Italic / Script / Fraktur / Sans-Serif / Monospace
    for &(upper_start, lower_start) in &[
        (0x1D400, 0x1D41A),
        (0x1D434, 0x1D44E),
        (0x1D468, 0x1D482),
        (0x1D49C, 0x1D4B6),
        (0x1D4D0, 0x1D4EA),
        (0x1D504, 0x1D51E),
        (0x1D538, 0x1D552),
        (0x1D56C, 0x1D586),
        (0x1D5A0, 0x1D5BA),
        (0x1D5D4, 0x1D5EE),
        (0x1D608, 0x1D622),
        (0x1D63C, 0x1D656),
        (0x1D670, 0x1D68A),
    ] {
        if let Some(ch) = offset(upper_start, 26, b'A').or_else(|| offset(lower_start, 26, b'a')) {
            return Some(ch);
        }
    }
    // Mathematical Digits (Bold, Double-struck, Sans-serif, Sans-serif Bold, Monospace)
    for &digit_start in &[0x1D7CE, 0x1D7D8, 0x1D7E2, 0x1D7EC, 0x1D7F6] {
        if let Some(ch) = offset(digit_start, 10, b'0') {
            return Some(ch);
        }
    }
    None
}

fn halfwidth_kana_base(c: char) -> Option<char> {
    Some(match c {
        '｡' => '。',
        '｢' => '「',
        '｣' => '」',
        '､' => '、',
        '･' => '・',
        'ｦ' => 'ヲ',
        'ｧ' => 'ァ',
        'ｨ' => 'ィ',
        'ｩ' => 'ゥ',
        'ｪ' => 'ェ',
        'ｫ' => 'ォ',
        'ｬ' => 'ャ',
        'ｭ' => 'ュ',
        'ｮ' => 'ョ',
        'ｯ' => 'ッ',
        'ｰ' => 'ー',
        'ｱ' => 'ア',
        'ｲ' => 'イ',
        'ｳ' => 'ウ',
        'ｴ' => 'エ',
        'ｵ' => 'オ',
        'ｶ' => 'カ',
        'ｷ' => 'キ',
        'ｸ' => 'ク',
        'ｹ' => 'ケ',
        'ｺ' => 'コ',
        'ｻ' => 'サ',
        'ｼ' => 'シ',
        'ｽ' => 'ス',
        'ｾ' => 'セ',
        'ｿ' => 'ソ',
        'ﾀ' => 'タ',
        'ﾁ' => 'チ',
        'ﾂ' => 'ツ',
        'ﾃ' => 'テ',
        'ﾄ' => 'ト',
        'ﾅ' => 'ナ',
        'ﾆ' => 'ニ',
        'ﾇ' => 'ヌ',
        'ﾈ' => 'ネ',
        'ﾉ' => 'ノ',
        'ﾊ' => 'ハ',
        'ﾋ' => 'ヒ',
        'ﾌ' => 'フ',
        'ﾍ' => 'ヘ',
        'ﾎ' => 'ホ',
        'ﾏ' => 'マ',
        'ﾐ' => 'ミ',
        'ﾑ' => 'ム',
        'ﾒ' => 'メ',
        'ﾓ' => 'モ',
        'ﾔ' => 'ヤ',
        'ﾕ' => 'ユ',
        'ﾖ' => 'ヨ',
        'ﾗ' => 'ラ',
        'ﾘ' => 'リ',
        'ﾙ' => 'ル',
        'ﾚ' => 'レ',
        'ﾛ' => 'ロ',
        'ﾜ' => 'ワ',
        'ﾝ' => 'ン',
        'ﾞ' => '゛',
        'ﾟ' => '゜',
        _ => return None,
    })
}

fn combine_voiced_kana(base: char, mark: char) -> Option<char> {
    match mark {
        'ﾞ' => Some(match base {
            'ウ' => 'ヴ',
            'カ' => 'ガ',
            'キ' => 'ギ',
            'ク' => 'グ',
            'ケ' => 'ゲ',
            'コ' => 'ゴ',
            'サ' => 'ザ',
            'シ' => 'ジ',
            'ス' => 'ズ',
            'セ' => 'ゼ',
            'ソ' => 'ゾ',
            'タ' => 'ダ',
            'チ' => 'ヂ',
            'ツ' => 'ヅ',
            'テ' => 'デ',
            'ト' => 'ド',
            'ハ' => 'バ',
            'ヒ' => 'ビ',
            'フ' => 'ブ',
            'ヘ' => 'ベ',
            'ホ' => 'ボ',
            _ => return None,
        }),
        'ﾟ' => Some(match base {
            'ハ' => 'パ',
            'ヒ' => 'ピ',
            'フ' => 'プ',
            'ヘ' => 'ペ',
            'ホ' => 'ポ',
            _ => return None,
        }),
        _ => None,
    }
}

/// NFKC 互換正規化と制御文字・ゼロ幅文字・不可視文字の除去を行い、フィルタ回避を防ぐ。
pub(crate) fn normalize_for_filter(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if is_invisible_or_combining(c) {
            continue;
        }
        let cp = c as u32;
        // Fullwidth ASCII variants (FF01..=FF5E -> 21..=7E)
        if (0xFF01..=0xFF5E).contains(&cp) {
            out.push((cp - 0xFEE0) as u8 as char);
            continue;
        }
        // Ideographic space
        if c == '\u{3000}' {
            out.push(' ');
            continue;
        }
        // Unicode hyphens / dashes / minus signs -> ASCII '-'
        if matches!(
            cp,
            0x2010..=0x2015 | 0x2212 | 0xFE58 | 0xFE63
        ) {
            out.push('-');
            continue;
        }
        // Circled numbers 1..=20 (①..⑳)
        if (0x2460..=0x2473).contains(&cp) {
            let n = cp - 0x2460 + 1;
            out.push_str(&n.to_string());
            continue;
        }
        // Parenthesized / period numbers 1..=20
        if (0x2474..=0x2487).contains(&cp) {
            let n = cp - 0x2474 + 1;
            out.push_str(&n.to_string());
            continue;
        }
        if (0x2488..=0x249B).contains(&cp) {
            let n = cp - 0x2488 + 1;
            out.push_str(&n.to_string());
            continue;
        }
        // Circled Latin letters A..=Z / a..=z and circled 0
        if (0x24B6..=0x24CF).contains(&cp) {
            out.push((b'A' + (cp - 0x24B6) as u8) as char);
            continue;
        }
        if (0x24D0..=0x24E9).contains(&cp) {
            out.push((b'a' + (cp - 0x24D0) as u8) as char);
            continue;
        }
        if cp == 0x24EA {
            out.push('0');
            continue;
        }
        // Superscript / subscript digits
        match c {
            '⁰' | '₀' => {
                out.push('0');
                continue;
            }
            '¹' | '₁' => {
                out.push('1');
                continue;
            }
            '²' | '₂' => {
                out.push('2');
                continue;
            }
            '³' | '₃' => {
                out.push('3');
                continue;
            }
            '⁴' | '₄' => {
                out.push('4');
                continue;
            }
            '⁵' | '₅' => {
                out.push('5');
                continue;
            }
            '⁶' | '₆' => {
                out.push('6');
                continue;
            }
            '⁷' | '₇' => {
                out.push('7');
                continue;
            }
            '⁸' | '₈' => {
                out.push('8');
                continue;
            }
            '⁹' | '₉' => {
                out.push('9');
                continue;
            }
            _ => {}
        }
        if let Some(mapped) = map_math_alphanumeric(cp) {
            out.push(mapped);
            continue;
        }
        if let Some(base) = halfwidth_kana_base(c) {
            if let Some(&next) = chars.peek()
                && let Some(combined) = combine_voiced_kana(base, next)
            {
                chars.next();
                out.push(combined);
            } else {
                out.push(base);
            }
            continue;
        }
        out.push(c);
    }
    out
}

fn contains_ascii_ignore_case(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack
        .windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn contains_ascii_word_ignore_case(text: &str, keyword: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token| token.eq_ignore_ascii_case(keyword))
}

pub(crate) struct Filter {
    ascii_words: Vec<String>,
    ascii_substrings: Vec<String>,
    unicode_substrings: Vec<String>,
}

impl Filter {
    pub fn new(config: &Value) -> Self {
        let mut keywords: Vec<_> = array(&config["sensitive_keywords"])
            .iter()
            .map(|x| normalize_for_filter(s(x)).trim().to_lowercase())
            .filter(|x| !x.is_empty())
            .collect();
        if keywords.is_empty() {
            keywords.extend(DEFAULTS.iter().map(|&x| x.to_owned()));
        }
        let mut ascii_words = Vec::new();
        let mut ascii_substrings = Vec::new();
        let mut unicode_substrings = Vec::new();
        for k in keywords {
            if k.is_ascii() && k.bytes().all(|c| c.is_ascii_alphanumeric()) {
                ascii_words.push(k);
            } else if k.is_ascii() {
                ascii_substrings.push(k);
            } else {
                unicode_substrings.push(k);
            }
        }
        Self {
            ascii_words,
            ascii_substrings,
            unicode_substrings,
        }
    }
    fn sensitive_field(&self, text: &str) -> bool {
        if text.is_empty() {
            return false;
        }
        let normalized = normalize_for_filter(text);
        if normalized.is_empty() {
            return false;
        }
        let bytes = normalized.as_bytes();
        if self
            .ascii_words
            .iter()
            .any(|k| contains_ascii_word_ignore_case(&normalized, k))
            || self
                .ascii_substrings
                .iter()
                .any(|k| contains_ascii_ignore_case(bytes, k.as_bytes()))
        {
            return true;
        }
        if self.unicode_substrings.is_empty() {
            return false;
        }
        if normalized.is_ascii() {
            return false;
        }
        let lower = normalized.to_lowercase();
        self.unicode_substrings.iter().any(|k| lower.contains(k))
    }
    pub fn sensitive(&self, it: &Value) -> bool {
        if flag(&it["extra"]["is_adult"]) {
            return true;
        }
        let desc = if it["description"].is_object() {
            &it["description"]
        } else {
            it
        };
        self.sensitive_field(s(&desc["name"]))
            || self.sensitive_field(s(&it["category"]))
            || array(&desc["tags"])
                .iter()
                .any(|t| self.sensitive_field(s(t)))
            || self.sensitive_field(s(&desc["memo"]))
    }
}
pub(crate) struct Library {
    pub boxes: Vec<Value>,
    pub assets: Vec<Value>,
    pub hidden: BTreeSet<String>,
    pub sensitive: BTreeSet<String>,
    pub restricted: BTreeSet<String>,
    pub links: storage::Links,
    pub filter: Filter,
}
impl Library {
    pub fn read(ctx: &Context) -> Result<Self> {
        Self::from_assets(ctx, assets::box_assets(ctx)?)
    }

    pub(crate) fn from_assets(ctx: &Context, assets: Vec<Value>) -> Result<Self> {
        let db = ctx.conn()?;
        let boxes = storage::list_boxes(db)?;
        let hidden: BTreeSet<_> = boxes
            .iter()
            .filter(|b| flag(&b["aiHidden"]) || flag(&b["isR18Default"]))
            .map(|b| s(&b["id"]).to_owned())
            .chain([R18.into()])
            .collect();
        let links = storage::links(db)?;
        let filter = Filter::new(&ctx.config);
        let mut sensitive = BTreeSet::new();
        let mut restricted = BTreeSet::new();
        for asset in &assets {
            let id = s(&asset["id"]);
            if id.is_empty() {
                continue;
            }
            let bids = links.boxes.get(id);
            if filter.sensitive(asset) || bids.is_some_and(|b| b.iter().any(|i| i == R18)) {
                restricted.insert(id.to_owned());
                sensitive.insert(id.to_owned());
            } else if s(&asset["extra"]["sensitive_override"])
                .trim()
                .eq_ignore_ascii_case("force_hide")
                || bids.is_some_and(|b| b.iter().any(|i| hidden.contains(i)))
            {
                sensitive.insert(id.to_owned());
            }
        }
        Ok(Self {
            boxes,
            assets,
            hidden,
            sensitive,
            restricted,
            links,
            filter,
        })
    }
}

fn take_field(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    map.remove(key).unwrap_or(Value::Null)
}

fn take_string(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    match map.remove(key) {
        Some(v @ Value::String(_)) => v,
        _ => Value::String(String::new()),
    }
}

fn take_array(map: &mut serde_json::Map<String, Value>, key: &str) -> Value {
    match map.remove(key) {
        Some(v @ Value::Array(_)) => v,
        _ => Value::Array(Vec::new()),
    }
}

pub(super) fn metadata(a: &Value) -> Value {
    metadata_owned(a.clone())
}

fn metadata_owned(mut a: Value) -> Value {
    let Some(mut obj) = a.as_object_mut().map(std::mem::take) else {
        return json!({});
    };
    let mut desc = match obj.remove("description") {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    let mut link = obj
        .get("extra")
        .map(|e| codec::url(s(&e["booth_url"])))
        .unwrap_or_default();
    let booth_item_id = take_field(&mut desc, "boothItemId");
    if link.is_empty()
        && let Some(id) = codec::booth_id(&booth_item_id)
    {
        link = codec::canonical(id);
    }
    let created_at = match desc.remove("createdAt") {
        Some(v) if !v.is_null() => v,
        _ => json!(0),
    };
    let mut out = serde_json::Map::with_capacity(11);
    out.insert("name".to_owned(), take_string(&mut desc, "name"));
    out.insert("creator".to_owned(), take_string(&mut desc, "creator"));
    out.insert("assetType".to_owned(), take_string(&mut obj, "assetType"));
    out.insert("category".to_owned(), take_string(&mut obj, "category"));
    out.insert("tags".to_owned(), take_array(&mut desc, "tags"));
    out.insert(
        "supportedAvatars".to_owned(),
        take_array(&mut obj, "supportedAvatars"),
    );
    out.insert(
        "dependencies".to_owned(),
        take_array(&mut desc, "dependencies"),
    );
    out.insert("boothItemId".to_owned(), booth_item_id);
    out.insert("boothUrl".to_owned(), Value::String(link));
    out.insert("createdAt".to_owned(), created_at);
    out.insert(
        "publishedAt".to_owned(),
        take_field(&mut desc, "publishedAt"),
    );
    Value::Object(out)
}
pub(super) fn list(ctx: &Context) -> Result<Value> {
    let lib = Library::read(ctx)?;
    let mut meta = BTreeMap::new();
    for mut a in lib.assets {
        let id = a
            .as_object_mut()
            .and_then(|m| m.remove("id"))
            .and_then(|v| match v {
                Value::String(s) => Some(s),
                _ => None,
            })
            .unwrap_or_default();
        if !id.is_empty() && !lib.restricted.contains(&id) {
            meta.insert(id, metadata_owned(a));
        }
    }
    let mut shared: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for it in storage::list_shared(ctx.conn()?)? {
        if it["boxId"] != R18 && !lib.filter.sensitive(&it) {
            shared
                .entry(s(&it["boxId"]).to_owned())
                .or_default()
                .push(it);
        }
    }
    Ok(
        json!({"boxes":lib.boxes,"libraryId":ctx.library_id,"assetBoxMap":lib.links.boxes,
        "boxAssetAddedMap":lib.links.times,"sharedBoxItems":shared,"sensitiveAssetIds":lib.sensitive,
        "aiHiddenBoxIds":lib.hidden,"maxNormalBoxes":storage::LIMIT,"normalBoxCount":lib.boxes.iter().filter(|b|!flag(&b["isR18Default"])).count(),
        "r18BoxId":R18,"assetMetaMap":meta}),
    )
}
