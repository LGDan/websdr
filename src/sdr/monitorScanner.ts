import type { MonitorChannel, MonitorConfig } from '../types/sdr';

export interface MonitorChannelReading {
  channelId: string;
  inSpan: boolean;
  powerDb: number | null;
  aboveThreshold: boolean;
}

export interface MonitorPeakReading {
  freqHz: number;
  powerDb: number;
}

export interface MonitorPeakScanContext {
  /** Normalized visible spectrum start [0..1] (0 = center - fs/2, 1 = center + fs/2). */
  viewStartNorm: number;
  /** Normalized visible spectrum end [0..1]. */
  viewEndNorm: number;
  /** Current VFO demodulator filter bandwidth in Hz (used to group bins belonging to one signal). */
  vfoBandwidthHz: number;
}

export interface MonitorEvaluation {
  readings: Record<string, MonitorChannelReading>;
  activeChannelId: string | null;
  jumpToChannel: MonitorChannel | null;
  /** Non-null in 'peak' mode when the scanner wants to jump VFO to a newly acquired peak frequency. */
  jumpToFreqHz: number | null;
  /** Currently locked peak in 'peak' mode (null when idle/scanning). */
  activePeak: MonitorPeakReading | null;
  /** Highest peak currently visible across the zoomed/panned spectrum in 'peak' mode. */
  strongestVisiblePeak: MonitorPeakReading | null;
}

const HYSTERESIS_DB = 2.5;
const ATTACK_DEBOUNCE_FRAMES = 2;
const PEAK_PREEMPT_MARGIN_DB = 4.0;
const PEAK_PREEMPT_FRAMES = 3;
const DC_EXCLUDE_HALF_HZ = 3_000;

/**
 * Computes normalized visible span [viewStartNorm, viewEndNorm] matching SpectrumWaterfall zoom/pan.
 */
export function computeVisibleSpanNorm(
  zoom: number,
  panNormalized: number,
): { viewStartNorm: number; viewEndNorm: number } {
  const z = Math.max(1, zoom);
  const viewSpan = 1 / z;
  const maxPan = Math.max(0, 0.5 - viewSpan * 0.5);
  const pan = Math.max(-maxPan, Math.min(maxPan, panNormalized));
  const viewStartNorm = 0.5 + pan - viewSpan * 0.5;
  return {
    viewStartNorm: Math.max(0, viewStartNorm),
    viewEndNorm: Math.min(1, viewStartNorm + viewSpan),
  };
}

/**
 * Measures the peak power (dBFS) within a channel's passband from an FFT-shifted spectrum.
 * Returns null if the channel falls outside the currently captured RF span.
 */
export function measureChannelPowerDb(
  bins: Float32Array,
  centerFreqHz: number,
  sampleRateHz: number,
  freqHz: number,
  bandwidthHz: number,
): number | null {
  const n = bins.length;
  if (n === 0 || sampleRateHz <= 0) return null;

  const offsetHz = freqHz - centerFreqHz;
  const halfSpan = sampleRateHz * 0.48;
  if (Math.abs(offsetHz) > halfSpan) {
    return null;
  }

  const centerBin = (offsetHz / sampleRateHz + 0.5) * (n - 1);
  // Span at least ±1 bin (3 bins total) so narrow AM carriers between bins are always captured
  const halfBins = Math.max(1, Math.round(((bandwidthHz * 0.5) / sampleRateHz) * n));
  const startBin = Math.max(0, Math.floor(centerBin - halfBins));
  const endBin = Math.min(n - 1, Math.ceil(centerBin + halfBins));

  let peak = -Infinity;
  for (let i = startBin; i <= endBin; i++) {
    if (bins[i] > peak) {
      peak = bins[i];
    }
  }
  return Number.isFinite(peak) ? peak : null;
}

/**
 * Scans the currently visible spectrum range and finds the single highest peak (with
 * sub-bin parabolic frequency interpolation), respecting optional DC exclusion and lockout list.
 */
