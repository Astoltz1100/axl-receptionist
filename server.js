import "dotenv/config";
import express from "express";
import cookieParser from "cookie-parser";
import twilio from "twilio";
import { db, getBusiness } from "./db.js";
import { registerAuthRoutes, requireAuth } from "./auth.js";
import { registerOwnerRoutes, isOwner } from "./owner.js";
import { PLANS, getPlan } from "./plans.js";
import { callTurn, finalizeCall, draftFollowUp, writeReportNarrative, upsertLead, DEMO_MODE } from "./agent.js";
import { freeSlots, nextFreeSlots, isSlotFree, createBooking, nowLocal, addMinutes } from "./scheduling.js";
import { computeStats } from "./reports.js";
import { BILLING_ENABLED, billingInfo, hasActiveSubscription, registerBillingWebhook, registerBillingRoutes, requireSubscription } from "./billing.js";

const app = express();
app.set("trust proxy", true);
registerBillingWebhook(app); // needs the raw body, so it goes before express.json()
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static("public"));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

registerAuthRoutes(app);
registerBillingRoutes(app, requireAuth, wrap);
registerOwnerRoutes(app, wrap);

// ------------------------------------------------------------------ account & business

app.get("/healthz", (req, res) => res.send("ok"));
app.get("/api/plans", (req, res) => res.json(PLANS));
app.get("/api/config", (req, res) => res.json({ supportEmail: process.env.SUPPORT_EMAIL || "", billing: BILLING_ENABLED }));

/** Real phone calls this month (test calls from the dashboard don't count toward the plan). */
function phoneCallsThisMonth(business) {
  const month = nowLocal(business.timezone).slice(0, 7);
  return db.prepare("SELECT COUNT(*) n FROM calls WHERE business_id = ? AND source = 'phone' AND substr(started_at,1,7) = ?").get(business.id, month).n;
}

app.get("/api/me", requireAuth, (req, res) => {
  const owner = isOwner(req.user);
  res.json({ user: { ...req.user, isOwner: owner }, business: { ...req.business, hours: JSON.parse(req.business.hours) },
    demoMode: owner && DEMO_MODE, // only the owner needs to know the AI key is missing
    plan: getPlan(req.business.plan), usage: { calls: phoneCallsThisMonth(req.business) }, billing: billingInfo(req.business),
    texting: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && req.business.twilio_number) });
});

const BUSINESS_FIELDS = ["name", "industry", "description", "services", "phone", "timezone", "slot_minutes",
  "agent_name", "agent_tone", "faq", "auto_chase", "chase_days"]; // the phone number is assigned on the Owner page

app.put("/api/business", requireAuth, (req, res) => {
  const b = req.body || {};
  if (b.timezone) {
    try { new Intl.DateTimeFormat("en", { timeZone: b.timezone }); } catch { return res.status(400).json({ error: "Unknown timezone." }); }
  }
  const sets = [], vals = [];
  for (const f of BUSINESS_FIELDS) if (f in b) { sets.push(`${f} = ?`); vals.push(typeof b[f] === "boolean" ? Number(b[f]) : b[f]); }
  if (b.hours) { sets.push("hours = ?"); vals.push(JSON.stringify(b.hours)); }
  if (sets.length) db.prepare(`UPDATE businesses SET ${sets.join(", ")} WHERE id = ?`).run(...vals, req.business.id);
  res.json({ ok: true });
});

// ------------------------------------------------------------------ dashboard

app.get("/api/dashboard", requireAuth, (req, res) => {
  const bid = req.business.id;
  const today = nowLocal(req.business.timezone);
  const month = today.slice(0, 7);
  const stats = computeStats(req.business, month);
  res.json({
    stats,
    upcoming: db.prepare(`SELECT * FROM bookings WHERE business_id = ? AND status = 'confirmed' AND start_at >= ? ORDER BY start_at LIMIT 5`).all(bid, today),
    recentCalls: db.prepare(`SELECT id, source, caller_number, outcome, summary, status, started_at FROM calls WHERE business_id = ? ORDER BY id DESC LIMIT 5`).all(bid),
    dueLeads: db.prepare(`SELECT COUNT(*) n FROM leads WHERE business_id = ? AND status IN ('new','contacted') AND next_follow_up <= ?`).get(bid, today.slice(0, 10)).n,
  });
});

