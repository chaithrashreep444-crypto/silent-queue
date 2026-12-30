import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import { v4 as uuidv4 } from 'uuid';

import { getDb } from './db/database.js';
import { issueToken, callNextCustomer, updateTokenStatus } from './services/queueService.js';
import { getQueueMetrics } from './services/predictionService.js';
import { authenticate, requireRole } from './middleware/auth.js';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_URL || 'http://localhost:5173' }
});

app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173' }));
app.use(express.json());

const tokenLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  message: { error: 'Too many requests. Please wait a few minutes.' }
});

const CATEGORY_PREFIXES = {
  RATION_SHOP: 'FPS',
  HOSPITAL: 'HOSP',
  RTO: 'RTO',
  BANK: 'BANK',
  COLLEGE: 'COL'
};

const DEFAULT_ROLE_PERMISSIONS = {
  ADMIN: [
    'manage_shops',
    'manage_users',
    'view_reports',
    'view_customer_details',
    'operate_queue'
  ],
  OPERATOR: ['operate_queue', 'view_reports']
};

function parsePermissions(permissionsJson, role) {
  const normalizedRole = String(role || 'OPERATOR').toUpperCase();
  const defaults = DEFAULT_ROLE_PERMISSIONS[normalizedRole] || [];
  if (!permissionsJson) return defaults;
  try {
    const parsed =
      typeof permissionsJson === 'string' ? JSON.parse(permissionsJson) : permissionsJson;
    return Array.isArray(parsed) ? parsed : defaults;
  } catch {
    return defaults;
  }
}

function maskCustomerRef(ref) {
  const str = String(ref || '').trim();
  if (str.length <= 4) return '****';
  return `${'*'.repeat(str.length - 4)}${str.slice(-4)}`;
}

function redactQueueForPrivacy(metrics, allowRaw = false) {
  if (!metrics || allowRaw) return metrics;
  const redactList = (list) =>
    Array.isArray(list)
      ? list.map((tok) => ({
          ...tok,
          customer_name: 'Protected',
          customer_ref: maskCustomerRef(tok.customer_ref)
        }))
      : [];

  return {
    ...metrics,
    serving: redactList(metrics.serving),
    waiting: redactList(metrics.waiting)
  };
}

function buildCategoryCodeRegex(category) {
  const prefix = CATEGORY_PREFIXES[category];
  if (!prefix) return null;
  return new RegExp(`^${prefix}-[A-Z0-9]{2,6}-[0-9]{2,4}$`);
}

async function broadcastShopUpdate(shopId) {
  try {
    const metrics = await getQueueMetrics(shopId);
    io.to(`shop:${shopId}`).emit('queue:updated', redactQueueForPrivacy(metrics, false));
  } catch (err) {
    console.error('Broadcast error:', err.message);
  }
}

io.on('connection', (socket) => {
  socket.on('join:shop', (shopId) => {
    socket.join(`shop:${shopId}`);
  });
});

