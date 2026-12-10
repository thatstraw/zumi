import { useMemo, useState } from "react";
import { Gauge, Layers } from "lucide-react";
import { useApp } from "@/store/app";
import { EChart } from "@/components/charts/EChart";
import { iperfOption } from "@/components/charts/options";
import { exportChart } from "@/components/charts/exportChart";
import { useChartTheme } from "@/hooks/useChartTheme";
import { formatRate } from "@/lib/units";
import { errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { ChartCard } from "./ChartCard";
import { useTestBands, zoomOption } from "./useLive";

/** iPerf3's own interval reports, on the same timeline as the interface charts. */
export function IperfCard({ className }: { className?: string }) {
  const theme = useChartTheme();
  const test = useApp((s) => s.test);
  const samples = useApp((s) => s.samples);
  const prefs = useApp((s) => s.prefs);
  const follow = useApp((s) => s.follow);
  const setFollow = useApp((s) => s.setFollow);
  const toast = useApp((s) => s.toast);
  const bands = useTestBands();
  const [perStream, setPerStream] = useState(false);
  const lastT = samples.at(-1)?.t;
  const firstT = samples[0]?.t;
  const intervals = useMemo(() => test?.intervals ?? [], [test?.intervals]);
  const labels = test?.config.direction === "bidir" ? { sum: "client → server", reverse: "server → client" } : test?.config.direction === "download" ? { sum: "server → client", reverse: "" } : { sum: "client → server", reverse: "" };

  const option = useMemo(() => {
    const o = iperfOption({ intervals, unit: prefs.unit, theme, perStream, bands, labels }) as Record<string, unknown>;
    // Share the x extent with the interface charts so the timelines line up.
    (o.xAxis as Record<string, unknown>).min = firstT;
    (o.xAxis as Record<string, unknown>).max = lastT;
    o.dataZoom = zoomOption(follow, lastT, prefs.windowS);
    return o;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervals, prefs.unit, theme, perStream, bands, firstT, lastT, follow, prefs.windowS, test?.config.direction]);

  const last = intervals.at(-1)?.report;
  const summary = test
    ? `${test.config.protocol.toUpperCase()} ${test.config.direction} · ${test.config.parallel} stream${test.config.parallel > 1 ? "s" : ""}${last ? ` · last ${formatRate(last.sum.bps, prefs.unit)}` : ""}${last?.sum.retransmits != null ? ` · retr ${last.sum.retransmits}` : ""}`
    : "no test yet";

  const onExport = async (format: "png" | "svg") => {
    if (!intervals.length) return toast({ kind: "info", title: "Nothing to export", body: "Run a test first." });
    const exp = iperfOption({ intervals, unit: prefs.unit, theme, perStream, forExport: true, labels, title: "iPerf3 reported throughput", subtitle: test ? `${test.config.host}:${test.config.port} · ${test.config.protocol.toUpperCase()} ${test.config.direction} · ${test.config.parallel} streams` : undefined });
    try {
      const p = await exportChart(exp, "zumi-iperf3", format);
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
          <Gauge className="size-3.5 text-muted-foreground" /> iPerf3 timeline
        </span>
      }
      summary={summary}
      onExport={onExport}
      actions={
        <Tip label={perStream ? "Hide per-stream lines" : "Show per-stream lines"}>
          <Button variant={perStream ? "secondary" : "ghost"} size="icon-sm" onClick={() => setPerStream(!perStream)} aria-label="Per-stream">
            <Layers />
          </Button>
        </Tip>
      }
    >
      <EChart option={option} group="live" onUserZoom={() => follow && setFollow(false)} />
    </ChartCard>
  );
}
