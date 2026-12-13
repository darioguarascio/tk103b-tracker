import { describe, expect, it } from 'vitest';
import {
  eventColor,
  fmtAge,
  fmtAgo,
  fmtSeen,
  fleetTrackers,
  sortTrackersByLastSeen,
  gpsDate,
  isLiveToastType,
  liveUpdateFreshness,
} from './api';

describe('gpsDate', () => {
  it('removes the tracker clock offset', () => {
    expect(gpsDate('2026-01-01T14:00:00Z').toISOString()).toBe('2026-01-01T12:00:00.000Z');
  });

  it('keeps real UTC when the offset is zero', () => {
    expect(gpsDate('2026-10-07T12:00:00.000Z', 0).toISOString()).toBe('2026-10-07T12:00:00.000Z');
    expect(fmtAge('2026-10-07T11:59:00.000Z', Date.parse('2026-10-07T12:00:00.000Z'), 0)).toBe('1m 00s ago');
  });
});

describe('fmtAge', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');

  it('counts seconds from the corrected fix time', () => {
    expect(fmtAge('2026-01-01T13:59:58Z', now)).toBe('2s ago');
    expect(fmtAge('2026-01-01T13:58:30Z', now)).toBe('1m 30s ago');
  });

  it('does not freeze a future tracker clock at just now', () => {
    expect(fmtAge('2026-01-01T14:00:00Z', now)).toBe('0s ago');
  });

  it('handles missing value', () => {
    expect(fmtAge(null, now)).toBe('—');
  });
});

describe('fmtAgo', () => {
  const now = Date.parse('2026-12-13T08:00:00Z');

  it('says how long ago a fix was', () => {
    expect(fmtAgo('2026-12-09T08:00:00Z', now, 0)).toBe('4 days ago');
    expect(fmtAgo('2026-12-13T07:24:00Z', now, 0)).toBe('36 minutes ago');
    expect(fmtAgo('2026-12-12T08:00:00Z', now, 0)).toBe('1 day ago');
    expect(fmtAgo('2026-12-13T07:59:30Z', now, 0)).toBe('just now');
  });

  it('applies the tracker clock offset', () => {
    const stored = new Date(Date.parse('2026-12-09T08:00:00Z') + 2 * 60 * 60 * 1000).toISOString();
    expect(fmtAgo(stored, now)).toBe('4 days ago');
  });

  it('returns nothing when the time is missing', () => {
    expect(fmtAgo(null, now)).toBe('');
  });
});

describe('fmtSeen', () => {
  const now = new Date(2026, 11, 9, 9, 25, 0).getTime();

  it('says today with the clock and how long ago', () => {
    const iso = new Date(2026, 11, 9, 9, 10, 0).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('today at 09:10 · 15m ago');
  });

  it('says yesterday at the clock time', () => {
    const iso = new Date(2026, 11, 8, 10, 1, 0).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('yesterday at 10:01 · 23h 24m ago');
  });

  it('names the weekday inside the last week', () => {
    const iso = new Date(2026, 11, 7, 7, 40, 0).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('Monday at 07:40 · 2d ago');
  });

  it('uses the date after a week', () => {
    const iso = new Date(2026, 11, 2, 9, 14, 0).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('2 Dec at 09:14 · 7d ago');
  });

  it('adds the year when it is not this year', () => {
    const iso = new Date(2025, 9, 5, 9, 55, 0).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('5 Oct 2025 at 09:55 · 1y ago');
  });

  it('says just now under a minute', () => {
    const iso = new Date(2026, 11, 9, 9, 24, 40).toISOString();
    expect(fmtSeen(iso, now, 0)).toBe('today at 09:24 · just now');
  });

  it('applies the tracker clock offset', () => {
    const real = new Date(2026, 11, 9, 9, 10, 0).getTime();
    const stored = new Date(real + 2 * 60 * 60 * 1000).toISOString();
    expect(fmtSeen(stored, now)).toBe('today at 09:10 · 15m ago');
  });

  it('handles a missing time', () => {
    expect(fmtSeen(null, now)).toBe('—');
  });
});

describe('sortTrackersByLastSeen', () => {
  it('puts the newest real sighting first and a missing one last', () => {
    const rows = sortTrackersByLastSeen([
      { label: 'Old', kind: 'itag', last_seen: '2026-12-08T10:01:00Z' },
      { label: 'None', kind: 'itag', last_seen: null },
      { label: 'Car', kind: 'gps', last_seen: '2026-12-09T11:20:00Z' },
      { label: 'Tag', kind: 'itag', last_seen: '2026-12-09T09:30:00Z' },
    ]);
    expect(rows.map((row) => row.label)).toEqual(['Tag', 'Car', 'Old', 'None']);
  });

  it('keeps a scooter clock in real UTC', () => {
    const rows = sortTrackersByLastSeen([
      { label: 'Scooter', kind: 'niu', last_seen: '2026-12-09T12:00:00Z' },
      { label: 'Car', kind: 'gps', last_seen: '2026-12-09T13:30:00Z' },
    ]);
    expect(rows.map((row) => row.label)).toEqual(['Scooter', 'Car']);
  });
});

describe('fleetTrackers', () => {
  const rows = [
    { label: 'Cargo', kind: 'itag', code: 'ABCD', battery: 'Low', last_seen: '2026-12-09T09:00:00Z' },
    { label: 'samui', kind: 'niu', model: 'N-Qi Sport', battery: 40, last_seen: '2026-12-09T12:00:00Z' },
    { label: 'Car', kind: 'gps', battery: null, last_seen: '2026-12-09T13:30:00Z' },
  ];

  it('filters by type and by name or code', () => {
    expect(fleetTrackers(rows, { kind: 'niu' }).map((row) => row.label)).toEqual(['samui']);
    expect(fleetTrackers(rows, { query: 'abcd' }).map((row) => row.label)).toEqual(['Cargo']);
  });

  it('sorts by name or by battery', () => {
    expect(fleetTrackers(rows, { sort: 'name' }).map((row) => row.label)).toEqual(['Car', 'Cargo', 'samui']);
    expect(fleetTrackers(rows, { sort: 'battery' }).map((row) => row.label)).toEqual(['samui', 'Cargo', 'Car']);
  });
});

describe('liveUpdateFreshness', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');

  it('classifies recent updates as fresh', () => {
    expect(liveUpdateFreshness('2026-01-01T13:59:50Z', now)).toBe('fresh');
  });

  it('classifies old updates as stale', () => {
    expect(liveUpdateFreshness('2026-01-01T13:57:00Z', now)).toBe('stale');
  });
});

describe('eventColor', () => {
  it('returns known colors', () => {
    expect(eventColor('move')).toBe('#3b82f6');
  });

  it('falls back for unknown types', () => {
    expect(eventColor('unknown')).toBe('#94a3b8');
  });
});

describe('isLiveToastType', () => {
  it('flags alarm types', () => {
    expect(isLiveToastType('acc alarm')).toBe(true);
    expect(isLiveToastType('move')).toBe(false);
  });
});
