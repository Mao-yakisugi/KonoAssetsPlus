use super::*;
use super::{
    approval::{
        APPROVAL_SECRET, LOCAL_FULL_APPROVAL_FILE, clear_approval_secret, hmac_sha256_hex,
        require_approval_secret, resolve_plugin_data_dir_from_config,
        write_local_full_approval_ticket_with_secret, write_parent_stdin_handshake,
    },
    files::{
        BRIDGE_EXE, BRIDGE_SUBDIR, GENERIC_WRITE, WRITE_DAC, build_roots_with_fallback,
        config_path, port_file_matches, read_configured_field_in_roots,
        read_configured_token_in_roots, write_port_file_atomic,
    },
    logs::{BRIDGE_LOG_FILE, append_bridge_log_line_with_cap},
    ports::{
        pick_safe_launch_port, probe_konoasset_health_with_challenge, probe_verified_bridge_port,
        resolve_launch_port, validate_bridge_port,
    },
    process::{BUNDLED_BRIDGE_SHA256, sha256_regular_file_locked, verify_bridge_binary_integrity},
    safe_path::{normalize_os_local_path, validate_local_safe_dir, validate_os_local_safe_dir},
    win_acl::{
        DACL_SECURITY_INFORMATION, LocalMemGuard, SDDL_REVISION_1, SE_FILE_OBJECT,
        current_user_sid_string, restrict_file_to_current_user,
    },
};
use std::{
    ffi::c_void,
    fs::{self, OpenOptions},
    io::{Read, Write},
    net::TcpListener,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    process::Command,
};

#[test]
fn only_checks_declared_roots() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(BRIDGE_SUBDIR);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(BRIDGE_EXE), b"MZ").unwrap();
    let nested = root.path().join("app");
    fs::create_dir(&nested).unwrap();
    assert!(find_bridge([nested.clone()]).is_none());
    assert_eq!(
        find_bridge([nested, root.path().to_owned()]).unwrap().dir,
        dir
    );
}

#[test]
fn rejects_junctions_to_another_root() {
    let root = tempfile::tempdir().unwrap();
    let other = root.path().join("other");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join(BRIDGE_EXE), b"MZ").unwrap();
    let app = tempfile::tempdir_in(root.path()).unwrap();
    let link = app.path().join(BRIDGE_SUBDIR);
    let result = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&link)
        .arg(&other)
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    assert!(find_bridge([app.path().to_owned()]).is_none());
}

#[test]
fn reuses_existing_config_before_probing() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let local = Some(dir.join("local"));
    let fallback = dir.join("local/bridge_data/config.json");
    let portable = dir.join("plugin_data/config.json");
    assert_eq!(config_path(dir, local.clone()).unwrap(), portable);
    fs::create_dir_all(fallback.parent().unwrap()).unwrap();
    fs::write(&fallback, "{}").unwrap();
    assert_eq!(config_path(dir, local.clone()).unwrap(), fallback);
    fs::write(&portable, "{}").unwrap();
    assert_eq!(config_path(dir, local).unwrap(), portable);
}

#[test]
fn finds_standalone_bridge_exe_only() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(BRIDGE_SUBDIR);
    fs::create_dir_all(dir.join("backend")).unwrap();
    fs::write(dir.join("backend/server.py"), "").unwrap();
    // Python ソースのみでは検出しない（純Rustバイナリ必須）
    assert!(find_bridge([root.path().to_owned()]).is_none());
    fs::write(dir.join(BRIDGE_EXE), b"MZ").unwrap();
    let bridge = find_bridge([root.path().to_owned()]).unwrap();
    assert_eq!(bridge.dir, dir);
    assert_eq!(bridge.exe_path, dir.join(BRIDGE_EXE));
}

#[test]
fn reports_missing_exe_cleanly() {
    let empty = tempfile::tempdir().unwrap();
    assert!(find_bridge([empty.path().to_owned()]).is_none());
    let st = status(Some(empty.path().to_owned()), None);
    assert_eq!(st.port, DEFAULT_BRIDGE_PORT);
    if !st.running && !st.exe_found {
        assert_eq!(st.error.as_deref(), Some("KonoAsset-Bridge.exe not found"));
    }
}

#[test]
fn validates_port_range_and_reserved_test_port() {
    assert_eq!(validate_bridge_port(0), Err(BridgePortState::InvalidRange));
    assert_eq!(validate_bridge_port(80), Err(BridgePortState::InvalidRange));
    assert_eq!(
        validate_bridge_port(1023),
        Err(BridgePortState::InvalidRange)
    );
    assert!(validate_bridge_port(1024).is_ok());
    assert!(validate_bridge_port(DEFAULT_BRIDGE_PORT).is_ok());
    assert_eq!(
        validate_bridge_port(RESERVED_TEST_PORT),
        Err(BridgePortState::ReservedTestPort)
    );
    assert!(validate_bridge_port(65535).is_ok());
}

