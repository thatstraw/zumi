/**
 * Pure ECharts option builders. Used by the live dashboard, the session
 * viewer, the comparison view and exports, so every view shows the same
 * picture of the same data.
 *
 * Conventions (from the data-viz method):
 * - TX and RX go on separate charts, never on a dual-axis chart
 * - 2 px lines, no point symbols, a recessive grid
 * - an interface keeps the same colour on every chart
 * - values in tooltips use text colour; colour identifies the series only
 */
import type { EChartsCoreOption } from "echarts/core";
import type { Marker, MonitorSample } from "@/lib/types";
import { formatClock, formatPct, formatRate, type RateUnit } from "@/lib/units";

export interface ChartTheme {
  text: string;
  muted: string;
  axis: string;
  grid: string;
  tooltipBg: string;
  tooltipBorder: string;
  marker: string;
  band: string;
  surface: string;
  signal: string;
  fg: string;
  series: string[];
}

export function readTheme(): ChartTheme {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    text: v("--chart-text"),
    muted: v("--muted-foreground"),
    axis: v("--chart-axis"),
    grid: v("--chart-grid"),
    tooltipBg: v("--chart-tooltip-bg"),
    tooltipBorder: v("--chart-tooltip-border"),
    marker: v("--chart-marker"),
    band: v("--chart-test-band"),
    surface: v("--card"),
    signal: v("--signal"),
    fg: v("--foreground"),
    series: Array.from({ length: 8 }, (_, i) => v(`--series-${i + 1}`)),
  };
}

/** Resolve `var(--series-n)` to a concrete colour for canvas rendering. */
export function resolveColor(c: string, theme: ChartTheme): string {
  const m = /--series-(\d)/.exec(c);
  return m ? theme.series[Number(m[1]) - 1] : c;
}

export type SeriesDir = "tx" | "rx";

/**
 * A kernel sample at time t is the average rate over (t − elapsed, t]. Plot
 * it at the middle of that interval so it lines up with iPerf3's interval
 * reports, which are drawn across their own [start, end].
 */
export function sampleMid(s: MonitorSample): number {
  return s.elapsedS > 0 ? s.t - (s.elapsedS * 1000) / 2 : s.t;
}
export interface SeriesSpec {
  name: string;
  color: string;
  /** Aggregate reference (e.g. a bond master whose members are also shown): drawn dashed, beneath members. */
  aggregate?: boolean;
}

export interface ThroughputInput {
  samples: MonitorSample[];
  series: SeriesSpec[];
  dir: SeriesDir;
  unit: RateUnit;
  theme: ChartTheme;
  markers?: Marker[];
  /** Shaded band for an iPerf3 test: [start, end|null (still running)] */
  bands?: [number, number | null][];
  yMax?: number | null;
  xMin?: number;
  xMax?: number;
  /** Relative x axis (seconds since origin) for session comparison. */
  relativeTo?: number;
  title?: string;
  subtitle?: string;
  forExport?: boolean;
  /** Add a dashed overlay series (e.g. iPerf3 reported throughput). */
  overlay?: { name: string; points: [number, number][]; color: string };
}

function tooltipBase(theme: ChartTheme) {
  return {
    trigger: "axis" as const,
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 10],
    textStyle: { color: theme.fg, fontSize: 12, fontFamily: "Inter Variable, sans-serif" },
    extraCssText: "border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.25);",
    axisPointer: { type: "line" as const, lineStyle: { color: theme.axis, width: 1 }, label: { show: false } },
    confine: true,
  };
}

function swatch(color: string) {
  return `<span style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${color};margin-right:6px;vertical-align:middle"></span>`;
}

function timeLabel(t: number, relativeTo?: number) {
  if (relativeTo != null) {
    const s = (t - relativeTo) / 1000;
    return `T${s >= 0 ? "+" : ""}${s.toFixed(1)} s`;
  }
  return formatClock(t, true);
}

/**
 * Test start/end markers, labelled with their time so background traffic
 * outside the test is never mistaken for test traffic. End markers also show
 * the test duration.
 */
