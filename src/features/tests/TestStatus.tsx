import { CheckCircle2, CircleStop, Loader2, XCircle } from "lucide-react";
import { useApp, isTestActive, type TestView } from "@/store/app";
import { useNow } from "@/hooks/useNow";
import { formatBytes, formatDuration, formatPct, formatRate } from "@/lib/units";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import type { EndReport, SumReport } from "@/lib/types";

const ERROR_HINTS: Record<string, string> = {
  connection_refused: "Nothing is listening on that port. Is `iperf3 -s` running on the server, and is the port open?",
  unreachable: "No route to the server. Check addressing, routing and the selected bind address/device.",
  timeout: "The server did not answer in time. A firewall may be dropping the traffic.",
  dns: "The server name could not be resolved.",
  server_busy: "The iperf3 server is already running a test. iperf3 servers handle one client at a time.",
  bind: "The bind address or device could not be used. Check that it belongs to this host.",
  permission: "The operating system denied the operation.",
  connection_lost: "The connection to the server was lost during the test.",
  unsupported_option: "The installed iperf3 does not support one of the selected options.",
};

export function StatusBadge({ status }: { status: TestView["status"] }) {
  switch (status) {
    case "starting":
    case "running":
    case "stopping":
      return (
        <Badge>
          <Loader2 className="animate-spin" /> {status}
        </Badge>
      );
    case "completed":
      return (
        <Badge variant="ok">
          <CheckCircle2 /> completed
        </Badge>
      );
    case "stopped":
      return (
        <Badge variant="warn">
          <CircleStop /> stopped
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="bad">
          <XCircle /> failed
        </Badge>
      );
  }
}

export function TestProgress({ test }: { test: TestView }) {
  const active = isTestActive(test);
  const now = useNow(250, active);
  const t0 = test.tConnected ?? test.tStarted;
  const elapsed = (test.tFinished ?? now) - t0;
  const total = test.config.durationS * 1000;
  const pct = test.status === "completed" ? 100 : Math.min(100, (elapsed / total) * 100);
  return (
    <div className="space-y-1.5">
      <Progress value={pct} indicatorClassName={test.status === "failed" ? "bg-bad" : test.status === "stopped" ? "bg-warn" : undefined} />
      <div className="num flex justify-between text-[11px] text-muted-foreground">
        <span>{formatDuration(Math.max(0, elapsed))} elapsed</span>
        <span>{active ? `${formatDuration(Math.max(0, total - elapsed))} left` : `of ${formatDuration(total)}`}</span>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">{label}</div>
      <div className="num truncate text-[15px] font-semibold">{value}</div>
      {sub && <div className="num truncate text-[10.5px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

export function LiveStats({ test }: { test: TestView }) {
  const unit = useApp((s) => s.prefs.unit);
  const ivs = test.intervals.filter((i) => !i.report.omitted);
  const last = test.intervals.at(-1)?.report;
  const avg = ivs.length ? ivs.reduce((a, i) => a + i.report.sum.bps, 0) / ivs.length : null;
  const retr = ivs.reduce((a, i) => a + (i.report.sum.retransmits ?? 0), 0);
  const isUdp = test.config.protocol === "udp";
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat label="Current" value={formatRate(last?.sum.bps, unit)} sub={last?.reverse ? `rev ${formatRate(last.reverse.bps, unit)}` : undefined} />
      <Stat label="Average" value={formatRate(avg, unit)} sub={`${ivs.length} intervals`} />
      {isUdp ? <Stat label="Packets" value={String(last?.sum.packets ?? "—")} sub="last interval" /> : <Stat label="Retransmits" value={String(retr)} sub={`${test.config.parallel} stream${test.config.parallel > 1 ? "s" : ""}`} />}
    </div>
  );
}

function SumRow({ label, s, unit }: { label: string; s: SumReport | null; unit: ReturnType<typeof useApp.getState>["prefs"]["unit"] }) {
  if (!s) return null;
  return (
    <tr className="border-b last:border-0">
      <td className="py-1 pr-2 text-muted-foreground">{label}</td>
      <td className="num py-1 text-right font-semibold">{formatRate(s.bps, unit)}</td>
      <td className="num py-1 text-right text-muted-foreground">{formatBytes(s.bytes)}</td>
      <td className="num py-1 text-right text-muted-foreground">
        {s.retransmits != null ? `${s.retransmits} retr` : s.lostPercent != null ? `${formatPct(s.lostPercent, 2)} loss` : ""}
      </td>
    </tr>
  );
}

export function FinalResults({ end, test }: { end: EndReport; test: TestView }) {
  const unit = useApp((s) => s.prefs.unit);
  const bidir = test.config.direction === "bidir";
  const udp = end.sum;
  return (
    <div className="space-y-2">
      <table className="w-full text-xs">
        <tbody>
          <SumRow label={bidir ? "Sent (c→s)" : "Sender"} s={end.sumSent} unit={unit} />
          <SumRow label={bidir ? "Received (c→s)" : "Receiver"} s={end.sumReceived} unit={unit} />
          {bidir && <SumRow label="Sent (s→c)" s={end.sumSentReverse} unit={unit} />}
          {bidir && <SumRow label="Received (s→c)" s={end.sumReceivedReverse} unit={unit} />}
          {!end.sumSent && <SumRow label="Total" s={udp} unit={unit} />}
        </tbody>
      </table>
      <div className="num flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
        {udp?.jitterMs != null && <span>jitter {udp.jitterMs.toFixed(3)} ms</span>}
        {udp?.lostPackets != null && <span>lost {udp.lostPackets}/{udp.packets}</span>}
        {end.cpu && <span>CPU local {end.cpu.hostTotal.toFixed(1)}% · remote {end.cpu.remoteTotal.toFixed(1)}%</span>}
        {end.senderCongestion && <span>cc {end.senderCongestion}</span>}
      </div>
    </div>
  );
}

export function TestError({ test }: { test: TestView }) {
  if (!test.error) return null;
  const hint = ERROR_HINTS[test.error.kind];
  return (
    <div className="rounded-md border border-bad/40 bg-bad/8 p-2.5 text-xs">
      <div className="font-medium text-bad">{test.error.message}</div>
      {hint && <div className="mt-1 text-muted-foreground">{hint}</div>}
    </div>
  );
}
