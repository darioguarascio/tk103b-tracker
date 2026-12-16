import { describe, expect, it } from 'vitest';
import {
  isPlausibleStep,
  isStationaryMove,
  advancePlaybackFrame,
  bearingDeg,
  batteryHistory,
  batterySeries,
  batteryTripText,
  panBatteryWindow,
  zoomBatteryWindow,
  buildSessions,
  extendSessions,
  segmentTrack,
  trackDirections,
  fixAgeColor,
  fixAgeEnds,
  fixAgeScale,
  neighborFixes,
  replayTail,
  sessionVisible,
  tripColor,
  DATE_WINDOWS,
  presetWindow,
  windowRange,
} from './geo';

function move(id, time, lat, lng, speed = 40) {
  return {
    id,
    type: 'move',
    gps_time: time,
    lat,
    lng,
    speed,
    angle: 90,
  };
}

describe('isStationaryMove', () => {
  it('detects zero-speed moves', () => {
    expect(isStationaryMove({ type: 'move', speed: 0 })).toBe(true);
    expect(isStationaryMove({ type: 'move', speed: 10 })).toBe(false);
    expect(isStationaryMove({ type: 'acc on', speed: 0 })).toBe(false);
  });
});

describe('advancePlaybackFrame', () => {
  it('skips parked runs in one step while playing', () => {
    const track = [
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:01:00Z', 45, 9, 0),
      move(3, '2026-01-01T10:02:00Z', 45, 9, 0),
      move(4, '2026-01-01T10:03:00Z', 45.01, 9, 25),
    ];
    expect(advancePlaybackFrame(track, 0)).toBe(3);
    expect(advancePlaybackFrame(track, 1)).toBe(3);
  });

  it('steps one moving fix at a time', () => {
    const track = [
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:01:00Z', 45.01, 9, 25),
    ];
    expect(advancePlaybackFrame(track, 0)).toBe(1);
  });
});

describe('segmentTrack', () => {
  it('keeps coords and breaks on long gaps', () => {
    const points = [
      move(1, '2026-01-01T10:00:00Z', 45, 9, 0),
      move(2, '2026-01-01T10:01:00Z', 45.001, 9, 0),
      move(3, '2026-01-01T12:00:00Z', 45.1, 9.1, 40),
    ];
    const segments = segmentTrack(points);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toHaveLength(2);
    expect(segments[1]).toHaveLength(1);
  });
});

describe('isPlausibleStep', () => {
  it('rejects impossible short-interval jumps', () => {
    const a = move(1, '2026-01-01T10:00:00Z', 45, 9);
    const b = move(2, '2026-01-01T10:00:02Z', 46, 10);
    expect(isPlausibleStep(a, b)).toBe(false);
  });
});

describe('buildSessions', () => {
  it('keeps a short stop inside one trip and splits a long pause', () => {
    const points = [
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:02:00Z', 45.002, 9, 30),
      move(3, '2026-01-01T10:04:00Z', 45.004, 9, 30),
      move(4, '2026-01-01T10:09:00Z', 45.004, 9, 0),
      move(5, '2026-01-01T10:12:00Z', 45.006, 9, 28),
      move(6, '2026-01-01T11:00:00Z', 45.02, 9, 40),
      move(7, '2026-01-01T11:03:00Z', 45.024, 9, 40),
    ];
    const sessions = buildSessions(points);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].points.length).toBeGreaterThan(1);
    expect(sessions[0].distance_km).toBeGreaterThan(0);
    expect(sessions[1].start).toBe('2026-01-01T11:00:00.000Z');
  });

  it('groups parked jitter as one stop with a start and end', () => {
    const points = [];
    for (let i = 0; i < 40; i++) {
      points.push(move(i + 1, new Date(Date.UTC(2026, 0, 1, 8, i, 0)).toISOString(), 45, 9.0001, 0));
    }
    const sessions = buildSessions(points);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].kind).toBe('park');
    expect(sessions[0].start).toBe('2026-01-01T08:00:00.000Z');
    expect(sessions[0].end).toBe('2026-01-01T08:39:00.000Z');
    expect(sessions[0].point_count).toBe(40);
  });
});

