// Operator (platform) routes under /op/*. Health and counts only: there is NO route here that reads a tenant's
// conversations, contacts or messages. TODO: support_access grants (time-boxed, tenant-approved, audited) before any such route.
// Guard = OPERATOR_TOKEN (constant-time, fail closed) AND a staff session whose e-mail is on the allow-list.
// TODO: two-factor authentication for operator login (architecture 8.5).
import type { TenantApiV2 } from "../shared/contracts";
import { requireStaff } from "./auth";
import { constantTimeEqual } from "./crypto";
import type { ControlStore } from "./env";
import { error, json, readJsonObject } from "./http";
import { pushLimits } from "./plans";

export interface OperatorDeps {
  store: ControlStore;
  appOrigin: string | undefined;
  /** OPERATOR_TOKEN. Every /op route answers 500 without it. */
  operatorToken: string | undefined;
  /** Lower-cased allow-list from OPERATOR_EMAILS. Empty = nobody. */
  operatorEmails: string[];
  getTenant(tenantId: string): Pick<TenantApiV2, "configure">;
  setCircuit(open: boolean): Promise<void>;
  getCircuit(): Promise<boolean>;
  now?(): number;
}

export const parseOperatorEmails = (raw: string | undefined): string[] =>
  (raw ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => e.length > 0);

/** Handles /op/*. Returns null for other paths. */
export async function handleOperator(req: Request, url: URL, deps: OperatorDeps): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/op/")) return null;
  if (!deps.operatorToken || deps.operatorEmails.length === 0) return error(500, "not_configured");
  const auth = req.headers.get("authorization") ?? "";
  const presented = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : "";
  if (!presented || !constantTimeEqual(presented, deps.operatorToken)) return error(401, "unauthenticated");
  const now = deps.now ? deps.now() : Date.now();
  // Session, Origin and CSRF as for any staff route; then the e-mail must be allow-listed.
  const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
  if (!r.ok) return r.response;
  if (!deps.operatorEmails.includes(r.session.email.toLowerCase())) return error(403, "not_operator");
  const actor = `operator:${r.session.staff.userId}`;
  const method = req.method.toUpperCase();

  if (path === "/op/tenants" && method === "GET") {
    const month = new Date(now).toISOString().slice(0, 7);
    const rows = await deps.store.listTenantOverviews();
    const tenants = [];
    for (const t of rows) tenants.push({ ...t, usageMonth: month, usage: await deps.store.getUsage(t.id, month) });
    await deps.store.audit(actor, "op_list_tenants", null, now);
    return json(200, { tenants });
  }

  if (path === "/op/circuit" && method === "GET") return json(200, { open: await deps.getCircuit() });

  if (path === "/op/circuit" && method === "POST") {
    const body = await readJsonObject(req);
    if (typeof body?.open !== "boolean") return error(400, "bad_request");
    await deps.setCircuit(body.open);
    await deps.store.audit(actor, body.open ? "op_circuit_open" : "op_circuit_close", null, now);
    return json(200, { ok: true, open: body.open });
  }

  // The tenant id is in the path by design: the operator is not tenant-scoped. Both guards above apply.
  const m = /^\/op\/tenants\/([A-Za-z0-9_-]{1,80})\/pause$/.exec(path);
  if (m && method === "POST") {
    const tenantId = m[1]!;
    const body = await readJsonObject(req);
    const paused = body?.paused !== false; // { paused: false } resumes
    if (!(await deps.store.setTenantStatus(tenantId, paused ? "paused" : "active"))) return error(404, "not_found");
    await deps.store.audit(actor, paused ? "op_tenant_paused" : "op_tenant_resumed", tenantId, now);
    let limitsPushed = true;
    try { await pushLimits(deps.store, deps.getTenant, tenantId); } catch { limitsPushed = false; } // the hourly job pushes again
    return json(200, { ok: true, paused, limitsPushed });
  }

  return error(404, "not_found");
}
