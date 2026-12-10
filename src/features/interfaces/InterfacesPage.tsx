import { ConnectionEditor } from "./ConnectionEditor";
import { useMemo, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { useApp } from "@/store/app";
import type { InterfaceInfo } from "@/lib/types";
import { formatSpeed } from "@/lib/units";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { StatusDot, stateTone } from "@/components/StatusDot";
import { BondPanel } from "./BondPanel";
import { cn } from "@/lib/utils";

type Filter = "all" | "physical" | "virtual";

function KindBadge({ i }: { i: InterfaceInfo }) {
  return (
    <Badge variant={i.is_physical ? "secondary" : "outline"} className="font-normal">
      {i.kind}
      {i.is_physical ? "" : " · virtual"}
    </Badge>
  );
}

export function InterfacesPage() {
  const interfaces = useApp((s) => s.interfaces);
  const bonds = useApp((s) => s.bonds);
  const selected = useApp((s) => s.selected);
  const toggleSelected = useApp((s) => s.toggleSelected);
  const setSelected = useApp((s) => s.setSelected);
  const refresh = useApp((s) => s.refreshInterfaces);
  const colorOf = useApp((s) => s.colorOf);
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [focus, setFocus] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      interfaces.filter((i) => (filter === "all" ? true : filter === "physical" ? i.is_physical : !i.is_physical)).filter((i) => !q || i.name.includes(q) || i.ipv4.some((a) => a.includes(q)) || (i.mac ?? "").includes(q)),
    [interfaces, filter, q],
  );
  // Selected interfaces that no longer exist (e.g. unplugged USB NIC).
  const missing = selected.filter((n) => !interfaces.some((i) => i.name === n));
  const focused = interfaces.find((i) => i.name === focus) ?? null;

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" value={filter} onValueChange={(v) => v && setFilter(v as Filter)}>
          <ToggleGroupItem value="all">All <span className="num ml-1 opacity-60">{interfaces.length}</span></ToggleGroupItem>
          <ToggleGroupItem value="physical">Physical</ToggleGroupItem>
          <ToggleGroupItem value="virtual">Virtual</ToggleGroupItem>
        </ToggleGroup>
        <div className="relative">
          <Search className="absolute top-2 left-2 size-3.5 text-muted-foreground" />
          <Input className="h-7 w-52 pl-7 text-xs" placeholder="Filter by name, IP or MAC" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="ml-auto text-xs text-muted-foreground">
          <span className="num">{selected.length}</span> selected for monitoring
        </span>
        {selected.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
            Clear
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={refresh}>
          <RefreshCw /> Refresh
        </Button>
      </div>

      {missing.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn/8 px-3 py-2 text-xs">
          <StatusDot tone="warn" /> Selected but not present: <span className="num font-medium">{missing.join(", ")}</span>. They will resume automatically if they reappear.
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setSelected(selected.filter((s) => !missing.includes(s)))}>
            Remove
          </Button>
        </div>
      )}

      <Card className="overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-[11px] text-muted-foreground">
            <tr className="border-b">
              <th className="w-9 py-2 pl-3.5" />
              <th className="py-2 text-left font-medium">Interface</th>
              <th className="py-2 text-left font-medium">State</th>
              <th className="py-2 text-left font-medium">Type</th>
              <th className="py-2 text-left font-medium">Addresses</th>
              <th className="py-2 text-left font-medium">MAC</th>
              <th className="py-2 text-right font-medium">Speed</th>
              <th className="py-2 text-right font-medium">MTU</th>
              <th className="py-2 pr-3.5 text-left font-medium pl-4">Relationship</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const sel = selected.includes(i.name);
              return (
                <tr key={i.name} onClick={() => setFocus(i.name === focus ? null : i.name)} className={cn("cursor-pointer border-b last:border-0 hover:bg-accent/40", focus === i.name && "bg-accent/50")}>
                  <td className="py-1.5 pl-3.5" onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={sel} onCheckedChange={(v) => toggleSelected(i.name, !!v)} aria-label={`Monitor ${i.name}`} />
                  </td>
                  <td className="num py-1.5 font-medium">
                    <span className="flex items-center gap-2">
                      <span className="h-3 w-1 rounded-full" style={{ background: sel ? colorOf(i.name) : "transparent" }} />
                      {i.name}
                    </span>
                  </td>
                  <td className="py-1.5">
                    <span className="flex items-center gap-1.5">
                      <StatusDot tone={stateTone(i.oper_state)} /> {i.oper_state}
                    </span>
                  </td>
                  <td className="py-1.5"><KindBadge i={i} /></td>
                  <td className="num py-1.5 text-muted-foreground">
                    {i.ipv4[0] ?? i.ipv6.find((a) => !a.startsWith("fe80")) ?? "—"}
                    {i.ipv4.length + i.ipv6.length > 1 && <span className="ml-1 opacity-60">+{i.ipv4.length + i.ipv6.length - 1}</span>}
                  </td>
                  <td className="num py-1.5 text-muted-foreground">{i.mac ?? "—"}</td>
                  <td className="num py-1.5 text-right">{formatSpeed(i.speed_mbps)}{i.duplex && i.duplex !== "full" ? ` ${i.duplex}` : ""}</td>
                  <td className="num py-1.5 text-right text-muted-foreground">{i.mtu ?? "—"}</td>
                  <td className="py-1.5 pr-3.5 pl-4 text-muted-foreground">
                    {i.kind === "bond" && <span>members: <span className="num">{i.bond_members.join(", ") || "none"}</span></span>}
                    {i.kind === "bridge" && <span>ports: <span className="num">{i.bridge_ports.join(", ") || "none"}</span></span>}
                    {i.master && <span>{i.is_bond_member ? "bond member of" : "port of"} <span className="num">{i.master}</span></span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {focused && (
        <Card className="p-3.5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <div className="num text-sm font-semibold">{focused.name}</div>
            {focused.kind !== "bond" && <ConnectionEditor key={focused.name} ifname={focused.name} />}
          </div>
          <div className="grid gap-x-8 gap-y-1 md:grid-cols-3">
            {[
              ["ifindex", focused.ifindex],
              ["Kind", focused.kind],
              ["Physical", focused.is_physical ? "yes" : "no"],
              ["Driver", focused.driver],
              ["Carrier", focused.carrier == null ? null : focused.carrier ? "yes" : "no"],
              ["Duplex", focused.duplex],
              ["IPv4", focused.ipv4.join(", ")],
              ["IPv6", focused.ipv6.join(", ")],
            ].map(([k, v]) => (
              <div key={k as string} className="flex justify-between gap-3 border-b py-1">
                <span className="text-muted-foreground">{k}</span>
                <span className="num break-all text-right">{v == null || v === "" ? "—" : String(v)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {bonds.length > 0 && (
        <div className="space-y-3">
          <h2 className="pt-2 text-sm font-semibold">Linux bonding</h2>
          {bonds.map((b) => (
            <BondPanel key={b.name} bond={b} />
          ))}
        </div>
      )}
    </div>
  );
}