describe('extendSessions', () => {
  it('does not draw a backlog of old fixes onto the live trip', () => {
    const sessions = buildSessions([
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:03:00Z', 45.004, 9, 30),
    ]);
    const next = extendSessions(
      sessions,
      move(3, '2026-01-01T08:00:00Z', 44, 8, 50),
      Date.parse('2026-01-01T10:10:00Z'),
    );
    expect(next).toHaveLength(1);
    expect(next[0].points.at(-1).id).toBe(2);
  });

  it('starts a new trip after a long pause when the car moves again', () => {
    const sessions = buildSessions([
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:03:00Z', 45.004, 9, 30),
    ]);
    const next = extendSessions(
      sessions,
      move(3, '2026-01-01T10:40:00Z', 45.01, 9, 35),
      Date.parse('2026-01-01T10:40:30Z'),
    );
    expect(next).toHaveLength(2);
  });

  it('counts a live fix that is too close to draw', () => {
    const sessions = buildSessions([
      move(1, '2026-01-01T10:00:00Z', 45, 9, 30),
      move(2, '2026-01-01T10:03:00Z', 45.004, 9, 30),
    ]);
    const next = extendSessions(
      sessions,
      move(3, '2026-01-01T10:04:00Z', 45.0041, 9, 5),
      Date.parse('2026-01-01T10:04:30Z'),
    );
    expect(next[0].points.length).toBe(sessions[0].points.length);
    expect(next[0].point_count).toBe(sessions[0].point_count + 1);
  });

  it('keeps the battery percent of a live fix that is too close to draw', () => {
    const sessions = buildSessions([
      { ...move(1, '2026-01-01T10:00:00Z', 45, 9, 30), battery: 80 },
      { ...move(2, '2026-01-01T10:03:00Z', 45.004, 9, 30), battery: 76 },
    ]);
    const next = extendSessions(
      sessions,
      { ...move(3, '2026-01-01T10:04:00Z', 45.0041, 9, 5), battery: 74 },
      Date.parse('2026-01-01T10:04:30Z'),
      undefined,
      undefined,
      0.05,
    );
    expect(next[0].points.some((point) => point.battery === 74)).toBe(false);
    expect(next[0].batteries.map((sample) => sample.battery)).toEqual([80, 76, 74]);
  });

  it('extends a parking stop when the car is still there', () => {
    const sessions = buildSessions([
      move(1, '2026-01-01T08:00:00Z', 45, 9, 0),
      move(2, '2026-01-01T08:10:00Z', 45, 9, 0),
    ]);
    const next = extendSessions(
      sessions,
      move(3, '2026-01-01T09:10:00Z', 45.0001, 9, 0),
      Date.parse('2026-01-01T09:10:30Z'),
    );
    expect(next).toHaveLength(1);
    expect(next[0].kind).toBe('park');
    expect(next[0].end).toBe('2026-01-01T09:10:00.000Z');
    expect(next[0].point_count).toBe(sessions[0].point_count + 1);
  });
});

describe('trackDirections', () => {
  it('points arrows north along a northbound path', () => {
    const points = [
      move(1, '2026-01-01T10:00:00Z', 45, 9),
      move(2, '2026-01-01T10:05:00Z', 45.01, 9),
      move(3, '2026-01-01T10:10:00Z', 45.02, 9),
    ];
    const marks = trackDirections(points, 2);
    expect(marks.length).toBe(2);
    expect(marks[0].lat).toBeGreaterThan(45);
    expect(marks[0].lat).toBeLessThan(marks[1].lat);
    expect(marks[0].bearing).toBeGreaterThan(-5);
    expect(marks[0].bearing).toBeLessThan(5);
  });

  it('returns no arrows for a single point', () => {
    expect(trackDirections([move(1, '2026-01-01T10:00:00Z', 45, 9)], 3)).toEqual([]);
  });
});

describe('bearingDeg', () => {
  it('faces east when longitude increases', () => {
    const deg = bearingDeg({ lat: 45, lng: 9 }, { lat: 45, lng: 9.01 });
    expect(deg).toBeGreaterThan(85);
    expect(deg).toBeLessThan(95);
  });
});

