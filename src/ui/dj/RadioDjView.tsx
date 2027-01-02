import React, { useEffect, useRef, useState } from 'react';
import type {
  DjAudioOutputDevice,
  DjAudioRoute,
  DjClipData,
  DjCueMode,
  DjEngineSnapshot,
  DjFxType,
  DjLaunchQuantise,
  DjPadDownMode,
  DjPadUpMode,
  RadioDjEngine,
} from '../../dj/djMixerEngine';
import { DjBeatAlignScope } from './DjBeatAlignScope';
import { DjPadConfigModal } from './DjPadConfigModal';
import { DjSampleEditorModal } from './DjSampleEditorModal';
import { DjTimelineCanvas, type TapeSelection } from './DjTimelineCanvas';

interface RadioDjViewProps {
  engine: RadioDjEngine;
  connected: boolean;
  demodPlaying: boolean;
  tunedFreqHz: number;
  demodMode: string;
  onStartDemodAudio: () => void;
}

const INSTANT_GRAB_BEATS = [
  { label: '1 Beat', beats: 1 },
  { label: '1 Bar', beats: 4 },
  { label: '2 Bars', beats: 8 },
  { label: '4 Bars', beats: 16 },
  { label: '8 Bars', beats: 32 },
] as const;

const FX_BUTTONS: Array<{ id: DjFxType; label: string; hint: string }> = [
  { id: 'repeat', label: '1/4 Repeat', hint: 'Hold for rhythmic 1/4-beat stutter gate' },
  { id: 'brake', label: 'Tape Brake', hint: 'Hold for vinyl turntable slow-down brake' },
  { id: 'delay', label: 'Dub Delay', hint: 'Hold for tempo-synced dotted-eighth dub echo' },
  { id: 'wash', label: 'HPF Wash', hint: 'Hold for resonant high-pass build-up wash' },
];

const ROUTE_OPTIONS: Array<{ id: DjAudioRoute; label: string; title: string }> = [
  { id: 'none', label: 'None', title: 'Mute source (neither Monitor nor Live)' },
  { id: 'monitor', label: 'Mon', title: 'Monitor / Headphones Cue output only (silent on Live)' },
  { id: 'both', label: 'Both', title: 'Send to both Monitor Headphones and Live Main speakers' },
  { id: 'live', label: 'Live', title: 'Live Main speakers only (silent in Monitor)' },
];

const PAD_DOWN_OPTIONS: Array<{ id: DjPadDownMode; label: string; title: string }> = [
  { id: 'retrigger', label: 'Retrig', title: 'Press restarts cleanly from beginning' },
  { id: 'oneshot', label: '1-Shot', title: 'Press layers overlapping one-shot hits' },
  { id: 'toggle', label: 'Toggle', title: 'Press toggles playback start/stop' },
  { id: 'loop', label: 'Loop', title: 'Press starts looping from beginning' },
  { id: 'loop_toggle', label: 'Loop Tgl', title: 'Press toggles continuous loop on/off' },
];

const PAD_UP_OPTIONS: Array<{ id: DjPadUpMode; label: string; title: string }> = [
  { id: 'continue', label: 'Continue', title: 'Release does nothing (plays/loops on)' },
  { id: 'stop', label: 'Gate Stop', title: 'Release immediately stops with smooth fade' },
  { id: 'finish', label: 'Finish Loop', title: 'Release exits loop and plays cleanly to sample end' },
];

function formatPadBeats(clip: DjClipData, masterBpm: number): string {
  if (clip.targetBeats && clip.targetBeats > 0) {
    const bt = Number.isInteger(clip.targetBeats)
      ? String(clip.targetBeats)
      : clip.targetBeats.toFixed(1);
    return clip.targetBeats >= 4 && clip.targetBeats % 4 === 0
      ? `${clip.targetBeats / 4}b · ${bt}bt`
      : `${bt} bt`;
  }
  const durSec = clip.renderedSamples.length / clip.sampleRate / clip.playbackRate;
  const estBeats = (durSec * Math.max(45, masterBpm)) / 60;
  return `~${estBeats < 10 ? estBeats.toFixed(1) : Math.round(estBeats)} bt`;
}

function formatFilterLabel(norm: number): string {
  if (Math.abs(norm) < 0.04) return 'FLAT';
  if (norm < 0) {
    const t = Math.min(1, (-norm - 0.04) / 0.96);
    const hz = 18_000 * Math.pow(110 / 18_000, t);
    return hz >= 1000 ? `LPF ${(hz / 1000).toFixed(1)}k` : `LPF ${Math.round(hz)}`;
  }
  const t = Math.min(1, (norm - 0.04) / 0.96);
  const hz = 40 * Math.pow(6500 / 40, t);
  return hz >= 1000 ? `HPF ${(hz / 1000).toFixed(1)}k` : `HPF ${Math.round(hz)}`;
}

function formatRotationLabel(clip: DjClipData): string {
  if (Math.abs(clip.rotationNorm) < 0.004) return '0';
  const sign = clip.rotationNorm > 0 ? '+' : '';
  if (clip.targetBeats && clip.targetBeats > 0) {
    const beats = clip.rotationNorm * clip.targetBeats;
    return `${sign}${beats.toFixed(2)}bt`;
  }
  const ms = Math.round(clip.rotationNorm * (clip.renderedSamples.length / clip.sampleRate) * 1000);
  return `${sign}${ms}ms`;
}

