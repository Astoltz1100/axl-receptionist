import express from "express";
import cookieParser from "cookie-parser";
import twilio from "twilio";
import { db, getBusiness } from "./db.js";
import { registerAuthRoutes, requireAuth } from "./auth.js";
import { registerOwnerRoutes, isOwner } from "./owner.js";
import { PLANS, getPlan } from "./plans.js";
import { callTurn, finalizeCall, draftFollowUp, writeReportNarrative, upsertLead, isDemoMode } from "./agent.js";
import { freeSlots, nextFreeSlots, isSlotFree, createBooking, nowLocal, addMinutes } from "./scheduling.js";
import { computeStats } from "./reports.js";
import { BILLING_ENABLED, billingInfo, hasActiveSubscription, registerBillingWebhook, registerBillingRoutes, requireSubscription } from "./billing.js";

// Running on Netlify (or with NODE_ENV=production): hide internal error details from visitors.
const IS_HOSTED = process.env.NODE_ENV === "production" || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);

const app = express();
app.set("trust proxy", true);
registerBillingWebhook(app); // needs the raw body, so it goes before express.json()
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

registerAuthRoutes(app);
registerBillingRoutes(app, requireAuth, wrap);
registerOwnerRoutes(app, wrap);

// ------------------------------------------------------------------ account & business

app.get("/healthz", (req, res) => res.send("ok"));
app.get("/api/plans", (req, res) => res.json(PLANS));
app.get("/api/config", (req, res) => res.json({ supportEmail: process.env.SUPPORT_EMAIL || "", billing: BILLING_ENABLED }));

/** Real phone calls this month (test calls from the dashboard don't count toward the plan). */
async function phoneCallsThisMonth(business) {
  const month = nowLocal(business.timezone).slice(0, 7);
  return (await db.prepare("SELECT COUNT(*)::int n FROM calls WHERE business_id = ? AND source = 'phone' AND substr(started_at,1,7) = ?").get(business.id, month)).n;
}

app.get("/api/me", requireAuth, async (req, res) => {
  const owner = isOwner(req.user);
  res.json({ user: { ...req.user, isOwner: owner }, business: { ...req.business, hours: JSON.parse(req.business.hours) },
    demoMode: owner && isDemoMode(), // only the owner needs to know the AI key is missing
    plan: getPlan(req.business.plan), usage: { calls: await phoneCallsThisMonth(req.business) }, billing: billingInfo(req.business),
    texting: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && req.business.twilio_number) });
});

const BUSINESS_FIELDS = ["name", "industry", "description", "services", "phone", "timezone", "slot_minutes",
  "agent_name", "agent_tone", "faq", "auto_chase", "chase_days"]; // the phone number is assigned on the Owner page

app.put("/api/business", requireAuth, async (req, res) => {
  const b = req.body || {};
  if (b.timezone) {
    try { new Intl.DateTimeFormat("en", { timeZone: b.timezone }); } catch { return res.status(400).json({ error: "Unknown timezone." }); }
  }
  const sets = [], vals = [];
  for (const f of BUSINESS_FIELDS) if (f in b) { sets.push(`${f} = ?`); vals.push(typeof b[f] === "boolean" ? Number(b[f]) : b[f]); }
  if (b.hours) { sets.push("hours = ?"); vals.push(JSON.stringify(b.hours)); }
  if (sets.length) await db.prepare(`UPDATE businesses SET ${sets.join(", ")} WHERE id = ?`).run(...vals, req.business.id);
  res.json({ ok: true });
});

// ------------------------------------------------------------------ dashboard

app.get("/api/dashboard", requireAuth, async (req, res) => {
  const bid = req.business.id;
  const today = nowLocal(req.business.timezone);
  const month = today.slice(0, 7);
  const stats = await computeStats(req.business, month);
  res.json({
    stats,
    upcoming: await db.prepare(`SELECT * FROM bookings WHERE business_id = ? AND status = 'confirmed' AND start_at >= ? ORDER BY start_at LIMIT 5`).all(bid, today),
    recentCalls: await db.prepare(`SELECT id, source, caller_number, outcome, summary, status, started_at FROM calls WHERE business_id = ? ORDER BY id DESC LIMIT 5`).all(bid),
    dueLeads: (await db.prepare(`SELECT COUNT(*)::int n FROM leads WHERE business_id = ? AND status IN ('new','contacted') AND next_follow_up <= ?`).get(bid, today.slice(0, 10))).n,
  });
});

