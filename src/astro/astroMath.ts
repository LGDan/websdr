export type AstroPresetId = 'hi21' | 'oh1667' | 'continuum' | 'custom';

export interface AstroTargetPreset {
  id: AstroPresetId;
  name: string;
  shortName: string;
  restFreqHz: number;
  defaultCenterFreqHz: number;
  mode: 'spectral' | 'continuum';
  velocitySpanKmS: number;
  description: string;
}

export const SPEED_OF_LIGHT_KM_S = 299_792.458;
export const HI_REST_FREQ_HZ = 1_420_405_751.77;

export const ASTRO_PRESETS: readonly AstroTargetPreset[] = [
  {
    id: 'hi21',
    name: 'HI 21 cm (Milky Way)',
    shortName: 'HI 21 cm',
    restFreqHz: HI_REST_FREQ_HZ,
    defaultCenterFreqHz: 1_420_406_000,
    mode: 'spectral',
    velocitySpanKmS: 180,
    description: 'Neutral hydrogen 21 cm hyperfine line — maps Milky Way spiral arms & Doppler velocity',
  },
  {
    id: 'oh1667',
    name: 'OH Maser (1667 MHz)',
    shortName: 'OH 1667',
    restFreqHz: 1_667_359_000,
    defaultCenterFreqHz: 1_667_359_000,
    mode: 'spectral',
    velocitySpanKmS: 150,
    description: 'Hydroxyl radical line from star-forming regions and evolved stars',
  },
  {
    id: 'continuum',
    name: 'Continuum (Sun / Moon)',
    shortName: 'Continuum',
    restFreqHz: 1_150_000_000,
    defaultCenterFreqHz: 1_150_000_000,
    mode: 'continuum',
    velocitySpanKmS: 0,
    description: 'Broadband total-power radiometry (Ku-band dish + LNB or L-band solar transit)',
  },
  {
    id: 'custom',
    name: 'Custom Spectral Line',
    shortName: 'Custom',
    restFreqHz: HI_REST_FREQ_HZ,
    defaultCenterFreqHz: 1_420_406_000,
    mode: 'spectral',
    velocitySpanKmS: 180,
    description: 'User-defined rest frequency & center tuning',
  },
];

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function wrapDeg360(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function dateToJulianDate(utcMs: number): number {
  return utcMs / 86_400_000 + 2440587.5;
}

/**
 * Greenwich Mean Sidereal Time in degrees (IAU 1982 expression, accurate to < 0.1 s).
 */
export function computeGmstDeg(utcMs: number): number {
  const jd = dateToJulianDate(utcMs);
  const T = (jd - 2451545.0) / 36525.0;
  const gmst =
    280.46061837 +
    360.98564736629 * (jd - 2451545.0) +
    0.000387933 * T * T -
    (T * T * T) / 38710000.0;
  return wrapDeg360(gmst);
}

/**
 * Local Sidereal Time in hours [0, 24).
 */
export function computeLstHours(utcMs: number, lonDeg: number): number {
  const lstDeg = wrapDeg360(computeGmstDeg(utcMs) + lonDeg);
  return lstDeg / 15;
}

export interface SkyPointing {
  utcMs: number;
  lstHours: number;
  raDeg: number;
  raHours: number;
  decDeg: number;
  galLDeg: number;
  galBDeg: number;
  vLsrCorrKmS: number;
}

/**
 * Convert horizontal dish pointing (Altitude/Elevation & Azimuth, Az=0 North, 90 East)
 * to J2000-approx Equatorial (RA, Dec) and Galactic (l, b) coordinates + LSR velocity correction.
 */
export function computeSkyPointing(
  altDeg: number,
  azDeg: number,
  latDeg: number,
  lonDeg: number,
  utcMs: number,
): SkyPointing {
  const alt = Math.max(-89.9, Math.min(89.9, altDeg)) * DEG2RAD;
  const az = wrapDeg360(azDeg) * DEG2RAD;
  const lat = Math.max(-89.9, Math.min(89.9, latDeg)) * DEG2RAD;

  const sinDec = Math.sin(alt) * Math.sin(lat) + Math.cos(alt) * Math.cos(lat) * Math.cos(az);
  const decRad = Math.asin(Math.max(-1, Math.min(1, sinDec)));
  const decDeg = decRad * RAD2DEG;

  const y = -Math.sin(az) * Math.cos(alt);
  const x = Math.sin(alt) * Math.cos(lat) - Math.cos(alt) * Math.sin(lat) * Math.cos(az);
  const haDeg = Math.atan2(y, x) * RAD2DEG;

  const lstHours = computeLstHours(utcMs, lonDeg);
  const raDeg = wrapDeg360(lstHours * 15 - haDeg);
  const raHours = raDeg / 15;

  const { lDeg, bDeg } = equatorialToGalactic(raDeg, decDeg);
  const vLsrCorrKmS = computeLsrVelocityCorrectionKmS(raDeg, decDeg, latDeg, lonDeg, utcMs);

  return {
    utcMs,
    lstHours,
    raDeg,
    raHours,
    decDeg,
    galLDeg: lDeg,
    galBDeg: bDeg,
    vLsrCorrKmS,
  };
}

/**
 * J2000 Equatorial (RA, Dec) to IAU Galactic coordinates (l, b) in degrees.
 */
export function equatorialToGalactic(raDeg: number, decDeg: number): { lDeg: number; bDeg: number } {
  const ra = raDeg * DEG2RAD;
  const dec = decDeg * DEG2RAD;
  // J2000 Galactic North Pole
  const raG = 192.85948 * DEG2RAD;
  const decG = 27.12825 * DEG2RAD;
  const lNcp = 122.93192;

  const sinB =
    Math.sin(decG) * Math.sin(dec) + Math.cos(decG) * Math.cos(dec) * Math.cos(ra - raG);
  const bRad = Math.asin(Math.max(-1, Math.min(1, sinB)));

  const num = Math.cos(dec) * Math.sin(ra - raG);
  const den =
    Math.sin(dec) * Math.cos(decG) - Math.cos(dec) * Math.sin(decG) * Math.cos(ra - raG);
  const lDeg = wrapDeg360(lNcp - Math.atan2(num, den) * RAD2DEG);

  return { lDeg, bDeg: bRad * RAD2DEG };
}

/**
 * Inverse transform: IAU Galactic coordinates (l, b) -> J2000 Equatorial (RA, Dec) in degrees.
 */
export function galacticToEquatorial(lDeg: number, bDeg: number): { raDeg: number; decDeg: number } {
  const l = wrapDeg360(lDeg) * DEG2RAD;
  const b = bDeg * DEG2RAD;
  const raG = 192.85948 * DEG2RAD;
  const decG = 27.12825 * DEG2RAD;
  const lNcp = 122.93192 * DEG2RAD;

  const sinDec =
    Math.sin(b) * Math.sin(decG) + Math.cos(b) * Math.cos(decG) * Math.cos(lNcp - l);
  const decRad = Math.asin(Math.max(-1, Math.min(1, sinDec)));

  const y = Math.cos(b) * Math.sin(lNcp - l);
  const x = Math.sin(b) * Math.cos(decG) - Math.cos(b) * Math.sin(decG) * Math.cos(lNcp - l);
  const raDeg = wrapDeg360((raG + Math.atan2(y, x)) * RAD2DEG);

  return { raDeg, decDeg: decRad * RAD2DEG };
}

/**
 * Approximate solar Equatorial coordinates (RA, Dec in degrees) for a given UTC timestamp.
 */
export function computeSunEquatorial(utcMs: number): { raDeg: number; decDeg: number; eclLonDeg: number } {
  const jd = dateToJulianDate(utcMs);
  const n = jd - 2451545.0;
  const meanLon = wrapDeg360(280.46 + 0.9856474 * n);
  const meanAnom = wrapDeg360(357.528 + 0.9856003 * n) * DEG2RAD;
  const eclLonDeg = wrapDeg360(
    meanLon + 1.915 * Math.sin(meanAnom) + 0.02 * Math.sin(2 * meanAnom),
  );
  const eclLon = eclLonDeg * DEG2RAD;
  const eps = (23.439 - 0.0000004 * n) * DEG2RAD;

  const sinDec = Math.sin(eps) * Math.sin(eclLon);
  const decDeg = Math.asin(Math.max(-1, Math.min(1, sinDec))) * RAD2DEG;
  const raDeg = wrapDeg360(Math.atan2(Math.cos(eps) * Math.sin(eclLon), Math.cos(eclLon)) * RAD2DEG);

  return { raDeg, decDeg, eclLonDeg };
}

/**
 * Great-circle angular separation (degrees) between two equatorial sky coordinates.
 */
export function angularSeparationDeg(
  ra1Deg: number,
  dec1Deg: number,
  ra2Deg: number,
  dec2Deg: number,
): number {
  const r1 = ra1Deg * DEG2RAD;
  const d1 = dec1Deg * DEG2RAD;
  const r2 = ra2Deg * DEG2RAD;
  const d2 = dec2Deg * DEG2RAD;
  const cosAng =
    Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(r1 - r2);
  return Math.acos(Math.max(-1, Math.min(1, cosAng))) * RAD2DEG;
}

/**
 * Approximate velocity correction (km/s) to convert topocentric radio velocity to V_LSR.
 * Includes Earth's orbital velocity around the Sun (~29.78 km/s), Earth's diurnal rotation,
 * and standard kinematic Solar Apex motion (20.0 km/s toward RA 18h, Dec +30 deg).
 */
export function computeLsrVelocityCorrectionKmS(
  raDeg: number,
  decDeg: number,
  latDeg: number,
  lonDeg: number,
  utcMs: number,
): number {
  const ra = raDeg * DEG2RAD;
  const dec = decDeg * DEG2RAD;

  // Target unit vector in equatorial Cartesian coordinates
  const tx = Math.cos(dec) * Math.cos(ra);
  const ty = Math.cos(dec) * Math.sin(ra);
  const tz = Math.sin(dec);

  // 1. Earth orbital velocity vector (circular approx using solar mean longitude)
  const jd = dateToJulianDate(utcMs);
  const n = jd - 2451545.0;
  const meanLonDeg = wrapDeg360(280.46 + 0.9856474 * n);
  const meanAnomRad = wrapDeg360(357.528 + 0.9856003 * n) * DEG2RAD;
  const eclLonRad =
    (meanLonDeg + 1.915 * Math.sin(meanAnomRad) + 0.02 * Math.sin(2 * meanAnomRad)) * DEG2RAD;
  const epsRad = 23.4393 * DEG2RAD;

  // Direction of Earth's motion is +90 deg ahead of Earth's heliocentric longitude (i.e. Sun lon - 90 deg)
  const vOrb = 29.78;
  const vxOrb = vOrb * Math.sin(eclLonRad);
  const vyOrb = -vOrb * Math.cos(eclLonRad) * Math.cos(epsRad);
  const vzOrb = -vOrb * Math.cos(eclLonRad) * Math.sin(epsRad);
  const vHelio = tx * vxOrb + ty * vyOrb + tz * vzOrb;

  // 2. Solar motion toward standard kinematic LSR apex (20.0 km/s toward RA 270 deg, Dec +30 deg)
  const apexRa = 270.0 * DEG2RAD;
  const apexDec = 30.0 * DEG2RAD;
  const vSolar =
    20.0 *
    (tx * Math.cos(apexDec) * Math.cos(apexRa) +
      ty * Math.cos(apexDec) * Math.sin(apexRa) +
      tz * Math.sin(apexDec));

  // 3. Earth diurnal rotation (~0.4651 km/s * cos(lat))
  const lstRad = computeLstHours(utcMs, lonDeg) * 15 * DEG2RAD;
  const haRad = lstRad - ra;
  const vRot = -0.4651 * Math.cos(latDeg * DEG2RAD) * Math.cos(dec) * Math.sin(haRad);

  return vHelio + vSolar + vRot;
}

/** Radio-convention Doppler velocity (km/s): positive = receding (redshifted below f0). */
export function freqToVelocityKmS(freqHz: number, restFreqHz: number): number {
  return SPEED_OF_LIGHT_KM_S * ((restFreqHz - freqHz) / restFreqHz);
}

/** Inverse of radio-convention Doppler velocity -> frequency in Hz. */
export function velocityToFreqHz(velKmS: number, restFreqHz: number): number {
  return restFreqHz * (1 - velKmS / SPEED_OF_LIGHT_KM_S);
}

export function formatRaHms(raHours: number): string {
  const hNorm = ((raHours % 24) + 24) % 24;
  const h = Math.floor(hNorm);
  const mFloat = (hNorm - h) * 60;
  const m = Math.floor(mFloat);
  const s = Math.floor((mFloat - m) * 60);
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

export function formatDecDms(decDeg: number): string {
  const sign = decDeg >= 0 ? '+' : '−';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  return `${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′`;
}

export interface SimulatedHiComponent {
  name: string;
  /** Center radial velocity V_LSR in km/s */
  velKmS: number;
  /** Gaussian velocity sigma in km/s */
  sigmaKmS: number;
  /** Peak antenna temperature delta in Kelvin (for a ~1m amateur dish) */
  peakKelvin: number;
}

/**
 * Physically inspired Milky Way 21 cm HI spiral-arm spectral model as a function of
 * Galactic coordinates (l, b). Produces realistic multi-component Doppler shifts
 * (Local/Orion, Perseus, Inner/Sagittarius, and Outer arms) for simulator testing.
 */
export function evaluateMilkyWayHiProfile(galLDeg: number, galBDeg: number): SimulatedHiComponent[] {
  const l = wrapDeg360(galLDeg) * DEG2RAD;
  const bAbs = Math.abs(galBDeg);

  // Plane thickness attenuation (sharp bright disk along |b| < 12 deg + faint warm halo)
  const diskThin = Math.exp(-0.5 * (bAbs / 6.5) ** 2);
  const diskWarm = Math.exp(-0.5 * (bAbs / 18.0) ** 2);

  // Galactic differential rotation curve: V_r(l) = V0 * (R0/R - 1) * sin(l) * cos(b)
  const sinL = Math.sin(l);
  const cosB = Math.cos(bAbs * DEG2RAD);
  const sin2L = Math.sin(2 * l);

  // 1. Local / Orion Spur (visible across most longitudes, peaks near Cygnus l~80 & Vela l~260)
  const localVel = 12 * sin2L * cosB;
  const localK = 2.0 + (22 * diskThin + 6 * diskWarm) * (0.65 + 0.35 * Math.abs(sinL));

  // 2. Perseus / Outer Spiral Arm (strongest in 2nd quadrant l=70..180 deg, blue-shifted -40..-80 km/s)
  const perseusVel = -62 * sinL * cosB - 14 * Math.sin(l - 0.5) * cosB;
  const perseusWeight = Math.exp(-0.5 * (bAbs / 5.5) ** 2) * (0.45 + 0.55 * Math.max(0, Math.sin(l - 0.35)));
  const perseusK = 28 * perseusWeight;

  // 3. Inner / Sagittarius-Carina Arm (prominent in 1st & 4th quadrants l < 75 or l > 285 deg)
  const innerDir = Math.max(0, Math.cos(l));
  const innerVel = 95 * sinL * cosB;
  const innerK = 36 * Math.exp(-0.5 * (bAbs / 4.8) ** 2) * innerDir;

  // 4. High-velocity Outer Arm (fainter distant arm at l=40..160)
  const outerVel = -102 * sinL * cosB;
  const outerK = 14 * Math.exp(-0.5 * (bAbs / 5.0) ** 2) * Math.max(0, sinL);

  const components: SimulatedHiComponent[] = [
    { name: 'Local Arm', velKmS: localVel, sigmaKmS: 11.5, peakKelvin: localK },
  ];
  if (perseusK > 1.0) {
    components.push({ name: 'Perseus Arm', velKmS: perseusVel, sigmaKmS: 14.0, peakKelvin: perseusK });
  }
  if (innerK > 1.0) {
    components.push({ name: 'Inner Disk', velKmS: innerVel, sigmaKmS: 17.5, peakKelvin: innerK });
  }
  if (outerK > 1.0) {
    components.push({ name: 'Outer Arm', velKmS: outerVel, sigmaKmS: 12.0, peakKelvin: outerK });
  }
  return components;
}
