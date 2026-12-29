import {
  HI_REST_FREQ_HZ,
  computeSkyPointing,
  evaluateMilkyWayHiProfile,
  velocityToFreqHz,
} from '../../astro/astroMath';
import type { DeviceInfo, DirectSamplingMode } from '../../types/sdr';
import type { IQSource, IqChunkCallback } from '../iqSource';
import { R820T_GAINS_TENTHS_DB } from '../rtl2832u/r820t';

export interface AstroSimConfig {
  enabled: boolean;
  mode: 'hi21' | 'continuum';
  /** Observer latitude & longitude (deg) */
  latDeg: number;
  lonDeg: number;
  /** Fixed dish pointing Azimuth (0=N, 90=E) & Elevation (deg) */
  azDeg: number;
  elDeg: number;
  /** Time-lapse multiplier (1 = real-time, 600 = 10 min/sec, 3600 = 1 hr/sec) */
  speedMultiplier: number;
  /** Inject a narrowband terrestrial RFI spike to test identification */
  injectRfi: boolean;
  /** Simulate cold-sky / 50 Ω terminator load (silences celestial emission so user can capture a clean baseline!) */
  coldLoad: boolean;
}

interface SimulatedStation {
  label: string;
  freqHz: number;
  kind: 'wfm' | 'am' | 'nfm' | 'ssb' | 'cw';
  amplitude: number;
  modFreqHz: number;
  deviationHz: number;
}

/**
 * Simulated wideband RF signals around 100 MHz FM broadcast band and 144 MHz 2m band
 * so you can develop, tune, zoom, and test the waterfall & demodulator pipeline without hardware.
 */