// ------------------------------------------------------------------ calls

app.get("/api/calls", requireAuth, async (req, res) => {
  const calls = await db.prepare(`SELECT id, source, caller_number, status, outcome, summary, transcript, started_at, ended_at FROM calls WHERE business_id = ? ORDER BY id DESC LIMIT 200`)
    .all(req.business.id);
  res.json(calls.map((c) => ({ ...c, transcript: JSON.parse(c.transcript) })));
});

// Browser call simulator: start a call, then send caller utterances.
app.post("/api/calls/simulate", requireAuth, requireSubscription, wrap(async (req, res) => {
  const today = nowLocal(req.business.timezone).slice(0, 10);
  const testsToday = (await db.prepare("SELECT COUNT(*)::int n FROM calls WHERE business_id = ? AND source = 'simulator' AND substr(started_at,1,10) = ?").get(req.business.id, today)).n;
  if (testsToday >= 50) return res.status(429).json({ error: "That's 50 test calls today. Test calls reset tomorrow." });
  const { lastInsertRowid } = await db.prepare("INSERT INTO calls (business_id, source, caller_number) VALUES (?, 'simulator', ?)")
    .run(req.business.id, req.body?.callerNumber || "");
  const call = await db.prepare("SELECT * FROM calls WHERE id = ?").get(lastInsertRowid);
  const out = await callTurn(req.business, call, null);
  res.json({ callId: call.id, ...out });
}));

app.post("/api/calls/:id/say", requireAuth, requireSubscription, wrap(async (req, res) => {
  const call = await db.prepare("SELECT * FROM calls WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status === "completed") return res.json({ reply: "", ended: true });
  const text = String(req.body?.text || "").trim().slice(0, 1000);
  if (!text) return res.status(400).json({ error: "Say something." });
  res.json(await callTurn(req.business, call, text));
}));

app.post("/api/calls/:id/hangup", requireAuth, wrap(async (req, res) => {
  const call = await db.prepare("SELECT id FROM calls WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (call) await finalizeCall(req.business, call.id);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ leads

app.get("/api/leads", requireAuth, async (req, res) => {
  const leads = await db.prepare("SELECT * FROM leads WHERE business_id = ? ORDER BY id DESC").all(req.business.id);
  const fu = await db.prepare("SELECT * FROM follow_ups WHERE business_id = ? ORDER BY id").all(req.business.id);
  res.json(leads.map((l) => ({ ...l, followUps: fu.filter((f) => f.lead_id === l.id) })));
});

app.post("/api/leads", requireAuth, async (req, res) => {
  const { name, phone, email, interest, notes, value, sms_ok } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: "Name is required." });
  const lead = await upsertLead(req.business, { name: name.trim(), phone, email, interest, notes, source: "manual" });
  await db.prepare("UPDATE leads SET sms_ok = ? WHERE id = ?").run(sms_ok ? 1 : 0, lead.id);
  if (value) await db.prepare("UPDATE leads SET value = ? WHERE id = ?").run(Number(value) || 0, lead.id);
  res.json(lead);
});

app.put("/api/leads/:id", requireAuth, async (req, res) => {
  const fields = ["name", "phone", "email", "interest", "notes", "status", "value", "next_follow_up"];
  const sets = [], vals = [];
  for (const f of fields) if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f] === "" && f === "next_follow_up" ? null : req.body[f]); }
  if (sets.length) await db.prepare(`UPDATE leads SET ${sets.join(", ")} WHERE id = ? AND business_id = ?`).run(...vals, req.params.id, req.business.id);
  res.json({ ok: true });
});

