use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use jpeg_encoder::{ColorType, Encoder};
use windows::core::{w, BSTR, HSTRING, PWSTR};
use windows::Win32::Foundation::{BOOL, CloseHandle, HANDLE, HGLOBAL, HWND, LPARAM, MAX_PATH, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HDC, HMONITOR, MONITORINFOEXW, SRCCOPY,
};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::System::SystemInformation::{GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationValuePattern, TreeScope_Descendants, UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId, UIA_ControlTypePropertyId,
    UIA_EditControlTypeId, UIA_HyperlinkControlTypeId, UIA_InvokePatternId,
    UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_TabItemControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetSystemMetrics, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, PostMessageW,
    SetCursorPos, SetForegroundWindow, ShowWindow, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOWNORMAL, WM_CLOSE,
};

use crate::protocol::{
    base64_encode, clamp_volume_percent, fnv1a_64_hex, is_excluded_app, is_safe_http_url,
    map_media_virtual_key, map_virtual_key, normalize_box, redact_sensitive_text,
    resolve_allowlisted_app, sanitize_shortcut_name, speed_profile, ActionPayload, ActionResult,
    ActiveAppInfo, BoundingBox, DetectedElement, InstalledAppInfo, MonitorInfo, ObserveResult,
    Viewport, WindowInfo,
};
use crate::win32_hooks::{
    clear_user_interrupt, interruptible_sleep_ms, is_user_interrupted, set_drive_monitoring,
};

const CF_UNICODETEXT: u32 = 13;

struct ClipboardGuard;
impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

pub struct WindowsOsEngine {
    uia: IUIAutomation,
    last_frame_hash: Mutex<String>,
    app_cache: Mutex<HashMap<String, InstalledAppInfo>>,
}

