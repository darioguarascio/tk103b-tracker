const fs = require('fs/promises');
const path = require('path');
const { buildSessions } = require('./geo');

function dataDir() {
  return process.env.NIU_DIR || '';
}

function isNiuId(id) {
  return String(id || '').startsWith('niu:');
}

function snOf(trackerId) {
  return String(trackerId).slice('niu:'.length);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function finite(value, limit) {
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function pointFrom(entry) {
  const ms = Date.parse(entry?.gpsTime || entry?.recordedAt);
  const lat = finite(entry?.lat ?? entry?.latitude, 90);
  const lng = finite(entry?.lng ?? entry?.longitude, 180);
  if (!Number.isFinite(ms) || lat == null || lng == null) return null;
  const speed = Number(entry.speed);
  const battery = Number(entry.battery);
  return {
    id: ms,
    gps_time: new Date(ms).toISOString(),
    lat,
    lng,
    type: Number.isFinite(speed) && speed >= 4 ? 'move' : 'tracker',
    speed: Number.isFinite(speed) ? speed : 0,
    angle: 0,
    battery: Number.isFinite(battery) ? battery : null,
  };
}

function pushPoint(points, seen, entry) {
  const point = pointFrom(entry);
  if (!point || seen.has(point.id)) return;
  seen.add(point.id);
  points.push(point);
}

function pointsFor(scooter, historyScooter) {
  const points = [];
  const seen = new Set();
  for (const entry of historyScooter?.entries || []) pushPoint(points, seen, entry);
  if (scooter?.gpsTime) {
    pushPoint(points, seen, {
      gpsTime: scooter.gpsTime,
      lat: scooter.lat,
      lng: scooter.lng,
      speed: scooter.speed,
      battery: scooter.battery,
    });
  }
  points.sort((a, b) => a.id - b.id);
  return points;
}

async function loadStore() {
  const dir = dataDir();
  if (!dir) return null;
  const [cache, history] = await Promise.all([
    readJson(path.join(dir, 'niu.cache.json')),
    readJson(path.join(dir, 'niu.history.json')),
  ]);
  return {
    scooters: cache?.scooters || [],
    history: history?.scooters || {},
  };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function trackerFrom(scooter, points) {
  const last = points[points.length - 1] || null;
  const battery = Number.isFinite(Number(scooter.battery))
    ? Number(scooter.battery)
    : (last?.battery ?? null);
  const ride = scooter.lastRide && typeof scooter.lastRide === 'object' ? scooter.lastRide : null;
  return {
    id: `niu:${scooter.sn}`,
    imei: null,
    label: scooter.name || scooter.sn,
    icon: '🛵',
    model: scooter.model || 'NIU',
    kind: 'niu',
    updated_at: last?.gps_time || null,
    last_seen: last?.gps_time || null,
    lat: last?.lat ?? null,
    lng: last?.lng ?? null,
    last_type: last?.type || 'tracker',
    last_speed: last?.speed ?? 0,
    last_angle: 0,
    battery,
    estimated_km: num(scooter.estimatedMileage),
    odometer_km: num(scooter.odometerKm),
    battery_health: num(scooter.batteryHealth),
    temperature: num(scooter.temperature),
    charging: Boolean(scooter.charging),
    locked: Boolean(scooter.locked),
    last_ride: ride,
  };
}

async function listTrackers() {
  const store = await loadStore();
  if (!store) return [];
  const sns = new Set([
    ...store.scooters.map((scooter) => scooter.sn).filter(Boolean),
    ...Object.keys(store.history),
  ]);
  const trackers = [];
  for (const sn of sns) {
    const scooter = store.scooters.find((item) => item.sn === sn) || { sn, name: sn };
    trackers.push(trackerFrom(scooter, pointsFor(scooter, store.history[sn])));
  }
  trackers.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  return trackers;
}

async function pointsForTracker(trackerId) {
  const store = await loadStore();
  if (!store) return [];
  const sn = snOf(trackerId);
  const scooter = store.scooters.find((item) => item.sn === sn) || null;
  return pointsFor(scooter, store.history[sn]);
}

function inWindow(point, from, to) {
  if (from && point.id < Date.parse(from)) return false;
  if (to && point.id > Date.parse(to)) return false;
  return true;
}

function ridePoint(ms, lat, lng, speed) {
  const latN = finite(lat, 90);
  const lngN = finite(lng, 180);
  if (!Number.isFinite(ms) || latN == null || lngN == null) return null;
  return {
    id: ms,
    gps_time: new Date(ms).toISOString(),
    lat: latN,
    lng: lngN,
    speed: Number.isFinite(speed) ? speed : 0,
    angle: 0,
    type: 'move',
  };
}

function rideSession(ride) {
  const startMs = Date.parse(ride?.start);
  const endMs = Date.parse(ride?.end);
  const speed = num(ride?.avgKmh) || 0;
  const start = ridePoint(startMs, ride?.startLat, ride?.startLng, speed);
  const end = ridePoint(endMs, ride?.endLat, ride?.endLng, speed);
  if (!start || !end) return null;
  const meters = num(ride.distanceM);
  return {
    id: `ride-${startMs}`,
    start: start.gps_time,
    end: end.gps_time,
    last_move: end.gps_time,
    distance_km: meters == null ? 0 : Math.round(meters / 100) / 10,
    duration_s: num(ride.durationS) || Math.max(0, Math.round((endMs - startMs) / 1000)),
    point_count: 2,
    count_end: end.gps_time,
    points: [start, end],
  };
}

function nearBattery(points, ms) {
  let best = null;
  let bestDt = 3 * 60 * 1000;
  for (const point of points || []) {
    const battery = Number(point.battery);
    if (!Number.isFinite(battery)) continue;
    const dt = Math.abs(point.id - ms);
    if (dt <= bestDt) {
      bestDt = dt;
      best = battery;
    }
  }
  return best;
}

function stampRideBattery(session, points) {
  const startMs = Date.parse(session.start);
  const endMs = Date.parse(session.end);
  const start = nearBattery(points, startMs);
  const end = nearBattery(points, endMs);
  const [first, last] = session.points;
  const stamped = [
    start == null ? first : { ...first, battery: start },
    end == null ? last : { ...last, battery: end },
  ];
  const inside = [];
  for (const point of points || []) {
    const battery = Number(point.battery);
    if (!Number.isFinite(battery) || point.id < startMs || point.id > endMs) continue;
    inside.push({ gps_time: point.gps_time, battery });
  }
  const series = inside.length >= 2
    ? inside
    : stamped
      .filter((point) => Number.isFinite(Number(point.battery)))
      .map((point) => ({ gps_time: point.gps_time, battery: Number(point.battery) }));
  return {
    ...session,
    points: stamped,
    ...(series.length ? { batteries: series } : {}),
  };
}

function overlapsRide(points, ride) {
  const start = Date.parse(ride?.start);
  const end = Date.parse(ride?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  const inside = points.filter((point) => point.id >= start && point.id <= end);
  return inside.length > 2;
}

async function scooterOf(trackerId) {
  const store = await loadStore();
  if (!store) return null;
  const sn = snOf(trackerId);
  return store.scooters.find((item) => item.sn === sn) || null;
}

async function sessions(trackerId, from, to) {
  const points = await pointsForTracker(trackerId);
  const rows = points.filter((point) => inWindow(point, from, to));
  const scooter = await scooterOf(trackerId);
  const rides = (scooter?.rides || [])
    .filter((ride) => !overlapsRide(points, ride))
    .map(rideSession)
    .filter(Boolean)
    .map((session) => stampRideBattery(session, points))
    .filter((session) => {
      const start = Date.parse(session.start);
      const end = Date.parse(session.end);
      if (from && end < Date.parse(from)) return false;
      if (to && start > Date.parse(to)) return false;
      return true;
    });
  const sessions = [...buildSessions(rows, { stepKm: 0.05, keepEnd: true }), ...rides]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return {
    sessions,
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

async function poll(trackerId, sinceId) {
  const points = await pointsForTracker(trackerId);
  const maxId = points.length ? points[points.length - 1].id : 0;
  if (!sinceId) return { cursor: maxId, rows: [] };
  const rows = points.filter((point) => point.id > sinceId).slice(0, 100);
  return { cursor: rows.length ? rows[rows.length - 1].id : sinceId, rows };
}

module.exports = {
  isNiuId,
  listTrackers,
  sessions,
  range,
  poll,
  pointsFor,
};
