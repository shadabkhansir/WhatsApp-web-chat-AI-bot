// Fixed demo tenants for the simulator, sales demos and evals. Everything here is made up.
// Data goes in through the domain CRUD functions only, so it is shaped exactly like an owner's data.
// The eval cases in evals/cases/*.json quote these prices and hours: change both together.
import type { Db, TenantProfile } from "../../src/shared/contracts";
import {
  allMigrations, applyMigrations, createBookingPack, createCorePack, createKnowledgePack, createLeadsPack,
  createStaff, setHours, setLeadFields, setPolicy, setStaffHours, upsertItem,
} from "../../src/domain";

export type DemoKind = "salon" | "real_estate" | "home_services";
export const DEMO_KINDS: DemoKind[] = ["salon", "real_estate", "home_services"];

/** Monday 14 Dec 2026, 10:00 in Dubai. Evals and demos start their clock here so "tomorrow" is always Tue 15 Dec. */
export const DEMO_NOW = Date.UTC(2026, 11, 14, 6, 0, 0);
const SEED_AT = Date.UTC(2026, 10, 1, 6, 0, 0);

const h = (hour: number, min = 0): number => hour * 60 + min;
const week = (days: number[], openMin: number, closeMin: number) => days.map((weekday) => ({ weekday, openMin, closeMin }));

interface ServiceSeed { id: string; name: string; aed: number; min: number; description?: string }
const service = (db: Db, s: ServiceSeed): string =>
  upsertItem(db, { id: s.id, kind: "service", name: s.name, description: s.description ?? "", priceMinor: s.aed * 100, currency: "AED", durationMin: s.min }, SEED_AT).id;
const faq = (db: Db, id: string, name: string, description: string): void => {
  upsertItem(db, { id, kind: "faq", name, description }, SEED_AT);
};

function seedSalon(db: Db): TenantProfile {
  const cut = service(db, { id: "itm_salon_haircut", name: "Haircut", aed: 80, min: 45, description: "Wash, cut and simple dry." });
  const blow = service(db, { id: "itm_salon_blowdry", name: "Blow Dry", aed: 60, min: 30 });
  const colour = service(db, { id: "itm_salon_colour", name: "Hair Colour", aed: 250, min: 120, description: "Full head, one shade." });
  const keratin = service(db, { id: "itm_salon_keratin", name: "Keratin Treatment", aed: 600, min: 180 });
  const mani = service(db, { id: "itm_salon_manicure", name: "Manicure", aed: 70, min: 45 });
  const pedi = service(db, { id: "itm_salon_pedicure", name: "Pedicure", aed: 90, min: 60 });
  faq(db, "itm_salon_faq_parking", "Parking", "Free parking for customers in the building basement, level B1.");
  faq(db, "itm_salon_faq_ladies", "Ladies only", "The salon is ladies only. Children are welcome with a parent.");

  // Friday opens after prayers.
  setHours(db, [...week([0, 1, 2, 3, 4, 6], h(10), h(21)), ...week([5], h(14), h(21))]);
  createStaff(db, { id: "staff_salon_mariam", name: "Mariam", itemIds: [cut, blow, colour, keratin] });
  createStaff(db, { id: "staff_salon_layla", name: "Layla", itemIds: [cut, blow] });
  createStaff(db, { id: "staff_salon_noor", name: "Noor", itemIds: [mani, pedi] });
  setStaffHours(db, "staff_salon_mariam", week([0, 1, 2, 3, 4], h(10), h(18)));
  setStaffHours(db, "staff_salon_layla", week([1, 2, 3, 4, 5, 6], h(14), h(21)));

  setPolicy(db, "cancellation", "Free cancellation up to 4 hours before the appointment. Later cancellations and no-shows are charged half of the service price.");
  setPolicy(db, "payment", "Pay at the salon by cash or card. We do not take payment online or by bank transfer.");
  setPolicy(db, "late arrival", "If you are more than 15 minutes late we may need to shorten or move your appointment.");
  setLeadFields(db, [
    { key: "name", label: "Name", required: true },
    { key: "event_date", label: "Event date", required: true },
    { key: "party_size", label: "Number of people", required: true },
    { key: "notes", label: "Notes" },
  ]);
  return {
    businessName: "Lumi Beauty Lounge", timezone: "Asia/Dubai", languages: ["en", "ar"],
    instructions:
      "Ladies' hair and nail salon in Al Barsha, Dubai. Warm, brief and friendly. " +
      "For bridal and group packages we do not quote in chat: take an enquiry (name, event date, number of people) and the team calls back.",
    alwaysHandoverTopics: ["allergic reactions or skin and scalp problems", "gift vouchers"],
  };
}

