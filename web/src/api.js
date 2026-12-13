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

export function fmtSince(prevIso, iso) {
  const start = Date.parse(prevIso);
  const end = Date.parse(iso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const sec = Math.round((end - start) / 1000);
  if (sec < 60) return `+${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `+${min} min`;
  const hours = Math.floor(min / 60);
  const rem = min % 60;
  if (hours < 48) return rem ? `+${hours} h ${rem} min` : `+${hours} h`;
  return `+${Math.round(hours / 24)} d`;
}

export function fmtFixStamp(iso, prevIso, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const when = gpsDate(iso, aheadMs);
  const absolute = when
    ? when.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    : '—';
  const gap = prevIso ? fmtSince(prevIso, iso) : '';
  return gap ? `${absolute} · ${gap}` : absolute;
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

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clockHm(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function agoPhrase(sec) {
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return min === 1 ? '1m ago' : `${min}m ago`;
  const hr = Math.floor(min / 60);
  const rem = min % 60;
  if (hr < 24) {
    const hours = hr === 1 ? '1h' : `${hr}h`;
    return rem ? `${hours} ${rem}m ago` : `${hours} ago`;
  }
  const days = Math.floor(hr / 24);
  if (days < 14) return days === 1 ? '1d ago' : `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return weeks === 1 ? '1w ago' : `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (days < 365) return months === 1 ? '1mo ago' : `${months}mo ago`;
  const years = Math.floor(days / 365);
  return years === 1 ? '1y ago' : `${years}y ago`;
}

function whenPhrase(at, now) {
  const dayAt = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  const dayNow = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.round((dayNow - dayAt) / 86400000);
  const time = clockHm(at);
  if (dayDiff <= 0) return `today at ${time}`;
  if (dayDiff === 1) return `yesterday at ${time}`;
  if (dayDiff < 7) return `${WEEKDAYS[at.getDay()]} at ${time}`;
  const date = `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  const stamped = at.getFullYear() === now.getFullYear() ? date : `${date} ${at.getFullYear()}`;
  return `${stamped} at ${time}`;
}

export function sortTrackersByLastSeen(trackers) {
  const seen = (tracker) => {
    const at = gpsDate(tracker?.last_seen, tracker?.kind === 'itag' || tracker?.kind === 'niu' ? 0 : TRACKER_CLOCK_AHEAD_MS);
    return at ? at.getTime() : Number.NEGATIVE_INFINITY;
  };
  return [...(trackers || [])].sort((a, b) => {
    const delta = seen(b) - seen(a);
    if (delta) return delta;
    return String(a?.label || '').localeCompare(String(b?.label || ''));
  });
}

function trackerKind(tracker) {
  return tracker?.kind === 'itag' || tracker?.kind === 'niu' ? tracker.kind : 'gps';
}

function batteryRank(level) {
  if (typeof level === 'number' && Number.isFinite(level)) return level;
  if (typeof level === 'string' && level.trim() !== '' && Number.isFinite(Number(level))) return Number(level);
  const word = String(level || '').trim().toLowerCase();
  if (word === 'full') return 100;
  if (word === 'medium') return 60;
  if (word === 'low') return 30;
  if (word === 'very low') return 10;
  return Number.NEGATIVE_INFINITY;
}

export function fleetTrackers(trackers, { query = '', kind = '', sort = 'seen' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  const rows = (trackers || []).filter((tracker) => {
    if (kind && trackerKind(tracker) !== kind) return false;
    if (!needle) return true;
    return [tracker?.label, tracker?.imei, tracker?.code, tracker?.model, tracker?.device]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });
  if (sort === 'name') {
    return [...rows].sort((a, b) => String(a?.label || a?.imei || '').localeCompare(
      String(b?.label || b?.imei || ''),
      undefined,
      { sensitivity: 'base' },
    ));
  }
  if (sort === 'battery') {
    return [...rows].sort((a, b) => {
      const delta = batteryRank(b?.battery) - batteryRank(a?.battery);
      if (delta) return delta;
      return String(a?.label || '').localeCompare(String(b?.label || ''));
    });
  }
  return sortTrackersByLastSeen(rows);
}

function agoWords(sec) {
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return min === 1 ? '1 minute ago' : `${min} minutes ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return days === 1 ? '1 day ago' : `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
  const months = Math.floor(days / 30);
  if (days < 365) return months === 1 ? '1 month ago' : `${months} months ago`;
  const years = Math.floor(days / 365);
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

export function fmtAgo(iso, nowMs = Date.now(), aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const at = gpsDate(iso, aheadMs);
  if (!at) return '';
  let sec = Math.floor((nowMs - at.getTime()) / 1000);
  if (sec < 0) sec = 0;
  return agoWords(sec);
}

export function fmtSeen(iso, nowMs = Date.now(), aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const at = gpsDate(iso, aheadMs);
  if (!at) return '—';
  let sec = Math.floor((nowMs - at.getTime()) / 1000);
  if (sec < 0) sec = 0;
  return `${whenPhrase(at, new Date(nowMs))} · ${agoPhrase(sec)}`;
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
