# Packaging

Zumi uses the Tauri bundler. One build produces all three Linux formats:

```bash
npm install
npm run tauri build
```

| Format | Output | Notes |
|---|---|---|
| RPM | `src-tauri/target/release/bundle/rpm/Zumi-0.1.0-1.x86_64.rpm` | `Requires: iperf3` plus the WebKitGTK libraries detected by the bundler |
| DEB | `src-tauri/target/release/bundle/deb/Zumi_0.1.0_amd64.deb` | `Depends: iperf3` plus the WebKitGTK libraries |
| AppImage | `src-tauri/target/release/bundle/appimage/Zumi_0.1.0_amd64.AppImage` | Bundles WebKitGTK. Needs FUSE 2 on the host (`fuse-libs` / `libfuse2`). iperf3 must still be installed on the host. |

To build only one format: `npm run tauri build -- --bundles rpm` (or `deb`, `appimage`).

## Build hosts

Build packages on the **oldest** distribution you want to support. The packages link against that
system's glibc and WebKitGTK:

- **RPM** for Fedora: build on the oldest supported Fedora release.
- **DEB** for Ubuntu 22.04 and newer: build on Ubuntu 22.04, which provides `libwebkit2gtk-4.1-dev`.
- **AppImage**: build on the oldest target as well (Ubuntu 22.04 is a good baseline).

A container per target keeps this reproducible. For example:

```bash
podman run --rm -v "$PWD":/src:Z -w /src ubuntu:22.04 bash -c '
  apt-get update && apt-get install -y curl build-essential libwebkit2gtk-4.1-dev libgtk-3-dev \
    libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev file nodejs npm &&
  curl -sSf https://sh.rustup.rs | sh -s -- -y && . ~/.cargo/env &&
  npm ci && npm run tauri build -- --bundles deb,appimage'
```

Review any script before piping it to a shell. The rustup installer above runs inside a throwaway
container.

## What the packages install

- `/usr/bin/zumi` (the binary)
- `/usr/share/applications/Zumi.desktop` (Tauri category `Utility`)
- icons under `/usr/share/icons/hicolor/`

The packages install no services, setuid binaries or capabilities. Zumi stores its data in
`$XDG_DATA_HOME/io.github.zumi.Zumi/zumi.db` (usually `~/.local/share/...`).

## Optional: LACPDU details without running as root

The kernel shows some 802.3ad details only to processes with `CAP_NET_ADMIN`. An administrator who
wants them can grant that capability to the binary:

```bash
sudo setcap cap_net_admin+ep /usr/bin/zumi
```

This is optional, and the packages do not do it. `CAP_NET_ADMIN` is a broad capability. Grant it
only if those extra details are worth it on that machine.

## Verified

On Fedora 45 (x86_64, December 2026):
- **Build:** all three formats built (RPM 4.7 MiB, DEB 4.7 MiB, AppImage 103 MiB).
- **RPM:** `Requires` checked: `iperf3`, `libwebkit2gtk-4.1.so.0`, `libgtk-3.so.0`.
- **DEB:** control checked: `Depends: iperf3, libwebkit2gtk-4.1-0, libgtk-3-0`.
- **Release binary and AppImage:** both launched and opened their main window. The full workflow was
  exercised on the debug build: unit tests, the E2E suite, and live tests over an 802.3ad bond.

Not yet verified:
- installing the RPM with `dnf` (the package was inspected but not installed)
- installing and running the DEB on Ubuntu
- running the AppImage on other distributions