describe('neighborFixes', () => {
  const points = [
    { id: 1, lat: 1, lng: 1 },
    { id: 2, lat: null, lng: null },
    { id: 3, lat: 3, lng: 3 },
    { id: 4, lat: 4, lng: 4 },
  ];

  it('keeps the selected fix and the neighbors that have a position', () => {
    const line = [
      { id: 1, lat: 1, lng: 1 },
      { id: 2, lat: 2, lng: 2 },
      { id: 3, lat: 3, lng: 3 },
    ];
    expect(neighborFixes(line, 1).map((p) => p.id)).toEqual([1, 2, 3]);
    expect(neighborFixes(points, 2).map((p) => p.id)).toEqual([3, 4]);
    expect(neighborFixes(points, 3).map((p) => p.id)).toEqual([3, 4]);
    expect(neighborFixes(points, 1)).toEqual([]);
  });
});

describe('fixAgeEnds', () => {
  it('names the oldest and newest fix in the set', () => {
    expect(fixAgeEnds([
      { gps_time: '2026-12-11T08:00:00Z' },
      { gps_time: '2026-12-09T08:00:00Z' },
      { gps_time: 'not-a-time' },
      { gps_time: '2026-12-13T08:00:00Z' },
    ])).toEqual({
      oldest: '2026-12-09T08:00:00Z',
      newest: '2026-12-13T08:00:00Z',
    });
  });
});

describe('replayTail', () => {
  const points = [
    { id: 0, lat: 0, lng: 0 },
    { id: 1, lat: null, lng: null },
    { id: 2, lat: 2, lng: 2 },
    { id: 3, lat: 3, lng: 3 },
    { id: 4, lat: 4, lng: 4 },
  ];

  it('walks back from the selected fix and skips a hop with no position', () => {
    expect(replayTail(points, 4, 4).map((seg) => [seg.hop, seg.from.id, seg.to.id])).toEqual([
      [2, 2, 3],
      [1, 3, 4],
    ]);
  });
});

describe('fixAgeColor', () => {
  it('runs from blue for the oldest fix to red for the newest', () => {
    expect(fixAgeColor(0)).toBe('hsl(222 78% 46%)');
    expect(fixAgeColor(1)).toBe('hsl(0 78% 46%)');
    const color = fixAgeScale([
      { gps_time: '2026-12-09T08:00:00Z' },
      { gps_time: '2026-12-11T08:00:00Z' },
      { gps_time: '2026-12-13T08:00:00Z' },
    ]);
    expect(color({ gps_time: '2026-12-09T08:00:00Z' })).toBe('hsl(222 78% 46%)');
    expect(color({ gps_time: '2026-12-13T08:00:00Z' })).toBe('hsl(0 78% 46%)');
    expect(color({ gps_time: '2026-12-11T08:00:00Z' })).not.toBe(color({ gps_time: '2026-12-09T08:00:00Z' }));
  });
});

describe('sessionVisible', () => {
  it('keeps parked stops and trips apart', () => {
    const park = { kind: 'park' };
    const trip = { kind: 'trip' };
    expect(sessionVisible(park, 'all')).toBe(true);
    expect(sessionVisible(trip, 'all')).toBe(true);
    expect(sessionVisible(park, 'park')).toBe(true);
    expect(sessionVisible(trip, 'park')).toBe(false);
    expect(sessionVisible(trip, 'trip')).toBe(true);
    expect(sessionVisible(park, 'trip')).toBe(false);
    expect(sessionVisible({ kind: 'raw' }, 'all')).toBe(false);
  });
});

describe('tripColor', () => {
  it('keeps the same color as a trip grows and differs for the next trip', () => {
    expect(tripColor({ id: '10-20' })).toBe(tripColor({ id: '10-40' }));
    expect(tripColor({ id: '10-20' })).not.toBe(tripColor({ id: '11-20' }));
  });
});

describe('battery chart window', () => {
  it('zooms around the pointer and pans inside the trip', () => {
    expect(zoomBatteryWindow({ lo: 0, hi: 1 }, 0.5, 0.5)).toEqual({ lo: 0.25, hi: 0.75 });
    expect(zoomBatteryWindow({ lo: 0, hi: 1 }, 0, 0.5)).toEqual({ lo: 0, hi: 0.5 });
    expect(zoomBatteryWindow({ lo: 0.25, hi: 0.75 }, 0.5, 2)).toEqual({ lo: 0, hi: 1 });
    const panned = panBatteryWindow({ lo: 0.2, hi: 0.4 }, 0.1);
    expect(panned.lo).toBeCloseTo(0.3);
    expect(panned.hi).toBeCloseTo(0.5);
    const held = panBatteryWindow({ lo: 0.8, hi: 1 }, 0.1);
    expect(held.lo).toBeCloseTo(0.8);
    expect(held.hi).toBeCloseTo(1);
  });
});

