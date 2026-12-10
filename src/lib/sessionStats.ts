/** Aggregate statistics over a recorded session, used by the viewer and comparison. */
import type { MonitorSample, SessionData } from "./types";
import { shareMembers } from "./distribution";

export interface MemberStat {
  name: string;
  avgTxBps: number | null;
  avgRxBps: number | null;
  peakTxBps: number | null;
  txShare: number | null;
  rxShare: number | null;
  txBytes: number;
  rxBytes: number;
}

/** The window to analyse: the iPerf3 test if present, else the whole session. */
export function analysisWindow(s: SessionData): [number, number] {
  const ip = s.iperf;
  if (ip && ip.intervals.length) return [ip.intervals[0].tStart, ip.intervals[ip.intervals.length - 1].tEnd];
  if (ip) return [ip.tStarted, ip.tFinished ?? s.endedAt ?? Infinity];
  return [s.startedAt, s.endedAt ?? Infinity];
}

export function samplesIn(samples: MonitorSample[], [a, b]: [number, number]): MonitorSample[] {
  // A sample at t covers (t - elapsed, t]; include those whose end lies within the window.
  return samples.filter((x) => x.t > a && x.t <= b + 500);
}

export function memberStats(s: SessionData, window = analysisWindow(s)): { members: string[]; excluded: string[]; stats: MemberStat[] } {
  const meta = new Map(s.interfaceMeta.map((i) => [i.name, i]));
  const { members, excludedMasters } = shareMembers(s.interfaces, meta);
  const win = samplesIn(s.samples, window);
  const stats = members.map((name) => {
    let tx = 0, rx = 0, n = 0, peak: number | null = null, txB = 0, rxB = 0;
    for (const smp of win) {
      const i = smp.ifaces.find((f) => f.name === name);
      if (!i || i.txBps == null || i.rxBps == null) continue;
      tx += i.txBps;
      rx += i.rxBps;
      n++;
      txB += (i.txBps / 8) * smp.elapsedS;
      rxB += (i.rxBps / 8) * smp.elapsedS;
      peak = peak == null ? i.txBps : Math.max(peak, i.txBps);
    }
    return { name, avgTxBps: n ? tx / n : null, avgRxBps: n ? rx / n : null, peakTxBps: peak, txShare: null as number | null, rxShare: null as number | null, txBytes: txB, rxBytes: rxB };
  });
  const totTx = stats.reduce((a, x) => a + x.txBytes, 0);
  const totRx = stats.reduce((a, x) => a + x.rxBytes, 0);
  for (const x of stats) {
    x.txShare = totTx > 0 ? (x.txBytes / totTx) * 100 : null;
    x.rxShare = totRx > 0 ? (x.rxBytes / totRx) * 100 : null;
  }
  return { members, excluded: excludedMasters, stats };
}
