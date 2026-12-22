import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { fetchJson, fmtAgo, fmtFixStamp, fmtKm, fmtSince } from './api';
import {
  bearingDeg,
  fixAgeScale,
  NEXT_LINK,
  PREV_LINK,
  replayTail,
  TAIL_HOPS,
  trackDirections,
  PARK_COLOR,
  tripColor,
} from './geo';

const MARKER_SIZE = 24;
const MARKER_SIZE_LIVE = 32;
const REFERENCE_ZOOM = 13;
const STREET_ZOOM = 16;
const OSM_MAX_ZOOM = 19;

function referenceZoom(zoom) {
  if (zoom < 11) return 12;
  return Math.min(zoom, REFERENCE_ZOOM);
}

function normalizeHeading(angle) {
  const n = Number(angle);
  if (!Number.isFinite(n)) return null;
  return ((n % 360) + 360) % 360;
}

function vehicleMarkerHtml(angle, live) {
  const heading = normalizeHeading(angle);
  if (heading == null) {
    if (live) {
      return '<span class="live-ping"></span><span class="live-ping live-ping-delay"></span><span class="car-dot"></span>';
    }
    return '<div class="car-dot"></div>';
  }

  const arrow = `<svg class="vehicle-arrow" viewBox="0 0 24 24" aria-hidden="true" style="transform: rotate(${heading}deg)">
    <path d="M12 2 L18 20 L12 16 L6 20 Z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" />
  </svg>`;

  if (live) {
    return `<span class="live-ping"></span><span class="live-ping live-ping-delay"></span><span class="vehicle-body">${arrow}</span>`;
  }
  return `<span class="vehicle-body">${arrow}</span>`;
}

const GLYPH_SIZE = 32;
const GLYPH_GAP = 4;

function glyphClass(kind) {
  if (kind === 'itag') return 'tag';
  if (kind === 'niu') return 'niu';
  return 'gps';
}

function glyphMarkerHtml(items, live) {
  const pings = live
    ? '<span class="live-ping"></span><span class="live-ping live-ping-delay"></span>'
    : '';
  const glyphs = items.map((item) => {
    const kind = glyphClass(item.kind);
    return `<span class="place-glyph place-glyph-${kind}">${escapeHtml(item.icon)}</span>`;
  }).join('');
  return pings + glyphs;
}

function createGlyphIcon(items, live) {
  const glyphs = items.filter((item) => item?.icon);
  const width = glyphs.length * GLYPH_SIZE + Math.max(0, glyphs.length - 1) * GLYPH_GAP;
  const markerKind = glyphs.length > 0 && glyphs.every((item) => glyphClass(item.kind) === glyphClass(glyphs[0].kind))
    ? glyphClass(glyphs[0].kind)
    : 'gps';
  return L.divIcon({
    className: `car-marker place-marker place-glyph-marker ${live ? 'car-marker-live' : ''} ${markerKind === 'tag' ? 'place-glyph-tag-marker' : ''} ${markerKind === 'niu' ? 'place-glyph-niu-marker' : ''}`,
    html: glyphMarkerHtml(glyphs, live),
    iconSize: [width, GLYPH_SIZE],
    iconAnchor: [width / 2, GLYPH_SIZE / 2],
  });
}