app.get('/api/shops', async (req, res) => {
  try {
    const db = await getDb();
    const shops = await db.all(
      'SELECT id, code, name, name_kn, category, address, is_open, accepting_tokens, is_paused FROM shops'
    );
    return res.json(shops);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/shops/:shopId/queue', async (req, res) => {
  try {
    const metrics = await getQueueMetrics(req.params.shopId);
    return res.json(redactQueueForPrivacy(metrics, false));
  } catch (err) {
    return res.status(404).json({ error: err.message });
  }
});

app.post('/api/shops/:shopId/tokens/remote', tokenLimiter, async (req, res) => {
  try {
    const { customerRef, customerName } = req.body;
    if (!customerRef || customerRef.trim().length < 3) {
      return res.status(400).json({ error: 'Enter at least 3 characters for your reference ID.' });
    }
    const result = await issueToken({
      shopId: req.params.shopId,
      customerRef,
      customerName,
      source: 'REMOTE'
    });
    await broadcastShopUpdate(req.params.shopId);
    return res.status(result.alreadyExists ? 200 : 201).json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/shops/:shopId', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const db = await getDb();
    const { shopId } = req.params;
    const existing = await db.get('SELECT * FROM shops WHERE id = ?', [shopId]);
    if (!existing) {
      return res.status(404).json({ error: 'Service centre not found.' });
    }

    const selectedCategory = (req.body.category || existing.category || 'RATION_SHOP').trim().toUpperCase();
    const prefix = CATEGORY_PREFIXES[selectedCategory];
    const formatRegex = buildCategoryCodeRegex(selectedCategory);
    const cleanCode = (req.body.code ?? existing.code).trim().toUpperCase();
    const cleanName = (req.body.name ?? existing.name).trim();
    const cleanNameKn = (req.body.name_kn ?? existing.name_kn ?? cleanName).trim();
    const cleanAddress = (req.body.address ?? existing.address).trim();

    if (!formatRegex || !formatRegex.test(cleanCode)) {
      return res.status(400).json({
        errorCode: 'INVALID_FORMAT',
        error: `Invalid code format for ${selectedCategory}. Use ${prefix || 'PREFIX'}-BRANCH-NUMBER (e.g., ${prefix || 'FPS'}-RMG-02).`
      });
    }

    if (!cleanName) {
      return res.status(400).json({ error: 'Centre name cannot be empty.' });
    }

    const duplicate = await db.get(
      'SELECT id FROM shops WHERE UPPER(code) = ? AND id != ?',
      [cleanCode, shopId]
    );
    if (duplicate) {
      return res.status(409).json({
        errorCode: 'DUPLICATE_CODE',
        error: `Shop code ${cleanCode} already exists. Please enter a unique code.`
      });
    }

    await db.run(
      `UPDATE shops SET code = ?, name = ?, name_kn = ?, category = ?, address = ? WHERE id = ?`,
      [cleanCode, cleanName, cleanNameKn || cleanName, selectedCategory, cleanAddress, shopId]
    );
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), shopId, req.user.id, 'SHOP_UPDATED', `Updated shop ${existing.code} -> ${cleanCode} (${cleanName})`]
    );

    await broadcastShopUpdate(shopId);
    return res.json({ id: shopId, code: cleanCode, name: cleanName, category: selectedCategory });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        errorCode: 'DUPLICATE_CODE',
        error: 'This shop code already exists. Please enter a unique code.'
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/shops/:shopId', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const db = await getDb();
    const { shopId } = req.params;
    const existing = await db.get('SELECT * FROM shops WHERE id = ?', [shopId]);
    if (!existing) {
      return res.status(404).json({ error: 'Service centre not found.' });
    }

    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, NULL, ?, ?, ?)',
      [uuidv4(), req.user.id, 'SHOP_DELETED', `Deleted shop ${existing.code} (${existing.name})`]
    );
    await db.run('DELETE FROM shops WHERE id = ?', [shopId]);

    return res.json({ deleted: true, id: shopId, code: existing.code });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.get('/api/shops/:shopId/tokens/lookup/:ref', async (req, res) => {
  try {
    const db = await getDb();
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });
    const token = await db.get(
      `SELECT * FROM tokens WHERE shop_id = ? AND queue_date = ? AND customer_ref = ? ORDER BY registered_at DESC LIMIT 1`,
      [req.params.shopId, today, req.params.ref.trim().toUpperCase()]
    );
    if (!token) return res.status(404).json({ error: 'No token found today.' });
    return res.json(token);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const db = await getDb();
    const user = await db.get('SELECT * FROM users WHERE username = ? AND is_active = 1', [username.trim()]);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const permissions = parsePermissions(user.permissions_json, user.role);
    const token = jwt.sign(
      { id: user.id, role: user.role, shopId: user.assigned_shop_id, name: user.full_name, permissions },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );
    return res.json({
      token,
      user: { id: user.id, role: user.role, shopId: user.assigned_shop_id, name: user.full_name, permissions }
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/staff/shops/:shopId/tokens/lookup/:ref', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  if (req.user.role === 'OPERATOR' && req.user.shopId !== req.params.shopId) {
    return res.status(403).json({ error: 'Not assigned to this shop' });
  }

  const cleanRef = req.params.ref.trim().toUpperCase();
  if (cleanRef.length < 3) {
    return res.status(400).json({ error: 'Reference must be at least 3 characters.' });
  }

  const db = await getDb();
  const caller = await db.get(
    'SELECT role, permissions_json, is_active FROM users WHERE id = ?',
    [req.user.id]
  );
  if (!caller || caller.is_active !== 1) {
    return res.status(403).json({ error: 'Account access has been suspended.' });
  }

  const callerPerms = parsePermissions(caller.permissions_json, caller.role);
  const canViewPii = callerPerms.includes('view_customer_details');
  const formatToken = (tok) =>
    canViewPii
      ? tok
      : { ...tok, customer_name: 'Protected', customer_ref: maskCustomerRef(tok.customer_ref) };

  const metrics = await getQueueMetrics(req.params.shopId);
  const liveMatch = [...metrics.serving, ...metrics.waiting].find(
    (t) => t.customer_ref === cleanRef || t.token_number === cleanRef
  );
  if (liveMatch) {
    return res.json({
      token: formatToken(liveMatch),
      currentServing: metrics.serving[0]?.token_number || null
    });
  }

  const pastToken = await db.get(
    `SELECT * FROM tokens
     WHERE shop_id = ? AND (UPPER(customer_ref) = ? OR UPPER(token_number) = ?)
     ORDER BY registered_at DESC LIMIT 1`,
    [req.params.shopId, cleanRef, cleanRef]
  );

  if (!pastToken) {
    return res.status(404).json({ error: 'No token found for that reference or token number in this shop.' });
  }

  return res.json({
    token: formatToken({ ...pastToken, peopleAhead: 0, estimatedWaitMins: 0, turnAlert: pastToken.status }),
    currentServing: metrics.serving[0]?.token_number || null
  });
});

