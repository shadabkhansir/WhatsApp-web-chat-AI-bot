// Industry templates (docs 7): typed data applied at signup. Everything here is a generic starting point the owner edits.
// No prices are invented (price is always null) and policies are blank placeholders. There is no health-care template (CLAUDE.md rule 13).
import type { Db, TenantProfile } from "../../shared/contracts";
import { tableExists } from "../common/util";
import { getHours, setHours, upsertItem } from "../knowledge/index";
import type { HoursRow, ItemKind } from "../knowledge/index";
import { getLeadFields, setLeadFields } from "../leads/index";
import { createStaff } from "../booking/index";

export type TemplateLanguage = "en" | "ar";
/** Skills besides the core pack, which every tenant has. */
export type TemplateSkill = "knowledge" | "booking" | "leads";
export interface Localised { en: string; ar: string }

export interface TemplateItem {
  /** Stable within the template; the row id is `tpl_<templateId>_<key>`. */
  key: string; kind: ItemKind; name: Localised; description: Localised;
  /** A placeholder so a service can be booked once activated; the owner must check it. */
  durationMin: number | null;
  /** Always null: a template never invents a price. */
  priceMinor: null;
}
export interface TemplateLeadField { key: string; label: Localised; required: boolean }
/** A policy the owner should write. Stored with blank text until they do; the agent never sees blank policies. */
export interface TemplatePolicy { key: string; label: Localised }

export interface IndustryTemplate {
  id: string;
  label: Localised;
  description: Localised;
  skills: TemplateSkill[];
  hours: HoursRow[];
  items: TemplateItem[];
  leadFields: TemplateLeadField[];
  policies: TemplatePolicy[];
  alwaysHandoverTopics: Localised[];
  tone: Localised;
  /** Short rules for the model, in English (the model replies in the customer's language). */
  promptFragment: string;
}

const L = (en: string, ar: string): Localised => ({ en, ar });
const week = (days: number[], ranges: [number, number][]): HoursRow[] =>
  days.flatMap((weekday) => ranges.map(([openMin, closeMin]) => ({ weekday, openMin, closeMin })));
const PLACEHOLDER = L("Example only. Replace the name, set the duration and price, then switch it on.",
  "مثال فقط. غيّر الاسم وحدّد المدة والسعر ثم فعّل الخدمة.");
const FAQ_PLACEHOLDER = L("Write your answer here, then switch this question on.", "اكتب إجابتك هنا ثم فعّل هذا السؤال.");
const service = (key: string, en: string, ar: string, durationMin: number): TemplateItem =>
  ({ key, kind: "service", name: L(en, ar), description: PLACEHOLDER, durationMin, priceMinor: null });
const faq = (key: string, en: string, ar: string): TemplateItem =>
  ({ key, kind: "faq", name: L(en, ar), description: FAQ_PLACEHOLDER, durationMin: null, priceMinor: null });