impl WindowsOsEngine {
    pub fn new() -> Result<Self, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("Failed to initialize Windows UIAutomation: {e}"))?;
            Ok(Self {
                uia,
                last_frame_hash: Mutex::new(String::new()),
                app_cache: Mutex::new(HashMap::new()),
            })
        }
    }

    pub fn active_window_info(&self) -> ActiveAppInfo {
        unsafe {
            let hwnd = GetForegroundWindow();
            let window_title = read_window_title(hwnd);
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let app_name = process_name_from_pid(pid).unwrap_or_else(|| "Desktop".to_string());
            ActiveAppInfo {
                hwnd: hwnd.0 as i64,
                app_name,
                window_title,
                pid,
            }
        }
    }

    pub fn observe(&self, p: &ActionPayload) -> ObserveResult {
        let t0 = Instant::now();
        if let Some(m) = p.mode.as_deref() {
            set_drive_monitoring(m == "drive");
        }

        let active = self.active_window_info();
        let monitors = enumerate_monitors();
        let windows = enumerate_windows();
        let (vw, vh) = virtual_screen_dimensions();

        if is_excluded_app(&active.app_name) {
            return ObserveResult {
                ok: true,
                engine: "rust_win32_uia",
                active_app: ActiveAppInfo {
                    hwnd: active.hwnd,
                    app_name: active.app_name,
                    window_title: "[Redacted Excluded App]".to_string(),
                    pid: active.pid,
                },
                excluded: true,
                viewport: Viewport { width: vw, height: vh },
                monitors,
                windows,
                elements: Vec::new(),
                screenshot_data_url: None,
                frame_changed: false,
                frame_hash: None,
                duration_us: t0.elapsed().as_micros() as u64,
            };
        }

        let (elements, _) = self.scan_uia_elements(&active, vw, vh);

        let excluded_rects: Vec<BoundingBox> = windows
            .iter()
            .filter(|w| w.excluded && !w.minimized)
            .map(|w| w.box_rect.clone())
            .collect();

        let include_ss = p.include_screenshot.unwrap_or(true);
        let (screenshot_data_url, frame_changed, frame_hash) = self.capture_screen_internal(
            &monitors,
            p.monitor_id.as_deref(),
            &excluded_rects,
            include_ss,
        );

        ObserveResult {
            ok: true,
            engine: "rust_win32_uia",
            active_app: active,
            excluded: false,
            viewport: Viewport { width: vw, height: vh },
            monitors,
            windows,
            elements,
            screenshot_data_url,
            frame_changed,
            frame_hash,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    fn capture_screen_internal(
        &self,
        monitors: &[MonitorInfo],
        monitor_id: Option<&str>,
        excluded_rects: &[BoundingBox],
        encode_jpeg: bool,
    ) -> (Option<String>, bool, Option<String>) {
        let target = monitor_id
            .and_then(|id| monitors.iter().find(|m| m.id == id))
            .or_else(|| monitors.iter().find(|m| m.primary))
            .or_else(|| monitors.first());

        let (src_x, src_y, src_w, src_h) = match target {
            Some(m) => (m.x, m.y, m.width.max(1), m.height.max(1)),
            None => {
                let (vw, vh) = virtual_screen_dimensions();
                (0, 0, vw, vh)
            }
        };

        let max_w = 1280i32;
        let (dst_w, dst_h) = if src_w > max_w {
            let ratio = max_w as f64 / src_w as f64;
            (max_w, ((src_h as f64) * ratio).round().max(1.0) as i32)
        } else {
            (src_w, src_h)
        };

        unsafe {
            let hdc_screen = GetDC(HWND::default());
            if hdc_screen.0.is_null() {
                return (None, false, None);
            }
            let hdc_mem = CreateCompatibleDC(hdc_screen);
            let hbm = CreateCompatibleBitmap(hdc_screen, src_w, src_h);
            let old = SelectObject(hdc_mem, hbm);
            let _ = BitBlt(hdc_mem, 0, 0, src_w, src_h, hdc_screen, src_x, src_y, SRCCOPY);

            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = src_w;
            bmi.bmiHeader.biHeight = -src_h;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB.0;

            let mut bgra = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
            let lines = GetDIBits(
                hdc_mem,
                hbm,
                0,
                src_h as u32,
                Some(bgra.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            );

            SelectObject(hdc_mem, old);
            let _ = DeleteObject(hbm);
            let _ = DeleteDC(hdc_mem);
            let _ = ReleaseDC(HWND::default(), hdc_screen);

            if lines == 0 {
                return (None, false, None);
            }

            // Downscale BGRA -> RGB and black out any excluded password-manager window bounds
            let mut rgb = vec![0u8; (dst_w as usize) * (dst_h as usize) * 3];
            for dy in 0..dst_h {
                let sy = ((dy as i64 * src_h as i64) / dst_h as i64) as i32;
                let abs_y = src_y + sy;
                for dx in 0..dst_w {
                    let sx = ((dx as i64 * src_w as i64) / dst_w as i64) as i32;
                    let abs_x = src_x + sx;

                    let redacted_px = excluded_rects.iter().any(|r| {
                        abs_x >= r.x && abs_x <= r.x + r.w && abs_y >= r.y && abs_y <= r.y + r.h
                    });

                    let d_idx = ((dy as usize) * (dst_w as usize) + (dx as usize)) * 3;
                    if redacted_px {
                        rgb[d_idx] = 12;
                        rgb[d_idx + 1] = 16;
                        rgb[d_idx + 2] = 24;
                    } else {
                        let s_idx = ((sy as usize) * (src_w as usize) + (sx as usize)) * 4;
                        rgb[d_idx] = bgra[s_idx + 2];
                        rgb[d_idx + 1] = bgra[s_idx + 1];
                        rgb[d_idx + 2] = bgra[s_idx];
                    }
                }
            }

            let hash = fnv1a_64_hex(&rgb);
            let mut changed = true;
            if let Ok(mut guard) = self.last_frame_hash.lock() {
                changed = *guard != hash;
                *guard = hash.clone();
            }

            if !encode_jpeg || !changed {
                return (None, changed, Some(hash));
            }

            let mut jpeg_buf = Vec::new();
            let encoder = Encoder::new(&mut jpeg_buf, 74);
            if encoder.encode(&rgb, dst_w as u16, dst_h as u16, ColorType::Rgb).is_err() {
                return (None, changed, Some(hash));
            }
            let data_url = format!("data:image/jpeg;base64,{}", base64_encode(&jpeg_buf));
            (Some(data_url), changed, Some(hash))
        }
    }

    fn scan_uia_elements(&self, active: &ActiveAppInfo, vw: i32, vh: i32) -> (Vec<DetectedElement>, Vec<IUIAutomationElement>) {
        let mut out = Vec::new();
        let mut raw_elems = Vec::new();
        unsafe {
            let hwnd = HWND(active.hwnd as *mut _);
            let root = if !hwnd.0.is_null() {
                self.uia.ElementFromHandle(hwnd).ok()
            } else {
                self.uia.GetRootElement().ok()
            };
            let Some(root) = root else {
                return (out, raw_elems);
            };

            let control_types = [
                UIA_ButtonControlTypeId,
                UIA_EditControlTypeId,
                UIA_ComboBoxControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_ListItemControlTypeId,
            ];

            let mut conds = Vec::with_capacity(control_types.len());
            for ct in control_types {
                let v = VARIANT::from(ct.0);
                if let Ok(c) = self.uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &v) {
                    conds.push(Some(c));
                }
            }
            if conds.is_empty() {
                return (out, raw_elems);
            }
            let Ok(or_cond) = self.uia.CreateOrConditionFromArray(&conds) else {
                return (out, raw_elems);
            };
            let Ok(found) = root.FindAll(TreeScope_Descendants, &or_cond) else {
                return (out, raw_elems);
            };

            let count = found.Length().unwrap_or(0).min(120);
            let mut idx = 1usize;
            for i in 0..count {
                if idx > 40 {
                    break;
                }
                let Ok(el) = found.GetElement(i) else { continue };
                let Ok(rect) = el.CurrentBoundingRectangle() else { continue };
                let w = rect.right - rect.left;
                let h = rect.bottom - rect.top;
                if w < 4 || h < 4 {
                    continue;
                }

                let is_pwd = el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false);
                let enabled = el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
                let focused = el.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false);
                let role_raw = el.CurrentLocalizedControlType().ok().map(|s| s.to_string()).unwrap_or_else(|| "control".to_string());
                let auto_id = el.CurrentAutomationId().ok().map(|s| s.to_string()).unwrap_or_default();

                let mut label = if is_pwd {
                    "[Password Field]".to_string()
                } else {
                    el.CurrentName().ok().map(|s| s.to_string()).unwrap_or_default().trim().to_string()
                };
                if label.is_empty() {
                    label = role_raw.clone();
                }
                if label.chars().count() > 80 {
                    label = label.chars().take(80).collect();
                }

                out.push(DetectedElement {
                    id: format!("win-el-{idx}"),
                    handle: format!("#{idx}"),
                    role: role_raw.to_ascii_lowercase(),
                    label,
                    box_rect: BoundingBox { x: rect.left, y: rect.top, w, h },
                    normalized_box: normalize_box(rect.left, rect.top, w, h, vw, vh),
                    enabled,
                    focused,
                    is_password: is_pwd,
                    app_name: active.app_name.clone(),
                    window_title: active.window_title.clone(),
                    automation_id: auto_id,
                });
                raw_elems.push(el);
                idx += 1;
            }
        }
        (out, raw_elems)
    }

    pub fn release_all(&self) -> ActionResult {
        let t0 = Instant::now();
        set_drive_monitoring(false);
        for vk in [0x11u16, 0x12, 0x10, 0x5B, 0x5C] {
            send_key_vk(vk, true);
        }
        send_mouse_flags(MOUSEEVENTF_LEFTUP.0, 0);
        send_mouse_flags(MOUSEEVENTF_RIGHTUP.0, 0);
        ActionResult {
            ok: true,
            engine: "rust_win32_uia",
            message: "Released all held modifier keys and mouse buttons.".to_string(),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn sync_mode(&self, p: &ActionPayload) -> ActionResult {
        let t0 = Instant::now();
        let drive = p.mode.as_deref() == Some("drive") || p.drive_active == Some(true);
        set_drive_monitoring(drive);
        clear_user_interrupt();
        ActionResult {
            ok: true,
            engine: "rust_win32_uia",
            message: format!("Synced native hook monitoring (drive={drive})."),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn cancel_pending(&self) -> ActionResult {
        let mut res = self.release_all();
        res.message = "Cancelled pending native OS action and released modifiers.".to_string();
        res
    }

    pub fn execute_action(&self, p: &ActionPayload) -> ActionResult {
        let t0 = Instant::now();
        clear_user_interrupt();
        if let Some(m) = p.mode.as_deref() {
            set_drive_monitoring(m == "drive");
        }
        let (char_delay_ms, drag_steps, drag_step_ms) = speed_profile(p.speed.as_deref());

        let act = p.action.as_deref().unwrap_or("");
        let active = self.active_window_info();

        // Read-only / safe whole-PC discovery works cleanly while still blocking excluded password managers
        match act {
            "list_windows" => {
                let windows = enumerate_windows();
                return ActionResult {
                    ok: true,
                    engine: "rust_win32_uia",
                    message: format!("Enumerated {} visible desktop windows.", windows.len()),
                    data: serde_json::to_value(&windows).ok(),
                    duration_us: t0.elapsed().as_micros() as u64,
                };
            }
            "list_apps" => {
                let apps = self.discover_start_menu_apps();
                return ActionResult {
                    ok: true,
                    engine: "rust_win32_uia",
                    message: format!("Discovered {} installed Start Menu apps.", apps.len()),
                    data: serde_json::to_value(&apps).ok(),
                    duration_us: t0.elapsed().as_micros() as u64,
                };
            }
            "system_info" => {
                let info = collect_system_telemetry(&enumerate_monitors());
                return ActionResult {
                    ok: true,
                    engine: "rust_win32_uia",
                    message: "Collected system telemetry (0 inbound ports, firewall untouched).".to_string(),
                    data: Some(info),
                    duration_us: t0.elapsed().as_micros() as u64,
                };
            }
            "clipboard_read" => {
                return match read_clipboard_text() {
                    Ok(raw) => {
                        let (scrubbed, redacted) = redact_sensitive_text(&raw);
                        ActionResult {
                            ok: true,
                            engine: "rust_win32_uia",
                            message: if redacted {
                                "Read Windows clipboard (detected secrets redacted).".to_string()
                            } else {
                                format!("Read {} characters from Windows clipboard.", scrubbed.chars().count())
                            },
                            data: Some(serde_json::json!({ "text": scrubbed, "redacted": redacted })),
                            duration_us: t0.elapsed().as_micros() as u64,
                        }
                    }
                    Err(e) => ActionResult { ok: false, engine: "rust_win32_uia", message: e, data: None, duration_us: t0.elapsed().as_micros() as u64 },
                };
            }
            _ => {}
        }

        if is_excluded_app(&active.app_name) && !matches!(act, "focus_window" | "minimize_window" | "media_key" | "set_volume") {
            return ActionResult {
                ok: false,
                engine: "rust_win32_uia",
                message: format!("Blocked action inside excluded app {}.", active.app_name),
                data: None,
                duration_us: t0.elapsed().as_micros() as u64,
            };
        }

        let bg_mode = p.mode.as_deref() == Some("background");
        let (vw, vh) = virtual_screen_dimensions();

        let res: Result<(String, Option<serde_json::Value>), String> = match act {
            "focus_window" | "minimize_window" | "maximize_window" | "restore_window" | "close_window" => {
                self.control_window(act, p.hwnd, p.window_filter.as_deref())
                    .map(|msg| (msg, None))
            }
            "clipboard_write" => {
                let text = p.text.as_deref().unwrap_or("");
                let (_, has_secret) = redact_sensitive_text(text);
                if has_secret {
                    Err("Refused to write detected secret/API key to clipboard.".to_string())
                } else {
                    write_clipboard_text(text).map(|_| (format!("Copied {} characters to clipboard", text.chars().count()), None))
                }
            }
            "media_key" => {
                let ma = p.media_action.as_deref().unwrap_or("play_pause");
                match map_media_virtual_key(ma) {
                    Some(vk) => {
                        send_key_vk(vk, false);
                        send_key_vk(vk, true);
                        Ok((format!("Dispatched hardware media key {ma}"), None))
                    }
                    None => Err(format!("Unsupported media action '{ma}'")),
                }
            }
            "set_volume" => {
                let lvl = clamp_volume_percent(p.volume_level.unwrap_or(50));
                set_master_volume_percent(lvl).map(|_| (format!("System master volume set to {lvl}%"), None))
            }
            "lock_screen" => {
                unsafe { LockWorkStation().map_err(|e| format!("LockWorkStation failed: {e}"))?; }
                Ok(("Workstation locked cleanly.".to_string(), None))
            }
            "move" => match (p.x, p.y) {
                (Some(x), Some(y)) => {
                    unsafe { let _ = SetCursorPos(x, y); }
                    Ok((format!("Moved pointer to ({x}, {y})"), None))
                }
                _ => Err("Missing coordinates for move".to_string()),
            },
            "click" | "double_click" | "right_click" | "focus" | "type" | "click_element" | "focus_element" | "type_element" if p.target_handle.is_some() => {
                let handle = p.target_handle.as_deref().unwrap_or("");
                let (elems, raw_elems) = self.scan_uia_elements(&active, vw, vh);
                if let Some(pos) = elems.iter().position(|e| e.handle == handle || e.id == handle) {
                    let meta = &elems[pos];
                    if meta.is_password {
                        Err("Password field interaction blocked for security.".to_string())
                    } else if bg_mode && (act == "click" || act == "click_element" || act == "type" || act == "type_element") {
                        self.try_uia_background_action(&raw_elems[pos], act, p.text.as_deref().unwrap_or(""), meta)
                            .map(|m| (m, None))
                    } else {
                        let cx = meta.box_rect.x + meta.box_rect.w / 2;
                        let cy = meta.box_rect.y + meta.box_rect.h / 2;
                        unsafe { let _ = SetCursorPos(cx, cy); }
                        std::thread::sleep(Duration::from_millis(15));
                        match act {
                            "click" | "click_element" => {
                                click_left();
                                Ok((format!("Clicked {} ({})", meta.handle, meta.label), None))
                            }
                            "double_click" => {
                                click_left();
                                std::thread::sleep(Duration::from_millis(45));
                                click_left();
                                Ok((format!("Double-clicked {} ({})", meta.handle, meta.label), None))
                            }
                            "right_click" => {
                                send_mouse_flags(MOUSEEVENTF_RIGHTDOWN.0, 0);
                                send_mouse_flags(MOUSEEVENTF_RIGHTUP.0, 0);
                                Ok((format!("Right-clicked {} ({})", meta.handle, meta.label), None))
                            }
                            "focus" | "focus_element" => {
                                let _ = unsafe { raw_elems[pos].SetFocus() };
                                Ok((format!("Focused {} ({})", meta.handle, meta.label), None))
                            }
                            "type" | "type_element" => {
                                click_left();
                                let _ = interruptible_sleep_ms(25);
                                if type_unicode_str(p.text.as_deref().unwrap_or(""), char_delay_ms) {
                                    Ok((format!("Typed into {}", meta.handle), None))
                                } else {
                                    Err("Aborted typing: operator took physical control.".to_string())
                                }
                            }
                            _ => unreachable!(),
                        }
                    }
                } else {
                    Err(format!("Element {handle} is no longer present on desktop."))
                }
            }
            "click" => match (p.x, p.y) {
                (Some(x), Some(y)) => {
                    unsafe { let _ = SetCursorPos(x, y); }
                    std::thread::sleep(Duration::from_millis(12));
                    click_left();
                    Ok((format!("Clicked ({x}, {y})"), None))
                }
                _ => Err("Missing coordinates for click".to_string()),
            },
            "double_click" => match (p.x, p.y) {
                (Some(x), Some(y)) => {
                    unsafe { let _ = SetCursorPos(x, y); }
                    std::thread::sleep(Duration::from_millis(12));
                    click_left();
                    std::thread::sleep(Duration::from_millis(45));
                    click_left();
                    Ok((format!("Double-clicked ({x}, {y})"), None))
                }
                _ => Err("Missing coordinates for double_click".to_string()),
            },
            "right_click" => match (p.x, p.y) {
                (Some(x), Some(y)) => {
                    unsafe { let _ = SetCursorPos(x, y); }
                    std::thread::sleep(Duration::from_millis(12));
                    send_mouse_flags(MOUSEEVENTF_RIGHTDOWN.0, 0);
                    send_mouse_flags(MOUSEEVENTF_RIGHTUP.0, 0);
                    Ok((format!("Right-clicked ({x}, {y})"), None))
                }
                _ => Err("Missing coordinates for right_click".to_string()),
            },
            "drag" => match (p.x, p.y, p.x2, p.y2) {
                (Some(x1), Some(y1), Some(x2), Some(y2)) => {
                    unsafe { let _ = SetCursorPos(x1, y1); }
                    let _ = interruptible_sleep_ms(15);
                    send_mouse_flags(MOUSEEVENTF_LEFTDOWN.0, 0);
                    let mut aborted = false;
                    for step in 1..=drag_steps {
                        if is_user_interrupted() {
                            aborted = true;
                            break;
                        }
                        let ix = x1 + ((x2 - x1) * step) / drag_steps;
                        let iy = y1 + ((y2 - y1) * step) / drag_steps;
                        unsafe { let _ = SetCursorPos(ix, iy); }
                        if !interruptible_sleep_ms(drag_step_ms) {
                            aborted = true;
                            break;
                        }
                    }
                    send_mouse_flags(MOUSEEVENTF_LEFTUP.0, 0);
                    if aborted {
                        Err("Aborted drag: operator took physical control.".to_string())
                    } else {
                        Ok((format!("Dragged ({x1},{y1}) -> ({x2},{y2})"), None))
                    }
                }
                _ => Err("Missing drag coordinates".to_string()),
            },
            "scroll" => {
                if let (Some(x), Some(y)) = (p.x, p.y) {
                    unsafe { let _ = SetCursorPos(x, y); }
                }
                if let Some(dx) = p.dx {
                    if dx != 0 {
                        let delta = if dx > 0 { 120i32 } else { -120i32 };
                        send_mouse_flags(MOUSEEVENTF_HWHEEL.0, delta as u32);
                    }
                }
                let dy = p.dy.unwrap_or(240);
                let wheel = if dy > 0 { -120i32 } else { 120i32 };
                send_mouse_flags(MOUSEEVENTF_WHEEL.0, wheel as u32);
                Ok((format!("Scrolled wheel delta {wheel}"), None))
            }
            "type" | "type_text" => {
                if self.focused_element_is_password() {
                    Err("Blocked autonomous typing into a password field.".to_string())
                } else {
                    let txt = p.text.as_deref().unwrap_or("");
                    if type_unicode_str(txt, char_delay_ms) {
                        Ok((format!("Typed {} characters", txt.chars().count()), None))
                    } else {
                        Err("Aborted typing: operator took physical control.".to_string())
                    }
                }
            }
            "press" | "press_key" => {
                let raw = p.key.as_deref().unwrap_or("");
                let mut vks = Vec::new();
                for part in raw.split('+').filter(|s| !s.trim().is_empty()) {
                    if let Some(vk) = map_virtual_key(part) {
                        vks.push(vk);
                    }
                }
                if vks.is_empty() {
                    Err(format!("Unknown key: {raw}"))
                } else {
                    for &vk in &vks {
                        send_key_vk(vk, false);
                    }
                    for &vk in vks.iter().rev() {
                        send_key_vk(vk, true);
                    }
                    Ok((format!("Pressed {raw}"), None))
                }
            }
            "hold" | "hold_key" => {
                let raw = p.key.as_deref().unwrap_or("");
                match map_virtual_key(raw) {
                    Some(vk) => {
                        send_key_vk(vk, false);
                        Ok((format!("Held {raw}"), None))
                    }
                    None => Err(format!("Unknown hold key: {raw}")),
                }
            }
            "release" | "release_key" => {
                let raw = p.key.as_deref().unwrap_or("");
                match map_virtual_key(raw) {
                    Some(vk) => {
                        send_key_vk(vk, true);
                        Ok((format!("Released {raw}"), None))
                    }
                    None => Err(format!("Unknown release key: {raw}")),
                }
            }
            "open_app" => {
                let app_key = p.app.as_deref().or(p.app_name.as_deref()).unwrap_or("");
                self.launch_app_safely(app_key).map(|m| (m, None))
            }
            "open_url" => {
                let url = p.url.as_deref().unwrap_or("").trim();
                if !is_safe_http_url(url) {
                    Err("Only http/https URLs are allowed.".to_string())
                } else {
                    shell_execute_open(url)?;
                    Ok((format!("Opened URL {url}"), None))
                }
            }
            "wait" => {
                let ms = p.ms.unwrap_or(250).clamp(50, 5000);
                if interruptible_sleep_ms(ms) {
                    Ok((format!("Waited {ms}ms"), None))
                } else {
                    Err("Wait interrupted by operator input.".to_string())
                }
            }
            other => Err(format!("Action '{other}' not supported natively.")),
        };

        let us = t0.elapsed().as_micros() as u64;
        match res {
            Ok((message, data)) => ActionResult { ok: true, engine: "rust_win32_uia", message, data, duration_us: us },
            Err(message) => ActionResult { ok: false, engine: "rust_win32_uia", message, data: None, duration_us: us },
        }
    }

    fn discover_start_menu_apps(&self) -> Vec<InstalledAppInfo> {
        let mut list = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut map = HashMap::new();

        for env_key in ["APPDATA", "ProgramData"] {
            if let Ok(base) = std::env::var(env_key) {
                let dir = Path::new(&base).join("Microsoft").join("Windows").join("Start Menu").join("Programs");
                collect_shortcuts_recursive(&dir, 0, &mut list, &mut seen, &mut map);
            }
        }

        if let Ok(mut guard) = self.app_cache.lock() {
            *guard = map;
        }
        list.truncate(120);
        list
    }

    fn launch_app_safely(&self, app_key: &str) -> Result<String, String> {
        if is_excluded_app(app_key) {
            return Err(format!("App '{app_key}' is excluded for credential safety."));
        }
        if let Some(exe) = resolve_allowlisted_app(app_key) {
            shell_execute_open(exe)?;
            return Ok(format!("Launched allowlisted app {app_key}"));
        }

        let needle = app_key.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return Err("App name is required.".to_string());
        }

        // Populate Start Menu shortcut cache if empty
        if self.app_cache.lock().map(|g| g.is_empty()).unwrap_or(true) {
            let _ = self.discover_start_menu_apps();
        }
        if let Ok(guard) = self.app_cache.lock() {
            if let Some(entry) = guard
                .get(&needle)
                .or_else(|| guard.iter().find(|(k, _)| k.contains(&needle)).map(|(_, v)| v))
            {
                shell_execute_open(&entry.launch_target)?;
                return Ok(format!("Launched Start Menu app {}", entry.name));
            }
        }

        Err(format!("App '{app_key}' is neither allowlisted nor found in safe Start Menu shortcuts."))
    }

    fn control_window(&self, act: &str, hwnd_opt: Option<i64>, filter_opt: Option<&str>) -> Result<String, String> {
        let windows = enumerate_windows();
        let target = if let Some(h) = hwnd_opt {
            windows.into_iter().find(|w| w.hwnd == h)
        } else if let Some(f) = filter_opt {
            let needle = f.trim().to_ascii_lowercase();
            windows.into_iter().find(|w| {
                !w.excluded
                    && (w.app_name.to_ascii_lowercase().contains(&needle)
                        || w.window_title.to_ascii_lowercase().contains(&needle))
            })
        } else {
            let active = self.active_window_info();
            windows.into_iter().find(|w| w.hwnd == active.hwnd)
        };

        let Some(win) = target else {
            return Err("No matching desktop window found.".to_string());
        };
        if win.excluded {
            return Err(format!("Refusing window control on excluded app {}.", win.app_name));
        }

        let hwnd = HWND(win.hwnd as *mut _);
        unsafe {
            match act {
                "focus_window" => {
                    if win.minimized {
                        let _ = ShowWindow(hwnd, SW_RESTORE);
                    }
                    let _ = SetForegroundWindow(hwnd);
                    Ok(format!("Focused window: {} ({})", win.window_title, win.app_name))
                }
                "minimize_window" => {
                    let _ = ShowWindow(hwnd, SW_MINIMIZE);
                    Ok(format!("Minimized window: {}", win.app_name))
                }
                "maximize_window" => {
                    let _ = ShowWindow(hwnd, SW_MAXIMIZE);
                    Ok(format!("Maximized window: {}", win.app_name))
                }
                "restore_window" => {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                    Ok(format!("Restored window: {}", win.app_name))
                }
                "close_window" => {
                    PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0)).map_err(|e| format!("WM_CLOSE failed: {e}"))?;
                    Ok(format!("Sent WM_CLOSE to {}", win.app_name))
                }
                _ => Err(format!("Unsupported window op {act}")),
            }
        }
    }

    fn try_uia_background_action(
        &self,
        el: &IUIAutomationElement,
        act: &str,
        text: &str,
        meta: &DetectedElement,
    ) -> Result<String, String> {
        unsafe {
            if act == "click" || act == "click_element" {
                if let Ok(unk) = el.GetCurrentPattern(UIA_InvokePatternId) {
                    if let Ok(inv) = unk.cast::<IUIAutomationInvokePattern>() {
                        inv.Invoke().map_err(|e| format!("UIA Invoke failed: {e}"))?;
                        return Ok(format!("Background invoked {} ({})", meta.handle, meta.label));
                    }
                }
            } else if act == "type" || act == "type_element" {
                if let Ok(unk) = el.GetCurrentPattern(UIA_ValuePatternId) {
                    if let Ok(val) = unk.cast::<IUIAutomationValuePattern>() {
                        let b = BSTR::from(text);
                        val.SetValue(&b).map_err(|e| format!("UIA SetValue failed: {e}"))?;
                        return Ok(format!("Background set value on {}", meta.handle));
                    }
                }
            }
            let cx = meta.box_rect.x + meta.box_rect.w / 2;
            let cy = meta.box_rect.y + meta.box_rect.h / 2;
            let _ = SetCursorPos(cx, cy);
            click_left();
            if act == "type" || act == "type_element" {
                let _ = type_unicode_str(text, 4);
            }
            Ok(format!("Interacted with {} ({})", meta.handle, meta.label))
        }
    }

    fn focused_element_is_password(&self) -> bool {
        unsafe {
            self.uia
                .GetFocusedElement()
                .ok()
                .and_then(|el| el.CurrentIsPassword().ok())
                .map(|b| b.as_bool())
                .unwrap_or(false)
        }
    }
}

