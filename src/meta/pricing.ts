// Meta's per-message rates in USD by recipient country (rate card checked Dec 2026; re-check quarterly).
// "utility" is also what a service reply costs once the free monthly allowance is used up (docs/01 section 2).
// TODO(verify): Meta bills in the WABA's currency and changes rates; treat results as estimates only.
export interface MetaRate { utility: number; marketing: number | null }

export const META_RATES_USD: Readonly<Record<string, MetaRate>> = {
  AE: { utility: 0.0157, marketing: 0.0576 },
  SA: { utility: 0.0107, marketing: null },
  IN: { utility: 0.0014, marketing: null },
  GB: { utility: 0.0220, marketing: null },
  DE: { utility: 0.0550, marketing: null },
  FR: { utility: 0.0300, marketing: null },
  US: { utility: 0.0034, marketing: null },
  BR: { utility: 0.0068, marketing: null },
  MX: { utility: 0.0085, marketing: null },
};

export function getMetaRate(country: string): MetaRate | null {
  return META_RATES_USD[country.trim().toUpperCase()] ?? null;
}

export interface MetaCostEstimate {
  billableMessages: number;
  /** null when we have no rate for the country. */
  ratePerMessageUsd: number | null;
  usd: number | null;
}

export function estimateMonthlyMetaCost(input: { country: string; serviceMessages: number; freeAllowance?: number }): MetaCostEstimate {
  const free = input.freeAllowance ?? 1000;
  const billableMessages = Math.max(0, Math.floor(input.serviceMessages) - free);
  const rate = getMetaRate(input.country);
  if (!rate) return { billableMessages, ratePerMessageUsd: null, usd: null };
  return { billableMessages, ratePerMessageUsd: rate.utility, usd: Math.round(billableMessages * rate.utility * 10000) / 10000 };
}
