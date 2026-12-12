// Shapes of the staff API. Mirrors the edge Worker's JSON; keep in step with src/shared/contracts.ts.

export type Channel = "whatsapp" | "web";
export type Mode = "agent" | "human" | "paused";
export type Filter = "needs_person" | "agent" | "all";
export type Stamp = number | string;

export interface Conversation {
  id: string;
  contactName: string;
  channel: Channel;
  mode: Mode;
  lastText: string;
  lastAt: Stamp;
  needsPerson: boolean;
}

export interface Message {
  id: string;
  direction: "in" | "out";
  author: "customer" | "agent" | "staff" | "app" | "system";
  kind: string;
  text: string;
  at: Stamp;
  status?: string;
}

export interface Settings {
  businessName: string;
  timezone: string;
  instructions: string;
  alwaysHandoverTopics: string[];
  languages: string[];
  autoReplies: string[];
}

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

export interface Booking {
  id: string;
  contactName: string;
  itemName: string;
  staffName: string;
  startAt: Stamp;
  endAt: Stamp;
  status: string;
}

export interface Lead {
  id: string;
  contactName: string;
  status: string;
  data: Record<string, unknown>;
  createdAt: Stamp;
}

export interface Usage { replies: number; freeMessagesLeft: number; estimatedMetaCostUsd: number }

export type LiveEvent =
  | { type: "message"; conversationId: string; message: Message }
  | { type: "conversation"; conversation: Conversation };
