import { useMemo } from "react";
import { Info, Scale, Split } from "lucide-react";
import { useApp } from "@/store/app";
import { balanceScore, computeDistribution, shareMembers, type Dir } from "@/lib/distribution";
import { formatPct, formatRate } from "@/lib/units";
import { EChart } from "@/components/charts/EChart";
import { shareOption } from "@/components/charts/options";
import { exportChart } from "@/components/charts/exportChart";
import { useChartTheme } from "@/hooks/useChartTheme";
import { errorMessage } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tip } from "@/components/ui/tooltip";
import { ChartCard } from "./ChartCard";
import { PolicyBadge } from "@/components/PolicyBadge";
import { useTestBands } from "./useLive";
import { zoomOption } from "./useLive";

function useDistribution(dir: Dir) {
  const selected = useApp((s) => s.selected);
  const meta = useApp((s) => s.meta);
  const latest = useApp((s) => s.latest);
  const running = useApp((s) => s.monitor.running);
  return useMemo(() => computeDistribution(running ? Array.from(latest.values()) : [], selected, meta, dir), [latest, selected, meta, dir, running]);
}

function BalanceLine({ dir }: { dir: Dir }) {
  const d = useDistribution(dir);
  const unit = useApp((s) => s.prefs.unit);
  const shares = d.rows.map((r) => r.share ?? 0);
  const score = d.totalBps && d.totalBps > 1e5 ? balanceScore(shares) : null;
  return (
    <div className="num flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      <span>
        observed {dir.toUpperCase()} <b className="text-foreground">{formatRate(d.totalBps, unit)}</b>
      </span>
      {d.aggregateCapacityBps != null && (
        <Tip label="Sum of member link speeds. This is the theoretical aggregate. A single flow is hashed to one member and cannot exceed that member's speed.">
          <span className="cursor-help underline decoration-dotted underline-offset-2">capacity {formatRate(d.aggregateCapacityBps, unit)}</span>
        </Tip>
      )}
      {score != null && (
        <Tip label="Evenness of the observed split: 100 = perfectly even, 0 = one member carries everything.">
          <span className="flex cursor-help items-center gap-1">
            <Scale className="size-3" /> balance <b className="text-foreground">{score.toFixed(0)}</b>/100
          </span>
        </Tip>
      )}
    </div>
  );
}

