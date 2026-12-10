import { useMemo } from "react";
import { useApp } from "@/store/app";
import type { SeriesSpec } from "@/components/charts/options";
import { shareMembers } from "@/lib/distribution";
import { bandsFromMarkers } from "@/lib/reconcile";

/** Visible series (selected, not hidden), with stable colours. */
export function useSeriesSpecs(includeHidden = false): SeriesSpec[] {
  const selected = useApp((s) => s.selected);
  const hidden = useApp((s) => s.hidden);
  const slots = useApp((s) => s.colorSlots);
  const meta = useApp((s) => s.meta);
  return useMemo(() => {
    // A bond/bridge shown together with its own members is an aggregate of
    // them: draw it as a dashed reference so it never hides a member's line.
    const aggregates = new Set(shareMembers(selected, meta).excludedMasters);
    return selected
      .filter((n) => includeHidden || !hidden.includes(n))
      .map((name) => ({ name, color: `var(--series-${((slots[name] ?? 0) % 8) + 1})`, aggregate: aggregates.has(name) }));
  }, [selected, hidden, slots, includeHidden, meta]);
}

/** Test bands for markArea: [start, end|null]. */
export function useTestBands(): [number, number | null][] {
  const markers = useApp((s) => s.markers);
  return useMemo(() => bandsFromMarkers(markers), [markers]);
}

/**
 * dataZoom block. While following live data, the visible range is pinned to
 * the last `windowS` seconds. Once the user zooms or pans, follow turns off
 * and the user's range is preserved (no start/end values are sent).
 */
export function zoomOption(follow: boolean, lastT: number | undefined, windowS: number) {
  const base = { type: "inside", xAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false };
  if (follow && lastT) return [{ ...base, startValue: lastT - windowS * 1000, endValue: lastT }];
  return [base];
}
