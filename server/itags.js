const fs = require('fs/promises');
const path = require('path');
const { buildSessions } = require('./geo');
const {
  CAR_CLOCK_AHEAD_MS,
  isInCarLabel,
  rejectCrowdSpikes,
  alignWithCar,
  composeInCarSessions,
} = require('./inCar');

const ITAG_GAP_MS = 24 * 60 * 60 * 1000;
const SAMPLE_SECONDS = 60;
const POINT_CAP = 80000;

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

function displayName(tag, names) {
  const tail = String(tag.id || '').split('-').pop() || '';
  const key = tail.slice(0, 8).toUpperCase();
  return names?.[key] || tag.name || key || 'AirTag';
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
    const label = displayName(tag, store.names);
    trackers.push({
      id: `itag:${id}`,
      imei: null,
      label,
      kind: 'itag',
      updated_at: last?.gps_time || null,
      last_seen: last?.gps_time || null,
      lat: last?.lat ?? null,
      lng: last?.lng ?? null,
      last_type: 'tracker',
      last_speed: 0,
      last_angle: 0,
      battery: last?.battery || tag.battery || null,
      with_car: isInCarLabel(label),
    });
  }
  trackers.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  const riding = trackers.find((tracker) => tracker.with_car);
  if (riding) {
    try {
      const latest = await carLatestRow();
      if (latest) {
        riding.lat = latest.lat;
        riding.lng = latest.lng;
        riding.updated_at = latest.gps_time;
        riding.last_seen = latest.gps_time;
        riding.last_type = latest.type;
        riding.last_speed = latest.speed;
        riding.last_angle = latest.angle;
      }
    } catch (err) {
      console.error('in-car position error', err);
    }
  }
  return trackers;
}

function inWindow(point, from, to) {
  if (from && point.id < Date.parse(from)) return false;
  if (to && point.id > Date.parse(to)) return false;
  return true;
}

function itagSessionOptions() {
  return {
    gapMs: ITAG_GAP_MS,
    allowShort: true,
    stepKm: 0.05,
    keepEnd: true,
  };
}

function stripSession(session) {
  const { count_end: _countEnd, ...rest } = session;
  return rest;
}

function shiftCarRow(row, battery) {
  const stored = new Date(row.gps_time).getTime();
  const real = stored - CAR_CLOCK_AHEAD_MS;
  return {
    id: real,
    gps_time: new Date(real).toISOString(),
    lat: Number(row.lat),
    lng: Number(row.lng),
    type: row.type || 'tracker',
    speed: Number(row.speed) || 0,
    angle: Number(row.angle) || 0,
    battery: battery || null,
    with_car: true,
  };
}

async function carTrackerId() {
  const { query } = require('./db');
  const { rows } = await query(`
    SELECT t.id
    FROM tracker t
    JOIN LATERAL (
      SELECT gps_time
      FROM car
      WHERE tracker_id = t.id AND coords IS NOT NULL
      ORDER BY gps_time DESC
      LIMIT 1
    ) c ON true
    ORDER BY c.gps_time DESC
    LIMIT 1
  `);
  return rows[0]?.id ?? null;
}

async function carLatestRow() {
  const trackerId = await carTrackerId();
  if (trackerId == null) return null;
  const { query } = require('./db');
  const { rows } = await query(`
    SELECT gps_time, type, speed, angle,
           ST_Y(coords) AS lat, ST_X(coords) AS lng
    FROM car
    WHERE tracker_id = $1 AND coords IS NOT NULL
    ORDER BY gps_time DESC
    LIMIT 1
  `, [trackerId]);
  return rows[0] ? shiftCarRow(rows[0]) : null;
}

async function carPath(from, to) {
  const trackerId = await carTrackerId();
  if (trackerId == null) return { points: [], truncated: false };
  const { query } = require('./db');
  const params = [trackerId, ['move', 'tracker']];
  const conditions = ['tracker_id = $1', 'coords IS NOT NULL', 'type = ANY($2)'];
  if (from) {
    params.push(new Date(Date.parse(from) + CAR_CLOCK_AHEAD_MS).toISOString());
    conditions.push(`gps_time >= $${params.length}`);
  }
  if (to) {
    params.push(new Date(Date.parse(to) + CAR_CLOCK_AHEAD_MS).toISOString());
    conditions.push(`gps_time <= $${params.length}`);
  }
  const { rows } = await query(`
    SELECT id, gps_time, type, speed, angle, lat, lng
    FROM (
      SELECT id, gps_time, type, speed, angle, lat, lng
      FROM (
        SELECT DISTINCT ON (bucket)
          id, gps_time, type, speed, angle,
          ST_Y(coords) AS lat, ST_X(coords) AS lng, bucket
        FROM (
          SELECT id, gps_time, type, speed, angle, coords,
                 to_timestamp(floor(extract(epoch FROM gps_time) / ${SAMPLE_SECONDS}) * ${SAMPLE_SECONDS}) AS bucket
          FROM car
          WHERE ${conditions.join(' AND ')}
        ) sampled
        ORDER BY bucket, gps_time
      ) thinned
      ORDER BY gps_time DESC
      LIMIT ${POINT_CAP}
    ) recent
    ORDER BY gps_time ASC
  `, params);
  return {
    points: rows.map((row) => shiftCarRow(row)),
    truncated: rows.length >= POINT_CAP,
  };
}

async function trackerLabel(trackerId) {
  const store = await loadStore();
  if (!store) return '';
  const id = tagIdOf(trackerId);
  const tag = store.tags.find((item) => item.id === id) || { id, name: id };
  return displayName(tag, store.names);
}

async function sessions(trackerId, from, to) {
  const points = await pointsForTracker(trackerId);
  const rows = rejectCrowdSpikes(points.filter((point) => inWindow(point, from, to)));
  const battery = [...points].reverse().find((point) => point.battery)?.battery || null;
  if (!(await trackerLabel(trackerId).then(isInCarLabel))) {
    return {
      sessions: buildSessions(rows, itagSessionOptions()).map(stripSession),
      latest: points[points.length - 1] || null,
      truncated: false,
    };
  }

  const car = await carPath(from, to);
  const latestCar = await carLatestRow();
  const aligned = alignWithCar(rows, car.points);
  return {
    sessions: composeInCarSessions(aligned, car.points),
    latest: latestCar ? { ...latestCar, battery } : (aligned[aligned.length - 1] || points[points.length - 1] || null),
    truncated: car.truncated,
    in_car: true,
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

async function poll(trackerId, sinceId) {
  if (await trackerLabel(trackerId).then(isInCarLabel)) {
    const latest = await carLatestRow();
    const battery = (await pointsForTracker(trackerId)).reverse().find((point) => point.battery)?.battery || null;
    const row = latest ? { ...latest, battery } : null;
    const cursor = row?.id || 0;
    if (!sinceId) return { cursor, rows: [] };
    if (row && row.id > Number(sinceId)) return { cursor: row.id, rows: [row] };
    return { cursor: Number(sinceId) || cursor, rows: [] };
  }
  const points = await pointsForTracker(trackerId);
  const maxId = points.length ? points[points.length - 1].id : 0;
  if (!sinceId) return { cursor: maxId, rows: [] };
  const rows = points.filter((point) => point.id > sinceId).slice(0, 100);
  return { cursor: rows.length ? rows[rows.length - 1].id : sinceId, rows };
}

module.exports = {
  ITAG_GAP_MS,
  isItagId,
  displayName,
  pointsFor,
  listTrackers,
  sessions,
  range,
  poll,
};
