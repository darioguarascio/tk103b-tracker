const fs = require('fs/promises');
const path = require('path');
const { buildItagSessions, buildRawItagSession } = require('./inCar');

const ITAG_GAP_MS = 24 * 60 * 60 * 1000;

function dataDir() {
  return process.env.AIRTAGS_DIR || '';
}

function isItagId(id) {
  return String(id || '').startsWith('itag:');
}

function tagIdOf(trackerId) {
  return String(trackerId).slice('itag:'.length);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function tagCode(id) {
  const tail = String(id || '').split('-').pop() || '';
  return tail.slice(0, 8).toUpperCase();
}

function deviceLabel(model) {
  if (String(model || '').startsWith('iPod')) return 'iPod touch';
  return 'AirTag';
}

function nameRecord(names, code) {
  const value = names?.[code];
  if (typeof value === 'string') return { name: value, icon: '' };
  if (value && typeof value === 'object') {
    return {
      name: typeof value.name === 'string' ? value.name.trim() : '',
      icon: typeof value.icon === 'string' ? value.icon.trim() : '',
    };
  }
  return { name: '', icon: '' };
}

function displayName(tag, names) {
  const code = tagCode(tag.id);
  const named = nameRecord(names, code).name;
  if (named) return named;
  if (code) return `${deviceLabel(tag.model)} ${code}`;
  return tag.name || 'AirTag';
}

function pointAt(ms, lat, lng, battery) {
  return {
    id: ms,
    gps_time: new Date(ms).toISOString(),
    lat: Number(lat),
    lng: Number(lng),
    type: 'tracker',
    speed: 0,
    angle: 0,
    battery: battery || null,
  };
}

function pointsFor(tag, historyTag) {
  const points = [];
  const seen = new Map();
  const push = (ms, lat, lng, battery) => {
    if (!Number.isFinite(ms) || lat == null || lng == null) return;
    const latN = Number(lat);
    const lngN = Number(lng);
    if (!Number.isFinite(latN) || !Number.isFinite(lngN)) return;
    const existing = seen.get(ms);
    if (existing) {
      if (battery && !existing.battery) existing.battery = battery;
      return;
    }
    const point = pointAt(ms, latN, lngN, battery);
    seen.set(ms, point);
    points.push(point);
  };
  for (const entry of historyTag?.entries || []) {
    push(Date.parse(entry.recordedAt), entry.latitude, entry.longitude, entry.battery);
  }
  if (tag) push(Date.parse(tag.lastUpdate), tag.latitude, tag.longitude, tag.battery);
  points.sort((a, b) => a.id - b.id);
  return points;
}

async function loadStore() {
  const dir = dataDir();
  if (!dir) return null;
  const [cache, history, names] = await Promise.all([
    readJson(path.join(dir, 'airtags.cache.json')),
    readJson(path.join(dir, 'airtags.history.json')),
    readJson(path.join(dir, 'airtags.names.json')),
  ]);
  return {
    tags: cache?.tags || [],
    history: history?.tags || {},
    names: names || {},
  };
}

async function pointsForTracker(trackerId) {
  const store = await loadStore();
  if (!store) return [];
  const id = tagIdOf(trackerId);
  const tag = store.tags.find((item) => item.id === id) || null;
  return pointsFor(tag, store.history[id]);
}

async function listTrackers() {
  const store = await loadStore();
  if (!store) return [];
  const ids = new Set([
    ...store.tags.map((tag) => tag.id),
    ...Object.keys(store.history),
  ]);
  const trackers = [];
  for (const id of ids) {
    const tag = store.tags.find((item) => item.id === id) || { id, name: id };
    const points = pointsFor(tag, store.history[id]);
    const last = points[points.length - 1] || null;
    const named = nameRecord(store.names, tagCode(id));
    trackers.push({
      id: `itag:${id}`,
      imei: null,
      label: displayName(tag, store.names),
      icon: named.icon || null,
      code: tagCode(id),
      device: deviceLabel(tag.model),
      kind: 'itag',
      updated_at: last?.gps_time || null,
      last_seen: last?.gps_time || null,
      lat: last?.lat ?? null,
      lng: last?.lng ?? null,
      last_type: 'tracker',
      last_speed: 0,
      last_angle: 0,
      battery: last?.battery || tag.battery || null,
    });
  }
  trackers.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  return trackers;
}

function inWindow(point, from, to) {
  if (from && point.id < Date.parse(from)) return false;
  if (to && point.id > Date.parse(to)) return false;
  return true;
}

async function sessions(trackerId, from, to, { grouped = true } = {}) {
  const points = await pointsForTracker(trackerId);
  const rows = points.filter((point) => inWindow(point, from, to));
  return {
    sessions: grouped ? buildItagSessions(rows) : buildRawItagSession(rows),
    latest: points[points.length - 1] || null,
    truncated: false,
  };
}

async function range(trackerId) {
  const points = await pointsForTracker(trackerId);
  if (!points.length) return { min_time: null, max_time: null, total: 0 };
  return {
    min_time: points[0].gps_time,
    max_time: points[points.length - 1].gps_time,
    total: points.length,
  };
}

async function iconFor(code) {
  const store = await loadStore();
  if (!store) return null;
  return nameRecord(store.names, code).icon || null;
}

async function poll(trackerId, sinceId) {
  const points = await pointsForTracker(trackerId);
  const maxId = points.length ? points[points.length - 1].id : 0;
  if (!sinceId) return { cursor: maxId, rows: [] };
  const rows = points.filter((point) => point.id > sinceId).slice(0, 100);
  return { cursor: rows.length ? rows[rows.length - 1].id : sinceId, rows };
}

module.exports = {
  ITAG_GAP_MS,
  isItagId,
  tagCode,
  deviceLabel,
  displayName,
  nameRecord,
  iconFor,
  pointsFor,
  listTrackers,
  sessions,
  range,
  poll,
};
