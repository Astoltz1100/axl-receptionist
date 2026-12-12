// Database: Postgres.
// On Netlify this is Netlify DB (NETLIFY_DATABASE_URL is set for you).
// On your own computer, with no database URL set, a local Postgres (PGlite) is kept in ./data/pg.

const DATABASE_URL = process.env.NETLIFY_DATABASE_URL || process.env.DATABASE_URL;
const NOW = `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`; // same text format as before

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW}
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS businesses (
    id SERIAL PRIMARY KEY,
    user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    industry TEXT DEFAULT '',
    description TEXT DEFAULT '',
    services TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    timezone TEXT DEFAULT 'America/New_York',
    hours TEXT NOT NULL,
    slot_minutes INTEGER NOT NULL DEFAULT 60,
    agent_name TEXT DEFAULT 'Ava',
    agent_tone TEXT DEFAULT 'warm, professional and concise',
    faq TEXT DEFAULT '',
    auto_chase INTEGER NOT NULL DEFAULT 1,
    chase_days INTEGER NOT NULL DEFAULT 2,
    twilio_number TEXT DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'starter',
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    subscription_status TEXT NOT NULL DEFAULT 'none',
    current_period_end TEXT,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS calls (
    id SERIAL PRIMARY KEY,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    source TEXT NOT NULL DEFAULT 'simulator',
    caller_number TEXT DEFAULT '',
    external_id TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'in_progress',
    outcome TEXT DEFAULT '',
    summary TEXT DEFAULT '',
    messages TEXT NOT NULL DEFAULT '[]',
    transcript TEXT NOT NULL DEFAULT '[]',
    started_at TEXT NOT NULL DEFAULT ${NOW},
    ended_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS leads (
    id SERIAL PRIMARY KEY,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    interest TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    source TEXT DEFAULT 'manual',
    status TEXT NOT NULL DEFAULT 'new',
    value DOUBLE PRECISION DEFAULT 0,
    next_follow_up TEXT,
    follow_up_count INTEGER NOT NULL DEFAULT 0,
    sms_ok INTEGER NOT NULL DEFAULT 1,
    opted_out INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT ${NOW}
  )`,
  `CREATE TABLE IF NOT EXISTS follow_ups (
    id SERIAL PRIMARY KEY,
    lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    channel TEXT NOT NULL DEFAULT 'sms',
    message TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'logged',
    created_at TEXT NOT NULL DEFAULT ${NOW}
  )`,
  `CREATE TABLE IF NOT EXISTS bookings (
    id SERIAL PRIMARY KEY,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT DEFAULT '',
    customer_email TEXT DEFAULT '',
    service TEXT DEFAULT '',
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    notes TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'confirmed',
    source TEXT DEFAULT 'manual',
    created_at TEXT NOT NULL DEFAULT ${NOW}
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    id SERIAL PRIMARY KEY,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    stats TEXT NOT NULL,
    narrative TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    UNIQUE (business_id, month)
  )`,
  `CREATE INDEX IF NOT EXISTS calls_business ON calls (business_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS leads_business ON leads (business_id)`,
  `CREATE INDEX IF NOT EXISTS bookings_business ON bookings (business_id, start_at)`,
  `CREATE INDEX IF NOT EXISTS follow_ups_business ON follow_ups (business_id)`,
];

export const SQL_NOW = NOW;

let ready = null;
function connect() {
  ready ||= (async () => {
    let query;
    if (DATABASE_URL) {
      const { neon } = await import("@netlify/neon");
      const sql = neon(DATABASE_URL);
      query = (text, params) => sql.query(text, params);
    } else if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
      throw new Error("No database connected. In Netlify, add Netlify DB to this site (it sets NETLIFY_DATABASE_URL), then redeploy.");
    } else {
      const fs = await import("node:fs");
      const dir = process.env.DATA_DIR || "./data";
      fs.mkdirSync(dir, { recursive: true });
      const pkg = "@electric-sql/pglite"; // local only; kept out of the Netlify bundle
      const { PGlite } = await import(pkg);
      const pg = new PGlite(`${dir}/pg`);
      query = async (text, params) => (await pg.query(text, params)).rows;
    }
    for (const stmt of SCHEMA) await query(stmt, []);
    return query;
  })();
  ready.catch(() => { ready = null; }); // try again next time if the database was unreachable
  return ready;
}

const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
const clean = (params) => params.map((p) => (p === undefined ? null : p));

async function query(sql, params) {
  const run = await connect();
  return run(toPg(sql), clean(params));
}

/** Same shape as before (prepare(sql).get/all/run), but every call returns a promise. */
export const db = {
  prepare(sql) {
    return {
      get: async (...params) => (await query(sql, params))[0],
      all: (...params) => query(sql, params),
      run: async (...params) => {
        const insert = /^\s*insert/i.test(sql) && !/returning/i.test(sql);
        const rows = await query(insert ? `${sql} RETURNING *` : sql, params);
        return { lastInsertRowid: rows[0]?.id };
      },
    };
  },
};

export const DEFAULT_HOURS = {
  mon: { open: "09:00", close: "17:00" },
  tue: { open: "09:00", close: "17:00" },
  wed: { open: "09:00", close: "17:00" },
  thu: { open: "09:00", close: "17:00" },
  fri: { open: "09:00", close: "17:00" },
  sat: null,
  sun: null,
};

export async function getBusinessByUser(userId) {
  return db.prepare("SELECT * FROM businesses WHERE user_id = ?").get(userId);
}

export async function getBusiness(id) {
  return db.prepare("SELECT * FROM businesses WHERE id = ?").get(id);
}
