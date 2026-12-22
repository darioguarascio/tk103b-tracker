import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import MapView from './MapView';
import {
  TRACKER_CLOCK_AHEAD_MS,
  fetchJson,
  fmtAgo,
  fmtSeen,
  fleetTrackers,
  sortTrackersByLastSeen,
  fmtDuration,
  fmtKm,
  fmtSince,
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
import { disablePush, iosNeedsInstall, syncPush } from './push';
import {
  DATE_WINDOWS,
  advancePlaybackFrame,
  ITAG_SAME_PLACE_KM,
  batteryHistory,
  batterySeries,
  batteryTripText,
  extendSessions,
  fixAgeScale,
  fixAgeEnds,
  haversineKm,
  NEXT_LINK,
  PREV_LINK,
  PARK_COLOR,
  panBatteryWindow,
  sessionVisible,
  zoomBatteryWindow,
  tripColor,
  presetWindow,
} from './geo';
import { keepRowInView } from './listScroll';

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

const ITAG_SESSION_GAP_MS = Infinity;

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
    detail: fmtSeen(fix.gps_time, nowMs, aheadMs),
  };
}

const BUILD_VERSION = import.meta.env.VITE_APP_VERSION || 'dev';

function pointInRange(gpsTime, from, to, aheadMs) {
  const at = gpsDate(gpsTime, aheadMs);
  if (!at) return false;
  const t = at.getTime();
  const start = from ? new Date(fromInputValue(from)).getTime() : NaN;
  const end = to ? new Date(fromInputValue(to)).getTime() : NaN;
  if (Number.isFinite(start) && t < start) return false;
  if (Number.isFinite(end) && t > end) return false;
  return Number.isFinite(start) || Number.isFinite(end);
}

function pathSession(list) {
  for (let i = list.length - 1; i >= 0; i--) {
    const session = list[i];
    if (session.kind !== 'park' && (session.points?.length || 0) >= 2) return session;
  }
  return list[list.length - 1] || null;
}

const MAIN_TRACKER = 'main';

function trackerAhead(tracker) {
  return tracker?.kind === 'itag' || tracker?.kind === 'niu' ? 0 : TRACKER_CLOCK_AHEAD_MS;
}

function trackerOptionLabel(tracker) {
  const label = tracker.label || tracker.imei || 'Tracker';
  const text = tracker.kind === 'itag' && tracker.code && !label.includes(tracker.code)
    ? `${label} · ${tracker.code}`
    : label;
  return tracker.icon ? `${tracker.icon} ${text}` : text;
}

function mapsDirectionsUrl(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return '';
  return `https://www.google.com/maps/dir/?api=1&destination=${la},${ln}&travelmode=driving`;
}

function HomeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M8 1.2 1 7.2h1.6V14h4.2V9.4h2.4V14H13.4V7.2H15L8 1.2z" />
    </svg>
  );
}

function ToolbarControls({
  trackers, trackerId, onTrackerChange, alertsOn, onOpenAlerts, followOn, onToggleFollow, showFollow,
}) {
  const overview = trackerId === MAIN_TRACKER;
  return (
    <>
      <button
        type="button"
        className={`secondary home-btn ${overview ? 'active' : ''}`}
        aria-label="Main"
        aria-pressed={overview}
        title="Main"
        onClick={() => onTrackerChange(MAIN_TRACKER)}
      >
        <HomeIcon />
      </button>
      <label>
        Tracker
        <select value={overview ? '' : trackerId} onChange={(e) => onTrackerChange(e.target.value)}>
          <option value="" disabled>Select a tracker</option>
          {trackers.map((t) => (
            <option key={t.id} value={t.id}>{trackerOptionLabel(t)}</option>
          ))}
        </select>
      </label>
      {showFollow && (
        <button
          type="button"
          className={`secondary ${followOn ? 'active' : ''}`}
          aria-pressed={followOn}
          onClick={onToggleFollow}
        >
          Follow
        </button>
      )}
      <button type="button" className={`secondary ${alertsOn ? 'active' : ''}`} onClick={onOpenAlerts}>
        Alerts
      </button>
    </>
  );
}

function fmtPoints(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n < 1) return '';
  return n === 1 ? '1 point' : `${n} points`;
}

function fmtPolls(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n < 1) return '';
  return n === 1 ? '1 poll' : `${n} polls`;
}

function niuFacts(tracker) {
  if (tracker?.kind !== 'niu') return '';
  const bits = [];
  if (tracker.odometer_km != null) bits.push(`${Math.round(tracker.odometer_km)} km`);
  if (tracker.battery_health != null) {
    const health = Number(tracker.battery_health);
    bits.push(`grade ${Number.isInteger(health) ? health : health.toFixed(1)}%`);
  }
  if (tracker.temperature != null) bits.push(`${Math.round(tracker.temperature)}°`);
  if (tracker.charging) bits.push('Charging');
  if (tracker.locked) bits.push('Locked');
  const ride = tracker.last_ride;
  const meters = Number(ride?.distanceM);
  const seconds = Number(ride?.durationS);
  const rideBits = ['Last ride'];
  if (Number.isFinite(meters)) rideBits.push(`${(meters / 1000).toFixed(1)} km`);
  if (Number.isFinite(seconds)) rideBits.push(`${Math.max(1, Math.round(seconds / 60))} min`);
  if (rideBits.length > 1) bits.push(rideBits.join(' '));
  return bits.join(' · ');
}

function batteryMark(level) {
  const numeric = typeof level === 'number' || (typeof level === 'string' && level.trim() !== '' && Number.isFinite(Number(level)));
  if (numeric) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(level))));
    const tone = pct >= 60 ? 'good' : pct >= 30 ? 'mid' : 'low';
    return { tone, width: Math.max(2, Math.round((pct / 100) * 16)), label: `${pct}%` };
  }
  const value = String(level || '').trim().toLowerCase();
  if (value === 'full') return { tone: 'good', width: 16, label: 'Full' };
  if (value === 'medium') return { tone: 'mid', width: 10, label: 'Medium' };
  if (value === 'low') return { tone: 'low', width: 5, label: 'Low' };
  if (value === 'very low') return { tone: 'low', width: 2, label: 'Very Low' };
  return null;
}

function CopyCode({ code }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!code) return null;
  const copy = (event) => {
    event.stopPropagation();
    event.preventDefault();
    const done = () => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1200);
    };
    navigator.clipboard?.writeText(code).then(done).catch(() => {});
  };
  return (
    <span className={`copy-code${copied ? ' copied' : ''}`} title={copied ? 'Copied' : 'Copy'} onClick={copy}>
      {copied ? 'Copied' : code}
    </span>
  );
}

function BatteryIcon({ level }) {
  const mark = batteryMark(level);
  if (!mark) return null;
  return (
    <span className={`battery battery-${mark.tone}`} title={mark.label} aria-label={`Battery ${mark.label}`}>
      <svg viewBox="0 0 26 14" width="22" height="12" aria-hidden="true">
        <rect x="0.75" y="0.75" width="21.5" height="12.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <rect x="23.2" y="4.2" width="2" height="5.6" rx="0.6" fill="currentColor" />
        <rect x="2.5" y="2.6" width={mark.width} height="8.8" rx="1" fill="currentColor" />
      </svg>
      {typeof level === 'number' || (typeof level === 'string' && Number.isFinite(Number(level))) ? (
        <span className="battery-pct">{mark.label}</span>
      ) : null}
    </span>
  );
}

