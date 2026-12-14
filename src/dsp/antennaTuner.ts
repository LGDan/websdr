import type { DemodulatorMetadata } from '../types/sdr';

export type SidebandMode = DemodulatorMetadata['sideband'];

export type TunerMetricMode = 'snr' | 'power';
export type TunerResponseMode = 'fast' | 'medium' | 'burst';

export interface AntennaMeasurement {
  /** Peak channel power inside the VFO passband (dBFS). */
  signalPowerDb: number;
  /** Estimated ambient noise floor across out-of-band spectrum bins (dBFS). */
  noiseFloorDb: number;
  /** Signal-to-noise ratio above noise floor (dB, clamped >= 0). */
  snrDb: number;
  /** Active metric value based on selected mode (SNR dB or Power dBFS). */
  activeValueDb: number;
  /** Smoothed or burst-held metric value used for gauge & pitch. */
  smoothedDb: number;
  /** Highest smoothed value observed since last peak reset. */
  peakDb: number;
  /** Difference between current smoothed value and baseline (dB). */
  deltaFromBaselineDb: number;
  /** Difference between current smoothed value and peak (<= 0 dB). */
  deltaFromPeakDb: number;
  /** True on frames where a meaningful new peak was achieved. */
  isNewPeak: boolean;
  /** Mapped audio tone frequency in Hz (220..1320 Hz). */
  toneFreqHz: number;
  /** Normalized gauge needle position [0..1]. */
  gaugeNormalized: number;
  /** Normalized sticky peak marker position [0..1]. */
  peakNormalized: number;
}

export interface DipoleGuidance {
  freqMhz: number;
  /** Recommended single telescopic leg length (quarter-wave × 0.95 velocity factor) in cm. */
  elementCm: number;
  /** Total tip-to-tip dipole span (2 × elementCm) in cm. */
  totalDipoleCm: number;
  /** Recommended antenna orientation for the current frequency band. */
  polarization: string;
}

const MIN_TONE_HZ = 220; // A3
const MAX_TONE_HZ = 1320; // E6 (~2.6 octaves — clear musical pitch steps)
const BURST_HOLD_MS = 2_000;
const NEW_PEAK_MIN_STEP_DB = 0.35;
const NEW_PEAK_COOLDOWN_MS = 650;

/**
 * Computes recommended quarter-wave telescopic dipole dimensions and polarization
 * for the currently tuned RF frequency.
 */
export function computeDipoleGuidance(freqHz: number): DipoleGuidance {
  const safeFreqHz = Math.max(100_000, freqHz);
  const freqMhz = safeFreqHz / 1_000_000;
  // Quarter-wave in cm with 0.95 thin-element velocity factor: (29979.2458 / 4) * 0.95 ≈ 7120.1
  const elementCm = 7120.1 / freqMhz;

  let polarization = 'Vertical (typical VHF/UHF)';
  if (freqMhz < 30) {
    polarization = 'Long Wire / Loop (HF)';
  } else if (freqMhz >= 87.5 && freqMhz <= 108) {
    polarization = 'Vertical or 45° Slant (FM Broadcast)';
  } else if (freqMhz >= 137 && freqMhz <= 138) {
    polarization = 'V-Dipole 120° Horizontal (Weather Sat)';
  } else if (freqMhz >= 108 && freqMhz <= 137) {
    polarization = 'Vertical (Airband / ACARS)';
  } else if (freqMhz >= 156 && freqMhz <= 163) {
    polarization = 'Vertical (Marine / AIS)';
  } else if (freqMhz >= 430 && freqMhz <= 440) {
    polarization = 'Vertical (433 ISM / 70cm)';
  } else if (freqMhz >= 860 && freqMhz <= 930) {
    polarization = 'Vertical (868/915 LoRa ISM)';
  } else if (freqMhz >= 1080 && freqMhz <= 1100) {
    polarization = 'Vertical (1090 MHz ADS-B)';
  }

  return {
    freqMhz,
    elementCm,
    totalDipoleCm: elementCm * 2,
    polarization,
  };
}

/**
 * Measures VFO passband peak signal power & out-of-band noise floor directly from FFT bins.
 * Works regardless of whether audio demodulation is playing or paused.
 */
