import React, { useState } from 'react';
import type {
  DjAudioRoute,
  DjPadDefaults,
  DjPadDownMode,
  DjPadUpMode,
} from '../../dj/djMixerEngine';

interface DjPadConfigModalProps {
  padRows: number;
  padCols: number;
  loadedCount: number;
  defaults: DjPadDefaults;
  onChangeGridSize: (rows: number, cols: number) => void;
  onChangeDefaults: (partial: Partial<DjPadDefaults>, applyToExisting?: boolean) => void;
  onClose: () => void;
}

const SIZE_PRESETS: Array<{ label: string; rows: number; cols: number }> = [
  { label: '3×4', rows: 3, cols: 4 },
  { label: '4×4', rows: 4, cols: 4 },
  { label: '5×5', rows: 5, cols: 5 },
  { label: '6×6', rows: 6, cols: 6 },
  { label: '4×8', rows: 4, cols: 8 },
  { label: '8×8', rows: 8, cols: 8 },
];

const DIM_NUMS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const DOWN_OPTIONS: Array<{ id: DjPadDownMode; label: string; title: string }> = [
  { id: 'retrigger', label: 'Retrig', title: 'Press restarts cleanly from beginning' },
  { id: 'oneshot', label: '1-Shot', title: 'Press layers overlapping one-shot hits' },
  { id: 'toggle', label: 'Toggle', title: 'Press toggles playback start/stop' },
  { id: 'loop', label: 'Loop', title: 'Press starts looping from beginning' },
  { id: 'loop_toggle', label: 'Loop Tgl', title: 'Press toggles continuous loop on/off' },
];

const UP_OPTIONS: Array<{ id: DjPadUpMode; label: string; title: string }> = [
  { id: 'continue', label: 'Continue', title: 'Release does nothing (plays/loops on)' },
  { id: 'stop', label: 'Gate Stop', title: 'Release immediately stops with smooth fade' },
  { id: 'finish', label: 'Finish Loop', title: 'Release exits loop and plays cleanly to end' },
];

const TRIGGER_PRESETS: Array<{
  label: string;
  downMode: DjPadDownMode;
  upMode: DjPadUpMode;
}> = [
  { label: 'One-Shot', downMode: 'oneshot', upMode: 'continue' },
  { label: 'Retrig', downMode: 'retrigger', upMode: 'continue' },
  { label: 'Gate', downMode: 'retrigger', upMode: 'stop' },
  { label: 'Loop Hold', downMode: 'loop', upMode: 'stop' },
  { label: 'Loop Tgl', downMode: 'loop_toggle', upMode: 'continue' },
];

const ROUTE_OPTIONS: Array<{ id: DjAudioRoute; label: string; title: string }> = [
  { id: 'none', label: 'None', title: 'Muted (neither Monitor nor Live)' },
  { id: 'monitor', label: 'Mon', title: 'Monitor / Headphones Cue only' },
  { id: 'both', label: 'Both', title: 'Monitor Headphones + Live Main' },
  { id: 'live', label: 'Live', title: 'Live Main speakers only' },
];