#[test]
fn port_change_rejection_preserves_probe_details() {
    use BridgePortState::*;
    for (state, code) in [
        (InvalidRange, Some("INVALID_RANGE")),
        (ReservedTestPort, Some("RESERVED_TEST_PORT")),
        (OccupiedByOther, Some("PORT_IN_USE")),
        (OccupiedByBridge, None),
        (Free, None),
    ] {
        let check = BridgePortCheckResult {
            port: 45123,
            state,
            is_available: code.is_none(),
            conflict_warning: code.map(|_| "warning".to_owned()),
            suggested_port: code.map(|_| 45124),
            bridge_version: None,
        };
        let expected = code.map(|code| SetBridgePortResult {
            ok: false,
            port: 45123,
            previous_port: 45122,
            error_code: Some(code.to_owned()),
            conflict_warning: Some("warning".to_owned()),
            suggested_port: Some(45124),
            restarted: false,
        });
        assert_eq!(port_change_rejection(check, 45122), expected, "{state:?}");
    }
}

#[test]
fn write_configured_port_preserves_existing_keys_and_rejects_incomplete_config() {
    let root = tempfile::tempdir().unwrap();
    let cfg = root.path().join("plugin_data/config.json");
    assert_eq!(configured_port(&cfg), DEFAULT_BRIDGE_PORT);

    // 未存在の config.json に対して不完全な JSON を書き込まない
    assert!(write_configured_port(&cfg, 19001).is_err());
    assert!(!cfg.exists());

    // 必須キー欠落の config.json は上書き拒否される
    fs::create_dir_all(cfg.parent().unwrap()).unwrap();
    fs::write(&cfg, r#"{"host":"127.0.0.1","port":18321}"#).unwrap();
    assert!(write_configured_port(&cfg, 19001).is_err());
    assert_eq!(configured_port(&cfg), 18321);

    // 必須キーが揃っている場合のみ既存キーを保持して原子的に更新
    fs::write(
        &cfg,
        r#"{"host":"127.0.0.1","port":18321,"konoasset_data_dir":"C:\\Data","plugin_data_dir":"C:\\PluginData","custom_flag":true}"#,
    )
    .unwrap();
    write_configured_port(&cfg, 19002).unwrap();
    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&cfg).unwrap()).unwrap();
    assert_eq!(saved["port"], 19002);
    assert_eq!(saved["konoasset_data_dir"], "C:\\Data");
    assert_eq!(saved["plugin_data_dir"], "C:\\PluginData");
    assert_eq!(saved["custom_flag"], true);
}

#[test]
fn detects_busy_port_and_suggests_free_port() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let busy_port = listener.local_addr().unwrap().port();
    // 非HTTPプロセスを模擬（接続を受け入れて即切断）
    let handle = std::thread::spawn(move || {
        let _ = listener.accept();
    });
    let result = probe_bridge_port(busy_port);
    let _ = handle.join();
    assert_eq!(result.state, BridgePortState::OccupiedByOther);
    assert!(!result.is_available);
    assert!(result.conflict_warning.is_some());
    let suggested = result.suggested_port.expect("should suggest free port");
    assert_ne!(suggested, busy_port);
    assert!(validate_bridge_port(suggested).is_ok());
}

