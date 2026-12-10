//! CSV export of monitoring samples.

use crate::monitor::MonitorSample;
use crate::session::SessionData;

/// Format Unix milliseconds as RFC 3339 UTC with millisecond precision,
/// without pulling in a date library.
pub fn iso8601_utc(ms: f64) -> String {
    let total_ms = ms.round() as i64;
    let secs = total_ms.div_euclid(1000);
    let millis = total_ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    // Howard Hinnant's civil_from_days
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        sod / 3600,
        (sod % 3600) / 60,
        sod % 60
    )
}

const HEADER: &str = "timestamp_utc,timestamp_ms,elapsed_s,interface,present,oper_state,speed_mbps,rx_bps,tx_bps,rx_mbps,tx_mbps,rx_pps,tx_pps,rx_util_pct,tx_util_pct,rx_errors,tx_errors,rx_dropped,tx_dropped,rx_bytes_total,tx_bytes_total,counter_reset";

fn opt<T: std::fmt::Display>(v: Option<T>) -> String {
    v.map(|x| x.to_string()).unwrap_or_default()
}

fn optf(v: Option<f64>, digits: usize) -> String {
    v.map(|x| format!("{x:.digits$}")).unwrap_or_default()
}

/// CSV escape for free-text fields (interface names cannot contain commas
/// today, but defensive quoting keeps the output valid regardless).
fn esc(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn samples_to_csv(samples: &[MonitorSample], origin_ms: Option<f64>) -> String {
    let origin = origin_ms
        .or_else(|| samples.first().map(|s| s.t))
        .unwrap_or(0.0);
    let mut out = String::with_capacity(samples.len() * 200 + 256);
    out.push_str(HEADER);
    out.push('\n');
    for s in samples {
        for i in &s.ifaces {
            let c = i.counters;
            let row = [
                iso8601_utc(s.t),
                format!("{:.0}", s.t),
                format!("{:.3}", (s.t - origin) / 1000.0),
                esc(&i.name),
                i.present.to_string(),
                esc(i.oper_state.as_deref().unwrap_or("")),
                opt(i.speed_mbps),
                optf(i.rx_bps, 0),
                optf(i.tx_bps, 0),
                optf(i.rx_bps.map(|v| v / 1e6), 3),
                optf(i.tx_bps.map(|v| v / 1e6), 3),
                optf(i.rx_pps, 1),
                optf(i.tx_pps, 1),
                optf(i.rx_util, 2),
                optf(i.tx_util, 2),
                opt(i.rx_errors),
                opt(i.tx_errors),
                opt(i.rx_dropped),
                opt(i.tx_dropped),
                opt(c.map(|c| c.rx_bytes)),
                opt(c.map(|c| c.tx_bytes)),
                i.reset.to_string(),
            ];
            out.push_str(&row.join(","));
            out.push('\n');
        }
    }
    out
}

pub fn session_to_csv(s: &SessionData) -> String {
    let mut out = String::new();
    out.push_str(&format!(
        "# Zumi session export\n# label: {}\n# started: {}\n",
        s.label.replace('\n', " "),
        iso8601_utc(s.started_at)
    ));
    if let Some(ip) = &s.iperf {
        out.push_str(&format!("# iperf3: {}\n", ip.command.join(" ")));
    }
    for b in &s.bonds {
        out.push_str(&format!(
            "# bond {}: mode={} xmit_hash_policy={}\n",
            b.name,
            b.mode.as_deref().unwrap_or("?"),
            b.xmit_hash_policy.as_deref().unwrap_or("?")
        ));
    }
    out.push_str(&samples_to_csv(&s.samples, Some(s.started_at)));
    out
}

/// iPerf3 interval report CSV (shares the timeline with interface samples).
pub fn iperf_intervals_to_csv(s: &SessionData) -> String {
    let mut out = String::from("timestamp_utc,t_start_ms,t_end_ms,iperf_start_s,iperf_end_s,bits_per_second,bytes,retransmits,reverse_bits_per_second,omitted\n");
    if let Some(ip) = &s.iperf {
        for i in &ip.intervals {
            out.push_str(&format!(
                "{},{:.0},{:.0},{:.3},{:.3},{:.0},{},{},{},{}\n",
                iso8601_utc(i.t_end),
                i.t_start,
                i.t_end,
                i.report.sum.start,
                i.report.sum.end,
                i.report.sum.bps,
                i.report.sum.bytes,
                opt(i.report.sum.retransmits),
                optf(i.report.reverse.as_ref().map(|r| r.bps), 0),
                i.report.omitted
            ));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::fixtures;

    #[test]
    fn iso() {
        assert_eq!(iso8601_utc(0.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso8601_utc(951_782_400_123.0), "2000-02-29T00:00:00.123Z");
        assert_eq!(iso8601_utc(1_796_311_777_272.0), "2026-12-03T15:29:37.272Z");
    }

    #[test]
    fn csv_has_header_and_rows_per_interface() {
        let s = fixtures::recorded_session();
        let csv = session_to_csv(&s);
        let data: Vec<_> = csv.lines().filter(|l| !l.starts_with('#')).collect();
        assert_eq!(data[0], HEADER);
        assert_eq!(data.len(), 1 + 3 * 2);
        let cols: Vec<_> = data[1].split(',').collect();
        assert_eq!(cols.len(), HEADER.split(',').count());
        assert_eq!(cols[3], "enp2s0");
        assert_eq!(cols[8], "600000000");
        assert_eq!(cols[10], "600.000");
        assert!(csv.contains("# label: layer3+4"));
    }

    #[test]
    fn missing_values_are_empty_not_zero() {
        let mut s = fixtures::recorded_session();
        s.samples[0].ifaces[0].tx_bps = None;
        let csv = samples_to_csv(&s.samples, None);
        let row: Vec<_> = csv.lines().nth(1).unwrap().split(',').collect();
        assert_eq!(row[8], "");
    }

    #[test]
    fn iperf_csv() {
        let s = fixtures::recorded_session();
        assert_eq!(iperf_intervals_to_csv(&s).lines().count(), 4);
    }

    #[test]
    fn escaping() {
        assert_eq!(esc("a,b"), "\"a,b\"");
        assert_eq!(esc("q\"x"), "\"q\"\"x\"");
    }
}
