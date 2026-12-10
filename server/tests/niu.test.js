const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const niu = require('../niu');

function withStore(cache, history, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-'));
  const prev = process.env.NIU_DIR;
  process.env.NIU_DIR = dir;
  fs.writeFileSync(path.join(dir, 'niu.cache.json'), JSON.stringify(cache));
  fs.writeFileSync(path.join(dir, 'niu.history.json'), JSON.stringify(history));
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev == null) delete process.env.NIU_DIR;
      else process.env.NIU_DIR = prev;
    });
}

test('a running scooter keeps fixes closer than the car step', async () => {
  const t0 = Date.parse('2026-12-09T10:00:00.000Z');
  const entries = [0, 1, 2].map((i) => ({
    gpsTime: new Date(t0 + i * 15000).toISOString(),
    lat: 45.48 + i * 0.0009,
    lng: 9.2,
    battery: 40,
    speed: 25,
  }));
  await withStore({
    scooters: [{
      sn: 'ABC',
      name: 'samui',
      lat: entries[2].lat,
      lng: 9.2,
      gpsTime: entries[2].gpsTime,
      battery: 40,
      speed: 25,
    }],
  }, { scooters: { ABC: { entries } } }, async () => {
    const data = await niu.sessions('niu:ABC', '2026-12-09T00:00:00.000Z', '2026-12-09T23:59:00.000Z');
    const trip = data.sessions.find((session) => (session.points || []).length >= 3);
    assert.ok(trip);
    assert.equal(trip.points.length, 3);
  });
});

test('lists a scooter with battery and last seen', async () => {
  await withStore({
    scooters: [{
      sn: 'ABC',
      name: 'samui',
      model: 'N-Qi Sport',
      lat: 45.484235,
      lng: 9.200518,
      gpsTime: '2026-12-09T13:50:22.842Z',
      battery: 40,
      speed: 0,
      estimatedMileage: 24,
    }],
  }, { scooters: {} }, async () => {
    const rows = await niu.listTrackers();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'niu:ABC');
    assert.equal(rows[0].kind, 'niu');
    assert.equal(rows[0].label, 'samui');
    assert.equal(rows[0].battery, 40);
    assert.equal(rows[0].estimated_km, 24);
    assert.equal(rows[0].odometer_km, null);
    assert.equal(rows[0].last_seen, '2026-12-09T13:50:22.842Z');
    assert.equal(rows[0].lat, 45.484235);
    const data = await niu.sessions('niu:ABC', '2026-12-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z');
    assert.equal(data.latest.battery, 40);
    assert.equal(data.latest.lat, 45.484235);
    assert.equal(data.sessions.length, 0);
  });
});

test('a ride of saved fixes becomes a trip and new polls continue after the last id', async () => {
  await withStore({
    scooters: [{
      sn: 'ABC',
      name: 'cs1',
      lat: 39.33,
      lng: 16.26,
      gpsTime: '2026-12-09T12:10:00.000Z',
      battery: 70,
      speed: 28,
    }],
  }, {
    scooters: {
      ABC: {
        entries: [
          { gpsTime: '2026-12-09T12:00:00.000Z', lat: 39.32, lng: 16.24, battery: 80, speed: 20 },
          { gpsTime: '2026-12-09T12:05:00.000Z', lat: 39.325, lng: 16.25, battery: 76, speed: 24 },
          { gpsTime: '2026-12-09T12:06:00.000Z', lat: 39.32505, lng: 16.25, battery: 74, speed: 10 },
        ],
      },
    },
  }, async () => {
    const data = await niu.sessions('niu:ABC', '2026-12-09T00:00:00.000Z', '2026-12-09T23:59:00.000Z');
    assert.equal(data.sessions.length, 1);
    assert.ok(data.sessions[0].distance_km > 0);
    assert.equal(data.sessions[0].points[0].battery, 80);
    assert.equal(data.sessions[0].points[data.sessions[0].points.length - 1].battery, 70);
    assert.deepEqual(data.sessions[0].batteries.map((sample) => sample.battery), [80, 76, 74, 70]);
    assert.ok(data.sessions[0].points.every((point) => point.battery !== 74));
    assert.equal(data.latest.battery, 70);
    const boot = await niu.poll('niu:ABC', 0);
    assert.equal(boot.rows.length, 0);
    const page = await niu.poll('niu:ABC', Date.parse('2026-12-09T12:06:00.000Z'));
    assert.equal(page.rows.length, 1);
    assert.equal(page.rows[0].battery, 70);
  });
});

test('a cloud ride keeps its distance and is skipped once polled points cover it', async () => {
  const ride = {
    id: 'ride-1',
    start: '2026-12-09T08:00:00.000Z',
    end: '2026-12-09T08:15:00.000Z',
    startLat: 45.48,
    startLng: 9.20,
    endLat: 45.50,
    endLng: 9.22,
    distanceM: 5546,
    durationS: 920,
    avgKmh: 25.16,
  };
  await withStore({
    scooters: [{
      sn: 'ABC',
      name: 'samui',
      lat: 45.50,
      lng: 9.22,
      gpsTime: '2026-12-09T09:00:00.000Z',
      battery: 40,
      odometerKm: 5594.893,
      batteryHealth: 99.9,
      temperature: 11,
      charging: false,
      locked: false,
      lastRide: ride,
      rides: [ride],
    }],
  }, { scooters: {} }, async () => {
    const rows = await niu.listTrackers();
    assert.equal(rows[0].odometer_km, 5594.893);
    assert.equal(rows[0].battery_health, 99.9);
    assert.equal(rows[0].temperature, 11);
    const data = await niu.sessions('niu:ABC', '2026-12-09T00:00:00.000Z', '2026-12-09T23:59:00.000Z');
    assert.equal(data.sessions.length, 1);
    assert.equal(data.sessions[0].distance_km, 5.5);
    assert.equal(data.sessions[0].duration_s, 920);
    assert.equal(data.sessions[0].points.length, 2);
  });
});
