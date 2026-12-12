const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mapTiles } = require('../tiles');

test('without a Carto key the map stays on OpenStreetMap through street zoom', () => {
  const tiles = mapTiles('');
  assert.equal(tiles.maxZoom, 19);
  assert.match(tiles.url, /tile\.openstreetmap\.org/);
});

test('a Carto key unlocks street-level zoom', () => {
  const tiles = mapTiles('abc 123');
  assert.equal(tiles.maxZoom, 20);
  assert.match(tiles.url, /dark_all/);
  assert.match(tiles.url, /key=abc%20123/);
});
