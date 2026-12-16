const EARTH_RADIUS_KM = 6371;
const MAX_IMPLIED_SPEED_KMH = 180;
const MIN_DT_MS = 5000;
const MAX_JUMP_KM_SHORT = 15;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function bearingDeg(a, b) {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

export function trackDirections(points, count = 5) {
  const clean = (points || []).filter((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)));
  if (clean.length < 2 || count < 1) return [];
  const segs = [];
  let total = 0;
  for (let i = 1; i < clean.length; i++) {
    const km = haversineKm(clean[i - 1], clean[i]);
    if (km <= 0) continue;
    segs.push({ a: clean[i - 1], b: clean[i], km });
    total += km;
  }
  if (!segs.length || total < 0.05) return [];
  const n = Math.min(count, segs.length);
  const step = total / (n + 1);
  const marks = [];
  let acc = 0;
  let nextAt = step;
  for (const seg of segs) {
    while (marks.length < n && acc + seg.km >= nextAt - 1e-9) {
      const t = Math.min(1, Math.max(0, (nextAt - acc) / seg.km));
      marks.push({
        lat: Number(seg.a.lat) + (Number(seg.b.lat) - Number(seg.a.lat)) * t,
        lng: Number(seg.a.lng) + (Number(seg.b.lng) - Number(seg.a.lng)) * t,
        bearing: bearingDeg(seg.a, seg.b),
      });
      nextAt += step;
    }
    acc += seg.km;
  }
  return marks;
}

export function isStationaryMove(point) {
  if (!point || point.type !== 'move') return false;
  return Number(point.speed ?? 0) <= 0;
}

/** Next frame while playing — jumps through zero-speed runs in one step. */
export function advancePlaybackFrame(track, frame) {
  if (!track?.length || frame >= track.length - 1) return frame;
  let next = frame + 1;
  if (isStationaryMove(track[next])) {
    while (next < track.length && isStationaryMove(track[next])) next++;
    if (next >= track.length) return track.length - 1;
    return next;
  }
  return next;
}

export function isPlausibleStep(prev, curr) {
  const dist = haversineKm(prev, curr);
  const dtMs = new Date(curr.gps_time).getTime() - new Date(prev.gps_time).getTime();

  if (dtMs <= 0) return dist <= 0.5;

  if (dtMs < MIN_DT_MS && dist > MAX_JUMP_KM_SHORT) return false;

  const hours = dtMs / 3600000;
  return dist / hours <= MAX_IMPLIED_SPEED_KMH;
}

export function filterPlausiblePositions(points) {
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

export const SESSION_GAP_MS = 20 * 60 * 1000;
const MIN_TRIP_KM = 0.15;
// Matches server/inCar.js SAME_PLACE_KM. A few hundred metres is a new place.
export const ITAG_SAME_PLACE_KM = 0.3;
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

export function zoomBatteryWindow(window, anchor, factor, minSpan = 0.04) {
  const lo = Number(window?.lo) || 0;
  const hi = Number.isFinite(Number(window?.hi)) ? Number(window.hi) : 1;
  const span = Math.max(0, hi - lo);
  const place = Math.min(1, Math.max(0, Number(anchor) || 0));
  const next = Math.min(1, Math.max(minSpan, span * (Number(factor) > 0 ? Number(factor) : 1)));
  const focus = lo + place * span;
  let start = focus - place * next;
  let end = start + next;
  if (start < 0) {
    end -= start;
    start = 0;
  }
  if (end > 1) {
    start -= end - 1;
    end = 1;
  }
  if (start < 0) start = 0;
  return { lo: start, hi: end };
}

export function panBatteryWindow(window, delta) {
  const lo = Number(window?.lo) || 0;
  const hi = Number.isFinite(Number(window?.hi)) ? Number(window.hi) : 1;
  const span = Math.max(0, hi - lo);
  const shift = Number(delta) || 0;
  let start = lo + shift;
  let end = start + span;
  if (start < 0) {
    end -= start;
    start = 0;
  }
  if (end > 1) {
    start -= end - 1;
    end = 1;
  }
  if (start < 0) start = 0;
  return { lo: start, hi: end };
}

export function batteryLevel(value) {
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, Math.min(100, n));
  const word = String(value || '').trim().toLowerCase();
  if (word === 'full') return 100;
  if (word === 'medium') return 60;
  if (word === 'low') return 30;
  if (word === 'very low') return 10;
  return null;
}