const field = (key: string, en: string, ar: string, required = false): TemplateLeadField => ({ key, label: L(en, ar), required });
const CANCELLATION: TemplatePolicy = { key: "cancellation", label: L("Cancellation policy", "سياسة الإلغاء") };
const DEPOSITS: TemplatePolicy = { key: "deposits", label: L("Deposits and payment", "العربون والدفع") };
const FAQ_LOCATION = faq("faq_location", "Where are you located?", "أين موقعكم؟");
const FAQ_PAYMENT = faq("faq_payment", "Which payment methods do you accept?", "ما طرق الدفع المتاحة؟");
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export const INDUSTRY_TEMPLATES: readonly IndustryTemplate[] = [
  {
    id: "salon_barber",
    label: L("Salon or barber", "صالون أو حلاق"),
    description: L("Answers questions, takes bookings with reminders, and notes enquiries.", "يجيب عن الأسئلة ويحجز المواعيد مع التذكير ويسجّل الاستفسارات."),
    skills: ["knowledge", "booking", "leads"],
    hours: week(ALL_DAYS, [[600, 1260]]),
    items: [
      service("service_1", "Example service 1 (e.g. haircut)", "خدمة تجريبية 1 (مثل قص الشعر)", 30),
      service("service_2", "Example service 2 (e.g. colour)", "خدمة تجريبية 2 (مثل الصبغة)", 90),
      service("service_3", "Example service 3 (e.g. beard trim)", "خدمة تجريبية 3 (مثل تهذيب اللحية)", 15),
      FAQ_LOCATION, FAQ_PAYMENT,
      faq("faq_walk_ins", "Do you take walk-ins?", "هل تستقبلون الزبائن بدون موعد؟"),
    ],
    leadFields: [
      field("name", "Name", "الاسم", true),
      field("service_wanted", "Service wanted", "الخدمة المطلوبة", true),
      field("preferred_time", "Preferred day and time", "اليوم والوقت المفضّل"),
    ],
    policies: [CANCELLATION, DEPOSITS, { key: "late_arrival", label: L("Late arrival policy", "سياسة التأخر عن الموعد") }],
    alwaysHandoverTopics: [
      L("allergic reactions or skin problems", "الحساسية أو مشاكل البشرة"),
      L("complaints about a result", "الشكاوى من نتيجة الخدمة"),
      L("refunds", "استرداد المبالغ"),
      L("bookings for groups or events", "حجوزات المجموعات أو المناسبات"),
    ],
    tone: L("Warm, friendly and brief.", "ودود ودافئ ومختصر."),
    promptFragment:
      "This is a salon or barber. Help the customer pick a service and book a time. Do not advise on hair or skin conditions, " +
      "and do not promise a result or a particular stylist unless the booking tools returned that person.",
  },
  {
    id: "real_estate_agent",
    label: L("Real estate agent", "وسيط عقاري"),
    description: L("Answers questions, qualifies buyers and tenants, and books viewings.", "يجيب عن الأسئلة ويؤهّل المشترين والمستأجرين ويحجز المعاينات."),
    skills: ["knowledge", "booking", "leads"],
    hours: week(ALL_DAYS, [[540, 1080]]),
    items: [
      service("viewing", "Property viewing (example)", "معاينة عقار (مثال)", 45),
      service("consultation", "Consultation call (example)", "مكالمة استشارية (مثال)", 30),
      faq("faq_areas", "Which areas do you cover?", "ما المناطق التي تغطّونها؟"),
      faq("faq_fees", "What are your fees?", "ما هي رسومكم؟"),
      faq("faq_documents", "Which documents do I need?", "ما المستندات المطلوبة؟"),
    ],
    leadFields: [
      field("buy_or_rent", "Buy or rent", "شراء أم إيجار", true),
      field("area", "Area", "المنطقة", true),
      field("budget", "Budget", "الميزانية", true),
      field("bedrooms", "Bedrooms", "عدد غرف النوم"),
      field("move_in_date", "Move-in date", "تاريخ الانتقال"),
    ],
    policies: [CANCELLATION, DEPOSITS, { key: "fees", label: L("Fees and commission", "الرسوم والعمولة") }],
    alwaysHandoverTopics: [
      L("price negotiation or offers", "التفاوض على السعر أو تقديم العروض"),
      L("legal or contract questions", "الأسئلة القانونية أو التعاقدية"),
      L("mortgage or financing advice", "استشارات الرهن العقاري أو التمويل"),
      L("whether a specific property is still available", "توفّر عقار معيّن"),
    ],
    tone: L("Professional, clear and helpful.", "مهني وواضح ومتعاون."),
    promptFragment:
      "This is a real estate agent. Find out whether the customer wants to buy or rent, the area, budget, bedrooms and move-in date, " +
      "save them as lead fields, and offer a viewing or a call. Never state a property's price, availability, yield or legal position " +
      "unless a tool returned it, and never give investment or legal advice.",
  },
  {
    id: "home_services",
    label: L("Home services", "خدمات منزلية"),
    description: L("Takes job requests (cleaning, repairs, maintenance) and books visits.", "يستقبل طلبات العمل (تنظيف، إصلاحات، صيانة) ويحجز الزيارات."),
    skills: ["knowledge", "booking", "leads"],
    hours: week([1, 2, 3, 4, 5, 6], [[480, 1080]]),
    items: [
      service("visit", "Site visit or inspection (example)", "زيارة معاينة (مثال)", 60),
      service("standard_job", "Standard job (example)", "خدمة عادية (مثال)", 120),
      faq("faq_areas", "Which areas do you serve?", "ما المناطق التي تخدمونها؟"),
      faq("faq_quotes", "How do quotes work?", "كيف يتم تقديم عرض السعر؟"),
      FAQ_PAYMENT,
    ],
    leadFields: [
      field("service_needed", "Service needed", "الخدمة المطلوبة", true),
      field("address_area", "Address or area", "العنوان أو المنطقة", true),
      field("preferred_time", "Preferred day and time", "اليوم والوقت المفضّل"),
      field("photos_note", "Photos of the job (note whether the customer sent any)", "صور للعمل (اذكر إن أرسل العميل صوراً)"),
    ],
    policies: [CANCELLATION, DEPOSITS, { key: "call_out_fee", label: L("Call-out fee", "رسوم الزيارة") }, { key: "warranty", label: L("Warranty on work", "ضمان العمل") }],
    alwaysHandoverTopics: [
      L("emergencies such as gas smells, fire, flooding or exposed wiring", "الحالات الطارئة مثل رائحة الغاز أو الحريق أو تسرّب المياه أو الأسلاك المكشوفة"),
      L("price quotes for work nobody has seen", "عروض الأسعار لأعمال لم تتم معاينتها"),
      L("warranty or damage claims", "مطالبات الضمان أو الأضرار"),
    ],
    tone: L("Practical, polite and to the point.", "عملي ومهذّب ومباشر."),
    promptFragment:
      "This is a home services business. Find out what work is needed, where, and when suits the customer; ask for photos if they help " +
      "and note whether any were sent. Never quote a price for a job unless a tool returned it, and never give safety or repair instructions: " +
      "for anything dangerous, hand over at once.",
  },
  {
    id: "tutor_fitness",
    label: L("Tutor or fitness coach", "مدرّس أو مدرّب لياقة"),
    description: L("Answers questions, books sessions and trial lessons, and notes new student enquiries.", "يجيب عن الأسئلة ويحجز الحصص والحصص التجريبية ويسجّل استفسارات الطلاب الجدد."),
    skills: ["knowledge", "booking", "leads"],
    hours: week([1, 2, 3, 4, 5, 6], [[480, 720], [960, 1260]]),
    items: [
      service("trial_session", "Trial session (example)", "حصة تجريبية (مثال)", 30),
      service("session", "One-to-one session (example)", "حصة فردية (مثال)", 60),
      faq("faq_levels", "Which levels or subjects do you teach?", "ما المستويات أو المواد التي تدرّسونها؟"),
      faq("faq_packages", "Do you offer packages?", "هل توجد باقات؟"),
      FAQ_LOCATION,
    ],
    leadFields: [
      field("name", "Name", "الاسم", true),
      field("goal", "Goal or subject", "الهدف أو المادة", true),
      field("level", "Current level", "المستوى الحالي"),
      field("preferred_schedule", "Preferred days and times", "الأيام والأوقات المفضّلة"),
    ],
    policies: [CANCELLATION, DEPOSITS, { key: "packages", label: L("Packages and expiry", "الباقات ومدة صلاحيتها") }],
    alwaysHandoverTopics: [
      L("injuries, pain or medical conditions", "الإصابات أو الألم أو الحالات الطبية"),
      L("diet or supplement advice", "نصائح الحمية أو المكمّلات الغذائية"),
      L("refunds", "استرداد المبالغ"),
      L("concerns about a child's safety or wellbeing", "المخاوف المتعلقة بسلامة طفل"),
    ],
    tone: L("Encouraging, clear and patient.", "مشجّع وواضح وصبور."),
    promptFragment:
      "This is a tutor or fitness coach. Help the customer find a session time and note their goal and level. " +
      "Do not give medical, injury, diet or exam-result promises; hand those over.",
  },
  {
    id: "restaurant",
    label: L("Restaurant or cafe", "مطعم أو مقهى"),
    description: L("Answers questions and notes enquiries for the team. No table booking.", "يجيب عن الأسئلة ويسجّل الاستفسارات للفريق. بدون حجز طاولات."),
    skills: ["knowledge", "leads"],
    hours: week(ALL_DAYS, [[720, 1380]]),
    items: [
      FAQ_LOCATION,
      faq("faq_menu", "Where can I see the menu?", "أين أجد قائمة الطعام؟"),
      faq("faq_delivery", "Do you deliver?", "هل يوجد توصيل؟"),
      faq("faq_parking", "Is there parking?", "هل توجد مواقف سيارات؟"),
      faq("faq_groups", "Do you take group or event bookings?", "هل تستقبلون حجوزات المجموعات أو المناسبات؟"),
    ],
    leadFields: [
      field("name", "Name", "الاسم", true),
      field("enquiry", "What they need (group table, event, catering)", "المطلوب (طاولة لمجموعة، مناسبة، تموين)", true),
      field("party_size", "Number of people", "عدد الأشخاص"),
      field("date_time", "Date and time", "التاريخ والوقت"),
    ],
    policies: [CANCELLATION, DEPOSITS],
    alwaysHandoverTopics: [
      L("allergies and dietary safety", "الحساسية الغذائية وسلامة الطعام"),
      L("complaints about food or service", "الشكاوى من الطعام أو الخدمة"),
      L("pricing for events or catering", "أسعار المناسبات أو التموين"),
      L("refunds", "استرداد المبالغ"),
    ],
    tone: L("Welcoming and brief.", "مرحِّب ومختصر."),
    promptFragment:
      "This is a restaurant or cafe. Answer from the business facts and take enquiries for the team. You cannot reserve a table: " +
      "save the details as a lead and say the team will reply. Never say a dish is safe for an allergy or diet; hand that over.",
  },
];

