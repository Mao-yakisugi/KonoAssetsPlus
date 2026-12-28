use super::*;
use crate::assets::prepare_inspection;
use std::fs::File;

use crate::stopped_tests::inspection_context;

#[test]
fn health_check_reads_the_approved_library_after_context_changes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("first");
    let mut ctx = inspection_context(&root);
    let body = json!({"assetIds": ["keep"]});
    let check = prepare_inspection(&ctx, "/api/assets/health-check", "", Some(&body)).unwrap();
    let all = prepare_inspection(&ctx, "/api/assets/health-check", "", None).unwrap();
    ctx.library_root = temp.path().join("second");

    // 準備後に作ったメタデータを実行時に読み、別の保存先には切り替えない。
    fs::create_dir_all(root.join("metadata"))?;
    fs::write(
        root.join("metadata/avatars.json"),
        r#"{"version":3,"data":[{"id":"keep"},{"id":"skip"}]}"#,
    )?;
    let (status, report) = check.run()?;
    assert_eq!(status, 200);
    assert_eq!(report["summary"]["total"], 1);
    assert_eq!(report["items"][0]["id"], "keep");
    assert_eq!(all.run()?.1["summary"]["total"], 2);
    Ok(())
}

#[test]
fn archive_preview_uses_only_the_original_allowed_dirs() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let first = temp.path().join("first");
    let second = temp.path().join("second");
    let mut ctx = inspection_context(&first);
    let path = "/api/assets/preview-archive";
    let allowed = json!({"path": first.join("avatar.fbx")});
    let outside = json!({"path": second.join("avatar.fbx")});
    let preview = prepare_inspection(&ctx, path, "", Some(&allowed)).unwrap();
    let denied = prepare_inspection(&ctx, path, "", Some(&outside)).unwrap();
    assert!(prepare_inspection(&ctx, path, "", None).is_none());
    assert_eq!(
        prepare_inspection(&ctx, path, "", Some(&json!({})))
            .unwrap()
            .run()?
            .0,
        400
    );
    ctx.library_root = second;

    fs::create_dir(&first)?;
    fs::write(first.join("avatar.fbx"), b"fbx")?;
    let (status, report) = preview.run()?;
    assert_eq!(status, 200);
    assert_eq!(report["kind"], "file");
    assert_eq!(denied.run()?.0, 403);
    Ok(())
}

#[test]
fn detects_path_traversal_and_reserved_names() {
    let mut issues = Vec::new();
    validate_entry_path("../secret.txt", &mut issues);
    validate_entry_path("C:\\Windows\\System32\\cmd.exe", &mut issues);
    validate_entry_path("folder/CON.txt", &mut issues);
    assert!(issues.iter().any(|i| i["code"] == "path_traversal"));
    assert!(issues.iter().any(|i| i["code"] == "invalid_windows_path"));
}

#[test]
fn missing_and_empty_dir_reports() {
    let tmp = tempfile::tempdir().unwrap();
    let miss = preview_path(&tmp.path().join("nope.zip"));
    assert_eq!(miss["status"], "critical");
    let empty = preview_path(tmp.path());
    assert_eq!(empty["status"], "warning");
}

#[test]
fn zip_bomb_guard_flags_ratio() {
    let mut issues = Vec::new();
    check_bomb(200 * 1024 * 1024, 1024, 10, "bomb.zip", &mut issues);
    assert!(issues.iter().any(|i| i["code"] == "zip_bomb_risk"));
}

#[test]
fn single_file_and_valid_unitypackage_preview() {
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use std::io::Write;

    let tmp = tempfile::tempdir().unwrap();
    let fbx = tmp.path().join("avatar.fbx");
    fs::write(&fbx, b"dummy fbx bytes").unwrap();
    let single = preview_path(&fbx);
    assert_eq!(single["kind"], "file");
    assert_eq!(single["status"], "healthy");
    assert_eq!(single["preview"]["extensionCounts"][".fbx"], 1);

    // Minimal tar-in-gzip unitypackage with pathname entry
    let pkg = tmp.path().join("sample.unitypackage");
    let file = File::create(&pkg).unwrap();
    let mut gz = GzEncoder::new(file, Compression::default());
    let payload = b"Assets/MyOutfit/Prefabs/Dress.prefab\n";
    let mut hdr = [0u8; 512];
    let name = b"abc123/pathname";
    hdr[..name.len()].copy_from_slice(name);
    hdr[100..108].copy_from_slice(b"0000644\0");
    hdr[108..116].copy_from_slice(b"0000000\0");
    hdr[116..124].copy_from_slice(b"0000000\0");
    let size_oct = format!("{:011o}\0", payload.len());
    hdr[124..136].copy_from_slice(size_oct.as_bytes());
    hdr[136..148].copy_from_slice(b"00000000000\0");
    hdr[148..156].copy_from_slice(b"        ");
    hdr[156] = b'0';
    let cksum: u32 = hdr.iter().map(|&b| b as u32).sum();
    let cksum_str = format!("{cksum:06o}\0 ");
    hdr[148..156].copy_from_slice(cksum_str.as_bytes());
    gz.write_all(&hdr).unwrap();
    gz.write_all(payload).unwrap();
    let pad = (512 - (payload.len() % 512)) % 512;
    gz.write_all(&vec![0u8; pad]).unwrap();
    gz.write_all(&[0u8; 1024]).unwrap();
    gz.finish().unwrap();

    let up = preview_path(&pkg);
    assert_eq!(up["kind"], "unitypackage");
    assert_eq!(up["status"], "healthy");
    assert_eq!(
        up["preview"]["affectedTopFolders"],
        json!(["Assets/MyOutfit"])
    );
    assert_eq!(up["preview"]["extensionCounts"][".prefab"], 1);
}

