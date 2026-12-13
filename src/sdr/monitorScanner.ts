import type { MonitorChannel, MonitorConfig } from '../types/sdr';

export interface MonitorChannelReading {
  channelId: string;
  inSpan: boolean;
  powerDb: number | null;
  aboveThreshold: boolean;
}

export interface MonitorEvaluation {
  readings: Record<string, MonitorChannelReading>;
  activeChannelId: string | null;
  jumpToChannel: MonitorChannel | null;
}

const HYSTERESIS_DB = 2.5;
const ATTACK_DEBOUNCE_FRAMES = 2;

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
 * Multi-channel wideband auto-monitor & conversation follower.
 *
 * Simultaneously inspects all in-span monitor channels on every FFT frame:
 *  - Uses 2-frame attack debounce to ignore single-frame impulse spikes.
 *  - Holds the currently active channel while it stays above (threshold - hysteresis).
 *  - When the active channel drops (speaker unkeys), immediately jumps to any other
 *    monitored channel currently above threshold so back-and-forth replies aren't clipped.
 *  - If all channels are quiet, holds the active lock label for `hangTimeMs` before returning to scan.
 */
export class MonitorScannerEngine {
  private activeChannelId: string | null = null;
  private lastActiveTxMs = 0;
  private attackCounts = new Map<string, number>();

  reset(): void {
    this.activeChannelId = null;
    this.lastActiveTxMs = 0;
    this.attackCounts.clear();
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
  ): MonitorEvaluation {
    const readings: Record<string, MonitorChannelReading> = {};
    const threshold = config.thresholdDb;
    const releaseThreshold = threshold - HYSTERESIS_DB;

    // 1. Measure live power for every channel (even when auto-jump is off, for live meters)
    for (const ch of channels) {
      const powerDb = measureChannelPowerDb(
        bins,
        centerFreqHz,
        sampleRateHz,
        ch.freqHz,
        ch.bandwidthHz,
      );
      const inSpan = powerDb !== null;
      const isCurrent = ch.id === this.activeChannelId;
      const effThresh = isCurrent ? releaseThreshold : threshold;
      const aboveThreshold = inSpan && powerDb >= effThresh;

      readings[ch.id] = {
        channelId: ch.id,
        inSpan,
        powerDb,
        aboveThreshold,
      };

      if (ch.enabled && aboveThreshold) {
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

    if (!config.enabled) {
      this.activeChannelId = null;
      return { readings, activeChannelId: null, jumpToChannel: null };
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
      // Speaker is still transmitting — stay locked on them!
      this.lastActiveTxMs = nowMs;
      return {
        readings,
        activeChannelId: activeChannel.id,
        jumpToChannel: null,
      };
    }

    // 3. Active channel is either none OR has just unkeyed.
    // Look for the strongest enabled channel that has passed attack debounce.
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
      };
    }

    // 4. Nobody is currently transmitting — respect hang time before releasing active badge
    if (activeChannel && nowMs - this.lastActiveTxMs <= config.hangTimeMs) {
      return {
        readings,
        activeChannelId: activeChannel.id,
        jumpToChannel: null,
      };
    }

    this.activeChannelId = null;
    return {
      readings,
      activeChannelId: null,
      jumpToChannel: null,
    };
  }
}
