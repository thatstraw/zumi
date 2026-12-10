# Dependencies

## Runtime (end users)

| Dependency | Why | Required |
|---|---|---|
| `iperf3` ≥ 3.0 | Runs the throughput tests. ≥ 3.17 adds live `--json-stream`. Older versions fall back to `-J` (results arrive at the end of the test; interface monitoring stays live). `--bidir` needs ≥ 3.7. | For tests. Monitoring works without it. |
| WebKitGTK 4.1, GTK 3 | Tauri's webview on Linux | Yes |
| Linux kernel with sysfs and procfs | `/sys/class/net`, `/proc/net/dev`, `/proc/net/bonding` | Yes |

Zumi checks these at startup (Settings → Dependencies) and shows the install command for your
distribution. It never installs packages itself.

## Rust crates

| Crate | Purpose | License |
|---|---|---|
| tauri 2, tauri-build | desktop shell, IPC | MIT / Apache-2.0 |
| tauri-plugin-dialog | native save/open dialogs (called from Rust only) | MIT / Apache-2.0 |
| tokio | async process supervision, timers | MIT |
| serde, serde_json | typed IPC, iperf3 JSON, session storage | MIT / Apache-2.0 |
| rusqlite (bundled SQLite) | sessions, profiles, settings | MIT |
| libc | getifaddrs, process groups, signals, prctl | MIT / Apache-2.0 |
| thiserror, uuid, log, base64 | errors, IDs, logging, PNG decoding | MIT / Apache-2.0 |
| tempfile (dev only) | test fixtures | MIT / Apache-2.0 |

## JavaScript packages

| Package | Purpose | License |
|---|---|---|
| react, react-dom | UI | MIT |
| @tauri-apps/api | IPC bindings | MIT / Apache-2.0 |
| radix-ui, class-variance-authority, clsx, tailwind-merge | shadcn/ui component foundation | MIT |
| tailwindcss, @tailwindcss/vite | styling | MIT |
| echarts | charts (tree-shaken: line chart, canvas and SVG renderers) | Apache-2.0 |
| lucide-react | icons | ISC |
| zustand | state store | MIT |
| @fontsource-variable/inter, jetbrains-mono | bundled fonts, no network fetch | OFL-1.1 |
| vite, typescript, vitest, @tauri-apps/cli (dev) | build and test | MIT / Apache-2.0 |
| webdriverio (installed only to run the E2E test) | end-to-end tests | MIT |
