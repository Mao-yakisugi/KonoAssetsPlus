use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::Value;
use std::{
    env, io,
    path::PathBuf,
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(super) struct Process {
    pub child: Child,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
}

impl Process {
    pub(super) fn spawn(command: &mut Command) -> io::Result<Self> {
        #[cfg(windows)]
        {
            let (child, job) = super::job::spawn(command)?;
            Ok(Self {
                child,
                job: Some(job),
            })
        }
        #[cfg(not(windows))]
        {
            command.spawn().map(|child| Self { child })
        }
    }

    pub fn launch(id: &str, port: u16, spec: &Value) -> Result<Self> {
        let dir = dunce::canonicalize(spec["pluginDir"].as_str().context("Missing pluginDir")?)?;
        let entry = dunce::canonicalize(spec["entryPath"].as_str().context("Missing entryPath")?)?;
        ensure!(
            entry.starts_with(&dir) && entry.is_file(),
            "Invalid plugin entry"
        );
        let backend = &spec["backend"];
        let mut command = match backend["runner"].as_str() {
            Some("python") => {
                let mut cmd = python(runtime)?;
                cmd.arg("-u").arg(&entry);
                cmd
            }
            Some("node") => {
                let mut cmd =
                    filtered(runtime("node").context("Node.js runtime not found in PATH")?);
                cmd.arg(&entry);
                cmd
            }
            Some("executable") => {
                ensure!(
                    entry
                        .extension()
                        .and_then(|v| v.to_str())
                        .is_some_and(|s| s.eq_ignore_ascii_case("exe")),
                    "Expected an .exe plugin entry"
                );
                filtered(entry)
            }
            _ => bail!("Unsupported runner"),
        };
        for arg in backend["args"].as_array().into_iter().flatten() {
            command.arg(arg.as_str().context("Invalid plugin argument")?);
        }

        let mut token = [0u8; 24];
        getrandom::fill(&mut token).map_err(|e| anyhow::anyhow!("{e}"))?;
        command
            .current_dir(dir)
            .env("KAP_PLUGIN_ID", id)
            .env("KAP_BRIDGE_URL", format!("http://127.0.0.1:{port}"))
            .env("KAP_PLUGIN_TOKEN", URL_SAFE_NO_PAD.encode(token))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        Ok(Self::spawn(&mut command)?)
    }

    pub fn exit(&mut self) -> Option<ExitStatus> {
        let status = self.child.try_wait().ok().flatten()?;
        #[cfg(windows)]
        self.job.take();
        Some(status)
    }

    pub fn stop(&mut self) -> Option<i32> {
        #[cfg(windows)]
        self.job.take();
        let _ = self.child.kill();
        self.child.wait().ok()?.code()
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.stop();
    }
}

fn filtered(executable: PathBuf) -> Command {
    let mut cmd = Command::new(executable);
    cmd.env_clear();
    for key in [
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "LANG",
        "LC_ALL",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd.env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
    cmd
}

// Search the bridge's PATH before changing cwd. Never resolve a runner or
// a shell script from the plugin's directory via Windows executable lookup.
fn runtime(name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    env::split_paths(&env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(&file))
        .find(|p| p.is_file())
}

fn python(mut find: impl FnMut(&'static str) -> Option<PathBuf>) -> Result<Command> {
    for name in ["py", "python", "python3"] {
        let Some(path) = find(name) else { continue };
        let command = || {
            let mut cmd = filtered(path.clone());
            if name == "py" {
                cmd.arg("-3");
            }
            cmd
        };
        // A launcher, alias or Python 2 in PATH need not provide Python 3.
        let mut probe = command();
        probe
            .args([
                "-I",
                "-S",
                "-c",
                "import sys;sys.exit(sys.version_info[0] != 3)",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let Ok(mut process) = Process::spawn(&mut probe) else {
            continue;
        };
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Some(status) = process.exit() {
                if status.success() {
                    return Ok(command());
                }
                break;
            }
            thread::sleep(Duration::from_millis(15));
        }
    }
    bail!(
        "Python 3 が見つかりません。Python 3 をインストールし、py、python または python3 を PATH に追加してください。"
    )
}

#[test]
fn missing_python_reports_how_to_install_it() {
    let mut looked_up = Vec::new();
    let err = python(|name| {
        looked_up.push(name);
        None
    })
    .unwrap_err();
    assert_eq!(looked_up, ["py", "python", "python3"]);
    assert!(err.to_string().contains("Python 3 をインストール"));
}
