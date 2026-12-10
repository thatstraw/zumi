/**
 * Render a chart option off-screen at publication size and hand the result
 * to the backend, which writes it to a location chosen in the native save dialog.
 */
import type { EChartsCoreOption } from "echarts/core";
import { echarts } from "./echarts";
import { api } from "@/lib/api";

export async function exportChart(option: EChartsCoreOption, name: string, format: "png" | "svg", size = { width: 1600, height: 720 }) {
  const el = document.createElement("div");
  el.style.cssText = `position:fixed;left:-10000px;top:0;width:${size.width}px;height:${size.height}px;`;
  document.body.appendChild(el);
  try {
    const chart = echarts.init(el, undefined, { renderer: format === "svg" ? "svg" : "canvas", width: size.width, height: size.height });
    chart.setOption({ ...option, animation: false });
    let data: string;
    if (format === "svg") {
      data = chart.renderToSVGString();
    } else {
      data = chart.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: (option as { backgroundColor?: string }).backgroundColor });
    }
    chart.dispose();
    return await api.saveChart(name, format, data);
  } finally {
    el.remove();
  }
}
