import React, { useMemo, useRef, useState } from 'react';
import { findBandsAtFrequency } from '../../data/bandPlan';
import type { RegionId } from '../../data/regionProfiles';
import type { DemodulationMode, DspTelemetry, RdsSnapshot } from '../../types/sdr';

interface MobileMiniTunerProps {
  tunedFreqHz: number;
  mode: DemodulationMode;
  bandwidthHz: number;
  regionId: RegionId;
  demodPlaying: boolean;
  digitalAudioActive: boolean;
  muted: boolean;
  isCurrentFavourited: boolean;
  telemetry: DspTelemetry;
  rds: RdsSnapshot | null;
  onOpenFrequencyModal: () => void;
  onOpenControlsSheet: () => void;
  onSetTunedFrequency: (freqHz: number) => void;
  onToggleDemodPlay: () => void;
  onQuickBookmark: () => void;
}

function getSwipeStepHz(mode: DemodulationMode): number {
  if (mode === 'WFM') return 100_000;
  if (mode === 'NFM') return 12_500;
  if (mode === 'AM') return 5_000;
  return 1_000; // USB / LSB
}

function formatBandwidthCompact(bwHz: number): string {
  if (bwHz >= 1000) {
    const khz = bwHz / 1000;
    return `${khz >= 100 ? Math.round(khz) : khz.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${Math.round(bwHz)}Hz`;
}

export const MobileMiniTuner: React.FC<MobileMiniTunerProps> = ({
  tunedFreqHz,
  mode,
  bandwidthHz,
  regionId,
  demodPlaying,
  digitalAudioActive,
  muted,
  isCurrentFavourited,
  telemetry,
  rds,
  onOpenFrequencyModal,
  onOpenControlsSheet,
  onSetTunedFrequency,
  onToggleDemodPlay,
  onQuickBookmark,
}) => {
  const [swipeDeltaHz, setSwipeDeltaHz] = useState<number>(0);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startFreqHz: number;
    axis: 'none' | 'x' | 'y';
    moved: boolean;
    lastAppliedSteps: number;
  } | null>(null);

  const bandLabel = useMemo(() => {
    const bands = findBandsAtFrequency(tunedFreqHz, regionId);
    return bands.length > 0 ? bands[bands.length - 1].label : null;
  }, [tunedFreqHz, regionId]);

  const signalDb = Number.isFinite(telemetry.signalPowerDb) ? telemetry.signalPowerDb : -95;
  const meterPct = Math.max(4, Math.min(100, ((signalDb + 95) / 80) * 100));
  const meterClass = signalDb > -45 ? 'strong' : signalDb > -70 ? 'mid' : 'weak';

  const rdsHeadline =
    mode === 'WFM' && rds && (rds.ps || rds.stereoPilot)
      ? [
          rds.ps ? `RDS · ${rds.ps.trim()}` : 'FM',
          rds.stereoPilot ? 'STEREO' : 'MONO',
        ].join(' · ')
      : bandLabel ?? 'RF Spectrum';

  const mhzStr = (tunedFreqHz / 1_000_000).toFixed(4);
  const stepHz = getSwipeStepHz(mode);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startFreqHz: tunedFreqHz,
      axis: 'none',
      moved: false,
      lastAppliedSteps: 0,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;

    if (d.axis === 'none' && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      d.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      d.moved = true;
    }

    if (d.axis === 'x') {
      // 24px horizontal drag = 1 adaptive channel step
      const steps = Math.trunc(dx / 24);
      if (steps !== d.lastAppliedSteps) {
        d.lastAppliedSteps = steps;
        const deltaHz = steps * stepHz;
        setSwipeDeltaHz(deltaHz);
        const nextFreq = Math.max(100_000, Math.min(1_750_000_000, d.startFreqHz + deltaHz));
        onSetTunedFrequency(nextFreq);
      }
    } else if (d.axis === 'y' && dy < -34) {
      // Pull up anywhere on the mini-tuner to pop open the live split Controls sheet
      dragRef.current = null;
      setSwipeDeltaHz(0);
      onOpenControlsSheet();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const wasTap = !d.moved;
    dragRef.current = null;
    setSwipeDeltaHz(0);
    if (wasTap) {
      onOpenFrequencyModal();
    }
  };

  const audioRunning = demodPlaying || digitalAudioActive;

  return (
    <div
      className={`m-mini-tuner ${swipeDeltaHz !== 0 ? 'scrubbing' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      role="region"
      aria-label="Frequency tuner"
    >
      {/* Top pull-up handle to open Split Control Sheet */}
      <button
        type="button"
        className="m-mini-handle-hit"
        onClick={(e) => {
          e.stopPropagation();
          onOpenControlsSheet();
        }}
        aria-label="Open controls sheet"
      >
        <span className="m-sheet-grabber" />
      </button>

      {/* Top micro status line: RDS / Band Plan + S-Meter */}
      <div className="m-mini-meta-row">
        <span className="m-mini-rds" title={rdsHeadline}>
          {rdsHeadline}
        </span>
        <div className="m-mini-smeter" aria-label={`Signal ${Math.round(signalDb)} dB`}>
          <div className="m-smeter-track">
            <div className={`m-smeter-fill ${meterClass}`} style={{ width: `${meterPct}%` }} />
          </div>
          <span className="m-smeter-db mono">{Math.round(signalDb)} dB</span>
        </div>
      </div>

      {/* Main row: Big Frequency Readout + Star + Play FAB */}
      <div className="m-mini-main-row">
        <div className="m-mini-freq-col">
          <div className="m-mini-freq-line">
            <span className="m-mini-freq-digits mono">{mhzStr}</span>
            <span className="m-mini-freq-unit">MHz</span>
            {swipeDeltaHz !== 0 && (
              <span className="m-mini-swipe-badge mono">
                {swipeDeltaHz > 0 ? '+' : ''}
                {(swipeDeltaHz / 1000).toFixed(1).replace(/\.0$/, '')} kHz
              </span>
            )}
          </div>
          <div className="m-mini-sub-row">
            <span className="m-mini-mode-chip">{mode}</span>
            <span className="m-mini-bw mono">BW {formatBandwidthCompact(bandwidthHz)}</span>
            <span className="m-mini-hint">◀ Swipe to tune ▶</span>
          </div>
        </div>

        <div className="m-mini-actions">
          <button
            type="button"
            className={`m-mini-star-btn ${isCurrentFavourited ? 'saved' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onQuickBookmark();
            }}
            aria-label={isCurrentFavourited ? 'Saved in favourites' : 'Save favourite'}
          >
            {isCurrentFavourited ? '★' : '☆'}
          </button>

          <button
            type="button"
            className={`m-mini-play-fab ${audioRunning ? 'playing' : ''} ${muted ? 'muted' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleDemodPlay();
            }}
            aria-label={audioRunning ? 'Stop audio' : 'Play audio'}
          >
            {audioRunning ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="7,5 20,12 7,19" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
