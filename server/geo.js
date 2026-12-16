const EARTH_RADIUS_KM = 6371;
const MAX_IMPLIED_SPEED_KMH = 180;
const MIN_DT_MS = 5000;
const MAX_JUMP_KM_SHORT = 15;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

function isPlausibleStep(prev, curr) {
  const dist = haversineKm(prev, curr);
  const dtMs = new Date(curr.gps_time).getTime() - new Date(prev.gps_time).getTime();

  if (dtMs <= 0) return dist <= 0.5;

  if (dtMs < MIN_DT_MS && dist > MAX_JUMP_KM_SHORT) return false;

  const hours = dtMs / 3600000;
  const impliedSpeed = dist / hours;
  return impliedSpeed <= MAX_IMPLIED_SPEED_KMH;
}

function isStationaryMove(point) {
  return point.type === 'move' && Number(point.speed ?? 0) <= 0;
}

function finiteCoord(value, limit) {
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
}

function gpsFixState(row) {
  const fixLat = finiteCoord(row?.fix_lat, 90);
  const fixLng = finiteCoord(row?.fix_lng, 180);
  const rowLat = finiteCoord(row?.row_lat, 90);
  const rowLng = finiteCoord(row?.row_lng, 180);
  const rowTime = row?.row_time ? new Date(row.row_time).getTime() : NaN;
  const fixTime = row?.fix_time ? new Date(row.fix_time).getTime() : NaN;
  const hasFix = fixLat != null && fixLng != null;
  const rowHasFix = rowLat != null && rowLng != null;
  const noFix = !rowHasFix && Number.isFinite(rowTime) && (!Number.isFinite(fixTime) || rowTime >= fixTime);
  return {
    last_seen: hasFix ? row.fix_time : null,
    lat: fixLat,
    lng: fixLng,
    last_type: hasFix ? row.fix_type || null : null,
    last_speed: hasFix ? row.fix_speed : null,
    last_angle: hasFix ? row.fix_angle : null,
    no_fix: noFix ? { gps_time: row.row_time, type: row.row_type || null } : null,
  };
}

function filterPlausiblePositions(points) {
  if (!points?.length) return [];

  const sorted = [...points]
    .filter((p) => !isStationaryMove(p))
    .sort((a, b) => new Date(a.gps_time).getTime() - new Date(b.gps_time).getTime());

  if (!sorted.length) return [];

  const kept = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = kept[kept.length - 1];
    if (isPlausibleStep(prev, sorted[i])) kept.push(sorted[i]);
  }
  return kept;
}

function segmentTrack(points) {
  const filtered = filterPlausiblePositions(points);
  if (!filtered.length) return [];

  const segments = [[filtered[0]]];
  for (let i = 1; i < filtered.length; i++) {
    const prev = filtered[i - 1];
    const curr = filtered[i];
    const dtMs = new Date(curr.gps_time).getTime() - new Date(prev.gps_time).getTime();
    const dist = haversineKm(prev, curr);

    if (dtMs > 3600000 || dist > 5) {
      segments.push([curr]);
    } else {
      segments[segments.length - 1].push(curr);
    }
  }
  return segments;
}

const SESSION_GAP_MS = 20 * 60 * 1000;
const MIN_TRIP_KM = 0.15;
const PATH_STEP_KM = 0.2;
const MOVE_ANCHOR_KM = 0.08;

function timeMs(point) {
  const t = new Date(point.gps_time).getTime();
  return Number.isFinite(t) ? t : 0;
}

function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function normalizePoint(point) {
  if (!point) return null;
  const lat = Number(point.lat);
  const lng = Number(point.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { ...point, lat, lng };
}

function pathDistanceKm(points) {
  let km = 0;
  for (let i = 1; i < points.length; i++) {
    if (!isPlausibleStep(points[i - 1], points[i])) continue;
    km += haversineKm(points[i - 1], points[i]);
  }
  return km;
}

function tripSpanKm(points) {
  let max = 0;
  const origin = points[0];
  for (let i = 1; i < points.length; i++) {
    max = Math.max(max, haversineKm(origin, points[i]));
  }
  return max;
}

function simplifyPath(points, minKm = PATH_STEP_KM, maxPoints = 48) {
  if (points.length <= 2) return points.slice();
  const kept = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (haversineKm(kept[kept.length - 1], points[i]) >= minKm) kept.push(points[i]);
  }
  kept.push(points[points.length - 1]);
  if (kept.length <= maxPoints) return kept;
  const step = Math.ceil(kept.length / maxPoints);
  const out = kept.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== kept[kept.length - 1]) out.push(kept[kept.length - 1]);
  return out;
}

function publicPoint(point) {
  const battery = Number(point.battery);
  return {
    id: point.id,
    lat: point.lat,
    lng: point.lng,
    gps_time: toIso(point.gps_time),
    speed: point.speed == null ? 0 : Number(point.speed),
    angle: point.angle == null ? 0 : Number(point.angle),
    type: point.type || 'tracker',
    ...(Number.isFinite(battery) ? { battery } : {}),
  };
}

function batterySamples(points) {
  const out = [];
  for (const point of points || []) {
    const battery = Number(point.battery);
    if (!Number.isFinite(battery)) continue;
    const gps_time = point.gps_time ? toIso(point.gps_time) : null;
    const prev = out[out.length - 1];
    if (prev && gps_time && prev.gps_time === gps_time && prev.battery === battery) continue;
    out.push(gps_time ? { gps_time, battery } : { battery });
  }
  return out;
}

