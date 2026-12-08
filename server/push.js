const fs = require('fs');
const path = require('path');

const ALERT_TYPES = ['acc alarm', 'sensor alarm', 'ac alarm', 'acc on', 'acc off', 'move'];
const CLOCK_AHEAD_MS = 2 * 60 * 60 * 1000;
const TITLES = {
  'acc alarm': 'ACC alarm',
  'sensor alarm': 'Sensor alarm',
  'ac alarm': 'Power alarm',
  'acc on': 'ACC on',
  'acc off': 'ACC off',
  move: 'Movement',
};

function pushDir() {
  return process.env.PUSH_DIR || path.join(__dirname, '../.data/push');
}

function subscriptionsPath() {
  return path.join(pushDir(), 'subscriptions.json');
}

function vapidPath() {
  return path.join(pushDir(), 'vapid.json');
}

let chain = Promise.resolve();

function locked(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(() => {}, () => {});
  return run;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function loadSubscriptions() {
  const data = readJson(subscriptionsPath(), { subscriptions: [] });
  return Array.isArray(data.subscriptions) ? data.subscriptions : [];
}

function saveSubscriptions(subscriptions) {
  writeJson(subscriptionsPath(), { subscriptions });
}

function normalizeTypes(raw) {
  const types = {};
  for (const id of ALERT_TYPES) types[id] = Boolean(raw?.[id]);
  return types;
}

function validSubscription(body) {
  const sub = body?.subscription;
  const endpoint = sub?.endpoint;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || endpoint.length > 2000) return null;
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  if (p256dh.length > 200 || auth.length > 200) return null;
  return { endpoint, keys: { p256dh, auth } };
}

function payloadFor(row) {
  return {
    title: TITLES[row.type] || row.type,
    tag: `tk103b-${row.id}`,
    gpsTime: row.gps_time,
    aheadMs: CLOCK_AHEAD_MS,
    speed: row.speed,
    label: row.label || '',
    url: '/',
  };
}

async function subscribe(body, currentMaxId) {
  const parsed = validSubscription(body);
  if (!parsed) {
    const err = new Error('invalid subscription');
    err.status = 400;
    throw err;
  }
  const types = normalizeTypes(body.types);
  return locked(() => {
    const subs = loadSubscriptions();
    const existing = subs.find((item) => item.endpoint === parsed.endpoint);
    if (existing) {
      existing.keys = parsed.keys;
      existing.types = types;
    } else {
      subs.push({
        endpoint: parsed.endpoint,
        keys: parsed.keys,
        types,
        sinceId: Number(currentMaxId) || 0,
      });
    }
    saveSubscriptions(subs);
    return { ok: true };
  });
}

async function unsubscribe(endpoint) {
  if (typeof endpoint !== 'string') return { ok: true };
  return locked(() => {
    saveSubscriptions(loadSubscriptions().filter((item) => item.endpoint !== endpoint));
    return { ok: true };
  });
}

function loadVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  const existing = readJson(vapidPath(), null);
  if (existing?.publicKey && existing?.privateKey) return existing;
  const webpush = require('web-push');
  const keys = webpush.generateVAPIDKeys();
  writeJson(vapidPath(), keys);
  return keys;
}

let vapid;
let configured = false;

function publicKey() {
  vapid = vapid || loadVapid();
  return vapid.publicKey;
}

function configure() {
  if (configured) return;
  vapid = vapid || loadVapid();
  const webpush = require('web-push');
  const subject = process.env.VAPID_SUBJECT || 'https://tk103b.surl.it';
  webpush.setVapidDetails(subject, vapid.publicKey, vapid.privateKey);
  configured = true;
}

async function defaultQuery(sinceId) {
  const { query } = require('./db');
  const { rows } = await query(`
    SELECT c.id, c.type, c.speed, c.gps_time, COALESCE(t.label, t.imei, '') AS label
    FROM car c
    LEFT JOIN tracker t ON t.id = c.tracker_id
    WHERE c.id > $1
    ORDER BY c.id ASC
    LIMIT 100
  `, [sinceId]);
  return rows;
}

async function dispatchOnce(query, send) {
  return locked(async () => {
    const subs = loadSubscriptions();
    if (!subs.length) return { sent: 0 };
    const minId = Math.min(...subs.map((item) => Number(item.sinceId) || 0));
    const rows = await query(minId);
    if (!rows.length) return { sent: 0 };

    const dead = new Set();
    const cursor = new Map();
    let sent = 0;
    for (const sub of subs) {
      let seen = Number(sub.sinceId) || 0;
      for (const row of rows) {
        const id = Number(row.id);
        if (!Number.isFinite(id) || id <= seen) continue;
        if (sub.types?.[row.type]) {
          try {
            await send(sub, payloadFor(row));
            sent += 1;
          } catch (err) {
            const code = err.statusCode || err.status;
            if (code === 404 || code === 410) dead.add(sub.endpoint);
            else console.error('push send failed', code || err.message);
            break;
          }
        }
        seen = id;
      }
      cursor.set(sub.endpoint, seen);
    }

    saveSubscriptions(subs
      .filter((item) => !dead.has(item.endpoint))
      .map((item) => ({ ...item, sinceId: cursor.get(item.endpoint) ?? item.sinceId })));
    return { sent, removed: dead.size };
  });
}

function start({ query, intervalMs = 5000 } = {}) {
  try {
    configure();
  } catch (err) {
    console.error('push disabled', err.message);
    return null;
  }
  const webpush = require('web-push');
  const runQuery = query || defaultQuery;
  const send = (sub, payload) => webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys },
    JSON.stringify(payload),
  );
  const tick = () => {
    dispatchOnce(runQuery, send).catch((err) => console.error('push dispatch', err.message));
  };
  tick();
  return setInterval(tick, intervalMs);
}

module.exports = {
  ALERT_TYPES,
  payloadFor,
  subscribe,
  unsubscribe,
  publicKey,
  dispatchOnce,
  start,
  loadSubscriptions,
  normalizeTypes,
};
