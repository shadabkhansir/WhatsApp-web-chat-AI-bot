// In-browser stand-in for the staff API, switched on with ?mock=1.
// All names, numbers and messages here are invented demo data (English and Arabic).

import type { Booking, Conversation, Item, Lead, LiveEvent, Message, Settings, Usage } from "./types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
let seq = 100;
const nid = (p: string): string => `${p}${++seq}`;

const conversations: Conversation[] = [
  { id: "c1", contactName: "سارة المنصوري", channel: "whatsapp", mode: "agent", lastText: "أريد التحدث مع شخص من فضلك", lastAt: now - 4 * MIN, needsPerson: true },
  { id: "c2", contactName: "James Carter", channel: "web", mode: "human", lastText: "Can I get a refund for last week's visit?", lastAt: now - 22 * MIN, needsPerson: true },
  { id: "c3", contactName: "Priya Nair", channel: "whatsapp", mode: "agent", lastText: "You're booked for Thursday at 4:30 pm. See you then!", lastAt: now - 48 * MIN, needsPerson: false },
  { id: "c4", contactName: "خالد العتيبي", channel: "whatsapp", mode: "agent", lastText: "نفتح يوميًا من ١٠ صباحًا حتى ٩ مساءً", lastAt: now - 3 * HOUR, needsPerson: false },
  { id: "c5", contactName: "Web visitor 4821", channel: "web", mode: "agent", lastText: "A haircut is AED 60 and takes about 30 minutes.", lastAt: now - 5 * HOUR, needsPerson: false },
  { id: "c6", contactName: "Fatima Al Zahra", channel: "whatsapp", mode: "paused", lastText: "Thanks, see you tomorrow", lastAt: now - 26 * HOUR, needsPerson: false },
];

function m(author: Message["author"], text: string, agoMin: number, kind = "text"): Message {
  return { id: nid("m"), direction: author === "customer" ? "in" : "out", author, kind, text, at: now - agoMin * MIN, status: author === "customer" ? "received" : "read" };
}

