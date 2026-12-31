/**
 * Web Audio Performance Mixer & Quantised Loop Engine for WebSDR Radio DJ mode.
 *
 * Manages:
 * - 60-second circular tape buffer with 20-second lookahead delay
 * - Delayed Radio Tape AudioWorklet playback locked to (writePtr - delaySamples)
 * - Sample-accurate Master Clock (RF Auto BPM / Tap / Manual) + Launch Quantiser
 * - 4 synchronised Loop Decks (with WSOLA Time-Stretch or Repitch mode, Bipolar DJ Filter, VU)
 * - 12 One-Shot / Stashed Clip Pads
 * - Radio <-> Loops Equal-Power Crossfader + 4 Momentary Performance FX
 * - Live Stereo Master Mix WAV Recorder
 */

import { RING_BUFFER_WORKLET_SOURCE } from '../audio/ringBufferWorkletSource';
import {
  buildQuantisedLoopBuffer,
  cropSamples,
  encodeMonoWav,
  encodeStereoWav,
  normalizeSamples,
  reverseSamples,
} from './djAudioTools';
import {
  analyzeCapturedClip,
  analyzeTapeLookahead,
  type DjBeatAnalysis,
} from './djBeatEngine';
import {
  DJ_LOOKAHEAD_SECONDS,
  DjTapeRingBuffer,
} from './djRingBuffer';

export type DjLaunchQuantise = 'bar' | 'beat' | 'free';
export type DjWarpMode = 'stretch' | 'repitch';
export type DjFxType = 'repeat' | 'brake' | 'delay' | 'wash';

export interface DjClipData {
  id: string;
  name: string;
  color: string;
  sourceFreqHz: number;
  sourceMode: string;
  sampleRate: number;
  /** Full non-destructive captured Float32 PCM (trimmed dynamically until Crop). */
  rawSamples: Float32Array;
  trimStart: number;
  trimEnd: number;
  fadeMs: number;
  zeroCrossSnap: boolean;
  detectedBpm: number;
  detectedConfidence: number;
  transientSamples: number[];
  /** Target musical length in beats (e.g. 1, 2, 4, 8, 16, 32) or null for Free. */
  targetBeats: number | null;
  warpMode: DjWarpMode;
  /** Cached processed PCM + playbackRate for the current trim/quantise/masterBpm settings. */
  renderedSamples: Float32Array;
  playbackRate: number;
  /** Compact 120-bin waveform peak preview for mini deck/pad rendering. */
  previewPeaks: Float32Array;
}

export interface DjDeckState {
  index: number; // 0..3
  clip: DjClipData | null;
  playing: boolean;
  armed: 'start' | 'stop' | null;
  loop: boolean;
  sync: boolean;
  volume: number; // 0..1.2
  muted: boolean;
  solo: boolean;
  filterNorm: number; // -1 (LPF) .. 0 (flat) .. +1 (HPF)
  playheadNorm: number; // 0..1 live loop progress
}

export interface DjPadSlot {
  index: number; // 0..11
  label: string; // A1..C4
  clip: DjClipData | null;
  playing: boolean;
  armed: boolean;
}

export interface DjEngineSnapshot {
  running: boolean;
  sampleRate: number;
  masterBpm: number;
  autoBpm: boolean;
  detectedBpm: number;
  detectedConfidence: number;
  beatIndex: number; // 0..3
  barCount: number;
  launchQuantise: DjLaunchQuantise;
  bufferedSeconds: number;
  activeDelaySeconds: number;
  lookaheadReadyRatio: number;
  tapeFrozen: boolean;
  tapeMonitor: boolean;
  radioVolume: number;
  radioMuted: boolean;
  radioFilterNorm: number;
  crossfader: number; // 0 = Radio, 0.5 = 50/50, 1 = Loops
  activeFx: Record<DjFxType, boolean>;
  recordingMix: boolean;
  recordingMixSec: number;
  decks: DjDeckState[];
  pads: DjPadSlot[];
  vuLevels: {
    radio: number;
    decks: [number, number, number, number];
    masterL: number;
    masterR: number;
  };
}

const PAD_LABELS = [
  'A1', 'A2', 'A3', 'A4',
  'B1', 'B2', 'B3', 'B4',
  'C1', 'C2', 'C3', 'C4',
] as const;

const CLIP_COLORS = ['#34d399', '#a78bfa', '#22d3ee', '#fbbf24', '#fb7185', '#38bdf8'];

const RECORDER_WORKLET_SOURCE = `
class DjMixRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') this.recording = true;
      else if (e.data === 'stop') this.recording = false;
    };
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (input && output) {
      for (let ch = 0; ch < output.length; ch++) {
        const src = input[ch] || input[0];
        if (src) output[ch].set(src);
      }
      if (this.recording && input[0]) {
        const left = new Float32Array(input[0]);
        const right = new Float32Array(input[1] || input[0]);
        this.port.postMessage({ left, right }, [left.buffer, right.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('dj-mix-recorder-processor', DjMixRecorderProcessor);
`;

function computePreviewPeaks(samples: Float32Array, bins = 96): Float32Array {
  const out = new Float32Array(bins);
  if (samples.length === 0) return out;
  const step = samples.length / bins;
  for (let b = 0; b < bins; b++) {
    const s0 = Math.floor(b * step);
    const s1 = Math.min(samples.length, Math.max(s0 + 1, Math.floor((b + 1) * step)));
    let maxA = 0;
    for (let i = s0; i < s1; i++) {
      const a = Math.abs(samples[i]);
      if (a > maxA) maxA = a;
    }
    out[b] = maxA;
  }
  return out;
}

interface DeckAudioChannel {
  filter: BiquadFilterNode;
  gain: GainNode;
  analyser: AnalyserNode;
  source: AudioBufferSourceNode | null;
  startedAtCtx: number;
  loopDurationSec: number;
  playbackRate: number;
}

