use serde::Serialize;
use std::{
    ffi::c_void,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub const DEFAULT_BRIDGE_PORT: u16 = 18321;
pub const MIN_BRIDGE_PORT: u16 = 1024;
pub const RESERVED_TEST_PORT: u16 = 18322;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
const BRIDGE_SUBDIR: &str = "KonoAsset-Ext";
const BRIDGE_EXE: &str = "KonoAsset-Bridge.exe";
const START_TIMEOUT: Duration = Duration::from_secs(6);
const STOP_TIMEOUT: Duration = Duration::from_secs(3);
const POLL_INTERVAL: Duration = Duration::from_millis(120);
const PROBE_TIMEOUT: Duration = Duration::from_millis(200);
const EXIT_ADDR_IN_USE: i32 = 98;
const BRIDGE_LOG_FILE: &str = "konoasset-bridge.log";
const BRIDGE_LOG_MAX_BYTES: u64 = 1024 * 1024;
const LOCAL_FULL_APPROVAL_FILE: &str = ".local_full_approval.json";
const LOCAL_FULL_APPROVAL_TTL_SECS: u64 = 60;
const APPROVAL_SECRET_ENV: &str = "KAP_APPROVAL_SECRET";

static STARTING: AtomicBool = AtomicBool::new(false);
static LAST_EXIT_CODE: AtomicI32 = AtomicI32::new(0);
static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(1);
static MANAGED_BRIDGE: Mutex<Option<ManagedBridge>> = Mutex::new(None);
static APPROVAL_SECRET: Mutex<Option<String>> = Mutex::new(None);
static PORT_CHANGE_LOCK: Mutex<()> = Mutex::new(());
static BRIDGE_LOG_LOCK: Mutex<()> = Mutex::new(());

struct ManagedBridge {
    stdin: Option<ChildStdin>,
    child: Child,
    _job: Option<JobObject>,
}

struct JobObject(*mut c_void);
// SAFETY: Windows Job Object ハンドルはスレッド間で所有権を移動でき、Drop 時に一度だけ CloseHandle する。
unsafe impl Send for JobObject {}

impl Drop for JobObject {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: self.0 は CreateJobObjectW が返した有効なハンドル。
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;

#[repr(C)]
#[derive(Default)]
struct JobObjectBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Default)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[repr(C)]
#[derive(Default)]
struct JobObjectExtendedLimitInformation {
    basic_limit_information: JobObjectBasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

const MOVEFILE_REPLACE_EXISTING: u32 = 0x0000_0001;
const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;
const MB_YESNO: u32 = 0x0000_0004;
const MB_ICONWARNING: u32 = 0x0000_0030;
const MB_DEFBUTTON2: u32 = 0x0000_0100;
const MB_TOPMOST: u32 = 0x0004_0000;
const IDYES: i32 = 6;
const GENERIC_WRITE: u32 = 0x4000_0000;
const WRITE_DAC: u32 = 0x0004_0000;
const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_USER_INFO_CLASS: u32 = 1;
const SDDL_REVISION_1: u32 = 1;
const SE_FILE_OBJECT: u32 = 1;
const DACL_SECURITY_INFORMATION: u32 = 0x0000_0004;
const PROTECTED_DACL_SECURITY_INFORMATION: u32 = 0x8000_0000;
const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

#[repr(C)]
struct SidAndAttributes {
    sid: *mut c_void,
    _attributes: u32,
}

#[repr(C)]
struct TokenUser {
    user: SidAndAttributes,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(
        h_job: *mut c_void,
        info_class: u32,
        info: *const c_void,
        info_len: u32,
    ) -> i32;
    fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
    fn CloseHandle(h_object: *mut c_void) -> i32;
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    fn GetCurrentProcess() -> *mut c_void;
    fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(
        process_handle: *mut c_void,
        desired_access: u32,
        token_handle: *mut *mut c_void,
    ) -> i32;
    fn GetTokenInformation(
        token_handle: *mut c_void,
        token_information_class: u32,
        token_information: *mut c_void,
        token_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string_security_descriptor: *const u16,
        string_sd_revision: u32,
        security_descriptor: *mut *mut c_void,
        security_descriptor_size: *mut u32,
    ) -> i32;
    fn GetSecurityDescriptorDacl(
        p_security_descriptor: *mut c_void,
        lpb_dacl_present: *mut i32,
        p_dacl: *mut *mut c_void,
        lpb_dacl_defaulted: *mut i32,
    ) -> i32;
    fn SetSecurityInfo(
        handle: *mut c_void,
        object_type: u32,
        security_info: u32,
        psid_owner: *mut c_void,
        psid_group: *mut c_void,
        p_dacl: *mut c_void,
        p_sacl: *mut c_void,
    ) -> u32;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn MessageBoxW(
        hwnd: *mut c_void,
        lp_text: *const u16,
        lp_caption: *const u16,
        u_type: u32,
    ) -> i32;
}

fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: src_w と dst_w は NUL 終端された有効な UTF-16 パスバッファ。
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

impl JobObject {
    fn assign_child(child: &Child) -> Option<Self> {
        // SAFETY: 無名 Job Object を作成し、親終了・Drop 時に子プロセスを終了させる設定を適用する。
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let job = Self(handle);
            let mut info = JobObjectExtendedLimitInformation::default();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok_set = SetInformationJobObject(
                job.0,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&raw const info).cast::<c_void>(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if ok_set == 0 {
                return None;
            }
            let ok_assign = AssignProcessToJobObject(job.0, child.as_raw_handle());
            if ok_assign == 0 {
                return None;
            }
            Some(job)
        }
    }
}

struct StartingGuard;
impl Drop for StartingGuard {
    fn drop(&mut self) {
        STARTING.store(false, Ordering::Release);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalBridgeStatus {
    pub running: bool,
    pub exe_found: bool,
    pub port: u16,
    pub binary_path: Option<String>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum BridgePortState {
    Free,
    OccupiedByBridge,
    OccupiedByOther,
    InvalidRange,
    ReservedTestPort,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BridgePortCheckResult {
    pub port: u16,
    pub state: BridgePortState,
    pub is_available: bool,
    pub conflict_warning: Option<String>,
    pub suggested_port: Option<u16>,
    pub bridge_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SetBridgePortResult {
    pub ok: bool,
    pub port: u16,
    pub previous_port: u16,
    pub error_code: Option<String>,
    pub conflict_warning: Option<String>,
    pub suggested_port: Option<u16>,
    pub restarted: bool,
}

struct Bridge {
    dir: PathBuf,
    exe_path: PathBuf,
}

fn find_bridge(roots: impl IntoIterator<Item = PathBuf>) -> Option<Bridge> {
    roots.into_iter().find_map(|root| {
        // 起点だけを正規化し、そこから先の実体が指定した相対位置にあることを確認する（ジャンクション拒否）。
        let dir = root.join(BRIDGE_SUBDIR);
        let expected = root.canonicalize().ok()?.join(BRIDGE_SUBDIR);
        if dir.canonicalize().ok()? != expected {
            return None;
        }
        let exe_path = dir.join(BRIDGE_EXE);
        let valid_exe = exe_path.is_file()
            && exe_path
                .canonicalize()
                .is_ok_and(|path| path == expected.join(BRIDGE_EXE));
        valid_exe.then_some(Bridge { dir, exe_path })
    })
}

fn build_roots(resources: Option<PathBuf>, local_data: Option<PathBuf>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(debug_assertions)]
    roots.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."));
    if let Some(r) = resources {
        roots.push(r);
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        roots.push(dir.to_path_buf());
    }
    if let Some(l) = local_data {
        roots.push(l);
    }
    roots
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

fn resolve_config_path(
    found: Option<&Bridge>,
    local_data: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(bridge) = found {
        return Some(config_path(&bridge.dir, local_data));
    }
    local_data.map(|ld| ld.join("bridge_data/config.json"))
}

pub fn validate_bridge_port(port: u16) -> Result<(), BridgePortState> {
    if port < MIN_BRIDGE_PORT {
        return Err(BridgePortState::InvalidRange);
    }
    if port == RESERVED_TEST_PORT {
        return Err(BridgePortState::ReservedTestPort);
    }
    Ok(())
}

pub fn configured_port(path: &Path) -> u16 {
    let Ok(raw) = fs::read_to_string(path) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Some(port_u64) = val.get("port").and_then(serde_json::Value::as_u64) else {
        return DEFAULT_BRIDGE_PORT;
    };
    let Ok(port) = u16::try_from(port_u64) else {
        return DEFAULT_BRIDGE_PORT;
    };
    if validate_bridge_port(port).is_ok() {
        port
    } else {
        DEFAULT_BRIDGE_PORT
    }
}

fn read_configured_token_in_roots(
    roots: impl IntoIterator<Item = PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<String> {
    let found = find_bridge(roots);
    let cfg_path = resolve_config_path(found.as_ref(), local_data)?;
    let raw = fs::read_to_string(cfg_path).ok()?;
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    val.get("api_token")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub fn read_configured_token(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<String> {
    read_configured_token_in_roots(build_roots(resources, local_data.clone()), local_data)
}

pub fn write_configured_port(path: &Path, port: u16) -> Result<(), String> {
    validate_bridge_port(port).map_err(|state| format!("PORT_INVALID:{port}:{state:?}"))?;
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("CONFIG_READ_FAILED: Cannot read existing config.json: {e}"))?;
    let mut doc: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("CONFIG_PARSE_FAILED: Existing config.json is invalid JSON: {e}"))?;
    let map = doc
        .as_object_mut()
        .ok_or_else(|| "CONFIG_INVALID_ROOT: config.json root must be an object".to_string())?;
    for required in ["konoasset_data_dir", "plugin_data_dir"] {
        let valid = map
            .get(required)
            .and_then(serde_json::Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !valid {
            return Err(format!(
                "CONFIG_MISSING_REQUIRED_KEY: Refusing to write incomplete config.json without '{required}'"
            ));
        }
    }
    map.insert("port".to_string(), serde_json::json!(port));
    let bytes = serde_json::to_vec_pretty(&doc)
        .map_err(|e| format!("CONFIG_SERIALIZE_FAILED: Failed to serialize config.json: {e}"))?;
    let seq = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.tmp.{}.{}", std::process::id(), seq));
    {
        let mut f = fs::File::create(&tmp)
            .map_err(|e| format!("CONFIG_TEMP_CREATE_FAILED: {e}"))?;
        f.write_all(&bytes)
            .and_then(|()| f.sync_all())
            .map_err(|e| format!("CONFIG_TEMP_WRITE_FAILED: {e}"))?;
    }
    if let Err(err) = atomic_replace_file(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("CONFIG_ATOMIC_REPLACE_FAILED: {err}"));
    }
    Ok(())
}

fn is_tcp_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok()
}

pub fn probe_konoasset_health(port: u16) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 512];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() >= 8192 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let body = text
        .split_once("\r\n\r\n")
        .or_else(|| text.split_once("\n\n"))
        .map(|(_, b)| b.trim())?;
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok().or_else(|| {
        let start = body.find('{')?;
        let end = body.rfind('}')?;
        if end > start {
            serde_json::from_str::<serde_json::Value>(&body[start..=end]).ok()
        } else {
            None
        }
    })?;
    if parsed.get("ok").and_then(serde_json::Value::as_bool) != Some(true)
        || parsed.get("service").and_then(serde_json::Value::as_str) != Some("konoasset-bridge")
    {
        return None;
    }
    let version = parsed
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    Some(version)
}

fn is_port_free(port: u16) -> bool {
    if validate_bridge_port(port).is_err() {
        return false;
    }
    if is_tcp_open(port) {
        return false;
    }
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn suggest_free_port(preferred: u16) -> Option<u16> {
    let start = if preferred < MIN_BRIDGE_PORT {
        DEFAULT_BRIDGE_PORT
    } else {
        preferred
    };
    for offset in 1u16..=64 {
        let candidate = start.saturating_add(offset);
        if candidate > start && is_port_free(candidate) {
            return Some(candidate);
        }
    }
    for candidate in 18323u16..=18400 {
        if is_port_free(candidate) {
            return Some(candidate);
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .filter(|&p| validate_bridge_port(p).is_ok())
}

pub fn probe_bridge_port(port: u16) -> BridgePortCheckResult {
    if let Err(state) = validate_bridge_port(port) {
        let warning = match state {
            BridgePortState::InvalidRange => {
                format!("Port must be between {MIN_BRIDGE_PORT} and 65535.")
            }
            BridgePortState::ReservedTestPort => {
                format!("Port {RESERVED_TEST_PORT} is reserved for automated tests.")
            }
            _ => "Invalid port.".to_string(),
        };
        return BridgePortCheckResult {
            port,
            state,
            is_available: false,
            conflict_warning: Some(warning),
            suggested_port: suggest_free_port(DEFAULT_BRIDGE_PORT),
            bridge_version: None,
        };
    }

    if is_tcp_open(port) {
        if let Some(version) = probe_konoasset_health(port) {
            return BridgePortCheckResult {
                port,
                state: BridgePortState::OccupiedByBridge,
                is_available: true,
                conflict_warning: None,
                suggested_port: None,
                bridge_version: (!version.is_empty()).then_some(version),
            };
        }
        return BridgePortCheckResult {
            port,
            state: BridgePortState::OccupiedByOther,
            is_available: false,
            conflict_warning: Some(format!(
                "Port {port} is already in use by another application."
            )),
            suggested_port: suggest_free_port(port),
            bridge_version: None,
        };
    }

    if TcpListener::bind(("127.0.0.1", port)).is_err() {
        return BridgePortCheckResult {
            port,
            state: BridgePortState::OccupiedByOther,
            is_available: false,
            conflict_warning: Some(format!(
                "Port {port} cannot be bound because another application is using it."
            )),
            suggested_port: suggest_free_port(port),
            bridge_version: None,
        };
    }

    BridgePortCheckResult {
        port,
        state: BridgePortState::Free,
        is_available: true,
        conflict_warning: None,
        suggested_port: None,
        bridge_version: None,
    }
}

fn wait_until_running(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if probe_konoasset_health(port).is_some() {
            return true;
        }
        if LAST_EXIT_CODE.load(Ordering::Acquire) == EXIT_ADDR_IN_USE {
            return false;
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    probe_konoasset_health(port).is_some()
}

fn clear_approval_secret() {
    let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
    *secret_slot = None;
}

fn require_approval_secret() -> Result<String, String> {
    APPROVAL_SECRET
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Local bridge is not managed by this KonoAsset+Plus instance; restart the bridge to approve local_full".to_string()
        })
}

fn stop_managed_bridge(old_port: u16) -> bool {
    let managed = {
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        clear_approval_secret();
        slot.take()
    };
    let Some(mut managed) = managed else {
        return false;
    };
    // stdin EOF を送ってグレースフル終了を促す。
    drop(managed.stdin.take());
    let deadline = Instant::now() + STOP_TIMEOUT;
    let mut exited = false;
    while Instant::now() < deadline {
        match managed.child.try_wait() {
            Ok(Some(status)) => {
                LAST_EXIT_CODE.store(status.code().unwrap_or(0), Ordering::Release);
                exited = true;
                break;
            }
            Ok(None) => {}
            Err(_) => {
                exited = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !exited {
        log::warn!("Bridge did not exit gracefully within {STOP_TIMEOUT:?}; terminating");
        let _ = managed.child.kill();
        let _ = managed.child.wait();
    }
    drop(managed._job);
    let port_deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < port_deadline && is_tcp_open(old_port) {
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}

/// 原子的書き込みヘルパー（bridge_port.json 同期用）。
fn write_port_file_atomic(dir: &Path, port: u16) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let target = dir.join("bridge_port.json");
    let seq = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!("bridge_port.json.tmp.{}.{}", std::process::id(), seq));
    let payload = format!(r#"{{"port":{port}}}"#) + "\n";
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(payload.as_bytes())?;
        f.sync_all()?;
    }
    if let Err(err) = atomic_replace_file(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// ブラウザ拡張フォルダ (`extension/bridge_port.json`) およびユーザー書き込み可能領域へポート番号を同期する。
/// Program Files 等の読み取り専用インストール先への書き込み失敗時はエラー種別を明示ログ出力し、
/// ユーザー領域への同期＋拡張側のフォールバック探索へ委ねる。
fn write_extension_port_file(bridge_dir: &Path, port: u16) -> Option<String> {
    let mut warning = None;
    let ext_dir = bridge_dir.join("extension");
    if ext_dir.is_dir() {
        match write_port_file_atomic(&ext_dir, port) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
                log::info!(
                    "Extension directory {} is read-only; skipping install-dir bridge_port.json sync (browser extension will use port discovery/storage): {err}",
                    ext_dir.display()
                );
                warning = Some(format!(
                    "BRIDGE_PORT_SYNC_SKIPPED: Extension directory {} is read-only; update the bridge port manually in the browser extension settings.",
                    ext_dir.display()
                ));
            }
            Err(err) => {
                log::warn!(
                    "Failed to sync extension bridge_port.json at {}: {err}",
                    ext_dir.display()
                );
                warning = Some(format!(
                    "BRIDGE_PORT_SYNC_FAILED: Failed to update extension bridge_port.json at {} ({err}). Update the bridge port manually if needed.",
                    ext_dir.display()
                ));
            }
        }
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let user_sync_dir = PathBuf::from(local_app_data).join("KonoAssetPlus");
        if let Err(err) = write_port_file_atomic(&user_sync_dir, port) {
            log::warn!(
                "Failed to sync user-writable bridge_port.json at {}: {err}",
                user_sync_dir.display()
            );
        }
    }
    warning
}

pub fn status(resources: Option<PathBuf>, local_data: Option<PathBuf>) -> LocalBridgeStatus {
    let found = find_bridge(build_roots(resources, local_data.clone()));
    let port = resolve_config_path(found.as_ref(), local_data)
        .map(|p| configured_port(&p))
        .unwrap_or(DEFAULT_BRIDGE_PORT);
    let running = probe_konoasset_health(port).is_some();
    let (exe_found, binary_path, error) = match found {
        Some(b) => (true, Some(b.exe_path.to_string_lossy().into_owned()), None),
        None => (
            false,
            None,
            if running {
                None
            } else {
                Some("KonoAsset-Bridge.exe not found".to_string())
            },
        ),
    };
    LocalBridgeStatus {
        running,
        exe_found,
        port,
        binary_path,
        error,
        warning: None,
    }
}

pub fn start_and_wait(resources: Option<PathBuf>, local_data: Option<PathBuf>) -> LocalBridgeStatus {
    let found = find_bridge(build_roots(resources.clone(), local_data.clone()));
    let port = resolve_config_path(found.as_ref(), local_data.clone())
        .map(|p| configured_port(&p))
        .unwrap_or(DEFAULT_BRIDGE_PORT);
    let binary_path = found
        .as_ref()
        .map(|b| b.exe_path.to_string_lossy().into_owned());

    if probe_konoasset_health(port).is_some() {
        let warning = found
            .as_ref()
            .and_then(|b| write_extension_port_file(&b.dir, port));
        return LocalBridgeStatus {
            running: true,
            exe_found: found.is_some(),
            port,
            binary_path,
            error: None,
            warning,
        };
    }

    if found.is_none() {
        return LocalBridgeStatus {
            running: false,
            exe_found: false,
            port,
            binary_path: None,
            error: Some("KonoAsset-Bridge.exe not found".to_string()),
            warning: None,
        };
    }

    LAST_EXIT_CODE.store(0, Ordering::Release);
    std::thread::spawn(move || run(resources, local_data));
    let running = wait_until_running(port, START_TIMEOUT);
    let warning = if running {
        found
            .as_ref()
            .and_then(|b| write_extension_port_file(&b.dir, port))
    } else {
        None
    };
    let error = if running {
        None
    } else if LAST_EXIT_CODE.load(Ordering::Acquire) == EXIT_ADDR_IN_USE {
        Some(format!(
            "Port {port} is already in use by another application"
        ))
    } else {
        Some(format!(
            "KonoAsset-Bridge.exe did not respond on port {port} in time"
        ))
    };
    LocalBridgeStatus {
        running,
        exe_found: true,
        port,
        binary_path,
        error,
        warning,
    }
}

pub fn set_port_and_restart(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
    port: u16,
) -> SetBridgePortResult {
    let found = find_bridge(build_roots(resources.clone(), local_data.clone()));
    let Some(cfg_path) = resolve_config_path(found.as_ref(), local_data.clone()) else {
        return SetBridgePortResult {
            ok: false,
            port,
            previous_port: DEFAULT_BRIDGE_PORT,
            error_code: Some("CONFIG_PATH_UNAVAILABLE".to_string()),
            conflict_warning: Some("Could not resolve bridge config path.".to_string()),
            suggested_port: None,
            restarted: false,
        };
    };
    let previous_port = configured_port(&cfg_path);

    let check = probe_bridge_port(port);
    match check.state {
        BridgePortState::InvalidRange => {
            return SetBridgePortResult {
                ok: false,
                port,
                previous_port,
                error_code: Some("INVALID_RANGE".to_string()),
                conflict_warning: check.conflict_warning,
                suggested_port: check.suggested_port,
                restarted: false,
            };
        }
        BridgePortState::ReservedTestPort => {
            return SetBridgePortResult {
                ok: false,
                port,
                previous_port,
                error_code: Some("RESERVED_TEST_PORT".to_string()),
                conflict_warning: check.conflict_warning,
                suggested_port: check.suggested_port,
                restarted: false,
            };
        }
        BridgePortState::OccupiedByOther => {
            return SetBridgePortResult {
                ok: false,
                port,
                previous_port,
                error_code: Some("PORT_IN_USE".to_string()),
                conflict_warning: check.conflict_warning,
                suggested_port: check.suggested_port,
                restarted: false,
            };
        }
        BridgePortState::OccupiedByBridge if port == previous_port => {
            let warning = found
                .as_ref()
                .and_then(|b| write_extension_port_file(&b.dir, port));
            return SetBridgePortResult {
                ok: true,
                port,
                previous_port,
                error_code: warning
                    .as_ref()
                    .map(|_| "BRIDGE_PORT_SYNC_SKIPPED".to_string()),
                conflict_warning: warning,
                suggested_port: None,
                restarted: false,
            };
        }
        BridgePortState::OccupiedByBridge | BridgePortState::Free => {}
    }

    let _port_guard = PORT_CHANGE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // C-02: 旧ブリッジプロセスが config.json を書き換える競合を防ぐため、停止完了後に config.json を更新する。
    let had_pipe = stop_managed_bridge(previous_port);

    // M-5: 外部起動ブリッジが旧ポートで稼働中の場合は config.json / bridge_port.json を書き換えず不整合を防ぐ。
    if !had_pipe && previous_port != port && probe_konoasset_health(previous_port).is_some() {
        return SetBridgePortResult {
            ok: false,
            port: previous_port,
            previous_port,
            error_code: Some("EXTERNAL_BRIDGE_RUNNING".to_string()),
            conflict_warning: Some(format!(
                "An externally launched bridge is still running on port {previous_port}. Stop or restart it before changing the port to {port}."
            )),
            suggested_port: None,
            restarted: false,
        };
    }

    if let Err(err) = write_configured_port(&cfg_path, port) {
        // H-4: 停止後に設定書き込みが失敗した場合、旧ポートでブリッジを復旧起動する。
        if had_pipe {
            std::thread::spawn(move || run(resources, local_data));
        }
        return SetBridgePortResult {
            ok: false,
            port,
            previous_port,
            error_code: Some("CONFIG_WRITE_FAILED".to_string()),
            conflict_warning: Some(err),
            suggested_port: None,
            restarted: false,
        };
    }

    if found.is_none() {
        return SetBridgePortResult {
            ok: true,
            port,
            previous_port,
            error_code: Some("EXE_NOT_FOUND".to_string()),
            conflict_warning: None,
            suggested_port: None,
            restarted: false,
        };
    }

    let wait_start = Instant::now() + Duration::from_secs(5);
    while STARTING.load(Ordering::Acquire) && Instant::now() < wait_start {
        std::thread::sleep(Duration::from_millis(25));
    }
    LAST_EXIT_CODE.store(0, Ordering::Release);
    let res_clone = resources.clone();
    let local_clone = local_data.clone();
    std::thread::spawn(move || run(res_clone, local_clone));
    if wait_until_running(port, START_TIMEOUT) {
        if let Some(ref b) = found {
            write_extension_port_file(&b.dir, port);
        }
        return SetBridgePortResult {
            ok: true,
            port,
            previous_port,
            error_code: None,
            conflict_warning: None,
            suggested_port: None,
            restarted: true,
        };
    }

    let exit_code = LAST_EXIT_CODE.load(Ordering::Acquire);
    let _ = write_configured_port(&cfg_path, previous_port);
    if had_pipe {
        std::thread::spawn(move || run(resources, local_data));
    }
    let error_code = if exit_code == EXIT_ADDR_IN_USE {
        "ADDR_IN_USE"
    } else {
        "START_TIMEOUT"
    };
    SetBridgePortResult {
        ok: false,
        port,
        previous_port,
        error_code: Some(error_code.to_string()),
        conflict_warning: Some(format!(
            "Failed to start bridge on port {port}; reverted to {previous_port}."
        )),
        suggested_port: suggest_free_port(port),
        restarted: false,
    }
}

fn append_bridge_log_line_with_cap(
    log_path: &Path,
    stream_name: &str,
    line: &str,
    max_bytes: u64,
) {
    let _guard = BRIDGE_LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(log_path)
        && meta.len() >= max_bytes
    {
        let mut backup = log_path.as_os_str().to_os_string();
        backup.push(".1");
        let backup_path = PathBuf::from(backup);
        let _ = fs::remove_file(&backup_path);
        let _ = fs::rename(log_path, &backup_path);
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(file, "[{ts}][{stream_name}] {line}");
    }
}

fn spawn_bridge_log_forwarder<R: Read + Send + 'static>(
    reader: R,
    stream_name: &'static str,
    log_path: Option<PathBuf>,
) {
    let _ = std::thread::Builder::new()
        .name(format!("bridge-{stream_name}"))
        .spawn(move || {
            let buf = BufReader::new(reader);
            for line in buf.lines().map_while(Result::ok) {
                if stream_name == "stderr" {
                    log::warn!("[bridge:stderr] {line}");
                } else {
                    log::info!("[bridge:stdout] {line}");
                }
                if let Some(ref path) = log_path {
                    append_bridge_log_line_with_cap(
                        path,
                        stream_name,
                        &line,
                        BRIDGE_LOG_MAX_BYTES,
                    );
                }
            }
        });
}

fn resolve_plugin_data_dir(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Option<PathBuf> {
    let cfg_path = if let Some(Bridge { dir, .. }) =
        find_bridge(build_roots(resources, local_data.clone()))
    {
        config_path(&dir, local_data)
    } else {
        local_data?.join("bridge_data").join("config.json")
    };
    if let Ok(text) = fs::read_to_string(&cfg_path)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
        && let Some(dir) = val
            .get("plugin_data_dir")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        return Some(PathBuf::from(dir));
    }
    cfg_path.parent().map(Path::to_path_buf)
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, val) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&val.to_be_bytes());
    }
    out
}

fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = sha256_bytes(key);
        key_block[..32].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(BLOCK_SIZE + msg.len());
    for &b in &key_block {
        inner.push(b ^ 0x36);
    }
    inner.extend_from_slice(msg);
    let inner_hash = sha256_bytes(&inner);

    let mut outer = Vec::with_capacity(BLOCK_SIZE + 32);
    for &b in &key_block {
        outer.push(b ^ 0x5c);
    }
    outer.extend_from_slice(&inner_hash);
    let mac = sha256_bytes(&outer);
    let mut hex = String::with_capacity(64);
    for b in mac {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn generate_approval_secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn write_local_full_approval_ticket_with_secret(
    plugin_data_dir: &Path,
    secret: &str,
) -> Result<String, String> {
    let secret = secret.trim();
    if secret.is_empty() {
        return Err("Bridge approval secret is not initialized; restart local bridge".to_string());
    }
    fs::create_dir_all(plugin_data_dir)
        .map_err(|e| format!("Failed to prepare plugin_data_dir: {e}"))?;
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let expires_at = now.saturating_add(LOCAL_FULL_APPROVAL_TTL_SECS);
    let canonical = format!("v1:{token}:{now}:{expires_at}");
    let mac = hmac_sha256_hex(secret.as_bytes(), canonical.as_bytes());
    let payload = serde_json::json!({
        "token": token,
        "issuedAt": now,
        "expiresAt": expires_at,
        "mac": mac,
    });
    let serialized = serde_json::to_string(&payload)
        .map_err(|e| format!("Failed to serialize approval ticket: {e}"))?;
    let target = plugin_data_dir.join(LOCAL_FULL_APPROVAL_FILE);
    let tmp_id = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = plugin_data_dir.join(format!(
        "{LOCAL_FULL_APPROVAL_FILE}.{}.{tmp_id}.tmp",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .access_mode(GENERIC_WRITE | WRITE_DAC)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("Failed to create approval ticket: {e}"))?;
    if let Err(err) = restrict_file_to_current_user(&file)
        .and_then(|_| file.write_all(serialized.as_bytes()))
        .and_then(|_| file.sync_all())
    {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to write approval ticket: {err}"));
    }
    drop(file);
    if let Err(err) = atomic_replace_file(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to commit approval ticket: {err}"));
    }
    Ok(token)
}

fn current_user_sid_string() -> std::io::Result<String> {
    let mut token_handle: *mut c_void = std::ptr::null_mut();
    // SAFETY: GetCurrentProcess は擬似ハンドルを返し、OpenProcessToken が有効な token_handle を書き込む。
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token_handle) };
    if opened == 0 {
        return Err(std::io::Error::last_os_error());
    }
    struct HandleGuard(*mut c_void);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: OpenProcessToken が返した有効なハンドル。
                unsafe { CloseHandle(self.0) };
            }
        }
    }
    let _guard = HandleGuard(token_handle);

    let mut needed: u32 = 0;
    // SAFETY: サイズ問い合わせのためバッファに null / 0 を渡す。
    let probe = unsafe {
        GetTokenInformation(
            token_handle,
            TOKEN_USER_INFO_CLASS,
            std::ptr::null_mut(),
            0,
            &mut needed,
        )
    };
    if probe == 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER) || needed == 0 {
            return Err(err);
        }
    }
    let word_len = (needed as usize).div_ceil(std::mem::size_of::<usize>());
    let mut buf = vec![0usize; word_len];
    let buf_bytes = (buf.len() * std::mem::size_of::<usize>()) as u32;
    // SAFETY: buf は usize 境界整列かつ needed バイト以上確保済みで、TokenUser を受け取る。
    let ok = unsafe {
        GetTokenInformation(
            token_handle,
            TOKEN_USER_INFO_CLASS,
            buf.as_mut_ptr().cast::<c_void>(),
            buf_bytes,
            &mut needed,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: GetTokenInformation(TokenUser) 成功後のバッファ先頭は usize 境界整列された TokenUser 構造体。
    let token_user = unsafe { &*(buf.as_ptr().cast::<TokenUser>()) };
    let mut sid_ptr: *mut u16 = std::ptr::null_mut();
    // SAFETY: token_user.user.sid は有効な SID ポインタ。
    if unsafe { ConvertSidToStringSidW(token_user.user.sid, &mut sid_ptr) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    struct LocalAllocGuard(*mut c_void);
    impl Drop for LocalAllocGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: Win32 API が LocalAlloc で確保したバッファ。
                unsafe { LocalFree(self.0) };
            }
        }
    }
    let _sid_guard = LocalAllocGuard(sid_ptr.cast::<c_void>());
    // SAFETY: ConvertSidToStringSidW は NUL 終端 UTF-16 文字列を返す。
    let mut len = 0usize;
    unsafe {
        while *sid_ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(sid_ptr, len);
        Ok(String::from_utf16_lossy(slice))
    }
}

