import { Play, Square, Terminal, Trash2 } from "lucide-react";
import { useApp, isTestActive } from "@/store/app";
import { formatClock, formatRate } from "@/lib/units";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useState } from "react";
import { ProfilePicker, TestConfigForm } from "./TestConfigForm";
import { FinalResults, LiveStats, StatusBadge, TestError, TestProgress } from "./TestStatus";
import { IperfCard } from "@/features/dashboard/IperfCard";

function Profiles() {
  const profiles = useApp((s) => s.profiles);
  const applyProfile = useApp((s) => s.applyProfile);
  const deleteProfile = useApp((s) => s.deleteProfile);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server profiles</CardTitle>
        <span className="num ml-auto text-xs text-muted-foreground">{profiles.length}</span>
      </CardHeader>
      <div className="divide-y text-xs">
        {profiles.length === 0 && <p className="p-3.5 text-muted-foreground">No profiles yet. Configure a test and use the bookmark button to save it.</p>}
        {profiles.map((p) => (
          <div key={p.id} className="group flex items-center gap-2 px-3.5 py-2">
            <button className="min-w-0 flex-1 text-left" onClick={() => applyProfile(p)}>
              <div className="truncate font-medium">{p.name}</div>
              <div className="num truncate text-muted-foreground">
                {p.config.host}:{p.config.port} · {p.config.protocol.toUpperCase()} {p.config.direction} · {p.config.parallel}× · {p.config.durationS}s
              </div>
            </button>
            <Button variant="ghost" size="icon-sm" className="opacity-0 group-hover:opacity-100" onClick={() => deleteProfile(p.id)} aria-label={`Delete ${p.name}`}>
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function TestsPage() {
  const test = useApp((s) => s.test);
  const startTest = useApp((s) => s.startTest);
  const stopTest = useApp((s) => s.stopTest);
  const busy = useApp((s) => s.busy.test);
  const prefs = useApp((s) => s.prefs);
  const setPrefs = useApp((s) => s.setPrefs);
  const selected = useApp((s) => s.selected);
  const unit = prefs.unit;
  const active = isTestActive(test);
  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const last = test?.intervals.at(-1)?.report;

  return (
    <div className="grid gap-3 p-4 lg:grid-cols-[380px_minmax(0,1fr)]">
      <div className="space-y-3">
        <Card>
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ProfilePicker />
            <TestConfigForm />
            <div className="space-y-2 rounded-lg border p-2.5">
              <div className="flex items-center justify-between">
                <Label>Record as session</Label>
                <Switch checked={prefs.recordTests} onCheckedChange={(v) => setPrefs({ recordTests: v })} disabled={active} />
              </div>
              {prefs.recordTests && (
                <>
                  <Input className="h-7 text-xs" placeholder="Session label, e.g. xmit_hash_policy=layer3+4" value={label} onChange={(e) => setLabel(e.target.value)} disabled={active} />
                  <Input className="h-7 text-xs" placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} disabled={active} />
                </>
              )}
            </div>
            <div className="text-[11px] text-muted-foreground">
              Monitored interfaces: <span className="num text-foreground">{selected.join(", ") || "none"}</span>
            </div>
            {active ? (
              <Button variant="destructive" className="w-full" onClick={stopTest} disabled={test?.status === "stopping"}>
                <Square /> {test?.status === "stopping" ? "Stopping…" : "Stop test"}
              </Button>
            ) : (
              <Button className="w-full" onClick={() => startTest({ label: label || undefined, notes: notes || undefined })} disabled={busy}>
                <Play /> Start test
              </Button>
            )}
          </CardContent>
        </Card>
        <Profiles />
      </div>

      <div className="min-w-0 space-y-3">
        {!test ? (
          <Card className="p-8 text-center text-sm text-muted-foreground">No test has run yet in this session.</Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>
                  {test.config.host}:{test.config.port}
                </CardTitle>
                <StatusBadge status={test.status} />
                <span className="num ml-auto text-[11px] text-muted-foreground">
                  iperf3 {test.version} · {test.streaming ? "live JSON stream" : "final JSON only (legacy iperf3)"}
                </span>
              </CardHeader>
              <CardContent className="space-y-3">
                <TestProgress test={test} />
                <LiveStats test={test} />
                <TestError test={test} />
                {test.end && <FinalResults end={test.end} test={test} />}
                {test.command.length > 0 && (
                  <div className="num flex items-start gap-2 rounded-md bg-muted/60 p-2 text-[11px] break-all text-muted-foreground">
                    <Terminal className="mt-px size-3.5 shrink-0" />
                    {test.command.join(" ")}
                  </div>
                )}
              </CardContent>
            </Card>
            <IperfCard className="h-[260px]" />
            {last && last.streams.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Streams · last interval</CardTitle>
                </CardHeader>
                <table className="w-full text-xs">
                  <thead className="text-[11px] text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-3.5 py-1.5 text-left font-medium">Socket</th>
                      <th className="py-1.5 text-right font-medium">Bitrate</th>
                      <th className="py-1.5 text-right font-medium">Retransmits</th>
                      <th className="py-1.5 text-right font-medium">RTT</th>
                      <th className="px-3.5 py-1.5 text-right font-medium">cwnd</th>
                    </tr>
                  </thead>
                  <tbody className="num">
                    {last.streams.map((s) => (
                      <tr key={s.socket} className="border-b last:border-0">
                        <td className="px-3.5 py-1">{s.socket}</td>
                        <td className="py-1 text-right font-semibold">{formatRate(s.bps, unit)}</td>
                        <td className="py-1 text-right">{s.retransmits ?? "—"}</td>
                        <td className="py-1 text-right">{s.rttUs != null ? `${(s.rttUs / 1000).toFixed(2)} ms` : "—"}</td>
                        <td className="px-3.5 py-1 text-right">{s.sndCwnd != null ? `${(s.sndCwnd / 1024).toFixed(0)} KiB` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
            {test.log.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>iperf3 messages</CardTitle>
                </CardHeader>
                <div className="num max-h-48 overflow-auto p-3 text-[11px]">
                  {test.log.map((l, i) => (
                    <div key={i} className={l.level === "error" ? "text-bad" : l.level === "warn" ? "text-warn" : "text-muted-foreground"}>
                      {formatClock(l.t)} {l.message}
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </>
        )}
      </div>
    </div>
  );
}
