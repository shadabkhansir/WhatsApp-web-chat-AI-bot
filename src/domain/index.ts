// Public surface of src/domain. Other modules import from here only.
export { createCorePack, HANDOVER_REASONS } from "./common/core";
export { allMigrations, applyMigrations, formatPrice } from "./common/util";
export {
  createKnowledgePack, upsertItem, listItems, deleteItem, setPolicy, listPolicies, setHours, getHours, importItemsCsv, searchItems,
  normaliseText,
} from "./knowledge/index";
export type { Item, ItemInput, ItemKind, HoursRow } from "./knowledge/index";
export {
  createBookingPack, listBookings, createStaff, listStaff, setStaffHours, addTimeOff, cancelBookingByStaff, approveBookingByStaff,
  dueReminders, markReminded, purgeExpiredHolds, freeSlots,
  createResource, listResources, setItemResources, completePastBookings, bookingTick, bookingTemplateParams, bookingConfirmationTemplate,
} from "./booking/index";
export type { Booking, BookingStatus, Staff, Slot, Resource, SlotOptions, BookingPack, BookingPackOptions } from "./booking/index";
export { createLeadsPack, setLeadFields, getLeadFields, listLeads, scoreLead, referralSourceFor, exportLeadsCsv } from "./leads/index";
export type { Lead, LeadField, LeadsPackOptions } from "./leads/index";
export { INDUSTRY_TEMPLATES, listIndustryTemplates, getIndustryTemplate, applyIndustryTemplate } from "./templates/index";
export type { IndustryTemplate, IndustryTemplateSummary, ApplyTemplateOptions, ApplyTemplateResult, TemplateLanguage, TemplateSkill } from "./templates/index";
