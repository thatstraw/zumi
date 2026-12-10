//! Interface discovery from `/sys/class/net`.
//!
//! All reads are rooted at a configurable directory so the parser can be
//! exercised against fixture trees in tests. Nothing here hard-codes an
//! interface name; every interface comes from the directory listing.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::addrs::IfAddrs;

pub const SYSFS_NET: &str = "/sys/class/net";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterfaceKind {
    Loopback,
    Ethernet,
    Wireless,
    Bond,
    Bridge,
    Vlan,
    Tun,
    Tap,
    Veth,
    Virtual,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InterfaceInfo {
    pub name: String,
    pub ifindex: Option<u32>,
    /// Kernel operstate: up, down, dormant, lowerlayerdown, unknown, ...
    pub oper_state: String,
    pub carrier: Option<bool>,
    pub kind: InterfaceKind,
    pub is_physical: bool,
    pub mac: Option<String>,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    /// Link speed in Mb/s. `None` when the driver does not report it
    /// (wireless, virtual, or link down).
    pub speed_mbps: Option<u64>,
    pub duplex: Option<String>,
    pub mtu: Option<u32>,
    pub driver: Option<String>,
    /// Upper device this interface is enslaved to (bond or bridge).
    pub master: Option<String>,
    /// `true` when `master` is a bonding device.
    pub is_bond_member: bool,
    /// Members, when this interface is a bond.
    pub bond_members: Vec<String>,
    /// Ports, when this interface is a bridge.
    pub bridge_ports: Vec<String>,
}

fn read_trim(p: &Path) -> Option<String> {
    fs::read_to_string(p).ok().map(|s| s.trim().to_string())
}

fn read_num<T: std::str::FromStr>(p: &Path) -> Option<T> {
    read_trim(p)?.parse().ok()
}

fn link_basename(p: &Path) -> Option<String> {
    fs::read_link(p)
        .ok()
        .and_then(|t| t.file_name().map(|n| n.to_string_lossy().into_owned()))
}

fn uevent_devtype(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join("uevent")).ok()?;
    text.lines()
        .find_map(|l| l.strip_prefix("DEVTYPE=").map(|v| v.trim().to_string()))
}

/// Determine whether the interface is backed by real hardware. A `device`
/// link exists for PCI/USB/SDIO NICs and is absent for purely virtual ones.
fn has_hw_device(dir: &Path) -> bool {
    match fs::read_link(dir.join("device")) {
        Ok(target) => !target.to_string_lossy().contains("/virtual/"),
        Err(_) => dir.join("device").is_dir(),
    }
}

pub fn classify(dir: &Path) -> InterfaceKind {
    let arp_type: Option<u32> = read_num(&dir.join("type"));
    if arp_type == Some(772) {
        return InterfaceKind::Loopback;
    }
    if dir.join("bonding").is_dir() {
        return InterfaceKind::Bond;
    }
    if dir.join("bridge").is_dir() {
        return InterfaceKind::Bridge;
    }
    if dir.join("wireless").is_dir() || dir.join("phy80211").exists() {
        return InterfaceKind::Wireless;
    }
    match uevent_devtype(dir).as_deref() {
        Some("vlan") => return InterfaceKind::Vlan,
        Some("wlan") => return InterfaceKind::Wireless,
        Some("bond") => return InterfaceKind::Bond,
        Some("bridge") => return InterfaceKind::Bridge,
        _ => {}
    }
    if let Some(flags) = read_trim(&dir.join("tun_flags")) {
        let v = u32::from_str_radix(flags.trim_start_matches("0x"), 16).unwrap_or(0);
        // IFF_TAP = 0x0002
        return if v & 0x0002 != 0 {
            InterfaceKind::Tap
        } else {
            InterfaceKind::Tun
        };
    }
    if arp_type == Some(65534) {
        // ARPHRD_NONE: tun, wireguard and similar point-to-point devices.
        return InterfaceKind::Tun;
    }
    if has_hw_device(dir) {
        return InterfaceKind::Ethernet;
    }
    if link_basename(&dir.join("device/driver")).as_deref() == Some("veth") {
        return InterfaceKind::Veth;
    }
    // A veth's iflink is its peer's ifindex. The peer either lives in another
    // namespace (no local interface has that index) or points straight back
    // at us. macvlan/ipvlan also have iflink != ifindex, but their iflink is
    // a local parent whose own iflink is itself, so they stay `Virtual`.
    let ifindex: Option<u32> = read_num(&dir.join("ifindex"));
    let iflink: Option<u32> = read_num(&dir.join("iflink"));
    if let (Some(me), Some(link)) = (ifindex, iflink) {
        if me != link && link != 0 {
            let root = dir.parent().unwrap_or(Path::new(SYSFS_NET));
            let peer = list_names(root)
                .into_iter()
                .find(|n| read_num::<u32>(&root.join(n).join("ifindex")) == Some(link));
            match peer {
                None => return InterfaceKind::Veth,
                Some(ref p) if read_num::<u32>(&root.join(p).join("iflink")) == Some(me) => {
                    return InterfaceKind::Veth
                }
                _ => {}
            }
        }
    }
    InterfaceKind::Virtual
}

