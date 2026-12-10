import { Columns2, Download, LayoutGrid, Pause, Play, Radio, Rows2 } from "lucide-react";
import { useApp, isTestActive } from "@/store/app";
import { api, errorMessage } from "@/lib/api";
import { RATE_UNITS, type RateUnit } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";

const WINDOWS = [
  { s: 30, l: "30s" },
  { s: 60, l: "1m" },
  { s: 300, l: "5m" },
  { s: 900, l: "15m" },
  { s: 3600, l: "1h" },
];

export type DashView = "throughput" | "distribution";

export function Toolbar({ view, setView }: { view: DashView; setView: (v: DashView) => void }) {
  const monitor = useApp((s) => s.monitor);
  const prefs = useApp((s) => s.prefs);
  const setPrefs = useApp((s) => s.setPrefs);
  const follow = useApp((s) => s.follow);
  const setFollow = useApp((s) => s.setFollow);
  const startMonitor = useApp((s) => s.startMonitor);
  const stopMonitor = useApp((s) => s.stopMonitor);
  const busy = useApp((s) => s.busy.monitor);
  const test = useApp((s) => s.test);
  const toast = useApp((s) => s.toast);
  const recording = useApp((s) => s.recording);
  const startRecording = useApp((s) => s.startRecording);
  const stopRecording = useApp((s) => s.stopRecording);
  const meta = useApp((s) => s.meta);
  const selected = useApp((s) => s.selected);

  const linkMax = Math.max(0, ...selected.map((n) => meta.get(n)?.speed_mbps ?? 0)) * 1e6;
  const yValue = prefs.yMax == null ? "auto" : prefs.yMax === linkMax ? "link" : String(prefs.yMax);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {monitor.running ? (
        <Tip label={isTestActive(test) ? "Monitoring stays on while a test runs" : "Stop monitoring"}>
          <span>
            <Button variant="outline" size="sm" onClick={stopMonitor} disabled={isTestActive(test)}>
              <Pause /> Stop monitoring
            </Button>
          </span>
        </Tip>
      ) : (
        <Button size="sm" onClick={startMonitor} disabled={busy}>
          <Play /> Start monitoring
        </Button>
      )}
      {monitor.running &&
        (recording.active ? (
          <Button variant="outline" size="sm" className="border-bad/50 text-bad" onClick={stopRecording}>
            <Radio /> Stop &amp; save
          </Button>
        ) : (
          <Tip label="Record a session without running a test">
            <Button variant="outline" size="sm" onClick={() => startRecording(`Monitoring ${new Date().toLocaleTimeString()}`)}>
              <Radio /> Record
            </Button>
          </Tip>
        ))}
      <Separator orientation="vertical" className="mx-1 !h-5" />
      <ToggleGroup type="single" value={view} onValueChange={(v) => v && setView(v as DashView)}>
        <ToggleGroupItem value="throughput">Throughput</ToggleGroupItem>
        <ToggleGroupItem value="distribution">Distribution</ToggleGroupItem>
      </ToggleGroup>
      {view === "throughput" && (
        <ToggleGroup type="single" value={prefs.layout} onValueChange={(v) => v && setPrefs({ layout: v as "combined" | "split" })}>
          <Tip label="All interfaces on shared TX / RX charts">
            <ToggleGroupItem value="combined" aria-label="Combined">
              <Rows2 />
            </ToggleGroupItem>
          </Tip>
          <Tip label="One panel per interface">
            <ToggleGroupItem value="split" aria-label="Per interface">
              <LayoutGrid />
            </ToggleGroupItem>
          </Tip>
        </ToggleGroup>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" value={String(prefs.windowS)} onValueChange={(v) => v && (setPrefs({ windowS: Number(v) }), setFollow(true))}>
          {WINDOWS.map((w) => (
            <ToggleGroupItem key={w.s} value={String(w.s)} className="num">
              {w.l}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Tip label={follow ? "Following live data. Scroll or drag on a chart to zoom and pan." : "Return to live view"}>
          <Button variant={follow ? "secondary" : "default"} size="sm" onClick={() => setFollow(true)}>
            <span className={follow ? "live-dot size-1.5 rounded-full bg-signal" : "size-1.5 rounded-full bg-primary-foreground"} />
            {follow ? "Live" : "Resume live"}
          </Button>
        </Tip>
        <Select value={prefs.unit} onValueChange={(v) => setPrefs({ unit: v as RateUnit })}>
          <SelectTrigger className="h-7 w-[108px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RATE_UNITS.map((u) => (
              <SelectItem key={u} value={u}>
                {u === "auto" ? "Auto unit" : u}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={yValue}
          onValueChange={(v) => setPrefs({ yMax: v === "auto" ? null : v === "link" ? linkMax || null : Number(v) })}
        >
          <SelectTrigger className="h-7 w-[118px] text-xs" aria-label="Y axis scale">
            <Columns2 className="size-3.5 rotate-90 opacity-60" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Y: auto</SelectItem>
            {linkMax > 0 && <SelectItem value="link">Y: link speed</SelectItem>}
            {[1e8, 1e9, 2.5e9, 1e10, 2.5e10].map((v) => (
              <SelectItem key={v} value={String(v)}>
                Y: {v >= 1e9 ? `${v / 1e9} Gbps` : `${v / 1e6} Mbps`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tip label="Export the buffered monitoring data (CSV)">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Export CSV"
            onClick={async () => {
              try {
                const p = await api.exportLiveCsv();
                if (p) toast({ kind: "success", title: "CSV exported", body: p });
              } catch (e) {
                toast({ kind: "error", title: "Export failed", body: errorMessage(e) });
              }
            }}
          >
            <Download />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
