use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

pub const EXCLUDED_APPS: &[&str] = &[
    "1password",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "enpass",
    "roboform",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerRequest {
    pub id: Option<String>,
    pub op: String,
    #[serde(default)]
    pub payload: ActionPayload,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionPayload {
    pub action: Option<String>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub x2: Option<i32>,
    pub y2: Option<i32>,
    pub dx: Option<i32>,
    pub dy: Option<i32>,
    pub text: Option<String>,
    pub key: Option<String>,
    pub app: Option<String>,
    pub app_name: Option<String>,
    pub url: Option<String>,
    pub ms: Option<u64>,
    pub target_handle: Option<String>,
    pub mode: Option<String>,
    pub window_filter: Option<String>,
    pub hwnd: Option<i64>,
    pub monitor_id: Option<String>,
    pub media_action: Option<String>,
    pub volume_level: Option<i32>,
    pub include_screenshot: Option<bool>,
    pub speed: Option<String>,
    pub drive_active: Option<bool>,
}

pub fn speed_profile(speed: Option<&str>) -> (u64, i32, u64) {
    match speed.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("slow") => (18, 28, 14),
        Some("fast") => (1, 6, 4),
        _ => (6, 14, 8),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAppInfo {
    pub hwnd: i64,
    pub app_name: String,
    pub window_title: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundingBox {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedBox {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub hwnd: i64,
    pub app_name: String,
    pub window_title: String,
    pub pid: u32,
    #[serde(rename = "box")]
    pub box_rect: BoundingBox,
    pub minimized: bool,
    pub maximized: bool,
    pub excluded: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppInfo {
    pub name: String,
    pub launch_target: String,
    pub source: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedElement {
    pub id: String,
    pub handle: String,
    pub role: String,
    pub label: String,
    #[serde(rename = "box")]
    pub box_rect: BoundingBox,
    #[serde(rename = "normalizedBox")]
    pub normalized_box: NormalizedBox,
    pub enabled: bool,
    pub focused: bool,
    pub is_password: bool,
    pub app_name: String,
    pub window_title: String,
    pub automation_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObserveResult {
    pub ok: bool,
    pub engine: &'static str,
    pub active_app: ActiveAppInfo,
    pub excluded: bool,
    pub viewport: Viewport,
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<WindowInfo>,
    pub elements: Vec<DetectedElement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_data_url: Option<String>,
    pub frame_changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_hash: Option<String>,
    pub duration_us: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub ok: bool,
    pub engine: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<serde_json::Value>,
    pub duration_us: u64,
}

pub fn is_excluded_app(app_name: &str) -> bool {
    let lower = app_name.trim().to_ascii_lowercase();
    !lower.is_empty() && EXCLUDED_APPS.iter().any(|p| lower.contains(p))
}

pub fn resolve_allowlisted_app(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().as_str() {
        "notepad" => Some("notepad.exe"),
        "calc" | "calculator" => Some("calc.exe"),
        "explorer" | "files" | "downloads" => Some("explorer.exe"),
        "cmd" => Some("cmd.exe"),
        "powershell" => Some("powershell.exe"),
        "wt" | "terminal" => Some("wt.exe"),
        "chrome" => Some("chrome.exe"),
        "msedge" | "edge" => Some("msedge.exe"),
        "firefox" => Some("firefox.exe"),
        "code" | "vscode" => Some("code.exe"),
        "spotify" => Some("spotify.exe"),
        "vlc" => Some("vlc.exe"),
        "paint" | "mspaint" => Some("mspaint.exe"),
        "snippingtool" => Some("SnippingTool.exe"),
        "taskmgr" => Some("taskmgr.exe"),
        "settings" => Some("ms-settings:"),
        _ => None,
    }
}

pub fn sanitize_shortcut_name(raw_name: &str) -> Option<String> {
    let clean = raw_name.trim();
    if clean.is_empty() || clean.len() > 80 {
        return None;
    }
    let lower = clean.to_ascii_lowercase();
    if lower.contains("uninstall") || lower.contains("regedit") || is_excluded_app(&lower) {
        return None;
    }
    if clean.contains("..") || clean.contains('/') || clean.contains('\\') || clean.contains('\0') {
        return None;
    }
    Some(clean.to_string())
}

pub fn is_safe_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("http://") || trimmed.starts_with("https://")
}

pub fn map_media_virtual_key(action: &str) -> Option<u16> {
    match action.trim().to_ascii_lowercase().as_str() {
        "play_pause" => Some(0xB3),
        "next" => Some(0xB0),
        "prev" => Some(0xB1),
        "mute" => Some(0xAD),
        "volume_up" => Some(0xAF),
        "volume_down" => Some(0xAE),
        _ => None,
    }
}

pub fn clamp_volume_percent(level: i32) -> u8 {
    level.clamp(0, 100) as u8
}

pub fn normalize_box(x: i32, y: i32, w: i32, h: i32, vw: i32, vh: i32) -> NormalizedBox {
    let safe_w = vw.max(1) as f64;
    let safe_h = vh.max(1) as f64;
    NormalizedBox {
        x: ((x as f64 / safe_w) * 1000.0).round() as i32,
        y: ((y as f64 / safe_h) * 1000.0).round() as i32,
        w: ((w as f64 / safe_w) * 1000.0).round() as i32,
        h: ((h as f64 / safe_h) * 1000.0).round() as i32,
    }
}

pub fn map_virtual_key(name: &str) -> Option<u16> {
    let k = name.trim().to_ascii_lowercase();
    match k.as_str() {
        "enter" | "return" => Some(0x0D),
        "tab" => Some(0x09),
        "esc" | "escape" => Some(0x1B),
        "backspace" => Some(0x08),
        "delete" | "del" => Some(0x2E),
        "space" => Some(0x20),
        "ctrl" | "control" => Some(0x11),
        "alt" => Some(0x12),
        "shift" => Some(0x10),
        "win" | "meta" => Some(0x5B),
        "up" | "arrowup" => Some(0x26),
        "down" | "arrowdown" => Some(0x28),
        "left" | "arrowleft" => Some(0x25),
        "right" | "arrowright" => Some(0x27),
        "home" => Some(0x24),
        "end" => Some(0x23),
        "pageup" => Some(0x21),
        "pagedown" => Some(0x22),
        "f1" => Some(0x70),
        "f2" => Some(0x71),
        "f3" => Some(0x72),
        "f4" => Some(0x73),
        "f5" => Some(0x74),
        "f6" => Some(0x75),
        "f7" => Some(0x76),
        "f8" => Some(0x77),
        "f9" => Some(0x78),
        "f10" => Some(0x79),
        "f11" => Some(0x7A),
        "f12" => Some(0x7B),
        _ => {
            let bytes = k.as_bytes();
            if bytes.len() == 1 {
                let ch = bytes[0].to_ascii_uppercase();
                if ch.is_ascii_digit() || ch.is_ascii_uppercase() {
                    return Some(ch as u16);
                }
            }
            None
        }
    }
}

pub fn redact_sensitive_text(input: &str) -> (String, bool) {
    let mut redacted = false;
    let mut out = String::with_capacity(input.len());
    for token in input.split_inclusive(char::is_whitespace) {
        let trimmed = token.trim();
        let looks_secret = (trimmed.starts_with("sk-") && trimmed.len() > 20)
            || (trimmed.starts_with("AIza") && trimmed.len() > 24)
            || (trimmed.starts_with("ghp_") && trimmed.len() > 20)
            || (trimmed.starts_with("AKIA") && trimmed.len() >= 16)
            || (trimmed.starts_with("eyJ") && trimmed.matches('.').count() == 2 && trimmed.len() > 36);
        if looks_secret {
            redacted = true;
            let suffix = &token[trimmed.len()..];
            out.push_str("[REDACTED_SECRET]");
            out.push_str(suffix);
        } else {
            out.push_str(token);
        }
    }
    (out, redacted)
}

pub fn verify_hmac_hex(secret: &str, canonical_json: &str, signature_hex: &str) -> bool {
    if secret.is_empty() || signature_hex.is_empty() {
        return false;
    }
    let Ok(sig_bytes) = hex::decode(signature_hex.trim()) else {
        return false;
    };
    let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(canonical_json.as_bytes());
    mac.verify_slice(&sig_bytes).is_ok()
}

pub fn fnv1a_64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };
        out.push(TABLE[(b0 >> 2) & 0x3F] as char);
        out.push(TABLE[((b0 & 0x03) << 4) | ((b1 >> 4) & 0x0F)] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((b1 & 0x0F) << 2) | ((b2 >> 6) & 0x03)] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[b2 & 0x3F] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub struct DoubleEscTracker {
    last_esc_ms: u64,
    window_ms: u64,
}

impl DoubleEscTracker {
    pub fn new(window_ms: u64) -> Self {
        Self { last_esc_ms: 0, window_ms }
    }

    pub fn register_esc(&mut self, now_ms: u64) -> bool {
        if self.last_esc_ms > 0 && now_ms.saturating_sub(self.last_esc_ms) <= self.window_ms {
            self.last_esc_ms = 0;
            return true;
        }
        self.last_esc_ms = now_ms;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excluded_apps_block_password_managers_and_uninstallers() {
        assert!(is_excluded_app("1Password"));
        assert!(is_excluded_app("Bitwarden.exe"));
        assert!(!is_excluded_app("notepad"));
        assert_eq!(sanitize_shortcut_name("Uninstall App"), None);
        assert_eq!(sanitize_shortcut_name("1Password"), None);
        assert_eq!(sanitize_shortcut_name("Google Chrome"), Some("Google Chrome".to_string()));
    }

    #[test]
    fn allowlist_and_urls_and_media_keys_validate_strictly() {
        assert_eq!(resolve_allowlisted_app("notepad"), Some("notepad.exe"));
        assert_eq!(resolve_allowlisted_app("rm -rf /"), None);
        assert!(is_safe_http_url("https://example.com"));
        assert!(!is_safe_http_url("javascript:alert(1)"));
        assert_eq!(map_media_virtual_key("play_pause"), Some(0xB3));
        assert_eq!(map_media_virtual_key("unknown"), None);
        assert_eq!(clamp_volume_percent(150), 100);
        assert_eq!(clamp_volume_percent(-5), 0);
    }

    #[test]
    fn redact_secrets_and_base64_and_double_esc_work() {
        let (clean, hit) = redact_sensitive_text("token is sk-123456789012345678901234 ok");
        assert!(hit);
        assert!(!clean.contains("sk-123456789012345678901234"));
        assert_eq!(base64_encode(b"edith"), "ZWRpdGg=");

        let mut esc = DoubleEscTracker::new(900);
        assert!(!esc.register_esc(1000));
        assert!(esc.register_esc(1500));
        assert!(!esc.register_esc(2600));
    }

    #[test]
    fn hmac_verification_works_in_constant_time() {
        let secret = "test-secret";
        let payload = r#"{"id":"1","ts":100,"kind":"action","payload":{}}"#;
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(payload.as_bytes());
        let good = hex::encode(mac.finalize().into_bytes());
        assert!(verify_hmac_hex(secret, payload, &good));
        assert!(!verify_hmac_hex(secret, payload, "0000"));
        assert_eq!(speed_profile(Some("slow")), (18, 28, 14));
        assert_eq!(speed_profile(None), (6, 14, 8));
        assert_eq!(speed_profile(Some("fast")), (1, 6, 4));
    }
}
