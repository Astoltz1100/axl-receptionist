import { db } from "./db.js";

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Current wall-clock time in a timezone as 'YYYY-MM-DDTHH:MM'. */
export function nowLocal(timezone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "UTC",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

const toMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function addMinutes(local, minutes) {
  const d = new Date(local + ":00Z");
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}

export function weekdayKey(dateStr) {
  return DAY_KEYS[new Date(dateStr + "T12:00:00Z").getUTCDay()];
}

/** Free slot start times ('YYYY-MM-DDTHH:MM') on a date, based on hours and existing bookings. */
export async function freeSlots(business, dateStr, preloaded) {
  const hours = JSON.parse(business.hours)[weekdayKey(dateStr)];
  if (!hours) return [];
  const len = business.slot_minutes || 60;
  const now = nowLocal(business.timezone);
  const taken = preloaded ?? await db.prepare(
    `SELECT start_at, end_at FROM bookings WHERE business_id = ? AND status != 'cancelled' AND substr(start_at,1,10) = ?`,
  ).all(business.id, dateStr);

  const slots = [];
  for (let m = toMin(hours.open); m + len <= toMin(hours.close); m += len) {
    const start = `${dateStr}T${fromMin(m)}`;
    const end = addMinutes(start, len);
    if (start <= now) continue;
    if (taken.some((b) => start < b.end_at && end > b.start_at)) continue;
    slots.push(start);
  }
  return slots;
}

/** Next N free slots across the coming days. */
export async function nextFreeSlots(business, count = 6, fromDate) {
  const out = [];
  let date = fromDate || nowLocal(business.timezone).slice(0, 10);
  // One query for the whole 30-day window instead of one per day.
  const taken = await db.prepare(
    `SELECT start_at, end_at FROM bookings WHERE business_id = ? AND status != 'cancelled' AND start_at >= ? AND start_at < ?`,
  ).all(business.id, date, addMinutes(date + "T00:00", 31 * 24 * 60).slice(0, 10));
  for (let i = 0; i < 30 && out.length < count; i++) {
    out.push(...(await freeSlots(business, date, taken)));
    date = addMinutes(date + "T00:00", 24 * 60).slice(0, 10);
  }
  return out.slice(0, count);
}

export async function isSlotFree(business, start) {
  return (await freeSlots(business, start.slice(0, 10))).includes(start);
}

export function formatSlot(local) {
  const d = new Date(local + ":00Z");
  return d.toLocaleString("en-US", {
    timeZone: "UTC", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export async function createBooking(business, { name, phone, email, service, start, notes, source, leadId }) {
  const end = addMinutes(start, business.slot_minutes || 60);
  const { lastInsertRowid } = await db.prepare(
    `INSERT INTO bookings (business_id, lead_id, customer_name, customer_phone, customer_email, service, start_at, end_at, notes, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(business.id, leadId ?? null, name, phone || "", email || "", service || "", start, end, notes || "", source || "manual");
  return await db.prepare("SELECT * FROM bookings WHERE id = ?").get(lastInsertRowid);
}