export function findHighestVisiblePeak(
  bins: Float32Array,
  centerFreqHz: number,
  sampleRateHz: number,
  options: {
    viewStartNorm?: number;
    viewEndNorm?: number;
    excludeDc?: boolean;
    ignoredFreqsHz?: readonly number[];
    ignoreHalfWidthHz?: number;
  } = {},
): MonitorPeakReading | null {
  const n = bins.length;
  if (n < 4 || sampleRateHz <= 0) return null;

  // Clamp visible range within usable ±48% RF span (avoids decimation skirt edges)
  const vStart = Math.max(0.02, Math.min(0.98, options.viewStartNorm ?? 0.02));
  const vEnd = Math.max(vStart, Math.min(0.98, options.viewEndNorm ?? 0.98));
  const startBin = Math.max(1, Math.floor(vStart * (n - 1)));
  const endBin = Math.min(n - 2, Math.ceil(vEnd * (n - 1)));
  if (startBin > endBin) return null;

  const excludeDc = options.excludeDc !== false;
  const ignored = options.ignoredFreqsHz ?? [];
  const ignoreRadius = Math.max(4_000, options.ignoreHalfWidthHz ?? 8_000);

  let bestBin = -1;
  let bestDb = -Infinity;

  for (let i = startBin; i <= endBin; i++) {
    const db = bins[i];
    if (db <= bestDb) continue;

    const offsetHz = (i / (n - 1) - 0.5) * sampleRateHz;
    if (excludeDc && Math.abs(offsetHz) <= DC_EXCLUDE_HALF_HZ) continue;

    const freqHz = centerFreqHz + offsetHz;
    if (ignored.length > 0) {
      let skipped = false;
      for (let j = 0; j < ignored.length; j++) {
        if (Math.abs(freqHz - ignored[j]) <= ignoreRadius) {
          skipped = true;
          break;
        }
      }
      if (skipped) continue;
    }

    bestDb = db;
    bestBin = i;
  }

  if (bestBin < 0 || !Number.isFinite(bestDb)) return null;

  // 3-point parabolic peak interpolation for sub-bin accuracy
  let interpBin = bestBin;
  const yL = bins[bestBin - 1];
  const yC = bins[bestBin];
  const yR = bins[bestBin + 1];
  const denom = yL - 2 * yC + yR;
  if (Number.isFinite(denom) && Math.abs(denom) > 1e-6) {
    const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
    interpBin = bestBin + delta;
  }

  const rawFreqHz = centerFreqHz + (interpBin / (n - 1) - 0.5) * sampleRateHz;
  // Round to nearest 100 Hz so displays & VFO remain crisp
  const freqHz = Math.round(rawFreqHz / 100) * 100;
  return { freqHz, powerDb: bestDb };
}

/**
 * Multi-channel wideband auto-monitor & full-spectrum Visible Peak Hunter.
 *
 * Supports two modes:
 *  1. 'channels' (Pinned Channels): monitors all user-pinned frequencies simultaneously,
 *     holding the active speaker until unkey and immediately jumping to replies.
 *  2. 'peak' (Visible Peak): scans the entire visible (zoomed/panned) spectrum and
 *     automatically tunes to the highest peak above `thresholdDb`, with hysteresis,
 *     attack debounce, DC spike rejection, temporary lockouts, and stronger-peak preemption.
 */
export class MonitorScannerEngine {
  private activeChannelId: string | null = null;
  private lastActiveTxMs = 0;
  private attackCounts = new Map<string, number>();

  // Visible Peak Hunt mode state
  private lockedPeak: MonitorPeakReading | null = null;
  private lastPeakTxMs = 0;
  private pendingPeakFreqHz: number | null = null;
  private pendingPeakFrames = 0;
  private preemptPeakFreqHz: number | null = null;
  private preemptPeakFrames = 0;

  reset(): void {
    this.activeChannelId = null;
    this.lastActiveTxMs = 0;
    this.attackCounts.clear();
    this.resetPeakState();
  }

  private resetPeakState(): void {
    this.lockedPeak = null;
    this.lastPeakTxMs = 0;
    this.pendingPeakFreqHz = null;
    this.pendingPeakFrames = 0;
    this.preemptPeakFreqHz = null;
    this.preemptPeakFrames = 0;
  }

  getActiveChannelId(): string | null {
    return this.activeChannelId;
  }

