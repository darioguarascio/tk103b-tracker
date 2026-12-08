const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk103b-push-'));
process.env.PUSH_DIR = dir;

const push = require('../push');

const subscription = {
  endpoint: 'https://push.example/device',
  keys: { p256dh: 'key', auth: 'auth' },
};

test('a new browser is not told about events from before it subscribed', async () => {
  await push.subscribe({
    subscription,
    types: { 'acc alarm': true, 'acc on': true, move: false },
  }, 10);

  const sent = [];
  const result = await push.dispatchOnce(async () => [
    { id: 10, type: 'acc alarm', gps_time: '2026-12-08T10:00:00Z', speed: 0, label: 'Car' },
    { id: 11, type: 'move', gps_time: '2026-12-08T10:01:00Z', speed: 30, label: 'Car' },
    { id: 12, type: 'tracker', gps_time: '2026-12-08T10:02:00Z', speed: 0, label: 'Car' },
    { id: 13, type: 'acc on', gps_time: '2026-12-08T10:03:00Z', speed: 0, label: 'Car' },
  ], async (_sub, payload) => {
    sent.push(payload);
  });

  assert.equal(result.sent, 1);
  assert.equal(sent[0].title, 'ACC on');
  assert.equal(sent[0].tag, 'tk103b-13');
  assert.equal(sent[0].label, 'Car');
  assert.equal(sent[0].lat, undefined);
  assert.equal(push.loadSubscriptions()[0].sinceId, 13);

  await push.subscribe({
    subscription,
    types: { 'acc alarm': true, move: true },
  }, 99);
  assert.equal(push.loadSubscriptions()[0].sinceId, 13);
  assert.equal(push.loadSubscriptions()[0].types.move, true);

  const gone = [];
  await push.dispatchOnce(async () => [
    { id: 14, type: 'move', gps_time: '2026-12-08T11:00:00Z', speed: 10, label: 'Car' },
  ], async () => {
    const err = new Error('gone');
    err.statusCode = 410;
    throw err;
  });
  assert.equal(push.loadSubscriptions().length, 0);
  assert.equal(gone.length, 0);
});
