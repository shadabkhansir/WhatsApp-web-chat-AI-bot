// In-browser stand-in for the backend, switched on with ?mock=1.
// It answers with the REAL wire shapes (snake_case conversation rows, {settings:{profile,autoReplies}},
// {month,usage}, {items,hours,policies} …) so the adapters in api.ts are exercised in mock mode.
// All names, numbers and messages here are invented demo data (English and Arabic).

type Obj = Record<string, unknown>;
interface RawMessage { id: string; seq: number; direction: string; author: string; kind: string; text: string | null; at: number; status: string }
interface RawConv { id: string; channel: string; mode: string; needs_person: number; needs_reason: string | null; profile_name: string | null; phone: string | null; created_at: number; last_customer_at: number }

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
let seq = 100;
const nid = (p: string): string => `${p}${++seq}`;

const conv = (id: string, profile_name: string | null, channel: string, mode: string, needs: boolean, agoMin: number): RawConv =>
  ({ id, channel, mode, needs_person: needs ? 1 : 0, needs_reason: needs ? "asked_for_person" : null, profile_name, phone: null, created_at: now - 3 * DAY, last_customer_at: now - agoMin * MIN });

const conversations: RawConv[] = [
  conv("c1", "سارة المنصوري", "whatsapp", "agent", true, 4),
  conv("c2", "James Carter", "web", "human", true, 22),
  conv("c3", "Priya Nair", "whatsapp", "agent", false, 50),
  conv("c4", "خالد العتيبي", "whatsapp", "agent", false, 181),
  conv("c5", null, "web", "agent", false, 301),
  conv("c6", "Fatima Al Zahra", "whatsapp", "paused", false, 1560),
];

function m(author: string, text: string, agoMin: number, kind = "text"): RawMessage {
  return { id: nid("m"), seq: ++seq, direction: author === "customer" ? "in" : "out", author, kind, text, at: now - agoMin * MIN, status: author === "customer" ? "received" : "read" };
}

const messages: Record<string, RawMessage[]> = {
  c1: [
    m("customer", "مرحبا، هل لديكم موعد اليوم لصبغة الشعر؟", 14),
    m("agent", "أهلًا سارة! نعم، لدينا موعد اليوم الساعة ٥:٠٠ م أو ٦:٣٠ م. أيهما يناسبك؟", 13),
    m("customer", "كم السعر؟ الأسبوع الماضي دفعت مبلغًا مختلفًا", 8),
    m("agent", "سعر الصبغة يبدأ من ٢٥٠ درهمًا. بخصوص فاتورة الأسبوع الماضي سأحوّلك إلى أحد أفراد الفريق.", 7),
    m("customer", "أريد التحدث مع شخص من فضلك", 4),
    m("system", "AI handed over: billing question", 4, "note"),
  ],
  c2: [
    m("customer", "Hi, I came in last Tuesday and I'm not happy with the colour.", 40),
    m("agent", "I'm sorry to hear that, James. I'll pass this to the team so a person can help you.", 39),
    m("system", "AI handed over: complaint", 39, "note"),
    m("staff", "Hi James, this is Maya, the manager. Could you tell me a bit more about what went wrong?", 30),
    m("customer", "Can I get a refund for last week's visit?", 22),
  ],
  c3: [
    m("customer", "Do you have anything on Thursday afternoon for a haircut?", 55),
    m("agent", "Yes! Thursday has 3:00 pm and 4:30 pm free with Lina. Which would you like?", 54, "buttons"),
    m("customer", "4:30 pm", 50),
    m("agent", "You're booked for Thursday at 4:30 pm. See you then!", 48),
  ],
  c4: [
    m("customer", "ما هي أوقات العمل؟", 181),
    m("agent", "نفتح يوميًا من ١٠ صباحًا حتى ٩ مساءً", 180),
  ],
  c5: [
    m("customer", "how much is a haircut", 301),
    m("agent", "A haircut is AED 60 and takes about 30 minutes.", 300),
  ],
  c6: [
    m("customer", "Is my appointment still on for tomorrow?", 1570),
    m("app", "Yes, 11 am with Lina. Reply here if anything changes.", 1565),
    m("customer", "Thanks, see you tomorrow", 1560),
  ],
};


