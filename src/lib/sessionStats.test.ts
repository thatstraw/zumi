import { describe, expect, it } from "vitest";
import { memberStats, analysisWindow } from "./sessionStats";
import type { IfaceSample, SessionData } from "./types";

const s = (name: string, tx: number): IfaceSample => ({
  name, present: true, operState: "up", speedMbps: 1000, rxBps: 0, txBps: tx, rxPps: 0, txPps: 0, rxUtil: 0, txUtil: 0,
  rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0, counters: null, reset: false,
});

function session(): SessionData {
  const samples = [0, 1, 2, 3, 4].map((k) => ({
    t: 1000 * (k + 1), elapsedS: 1, seq: k,
    ifaces: k === 0 || k === 4 ? [s("a", 0), s("b", 0)] : [s("a", 600e6), s("b", 200e6)],
  }));
  return {
    formatVersion: 1, appVersion: "t", id: "x", label: "l", notes: "", hostname: null, kernel: null, startedAt: 0, endedAt: 5000, intervalMs: 1000,
    interfaces: ["a", "b"], interfaceMeta: [], bonds: [], samples, markers: [], truncated: false,
    iperf: { testId: "t", config: {} as never, command: [], version: "", streaming: true, startInfo: null, outcome: "completed", end: null, error: null, tStarted: 1000, tFinished: 4200,
      intervals: [1, 2, 3].map((k) => ({ tStart: 1000 * k, tEnd: 1000 * (k + 1), report: {} as never })) },
  };
}

describe("session stats", () => {
  it("uses the iPerf3 window and byte-weighted shares", () => {
    const d = session();
    expect(analysisWindow(d)).toEqual([1000, 4000]);
    const { stats } = memberStats(d);
    expect(stats[0].avgTxBps).toBe(600e6);
    expect(stats[0].txShare).toBeCloseTo(75);
    expect(stats[1].txShare).toBeCloseTo(25);
    expect(stats[0].peakTxBps).toBe(600e6);
  });
});
