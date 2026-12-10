# Example session exports

These files come from a real Zumi run recorded by the end-to-end test: an iperf3 client and server on
the same host, TCP upload, 4 streams, 12 s. The test traffic appears on `lo`. The two members of
`bond0` (802.3ad, `layer2`) were monitored too and stay idle, which shows what an idle link looks
like in the data.

Hostname, MAC addresses and IP addresses were replaced with documentation values
(RFC 5737 / RFC 3849 and locally administered MACs). All counters, rates and timings are as
measured.

| File | Contents |
|---|---|
| `session-loopback-tcp-4streams.json` | Full session, exactly as Zumi exports it. It can be imported with **Sessions → Import JSON**. |
| `session-loopback-tcp-4streams-interfaces.csv` | One row per interface per sample: timestamps, state, rates, utilisation, errors and drops, raw counters, reset flag |
| `session-loopback-tcp-4streams-iperf3.csv` | iPerf3 interval reports on the same timeline (`t_start_ms`/`t_end_ms` match the interface `timestamp_ms`) |

The CSV files were produced from the JSON with the app's own exporter:

```bash
cd src-tauri
cargo run --example session_export -- ../examples/session-loopback-tcp-4streams.json ../examples/session-loopback-tcp-4streams
```

Rates are in bits per second. `*_mbps` columns use 10⁶ bit/s. Empty cells mean the value was not
available. For example, the first sample of an interface has no rate yet, which is different from
a rate of zero.
