const { haversineKm } = require('./geo');

// Home reports for a parked tag sit within about 60 m. 0.7 km swallowed a
// real bike outing of a few hundred metres into the same stop.
const SAME_PLACE_KM = 0.3;
// A single crowd fix that jumps across the city and comes straight back is
// noise. A 1–2 km out-and-back is a ride and must stay.
const SPIKE_KM = 15;
const SPIKE_SPAN_KM = 0.8;
const SPIKE_WINDOW_MS = 3 * 60 * 60 * 1000;

function timeMs(point) {
  const t = point?.id ?? Date.parse(point?.gps_time);
  return Number.isFinite(Number(t)) ? Number(t) : NaN;
}

function spanKm(points) {
  let max = 0;
  for (let i = 1; i < points.length; i++) {
    max = Math.max(max, haversineKm(points[0], points[i]));
  }
  return max;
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

function placePoint(point) {
  return {
    id: point.id,
    lat: point.lat,
    lng: point.lng,
    gps_time: new Date(timeMs(point)).toISOString(),
    speed: 0,
    angle: 0,
    type: 'tracker',
  };
}

function parkFrom(points) {
  const start = points[0];
  const end = points[points.length - 1];
  return {
    id: `${start.id}-${end.id}`,
    kind: 'park',
    start: new Date(timeMs(start)).toISOString(),
    end: new Date(timeMs(end)).toISOString(),
    last_move: new Date(timeMs(start)).toISOString(),
    distance_km: 0,
    duration_s: Math.max(0, Math.round((timeMs(end) - timeMs(start)) / 1000)),
    point_count: points.length,
    points: [placePoint(start)],
  };
}

function stayEnd(sorted, index) {
  let end = index + 1;
  const origin = sorted[index];
  while (end < sorted.length && haversineKm(origin, sorted[end]) <= SAME_PLACE_KM) end += 1;
  return end;
}

function tripFrom(points) {
  if (points.length < 2 || spanKm(points) <= SAME_PLACE_KM) return null;
  const start = points[0];
  const end = points[points.length - 1];
  let km = 0;
  const kept = [points[0]];
  for (let i = 1; i < points.length; i++) {
    km += haversineKm(points[i - 1], points[i]);
    if (i < points.length - 1 && haversineKm(kept[kept.length - 1], points[i]) >= 0.05) kept.push(points[i]);
  }
  kept.push(end);
  return {
    id: `${start.id}-${end.id}`,
    start: new Date(timeMs(start)).toISOString(),
    end: new Date(timeMs(end)).toISOString(),
    last_move: new Date(timeMs(end)).toISOString(),
    distance_km: Math.round(km * 10) / 10,
    duration_s: Math.max(0, Math.round((timeMs(end) - timeMs(start)) / 1000)),
    point_count: points.length,
    points: kept.map(placePoint),
  };
}

function buildRawItagSession(points) {
  const sorted = [...(points || [])]
    .filter((point) => point && point.lat != null && point.lng != null && Number.isFinite(timeMs(point)))
    .sort((a, b) => timeMs(a) - timeMs(b));
  if (!sorted.length) return [];
  const start = sorted[0];
  const end = sorted[sorted.length - 1];
  let km = 0;
  for (let i = 1; i < sorted.length; i++) km += haversineKm(sorted[i - 1], sorted[i]);
  return [{
    id: `raw-${start.id}`,
    kind: 'raw',
    start: new Date(timeMs(start)).toISOString(),
    end: new Date(timeMs(end)).toISOString(),
    last_move: new Date(timeMs(end)).toISOString(),
    distance_km: Math.round(km * 10) / 10,
    duration_s: Math.max(0, Math.round((timeMs(end) - timeMs(start)) / 1000)),
    point_count: sorted.length,
    points: sorted.map(placePoint),
  }];
}

function buildItagSessions(points) {
  const sorted = rejectCrowdSpikes(points);
  const sessions = [];
  let i = 0;

  while (i < sorted.length) {
    const parkedTo = stayEnd(sorted, i);
    if (parkedTo - i >= 2) {
      const previous = sessions[sessions.length - 1];
      if (previous?.kind === 'park' && i > 0) {
        const trip = tripFrom([sorted[i - 1], sorted[i]]);
        if (trip) sessions.push(trip);
      }
      sessions.push(parkFrom(sorted.slice(i, parkedTo)));
      i = parkedTo;
      continue;
    }

    const chunk = [sorted[i]];
    let j = i + 1;
    let arrived = false;
    while (j < sorted.length) {
      if (stayEnd(sorted, j) - j >= 2) {
        chunk.push(sorted[j]);
        arrived = true;
        break;
      }
      chunk.push(sorted[j]);
      j += 1;
    }

    const departed = i > 0 && sessions[sessions.length - 1]?.kind === 'park'
      ? [sorted[i - 1], ...chunk]
      : chunk;
    const trip = tripFrom(departed);
    if (trip) sessions.push(trip);
    else if (!arrived) sessions.push(parkFrom(chunk));
    i = j;
  }

  return sessions;
}

module.exports = {
  SAME_PLACE_KM,
  rejectCrowdSpikes,
  buildItagSessions,
  buildRawItagSession,
};
