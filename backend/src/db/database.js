import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
      .replace(/\bBEGIN\s+IMMEDIATE(\s+TRANSACTION)?\b/gi, 'BEGIN')
      .replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO')
      .replace(/DATETIME\s+DEFAULT\s+CURRENT_TIMESTAMP/gi, 'TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP')
      .replace(
        /DO\s+UPDATE\s+SET\s+last_sequence\s*=\s*last_sequence\s*\+\s*1/gi,
        'DO UPDATE SET last_sequence = daily_sequences.last_sequence + 1'
      )
  );
}


function createPgAdapter(pool) {
  let txClient = null;
  let txQueue = Promise.resolve();

  const runOnExecutor = async (executor, sql, params = []) => {
    const args = Array.isArray(params) ? params : [params];
    let query = normalizeSqlForPg(sql);
    if (/INSERT\s+OR\s+IGNORE\s+INTO/i.test(sql) && !/ON\s+CONFLICT/i.test(query)) {
      query = query.replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING';
    }
    return executor.query(query, args);
  };

  const executeStatement = async (sql, params = []) => {
    const trimmed = sql.trim();

    if (/^BEGIN\b/i.test(trimmed)) {
      let releaseLock;
      const prev = txQueue;
      txQueue = new Promise((resolve) => {
        releaseLock = resolve;
      });
      await prev;
      const client = await pool.connect();
      client.__releaseTxLock = releaseLock;
      txClient = client;
      try {
        return await client.query('BEGIN');
      } catch (err) {
        txClient = null;
        client.release();
        releaseLock();
        throw err;
      }
    }

    if (/^(COMMIT|END)\b/i.test(trimmed) || /^ROLLBACK\b/i.test(trimmed)) {
      const client = txClient;
      txClient = null;
      if (!client) {
        return { rows: [], rowCount: 0 };
      }
      const releaseLock = client.__releaseTxLock;
      try {
        return await client.query(/^ROLLBACK\b/i.test(trimmed) ? 'ROLLBACK' : 'COMMIT');
      } finally {
        client.release();
        if (releaseLock) releaseLock();
      }
    }

    return runOnExecutor(txClient || pool, sql, params);
  };

  return {
    dialect: 'postgres',
    pool,
    async get(sql, params = []) {
      const res = await executeStatement(sql, params);
      return res.rows[0];
    },
    async all(sql, params = []) {
      const res = await executeStatement(sql, params);
      return res.rows;
    },
    async run(sql, params = []) {
      const res = await executeStatement(sql, params);
      return {
        changes: res.rowCount ?? 0,
        lastID: res.rows?.[0]?.id,
      };
    },
    async exec(sql) {
      await executeStatement(sql);
    },
  };
}



async function ensureSchemaAndSeed(db) {
  if (db.dialect === 'postgres') {
    const codeCol = await db.get(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'shops' AND column_name = 'code'`
    );
    if (!codeCol) {
      await db.exec('DROP TABLE IF EXISTS audit_logs, tokens, daily_sequences, users, shops CASCADE;');
    }
  }

  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  await db.exec(schemaSql);

  if (db.dialect === 'postgres') {
    await db.exec('ALTER TABLE shops ADD COLUMN IF NOT EXISTS max_daily_tokens INTEGER;');
    await db.exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions_json TEXT;');
  }

  const ramanagaraNameKn =
    '\u0CB0\u0CBE\u0CAE\u0CA8\u0C97\u0CB0 \u0C9C\u0CA8\u0CB8\u0CC7\u0CB5\u0CBE \u0C95\u0CC7\u0C82\u0CA6\u0CCD\u0CB0';

  const shopCountRow = await db.get('SELECT COUNT(*) AS cnt FROM shops');
  if (Number(shopCountRow?.cnt || 0) === 0) {
    await db.run(
      `INSERT INTO shops (id, code, name, name_kn, category, address, is_open)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        'shop-ramanagara-01',
        'RMN-01',
        'Ramanagara Janaseva Kendra',
        ramanagaraNameKn,
        'RATION_SHOP',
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
    const adminHash = await bcrypt.hash(adminPassword, 10);
    const operatorHash = await bcrypt.hash(operatorPassword, 10);

    await db.run(
      `INSERT INTO users (id, username, password_hash, full_name, role, assigned_shop_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['user-admin-01', 'admin', adminHash, 'System Admin', 'ADMIN', null, 1]
    );
    await db.run(
      `INSERT INTO users (id, username, password_hash, full_name, role, assigned_shop_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        'user-operator-01',
        'operator',
        operatorHash,
        'Counter Operator',
        'OPERATOR',
        'shop-ramanagara-01',
        1,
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
