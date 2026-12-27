import React, { useMemo } from 'react';
import {
  computeDipoleGuidance,
  type AntennaMeasurement,
  type TunerMetricMode,
  type TunerResponseMode,
} from '../../dsp/antennaTuner';

export interface AntennaTunerState {
  toneEnabled: boolean;
  metric: TunerMetricMode;
  response: TunerResponseMode;
  halfSpanDb: 10 | 15 | 25;
  toneVolume: number;
  peakChime: boolean;
}

interface AntennaTunerPanelProps {
  isConnected: boolean;
  tunedFreqHz: number;
  autoGain: boolean;
  tunerState: AntennaTunerState;
  measurement: AntennaMeasurement | null;
  historyDb: readonly number[];
  onUpdateState: (partial: Partial<AntennaTunerState>) => void;
  onToggleTone: () => void;
  onSetBaseline: () => void;
  onResetPeak: () => void;
  onDisableHardwareAgc: () => void;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): string {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function formatCm(cm: number): string {
  if (cm >= 100) return `${(cm / 100).toFixed(2)} m`;
  if (cm >= 10) return `${cm.toFixed(1)} cm`;
  return `${cm.toFixed(2)} cm`;
}

export const AntennaTunerPanel: React.FC<AntennaTunerPanelProps> = ({
  isConnected,
  tunedFreqHz,
  autoGain,
  tunerState,
  measurement,
  historyDb,
  onUpdateState,
  onToggleTone,
  onSetBaseline,
  onResetPeak,
  onDisableHardwareAgc,
}) => {
  const dipole = useMemo(() => computeDipoleGuidance(tunedFreqHz), [tunedFreqHz]);

  const norm = measurement ? measurement.gaugeNormalized : 0.5;
  const peakNorm = measurement ? measurement.peakNormalized : 0.5;
  const atPeak = measurement !== null && measurement.deltaFromPeakDb >= -0.35;

  // 220° dial from -110° (bottom-left) to +110° (bottom-right); 0° (top) = Baseline
  const startDeg = -110;
  const endDeg = 110;
  const sweepDeg = endDeg - startDeg;
  const needleDeg = startDeg + norm * sweepDeg;
  const peakDeg = startDeg + peakNorm * sweepDeg;

  const cx = 130;
  const cy = 96;
  const radius = 74;

  const bgArc = describeArc(cx, cy, radius, startDeg, endDeg);
  const activeArc =
    norm > 0.01 ? describeArc(cx, cy, radius, startDeg, Math.max(startDeg + 1, needleDeg)) : '';
  const needleTip = polarToCartesian(cx, cy, radius - 10, needleDeg);
  const peakOuter = polarToCartesian(cx, cy, radius + 7, peakDeg);
  const peakInner = polarToCartesian(cx, cy, radius - 6, peakDeg);
  const baseOuter = polarToCartesian(cx, cy, radius + 5, 0);
  const baseInner = polarToCartesian(cx, cy, radius - 5, 0);

  // Build 15-second sparkline path
  const sparkline = useMemo(() => {
    if (historyDb.length < 2 || !measurement) return null;
    const w = 260;
    const h = 44;
    const minVal = Math.min(...historyDb, measurement.smoothedDb) - 1.5;
    const maxVal = Math.max(...historyDb, measurement.peakDb) + 1.5;
    const span = Math.max(4, maxVal - minVal);

    const pts = historyDb.map((v, i) => {
      const x = (i / (historyDb.length - 1)) * w;
      const y = h - ((v - minVal) / span) * (h - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const peakY = h - ((measurement.peakDb - minVal) / span) * (h - 6) - 3;
    return { path: `M ${pts.join(' L ')}`, peakY: Math.max(2, Math.min(h - 2, peakY)), w, h };
  }, [historyDb, measurement]);

  const primaryReadout = measurement
    ? tunerState.metric === 'snr'
      ? `+${measurement.smoothedDb.toFixed(1)} dB`
      : `${measurement.smoothedDb.toFixed(1)} dBFS`
    : '—';

  const peakReadout = measurement
    ? tunerState.metric === 'snr'
      ? `+${measurement.peakDb.toFixed(1)} dB`
      : `${measurement.peakDb.toFixed(1)} dBFS`
    : '—';

  const deltaBaseText = measurement
    ? `${measurement.deltaFromBaselineDb >= 0 ? '+' : ''}${measurement.deltaFromBaselineDb.toFixed(1)} dB`
    : '—';

  return (
    <>
      <section className="control-card">
        <div className="card-header">
          <h3>Sonic Antenna Tuner</h3>
          <span className={`badge ${tunerState.toneEnabled ? 'badge-live' : 'badge-scan'}`}>
            {tunerState.toneEnabled
              ? `${Math.round(measurement?.toneFreqHz ?? 520)} Hz`
              : 'STANDBY'}
          </span>
        </div>

        {autoGain && (
          <div className="tuner-agc-warn">
            <span>Hardware AGC is ON — it lowers gain as your antenna improves.</span>
            <button className="btn-tiny btn-warn" onClick={onDisableHardwareAgc}>
              Disable AGC
            </button>
          </div>
        )}

        {/* High-Visibility Across-the-Room Semicircular Peak Gauge */}
        <div className={`tuner-gauge-box ${atPeak && isConnected ? 'at-peak' : ''}`}>
          <svg viewBox="0 0 260 132" className="tuner-gauge-svg" aria-label="Antenna signal meter">
            <defs>
              <linearGradient id="tunerArcGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#3b82f6" />
                <stop offset="45%" stopColor="#38bdf8" />
                <stop offset="78%" stopColor="#34d399" />
                <stop offset="100%" stopColor="#fbbf24" />
              </linearGradient>
            </defs>

            {/* Track arc */}
            <path
              d={bgArc}
              fill="none"
              stroke="rgba(148, 163, 184, 0.16)"
              strokeWidth="10"
              strokeLinecap="round"
            />

            {/* Live active arc */}
            {isConnected && activeArc && (
              <path
                d={activeArc}
                fill="none"
                stroke="url(#tunerArcGrad)"
                strokeWidth="10"
                strokeLinecap="round"
              />
            )}

            {/* Baseline center tick (12 o'clock) */}
            <line
              x1={baseInner.x}
              y1={baseInner.y}
              x2={baseOuter.x}
              y2={baseOuter.y}
              stroke="rgba(226, 232, 240, 0.55)"
              strokeWidth="1.5"
            />

            {/* Sticky Peak Hold marker (amber) */}
            {isConnected && measurement && (
              <line
                x1={peakInner.x}
                y1={peakInner.y}
                x2={peakOuter.x}
                y2={peakOuter.y}
                stroke="#fbbf24"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            )}

            {/* Live Needle */}
            {isConnected && measurement && (
              <>
                <line
                  x1={cx}
                  y1={cy}
                  x2={needleTip.x}
                  y2={needleTip.y}
                  stroke={atPeak ? '#fbbf24' : '#f8fafc'}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
                <circle cx={cx} cy={cy} r="4.5" fill={atPeak ? '#fbbf24' : '#38bdf8'} />
              </>
            )}

            {/* Scale labels */}
            <text x="38" y="124" className="tuner-scale-txt">
              -{tunerState.halfSpanDb} dB
            </text>
            <text x="130" y="13" textAnchor="middle" className="tuner-scale-txt">
              BASE
            </text>
            <text x="222" y="124" textAnchor="end" className="tuner-scale-txt">
              +{tunerState.halfSpanDb} dB
            </text>
          </svg>

          <div className="tuner-big-readout">
            <div className={`tuner-main-db mono ${atPeak && isConnected ? 'peak-glow' : ''}`}>
              {isConnected ? primaryReadout : 'No Signal'}
            </div>
            <div className="tuner-sub-stats mono">
              <span>
                Δ Base: <strong>{isConnected ? deltaBaseText : '—'}</strong>
              </span>
              <span>
                Peak: <strong className="tuner-peak-val">{isConnected ? peakReadout : '—'}</strong>
              </span>
            </div>
            {isConnected && measurement && (
              <div className="tuner-peak-status">
                {atPeak
                  ? '★ AT BEST PEAK'
                  : `${measurement.deltaFromPeakDb.toFixed(1)} dB below peak`}
              </div>
            )}
          </div>

          {/* 15-Second Rolling Trend Sparkline */}
          <div className="tuner-spark-wrap">
            <svg viewBox="0 0 260 44" className="tuner-spark-svg" aria-label="15-second signal trend">
              {sparkline ? (
                <>
                  <line
                    x1="0"
                    y1={sparkline.peakY}
                    x2={sparkline.w}
                    y2={sparkline.peakY}
                    stroke="rgba(251, 191, 36, 0.45)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <path
                    d={sparkline.path}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                </>
              ) : (
                <text x="130" y="25" textAnchor="middle" className="tuner-scale-txt">
                  {isConnected ? 'Collecting 15s history…' : 'Connect SDR to measure signal'}
                </text>
              )}
            </svg>
          </div>
        </div>

        {/* Hands-Free Primary Tone Toggle + Baseline / Peak Actions */}
        <button
          className={`btn ${tunerState.toneEnabled ? 'btn-danger' : 'btn-play-lg'}`}
          disabled={!isConnected}
          onClick={onToggleTone}
          title="Plays a continuous pitch-mapped tone (higher pitch = stronger signal) and auto-mutes radio static"
        >
          {tunerState.toneEnabled ? '■ Stop Alignment Tone' : '▶ Start Alignment Tone'}
        </button>

        <div className="two-col">
          <button
            className="btn-tiny"
            disabled={!isConnected}
            onClick={onSetBaseline}
            title="Re-center the middle pitch and gauge 12-o'clock tick on the current signal level"
          >
            Set Baseline (0 dB)
          </button>
          <button
            className="btn-tiny"
            disabled={!isConnected}
            onClick={onResetPeak}
            title="Clear the sticky amber Peak Hold marker"
          >
            Reset Peak
          </button>
        </div>

        <div className="divider" />

        {/* Metric Mode */}
        <div className="field-label-row">
          <span>Measurement Metric</span>
          <span className="mono">
            {tunerState.metric === 'snr' ? 'Peak − Noise Floor' : 'Channel Power'}
          </span>
        </div>
        <div className="two-col">
          <button
            className={`mode-btn ${tunerState.metric === 'snr' ? 'active' : ''}`}
            onClick={() => onUpdateState({ metric: 'snr' })}
            title="Peaks signal clarity above the ambient noise floor (best for avoiding local EMI)"
          >
            SNR (Recommended)
          </button>
          <button
            className={`mode-btn ${tunerState.metric === 'power' ? 'active' : ''}`}
            onClick={() => onUpdateState({ metric: 'power' })}
            title="Measures absolute VFO channel power in dBFS"
          >
            Raw Power
          </button>
        </div>

        {/* Smoothing / Burst Hold */}
        <div className="field-label-row">
          <span>Response / Hold</span>
        </div>
        <div className="three-col">
          <button
            className={`mode-btn ${tunerState.response === 'fast' ? 'active' : ''}`}
            onClick={() => onUpdateState({ response: 'fast' })}
            title="Fast ~110 ms response for sweeping or extending telescopic rods"
          >
            Fast
          </button>
          <button
            className={`mode-btn ${tunerState.response === 'medium' ? 'active' : ''}`}
            onClick={() => onUpdateState({ response: 'medium' })}
            title="Smooth ~300 ms averaging for steady signals"
          >
            Smooth
          </button>
          <button
            className={`mode-btn ${tunerState.response === 'burst' ? 'active' : ''}`}
            onClick={() => onUpdateState({ response: 'burst' })}
            title="Holds strongest burst over 2 seconds — ideal for ADS-B, ACARS, LoRa, or airband"
          >
            Burst 2s
          </button>
        </div>

        {/* Pitch Sensitivity Span */}
        <div className="field-label-row">
          <span>Pitch Sensitivity Span</span>
          <span className="mono">±{tunerState.halfSpanDb} dB</span>
        </div>
        <div className="three-col">
          {([10, 15, 25] as const).map((span) => (
            <button
              key={span}
              className={`mode-btn ${tunerState.halfSpanDb === span ? 'active' : ''}`}
              onClick={() => onUpdateState({ halfSpanDb: span })}
            >
              ±{span} dB
            </button>
          ))}
        </div>

        {/* Tone Volume + New Peak Chime */}
        <div className="slider-field">
          <div className="field-label-row">
            <span>Tone Volume</span>
            <span className="mono">{Math.round(tunerState.toneVolume * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.05}
            max={1}
            step={0.05}
            value={tunerState.toneVolume}
            onChange={(e) => onUpdateState({ toneVolume: Number(e.target.value) })}
          />
        </div>

        <label
          className="checkbox-label"
          title="Play a crisp two-note high chime whenever you beat your previous signal peak"
        >
          <input
            type="checkbox"
            checked={tunerState.peakChime}
            onChange={(e) => onUpdateState({ peakChime: e.target.checked })}
          />
          <span>Chime on New Best Peak (hands-free)</span>
        </label>
      </section>

      {/* Telescopic Dipole Length Calculator & Live RF Breakdown */}
      <section className="control-card">
        <div className="card-header">
          <h3>Dipole Guide (λ/4)</h3>
          <span className="mono accent-text">{dipole.freqMhz.toFixed(3)} MHz</span>
        </div>

        <div className="kv-row">
          <span>Each Element (λ/4)</span>
          <strong className="mono accent-text">{formatCm(dipole.elementCm)}</strong>
        </div>
        <div className="kv-row">
          <span>Total Dipole Span</span>
          <span className="mono">{formatCm(dipole.totalDipoleCm)}</span>
        </div>
        <div className="kv-row">
          <span>Polarization</span>
          <span className="mono">{dipole.polarization}</span>
        </div>
        {isConnected && measurement && (
          <>
            <div className="divider" />
            <div className="kv-row">
              <span>VFO Peak / Floor</span>
              <span className="mono">
                {measurement.signalPowerDb.toFixed(1)} / {measurement.noiseFloorDb.toFixed(1)} dBFS
              </span>
            </div>
          </>
        )}
      </section>
    </>
  );
};
