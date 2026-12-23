use std::{
    fs::{self, OpenOptions},
    net::TcpStream,
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
const BRIDGE_EXE: &str = "KonoAsset-Bridge.exe";

struct Bridge {
    dir: PathBuf,
    exe: bool,
    source: bool,
}

fn find_bridge(roots: impl IntoIterator<Item = PathBuf>) -> Option<Bridge> {
    roots.into_iter().find_map(|root| {
        // 起点だけを正規化し、そこから先の実体が指定した相対位置にあることを確認する。
        let dir = root.join("KonoAsset-Ext");
        let expected = root.canonicalize().ok()?.join("KonoAsset-Ext");
        if dir.canonicalize().ok()? != expected {
            return None;
        }
        let local_file = |name: &str| {
            let file = dir.join(name);
            file.is_file()
                && file
                    .canonicalize()
                    .is_ok_and(|path| path == expected.join(name))
        };
        let exe = local_file(BRIDGE_EXE);
        let source = dir
            .join("backend")
            .canonicalize()
            .is_ok_and(|path| path == expected.join("backend"))
            && local_file(r"backend\__init__.py")
            && local_file(r"backend\server.py");
        (exe || source).then_some(Bridge { dir, exe, source })
    })
}

fn python_commands(mut usable: impl FnMut(&str, &[&str]) -> bool) -> impl Iterator<Item = Command> {
    [("py", &["-3"][..]), ("python", &[][..])]
        .into_iter()
        .filter_map(move |(bin, args)| {
            if !usable(bin, args) {
                return None;
            }
            let mut command = Command::new(bin);
            command
                .args(args)
                .args(["-B", "-E", "-m", "backend.server"]);
            Some(command)
        })
}

fn python_usable(bin: &str, args: &[&str]) -> bool {
    // ランチャーだけがある場合もある。サーバーを起動する前に処理系を確認する。
    Command::new(bin)
        .args(args)
        .args([
            "-B",
            "-I",
            "-S",
            "-c",
            "import sqlite3,sys; sys.exit(sys.version_info < (3,9))",
        ])
        .env_remove("KAP_DEV_SERVER")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn config_path(dir: &Path, local_data: Option<PathBuf>) -> PathBuf {
    let portable = dir.join("plugin_data/config.json");
    let Some(local_data) = local_data else {
        return portable;
    };
    let fallback = local_data.join("bridge_data/config.json");
    if portable.is_file() {
        return portable;
    }
    if fallback.is_file() {
        return fallback;
    }
    // 初回のみ書き込み可否を調べる。既存のファイルは開かない。
    let data = dir.join("plugin_data");
    if fs::create_dir_all(&data).is_ok()
        && OpenOptions::new()
            .create_new(true)
            .write(true)
            .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
            .open(data.join(format!(".write_probe_{}", std::process::id())))
            .is_ok()
    {
        portable
    } else {
        fallback
    }
}

fn bridge_commands(
    dir: &Path,
    exe: bool,
    source: bool,
    usable: impl FnMut(&str, &[&str]) -> bool,
) -> Vec<Command> {
    let native = exe.then(|| Command::new(dir.join(BRIDGE_EXE)));
    let python = source
        .then(|| python_commands(usable))
        .into_iter()
        .flatten();
    native.into_iter().chain(python).collect()
}

pub fn run(resources: Option<PathBuf>, local_data: Option<PathBuf>) {
    if TcpStream::connect_timeout(&([127, 0, 0, 1], 18321).into(), Duration::from_millis(150))
        .is_ok()
    {
        return;
    }

    // 開発時はソースを優先。配布時は同梱リソースとポータブル版の exe 直下のみ。
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_owned));
    let roots = resources.into_iter().chain(exe_dir);
    #[cfg(debug_assertions)]
    let roots =
        std::iter::once(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")).chain(roots);
    let Some(Bridge { dir, exe, source }) = find_bridge(roots) else {
        log::info!("KonoAsset-Ext not found; skipping bridge auto-start");
        return;
    };
    let config = config_path(&dir, local_data);
    for mut command in bridge_commands(&dir, exe, source, python_usable) {
        command.env_remove("KAP_DEV_SERVER");
        #[cfg(debug_assertions)]
        command.env("KAP_DEV_SERVER", "1");
        let child = command
            .arg("--config")
            .arg(&config)
            .arg("--parent-stdin")
            .current_dir(&dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
        let mut child = match child {
            Ok(child) => child,
            Err(err) => {
                log::warn!("Failed to start {:?}: {err}", command.get_program());
                continue;
            }
        };
        // wait() は stdin を閉じるため、書き込み側を別に保持する。
        // アプリ終了時の EOF は py 経由でもこの子だけに届く。
        let _parent_pipe = child.stdin.take();
        match child.wait() {
            Ok(status) if status.success() => return,
            Ok(status) => log::warn!("Bridge exited with {status}"),
            Err(err) => log::warn!("Could not wait for bridge: {err}"),
        }
        return;
    }
    log::warn!("No usable bridge executable or Python interpreter found");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_checks_declared_roots() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("KonoAsset-Ext");
        fs::create_dir_all(dir.join("backend")).unwrap();
        fs::write(dir.join("backend/__init__.py"), "").unwrap();
        fs::write(dir.join("backend/server.py"), "").unwrap();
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
        fs::create_dir_all(other.join("backend")).unwrap();
        fs::write(other.join(BRIDGE_EXE), "").unwrap();
        fs::write(other.join("backend/__init__.py"), "").unwrap();
        fs::write(other.join("backend/server.py"), "").unwrap();
        for relative in ["KonoAsset-Ext", r"KonoAsset-Ext\backend"] {
            let app = tempfile::tempdir_in(root.path()).unwrap();
            let link = app.path().join(relative);
            fs::create_dir_all(link.parent().unwrap()).unwrap();
            let target = if relative.ends_with("backend") {
                other.join("backend")
            } else {
                other.clone()
            };
            let result = Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/j"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap();
            assert!(result.status.success(), "{result:?}");
            assert!(find_bridge([app.path().to_owned()]).is_none());
        }
    }

    #[test]
    fn probes_only_until_a_usable_interpreter_is_found() {
        for expected in ["py", "python"] {
            let mut probes = Vec::new();
            let command = python_commands(|bin, _| {
                probes.push(bin.to_owned());
                bin == expected
            })
            .next()
            .unwrap();
            assert_eq!(command.get_program(), expected);
            assert!(command.get_args().any(|arg| arg == "-B"));
            assert_eq!(probes.len(), if expected == "py" { 1 } else { 2 });
        }
        assert!(python_commands(|_, _| false).next().is_none());
    }

    #[test]
    fn reuses_existing_config_before_probing() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let local = Some(dir.join("local"));
        let fallback = dir.join("local/bridge_data/config.json");
        let portable = dir.join("plugin_data/config.json");
        assert_eq!(config_path(dir, local.clone()), portable);
        fs::create_dir_all(fallback.parent().unwrap()).unwrap();
        fs::write(&fallback, "{}").unwrap();
        assert_eq!(config_path(dir, local.clone()), fallback);
        fs::write(&portable, "{}").unwrap();
        assert_eq!(config_path(dir, local), portable);
    }

    #[test]
    fn finds_standalone_bridge_exe_without_python_backend() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("KonoAsset-Ext");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(BRIDGE_EXE), "").unwrap();
        let bridge = find_bridge([root.path().to_owned()]).unwrap();
        assert_eq!(bridge.dir, dir);
        assert!(bridge.exe);
        assert!(!bridge.source);
    }

    #[test]
    fn prefers_bridge_exe_when_both_exe_and_python_exist() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("KonoAsset-Ext");
        fs::create_dir_all(dir.join("backend")).unwrap();
        fs::write(dir.join(BRIDGE_EXE), "").unwrap();
        fs::write(dir.join("backend/__init__.py"), "").unwrap();
        fs::write(dir.join("backend/server.py"), "").unwrap();
        let bridge = find_bridge([root.path().to_owned()]).unwrap();
        assert!(bridge.exe);
        assert!(bridge.source);
        let cmds = bridge_commands(&bridge.dir, bridge.exe, bridge.source, |bin, _| bin == "python");
        assert_eq!(cmds.len(), 2);
        assert_eq!(cmds[0].get_program(), dir.join(BRIDGE_EXE).as_os_str());
        assert_eq!(cmds[1].get_program(), "python");
        let solo = bridge_commands(&bridge.dir, true, false, |_, _| true);
        assert_eq!(solo.len(), 1);
        assert_eq!(solo[0].get_program(), dir.join(BRIDGE_EXE).as_os_str());
    }
}
