import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateMetaFee } from "../src/fee-calc.mjs";

const here = new URL(".", import.meta.url);
const rates = JSON.parse(readFileSync(new URL("../data/meta-rates.json", here), "utf8"));
const { plans } = JSON.parse(readFileSync(new URL("../data/plans.json", here), "utf8"));
const rate = (code) => rates.countries.find((c) => c.code === code).utility;

test("30 chats a day in the UAE at 5 messages is about 55 USD", () => {
  const r = estimateMetaFee({ chatsPerDay: 30, messagesPerChat: 5, adShare: 0, ratePerMessageUsd: rate("AE"), plans });
  assert.equal(r.serviceMessages, 4500);
  assert.equal(r.billableMessages, 3500);
  assert.equal(r.metaFeeUsd, 54.95);
  assert.ok(Math.abs(r.metaFeeUsd - 55) < 1);
  assert.deepEqual(r.plans.map((p) => p.totalUsd), [93.95, 123.95, 163.95]);
});

test("matches the handover's other worked examples", () => {
  assert.equal(Math.round(estimateMetaFee({ chatsPerDay: 30, ratePerMessageUsd: rate("DE") }).metaFeeUsd), 193);
  assert.equal(Math.round(estimateMetaFee({ chatsPerDay: 30, ratePerMessageUsd: rate("GB") }).metaFeeUsd), 77);
  assert.equal(Math.round(estimateMetaFee({ chatsPerDay: 10, ratePerMessageUsd: rate("AE") }).metaFeeUsd), 8);
});

test("nothing is charged inside the free allowance", () => {
  const r = estimateMetaFee({ chatsPerDay: 6, messagesPerChat: 5, ratePerMessageUsd: rate("AE") });
  assert.equal(r.serviceMessages, 900);
  assert.equal(r.billableMessages, 0);
  assert.equal(r.metaFeeUsd, 0);
});

test("chats from Click-to-WhatsApp ads are free and leave the allowance for the rest", () => {
  const r = estimateMetaFee({ chatsPerDay: 30, messagesPerChat: 5, adShare: 0.4, ratePerMessageUsd: rate("AE") });
  assert.equal(r.adFreeMessages, 1800);
  assert.equal(r.billableMessages, 1700);
  assert.equal(r.metaFeeUsd, 26.69);
  assert.equal(estimateMetaFee({ chatsPerDay: 30, adShare: 1, ratePerMessageUsd: rate("AE") }).metaFeeUsd, 0);
});

test("bad input is clamped and an unknown rate gives null, not a number", () => {
  const r = estimateMetaFee({ chatsPerDay: -5, messagesPerChat: "x", adShare: 7, ratePerMessageUsd: undefined, plans });
  assert.equal(r.serviceMessages, 0);
  assert.equal(r.metaFeeUsd, null);
  assert.equal(r.plans[0].totalUsd, null);
});

test("the copied rate table still has the nine countries from src/meta/pricing.ts", () => {
  assert.deepEqual(rates.countries.map((c) => c.code).sort(), ["AE", "BR", "DE", "FR", "GB", "IN", "MX", "SA", "US"]);
  assert.equal(rates.freeAllowance, 1000);
});