/// List interface names present under `root`, sorted for stable display.
pub fn list_names(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                // Interfaces are directories (symlinks to directories in real
                // sysfs). Plain files such as `bonding_masters` are not devices.
                .filter(|e| e.path().is_dir())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort_by_cached_key(|n| natural_key(n));
    names
}

/// Sort key that keeps `eth2` before `eth10` and loopback last.
fn natural_key(s: &str) -> (bool, Vec<(String, u64)>) {
    let mut parts = Vec::new();
    let mut text = String::new();
    let mut num = String::new();
    for c in s.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            if !num.is_empty() {
                parts.push((std::mem::take(&mut text), num.parse().unwrap_or(0)));
                num.clear();
            }
            text.push(c);
        }
    }
    parts.push((text, num.parse().unwrap_or(0)));
    (s == "lo", parts)
}

pub fn read_interface(root: &Path, name: &str, addrs: &IfAddrs) -> Option<InterfaceInfo> {
    let dir: PathBuf = root.join(name);
    if !dir.exists() {
        return None;
    }
    let kind = classify(&dir);
    let master = link_basename(&dir.join("master"));
    let is_bond_member = dir.join("bonding_slave").is_dir()
        || master
            .as_ref()
            .map(|m| root.join(m).join("bonding").is_dir())
            .unwrap_or(false);
    let bond_members = if kind == InterfaceKind::Bond {
        read_trim(&dir.join("bonding/slaves"))
            .map(|s| s.split_whitespace().map(String::from).collect())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let bridge_ports = if kind == InterfaceKind::Bridge {
        list_names(&dir.join("brif"))
    } else {
        Vec::new()
    };
    // `speed` returns EINVAL when the link is down and -1 when unknown.
    let speed_mbps = read_trim(&dir.join("speed"))
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|v| *v > 0 && *v < 10_000_000)
        .map(|v| v as u64);
    let duplex = read_trim(&dir.join("duplex")).filter(|d| d != "unknown");
    let mac = read_trim(&dir.join("address")).filter(|m| !m.is_empty());
    let (ipv4, ipv6) = addrs.get(name).cloned().unwrap_or_default();

    Some(InterfaceInfo {
        name: name.to_string(),
        ifindex: read_num(&dir.join("ifindex")),
        oper_state: read_trim(&dir.join("operstate")).unwrap_or_else(|| "unknown".into()),
        carrier: read_num::<u8>(&dir.join("carrier")).map(|c| c == 1),
        is_physical: matches!(kind, InterfaceKind::Ethernet | InterfaceKind::Wireless)
            && has_hw_device(&dir),
        kind,
        mac,
        ipv4,
        ipv6,
        speed_mbps,
        duplex,
        mtu: read_num(&dir.join("mtu")),
        driver: link_basename(&dir.join("device/driver")),
        master,
        is_bond_member,
        bond_members,
        bridge_ports,
    })
}

pub fn discover(root: &Path, addrs: &IfAddrs) -> Vec<InterfaceInfo> {
    list_names(root)
        .iter()
        .filter_map(|n| read_interface(root, n, addrs))
        .collect()
}

/// Discover using the live system.
pub fn discover_system() -> Vec<InterfaceInfo> {
    let addrs = super::addrs::collect().unwrap_or_default();
    discover(Path::new(SYSFS_NET), &addrs)
}

