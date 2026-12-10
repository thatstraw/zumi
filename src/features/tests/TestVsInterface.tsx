import { Info } from "lucide-react";
import { reconcile } from "@/lib/reconcile";
import type { Direction, IntervalReport, MonitorSample } from "@/lib/types";
import { formatPct, formatRate, type RateUnit } from "@/lib/units";
import { Tip } from "@/components/ui/tooltip";

interface Props {
  intervals: { tStart: number; tEnd: number; report: IntervalReport }[];
  samples: MonitorSample[];
  members: string[];
  direction: Direction;
  unit: RateUnit;
  compact?: boolean;
}

function signed(v: number | null) {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${formatPct(v)}`;
}

/**
 * Test throughput (iPerf3 payload) vs interface throughput (all bytes on the
 * wire on the measured interfaces) over the same window, plus the background
 * measured just before the test.
 */
export function TestVsInterface({ intervals, samples, members, direction, unit, compact }: Props) {
  const rows = reconcile(intervals, samples, members, direction);
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5">
      <table className="w-full text-xs">
        <thead className="text-[10.5px] text-muted-foreground">
          <tr className="border-b">
            <th className="py-1 text-left font-medium">Dir</th>
            <th className="py-1 text-right font-medium">
              <Tip label="Average payload rate reported by iPerf3 (goodput). Excludes headers and retransmitted bytes.">
                <span className="cursor-help underline decoration-dotted underline-offset-2">iPerf3 payload</span>
              </Tip>
            </th>
            <th className="py-1 text-right font-medium">
              <Tip label={`All bytes counted by the kernel on ${members.join(", ")} during the test window: payload plus headers, ACKs, retransmissions and any other traffic.`}>
                <span className="cursor-help underline decoration-dotted underline-offset-2">Interfaces</span>
              </Tip>
            </th>
            <th className="py-1 text-right font-medium">Diff</th>
            {!compact && (
              <th className="py-1 text-right font-medium">
                <Tip label="Average rate on the same interfaces in the 10 s before the test started: traffic that is not from the test.">
                  <span className="cursor-help underline decoration-dotted underline-offset-2">Background</span>
                </Tip>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="num">
          {rows.map((r) => (
            <tr key={r.dir} className="border-b last:border-0">
              <td className="py-1 font-medium">{r.dir.toUpperCase()}</td>
              <td className="py-1 text-right font-semibold">{formatRate(r.payloadBps, unit)}</td>
              <td className="py-1 text-right">{formatRate(r.wireBps, unit)}</td>
              <td className="py-1 text-right text-muted-foreground">{signed(r.diffPct)}</td>
              {!compact && <td className="py-1 text-right text-muted-foreground">{r.backgroundBps != null ? formatRate(r.backgroundBps, unit) : "not recorded"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {!compact && (
      <p className="flex gap-1.5 text-[10.5px] leading-snug text-muted-foreground">
        <Info className="mt-px size-3 shrink-0" />
        Interface counters include protocol headers (roughly 3–5% for TCP at 1500 MTU), ACKs, retransmissions and unrelated traffic, so they read higher than iPerf3's payload.
      </p>
      )}
    </div>
  );
}
