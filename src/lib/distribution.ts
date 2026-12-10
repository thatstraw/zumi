/**
 * Traffic-distribution maths.
 *
 * Shares are computed from *measured* rates only. When a bond master and its
 * own members are both selected, the master's traffic is the sum of its
 * members' traffic, so including both would double-count it. The master is
 * excluded from the share denominator in that case.
 */
import type { IfaceSample, InterfaceInfo } from "./types";

export type Dir = "tx" | "rx";

export interface ShareRow {
  name: string;
  bps: number | null;
  /** 0..100, null when not computable (no data or zero total). */
  share: number | null;
  /** Link capacity in bps when the driver reports it. Theoretical only. */
  capacityBps: number | null;
  /** fraction of this link's capacity in use, 0..100 */
  utilisation: number | null;
}

export interface Distribution {
  rows: ShareRow[];
  totalBps: number | null;
  /** Bond masters excluded because their members are also in the group. */
  excludedMasters: string[];
  /** Sum of member link capacities: what the group could carry in aggregate. */
  aggregateCapacityBps: number | null;
}

/** Decide which selected interfaces participate in the share calculation. */
export function shareMembers(selected: string[], meta: Map<string, InterfaceInfo>): { members: string[]; excludedMasters: string[] } {
  const excluded: string[] = [];
  const set = new Set(selected);
  for (const name of selected) {
    const info = meta.get(name);
    if (!info) continue;
    const children = info.kind === "bond" ? info.bond_members : info.kind === "bridge" ? info.bridge_ports : [];
    if (children.some((c) => set.has(c))) excluded.push(name);
  }
  // Also catch the reverse relationship via `master` of selected members.
  for (const name of selected) {
    const m = meta.get(name)?.master;
    if (m && set.has(m) && !excluded.includes(m)) excluded.push(m);
  }
  return { members: selected.filter((n) => !excluded.includes(n)), excludedMasters: excluded };
}

export function computeDistribution(
  ifaces: IfaceSample[],
  selected: string[],
  meta: Map<string, InterfaceInfo>,
  dir: Dir,
): Distribution {
  const { members, excludedMasters } = shareMembers(selected, meta);
  const byName = new Map(ifaces.map((i) => [i.name, i]));
  const rates = members.map((n) => {
    const s = byName.get(n);
    return s && s.present ? (dir === "tx" ? s.txBps : s.rxBps) : null;
  });
  const known = rates.filter((r): r is number => r != null);
  const total = known.length ? known.reduce((a, b) => a + b, 0) : null;
  let capSum = 0;
  let capKnown = true;
  const rows: ShareRow[] = members.map((name, i) => {
    const s = byName.get(name);
    const speed = s?.speedMbps ?? meta.get(name)?.speed_mbps ?? null;
    const cap = speed ? speed * 1e6 : null;
    if (cap == null) capKnown = false;
    else capSum += cap;
    const bps = rates[i];
    return {
      name,
      bps,
      share: bps != null && total != null && total > 0 ? (bps / total) * 100 : null,
      capacityBps: cap,
      utilisation: bps != null && cap ? (bps / cap) * 100 : null,
    };
  });
  return {
    rows,
    totalBps: total,
    excludedMasters,
    aggregateCapacityBps: capKnown && rows.length ? capSum : null,
  };
}

/**
 * Balance score: 100 when traffic is spread perfectly evenly across all
 * members, 0 when a single member carries everything. Based on normalised
 * Shannon entropy of the shares.
 */
export function balanceScore(shares: number[]): number | null {
  const s = shares.filter((x) => x > 0);
  const n = shares.length;
  if (n < 2) return null;
  const total = s.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const h = -s.reduce((acc, x) => {
    const p = x / total;
    return acc + p * Math.log(p);
  }, 0);
  return (h / Math.log(n)) * 100;
}