/** Both directions at once: per-member rate and share. */
function DualShareTable() {
  const tx = useDistribution("tx");
  const rx = useDistribution("rx");
  const colorOf = useApp((s) => s.colorOf);
  const unit = useApp((s) => s.prefs.unit);
  const bar = (v: number | null, color: string) => (
    <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${v ?? 0}%`, background: color }} />
    </div>
  );
  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)_92px_92px] gap-x-3 pb-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
        <span>Member</span>
        <span className="text-right">TX</span>
        <span className="text-right">RX</span>
      </div>
      <div className="space-y-2">
        {tx.rows.map((r, i) => {
          const c = colorOf(r.name);
          const rr = rx.rows[i];
          return (
            <div key={r.name} className="grid grid-cols-[minmax(0,1fr)_92px_92px] items-center gap-x-3 text-xs">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="h-2.5 w-1 shrink-0 rounded-full" style={{ background: c }} />
                <span className="num truncate font-medium">{r.name}</span>
              </span>
              <div className="num text-right">
                <div><b>{formatPct(r.share, 0)}</b> <span className="text-[10.5px] text-muted-foreground">{formatRate(r.bps, unit)}</span></div>
                {bar(r.share, c)}
              </div>
              <div className="num text-right">
                <div><b>{formatPct(rr?.share, 0)}</b> <span className="text-[10.5px] text-muted-foreground">{formatRate(rr?.bps, unit)}</span></div>
                {bar(rr?.share ?? null, c)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Compact rail card: current TX and RX shares, with the bond's effective hash policy. */
export function DistributionMini() {
  const selected = useApp((s) => s.selected);
  const meta = useApp((s) => s.meta);
  const bonds = useApp((s) => s.bonds);
  const { excludedMasters: excluded, members } = shareMembers(selected, meta);
  const relevant = bonds.filter((b) => selected.includes(b.name) || b.members.some((m) => selected.includes(m.name)));
  return (
    <Card>
      <CardHeader>
        <Split className="size-3.5 text-muted-foreground" />
        <CardTitle>Traffic distribution</CardTitle>
        <span className="ml-auto flex flex-wrap justify-end gap-1">
          {relevant.map((b) => (
            <PolicyBadge key={b.name} bond={b} />
          ))}
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        {members.length < 2 ? (
          <p className="text-xs text-muted-foreground">Select two or more interfaces (for example, the physical members of a bond) to compare how traffic is split.</p>
        ) : (
          <>
            <DualShareTable />
            <BalanceLine dir="tx" />
            <BalanceLine dir="rx" />
          </>
        )}
        {excluded.length > 0 && (
          <p className="flex gap-1.5 text-[11px] text-muted-foreground">
            <Info className="mt-px size-3 shrink-0" />
            {excluded.join(", ")} excluded from shares: its members are selected and would be counted twice.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Full distribution view: share-over-time for TX and RX plus a member table. */
export function DistributionView() {
  const theme = useChartTheme();
  const samples = useApp((s) => s.samples);
  const selected = useApp((s) => s.selected);
  const meta = useApp((s) => s.meta);
  const colorOf = useApp((s) => s.colorOf);
  const markers = useApp((s) => s.markers);
  const prefs = useApp((s) => s.prefs);
  const follow = useApp((s) => s.follow);
  const setFollow = useApp((s) => s.setFollow);
  const toast = useApp((s) => s.toast);
  const { members, excludedMasters } = shareMembers(selected, meta);
  const bands = useTestBands();
  const specs = useMemo(() => members.map((m) => ({ name: m, color: colorOf(m) })), [members.join(","), colorOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastT = samples.at(-1)?.t;
  const tx = useDistribution("tx");
  const rx = useDistribution("rx");

  const mk = (dir: Dir) => {
    const o = shareOption({ samples, members: specs, dir, theme, markers, bands }) as Record<string, unknown>;
    o.dataZoom = zoomOption(follow, lastT, prefs.windowS);
    return o;
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const txOpt = useMemo(() => mk("tx"), [samples, specs, theme, markers, bands, follow, lastT, prefs.windowS]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rxOpt = useMemo(() => mk("rx"), [samples, specs, theme, markers, bands, follow, lastT, prefs.windowS]);

  const onExport = (dir: Dir) => async (format: "png" | "svg") => {
    const opt = shareOption({ samples, members: specs, dir, theme, markers, bands, forExport: true, title: `Observed ${dir.toUpperCase()} traffic distribution`, subtitle: `Share of measured ${dir.toUpperCase()} bytes per interface · ${members.join(", ")}` });
    try {
      const p = await exportChart(opt, `zumi-distribution-${dir}`, format);
      if (p) toast({ kind: "success", title: "Chart exported", body: p });
    } catch (e) {
      toast({ kind: "error", title: "Export failed", body: errorMessage(e) });
    }
  };

  if (members.length < 2) {
    return (
      <Card className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        Select at least two interfaces to see how traffic is distributed between them. For a bond, select its physical members.
      </Card>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="grid min-h-0 flex-1 grid-rows-2 gap-3">
        <ChartCard title="TX share over time" summary="% of observed TX per interface · gaps = idle (<1 Mbps total)" onExport={onExport("tx")}>
          <EChart option={txOpt} group="live" onUserZoom={() => follow && setFollow(false)} />
        </ChartCard>
        <ChartCard title="RX share over time" summary="% of observed RX per interface · gaps = idle (<1 Mbps total)" onExport={onExport("rx")}>
          <EChart option={rxOpt} group="live" onUserZoom={() => follow && setFollow(false)} />
        </ChartCard>
      </div>
      <Card>
        <table className="w-full text-xs">
          <thead className="text-[11px] text-muted-foreground">
            <tr className="border-b">
              <th className="px-3.5 py-2 text-left font-medium">Interface</th>
              <th className="px-2 py-2 text-right font-medium">TX now</th>
              <th className="px-2 py-2 text-right font-medium">TX share</th>
              <th className="px-2 py-2 text-right font-medium">RX now</th>
              <th className="px-2 py-2 text-right font-medium">RX share</th>
              <th className="px-2 py-2 text-right font-medium">Link speed</th>
              <th className="px-3.5 py-2 text-right font-medium">TX util</th>
            </tr>
          </thead>
          <tbody className="num">
            {tx.rows.map((r, i) => (
              <tr key={r.name} className="border-b last:border-0">
                <td className="px-3.5 py-1.5">
                  <span className="mr-2 inline-block h-2.5 w-1 rounded-full align-middle" style={{ background: colorOf(r.name) }} />
                  {r.name}
                </td>
                <td className="px-2 py-1.5 text-right">{formatRate(r.bps, prefs.unit)}</td>
                <td className="px-2 py-1.5 text-right font-semibold">{formatPct(r.share)}</td>
                <td className="px-2 py-1.5 text-right">{formatRate(rx.rows[i]?.bps, prefs.unit)}</td>
                <td className="px-2 py-1.5 text-right font-semibold">{formatPct(rx.rows[i]?.share)}</td>
                <td className="px-2 py-1.5 text-right text-muted-foreground">{r.capacityBps ? formatRate(r.capacityBps) : "—"}</td>
                <td className="px-3.5 py-1.5 text-right">{formatPct(r.utilisation)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-start gap-2 border-t px-3.5 py-2 text-[11px] text-muted-foreground">
          <Info className="mt-px size-3 shrink-0" />
          <span>
            Shares are calculated from bytes the kernel counted on each interface. They are not derived from link capacity. A bond's aggregate capacity is shared across flows: each flow is hashed to one member, so a single connection cannot go faster than one link.
            {excludedMasters.length > 0 && ` ${excludedMasters.join(", ")} is excluded to avoid double counting.`}
          </span>
        </div>
      </Card>
    </div>
  );
}
