import { useMemo } from "react";
import { ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { useApp } from "@/store/app";
import { EChart } from "@/components/charts/EChart";
import { payloadOverlay, throughputOption } from "@/components/charts/options";
import { exportChart } from "@/components/charts/exportChart";
import { useChartTheme } from "@/hooks/useChartTheme";
import { formatClock, formatRate } from "@/lib/units";
import { errorMessage } from "@/lib/api";
import { ChartCard } from "./ChartCard";
import { useSeriesSpecs, useTestBands, zoomOption } from "./useLive";

export function ThroughputCard({ dir, only, className }: { dir: "tx" | "rx"; only?: string; className?: string }) {
  const theme = useChartTheme();
  const samples = useApp((s) => s.samples);
  const latest = useApp((s) => s.latest);
  const prefs = useApp((s) => s.prefs);
  const follow = useApp((s) => s.follow);
  const setFollow = useApp((s) => s.setFollow);
  const markers = useApp((s) => s.markers);
  const test = useApp((s) => s.test);
  const toggleHidden = useApp((s) => s.toggleHidden);
  const toast = useApp((s) => s.toast);
  const allSpecs = useSeriesSpecs(true);
  const visible = useSeriesSpecs(false);
  const bands = useTestBands();
  const specs = only ? allSpecs.filter((s) => s.name === only) : allSpecs;
  const lastT = samples.at(-1)?.t;

  const overlay = useMemo(() => (test ? payloadOverlay(test.intervals, test.config.direction, dir, theme) : undefined), [test, dir, theme]);
  const option = useMemo(() => {
    const o = throughputOption({ samples, series: specs, dir, unit: prefs.unit, theme, markers, bands, yMax: prefs.yMax, overlay }) as Record<string, unknown>;
    o.dataZoom = zoomOption(follow, lastT, prefs.windowS);
    (o.legend as Record<string, unknown>).selected = Object.fromEntries(specs.map((s) => [s.name, visible.some((v) => v.name === s.name)]));
    if (only) (o.legend as Record<string, unknown>).show = false;
    return o;
  }, [samples, specs, dir, prefs.unit, prefs.yMax, prefs.windowS, theme, markers, bands, follow, lastT, visible, only, overlay]);

  const key = dir === "tx" ? "txBps" : "rxBps";
  const summary = specs
    .filter((s) => visible.some((v) => v.name === s.name))
    .slice(0, 4)
    .map((s) => `${only ? "" : s.name + " "}${formatRate(latest.get(s.name)?.[key] ?? null, prefs.unit)}`)
    .join("  ·  ");

  const onExport = async (format: "png" | "svg") => {
    const first = samples.find((s) => s.t >= (lastT ?? 0) - prefs.windowS * 1000)?.t ?? samples[0]?.t;
    const exp = throughputOption({
      samples: follow ? samples.filter((s) => s.t >= (first ?? 0)) : samples,
      series: visible.filter((v) => !only || v.name === only),
      dir, unit: prefs.unit, theme, markers, bands, yMax: prefs.yMax, overlay, forExport: true,
      title: `${dir.toUpperCase()} throughput${only ? ` — ${only}` : ""}`,
      subtitle: first && lastT ? `${new Date(first).toLocaleDateString()}  ${formatClock(first)} – ${formatClock(lastT)}  ·  measured from kernel counters, ${prefs.intervalMs / 1000}s interval` : undefined,
    });
    try {
      const p = await exportChart(exp, `zumi-${dir}-throughput`, format);
      if (p) toast({ kind: "success", title: "Chart exported", body: p });
    } catch (e) {
      toast({ kind: "error", title: "Export failed", body: errorMessage(e) });
    }
  };

  return (
    <ChartCard
      className={className}
      title={
        <span className="flex items-center gap-1.5">
          {dir === "tx" ? <ArrowUpFromLine className="size-3.5 text-muted-foreground" /> : <ArrowDownToLine className="size-3.5 text-muted-foreground" />}
          {only ? `${only} · ${dir.toUpperCase()}` : dir === "tx" ? "Transmit (TX)" : "Receive (RX)"}
        </span>
      }
      summary={summary}
      onExport={onExport}
    >
      {specs.length ? (
        <EChart option={option} group="live" onUserZoom={() => follow && setFollow(false)} onLegendToggle={(n) => toggleHidden(n)} />
      ) : (
        <div className="flex h-full items-center justify-center text-xs text-muted-foreground">No interfaces selected</div>
      )}
    </ChartCard>
  );
}
