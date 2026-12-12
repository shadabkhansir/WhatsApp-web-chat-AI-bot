// Test Worker entry: the real TenantDO wired with a scripted agent and a recording WhatsApp sender. No network.
import type { AgentRunner, WhatsAppSender } from "../../src/shared/contracts";
import { TenantDO, configureTenantDO } from "../../src/tenant/tenantDo";

export { TenantDO };

export interface TestEnv { TENANT: DurableObjectNamespace<TenantDO> }

const ZERO_USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 1 };

configureTenantDO(({ ctx, tenantId }) => {
  // Scripted by the customer's text. The reply reports what the object knows about its own identity
  // *inside the alarm handler*, which is where the real WhatsApp sender needs the tenant id.
  const agent: AgentRunner = {
    async runTurn(input) {
      const text = input.burst.map((b) => b.text ?? "").join(" ");
      if (text.includes("please fail")) throw new Error("scripted failure");
      if (text.includes("human please")) return { outcome: "handover", handover: { reasonCode: "customer_asked" }, usage: ZERO_USAGE, reason: "ok" };
      return {
        outcome: "reply", usage: ZERO_USAGE, reason: "ok",
        reply: { type: "text", text: `echo[name=${String(ctx.id.name)};tenant=${String(tenantId)}]: ${text}` },
      };
    },
  };
  let n = 0;
  const whatsapp: WhatsAppSender = {
    async send(_to, content) {
      if (content.type === "text" && content.text.includes("send-fails")) return { ok: false, kind: "permanent", code: 131047, message: "scripted" };
      return { ok: true, externalId: `wamid.FAKE${++n}` };
    },
    async sendTyping() {},
  };
  return { packs: [], agent, whatsapp };
});

export default {
  async fetch(): Promise<Response> { return new Response("test worker", { status: 404 }); },
};
