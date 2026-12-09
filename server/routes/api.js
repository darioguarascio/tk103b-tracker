const express = require('express');
const { query } = require('../db');
const { filterPlausiblePositions, buildSessions, gpsFixState } = require('../geo');
const itags = require('../itags');
const niu = require('../niu');
const push = require('../push');
const { mapTiles } = require('../tiles');

const router = express.Router();

const EVENT_TYPES = ['move', 'acc alarm', 'sensor alarm', 'acc off', 'acc on', 'tracker', 'ac alarm'];
const PATH_TYPES = ['move', 'tracker'];
const SESSION_POINT_CAP = 80000;
const SAMPLE_SECONDS = 60;

router.get('/trackers', async (_req, res) => {
  const { rows } = await query(`
    SELECT t.id, t.imei, t.label, t.updated_at,
           c.gps_time AS row_time, c.type AS row_type,
           ST_Y(c.coords) AS row_lat, ST_X(c.coords) AS row_lng,
           v.gps_time AS fix_time, v.type AS fix_type, v.speed AS fix_speed, v.angle AS fix_angle,
           ST_Y(v.coords) AS fix_lat, ST_X(v.coords) AS fix_lng
    FROM tracker t
    LEFT JOIN LATERAL (
      SELECT gps_time, coords, type, speed, angle
      FROM car
      WHERE tracker_id = t.id
      ORDER BY gps_time DESC
      LIMIT 1
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT gps_time, coords, type, speed, angle
      FROM car
      WHERE tracker_id = t.id
        AND coords IS NOT NULL
        AND ST_Y(coords) BETWEEN -90 AND 90
        AND ST_X(coords) BETWEEN -180 AND 180
      ORDER BY gps_time DESC
      LIMIT 1
    ) v ON true
    ORDER BY t.id
  `);
  let tags = [];
  let scooters = [];
  let gpsIcon = null;
  try {
    tags = await itags.listTrackers();
    gpsIcon = await itags.iconFor('gps');
  } catch (err) {
    console.error('itags list error', err);
  }
  try {
    scooters = await niu.listTrackers();
  } catch (err) {
    console.error('niu list error', err);
  }
  res.json([...rows.map((row) => ({
    id: row.id,
    imei: row.imei,
    label: row.label,
    updated_at: row.updated_at,
    ...gpsFixState(row),
    kind: 'gps',
    icon: gpsIcon,
  })), ...tags, ...scooters]);
});

router.get('/positions/latest', async (req, res) => {
  const trackerId = req.query.tracker_id;
  const params = [];
  let filter = '';
  if (trackerId) {
    params.push(trackerId);
    filter = 'WHERE c.tracker_id = $1';
  }

  const { rows } = await query(`
    SELECT DISTINCT ON (c.tracker_id)
      c.id, c.tracker_id, t.imei, t.label,
      c.gps_time, c.date_created, c.type, c.speed, c.angle,
      ST_X(c.coords) AS lng, ST_Y(c.coords) AS lat, c.original
    FROM car c
    JOIN tracker t ON t.id = c.tracker_id
    ${filter}
    ORDER BY c.tracker_id, c.gps_time DESC
  `, params);
  res.json(rows);
});

router.get('/track', async (req, res) => {
  const { tracker_id, from, to, types } = req.query;
  if (!tracker_id) return res.status(400).json({ error: 'tracker_id required' });

  const params = [tracker_id];
  const conditions = ['c.tracker_id = $1', 'c.coords IS NOT NULL'];

  if (from) {
    params.push(from);
    conditions.push(`c.gps_time >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`c.gps_time <= $${params.length}`);
  }
  if (types) {
    const typeList = types.split(',').map((t) => t.trim()).filter(Boolean);
    if (typeList.length) {
      params.push(typeList);
      conditions.push(`c.type = ANY($${params.length})`);
    }
  } else {
    conditions.push(`c.type = 'move'`);
  }

  const { rows } = await query(`
    SELECT c.id, c.gps_time, c.type, c.speed, c.angle,
           ST_X(c.coords) AS lng, ST_Y(c.coords) AS lat
    FROM car c
    WHERE ${conditions.join(' AND ')}
    ORDER BY c.gps_time ASC
    LIMIT 50000
  `, params);
  res.json(rows);
});

router.get('/events', async (req, res) => {
  const { tracker_id, from, to, types } = req.query;
  if (!tracker_id) return res.status(400).json({ error: 'tracker_id required' });

  const params = [tracker_id];
  const conditions = ['c.tracker_id = $1', 'c.coords IS NOT NULL'];

  if (from) {
    params.push(from);
    conditions.push(`c.gps_time >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`c.gps_time <= $${params.length}`);
  }

  if (types) {
    const typeList = types.split(',').map((t) => t.trim()).filter(Boolean);
    if (typeList.length) {
      params.push(typeList);
      conditions.push(`c.type = ANY($${params.length})`);
    }
  } else {
    conditions.push(`c.type <> 'move'`);
  }

  const { rows } = await query(`
    SELECT c.id, c.gps_time, c.type, c.speed, c.angle, c.original,
           ST_X(c.coords) AS lng, ST_Y(c.coords) AS lat
    FROM car c
    WHERE ${conditions.join(' AND ')}
    ORDER BY c.gps_time DESC
    LIMIT 5000
  `, params);
  res.json(filterPlausiblePositions([...rows].reverse()).reverse());
});

