// In-browser stand-in for the Axl Agency server, used by the offline demo.
// Intercepts fetch("/api/...") and stores everything in localStorage.
(function () {
  const KEY = "axl-demo-db";
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
  let db = load() || { seq: 1, users: [], session: null, businesses: [], calls: [], leads: [], follow_ups: [], bookings: [], reports: [] };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch {} };
  const id = () => db.seq++;
  const sqlNow = () => new Date().toISOString().replace("T", " ").slice(0, 19);

  // ---------------------------------------------------------------- scheduling
  function nowLocal() {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }
  const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  function addMinutes(local, n) { const d = new Date(local + ":00Z"); d.setUTCMinutes(d.getUTCMinutes() + n); return d.toISOString().slice(0, 16); }
  const addDays = (date, n) => addMinutes(date + "T00:00", n * 1440).slice(0, 10);
  const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const weekdayKey = (d) => DAY_KEYS[new Date(d + "T12:00:00Z").getUTCDay()];
  function freeSlots(b, date) {
    const h = b.hours[weekdayKey(date)]; if (!h) return [];
    const len = b.slot_minutes, now = nowLocal(), out = [];
    const taken = db.bookings.filter((x) => x.business_id === b.id && x.status !== "cancelled" && x.start_at.startsWith(date));
    for (let m = toMin(h.open); m + len <= toMin(h.close); m += len) {
      const s = `${date}T${fromMin(m)}`, e = addMinutes(s, len);
      if (s <= now || taken.some((x) => s < x.end_at && e > x.start_at)) continue;
      out.push(s);
    }
    return out;
  }
  function nextFreeSlots(b, n) { const out = []; let d = nowLocal().slice(0, 10); for (let i = 0; i < 30 && out.length < n; i++) { out.push(...freeSlots(b, d)); d = addDays(d, 1); } return out.slice(0, n); }
  const isSlotFree = (b, s) => freeSlots(b, s.slice(0, 10)).includes(s);
  const formatSlot = (l) => new Date(l + ":00Z").toLocaleString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  function createBooking(b, o) {
    const bk = { id: id(), business_id: b.id, lead_id: o.leadId ?? null, customer_name: o.name, customer_phone: o.phone || "", customer_email: o.email || "", service: o.service || "",
      start_at: o.start, end_at: addMinutes(o.start, b.slot_minutes), notes: o.notes || "", status: o.status || "confirmed", source: o.source || "manual", created_at: o.created_at || sqlNow() };
    db.bookings.push(bk); return bk;
  }

  // ---------------------------------------------------------------- leads
  function upsertLead(b, o) {
    const ex = db.leads.find((l) => l.business_id === b.id && ((o.phone && l.phone === o.phone) || (o.email && l.email.toLowerCase() === (o.email || "").toLowerCase())));
    if (ex) {
      for (const f of ["name", "phone", "email", "interest"]) if (o[f]) ex[f] = o[f];
      if (o.notes) ex.notes = (ex.notes + "\n" + o.notes).trim();
      if (o.status) ex.status = o.status;
      return ex;
    }
    const l = { id: id(), business_id: b.id, name: o.name || "Unknown caller", phone: o.phone || "", email: o.email || "", interest: o.interest || "", notes: o.notes || "",
      source: o.source || "manual", status: o.status || "new", value: Number(o.value) || 0, next_follow_up: o.status === "booked" ? null : nowLocal().slice(0, 10),
      follow_up_count: 0, created_at: o.created_at || sqlNow() };
    db.leads.push(l); return l;
  }
  function draftFollowUp(b, lead) {
    const hist = db.follow_ups.filter((f) => f.lead_id === lead.id);
    const first = lead.name.split(" ")[0];
    const opener = hist.length ? "just checking back in" : `thanks for reaching out to ${b.name}`;
    return { channel: lead.phone ? "sms" : "email",
      message: `Hi ${first}, ${opener}${lead.interest ? ` about ${lead.interest.replace(/[?.!]$/, "").toLowerCase()}` : ""}. We have openings this week. Would you like me to book a time for you? Just reply here. – ${b.agent_name}, ${b.name}` };
  }
  function sendFollowUp(b, lead, channel, message) {
    db.follow_ups.push({ id: id(), lead_id: lead.id, business_id: b.id, channel, message, delivery: "logged", created_at: sqlNow() });
    lead.follow_up_count++; lead.next_follow_up = addDays(nowLocal().slice(0, 10), b.chase_days || 2);
    if (lead.status === "new") lead.status = "contacted";
    return { ok: true, delivery: "logged" };
  }
  function runChase(b) {
    const today = nowLocal().slice(0, 10);
    const due = db.leads.filter((l) => l.business_id === b.id && ["new", "contacted"].includes(l.status) && l.next_follow_up && l.next_follow_up <= today && l.follow_up_count < 4 && (l.phone || l.email));
    const results = due.map((l) => { const d = draftFollowUp(b, l); sendFollowUp(b, l, d.channel, d.message); return { leadId: l.id, name: l.name, delivery: "logged" }; });
    return { chased: results.length, results };
  }

  // ---------------------------------------------------------------- demo receptionist
  function callTurn(b, call, text) {
    const s = call.state || { step: "greet" };
    const t = (text || "").trim();
    if (text) call.transcript.push({ role: "caller", text: t });
    let reply; const st = { ended: false };
    const words = [["first", 0], ["second", 1], ["third", 2], ["two", 1], ["three", 2], ["2", 1], ["3", 2], ["one", 0], ["1", 0]];
    const svc = (b.services || "").split("\n").map((x) => x.trim()).filter(Boolean);
    switch (s.step) {
      case "greet": reply = `Thanks for calling ${b.name}, this is ${b.agent_name}. How can I help you today?`; s.step = "intent"; break;
      case "intent":
        if (/hour|open|close/i.test(t) && !/book|appoint/i.test(t)) {
          const h = Object.entries(b.hours).filter(([, v]) => v).map(([d, v]) => `${d[0].toUpperCase() + d.slice(1)} ${v.open}-${v.close}`).join(", ");
          reply = `We're open ${h || "by appointment"}. Would you like to book a time?`; s.step = "intent"; s.interest ||= t.slice(0, 120); break;
        }
        if (/price|cost|how much|service/i.test(t) && !/book|appoint/i.test(t)) {
          reply = svc.length ? `We offer ${svc.slice(0, 4).join("; ")}. Would you like to book one of those?` : "A team member can give you exact pricing. Would you like to book a time?";
          s.step = "intent"; s.interest ||= t.slice(0, 120); break;
        }
        s.intent = /book|appoint|schedul|availab|reserv|slot|come in|yes|sure/i.test(t) ? "book" : "lead";
        s.interest ||= t.slice(0, 120);
        reply = s.intent === "book" ? "I'd be happy to get you booked in. Can I have your name, please?" : "I can help with that. So someone can follow up with details, may I have your name?";
        s.step = "name"; break;
      case "name":
        s.name = t.replace(/^(my name is|i'm|i am|it's|this is)\s+/i, "").replace(/[.!]$/, "") || "Caller";
        reply = `Thanks, ${s.name.split(" ")[0]}. What's the best phone number to reach you?`; s.step = "phone"; break;
      case "phone":
        s.phone = t.replace(/[^\d+]/g, "");
        if (s.intent === "book") {
          s.slots = nextFreeSlots(b, 3);
          if (!s.slots.length) { upsertLead(b, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator" }); call.outcome = "lead_captured"; st.ended = true; call.summary = `${s.name} wanted an appointment but none were free; saved as a lead.`; reply = "Sorry, we're fully booked right now. I've saved your details and someone will call you back. Goodbye!"; }
          else { reply = `Great. I have ${s.slots.map((x, i) => `${["one", "two", "three"][i]}: ${formatSlot(x)}`).join("; ")}. Which works best?`; s.step = "slot"; }
        } else {
          upsertLead(b, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator" });
          call.outcome = "lead_captured"; st.ended = true; call.summary = `${s.name} (${s.phone}) asked about: ${s.interest}. Saved as a lead for follow-up.`;
          reply = `Perfect, I've passed that along and someone from ${b.name} will be in touch shortly. Thanks for calling, goodbye!`;
        }
        break;
      case "slot": {
        const m = words.find(([w]) => new RegExp(`\\b${w}\\b`, "i").test(t));
        const slot = m ? s.slots[m[1]] : null;
        if (!slot || !isSlotFree(b, slot)) { reply = "Sorry, which option was that? You can say one, two, or three."; break; }
        const lead = upsertLead(b, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator", status: "booked" });
        createBooking(b, { name: s.name, phone: s.phone, service: s.interest, start: slot, leadId: lead.id, source: "ai_receptionist" });
        call.outcome = "booked"; st.ended = true; call.summary = `Booked ${s.name} (${s.phone}) for ${formatSlot(slot)}. Reason: ${s.interest}`;
        reply = `You're all set for ${formatSlot(slot)}. We look forward to seeing you, goodbye!`; break;
      }
      default: reply = "Thanks for calling, goodbye!"; st.ended = true;
    }
    call.state = s; call.transcript.push({ role: "agent", text: reply });
    if (st.ended) { call.status = "completed"; call.ended_at = new Date().toISOString(); }
    return { reply, ended: st.ended };
  }

  // ---------------------------------------------------------------- reports
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const prevMonth = (m) => { const [y, mo] = m.split("-").map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`; };
  function computeStats(b, month) {
    const mine = (arr) => arr.filter((x) => x.business_id === b.id);
    const calls = mine(db.calls).filter((c) => c.started_at.startsWith(month));
    const leads = mine(db.leads).filter((l) => l.created_at.startsWith(month));
    const bookings = mine(db.bookings).filter((x) => x.start_at.startsWith(month));
    const fus = mine(db.follow_ups).filter((f) => f.created_at.startsWith(month));
    const active = bookings.filter((x) => x.status !== "cancelled");
    const byDay = {}; active.forEach((x) => { const d = DAY_NAMES[new Date(x.start_at.slice(0, 10) + "T12:00:00Z").getUTCDay()]; byDay[d] = (byDay[d] || 0) + 1; });
    const conv = leads.filter((l) => ["booked", "won"].includes(l.status)).length;
    const [y, mo] = month.split("-").map(Number); const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const pm = prevMonth(month);
    const durs = calls.filter((c) => c.ended_at).map((c) => (new Date(c.ended_at) - new Date(c.started_at.replace(" ", "T") + "Z")) / 1000).filter((d) => d > 0 && d < 7200);
    return {
      month,
      calls: { total: calls.length, booked: calls.filter((c) => c.outcome === "booked").length, leadCaptured: calls.filter((c) => c.outcome === "lead_captured").length,
        infoOnly: calls.filter((c) => c.outcome === "info").length, phone: calls.filter((c) => c.source === "phone").length, avgDurationSec: durs.length ? Math.round(durs.reduce((a, c) => a + c, 0) / durs.length) : 0 },
      leads: { new: leads.length, byStatus: Object.fromEntries(["new", "contacted", "qualified", "booked", "won", "lost"].map((s) => [s, leads.filter((l) => l.status === s).length])),
        conversionRate: leads.length ? Math.round((conv / leads.length) * 100) : 0, pipelineValue: leads.reduce((a, l) => a + (l.value || 0), 0), wonValue: leads.filter((l) => l.status === "won").reduce((a, l) => a + (l.value || 0), 0) },
      bookings: { total: active.length, cancelled: bookings.length - active.length, byAI: active.filter((x) => x.source === "ai_receptionist").length,
        busiestDay: Object.entries(byDay).sort((a, c) => c[1] - a[1])[0]?.[0] || null, byWeekday: byDay },
      followUps: { total: fus.length, leadsChased: new Set(fus.map((f) => f.lead_id)).size },
      previousMonth: { month: pm, calls: mine(db.calls).filter((c) => c.started_at.startsWith(pm)).length, leads: mine(db.leads).filter((l) => l.created_at.startsWith(pm)).length,
        bookings: mine(db.bookings).filter((x) => x.status !== "cancelled" && x.start_at.startsWith(pm)).length },
      daily: Array.from({ length: dim }, (_, i) => { const d = `${month}-${String(i + 1).padStart(2, "0")}`; return { day: d, calls: calls.filter((c) => c.started_at.startsWith(d)).length, bookings: active.filter((x) => x.start_at.startsWith(d)).length }; }),
    };
  }
  function narrative(b, month, s) {
    const label = new Date(month + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    const p = s.previousMonth, pl = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const trend = p.calls ? ` That is ${s.calls.total >= p.calls ? "up" : "down"} from ${p.calls} the month before.` : "";
    const open = s.leads.byStatus.new + s.leads.byStatus.contacted;
    return `## Summary
In ${label}, ${b.agent_name} answered ${pl(s.calls.total, "call")}, captured ${pl(s.leads.new, "new lead")} and filled ${pl(s.bookings.total, "appointment")}.${trend} ${pl(s.followUps.total, "follow-up message")} went out to ${pl(s.followUps.leadsChased, "lead")}.

## What went well
- ${pl(s.calls.booked, "call")} turned straight into a booking, with no staff time needed.
- ${s.bookings.byAI} of ${s.bookings.total} appointments were booked by the AI receptionist.
- Lead-to-booking conversion was ${s.leads.conversionRate}%.

## What needs attention
- ${pl(open, "lead")} from this month are still open (new or contacted).
- ${pl(s.bookings.cancelled, "booking")} ${s.bookings.cancelled === 1 ? "was" : "were"} cancelled.

## Recommendations
- ${s.bookings.busiestDay ? `${s.bookings.busiestDay} is your busiest day. Consider adding hours or staff then.` : "Share your booking line more widely to grow call volume."}
- Add prices and policies to Settings so the receptionist can answer more questions on the first call.
- Keep auto-chase on so open leads hear back quickly instead of going cold.

(Offline demo. The full version writes this analysis with Claude.)`;
  }

  // ---------------------------------------------------------------- router
  const DEFAULT_HOURS = { mon: { open: "09:00", close: "17:00" }, tue: { open: "09:00", close: "17:00" }, wed: { open: "09:00", close: "17:00" }, thu: { open: "09:00", close: "17:00" }, fri: { open: "09:00", close: "17:00" }, sat: { open: "10:00", close: "14:00" }, sun: null };
  class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const fail = (s, m) => { throw new HttpError(s, m); };
  const hash = (s) => { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) | 0; return String(h); };

  const newBusiness = (userId, name) => ({ id: id(), user_id: userId, name, industry: "", description: "", services: "", phone: "", timezone: TZ, hours: DEFAULT_HOURS,
    slot_minutes: 60, agent_name: "Ava", agent_tone: "warm, professional and concise", faq: "", auto_chase: 1, chase_days: 2, twilio_number: "" });

  const PLANS = window.__PLANS__ || [];
  const getPlan = (pid) => PLANS.find((p) => p.id === pid) || PLANS[0];

  function handle(method, path, q, body) {
    if (path === "/api/plans") return PLANS;
    // auth
    if (path === "/api/auth/signup") {
      const { name, email, password, businessName, plan } = body;
      if (!PLANS.some((p) => p.id === plan)) fail(400, "Choose a plan.");
      if (!name?.trim() || !businessName?.trim()) fail(400, "Name and business name are required.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "")) fail(400, "Enter a valid email address.");
      if ((password || "").length < 8) fail(400, "Password must be at least 8 characters.");
      const em = email.trim().toLowerCase();
      if (db.users.some((u) => u.email === em)) fail(409, "An account with that email already exists.");
      const u = { id: id(), email: em, name: name.trim(), pw: hash(password) }; db.users.push(u);
      const b = newBusiness(u.id, businessName.trim()); b.plan = plan;
      db.businesses.push(b); db.session = u.id; return { ok: true };
    }
    if (path === "/api/auth/login") {
      const u = db.users.find((x) => x.email === (body.email || "").trim().toLowerCase());
      if (!u || u.pw !== hash(body.password || "")) fail(401, "Incorrect email or password.");
      db.session = u.id; return { ok: true };
    }
    if (path === "/api/auth/logout") { db.session = null; return { ok: true }; }

    const user = db.users.find((u) => u.id === db.session); if (!user) fail(401, "Not signed in.");
    const b = db.businesses.find((x) => x.user_id === user.id);
    const mine = (arr) => arr.filter((x) => x.business_id === b.id);
    let m;

    if (path === "/api/me") return { user: { id: user.id, email: user.email, name: user.name }, business: b, demoMode: true, twilio: false,
      plan: getPlan(b.plan), billing: { enabled: false, status: "none", active: true, currentPeriodEnd: null, cancelAtPeriodEnd: false, trialDays: 0 }, usage: { calls: mine(db.calls).filter((c) => c.started_at.startsWith(nowLocal().slice(0, 7))).length },
      demoMessage: "Offline demo: everything runs in your browser and is saved only on this device. The receptionist here follows a simple script; the full version uses Claude." };
    if (path === "/api/business" && method === "PUT") { if ("plan" in body && !PLANS.some((p) => p.id === body.plan)) fail(400, "Unknown plan."); for (const [k, v] of Object.entries(body)) if (k in b && k !== "id" && k !== "user_id") b[k] = v; return { ok: true }; }
    if (path === "/api/dashboard") {
      const today = nowLocal();
      return { stats: computeStats(b, today.slice(0, 7)),
        upcoming: mine(db.bookings).filter((x) => x.status === "confirmed" && x.start_at >= today).sort((a, c) => a.start_at.localeCompare(c.start_at)).slice(0, 5),
        recentCalls: mine(db.calls).sort((a, c) => c.started_at.localeCompare(a.started_at)).slice(0, 5),
        dueLeads: mine(db.leads).filter((l) => ["new", "contacted"].includes(l.status) && l.next_follow_up && l.next_follow_up <= today.slice(0, 10)).length };
    }
    // calls
    if (path === "/api/calls") return mine(db.calls).sort((a, c) => c.started_at.localeCompare(a.started_at));
    if (path === "/api/calls/simulate") { const c = { id: id(), business_id: b.id, source: "simulator", caller_number: "", status: "in_progress", outcome: "", summary: "", transcript: [], started_at: sqlNow(), ended_at: null }; db.calls.push(c); return { callId: c.id, ...callTurn(b, c, null) }; }
    if ((m = path.match(/^\/api\/calls\/(\d+)\/(say|hangup)$/))) {
      const c = mine(db.calls).find((x) => x.id === +m[1]); if (!c) fail(404, "Call not found.");
      if (m[2] === "hangup") { if (c.status !== "completed") { c.status = "completed"; c.ended_at = new Date().toISOString(); c.summary ||= "Caller hung up."; c.outcome ||= "other"; } return { ok: true }; }
      if (c.status === "completed") return { reply: "", ended: true };
      if (!String(body.text || "").trim()) fail(400, "Say something.");
      return callTurn(b, c, String(body.text).slice(0, 1000));
    }
    // leads
    if (path === "/api/leads" && method === "GET") return mine(db.leads).sort((a, c) => c.id - a.id).map((l) => ({ ...l, followUps: db.follow_ups.filter((f) => f.lead_id === l.id) }));
    if (path === "/api/leads" && method === "POST") { if (!body.name?.trim()) fail(400, "Name is required."); return upsertLead(b, { ...body, name: body.name.trim(), source: "manual" }); }
    if (path === "/api/billing/change-plan") { if (!PLANS.some((p) => p.id === body.plan)) fail(400, "Unknown plan."); b.plan = body.plan; return { ok: true }; }
    if (path === "/api/leads/chase") { if (!getPlan(b.plan).autoChase) fail(403, "Automatic lead chasing is included in the Growth and Pro plans."); return runChase(b); }
    if ((m = path.match(/^\/api\/leads\/(\d+)(?:\/(draft|send))?$/))) {
      const l = mine(db.leads).find((x) => x.id === +m[1]); if (!l) fail(404, "Lead not found.");
      if (m[2] === "draft") return draftFollowUp(b, l);
      if (m[2] === "send") { if (!String(body.message || "").trim()) fail(400, "Message is empty."); return sendFollowUp(b, l, body.channel || "sms", body.message.trim()); }
      if (method === "PUT") { for (const f of ["name", "phone", "email", "interest", "notes", "status", "value", "next_follow_up"]) if (f in body) l[f] = body[f] === "" && f === "next_follow_up" ? null : body[f]; return { ok: true }; }
      if (method === "DELETE") { db.leads = db.leads.filter((x) => x !== l); db.follow_ups = db.follow_ups.filter((f) => f.lead_id !== l.id); return { ok: true }; }
    }
    // bookings
    if (path === "/api/bookings" && method === "GET") return mine(db.bookings).filter((x) => x.start_at >= (q.get("from") || "0") && x.start_at < (q.get("to") || "9")).sort((a, c) => a.start_at.localeCompare(c.start_at));
    if (path === "/api/availability") return q.get("date") ? freeSlots(b, q.get("date")) : nextFreeSlots(b, 12);
    if (path === "/api/bookings" && method === "POST") {
      if (!body.name?.trim() || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(body.start || "")) fail(400, "Name and a valid start time are required.");
      if (!isSlotFree(b, body.start)) fail(409, "That time isn't available.");
      const lead = body.phone || body.email ? upsertLead(b, { name: body.name, phone: body.phone, email: body.email, interest: body.service, source: "manual", status: "booked" }) : null;
      return createBooking(b, { ...body, name: body.name.trim(), leadId: lead?.id, source: "manual" });
    }
    if ((m = path.match(/^\/api\/bookings\/(\d+)$/)) && method === "PUT") {
      const bk = mine(db.bookings).find((x) => x.id === +m[1]); if (!bk) fail(404, "Not found.");
      bk.status = body.status; if (body.status === "completed") { const l = db.leads.find((x) => x.id === bk.lead_id); if (l) l.status = "won"; }
      return { ok: true };
    }
    // reports
    if (path === "/api/reports" && method === "GET") return mine(db.reports).sort((a, c) => c.month.localeCompare(a.month)).map(({ id, month, created_at }) => ({ id, month, created_at }));
    if (path === "/api/reports" && method === "POST") {
      if (!/^\d{4}-\d{2}$/.test(body.month || "")) fail(400, "Pick a month.");
      const stats = computeStats(b, body.month), r = { id: id(), business_id: b.id, month: body.month, stats, narrative: narrative(b, body.month, stats), created_at: new Date().toISOString() };
      db.reports = db.reports.filter((x) => !(x.business_id === b.id && x.month === body.month)); db.reports.push(r); return r;
    }
    if ((m = path.match(/^\/api\/reports\/(\d{4}-\d{2})$/))) { const r = mine(db.reports).find((x) => x.month === m[1]); if (!r) fail(404, "No report for that month yet."); return r; }
    fail(404, "Not found");
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, "http://demo.local");
    if (!url.pathname.startsWith("/api/")) return realFetch(input, opts);
    const method = (opts.method || "GET").toUpperCase();
    let body = {}; try { body = opts.body ? JSON.parse(opts.body) : {}; } catch {}
    await new Promise((r) => setTimeout(r, method === "GET" ? 60 : 350)); // feel like a network
    let status = 200, data;
    try { data = handle(method, url.pathname, url.searchParams, body); save(); }
    catch (e) { status = e.status || 500; data = { error: e.message }; }
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  };
})();