#[test]
fn health_probe_distinguishes_konoasset_from_other_http_server() {
    // KonoAsset Bridge の /api/health 形式: {"ok":true,"service":"konoasset-bridge","version":"0.1.0-beta.2"}
    let bridge_listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let bridge_port = bridge_listener.local_addr().unwrap().port();
    let h1 = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = bridge_listener.accept() {
            let mut req = [0u8; 256];
            let _ = stream.read(&mut req);
            let body = r#"{"ok":true,"service":"konoasset-bridge","version":"0.1.0-beta.2"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });
    assert_eq!(
        probe_konoasset_health(bridge_port).as_deref(),
        Some("0.1.0-beta.2")
    );
    let _ = h1.join();

    // 別アプリの /api/health ({"status":"ok"}) や service 不一致は誤認しない
    for body in [
        r#"{"status":"ok"}"#,
        r#"{"ok":true,"version":"0.1.0-beta.2"}"#,
        r#"{"ok":true,"service":"other-service","version":"1.0.0"}"#,
    ] {
        let other_listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let other_port = other_listener.local_addr().unwrap().port();
        let h2 = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = other_listener.accept() {
                let mut req = [0u8; 256];
                let _ = stream.read(&mut req);
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        assert!(probe_konoasset_health(other_port).is_none(), "body={body}");
        let _ = h2.join();
    }
}

#[test]
fn read_configured_token_uses_local_data_bridge_config() {
    let root = tempfile::tempdir().unwrap();
    let res = root.path().join("resources");
    let bridge_dir = res.join(BRIDGE_SUBDIR);
    fs::create_dir_all(&bridge_dir).unwrap();
    fs::write(bridge_dir.join(BRIDGE_EXE), b"MZ").unwrap();

    let local_data = root.path().join("local_data");
    let cfg_dir = local_data.join("bridge_data");
    fs::create_dir_all(&cfg_dir).unwrap();
    fs::write(
        cfg_dir.join("config.json"),
        r#"{"api_token":"tok-readonly-test"}"#,
    )
    .unwrap();

    assert_eq!(
        read_configured_token_in_roots(vec![res], Some(local_data)).as_deref(),
        Some("tok-readonly-test")
    );
}

#[test]
fn write_extension_port_file_writes_only_when_extension_dir_exists() {
    let root = tempfile::tempdir().unwrap();
    let bridge_dir = root.path().join(BRIDGE_SUBDIR);
    let local_data = root.path().join("local_data");
    fs::create_dir_all(&bridge_dir).unwrap();

    // extension/ が無ければ拡張側ディレクトリは作らず、local_data 側へ同期する
    write_extension_port_file(&bridge_dir, Some(&local_data), 19005);
    assert!(!bridge_dir.join("extension").exists());
    let local_text = fs::read_to_string(local_data.join("bridge_port.json")).unwrap();
    let local_parsed: serde_json::Value = serde_json::from_str(&local_text).unwrap();
    assert_eq!(local_parsed["port"], 19005);

    // extension/ がある場合は bridge_port.json にポート番号を書き出す
    let ext_dir = bridge_dir.join("extension");
    fs::create_dir_all(&ext_dir).unwrap();
    write_extension_port_file(&bridge_dir, Some(&local_data), 19005);
    let text = fs::read_to_string(ext_dir.join("bridge_port.json")).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(parsed["port"], 19005);
}

#[test]
fn bridge_log_rotates_when_exceeding_cap() {
    let root = tempfile::tempdir().unwrap();
    let log_path = root.path().join("logs").join(BRIDGE_LOG_FILE);
    for idx in 0..8 {
        append_bridge_log_line_with_cap(&log_path, "stderr", &format!("line-{idx}-payload"), 80);
    }
    assert!(log_path.exists());
    let mut backup = log_path.as_os_str().to_os_string();
    backup.push(".1");
    assert!(PathBuf::from(backup).exists());
}

#[test]
fn hmac_sha256_matches_rfc4231_test_vectors() {
    // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
    assert_eq!(
        hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
    // RFC 4231 Test Case 1: key = 20 bytes of 0x0b, data = "Hi There"
    assert_eq!(
        hmac_sha256_hex(&[0x0b; 20], b"Hi There"),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    );
}

#[test]
fn local_full_approval_ticket_writes_signed_json_and_rejects_empty_secret() {
    let root = tempfile::tempdir().unwrap();
    assert!(write_local_full_approval_ticket_with_secret(root.path(), "").is_err());

    let secret = "test-launch-secret-abc123";
    let token = write_local_full_approval_ticket_with_secret(root.path(), secret).unwrap();
    assert_eq!(token.len(), 64);
    let raw = fs::read_to_string(root.path().join(LOCAL_FULL_APPROVAL_FILE)).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["token"].as_str(), Some(token.as_str()));
    let issued = parsed["issuedAt"].as_u64().unwrap();
    let expires = parsed["expiresAt"].as_u64().unwrap();
    assert!(expires > issued);
    let expected_mac = hmac_sha256_hex(
        secret.as_bytes(),
        format!("v1:{token}:{issued}:{expires}").as_bytes(),
    );
    assert_eq!(parsed["mac"].as_str(), Some(expected_mac.as_str()));
}

#[test]
fn approval_secret_is_cleared_on_bridge_stop_and_blocks_subsequent_approval() {
    {
        let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
        *secret_slot = Some("stale-bridge-secret-12345".to_string());
    }
    assert_eq!(
        require_approval_secret().as_deref(),
        Ok("stale-bridge-secret-12345")
    );

    // 明示停止経路で MANAGED_BRIDGE とともに APPROVAL_SECRET がクリアされること
    let _ = stop_managed_bridge(0);
    assert!(require_approval_secret().is_err());
    assert!(approve_local_full_token(None, None).is_err());

    // 監視ループの終了検知経路でも clear_approval_secret() により承認が拒否されること
    {
        let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
        *secret_slot = Some("exited-bridge-secret-67890".to_string());
    }
    clear_approval_secret();
    assert!(require_approval_secret().is_err());
    assert!(approve_local_full_token(None, None).is_err());
}

#[test]
fn parent_stdin_handshake_writes_single_line_and_rejects_invalid_secret() {
    let mut buf = Vec::new();
    write_parent_stdin_handshake(&mut buf, "sec_0123456789abcdef").unwrap();
    assert_eq!(buf, b"KAP_APPROVAL_SECRET=sec_0123456789abcdef\n");

    let mut bad_buf = Vec::new();
    assert!(write_parent_stdin_handshake(&mut bad_buf, "").is_err());
    assert!(write_parent_stdin_handshake(&mut bad_buf, "   ").is_err());
    assert!(write_parent_stdin_handshake(&mut bad_buf, "line1\nline2").is_err());
    assert!(write_parent_stdin_handshake(&mut bad_buf, "line1\rline2").is_err());
    assert!(bad_buf.is_empty());
}

fn expected_current_user_sddl_trustees(sid: &str) -> Vec<String> {
    let mut trustees = vec![sid.to_string()];
    // Windows SDDL serializes the built-in local Administrator (RID 500, e.g. GitHub Actions
    // `runneradmin`) as the well-known alias `LA` instead of the full SID string.
    if sid.starts_with("S-1-5-21-") && sid.ends_with("-500") {
        trustees.push("LA".to_string());
    }
    trustees
}

#[test]
fn expected_current_user_sddl_trustees_includes_la_only_for_builtin_admin_sid() {
    assert_eq!(
        expected_current_user_sddl_trustees("S-1-5-21-123456-7890-1111-500"),
        vec![
            "S-1-5-21-123456-7890-1111-500".to_string(),
            "LA".to_string()
        ]
    );
    assert_eq!(
        expected_current_user_sddl_trustees("S-1-5-21-123456-7890-1111-1001"),
        vec!["S-1-5-21-123456-7890-1111-1001".to_string()]
    );
}

fn assert_file_dacl_restricted_to_current_user(path: &Path) {
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn GetSecurityInfo(
            handle: *mut c_void,
            object_type: u32,
            security_info: u32,
            psid_owner: *mut *mut c_void,
            psid_group: *mut *mut c_void,
            p_dacl: *mut *mut c_void,
            p_sacl: *mut *mut c_void,
            pp_sd: *mut *mut c_void,
        ) -> u32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(
            sd: *mut c_void,
            revision: u32,
            security_info: u32,
            out_str: *mut *mut u16,
            out_len: *mut u32,
        ) -> i32;
    }

    const READ_CONTROL: u32 = 0x0002_0000;
    let file = OpenOptions::new()
        .access_mode(READ_CONTROL)
        .open(path)
        .expect("open file with READ_CONTROL");
    let mut sd: *mut c_void = std::ptr::null_mut();
    // SAFETY: `file` is open with `READ_CONTROL` and `sd` is a valid out-pointer.
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut sd,
        )
    };
    assert_eq!(status, 0, "GetSecurityInfo failed: {status}");
    let _sd_guard = LocalMemGuard(sd);

    let mut str_ptr: *mut u16 = std::ptr::null_mut();
    let mut str_len: u32 = 0;
    // SAFETY: `sd` is owned by `_sd_guard`.
    let ok = unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(
            sd,
            SDDL_REVISION_1,
            DACL_SECURITY_INFORMATION,
            &mut str_ptr,
            &mut str_len,
        )
    };
    assert_ne!(
        ok, 0,
        "ConvertSecurityDescriptorToStringSecurityDescriptorW failed"
    );
    let _str_guard = LocalMemGuard(str_ptr.cast::<c_void>());
    // SAFETY: `str_ptr` points to `str_len` UTF-16 code units.
    let sddl =
        unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(str_ptr, str_len as usize)) };

    let sid = current_user_sid_string().expect("current user SID");
    let user_aces: Vec<String> = expected_current_user_sddl_trustees(&sid)
        .into_iter()
        .map(|trustee| format!("(A;;FA;;;{trustee})"))
        .collect();
    assert!(
        sddl.starts_with("D:P"),
        "expected protected DACL (D:P), got: {sddl}"
    );
    assert!(
        user_aces.iter().any(|ace| sddl.contains(ace)),
        "missing current user ACE (expected one of {user_aces:?}): {sddl}"
    );
    assert!(sddl.contains("(A;;FA;;;SY)"), "missing SYSTEM ACE: {sddl}");
    assert_eq!(
        sddl.matches('(').count(),
        2,
        "unexpected extra ACEs in DACL: {sddl}"
    );
}

