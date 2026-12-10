//! Zumi backend.
//!
//! Responsibilities are split into independent services held in `AppState`:
//! the interface `Monitor` (sampling thread), the `IperfRunner` (child
//! process), the session `Recorder`, and the SQLite `Store`. This module
//! wires them together. It exposes typed Tauri commands, forwards events to
//! the UI, and coordinates the combined "start test" flow, which starts
//! monitoring, recording and iPerf3 together on one timeline.

pub mod clock;
pub mod error;
pub mod iperf;
pub mod monitor;
pub mod net;
pub mod session;
pub mod system;

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

use error::{AppError, AppResult};
use iperf::caps::IperfCapabilities;
use iperf::config::IperfConfig;
use iperf::runner::{ActiveTestInfo, IperfEvent, IperfRunner, Outcome};
use monitor::{Monitor, MonitorSample, MonitorStatus};
use net::bonding::BondInfo;
use net::discovery::InterfaceInfo;
use session::store::{ServerProfile, Store};
use session::{Marker, Recorder, RecordingStatus, SessionData, SessionSummary, StartParams};

pub const EV_SAMPLE: &str = "monitor://sample";
pub const EV_MONITOR_STATE: &str = "monitor://state";
pub const EV_IPERF: &str = "iperf://event";
pub const EV_INTERFACES: &str = "interfaces://changed";
pub const EV_RECORDING: &str = "recording://state";
pub const EV_SESSION_SAVED: &str = "session://saved";

/// Pre-roll kept at the start of a recording.
const PREROLL_MS: f64 = 10_000.0;
/// Rate samples to collect before starting iperf3 when monitoring had no
/// history for the selected interfaces, so background traffic is measured.
const BASELINE_SAMPLES: u64 = 3;
const BASELINE_MAX: Duration = Duration::from_secs(5);

pub struct AppState {
    monitor: Mutex<Monitor>,
    runner: IperfRunner,
    recorder: Recorder,
    store: Mutex<Store>,
    caps: Mutex<Option<IperfCapabilities>>,
}

fn validate_ifnames(v: &[String]) -> AppResult<()> {
    if v.len() > 64 {
        return Err(AppError::Validation(
            "At most 64 interfaces can be monitored at once.".into(),
        ));
    }
    for n in v {
        if !iperf::config::is_valid_ifname(n) {
            return Err(AppError::Validation(format!(
                "'{n}' is not a valid interface name."
            )));
        }
    }
    Ok(())
}

fn sample_sink(app: &AppHandle, recorder: Recorder) -> monitor::SampleSink {
    let app = app.clone();
    Arc::new(move |s: &MonitorSample| {
        recorder.push_sample(s);
        let _ = app.emit(EV_SAMPLE, s);
    })
}

fn emit_monitor_state(app: &AppHandle, st: &MonitorStatus) {
    let _ = app.emit(EV_MONITOR_STATE, st);
}

fn emit_recording(app: &AppHandle, rec: &Recorder) {
    let _ = app.emit(EV_RECORDING, rec.status());
}

/// Bonds relevant to a set of interfaces: bonds selected directly, or bonds
/// with at least one selected member.
fn relevant_bonds(ifaces: &[String]) -> Vec<BondInfo> {
    net::bonding::read_all()
        .into_iter()
        .filter(|b| ifaces.contains(&b.name) || b.members.iter().any(|m| ifaces.contains(&m.name)))
        .collect()
}

fn start_recording(
    state: &AppState,
    label: String,
    notes: String,
    auto_stop: bool,
) -> Option<String> {
    let (ifaces, interval_ms, preroll) = {
        let m = state.monitor.lock().unwrap();
        let st = m.status();
        // Pre-roll: keep recent history so the recording shows the traffic
        // (and the background level) before the test started.
        let since = clock::now_ms() - PREROLL_MS;
        let pre = m.buffer(Some(since));
        (st.interfaces, st.interval_ms, pre)
    };
    let all = net::discovery::discover_system();
    let meta: Vec<InterfaceInfo> = all
        .into_iter()
        .filter(|i| ifaces.contains(&i.name))
        .collect();
    state.recorder.start(StartParams {
        label,
        notes,
        bonds: relevant_bonds(&ifaces),
        interfaces: ifaces,
        interface_meta: meta,
        interval_ms,
        hostname: system::hostname(),
        kernel: system::kernel(),
        auto_stop,
        preroll,
    })
}