fn collect_shortcuts_recursive(
    dir: &Path,
    depth: usize,
    out: &mut Vec<InstalledAppInfo>,
    seen: &mut std::collections::HashSet<String>,
    map: &mut HashMap<String, InstalledAppInfo>,
) {
    if depth > 3 || out.len() >= 150 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_shortcuts_recursive(&p, depth + 1, out, seen, map);
        } else if p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("lnk")).unwrap_or(false) {
            let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else { continue };
            let Some(safe_name) = sanitize_shortcut_name(stem) else { continue };
            let key = safe_name.to_ascii_lowercase();
            if !seen.insert(key.clone()) {
                continue;
            }
            let target = p.to_string_lossy().to_string();
            let info = InstalledAppInfo {
                name: safe_name,
                launch_target: target,
                source: "start_menu",
            };
            map.insert(key, info.clone());
            out.push(info);
        }
    }
}

fn shell_execute_open(target: &str) -> Result<(), String> {
    unsafe {
        let h_target = HSTRING::from(target);
        let res = ShellExecuteW(HWND::default(), w!("open"), &h_target, None, None, SW_SHOWNORMAL);
        if (res.0 as isize) <= 32 {
            return Err(format!("ShellExecuteW failed with code {}", res.0 as isize));
        }
        Ok(())
    }
}