app.post('/api/operator/shops/:shopId/walkin', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  try {
    const { customerRef, customerName } = req.body;
    const ref = customerRef?.trim() || `WALKIN-${Date.now().toString().slice(-4)}`;
    const result = await issueToken({
      shopId: req.params.shopId,
      customerRef: ref,
      customerName: customerName || 'Walk-in Citizen',
      source: 'WALK_IN'
    });
    await broadcastShopUpdate(req.params.shopId);
    return res.status(201).json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/operator/shops/:shopId/call-next', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  try {
    const next = await callNextCustomer(req.params.shopId, req.user.id);
    await broadcastShopUpdate(req.params.shopId);
    return res.json({ called: next });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/operator/shops/:shopId/tokens/:tokenId', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  try {
    const { action } = req.body;
    await updateTokenStatus(req.params.tokenId, req.params.shopId, action, req.user.id);
    await broadcastShopUpdate(req.params.shopId);
    return res.json({ success: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/operator/shops/:shopId/controls', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  const db = await getDb();
  const { is_open, accepting_tokens, is_paused, pause_reason, physical_headcount_reported } = req.body;

  if (typeof physical_headcount_reported === 'number') {
    await db.run(
      'UPDATE shops SET physical_headcount_reported = ?, last_headcount_at = ? WHERE id = ?',
      [physical_headcount_reported, new Date().toISOString(), req.params.shopId]
    );
  }
  if (typeof is_paused === 'boolean') {
    await db.run(
      'UPDATE shops SET is_paused = ?, pause_reason = ? WHERE id = ?',
      [is_paused ? 1 : 0, pause_reason || null, req.params.shopId]
    );
  }
  if (typeof accepting_tokens === 'boolean') {
    await db.run('UPDATE shops SET accepting_tokens = ? WHERE id = ?', [accepting_tokens ? 1 : 0, req.params.shopId]);
  }
  if (typeof is_open === 'boolean') {
    await db.run('UPDATE shops SET is_open = ? WHERE id = ?', [is_open ? 1 : 0, req.params.shopId]);
  }

  await broadcastShopUpdate(req.params.shopId);
  return res.json({ success: true });
});

app.get('/api/admin/overview', authenticate, requireRole('ADMIN'), async (req, res) => {
  const db = await getDb();
  const shops = await db.all('SELECT * FROM shops');
  const users = await db.all('SELECT id, username, full_name, role, assigned_shop_id, is_active FROM users');
  const logs = await db.all('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50');
  return res.json({ shops, users, logs });
});

app.post('/api/admin/shops', authenticate, requireRole('ADMIN', 'OPERATOR'), async (req, res) => {
  try {
    const db = await getDb();
    const { code, name, name_kn, category, address, counter_count } = req.body;
    const selectedCategory = (category || 'RATION_SHOP').trim().toUpperCase();
    const prefix = CATEGORY_PREFIXES[selectedCategory];
    const formatRegex = buildCategoryCodeRegex(selectedCategory);
    const cleanCode = (code || '').trim().toUpperCase();

    if (!formatRegex || !formatRegex.test(cleanCode)) {
      return res.status(400).json({
        errorCode: 'INVALID_FORMAT',
        error: `Invalid code format for ${selectedCategory}. Use ${prefix || 'PREFIX'}-BRANCH-NUMBER (e.g., ${prefix || 'FPS'}-RMG-02).`
      });
    }

    const existingShop = await db.get(
      'SELECT id FROM shops WHERE UPPER(code) = ?',
      [cleanCode]
    );
    if (existingShop) {
      return res.status(409).json({
        errorCode: 'DUPLICATE_CODE',
        error: `Shop code ${cleanCode} already exists. Please enter a unique code.`
      });
    }

    const id = `shop-${uuidv4().slice(0, 8)}`;
    await db.run(
      `INSERT INTO shops (id, code, name, name_kn, category, address, counter_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, cleanCode, name, name_kn || name, selectedCategory, address, counter_count || 1]
    );
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), id, req.user.id, 'SHOP_CREATED', `Created shop ${cleanCode} (${selectedCategory})`]
    );
    return res.status(201).json({ id, code: cleanCode, category: selectedCategory });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        errorCode: 'DUPLICATE_CODE',
        error: 'This shop code already exists. Please enter a unique code.'
      });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/users', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const db = await getDb();
    const { username, password, full_name, role, assigned_shop_id } = req.body;
    const hash = await bcrypt.hash(password, 10);
    const id = uuidv4();
    await db.run(
      `INSERT INTO users (id, username, password_hash, full_name, role, assigned_shop_id) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, username, hash, full_name, role, assigned_shop_id || null]
    );
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), assigned_shop_id || null, req.user.id, 'USER_CREATED', `Created ${role}: ${username}`]
    );
    return res.status(201).json({ id });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/users/:userId', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const db = await getDb();
    const { userId } = req.params;
    const existing = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!existing) {
      return res.status(404).json({ error: 'Staff account not found.' });
    }

    const cleanUsername = (req.body.username ?? existing.username).trim();
    const cleanFullName = (req.body.full_name ?? existing.full_name).trim();
    const nextRole = (req.body.role || existing.role).trim().toUpperCase();
    const nextShopId = nextRole === 'ADMIN' ? null : (req.body.assigned_shop_id || null);
    const newPassword = (req.body.password || '').trim();

    if (!cleanUsername || !cleanFullName) {
      return res.status(400).json({ error: 'Full name and username are required.' });
    }
    if (!['OPERATOR', 'ADMIN'].includes(nextRole)) {
      return res.status(400).json({ error: 'Role must be OPERATOR or ADMIN.' });
    }

    const duplicate = await db.get(
      'SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?',
      [cleanUsername, userId]
    );
    if (duplicate) {
      return res.status(409).json({ error: `Username ${cleanUsername} already exists.` });
    }

    if (newPassword) {
      const hash = await bcrypt.hash(newPassword, 10);
      await db.run(
        `UPDATE users SET username = ?, password_hash = ?, full_name = ?, role = ?, assigned_shop_id = ? WHERE id = ?`,
        [cleanUsername, hash, cleanFullName, nextRole, nextShopId, userId]
      );
    } else {
      await db.run(
        `UPDATE users SET username = ?, full_name = ?, role = ?, assigned_shop_id = ? WHERE id = ?`,
        [cleanUsername, cleanFullName, nextRole, nextShopId, userId]
      );
    }

    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), nextShopId, req.user.id, 'USER_UPDATED', `Updated ${nextRole}: ${cleanUsername}`]
    );

    return res.json({ id: userId, username: cleanUsername, full_name: cleanFullName, role: nextRole });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'Username already exists.' });
    }
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/users/:userId', authenticate, requireRole('ADMIN'), async (req, res) => {
  try {
    const db = await getDb();
    const { userId } = req.params;

    if (userId === req.user.id) {
      return res.status(400).json({ error: 'You cannot delete the currently signed-in admin account.' });
    }

    const existing = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!existing) {
      return res.status(404).json({ error: 'Staff account not found.' });
    }

    await db.run('DELETE FROM users WHERE id = ?', [userId]);
    await db.run(
      'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), existing.assigned_shop_id || null, req.user.id, 'USER_DELETED', `Deleted ${existing.role}: ${existing.username}`]
    );

    return res.json({ deleted: true, id: userId, username: existing.username });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

