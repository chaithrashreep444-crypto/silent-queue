import { getDb } from '../db/database.js';
const WINDOW = 20;
const MIN_SAMPLES = 3;
const MIN_SECS = 15;
const istDate = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });
function positiveEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function medianOf(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function computeServiceStats(rows) {
  const maxSecs = positiveEnv('MAX_SERVICE_SECS', 3600);
  let values = rows
    .map((r) => {
      const start = new Date(r.service_started_at || NaN);
      const end = new Date(r.completed_at || NaN);
      const secs = (end - start) / 1000;
      if (!Number.isFinite(secs) || secs < MIN_SECS || secs > maxSecs) return null;
      return istDate(start) === istDate(end) ? secs : null;
    })
    .filter((v) => v !== null)
    .sort((a, b) => a - b);
  if (values.length >= MIN_SAMPLES) {
    const limit = medianOf(values) * 4;
    values = values.filter((v) => v <= limit);
  }
  const sampleCount = values.length;
  const usingDefault = sampleCount < MIN_SAMPLES;
  const fallback = positiveEnv('DEFAULT_SERVICE_SECS', 240);
  const medianSecs = Math.round(usingDefault ? fallback : medianOf(values));
  const averageSecs = Math.round(usingDefault ? fallback : values.reduce((a, b) => a + b, 0) / sampleCount);
  return { medianSecs, averageSecs, sampleCount, usingDefault };
}
export async function getQueueMetrics(shopId) {
  const db = await getDb();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Calcutta' });
  const shop = await db.get('SELECT * FROM shops WHERE id = ?', [shopId]);
  if (!shop) throw new Error('SHOP_NOT_FOUND');
  const recentCompleted = await db.all(
    `SELECT service_started_at, completed_at FROM tokens
     WHERE shop_id = ? AND status = 'COMPLETED'
     ORDER BY completed_at DESC LIMIT ?`,
    [shopId, WINDOW]
  );
  const service = computeServiceStats(recentCompleted);
  const medianDurationSecs = service.medianSecs;
  const serving = await db.all(
    `SELECT * FROM tokens WHERE shop_id = ? AND queue_date = ? AND status = 'SERVING'`,
    [shopId, today]
  );
  const waiting = await db.all(
    `SELECT * FROM tokens WHERE shop_id = ? AND queue_date = ? AND status = 'WAITING'
     ORDER BY is_physically_present DESC, priority_score ASC`,
    [shopId, today]
  );
  const completedToday = await db.get(
    `SELECT COUNT(*) as count FROM tokens WHERE shop_id = ? AND queue_date = ? AND status = 'COMPLETED'`,
    [shopId, today]
  );
  const digitalPresentCount = waiting.filter((t) => t.is_physically_present === 1).length + serving.length;
  const unrecordedPhysicalCount = Math.max(0, (shop.physical_headcount_reported || 0) - digitalPresentCount);
  const counters = Math.max(1, shop.counter_count || 1);
  const effectiveQueueLength = waiting.length + serving.length + unrecordedPhysicalCount;
  const estimatedWaitMins = shop.is_paused
    ? null
    : Math.ceil(((effectiveQueueLength * medianDurationSecs) / counters) / 60);
  const enrichedWaiting = waiting.map((tok, index) => {
    const aheadCount = index + serving.length;
    const tokenWaitMins = shop.is_paused
      ? null
      : Math.ceil(((aheadCount * medianDurationSecs) / counters) / 60);
    const turnAlert = index <= 1 ? 'APPROACHING' : 'WAITING';
    return {
      ...tok,
      peopleAhead: index,
      estimatedWaitMins: tokenWaitMins,
      turnAlert
    };
  });
  const enrichedServing = serving.map((tok) => ({
    ...tok,
    peopleAhead: 0,
    estimatedWaitMins: 0,
    turnAlert: 'SERVING'
  }));
  return {
    shop,
    serving: enrichedServing,
    waiting: enrichedWaiting,
    stats: {
      totalWaiting: enrichedWaiting.length,
      completedToday: completedToday.count,
      physicallyPresentWaiting: enrichedWaiting.filter((t) => t.is_physically_present === 1).length,
      remoteNotYetArrived: enrichedWaiting.filter((t) => t.is_physically_present === 0).length,
      unrecordedPhysicalCount,
      reconciliationWarning: unrecordedPhysicalCount > 0,
      avgServiceMins: Number((medianDurationSecs / 60).toFixed(1)),
      sampleSize: service.sampleCount,
      serviceMetric: {
        type: 'median',
        medianMins: Number((service.medianSecs / 60).toFixed(1)),
        averageMins: Number((service.averageSecs / 60).toFixed(1)),
        sampleCount: service.sampleCount,
        usingDefault: service.usingDefault,
        windowSize: WINDOW
      },
      estimatedWaitMins,
      methodology: service.usingDefault
        ? `Default service time (fewer than ${MIN_SAMPLES} valid services) across ${counters} counter(s).`
        : `Rolling median of ${service.sampleCount} recent services across ${counters} counter(s).`
    }
  };
}
