use super::shortcuts::{Hotkey, Window, Windows};
use std::{
    io,
    ptr::null_mut,
    sync::{Arc, Mutex, mpsc},
    thread::{self, JoinHandle},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM},
    System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    },
    UI::{
        Input::KeyboardAndMouse::{MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey},
        WindowsAndMessaging::{
            BringWindowToTop, EnumWindows, GetForegroundWindow, GetMessageW, GetWindowTextW,
            GetWindowThreadProcessId, IsIconic, IsWindowVisible, MSG, PM_NOREMOVE, PeekMessageW,
            PostThreadMessageW, SW_RESTORE, SW_SHOW, SetForegroundWindow, ShowWindowAsync,
            WM_HOTKEY, WM_QUIT,
        },
    },
};

pub(super) struct Worker {
    pub key: Option<Hotkey>,
    thread_id: u32,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    pub fn running(&self) -> bool {
        self.thread.as_ref().is_some_and(|t| !t.is_finished())
    }
    pub fn start(
        key: Option<Hotkey>,
        state: Arc<Mutex<Windows>>,
    ) -> io::Result<(Self, Option<String>)> {
        let (ready, rx) = mpsc::sync_channel(1);
        let binding = key.clone();
        let handle = thread::Builder::new()
            .name("konoasset-global-hotkey".into())
            .spawn(move || {
                // SAFETY: メッセージキューの作成、登録、受信、解除はすべてこのスレッドで行う。
                unsafe {
                    let mut msg = MSG::default();
                    PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
                    let mut error = None;
                    if let Some(hk) = &binding
                        && RegisterHotKey(null_mut(), 1, hk.modifiers | MOD_NOREPEAT, hk.vk) == 0
                    {
                        let code = io::Error::last_os_error()
                            .raw_os_error()
                            .unwrap_or_default();
                        error = Some(if code == 1409 {
                            format!(
                                "キー '{}' は他のアプリで使用中です。別のキーに変更してください。",
                                hk.label
                            )
                        } else {
                            format!("グローバルショートカット登録に失敗しました (WinError {code})")
                        });
                    }
                    let registered = binding.is_some() && error.is_none();
                    if ready.send((GetCurrentThreadId(), error)).is_ok() {
                        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                            if registered && msg.message == WM_HOTKEY && msg.wParam == 1 {
                                state
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .toggle(cfg!(test));
                            }
                        }
                    }
                    if registered {
                        UnregisterHotKey(null_mut(), 1);
                    }
                }
            })?;
        let (thread_id, error) = rx.recv().map_err(io::Error::other)?;
        Ok((
            Self {
                key,
                thread_id,
                thread: Some(handle),
            },
            error,
        ))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(thread) = self.thread.take() {
            if !thread.is_finished() {
                // SAFETY: start はメッセージキュー作成完了後にのみスレッドIDを受け取る。
                unsafe {
                    PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
                }
            }
            let _ = thread.join();
        }
    }
}

fn process_name(window: HWND) -> String {
    // SAFETY: PID、文字列の出力先を呼び出し中保持し、取得したハンドルは必ず閉じる。
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
            .rsplit('\\')
            .next()
            .unwrap_or_default()
            .to_owned()
    }
}

unsafe extern "system" fn collect(window: HWND, param: LPARAM) -> i32 {
    // SAFETY: EnumWindows は同じスレッドで同期的にこの関数を呼び出す。
    unsafe {
        if IsWindowVisible(window) == 0 {
            return 1;
        }
        let mut buf = [0u16; 2048];
        let n = GetWindowTextW(window, buf.as_mut_ptr(), buf.len() as i32);
        if n <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..n as usize])
            .trim()
            .to_string();
        if !title.is_empty() {
            let windows = &mut *(param as *mut Vec<Window>);
            windows.push(Window {
                handle: window as usize,
                title,
                process: process_name(window),
                minimized: IsIconic(window) != 0,
            });
        }
    }
    1
}

pub(super) fn enumerate() -> Vec<Window> {
    let mut list = Vec::new();
    // SAFETY: list は全コールバックの終了まで生存する。
    unsafe {
        EnumWindows(Some(collect), (&mut list as *mut Vec<Window>) as LPARAM);
    }
    list
}

pub(super) fn foreground() -> usize {
    // SAFETY: 戻り値は比較用の数値としてのみ扱う。
    unsafe { GetForegroundWindow() as usize }
}

pub(super) fn focus(window: &Window) -> bool {
    let target = window.handle as HWND;
    // SAFETY: 列挙結果のハンドルを再検証し、接続した入力キューは成功/失敗ともに切り離す。
    unsafe {
        let dest = GetWindowThreadProcessId(target, null_mut());
        if dest == 0 || process_name(target) != window.process {
            return false;
        }
        ShowWindowAsync(
            target,
            if window.minimized {
                SW_RESTORE
            } else {
                SW_SHOW
            },
        );
        let fg = GetWindowThreadProcessId(GetForegroundWindow(), null_mut());
        let current = GetCurrentThreadId();
        let link = |tid| tid != 0 && tid != current && AttachThreadInput(current, tid, 1) != 0;
        let attached = link(fg);
        let attached_target = dest != fg && link(dest);
        BringWindowToTop(target);
        let ok = SetForegroundWindow(target) != 0;
        if attached_target {
            AttachThreadInput(current, dest, 0);
        }
        if attached {
            AttachThreadInput(current, fg, 0);
        }
        ok
    }
}