async function ensureOperatorRuleColumns() {
  const db = await getDb();
  const cols = await db.all('PRAGMA table_info(shops)');
  const names = cols.map((c) => c.name);
  if (!names.includes('service_hours')) {
    await db.exec(`ALTER TABLE shops ADD COLUMN service_hours TEXT DEFAULT '08:00-13:00, 16:00-20:00';`);
  }
  if (!names.includes('max_daily_tokens')) {
    await db.exec(`ALTER TABLE shops ADD COLUMN max_daily_tokens INTEGER DEFAULT 200;`);
  }
}
ensureOperatorRuleColumns().catch((err) => console.error('Column check failed:', err.message));

app.patch('/api/operator/shops/:shopId/rules', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  if (req.user.role === 'OPERATOR' && req.user.shopId !== req.params.shopId) {
    return res.status(403).json({ error: 'Not assigned to this shop' });
  }
  const db = await getDb();
  const existing = await db.get('SELECT * FROM shops WHERE id = ?', [req.params.shopId]);
  if (!existing) return res.status(404).json({ error: 'Shop not found' });

  const serviceHours = String(req.body.service_hours ?? existing.service_hours ?? '08:00-13:00, 16:00-20:00').trim();
  const counterCount = Math.min(20, Math.max(1, Number(req.body.counter_count ?? existing.counter_count ?? 1)));
  const deadlineMins = Math.min(180, Math.max(5, Number(req.body.remote_arrival_deadline_mins ?? existing.remote_arrival_deadline_mins ?? 20)));
  const maxDaily = Math.min(2000, Math.max(10, Number(req.body.max_daily_tokens ?? existing.max_daily_tokens ?? 200)));

  await db.run(
    `UPDATE shops
     SET service_hours = ?, counter_count = ?, remote_arrival_deadline_mins = ?, max_daily_tokens = ?
     WHERE id = ?`,
    [serviceHours, counterCount, deadlineMins, maxDaily, req.params.shopId]
  );

  await db.run(
    'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
    [uuidv4(), req.params.shopId, req.user.id, 'RULES_UPDATED', `Hours: ${serviceHours}, Counters: ${counterCount}, Deadline: ${deadlineMins}m, Cap: ${maxDaily}`]
  );

  await broadcastShopUpdate(req.params.shopId);
  return res.json({ success: true });
});

