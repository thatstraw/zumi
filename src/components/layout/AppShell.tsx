import type { ReactNode } from "react";
import { Activity, CircleDot, FlaskConical, Gauge, History, Moon, Network, Settings, Sun, TriangleAlert, X } from "lucide-react";
import { useApp, isTestActive, type Page } from "@/store/app";
import { useNow } from "@/hooks/useNow";
import { formatClock, formatDuration } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { StatusDot } from "@/components/StatusDot";
import { cn } from "@/lib/utils";

const NAV: { id: Page; label: string; icon: typeof Activity }[] = [
  { id: "dashboard", label: "Dashboard", icon: Activity },
  { id: "interfaces", label: "Interfaces", icon: Network },
  { id: "tests", label: "iPerf3 Tests", icon: Gauge },
  { id: "sessions", label: "Sessions", icon: History },
  { id: "settings", label: "Settings", icon: Settings },
];

function Logo() {
  return (
    <div className="flex items-center gap-2.5 px-1">
      <img src="/zumi.svg" alt="" className="size-7" />
      <span className="text-[15px] font-semibold tracking-[0.18em]">ZUMI</span>
    </div>
  );
}

function Sidebar() {
  const page = useApp((s) => s.page);
  const setPage = useApp((s) => s.setPage);
  const system = useApp((s) => s.system);
  const mock = useApp((s) => s.mock);
  const iperf = system?.iperf3;
  return (
    <aside className="flex w-[196px] shrink-0 flex-col border-r bg-sidebar">
      <div className="flex h-12 items-center border-b px-3.5">
        <Logo />
      </div>
      <nav className="flex flex-col gap-0.5 p-2">
        {NAV.map((n) => (
          <button
            key={n.id}
            onClick={() => setPage(n.id)}
            className={cn(
              "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              page === n.id && "bg-accent text-foreground",
            )}
          >
            <n.icon className={cn("size-4", page === n.id && "text-primary")} />
            {n.label}
          </button>
        ))}
      </nav>
      <div className="mt-auto space-y-2 p-3 text-[11px] text-muted-foreground">
        {mock && (
          <div className="flex items-center gap-1.5 rounded-md border border-warn/40 bg-warn/10 px-2 py-1.5 font-medium text-warn">
            <FlaskConical className="size-3.5" /> MOCK DATA (dev only)
          </div>
        )}
        {system && !iperf && (
          <button onClick={() => setPage("settings")} className="flex w-full items-center gap-1.5 rounded-md border border-bad/40 bg-bad/10 px-2 py-1.5 text-left font-medium text-bad">
            <TriangleAlert className="size-3.5 shrink-0" /> iperf3 not found
          </button>
        )}
        {iperf && (
          <div className="flex items-center justify-between">
            <span>iperf3</span>
            <span className="num">{iperf.version}</span>
          </div>
        )}
        {system?.kernel && (
          <div className="flex items-center justify-between gap-2">
            <span>kernel</span>
            <span className="num truncate">{system.kernel}</span>
          </div>
        )}
      </div>
    </aside>
  );
}

function TopBar() {
  const now = useNow(1000);
  const monitor = useApp((s) => s.monitor);
  const test = useApp((s) => s.test);
  const recording = useApp((s) => s.recording);
  const theme = useApp((s) => s.prefs.theme);
  const setPrefs = useApp((s) => s.setPrefs);
  const system = useApp((s) => s.system);
  const page = useApp((s) => s.page);
  const active = isTestActive(test);
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-card/60 px-4 backdrop-blur">
      <h1 className="text-sm font-semibold">{NAV.find((n) => n.id === page)?.label}</h1>
      {system?.hostname && <span className="num rounded-md border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">{system.hostname}</span>}
      <div className="ml-auto flex items-center gap-2 text-xs">
        <span className={cn("flex items-center gap-1.5 rounded-md border px-2 py-1", monitor.running ? "text-foreground" : "text-muted-foreground")}>
          <StatusDot tone={monitor.running ? "signal" : "muted"} pulse={monitor.running} />
          {monitor.running ? (
            <>
              Monitoring <span className="num">{monitor.interfaces.length}</span> · <span className="num">{monitor.intervalMs / 1000}s</span>
            </>
          ) : (
            "Monitor idle"
          )}
        </span>
        {active && test && (
          <span className="flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-primary">
            <Gauge className="size-3.5" /> iPerf3 {test.status} ·{" "}
            <span className="num">{formatDuration(now - (test.tConnected ?? test.tStarted))}</span>
          </span>
        )}
        {recording.active && (
          <span className="flex items-center gap-1.5 rounded-md border border-bad/40 bg-bad/10 px-2 py-1 text-bad">
            <CircleDot className="live-dot size-3.5" /> REC <span className="num">{formatDuration(now - (recording.startedAt ?? now))}</span>
          </span>
        )}
        <Tip label={theme === "dark" ? "Light theme" : "Dark theme"}>
          <Button variant="outline" size="icon-sm" onClick={() => setPrefs({ theme: theme === "dark" ? "light" : "dark" })} aria-label="Toggle theme">
            {theme === "dark" ? <Sun /> : <Moon />}
          </Button>
        </Tip>
        <span className="num w-[68px] text-right text-[12px] text-muted-foreground">{formatClock(now)}</span>
      </div>
    </header>
  );
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[340px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cn(
            "pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-popover p-3 text-sm shadow-lg",
            t.kind === "error" && "border-bad/50",
            t.kind === "success" && "border-ok/40",
          )}
        >
          <StatusDot tone={t.kind === "error" ? "bad" : t.kind === "success" ? "ok" : "signal"} className="mt-1.5" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{t.title}</div>
            {t.body && <div className="mt-0.5 break-words text-xs text-muted-foreground">{t.body}</div>}
          </div>
          <button onClick={() => dismiss(t.id)} className="text-muted-foreground hover:text-foreground" aria-label="Dismiss">
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="min-h-0 flex-1 overflow-auto">{children}</main>
      </div>
      <Toasts />
    </div>
  );
}
