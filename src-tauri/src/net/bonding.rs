//! Read-only view of the Linux bonding driver.
//!
//! The primary source is `/proc/net/bonding/<bond>`. That file is a loose
//! `Key: value` format, and the kernel shows more detail (actor/partner
//! LACPDU state, active aggregator info) only to callers holding
//! CAP_NET_ADMIN. The parser therefore keeps every key/value it sees, in
//! order, while also extracting typed fields for the common ones. Some
//! fields are filled in from `/sys/class/net/<bond>/bonding/*` when they are
//! readable.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const PROC_BONDING: &str = "/proc/net/bonding";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KeyValue {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BondMember {
    pub name: String,
    pub mii_status: Option<String>,
    pub speed: Option<String>,
    pub duplex: Option<String>,
    pub link_failure_count: Option<u64>,
    pub permanent_hw_addr: Option<String>,
    pub aggregator_id: Option<String>,
    pub actor_churn_state: Option<String>,
    pub partner_churn_state: Option<String>,
    pub state: Option<String>,
    /// Everything else the kernel reported for this member, in order,
    /// including nested LACPDU detail sections when visible.
    pub details: Vec<KeyValue>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BondInfo {
    pub name: String,
    pub driver_version: Option<String>,
    pub mode: Option<String>,
    pub xmit_hash_policy: Option<String>,
    pub mii_status: Option<String>,
    pub mii_polling_ms: Option<u64>,
    pub up_delay_ms: Option<u64>,
    pub down_delay_ms: Option<u64>,
    pub currently_active_slave: Option<String>,
    pub lacp_active: Option<String>,
    pub lacp_rate: Option<String>,
    pub min_links: Option<String>,
    pub ad_select: Option<String>,
    pub active_aggregator_id: Option<String>,
    pub active_aggregator: Vec<KeyValue>,
    /// System-level 802.3ad info such as system MAC and priority, when visible.
    pub lacp_info: Vec<KeyValue>,
    pub general: Vec<KeyValue>,
    pub members: Vec<BondMember>,
    /// `true` when the kernel withheld privileged LACP detail.
    pub limited_detail: bool,
    pub source: String,
}

fn kv(line: &str) -> Option<(String, String)> {
    let (k, v) = line.split_once(':')?;
    let k = k.trim();
    if k.is_empty() {
        return None;
    }
    Some((k.to_string(), v.trim().to_string()))
}

fn num(v: &str) -> Option<u64> {
    v.split_whitespace().next()?.parse().ok()
}

#[derive(PartialEq)]
enum Section {
    General,
    Lacp,
    ActiveAgg,
    Member,
}

pub fn parse(name: &str, text: &str) -> BondInfo {
    let mut info = BondInfo {
        name: name.to_string(),
        source: format!("{PROC_BONDING}/{name}"),
        ..Default::default()
    };
    let mut section = Section::General;
    let mut member: Option<BondMember> = None;
    let mut sub_prefix = String::new();

    for raw in text.lines() {
        let line = raw.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("Ethernet Channel Bonding Driver:") {
            info.driver_version = Some(rest.trim().to_string());
            continue;
        }
        if line.trim() == "802.3ad info" {
            section = Section::Lacp;
            continue;
        }
        if line.trim_start().starts_with("Active Aggregator Info") {
            section = Section::ActiveAgg;
            continue;
        }
        if let Some(rest) = line.strip_prefix("Slave Interface:") {
            if let Some(m) = member.take() {
                info.members.push(m);
            }
            member = Some(BondMember {
                name: rest.trim().to_string(),
                ..Default::default()
            });
            section = Section::Member;
            sub_prefix.clear();
            continue;
        }
        // Member sub-headers such as "details actor lacp pdu:"
        if section == Section::Member && line.trim_end().ends_with(':') && !line.contains(": ") {
            sub_prefix = line.trim().trim_end_matches(':').to_string();
            continue;
        }
        let Some((k, v)) = kv(line) else { continue };
        let indented = raw.starts_with(char::is_whitespace);

        match section {
            Section::Member => {
                let m = member.as_mut().expect("member section implies member");
                if indented && !sub_prefix.is_empty() {
                    m.details.push(KeyValue {
                        key: format!("{sub_prefix} · {k}"),
                        value: v,
                    });
                    continue;
                }
                sub_prefix.clear();
                match k.as_str() {
                    "MII Status" => m.mii_status = Some(v),
                    "Speed" => m.speed = Some(v),
                    "Duplex" => m.duplex = Some(v),
                    "Link Failure Count" => m.link_failure_count = num(&v),
                    "Permanent HW addr" => m.permanent_hw_addr = Some(v),
                    "Aggregator ID" => m.aggregator_id = Some(v),
                    "Actor Churn State" => m.actor_churn_state = Some(v),
                    "Partner Churn State" => m.partner_churn_state = Some(v),
                    "State" => m.state = Some(v),
                    _ => m.details.push(KeyValue { key: k, value: v }),
                }
            }
            Section::ActiveAgg => {
                if k == "Aggregator ID" {
                    info.active_aggregator_id = Some(v.clone());
                }
                info.active_aggregator.push(KeyValue { key: k, value: v });
            }
            Section::Lacp => match k.as_str() {
                "LACP active" => info.lacp_active = Some(v),
                "LACP rate" => info.lacp_rate = Some(v),
                "Min links" => info.min_links = Some(v),
                "Aggregator selection policy (ad_select)" => info.ad_select = Some(v),
                _ => info.lacp_info.push(KeyValue { key: k, value: v }),
            },
            Section::General => match k.as_str() {
                "Bonding Mode" => info.mode = Some(v),
                "Transmit Hash Policy" => info.xmit_hash_policy = Some(v),
                "MII Status" => info.mii_status = Some(v),
                "MII Polling Interval (ms)" => info.mii_polling_ms = num(&v),
                "Up Delay (ms)" => info.up_delay_ms = num(&v),
                "Down Delay (ms)" => info.down_delay_ms = num(&v),
                "Currently Active Slave" => info.currently_active_slave = Some(v),
                _ => info.general.push(KeyValue { key: k, value: v }),
            },
        }
    }
    if let Some(m) = member.take() {
        info.members.push(m);
    }
    let is_8023ad = info
        .mode
        .as_deref()
        .map(|m| m.contains("802.3ad"))
        .unwrap_or(false);
    info.limited_detail = is_8023ad && info.active_aggregator.is_empty();
    info
}