#[test]
fn approval_ticket_has_protected_dacl_for_current_user_and_system_only() {
    let root = tempfile::tempdir().expect("create tempdir");
    let _token = write_local_full_approval_ticket_with_secret(root.path(), "dacl-test-secret")
        .expect("write approval ticket");
    let ticket_path = root.path().join(LOCAL_FULL_APPROVAL_FILE);
    assert_file_dacl_restricted_to_current_user(&ticket_path);
}

#[test]
fn write_configured_port_preserves_protected_dacl_for_current_user_and_system_only() {
    let root = tempfile::tempdir().expect("create tempdir");
    let config_path = root.path().join("config.json");
    let initial = serde_json::json!({
        "host": "127.0.0.1",
        "port": 18321,
        "konoasset_data_dir": "C:\\Data",
        "plugin_data_dir": "C:\\PluginData",
        "api_token": "plaintext-secret-token"
    });
    let initial_bytes = serde_json::to_vec_pretty(&initial).expect("serialize initial config");
    {
        let mut f = OpenOptions::new()
            .access_mode(GENERIC_WRITE | WRITE_DAC)
            .create_new(true)
            .open(&config_path)
            .expect("create initial config.json");
        restrict_file_to_current_user(&f).expect("restrict initial config.json");
        f.write_all(&initial_bytes)
            .expect("write initial config.json");
        f.sync_all().expect("sync initial config.json");
    }

    write_configured_port(&config_path, 19005).expect("write_configured_port should succeed");

    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&config_path).expect("read config.json"))
            .expect("parse updated config.json");
    assert_eq!(saved["port"], 19005);
    assert_eq!(saved["api_token"], "plaintext-secret-token");
    assert_file_dacl_restricted_to_current_user(&config_path);

    let leaked_tmps: Vec<_> = fs::read_dir(root.path())
        .expect("read tempdir")
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().contains(".tmp."))
        .collect();
    assert!(leaked_tmps.is_empty(), "temp files leaked: {leaked_tmps:?}");
}

#[test]
fn validate_local_safe_dir_rejects_unc_device_traversal_and_relative() {
    for bad in [
        "",
        "   ",
        r"relative\dir",
        r"\\server\share\dir",
        "//server/share/dir",
        r"\\?\UNC\server\share\dir",
        r"\\.\C:\Windows",
        r"\\?\C:\Windows",
        r"C:\foo\..\bar",
    ] {
        assert!(
            validate_local_safe_dir(Path::new(bad)).is_err(),
            "should reject {bad}"
        );
    }
}

