import { describe, expect, it } from 'vitest';
import {
  alertPayload,
  defaultAlertSettings,
  normalizeAlertSettings,
  shouldAlert,
} from './alerts';

describe('shouldAlert', () => {
  const settings = defaultAlertSettings();
  settings.enabled = true;

  it('alerts enabled alarm types', () => {
    expect(shouldAlert({ id: 1, type: 'acc on' }, settings)).toBe(true);
    expect(shouldAlert({ id: 2, type: 'acc alarm' }, settings)).toBe(true);
  });

  it('skips movement and heartbeats unless chosen', () => {
    expect(shouldAlert({ id: 3, type: 'move' }, settings)).toBe(false);
    expect(shouldAlert({ id: 4, type: 'tracker' }, settings)).toBe(false);
  });

  it('stays quiet until alerts are turned on', () => {
    expect(shouldAlert({ id: 1, type: 'acc on' }, defaultAlertSettings())).toBe(false);
  });
});

describe('normalizeAlertSettings', () => {
  it('keeps a saved choice and fills the rest', () => {
    const next = normalizeAlertSettings({ enabled: true, types: { move: true } });
    expect(next.enabled).toBe(true);
    expect(next.types.move).toBe(true);
    expect(next.types['acc on']).toBe(true);
  });
});

describe('alertPayload', () => {
  it('tags each event so a repeat replaces the same notice', () => {
    const payload = alertPayload({ id: 9, type: 'acc off', gps_time: '2026-01-01T14:00:00Z', speed: 0 });
    expect(payload.title).toBe('ACC off');
    expect(payload.tag).toBe('tk103b-9');
  });
});