let settings: Obj = {
  profile: {
    businessName: "Layali Salon & Spa", timezone: "Asia/Dubai",
    instructions: "Friendly and brief. Reply in the customer's language. Never promise a discount.",
    alwaysHandoverTopics: ["Refunds and complaints", "Bridal packages", "Medical or allergy questions"],
    languages: ["en", "ar"],
  },
  autoReplies: ["Thanks for contacting Layali Salon! We'll reply shortly.", "شكرًا لتواصلك مع صالون ليالي! سنرد عليك قريبًا."],
  limits: { repliesPerMonth: 2000 }, // a key the app does not edit: the adapter must ignore it and PUT must not drop it
};

let items: Obj[] = [
  { id: "i1", kind: "service", name: "Haircut", description: "Wash, cut and blow-dry", priceMinor: 6000, currency: "AED", durationMin: 30, active: true, updatedAt: now },
  { id: "i2", kind: "service", name: "صبغة شعر", description: "صبغة كاملة مع العناية", priceMinor: 25000, currency: "AED", durationMin: 90, active: true, updatedAt: now },
  { id: "i3", kind: "product", name: "Argan oil 100 ml", description: "Leave-in hair oil", priceMinor: 8500, currency: "AED", durationMin: null, active: true, updatedAt: now },
  { id: "i4", kind: "faq", name: "Do you take walk-ins?", description: "Yes, when a stylist is free. Booking ahead is safer on weekends.", priceMinor: null, currency: null, durationMin: null, active: true, updatedAt: now },
  { id: "i5", kind: "service", name: "Bridal trial", description: "Hair and make-up trial", priceMinor: 40000, currency: "AED", durationMin: 120, active: false, updatedAt: now },
];
let hours: Obj[] = [0, 1, 2, 3, 4, 6].map((weekday) => ({ weekday, openMin: 600, closeMin: 1260 }));
let policies: Obj[] = [
  { key: "cancellation", text: "Free cancellation up to 4 hours before the appointment." },
  { key: "payment", text: "Cash and cards. No deposit needed." },
];

const dayAt = (d: number, h: number, min = 0): number => new Date(now + d * DAY).setHours(h, min, 0, 0);
const bookings: Obj[] = [
  { id: "b1", contactName: "Priya Nair", itemName: "Haircut", staffName: "Lina", startAt: dayAt(0, 16, 30), endAt: dayAt(0, 17), status: "confirmed" },
  { id: "b2", contactName: "سارة المنصوري", itemName: "صبغة شعر", staffName: "Maya", startAt: dayAt(1, 11), endAt: dayAt(1, 12, 30), status: "requested" },
  { id: "b3", contactName: "Fatima Al Zahra", itemName: "Haircut", staffName: "Lina", startAt: dayAt(1, 14), endAt: dayAt(1, 14, 30), status: "confirmed" },
  { id: "b4", itemName: "Bridal trial", staffName: "Maya", startAt: dayAt(3, 10), endAt: dayAt(3, 12), status: "cancelled" },
];

let staff: Obj[] = [
  { id: "s1", name: "Lina", active: true, itemIds: ["i1"], hours: [] },
  { id: "s2", name: "Maya", active: true, itemIds: [], hours: [{ weekday: 1, openMin: 720, closeMin: 1200 }] },
];

const leads: Obj[] = [
  { id: "l1", contactName: "Hannah Müller", status: "submitted", data: { interest: "Bridal package", date: "March", guests: "6" }, createdAt: now - 2 * HOUR },
  { id: "l2", contactName: "محمد الحربي", status: "submitted", data: { interest: "باقة العريس", phone: "+971 50 000 0000" }, createdAt: now - 20 * HOUR },
  { id: "l3", status: "collecting", data: { interest: "Gift vouchers", budget: "AED 500" }, createdAt: now - 3 * DAY },
];

let team: Obj[] = [
  { userId: "u1", email: "maya@example.com", name: "Maya", role: "owner" },
  { userId: "u2", email: "lina@example.com", name: "Lina", role: "agent" },
  { userId: "u3", email: "omar@example.com", name: "", role: "viewer" },
];

