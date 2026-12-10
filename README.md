# Zumi

**Zumi watches Linux network interfaces in real time and puts iPerf3 test results on the same timeline.**

Select interfaces, such as the physical members of an LACP bond, then start an iPerf3 test. The
traffic shows up on each interface as the test runs. Zumi shows how it is split across the links,
how much of what the interfaces carried was test payload, and which `xmit_hash_policy` was in effect.
Each run is recorded as a session, so you can compare `layer2` against `layer3+4` later.

It replaces the manual workflow of running `iperf3` in one terminal and `sar -n DEV 1` in another,
then lining up timestamps by hand.

![Dashboard during a test: kernel-measured interface throughput with the iPerf3 payload overlaid, timed start/end markers and the test window](docs/screenshots/dashboard-test.png)

## Features

- **Interface discovery** from `/sys/class/net`, with no hard-coded names. Zumi detects physical and
  virtual interfaces, bonds and their members, bridges and their ports, VLANs, tun/tap and veth
  devices. It shows state, MAC, addresses, speed, duplex, MTU and driver, and follows interfaces
  live as they are added, removed or unplugged.
- **Real-time monitoring** from kernel counters (`/proc/net/dev`):
  - RX and TX bits/s, packets/s, errors, drops and utilisation of the link speed
  - rates are computed from counter deltas over measured monotonic time
  - detects counter resets and interfaces that are recreated with the same name
- **Live charts** (Apache ECharts):
  - separate TX and RX charts, or one panel per interface
  - synchronised tooltips and zoom/pan across all charts
  - time windows from 30 s to 1 h
  - Mbps, Gbps, KB/s, MB/s or automatic units; automatic, link-speed or fixed Y scale
  - show or hide individual interfaces
- **iPerf3 integration**:
  - TCP or UDP; upload, download (`-R`) or bidirectional
  - parallel streams, bitrate, bind address and `--bind-dev`, report interval, omit period
  - saved server profiles
  - live per-interval and per-stream results through `--json-stream`, with a `-J` fallback for
    older iperf3
- **Correlation**, the core feature:
  - test start and end are marked on every chart with their time and duration
  - the test window is shaded and labelled
  - iPerf3's payload is drawn on the matching interface chart
  - a reconciliation table compares iPerf3 payload, interface bytes (headers, ACKs and other
    traffic) and the background measured before the test
- **Traffic distribution**: TX and RX shares per member, from measured bytes. A bond master is
  never counted together with its own members. The view distinguishes observed distribution from
  theoretical capacity.
- **Bonding panel**: mode, hash policy, MII, LACP rate, aggregator IDs, per-member state
  and churn. It also shows actor/partner LACPDU detail when the kernel exposes it.
- **Connection editor** for active NetworkManager profiles on discovered interfaces. Edit IPv4 and
  IPv6 settings, DNS, autoconnect, Ethernet or Wi-Fi MTU, and bond options where supported.
- **Sessions** are saved in SQLite: samples, metadata, bonding state at the start and end of the
  recording, iPerf3 configuration, intervals and results. You can label sessions, add notes, delete,
  import and compare them. A hash-policy change during a recording is flagged.
- **Export**: session JSON, interface CSV, iPerf3 interval CSV, and charts as PNG (2×) or SVG with
  titles, legends, units and time references.
- Dark and light themes.

![Comparing two recorded sessions: the hash policy in effect, TX and RX shares per member, and payload vs interface throughput](docs/screenshots/compare-bond.png)

## What the numbers mean

- **Interface throughput** counts every byte the kernel sees on an interface: Ethernet, IP and TCP
  headers, ACKs, retransmissions, and any unrelated traffic. It always reads a few percent higher
  than iPerf3, and the reconciliation table shows the difference.
