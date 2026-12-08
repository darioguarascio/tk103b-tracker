const test = require('node:test');
const assert = require('node:assert/strict');
const { buildItagSessions, SAME_PLACE_KM } = require('../inCar');

function point(iso, lat, lng) {
  return { id: Date.parse(iso), gps_time: iso, lat, lng, type: 'tracker', speed: 0, angle: 0 };
}

test('same-place radius comes from the car comparison', () => {
  assert.equal(SAME_PLACE_KM, 0.7);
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