fn set_master_volume_percent(percent: u8) -> Result<(), String> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| format!("Audio enumerator failed: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("No default audio device: {e}"))?;
        let vol: IAudioEndpointVolume = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Audio endpoint volume failed: {e}"))?;
        vol.SetMasterVolumeLevelScalar(percent as f32 / 100.0, std::ptr::null())
            .map_err(|e| format!("SetMasterVolumeLevelScalar failed: {e}"))?;
        Ok(())
    }
}

fn read_clipboard_text() -> Result<String, String> {
    unsafe {
        OpenClipboard(HWND::default()).map_err(|_| "Could not open Windows clipboard.".to_string())?;
        let _guard = ClipboardGuard;
        let handle = GetClipboardData(CF_UNICODETEXT).map_err(|_| "Clipboard does not contain Unicode text.".to_string())?;
        let hmem = HGLOBAL(handle.0);
        let ptr = GlobalLock(hmem) as *const u16;
        if ptr.is_null() {
            return Err("Failed to lock clipboard memory.".to_string());
        }
        let mut len = 0usize;
        while len < 16384 && *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        let _ = GlobalUnlock(hmem);
        Ok(text)
    }
}

fn write_clipboard_text(text: &str) -> Result<(), String> {
    let mut utf16: Vec<u16> = text.encode_utf16().collect();
    utf16.push(0);
    let bytes = utf16.len() * std::mem::size_of::<u16>();

    unsafe {
        OpenClipboard(HWND::default()).map_err(|_| "Could not open Windows clipboard.".to_string())?;
        let _guard = ClipboardGuard;
        EmptyClipboard().map_err(|_| "Could not empty Windows clipboard.".to_string())?;
        let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes).map_err(|_| "GlobalAlloc failed.".to_string())?;
        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            return Err("GlobalLock failed.".to_string());
        }
        std::ptr::copy_nonoverlapping(utf16.as_ptr(), ptr, utf16.len());
        let _ = GlobalUnlock(hmem);
        SetClipboardData(CF_UNICODETEXT, HANDLE(hmem.0)).map_err(|_| "SetClipboardData failed.".to_string())?;
        Ok(())
    }
}