export class RadioDjEngine {
  readonly ring: DjTapeRingBuffer;
  private ctx: AudioContext | null = null;
  private tapeWorklet: AudioWorkletNode | null = null;
  private tapeFilter: BiquadFilterNode | null = null;
  private tapeGain: GainNode | null = null;
  private tapeAnalyser: AnalyserNode | null = null;
  private radioXfadeGain: GainNode | null = null;
  private loopsBusGain: GainNode | null = null;
  private loopsXfadeGain: GainNode | null = null;
  private masterFilter: BiquadFilterNode | null = null;
  private masterGateGain: GainNode | null = null;
  private dubDelay: DelayNode | null = null;
  private dubWetGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private recorderWorklet: AudioWorkletNode | null = null;
  private blobUrls: string[] = [];

  private deckNodes: DeckAudioChannel[] = [];
  private padSources = new Map<number, AudioBufferSourceNode>();
  private auditionSource: AudioBufferSourceNode | null = null;

  private running = false;
  private masterBpm = 124.0;
  private autoBpm = true;
  private lastBeatAnalysis: DjBeatAnalysis = {
    bpm: 124.0,
    confidence: 0,
    anchorSampleAbs: 0,
    onsetsAbs: [],
  };
  private beatIndex = 0;
  private barCount = 0;
  private nextBeatCtx = 0;
  private launchQuantise: DjLaunchQuantise = 'bar';
  private activeDelaySamples: number;
  private tapeMonitor = true;
  private radioVolume = 0.85;
  private radioMuted = false;
  private radioFilterNorm = 0;
  private crossfader = 0.5;
  private masterVolume = 0.85;
  private masterMuted = false;

  private activeFx: Record<DjFxType, boolean> = {
    repeat: false,
    brake: false,
    delay: false,
    wash: false,
  };

  private decks: DjDeckState[];
  private pads: DjPadSlot[];
  private clipSeq = 1;

  // Tap tempo timestamps
  private tapTimesMs: number[] = [];

  // Mix recorder
  private recordingMix = false;
  private recLeftChunks: Float32Array[] = [];
  private recRightChunks: Float32Array[] = [];
  private recTotalFrames = 0;

  // Scheduler & analyzer timers
  private clockTimer: number | null = null;
  private analyzeTimer: number | null = null;
  private vuScratch = new Float32Array(256);
  private listeners = new Set<() => void>();