export function measureSpectrumVfo(
  spectrumDb: Float32Array,
  sampleRateHz: number,
  vfoOffsetHz: number,
  bandwidthHz: number,
  sideband: SidebandMode = 'symmetric',
): { signalPowerDb: number; noiseFloorDb: number; snrDb: number } {
  const n = spectrumDb.length;
  if (n === 0 || sampleRateHz <= 0) {
    return { signalPowerDb: -120, noiseFloorDb: -120, snrDb: 0 };
  }

  let lowHz: number;
  let highHz: number;
  if (sideband === 'upper') {
    lowHz = vfoOffsetHz;
    highHz = vfoOffsetHz + bandwidthHz;
  } else if (sideband === 'lower') {
    lowHz = vfoOffsetHz - bandwidthHz;
    highHz = vfoOffsetHz;
  } else {
    lowHz = vfoOffsetHz - bandwidthHz * 0.5;
    highHz = vfoOffsetHz + bandwidthHz * 0.5;
  }

  const hzToBin = (hz: number) =>
    Math.max(0, Math.min(n - 1, Math.round((hz / sampleRateHz + 0.5) * (n - 1))));

  const loBin = hzToBin(lowHz);
  const hiBin = Math.max(loBin, hzToBin(highHz));
  const dcBin = n >> 1;

  // Peak power inside the VFO passband (FFT bins are already smoothed by pipeline fftSmoothing,
  // and AntennaPeakingTracker applies continuous/burst smoothing downstream)
  let peakVal = -200;
  for (let b = loBin; b <= hiBin; b++) {
    const v = spectrumDb[b];
    if (v > peakVal) {
      peakVal = v;
    }
  }
  const signalPowerDb = peakVal > -199 ? peakVal : -120;

  // Estimate ambient noise floor using 25th percentile of strided out-of-band bins (excluding DC spike)
  const stride = Math.max(1, Math.floor(n / 256));
  const bg: number[] = [];
  for (let b = 0; b < n; b += stride) {
    if (b >= loBin - 2 && b <= hiBin + 2) continue;
    if (Math.abs(b - dcBin) <= 2) continue;
    bg.push(spectrumDb[b]);
  }
  // Fallback if passband covers nearly whole FFT
  if (bg.length < 8) {
    for (let b = 0; b < n; b += stride) {
      if (Math.abs(b - dcBin) <= 2) continue;
      bg.push(spectrumDb[b]);
    }
  }

  bg.sort((a, b) => a - b);
  const noiseFloorDb = bg.length > 0 ? bg[Math.floor(bg.length * 0.25)] : -120;
  const snrDb = Math.max(0, signalPowerDb - noiseFloorDb);

  return { signalPowerDb, noiseFloorDb, snrDb };
}

/**
 * Maps a signal delta (in dB relative to baseline) across `±halfSpanDb` exponentially
 * onto musical audio pitch [MIN_TONE_HZ .. MAX_TONE_HZ].
 */
export function mapDeltaDbToToneHz(deltaDb: number, halfSpanDb: number): {
  toneFreqHz: number;
  normalized: number;
} {
  const span = Math.max(4, halfSpanDb);
  const normalized = Math.max(0, Math.min(1, (deltaDb + span) / (2 * span)));
  // Musical logarithmic pitch mapping: equal dB steps = equal musical intervals
  const toneFreqHz = MIN_TONE_HZ * Math.pow(MAX_TONE_HZ / MIN_TONE_HZ, normalized);
  return { toneFreqHz, normalized };
}

/**
 * Stateful antenna peaking tracker supporting continuous smoothing and burst peak-hold,
 * sticky peak memory, baseline calibration, and debounced "New Best Peak" chime events.
 */
export class AntennaPeakingTracker {
  private smoothedDb = 0;
  private hasSample = false;
  private baselineDb = 0;
  private peakDb = -Infinity;
  private lastPeakChimeMs = 0;
  private lastSampleMs = 0;

  // Burst-hold ring buffer of recent raw samples over the last 2 seconds
  private burstSamples: { ts: number; val: number }[] = [];

