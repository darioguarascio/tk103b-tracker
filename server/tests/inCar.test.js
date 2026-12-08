const test = require('node:test');
const assert = require('node:assert/strict');
const { alignWithCar, rejectCrowdSpikes, composeInCarSessions, isInCarLabel } = require('../inCar');

function point(iso, lat, lng) {
  return { id: Date.parse(iso), gps_time: iso, lat, lng, type: 'tracker', speed: 0, angle: 0 };
}

test('Fiesta is the tag that rides in the car', () => {
  assert.equal(isInCarLabel('Fiesta'), true);
  assert.equal(isInCarLabel('fiesta'), true);
  assert.equal(isInCarLabel('Fixie'), false);
});

test('a crowd report far from a fresh car fix is dropped and a close one snaps to the car', () => {
  const car = point('2026-12-08T10:00:00Z', 45.5, 9.2);
  const close = point('2026-12-08T10:00:30Z', 45.501, 9.2);
  const far = point('2026-12-08T10:01:00Z', 45.6, 9.2);
  const kept = alignWithCar([close, far], [car]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].with_car, true);
  assert.equal(kept[0].lat, car.lat);
  assert.equal(kept[0].lng, car.lng);
});

test('a report stays put when the car has no fix nearby in time', () => {
  const car = point('2026-12-08T06:00:00Z', 45.5, 9.2);
  const tag = point('2026-12-08T10:00:00Z', 45.55, 9.25);
  const kept = alignWithCar([tag], [car]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].with_car, undefined);
  assert.equal(kept[0].lat, tag.lat);
});

test('a teleport that returns home is not a real move', () => {
  const home = point('2026-12-08T10:00:00Z', 45.5, 9.2);
  const spike = point('2026-12-08T10:05:00Z', 45.68, 9.2);
  const back = point('2026-12-08T10:20:00Z', 45.5004, 9.2004);
  const kept = rejectCrowdSpikes([home, spike, back]);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].lat, home.lat);
  assert.equal(kept[1].lat, back.lat);
});

test('in-car trips follow the car and skip the crowd duplicate', () => {
  const car = [
    point('2026-12-08T10:00:00Z', 45.5, 9.2),
    point('2026-12-08T10:10:00Z', 45.52, 9.22),
  ].map((row) => ({ ...row, type: 'move', speed: 40 }));
  const snapped = { ...point('2026-12-08T10:05:00Z', 45.51, 9.21), with_car: true };
  const sessions = composeInCarSessions([snapped], car);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].with_car, true);
  assert.ok(sessions[0].distance_km > 0);
});
