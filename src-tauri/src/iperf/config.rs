//! iPerf3 test configuration, validation and argv construction.
//!
//! Arguments are built as a `Vec<String>` and passed straight to `execve`
//! through `tokio::process::Command`. There is no shell, and every
//! user-supplied value is validated so it cannot start with `-` and be read as
//! an extra option (argument injection).

use serde::{Deserialize, Serialize};
use std::net::IpAddr;

use super::caps::IperfCapabilities;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Tcp,
    Udp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    /// client -> server (default iperf3 behaviour)
    Upload,
    /// server -> client (`-R`)
    Download,
    /// both directions simultaneously (`--bidir`)
    Bidir,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IperfConfig {
    pub host: String,
    pub port: u16,
    pub protocol: Protocol,
    pub duration_s: u32,
    pub parallel: u32,
    pub direction: Direction,
    /// iperf3 bitrate syntax, e.g. "100M", "1G", "500K". Required semantics
    /// for UDP (iperf3 defaults to 1 Mbit/s otherwise); optional cap for TCP.
    #[serde(default)]
    pub bitrate: Option<String>,
    #[serde(default)]
    pub bind_address: Option<String>,
    #[serde(default)]
    pub bind_device: Option<String>,
    pub interval_s: f64,
    #[serde(default)]
    pub omit_s: Option<u32>,
    #[serde(default)]
    pub connect_timeout_ms: Option<u32>,
}