const q = new URLSearchParams(location.search);
// ?mock=1&paused=1 shows the paused banner; &fresh=1 starts with an empty account (first-run wizard).
const paused = q.has("paused");
if (q.has("fresh")) { items = []; hours = []; policies = []; staff = []; }
let connected = q.has("connected") ? { subscribed: true, registered: true, paymentMethod: false, templates: true } : null;

// ---------- live events (engine shapes) ----------
const subs = new Set<(e: unknown) => void>();
const emit = (e: Obj): void => subs.forEach((s) => s(e));

function addMessage(convId: string, msg: RawMessage): void {
  (messages[convId] ||= []).push(msg);
  const c = conversations.find((x) => x.id === convId);
  if (c && msg.direction === "in") c.last_customer_at = msg.at;
  emit({ type: "message", audience: "staff", conversationId: convId, message: msg });
}

export function mockSubscribe(fn: (e: unknown) => void): () => void {
  subs.add(fn);
  // One scripted customer message, so the live update is visible in a demo.
  const t = window.setTimeout(() => {
    const c = conversations.find((x) => x.id === "c4");
    addMessage("c4", { id: nid("m"), seq: ++seq, direction: "in", author: "customer", kind: "text", text: "هل يمكنني تغيير موعدي إلى يوم السبت؟", at: Date.now(), status: "received" });
    if (c) { c.needs_person = 1; emit({ type: "needs_person", audience: "staff", conversationId: "c4", reason: "asked_for_person" }); }
  }, 8000);
  return () => { clearTimeout(t); subs.delete(fn); };
}

// ---------- requests ----------
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const last = (id: string): RawMessage | undefined => { const l = messages[id] || []; return l[l.length - 1]; };