  evaluate(
    bins: Float32Array,
    centerFreqHz: number,
    sampleRateHz: number,
    nowMs: number,
    channels: readonly MonitorChannel[],
    config: MonitorConfig,
    peakContext?: MonitorPeakScanContext,
  ): MonitorEvaluation {
    const mode = config.mode ?? 'channels';

    // Always keep pinned-channel live meters updated when channels exist
    const readings: Record<string, MonitorChannelReading> = {};
    const threshold = config.thresholdDb;
    const releaseThreshold = threshold - HYSTERESIS_DB;

    for (const ch of channels) {
      const powerDb = measureChannelPowerDb(
        bins,
        centerFreqHz,
        sampleRateHz,
        ch.freqHz,
        ch.bandwidthHz,
      );
      const inSpan = powerDb !== null;
      const isCurrent = mode === 'channels' && ch.id === this.activeChannelId;
      const effThresh = isCurrent ? releaseThreshold : threshold;
      const aboveThreshold = inSpan && powerDb >= effThresh;

      readings[ch.id] = {
        channelId: ch.id,
        inSpan,
        powerDb,
        aboveThreshold,
      };

      if (mode === 'channels' && ch.enabled && aboveThreshold) {
        this.attackCounts.set(ch.id, (this.attackCounts.get(ch.id) ?? 0) + 1);
      } else {
        this.attackCounts.set(ch.id, 0);
      }
    }

    // Prune deleted channels from debounce map
    if (this.attackCounts.size > channels.length) {
      const validIds = new Set(channels.map((c) => c.id));
      for (const id of this.attackCounts.keys()) {
        if (!validIds.has(id)) this.attackCounts.delete(id);
      }
    }

    if (mode === 'peak') {
      this.activeChannelId = null;
      return this.evaluateVisiblePeak(
        bins,
        centerFreqHz,
        sampleRateHz,
        nowMs,
        config,
        readings,
        peakContext,
      );
    }

    // Switching back to channels mode clears peak state
    this.resetPeakState();

    if (!config.enabled) {
      this.activeChannelId = null;
      return {
        readings,
        activeChannelId: null,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: null,
        strongestVisiblePeak: null,
      };
    }

    // 2. Check if currently active channel is still valid & transmitting
    const activeChannel = this.activeChannelId
      ? channels.find((c) => c.id === this.activeChannelId && c.enabled) ?? null
      : null;

    if (!activeChannel) {
      this.activeChannelId = null;
    }

    const activeReading = activeChannel ? readings[activeChannel.id] : null;
    const activeStillTx = Boolean(activeReading && activeReading.aboveThreshold);

    if (activeChannel && activeStillTx) {
      this.lastActiveTxMs = nowMs;
      return {
        readings,
        activeChannelId: activeChannel.id,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: null,
        strongestVisiblePeak: null,
      };
    }

    // 3. Active channel is either none OR has just unkeyed.
    let bestCandidate: MonitorChannel | null = null;
    let bestPower = -Infinity;

    for (const ch of channels) {
      if (!ch.enabled) continue;
      const r = readings[ch.id];
      if (!r || !r.inSpan || r.powerDb === null || !r.aboveThreshold) continue;
      const frames = this.attackCounts.get(ch.id) ?? 0;
      if (frames < ATTACK_DEBOUNCE_FRAMES) continue;

      if (r.powerDb > bestPower) {
        bestPower = r.powerDb;
        bestCandidate = ch;
      }
    }

    if (bestCandidate) {
      const isNewJump = bestCandidate.id !== this.activeChannelId;
      this.activeChannelId = bestCandidate.id;
      this.lastActiveTxMs = nowMs;
      return {
        readings,
        activeChannelId: bestCandidate.id,
        jumpToChannel: isNewJump ? bestCandidate : null,
        jumpToFreqHz: null,
        activePeak: null,
        strongestVisiblePeak: null,
      };
    }

    // 4. Nobody is currently transmitting — respect hang time before releasing active badge
    if (activeChannel && nowMs - this.lastActiveTxMs <= config.hangTimeMs) {
      return {
        readings,
        activeChannelId: activeChannel.id,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: null,
        strongestVisiblePeak: null,
      };
    }

    this.activeChannelId = null;
    return {
      readings,
      activeChannelId: null,
      jumpToChannel: null,
      jumpToFreqHz: null,
      activePeak: null,
      strongestVisiblePeak: null,
    };
  }

