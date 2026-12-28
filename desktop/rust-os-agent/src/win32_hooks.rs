use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::time::{SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP, MOUSEINPUT, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage,
    UnhookWindowsHookEx, HHOOK, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_KEYDOWN, WM_LBUTTONDOWN, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
};

#[derive(Debug, Clone)]
pub enum HookEvent {
    EmergencyStop(String),
    UserInterrupt(String),
}

static DRIVE_ACTIVE: AtomicBool = AtomicBool::new(false);
static USER_INTERRUPTED: AtomicBool = AtomicBool::new(false);
static LAST_ESC_MS: AtomicU64 = AtomicU64::new(0);
static LAST_INT_MS: AtomicU64 = AtomicU64::new(0);
static HOOK_TX: std::sync::OnceLock<Sender<HookEvent>> = std::sync::OnceLock::new();

pub fn set_drive_monitoring(active: bool) {
    DRIVE_ACTIVE.store(active, Ordering::Relaxed);
}

pub fn clear_user_interrupt() {
    USER_INTERRUPTED.store(false, Ordering::SeqCst);
}

pub fn is_user_interrupted() -> bool {
    USER_INTERRUPTED.load(Ordering::SeqCst)
}

pub fn interruptible_sleep_ms(ms: u64) -> bool {
    let step = 10u64;
    let mut remaining = ms;
    while remaining > 0 {
        if USER_INTERRUPTED.load(Ordering::SeqCst) {
            return false;
        }
        let slice = remaining.min(step);
        std::thread::sleep(std::time::Duration::from_millis(slice));
        remaining = remaining.saturating_sub(slice);
    }
    !USER_INTERRUPTED.load(Ordering::SeqCst)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn emergency_release_modifiers() {
    unsafe {
        for vk in [0x11u16, 0x12, 0x10, 0x5B, 0x5C] {
            let k = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let _ = SendInput(&[k], std::mem::size_of::<INPUT>() as i32);
        }
        for flag in [MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP] {
            let m = INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: 0,
                        dwFlags: flag,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let _ = SendInput(&[m], std::mem::size_of::<INPUT>() as i32);
        }
    }
}

unsafe extern "system" fn ll_keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let msg = wparam.0 as u32;
        let injected = (info.flags.0 & 0x10) != 0;
        if !injected && (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) {
            if info.vkCode == 0x1B {
                // Global Double-Esc within 900ms
                let now = now_ms();
                let prev = LAST_ESC_MS.swap(now, Ordering::Relaxed);
                if prev > 0 && now.saturating_sub(prev) <= 900 {
                    LAST_ESC_MS.store(0, Ordering::Relaxed);
                    USER_INTERRUPTED.store(true, Ordering::SeqCst);
                    DRIVE_ACTIVE.store(false, Ordering::Relaxed);
                    emergency_release_modifiers();
                    if let Some(tx) = HOOK_TX.get() {
                        let _ = tx.send(HookEvent::EmergencyStop(
                            "Global Windows Double-Esc detected by Rust hook".to_string(),
                        ));
                    }
                }
            } else if DRIVE_ACTIVE.load(Ordering::Relaxed) {
                USER_INTERRUPTED.store(true, Ordering::SeqCst);
                let now = now_ms();
                let prev = LAST_INT_MS.load(Ordering::Relaxed);
                if now.saturating_sub(prev) >= 450 {
                    LAST_INT_MS.store(now, Ordering::Relaxed);
                    DRIVE_ACTIVE.store(false, Ordering::Relaxed);
                    if let Some(tx) = HOOK_TX.get() {
                        let _ = tx.send(HookEvent::UserInterrupt(
                            "Physical keyboard input detected while in Drive mode".to_string(),
                        ));
                    }
                }
            }
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

unsafe extern "system" fn ll_mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && DRIVE_ACTIVE.load(Ordering::Relaxed) {
        let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        let msg = wparam.0 as u32;
        let injected = (info.flags & 0x01) != 0;
        if !injected && (msg == WM_MOUSEMOVE || msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN) {
            USER_INTERRUPTED.store(true, Ordering::SeqCst);
            let now = now_ms();
            let prev = LAST_INT_MS.load(Ordering::Relaxed);
            if now.saturating_sub(prev) >= 450 {
                LAST_INT_MS.store(now, Ordering::Relaxed);
                DRIVE_ACTIVE.store(false, Ordering::Relaxed);
                if let Some(tx) = HOOK_TX.get() {
                    let _ = tx.send(HookEvent::UserInterrupt(
                        "Physical mouse movement/click detected while in Drive mode".to_string(),
                    ));
                }
            }
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

pub fn spawn_win32_hooks(tx: Sender<HookEvent>) {
    let _ = HOOK_TX.set(tx);
    std::thread::Builder::new()
        .name("edith-win32-hooks".to_string())
        .spawn(|| unsafe {
            let k_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), None, 0).ok();
            let m_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(ll_mouse_proc), None, 0).ok();
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if let Some(h) = k_hook {
                let _ = UnhookWindowsHookEx(h);
            }
            if let Some(h) = m_hook {
                let _ = UnhookWindowsHookEx(h);
            }
        })
        .ok();
}
