import { describe, expect, it } from 'vitest';
import {
  eventColor,
  fmtAge,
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