function FleetList({ trackers, nowMs, onOpen, copyCode }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [sort, setSort] = useState('seen');
  const listed = fleetTrackers(trackers, { query, kind, sort });
  const located = listed.filter((tracker) => Number.isFinite(Number(tracker.lat)) && Number.isFinite(Number(tracker.lng)));
  const filtered = query.trim() !== '' || kind !== '';
  return (
    <>
      <div className="trip-range">
        <label>
          Find
          <input
            value={query}
            placeholder="Name or code"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="trip-range-row fleet-filters">
          <label>
            Type
            <select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="">All</option>
              <option value="gps">GPS</option>
              <option value="itag">AirTag</option>
              <option value="niu">Scooter</option>
            </select>
          </label>
          <label>
            Sort
            <select value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="seen">Last seen</option>
              <option value="name">Name</option>
              <option value="battery">Battery</option>
            </select>
          </label>
        </div>
      </div>
      <div className="trip-head">
        <h3>Trackers ({filtered ? `${listed.length} of ${trackers.length}` : trackers.length})</h3>
      </div>
      <p className="sidebar-summary">
        Last known place of each tracker. Point at a pin for its name, or open one to see its path.
      </p>
      <div className="event-list">
        {listed.map((tracker) => {
          const seen = tracker.last_seen ? fmtSeen(tracker.last_seen, nowMs, trackerAhead(tracker)) : 'No position yet';
          const detail = tracker.kind === 'itag'
            ? [tracker.code, tracker.device || 'AirTag'].filter(Boolean).join(' · ')
            : tracker.kind === 'niu'
              ? [tracker.model || 'NIU', tracker.estimated_km != null ? `${tracker.estimated_km} km left` : '', tracker.odometer_km != null ? `${Math.round(tracker.odometer_km)} km` : ''].filter(Boolean).join(' · ')
              : 'GPS';
          const edge = tracker.kind === 'itag' ? 'var(--warn)' : tracker.kind === 'niu' ? 'var(--success)' : 'var(--accent)';
          return (
            <button
              key={tracker.id}
              type="button"
              className="session-item"
              style={{ borderRightColor: edge }}
              onClick={() => onOpen(tracker.id)}
            >
              <span className="session-day">
                {tracker.icon ? <span className="tracker-icon">{tracker.icon}</span> : null}
                {tracker.label || tracker.imei}
                <BatteryIcon level={tracker.battery} />
              </span>
              <span className="session-span session-seen">{seen}</span>
              <span className="session-stats">
                {tracker.kind === 'itag' ? (
                  <>
                    {tracker.code && (copyCode ? <CopyCode code={tracker.code} /> : tracker.code)}
                    {tracker.code ? ' · ' : ''}
                    {tracker.device || 'AirTag'}
                  </>
                ) : detail}
              </span>
            </button>
          );
        })}
        {listed.length === 0 && (
          <div className="event-item empty-trip">{filtered ? 'No trackers match.' : 'No trackers yet.'}</div>
        )}
      </div>
      {located.length !== listed.length && listed.length > 0 && (
        <p className="sidebar-summary">
          {listed.length - located.length} have no position yet.
        </p>
      )}
    </>
  );
}

