import { useEffect, useRef } from "react";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { echarts } from "./echarts";
import { cn } from "@/lib/utils";

interface Props {
  option: EChartsCoreOption;
  className?: string;
  /** Charts sharing a group sync tooltips and zoom (shared timeline). */
  group?: string;
  /** Replace series wholesale (needed when the series set changes). */
  replaceSeries?: boolean;
  onUserZoom?: () => void;
  onReady?: (chart: EChartsType) => void;
  onLegendToggle?: (name: string, selected: boolean) => void;
}

export function EChart({ option, className, group, replaceSeries = true, onUserZoom, onReady, onLegendToggle }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const cbs = useRef({ onUserZoom, onLegendToggle });
  cbs.current = { onUserZoom, onLegendToggle };

  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    if (group) {
      chart.group = group;
      echarts.connect(group);
    }
    chart.on("datazoom", () => cbs.current.onUserZoom?.());
    chart.on("legendselectchanged", (e: unknown) => {
      const ev = e as { name: string; selected: Record<string, boolean> };
      cbs.current.onLegendToggle?.(ev.name, ev.selected[ev.name]);
    });
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref.current);
    onReady?.(chart);
    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group]);

  useEffect(() => {
    chartRef.current?.setOption(option, replaceSeries ? { replaceMerge: ["series"], lazyUpdate: true } : { lazyUpdate: true });
  }, [option, replaceSeries]);

  return <div ref={ref} className={cn("h-full w-full min-h-0", className)} />;
}
