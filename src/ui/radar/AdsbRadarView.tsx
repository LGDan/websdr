import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  findNearbyAirports,
  loadAirports,
  type AirportEntry,
  type NearbyAirport,
} from '../../data/airports';
import {
  computeGeoBounds,
  filterVisiblePolylines,
  loadWorldGeo,
  type GeoPolyline,
  type WorldGeoData,
} from '../../data/worldGeo';
import { computeRangeBearingNm } from '../../decoders/adsb/adsbDissector';
import type { AdsbAircraftState, GeoPoint } from '../../decoders/types';

export interface RadarPacketPing {
  id: string;
  timestampMs: number;
  protocol: string;
  sourceLabel: string;
  rawSourceLabel: string;
  summary: string;
  lat: number;
  lon: number;
  kind?: 'coord' | 'postal';
  postalLabel?: string;
}

interface AdsbRadarViewProps {
  aircraft: readonly AdsbAircraftState[];
  packetPings?: readonly RadarPacketPing[];
  rxPos: GeoPoint | null;
  geoStatus: 'idle' | 'locating' | 'ready' | 'error';
  geoError: string | null;
  adsbEnabled: boolean;
  isMobile?: boolean;
  onRequestGeolocation: () => void;
  onSetManualLocation: (pos: GeoPoint) => void;
  onQuickStartAdsb: () => void;
}

const RANGE_OPTIONS_NM = [10, 25, 50, 100, 150, 250, 500] as const;
const NM_TO_KM = 1.852;
const PACKET_PING_CALLOUT_MS = 30_000;

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function wrapBubbleText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        // Hard-clip a single overlong token
        let clipped = word;
        while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(`${clipped}…`);
        current = '';
      }
      if (lines.length === maxLines) {
        let last = lines[maxLines - 1];
        if (!last.endsWith('…')) {
          while (last.length > 3 && ctx.measureText(`${last}…`).width > maxWidth) {
            last = last.slice(0, -1);
          }
          lines[maxLines - 1] = `${last}…`;
        }
        return lines;
      }
    }
  }
  if (current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      let last = lines[maxLines - 1];
      while (last.length > 3 && ctx.measureText(`${last}…`).width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = `${last}…`;
    }
  }
  return lines;
}

function altitudeColor(altFt: number | null): string {
  if (altFt === null) return '#cbd5e1';
  if (altFt < 5_000) return '#f59e0b'; // Low approach / departure
  if (altFt < 15_000) return '#34d399'; // Climb / descent
  if (altFt < 30_000) return '#38bdf8'; // Mid altitude
  return '#a78bfa'; // High cruise
}

function formatFlightLevel(altFt: number | null): string {
  if (altFt === null) return '---';
  if (altFt >= 10_000) {
    return `FL${Math.round(altFt / 100)
      .toString()
      .padStart(3, '0')}`;
  }
  return `${altFt.toLocaleString()}ft`;
}

function formatCoord(val: number, posHem: string, negHem: string): string {
  const hem = val >= 0 ? posHem : negHem;
  return `${Math.abs(val).toFixed(4)}°${hem}`;
}

interface ScreenBlip {
  ac: AdsbAircraftState;
  x: number;
  y: number;
  rangeNm: number;
  bearingDeg: number;
}

interface ScreenAirport {
  airport: NearbyAirport;
  x: number;
  y: number;
}

interface ScreenPacketPing {
  ping: RadarPacketPing;
  x: number;
  y: number;
  pxX: number;
  pxY: number;
  rangeNm: number;
  bearingDeg: number;
}