function createVehicleIcon(current, live) {
  if (current?.icon) {
    return createGlyphIcon([{
      icon: current.icon,
      kind: current.kind === 'itag' || current.kind === 'niu' ? current.kind : 'gps',
    }], live);
  }
  const heading = normalizeHeading(current?.angle);
  const size = live ? MARKER_SIZE_LIVE : MARKER_SIZE;
  return L.divIcon({
    className: `car-marker ${live ? 'car-marker-live' : ''} ${heading != null ? 'car-marker-arrow' : ''}`,
    html: vehicleMarkerHtml(current?.angle, live),
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function latlngsOf(points) {
  return (points || [])
    .filter((p) => p && p.lat != null && p.lng != null)
    .map((p) => [Number(p.lat), Number(p.lng)]);
}

function addLine(layer, points, style, onClick) {
  const latlngs = latlngsOf(points);
  if (latlngs.length < 2) return;
  const line = L.polyline(latlngs, {
    lineCap: 'round',
    lineJoin: 'round',
    ...style,
  });
  if (onClick) line.on('click', onClick);
  line.addTo(layer);
}

function arrowIcon(bearing, color) {
  return L.divIcon({
    className: 'path-arrow',
    html: `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" style="transform: rotate(${bearing}deg)">
      <path d="M8 1.5 L13.5 14 L8 11 L2.5 14 Z" fill="${color}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round" />
    </svg>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

function addDirectionArrows(layer, points, color, max) {
  for (const mark of trackDirections(points, max)) {
    L.marker([mark.lat, mark.lng], {
      icon: arrowIcon(mark.bearing, color),
      interactive: false,
      keyboard: false,
    }).addTo(layer);
  }
}

function addEndpoint(layer, point, kind, compact) {
  if (point?.lat == null || point?.lng == null) return;
  const end = kind === 'end';
  L.circleMarker([Number(point.lat), Number(point.lng)], {
    radius: compact ? 5 : 7,
    color: '#ffffff',
    weight: 2,
    fillColor: end ? '#dc2626' : '#16a34a',
    fillOpacity: 1,
  }).bindTooltip(end ? 'Trip end' : 'Trip start', { direction: 'top' }).addTo(layer);
}

function splitRevealed(points, revealUntil) {
  if (!revealUntil || !points?.length) return { traveled: points || [], rest: [] };
  const limit = new Date(revealUntil).getTime();
  let cut = points.findIndex((p) => new Date(p.gps_time).getTime() > limit);
  if (cut < 0) return { traveled: points, rest: [] };
  if (cut === 0) cut = 1;
  return {
    traveled: points.slice(0, cut),
    rest: points.slice(cut - 1),
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function placeDistanceKm(a, b) {
  const r = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

const CLUSTER_PX = 44;
const FIX_PILE_PX = 18;

function clusterByPixel(items, radius) {
  const limit = radius * radius;
  const groups = [];
  for (const item of items) {
    const hit = groups.find((group) => group.items.some((other) => {
      const dx = other.x - item.x;
      const dy = other.y - item.y;
      return dx * dx + dy * dy <= limit;
    }));
    if (hit) hit.items.push(item);
    else groups.push({ items: [item] });
  }
  return groups;
}

function createClusterIcon(count) {
  return L.divIcon({
    className: 'car-marker place-marker place-cluster-marker',
    html: `<span class="place-cluster">${count}</span>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

function ringLatLngs(map, lat, lng, count) {
  const center = map.latLngToLayerPoint([lat, lng]);
  const radius = 24 + count * 8;
  return Array.from({ length: count }, (_, index) => {
    const angle = (-Math.PI / 2) + ((2 * Math.PI * index) / count);
    return map.layerPointToLatLng([
      center.x + Math.cos(angle) * radius,
      center.y + Math.sin(angle) * radius,
    ]);
  });
}

function createPlaceIcon(kind, members) {
  const glyphs = [];
  const seen = new Set();
  for (const member of members || []) {
    if (!member?.icon) continue;
    const itemKind = member.kind === 'itag' || member.kind === 'niu' ? member.kind : 'gps';
    const key = `${itemKind}:${member.icon}`;
    if (seen.has(key)) continue;
    seen.add(key);
    glyphs.push({ icon: member.icon, kind: itemKind });
  }
  if (glyphs.length) return createGlyphIcon(glyphs, false);
  const gps = kind !== 'itag';
  const size = gps ? 22 : 16;
  return L.divIcon({
    className: `car-marker place-marker ${gps ? 'place-gps' : 'place-tag'}`,
    html: '<span class="place-pin"></span>',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function addPlaceMarker(layer, place, onSelect) {
  const marker = L.marker([place.lat, place.lng], {
    icon: createPlaceIcon(place.kind, [place]),
    keyboard: true,
    zIndexOffset: 500,
  });
  marker.bindTooltip(escapeHtml(place.label), {
    direction: 'top',
    offset: [0, -8],
    className: 'place-label',
    opacity: 1,
  });
  marker.on('click', (event) => {
    L.DomEvent.stopPropagation(event);
    onSelect?.(place.id);
  });
  marker.addTo(layer);
}

function openCluster(map, members, onSpider) {
  const bounds = L.latLngBounds(members.map((member) => [Number(member.lat), Number(member.lng)]));
  const center = bounds.getCenter();
  const span = Math.max(
    Math.abs(bounds.getNorth() - bounds.getSouth()),
    Math.abs(bounds.getEast() - bounds.getWest()),
  );
  let needed = map.getZoom();
  if (span > 1e-6) needed = map.getBoundsZoom(bounds.pad(1), false);
  if (Number.isFinite(needed) && needed > map.getZoom() + 0.2) {
    map.setView(center, Math.min(needed, map.getZoom() + 2, map.getMaxZoom()));
    return;
  }
  onSpider?.(members);
}

function drawPlaces(layer, places, map, onSelect, spiderIds, onSpider) {
  layer.clearLayers();
  const open = new Set(spiderIds || []);
  const loose = [];
  const spiderMembers = [];
  for (const place of places || []) {
    if (open.has(place.id)) spiderMembers.push(place);
    else loose.push(place);
  }
  if (spiderMembers.length) {
    const lat = spiderMembers.reduce((sum, place) => sum + place.lat, 0) / spiderMembers.length;
    const lng = spiderMembers.reduce((sum, place) => sum + place.lng, 0) / spiderMembers.length;
    const laid = ringLatLngs(map, lat, lng, spiderMembers.length);
    const origin = L.latLng(lat, lng);
    spiderMembers.forEach((place, index) => {
      const at = laid[index];
      L.polyline([origin, at], {
        color: '#8b9cb3',
        weight: 1,
        opacity: 0.85,
        interactive: false,
      }).addTo(layer);
      addPlaceMarker(layer, { ...place, lat: at.lat, lng: at.lng }, onSelect);
    });
  }
  const projected = loose.map((place) => {
    const point = map.latLngToLayerPoint([place.lat, place.lng]);
    return { place, x: point.x, y: point.y };
  });
  for (const group of clusterByPixel(projected, CLUSTER_PX)) {
    if (group.items.length === 1) {
      addPlaceMarker(layer, group.items[0].place, onSelect);
      continue;
    }
    const members = group.items.map((item) => item.place);
    const x = group.items.reduce((sum, item) => sum + item.x, 0) / group.items.length;
    const y = group.items.reduce((sum, item) => sum + item.y, 0) / group.items.length;
    const at = map.layerPointToLatLng([x, y]);
    const marker = L.marker(at, {
      icon: createClusterIcon(members.length),
      keyboard: true,
      zIndexOffset: 300,
    });
    marker.bindTooltip(members.map((member) => escapeHtml(member.label)).join('<br>'), {
      direction: 'top',
      offset: [0, -8],
      className: 'place-label',
      opacity: 1,
    });
    marker.on('click', (event) => {
      L.DomEvent.stopPropagation(event);
      openCluster(map, members, onSpider);
    });
    marker.addTo(layer);
  }
}

function sameSpot(a, b) {
  if (a?.lat == null || a?.lng == null || b?.lat == null || b?.lng == null) return false;
  return placeDistanceKm(a, b) < 0.02;
}

function hopLabel(from, to) {
  const km = placeDistanceKm(from, to);
  const dist = km >= 0.001 ? fmtKm(km) : '';
  const gap = fmtSince(from.gps_time, to.gps_time);
  return [dist, gap].filter(Boolean).join(' · ');
}

function addLinkSegment(layer, from, to, color, opacity = 1, { label = '', arrow = false } = {}) {
  if (from?.lat == null || from?.lng == null || to?.lat == null || to?.lng == null) return;
  if (placeDistanceKm(from, to) < 0.001) return;
  const latlngs = [[Number(from.lat), Number(from.lng)], [Number(to.lat), Number(to.lng)]];
  L.polyline(latlngs, {
    color: '#0f172a',
    weight: 8,
    opacity: opacity * 0.9,
    lineCap: 'round',
    interactive: false,
  }).addTo(layer);
  L.polyline(latlngs, {
    color,
    weight: 5,
    opacity,
    lineCap: 'round',
    interactive: false,
  }).addTo(layer);
  const lat = (Number(from.lat) + Number(to.lat)) / 2;
  const lng = (Number(from.lng) + Number(to.lng)) / 2;
  if (arrow) {
    L.marker([lat, lng], {
      icon: arrowIcon(bearingDeg(from, to), color),
      opacity,
      interactive: false,
      keyboard: false,
    }).addTo(layer);
  }
  if (label) {
    const anchor = L.marker([lat, lng], {
      icon: L.divIcon({ className: 'hop-anchor', iconSize: [1, 1], iconAnchor: [0, 0] }),
      interactive: false,
      keyboard: false,
      opacity: 0,
    });
    anchor.bindTooltip(label, {
      permanent: true,
      direction: 'top',
      offset: [0, -10],
      className: 'hop-label',
      opacity: 1,
    });
    anchor.addTo(layer);
  }
}

function createFixPileIcon(count, color) {
  return L.divIcon({
    className: 'car-marker place-marker place-cluster-marker',
    html: `<span class="place-cluster fix-pile" style="background:${color}">${count}</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}

function addFixDot(layer, point, index, points, selectedIndex, colorOf, limit, clockAhead, onPick, at) {
  const selected = index === selectedIndex;
  const linkColor = index === selectedIndex - 1 ? PREV_LINK : (index === selectedIndex + 1 ? NEXT_LINK : null);
  const when = Date.parse(point.gps_time);
  const upcoming = limit != null && Number.isFinite(when) && when > limit;
  const dot = L.circleMarker(at || [Number(point.lat), Number(point.lng)], {
    radius: selected || linkColor ? 8 : 6,
    color: '#ffffff',
    weight: selected || linkColor ? 3 : 2,
    fillColor: linkColor || colorOf(point),
    fillOpacity: upcoming && !linkColor ? 0.28 : 1,
    opacity: upcoming && !linkColor ? 0.4 : 1,
  });
  const prev = index > 0 ? points[index - 1] : null;
  const ago = selected ? fmtAgo(point.gps_time, Date.now(), clockAhead) : '';
  const stamp = fmtFixStamp(point.gps_time, prev?.gps_time, clockAhead);
  dot.bindTooltip(ago ? `${stamp} · ${ago}` : stamp, {
    direction: 'top',
    className: 'place-label',
    opacity: 1,
  });
  dot.on('click', (event) => {
    L.DomEvent.stopPropagation(event);
    onPick?.(point);
  });
  return { dot, selected, linkColor };
}

function addFixDots(layer, points, activePointId, clockAhead, onPick, revealUntil, map, spiderIds, onSpider) {
  const colorOf = fixAgeScale(points);
  const limit = revealUntil ? new Date(revealUntil).getTime() : null;
  const selectedIndex = points.findIndex((point) => (
    activePointId != null && String(point?.id) === String(activePointId)
  ));
  const selectedPoint = selectedIndex >= 0 ? points[selectedIndex] : null;
  const pinned = new Set();
  if (selectedIndex >= 0) {
    for (let i = selectedIndex - TAIL_HOPS; i <= selectedIndex + 1; i += 1) {
      if (i >= 0 && i < points.length) pinned.add(i);
    }
    for (const seg of replayTail(points, selectedIndex)) {
      const full = seg.hop === 1;
      const opacity = full ? 1 : Math.max(0.22, 1 - (seg.hop - 1) * 0.25);
      addLinkSegment(layer, seg.from, seg.to, full ? PREV_LINK : '#475569', opacity, {
        label: full ? hopLabel(seg.from, seg.to) : '',
        arrow: full,
      });
    }
    const next = points[selectedIndex + 1];
    if (selectedPoint && next) {
      addLinkSegment(layer, selectedPoint, next, NEXT_LINK, 1, {
        label: hopLabel(selectedPoint, next),
        arrow: true,
      });
    }
  }

  const selectedDots = [];
  const neighborDots = [];
  const placeDot = (point, index, at) => {
    const drawn = addFixDot(layer, point, index, points, selectedIndex, colorOf, limit, clockAhead, onPick, at);
    if (drawn.selected) selectedDots.push(drawn.dot);
    else if (drawn.linkColor) neighborDots.push(drawn.dot);
    else drawn.dot.addTo(layer);
  };

  const open = new Set((spiderIds || []).map((id) => String(id)));
  const loose = [];
  const spider = [];
  const pinnedDots = [];
  points.forEach((point, index) => {
    if (point?.lat == null || point?.lng == null) return;
    if (pinned.has(index) || !map) {
      pinnedDots.push({ point, index });
      return;
    }
    if (open.has(String(point.id))) spider.push({ point, index });
    else loose.push({ point, index });
  });

  if (map && spider.length) {
    const lat = spider.reduce((sum, item) => sum + Number(item.point.lat), 0) / spider.length;
    const lng = spider.reduce((sum, item) => sum + Number(item.point.lng), 0) / spider.length;
    const laid = ringLatLngs(map, lat, lng, spider.length);
    const origin = L.latLng(lat, lng);
    spider.forEach((item, index) => {
      const at = laid[index];
      L.polyline([origin, at], {
        color: '#8b9cb3',
        weight: 1,
        opacity: 0.85,
        interactive: false,
      }).addTo(layer);
      placeDot(item.point, item.index, [at.lat, at.lng]);
    });
  }

  if (map && loose.length) {
    const projected = loose.map((item) => {
      const xy = map.latLngToLayerPoint([item.point.lat, item.point.lng]);
      return { ...item, x: xy.x, y: xy.y };
    });
    for (const group of clusterByPixel(projected, FIX_PILE_PX)) {
      if (group.items.length === 1) {
        placeDot(group.items[0].point, group.items[0].index);
        continue;
      }
      const members = group.items.map((item) => item.point);
      const x = group.items.reduce((sum, item) => sum + item.x, 0) / group.items.length;
      const y = group.items.reduce((sum, item) => sum + item.y, 0) / group.items.length;
      const at = map.layerPointToLatLng([x, y]);
      const newest = members[members.length - 1];
      const marker = L.marker(at, {
        icon: createFixPileIcon(members.length, colorOf(newest)),
        keyboard: true,
        zIndexOffset: 300,
      });
      marker.bindTooltip(`${members.length} fixes`, {
        direction: 'top',
        className: 'place-label',
        opacity: 1,
      });
      marker.on('click', (event) => {
        L.DomEvent.stopPropagation(event);
        openCluster(map, members, onSpider);
      });
      marker.addTo(layer);
    }
  }

  pinnedDots.forEach((item) => placeDot(item.point, item.index));
  neighborDots.forEach((dot) => dot.addTo(layer));
  selectedDots.forEach((dot) => dot.addTo(layer));
}

function drawSessions(layer, sessions, activeId, revealUntil, onSelect, current, replaying, onPickPoint, activePointId, clockAhead, map, spiderIds, onSpider, connectPath) {
  layer.clearLayers();
  const session = (sessions || []).find((s) => s.id === activeId);
  if (!session) return;
  const color = tripColor(session);
  const select = () => onSelect?.(session.id);
  const points = session.points || [];
  if (session.kind === 'raw') {
    if (connectPath) {
      const { traveled, rest } = splitRevealed(points, revealUntil);
      addLine(layer, rest, { color: '#64748b', weight: 3, opacity: 0.35 });
      addLine(layer, traveled, { color: '#334155', weight: 4, opacity: 0.8 });
    }
    addFixDots(layer, points, activePointId, clockAhead, onPickPoint, revealUntil, map, spiderIds, onSpider);
    return;
  }
  if (session.kind === 'park') {
    const parked = points[0];
    if (parked?.lat == null || parked?.lng == null) return;
    const markerOnPark = current?.lat != null && current?.lng != null
      && placeDistanceKm(parked, current) < 0.05;
    if (markerOnPark) return;
    L.circleMarker([Number(parked.lat), Number(parked.lng)], {
      radius: 8,
      color: '#ffffff',
      weight: 2,
      fillColor: PARK_COLOR,
      fillOpacity: 1,
    }).bindTooltip('Parked', { direction: 'top' }).addTo(layer);
    return;
  }
  const { traveled, rest } = splitRevealed(points, revealUntil);
  addLine(layer, rest, { color, weight: 3, opacity: 0.35 }, select);
  addLine(layer, traveled, { color, weight: 5, opacity: 0.95 }, select);
  addDirectionArrows(layer, rest.length > 1 ? rest : [], color, 4);
  addDirectionArrows(layer, traveled, color, 6);
  if (!(replaying && sameSpot(points[0], current))) addEndpoint(layer, points[0], 'start', false);
  if (!replaying) addEndpoint(layer, points[points.length - 1], 'end', false);
}

export default function MapView({
  sessions,
  activeSessionId,
  revealUntil,
  fitRequest,
  lastKnown,
  current,
  isLive,
  followEnabled,
  places,
  onSelectPlace,
  onUserMove,
  onRecenter,
  onSelectSession,
  onSelectPoint,
  activePointId,
  clockAhead = 0,
  connectPath = false,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const trackLayerRef = useRef(null);
  const placesLayerRef = useRef(null);
  const spiderRef = useRef(null);
  const fixSpiderRef = useRef(null);
  const markerRef = useRef(null);
  const suppressPanRef = useRef(false);
  const followRef = useRef(false);
  const onUserMoveRef = useRef(onUserMove);
  const onSelectRef = useRef(onSelectSession);
  const onSelectPointRef = useRef(onSelectPoint);
  const onSelectPlaceRef = useRef(onSelectPlace);
  const fittedTokenRef = useRef(0);

  onUserMoveRef.current = onUserMove;
  onSelectRef.current = onSelectSession;
  onSelectPointRef.current = onSelectPoint;
  onSelectPlaceRef.current = onSelectPlace;
  const followPosition = followEnabled;
  followRef.current = followPosition;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const map = L.map(containerRef.current, {
      zoomControl: false,
      maxZoom: OSM_MAX_ZOOM,
      minZoom: 3,
    }).setView([45.46, 9.19], 6);
    L.control.zoom({ position: 'topright' }).addTo(map);
    const base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: OSM_MAX_ZOOM,
      minZoom: 3,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 0,
    }).addTo(map);

    trackLayerRef.current = L.layerGroup().addTo(map);
    placesLayerRef.current = L.layerGroup().addTo(map);
    markerRef.current = L.marker([45.46, 9.19], {
      icon: createVehicleIcon(null, false),
      opacity: 0,
      interactive: false,
    }).addTo(map);
    mapRef.current = map;

    const resize = () => map.invalidateSize();
    const ro = new ResizeObserver(resize);
    ro.observe(containerRef.current);
    window.addEventListener('orientationchange', resize);
    setTimeout(resize, 100);

    const onDragStart = () => {
      if (!suppressPanRef.current && followRef.current) onUserMoveRef.current?.();
    };

    map.on('dragstart', onDragStart);

    let cancelled = false;
    fetchJson('/api/map').then((cfg) => {
      if (cancelled || !cfg?.url || !(Number(cfg.maxZoom) > map.getMaxZoom())) return;
      map.setMaxZoom(cfg.maxZoom);
      map.removeLayer(base);
      L.tileLayer(cfg.url, {
        attribution: cfg.attribution,
        subdomains: cfg.subdomains,
        maxZoom: cfg.maxZoom,
        minZoom: 3,
        updateWhenIdle: true,
        updateWhenZooming: false,
        keepBuffer: 0,
      }).addTo(map);
    }).catch((err) => console.error(err));

    return () => {
      cancelled = true;
      ro.disconnect();
      window.removeEventListener('orientationchange', resize);
      map.off('dragstart', onDragStart);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const trackLayer = trackLayerRef.current;
    if (!map || !trackLayer) return undefined;
    const draw = () => {
      if (places) {
        trackLayer.clearLayers();
        return;
      }
      drawSessions(
        trackLayer,
        sessions,
        activeSessionId,
        revealUntil,
        (id) => onSelectRef.current?.(id),
        current,
        revealUntil != null || current?.replaying,
        (point) => onSelectPointRef.current?.(point),
        activePointId,
        clockAhead,
        map,
        fixSpiderRef.current,
        (members) => {
          fixSpiderRef.current = members.map((member) => member.id);
          draw();
        },
        connectPath,
      );
    };
    draw();
    const onZoom = () => {
      fixSpiderRef.current = null;
      draw();
    };
    map.on('zoomend', onZoom);
    return () => map.off('zoomend', onZoom);
  }, [sessions, activeSessionId, revealUntil, places, current?.lat, current?.lng, current?.replaying, activePointId, clockAhead, connectPath]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = placesLayerRef.current;
    if (!map || !layer) return undefined;
    if (!places) {
      layer.clearLayers();
      spiderRef.current = null;
      return undefined;
    }
    const draw = () => {
      drawPlaces(
        layer,
        places,
        map,
        (id) => onSelectPlaceRef.current?.(id),
        spiderRef.current,
        (members) => {
          spiderRef.current = members.map((member) => member.id);
          draw();
        },
      );
    };
    draw();
    const onZoom = () => {
      spiderRef.current = null;
      draw();
    };
    map.on('zoomend', onZoom);
    return () => map.off('zoomend', onZoom);
  }, [places]);

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker || places) return;
    marker.setIcon(createVehicleIcon(current, isLive));
  }, [isLive, current?.angle, current?.lat, current?.lng, current?.icon, current?.kind, places]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;
    if (places) {
      marker.setOpacity(0);
      return;
    }
    if (!current || current.lat == null || current.lng == null) {
      marker.setOpacity(0);
      return;
    }

    marker.setOpacity(1);
    marker.setLatLng([current.lat, current.lng]);
    if (followPosition) {
      suppressPanRef.current = true;
      map.panTo([current.lat, current.lng], { animate: true });
      map.once('moveend', () => { suppressPanRef.current = false; });
    }
  }, [current?.lat, current?.lng, current?.gps_time, followPosition, places]);

  const handleRecenter = () => {
    const map = mapRef.current;
    const marker = markerRef.current;
    onRecenter?.();
    if (!map || !marker) return;
    const latLng = marker.getLatLng();
    suppressPanRef.current = true;
    map.setView(latLng, referenceZoom(map.getZoom()), { animate: true });
    map.once('moveend', () => { suppressPanRef.current = false; });
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitRequest?.token || followPosition) return;
    if (fittedTokenRef.current === fitRequest.token) return;

    if (fitRequest.mode === 'fleet') {
      const latlngs = latlngsOf(places);
      if (!latlngs.length) return;
      fittedTokenRef.current = fitRequest.token;
      suppressPanRef.current = true;
      if (latlngs.length === 1) map.setView(latlngs[0], REFERENCE_ZOOM);
      else map.fitBounds(L.latLngBounds(latlngs), { padding: [64, 64], maxZoom: REFERENCE_ZOOM });
      map.once('moveend', () => { suppressPanRef.current = false; });
      setTimeout(() => map.invalidateSize(), 50);
      return;
    }

    if (fitRequest.mode === 'point') {
      const lat = Number(fitRequest.lat);
      const lng = Number(fitRequest.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      fittedTokenRef.current = fitRequest.token;
      suppressPanRef.current = true;
      map.setView([lat, lng], Math.min(map.getMaxZoom(), Math.max(map.getZoom(), STREET_ZOOM)));
      map.once('moveend', () => { suppressPanRef.current = false; });
      setTimeout(() => map.invalidateSize(), 50);
      return;
    }

    const known = latlngsOf(lastKnown ? [lastKnown] : []);
    if (fitRequest.mode === 'latest') {
      if (known.length === 0) return;
      fittedTokenRef.current = fitRequest.token;
      suppressPanRef.current = true;
      map.setView(known[0], REFERENCE_ZOOM);
      map.once('moveend', () => { suppressPanRef.current = false; });
      setTimeout(() => map.invalidateSize(), 50);
      return;
    }

    const source = (sessions || []).filter((s) => s.id === activeSessionId);
    const latlngs = source.flatMap((s) => latlngsOf(s.points));
    if (!latlngs.length && known.length) latlngs.push(known[0]);
    if (latlngs.length === 0) return;
    if (latlngs.length === 1) {
      fittedTokenRef.current = fitRequest.token;
      suppressPanRef.current = true;
      map.setView(latlngs[0], Math.min(map.getMaxZoom(), STREET_ZOOM));
      map.once('moveend', () => { suppressPanRef.current = false; });
    } else {
      const bounds = L.latLngBounds(latlngs);
      if (!bounds.isValid()) return;
      fittedTokenRef.current = fitRequest.token;
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: map.getMaxZoom() });
    }
    setTimeout(() => map.invalidateSize(), 50);
  }, [fitRequest, sessions, activeSessionId, followPosition, lastKnown?.lat, lastKnown?.lng, places]);

  const showRecenter = isLive && !followEnabled;

  return (
    <div className="map-container">
      <div ref={containerRef} className="map" />
      {showRecenter && (
        <button
          type="button"
          className="map-recenter-btn"
          onClick={handleRecenter}
          aria-label="Center on tracker"
          title="Center on tracker"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <circle cx="12" cy="12" r="3" fill="currentColor" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
          </svg>
        </button>
      )}
    </div>
  );
}