function markerLines(markers: Marker[] | undefined, theme: ChartTheme, relativeTo?: number) {
  if (!markers?.length) return undefined;
  const sorted = [...markers].filter((m) => m.kind === "test_start" || m.kind === "test_end" || m.kind === "note").sort((a, b) => a.t - b.t);
  const when = (t: number) => (relativeTo != null ? `T${t >= relativeTo ? "+" : "−"}${Math.abs((t - relativeTo) / 1000).toFixed(1)} s` : formatClock(t));
  let lastStart: number | null = null;
  const data = sorted.map((m) => {
    let name: string;
    if (m.kind === "test_start") {
      lastStart = m.t;
      name = `▶ start ${when(m.t)}`;
    } else if (m.kind === "test_end") {
      const dur = lastStart != null ? ` · ${((m.t - lastStart) / 1000).toFixed(1)} s` : "";
      name = `■ end ${when(m.t)}${dur}`;
      lastStart = null;
    } else name = m.label;
    // Start labels extend right of their line, end labels extend left, so neither clips at the plot edge.
    const align = m.kind === "test_end" ? "right" : "left";
    return { name, xAxis: relativeTo != null ? (m.t - relativeTo) / 1000 : m.t, label: { align } };
  });
  return {
    symbol: ["none", "none"],
    silent: true,
    animation: false,
    lineStyle: { color: theme.marker, type: "dashed" as const, width: 1, opacity: 0.6 },
    label: {
      show: true,
      position: "end" as const,
      rotate: 0,
      color: theme.fg,
      fontSize: 10,
      fontFamily: "JetBrains Mono Variable, monospace",
      distance: 4,
      backgroundColor: theme.tooltipBg,
      padding: [1, 4],
      borderRadius: 3,
      formatter: (p: { name: string }) => p.name,
    },
    data,
  };
}

/** Shaded, labelled test window(s). */
function bandAreas(bands: [number, number | null][] | undefined, theme: ChartTheme, xMax: number | undefined, relativeTo?: number, showLabel = true) {
  if (!bands?.length) return undefined;
  const x = (t: number) => (relativeTo != null ? (t - relativeTo) / 1000 : t);
  return {
    silent: true,
    itemStyle: { color: theme.band },
    label: { show: showLabel, position: "insideTop" as const, distance: 6, color: theme.signal, fontSize: 10, opacity: 0.85, formatter: "iPerf3 test window" },
    data: bands.map(([a, b]) => [{ xAxis: x(a) }, { xAxis: x(b ?? xMax ?? Date.now()) }]),
  };
}

