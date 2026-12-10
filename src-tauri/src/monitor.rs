//! Real-time interface sampler.
//!
//! A dedicated OS thread reads `/proc/net/dev` once per tick, computes rates
//! for the selected interfaces, appends the sample to a bounded ring buffer,
//! and hands it to a sink callback (which forwards to the UI and to the
//! session recorder). Ticks are scheduled against absolute deadlines, so the
//! cadence does not drift, and rates divide by the *measured* elapsed time,
//! so a late tick never inflates throughput.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::clock;
use crate::net::discovery;
use crate::net::stats::{self, Counters, RateOutcome, RateTracker};

pub const DEFAULT_INTERVAL_MS: u64 = 1000;
pub const MIN_INTERVAL_MS: u64 = 100;
pub const MAX_INTERVAL_MS: u64 = 10_000;
/// Ring buffer capacity in ticks (1 h at 1 s).
pub const BUFFER_CAPACITY: usize = 3600;
/// Link speed is re-read every N ticks (it changes on renegotiation).
const SPEED_REFRESH_TICKS: u64 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IfaceSample {
    pub name: String,
    /// `false` when the interface was not found this tick.
    pub present: bool,
    pub oper_state: Option<String>,
    pub speed_mbps: Option<u64>,
    /// `None` on the first tick, after a counter reset, or when absent.
    pub rx_bps: Option<f64>,
    pub tx_bps: Option<f64>,
    pub rx_pps: Option<f64>,
    pub tx_pps: Option<f64>,
    pub rx_util: Option<f64>,
    pub tx_util: Option<f64>,
    /// Errors/drops that occurred during this tick.
    pub rx_errors: Option<u64>,
    pub tx_errors: Option<u64>,
    pub rx_dropped: Option<u64>,
    pub tx_dropped: Option<u64>,
    /// Raw cumulative counters at this tick.
    pub counters: Option<Counters>,
    /// Counter reset or interface recreation detected on this tick.
    pub reset: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorSample {
    /// Shared-timeline milliseconds (see `clock`).
    pub t: f64,
    /// Measured seconds since the previous tick (0 on the first).
    pub elapsed_s: f64,
    pub seq: u64,
    pub ifaces: Vec<IfaceSample>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorStatus {
    pub running: bool,
    pub interfaces: Vec<String>,
    pub interval_ms: u64,
    pub started_at: Option<f64>,
    pub buffered: usize,
}

pub type SampleSink = Arc<dyn Fn(&MonitorSample) + Send + Sync>;

enum Cmd {
    Stop,
    SetInterfaces(Vec<String>),
    SetInterval(u64),
}

struct Shared {
    interfaces: Vec<String>,
    interval_ms: u64,
    started_at: Option<f64>,
    buffer: VecDeque<MonitorSample>,
}

pub struct Monitor {
    shared: Arc<Mutex<Shared>>,
    tx: Option<mpsc::Sender<Cmd>>,
    thread: Option<JoinHandle<()>>,
    sysfs: PathBuf,
    procfs_dev: PathBuf,
}

impl Default for Monitor {
    fn default() -> Self {
        Self::new()
    }
}

impl Monitor {
    pub fn new() -> Self {
        Self::with_paths(discovery::SYSFS_NET.into(), stats::PROC_NET_DEV.into())
    }

    /// Construct against alternate sysfs / proc paths (tests).
    pub fn with_paths(sysfs: PathBuf, procfs_dev: PathBuf) -> Self {
        Monitor {
            shared: Arc::new(Mutex::new(Shared {
                interfaces: Vec::new(),
                interval_ms: DEFAULT_INTERVAL_MS,
                started_at: None,
                buffer: VecDeque::with_capacity(BUFFER_CAPACITY),
            })),
            tx: None,
            thread: None,
            sysfs,
            procfs_dev,
        }
    }

    pub fn is_running(&self) -> bool {
        self.thread
            .as_ref()
            .map(|t| !t.is_finished())
            .unwrap_or(false)
    }

    pub fn status(&self) -> MonitorStatus {
        let s = self.shared.lock().unwrap();
        MonitorStatus {
            running: self.is_running(),
            interfaces: s.interfaces.clone(),
            interval_ms: s.interval_ms,
            started_at: s.started_at,
            buffered: s.buffer.len(),
        }
    }

    /// Snapshot of buffered samples, newest last.
    pub fn buffer(&self, since: Option<f64>) -> Vec<MonitorSample> {
        let s = self.shared.lock().unwrap();
        s.buffer
            .iter()
            .filter(|x| since.map(|t| x.t >= t).unwrap_or(true))
            .cloned()
            .collect()
    }

    pub fn clear_buffer(&self) {
        self.shared.lock().unwrap().buffer.clear();
    }

    pub fn set_interfaces(&self, ifaces: Vec<String>) {
        let ifaces = dedup(ifaces);
        self.shared.lock().unwrap().interfaces = ifaces.clone();
        if let Some(tx) = &self.tx {
            let _ = tx.send(Cmd::SetInterfaces(ifaces));
        }
    }

    pub fn set_interval(&self, ms: u64) {
        let ms = ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS);
        self.shared.lock().unwrap().interval_ms = ms;
        if let Some(tx) = &self.tx {
            let _ = tx.send(Cmd::SetInterval(ms));
        }
    }

    pub fn start(&mut self, ifaces: Vec<String>, interval_ms: u64, sink: SampleSink) {
        if self.is_running() {
            self.set_interfaces(ifaces);
            self.set_interval(interval_ms);
            return;
        }
        self.join();
        let interval_ms = interval_ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS);
        let ifaces = dedup(ifaces);
        {
            let mut s = self.shared.lock().unwrap();
            s.interfaces = ifaces.clone();
            s.interval_ms = interval_ms;
            s.started_at = Some(clock::now_ms());
        }
        let (tx, rx) = mpsc::channel();
        let shared = self.shared.clone();
        let sysfs = self.sysfs.clone();
        let procfs = self.procfs_dev.clone();
        self.tx = Some(tx);
        self.thread = Some(
            std::thread::Builder::new()
                .name("zumi-monitor".into())
                .spawn(move || run_loop(rx, shared, ifaces, interval_ms, sysfs, procfs, sink))
                .expect("spawn monitor thread"),
        );
    }

    pub fn stop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Cmd::Stop);
        }
        self.join();
        self.shared.lock().unwrap().started_at = None;
    }

    fn join(&mut self) {
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn dedup(v: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(v.len());
    for s in v {
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// One sampling pass. Pure apart from filesystem reads, so it is testable.
pub(crate) fn sample_once(
    tracker: &mut RateTracker,
    ifaces: &[String],
    sysfs: &std::path::Path,
    counters: &std::collections::HashMap<String, Counters>,
    at_s: f64,
    speeds: &mut std::collections::HashMap<String, Option<u64>>,
    refresh_speed: bool,
) -> Vec<IfaceSample> {
    ifaces
        .iter()
        .map(|name| {
            let Some(cur) = counters.get(name).copied() else {
                tracker.forget(name);
                return IfaceSample {
                    name: name.clone(),
                    present: false,
                    oper_state: None,
                    speed_mbps: None,
                    rx_bps: None,
                    tx_bps: None,
                    rx_pps: None,
                    tx_pps: None,
                    rx_util: None,
                    tx_util: None,
                    rx_errors: None,
                    tx_errors: None,
                    rx_dropped: None,
                    tx_dropped: None,
                    counters: None,
                    reset: false,
                };
            };
            let ifindex = discovery::ifindex_of(sysfs, name);
            if refresh_speed || !speeds.contains_key(name) {
                speeds.insert(name.clone(), discovery::speed_of(sysfs, name));
            }
            let speed = speeds.get(name).copied().flatten();
            let outcome = tracker.update(name, ifindex, cur, at_s);
            let rates = match outcome {
                RateOutcome::Ok(r) => Some(r),
                _ => None,
            };
            IfaceSample {
                name: name.clone(),
                present: true,
                oper_state: discovery::operstate_of(sysfs, name),
                speed_mbps: speed,
                rx_bps: rates.map(|r| r.rx_bps),
                tx_bps: rates.map(|r| r.tx_bps),
                rx_pps: rates.map(|r| r.rx_pps),
                tx_pps: rates.map(|r| r.tx_pps),
                rx_util: rates.and_then(|r| stats::utilisation_pct(r.rx_bps, speed)),
                tx_util: rates.and_then(|r| stats::utilisation_pct(r.tx_bps, speed)),
                rx_errors: rates.map(|r| r.rx_errors),
                tx_errors: rates.map(|r| r.tx_errors),
                rx_dropped: rates.map(|r| r.rx_dropped),
                tx_dropped: rates.map(|r| r.tx_dropped),
                counters: Some(cur),
                reset: outcome == RateOutcome::Reset,
            }
        })
        .collect()
}

fn run_loop(
    rx: mpsc::Receiver<Cmd>,
    shared: Arc<Mutex<Shared>>,
    mut ifaces: Vec<String>,
    mut interval_ms: u64,
    sysfs: PathBuf,
    procfs: PathBuf,
    sink: SampleSink,
) {
    let origin = Instant::now();
    let mut tracker = RateTracker::new();
    let mut speeds = std::collections::HashMap::new();
    let mut seq: u64 = 0;
    let mut last_at: Option<f64> = None;
    let mut next = Instant::now();

    loop {
        // Read counters for every interface in a single syscall-sized read.
        let read_at = Instant::now();
        let at_s = read_at.duration_since(origin).as_secs_f64();
        let counters = std::fs::read_to_string(&procfs)
            .map(|t| stats::parse_proc_net_dev(&t))
            .unwrap_or_default();
        let samples = sample_once(
            &mut tracker,
            &ifaces,
            &sysfs,
            &counters,
            at_s,
            &mut speeds,
            seq % SPEED_REFRESH_TICKS == 0,
        );
        let sample = MonitorSample {
            t: clock::at(read_at),
            elapsed_s: last_at.map(|p| at_s - p).unwrap_or(0.0),
            seq,
            ifaces: samples,
        };
        last_at = Some(at_s);
        seq += 1;
        {
            let mut s = shared.lock().unwrap();
            if s.buffer.len() >= BUFFER_CAPACITY {
                s.buffer.pop_front();
            }
            s.buffer.push_back(sample.clone());
        }
        sink(&sample);

        // Absolute-deadline scheduling; if we fell behind (suspend, heavy
        // load) resynchronise rather than firing a burst of catch-up ticks.
        next += Duration::from_millis(interval_ms);
        let now = Instant::now();
        if next <= now {
            next = now + Duration::from_millis(interval_ms);
        }
        loop {
            let wait = next.saturating_duration_since(Instant::now());
            match rx.recv_timeout(wait) {
                Ok(Cmd::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                Ok(Cmd::SetInterfaces(v)) => {
                    for gone in ifaces.iter().filter(|i| !v.contains(i)) {
                        tracker.forget(gone);
                    }
                    ifaces = v;
                }
                Ok(Cmd::SetInterval(ms)) => {
                    interval_ms = ms;
                    next = Instant::now() + Duration::from_millis(ms);
                }
                Err(RecvTimeoutError::Timeout) => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::discovery::testutil::mk_iface;
    use std::collections::HashMap;

    fn counters(rx: u64, tx: u64) -> Counters {
        Counters {
            rx_bytes: rx,
            tx_bytes: tx,
            ..Default::default()
        }
    }

    #[test]
    fn sample_once_handles_first_ok_reset_and_missing() {
        let t = tempfile::tempdir().unwrap();
        mk_iface(
            t.path(),
            "enp2s0",
            &[("ifindex", "2"), ("operstate", "up"), ("speed", "1000")],
        );
        mk_iface(
            t.path(),
            "enp4s0f4u1",
            &[("ifindex", "3"), ("operstate", "up"), ("speed", "1000")],
        );
        let names = vec![
            "enp2s0".to_string(),
            "enp4s0f4u1".to_string(),
            "gone0".to_string(),
        ];
        let mut tr = RateTracker::new();
        let mut sp = HashMap::new();

        let mut c = HashMap::new();
        c.insert("enp2s0".to_string(), counters(0, 0));
        c.insert("enp4s0f4u1".to_string(), counters(0, 0));
        let s0 = sample_once(&mut tr, &names, t.path(), &c, 0.0, &mut sp, true);
        assert!(
            s0[0].present && s0[0].tx_bps.is_none(),
            "first tick has no rate"
        );
        assert!(!s0[2].present);

        c.insert("enp2s0".to_string(), counters(0, 62_500_000)); // 500 Mbit in 1 s
        c.insert("enp4s0f4u1".to_string(), counters(0, 125_000_000)); // 1 Gbit
        let s1 = sample_once(&mut tr, &names, t.path(), &c, 1.0, &mut sp, false);
        assert_eq!(s1[0].tx_bps, Some(5e8));
        assert_eq!(s1[0].tx_util, Some(50.0));
        assert_eq!(s1[1].tx_bps, Some(1e9));
        assert_eq!(s1[1].tx_util, Some(100.0));
        assert_eq!(s1[0].oper_state.as_deref(), Some("up"));

        // enp2s0 recreated with new ifindex
        std::fs::write(t.path().join("enp2s0/ifindex"), "40\n").unwrap();
        c.insert("enp2s0".to_string(), counters(0, 100));
        let s2 = sample_once(&mut tr, &names, t.path(), &c, 2.0, &mut sp, false);
        assert!(s2[0].reset);
        assert!(s2[0].tx_bps.is_none());

        // enp4s0f4u1 unplugged
        c.remove("enp4s0f4u1");
        let s3 = sample_once(&mut tr, &names, t.path(), &c, 3.0, &mut sp, false);
        assert!(!s3[1].present);
        // replugged: first sample again, no spike
        c.insert("enp4s0f4u1".to_string(), counters(0, 999_999_999));
        let s4 = sample_once(&mut tr, &names, t.path(), &c, 4.0, &mut sp, false);
        assert!(s4[1].present && s4[1].tx_bps.is_none() && !s4[1].reset);
    }

    #[test]
    fn thread_produces_samples_and_stops() {
        let t = tempfile::tempdir().unwrap();
        mk_iface(t.path(), "eth9", &[("ifindex", "9"), ("operstate", "up")]);
        let dev = t.path().join("dev");
        std::fs::write(&dev, "h1\nh2\n  eth9: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
        let got: Arc<Mutex<Vec<MonitorSample>>> = Arc::default();
        let g2 = got.clone();
        let mut m = Monitor::with_paths(t.path().to_path_buf(), dev.clone());
        m.start(
            vec!["eth9".into(), "eth9".into()],
            100,
            Arc::new(move |s| g2.lock().unwrap().push(s.clone())),
        );
        std::thread::sleep(Duration::from_millis(120));
        std::fs::write(&dev, "h1\nh2\n  eth9: 1000 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n").unwrap();
        std::thread::sleep(Duration::from_millis(250));
        assert!(m.is_running());
        assert_eq!(m.status().interfaces, ["eth9"], "duplicates removed");
        m.stop();
        assert!(!m.is_running());
        let v = got.lock().unwrap();
        assert!(v.len() >= 3, "got {}", v.len());
        assert!(v
            .windows(2)
            .all(|w| w[1].t > w[0].t && w[1].seq == w[0].seq + 1));
        assert!(v.iter().any(|s| s.ifaces[0].rx_bps.unwrap_or(0.0) > 0.0));
        // elapsed time is measured, near the 100 ms cadence
        assert!(v[1..]
            .iter()
            .all(|s| s.elapsed_s > 0.05 && s.elapsed_s < 0.5));
        assert!(m.buffer(None).len() >= 3);
    }
}
