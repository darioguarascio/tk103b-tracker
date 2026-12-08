import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MapView from './MapView';
import {
  TRACKER_CLOCK_AHEAD_MS,
  fetchJson,
  fmtAge,
  fmtDuration,
  fmtKm,
  fmtTime,
  gpsDate,
  liveUpdateFreshness,
  storedIso,
} from './api';
import {
  ALERT_TYPES,
  loadAlertSettings,
  saveAlertSettings,
  shouldAlert,
  showAlert,
} from './alerts';
import {
  DATE_WINDOWS,
  advancePlaybackFrame,
  buildSessions,
  extendSessions,
  tripColor,
  windowRange,
} from './geo';

function toInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromInputValue(val) {
  if (!val) return null;
  return new Date(val).toISOString();
}

const ITAG_SESSION_GAP_MS = 24 * 60 * 60 * 1000;

function sessionWhen(session, aheadMs = TRACKER_CLOCK_AHEAD_MS) {
  const start = gpsDate(session.start, aheadMs);
  const end = gpsDate(session.end, aheadMs);
  if (!start || !end) return { day: '—', span: '—' };
  const day = start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const clock = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const span = start.toDateString() === end.toDateString()
    ? `${clock(start)}–${clock(end)}`
    : `${clock(start)} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${clock(end)}`;
  return { day, span };
}

