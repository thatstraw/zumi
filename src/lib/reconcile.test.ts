import { describe, expect, it } from "vitest";
import { bandsFromMarkers, payloadDirections, reconcile } from "./reconcile";
import type { IfaceSample, IntervalReport, MonitorSample } from "./types";

const f = (name: string, tx: number, rx: number): IfaceSample => ({
  name, present: true, operState: "up", speedMbps: 1000, rxBps: rx, txBps: tx, rxPps: 0, txPps: 0, rxUtil: 0, txUtil: 0,
  rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0, counters: null, reset: false,
});
const sample = (t: number, a: number, b: number, rx = 0): MonitorSample => ({ t, elapsedS: 1, seq: t, ifaces: [f("a", a, rx), f("b", b, rx), f("bond0", a + b, rx)] });
const iv = (k: number, bps: number, rev?: number) => ({
  tStart: 10_000 + k * 1000, tEnd: 11_000 + k * 1000,
  report: { sum: { bps } as IntervalReport["sum"], reverse: rev != null ? ({ bps: rev } as IntervalReport["sum"]) : null, omitted: false, streams: [] },
});

describe("test vs interface reconciliation", () => {
  // background 2 Mbps for 5 s, then 3 s of test at 100 Mbps payload with ~104 Mbps on the wire (+2 Mbps background)
  const samples = [
    ...[6, 7, 8, 9, 10].map((s) => sample(s * 1000, 2e6, 0)),
    ...[11, 12, 13].map((s) => sample(s * 1000, 80e6, 26e6)),
    sample(14_000, 2e6, 0),
  ];
  const intervals = [0, 1, 2].map((k) => iv(k, 100e6));

  it("separates payload, wire rate and background", () => {
    const [r] = reconcile(intervals, samples, ["a", "b"], "upload");
    expect(r.dir).toBe("tx");
    expect(r.payloadBps).toBe(100e6);
    expect(r.wireBps).toBeCloseTo(106e6);
    expect(r.backgroundBps).toBeCloseTo(2e6);
    expect(r.diffPct).toBeCloseTo(6);
    expect(r.overheadPct).toBeCloseTo(4);
  });

  it("maps directions, including bidir reverse", () => {
    expect(payloadDirections("download")).toEqual([{ dir: "rx", pick: "sum" }]);
    const bidir = reconcile([0, 1, 2].map((k) => iv(k, 50e6, 40e6)), samples, ["a", "b"], "bidir");
    expect(bidir.map((r) => [r.dir, r.payloadBps])).toEqual([["tx", 50e6], ["rx", 40e6]]);
  });

  it("returns nothing without intervals or members", () => {
    expect(reconcile([], samples, ["a"], "upload")).toEqual([]);
    expect(reconcile(intervals, samples, [], "upload")).toEqual([]);
  });

  it("builds test bands from markers", () => {
    expect(bandsFromMarkers([{ t: 5, kind: "test_end" }, { t: 1, kind: "test_start" }, { t: 9, kind: "test_start" }])).toEqual([[1, 5], [9, null]]);
  });
});