/// Finish the active recording and persist it.
fn finish_recording(app: &AppHandle) -> AppResult<Option<SessionSummary>> {
    let state = app.state::<AppState>();
    let Some(mut data) = state.recorder.finish() else {
        return Ok(None);
    };
    // Snapshot bonding again so a hash-policy change during the recording is visible.
    data.bonds_at_end = relevant_bonds(&data.interfaces);
    emit_recording(app, &state.recorder);
    // Drop recordings of tests that failed before producing anything.
    let useless = data
        .iperf
        .as_ref()
        .map(|i| i.outcome == Some(Outcome::Failed) && i.intervals.is_empty())
        .unwrap_or(false)
        && data.samples.len() < 3;
    if useless {
        return Ok(None);
    }
    state.store.lock().unwrap().save_session(&data)?;
    let summary = data.summary();
    let _ = app.emit(EV_SESSION_SAVED, &summary);
    Ok(Some(summary))
}

// ---------------------------------------------------------------- system

#[tauri::command]
async fn system_status(state: State<'_, AppState>) -> AppResult<system::SystemStatus> {
    let (st, caps) = tauri::async_runtime::spawn_blocking(system::status)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    *state.caps.lock().unwrap() = caps;
    Ok(st)
}

// ---------------------------------------------------------------- interfaces

#[tauri::command]
async fn list_interfaces() -> AppResult<Vec<InterfaceInfo>> {
    tauri::async_runtime::spawn_blocking(net::discovery::discover_system)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

#[tauri::command]
async fn list_bonds() -> AppResult<Vec<BondInfo>> {
    tauri::async_runtime::spawn_blocking(net::bonding::read_all)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))
}

