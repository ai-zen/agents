import { describe, expect, it } from "vitest";

import { nextCronTime, parseCron } from "./cron.js";

describe("5 段 cron 的下一次时刻", () => {
  it("工作日收盘：`0 15 * * 1-5` 落在上海时间下周一至周五 15:00", () => {
    const friday = Date.UTC(2024, 0, 5, 6, 0); // 2024-01-05 14:00 Asia/Shanghai
    expect(nextCronTime("0 15 * * 1-5", "Asia/Shanghai", friday)).toBe(Date.UTC(2024, 0, 5, 7, 0));

    const afterClose = Date.UTC(2024, 0, 5, 7, 1); // 15:01
    expect(nextCronTime("0 15 * * 1-5", "Asia/Shanghai", afterClose)).toBe(
      Date.UTC(2024, 0, 8, 7, 0),
    );
  });

  it("跨年与跨月：`0 0 1 1 *` 从除夕跳到下一年元旦", () => {
    const from = Date.UTC(2024, 11, 31, 23, 59);
    expect(nextCronTime("0 0 1 1 *", "UTC", from)).toBe(Date.UTC(2025, 0, 1, 0, 0));
  });

  it("跨月：`30 9 31 * *` 在只有 30 天的月份跳到下一个月", () => {
    const from = Date.UTC(2024, 3, 30, 10, 0);
    expect(nextCronTime("30 9 31 * *", "UTC", from)).toBe(Date.UTC(2024, 4, 31, 9, 30));
  });

  it("周几：`30 9 * * 1` 从周二跳到下周一", () => {
    const from = Date.UTC(2024, 0, 2, 0, 0); // Tuesday
    expect(nextCronTime("30 9 * * 1", "UTC", from)).toBe(Date.UTC(2024, 0, 8, 9, 30));
  });

  it("时区不同，同一表达式对应的 UTC 毫秒不同", () => {
    const from = Date.UTC(2024, 0, 1, 0, 0);
    const shanghai = nextCronTime("0 15 * * *", "Asia/Shanghai", from);
    const utc = nextCronTime("0 15 * * *", "UTC", from);
    expect(shanghai).toBe(Date.UTC(2024, 0, 1, 7, 0));
    expect(utc).toBe(Date.UTC(2024, 0, 1, 15, 0));
  });

  it("夏令时春季跳空：不存在的 02:30 被跳过，落到次日", () => {
    const from = Date.UTC(2024, 2, 10, 0, 0); // 2024-03-09 19:00 EST
    expect(nextCronTime("30 2 * * *", "America/New_York", from)).toBe(Date.UTC(2024, 2, 11, 6, 30));
  });

  it("夏令时秋季回拨：重复的 01:30 按时间顺序各触发一次", () => {
    const from = Date.UTC(2024, 10, 3, 5, 0);
    const first = nextCronTime("30 1 * * *", "America/New_York", from);
    expect(first).toBe(Date.UTC(2024, 10, 3, 5, 30));
    const second = nextCronTime("30 1 * * *", "America/New_York", first!);
    expect(second).toBe(Date.UTC(2024, 10, 3, 6, 30));
  });

  it("字段支持 `*`、列表、范围与步长", () => {
    const spec = parseCron("*/15 9-17 1,15 * 1-5");
    expect(spec.minutes).toEqual([0, 15, 30, 45]);
    expect(spec.hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(spec.daysOfMonth).toEqual([1, 15]);
    expect(spec.daysOfWeek).toEqual(new Set([1, 2, 3, 4, 5]));

    const from = Date.UTC(2024, 0, 1, 0, 0);
    expect(nextCronTime("*/15 9-17 * * *", "UTC", from)).toBe(Date.UTC(2024, 0, 1, 9, 0));
  });

  it("日与周同时受限时取或语义", () => {
    // 每月 15 号或每周一：跨年前后，1 月 1 日（周一）先命中
    expect(nextCronTime("0 0 15 * 1", "UTC", Date.UTC(2023, 11, 31))).toBe(
      Date.UTC(2024, 0, 1, 0, 0),
    );
    // 从周二起，下周一（1 月 8 日）先于 15 号
    expect(nextCronTime("0 0 15 * 1", "UTC", Date.UTC(2024, 0, 2))).toBe(
      Date.UTC(2024, 0, 8, 0, 0),
    );
  });

  it("周日可写 0 或 7", () => {
    const from = Date.UTC(2024, 0, 1, 0, 0);
    for (const expr of ["0 0 * * 0", "0 0 * * 7", "0 0 * * 0,7"]) {
      expect(nextCronTime(expr, "UTC", from)).toBe(Date.UTC(2024, 0, 7, 0, 0));
    }
  });

  it("不合法的表达式与未知时区都抛错", () => {
    expect(() => parseCron("0 15 * *")).toThrow();
    expect(() => parseCron("60 * * * *")).toThrow();
    expect(() => parseCron("*/0 * * * *")).toThrow();
    expect(() => parseCron("0 25 * * *")).toThrow();
    expect(() => parseCron("0 0 0 * *")).toThrow();
    expect(() => nextCronTime("0 0 * * *", "Mars/Olympus", 0)).toThrow();
  });
});
