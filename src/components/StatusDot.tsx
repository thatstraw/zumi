import { cn } from "@/lib/utils";

/** Interface/link state indicator. Always paired with a text label by callers. */
export function stateTone(state: string | null | undefined, present = true): "ok" | "warn" | "bad" | "muted" {
  if (!present) return "bad";
  switch (state) {
    case "up":
      return "ok";
    case "down":
    case "lowerlayerdown":
      return "bad";
    case "dormant":
    case "testing":
      return "warn";
    default:
      return "muted";
  }
}

export function StatusDot({ tone, pulse, className }: { tone: "ok" | "warn" | "bad" | "muted" | "signal"; pulse?: boolean; className?: string }) {
  const color = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", muted: "bg-muted-foreground/50", signal: "bg-signal" }[tone];
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", color, pulse && "live-dot", className)} aria-hidden />;
}