export function batteryHistory(sessions) {
  const samples = [];
  for (const session of sessions || []) {
    const raw = Array.isArray(session.batteries) && session.batteries.length
      ? session.batteries
      : (session.points || []);
    for (const point of raw) {
      const battery = batteryLevel(point?.battery);
      if (battery == null || !point?.gps_time) continue;
      samples.push({ gps_time: point.gps_time, battery });
    }
  }
  samples.sort((a, b) => Date.parse(a.gps_time) - Date.parse(b.gps_time));
  const out = [];
  for (const sample of samples) {
    const prev = out[out.length - 1];
    if (prev && prev.gps_time === sample.gps_time && prev.battery === sample.battery) continue;
    out.push(sample);
  }
  return out;
}

export function batterySeries(session) {
  if (!session || session.kind === 'park') return [];
  const raw = Array.isArray(session.batteries) && session.batteries.length
    ? session.batteries
    : (session.points || []);
  return batterySamples(raw);
}

function appendBattery(session, point) {
  const battery = Number(point.battery);
  if (!session || !Number.isFinite(battery)) return session;
  const gps_time = toIso(point.gps_time);
  const series = Array.isArray(session.batteries) ? session.batteries.slice() : batterySamples(session.points);
  const prev = series[series.length - 1];
  if (prev && prev.gps_time === gps_time) {
    if (prev.battery === battery) return session.batteries ? session : { ...session, batteries: series };
    series[series.length - 1] = { gps_time, battery };
    return { ...session, batteries: series };
  }
  series.push({ gps_time, battery });
  return { ...session, batteries: series };
}

export function batteryTripText(session) {
  const samples = batterySeries(session);
  if (samples.length < 2) return '';
  const used = Number(samples[0].battery) - Number(samples[samples.length - 1].battery);
  if (!(used >= 0.1)) return '';
  const pct = (value) => {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  };
  const text = `${pct(used)}% used`;
  const km = Number(session.distance_km);
  if (!(km >= 0.1)) return text;
  return `${text} · ${pct(used / km)}%/km`;
}

export const PARK_COLOR = '#64748b';

export function sessionVisible(session, filter) {
  if (filter === 'park') return session?.kind === 'park';
  if (filter === 'trip') return session?.kind !== 'park' && session?.kind !== 'raw';
  return session?.kind !== 'raw';
}

export const TRIP_COLORS = [
  '#2563eb',
  '#db2777',
  '#d97706',
  '#7c3aed',
  '#0891b2',
  '#65a30d',
  '#ea580c',
  '#4f46e5',
  '#0d9488',
  '#c026d3',
  '#ca8a04',
  '#0284c7',
  '#be123c',
  '#9333ea',
  '#059669',
  '#b45309',
];

export function tripColor(session) {
  const id = typeof session === 'string' ? session : session?.id;
  const start = Number(String(id ?? '').split('-')[0]);
  const slot = Number.isFinite(start) ? Math.abs(Math.trunc(start)) : 0;
  return TRIP_COLORS[slot % TRIP_COLORS.length];
}

export const PREV_LINK = '#1d4ed8';
export const NEXT_LINK = '#ea580c';
export const TAIL_HOPS = 4;

export function fixAgeColor(t) {
  const x = Math.min(1, Math.max(0, Number(t) || 0));
  const hue = Math.round(222 * (1 - x));
  return `hsl(${hue} 78% 46%)`;
}

export function fixAgeEnds(points) {
  let min = Infinity;
  let max = -Infinity;
  let oldest = null;
  let newest = null;
  for (const point of points || []) {
    const t = Date.parse(point?.gps_time);
    if (!Number.isFinite(t)) continue;
    if (t < min) {
      min = t;
      oldest = point.gps_time;
    }
    if (t > max) {
      max = t;
      newest = point.gps_time;
    }
  }
  return { oldest, newest };
}

export function replayTail(points, index, hops = TAIL_HOPS) {
  const out = [];
  if (!points || index < 0) return out;
  for (let hop = hops; hop >= 1; hop -= 1) {
    const from = points[index - hop];
    const to = points[index - hop + 1];
    if (from?.lat == null || from?.lng == null || to?.lat == null || to?.lng == null) continue;
    out.push({ from, to, hop });
  }
  return out;
}

export function neighborFixes(points, index) {
  const point = points?.[index];
  if (!point || point.lat == null || point.lng == null) return [];
  return [points[index - 1], point, points[index + 1]]
    .filter((p) => p && p.lat != null && p.lng != null);
}

export function fixAgeScale(points) {
  let min = Infinity;
  let max = -Infinity;
  for (const point of points || []) {
    const t = Date.parse(point?.gps_time);
    if (!Number.isFinite(t)) continue;
    if (t < min) min = t;
    if (t > max) max = t;
  }
  return (point) => {
    const t = Date.parse(point?.gps_time);
    if (!Number.isFinite(t) || !(max > min)) return fixAgeColor(1);
    return fixAgeColor((t - min) / (max - min));
  };
}