export const DjPadConfigModal: React.FC<DjPadConfigModalProps> = ({
  padRows,
  padCols,
  loadedCount,
  defaults,
  onChangeGridSize,
  onChangeDefaults,
  onClose,
}) => {
  const [appliedFlash, setAppliedFlash] = useState(false);
  const totalPads = padRows * padCols;
  const lastRowChar = String.fromCharCode(64 + padRows);

  const handleApplyAll = () => {
    onChangeDefaults(defaults, true);
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 1800);
  };

  return (
    <div
      className="modal-backdrop sweep-id-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Sample Pad Configuration"
      onClick={onClose}
    >
      <div className="dj-pad-config-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dj-editor-head">
          <div className="dj-editor-title-block">
            <span className="sweep-pill emerald">SAMPLE PAD CONFIG</span>
            <span className="mono device-meta">
              {padRows}×{padCols} ({totalPads} pads · A1–{lastRowChar}
              {padCols})
            </span>
          </div>
          <button type="button" className="btn-tiny" onClick={onClose}>
            ✕ Close
          </button>
        </div>

        {/* SECTION 1: PAD GRID SIZE */}
        <div className="dj-pad-cfg-section">
          <div className="dj-pad-cfg-title-row">
            <h4>Pad Grid Size (up to 8×8)</h4>
            <span className="mono device-meta">Resizing keeps loaded samples intact</span>
          </div>

          <div className="dj-pad-cfg-presets mono">
            {SIZE_PRESETS.map((p) => {
              const active = padRows === p.rows && padCols === p.cols;
              return (
                <button
                  key={p.label}
                  type="button"
                  className={`btn-tiny ${active ? 'btn-play' : ''}`}
                  onClick={() => onChangeGridSize(p.rows, p.cols)}
                >
                  {p.label} <small>({p.rows * p.cols})</small>
                </button>
              );
            })}
          </div>

          <div className="dj-pad-cfg-dim-grid mono">
            <div className="dj-pad-cfg-dim-row">
              <span className="dj-pad-cfg-dim-lbl">ROWS</span>
              <div className="dj-pad-cfg-num-strip">
                {DIM_NUMS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`dj-cfg-num-btn ${padRows === n ? 'active' : ''}`}
                    onClick={() => onChangeGridSize(n, padCols)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="dj-pad-cfg-dim-row">
              <span className="dj-pad-cfg-dim-lbl">COLS</span>
              <div className="dj-pad-cfg-num-strip">
                {DIM_NUMS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`dj-cfg-num-btn ${padCols === n ? 'active' : ''}`}
                    onClick={() => onChangeGridSize(padRows, n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="dj-pad-cfg-preview-wrap">
            <div
              className="dj-pad-cfg-preview"
              style={{
                gridTemplateColumns: `repeat(${padCols}, minmax(0, 1fr))`,
              }}
              aria-hidden="true"
            >
              {Array.from({ length: totalPads }, (_, idx) => (
                <span key={idx} className="dj-pad-cfg-cell" />
              ))}
            </div>
            <div className="mono device-meta">
              {padRows >= 5 || padCols >= 5
                ? 'Tip: Enable 🔒 Perf Lock on large grids (5×5–8×8) for clean Launchpad-style finger-drumming.'
                : 'Loaded samples stay preserved if you shrink and expand the grid later.'}
            </div>
          </div>
        </div>

        {/* SECTION 2: DEFAULTS FOR NEWLY ADDED SAMPLES */}
        <div className="dj-pad-cfg-section">
          <div className="dj-pad-cfg-title-row">
            <h4>Defaults for Newly Added Samples</h4>
            <span className="mono device-meta">Applied to dropped WAVs, grabs &amp; slices</span>
          </div>

          <div className="dj-pad-cfg-presets mono">
            {TRIGGER_PRESETS.map((pr) => {
              const active =
                defaults.downMode === pr.downMode && defaults.upMode === pr.upMode;
              return (
                <button
                  key={pr.label}
                  type="button"
                  className={`btn-tiny ${active ? 'btn-play' : ''}`}
                  onClick={() =>
                    onChangeDefaults({ downMode: pr.downMode, upMode: pr.upMode }, false)
                  }
                >
                  {pr.label}
                </button>
              );
            })}
          </div>

          <div className="dj-pad-cfg-def-rows mono">
            <div className="dj-pad-cfg-def-row">
              <span className="dj-pad-du-tag down">DOWN</span>
              <div className="dj-pad-cfg-pills">
                {DOWN_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dj-cfg-pill ${defaults.downMode === opt.id ? 'active down' : ''}`}
                    onClick={() => onChangeDefaults({ downMode: opt.id }, false)}
                    title={opt.title}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="dj-pad-cfg-def-row">
              <span className="dj-pad-du-tag up">UP</span>
              <div className="dj-pad-cfg-pills">
                {UP_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dj-cfg-pill ${defaults.upMode === opt.id ? 'active up' : ''}`}
                    onClick={() => onChangeDefaults({ upMode: opt.id }, false)}
                    title={opt.title}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="dj-pad-cfg-def-row">
              <span className="dj-pad-du-tag out">OUT</span>
              <div className="dj-route-seg dj-pad-cfg-route" role="radiogroup">
                {ROUTE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={defaults.route === opt.id}
                    className={`dj-route-btn is-${opt.id} ${defaults.route === opt.id ? 'active' : ''}`}
                    onClick={() => onChangeDefaults({ route: opt.id }, false)}
                    title={opt.title}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="dj-pad-cfg-foot">
            <button
              type="button"
              className={`btn-tiny mono ${appliedFlash ? 'btn-play' : ''}`}
              disabled={loadedCount === 0}
              onClick={handleApplyAll}
              title="Overwrite Down/Up & Output Routing on all currently loaded pads with these defaults"
            >
              {appliedFlash
                ? '✓ Applied to All Loaded Pads'
                : `Apply Defaults to All ${loadedCount} Loaded Pad${loadedCount === 1 ? '' : 's'}`}
            </button>
            <button type="button" className="btn-tiny btn-play mono" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