// ------------------------------------------------------------------ calls

app.get("/api/calls", requireAuth, (req, res) => {
  res.json(db.prepare(`SELECT id, source, caller_number, status, outcome, summary, transcript, started_at, ended_at FROM calls WHERE business_id = ? ORDER BY id DESC LIMIT 200`)
    .all(req.business.id).map((c) => ({ ...c, transcript: JSON.parse(c.transcript) })));
});

// Browser call simulator: start a call, then send caller utterances.
app.post("/api/calls/simulate", requireAuth, requireSubscription, wrap(async (req, res) => {
  const today = nowLocal(req.business.timezone).slice(0, 10);
  const testsToday = db.prepare("SELECT COUNT(*) n FROM calls WHERE business_id = ? AND source = 'simulator' AND substr(started_at,1,10) = ?").get(req.business.id, today).n;
  if (testsToday >= 50) return res.status(429).json({ error: "That's 50 test calls today. Test calls reset tomorrow." });
  const { lastInsertRowid } = db.prepare("INSERT INTO calls (business_id, source, caller_number) VALUES (?, 'simulator', ?)")
    .run(req.business.id, req.body?.callerNumber || "");
  const call = db.prepare("SELECT * FROM calls WHERE id = ?").get(lastInsertRowid);
  const out = await callTurn(req.business, call, null);
  res.json({ callId: call.id, ...out });
}));

