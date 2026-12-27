use super::*;

#[test]
fn stop_interrupts_calls_and_failures_belong_to_one_process() {
    use std::{
        env,
        io::{self, Write},
        process::{Command, Stdio},
        thread,
    };
    if env::var_os("KAP_TEST_RPC_WORKER").is_some() {
        let mut out = io::stdout().lock();
        for line in io::stdin().lines() {
            let msg: Value = serde_json::from_str(&line.unwrap()).unwrap();
            if msg["params"]["arguments"]["wait"] == true {
                writeln!(out, "waiting").unwrap();
            } else {
                let reply =
                    json!({"id":msg["id"],"error":{"code":-32000,"message":"fixture failure"}});
                writeln!(out, "{reply}").unwrap();
            }
            out.flush().unwrap();
        }
        return;
    }
    let manager = Manager::new(1);
    let launch = || {
        let mut cmd = Command::new(env::current_exe().unwrap());
        cmd.arg("--exact")
            .arg(
                concat!(
                    module_path!(),
                    "::stop_interrupts_calls_and_failures_belong_to_one_process"
                )
                .split_once("::")
                .unwrap()
                .1,
            )
            .env("KAP_TEST_RPC_WORKER", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut process = Process::spawn(&mut cmd).unwrap();
        let rpc = Arc::new(Rpc::connect(&mut process.child, true).unwrap());
        let plugin = Plugin {
            process,
            rpc,
            started: String::new(),
            transport: "stdio".into(),
            tools: Some(vec![json!({"localName":"echo"})]),
            error: None,
            stopped: false,
        };
        manager
            .state
            .lock()
            .unwrap()
            .plugins
            .insert("fixture".into(), plugin);
    };
    launch();
    let prepare = || manager.prepare_call("fixture", "echo").unwrap();
    let stale = prepare();
    let waiting = prepare();
    let blocked = thread::spawn(move || waiting(&json!({"wait":true})));
    let deadline = Instant::now() + Duration::from_secs(4);
    while !manager.logs("fixture")["logs"]
        .to_string()
        .contains("waiting")
    {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
    manager.stop("fixture");
    assert!(
        blocked
            .join()
            .unwrap()
            .unwrap_err()
            .to_string()
            .contains("closed")
    );
    launch();
    assert!(
        stale(&json!({}))
            .unwrap_err()
            .to_string()
            .contains("closed")
    );
    for n in 1..=3 {
        assert!(
            prepare()(&json!({}))
                .unwrap_err()
                .to_string()
                .contains("fixture failure")
        );
        assert_eq!(manager.status()["fixture"]["running"], n < 3);
    }
    assert!(manager.state.lock().unwrap().check("fixture").is_err());
}

#[test]
fn failures_are_isolated_and_expire() {
    let manager = Manager::new(1234);
    for _ in 0..3 {
        assert!(manager.launch_spec("bad", &Value::Null).is_err());
    }
    let mut state = manager.state.lock().unwrap();
    assert!(
        state
            .check("bad")
            .unwrap_err()
            .to_string()
            .contains("circuit breaker open")
    );
    assert!(state.check("other").is_ok());
    state.failures.get_mut("bad").unwrap()[0] = Instant::now() - Duration::from_secs(61);
    assert!(state.check("bad").is_ok());
}

#[test]
fn bounded_log_keeps_recent_lines_and_unicode() {
    let logs = rpc::Logs::default();
    for n in 0..205 {
        logs.add("stdout", &n.to_string());
    }
    logs.add("stderr", &"あ".repeat(1002));
    let lines = logs.0.lock().unwrap();
    assert_eq!(lines.len(), 200);
    assert!(lines[0].ends_with("[stdout] 6"));
    assert!(lines[199].ends_with(&"あ".repeat(1000)));
    assert!(!lines[199].ends_with(&"あ".repeat(1001)));
}

#[cfg(windows)]
#[test]
fn forced_bridge_exit_terminates_job_tree() {
    use std::{
        env, fs,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::Command,
        thread,
    };
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    };
    // Recursively launch only this test, simulating the bridge, a native
    // executable and its child. No installed plugins or interpreters required.
    let worker = |mode: &str| {
        let mut cmd = Command::new(env::current_exe().unwrap());
        cmd.args([
            "--exact",
            concat!(module_path!(), "::forced_bridge_exit_terminates_job_tree")
                .split_once("::")
                .unwrap()
                .1,
        ])
        .env("KAP_TEST_JOB_WORKER", mode);
        cmd
    };
    match env::var("KAP_TEST_JOB_WORKER").as_deref() {
        Ok("bridge") => {
            let (_child, _job) = job::spawn(&mut worker("plugin")).unwrap();
            thread::sleep(Duration::from_secs(12));
            return;
        }
        Ok("plugin") => {
            let mut grandchild = worker("descendant").spawn().unwrap();
            let path = env::var_os("KAP_TEST_JOB_FILE").unwrap();
            fs::write(path, format!("{} {}", std::process::id(), grandchild.id())).unwrap();
            grandchild.wait().unwrap();
            return;
        }
        Ok("descendant") => {
            thread::sleep(Duration::from_secs(12));
            return;
        }
        _ => {}
    }
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("pids");
    let mut bridge = worker("bridge")
        .env("KAP_TEST_JOB_FILE", &file)
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut handles = Vec::new();
    while Instant::now() < deadline {
        if let Ok(text) = fs::read_to_string(&file)
            && let Some((child, grandchild)) = text.split_once(' ')
        {
            for id in [child, grandchild] {
                // SAFETY: OpenProcess returns either null or a fresh owned handle.
                unsafe {
                    let raw = OpenProcess(PROCESS_SYNCHRONIZE, 0, id.parse().unwrap());
                    assert!(!raw.is_null());
                    handles.push(OwnedHandle::from_raw_handle(raw));
                    assert_eq!(WaitForSingleObject(raw, 0), WAIT_TIMEOUT);
                }
            }
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    bridge.kill().unwrap();
    bridge.wait().unwrap();
    assert_eq!(handles.len(), 2);
    for handle in handles {
        // SAFETY: the owned process handle remains valid through the wait.
        assert_eq!(
            unsafe { WaitForSingleObject(handle.as_raw_handle(), 3000) },
            WAIT_OBJECT_0
        );
    }
}

#[cfg(windows)]
#[test]
fn executable_runner_requires_a_local_entry() -> Result<()> {
    let exe = std::env::current_exe()?;
    let temp = tempfile::tempdir()?;
    let mut spec = json!({"pluginDir":temp.path(),"entryPath":exe,"backend":{"runner":"executable","args":["--list","--exact","fixture-empty"]}});
    assert!(Process::launch("exercise", 1, &spec).is_err());
    spec["pluginDir"] = json!(exe.parent().unwrap());
    let mut process = Process::launch("exercise", 1, &spec)?;
    assert!(process.child.wait()?.success());
    Ok(())
}
