// Owner tools: only for the people listed in ADMIN_EMAILS (you, running Axl Agency).
import twilio from "twilio";
import { db } from "./db.js";
import { requireAuth, createResetLink, baseUrlOf } from "./auth.js";
import { hasActiveSubscription } from "./billing.js";

const ownerEmails = () =>
  (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

export const isOwner = (user) => Boolean(user && ownerEmails().includes(user.email.toLowerCase()));

function requireOwner(req, res, next) {
  if (!isOwner(req.user)) return res.status(404).json({ error: "Not found." });
  next();
}

export function registerOwnerRoutes(app, wrap) {
  app.get("/api/owner/businesses", requireAuth, requireOwner, async (req, res) => {
    const month = new Date().toISOString().slice(0, 7);
    const rows = await db.prepare(`
      SELECT b.*, u.email, u.name AS owner_name, u.id AS user_id, u.created_at AS joined,
        (SELECT COUNT(*)::int FROM calls c WHERE c.business_id = b.id AND c.source = 'phone' AND substr(c.started_at,1,7) = ?) AS phone_calls
      FROM businesses b JOIN users u ON u.id = b.user_id ORDER BY b.id DESC`).all(month);
    res.json(rows.map((b) => ({
      id: b.id, name: b.name, email: b.email, owner_name: b.owner_name, user_id: b.user_id, joined: b.joined,
      plan: b.plan, status: b.subscription_status, active: hasActiveSubscription(b),
      twilio_number: b.twilio_number || "", phone: b.phone || "", phone_calls: b.phone_calls,
    })));
  });

  // Connect a Twilio number to a customer's business and point its webhooks at this site.
  app.post("/api/owner/businesses/:id/number", requireAuth, requireOwner, wrap(async (req, res) => {
    const business = await db.prepare("SELECT * FROM businesses WHERE id = ?").get(req.params.id);
    if (!business) return res.status(404).json({ error: "Business not found." });
    const number = String(req.body?.number || "").replace(/[\s().-]/g, "");
    if (number && !/^\+[1-9]\d{7,14}$/.test(number)) {
      return res.status(400).json({ error: "Use the full number with country code, like +15551234567." });
    }
    if (number && await db.prepare("SELECT 1 FROM businesses WHERE twilio_number = ? AND id != ?").get(number, business.id)) {
      return res.status(400).json({ error: "That number is already assigned to another business." });
    }

    let note = "Saved.";
    const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
    if (number && sid && token) {
      const base = baseUrlOf(req);
      const client = twilio(sid, token);
      const [found] = await client.incomingPhoneNumbers.list({ phoneNumber: number, limit: 1 });
      if (!found) return res.status(400).json({ error: "That number isn't in your Twilio account. Buy it in Twilio first." });
      await client.incomingPhoneNumbers(found.sid).update({
        voiceUrl: `${base}/twilio/voice`, voiceMethod: "POST",
        statusCallback: `${base}/twilio/status`, statusCallbackMethod: "POST",
        smsUrl: `${base}/twilio/sms`, smsMethod: "POST",
      });
      note = "Saved, and the number's call and text settings in Twilio now point to this site.";
    } else if (number) {
      note = "Saved. Twilio isn't connected yet, so set the number's webhooks in Twilio yourself.";
    }
    await db.prepare("UPDATE businesses SET twilio_number = ? WHERE id = ?").run(number, business.id);
    res.json({ ok: true, note });
  }));

  app.post("/api/owner/users/:id/reset-link", requireAuth, requireOwner, async (req, res) => {
    const user = await db.prepare("SELECT id FROM users WHERE id = ?").get(req.params.id);
    if (!user) return res.status(404).json({ error: "User not found." });
    res.json({ link: await createResetLink(user.id, baseUrlOf(req)) });
  });
}