app.delete("/api/leads/:id", requireAuth, async (req, res) => {
  await db.prepare("DELETE FROM leads WHERE id = ? AND business_id = ?").run(req.params.id, req.business.id);
  res.json({ ok: true });
});

app.post("/api/leads/:id/draft", requireAuth, wrap(async (req, res) => {
  const lead = await db.prepare("SELECT * FROM leads WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (!lead) return res.status(404).json({ error: "Lead not found." });
  res.json(await draftFollowUp(req.business, lead));
}));

app.post("/api/leads/:id/send", requireAuth, wrap(async (req, res) => {
  const lead = await db.prepare("SELECT * FROM leads WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (!lead) return res.status(404).json({ error: "Lead not found." });
  const message = String(req.body?.message || "").trim();
  if (!message) return res.status(400).json({ error: "Message is empty." });
  const problem = cannotText(lead);
  if (problem) return res.status(400).json({ error: problem });
  res.json(await sendFollowUp(req.business, lead, message));
}));

app.post("/api/leads/chase", requireAuth, requireSubscription, wrap(async (req, res) => {
  if (!getPlan(req.business.plan).autoChase) {
    return res.status(403).json({ error: "Automatic lead chasing is included in the Growth and Pro plans. You can still follow up with each lead yourself." });
  }
  res.json(await runChase(req.business));
}));

const OPT_OUT_NOTE = "Reply STOP to opt out.";

function cannotText(lead) {
  if (!lead.phone) return "This lead has no phone number.";
  if (lead.opted_out) return "This lead replied STOP, so they can't be texted.";
  if (!lead.sms_ok) return "This lead hasn't agreed to receive texts.";
  return null;
}

async function sendFollowUp(business, lead, message) {
  message = message.trim();
  if (!/reply stop/i.test(message)) message = `${message}${/[.!?]$/.test(message) ? "" : "."} ${OPT_OUT_NOTE}`;
  let delivery = "not_sent"; // no phone line yet: kept on the lead so nothing is lost
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  if (sid && token && business.twilio_number) {
    try {
      await twilio(sid, token).messages.create({ from: business.twilio_number, to: lead.phone, body: message });
      delivery = "sent";
    } catch (e) { console.error("SMS failed:", e.message); delivery = "failed"; }
  }
  await db.prepare("INSERT INTO follow_ups (lead_id, business_id, channel, message, delivery) VALUES (?, ?, 'sms', ?, ?)")
    .run(lead.id, business.id, message, delivery);
  const next = addMinutes(nowLocal(business.timezone).slice(0, 10) + "T00:00", (business.chase_days || 2) * 1440).slice(0, 10);
  await db.prepare(`UPDATE leads SET follow_up_count = follow_up_count + 1, next_follow_up = ?,
              status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END WHERE id = ?`).run(next, lead.id);
  return { ok: true, delivery };
}

const MAX_CHASES = 4;
async function runChase(business, deadline = Infinity) {
  const today = nowLocal(business.timezone).slice(0, 10);
  const due = await db.prepare(`SELECT * FROM leads WHERE business_id = ? AND status IN ('new','contacted') AND next_follow_up IS NOT NULL
                          AND next_follow_up <= ? AND follow_up_count < ? AND phone != '' AND sms_ok = 1 AND opted_out = 0`).all(business.id, today, MAX_CHASES);
  const results = [];
  for (const lead of due) {
    if (Date.now() > deadline) break; // out of time: the rest are picked up on the next run
    try {
      const { message } = await draftFollowUp(business, lead);
      const { delivery } = await sendFollowUp(business, lead, message);
      results.push({ leadId: lead.id, name: lead.name, delivery });
    } catch (e) { results.push({ leadId: lead.id, name: lead.name, error: e.message }); }
  }
  // Leads that got the maximum number of chases with no response are marked lost.
  await db.prepare(`UPDATE leads SET status = 'lost', next_follow_up = NULL WHERE business_id = ? AND status = 'contacted' AND follow_up_count >= ? AND next_follow_up <= ?`)
    .run(business.id, MAX_CHASES, today);
  return { chased: results.length, results };
}


// ------------------------------------------------------------------ bookings

app.get("/api/bookings", requireAuth, async (req, res) => {
  const { from, to } = req.query;
  res.json(await db.prepare(`SELECT * FROM bookings WHERE business_id = ? AND start_at >= ? AND start_at < ? ORDER BY start_at`)
    .all(req.business.id, from || "0000", to || "9999"));
});

app.get("/api/availability", requireAuth, async (req, res) => {
  res.json(req.query.date ? await freeSlots(req.business, req.query.date) : await nextFreeSlots(req.business, 12));
});

app.post("/api/bookings", requireAuth, async (req, res) => {
  const { name, phone, email, service, start, notes } = req.body || {};
  if (!name?.trim() || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start || "")) return res.status(400).json({ error: "Name and a valid start time are required." });
  if (!await isSlotFree(req.business, start)) return res.status(409).json({ error: "That time isn't available." });
  const lead = (phone || email) ? await upsertLead(req.business, { name, phone, email, interest: service, source: "manual", status: "booked" }) : null;
  res.json(await createBooking(req.business, { name: name.trim(), phone, email, service, start, notes, leadId: lead?.id, source: "manual" }));
});

app.put("/api/bookings/:id", requireAuth, async (req, res) => {
  const { status } = req.body || {};
  if (!["confirmed", "cancelled", "completed"].includes(status)) return res.status(400).json({ error: "Bad status." });
  await db.prepare("UPDATE bookings SET status = ? WHERE id = ? AND business_id = ?").run(status, req.params.id, req.business.id);
  if (status === "completed") {
    await db.prepare(`UPDATE leads SET status = 'won' WHERE id = (SELECT lead_id FROM bookings WHERE id = ?) AND business_id = ?`).run(req.params.id, req.business.id);
  }
  res.json({ ok: true });
});

// ------------------------------------------------------------------ reports

app.get("/api/reports", requireAuth, async (req, res) => {
  res.json(await db.prepare("SELECT id, month, created_at FROM reports WHERE business_id = ? ORDER BY month DESC").all(req.business.id));
});

app.get("/api/reports/:month", requireAuth, async (req, res) => {
  const r = await db.prepare("SELECT * FROM reports WHERE business_id = ? AND month = ?").get(req.business.id, req.params.month);
  if (!r) return res.status(404).json({ error: "No report for that month yet." });
  res.json({ ...r, stats: JSON.parse(r.stats) });
});

app.post("/api/reports", requireAuth, wrap(async (req, res) => {
  const month = req.body?.month;
  if (!/^\d{4}-\d{2}$/.test(month || "")) return res.status(400).json({ error: "Pick a month." });
  const stats = await computeStats(req.business, month);
  // Hosted functions stop after about 10 seconds. If the AI summary takes longer, save the
  // figures now and let the scheduled job write the summary a few minutes later.
  const narrative = await Promise.race([
    writeReportNarrative(req.business, month, stats),
    new Promise((resolve) => setTimeout(() => resolve(""), 7000)),
  ]).catch(() => "");
  await db.prepare(`INSERT INTO reports (business_id, month, stats, narrative) VALUES (?, ?, ?, ?)
              ON CONFLICT (business_id, month) DO UPDATE SET stats = excluded.stats, narrative = excluded.narrative, created_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`)
    .run(req.business.id, month, JSON.stringify(stats), narrative);
  res.json({ month, stats, narrative });
}));

/**
 * Background work, run every 10 minutes (Netlify scheduled function, or a timer when run locally):
 * automatic lead chasing, last month's report on the 1st, and any report summaries still missing.
 * Stops starting new work once `deadline` (a timestamp) has passed; the next run carries on.
 */
export async function runScheduledJobs(deadline = Infinity) {
  const timeLeft = () => Date.now() < deadline;

  const chasers = (await db.prepare("SELECT * FROM businesses WHERE auto_chase = 1").all())
    .filter((b) => getPlan(b.plan).autoChase && hasActiveSubscription(b));
  for (const b of chasers) {
    if (!timeLeft()) return;
    try { const r = await runChase(b, deadline); if (r.chased) console.log(`Auto-chased ${r.chased} leads for ${b.name}`); }
    catch (e) { console.error("auto-chase", e.message); }
  }

  // Reports that were saved without their written summary.
  for (const r of await db.prepare("SELECT * FROM reports WHERE narrative = '' ORDER BY id LIMIT 5").all()) {
    if (!timeLeft()) return;
    try {
      const b = await getBusiness(r.business_id);
      const narrative = await writeReportNarrative(b, r.month, JSON.parse(r.stats));
      await db.prepare("UPDATE reports SET narrative = ? WHERE id = ?").run(narrative, r.id);
    } catch (e) { console.error("report summary", e.message); }
  }

  // Last month's report, early on the 1st of each month (by each business's own time zone).
  const utcDay = new Date().getUTCDate();
  if (utcDay !== 1 && utcDay !== 2) return;
  for (const b of (await db.prepare("SELECT * FROM businesses").all()).filter(hasActiveSubscription)) {
    if (!timeLeft()) return;
    const [y, m] = nowLocal(b.timezone).slice(0, 7).split("-").map(Number);
    const last = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    if (await db.prepare("SELECT 1 FROM reports WHERE business_id = ? AND month = ?").get(b.id, last)) continue;
    if (!await db.prepare("SELECT 1 FROM calls WHERE business_id = ? LIMIT 1").get(b.id)) continue;
    try {
      // Save the figures first; the summary is filled in above on this or the next run.
      const stats = await computeStats(b, last);
      await db.prepare("INSERT INTO reports (business_id, month, stats, narrative) VALUES (?, ?, ?, '') ON CONFLICT DO NOTHING").run(b.id, last, JSON.stringify(stats));
      console.log(`Started ${last} report for ${b.name}`);
    } catch (e) { console.error("report", e.message); }
  }
}

// ------------------------------------------------------------------ Twilio voice webhooks
// Point your Twilio number's "A call comes in" webhook to POST {PUBLIC_URL}/twilio/voice

function twilioGuard(req, res, next) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return next(); // no validation without a token (local testing)
  const url = (process.env.PUBLIC_URL || process.env.URL || `${req.protocol}://${req.get("host")}`) + req.originalUrl;
  if (twilio.validateRequest(token, req.get("X-Twilio-Signature") || "", url, req.body)) return next();
  res.status(403).send("Invalid signature");
}

