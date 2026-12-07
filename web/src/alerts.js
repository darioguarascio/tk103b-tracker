import { fmtTime } from './api';

const STORAGE_KEY = 'tk103b-alerts';

export const ALERT_TYPES = [
  { id: 'acc alarm', label: 'ACC alarm' },
  { id: 'sensor alarm', label: 'Sensor alarm' },
  { id: 'ac alarm', label: 'Power alarm' },
  { id: 'acc on', label: 'ACC on' },
  { id: 'acc off', label: 'ACC off' },
  { id: 'move', label: 'Movement' },
];

export function defaultAlertSettings() {
  return {
    enabled: false,
    types: {
      'acc alarm': true,
      'sensor alarm': true,
      'ac alarm': true,
      'acc on': true,
      'acc off': true,
      move: false,
    },
  };
}

export function loadAlertSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return normalizeAlertSettings(raw);
  } catch {
    return defaultAlertSettings();
  }
}

export function saveAlertSettings(settings) {
  const next = normalizeAlertSettings(settings);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function normalizeAlertSettings(raw) {
  const base = defaultAlertSettings();
  const types = { ...base.types };
  for (const item of ALERT_TYPES) {
    if (typeof raw?.types?.[item.id] === 'boolean') types[item.id] = raw.types[item.id];
  }
  return { enabled: Boolean(raw?.enabled), types };
}

export function shouldAlert(row, settings) {
  if (!settings?.enabled || !row?.id || !row?.type) return false;
  return Boolean(settings.types?.[row.type]);
}

export function alertPayload(row) {
  if (!row?.type) return null;
  const label = ALERT_TYPES.find((item) => item.id === row.type)?.label || row.type;
  const when = fmtTime(row.gps_time);
  const speed = Number(row.speed);
  const body = Number.isFinite(speed) && speed > 0 ? `${when} · ${Math.round(speed)} km/h` : when;
  return { title: label, body, tag: `tk103b-${row.id}` };
}

export function showAlert(row) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const payload = alertPayload(row);
  if (!payload) return false;
  const note = new Notification(payload.title, { body: payload.body, tag: payload.tag });
  note.onclick = () => {
    window.focus();
    note.close();
  };
  return true;
}