#[test]
fn validate_local_safe_dir_and_approval_ticket_reject_junction() {
    let base = tempfile::tempdir().unwrap();
    assert!(validate_local_safe_dir(base.path()).is_ok());

    let target = base.path().join("target");
    let link = base.path().join("junction");
    fs::create_dir(&target).unwrap();
    let status = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&link)
        .arg(&target)
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");

    assert!(validate_local_safe_dir(&link).is_err());
    assert!(validate_local_safe_dir(&link.join("child")).is_err());
    assert!(write_local_full_approval_ticket_with_secret(&link, "secret-123").is_err());
    assert!(
        write_local_full_approval_ticket_with_secret(
            Path::new(r"\\server\share\dir"),
            "secret-123"
        )
        .is_err()
    );

    // config.json に不正な plugin_data_dir（UNC やジャンクション）が書かれていたら安全な親ディレクトリへフォールバック
    let cfg_dir = base.path().join("cfg_holder");
    fs::create_dir_all(&cfg_dir).unwrap();
    let cfg_path = cfg_dir.join("config.json");
    for unsafe_dir in [r"\\server\share\evil", link.to_str().unwrap()] {
        fs::write(
            &cfg_path,
            serde_json::json!({ "plugin_data_dir": unsafe_dir }).to_string(),
        )
        .unwrap();
        assert_eq!(
            resolve_plugin_data_dir_from_config(&cfg_path).as_deref(),
            Some(cfg_dir.as_path()),
            "unsafe plugin_data_dir={unsafe_dir} must fall back to config parent"
        );
    }

    let _ = fs::remove_dir(&link);
}

#[test]
fn write_extension_port_file_skips_when_existing_port_matches() {
    let root = tempfile::tempdir().unwrap();
    let bridge_dir = root.path().join(BRIDGE_SUBDIR);
    let ext_dir = bridge_dir.join("extension");
    fs::create_dir_all(&ext_dir).unwrap();
    let port_file = ext_dir.join("bridge_port.json");
    // 末尾改行なしの既存フォーマットをそのまま保持して書き換えないこと
    fs::write(&port_file, r#"{"port":18321}"#).unwrap();
    assert!(port_file_matches(&port_file, 18321));
    assert!(!port_file_matches(&port_file, 18325));

    write_extension_port_file(&bridge_dir, None, 18321);
    assert_eq!(fs::read_to_string(&port_file).unwrap(), r#"{"port":18321}"#);

    // ポートが変わった場合のみ更新する
    write_extension_port_file(&bridge_dir, None, 18325);
    assert!(port_file_matches(&port_file, 18325));
}

#[test]
fn resolve_launch_port_falls_back_on_occupied_port_and_rejects_unverified_reuse() {
    assert_eq!(
        resolve_launch_port(18321, true, Some(18323)).unwrap(),
        18321
    );
    assert_eq!(
        resolve_launch_port(18321, false, Some(18325)).unwrap(),
        18325
    );
    assert!(resolve_launch_port(RESERVED_TEST_PORT, true, None).is_err());
    assert!(resolve_launch_port(18321, false, Some(RESERVED_TEST_PORT)).is_err());
    assert!(resolve_launch_port(18321, false, Some(18321)).is_err());
    assert!(resolve_launch_port(18321, false, None).is_err());
}

#[test]
fn pick_safe_launch_port_evades_occupied_listener() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let occupied = listener.local_addr().unwrap().port();
    let chosen = pick_safe_launch_port(occupied).unwrap();
    assert_ne!(chosen, occupied);
    assert_ne!(chosen, RESERVED_TEST_PORT);
    assert!(validate_bridge_port(chosen).is_ok());
}

#[test]
fn hmac_sha256_hex_matches_rfc4231_and_ticket_format() {
    // RFC 4231 Test Case 2: Key = "Jefe", Data = "what do ya want for nothing?"
    assert_eq!(
        hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );
    let dir = tempfile::tempdir().unwrap();
    let secret = "approval-secret-vector";
    let token = write_local_full_approval_ticket_with_secret(dir.path(), secret).unwrap();
    let ticket: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(dir.path().join(LOCAL_FULL_APPROVAL_FILE)).unwrap(),
    )
    .unwrap();
    let issued_at = ticket["issuedAt"].as_u64().unwrap();
    let expires_at = ticket["expiresAt"].as_u64().unwrap();
    let expected_mac = hmac_sha256_hex(
        secret.as_bytes(),
        format!("v1:{token}:{issued_at}:{expires_at}").as_bytes(),
    );
    assert_eq!(ticket["mac"].as_str().unwrap(), expected_mac);
}

#[test]
fn append_bridge_log_line_applies_protected_dacl_on_create_and_rotate() {
    let dir = tempfile::tempdir().unwrap();
    let log_path = dir.path().join("konoasset-bridge.log");
    append_bridge_log_line_with_cap(&log_path, "stdout", "first-line", 64);
    assert!(log_path.is_file());
    assert_file_dacl_restricted_to_current_user(&log_path);
    // Trigger rotation (max_bytes = 1) and ensure newly created log file is also DACL-restricted
    append_bridge_log_line_with_cap(&log_path, "stderr", "after-rotate", 1);
    assert!(log_path.is_file());
    assert_file_dacl_restricted_to_current_user(&log_path);
}