const VOICE = { voice: "Polly.Joanna-Neural" };

function speakAndListen(callId, text) {
  const vr = new twilio.twiml.VoiceResponse();
  const g = vr.gather({ input: "speech", speechTimeout: "auto", action: `/twilio/gather?call=${callId}`, method: "POST" });
  g.say(VOICE, text);
  vr.redirect({ method: "POST" }, `/twilio/gather?call=${callId}&silent=1`);
  return vr.toString();
}

app.post("/twilio/voice", twilioGuard, wrap(async (req, res) => {
  const business = req.query.b
    ? await getBusiness(req.query.b)
    : await db.prepare("SELECT * FROM businesses WHERE twilio_number = ?").get(req.body.To || "");
  res.type("text/xml");
  if (!business || !hasActiveSubscription(business)) {
    const vr = new twilio.twiml.VoiceResponse();
    vr.say(VOICE, "Sorry, this number is not available right now. Goodbye.");
    return res.send(vr.toString());
  }
  if (await phoneCallsThisMonth(business) >= getPlan(business.plan).calls) {
    // Over the plan's monthly calls: pass the caller straight to the business so no one is lost.
    const vr = new twilio.twiml.VoiceResponse();
    if (business.phone) { vr.say(VOICE, "Please hold while I connect you."); vr.dial(business.phone); }
    else vr.say(VOICE, `Thanks for calling ${business.name}. We can't take your call right now. Please call back later. Goodbye.`);
    return res.send(vr.toString());
  }
  const { lastInsertRowid } = await db.prepare("INSERT INTO calls (business_id, source, caller_number, external_id) VALUES (?, 'phone', ?, ?)")
    .run(business.id, req.body.From || "", req.body.CallSid || "");
  const call = await db.prepare("SELECT * FROM calls WHERE id = ?").get(lastInsertRowid);
  const { reply } = await callTurn(business, call, null);
  res.send(speakAndListen(call.id, reply));
}));

