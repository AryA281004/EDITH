use std::time::Instant;

use crate::protocol::{ActionPayload, ActionResult, ActiveAppInfo, ObserveResult, Viewport};

pub struct StubOsEngine;

impl StubOsEngine {
    pub fn new() -> Result<Self, String> {
        Ok(Self)
    }

    pub fn observe(&self, _p: &ActionPayload) -> ObserveResult {
        let t0 = Instant::now();
        ObserveResult {
            ok: false,
            engine: "rust_stub_non_windows",
            active_app: ActiveAppInfo {
                hwnd: 0,
                app_name: std::env::consts::OS.to_string(),
                window_title: "Windows OS required for native UIA/SendInput".to_string(),
                pid: 0,
            },
            excluded: false,
            viewport: Viewport { width: 1280, height: 720 },
            monitors: Vec::new(),
            windows: Vec::new(),
            elements: Vec::new(),
            screenshot_data_url: None,
            frame_changed: false,
            frame_hash: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn release_all(&self) -> ActionResult {
        let t0 = Instant::now();
        ActionResult {
            ok: true,
            engine: "rust_stub_non_windows",
            message: "Stub release_all completed (no Windows host).".to_string(),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn sync_mode(&self, _p: &ActionPayload) -> ActionResult {
        let t0 = Instant::now();
        ActionResult {
            ok: true,
            engine: "rust_stub_non_windows",
            message: "Stub sync_mode completed (no Windows host).".to_string(),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn cancel_pending(&self) -> ActionResult {
        let t0 = Instant::now();
        ActionResult {
            ok: true,
            engine: "rust_stub_non_windows",
            message: "Stub cancel_pending completed (no Windows host).".to_string(),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }

    pub fn execute_action(&self, _p: &ActionPayload) -> ActionResult {
        let t0 = Instant::now();
        ActionResult {
            ok: false,
            engine: "rust_stub_non_windows",
            message: "Win32 UIA/SendInput actions require running on Windows.".to_string(),
            data: None,
            duration_us: t0.elapsed().as_micros() as u64,
        }
    }
}
