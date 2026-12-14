import Anthropic from "@anthropic-ai/sdk";
import { db } from "./db.js";
import { nowLocal, nextFreeSlots, freeSlots, isSlotFree, createBooking, formatSlot, weekdayKey } from "./scheduling.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

// Demo mode: when no API credentials are configured, a simple scripted agent stands in
// so the whole app can be tried end to end. Set ANTHROPIC_API_KEY to use Claude.
// Checked on each request: Netlify AI Gateway adds its credentials at request time.
export const isDemoMode = () =>
  process.env.AI_DEMO_MODE === "1" || !(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

let anthropic = null;
const getClient = () => (anthropic ??= new Anthropic());

// Netlify AI Gateway (and other proxies) set ANTHROPIC_BASE_URL and do not pass beta
// headers through, so the server-side refusal fallback is only used when talking to the
// Claude API directly.
const viaGateway = () => Boolean(process.env.ANTHROPIC_BASE_URL);

/** One Claude request. Uses the server-side refusal fallback when calling the API directly. */
async function claude(params) {
  const request = { model: MODEL, max_tokens: 16000, ...params };
  const client = getClient();
  const response = viaGateway()
    ? await client.messages.create(request)
    : await client.beta.messages.create({ ...request, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  if (response.stop_reason === "refusal") {
    throw new Error("The AI declined this request.");
  }
  return response;
}

const textOf = (content) => content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();

// ---------------------------------------------------------------- leads

export async function upsertLead(business, { name, phone, email, interest, notes, source, status }) {
  const existing =
    (phone && await db.prepare("SELECT * FROM leads WHERE business_id = ? AND phone = ?").get(business.id, phone)) ||
    (email && await db.prepare("SELECT * FROM leads WHERE business_id = ? AND lower(email) = lower(?)").get(business.id, email));
  const chaseAt = nowLocal(business.timezone).slice(0, 10);
  if (existing) {
    await db.prepare(
      `UPDATE leads SET name = COALESCE(NULLIF(?, ''), name), phone = COALESCE(NULLIF(?, ''), phone),
       email = COALESCE(NULLIF(?, ''), email), interest = COALESCE(NULLIF(?, ''), interest),
       notes = trim(notes || chr(10) || ?), status = COALESCE(?, status) WHERE id = ?`,
    ).run(name || "", phone || "", email || "", interest || "", notes || "", status ?? null, existing.id);
    return await db.prepare("SELECT * FROM leads WHERE id = ?").get(existing.id);
  }
  const { lastInsertRowid } = await db.prepare(
    `INSERT INTO leads (business_id, name, phone, email, interest, notes, source, status, next_follow_up)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(business.id, name || "Unknown caller", phone || "", email || "", interest || "", notes || "",
    source || "manual", status || "new", status === "booked" ? null : chaseAt);
  return await db.prepare("SELECT * FROM leads WHERE id = ?").get(lastInsertRowid);
}

// ---------------------------------------------------------------- phone agent

const CALL_TOOLS = [
  {
    name: "check_availability",
    description: "List open appointment start times. Pass a date to see that day, or omit it for the next few openings. Always call this before offering times.",
    input_schema: {
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD in the business's local time" } },
      additionalProperties: false,
    },
  },
  {
    name: "book_appointment",
    description: "Book an appointment once the caller has picked a time returned by check_availability and given their name and phone number.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        email: { type: "string" },
        service: { type: "string" },
        start: { type: "string", description: "Exact slot from check_availability, 'YYYY-MM-DDTHH:MM'" },
        notes: { type: "string" },
      },
      required: ["name", "phone", "start"],
      additionalProperties: false,
    },
  },
  {
    name: "save_lead",
    description: "Save or update the caller as a sales lead so the team can follow up. Use whenever you learn a caller's name and contact details, even if they don't book.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        phone: { type: "string" },
        email: { type: "string" },
        interest: { type: "string", description: "What they want, in a few words" },
        notes: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "end_call",
    description: "End the call after saying goodbye. Provide a one or two sentence summary for the business owner.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        outcome: { type: "string", enum: ["booked", "lead_captured", "info", "other"] },
      },
      required: ["summary", "outcome"],
      additionalProperties: false,
    },
  },
];

function callSystemPrompt(business, call) {
  const hours = JSON.parse(business.hours);
  const hoursText = Object.entries(hours)
    .map(([d, h]) => `${d}: ${h ? `${h.open}-${h.close}` : "closed"}`).join(", ");
  return `You are ${business.agent_name}, the AI receptionist answering the phone for ${business.name}${business.industry ? ` (${business.industry})` : ""}.
Your tone: ${business.agent_tone}.

About the business: ${business.description || "(no description given)"}
Services: ${business.services || "(not listed)"}
Opening hours (${business.timezone}): ${hoursText}. Appointments are ${business.slot_minutes} minutes.
FAQ / policies:
${business.faq || "(none)"}

Your job on every call:
1. Find out what the caller needs and answer questions using only the information above. If you don't know, say a team member will follow up.
2. If they want an appointment: check availability, offer two or three times, confirm their choice, get their name and phone number, then book it.
3. If they don't book, collect their name, phone (and email if offered) and what they're interested in, and save them as a lead.
4. When the conversation is finished, say a short goodbye and call end_call.

In your first sentence, greet the caller, name the business, and say you are its AI assistant (for example "Thanks for calling ${business.name}, this is ${business.agent_name}, the AI assistant.").
When you take a phone number, mention that the team may text them about their request.
This is a voice call: reply in one to three short, natural spoken sentences. No lists, markdown, or emoji. Say times like "Tuesday at 2 PM".
Current local date and time: ${nowLocal(business.timezone)} (${weekdayKey(nowLocal(business.timezone).slice(0, 10))}).
${call.caller_number ? `Caller ID: ${call.caller_number}` : ""}`;
}

async function runCallTool(business, call, name, input, state) {
  switch (name) {
    case "check_availability": {
      const slots = input.date ? await freeSlots(business, input.date) : await nextFreeSlots(business, 6);
      return slots.length
        ? slots.map((s) => `${s} (${formatSlot(s)})`).join("\n")
        : "No openings for that date. Try another day.";
    }
    case "book_appointment": {
      if (!await isSlotFree(business, input.start)) return "That time is not available. Check availability again.";
      const lead = await upsertLead(business, {
        name: input.name, phone: input.phone, email: input.email, interest: input.service,
        notes: `Booked by phone for ${formatSlot(input.start)}`, source: call.source === "phone" ? "phone call" : "simulator", status: "booked",
      });
      const booking = await createBooking(business, { ...input, leadId: lead.id, source: "ai_receptionist" });
      state.outcome = "booked";
      return `Booked: #${booking.id} for ${input.name} on ${formatSlot(booking.start_at)}.`;
    }
    case "save_lead": {
      const lead = await upsertLead(business, { ...input, source: call.source === "phone" ? "phone call" : "simulator" });
      state.outcome ||= "lead_captured";
      return `Lead saved (#${lead.id}).`;
    }
    case "end_call":
      state.ended = true;
      state.summary = input.summary;
      state.outcome = input.outcome === "info" && state.outcome ? state.outcome : input.outcome;
      return "Call ended.";
    default:
      return `Unknown tool ${name}`;
  }
}

/**
 * Advance a call by one caller utterance (or start it when userText is null).
 * Returns { reply, ended }. Persists history, transcript and outcome on the call row.
 */
export async function callTurn(business, call, userText) {
  const transcript = JSON.parse(call.transcript);
  const state = { ended: false, summary: call.summary, outcome: call.outcome };
  if (userText) transcript.push({ role: "caller", text: userText });

  let reply;
  let messages;
  if (isDemoMode()) {
    const out = await demoCallTurn(business, call, userText, state);
    reply = out.reply;
    messages = out.messages;
  } else {
    messages = JSON.parse(call.messages);
    messages.push({ role: "user", content: userText ?? "(The call has just connected. Greet the caller.)" });
    const spoken = [];
    for (let i = 0; i < 8; i++) {
      const response = await claude({
        system: callSystemPrompt(business, call),
        tools: CALL_TOOLS,
        output_config: { effort: "low" }, // phone calls need fast replies
        messages,
      });
      messages.push({ role: "assistant", content: response.content });
      const text = textOf(response.content);
      if (text) spoken.push(text);
      const toolUses = response.content.filter((b) => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || !toolUses.length) break;
      const results = [];
      for (const t of toolUses) {
        results.push({ type: "tool_result", tool_use_id: t.id, content: await runCallTool(business, call, t.name, t.input, state) });
      }
      messages.push({ role: "user", content: results });
      if (state.ended) {
        // Let the model finish its goodbye if it hasn't spoken yet.
        if (!spoken.length) continue;
        break;
      }
    }
    reply = spoken.join(" ") || "Sorry, could you say that again?";
  }

  transcript.push({ role: "agent", text: reply });
  await db.prepare(
    `UPDATE calls SET messages = ?, transcript = ?, summary = ?, outcome = ?, status = ?, ended_at = ? WHERE id = ?`,
  ).run(JSON.stringify(messages), JSON.stringify(transcript), state.summary || "", state.outcome || "",
    state.ended ? "completed" : "in_progress", state.ended ? new Date().toISOString() : null, call.id);
  return { reply, ended: state.ended };
}

/** Mark a call that was hung up mid-conversation as completed, with a summary. */
export async function finalizeCall(business, callId) {
  const call = await db.prepare("SELECT * FROM calls WHERE id = ?").get(callId);
  if (!call || call.status === "completed") return;
  const transcript = JSON.parse(call.transcript);
  let summary = "Caller hung up.";
  if (!isDemoMode() && transcript.length > 1) {
    try {
      const r = await claude({
        output_config: { effort: "low" },
        messages: [{
          role: "user",
          content: `Summarize this phone call to ${business.name} in one or two sentences for the owner:\n\n${transcript.map((t) => `${t.role}: ${t.text}`).join("\n")}`,
        }],
      });
      summary = textOf(r.content) || summary;
    } catch (e) { console.error("summary failed", e.message); }
  }
  await db.prepare(`UPDATE calls SET status = 'completed', ended_at = ?, summary = COALESCE(NULLIF(summary, ''), ?), outcome = COALESCE(NULLIF(outcome, ''), 'other') WHERE id = ?`)
    .run(new Date().toISOString(), summary, callId);
}

// ---------------------------------------------------------------- lead chasing

export async function draftFollowUp(business, lead) {
  const history = await db.prepare("SELECT channel, message, created_at FROM follow_ups WHERE lead_id = ? ORDER BY id").all(lead.id);
  const channel = "sms";
  if (isDemoMode()) {
    const first = lead.name.split(" ")[0];
    const opener = history.length ? `just checking back in` : `thanks for reaching out to ${business.name}`;
    return {
      channel,
      message: `Hi ${first}, ${opener}${lead.interest ? ` about ${lead.interest}` : ""}. We have openings this week. Would you like me to book a time for you? Just reply here. – ${business.agent_name}, ${business.name}`,
    };
  }
  const r = await claude({
    output_config: { effort: "low" },
    system: `You write follow-up messages to sales leads on behalf of ${business.name}. Tone: ${business.agent_tone}. Sign off as ${business.agent_name} from ${business.name}. Services: ${business.services}.`,
    messages: [{
      role: "user",
      content: `Write the next text message (SMS, under 280 characters) to this lead. Don't add opt-out wording; it's added automatically. Goal: get them to book an appointment or reply. Reference what they wanted, don't repeat earlier messages, and don't be pushy. Reply with the message text only.

Lead: ${lead.name}
Interested in: ${lead.interest || "unknown"}
Status: ${lead.status}
Notes: ${lead.notes || "none"}
Lead created: ${lead.created_at}
Previous follow-ups (${history.length}):
${history.map((h) => `- [${h.created_at}] ${h.message}`).join("\n") || "none"}`,
    }],
  });
  return { channel, message: textOf(r.content) };
}

// ---------------------------------------------------------------- monthly report

export async function writeReportNarrative(business, month, stats) {
  if (isDemoMode()) {
    const s = stats;
    const monthLabel = new Date(month + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    return `## Summary
In ${monthLabel}, ${business.agent_name} handled ${s.calls.total} call${s.calls.total === 1 ? "" : "s"}, captured ${s.leads.new} new lead${s.leads.new === 1 ? "" : "s"} and booked ${s.bookings.total} appointment${s.bookings.total === 1 ? "" : "s"}. ${s.followUps.total} follow-up message${s.followUps.total === 1 ? " was" : "s were"} sent to keep leads warm.

## What went well
- ${s.calls.booked} call${s.calls.booked === 1 ? "" : "s"} turned directly into a booking.
- Lead-to-booking conversion was ${s.leads.conversionRate}%.

## Recommendations
- Add more detail to your FAQ so the receptionist can answer more questions without a callback.
- Review leads marked "contacted" and close out ones that have gone cold.
- ${s.bookings.busiestDay ? `${s.bookings.busiestDay} is your busiest day — consider extending hours then.` : "Share your booking number more widely to drive call volume."}

(Demo mode narrative. Set an Anthropic API key on the server for an AI-written analysis.)`;
  }
  const r = await claude({
    output_config: { effort: "medium" },
    system: `You are a business analyst writing a monthly performance report for the owner of ${business.name}${business.industry ? `, a ${business.industry} business` : ""}. The figures come from their AI receptionist (calls, lead follow-up, bookings).`,
    messages: [{
      role: "user",
      content: `Write the report for ${month} using these figures (JSON). Use these sections as "## " headings: Summary, What went well, What needs attention, Recommendations. Use short paragraphs and "- " bullets, plain text otherwise (no tables, no bold). Quote real numbers; compare with the previous month where given. Keep it under 350 words.

${JSON.stringify(stats, null, 2)}`,
    }],
  });
  return textOf(r.content);
}

// ---------------------------------------------------------------- demo agent

async function demoCallTurn(business, call, userText, state) {
  const mem = JSON.parse(call.messages);
  const s = Array.isArray(mem) ? { step: "greet" } : mem;
  const t = (userText || "").trim();
  let reply;

  // Checked in order so "the second one" picks option two, not "one".
  const slotWords = [["first", 0], ["second", 1], ["third", 2], ["two", 1], ["three", 2], ["2", 1], ["3", 2], ["one", 0], ["1", 0]];
  switch (s.step) {
    case "greet":
      reply = `Thanks for calling ${business.name}, this is ${business.agent_name}, the AI assistant. How can I help you today?`;
      s.step = "intent";
      break;
    case "intent":
      s.intent = /book|appoint|schedul|availab|reserv|slot|come in/i.test(t) ? "book" : "lead";
      s.interest = t.slice(0, 120);
      reply = s.intent === "book"
        ? "I'd be happy to get you booked in. Can I have your name, please?"
        : "I can help with that. So someone can follow up with details, may I have your name?";
      s.step = "name";
      break;
    case "name":
      s.name = t.replace(/^(my name is|i'm|i am|it's|this is)\s+/i, "").replace(/[.!]$/, "") || "Caller";
      reply = `Thanks, ${s.name.split(" ")[0]}. What's the best phone number to reach you?`;
      s.step = "phone";
      break;
    case "phone":
      s.phone = t.replace(/[^\d+]/g, "") || call.caller_number || "";
      if (s.intent === "book") {
        s.slots = await nextFreeSlots(business, 3);
        if (!s.slots.length) {
          await upsertLead(business, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator" });
          state.outcome = "lead_captured";
          reply = "I'm sorry, we're fully booked right now. I've saved your details and someone will call you back. Goodbye!";
          state.ended = true; state.summary = `${s.name} wanted an appointment but none were free; saved as a lead.`;
        } else {
          reply = `Great. I have ${s.slots.map((x, i) => `${["one", "two", "three"][i]}: ${formatSlot(x)}`).join("; ")}. Which works best?`;
          s.step = "slot";
        }
      } else {
        await upsertLead(business, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator" });
        state.outcome = "lead_captured";
        state.ended = true;
        state.summary = `${s.name} (${s.phone}) asked about: ${s.interest}. Saved as a lead for follow-up.`;
        reply = `Perfect, I've passed that along and someone from ${business.name} will be in touch shortly. Thanks for calling, goodbye!`;
      }
      break;
    case "slot": {
      const match = slotWords.find(([w]) => new RegExp(`\\b${w}\\b`, "i").test(t));
      const slot = match ? s.slots[match[1]] : null;
      if (!slot || !await isSlotFree(business, slot)) {
        reply = "Sorry, which option was that? You can say one, two, or three.";
        break;
      }
      const lead = await upsertLead(business, { name: s.name, phone: s.phone, interest: s.interest, source: "simulator", status: "booked" });
      await createBooking(business, { name: s.name, phone: s.phone, service: s.interest, start: slot, leadId: lead.id, source: "ai_receptionist" });
      state.outcome = "booked"; state.ended = true;
      state.summary = `Booked ${s.name} (${s.phone}) for ${formatSlot(slot)}. Reason: ${s.interest}`;
      reply = `You're all set for ${formatSlot(slot)}. We look forward to seeing you, goodbye!`;
      break;
    }
    default:
      reply = "Thanks for calling, goodbye!";
      state.ended = true;
  }
  return { reply, messages: s };
}