app.post("/twilio/gather", twilioGuard, wrap(async (req, res) => {
  res.type("text/xml");
  const call = await db.prepare("SELECT * FROM calls WHERE id = ?").get(req.query.call);
  const vr = new twilio.twiml.VoiceResponse();
  if (!call || call.status === "completed") { vr.hangup(); return res.send(vr.toString()); }
  const business = await getBusiness(call.business_id);
  const speech = (req.body.SpeechResult || "").trim();
  if (!speech) {
    if (req.query.silent) return res.send(speakAndListen(call.id, "Are you still there?"));
    return res.send(speakAndListen(call.id, "Sorry, I didn't catch that. Could you repeat it?"));
  }
  const { reply, ended } = await callTurn(business, call, speech);
  if (ended) { vr.say(VOICE, reply); vr.hangup(); return res.send(vr.toString()); }
  res.send(speakAndListen(call.id, reply));
}));

// Text messages to the business number: STOP/START opt-outs, and replies from leads.
const STOP_WORDS = ["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "revoke", "optout"];
const START_WORDS = ["start", "unstop"];
app.post("/twilio/sms", twilioGuard, async (req, res) => {
  res.type("text/xml");
  const empty = new twilio.twiml.MessagingResponse().toString();
  const business = await db.prepare("SELECT * FROM businesses WHERE twilio_number = ?").get(req.body.To || "");
  const from = String(req.body.From || "");
  const body = String(req.body.Body || "").trim();
  if (!business || !from) return res.send(empty);
  const word = body.toLowerCase().replace(/[^a-z]/g, "");
  let lead = await db.prepare("SELECT * FROM leads WHERE business_id = ? AND phone = ?").get(business.id, from);
  if (STOP_WORDS.includes(word)) {
    if (lead) await db.prepare("UPDATE leads SET opted_out = 1, next_follow_up = NULL WHERE id = ?").run(lead.id);
    return res.send(empty); // Twilio sends the standard opt-out confirmation itself
  }
  if (START_WORDS.includes(word)) {
    if (lead) await db.prepare("UPDATE leads SET opted_out = 0 WHERE id = ?").run(lead.id);
    return res.send(empty);
  }
  if (!lead) lead = await upsertLead(business, { name: "Text message contact", phone: from, interest: body.slice(0, 120), source: "text message" });
  // A reply means a person is engaged: stop automatic chasing and flag it for the team.
  await db.prepare(`UPDATE leads SET next_follow_up = NULL, status = CASE WHEN status IN ('new','contacted') THEN 'qualified' ELSE status END WHERE id = ?`).run(lead.id);
  await db.prepare("INSERT INTO follow_ups (lead_id, business_id, channel, message, delivery) VALUES (?, ?, 'sms_in', ?, 'received')")
    .run(lead.id, business.id, body.slice(0, 1600));
  res.send(empty);
});

// Optional: set as the number's "Call status changes" webhook so hang-ups get summarized.
app.post("/twilio/status", twilioGuard, wrap(async (req, res) => {
  if (["completed", "busy", "failed", "no-answer", "canceled"].includes(req.body.CallStatus)) {
    const call = await db.prepare("SELECT * FROM calls WHERE external_id = ?").get(req.body.CallSid || "");
    if (call) await finalizeCall(await getBusiness(call.business_id), call.id);
  }
  res.sendStatus(204);
}));

// ------------------------------------------------------------------ errors & SPA

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, _next) => {
  console.error(err);
  if (req.path.startsWith("/twilio")) {
    const vr = new twilio.twiml.VoiceResponse();
    vr.say(VOICE, "Sorry, we're having technical trouble. Please call back shortly.");
    return res.type("text/xml").send(vr.toString());
  }
  res.status(500).json({ error: IS_HOSTED ? "Something went wrong. Please try again." : (err.message || "Something went wrong.") });
});

export { app, isDemoMode };
