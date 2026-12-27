use super::{
    MINIMIZED_ARG, PersistedTraySettings, TraySettings,
    autostart::{build_autostart_command, decode_reg_sz_utf16, matches_autostart_command},
    has_minimized_arg, read_persisted_settings, should_show_tray_icon, should_start_minimized,
    write_persisted_settings,
};
use std::path::Path;

#[test]
fn minimized_arg_ignores_argv0_and_matches_exact_flag() {
    assert!(!has_minimized_arg(&["KonoAsset+Plus.exe"]));
    assert!(!has_minimized_arg(&["--minimized"]));
    assert!(!has_minimized_arg(&["KonoAsset+Plus.exe", "--minimized=1"]));
    assert!(has_minimized_arg(&["KonoAsset+Plus.exe", MINIMIZED_ARG]));
    assert!(has_minimized_arg(&[
        "KonoAsset+Plus.exe",
        "--foo",
        MINIMIZED_ARG
    ]));
}

#[test]
fn autostart_command_builds_quoted_local_exe_with_minimized_flag() {
    let cmd = build_autostart_command(Path::new(
        r"\\?\C:\Program Files\KonoAsset+Plus\KonoAsset+Plus.exe",
    ))
    .expect("valid verbatim disk path");
    assert_eq!(
        cmd,
        "\"C:\\Program Files\\KonoAsset+Plus\\KonoAsset+Plus.exe\" --minimized"
    );

    let plain = build_autostart_command(Path::new(r"D:\Apps\KonoAssetPlus.EXE"))
        .expect("valid plain disk path");
    assert_eq!(plain, "\"D:\\Apps\\KonoAssetPlus.EXE\" --minimized");
}

#[test]
fn autostart_command_rejects_unsafe_paths() {
    for bad in [
        "",
        r"\\server\share\KonoAsset+Plus.exe",
        r"\\?\UNC\server\share\KonoAsset+Plus.exe",
        r"relative\KonoAsset+Plus.exe",
        r"C:\Tools\..\KonoAsset+Plus.exe",
        "C:\\Tools\\bad\"quote\\KonoAsset+Plus.exe",
        "C:\\Tools\\bad\nline\\KonoAsset+Plus.exe",
        r"C:\Tools\KonoAsset+Plus.bat",
    ] {
        assert!(
            build_autostart_command(Path::new(bad)).is_err(),
            "expected error for {bad:?}"
        );
    }
}

#[test]
fn start_minimized_decision_respects_setup_deeplink_and_no_ext() {
    let disabled = TraySettings::default();
    let enabled = TraySettings {
        minimize_to_tray: false,
        start_minimized: true,
        launch_on_windows_startup: false,
    };
    let normal_args = ["KonoAsset+Plus.exe"];
    let min_args = ["KonoAsset+Plus.exe", "--minimized"];

    if cfg!(all(windows, not(feature = "e2e"))) {
        assert!(!should_start_minimized(&disabled, &normal_args, false, false, false));
        assert!(should_start_minimized(&disabled, &min_args, false, false, false));
        assert!(should_start_minimized(&enabled, &normal_args, false, false, false));
        assert!(!should_start_minimized(&enabled, &min_args, true, false, false));
        assert!(!should_start_minimized(&enabled, &min_args, false, true, false));
        assert!(!should_start_minimized(&enabled, &min_args, false, false, true));
    } else {
        assert!(!should_start_minimized(&enabled, &min_args, false, false, false));
    }
}

#[test]
fn tray_icon_visibility_tracks_settings_and_hidden_window() {
    let off = TraySettings::default();
    assert!(!should_show_tray_icon(&off, false));
    assert!(should_show_tray_icon(&off, true));

    let close_to_tray = TraySettings {
        minimize_to_tray: true,
        ..off
    };
    assert!(should_show_tray_icon(&close_to_tray, false));

    let startup_only = TraySettings {
        launch_on_windows_startup: true,
        ..off
    };
    assert!(should_show_tray_icon(&startup_only, false));
}

#[test]
fn persisted_tray_settings_round_trip() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let path = tmp.path().join("plus_tray_settings.json");
    assert_eq!(read_persisted_settings(&path), PersistedTraySettings::default());

    let expected = PersistedTraySettings {
        minimize_to_tray: true,
        start_minimized: true,
    };
    write_persisted_settings(&path, expected).expect("write settings");
    assert_eq!(read_persisted_settings(&path), expected);
}

#[test]
fn autostart_registry_matching_detects_stale_or_mismatched_paths() {
    let expected = "\"C:\\Apps\\KonoAsset+Plus\\KonoAsset+Plus.exe\" --minimized";
    assert!(matches_autostart_command(expected, expected));
    assert!(matches_autostart_command(
        "  \"c:\\apps\\konoasset+plus\\konoasset+plus.exe\" --minimized  ",
        expected
    ));
    // 別ディレクトリ（古いビルド・移動前の場所）や引数違いは不一致として検知する
    assert!(!matches_autostart_command(
        "\"D:\\OldFolder\\KonoAsset+Plus.exe\" --minimized",
        expected
    ));
    assert!(!matches_autostart_command(
        "\"C:\\Apps\\KonoAsset+Plus\\KonoAsset+Plus.exe\"",
        expected
    ));
    assert!(!matches_autostart_command("", expected));

    let utf16_bytes: Vec<u8> = expected
        .encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(u16::to_le_bytes)
        .collect();
    assert_eq!(
        decode_reg_sz_utf16(&utf16_bytes).as_deref(),
        Some(expected)
    );
    assert_eq!(decode_reg_sz_utf16(&[]), None);
    assert_eq!(decode_reg_sz_utf16(&[0, 0]), None);
    assert_eq!(decode_reg_sz_utf16(&[1]), None);
}
