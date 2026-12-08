import { BUSINESS_TIME_ZONE } from "@/lib/dates";

const mxn = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

/** 123450 → "$1,234.50" */
export function formatMxn(cents: number): string {
  return mxn.format(cents / 100);
}

const dateTime = new Intl.DateTimeFormat("es-MX", {
  timeZone: BUSINESS_TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatDateTime(d: Date): string {
  return dateTime.format(d);
}

/** "2026-12-12" → "sáb, 12 dic 2026" (a calendar day, no time zone shift). */
export function formatDay(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00Z`);
  return new Intl.DateTimeFormat("es-MX", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}