app.post('/api/operator/shops/:shopId/exceptions', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  if (req.user.role === 'OPERATOR' && req.user.shopId !== req.params.shopId) {
    return res.status(403).json({ error: 'Not assigned to this shop' });
  }
  const db = await getDb();
  const tokenRef = String(req.body.token_ref || '').trim().toUpperCase();
  const exceptionType = String(req.body.exception_type || 'EXCEPTIONAL_CASE').trim().toUpperCase();
  const note = String(req.body.note || '').trim();

  if (!note) {
    return res.status(400).json({ error: 'Enter a short reason for this exception or break.' });
  }

  let affectedToken = null;
  if (tokenRef) {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });
    affectedToken = await db.get(
      `SELECT * FROM tokens
       WHERE shop_id = ? AND queue_date = ? AND (UPPER(token_number) = ? OR UPPER(customer_ref) = ?)
       ORDER BY registered_at DESC LIMIT 1`,
      [req.params.shopId, today, tokenRef, tokenRef]
    );

    if (affectedToken && ['CANCELLED', 'NO_SHOW'].includes(exceptionType)) {
      await updateTokenStatus(affectedToken.id, req.params.shopId, exceptionType, req.user.id);
    } else if (affectedToken && exceptionType === 'REQUEUE') {
      await db.run(
        `UPDATE tokens SET status = 'WAITING', is_physically_present = 1, arrived_at = ? WHERE id = ?`,
        [new Date().toISOString(), affectedToken.id]
      );
    }
  }

  await db.run(
    'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
    [
      uuidv4(),
      req.params.shopId,
      req.user.id,
      exceptionType,
      `${affectedToken ? `${affectedToken.token_number}: ` : ''}${note}`
    ]
  );

  await broadcastShopUpdate(req.params.shopId);
  return res.status(201).json({ success: true, token: affectedToken?.token_number || null });
});