#[tauri::command]
async fn get_connection_profile(
    ifname: String,
) -> AppResult<net::connection_profile::ConnectionProfile> {
    tauri::async_runtime::spawn_blocking(move || net::connection_profile::read(&ifname))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

#[tauri::command]
async fn apply_connection_profile(
    ifname: String,
    original: net::connection_profile::ConnectionProfile,
    settings: std::collections::BTreeMap<String, String>,
    options: Option<std::collections::BTreeMap<String, String>>,
) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        net::connection_profile::apply(&ifname, original, settings, options)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

// ---------------------------------------------------------------- monitor

#[tauri::command]
fn monitor_start(
    app: AppHandle,
    state: State<'_, AppState>,
    interfaces: Vec<String>,
    interval_ms: Option<u64>,
) -> AppResult<MonitorStatus> {
    validate_ifnames(&interfaces)?;
    if interfaces.is_empty() {
        return Err(AppError::Validation(
            "Select at least one interface to monitor.".into(),
        ));
    }
    let mut m = state.monitor.lock().unwrap();
    let interval = interval_ms.unwrap_or(m.status().interval_ms);
    m.start(
        interfaces.clone(),
        interval,
        sample_sink(&app, state.recorder.clone()),
    );
    state.recorder.set_interfaces(&interfaces);
    let st = m.status();
    emit_monitor_state(&app, &st);
    Ok(st)
}

#[tauri::command]
fn monitor_stop(app: AppHandle, state: State<'_, AppState>) -> AppResult<MonitorStatus> {
    if state.runner.active().is_some() {
        return Err(AppError::Busy(
            "Monitoring cannot be stopped while an iPerf3 test is running.".into(),
        ));
    }
    let mut m = state.monitor.lock().unwrap();
    m.stop();
    let st = m.status();
    emit_monitor_state(&app, &st);
    Ok(st)
}

#[tauri::command]
fn monitor_set_interfaces(
    app: AppHandle,
    state: State<'_, AppState>,
    interfaces: Vec<String>,
) -> AppResult<MonitorStatus> {
    validate_ifnames(&interfaces)?;
    let m = state.monitor.lock().unwrap();
    m.set_interfaces(interfaces.clone());
    state.recorder.set_interfaces(&interfaces);
    let st = m.status();
    emit_monitor_state(&app, &st);
    Ok(st)
}

#[tauri::command]
fn monitor_set_interval(
    app: AppHandle,
    state: State<'_, AppState>,
    interval_ms: u64,
) -> AppResult<MonitorStatus> {
    let m = state.monitor.lock().unwrap();
    m.set_interval(interval_ms);
    let st = m.status();
    emit_monitor_state(&app, &st);
    Ok(st)
}

#[tauri::command]
fn monitor_status(state: State<'_, AppState>) -> MonitorStatus {
    state.monitor.lock().unwrap().status()
}

#[tauri::command]
fn monitor_buffer(state: State<'_, AppState>, since: Option<f64>) -> Vec<MonitorSample> {
    state.monitor.lock().unwrap().buffer(since)
}

// ---------------------------------------------------------------- iperf3 test

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestStartRequest {
    config: IperfConfig,
    interfaces: Vec<String>,
    #[serde(default)]
    interval_ms: Option<u64>,
    #[serde(default = "yes")]
    record: bool,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    notes: Option<String>,
}
fn yes() -> bool {
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TestStartResponse {
    test_id: String,
    session_id: Option<String>,
    monitor: MonitorStatus,
}

/// The combined workflow: validate → ensure monitoring → start recording →
/// spawn iperf3. All three share the monotonic timeline in `clock`.
#[tauri::command]
async fn test_start(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TestStartRequest,
) -> AppResult<TestStartResponse> {
    req.config.validate()?;
    validate_ifnames(&req.interfaces)?;
    if state.runner.active().is_some() {
        return Err(AppError::Busy("An iPerf3 test is already running.".into()));
    }
    let cached = state.caps.lock().unwrap().clone();
    let caps = match cached {
        Some(c) => c,
        None => {
            let (_, c) = tauri::async_runtime::spawn_blocking(system::status)
                .await
                .map_err(|e| AppError::Internal(e.to_string()))?;
            c.ok_or_else(|| AppError::Dependency("iperf3 is not installed. See Settings → Dependencies for installation instructions.".into()))?
        }
    };
    *state.caps.lock().unwrap() = Some(caps.clone());
    req.config.check_supported(&caps)?;

    // 1. Ensure monitoring of the selected interfaces.
    let mut baseline: Option<Duration> = None;
    if !req.interfaces.is_empty() {
        let mut m = state.monitor.lock().unwrap();
        let before = m.status();
        let has_history = before.running
            && req.interfaces.iter().all(|i| before.interfaces.contains(i))
            && before.buffered >= BASELINE_SAMPLES as usize;
        if !has_history {
            // first tick gives no rate, so wait for BASELINE_SAMPLES rate samples
            let interval = req.interval_ms.unwrap_or(before.interval_ms);
            baseline = Some(
                Duration::from_millis(interval * BASELINE_SAMPLES + interval / 3).min(BASELINE_MAX),
            );
        }
        if m.is_running() {
            m.set_interfaces(req.interfaces.clone());
            if let Some(ms) = req.interval_ms {
                m.set_interval(ms);
            }
        } else {
            let interval = req.interval_ms.unwrap_or(m.status().interval_ms);
            m.start(
                req.interfaces.clone(),
                interval,
                sample_sink(&app, state.recorder.clone()),
            );
        }
        emit_monitor_state(&app, &m.status());
    }
    if let Some(wait) = baseline {
        tokio::time::sleep(wait).await;
        if state.runner.active().is_some() {
            return Err(AppError::Busy("An iPerf3 test is already running.".into()));
        }
    }

    // 2. Start a recording tied to this test (unless one is already running,
    //    in which case the test is captured by that recording).
    let mut session_id = None;
    if req.record && !state.recorder.is_active() {
        let label = req
            .label
            .clone()
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| {
                // Prefix the effective hash policy, e.g. "layer3+4 · TCP upload ×4 → 10.0.0.1".
                let policies: Vec<String> = relevant_bonds(&req.interfaces)
                    .iter()
                    .filter_map(|b| {
                        b.xmit_hash_policy
                            .as_deref()
                            .map(|p| session::short_policy(p).to_string())
                    })
                    .collect();
                format!(
                    "{}{} {} ×{} → {}",
                    if policies.is_empty() {
                        String::new()
                    } else {
                        format!("{} · ", policies.join("/"))
                    },
                    format!("{:?}", req.config.protocol).to_uppercase(),
                    format!("{:?}", req.config.direction).to_lowercase(),
                    req.config.parallel,
                    req.config.host
                )
            });
        // Give the sampler a moment of pre-roll if it was just started.
        session_id = start_recording(&state, label, req.notes.clone().unwrap_or_default(), true);
        emit_recording(&app, &state.recorder);
    }
    let owns_recording = session_id.is_some();

    // 3. Spawn iperf3; events go to the recorder first, then the UI.
    let recorder = state.recorder.clone();
    let app2 = app.clone();
    let post_roll =
        Duration::from_millis((state.monitor.lock().unwrap().status().interval_ms * 2).max(1500));
    let sink: iperf::runner::EventSink = Arc::new(move |ev: IperfEvent| {
        let finished = recorder.on_iperf_event(&ev);
        let _ = app2.emit(EV_IPERF, &ev);
        if finished {
            let app3 = app2.clone();
            tauri::async_runtime::spawn(async move {
                // Post-roll so the tail of the traffic is captured.
                tokio::time::sleep(post_roll).await;
                if let Err(e) = finish_recording(&app3) {
                    log::error!("failed to save session: {e}");
                }
            });
        }
    });
    match state.runner.start(req.config.clone(), caps, sink).await {
        Ok(test_id) => {
            let monitor = state.monitor.lock().unwrap().status();
            Ok(TestStartResponse {
                test_id,
                session_id,
                monitor,
            })
        }
        Err(e) => {
            if owns_recording {
                state.recorder.discard();
                emit_recording(&app, &state.recorder);
            }
            Err(e)
        }
    }
}

#[tauri::command]
fn test_stop(state: State<'_, AppState>) -> bool {
    state.runner.stop()
}

#[tauri::command]
fn test_status(state: State<'_, AppState>) -> Option<ActiveTestInfo> {
    state.runner.active()
}

// ---------------------------------------------------------------- recording & sessions

#[tauri::command]
fn recording_start(
    app: AppHandle,
    state: State<'_, AppState>,
    label: String,
    notes: Option<String>,
) -> AppResult<RecordingStatus> {
    if !state.monitor.lock().unwrap().is_running() {
        return Err(AppError::Validation(
            "Start monitoring before recording.".into(),
        ));
    }
    if start_recording(&state, label, notes.unwrap_or_default(), false).is_none() {
        return Err(AppError::Busy("A recording is already in progress.".into()));
    }
    emit_recording(&app, &state.recorder);
    Ok(state.recorder.status())
}

#[tauri::command]
fn recording_stop(app: AppHandle) -> AppResult<Option<SessionSummary>> {
    finish_recording(&app)
}

#[tauri::command]
fn recording_status(state: State<'_, AppState>) -> RecordingStatus {
    state.recorder.status()
}

#[tauri::command]
fn recording_marker(state: State<'_, AppState>, label: String) {
    state.recorder.add_marker(Marker {
        t: clock::now_ms(),
        kind: "note".into(),
        label,
    });
}

#[tauri::command]
fn sessions_list(state: State<'_, AppState>) -> AppResult<Vec<SessionSummary>> {
    state.store.lock().unwrap().list_sessions()
}

#[tauri::command]
async fn session_get(state: State<'_, AppState>, id: String) -> AppResult<SessionData> {
    state.store.lock().unwrap().get_session(&id)
}

#[tauri::command]
fn session_update(
    state: State<'_, AppState>,
    id: String,
    label: String,
    notes: String,
) -> AppResult<()> {
    if label.trim().is_empty() {
        return Err(AppError::Validation("Label cannot be empty.".into()));
    }
    state
        .store
        .lock()
        .unwrap()
        .update_session_meta(&id, label.trim(), &notes)
}

#[tauri::command]
fn session_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.store.lock().unwrap().delete_session(&id)
}

