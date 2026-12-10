//! Kernel counter parsing and per-second rate computation.
//!
//! Counters come from `/proc/net/dev`, which gives every interface's
//! counters in a single read, so all interfaces in one tick share the same
//! read time. Rates are computed from counter deltas divided by elapsed
//! *monotonic* time measured by the sampler.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const PROC_NET_DEV: &str = "/proc/net/dev";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counters {
    pub rx_bytes: u64,
    pub rx_packets: u64,
    pub rx_errors: u64,
    pub rx_dropped: u64,
    pub tx_bytes: u64,
    pub tx_packets: u64,
    pub tx_errors: u64,
    pub tx_dropped: u64,
}

/// Parse `/proc/net/dev`. Interface names are whatever the kernel lists.
///
/// Format (after two header lines):
/// `  iface: rx_bytes rx_packets rx_errs rx_drop rx_fifo rx_frame rx_compressed rx_multicast
///          tx_bytes tx_packets tx_errs tx_drop tx_fifo tx_colls tx_carrier tx_compressed`
/// Large counters can butt directly against the colon (`eth0:123456`), so we
/// split on the last `:` rather than on whitespace.
pub fn parse_proc_net_dev(text: &str) -> HashMap<String, Counters> {
    let mut out = HashMap::new();
    for line in text.lines().skip(2) {
        let Some((name, rest)) = line.rsplit_once(':') else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        let f: Vec<u64> = rest
            .split_whitespace()
            .map(|v| v.parse::<u64>())
            .collect::<Result<_, _>>()
            .unwrap_or_default();
        if f.len() < 16 {
            continue;
        }
        out.insert(
            name.to_string(),
            Counters {
                rx_bytes: f[0],
                rx_packets: f[1],
                rx_errors: f[2],
                rx_dropped: f[3],
                tx_bytes: f[8],
                tx_packets: f[9],
                tx_errors: f[10],
                tx_dropped: f[11],
            },
        );
    }
    out
}

pub fn read_proc_net_dev() -> std::io::Result<HashMap<String, Counters>> {
    Ok(parse_proc_net_dev(&std::fs::read_to_string(PROC_NET_DEV)?))
}

/// Per-second rates over one sampling interval.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Rates {
    /// bits per second
    pub rx_bps: f64,
    pub tx_bps: f64,
    /// packets per second
    pub rx_pps: f64,
    pub tx_pps: f64,
    /// errors / drops that occurred within this interval (count, not rate)
    pub rx_errors: u64,
    pub tx_errors: u64,
    pub rx_dropped: u64,
    pub tx_dropped: u64,
}

/// Compute rates from two counter snapshots. Returns `None` when any
/// monotonically increasing counter went backwards, which indicates a counter
/// reset (driver reload, interface recreated with the same name, or a
/// virtual device being torn down and re-added). Reporting a rate across a
/// reset would show a huge spurious spike or a negative value.
pub fn compute_rates(prev: &Counters, cur: &Counters, elapsed_s: f64) -> Option<Rates> {
    if !(elapsed_s.is_finite() && elapsed_s > 0.0) {
        return None;
    }
    let d = |a: u64, b: u64| b.checked_sub(a);
    let rx_b = d(prev.rx_bytes, cur.rx_bytes)?;
    let tx_b = d(prev.tx_bytes, cur.tx_bytes)?;
    let rx_p = d(prev.rx_packets, cur.rx_packets)?;
    let tx_p = d(prev.tx_packets, cur.tx_packets)?;
    let rx_e = d(prev.rx_errors, cur.rx_errors)?;
    let tx_e = d(prev.tx_errors, cur.tx_errors)?;
    let rx_d = d(prev.rx_dropped, cur.rx_dropped)?;
    let tx_d = d(prev.tx_dropped, cur.tx_dropped)?;
    Some(Rates {
        rx_bps: rx_b as f64 * 8.0 / elapsed_s,
        tx_bps: tx_b as f64 * 8.0 / elapsed_s,
        rx_pps: rx_p as f64 / elapsed_s,
        tx_pps: tx_p as f64 / elapsed_s,
        rx_errors: rx_e,
        tx_errors: tx_e,
        rx_dropped: rx_d,
        tx_dropped: tx_d,
    })
}

