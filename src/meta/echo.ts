// Coexistence: an owner's message from the WhatsApp Business app pauses the agent, unless it is the app's own
// greeting / away / quick-reply text fired right after the customer wrote (docs/01 section 6).
// Unverified: whether auto-replies produce echoes at all. First thing to test on a real number.
import type { EchoMessage } from "../shared/contracts";

export function normaliseText(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[​-‏‪-‮﻿]/g, "").replace(/\s+/g, " ").trim();
}

const SKEW_MS = 1000; // Meta timestamps are whole seconds

export function isAutoReplyEcho(
  echo: Pick<EchoMessage, "text" | "timestamp">,
  savedAutoReplies: string[],
  lastCustomerMessageAt: number,
  windowMs = 10_000,
): boolean {
  if (!echo.text) return false;
  const delta = echo.timestamp - lastCustomerMessageAt;
  if (!(delta >= -SKEW_MS && delta <= windowMs)) return false;
  const text = normaliseText(echo.text);
  if (!text) return false;
  return savedAutoReplies.some((s) => normaliseText(s) === text);
}
