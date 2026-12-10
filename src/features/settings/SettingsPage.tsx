import { CheckCircle2, Copy, RefreshCw, XCircle } from "lucide-react";
import { useApp } from "@/store/app";
import { RATE_UNITS, type RateUnit } from "@/lib/units";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b py-2.5 last:border-0">
      <div>
        <Label className="text-[13px] text-foreground">{label}</Label>
        {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export function SettingsPage() {
  const prefs = useApp((s) => s.prefs);
  const setPrefs = useApp((s) => s.setPrefs);
  const system = useApp((s) => s.system);
  const refreshSystem = useApp((s) => s.refreshSystem);
  const toast = useApp((s) => s.toast);

  return (
    <div className="grid max-w-5xl gap-3 p-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Display & monitoring</CardTitle>
        </CardHeader>
        <CardContent className="py-1">
          <Row label="Theme">
            <ToggleGroup type="single" value={prefs.theme} onValueChange={(v) => v && setPrefs({ theme: v as "dark" | "light" })}>
              <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
              <ToggleGroupItem value="light">Light</ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <Row label="Throughput unit" hint="Decimal (SI): 1 Mbps = 10⁶ bit/s, 1 MB/s = 10⁶ byte/s">
            <ToggleGroup type="single" value={prefs.unit} onValueChange={(v) => v && setPrefs({ unit: v as RateUnit })}>
              {RATE_UNITS.map((u) => (
                <ToggleGroupItem key={u} value={u}>
                  {u === "auto" ? "Auto" : u}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Row>
          <Row label="Polling interval" hint="How often kernel counters are sampled">
            <ToggleGroup type="single" value={String(prefs.intervalMs)} onValueChange={(v) => v && setPrefs({ intervalMs: Number(v) })}>
              {[250, 500, 1000, 2000, 5000].map((ms) => (
                <ToggleGroupItem key={ms} value={String(ms)} className="num">
                  {ms < 1000 ? `${ms}ms` : `${ms / 1000}s`}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Row>
          <Row label="Default time window">
            <ToggleGroup type="single" value={String(prefs.windowS)} onValueChange={(v) => v && setPrefs({ windowS: Number(v) })}>
              {[30, 60, 300, 900].map((s) => (
                <ToggleGroupItem key={s} value={String(s)} className="num">
                  {s < 60 ? `${s}s` : `${s / 60}m`}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Row>
          <Row label="Record tests as sessions" hint="Save interface samples and iPerf3 results automatically when a test ends">
            <Switch checked={prefs.recordTests} onCheckedChange={(v) => setPrefs({ recordTests: v })} />
          </Row>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Dependencies</CardTitle>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={refreshSystem}>
            <RefreshCw /> Re-check
          </Button>
        </CardHeader>
        <CardContent className="space-y-2.5">
          {system?.dependencies.map((d) => (
            <div key={d.name} className="rounded-md border p-2.5 text-xs">
              <div className="flex items-center gap-2">
                {d.found ? <CheckCircle2 className="size-4 text-ok" /> : <XCircle className="size-4 text-bad" />}
                <span className="num font-medium">{d.name}</span>
                {d.version && <span className="num text-muted-foreground">{d.version}</span>}
                <span className="ml-auto text-[11px] text-muted-foreground">{d.found ? "available" : "missing"}</span>
              </div>
              {d.detail && <p className="mt-1 text-muted-foreground">{d.detail}</p>}
              {d.installHint && (
                <div className="mt-2 flex items-center gap-2">
                  <code className="num flex-1 rounded bg-muted px-2 py-1">{d.installHint}</code>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label="Copy command"
                    onClick={() => navigator.clipboard.writeText(d.installHint!).then(() => toast({ kind: "info", title: "Copied", body: d.installHint! }))}
                  >
                    <Copy />
                  </Button>
                </div>
              )}
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">Zumi never installs packages itself. Install missing tools with your package manager, then click Re-check.</p>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>About this system</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-x-8 text-xs md:grid-cols-2">
          {[
            ["Zumi", system?.appVersion],
            ["Distribution", system?.distro],
            ["Kernel", system?.kernel],
            ["Hostname", system?.hostname],
            ["User", system ? (system.uid === 0 ? "root (not required)" : `uid ${system.uid} (unprivileged)`) : null],
            ["iperf3 binary", system?.iperf3?.path],
          ].map(([k, v]) => (
            <div key={k as string} className="flex justify-between gap-3 border-b py-1.5">
              <span className="text-muted-foreground">{k}</span>
              <span className="num text-right">{v ?? "—"}</span>
            </div>
          ))}
          {system?.notes.map((n) => (
            <p key={n} className="mt-2 text-[11px] text-muted-foreground md:col-span-2">
              {n}
            </p>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
