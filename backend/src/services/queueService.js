import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/database.js';
function getTodayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });
}
export async function issueToken({ shopId, customerRef, customerName, source }) {
  const db = await getDb();
  const today = getTodayIST();
  const cleanRef = customerRef.trim().toUpperCase();
  await db.exec('BEGIN IMMEDIATE TRANSACTION;');
  try {
    const shop = await db.get('SELECT * FROM shops WHERE id = ?', [shopId]);
    if (!shop) throw new Error('SHOP_NOT_FOUND');
    if (!shop.is_open || !shop.accepting_tokens) throw new Error('REGISTRATIONS_CLOSED');
    const existing = await db.get(
      `SELECT * FROM tokens
       WHERE shop_id = ? AND queue_date = ? AND customer_ref = ?
       AND status IN ('WAITING', 'SERVING')`,
      [shopId, today, cleanRef]
    );
    if (existing) {
      await db.exec('ROLLBACK;');
      return { token: existing, alreadyExists: true };
    }
    if (source === 'REMOTE' && Number(shop.allow_remote_registration) === 0) {
      throw new Error('REMOTE_REGISTRATION_DISABLED');
    }
    await db.run(
      `INSERT INTO daily_sequences (shop_id, queue_date, last_sequence)
       VALUES (?, ?, 1)
       ON CONFLICT(shop_id, queue_date)
       DO UPDATE SET last_sequence = last_sequence + 1`,
      [shopId, today]
    );
    const seqRow = await db.get(
      'SELECT last_sequence FROM daily_sequences WHERE shop_id = ? AND queue_date = ?',
      [shopId, today]
    );
    const seq = seqRow.last_sequence;
    const prefix = source === 'WALK_IN' ? 'W' : 'R';
    const tokenNumber = `${prefix}-${String(seq).padStart(3, '0')}`;
    const now = new Date();
    const isPresent = source === 'WALK_IN' ? 1 : 0;
    const deadline = source === 'REMOTE'
      ? new Date(now.getTime() + shop.remote_arrival_deadline_mins * 60000).toISOString()
      : null;
    const priorityScore = now.getTime();
    const tokenId = uuidv4();
    await db.run(
      `INSERT INTO tokens (
        id, shop_id, queue_date, token_number, sequence_num, customer_ref,
        customer_name, source, is_physically_present, status, priority_score,
        registered_at, arrived_at, arrival_deadline
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'WAITING', ?, ?, ?, ?)`,
      [
        tokenId, shopId, today, tokenNumber, seq, cleanRef,
        customerName || 'Customer', source, isPresent, priorityScore,
        now.toISOString(), isPresent ? now.toISOString() : null, deadline
      ]
    );
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), shopId, source === 'WALK_IN' ? 'OPERATOR' : 'CUSTOMER', 'TOKEN_ISSUED', `Token ${tokenNumber} (${source})`]
    );
    await db.exec('COMMIT;');
    const createdToken = await db.get('SELECT * FROM tokens WHERE id = ?', [tokenId]);
    return { token: createdToken, alreadyExists: false };
  } catch (err) {
    await db.exec('ROLLBACK;');
    throw err;
  }
}
export async function callNextCustomer(shopId, operatorId) {
  const db = await getDb();
  const today = getTodayIST();
  await db.exec('BEGIN IMMEDIATE TRANSACTION;');
  try {
    const shop = await db.get('SELECT * FROM shops WHERE id = ?', [shopId]);
    if (shop.is_paused) throw new Error('SHOP_PAUSED');
    const activeServing = await db.get(
      `SELECT COUNT(*) as count FROM tokens WHERE shop_id = ? AND queue_date = ? AND status = 'SERVING'`,
      [shopId, today]
    );
    if (activeServing.count >= shop.counter_count) {
      throw new Error('COUNTER_BUSY');
    }
    let nextToken = await db.get(
      `SELECT * FROM tokens
       WHERE shop_id = ? AND queue_date = ? AND status = 'WAITING' AND is_physically_present = 1
       ORDER BY priority_score ASC LIMIT 1`,
      [shopId, today]
    );
    if (!nextToken) {
      nextToken = await db.get(
        `SELECT * FROM tokens
         WHERE shop_id = ? AND queue_date = ? AND status = 'WAITING'
         ORDER BY priority_score ASC LIMIT 1`,
        [shopId, today]
      );
    }
    if (!nextToken) {
      await db.exec('ROLLBACK;');
      return null;
    }
    const now = new Date().toISOString();
    await db.run(
      `UPDATE tokens SET status = 'SERVING', service_started_at = ?, is_physically_present = 1 WHERE id = ?`,
      [now, nextToken.id]
    );
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), shopId, operatorId, 'CALL_NEXT', `Called ${nextToken.token_number}`]
    );
    await db.exec('COMMIT;');
    return await db.get('SELECT * FROM tokens WHERE id = ?', [nextToken.id]);
  } catch (err) {
    await db.exec('ROLLBACK;');
    throw err;
  }
}
export async function updateTokenStatus(tokenId, shopId, newStatus, operatorId) {
  const db = await getDb();
  await db.exec('BEGIN IMMEDIATE TRANSACTION;');
  try {
    const token = await db.get('SELECT * FROM tokens WHERE id = ? AND shop_id = ?', [tokenId, shopId]);
    if (!token) throw new Error('TOKEN_NOT_FOUND');
    const now = new Date();
    if (newStatus === 'ARRIVED') {
      await db.run(
        'UPDATE tokens SET is_physically_present = 1, arrived_at = ? WHERE id = ?',
        [now.toISOString(), tokenId]
      );
    } else if (newStatus === 'COMPLETED') {
      const start = token.service_started_at ? new Date(token.service_started_at) : now;
      const durationSecs = Math.max(10, Math.round((now - start) / 1000));
      await db.run(
        `UPDATE tokens SET status = 'COMPLETED', completed_at = ?, service_duration_secs = ? WHERE id = ?`,
        [now.toISOString(), durationSecs, tokenId]
      );
    } else if (['CANCELLED', 'NO_SHOW'].includes(newStatus)) {
      await db.run(
        `UPDATE tokens SET status = ?, completed_at = ? WHERE id = ?`,
        [newStatus, now.toISOString(), tokenId]
      );
    }
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), shopId, operatorId, `STATUS_${newStatus}`, `Token ${token.token_number} -> ${newStatus}`]
    );
    await db.exec('COMMIT;');
  } catch (err) {
    await db.exec('ROLLBACK;');
    throw err;
  }
}
