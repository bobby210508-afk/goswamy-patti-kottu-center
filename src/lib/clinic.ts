export const SLOT_COUNT = 9;
export const SLOT_CAPACITY = 5;
export const BOOKING_FEE_PAISE = 1100;

export const PAIN_TYPES = ["Mild", "Moderate", "Severe", "Chronic"] as const;
export type PainType = (typeof PAIN_TYPES)[number];

export const BOOKING_STATUSES = [
  "PAYMENT_PENDING",
  "AWAITING_RECEPTIONIST",
  "PAYMENT_REVIEW",
  "CONFIRMED",
  "COMPLETED",
  "EXPIRED",
  "PAYMENT_FAILED"
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export function getSlotLabel(index: number): string {
  const start = 10 + index;
  const end = start + 1;
  const format = (hour: number) => {
    const suffix = hour >= 12 ? "PM" : "AM";
    const displayHour = hour % 12 || 12;
    return `${displayHour}${suffix}`;
  };
  return `${format(start)} – ${format(end)}`;
}

export function indiaToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

export function formatDate(date: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata"
  }).format(new Date(`${date}T00:00:00+05:30`));
}

export function clinicIsOpen(): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  return hour >= 10 && hour < 19;
}

export function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