function axisCommon(theme: ChartTheme) {
  return {
    axisLine: { lineStyle: { color: theme.axis } },
    axisTick: { show: false },
    axisLabel: { color: theme.text, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" },
    splitLine: { lineStyle: { color: theme.grid } },
  };
}

export function throughputOption(inp: ThroughputInput): EChartsCoreOption {
  const { theme, unit, dir, relativeTo } = inp;
  const key = dir === "tx" ? "txBps" : "rxBps";
  const rel = relativeTo != null;
  const x = (t: number) => (rel ? (t - relativeTo!) / 1000 : t);

  const series: Record<string, unknown>[] = inp.series.map((s, idx) => {
    const data: [number, number | null][] = [];
    for (const smp of inp.samples) {
      const i = smp.ifaces.find((f) => f.name === s.name);
      data.push([x(sampleMid(smp)), i && i.present ? (i[key] as number | null) : null]);
    }
    const color = resolveColor(s.color, theme);
    return {
      name: s.name,
      type: "line",
      data,
      showSymbol: false,
      symbolSize: 8,
      connectNulls: false,
      sampling: "lttb",
      lineStyle: s.aggregate ? { width: 1.5, color, type: "dashed" } : { width: 2, color },
      itemStyle: { color },
      emphasis: { focus: "series", lineStyle: { width: 2.5 } },
      areaStyle: inp.series.length <= 2 && !s.aggregate ? { color, opacity: 0.06 } : undefined,
      animation: false,
      z: s.aggregate ? 1 : 3,
      ...(idx === 0 ? { markLine: markerLines(inp.markers, theme, relativeTo), markArea: bandAreas(inp.bands, theme, inp.xMax, relativeTo) } : {}),
    };
  });
  if (inp.overlay) {
    series.push({
      name: inp.overlay.name,
      type: "line",
      data: inp.overlay.points.map(([t, v]) => [x(t), v]),
      showSymbol: false,
      step: "end",
      lineStyle: { width: 1.5, type: "dashed", color: inp.overlay.color },
      itemStyle: { color: inp.overlay.color },
      animation: false,
      z: 2,
    });
  }

  const legendNames = series.map((s) => s.name as string);
  return {
    backgroundColor: inp.forExport ? theme.surface : "transparent",
    animation: false,
    title: inp.title
      ? { text: inp.title, subtext: inp.subtitle, left: 16, top: 10, textStyle: { color: theme.fg, fontSize: 16, fontWeight: 600 }, subtextStyle: { color: theme.text, fontSize: 12 } }
      : undefined,
    grid: inp.forExport ? { left: 72, right: 28, top: inp.title ? 100 : 48, bottom: 56 } : { left: 8, right: 14, top: 42, bottom: 8, containLabel: true },
    legend: {
      data: legendNames,
      top: inp.forExport ? (inp.title ? 56 : 8) : 2,
      right: inp.forExport ? 24 : 8,
      icon: "roundRect",
      itemWidth: 12,
      itemHeight: 3,
      itemGap: 14,
      textStyle: { color: theme.text, fontSize: 11 },
      inactiveColor: theme.axis,
    },
    tooltip: {
      ...tooltipBase(theme),
      formatter: (params: { axisValue: number; seriesName: string; color: string; value: [number, number | null] }[]) => {
        if (!params.length) return "";
        const t = params[0].axisValue;
        const head = `<div style="font-family:JetBrains Mono Variable,monospace;font-size:11px;opacity:.75;margin-bottom:4px">${rel ? `T+${Number(t).toFixed(1)} s` : timeLabel(t)} · ${dir.toUpperCase()}</div>`;
        const rows = params
          .map((p) => `<div style="display:flex;justify-content:space-between;gap:18px;line-height:18px">` +
            `<span>${swatch(p.color)}${p.seriesName}</span>` +
            `<span style="font-family:JetBrains Mono Variable,monospace;font-weight:600">${formatRate(p.value[1], unit)}</span></div>`)
          .join("");
        return head + rows;
      },
    },
    xAxis: rel
      ? { type: "value", min: inp.xMin, max: inp.xMax, ...axisCommon(theme), splitLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => `${v}s` } }
      : {
          type: "time",
          min: inp.xMin,
          max: inp.xMax,
          ...axisCommon(theme),
          splitLine: { show: false },
          axisLabel: { ...axisCommon(theme).axisLabel, hideOverlap: true, formatter: (v: number) => formatClock(v) },
        },
    yAxis: {
      type: "value",
      min: 0,
      max: inp.yMax ?? undefined,
      splitNumber: 4,
      ...axisCommon(theme),
      axisLine: { show: false },
      axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => formatRate(v, unit) },
      name: inp.forExport ? `${dir.toUpperCase()} throughput` : undefined,
      nameTextStyle: { color: theme.text, fontSize: 11, align: "left" },
    },
    series,
  };
}

/**
 * Step series of iPerf3 payload for the local direction `dir`, for overlaying
 * on an interface throughput chart (same unit and axis, not a second y axis).
 */
export function payloadOverlay(
  intervals: { tStart: number; tEnd: number; report: { sum: { bps: number }; reverse: { bps: number } | null } }[],
  direction: "upload" | "download" | "bidir",
  dir: SeriesDir,
  theme: ChartTheme,
): ThroughputInput["overlay"] | undefined {
  const pick = direction === "bidir" ? (dir === "tx" ? "sum" : "reverse") : (direction === "upload") === (dir === "tx") ? "sum" : null;
  if (!pick || !intervals.length) return undefined;
  const points: [number, number][] = [];
  for (const i of intervals) {
    const v = pick === "sum" ? i.report.sum.bps : i.report.reverse?.bps;
    if (v == null) continue;
    points.push([i.tStart, v], [i.tEnd, v]);
  }
  return { name: "iPerf3 payload", points, color: theme.marker };
}

/** Shares over time: 100% stacked area of each member's share of the group total. */
export interface ShareInput {
  samples: MonitorSample[];
  members: SeriesSpec[];
  dir: SeriesDir;
  theme: ChartTheme;
  relativeTo?: number;
  title?: string;
  subtitle?: string;
  forExport?: boolean;
  markers?: Marker[];
  /** Ignore ticks where the group carries less than this (bps); shares of idle links are noise. */
  minTotalBps?: number;
  bands?: [number, number | null][];
  xMin?: number;
  xMax?: number;
}

export function shareSeriesData(samples: MonitorSample[], members: string[], dir: SeriesDir, minTotalBps = 1e6): { t: number; mid: number; shares: (number | null)[] }[] {
  const key = dir === "tx" ? "txBps" : "rxBps";
  return samples.map((s) => {
    const vals = members.map((m) => {
      const i = s.ifaces.find((f) => f.name === m);
      return i && i.present ? (i[key] as number | null) : null;
    });
    const total = vals.reduce<number>((a, v) => a + (v ?? 0), 0);
    if (total < minTotalBps) return { t: s.t, mid: sampleMid(s), shares: members.map(() => null) };
    return { t: s.t, mid: sampleMid(s), shares: vals.map((v) => (v == null ? null : (v / total) * 100)) };
  });
}

