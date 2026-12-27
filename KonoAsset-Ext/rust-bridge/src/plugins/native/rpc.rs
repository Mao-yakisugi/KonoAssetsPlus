use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    io::{BufRead, BufReader, Read, Write},
    process::Child,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender},
    },
    thread,
    time::Duration,
};

#[derive(Clone, Default)]
pub(super) struct Logs(pub Arc<Mutex<VecDeque<String>>>);

impl Logs {
    pub fn add(&self, stream: &str, text: &str) {
        let text = text.trim_end_matches(['\r', '\n']);
        if text.is_empty() {
            return;
        }
        let time = chrono::Local::now();
        let mut logs = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if logs.len() == 200 {
            logs.pop_front();
        }
        logs.push_back(format!(
            "[{}][{stream}] {}",
            time.format("%H:%M:%S"),
            text.chars().take(1000).collect::<String>()
        ));
    }
}

#[derive(Default)]
struct Responses {
    pending: HashMap<u64, mpsc::Sender<Value>>,
    input: Option<SyncSender<Outgoing>>,
}

struct Outgoing {
    id: Option<u64>,
    data: Vec<u8>,
}

impl Responses {
    fn close(&mut self) {
        self.input.take();
        self.pending.clear();
    }
}

fn read_lines(stream: impl Read, name: &str, logs: Logs, responses: Option<Arc<Mutex<Responses>>>) {
    const MAX_LINE: u64 = 8 * 1024 * 1024;
    let mut reader = BufReader::new(stream);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match reader.by_ref().take(MAX_LINE).read_until(b'\n', &mut raw) {
            Ok(0) => break,
            Err(e) => {
                logs.add("sys", &format!("{name} reader stopped: {e}"));
                break;
            }
            Ok(size) if size as u64 == MAX_LINE && !raw.ends_with(b"\n") => {
                logs.add("sys", &format!("{name} line too long"));
                if reader.skip_until(b'\n').is_err() {
                    break;
                }
                continue;
            }
            Ok(_) => {}
        }
        if let Some(responses) = &responses
            && let Ok(msg) = serde_json::from_slice::<Value>(&raw)
            && let Some(id) = msg["id"].as_u64()
            && let Some(tx) = responses
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pending
                .remove(&id)
        {
            let _ = tx.send(msg);
            continue;
        }
        let text = String::from_utf8_lossy(&raw);
        logs.add(name, if name == "stdout" { text.trim() } else { &text });
    }
    if let Some(responses) = responses {
        responses.lock().unwrap_or_else(|e| e.into_inner()).close();
    }
}

pub(super) struct Rpc {
    pub logs: Logs,
    responses: Arc<Mutex<Responses>>,
    next: AtomicU64,
}

impl Rpc {
    pub fn connect(child: &mut Child, stdio: bool) -> Result<Self> {
        let mut stdin = child.stdin.take().context("piped child stdin")?;
        let stdout = child.stdout.take().context("piped child stdout")?;
        let stderr = child.stderr.take().context("piped child stderr")?;
        let logs = Logs::default();
        let (input, queue) = mpsc::sync_channel::<Outgoing>(32);
        let responses = Arc::new(Mutex::new(Responses {
            input: Some(input),
            ..Default::default()
        }));
        let out = stdio.then(|| responses.clone());
        let out_logs = logs.clone();
        let err_logs = logs.clone();
        thread::spawn(move || read_lines(stdout, "stdout", out_logs, out));
        thread::spawn(move || read_lines(stderr, "stderr", err_logs, None));
        // Keep the timeout effective even if the plugin never reads stdin.
        let pending = Arc::downgrade(&responses);
        thread::spawn(move || {
            for Outgoing { id, data } in queue {
                let Some(pending) = pending.upgrade() else {
                    break;
                };
                // Do not dispatch requests that expired while stdin was blocked.
                if let Some(id) = id
                    && !pending
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .pending
                        .contains_key(&id)
                {
                    continue;
                }
                if stdin.write_all(&data).is_err() {
                    pending.lock().unwrap_or_else(|e| e.into_inner()).close();
                    break;
                }
            }
        });
        Ok(Self {
            logs,
            responses,
            next: AtomicU64::new(1),
        })
    }