export async function mockRequest(method: string, path: string, body: unknown): Promise<unknown> {
  await wait(120);
  const url = new URL(path, "http://mock");
  const p = url.pathname;
  const sp = url.searchParams;
  const b = (body || {}) as Obj;
  let match: RegExpMatchArray | null;

  if (p === "/api/auth/request") return { ok: true };
  if (p === "/api/auth/logout") return { ok: true };
  if (p === "/api/auth/verify" || p === "/api/auth/session") return { csrf: "mock-csrf", user: { name: "Maya", email: "maya@example.com" }, role: "owner" };
  if (p === "/api/signup") return { ok: true };
  if (p === "/api/me") {
    return { user: { id: "u1", name: "Maya", email: "maya@example.com" }, role: "owner", tenant: { id: "t_demo", name: "Layali Salon & Spa", status: "active", timezone: "Asia/Dubai" },
      plan: { id: "trial", name: "Trial" }, subscriptionStatus: paused ? "paused" : "trialing", trialEndsAt: now + 9 * DAY,
      tenants: [{ id: "t_demo", name: "Layali Salon & Spa", role: "owner", current: true }] };
  }

  if (p === "/api/t/conversations") {
    let list = conversations.slice();
    if (sp.get("mode")) list = list.filter((c) => c.mode === sp.get("mode"));
    if (sp.get("channel")) list = list.filter((c) => c.channel === sp.get("channel"));
    if (sp.has("needs_person")) { const want = sp.get("needs_person") === "1" || sp.get("needs_person") === "true" ? 1 : 0; list = list.filter((c) => c.needs_person === want); }
    list.sort((a, c) => c.last_customer_at - a.last_customer_at);
    return { conversations: list.map((c) => ({ ...c, contact_id: "ct_" + c.id, verified: c.channel === "whatsapp" ? 1 : 0, mode_changed_at: c.created_at, last_text: last(c.id)?.text ?? null, last_at: last(c.id)?.at ?? null })), repliesDelayed: false };
  }
  if ((match = p.match(/^\/api\/t\/conversations\/([^/]+)\/messages$/))) {
    const id = match[1]!;
    const c = conversations.find((x) => x.id === id);
    if (!c) throw new Error("not_found");
    if (method === "GET") return { conversation: { id: c.id, mode: c.mode, channel: c.channel, needs_person: !!c.needs_person }, messages: [...(messages[id] || [])] };
    c.mode = "human"; c.needs_person = 0;
    const msg: RawMessage = { id: nid("m"), seq: ++seq, direction: "out", author: "staff", kind: "text", text: String(b.text), at: Date.now(), status: "queued" };
    addMessage(id, msg);
    emit({ type: "mode", audience: "staff", conversationId: id, mode: "human" });
    setTimeout(() => emit({ type: "status", audience: "staff", conversationId: id, messageId: msg.id, status: "sent" }), 400);
    return { message: msg };
  }
  if ((match = p.match(/^\/api\/t\/conversations\/([^/]+)\/mode$/))) {
    const c = conversations.find((x) => x.id === match![1]);
    if (c) {
      c.mode = String(b.mode);
      if (c.mode === "agent") c.needs_person = 0;
      emit({ type: "mode", audience: "staff", conversationId: c.id, mode: c.mode });
    }
    return { id: match[1], mode: b.mode };
  }
  if (p.match(/^\/api\/t\/conversations\/[^/]+\/link-code$/)) return { code: "483921", expiresAt: Date.now() + 15 * MIN, url: "https://wa.me/971500000000?text=LINK%20483921" };

  if (p === "/api/t/settings") {
    if (method === "PUT") { settings = { ...settings, ...b }; return { ok: true }; }
    return { settings };
  }
  if (p === "/api/t/usage") return { month: new Date().toISOString().slice(0, 7), estimatedLlmUsd: 3.42, limits: { repliesPerMonth: 2000 }, usage: { replies: 1284, replies_whatsapp: 1101, replies_web: 183, wa_free: 1432, wa_billable: 61, wa_billable_utility: 61, input_tokens: 9_812_044, output_tokens: 402_118, model_calls: 1530 } };

  if (p === "/api/t/items/import") {
    // Header row, then one item per line (simple split: the real importer also handles quoted cells).
    const rows = String(b.csv || "").split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
    const header = (rows[0] || "").toLowerCase().split(",").map((x) => x.trim());
    if (!header.includes("name")) return { imported: 0, errors: ["Header row with a 'name' column is required."] };
    const errors: string[] = [];
    let imported = 0;
    rows.slice(1).forEach((r, i) => {
      const cells = r.split(",").map((x) => x.trim());
      const col = (n: string): string => cells[header.indexOf(n)] || "";
      if (!col("name")) { errors.push(`Line ${i + 2}: name is required.`); return; }
      items.push({ id: nid("i"), kind: ["service", "product", "faq"].includes(col("kind")) ? col("kind") : "service", name: col("name"), description: col("description"),
        priceMinor: col("price") ? Math.round(Number(col("price")) * 100) : null, currency: col("currency") || null, durationMin: col("durationmin") ? Number(col("durationmin")) : null, active: true, updatedAt: Date.now() });
      imported++;
    });
    return { imported, errors };
  }
  if (p === "/api/t/items/hours") { hours = (b.hours as Obj[]) || []; return { hours }; }
  if (p === "/api/t/items/policies") {
    const key = String(b.key || "").trim().toLowerCase();
    policies = policies.filter((x) => x.key !== key);
    if (String(b.text || "").trim()) policies.push({ key, text: String(b.text).trim() });
    policies.sort((a, c) => String(a.key).localeCompare(String(c.key)));
    return { policies };
  }
  if (p === "/api/t/items") {
    if (method === "POST") { const item = { ...b, id: nid("i"), updatedAt: Date.now() }; items.push(item); return { item }; }
    return { items: items.map((i) => ({ ...i })), hours, policies };
  }
  if ((match = p.match(/^\/api\/t\/items\/([^/]+)$/))) {
    const id = match[1]!;
    if (method === "DELETE") { items = items.filter((i) => i.id !== id); return { deleted: true }; }
    items = items.map((i) => (i.id === id ? { ...b, id, updatedAt: Date.now() } : i));
    return { item: items.find((i) => i.id === id) };
  }

  if (p === "/api/t/bookings") {
    const from = Number(sp.get("from") || 0), to = Number(sp.get("to") || Infinity);
    return { bookings: bookings.filter((x) => Number(x.startAt) >= from && Number(x.startAt) < to) };
  }
  if ((match = p.match(/^\/api\/t\/bookings\/([^/]+)\/(cancel|approve)$/))) {
    const bk = bookings.find((x) => x.id === match![1]);
    if (bk) bk.status = match[2] === "cancel" ? "cancelled" : "confirmed";
    return match[2] === "cancel" ? { cancelled: true } : { approved: true };
  }
  if (p === "/api/t/leads") return { leads };

  if (p === "/api/t/staff") {
    if (method === "POST") {
      const id = String(b.id || nid("s"));
      const old = staff.find((x) => x.id === id);
      const row: Obj = { ...(old || { hours: [], itemIds: [] }), ...b, id };
      staff = old ? staff.map((x) => (x.id === id ? row : x)) : [...staff, row];
      return { staff: { id, name: row.name, active: row.active !== false } };
    }
    return { staff };
  }
  if ((match = p.match(/^\/api\/t\/staff\/([^/]+)\/hours$/))) {
    staff = staff.map((x) => (x.id === match![1] ? { ...x, hours: b.hours } : x));
    return { saved: true };
  }

  if (p === "/api/team") {
    if (method === "POST") { const member = { userId: nid("u"), email: b.email, name: "", role: b.role }; team.push(member); return { ok: true, member }; }
    return { members: team };
  }
  if ((match = p.match(/^\/api\/team\/([^/]+)$/)) && method === "DELETE") { team = team.filter((x) => x.userId !== decodeURIComponent(match![1]!)); return { ok: true }; }
  if (p === "/api/billing") {
    return { plan: { id: "trial", name: "Trial", priceUsd: 0, repliesPerMonth: 2000, seats: 2, numbers: 1 }, status: paused ? "paused" : "trialing", trialEndsAt: now + 9 * DAY, currentPeriodEnd: null,
      limits: { repliesPerMonth: paused ? 0 : 2000, perContactRepliesPerDay: 30, dailyLlmUsdCap: 5 }, usage: { month: new Date().toISOString().slice(0, 7), usage: { replies: 1284, wa_free: 1432 } },
      plans: [{ id: "starter", name: "Starter", priceUsd: 39, repliesPerMonth: 1000, seats: 2, numbers: 1 }, { id: "growth", name: "Growth", priceUsd: 69, repliesPerMonth: 3000, seats: 5, numbers: 1 }],
      checkout: { starter: "https://billing.example.com/checkout/starter", growth: "https://billing.example.com/checkout/growth" } };
  }

  // GET status knows only {connected, numbers, paymentMethod}; the full checklist comes back from POST.
  if (p === "/api/connect/meta/status") return { connected: !!connected, numbers: connected ? [{ phoneNumberId: "pn_demo", displayPhone: "+971 50 000 0000" }] : [], paymentMethod: connected ? false : null };
  if (p === "/api/connect/meta/state") return { state: "mock-state" };
  if (p === "/api/connect/meta") {
    connected = { subscribed: true, registered: false, paymentMethod: false, templates: true };
    return { ok: true, numbers: [{ phoneNumberId: "pn_demo", displayPhone: "+971 50 000 0000" }], subscribed: true, registered: false, paymentMethod: false,
      templates: [{ name: "booking_reminder", language: "en", ok: true }, { name: "booking_reminder", language: "ar", ok: true }], configured: true };
  }
  if (p === "/api/t/events") {
    return { events: q.has("dropped") ? [{ id: 2, at: now - HOUR, kind: "account_update", detail: { event: "PARTNER_REMOVED" } }, { id: 1, at: now - DAY, kind: "template_category_update", detail: { templateName: "booking_reminder", newCategory: "MARKETING" } }] : [] };
  }

  if (p === "/api/t/templates") {
    return { templates: [
      { id: "salon", name: { en: "Salon or barber", ar: "صالون أو حلاق" } }, { id: "clinic_beauty", name: { en: "Beauty clinic", ar: "عيادة تجميل" } },
      { id: "restaurant", name: { en: "Restaurant or café", ar: "مطعم أو مقهى" } }, { id: "real_estate", name: { en: "Real estate", ar: "عقارات" } },
      { id: "general", name: { en: "Something else", ar: "نشاط آخر" } },
    ] };
  }
  if (p === "/api/t/templates/apply") {
    if (!items.length) items.push({ id: nid("i"), kind: "service", name: "Haircut", description: "Wash, cut and blow-dry", priceMinor: 6000, currency: "AED", durationMin: 30, active: true, updatedAt: Date.now() });
    return { ok: true };
  }

  throw new Error(`Mock: no route for ${method} ${p}`);
}