#[test]
fn log_filter_suppresses_token_and_session_lines() {
    for marker in [
        "api_token",
        "mcp_token",
        "mcp_local_full_token",
        "approvalToken",
        "dashboard_session",
        "sessionToken",
        "Bearer ",
        "X-KonoAsset-Token",
        "PARENT_APPROVAL_SECRET",
        "kap_dash_",
        "KAP_APPROVAL_SECRET",
        "X-KonoAsset-Approval-Token",
        "Authorization",
    ] {
        assert!(
            logs::contains_secret_marker(&format!("[bridge] {marker}=test")),
            "{marker}"
        );
    }
    assert!(!logs::contains_secret_marker("Bridge ready on loopback"));
}

#[test]
fn config_rejects_junctions_before_read_write_and_launch() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path();
    let target = root.join("target");
    fs::create_dir(&target).unwrap();
    let original =
        r#"{"api_token":"private","port":19001,"konoasset_data_dir":"a","plugin_data_dir":"b"}"#;
    fs::write(target.join("config.json"), original).unwrap();
    for name in ["plugin_data", "bridge_data"] {
        let link = root.join(name);
        let status = Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(&link)
            .arg(&target)
            .output()
            .unwrap();
        assert!(status.status.success(), "{status:?}");
        let cfg = link.join("config.json");
        assert_eq!(configured_port(&cfg), DEFAULT_BRIDGE_PORT);
        assert!(write_configured_port(&cfg, 19002).is_err());
        assert_eq!(
            fs::read_to_string(target.join("config.json")).unwrap(),
            original
        );
    }
    assert!(config_path(root, None).is_none());
    assert!(read_configured_token_in_roots([], Some(root.to_owned())).is_none());
}

#[test]
fn config_rejects_reparse_point_at_file_name() {
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("target");
    fs::create_dir(&target).unwrap();
    let cfg = root.path().join("config.json");
    let status = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&cfg)
        .arg(&target)
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");
    assert!(
        super::files::read_config(&cfg)
            .unwrap_err()
            .contains("reparse")
    );
    assert!(write_configured_port(&cfg, 19002).is_err());
}

#[test]
fn port_confirmation_requires_consent_and_throttles_retries() {
    let mut last = None;
    let denied = authorize_port_change(&mut last, 12345, 23456, |old, new| {
        assert_eq!((old, new), (12345, 23456));
        false
    });
    assert_eq!(denied, Err("CANCELLED"));
    assert_eq!(
        authorize_port_change(&mut last, 12345, 34567, |_, _| panic!("duplicate prompt")),
        Err("RATE_LIMITED")
    );
    last = Some(Instant::now() - Duration::from_secs(2));
    assert!(authorize_port_change(&mut last, 12345, 23456, |_, _| true).is_ok());
    assert_eq!(
        authorize_port_change(&mut last, 23456, 12345, |_, _| panic!("duplicate prompt")),
        Err("RATE_LIMITED")
    );
}

#[test]
fn m01_release_build_roots_excludes_local_data_fallback() {
    let root = tempfile::tempdir().unwrap();
    let resources = root.path().join("resources");
    let local_data = root.path().join("local_data");
    let rogue_dir = local_data.join(BRIDGE_SUBDIR);
    fs::create_dir_all(&resources).unwrap();
    fs::create_dir_all(&rogue_dir).unwrap();
    fs::write(rogue_dir.join(BRIDGE_EXE), b"MZ-rogue").unwrap();

    let release_roots =
        build_roots_with_fallback(Some(resources.clone()), Some(local_data.clone()), false);
    assert!(release_roots.contains(&resources));
    assert!(
        !release_roots.contains(&local_data),
        "release build roots must not include user-writable local_data"
    );
    assert!(
        find_bridge(release_roots).is_none(),
        "bridge placed under local_data must not be discovered in release mode"
    );

    let debug_roots = build_roots_with_fallback(Some(resources), Some(local_data.clone()), true);
    assert!(debug_roots.contains(&local_data));
}

#[test]
fn m01_verify_bridge_binary_integrity_rejects_mismatch_missing_and_reparse() {
    let root = tempfile::tempdir().unwrap();
    let exe_path = root.path().join(BRIDGE_EXE);
    fs::write(&exe_path, b"MZ-expected-bridge-binary").unwrap();

    let (digest, lock) = sha256_regular_file_locked(&exe_path).unwrap();
    drop(lock);
    assert_eq!(digest.len(), 64);

    // 一致時は許可（大文字 hex も正規化照合）
    let verified = verify_bridge_binary_integrity(&exe_path, &digest).unwrap();
    drop(verified);
    let verified_upper =
        verify_bridge_binary_integrity(&exe_path, &digest.to_ascii_uppercase()).unwrap();
    drop(verified_upper);

    // 不一致・空文字・不正長・非 hex はすべてフェイルクローズで拒否
    let wrong_hash = "0".repeat(64);
    assert!(verify_bridge_binary_integrity(&exe_path, &wrong_hash).is_err());
    assert!(verify_bridge_binary_integrity(&exe_path, "").is_err());
    assert!(verify_bridge_binary_integrity(&exe_path, "deadbeef").is_err());
    assert!(verify_bridge_binary_integrity(&exe_path, &"z".repeat(64)).is_err());

    // 1 バイト改ざんで拒否されること
    fs::write(&exe_path, b"MZ-tampered-bridge-binary").unwrap();
    assert!(verify_bridge_binary_integrity(&exe_path, &digest).is_err());

    // 存在しないファイルは拒否
    assert!(verify_bridge_binary_integrity(&root.path().join("missing.exe"), &digest).is_err());

    // リパースポイント（ジャンクション）は拒否
    let target_dir = root.path().join("target_dir");
    let link_path = root.path().join("reparse_bridge");
    fs::create_dir(&target_dir).unwrap();
    let status = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&link_path)
        .arg(&target_dir)
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");
    assert!(verify_bridge_binary_integrity(&link_path, &digest).is_err());
    let _ = fs::remove_dir(&link_path);

    // build.rs が埋め込んだ同梱バイナリハッシュが sha2::Sha256 実測値と一致すること
    let bundled = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../KonoAsset-Ext")
        .join(BRIDGE_EXE);
    if bundled.is_file() && !BUNDLED_BRIDGE_SHA256.is_empty() {
        let verified_bundled =
            verify_bridge_binary_integrity(&bundled, BUNDLED_BRIDGE_SHA256).unwrap();
        drop(verified_bundled);
    }
}

