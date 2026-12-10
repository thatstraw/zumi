//! Parsing of iperf3 structured output.
//!
//! Two inputs are supported:
//! * `--json-stream` (iperf3 >= 3.17): one JSON object per line, `{"event": ..., "data": ...}`
//! * `--json` (`-J`, legacy fallback): one document `{start, intervals[], end, error?}`
//!   emitted when the test finishes.
//!
//! Extraction goes through `serde_json::Value` with tolerant accessors, so
//! missing or extra fields from other iperf3 versions do not break parsing.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SumReport {
    pub start: f64,
    pub end: f64,
    pub seconds: f64,
    pub bytes: u64,
    pub bps: f64,
    pub retransmits: Option<u64>,
    pub jitter_ms: Option<f64>,
    pub lost_packets: Option<u64>,
    pub packets: Option<u64>,
    pub lost_percent: Option<f64>,
    pub sender: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSample {
    pub socket: i64,
    pub bps: f64,
    pub bytes: u64,
    pub retransmits: Option<u64>,
    pub rtt_us: Option<u64>,
    pub snd_cwnd: Option<u64>,
    pub jitter_ms: Option<f64>,
    pub lost_packets: Option<u64>,
    pub packets: Option<u64>,
    pub sender: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalReport {
    pub sum: SumReport,
    /// Present for `--bidir`: the opposite direction's aggregate.
    pub reverse: Option<SumReport>,
    pub omitted: bool,
    pub streams: Vec<StreamSample>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub local_host: String,
    pub local_port: u64,
    pub remote_host: String,
    pub remote_port: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    pub version: Option<String>,
    pub system_info: Option<String>,
    pub remote_host: Option<String>,
    pub remote_port: Option<u64>,
    pub protocol: Option<String>,
    pub num_streams: Option<u64>,
    pub duration: Option<u64>,
    pub reverse: bool,
    pub bidir: bool,
    pub blksize: Option<u64>,
    pub tcp_mss_default: Option<u64>,
    pub timestamp_ms: Option<f64>,
    pub connected: Vec<Connection>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuUtil {
    pub host_total: f64,
    pub remote_total: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndStream {
    pub socket: i64,
    pub sender: Option<SumReport>,
    pub receiver: Option<SumReport>,
    pub udp: Option<SumReport>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndReport {
    pub sum_sent: Option<SumReport>,
    pub sum_received: Option<SumReport>,
    /// UDP aggregate (includes jitter/loss as seen by the receiver).
    pub sum: Option<SumReport>,
    pub sum_sent_reverse: Option<SumReport>,
    pub sum_received_reverse: Option<SumReport>,
    pub cpu: Option<CpuUtil>,
    pub sender_congestion: Option<String>,
    pub receiver_congestion: Option<String>,
    pub streams: Vec<EndStream>,
}

impl EndReport {
    pub fn is_empty(&self) -> bool {
        self.sum_sent.is_none() && self.sum_received.is_none() && self.sum.is_none()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    Start(Box<StartInfo>),
    Interval(Box<IntervalReport>),
    End(Box<EndReport>),
    Error(String),
    ServerOutput(String),
    Other(String),
}

fn f64_of(v: &Value, k: &str) -> Option<f64> {
    v.get(k)?.as_f64()
}
fn u64_of(v: &Value, k: &str) -> Option<u64> {
    let x = v.get(k)?;
    x.as_u64()
        .or_else(|| x.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64))
}
fn bool_of(v: &Value, k: &str) -> Option<bool> {
    let x = v.get(k)?;
    x.as_bool().or_else(|| x.as_i64().map(|i| i != 0))
}
fn str_of(v: &Value, k: &str) -> Option<String> {
    v.get(k)?.as_str().map(String::from)
}

fn sum_of(v: &Value) -> Option<SumReport> {
    if !v.is_object() {
        return None;
    }
    Some(SumReport {
        start: f64_of(v, "start").unwrap_or(0.0),
        end: f64_of(v, "end").unwrap_or(0.0),
        seconds: f64_of(v, "seconds").unwrap_or(0.0),
        bytes: u64_of(v, "bytes").unwrap_or(0),
        bps: f64_of(v, "bits_per_second").unwrap_or(0.0),
        retransmits: u64_of(v, "retransmits"),
        jitter_ms: f64_of(v, "jitter_ms"),
        lost_packets: u64_of(v, "lost_packets"),
        packets: u64_of(v, "packets"),
        lost_percent: f64_of(v, "lost_percent"),
        sender: bool_of(v, "sender"),
    })
}

fn opt_sum(v: &Value, k: &str) -> Option<SumReport> {
    v.get(k).and_then(sum_of)
}

pub fn parse_interval(d: &Value) -> Option<IntervalReport> {
    let sum = opt_sum(d, "sum")?;
    let streams = d
        .get("streams")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|s| StreamSample {
                    socket: s.get("socket").and_then(Value::as_i64).unwrap_or(-1),
                    bps: f64_of(s, "bits_per_second").unwrap_or(0.0),
                    bytes: u64_of(s, "bytes").unwrap_or(0),
                    retransmits: u64_of(s, "retransmits"),
                    rtt_us: u64_of(s, "rtt"),
                    snd_cwnd: u64_of(s, "snd_cwnd"),
                    jitter_ms: f64_of(s, "jitter_ms"),
                    lost_packets: u64_of(s, "lost_packets"),
                    packets: u64_of(s, "packets"),
                    sender: bool_of(s, "sender"),
                })
                .collect()
        })
        .unwrap_or_default();
    let omitted = d
        .get("sum")
        .and_then(|s| bool_of(s, "omitted"))
        .unwrap_or(false);
    Some(IntervalReport {
        sum,
        reverse: opt_sum(d, "sum_bidir_reverse"),
        omitted,
        streams,
    })
}

pub fn parse_start(d: &Value) -> StartInfo {
    let ts = d.get("test_start").cloned().unwrap_or(Value::Null);
    let conn = d.get("connecting_to").cloned().unwrap_or(Value::Null);
    StartInfo {
        version: str_of(d, "version"),
        system_info: str_of(d, "system_info"),
        remote_host: str_of(&conn, "host"),
        remote_port: u64_of(&conn, "port"),
        protocol: str_of(&ts, "protocol"),
        num_streams: u64_of(&ts, "num_streams"),
        duration: u64_of(&ts, "duration"),
        reverse: bool_of(&ts, "reverse").unwrap_or(false),
        bidir: bool_of(&ts, "bidir").unwrap_or(false),
        blksize: u64_of(&ts, "blksize"),
        tcp_mss_default: u64_of(d, "tcp_mss_default"),
        timestamp_ms: d.get("timestamp").and_then(|t| f64_of(t, "timemillisecs")),
        connected: d
            .get("connected")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|c| Connection {
                        local_host: str_of(c, "local_host").unwrap_or_default(),
                        local_port: u64_of(c, "local_port").unwrap_or(0),
                        remote_host: str_of(c, "remote_host").unwrap_or_default(),
                        remote_port: u64_of(c, "remote_port").unwrap_or(0),
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

pub fn parse_end(d: &Value) -> EndReport {
    let cpu = d.get("cpu_utilization_percent").map(|c| CpuUtil {
        host_total: f64_of(c, "host_total").unwrap_or(0.0),
        remote_total: f64_of(c, "remote_total").unwrap_or(0.0),
    });
    EndReport {
        sum_sent: opt_sum(d, "sum_sent"),
        sum_received: opt_sum(d, "sum_received"),
        sum: opt_sum(d, "sum"),
        sum_sent_reverse: opt_sum(d, "sum_sent_bidir_reverse"),
        sum_received_reverse: opt_sum(d, "sum_received_bidir_reverse"),
        cpu,
        sender_congestion: str_of(d, "sender_tcp_congestion"),
        receiver_congestion: str_of(d, "receiver_tcp_congestion"),
        streams: d
            .get("streams")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|s| {
                        let socket = ["sender", "receiver", "udp"]
                            .iter()
                            .find_map(|k| {
                                s.get(*k)
                                    .and_then(|x| x.get("socket"))
                                    .and_then(Value::as_i64)
                            })
                            .unwrap_or(-1);
                        EndStream {
                            socket,
                            sender: opt_sum(s, "sender"),
                            receiver: opt_sum(s, "receiver"),
                            udp: opt_sum(s, "udp"),
                        }
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

/// Parse one `--json-stream` line.
pub fn parse_stream_line(line: &str) -> Result<StreamEvent, String> {
    let v: Value = serde_json::from_str(line.trim())
        .map_err(|e| format!("malformed JSON from iperf3: {e}"))?;
    let event = v
        .get("event")
        .and_then(Value::as_str)
        .ok_or("JSON line has no \"event\" field")?;
    let data = v.get("data").cloned().unwrap_or(Value::Null);
    Ok(match event {
        "start" => StreamEvent::Start(Box::new(parse_start(&data))),
        "interval" => match parse_interval(&data) {
            Some(i) => StreamEvent::Interval(Box::new(i)),
            None => return Err("interval event without a \"sum\" object".into()),
        },
        "end" => StreamEvent::End(Box::new(parse_end(&data))),
        "error" => StreamEvent::Error(
            data.as_str()
                .map(String::from)
                .unwrap_or_else(|| data.to_string()),
        ),
        "server_output_text" | "server_output_json" => StreamEvent::ServerOutput(data.to_string()),
        other => StreamEvent::Other(other.to_string()),
    })
}

/// Parse a complete `--json` document (legacy fallback) into the same event
/// sequence the streaming parser would have produced.
pub fn parse_full_document(text: &str) -> Result<Vec<StreamEvent>, String> {
    let v: Value = serde_json::from_str(text.trim())
        .map_err(|e| format!("malformed JSON from iperf3: {e}"))?;
    let mut out = Vec::new();
    if let Some(s) = v
        .get("start")
        .filter(|s| s.as_object().is_some_and(|o| !o.is_empty()))
    {
        out.push(StreamEvent::Start(Box::new(parse_start(s))));
    }
    if let Some(arr) = v.get("intervals").and_then(Value::as_array) {
        for i in arr {
            if let Some(r) = parse_interval(i) {
                out.push(StreamEvent::Interval(Box::new(r)));
            }
        }
    }
    if let Some(e) = v.get("error").and_then(Value::as_str) {
        out.push(StreamEvent::Error(e.to_string()));
    }
    if let Some(e) = v.get("end") {
        out.push(StreamEvent::End(Box::new(parse_end(e))));
    }
    Ok(out)
}

/// Classify an iperf3 error message into a stable category for the UI.
pub fn classify_error(msg: &str) -> &'static str {
    let m = msg.to_ascii_lowercase();
    if m.contains("connection refused") {
        "connection_refused"
    } else if m.contains("no route to host")
        || m.contains("network is unreachable")
        || m.contains("host is unreachable")
    {
        "unreachable"
    } else if m.contains("timed out") || m.contains("timeout") {
        "timeout"
    } else if m.contains("resolve")
        || m.contains("name or service not known")
        || m.contains("temporary failure in name resolution")
    {
        "dns"
    } else if m.contains("busy") {
        "server_busy"
    } else if m.contains("unrecognized option")
        || m.contains("not supported")
        || m.contains("invalid option")
    {
        "unsupported_option"
    } else if m.contains("permission") || m.contains("operation not permitted") {
        "permission"
    } else if m.contains("bind") || m.contains("cannot assign requested address") {
        "bind"
    } else if m.contains("reset by peer")
        || m.contains("control socket has closed")
        || m.contains("server has terminated")
    {
        "connection_lost"
    } else {
        "iperf_error"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TCP: &str = include_str!("../../tests/fixtures/iperf/tcp-2streams.jsonl");
    const UDP: &str = include_str!("../../tests/fixtures/iperf/udp.jsonl");
    const BIDIR: &str = include_str!("../../tests/fixtures/iperf/tcp-bidir.jsonl");
    const REV: &str = include_str!("../../tests/fixtures/iperf/tcp-reverse.jsonl");
    const REFUSED: &str = include_str!("../../tests/fixtures/iperf/refused.jsonl");
    const LEGACY: &str = include_str!("../../tests/fixtures/iperf/tcp-legacy-J.json");

    fn events(s: &str) -> Vec<StreamEvent> {
        s.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| parse_stream_line(l).unwrap())
            .collect()
    }

    #[test]
    fn tcp_stream() {
        let ev = events(TCP);
        assert_eq!(ev.len(), 4);
        let StreamEvent::Start(s) = &ev[0] else {
            panic!()
        };
        assert_eq!(s.protocol.as_deref(), Some("TCP"));
        assert_eq!(s.num_streams, Some(2));
        assert_eq!(s.connected.len(), 2);
        assert_eq!(s.remote_port, Some(5299));
        let StreamEvent::Interval(i) = &ev[1] else {
            panic!()
        };
        assert_eq!(i.streams.len(), 2);
        assert!(i.sum.bps > 1e9);
        assert!(i.sum.retransmits.is_some());
        assert!(i.streams[0].rtt_us.is_some());
        let per_stream: f64 = i.streams.iter().map(|s| s.bps).sum();
        assert!((per_stream - i.sum.bps).abs() / i.sum.bps < 0.01);
        assert!(i.reverse.is_none());
        let StreamEvent::End(e) = &ev[3] else {
            panic!()
        };
        assert!(e.sum_sent.as_ref().unwrap().bps > 1e9);
        assert!(e.sum_received.is_some());
        assert_eq!(e.streams.len(), 2);
        assert_eq!(e.sender_congestion.as_deref(), Some("cubic"));
        assert!(e.cpu.is_some());
    }

    #[test]
    fn udp_stream() {
        let ev = events(UDP);
        let StreamEvent::Interval(i) = &ev[1] else {
            panic!()
        };
        assert_eq!(i.sum.packets, Some(39));
        assert!(i.sum.retransmits.is_none());
        let StreamEvent::End(e) = ev.last().unwrap() else {
            panic!()
        };
        let s = e.sum.as_ref().unwrap();
        assert!(s.jitter_ms.is_some());
        assert_eq!(s.lost_packets, Some(0));
        assert_eq!(s.lost_percent, Some(0.0));
    }

    #[test]
    fn bidir_stream_has_reverse_sums() {
        let ev = events(BIDIR);
        let StreamEvent::Start(s) = &ev[0] else {
            panic!()
        };
        assert!(s.bidir);
        let StreamEvent::Interval(i) = &ev[1] else {
            panic!()
        };
        assert!(i.reverse.is_some());
        let StreamEvent::End(e) = ev.last().unwrap() else {
            panic!()
        };
        assert!(e.sum_sent_reverse.is_some() && e.sum_received_reverse.is_some());
    }

    #[test]
    fn reverse_stream_marks_local_as_receiver() {
        let ev = events(REV);
        let StreamEvent::Start(s) = &ev[0] else {
            panic!()
        };
        assert!(s.reverse);
        let StreamEvent::Interval(i) = &ev[1] else {
            panic!()
        };
        assert_eq!(i.sum.sender, Some(false));
    }

    #[test]
    fn refused_is_error_then_empty_end() {
        let ev = events(REFUSED);
        let StreamEvent::Error(m) = &ev[0] else {
            panic!()
        };
        assert_eq!(classify_error(m), "connection_refused");
        let StreamEvent::End(e) = &ev[1] else {
            panic!()
        };
        assert!(e.is_empty());
    }

    #[test]
    fn legacy_document() {
        let ev = parse_full_document(LEGACY).unwrap();
        assert!(matches!(ev[0], StreamEvent::Start(_)));
        assert_eq!(
            ev.iter()
                .filter(|e| matches!(e, StreamEvent::Interval(_)))
                .count(),
            2
        );
        assert!(matches!(ev.last().unwrap(), StreamEvent::End(_)));
    }

    #[test]
    fn malformed_input_is_an_error_not_a_panic() {
        assert!(parse_stream_line("not json").is_err());
        assert!(parse_stream_line("{\"data\":1}").is_err());
        assert!(parse_stream_line("{\"event\":\"interval\",\"data\":{}}").is_err());
        assert!(matches!(
            parse_stream_line("{\"event\":\"future_thing\"}"),
            Ok(StreamEvent::Other(_))
        ));
        assert!(parse_full_document("{trunc").is_err());
    }

    #[test]
    fn error_classes() {
        assert_eq!(
            classify_error("unable to connect to server: No route to host"),
            "unreachable"
        );
        assert_eq!(classify_error("error - unable to resolve host"), "dns");
        assert_eq!(
            classify_error("the server is busy running a test. try again later"),
            "server_busy"
        );
        assert_eq!(
            classify_error("control socket has closed unexpectedly"),
            "connection_lost"
        );
        assert_eq!(
            classify_error("unable to connect to server: Connection timed out"),
            "timeout"
        );
    }
}
