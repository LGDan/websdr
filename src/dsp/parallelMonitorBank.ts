/**
 * Option B — Parallel Multi-Channel Decoder Tap Bank for Pinned Monitor Channels.
 *
 * When enabled in Auto-Monitor (Pinned Channels mode), allocates an independent persistent
 * NCO + ChannelDecimator + active VFO protocol decoder chain for each enabled in-span pinned
 * channel (up to MAX_PARALLEL_TAPS = 6).
 *
 * Key design properties:
 *   - Lazy per-protocol instantiation: only allocates decimators/PHYs for decoders that are
 *     currently enabled (e.g., 4 pinned channels with DMR enabled = 4 DMR taps, not 36).
 *   - Persistent across VFO audio jumps: moving the Main VFO between channels for audio
 *     listening never resets or interrupts parallel digital decoding.
 *   - Deduplicated with Main VFO: exposes `hasTapNear(freqHz)` so DspPipeline avoids running
 *     the same decoder twice when the Main VFO happens to sit on a parallel-monitored channel.
 */

import { AprsPhyScanner } from '../decoders/aprs/aprsPhy';
import { IqBurstDetector } from '../decoders/burstDetector';
import { DmrPhyScanner } from '../decoders/dmr/dmrPhy';
import { GeoLegatoPhyScanner } from '../decoders/geo/geoPhy';
import { IsmOokSlicer } from '../decoders/ism/ismPhy';
import { Mpt1327PhyScanner } from '../decoders/mpt1327/mpt1327Phy';
import { PagerPhyScanner } from '../decoders/pager/pagerPhy';
import { TetraPhyScanner } from '../decoders/tetra/tetraPhy';
import { TpmsPhyScanner } from '../decoders/tpms/tpmsPhy';
import type {
  AprsRawFrame,
  DmrRawBurst,
  GeoRawFrame,
  IqBurstCapture,
  IsmPulseBurst,
  Mpt1327RawFrame,
  PagerRawEvent,
  TetraRawBurst,
  TpmsRawBurst,
} from '../decoders/types';
import type { MonitorChannel } from '../types/sdr';
import { ChannelDecimator } from './decimator';
import { ComplexNco } from './nco';

export const MAX_PARALLEL_MONITOR_TAPS = 6;

export interface ParallelDecoderFlags {
  loraEnabled: boolean;
  loraBandwidthHz: number;
  loraBurstThresholdDb: number;
  ismEnabled: boolean;
  ismBandwidthHz: number;
  ismThresholdDb: number;
  tpmsEnabled: boolean;
  geoEnabled: boolean;
  aprsEnabled: boolean;
  dmrEnabled: boolean;
  tetraEnabled: boolean;
  mpt1327Enabled: boolean;
  pagerEnabled: boolean;
  pagerPocsagEnabled: boolean;
  pagerFlexEnabled: boolean;
}

export interface ParallelDecodeAccumulator {
  burstCapture: IqBurstCapture | null;
  ismBursts: IsmPulseBurst[];
  tpmsBursts: TpmsRawBurst[];
  geoFrames: GeoRawFrame[];
  aprsFrames: AprsRawFrame[];
  dmrBursts: DmrRawBurst[];
  tetraBursts: TetraRawBurst[];
  mpt1327Frames: Mpt1327RawFrame[];
  pagerEvents: PagerRawEvent[];
}

interface TapSlot {
  channelId: string;
  freqHz: number;
  offsetHz: number;
  lora?: { nco: ComplexNco; decimator: ChannelDecimator; detector: IqBurstDetector };
  ism?: { nco: ComplexNco; decimator: ChannelDecimator; slicer: IsmOokSlicer };
  tpms?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: TpmsPhyScanner };
  geo?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: GeoLegatoPhyScanner };
  aprs?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: AprsPhyScanner };
  dmr?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: DmrPhyScanner };
  tetra?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: TetraPhyScanner };
  mpt1327?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: Mpt1327PhyScanner };
  pager?: { nco: ComplexNco; decimator: ChannelDecimator; scanner: PagerPhyScanner };
}

