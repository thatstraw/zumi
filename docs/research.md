# Reference study: Kula and LinkGauge

Before writing Zumi, two open-source projects were reviewed as references. Neither project's source
code was copied into Zumi. Both were read for ideas. The implementation is original.

| Project   | Repository                              | License   | How Zumi uses it               |
|-----------|-----------------------------------------|-----------|--------------------------------|
| Kula      | https://github.com/c0m4r/kula           | AGPL-3.0  | Visual and UX reference only   |
| LinkGauge | https://github.com/KISSMonX/LinkGauge   | MIT       | Architecture reference only    |

## What Zumi learns from Kula (design)

Kula is a Go server-monitoring tool with a vanilla-JS + Chart.js dashboard. Ideas worth adopting:

- **A KPI strip above the charts.** A row of compact tiles holds the headline numbers, and the charts
  below give the detail. Zumi does the same with one tile per monitored interface (state, RX, TX, and
  a utilisation bar) plus a test status tile.
- **Chart cards with a monospace summary in the header.** Kula's card header reads "CPU Usage
  `usr:0.5% sys:1.0%`". The current numbers sit next to the title, so you can read the value without
  hovering. Zumi's chart headers show the current aggregate rate in the same way.
- **A time-range pill row** (1m / 5m / 15m …) and a live/paused indicator in the top bar.
- **Restrained palette.** A deep navy-slate background (`#0a0e17`), cards one step lighter, thin
  low-alpha borders, and saturated accent colours that appear only on data series. Light mode is
  a cool slate-50 with white cards. Zumi uses a similar tonal structure with its own colour tokens.
  Its accent is teal/cyan ("signal") instead of Kula's blue.
- **Inter for UI text, a monospace font for every number**, so digits keep their width while values
  change every second.
- **Legend in the top-right of the plot, a muted grid, timestamp tooltips.** The data has the
  emphasis and the chart frame stays in the background.
- Lots of data stays readable because every card follows the same pattern:
  title → summary → plot.

What Zumi does differently: Kula is a broad, passive host monitor that shows a fixed set of metrics
in a two-column grid. Zumi has one subject, interface traffic during an active test. Its layout
gives the most space to a TX/RX timeline that shares one time axis with the iPerf3 timeline. It
adds a traffic-distribution panel and a test control rail on the right. Kula has no equivalent of
either.

## What Zumi learns from LinkGauge (technical)

LinkGauge is a Tauri 2 + Vue 3 iperf3-style tester. Ideas worth adopting:

- **The frontend triggers work and the backend owns it.** The UI sends a small set of `invoke`
  commands, and Rust runs the test, aggregates results, and pushes typed events (`test-event`)
  back. Zumi uses the same split (`monitor://sample`, `iperf://event`, `interfaces://changed`).
- **A separate validation module** that runs before any process starts (`validation.rs`).
- **Per-session cancellation and completion signals**, with a fixed cleanup order. Completion is
  signalled only after the session is removed from the map, so "stop" never sees a stale state.
  Zumi's runner follows the same rule: the state is set to `Idle` before the final event is
  emitted.
- **Cleanup on app exit.** LinkGauge tracks child PIDs and kills them on exit.
- **A queue/summary/report layout**, which shows that users want final results to stay visible
  after a run ends.

### In-process engine (riperf3) vs. the system `iperf3` binary

LinkGauge runs tests on a vendored, locally patched `riperf3`, a Rust re-implementation of the
iperf3 wire protocol. Zumi manages the standard `iperf3` executable instead:

| Criterion           | In-process riperf3                                         | System iperf3 (Zumi)                                         |
|---------------------|------------------------------------------------------------|--------------------------------------------------------------|
| Interoperability    | Re-implementation. Edge cases can differ from ESnet iperf3 | The reference implementation that every server already runs  |
| Results credibility | Numbers come from a different engine                       | Identical to running `iperf3` by hand, so lab reports are comparable |
| Maintenance         | Vendored fork plus a local patch to keep rebasing          | No engine code to maintain. Distro security updates apply    |
| Live data           | Typed callback                                             | `--json-stream` (3.17+), a structured line-delimited format  |
| Packaging           | Self-contained                                             | Needs the `iperf3` package (in Fedora and Ubuntu repos)      |
| Lifecycle risk      | No child processes                                         | Needs careful process handling (solved below)                |

The original workflow behind Zumi was "run `iperf3`, watch `sar`." Reproducing exactly what
`iperf3` does, including its bind/`--bind-dev` semantics and server compatibility, matters more
than having no dependencies. Zumi spawns `iperf3` with these safeguards:

- no shell: arguments are built from a validated, typed config
- a new process group, so the whole group gets the stop signal
- `PR_SET_PDEATHSIG`, so the child dies even if Zumi crashes
- SIGINT first so that iperf3 still emits its final JSON summary, then SIGKILL after a grace period
- capabilities found by reading `iperf3 --help` (`--json-stream`, `--bidir`, `--bind-dev`), with
  a `-J` fallback for older versions

LinkGauge kills processes by running `kill -9` through `Command`. Zumi signals the process group
directly through `libc` and never runs a helper process for cleanup.

## Where Zumi differs from both

- **Its defining feature is correlation:** kernel interface counters (`/proc/net/dev`, `/sys/class/net`)
  sampled on a monotonic clock and plotted on the same time axis as the iPerf3 interval reports.
  The test start and end are marked on every chart. Neither reference does this.
- **Traffic distribution** across bond members, computed from measured counters. Each member's
  share of the observed traffic is kept separate from link capacity, and a bond master is never
  summed together with its own members.
- **Bonding introspection** (`/proc/net/bonding/*`, `/sys/class/net/*/bonding/*`), read-only.
- **Recorded sessions in SQLite with side-by-side comparison**, for example `layer2` vs. `layer3+4`.
- **Linux-only by design.** No cross-platform abstraction layers.

## Licensing considerations

- **Kula is AGPL-3.0.** Copying its code, CSS, or assets would bring AGPL obligations into Zumi.
  Only general design principles (layout patterns, information hierarchy) were taken, and those are
  not copyrightable expression. No Kula files, styles, or icons are included.
- **LinkGauge is MIT,** and its vendored riperf3 is MIT OR Apache-2.0. Reusing its code would be
  allowed with attribution. Zumi does not need any of it: no LinkGauge or riperf3 source is included,
  and no attribution notice is needed.
- **Zumi is released under the MIT license.** All runtime dependencies use permissive licenses
  (MIT, Apache-2.0, ISC, or BSD). ECharts is Apache-2.0. `iperf3` (BSD-3-Clause) is invoked as a
  separate program and is not linked.
