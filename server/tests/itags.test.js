const test = require('node:test');
const assert = require('node:assert/strict');
const { displayName, nameRecord, pointsFor, isItagId } = require('../itags');
const { buildSessions } = require('../geo');

test('isItagId recognizes tag tracker ids', () => {
  assert.equal(isItagId('itag:abc'), true);
  assert.equal(isItagId('12'), false);
});

test('displayName prefers the names file', () => {
  const tag = { id: 'e4d7ab52-b63e-4ece-ab08-75f41db2d071', name: 'Accessory 75F41DB2' };
  assert.equal(displayName(tag, { '75F41DB2': 'Fiesta' }), 'Fiesta');
  assert.equal(displayName(tag, { '75F41DB2': { name: 'Fiesta', icon: '🚗' } }), 'Fiesta');
  assert.deepEqual(nameRecord({ '75F41DB2': { name: 'Fiesta', icon: '🚗' } }, '75F41DB2'), { name: 'Fiesta', icon: '🚗' });
  assert.equal(displayName(tag, {}), 'AirTag 75F41DB2');
  assert.equal(displayName({ ...tag, model: 'iPod9,1' }, {}), 'iPod touch 75F41DB2');
});

test('pointsFor keeps sightings and the newer cache fix', () => {
  const points = pointsFor(
    { lastUpdate: '2026-10-07T12:00:00Z', latitude: 45.5, longitude: 9.2, battery: 'Low' },
    {
      entries: [
        { recordedAt: '2026-10-07T08:00:00Z', latitude: 45.4, longitude: 9.1, battery: 'Full' },
        { recordedAt: '2026-10-07T08:00:00Z', latitude: 45.4, longitude: 9.1, battery: 'Full' },
      ],
    },
  );
  assert.equal(points.length, 2);
  assert.equal(points[1].lat, 45.5);
  assert.equal(points[0].battery, 'Full');
  assert.equal(points[1].battery, 'Low');
  assert.equal(points[0].type, 'tracker');
});

test('a short move in one day stays on the tag path', () => {
  const points = pointsFor(null, {
    entries: [
      { recordedAt: '2026-12-08T08:00:00Z', latitude: 45.49, longitude: 9.15 },
      { recordedAt: '2026-12-08T10:00:00Z', latitude: 45.4904, longitude: 9.15 },
    ],
  });
  const sessions = buildSessions(points, {
    gapMs: 24 * 60 * 60 * 1000,
    allowShort: true,
    stepKm: 0.05,
    keepEnd: true,
  });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].points.length, 2);
});

test('sparse sightings in one day become one track', () => {
  const points = pointsFor(null, {
    entries: [
      { recordedAt: '2026-10-07T08:00:00Z', latitude: 45.49, longitude: 9.15 },
      { recordedAt: '2026-10-07T14:00:00Z', latitude: 45.55, longitude: 9.22 },
    ],
  });
  const sessions = buildSessions(points, { gapMs: 24 * 60 * 60 * 1000, allowShort: true });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].points.length, 2);
});
