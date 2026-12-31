import React, { useEffect, useState } from 'react';
import type {
  DjClipData,
  DjEngineSnapshot,
  DjFxType,
  DjLaunchQuantise,
  RadioDjEngine,
} from '../../dj/djMixerEngine';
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
  const [targetDeckIdx, setTargetDeckIdx] = useState<number>(0);
  const [autoLoopGrab, setAutoLoopGrab] = useState<boolean>(true);
  const [selection, setSelection] = useState<TapeSelection | null>(null);
  const [editingClipRef, setEditingClipRef] = useState<{ clipId: string; label: string } | null>(
    null,
  );
  const [draggedPadIdx, setDraggedPadIdx] = useState<number | null>(null);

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
      if (editingClipRef) return;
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
  }, [engine, autoLoopGrab, editingClipRef]);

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
            <div className="dj-bpm-group">
              <button
                type="button"
                className="btn-tiny"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm - 0.5);
                }}
                title="Decrease Master BPM by 0.5"
              >
                −
              </button>
              <span className="dj-bpm-readout mono" title="Master Clock BPM">
                {snap.masterBpm.toFixed(1)} <small>BPM</small>
              </span>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => {
                  engine.setAutoBpm(false);
                  engine.setMasterBpm(snap.masterBpm + 0.5);
                }}
                title="Increase Master BPM by 0.5"
              >
                +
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
          onChangeSelection={setSelection}
          onSendSelectionToDeck={handleSendSelectionToDeck}
          onSendSelectionToPad={handleSendSelectionToPad}
          onEditSelection={handleEditSelection}
          onStartMonitoringEarly={() => engine.startMonitoringEarly()}
        />

        {/* Instant Beat-Quantised Grab Strip */}
        <div className="dj-grab-strip">
          <span className="dj-mini-lbl">INSTANT BEAT GRAB:</span>
          <div className="dj-grab-btns">
            {INSTANT_GRAB_BEATS.map((item) => (
              <button
                key={item.label}
                type="button"
                className="btn-tiny mono"
                disabled={snap.bufferedSeconds < 1}
                onClick={() => handleInstantGrab(item.beats)}
                title={`Grab ${item.label} behind the playhead onto Deck ${targetDeckIdx + 1}`}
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
                  {snap.tapeFrozen ? 'TAPE FROZEN' : snap.tapeMonitor ? 'ON AIR' : 'MUTED'}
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

              <div className="dj-ch-btn-row">
                <button
                  type="button"
                  className={`btn-tiny ${snap.radioMuted ? 'btn-danger' : 'btn-play'}`}
                  onClick={() => engine.setRadioMuted(!snap.radioMuted)}
                >
                  {snap.radioMuted ? 'Muted' : 'On Air'}
                </button>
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
              return (
                <div
                  key={deck.index}
                  className={`dj-channel-strip ${deck.playing ? 'is-playing' : ''} ${deck.armed ? 'is-armed' : ''} ${targetDeckIdx === deck.index ? 'is-target' : ''}`}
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
                      DECK {deck.index + 1}
                    </span>
                    {deck.armed ? (
                      <span className="dj-armed-pill mono">
                        ⏳ {deck.armed === 'start' ? 'NEXT' : 'STOP'}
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
                          className={`btn-tiny ${deck.playing ? 'btn-play' : deck.armed ? 'btn-warn' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.toggleDeckPlay(deck.index);
                          }}
                        >
                          {deck.playing ? '■ Stop' : deck.armed ? '⏳ Arm' : '▶ Play'}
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

                      <div className="dj-ch-btn-row mono">
                        <button
                          type="button"
                          className={`btn-tiny ${deck.muted ? 'btn-danger' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckMuted(deck.index, !deck.muted);
                          }}
                        >
                          M
                        </button>
                        <button
                          type="button"
                          className={`btn-tiny ${deck.solo ? 'btn-warn' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckSolo(deck.index, !deck.solo);
                          }}
                        >
                          S
                        </button>
                        <button
                          type="button"
                          className={`btn-tiny ${deck.sync ? 'btn-play' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.setDeckSync(deck.index, !deck.sync);
                          }}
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

        {/* RIGHT: 12-PAD CLIP BANK + CROSSFADER + MOMENTARY FX */}
        <section className="dj-pads-card">
          <div className="dj-section-head">
            <h3>Sample Pad Bank (Click = Fire · Drag → Deck)</h3>
            <span className="mono device-meta">
              {snap.pads.filter((p) => p.clip).length}/12
            </span>
          </div>

          <div className="dj-pads-grid">
            {snap.pads.map((pad) => {
              const c = pad.clip;
              return (
                <div
                  key={pad.index}
                  className={`dj-pad ${c ? 'filled' : 'empty'} ${pad.playing ? 'playing' : ''} ${pad.armed ? 'armed' : ''}`}
                  style={c ? { borderColor: c.color } : undefined}
                  draggable={Boolean(c)}
                  onDragStart={() => setDraggedPadIdx(pad.index)}
                  onDragEnd={() => setDraggedPadIdx(null)}
                  onClick={() => {
                    if (c) engine.triggerPad(pad.index);
                  }}
                >
                  <div className="dj-pad-top mono">
                    <span>{pad.label}</span>
                    {c && (
                      <div className="dj-pad-mini-actions">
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
                    )}
                  </div>
                  {c ? (
                    <>
                      <div className="dj-pad-name">{c.name}</div>
                      <div className="dj-pad-sub mono">
                        {pad.armed
                          ? '⏳ ARMED'
                          : `${(c.renderedSamples.length / c.sampleRate).toFixed(2)}s`}
                      </div>
                    </>
                  ) : (
                    <div className="dj-pad-empty-txt mono">Empty</div>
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

      {/* Sample Trim / Crop / Quantise / Beat Slicer Modal */}
      {editingClip && editingClipRef && (
        <DjSampleEditorModal
          clip={editingClip}
          deckLabel={editingClipRef.label}
          masterBpm={snap.masterBpm}
          engine={engine}
          onClose={() => setEditingClipRef(null)}
        />
      )}
    </div>
  );
};
