import { useMemo } from "react";
import { readTheme, type ChartTheme } from "@/components/charts/options";
import { useApp } from "@/store/app";

/** Resolved chart colours; recomputed when the theme switches. */
export function useChartTheme(): ChartTheme {
  const theme = useApp((s) => s.prefs.theme);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => readTheme(), [theme]);
}