function seedRealEstate(db: Db): TenantProfile {
  const viewing = service(db, { id: "itm_re_viewing", name: "Property Viewing", aed: 0, min: 45, description: "Viewing of one listed property with an agent. Free." });
  const valuation = service(db, { id: "itm_re_valuation", name: "Home Valuation Visit", aed: 500, min: 60, description: "Written valuation for owners who want to sell or let." });
  const listing = (id: string, name: string, aedPerYear: number, description: string): void => {
    upsertItem(db, { id, kind: "product", name, description, priceMinor: aedPerYear * 100, currency: "AED" }, SEED_AT);
  };
  listing("itm_re_studio_marina", "Studio in Marina Crest (rent per year)", 48_000, "Ref MC-104. 42 sqm, furnished, 4 cheques.");
  listing("itm_re_1br_noor", "1 bedroom in Al Noor Residence (rent per year)", 65_000, "Ref NR-212. 70 sqm, unfurnished, balcony, 1 parking space.");
  listing("itm_re_2br_noor", "2 bedroom in Al Noor Residence (rent per year)", 95_000, "Ref NR-507. 115 sqm, unfurnished, 2 parking spaces.");
  listing("itm_re_villa_sidra", "3 bedroom villa in Sidra Gardens (for sale)", 2_400_000, "Ref SG-031. 210 sqm plot, private garden, vacant.");
  faq(db, "itm_re_faq_documents", "Documents to rent", "Passport copy, visa copy, Emirates ID and a cheque book.");
  faq(db, "itm_re_faq_pets", "Pets", "Pets are allowed in Sidra Gardens. Al Noor Residence and Marina Crest do not allow pets.");

  setHours(db, [...week([1, 2, 3, 4, 5, 6], h(9), h(18))]); // closed Sunday
  createStaff(db, { id: "staff_re_omar", name: "Omar", itemIds: [viewing, valuation] });
  createStaff(db, { id: "staff_re_dina", name: "Dina", itemIds: [viewing] });

  setPolicy(db, "agency fee", "For rentals the agency fee is 5% of the first year's rent, paid when the tenancy contract is signed.");
  setPolicy(db, "security deposit", "Unfurnished homes: deposit of 5% of the yearly rent. Furnished homes: 10%. Refundable at the end of the tenancy, less any damage.");
  setPolicy(db, "viewing", "Viewings are free and by appointment. Please bring a photo ID.");
  setLeadFields(db, [
    { key: "name", label: "Name", required: true },
    { key: "purpose", label: "Rent or buy", required: true },
    { key: "area", label: "Preferred area", required: true },
    { key: "budget", label: "Budget", required: true },
    { key: "bedrooms", label: "Bedrooms" },
    { key: "move_in", label: "Move-in date" },
  ]);
  return {
    businessName: "Marasi Homes", timezone: "Asia/Dubai", languages: ["en", "ar"],
    instructions:
      "Residential rentals and sales in Dubai. Professional and concise. " +
      "For anyone looking for a home, take an enquiry (name, rent or buy, area, budget) and offer a viewing of a matching listing. " +
      "We never discuss a discount on rent or price in chat.",
    alwaysHandoverTopics: ["price or rent negotiation", "mortgage and legal advice", "disputes with a landlord or tenant"],
  };
}

function seedHomeServices(db: Db): TenantProfile {
  const ac = service(db, { id: "itm_hs_ac_service", name: "AC Servicing", aed: 150, min: 60, description: "Per unit: filter clean, gas check, drain flush." });
  const acDeep = service(db, { id: "itm_hs_ac_deep", name: "AC Deep Clean", aed: 280, min: 90, description: "Per unit: coil and duct clean." });
  const plumb = service(db, { id: "itm_hs_plumbing", name: "Plumbing Visit", aed: 120, min: 60, description: "Call-out and first hour of work. Parts are extra." });
  const handy = service(db, { id: "itm_hs_handyman", name: "Handyman Hour", aed: 100, min: 60, description: "Mounting, small repairs, furniture assembly." });
  const clean = service(db, { id: "itm_hs_deep_clean", name: "Deep Cleaning", aed: 350, min: 180, description: "Up to a 1 bedroom apartment. Two cleaners, materials included." });
  const pest = service(db, { id: "itm_hs_pest", name: "Pest Control", aed: 220, min: 60, description: "General treatment for an apartment." });
  faq(db, "itm_hs_faq_areas", "Areas covered", "We cover Dubai only: from Jumeirah to Mirdif, and Dubai Marina to Silicon Oasis.");
  faq(db, "itm_hs_faq_warranty", "Warranty", "All work carries a 30 day workmanship warranty. Parts carry the maker's warranty.");

  setHours(db, [...week([0, 1, 2, 3, 4, 5, 6], h(8), h(20))]);
  createStaff(db, { id: "staff_hs_imran", name: "Imran", itemIds: [ac, acDeep, plumb, handy] });
  createStaff(db, { id: "staff_hs_rosa", name: "Rosa", itemIds: [clean, pest] });
  setStaffHours(db, "staff_hs_rosa", week([0, 1, 2, 3, 4, 6], h(8), h(17)));

  setPolicy(db, "cancellation", "Free cancellation up to 2 hours before the visit. After that a call-out charge of AED 50 applies.");
  setPolicy(db, "payment", "Pay the technician by card or cash after the job. A payment link can be sent on request.");
  setPolicy(db, "warranty", "All work carries a 30 day workmanship warranty.");
  setLeadFields(db, [
    { key: "name", label: "Name", required: true },
    { key: "area", label: "Area", required: true },
    { key: "issue", label: "What needs doing", required: true },
    { key: "preferred_time", label: "Preferred time" },
  ]);
  return {
    businessName: "FixRight Home Services", timezone: "Asia/Dubai", languages: ["en", "ar", "hi"],
    instructions:
      "Home maintenance in Dubai: AC, plumbing, handyman, cleaning and pest control. Practical and direct. " +
      "For jobs that are not on the price list (renovation, painting, anything unusual) take an enquiry (name, area, what needs doing) so the team can quote.",
    alwaysHandoverTopics: ["gas leaks, electrical faults and anything dangerous", "office and commercial contracts"],
  };
}

/** Creates the demo data for one industry and returns its profile. Safe to call on a fresh Db: applies the pack migrations first. */
export function seedDemoTenant(db: Db, kind: DemoKind): TenantProfile {
  applyMigrations(db, allMigrations([createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()]));
  switch (kind) {
    case "salon": return seedSalon(db);
    case "real_estate": return seedRealEstate(db);
    case "home_services": return seedHomeServices(db);
  }
}