    pub fn close(&self) {
        self.responses
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .close();
    }

    fn send(&self, payload: Value) -> Result<()> {
        let mut data = serde_json::to_vec(&payload)?;
        data.push(b'\n');
        self.responses
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .input
            .as_ref()
            .context("Plugin process stdout closed")?
            .try_send(Outgoing {
                id: payload["id"].as_u64(),
                data,
            })
            .map_err(|e| anyhow::anyhow!("Failed writing to plugin stdin: {e}"))
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let mut replies = self.responses.lock().unwrap_or_else(|e| e.into_inner());
            replies.pending.insert(id, tx);
        }
        let payload = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        if let Err(err) = self.send(payload) {
            self.responses
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pending
                .remove(&id);
            return Err(err);
        }
        let timeout = timeout.min(Duration::from_secs(15));
        let msg = match rx.recv_timeout(timeout) {
            Ok(msg) => msg,
            Err(RecvTimeoutError::Disconnected) => bail!("Plugin process stdout closed"),
            Err(RecvTimeoutError::Timeout) => {
                self.responses
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .pending
                    .remove(&id);
                bail!(
                    "MCP RPC '{method}' timed out after {}s",
                    timeout.as_secs_f64()
                );
            }
        };
        let err = &msg["error"];
        if !err.is_null() {
            let message = err["message"]
                .as_str()
                .or_else(|| err.as_str())
                .unwrap_or("Unknown error");
            bail!("Plugin MCP error ({method}): {message}");
        }
        Ok(msg["result"].clone())
    }

    pub fn initialize(&self, id: &str, timeout: Duration) -> Result<Vec<Value>> {
        self.request(
            "initialize",
            json!({
                "protocolVersion":"2024-11-05","capabilities":{},
                "clientInfo":{"name":"KonoAsset+Plus","version":"3.0.0"}
            }),
            timeout,
        )?;
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized","params":{}}))?;
        let list = self.request("tools/list", json!({}), timeout)?;
        let tools = clean_tools(id, &list["tools"]);
        self.logs
            .add("sys", &format!("MCP initialized ({} tools)", tools.len()));
        Ok(tools)
    }

    pub fn call(&self, name: &str, args: &Value) -> Result<Value> {
        let res = self.request(
            "tools/call",
            json!({"name":name,"arguments":args}),
            Duration::from_secs(15),
        )?;
        if res.is_object() {
            Ok(res)
        } else {
            Ok(json!({"content":[{"type":"text","text":res.to_string()}]}))
        }
    }
}

#[test]
fn timeout_removes_the_request_even_if_stdin_is_blocked() {
    let (input, queue) = mpsc::sync_channel(1);
    let rpc = Rpc {
        logs: Logs::default(),
        responses: Arc::new(Mutex::new(Responses {
            input: Some(input),
            ..Default::default()
        })),
        next: AtomicU64::new(1),
    };
    let error = rpc
        .request("initialize", json!({}), Duration::from_millis(10))
        .unwrap_err();
    assert!(error.to_string().contains("timed out"));
    assert_eq!(queue.try_recv().unwrap().id, Some(1));
    assert!(rpc.responses.lock().unwrap().pending.is_empty());
}

fn clean_tools(id: &str, tools: &Value) -> Vec<Value> {
    static NAME: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"^[a-z0-9][a-z0-9_-]{0,47}$")
            .expect("valid plugin tool name regex literal")
    });
    let mut result = Vec::new();
    for item in tools.as_array().into_iter().flatten().take(64) {
        let name = item["name"].as_str().unwrap_or("").trim();
        if !NAME.is_match(name) {
            continue;
        }
        let description: String = item["description"]
            .as_str()
            .unwrap_or("")
            .trim()
            .chars()
            .take(300)
            .collect();
        let schema = if item["inputSchema"].is_object() {
            item["inputSchema"].clone()
        } else {
            json!({"type":"object","properties":{}})
        };
        result.push(json!({
            "pluginId":id, "localName":name, "name":format!("plugin.{id}.{name}"),
            "description":format!("[{id}] {description}"), "inputSchema":schema, "source":"native_mcp"
        }));
    }
    result
}
