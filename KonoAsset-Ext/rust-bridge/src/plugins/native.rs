//! Runtime for verified native plugins. HTTP and MCP share one manager.
#[cfg(windows)]
mod job;
mod process;
mod rpc;
#[cfg(test)]
mod tests;

use self::{process::Process, rpc::Rpc};
use anyhow::{Result, bail, ensure};
use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

struct Plugin {
    process: Process,
    rpc: Arc<Rpc>,
    started: String,
    transport: String,
    tools: Option<Vec<Value>>,
    error: Option<String>,
    stopped: bool,
}

impl Plugin {
    fn launch(id: &str, port: u16, spec: &Value) -> Result<Self> {
        let mut process = Process::launch(id, port, spec)
            .map_err(|e| anyhow::anyhow!("Failed to launch native plugin '{id}': {e}"))?;
        let backend = &spec["backend"];
        let transport = backend["transport"].as_str().unwrap_or("none");
        let rpc = Arc::new(Rpc::connect(&mut process.child, transport == "stdio")?);
        let preview = backend["commandPreview"].as_str().unwrap_or("");
        rpc.logs.add(
            "sys",
            &format!("Started pid={} cmd={preview}", process.child.id()),
        );
        Ok(Self {
            process,
            rpc,
            started: Utc::now().to_rfc3339_opts(SecondsFormat::Micros, false),
            transport: transport.to_owned(),
            tools: None,
            error: None,
            stopped: false,
        })
    }

    fn initialize(&mut self, id: &str, spec: &Value) -> Result<()> {
        let permissions = &spec["manifest"]["permissions"];
        if self.transport == "stdio"
            && permissions
                .as_array()
                .is_some_and(|p| p.iter().any(|v| v == "mcp:server"))
        {
            let timeout = spec["backend"]["startupTimeoutSec"].as_u64().unwrap_or(10);
            match self.rpc.initialize(id, Duration::from_secs(timeout)) {
                Ok(tools) => self.tools = Some(tools),
                Err(err) => {
                    self.error = Some(err.to_string());
                    self.rpc.logs.add("sys", &format!("MCP init failed: {err}"));
                    self.stop();
                    bail!("Native MCP plugin '{id}' failed initialization: {err}");
                }
            }
        }
        Ok(())
    }

    fn running(&mut self) -> bool {
        self.process.exit().is_none()
    }

    fn status(&mut self) -> Value {
        let exit = self.process.exit();
        json!({
            "running":exit.is_none(),
            "pid":exit.is_none().then(|| self.process.child.id()),
            "exitCode":exit.and_then(|s| s.code()),
            "startedAt":self.started,
            "transport":self.transport,
            "mcpInitialized":self.tools.is_some(),
            "mcpToolCount":self.tools.as_ref().map_or(0, Vec::len),
            "lastError":self.error,
        })
    }

    fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        self.rpc.close();
        let exit = self.process.stop();
        self.rpc.logs.add(
            "sys",
            &format!(
                "Process stopped (exit={})",
                exit.map_or_else(|| "None".to_owned(), |n| n.to_string())
            ),
        );
    }
}

struct State {
    plugins: BTreeMap<String, Plugin>,
    failures: BTreeMap<String, Vec<Instant>>,
    limit: usize,
    stop_generation: u64,
}

impl State {
    fn recent_failures(&mut self, id: &str) -> &mut Vec<Instant> {
        let times = self.failures.entry(id.to_owned()).or_default();
        times.retain(|t| t.elapsed() <= Duration::from_secs(60));
        times
    }

    fn check(&mut self, id: &str) -> Result<()> {
        let active = self
            .plugins
            .values_mut()
            .filter_map(|p| p.running().then_some(()))
            .count();
        ensure!(
            active < self.limit,
            "Maximum running native plugin processes reached ({})",
            self.limit
        );
        ensure!(
            self.recent_failures(id).len() < 3,
            "Plugin '{id}' failed 3 times within 60s (circuit breaker open)"
        );
        Ok(())
    }