#[test]
fn unitypackage_gzip_bomb_and_zero_size_header_flood_are_stopped_by_stream_limit() {
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use std::io::Write;

    fn make_tar_header(name: &[u8], size: u64, typeflag: u8) -> [u8; 512] {
        let mut hdr = [0u8; 512];
        hdr[..name.len()].copy_from_slice(name);
        hdr[100..108].copy_from_slice(b"0000644\0");
        hdr[108..116].copy_from_slice(b"0000000\0");
        hdr[116..124].copy_from_slice(b"0000000\0");
        let size_oct = format!("{size:011o}\0");
        hdr[124..136].copy_from_slice(size_oct.as_bytes());
        hdr[136..148].copy_from_slice(b"00000000000\0");
        hdr[148..156].copy_from_slice(b"        ");
        hdr[156] = typeflag;
        let cksum: u32 = hdr.iter().map(|&b| b as u32).sum();
        let cksum_str = format!("{cksum:06o}\0 ");
        hdr[148..156].copy_from_slice(cksum_str.as_bytes());
        hdr
    }

    let tmp = tempfile::tempdir().unwrap();

    // 1) 12 MiB の高圧縮ゼロ埋めペイロード（50 MiB 未満だが 10 MiB・100x 超過で即停止）
    let body_bomb = tmp.path().join("body_bomb.unitypackage");
    {
        let file = File::create(&body_bomb).unwrap();
        let mut gz = GzEncoder::new(file, Compression::best());
        let size = 12 * 1024 * 1024u64;
        gz.write_all(&make_tar_header(b"abc/asset", size, b'0'))
            .unwrap();
        let zeros = [0u8; 64 * 1024];
        for _ in 0..(size / zeros.len() as u64) {
            gz.write_all(&zeros).unwrap();
        }
        gz.write_all(&[0u8; 1024]).unwrap();
        gz.finish().unwrap();
    }
    let report = preview_path(&body_bomb);
    assert_eq!(report["status"], "critical");
    assert!(
        report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "zip_bomb_risk"),
        "expected zip_bomb_risk in {report}"
    );

    // 2) サイズ 0 エントリの 512B ヘッダ連続（宣言合計 0B でも実展開 11.2 MiB で即停止）
    let header_bomb = tmp.path().join("header_bomb.unitypackage");
    {
        let file = File::create(&header_bomb).unwrap();
        let mut gz = GzEncoder::new(file, Compression::best());
        let hdr = make_tar_header(b"dir/empty", 0, b'5');
        for _ in 0..22_000 {
            gz.write_all(&hdr).unwrap();
        }
        gz.write_all(&[0u8; 1024]).unwrap();
        gz.finish().unwrap();
    }
    let header_report = preview_path(&header_bomb);
    assert_eq!(header_report["status"], "critical");
    assert!(
        header_report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "zip_bomb_risk"),
        "expected zip_bomb_risk for header flood in {header_report}"
    );
}

#[test]
fn deep_directory_exceeding_walk_limit_reports_incomplete_scan_warning() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let lib = tmp.path();
    fs::create_dir_all(lib.join("metadata"))?;
    let mut deep = lib.join("data").join("deep-asset");
    for i in 1..=17 {
        deep = deep.join(format!("d{i:02}"));
    }
    fs::create_dir_all(&deep)?;
    fs::write(deep.join("hidden.fbx"), b"deep")?;
    fs::write(
        lib.join("metadata").join("avatars.json"),
        serde_json::to_vec(&json!({
            "version": 3,
            "data": [{
                "id": "deep-asset",
                "description": { "name": "Deep Asset", "creator": "Alice", "tags": [] }
            }]
        }))?,
    )?;

    let report = preview_path(&lib.join("data").join("deep-asset"));
    assert_eq!(report["status"], "warning");
    assert_eq!(report["healthy"], false);
    assert_eq!(report["incompleteScan"], true);
    assert_eq!(report["preview"]["truncated"], true);
    assert_eq!(report["preview"]["scanTruncated"], true);
    assert!(
        report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["code"] == "incomplete_scan" && i["severity"] == "warning"),
        "expected incomplete_scan warning in {report}"
    );

    let (status, hc) = health_check_route(lib, "", None)?;
    assert_eq!(status, 200);
    assert_eq!(hc["summary"]["total"], 1);
    assert_eq!(hc["summary"]["healthy"], 0);
    assert_eq!(hc["summary"]["warning"], 1);
    assert_eq!(hc["summary"]["incomplete"], 1);
    assert_eq!(hc["items"][0]["incompleteScan"], true);
    Ok(())
}