export class ParallelMonitorTapBank {
  private centerFreqHz = 0;
  private sampleRateHz = 0;
  private taps = new Map<string, TapSlot>();
  private orderedTaps: TapSlot[] = [];
  private flags: ParallelDecoderFlags = {
    loraEnabled: false,
    loraBandwidthHz: 125_000,
    loraBurstThresholdDb: 8,
    ismEnabled: false,
    ismBandwidthHz: 120_000,
    ismThresholdDb: 9,
    tpmsEnabled: false,
    geoEnabled: false,
    aprsEnabled: false,
    dmrEnabled: false,
    tetraEnabled: false,
    mpt1327Enabled: false,
    pagerEnabled: false,
    pagerPocsagEnabled: true,
    pagerFlexEnabled: true,
  };

  // Shared scratch buffers across all parallel taps (zero per-chunk allocations)
  private shiftedIq = new Float32Array(0);
  private basebandIq = new Float32Array(0);

  public reset(): void {
    this.taps.clear();
    this.orderedTaps = [];
  }

  public getActiveChannelIds(): string[] {
    return this.orderedTaps.map((t) => t.channelId);
  }

  public get activeCount(): number {
    return this.orderedTaps.length;
  }

  /** Returns true if an active parallel tap already owns `freqHz` (within ±radiusHz). */
  public hasTapNear(freqHz: number, radiusHz = 6_000): boolean {
    for (let i = 0; i < this.orderedTaps.length; i++) {
      if (Math.abs(this.orderedTaps[i].freqHz - freqHz) <= radiusHz) return true;
    }
    return false;
  }

  private anyFlagEnabled(f: ParallelDecoderFlags): boolean {
    return (
      f.loraEnabled ||
      f.ismEnabled ||
      f.tpmsEnabled ||
      f.geoEnabled ||
      f.aprsEnabled ||
      f.dmrEnabled ||
      f.tetraEnabled ||
      f.mpt1327Enabled ||
      f.pagerEnabled
    );
  }

  public configure(
    enabled: boolean,
    centerFreqHz: number,
    sampleRateHz: number,
    channels: readonly MonitorChannel[],
    flags: ParallelDecoderFlags,
  ): void {
    this.flags = { ...flags };

    if (!enabled || sampleRateHz <= 0 || !this.anyFlagEnabled(flags)) {
      if (this.taps.size > 0) this.reset();
      this.centerFreqHz = centerFreqHz;
      this.sampleRateHz = sampleRateHz;
      return;
    }

    const rfChanged =
      Math.abs(centerFreqHz - this.centerFreqHz) >= 1 ||
      Math.abs(sampleRateHz - this.sampleRateHz) >= 1;
    if (rfChanged) {
      this.taps.clear();
      this.centerFreqHz = centerFreqHz;
      this.sampleRateHz = sampleRateHz;
    }

    const maxOffset = sampleRateHz * 0.46;
    const nextMap = new Map<string, TapSlot>();
    const nextOrder: TapSlot[] = [];

    for (const ch of channels) {
      if (!ch.enabled) continue;
      if (nextOrder.length >= MAX_PARALLEL_MONITOR_TAPS) break;
      const offsetHz = ch.freqHz - centerFreqHz;
      if (Math.abs(offsetHz) > maxOffset) continue;

      // Avoid duplicating two pinned channels tuned to virtually the same frequency
      if (nextOrder.some((existing) => Math.abs(existing.freqHz - ch.freqHz) < 2_000)) {
        continue;
      }

      const prev = this.taps.get(ch.id);
      const tap: TapSlot =
        prev && Math.abs(prev.freqHz - ch.freqHz) < 1
          ? prev
          : {
              channelId: ch.id,
              freqHz: ch.freqHz,
              offsetHz,
            };
      tap.offsetHz = offsetHz;
      this.syncTapDecoders(tap, sampleRateHz, flags);
      nextMap.set(ch.id, tap);
      nextOrder.push(tap);
    }

    this.taps = nextMap;
    this.orderedTaps = nextOrder;
  }