    fn failed_call(&mut self, id: &str, rpc: &Arc<Rpc>, err: &str) {
        // Cancellation and late errors from a replaced instance must not
        // affect a new process that happens to have the same plugin ID.
        if !self
            .plugins
            .get(id)
            .is_some_and(|p| !p.stopped && Arc::ptr_eq(&p.rpc, rpc))
        {
            return;
        }
        let times = self.recent_failures(id);
        times.push(Instant::now());
        let open = times.len() >= 3;
        let Some(plugin) = self.plugins.get_mut(id) else {
            return;
        };
        plugin.error = Some(err.to_owned());
        plugin.rpc.logs.add("sys", err);
        if open {
            plugin
                .rpc
                .logs
                .add("sys", "3 failures within 60s (circuit breaker open)");
            plugin.stop();
        }
    }
}

#[must_use]
pub(crate) struct PendingStops(BTreeMap<String, Plugin>);

impl PendingStops {
    pub(crate) fn finish(self) {
        #[cfg(test)]
        crate::library_io::pause_for_test("native-stop");
        for mut plugin in self.0.into_values() {
            plugin.stop();
        }
    }
}

pub struct Manager {
    port: u16,
    state: Arc<Mutex<State>>,
}

impl Manager {
    pub fn new(port: u16) -> Self {
        Self {
            port,
            state: Arc::new(Mutex::new(State {
                plugins: BTreeMap::new(),
                failures: BTreeMap::new(),
                limit: 5,
                stop_generation: 0,
            })),
        }
    }

    fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, State> {
        Self::lock_unpoisoned(&self.state)
    }

    pub fn set_max_processes(&self, limit: usize) {
        self.lock_state().limit = limit.clamp(1, 20);
    }

    pub(crate) fn stop_generation(&self) -> u64 {
        self.lock_state().stop_generation
    }

    pub fn start(&self, dir: &Path, id: &str, allow: bool) -> Result<Value> {
        // Re-verify manifest/files on disk outside the process-manager lock.
        let spec = super::verified(dir, id, allow)?;
        self.launch_spec_with_generation(id, &spec, None)
    }

    pub(crate) fn start_with_generation(
        &self,
        dir: &Path,
        id: &str,
        allow: bool,
        expected_generation: u64,
    ) -> Result<Value> {
        let spec = super::verified(dir, id, allow)?;
        self.launch_spec_with_generation(id, &spec, Some(expected_generation))
    }

    #[cfg(test)]
    fn launch_spec(&self, id: &str, spec: &Value) -> Result<Value> {
        self.launch_spec_with_generation(id, spec, None)
    }

    fn launch_spec_with_generation(
        &self,
        id: &str,
        spec: &Value,
        expected_generation: Option<u64>,
    ) -> Result<Value> {
        let generation = {
            let mut state = self.lock_state();
            if let Some(expected) = expected_generation
                && state.stop_generation != expected
            {
                bail!("停止要求によりプラグイン起動を中止しました");
            }
            if let Some(plugin) = state.plugins.get_mut(id)
                && plugin.running()
            {
                return Ok(plugin.status());
            }
            state.check(id)?;
            state.stop_generation
        };
        // Spawn and wait for MCP initialization without holding the manager lock,
        // so emergency kill-switch / stop_all calls are never blocked.
        let launched = Plugin::launch(id, self.port, spec).map(|mut plugin| {
            let init = plugin.initialize(id, spec).map(|_| plugin.status());
            (plugin, init)
        });
        let mut state = self.lock_state();
        match launched {
            Ok((mut plugin, init)) => {
                if generation != state.stop_generation {
                    drop(state);
                    plugin.stop();
                    bail!("停止要求によりプラグイン起動を中止しました");
                }
                if let Some(existing) = state.plugins.get_mut(id)
                    && existing.running()
                {
                    plugin.stop();
                    return Ok(existing.status());
                }
                if init.is_err() {
                    state.recent_failures(id).push(Instant::now());
                }
                state.plugins.insert(id.to_owned(), plugin);
                init
            }
            Err(e) => {
                state.recent_failures(id).push(Instant::now());
                Err(e)
            }
        }
    }

    pub fn stop(&self, id: &str) -> Value {
        let mut state = self.lock_state();
        let plugin = state.plugins.get_mut(id);
        let stopped = plugin.is_some();
        if let Some(p) = plugin {
            p.stop();
        }
        json!({"ok":true,"id":id,"stopped":stopped,"running":false})
    }

    // 起動中の処理も失効させ、待機対象を切り離す。以後の新しい起動は停止対象に含めない。
    pub(crate) fn detach_all(&self) -> PendingStops {
        let mut state = self.lock_state();
        state.stop_generation = state.stop_generation.wrapping_add(1);
        PendingStops(std::mem::take(&mut state.plugins))
    }

