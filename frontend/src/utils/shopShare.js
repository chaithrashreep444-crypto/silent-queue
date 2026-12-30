import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';

function isLocalHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.includes(':')) return h === '::' || h === '::1' || /^(fc|fd|fe80|::ffff:)/.test(h);
  return /^(127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
}

function buildShareLink(shopId) {
  const production = process.env.NODE_ENV === 'production';
  const configured = (process.env.PUBLIC_APP_URL || '').trim();
  if (production && !configured) return { error: 'PUBLIC_APP_URL is not set on the server.' };
  let base;
  try {
    base = new URL(configured || process.env.CLIENT_URL || 'http://localhost:5173');
  } catch {
    return { error: 'PUBLIC_APP_URL is not a valid URL.' };
  }
  if (!['http:', 'https:'].includes(base.protocol)) return { error: 'PUBLIC_APP_URL must start with http:// or https://.' };
  const local = isLocalHost(base.hostname);
  if (production && local) return { error: 'PUBLIC_APP_URL points to a local or private address.' };
  const url = `${base.origin}${base.pathname.replace(/\/+$/, '')}/shop/${encodeURIComponent(shopId)}`;
  return { url, warning: local ? 'This is a local development link. Do not print it for the public.' : null };
}

async function ensureColumn() {
  const db = await getDb();
  const cols = await db.all('PRAGMA table_info(shops)');
  if (cols.length && !cols.some((c) => c.name === 'allow_remote_registration')) {
    await db.exec('ALTER TABLE shops ADD COLUMN allow_remote_registration INTEGER NOT NULL DEFAULT 1');
  }
}

function assignedOnly(req, res, next) {
  if (req.user.role === 'OPERATOR' && req.user.shopId !== req.params.shopId) {
    return res.status(403).json({ error: 'Not assigned to this shop' });
  }
  next();
}

export function createShopShareRouter(broadcastShopUpdate) {
  ensureColumn().catch((err) => console.error('Column check failed:', err.message));
  const router = Router();
  const guard = [authenticate, requireRole('OPERATOR', 'ADMIN'), assignedOnly];

  router.get('/api/operator/shops/:shopId/share-link', ...guard, async (req, res) => {
    try {
      const db = await getDb();
      const shop = await db.get('SELECT id, allow_remote_registration FROM shops WHERE id = ?', [req.params.shopId]);
      if (!shop) return res.status(404).json({ error: 'Shop not found' });
      const link = buildShareLink(shop.id);
      return res.json({
        url: link.url || null,
        warning: link.warning || null,
        blocked: link.error || null,
        allowRemote: shop.allow_remote_registration !== 0
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.patch('/api/operator/shops/:shopId/remote-registration', ...guard, async (req, res) => {
    try {
      const { allow } = req.body;
      if (typeof allow !== 'boolean') return res.status(400).json({ error: 'allow must be true or false' });
      const db = await getDb();
      const result = await db.run('UPDATE shops SET allow_remote_registration = ? WHERE id = ?', [allow ? 1 : 0, req.params.shopId]);
      if (!result.changes) return res.status(404).json({ error: 'Shop not found' });
      await db.run(
        'INSERT INTO audit_logs (id, shop_id, actor_id, action, details) VALUES (?, ?, ?, ?, ?)',
        [uuidv4(), req.params.shopId, req.user.id, 'RULES_UPDATED', `Remote registration ${allow ? 'enabled' : 'disabled'}`]
      );
      await broadcastShopUpdate(req.params.shopId);
      return res.json({ success: true, allowRemote: allow });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });
  return router;
}
