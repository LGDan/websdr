import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import type { MonitorChannelReading, MonitorPeakReading } from '../../sdr/monitorScanner';
import type { MonitorChannel, MonitorConfig } from '../../types/sdr';

interface MonitorPanelProps {
  channels: readonly MonitorChannel[];
  config: MonitorConfig;
  readings: Record<string, MonitorChannelReading>;
  activeChannelId: string | null;
  activePeak: MonitorPeakReading | null;
  strongestVisiblePeak: MonitorPeakReading | null;
  lastReplayedMs?: number;
  parallelActiveChannelIds?: string[];
  hasParallelEligibleDecoder?: boolean;
  visibleRangeHz: { minHz: number; maxHz: number };
  pinMode: boolean;
  onUpdateConfig: (partial: Partial<MonitorConfig>) => void;
  onTogglePinMode: () => void;
  onPinCurrentVfo: () => void;
  onPinFrequency: (freqHz: number) => void;
  onSkipPeakFreq: (freqHz: number) => void;
  onRemoveSkippedFreq: (freqHz: number) => void;
  onClearSkippedFreqs: () => void;
  onCenterOnChannels: () => void;
  onClearAll: () => void;
  onJumpToChannel: (channel: MonitorChannel) => void;
  onToggleChannelEnabled: (id: string, enabled: boolean) => void;
  onRenameChannel: (id: string, label: string) => void;
  onRemoveChannel: (id: string) => void;
}

