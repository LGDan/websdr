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
  rotateSamplesCircular,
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
export type DjCueMode = 'off' | 'device' | 'split';
export type DjAudioRoute = 'none' | 'monitor' | 'both' | 'live';
export type DjPadDownMode = 'retrigger' | 'oneshot' | 'toggle' | 'loop' | 'loop_toggle';
export type DjPadUpMode = 'continue' | 'stop' | 'finish';
export type DjSliceMode = '1' | '2' | '4' | '8' | '16' | '32' | '64' | 'grid' | 'transients';

export interface DjAudioOutputDevice {
  deviceId: string;
  label: string;
}

export interface DjPadImportResult {
  loaded: Array<{ padIndex: number; padLabel: string; clipName: string }>;
  failed: string[];
  skippedFull: number;
}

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
  /** User-editable Beat Grid BPM (initialized to detectedBpm, can be manually remapped). */
  gridBpm: number;
  /** Raw sample index of Beat 1.1 on rawSamples for visual grid & handle snapping. */
  gridOffsetSamples: number;
  transientSamples: number[];
  /** Target musical length in beats (e.g. 1, 2, 4, 8, 16, 32) or null for Free/Unmapped. */
  targetBeats: number | null;
  warpMode: DjWarpMode;
  /** Circular phase rotation in [-0.5, +0.5] to slip loop alignment against other decks. */
  rotationNorm: number;
  /** Natural 1.0x trimmed + crossfaded PCM (original recorded speed/pitch — never stretched!). */
  nativeSamples: Float32Array;
  /** Cached unrotated performance PCM (warped to Master BPM when mapped & synced). */
  baseRenderedSamples: Float32Array;
  /** Final playback PCM (circularly rotated by rotationNorm) + playbackRate. */
  renderedSamples: Float32Array;
  playbackRate: number;
  /** Compact 96-bin waveform peak preview for mini deck/pad rendering. */
  previewPeaks: Float32Array;
}

export interface DjDeckState {
  index: number; // 0..3
  clip: DjClipData | null;
  playing: boolean;
  armed: 'start' | 'stop' | null;
  loop: boolean;
  sync: boolean;
  /** Per-deck quantised start (next bar/beat) & finish-to-end stop (default true). */
  quantise: boolean;
  volume: number; // 0..1.2
  /** Explicit 4-way audio output routing: None, Monitor (Cue), Both, or Live (Main). */
  route: DjAudioRoute;
  solo: boolean;
  filterNorm: number; // -1 (LPF) .. 0 (flat) .. +1 (HPF)
  playheadNorm: number; // 0..1 live loop progress
}

export interface DjPadSlot {
  index: number; // 0..(padRows*padCols - 1)
  label: string; // A1..H8
  clip: DjClipData | null;
  playing: boolean;
  armed: boolean;
  downMode: DjPadDownMode;
  upMode: DjPadUpMode;
  /** Explicit 4-way audio output routing: None, Monitor (Cue), Both, or Live (Main). */
  route: DjAudioRoute;
}

export interface DjPadDefaults {
  downMode: DjPadDownMode;
  upMode: DjPadUpMode;
  route: DjAudioRoute;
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
  radioRoute: DjAudioRoute;
  radioFilterNorm: number;
  crossfader: number; // 0 = Radio, 0.5 = 50/50, 1 = Loops
  cueMode: DjCueMode;
  cueVolume: number;
  cueMix: number; // 0 = Cue Only, 0.5 = 50/50 Cue+Master, 1 = Master Only
  cueDeviceId: string;
  masterDeviceId: string;
  supportsSetSinkId: boolean;
  supportsMasterSinkId: boolean;
  cueError: string | null;
  activeFx: Record<DjFxType, boolean>;
  recordingMix: boolean;
  recordingMixSec: number;
  decks: DjDeckState[];
  pads: DjPadSlot[];
  padRows: number;
  padCols: number;
  padDefaults: DjPadDefaults;
  padQuantise: boolean;
  vuLevels: {
    radio: number;
    decks: [number, number, number, number];
    masterL: number;
    masterR: number;
  };
}

function makePadLabel(index: number, cols: number): string {
  const row = Math.floor(index / Math.max(1, cols));
  const col = index % Math.max(1, cols);
  return `${String.fromCharCode(65 + Math.min(25, row))}${col + 1}`;
}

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
  cueSend: GainNode;
  analyser: AnalyserNode;
  source: AudioBufferSourceNode | null;
  startedAtCtx: number;
  loopDurationSec: number;
  playbackRate: number;
}

interface PadAudioChannel {
  input: GainNode;
  liveSend: GainNode;
  cueSend: GainNode;
}

export class RadioDjEngine {
  readonly ring: DjTapeRingBuffer;
  private ctx: AudioContext | null = null;
  private tapeWorklet: AudioWorkletNode | null = null;
  private tapeFilter: BiquadFilterNode | null = null;
  private tapeGain: GainNode | null = null;
  private radioCueSend: GainNode | null = null;
  private tapeAnalyser: AnalyserNode | null = null;
  private radioXfadeGain: GainNode | null = null;
  private loopsBusGain: GainNode | null = null;
  private loopsXfadeGain: GainNode | null = null;
  private masterFilter: BiquadFilterNode | null = null;
  private masterGateGain: GainNode | null = null;
  private dubDelay: DelayNode | null = null;
  private dubWetGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private normalOutGain: GainNode | null = null;
  private splitOutGain: GainNode | null = null;
  private cuePflBus: GainNode | null = null;
  private cuePflLevel: GainNode | null = null;
  private cueMasterSend: GainNode | null = null;
  private cueSumGain: GainNode | null = null;
  private cueDeviceOutGain: GainNode | null = null;
  private cueMediaDest: MediaStreamAudioDestinationNode | null = null;
  private cueAudioEl: HTMLAudioElement | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private recorderWorklet: AudioWorkletNode | null = null;
  private blobUrls: string[] = [];

  private deckNodes: DeckAudioChannel[] = [];
  private padNodes: PadAudioChannel[] = [];
  private padVoices = new Map<
    number,
    Set<{ src: AudioBufferSourceNode; gain: GainNode }>
  >();
  private padHeld = new Set<number>();
  private padQuantise = false;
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
  /**
   * Persistent absolute sample anchor for Bar 1.1 on the 60s tape.
   * Kept stable once locked (never overwritten randomly by lookahead re-scans)
   * so bright bar lines & dim beat lines NEVER jump or swap places!
   */
  private gridAnchorSampleAbs: number | null = null;
  private beatIndex = 0;
  private barCount = 0;
  private nextBeatCtx = 0;
  private launchQuantise: DjLaunchQuantise = 'bar';
  private activeDelaySamples: number;
  private tapeMonitor = true;
  private radioVolume = 0.85;
  private radioRoute: DjAudioRoute = 'live';
  private radioFilterNorm = 0;
  private crossfader = 0.5;
  private masterVolume = 0.85;
  private masterMuted = false;
  private cueMode: DjCueMode = 'off';
  private cueVolume = 0.85;
  private cueMix = 0; // Pure Monitor Bus by default — zero accidental Live bleed!
  private cueDeviceId = '';
  private masterDeviceId = '';
  private cueError: string | null = null;