  constructor(sampleRate = 48_000) {
    this.ring = new DjTapeRingBuffer(sampleRate);
    this.activeDelaySamples = Math.round(DJ_LOOKAHEAD_SECONDS * sampleRate);

    this.decks = [0, 1, 2, 3].map((index) => ({
      index,
      clip: null,
      playing: false,
      armed: null,
      loop: true,
      sync: true,
      volume: 0.9,
      muted: false,
      solo: false,
      filterNorm: 0,
      playheadNorm: 0,
    }));

    this.pads = PAD_LABELS.map((label, index) => ({
      index,
      label,
      clip: null,
      playing: false,
      armed: false,
    }));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  get sampleRate(): number {
    return this.ring.sampleRate;
  }

  get playheadSampleAbs(): number {
    return Math.max(0, this.ring.totalSamplesWritten - this.activeDelaySamples);
  }

  get lastAnalysis(): DjBeatAnalysis {
    return this.lastBeatAnalysis;
  }

  async ensureStarted(): Promise<void> {
    if (!this.ctx) {
      const ctx = new AudioContext({ sampleRate: this.ring.sampleRate });
      this.ctx = ctx;

      const ringBlob = new Blob([RING_BUFFER_WORKLET_SOURCE], { type: 'application/javascript' });
      const ringUrl = URL.createObjectURL(ringBlob);
      this.blobUrls.push(ringUrl);
      await ctx.audioWorklet.addModule(ringUrl);

      const recBlob = new Blob([RECORDER_WORKLET_SOURCE], { type: 'application/javascript' });
      const recUrl = URL.createObjectURL(recBlob);
      this.blobUrls.push(recUrl);
      await ctx.audioWorklet.addModule(recUrl);

      // Master bus chain
      const masterFilter = ctx.createBiquadFilter();
      masterFilter.type = 'highpass';
      masterFilter.frequency.value = 18;
      masterFilter.Q.value = 0.7;

      const masterGateGain = ctx.createGain();
      masterGateGain.gain.value = 1;

      // Tempo-synced Dub Delay parallel send
      const dubDelay = ctx.createDelay(2.0);
      dubDelay.delayTime.value = (60 / this.masterBpm) * 0.75;
      const dubTone = ctx.createBiquadFilter();
      dubTone.type = 'bandpass';
      dubTone.frequency.value = 1350;
      dubTone.Q.value = 1.1;
      const dubFeedback = ctx.createGain();
      dubFeedback.gain.value = 0.42;
      const dubWetGain = ctx.createGain();
      dubWetGain.gain.value = 0;

      dubDelay.connect(dubTone);
      dubTone.connect(dubFeedback);
      dubFeedback.connect(dubDelay);
      dubTone.connect(dubWetGain);

      // Master safety limiter + master volume
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -2.5;
      limiter.knee.value = 6;
      limiter.ratio.value = 10;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.08;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.masterMuted ? 0 : this.masterVolume;

      const recorder = new AudioWorkletNode(ctx, 'dj-mix-recorder-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      recorder.port.onmessage = (ev: MessageEvent<{ left: Float32Array; right: Float32Array }>) => {
        if (!this.recordingMix) return;
        this.recLeftChunks.push(ev.data.left);
        this.recRightChunks.push(ev.data.right);
        this.recTotalFrames += ev.data.left.length;
      };

      const splitter = ctx.createChannelSplitter(2);
      const analyserL = ctx.createAnalyser();
      const analyserR = ctx.createAnalyser();
      analyserL.fftSize = 256;
      analyserR.fftSize = 256;

      // Crossfader sub-buses
      const radioXfade = ctx.createGain();
      const loopsBus = ctx.createGain();
      const loopsXfade = ctx.createGain();

      // Radio Tape delayed channel
      const tapeWorklet = new AudioWorkletNode(ctx, 'sdr-ring-buffer-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      const tapeFilter = ctx.createBiquadFilter();
      tapeFilter.type = 'lowpass';
      tapeFilter.frequency.value = 20_000;
      tapeFilter.Q.value = 0.7;
      const tapeGain = ctx.createGain();
      const tapeAnalyser = ctx.createAnalyser();
      tapeAnalyser.fftSize = 256;

      tapeWorklet.connect(tapeFilter);
      tapeFilter.connect(tapeGain);
      tapeGain.connect(tapeAnalyser);
      tapeGain.connect(radioXfade);

      // 4 Loop Deck channels
      this.deckNodes = [0, 1, 2, 3].map(() => {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 20_000;
        filter.Q.value = 0.7;
        const gain = ctx.createGain();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        filter.connect(gain);
        gain.connect(analyser);
        gain.connect(loopsBus);
        return {
          filter,
          gain,
          analyser,
          source: null,
          startedAtCtx: 0,
          loopDurationSec: 1,
          playbackRate: 1,
        };
      });

      loopsBus.connect(loopsXfade);

      radioXfade.connect(masterFilter);
      loopsXfade.connect(masterFilter);

      masterFilter.connect(masterGateGain);
      masterGateGain.connect(limiter);
      masterGateGain.connect(dubDelay);
      dubWetGain.connect(limiter);

      limiter.connect(masterGain);
      masterGain.connect(recorder);
      recorder.connect(ctx.destination);
      masterGain.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);

      this.tapeWorklet = tapeWorklet;
      this.tapeFilter = tapeFilter;
      this.tapeGain = tapeGain;
      this.tapeAnalyser = tapeAnalyser;
      this.radioXfadeGain = radioXfade;
      this.loopsBusGain = loopsBus;
      this.loopsXfadeGain = loopsXfade;
      this.masterFilter = masterFilter;
      this.masterGateGain = masterGateGain;
      this.dubDelay = dubDelay;
      this.dubWetGain = dubWetGain;
      this.masterGain = masterGain;
      this.masterAnalyserL = analyserL;
      this.masterAnalyserR = analyserR;
      this.recorderWorklet = recorder;

      this.applyMixerGains();
      this.applyFilterNode(this.tapeFilter, this.radioFilterNorm);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (!this.running) {
      this.running = true;
      this.nextBeatCtx = this.ctx.currentTime + 0.05;
      this.startSchedulers();
      this.emit();
    }
  }

  /** Receives live 48 kHz mono audio chunks from WebSDR while in Radio DJ mode. */
  pushLiveRadioSamples(samples: Float32Array, freqHz: number, mode: string): void {
    if (samples.length === 0) return;
    if (this.ring.isFrozen) return;

    const prevWritten = this.ring.totalSamplesWritten;
    this.ring.push(samples, freqHz, mode);
    const nowWritten = this.ring.totalSamplesWritten;

    // Feed delayed audio (-activeDelaySamples behind live RF) into the Tape Worklet
    if (
      this.tapeMonitor &&
      this.tapeWorklet &&
      this.ctx &&
      this.ctx.state === 'running' &&
      nowWritten >= this.activeDelaySamples
    ) {
      const readStart = Math.max(0, prevWritten - this.activeDelaySamples);
      const count = nowWritten - prevWritten;
      const delayed = this.ring.readChunkZeroPadded(readStart, count);
      this.tapeWorklet.port.postMessage(delayed, [delayed.buffer]);
    }
  }

  /** Lets the user start monitoring immediately with whatever lookahead is buffered so far. */
  startMonitoringEarly(): void {
    const buffered = this.ring.totalSamplesWritten;
    if (buffered > this.ring.sampleRate * 0.5 && buffered < this.activeDelaySamples) {
      this.activeDelaySamples = buffered;
      this.tapeWorklet?.port.postMessage('clear');
      this.emit();
    }
  }

  /** Restores the full 20-second lookahead delay. */
  resetDelayTo20s(): void {
    this.activeDelaySamples = Math.round(DJ_LOOKAHEAD_SECONDS * this.ring.sampleRate);
    this.tapeWorklet?.port.postMessage('clear');
    this.emit();
  }

  setTapeFrozen(frozen: boolean): void {
    this.ring.setFrozen(frozen);
    if (frozen) {
      this.tapeWorklet?.port.postMessage('clear');
    }
    this.emit();
  }

  setTapeMonitor(enabled: boolean): void {
    this.tapeMonitor = enabled;
    if (!enabled) {
      this.tapeWorklet?.port.postMessage('clear');
    }
    this.applyMixerGains();
    this.emit();
  }

  setMasterVolume(vol: number, muted: boolean): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    this.masterMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.masterMuted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.015,
      );
    }
  }

  setRadioVolume(vol: number): void {
    this.radioVolume = Math.max(0, Math.min(1.2, vol));
    this.applyMixerGains();
    this.emit();
  }

  setRadioMuted(muted: boolean): void {
    this.radioMuted = muted;
    this.applyMixerGains();
    this.emit();
  }

  setRadioFilter(norm: number): void {
    this.radioFilterNorm = Math.max(-1, Math.min(1, norm));
    if (this.tapeFilter) this.applyFilterNode(this.tapeFilter, this.radioFilterNorm);
    this.emit();
  }

  setCrossfader(val: number): void {
    this.crossfader = Math.max(0, Math.min(1, val));
    this.applyMixerGains();
    this.emit();
  }

  setLaunchQuantise(q: DjLaunchQuantise): void {
    this.launchQuantise = q;
    this.emit();
  }

  setAutoBpm(enabled: boolean): void {
    this.autoBpm = enabled;
    this.emit();
  }

  setMasterBpm(bpm: number): void {
    const clamped = Math.max(60, Math.min(190, Math.round(bpm * 10) / 10));
    if (Math.abs(clamped - this.masterBpm) < 0.05) return;
    this.masterBpm = clamped;
    this.onMasterBpmChanged();
    this.emit();
  }

  tapTempo(): void {
    const now = performance.now();
    if (this.tapTimesMs.length > 0 && now - this.tapTimesMs[this.tapTimesMs.length - 1] > 2200) {
      this.tapTimesMs = [];
    }
    this.tapTimesMs.push(now);
    if (this.tapTimesMs.length > 6) this.tapTimesMs.shift();
    if (this.tapTimesMs.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this.tapTimesMs.length; i++) {
        sum += this.tapTimesMs[i] - this.tapTimesMs[i - 1];
      }
      const avgMs = sum / (this.tapTimesMs.length - 1);
      if (avgMs > 280 && avgMs < 1200) {
        this.autoBpm = false;
        this.setMasterBpm(60_000 / avgMs);
      }
    }
  }

  private onMasterBpmChanged(): void {
    if (this.dubDelay && this.ctx) {
      const dottedEighth = Math.min(1.9, (60 / this.masterBpm) * 0.75);
      this.dubDelay.delayTime.setTargetAtTime(dottedEighth, this.ctx.currentTime, 0.04);
    }
    // Live-update playback rates for synced Repitch decks
    for (let i = 0; i < this.decks.length; i++) {
      const d = this.decks[i];
      if (!d.clip || !d.sync || !d.clip.targetBeats) continue;
      if (d.clip.warpMode === 'repitch') {
        const desiredSec = (d.clip.targetBeats * 60) / this.masterBpm;
        const rawSec = d.clip.renderedSamples.length / d.clip.sampleRate;
        const nextRate = Math.max(0.4, Math.min(2.5, rawSec / desiredSec));
        d.clip.playbackRate = nextRate;
        const ch = this.deckNodes[i];
        if (ch?.source && this.ctx && !this.activeFx.brake) {
          ch.source.playbackRate.setTargetAtTime(nextRate, this.ctx.currentTime, 0.03);
          ch.playbackRate = nextRate;
          ch.loopDurationSec = rawSec / nextRate;
        }
      }
    }
  }

  /**
   * Captures a slice from the 60s tape ring buffer into a new DjClipData
   * (with automatic BPM/transient analysis, zero-crossing snap, and loop crossfade).
   */
  captureSliceFromTape(opts: {
    startSampleAbs: number;
    endSampleAbs: number;
    targetBeats?: number | null;
    name?: string;
    warpMode?: DjWarpMode;
  }): DjClipData | null {
    const padSamples = Math.round(this.ring.sampleRate * 0.5);
    const oldest = this.ring.oldestSampleAbs;
    const newest = this.ring.totalSamplesWritten;
    const reqStart = Math.max(oldest, Math.min(newest, Math.floor(opts.startSampleAbs)));
    const reqEnd = Math.max(reqStart, Math.min(newest, Math.floor(opts.endSampleAbs)));
    if (reqEnd - reqStart < Math.round(this.ring.sampleRate * 0.08)) return null;

    // Grab ±0.5s extra non-destructive margin around selection for fine trimming in Editor!
    const extStart = Math.max(oldest, reqStart - padSamples);
    const extEnd = Math.min(newest, reqEnd + padSamples);
    const rawSamples = this.ring.extractSlice(extStart, extEnd);
    if (rawSamples.length < 256) return null;

    const trimStart = reqStart - extStart;
    const trimEnd = reqEnd - extStart;
    const station = this.ring.getStationAt((reqStart + reqEnd) * 0.5);
    const freqHz = station?.freqHz ?? 100_000_000;
    const mode = station?.mode ?? 'WFM';
    const seq = this.clipSeq++;
    const color = CLIP_COLORS[(seq - 1) % CLIP_COLORS.length];

    const analysis = analyzeCapturedClip(
      rawSamples.subarray(trimStart, trimEnd),
      this.ring.sampleRate,
      this.masterBpm,
    );

    const fadeMs = 14;
    const zeroCrossSnap = true;
    const warpMode: DjWarpMode = opts.warpMode ?? 'stretch';
    const targetBeats = opts.targetBeats !== undefined ? opts.targetBeats : null;

    const built = buildQuantisedLoopBuffer({
      rawSamples,
      sampleRate: this.ring.sampleRate,
      trimStart,
      trimEnd,
      fadeMs,
      zeroCrossSnap,
      targetBeats,
      masterBpm: this.masterBpm,
      warpMode,
    });

    const mhzStr = (freqHz / 1e6).toFixed(2);
    const clip: DjClipData = {
      id: `dj-clip-${seq}-${Date.now()}`,
      name: opts.name ?? `${mhzStr} MHz ${mode} #${seq}`,
      color,
      sourceFreqHz: freqHz,
      sourceMode: mode,
      sampleRate: this.ring.sampleRate,
      rawSamples,
      trimStart,
      trimEnd,
      fadeMs,
      zeroCrossSnap,
      detectedBpm: analysis.bpm,
      detectedConfidence: analysis.confidence,
      transientSamples: analysis.transientSamples.map((s) => s + trimStart),
      targetBeats,
      warpMode,
      renderedSamples: built.samples,
      playbackRate: built.playbackRate,
      previewPeaks: computePreviewPeaks(built.samples),
    };

    return clip;
  }

  /** Instant beat-quantised grab directly behind the playhead! */
  grabBeatsBehindPlayhead(
    beats: number,
    targetDeckIdx: number,
    autoLaunch = true,
  ): DjClipData | null {
    const durSec = (beats * 60) / this.masterBpm;
    const lenSamples = Math.round(durSec * this.ring.sampleRate);
    // Align end to nearest beat grid line near playhead if beat analysis is confident
    let endAbs = this.playheadSampleAbs;
    if (this.lastBeatAnalysis.confidence >= 0.3) {
      const spb = (60 / this.masterBpm) * this.ring.sampleRate;
      const anchor = this.lastBeatAnalysis.anchorSampleAbs;
      const nBeats = Math.round((endAbs - anchor) / spb);
      const snapped = Math.round(anchor + nBeats * spb);
      if (snapped <= this.ring.totalSamplesWritten && snapped >= this.ring.oldestSampleAbs + lenSamples) {
        endAbs = snapped;
      }
    }
    const startAbs = endAbs - lenSamples;
    const clip = this.captureSliceFromTape({
      startSampleAbs: startAbs,
      endSampleAbs: endAbs,
      targetBeats: beats,
    });
    if (!clip) return null;

    this.loadClipToDeck(targetDeckIdx, clip, autoLaunch);
    // Also stash a copy into the first empty pad so you never lose it
    const emptyPad = this.pads.find((p) => !p.clip);
    if (emptyPad) {
      emptyPad.clip = clip;
    }
    this.emit();
    return clip;
  }

  loadClipToDeck(deckIdx: number, clip: DjClipData, autoLaunch = false): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    const wasPlaying = d.playing;
    this.stopDeckImmediate(deckIdx);
    d.clip = clip;
    d.playheadNorm = 0;
    if (autoLaunch || wasPlaying) {
      this.toggleDeckPlay(deckIdx, true);
    } else {
      this.emit();
    }
  }

  clearDeck(deckIdx: number): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    this.stopDeckImmediate(deckIdx);
    d.clip = null;
    d.playheadNorm = 0;
    this.emit();
  }

  loadClipToPad(padIdx: number, clip: DjClipData): void {
    const p = this.pads[padIdx];
    if (!p) return;
    p.clip = clip;
    this.emit();
  }

  clearPad(padIdx: number): void {
    const p = this.pads[padIdx];
    if (!p) return;
    const src = this.padSources.get(padIdx);
    if (src) {
      try {
        src.stop();
      } catch {
        // ignore
      }
      this.padSources.delete(padIdx);
    }
    p.clip = null;
    p.playing = false;
    p.armed = false;
    this.emit();
  }

  /** Updates clip trim / quantise / warp parameters and live-rebuilds its audio buffer. */
  updateClip(
    clipId: string,
    updater: (clip: DjClipData) => Partial<DjClipData>,
    reprocess = true,
  ): DjClipData | null {
    let updated: DjClipData | null = null;
    const apply = (c: DjClipData): DjClipData => {
      const next: DjClipData = { ...c, ...updater(c) };
      if (reprocess) {
        const built = buildQuantisedLoopBuffer({
          rawSamples: next.rawSamples,
          sampleRate: next.sampleRate,
          trimStart: next.trimStart,
          trimEnd: next.trimEnd,
          fadeMs: next.fadeMs,
          zeroCrossSnap: next.zeroCrossSnap,
          targetBeats: next.targetBeats,
          masterBpm: this.masterBpm,
          warpMode: next.warpMode,
        });
        next.renderedSamples = built.samples;
        next.playbackRate = built.playbackRate;
        next.previewPeaks = computePreviewPeaks(built.samples);
      }
      return next;
    };

    for (const d of this.decks) {
      if (d.clip?.id === clipId) {
        if (!updated) updated = apply(d.clip);
        d.clip = updated;
        if (d.playing) {
          // Seamlessly restart loop with newly trimmed/quantised audio
          this.launchDeckAt(d.index, this.ctx ? this.ctx.currentTime + 0.015 : 0);
        }
      }
    }
    for (const p of this.pads) {
      if (p.clip?.id === clipId) {
        if (!updated) updated = apply(p.clip);
        p.clip = updated;
      }
    }
    if (updated) this.emit();
    return updated;
  }

  /** Destructive audio tools called from Sample Editor (Crop, Normalize, Reverse). */
  applyClipTransform(clipId: string, op: 'crop' | 'normalize' | 'reverse'): DjClipData | null {
    return this.updateClip(clipId, (c) => {
      if (op === 'crop') {
        const cropped = cropSamples(c.rawSamples, c.trimStart, c.trimEnd);
        const analysis = analyzeCapturedClip(cropped, c.sampleRate, this.masterBpm);
        return {
          rawSamples: cropped,
          trimStart: 0,
          trimEnd: cropped.length,
          detectedBpm: analysis.bpm,
          detectedConfidence: analysis.confidence,
          transientSamples: analysis.transientSamples,
        };
      }
      if (op === 'normalize') {
        return { rawSamples: normalizeSamples(c.rawSamples, 0.92) };
      }
      // reverse within trimmed region (or whole raw buffer cleanly keeping trim window)
      const rev = reverseSamples(cropSamples(c.rawSamples, c.trimStart, c.trimEnd));
      return {
        rawSamples: rev,
        trimStart: 0,
        trimEnd: rev.length,
        transientSamples: [],
      };
    });
  }

  /** Beat Slicer: chops a clip into N equal slices or by detected transients onto empty pads. */
  sliceClipToPads(clip: DjClipData, mode: '4' | '8' | 'transients'): number {
    const seg = cropSamples(clip.rawSamples, clip.trimStart, clip.trimEnd);
    if (seg.length < 512) return 0;

    const boundaries: number[] = [0];
    if (mode === 'transients') {
      const localTrans = clip.transientSamples
        .map((s) => s - clip.trimStart)
        .filter((s) => s > clip.sampleRate * 0.12 && s < seg.length - clip.sampleRate * 0.12)
        .slice(0, 8);
      if (localTrans.length >= 2) {
        boundaries.push(...localTrans);
      } else {
        for (let i = 1; i < 4; i++) boundaries.push(Math.round((seg.length * i) / 4));
      }
    } else {
      const count = mode === '8' ? 8 : 4;
      for (let i = 1; i < count; i++) boundaries.push(Math.round((seg.length * i) / count));
    }
    boundaries.push(seg.length);

    let placed = 0;
    for (let i = 0; i < boundaries.length - 1; i++) {
      const slot = this.pads.find((p) => !p.clip);
      if (!slot) break;
      const s0 = boundaries[i];
      const s1 = boundaries[i + 1];
      if (s1 - s0 < 256) continue;
      const slicePcm = seg.slice(s0, s1);
      const seq = this.clipSeq++;
      const built = buildQuantisedLoopBuffer({
        rawSamples: slicePcm,
        sampleRate: clip.sampleRate,
        trimStart: 0,
        trimEnd: slicePcm.length,
        fadeMs: 6,
        zeroCrossSnap: true,
        targetBeats: null,
        masterBpm: this.masterBpm,
        warpMode: 'stretch',
      });
      slot.clip = {
        id: `dj-slice-${seq}-${Date.now()}`,
        name: `${clip.name.slice(0, 14)} · S${i + 1}`,
        color: CLIP_COLORS[(seq - 1) % CLIP_COLORS.length],
        sourceFreqHz: clip.sourceFreqHz,
        sourceMode: clip.sourceMode,
        sampleRate: clip.sampleRate,
        rawSamples: slicePcm,
        trimStart: 0,
        trimEnd: slicePcm.length,
        fadeMs: 6,
        zeroCrossSnap: true,
        detectedBpm: clip.detectedBpm,
        detectedConfidence: clip.detectedConfidence,
        transientSamples: [],
        targetBeats: null,
        warpMode: 'stretch',
        renderedSamples: built.samples,
        playbackRate: 1,
        previewPeaks: computePreviewPeaks(built.samples),
      };
      placed++;
    }
    if (placed > 0) this.emit();
    return placed;
  }

  toggleDeckPlay(deckIdx: number, forceStart?: boolean): void {
    const d = this.decks[deckIdx];
    if (!d || !d.clip) return;
    void this.ensureStarted();

    const wantPlay = forceStart !== undefined ? forceStart : !(d.playing || d.armed === 'start');
    if (wantPlay) {
      if (this.launchQuantise === 'free' || !this.ctx) {
        d.armed = null;
        this.launchDeckAt(deckIdx, this.ctx ? this.ctx.currentTime + 0.01 : 0);
      } else {
        d.armed = 'start';
      }
    } else {
      if (d.armed === 'start') {
        d.armed = null;
      } else if (this.launchQuantise === 'free' || !d.playing) {
        this.stopDeckImmediate(deckIdx);
      } else {
        d.armed = 'stop';
      }
    }
    this.emit();
  }

  stopAllDecks(): void {
    for (let i = 0; i < this.decks.length; i++) {
      this.stopDeckImmediate(i);
    }
    this.emit();
  }

  setDeckLoop(deckIdx: number, loop: boolean): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.loop = loop;
    const ch = this.deckNodes[deckIdx];
    if (ch?.source) ch.source.loop = loop;
    this.emit();
  }

  setDeckSync(deckIdx: number, sync: boolean): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.sync = sync;
    this.emit();
  }

  setDeckVolume(deckIdx: number, vol: number): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.volume = Math.max(0, Math.min(1.2, vol));
    this.applyMixerGains();
    this.emit();
  }

  setDeckMuted(deckIdx: number, muted: boolean): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.muted = muted;
    this.applyMixerGains();
    this.emit();
  }

  setDeckSolo(deckIdx: number, solo: boolean): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.solo = solo;
    this.applyMixerGains();
    this.emit();
  }

  setDeckFilter(deckIdx: number, norm: number): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.filterNorm = Math.max(-1, Math.min(1, norm));
    const ch = this.deckNodes[deckIdx];
    if (ch) this.applyFilterNode(ch.filter, d.filterNorm);
    this.emit();
  }

  triggerPad(padIdx: number): void {
    const p = this.pads[padIdx];
    if (!p || !p.clip) return;
    void this.ensureStarted();

    if (this.launchQuantise === 'free' || !this.ctx) {
      this.firePadAt(padIdx, this.ctx ? this.ctx.currentTime + 0.01 : 0);
    } else {
      p.armed = true;
    }
    this.emit();
  }

  /** Audition a clip inside the Sample Editor without interrupting running decks. */
  auditionClip(clip: DjClipData, loop = true): void {
    this.stopAudition();
    if (!this.ctx || !this.loopsBusGain) return;
    const buf = this.ctx.createBuffer(1, clip.renderedSamples.length, clip.sampleRate);
    buf.getChannelData(0).set(clip.renderedSamples);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.playbackRate.value = clip.playbackRate;
    src.connect(this.loopsBusGain);
    src.start(this.ctx.currentTime + 0.01);
    src.onended = () => {
      if (this.auditionSource === src) this.auditionSource = null;
    };
    this.auditionSource = src;
  }

  stopAudition(): void {
    if (this.auditionSource) {
      try {
        this.auditionSource.stop();
      } catch {
        // ignore
      }
      this.auditionSource = null;
    }
  }

  setMomentaryFx(fx: DjFxType, active: boolean): void {
    if (this.activeFx[fx] === active) return;
    this.activeFx[fx] = active;
    if (!this.ctx) {
      this.emit();
      return;
    }
    const now = this.ctx.currentTime;

    if (fx === 'delay' && this.dubWetGain) {
      this.dubWetGain.gain.setTargetAtTime(active ? 0.55 : 0, now, 0.02);
    } else if (fx === 'wash' && this.masterFilter && this.dubWetGain) {
      if (active) {
        this.masterFilter.type = 'highpass';
        this.masterFilter.frequency.setTargetAtTime(1750, now, 0.08);
        this.masterFilter.Q.setTargetAtTime(4.2, now, 0.08);
        this.dubWetGain.gain.setTargetAtTime(0.45, now, 0.04);
      } else {
        this.masterFilter.frequency.setTargetAtTime(18, now, 0.05);
        this.masterFilter.Q.setTargetAtTime(0.7, now, 0.05);
        if (!this.activeFx.delay) {
          this.dubWetGain.gain.setTargetAtTime(0, now, 0.06);
        }
      }
    } else if (fx === 'brake') {
      for (let i = 0; i < this.deckNodes.length; i++) {
        const ch = this.deckNodes[i];
        if (!ch.source) continue;
        ch.source.playbackRate.cancelScheduledValues(now);
        if (active) {
          ch.source.playbackRate.setValueAtTime(ch.source.playbackRate.value, now);
          ch.source.playbackRate.exponentialRampToValueAtTime(0.08, now + 0.42);
        } else {
          ch.source.playbackRate.setTargetAtTime(ch.playbackRate, now, 0.04);
        }
      }
    } else if (fx === 'repeat' && this.masterGateGain) {
      if (!active) {
        this.masterGateGain.gain.cancelScheduledValues(now);
        this.masterGateGain.gain.setTargetAtTime(1, now, 0.01);
      }
    }
    this.emit();
  }

  toggleMixRecording(): ArrayBuffer | null {
    if (!this.recordingMix) {
      this.recLeftChunks = [];
      this.recRightChunks = [];
      this.recTotalFrames = 0;
      this.recordingMix = true;
      this.recorderWorklet?.port.postMessage('start');
      this.emit();
      return null;
    }

    this.recordingMix = false;
    this.recorderWorklet?.port.postMessage('stop');
    const total = this.recTotalFrames;
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let off = 0;
    for (let i = 0; i < this.recLeftChunks.length; i++) {
      left.set(this.recLeftChunks[i], off);
      right.set(this.recRightChunks[i], off);
      off += this.recLeftChunks[i].length;
    }
    this.recLeftChunks = [];
    this.recRightChunks = [];
    this.recTotalFrames = 0;
    this.emit();
    if (total < 1024) return null;
    return encodeStereoWav(left, right, this.ring.sampleRate);
  }

  exportClipWav(clip: DjClipData): ArrayBuffer {
    return encodeMonoWav(clip.renderedSamples, clip.sampleRate);
  }

  private launchDeckAt(deckIdx: number, whenCtx: number): void {
    const d = this.decks[deckIdx];
    const ch = this.deckNodes[deckIdx];
    if (!d || !d.clip || !ch || !this.ctx) return;

    if (ch.source) {
      try {
        ch.source.stop(Math.max(this.ctx.currentTime, whenCtx));
      } catch {
        // ignore
      }
      ch.source = null;
    }

    const pcm = d.clip.renderedSamples;
    if (pcm.length < 32) return;
    const buf = this.ctx.createBuffer(1, pcm.length, d.clip.sampleRate);
    buf.getChannelData(0).set(pcm);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = d.loop;
    src.playbackRate.value = d.clip.playbackRate;
    src.connect(ch.filter);
    const startAt = Math.max(this.ctx.currentTime, whenCtx);
    src.start(startAt);

    src.onended = () => {
      if (ch.source === src) {
        ch.source = null;
        if (!d.loop) {
          d.playing = false;
          d.playheadNorm = 0;
          this.emit();
        }
      }
    };

    ch.source = src;
    ch.startedAtCtx = startAt;
    ch.playbackRate = d.clip.playbackRate;
    ch.loopDurationSec = Math.max(0.05, pcm.length / d.clip.sampleRate / d.clip.playbackRate);
    d.playing = true;
    d.armed = null;
  }

  private stopDeckImmediate(deckIdx: number): void {
    const d = this.decks[deckIdx];
    const ch = this.deckNodes[deckIdx];
    if (ch?.source) {
      try {
        ch.source.stop();
      } catch {
        // ignore
      }
      ch.source = null;
    }
    if (d) {
      d.playing = false;
      d.armed = null;
      d.playheadNorm = 0;
    }
  }

  private firePadAt(padIdx: number, whenCtx: number): void {
    const p = this.pads[padIdx];
    if (!p || !p.clip || !this.ctx || !this.loopsBusGain) return;
    const prev = this.padSources.get(padIdx);
    if (prev) {
      try {
        prev.stop();
      } catch {
        // ignore
      }
    }
    const buf = this.ctx.createBuffer(1, p.clip.renderedSamples.length, p.clip.sampleRate);
    buf.getChannelData(0).set(p.clip.renderedSamples);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false;
    src.playbackRate.value = p.clip.playbackRate;
    src.connect(this.loopsBusGain);
    src.start(Math.max(this.ctx.currentTime, whenCtx));
    this.padSources.set(padIdx, src);
    p.armed = false;
    p.playing = true;
    src.onended = () => {
      if (this.padSources.get(padIdx) === src) {
        this.padSources.delete(padIdx);
        p.playing = false;
        this.emit();
      }
    };
  }

  private applyFilterNode(node: BiquadFilterNode, norm: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (Math.abs(norm) < 0.04) {
      node.type = 'lowpass';
      node.frequency.setTargetAtTime(20_000, now, 0.02);
      node.Q.setTargetAtTime(0.7, now, 0.02);
    } else if (norm < 0) {
      // LPF sweep: -0.04 -> 18 kHz down to -1.0 -> 110 Hz
      const t = Math.min(1, (-norm - 0.04) / 0.96);
      const freq = 18_000 * Math.pow(110 / 18_000, t);
      node.type = 'lowpass';
      node.frequency.setTargetAtTime(freq, now, 0.02);
      node.Q.setTargetAtTime(0.8 + t * 3.4, now, 0.02);
    } else {
      // HPF sweep: +0.04 -> 40 Hz up to +1.0 -> 6500 Hz
      const t = Math.min(1, (norm - 0.04) / 0.96);
      const freq = 40 * Math.pow(6500 / 40, t);
      node.type = 'highpass';
      node.frequency.setTargetAtTime(freq, now, 0.02);
      node.Q.setTargetAtTime(0.8 + t * 3.4, now, 0.02);
    }
  }

  private applyMixerGains(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const anySolo = this.decks.some((d) => d.solo);

    if (this.tapeGain) {
      const g = this.radioMuted || !this.tapeMonitor || anySolo ? 0 : this.radioVolume;
      this.tapeGain.gain.setTargetAtTime(g, now, 0.015);
    }
    for (let i = 0; i < this.decks.length; i++) {
      const d = this.decks[i];
      const ch = this.deckNodes[i];
      if (!ch) continue;
      const active = !d.muted && (!anySolo || d.solo);
      ch.gain.gain.setTargetAtTime(active ? d.volume : 0, now, 0.015);
    }
    // Equal-power crossfader: 0.5 -> both 1.0 (full blend!), 0 -> Radio only, 1 -> Loops only
    if (this.radioXfadeGain && this.loopsXfadeGain) {
      const radioXf = this.crossfader <= 0.5 ? 1 : Math.cos(((this.crossfader - 0.5) * Math.PI));
      const loopsXf = this.crossfader >= 0.5 ? 1 : Math.sin((this.crossfader * Math.PI));
      this.radioXfadeGain.gain.setTargetAtTime(Math.max(0, radioXf), now, 0.015);
      this.loopsXfadeGain.gain.setTargetAtTime(Math.max(0, loopsXf), now, 0.015);
    }
  }

  private readVu(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(this.vuScratch);
    let peak = 0;
    for (let i = 0; i < this.vuScratch.length; i++) {
      const a = Math.abs(this.vuScratch[i]);
      if (a > peak) peak = a;
    }
    return Math.min(1, peak * 1.35);
  }

  private startSchedulers(): void {
    if (this.clockTimer === null) {
      this.clockTimer = window.setInterval(() => {
        if (!this.ctx || !this.running) return;
        const now = this.ctx.currentTime;
        const beatDur = 60 / this.masterBpm;

        // 1/4 beat stutter gate FX when held
        if (this.activeFx.repeat && this.masterGateGain) {
          const sixteenth = beatDur * 0.25;
          const phase = (now % sixteenth) / sixteenth;
          this.masterGateGain.gain.setTargetAtTime(phase < 0.55 ? 1 : 0.04, now, 0.004);
        }

        // Schedule upcoming beats within 80 ms lookahead
        while (this.nextBeatCtx < now + 0.08) {
          const fireTime = Math.max(now, this.nextBeatCtx);
          const isDownbeat = this.beatIndex === 0;

          for (const d of this.decks) {
            if (!d.armed) continue;
            const shouldFire = this.launchQuantise === 'beat' || isDownbeat;
            if (!shouldFire) continue;
            if (d.armed === 'start') {
              this.launchDeckAt(d.index, fireTime);
            } else if (d.armed === 'stop') {
              const ch = this.deckNodes[d.index];
              if (ch?.source) {
                try {
                  ch.source.stop(fireTime);
                } catch {
                  // ignore
                }
                ch.source = null;
              }
              d.playing = false;
              d.armed = null;
              d.playheadNorm = 0;
            }
          }

          for (const p of this.pads) {
            if (!p.armed) continue;
            const shouldFire = this.launchQuantise === 'beat' || isDownbeat;
            if (shouldFire) {
              this.firePadAt(p.index, fireTime);
            }
          }

          this.beatIndex = (this.beatIndex + 1) % 4;
          if (this.beatIndex === 0) this.barCount++;
          this.nextBeatCtx += beatDur;
          this.emit();
        }
      }, 25);
    }

    if (this.analyzeTimer === null) {
      this.analyzeTimer = window.setInterval(() => {
        if (!this.running || this.ring.isFrozen) return;
        const analysis = analyzeTapeLookahead(
          this.ring,
          this.playheadSampleAbs,
          this.masterBpm,
        );
        this.lastBeatAnalysis = analysis;
        if (this.autoBpm && analysis.confidence >= 0.34) {
          // Smoothly track detected radio BPM (holds steady if user retunes to speech/AM!)
          const blended =
            Math.abs(analysis.bpm - this.masterBpm) > 8
              ? analysis.bpm
              : this.masterBpm * 0.6 + analysis.bpm * 0.4;
          const rounded = Math.round(blended * 10) / 10;
          if (Math.abs(rounded - this.masterBpm) >= 0.1) {
            this.masterBpm = rounded;
            this.onMasterBpmChanged();
          }
        }
        this.emit();
      }, 1_400);
    }
  }

  getSnapshot(): DjEngineSnapshot {
    const now = this.ctx?.currentTime ?? 0;
    const decks = this.decks.map((d, i) => {
      let playheadNorm = d.playheadNorm;
      const ch = this.deckNodes[i];
      if (d.playing && ch && ch.loopDurationSec > 0 && now >= ch.startedAtCtx) {
        playheadNorm = ((now - ch.startedAtCtx) % ch.loopDurationSec) / ch.loopDurationSec;
      }
      return { ...d, playheadNorm };
    });

    return {
      running: this.running,
      sampleRate: this.ring.sampleRate,
      masterBpm: this.masterBpm,
      autoBpm: this.autoBpm,
      detectedBpm: this.lastBeatAnalysis.bpm,
      detectedConfidence: this.lastBeatAnalysis.confidence,
      beatIndex: (this.beatIndex + 3) % 4, // Display the beat that just hit
      barCount: this.barCount,
      launchQuantise: this.launchQuantise,
      bufferedSeconds: this.ring.bufferedSeconds,
      activeDelaySeconds: this.activeDelaySamples / this.ring.sampleRate,
      lookaheadReadyRatio: Math.min(1, this.ring.totalSamplesWritten / Math.max(1, this.activeDelaySamples)),
      tapeFrozen: this.ring.isFrozen,
      tapeMonitor: this.tapeMonitor,
      radioVolume: this.radioVolume,
      radioMuted: this.radioMuted,
      radioFilterNorm: this.radioFilterNorm,
      crossfader: this.crossfader,
      activeFx: { ...this.activeFx },
      recordingMix: this.recordingMix,
      recordingMixSec: this.recTotalFrames / this.ring.sampleRate,
      decks,
      pads: this.pads.map((p) => ({ ...p })),
      vuLevels: {
        radio: this.readVu(this.tapeAnalyser),
        decks: [
          this.readVu(this.deckNodes[0]?.analyser ?? null),
          this.readVu(this.deckNodes[1]?.analyser ?? null),
          this.readVu(this.deckNodes[2]?.analyser ?? null),
          this.readVu(this.deckNodes[3]?.analyser ?? null),
        ],
        masterL: this.readVu(this.masterAnalyserL),
        masterR: this.readVu(this.masterAnalyserR),
      },
    };
  }

  async suspend(): Promise<void> {
    this.stopAudition();
    this.stopAllDecks();
    if (this.clockTimer !== null) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
    if (this.analyzeTimer !== null) {
      window.clearInterval(this.analyzeTimer);
      this.analyzeTimer = null;
    }
    this.running = false;
    this.tapeWorklet?.port.postMessage('clear');
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
    this.emit();
  }

  async dispose(): Promise<void> {
    await this.suspend();
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    for (const u of this.blobUrls) URL.revokeObjectURL(u);
    this.blobUrls = [];
  }
}
