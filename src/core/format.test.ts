import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatCount,
  formatDbm,
  formatDuration,
  formatFps,
  formatKbps,
  formatLines,
  formatPercent,
  formatRelative,
  formatResolution,
  formatVideo,
  MISSING,
  nameList,
} from "./format";

describe("stream figures", () => {
  it("formats bitrates in kbps, and Mbps from 1000 kbps", () => {
    expect(formatKbps(640)).toBe("640 kbps");
    expect(formatKbps(0)).toBe("0 kbps");
    expect(formatKbps(999.4)).toBe("999 kbps");
    expect(formatKbps(1400)).toBe("1.4 Mbps");
    expect(formatKbps(12_300)).toBe("12 Mbps");
    expect(formatKbps(null)).toBe(MISSING);
  });

  it("formats fps, resolution and the subtitle's video line", () => {
    expect(formatFps(20)).toBe("20 fps");
    expect(formatFps(14.6)).toBe("15 fps");
    expect(formatResolution(1920, 1080)).toBe("1920 x 1080");
    expect(formatResolution(1920, null)).toBe(MISSING);
    expect(formatLines(1080)).toBe("1080p");
    expect(formatVideo(1080, 20)).toBe("1080p, 20 fps");
    expect(formatVideo(360, null)).toBe("360p");
    expect(formatVideo(null, 20)).toBe(MISSING);
  });

  it("formats signal", () => {
    expect(formatDbm(-58)).toBe("-58 dBm");
    expect(formatDbm(undefined)).toBe(MISSING);
  });
});

describe("sizes and counts", () => {
  it("formats bytes in decimal units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(4_100_000)).toBe("4.1 MB");
    expect(formatBytes(41_200_000_000)).toBe("41.2 GB");
    expect(formatBytes(412_000_000_000)).toBe("412 GB");
    expect(formatBytes(Number.NaN)).toBe(MISSING);
  });

  it("formats percents and counts", () => {
    expect(formatPercent(42)).toBe("42%");
    expect(formatPercent(0.4)).toBe("<1%");
    expect(formatPercent(null)).toBe(MISSING);
    expect(formatCount(1284)).toBe("1,284");
    expect(formatCount(undefined)).toBe(MISSING);
  });
});

describe("time", () => {
  it("formats durations", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(12 * 60)).toBe("12m");
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe("3h 20m");
    expect(formatDuration(5 * 86400 + 3 * 3600)).toBe("5d 3h");
    expect(formatDuration(-1)).toBe(MISSING);
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(formatRelative("2026-12-04T11:59:30Z", now)).toBe("just now");
    expect(formatRelative("2026-12-04T11:55:00Z", now)).toBe("5m ago");
    expect(formatRelative("2026-12-04T09:00:00Z", now)).toBe("3h ago");
    expect(formatRelative("2026-12-02T12:00:00Z", now)).toBe("2d ago");
    expect(formatRelative("2026-12-04T12:05:00Z", now)).toBe("in 5m");
    expect(formatRelative("2026-11-03T12:00:00Z", now)).toBe("Nov 3");
    expect(formatRelative(null, now)).toBe(MISSING);
    expect(formatRelative("not a date", now)).toBe(MISSING);
  });
});

describe("nameList", () => {
  it("names one, two or many cameras", () => {
    expect(nameList(["Nursery"])).toBe("Nursery");
    expect(nameList(["Nursery", "Garage"])).toBe("Nursery and Garage");
    expect(nameList(["Nursery", "Garage", "Shed", "Driveway", "Backyard"])).toBe("Nursery, Garage and 3 more");
  });
});