fn collect_system_telemetry(monitors: &[MonitorInfo]) -> serde_json::Value {
    unsafe {
        let mut mem = MEMORYSTATUSEX::default();
        mem.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        let _ = GlobalMemoryStatusEx(&mut mem);

        let mut pwr = SYSTEM_POWER_STATUS::default();
        let _ = GetSystemPowerStatus(&mut pwr);
        let battery_pct = if pwr.BatteryLifePercent <= 100 { Some(pwr.BatteryLifePercent) } else { None };
        let ac_power = pwr.ACLineStatus == 1;
        let uptime_sec = GetTickCount64() / 1000;
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);

        serde_json::json!({
            "os": "Windows",
            "uptimeSec": uptime_sec,
            "cpuCores": cores,
            "memoryTotalMb": mem.ullTotalPhys / (1024 * 1024),
            "memoryAvailMb": mem.ullAvailPhys / (1024 * 1024),
            "memoryLoadPct": mem.dwMemoryLoad,
            "batteryPct": battery_pct,
            "acPower": ac_power,
            "monitorCount": monitors.len(),
            "firewallZeroInboundPorts": true,
            "inboundSocketsCount": 0,
            "transport": "local_anonymous_stdio_pipe"
        })
    }
}

fn enumerate_monitors() -> Vec<MonitorInfo> {
    let mut monitors: Vec<MonitorInfo> = Vec::new();
    unsafe extern "system" fn mon_cb(hmon: HMONITOR, _hdc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<MonitorInfo>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut info.monitorInfo).as_bool() {
            let r = info.monitorInfo.rcMonitor;
            let name_end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
            let name = String::from_utf16_lossy(&info.szDevice[..name_end]);
            let primary = (info.monitorInfo.dwFlags & 1) != 0;
            let idx = list.len() + 1;
            list.push(MonitorInfo {
                id: format!("mon-{idx}"),
                name: if name.is_empty() { format!("Display {idx}") } else { name },
                x: r.left,
                y: r.top,
                width: r.right - r.left,
                height: r.bottom - r.top,
                primary,
            });
        }
        BOOL(1)
    }
    unsafe {
        let _ = EnumDisplayMonitors(HDC::default(), None, Some(mon_cb), LPARAM(&mut monitors as *mut _ as isize));
    }
    monitors
}

