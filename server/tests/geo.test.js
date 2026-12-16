const test = require('node:test');
const assert = require('node:assert/strict');
const { filterPlausiblePositions, isPlausibleStep, isStationaryMove, buildSessions, gpsFixState } = require('../geo');

function move(time, lat, lng, speed = 40) {
  return {
    type: 'move',
    gps_time: time,
    lat,
    lng,
    speed,
  };
}

test('isStationaryMove ignores non-move types', () => {
  assert.equal(isStationaryMove({ type: 'acc on', speed: 0 }), false);
});

test('a check-in without coordinates stays off the last fix', () => {
  const state = gpsFixState({
    row_time: '2026-12-09T09:27:22Z',
    row_type: 'acc off',
    row_lat: 'NaN',
    row_lng: 'NaN',
    fix_time: '2026-12-08T18:09:14Z',
    fix_type: 'tracker',
    fix_speed: 7.38,
    fix_angle: 12,
    fix_lat: 45.49519,
    fix_lng: 9.15439,
  });
  assert.equal(state.last_seen, '2026-12-08T18:09:14Z');
  assert.equal(state.lat, 45.49519);
  assert.equal(state.no_fix.gps_time, '2026-12-09T09:27:22Z');
  assert.equal(state.no_fix.type, 'acc off');
});

test('a located check-in clears the empty signal', () => {
  const state = gpsFixState({
    row_time: '2026-12-09T12:00:00Z',
    row_type: 'tracker',
    row_lat: 45.5,
    row_lng: 9.15,
    fix_time: '2026-12-09T12:00:00Z',
    fix_type: 'tracker',
    fix_lat: 45.5,
    fix_lng: 9.15,
  });
  assert.equal(state.no_fix, null);
  assert.equal(state.last_seen, '2026-12-09T12:00:00Z');
});

test('filterPlausiblePositions drops stationary fixes', () => {
  const points = [
    move('2026-01-01T10:00:00Z', 45, 9, 30),
    move('2026-01-01T10:01:00Z', 45, 9, 0),
    move('2026-01-01T10:02:00Z', 45.01, 9, 25),
  ];
  const kept = filterPlausiblePositions(points);
  assert.equal(kept.length, 2);
  assert.equal(kept[1].lat, 45.01);
});

function point(id, time, lat, lng, speed = 30) {
  return { id, type: 'tracker', gps_time: time, lat, lng, speed, angle: 0 };
}

test('buildSessions splits drives around a long pause', () => {
  const sessions = buildSessions([
    point(1, '2026-01-01T10:00:00Z', 45, 9),
    point(2, '2026-01-01T10:02:00Z', 45.003, 9),
    point(3, '2026-01-01T10:04:00Z', 45.006, 9),
    point(4, '2026-01-01T12:00:00Z', 45.02, 9.01),
    point(5, '2026-01-01T12:04:00Z', 45.026, 9.01),
  ]);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].points[0].id, 1);
  assert.ok(sessions[0].distance_km > 0);
  assert.equal(sessions[1].points.at(-1).id, 5);
});

test('buildSessions counts fixes that are too close to draw', () => {
  const sessions = buildSessions([
    point(1, '2026-01-01T10:00:00Z', 45, 9),
    point(2, '2026-01-01T10:01:00Z', 45.0004, 9),
    point(3, '2026-01-01T10:03:00Z', 45.004, 9),
  ]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].point_count, 3);
  assert.equal(sessions[0].points.length, 2);
});

test('buildSessions groups a parked cluster as one stop', () => {
  const points = [];
  for (let i = 0; i < 30; i++) {
    points.push(point(i + 1, new Date(Date.UTC(2026, 0, 1, 9, i, 0)).toISOString(), 45, 9, 0));
  }
  const sessions = buildSessions(points);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'park');
  assert.equal(sessions[0].start, '2026-01-01T09:00:00.000Z');
  assert.equal(sessions[0].end, '2026-01-01T09:29:00.000Z');
  assert.equal(sessions[0].point_count, 30);
  assert.equal(sessions[0].points.length, 1);
});

test('a parked stop keeps each battery reading', () => {
  const sessions = buildSessions([
    { ...point(1, '2026-01-01T10:00:00Z', 45, 9, 0), battery: 40 },
    { ...point(2, '2026-01-01T10:10:00Z', 45, 9, 0), battery: 55 },
    { ...point(3, '2026-01-01T11:00:00Z', 45, 9, 0), battery: 80 },
  ]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'park');
  assert.deepEqual(sessions[0].batteries.map((sample) => sample.battery), [40, 55, 80]);
});

test('buildSessions keeps a drive and the parking after it', () => {
  const sessions = buildSessions([
    point(1, '2026-01-01T10:00:00Z', 45, 9),
    point(2, '2026-01-01T10:02:00Z', 45.003, 9),
    point(3, '2026-01-01T10:04:00Z', 45.006, 9),
    point(4, '2026-01-01T10:30:00Z', 45.006, 9, 0),
    point(5, '2026-01-01T10:40:00Z', 45.006, 9, 0),
    point(6, '2026-01-01T11:00:00Z', 45.006, 9, 0),
    point(7, '2026-01-01T11:30:00Z', 45.006, 9, 0),
  ]);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].kind, undefined);
  assert.equal(sessions[1].kind, 'park');
  assert.equal(sessions[1].start, '2026-01-01T10:30:00.000Z');
  assert.equal(sessions[1].end, '2026-01-01T11:30:00.000Z');
  assert.equal(sessions[1].point_count, 4);
});

test('isPlausibleStep allows small duplicate-time drift', () => {
  const a = move('2026-01-01T10:00:00Z', 45, 9);
  const b = move('2026-01-01T10:00:00Z', 45.0001, 9.0001);
  assert.equal(isPlausibleStep(a, b), true);
});