/// L-01: 承認チケットの DACL を現ユーザーと SYSTEM のみ（継承遮断）へ限定する。
fn restrict_file_to_current_user(file: &fs::File) -> std::io::Result<()> {
    let user_sid = current_user_sid_string()?;
    let sddl = format!("D:P(A;;FA;;;{user_sid})(A;;FA;;;SY)");
    let sddl_w: Vec<u16> = sddl.encode_utf16().chain(std::iter::once(0)).collect();
    let mut sd_ptr: *mut c_void = std::ptr::null_mut();
    // SAFETY: sddl_w は NUL 終端 UTF-16 文字列。成功時は sd_ptr を LocalFree で解放する。
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_w.as_ptr(),
            SDDL_REVISION_1,
            &mut sd_ptr,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    struct SdGuard(*mut c_void);
    impl Drop for SdGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: ConvertStringSecurityDescriptorToSecurityDescriptorW が確保した領域。
                unsafe { LocalFree(self.0) };
            }
        }
    }
    let _sd_guard = SdGuard(sd_ptr);
    let mut dacl_present: i32 = 0;
    let mut dacl_defaulted: i32 = 0;
    let mut dacl_ptr: *mut c_void = std::ptr::null_mut();
    // SAFETY: sd_ptr は有効なセキュリティ記述子。
    if unsafe {
        GetSecurityDescriptorDacl(sd_ptr, &mut dacl_present, &mut dacl_ptr, &mut dacl_defaulted)
    } == 0
        || dacl_present == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: file.as_raw_handle() は有効な開いたファイルハンドル、dacl_ptr は _sd_guard 生存中有効。
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            dacl_ptr,
            std::ptr::null_mut(),
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32));
    }
    Ok(())
}