export function shareOption(inp: ShareInput): EChartsCoreOption {
  const { theme, relativeTo } = inp;
  const rel = relativeTo != null;
  const x = (t: number) => (rel ? (t - relativeTo!) / 1000 : t);
  const rows = shareSeriesData(inp.samples, inp.members.map((m) => m.name), inp.dir, inp.minTotalBps);
  const series = inp.members.map((m, idx) => {
    const color = resolveColor(m.color, theme);
    return {
      name: m.name,
      type: "line",
      stack: "share",
      data: rows.map((r) => [x(r.mid), r.shares[idx]]),
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 1.5, color: theme.surface },
      itemStyle: { color },
      areaStyle: { color, opacity: 0.85 },
      emphasis: { focus: "series" },
      animation: false,
      ...(idx === 0 ? { markLine: markerLines(inp.markers, theme, relativeTo), markArea: bandAreas(inp.bands, theme, inp.xMax, relativeTo, false) } : {}),
    };
  });
  return {
    backgroundColor: inp.forExport ? theme.surface : "transparent",
    animation: false,
    title: inp.title
      ? { text: inp.title, subtext: inp.subtitle, left: 16, top: 10, textStyle: { color: theme.fg, fontSize: 16, fontWeight: 600 }, subtextStyle: { color: theme.text, fontSize: 12 } }
      : undefined,
    grid: inp.forExport ? { left: 64, right: 28, top: inp.title ? 92 : 40, bottom: 56 } : { left: 8, right: 14, top: 42, bottom: 8, containLabel: true },
    legend: {
      data: inp.members.map((m) => m.name),
      top: inp.forExport ? (inp.title ? 56 : 8) : 2,
      right: inp.forExport ? 24 : 8,
      icon: "roundRect",
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: theme.text, fontSize: 11 },
    },
    tooltip: {
      ...tooltipBase(theme),
      formatter: (params: { axisValue: number; seriesName: string; color: string; value: [number, number | null] }[]) => {
        if (!params.length) return "";
        const t = params[0].axisValue;
        const head = `<div style="font-family:JetBrains Mono Variable,monospace;font-size:11px;opacity:.75;margin-bottom:4px">${rel ? `T+${Number(t).toFixed(1)} s` : timeLabel(t)} · share of observed ${inp.dir.toUpperCase()}</div>`;
        return head + params.map((p) => `<div style="display:flex;justify-content:space-between;gap:18px;line-height:18px"><span>${swatch(p.color)}${p.seriesName}</span><span style="font-family:JetBrains Mono Variable,monospace;font-weight:600">${formatPct(p.value[1])}</span></div>`).join("");
      },
    },
    xAxis: rel
      ? { type: "value", min: inp.xMin, max: inp.xMax, ...axisCommon(theme), splitLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => `${v}s` } }
      : { type: "time", min: inp.xMin, max: inp.xMax, ...axisCommon(theme), splitLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, hideOverlap: true, formatter: (v: number) => formatClock(v) } },
    yAxis: { type: "value", min: 0, max: 100, interval: 25, ...axisCommon(theme), axisLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => `${v}%` } },
    series,
  };
}

/** iPerf3 reported throughput per interval (+ retransmits as separate small chart data). */
export interface IperfInput {
  intervals: { tStart: number; tEnd: number; report: { sum: { bps: number; retransmits: number | null }; reverse: { bps: number } | null; streams: { socket: number; bps: number }[] } }[];
  unit: RateUnit;
  theme: ChartTheme;
  perStream: boolean;
  xMin?: number;
  xMax?: number;
  relativeTo?: number;
  title?: string;
  subtitle?: string;
  forExport?: boolean;
  bands?: [number, number | null][];
  labels?: { sum: string; reverse: string };
}

