/**
 * Test throughput vs interface throughput.
 *
 * iPerf3 reports *payload* (goodput). Interface counters measure every byte
 * on the wire: Ethernet/IP/TCP headers, ACKs, retransmissions, and any
 * unrelated traffic on the same links. This module puts the two side by side
 * over the test window and estimates the background from the samples just
 * before the test started.
 */
import type { Direction, IntervalReport, MonitorSample } from "./types";

export type FlowDir = "tx" | "rx";

export interface Reconciliation {
  dir: FlowDir;
  /** iPerf3 average payload rate over the test, bps */
  payloadBps: number;
  /** Interface-measured rate over the same window (sum of members), bps */
  wireBps: number | null;
  /** Average rate in the samples just before the test, bps (null if none recorded) */
  backgroundBps: number | null;
  /** (wire − payload) / payload, % */
  diffPct: number | null;
  /** (wire − background − payload) / payload, %: roughly protocol overhead */
  overheadPct: number | null;
}

interface Iv { tStart: number; tEnd: number; report: IntervalReport }

/** Which local direction carries iPerf3 payload, and which sum it is. */
export function payloadDirections(direction: Direction): { dir: FlowDir; pick: "sum" | "reverse" }[] {
  if (direction === "upload") return [{ dir: "tx", pick: "sum" }];
  if (direction === "download") return [{ dir: "rx", pick: "sum" }];
  return [
    { dir: "tx", pick: "sum" },
    { dir: "rx", pick: "reverse" },
  ];
}

function memberRate(s: MonitorSample, members: string[], dir: FlowDir): number | null {
  let tot = 0;
  let any = false;
  for (const m of members) {
    const i = s.ifaces.find((f) => f.name === m);
    const v = i?.present ? (dir === "tx" ? i.txBps : i.rxBps) : null;
    if (v != null) {
      tot += v;
      any = true;
    }
  }
  return any ? tot : null;
}

function weightedAvg(samples: MonitorSample[], members: string[], dir: FlowDir): number | null {
  let bits = 0;
  let secs = 0;
  for (const s of samples) {
    const r = memberRate(s, members, dir);
    if (r == null || s.elapsedS <= 0) continue;
    bits += r * s.elapsedS;
    secs += s.elapsedS;
  }
  return secs > 0 ? bits / secs : null;
}

export function reconcile(intervals: Iv[], samples: MonitorSample[], members: string[], direction: Direction, preSeconds = 10): Reconciliation[] {
  const ivs = intervals.filter((i) => !i.report.omitted);
  if (!ivs.length || !members.length) return [];
  const a = ivs[0].tStart;
  const b = ivs[ivs.length - 1].tEnd;
  // A sample at time t covers (t − elapsed, t]; keep samples fully inside the test window.
  const inside = samples.filter((s) => s.t - s.elapsedS * 1000 >= a - 250 && s.t <= b + 250);
  const before = samples.filter((s) => s.t <= a && s.t > a - preSeconds * 1000);
  return payloadDirections(direction).map(({ dir, pick }) => {
    const vals = ivs.map((i) => (pick === "sum" ? i.report.sum.bps : i.report.reverse?.bps ?? 0));
    const payload = vals.reduce((x, y) => x + y, 0) / vals.length;
    const wire = weightedAvg(inside, members, dir);
    const bg = weightedAvg(before, members, dir);
    return {
      dir,
      payloadBps: payload,
      wireBps: wire,
      backgroundBps: bg,
      diffPct: wire != null && payload > 0 ? ((wire - payload) / payload) * 100 : null,
      overheadPct: wire != null && payload > 0 ? ((wire - (bg ?? 0) - payload) / payload) * 100 : null,
    };
  });
}

/** Test windows derived from start/end markers: [start, end|null]. */
export function bandsFromMarkers(markers: { t: number; kind: string }[]): [number, number | null][] {
  const out: [number, number | null][] = [];
  let open: number | null = null;
  for (const m of [...markers].sort((x, y) => x.t - y.t)) {
    if (m.kind === "test_start") open = m.t;
    else if (m.kind === "test_end" && open != null) {
      out.push([open, m.t]);
      open = null;
    }
  }
  if (open != null) out.push([open, null]);
  return out;
}
