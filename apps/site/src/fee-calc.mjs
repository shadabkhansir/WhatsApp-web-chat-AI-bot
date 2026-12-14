// Estimate of what a business pays Meta for WhatsApp service messages in a month.
// Pure function, no DOM and no network. The build inlines this file into dist/assets/calculator.js,
// and test/fee-calc.test.mjs imports it directly, so the page and the test run the same code.
//
// Assumptions (shown on the pricing page):
//  - a month is 30 days;
//  - every agent message is one delivered service message;
//  - chats that start from a Click-to-WhatsApp ad are free for 72 hours and do not use up the free allowance;
//  - the first `freeAllowance` other service messages per number per month are free;
//  - the rest are charged at the country's utility rate.

export function clampNumber(value, min, max, fallback) {
  var n = Number(value);
  if (!isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function estimateMetaFee(input) {
  var daysPerMonth = input.daysPerMonth == null ? 30 : input.daysPerMonth;
  var freeAllowance = input.freeAllowance == null ? 1000 : input.freeAllowance;
  var chatsPerDay = clampNumber(input.chatsPerDay, 0, 100000, 0);
  var messagesPerChat = clampNumber(input.messagesPerChat == null ? 5 : input.messagesPerChat, 0, 1000, 5);
  var adShare = clampNumber(input.adShare == null ? 0 : input.adShare, 0, 1, 0);
  var rate = typeof input.ratePerMessageUsd === "number" && isFinite(input.ratePerMessageUsd) ? input.ratePerMessageUsd : null;

  var serviceMessages = Math.round(chatsPerDay * daysPerMonth * messagesPerChat);
  var adFreeMessages = Math.round(serviceMessages * adShare);
  var countedMessages = serviceMessages - adFreeMessages;
  var allowanceUsed = Math.min(freeAllowance, countedMessages);
  var billableMessages = countedMessages - allowanceUsed;
  var metaFeeUsd = rate === null ? null : Math.round(billableMessages * rate * 100) / 100;

  var plans = (input.plans || []).map(function (p) {
    return { id: p.id, name: p.name, planUsd: p.usd, totalUsd: metaFeeUsd === null ? null : Math.round((p.usd + metaFeeUsd) * 100) / 100 };
  });

  return {
    serviceMessages: serviceMessages,
    adFreeMessages: adFreeMessages,
    allowanceUsed: allowanceUsed,
    billableMessages: billableMessages,
    ratePerMessageUsd: rate,
    metaFeeUsd: metaFeeUsd,
    plans: plans
  };
}
