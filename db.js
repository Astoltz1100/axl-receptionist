import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || "./data";
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "app.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  industry TEXT DEFAULT '',
  description TEXT DEFAULT '',
  services TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  timezone TEXT DEFAULT 'America/New_York',
  hours TEXT NOT NULL,              -- JSON {mon:{open:"09:00",close:"17:00"}|null, ...}
  slot_minutes INTEGER NOT NULL DEFAULT 60,
  agent_name TEXT DEFAULT 'Ava',
  agent_tone TEXT DEFAULT 'warm, professional and concise',
  faq TEXT DEFAULT '',
  auto_chase INTEGER NOT NULL DEFAULT 1,
  chase_days INTEGER NOT NULL DEFAULT 2,
  twilio_number TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'simulator',   -- simulator | phone
  caller_number TEXT DEFAULT '',
  external_id TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in_progress', -- in_progress | completed
  outcome TEXT DEFAULT '',                    -- booked | lead_captured | info | other
  summary TEXT DEFAULT '',
  messages TEXT NOT NULL DEFAULT '[]',        -- Claude API message history (JSON)
  transcript TEXT NOT NULL DEFAULT '[]',      -- [{role, text}] for display
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  email TEXT DEFAULT '',
  interest TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  source TEXT DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'new',  -- new | contacted | qualified | booked | won | lost
  value REAL DEFAULT 0,
  next_follow_up TEXT,
  follow_up_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'sms',
  message TEXT NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'logged',  -- logged | sent | failed
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT DEFAULT '',
  customer_email TEXT DEFAULT '',
  service TEXT DEFAULT '',
  start_at TEXT NOT NULL,   -- local 'YYYY-MM-DDTHH:MM' in the business timezone
  end_at TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | cancelled | completed
  source TEXT DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  month TEXT NOT NULL,      -- YYYY-MM
  stats TEXT NOT NULL,      -- JSON
  narrative TEXT NOT NULL,  -- markdown-ish text
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, month)
);
`);

// Migration: subscription plan per business
if (!db.prepare("PRAGMA table_info(businesses)").all().some((c) => c.name === "plan")) {
  db.exec("ALTER TABLE businesses ADD COLUMN plan TEXT NOT NULL DEFAULT 'starter'");
}

// Migration: Stripe billing
for (const [col, def] of [["stripe_customer_id", "TEXT"], ["stripe_subscription_id", "TEXT"],
  ["subscription_status", "TEXT NOT NULL DEFAULT 'none'"], ["current_period_end", "TEXT"], ["cancel_at_period_end", "INTEGER NOT NULL DEFAULT 0"]]) {
  if (!db.prepare("PRAGMA table_info(businesses)").all().some((c) => c.name === col)) db.exec(`ALTER TABLE businesses ADD COLUMN ${col} ${def}`);
}

// Migration: texting consent and opt-outs on leads
for (const [col, def] of [["sms_ok", "INTEGER NOT NULL DEFAULT 1"], ["opted_out", "INTEGER NOT NULL DEFAULT 0"]]) {
  if (!db.prepare("PRAGMA table_info(leads)").all().some((c) => c.name === col)) db.exec(`ALTER TABLE leads ADD COLUMN ${col} ${def}`);
}

db.exec(`CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
)`);

export const DEFAULT_HOURS = {
  mon: { open: "09:00", close: "17:00" },
  tue: { open: "09:00", close: "17:00" },
  wed: { open: "09:00", close: "17:00" },
  thu: { open: "09:00", close: "17:00" },
  fri: { open: "09:00", close: "17:00" },
  sat: null,
  sun: null,
};

export function getBusinessByUser(userId) {
  return db.prepare("SELECT * FROM businesses WHERE user_id = ?").get(userId);
}

export function getBusiness(id) {
  return db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
}