export interface IndustryTemplateSummary {
  id: string; label: Localised; description: Localised; skills: TemplateSkill[];
  leadFieldKeys: string[]; policyKeys: string[]; serviceCount: number; faqCount: number;
}

/** The choices for the signup screen, in a fixed order. */
export function listIndustryTemplates(): IndustryTemplateSummary[] {
  return INDUSTRY_TEMPLATES.map((t) => ({
    id: t.id, label: t.label, description: t.description, skills: [...t.skills],
    leadFieldKeys: t.leadFields.map((f) => f.key), policyKeys: t.policies.map((p) => p.key),
    serviceCount: t.items.filter((i) => i.kind === "service").length, faqCount: t.items.filter((i) => i.kind === "faq").length,
  }));
}
export function getIndustryTemplate(id: string): IndustryTemplate | undefined {
  return INDUSTRY_TEMPLATES.find((t) => t.id === id);
}

export interface ApplyTemplateOptions {
  /** Language of the names and labels written to the database. Default "en". */
  language?: TemplateLanguage;
  now?: number;
  /** Starter services and FAQs are created switched off, so the agent never quotes a placeholder. true creates them switched on. */
  activateStarterItems?: boolean;
  /** If given and no staff exist yet, one bookable staff member is created with this name (booking offers no slots without one). */
  firstStaffName?: string;
}
export interface ApplyTemplateResult {
  templateId: string;
  language: TemplateLanguage;
  /** Packs to enable for the tenant, besides core. */
  skills: TemplateSkill[];
  /** For the tenant module's `configure({ profile })`: this module does not own the profile. */
  profilePatch: Pick<TenantProfile, "instructions" | "alwaysHandoverTopics">;
  promptFragment: string;
  /** What this call added; all zero / false when the template was already applied. */
  created: { items: number; leadFields: number; policies: number; hoursSet: boolean; staff: boolean };
}

