import { useMemo } from "react";
import { useApp } from "@/store/app";
import { EChart } from "@/components/charts/EChart";
import { resolveColor, throughputOption } from "@/components/charts/options";
import { useChartTheme } from "@/hooks/useChartTheme";
import { formatRate, formatSpeed } from "@/lib/units";
import { ChartCard } from "./ChartCard";
import { useTestBands, zoomOption } from "./useLive";
import { StatusDot, stateTone } from "@/components/StatusDot";

/** Split layout: one panel per interface with TX (solid) and RX (dashed). */
export function IfacePanel({ name, color }: { name: string; color: string }) {
  const theme = useChartTheme();
  const samples = useApp((s) => s.samples);
  const latest = useApp((s) => s.latest.get(name));
  const prefs = useApp((s) => s.prefs);
  const follow = useApp((s) => s.follow);
  const setFollow = useApp((s) => s.setFollow);
  const markers = useApp((s) => s.markers);
  const bands = useTestBands();
  const lastT = samples.at(-1)?.t;

  const option = useMemo(() => {
    const tx = throughputOption({ samples, series: [{ name, color }], dir: "tx", unit: prefs.unit, theme, markers, bands, yMax: prefs.yMax }) as Record<string, any>;
    const rx = throughputOption({ samples, series: [{ name, color }], dir: "rx", unit: prefs.unit, theme }) as Record<string, any>;
    const c = resolveColor(color, theme);
    tx.series[0].name = "TX";
    rx.series[0].name = "RX";
    rx.series[0].lineStyle = { width: 1.5, type: "dashed", color: c };
    rx.series[0].areaStyle = undefined;
    tx.series = [tx.series[0], rx.series[0]];
    tx.legend.data = ["TX", "RX"];
    const fmt = tx.tooltip.formatter;
    tx.tooltip.formatter = (p: unknown[]) => fmt(p).replace("· TX", `· ${name}`);
    tx.dataZoom = zoomOption(follow, lastT, prefs.windowS);
    return tx;
  }, [samples, name, color, prefs.unit, prefs.yMax, prefs.windowS, theme, markers, bands, follow, lastT]);

  return (
    <ChartCard
      className="h-[230px]"
      title={
        <span className="flex items-center gap-2">
          <span className="h-3 w-1 rounded-full" style={{ background: color }} />
          {name}
          <StatusDot tone={stateTone(latest?.operState, latest?.present ?? true)} />
        </span>
      }
      summary={`TX ${formatRate(latest?.txBps, prefs.unit)} · RX ${formatRate(latest?.rxBps, prefs.unit)} · link ${formatSpeed(latest?.speedMbps)}`}
    >
      <EChart option={option} group="live" onUserZoom={() => follow && setFollow(false)} />
    </ChartCard>
  );
}
