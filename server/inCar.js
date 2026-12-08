const { buildSessions, haversineKm } = require('./geo');

const IN_CAR_LABEL = process.env.AIRTAG_IN_CAR || 'Fiesta';
const CAR_CLOCK_AHEAD_MS = 2 * 60 * 60 * 1000;
const CAR_MATCH_MS = 30 * 60 * 1000;
const CAR_AGREE_KM = 0.8;
const SPIKE_KM = 1;
const SPIKE_SPAN_KM = 0.8;
const SPIKE_WINDOW_MS = 3 * 60 * 60 * 1000;
const ITAG_GAP_MS = 24 * 60 * 60 * 1000;

function isInCarLabel(label) {
  return String(label || '').trim().toLowerCase() === String(IN_CAR_LABEL).trim().toLowerCase();
}

function timeMs(point) {
  const t = point?.id ?? Date.parse(point?.gps_time);
  return Number.isFinite(t) ? t : NaN;
}

function nearestFix(fixes, at) {
  if (!fixes?.length || !Number.isFinite(at)) return null;
  let lo = 0;
  let hi = fixes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (timeMs(fixes[mid]) < at) lo = mid + 1;
    else hi = mid;
  }
  let best = null;
  for (const index of [lo - 1, lo, lo + 1]) {
    if (index < 0 || index >= fixes.length) continue;
    const dt = Math.abs(timeMs(fixes[index]) - at);
    if (!best || dt < best.dt) best = { dt, fix: fixes[index] };
  }
  return best;
}

function rejectCrowdSpikes(points) {
  const sorted = [...(points || [])].sort((a, b) => timeMs(a) - timeMs(b));
  if (sorted.length < 3) return sorted;
  const drop = new Set();
  for (let i = 1; i < sorted.length - 1; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const next = sorted[i + 1];
    const spanMs = timeMs(next) - timeMs(prev);
    if (!Number.isFinite(spanMs) || spanMs < 0 || spanMs > SPIKE_WINDOW_MS) continue;
    if (haversineKm(prev, next) > SPIKE_SPAN_KM) continue;
    if (haversineKm(prev, curr) > SPIKE_KM && haversineKm(curr, next) > SPIKE_KM) drop.add(i);
  }
  return sorted.filter((_, index) => !drop.has(index));
}

function alignWithCar(points, fixes) {
  const sortedFixes = [...(fixes || [])].sort((a, b) => timeMs(a) - timeMs(b));
  const kept = [];
  for (const point of points || []) {
    const hit = nearestFix(sortedFixes, timeMs(point));
    if (!hit || hit.dt > CAR_MATCH_MS) {
      kept.push(point);
      continue;
    }
    if (haversineKm(point, hit.fix) > CAR_AGREE_KM) continue;
    kept.push({
      ...point,
      lat: hit.fix.lat,
      lng: hit.fix.lng,
      with_car: true,
    });
  }
  return kept;
}

function coveredByCar(point, sessions) {
  const at = timeMs(point);
  return sessions.some((session) => {
    const start = Date.parse(session.start) - CAR_MATCH_MS;
    const end = Date.parse(session.end) + CAR_MATCH_MS;
    return Number.isFinite(at) && at >= start && at <= end;
  });
}

function stripCount(session) {
  const { count_end: _countEnd, ...rest } = session;
  return rest;
}

function composeInCarSessions(alignedPoints, carPoints) {
  const carSessions = buildSessions(carPoints).map((session) => ({
    ...stripCount(session),
    with_car: true,
  }));
  const crowd = (alignedPoints || []).filter((point) => !point.with_car && !coveredByCar(point, carSessions));
  const crowdSessions = buildSessions(crowd, {
    gapMs: ITAG_GAP_MS,
    allowShort: true,
    stepKm: 0.05,
    keepEnd: true,
  }).map(stripCount);
  return [...carSessions, ...crowdSessions].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

module.exports = {
  IN_CAR_LABEL,
  CAR_CLOCK_AHEAD_MS,
  CAR_MATCH_MS,
  CAR_AGREE_KM,
  isInCarLabel,
  rejectCrowdSpikes,
  alignWithCar,
  composeInCarSessions,
};
