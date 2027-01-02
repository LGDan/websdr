import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RegionId } from '../../data/regionProfiles';
import type { ActiveDecoderId } from '../../decoders/types';
import type { SignalDetectiveReport } from '../../dsp/signalDetective';
import type { FrequencyLabel } from '../../sdr/labelsStore';
import { R820T_GAINS_TENTHS_DB } from '../../sdr/rtl2832u/r820t';
import {
  DEFAULT_HOP_OVERHEAD_MS,
  RTL_MAX_FREQ_HZ,
  RTL_MIN_FREQ_HZ,
  SWEEP_DWELL_PRESETS_MS,
  SWEEP_RANGE_PRESETS,
  compareSweepSnapshots,
  computeSweepBinWidthHz,
  estimateSweepDurationMs,
  extractSweepPeaks,
  formatDurationShort,
  planSweepHops,
  serializeSweepPeaksCsv,
  serializeSweepSnapshotJson,
  summarizeSweepBands,
  type SweepPeak,
  type SweepSnapshot,
  type SweepSummaryMeta,
} from '../../sdr/sweepEngine';
import {
  DETECTIVE_VERDICT_BADGE,
  SignalDetectiveReportView,
} from '../controls/SignalDetectivePanel';
import { ToggleSwitch } from '../controls/ToggleSwitch';
import { SweepAtlasCanvas } from './SweepAtlasCanvas';
import { SweepBandMatrix } from './SweepBandMatrix';

const SWEEP_LAYOUT_KEY = 'websdr.sweep.layout.v1';
const DEFAULT_ATLAS_H = 310;

function loadAtlasHeight(): number {
  try {
    const raw = localStorage.getItem(SWEEP_LAYOUT_KEY);
    if (!raw) return DEFAULT_ATLAS_H;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 180 && n <= 520) return Math.round(n);
  } catch {
    // ignore
  }
  return DEFAULT_ATLAS_H;
}

export interface SweepRunStatus {
  running: boolean;
  currentFreqHz: number | null;
  hopIndex: number;
  totalHops: number;
  passNumber: number;
  measuredMsPerHop: number;
  etaMs: number;
}

export interface SweepViewProps {
  connected: boolean;
  sampleRateHz: number;
  regionId: RegionId;
  /** Main RF gain state — Sweep Gain control drives main hardware gain directly. */
  gainTenthsDb: number;
  autoGain: boolean;
  gainsTenthsDb?: readonly number[];
  onChangeGain: (gainTenthsDb: number) => void;
  onChangeAutoGain: (enabled: boolean) => void;

  /** Sweep configuration & live state */
  startFreqHz: number;
  endFreqHz: number;
  dwellMs: number;
  continuous: boolean;
  onChangeRange: (startHz: number, endHz: number) => void;
  onChangeDwellMs: (ms: number) => void;
  onChangeContinuous: (enabled: boolean) => void;

  status: SweepRunStatus;
  snapshot: SweepSnapshot | null;
  snapshotRevision: number;
  baseline: SweepSnapshot | null;
  savedSweeps: readonly SweepSummaryMeta[];
  labels: readonly FrequencyLabel[];

  onStartSweep: (overrideRange?: { startFreqHz: number; endFreqHz: number }) => void;
  onStopSweep: () => void;
  onSaveSnapshot: (customName?: string) => void;
  onLoadSavedSweep: (id: string) => void;
  onSelectBaseline: (id: string | null) => void;
  onRenameSavedSweep: (id: string, name: string) => void;
  onDeleteSavedSweep: (id: string) => void;
  onImportSweepFiles: (
    files: File[],
    target?: 'load' | 'baseline',
  ) => Promise<{ imported: SweepSnapshot[]; failed: Array<{ name: string; reason: string }> }>;
  onExportSavedSweep: (id: string) => void;
  onSwapWithBaseline: () => void;
  onTuneToPeak: (freqHz: number, peak?: SweepPeak) => void;
  iqRecording: boolean;
  iqRecordElapsedSec: number;
  recordingPeakId: string | null;
  recordingPeakTuning: boolean;
  onRecordPeakIq: (peak: SweepPeak) => void;
  /** Sweep-integrated Signal Detective state */
  identifyingPeakId: string | null;
  identifyingTuning: boolean;
  identifyingCapturing: boolean;
  identifyingElapsedSec: number;
  identifyingAnalyzing: boolean;
  identifiedReports: Readonly<Record<string, SignalDetectiveReport>>;
  activeIdentifyModalPeakId: string | null;
  bulkIdStatus: {
    running: boolean;
    completed: number;
    total: number;
    currentFreqHz: number | null;
    etaMs: number;
  };
  onIdentifyPeak: (peak: SweepPeak, forceRerun?: boolean) => void;
  onStartBulkIdentify: (peaks: readonly SweepPeak[]) => void;
  onStopBulkIdentify: () => void;
  onCloseIdentifyModal: () => void;
  onOpenDecoderFromIdentify: (decoderId: ActiveDecoderId, freqHz: number) => void;
  onAddLabelFromPeak: (peak: SweepPeak, customTitle?: string) => void;
  onAddFavouriteFromPeak: (peak: SweepPeak) => void;
}

type SortKey = 'snr' | 'freq' | 'peak' | 'floor' | 'bw' | 'burst' | 'duty' | 'band';

function formatBw(hz: number): string {
  if (hz >= 1_000_000) return `${(hz / 1e6).toFixed(2)} MHz`;
  if (hz >= 1_000) return `${(hz / 1e3).toFixed(1)} kHz`;
  return `${Math.round(hz)} Hz`;
}

function formatDwellLabel(ms: number): string {
  if (ms >= 1000) return `${ms / 1000}s`;
  return `${ms}ms`;
}

function profileLabel(p: SweepPeak['profile']): string {
  if (p === 'cw') return 'CW / Spur';
  if (p === 'narrowband') return 'NB Digital';
  if (p === 'medium') return 'FM / Data';
  return 'Wideband';
}

