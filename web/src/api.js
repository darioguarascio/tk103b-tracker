const API = '';

async function request(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    credentials: 'same-origin',
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  if (res.status === 401 && !path.includes('/auth/')) {
    const err = new Error('unauthorized');
    err.status = 401;
    throw err;
  }
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function fetchJson(path) {
  return request(path);
}

export async function postJson(path, body) {
  return request(path, { method: 'POST', body: JSON.stringify(body) });
}

export async function login(password) {
  return request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
}

export async function checkAuth() {
  return request('/api/auth/check');
}

export async function logout() {
  return request('/api/auth/logout', { method: 'POST' });
}

// The tracker clock is fixed two hours ahead of UTC, and that clock is stored as UTC.
export const TRACKER_CLOCK_AHEAD_MS = 2 * 60 * 60 * 1000;

export function gpsDate(iso, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t - aheadMs);
}

export function storedIso(realMs, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  return new Date(realMs + aheadMs).toISOString();
}

export function fmtTime(iso, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const d = gpsDate(iso, aheadMs);
  if (!d) return '—';
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
}

export function fmtKm(km) {
  const n = Number(km);
  if (!Number.isFinite(n)) return '—';
  if (n < 1) return `${Math.round(n * 1000)} m`;
  return `${n.toFixed(n < 10 ? 1 : 0)} km`;
}

export function fmtDuration(sec) {
  const minutes = Math.round(Math.max(0, Number(sec) || 0) / 60);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem ? `${hours} h ${rem} min` : `${hours} h`;
}

export function fmtShort(iso, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const d = gpsDate(iso, aheadMs);
  if (!d) return '—';
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function fmtAge(iso, nowMs = Date.now(), aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const at = gpsDate(iso, aheadMs);
  if (!at) return '—';
  let sec = Math.floor((nowMs - at.getTime()) / 1000);
  if (sec < 0) sec = 0;
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m ${String(rem).padStart(2, '0')}s ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ${String(min % 60).padStart(2, '0')}m ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ${hr % 24}h ago`;
}

export function fmtRelativeAgo(iso, nowMs = Date.now()) {
  return fmtAge(iso, nowMs);
}

export function liveUpdateFreshness(iso, nowMs = Date.now(), aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const at = gpsDate(iso, aheadMs);
  if (!at) return 'unknown';
  const sec = (nowMs - at.getTime()) / 1000;
  if (sec < 30) return 'fresh';
  if (sec < 120) return 'aging';
  return 'stale';
}

export const EVENT_COLORS = {
  move: '#3b82f6',
  'acc alarm': '#ef4444',
  'sensor alarm': '#f97316',
  'acc off': '#eab308',
  'acc on': '#22c55e',
  tracker: '#8b5cf6',
  'ac alarm': '#ec4899',
};

export function eventColor(type) {
  return EVENT_COLORS[type] || '#94a3b8';
}

export const ALL_TYPES = ['move', 'acc alarm', 'sensor alarm', 'acc off', 'acc on', 'tracker', 'ac alarm'];

export const LIVE_TOAST_TYPES = new Set(['acc alarm', 'sensor alarm', 'ac alarm']);

export function isLiveToastType(type) {
  return LIVE_TOAST_TYPES.has(type);
}
