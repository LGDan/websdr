import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  angularSeparationDeg,
  computeGmstDeg,
  computeSkyPointing,
  computeSunEquatorial,
  evaluateMilkyWayHiProfile,
  formatDecDms,
  formatRaHms,
  galacticToEquatorial,
} from '../../astro/astroMath';

interface AstronomySkyModalProps {
  open: boolean;
  onClose: () => void;
  latDeg: number;
  lonDeg: number;
  azDeg: number;
  elDeg: number;
  isSimActive: boolean;
  getUtcMs: () => number;
  onChangeDishPointing: (azDeg: number, elDeg: number) => void;
}

type Vec3 = [number, number, number];

const DEG2RAD = Math.PI / 180;

function eqToVec3(raDeg: number, decDeg: number): Vec3 {
  const ra = raDeg * DEG2RAD;
  const dec = decDeg * DEG2RAD;
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

// Deterministic Milky Way band stars in Equatorial 3D unit vectors (computed once)
interface MwStar {
  pos: Vec3;
  size: number;
  alpha: number;
  warm: boolean;
}

function buildMilkyWayStars(): MwStar[] {
  let seed = 0x51a7c0de;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0xffffffff;
  };
  const stars: MwStar[] = [];
  for (let i = 0; i < 190; i++) {
    const lDeg = rand() * 360;
    // Concentrate tightly along Galactic plane (|b| < 12 deg)
    const bDeg = (rand() + rand() + rand() - 1.5) * 9.5;
    const eq = galacticToEquatorial(lDeg, bDeg);
    stars.push({
      pos: eqToVec3(eq.raDeg, eq.decDeg),
      size: 0.7 + rand() * 1.4,
      alpha: 0.25 + rand() * 0.65,
      warm: lDeg < 45 || lDeg > 315, // Warmer tint near Galactic Center
    });
  }
  return stars;
}

const MILKY_WAY_STARS = buildMilkyWayStars();

// Precomputed Galactic plane ribbon rings (b = 0, +7, -7 deg)
const MW_RING_CENTER: Vec3[] = [];
const MW_RING_PLUS: Vec3[] = [];
const MW_RING_MINUS: Vec3[] = [];
for (let deg = 0; deg <= 360; deg += 4) {
  const c = galacticToEquatorial(deg, 0);
  const p = galacticToEquatorial(deg, 8);
  const m = galacticToEquatorial(deg, -8);
  MW_RING_CENTER.push(eqToVec3(c.raDeg, c.decDeg));
  MW_RING_PLUS.push(eqToVec3(p.raDeg, p.decDeg));
  MW_RING_MINUS.push(eqToVec3(m.raDeg, m.decDeg));
}

const MW_LANDMARKS: Array<{ label: string; lDeg: number; pos: Vec3 }> = [
  { label: 'Galactic Center (l=0°)', lDeg: 0, pos: (() => { const e = galacticToEquatorial(0, 0); return eqToVec3(e.raDeg, e.decDeg); })() },
  { label: 'Cygnus (l=90°)', lDeg: 90, pos: (() => { const e = galacticToEquatorial(90, 0); return eqToVec3(e.raDeg, e.decDeg); })() },
  { label: 'Anticenter (l=180°)', lDeg: 180, pos: (() => { const e = galacticToEquatorial(180, 0); return eqToVec3(e.raDeg, e.decDeg); })() },
  { label: 'Vela (l=270°)', lDeg: 270, pos: (() => { const e = galacticToEquatorial(270, 0); return eqToVec3(e.raDeg, e.decDeg); })() },
];

// Precomputed Ecliptic ring
const ECLIPTIC_RING: Vec3[] = [];
const EPS_RAD = 23.439 * DEG2RAD;
for (let deg = 0; deg <= 360; deg += 5) {
  const r = deg * DEG2RAD;
  ECLIPTIC_RING.push([Math.cos(r), Math.sin(r) * Math.cos(EPS_RAD), Math.sin(r) * Math.sin(EPS_RAD)]);
}

// ---------------------------------------------------------------------------
// Top-Down Milky Way Spiral Galaxy Geometry (Viewed from North Galactic Pole)
// Standard IAU/NASA map: GC at center, Sun at 6 o'clock (8.2 kpc),
// l=0° UP, l=90° LEFT (Cygnus / clockwise rotation), l=180° DOWN, l=270° RIGHT.
// ---------------------------------------------------------------------------
interface GalaxyArmDef {
  name: string;
  /** Starting angle in radians (screen coords: 0=right, PI/2=down) */
  startAngle: number;
  rStartKpc: number;
  pitchK: number;
  spanRad: number;
  widthKpc: number;
  color: string;
  labelT: number;
}

const GALAXY_ARMS: readonly GalaxyArmDef[] = [
  {
    name: 'Perseus Arm',
    startAngle: -0.45,
    rStartKpc: 3.1,
    pitchK: 0.22,
    spanRad: 5.5,
    widthKpc: 1.05,
    color: '56, 189, 248',
    labelT: 0.72,
  },
  {
    name: 'Scutum–Centaurus',
    startAngle: Math.PI - 0.45,
    rStartKpc: 3.1,
    pitchK: 0.22,
    spanRad: 5.5,
    widthKpc: 1.05,
    color: '251, 191, 36',
    labelT: 0.62,
  },
  {
    name: 'Sagittarius–Carina',
    startAngle: 1.1,
    rStartKpc: 3.0,
    pitchK: 0.22,
    spanRad: 4.9,
    widthKpc: 0.85,
    color: '249, 115, 22',
    labelT: 0.56,
  },
  {
    name: 'Outer / Norma',
    startAngle: Math.PI + 1.1,
    rStartKpc: 3.0,
    pitchK: 0.22,
    spanRad: 5.2,
    widthKpc: 0.8,
    color: '167, 139, 250',
    labelT: 0.76,
  },
  {
    name: 'Orion Spur',
    startAngle: Math.PI * 0.5 + 0.52,
    rStartKpc: 7.4,
    pitchK: 0.16,
    spanRad: 1.2,
    widthKpc: 0.55,
    color: '125, 211, 252',
    labelT: 0.45,
  },
];

interface GalaxyStar3D {
  xKpc: number;
  yKpc: number;
  zKpc: number;
  size: number;
  color: string;
}

