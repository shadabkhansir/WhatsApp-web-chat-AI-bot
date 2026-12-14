import { describe, expect, it } from "vitest";
import { estimateMonthlyMetaCost, getMetaRate, isAutoReplyEcho } from "./index";

describe("isAutoReplyEcho", () => {
  const saved = ["Thanks for your message! We will reply soon.", "نحن خارج الدوام الآن"];
  const t0 = 1765500000000;
  it("matches saved text, ignoring case and spacing, inside the window", () => {
    expect(isAutoReplyEcho({ text: "  thanks for your message!\nWe will   reply soon. ", timestamp: t0 + 2000 }, saved, t0)).toBe(true);
    expect(isAutoReplyEcho({ text: "نحن خارج الدوام الآن", timestamp: t0 }, saved, t0)).toBe(true);
  });
  it("does not match other text, late echoes, echoes before the customer wrote, or empty text", () => {
    expect(isAutoReplyEcho({ text: "I will call you", timestamp: t0 + 2000 }, saved, t0)).toBe(false);
    expect(isAutoReplyEcho({ text: saved[0], timestamp: t0 + 10_001 }, saved, t0)).toBe(false);
    expect(isAutoReplyEcho({ text: saved[0], timestamp: t0 - 5000 }, saved, t0)).toBe(false);
    expect(isAutoReplyEcho({ timestamp: t0 }, saved, t0)).toBe(false);
    expect(isAutoReplyEcho({ text: saved[0], timestamp: t0 + 20_000 }, saved, t0, 30_000)).toBe(true);
    expect(isAutoReplyEcho({ text: " ", timestamp: t0 }, ["", " "], t0)).toBe(false);
  });
});

describe("pricing", () => {
  it("rate table", () => {
    expect(getMetaRate("ae")).toEqual({ utility: 0.0157, marketing: 0.0576 });
    expect(getMetaRate("SA")).toEqual({ utility: 0.0107, marketing: null });
    expect(getMetaRate("ZZ")).toBeNull();
  });
  it("estimates the monthly cost above the free allowance", () => {
    expect(estimateMonthlyMetaCost({ country: "AE", serviceMessages: 800 })).toEqual({ billableMessages: 0, ratePerMessageUsd: 0.0157, usd: 0 });
    expect(estimateMonthlyMetaCost({ country: "AE", serviceMessages: 3000 })).toEqual({ billableMessages: 2000, ratePerMessageUsd: 0.0157, usd: 31.4 });
    expect(estimateMonthlyMetaCost({ country: "IN", serviceMessages: 500, freeAllowance: 0 }).usd).toBe(0.7);
    expect(estimateMonthlyMetaCost({ country: "ZZ", serviceMessages: 3000 })).toEqual({ billableMessages: 2000, ratePerMessageUsd: null, usd: null });
  });
});