export function sessionFromPoints(points, { allowShort = false, pointCount, stepKm = PATH_STEP_KM, batteries } = {}) {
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
    ...(series.length ? { batteries: series } : {}),
    points: simplifyPath(clean, stepKm).map(publicPoint),
  };
}

export function buildSessions(points) {
  const sorted = (points || [])
    .map(normalizePoint)
    .filter(Boolean)
    .sort((a, b) => timeMs(a) - timeMs(b));

  const sessions = [];
  let batch = [];
  let readings = [];
  let anchor = null;
  let collected = 0;
  let lastAt = null;
  let lastId = null;

  const pushPark = () => {
    if (collected < 2 || !batch.length) return;
    const origin = batch[0];
    const endPoint = batch[batch.length - 1];
    const endIso = lastAt || toIso(endPoint.gps_time);
    const endId = lastId || endPoint.id;
    const prev = sessions[sessions.length - 1];
    const prevPoint = prev?.points?.[0];
    const series = batterySamples(readings);
    if (prev?.kind === 'park' && prevPoint && haversineKm(prevPoint, origin) < MIN_TRIP_KM) {
      const startId = String(prev.id).split('-')[0];
      prev.id = `${startId}-${endId}`;
      prev.end = endIso;
      prev.duration_s = Math.max(0, Math.round((timeMs({ gps_time: endIso }) - timeMs({ gps_time: prev.start })) / 1000));
      prev.point_count += collected;
      if (series.length) prev.batteries = batterySamples([...(prev.batteries || []), ...series]);
      return;
    }
    sessions.push({
      id: `${origin.id}-${endId}`,
      kind: 'park',
      start: toIso(origin.gps_time),
      end: endIso,
      last_move: toIso(origin.gps_time),
      distance_km: 0,
      duration_s: Math.max(0, Math.round((timeMs(endPoint) - timeMs(origin)) / 1000)),
      point_count: collected,
      points: [publicPoint(origin)],
      ...(series.length ? { batteries: series } : {}),
    });
  };

  const flush = () => {
    const session = sessionFromPoints(batch, { pointCount: collected, batteries: readings });
    if (session) sessions.push(session);
    else pushPark();
    batch = [];
    readings = [];
    anchor = null;
    collected = 0;
    lastAt = null;
    lastId = null;
  };

  for (const point of sorted) {
    if (!anchor) {
      anchor = point;
      batch = [point];
      readings = [point];
      collected = 1;
      lastAt = toIso(point.gps_time);
      lastId = point.id;
      continue;
    }

    const jump = haversineKm(anchor, point);
    if (!isPlausibleStep(anchor, point) && jump > 1) continue;

    const gap = timeMs(point) - timeMs(anchor);
    if (gap > SESSION_GAP_MS) {
      const stayed = tripSpanKm(batch) < MIN_TRIP_KM && haversineKm(batch[0], point) < MIN_TRIP_KM;
      if (stayed) {
        collected += 1;
        lastAt = toIso(point.gps_time);
        lastId = point.id;
        readings.push(point);
        continue;
      }
      flush();
      anchor = point;
      batch = [point];
      readings = [point];
      collected = 1;
      lastAt = toIso(point.gps_time);
      lastId = point.id;
      continue;
    }

    collected += 1;
    lastAt = toIso(point.gps_time);
    lastId = point.id;
    readings.push(point);
    const last = batch[batch.length - 1];
    if (!last || haversineKm(last, point) >= PATH_STEP_KM) batch.push(point);
    if (jump >= MOVE_ANCHOR_KM) anchor = point;
  }

  flush();
  return sessions;
}