app.get('/api/operator/shops/:shopId/reports', authenticate, requireRole('OPERATOR', 'ADMIN'), async (req, res) => {
  if (req.user.role === 'OPERATOR' && req.user.shopId !== req.params.shopId) {
    return res.status(403).json({ error: 'Not assigned to this shop' });
  }
  const db = await getDb();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });

  const dailySummary = await db.get(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN status = 'WAITING' THEN 1 ELSE 0 END) AS waiting,
       SUM(CASE WHEN status = 'SERVING' THEN 1 ELSE 0 END) AS serving,
       SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN status = 'NO_SHOW' THEN 1 ELSE 0 END) AS no_show,
       SUM(CASE WHEN source = 'WALK_IN' THEN 1 ELSE 0 END) AS walk_ins,
       SUM(CASE WHEN source = 'REMOTE' THEN 1 ELSE 0 END) AS remote,
       ROUND(AVG(CASE WHEN status = 'COMPLETED' THEN service_duration_secs END) / 60.0, 1) AS avg_mins
     FROM tokens
     WHERE shop_id = ? AND queue_date = ?`,
    [req.params.shopId, today]
  );

  const history = await db.all(
    `SELECT
       queue_date,
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN status = 'NO_SHOW' THEN 1 ELSE 0 END) AS no_show,
       ROUND(AVG(CASE WHEN status = 'COMPLETED' THEN service_duration_secs END) / 60.0, 1) AS avg_mins
     FROM tokens
     WHERE shop_id = ?
     GROUP BY queue_date
     ORDER BY queue_date DESC
     LIMIT 30`,
    [req.params.shopId]
  );

  const exceptions = await db.all(
    `SELECT id, action, details, created_at
     FROM audit_logs
     WHERE shop_id = ? AND action IN ('STATUS_CANCELLED', 'STATUS_NO_SHOW', 'CANCELLED', 'NO_SHOW', 'REQUEUE', 'EXCEPTIONAL_CASE', 'RULES_UPDATED')
     ORDER BY created_at DESC
     LIMIT 25`,
    [req.params.shopId]
  );

  return res.json({ today, dailySummary, history, exceptions });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`Silent Queue API running on http://localhost:${PORT}`));