const SIMULATED_STATIONS: readonly SimulatedStation[] = [
  // FM Broadcast (88–108 MHz)
  { label: 'WFM 92.5', freqHz: 92_500_000, kind: 'wfm', amplitude: 0.34, modFreqHz: 520, deviationHz: 75_000 },
  { label: 'WFM 98.8', freqHz: 98_800_000, kind: 'wfm', amplitude: 0.42, modFreqHz: 390, deviationHz: 75_000 },
  { label: 'WFM 99.5', freqHz: 99_500_000, kind: 'wfm', amplitude: 0.28, modFreqHz: 440, deviationHz: 75_000 },
  { label: 'WFM 100.1', freqHz: 100_100_000, kind: 'wfm', amplitude: 0.36, modFreqHz: 660, deviationHz: 75_000 },
  { label: 'AM 100.45', freqHz: 100_450_000, kind: 'am', amplitude: 0.22, modFreqHz: 1_000, deviationHz: 0 },
  { label: 'NFM 100.625', freqHz: 100_625_000, kind: 'nfm', amplitude: 0.20, modFreqHz: 800, deviationHz: 5_000 },
  { label: 'USB 99.85', freqHz: 99_850_000, kind: 'ssb', amplitude: 0.16, modFreqHz: 1_200, deviationHz: 0 },
  { label: 'CW Beacon', freqHz: 100_820_000, kind: 'cw', amplitude: 0.24, modFreqHz: 2, deviationHz: 0 },
  { label: 'WFM 104.9', freqHz: 104_900_000, kind: 'wfm', amplitude: 0.32, modFreqHz: 600, deviationHz: 75_000 },
  // Airband AM (108–137 MHz)
  { label: 'Airband ATIS', freqHz: 118_600_000, kind: 'am', amplitude: 0.22, modFreqHz: 850, deviationHz: 0 },
  { label: 'Airband AM', freqHz: 121_500_000, kind: 'am', amplitude: 0.25, modFreqHz: 700, deviationHz: 0 },
  { label: 'Airband Control', freqHz: 132_800_000, kind: 'am', amplitude: 0.19, modFreqHz: 920, deviationHz: 0 },
  // 2m Amateur, VHF Business, Paging & Marine (138–174 MHz)
  { label: 'VHF Trunk CC', freqHz: 140_100_000, kind: 'nfm', amplitude: 0.31, modFreqHz: 1_400, deviationHz: 3_500 },
  { label: 'VHF Trunk TCH', freqHz: 140_325_000, kind: 'nfm', amplitude: 0.24, modFreqHz: 1_100, deviationHz: 3_500 },
  { label: '2m Repeater', freqHz: 146_520_000, kind: 'nfm', amplitude: 0.30, modFreqHz: 1_000, deviationHz: 5_000 },
  { label: 'VHF Pager', freqHz: 153_350_000, kind: 'nfm', amplitude: 0.27, modFreqHz: 600, deviationHz: 4_500 },
  { label: 'Marine Ch16', freqHz: 156_800_000, kind: 'nfm', amplitude: 0.23, modFreqHz: 900, deviationHz: 5_000 },
  { label: 'HDMI 162 RFI', freqHz: 162_000_000, kind: 'cw', amplitude: 0.14, modFreqHz: 0.5, deviationHz: 0 },
  { label: 'Marine AIS', freqHz: 162_025_000, kind: 'nfm', amplitude: 0.21, modFreqHz: 1_800, deviationHz: 4_800 },
  // DAB Band III (174–230 MHz) + USB RFI
  { label: 'DAB 11D', freqHz: 222_064_000, kind: 'wfm', amplitude: 0.26, modFreqHz: 900, deviationHz: 140_000 },
  { label: 'DAB 12B', freqHz: 225_648_000, kind: 'wfm', amplitude: 0.30, modFreqHz: 1_100, deviationHz: 140_000 },
  { label: 'USB 240 RFI', freqHz: 240_000_000, kind: 'cw', amplitude: 0.16, modFreqHz: 1, deviationHz: 0 },
  // UHF / 70cm / ISM 433 / PMR446 (400–470 MHz)
  { label: 'ISM 433.92', freqHz: 433_920_000, kind: 'am', amplitude: 0.26, modFreqHz: 1_500, deviationHz: 0 },
  { label: '70cm Repeater', freqHz: 439_500_000, kind: 'nfm', amplitude: 0.25, modFreqHz: 800, deviationHz: 4_500 },
  { label: 'PMR446 Ch1', freqHz: 446_006_250, kind: 'nfm', amplitude: 0.22, modFreqHz: 650, deviationHz: 2_500 },
  { label: 'UHF Biz DMR', freqHz: 453_150_000, kind: 'nfm', amplitude: 0.29, modFreqHz: 1_200, deviationHz: 3_500 },
  // Cellular & ISM 868 / 900 (790–960 MHz)
  { label: 'LTE-800', freqHz: 806_000_000, kind: 'wfm', amplitude: 0.32, modFreqHz: 1_400, deviationHz: 180_000 },
  { label: 'LoRa 868.1', freqHz: 868_100_000, kind: 'wfm', amplitude: 0.22, modFreqHz: 750, deviationHz: 62_500 },
  { label: 'GSM-900 BCCH', freqHz: 942_400_000, kind: 'wfm', amplitude: 0.35, modFreqHz: 1_250, deviationHz: 95_000 },
  // Aviation ADS-B (1090 MHz) & L-Band
  { label: 'ADS-B 1090', freqHz: 1_090_000_000, kind: 'wfm', amplitude: 0.30, modFreqHz: 2_000, deviationHz: 160_000 },
  { label: 'L-Band Inmarsat', freqHz: 1_545_000_000, kind: 'nfm', amplitude: 0.18, modFreqHz: 1_000, deviationHz: 10_000 },
];

/**
 * Synthetic I/Q generator implementing IQSource.
 * Generates realistic quantized 8-bit unsigned IQ buffers with AWGN noise floor,
 * DC spike, gain scaling, and live modulated carriers.
 */
export class SyntheticIqSource implements IQSource {
  readonly info: DeviceInfo = {
    source: 'synthetic',
    name: 'Synthetic RF Simulator (Demo)',
    manufacturer: 'WebSDR Virtual',
    tunerName: 'Virtual R820T2 (Simulated)',
    gainsTenthsDb: R820T_GAINS_TENTHS_DB,
    minFreqHz: 500_000,
    maxFreqHz: 1_766_000_000,
    supportsDirectSampling: true,
    supportsBiasTee: true,
  };

  private centerFreqHz = 100_000_000;
  private sampleRateHz = 2_048_000;
  private gainTenthsDb = 280;
  private autoGain = false;
  private ppmCorrection = 0;
  private _isStreaming = false;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private sampleIndex = 0;
  private fmPhases = new Float64Array(SIMULATED_STATIONS.length);
  private rngState = 0x12345678;

  // Radio Astronomy simulator state (Milky Way 21cm HI + Continuum + R820T2 bandpass ripple)
  private astroSim: AstroSimConfig = {
    enabled: false,
    mode: 'hi21',
    latDeg: 51.5,
    lonDeg: -0.1,
    azDeg: 180,
    elDeg: 55,
    speedMultiplier: 600,
    injectRfi: false,
    coldLoad: false,
  };
  private astroSimUtcMs = Date.now();
  private astroSimLastWallMs = 0;
  private astroArmRe = new Float64Array(4);
  private astroArmIm = new Float64Array(4);
  private bpPrev2Re = 0;
  private bpPrev1Re = 0;
  private bpPrev2Im = 0;
  private bpPrev1Im = 0;
  private astroRfiPhase = 0;