/**
 * Writes a template's starter data. Only adds what is missing, so applying twice changes nothing and never
 * overwrites what the owner edited. The skill migrations must already be applied; tables of skills the tenant
 * does not have are skipped.
 */
export function applyIndustryTemplate(db: Db, templateId: string, opts: ApplyTemplateOptions = {}): ApplyTemplateResult {
  const t = getIndustryTemplate(templateId);
  if (!t) throw new Error(`unknown industry template: ${templateId}`);
  const lang: TemplateLanguage = opts.language === "ar" ? "ar" : "en";
  const now = opts.now ?? Date.now();
  const created = { items: 0, leadFields: 0, policies: 0, hoursSet: false, staff: false };

  db.transaction(() => {
    if (tableExists(db, "hours") && getHours(db).length === 0) { setHours(db, t.hours); created.hoursSet = true; }
    if (tableExists(db, "items")) {
      for (const it of t.items) {
        if (it.kind === "service" && !t.skills.includes("booking")) continue;
        const id = `tpl_${t.id}_${it.key}`;
        if (db.exec("SELECT 1 FROM items WHERE id = ?", id).length) continue;
        upsertItem(db, {
          id, kind: it.kind, name: it.name[lang], description: it.description[lang],
          priceMinor: null, currency: null, durationMin: it.durationMin, active: opts.activateStarterItems === true,
        }, now);
        created.items++;
      }
    }
    if (tableExists(db, "policies")) {
      for (const p of t.policies) {
        if (db.exec("SELECT 1 FROM policies WHERE key = ?", p.key).length) continue;
        db.exec("INSERT INTO policies (key, text) VALUES (?, '')", p.key); // blank placeholder for the owner
        created.policies++;
      }
    }
    if (t.skills.includes("leads") && tableExists(db, "lead_fields")) {
      const existing = getLeadFields(db);
      const missing = t.leadFields.filter((f) => !existing.some((e) => e.key === f.key));
      if (missing.length) {
        setLeadFields(db, [
          ...existing.map((e, i) => ({ key: e.key, label: e.label, required: e.required, order: i })),
          ...missing.map((f, i) => ({ key: f.key, label: f.label[lang], required: f.required, order: existing.length + i })),
        ]);
        created.leadFields = missing.length;
      }
    }
    const staffName = opts.firstStaffName?.trim();
    if (staffName && t.skills.includes("booking") && tableExists(db, "staff") && db.exec("SELECT 1 FROM staff LIMIT 1").length === 0) {
      createStaff(db, { id: "tpl_staff_1", name: staffName });
      created.staff = true;
    }
  });

  return {
    templateId: t.id, language: lang, skills: [...t.skills],
    profilePatch: { instructions: t.tone[lang], alwaysHandoverTopics: t.alwaysHandoverTopics.map((x) => x[lang]) },
    promptFragment: t.promptFragment,
    created,
  };
}