export const SweepView: React.FC<SweepViewProps> = ({
  connected,
  sampleRateHz,
  regionId,
  gainTenthsDb,
  autoGain,
  gainsTenthsDb = R820T_GAINS_TENTHS_DB,
  onChangeGain,
  onChangeAutoGain,
  startFreqHz,
  endFreqHz,
  dwellMs,
  continuous,
  onChangeRange,
  onChangeDwellMs,
  onChangeContinuous,
  status,
  snapshot,
  snapshotRevision,
  baseline,
  savedSweeps,
  labels,
  onStartSweep,
  onStopSweep,
  onSaveSnapshot,
  onLoadSavedSweep,
  onSelectBaseline,
  onRenameSavedSweep,
  onDeleteSavedSweep,
  onImportSweepFiles,
  onExportSavedSweep,
  onSwapWithBaseline,
  onTuneToPeak,
  iqRecording,
  iqRecordElapsedSec,
  recordingPeakId,
  recordingPeakTuning,
  onRecordPeakIq,
  identifyingPeakId,
  identifyingTuning,
  identifyingCapturing,
  identifyingElapsedSec,
  identifyingAnalyzing,
  identifiedReports,
  activeIdentifyModalPeakId,
  bulkIdStatus,
  onIdentifyPeak,
  onStartBulkIdentify,
  onStopBulkIdentify,
  onCloseIdentifyModal,
  onOpenDecoderFromIdentify,
  onAddLabelFromPeak,
  onAddFavouriteFromPeak,
}) => {
  const [atlasMode, setAtlasMode] = useState<'panorama' | 'matrix'>('panorama');
  const [showMaxHold, setShowMaxHold] = useState(true);
  const [showAvg, setShowAvg] = useState(true);
  const [showRfiPins, setShowRfiPins] = useState(true);
  const [showBaseline, setShowBaseline] = useState(true);
  const [minSnrDb, setMinSnrDb] = useState(8);
  const [filterMode, setFilterMode] = useState<'all' | 'bursty' | 'new'>('all');
  const [hideRfi, setHideRfi] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('snr');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [selectedPeakId, setSelectedPeakId] = useState<string | null>(null);
  const [savedDrawerOpen, setSavedDrawerOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [exportPngSignal, setExportPngSignal] = useState(0);
  const [importNotice, setImportNotice] = useState<{ text: string; kind: 'ok' | 'warn' } | null>(
    null,
  );
  const [drawerDragOver, setDrawerDragOver] = useState(false);
  const importTargetRef = useRef<'load' | 'baseline'>('load');
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (importNoticeTimerRef.current !== null) {
        window.clearTimeout(importNoticeTimerRef.current);
      }
    };
  }, []);

  const showImportNotice = useCallback((text: string, kind: 'ok' | 'warn' = 'ok') => {
    setImportNotice({ text, kind });
    if (importNoticeTimerRef.current !== null) {
      window.clearTimeout(importNoticeTimerRef.current);
    }
    importNoticeTimerRef.current = window.setTimeout(() => {
      setImportNotice(null);
      importNoticeTimerRef.current = null;
    }, 5200);
  }, []);

  const triggerImportPicker = (target: 'load' | 'baseline') => {
    importTargetRef.current = target;
    importInputRef.current?.click();
  };

  const handleImportFiles = async (fileList: FileList | File[], target: 'load' | 'baseline') => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const res = await onImportSweepFiles(files, target);
    if (res.imported.length >= 2) {
      showImportNotice(
        `✓ Imported ${res.imported.length} scans — comparing "${res.imported[0].name}" (Active) vs "${res.imported[1].name}" (Baseline)${res.failed.length > 0 ? ` · ${res.failed.length} failed` : ''}`,
        res.failed.length > 0 ? 'warn' : 'ok',
      );
    } else if (res.imported.length === 1) {
      const role = target === 'baseline' ? 'as Baseline comparison' : 'as Active scan';
      showImportNotice(
        `✓ Imported "${res.imported[0].name}" ${role}${res.failed.length > 0 ? ` · ${res.failed.length} failed` : ''}`,
        res.failed.length > 0 ? 'warn' : 'ok',
      );
    } else if (res.failed.length > 0) {
      showImportNotice(
        `Could not import ${res.failed[0].name}: ${res.failed[0].reason}`,
        'warn',
      );
    }
  };

  // Editable MHz inputs synced with range props
  const [startInput, setStartInput] = useState(() => (startFreqHz / 1e6).toFixed(1));
  const [endInput, setEndInput] = useState(() => (endFreqHz / 1e6).toFixed(1));
  const [customDwellInput, setCustomDwellInput] = useState(() => String(dwellMs));

  useEffect(() => {
    setStartInput((startFreqHz / 1e6).toFixed(1));
    setEndInput((endFreqHz / 1e6).toFixed(1));
  }, [startFreqHz, endFreqHz]);

  useEffect(() => {
    setCustomDwellInput(String(dwellMs));
  }, [dwellMs]);

  // Viewport zoom state (auto-resets whenever a new snapshot ID loads)
  const [viewStartHz, setViewStartHz] = useState(snapshot?.startFreqHz ?? startFreqHz);
  const [viewEndHz, setViewEndHz] = useState(snapshot?.endFreqHz ?? endFreqHz);
  const lastSnapIdRef = useRef<string | null>(snapshot?.id ?? null);
  useEffect(() => {
    const nextId = snapshot?.id ?? null;
    if (nextId !== lastSnapIdRef.current) {
      lastSnapIdRef.current = nextId;
      setViewStartHz(snapshot?.startFreqHz ?? startFreqHz);
      setViewEndHz(snapshot?.endFreqHz ?? endFreqHz);
    }
  }, [snapshot?.id, snapshot?.startFreqHz, snapshot?.endFreqHz, startFreqHz, endFreqHz]);

  // Resizable atlas height (persisted, zero layout shift)
  const [atlasHeightPx, setAtlasHeightPx] = useState<number>(() => loadAtlasHeight());
  const [resizingAtlas, setResizingAtlas] = useState(false);
  const resizeDragRef = useRef<{ startY: number; startH: number } | null>(null);

  const handleAtlasResizeDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      resizeDragRef.current = { startY: e.clientY, startH: atlasHeightPx };
      setResizingAtlas(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [atlasHeightPx],
  );
  const handleAtlasResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    const next = Math.max(180, Math.min(520, Math.round(drag.startH + (e.clientY - drag.startY))));
    setAtlasHeightPx(next);
  }, []);
  const handleAtlasResizeUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!resizeDragRef.current) return;
      resizeDragRef.current = null;
      setResizingAtlas(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      try {
        localStorage.setItem(SWEEP_LAYOUT_KEY, String(atlasHeightPx));
      } catch {
        // ignore
      }
    },
    [atlasHeightPx],
  );

  // Plan hops & predicted total time for current configured range + dwellMs
  const plannedHops = useMemo(
    () => planSweepHops(startFreqHz, endFreqHz, sampleRateHz),
    [startFreqHz, endFreqHz, sampleRateHz],
  );
  const plannedBinWidthHz = useMemo(
    () => computeSweepBinWidthHz(startFreqHz, endFreqHz),
    [startFreqHz, endFreqHz],
  );
  const predictedPassMs = useMemo(
    () =>
      estimateSweepDurationMs(
        plannedHops.length,
        dwellMs,
        status.running && status.measuredMsPerHop > dwellMs
          ? Math.max(15, status.measuredMsPerHop - dwellMs)
          : DEFAULT_HOP_OVERHEAD_MS,
      ),
    [plannedHops.length, dwellMs, status.running, status.measuredMsPerHop],
  );

  const activePresetId = useMemo(() => {
    const hit = SWEEP_RANGE_PRESETS.find(
      (p) =>
        Math.abs(p.startFreqHz - startFreqHz) < 10_000 &&
        Math.abs(p.endFreqHz - endFreqHz) < 10_000,
    );
    return hit?.id ?? 'custom';
  }, [startFreqHz, endFreqHz]);

  // Extract discovered peaks (recomputed cleanly when snapshotRevision, minSnrDb, or baseline changes)
  const allPeaks = useMemo(() => {
    void snapshotRevision;
    if (!snapshot) return [];
    return extractSweepPeaks(snapshot, { minSnrDb, baseline, maxPeaks: 800 });
  }, [snapshot, snapshotRevision, minSnrDb, baseline]);

  const rfiCount = useMemo(
    () =>
      allPeaks.filter((p) => p.isSuspectedRfi || identifiedReports[p.id]?.verdictKind === 'rfi')
        .length,
    [allPeaks, identifiedReports],
  );
  const rfCount = allPeaks.length - rfiCount;

  const bandSummaries = useMemo(() => {
    void snapshotRevision;
    if (!snapshot) return [];
    return summarizeSweepBands(snapshot, allPeaks, regionId);
  }, [snapshot, snapshotRevision, allPeaks, regionId]);

  const comparisonStats = useMemo(() => {
    void snapshotRevision;
    if (!snapshot || !baseline) return null;
    return compareSweepSnapshots(snapshot, baseline, minSnrDb);
  }, [snapshot, baseline, snapshotRevision, minSnrDb]);

  const filteredPeaks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allPeaks.filter((p) => {
      const idRep = identifiedReports[p.id];
      const isRfi = p.isSuspectedRfi || idRep?.verdictKind === 'rfi';
      if (hideRfi && isRfi) return false;
      if (filterMode === 'bursty' && p.burstinessDb < 6) return false;
      if (filterMode === 'new' && p.baselineStatus !== 'new' && p.baselineStatus !== 'stronger') {
        return false;
      }
      if (q) {
        const freqStr = (p.freqHz / 1e6).toFixed(4);
        const hay = `${freqStr} ${p.bandLabel} ${profileLabel(p.profile)} ${p.rfiLabel ?? ''} ${idRep?.title ?? ''} ${idRep?.verdictKind ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const mult = sortDir === 'desc' ? -1 : 1;
    list.sort((a, b) => {
      switch (sortKey) {
        case 'freq':
          return (a.freqHz - b.freqHz) * mult;
        case 'peak':
          return (a.peakDb - b.peakDb) * mult;
        case 'floor':
          return (a.floorDb - b.floorDb) * mult;
        case 'bw':
          return (a.estBandwidthHz - b.estBandwidthHz) * mult;
        case 'burst':
          return (a.burstinessDb - b.burstinessDb) * mult;
        case 'duty':
          return (a.hits / Math.max(1, a.passes) - b.hits / Math.max(1, b.passes)) * mult;
        case 'band':
          return a.bandLabel.localeCompare(b.bandLabel) * mult;
        case 'snr':
        default:
          return (a.snrDb - b.snrDb) * mult;
      }
    });
    return list;
  }, [allPeaks, hideRfi, filterMode, searchQuery, sortKey, sortDir, identifiedReports]);

  const unIdentifiedFilteredCount = useMemo(
    () => filteredPeaks.filter((p) => !identifiedReports[p.id]).length,
    [filteredPeaks, identifiedReports],
  );

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'freq' || key === 'band' ? 'asc' : 'desc');
    }
  };

  const applyCustomRange = () => {
    const sMhz = Number.parseFloat(startInput);
    const eMhz = Number.parseFloat(endInput);
    if (!Number.isFinite(sMhz) || !Number.isFinite(eMhz)) return;
    const sHz = Math.max(500_000, Math.min(RTL_MAX_FREQ_HZ - 100_000, Math.round(sMhz * 1e6)));
    const eHz = Math.max(sHz + 100_000, Math.min(RTL_MAX_FREQ_HZ, Math.round(eMhz * 1e6)));
    onChangeRange(sHz, eHz);
  };

  const applyCustomDwell = () => {
    const v = Number.parseInt(customDwellInput, 10);
    if (Number.isFinite(v)) {
      const clamped = Math.max(20, Math.min(30_000, v));
      onChangeDwellMs(clamped);
    }
  };

  const handleExportCsv = () => {
    if (filteredPeaks.length === 0) return;
    const csv = serializeSweepPeaksCsv(filteredPeaks);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-sweep-peaks-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = () => {
    if (!snapshot) return;
    const json = serializeSweepSnapshotJson(snapshot, allPeaks);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const safeName = snapshot.name
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-sweep-${safeName || 'scan'}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSelectPeakFromTable = (peak: SweepPeak) => {
    setSelectedPeakId(peak.id);
    if (atlasMode === 'panorama' && snapshot) {
      if (peak.freqHz < viewStartHz || peak.freqHz > viewEndHz) {
        const curSpan = viewEndHz - viewStartHz;
        let ns = peak.freqHz - curSpan * 0.5;
        let ne = peak.freqHz + curSpan * 0.5;
        if (ns < snapshot.startFreqHz) {
          ne += snapshot.startFreqHz - ns;
          ns = snapshot.startFreqHz;
        }
        if (ne > snapshot.endFreqHz) {
          ns -= ne - snapshot.endFreqHz;
          ne = snapshot.endFreqHz;
        }
        setViewStartHz(Math.max(snapshot.startFreqHz, ns));
        setViewEndHz(Math.min(snapshot.endFreqHz, ne));
      }
    }
  };

  const isZoomed =
    snapshot !== null &&
    (viewStartHz > snapshot.startFreqHz + 50_000 || viewEndHz < snapshot.endFreqHz - 50_000);

  const progressPct =
    status.totalHops > 0 ? Math.min(100, Math.round((status.hopIndex / status.totalHops) * 100)) : 0;

  return (
    <div className="sweep-view">
      {/* 1. Sweep Control Toolbar */}
      <div className="sweep-toolbar">
        {/* Range Preset & Custom Start/End MHz */}
        <div className="sweep-ctrl-group">
          <span className="sweep-ctrl-label">BAND RANGE</span>
          <div className="sweep-ctrl-row">
            <select
              className="sweep-select"
              value={activePresetId}
              disabled={status.running}
              onChange={(e) => {
                const preset = SWEEP_RANGE_PRESETS.find((p) => p.id === e.target.value);
                if (preset) onChangeRange(preset.startFreqHz, preset.endFreqHz);
              }}
              aria-label="Sweep frequency range preset"
            >
              {SWEEP_RANGE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
              {activePresetId === 'custom' && <option value="custom">Custom MHz Range</option>}
            </select>
            <input
              type="text"
              className="sweep-mhz-input mono"
              value={startInput}
              disabled={status.running}
              onChange={(e) => setStartInput(e.target.value)}
              onBlur={applyCustomRange}
              onKeyDown={(e) => e.key === 'Enter' && applyCustomRange()}
              aria-label="Start frequency in MHz"
              title={`Start frequency in MHz (min ${(RTL_MIN_FREQ_HZ / 1e6).toFixed(0)} MHz)`}
            />
            <span className="sweep-arrow">→</span>
            <input
              type="text"
              className="sweep-mhz-input mono"
              value={endInput}
              disabled={status.running}
              onChange={(e) => setEndInput(e.target.value)}
              onBlur={applyCustomRange}
              onKeyDown={(e) => e.key === 'Enter' && applyCustomRange()}
              aria-label="End frequency in MHz"
              title={`End frequency in MHz (max ${(RTL_MAX_FREQ_HZ / 1e6).toFixed(0)} MHz)`}
            />
            <span className="sweep-unit mono">MHz</span>
          </div>
        </div>

        {/* Dwell Time Control (presets + custom ms) */}
        <div className="sweep-ctrl-group">
          <span className="sweep-ctrl-label">
            DWELL TIME{' '}
            <span className="sweep-eta-hint mono">
              ({plannedHops.length} hops · Est. {formatDurationShort(predictedPassMs)}/pass)
            </span>
          </span>
          <div className="sweep-ctrl-row">
            <div className="sweep-seg">
              {SWEEP_DWELL_PRESETS_MS.map((ms) => (
                <button
                  key={ms}
                  type="button"
                  className={`sweep-seg-btn mono ${dwellMs === ms ? 'active' : ''}`}
                  onClick={() => onChangeDwellMs(ms)}
                  title={`Dwell ${formatDwellLabel(ms)} per hop (longer dwell catches intermittent/bursty transmissions)`}
                >
                  {formatDwellLabel(ms)}
                </button>
              ))}
            </div>
            <input
              type="number"
              min={20}
              max={30000}
              step={50}
              className="sweep-dwell-input mono"
              value={customDwellInput}
              onChange={(e) => setCustomDwellInput(e.target.value)}
              onBlur={applyCustomDwell}
              onKeyDown={(e) => e.key === 'Enter' && applyCustomDwell()}
              aria-label="Custom dwell time in milliseconds"
              title="Custom dwell time per hop in milliseconds (20 – 30000 ms)"
            />
            <span className="sweep-unit mono">ms</span>
          </div>
        </div>

        {/* Inline Sweep Gain (drives Main RF Gain directly) */}
        <div className="sweep-ctrl-group">
          <span className="sweep-ctrl-label">
            SWEEP GAIN{' '}
            {autoGain && (
              <span
                className="sweep-agc-warn"
                title="Auto-AGC varies gain per hop; fixed manual gain is recommended for accurate cross-band SNR and Baseline RFI subtraction."
              >
                (AGC)
              </span>
            )}
          </span>
          <div className="sweep-ctrl-row">
            <select
              className="sweep-select mono"
              value={autoGain ? 'auto' : String(gainTenthsDb)}
              onChange={(e) => {
                if (e.target.value === 'auto') {
                  onChangeAutoGain(true);
                } else {
                  if (autoGain) onChangeAutoGain(false);
                  onChangeGain(Number(e.target.value));
                }
              }}
              aria-label="Sweep RF Gain"
              title="Controls main RTL-SDR RF gain directly"
            >
              <option value="auto">Auto (AGC)</option>
              {gainsTenthsDb.map((g) => (
                <option key={g} value={String(g)}>
                  {(g / 10).toFixed(1)} dB
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Loop + Start/Stop + Saved Sweeps */}
        <div className="sweep-ctrl-actions">
          <ToggleSwitch
            checked={continuous}
            onChange={onChangeContinuous}
            label="Loop"
            variant="green"
            title="Continuously re-sweep the range to build Max-Hold & hit-rate statistics for intermittent signals"
          />

          {!status.running ? (
            <button
              type="button"
              className="btn btn-play-lg sweep-run-btn"
              disabled={!connected}
              onClick={() => onStartSweep()}
              title={
                connected
                  ? `Start sweeping ${(startFreqHz / 1e6).toFixed(1)}–${(endFreqHz / 1e6).toFixed(1)} MHz (${formatDurationShort(predictedPassMs)} est.)`
                  : 'Connect an RTL-SDR or Demo Simulator first'
              }
            >
              ▶ Start Sweep
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-stop-lg sweep-run-btn"
              onClick={onStopSweep}
              title="Stop sweeping and keep captured data"
            >
              ■ Stop Sweep
            </button>
          )}

          <button
            type="button"
            className={`btn btn-secondary sweep-saved-btn ${savedDrawerOpen || baseline ? 'active' : ''}`}
            onClick={() => setSavedDrawerOpen((o) => !o)}
            title="Manage saved IndexedDB sweeps and configure Baseline RFI Subtraction"
          >
            📁 Sweeps ({savedSweeps.length}){baseline ? ' · ⚡Diff' : ''}
          </button>
        </div>
      </div>

      {/* Live Sweep Progress Strip (always fixed height when running so zero flicker) */}
      {status.running && (
        <div className="sweep-progress-bar">
          <div className="sweep-progress-meta mono">
            <span className="sweep-live-dot" aria-hidden="true" />
            <strong>PASS {status.passNumber}</strong>
            <span>
              {status.currentFreqHz !== null
                ? `${(status.currentFreqHz / 1e6).toFixed(3)} MHz`
                : 'Tuning…'}
            </span>
            <span>
              {status.hopIndex} / {status.totalHops} hops ({progressPct}%)
            </span>
            <span className="sweep-eta-badge">
              ETA {formatDurationShort(status.etaMs)}
            </span>
            <span className="device-meta">
              (~{Math.round(status.measuredMsPerHop)} ms/hop · {(plannedBinWidthHz / 1000).toFixed(2).replace(/\.00$/, '')} kHz bins)
            </span>
          </div>
          <div className="sweep-progress-track">
            <div className="sweep-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      {/* Hidden JSON Sweep Importer */}
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleImportFiles(e.target.files, importTargetRef.current);
          }
          e.target.value = '';
        }}
      />

      {importNotice && (
        <div className={`sweep-import-notice mono ${importNotice.kind}`}>
          <span>{importNotice.text}</span>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => setImportNotice(null)}
            aria-label="Dismiss import notice"
          >
            ×
          </button>
        </div>
      )}

      {/* Saved Sweeps & Baseline Diff Drawer */}
      {savedDrawerOpen && (
        <div
          className={`sweep-saved-drawer ${drawerDragOver ? 'is-drag-over' : ''}`}
          onDragOver={(e) => {
            if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!drawerDragOver) setDrawerDragOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDrawerDragOver(false);
            }
          }}
          onDrop={(e) => {
            if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
            e.preventDefault();
            setDrawerDragOver(false);
            if (e.dataTransfer.files.length > 0) {
              void handleImportFiles(e.dataTransfer.files, 'load');
            }
          }}
        >
          <div className="sweep-saved-head">
            <div>
              <strong>Saved Sweeps &amp; Scan Comparison (IndexedDB + JSON Import/Export)</strong>
              <span className="device-meta">
                Import 1 scan to load it, or drop/select 2 exported sweep JSONs at once to compare
                Active vs Baseline side-by-side.
              </span>
            </div>
            <div className="header-actions">
              <button
                type="button"
                className="btn-tiny btn-primary"
                onClick={() => triggerImportPicker('load')}
                title="Import one or two exported WebSDR sweep JSON files (selecting 2 automatically compares them)"
              >
                ⬆ Import Scan(s)
              </button>
              <button
                type="button"
                className="btn-tiny"
                onClick={() => triggerImportPicker('baseline')}
                title="Import an exported WebSDR sweep JSON directly as the Baseline comparison overlay"
              >
                ⬆ Import Baseline
              </button>
              {snapshot && (
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => onSaveSnapshot()}
                >
                  Save Current
                </button>
              )}
              {baseline && (
                <button
                  type="button"
                  className="btn-tiny btn-warn"
                  onClick={() => onSelectBaseline(null)}
                >
                  Clear Baseline ×
                </button>
              )}
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setSavedDrawerOpen(false)}
              >
                Close
              </button>
            </div>
          </div>

          {savedSweeps.length === 0 ? (
            <div className="sweep-saved-empty">
              No saved sweeps yet — run a sweep or drag &amp; drop exported <code>.json</code> sweep
              files here to compare scans.
            </div>
          ) : (
            <div className="sweep-saved-list">
              {savedSweeps.map((s) => {
                const isActive = snapshot?.id === s.id;
                const isBase = baseline?.id === s.id;
                return (
                  <div
                    key={s.id}
                    className={`sweep-saved-row ${isActive ? 'is-active' : ''} ${isBase ? 'is-baseline' : ''}`}
                  >
                    <div className="sweep-saved-info">
                      {renamingId === s.id ? (
                        <form
                          className="sweep-rename-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            onRenameSavedSweep(s.id, renameDraft);
                            setRenamingId(null);
                          }}
                        >
                          <input
                            type="text"
                            className="sweep-search-input"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            autoFocus
                          />
                          <button type="submit" className="btn-tiny btn-primary">
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn-tiny"
                            onClick={() => setRenamingId(null)}
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <strong>
                          {s.name}
                          {isActive && <span className="sweep-pill cyan">ACTIVE</span>}
                          {isBase && <span className="sweep-pill amber">BASELINE</span>}
                        </strong>
                      )}
                      <span className="mono device-meta">
                        {(s.startFreqHz / 1e6).toFixed(1)}–{(s.endFreqHz / 1e6).toFixed(1)} MHz ·{' '}
                        {s.peakCount} peaks · {s.passesCompleted} pass
                        {s.passesCompleted === 1 ? '' : 'es'} · {formatDwellLabel(s.dwellMs)} dwell ·{' '}
                        {s.autoGain ? 'AGC' : `${(s.gainTenthsDb / 10).toFixed(1)} dB`} ·{' '}
                        {new Date(s.updatedAtMs).toLocaleString()}
                      </span>
                    </div>
                    <div className="header-actions">
                      {!isActive && (
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={() => onLoadSavedSweep(s.id)}
                        >
                          Load
                        </button>
                      )}
                      <button
                        type="button"
                        className={`btn-tiny ${isBase ? 'btn-warn' : ''}`}
                        onClick={() => onSelectBaseline(isBase ? null : s.id)}
                        title="Use this sweep as Baseline to compare noise floor, overlay traces, and flag local RFI"
                      >
                        {isBase ? 'Unset Base' : '⚡ Set Baseline'}
                      </button>
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => onExportSavedSweep(s.id)}
                        title="Download this saved scan as a portable JSON file for comparing on another device"
                      >
                        ⬇ JSON
                      </button>
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => {
                          setRenamingId(s.id);
                          setRenameDraft(s.name);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="fav-icon-btn danger"
                        onClick={() => onDeleteSavedSweep(s.id)}
                        title="Delete saved sweep from IndexedDB"
                        aria-label={`Delete ${s.name}`}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Side-by-Side Comparison Summary Bar (shown whenever Active + Baseline are both set) */}
      {snapshot && baseline && (
        <div className="sweep-compare-bar mono">
          <div className="sweep-compare-names">
            <span className="sweep-pill cyan">ACTIVE</span>
            <strong>{snapshot.name}</strong>
            <span className="device-meta">vs</span>
            <span className="sweep-pill amber">BASE</span>
            <strong>{baseline.name}</strong>
          </div>
          {comparisonStats ? (
            <div className="sweep-compare-metrics">
              <span
                className={`sweep-cmp-pill ${
                  comparisonStats.floorDeltaDb <= -1
                    ? 'quieter'
                    : comparisonStats.floorDeltaDb >= 1
                      ? 'louder'
                      : 'neutral'
                }`}
                title={`Overlap ${(comparisonStats.overlapStartHz / 1e6).toFixed(1)}–${(comparisonStats.overlapEndHz / 1e6).toFixed(1)} MHz: Active median floor ${comparisonStats.avgFloorActiveDb.toFixed(1)} dB vs Baseline ${comparisonStats.avgFloorBaselineDb.toFixed(1)} dB`}
              >
                Floor {comparisonStats.floorDeltaDb >= 0 ? '+' : ''}
                {comparisonStats.floorDeltaDb.toFixed(1)} dB (
                {comparisonStats.floorDeltaDb <= -0.5
                  ? 'quieter'
                  : comparisonStats.floorDeltaDb >= 0.5
                    ? 'louder'
                    : 'similar'}
                )
              </span>
              <span
                className="sweep-cmp-pill neutral"
                title="Percentage of overlapping spectrum bins where Active avg dB is at least 0.5 dB lower than Baseline"
              >
                {comparisonStats.quieterBinsPct}% bins quieter
              </span>
              <span
                className="sweep-cmp-pill neutral"
                title="Discovered peaks (at current Min SNR) within the overlapping range"
              >
                Peaks: {comparisonStats.activePeakCount} vs {comparisonStats.baselinePeakCount}
              </span>
            </div>
          ) : (
            <span className="device-meta">
              No overlapping frequency range between Active and Baseline scans
            </span>
          )}
          <div className="header-actions">
            <button
              type="button"
              className="btn-tiny"
              onClick={onSwapWithBaseline}
              title="Swap Active and Baseline scans"
            >
              ⇄ Swap A/B
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => onSelectBaseline(null)}
              title="Clear Baseline comparison"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* 2. HERO PANEL 1: RF SPECTRUM ATLAS (Panorama | Band Matrix) */}
      <section className="sweep-atlas-card">
        <div className="sweep-atlas-header">
          <div className="sweep-atlas-title">
            <strong>RF SPECTRUM ATLAS</strong>
            <span className="mono sweep-atlas-meta">
              {snapshot
                ? `${(snapshot.startFreqHz / 1e6).toFixed(1)} – ${(snapshot.endFreqHz / 1e6).toFixed(1)} MHz · ${(snapshot.binWidthHz / 1000).toFixed(2).replace(/\.00$/, '')} kHz RBW · ${rfCount} RF peaks${rfiCount > 0 ? ` (${rfiCount} RFI)` : ''}`
                : `${(startFreqHz / 1e6).toFixed(1)} – ${(endFreqHz / 1e6).toFixed(1)} MHz · Ready`}
            </span>
          </div>

          <div className="sweep-atlas-controls">
            <div className="sweep-seg">
              <button
                type="button"
                className={`sweep-seg-btn ${atlasMode === 'panorama' ? 'active' : ''}`}
                onClick={() => setAtlasMode('panorama')}
              >
                Panorama
              </button>
              <button
                type="button"
                className={`sweep-seg-btn ${atlasMode === 'matrix' ? 'active' : ''}`}
                onClick={() => setAtlasMode('matrix')}
              >
                Band Matrix ({bandSummaries.length})
              </button>
            </div>

            {atlasMode === 'panorama' && (
              <>
                <button
                  type="button"
                  className={`btn-tiny ${showMaxHold ? 'btn-play' : ''}`}
                  onClick={() => setShowMaxHold((v) => !v)}
                >
                  MaxHold
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${showAvg ? 'btn-play' : ''}`}
                  onClick={() => setShowAvg((v) => !v)}
                >
                  Avg
                </button>
                <button
                  type="button"
                  className={`btn-tiny ${showRfiPins ? 'btn-warn' : ''}`}
                  onClick={() => setShowRfiPins((v) => !v)}
                >
                  RFI Pins
                </button>
                {baseline && (
                  <button
                    type="button"
                    className={`btn-tiny ${showBaseline ? 'btn-warn' : ''}`}
                    onClick={() => setShowBaseline((v) => !v)}
                  >
                    Baseline
                  </button>
                )}
                {isZoomed && snapshot && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => {
                      setViewStartHz(snapshot.startFreqHz);
                      setViewEndHz(snapshot.endFreqHz);
                    }}
                  >
                    Reset Zoom
                  </button>
                )}
                <button
                  type="button"
                  className="btn-tiny"
                  disabled={!snapshot}
                  onClick={() => setExportPngSignal((n) => n + 1)}
                  title="Download current RF Atlas view as PNG image"
                >
                  PNG
                </button>
              </>
            )}
          </div>
        </div>

        {atlasMode === 'panorama' ? (
          <SweepAtlasCanvas
            snapshot={snapshot}
            baseline={baseline}
            peaks={allPeaks}
            regionId={regionId}
            heightPx={atlasHeightPx}
            viewStartHz={viewStartHz}
            viewEndHz={viewEndHz}
            onChangeViewport={(s, e) => {
              setViewStartHz(s);
              setViewEndHz(e);
            }}
            sweepHeadHz={status.running ? status.currentFreqHz : null}
            showMaxHold={showMaxHold}
            showAvg={showAvg}
            showRfiPins={showRfiPins}
            showBaseline={showBaseline}
            selectedPeakId={selectedPeakId}
            onSelectPeak={(pk) => setSelectedPeakId(pk.id)}
            onTuneFreq={onTuneToPeak}
            exportPngSignal={exportPngSignal}
          />
        ) : (
          <SweepBandMatrix
            summaries={bandSummaries}
            heightPx={atlasHeightPx}
            onZoomBand={(s, e) => {
              const pad = Math.max(500_000, (e - s) * 0.06);
              setViewStartHz(Math.max(snapshot?.startFreqHz ?? s, s - pad));
              setViewEndHz(Math.min(snapshot?.endFreqHz ?? e, e + pad));
              setAtlasMode('panorama');
            }}
            onResweepBand={(s, e) => {
              onChangeRange(s, e);
              onStartSweep({ startFreqHz: s, endFreqHz: e });
            }}
          />
        )}
      </section>

      {/* Resizable Horizontal Grab Handle */}
      <div
        className={`dmr-resize-handle ${resizingAtlas ? 'dragging' : ''}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize RF Atlas height"
        tabIndex={0}
        title="Drag vertically to resize RF Atlas · Double-click to reset height"
        onPointerDown={handleAtlasResizeDown}
        onPointerMove={handleAtlasResizeMove}
        onPointerUp={handleAtlasResizeUp}
        onPointerCancel={handleAtlasResizeUp}
        onDoubleClick={() => {
          setAtlasHeightPx(DEFAULT_ATLAS_H);
          try {
            localStorage.setItem(SWEEP_LAYOUT_KEY, String(DEFAULT_ATLAS_H));
          } catch {
            // ignore
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setAtlasHeightPx((h) => Math.max(180, Math.min(520, h + (e.key === 'ArrowDown' ? 16 : -16))));
          }
        }}
      >
        <span className="dmr-resize-grip" aria-hidden="true" />
        {resizingAtlas && <span className="dmr-resize-readout mono">{atlasHeightPx} px</span>}
      </div>

      {/* 3. HERO PANEL 2: DISCOVERED SIGNALS TABLE */}
      <section className="sweep-table-card">
        <div className="sweep-table-bar">
          <div className="sweep-table-bar-left">
            <strong>DISCOVERED SIGNALS ({filteredPeaks.length})</strong>
            <input
              type="text"
              className="sweep-search-input"
              placeholder="Filter freq, band, profile…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="sweep-filter-pills">
              <button
                type="button"
                className={`btn-tiny ${filterMode === 'all' ? 'btn-play' : ''}`}
                onClick={() => setFilterMode('all')}
              >
                All
              </button>
              <button
                type="button"
                className={`btn-tiny ${filterMode === 'bursty' ? 'btn-play' : ''}`}
                onClick={() => setFilterMode('bursty')}
                title="Show intermittent / bursty signals (MaxHold − Avg ≥ 6 dB)"
              >
                Bursty
              </button>
              {baseline && (
                <button
                  type="button"
                  className={`btn-tiny ${filterMode === 'new' ? 'btn-play' : ''}`}
                  onClick={() => setFilterMode('new')}
                  title="Show signals new or >= +6 dB stronger than Baseline"
                >
                  New vs Base
                </button>
              )}
              <button
                type="button"
                className={`btn-tiny ${hideRfi ? 'btn-play' : ''}`}
                onClick={() => setHideRfi((v) => !v)}
                title="Hide suspected hardware / baseline RFI peaks"
              >
                {hideRfi ? `✓ Hide RFI (${rfiCount})` : `Hide RFI (${rfiCount})`}
              </button>
            </div>
          </div>

          <div className="sweep-table-bar-right">
            {!bulkIdStatus.running ? (
              <button
                type="button"
                className="btn-tiny btn-bulk-id"
                disabled={
                  !connected ||
                  filteredPeaks.length === 0 ||
                  recordingPeakId !== null ||
                  iqRecording ||
                  identifyingPeakId !== null
                }
                onClick={() => onStartBulkIdentify(filteredPeaks.slice(0, 400))}
                title={
                  !connected
                    ? 'Connect an RTL-SDR or Demo Simulator to run Bulk Identify'
                    : filteredPeaks.length === 0
                      ? 'No visible signals to identify'
                      : unIdentifiedFilteredCount > 0
                        ? `Run Signal Detective sequentially on ${unIdentifiedFilteredCount} un-identified visible signal${unIdentifiedFilteredCount === 1 ? '' : 's'} (~${formatDurationShort(unIdentifiedFilteredCount * 2_950)} est.)`
                        : `Re-run Signal Detective on all ${filteredPeaks.length} visible signals (~${formatDurationShort(filteredPeaks.length * 2_950)} est.)`
                }
              >
                {unIdentifiedFilteredCount > 0
                  ? `Bulk Identify (${unIdentifiedFilteredCount})`
                  : `Re-Identify All (${filteredPeaks.length})`}
              </button>
            ) : (
              <button
                type="button"
                className="btn-tiny btn-id-active"
                onClick={onStopBulkIdentify}
                title="Stop Bulk Identify queue (already-identified rows keep their results)"
              >
                ■ Stop Bulk ID ({bulkIdStatus.completed}/{bulkIdStatus.total} ·{' '}
                {formatDurationShort(bulkIdStatus.etaMs)})
              </button>
            )}
            <label className="sweep-snr-slider" title="Minimum SNR above local noise floor">
              <span>Min SNR</span>
              <input
                type="range"
                min={4}
                max={35}
                step={1}
                value={minSnrDb}
                onChange={(e) => setMinSnrDb(Number(e.target.value))}
              />
              <span className="mono accent-text">≥{minSnrDb} dB</span>
            </label>
            <button
              type="button"
              className="btn-tiny"
              disabled={filteredPeaks.length === 0}
              onClick={handleExportCsv}
              title="Export visible signals table to CSV"
            >
              CSV
            </button>
            <button
              type="button"
              className="btn-tiny"
              disabled={!snapshot}
              onClick={handleExportJson}
              title="Export full sweep spectrum + peaks as portable JSON"
            >
              ⬇ JSON
            </button>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => triggerImportPicker('load')}
              title="Import 1 or 2 exported sweep JSON files (selecting 2 automatically compares Active vs Baseline)"
            >
              ⬆ Import
            </button>
          </div>
        </div>

        {bulkIdStatus.running && (
          <div className="sweep-bulk-progress">
            <div className="sweep-bulk-progress-meta mono">
              <span className="sweep-bulk-dot" aria-hidden="true" />
              <strong>
                BULK IDENTIFY {bulkIdStatus.completed} / {bulkIdStatus.total}
              </strong>
              {bulkIdStatus.currentFreqHz !== null && (
                <span>· {(bulkIdStatus.currentFreqHz / 1e6).toFixed(4)} MHz</span>
              )}
              <span className="sweep-eta-badge">
                ETA {formatDurationShort(bulkIdStatus.etaMs)}
              </span>
              <span className="device-meta">
                (results populate each row live — click any pill to inspect full report)
              </span>
            </div>
            <div className="sweep-progress-track">
              <div
                className="sweep-progress-fill is-cyan"
                style={{
                  width: `${Math.min(100, Math.round((bulkIdStatus.completed / Math.max(1, bulkIdStatus.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        <div className="sweep-table-scroll">
          {filteredPeaks.length === 0 ? (
            <div className="sweep-table-empty">
              {snapshot
                ? 'No signals match your current filters — try lowering Min SNR or un-hiding RFI.'
                : 'Press Start Sweep above to scan the spectrum and discover active RF signals.'}
            </div>
          ) : (
            <table className="sweep-table">
              <thead>
                <tr>
                  <th onClick={() => handleSort('freq')}>
                    Frequency {sortKey === 'freq' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('band')}>
                    Band / Allocation {sortKey === 'band' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('peak')}>
                    Peak {sortKey === 'peak' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('floor')}>
                    Floor {sortKey === 'floor' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('snr')}>
                    SNR {sortKey === 'snr' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('bw')}>
                    Est. BW {sortKey === 'bw' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('burst')}>
                    Profile / Activity {sortKey === 'burst' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th onClick={() => handleSort('duty')}>
                    Passes {sortKey === 'duty' ? (sortDir === 'desc' ? '▼' : '▲') : ''}
                  </th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPeaks.slice(0, 400).map((pk) => {
                  const isSel = pk.id === selectedPeakId;
                  const snrBarPct = Math.min(100, Math.max(6, (pk.snrDb / 45) * 100));
                  const dutyPct = Math.min(100, Math.round((pk.hits / Math.max(1, pk.passes)) * 100));
                  const matchedLabel = labels.find(
                    (l) => Math.abs(l.freqHz - pk.freqHz) <= Math.max(12_500, pk.estBandwidthHz * 0.5),
                  );
                  const idReport = identifiedReports[pk.id] ?? null;
                  const isIdentifyingThis = identifyingPeakId === pk.id;
                  const isBusyElsewhere =
                    (identifyingPeakId !== null && !isIdentifyingThis) ||
                    (recordingPeakId !== null && recordingPeakId !== pk.id) ||
                    (iqRecording && recordingPeakId !== pk.id);
                  return (
                    <tr
                      key={pk.id}
                      className={`${isSel ? 'is-selected' : ''} ${pk.isSuspectedRfi || idReport?.verdictKind === 'rfi' ? 'is-rfi' : ''}`}
                      onClick={() => handleSelectPeakFromTable(pk)}
                    >
                      <td className="mono sweep-freq-cell">{(pk.freqHz / 1e6).toFixed(4)} MHz</td>
                      <td>
                        <div className="sweep-band-cell">
                          <span>{pk.bandLabel}</span>
                          {matchedLabel && (
                            <span className="sweep-user-lbl" title={matchedLabel.notes ?? matchedLabel.name}>
                              {matchedLabel.name}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="mono">{pk.peakDb.toFixed(1)} dB</td>
                      <td className="mono device-meta">{pk.floorDb.toFixed(1)} dB</td>
                      <td>
                        <div className="sweep-snr-cell mono">
                          <span className="sweep-snr-bar">
                            <span
                              className={`sweep-snr-fill ${pk.isSuspectedRfi || idReport?.verdictKind === 'rfi' ? 'rfi' : pk.snrDb >= 25 ? 'hot' : ''}`}
                              style={{ width: `${snrBarPct}%` }}
                            />
                          </span>
                          <strong>+{pk.snrDb.toFixed(1)}</strong>
                        </div>
                      </td>
                      <td className="mono">{formatBw(pk.estBandwidthHz)}</td>
                      <td>
                        <div className="sweep-prof-cell">
                          <span className={`sweep-prof-pill prof-${pk.profile}`}>
                            {profileLabel(pk.profile)}
                          </span>
                          {pk.burstinessDb >= 6 ? (
                            <span className="sweep-burst-tag mono">
                              Bursty Δ{pk.burstinessDb.toFixed(0)}dB
                            </span>
                          ) : (
                            <span className="device-meta">Steady</span>
                          )}
                        </div>
                      </td>
                      <td className="mono">
                        {dutyPct}% ({pk.hits}/{pk.passes})
                      </td>
                      <td>
                        {idReport ? (
                          <button
                            type="button"
                            className={`sweep-pill sweep-pill-btn ${
                              idReport.verdictKind === 'confirmed'
                                ? 'emerald'
                                : idReport.verdictKind === 'rfi'
                                  ? 'rose'
                                  : idReport.verdictKind === 'likely'
                                    ? 'cyan'
                                    : 'slate'
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onIdentifyPeak(pk, false);
                            }}
                            title={`${DETECTIVE_VERDICT_BADGE[idReport.verdictKind]} (${idReport.confidencePct}%): ${idReport.title} — Click to inspect forensic report`}
                          >
                            {idReport.verdictKind === 'rfi'
                              ? '⚠ RFI'
                              : idReport.verdictKind === 'confirmed'
                                ? '✓'
                                : '◎'}{' '}
                            {idReport.title.length > 18
                              ? `${idReport.title.slice(0, 17)}…`
                              : idReport.title}
                          </button>
                        ) : pk.isSuspectedRfi ? (
                          <span
                            className="sweep-pill rose"
                            title={pk.rfiDetail ?? 'Matches saved Baseline within ±3.5 dB'}
                          >
                            ⚠ {pk.rfiLabel ?? 'Base RFI'}
                          </span>
                        ) : pk.baselineStatus === 'new' || pk.baselineStatus === 'stronger' ? (
                          <span className="sweep-pill emerald">
                            {pk.baselineStatus === 'new' ? 'NEW' : `+${pk.baselineDeltaDb}dB`}
                          </span>
                        ) : matchedLabel ? (
                          <span className="sweep-pill cyan">LABELLED</span>
                        ) : (
                          <span className="sweep-pill slate">ACTIVE</span>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="sweep-row-actions">
                          <button
                            type="button"
                            className="btn-tiny btn-play"
                            onClick={() => onTuneToPeak(pk.freqHz, pk)}
                            title={`Jump to Spectrum view tuned to ${(pk.freqHz / 1e6).toFixed(4)} MHz (${pk.suggestedMode})`}
                          >
                            Tune ↗
                          </button>
                          <button
                            type="button"
                            className={`btn-tiny ${
                              isIdentifyingThis
                                ? 'btn-id-active'
                                : idReport
                                  ? idReport.verdictKind === 'rfi'
                                    ? 'btn-id-rfi'
                                    : 'btn-id-done'
                                  : ''
                            }`}
                            disabled={(!connected && !idReport) || isBusyElsewhere}
                            onClick={() => onIdentifyPeak(pk, false)}
                            title={
                              isIdentifyingThis
                                ? 'Capturing & running 10-stage RF forensics + live protocol probes…'
                                : idReport
                                  ? `View Signal Detective report (${idReport.title})`
                                  : connected
                                    ? `Tune to ${(pk.freqHz / 1e6).toFixed(4)} MHz (DC-offset), capture 2.5s IQ, and run full Signal Detective RF forensics + protocol probes`
                                    : 'Connect an RTL-SDR or Demo Simulator to identify signals'
                            }
                          >
                            {isIdentifyingThis
                              ? identifyingTuning
                                ? 'Tuning…'
                                : identifyingCapturing
                                  ? `ID ${identifyingElapsedSec.toFixed(1)}s`
                                  : identifyingAnalyzing
                                    ? 'Scan…'
                                    : 'ID…'
                              : idReport
                                ? 'Report'
                                : 'Identify'}
                          </button>
                          <button
                            type="button"
                            className={`btn-tiny ${recordingPeakId === pk.id ? 'btn-rec-active' : ''}`}
                            disabled={
                              !connected ||
                              (recordingPeakId !== pk.id &&
                                (recordingPeakId !== null || iqRecording || identifyingPeakId !== null))
                            }
                            onClick={() => onRecordPeakIq(pk)}
                            title={
                              !connected
                                ? 'Connect an RTL-SDR or Demo Simulator to record IQ'
                                : recordingPeakId === pk.id
                                  ? 'Click to stop early and download 256 kSPS Stereo I/Q WAV (auto-saves at 5.0s)'
                                  : `Tune to ${(pk.freqHz / 1e6).toFixed(4)} MHz (with 200 kHz DC-avoidance offset) and record a 5s 256 kSPS Stereo I/Q WAV`
                            }
                          >
                            {recordingPeakId === pk.id
                              ? recordingPeakTuning
                                ? 'Tuning…'
                                : `■ ${iqRecordElapsedSec.toFixed(1)}s`
                              : '● IQ'}
                          </button>
                          <button
                            type="button"
                            className="btn-tiny"
                            onClick={() => onAddLabelFromPeak(pk, idReport?.title)}
                            title="Save as Frequency Label"
                          >
                            +Lbl
                          </button>
                          <button
                            type="button"
                            className="btn-tiny"
                            onClick={() => onAddFavouriteFromPeak(pk)}
                            title="Bookmark to Favourites"
                          >
                            ★
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Inline Signal Detective Report Modal for Sweep Peaks */}
      {(() => {
        if (!activeIdentifyModalPeakId) return null;
        const modalReport = identifiedReports[activeIdentifyModalPeakId];
        if (!modalReport) return null;
        const modalPeak = allPeaks.find((p) => p.id === activeIdentifyModalPeakId) ?? null;
        const modalBusy =
          identifyingPeakId !== null || recordingPeakId !== null || iqRecording;
        return (
          <div
            className="modal-backdrop sweep-id-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Signal Detective Forensic Report"
            onClick={onCloseIdentifyModal}
          >
            <div className="sweep-id-modal" onClick={(e) => e.stopPropagation()}>
              <div className="sweep-id-modal-head">
                <div>
                  <h3>
                    Signal Detective ·{' '}
                    <span className="mono">
                      {((modalPeak?.freqHz ?? modalReport.tunedFreqHz) / 1_000_000).toFixed(4)} MHz
                    </span>
                  </h3>
                  <span className="device-meta">
                    256 kSPS DC-offset IQ capture ({modalReport.durationSec}s) · 10-stage RF
                    forensics &amp; live protocol sync probes
                  </span>
                </div>
                <div className="header-actions">
                  {modalPeak && (
                    <button
                      type="button"
                      className="btn-tiny btn-secondary"
                      disabled={!connected || modalBusy}
                      onClick={() => onIdentifyPeak(modalPeak, true)}
                      title="Capture a fresh 2.5s IQ clip and re-run analysis"
                    >
                      ↻ Re-run
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={onCloseIdentifyModal}
                    aria-label="Close report"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="sweep-id-modal-body">
                <SignalDetectiveReportView
                  report={modalReport}
                  wide
                  onOpenDecoder={(decId) => {
                    onCloseIdentifyModal();
                    onOpenDecoderFromIdentify(decId, modalPeak?.freqHz ?? modalReport.exactPeakFreqHz);
                  }}
                />
              </div>

              {modalPeak && (
                <div className="sweep-id-modal-foot">
                  <button
                    type="button"
                    className="btn-tiny btn-play"
                    onClick={() => {
                      onCloseIdentifyModal();
                      onTuneToPeak(modalPeak.freqHz, modalPeak);
                    }}
                  >
                    Tune in Spectrum ↗
                  </button>
                  <button
                    type="button"
                    className="btn-tiny"
                    disabled={!connected || modalBusy}
                    onClick={() => {
                      onCloseIdentifyModal();
                      onRecordPeakIq(modalPeak);
                    }}
                  >
                    ● Record 5s IQ WAV
                  </button>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => onAddLabelFromPeak(modalPeak, modalReport.title)}
                  >
                    + Save Label ({modalReport.verdictKind === 'rfi' ? 'RFI' : 'Signal'})
                  </button>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => onAddFavouriteFromPeak(modalPeak)}
                  >
                    ★ Bookmark
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
