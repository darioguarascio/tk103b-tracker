const { buildSessions, haversineKm } = require('./geo');

// Fiesta rides in the GPS car. Crowd fixes that matched the car stayed within
// about 0.3 km of it, so two reports of one place can be ~0.6 km apart.
const SAME_PLACE_KM = 0.7;
const SPIKE_KM = 1;
const SPIKE_SPAN_KM = 0.8;
const SPIKE_WINDOW_MS = 3 * 60 * 60 * 1000;
const MOVE_GAP_MS = 24 * 60 * 60 * 1000;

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

function isStay(points) {
  return points.length >= 2 && spanKm(points) <= SAME_PLACE_KM;
}

function splitSettledTail(cluster) {
  if (cluster.length < 3) return null;
  let start = cluster.length - 1;
  while (start > 0 && spanKm(cluster.slice(start - 1)) <= SAME_PLACE_KM) start -= 1;
  if (cluster.length - start < 2 || start <= 0) return null;
  return { trip: cluster.slice(0, start), stay: cluster.slice(start) };
}

function pushCluster(cluster, out) {
  if (!cluster.length) return;
  if (isStay(cluster) || cluster.length === 1) {
    out.push(parkFrom(cluster));
    return;
  }
  const sessions = buildSessions(cluster, {
    gapMs: MOVE_GAP_MS,
    allowShort: true,
    stepKm: 0.2,
    keepEnd: true,
  });
  for (const session of sessions) {
    const { count_end: _countEnd, ...rest } = session;
    out.push(rest);
  }
}

function buildItagSessions(points) {
  const sorted = rejectCrowdSpikes(points);
  const sessions = [];
  let cluster = [];

  const closeCluster = () => {
    pushCluster(cluster, sessions);
    cluster = [];
  };

  for (const point of sorted) {
    if (!cluster.length) {
      cluster = [point];
      continue;
    }

    if (spanKm([...cluster, point]) <= SAME_PLACE_KM) {
      cluster.push(point);
      continue;
    }

    const gap = timeMs(point) - timeMs(cluster[cluster.length - 1]);
    if (isStay(cluster)) {
      pushCluster(cluster, sessions);
      cluster = [point];
      continue;
    }
    if (gap > MOVE_GAP_MS) {
      closeCluster();
      cluster = [point];
      continue;
    }

    cluster.push(point);
    const split = splitSettledTail(cluster);
    if (!split) continue;
    pushCluster(split.trip, sessions);
    cluster = split.stay;
  }

  closeCluster();
  return sessions;
}

module.exports = {
  SAME_PLACE_KM,
  rejectCrowdSpikes,
  buildItagSessions,
};
