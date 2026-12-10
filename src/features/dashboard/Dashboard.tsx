import { useState } from "react";
import { useApp } from "@/store/app";
import { InterfaceTiles } from "./InterfaceTiles";
import { ThroughputCard } from "./ThroughputCard";
import { IperfCard } from "./IperfCard";
import { IfacePanel } from "./IfacePanel";
import { TestPanel } from "./TestPanel";
import { DistributionMini, DistributionView } from "./Distribution";
import { Toolbar, type DashView } from "./Toolbar";
import { useSeriesSpecs } from "./useLive";

function MonitorHint() {
  const running = useApp((s) => s.monitor.running);
  const samples = useApp((s) => s.samples.length);
  if (running || samples) return null;
  return (
    <div className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
      Monitoring is off. Click <b className="text-foreground">Start monitoring</b> to watch the selected interfaces, or start an iPerf3 test: monitoring starts automatically and the test traffic appears on these charts.
    </div>
  );
}

export function Dashboard() {
  const [view, setView] = useState<DashView>("throughput");
  const layout = useApp((s) => s.prefs.layout);
  const specs = useSeriesSpecs(false);

  return (
    <div className="flex min-h-full flex-col gap-3 p-4">
      <Toolbar view={view} setView={setView} />
      <InterfaceTiles />
      <MonitorHint />
      <div className="grid min-h-0 flex-1 gap-3 xl:grid-cols-[minmax(0,1fr)_340px] lg:grid-cols-[minmax(0,1fr)_316px]">
        <div className="flex min-h-[560px] min-w-0 flex-col gap-3">
          {view === "distribution" ? (
            <DistributionView />
          ) : layout === "split" ? (
            <>
              <div className="grid gap-3 2xl:grid-cols-2">
                {specs.map((s) => (
                  <IfacePanel key={s.name} name={s.name} color={s.color} />
                ))}
              </div>
              <IperfCard className="h-[200px] shrink-0" />
            </>
          ) : (
            <>
              <ThroughputCard dir="tx" className="min-h-[220px] flex-[1.15]" />
              <ThroughputCard dir="rx" className="min-h-[200px] flex-1" />
              <IperfCard className="min-h-[170px] flex-[0.75]" />
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <TestPanel />
          <DistributionMini />
        </div>
      </div>
    </div>
  );
}