  setAstroSimConfig(partial: Partial<AstroSimConfig>): void {
    const wasEnabled = this.astroSim.enabled;
    this.astroSim = { ...this.astroSim, ...partial };
    if (!wasEnabled && this.astroSim.enabled) {
      this.astroSimUtcMs = Date.now();
      this.astroSimLastWallMs = performance.now();
      this.astroArmRe.fill(0);
      this.astroArmIm.fill(0);
    }
  }

  getAstroSimUtcMs(): number {
    if (!this.astroSim.enabled) return Date.now();
    const now = performance.now();
    if (this.astroSimLastWallMs > 0) {
      const dt = Math.max(0, Math.min(250, now - this.astroSimLastWallMs));
      this.astroSimUtcMs += dt * this.astroSim.speedMultiplier;
    }
    this.astroSimLastWallMs = now;
    return this.astroSimUtcMs;
  }

  resetAstroSimClock(utcMs: number = Date.now()): void {
    this.astroSimUtcMs = utcMs;
    this.astroSimLastWallMs = performance.now();
  }

  get isStreaming(): boolean {
    return this._isStreaming;
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    this.centerFreqHz = freqHz;
    return freqHz;
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    this.sampleRateHz = sampleRateHz;
    return sampleRateHz;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    this.gainTenthsDb = gainTenthsDb;
    return gainTenthsDb;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    this.autoGain = enabled;
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    this.ppmCorrection = ppm;
  }

  async setDirectSampling(_mode: DirectSamplingMode): Promise<void> {
    // No-op for simulator
  }

  async setBiasTee(_enabled: boolean): Promise<void> {
    // No-op for simulator
  }

  async startStreaming(onChunk: IqChunkCallback): Promise<void> {
    if (this._isStreaming) return;
    this._isStreaming = true;

    const frameIntervalMs = 25; // 40 chunks/sec
    this.timerId = setInterval(() => {
      if (!this._isStreaming) return;
      const numSamples = Math.min(32_768, Math.max(4096, Math.round((this.sampleRateHz * frameIntervalMs) / 1000)));
      const buf = this.generateChunk(numSamples);
      onChunk(buf);
    }, frameIntervalMs);
  }

  async stopStreaming(): Promise<void> {
    this._isStreaming = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  async close(): Promise<void> {
    await this.stopStreaming();
  }

  private nextFastUniform(): number {
    // Xorshift32 for deterministic, allocation-free noise
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState / 0xffffffff) * 2 - 1;
  }