function chartPct(value) {
  const rounded = Math.round(Number(value) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function chartWhen(iso, clockAhead) {
  const date = gpsDate(iso, clockAhead);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function batteryTone(level) {
  return level >= 60 ? 'good' : level >= 30 ? 'mid' : 'low';
}

function BatteryBars({ samples, clockAhead = 0 }) {
  const [hover, setHover] = useState(null);
  const active = hover == null ? null : samples[hover];
  const first = samples[0];
  const last = samples[samples.length - 1];
  const readout = active
    ? `${chartPct(active.battery)}% · ${chartWhen(active.gps_time, clockAhead)}`
    : `${chartPct(first.battery)}% → ${chartPct(last.battery)}%`;
  return (
    <div className="battery-bars">
      <div className="battery-bars-head">
        <span>Battery</span>
        <span>{chartWhen(first.gps_time, clockAhead)} → {chartWhen(last.gps_time, clockAhead)}</span>
      </div>
      <div
        className="battery-bars-plot"
        role="img"
        aria-label={`Battery ${readout}`}
        onPointerLeave={() => setHover(null)}
      >
        {samples.map((sample, index) => (
          <button
            key={`${sample.gps_time}-${index}`}
            type="button"
            className={`battery-bar battery-${batteryTone(sample.battery)}${hover === index ? ' on' : ''}`}
            style={{ height: `${Math.max(8, sample.battery)}%` }}
            aria-label={`${chartPct(sample.battery)}% at ${chartWhen(sample.gps_time, clockAhead)}`}
            onPointerEnter={() => setHover(index)}
            onPointerDown={() => setHover(index)}
            onFocus={() => setHover(index)}
            onBlur={() => setHover((current) => (current === index ? null : current))}
          />
        ))}
      </div>
      <p className="battery-bars-readout">{readout}</p>
    </div>
  );
}

function BatteryChart({ samples, clockAhead = 0 }) {
  const width = 280;
  const height = 72;
  const padX = 8;
  const padY = 8;
  const plotRef = useRef(null);
  const viewRef = useRef({ lo: 0, hi: 1 });
  const [view, setView] = useState(viewRef.current);
  const [hover, setHover] = useState(null);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const times = samples.map((sample) => Date.parse(sample.gps_time));
  const values = samples.map((sample) => Number(sample.battery));
  const start = times[0];
  const span = times[times.length - 1] - start;
  const timed = span > 0 && times.every(Number.isFinite);
  const seriesKey = `${samples[0]?.gps_time ?? ''}|${samples.length}|${samples.at(-1)?.gps_time ?? ''}|${samples.at(-1)?.battery ?? ''}`;

  const applyView = (next) => {
    viewRef.current = next;
    setView(next);
  };

  useEffect(() => {
    applyView({ lo: 0, hi: 1 });
    setHover(null);
  }, [seriesKey]);

  const fracOf = (index) => (
    timed ? (times[index] - start) / span : index / (samples.length - 1 || 1)
  );
  const viewStart = timed ? start + view.lo * span : view.lo;
  const viewEnd = timed ? start + view.hi * span : view.hi;
  const inside = values.filter((_, index) => {
    const frac = fracOf(index);
    return frac >= view.lo - 1e-9 && frac <= view.hi + 1e-9;
  });
  const basis = inside.length ? inside : values;
  let min = Math.min(...basis);
  let max = Math.max(...basis);
  if (!(max - min >= 1)) {
    min -= 1;
    max += 1;
  }
  const x = (index) => {
    const frac = timed
      ? (times[index] - viewStart) / ((viewEnd - viewStart) || 1)
      : (fracOf(index) - view.lo) / ((view.hi - view.lo) || 1);
    return padX + frac * (width - padX * 2);
  };
  const y = (value) => padY + (1 - (value - min) / (max - min)) * (height - padY * 2);
  let from = 0;
  let to = samples.length - 1;
  if (timed) {
    for (let index = 0; index < times.length; index += 1) {
      if (times[index] >= viewStart) {
        from = Math.max(0, index - 1);
        break;
      }
    }
    for (let index = times.length - 1; index >= 0; index -= 1) {
      if (times[index] <= viewEnd) {
        to = Math.min(times.length - 1, index + 1);
        break;
      }
    }
  }
  const path = samples.slice(from, to + 1).map((sample, offset) => {
    const index = from + offset;
    return `${offset ? 'L' : 'M'}${x(index).toFixed(1)} ${y(Number(sample.battery)).toFixed(1)}`;
  }).join(' ');
  const zoomed = view.lo > 0.001 || view.hi < 0.999;
  const hoverSample = hover == null ? null : samples[hover];
  const hoverLeft = hover == null ? 0 : Math.min(92, Math.max(8, ((x(hover) - padX) / (width - padX * 2)) * 100));
  const hoverTop = hoverSample == null ? 0 : (y(Number(hoverSample.battery)) / height) * 100;

  const pointerFrac = (clientX) => {
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect?.width) return 0.5;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  const indexAt = (clientX) => {
    const current = viewRef.current;
    const place = current.lo + pointerFrac(clientX) * (current.hi - current.lo);
    let best = 0;
    let bestDist = Infinity;
    for (let index = 0; index < samples.length; index += 1) {
      const dist = Math.abs(fracOf(index) - place);
      if (dist < bestDist) {
        bestDist = dist;
        best = index;
      }
    }
    return best;
  };

  useEffect(() => {
    const node = plotRef.current;
    if (!node) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const factor = event.deltaY > 0 ? 1.2 : 1 / 1.2;
      applyView(zoomBatteryWindow(viewRef.current, pointerFrac(event.clientX), factor));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [seriesKey]);

  const stop = (event) => {
    event.stopPropagation();
  };
  const onPointerDown = (event) => {
    stop(event);
    plotRef.current?.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, event.clientX);
    const xs = [...pointers.current.values()];
    if (xs.length >= 2) {
      gesture.current = {
        type: 'pinch',
        dist: Math.max(1, Math.abs(xs[0] - xs[1])),
        anchor: pointerFrac((xs[0] + xs[1]) / 2),
        view: viewRef.current,
      };
      return;
    }
    gesture.current = { type: 'drag', x: event.clientX, moved: false, view: viewRef.current };
  };
  const onPointerMove = (event) => {
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, event.clientX);
    const active = gesture.current;
    if (active?.type === 'pinch') {
      const xs = [...pointers.current.values()];
      const dist = Math.max(1, Math.abs(xs[0] - xs[1]));
      applyView(zoomBatteryWindow(active.view, active.anchor, active.dist / dist));
      return;
    }
    if (active?.type === 'drag') {
      const dx = event.clientX - active.x;
      if (Math.abs(dx) > 4) active.moved = true;
      if (active.moved) {
        const plotWidth = plotRef.current?.getBoundingClientRect().width || 1;
        const viewSpan = active.view.hi - active.view.lo;
        applyView(panBatteryWindow(active.view, (-dx / plotWidth) * viewSpan));
        return;
      }
    }
    setHover(indexAt(event.clientX));
  };
  const onPointerUp = (event) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) {
      gesture.current = null;
      setHover(indexAt(event.clientX));
      return;
    }
    if (gesture.current?.type === 'pinch') {
      const [x] = pointers.current.values();
      gesture.current = { type: 'drag', x, moved: true, view: viewRef.current };
    }
  };
  const onPointerLeave = () => {
    if (pointers.current.size === 0) setHover(null);
  };

  return (
    <div className="battery-chart" onClick={stop} onDoubleClick={stop}>
      <div className="battery-chart-scale">
        <span>{chartPct(max)}%</span>
        <span>{chartPct(min)}%</span>
      </div>
      <div className="battery-chart-plot">
        <svg
          ref={plotRef}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={hoverSample
            ? `Battery ${chartPct(hoverSample.battery)}%${hoverSample.gps_time ? ` at ${chartWhen(hoverSample.gps_time, clockAhead)}` : ''}`
            : `Battery ${chartPct(values[0])}% to ${chartPct(values[values.length - 1])}%`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={onPointerLeave}
          onDoubleClick={(event) => {
            stop(event);
            applyView({ lo: 0, hi: 1 });
          }}
        >
          <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {hoverSample && (
            <circle
              cx={x(hover).toFixed(1)}
              cy={y(Number(hoverSample.battery)).toFixed(1)}
              r="4"
              fill="currentColor"
            />
          )}
        </svg>
        {hoverSample && (
          <div className={`battery-chart-tip ${hoverTop < 38 ? 'below' : ''}`} style={{ left: `${hoverLeft}%`, top: `${hoverTop}%` }}>
            {chartPct(hoverSample.battery)}%{hoverSample.gps_time ? ` · ${chartWhen(hoverSample.gps_time, clockAhead)}` : ''}
          </div>
        )}
        {zoomed && (
          <button type="button" className="battery-chart-reset" onClick={(event) => { stop(event); applyView({ lo: 0, hi: 1 }); }}>
            All
          </button>
        )}
      </div>
    </div>
  );
}

function fmtAgeEnd(iso, aheadMs) {
  const when = gpsDate(iso, aheadMs);
  if (!when) return '';
  return when.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtStep(km) {
  if (!Number.isFinite(km) || km <= 0) return '';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return fmtKm(km);
}

function TripList({
  sessions,
  selectedId,
  onSelect,
  focusId,
  onFocusPoint,
  truncated,
  clockAhead,
  kind,
  raw,
  setRaw,
  connectPath,
  setConnectPath,
  from,
  setFrom,
  to,
  setTo,
  dateWindow,
  setDateWindow,
  applyDateWindow,
  onUserRange,
  loading,
  nowMs,
  kindFilter,
  setKindFilter,
}) {
  const selectedRowRef = useRef(null);
  useLayoutEffect(() => {
    const row = selectedRowRef.current;
    if (!row) return undefined;
    keepRowInView(row);
    const observer = new ResizeObserver(() => keepRowInView(row));
    observer.observe(row);
    return () => observer.disconnect();
  }, [focusId, selectedId, raw, kindFilter]);
  const listed = [...sessions].reverse().filter((session) => raw || sessionVisible(session, kindFilter));
  const rawSession = raw && listed.length === 1 && listed[0].kind === 'raw' ? listed[0] : null;
  const pointColor = rawSession ? fixAgeScale(rawSession.points) : null;
  const chargeHistory = kind === 'itag' ? [] : batteryHistory(sessions);
  const focusIndex = rawSession && focusId != null
    ? rawSession.points.findIndex((p) => String(p.id) === String(focusId))
    : -1;
  const noun = raw ? 'Points' : (kind === 'itag' ? 'Sightings' : 'Trips');
  const count = rawSession ? rawSession.points.length : listed.length;
  const samePlaceM = Math.round(ITAG_SAME_PLACE_KM * 1000);
  return (
    <>
      <div className="trip-range">
        <label>
          Range
          <select
            value={dateWindow}
            onChange={(e) => {
              const w = DATE_WINDOWS.find((x) => x.id === e.target.value);
              if (w) applyDateWindow(w.all ? null : w.days, w.id);
              else {
                onUserRange?.();
                setDateWindow('');
              }
            }}
          >
            <option value="">Custom</option>
            {DATE_WINDOWS.map((w) => (
              <option key={w.id} value={w.id}>{w.label}</option>
            ))}
          </select>
        </label>
        {kind === 'itag' && (
          <label>
            Show
            <select value={raw ? 'raw' : 'grouped'} onChange={(e) => setRaw(e.target.value === 'raw')}>
              <option value="grouped">Stops</option>
              <option value="raw">All points</option>
            </select>
          </label>
        )}
        {raw && (
          <label className="trip-check">
            <input
              type="checkbox"
              checked={connectPath}
              onChange={(e) => setConnectPath(e.target.checked)}
            />
            Connect path
          </label>
        )}
        {!raw && (
          <label>
            Kind
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} aria-label="Kind">
              <option value="all">All</option>
              <option value="trip">Trips</option>
              <option value="park">Parked</option>
            </select>
          </label>
        )}
        <div className="trip-range-row">
          <label>
            From
            <input type="datetime-local" value={from} onChange={(e) => { onUserRange?.(); setFrom(e.target.value); setDateWindow(''); }} />
          </label>
          <label>
            To
            <input type="datetime-local" value={to} onChange={(e) => { onUserRange?.(); setTo(e.target.value); setDateWindow(''); }} />
          </label>
        </div>
      </div>
      <div className="trip-head">
        <h3>{noun} ({count})</h3>
      </div>
      <p className="sidebar-summary">
        {loading
          ? 'Loading…'
          : (kind === 'itag'
            ? (raw
              ? 'Each saved fix, newest first. Tap one to show it on the map.'
              : `Pings within ${samePlaceM} m of the first ping of a stop are one stop, however long the tag was quiet. A ping farther away is the trip between them.`)
            : 'Pick a trip to see where it went. Time parked in one place is listed from its start until it left.')}
      </p>
      {truncated && (
        <p className="sidebar-summary">This range is too large. Narrow the dates to see every trip.</p>
      )}
      {chargeHistory.length >= 2 && <BatteryBars samples={chargeHistory} clockAhead={clockAhead} />}
      <div className="event-list">
        {rawSession && [...rawSession.points].reverse().map((point, revIndex, rows) => {
          const index = rawSession.points.length - 1 - revIndex;
          const prev = index > 0 ? rawSession.points[index - 1] : null;
          const step = prev ? fmtStep(haversineKm(prev, point)) : '';
          const when = gpsDate(point.gps_time, clockAhead);
          const day = when
            ? when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
            : '—';
          const clock = when
            ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
            : '—';
          const gap = prev ? fmtSince(prev.gps_time, point.gps_time) : '';
          const selected = focusId != null && String(focusId) === String(point.id);
          const ago = selected ? fmtAgo(point.gps_time, nowMs, clockAhead) : '';
          return (
            <div
              key={point.id ?? index}
              ref={selected ? selectedRowRef : null}
              className={`session-block ${selected ? 'selected' : ''}`}
              style={{
                borderRightColor: index === focusIndex - 1
                  ? PREV_LINK
                  : (index === focusIndex + 1 ? NEXT_LINK : pointColor(point)),
              }}
            >
              <button
                type="button"
                className="session-item"
                onClick={() => onFocusPoint?.(point)}
              >
                <span className="session-day">{day}</span>
                <span className="session-span">{gap ? `${clock} · ${gap}` : clock}</span>
                <span className="session-stats">
                  {[step, `${rows.length - revIndex} / ${rows.length}`, ago].filter(Boolean).join(' · ')}
                </span>
              </button>
            </div>
          );
        })}
        {!rawSession && listed.map((session) => {
          const when = sessionWhen(session, clockAhead);
          const color = session.kind === 'park' ? PARK_COLOR : tripColor(session);
          const charge = selectedId === session.id ? batterySeries(session) : [];
          return (
            <div
              key={session.id}
              ref={selectedId === session.id ? selectedRowRef : null}
              className={`session-block ${session.kind === 'park' ? 'park' : ''} ${selectedId === session.id ? 'selected' : ''}`}
              style={{ borderRightColor: color }}
            >
              <button
                type="button"
                className="session-item"
                onClick={() => onSelect(session.id)}
              >
                <span className="session-day">
                  {when.day}
                </span>
                <span className="session-span">{when.span}</span>
                <span className="session-stats">
                  {(kind === 'itag' && session.kind === 'park'
                    ? ['Parked', session.duration_s >= 60 ? fmtDuration(session.duration_s) : '', fmtPolls(session.point_count ?? session.points?.length)]
                    : (session.kind === 'park'
                      ? ['Parked', fmtDuration(session.duration_s), fmtPoints(session.point_count ?? session.points?.length)]
                      : [fmtKm(session.distance_km), fmtDuration(session.duration_s), kind === 'itag' ? fmtPolls(session.point_count ?? session.points?.length) : fmtPoints(session.point_count ?? session.points?.length), batteryTripText(session)]
                    )
                  ).filter(Boolean).join(' · ')}
                </span>
              </button>
              {charge.length >= 2 && <BatteryChart samples={charge} clockAhead={clockAhead} />}
            </div>
          );
        })}
        {count === 0 && (
          <div className="event-item empty-trip">
            {raw
              ? 'No fixes in this range.'
              : kindFilter === 'park'
                ? 'No parked stops in this range.'
                : 'No trips in this range.'}
          </div>
        )}
      </div>
    </>
  );
}

export default function App() {
  const [trackers, setTrackers] = useState([]);
  const [trackerId, setTrackerId] = useState(MAIN_TRACKER);
  const [dbRange, setDbRange] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sessions, setSessions] = useState([]);
  const [latestFix, setLatestFix] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dateWindow, setDateWindow] = useState('1w');
  const [kindFilter, setKindFilter] = useState('all');
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tripsOpen, setTripsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alertSettings, setAlertSettings] = useState(loadAlertSettings);
  const [notifyPermission, setNotifyPermission] = useState(() => (
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  ));
  const [pushMode, setPushMode] = useState('off');
  const [pushError, setPushError] = useState('');
  const [liveFollow, setLiveFollow] = useState(false);
  const [centerReplay, setCenterReplay] = useState(true);
  const [rawPoints, setRawPoints] = useState(false);
  const [connectPath, setConnectPath] = useState(false);
  const [focusPoint, setFocusPoint] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [speed, setSpeed] = useState(4);
  const [liveTick, setLiveTick] = useState(() => Date.now());
  const [fitRequest, setFitRequest] = useState({ token: 0, mode: 'all' });
  const [appVersion, setAppVersion] = useState(BUILD_VERSION);
  const loadGen = useRef(0);
  const sessionsRef = useRef([]);
  const pinLastKnownRef = useRef(false);
  const overview = trackerId === MAIN_TRACKER;
  const selectedTracker = trackers.find((t) => String(t.id) === String(trackerId));
  const trackerKind = selectedTracker?.kind === 'itag' || selectedTracker?.kind === 'niu'
    ? selectedTracker.kind
    : 'gps';
  const gpsNoFix = trackers.find((tracker) => tracker.kind === 'gps')?.no_fix;
  const clockAhead = trackerKind === 'gps' ? TRACKER_CLOCK_AHEAD_MS : 0;
  const sessionGap = trackerKind === 'itag' ? ITAG_SESSION_GAP_MS : undefined;
  const rangeRef = useRef({ from, to, clockAhead });
  rangeRef.current = { from, to, clockAhead };
  const dateWindowRef = useRef(dateWindow);
  dateWindowRef.current = dateWindow;
  const fleetFitKey = useRef('');

  useEffect(() => {
    const id = setInterval(() => setLiveTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    fetchJson('/api/health')
      .then((r) => { if (r.version) setAppVersion(r.version); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let stop = false;
    const load = () => fetchJson('/api/trackers').then((rows) => {
      if (!stop) setTrackers(sortTrackersByLastSeen(rows));
    }).catch(console.error);
    load();
    const id = setInterval(load, 15000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!trackerId || overview) return undefined;
    let cancelled = false;
    fetchJson(`/api/range?tracker_id=${trackerId}`).then((r) => {
      if (cancelled) return;
      setDbRange(r);
      const minReal = gpsDate(r?.min_time, clockAhead);
      const preset = DATE_WINDOWS.find((w) => w.id === dateWindowRef.current);
      if (!preset && rangeRef.current.from) return;
      const days = preset?.all ? null : (preset?.days ?? 7);
      const { start, end } = presetWindow(days, minReal?.toISOString());
      setFrom(preset?.all ? '' : toInputValue(start.toISOString()));
      setTo(toInputValue(end.toISOString()));
      if (!preset) setDateWindow('1w');
    }).catch(console.error);
    return () => { cancelled = true; };
  }, [trackerId, clockAhead, overview]);

  const applySessionPayload = useCallback((data, fitMode) => {
    const next = data.sessions || [];
    sessionsRef.current = next;
    setSessions(next);
    setLatestFix(data.latest || null);
    setTruncated(Boolean(data.truncated));
    const last = next[next.length - 1] || null;
    setSelectedSessionId(last?.id ?? null);
    setFitRequest({ token: Date.now(), mode: pinLastKnownRef.current ? 'latest' : fitMode });
  }, []);

  const loadData = useCallback(async () => {
    if (overview || !trackerId || !to) return;
    if (!from && dateWindow !== 'all') return;
    const gen = ++loadGen.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ tracker_id: trackerId });
      if (from) qs.set('from', storedIso(new Date(fromInputValue(from)).getTime(), clockAhead));
      qs.set('to', storedIso(new Date(fromInputValue(to)).getTime(), clockAhead));
      if (trackerKind === 'itag' && rawPoints) qs.set('raw', '1');
      const data = await fetchJson(`/api/sessions?${qs}`);
      if (gen !== loadGen.current) return;
      applySessionPayload(data, 'active');
      const latestAt = gpsDate(data.latest?.gps_time, clockAhead);
      const age = latestAt ? Date.now() - latestAt.getTime() : Infinity;
      const moving = Number(data.latest?.speed) >= 4 && age >= 0 && age < 3 * 60 * 1000;
      const end = new Date(fromInputValue(to)).getTime();
      setLiveFollow((on) => on || (moving && Number.isFinite(end) && end >= Date.now()));
    } catch (err) {
      console.error(err);
    } finally {
      if (gen === loadGen.current) setLoading(false);
    }
  }, [overview, trackerId, from, to, dateWindow, applySessionPayload, clockAhead, trackerKind, rawPoints]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!trackerId || overview) return undefined;
    let cancelled = false;
    let cursor = null;

    const applyRows = (rows) => {
      if (!rows?.length) return;
      const range = rangeRef.current;
      const inRange = rows.filter((row) => pointInRange(row.gps_time, range.from, range.to, range.clockAhead));
      let currentSessions = sessionsRef.current;
      if (rawPoints && trackerKind === 'itag' && inRange.length && currentSessions[0]?.kind === 'raw') {
        const session = currentSessions[0];
        const points = [...(session.points || [])];
        const seen = new Set(points.map((point) => point.id));
        for (const row of inRange) {
          const id = Number(row.id ?? Date.parse(row.gps_time));
          if (!Number.isFinite(id) || seen.has(id) || row.lat == null || row.lng == null) continue;
          seen.add(id);
          points.push({ ...row, id, speed: 0, angle: 0, type: 'tracker' });
        }
        points.sort((a, b) => a.id - b.id);
        currentSessions = [{
          ...session,
          end: points[points.length - 1].gps_time,
          point_count: points.length,
          points,
        }];
        sessionsRef.current = currentSessions;
        setSessions(currentSessions);
      } else if (inRange.length && currentSessions.length) {
        currentSessions = inRange.reduce(
          (acc, row) => extendSessions(
            acc,
            row,
            Date.now(),
            sessionGap,
            trackerKind === 'itag' ? ITAG_SAME_PLACE_KM : undefined,
            trackerKind === 'niu' ? 0.05 : undefined,
          ),
          currentSessions,
        );
        sessionsRef.current = currentSessions;
        setSessions(currentSessions);
      }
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
          const boot = await fetchJson(`/api/live/poll?tracker_id=${trackerId}&since_id=0`);
          if (cancelled) return;
          cursor = boot.cursor || 0;
          return;
        }
        const page = await fetchJson(
          `/api/live/poll?tracker_id=${trackerId}&since_id=${cursor}`,
        );
        if (cancelled) return;
        cursor = page.cursor || cursor;
        applyRows(page.rows);
      } catch (err) {
        if (!cancelled) console.error(err);
      }
    };

    poll();
    const interval = setInterval(poll, 4000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [trackerId, sessionGap, overview, rawPoints, trackerKind]);

  const selected = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) || null,
    [sessions, selectedSessionId],
  );
  const replayPoints = selected?.kind === 'park' ? [] : (selected?.points || []);
  const replayIndex = Math.min(frame, Math.max(0, replayPoints.length - 1));
  const replayPoint = replayPoints.length ? replayPoints[replayIndex] : null;
  const atEnd = replayPoints.length === 0 || replayIndex >= replayPoints.length - 1;
  const revealUntil = replaying && !atEnd ? replayPoint?.gps_time : null;

  useEffect(() => {
    setFrame((f) => Math.min(f, Math.max(0, replayPoints.length - 1)));
  }, [replayPoints.length]);

  useEffect(() => {
    if (!replaying || selected?.kind !== 'raw' || !replayPoint) return;
    setFocusPoint((prev) => (
      prev && String(prev.id) === String(replayPoint.id) ? prev : replayPoint
    ));
  }, [replaying, selected?.kind, replayPoint]);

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
  useEffect(() => {
    const last = sessions[sessions.length - 1];
    if (!last) return;
    setSelectedSessionId((currentId) => {
      if (liveFollow && !replaying) return pathSession(sessions)?.id || last.id;
      return currentId && sessions.some((s) => s.id === currentId) ? currentId : last.id;
    });
  }, [sessions, liveFollow, replaying]);

  const nowPlace = whereNow(latestFix, liveTick, clockAhead, trackerKind);
  const places = useMemo(() => {
    if (!overview) return null;
    return trackers.flatMap((tracker) => {
      const lat = Number(tracker.lat);
      const lng = Number(tracker.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      return [{
        id: String(tracker.id),
        label: trackerOptionLabel(tracker),
        icon: tracker.icon || '',
        kind: tracker.kind === 'itag' || tracker.kind === 'niu' ? tracker.kind : 'gps',
        lat,
        lng,
      }];
    });
  }, [overview, trackers]);
  const placeKey = places ? places.map((place) => place.id).sort().join('|') : '';

  useEffect(() => {
    if (!overview || !placeKey || placeKey === fleetFitKey.current) return;
    fleetFitKey.current = placeKey;
    setFitRequest({ token: Date.now(), mode: 'fleet' });
  }, [overview, placeKey]);

  const chooseTracker = useCallback((id) => {
    if (String(id) === MAIN_TRACKER) {
      pinLastKnownRef.current = false;
      fleetFitKey.current = '';
      setMenuOpen(false);
      setTrackerId(MAIN_TRACKER);
      setFocusPoint(null);
      setLiveFollow(false);
      setPlaying(false);
      setReplaying(false);
      sessionsRef.current = [];
      setSessions([]);
      setSelectedSessionId(null);
      setKindFilter('all');
      setLatestFix(null);
      setFitRequest({ token: Date.now(), mode: 'fleet' });
      return;
    }
    pinLastKnownRef.current = true;
    const tracker = trackers.find((t) => String(t.id) === String(id));
    setTrackerId(String(id));
    setFocusPoint(null);
    setLiveFollow(false);
    sessionsRef.current = [];
    setSessions([]);
    setSelectedSessionId(null);
    setKindFilter('all');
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
      battery: tracker.battery || null,
    });
    setFitRequest({ token: Date.now(), mode: 'latest' });
  }, [trackers]);

  const releaseLastKnownPin = useCallback(() => {
    pinLastKnownRef.current = false;
  }, []);

  const toggleFollow = useCallback(() => {
    if (liveFollow) {
      setLiveFollow(false);
      return;
    }
    setPlaying(false);
    setReplaying(false);
    const target = pathSession(sessionsRef.current);
    if (target) setSelectedSessionId(target.id);
    setLiveFollow(true);
    setFitRequest({ token: Date.now(), mode: 'latest' });
  }, [liveFollow]);

  const selectSession = useCallback((id) => {
    const session = sessions.find((s) => s.id === id);
    if (!session) return;
    pinLastKnownRef.current = false;
    setSelectedSessionId(id);
    setFocusPoint(null);
    setLiveFollow(false);
    setPlaying(false);
    setReplaying(false);
    setFrame(0);
    setFitRequest({ token: Date.now(), mode: 'active' });
    setTripsOpen(false);
  }, [sessions]);

  const focusFix = useCallback((point, options = {}) => {
    if (!point) return;
    const raw = sessions.find((s) => s.kind === 'raw');
    pinLastKnownRef.current = false;
    if (raw) setSelectedSessionId(raw.id);
    setFocusPoint(point);
    setLiveFollow(false);
    setPlaying(false);
    setReplaying(false);
    const idx = (raw?.points || []).findIndex((p) => String(p.id) === String(point.id));
    if (idx >= 0) setFrame(idx);
    if (!options.keepView) {
      setFitRequest({
        token: Date.now(),
        mode: 'point',
        lat: Number(point.lat),
        lng: Number(point.lng),
      });
    }
  }, [sessions]);

  const setRaw = useCallback((value) => {
    setFocusPoint(null);
    setRawPoints(value);
  }, []);

  const applyDateWindow = (days, id) => {
    pinLastKnownRef.current = false;
    const minReal = gpsDate(dbRange?.min_time, clockAhead);
    const { start, end } = presetWindow(days, minReal?.toISOString());
    setFrom(days == null ? '' : toInputValue(start.toISOString()));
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
    let cancelled = false;
    if (!alertSettings.enabled) {
      setPushMode('off');
      setPushError('');
      disablePush().catch((err) => console.error(err));
      return undefined;
    }
    if (notifyPermission !== 'granted') {
      setPushMode('off');
      if (notifyPermission === 'denied') disablePush().catch((err) => console.error(err));
      return undefined;
    }
    setPushMode('pending');
    syncPush(alertSettings).then((mode) => {
      if (!cancelled) {
        setPushMode(mode);
        setPushError('');
      }
    }).catch((err) => {
      if (!cancelled) {
        console.error(err);
        setPushMode('page');
        setPushError('This browser could not register for alerts while the page is closed.');
      }
    });
    return () => { cancelled = true; };
  }, [alertSettings, notifyPermission]);

  useEffect(() => {
    if (pushMode === 'push' || pushMode === 'pending') return undefined;
    if (!alertSettings.enabled || !trackerId || overview || trackerKind !== 'gps') return undefined;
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
  }, [alertSettings, trackerId, trackerKind, pushMode, overview]);

  const openTracker = (id) => {
    chooseTracker(id);
    setTripsOpen(false);
    setMenuOpen(false);
  };

  const toolbarProps = {
    trackers, trackerId, onTrackerChange: chooseTracker,
    alertsOn: alertSettings.enabled && notifyPermission === 'granted',
    onOpenAlerts: openAlerts,
    followOn: liveFollow,
    onToggleFollow: toggleFollow,
    showFollow: !overview,
  };

  const tripProps = {
    sessions,
    selectedId: selectedSessionId,
    onSelect: selectSession,
    focusId: focusPoint?.id,
    onFocusPoint: focusFix,
    truncated,
    clockAhead,
    kind: trackerKind,
    raw: rawPoints,
    setRaw,
    connectPath,
    setConnectPath,
    from,
    setFrom,
    to,
    setTo,
    dateWindow,
    setDateWindow,
    applyDateWindow,
    onUserRange: releaseLastKnownPin,
    loading,
    nowMs: liveTick,
    kindFilter,
    setKindFilter,
  };

  useEffect(() => {
    document.body.style.overflow = menuOpen || tripsOpen || alertsOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [menuOpen, tripsOpen, alertsOpen]);

  const selectedWhen = selected ? sessionWhen(selected, clockAhead) : null;
  const parkedFix = !liveFollow && !replaying && selected?.kind === 'park'
    ? (selected.points?.[0] || null)
    : null;
  const markerFix = replaying
    ? replayPoint
    : ((focusPoint && selected?.kind === 'raw') ? focusPoint : (parkedFix || latestFix));
  const markerLive = !replaying && !parkedFix && !(focusPoint && selected?.kind === 'raw');
  const listedTrips = [...sessions].reverse().filter((session) => (
    rawPoints ? session.kind === 'raw' : sessionVisible(session, kindFilter)
  ));
  const tripIndex = listedTrips.findIndex((s) => s.id === selectedSessionId);
  const rawList = rawPoints && selected?.kind === 'raw' ? (selected.points || []) : null;
  const ageEnds = rawList ? fixAgeEnds(rawList) : null;
  const ageSpan = ageEnds?.oldest && ageEnds?.newest
    ? `${fmtAgeEnd(ageEnds.oldest, clockAhead)} → ${fmtAgeEnd(ageEnds.newest, clockAhead)}`
    : 'Older to newer';
  const focusIndex = rawList ? rawList.findIndex((p) => String(p.id) === String(focusPoint?.id)) : -1;
  const goTrip = (delta) => {
    if (rawList?.length) {
      const i = focusIndex < 0 ? rawList.length - 1 : focusIndex;
      const next = rawList[i - delta];
      if (next) focusFix(next);
      return;
    }
    const next = listedTrips[tripIndex + delta];
    if (next) selectSession(next.id);
  };
  const goTripRef = useRef(goTrip);
  goTripRef.current = goTrip;
  const goPoint = (delta) => {
    if (rawList?.length) {
      if (replaying) {
        const next = Math.min(rawList.length - 1, Math.max(0, replayIndex + delta));
        if (next === replayIndex) return;
        setLiveFollow(false);
        setPlaying(false);
        setFrame(next);
        return;
      }
      const i = focusIndex < 0 ? rawList.length - 1 : focusIndex;
      const next = rawList[i + delta];
      if (next) focusFix(next);
      return;
    }
    if (replayPoints.length < 2) return;
    setLiveFollow(false);
    setPlaying(false);
    if (!replaying) {
      setReplaying(true);
      setFrame(delta > 0 ? 0 : replayPoints.length - 1);
      return;
    }
    const next = Math.min(replayPoints.length - 1, Math.max(0, replayIndex + delta));
    if (next !== replayIndex) setFrame(next);
  };
  const goPointRef = useRef(goPoint);
  goPointRef.current = goPoint;

  useEffect(() => {
    const onKey = (event) => {
      const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
      const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      if (!vertical && !horizontal) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      }
      if (overview) return;
      event.preventDefault();
      event.stopPropagation();
      if (vertical) goTripRef.current(event.key === 'ArrowUp' ? -1 : 1);
      else goPointRef.current(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [overview]);
  const gpsTracker = trackers.find((tracker) => tracker.kind !== 'itag');
  const directionsUrl = !overview && trackerKind !== 'itag' && latestFix
    ? mapsDirectionsUrl(latestFix.lat, latestFix.lng)
    : mapsDirectionsUrl(gpsTracker?.lat, gpsTracker?.lng);
  const charge = selected ? batterySeries(selected) : [];
  const chargeHistory = trackerKind === 'itag' ? [] : batteryHistory(sessions);
  const liveExtra = selected
    ? (selected.kind === 'park'
      ? `Parked ${fmtDuration(selected.duration_s)}`
      : (nowPlace.moving
        ? `This trip ${[fmtKm(selected.distance_km), batteryTripText(selected)].filter(Boolean).join(' · ')}`
        : `Last trip ${[fmtKm(selected.distance_km), fmtDuration(selected.duration_s), batteryTripText(selected)].filter(Boolean).join(' · ')}`))
    : '';

  return (
    <div className="app">
      <header className="mobile-header">
        <button type="button" className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu">
          <span className="hamburger" />
        </button>
        <button
          type="button"
          className={`icon-btn ${overview ? 'on' : ''}`}
          aria-label="Main"
          aria-pressed={overview}
          title="Main"
          onClick={() => chooseTracker(MAIN_TRACKER)}
        >
          <HomeIcon />
        </button>
        <span className="mobile-title">TK103B</span>
        <button
          type="button"
          className={`icon-btn events-toggle ${tripsOpen ? 'on' : ''}`}
          onClick={() => setTripsOpen((o) => !o)}
        >
          {overview ? `Trackers${trackers.length ? ` (${trackers.length})` : ''}` : `Trips${sessions.length ? ` (${sessions.length})` : ''}`}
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
              <p>
                {pushMode === 'push'
                  ? 'On this browser. Alerts arrive even when this page is closed.'
                  : 'On this browser only. Alerts show while this page is open.'}
              </p>
              {iosNeedsInstall() && (
                <p>On iPhone, add this site to the Home Screen, then allow alerts.</p>
              )}
              {pushError && <p>{pushError}</p>}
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
              <h2>{overview ? 'Trackers' : 'Trips'}</h2>
              <button type="button" className="icon-btn" onClick={() => setTripsOpen(false)} aria-label="Close trips">✕</button>
            </div>
            {overview
              ? <FleetList trackers={trackers} nowMs={liveTick} onOpen={openTracker} />
              : <TripList {...tripProps} />}
          </aside>
        </div>
      )}

      <div className="main">
        <div className="map-wrap">
          <div className="where-card">
            {overview ? (
              <>
                <p className="where-kicker">All trackers</p>
                <p className="where-answer">{places.length ? `${places.length} on the map` : 'No positions yet'}</p>
                {directionsUrl && (
                  <a className="directions-link" href={directionsUrl} target="_blank" rel="noreferrer">
                    Directions to the car
                  </a>
                )}
              </>
            ) : (
              <>
                <p className="where-kicker">
                  {trackerKind === 'itag' ? (
                    <>
                      {selectedTracker?.icon ? `${selectedTracker.icon} ` : ''}
                      {selectedTracker?.device || 'AirTag'}
                      {selectedTracker?.code ? <> <CopyCode code={selectedTracker.code} /></> : null}
                    </>
                  ) : trackerKind === 'niu' ? (
                    <>
                      {selectedTracker?.icon ? `${selectedTracker.icon} ` : ''}
                      {selectedTracker?.label || 'Scooter'}
                      {selectedTracker?.model ? ` · ${selectedTracker.model}` : ''}
                    </>
                  ) : `${selectedTracker?.icon ? `${selectedTracker.icon} ` : ''}Where is the car`}
                </p>
                <p className={`where-answer where-${nowPlace.moving ? 'moving' : 'parked'}`}>{nowPlace.title}</p>
                <p className="where-meta">
                  <span className={`live-age-${latestFix ? liveUpdateFreshness(latestFix.gps_time, liveTick, clockAhead) : 'unknown'}`}>
                    {nowPlace.detail}
                  </span>
                  {latestFix?.battery != null && latestFix.battery !== '' && (
                    <> · <BatteryIcon level={latestFix.battery} /></>
                  )}
                  {niuFacts(selectedTracker) && ` · ${niuFacts(selectedTracker)}`}
                  {liveExtra && ` · ${liveExtra}`}
                </p>
                {chargeHistory.length >= 2
                  ? <BatteryBars samples={chargeHistory} clockAhead={clockAhead} />
                  : trackerKind === 'niu' && charge.length >= 2 && <BatteryChart samples={charge} clockAhead={clockAhead} />}
                {directionsUrl && (
                  <a className="directions-link" href={directionsUrl} target="_blank" rel="noreferrer">
                    {trackerKind === 'itag' ? 'Directions to the car' : 'Directions'}
                  </a>
                )}
              </>
            )}
          </div>
          <div className="map-legend" aria-hidden="true">
            {overview ? (
              <>
                <span><i className="swatch swatch-gps" /> GPS</span>
                <span><i className="swatch swatch-tag" /> AirTag</span>
                <span><i className="swatch swatch-niu" /> Scooter</span>
              </>
            ) : rawList ? (
              <>
                <span><i className="swatch swatch-age" /> {ageSpan}</span>
                <span><i className="swatch swatch-prev" /> Previous</span>
                <span><i className="swatch swatch-next" /> Next</span>
              </>
            ) : (
              <>
                <span><i className="swatch swatch-start" /> Start</span>
                <span><i className="swatch swatch-end" /> End</span>
                <span>Each color is a trip</span>
              </>
            )}
          </div>
          <MapView
            sessions={overview ? [] : sessions}
            activeSessionId={overview ? null : selectedSessionId}
            revealUntil={overview ? null : revealUntil}
            fitRequest={fitRequest}
            lastKnown={overview || replaying ? null : latestFix}
            current={overview ? null : {
              ...markerFix,
              icon: selectedTracker?.icon || '',
              kind: trackerKind,
              replaying,
            }}
            isLive={!overview && markerLive}
            followEnabled={!overview && (liveFollow || (replaying && centerReplay))}
            places={places}
            onSelectPlace={openTracker}
            onUserMove={() => {
              setLiveFollow(false);
              setPlaying(false);
              if (replaying) setCenterReplay(false);
            }}
            onRecenter={toggleFollow}
            onSelectSession={selectSession}
            onSelectPoint={(point) => focusFix(point, { keepView: true })}
            activePointId={focusPoint?.id}
            clockAhead={clockAhead}
            connectPath={rawPoints && connectPath}
          />
        </div>

        <aside className="sidebar desktop-only">
          {overview
            ? <FleetList trackers={trackers} nowMs={liveTick} onOpen={openTracker} copyCode />
            : <TripList {...tripProps} />}
        </aside>
      </div>

      <footer className="status-bar status-bar-live">
        {!overview && listedTrips.length > 0 && (
          <nav className="trip-pager" aria-label={rawList ? 'Points' : 'Trips'}>
            <button
              type="button"
              onClick={() => goTrip(-1)}
              disabled={rawList ? (focusIndex < 0 || focusIndex >= rawList.length - 1) : tripIndex <= 0}
              aria-label={rawList ? 'Newer point' : 'Previous trip'}
            >
              ‹ Prev
            </button>
            <span className="trip-pager-label">
              {selected && (
                <i
                  className="session-swatch"
                  style={{
                    background: rawList
                      ? fixAgeScale(rawList)(focusPoint || rawList[rawList.length - 1])
                      : (selected.kind === 'park' ? PARK_COLOR : tripColor(selected)),
                  }}
                />
              )}
              <span className="trip-pager-when">
                {rawList
                  ? [
                    fmtTime((focusPoint || rawList[rawList.length - 1])?.gps_time, clockAhead),
                    fmtAgo((focusPoint || rawList[rawList.length - 1])?.gps_time, liveTick, clockAhead),
                  ].filter(Boolean).join(' · ')
                  : (selectedWhen ? `${selectedWhen.day} ${selectedWhen.span}` : 'Trip')}
              </span>
              <span className="trip-pager-count">
                {rawList
                  ? `${focusIndex < 0 ? 1 : rawList.length - focusIndex} / ${rawList.length}`
                  : `${Math.max(tripIndex, 0) + 1} / ${listedTrips.length}`}
              </span>
            </span>
            <button
              type="button"
              onClick={() => goTrip(1)}
              disabled={rawList ? focusIndex === 0 : (tripIndex < 0 || tripIndex >= listedTrips.length - 1)}
              aria-label={rawList ? 'Older point' : 'Next trip'}
            >
              Next ›
            </button>
          </nav>
        )}
        <span className="last-known">
          {overview ? (
            <>
              <span className="last-known-label">On the map</span>
              <strong>{places.length}</strong>
            </>
          ) : latestFix?.gps_time && fmtLatLng(latestFix) ? (
            <>
              <span className="last-known-label">Last known</span>
              <strong>{fmtLatLng(latestFix)}</strong>
              <span className={`last-known-age live-age-${liveUpdateFreshness(latestFix.gps_time, liveTick, clockAhead)}`}>
                {fmtSeen(latestFix.gps_time, liveTick, clockAhead)}
              </span>
            </>
          ) : (
            <span className="last-known-label">Last known —</span>
          )}
        </span>
        {directionsUrl && (
          <a className="directions-link" href={directionsUrl} target="_blank" rel="noreferrer">
            {overview || trackerKind === 'itag' ? 'Directions to the car' : 'Directions'}
          </a>
        )}
        {(overview || trackerKind === 'gps') && gpsNoFix?.gps_time && (
          <span className="stat stat-no-fix">
            No position · {fmtSeen(gpsNoFix.gps_time, liveTick, TRACKER_CLOCK_AHEAD_MS)}
          </span>
        )}
        {overview ? null : latestFix ? (
          <>
            <span className="stat stat-live-primary">{nowPlace.title}</span>
            {latestFix.battery != null && latestFix.battery !== '' && (
              <span className="stat"><BatteryIcon level={latestFix.battery} /></span>
            )}
            {niuFacts(selectedTracker) && (
              <span className="stat">{niuFacts(selectedTracker)}</span>
            )}
            <button
              type="button"
              className={`follow-toggle ${liveFollow ? 'active' : ''}`}
              aria-pressed={liveFollow}
              onClick={toggleFollow}
            >
              {liveFollow ? 'Following' : 'Follow'}
            </button>
          </>
        ) : (
          <span className="stat">Waiting for a position…</span>
        )}
            {replayPoints.length > 1 && (
              <div className="replay-controls">
                <button
                  type="button"
                  className="play-btn"
                  onClick={() => {
                    setLiveFollow(false);
                    setReplaying(true);
                    setPlaying((p) => {
                      if (!p && frame >= replayPoints.length - 1) setFrame(0);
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
                  <option value={1}>1×</option>
                  <option value={2}>2×</option>
                  <option value={4}>4×</option>
                  <option value={8}>8×</option>
                  <option value={16}>16×</option>
                </select>
                <input
                  className="timeline"
                  type="range"
                  min={0}
                  max={replayPoints.length - 1}
                  value={replayIndex}
                  aria-label="Replay position"
                  onChange={(e) => {
                    setLiveFollow(false);
                    setReplaying(true);
                    setPlaying(false);
                    setFrame(Number(e.target.value));
                  }}
                />
                <button
                  type="button"
                  className={`follow-toggle ${centerReplay ? 'active' : ''}`}
                  aria-pressed={centerReplay}
                  onClick={() => setCenterReplay((on) => !on)}
                >
                  {centerReplay ? 'Centering' : 'Center'}
                </button>
                <span className="stat frame-counter">
                  {replayPoint
                    ? [
                      fmtTime(replayPoint.gps_time, clockAhead),
                      fmtAgo(replayPoint.gps_time, liveTick, clockAhead),
                    ].filter(Boolean).join(' · ')
                    : ''}
                  {' · '}
                  {replayIndex + 1} / {replayPoints.length}
                </span>
              </div>
            )}
            <span className="app-version" title="Release">{appVersion}</span>
      </footer>
    </div>
  );
}