fn enumerate_windows() -> Vec<WindowInfo> {
    let mut windows: Vec<WindowInfo> = Vec::new();
    unsafe extern "system" fn win_cb(hwnd: HWND, data: LPARAM) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<WindowInfo>);
        if list.len() >= 48 || !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let title = read_window_title(hwnd);
        if title.trim().is_empty() {
            return BOOL(1);
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return BOOL(1);
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < 50 || h < 30 {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let app_name = process_name_from_pid(pid).unwrap_or_else(|| "window".to_string());
        let excluded = is_excluded_app(&app_name);
        list.push(WindowInfo {
            hwnd: hwnd.0 as i64,
            app_name,
            window_title: if excluded { "[Redacted Excluded App]".to_string() } else { title },
            pid,
            box_rect: BoundingBox { x: rect.left, y: rect.top, w, h },
            minimized: IsIconic(hwnd).as_bool(),
            maximized: IsZoomed(hwnd).as_bool(),
            excluded,
        });
        BOOL(1)
    }
    unsafe {
        let _ = EnumWindows(Some(win_cb), LPARAM(&mut windows as *mut _ as isize));
    }
    windows
}

fn read_window_title(hwnd: HWND) -> String {
    unsafe {
        let mut title_buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, &mut title_buf) as usize;
        String::from_utf16_lossy(&title_buf[..len])
    }
}