export const MonitorPanel: React.FC<MonitorPanelProps> = ({
  channels,
  config,
  readings,
  activeChannelId,
  activePeak,
  strongestVisiblePeak,
  lastReplayedMs = 0,
  parallelActiveChannelIds = [],
  hasParallelEligibleDecoder = false,
  visibleRangeHz,
  pinMode,
  onUpdateConfig,
  onTogglePinMode,
  onPinCurrentVfo,
  onPinFrequency,
  onSkipPeakFreq,
  onRemoveSkippedFreq,
  onClearSkippedFreqs,
  onCenterOnChannels,
  onClearAll,
  onJumpToChannel,
  onToggleChannelEnabled,
  onRenameChannel,
  onRemoveChannel,
}) => {
  const mode = config.mode ?? 'channels';
  const isPeakMode = mode === 'peak';
  const activeChannel = activeChannelId
    ? channels.find((c) => c.id === activeChannelId) ?? null
    : null;

  const enabledCount = channels.filter((c) => c.enabled).length;
  const skippedFreqs = config.peakIgnoredFreqsHz ?? [];
  const parallelIdSet = new Set(parallelActiveChannelIds);
  const parallelEnabled = Boolean(config.parallelDecode);

  const displayPeak = activePeak ?? strongestVisiblePeak;
  const peakAboveThresh = Boolean(
    displayPeak && displayPeak.powerDb >= config.thresholdDb,
  );
  const peakBarPct = displayPeak
    ? Math.max(0, Math.min(100, ((displayPeak.powerDb + 115) / 105) * 100))
    : 0;

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Auto-Monitor</h3>
        <div className="header-actions">
          {config.enabled && (
            <span
              className={`badge ${
                (isPeakMode ? activePeak : activeChannel) ? 'badge-live' : 'badge-scan'
              }`}
            >
              {isPeakMode
                ? activePeak
                  ? `${(activePeak.freqHz / 1_000_000).toFixed(3)}M`
                  : 'HUNTING'
                : activeChannel
                  ? `LOCK: ${activeChannel.label}`
                  : 'SCANNING'}
            </span>
          )}
          <ToggleSwitch
            checked={config.enabled}
            disabled={!isPeakMode && channels.length === 0 && !config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Active"
            offLabel="Off"
            ariaLabel="Enable Auto-Monitor"
            title={
              isPeakMode
                ? 'Automatically jump VFO to the highest peak above threshold across the visible spectrum'
                : 'Automatically jump VFO to whichever monitored channel crosses the threshold'
            }
          />
        </div>
      </div>

      {/* Mode Switcher: Pinned Channels vs Visible Spectrum Peak Hunt */}
      <div className="tune-subtabs">
        <button
          className={`tune-subtab ${!isPeakMode ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ mode: 'channels' })}
        >
          Pinned ({channels.length})
        </button>
        <button
          className={`tune-subtab ${isPeakMode ? 'active' : ''}`}
          onClick={() => onUpdateConfig({ mode: 'peak' })}
        >
          Visible Peak
        </button>
      </div>

      {/* Shared Trigger Threshold & Hold Time Sliders */}
      <div className="slider-field">
        <div className="field-label-row">
          <span>Trigger Threshold</span>
          <span className="mono">{config.thresholdDb} dBFS</span>
        </div>
        <input
          type="range"
          min={-110}
          max={-10}
          step={1}
          value={config.thresholdDb}
          onChange={(e) => onUpdateConfig({ thresholdDb: Number(e.target.value) })}
        />
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>Hold / Hang Time</span>
          <span className="mono">{(config.hangTimeMs / 1000).toFixed(1)} s</span>
        </div>
        <input
          type="range"
          min={200}
          max={4000}
          step={100}
          value={config.hangTimeMs}
          onChange={(e) => onUpdateConfig({ hangTimeMs: Number(e.target.value) })}
        />
      </div>

      {isPeakMode ? (
        <>
          <div className={`monitor-peak-card ${activePeak ? 'locked' : ''}`}>
            <div className="monitor-peak-head">
              <span className="device-meta">
                {activePeak ? 'Locked Peak' : 'Strongest Visible Peak'}
              </span>
              <span className={`mono monitor-db ${peakAboveThresh ? 'hot' : ''}`}>
                {displayPeak ? `${displayPeak.powerDb.toFixed(1)} dBFS` : '—'}
              </span>
            </div>

            <div className="monitor-peak-freq mono">
              {displayPeak
                ? `${(displayPeak.freqHz / 1_000_000).toFixed(4)} MHz`
                : 'Waiting for spectrum…'}
            </div>

            <div className="mini-bar-track">
              <div
                className={`mini-bar-fill ${peakAboveThresh ? 'hot' : ''}`}
                style={{ width: `${peakBarPct}%` }}
              />
            </div>

            <div className="monitor-peak-span mono">
              Span {(visibleRangeHz.minHz / 1_000_000).toFixed(3)} –{' '}
              {(visibleRangeHz.maxHz / 1_000_000).toFixed(3)} MHz
            </div>

            <div className="preset-row">
              <button
                className="btn-tiny"
                disabled={!displayPeak}
                onClick={() => {
                  if (displayPeak) onSkipPeakFreq(displayPeak.freqHz);
                }}
                title="Temporarily ignore this frequency (e.g. RFI or constant carrier) so Peak Hunt jumps to the next highest peak"
              >
                Skip Peak
              </button>
              <button
                className="btn-tiny"
                disabled={!displayPeak}
                onClick={() => {
                  if (displayPeak) onPinFrequency(displayPeak.freqHz);
                }}
                title="Save this peak frequency to your Pinned Channels list"
              >
                + Pin Peak
              </button>
            </div>
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Ignore ±3 kHz around the RF center frequency to avoid locking onto the RTL-SDR DC spike"
            >
              <input
                type="checkbox"
                checked={config.peakExcludeDc !== false}
                onChange={(e) => onUpdateConfig({ peakExcludeDc: e.target.checked })}
              />
              <span>Ignore DC spike (±3 kHz)</span>
            </label>
          </div>

          {skippedFreqs.length > 0 && (
            <div className="monitor-skip-box">
              <div className="field-label-row">
                <span>Skipped Frequencies ({skippedFreqs.length})</span>
                <button className="btn-tiny" onClick={onClearSkippedFreqs}>
                  Clear Skips
                </button>
              </div>
              <div className="preset-row">
                {skippedFreqs.map((f) => (
                  <button
                    key={f}
                    className="btn-chip mono"
                    onClick={() => onRemoveSkippedFreq(f)}
                    title="Click to remove lockout"
                  >
                    {(f / 1_000_000).toFixed(3)} ×
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="monitor-empty">
            Automatically jumps your VFO to the strongest signal above{' '}
            <strong>{config.thresholdDb} dBFS</strong> inside the currently visible spectrum. Zoom
            or pan the waterfall to narrow the scan window.
          </p>
        </>
      ) : (
        <>
          <div className="preset-row">
            <button
              className="btn-tiny"
              onClick={onPinCurrentVfo}
              title="Pin the current VFO frequency, mode, and bandwidth"
            >
              + Pin VFO
            </button>
            <button
              className={`btn-tiny ${pinMode ? 'btn-warn' : ''}`}
              onClick={onTogglePinMode}
              title="Click anywhere on the spectrum or waterfall to drop monitor pins (or use Right-Click / Alt+Click)"
            >
              {pinMode ? 'Done Pinning' : 'Pin on Click'}
            </button>
            {enabledCount >= 2 && (
              <button
                className="btn-tiny"
                onClick={onCenterOnChannels}
                title="Move RF center to the midpoint of all enabled pins so they sit in-span simultaneously"
              >
                Center Span
              </button>
            )}
            {channels.length > 0 && (
              <button className="btn-tiny" onClick={onClearAll} title="Remove all monitor pins">
                Clear
              </button>
            )}
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Automatically switch modulation mode and filter bandwidth to match the active monitor channel"
            >
              <input
                type="checkbox"
                checked={config.syncModeAndBandwidth}
                onChange={(e) => onUpdateConfig({ syncModeAndBandwidth: e.target.checked })}
              />
              <span>Auto-switch Mode &amp; BW</span>
            </label>
            <span className="device-meta">{enabledCount} active</span>
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Run independent simultaneous protocol decoders on all enabled in-span pinned channels (up to 6) without needing VFO jumps — works even while audio stays parked on one channel"
            >
              <input
                type="checkbox"
                checked={parallelEnabled}
                onChange={(e) => onUpdateConfig({ parallelDecode: e.target.checked })}
              />
              <span>Parallel decode pinned</span>
            </label>
            {parallelEnabled && (
              <span
                className={`mono ${parallelActiveChannelIds.length > 0 ? 'monitor-par-count' : 'device-meta'}`}
                title={
                  hasParallelEligibleDecoder
                    ? 'Active simultaneous in-span decoder taps (max 6)'
                    : 'Enable a VFO decoder (APRS, DMR, TETRA, MPT-1327, Pager, TPMS, ISM, or LoRa) in the Decode tab'
                }
              >
                {parallelActiveChannelIds.length > 0
                  ? `${parallelActiveChannelIds.length}/6 taps`
                  : hasParallelEligibleDecoder
                    ? '0/6 taps'
                    : 'no decoder'}
              </span>
            )}
          </div>

          {channels.length === 0 ? (
            <p className="monitor-empty">
              Right-click (or <strong>Alt+Click</strong>) peaks on the spectrum/waterfall, or click{' '}
              <strong>+ Pin VFO</strong> to monitor channels and auto-follow conversations.
            </p>
          ) : (
            <div className="monitor-list">
              {channels.map((ch) => {
                const reading = readings[ch.id];
                const isActive = ch.id === activeChannelId;
                const inSpan = reading?.inSpan ?? true;
                const powerDb = reading?.powerDb ?? null;
                const pct =
                  powerDb !== null
                    ? Math.max(0, Math.min(100, ((powerDb + 115) / 105) * 100))
                    : 0;

                return (
                  <div
                    key={ch.id}
                    className={`monitor-row ${isActive ? 'active' : ''} ${!ch.enabled ? 'muted' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={ch.enabled}
                      onChange={(e) => onToggleChannelEnabled(ch.id, e.target.checked)}
                      title="Include channel in auto-monitor"
                    />

                    <input
                      className="monitor-label-input"
                      type="text"
                      value={ch.label}
                      maxLength={10}
                      onChange={(e) => onRenameChannel(ch.id, e.target.value)}
                      aria-label="Channel label"
                    />

                    <button
                      className="monitor-freq-btn"
                      onClick={() => onJumpToChannel(ch)}
                      title={`Jump to ${(ch.freqHz / 1_000_000).toFixed(4)} MHz (${ch.mode})`}
                    >
                      <span className="mono">{(ch.freqHz / 1_000_000).toFixed(4)}</span>
                      <span className="monitor-tag-group">
                        {parallelIdSet.has(ch.id) && (
                          <span
                            className="monitor-par-tag"
                            title="Continuous parallel protocol decoder active on this channel"
                          >
                            PAR
                          </span>
                        )}
                        <span className="monitor-mode-tag">{ch.mode}</span>
                      </span>
                    </button>

                    <div className="monitor-meter-col">
                      {inSpan && powerDb !== null ? (
                        <>
                          <span
                            className={`mono monitor-db ${reading?.aboveThreshold ? 'hot' : ''}`}
                          >
                            {powerDb.toFixed(0)} dB
                          </span>
                          <div className="mini-bar-track">
                            <div
                              className={`mini-bar-fill ${reading?.aboveThreshold ? 'hot' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <span className="out-of-span" title="Outside current RF bandwidth">
                          OUT
                        </span>
                      )}
                    </div>

                    <button
                      className="monitor-del-btn"
                      onClick={() => onRemoveChannel(ch.id)}
                      title="Remove monitor point"
                      aria-label={`Remove ${ch.label}`}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      <div className="toggle-row" style={{ marginTop: 4 }}>
        <span className="device-meta">
          {!isPeakMode && parallelActiveChannelIds.length > 0
            ? `Parallel: ${parallelActiveChannelIds.length} ch · In-Worker DSP`
            : 'In-Worker DSP · 150 ms Pre-Trigger Rewind'}
        </span>
        {lastReplayedMs > 0 && (
          <span className="mono device-meta" title="Pre-trigger IQ replayed on last jump">
            last +{Math.round(lastReplayedMs)} ms
          </span>
        )}
      </div>
    </section>
  );
};
