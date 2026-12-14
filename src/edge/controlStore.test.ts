// Runs the real Control D1 SQL (both migrations + controlStore.ts) on Node's SQLite through a minimal D1 shim.
// D1 itself is not exercised: batch atomicity and D1-specific behaviour still need a check on Cloudflare.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createD1ControlStore } from "./controlStore";

function d1Shim(): D1Database {
  const db = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0002_plans_billing.sql"]) db.exec(readFileSync(new URL(`../../migrations/control/${f}`, import.meta.url), "utf8"));
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    async first() { return (db.prepare(sql).all(...(params as never[]))[0] as unknown) ?? null; },
    async all() { return { results: db.prepare(sql).all(...(params as never[])) }; },
    async run() { const r = db.prepare(sql).run(...(params as never[])); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    async batch(stmts: { run(): Promise<unknown> }[]) {
      db.exec("BEGIN");
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  } as unknown as D1Database;
}

const tenant = (n: string, now = 1000) => ({
  tenantId: `t${n}`, name: `Shop ${n}`, timezone: "UTC", country: "AE", industry: "salon", userId: `u${n}`, email: `${n.toLowerCase()}@x.test`,
  widgetKey: `wk${n}`, checkoutRef: `co${n}`, trialEndsAt: now + 500, now,
});

describe("D1 control store SQL (wave 2)", () => {
  it("seeds the plans from the brief", async () => {
    const plans = await createD1ControlStore(d1Shim()).listPlans();
    expect(plans).toEqual([
      { id: "trial", name: "Trial", priceUsd: 0, repliesPerMonth: 200, seats: 2, numbers: 1 },
      { id: "starter", name: "Starter", priceUsd: 39, repliesPerMonth: 1000, seats: 2, numbers: 1 },
      { id: "growth", name: "Growth", priceUsd: 69, repliesPerMonth: 3000, seats: 5, numbers: 1 },
      { id: "pro", name: "Pro", priceUsd: 109, repliesPerMonth: 8000, seats: null, numbers: 2 },
    ]);
  });

  it("signup, team, subscriptions, usage and deletion stay inside one tenant", async () => {
    const s = createD1ControlStore(d1Shim());
    expect(await s.createTenantWithOwner(tenant("A"))).toBe("created");
    expect(await s.createTenantWithOwner(tenant("B"))).toBe("created");
    expect(await s.createTenantWithOwner({ ...tenant("C"), email: "a@x.test" })).toBe("email_taken");
    expect(await s.getTenant("tC")).toBeNull();
    expect(await s.getTenant("tA")).toEqual({ id: "tA", name: "Shop A", plan: "trial", status: "active", timezone: "UTC", country: "AE" });
    expect(await s.getWidgetKey("wkA")).toEqual({ key: "wkA", tenantId: "tA", allowedOrigins: [] });
    expect(await s.getSubscription("tA")).toMatchObject({ planId: "trial", status: "trialing", trialEndsAt: 1500, checkoutRef: "coA", providerRef: null, lastEventAt: 0 });

    // team
    const added = await s.upsertMember("tA", "new@x.test", "agent", "uNew", 1);
    expect(added).toEqual({ userId: "uNew", added: true });
    expect(await s.upsertMember("tA", "b@x.test", "viewer", "unused", 1)).toEqual({ userId: "uB", added: true });
    expect(await s.upsertMember("tA", "new@x.test", "viewer", "unused2", 1)).toEqual({ userId: "uNew", added: false });
    expect((await s.listMembers("tA")).map((m) => `${m.email}:${m.role}`)).toEqual(["a@x.test:owner", "b@x.test:viewer", "new@x.test:viewer"]);
    expect((await s.listMembers("tB")).map((m) => m.userId)).toEqual(["uB"]);
    await s.createSession({ idHash: "sA", userId: "uB", tenantId: "tA", csrf: "c", expiresAt: 9e15, createdAt: 1 });
    await s.createSession({ idHash: "sB", userId: "uB", tenantId: "tB", csrf: "c", expiresAt: 9e15, createdAt: 1 });
    expect(await s.removeMember("tB", "uNew")).toBe(false);
    expect(await s.removeMember("tA", "uB")).toBe(true);
    expect(await s.getSession("sA")).toBeNull(); // membership gone
    await s.deleteSessionsForMember("tA", "uB");
    expect(await s.getSession("sB")).toMatchObject({ tenantId: "tB", role: "owner" });

    // subscriptions
    expect((await s.findSubscription(undefined, "coA"))?.tenantId).toBe("tA");
    await s.updateSubscription("tA", { planId: "growth", status: "past_due", providerRef: "sub_1", pastDueSince: 2000, lastEventAt: 2000 }, 2000);
    expect((await s.findSubscription("sub_1", undefined))?.tenantId).toBe("tA");
    expect((await s.getTenant("tA"))?.plan).toBe("growth");
    expect(await s.billingEventSeen("e1")).toBe(false);
    await s.recordBillingEvent("e1", 1);
    await s.recordBillingEvent("e1", 2);
    expect(await s.billingEventSeen("e1")).toBe(true);
    expect(await s.pauseLapsedSubscriptions(1400, 1999)).toEqual([]);
    expect((await s.pauseLapsedSubscriptions(1600, 2000)).sort()).toEqual(["tA", "tB"]); // tB trial ended, tA past due long enough
    expect((await s.getSubscription("tA"))?.status).toBe("paused");

    // usage: cumulative snapshot, never lowered
    await s.upsertUsage("tA", "2026-12", { replies: 5, llm_usd: 0.25 });
    await s.upsertUsage("tA", "2026-12", { replies: 3 });
    await s.upsertUsage("tB", "2026-12", { replies: 99 });
    expect(await s.getUsage("tA", "2026-12")).toEqual({ replies: 5, llm_usd: 0.25 });

    // channels, CORS lookup, overview
    await s.bindChannel({ phoneNumberId: "pnA", wabaId: "w", tenantId: "tA", displayPhone: null, tokenCipher: "x", createdAt: 1 });
    expect(await s.unbindChannel("tB", "pnA")).toBe(false);
    expect(await s.originHasWidget("https://shop.test")).toBe(false);
    expect((await s.listTenantOverviews()).map((t) => `${t.id}:${t.plan}:${t.subscriptionStatus}:${t.connected}`)).toEqual(["tA:growth:paused:true", "tB:trial:paused:false"]);
    expect(await s.setTenantStatus("tA", "paused")).toBe(true);

    // deletion
    expect(await s.deleteTenant("tA", 5000)).toEqual({ phoneNumberIds: ["pnA"], userIds: ["uA", "uNew"] });
    expect((await s.getTenant("tA"))?.status).toBe("deleted");
    expect(await s.setTenantStatus("tA", "active")).toBe(false);
    expect(await s.getChannel("pnA")).toBeNull();
    expect(await s.getWidgetKey("wkA")).toBeNull();
    expect(await s.getUsage("tA", "2026-12")).toEqual({});
    expect((await s.listTenantOverviews()).map((t) => t.id)).toEqual(["tB"]);
    expect(await s.getWidgetKey("wkB")).not.toBeNull();
    expect(await s.getUsage("tB", "2026-12")).toEqual({ replies: 99 });
  });

  it("originHasWidget matches an origin inside any key's JSON allow-list", async () => {
    const db = d1Shim();
    const s = createD1ControlStore(db);
    await s.createTenantWithOwner(tenant("A"));
    await db.prepare("UPDATE widget_keys SET allowed_origins = ? WHERE key = 'wkA'").bind(JSON.stringify(["https://shop.test"])).run();
    expect(await s.originHasWidget("https://shop.test")).toBe(true);
    expect(await s.originHasWidget("https://shop.test.evil.example")).toBe(false);
  });
});
