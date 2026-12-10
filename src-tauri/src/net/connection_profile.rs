//! Edit the active NetworkManager profile of a discovered Linux interface.
use std::{collections::BTreeMap, path::Path, process::Command, sync::Mutex};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

static APPLY: Mutex<()> = Mutex::new(());
type Options = BTreeMap<String, String>;

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub struct ConnectionProfile {
    uuid: String,
    options: Option<Options>,
    settings: Options,
}

fn nmcli(args: &[&str]) -> AppResult<String> {
    let output = Command::new("/usr/bin/nmcli")
        .args(["--wait", "30"])
        .args(args)
        .env("LC_ALL", "C")
        .output()
        .map_err(|e| AppError::Dependency(format!("Could not run NetworkManager's nmcli: {e}")))?;
    if !output.status.success() {
        return Err(AppError::Internal(format!(
            "NetworkManager: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn parse_options(raw: &str) -> AppResult<Options> {
    let mut options = Options::new();
    let mut previous = None::<String>;
    for item in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((key, value)) = item.split_once('=') {
            options.insert(key.to_owned(), value.to_owned());
            previous = Some(key.to_owned());
        } else if let Some(value) = previous.as_ref().and_then(|key| options.get_mut(key)) {
            // nmcli accepts space-separated IP targets when writing the dictionary.
            value.push(' ');
            value.push_str(item);
        } else {
            return Err(AppError::Internal(
                "Could not read the bond options.".into(),
            ));
        }
    }
    Ok(options)
}

const IP_FIELDS: [&str; 8] = [
    "ipv4.method",
    "ipv4.addresses",
    "ipv4.gateway",
    "ipv4.dns",
    "ipv6.method",
    "ipv6.addresses",
    "ipv6.gateway",
    "ipv6.dns",
];

pub fn read(ifname: &str) -> AppResult<ConnectionProfile> {
    if !crate::iperf::config::is_valid_ifname(ifname)
        || !Path::new("/sys/class/net").join(ifname).is_dir()
    {
        return Err(AppError::NotFound("The interface is unavailable.".into()));
    }
    let active = nmcli(&[
        "-t",
        "-e",
        "no",
        "-f",
        "UUID,TYPE,DEVICE",
        "connection",
        "show",
        "--active",
    ])?;
    let (uuid, kind) = active
        .lines()
        .find_map(|line| {
            let mut fields = line.splitn(3, ':');
            let (uuid, kind, device) = (fields.next()?, fields.next()?, fields.next()?);
            (device == ifname).then_some((uuid, kind))
        })
        .ok_or_else(|| {
            AppError::NotFound(format!("{ifname} has no active NetworkManager profile."))
        })?;

    let field = |name: &str| nmcli(&["-g", name, "-e", "no", "connection", "show", "uuid", uuid]);
    let port = field("connection.slave-type")?;
    let mut settings = Options::from([(
        "connection.autoconnect".into(),
        field("connection.autoconnect")?,
    )]);
    if port.is_empty() || port == "--" {
        for family in IP_FIELDS.chunks_exact(4) {
            let method = field(family[0])?;
            if method.is_empty() {
                continue;
            }
            settings.insert(family[0].into(), method);
            for &name in &family[1..] {
                settings.insert(name.into(), field(name)?);
            }
        }
    }
    if matches!(kind, "802-3-ethernet" | "802-11-wireless") {
        let name = format!("{kind}.mtu");
        settings.insert(name.clone(), field(&name)?.replace("auto", "0"));
    }
    let options = if kind == "bond" {
        Some(parse_options(&field("bond.options")?)?)
    } else {
        None
    };
    Ok(ConnectionProfile {
        uuid: uuid.to_owned(),
        options,
        settings,
    })
}

fn update(uuid: &str, settings: &Options, options: Option<&Options>) -> AppResult<String> {
    let mut args = vec![
        "connection".to_owned(),
        "modify".into(),
        "uuid".into(),
        uuid.into(),
    ];
    for (key, value) in settings {
        args.extend([key.clone(), value.clone()]);
    }
    if let Some(options) = options {
        let value = options
            .iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>()
            .join(",");
        args.extend(["bond.options".into(), value]);
    }
    nmcli(&args.iter().map(String::as_str).collect::<Vec<_>>())
}

pub fn apply(
    ifname: &str,
    original: ConnectionProfile,
    settings: Options,
    options: Option<Options>,
) -> AppResult<()> {
    let _guard = APPLY
        .try_lock()
        .map_err(|_| AppError::Busy("A connection change is already in progress.".into()))?;
    let current = read(ifname)?;
    if current != original {
        return Err(AppError::Validation(
            "The active profile changed. Reopen the editor to load its current settings.".into(),
        ));
    }
    if !settings.keys().eq(current.settings.keys())
        || options.is_some() != current.options.is_some()
        || settings
            .values()
            .any(|value| value.len() > 4096 || value.chars().any(char::is_control))
    {
        return Err(AppError::Validation(
            "The changes contain unsupported connection settings.".into(),
        ));
    }
    if let Some(options) = &options {
        validate_options(options)?;
    }
    let changes: Options = settings
        .into_iter()
        .filter(|(key, value)| current.settings.get(key) != Some(value))
        .collect();
    let previous: Options = changes
        .keys()
        .map(|key| (key.clone(), current.settings[key].clone()))
        .collect();
    let options_changed = current.options != options;
    if changes.is_empty() && !options_changed {
        return Ok(());
    }
    let uuid = &current.uuid;
    update(uuid, &changes, options.as_ref().filter(|_| options_changed))?;
    let activate = || nmcli(&["connection", "up", "uuid", uuid, "ifname", ifname]);
    if let Err(error) = activate() {
        let recovery = update(
            uuid,
            &previous,
            current.options.as_ref().filter(|_| options_changed),
        )
        .and_then(|_| activate());
        let status = match recovery {
            Ok(_) => "Restored and reactivated the previous profile.".to_owned(),
            Err(error) => format!("Could not restore and reactivate the previous profile: {error}"),
        };
        return Err(AppError::Internal(format!("{error}. {status}")));
    }
    Ok(())
}

fn validate_options(options: &Options) -> AppResult<()> {
    if !options.contains_key("mode")
        || options.len() > 64
        || options.iter().any(|(key, value)| {
            key.is_empty()
                || key.len() > 64
                || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                || value.is_empty()
                || value.len() > 1024
                || !value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b" .:+_-/".contains(&b))
        })
    {
        return Err(AppError::Validation("Supply a bonding mode and valid option names and values. Separate multiple IP targets with spaces.".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_multi_address_bond_options_without_losing_other_settings() {
        let options =
            parse_options("mode=active-backup,arp_ip_target=192.0.2.1,192.0.2.2,arp_interval=1000")
                .unwrap();
        assert_eq!(options["mode"], "active-backup");
        assert_eq!(options["arp_ip_target"], "192.0.2.1 192.0.2.2");
        assert_eq!(options["arp_interval"], "1000");
        validate_options(&options).unwrap();
    }
}