  private generateChunk(numSamples: number): Uint8Array {
    if (this.astroSim.enabled) {
      return this.generateAstroChunk(numSamples);
    }
    const out = new Uint8Array(numSamples * 2);
    const fs = this.sampleRateHz;
    const halfFs = fs * 0.48;
    const effectiveGainDb = this.autoGain ? 28 : this.gainTenthsDb / 10;
    const gainLinear = Math.pow(10, (effectiveGainDb - 28) / 20);
    const noiseAmp = Math.min(0.35, 0.045 * Math.sqrt(gainLinear));
    const ppmShift = 1 + this.ppmCorrection / 1_000_000;

    // Pre-filter stations currently inside the visible Nyquist bandwidth
    const visible: { station: SimulatedStation; index: number; offsetHz: number }[] = [];
    for (let s = 0; s < SIMULATED_STATIONS.length; s++) {
      const st = SIMULATED_STATIONS[s];
      const offsetHz = st.freqHz * ppmShift - this.centerFreqHz;
      if (Math.abs(offsetHz) < halfFs) {
        visible.push({ station: st, index: s, offsetHz });
      }
    }

    const twoPi = Math.PI * 2;
    const invFs = 1 / fs;

    for (let n = 0; n < numSamples; n++) {
      const t = (this.sampleIndex + n) * invFs;
      // Slight DC offset (realistic RTL2832U behavior) + broadband noise
      let re = 0.012 + (this.nextFastUniform() + this.nextFastUniform()) * 0.5 * noiseAmp;
      let im = -0.008 + (this.nextFastUniform() + this.nextFastUniform()) * 0.5 * noiseAmp;

      for (let v = 0; v < visible.length; v++) {
        const { station, index, offsetHz } = visible[v];
        const amp = Math.min(0.85, station.amplitude * gainLinear);

        if (station.kind === 'wfm' || station.kind === 'nfm') {
          const mod = Math.sin(twoPi * station.modFreqHz * t) + 0.35 * Math.sin(twoPi * (station.modFreqHz * 1.5) * t);
          const instFreq = offsetHz + station.deviationHz * mod;
          this.fmPhases[index] += twoPi * instFreq * invFs;
          if (this.fmPhases[index] > 1e6 || this.fmPhases[index] < -1e6) {
            this.fmPhases[index] %= twoPi;
          }
          const ph = this.fmPhases[index];
          re += amp * Math.cos(ph);
          im += amp * Math.sin(ph);
        } else if (station.kind === 'am') {
          const env = 1 + 0.65 * Math.sin(twoPi * station.modFreqHz * t);
          const ph = twoPi * offsetHz * t;
          re += amp * env * Math.cos(ph);
          im += amp * env * Math.sin(ph);
        } else if (station.kind === 'ssb') {
          // Single-sideband upper tone at offsetHz + modFreqHz
          const ph = twoPi * (offsetHz + station.modFreqHz) * t;
          re += amp * Math.cos(ph);
          im += amp * Math.sin(ph);
        } else if (station.kind === 'cw') {
          const key = Math.sin(twoPi * station.modFreqHz * t) > 0 ? 1 : 0;
          if (key > 0) {
            const ph = twoPi * offsetHz * t;
            re += amp * Math.cos(ph);
            im += amp * Math.sin(ph);
          }
        }
      }

      // Quantize [-1, +1] -> uint8 [0, 255] centered at 127.5
      const qi = Math.max(0, Math.min(255, Math.round(re * 127.5 + 127.5)));
      const qq = Math.max(0, Math.min(255, Math.round(im * 127.5 + 127.5)));
      out[2 * n] = qi;
      out[2 * n + 1] = qq;
    }

    this.sampleIndex += numSamples;
    return out;
  }