function sessionFromPoints(points, { allowShort = false, pointCount, countEnd, stepKm = PATH_STEP_KM, batteries } = {}) {
  const clean = points.map(normalizePoint).filter(Boolean);
  if (!clean.length) return null;
  if (!allowShort && (clean.length < 2 || tripSpanKm(clean) < MIN_TRIP_KM)) return null;
  const start = clean[0];
  const end = clean[clean.length - 1];
  const count = Number(pointCount);
  const series = batterySamples(Array.isArray(batteries) ? batteries : clean);
  return {
    id: `${start.id}-${end.id}`,
    start: toIso(start.gps_time),
    end: toIso(end.gps_time),
    last_move: toIso(end.gps_time),
    distance_km: Math.round(pathDistanceKm(clean) * 10) / 10,
    duration_s: Math.max(0, Math.round((timeMs(end) - timeMs(start)) / 1000)),
    point_count: Number.isFinite(count) && count > 0 ? count : clean.length,
    count_end: countEnd || toIso(end.gps_time),
    ...(series.length ? { batteries: series } : {}),
    points: simplifyPath(clean, stepKm).map(publicPoint),
  };
}

function buildSessions(points, { gapMs = SESSION_GAP_MS, allowShort = false, stepKm = PATH_STEP_KM, keepEnd = false } = {}) {
  const sorted = (points || [])
    .map(normalizePoint)
    .filter(Boolean)
    .sort((a, b) => timeMs(a) - timeMs(b));

  const sessions = [];
  let batch = [];
  let readings = [];
  let anchor = null;
  let tail = null;
  let collected = 0;
  let lastAt = null;

  const pushPark = () => {
    if (allowShort || collected < 2 || !batch.length) return;
    const origin = batch[0];
    const endPoint = batch[batch.length - 1];
    const endIso = lastAt || toIso(endPoint.gps_time);
    const series = batterySamples(readings);
    const prev = sessions[sessions.length - 1];
    const prevPoint = prev?.points?.[0];
    if (prev?.kind === 'park' && prevPoint && haversineKm(prevPoint, origin) < MIN_TRIP_KM) {
      const startId = String(prev.id).split('-')[0];
      prev.id = `${startId}-${endPoint.id}`;
      prev.end = endIso;
      prev.count_end = endIso;
      prev.duration_s = Math.max(0, Math.round((timeMs({ gps_time: endIso }) - timeMs({ gps_time: prev.start })) / 1000));
      prev.point_count += collected;
      if (series.length) prev.batteries = batterySamples([...(prev.batteries || []), ...series]);
      return;
    }
    const count = Number(collected);
    sessions.push({
      id: `${origin.id}-${endPoint.id}`,
      kind: 'park',
      start: toIso(origin.gps_time),
      end: endIso,
      last_move: toIso(origin.gps_time),
      distance_km: 0,
      duration_s: Math.max(0, Math.round((timeMs({ gps_time: endIso }) - timeMs(origin)) / 1000)),
      point_count: count,
      count_end: endIso,
      points: [publicPoint(origin)],
      ...(series.length ? { batteries: series } : {}),
    });
  };

  const flush = () => {
    if (keepEnd && tail && batch.length && batch[batch.length - 1] !== tail) {
      if (haversineKm(batch[batch.length - 1], tail) >= 0.02) batch.push(tail);
    }
    const session = sessionFromPoints(batch, {
      allowShort,
      pointCount: collected,
      countEnd: lastAt,
      stepKm,
      batteries: readings,
    });
    if (session) sessions.push(session);
    else pushPark();
    batch = [];
    readings = [];
    anchor = null;
    tail = null;
    collected = 0;
    lastAt = null;
  };

  for (const point of sorted) {
    if (!anchor) {
      anchor = point;
      batch = [point];
      readings = [point];
      collected = 1;
      lastAt = toIso(point.gps_time);
      continue;
    }

    const jump = haversineKm(anchor, point);
    if (!isPlausibleStep(anchor, point) && jump > 1) continue;

    const gap = timeMs(point) - timeMs(anchor);
    if (gap > gapMs) {
      const stayed = !allowShort && tripSpanKm(batch) < MIN_TRIP_KM && haversineKm(batch[0], point) < MIN_TRIP_KM;
      if (stayed) {
        collected += 1;
        lastAt = toIso(point.gps_time);
        readings.push(point);
        continue;
      }
      flush();
      anchor = point;
      batch = [point];
      readings = [point];
      collected = 1;
      lastAt = toIso(point.gps_time);
      continue;
    }

    collected += 1;
    lastAt = toIso(point.gps_time);
    readings.push(point);
    tail = point;
    const last = batch[batch.length - 1];
    if (!last || haversineKm(last, point) >= stepKm) batch.push(point);
    if (jump >= MOVE_ANCHOR_KM) anchor = point;
  }

  flush();
  return sessions;
}

module.exports = {
  filterPlausiblePositions,
  gpsFixState,
  segmentTrack,
  haversineKm,
  isPlausibleStep,
  isStationaryMove,
  buildSessions,
  SESSION_GAP_MS,
  MIN_TRIP_KM,
};