/// Tauri ネイティブ確認ダイアログを表示し、承認時のみ `local_full` 有効化用のワンタイム承認トークンを発行する。
pub fn approve_local_full_token(
    resources: Option<PathBuf>,
    local_data: Option<PathBuf>,
) -> Result<Option<String>, String> {
    let secret = require_approval_secret()?;
    let plugin_dir = resolve_plugin_data_dir(resources, local_data)
        .ok_or_else(|| "Bridge plugin_data_dir could not be resolved".to_string())?;
    let title = "KonoAsset-Plus — local_full MCP トークン有効化の確認";
    let body = concat!(
        "local_full（書き込み可能）MCP トークンを有効化しますか？\n\n",
        "有効化すると、このトークンを持つ外部 AI / MCP クライアントが、アセットのタグ編集・コーデ登録・インポートなどの書き込み操作を実行できるようになります。\n",
        "信頼できるローカル AI クライアントでのみ使用してください。"
    );
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let body_w: Vec<u16> = body.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: title_w と body_w は NUL 終端された有効な UTF-16 文字列。
    let choice = unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body_w.as_ptr(),
            title_w.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_TOPMOST,
        )
    };
    if choice != IDYES {
        return Ok(None);
    }
    write_local_full_approval_ticket_with_secret(&plugin_dir, &secret).map(Some)
}