  /**
   * Generates physically inspired complex baseband IQ for Radio Astronomy simulation:
   * - Thermal Gaussian receiver noise (T_sys ~ 80 K) shaped by a 3-tap curved R820T2 IF bandpass
   * - Multi-arm Milky Way 21 cm HI Doppler emission using complex single-pole resonators
   *   whose velocities & amplitudes evolve with Galactic longitude as Earth rotates
   * - Or broadband continuum transit power (Sun/Moon drift-scan)
   */
  private generateAstroChunk(numSamples: number): Uint8Array {
    const out = new Uint8Array(numSamples * 2);
    const fs = this.sampleRateHz;
    const invFs = 1 / fs;
    const twoPi = Math.PI * 2;

    const simUtcMs = this.getAstroSimUtcMs();
    const pointing = computeSkyPointing(
      this.astroSim.elDeg,
      this.astroSim.azDeg,
      this.astroSim.latDeg,
      this.astroSim.lonDeg,
      simUtcMs,
    );

    const tSysK = 80;
    // Base receiver thermal noise RMS (keeps quantization clean in uint8 without clipping)
    let noiseSigma = 0.14;

    // Precompute active Milky Way HI spectral resonator parameters for this chunk
    const armCount = 4;
    const armAlpha = new Float64Array(armCount);
    const armCosW = new Float64Array(armCount);
    const armSinW = new Float64Array(armCount);
    const armGain = new Float64Array(armCount);
    let activeArms = 0;

    if (!this.astroSim.coldLoad) {
      if (this.astroSim.mode === 'hi21') {
        const components = evaluateMilkyWayHiProfile(pointing.galLDeg, pointing.galBDeg);
        for (let i = 0; i < components.length && activeArms < armCount; i++) {
          const comp = components[i];
          // Convert V_LSR -> observed topocentric frequency around 1420.40575 MHz
          const obsVelKmS = comp.velKmS - pointing.vLsrCorrKmS;
          const lineFreqHz = velocityToFreqHz(obsVelKmS, HI_REST_FREQ_HZ);
          const offsetHz = lineFreqHz - this.centerFreqHz;
          if (Math.abs(offsetHz) > fs * 0.44) continue;

          // Line width in Hz from Doppler sigma (km/s)
          const bwHz = Math.max(12_000, HI_REST_FREQ_HZ * (comp.sigmaKmS / 299_792.458));
          const oneMinusAlpha = Math.min(0.45, Math.max(0.015, (Math.PI * bwHz) * invFs));
          const alpha = 1 - oneMinusAlpha;
          const omega = twoPi * offsetHz * invFs;

          // Power scaling so peak spectral density matches peakKelvin / T_sys above thermal floor
          // Background gRe = sum of 3 uniforms (var = noiseSigma^2); resonator input wRe = sum of 2 uniforms (var = 2/3 * armGain^2)
          const powerRatio = Math.max(0, comp.peakKelvin / tSysK);
          const peakScale = Math.sqrt(1.5 * powerRatio) * noiseSigma * oneMinusAlpha;

          armAlpha[activeArms] = alpha;
          armCosW[activeArms] = Math.cos(omega);
          armSinW[activeArms] = Math.sin(omega);
          armGain[activeArms] = peakScale;
          activeArms++;
        }
      } else {
        // Continuum mode: simulate a bright solar/galactic-plane transit across RA ~ 12h & 18h
        const raRad = (pointing.raHours / 24) * twoPi;
        const sunPhase = Math.atan2(Math.sin(raRad - Math.PI), Math.cos(raRad - Math.PI));
        const sunFlux = 0.55 * Math.exp(-0.5 * (sunPhase / 0.14) ** 2);
        const galPlaneFlux = 0.18 * Math.exp(-0.5 * (Math.abs(pointing.galBDeg) / 8) ** 2);
        noiseSigma *= Math.sqrt(1 + sunFlux + galPlaneFlux);
      }
    }

    const rfiEnabled = this.astroSim.injectRfi && !this.astroSim.coldLoad;
    const rfiOmega = twoPi * 485_000 * invFs;
    const rfiAmp = 0.022;

    let bp2Re = this.bpPrev2Re;
    let bp1Re = this.bpPrev1Re;
    let bp2Im = this.bpPrev2Im;
    let bp1Im = this.bpPrev1Im;
    let rfiPh = this.astroRfiPhase;

    for (let n = 0; n < numSamples; n++) {
      // Approx unit-variance Gaussian noise (sum of 3 uniforms, var = 1)
      const gRe = (this.nextFastUniform() + this.nextFastUniform() + this.nextFastUniform()) * noiseSigma;
      const gIm = (this.nextFastUniform() + this.nextFastUniform() + this.nextFastUniform()) * noiseSigma;

      let sigRe = gRe;
      let sigIm = gIm;

      // Add Milky Way HI Doppler emission arms (independent complex colored noise per spiral arm)
      for (let a = 0; a < activeArms; a++) {
        const wRe = (this.nextFastUniform() + this.nextFastUniform()) * armGain[a];
        const wIm = (this.nextFastUniform() + this.nextFastUniform()) * armGain[a];
        const prevRe = this.astroArmRe[a];
        const prevIm = this.astroArmIm[a];
        const rotRe = prevRe * armCosW[a] - prevIm * armSinW[a];
        const rotIm = prevRe * armSinW[a] + prevIm * armCosW[a];
        const nextRe = armAlpha[a] * rotRe + wRe;
        const nextIm = armAlpha[a] * rotIm + wIm;
        this.astroArmRe[a] = nextRe;
        this.astroArmIm[a] = nextIm;
        sigRe += nextRe;
        sigIm += nextIm;
      }

      // Optional narrowband terrestrial RFI birdie
      if (rfiEnabled) {
        rfiPh += rfiOmega;
        if (rfiPh > 1e6) rfiPh %= twoPi;
        sigRe += rfiAmp * Math.cos(rfiPh);
        sigIm += rfiAmp * Math.sin(rfiPh);
      }

      // Realistic ~1.7 dB R820T2 curved IF bandpass rolloff (3-tap symmetric FIR: [0.045, 0.91, 0.045])
      const shapedRe = 0.045 * bp2Re + 0.91 * bp1Re + 0.045 * sigRe + 0.008;
      const shapedIm = 0.045 * bp2Im + 0.91 * bp1Im + 0.045 * sigIm - 0.006;
      bp2Re = bp1Re;
      bp1Re = sigRe;
      bp2Im = bp1Im;
      bp1Im = sigIm;

      const qi = Math.max(0, Math.min(255, Math.round(shapedRe * 127.5 + 127.5)));
      const qq = Math.max(0, Math.min(255, Math.round(shapedIm * 127.5 + 127.5)));
      out[2 * n] = qi;
      out[2 * n + 1] = qq;
    }

    this.bpPrev2Re = bp2Re;
    this.bpPrev1Re = bp1Re;
    this.bpPrev2Im = bp2Im;
    this.bpPrev1Im = bp1Im;
    this.astroRfiPhase = rfiPh;
    this.sampleIndex += numSamples;
    return out;
  }
}