/// A cheap fingerprint of the interface set, used by the watcher to detect
/// additions, removals, renames and state changes without a full rescan.
pub fn fingerprint(root: &Path) -> String {
    let mut out = String::new();
    for n in list_names(root) {
        let dir = root.join(&n);
        out.push_str(&n);
        out.push(':');
        out.push_str(&read_trim(&dir.join("ifindex")).unwrap_or_default());
        out.push(':');
        out.push_str(&read_trim(&dir.join("operstate")).unwrap_or_default());
        out.push(':');
        out.push_str(&link_basename(&dir.join("master")).unwrap_or_default());
        out.push(';');
    }
    out
}

/// Map ifname -> ifindex for a quick lookup during sampling.
pub fn ifindex_of(root: &Path, name: &str) -> Option<u32> {
    read_num(&root.join(name).join("ifindex"))
}

pub fn speed_of(root: &Path, name: &str) -> Option<u64> {
    read_trim(&root.join(name).join("speed"))
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|v| *v > 0 && *v < 10_000_000)
        .map(|v| v as u64)
}

pub fn operstate_of(root: &Path, name: &str) -> Option<String> {
    read_trim(&root.join(name).join("operstate"))
}

#[allow(dead_code)]
pub fn by_name(list: &[InterfaceInfo]) -> HashMap<&str, &InterfaceInfo> {
    list.iter().map(|i| (i.name.as_str(), i)).collect()
}

#[cfg(test)]
pub(crate) mod testutil {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    /// Build a fake sysfs interface directory.
    pub fn mk_iface(root: &Path, name: &str, files: &[(&str, &str)]) {
        let dir = root.join(name);
        fs::create_dir_all(&dir).unwrap();
        for (f, v) in files {
            let p = dir.join(f);
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(p, format!("{v}\n")).unwrap();
        }
    }

    pub fn mk_link(root: &Path, name: &str, link: &str, target: &str) {
        let p = root.join(name).join(link);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        symlink(target, p).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::testutil::*;
    use super::*;
    use std::fs;

    fn fixture() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let r = t.path();
        // devices dir that physical NIC `device` links point into
        fs::create_dir_all(r.join("_devices/pci0000:00/0000:02:00.0")).unwrap();
        fs::create_dir_all(r.join("_devices/usb1/1-4")).unwrap();

        mk_iface(
            r,
            "lo",
            &[
                ("type", "772"),
                ("ifindex", "1"),
                ("iflink", "1"),
                ("operstate", "unknown"),
                ("mtu", "65536"),
                ("address", "00:00:00:00:00:00"),
            ],
        );
        mk_iface(
            r,
            "enp2s0",
            &[
                ("type", "1"),
                ("ifindex", "2"),
                ("iflink", "2"),
                ("operstate", "up"),
                ("carrier", "1"),
                ("mtu", "1500"),
                ("speed", "1000"),
                ("duplex", "full"),
                ("address", "02:00:5e:00:00:01"),
                ("bonding_slave/state", "active"),
            ],
        );
        mk_link(r, "enp2s0", "device", "../_devices/pci0000:00/0000:02:00.0");
        mk_link(r, "enp2s0", "master", "../bond0");
        mk_iface(
            r,
            "enp4s0f4u1",
            &[
                ("type", "1"),
                ("ifindex", "3"),
                ("iflink", "3"),
                ("operstate", "down"),
                ("carrier", "0"),
                ("mtu", "1500"),
                ("speed", "-1"),
                ("duplex", "unknown"),
                ("bonding_slave/state", "backup"),
            ],
        );
        mk_link(r, "enp4s0f4u1", "device", "../_devices/usb1/1-4");
        mk_link(r, "enp4s0f4u1", "master", "../bond0");
        mk_iface(
            r,
            "bond0",
            &[
                ("type", "1"),
                ("ifindex", "13"),
                ("iflink", "13"),
                ("operstate", "up"),
                ("mtu", "1500"),
                ("speed", "1000"),
                ("bonding/slaves", "enp2s0 enp4s0f4u1"),
                ("bonding/mode", "802.3ad 4"),
            ],
        );
        mk_iface(
            r,
            "br0",
            &[
                ("type", "1"),
                ("ifindex", "20"),
                ("iflink", "20"),
                ("operstate", "up"),
                ("bridge/stp_state", "0"),
            ],
        );
        fs::create_dir_all(r.join("br0/brif/tap0")).unwrap();
        mk_iface(
            r,
            "tap0",
            &[
                ("type", "1"),
                ("ifindex", "21"),
                ("iflink", "21"),
                ("operstate", "up"),
                ("tun_flags", "0x1002"),
            ],
        );
        mk_link(r, "tap0", "master", "../br0");
        mk_iface(
            r,
            "vlan10",
            &[
                ("type", "1"),
                ("ifindex", "22"),
                ("iflink", "13"),
                ("operstate", "up"),
                ("uevent", "DEVTYPE=vlan\nINTERFACE=vlan10"),
            ],
        );
        mk_iface(
            r,
            "wlan0",
            &[
                ("type", "1"),
                ("ifindex", "5"),
                ("iflink", "5"),
                ("operstate", "dormant"),
                ("wireless/.keep", ""),
            ],
        );
        mk_link(r, "wlan0", "device", "../_devices/pci0000:00/0000:02:00.0");
        fs::write(r.join("bonding_masters"), "bond0\n").unwrap();
        mk_iface(
            r,
            "veth1a",
            &[
                ("type", "1"),
                ("ifindex", "30"),
                ("iflink", "31"),
                ("operstate", "up"),
            ],
        );
        t
    }

