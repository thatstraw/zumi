//! Session recording.
//!
//! A recording captures everything needed to replay and compare a test
//! later: interface metadata and bonding state at the start, every monitor
//! sample, the iPerf3 configuration, its interval reports and final summary,
//! and timeline markers. Recordings are stored as JSON in SQLite (see
//! `store`) and that same JSON is the export format.

pub mod export;
pub mod store;

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

use crate::iperf::config::IperfConfig;
use crate::iperf::parse::{EndReport, IntervalReport, StartInfo};
use crate::iperf::runner::{ErrorInfo, IperfEvent, Outcome};
use crate::monitor::MonitorSample;
use crate::net::bonding::BondInfo;
use crate::net::discovery::InterfaceInfo;

pub const SESSION_FORMAT_VERSION: u32 = 1;
/// Upper bound on samples held by one recording (24 h at 1 s).
pub const MAX_RECORDED_SAMPLES: usize = 86_400;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    pub t: f64,
    pub kind: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedInterval {
    pub t_start: f64,
    pub t_end: f64,
    pub report: IntervalReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IperfRecord {
    pub test_id: String,
    pub config: IperfConfig,
    pub command: Vec<String>,
    pub version: String,
    pub streaming: bool,
    pub start_info: Option<StartInfo>,
    pub intervals: Vec<RecordedInterval>,
    pub outcome: Option<Outcome>,
    pub end: Option<EndReport>,
    pub error: Option<ErrorInfo>,
    pub t_started: f64,
    pub t_finished: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionData {
    pub format_version: u32,
    pub app_version: String,
    pub id: String,
    pub label: String,
    pub notes: String,
    pub hostname: Option<String>,
    pub kernel: Option<String>,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub interval_ms: u64,
    pub interfaces: Vec<String>,
    pub interface_meta: Vec<InterfaceInfo>,
    pub bonds: Vec<BondInfo>,
    pub samples: Vec<MonitorSample>,
    pub iperf: Option<IperfRecord>,
    pub markers: Vec<Marker>,
    pub truncated: bool,
    /// Bonding state re-read when the recording ended. Compared with `bonds`
    /// (captured at the start) to detect a hash-policy change mid-session.
    #[serde(default)]
    pub bonds_at_end: Vec<BondInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub label: String,
    pub notes: String,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub interfaces: Vec<String>,
    pub sample_count: usize,
    pub iperf_host: Option<String>,
    pub protocol: Option<String>,
    pub direction: Option<String>,
    pub parallel: Option<u32>,
    pub outcome: Option<Outcome>,
    pub iperf_bps: Option<f64>,
    pub hash_policies: Vec<String>,
    /// The transmit hash policy of a bond differed between start and end.
    #[serde(default)]
    pub hash_policy_changed: bool,
}

/// "layer3+4 (1)" -> "layer3+4"
pub fn short_policy(p: &str) -> &str {
    p.split_whitespace().next().unwrap_or(p)
}

impl SessionData {
    pub fn summary(&self) -> SessionSummary {
        let ip = self.iperf.as_ref();
        let bps = ip.and_then(|r| r.end.as_ref()).and_then(|e| {
            e.sum_received
                .as_ref()
                .or(e.sum.as_ref())
                .or(e.sum_sent.as_ref())
                .map(|s| s.bps)
        });
        SessionSummary {
            id: self.id.clone(),
            label: self.label.clone(),
            notes: self.notes.clone(),
            started_at: self.started_at,
            ended_at: self.ended_at,
            interfaces: self.interfaces.clone(),
            sample_count: self.samples.len(),
            iperf_host: ip.map(|r| format!("{}:{}", r.config.host, r.config.port)),
            protocol: ip.map(|r| format!("{:?}", r.config.protocol).to_uppercase()),
            direction: ip.map(|r| format!("{:?}", r.config.direction).to_lowercase()),
            parallel: ip.map(|r| r.config.parallel),
            outcome: ip.and_then(|r| r.outcome),
            iperf_bps: bps,
            hash_policies: self
                .bonds
                .iter()
                .filter_map(|b| {
                    b.xmit_hash_policy
                        .as_ref()
                        .map(|p| format!("{}: {}", b.name, p))
                })
                .collect(),
            hash_policy_changed: self.policy_changed(),
        }
    }

    /// True when any bond's xmit_hash_policy (or mode) differs between the
    /// start and the end of the recording.
    pub fn policy_changed(&self) -> bool {
        self.bonds_at_end.iter().any(|end| {
            self.bonds
                .iter()
                .find(|b| b.name == end.name)
                .map(|b| b.xmit_hash_policy != end.xmit_hash_policy || b.mode != end.mode)
                .unwrap_or(false)
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub active: bool,
    pub id: Option<String>,
    pub label: Option<String>,
    pub started_at: Option<f64>,
    pub samples: usize,
    pub auto_stop: bool,
}

pub struct StartParams {
    pub label: String,
    pub notes: String,
    pub interfaces: Vec<String>,
    pub interface_meta: Vec<InterfaceInfo>,
    pub bonds: Vec<BondInfo>,
    pub interval_ms: u64,
    pub hostname: Option<String>,
    pub kernel: Option<String>,
    /// Finish automatically when the associated iPerf3 test ends.
    pub auto_stop: bool,
    /// Samples captured just before the recording began (pre-roll).
    pub preroll: Vec<MonitorSample>,
}

struct Recording {
    data: SessionData,
    auto_stop: bool,
}

#[derive(Clone, Default)]
pub struct Recorder {
    inner: Arc<Mutex<Option<Recording>>>,
}

impl Recorder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_active(&self) -> bool {
        self.inner.lock().unwrap().is_some()
    }

    pub fn status(&self) -> RecordingStatus {
        let g = self.inner.lock().unwrap();
        match g.as_ref() {
            Some(r) => RecordingStatus {
                active: true,
                id: Some(r.data.id.clone()),
                label: Some(r.data.label.clone()),
                started_at: Some(r.data.started_at),
                samples: r.data.samples.len(),
                auto_stop: r.auto_stop,
            },
            None => RecordingStatus {
                active: false,
                id: None,
                label: None,
                started_at: None,
                samples: 0,
                auto_stop: false,
            },
        }
    }

    /// Begin recording. Returns `false` if a recording is already active.
    pub fn start(&self, p: StartParams) -> Option<String> {
        let mut g = self.inner.lock().unwrap();
        if g.is_some() {
            return None;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let started_at = p
            .preroll
            .first()
            .map(|s| s.t)
            .unwrap_or_else(crate::clock::now_ms);
        *g = Some(Recording {
            auto_stop: p.auto_stop,
            data: SessionData {
                format_version: SESSION_FORMAT_VERSION,
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                id: id.clone(),
                label: p.label,
                notes: p.notes,
                hostname: p.hostname,
                kernel: p.kernel,
                started_at,
                ended_at: None,
                interval_ms: p.interval_ms,
                interfaces: p.interfaces,
                interface_meta: p.interface_meta,
                bonds: p.bonds,
                samples: p.preroll,
                iperf: None,
                markers: vec![Marker {
                    t: crate::clock::now_ms(),
                    kind: "record_start".into(),
                    label: "Recording started".into(),
                }],
                truncated: false,
                bonds_at_end: Vec::new(),
            },
        });
        Some(id)
    }

    pub fn push_sample(&self, s: &MonitorSample) {
        let mut g = self.inner.lock().unwrap();
        if let Some(r) = g.as_mut() {
            if r.data.samples.len() >= MAX_RECORDED_SAMPLES {
                r.data.truncated = true;
                return;
            }
            r.data.samples.push(s.clone());
        }
    }

    pub fn add_marker(&self, m: Marker) {
        if let Some(r) = self.inner.lock().unwrap().as_mut() {
            r.data.markers.push(m);
        }
    }

    pub fn set_interfaces(&self, ifaces: &[String]) {
        if let Some(r) = self.inner.lock().unwrap().as_mut() {
            for i in ifaces {
                if !r.data.interfaces.contains(i) {
                    r.data.interfaces.push(i.clone());
                }
            }
        }
    }

    /// Feed an iPerf3 event. Returns `true` when this event ends a recording
    /// that was set to auto-stop with the test.
    pub fn on_iperf_event(&self, ev: &IperfEvent) -> bool {
        let mut g = self.inner.lock().unwrap();
        let Some(r) = g.as_mut() else { return false };
        match ev {
            IperfEvent::Started {
                test_id,
                t,
                command,
                config,
                version,
                streaming,
            } => {
                r.data.iperf = Some(IperfRecord {
                    test_id: test_id.clone(),
                    config: config.clone(),
                    command: command.clone(),
                    version: version.clone(),
                    streaming: *streaming,
                    start_info: None,
                    intervals: Vec::new(),
                    outcome: None,
                    end: None,
                    error: None,
                    t_started: *t,
                    t_finished: None,
                });
                r.data.markers.push(Marker {
                    t: *t,
                    kind: "test_start".into(),
                    label: "iPerf3 started".into(),
                });
                false
            }
            IperfEvent::Connected { test_id, info, .. } => {
                if let Some(ip) = r.data.iperf.as_mut().filter(|i| &i.test_id == test_id) {
                    ip.start_info = Some(info.clone());
                }
                false
            }
            IperfEvent::Interval {
                test_id,
                t_start,
                t_end,
                report,
            } => {
                if let Some(ip) = r.data.iperf.as_mut().filter(|i| &i.test_id == test_id) {
                    ip.intervals.push(RecordedInterval {
                        t_start: *t_start,
                        t_end: *t_end,
                        report: report.clone(),
                    });
                }
                false
            }
            IperfEvent::Log { .. } => false,
            IperfEvent::Finished {
                test_id,
                t,
                outcome,
                end,
                error,
                ..
            } => {
                if let Some(ip) = r.data.iperf.as_mut().filter(|i| &i.test_id == test_id) {
                    ip.outcome = Some(*outcome);
                    ip.end = end.clone();
                    ip.error = error.clone();
                    ip.t_finished = Some(*t);
                }
                r.data.markers.push(Marker {
                    t: *t,
                    kind: "test_end".into(),
                    label: format!("iPerf3 {outcome:?}").to_lowercase(),
                });
                r.auto_stop
            }
        }
    }

    /// Stop recording and return the completed session.
    pub fn finish(&self) -> Option<SessionData> {
        let mut r = self.inner.lock().unwrap().take()?;
        let now = crate::clock::now_ms();
        r.data.ended_at = Some(now);
        r.data.markers.push(Marker {
            t: now,
            kind: "record_end".into(),
            label: "Recording stopped".into(),
        });
        Some(r.data)
    }

    pub fn discard(&self) {
        self.inner.lock().unwrap().take();
    }
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;
    use crate::iperf::config::{Direction, Protocol};
    use crate::monitor::IfaceSample;

    pub fn iface(name: &str, tx: f64, rx: f64) -> IfaceSample {
        IfaceSample {
            name: name.into(),
            present: true,
            oper_state: Some("up".into()),
            speed_mbps: Some(1000),
            rx_bps: Some(rx),
            tx_bps: Some(tx),
            rx_pps: Some(rx / 12000.0),
            tx_pps: Some(tx / 12000.0),
            rx_util: Some(rx / 1e7),
            tx_util: Some(tx / 1e7),
            rx_errors: Some(0),
            tx_errors: Some(0),
            rx_dropped: Some(0),
            tx_dropped: Some(0),
            counters: Some(Default::default()),
            reset: false,
        }
    }

    pub fn config() -> IperfConfig {
        IperfConfig {
            host: "192.0.2.10".into(),
            port: 5201,
            protocol: Protocol::Tcp,
            duration_s: 3,
            parallel: 4,
            direction: Direction::Upload,
            bitrate: None,
            bind_address: None,
            bind_device: None,
            interval_s: 1.0,
            omit_s: None,
            connect_timeout_ms: None,
        }
    }

    pub fn recorded_session() -> SessionData {
        let rec = Recorder::new();
        rec.start(StartParams {
            label: "layer3+4".into(),
            notes: "test".into(),
            interfaces: vec!["enp2s0".into(), "enp4s0f4u1".into()],
            interface_meta: vec![],
            bonds: vec![],
            interval_ms: 1000,
            hostname: None,
            kernel: None,
            auto_stop: true,
            preroll: vec![],
        })
        .unwrap();
        let t0 = 1_800_000_000_000.0;
        rec.on_iperf_event(&IperfEvent::Started {
            test_id: "x".into(),
            t: t0,
            command: vec!["iperf3".into()],
            config: config(),
            version: "3.22".into(),
            streaming: true,
        });
        for i in 0..3 {
            let t = t0 + (i as f64 + 1.0) * 1000.0;
            rec.push_sample(&MonitorSample {
                t,
                elapsed_s: 1.0,
                seq: i,
                ifaces: vec![iface("enp2s0", 6e8, 1e7), iface("enp4s0f4u1", 3e8, 5e6)],
            });
            rec.on_iperf_event(&IperfEvent::Interval {
                test_id: "x".into(),
                t_start: t - 1000.0,
                t_end: t,
                report: IntervalReport {
                    sum: crate::iperf::parse::SumReport {
                        bps: 9e8,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            });
        }
        let done = rec.on_iperf_event(&IperfEvent::Finished {
            test_id: "x".into(),
            t: t0 + 3500.0,
            t_started: t0,
            outcome: Outcome::Completed,
            end: Some(EndReport {
                sum_received: Some(crate::iperf::parse::SumReport {
                    bps: 8.9e8,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            error: None,
            exit_code: Some(0),
        });
        assert!(done, "auto-stop recording reports completion");
        rec.finish().unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_samples_iperf_and_markers() {
        let s = fixtures::recorded_session();
        assert_eq!(s.samples.len(), 3);
        let ip = s.iperf.as_ref().unwrap();
        assert_eq!(ip.intervals.len(), 3);
        assert_eq!(ip.outcome, Some(Outcome::Completed));
        let kinds: Vec<_> = s.markers.iter().map(|m| m.kind.as_str()).collect();
        assert_eq!(
            kinds,
            ["record_start", "test_start", "test_end", "record_end"]
        );
        assert!(s.ended_at.is_some());
        let sum = s.summary();
        assert_eq!(sum.iperf_bps, Some(8.9e8));
        assert_eq!(sum.protocol.as_deref(), Some("TCP"));
        assert_eq!(sum.parallel, Some(4));
    }

    #[test]
    fn only_one_recording_at_a_time_and_ignores_foreign_tests() {
        let r = Recorder::new();
        let p = || StartParams {
            label: "a".into(),
            notes: String::new(),
            interfaces: vec![],
            interface_meta: vec![],
            bonds: vec![],
            interval_ms: 1000,
            hostname: None,
            kernel: None,
            auto_stop: false,
            preroll: vec![],
        };
        assert!(r.start(p()).is_some());
        assert!(r.start(p()).is_none());
        assert!(!r.on_iperf_event(&IperfEvent::Log {
            test_id: "z".into(),
            t: 0.0,
            level: "info".into(),
            message: String::new()
        }));
        assert!(r.finish().is_some());
        assert!(!r.is_active());
        assert!(r.finish().is_none());
    }

    #[test]
    fn detects_hash_policy_change_during_session() {
        use crate::net::bonding::BondInfo;
        let mut s = fixtures::recorded_session();
        let bond = |p: &str| BondInfo {
            name: "bond0".into(),
            xmit_hash_policy: Some(p.into()),
            mode: Some("802.3ad".into()),
            ..Default::default()
        };
        s.bonds = vec![bond("layer2 (0)")];
        s.bonds_at_end = vec![bond("layer2 (0)")];
        assert!(!s.summary().hash_policy_changed);
        s.bonds_at_end = vec![bond("layer3+4 (1)")];
        assert!(s.summary().hash_policy_changed);
        assert_eq!(s.summary().hash_policies, ["bond0: layer2 (0)"]);
        assert_eq!(short_policy("layer3+4 (1)"), "layer3+4");
        // sessions saved before this field existed still load
        let mut v = serde_json::to_value(&s).unwrap();
        v.as_object_mut().unwrap().remove("bondsAtEnd");
        let old: SessionData = serde_json::from_value(v).unwrap();
        assert!(old.bonds_at_end.is_empty() && !old.policy_changed());
    }

    #[test]
    fn json_roundtrip() {
        let s = fixtures::recorded_session();
        let j = serde_json::to_string(&s).unwrap();
        let back: SessionData = serde_json::from_str(&j).unwrap();
        assert_eq!(back.samples.len(), 3);
        assert_eq!(back.iperf.unwrap().intervals.len(), 3);
    }
}