- **iPerf3 throughput** is application payload (goodput).
- **Distribution shares** are byte-weighted over the test window, from the members' counters. They
  describe what happened, not what the links could carry. A bond's aggregate capacity is shared
  across *flows*. Each flow is hashed to one member, so one TCP connection never exceeds the speed
  of a single link.
- The **hash policy** shown on a session was read from the bonding driver when the recording
  started, and read again when it ended.

![A recorded upload over an 802.3ad bond with layer2 hashing: every byte on one member](docs/screenshots/session-bond-upload.png)

## Install

Zumi needs `iperf3` at run time. Distribution packages declare it as a dependency.

| Distribution  | Runtime                                                   |
|---------------|-----------------------------------------------------------|
| Fedora 40+    | `sudo dnf install iperf3 webkit2gtk4.1`                   |
| Ubuntu 22.04+ | `sudo apt install iperf3 libwebkit2gtk-4.1-0`             |

Install a package built as described in [docs/packaging.md](docs/packaging.md):

```bash
sudo dnf install ./Zumi-0.1.0-1.x86_64.rpm      # Fedora
sudo apt install ./Zumi_0.1.0_amd64.deb         # Ubuntu
./Zumi_0.1.0_amd64.AppImage                     # any distro with FUSE
```

**Privileges:** Zumi runs as an ordinary user. Reading interface statistics and running iperf3
clients need no root and no capabilities. The kernel shows some 802.3ad details (LACPDU actor and
partner state, active-aggregator info) only to processes with `CAP_NET_ADMIN`. Without it, Zumi
shows what an ordinary user can read and says so. `--bind-dev` works unprivileged on Linux 5.7+.

## Quick start (from source)

```bash
# Fedora
sudo dnf install webkit2gtk4.1-devel gtk3-devel libsoup3-devel librsvg2-devel \
                 libappindicator-gtk3-devel openssl-devel rust cargo nodejs iperf3
npm install
npm run tauri dev
```

On Ubuntu and other distributions, see [docs/development.md](docs/development.md).

## Typical workflow: comparing bond hash policies

1. **Interfaces**: open the bond panel and click **Monitor members**.
2. **Dashboard**: enter the iperf3 server, pick the protocol, direction and number of streams, then
   click **Start test**. Zumi samples a short baseline, starts iperf3 and records a session. The
   session label includes the hash policy, for example `layer2 · TCP upload ×4 → 10.20.40.1`.
3. In **Interfaces**, open **Edit connection** on the bond, set `xmit_hash_policy` to `layer3+4`,
   and choose **Save and reconnect**. Run the same test again after the link comes back up.
4. **Sessions**: tick both sessions and click **Compare**.

For other interfaces, click the interface row to find **Edit connection**. IP fields describe the
saved profile, while the interface table shows addresses currently assigned by the kernel.
Editing requires NetworkManager, `nmcli`, and authorization to modify the profile. Applying a change
can briefly interrupt traffic on that interface and its dependents.

## Documentation

- [Architecture](docs/architecture.md): components, data flow, timing model, process lifecycle
- [Development](docs/development.md): setup, mock UI mode, tests and the end-to-end suite
- [Packaging](docs/packaging.md): RPM, DEB and AppImage
- [Dependencies](docs/dependencies.md): runtime and build dependencies, with licenses
- [Reference study](docs/research.md): what was learned from Kula and LinkGauge
- [Example session exports](examples/)

## Status and limitations

- Tested on Fedora 45 (kernel 7.2, iperf3 3.22) with an 802.3ad bond of a PCIe NIC and a USB NIC
  against a FortiGate traffictest server. Ubuntu packages are built but have not yet been tested on
  Ubuntu.
- Linux only, by design.
- Up to 64 monitored interfaces. The live buffer holds 1 h of samples, and a recording holds 24 h at
  1 s.
- Interface changes are detected by polling sysfs once per second, not through netlink events.

## License

MIT. See [LICENSE](LICENSE). iperf3 (BSD-3-Clause) runs as a separate program and is not bundled.
