import { TriangleAlert } from "lucide-react";
import type { BondInfo } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";

export const shortPolicy = (p: string | null | undefined) => (p ? p.split(/\s+/)[0] : "?");

/** "bond0 · layer3+4", flagged when the policy changed during a recording. */
export function PolicyBadge({ bond, atEnd }: { bond: BondInfo; atEnd?: BondInfo | null }) {
  const changed = atEnd != null && (atEnd.xmit_hash_policy !== bond.xmit_hash_policy || atEnd.mode !== bond.mode);
  const mode = bond.mode?.includes("802.3ad") ? "802.3ad" : bond.mode?.match(/\(([^)]+)\)/)?.[1] ?? bond.mode ?? "";
  const body = (
    <Badge variant={changed ? "warn" : "secondary"} className="num font-normal">
      {changed && <TriangleAlert />}
      {bond.name} · {mode} · <b className="font-semibold">{shortPolicy(bond.xmit_hash_policy)}</b>
      {changed && <> → {shortPolicy(atEnd!.xmit_hash_policy)}</>}
    </Badge>
  );
  return (
    <Tip label={changed ? `xmit_hash_policy changed during the recording: ${bond.xmit_hash_policy} at start, ${atEnd!.xmit_hash_policy} at end. Results mix both policies.` : `Effective transmit hash policy: ${bond.xmit_hash_policy ?? "unknown"} (mode: ${bond.mode ?? "unknown"})`}>
      <span className="cursor-help">{body}</span>
    </Tip>
  );
}