  private activeFx: Record<DjFxType, boolean> = {
    repeat: false,
    brake: false,
    delay: false,
    wash: false,
  };

  private decks: DjDeckState[];
  private pads: DjPadSlot[];
  private hiddenPads = new Map<number, DjPadSlot>();
  private padRows = 3;
  private padCols = 4;
  private padDefaults: DjPadDefaults = {
    downMode: 'retrigger',
    upMode: 'continue',
    route: 'live',
  };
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
      quantise: true,
      volume: 0.9,
      route: 'live' as DjAudioRoute,
      solo: false,
      filterNorm: 0,
      playheadNorm: 0,
    }));

    this.pads = Array.from({ length: this.padRows * this.padCols }, (_, index) => ({
      index,
      label: makePadLabel(index, this.padCols),
      clip: null,
      playing: false,
      armed: false,
      downMode: this.padDefaults.downMode,
      upMode: this.padDefaults.upMode,
      route: this.padDefaults.route,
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

  /** Stable Bar-1.1 absolute sample anchor for drawing non-jumping beat grids on the tape. */
  get tapeGridAnchorSampleAbs(): number {
    return this.gridAnchorSampleAbs ?? 0;
  }

  /** Snaps Bar 1.1 of the tape beat grid directly to the current playhead (and aligns Master Beat 1). */
  setGridAnchorToPlayhead(alignMasterBeat = true): void {
    this.gridAnchorSampleAbs = this.playheadSampleAbs;
    if (alignMasterBeat && this.ctx) {
      this.beatIndex = 1; // Beat 1 just hit now; next scheduled tick is beat 2
      this.nextBeatCtx = this.ctx.currentTime + 60 / this.masterBpm;
    }
    this.emit();
  }

  /** Smoothly nudges the tape beat grid phase by `deltaSamples` (positive shifts grid right/later). */
  nudgeGridAnchorSamples(deltaSamples: number): void {
    const base = this.gridAnchorSampleAbs ?? this.playheadSampleAbs;
    this.gridAnchorSampleAbs = Math.round(base + deltaSamples);
    this.emit();
  }

  /** Shifts which beat is highlighted as Bar 1 (`±1` beat) without changing beat alignment. */
  shiftGridDownbeat(deltaBeats: number): void {
    const spb = (60 / Math.max(45, this.masterBpm)) * this.ring.sampleRate;
    this.nudgeGridAnchorSamples(Math.round(deltaBeats * spb));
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
      const radioCueSend = ctx.createGain();
      radioCueSend.gain.value = 0;
      const tapeAnalyser = ctx.createAnalyser();
      tapeAnalyser.fftSize = 256;

      // Pre-fader Cue Bus + Split-Mono Merger
      const cuePflBus = ctx.createGain();
      cuePflBus.gain.value = 1;
      const cuePflLevel = ctx.createGain();
      const cueMasterSend = ctx.createGain();
      const cueSumGain = ctx.createGain();
      const cueDeviceOutGain = ctx.createGain();
      cueDeviceOutGain.gain.value = 0;

      const cueMediaDest = ctx.createMediaStreamDestination();
      cuePflBus.connect(cuePflLevel);
      cuePflLevel.connect(cueSumGain);
      cueMasterSend.connect(cueSumGain);
      cueSumGain.connect(cueDeviceOutGain);
      cueDeviceOutGain.connect(cueMediaDest);

      // Normal Stereo Output vs Split-Mono (L = Master, R = Cue Headphones)
      const normalOutGain = ctx.createGain();
      normalOutGain.gain.value = 1;

      const splitMasterMono = ctx.createGain();
      splitMasterMono.channelCount = 1;
      splitMasterMono.channelCountMode = 'explicit';
      splitMasterMono.channelInterpretation = 'speakers';

      const splitCueMono = ctx.createGain();
      splitCueMono.channelCount = 1;
      splitCueMono.channelCountMode = 'explicit';
      splitCueMono.channelInterpretation = 'speakers';

      const splitMerger = ctx.createChannelMerger(2);
      const splitOutGain = ctx.createGain();
      splitOutGain.gain.value = 0;

      tapeWorklet.connect(tapeFilter);
      tapeFilter.connect(tapeGain);
      tapeFilter.connect(radioCueSend);
      radioCueSend.connect(cuePflBus);
      tapeGain.connect(tapeAnalyser);
      tapeGain.connect(radioXfade);

      // 4 Loop Deck channels
      this.deckNodes = [0, 1, 2, 3].map(() => {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 20_000;
        filter.Q.value = 0.7;
        const gain = ctx.createGain();
        const cueSend = ctx.createGain();
        cueSend.gain.value = 0;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        filter.connect(gain);
        filter.connect(cueSend);
        cueSend.connect(cuePflBus);
        gain.connect(analyser);
        gain.connect(loopsBus);
        return {
          filter,
          gain,
          cueSend,
          analyser,
          source: null,
          startedAtCtx: 0,
          loopDurationSec: 1,
          playbackRate: 1,
        };
      });

      // Dynamic Sample Pad channels (each with independent Live + Monitor Cue routing)
      this.padNodes = [];
      for (let i = 0; i < this.pads.length; i++) {
        const input = ctx.createGain();
        input.gain.value = 1;
        const liveSend = ctx.createGain();
        liveSend.gain.value = 1;
        const cueSend = ctx.createGain();
        cueSend.gain.value = 0;
        input.connect(liveSend);
        input.connect(cueSend);
        liveSend.connect(loopsBus);
        cueSend.connect(cuePflBus);
        this.padNodes.push({ input, liveSend, cueSend });
      }

      loopsBus.connect(loopsXfade);

      radioXfade.connect(masterFilter);
      loopsXfade.connect(masterFilter);

      masterFilter.connect(masterGateGain);
      masterGateGain.connect(limiter);
      masterGateGain.connect(dubDelay);
      dubWetGain.connect(limiter);

      limiter.connect(masterGain);
      limiter.connect(cueMasterSend);
      masterGain.connect(recorder);
      recorder.connect(normalOutGain);
      normalOutGain.connect(ctx.destination);

      // Split-L/R monitoring route (L = Master, R = Cue)
      limiter.connect(splitMasterMono);
      cueSumGain.connect(splitCueMono);
      splitMasterMono.connect(splitMerger, 0, 0);
      splitCueMono.connect(splitMerger, 0, 1);
      splitMerger.connect(splitOutGain);
      splitOutGain.connect(ctx.destination);

      masterGain.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);

      this.tapeWorklet = tapeWorklet;
      this.tapeFilter = tapeFilter;
      this.tapeGain = tapeGain;
      this.radioCueSend = radioCueSend;
      this.tapeAnalyser = tapeAnalyser;
      this.radioXfadeGain = radioXfade;
      this.loopsBusGain = loopsBus;
      this.loopsXfadeGain = loopsXfade;
      this.masterFilter = masterFilter;
      this.masterGateGain = masterGateGain;
      this.dubDelay = dubDelay;
      this.dubWetGain = dubWetGain;
      this.masterGain = masterGain;
      this.normalOutGain = normalOutGain;
      this.splitOutGain = splitOutGain;
      this.cuePflBus = cuePflBus;
      this.cuePflLevel = cuePflLevel;
      this.cueMasterSend = cueMasterSend;
      this.cueSumGain = cueSumGain;
      this.cueDeviceOutGain = cueDeviceOutGain;
      this.cueMediaDest = cueMediaDest;
      this.masterAnalyserL = analyserL;
      this.masterAnalyserR = analyserR;
      this.recorderWorklet = recorder;

      this.applyMixerGains();
      this.applyCueRouting();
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
    this.applyCueRouting();
  }

  setRadioRoute(route: DjAudioRoute): void {
    this.radioRoute = route;
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  setDeckRoute(deckIdx: number, route: DjAudioRoute): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.route = route;
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  setCueVolume(vol: number): void {
    this.cueVolume = Math.max(0, Math.min(1.2, vol));
    this.applyCueRouting();
    this.emit();
  }

  setCueMix(mix: number): void {
    this.cueMix = Math.max(0, Math.min(1, mix));
    this.applyCueRouting();
    this.emit();
  }

  async setCueMode(mode: DjCueMode): Promise<void> {
    this.cueError = null;
    this.cueMode = mode;
    await this.ensureStarted();
    if (mode === 'device') {
      await this.ensureCueAudioElement();
    } else if (this.cueAudioEl) {
      this.cueAudioEl.pause();
    }
    this.applyCueRouting();
    this.emit();
  }

  async setCueOutputDevice(deviceId: string): Promise<void> {
    this.cueError = null;
    this.cueDeviceId = deviceId;
    await this.ensureStarted();
    await this.ensureCueAudioElement();
    if (this.cueAudioEl) {
      const el = this.cueAudioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      if (typeof el.setSinkId === 'function') {
        try {
          await el.setSinkId(deviceId);
        } catch (err) {
          this.cueError = err instanceof Error ? err.message : String(err);
        }
      } else {
        this.cueError = 'This browser does not support setSinkId — try Split L/R mode.';
      }
    }
    this.applyCueRouting();
    this.emit();
  }

  async setMasterOutputDevice(deviceId: string): Promise<void> {
    this.cueError = null;
    this.masterDeviceId = deviceId;
    await this.ensureStarted();
    const ctx = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (ctx && typeof ctx.setSinkId === 'function') {
      try {
        await ctx.setSinkId(deviceId);
      } catch (err) {
        this.cueError = err instanceof Error ? err.message : String(err);
      }
    }
    this.emit();
  }

  /**
   * Lists available OS audio output devices.
   * When `requestPermission` is true, requests a one-shot mic permission (and immediately stops
   * the track) so Chromium reveals real device labels and non-default output IDs.
   */
  async listAudioOutputDevices(requestPermission = false): Promise<DjAudioOutputDevice[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    if (requestPermission) {
      try {
        const md = navigator.mediaDevices as MediaDevices & {
          selectAudioOutput?: () => Promise<MediaDeviceInfo>;
        };
        if (typeof md.selectAudioOutput === 'function') {
          await md.selectAudioOutput();
        } else if (typeof navigator.mediaDevices.getUserMedia === 'function') {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          for (const t of stream.getTracks()) t.stop();
        }
      } catch (err) {
        this.cueError = err instanceof Error ? err.message : String(err);
        this.emit();
      }
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput');
    return outputs.map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || (d.deviceId === 'default' ? 'System Default Output' : `Audio Output ${idx + 1}`),
    }));
  }

  private async ensureCueAudioElement(): Promise<void> {
    if (!this.cueMediaDest) return;
    if (!this.cueAudioEl) {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.srcObject = this.cueMediaDest.stream;
      this.cueAudioEl = el;
    }
    const el = this.cueAudioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (this.cueDeviceId && typeof el.setSinkId === 'function') {
      try {
        await el.setSinkId(this.cueDeviceId);
      } catch (err) {
        this.cueError = err instanceof Error ? err.message : String(err);
      }
    }
    try {
      await el.play();
    } catch {
      // autoplay blocked until next user gesture
    }
  }

  private applyCueRouting(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const cueActive = this.cueMode !== 'off';

    if (this.radioCueSend) {
      const toMon = this.radioRoute === 'monitor' || this.radioRoute === 'both';
      const g = cueActive && toMon && this.tapeMonitor ? this.radioVolume : 0;
      this.radioCueSend.gain.setTargetAtTime(g, now, 0.015);
    }
    for (let i = 0; i < this.decks.length; i++) {
      const d = this.decks[i];
      const ch = this.deckNodes[i];
      if (ch?.cueSend) {
        const toMon = d.route === 'monitor' || d.route === 'both';
        ch.cueSend.gain.setTargetAtTime(cueActive && toMon ? d.volume : 0, now, 0.015);
      }
    }
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i];
      const ch = this.padNodes[i];
      if (ch?.cueSend) {
        const toMon = p.route === 'monitor' || p.route === 'both';
        ch.cueSend.gain.setTargetAtTime(cueActive && toMon ? 1 : 0, now, 0.015);
      }
    }

    // Cue <-> Master blend in headphones (default cueMix=0 -> 100% Monitor Bus, 0% Live bleed)
    const pflGain = cueActive ? Math.cos(this.cueMix * Math.PI * 0.5) : 0;
    const mstGain = cueActive ? Math.sin(this.cueMix * Math.PI * 0.5) : 0;
    this.cuePflLevel?.gain.setTargetAtTime(pflGain, now, 0.015);
    this.cueMasterSend?.gain.setTargetAtTime(mstGain, now, 0.015);
    this.cueSumGain?.gain.setTargetAtTime(cueActive ? this.cueVolume : 0, now, 0.015);

    const isSplit = this.cueMode === 'split';
    const isDevice = this.cueMode === 'device';
    this.normalOutGain?.gain.setTargetAtTime(isSplit ? 0 : 1, now, 0.015);
    this.splitOutGain?.gain.setTargetAtTime(
      isSplit ? (this.masterMuted ? 0 : this.masterVolume) : 0,
      now,
      0.015,
    );
    this.cueDeviceOutGain?.gain.setTargetAtTime(isDevice ? 1 : 0, now, 0.015);
  }

  setRadioVolume(vol: number): void {
    this.radioVolume = Math.max(0, Math.min(1.2, vol));
    this.applyMixerGains();
    this.applyCueRouting();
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
    const clamped = Math.max(45, Math.min(240, Math.round(bpm * 10) / 10));
    if (Math.abs(clamped - this.masterBpm) < 0.05) return;
    // Keep the beat grid anchored near the current playhead when changing BPM so
    // the beat lines pivot cleanly around NOW instead of flying sideways!
    if (this.gridAnchorSampleAbs !== null) {
      const oldSpb = (60 / this.masterBpm) * this.ring.sampleRate;
      const playhead = this.playheadSampleAbs;
      const barsFromAnchor = Math.round((playhead - this.gridAnchorSampleAbs) / (oldSpb * 4));
      this.gridAnchorSampleAbs = Math.round(this.gridAnchorSampleAbs + barsFromAnchor * oldSpb * 4);
    }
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
    // Anchor Beat 1.1 on the first tap of a new tap sequence so grid aligns right to your taps
    if (this.tapTimesMs.length === 1) {
      this.gridAnchorSampleAbs = this.playheadSampleAbs;
    }
    if (this.tapTimesMs.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this.tapTimesMs.length; i++) {
        sum += this.tapTimesMs[i] - this.tapTimesMs[i - 1];
      }
      const avgMs = sum / (this.tapTimesMs.length - 1);
      if (avgMs > 250 && avgMs < 1500) {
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

    // 1. Always build natural 1.0x speed/pitch trimmed buffer first
    const nativeBuilt = buildQuantisedLoopBuffer({
      rawSamples,
      sampleRate: this.ring.sampleRate,
      trimStart,
      trimEnd,
      fadeMs,
      zeroCrossSnap,
      targetBeats: null,
      masterBpm: this.masterBpm,
      warpMode,
    });

    // 2. Build performance buffer (only warps if targetBeats is explicitly mapped!)
    const perfBuilt =
      targetBeats && targetBeats > 0
        ? buildQuantisedLoopBuffer({
            rawSamples,
            sampleRate: this.ring.sampleRate,
            trimStart,
            trimEnd,
            fadeMs,
            zeroCrossSnap,
            targetBeats,
            masterBpm: this.masterBpm,
            warpMode,
          })
        : nativeBuilt;

    const nativeDurSec = Math.max(0.05, nativeBuilt.samples.length / this.ring.sampleRate);
    const initialGridBpm =
      targetBeats && targetBeats > 0
        ? Math.round(((targetBeats * 60) / nativeDurSec) * 10) / 10
        : analysis.bpm;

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
      gridBpm: initialGridBpm,
      gridOffsetSamples: trimStart,
      transientSamples: analysis.transientSamples.map((s) => s + trimStart),
      targetBeats,
      warpMode,
      rotationNorm: 0,
      nativeSamples: nativeBuilt.samples,
      baseRenderedSamples: perfBuilt.samples,
      renderedSamples: perfBuilt.samples,
      playbackRate: perfBuilt.playbackRate,
      previewPeaks: computePreviewPeaks(perfBuilt.samples),
    };

    return clip;
  }

  /**
   * Computes the exact `[startSampleAbs, endSampleAbs)` range that an Instant Beat Grab
   * of `beats` will capture (snapped to the nearest beat-grid line near the playhead).
   */
  getInstantGrabWindow(beats: number): { startSampleAbs: number; endSampleAbs: number } {
    const durSec = (beats * 60) / Math.max(45, this.masterBpm);
    const lenSamples = Math.round(durSec * this.ring.sampleRate);
    let endAbs = this.playheadSampleAbs;
    if (this.gridAnchorSampleAbs !== null || this.lastBeatAnalysis.confidence >= 0.28) {
      const spb = (60 / Math.max(45, this.masterBpm)) * this.ring.sampleRate;
      const anchor = this.gridAnchorSampleAbs ?? this.lastBeatAnalysis.anchorSampleAbs;
      const nBeats = Math.round((endAbs - anchor) / spb);
      const snapped = Math.round(anchor + nBeats * spb);
      if (
        snapped <= this.ring.totalSamplesWritten &&
        snapped >= this.ring.oldestSampleAbs + lenSamples
      ) {
        endAbs = snapped;
      }
    }
    return { startSampleAbs: endAbs - lenSamples, endSampleAbs: endAbs };
  }

  /** Instant beat-quantised grab directly behind the playhead! */
  grabBeatsBehindPlayhead(
    beats: number,
    targetDeckIdx: number,
    autoLaunch = true,
  ): DjClipData | null {
    const { startSampleAbs, endSampleAbs } = this.getInstantGrabWindow(beats);
    const clip = this.captureSliceFromTape({
      startSampleAbs,
      endSampleAbs,
      targetBeats: beats,
    });
    if (!clip) return null;

    this.loadClipToDeck(targetDeckIdx, clip, autoLaunch);
    // Also stash a copy into the first empty pad so you never lose it
    const emptyPad = this.pads.find((p) => !p.clip);
    if (emptyPad) {
      emptyPad.clip = clip;
      emptyPad.downMode = this.padDefaults.downMode;
      emptyPad.upMode = this.padDefaults.upMode;
      emptyPad.route = this.padDefaults.route;
      this.applyMixerGains();
      this.applyCueRouting();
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
    const wasEmpty = !p.clip;
    p.clip = clip;
    if (wasEmpty) {
      p.downMode = this.padDefaults.downMode;
      p.upMode = this.padDefaults.upMode;
      p.route = this.padDefaults.route;
      this.applyMixerGains();
      this.applyCueRouting();
    }
    this.emit();
  }

  /**
   * Decodes one or more dropped/selected WAV (or browser-supported audio) files
   * and loads them into the Sample Pad Bank at natural 1.0x original speed/pitch.
   * When `targetPadIdx` is given, the first file loads directly into that pad (replacing
   * any existing clip) and additional files spill into the next empty pads.
   */
  async importAudioFilesToPads(
    files: File[],
    targetPadIdx?: number,
  ): Promise<DjPadImportResult> {
    const result: DjPadImportResult = { loaded: [], failed: [], skippedFull: 0 };
    if (files.length === 0) return result;

    await this.ensureStarted();
    const ctx = this.ctx;
    if (!ctx) return result;

    const findNextEmptyPad = (startAfter: number): number => {
      for (let off = 0; off < this.pads.length; off++) {
        const idx = (startAfter + 1 + off) % this.pads.length;
        if (!this.pads[idx].clip) return idx;
      }
      return -1;
    };

    let lastSlot = targetPadIdx !== undefined ? targetPadIdx : -1;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const padIdx =
        i === 0 && targetPadIdx !== undefined && this.pads[targetPadIdx]
          ? targetPadIdx
          : findNextEmptyPad(lastSlot);

      if (padIdx < 0) {
        result.skippedFull += files.length - i;
        break;
      }

      try {
        const arrayBuf = await file.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        const sampleRate = audioBuf.sampleRate;
        // Cap single imported sample at 120s to protect memory
        const maxLen = Math.round(sampleRate * 120);
        const len = Math.min(audioBuf.length, maxLen);
        if (len < 32) {
          result.failed.push(file.name);
          continue;
        }

        const rawSamples = new Float32Array(len);
        const numCh = audioBuf.numberOfChannels;
        if (numCh === 1) {
          rawSamples.set(audioBuf.getChannelData(0).subarray(0, len));
        } else {
          const inv = 1 / numCh;
          for (let ch = 0; ch < numCh; ch++) {
            const chData = audioBuf.getChannelData(ch);
            for (let s = 0; s < len; s++) {
              rawSamples[s] += chData[s] * inv;
            }
          }
        }

        const analysis = analyzeCapturedClip(rawSamples, sampleRate, this.masterBpm);
        const seq = this.clipSeq++;
        const color = CLIP_COLORS[(seq - 1) % CLIP_COLORS.length];
        const dotIdx = file.name.lastIndexOf('.');
        const baseName =
          (dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name).trim() || `WAV Sample #${seq}`;
        const ext =
          dotIdx > 0 && dotIdx < file.name.length - 1
            ? file.name.slice(dotIdx + 1).toUpperCase().slice(0, 6)
            : 'WAV';

        const nativeCopy = new Float32Array(rawSamples);
        const clip: DjClipData = {
          id: `dj-clip-${seq}-${Date.now()}`,
          name: baseName,
          color,
          sourceFreqHz: 0,
          sourceMode: ext,
          sampleRate,
          rawSamples,
          trimStart: 0,
          trimEnd: len,
          fadeMs: 0,
          zeroCrossSnap: false,
          detectedBpm: analysis.bpm,
          detectedConfidence: analysis.confidence,
          gridBpm: analysis.bpm,
          gridOffsetSamples: 0,
          transientSamples: analysis.transientSamples,
          targetBeats: null,
          warpMode: 'stretch',
          rotationNorm: 0,
          nativeSamples: nativeCopy,
          baseRenderedSamples: nativeCopy,
          renderedSamples: nativeCopy,
          playbackRate: 1,
          previewPeaks: computePreviewPeaks(nativeCopy),
        };

        const pad = this.pads[padIdx];
        const wasEmpty = !pad.clip;
        this.stopPadVoices(padIdx, true);
        this.padHeld.delete(padIdx);
        pad.clip = clip;
        if (wasEmpty) {
          pad.downMode = this.padDefaults.downMode;
          pad.upMode = this.padDefaults.upMode;
          pad.route = this.padDefaults.route;
        }
        pad.playing = false;
        pad.armed = false;
        lastSlot = padIdx;

        result.loaded.push({
          padIndex: padIdx,
          padLabel: pad.label,
          clipName: clip.name,
        });
      } catch {
        result.failed.push(file.name);
      }
    }

    if (result.loaded.length > 0) {
      this.applyMixerGains();
      this.applyCueRouting();
      this.emit();
    }
    return result;
  }

  clearPad(padIdx: number): void {
    const p = this.pads[padIdx];
    if (!p) return;
    this.stopPadVoices(padIdx, true);
    this.padHeld.delete(padIdx);
    p.clip = null;
    p.downMode = this.padDefaults.downMode;
    p.upMode = this.padDefaults.upMode;
    p.route = this.padDefaults.route;
    p.playing = false;
    p.armed = false;
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  /**
   * Moves a pad's sample (and its Down/Up modes + output routing) into an empty slot,
   * or swaps two occupied pads when dropped onto an already-filled slot.
   */
  moveOrSwapPad(fromIdx: number, toIdx: number): void {
    if (fromIdx === toIdx) return;
    const src = this.pads[fromIdx];
    const dst = this.pads[toIdx];
    if (!src || !dst || !src.clip) return;

    this.stopPadVoices(fromIdx, true);
    this.stopPadVoices(toIdx, true);
    this.padHeld.delete(fromIdx);
    this.padHeld.delete(toIdx);

    if (!dst.clip) {
      dst.clip = src.clip;
      dst.downMode = src.downMode;
      dst.upMode = src.upMode;
      dst.route = src.route;
      dst.playing = false;
      dst.armed = false;

      src.clip = null;
      src.downMode = this.padDefaults.downMode;
      src.upMode = this.padDefaults.upMode;
      src.route = this.padDefaults.route;
      src.playing = false;
      src.armed = false;
    } else {
      const tmpClip = dst.clip;
      const tmpDown = dst.downMode;
      const tmpUp = dst.upMode;
      const tmpRoute = dst.route;

      dst.clip = src.clip;
      dst.downMode = src.downMode;
      dst.upMode = src.upMode;
      dst.route = src.route;
      dst.playing = false;
      dst.armed = false;

      src.clip = tmpClip;
      src.downMode = tmpDown;
      src.upMode = tmpUp;
      src.route = tmpRoute;
      src.playing = false;
      src.armed = false;
    }

    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  private ensurePadAudioNodes(count: number): void {
    if (!this.ctx || !this.loopsBusGain || !this.cuePflBus) return;
    while (this.padNodes.length < count) {
      const input = this.ctx.createGain();
      input.gain.value = 1;
      const liveSend = this.ctx.createGain();
      liveSend.gain.value = 1;
      const cueSend = this.ctx.createGain();
      cueSend.gain.value = 0;
      input.connect(liveSend);
      input.connect(cueSend);
      liveSend.connect(this.loopsBusGain);
      cueSend.connect(this.cuePflBus);
      this.padNodes.push({ input, liveSend, cueSend });
    }
  }

  /** Resizes the Sample Pad Bank (1..8 rows x 1..8 cols) non-destructively. */
  setPadGridSize(rows: number, cols: number): void {
    const r = Math.max(1, Math.min(8, Math.round(rows)));
    const c = Math.max(1, Math.min(8, Math.round(cols)));
    if (r === this.padRows && c === this.padCols) return;

    const oldCount = this.pads.length;
    const newCount = r * c;
    this.padRows = r;
    this.padCols = c;

    if (newCount < oldCount) {
      for (let i = newCount; i < oldCount; i++) {
        this.stopPadVoices(i, true);
        this.padHeld.delete(i);
        const slot = this.pads[i];
        slot.playing = false;
        slot.armed = false;
        if (slot.clip) {
          this.hiddenPads.set(i, slot);
        }
      }
      this.pads.length = newCount;
    } else if (newCount > oldCount) {
      for (let i = oldCount; i < newCount; i++) {
        const restored = this.hiddenPads.get(i);
        if (restored) {
          this.hiddenPads.delete(i);
          this.pads.push({
            ...restored,
            index: i,
            label: makePadLabel(i, c),
            playing: false,
            armed: false,
          });
        } else {
          this.pads.push({
            index: i,
            label: makePadLabel(i, c),
            clip: null,
            playing: false,
            armed: false,
            downMode: this.padDefaults.downMode,
            upMode: this.padDefaults.upMode,
            route: this.padDefaults.route,
          });
        }
      }
    }

    for (let i = 0; i < this.pads.length; i++) {
      this.pads[i].index = i;
      this.pads[i].label = makePadLabel(i, c);
    }

    this.ensurePadAudioNodes(this.pads.length);
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  /** Updates default trigger & routing settings for newly added samples (and optionally all existing pads). */
  setPadDefaults(partial: Partial<DjPadDefaults>, applyToExisting = false): void {
    this.padDefaults = { ...this.padDefaults, ...partial };
    for (const p of this.pads) {
      if (applyToExisting || !p.clip) {
        p.downMode = this.padDefaults.downMode;
        p.upMode = this.padDefaults.upMode;
        p.route = this.padDefaults.route;
      }
    }
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  setPadQuantise(enabled: boolean): void {
    this.padQuantise = enabled;
    this.emit();
  }

  setPadModes(
    target: number | 'all',
    partial: { downMode?: DjPadDownMode; upMode?: DjPadUpMode },
  ): void {
    const list = target === 'all' ? this.pads : this.pads[target] ? [this.pads[target]] : [];
    for (const p of list) {
      if (partial.downMode !== undefined) p.downMode = partial.downMode;
      if (partial.upMode !== undefined) p.upMode = partial.upMode;
    }
    this.emit();
  }

  setPadRoute(target: number | 'all', route: DjAudioRoute): void {
    const list = target === 'all' ? this.pads : this.pads[target] ? [this.pads[target]] : [];
    for (const p of list) {
      p.route = route;
    }
    this.applyMixerGains();
    this.applyCueRouting();
    this.emit();
  }

  stopAllPads(): void {
    for (const p of this.pads) {
      this.stopPadVoices(p.index, false);
      p.armed = false;
      p.playing = false;
    }
    this.padHeld.clear();
    this.emit();
  }

  /** Updates clip trim / quantise / warp parameters and live-rebuilds its audio buffer. */
  updateClip(
    clipId: string,
    updater: (clip: DjClipData) => Partial<DjClipData>,
    reprocess = true,
  ): DjClipData | null {
    let updated: DjClipData | null = null;
    const apply = (c: DjClipData, deckSync = true): DjClipData => {
      const next: DjClipData = { ...c, ...updater(c) };
      if (reprocess) {
        const nativeBuilt = buildQuantisedLoopBuffer({
          rawSamples: next.rawSamples,
          sampleRate: next.sampleRate,
          trimStart: next.trimStart,
          trimEnd: next.trimEnd,
          fadeMs: next.fadeMs,
          zeroCrossSnap: next.zeroCrossSnap,
          targetBeats: null,
          masterBpm: this.masterBpm,
          warpMode: next.warpMode,
        });
        next.nativeSamples = nativeBuilt.samples;

        const shouldWarp = Boolean(deckSync && next.targetBeats && next.targetBeats > 0);
        const perfBuilt = shouldWarp
          ? buildQuantisedLoopBuffer({
              rawSamples: next.rawSamples,
              sampleRate: next.sampleRate,
              trimStart: next.trimStart,
              trimEnd: next.trimEnd,
              fadeMs: next.fadeMs,
              zeroCrossSnap: next.zeroCrossSnap,
              targetBeats: next.targetBeats,
              masterBpm: this.masterBpm,
              warpMode: next.warpMode,
            })
          : nativeBuilt;

        next.baseRenderedSamples = perfBuilt.samples;
        next.renderedSamples = rotateSamplesCircular(perfBuilt.samples, next.rotationNorm);
        next.playbackRate = perfBuilt.playbackRate;
        next.previewPeaks = computePreviewPeaks(next.renderedSamples);
      }
      return next;
    };

    for (const d of this.decks) {
      if (d.clip?.id === clipId) {
        if (!updated) updated = apply(d.clip, d.sync);
        d.clip = updated;
        if (d.playing) {
          this.launchDeckAt(d.index, this.ctx ? this.ctx.currentTime + 0.015 : 0);
        }
      }
    }
    for (const p of this.pads) {
      if (p.clip?.id === clipId) {
        if (!updated) updated = apply(p.clip, false);
        p.clip = updated;
      }
    }
    if (updated) this.emit();
    return updated;
  }

  /**
   * Circularly rotates a clip's phase in [-0.5, +0.5] without re-running WSOLA,
   * preserving any playing deck's exact lock to the Master Clock!
   */
  setClipRotation(clipId: string, rotationNorm: number): DjClipData | null {
    const clamped = Math.max(-0.5, Math.min(0.5, Math.round(rotationNorm * 200) / 200));
    let updated: DjClipData | null = null;
    const applyRot = (c: DjClipData): DjClipData => {
      const rotated = rotateSamplesCircular(c.baseRenderedSamples, clamped);
      return {
        ...c,
        rotationNorm: clamped,
        renderedSamples: rotated,
        previewPeaks: computePreviewPeaks(rotated),
      };
    };

    for (const d of this.decks) {
      if (d.clip?.id === clipId) {
        if (!updated) updated = applyRot(d.clip);
        d.clip = updated;
        if (d.playing) {
          this.swapDeckBufferPreservingPhase(d.index);
        }
      }
    }
    for (const p of this.pads) {
      if (p.clip?.id === clipId) {
        if (!updated) updated = applyRot(p.clip);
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
        // Cropping NEVER changes speed or tempo — preserve natural speed and keep original length as anchor!
        return {
          rawSamples: cropped,
          trimStart: 0,
          trimEnd: cropped.length,
          targetBeats: null,
          detectedBpm: analysis.bpm,
          detectedConfidence: analysis.confidence,
          gridBpm: analysis.bpm,
          gridOffsetSamples: 0,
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
        gridOffsetSamples: 0,
        transientSamples: [],
      };
    });
  }

  /** Beat Slicer: chops a clip into 1–64 equal slices, by beat markers, or by transients onto empty pads. */
  sliceClipToPads(clip: DjClipData, mode: DjSliceMode): number {
    const seg = cropSamples(clip.rawSamples, clip.trimStart, clip.trimEnd);
    if (seg.length < 256) return 0;

    const maxDynamicSlices = Math.min(64, Math.max(16, this.pads.length));
    const boundaries: number[] = [0];
    if (mode === 'grid') {
      const gridBpmSafe = Math.max(40, Math.min(260, clip.gridBpm || this.masterBpm || 120));
      const spb = (60 / gridBpmSafe) * clip.sampleRate;
      const offsetLocal = clip.gridOffsetSamples - clip.trimStart;
      const firstB = Math.ceil((clip.sampleRate * 0.08 - offsetLocal) / spb);
      for (let b = firstB; boundaries.length < maxDynamicSlices; b++) {
        const pos = Math.round(offsetLocal + b * spb);
        if (pos >= seg.length - clip.sampleRate * 0.08) break;
        if (pos > boundaries[boundaries.length - 1] + 256) boundaries.push(pos);
      }
      if (boundaries.length < 2) {
        for (let i = 1; i < 4; i++) boundaries.push(Math.round((seg.length * i) / 4));
      }
    } else if (mode === 'transients') {
      const localTrans = clip.transientSamples
        .map((s) => s - clip.trimStart)
        .filter((s) => s > clip.sampleRate * 0.08 && s < seg.length - clip.sampleRate * 0.08)
        .slice(0, maxDynamicSlices - 1);
      if (localTrans.length >= 2) {
        boundaries.push(...localTrans);
      } else {
        for (let i = 1; i < 4; i++) boundaries.push(Math.round((seg.length * i) / 4));
      }
    } else {
      const count = Math.max(1, Math.min(64, Number(mode) || 4));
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
        gridBpm: clip.gridBpm,
        gridOffsetSamples: 0,
        transientSamples: [],
        targetBeats: null,
        warpMode: 'stretch',
        rotationNorm: 0,
        nativeSamples: built.samples,
        baseRenderedSamples: built.samples,
        renderedSamples: built.samples,
        playbackRate: 1,
        previewPeaks: computePreviewPeaks(built.samples),
      };
      slot.downMode = this.padDefaults.downMode;
      slot.upMode = this.padDefaults.upMode;
      slot.route = this.padDefaults.route;
      placed++;
    }
    if (placed > 0) {
      this.applyMixerGains();
      this.applyCueRouting();
      this.emit();
    }
    return placed;
  }

  toggleDeckPlay(deckIdx: number, forceStart?: boolean): void {
    const d = this.decks[deckIdx];
    if (!d || !d.clip) return;
    void this.ensureStarted();

    const useQuantise = d.quantise && this.launchQuantise !== 'free';

    // Second click while finishing to end-of-sample -> immediate hard stop!
    if (forceStart === undefined && d.armed === 'stop') {
      this.stopDeckImmediate(deckIdx);
      this.emit();
      return;
    }

    const wantPlay = forceStart !== undefined ? forceStart : !(d.playing || d.armed === 'start');
    if (wantPlay) {
      if (!useQuantise || !this.ctx) {
        d.armed = null;
        this.launchDeckAt(deckIdx, this.ctx ? this.ctx.currentTime + 0.01 : 0);
      } else {
        d.armed = 'start';
      }
    } else {
      if (d.armed === 'start') {
        d.armed = null;
      } else if (!useQuantise || !d.playing || !this.ctx) {
        this.stopDeckImmediate(deckIdx);
      } else {
        // Let the sample finish cleanly to the exact end of the current loop iteration!
        const ch = this.deckNodes[deckIdx];
        if (ch?.source) {
          d.armed = 'stop';
          ch.source.loop = false;
          const now = this.ctx.currentTime;
          const elapsed = Math.max(0, now - ch.startedAtCtx);
          const loopDur = Math.max(0.05, ch.loopDurationSec);
          const cyclesDone = Math.floor(elapsed / loopDur);
          const endOfSampleCtx = ch.startedAtCtx + (cyclesDone + 1) * loopDur;
          try {
            ch.source.stop(Math.max(now + 0.005, endOfSampleCtx + 0.003));
          } catch {
            // ignore if already stopping
          }
        } else {
          this.stopDeckImmediate(deckIdx);
        }
      }
    }
    this.emit();
  }

  setDeckQuantise(deckIdx: number, quantise: boolean): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.quantise = quantise;
    // If disabling quantise while armed, immediately resolve the pending action
    if (!quantise) {
      if (d.armed === 'start' && d.clip) {
        d.armed = null;
        this.launchDeckAt(deckIdx, this.ctx ? this.ctx.currentTime + 0.01 : 0);
      } else if (d.armed === 'stop') {
        this.stopDeckImmediate(deckIdx);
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
    if (d.clip) {
      this.updateClip(d.clip.id, () => ({}), true);
      return;
    }
    this.emit();
  }

  setDeckVolume(deckIdx: number, vol: number): void {
    const d = this.decks[deckIdx];
    if (!d) return;
    d.volume = Math.max(0, Math.min(1.2, vol));
    this.applyMixerGains();
    this.applyCueRouting();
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

  /** Handles Pad DOWN (press) according to the pad's configured `downMode`. */
  padPointerDown(padIdx: number): void {
    const p = this.pads[padIdx];
    if (!p || !p.clip) return;
    void this.ensureStarted();
    this.padHeld.add(padIdx);

    const activeVoices = this.padVoices.get(padIdx);
    const isPlaying = Boolean(activeVoices && activeVoices.size > 0);
    const useQuantise = this.padQuantise && this.launchQuantise !== 'free' && Boolean(this.ctx);

    // Toggle / Loop-Toggle: if already playing or armed, stop cleanly!
    if ((p.downMode === 'toggle' || p.downMode === 'loop_toggle') && (isPlaying || p.armed)) {
      p.armed = false;
      this.stopPadVoices(padIdx, false);
      p.playing = false;
      this.emit();
      return;
    }

    if (useQuantise) {
      p.armed = true;
      this.emit();
      return;
    }

    const shouldLoop = p.downMode === 'loop' || p.downMode === 'loop_toggle';
    const cutPrevious = p.downMode !== 'oneshot';
    this.firePadAt(padIdx, this.ctx ? this.ctx.currentTime + 0.006 : 0, shouldLoop, cutPrevious);
    this.emit();
  }

  /** Handles Pad UP (release) according to the pad's configured `upMode`. */
  padPointerUp(padIdx: number): void {
    if (!this.padHeld.has(padIdx)) return;
    this.padHeld.delete(padIdx);
    const p = this.pads[padIdx];
    if (!p) return;

    if (p.upMode === 'continue') return;

    if (p.upMode === 'stop') {
      // Gate / Loop Hold: smooth 12 ms anti-click release fade
      p.armed = false;
      this.stopPadVoices(padIdx, false);
      p.playing = false;
      this.emit();
      return;
    }

    if (p.upMode === 'finish') {
      // Release looping so the current cycle finishes cleanly to the end of the sample
      const voices = this.padVoices.get(padIdx);
      if (voices) {
        for (const v of voices) {
          v.src.loop = false;
        }
      }
      this.emit();
    }
  }

  private stopPadVoices(padIdx: number, immediate: boolean): void {
    const voices = this.padVoices.get(padIdx);
    if (!voices || voices.size === 0) return;
    const now = this.ctx?.currentTime ?? 0;
    for (const v of Array.from(voices)) {
      v.src.onended = null;
      if (!immediate && this.ctx) {
        try {
          v.gain.gain.cancelScheduledValues(now);
          v.gain.gain.setValueAtTime(v.gain.gain.value, now);
          v.gain.gain.linearRampToValueAtTime(0, now + 0.012);
          v.src.stop(now + 0.016);
        } catch {
          try {
            v.src.stop();
          } catch {
            // ignore
          }
        }
      } else {
        try {
          v.src.stop();
        } catch {
          // ignore
        }
      }
    }
    voices.clear();
  }

  /**
   * Audition a clip inside the Sample Editor — routes privately to Headphones when Cue is ON!
   * When `useMasterWarp` is false (default in Trim & Crop!), plays at 1.0x original recorded speed/pitch.
   */
  auditionClip(clip: DjClipData, loop = true, useMasterWarp = false): void {
    this.stopAudition();
    const targetNode =
      this.cueMode !== 'off' && this.cuePflBus ? this.cuePflBus : this.loopsBusGain;
    if (!this.ctx || !targetNode) return;
    const pcm = useMasterWarp
      ? clip.renderedSamples
      : rotateSamplesCircular(clip.nativeSamples, clip.rotationNorm);
    const rate = useMasterWarp ? clip.playbackRate : 1;
    if (pcm.length < 32) return;
    const buf = this.ctx.createBuffer(1, pcm.length, clip.sampleRate);
    buf.getChannelData(0).set(pcm);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.playbackRate.value = rate;
    src.connect(targetNode);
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
        if (!d.loop || d.armed === 'stop') {
          d.playing = false;
          d.armed = null;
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

  /**
   * Replaces a playing deck's AudioBuffer mid-loop while keeping its exact phase position
   * (`ch.startedAtCtx`) locked to the Master Clock — used by live sample Rotate!
   */
  private swapDeckBufferPreservingPhase(deckIdx: number): void {
    const d = this.decks[deckIdx];
    const ch = this.deckNodes[deckIdx];
    if (!d || !d.clip || !ch || !this.ctx || !d.playing) return;

    const pcm = d.clip.renderedSamples;
    if (pcm.length < 32) return;
    const now = this.ctx.currentTime;
    const swapAt = now + 0.012;
    const bufDurationSec = pcm.length / d.clip.sampleRate;
    const loopDurSec = Math.max(0.05, bufDurationSec / d.clip.playbackRate);
    const elapsedSec = Math.max(0, swapAt - ch.startedAtCtx);
    const offsetSec = ((elapsedSec % loopDurSec) * d.clip.playbackRate) % bufDurationSec;

    const oldSrc = ch.source;
    if (oldSrc) {
      oldSrc.onended = null;
      try {
        oldSrc.stop(swapAt);
      } catch {
        // ignore
      }
    }

    const buf = this.ctx.createBuffer(1, pcm.length, d.clip.sampleRate);
    buf.getChannelData(0).set(pcm);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = d.loop && d.armed !== 'stop';
    src.playbackRate.value = this.activeFx.brake ? 0.08 : d.clip.playbackRate;
    src.connect(ch.filter);
    src.start(swapAt, offsetSec);
    if (d.armed === 'stop') {
      const cyclesDone = Math.floor(elapsedSec / loopDurSec);
      const endOfSampleCtx = ch.startedAtCtx + (cyclesDone + 1) * loopDurSec;
      try {
        src.stop(Math.max(swapAt + 0.005, endOfSampleCtx + 0.003));
      } catch {
        // ignore
      }
    }

    src.onended = () => {
      if (ch.source === src) {
        ch.source = null;
        if (!d.loop || d.armed === 'stop') {
          d.playing = false;
          d.armed = null;
          d.playheadNorm = 0;
          this.emit();
        }
      }
    };

    ch.source = src;
    ch.playbackRate = d.clip.playbackRate;
    ch.loopDurationSec = loopDurSec;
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

  private firePadAt(
    padIdx: number,
    whenCtx: number,
    loop = false,
    cutPrevious = true,
  ): void {
    const p = this.pads[padIdx];
    const padCh = this.padNodes[padIdx];
    if (!p || !p.clip || !this.ctx || !padCh) return;
    if (cutPrevious) {
      this.stopPadVoices(padIdx, false);
    }

    const buf = this.ctx.createBuffer(1, p.clip.renderedSamples.length, p.clip.sampleRate);
    buf.getChannelData(0).set(p.clip.renderedSamples);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.playbackRate.value = p.clip.playbackRate;

    const voiceGain = this.ctx.createGain();
    voiceGain.gain.value = 1;
    src.connect(voiceGain);
    voiceGain.connect(padCh.input);

    const startAt = Math.max(this.ctx.currentTime, whenCtx);
    src.start(startAt);

    let set = this.padVoices.get(padIdx);
    if (!set) {
      set = new Set();
      this.padVoices.set(padIdx, set);
    }
    const voice = { src, gain: voiceGain };
    set.add(voice);
    p.armed = false;
    p.playing = true;

    src.onended = () => {
      voiceGain.disconnect();
      const cur = this.padVoices.get(padIdx);
      if (cur) {
        cur.delete(voice);
        if (cur.size === 0) {
          p.playing = false;
          this.emit();
        }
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
      const toLive = this.radioRoute === 'live' || this.radioRoute === 'both';
      const g = toLive && this.tapeMonitor && !anySolo ? this.radioVolume : 0;
      this.tapeGain.gain.setTargetAtTime(g, now, 0.015);
    }
    for (let i = 0; i < this.decks.length; i++) {
      const d = this.decks[i];
      const ch = this.deckNodes[i];
      if (!ch) continue;
      const toLive = d.route === 'live' || d.route === 'both';
      const active = toLive && (!anySolo || d.solo);
      ch.gain.gain.setTargetAtTime(active ? d.volume : 0, now, 0.015);
    }
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i];
      const ch = this.padNodes[i];
      if (!ch) continue;
      const toLive = p.route === 'live' || p.route === 'both';
      ch.liveSend.gain.setTargetAtTime(toLive && !anySolo ? 1 : 0, now, 0.015);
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
            if (d.armed !== 'start') continue;
            const shouldFire = !d.quantise || this.launchQuantise === 'beat' || isDownbeat;
            if (!shouldFire) continue;
            this.launchDeckAt(d.index, fireTime);
          }

          for (const p of this.pads) {
            if (!p.armed) continue;
            const shouldFire = this.launchQuantise === 'beat' || isDownbeat;
            if (shouldFire) {
              const shouldLoop = p.downMode === 'loop' || p.downMode === 'loop_toggle';
              const cutPrevious = p.downMode !== 'oneshot';
              this.firePadAt(p.index, fireTime, shouldLoop, cutPrevious);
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
        if (this.autoBpm && analysis.confidence >= 0.28) {
          // Seed persistent grid anchor ONCE when first locking (never overwrite randomly!)
          if (this.gridAnchorSampleAbs === null) {
            this.gridAnchorSampleAbs = analysis.anchorSampleAbs;
          }
          // Smoothly track detected radio BPM (holds steady if user retunes to speech/AM!)
          const blended =
            Math.abs(analysis.bpm - this.masterBpm) > 8
              ? analysis.bpm
              : this.masterBpm * 0.6 + analysis.bpm * 0.4;
          const rounded = Math.round(blended * 10) / 10;
          if (Math.abs(rounded - this.masterBpm) >= 0.1) {
            this.setMasterBpm(rounded);
            return;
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
      radioRoute: this.radioRoute,
      radioFilterNorm: this.radioFilterNorm,
      crossfader: this.crossfader,
      cueMode: this.cueMode,
      cueVolume: this.cueVolume,
      cueMix: this.cueMix,
      cueDeviceId: this.cueDeviceId,
      masterDeviceId: this.masterDeviceId,
      supportsSetSinkId:
        typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
      supportsMasterSinkId:
        typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype,
      cueError: this.cueError,
      activeFx: { ...this.activeFx },
      recordingMix: this.recordingMix,
      recordingMixSec: this.recTotalFrames / this.ring.sampleRate,
      decks,
      pads: this.pads.map((p) => ({ ...p })),
      padRows: this.padRows,
      padCols: this.padCols,
      padDefaults: { ...this.padDefaults },
      padQuantise: this.padQuantise,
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
    this.stopAllPads();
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
    if (this.cueAudioEl) {
      this.cueAudioEl.pause();
      this.cueAudioEl.srcObject = null;
      this.cueAudioEl = null;
    }
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    for (const u of this.blobUrls) URL.revokeObjectURL(u);
    this.blobUrls = [];
  }
}