#[test]
fn m03_write_port_file_rejects_junction_parent_directories() {
    let base = tempfile::tempdir().unwrap();
    let target = base.path().join("outside_target");
    let link = base.path().join("junction_dir");
    fs::create_dir_all(&target).unwrap();
    let status = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&link)
        .arg(&target)
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");

    // ジャンクション直下およびジャンクション配下の未作成サブディレクトリへの書き込みを拒否
    assert!(write_port_file_atomic(&link, 19010).is_err());
    assert!(write_port_file_atomic(&link.join("nested"), 19011).is_err());
    assert!(!target.join("bridge_port.json").exists());
    assert!(!target.join("nested").exists());

    // write_extension_port_file でも local_data がジャンクションなら書き込まない
    let bridge_dir = base.path().join(BRIDGE_SUBDIR);
    let ext_link = bridge_dir.join("extension");
    fs::create_dir_all(&bridge_dir).unwrap();
    let ext_status = Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j"])
        .arg(&ext_link)
        .arg(&target)
        .output()
        .unwrap();
    assert!(ext_status.status.success(), "{ext_status:?}");

    let warning = write_extension_port_file(&bridge_dir, Some(&link), 19012);
    assert!(
        warning.is_some(),
        "extension junction sync failure should report warning"
    );
    assert!(!target.join("bridge_port.json").exists());

    let _ = fs::remove_dir(&ext_link);
    let _ = fs::remove_dir(&link);
}

#[test]
fn configured_tokens_reject_crlf_nul_and_control_characters() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(BRIDGE_SUBDIR);
    let plugin_dir = dir.join("plugin_data");
    fs::create_dir_all(&plugin_dir).unwrap();
    fs::write(dir.join(BRIDGE_EXE), b"MZ").unwrap();
    let cfg = plugin_dir.join("config.json");

    for field in ["api_token", "mcp_token"] {
        for bad in [
            "tok\r\nX-Injected: 1",
            "tok\nline2",
            "tok\rline2",
            "tok\0nul",
            "tok\x07bell",
            "tok\x1fctrl",
        ] {
            fs::write(
                &cfg,
                serde_json::json!({ field: bad }).to_string(),
            )
            .unwrap();
            assert_eq!(
                read_configured_field_in_roots([root.path().to_owned()], None, field),
                None,
                "field {field} with {bad:?} must be rejected"
            );
        }

        fs::write(
            &cfg,
            serde_json::json!({ field: "valid-token_abc123" }).to_string(),
        )
        .unwrap();
        assert_eq!(
            read_configured_field_in_roots([root.path().to_owned()], None, field).as_deref(),
            Some("valid-token_abc123")
        );
    }
}

