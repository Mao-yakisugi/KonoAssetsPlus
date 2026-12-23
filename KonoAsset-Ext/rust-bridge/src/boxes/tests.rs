use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::{
    Compression,
    write::{DeflateEncoder, GzEncoder, ZlibEncoder},
};
use std::io::Write;

#[test]
fn reserved_number_limit_and_membership() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    let tx = db.transaction()?;
    crate::db::initialize(&tx)?;
    let b = create_box(&tx, "   ", "🐈", false)?;
    assert_eq!(b["id"], "box-11");
    assert_eq!(b["name"], "ボックス 10");
    let result = asset_action(
        &tx,
        "a",
        "boxes",
        &json!({"boxIds":["box-11","box-10","box-11","missing"]}),
    )?;
    assert_eq!(result.1["boxIds"], json!(["box-11", "box-10"]));
    move_assets(&tx, &json!({"toBoxId":"box-2","assetIds":["a","a",""]}))?;
    assert_eq!(storage::links(&tx)?.boxes["a"], ["box-2", "box-10"]);
    let result = asset_action(&tx, "a", "boxes", &json!({"boxIds":[]}))?;
    assert_eq!(result.1["boxIds"], json!(["box-10"]));
    tx.execute("DELETE FROM boxes WHERE id='box-4'", [])?;
    assert_eq!(create_box(&tx, "再利用", "", false)?["id"], "box-4");
    tx.execute(
        "WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<290)
        INSERT INTO boxes(id,name,updated_at) SELECT 'fixture-'||i,'テスト','' FROM nums",
        [],
    )?;
    assert!(create_box(&tx, "", "", false).is_err());
    Ok(())
}

#[test]
fn keyword_boundaries_and_redaction() {
    assert_eq!(
        scrub("https://example.test/page"),
        "https://example.test/page"
    );
    let f = filter::Filter::new(&json!({}));
    assert!(f.sensitive(&json!({"description":{"tags":["サンプル_NSFW"]}})));
    assert!(!f.sensitive(&json!({"description":{"name":"VR18AB"}})));
    assert!(f.sensitive(&json!({"extra":{"is_adult":true,"sensitive_override":"force_allow"}})));
    assert!(
        filter::Filter::new(&json!({"sensitive_keywords":[" 予約 "," Private "]}))
            .sensitive(&json!({"memo":"PRIVATE-FILE"}))
    );
    assert_eq!(
        scrub(r"C:\folder\sample.png /home/test/item.zip item.psd"),
        "[local-path-redacted] [local-path-redacted] [file-redacted]"
    );
}

#[test]
fn input_caps_aliases_and_duplicate_keys() -> Result<()> {
    let items = (1..=510).collect::<Vec<_>>();
    let input = codec::parse(&json!({"payload":{"ids":items}}))?;
    assert_eq!(input.items.len(), 500);
    let input = codec::parse(
        &json!({"payload":{"ids":[1,1],"assets":[{"b":1},{"n":"a","c":"b","u":"file:///tmp/test"},{"title":"A","author":"B"}]}}),
    )?;
    assert_eq!(input.items.len(), 2);
    assert_eq!(input.items[1]["boothUrl"], "");
    let bad = json!({"payload":{"r":1,"ids":[1]}});
    assert!(codec::parse(&bad).is_err());
    Ok(())
}

#[test]
fn inflate_variants_and_size_caps() -> Result<()> {
    let plain = br#"{"ids":[123],"n":"ok"}"#;
    let mut gzip = GzEncoder::new(Vec::new(), Compression::default());
    let mut zlib = ZlibEncoder::new(Vec::new(), Compression::default());
    gzip.write_all(plain)?;
    zlib.write_all(plain)?;
    let parse = |bytes| {
        codec::parse(&json!({"shareCode":format!("KAPB:{}",URL_SAFE_NO_PAD.encode(bytes))}))
    };
    for bytes in [gzip.finish()?, zlib.finish()?] {
        assert_eq!(parse(bytes)?.items[0]["boothItemId"], 123);
    }
    let mut deflate = DeflateEncoder::new(Vec::new(), Compression::fast());
    deflate.write_all(&vec![b' '; 2 * 1024 * 1024 + 1])?;
    let result = parse(deflate.finish()?);
    assert_eq!(
        result.err().unwrap().to_string(),
        "共有コードの展開サイズが上限を超えています"
    );
    assert!(codec::parse(&json!({"shareCode":format!("KAPB:{}","a".repeat(256*1024+1))})).is_err());
    Ok(())
}