/// 純Rust製 `KonoAsset-Bridge.exe` を起動してライフサイクルを監視する。
pub fn run(resources: Option<PathBuf>, local_data: Option<PathBuf>) {
    if STARTING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let _guard = StartingGuard;

    let log_path = local_data
        .as_ref()
        .map(|d| d.join("logs").join(BRIDGE_LOG_FILE));
    let Some(Bridge { dir, exe_path }) = find_bridge(build_roots(resources, local_data.clone()))
    else {
        log::info!("KonoAsset-Bridge.exe not found; skipping bridge start");
        return;
    };
    let config = config_path(&dir, local_data);
    let port = configured_port(&config);
    write_extension_port_file(&dir, port);
    if probe_konoasset_health(port).is_some() {
        return;
    }
    let approval_secret = generate_approval_secret();
    let mut command = Command::new(&exe_path);
    command.env_remove("KAP_DEV_SERVER");
    command.env(APPROVAL_SECRET_ENV, &approval_secret);
    #[cfg(debug_assertions)]
    command.env("KAP_DEV_SERVER", "1");
    let child = command
        .arg("--config")
        .arg(&config)
        .arg("--parent-stdin")
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(err) => {
            log::warn!("Failed to start {:?}: {err}", exe_path);
            return;
        }
    };
    if let Some(stdout) = child.stdout.take() {
        spawn_bridge_log_forwarder(stdout, "stdout", log_path.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_bridge_log_forwarder(stderr, "stderr", log_path);
    }
    let stdin = child.stdin.take();
    let job = JobObject::assign_child(&child);
    let child_id = child.id();
    let previous = {
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut secret_slot = APPROVAL_SECRET.lock().unwrap_or_else(|e| e.into_inner());
            *secret_slot = Some(approval_secret);
        }
        slot.replace(ManagedBridge {
            stdin,
            child,
            _job: job,
        })
    };
    if let Some(mut prev) = previous {
        drop(prev.stdin.take());
        let _ = prev.child.kill();
        let _ = prev.child.wait();
    }
    // 起動完了を待ってから STARTING ガードを解放する
    let _ = wait_until_running(port, Duration::from_secs(3));
    drop(_guard);
    loop {
        std::thread::sleep(Duration::from_millis(200));
        let mut slot = MANAGED_BRIDGE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(managed) = slot.as_mut() else {
            break;
        };
        if managed.child.id() != child_id {
            break;
        }
        match managed.child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    LAST_EXIT_CODE.store(0, Ordering::Release);
                } else {
                    let code = status.code().unwrap_or(-1);
                    LAST_EXIT_CODE.store(code, Ordering::Release);
                    log::warn!("Bridge exited with {status}");
                }
                *slot = None;
                clear_approval_secret();
                break;
            }
            Ok(None) => {}
            Err(err) => {
                LAST_EXIT_CODE.store(-1, Ordering::Release);
                log::warn!("Could not wait for bridge: {err}");
                *slot = None;
                clear_approval_secret();
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(config_path(dir, local.clone()), portable);
        fs::create_dir_all(fallback.parent().unwrap()).unwrap();
        fs::write(&fallback, "{}").unwrap();
        assert_eq!(config_path(dir, local.clone()), fallback);
        fs::write(&portable, "{}").unwrap();
        assert_eq!(config_path(dir, local), portable);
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
        fs::create_dir_all(&bridge_dir).unwrap();

        // extension/ が無ければファイルもディレクトリも作らない
        write_extension_port_file(&bridge_dir, 19005);
        assert!(!bridge_dir.join("extension").exists());

        // extension/ がある場合は bridge_port.json にポート番号を書き出す
        let ext_dir = bridge_dir.join("extension");
        fs::create_dir_all(&ext_dir).unwrap();
        write_extension_port_file(&bridge_dir, 19005);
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
    fn approval_ticket_has_protected_dacl_for_current_user_and_system_only() {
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

        struct TestLocalGuard(*mut c_void);
        impl Drop for TestLocalGuard {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    // SAFETY: Buffer allocated by Win32 `LocalAlloc`.
                    unsafe { LocalFree(self.0) };
                }
            }
        }

        const READ_CONTROL: u32 = 0x0002_0000;
        let root = tempfile::tempdir().expect("create tempdir");
        let _token = write_local_full_approval_ticket_with_secret(root.path(), "dacl-test-secret")
            .expect("write approval ticket");
        let ticket_path = root.path().join(LOCAL_FULL_APPROVAL_FILE);

        let file = OpenOptions::new()
            .access_mode(READ_CONTROL)
            .open(&ticket_path)
            .expect("open ticket with READ_CONTROL");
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
        let _sd_guard = TestLocalGuard(sd);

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
        assert_ne!(ok, 0, "ConvertSecurityDescriptorToStringSecurityDescriptorW failed");
        let _str_guard = TestLocalGuard(str_ptr.cast::<c_void>());
        // SAFETY: `str_ptr` points to `str_len` UTF-16 code units.
        let sddl = unsafe {
            String::from_utf16_lossy(std::slice::from_raw_parts(str_ptr, str_len as usize))
        };

        let sid = current_user_sid_string().expect("current user SID");
        assert!(sddl.starts_with("D:P"), "expected protected DACL (D:P), got: {sddl}");
        assert!(sddl.contains(&format!("(A;;FA;;;{sid})")), "missing current user ACE: {sddl}");
        assert!(sddl.contains("(A;;FA;;;SY)"), "missing SYSTEM ACE: {sddl}");
        assert_eq!(sddl.matches('(').count(), 2, "unexpected extra ACEs in DACL: {sddl}");
    }
}
