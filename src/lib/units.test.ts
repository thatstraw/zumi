import { describe, expect, it } from "vitest";
import { autoUnit, convert, formatBytes, formatDuration, formatPps, formatRate, formatSpeed, rateParts } from "./units";

describe("throughput conversion", () => {
  it("converts bits per second into each unit", () => {
    expect(convert(1e9, "Gbps")).toBe(1);
    expect(convert(1e9, "Mbps")).toBe(1000);
    expect(convert(1e9, "MB/s")).toBe(125);
    expect(convert(8e3, "KB/s")).toBe(1);
  });
  it("auto-scales", () => {
    expect(autoUnit(941e6).label).toBe("Mbps");
    expect(autoUnit(1.87e9).label).toBe("Gbps");
    expect(autoUnit(12e3).label).toBe("Kbps");
    expect(autoUnit(5).label).toBe("bps");
  });
  it("formats with sensible precision", () => {
    expect(formatRate(941_234_000)).toBe("941 Mbps");
    expect(formatRate(1_874_000_000)).toBe("1.87 Gbps");
    expect(formatRate(12_500_000, "MB/s")).toBe("1.56 MB/s");
    expect(formatRate(0)).toBe("0 bps");
    expect(formatRate(null)).toBe("—");
    expect(formatRate(NaN)).toBe("—");
    expect(rateParts(25.4e6)).toEqual({ value: "25.4", unit: "Mbps" });
  });
  it("formats other quantities", () => {
    expect(formatPps(81_300)).toBe("81.3 kpps");
    expect(formatBytes(1_500_000_000)).toBe("1.50 GB");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatSpeed(1000)).toBe("1 Gb/s");
    expect(formatSpeed(2500)).toBe("2.5 Gb/s");
    expect(formatSpeed(100)).toBe("100 Mb/s");
    expect(formatDuration(65_000)).toBe("01:05");
    expect(formatDuration(3_725_000)).toBe("1:02:05");
  });
});