app.post("/api/calls/:id/say", requireAuth, requireSubscription, wrap(async (req, res) => {
  const call = db.prepare("SELECT * FROM calls WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status === "completed") return res.json({ reply: "", ended: true });
  const text = String(req.body?.text || "").trim().slice(0, 1000);
  if (!text) return res.status(400).json({ error: "Say something." });
  res.json(await callTurn(req.business, call, text));
}));

app.post("/api/calls/:id/hangup", requireAuth, wrap(async (req, res) => {
  const call = db.prepare("SELECT id FROM calls WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (call) await finalizeCall(req.business, call.id);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ leads

app.get("/api/leads", requireAuth, (req, res) => {
  const leads = db.prepare("SELECT * FROM leads WHERE business_id = ? ORDER BY id DESC").all(req.business.id);
  const fu = db.prepare("SELECT * FROM follow_ups WHERE business_id = ? ORDER BY id").all(req.business.id);
  res.json(leads.map((l) => ({ ...l, followUps: fu.filter((f) => f.lead_id === l.id) })));
});

app.post("/api/leads", requireAuth, (req, res) => {
  const { name, phone, email, interest, notes, value, sms_ok } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: "Name is required." });
  const lead = upsertLead(req.business, { name: name.trim(), phone, email, interest, notes, source: "manual" });
  db.prepare("UPDATE leads SET sms_ok = ? WHERE id = ?").run(sms_ok ? 1 : 0, lead.id);
  if (value) db.prepare("UPDATE leads SET value = ? WHERE id = ?").run(Number(value) || 0, lead.id);
  res.json(lead);
});

app.put("/api/leads/:id", requireAuth, (req, res) => {
  const fields = ["name", "phone", "email", "interest", "notes", "status", "value", "next_follow_up"];
  const sets = [], vals = [];
  for (const f of fields) if (f in (req.body || {})) { sets.push(`${f} = ?`); vals.push(req.body[f] === "" && f === "next_follow_up" ? null : req.body[f]); }
  if (sets.length) db.prepare(`UPDATE leads SET ${sets.join(", ")} WHERE id = ? AND business_id = ?`).run(...vals, req.params.id, req.business.id);
  res.json({ ok: true });
});

app.delete("/api/leads/:id", requireAuth, (req, res) => {
  db.prepare("DELETE FROM leads WHERE id = ? AND business_id = ?").run(req.params.id, req.business.id);
  res.json({ ok: true });
});

app.post("/api/leads/:id/draft", requireAuth, wrap(async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
  if (!lead) return res.status(404).json({ error: "Lead not found." });
  res.json(await draftFollowUp(req.business, lead));
}));

app.post("/api/leads/:id/send", requireAuth, wrap(async (req, res) => {
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND business_id = ?").get(req.params.id, req.business.id);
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
  db.prepare("INSERT INTO follow_ups (lead_id, business_id, channel, message, delivery) VALUES (?, ?, 'sms', ?, ?)")
    .run(lead.id, business.id, message, delivery);
  const next = addMinutes(nowLocal(business.timezone).slice(0, 10) + "T00:00", (business.chase_days || 2) * 1440).slice(0, 10);
  db.prepare(`UPDATE leads SET follow_up_count = follow_up_count + 1, next_follow_up = ?,
              status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END WHERE id = ?`).run(next, lead.id);
  return { ok: true, delivery };
}

const MAX_CHASES = 4;
async function runChase(business) {
  const today = nowLocal(business.timezone).slice(0, 10);
  const due = db.prepare(`SELECT * FROM leads WHERE business_id = ? AND status IN ('new','contacted') AND next_follow_up IS NOT NULL
                          AND next_follow_up <= ? AND follow_up_count < ? AND phone != '' AND sms_ok = 1 AND opted_out = 0`).all(business.id, today, MAX_CHASES);
  const results = [];
  for (const lead of due) {
    try {
      const { message } = await draftFollowUp(business, lead);
      const { delivery } = await sendFollowUp(business, lead, message);
      results.push({ leadId: lead.id, name: lead.name, delivery });
    } catch (e) { results.push({ leadId: lead.id, name: lead.name, error: e.message }); }
  }
  // Leads that got the maximum number of chases with no response are marked lost.
  db.prepare(`UPDATE leads SET status = 'lost', next_follow_up = NULL WHERE business_id = ? AND status = 'contacted' AND follow_up_count >= ? AND next_follow_up <= ?`)
    .run(business.id, MAX_CHASES, today);
  return { chased: results.length, results };
}

// Background lead chasing every hour for businesses with auto-chase on.
setInterval(async () => {
  for (const b of db.prepare("SELECT * FROM businesses WHERE auto_chase = 1").all().filter((b) => getPlan(b.plan).autoChase && hasActiveSubscription(b))) {
    try { const r = await runChase(b); if (r.chased) console.log(`Auto-chased ${r.chased} leads for ${b.name}`); }
    catch (e) { console.error("auto-chase", e.message); }
  }
}, 60 * 60 * 1000).unref();

// ------------------------------------------------------------------ bookings

app.get("/api/bookings", requireAuth, (req, res) => {
  const { from, to } = req.query;
  res.json(db.prepare(`SELECT * FROM bookings WHERE business_id = ? AND start_at >= ? AND start_at < ? ORDER BY start_at`)
    .all(req.business.id, from || "0000", to || "9999"));
});

app.get("/api/availability", requireAuth, (req, res) => {
  res.json(req.query.date ? freeSlots(req.business, req.query.date) : nextFreeSlots(req.business, 12));
});

app.post("/api/bookings", requireAuth, (req, res) => {
  const { name, phone, email, service, start, notes } = req.body || {};
  if (!name?.trim() || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start || "")) return res.status(400).json({ error: "Name and a valid start time are required." });
  if (!isSlotFree(req.business, start)) return res.status(409).json({ error: "That time isn't available." });
  const lead = (phone || email) ? upsertLead(req.business, { name, phone, email, interest: service, source: "manual", status: "booked" }) : null;
  res.json(createBooking(req.business, { name: name.trim(), phone, email, service, start, notes, leadId: lead?.id, source: "manual" }));
});

app.put("/api/bookings/:id", requireAuth, (req, res) => {
  const { status } = req.body || {};
  if (!["confirmed", "cancelled", "completed"].includes(status)) return res.status(400).json({ error: "Bad status." });
  db.prepare("UPDATE bookings SET status = ? WHERE id = ? AND business_id = ?").run(status, req.params.id, req.business.id);
  if (status === "completed") {
    db.prepare(`UPDATE leads SET status = 'won' WHERE id = (SELECT lead_id FROM bookings WHERE id = ?) AND business_id = ?`).run(req.params.id, req.business.id);
  }
  res.json({ ok: true });
});

// ------------------------------------------------------------------ reports

app.get("/api/reports", requireAuth, (req, res) => {
  res.json(db.prepare("SELECT id, month, created_at FROM reports WHERE business_id = ? ORDER BY month DESC").all(req.business.id));
});

app.get("/api/reports/:month", requireAuth, (req, res) => {
  const r = db.prepare("SELECT * FROM reports WHERE business_id = ? AND month = ?").get(req.business.id, req.params.month);
  if (!r) return res.status(404).json({ error: "No report for that month yet." });
  res.json({ ...r, stats: JSON.parse(r.stats) });
});

app.post("/api/reports", requireAuth, wrap(async (req, res) => {
  const month = req.body?.month;
  if (!/^\d{4}-\d{2}$/.test(month || "")) return res.status(400).json({ error: "Pick a month." });
  const stats = computeStats(req.business, month);
  const narrative = await writeReportNarrative(req.business, month, stats);
  db.prepare(`INSERT INTO reports (business_id, month, stats, narrative) VALUES (?, ?, ?, ?)
              ON CONFLICT (business_id, month) DO UPDATE SET stats = excluded.stats, narrative = excluded.narrative, created_at = datetime('now')`)
    .run(req.business.id, month, JSON.stringify(stats), narrative);
  res.json({ month, stats, narrative });
}));

// Auto-generate last month's report on the 1st of each month (checked every 6 hours).
setInterval(async () => {
  for (const b of db.prepare("SELECT * FROM businesses").all().filter(hasActiveSubscription)) {
    const now = nowLocal(b.timezone);
    const [y, m] = now.slice(0, 7).split("-").map(Number);
    const last = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    if (db.prepare("SELECT 1 FROM reports WHERE business_id = ? AND month = ?").get(b.id, last)) continue;
    if (!db.prepare("SELECT 1 FROM calls WHERE business_id = ? LIMIT 1").get(b.id)) continue;
    try {
      const stats = computeStats(b, last);
      const narrative = await writeReportNarrative(b, last, stats);
      db.prepare("INSERT OR IGNORE INTO reports (business_id, month, stats, narrative) VALUES (?, ?, ?, ?)").run(b.id, last, JSON.stringify(stats), narrative);
      console.log(`Generated ${last} report for ${b.name}`);
    } catch (e) { console.error("report", e.message); }
  }
}, 6 * 60 * 60 * 1000).unref();

// ------------------------------------------------------------------ Twilio voice webhooks
// Point your Twilio number's "A call comes in" webhook to POST {PUBLIC_URL}/twilio/voice

function twilioGuard(req, res, next) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return next(); // no validation without a token (local testing)
  const url = (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`) + req.originalUrl;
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
    ? getBusiness(req.query.b)
    : db.prepare("SELECT * FROM businesses WHERE twilio_number = ?").get(req.body.To || "");
  res.type("text/xml");
  if (!business || !hasActiveSubscription(business)) {
    const vr = new twilio.twiml.VoiceResponse();
    vr.say(VOICE, "Sorry, this number is not available right now. Goodbye.");
    return res.send(vr.toString());
  }
  if (phoneCallsThisMonth(business) >= getPlan(business.plan).calls) {
    // Over the plan's monthly calls: pass the caller straight to the business so no one is lost.
    const vr = new twilio.twiml.VoiceResponse();
    if (business.phone) { vr.say(VOICE, "Please hold while I connect you."); vr.dial(business.phone); }
    else vr.say(VOICE, `Thanks for calling ${business.name}. We can't take your call right now. Please call back later. Goodbye.`);
    return res.send(vr.toString());
  }
  const { lastInsertRowid } = db.prepare("INSERT INTO calls (business_id, source, caller_number, external_id) VALUES (?, 'phone', ?, ?)")
    .run(business.id, req.body.From || "", req.body.CallSid || "");
  const call = db.prepare("SELECT * FROM calls WHERE id = ?").get(lastInsertRowid);
  const { reply } = await callTurn(business, call, null);
  res.send(speakAndListen(call.id, reply));
}));