export const AdsbRadarView: React.FC<AdsbRadarViewProps> = ({
  aircraft,
  packetPings = [],
  rxPos,
  geoStatus,
  geoError,
  adsbEnabled,
  isMobile = false,
  onRequestGeolocation,
  onSetManualLocation,
  onQuickStartAdsb,
}) => {
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [mobileLayersOpen, setMobileLayersOpen] = useState(false);
  const radarTouchRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const radarPinchRef = useRef<{ startDist: number; startRangeIdx: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const blipsRef = useRef<ScreenBlip[]>([]);
  const airportsScreenRef = useRef<ScreenAirport[]>([]);
  const pingsScreenRef = useRef<ScreenPacketPing[]>([]);

  const [rangeNm, setRangeNm] = useState<number>(50);
  const [unit, setUnit] = useState<'nm' | 'km'>('nm');
  const [showAirports, setShowAirports] = useState<boolean>(true);
  const [showBorders, setShowBorders] = useState<boolean>(true);
  const [allAirports, setAllAirports] = useState<AirportEntry[]>([]);
  const [worldGeo, setWorldGeo] = useState<WorldGeoData | null>(null);
  const [selectedIcao, setSelectedIcao] = useState<string | null>(null);
  const [hoveredIcao, setHoveredIcao] = useState<string | null>(null);
  const [hoveredAirport, setHoveredAirport] = useState<NearbyAirport | null>(null);
  const [hoveredPingId, setHoveredPingId] = useState<string | null>(null);
  const [selectedPingId, setSelectedPingId] = useState<string | null>(null);
  const [editingCoords, setEditingCoords] = useState(false);
  const [latInput, setLatInput] = useState('');
  const [lonInput, setLonInput] = useState('');

  // Lazily load local offline OurAirports & Natural Earth datasets when Radar mounts
  useEffect(() => {
    let alive = true;
    void loadAirports().then((list) => {
      if (alive) setAllAirports(list);
    });
    void loadWorldGeo().then((geo) => {
      if (alive) setWorldGeo(geo);
    });
    return () => {
      alive = false;
    };
  }, []);

  const nearbyAirports = useMemo(() => {
    if (!showAirports || !rxPos || allAirports.length === 0) return [];
    // Show medium + large up to 150 nm; at 250 nm show large airports only to keep scope crisp
    return findNearbyAirports(allAirports, rxPos, rangeNm, rangeNm <= 150);
  }, [showAirports, rxPos, allAirports, rangeNm]);

  const visibleGeo = useMemo(() => {
    if (!showBorders || !rxPos || !worldGeo) return null;
    const bounds = computeGeoBounds(rxPos, rangeNm);
    return {
      bounds,
      coastlines: filterVisiblePolylines(worldGeo.coastlines, bounds),
      borders: filterVisiblePolylines(worldGeo.borders, bounds),
    };
  }, [showBorders, rxPos, worldGeo, rangeNm]);

  // Auto-request browser geolocation once when Radar opens and no receiver position is set yet
  const autoRequestedRef = useRef(false);
  useEffect(() => {
    if (!rxPos && geoStatus === 'idle' && !autoRequestedRef.current) {
      autoRequestedRef.current = true;
      onRequestGeolocation();
    }
  }, [rxPos, geoStatus, onRequestGeolocation]);

  const plottedCount = useMemo(
    () => aircraft.filter((a) => a.lat !== null && a.lon !== null).length,
    [aircraft],
  );

  const selectedAc = useMemo(
    () => (selectedIcao ? aircraft.find((a) => a.icao === selectedIcao) ?? null : null),
    [aircraft, selectedIcao],
  );

  const selectedMetrics = useMemo(() => {
    if (!selectedAc || !rxPos || selectedAc.lat === null || selectedAc.lon === null) return null;
    return computeRangeBearingNm(rxPos.lat, rxPos.lon, selectedAc.lat, selectedAc.lon);
  }, [selectedAc, rxPos]);

  // Render crisp high-DPI ATC Radar Scope
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const cx = w * 0.5;
      const cy = h * 0.5;
      const margin = Math.round(34 * dpr);
      const radius = Math.max(40 * dpr, Math.min(cx, cy) - margin);

      // 1. Deep slate background + circular scope glow
      ctx.fillStyle = '#040811';
      ctx.fillRect(0, 0, w, h);

      const scopeGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      scopeGrad.addColorStop(0, '#0c1829');
      scopeGrad.addColorStop(0.7, '#08111e');
      scopeGrad.addColorStop(1, '#050b15');
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = scopeGrad;
      ctx.fill();

      // 2. Azimuth spokes (every 30 deg) & clipped scope layers
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      const project = rxPos
        ? (lat: number, lon: number) => {
            const { rangeNm: dist, bearingDeg } = computeRangeBearingNm(
              rxPos.lat,
              rxPos.lon,
              lat,
              lon,
            );
            const normR = dist / rangeNm;
            const brgRad = (bearingDeg * Math.PI) / 180;
            return {
              x: cx + normR * radius * Math.sin(brgRad),
              y: cy - normR * radius * Math.cos(brgRad),
              rangeNm: dist,
              bearingDeg,
            };
          }
        : null;

      // 2a. Coastlines & Country Land Borders (Natural Earth 1:50m)
      if (project && visibleGeo) {
        const { minLat, maxLat, minLon, maxLon } = visibleGeo.bounds;

        const segmentOverlapsBounds = (
          lon1: number,
          lat1: number,
          lon2: number,
          lat2: number,
        ): boolean => {
          const sMaxLat = lat1 > lat2 ? lat1 : lat2;
          const sMinLat = lat1 < lat2 ? lat1 : lat2;
          if (sMaxLat < minLat || sMinLat > maxLat) return false;
          const sMaxLon = lon1 > lon2 ? lon1 : lon2;
          const sMinLon = lon1 < lon2 ? lon1 : lon2;
          if (sMaxLon >= minLon && sMinLon <= maxLon) return true;
          if (minLon < -180 && sMaxLon >= minLon + 360 && sMinLon <= maxLon + 360) return true;
          if (maxLon > 180 && sMaxLon >= minLon - 360 && sMinLon <= maxLon - 360) return true;
          return false;
        };

        const strokeGeoPolylines = (polylines: readonly GeoPolyline[]) => {
          ctx.beginPath();
          for (let i = 0; i < polylines.length; i++) {
            const coords = polylines[i].coords;
            let penDown = false;
            for (let p = 0; p < coords.length - 2; p += 2) {
              const lon1 = coords[p];
              const lat1 = coords[p + 1];
              const lon2 = coords[p + 2];
              const lat2 = coords[p + 3];
              // Avoid wrapping lines across the antimeridian
              if (Math.abs(lon2 - lon1) > 180) {
                penDown = false;
                continue;
              }
              if (!segmentOverlapsBounds(lon1, lat1, lon2, lat2)) {
                penDown = false;
                continue;
              }
              if (!penDown) {
                const p1 = project(lat1, lon1);
                ctx.moveTo(p1.x, p1.y);
                penDown = true;
              }
              const p2 = project(lat2, lon2);
              ctx.lineTo(p2.x, p2.y);
            }
          }
          ctx.stroke();
        };

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        if (visibleGeo.coastlines.length > 0) {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
          ctx.lineWidth = Math.max(1, 1.15 * dpr);
          ctx.setLineDash([]);
          strokeGeoPolylines(visibleGeo.coastlines);
        }

        if (visibleGeo.borders.length > 0) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.36)';
          ctx.lineWidth = Math.max(0.9, 1.05 * dpr);
          ctx.setLineDash([4 * dpr, 4 * dpr]);
          strokeGeoPolylines(visibleGeo.borders);
          ctx.setLineDash([]);
        }

        ctx.restore();
      }

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.10)';
      ctx.lineWidth = Math.max(1, 0.8 * dpr);
      for (let deg = 0; deg < 360; deg += 30) {
        const rad = ((deg - 90) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius);
        ctx.stroke();
      }

      // 3. Concentric range rings (4 rings)
      const numRings = 4;
      ctx.font = `${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      for (let r = 1; r <= numRings; r++) {
        const rr = (radius * r) / numRings;
        ctx.beginPath();
        ctx.arc(cx, cy, rr, 0, Math.PI * 2);
        if (r < numRings) {
          ctx.setLineDash([4 * dpr, 5 * dpr]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.19)';
          ctx.lineWidth = Math.max(1, 0.9 * dpr);
        } else {
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
          ctx.lineWidth = Math.max(1.2, 1.4 * dpr);
        }
        ctx.stroke();

        // Inline range label near top-right of each ring
        const ringDistNm = (rangeNm * r) / numRings;
        const label =
          unit === 'nm'
            ? `${Number.isInteger(ringDistNm) ? ringDistNm : ringDistNm.toFixed(1)} nm`
            : `${Math.round(ringDistNm * NM_TO_KM)} km`;

        const lx = cx + rr * Math.sin((38 * Math.PI) / 180);
        const ly = cy - rr * Math.cos((38 * Math.PI) / 180);
        ctx.fillStyle = 'rgba(125, 211, 252, 0.65)';
        ctx.fillText(label, lx, ly - 3 * dpr);
      }
      ctx.setLineDash([]);

      // 4. Receiver Center Reticle (RX)
      const ret = 7 * dpr;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
      ctx.beginPath();
      ctx.moveTo(cx - ret, cy);
      ctx.lineTo(cx + ret, cy);
      ctx.moveTo(cx, cy - ret);
      ctx.lineTo(cx, cy + ret);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 3 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();

      ctx.fillStyle = 'rgba(56, 189, 248, 0.78)';
      ctx.textAlign = 'left';
      ctx.fillText('RX', cx + 9 * dpr, cy + 4 * dpr);

      // 4b. Plot Nearby Airports with True Runway Heading Bars (underneath aircraft layer)
      const screenAirports: ScreenAirport[] = [];
      if (rxPos && nearbyAirports.length > 0) {
        ctx.textAlign = 'center';
        for (const ap of nearbyAirports) {
          const normR = ap.rangeNm / rangeNm;
          const brgRad = (ap.bearingDeg * Math.PI) / 180;
          const ax = cx + normR * radius * Math.sin(brgRad);
          const ay = cy - normR * radius * Math.cos(brgRad);

          screenAirports.push({ airport: ap, x: ax / dpr, y: ay / dpr });

          const isLarge = ap.size === 2;
          const isHov = hoveredAirport?.icao === ap.icao;
          const symR = (isLarge ? 5.0 : 3.5) * dpr;

          ctx.save();
          const hasRunways = ap.runways.length > 0;

          // Subtle aerodrome center ring
          ctx.strokeStyle = isHov
            ? 'rgba(248, 250, 252, 0.85)'
            : isLarge
              ? hasRunways
                ? 'rgba(148, 163, 184, 0.36)'
                : 'rgba(148, 163, 184, 0.78)'
              : hasRunways
                ? 'rgba(100, 116, 139, 0.30)'
                : 'rgba(100, 116, 139, 0.58)';
          ctx.lineWidth = Math.max(0.9, (isLarge ? 1.1 : 0.9) * dpr);
          ctx.beginPath();
          ctx.arc(ax, ay, symR, 0, Math.PI * 2);
          ctx.stroke();

          if (hasRunways) {
            // Draw extended approach centerline feathers on primary runway at close zoom
            const showFeathers = (isLarge && rangeNm <= 50) || (!isLarge && rangeNm <= 25);
            const minBarPx = (isLarge ? 14 : 9) * dpr;

            for (let ri = 0; ri < ap.runways.length; ri++) {
              const rwy = ap.runways[ri];
              const hRad = (rwy.headingDeg * Math.PI) / 180;
              const dx = Math.sin(hRad);
              const dy = -Math.cos(hRad);
              const trueLenPx =
                rwy.lengthFt > 0 ? ((rwy.lengthFt / 6076.12) / rangeNm) * radius : 0;
              const halfBar = Math.max(minBarPx, trueLenPx) * 0.5;

              if (showFeathers && ri === 0) {
                const featherNm = isLarge ? 7 : 3.5;
                const extPx = Math.min(radius * 0.28, (featherNm / rangeNm) * radius);
                if (extPx > halfBar + 3 * dpr) {
                  ctx.save();
                  ctx.strokeStyle = isHov
                    ? 'rgba(226, 232, 240, 0.50)'
                    : isLarge
                      ? 'rgba(148, 163, 184, 0.26)'
                      : 'rgba(100, 116, 139, 0.20)';
                  ctx.lineWidth = Math.max(0.8, 0.9 * dpr);
                  ctx.setLineDash([3 * dpr, 4 * dpr]);
                  ctx.beginPath();
                  ctx.moveTo(ax - dx * extPx, ay - dy * extPx);
                  ctx.lineTo(ax - dx * (halfBar + 2 * dpr), ay - dy * (halfBar + 2 * dpr));
                  ctx.moveTo(ax + dx * (halfBar + 2 * dpr), ay + dy * (halfBar + 2 * dpr));
                  ctx.lineTo(ax + dx * extPx, ay + dy * extPx);
                  ctx.stroke();
                  ctx.restore();
                }
              }

              // Solid runway heading bar
              ctx.strokeStyle = isHov
                ? '#f8fafc'
                : isLarge
                  ? ri === 0
                    ? 'rgba(203, 213, 225, 0.88)'
                    : 'rgba(148, 163, 184, 0.68)'
                  : 'rgba(148, 163, 184, 0.66)';
              ctx.lineWidth = Math.max(1.1, (isLarge ? (ri === 0 ? 2.2 : 1.6) : 1.5) * dpr);
              ctx.lineCap = 'butt';
              ctx.beginPath();
              ctx.moveTo(ax - dx * halfBar, ay - dy * halfBar);
              ctx.lineTo(ax + dx * halfBar, ay + dy * halfBar);
              ctx.stroke();

              // Crisp threshold end-caps on large airport primary runway
              if (isLarge && ri === 0) {
                const cap = 2.2 * dpr;
                const px = -dy * cap;
                const py = dx * cap;
                ctx.lineWidth = Math.max(0.9, 1.1 * dpr);
                ctx.beginPath();
                ctx.moveTo(ax - dx * halfBar - px, ay - dy * halfBar - py);
                ctx.lineTo(ax - dx * halfBar + px, ay - dy * halfBar + py);
                ctx.moveTo(ax + dx * halfBar - px, ay + dy * halfBar - py);
                ctx.lineTo(ax + dx * halfBar + px, ay + dy * halfBar + py);
                ctx.stroke();
              }
            }
          } else {
            ctx.fillStyle = isHov ? '#e2e8f0' : 'rgba(100, 116, 139, 0.65)';
            ctx.beginPath();
            ctx.arc(ax, ay, 1.4 * dpr, 0, Math.PI * 2);
            ctx.fill();
          }

          // Clean code label beneath marker (ICAO / IATA for large at close range, short code otherwise)
          const codeLabel =
            isLarge && ap.iata && rangeNm <= 100
              ? `${ap.icao}/${ap.iata}`
              : ap.iata || ap.icao;

          ctx.font = `${isLarge ? '600 ' : ''}${Math.round((isLarge ? 9.5 : 8.5) * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillStyle = isHov
            ? '#f8fafc'
            : isLarge
              ? 'rgba(148, 163, 184, 0.88)'
              : 'rgba(100, 116, 139, 0.74)';
          ctx.fillText(codeLabel, ax, ay + symR + 12 * dpr);
          ctx.restore();
        }
        ctx.textAlign = 'left';
      }
      airportsScreenRef.current = screenAirports;

      // 5. Plot Aircraft Trails, Velocity Vectors, Directional Blips & ATC Data Blocks
      const screenBlips: ScreenBlip[] = [];
      const nowMs = Date.now();

      if (project) {

        for (const ac of aircraft) {
          if (ac.lat === null || ac.lon === null) continue;
          const pt = project(ac.lat, ac.lon);
          if (pt.rangeNm > rangeNm * 1.03) continue;

          screenBlips.push({
            ac,
            x: pt.x / dpr,
            y: pt.y / dpr,
            rangeNm: pt.rangeNm,
            bearingDeg: pt.bearingDeg,
          });

          const ageSec = Math.max(0, (nowMs - ac.lastSeenMs) / 1000);
          const alpha = ageSec > 35 ? 0.35 : ageSec > 18 ? 0.65 : 1.0;
          const color = altitudeColor(ac.altitudeFt);
          const isSelected = ac.icao === selectedIcao;
          const isHovered = ac.icao === hoveredIcao;

          ctx.save();
          ctx.globalAlpha = alpha;

          // Dotted trail history
          if (ac.trail.length > 1) {
            for (let t = 0; t < ac.trail.length - 1; t++) {
              const tp = project(ac.trail[t].lat, ac.trail[t].lon);
              const fade = ((t + 1) / ac.trail.length) * 0.55;
              ctx.fillStyle = color;
              ctx.globalAlpha = alpha * fade;
              ctx.beginPath();
              ctx.arc(tp.x, tp.y, 1.8 * dpr, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.globalAlpha = alpha;
          }

          // 60-second velocity projection leader line
          if (ac.headingDeg !== null) {
            const speedKt = ac.groundSpeedKt ?? 250;
            // Distance covered in 60 seconds (nm) = speedKt / 60
            const leadNm = Math.min(rangeNm * 0.16, Math.max(rangeNm * 0.035, speedKt / 60));
            const leadPx = (leadNm / rangeNm) * radius;
            const hRad = (ac.headingDeg * Math.PI) / 180;
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(1, 1.1 * dpr);
            ctx.beginPath();
            ctx.moveTo(pt.x, pt.y);
            ctx.lineTo(pt.x + Math.sin(hRad) * leadPx, pt.y - Math.cos(hRad) * leadPx);
            ctx.stroke();
          }

          // Selection / hover halo
          if (isSelected || isHovered) {
            ctx.strokeStyle = isSelected ? '#f8fafc' : 'rgba(248, 250, 252, 0.55)';
            ctx.lineWidth = Math.max(1.2, 1.5 * dpr);
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 11 * dpr, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Directional aircraft chevron (or diamond if heading unknown)
          ctx.save();
          ctx.translate(pt.x, pt.y);
          if (ac.headingDeg !== null) {
            ctx.rotate((ac.headingDeg * Math.PI) / 180);
            const sz = (isSelected ? 7.5 : 6) * dpr;
            ctx.beginPath();
            ctx.moveTo(0, -sz);
            ctx.lineTo(sz * 0.72, sz * 0.8);
            ctx.lineTo(0, sz * 0.35);
            ctx.lineTo(-sz * 0.72, sz * 0.8);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = '#040811';
            ctx.lineWidth = Math.max(1, 1 * dpr);
            ctx.stroke();
          } else {
            const sz = 4.5 * dpr;
            ctx.beginPath();
            ctx.moveTo(0, -sz);
            ctx.lineTo(sz, 0);
            ctx.lineTo(0, sz);
            ctx.lineTo(-sz, 0);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.fill();
          }
          ctx.restore();

          // ATC Data Block with leader line
          const tagX = pt.x + 12 * dpr;
          const tagY = pt.y - 10 * dpr;
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.38)';
          ctx.lineWidth = Math.max(0.8, 0.9 * dpr);
          ctx.beginPath();
          ctx.moveTo(pt.x + 5 * dpr, pt.y - 3 * dpr);
          ctx.lineTo(tagX - 2 * dpr, tagY + 2 * dpr);
          ctx.stroke();

          const line1 = ac.callsign || ac.icao;
          const vrArrow =
            ac.verticalRateFpm !== null
              ? ac.verticalRateFpm > 250
                ? '↑'
                : ac.verticalRateFpm < -250
                  ? '↓'
                  : ''
              : '';
          const spdTxt = ac.groundSpeedKt !== null ? ` ${ac.groundSpeedKt}kt` : '';
          const line2 = `${formatFlightLevel(ac.altitudeFt)}${vrArrow}${spdTxt}`;

          ctx.font = `600 ${Math.round(10.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'left';
          ctx.fillStyle = isSelected ? '#ffffff' : color;
          ctx.fillText(line1, tagX, tagY);

          ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.fillStyle = 'rgba(203, 213, 225, 0.85)';
          ctx.fillText(line2, tagX, tagY + 11.5 * dpr);

          ctx.restore();
        }
      }

      blipsRef.current = screenBlips;

      // 5b. Packet Coordinate Pings (dot + radiating pulse rings inside scope clip)
      const screenPings: ScreenPacketPing[] = [];
      let hasActivePulse = false;

      if (project && packetPings.length > 0) {
        // Draw oldest first so newest pings layer cleanly on top
        for (let i = packetPings.length - 1; i >= 0; i--) {
          const ping = packetPings[i];
          const p = project(ping.lat, ping.lon);
          if (p.rangeNm > rangeNm) continue;

          const entry: ScreenPacketPing = {
            ping,
            x: p.x / dpr,
            y: p.y / dpr,
            pxX: p.x,
            pxY: p.y,
            rangeNm: p.rangeNm,
            bearingDeg: p.bearingDeg,
          };
          screenPings.push(entry);

          const ageMs = Math.max(0, nowMs - ping.timestampMs);
          const isRecent = ageMs < PACKET_PING_CALLOUT_MS;
          const isFocus = ping.id === hoveredPingId || ping.id === selectedPingId;
          const isPostal = ping.kind === 'postal';
          const rgbPrimary = isPostal ? '167, 139, 250' : '52, 211, 153';
          const rgbSecondary = isPostal ? '196, 181, 253' : '45, 212, 191';
          const fade = isRecent
            ? Math.max(0, 1 - Math.pow(ageMs / PACKET_PING_CALLOUT_MS, 2.2))
            : 0;

          if (isRecent) {
            hasActivePulse = true;
            const pulseCycleMs = 2200;
            const phase = (ageMs % pulseCycleMs) / pulseCycleMs;
            const ringR = (5 + phase * 26) * dpr;
            const ringAlpha = (1 - phase) * Math.max(0.22, fade) * 0.9;

            ctx.save();
            ctx.beginPath();
            ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${rgbPrimary}, ${ringAlpha.toFixed(3)})`;
            ctx.lineWidth = Math.max(1.2, 1.8 * dpr);
            ctx.stroke();

            // Subtle secondary staggered pulse ring during the first 10s
            if (ageMs < 10_000) {
              const phase2 = (phase + 0.5) % 1;
              const ringR2 = (5 + phase2 * 26) * dpr;
              const ringAlpha2 = (1 - phase2) * fade * 0.55;
              ctx.beginPath();
              ctx.arc(p.x, p.y, ringR2, 0, Math.PI * 2);
              ctx.strokeStyle = `rgba(${rgbSecondary}, ${ringAlpha2.toFixed(3)})`;
              ctx.lineWidth = Math.max(1, 1.2 * dpr);
              ctx.stroke();
            }
            ctx.restore();
          }

          // Map dot + halo
          ctx.save();
          const dotAlpha = isFocus ? 1 : isRecent ? 0.55 + 0.45 * fade : 0.62;
          const dotR = (isFocus ? 5.2 : isRecent ? 4.4 : 3.4) * dpr;

          const haloGrad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, dotR * 2.8);
          haloGrad.addColorStop(0, `rgba(${rgbPrimary}, ${(0.55 * dotAlpha).toFixed(3)})`);
          haloGrad.addColorStop(1, `rgba(${rgbPrimary}, 0)`);
          ctx.beginPath();
          ctx.arc(p.x, p.y, dotR * 2.8, 0, Math.PI * 2);
          ctx.fillStyle = haloGrad;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${rgbPrimary}, ${dotAlpha.toFixed(3)})`;
          ctx.fill();
          ctx.strokeStyle = isFocus ? '#ffffff' : '#040811';
          ctx.lineWidth = Math.max(1, 1.3 * dpr);
          ctx.stroke();
          ctx.restore();
        }
      }
      pingsScreenRef.current = screenPings;

      ctx.restore(); // remove scope clip before drawing outer bezel, compass rose, and speech bubbles

      // 6. Outer Bezel Ring + Compass Rose Ticks & Degree Labels
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = Math.max(1.2, 1.5 * dpr);
      ctx.stroke();

      ctx.font = `600 ${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let deg = 0; deg < 360; deg += 5) {
        const rad = ((deg - 90) * Math.PI) / 180;
        const isMajor = deg % 30 === 0;
        const isMid = deg % 10 === 0;
        const tickLen = (isMajor ? 9 : isMid ? 5.5 : 3) * dpr;

        ctx.strokeStyle = isMajor
          ? 'rgba(125, 211, 252, 0.8)'
          : isMid
            ? 'rgba(125, 211, 252, 0.4)'
            : 'rgba(125, 211, 252, 0.2)';
        ctx.lineWidth = isMajor ? Math.max(1.2, 1.3 * dpr) : Math.max(0.8, 0.9 * dpr);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius);
        ctx.lineTo(
          cx + Math.cos(rad) * (radius + tickLen),
          cy + Math.sin(rad) * (radius + tickLen),
        );
        ctx.stroke();

        if (isMajor) {
          const labelR = radius + 20 * dpr;
          const label =
            deg === 0
              ? 'N'
              : deg === 90
                ? 'E'
                : deg === 180
                  ? 'S'
                  : deg === 270
                    ? 'W'
                    : deg.toString().padStart(3, '0');
          ctx.fillStyle = deg % 90 === 0 ? '#38bdf8' : 'rgba(148, 163, 184, 0.78)';
          ctx.fillText(label, cx + Math.cos(rad) * labelR, cy + Math.sin(rad) * labelR);
        }
      }
      ctx.textBaseline = 'alphabetic';

      // 7. Speech Bubble / Callout Overlays for Packet Coordinate Pings (fade over 30s, or on hover/select)
      for (const entry of screenPings) {
        const ageMs = Math.max(0, nowMs - entry.ping.timestampMs);
        const isFocus = entry.ping.id === hoveredPingId || entry.ping.id === selectedPingId;
        const fade =
          ageMs < PACKET_PING_CALLOUT_MS
            ? Math.max(0, 1 - Math.pow(ageMs / PACKET_PING_CALLOUT_MS, 2.2))
            : 0;
        const alpha = isFocus ? 1 : fade;
        if (alpha <= 0.02) continue;

        ctx.save();
        ctx.globalAlpha = alpha;

        const padX = 9 * dpr;
        const padY = 7 * dpr;
        const maxBubbleW = Math.min(248 * dpr, w - 20 * dpr);
        const innerMaxW = maxBubbleW - padX * 2;
        const lineH = 13 * dpr;
        const headerH = 15 * dpr;

        ctx.font = `500 ${Math.round(10.5 * dpr)}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
        const bodyLines = wrapBubbleText(ctx, entry.ping.summary, innerMaxW, 3);

        const isPostal = entry.ping.kind === 'postal';
        const borderRgb = isPostal ? '167, 139, 250' : '52, 211, 153';
        const headerColor = isPostal ? '#ddd6fe' : '#6ee7b7';

        const protoText = entry.ping.protocol.toUpperCase();
        const ageSec = Math.floor(ageMs / 1000);
        const approxPrefix = isPostal ? '~' : '';
        const distStr =
          unit === 'nm'
            ? `${approxPrefix}${entry.rangeNm.toFixed(0)}nm`
            : `${approxPrefix}${Math.round(entry.rangeNm * NM_TO_KM)}km`;
        const metaText = `${ageSec < 2 ? 'now' : `${ageSec}s`} · ${distStr}`;
        const headerText = entry.ping.postalLabel
          ? `${protoText} · ${entry.ping.sourceLabel} · ${entry.ping.postalLabel}`
          : `${protoText} · ${entry.ping.sourceLabel}`;

        ctx.font = `700 ${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const headerNeedW =
          ctx.measureText(headerText).width + ctx.measureText(metaText).width + 14 * dpr;
        ctx.font = `500 ${Math.round(10.5 * dpr)}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
        let maxBodyW = 0;
        for (const l of bodyLines) {
          maxBodyW = Math.max(maxBodyW, ctx.measureText(l).width);
        }

        const bubbleW = Math.min(maxBubbleW, Math.max(135 * dpr, Math.max(headerNeedW, maxBodyW) + padX * 2));
        const bubbleH = padY * 2 + headerH + bodyLines.length * lineH + (bodyLines.length > 0 ? 2 * dpr : 0);
        const tailH = 7 * dpr;
        const dotClear = 8 * dpr;

        const placeBelow = entry.pxY - dotClear - tailH - bubbleH < 10 * dpr;
        const bx = Math.max(10 * dpr, Math.min(w - bubbleW - 10 * dpr, entry.pxX - bubbleW * 0.5));
        const by = placeBelow
          ? Math.min(h - bubbleH - 10 * dpr, entry.pxY + dotClear + tailH)
          : entry.pxY - dotClear - tailH - bubbleH;

        // Soft drop shadow + rounded bubble background
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 10 * dpr;
        ctx.shadowOffsetY = 3 * dpr;
        drawRoundedRectPath(ctx, bx, by, bubbleW, bubbleH, 7 * dpr);
        ctx.fillStyle = 'rgba(7, 13, 24, 0.93)';
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = isFocus
          ? `rgba(${borderRgb}, 0.95)`
          : `rgba(${borderRgb}, 0.68)`;
        ctx.lineWidth = Math.max(1, 1.2 * dpr);
        ctx.stroke();

        // Speech bubble pointer triangle anchored to dot X
        const tailX = Math.max(bx + 12 * dpr, Math.min(bx + bubbleW - 12 * dpr, entry.pxX));
        const tailHalfW = 5.5 * dpr;
        ctx.beginPath();
        if (placeBelow) {
          ctx.moveTo(tailX - tailHalfW, by + 0.5 * dpr);
          ctx.lineTo(tailX, by - tailH);
          ctx.lineTo(tailX + tailHalfW, by + 0.5 * dpr);
        } else {
          ctx.moveTo(tailX - tailHalfW, by + bubbleH - 0.5 * dpr);
          ctx.lineTo(tailX, by + bubbleH + tailH);
          ctx.lineTo(tailX + tailHalfW, by + bubbleH - 0.5 * dpr);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(7, 13, 24, 0.93)';
        ctx.fill();
        ctx.beginPath();
        if (placeBelow) {
          ctx.moveTo(tailX - tailHalfW, by);
          ctx.lineTo(tailX, by - tailH);
          ctx.lineTo(tailX + tailHalfW, by);
        } else {
          ctx.moveTo(tailX - tailHalfW, by + bubbleH);
          ctx.lineTo(tailX, by + bubbleH + tailH);
          ctx.lineTo(tailX + tailHalfW, by + bubbleH);
        }
        ctx.strokeStyle = isFocus
          ? `rgba(${borderRgb}, 0.95)`
          : `rgba(${borderRgb}, 0.68)`;
        ctx.lineWidth = Math.max(1, 1.2 * dpr);
        ctx.stroke();

        // Header line (protocol + alias/source on left, age + distance on right)
        ctx.textBaseline = 'top';
        ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
        ctx.fillText(metaText, bx + bubbleW - padX, by + padY);

        const metaW = ctx.measureText(metaText).width + 8 * dpr;
        const maxHeaderW = Math.max(40 * dpr, bubbleW - padX * 2 - metaW);
        let clippedHeader = headerText;
        while (clippedHeader.length > 4 && ctx.measureText(clippedHeader).width > maxHeaderW) {
          clippedHeader = `${clippedHeader.slice(0, -2)}…`;
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = headerColor;
        ctx.fillText(clippedHeader, bx + padX, by + padY);

        // Body lines
        ctx.font = `500 ${Math.round(10.5 * dpr)}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
        ctx.fillStyle = '#e2e8f0';
        for (let li = 0; li < bodyLines.length; li++) {
          ctx.fillText(bodyLines[li], bx + padX, by + padY + headerH + 2 * dpr + li * lineH);
        }

        ctx.restore();
      }

      if (hasActivePulse) {
        rafId = requestAnimationFrame(render);
      }
    };

    const scheduleRender = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(render);
    };

    scheduleRender();
    const interval = setInterval(scheduleRender, 500);
    window.addEventListener('resize', scheduleRender);
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleRender) : null;
    resizeObserver?.observe(canvas);

    return () => {
      cancelAnimationFrame(rafId);
      clearInterval(interval);
      window.removeEventListener('resize', scheduleRender);
      resizeObserver?.disconnect();
    };
  }, [
    aircraft,
    packetPings,
    rxPos,
    rangeNm,
    unit,
    selectedIcao,
    hoveredIcao,
    hoveredPingId,
    selectedPingId,
    nearbyAirports,
    hoveredAirport,
    visibleGeo,
  ]);

  const findNearestBlip = (clientX: number, clientY: number): ScreenBlip | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: ScreenBlip | null = null;
    let bestDist = 20;
    for (const b of blipsRef.current) {
      const d = Math.hypot(b.x - x, b.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  };

  const findNearestAirport = (clientX: number, clientY: number): NearbyAirport | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: NearbyAirport | null = null;
    let bestDist = 16;
    for (const a of airportsScreenRef.current) {
      const d = Math.hypot(a.x - x, a.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = a.airport;
      }
    }
    return best;
  };

  const findNearestPing = (clientX: number, clientY: number): ScreenPacketPing | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: ScreenPacketPing | null = null;
    let bestDist = 18;
    for (const p of pingsScreenRef.current) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hitPing = findNearestPing(e.clientX, e.clientY);
    if (hitPing) {
      setSelectedPingId((prev) => (prev === hitPing.ping.id ? null : hitPing.ping.id));
      setSelectedIcao(null);
      return;
    }
    setSelectedPingId(null);
    const hit = findNearestBlip(e.clientX, e.clientY);
    setSelectedIcao(hit ? hit.ac.icao : null);
  };

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hitPing = findNearestPing(e.clientX, e.clientY);
    setHoveredPingId(hitPing ? hitPing.ping.id : null);
    if (hitPing) {
      setHoveredIcao(null);
      setHoveredAirport(null);
      return;
    }
    const hitAc = findNearestBlip(e.clientX, e.clientY);
    setHoveredIcao(hitAc ? hitAc.ac.icao : null);
    if (!hitAc) {
      setHoveredAirport(findNearestAirport(e.clientX, e.clientY));
    } else {
      setHoveredAirport(null);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const idx = RANGE_OPTIONS_NM.indexOf(rangeNm as (typeof RANGE_OPTIONS_NM)[number]);
    const safeIdx = idx >= 0 ? idx : 2;
    const nextIdx =
      e.deltaY > 0
        ? Math.min(RANGE_OPTIONS_NM.length - 1, safeIdx + 1)
        : Math.max(0, safeIdx - 1);
    setRangeNm(RANGE_OPTIONS_NM[nextIdx]);
  };

  const openManualCoords = () => {
    setLatInput(rxPos ? rxPos.lat.toFixed(4) : '51.4700');
    setLonInput(rxPos ? rxPos.lon.toFixed(4) : '-0.4543');
    setEditingCoords(true);
  };

  const saveManualCoords = (e: React.FormEvent) => {
    e.preventDefault();
    const lat = Number.parseFloat(latInput);
    const lon = Number.parseFloat(lonInput);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      onSetManualLocation({ lat, lon });
      setEditingCoords(false);
    }
  };

  const stepRangeIndex = (delta: number) => {
    setRangeNm((cur) => {
      const idx = RANGE_OPTIONS_NM.indexOf(cur as (typeof RANGE_OPTIONS_NM)[number]);
      const safeIdx = idx >= 0 ? idx : 2;
      const nextIdx = Math.max(0, Math.min(RANGE_OPTIONS_NM.length - 1, safeIdx + delta));
      return RANGE_OPTIONS_NM[nextIdx];
    });
  };

  const handleRadarPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'touch') return;
    radarTouchRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (radarTouchRef.current.size === 2) {
      const pts = Array.from(radarTouchRef.current.values());
      const dist = Math.max(12, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const curIdx = RANGE_OPTIONS_NM.indexOf(rangeNm as (typeof RANGE_OPTIONS_NM)[number]);
      radarPinchRef.current = { startDist: dist, startRangeIdx: curIdx >= 0 ? curIdx : 2 };
    }
  };

  const handleRadarPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'touch' || !radarTouchRef.current.has(e.pointerId)) return;
    radarTouchRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (radarPinchRef.current && radarTouchRef.current.size >= 2) {
      const pts = Array.from(radarTouchRef.current.values());
      const dist = Math.max(12, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const ratio = dist / radarPinchRef.current.startDist;
      const stepOffset = Math.round(-Math.log2(ratio) * 1.6);
      const nextIdx = Math.max(
        0,
        Math.min(RANGE_OPTIONS_NM.length - 1, radarPinchRef.current.startRangeIdx + stepOffset),
      );
      setRangeNm(RANGE_OPTIONS_NM[nextIdx]);
    }
  };

  const handleRadarPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'touch') return;
    radarTouchRef.current.delete(e.pointerId);
    if (radarTouchRef.current.size < 2) {
      radarPinchRef.current = null;
    }
  };

  const selectedPing = useMemo(
    () => (selectedPingId ? packetPings.find((p) => p.id === selectedPingId) ?? null : null),
    [packetPings, selectedPingId],
  );

  return (
    <div className={`radar-viewport ${isMobile ? 'is-mobile' : ''}`} onWheel={handleWheel}>
      <canvas
        ref={canvasRef}
        className="fill-canvas"
        style={{
          cursor: hoveredIcao || hoveredAirport || hoveredPingId ? 'pointer' : 'crosshair',
          touchAction: 'none',
        }}
        onClick={handleCanvasClick}
        onMouseMove={handleCanvasMove}
        onPointerDown={handleRadarPointerDown}
        onPointerMove={handleRadarPointerMove}
        onPointerUp={handleRadarPointerUp}
        onPointerCancel={handleRadarPointerUp}
        onMouseLeave={() => {
          setHoveredIcao(null);
          setHoveredAirport(null);
          setHoveredPingId(null);
        }}
      />

      {isMobile ? (
        <>
          {/* Mobile Screen 04: Floating Top Radar HUD Pill */}
          <div className="m-radar-top-hud">
            <div className="m-radar-hud-left">
              <span className={`m-status-dot ${adsbEnabled ? 'usb' : 'idle'}`} />
              <strong className="m-radar-count">{aircraft.length} Aircraft</strong>
              <span className="m-radar-range mono">
                · {unit === 'nm' ? `${rangeNm} NM` : `${Math.round(rangeNm * NM_TO_KM)} km`}
              </span>
            </div>
            <div className="m-radar-hud-actions">
              {!adsbEnabled && (
                <button type="button" className="m-radar-cta-pill" onClick={onQuickStartAdsb}>
                  1090 MHz
                </button>
              )}
              <button
                type="button"
                className={`m-radar-list-pill ${mobileListOpen ? 'active' : ''}`}
                onClick={() => setMobileListOpen((o) => !o)}
              >
                List ({aircraft.length})
              </button>
            </div>
          </div>

          {/* Right-Thumb Floating Zoom & GPS Control Pill */}
          <div className="m-radar-right-rail">
            <button
              type="button"
              className="m-radar-rail-btn"
              onClick={() => stepRangeIndex(-1)}
              disabled={rangeNm === RANGE_OPTIONS_NM[0]}
              aria-label="Zoom in radar"
            >
              +
            </button>
            <span className="m-radar-rail-sep" />
            <button
              type="button"
              className="m-radar-rail-btn"
              onClick={() => stepRangeIndex(1)}
              disabled={rangeNm === RANGE_OPTIONS_NM[RANGE_OPTIONS_NM.length - 1]}
              aria-label="Zoom out radar"
            >
              −
            </button>
            <span className="m-radar-rail-sep" />
            <button
              type="button"
              className={`m-radar-rail-btn accent ${geoStatus === 'locating' ? 'busy' : ''}`}
              onClick={onRequestGeolocation}
              aria-label="Locate receiver with GPS"
              title="Center on GPS location"
            >
              ⌖
            </button>
            <span className="m-radar-rail-sep" />
            <button
              type="button"
              className={`m-radar-rail-btn ${mobileLayersOpen ? 'accent' : ''}`}
              onClick={() => setMobileLayersOpen((o) => !o)}
              aria-label="Map layers and receiver coordinates"
            >
              ☰
            </button>
          </div>

          {mobileLayersOpen && (
            <div className="m-radar-layers-pop">
              <div className="m-radar-layers-row">
                <button
                  type="button"
                  className={`m-seg-pill ${showAirports ? 'active' : ''}`}
                  onClick={() => setShowAirports((s) => !s)}
                >
                  Airports
                </button>
                <button
                  type="button"
                  className={`m-seg-pill ${showBorders ? 'active' : ''}`}
                  onClick={() => setShowBorders((s) => !s)}
                >
                  Borders
                </button>
                <button
                  type="button"
                  className="m-seg-pill"
                  onClick={() => setUnit((u) => (u === 'nm' ? 'km' : 'nm'))}
                >
                  {unit.toUpperCase()}
                </button>
                <button
                  type="button"
                  className={`m-seg-pill ${editingCoords ? 'active' : ''}`}
                  onClick={() => (editingCoords ? setEditingCoords(false) : openManualCoords())}
                >
                  Set RX
                </button>
              </div>
              {editingCoords && (
                <form className="radar-coord-form" onSubmit={saveManualCoords}>
                  <input
                    type="text"
                    value={latInput}
                    onChange={(e) => setLatInput(e.target.value)}
                    placeholder="Lat"
                    aria-label="Receiver latitude"
                  />
                  <input
                    type="text"
                    value={lonInput}
                    onChange={(e) => setLonInput(e.target.value)}
                    placeholder="Lon"
                    aria-label="Receiver longitude"
                  />
                  <button type="submit" className="btn-tiny btn-play">
                    Save
                  </button>
                </form>
              )}
              {geoError && !rxPos && <div className="radar-geo-warn">{geoError}</div>}
            </div>
          )}

          {/* Floating Selected Aircraft Telemetry Card */}
          {selectedAc && !mobileListOpen && (
            <div className="m-radar-target-card">
              <div className="m-radar-target-head">
                <div className="m-radar-target-id">
                  <strong className="mono">{selectedAc.callsign || selectedAc.icao}</strong>
                  <span className="m-radar-icao mono">{selectedAc.icao}</span>
                </div>
                <div className="m-radar-target-right">
                  {selectedMetrics && (
                    <span className="m-radar-dist mono">
                      {unit === 'nm'
                        ? `${selectedMetrics.rangeNm.toFixed(1)} NM`
                        : `${(selectedMetrics.rangeNm * NM_TO_KM).toFixed(1)} km`}{' '}
                      · {Math.round(selectedMetrics.bearingDeg).toString().padStart(3, '0')}°
                    </span>
                  )}
                  <button
                    type="button"
                    className="m-sheet-close-btn"
                    onClick={() => setSelectedIcao(null)}
                    aria-label="Close aircraft details"
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div className="m-radar-metrics-grid mono">
                <div className="m-radar-metric-box">
                  <span>ALTITUDE</span>
                  <strong>
                    {selectedAc.altitudeFt !== null
                      ? `${selectedAc.altitudeFt.toLocaleString()} ft`
                      : '—'}
                  </strong>
                </div>
                <div className="m-radar-metric-box">
                  <span>SPEED</span>
                  <strong className="accent">
                    {selectedAc.groundSpeedKt !== null ? `${selectedAc.groundSpeedKt} kt` : '—'}
                  </strong>
                </div>
                <div className="m-radar-metric-box">
                  <span>TRACK / VR</span>
                  <strong className="warn">
                    {selectedAc.headingDeg !== null ? `${selectedAc.headingDeg}°` : '—'}
                    {selectedAc.verticalRateFpm !== null
                      ? selectedAc.verticalRateFpm > 120
                        ? ' ↑'
                        : selectedAc.verticalRateFpm < -120
                          ? ' ↓'
                          : ''
                      : ''}
                  </strong>
                </div>
              </div>
            </div>
          )}

          {/* Floating Selected Packet Ping Card */}
          {!selectedAc && selectedPing && !mobileListOpen && (
            <div className={`m-radar-target-card ping ${selectedPing.kind === 'postal' ? 'postal' : 'coord'}`}>
              <div className="m-radar-target-head">
                <div className="m-radar-target-id">
                  <strong>
                    {selectedPing.kind === 'postal' ? '📮' : '📍'} {selectedPing.sourceLabel}
                  </strong>
                  <span className="m-radar-icao mono">
                    {selectedPing.postalLabel ??
                      `${selectedPing.lat.toFixed(3)}, ${selectedPing.lon.toFixed(3)}`}
                  </span>
                </div>
                <button
                  type="button"
                  className="m-sheet-close-btn"
                  onClick={() => setSelectedPingId(null)}
                  aria-label="Close ping details"
                >
                  ✕
                </button>
              </div>
              <p className="m-radar-ping-summary">{selectedPing.summary}</p>
            </div>
          )}

          {/* Mobile Aircraft List Sheet */}
          {mobileListOpen && (
            <div className="m-radar-list-sheet">
              <div className="m-radar-list-head">
                <strong>Tracked Aircraft ({aircraft.length})</strong>
                <button
                  type="button"
                  className="m-sheet-close-btn"
                  onClick={() => setMobileListOpen(false)}
                >
                  ✕
                </button>
              </div>
              <div className="m-radar-list-body">
                {aircraft.length === 0 ? (
                  <div className="packet-empty">
                    No ADS-B aircraft yet. Tap <strong>1090 MHz</strong> above to start tracking.
                  </div>
                ) : (
                  aircraft.map((ac) => (
                    <button
                      key={ac.icao}
                      type="button"
                      className={`m-radar-list-item ${ac.icao === selectedIcao ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedIcao(ac.icao);
                        setMobileListOpen(false);
                      }}
                    >
                      <div>
                        <strong className="mono">{ac.callsign || ac.icao}</strong>
                        <span className="mono m-radar-list-sub">{ac.icao}</span>
                      </div>
                      <div className="mono m-radar-list-meta">
                        <span>{ac.altitudeFt !== null ? `${ac.altitudeFt.toLocaleString()} ft` : '—'}</span>
                        <span>{ac.groundSpeedKt !== null ? `${ac.groundSpeedKt} kt` : '—'}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      ) : (
        <>

      {/* Top-Left HUD: Receiver Location & Range Controls */}
      <div className="radar-hud radar-hud-tl">
        <div className="radar-hud-row">
          <span className="radar-hud-label">RX</span>
          <span className="mono radar-coord">
            {rxPos
              ? `${formatCoord(rxPos.lat, 'N', 'S')} ${formatCoord(rxPos.lon, 'E', 'W')}`
              : geoStatus === 'locating'
                ? 'Locating…'
                : 'Location not set'}
          </span>
          <button
            className="btn-tiny"
            onClick={onRequestGeolocation}
            disabled={geoStatus === 'locating'}
            title="Use browser Geolocation API to center radar on your receiver"
          >
            {geoStatus === 'locating' ? '…' : 'Locate Me'}
          </button>
          <button
            className="btn-tiny"
            onClick={() => (editingCoords ? setEditingCoords(false) : openManualCoords())}
          >
            Set
          </button>
        </div>

        {geoError && !rxPos && <div className="radar-geo-warn">{geoError}</div>}

        {editingCoords && (
          <form className="radar-coord-form" onSubmit={saveManualCoords}>
            <input
              type="text"
              value={latInput}
              onChange={(e) => setLatInput(e.target.value)}
              placeholder="Lat (e.g. 51.47)"
              aria-label="Receiver latitude"
            />
            <input
              type="text"
              value={lonInput}
              onChange={(e) => setLonInput(e.target.value)}
              placeholder="Lon (e.g. -0.45)"
              aria-label="Receiver longitude"
            />
            <button type="submit" className="btn-tiny btn-play">
              Save
            </button>
          </form>
        )}

        <div className="radar-hud-row">
          <span className="radar-hud-label">RNG</span>
          {RANGE_OPTIONS_NM.map((r) => (
            <button
              key={r}
              className={`btn-tiny ${rangeNm === r ? 'btn-play' : ''}`}
              onClick={() => setRangeNm(r)}
            >
              {unit === 'nm' ? r : Math.round(r * NM_TO_KM)}
            </button>
          ))}
          <button
            className="btn-tiny"
            onClick={() => setUnit((u) => (u === 'nm' ? 'km' : 'nm'))}
          >
            {unit.toUpperCase()}
          </button>
          <button
            className={`btn-tiny ${showAirports ? 'btn-play' : ''}`}
            onClick={() => setShowAirports((s) => !s)}
            title="Show or hide nearby airports and runway heading bars"
          >
            Airports
          </button>
          <button
            className={`btn-tiny ${showBorders ? 'btn-play' : ''}`}
            onClick={() => setShowBorders((s) => !s)}
            title="Show or hide Natural Earth coastlines and country border outlines"
          >
            Borders
          </button>
        </div>
      </div>

      {/* Top-Right HUD: Selected Aircraft Target Card or Quick-Start prompt */}
      {selectedAc ? (
        <div className="radar-hud radar-hud-tr radar-target-card">
          <div className="card-header">
            <strong className="mono accent-text">
              {selectedAc.callsign || selectedAc.icao}
            </strong>
            <button className="btn-tiny" onClick={() => setSelectedIcao(null)}>
              ×
            </button>
          </div>
          <div className="kv-row">
            <span>ICAO / Cat</span>
            <span className="mono">
              {selectedAc.icao}
              {selectedAc.category ? ` · ${selectedAc.category}` : ''}
            </span>
          </div>
          <div className="kv-row">
            <span>Altitude</span>
            <span className="mono">
              {selectedAc.altitudeFt !== null
                ? `${selectedAc.altitudeFt.toLocaleString()} ft`
                : '—'}
              {selectedAc.verticalRateFpm !== null
                ? ` (${selectedAc.verticalRateFpm >= 0 ? '+' : ''}${selectedAc.verticalRateFpm} fpm)`
                : ''}
            </span>
          </div>
          <div className="kv-row">
            <span>Speed / HDG</span>
            <span className="mono">
              {selectedAc.groundSpeedKt !== null ? `${selectedAc.groundSpeedKt} kt` : '—'} ·{' '}
              {selectedAc.headingDeg !== null ? `${selectedAc.headingDeg}°` : '—'}
            </span>
          </div>
          {selectedMetrics && (
            <div className="kv-row">
              <span>Range / Brg</span>
              <span className="mono">
                {unit === 'nm'
                  ? `${selectedMetrics.rangeNm.toFixed(1)} nm`
                  : `${(selectedMetrics.rangeNm * NM_TO_KM).toFixed(1)} km`}{' '}
                @ {Math.round(selectedMetrics.bearingDeg).toString().padStart(3, '0')}°
              </span>
            </div>
          )}
          <div className="kv-row">
            <span>Position</span>
            <span className="mono">
              {selectedAc.lat !== null && selectedAc.lon !== null
                ? `${selectedAc.lat.toFixed(4)}, ${selectedAc.lon.toFixed(4)}`
                : '—'}
            </span>
          </div>
          <div className="kv-row">
            <span>Squawk / SNR</span>
            <span className="mono">
              {selectedAc.squawk ?? '—'} · +{selectedAc.snrDb.toFixed(1)} dB ({selectedAc.messages}{' '}
              msgs)
            </span>
          </div>
        </div>
      ) : (
        !adsbEnabled && (
          <div className="radar-hud radar-hud-tr">
            <button className="btn btn-primary" onClick={onQuickStartAdsb}>
              Tune 1090 MHz &amp; Start ADS-B
            </button>
          </div>
        )
      )}

      {/* Bottom-Left HUD: Altitude Legend */}
      <div className="radar-hud radar-hud-bl radar-legend">
        <span>
          <i style={{ background: '#f59e0b' }} /> &lt;5k ft
        </span>
        <span>
          <i style={{ background: '#34d399' }} /> 5–15k
        </span>
        <span>
          <i style={{ background: '#38bdf8' }} /> 15–30k
        </span>
        <span>
          <i style={{ background: '#a78bfa' }} /> &gt;30k ft
        </span>
        {packetPings.some((p) => p.kind !== 'postal') && (
          <span>
            <i style={{ background: '#34d399', borderRadius: '50%' }} /> Coord
          </span>
        )}
        {packetPings.some((p) => p.kind === 'postal') && (
          <span>
            <i style={{ background: '#a78bfa', borderRadius: '50%' }} /> Postal
          </span>
        )}
      </div>

      {/* Bottom-Right HUD: Live Target & Airport Count / Hover Airport Tooltip */}
      <div className="radar-hud radar-hud-br">
        {hoveredAirport ? (
          <>
            <strong className="mono accent-text">
              {hoveredAirport.icao}
              {hoveredAirport.iata ? ` / ${hoveredAirport.iata}` : ''} · {hoveredAirport.name}
            </strong>
            <span className="mono device-meta">
              {unit === 'nm'
                ? `${hoveredAirport.rangeNm.toFixed(1)} nm`
                : `${(hoveredAirport.rangeNm * NM_TO_KM).toFixed(1)} km`}{' '}
              @ {Math.round(hoveredAirport.bearingDeg).toString().padStart(3, '0')}°
              {hoveredAirport.runways.length > 0
                ? ` · RWY ${hoveredAirport.runways
                    .map((r) => `${r.headingDeg.toString().padStart(3, '0')}°`)
                    .join('/')}${
                    hoveredAirport.runways[0].lengthFt > 0
                      ? ` (${hoveredAirport.runways[0].lengthFt.toLocaleString()}ft)`
                      : ''
                  }`
                : ''}{' '}
              · {formatCoord(hoveredAirport.lat, 'N', 'S')}{' '}
              {formatCoord(hoveredAirport.lon, 'E', 'W')}
            </span>
          </>
        ) : (
          <>
            <span className="mono">
              <strong className="accent-text">{plottedCount}</strong> plotted · {aircraft.length}{' '}
              aircraft{showAirports ? ` · ${nearbyAirports.length} airports` : ''}
              {packetPings.length > 0 ? ` · ${packetPings.length} pkt coords` : ''}
            </span>
            <span className="device-meta">Click blip to inspect · Scroll: Range</span>
          </>
        )}
      </div>
        </>
      )}
    </div>
  );
};