function buildGalaxy3DStars(): GalaxyStar3D[] {
  let seed = 0x7a1a4c3b;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0xffffffff;
  };
  const stars: GalaxyStar3D[] = [];

  // Stars concentrated along each spiral arm with realistic thin-disk vertical Z thickness (±0.5 kpc)
  for (const arm of GALAXY_ARMS) {
    const count = arm.name === 'Orion Spur' ? 60 : 165;
    for (let i = 0; i < count; i++) {
      const t = rand();
      const dTheta = t * arm.spanRad;
      const rBase = arm.rStartKpc * Math.exp(arm.pitchK * dTheta);
      if (rBase > 16.5) continue;
      const angle = arm.startAngle - dTheta;
      const spread = (rand() + rand() - 1) * arm.widthKpc * (0.7 + 0.5 * t);
      const r = Math.max(1.5, rBase + spread);
      const zKpc = (rand() + rand() + rand() - 1.5) * 0.42;
      stars.push({
        xKpc: Math.cos(angle) * r,
        yKpc: Math.sin(angle) * r,
        zKpc,
        size: 0.65 + rand() * 1.45,
        color:
          rand() > 0.72
            ? `rgba(253, 224, 71, ${(0.25 + rand() * 0.6).toFixed(2)})`
            : `rgba(${arm.color}, ${(0.24 + rand() * 0.6).toFixed(2)})`,
      });
    }
  }

  // 3D Central Galactic bar & spheroidal bulge stars (thicker in Z!)
  const barAngle = -27 * DEG2RAD;
  const cosB = Math.cos(barAngle);
  const sinB = Math.sin(barAngle);
  for (let i = 0; i < 190; i++) {
    const bx = (rand() + rand() + rand() - 1.5) * 2.5;
    const by = (rand() + rand() + rand() - 1.5) * 1.0;
    const bz = (rand() + rand() + rand() - 1.5) * 0.95;
    stars.push({
      xKpc: bx * cosB - by * sinB,
      yKpc: bx * sinB + by * cosB,
      zKpc: bz,
      size: 0.7 + rand() * 1.45,
      color: `rgba(254, 240, 138, ${(0.3 + rand() * 0.58).toFixed(2)})`,
    });
  }
  return stars;
}

const GALAXY_STARS_3D = buildGalaxy3DStars();
const SUN_R_KPC = 8.2;