    fn info(list: &[InterfaceInfo], n: &str) -> InterfaceInfo {
        list.iter().find(|i| i.name == n).cloned().unwrap()
    }

    #[test]
    fn discovers_all_without_hardcoded_names() {
        let t = fixture();
        let mut addrs = IfAddrs::new();
        addrs.insert("bond0".into(), (vec!["10.20.40.5/24".into()], vec![]));
        let root = t.path();
        // `_devices` is a fixture helper, not an interface; filter it the same
        // way the real /sys/class/net would never contain it.
        let list: Vec<_> = discover(root, &addrs)
            .into_iter()
            .filter(|i| !i.name.starts_with('_'))
            .collect();
        let names: Vec<_> = list.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "bond0",
                "br0",
                "enp2s0",
                "enp4s0f4u1",
                "tap0",
                "veth1a",
                "vlan10",
                "wlan0",
                "lo"
            ]
        );

        let lo = info(&list, "lo");
        assert_eq!(lo.kind, InterfaceKind::Loopback);
        assert!(!lo.is_physical);

        let e = info(&list, "enp2s0");
        assert_eq!(e.kind, InterfaceKind::Ethernet);
        assert!(e.is_physical);
        assert_eq!(e.speed_mbps, Some(1000));
        assert_eq!(e.duplex.as_deref(), Some("full"));
        assert_eq!(e.master.as_deref(), Some("bond0"));
        assert!(e.is_bond_member);
        assert_eq!(e.mtu, Some(1500));

        let usb = info(&list, "enp4s0f4u1");
        assert_eq!(usb.speed_mbps, None, "speed -1 must map to None");
        assert_eq!(usb.duplex, None);
        assert_eq!(usb.carrier, Some(false));
        assert_eq!(usb.oper_state, "down");

        let b = info(&list, "bond0");
        assert_eq!(b.kind, InterfaceKind::Bond);
        assert!(!b.is_physical);
        assert_eq!(b.bond_members, ["enp2s0", "enp4s0f4u1"]);
        assert_eq!(b.ipv4, ["10.20.40.5/24"]);

        let br = info(&list, "br0");
        assert_eq!(br.kind, InterfaceKind::Bridge);
        assert_eq!(br.bridge_ports, ["tap0"]);

        let tap = info(&list, "tap0");
        assert_eq!(tap.kind, InterfaceKind::Tap);
        assert_eq!(tap.master.as_deref(), Some("br0"));
        assert!(!tap.is_bond_member);

        assert_eq!(info(&list, "vlan10").kind, InterfaceKind::Vlan);
        assert_eq!(info(&list, "wlan0").kind, InterfaceKind::Wireless);
        assert!(info(&list, "wlan0").is_physical);
        assert_eq!(info(&list, "veth1a").kind, InterfaceKind::Veth);
    }

    #[test]
    fn fingerprint_changes_on_state_change_and_removal() {
        let t = fixture();
        let a = fingerprint(t.path());
        fs::write(t.path().join("enp2s0/operstate"), "down\n").unwrap();
        let b = fingerprint(t.path());
        assert_ne!(a, b);
        fs::remove_dir_all(t.path().join("veth1a")).unwrap();
        assert_ne!(b, fingerprint(t.path()));
    }

    #[test]
    fn missing_interface_returns_none() {
        let t = fixture();
        assert!(read_interface(t.path(), "nope0", &IfAddrs::new()).is_none());
    }
}