async function withCollectedCounts(trackerId, sessions) {
  const stripped = (session, pointCount) => {
    const { count_end: _countEnd, ...rest } = session;
    return { ...rest, point_count: pointCount };
  };
  if (!sessions.length) return sessions;
  try {
    const { rows } = await query(`
      SELECT s.ord::int AS ord, count(c.id)::int AS n
      FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS s(start_at, end_at, ord)
      LEFT JOIN car c
        ON c.tracker_id = $3
       AND c.coords IS NOT NULL
       AND c.type = ANY($4)
       AND c.gps_time >= s.start_at
       AND c.gps_time <= s.end_at
      GROUP BY s.ord
    `, [
      sessions.map((session) => session.start),
      sessions.map((session) => session.count_end || session.end),
      trackerId,
      PATH_TYPES,
    ]);
    const counts = new Map(rows.map((row) => [Number(row.ord), Number(row.n)]));
    return sessions.map((session, index) => {
      const raw = counts.get(index + 1);
      const pointCount = raw > 0 ? raw : (session.point_count || session.points.length);
      return stripped(session, pointCount);
    });
  } catch (err) {
    console.error('point count error', err);
    return sessions.map((session) => stripped(session, session.point_count || session.points.length));
  }
}

router.get('/sessions', async (req, res) => {
  const { tracker_id: trackerId, from, to } = req.query;
  if (!trackerId) return res.status(400).json({ error: 'tracker_id required' });
  if (itags.isItagId(trackerId)) {
    try {
      const grouped = req.query.raw !== '1';
      res.json(await itags.sessions(trackerId, from, to, { grouped }));
    } catch (err) {
      console.error('itag sessions error', err);
      res.status(500).json({ error: 'sessions failed' });
    }
    return;
  }
  if (niu.isNiuId(trackerId)) {
    try {
      res.json(await niu.sessions(trackerId, from, to));
    } catch (err) {
      console.error('niu sessions error', err);
      res.status(500).json({ error: 'sessions failed' });
    }
    return;
  }

  try {
    const params = [trackerId, PATH_TYPES];
    const conditions = [
      'tracker_id = $1',
      'coords IS NOT NULL',
      'type = ANY($2)',
    ];
    if (from) {
      params.push(from);
      conditions.push(`gps_time >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      conditions.push(`gps_time <= $${params.length}`);
    }

    const { rows } = await query(`
      SELECT id, gps_time, type, speed, angle, lat, lng
      FROM (
        SELECT id, gps_time, type, speed, angle, lat, lng
        FROM (
          SELECT DISTINCT ON (bucket)
            id, gps_time, type, speed, angle,
            ST_Y(coords) AS lat, ST_X(coords) AS lng, bucket
          FROM (
            SELECT id, gps_time, type, speed, angle, coords,
                   to_timestamp(floor(extract(epoch FROM gps_time) / ${SAMPLE_SECONDS}) * ${SAMPLE_SECONDS}) AS bucket
            FROM car
            WHERE ${conditions.join(' AND ')}
          ) sampled
          ORDER BY bucket, gps_time
        ) thinned
        ORDER BY gps_time DESC
        LIMIT ${SESSION_POINT_CAP}
      ) recent
      ORDER BY gps_time ASC
    `, params);

    const latestParams = [trackerId];
    const { rows: latestRows } = await query(`
      SELECT id, gps_time, type, speed, angle,
             ST_Y(coords) AS lat, ST_X(coords) AS lng
      FROM car
      WHERE tracker_id = $1 AND coords IS NOT NULL
      ORDER BY gps_time DESC
      LIMIT 1
    `, latestParams);

    const latest = latestRows[0] || null;
    res.json({
      sessions: await withCollectedCounts(trackerId, buildSessions(rows)),
      latest,
      truncated: rows.length >= SESSION_POINT_CAP,
    });
  } catch (err) {
    console.error('sessions error', err);
    res.status(500).json({ error: 'sessions failed' });
  }
});

router.get('/stats', async (req, res) => {
  const trackerId = req.query.tracker_id;
  const params = [];
  let filter = '';
  if (trackerId) {
    params.push(trackerId);
    filter = 'WHERE tracker_id = $1';
  }

  const { rows } = await query(`
    SELECT type, count(*)::int AS count
    FROM car ${filter}
    GROUP BY type
    ORDER BY count DESC
  `, params);
  res.json({ types: EVENT_TYPES, counts: rows });
});

router.get('/range', async (req, res) => {
  const { tracker_id, from, to } = req.query;
  if (itags.isItagId(tracker_id)) {
    res.json(await itags.range(tracker_id));
    return;
  }
  if (niu.isNiuId(tracker_id)) {
    res.json(await niu.range(tracker_id));
    return;
  }
  const params = [];
  const conditions = [];

  if (tracker_id) {
    params.push(tracker_id);
    conditions.push(`tracker_id = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`gps_time >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`gps_time <= $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await query(`
    SELECT min(gps_time) AS min_time, max(gps_time) AS max_time, count(*)::int AS total
    FROM car ${where}
  `, params);
  res.json(rows[0]);
});

async function maxCarId(trackerId) {
  const params = [];
  let where = '';
  if (trackerId) {
    params.push(trackerId);
    where = 'WHERE tracker_id = $1';
  }
  const { rows } = await query(
    `SELECT COALESCE(MAX(id), 0)::int AS id FROM car ${where}`,
    params,
  );
  return rows[0].id;
}

async function fetchLiveRows(trackerId, sinceId) {
  const params = [sinceId];
  let filter = 'c.id > $1';
  if (trackerId) {
    params.push(trackerId);
    filter += ` AND c.tracker_id = $${params.length}`;
  }

  const { rows } = await query(`
    SELECT c.id, c.tracker_id, c.gps_time, c.type, c.speed, c.angle,
           ST_X(c.coords) AS lng, ST_Y(c.coords) AS lat
    FROM car c
    WHERE ${filter}
    ORDER BY c.id ASC
    LIMIT 100
  `, params);

  const out = [];
  for (const row of rows) {
    if (row.lat == null || row.lng == null) continue;
    out.push(row);
  }
  return out;
}

router.get('/map', (_req, res) => {
  res.json(mapTiles());
});

router.get('/push/vapid', (_req, res) => {
  try {
    res.json({ publicKey: push.publicKey() });
  } catch (err) {
    console.error('push key error', err);
    res.status(503).json({ error: 'push unavailable' });
  }
});

router.post('/push/subscribe', async (req, res) => {
  try {
    const { rows } = await query('SELECT COALESCE(MAX(id), 0)::int AS id FROM car');
    res.json(await push.subscribe(req.body, rows[0].id));
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('push subscribe error', err);
    res.status(500).json({ error: 'subscribe failed' });
  }
});

router.post('/push/unsubscribe', async (req, res) => {
  try {
    res.json(await push.unsubscribe(req.body?.endpoint));
  } catch (err) {
    console.error('push unsubscribe error', err);
    res.status(500).json({ error: 'unsubscribe failed' });
  }
});

router.get('/live/poll', async (req, res) => {
  try {
    const trackerId = req.query.tracker_id;
    const sinceId = parseInt(req.query.since_id || '0', 10);
    if (itags.isItagId(trackerId)) {
      res.json(await itags.poll(trackerId, sinceId));
      return;
    }
    if (niu.isNiuId(trackerId)) {
      res.json(await niu.poll(trackerId, sinceId));
      return;
    }
    if (!sinceId) {
      const cursor = await maxCarId(trackerId);
      return res.json({ cursor, rows: [] });
    }
    const rows = await fetchLiveRows(trackerId, sinceId);
    const cursor = rows.length ? rows[rows.length - 1].id : sinceId;
    res.json({ cursor, rows });
  } catch (err) {
    console.error('live poll error', err);
    res.status(500).json({ error: 'poll failed' });
  }
});

router.get('/live', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const trackerId = req.query.tracker_id;
  let lastId = parseInt(req.query.since_id || '0', 10);
  if (!lastId) {
    try {
      lastId = await maxCarId(trackerId);
    } catch (err) {
      console.error('live cursor error', err);
    }
  }

  const send = (row) => {
    res.write(`data: ${JSON.stringify(row)}\n\n`);
  };

  const poll = async () => {
    try {
      const rows = await fetchLiveRows(trackerId, lastId);
      for (const row of rows) {
        lastId = row.id;
        send(row);
      }
    } catch (err) {
      console.error('live poll error', err);
    }
  };

  const interval = setInterval(poll, 2000);
  poll();
  req.on('close', () => clearInterval(interval));
});

module.exports = router;