export const AstronomySkyModal: React.FC<AstronomySkyModalProps> = ({
  open,
  onClose,
  latDeg,
  lonDeg,
  azDeg,
  elDeg,
  isSimActive,
  getUtcMs,
  onChangeDishPointing,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [skyMode, setSkyMode] = useState<'earth' | 'galaxy'>('earth');
  const [camYawDeg, setCamYawDeg] = useState<number>(-42);
  const [camPitchDeg, setCamPitchDeg] = useState<number>(26);
  const [galYawDeg, setGalYawDeg] = useState<number>(-14);
  const [galPitchDeg, setGalPitchDeg] = useState<number>(44);
  const [followDish, setFollowDish] = useState<boolean>(false);
  const [previewSpin, setPreviewSpin] = useState<boolean>(false);
  const [manualMinuteOfDay, setManualMinuteOfDay] = useState<number | null>(null);
  const baseDayStartMsRef = useRef<number>(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  const previewUtcRef = useRef<number>(Date.now());
  const lastPreviewWallRef = useRef<number>(performance.now());
  const dragRef = useRef<{ startX: number; startY: number; startYaw: number; startPitch: number } | null>(
    null,
  );
  const [hudTick, setHudTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    const id = setInterval(() => setHudTick((t) => t + 1), 250);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearInterval(id);
    };
  }, [open, onClose]);

  const propsRef = useRef({
    skyMode,
    latDeg,
    lonDeg,
    azDeg,
    elDeg,
    camYawDeg,
    camPitchDeg,
    galYawDeg,
    galPitchDeg,
    followDish,
    previewSpin,
    manualMinuteOfDay,
    getUtcMs,
  });
  propsRef.current = {
    skyMode,
    latDeg,
    lonDeg,
    azDeg,
    elDeg,
    camYawDeg,
    camPitchDeg,
    galYawDeg,
    galPitchDeg,
    followDish,
    previewSpin,
    manualMinuteOfDay,
    getUtcMs,
  };

  const resolveDisplayUtcMs = (): number => {
    const p = propsRef.current;
    if (p.manualMinuteOfDay !== null) {
      previewUtcRef.current = baseDayStartMsRef.current + p.manualMinuteOfDay * 60_000;
      lastPreviewWallRef.current = performance.now();
      return previewUtcRef.current;
    }
    if (p.previewSpin) {
      const now = performance.now();
      const dt = Math.max(0, Math.min(120, now - lastPreviewWallRef.current));
      lastPreviewWallRef.current = now;
      previewUtcRef.current += dt * 3600; // 1 hour per second preview spin
      return previewUtcRef.current;
    }
    lastPreviewWallRef.current = performance.now();
    const liveMs = p.getUtcMs();
    baseDayStartMsRef.current = Math.floor(liveMs / 86_400_000) * 86_400_000;
    previewUtcRef.current = liveMs;
    return liveMs;
  };

  // Live HUD readout
  const liveReadout = useMemo(() => {
    void hudTick;
    const utcMs =
      manualMinuteOfDay !== null
        ? baseDayStartMsRef.current + manualMinuteOfDay * 60_000
        : previewSpin
          ? previewUtcRef.current
          : getUtcMs();
    const pt = computeSkyPointing(elDeg, azDeg, latDeg, lonDeg, utcMs);
    const sun = computeSunEquatorial(utcMs);
    const sunSepDeg = angularSeparationDeg(pt.raDeg, pt.decDeg, sun.raDeg, sun.decDeg);
    const minuteOfDay = Math.floor(((utcMs % 86_400_000) + 86_400_000) % 86_400_000 / 60_000);
    return { utcMs, pt, sun, sunSepDeg, minuteOfDay };
  }, [hudTick, manualMinuteOfDay, previewSpin, getUtcMs, elDeg, azDeg, latDeg, lonDeg]);

  // 60 FPS 3D-Projected Globe + Dish Beam + Milky Way + Sun Renderer
  useEffect(() => {
    if (!open) return;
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

      const {
        skyMode: mode,
        latDeg: lat,
        lonDeg: lon,
        azDeg: az,
        elDeg: el,
        camYawDeg: rawYaw,
        camPitchDeg: pitchDeg,
        galYawDeg: gYawDeg,
        galPitchDeg: gPitchDeg,
        followDish: lockDish,
      } = propsRef.current;

      const utcMs = resolveDisplayUtcMs();
      const gmstDeg = computeGmstDeg(utcMs);
      const pointing = computeSkyPointing(el, az, lat, lon, utcMs);
      const sunEq = computeSunEquatorial(utcMs);

      if (mode === 'galaxy') {
        // =====================================================================
        // INTERACTIVE 3D MILKY WAY GALAXY VIEW (ORBITABLE TOP-DOWN TO EDGE-ON)
        // Frame: X right (l=270 Vela), -X left (l=90 Cygnus),
        //        -Y up/inward (l=0 GC), +Y toward Sun (8.2 kpc, l=180 Anticenter),
        //        +Z Galactic North (b=+90 deg)
        // =====================================================================
        const gx = w * 0.5;
        const gy = h * 0.52;
        const galR = Math.min(w, h) * 0.45;
        const maxKpc = 17.0;

        const gYaw = gYawDeg * DEG2RAD;
        const gPitch = gPitchDeg * DEG2RAD;
        const cgY = Math.cos(gYaw);
        const sgY = Math.sin(gYaw);
        const cgP = Math.cos(gPitch);
        const sgP = Math.sin(gPitch);

        // Project 3D Galactic coordinates (xKpc, yKpc, zKpc) into screen space
        const projG = (xKpc: number, yKpc: number, zKpc: number) => {
          const nx = xKpc / maxKpc;
          const ny = yKpc / maxKpc;
          const nz = zKpc / maxKpc;
          // Yaw around Galactic Z axis
          const rx = nx * cgY - ny * sgY;
          const ry = nx * sgY + ny * cgY;
          const rz = nz;
          // Pitch: gPitch=90 -> top-down (looking down -Z, +Y is screen-down); gPitch=0 -> edge-on (+Z is screen-up)
          const sx = rx;
          const sy = ry * sgP - rz * cgP;
          const depth = ry * cgP + rz * sgP; // > 0 is closer to viewer
          const persp = 1 / Math.max(0.45, 1 - depth * 0.16);
          return {
            x: gx + sx * galR * persp,
            y: gy + sy * galR * persp,
            depth,
            persp,
          };
        };

        // 1. Deep intergalactic space backdrop
        const gcP = projG(0, 0, 0);
        const gBg = ctx.createRadialGradient(gcP.x, gcP.y, galR * 0.04, gx, gy, galR * 1.55);
        gBg.addColorStop(0, '#1f182d');
        gBg.addColorStop(0.28, '#0b1224');
        gBg.addColorStop(0.7, '#050914');
        gBg.addColorStop(1, '#02040a');
        ctx.fillStyle = gBg;
        ctx.fillRect(0, 0, w, h);

        // 2. Concentric 3D Galactocentric radius rings (4, 8.2 Solar Circle, 12, 16 kpc)
        ctx.font = `${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        for (const rKpc of [4, SUN_R_KPC, 12, 16]) {
          const isSolar = rKpc === SUN_R_KPC;
          ctx.save();
          if (isSolar) ctx.setLineDash([4 * dpr, 4 * dpr]);
          ctx.beginPath();
          for (let a = 0; a <= 360; a += 6) {
            const rad = a * DEG2RAD;
            const p = projG(Math.cos(rad) * rKpc, Math.sin(rad) * rKpc, 0);
            if (a === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.strokeStyle = isSolar
            ? 'rgba(56, 189, 248, 0.34)'
            : 'rgba(148, 163, 184, 0.14)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.stroke();
          ctx.restore();

          const lblP = projG(rKpc * 0.72, -rKpc * 0.72, 0);
          ctx.fillStyle = isSolar ? 'rgba(125, 211, 252, 0.72)' : 'rgba(148, 163, 184, 0.42)';
          ctx.fillText(isSolar ? '8.2 kpc (Solar Orbit)' : `${rKpc} kpc`, lblP.x, lblP.y);
        }

        // Galactic North / South Pole axis line through Sgr A*
        const ngpP = projG(0, 0, 5.2);
        const sgpP = projG(0, 0, -4.5);
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.setLineDash([3 * dpr, 4 * dpr]);
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(sgpP.x, sgpP.y);
        ctx.lineTo(ngpP.x, ngpP.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
        ctx.textAlign = 'center';
        ctx.fillText('NGP (b=+90°)', ngpP.x, ngpP.y - 7 * dpr);
        ctx.restore();

        // 3. Soft 3D Spiral Arm dust lanes in the Z=0 plane
        for (const arm of GALAXY_ARMS) {
          ctx.save();
          ctx.beginPath();
          const steps = 64;
          let labelP = gcP;
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const dTheta = t * arm.spanRad;
            const r = arm.rStartKpc * Math.exp(arm.pitchK * dTheta);
            if (r > 16.5) break;
            const ang = arm.startAngle - dTheta;
            const p = projG(Math.cos(ang) * r, Math.sin(ang) * r, 0);
            if (s === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
            if (Math.abs(t - arm.labelT) < 0.02) labelP = p;
          }
          const scaleW = (arm.widthKpc / maxKpc) * galR * (0.45 + 0.55 * Math.abs(sgP));
          ctx.strokeStyle = `rgba(${arm.color}, 0.14)`;
          ctx.lineWidth = Math.max(2 * dpr, scaleW * 1.3);
          ctx.lineCap = 'round';
          ctx.stroke();

          ctx.strokeStyle = `rgba(${arm.color}, 0.22)`;
          ctx.lineWidth = Math.max(1.2 * dpr, scaleW * 0.42);
          ctx.stroke();

          if (Math.abs(gPitchDeg) > 15) {
            ctx.fillStyle = `rgba(${arm.color}, 0.72)`;
            ctx.font = `600 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            ctx.textAlign = 'center';
            ctx.fillText(arm.name, labelP.x, labelP.y);
          }
          ctx.restore();
        }

        // 4. 3D Spiral Arm & Bulge Starfield
        for (const st of GALAXY_STARS_3D) {
          const p = projG(st.xKpc, st.yKpc, st.zKpc);
          ctx.fillStyle = st.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, st.size * dpr * p.persp, 0, Math.PI * 2);
          ctx.fill();
        }

        // 5. Glowing 3D Galactic Bar & Core (Sgr A*)
        ctx.save();
        const barRx = (3.6 / maxKpc) * galR * gcP.persp;
        const barRy = Math.max(
          (1.25 / maxKpc) * galR * gcP.persp,
          (2.2 / maxKpc) * galR * Math.abs(sgP) * gcP.persp,
        );
        const barGrad = ctx.createRadialGradient(gcP.x, gcP.y, 0, gcP.x, gcP.y, barRx);
        barGrad.addColorStop(0, 'rgba(255, 251, 220, 0.94)');
        barGrad.addColorStop(0.32, 'rgba(251, 191, 36, 0.55)');
        barGrad.addColorStop(0.7, 'rgba(249, 115, 22, 0.16)');
        barGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
        ctx.translate(gcP.x, gcP.y);
        ctx.rotate((-27 * DEG2RAD + gYaw) * Math.abs(sgP));
        ctx.scale(1.25, barRy / Math.max(1, barRx));
        ctx.beginPath();
        ctx.arc(0, 0, barRx, 0, Math.PI * 2);
        ctx.fillStyle = barGrad;
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#fef08a';
        ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'center';
        ctx.fillText('Galactic Center (Sgr A*)', gcP.x, gcP.y - 12 * dpr);

        // Galactic Longitude Cardinal Markers on outer rim
        ctx.font = `600 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
        const rimCards: Array<[string, number, number]> = [
          ['l=0° (GC)', 0, -17.2],
          ['l=180° (Anticenter)', 0, 17.4],
          ['l=90° (Cygnus)', -17.2, 0],
          ['l=270° (Vela)', 17.2, 0],
        ];
        for (const [lbl, cxK, cyK] of rimCards) {
          const rp = projG(cxK, cyK, 0);
          ctx.fillText(lbl, rp.x, rp.y);
        }

        // 6. Sun / Rotating Mini Earth Position in 3D at (0, +8.2 kpc, 0)
        const sunP = projG(0, SUN_R_KPC, 0);
        // Solar orbital arrow (~220 km/s clockwise -> -X toward l=90 Cygnus)
        const orbTip = projG(-3.2, SUN_R_KPC - 0.5, 0);
        ctx.save();
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.6)';
        ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
        ctx.beginPath();
        ctx.moveTo(sunP.x, sunP.y);
        ctx.lineTo(orbTip.x, orbTip.y);
        ctx.stroke();
        ctx.fillStyle = '#7dd3fc';
        ctx.font = `${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'right';
        ctx.fillText('220 km/s →', orbTip.x - 4 * dpr, orbTip.y);
        ctx.restore();

        // 7. 3D 24-Hour Earth Rotation Beam Sweep Loop (carved in true 3D above & below disk!)
        const sweepRadiusKpc = 11.5;
        ctx.save();
        ctx.beginPath();
        for (let step = 0; step <= 72; step++) {
          const sampleUtc = utcMs + (step / 72) * 86_164_000;
          const sp = computeSkyPointing(el, az, lat, lon, sampleUtc);
          const lR = sp.galLDeg * DEG2RAD;
          const bR = sp.galBDeg * DEG2RAD;
          const dx = -Math.cos(bR) * Math.sin(lR) * sweepRadiusKpc;
          const dy = -Math.cos(bR) * Math.cos(lR) * sweepRadiusKpc;
          const dz = Math.sin(bR) * sweepRadiusKpc;
          const pp = projG(dx, SUN_R_KPC + dy, dz);
          if (step === 0) ctx.moveTo(pp.x, pp.y);
          else ctx.lineTo(pp.x, pp.y);
        }
        ctx.closePath();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.38)';
        ctx.setLineDash([3 * dpr, 4 * dpr]);
        ctx.lineWidth = Math.max(1, 1.2 * dpr);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // 8. True 3D Dish Antenna Beam Cone (tilts in BOTH Galactic l and b!)
        const lRad = pointing.galLDeg * DEG2RAD;
        const bRad = pointing.galBDeg * DEG2RAD;
        const bAbsDeg = Math.abs(pointing.galBDeg);
        const inDisk = bAbsDeg < 15;
        const beamVec: Vec3 = [
          -Math.cos(bRad) * Math.sin(lRad),
          -Math.cos(bRad) * Math.cos(lRad),
          Math.sin(bRad),
        ];
        const beamLenKpc = inDisk ? 14.5 : 11.5;
        const tipX = beamVec[0] * beamLenKpc;
        const tipY = SUN_R_KPC + beamVec[1] * beamLenKpc;
        const tipZ = beamVec[2] * beamLenKpc;
        const tipP = projG(tipX, tipY, tipZ);

        // Ground shadow on the Z=0 Galactic plane so 3D tilt above/below disk is instantly readable!
        const shadowP = projG(tipX, tipY, 0);
        ctx.save();
        if (Math.abs(tipZ) > 0.6) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
          ctx.setLineDash([3 * dpr, 3 * dpr]);
          ctx.lineWidth = Math.max(1, dpr);
          ctx.beginPath();
          ctx.moveTo(sunP.x, sunP.y);
          ctx.lineTo(shadowP.x, shadowP.y);
          ctx.lineTo(tipP.x, tipP.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(shadowP.x, shadowP.y, 2.6 * dpr, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
          ctx.fill();
        }

        // 3D Beam Cone polygon fans around beamVec
        const upG: Vec3 = Math.abs(beamVec[2]) > 0.92 ? [1, 0, 0] : [0, 0, 1];
        const gU = normalize3(cross3(beamVec, upG));
        const gV = normalize3(cross3(beamVec, gU));
        const gSpread = Math.tan(7.5 * DEG2RAD);
        const rimScreen: Array<{ x: number; y: number }> = [];
        for (let a = 0; a <= 360; a += 20) {
          const rad = a * DEG2RAD;
          const rx =
            tipX + (Math.cos(rad) * gU[0] + Math.sin(rad) * gV[0]) * beamLenKpc * gSpread;
          const ry =
            tipY + (Math.cos(rad) * gU[1] + Math.sin(rad) * gV[1]) * beamLenKpc * gSpread;
          const rz =
            tipZ + (Math.cos(rad) * gU[2] + Math.sin(rad) * gV[2]) * beamLenKpc * gSpread;
          rimScreen.push(projG(rx, ry, rz));
        }

        const coneRgb = inDisk ? '251, 191, 36' : '56, 189, 248';
        for (let i = 0; i < rimScreen.length - 1; i++) {
          ctx.beginPath();
          ctx.moveTo(sunP.x, sunP.y);
          ctx.lineTo(rimScreen[i].x, rimScreen[i].y);
          ctx.lineTo(rimScreen[i + 1].x, rimScreen[i + 1].y);
          ctx.closePath();
          ctx.fillStyle = `rgba(${coneRgb}, 0.06)`;
          ctx.fill();
        }
        ctx.beginPath();
        for (let i = 0; i < rimScreen.length; i++) {
          if (i === 0) ctx.moveTo(rimScreen[i].x, rimScreen[i].y);
          else ctx.lineTo(rimScreen[i].x, rimScreen[i].y);
        }
        ctx.closePath();
        ctx.strokeStyle = `rgba(${coneRgb}, 0.5)`;
        ctx.lineWidth = Math.max(1, dpr);
        ctx.stroke();

        // Central 3D beam ray
        ctx.strokeStyle = `rgba(${coneRgb}, 0.94)`;
        ctx.lineWidth = Math.max(1.6, 2 * dpr);
        ctx.beginPath();
        ctx.moveTo(sunP.x, sunP.y);
        ctx.lineTo(tipP.x, tipP.y);
        ctx.stroke();

        // Highlight HI spiral-arm emission clouds along the 3D beam with Doppler velocity labels!
        const hiArms = evaluateMilkyWayHiProfile(pointing.galLDeg, pointing.galBDeg);
        for (let i = 0; i < hiArms.length; i++) {
          const comp = hiArms[i];
          if (comp.peakKelvin < 5) continue;
          const fracDist = Math.min(0.9, 0.16 + i * 0.23);
          const cp = projG(
            beamVec[0] * beamLenKpc * fracDist,
            SUN_R_KPC + beamVec[1] * beamLenKpc * fracDist,
            beamVec[2] * beamLenKpc * fracDist,
          );
          const velColor =
            comp.velKmS < -15 ? '#38bdf8' : comp.velKmS > 15 ? '#fb923c' : '#fde047';
          const cloudR = (4.2 + Math.min(5.5, comp.peakKelvin * 0.13)) * dpr * cp.persp;

          ctx.beginPath();
          ctx.arc(cp.x, cp.y, cloudR, 0, Math.PI * 2);
          ctx.fillStyle = `${velColor}44`;
          ctx.fill();
          ctx.strokeStyle = velColor;
          ctx.lineWidth = Math.max(1, 1.3 * dpr);
          ctx.stroke();

          ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'left';
          ctx.fillStyle = velColor;
          ctx.fillText(
            `${comp.name} (${comp.velKmS >= 0 ? '+' : ''}${Math.round(comp.velKmS)} km/s)`,
            cp.x + cloudR + 4 * dpr,
            cp.y,
          );
        }

        // Beam tip latitude label when pointing out of disk
        if (!inDisk) {
          ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'left';
          ctx.fillStyle = '#bae6fd';
          ctx.fillText(
            `b=${pointing.galBDeg >= 0 ? '+' : ''}${pointing.galBDeg.toFixed(0)}° (${pointing.galBDeg > 0 ? 'Above' : 'Below'} Disk)`,
            tipP.x + 7 * dpr,
            tipP.y,
          );
        }
        ctx.restore();

        // 9. Magnified Rotating Mini Earth Icon at Solar System (shows live 24h spin!)
        const miniEarthR = 10.5 * dpr * sunP.persp;
        ctx.save();
        ctx.beginPath();
        ctx.arc(sunP.x, sunP.y, miniEarthR, 0, Math.PI * 2);
        const eGrad = ctx.createRadialGradient(
          sunP.x - 3 * dpr,
          sunP.y - 3 * dpr,
          1 * dpr,
          sunP.x,
          sunP.y,
          miniEarthR,
        );
        eGrad.addColorStop(0, '#38bdf8');
        eGrad.addColorStop(0.65, '#1d4ed8');
        eGrad.addColorStop(1, '#0b1936');
        ctx.fillStyle = eGrad;
        ctx.fill();
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = Math.max(1.2, 1.4 * dpr);
        ctx.stroke();

        const earthSpinRad = (gmstDeg + lon) * DEG2RAD;
        const pinX = sunP.x + Math.cos(earthSpinRad) * (miniEarthR * 0.88);
        const pinY = sunP.y + Math.sin(earthSpinRad) * (miniEarthR * 0.88);
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.55)';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(sunP.x, sunP.y);
        ctx.lineTo(pinX, pinY);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(pinX, pinY, 2.9 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = '#34d399';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.stroke();

        ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = 'left';
        ctx.fillStyle = '#e0f2fe';
        ctx.fillText('Earth / Sun (8.2 kpc)', sunP.x + miniEarthR + 6 * dpr, sunP.y + 4 * dpr);
        ctx.restore();

        rafId = requestAnimationFrame(render);
        return;
      }

      const yawRad = (lockDish ? -(gmstDeg + lon) + 25 : rawYaw) * DEG2RAD;
      const pitchRad = pitchDeg * DEG2RAD;

      const cosY = Math.cos(yawRad);
      const sinY = Math.sin(yawRad);
      const cosP = Math.cos(pitchRad);
      const sinP = Math.sin(pitchRad);

      const cx = w * 0.5;
      const cy = h * 0.5;
      const skyR = Math.min(w, h) * 0.43;
      const earthNorm = 0.32;
      const earthR = skyR * earthNorm;

      // Rotate dimensionless 3D Equatorial point (|v| <= ~1.2, X=RA0, Y=RA6h, Z=NCP) into screen space
      const project = (v: Vec3, scaleNorm = 1): { x: number; y: number; z: number } => {
        const vx = v[0] * scaleNorm;
        const vy = v[1] * scaleNorm;
        const vz = v[2] * scaleNorm;
        // Rotate around celestial Z axis by yaw
        const x1 = vx * cosY - vy * sinY;
        const y1 = vx * sinY + vy * cosY;
        const z1 = vz;
        // Tilt around camera X axis by pitch so Z (North) points up on screen
        const sx = y1;
        const sy = z1 * cosP - x1 * sinP;
        const sz = z1 * sinP + x1 * cosP;
        // Gentle perspective foreshortening (safe since |sz| <= ~1.2 -> denom >= 0.8)
        const persp = 1 / Math.max(0.45, 1 - sz * 0.14);
        return {
          x: cx + sx * skyR * persp,
          y: cy - sy * skyR * persp,
          z: sz,
        };
      };

      // 1. Deep space backdrop
      const bg = ctx.createRadialGradient(cx, cy, earthR * 0.4, cx, cy, skyR * 1.35);
      bg.addColorStop(0, '#0a1426');
      bg.addColorStop(0.55, '#050a14');
      bg.addColorStop(1, '#02040a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Helper to stroke a 3D ring split by front/back hemisphere depth
      const drawSphereRing = (
        pts: Vec3[],
        rNorm: number,
        frontColor: string,
        backColor: string,
        lineW: number,
        dash: number[] = [],
      ) => {
        ctx.save();
        ctx.setLineDash(dash);
        ctx.lineWidth = lineW;
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = project(pts[i], rNorm);
          const p1 = project(pts[i + 1], rNorm);
          const isFront = (p0.z + p1.z) * 0.5 >= 0;
          ctx.strokeStyle = isFront ? frontColor : backColor;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      };

      // 2. Celestial Sphere outer rim + Celestial Equator + Ecliptic
      ctx.beginPath();
      ctx.arc(cx, cy, skyR, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();

      const ceqPts: Vec3[] = [];
      for (let d = 0; d <= 360; d += 6) ceqPts.push(eqToVec3(d, 0));
      drawSphereRing(
        ceqPts,
        1,
        'rgba(148, 163, 184, 0.22)',
        'rgba(148, 163, 184, 0.08)',
        Math.max(1, dpr),
        [3 * dpr, 4 * dpr],
      );

      drawSphereRing(
        ECLIPTIC_RING,
        1,
        'rgba(251, 191, 36, 0.34)',
        'rgba(251, 191, 36, 0.12)',
        Math.max(1, 1.1 * dpr),
        [5 * dpr, 4 * dpr],
      );

      // 3. Milky Way Galactic Plane Band (back-half & front-half ribbons + starfield)
      for (let i = 0; i < MW_RING_CENTER.length - 1; i++) {
        const pPlus0 = project(MW_RING_PLUS[i], 1);
        const pPlus1 = project(MW_RING_PLUS[i + 1], 1);
        const pMinus0 = project(MW_RING_MINUS[i], 1);
        const pMinus1 = project(MW_RING_MINUS[i + 1], 1);
        const avgZ = (pPlus0.z + pPlus1.z + pMinus0.z + pMinus1.z) * 0.25;
        ctx.beginPath();
        ctx.moveTo(pPlus0.x, pPlus0.y);
        ctx.lineTo(pPlus1.x, pPlus1.y);
        ctx.lineTo(pMinus1.x, pMinus1.y);
        ctx.lineTo(pMinus0.x, pMinus0.y);
        ctx.closePath();
        ctx.fillStyle =
          avgZ >= 0 ? 'rgba(249, 115, 22, 0.13)' : 'rgba(167, 139, 250, 0.06)';
        ctx.fill();
      }
      drawSphereRing(
        MW_RING_CENTER,
        1,
        'rgba(251, 191, 36, 0.55)',
        'rgba(251, 191, 36, 0.18)',
        Math.max(1.2, 1.4 * dpr),
      );

      // Milky Way stars
      for (const st of MILKY_WAY_STARS) {
        const p = project(st.pos, 1);
        const depthFade = p.z >= 0 ? 1 : 0.3;
        ctx.fillStyle = st.warm
          ? `rgba(253, 224, 71, ${(st.alpha * depthFade).toFixed(2)})`
          : `rgba(186, 230, 253, ${(st.alpha * depthFade).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, st.size * dpr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Galactic landmarks
      ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const lm of MW_LANDMARKS) {
        const p = project(lm.pos, 1);
        const front = p.z >= -0.15;
        ctx.fillStyle = lm.lDeg === 0 ? '#fbbf24' : front ? '#fdba74' : 'rgba(253, 186, 116, 0.35)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, (lm.lDeg === 0 ? 3.5 : 2.3) * dpr, 0, Math.PI * 2);
        ctx.fill();
        if (front) {
          ctx.fillText(lm.label, p.x + 6 * dpr, p.y);
        }
      }

      // 4. Sun on the Ecliptic
      const sunVec = eqToVec3(sunEq.raDeg, sunEq.decDeg);
      const sunP = project(sunVec, 1);
      const sunAlpha = sunP.z >= -0.1 ? 1 : 0.4;
      ctx.save();
      ctx.globalAlpha = sunAlpha;
      const sunGlow = ctx.createRadialGradient(sunP.x, sunP.y, 0, sunP.x, sunP.y, 18 * dpr);
      sunGlow.addColorStop(0, 'rgba(253, 224, 71, 0.95)');
      sunGlow.addColorStop(0.4, 'rgba(245, 158, 11, 0.45)');
      sunGlow.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.beginPath();
      ctx.arc(sunP.x, sunP.y, 18 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = sunGlow;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(sunP.x, sunP.y, 5.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#fef08a';
      ctx.fill();
      ctx.fillStyle = '#fde68a';
      ctx.font = `700 ${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillText('☀ Sun', sunP.x + 9 * dpr, sunP.y);
      ctx.restore();

      // 5. Rotating Earth Globe at Center (with Sun day/night shading!)
      // Draw Earth spin axis (North/South Pole)
      const npP = project([0, 0, 1], earthNorm * 1.42);
      const spP = project([0, 0, -1], earthNorm * 1.42);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      ctx.moveTo(spP.x, spP.y);
      ctx.lineTo(npP.x, npP.y);
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.fillText('N', npP.x, npP.y - 6 * dpr);

      // Shaded Earth sphere (light source shifted toward projected Sun direction)
      const lightX = cx + ((sunP.x - cx) / Math.max(1, skyR)) * earthR * 0.55;
      const lightY = cy + ((sunP.y - cy) / Math.max(1, skyR)) * earthR * 0.55;
      const earthGrad = ctx.createRadialGradient(lightX, lightY, earthR * 0.12, cx, cy, earthR);
      earthGrad.addColorStop(0, '#1e4e79');
      earthGrad.addColorStop(0.55, '#0f2947');
      earthGrad.addColorStop(1, '#050d1a');
      ctx.beginPath();
      ctx.arc(cx, cy, earthR, 0, Math.PI * 2);
      ctx.fillStyle = earthGrad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.48)';
      ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
      ctx.stroke();

      // Earth latitude parallels & rotating longitude meridians (including Prime Meridian)
      for (const latLine of [-60, -30, 0, 30, 60]) {
        const pts: Vec3[] = [];
        for (let lonStep = 0; lonStep <= 360; lonStep += 12) {
          pts.push(eqToVec3(gmstDeg + lonStep, latLine));
        }
        drawSphereRing(
          pts,
          earthNorm,
          latLine === 0 ? 'rgba(56, 189, 248, 0.45)' : 'rgba(56, 189, 248, 0.18)',
          'rgba(56, 189, 248, 0.04)',
          Math.max(0.8, dpr),
        );
      }
      for (let lonLine = 0; lonLine < 360; lonLine += 30) {
        const pts: Vec3[] = [];
        for (let latStep = -90; latStep <= 90; latStep += 12) {
          pts.push(eqToVec3(gmstDeg + lonLine, latStep));
        }
        drawSphereRing(
          pts,
          earthNorm,
          lonLine === 0 ? 'rgba(52, 211, 153, 0.45)' : 'rgba(56, 189, 248, 0.16)',
          'rgba(56, 189, 248, 0.03)',
          Math.max(0.8, dpr),
        );
      }

      // 6. Observer Location Pin + Local Horizon Disk + Dish Antenna Beam Cone!
      const obsRaDeg = gmstDeg + lon;
      const obsUnit = eqToVec3(obsRaDeg, lat);
      const obsPos: Vec3 = [obsUnit[0] * earthNorm, obsUnit[1] * earthNorm, obsUnit[2] * earthNorm];
      const obsP = project(obsPos, 1);

      // Subtle local tangent horizon disk at observer pin (all in dimensionless unit-sphere coords)
      const northAxis: Vec3 = [0, 0, 1];
      const eastTan = normalize3(cross3(northAxis, obsUnit));
      const northTan = normalize3(cross3(obsUnit, eastTan));
      const horizonNorm = earthNorm * 0.34;
      ctx.save();
      ctx.beginPath();
      for (let a = 0; a <= 360; a += 15) {
        const rad = a * DEG2RAD;
        const p3: Vec3 = [
          obsPos[0] + (Math.cos(rad) * northTan[0] + Math.sin(rad) * eastTan[0]) * horizonNorm,
          obsPos[1] + (Math.cos(rad) * northTan[1] + Math.sin(rad) * eastTan[1]) * horizonNorm,
          obsPos[2] + (Math.cos(rad) * northTan[2] + Math.sin(rad) * eastTan[2]) * horizonNorm,
        ];
        const pp = project(p3, 1);
        if (a === 0) ctx.moveTo(pp.x, pp.y);
        else ctx.lineTo(pp.x, pp.y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.48)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();
      ctx.restore();

      // Dish beam vector from observer pin out to celestial sphere (intersection with unit sky sphere)
      const beamDir = eqToVec3(pointing.raDeg, pointing.decDeg);
      const inMilkyWay = Math.abs(pointing.galBDeg) < 14;
      // Ray-sphere intersection: |obsPos + t * beamDir|^2 = 1
      const bDot = dot3(obsPos, beamDir);
      const obsSq = dot3(obsPos, obsPos);
      const rayLen = -bDot + Math.sqrt(Math.max(0.01, bDot * bDot - obsSq + 1));
      const tipPos: Vec3 = [
        obsPos[0] + beamDir[0] * rayLen,
        obsPos[1] + beamDir[1] * rayLen,
        obsPos[2] + beamDir[2] * rayLen,
      ];
      const beamTipP = project(tipPos, 1);

      // Build translucent 3D beam cone (9 deg half-angle) originating at obsPos along beamDir
      const refUp: Vec3 = Math.abs(dot3(beamDir, northAxis)) > 0.92 ? [1, 0, 0] : northAxis;
      const bU = normalize3(cross3(beamDir, refUp));
      const bV = normalize3(cross3(beamDir, bU));
      const coneSpread = Math.tan(8.5 * DEG2RAD);
      const coneLen = rayLen * 0.94;
      const coneRimPts: Array<{ x: number; y: number }> = [];
      for (let a = 0; a <= 360; a += 18) {
        const rad = a * DEG2RAD;
        const rim3: Vec3 = [
          obsPos[0] +
            beamDir[0] * coneLen +
            (Math.cos(rad) * bU[0] + Math.sin(rad) * bV[0]) * coneLen * coneSpread,
          obsPos[1] +
            beamDir[1] * coneLen +
            (Math.cos(rad) * bU[1] + Math.sin(rad) * bV[1]) * coneLen * coneSpread,
          obsPos[2] +
            beamDir[2] * coneLen +
            (Math.cos(rad) * bU[2] + Math.sin(rad) * bV[2]) * coneLen * coneSpread,
        ];
        coneRimPts.push(project(rim3, 1));
      }

      // Draw translucent cone body from obsP to coneRimPts
      ctx.save();
      const coneColor = inMilkyWay ? '251, 191, 36' : '56, 189, 248';
      for (let i = 0; i < coneRimPts.length - 1; i++) {
        ctx.beginPath();
        ctx.moveTo(obsP.x, obsP.y);
        ctx.lineTo(coneRimPts[i].x, coneRimPts[i].y);
        ctx.lineTo(coneRimPts[i + 1].x, coneRimPts[i + 1].y);
        ctx.closePath();
        ctx.fillStyle = `rgba(${coneColor}, 0.055)`;
        ctx.fill();
      }
      // Cone rim ellipse
      ctx.beginPath();
      for (let i = 0; i < coneRimPts.length; i++) {
        if (i === 0) ctx.moveTo(coneRimPts[i].x, coneRimPts[i].y);
        else ctx.lineTo(coneRimPts[i].x, coneRimPts[i].y);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${coneColor}, 0.45)`;
      ctx.lineWidth = Math.max(1, dpr);
      ctx.stroke();

      // Main central beam ray
      const rayGrad = ctx.createLinearGradient(obsP.x, obsP.y, beamTipP.x, beamTipP.y);
      rayGrad.addColorStop(0, `rgba(${coneColor}, 0.95)`);
      rayGrad.addColorStop(1, `rgba(${coneColor}, 0.65)`);
      ctx.strokeStyle = rayGrad;
      ctx.lineWidth = Math.max(1.8, 2.2 * dpr);
      ctx.beginPath();
      ctx.moveTo(obsP.x, obsP.y);
      ctx.lineTo(beamTipP.x, beamTipP.y);
      ctx.stroke();

      // Celestial target reticle at beamTipP
      ctx.beginPath();
      ctx.arc(beamTipP.x, beamTipP.y, 6.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = inMilkyWay ? 'rgba(251, 191, 36, 0.35)' : 'rgba(56, 189, 248, 0.3)';
      ctx.fill();
      ctx.strokeStyle = inMilkyWay ? '#fde68a' : '#7dd3fc';
      ctx.lineWidth = Math.max(1.4, 1.6 * dpr);
      ctx.stroke();

      ctx.font = `700 ${Math.round(10 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'left';
      ctx.fillStyle = inMilkyWay ? '#fde68a' : '#bae6fd';
      ctx.fillText(
        inMilkyWay
          ? `Dish Beam (IN MILKY WAY · l=${pointing.galLDeg.toFixed(0)}°)`
          : `Dish Beam (l=${pointing.galLDeg.toFixed(0)}° b=${pointing.galBDeg >= 0 ? '+' : ''}${pointing.galBDeg.toFixed(0)}°)`,
        beamTipP.x + 9 * dpr,
        beamTipP.y,
      );

      // Observer Pin dot on Earth surface
      ctx.beginPath();
      ctx.arc(obsP.x, obsP.y, 4.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#34d399';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1, 1.3 * dpr);
      ctx.stroke();
      ctx.restore();

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [open]);

  if (!open) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    setFollowDish(false);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startYaw: skyMode === 'galaxy' ? galYawDeg : camYawDeg,
      startPitch: skyMode === 'galaxy' ? galPitchDeg : camPitchDeg,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const nextYaw = d.startYaw + (e.clientX - d.startX) * 0.45;
    const nextPitch = Math.max(-85, Math.min(88, d.startPitch + (e.clientY - d.startY) * 0.45));
    if (skyMode === 'galaxy') {
      setGalYawDeg(nextYaw);
      setGalPitchDeg(nextPitch);
    } else {
      setCamYawDeg(nextYaw);
      setCamPitchDeg(nextPitch);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const inMilkyWay = Math.abs(liveReadout.pt.galBDeg) < 14;

  return (
    <div
      className="kbd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="3D Earth, Dish Beam, Sun & Milky Way Visualizer"
      onClick={onClose}
    >
      <div className="kbd-modal astro-sky-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kbd-modal-header">
          <h2>
            {skyMode === 'galaxy'
              ? '3D Milky Way Galaxy — Solar System, Earth Spin & Dish Beam'
              : '3D Sky Pointing — Earth, Dish Beam, Sun & Milky Way'}
          </h2>
          <div className="astro-group">
            <div className="console-subtabs" role="tablist" aria-label="Sky visualization mode">
              <button
                type="button"
                role="tab"
                aria-selected={skyMode === 'earth'}
                className={`btn-tiny ${skyMode === 'earth' ? 'btn-play' : ''}`}
                onClick={() => setSkyMode('earth')}
              >
                Earth &amp; Sky
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={skyMode === 'galaxy'}
                className={`btn-tiny ${skyMode === 'galaxy' ? 'btn-play' : ''}`}
                onClick={() => setSkyMode('galaxy')}
              >
                3D Milky Way
              </button>
            </div>
            {skyMode === 'earth' ? (
              <>
                <button
                  type="button"
                  className={`btn-tiny ${!followDish && Math.abs(camPitchDeg - 26) < 5 ? 'btn-play' : ''}`}
                  onClick={() => {
                    setFollowDish(false);
                    setCamYawDeg(-42);
                    setCamPitchDeg(26);
                  }}
                >
                  3D Orbit
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${!followDish && camPitchDeg >= 80 ? 'btn-play' : ''}`}
                  onClick={() => {
                    setFollowDish(false);
                    setCamPitchDeg(85);
                  }}
                  title="Top-down view above Earth's North Pole"
                >
                  North Pole
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${followDish ? 'btn-play' : ''}`}
                  onClick={() => {
                    setFollowDish((f) => !f);
                    setCamPitchDeg(24);
                  }}
                >
                  Follow Dish
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`btn-tiny ${Math.abs(galPitchDeg - 44) < 8 ? 'btn-play' : ''}`}
                  onClick={() => {
                    setGalYawDeg(-14);
                    setGalPitchDeg(44);
                  }}
                >
                  3D Tilt
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${galPitchDeg >= 80 ? 'btn-play' : ''}`}
                  onClick={() => {
                    setGalYawDeg(0);
                    setGalPitchDeg(86);
                  }}
                >
                  Top-Down
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${Math.abs(galPitchDeg) <= 12 ? 'btn-play' : ''}`}
                  onClick={() => {
                    setGalYawDeg(24);
                    setGalPitchDeg(7);
                  }}
                >
                  Edge-On
                </button>
              </>
            )}
            <button
              type="button"
              className={`btn-tiny ${previewSpin ? 'btn-warn' : ''}`}
              onClick={() => {
                setManualMinuteOfDay(null);
                setPreviewSpin((s) => !s);
              }}
              title="Preview 24h Earth rotation independently of simulator"
            >
              {previewSpin ? '■ Stop Spin' : '▶ Spin 24h'}
            </button>
            <button type="button" className="btn-tiny" onClick={onClose}>
              Esc ×
            </button>
          </div>
        </div>

        <div className="astro-sky-stage">
          <canvas
            ref={canvasRef}
            className="astro-sky-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          />
          <div className="astro-sky-legend mono">
            {skyMode === 'galaxy' ? (
              <>
                <span>
                  <i style={{ background: '#34d399' }} /> Rotating Earth (8.2 kpc)
                </span>
                <span>
                  <i style={{ background: '#38bdf8' }} /> Blue-shifted (− km/s)
                </span>
                <span>
                  <i style={{ background: '#fde047' }} /> Rest (~0 km/s)
                </span>
                <span>
                  <i style={{ background: '#fb923c' }} /> Red-shifted (+ km/s)
                </span>
              </>
            ) : (
              <>
                <span>
                  <i style={{ background: '#34d399' }} /> Observer ({latDeg.toFixed(1)}°,{' '}
                  {lonDeg.toFixed(1)}°)
                </span>
                <span>
                  <i style={{ background: '#38bdf8' }} /> Dish Beam
                </span>
                <span>
                  <i style={{ background: '#fb923c' }} /> Milky Way Plane
                </span>
                <span>
                  <i style={{ background: '#fde047' }} /> Sun &amp; Ecliptic
                </span>
              </>
            )}
          </div>
        </div>

        <div className="astro-sky-controls">
          <div className="astro-sky-sliders">
            <label className="astro-slider-field">
              <span>
                Azimuth <strong className="mono">{Math.round(azDeg)}°</strong>
              </span>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                value={azDeg}
                onChange={(e) => onChangeDishPointing(Number(e.target.value), elDeg)}
              />
            </label>
            <label className="astro-slider-field">
              <span>
                Elevation <strong className="mono">{Math.round(elDeg)}°</strong>
              </span>
              <input
                type="range"
                min={0}
                max={90}
                step={1}
                value={elDeg}
                onChange={(e) => onChangeDishPointing(azDeg, Number(e.target.value))}
              />
            </label>
            <label className="astro-slider-field">
              <span>
                <span>
                  Time (UTC){' '}
                  <strong className="mono">
                    {new Date(liveReadout.utcMs).toISOString().slice(11, 16)}
                  </strong>
                </span>
                {(manualMinuteOfDay !== null || previewSpin) && (
                  <button
                    type="button"
                    className="link-reset"
                    onClick={(e) => {
                      e.preventDefault();
                      setManualMinuteOfDay(null);
                      setPreviewSpin(false);
                    }}
                    title="Return to live / simulator clock"
                  >
                    Live
                  </button>
                )}
              </span>
              <input
                type="range"
                min={0}
                max={1439}
                step={1}
                value={manualMinuteOfDay ?? liveReadout.minuteOfDay}
                onChange={(e) => {
                  setPreviewSpin(false);
                  setManualMinuteOfDay(Number(e.target.value));
                }}
              />
            </label>
          </div>

          <div className="astro-sky-telemetry mono">
            <span>
              {manualMinuteOfDay !== null
                ? 'Scrub UTC'
                : isSimActive && !previewSpin
                  ? 'Sim UTC'
                  : previewSpin
                    ? 'Preview UTC'
                    : 'UTC'}{' '}
              <strong>{new Date(liveReadout.utcMs).toISOString().slice(11, 19)}</strong>
            </span>
            <span>
              RA <strong>{formatRaHms(liveReadout.pt.raHours)}</strong>
            </span>
            <span>
              Dec <strong>{formatDecDms(liveReadout.pt.decDeg)}</strong>
            </span>
            <span className={inMilkyWay ? 'astro-in-mw' : ''}>
              Gal <strong>l={liveReadout.pt.galLDeg.toFixed(1)}°</strong> ·{' '}
              <strong>
                b={liveReadout.pt.galBDeg >= 0 ? '+' : ''}
                {liveReadout.pt.galBDeg.toFixed(1)}°
              </strong>
              {inMilkyWay ? ' (Milky Way!)' : ''}
            </span>
            <span>
              Sun sep <strong>{liveReadout.sunSepDeg.toFixed(1)}°</strong>
            </span>
          </div>
        </div>

        <div className="kbd-modal-footer">
          <span>
            {skyMode === 'galaxy'
              ? 'Drag anywhere to orbit the 3D Milky Way from top-down to edge-on · Dotted cyan loop shows the 3D 24-hour beam sweep.'
              : 'Drag anywhere on the globe to orbit camera · Adjust Az/El & Time sliders to aim your beam live.'}
          </span>
          <span>Press Esc to close</span>
        </div>
      </div>
    </div>
  );
};
