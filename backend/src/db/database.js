import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import pg from 'pg';
import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

let dbInstance = null;
let initPromise = null;

function convertPlaceholders(sql) {
  let index = 0;
  let inSingle = false;
  let inDouble = false;
  let out = '';

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      out += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
    } else if (ch === '?' && !inSingle && !inDouble) {
      index += 1;
      out += `$${index}`;
    } else {
      out += ch;
    }
  }

  return out;
}

function normalizeSqlForPg(sql) {
  return convertPlaceholders(
    sql
      .replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO')
      .replace(/DATETIME\s+DEFAULT\s+CURRENT_TIMESTAMP/gi, 'TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP')
  );
}

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function createPgAdapter(pool) {
  return {
    dialect: 'postgres',
    pool,
    async get(sql, params = []) {
      const args = Array.isArray(params) ? params : [params];
      const res = await pool.query(normalizeSqlForPg(sql), args);
      return res.rows[0];
    },
    async all(sql, params = []) {
      const args = Array.isArray(params) ? params : [params];
      const res = await pool.query(normalizeSqlForPg(sql), args);
      return res.rows;
    },
    async run(sql, params = []) {
      const args = Array.isArray(params) ? params : [params];
      let query = normalizeSqlForPg(sql);
      const isInsert = /^\s*INSERT\b/i.test(query);
      if (/INSERT\s+OR\s+IGNORE\s+INTO/i.test(sql) && !/ON\s+CONFLICT/i.test(query)) {
        query = query.replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING';
      }
      if (isInsert && !/\bRETURNING\b/i.test(query)) {
        const res = await pool.query(query, args);
        return { changes: res.rowCount ?? 0, lastID: undefined };
      }
      const res = await pool.query(query, args);
      return {
        changes: res.rowCount ?? 0,
        lastID: res.rows?.[0]?.id,
      };
    },
    async exec(sql) {
      await pool.query(normalizeSqlForPg(sql));
    },
  };
}

async function ensureSchemaAndSeed(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS shops (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_kn TEXT,
      category TEXT,
      address TEXT,
      is_open INTEGER DEFAULT 1,
      max_daily_tokens INTEGER,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      shop_id TEXT,
      permissions_json TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const ramanagaraNameKn =
    '\u0CB0\u0CBE\u0CAE\u0CA8\u0C97\u0CB0 \u0C9C\u0CA8\u0CB8\u0CC7\u0CB5\u0CBE \u0C95\u0CC7\u0C82\u0CA6\u0CCD\u0CB0';

  const shopCountRow = await db.get('SELECT COUNT(*) AS cnt FROM shops');
  if (Number(shopCountRow?.cnt || 0) === 0) {
    await db.run(
      `INSERT INTO shops (id, name, name_kn, category, address, is_open)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        'shop-ramanagara-01',
        'Ramanagara Janaseva Kendra',
        ramanagaraNameKn,
        'Government Service',
        'Ramanagara, Karnataka',
        1,
      ]
    );
  } else {
    await db.run(
      `UPDATE shops SET name_kn = ? WHERE id = ? AND (name_kn IS NULL OR name_kn LIKE '%?%')`,
      [ramanagaraNameKn, 'shop-ramanagara-01']
    );
  }

  const userCountRow = await db.get('SELECT COUNT(*) AS cnt FROM users');
  if (Number(userCountRow?.cnt || 0) === 0) {
    const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@1234';
    const operatorPassword = process.env.SEED_OPERATOR_PASSWORD || 'Operator@1234';

    await db.run(
      `INSERT INTO users (id, username, password_hash, role, shop_id, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['user-admin-01', 'admin', hashPasswordScrypt(adminPassword), 'admin', null, null]
    );
    await db.run(
      `INSERT INTO users (id, username, password_hash, role, shop_id, permissions_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        'user-operator-01',
        'operator',
        hashPasswordScrypt(operatorPassword),
        'operator',
        'shop-ramanagara-01',
        null,
      ]
    );
  }
}

export async function getDb() {
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const databaseUrl = (process.env.DATABASE_URL || '').trim();

    if (databaseUrl) {
      const pool = new Pool({
        connectionString: databaseUrl,
        ssl: databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1')
          ? false
          : { rejectUnauthorized: false },
      });
      const adapter = createPgAdapter(pool);
      await ensureSchemaAndSeed(adapter);
      dbInstance = adapter;
      console.log('Database connected: PostgreSQL');
      return dbInstance;
    }

    const sqliteDb = await open({
      filename: process.env.SQLITE_PATH || './database.sqlite',
      driver: sqlite3.Database,
    });
    await sqliteDb.exec('PRAGMA journal_mode = WAL;');
    await sqliteDb.exec('PRAGMA foreign_keys = ON;');
    await ensureSchemaAndSeed(sqliteDb);
    dbInstance = sqliteDb;
    console.log('Database connected: SQLite');
    return dbInstance;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}