  reset(initialBaselineDb?: number): void {
    this.hasSample = false;
    this.smoothedDb = initialBaselineDb ?? 0;
    this.baselineDb = initialBaselineDb ?? 0;
    this.peakDb = -Infinity;
    this.lastPeakChimeMs = 0;
    this.lastSampleMs = 0;
    this.burstSamples = [];
  }

  setBaselineToCurrent(): void {
    if (this.hasSample) {
      this.baselineDb = this.smoothedDb;
    }
  }

  resetPeak(): void {
    if (this.hasSample) {
      this.peakDb = this.smoothedDb;
      this.lastPeakChimeMs = performance.now();
    } else {
      this.peakDb = -Infinity;
    }
  }

  get currentBaselineDb(): number {
    return this.baselineDb;
  }

  update(options: {
    signalPowerDb: number;
    noiseFloorDb: number;
    snrDb: number;
    metric: TunerMetricMode;
    response: TunerResponseMode;
    halfSpanDb: number;
    nowMs?: number;
  }): AntennaMeasurement {
    const {
      signalPowerDb,
      noiseFloorDb,
      snrDb,
      metric,
      response,
      halfSpanDb,
      nowMs = performance.now(),
    } = options;

    const activeValueDb = metric === 'snr' ? snrDb : signalPowerDb;

    if (!this.hasSample) {
      this.hasSample = true;
      this.smoothedDb = activeValueDb;
      this.baselineDb = activeValueDb;
      this.peakDb = activeValueDb;
      this.lastSampleMs = nowMs;
      this.lastPeakChimeMs = nowMs;
      this.burstSamples = [{ ts: nowMs, val: activeValueDb }];
    } else {
      const dtSec = Math.max(0.005, Math.min(0.5, (nowMs - this.lastSampleMs) / 1000));
      this.lastSampleMs = nowMs;

      if (response === 'burst') {
        // Keep a 2-second sliding peak window so intermittent ADS-B/ACARS/ISM bursts hold steady
        this.burstSamples.push({ ts: nowMs, val: activeValueDb });
        const cutoff = nowMs - BURST_HOLD_MS;
        while (this.burstSamples.length > 1 && this.burstSamples[0].ts < cutoff) {
          this.burstSamples.shift();
        }
        let windowMax = -Infinity;
        for (let i = 0; i < this.burstSamples.length; i++) {
          if (this.burstSamples[i].val > windowMax) {
            windowMax = this.burstSamples[i].val;
          }
        }
        // Fast attack to new burst peak, gentle release when burst window decays
        const alpha = windowMax > this.smoothedDb ? 0.55 : Math.min(1, dtSec * 3.0);
        this.smoothedDb += alpha * (windowMax - this.smoothedDb);
      } else {
        const tauSec = response === 'fast' ? 0.11 : 0.3;
        const alpha = 1 - Math.exp(-dtSec / tauSec);
        this.smoothedDb += alpha * (activeValueDb - this.smoothedDb);
      }
    }

    let isNewPeak = false;
    if (this.smoothedDb > this.peakDb) {
      const improvement = this.smoothedDb - this.peakDb;
      this.peakDb = this.smoothedDb;
      if (
        improvement >= NEW_PEAK_MIN_STEP_DB &&
        nowMs - this.lastPeakChimeMs >= NEW_PEAK_COOLDOWN_MS
      ) {
        isNewPeak = true;
        this.lastPeakChimeMs = nowMs;
      }
    }

    const deltaFromBaselineDb = this.smoothedDb - this.baselineDb;
    const deltaFromPeakDb = this.smoothedDb - this.peakDb;
    const { toneFreqHz, normalized: gaugeNormalized } = mapDeltaDbToToneHz(
      deltaFromBaselineDb,
      halfSpanDb,
    );
    const { normalized: peakNormalized } = mapDeltaDbToToneHz(
      this.peakDb - this.baselineDb,
      halfSpanDb,
    );

    return {
      signalPowerDb,
      noiseFloorDb,
      snrDb,
      activeValueDb,
      smoothedDb: this.smoothedDb,
      peakDb: this.peakDb,
      deltaFromBaselineDb,
      deltaFromPeakDb,
      isNewPeak,
      toneFreqHz,
      gaugeNormalized,
      peakNormalized,
    };
  }
}
