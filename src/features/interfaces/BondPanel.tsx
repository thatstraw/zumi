import { ConnectionEditor } from "./ConnectionEditor";
import { Info, Link2 } from "lucide-react";
import type { BondInfo } from "@/lib/types";
import { useApp } from "@/store/app";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusDot } from "@/components/StatusDot";

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  if (v == null || v === "") return null;
  return (
    <div className="flex justify-between gap-3 border-b py-1 text-xs last:border-0">
      <span className="text-muted-foreground">{k}</span>
      <span className="num text-right">{v}</span>
    </div>
  );
}

/** Read-only view of the Linux bonding driver state for one bond. */
export function BondPanel({ bond }: { bond: BondInfo }) {
  const setSelected = useApp((s) => s.setSelected);
  const selected = useApp((s) => s.selected);
  const meta = useApp((s) => s.meta);
  const members = bond.members.map((m) => m.name);
  const allSelected = members.length > 0 && members.every((m) => selected.includes(m));
  const isLacp = bond.mode?.includes("802.3ad");

  return (
    <Card>
      <CardHeader>
        <Link2 className="size-3.5 text-muted-foreground" />
        <CardTitle className="num">{bond.name}</CardTitle>
        <Badge variant="outline">{bond.mode ?? "unknown mode"}</Badge>
        <Badge variant={bond.mii_status === "up" ? "ok" : "bad"}>MII {bond.mii_status ?? "?"}</Badge>
        <Button
          size="sm"
          variant={allSelected ? "secondary" : "default"}
          className="ml-auto"
          disabled={!members.length}
          onClick={() => setSelected(allSelected ? selected.filter((s) => !members.includes(s)) : [...selected.filter((s) => s !== bond.name), ...members.filter((m) => !selected.includes(m))])}
        >
          {allSelected ? "Members selected" : "Monitor members"}
        </Button>
        <ConnectionEditor ifname={bond.name} />
      </CardHeader>
      <CardContent className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <div>
          <Row k="Transmit hash policy" v={bond.xmit_hash_policy} />
          <Row k="MII polling" v={bond.mii_polling_ms != null ? `${bond.mii_polling_ms} ms` : null} />
          <Row k="Up / down delay" v={bond.up_delay_ms != null ? `${bond.up_delay_ms} / ${bond.down_delay_ms ?? 0} ms` : null} />
          <Row k="Active slave" v={bond.currently_active_slave} />
          {isLacp && (
            <>
              <Row k="LACP active" v={bond.lacp_active} />
              <Row k="LACP rate" v={bond.lacp_rate} />
              <Row k="Aggregator selection" v={bond.ad_select} />
              <Row k="Min links" v={bond.min_links} />
              <Row k="Active aggregator" v={bond.active_aggregator_id} />
              {bond.active_aggregator.filter((kv) => kv.key !== "Aggregator ID").map((kv) => (
                <Row key={kv.key} k={kv.key} v={kv.value} />
              ))}
              {bond.lacp_info.map((kv) => (
                <Row key={kv.key} k={kv.key} v={kv.value} />
              ))}
            </>
          )}
          {bond.general.map((kv) => (
            <Row key={kv.key} k={kv.key} v={kv.value} />
          ))}
        </div>
        <div className="min-w-0 space-y-2">
          <table className="w-full text-xs">
            <thead className="text-[11px] text-muted-foreground">
              <tr className="border-b">
                <th className="py-1.5 text-left font-medium">Member</th>
                <th className="py-1.5 text-left font-medium">MII</th>
                <th className="py-1.5 text-left font-medium">Speed / duplex</th>
                {isLacp && <th className="py-1.5 text-left font-medium">Aggregator</th>}
                {isLacp && <th className="py-1.5 text-left font-medium">Churn (actor/partner)</th>}
                <th className="py-1.5 text-right font-medium">Link failures</th>
              </tr>
            </thead>
            <tbody className="num">
              {bond.members.map((m) => {
                const inActiveAgg = bond.active_aggregator_id && m.aggregator_id === bond.active_aggregator_id;
                return (
                  <tr key={m.name} className="border-b last:border-0">
                    <td className="py-1.5">
                      <span className="flex items-center gap-1.5">
                        <StatusDot tone={m.mii_status === "up" ? "ok" : "bad"} />
                        {m.name}
                        {!meta.has(m.name) && <Badge variant="bad">missing</Badge>}
                      </span>
                    </td>
                    <td className="py-1.5">{m.mii_status}</td>
                    <td className="py-1.5">{[m.speed, m.duplex].filter(Boolean).join(" · ")}</td>
                    {isLacp && (
                      <td className="py-1.5">
                        {m.aggregator_id ?? "—"} {inActiveAgg ? <Badge variant="ok">active</Badge> : m.aggregator_id && bond.active_aggregator_id ? <Badge variant="warn">not active</Badge> : null}
                      </td>
                    )}
                    {isLacp && <td className="py-1.5">{m.actor_churn_state ?? "—"} / {m.partner_churn_state ?? "—"}</td>}
                    <td className="py-1.5 text-right">{m.link_failure_count ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {bond.members.some((m) => m.details.length) && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">LACPDU and member details</summary>
              <div className="mt-2 grid gap-3 md:grid-cols-2">
                {bond.members.map((m) => (
                  <div key={m.name} className="rounded-md border p-2">
                    <div className="num mb-1 font-medium">{m.name}</div>
                    {m.details.map((kv) => (
                      <Row key={kv.key} k={kv.key} v={kv.value} />
                    ))}
                  </div>
                ))}
              </div>
            </details>
          )}
          {bond.limited_detail && (
            <p className="flex gap-1.5 text-[11px] text-muted-foreground">
              <Info className="mt-px size-3 shrink-0" />
              The kernel shows actor/partner LACPDU state and active-aggregator details only to processes with CAP_NET_ADMIN. Zumi runs unprivileged, so this panel shows what an ordinary user can read.
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">Live kernel state from {bond.source}.</p>
        </div>
      </CardContent>
    </Card>
  );
}
