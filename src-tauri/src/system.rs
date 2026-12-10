//! Host and dependency detection, with install guidance. Nothing is
//! installed automatically.

use serde::Serialize;
use std::fs;
use std::path::Path;

use crate::iperf::caps::{self, IperfCapabilities};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyStatus {
    pub name: String,
    pub found: bool,
    pub version: Option<String>,
    pub detail: Option<String>,
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    pub app_version: String,
    pub hostname: Option<String>,
    pub kernel: Option<String>,
    pub distro: Option<String>,
    pub distro_id: Option<String>,
    pub uid: u32,
    pub iperf3: Option<IperfCapabilities>,
    pub dependencies: Vec<DependencyStatus>,
    pub notes: Vec<String>,
}

fn read_trim(p: &str) -> Option<String> {
    fs::read_to_string(p)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn hostname() -> Option<String> {
    read_trim("/proc/sys/kernel/hostname")
}

pub fn kernel() -> Option<String> {
    read_trim("/proc/sys/kernel/osrelease")
}

/// Parse `/etc/os-release` into (ID, ID_LIKE, PRETTY_NAME).
pub fn parse_os_release(text: &str) -> (Option<String>, Option<String>, Option<String>) {
    let get = |k: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(&format!("{k}=")))
            .map(|v| v.trim().trim_matches('"').to_string())
    };
    (get("ID"), get("ID_LIKE"), get("PRETTY_NAME"))
}

pub fn install_hint(id: Option<&str>, id_like: Option<&str>, pkg: &str) -> String {
    let all = format!("{} {}", id.unwrap_or(""), id_like.unwrap_or(""));
    let has = |k: &str| all.split_whitespace().any(|w| w == k);
    if has("fedora") || has("rhel") || has("centos") {
        format!("sudo dnf install {pkg}")
    } else if has("ubuntu") || has("debian") {
        format!("sudo apt install {pkg}")
    } else if has("arch") {
        format!("sudo pacman -S {pkg}")
    } else if has("opensuse") || has("suse") {
        format!("sudo zypper install {pkg}")
    } else if has("alpine") {
        format!("sudo apk add {pkg}")
    } else {
        format!("Install the '{pkg}' package with your distribution's package manager.")
    }
}

pub fn status() -> (SystemStatus, Option<IperfCapabilities>) {
    let os = fs::read_to_string("/etc/os-release").unwrap_or_default();
    let (id, id_like, pretty) = parse_os_release(&os);
    let mut deps = Vec::new();
    let mut notes = Vec::new();

    let iperf = caps::detect();
    let caps_ok = iperf.as_ref().ok().cloned();
    deps.push(match &iperf {
        Ok(c) => {
            let mut missing = Vec::new();
            if !c.json_stream {
                missing.push("live JSON streaming (needs 3.17+; final results only)");
            }
            if !c.bidir {
                missing.push("--bidir");
            }
            if !c.bind_dev {
                missing.push("--bind-dev");
            }
            DependencyStatus {
                name: "iperf3".into(),
                found: true,
                version: Some(c.version.clone()),
                detail: Some(if missing.is_empty() {
                    format!("{} · all features available", c.path)
                } else {
                    format!("{} · unavailable: {}", c.path, missing.join(", "))
                }),
                install_hint: None,
            }
        }
        Err(e) => DependencyStatus {
            name: "iperf3".into(),
            found: false,
            version: None,
            detail: Some(e.clone()),
            install_hint: Some(install_hint(id.as_deref(), id_like.as_deref(), "iperf3")),
        },
    });

    let proc_ok = fs::read_to_string(crate::net::stats::PROC_NET_DEV).is_ok();
    deps.push(DependencyStatus {
        name: "/proc/net/dev".into(),
        found: proc_ok,
        version: None,
        detail: Some(if proc_ok {
            "kernel interface counters readable".into()
        } else {
            "not readable; monitoring unavailable".into()
        }),
        install_hint: None,
    });
    let sys_ok = Path::new(crate::net::discovery::SYSFS_NET).is_dir();
    deps.push(DependencyStatus {
        name: "/sys/class/net".into(),
        found: sys_ok,
        version: None,
        detail: Some(if sys_ok {
            "interface metadata readable".into()
        } else {
            "sysfs not mounted".into()
        }),
        install_hint: None,
    });
    let bonding = Path::new(crate::net::bonding::PROC_BONDING).is_dir();
    deps.push(DependencyStatus {
        name: "bonding driver".into(),
        found: bonding,
        version: None,
        detail: Some(if bonding {
            "/proc/net/bonding present".into()
        } else {
            "no bonds configured (module not loaded)".into()
        }),
        install_hint: None,
    });

    // SAFETY: getuid never fails.
    let uid = unsafe { libc::getuid() };
    if uid == 0 {
        notes.push("Running as root is not required. Zumi reads statistics and runs iperf3 as an ordinary user.".into());
    } else if bonding {
        notes.push("Some 802.3ad details (actor/partner LACPDU state, active aggregator) are only exposed by the kernel to processes with CAP_NET_ADMIN.".into());
    }

    let st = SystemStatus {
        app_version: env!("CARGO_PKG_VERSION").into(),
        hostname: hostname(),
        kernel: kernel(),
        distro: pretty,
        distro_id: id,
        uid,
        iperf3: caps_ok.clone(),
        dependencies: deps,
        notes,
    };
    (st, caps_ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_release_and_hints() {
        let (id, like, pretty) = parse_os_release(
            "NAME=\"Ubuntu\"\nID=ubuntu\nID_LIKE=debian\nPRETTY_NAME=\"Ubuntu 24.04 LTS\"\n",
        );
        assert_eq!(id.as_deref(), Some("ubuntu"));
        assert_eq!(pretty.as_deref(), Some("Ubuntu 24.04 LTS"));
        assert_eq!(
            install_hint(id.as_deref(), like.as_deref(), "iperf3"),
            "sudo apt install iperf3"
        );
        assert_eq!(
            install_hint(Some("fedora"), None, "iperf3"),
            "sudo dnf install iperf3"
        );
        assert_eq!(
            install_hint(Some("linuxmint"), Some("ubuntu debian"), "iperf3"),
            "sudo apt install iperf3"
        );
        assert!(install_hint(Some("gentoo"), None, "iperf3").contains("package manager"));
    }
}