/// Fill gaps from sysfs (readable values only; privileged ones are skipped).
fn enrich_from_sysfs(info: &mut BondInfo, sysfs_bond_dir: &Path) {
    let read = |f: &str| {
        fs::read_to_string(sysfs_bond_dir.join(f))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    if info.xmit_hash_policy.is_none() {
        info.xmit_hash_policy = read("xmit_hash_policy");
    }
    if info.mode.is_none() {
        info.mode = read("mode");
    }
    if info.active_aggregator_id.is_none() {
        info.active_aggregator_id = read("ad_aggregator");
    }
    for (f, label) in [
        ("ad_num_ports", "Number of ports"),
        ("ad_actor_key", "Actor Key"),
        ("ad_partner_key", "Partner Key"),
        ("ad_partner_mac", "Partner Mac Address"),
    ] {
        if let Some(v) = read(f) {
            if !info.active_aggregator.iter().any(|kv| kv.key == label) {
                info.active_aggregator.push(KeyValue {
                    key: label.into(),
                    value: v,
                });
            }
        }
    }
}

pub fn list_bonds() -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(PROC_BONDING)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

pub fn read_bond(name: &str) -> Option<BondInfo> {
    if name.contains('/') || name.starts_with('.') {
        return None;
    }
    let text = fs::read_to_string(Path::new(PROC_BONDING).join(name)).ok()?;
    let mut info = parse(name, &text);
    enrich_from_sysfs(
        &mut info,
        &Path::new(super::discovery::SYSFS_NET)
            .join(name)
            .join("bonding"),
    );
    Some(info)
}

pub fn read_all() -> Vec<BondInfo> {
    list_bonds().iter().filter_map(|b| read_bond(b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNPRIV: &str = include_str!("../../tests/fixtures/bonding/bond0-8023ad-unprivileged.txt");
    const PRIV: &str = include_str!("../../tests/fixtures/bonding/bond0-8023ad-privileged.txt");
    const AB: &str = include_str!("../../tests/fixtures/bonding/bond1-active-backup.txt");

    #[test]
    fn parses_unprivileged_8023ad() {
        let b = parse("bond0", UNPRIV);
        assert_eq!(
            b.mode.as_deref(),
            Some("IEEE 802.3ad Dynamic link aggregation")
        );
        assert_eq!(b.xmit_hash_policy.as_deref(), Some("layer2 (0)"));
        assert_eq!(b.mii_status.as_deref(), Some("up"));
        assert_eq!(b.mii_polling_ms, Some(100));
        assert_eq!(b.lacp_rate.as_deref(), Some("fast"));
        assert_eq!(b.lacp_active.as_deref(), Some("on"));
        assert_eq!(b.ad_select.as_deref(), Some("stable"));
        assert_eq!(b.members.len(), 1);
        let m = &b.members[0];
        assert_eq!(m.name, "enp2s0");
        assert_eq!(m.speed.as_deref(), Some("1000 Mbps"));
        assert_eq!(m.duplex.as_deref(), Some("full"));
        assert_eq!(m.aggregator_id.as_deref(), Some("1"));
        assert_eq!(m.link_failure_count, Some(0));
        assert!(b.limited_detail);
    }

    #[test]
    fn parses_privileged_8023ad_with_lacpdu_detail() {
        let b = parse("bond0", PRIV);
        assert_eq!(b.xmit_hash_policy.as_deref(), Some("layer3+4 (1)"));
        assert_eq!(b.active_aggregator_id.as_deref(), Some("2"));
        assert!(!b.limited_detail);
        assert!(b
            .active_aggregator
            .iter()
            .any(|kv| kv.key == "Partner Mac Address" && kv.value == "00:09:0f:09:00:12"));
        assert!(b.lacp_info.iter().any(|kv| kv.key == "System MAC address"));
        assert_eq!(b.members.len(), 2);
        let m1 = &b.members[1];
        assert_eq!(m1.name, "enp4s0f4u1");
        assert_eq!(m1.aggregator_id.as_deref(), Some("2"));
        assert!(m1
            .details
            .iter()
            .any(|kv| kv.key == "details actor lacp pdu · port state" && kv.value == "61"));
        assert!(m1
            .details
            .iter()
            .any(|kv| kv.key == "details partner lacp pdu · oper key" && kv.value == "15"));
    }

    #[test]
    fn parses_active_backup() {
        let b = parse("bond1", AB);
        assert_eq!(b.mode.as_deref(), Some("fault-tolerance (active-backup)"));
        assert_eq!(b.currently_active_slave.as_deref(), Some("eth1"));
        assert_eq!(
            b.members
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>(),
            ["eth1", "eth2"]
        );
        assert_eq!(b.members[1].mii_status.as_deref(), Some("down"));
        assert!(!b.limited_detail);
    }
}