    pub fn stop_all(&self) {
        self.detach_all().finish();
    }

    pub fn status(&self) -> Value {
        let mut map = serde_json::Map::new();
        for (id, plugin) in &mut self.lock_state().plugins {
            map.insert(id.clone(), plugin.status());
        }
        Value::Object(map)
    }

    pub fn logs(&self, id: &str) -> Value {
        let mut state = self.lock_state();
        let Some(plugin) = state.plugins.get_mut(id) else {
            return json!({"id":id, "running":false, "logs":[]});
        };
        let mut info = plugin.status();
        info["id"] = json!(id);
        info["logs"] = json!(*Self::lock_unpoisoned(&plugin.rpc.logs.0));
        info
    }

    pub fn tools(&self) -> Vec<Value> {
        let mut tools = Vec::new();
        for plugin in self.lock_state().plugins.values_mut() {
            if plugin.running()
                && let Some(items) = &plugin.tools
            {
                tools.extend_from_slice(items);
            }
        }
        tools
    }

    /// Bind the verified tool to this process before releasing the context lock.
    /// Stopping it closes the RPC channel even when it has already been captured.
    pub fn prepare_call(
        &self,
        id: &str,
        local_name: &str,
    ) -> Result<impl FnOnce(&Value) -> Result<Value> + Send + use<>> {
        let rpc = {
            let mut state = self.lock_state();
            let Some(p) = state.plugins.get_mut(id) else {
                bail!("Native MCP plugin '{id}' is not running");
            };
            ensure!(
                p.running() && p.tools.is_some(),
                "Native MCP plugin '{id}' is not running"
            );
            ensure!(
                p.tools
                    .iter()
                    .flatten()
                    .any(|t| t["localName"] == local_name),
                "Unknown native MCP tool '{local_name}'"
            );
            p.rpc.clone()
        };
        let state = Arc::downgrade(&self.state);
        let id = id.to_owned();
        let name = local_name.to_owned();
        Ok(move |args: &Value| {
            let result = rpc.call(&name, args);
            if let Err(err) = &result
                && let Some(state) = state.upgrade()
            {
                Self::lock_unpoisoned(&state).failed_call(&id, &rpc, &err.to_string());
            }
            result
        })
    }

    // 一覧・再スキャン・ツール呼び出しで、同じ検証結果を停止判定に使う。
    pub fn reconcile(&self, list: &Value, allow: bool) -> Value {
        let mut state = self.lock_state();
        let mut status = serde_json::Map::new();
        for (id, plugin) in &mut state.plugins {
            let valid = allow
                && list["plugins"].as_array().into_iter().flatten().any(|p| {
                    p["id"] == id.as_str()
                        && p["runtime"] == "native"
                        && p["enabled"] == true
                        && p["trustStatus"] == "approved"
                        && p["error"].is_null()
                });
            if !valid && plugin.running() {
                plugin.stop();
            }
            status.insert(id.clone(), plugin.status());
        }
        Value::Object(status)
    }

    pub fn sync(&self, dir: &Path, allow: bool) {
        if !allow {
            self.stop_all();
            return;
        }
        let Ok(list) = super::list(dir, allow, None) else {
            self.stop_all();
            return;
        };
        let mut enabled = BTreeSet::new();
        for plugin in list["plugins"].as_array().into_iter().flatten() {
            if plugin["runtime"] == "native"
                && plugin["enabled"] == true
                && plugin["trustStatus"] == "approved"
                && plugin["error"].is_null()
                && let Some(id) = plugin["id"].as_str()
            {
                enabled.insert(id);
            }
        }
        for (id, plugin) in &mut self.lock_state().plugins {
            if !enabled.contains(id.as_str()) && plugin.running() {
                plugin.stop();
            }
        }
        for id in enabled {
            let _ = self.start(dir, id, allow);
        }
    }
}

#[cfg(test)]
mod poison_tests {
    use super::*;

    #[test]
    fn manager_lock_recovers_after_poison() {
        let manager = Manager::new(18321);
        let state = manager.state.clone();
        let _ = std::thread::spawn(move || {
            let _g = state.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert!(manager.state.is_poisoned());
        manager.set_max_processes(3);
        assert_eq!(manager.status(), json!({}));
    }
}