fn process_name_from_pid(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; MAX_PATH as usize];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(handle);
        if !ok || size == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        Path::new(&full).file_stem().and_then(|s| s.to_str()).map(|s| s.to_string())
    }
}

fn virtual_screen_dimensions() -> (i32, i32) {
    unsafe {
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        (w, h)
    }
}

fn send_mouse_flags(flags: u32, mouse_data: u32) {
    unsafe {
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: mouse_data,
                    dwFlags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS(flags),
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let _ = SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

fn click_left() {
    send_mouse_flags(MOUSEEVENTF_LEFTDOWN.0, 0);
    send_mouse_flags(MOUSEEVENTF_LEFTUP.0, 0);
}

fn send_key_vk(vk: u16, up: bool) {
    unsafe {
        let input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    wScan: 0,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let _ = SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

fn type_unicode_str(text: &str, char_delay_ms: u64) -> bool {
    if text.is_empty() {
        return true;
    }
    let utf16: Vec<u16> = text.encode_utf16().collect();
    for code in utf16 {
        if is_user_interrupted() {
            return false;
        }
        let pair = [
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: code,
                        dwFlags: KEYEVENTF_UNICODE,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: code,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            },
        ];
        unsafe {
            let _ = SendInput(&pair, std::mem::size_of::<INPUT>() as i32);
        }
        if char_delay_ms > 0 && !interruptible_sleep_ms(char_delay_ms) {
            return false;
        }
    }
    !is_user_interrupted()
}
