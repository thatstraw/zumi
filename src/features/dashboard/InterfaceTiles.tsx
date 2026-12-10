import { Eye, EyeOff, TriangleAlert } from "lucide-react";
import { useApp } from "@/store/app";
import { formatPct, formatPps, formatSpeed, rateParts } from "@/lib/units";
import { StatusDot, stateTone } from "@/components/StatusDot";
import { cn } from "@/lib/utils";

function UtilBar({ value, color }: { value: number | null | undefined; color: string }) {
  const v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${v}%`, background: color }} />
    </div>
  );
}

/** One compact KPI tile per selected interface. Text carries the values; the colour bar identifies the series. */
export function InterfaceTiles() {
  const selected = useApp((s) => s.selected);
  const latest = useApp((s) => s.latest);
  const meta = useApp((s) => s.meta);
  const hidden = useApp((s) => s.hidden);
  const unit = useApp((s) => s.prefs.unit);
  const running = useApp((s) => s.monitor.running);
  const colorOf = useApp((s) => s.colorOf);
  const toggleHidden = useApp((s) => s.toggleHidden);
  const setPage = useApp((s) => s.setPage);

  if (!selected.length) {
    return (
      <button onClick={() => setPage("interfaces")} className="flex h-[92px] w-full items-center justify-center rounded-xl border border-dashed text-sm text-muted-foreground hover:bg-accent/40">
        No interfaces selected. Choose interfaces to monitor →
      </button>
    );
  }

  return (
    <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${selected.length > 4 ? 200 : 236}px, 1fr))` }}>
      {selected.map((name) => {
        const s = latest.get(name);
        const info = meta.get(name);
        const present = info != null && (s?.present ?? true);
        const color = colorOf(name);
        const isHidden = hidden.includes(name);
        const tx = rateParts(running ? s?.txBps : null, unit);
        const rx = rateParts(running ? s?.rxBps : null, unit);
        const errs = (s?.rxErrors ?? 0) + (s?.txErrors ?? 0);
        const drops = (s?.rxDropped ?? 0) + (s?.txDropped ?? 0);
        const state = s?.operState ?? info?.oper_state ?? null;
        return (
          <div key={name} className={cn("group relative overflow-hidden rounded-xl border bg-card px-3 py-2.5 shadow-xs transition-opacity", isHidden && "opacity-55")}>
            <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: color }} />
            <div className="flex items-center gap-1.5">
              <span className="num truncate text-[13px] font-semibold">{name}</span>
              <StatusDot tone={stateTone(state, present)} />
              <span className="text-[11px] text-muted-foreground">{present ? state : "missing"}</span>
              {info?.master && <span className="truncate text-[11px] text-muted-foreground">· {info.master}</span>}
              <button onClick={() => toggleHidden(name)} className="ml-auto text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground" aria-label={isHidden ? "Show in charts" : "Hide from charts"}>
                {isHidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-3">
              <div>
                <div className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">TX</div>
                <div className="num text-lg leading-tight font-semibold">
                  {tx.value}
                  <span className="ml-1 text-[11px] font-normal text-muted-foreground">{tx.unit}</span>
                </div>
              </div>
              <div>
                <div className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">RX</div>
                <div className="num text-lg leading-tight font-semibold">
                  {rx.value}
                  <span className="ml-1 text-[11px] font-normal text-muted-foreground">{rx.unit}</span>
                </div>
              </div>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-3">
              <UtilBar value={s?.txUtil} color={color} />
              <UtilBar value={s?.rxUtil} color={color} />
            </div>
            <div className="num mt-1.5 flex items-center gap-2 text-[10.5px] text-muted-foreground">
              <span>{formatSpeed(s?.speedMbps ?? info?.speed_mbps)}</span>
              {s?.txUtil != null && <span>· {formatPct(Math.max(s.txUtil, s.rxUtil ?? 0), 0)} util</span>}
              <span className="ml-auto">{formatPps((s?.txPps ?? 0) + (s?.rxPps ?? 0))}</span>
              {(errs > 0 || drops > 0) && (
                <span className="flex items-center gap-0.5 text-warn" title="errors / drops in the last interval">
                  <TriangleAlert className="size-3" /> {errs}/{drops}
                </span>
              )}
              {s?.reset && <span className="text-warn">reset</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