  private syncTapDecoders(tap: TapSlot, fs: number, f: ParallelDecoderFlags): void {
    // LoRa
    if (f.loraEnabled) {
      if (!tap.lora) {
        tap.lora = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, f.loraBandwidthHz * 2, f.loraBandwidthHz * 1.15),
          detector: new IqBurstDetector(),
        };
      }
      tap.lora.nco.configure(tap.offsetHz, fs);
      const rate = tap.lora.decimator.configure(fs, f.loraBandwidthHz * 2, f.loraBandwidthHz * 1.15);
      tap.lora.detector.configure(true, rate, f.loraBandwidthHz, f.loraBurstThresholdDb);
    } else {
      tap.lora = undefined;
    }

    // ISM OOK
    if (f.ismEnabled) {
      const bw = Math.max(10_000, Math.min(200_000, f.ismBandwidthHz));
      if (!tap.ism) {
        tap.ism = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 256_000, bw),
          slicer: new IsmOokSlicer(),
        };
      }
      tap.ism.nco.configure(tap.offsetHz, fs);
      const rate = tap.ism.decimator.configure(fs, 256_000, bw);
      tap.ism.slicer.configure(true, rate, f.ismThresholdDb);
    } else {
      tap.ism = undefined;
    }

    // TPMS
    if (f.tpmsEnabled) {
      if (!tap.tpms) {
        tap.tpms = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 256_000, 140_000),
          scanner: new TpmsPhyScanner(),
        };
      }
      tap.tpms.nco.configure(tap.offsetHz, fs);
      const rate = tap.tpms.decimator.configure(fs, 256_000, 140_000);
      tap.tpms.scanner.configure(rate);
    } else {
      tap.tpms = undefined;
    }

    // GEO Legato / Minim+ 868 MHz
    if (f.geoEnabled) {
      if (!tap.geo) {
        tap.geo = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 512_000, 240_000),
          scanner: new GeoLegatoPhyScanner(),
        };
      }
      tap.geo.nco.configure(tap.offsetHz, fs);
      const rate = tap.geo.decimator.configure(fs, 512_000, 240_000);
      tap.geo.scanner.configure(rate);
    } else {
      tap.geo = undefined;
    }

    // APRS
    if (f.aprsEnabled) {
      if (!tap.aprs) {
        tap.aprs = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 32_000, 12_500),
          scanner: new AprsPhyScanner(),
        };
      }
      tap.aprs.nco.configure(tap.offsetHz, fs);
      const rate = tap.aprs.decimator.configure(fs, 32_000, 12_500);
      tap.aprs.scanner.configure(rate);
    } else {
      tap.aprs = undefined;
    }

    // DMR
    if (f.dmrEnabled) {
      if (!tap.dmr) {
        tap.dmr = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 48_000, 12_500),
          scanner: new DmrPhyScanner(),
        };
      }
      tap.dmr.nco.configure(tap.offsetHz, fs);
      const rate = tap.dmr.decimator.configure(fs, 48_000, 12_500);
      tap.dmr.scanner.configure(rate);
    } else {
      tap.dmr = undefined;
    }

    // TETRA
    if (f.tetraEnabled) {
      if (!tap.tetra) {
        tap.tetra = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 72_000, 26_000),
          scanner: new TetraPhyScanner(),
        };
      }
      tap.tetra.nco.configure(tap.offsetHz, fs);
      const rate = tap.tetra.decimator.configure(fs, 72_000, 26_000);
      tap.tetra.scanner.configure(rate);
    } else {
      tap.tetra = undefined;
    }

    // MPT-1327
    if (f.mpt1327Enabled) {
      if (!tap.mpt1327) {
        tap.mpt1327 = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 32_000, 12_500),
          scanner: new Mpt1327PhyScanner(),
        };
      }
      tap.mpt1327.nco.configure(tap.offsetHz, fs);
      const rate = tap.mpt1327.decimator.configure(fs, 32_000, 12_500);
      tap.mpt1327.scanner.configure(rate);
    } else {
      tap.mpt1327 = undefined;
    }

    // Pager (POCSAG + FLEX)
    if (f.pagerEnabled) {
      if (!tap.pager) {
        tap.pager = {
          nco: new ComplexNco(),
          decimator: new ChannelDecimator(fs, 32_000, 16_000),
          scanner: new PagerPhyScanner(),
        };
      }
      tap.pager.nco.configure(tap.offsetHz, fs);
      const rate = tap.pager.decimator.configure(fs, 32_000, 16_000);
      tap.pager.scanner.configure(rate, f.pagerPocsagEnabled, f.pagerFlexEnabled);
    } else {
      tap.pager = undefined;
    }
  }

  /** Processes one wideband F32 IQ chunk simultaneously across all active parallel pinned taps. */
  public processF32Iq(
    f32: Float32Array,
    numComplex: number,
    acc: ParallelDecodeAccumulator,
  ): void {
    if (this.orderedTaps.length === 0 || numComplex <= 0) return;
    if (this.shiftedIq.length < numComplex * 2) {
      this.shiftedIq = new Float32Array(numComplex * 2);
      this.basebandIq = new Float32Array(numComplex * 2);
    }
    const shifted = this.shiftedIq;
    const base = this.basebandIq;
    const f = this.flags;

    for (let i = 0; i < this.orderedTaps.length; i++) {
      const tap = this.orderedTaps[i];
      const freqHz = tap.freqHz;

      if (f.loraEnabled && tap.lora) {
        tap.lora.nco.mix(f32, numComplex, shifted);
        const cnt = tap.lora.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const cap = tap.lora.detector.feed(base, cnt, this.centerFreqHz, freqHz);
          if (cap) acc.burstCapture = cap;
        }
      }

      if (f.ismEnabled && tap.ism) {
        tap.ism.nco.mix(f32, numComplex, shifted);
        const cnt = tap.ism.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.ism.slicer.processBasebandIq(base, cnt, freqHz);
          for (const b of rx) acc.ismBursts.push(b);
        }
      }

      if (f.tpmsEnabled && tap.tpms) {
        tap.tpms.nco.mix(f32, numComplex, shifted);
        const cnt = tap.tpms.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.tpms.scanner.processBasebandIq(base, cnt, freqHz);
          for (const b of rx) acc.tpmsBursts.push(b);
        }
      }

      if (f.geoEnabled && tap.geo) {
        tap.geo.nco.mix(f32, numComplex, shifted);
        const cnt = tap.geo.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.geo.scanner.processBasebandIq(base, cnt, freqHz);
          for (const fr of rx) acc.geoFrames.push(fr);
        }
      }

      if (f.aprsEnabled && tap.aprs) {
        tap.aprs.nco.mix(f32, numComplex, shifted);
        const cnt = tap.aprs.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.aprs.scanner.processBasebandIq(base, cnt, freqHz);
          for (const fr of rx) acc.aprsFrames.push(fr);
        }
      }

      if (f.dmrEnabled && tap.dmr) {
        tap.dmr.nco.mix(f32, numComplex, shifted);
        const cnt = tap.dmr.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.dmr.scanner.processBasebandIq(base, cnt, freqHz);
          const chKey = `f:${Math.round(freqHz / 500) * 500}`;
          for (const b of rx) {
            b.channelKey = chKey;
            acc.dmrBursts.push(b);
          }
        }
      }

      if (f.tetraEnabled && tap.tetra) {
        tap.tetra.nco.mix(f32, numComplex, shifted);
        const cnt = tap.tetra.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.tetra.scanner.processBasebandIq(base, cnt, freqHz);
          for (const b of rx) acc.tetraBursts.push(b);
        }
      }

      if (f.mpt1327Enabled && tap.mpt1327) {
        tap.mpt1327.nco.mix(f32, numComplex, shifted);
        const cnt = tap.mpt1327.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.mpt1327.scanner.processBasebandIq(base, cnt, freqHz);
          for (const fr of rx) acc.mpt1327Frames.push(fr);
        }
      }

      if (f.pagerEnabled && tap.pager) {
        tap.pager.nco.mix(f32, numComplex, shifted);
        const cnt = tap.pager.decimator.process(shifted, numComplex, base);
        if (cnt > 0) {
          const rx = tap.pager.scanner.processBasebandIq(base, cnt, freqHz);
          for (const ev of rx) acc.pagerEvents.push(ev);
        }
      }
    }
  }
}
