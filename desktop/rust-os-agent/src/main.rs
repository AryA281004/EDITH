mod protocol;

#[cfg(windows)]
mod win32_hooks;
#[cfg(windows)]
mod win32_os;
#[cfg(not(windows))]
mod stub_os;

use std::io::{self, BufRead, BufWriter, Write};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::protocol::WorkerRequest;

#[cfg(windows)]
use crate::win32_hooks::{spawn_win32_hooks, HookEvent};
#[cfg(windows)]
use crate::win32_os::WindowsOsEngine as OsEngine;
#[cfg(not(windows))]
use crate::stub_os::StubOsEngine as OsEngine;

#[derive(Serialize)]
struct WorkerEnvelope<T: Serialize> {
    id: String,
    result: T,
}

#[derive(Serialize)]
struct ReadyBanner {
    ready: bool,
    engine: &'static str,
    version: &'static str,
    pid: u32,
    firewall_zero_ports: bool,
}

fn write_json_line<T: Serialize>(writer: &Arc<Mutex<BufWriter<io::Stdout>>>, val: &T) {
    if let Ok(mut guard) = writer.lock() {
        let _ = serde_json::to_writer(&mut *guard, val);
        let _ = guard.write_all(b"\n");
        let _ = guard.flush();
    }
}

fn main() {
    let engine = match OsEngine::new() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("Fatal init error: {err}");
            std::process::exit(1);
        }
    };

    let out = Arc::new(Mutex::new(BufWriter::new(io::stdout())));

    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<HookEvent>();
        spawn_win32_hooks(tx);
        let event_out = Arc::clone(&out);
        std::thread::Builder::new()
            .name("edith-hook-emitter".to_string())
            .spawn(move || {
                while let Ok(evt) = rx.recv() {
                    let json = match evt {
                        HookEvent::EmergencyStop(reason) => serde_json::json!({
                            "event": "emergency_stop",
                            "reason": reason
                        }),
                        HookEvent::UserInterrupt(reason) => serde_json::json!({
                            "event": "user_interrupt",
                            "reason": reason
                        }),
                    };
                    write_json_line(&event_out, &json);
                }
            })
            .ok();
    }

    let banner = ReadyBanner {
        ready: true,
        engine: if cfg!(windows) { "rust_win32_uia" } else { "rust_stub_non_windows" },
        version: env!("CARGO_PKG_VERSION"),
        pid: std::process::id(),
        firewall_zero_ports: true,
    };
    write_json_line(&out, &banner);

    let stdin = io::stdin();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        if line.trim().is_empty() {
            continue;
        }

        let req: WorkerRequest = match serde_json::from_str(&line) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = serde_json::json!({
                    "id": "",
                    "result": { "ok": false, "engine": "rust_win32_uia", "message": format!("Invalid JSON: {e}") }
                });
                write_json_line(&out, &err_resp);
                continue;
            }
        };

        let id = req.id.unwrap_or_default();
        match req.op.as_str() {
            "observe" => {
                let res = engine.observe(&req.payload);
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            "release_all" => {
                let res = engine.release_all();
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            "sync_mode" => {
                let res = engine.sync_mode(&req.payload);
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            "cancel_pending" => {
                let res = engine.cancel_pending();
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            "action" => {
                let res = engine.execute_action(&req.payload);
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            "ping" => {
                let res = serde_json::json!({
                    "ok": true,
                    "engine": if cfg!(windows) { "rust_win32_uia" } else { "rust_stub_non_windows" },
                    "message": "pong",
                    "firewallZeroInboundPorts": true
                });
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
            other => {
                let res = serde_json::json!({ "ok": false, "message": format!("Unknown op '{other}'") });
                write_json_line(&out, &WorkerEnvelope { id, result: res });
            }
        }
    }
}