describe('batteryHistory', () => {
  it('joins ride and parked readings in time and drops a repeated sample', () => {
    expect(batteryHistory([
      {
        kind: 'park',
        batteries: [
          { gps_time: '2026-12-09T18:00:00.000Z', battery: 40 },
          { gps_time: '2026-12-09T19:00:00.000Z', battery: 70 },
        ],
      },
      {
        batteries: [
          { gps_time: '2026-12-09T12:00:00.000Z', battery: 80 },
          { gps_time: '2026-12-09T12:00:00.000Z', battery: 80 },
          { gps_time: '2026-12-09T12:10:00.000Z', battery: 70 },
        ],
      },
    ]).map((sample) => sample.battery)).toEqual([80, 70, 40, 70]);
  });
});

describe('batteryTripText', () => {
  it('reports the drop and the percent per kilometre', () => {
    expect(batteryTripText({
      distance_km: 5.5,
      points: [{ battery: 80 }, { battery: 76 }, { battery: 70 }],
    })).toBe('10% used · 1.8%/km');
  });

  it('uses the stored samples when the drawn path dropped one', () => {
    expect(batteryTripText({
      distance_km: 5.5,
      batteries: [
        { gps_time: '2026-12-09T12:00:00.000Z', battery: 80 },
        { gps_time: '2026-12-09T12:06:00.000Z', battery: 74 },
        { gps_time: '2026-12-09T12:10:00.000Z', battery: 70 },
      ],
      points: [{ battery: 80 }, { battery: 70 }],
    })).toBe('10% used · 1.8%/km');
    expect(batterySeries({
      batteries: [
        { gps_time: '2026-12-09T12:00:00.000Z', battery: 80 },
        { gps_time: '2026-12-09T12:06:00.000Z', battery: 74 },
      ],
    }).map((sample) => sample.battery)).toEqual([80, 74]);
  });

  it('stays quiet when the pack did not drop', () => {
    expect(batteryTripText({
      distance_km: 2,
      points: [{ battery: 40 }, { battery: 41 }],
    })).toBe('');
    expect(batteryTripText({ kind: 'park', distance_km: 0, points: [{ battery: 80 }, { battery: 70 }] })).toBe('');
  });
});

describe('windowRange', () => {
  it('clamps start to rangeMin', () => {
    const end = '2026-06-15T12:00:00Z';
    const min = '2026-06-10T00:00:00Z';
    const { start } = windowRange(30, end, min);
    expect(start.getTime()).toBe(new Date(min).getTime());
  });
});

describe('presetWindow', () => {
  it('ends today even when the last fix is older', () => {
    const { start, end } = presetWindow(1, '2026-10-07T12:00:00Z');
    const today = new Date();
    expect(end.getFullYear()).toBe(today.getFullYear());
    expect(end.getMonth()).toBe(today.getMonth());
    expect(end.getDate()).toBe(today.getDate());
    expect(end.getHours()).toBe(23);
    expect(end.getMinutes()).toBe(59);
    expect(start.getDate()).toBe(today.getDate());
    expect(start.getHours()).toBe(0);
  });

  it('offers the last year as 365 days', () => {
    expect(DATE_WINDOWS.find((w) => w.id === '1y')?.days).toBe(365);
  });

  it('starts all history at the first stored fix', () => {
    expect(DATE_WINDOWS.find((w) => w.id === 'all')?.all).toBe(true);
    const min = '2020-03-04T08:15:00.000Z';
    const { start, end } = presetWindow(null, min);
    expect(start.toISOString()).toBe(min);
    expect(end.getHours()).toBe(23);
    expect(end.getMinutes()).toBe(59);
  });

  it('counts calendar days back from today', () => {
    const { start, end } = presetWindow(7);
    const expected = new Date(end);
    expected.setDate(expected.getDate() - 6);
    expected.setHours(0, 0, 0, 0);
    expect(start.getTime()).toBe(expected.getTime());
  });
});
