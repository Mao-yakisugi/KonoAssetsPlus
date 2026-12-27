#[cfg(test)]
mod plugin_data_dir_tests {
    use super::super::*;

    #[test]
    fn patch_rejects_invalid_plugin_and_konoasset_data_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let base_dir = tmp.path().to_string_lossy().to_string();
        let cfg = json!({
            "konoasset_data_dir": base_dir,
            "plugin_data_dir": base_dir,
        });
        let parent_dir = tmp.path().join("..").join("escape");
        let missing_dir = tmp.path().join("does_not_exist");
        let valid_dir = tmp.path().join("sub");
        fs::create_dir_all(&valid_dir).unwrap();

        for key in ["plugin_data_dir", "konoasset_data_dir"] {
            assert!(patch(&cfg, &json!({ key: "" })).is_err());
            assert!(patch(&cfg, &json!({ key: "relative/path" })).is_err());
            assert!(patch(&cfg, &json!({ key: parent_dir.to_string_lossy() })).is_err());
            assert!(patch(&cfg, &json!({ key: missing_dir.to_string_lossy() })).is_err());
            assert!(patch(&cfg, &json!({ key: valid_dir.to_string_lossy() })).is_ok());
        }
    }

    #[test]
    fn validate_dir_path_accepts_tempdir_and_leaves_no_probe() {
        let dir = tempfile::tempdir().unwrap();
        validate_dir_path("plugin_data_dir", dir.path().to_str().unwrap(), true).unwrap();
        let entries: Vec<_> = fs::read_dir(dir.path()).unwrap().collect();
        assert!(
            entries.is_empty(),
            "write probe left stray files: {entries:?}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn validate_dir_path_rejects_unc_and_device_paths() {
        for bad in [
            r"\\server\share\dir",
            "//server/share/dir",
            r"\\?\UNC\server\share\dir",
            r"\\.\C:\Windows",
            r"\\?\C:\Windows",
        ] {
            assert!(
                validate_dir_path("plugin_data_dir", bad, false).is_err(),
                "should reject {bad}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn validate_dir_path_rejects_junction() {
        let base = tempfile::tempdir().unwrap();
        let target = base.path().join("target");
        let link = base.path().join("junction");
        fs::create_dir(&target).unwrap();
        let status = std::process::Command::new("cmd")
            .args([
                "/d",
                "/c",
                "mklink",
                "/j",
                link.to_str().unwrap(),
                target.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success(), "mklink /j failed");
        let res = validate_dir_path("plugin_data_dir", link.to_str().unwrap(), false);
        let child_res = validate_dir_path(
            "plugin_data_dir",
            link.join("nested").to_str().unwrap(),
            false,
        );
        let _ = fs::remove_dir(&link);
        assert!(res.is_err(), "junction must be rejected");
        assert!(child_res.is_err(), "child under junction must be rejected");
    }

    #[cfg(unix)]
    #[test]
    fn validate_dir_path_rejects_symlink() {
        let base = tempfile::tempdir().unwrap();
        let target = base.path().join("target");
        let link = base.path().join("symlink");
        fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let res = validate_dir_path("plugin_data_dir", link.to_str().unwrap(), false);
        assert!(res.is_err(), "symlink must be rejected");
    }

    #[test]
    fn patch_validates_watch_dirs_and_unity_projects_on_production_port() {
        let tmp = tempfile::tempdir().unwrap();
        let base_dir = tmp.path().to_string_lossy().to_string();
        let valid_watch = tmp.path().join("watch");
        let valid_unity = tmp.path().join("unity");
        fs::create_dir_all(&valid_watch).unwrap();
        fs::create_dir_all(&valid_unity).unwrap();

        let cfg = json!({
            "port": 18321,
            "konoasset_data_dir": base_dir,
            "plugin_data_dir": base_dir,
            "watch_dirs": [],
            "unity_projects": [],
        });

        let parent_dir = tmp.path().join("..").join("escape");
        let missing_dir = tmp.path().join("does_not_exist");

        for bad in [
            "",
            "relative/dir",
            parent_dir.to_string_lossy().as_ref(),
            missing_dir.to_string_lossy().as_ref(),
        ] {
            assert!(
                patch(&cfg, &json!({ "watch_dirs": [bad] })).is_err(),
                "watch_dirs should reject {bad}"
            );
            assert!(
                patch(
                    &cfg,
                    &json!({ "unity_projects": [{ "name": "P", "path": bad }] })
                )
                .is_err(),
                "unity_projects should reject {bad}"
            );
        }

        #[cfg(windows)]
        for bad in [
            r"\\server\share\dir",
            "//server/share/dir",
            r"\\?\UNC\server\share\dir",
            r"\\.\C:\Windows",
            r"\\?\C:\Windows",
        ] {
            assert!(
                patch(&cfg, &json!({ "watch_dirs": [bad] })).is_err(),
                "watch_dirs should reject UNC/device path {bad}"
            );
            assert!(
                patch(
                    &cfg,
                    &json!({ "unity_projects": [{ "name": "P", "path": bad }] })
                )
                .is_err(),
                "unity_projects should reject UNC/device path {bad}"
            );
        }

        #[cfg(windows)]
        {
            let target = tmp.path().join("jtarget");
            let link = tmp.path().join("jlink");
            fs::create_dir_all(&target).unwrap();
            let status = std::process::Command::new("cmd")
                .args([
                    "/d",
                    "/c",
                    "mklink",
                    "/j",
                    link.to_str().unwrap(),
                    target.to_str().unwrap(),
                ])
                .status()
                .unwrap();
            assert!(status.success(), "mklink /j failed");
            let watch_res = patch(&cfg, &json!({ "watch_dirs": [link.to_string_lossy()] }));
            let unity_res = patch(
                &cfg,
                &json!({ "unity_projects": [{ "name": "J", "path": link.to_string_lossy() }] }),
            );
            let _ = fs::remove_dir(&link);
            assert!(watch_res.is_err(), "watch_dirs must reject junction");
            assert!(unity_res.is_err(), "unity_projects must reject junction");
        }

        assert!(
            patch(
                &cfg,
                &json!({ "watch_dirs": [valid_watch.to_string_lossy()] })
            )
            .is_ok()
        );
        assert!(
            patch(
                &cfg,
                &json!({ "unity_projects": [{ "name": "Main", "path": valid_unity.to_string_lossy() }] })
            )
            .is_ok()
        );
        assert!(patch(&cfg, &json!({ "watch_dirs": [], "unity_projects": [] })).is_ok());
    }

    #[test]
    fn load_preserves_valid_allowlists_and_rejects_invalid_entries() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cfg_path = dir.path().join("config.json");
        let mut raw = defaults();
        raw["konoasset_data_dir"] = json!(dir.path());
        raw["plugin_data_dir"] = json!(dir.path());
        raw["allowed_extension_ids"] = json!(["abcdef", "chrome-extension://abcdefghijklmnop"]);
        raw["mcp_trusted_native_readonly_tools"] = json!(["plugin.demo.inspect", "plugin.foo.foo"]);
        save(&cfg_path, &raw)?;

        let loaded = load(&cfg_path)?;
        assert_eq!(
            loaded["allowed_extension_ids"],
            json!(["abcdef", "chrome-extension://abcdefghijklmnop"])
        );
        assert_eq!(
            loaded["mcp_trusted_native_readonly_tools"],
            json!(["plugin.demo.inspect", "plugin.foo.foo"])
        );

        for bad_ext in [
            json!("not-an-array"),
            json!([123]),
            json!([""]),
            json!(["bad@ext"]),
            json!(["{uuid}"]),
            json!(["https://evil.example"]),
            json!(["chrome-extension://foo/bar"]),
            json!([".."]),
            json!(["a..b"]),
        ] {
            let mut bad = raw.clone();
            bad["allowed_extension_ids"] = bad_ext;
            save(&cfg_path, &bad)?;
            assert!(load(&cfg_path).is_err());
        }

        for bad_tool in [
            json!("not-an-array"),
            json!([42]),
            json!([""]),
            json!(["demo.inspect"]),
            json!(["plugin.onlyone"]),
            json!(["plugin..empty"]),
            json!(["plugin.demo.*"]),
            json!(["plugin.demo.bad name"]),
        ] {
            let mut bad = raw.clone();
            bad["mcp_trusted_native_readonly_tools"] = bad_tool;
            save(&cfg_path, &bad)?;
            assert!(load(&cfg_path).is_err());
        }
        Ok(())
    }
}
