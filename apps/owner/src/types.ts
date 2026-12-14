// What the screens work with. The backend's own JSON shapes live in api.ts (the Raw* types and adapters);
// nothing outside api.ts and mockServer.ts should know them.

export type Channel = "whatsapp" | "web";
export type Mode = "agent" | "human" | "paused";
export type Filter = "needs_person" | "agent" | "all";
export type Role = "owner" | "agent" | "viewer";

export interface Conversation {
  id: string;
  contactName: string;
  channel: Channel;
  mode: Mode;
  lastText: string;
  lastAt: number;
  needsPerson: boolean;
}

export interface Message {
  id: string;
  seq: number;
  direction: "in" | "out";
  author: "customer" | "agent" | "staff" | "app" | "system";
  kind: string;
  text: string;
  at: number;
  status: string;
}

export interface Profile {
  businessName: string;
  timezone: string;
  instructions: string;
  alwaysHandoverTopics: string[];
  languages: string[];
}
export interface Settings { profile: Profile; autoReplies: string[] }

export interface Item {
  id: string;
  kind: "service" | "product" | "faq";
  name: string;
  description: string;
  priceMinor: number | null;
  currency: string | null;
  durationMin: number | null;
  active: boolean;
}
export type ItemInput = Omit<Item, "id">;
/** weekday 0 = Sunday … 6 = Saturday; minutes from midnight in the business time zone. */
export interface HoursRow { weekday: number; openMin: number; closeMin: number }
export interface Policy { key: string; text: string }
export interface Knowledge { items: Item[]; hours: HoursRow[]; policies: Policy[] }

export interface Booking {
  id: string;
  contactName: string;
  itemName: string;
  staffName: string;
  startAt: number;
  endAt: number;
  status: "requested" | "confirmed" | "cancelled" | "completed" | "no_show";
}

export interface Lead { id: string; contactName: string; status: string; data: Record<string, string>; createdAt: number }

export interface Usage { month: string; replies: number; repliesWeb: number; repliesWhatsapp: number; waFree: number; waBillable: number }

/** A person who takes bookings. `itemIds`/`hours` are null when the backend did not send them. */
export interface StaffMember { id: string; name: string; active: boolean; itemIds: string[] | null; hours: HoursRow[] | null }

export interface Member { id: string; email: string; name: string; role: Role; pending: boolean }

export interface Plan { name: string; status: string; trialEndsAt: number | null }
export interface Me { name: string; email: string; role: Role; tenantId: string; tenantName: string; plan: Plan | null; widgetKey: string | null }

export interface Upgrade { id: string; name: string; priceUsd: number; repliesPerMonth: number; url: string | null }
export interface Billing { plan: string; status: string; replies: number; limit: number; checkoutUrl: string | null; upgrades: Upgrade[] }

/** null = the server did not say (GET status only knows `connected` and `paymentMethod`; the rest comes back from connecting). */
export interface ConnectStatus { connected: boolean; subscribed: boolean | null; registered: boolean | null; paymentMethod: boolean | null; templates: boolean | null }

export interface Template { id: string; name: { en: string; ar: string } }
export interface AccountEvent { id: string; kind: string; at: number; event: string }
export interface LinkCode { code: string; waUrl: string | null }

export type LiveEvent =
  | { type: "message"; conversationId: string; message: Message }
  | { type: "mode"; conversationId: string; mode: Mode }
  | { type: "needs_person"; conversationId: string }
  | { type: "status"; conversationId: string; messageId: string; status: string };