const messages: Record<string, Message[]> = {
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

let settings: Settings = {
  businessName: "Layali Salon & Spa",
  timezone: "Asia/Dubai",
  instructions: "Friendly and brief. Reply in the customer's language. Never promise a discount.",
  alwaysHandoverTopics: ["Refunds and complaints", "Bridal packages", "Medical or allergy questions"],
  languages: ["en", "ar"],
  autoReplies: ["Thanks for contacting Layali Salon! We'll reply shortly.", "شكرًا لتواصلك مع صالون ليالي! سنرد عليك قريبًا."],
};

let items: Item[] = [
  { id: "i1", kind: "service", name: "Haircut", description: "Wash, cut and blow-dry", priceMinor: 6000, currency: "AED", durationMin: 30, active: true },
  { id: "i2", kind: "service", name: "صبغة شعر", description: "صبغة كاملة مع العناية", priceMinor: 25000, currency: "AED", durationMin: 90, active: true },
  { id: "i3", kind: "service", name: "Manicure & pedicure", description: "Classic, with polish", priceMinor: 12000, currency: "AED", durationMin: 60, active: true },
  { id: "i4", kind: "product", name: "Argan oil shampoo 250 ml", description: "For dry and coloured hair", priceMinor: 8500, currency: "AED", durationMin: null, active: true },
  { id: "i5", kind: "faq", name: "Do you take walk-ins?", description: "Yes, when a stylist is free. Booking ahead is safer on weekends.", priceMinor: null, currency: null, durationMin: null, active: true },
  { id: "i6", kind: "faq", name: "هل يوجد موقف سيارات؟", description: "نعم، موقف مجاني أمام الصالون.", priceMinor: null, currency: null, durationMin: null, active: false },
];

const startOfDay = new Date(now).setHours(0, 0, 0, 0);
const bk = (day: number, hour: number, min: number, dur: number, contactName: string, itemName: string, staffName: string, status = "confirmed"): Booking => {
  const startAt = startOfDay + day * DAY + hour * HOUR + min * MIN;
  return { id: nid("b"), contactName, itemName, staffName, startAt, endAt: startAt + dur * MIN, status };
};
const bookings: Booking[] = [
  bk(0, 11, 0, 30, "Fatima Al Zahra", "Haircut", "Lina"),
  bk(0, 17, 0, 90, "سارة المنصوري", "صبغة شعر", "Noor", "pending"),
  bk(1, 10, 30, 60, "Aisha Rahman", "Manicure & pedicure", "Noor"),
  bk(1, 16, 30, 30, "Priya Nair", "Haircut", "Lina"),
  bk(3, 14, 0, 30, "خالد العتيبي", "Haircut", "Lina", "cancelled"),
];

const leads: Lead[] = [
  { id: "l1", contactName: "Hannah Müller", status: "new", data: { interest: "Bridal package", date: "March", guests: 6 }, createdAt: now - 2 * HOUR },
  { id: "l2", contactName: "محمد الحربي", status: "contacted", data: { interest: "باقة العريس", phone: "+971 50 000 0000" }, createdAt: now - 20 * HOUR },
  { id: "l3", contactName: "Web visitor 4790", status: "new", data: { interest: "Gift vouchers", budget: "AED 500" }, createdAt: now - 3 * DAY },
];

const usage: Usage = { replies: 1284, freeMessagesLeft: 716, estimatedMetaCostUsd: 3.42 };

// ---------- live events ----------
const subs = new Set<(e: LiveEvent) => void>();
const emit = (e: LiveEvent): void => subs.forEach((s) => s(e));

function addMessage(convId: string, msg: Message): void {
  (messages[convId] ||= []).push(msg);
  const c = conversations.find((x) => x.id === convId);
  if (c) {
    c.lastText = msg.text;
    c.lastAt = msg.at;
    emit({ type: "conversation", conversation: { ...c } });
  }
  emit({ type: "message", conversationId: convId, message: msg });
}

export function mockSubscribe(fn: (e: LiveEvent) => void): () => void {
  subs.add(fn);
  // One scripted customer message, so the live update is visible in a demo.
  const t = window.setTimeout(() => {
    const c = conversations.find((x) => x.id === "c4");
    if (c) c.needsPerson = true;
    addMessage("c4", { id: nid("m"), direction: "in", author: "customer", kind: "text", text: "هل يمكنني تغيير موعدي إلى يوم السبت؟", at: Date.now(), status: "received" });
  }, 8000);
  return () => { clearTimeout(t); subs.delete(fn); };
}

// ---------- requests ----------
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function mockRequest(method: string, path: string, body: unknown): Promise<unknown> {
  await wait(120);
  const url = new URL(path, "http://mock");
  const p = url.pathname;
  const b = (body || {}) as Record<string, unknown>;
  let match: RegExpMatchArray | null;

  if (p === "/api/auth/request" || p === "/api/auth/logout") return undefined;
  if (p === "/api/auth/verify") return { csrf: "mock-csrf", user: { name: "Maya" }, role: "owner" };

  if (p === "/api/t/conversations") {
    const f = url.searchParams.get("filter") || "all";
    const list = conversations.filter((c) => (f === "needs_person" ? c.needsPerson : f === "agent" ? c.mode === "agent" && !c.needsPerson : true));
    return { conversations: list.sort((a, c) => Number(c.lastAt) - Number(a.lastAt)).map((c) => ({ ...c })) };
  }
  if ((match = p.match(/^\/api\/t\/conversations\/([^/]+)\/messages$/))) {
    const id = match[1]!;
    if (method === "GET") return { messages: [...(messages[id] || [])] };
    const c = conversations.find((x) => x.id === id);
    if (c) { c.mode = "human"; c.needsPerson = false; }
    const msg: Message = { id: nid("m"), direction: "out", author: "staff", kind: "text", text: String(b.text), at: Date.now(), status: "sent" };
    setTimeout(() => addMessage(id, msg), 150);
    return undefined;
  }
  if ((match = p.match(/^\/api\/t\/conversations\/([^/]+)\/mode$/))) {
    const c = conversations.find((x) => x.id === match![1]);
    if (c) {
      c.mode = b.mode as Conversation["mode"];
      if (c.mode === "agent") c.needsPerson = false;
      emit({ type: "conversation", conversation: { ...c } });
    }
    return undefined;
  }

  if (p === "/api/t/settings") {
    if (method === "PUT") settings = { ...settings, ...(b as Partial<Settings>) };
    return { ...settings };
  }

  if (p === "/api/t/items/import") {
    // kind,name,description,price,currency,durationMin — first line is the header
    const rows = String(b.csv || "").split(/\r?\n/).map((r) => r.trim()).filter(Boolean).slice(1);
    for (const r of rows) {
      const [kind, name, description, price, currency, dur] = r.split(",").map((x) => x.trim());
      if (!name) continue;
      items.push({
        id: nid("i"), kind: (["service", "product", "faq"].includes(kind || "") ? kind : "service") as Item["kind"], name,
        description: description || "", priceMinor: price ? Math.round(Number(price) * 100) : null, currency: currency || null,
        durationMin: dur ? Number(dur) : null, active: true,
      });
    }
    return { imported: rows.length };
  }
  if (p === "/api/t/items") {
    if (method === "POST") {
      const it = { ...(b as unknown as Item), id: nid("i") };
      items.push(it);
      return it;
    }
    return { items: items.map((i) => ({ ...i })) };
  }
  if ((match = p.match(/^\/api\/t\/items\/([^/]+)$/))) {
    const id = match[1]!;
    if (method === "DELETE") { items = items.filter((i) => i.id !== id); return undefined; }
    items = items.map((i) => (i.id === id ? { ...i, ...(b as Partial<Item>), id } : i));
    return items.find((i) => i.id === id);
  }

  if (p === "/api/t/bookings") {
    const from = Number(url.searchParams.get("from") || 0);
    const to = Number(url.searchParams.get("to") || Infinity);
    return { bookings: bookings.filter((x) => Number(x.startAt) >= from && Number(x.startAt) < to) };
  }
  if (p === "/api/t/leads") return { leads };
  if (p === "/api/t/usage") return usage;

  throw new Error(`Mock: no route for ${method} ${p}`);
}