export function iperfOption(inp: IperfInput): EChartsCoreOption {
  const { theme, unit, relativeTo } = inp;
  const rel = relativeTo != null;
  const x = (t: number) => (rel ? (t - relativeTo!) / 1000 : t);
  const sumName = inp.labels?.sum ?? "iPerf3 total";
  const revName = inp.labels?.reverse ?? "iPerf3 reverse";
  const series: Record<string, unknown>[] = [
    {
      name: sumName,
      type: "line",
      step: "end",
      data: inp.intervals.flatMap((i) => [[x(i.tStart), i.report.sum.bps], [x(i.tEnd), i.report.sum.bps]]),
      showSymbol: false,
      lineStyle: { width: 2, color: theme.signal },
      itemStyle: { color: theme.signal },
      areaStyle: { color: theme.signal, opacity: 0.08 },
      animation: false,
      markArea: bandAreas(inp.bands, theme, inp.xMax, relativeTo),
    },
  ];
  if (inp.intervals.some((i) => i.report.reverse)) {
    series.push({
      name: revName,
      type: "line",
      step: "end",
      data: inp.intervals.flatMap((i) => (i.report.reverse ? [[x(i.tStart), i.report.reverse.bps], [x(i.tEnd), i.report.reverse.bps]] : [])),
      showSymbol: false,
      lineStyle: { width: 2, color: theme.series[6] },
      itemStyle: { color: theme.series[6] },
      animation: false,
    });
  }
  if (inp.perStream) {
    const sockets = Array.from(new Set(inp.intervals.flatMap((i) => i.report.streams.map((s) => s.socket)))).slice(0, 16);
    for (const sock of sockets) {
      series.push({
        name: `stream ${sock}`,
        type: "line",
        step: "end",
        data: inp.intervals.flatMap((i) => {
          const s = i.report.streams.find((z) => z.socket === sock);
          return s ? [[x(i.tStart), s.bps], [x(i.tEnd), s.bps]] : [];
        }),
        showSymbol: false,
        lineStyle: { width: 1, color: theme.muted, opacity: 0.6 },
        itemStyle: { color: theme.muted },
        animation: false,
      });
    }
  }
  return {
    backgroundColor: inp.forExport ? theme.surface : "transparent",
    animation: false,
    title: inp.title ? { text: inp.title, subtext: inp.subtitle, left: 16, top: 10, textStyle: { color: theme.fg, fontSize: 16, fontWeight: 600 }, subtextStyle: { color: theme.text, fontSize: 12 } } : undefined,
    grid: inp.forExport ? { left: 72, right: 28, top: inp.title ? 100 : 48, bottom: 56 } : { left: 8, right: 14, top: 42, bottom: 8, containLabel: true },
    legend: { data: series.filter((s) => !(s.name as string).startsWith("stream ")).map((s) => s.name as string), top: inp.forExport ? (inp.title ? 56 : 8) : 2, right: inp.forExport ? 24 : 8, icon: "roundRect", itemWidth: 12, itemHeight: 3, textStyle: { color: theme.text, fontSize: 11 } },
    tooltip: {
      ...tooltipBase(theme),
      formatter: (params: { axisValue: number; seriesName: string; color: string; value: [number, number] }[]) => {
        if (!params.length) return "";
        const t = params[0].axisValue;
        const iv = inp.intervals.find((i) => x(i.tStart) <= t && t <= x(i.tEnd));
        const head = `<div style="font-family:JetBrains Mono Variable,monospace;font-size:11px;opacity:.75;margin-bottom:4px">${rel ? `T+${Number(t).toFixed(1)} s` : timeLabel(t)} · iPerf3 interval</div>`;
        const main = params.filter((p) => !p.seriesName.startsWith("stream ") || params.length < 10);
        const rows = main.map((p) => `<div style="display:flex;justify-content:space-between;gap:18px;line-height:18px"><span>${swatch(p.color)}${p.seriesName}</span><span style="font-family:JetBrains Mono Variable,monospace;font-weight:600">${formatRate(p.value[1], unit)}</span></div>`).join("");
        const rt = iv?.report.sum.retransmits;
        return head + rows + (rt != null ? `<div style="margin-top:4px;opacity:.75;font-size:11px">retransmits: <b>${rt}</b></div>` : "");
      },
    },
    xAxis: rel
      ? { type: "value", min: inp.xMin, max: inp.xMax, ...axisCommon(theme), splitLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => `${v}s` } }
      : { type: "time", min: inp.xMin, max: inp.xMax, ...axisCommon(theme), splitLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, hideOverlap: true, formatter: (v: number) => formatClock(v) } },
    yAxis: { type: "value", min: 0, splitNumber: 3, ...axisCommon(theme), axisLine: { show: false }, axisLabel: { ...axisCommon(theme).axisLabel, formatter: (v: number) => formatRate(v, unit) } },
    series,
  };
}