  private evaluateVisiblePeak(
    bins: Float32Array,
    centerFreqHz: number,
    sampleRateHz: number,
    nowMs: number,
    config: MonitorConfig,
    readings: Record<string, MonitorChannelReading>,
    peakContext?: MonitorPeakScanContext,
  ): MonitorEvaluation {
    const viewStartNorm = peakContext?.viewStartNorm ?? 0.02;
    const viewEndNorm = peakContext?.viewEndNorm ?? 0.98;
    const vfoBwHz = Math.max(6_000, peakContext?.vfoBandwidthHz ?? 12_500);
    const sameSignalRadiusHz = Math.max(8_000, vfoBwHz * 0.85);
    const ignoreRadiusHz = Math.max(8_000, vfoBwHz * 0.6);
    const ignored = config.peakIgnoredFreqsHz ?? [];

    const strongest = findHighestVisiblePeak(bins, centerFreqHz, sampleRateHz, {
      viewStartNorm,
      viewEndNorm,
      excludeDc: config.peakExcludeDc !== false,
      ignoredFreqsHz: ignored,
      ignoreHalfWidthHz: ignoreRadiusHz,
    });

    if (!config.enabled) {
      this.resetPeakState();
      return {
        readings,
        activeChannelId: null,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: null,
        strongestVisiblePeak: strongest,
      };
    }

    const threshold = config.thresholdDb;
    const releaseThreshold = threshold - HYSTERESIS_DB;

    // 1. Validate currently locked peak (must remain in visible span, un-ignored, and above release threshold)
    const visMinHz = centerFreqHz + (viewStartNorm - 0.5) * sampleRateHz;
    const visMaxHz = centerFreqHz + (viewEndNorm - 0.5) * sampleRateHz;

    if (this.lockedPeak) {
      const f = this.lockedPeak.freqHz;
      const inVisible = f >= visMinHz && f <= visMaxHz;
      const isIgnored = ignored.some((ig) => Math.abs(f - ig) <= ignoreRadiusHz);
      if (!inVisible || isIgnored) {
        this.lockedPeak = null;
      }
    }

    let lockedPowerDb: number | null = null;
    if (this.lockedPeak) {
      lockedPowerDb = measureChannelPowerDb(
        bins,
        centerFreqHz,
        sampleRateHz,
        this.lockedPeak.freqHz,
        Math.max(8_000, vfoBwHz),
      );
    }

    const lockedStillActive =
      this.lockedPeak !== null && lockedPowerDb !== null && lockedPowerDb >= releaseThreshold;

    if (this.lockedPeak && lockedStillActive && lockedPowerDb !== null) {
      this.lockedPeak = { freqHz: this.lockedPeak.freqHz, powerDb: lockedPowerDb };
      this.lastPeakTxMs = nowMs;
      this.pendingPeakFreqHz = null;
      this.pendingPeakFrames = 0;

      // Check if a distinct peak elsewhere in the visible spectrum is decisively stronger (+4 dB for 3 frames)
      if (
        strongest &&
        strongest.powerDb >= threshold &&
        Math.abs(strongest.freqHz - this.lockedPeak.freqHz) > sameSignalRadiusHz &&
        strongest.powerDb >= lockedPowerDb + PEAK_PREEMPT_MARGIN_DB
      ) {
        if (
          this.preemptPeakFreqHz !== null &&
          Math.abs(strongest.freqHz - this.preemptPeakFreqHz) <= sameSignalRadiusHz
        ) {
          this.preemptPeakFrames++;
        } else {
          this.preemptPeakFreqHz = strongest.freqHz;
          this.preemptPeakFrames = 1;
        }

        if (this.preemptPeakFrames >= PEAK_PREEMPT_FRAMES) {
          this.lockedPeak = { ...strongest };
          this.lastPeakTxMs = nowMs;
          this.preemptPeakFreqHz = null;
          this.preemptPeakFrames = 0;
          return {
            readings,
            activeChannelId: null,
            jumpToChannel: null,
            jumpToFreqHz: strongest.freqHz,
            activePeak: this.lockedPeak,
            strongestVisiblePeak: strongest,
          };
        }
      } else {
        this.preemptPeakFreqHz = null;
        this.preemptPeakFrames = 0;
      }

      return {
        readings,
        activeChannelId: null,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: this.lockedPeak,
        strongestVisiblePeak: strongest,
      };
    }

    // 2. Currently unlocked OR previous peak just dropped below release threshold:
    //    acquire highest visible peak above threshold after 2-frame debounce
    this.preemptPeakFreqHz = null;
    this.preemptPeakFrames = 0;

    if (strongest && strongest.powerDb >= threshold) {
      if (
        this.pendingPeakFreqHz !== null &&
        Math.abs(strongest.freqHz - this.pendingPeakFreqHz) <= sameSignalRadiusHz
      ) {
        this.pendingPeakFrames++;
      } else {
        this.pendingPeakFreqHz = strongest.freqHz;
        this.pendingPeakFrames = 1;
      }

      if (this.pendingPeakFrames >= ATTACK_DEBOUNCE_FRAMES) {
        const isDistinct =
          !this.lockedPeak || Math.abs(strongest.freqHz - this.lockedPeak.freqHz) > sameSignalRadiusHz;
        this.lockedPeak = { ...strongest };
        this.lastPeakTxMs = nowMs;
        this.pendingPeakFreqHz = null;
        this.pendingPeakFrames = 0;
        return {
          readings,
          activeChannelId: null,
          jumpToChannel: null,
          jumpToFreqHz: isDistinct ? strongest.freqHz : null,
          activePeak: this.lockedPeak,
          strongestVisiblePeak: strongest,
        };
      }
    } else {
      this.pendingPeakFreqHz = null;
      this.pendingPeakFrames = 0;
    }

    // 3. Nothing above threshold right now — respect hang time before releasing lock label
    if (this.lockedPeak && nowMs - this.lastPeakTxMs <= config.hangTimeMs) {
      return {
        readings,
        activeChannelId: null,
        jumpToChannel: null,
        jumpToFreqHz: null,
        activePeak: {
          freqHz: this.lockedPeak.freqHz,
          powerDb: lockedPowerDb ?? this.lockedPeak.powerDb,
        },
        strongestVisiblePeak: strongest,
      };
    }

    this.lockedPeak = null;
    return {
      readings,
      activeChannelId: null,
      jumpToChannel: null,
      jumpToFreqHz: null,
      activePeak: null,
      strongestVisiblePeak: strongest,
    };
  }
}