/// Utilisation as a percentage of the negotiated link speed. Only
/// meaningful when the driver reports a speed.
pub fn utilisation_pct(bps: f64, speed_mbps: Option<u64>) -> Option<f64> {
    let s = speed_mbps? as f64 * 1_000_000.0;
    if s <= 0.0 {
        return None;
    }
    Some((bps / s * 100.0).max(0.0))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RateOutcome {
    /// First observation of this interface; no rate yet.
    First,
    /// Counters went backwards or the ifindex changed; baseline re-established.
    Reset,
    Ok(Rates),
}

#[derive(Debug, Clone, Copy)]
struct Prev {
    counters: Counters,
    at_s: f64,
    ifindex: Option<u32>,
}

/// Tracks the previous snapshot per interface.
#[derive(Debug, Default)]
pub struct RateTracker {
    prev: HashMap<String, Prev>,
}

impl RateTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// `at_s` is a monotonic timestamp in seconds.
    pub fn update(
        &mut self,
        name: &str,
        ifindex: Option<u32>,
        cur: Counters,
        at_s: f64,
    ) -> RateOutcome {
        let next = Prev {
            counters: cur,
            at_s,
            ifindex,
        };
        let outcome = match self.prev.get(name) {
            None => RateOutcome::First,
            Some(p) => {
                let recreated = matches!((p.ifindex, ifindex), (Some(a), Some(b)) if a != b);
                if recreated {
                    RateOutcome::Reset
                } else {
                    match compute_rates(&p.counters, &cur, at_s - p.at_s) {
                        Some(r) => RateOutcome::Ok(r),
                        None if at_s - p.at_s <= 0.0 => return RateOutcome::First,
                        None => RateOutcome::Reset,
                    }
                }
            }
        };
        self.prev.insert(name.to_string(), next);
        outcome
    }

    /// Forget an interface (it disappeared); the next sighting starts fresh.
    pub fn forget(&mut self, name: &str) {
        self.prev.remove(name);
    }

    pub fn clear(&mut self) {
        self.prev.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  222369    1393    0    0    0     0          0         0   222369    1393    0    0    0     0       0          0
enp2s0: 80639496  567133    1    2    0     0          0      7328 236698325  120299    3    6    0     0       0          0
enp4s0f4u1:18446744073709551000 10 0 0 0 0 0 0 5 6 0 0 0 0 0 0
 bond0: 1 2 3
";

    #[test]
    fn parses_proc_net_dev() {
        let m = parse_proc_net_dev(SAMPLE);
        assert_eq!(m.len(), 3, "short bond0 line must be skipped");
        let e = m["enp2s0"];
        assert_eq!(e.rx_bytes, 80639496);
        assert_eq!(e.rx_packets, 567133);
        assert_eq!(e.rx_errors, 1);
        assert_eq!(e.rx_dropped, 2);
        assert_eq!(e.tx_bytes, 236698325);
        assert_eq!(e.tx_packets, 120299);
        assert_eq!(e.tx_errors, 3);
        assert_eq!(e.tx_dropped, 6);
        // name glued to a near-u64::MAX value
        assert_eq!(m["enp4s0f4u1"].rx_bytes, 18446744073709551000);
        assert_eq!(m["enp4s0f4u1"].tx_packets, 6);
    }

    fn c(rx: u64, tx: u64) -> Counters {
        Counters {
            rx_bytes: rx,
            tx_bytes: tx,
            rx_packets: rx / 1000,
            tx_packets: tx / 1000,
            ..Default::default()
        }
    }

    #[test]
    fn rate_from_delta() {
        // 125_000_000 bytes in 1 s = 1 Gbit/s
        let r = compute_rates(&c(0, 0), &c(125_000_000, 62_500_000), 1.0).unwrap();
        assert_eq!(r.rx_bps, 1e9);
        assert_eq!(r.tx_bps, 5e8);
        assert_eq!(r.rx_pps, 125_000.0);
    }

    #[test]
    fn rate_uses_elapsed_time_not_nominal_interval() {
        // 1.25 s elapsed (late tick) must not inflate the rate
        let r = compute_rates(&c(0, 0), &c(125_000_000, 0), 1.25).unwrap();
        assert!((r.rx_bps - 8e8).abs() < 1e-3);
    }

    #[test]
    fn reset_detected_when_counter_decreases() {
        assert!(compute_rates(&c(1000, 1000), &c(10, 2000), 1.0).is_none());
        assert!(compute_rates(&c(0, 0), &c(1, 1), 0.0).is_none());
        assert!(compute_rates(&c(0, 0), &c(1, 1), f64::NAN).is_none());
    }

    #[test]
    fn near_u64_max_counters_do_not_overflow() {
        let p = c(u64::MAX - 1000, 0);
        let n = c(u64::MAX, 0);
        let r = compute_rates(&p, &n, 1.0).unwrap();
        assert_eq!(r.rx_bps, 8000.0);
    }

    #[test]
    fn tracker_lifecycle() {
        let mut t = RateTracker::new();
        assert_eq!(t.update("eth0", Some(2), c(0, 0), 10.0), RateOutcome::First);
        match t.update("eth0", Some(2), c(1_000_000, 0), 11.0) {
            RateOutcome::Ok(r) => assert_eq!(r.rx_bps, 8e6),
            o => panic!("{o:?}"),
        }
        // counters reset (driver reload)
        assert_eq!(
            t.update("eth0", Some(2), c(10, 0), 12.0),
            RateOutcome::Reset
        );
        // after reset, rates resume from new baseline
        match t.update("eth0", Some(2), c(1010, 0), 13.0) {
            RateOutcome::Ok(r) => assert_eq!(r.rx_bps, 8000.0),
            o => panic!("{o:?}"),
        }
        // interface recreated: same name, new ifindex, counters coincidentally higher
        assert_eq!(
            t.update("eth0", Some(9), c(999_999_999, 0), 14.0),
            RateOutcome::Reset
        );
        // disappeared then came back
        t.forget("eth0");
        assert_eq!(t.update("eth0", Some(9), c(0, 0), 20.0), RateOutcome::First);
    }

    #[test]
    fn utilisation() {
        assert_eq!(utilisation_pct(5e8, Some(1000)), Some(50.0));
        assert_eq!(utilisation_pct(5e8, None), None);
        assert_eq!(utilisation_pct(5e8, Some(0)), None);
    }
}
