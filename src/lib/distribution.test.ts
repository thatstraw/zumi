import { describe, expect, it } from "vitest";
import { balanceScore, computeDistribution, shareMembers } from "./distribution";
import type { IfaceSample, InterfaceInfo } from "./types";

function info(name: string, extra: Partial<InterfaceInfo> = {}): InterfaceInfo {
  return {
    name, ifindex: 1, oper_state: "up", carrier: true, kind: "ethernet", is_physical: true, mac: null, ipv4: [], ipv6: [],
    speed_mbps: 1000, duplex: "full", mtu: 1500, driver: null, master: null, is_bond_member: false, bond_members: [], bridge_ports: [],
    ...extra,
  };
}
function sample(name: string, tx: number | null, rx: number | null = 0, present = true): IfaceSample {
  return {
    name, present, operState: "up", speedMbps: 1000, rxBps: rx, txBps: tx, rxPps: 0, txPps: 0, rxUtil: null, txUtil: null,
    rxErrors: 0, txErrors: 0, rxDropped: 0, txDropped: 0, counters: null, reset: false,
  };
}

const meta = new Map<string, InterfaceInfo>([
  ["bond0", info("bond0", { kind: "bond", is_physical: false, bond_members: ["enp2s0", "enp4s0f4u1"], speed_mbps: 2000 })],
  ["enp2s0", info("enp2s0", { master: "bond0", is_bond_member: true })],
  ["enp4s0f4u1", info("enp4s0f4u1", { master: "bond0", is_bond_member: true })],
  ["wlan0", info("wlan0", { kind: "wireless", speed_mbps: null })],
]);

describe("traffic distribution", () => {
  it("computes shares from measured rates", () => {
    const d = computeDistribution([sample("enp2s0", 750e6), sample("enp4s0f4u1", 250e6)], ["enp2s0", "enp4s0f4u1"], meta, "tx");
    expect(d.totalBps).toBe(1e9);
    expect(d.rows.map((r) => r.share)).toEqual([75, 25]);
    expect(d.rows[0].utilisation).toBe(75);
    expect(d.aggregateCapacityBps).toBe(2e9);
  });

  it("never double-counts a bond master together with its members", () => {
    const sel = ["bond0", "enp2s0", "enp4s0f4u1"];
    expect(shareMembers(sel, meta)).toEqual({ members: ["enp2s0", "enp4s0f4u1"], excludedMasters: ["bond0"] });
    const d = computeDistribution([sample("bond0", 1e9), sample("enp2s0", 1e9), sample("enp4s0f4u1", 0)], sel, meta, "tx");
    expect(d.totalBps).toBe(1e9);
    expect(d.rows.find((r) => r.name === "enp2s0")?.share).toBe(100);
  });

  it("keeps a bond master when none of its members are selected", () => {
    expect(shareMembers(["bond0", "wlan0"], meta).members).toEqual(["bond0", "wlan0"]);
  });

  it("handles idle links, missing data and unknown capacity", () => {
    const idle = computeDistribution([sample("enp2s0", 0), sample("enp4s0f4u1", 0)], ["enp2s0", "enp4s0f4u1"], meta, "tx");
    expect(idle.rows.every((r) => r.share === null)).toBe(true);
    const gone = computeDistribution([sample("enp2s0", 5e8), sample("enp4s0f4u1", null, null, false)], ["enp2s0", "enp4s0f4u1"], meta, "tx");
    expect(gone.rows[0].share).toBe(100);
    expect(gone.rows[1].share).toBeNull();
    const wl = computeDistribution([{ ...sample("wlan0", 1e6), speedMbps: null }], ["wlan0"], meta, "rx");
    expect(wl.aggregateCapacityBps).toBeNull();
  });

  it("balance score", () => {
    expect(balanceScore([50, 50])).toBeCloseTo(100);
    expect(balanceScore([100, 0])).toBeCloseTo(0);
    expect(balanceScore([75, 25])!).toBeGreaterThan(70);
    expect(balanceScore([100])).toBeNull();
  });
});
