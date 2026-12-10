import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Columns2, Download, FileJson, FileSpreadsheet, FolderInput, Pencil, Trash2 } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import type { SessionData, SessionSummary } from "@/lib/types";
import { useApp } from "@/store/app";
import { formatDateTime, formatDuration, formatPct, formatRate } from "@/lib/units";
import { memberStats, analysisWindow } from "@/lib/sessionStats";
import { iperfOption, payloadOverlay, shareOption, throughputOption, type SeriesSpec } from "@/components/charts/options";
import { bandsFromMarkers } from "@/lib/reconcile";
import { PolicyBadge, shortPolicy } from "@/components/PolicyBadge";
import { TestVsInterface } from "@/features/tests/TestVsInterface";
import { EChart } from "@/components/charts/EChart";
import { exportChart } from "@/components/charts/exportChart";
import { useChartTheme } from "@/hooks/useChartTheme";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChartCard } from "@/features/dashboard/ChartCard";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const SLOT = (i: number) => `var(--series-${(i % 8) + 1})`;

/** Stable colours for a session's interfaces: the order they were recorded in. */
function specsFor(s: SessionData, names?: string[]): SeriesSpec[] {
  const aggregates = new Set(memberStats(s).excluded);
  return (names ?? s.interfaces).map((n) => ({ name: n, color: SLOT(s.interfaces.indexOf(n)), aggregate: aggregates.has(n) }));
}

function useSessionExport() {
  const toast = useApp((s) => s.toast);
  return async (fn: () => Promise<string | null>) => {
    try {
      const p = await fn();
      if (p) toast({ kind: "success", title: "Exported", body: p });
    } catch (e) {
      toast({ kind: "error", title: "Export failed", body: errorMessage(e) });
    }
  };
}

function OutcomeBadge({ o }: { o: SessionSummary["outcome"] }) {
  if (!o) return <Badge variant="outline">monitoring</Badge>;
  return <Badge variant={o === "completed" ? "ok" : o === "stopped" ? "warn" : "bad"}>{o}</Badge>;
}

// ------------------------------------------------------------------ viewer

