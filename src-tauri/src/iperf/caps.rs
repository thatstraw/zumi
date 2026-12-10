//! Locate the system iperf3 binary and detect what it supports.
//!
//! Support is probed from `iperf3 --help` instead of being inferred from the
//! version number, because distributions backport options.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IperfCapabilities {
    pub path: String,
    pub version: String,
    /// `--json-stream` (iperf3 >= 3.17): line-delimited live JSON.
    pub json_stream: bool,
    /// `--bidir` (>= 3.7)
    pub bidir: bool,
    /// `--bind-dev` (SO_BINDTODEVICE)
    pub bind_dev: bool,
    /// `--connect-timeout`
    pub connect_timeout: bool,
}

/// Find an executable on PATH without invoking a shell.
pub fn which(bin: &str) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .chain(
            ["/usr/bin", "/usr/local/bin", "/bin"]
                .iter()
                .map(PathBuf::from),
        )
        .map(|d| d.join(bin))
        .find(|p| {
            std::fs::metadata(p)
                .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                .unwrap_or(false)
        })
}

/// Extract "3.22" from "iperf 3.22 (cJSON 1.7.15)".
pub fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().find(|l| l.trim_start().starts_with("iperf"))?;
    let tok = line.split_whitespace().nth(1)?;
    let v: String = tok
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    (!v.is_empty()).then_some(v)
}

pub fn version_tuple(v: &str) -> (u32, u32, u32) {
    let mut it = v.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        it.next().unwrap_or(0),
        it.next().unwrap_or(0),
        it.next().unwrap_or(0),
    )
}

pub fn from_help(path: &Path, version: String, help: &str) -> IperfCapabilities {
    let has = |opt: &str| {
        help.split(|c: char| c.is_whitespace() || c == ',' || c == '=' || c == '[' || c == '<')
            .any(|t| t == opt)
    };
    let (maj, min, _) = version_tuple(&version);
    IperfCapabilities {
        path: path.to_string_lossy().into_owned(),
        json_stream: has("--json-stream"),
        bidir: has("--bidir") || (maj, min) >= (3, 7),
        bind_dev: has("--bind-dev"),
        connect_timeout: has("--connect-timeout"),
        version,
    }
}

fn run_capture(path: &Path, arg: &str) -> std::io::Result<String> {
    // Run synchronously with a hard timeout so a broken binary cannot hang startup.
    let mut child = Command::new(path)
        .arg(arg)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    loop {
        if child.try_wait()?.is_some() {
            break;
        }
        if std::time::Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "iperf3 did not respond",
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let out = child.wait_with_output()?;
    let mut s = String::from_utf8_lossy(&out.stdout).into_owned();
    s.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok(s)
}

pub fn detect() -> Result<IperfCapabilities, String> {
    let path = which("iperf3").ok_or_else(|| "iperf3 was not found on PATH.".to_string())?;
    let vtext =
        run_capture(&path, "--version").map_err(|e| format!("Could not run iperf3: {e}"))?;
    let version = parse_version(&vtext).unwrap_or_else(|| "unknown".into());
    let help = run_capture(&path, "--help").unwrap_or_default();
    Ok(from_help(&path, version, &help))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version() {
        assert_eq!(
            parse_version("iperf 3.22 (cJSON 1.7.15)\nLinux host 6.x").as_deref(),
            Some("3.22")
        );
        assert_eq!(parse_version("iperf 3.9\n").as_deref(), Some("3.9"));
        assert_eq!(
            parse_version("iperf 3.17.1+ (cJSON)").as_deref(),
            Some("3.17.1")
        );
        assert_eq!(parse_version("garbage"), None);
        assert!(version_tuple("3.17.1") > version_tuple("3.9"));
    }

    #[test]
    fn caps_modern() {
        let help = "  -J, --json                output in JSON format\n  --json-stream             output in line-delimited JSON format\n  --bidir                   run in bidirectional mode.\n  --bind-dev <dev>          bind\n  --connect-timeout #       timeout";
        let c = from_help(Path::new("/usr/bin/iperf3"), "3.22".into(), help);
        assert!(c.json_stream && c.bidir && c.bind_dev && c.connect_timeout);
    }

    #[test]
    fn caps_legacy() {
        let help =
            "  -J, --json                output in JSON format\n  --json-stream-full-output x\n";
        let c = from_help(Path::new("/usr/bin/iperf3"), "3.5".into(), help);
        assert!(
            !c.json_stream,
            "--json-stream-full-output must not match --json-stream"
        );
        assert!(!c.bidir);
        assert!(!c.bind_dev);
    }

    #[test]
    fn detects_installed_binary_if_present() {
        if which("iperf3").is_some() {
            let c = detect().unwrap();
            assert_ne!(c.version, "unknown");
        }
    }
}
