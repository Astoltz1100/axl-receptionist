import crypto from "node:crypto";
import { db, DEFAULT_HOURS, getBusinessByUser } from "./db.js";
import { PLANS } from "./plans.js";
import { sendEmail } from "./email.js";

const SESSION_DAYS = 30;
const COOKIE = "sid";

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(
    token, userId, expires.toISOString(),
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: Boolean(res.req?.secure) || process.env.NODE_ENV === "production",
    expires,
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Simple in-memory rate limiter (per server process), to slow down password guessing.
const hits = new Map();
function rateLimit(name, max, windowMs) {
  return (req, res, next) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      return res.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.every((t) => now - t > 3600e3)) hits.delete(k); }, 600e3).unref();

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Create a one-hour password reset link for a user. */
export async function createResetLink(userId, baseUrl) {
  const token = crypto.randomBytes(32).toString("hex");
  await db.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(sha256(token), userId, new Date(Date.now() + 3600e3).toISOString());
  return `${baseUrl}/#/reset?token=${token}`;
}

export const baseUrlOf = (req) => process.env.PUBLIC_URL || process.env.URL || `${req.protocol}://${req.get("host")}`;

export function registerAuthRoutes(app) {
  app.post("/api/auth/signup", rateLimit("signup", 10, 3600e3), async (req, res) => {
    const { name, email, password, businessName, plan } = req.body || {};
    if (!PLANS.some((p) => p.id === plan)) return res.status(400).json({ error: "Choose a plan." });
    if (!name?.trim() || !businessName?.trim()) return res.status(400).json({ error: "Name and business name are required." });
    if (!EMAIL_RE.test(email || "")) return res.status(400).json({ error: "Enter a valid email address." });
    if ((password || "").length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });

    const normalized = email.trim().toLowerCase();
    if (await db.prepare("SELECT 1 FROM users WHERE email = ?").get(normalized)) {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    const { lastInsertRowid: userId } = await db.prepare("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)")
      .run(normalized, name.trim(), hashPassword(password));
    await db.prepare("INSERT INTO businesses (user_id, name, hours, plan) VALUES (?, ?, ?, ?)").run(
      userId, businessName.trim(), JSON.stringify(DEFAULT_HOURS), plan,
    );
    await createSession(res, userId);
    res.json({ ok: true });
  });


  app.post("/api/auth/login", rateLimit("login", 10, 15 * 60e3), async (req, res) => {
    const { email, password } = req.body || {};
    const user = await db.prepare("SELECT * FROM users WHERE email = ?").get((email || "").trim().toLowerCase());
    if (!user || !verifyPassword(password || "", user.password_hash)) {
      return res.status(401).json({ error: "Incorrect email or password." });
    }
    await createSession(res, user.id);
    res.json({ ok: true });
  });

  app.post("/api/auth/forgot", rateLimit("forgot", 5, 3600e3), async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const user = await db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (user) {
      const link = await createResetLink(user.id, baseUrlOf(req));
      const sent = await sendEmail({
        to: user.email,
        subject: "Reset your Axl Agency password",
        text: `Hi ${user.name},\n\nUse this link to choose a new password. It works for one hour.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
      }).catch(() => false);
      if (!sent) console.log(`Password reset requested for ${user.email} but email isn't set up. Create a link from the Owner page.`);
    }
    // Same answer either way, so the form can't be used to find out who has an account.
    res.json({ ok: true });
  });

  app.post("/api/auth/reset", rateLimit("reset", 10, 3600e3), async (req, res) => {
    const { token, password } = req.body || {};
    if ((password || "").length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
    const row = await db.prepare("SELECT * FROM password_resets WHERE token_hash = ?").get(sha256(String(token || "")));
    if (!row || row.used || new Date(row.expires_at) < new Date()) {
      return res.status(400).json({ error: "This reset link has expired or was already used. Ask for a new one." });
    }
    await db.prepare("UPDATE password_resets SET used = 1 WHERE token_hash = ?").run(row.token_hash);
    await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), row.user_id);
    await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id); // sign out everywhere else
    await createSession(res, row.user_id);
    res.json({ ok: true });
  });

  app.post("/api/auth/logout", async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) await db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    res.clearCookie(COOKIE);
    res.json({ ok: true });
  });
}

/** Attaches req.user and req.business, or responds 401. */
export async function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE];
  const row = token &&
    await db.prepare(
      `SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    ).get(token);
  if (!row || new Date(row.expires_at) < new Date()) {
    return res.status(401).json({ error: "Not signed in." });
  }
  req.user = { id: row.id, email: row.email, name: row.name };
  req.business = await getBusinessByUser(row.id);
  next();
}