export function extendSessions(sessions, point, nowMs = Date.now(), gapMs = SESSION_GAP_MS, samePlaceKm = MIN_TRIP_KM, stepKm) {
  const step = stepKm ?? PATH_STEP_KM;
  const sample = normalizePoint(point);
  if (!sample) return sessions;
  if (sample.type && sample.type !== 'move' && sample.type !== 'tracker') return sessions;
  const t = timeMs(sample);
  if (!t) return sessions;

  const last = sessions[sessions.length - 1];
  if (!last?.points?.length) {
    if (nowMs - t > gapMs) return sessions;
    const born = sessionFromPoints([sample], { allowShort: true, stepKm: step });
    return born ? [born] : sessions;
  }

  if (last.kind === 'park') {
    const origin = last.points[0];
    if (t + 60_000 < timeMs({ gps_time: last.start })) return sessions;
    if (haversineKm(origin, sample) <= samePlaceKm) {
      if (t <= timeMs({ gps_time: last.end })) return sessions;
      if (samePlaceKm <= MIN_TRIP_KM && nowMs - t > gapMs) return sessions;
      const startId = String(last.id).split('-')[0];
      return [...sessions.slice(0, -1), appendBattery({
        ...last,
        id: `${startId}-${sample.id}`,
        end: toIso(sample.gps_time),
        duration_s: Math.max(0, Math.round((t - timeMs({ gps_time: last.start })) / 1000)),
        point_count: Number(last.point_count || 1) + 1,
      }, sample)];
    }
    if (samePlaceKm > MIN_TRIP_KM) {
      const gap = t - timeMs({ gps_time: last.end });
      if (gap >= 0) {
        const trip = sessionFromPoints([origin, sample], { allowShort: true, pointCount: 2, stepKm: step });
        return trip ? [...sessions, trip] : sessions;
      }
    }
  }

  const lastMove = timeMs({ gps_time: last.last_move || last.end });
  if (t + 60_000 < lastMove) return sessions;

  const prev = last.points[last.points.length - 1];
  const dist = haversineKm(prev, sample);
  const gap = t - lastMove;

  if (gap > gapMs) {
    if (nowMs - t > gapMs) return sessions;
    if (dist < MIN_TRIP_KM) {
      return [...sessions, {
        id: `${sample.id}-${sample.id}`,
        kind: 'park',
        start: toIso(sample.gps_time),
        end: toIso(sample.gps_time),
        last_move: toIso(sample.gps_time),
        distance_km: 0,
        duration_s: 0,
        point_count: 1,
        points: [publicPoint(sample)],
      }];
    }
    const born = sessionFromPoints([sample], { allowShort: true, stepKm: step });
    return born ? [...sessions, born] : sessions;
  }

  const collected = Number(last.point_count || last.points.length) + 1;
  if (dist < step) {
    return [...sessions.slice(0, -1), appendBattery({ ...last, point_count: collected }, sample)];
  }
  const rebuilt = sessionFromPoints([...last.points, sample], { allowShort: true, pointCount: collected, stepKm: step });
  if (!rebuilt) return sessions;
  if (!last.batteries?.length) return [...sessions.slice(0, -1), rebuilt];
  const kept = {
    ...rebuilt,
    batteries: last.batteries.filter((row) => row.gps_time !== toIso(sample.gps_time)),
  };
  return [...sessions.slice(0, -1), appendBattery(kept, sample)];
}

export function segmentTrack(points) {
  const sorted = [...points]
    .filter((p) => p.lat != null && p.lng != null)
    .sort((a, b) => new Date(a.gps_time).getTime() - new Date(b.gps_time).getTime());

  if (!sorted.length) return [];

  const segments = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const dtMs = new Date(curr.gps_time).getTime() - new Date(prev.gps_time).getTime();
    const dist = haversineKm(prev, curr);
    const breakSegment = dtMs > 3600000 || dist > 5 || !isPlausibleStep(prev, curr);

    if (breakSegment) segments.push([curr]);
    else segments[segments.length - 1].push(curr);
  }
  return segments;
}

export const DATE_WINDOWS = [
  { id: '1d', label: 'Last day', days: 1 },
  { id: '3d', label: 'Last 3 days', days: 3 },
  { id: '1w', label: 'Last week', days: 7 },
  { id: '2w', label: 'Last 2 weeks', days: 14 },
  { id: '1m', label: 'Last month', days: 30 },
  { id: '1y', label: 'Last year', days: 365 },
  { id: 'all', label: 'All', all: true },
];

export function windowRange(days, rangeEnd, rangeMin) {
  const end = rangeEnd ? new Date(rangeEnd) : new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - days);
  if (rangeMin) {
    const min = new Date(rangeMin);
    if (start < min) start.setTime(min.getTime());
  }
  return { start, end };
}

export function presetWindow(days, rangeMin) {
  const end = new Date();
  end.setHours(23, 59, 0, 0);
  if (days == null) {
    const start = rangeMin ? new Date(rangeMin) : new Date(end);
    if (!rangeMin) start.setFullYear(start.getFullYear() - 100);
    return { start, end };
  }
  const start = new Date(end);
  start.setDate(start.getDate() - Math.max(days - 1, 0));
  start.setHours(0, 0, 0, 0);
  if (rangeMin) {
    const min = new Date(rangeMin);
    if (start < min) start.setTime(min.getTime());
  }
  return { start, end };
}