function formatDb(vol: number): string {
  if (vol <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export const RadioDjView: React.FC<RadioDjViewProps> = ({
  engine,
  connected,
  demodPlaying,
  tunedFreqHz,
  demodMode,
  onStartDemodAudio,
}) => {
  const [snap, setSnap] = useState<DjEngineSnapshot>(() => engine.getSnapshot());
  const [viewSpanSec, setViewSpanSec] = useState<60 | 30 | 15>(60);
  const [showBeatAlign, setShowBeatAlign] = useState<boolean>(true);
  const [targetDeckIdx, setTargetDeckIdx] = useState<number>(0);
  const [autoLoopGrab, setAutoLoopGrab] = useState<boolean>(true);
  const [selection, setSelection] = useState<TapeSelection | null>(null);
  const [editingClipRef, setEditingClipRef] = useState<{ clipId: string; label: string } | null>(
    null,
  );
  const [draggedPadIdx, setDraggedPadIdx] = useState<number | null>(null);
  const [padReorderTargetIdx, setPadReorderTargetIdx] = useState<number | null>(null);
  const [padPerformLock, setPadPerformLock] = useState(false);
  const [padMaximized, setPadMaximized] = useState(false);
  const [padConfigOpen, setPadConfigOpen] = useState(false);
  const [bankFileDragOver, setBankFileDragOver] = useState(false);
  const [dropPadIdx, setDropPadIdx] = useState<number | null>(null);
  const [padImportNotice, setPadImportNotice] = useState<{
    text: string;
    kind: 'ok' | 'warn';
  } | null>(null);
  const padFileInputRef = useRef<HTMLInputElement | null>(null);
  const padNoticeTimerRef = useRef<number | null>(null);
  const [holdRec, setHoldRec] = useState<{ deckIdx: number; startSampleAbs: number } | null>(null);
  const [hoverGrabBeats, setHoverGrabBeats] = useState<number | null>(null);
  const [cueMenuOpen, setCueMenuOpen] = useState(false);
  const [outputDevices, setOutputDevices] = useState<DjAudioOutputDevice[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const bpmWheelRef = useRef<HTMLDivElement | null>(null);
  const masterBpmRef = useRef(snap.masterBpm);
  masterBpmRef.current = snap.masterBpm;

  useEffect(() => {
    const el = bpmWheelRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 0.01) return;
      e.preventDefault();
      const step = e.shiftKey ? 1 : 0.1;
      const dir = e.deltaY < 0 ? 1 : -1;
      engine.setAutoBpm(false);
      engine.setMasterBpm(masterBpmRef.current + dir * step);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [engine]);

  const refreshOutputDevices = async (requestPermission = false) => {
    setLoadingDevices(true);
    try {
      const list = await engine.listAudioOutputDevices(requestPermission);
      setOutputDevices(list);
      // Auto-select first non-default output if user hasn't picked one yet
      if (list.length > 1 && !snap.cueDeviceId) {
        const second = list.find((d) => d.deviceId !== 'default') ?? list[0];
        if (second) await engine.setCueOutputDevice(second.deviceId);
      }
    } finally {
      setLoadingDevices(false);
    }
  };

  useEffect(() => {
    if (cueMenuOpen) {
      void refreshOutputDevices(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cueMenuOpen]);

  // Subscribe to engine state changes + 15 fps smooth VU & playhead refresh
  useEffect(() => {
    const unsub = engine.subscribe(() => setSnap(engine.getSnapshot()));
    const vuTimer = window.setInterval(() => setSnap(engine.getSnapshot()), 66);
    return () => {
      unsub();
      window.clearInterval(vuTimer);
    };
  }, [engine]);

  // Performance keyboard shortcuts (1-4 instant grab, F freeze, T tap BPM)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'Escape') {
        if (padConfigOpen) {
          setPadConfigOpen(false);
          return;
        }
        if (padMaximized && !editingClipRef) {
          setPadMaximized(false);
          return;
        }
      }
      if (editingClipRef || padConfigOpen) return;
      if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        const idx = Number(e.key) - 1;
        setTargetDeckIdx(idx);
        void engine.ensureStarted().then(() => {
          engine.grabBeatsBehindPlayhead(16, idx, autoLoopGrab);
        });
      } else if (e.key.toLowerCase() === 'f') {
        engine.setTapeFrozen(!engine.ring.isFrozen);
      } else if (e.key.toLowerCase() === 't') {
        engine.tapTempo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [engine, autoLoopGrab, editingClipRef, padConfigOpen, padMaximized]);

  const handleInstantGrab = (beats: number) => {
    void engine.ensureStarted().then(() => {
      engine.grabBeatsBehindPlayhead(beats, targetDeckIdx, autoLoopGrab);
    });
  };

  const handleSendSelectionToDeck = (deckIdx: number) => {
    if (!selection) return;
    void engine.ensureStarted().then(() => {
      const durSec = Math.abs(selection.endSampleAbs - selection.startSampleAbs) / engine.sampleRate;
      const estBeats = (durSec * snap.masterBpm) / 60;
      const snapOpts = [1, 2, 4, 8, 16, 32];
      const closest = snapOpts.reduce((best, cur) =>
        Math.abs(cur - estBeats) < Math.abs(best - estBeats) ? cur : best,
      );
      const targetBeats = Math.abs(closest - estBeats) / Math.max(0.5, estBeats) < 0.2 ? closest : null;
      const clip = engine.captureSliceFromTape({
        startSampleAbs: selection.startSampleAbs,
        endSampleAbs: selection.endSampleAbs,
        targetBeats,
      });
      if (clip) {
        engine.loadClipToDeck(deckIdx, clip, autoLoopGrab);
        setTargetDeckIdx(deckIdx);
      }
      setSelection(null);
    });
  };

  const handleSendSelectionToPad = () => {
    if (!selection) return;
    void engine.ensureStarted().then(() => {
      const emptyPad = snap.pads.find((p) => !p.clip);
      const targetPadIdx = emptyPad ? emptyPad.index : 0;
      const clip = engine.captureSliceFromTape({
        startSampleAbs: selection.startSampleAbs,
        endSampleAbs: selection.endSampleAbs,
        targetBeats: null,
      });
      if (clip) engine.loadClipToPad(targetPadIdx, clip);
      setSelection(null);
    });
  };

  const handleEditSelection = () => {
    if (!selection) return;
    void engine.ensureStarted().then(() => {
      const clip = engine.captureSliceFromTape({
        startSampleAbs: selection.startSampleAbs,
        endSampleAbs: selection.endSampleAbs,
        targetBeats: null,
      });
      if (clip) {
        engine.loadClipToDeck(targetDeckIdx, clip, false);
        setEditingClipRef({ clipId: clip.id, label: `DECK ${targetDeckIdx + 1}` });
      }
      setSelection(null);
    });
  };

  useEffect(() => {
    return () => {
      if (padNoticeTimerRef.current !== null) {
        window.clearTimeout(padNoticeTimerRef.current);
      }
    };
  }, []);

  const showPadNotice = (text: string, kind: 'ok' | 'warn' = 'ok') => {
    setPadImportNotice({ text, kind });
    if (padNoticeTimerRef.current !== null) {
      window.clearTimeout(padNoticeTimerRef.current);
    }
    padNoticeTimerRef.current = window.setTimeout(() => {
      setPadImportNotice(null);
      padNoticeTimerRef.current = null;
    }, 3400);
  };

  const hasDraggedFiles = (dt: DataTransfer | null): boolean => {
    if (!dt || draggedPadIdx !== null) return false;
    return Array.from(dt.types || []).includes('Files');
  };

  const handleImportPadFiles = async (fileList: FileList | File[], targetPadIdx?: number) => {
    const all = Array.from(fileList);
    if (all.length === 0) return;
    const audioFiles = all.filter(
      (f) =>
        f.type.startsWith('audio/') ||
        /\.(wav|wave|mp3|ogg|flac|m4a|aac|aif|aiff|webm)$/i.test(f.name),
    );
    if (audioFiles.length === 0) {
      showPadNotice('Drop WAV or audio files only', 'warn');
      return;
    }
    const res = await engine.importAudioFilesToPads(audioFiles, targetPadIdx);
    if (res.loaded.length > 0 && res.failed.length === 0 && res.skippedFull === 0) {
      const msg =
        res.loaded.length === 1
          ? `Loaded ${res.loaded[0].clipName} → ${res.loaded[0].padLabel}`
          : `Loaded ${res.loaded.length} samples (${res.loaded[0].padLabel}–${res.loaded[res.loaded.length - 1].padLabel})`;
      showPadNotice(msg, 'ok');
    } else {
      const parts: string[] = [];
      if (res.loaded.length > 0) parts.push(`${res.loaded.length} loaded`);
      if (res.skippedFull > 0) parts.push(`${res.skippedFull} skipped (bank full)`);
      if (res.failed.length > 0) parts.push(`${res.failed.length} failed to decode`);
      showPadNotice(parts.join(' · ') || 'No samples loaded', res.loaded.length > 0 ? 'warn' : 'warn');
    }
  };

  const handleStartDeckHoldRec = (deckIdx: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setTargetDeckIdx(deckIdx);
    void engine.ensureStarted();
    setHoldRec({ deckIdx, startSampleAbs: engine.playheadSampleAbs });
  };

  const handleFinishDeckHoldRec = (deckIdx: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!holdRec || holdRec.deckIdx !== deckIdx) return;
    const startAbs = holdRec.startSampleAbs;
    const endAbs = engine.playheadSampleAbs;
    setHoldRec(null);

    const durSec = (endAbs - startAbs) / engine.sampleRate;
    if (durSec < 0.12) return; // Ignore accidental brief clicks

    const estBeats = (durSec * snap.masterBpm) / 60;
    const snapOpts = [1, 2, 4, 8, 16, 32];
    const closest = snapOpts.reduce((best, cur) =>
      Math.abs(cur - estBeats) < Math.abs(best - estBeats) ? cur : best,
    );
    const targetBeats =
      Math.abs(closest - estBeats) / Math.max(0.5, estBeats) < 0.18 ? closest : null;

    const clip = engine.captureSliceFromTape({
      startSampleAbs: startAbs,
      endSampleAbs: endAbs,
      targetBeats,
    });
    if (clip) {
      engine.loadClipToDeck(deckIdx, clip, autoLoopGrab);
    }
  };

  const handleToggleRecMix = () => {
    void engine.ensureStarted().then(() => {
      const wav = engine.toggleMixRecording();
      if (wav) {
        const blob = new Blob([wav], { type: 'audio/wav' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `websdr-radio-dj-mix-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.wav`;
        a.click();
        URL.revokeObjectURL(url);
      }
    });
  };

  // Resolve live clip reference for Sample Editor Modal
  const editingClip: DjClipData | null = editingClipRef
    ? (snap.decks.find((d) => d.clip?.id === editingClipRef.clipId)?.clip ??
        snap.pads.find((p) => p.clip?.id === editingClipRef.clipId)?.clip ??
        null)
    : null;

  return (
    <div className="dj-view">
      {/* 1. MASTER CLOCK & TRANSPORT BAR */}
      <div className="dj-topbar">
        <div className="dj-topbar-left">
          <span className="dj-badge">RADIO DJ</span>
          <div className="dj-clock-box">
            <div
              ref={bpmWheelRef}
              className="dj-bpm-group"
              title="Master Clock BPM — scroll mouse wheel up/down for ±0.1 BPM (Shift+Wheel for ±1.0)"
            >
              <button
                type="button"
                className="btn-tiny mono"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm - 1);
                }}
                title="Decrease Master BPM by 1.0"
              >
                −1
              </button>
              <button
                type="button"
                className="btn-tiny mono"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm - 0.1);
                }}
                title="Fine decrease Master BPM by 0.1"
              >
                −.1
              </button>
              <span className="dj-bpm-readout mono" title="Master Clock BPM">
                {snap.masterBpm.toFixed(1)} <small>BPM</small>
              </span>
              <button
                type="button"
                className="btn-tiny mono"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm + 0.1);
                }}
                title="Fine increase Master BPM by 0.1"
              >
                +.1
              </button>
              <button
                type="button"
                className="btn-tiny mono"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm + 1);
                }}
                title="Increase Master BPM by 1.0"
              >
                +1
              </button>
            </div>

            <div className="dj-beat-leds" aria-label="Beat phase">
              {[0, 1, 2, 3].map((b) => (
                <span
                  key={b}
                  className={`dj-beat-led mono ${snap.running && snap.beatIndex === b ? (b === 0 ? 'downbeat' : 'active') : ''}`}
                >
                  {b + 1}
                </span>
              ))}
            </div>

            <button
              type="button"
              className={`btn-tiny ${snap.autoBpm ? 'btn-play' : ''}`}
              onClick={() => engine.setAutoBpm(!snap.autoBpm)}
              title={
                snap.autoBpm
                  ? `Auto-tracking lookahead radio BPM (confidence ${Math.round(snap.detectedConfidence * 100)}%)`
                  : 'Manual BPM lock — click to enable RF Auto BPM'
              }
            >
              RF Auto
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => engine.tapTempo()}
              title="Tap repeatedly to set Master BPM (T)"
            >
              TAP
            </button>
            <button
              type="button"
              className="btn-tiny mono"
              onClick={() => {
                engine.setAutoBpm(false);
                engine.setMasterBpm(snap.masterBpm / 2);
              }}
              title="Halve Master BPM (÷2)"
            >
              ÷2
            </button>
            <button
              type="button"
              className="btn-tiny mono"
              onClick={() => {
                engine.setAutoBpm(false);
                engine.setMasterBpm(snap.masterBpm * 2);
              }}
              title="Double Master BPM (×2)"
            >
              ×2
            </button>
          </div>

          {/* Launch Quantise */}
          <div className="dj-quant-group" role="group" aria-label="Launch quantisation">
            <span className="dj-mini-lbl">QUANT</span>
            {(
              [
                { id: 'bar', label: '1 Bar' },
                { id: 'beat', label: '1 Beat' },
                { id: 'free', label: 'Free' },
              ] as Array<{ id: DjLaunchQuantise; label: string }>
            ).map((q) => (
              <button
                key={q.id}
                type="button"
                className={`btn-tiny ${snap.launchQuantise === q.id ? 'btn-play' : ''}`}
                onClick={() => engine.setLaunchQuantise(q.id)}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>

        <div className="dj-topbar-right">
          {!demodPlaying && connected && (
            <button
              type="button"
              className="btn-tiny btn-warn"
              onClick={onStartDemodAudio}
              title="Enable demodulator audio so the 60s tape buffer fills with live radio"
            >
              ▶ Start Radio Feed
            </button>
          )}

          <span
            className="mono dj-buf-pill"
            title="60-second ring buffer (40s grab tail + 20s lookahead)"
          >
            Tape {snap.bufferedSeconds.toFixed(0)}s/60s · −{snap.activeDelaySeconds.toFixed(0)}s
          </span>

          {/* Headphone Cue Monitoring Output Selector Popover */}
          <div className="dj-cue-anchor">
            <button
              type="button"
              className={`btn-tiny ${snap.cueMode !== 'off' ? 'btn-play' : ''}`}
              onClick={() => setCueMenuOpen((v) => !v)}
              title="Configure Headphone Cue monitoring (2nd Audio Output via setSinkId or Split L/R cable)"
            >
              🎧{' '}
              {snap.cueMode === 'device'
                ? 'Cue Out'
                : snap.cueMode === 'split'
                  ? 'Split L/R'
                  : 'Cue'}
            </button>

            {cueMenuOpen && (
              <div className="dj-cue-popover" role="dialog" aria-label="Headphone Cue Monitoring">
                <div className="field-label-row">
                  <strong>🎧 Headphone Cue Monitor</strong>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => setCueMenuOpen(false)}
                    aria-label="Close Cue settings"
                  >
                    ✕
                  </button>
                </div>

                <div className="dj-cue-mode-seg">
                  {(
                    [
                      { id: 'off', label: 'Off' },
                      { id: 'device', label: '2nd Output' },
                      { id: 'split', label: 'Split L/R' },
                    ] as Array<{ id: DjCueMode; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`btn-tiny ${snap.cueMode === m.id ? 'btn-play' : ''}`}
                      disabled={m.id === 'device' && !snap.supportsSetSinkId}
                      onClick={() => void engine.setCueMode(m.id)}
                      title={
                        m.id === 'device'
                          ? 'Route Cue Bus to a separate OS audio device (USB DAC, Headphones, etc.) via setSinkId'
                          : m.id === 'split'
                            ? 'Mono Master on Left channel, Mono Cue Headphones on Right channel (for DJ splitter cables)'
                            : 'Disable Cue monitoring'
                      }
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {snap.cueMode === 'device' && (
                  <div className="dj-cue-devices">
                    <label className="dj-cue-field">
                      <span>Headphones (Cue Output)</span>
                      <select
                        value={snap.cueDeviceId}
                        onChange={(e) => void engine.setCueOutputDevice(e.target.value)}
                      >
                        <option value="">System Default Output</option>
                        {outputDevices.map((dev) => (
                          <option key={dev.deviceId} value={dev.deviceId}>
                            {dev.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {snap.supportsMasterSinkId && (
                      <label className="dj-cue-field">
                        <span>Main Speakers (Master)</span>
                        <select
                          value={snap.masterDeviceId}
                          onChange={(e) => void engine.setMasterOutputDevice(e.target.value)}
                        >
                          <option value="">System Default Output</option>
                          {outputDevices.map((dev) => (
                            <option key={dev.deviceId} value={dev.deviceId}>
                              {dev.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <button
                      type="button"
                      className="btn-tiny"
                      disabled={loadingDevices}
                      onClick={() => void refreshOutputDevices(true)}
                      title="Browser requires a one-time audio permission to reveal all output device names"
                    >
                      {loadingDevices ? 'Scanning…' : '🔓 Unlock / Refresh Output Devices'}
                    </button>
                  </div>
                )}

                {snap.cueMode === 'split' && (
                  <p className="device-meta" style={{ margin: 0 }}>
                    <strong>Left = Mono Master (Speakers)</strong> ·{' '}
                    <strong>Right = Mono Cue (Headphones)</strong>. Ideal with a 3.5 mm DJ splitter
                    cable.
                  </p>
                )}

                {snap.cueMode !== 'off' && (
                  <>
                    <label className="dj-slider-field">
                      <div className="field-label-row mono">
                        <span>Cue Level</span>
                        <span>{Math.round(snap.cueVolume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.2}
                        step={0.02}
                        value={snap.cueVolume}
                        onChange={(e) => engine.setCueVolume(Number(e.target.value))}
                      />
                    </label>

                    <label className="dj-slider-field">
                      <div className="field-label-row mono">
                        <span>Cue ↔ Master Blend</span>
                        <span>
                          {snap.cueMix < 0.05
                            ? 'CUE ONLY'
                            : snap.cueMix > 0.95
                              ? 'MASTER'
                              : `${Math.round((1 - snap.cueMix) * 100)}/${Math.round(snap.cueMix * 100)}`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={snap.cueMix}
                        onChange={(e) => engine.setCueMix(Number(e.target.value))}
                        onDoubleClick={() => engine.setCueMix(0)}
                      />
                    </label>

                    <p className="device-meta" style={{ margin: 0 }}>
                      Use the <strong>None · Mon · Both · Live</strong> switch on Radio and Decks to
                      route each source cleanly. Sample Editor Audition routes privately to Monitor.
                    </p>
                  </>
                )}

                {snap.cueError && <div className="error-strip">{snap.cueError}</div>}
              </div>
            )}
          </div>

          <button
            type="button"
            className={`btn-tiny ${snap.recordingMix ? 'btn-rec-active' : 'btn-danger'}`}
            onClick={handleToggleRecMix}
            title="Record live Radio DJ stereo master output to WAV"
          >
            {snap.recordingMix ? `■ Save Mix (${snap.recordingMixSec.toFixed(0)}s)` : '● Rec Mix'}
          </button>

          {/* Master Stereo VU */}
          <div className="dj-master-vu" title="Master Output Peak Level">
            <div className="dj-master-vu-track">
              <div
                className="dj-master-vu-fill"
                style={{ width: `${Math.round(snap.vuLevels.masterL * 100)}%` }}
              />
            </div>
            <div className="dj-master-vu-track">
              <div
                className="dj-master-vu-fill r"
                style={{ width: `${Math.round(snap.vuLevels.masterR * 100)}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 2. HERO 60s DELAYED MOVING TAPE + INSTANT BEAT GRAB BAR */}
      <section className="dj-tape-card">
        <div className="dj-tape-header">
          <div className="dj-tape-title-row">
            <strong>60s Live Radio Tape</strong>
            <span className="mono dj-zone-pill past">← 40s Grab Zone</span>
            <span className="mono dj-zone-pill future">
              +{snap.activeDelaySeconds.toFixed(0)}s Lookahead →
            </span>
            <span className="device-meta mono">
              {(tunedFreqHz / 1e6).toFixed(4)} MHz · {demodMode}
            </span>
          </div>

          <div className="dj-tape-ctrl-row">
            <button
              type="button"
              className={`btn-tiny ${showBeatAlign ? 'btn-play' : ''}`}
              onClick={() => setShowBeatAlign((v) => !v)}
              title="Toggle zoomed-in 4-second raw-PCM Beat Align Scope for dialing in exact BPM & Beat 1 phase"
            >
              🎯 Beat Zoom
            </button>
            {snap.activeDelaySeconds < 19.5 && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => engine.resetDelayTo20s()}
                title="Restore full 20-second lookahead buffer"
              >
                Reset 20s Delay
              </button>
            )}
            <button
              type="button"
              className={`btn-tiny ${snap.tapeFrozen ? 'btn-warn' : ''}`}
              onClick={() => engine.setTapeFrozen(!snap.tapeFrozen)}
              title="Freeze tape overwrite while loops keep playing (F)"
            >
              {snap.tapeFrozen ? '❄ Frozen' : '❄ Freeze Tape'}
            </button>
            <button
              type="button"
              className={`btn-tiny ${snap.tapeMonitor ? 'btn-play' : ''}`}
              onClick={() => engine.setTapeMonitor(!snap.tapeMonitor)}
              title="Monitor the delayed live radio tape channel"
            >
              {snap.tapeMonitor ? '🔊 Tape On' : '🔇 Tape Off'}
            </button>
            <div className="dj-view-zoom" role="group" aria-label="Tape time window">
              {([60, 30, 15] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`btn-tiny ${viewSpanSec === sec ? 'btn-play' : ''}`}
                  onClick={() => setViewSpanSec(sec)}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>
        </div>

        <DjTimelineCanvas
          engine={engine}
          masterBpm={snap.masterBpm}
          activeDelaySeconds={snap.activeDelaySeconds}
          bufferedSeconds={snap.bufferedSeconds}
          lookaheadReadyRatio={snap.lookaheadReadyRatio}
          tapeFrozen={snap.tapeFrozen}
          viewSpanSec={viewSpanSec}
          selection={selection}
          liveRecording={holdRec}
          hoverGrabBeats={hoverGrabBeats}
          targetDeckIdx={targetDeckIdx}
          onChangeSelection={setSelection}
          onSendSelectionToDeck={handleSendSelectionToDeck}
          onSendSelectionToPad={handleSendSelectionToPad}
          onEditSelection={handleEditSelection}
          onStartMonitoringEarly={() => engine.startMonitoringEarly()}
        />

        {/* Zoomed-In Raw-PCM Beat-Align Scope for surgical BPM & Phase lock */}
        {showBeatAlign && (
          <DjBeatAlignScope
            engine={engine}
            masterBpm={snap.masterBpm}
            autoBpm={snap.autoBpm}
            hoverGrabBeats={hoverGrabBeats}
          />
        )}

        {/* Instant Beat-Quantised Grab Strip */}
        <div className="dj-grab-strip">
          <span className="dj-mini-lbl">INSTANT BEAT GRAB:</span>
          <div className="dj-grab-btns">
            {INSTANT_GRAB_BEATS.map((item) => (
              <button
                key={item.label}
                type="button"
                className={`btn-tiny mono ${hoverGrabBeats === item.beats ? 'btn-play' : ''}`}
                disabled={snap.bufferedSeconds < 1}
                onMouseEnter={() => setHoverGrabBeats(item.beats)}
                onMouseLeave={() => setHoverGrabBeats((cur) => (cur === item.beats ? null : cur))}
                onFocus={() => setHoverGrabBeats(item.beats)}
                onBlur={() => setHoverGrabBeats((cur) => (cur === item.beats ? null : cur))}
                onClick={() => handleInstantGrab(item.beats)}
                title={`Grab ${item.label} behind the playhead (snapped to beat grid) onto Deck ${targetDeckIdx + 1}`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <span className="dj-mini-lbl">TARGET:</span>
          <div className="dj-target-seg mono">
            {[0, 1, 2, 3].map((idx) => (
              <button
                key={idx}
                type="button"
                className={`btn-tiny ${targetDeckIdx === idx ? 'btn-play' : ''}`}
                onClick={() => setTargetDeckIdx(idx)}
              >
                D{idx + 1}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`btn-tiny ${autoLoopGrab ? 'btn-play' : ''}`}
            onClick={() => setAutoLoopGrab((v) => !v)}
            title="Automatically arm & loop grabbed samples on the beat"
          >
            ⚡ Auto-Loop {autoLoopGrab ? 'ON' : 'OFF'}
          </button>

          <span className="dj-shortcuts-hint mono">
            [1-4] Grab 4 Bars · [F] Freeze · [T] Tap BPM
          </span>
        </div>
      </section>

      {/* 3. LOWER PERFORMANCE WORKSPACE: 5-CHANNEL MIXER + 12-PAD BANK & FX */}
      <div className="dj-lower-grid">
        {/* LEFT: LIVE RADIO STRIP + 4 SYNCED LOOP DECKS */}
        <section className="dj-mixer-card">
          <div className="dj-section-head">
            <h3>Live Radio &amp; 4 Synced Loop Decks</h3>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => engine.stopAllDecks()}
              disabled={!snap.decks.some((d) => d.playing || d.armed)}
            >
              Stop All Loops
            </button>
          </div>

          <div className="dj-channels-row">
            {/* RADIO TAPE CHANNEL STRIP */}
            <div className="dj-channel-strip is-radio">
              <div className="dj-ch-head">
                <span className="dj-ch-tag radio mono">RADIO</span>
                <span className="mono device-meta">−{snap.activeDelaySeconds.toFixed(0)}s</span>
              </div>
              <div className="dj-ch-title mono">{(tunedFreqHz / 1e6).toFixed(3)} MHz</div>
              <div className="dj-ch-sub">{demodMode} · Delayed Feed</div>

              <div className="dj-radio-meter-box">
                <div className="dj-radio-vu-horiz">
                  <div
                    className="dj-radio-vu-fill"
                    style={{ width: `${Math.round(snap.vuLevels.radio * 100)}%` }}
                  />
                </div>
                <span className="mono device-meta">
                  {snap.tapeFrozen
                    ? 'TAPE FROZEN'
                    : !snap.tapeMonitor || snap.radioRoute === 'none'
                      ? 'SILENT'
                      : snap.radioRoute === 'monitor'
                        ? 'MONITOR ONLY'
                        : snap.radioRoute === 'both'
                          ? 'MON + LIVE'
                          : 'LIVE ON AIR'}
                </span>
              </div>

              <div className="dj-filter-box">
                <div className="field-label-row mono">
                  <span>FILTER</span>
                  <span>{formatFilterLabel(snap.radioFilterNorm)}</span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={snap.radioFilterNorm}
                  onChange={(e) => engine.setRadioFilter(Number(e.target.value))}
                  onDoubleClick={() => engine.setRadioFilter(0)}
                  title="Bipolar DJ Filter (Left = LPF, Center = Flat, Right = HPF · Double-click to reset)"
                />
              </div>

              <div className="dj-route-seg mono" role="radiogroup" aria-label="Radio audio routing">
                {ROUTE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={snap.radioRoute === opt.id}
                    className={`dj-route-btn is-${opt.id} ${snap.radioRoute === opt.id ? 'active' : ''}`}
                    onClick={() => {
                      engine.setRadioRoute(opt.id);
                      if ((opt.id === 'monitor' || opt.id === 'both') && snap.cueMode === 'off') {
                        setCueMenuOpen(true);
                      }
                    }}
                    title={opt.title}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="dj-fader-wrap">
                <input
                  type="range"
                  className="dj-fader-slider"
                  min={0}
                  max={1.2}
                  step={0.01}
                  value={snap.radioVolume}
                  onChange={(e) => engine.setRadioVolume(Number(e.target.value))}
                  aria-label="Radio tape volume"
                />
                <div className="dj-vu-bar">
                  <div
                    className="dj-vu-fill"
                    style={{ height: `${Math.round(snap.vuLevels.radio * 100)}%` }}
                  />
                </div>
              </div>
              <div className="dj-fader-db mono">{formatDb(snap.radioVolume)}</div>
            </div>

            {/* 4 LOOP DECK STRIPS */}
            {snap.decks.map((deck) => {
              const clip = deck.clip;
              const vu = snap.vuLevels.decks[deck.index] ?? 0;
              const isRecordingThis = holdRec?.deckIdx === deck.index;
              const recSec = isRecordingThis
                ? Math.max(0, (engine.playheadSampleAbs - holdRec.startSampleAbs) / engine.sampleRate)
                : 0;
              return (
                <div
                  key={deck.index}
                  className={`dj-channel-strip ${isRecordingThis ? 'is-recording' : ''} ${deck.playing ? 'is-playing' : ''} ${deck.armed ? 'is-armed' : ''} ${targetDeckIdx === deck.index ? 'is-target' : ''}`}
                  onClick={() => setTargetDeckIdx(deck.index)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (draggedPadIdx !== null) {
                      const padClip = snap.pads[draggedPadIdx]?.clip;
                      if (padClip) engine.loadClipToDeck(deck.index, padClip, autoLoopGrab);
                      setDraggedPadIdx(null);
                    }
                  }}
                >
                  <div className="dj-ch-head">
                    <span
                      className="dj-ch-tag mono"
                      style={clip ? { borderColor: clip.color, color: clip.color } : undefined}
                    >
                      D{deck.index + 1}
                    </span>
                    <div className="dj-ch-head-right">
                      <button
                        type="button"
                        className={`btn-tiny mono dj-hold-rec-btn ${isRecordingThis ? 'recording' : ''}`}
                        disabled={snap.bufferedSeconds < 0.2 || snap.tapeFrozen}
                        onPointerDown={(e) => handleStartDeckHoldRec(deck.index, e)}
                        onPointerUp={(e) => handleFinishDeckHoldRec(deck.index, e)}
                        onPointerCancel={(e) => handleFinishDeckHoldRec(deck.index, e)}
                        onClick={(e) => e.stopPropagation()}
                        title="Hold to record live from the playhead directly into this deck; release to capture & loop"
                      >
                        {isRecordingThis ? `● ${recSec.toFixed(1)}s` : '● Hold Rec'}
                      </button>
                      {deck.armed ? (
                        <span className="dj-armed-pill mono">
                          ⏳
                        </span>
                      ) : clip ? (
                        <button
                          type="button"
                          className="fav-icon-btn danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.clearDeck(deck.index);
                          }}
                          title="Clear deck"
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {clip ? (
                    <>
                      <div className="dj-ch-title" title={clip.name}>
                        {clip.name}
                      </div>
                      <div className="dj-ch-sub mono">
                        {clip.targetBeats
                          ? `${clip.targetBeats >= 4 ? `${clip.targetBeats / 4}b` : `${clip.targetBeats}bt`} · ${clip.warpMode === 'stretch' ? 'STR' : 'RPT'}`
                          : `${(clip.renderedSamples.length / clip.sampleRate).toFixed(2)}s · Free`}
                      </div>

                      {/* Mini Looped Waveform + Live Playhead */}
                      <div className="dj-mini-wave">
                        <svg viewBox="0 0 96 36" preserveAspectRatio="none" className="dj-mini-svg">
                          {Array.from(clip.previewPeaks).map((pk, idx) => {
                            const h = Math.max(2, pk * 32);
                            return (
                              <rect
                                key={idx}
                                x={idx}
                                y={18 - h * 0.5}
                                width={0.8}
                                height={h}
                                fill={clip.color}
                                opacity={deck.playing ? 0.92 : 0.58}
                              />
                            );
                          })}
                          {deck.playing && (
                            <line
                              x1={deck.playheadNorm * 96}
                              y1={0}
                              x2={deck.playheadNorm * 96}
                              y2={36}
                              stroke="#ffffff"
                              strokeWidth={1.4}
                            />
                          )}
                        </svg>
                      </div>

                      <div className="dj-ch-btn-row">
                        <button
                          type="button"
                          className={`btn-tiny ${deck.armed ? 'btn-warn' : deck.playing ? 'btn-play' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.toggleDeckPlay(deck.index);
                          }}
                          title={
                            deck.armed === 'stop'
                              ? 'Finishing sample to end — click again to stop immediately'
                              : deck.armed === 'start'
                                ? 'Armed to launch on next beat/bar — click to cancel'
                                : deck.playing
                                  ? deck.quantise && snap.launchQuantise !== 'free'
                                    ? 'Stop cleanly at end of sample (click twice for instant stop)'
                                    : 'Stop immediately'
                                  : deck.quantise && snap.launchQuantise !== 'free'
                                    ? 'Arm quantised launch on next beat/bar'
                                    : 'Play immediately'
                          }
                        >
                          {deck.armed === 'stop'
                            ? '⏳ End'
                            : deck.armed === 'start'
                              ? '⏳ Arm'
                              : deck.playing
                                ? '■ Stop'
                                : '▶ Play'}
                        </button>
                        <button
                          type="button"
                          className={`btn-tiny ${deck.loop ? 'btn-play' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckLoop(deck.index, !deck.loop);
                          }}
                          title="Toggle seamless loop"
                        >
                          ↻
                        </button>
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingClipRef({
                              clipId: clip.id,
                              label: `DECK ${deck.index + 1}`,
                            });
                          }}
                          title="Open Trim / Crop / Quantise / Beat Slicer Editor"
                        >
                          Edit
                        </button>
                      </div>

                      <div className="dj-filter-box">
                        <div className="field-label-row mono">
                          <span>ROT</span>
                          <span>{formatRotationLabel(clip)}</span>
                        </div>
                        <input
                          type="range"
                          min={-0.5}
                          max={0.5}
                          step={0.005}
                          value={clip.rotationNorm}
                          onChange={(e) =>
                            engine.setClipRotation(clip.id, Number(e.target.value))
                          }
                          onDoubleClick={() => engine.setClipRotation(clip.id, 0)}
                          onClick={(e) => e.stopPropagation()}
                          title="Rotate / wrap loop start & end to slip phase into sync with other decks (Double-click to reset)"
                        />
                      </div>

                      <div className="dj-filter-box">
                        <div className="field-label-row mono">
                          <span>FLT</span>
                          <span>{formatFilterLabel(deck.filterNorm)}</span>
                        </div>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.02}
                          value={deck.filterNorm}
                          onChange={(e) => engine.setDeckFilter(deck.index, Number(e.target.value))}
                          onDoubleClick={() => engine.setDeckFilter(deck.index, 0)}
                          onClick={(e) => e.stopPropagation()}
                          title="Bipolar DJ Filter (Double-click to reset)"
                        />
                      </div>

                      <div
                        className="dj-route-seg mono"
                        role="radiogroup"
                        aria-label={`Deck ${deck.index + 1} audio routing`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {ROUTE_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={deck.route === opt.id}
                            className={`dj-route-btn is-${opt.id} ${deck.route === opt.id ? 'active' : ''}`}
                            onClick={() => {
                              engine.setDeckRoute(deck.index, opt.id);
                              if (
                                (opt.id === 'monitor' || opt.id === 'both') &&
                                snap.cueMode === 'off'
                              ) {
                                setCueMenuOpen(true);
                              }
                            }}
                            title={opt.title}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="dj-ch-btn-row mono">
                        <button
                          type="button"
                          className={`btn-tiny ${deck.solo ? 'btn-warn' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckSolo(deck.index, !deck.solo);
                          }}
                          title="Solo this deck on Live output"
                        >
                          Solo
                        </button>
                        <button
                          type="button"
                          className={`btn-tiny ${deck.quantise ? 'btn-play' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckQuantise(deck.index, !deck.quantise);
                          }}
                          title={
                            deck.quantise
                              ? 'Quantised Start/Stop ON (starts on bar/beat, finishes to sample end) — click for instant Free start/stop'
                              : 'Quantised Start/Stop OFF (instant Play/Stop on this deck) — click to re-enable'
                          }
                        >
                          Q
                        </button>
                        <button
                          type="button"
                          className={`btn-tiny ${deck.sync ? 'btn-play' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckSync(deck.index, !deck.sync);
                          }}
                          title="Sync tempo to Master BPM"
                        >
                          Sync
                        </button>
                      </div>

                      <div className="dj-fader-wrap">
                        <input
                          type="range"
                          className="dj-fader-slider"
                          min={0}
                          max={1.2}
                          step={0.01}
                          value={deck.volume}
                          onChange={(e) => engine.setDeckVolume(deck.index, Number(e.target.value))}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Deck ${deck.index + 1} volume`}
                        />
                        <div className="dj-vu-bar">
                          <div className="dj-vu-fill" style={{ height: `${Math.round(vu * 100)}%` }} />
                        </div>
                      </div>
                      <div className="dj-fader-db mono">{formatDb(deck.volume)}</div>
                    </>
                  ) : (
                    <div className="dj-empty-deck">
                      <span>Empty Deck</span>
                      <small>Drag from 60s tape, drop a Pad, or press [{deck.index + 1}]</small>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* RIGHT: DYNAMIC SAMPLE PAD BANK + CROSSFADER + FX */}
        <section
          className={`dj-pads-card ${bankFileDragOver ? 'is-file-drag-over' : ''} ${padMaximized ? 'is-maximized' : ''}`}
          onDragEnter={(e) => {
            if (!hasDraggedFiles(e.dataTransfer)) return;
            e.preventDefault();
            setBankFileDragOver(true);
          }}
          onDragOver={(e) => {
            if (!hasDraggedFiles(e.dataTransfer)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!bankFileDragOver) setBankFileDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setBankFileDragOver(false);
              setDropPadIdx(null);
              setPadReorderTargetIdx(null);
            }
          }}
          onDrop={(e) => {
            if (!hasDraggedFiles(e.dataTransfer)) return;
            e.preventDefault();
            setBankFileDragOver(false);
            setDropPadIdx(null);
            if (e.dataTransfer.files.length > 0) {
              void handleImportPadFiles(e.dataTransfer.files);
            }
          }}
        >
          <div className="dj-section-head">
            <div className="dj-pad-head-left">
              <h3>
                Sample Pad Bank ({snap.pads.filter((p) => p.clip).length}/{snap.pads.length})
              </h3>
              {padMaximized && (
                <div className="dj-pad-max-clock mono">
                  <span className="dj-pad-max-bpm">{snap.masterBpm.toFixed(1)} BPM</span>
                  <div className="dj-beat-leds" aria-label={`Beat ${snap.beatIndex + 1} of 4`}>
                    {[0, 1, 2, 3].map((b) => (
                      <span
                        key={b}
                        className={`dj-beat-led ${snap.beatIndex === b ? 'on' : ''} ${b === 0 ? 'downbeat' : ''}`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="dj-pad-head-actions mono">
              <button
                type="button"
                className={`btn-tiny dj-pad-lock-btn ${padPerformLock ? 'locked' : ''}`}
                onClick={() => setPadPerformLock((v) => !v)}
                aria-pressed={padPerformLock}
                title={
                  padPerformLock
                    ? 'Performance Lock ON (pad controls hidden so taps only trigger samples) — click to show edit/routing controls'
                    : 'Performance Lock OFF — click to hide all per-pad controls for distraction-free live finger-drumming'
                }
              >
                {padPerformLock ? '🔒 Perf' : '🔓 Edit'}
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setPadConfigOpen(true)}
                title={`Configure Sample Pad grid size (currently ${snap.padRows}×${snap.padCols}, up to 8×8) & defaults for newly added samples`}
              >
                ⚙ {snap.padRows}×{snap.padCols}
              </button>
              <input
                ref={padFileInputRef}
                type="file"
                accept=".wav,audio/wav,audio/*"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handleImportPadFiles(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn-tiny"
                onClick={() => padFileInputRef.current?.click()}
                title="Load one or more WAV/audio files into empty sample pads (or drag & drop files onto any pad)"
              >
                + WAV
              </button>
              <button
                type="button"
                className={`btn-tiny ${snap.padQuantise ? 'btn-play' : ''}`}
                onClick={() => engine.setPadQuantise(!snap.padQuantise)}
                title={
                  snap.padQuantise
                    ? 'Pad Quantise ON (waits for Master beat/bar) — click for instant finger-drumming'
                    : 'Pad Quantise OFF (instant zero-latency press/release) — click to sync pads to Master Clock'
                }
              >
                Pad Q {snap.padQuantise ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => engine.stopAllPads()}
                disabled={!snap.pads.some((p) => p.playing || p.armed)}
                title="Stop all playing pads"
              >
                ■ Stop
              </button>
              <button
                type="button"
                className={`btn-tiny dj-pad-max-btn ${padMaximized ? 'active' : ''}`}
                onClick={() => setPadMaximized((v) => !v)}
                aria-pressed={padMaximized}
                title={
                  padMaximized
                    ? 'Exit full-screen touchscreen pad view (Esc)'
                    : 'Maximize Sample Pad Bank full-screen for multi-touch playing'
                }
              >
                {padMaximized ? '⤡ Restore' : '⛶ Max'}
              </button>
            </div>
          </div>

          {(bankFileDragOver || padImportNotice) && (
            <div
              className={`dj-pad-drop-banner mono ${
                bankFileDragOver
                  ? 'dragging'
                  : padImportNotice?.kind === 'warn'
                    ? 'warn'
                    : 'ok'
              }`}
            >
              {bankFileDragOver
                ? dropPadIdx !== null
                  ? `Drop WAV onto Pad ${snap.pads[dropPadIdx]?.label ?? ''} to load`
                  : 'Drop WAV file(s) onto any pad or here to fill empty slots'
                : padImportNotice?.text}
            </div>
          )}

          <div
            className={`dj-pads-grid ${padPerformLock ? 'is-perf-locked' : ''} ${snap.padCols >= 5 || snap.padRows >= 5 ? 'is-dense' : ''} ${padMaximized ? 'is-maximized' : ''}`}
            style={
              {
                '--dj-pad-cols': snap.padCols,
                '--dj-pad-rows': snap.padRows,
              } as React.CSSProperties
            }
          >
            {snap.pads.map((pad) => {
              const c = pad.clip;
              const isDropTarget = bankFileDragOver && dropPadIdx === pad.index;
              const isDragSource = draggedPadIdx === pad.index;
              const isReorderTarget =
                !padPerformLock &&
                draggedPadIdx !== null &&
                draggedPadIdx !== pad.index &&
                padReorderTargetIdx === pad.index;
              return (
                <div
                  key={pad.index}
                  className={`dj-pad ${c ? 'filled' : 'empty'} ${pad.playing ? 'playing' : ''} ${pad.armed ? 'armed' : ''} ${isDropTarget ? 'is-file-drop-target' : ''} ${isDragSource ? 'is-drag-source' : ''} ${isReorderTarget ? 'is-pad-reorder-target' : ''}`}
                  style={c && !isDropTarget && !isReorderTarget ? { borderColor: c.color } : undefined}
                  onContextMenu={(e) => e.preventDefault()}
                  onDragOver={(e) => {
                    if (!padPerformLock && draggedPadIdx !== null) {
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      if (draggedPadIdx !== pad.index && padReorderTargetIdx !== pad.index) {
                        setPadReorderTargetIdx(pad.index);
                      }
                      return;
                    }
                    if (!hasDraggedFiles(e.dataTransfer)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'copy';
                    if (!bankFileDragOver) setBankFileDragOver(true);
                    if (dropPadIdx !== pad.index) setDropPadIdx(pad.index);
                  }}
                  onDrop={(e) => {
                    if (!padPerformLock && draggedPadIdx !== null) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (draggedPadIdx !== pad.index) {
                        engine.moveOrSwapPad(draggedPadIdx, pad.index);
                      }
                      setDraggedPadIdx(null);
                      setPadReorderTargetIdx(null);
                      return;
                    }
                    if (!hasDraggedFiles(e.dataTransfer)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setBankFileDragOver(false);
                    setDropPadIdx(null);
                    if (e.dataTransfer.files.length > 0) {
                      void handleImportPadFiles(e.dataTransfer.files, pad.index);
                    }
                  }}
                  onPointerDown={(e) => {
                    if (!c) return;
                    // When unlocked, ignore interactions with utility icons, Down/Up selects, or routing buttons
                    if (
                      !padPerformLock &&
                      (e.target as HTMLElement).closest(
                        'button, select, label, .dj-pad-drag-handle, .dj-pad-controls',
                      )
                    ) {
                      return;
                    }
                    e.currentTarget.setPointerCapture(e.pointerId);
                    engine.padPointerDown(pad.index);
                  }}
                  onPointerUp={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                    engine.padPointerUp(pad.index);
                  }}
                  onPointerCancel={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                    engine.padPointerUp(pad.index);
                  }}
                >
                  <div className="dj-pad-top mono">
                    <span className="dj-pad-id">{pad.label}</span>
                    {c &&
                      (padPerformLock ? (
                        <span className={`dj-pad-route-badge is-${pad.route}`}>
                          {pad.route === 'none'
                            ? 'MUTE'
                            : pad.route === 'monitor'
                              ? 'MON'
                              : pad.route === 'both'
                                ? 'BOTH'
                                : 'LIVE'}
                        </span>
                      ) : (
                        <div className="dj-pad-mini-actions">
                          <span
                            className="dj-pad-drag-handle"
                            draggable
                            onDragStart={(e) => {
                              e.stopPropagation();
                              e.dataTransfer.effectAllowed = 'copyMove';
                              e.dataTransfer.setData('text/plain', String(pad.index));
                              setDraggedPadIdx(pad.index);
                            }}
                            onDragEnd={() => {
                              setDraggedPadIdx(null);
                              setPadReorderTargetIdx(null);
                            }}
                            title="Drag to move/swap pad or load onto Deck 1–4"
                          >
                            ⋮⋮
                          </span>
                          <button
                            type="button"
                            className="dj-pad-icon"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingClipRef({ clipId: c.id, label: `PAD ${pad.label}` });
                            }}
                            title="Edit pad clip"
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="dj-pad-icon"
                            onClick={(e) => {
                              e.stopPropagation();
                              engine.clearPad(pad.index);
                            }}
                            title="Clear pad"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                  </div>
                  {c ? (
                    <>
                      <div className="dj-pad-name" title={c.name}>
                        {c.name}
                      </div>
                      <div className="dj-pad-meta-row mono">
                        <span className="dj-pad-beats-pill">
                          {formatPadBeats(c, snap.masterBpm)}
                        </span>
                        <span className="dj-pad-sub">
                          {pad.armed
                            ? '⏳ ARM'
                            : `${(c.renderedSamples.length / c.sampleRate / c.playbackRate).toFixed(1)}s`}
                        </span>
                      </div>

                      {!padPerformLock && (
                        <div
                          className="dj-pad-controls mono"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <label
                            className="dj-pad-du-sel down"
                            title={`Pad ${pad.label} Down (Press): ${PAD_DOWN_OPTIONS.find((o) => o.id === pad.downMode)?.title ?? ''}`}
                          >
                            <span className="dj-pad-du-tag down">DN</span>
                            <select
                              aria-label={`Pad ${pad.label} down mode`}
                              value={pad.downMode}
                              onChange={(e) =>
                                engine.setPadModes(pad.index, {
                                  downMode: e.target.value as DjPadDownMode,
                                })
                              }
                            >
                              {PAD_DOWN_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label
                            className="dj-pad-du-sel up"
                            title={`Pad ${pad.label} Up (Release): ${PAD_UP_OPTIONS.find((o) => o.id === pad.upMode)?.title ?? ''}`}
                          >
                            <span className="dj-pad-du-tag up">UP</span>
                            <select
                              aria-label={`Pad ${pad.label} up mode`}
                              value={pad.upMode}
                              onChange={(e) =>
                                engine.setPadModes(pad.index, {
                                  upMode: e.target.value as DjPadUpMode,
                                })
                              }
                            >
                              {PAD_UP_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>

                          <div
                            className="dj-route-seg dj-pad-route"
                            role="radiogroup"
                            aria-label={`Pad ${pad.label} audio routing`}
                          >
                            {ROUTE_OPTIONS.map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                role="radio"
                                aria-checked={pad.route === opt.id}
                                className={`dj-route-btn is-${opt.id} ${pad.route === opt.id ? 'active' : ''}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  engine.setPadRoute(pad.index, opt.id);
                                  if (
                                    (opt.id === 'monitor' || opt.id === 'both') &&
                                    snap.cueMode === 'off'
                                  ) {
                                    setCueMenuOpen(true);
                                  }
                                }}
                                title={`Pad ${pad.label}: ${opt.title}`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="dj-pad-empty-txt mono">
                      {isDropTarget ? 'Drop WAV' : isReorderTarget ? 'Move here' : 'Empty'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Radio <-> Loops Crossfader & Momentary FX */}
          <div className="dj-perf-box">
            <div className="field-label-row mono">
              <span style={{ color: '#67e8f9' }}>LIVE RADIO</span>
              <span className="device-meta">
                {snap.crossfader < 0.08
                  ? 'RADIO ONLY'
                  : snap.crossfader > 0.92
                    ? 'LOOPS ONLY'
                    : Math.abs(snap.crossfader - 0.5) < 0.06
                      ? '50/50 BLEND'
                      : `${Math.round((1 - snap.crossfader) * 100)}/${Math.round(snap.crossfader * 100)}`}
              </span>
              <span style={{ color: '#6ee7b7' }}>LOOP DECKS</span>
            </div>
            <input
              type="range"
              className="dj-crossfader"
              min={0}
              max={1}
              step={0.01}
              value={snap.crossfader}
              onChange={(e) => engine.setCrossfader(Number(e.target.value))}
              onDoubleClick={() => engine.setCrossfader(0.5)}
              title="Crossfade between Live Delayed Radio and Loop Decks (Double-click to center)"
            />

            <div className="dj-fx-label">MOMENTARY PERFORMANCE FX (HOLD):</div>
            <div className="dj-fx-row">
              {FX_BUTTONS.map((fx) => (
                <button
                  key={fx.id}
                  type="button"
                  className={`btn-tiny mono dj-fx-btn ${snap.activeFx[fx.id] ? 'btn-play active' : ''}`}
                  title={fx.hint}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    void engine.ensureStarted();
                    engine.setMomentaryFx(fx.id, true);
                  }}
                  onPointerUp={() => engine.setMomentaryFx(fx.id, false)}
                  onPointerCancel={() => engine.setMomentaryFx(fx.id, false)}
                >
                  {fx.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Sample Pad Bank Configuration Modal */}
      {padConfigOpen && (
        <DjPadConfigModal
          padRows={snap.padRows}
          padCols={snap.padCols}
          loadedCount={snap.pads.filter((p) => p.clip).length}
          defaults={snap.padDefaults}
          onChangeGridSize={(rows, cols) => engine.setPadGridSize(rows, cols)}
          onChangeDefaults={(partial, applyToExisting) => {
            engine.setPadDefaults(partial, applyToExisting);
            if (
              (partial.route === 'monitor' || partial.route === 'both') &&
              snap.cueMode === 'off'
            ) {
              setCueMenuOpen(true);
            }
          }}
          onClose={() => setPadConfigOpen(false)}
        />
      )}

      {/* Sample Trim / Crop / Quantise / Beat Slicer Modal */}
      {editingClip && editingClipRef && (
        <DjSampleEditorModal
          clip={editingClip}
          deckLabel={editingClipRef.label}
          masterBpm={snap.masterBpm}
          cueActive={snap.cueMode !== 'off'}
          engine={engine}
          onClose={() => setEditingClipRef(null)}
        />
      )}
    </div>
  );
};
