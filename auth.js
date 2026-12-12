import crypto from "node:crypto";
import { db, DEFAULT_HOURS, getBusinessByUser } from "./db.js";
import { PLANS } from "./plans.js";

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

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(
    token, userId, expires.toISOString(),
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires,
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function registerAuthRoutes(app) {
  app.post("/api/auth/signup", (req, res) => {
    const { name, email, password, businessName, plan } = req.body || {};
    if (!PLANS.some((p) => p.id === plan)) return res.status(400).json({ error: "Choose a plan." });
    if (!name?.trim() || !businessName?.trim()) return res.status(400).json({ error: "Name and business name are required." });
    if (!EMAIL_RE.test(email || "")) return res.status(400).json({ error: "Enter a valid email address." });
    if ((password || "").length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });

    const normalized = email.trim().toLowerCase();
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(normalized)) {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    const { lastInsertRowid: userId } = db
      .prepare("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)")
      .run(normalized, name.trim(), hashPassword(password));
    db.prepare("INSERT INTO businesses (user_id, name, hours, plan) VALUES (?, ?, ?, ?)").run(
      userId, businessName.trim(), JSON.stringify(DEFAULT_HOURS), plan,
    );
    createSession(res, userId);
    res.json({ ok: true });
  });


  app.post("/api/auth/login", (req, res) => {
    const { email, password } = req.body || {};
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get((email || "").trim().toLowerCase());
    if (!user || !verifyPassword(password || "", user.password_hash)) {
      return res.status(401).json({ error: "Incorrect email or password." });
    }
    createSession(res, user.id);
    res.json({ ok: true });
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    res.clearCookie(COOKIE);
    res.json({ ok: true });
  });
}

/** Attaches req.user and req.business, or responds 401. */
export function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE];
  const row = token &&
    db.prepare(
      `SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    ).get(token);
  if (!row || new Date(row.expires_at) < new Date()) {
    return res.status(401).json({ error: "Not signed in." });
  }
  req.user = { id: row.id, email: row.email, name: row.name };
  req.business = getBusinessByUser(row.id);
  next();
}
