// Database: Postgres.
// On Netlify this is Netlify Database: Netlify creates it and applies the files in
// netlify/database/migrations when the site deploys.
// On your own computer a local Postgres (PGlite) is kept in ./data/pg, and the same
// migration files are applied to it when the app starts.

import fs from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "netlify/database/migrations");
const onNetlify = () => Boolean(globalThis.Netlify || process.env.NETLIFY_DB_URL);

/** Apply migration files not yet applied (local database only; Netlify does this itself on deploy). */
async function applyMigrations(query) {
  await query("CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)", []);
  const done = new Set((await query("SELECT name FROM local_migrations", [])).map((r) => r.name));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const name = file.replace(/\.sql$/, "");
    if (done.has(name)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((x) => x.replace(/^--.*$/gm, "").trim()).filter(Boolean)) await query(stmt, []);
    await query("INSERT INTO local_migrations (name) VALUES ($1)", [name]);
  }
}

let ready = null;
function connect() {
  ready ||= (async () => {
    if (onNetlify()) {
      const { getDatabase } = await import("@netlify/database");
      const { pool } = getDatabase();
      return async (text, params) => (await pool.query(text, params)).rows;
    }
    const dir = process.env.DATA_DIR || "./data";
    fs.mkdirSync(dir, { recursive: true });
    const pkg = "@electric-sql/pglite"; // local only; kept out of the Netlify bundle
    const { PGlite } = await import(pkg);
    const pg = new PGlite(`${dir}/pg`);
    const query = async (text, params) => (await pg.query(text, params)).rows;
    await applyMigrations(query);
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