app.post("/twilio/gather", twilioGuard, wrap(async (req, res) => {
  res.type("text/xml");
  const call = db.prepare("SELECT * FROM calls WHERE id = ?").get(req.query.call);
  const vr = new twilio.twiml.VoiceResponse();
  if (!call || call.status === "completed") { vr.hangup(); return res.send(vr.toString()); }
  const business = getBusiness(call.business_id);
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
app.post("/twilio/sms", twilioGuard, (req, res) => {
  res.type("text/xml");
  const empty = new twilio.twiml.MessagingResponse().toString();
  const business = db.prepare("SELECT * FROM businesses WHERE twilio_number = ?").get(req.body.To || "");
  const from = String(req.body.From || "");
  const body = String(req.body.Body || "").trim();
  if (!business || !from) return res.send(empty);
  const word = body.toLowerCase().replace(/[^a-z]/g, "");
  let lead = db.prepare("SELECT * FROM leads WHERE business_id = ? AND phone = ?").get(business.id, from);
  if (STOP_WORDS.includes(word)) {
    if (lead) db.prepare("UPDATE leads SET opted_out = 1, next_follow_up = NULL WHERE id = ?").run(lead.id);
    return res.send(empty); // Twilio sends the standard opt-out confirmation itself
  }
  if (START_WORDS.includes(word)) {
    if (lead) db.prepare("UPDATE leads SET opted_out = 0 WHERE id = ?").run(lead.id);
    return res.send(empty);
  }
  if (!lead) lead = upsertLead(business, { name: "Text message contact", phone: from, interest: body.slice(0, 120), source: "text message" });
  // A reply means a person is engaged: stop automatic chasing and flag it for the team.
  db.prepare(`UPDATE leads SET next_follow_up = NULL, status = CASE WHEN status IN ('new','contacted') THEN 'qualified' ELSE status END WHERE id = ?`).run(lead.id);
  db.prepare("INSERT INTO follow_ups (lead_id, business_id, channel, message, delivery) VALUES (?, ?, 'sms_in', ?, 'received')")
    .run(lead.id, business.id, body.slice(0, 1600));
  res.send(empty);
});

// Optional: set as the number's "Call status changes" webhook so hang-ups get summarized.
app.post("/twilio/status", twilioGuard, wrap(async (req, res) => {
  if (["completed", "busy", "failed", "no-answer", "canceled"].includes(req.body.CallStatus)) {
    const call = db.prepare("SELECT * FROM calls WHERE external_id = ?").get(req.body.CallSid || "");
    if (call) await finalizeCall(getBusiness(call.business_id), call.id);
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
  res.status(500).json({ error: process.env.NODE_ENV === "production" ? "Something went wrong. Please try again." : (err.message || "Something went wrong.") });
});
app.get(/.*/, (req, res) => res.sendFile("index.html", { root: "public" }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AI receptionist running on http://localhost:${PORT}`);
  if (DEMO_MODE) console.log("Demo mode: no ANTHROPIC_API_KEY set, using the scripted demo agent.");
});
