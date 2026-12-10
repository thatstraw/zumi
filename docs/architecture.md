# Architecture

Zumi is a Tauri 2 desktop application. The Rust backend owns all I/O: kernel statistics, the
iperf3 child process, recording and storage. The React frontend only renders and sends commands.
Data crosses the boundary as typed commands (frontend → backend) and events (backend → frontend).

```
┌──────────────────────────── Frontend (React + TypeScript, WebKitGTK) ────────────────────────────┐
│  pages: Dashboard · Interfaces · iPerf3 Tests · Sessions · Settings                               │
│  store (zustand): bounded sample buffer · test view · markers · prefs                            │
│  lib: units · distribution · reconcile · sessionStats   charts: option builders (ECharts)        │
└───────────────▲───────────────────────────────────────────────────────┬──────────────────────────┘
                │ events                                                │ invoke (typed commands)
                │ monitor://sample  iperf://event  interfaces://changed │ monitor_start, test_start,
                │ recording://state session://saved monitor://state     │ sessions_list, export_* …
┌───────────────┴───────────────────────── Backend (Rust) ──────────────▼──────────────────────────┐
│ lib.rs        command layer; wires services together; combined "start test" flow; shutdown      │
│ clock.rs      shared monotonic timeline (Instant anchored once to Unix ms)                       │
│ monitor.rs    sampler thread → /proc/net/dev each tick → rates → ring buffer → sink              │
│ net/          discovery (sysfs) · stats (parse, deltas, resets) · bonding (/proc/net/bonding)    │
│               · addrs (getifaddrs)                                                                │
│ iperf/        caps (probe --help) · config (validate → argv) · parse (json-stream / -J)          │
│               · runner (process group, PDEATHSIG, SIGINT→SIGKILL, watchdog)                       │
│ session/      Recorder (in-memory) · store (SQLite) · export (CSV)                                │
│ system.rs     dependency detection and install hints                                              │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
        │ reads                          │ spawns (no shell)                 │ writes
   /sys/class/net, /proc/net/dev,     iperf3 client                     $XDG_DATA_HOME/
   /proc/net/bonding                                                     io.github.zumi.Zumi/zumi.db
```

## Timing model

All timestamps come from `clock.rs`. The clock reads `Instant` once at startup and anchors it to
Unix milliseconds. After that, every timestamp is derived from `Instant`, so it is monotonic and
unaffected by NTP steps, but still readable as wall-clock time.

- **Interface samples.** The sampler reads `/proc/net/dev` once per tick and records the `Instant`
  of the read. Rates are counter delta ÷ *measured* elapsed time, so a late tick never inflates a
  rate. Ticks are scheduled against absolute deadlines and do not drift. A sample at time `t`
  describes `(t − elapsed, t]`, and charts plot it at the midpoint of that interval.
- **iPerf3 intervals.** With `--json-stream`, iperf3 writes an interval report the moment the
  interval closes. Zumi timestamps the line on arrival as `t_end`, and sets
  `t_start = t_end − seconds`. With the `-J` fallback, intervals arrive all at once at the end and
  are anchored so the last interval ends when the process exits.
- **Markers.** The test start (process spawned) and test end (process reaped) use the same clock.

This keeps the interface and test timelines aligned without trying to synchronise clocks between
processes.

## The combined "start test" flow (`test_start`)

1. Validate the configuration and check that the installed iperf3 supports the requested options.
2. Make sure the selected interfaces are being monitored. If monitoring had no recent history for
   them, sample a **baseline** of 3 samples (at most 5 s) first, so background traffic is measured.
3. Start a **recording**, unless one is already running. It copies up to 10 s of pre-roll from the
   ring buffer and snapshots interface metadata and bonding state.
4. **Spawn iperf3.** Events go to the recorder first, then to the UI.
5. When the test finishes, wait a short post-roll, then finish the recording. Bonding state is read
   again at this point so a hash-policy change during the test is detected. Save to SQLite and emit
   `session://saved`.

## Process lifecycle (iperf3)

- `iperf3` is resolved on `PATH` and executed directly (`execve`). There is no shell.
- Arguments come from a validated `IperfConfig`. Every user-supplied value is checked so it cannot
  start with `-` and be read as an extra option.
- The child runs in its own process group with `PR_SET_PDEATHSIG(SIGKILL)`. If Zumi crashes, the
  kernel kills the test.
- **Stop** sends SIGINT to the group, so iperf3 still prints its final summary, and escalates to
  SIGKILL after 3 s. A watchdog stops tests that overrun `duration + omit + 20 s`.
- The active-test slot is cleared *before* the final event is emitted, so a new test can start as
  soon as the UI sees `finished`.
- On application exit, a running test is interrupted and killed, and an active recording is saved.
- Errors are classified as connection refused, unreachable, timeout, DNS, server busy, bind,
  permission, connection lost or unsupported option. The UI shows a hint for each class.

## Distribution and reconciliation

- `distribution.ts` computes shares from measured rates. Selected bond and bridge masters are
  removed from the share set when any of their members are also selected, so traffic is never
  counted twice.
- `sessionStats.ts` gives byte-weighted shares over the test window.
- `reconcile.ts` compares iPerf3 payload with the bytes measured on the members over the same
  window. The background is measured in the 10 s before the test.

## Storage

A session is stored as one JSON document (`SessionData`) in a SQLite BLOB, with a summary row used
for listing. Session export uses the same JSON. New fields use `serde(default)`, so sessions saved
by older versions still load. Server profiles and settings live in the same database.

## Security notes

- The webview never supplies file paths. Exports open the native save dialog from Rust, and Rust
  writes the file. PNG and SVG payloads are checked for their signature and size.
- Tauri capabilities are limited to `core:default`. The dialog plugin is used only from Rust.
- The CSP allows only the bundled assets and Tauri IPC.
- The editor resolves an active NetworkManager profile from a discovered interface. The backend
  limits changes to supported profile fields and lets NetworkManager validate and authorize them.
  It reactivates the profile after saving and attempts to restore the previous settings if activation
  fails.

## Why the system iperf3 instead of an in-process engine

See [research.md](research.md). In short: interoperability with real iperf3 servers, including
appliances like the FortiGate `diagnose traffictest` server, and results that match running
`iperf3` by hand. These matter more than avoiding a runtime dependency.
