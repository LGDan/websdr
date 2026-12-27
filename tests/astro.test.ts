import { describe, expect, it } from 'vitest';
import {
  HI_REST_FREQ_HZ,
  angularSeparationDeg,
  computeSkyPointing,
  computeSunEquatorial,
  equatorialToGalactic,
  evaluateMilkyWayHiProfile,
  freqToVelocityKmS,
  galacticToEquatorial,
  velocityToFreqHz,
} from '../src/astro/astroMath';
import {
  RadiometerIntegrator,
  boxcarSmoothSpectrum,
  fitOuterWingsQuadratic,
} from '../src/dsp/radiometer';

describe('Radio Astronomy Math & Radiometer', () => {
  it('converts J2000 Equatorial coordinates to Galactic (l, b) accurately', () => {
    // North Galactic Pole -> b = +90 deg
    const ngp = equatorialToGalactic(192.85948, 27.12825);
    expect(ngp.bDeg).toBeCloseTo(90, 2);

    // Galactic Center (Sgr A* ~ RA 266.405, Dec -28.936) -> l ~ 0 deg, b ~ 0 deg
    const gc = equatorialToGalactic(266.405, -28.936);
    const lDistFromZero = Math.min(gc.lDeg, 360 - gc.lDeg);
    expect(lDistFromZero).toBeLessThan(0.2);
    expect(Math.abs(gc.bDeg)).toBeLessThan(0.2);
  });

  it('round-trips radio Doppler velocity and frequency around 1420.40575 MHz', () => {
    const fRed = velocityToFreqHz(100, HI_REST_FREQ_HZ);
    expect(fRed).toBeLessThan(HI_REST_FREQ_HZ); // Redshifted (receding) = lower frequency
    expect(freqToVelocityKmS(fRed, HI_REST_FREQ_HZ)).toBeCloseTo(100, 5);

    const fBlue = velocityToFreqHz(-65, HI_REST_FREQ_HZ);
    expect(fBlue).toBeGreaterThan(HI_REST_FREQ_HZ);
    expect(freqToVelocityKmS(fBlue, HI_REST_FREQ_HZ)).toBeCloseTo(-65, 5);
  });

  it('computes sky pointing and produces stronger Milky Way HI emission in the Galactic plane', () => {
    const pt = computeSkyPointing(55, 180, 51.5, -0.1, Date.UTC(2026, 11, 21, 18, 0, 0));
    expect(pt.lstHours).toBeGreaterThanOrEqual(0);
    expect(pt.lstHours).toBeLessThan(24);
    expect(Math.abs(pt.vLsrCorrKmS)).toBeLessThan(55);

    const plane = evaluateMilkyWayHiProfile(80, 0);
    const pole = evaluateMilkyWayHiProfile(80, 85);
    const planeMaxK = Math.max(...plane.map((c) => c.peakKelvin));
    const poleMaxK = Math.max(...pole.map((c) => c.peakKelvin));
    expect(planeMaxK).toBeGreaterThan(poleMaxK * 5);
  });

  it('flattens a curved receiver IF bandpass via quadratic outer-wings fit while preserving a central HI peak', () => {
    const n = 512;
    const spectrum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1)) * 2 - 1;
      // 2 dB parabolic bandpass rolloff + 1.0 dB Gaussian HI emission line near center
      const bandpass = -60 - 2.0 * u * u + 0.3 * u;
      const hiLine = 1.0 * Math.exp(-0.5 * (u / 0.08) ** 2);
      spectrum[i] = bandpass + hiLine;
    }

    const baseline = new Float32Array(n);
    fitOuterWingsQuadratic(spectrum, baseline);

    const flat = new Float32Array(n);
    for (let i = 0; i < n; i++) flat[i] = spectrum[i] - baseline[i];

    // Wings should be flat near 0 dB while center peak stays ~ +1.0 dB
    expect(Math.abs(flat[Math.floor(n * 0.12)])).toBeLessThan(0.05);
    expect(Math.abs(flat[Math.floor(n * 0.88)])).toBeLessThan(0.05);
    expect(flat[n >> 1]).toBeCloseTo(1.0, 1);

    // Cosine-shaped R820T2 IF filter (0.91 + 0.09*cos(w), ~1.72 dB rolloff) should flatten to < 0.1 dB
    const cosSpec = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const w = ((i / (n - 1)) * 2 - 1) * Math.PI;
      cosSpec[i] = 20 * Math.log10(0.91 + 0.09 * Math.cos(w));
    }
    const cosBase = new Float32Array(n);
    fitOuterWingsQuadratic(cosSpec, cosBase);
    expect(Math.abs(cosSpec[n >> 1] - cosBase[n >> 1])).toBeLessThan(0.1);
  });

  it('calibrates a weak spectral line cleanly against a captured reference baseline in RadiometerIntegrator', () => {
    const n = 256;
    const rad = new RadiometerIntegrator(n);
    rad.configure({ enabled: true, integrationSec: 5, polyFlatten: false, tSysKelvin: 80 });

    const bandpassLinear = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1)) * 2 - 1;
      bandpassLinear[i] = 1e-4 * (1 - 0.35 * u * u);
    }

    // 1. Integrate cold-load reference baseline
    for (let f = 0; f < 40; f++) {
      rad.accumulateFrame(bandpassLinear, 2_048_000, HI_REST_FREQ_HZ, 1000 + f * 10);
    }
    expect(rad.captureReference()).toBe(true);
    rad.resetIntegration(2000);

    // 2. Observe sky with +1.0 dB (~25.9% linear power) spectral line at bin 140
    const skyLinear = new Float32Array(bandpassLinear);
    const lineGain = Math.pow(10, 1.0 / 10);
    skyLinear[140] *= lineGain;
    for (let f = 0; f < 40; f++) {
      rad.accumulateFrame(skyLinear, 2_048_000, HI_REST_FREQ_HZ, 2000 + f * 10);
    }

    const snap = rad.buildSnapshot(2500, false);
    expect(snap).not.toBeNull();
    expect(snap!.hasReference).toBe(true);
    expect(snap!.framesIntegrated).toBe(40);
    expect(snap!.calibratedDb[140]).toBeCloseTo(1.0, 2);
    expect(Math.abs(snap!.calibratedDb[40])).toBeLessThan(0.02);
  });

  it('round-trips Galactic <-> Equatorial coordinates, computes Sun winter solstice position, and smooths spectra', () => {
    const eq = galacticToEquatorial(90, 15);
    const gal = equatorialToGalactic(eq.raDeg, eq.decDeg);
    expect(gal.lDeg).toBeCloseTo(90, 2);
    expect(gal.bDeg).toBeCloseTo(15, 2);

    // Dec 21 winter solstice -> Sun near RA ~ 270 deg (18h), Dec ~ -23.4 deg
    const sun = computeSunEquatorial(Date.UTC(2026, 11, 21, 12, 0, 0));
    expect(sun.raDeg).toBeGreaterThan(267);
    expect(sun.raDeg).toBeLessThan(273);
    expect(sun.decDeg).toBeCloseTo(-23.44, 0);

    expect(angularSeparationDeg(0, 0, 90, 0)).toBeCloseTo(90, 4);

    // Boxcar smoothing cuts alternating ±1 noise to ~0
    const noisy = new Float32Array(64);
    for (let i = 0; i < noisy.length; i++) noisy[i] = i % 2 === 0 ? 1 : -1;
    const smoothed = boxcarSmoothSpectrum(noisy, 8);
    expect(Math.abs(smoothed[32])).toBeLessThan(0.01);
  });
});