#[test]
fn probe_bridge_port_rejects_unauthenticated_health_spoof_and_requires_hmac_or_managed_port() {
    // 1. 偽装サーバー: /api/health が ok=true, service="konoasset-bridge" を返すが challengeProof がない
    let spoof = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let spoof_port = spoof.local_addr().unwrap().port();
    let h_spoof = std::thread::spawn(move || {
        // is_tcp_open + probe の 2 接続×2 テストケース分を応答
        for _ in 0..4 {
            if let Ok((mut stream, _)) = spoof.accept() {
                let mut req = [0u8; 512];
                let _ = stream.read(&mut req);
                let body = r#"{"ok":true,"service":"konoasset-bridge","version":"0.1.0-beta.2"}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        }
    });

    // トークンありで challengeProof がない偽サーバーは OccupiedByOther (is_available=false)
    let res_with_tok = probe_verified_bridge_port(spoof_port, Some("secret-token"), None);
    assert_eq!(res_with_tok.state, BridgePortState::OccupiedByOther);
    assert!(!res_with_tok.is_available);

    // トークンなし・管理下ポートでもない偽サーバーも OccupiedByOther (is_available=false)
    let res_unmanaged = probe_verified_bridge_port(spoof_port, None, None);
    assert_eq!(res_unmanaged.state, BridgePortState::OccupiedByOther);
    assert!(!res_unmanaged.is_available);
    drop(h_spoof);

    // 2. 正規ブリッジ模擬サーバー: challenge を読み取り正しい HMAC-SHA256 を返す
    let real = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let real_port = real.local_addr().unwrap().port();
    let token = "verified-bridge-token-123";
    let h_real = std::thread::spawn(move || {
        for _ in 0..5 {
            if let Ok((mut stream, _)) = real.accept() {
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(500)));
                let mut req = [0u8; 1024];
                let n = stream.read(&mut req).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let text = String::from_utf8_lossy(&req[..n]);
                let first_line = text.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("");
                let challenge = path
                    .split_once("challenge=")
                    .map(|(_, c)| c)
                    .unwrap_or("");
                let proof = hmac_sha256_hex(
                    token.as_bytes(),
                    format!("konoasset-bridge-health-v1:{challenge}:{real_port}").as_bytes(),
                );
                let body = serde_json::json!({
                    "ok": true,
                    "service": "konoasset-bridge",
                    "version": "0.1.0-beta.2",
                    "challengeProof": proof
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        }
    });

    assert_eq!(
        probe_konoasset_health_with_challenge(real_port, token).as_deref(),
        Some("0.1.0-beta.2")
    );
    let ok_res = probe_verified_bridge_port(real_port, Some(token), None);
    assert_eq!(ok_res.state, BridgePortState::OccupiedByBridge);
    assert!(ok_res.is_available);
    assert_eq!(ok_res.bridge_version.as_deref(), Some("0.1.0-beta.2"));

    // 別トークンでの照合は必ず失敗し OccupiedByOther に倒れる
    let wrong_tok_res = probe_verified_bridge_port(real_port, Some("wrong-token"), None);
    assert_eq!(wrong_tok_res.state, BridgePortState::OccupiedByOther);
    assert!(!wrong_tok_res.is_available);
    let _ = h_real.join();
}

#[test]
fn find_bridge_and_safe_path_separate_os_verbatim_from_external_input() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(BRIDGE_SUBDIR);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(BRIDGE_EXE), b"MZ").unwrap();

    // Tauri の resource_dir() が Windows で返す `\\?\C:\...` 形式を再現する
    let verbatim_root = fs::canonicalize(root.path()).unwrap();
    assert!(
        verbatim_root.to_string_lossy().starts_with(r"\\?\"),
        "expected canonicalize to produce verbatim prefix: {verbatim_root:?}"
    );
    // 外部入力向け validate_local_safe_dir は Verbatim 形式を厳格に拒否したままにする
    assert!(validate_local_safe_dir(&verbatim_root).is_err());
    // OS 境界向け validate_os_local_safe_dir は安全な VerbatimDisk のみ正規化して受理する
    let normalized =
        validate_os_local_safe_dir(&verbatim_root).expect("os verbatim disk should be accepted");
    assert!(!normalized.to_string_lossy().starts_with(r"\\?\"));

    let bridge = find_bridge([verbatim_root]).expect("bridge should be found from verbatim root");
    assert!(!bridge.dir.to_string_lossy().starts_with(r"\\?\"));
    let local = root.path().join("local_data");
    let cfg = config_path(&bridge.dir, Some(local))
        .expect("config_path must succeed after normalizing verbatim disk prefix");
    assert!(!cfg.to_string_lossy().starts_with(r"\\?\"));

    // UNC / デバイスパス / トラバーサル / Win32正規化バイパスになり得る Verbatim パスは
    // 無変換のまま返し、外部入力向け・OS 向けの両方で拒否されること
    for keep_raw in [
        r"\\?\UNC\server\share\dir",
        r"\\.\C:\Windows",
        r"\\server\share\dir",
        r"\\?\C:\foo\..\bar",
        r"\\?\C:\foo\.\bar",
        r"\\?\C:\foo/bar",
        r"\\?\C:\foo.\bar",
        r"\\?\C:\foo \bar",
        r"\\?\C:\foo\NUL\bar",
        r"\\?\C:\foo\CON.txt",
        r"\\?\C:\foo\bar:stream",
    ] {
        let p = PathBuf::from(keep_raw);
        assert_eq!(
            normalize_os_local_path(p.clone()),
            p,
            "unsafe verbatim path must not be stripped: {keep_raw}"
        );
        assert!(validate_local_safe_dir(&p).is_err());
        assert!(validate_os_local_safe_dir(&p).is_err());
    }
}

#[test]
fn terminal_start_exit_codes_report_external_bridge_conflict_immediately() {
    assert!(is_terminal_start_exit_code(EXIT_ADDR_IN_USE));
    assert!(is_terminal_start_exit_code(EXIT_ALREADY_RUNNING));
    assert!(!is_terminal_start_exit_code(0));
    assert!(!is_terminal_start_exit_code(1));

    let dup_msg = start_failure_message(EXIT_ALREADY_RUNNING, 18321, 18323);
    assert!(dup_msg.contains("already running"), "msg={dup_msg}");
    assert!(dup_msg.contains("Start_Bridge.bat"), "msg={dup_msg}");

    let addr_msg = start_failure_message(EXIT_ADDR_IN_USE, 18321, 18321);
    assert!(addr_msg.contains("18321"), "msg={addr_msg}");

    let timeout_msg = start_failure_message(0, 18321, 18323);
    assert!(timeout_msg.contains("18323"), "msg={timeout_msg}");
}
