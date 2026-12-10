/**
 * Throughput unit handling. Internally every rate is bits per second.
 * Decimal (SI) prefixes are used throughout, matching iperf3 and link
 * speeds: 1 Mbps = 10^6 bit/s, 1 MB/s = 10^6 byte/s.
 */

export type RateUnit = "auto" | "Mbps" | "Gbps" | "KB/s" | "MB/s";
export const RATE_UNITS: RateUnit[] = ["auto", "Mbps", "Gbps", "KB/s", "MB/s"];

interface UnitDef { label: string; divisor: number }
const DEFS: Record<Exclude<RateUnit, "auto">, UnitDef> = {
  Mbps: { label: "Mbps", divisor: 1e6 },
  Gbps: { label: "Gbps", divisor: 1e9 },
  "KB/s": { label: "KB/s", divisor: 8e3 },
  "MB/s": { label: "MB/s", divisor: 8e6 },
};

/** Pick a bit-rate unit for a magnitude (used by "auto"). */
export function autoUnit(bps: number): { label: string; divisor: number } {
  const a = Math.abs(bps);
  if (a >= 1e9) return { label: "Gbps", divisor: 1e9 };
  if (a >= 1e6) return { label: "Mbps", divisor: 1e6 };
  if (a >= 1e3) return { label: "Kbps", divisor: 1e3 };
  return { label: "bps", divisor: 1 };
}

export function resolveUnit(unit: RateUnit, referenceBps: number): { label: string; divisor: number } {
  return unit === "auto" ? autoUnit(referenceBps) : DEFS[unit];
}

export function convert(bps: number, unit: RateUnit, referenceBps = bps): number {
  return bps / resolveUnit(unit, referenceBps).divisor;
}

function digitsFor(v: number): number {
  const a = Math.abs(v);
  if (a === 0) return 0;
  if (a >= 100) return 0;
  if (a >= 10) return 1;
  return 2;
}

/** "941 Mbps", "1.87 Gbps", "117 MB/s", "—" for missing. */
export function formatRate(bps: number | null | undefined, unit: RateUnit = "auto"): string {
  if (bps == null || !Number.isFinite(bps)) return "—";
  const u = resolveUnit(unit, bps);
  const v = bps / u.divisor;
  return `${v.toFixed(digitsFor(v))} ${u.label}`;
}

/** Split for display: value and unit separately (big numbers in tiles). */
export function rateParts(bps: number | null | undefined, unit: RateUnit = "auto"): { value: string; unit: string } {
  if (bps == null || !Number.isFinite(bps)) return { value: "—", unit: "" };
  const u = resolveUnit(unit, bps);
  const v = bps / u.divisor;
  return { value: v.toFixed(digitsFor(v)), unit: u.label };
}

export function formatPps(pps: number | null | undefined): string {
  if (pps == null || !Number.isFinite(pps)) return "—";
  if (pps >= 1e6) return `${(pps / 1e6).toFixed(2)} Mpps`;
  if (pps >= 1e3) return `${(pps / 1e3).toFixed(1)} kpps`;
  return `${pps.toFixed(0)} pps`;
}

export function formatBytes(b: number | null | undefined): string {
  if (b == null || !Number.isFinite(b)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = b;
  let i = 0;
  while (Math.abs(v) >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : digitsFor(v))} ${units[i]}`;
}

export function formatSpeed(mbps: number | null | undefined): string {
  if (mbps == null) return "—";
  if (mbps >= 1000) return `${mbps % 1000 === 0 ? mbps / 1000 : (mbps / 1000).toFixed(1)} Gb/s`;
  return `${mbps} Mb/s`;
}

export function formatPct(v: number | null | undefined, digits = 1): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatClock(ms: number, withMs = false): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const base = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return withMs ? `${base}.${p(d.getMilliseconds(), 3)}` : base;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
