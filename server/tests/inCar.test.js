const test = require('node:test');
const assert = require('node:assert/strict');
const { buildItagSessions, buildRawItagSession, SAME_PLACE_KM } = require('../inCar');

function point(iso, lat, lng) {
  return { id: Date.parse(iso), gps_time: iso, lat, lng, type: 'tracker', speed: 0, angle: 0 };
}

test('same-place radius keeps a short bike move out of the home stop', () => {
  assert.equal(SAME_PLACE_KM, 0.3);
});

test('raw keeps every saved fix and does not group a stay', () => {
  const points = [
    point('2026-12-08T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T09:00:00Z', 45.501, 9.201),
    point('2026-12-08T12:00:00Z', 45.502, 9.2),
  ];
  const sessions = buildRawItagSession(points);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'raw');
  assert.equal(sessions[0].point_count, 3);
  assert.equal(sessions[0].points.length, 3);
  assert.equal(sessions[0].points[0].lat, 45.5);
  assert.equal(sessions[0].points[2].lat, 45.502);
});

test('polls that stay in one place are one parked stop', () => {
  const sessions = buildItagSessions([
    point('2026-12-08T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T09:00:00Z', 45.501, 9.201),
    point('2026-12-08T12:00:00Z', 45.502, 9.2),
  ]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'park');
  assert.equal(sessions[0].point_count, 3);
  assert.equal(sessions[0].duration_s, 4 * 60 * 60);
  assert.equal(sessions[0].points.length, 1);
});

test('a move then a stay becomes a trip and a parked stop', () => {
  const sessions = buildItagSessions([
    point('2026-12-08T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T08:20:00Z', 45.53, 9.22),
    point('2026-12-08T08:40:00Z', 45.56, 9.25),
    point('2026-12-08T10:00:00Z', 45.56, 9.251),
    point('2026-12-08T12:00:00Z', 45.5605, 9.2505),
  ]);
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].kind, 'park');
  assert.ok(sessions[0].distance_km > 0);
  assert.equal(sessions[1].kind, 'park');
  assert.equal(sessions[1].point_count, 3);
  assert.equal(sessions[1].duration_s, 3 * 60 * 60 + 20 * 60);
});

test('a drive between two stops is a trip', () => {
  const sessions = buildItagSessions([
    point('2026-12-08T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T09:00:00Z', 45.501, 9.2),
    point('2026-12-08T11:00:00Z', 45.6, 9.3),
    point('2026-12-08T12:00:00Z', 45.601, 9.301),
  ]);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].kind, 'park');
  assert.equal(sessions[0].point_count, 2);
  assert.notEqual(sessions[1].kind, 'park');
  assert.ok(sessions[1].distance_km > 1);
  assert.ok(sessions[1].points.length >= 2);
  assert.equal(sessions[2].kind, 'park');
  assert.equal(sessions[2].point_count, 2);
});

test('a long silence in the same place stays one stop', () => {
  const sessions = buildItagSessions([
    point('2026-12-01T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T08:00:00Z', 45.501, 9.201),
  ]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'park');
  assert.equal(sessions[0].point_count, 2);
  assert.equal(sessions[0].duration_s, 7 * 24 * 60 * 60);
});

test('a long silence then a new place is still a trip', () => {
  const sessions = buildItagSessions([
    point('2026-12-08T08:00:00Z', 45.5, 9.2),
    point('2026-12-08T09:00:00Z', 45.501, 9.2),
    point('2026-12-10T08:00:00Z', 45.8, 9.5),
    point('2026-12-10T09:00:00Z', 45.801, 9.501),
  ]);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].kind, 'park');
  assert.notEqual(sessions[1].kind, 'park');
  assert.ok(sessions[1].distance_km > 1);
  assert.ok(sessions[1].duration_s > 24 * 60 * 60);
  assert.equal(sessions[2].kind, 'park');
});

test('a half-kilometre outing is its own stop', () => {
  const sessions = buildItagSessions([
    point('2026-12-12T08:27:00Z', 45.49448, 9.14990),
    point('2026-12-12T09:04:00Z', 45.49085, 9.14554),
    point('2026-12-12T09:40:00Z', 45.49097, 9.14695),
    point('2026-12-12T10:14:00Z', 45.49440, 9.14949),
  ]);
  const trips = sessions.filter((s) => s.kind !== 'park');
  assert.ok(trips.some((s) => s.distance_km >= 0.4));
  assert.ok(sessions.some((s) => s.kind === 'park'));
  assert.ok(sessions.length >= 2);
});

test('one fix a couple of kilometres away is kept', () => {
  const sessions = buildItagSessions([
    point('2026-12-12T08:00:00Z', 45.4944, 9.1495),
    point('2026-12-12T08:30:00Z', 45.4944, 9.1495),
    point('2026-12-12T09:00:00Z', 45.508, 9.165),
    point('2026-12-12T10:00:00Z', 45.4945, 9.1496),
    point('2026-12-12T10:30:00Z', 45.4944, 9.1495),
  ]);
  assert.ok(sessions.some((s) => s.kind !== 'park' && s.distance_km >= 1));
});

test('a teleport that returns is not a new place', () => {
  const sessions = buildItagSessions([
    point('2026-12-08T10:00:00Z', 45.5, 9.2),
    point('2026-12-08T10:05:00Z', 45.68, 9.2),
    point('2026-12-08T10:20:00Z', 45.5004, 9.2004),
  ]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, 'park');
  assert.equal(sessions[0].point_count, 2);
});
