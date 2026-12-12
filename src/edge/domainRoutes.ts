// Staff JSON routes for the skill packs' data, injected into TenantEngine as `domainRoutes`.
// Runs inside the tenant object, so `db` is always that tenant's own database. Role checks happen in the engine
// (viewer is read-only, /staff writes are owner-only).
import {
  upsertItem, listItems, deleteItem, importItemsCsv, setPolicy, listPolicies, setHours, getHours,
  listBookings, cancelBookingByStaff, approveBookingByStaff, createStaff, listStaff, setStaffHours, listLeads,
} from "../domain";
import type { DomainRoute } from "../tenant";

type Res = { status: number; body: unknown };
const ok = (body: unknown): Res => ({ status: 200, body });
const bad = (error: string): Res => ({ status: 400, body: { error } });
const obj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" ? (b as Record<string, unknown>) : {});
const segs = (path: string): string[] => path.split("?")[0]!.split("/").filter(Boolean);

function contactNames(db: Parameters<DomainRoute>[0]["db"], ids: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const id of new Set(ids)) {
    const r = db.exec<{ profile_name: string | null }>(`SELECT profile_name FROM contacts WHERE id = ?`, id)[0];
    m.set(id, r?.profile_name ?? "Customer");
  }
  return m;
}

const items: DomainRoute = ({ method, path, body, db, now }) => {
  const s = segs(path); // ["items", id | "import" | "hours" | "policies"]
  const b = obj(body);
  try {
    if (method === "GET" && s.length === 1) return ok({ items: listItems(db), hours: getHours(db), policies: listPolicies(db) });
    if (method === "POST" && s[1] === "import") return ok(importItemsCsv(db, String(b.csv ?? ""), now));
    if (method === "PUT" && s[1] === "hours") { setHours(db, (b.hours ?? []) as never); return ok({ hours: getHours(db) }); }
    if (method === "PUT" && s[1] === "policies") { setPolicy(db, String(b.key ?? ""), String(b.text ?? "")); return ok({ policies: listPolicies(db) }); }
    if (method === "POST") return ok({ item: upsertItem(db, { ...(b as never as Parameters<typeof upsertItem>[1]), ...(s[1] ? { id: s[1] } : {}) }, now) });
    if (method === "DELETE" && s[1]) { deleteItem(db, s[1]); return ok({ deleted: true }); }
  } catch (e) { return bad(e instanceof Error ? e.message : "invalid"); }
  return { status: 404, body: { error: "not_found" } };
};

const bookings: DomainRoute = ({ method, path, query, db, now }) => {
  const s = segs(path);
  try {
    if (method === "GET" && s.length === 1) {
      const from = Number(query.from ?? now - 86_400_000), to = Number(query.to ?? now + 30 * 86_400_000);
      const rows = listBookings(db, { from, to });
      const names = contactNames(db, rows.map((r) => r.contactId));
      const itemName = new Map(listItems(db).map((i) => [i.id, i.name]));
      const staffName = new Map(listStaff(db).map((p) => [p.id, p.name]));
      return ok({ bookings: rows.map((r) => ({ id: r.id, contactName: names.get(r.contactId), itemName: itemName.get(r.itemId) ?? "", staffName: staffName.get(r.staffId) ?? "", startAt: r.startAt, endAt: r.endAt, status: r.status })) });
    }
    if (method === "POST" && s[1] && s[2] === "cancel") { cancelBookingByStaff(db, s[1]); return ok({ cancelled: true }); }
    if (method === "POST" && s[1] && s[2] === "approve") { approveBookingByStaff(db, s[1]); return ok({ approved: true }); }
  } catch (e) { return bad(e instanceof Error ? e.message : "invalid"); }
  return { status: 404, body: { error: "not_found" } };
};

const staff: DomainRoute = ({ method, path, body, db }) => {
  const s = segs(path); const b = obj(body);
  try {
    if (method === "GET" && s.length === 1) return ok({ staff: listStaff(db) });
    if (method === "POST" && s.length === 1) return ok({ staff: createStaff(db, b as never) });
    if (method === "PUT" && s[1] && s[2] === "hours") { setStaffHours(db, s[1], (b.hours ?? []) as never); return ok({ saved: true }); }
  } catch (e) { return bad(e instanceof Error ? e.message : "invalid"); }
  return { status: 404, body: { error: "not_found" } };
};

const leads: DomainRoute = ({ method, path, db }) => {
  if (method !== "GET" || segs(path).length !== 1) return { status: 404, body: { error: "not_found" } };
  const rows = listLeads(db);
  const names = contactNames(db, rows.map((r) => r.contactId));
  return ok({ leads: rows.map((r) => ({ id: r.id, contactName: names.get(r.contactId), status: r.status, data: r.data, createdAt: r.createdAt })) });
};

export const domainRoutes: Record<string, DomainRoute> = { "/items": items, "/bookings": bookings, "/staff": staff, "/leads": leads };