/// Import a previously exported session JSON file (chosen in a native dialog).
#[tauri::command]
async fn session_import(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<SessionSummary>> {
    use tauri_plugin_dialog::DialogExt;
    let app2 = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .add_filter("Zumi session", &["json"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(fp) = picked else { return Ok(None) };
    let path = fp
        .into_path()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let bytes = std::fs::read(&path)?;
    let mut data: SessionData = serde_json::from_slice(&bytes)
        .map_err(|e| AppError::Validation(format!("Not a Zumi session file: {e}")))?;
    if data.format_version > session::SESSION_FORMAT_VERSION {
        return Err(AppError::Validation(
            "This session was exported by a newer version of Zumi.".into(),
        ));
    }
    // Avoid clobbering an existing session with the same id.
    if state.store.lock().unwrap().get_session(&data.id).is_ok() {
        data.id = uuid::Uuid::new_v4().to_string();
    }
    state.store.lock().unwrap().save_session(&data)?;
    Ok(Some(data.summary()))
}

// ---------------------------------------------------------------- profiles & settings

#[tauri::command]
fn profiles_list(state: State<'_, AppState>) -> AppResult<Vec<ServerProfile>> {
    state.store.lock().unwrap().list_profiles()
}

#[tauri::command]
fn profile_save(
    state: State<'_, AppState>,
    mut profile: ServerProfile,
) -> AppResult<ServerProfile> {
    if profile.id.is_empty() {
        profile.id = uuid::Uuid::new_v4().to_string();
    }
    profile.updated_at = clock::now_ms();
    state.store.lock().unwrap().save_profile(&profile)?;
    Ok(profile)
}

#[tauri::command]
fn profile_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.store.lock().unwrap().delete_profile(&id)
}

#[tauri::command]
fn settings_get(
    state: State<'_, AppState>,
) -> AppResult<serde_json::Map<String, serde_json::Value>> {
    state.store.lock().unwrap().all_settings()
}

#[tauri::command]
fn setting_set(state: State<'_, AppState>, key: String, value: serde_json::Value) -> AppResult<()> {
    state.store.lock().unwrap().set_setting(&key, &value)
}

// ---------------------------------------------------------------- export

fn sanitize_filename(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.+".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let s = s.trim_matches('.').to_string();
    if s.is_empty() {
        "zumi-export".into()
    } else {
        s.chars().take(120).collect()
    }
}

/// Ask the user for a destination with the native save dialog, then write.
/// The webview never supplies a path, so it cannot write arbitrary files.
async fn save_with_dialog(
    app: &AppHandle,
    default_name: &str,
    filter_name: &str,
    ext: &str,
    bytes: Vec<u8>,
) -> AppResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let name = sanitize_filename(default_name);
    let (app2, fname, filt, ext2) = (app.clone(), name, filter_name.to_string(), ext.to_string());
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_file_name(&fname)
            .add_filter(&filt, &[ext2.as_str()])
            .blocking_save_file()
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(fp) = picked else { return Ok(None) };
    let path = fp
        .into_path()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tauri::async_runtime::spawn_blocking({
        let path = path.clone();
        move || std::fs::write(path, bytes)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn export_session(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    format: String,
) -> AppResult<Option<String>> {
    let data = state.store.lock().unwrap().get_session(&id)?;
    let base = format!("zumi-{}", data.label);
    match format.as_str() {
        "json" => {
            save_with_dialog(
                &app,
                &format!("{base}.json"),
                "JSON",
                "json",
                serde_json::to_vec_pretty(&data)?,
            )
            .await
        }
        "csv" => {
            save_with_dialog(
                &app,
                &format!("{base}-interfaces.csv"),
                "CSV",
                "csv",
                session::export::session_to_csv(&data).into_bytes(),
            )
            .await
        }
        "iperf_csv" => {
            save_with_dialog(
                &app,
                &format!("{base}-iperf3.csv"),
                "CSV",
                "csv",
                session::export::iperf_intervals_to_csv(&data).into_bytes(),
            )
            .await
        }
        _ => Err(AppError::Validation(format!(
            "Unknown export format '{format}'."
        ))),
    }
}

#[tauri::command]
async fn export_live_csv(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<String>> {
    let samples = state.monitor.lock().unwrap().buffer(None);
    if samples.is_empty() {
        return Err(AppError::Validation(
            "There is no monitoring data to export yet.".into(),
        ));
    }
    let csv = session::export::samples_to_csv(&samples, None);
    save_with_dialog(
        &app,
        "zumi-live-monitoring.csv",
        "CSV",
        "csv",
        csv.into_bytes(),
    )
    .await
}

/// Save a chart rendered by the frontend. PNG arrives as a base64 data URL,
/// SVG as markup.
#[tauri::command]
async fn save_chart(
    app: AppHandle,
    default_name: String,
    format: String,
    data: String,
) -> AppResult<Option<String>> {
    use base64::Engine;
    const MAX: usize = 40 * 1024 * 1024;
    if data.len() > MAX {
        return Err(AppError::Validation("Chart image is too large.".into()));
    }
    match format.as_str() {
        "png" => {
            let b64 = data
                .split_once(',')
                .map(|(h, d)| {
                    if h.starts_with("data:image/png") {
                        d
                    } else {
                        ""
                    }
                })
                .unwrap_or(&data);
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|_| AppError::Validation("Invalid PNG data.".into()))?;
            if !bytes.starts_with(b"\x89PNG") {
                return Err(AppError::Validation("Invalid PNG data.".into()));
            }
            save_with_dialog(
                &app,
                &format!("{default_name}.png"),
                "PNG image",
                "png",
                bytes,
            )
            .await
        }
        "svg" => {
            if !data.trim_start().starts_with("<svg") && !data.trim_start().starts_with("<?xml") {
                return Err(AppError::Validation("Invalid SVG data.".into()));
            }
            save_with_dialog(
                &app,
                &format!("{default_name}.svg"),
                "SVG image",
                "svg",
                data.into_bytes(),
            )
            .await
        }
        _ => Err(AppError::Validation(format!(
            "Unknown chart format '{format}'."
        ))),
    }
}

// ---------------------------------------------------------------- app

/// Watch for interfaces being added, removed, renamed or changing state.
/// Polling a fingerprint every second is cheap (a few small sysfs reads) and
/// avoids depending on netlink event delivery.
fn spawn_interface_watcher(app: AppHandle) {
    std::thread::Builder::new()
        .name("zumi-ifwatch".into())
        .spawn(move || {
            let root = std::path::Path::new(net::discovery::SYSFS_NET);
            let mut last = net::discovery::fingerprint(root);
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let fp = net::discovery::fingerprint(root);
                if fp != last {
                    last = fp;
                    let _ = app.emit(EV_INTERFACES, net::discovery::discover_system());
                }
            }
        })
        .expect("spawn interface watcher");
}

fn shutdown(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.runner.kill_now();
    state.monitor.lock().unwrap().stop();
    if state.recorder.is_active() {
        let _ = finish_recording(app);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;
            let store = Store::open(&dir.join("zumi.db"))?;
            app.manage(AppState {
                monitor: Mutex::new(Monitor::new()),
                runner: IperfRunner::new(),
                recorder: Recorder::new(),
                store: Mutex::new(store),
                caps: Mutex::new(None),
            });
            spawn_interface_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            system_status,
            list_interfaces,
            list_bonds,
            get_connection_profile,
            apply_connection_profile,
            monitor_start,
            monitor_stop,
            monitor_set_interfaces,
            monitor_set_interval,
            monitor_status,
            monitor_buffer,
            test_start,
            test_stop,
            test_status,
            recording_start,
            recording_stop,
            recording_status,
            recording_marker,
            sessions_list,
            session_get,
            session_update,
            session_delete,
            session_import,
            profiles_list,
            profile_save,
            profile_delete,
            settings_get,
            setting_set,
            export_session,
            export_live_csv,
            save_chart,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Zumi");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            shutdown(handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filenames_are_sanitised() {
        assert_eq!(
            sanitize_filename("zumi-layer3+4 run/1.csv"),
            "zumi-layer3+4_run_1.csv"
        );
        assert_eq!(sanitize_filename("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(sanitize_filename(""), "zumi-export");
    }

    #[test]
    fn ifname_list_validation() {
        assert!(validate_ifnames(&["enp2s0".into(), "bond0".into()]).is_ok());
        assert!(validate_ifnames(&["../x".into()]).is_err());
    }
}