function SessionCharts({ s, compact = false, dir }: { s: SessionData; compact?: boolean; dir: "tx" | "rx" }) {
  const theme = useChartTheme();
  const unit = useApp((st) => st.prefs.unit);
  const run = useSessionExport();
  const [a] = analysisWindow(s);
  const origin = s.iperf?.tStarted ?? a;
  const { members } = useMemo(() => memberStats(s), [s]);
  const specs = useMemo(() => specsFor(s), [s]);
  const memberSpecs = useMemo(() => specsFor(s, members), [s, members]);
  const bands = useMemo(() => bandsFromMarkers(s.markers), [s]);
  const xMin = Math.floor(((s.samples[0]?.t ?? origin) - origin) / 1000);
  const xMax = Math.ceil(((s.samples.at(-1)?.t ?? origin) - origin) / 1000);
  const rel = { relativeTo: origin, xMin, xMax, markers: s.markers, bands };
  const overlay = (d: "tx" | "rx") => (s.iperf ? payloadOverlay(s.iperf.intervals, s.iperf.config.direction, d, theme) : undefined);
  const thr = useMemo(() => throughputOption({ samples: s.samples, series: specs, dir, unit, theme, overlay: overlay(dir), ...rel }), [s, dir, unit, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const shareTx = useMemo(() => shareOption({ samples: s.samples, members: memberSpecs, dir: "tx", theme, ...rel }), [s, theme, memberSpecs]); // eslint-disable-line react-hooks/exhaustive-deps
  const shareRx = useMemo(() => shareOption({ samples: s.samples, members: memberSpecs, dir: "rx", theme, ...rel }), [s, theme, memberSpecs]); // eslint-disable-line react-hooks/exhaustive-deps
  const ip = useMemo(() => (s.iperf?.intervals.length ? iperfOption({ intervals: s.iperf.intervals, unit, theme, perStream: false, ...rel }) : null), [s, unit, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const policy = s.bonds.map((b) => `${b.name} xmit_hash_policy=${shortPolicy(b.xmit_hash_policy)}`).join(", ");
  const sub = `${s.label} · ${formatDateTime(s.startedAt)} · ${s.iperf ? `${s.iperf.config.host} ${s.iperf.config.protocol.toUpperCase()} ${s.iperf.config.direction} ×${s.iperf.config.parallel}` : "monitoring only"}${policy ? " · " + policy : ""}`;
  const exp = (kind: "thr" | "sharetx" | "sharerx" | "ip") => (format: "png" | "svg") =>
    run(() =>
      exportChart(
        kind === "thr"
          ? throughputOption({ samples: s.samples, series: specs, dir, unit, theme, overlay: overlay(dir), ...rel, xMin: undefined, xMax: undefined, forExport: true, title: `${dir.toUpperCase()} throughput per interface`, subtitle: sub })
          : kind === "ip"
            ? iperfOption({ intervals: s.iperf!.intervals, unit, theme, perStream: false, ...rel, xMin: undefined, xMax: undefined, forExport: true, title: "iPerf3 reported throughput (payload)", subtitle: sub })
            : shareOption({ samples: s.samples, members: memberSpecs, dir: kind === "sharetx" ? "tx" : "rx", theme, ...rel, xMin: undefined, xMax: undefined, forExport: true, title: `Observed ${kind === "sharetx" ? "TX" : "RX"} distribution`, subtitle: sub }),
        `zumi-${s.label}-${kind === "thr" ? `${dir}-throughput` : kind}`,
        format,
      ),
    );
  const h = compact ? "h-[210px]" : "h-[250px]";
  const hs = compact ? "h-[180px]" : "h-[210px]";
  const g = `session-${s.id}-${compact ? "c" : "v"}`;
  return (
    <div className="space-y-3">
      <ChartCard className={h} title={`${dir.toUpperCase()} throughput`} summary={`interface counters · dashed = iPerf3 payload · T = time from test start`} onExport={exp("thr")}>
        <EChart option={thr} group={g} />
      </ChartCard>
      {members.length >= 2 && (
        <div className={compact ? "space-y-3" : "grid gap-3 2xl:grid-cols-2"}>
          <ChartCard className={hs} title="TX share" summary="% of observed transmit" onExport={exp("sharetx")}>
            <EChart option={shareTx} group={g} />
          </ChartCard>
          <ChartCard className={hs} title="RX share" summary="% of observed receive" onExport={exp("sharerx")}>
            <EChart option={shareRx} group={g} />
          </ChartCard>
        </div>
      )}
      {ip && (
        <ChartCard className={compact ? "h-[170px]" : "h-[200px]"} title="iPerf3 timeline" summary="payload reported by iPerf3" onExport={exp("ip")}>
          <EChart option={ip} group={g} />
        </ChartCard>
      )}
    </div>
  );
}

function StatsTable({ s }: { s: SessionData }) {
  const unit = useApp((st) => st.prefs.unit);
  const { stats, excluded } = useMemo(() => memberStats(s), [s]);
  return (
    <div>
      <table className="w-full text-xs">
        <thead className="text-[11px] text-muted-foreground">
          <tr className="border-b">
            <th className="py-1.5 text-left font-medium">Interface</th>
            <th className="py-1.5 text-right font-medium">Avg TX</th>
            <th className="py-1.5 text-right font-medium">TX share</th>
            <th className="py-1.5 text-right font-medium">Avg RX</th>
            <th className="py-1.5 text-right font-medium">RX share</th>
          </tr>
        </thead>
        <tbody className="num">
          {stats.map((m) => (
            <tr key={m.name} className="border-b last:border-0">
              <td className="py-1">
                <span className="mr-1.5 inline-block h-2.5 w-1 rounded-full align-middle" style={{ background: SLOT(s.interfaces.indexOf(m.name)) }} />
                {m.name}
              </td>
              <td className="py-1 text-right">{formatRate(m.avgTxBps, unit)}</td>
              <td className="py-1 text-right font-semibold">{formatPct(m.txShare)}</td>
              <td className="py-1 text-right">{formatRate(m.avgRxBps, unit)}</td>
              <td className="py-1 text-right font-semibold">{formatPct(m.rxShare)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        {s.iperf ? "Averaged over the iPerf3 test window." : "Averaged over the whole recording."} Shares are byte-weighted from kernel counters.
        {excluded.length > 0 && ` ${excluded.join(", ")} excluded (members selected).`}
      </p>
    </div>
  );
}

function SessionMeta({ s }: { s: SessionData }) {
  const unit = useApp((st) => st.prefs.unit);
  const ip = s.iperf;
  const end = ip?.end;
  const main = end?.sumReceived ?? end?.sum ?? end?.sumSent;
  const rows: [string, string][] = [
    ["Recorded", `${formatDateTime(s.startedAt)} · ${formatDuration((s.endedAt ?? s.startedAt) - s.startedAt)}`],
    ["Host", `${s.hostname ?? "—"} · kernel ${s.kernel ?? "—"}`],
    ["Interfaces", s.interfaces.join(", ")],
    ["Samples", `${s.samples.length} @ ${s.intervalMs} ms${s.truncated ? " (truncated)" : ""}`],
    ...s.bonds.map((b): [string, string] => [`Bond ${b.name}`, `${b.mode ?? "?"} · ${b.xmit_hash_policy ?? "?"}`]),
  ];
  if (ip) {
    rows.push(["iPerf3", `${ip.config.host}:${ip.config.port} · ${ip.config.protocol.toUpperCase()} ${ip.config.direction} · ${ip.config.parallel} streams · ${ip.config.durationS}s`]);
    rows.push(["Result", `${ip.outcome ?? "—"}${main ? ` · ${formatRate(main.bps, unit)}` : ""}${end?.sumSent?.retransmits != null ? ` · ${end.sumSent.retransmits} retr` : ""}`]);
    if (ip.error) rows.push(["Error", ip.error.message]);
  }
  return (
    <div className="space-y-0.5 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 border-b py-1 last:border-0">
          <span className="shrink-0 text-muted-foreground">{k}</span>
          <span className="num text-right break-all">{v}</span>
        </div>
      ))}
    </div>
  );
}

function ExportMenu({ s }: { s: SessionSummary }) {
  const run = useSessionExport();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <Download /> Export
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>Session data</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => run(() => api.exportSession(s.id, "json"))}>
          <FileJson /> Full session (JSON)
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run(() => api.exportSession(s.id, "csv"))}>
          <FileSpreadsheet /> Interface samples (CSV)
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run(() => api.exportSession(s.id, "iperf_csv"))}>
          <FileSpreadsheet /> iPerf3 intervals (CSV)
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="px-2 py-1 text-[11px] text-muted-foreground">Charts: use the ⤓ on each chart</div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EditDialog({ s, open, onOpenChange, onSaved }: { s: SessionSummary; open: boolean; onOpenChange: (o: boolean) => void; onSaved: () => void }) {
  const [label, setLabel] = useState(s.label);
  const [notes, setNotes] = useState(s.notes);
  const toast = useApp((st) => st.toast);
  useEffect(() => {
    setLabel(s.label);
    setNotes(s.notes);
  }, [s, open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit session</DialogTitle>
        </DialogHeader>
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label, e.g. layer2" />
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes: switch config, cabling, kernel…" rows={4} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!label.trim()}
            onClick={async () => {
              try {
                await api.sessionUpdate(s.id, label, notes);
                onOpenChange(false);
                onSaved();
              } catch (e) {
                toast({ kind: "error", title: "Not saved", body: errorMessage(e) });
              }
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SessionViewer({ summary, onBack, onChanged }: { summary: SessionSummary; onBack: () => void; onChanged: () => void }) {
  const [data, setData] = useState<SessionData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [dir, setDir] = useState<"tx" | "rx">("tx");
  const unit = useApp((st) => st.prefs.unit);
  const load = () => api.sessionGet(summary.id).then(setData).catch((e) => setErr(errorMessage(e)));
  useEffect(() => {
    load();
  }, [summary.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Sessions
        </Button>
        <h2 className="truncate text-sm font-semibold">{data?.label ?? summary.label}</h2>
        <OutcomeBadge o={summary.outcome} />
        {data?.bonds.map((b) => (
          <PolicyBadge key={b.name} bond={b} atEnd={data.bondsAtEnd?.find((e) => e.name === b.name) ?? null} />
        ))}
        <div className="ml-auto flex items-center gap-2">
          <ToggleGroup type="single" value={dir} onValueChange={(v) => v && setDir(v as "tx" | "rx")}>
            <ToggleGroupItem value="tx">TX</ToggleGroupItem>
            <ToggleGroupItem value="rx">RX</ToggleGroupItem>
          </ToggleGroup>
          <Button variant="outline" size="sm" onClick={() => setEdit(true)}>
            <Pencil /> Label &amp; notes
          </Button>
          <ExportMenu s={summary} />
        </div>
      </div>
      {err && <Card className="p-4 text-sm text-bad">{err}</Card>}
      {data && (
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
          <SessionCharts s={data} dir={dir} />
          <div className="space-y-3">
            <Card>
              <CardHeader><CardTitle>Distribution</CardTitle></CardHeader>
              <CardContent><StatsTable s={data} /></CardContent>
            </Card>
            {data.iperf && data.iperf.intervals.length > 0 && (
              <Card>
                <CardHeader><CardTitle>Test vs interface throughput</CardTitle></CardHeader>
                <CardContent>
                  <TestVsInterface intervals={data.iperf.intervals} samples={data.samples} members={memberStats(data).members} direction={data.iperf.config.direction} unit={unit} />
                </CardContent>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Details</CardTitle></CardHeader>
              <CardContent>
                <SessionMeta s={data} />
                {data.notes && <p className="mt-3 rounded-md bg-muted/60 p-2 text-xs whitespace-pre-wrap">{data.notes}</p>}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      <EditDialog s={{ ...summary, label: data?.label ?? summary.label, notes: data?.notes ?? summary.notes }} open={edit} onOpenChange={setEdit} onSaved={() => { load(); onChanged(); }} />
    </div>
  );
}

// ------------------------------------------------------------------ comparison

function CompareView({ ids, sessions, onBack }: { ids: [string, string]; sessions: SessionSummary[]; onBack: () => void }) {
  const [data, setData] = useState<(SessionData | null)[]>([null, null]);
  const [dir, setDir] = useState<"tx" | "rx">("tx");
  const unit = useApp((s) => s.prefs.unit);
  useEffect(() => {
    Promise.all(ids.map((id) => api.sessionGet(id))).then(setData).catch(() => {});
  }, [ids]);
  const stats = data.map((d) => (d ? memberStats(d) : null));
  const allMembers = Array.from(new Set(stats.flatMap((s) => s?.members ?? [])));
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Sessions
        </Button>
        <h2 className="text-sm font-semibold">Compare sessions</h2>
        <ToggleGroup type="single" value={dir} onValueChange={(v) => v && setDir(v as "tx" | "rx")} className="ml-auto">
          <ToggleGroupItem value="tx">TX</ToggleGroupItem>
          <ToggleGroupItem value="rx">RX</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <Card>
        <table className="w-full text-xs">
          <thead className="text-[11px] text-muted-foreground">
            <tr className="border-b">
              <th className="w-[190px] px-3.5 py-2 text-left font-medium">Metric</th>
              {ids.map((id, i) => (
                <th key={id} className="px-3.5 py-2 text-right font-medium">
                  <div className="text-foreground">{data[i]?.label ?? sessions.find((s) => s.id === id)?.label}</div>
                  <div className="mt-1 flex flex-wrap justify-end gap-1">
                    {data[i]?.bonds.map((b) => (
                      <PolicyBadge key={b.name} bond={b} atEnd={data[i]!.bondsAtEnd?.find((e) => e.name === b.name) ?? null} />
                    ))}
                    {data[i] && !data[i]!.bonds.length && <span className="font-normal">no bond recorded</span>}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="num">
            <tr className="border-b">
              <td className="px-3.5 py-1.5 text-muted-foreground">Test</td>
              {data.map((d, i) => <td key={i} className="px-3.5 py-1.5 text-right">{d?.iperf ? `${d.iperf.config.parallel} × ${d.iperf.config.protocol.toUpperCase()} ${d.iperf.config.direction} → ${d.iperf.config.host}` : "—"}</td>)}
            </tr>
            <tr className="border-b">
              <td className="px-3.5 py-1.5 text-muted-foreground">iPerf3 payload (result)</td>
              {data.map((d, i) => {
                const e = d?.iperf?.end;
                const m = e?.sumReceived ?? e?.sum ?? e?.sumSent;
                return <td key={i} className="px-3.5 py-1.5 text-right font-semibold">{m ? formatRate(m.bps, unit) : "—"}</td>;
              })}
            </tr>
            {(["tx", "rx"] as const).flatMap((d) =>
              allMembers.map((m) => (
                <tr key={`${d}-${m}`} className={`border-b ${d === "rx" && m === allMembers[0] ? "border-t-2" : ""}`}>
                  <td className="px-3.5 py-1.5 text-muted-foreground">
                    {m} · <span className="font-medium text-foreground">{d.toUpperCase()}</span> share
                  </td>
                  {stats.map((st, i) => {
                    const r = st?.stats.find((x) => x.name === m);
                    return (
                      <td key={i} className="px-3.5 py-1.5 text-right">
                        <b>{formatPct(d === "tx" ? r?.txShare : r?.rxShare)}</b> <span className="text-muted-foreground">({formatRate(d === "tx" ? r?.avgTxBps : r?.avgRxBps, unit)})</span>
                      </td>
                    );
                  })}
                </tr>
              )),
            )}
            <tr>
              <td className="px-3.5 py-1.5 align-top text-muted-foreground">Payload vs interfaces</td>
              {data.map((d, i) => (
                <td key={i} className="px-3.5 py-1.5">
                  {d?.iperf?.intervals.length ? <TestVsInterface intervals={d.iperf.intervals} samples={d.samples} members={stats[i]?.members ?? []} direction={d.iperf.config.direction} unit={unit} compact /> : "—"}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        <p className="border-t px-3.5 py-2 text-[11px] text-muted-foreground">
          Shares are byte-weighted over each test window and come from kernel counters on the members. The bond master is excluded when its members are recorded. The hash policy shown is the one in effect at the time of recording. A ⚠ badge means it changed during that recording. Interface rates include protocol headers, ACKs, retransmissions and unrelated traffic, so they read higher than iPerf3's payload.
        </p>
      </Card>
      <div className="grid gap-3 lg:grid-cols-2">
        {data.map((d, i) =>
          d ? (
            <div key={d.id} className="min-w-0 space-y-2">
              <div className="truncate px-1 text-sm font-semibold">{d.label}</div>
              <SessionCharts s={d} compact dir={dir} />
            </div>
          ) : (
            <Card key={i} className="p-6 text-sm text-muted-foreground">Loading…</Card>
          ),
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ list

export function SessionsPage() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [compare, setCompare] = useState<[string, string] | null>(null);
  const lastSaved = useApp((s) => s.lastSaved);
  const navSeq = useApp((s) => s.navSeq);
  const toast = useApp((s) => s.toast);
  const unit = useApp((s) => s.prefs.unit);
  useEffect(() => {
    setOpen(null);
    setCompare(null);
  }, [navSeq]);
  const reload = () => api.sessionsList().then(setSessions).catch((e) => toast({ kind: "error", title: "Could not load sessions", body: errorMessage(e) }));
  useEffect(() => {
    reload();
  }, [lastSaved]); // eslint-disable-line react-hooks/exhaustive-deps

  const summary = sessions.find((s) => s.id === open);
  if (compare) return <CompareView ids={compare} sessions={sessions} onBack={() => setCompare(null)} />;
  if (summary) return <SessionViewer summary={summary} onBack={() => setOpen(null)} onChanged={reload} />;

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-muted-foreground">Sessions are saved automatically when a recorded test ends. Select two to compare them side by side.</p>
        <div className="ml-auto flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                const s = await api.sessionImport();
                if (s) {
                  toast({ kind: "success", title: "Session imported", body: s.label });
                  reload();
                }
              } catch (e) {
                toast({ kind: "error", title: "Import failed", body: errorMessage(e) });
              }
            }}
          >
            <FolderInput /> Import JSON
          </Button>
          <Button size="sm" disabled={picked.length !== 2} onClick={() => setCompare([picked[0], picked[1]])}>
            <Columns2 /> Compare {picked.length}/2
          </Button>
        </div>
      </div>
      <Card className="overflow-hidden">
        {sessions.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No recorded sessions yet. Run a test with “Record session” enabled, or use Record on the dashboard.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-[11px] text-muted-foreground">
              <tr className="border-b">
                <th className="w-9 py-2 pl-3.5" />
                <th className="py-2 text-left font-medium">Label</th>
                <th className="py-2 text-left font-medium">Recorded</th>
                <th className="py-2 text-left font-medium">Interfaces</th>
                <th className="py-2 text-left font-medium">Test</th>
                <th className="py-2 text-left font-medium">Hash policy</th>
                <th className="py-2 text-right font-medium">Result</th>
                <th className="py-2 pr-3.5 text-right font-medium" />
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id} className="group cursor-pointer border-b last:border-0 hover:bg-accent/40" onClick={() => setOpen(s.id)}>
                  <td className="py-1.5 pl-3.5" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={picked.includes(s.id)}
                      onCheckedChange={(v) => setPicked(v ? [...picked.filter((p) => p !== s.id), s.id].slice(-2) : picked.filter((p) => p !== s.id))}
                      aria-label={`Select ${s.label} for comparison`}
                    />
                  </td>
                  <td className="py-1.5 font-medium">
                    {s.label}
                    {s.notes && <div className="max-w-[260px] truncate text-[11px] font-normal text-muted-foreground">{s.notes}</div>}
                  </td>
                  <td className="num py-1.5 text-muted-foreground">
                    {formatDateTime(s.startedAt)}
                    <span className="ml-1 opacity-70">({formatDuration((s.endedAt ?? s.startedAt) - s.startedAt)})</span>
                  </td>
                  <td className="num py-1.5">{s.interfaces.join(", ")}</td>
                  <td className="py-1.5">
                    {s.iperfHost ? (
                      <span className="num">{s.protocol} {s.direction} ×{s.parallel} → {s.iperfHost}</span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}{" "}
                    <OutcomeBadge o={s.outcome} />
                  </td>
                  <td className="num py-1.5">
                    {s.hashPolicies.length ? (
                      <span className="flex flex-wrap gap-1">
                        {s.hashPolicies.map((p) => (
                          <Badge key={p} variant={s.hashPolicyChanged ? "warn" : "secondary"} className="font-normal">
                            {p.replace(/\s*\(\d+\)$/, "")}
                            {s.hashPolicyChanged && " (changed)"}
                          </Badge>
                        ))}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="num py-1.5 text-right font-semibold">{formatRate(s.iperfBps, unit)}</td>
                  <td className="py-1.5 pr-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="opacity-0 group-hover:opacity-100"
                      aria-label="Delete session"
                      onClick={async () => {
                        if (!window.confirm(`Delete session “${s.label}”? This cannot be undone.`)) return;
                        await api.sessionDelete(s.id).catch(() => {});
                        setPicked(picked.filter((p) => p !== s.id));
                        reload();
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
