import { db } from "./db.js";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function prevMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

async function counts(bid, month) {
  const countOne = async (sql) => (await db.prepare(sql).get(bid, month)).n;
  return {
    calls: await countOne("SELECT COUNT(*)::int n FROM calls WHERE business_id = ? AND substr(started_at,1,7) = ?"),
    leads: await countOne("SELECT COUNT(*)::int n FROM leads WHERE business_id = ? AND substr(created_at,1,7) = ?"),
    bookings: await countOne("SELECT COUNT(*)::int n FROM bookings WHERE business_id = ? AND status != 'cancelled' AND substr(start_at,1,7) = ?"),
  };
}

export async function computeStats(business, month) {
  const bid = business.id;
  const calls = await db.prepare("SELECT * FROM calls WHERE business_id = ? AND substr(started_at,1,7) = ?").all(bid, month);
  const leads = await db.prepare("SELECT * FROM leads WHERE business_id = ? AND substr(created_at,1,7) = ?").all(bid, month);
  const bookings = await db.prepare("SELECT * FROM bookings WHERE business_id = ? AND substr(start_at,1,7) = ?").all(bid, month);
  const followUps = await db.prepare("SELECT * FROM follow_ups WHERE business_id = ? AND substr(created_at,1,7) = ?").all(bid, month);

  const durations = calls.filter((c) => c.ended_at)
    .map((c) => (new Date(c.ended_at) - new Date(c.started_at.replace(" ", "T") + "Z")) / 1000)
    .filter((d) => d > 0 && d < 7200);
  const active = bookings.filter((b) => b.status !== "cancelled");
  const byDay = {};
  for (const b of active) {
    const d = DAY_NAMES[new Date(b.start_at.slice(0, 10) + "T12:00:00Z").getUTCDay()];
    byDay[d] = (byDay[d] || 0) + 1;
  }
  const busiestDay = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const statusCount = (s) => leads.filter((l) => l.status === s).length;
  const converted = leads.filter((l) => ["booked", "won"].includes(l.status)).length;

  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daily = Array.from({ length: daysInMonth }, (_, i) => {
    const day = `${month}-${String(i + 1).padStart(2, "0")}`;
    return {
      day,
      calls: calls.filter((c) => c.started_at.startsWith(day)).length,
      bookings: active.filter((b) => b.start_at.startsWith(day)).length,
    };
  });

  return {
    month,
    calls: {
      total: calls.length,
      booked: calls.filter((c) => c.outcome === "booked").length,
      leadCaptured: calls.filter((c) => c.outcome === "lead_captured").length,
      infoOnly: calls.filter((c) => c.outcome === "info").length,
      phone: calls.filter((c) => c.source === "phone").length,
      avgDurationSec: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
    },
    leads: {
      new: leads.length,
      byStatus: Object.fromEntries(["new", "contacted", "qualified", "booked", "won", "lost"].map((s) => [s, statusCount(s)])),
      conversionRate: leads.length ? Math.round((converted / leads.length) * 100) : 0,
      pipelineValue: leads.reduce((a, l) => a + (l.value || 0), 0),
      wonValue: leads.filter((l) => l.status === "won").reduce((a, l) => a + (l.value || 0), 0),
    },
    bookings: {
      total: active.length,
      cancelled: bookings.length - active.length,
      byAI: active.filter((b) => b.source === "ai_receptionist").length,
      busiestDay,
      byWeekday: byDay,
    },
    followUps: {
      total: followUps.length,
      leadsChased: new Set(followUps.map((f) => f.lead_id)).size,
    },
    previousMonth: { month: prevMonth(month), ...(await counts(bid, prevMonth(month))) },
    daily,
  };
}
