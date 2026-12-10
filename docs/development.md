# Development

## Prerequisites

| | Fedora | Ubuntu / Debian |
|---|---|---|
| Tauri system libraries | `sudo dnf install webkit2gtk4.1-devel gtk3-devel libsoup3-devel librsvg2-devel libappindicator-gtk3-devel openssl-devel` | `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev build-essential` |
| Rust ≥ 1.80 | `sudo dnf install rust cargo clippy rustfmt` | install with [rustup](https://rustup.rs) |
| Node.js ≥ 20 | `sudo dnf install nodejs` | `sudo apt install nodejs npm` |
| iperf3 | `sudo dnf install iperf3` | `sudo apt install iperf3` |

```bash
npm install
npm run tauri dev        # app with hot reload
```

## Layout

```
src/                      React frontend
  components/ui/          shadcn/ui components (new-york style, radix-ui)
  components/charts/      ECharts wrapper, option builders, export
  features/<page>/        one folder per page
  lib/                    types (mirror of Rust), api (IPC), units, distribution, reconcile, sessionStats
  lib/mock.ts             DEVELOPMENT-ONLY mock backend
  store/app.ts            application state
src-tauri/src/            Rust backend (see architecture.md)
src-tauri/tests/fixtures/ real iperf3 JSON and /proc/net/bonding captures
src-tauri/examples/       session_export CLI
e2e/workflow.mjs          end-to-end test against the real app
examples/                 example session exports
```

## Mock UI mode (development only)

```bash
npm run dev:mock         # http://localhost:1420 in a normal browser
```

The mock backend generates synthetic interfaces and traffic so you can work on the UI without
Tauri or network traffic. It is loaded only when Vite runs in dev mode **and**
`VITE_ZUMI_MOCK=1`. Production builds compile that branch away, and no mock code ships. While it is
active, the sidebar shows a *MOCK DATA* banner.

## Tests

```bash
cd src-tauri && cargo test          # 59 tests
npm test                            # frontend unit tests (vitest)
cd src-tauri && cargo clippy --all-targets
npm run typecheck
```

What the Rust tests cover:
- **Discovery** of every interface kind on a fake sysfs tree, including `bonding_masters` not
  being listed as an interface.
- **`/proc/net/dev` parsing**, counter deltas, elapsed-time scaling, reset and recreation detection,
  and counters near u64 max.
- **Bonding parsing** against real captures (802.3ad unprivileged and privileged, active-backup).
- **iperf3 parsing** against real captures: TCP, UDP, bidir, reverse, refused, legacy `-J`, and
  malformed lines.
- **Config validation** and argv construction, including argument-injection attempts.
- **Process lifecycle against a real iperf3 server on loopback**: completes; connection refused is
  reported; stop leaves no orphan process; a concurrent start is rejected.
- **Recording**, SQLite save/load/update/delete, CSV export and policy-change detection.

The frontend tests cover unit conversion, distribution shares (including the double-count guard),
session statistics and payload/interface reconciliation.

### End-to-end test (real app, real counters, real iperf3)

`e2e/workflow.mjs` drives the built application through Tauri's WebDriver support. It starts a
loopback iperf3 server and an isolated data directory, selects `lo`, runs a 4-stream test, and
checks:
- the baseline was measured
- traffic appeared on `lo`
- the test completed
- the reconciliation is shown
- the session was saved with a background measurement
- TX and RX shares are both shown

```bash
cargo install tauri-driver --locked
# WebKitWebDriver: Fedora ships it in webkit2gtk4.1; Ubuntu: sudo apt install webkit2gtk-driver
npm run tauri build -- --debug --no-bundle
npm i --no-save webdriverio
GDK_BACKEND=x11 npm run e2e          # ZUMI_E2E_SHOTS=/some/dir saves screenshots
```

## Regenerating example exports

```bash
cd src-tauri
cargo run --example session_export -- ../examples/<session>.json ../examples/<session>
```