function fmtLatLng(fix) {
  const lat = Number(fix?.lat);
  const lng = Number(fix?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function whereNow(fix, nowMs, aheadMs = TRACKER_CLOCK_AHEAD_MS, kind = 'gps') {
  const at = gpsDate(fix?.gps_time, aheadMs);
  if (!at) return { title: 'No position yet', detail: 'Waiting for the tracker' };
  const age = nowMs - at.getTime();
  const speed = Number(fix.speed) || 0;
  const moving = kind !== 'itag' && speed >= 4 && age >= 0 && age < 3 * 60 * 1000;
  return {
    moving,
    title: kind === 'itag' ? 'Last sighting' : (moving ? `Moving · ${Math.round(speed)} km/h` : 'Parked'),
    detail: fmtAge(fix.gps_time, nowMs, aheadMs),
  };
}

const MODE_STORAGE_KEY = 'tk103b-mode';
const LIVE_LOOKBACK_MS = 36 * 60 * 60 * 1000;
const BUILD_VERSION = import.meta.env.VITE_APP_VERSION || 'dev';

function loadStoredMode() {
  try {
    const stored = localStorage.getItem(MODE_STORAGE_KEY);
    if (stored === 'live' || stored === 'replay') return stored;
  } catch {
    // ignore unavailable storage
  }
  return 'replay';
}

function ToolbarControls({
  trackers, trackerId, onTrackerChange, from, setFrom, to, setTo, setDateWindow,
  mode, dateWindow, applyDateWindow, loadData, loading, setMode, alertsOn, onOpenAlerts,
  onUserRange,
}) {
  return (
    <>
      <label>
        Tracker
        <select value={trackerId} onChange={(e) => onTrackerChange(e.target.value)}>
          {trackers.map((t) => (
            <option key={t.id} value={t.id}>{t.label || t.imei}</option>
          ))}
        </select>
      </label>

      <label>
        Mode
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="live">Now</option>
          <option value="replay">History</option>
        </select>
      </label>

      <label>
        Range
        <select
          value={dateWindow}
          onChange={(e) => {
            const w = DATE_WINDOWS.find((x) => x.id === e.target.value);
            if (w) applyDateWindow(w.days, w.id);
            else {
              onUserRange?.();
              setDateWindow('');
            }
          }}
          disabled={mode === 'live'}
        >
          <option value="">Custom</option>
          {DATE_WINDOWS.map((w) => (
            <option key={w.id} value={w.id}>{w.label}</option>
          ))}
        </select>
      </label>

      <label>
        From
        <input type="datetime-local" value={from} onChange={(e) => { onUserRange?.(); setFrom(e.target.value); setDateWindow(''); }} disabled={mode === 'live'} />
      </label>
      <label>
        To
        <input type="datetime-local" value={to} onChange={(e) => { onUserRange?.(); setTo(e.target.value); setDateWindow(''); }} disabled={mode === 'live'} />
      </label>

      <button type="button" className="secondary" onClick={() => { onUserRange?.(); loadData(); }} disabled={loading || mode === 'live'}>
        {loading ? 'Loading…' : 'Reload'}
      </button>
      <button type="button" className={`secondary ${alertsOn ? 'active' : ''}`} onClick={onOpenAlerts}>
        Alerts
      </button>
    </>
  );
}

function TripList({
  sessions,
  selectedId,
  onSelect,
  mode,
  truncated,
  clockAhead,
  kind,
}) {
  const listed = [...sessions].reverse();
  const noun = kind === 'itag' ? 'sightings' : 'trips';
  return (
    <>
      <div className="trip-head">
        <h3>{mode === 'live' ? `Recent ${noun}` : (kind === 'itag' ? 'Sightings' : 'Trips')} ({listed.length})</h3>
      </div>
      <p className="sidebar-summary">
        {kind === 'itag'
          ? 'Each track is a day of reports. A tag only updates when a nearby phone sees it.'
          : (mode === 'live'
            ? 'Each trip is a drive. A gap of about 20 minutes starts a new one.'
            : 'Pick a trip to see where the car went.')}
      </p>
      {truncated && (
        <p className="sidebar-summary">This range is too large. Narrow the dates to see every trip.</p>
      )}
      <div className="event-list">
        {listed.map((session) => {
          const when = sessionWhen(session, clockAhead);
          const color = tripColor(session);
          return (
            <button
              key={session.id}
              type="button"
              className={`session-item ${selectedId === session.id ? 'selected' : ''}`}
              onClick={() => onSelect(session.id)}
              style={{ borderLeftColor: color }}
            >
              <span className="session-day">
                <i className="session-swatch" style={{ background: color }} />
                {when.day}
              </span>
              <span className="session-span">{when.span}</span>
              <span className="session-stats">{fmtKm(session.distance_km)} · {fmtDuration(session.duration_s)}</span>
            </button>
          );
        })}
        {listed.length === 0 && (
          <div className="event-item empty-trip">No trips in this range.</div>
        )}
      </div>
    </>
  );
}

export default function App() {
  const [trackers, setTrackers] = useState([]);
  const [trackerId, setTrackerId] = useState('');
  const [dbRange, setDbRange] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sessions, setSessions] = useState([]);
  const [latestFix, setLatestFix] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [mode, setMode] = useState(loadStoredMode);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [speed, setSpeed] = useState(4);
  const [loading, setLoading] = useState(false);
  const [dateWindow, setDateWindow] = useState('1w');
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tripsOpen, setTripsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alertSettings, setAlertSettings] = useState(loadAlertSettings);
  const [notifyPermission, setNotifyPermission] = useState(() => (
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  ));
  const [liveFollow, setLiveFollow] = useState(false);
  const [liveTick, setLiveTick] = useState(() => Date.now());
  const [fitRequest, setFitRequest] = useState({ token: 0, mode: 'all' });
  const [appVersion, setAppVersion] = useState(BUILD_VERSION);
  const loadGen = useRef(0);
  const sessionsRef = useRef([]);
  const pinLastKnownRef = useRef(false);
  const selectedTracker = trackers.find((t) => String(t.id) === String(trackerId));
  const trackerKind = selectedTracker?.kind === 'itag' ? 'itag' : 'gps';
  const clockAhead = trackerKind === 'itag' ? 0 : TRACKER_CLOCK_AHEAD_MS;
  const sessionGap = trackerKind === 'itag' ? ITAG_SESSION_GAP_MS : undefined;

  useEffect(() => {
    const id = setInterval(() => setLiveTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // ignore unavailable storage
    }
  }, [mode]);

  useEffect(() => {
    fetchJson('/api/health')
      .then((r) => { if (r.version) setAppVersion(r.version); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchJson('/api/trackers').then((rows) => {
      setTrackers(rows);
      if (rows.length && !trackerId) setTrackerId(String(rows[0].id));
    }).catch(console.error);
  }, []);

  useEffect(() => {
    if (!trackerId) return undefined;
    let cancelled = false;
    fetchJson(`/api/range?tracker_id=${trackerId}`).then((r) => {
      if (cancelled) return;
      setDbRange(r);
      const endReal = gpsDate(r?.max_time, clockAhead) || new Date();
      const minReal = gpsDate(r?.min_time, clockAhead);
      const { start, end } = windowRange(7, endReal.toISOString(), minReal?.toISOString());
      setFrom(toInputValue(start.toISOString()));
      setTo(toInputValue(end.toISOString()));
      setDateWindow('1w');
    }).catch(console.error);
    return () => { cancelled = true; };
  }, [trackerId, clockAhead]);

  const applySessionPayload = useCallback((data, fitMode) => {
    const next = data.sessions || [];
    sessionsRef.current = next;
    setSessions(next);
    setLatestFix(data.latest || null);
    setTruncated(Boolean(data.truncated));
    const last = next[next.length - 1] || null;
    setSelectedSessionId(last?.id ?? null);
    setFrame(last ? Math.max(0, last.points.length - 1) : 0);
    setPlaying(false);
    setFitRequest({ token: Date.now(), mode: pinLastKnownRef.current ? 'latest' : fitMode });
  }, []);

  const loadData = useCallback(async () => {
    if (!trackerId || !from || !to) return;
    const gen = ++loadGen.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tracker_id: trackerId,
        from: storedIso(new Date(fromInputValue(from)).getTime(), clockAhead),
        to: storedIso(new Date(fromInputValue(to)).getTime(), clockAhead),
      });
      const data = await fetchJson(`/api/sessions?${qs}`);
      if (gen !== loadGen.current) return;
      applySessionPayload(data, 'active');
      setLiveFollow(false);
    } catch (err) {
      console.error(err);
    } finally {
      if (gen === loadGen.current) setLoading(false);
    }
  }, [trackerId, from, to, applySessionPayload, clockAhead]);

  useEffect(() => {
    if (mode === 'replay') loadData();
  }, [loadData, mode]);

  useEffect(() => {
    if (mode !== 'live' || !trackerId) return undefined;
    const gen = ++loadGen.current;
    let cancelled = false;
    let cursor = null;
    let booting = false;
    let currentSessions = sessionsRef.current;
    const pending = [];

    const applyRows = (rows) => {
      if (!rows?.length) return;
      let next = currentSessions;
      if (!next.length) {
        pending.push(...rows);
        const cutoff = Date.now() - 30 * 60 * 1000;
        const recent = pending
          .filter((p) => {
            const at = gpsDate(p.gps_time, clockAhead);
            return at && at.getTime() >= cutoff;
          })
          .slice(-200);
        pending.length = 0;
        pending.push(...recent);
        const built = buildSessions(pending);
        if (built.length) {
          next = built;
          pending.length = 0;
        }
      } else {
        next = rows.reduce((acc, row) => extendSessions(acc, row, Date.now(), sessionGap), next);
      }
      currentSessions = next;
      sessionsRef.current = next;
      setSessions(next);
      setLatestFix((prev) => {
        let next = prev;
        for (const row of rows) {
          if (row.lat == null || row.lng == null || !row.gps_time) continue;
          if (!next || new Date(row.gps_time) >= new Date(next.gps_time)) next = row;
        }
        return next;
      });
    };

    const poll = async () => {
      try {
        if (cursor == null) {
          if (booting) return;
          booting = true;
          const boot = await fetchJson(`/api/live/poll?tracker_id=${trackerId}&since_id=0`);
          if (cancelled || gen !== loadGen.current) return;
          cursor = boot.cursor || 0;
          const fromIso = storedIso(Date.now() - LIVE_LOOKBACK_MS, clockAhead);
          const data = await fetchJson(
            `/api/sessions?tracker_id=${trackerId}&from=${encodeURIComponent(fromIso)}`,
          );
          if (cancelled || gen !== loadGen.current) return;
          applySessionPayload(data, 'active');
          currentSessions = data.sessions || [];
          const latestAt = gpsDate(data.latest?.gps_time, clockAhead);
          const age = latestAt ? Date.now() - latestAt.getTime() : Infinity;
          setLiveFollow(Number(data.latest?.speed) >= 4 && age < 3 * 60 * 1000);
          booting = false;
          return;
        }
        const page = await fetchJson(
          `/api/live/poll?tracker_id=${trackerId}&since_id=${cursor}`,
        );
        if (cancelled || gen !== loadGen.current) return;
        cursor = page.cursor || cursor;
        applyRows(page.rows);
      } catch (err) {
        booting = false;
        if (!cancelled) console.error(err);
      }
    };

    poll();
    const interval = setInterval(poll, 4000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [mode, trackerId, applySessionPayload, clockAhead, sessionGap]);

  const selected = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) || null,
    [sessions, selectedSessionId],
  );
  const replayPoints = selected?.points || [];

  useEffect(() => {
    if (mode !== 'live') return;
    const last = sessions[sessions.length - 1];
    if (!last) return;
    setSelectedSessionId((currentId) => (
      currentId && sessions.some((s) => s.id === currentId) ? currentId : last.id
    ));
  }, [mode, sessions]);

  useEffect(() => {
    if (mode === 'live' || replayPoints.length === 0) return;
    setFrame((f) => Math.min(f, replayPoints.length - 1));
  }, [mode, replayPoints.length]);

  useEffect(() => {
    if (!playing || replayPoints.length === 0) return undefined;
    const ms = Math.max(50, 500 / speed);
    const id = setInterval(() => {
      setFrame((f) => {
        if (f >= replayPoints.length - 1) {
          setPlaying(false);
          return f;
        }
        return advancePlaybackFrame(replayPoints, f);
      });
    }, ms);
    return () => clearInterval(id);
  }, [playing, replayPoints, speed]);

  const replayPoint = replayPoints.length
    ? replayPoints[Math.min(frame, replayPoints.length - 1)]
    : null;
  const current = mode === 'live' ? (latestFix || replayPoint) : (replayPoint || latestFix);
  const atEnd = replayPoints.length === 0 || frame >= replayPoints.length - 1;
  const revealUntil = mode === 'replay' && !atEnd ? replayPoint?.gps_time : null;
  const nowPlace = whereNow(mode === 'live' ? latestFix : current, liveTick, clockAhead, trackerKind);
  const rangeLabel = DATE_WINDOWS.find((w) => w.id === dateWindow)?.label || 'Custom range';

  const chooseTracker = useCallback((id) => {
    pinLastKnownRef.current = true;
    setTrackerId(String(id));
    setLiveFollow(false);
    sessionsRef.current = [];
    setSessions([]);
    setSelectedSessionId(null);
    const tracker = trackers.find((t) => String(t.id) === String(id));
    const lat = Number(tracker?.lat);
    const lng = Number(tracker?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      setLatestFix(null);
      return;
    }
    setLatestFix({
      lat,
      lng,
      gps_time: tracker.last_seen,
      speed: tracker.last_speed,
      angle: tracker.last_angle,
      type: tracker.last_type,
    });
    setFitRequest({ token: Date.now(), mode: 'latest' });
  }, [trackers]);

  const releaseLastKnownPin = useCallback(() => {
    pinLastKnownRef.current = false;
  }, []);

  const selectSession = useCallback((id) => {
    const session = sessions.find((s) => s.id === id);
    if (!session) return;
    pinLastKnownRef.current = false;
    setSelectedSessionId(id);
    setPlaying(false);
    setFrame(Math.max(0, session.points.length - 1));
    setLiveFollow(false);
    setFitRequest({ token: Date.now(), mode: 'active' });
    setTripsOpen(false);
  }, [sessions]);

  const applyDateWindow = (days, id) => {
    pinLastKnownRef.current = false;
    const endReal = gpsDate(dbRange?.max_time, clockAhead) || new Date();
    const minReal = gpsDate(dbRange?.min_time, clockAhead);
    const { start, end } = windowRange(days, endReal.toISOString(), minReal?.toISOString());
    setFrom(toInputValue(start.toISOString()));
    setTo(toInputValue(end.toISOString()));
    setDateWindow(id);
  };

  const openAlerts = () => {
    setMenuOpen(false);
    setAlertsOpen(true);
    if (typeof Notification !== 'undefined') setNotifyPermission(Notification.permission);
  };

  const updateAlertSettings = (next) => {
    setAlertSettings(saveAlertSettings(next));
  };

  const allowAlerts = async () => {
    if (typeof Notification === 'undefined') return;
    const result = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    setNotifyPermission(result);
    if (result === 'granted') updateAlertSettings({ ...alertSettings, enabled: true });
  };

  useEffect(() => {
    if (!alertSettings.enabled || !trackerId || trackerKind === 'itag') return undefined;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return undefined;
    let cancelled = false;
    let cursor = null;
    const tick = async () => {
      try {
        const since = cursor == null ? 0 : cursor;
        const page = await fetchJson(`/api/live/poll?tracker_id=${trackerId}&since_id=${since}`);
        if (cancelled) return;
        cursor = page.cursor || cursor || 0;
        if (!since) return;
        for (const row of page.rows || []) {
          if (shouldAlert(row, alertSettings)) showAlert(row);
        }
      } catch (err) {
        if (!cancelled) console.error(err);
      }
    };
    tick();
    const id = setInterval(tick, 4000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [alertSettings, trackerId, trackerKind]);

  const toolbarProps = {
    trackers, trackerId, onTrackerChange: chooseTracker, from, setFrom, to, setTo, setDateWindow,
    mode, dateWindow, applyDateWindow, loadData, loading, setMode,
    alertsOn: alertSettings.enabled && notifyPermission === 'granted',
    onOpenAlerts: openAlerts,
    onUserRange: releaseLastKnownPin,
  };

  const tripProps = {
    sessions,
    selectedId: selectedSessionId,
    onSelect: selectSession,
    mode,
    truncated,
    clockAhead,
    kind: trackerKind,
  };

  useEffect(() => {
    document.body.style.overflow = menuOpen || tripsOpen || alertsOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [menuOpen, tripsOpen, alertsOpen]);

  const selectedWhen = selected ? sessionWhen(selected, clockAhead) : null;
  const listedTrips = [...sessions].reverse();
  const tripIndex = listedTrips.findIndex((s) => s.id === selectedSessionId);
  const goTrip = (delta) => {
    const next = listedTrips[tripIndex + delta];
    if (next) selectSession(next.id);
  };
  const liveExtra = selected
    ? (nowPlace.moving
      ? `This trip ${fmtKm(selected.distance_km)}`
      : `Last trip ${fmtKm(selected.distance_km)} · ${fmtDuration(selected.duration_s)}`)
    : '';

  return (
    <div className="app">
      <header className="mobile-header">
        <button type="button" className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu">
          <span className="hamburger" />
        </button>
        <span className="mobile-title">
          TK103B · {mode === 'live' ? (
            <span className="live-label">Now <span className="live-dot" aria-hidden="true" /></span>
          ) : 'History'}
        </span>
        <button
          type="button"
          className={`icon-btn events-toggle ${tripsOpen ? 'on' : ''}`}
          onClick={() => setTripsOpen((o) => !o)}
        >
          Trips {sessions.length > 0 && `(${sessions.length})`}
        </button>
      </header>

      <header className="toolbar">
        <ToolbarControls {...toolbarProps} />
      </header>

      {menuOpen && (
        <div className="drawer-overlay" onClick={() => setMenuOpen(false)}>
          <aside className="drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <h2>Controls</h2>
              <button type="button" className="icon-btn" onClick={() => setMenuOpen(false)} aria-label="Close menu">✕</button>
            </div>
            <div className="drawer-body toolbar">
              <ToolbarControls {...toolbarProps} />
            </div>
          </aside>
        </div>
      )}

      {alertsOpen && (
        <div className="alerts-overlay" onClick={() => setAlertsOpen(false)}>
          <aside className="alerts-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <h2>Alerts</h2>
              <button type="button" className="icon-btn" onClick={() => setAlertsOpen(false)} aria-label="Close alerts">✕</button>
            </div>
            <div className="alerts-body">
              <p>On this browser only. Alerts show while this page is open.</p>
              {notifyPermission === 'unsupported' && (
                <p>This browser cannot show notifications.</p>
              )}
              {notifyPermission === 'denied' && (
                <p>Notifications are blocked. Allow them for this site in the browser settings.</p>
              )}
              {notifyPermission !== 'unsupported' && notifyPermission !== 'denied' && (
                <button type="button" className="secondary" onClick={allowAlerts}>
                  {alertSettings.enabled && notifyPermission === 'granted' ? 'Alerts are on' : 'Allow alerts on this device'}
                </button>
              )}
              {alertSettings.enabled && notifyPermission === 'granted' && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => updateAlertSettings({ ...alertSettings, enabled: false })}
                >
                  Turn off on this device
                </button>
              )}
              <ul className="alert-types">
                {ALERT_TYPES.map((item) => (
                  <li key={item.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={Boolean(alertSettings.types[item.id])}
                        onChange={(e) => updateAlertSettings({
                          ...alertSettings,
                          types: { ...alertSettings.types, [item.id]: e.target.checked },
                        })}
                      />
                      {item.label}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      )}

      {tripsOpen && (
        <div className="events-overlay" onClick={() => setTripsOpen(false)}>
          <aside className="events-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <h2>Trips</h2>
              <button type="button" className="icon-btn" onClick={() => setTripsOpen(false)} aria-label="Close trips">✕</button>
            </div>
            <TripList {...tripProps} />
          </aside>
        </div>
      )}

      <div className="main">
        <div className="map-wrap">
          <div className="where-card">
            {mode === 'live' ? (
              <>
                <p className="where-kicker">{trackerKind === 'itag' ? 'Where is the tag' : 'Where is the car'}</p>
                <p className={`where-answer where-${nowPlace.moving ? 'moving' : 'parked'}`}>{nowPlace.title}</p>
                <p className="where-meta">
                  <span className={`live-age-${latestFix ? liveUpdateFreshness(latestFix.gps_time, liveTick, clockAhead) : 'unknown'}`}>
                    {nowPlace.detail}
                  </span>
                  {liveExtra && ` · ${liveExtra}`}
                </p>
              </>
            ) : (
              <>
                <p className="where-kicker">
                  Where it has been · {sessions.length} trip{sessions.length === 1 ? '' : 's'} · {rangeLabel}
                </p>
                <p className="where-answer">{selectedWhen ? selectedWhen.span : 'No trips'}</p>
                <p className="where-meta">
                  {selected
                    ? `${selectedWhen.day} · ${fmtKm(selected.distance_km)} · ${fmtDuration(selected.duration_s)}`
                    : (trackerKind === 'itag' ? 'No sightings in this range' : 'No movement long enough to count as a trip')}
                </p>
              </>
            )}
          </div>
          <div className="map-legend" aria-hidden="true">
            <span><i className="swatch swatch-start" /> Start</span>
            <span><i className="swatch swatch-end" /> End</span>
            <span>Each color is a trip</span>
          </div>
          <MapView
            sessions={sessions}
            activeSessionId={selectedSessionId}
            revealUntil={revealUntil}
            fitRequest={fitRequest}
            lastKnown={latestFix}
            current={current}
            isLive={mode === 'live'}
            followEnabled={liveFollow && (mode === 'live' || playing)}
            onUserMove={() => setLiveFollow(false)}
            onRecenter={() => setLiveFollow(true)}
            onSelectSession={selectSession}
          />
        </div>

        <aside className="sidebar desktop-only">
          <TripList {...tripProps} />
        </aside>
      </div>

      <footer className={`status-bar ${mode === 'live' ? 'status-bar-live' : ''}`}>
        {listedTrips.length > 0 && (
          <nav className="trip-pager" aria-label="Trips">
            <button
              type="button"
              onClick={() => goTrip(-1)}
              disabled={tripIndex <= 0}
              aria-label="Previous trip"
            >
              ‹ Prev
            </button>
            <span className="trip-pager-label">
              {selected && (
                <i className="session-swatch" style={{ background: tripColor(selected) }} />
              )}
              <span className="trip-pager-when">
                {selectedWhen ? `${selectedWhen.day} ${selectedWhen.span}` : 'Trip'}
              </span>
              <span className="trip-pager-count">
                {Math.max(tripIndex, 0) + 1} / {listedTrips.length}
              </span>
            </span>
            <button
              type="button"
              onClick={() => goTrip(1)}
              disabled={tripIndex < 0 || tripIndex >= listedTrips.length - 1}
              aria-label="Next trip"
            >
              Next ›
            </button>
          </nav>
        )}
        <span className="last-known">
          {latestFix?.gps_time && fmtLatLng(latestFix) ? (
            <>
              <span className="last-known-label">Last known</span>
              <strong>{fmtLatLng(latestFix)}</strong>
              <strong>{fmtTime(latestFix.gps_time, clockAhead)}</strong>
              <span className={`last-known-age live-age-${liveUpdateFreshness(latestFix.gps_time, liveTick, clockAhead)}`}>
                {fmtAge(latestFix.gps_time, liveTick, clockAhead)}
              </span>
            </>
          ) : (
            <span className="last-known-label">Last known —</span>
          )}
        </span>
        {mode === 'live' ? (
          latestFix ? (
            <>
              <span className="stat stat-live-primary">{nowPlace.title}</span>
              <span className="stat">
                Map: <strong>{liveFollow ? 'Following' : 'Free pan'}</strong>
              </span>
            </>
          ) : (
            <span className="stat">Waiting for a position…</span>
          )
        ) : (
          <>
            {current ? (
              <span className="stat">Time: <strong>{fmtTime(current.gps_time, clockAhead)}</strong></span>
            ) : (
              <span className="stat">Pick a trip to replay it</span>
            )}
            {replayPoints.length > 1 && (
              <div className="replay-controls">
                <button
                  type="button"
                  className="play-btn"
                  onClick={() => {
                    setPlaying((p) => {
                      if (!p && frame >= replayPoints.length - 1) setFrame(0);
                      if (!p) setLiveFollow(true);
                      return !p;
                    });
                  }}
                  aria-label={playing ? 'Pause' : 'Play'}
                >
                  {playing ? '⏸' : '▶'}
                </button>
                <select
                  className="speed-select"
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  aria-label="Playback speed"
                >
                  <option value={1}>1x</option>
                  <option value={2}>2x</option>
                  <option value={4}>4x</option>
                  <option value={8}>8x</option>
                  <option value={16}>16x</option>
                </select>
                <input
                  className="timeline"
                  type="range"
                  min={0}
                  max={Math.max(0, replayPoints.length - 1)}
                  value={Math.min(frame, Math.max(0, replayPoints.length - 1))}
                  onChange={(e) => { setFrame(Number(e.target.value)); setPlaying(false); }}
                />
                <span className="stat frame-counter">{Math.min(frame + 1, replayPoints.length)} / {replayPoints.length}</span>
              </div>
            )}
          </>
        )}
        <span className="app-version" title="Release">{appVersion}</span>
      </footer>
    </div>
  );
}