fn blank_to_none(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

pub fn is_valid_hostname(h: &str) -> bool {
    if h.is_empty() || h.len() > 253 || h.starts_with('-') || h.starts_with('.') {
        return false;
    }
    h.trim_end_matches('.').split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
}

pub fn is_valid_host(h: &str) -> bool {
    let h = h.trim();
    // Allow IPv6 with a zone suffix (fe80::1%eth0) by validating the address part.
    if let Some((addr, zone)) = h.split_once('%') {
        return addr.parse::<std::net::Ipv6Addr>().is_ok() && is_valid_ifname(zone);
    }
    h.parse::<IpAddr>().is_ok() || is_valid_hostname(h)
}

/// Linux IFNAMSIZ is 16 including the NUL; names may not contain '/' or
/// whitespace and cannot be "." or "..".
pub fn is_valid_ifname(n: &str) -> bool {
    !n.is_empty()
        && n.len() < 16
        && n != "."
        && n != ".."
        && !n.starts_with('-')
        && n.chars()
            .all(|c| !c.is_whitespace() && c != '/' && c != ':' && !c.is_control())
}

/// `<number>[K|M|G|T]`, optionally `/<burst>` per iperf3. Zero means unlimited.
pub fn is_valid_bitrate(b: &str) -> bool {
    let main = b.split('/').next().unwrap_or("");
    let (num, unit) = match main.char_indices().last() {
        Some((i, c)) if c.is_ascii_alphabetic() => (&main[..i], Some(c)),
        _ => (main, None),
    };
    let unit_ok = unit.map(|u| "kKmMgGtT".contains(u)).unwrap_or(true);
    let num_ok = !num.is_empty()
        && num
            .parse::<f64>()
            .map(|v| v >= 0.0 && v.is_finite())
            .unwrap_or(false);
    let burst_ok = match b.split_once('/') {
        None => true,
        Some((_, burst)) => burst.parse::<u32>().map(|v| v > 0).unwrap_or(false),
    };
    !b.starts_with('-') && unit_ok && num_ok && burst_ok
}

impl IperfConfig {
    pub fn validate(&self) -> AppResult<()> {
        let e = |m: &str| Err(AppError::Validation(m.to_string()));
        if !is_valid_host(&self.host) {
            return e("Server must be a valid IP address or hostname.");
        }
        if self.port == 0 {
            return e("Port must be between 1 and 65535.");
        }
        if !(1..=86_400).contains(&self.duration_s) {
            return e("Duration must be between 1 and 86400 seconds.");
        }
        if !(1..=128).contains(&self.parallel) {
            return e("Parallel streams must be between 1 and 128.");
        }
        if !(self.interval_s.is_finite() && (0.1..=60.0).contains(&self.interval_s)) {
            return e("Reporting interval must be between 0.1 and 60 seconds.");
        }
        if let Some(b) = blank_to_none(&self.bitrate) {
            if !is_valid_bitrate(b) {
                return e("Bitrate must look like 100M, 1G, 500K or 0 (unlimited).");
            }
        }
        if let Some(a) = blank_to_none(&self.bind_address) {
            if a.split('%').next().unwrap_or("").parse::<IpAddr>().is_err() {
                return e("Bind address must be a local IP address.");
            }
        }
        if let Some(d) = blank_to_none(&self.bind_device) {
            if !is_valid_ifname(d) {
                return e("Bind device is not a valid Linux interface name.");
            }
        }
        if let Some(o) = self.omit_s {
            if o > 600 {
                return e("Omit period must be at most 600 seconds.");
            }
        }
        if let Some(t) = self.connect_timeout_ms {
            if !(100..=120_000).contains(&t) {
                return e("Connect timeout must be between 100 and 120000 ms.");
            }
        }
        Ok(())
    }

    /// Validate options against what the installed iperf3 supports.
    pub fn check_supported(&self, caps: &IperfCapabilities) -> AppResult<()> {
        if self.direction == Direction::Bidir && !caps.bidir {
            return Err(AppError::Dependency(format!(
                "Bidirectional tests need iperf3 3.7 or newer; installed: {}.",
                caps.version
            )));
        }
        if blank_to_none(&self.bind_device).is_some() && !caps.bind_dev {
            return Err(AppError::Dependency(format!(
                "Interface binding (--bind-dev) is not supported by iperf3 {}.",
                caps.version
            )));
        }
        Ok(())
    }

    /// Build the argument vector (excluding argv[0]).
    pub fn to_args(&self, caps: &IperfCapabilities) -> Vec<String> {
        let mut a: Vec<String> = Vec::new();
        a.push("--client".into());
        a.push(self.host.trim().to_string());
        a.push("--port".into());
        a.push(self.port.to_string());
        a.push("--time".into());
        a.push(self.duration_s.to_string());
        a.push("--interval".into());
        a.push(format!("{}", self.interval_s));
        if self.parallel > 1 {
            a.push("--parallel".into());
            a.push(self.parallel.to_string());
        }
        if self.protocol == Protocol::Udp {
            a.push("--udp".into());
        }
        match self.direction {
            Direction::Upload => {}
            Direction::Download => a.push("--reverse".into()),
            Direction::Bidir => a.push("--bidir".into()),
        }
        if let Some(b) = blank_to_none(&self.bitrate) {
            a.push("--bitrate".into());
            a.push(b.to_string());
        }
        if let Some(addr) = blank_to_none(&self.bind_address) {
            a.push("--bind".into());
            a.push(addr.to_string());
        }
        if let Some(dev) = blank_to_none(&self.bind_device) {
            a.push("--bind-dev".into());
            a.push(dev.to_string());
        }
        if let Some(o) = self.omit_s.filter(|o| *o > 0) {
            a.push("--omit".into());
            a.push(o.to_string());
        }
        if caps.connect_timeout {
            a.push("--connect-timeout".into());
            a.push(self.connect_timeout_ms.unwrap_or(5000).to_string());
        }
        if caps.json_stream {
            a.push("--json-stream".into());
        } else {
            a.push("--json".into());
        }
        a.push("--forceflush".into());
        a
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps() -> IperfCapabilities {
        IperfCapabilities {
            path: "/usr/bin/iperf3".into(),
            version: "3.22".into(),
            json_stream: true,
            bidir: true,
            bind_dev: true,
            connect_timeout: true,
        }
    }

    fn base() -> IperfConfig {
        IperfConfig {
            host: "10.20.40.1".into(),
            port: 5201,
            protocol: Protocol::Tcp,
            duration_s: 10,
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

    #[test]
    fn hosts() {
        for ok in [
            "10.0.0.1",
            "::1",
            "fe80::1%eth0",
            "iperf.example.org",
            "lab-fw",
            "srv_1.lab",
        ] {
            assert!(is_valid_host(ok), "{ok}");
        }
        for bad in [
            "",
            "-c",
            "--version",
            "a b",
            "host;rm -rf /",
            "$(id)",
            "a..b",
            "-1.2.3.4",
            "x".repeat(300).as_str(),
        ] {
            assert!(!is_valid_host(bad), "{bad}");
        }
    }

    #[test]
    fn bitrates() {
        for ok in ["0", "100M", "1G", "1.5G", "500k", "100M/10", "1000000"] {
            assert!(is_valid_bitrate(ok), "{ok}");
        }
        for bad in ["", "-1", "fast", "10X", "1G/", "1G/0", "--udp"] {
            assert!(!is_valid_bitrate(bad), "{bad}");
        }
    }

    #[test]
    fn ifnames() {
        assert!(is_valid_ifname("enp4s0f4u1"));
        assert!(is_valid_ifname("bond0.100"));
        assert!(!is_valid_ifname("a/b"));
        assert!(!is_valid_ifname("this-name-is-too-long"));
        assert!(!is_valid_ifname("-x"));
    }

    #[test]
    fn validation_ranges() {
        assert!(base().validate().is_ok());
        let mut c = base();
        c.parallel = 0;
        assert!(c.validate().is_err());
        c = base();
        c.interval_s = 0.0;
        assert!(c.validate().is_err());
        c = base();
        c.duration_s = 0;
        assert!(c.validate().is_err());
        c = base();
        c.bind_address = Some("eth0".into());
        assert!(c.validate().is_err());
        c = base();
        c.bind_address = Some("  ".into());
        assert!(c.validate().is_ok(), "blank optional fields are ignored");
    }

    #[test]
    fn args_tcp_upload_parallel() {
        let a = base().to_args(&caps());
        assert_eq!(
            a,
            [
                "--client",
                "10.20.40.1",
                "--port",
                "5201",
                "--time",
                "10",
                "--interval",
                "1",
                "--parallel",
                "4",
                "--connect-timeout",
                "5000",
                "--json-stream",
                "--forceflush"
            ]
        );
    }

    #[test]
    fn args_udp_reverse_bound() {
        let mut c = base();
        c.protocol = Protocol::Udp;
        c.direction = Direction::Download;
        c.parallel = 1;
        c.bitrate = Some("200M".into());
        c.bind_address = Some("10.20.40.5".into());
        c.bind_device = Some("bond0".into());
        c.interval_s = 0.5;
        let a = c.to_args(&caps()).join(" ");
        assert!(a.contains("--udp"));
        assert!(a.contains("--reverse"));
        assert!(a.contains("--bitrate 200M"));
        assert!(a.contains("--bind 10.20.40.5"));
        assert!(a.contains("--bind-dev bond0"));
        assert!(a.contains("--interval 0.5"));
        assert!(!a.contains("--parallel"));
    }

    #[test]
    fn legacy_iperf_falls_back_to_json() {
        let mut k = caps();
        k.json_stream = false;
        k.connect_timeout = false;
        let a = base().to_args(&k);
        assert!(a.contains(&"--json".to_string()));
        assert!(!a.contains(&"--json-stream".to_string()));
        assert!(!a.contains(&"--connect-timeout".to_string()));
    }

    #[test]
    fn unsupported_options_rejected() {
        let mut k = caps();
        k.bidir = false;
        k.bind_dev = false;
        let mut c = base();
        c.direction = Direction::Bidir;
        assert!(c.check_supported(&k).is_err());
        c.direction = Direction::Upload;
        c.bind_device = Some("eth0".into());
        assert!(c.check_supported(&k).is_err());
    }
}
