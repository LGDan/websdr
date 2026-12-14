import React, { useRef } from 'react';
import {
  ACARS_REGION_PRESETS,
  type LoraRegionalPreset,
  type RegionProfile,
} from '../../data/regionProfiles';
import { DAB_BAND3_CHANNELS } from '../../decoders/dab/dabTables';
import type {
  AcarsDecoderConfig,
  AcarsRegionPresetId,
  ActiveDecoderId,
  AdsbDecoderConfig,
  DabAudioStatus,
  DabDecoderConfig,
  DabEnsembleState,
  DabServiceInfo,
  DmrDecoderConfig,
  DmrLiveState,
  IsmDecoderConfig,
  LoraDecoderConfig,
  LoraProfileId,
  LoraSpreadFactor,
} from '../../decoders/types';

interface DecoderPanelProps {
  regionProfile: RegionProfile;
  activeDecoder: ActiveDecoderId;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  loraConfig: LoraDecoderConfig;
  adsbConfig: AdsbDecoderConfig;
  acarsConfig: AcarsDecoderConfig;
  ismConfig: IsmDecoderConfig;
  dabConfig: DabDecoderConfig;
  dabEnsemble: DabEnsembleState | null;
  dabAudioStatus: DabAudioStatus | null;
  dmrConfig: DmrDecoderConfig;
  dmrState: DmrLiveState | null;
  burstsDetected: number;
  loraPacketsDecoded: number;
  adsbFramesDecoded: number;
  acarsMessagesDecoded: number;
  ismPacketsDecoded: number;
  dmrPacketsDecoded: number;
  aircraftCount: number;
  hasLastBurst: boolean;
  consoleOpen: boolean;
  onSelectDecoder: (id: ActiveDecoderId) => void;
  onUpdateLoraConfig: (partial: Partial<LoraDecoderConfig>) => void;
  onUpdateAdsbConfig: (partial: Partial<AdsbDecoderConfig>) => void;
  onUpdateAcarsConfig: (partial: Partial<AcarsDecoderConfig>) => void;
  onUpdateIsmConfig: (partial: Partial<IsmDecoderConfig>) => void;
  onUpdateDabConfig: (partial: Partial<DabDecoderConfig>) => void;
  onUpdateDmrConfig: (partial: Partial<DmrDecoderConfig>) => void;
  onClearDmr: () => void;
  onTuneDmrBand: (freqHz?: number) => void;
  onTuneDabChannel: (block: string, freqHz: number) => void;
  onSelectDabService: (service: DabServiceInfo | null) => void;
  onTuneAcarsPreset: (region: Exclude<AcarsRegionPresetId, 'vfo'>) => void;
  onTuneIsmPreset: (freqHz: number) => void;
  onJumpToFreq: (freqHz: number) => void;
  onApplyLoraPreset: (preset: LoraRegionalPreset) => void;
  onTuneAdsb1090: () => void;
  onRunLoopback: (kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism' | 'dab' | 'dmr') => void;
  onExportLastBurst: () => void;
  onImportBurstFile: (file: File) => void;
  onToggleConsole: () => void;
}

const ALL_SFS: readonly LoraSpreadFactor[] = [7, 8, 9, 10, 11, 12];

export const DecoderPanel: React.FC<DecoderPanelProps> = ({
  regionProfile,
  activeDecoder,
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  loraConfig,
  adsbConfig,
  acarsConfig,
  ismConfig,
  dabConfig,
  dabEnsemble,
  dabAudioStatus,
  dmrConfig,
  dmrState,
  burstsDetected,
  loraPacketsDecoded,
  adsbFramesDecoded,
  acarsMessagesDecoded,
  ismPacketsDecoded,
  dmrPacketsDecoded,
  aircraftCount,
  hasLastBurst,
  consoleOpen,
  onSelectDecoder,
  onUpdateLoraConfig,
  onUpdateAdsbConfig,
  onUpdateAcarsConfig,
  onUpdateIsmConfig,
  onUpdateDabConfig,
  onUpdateDmrConfig,
  onClearDmr,
  onTuneDmrBand,
  onTuneDabChannel,
  onSelectDabService,
  onTuneAcarsPreset,
  onTuneIsmPreset,
  onJumpToFreq,
  onApplyLoraPreset,
  onTuneAdsb1090,
  onRunLoopback,
  onExportLastBurst,
  onImportBurstFile,
  onToggleConsole,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleProfileChange = (profile: LoraProfileId) => {
    if (profile === 'meshtastic_eu868') {
      onUpdateLoraConfig({
        profile,
        bandwidthHz: 250_000,
        spreadingFactors: [11],
      });
    } else if (profile === 'lorawan_eu868_auto') {
      onUpdateLoraConfig({
        profile,
        bandwidthHz: 125_000,
        spreadingFactors: [7, 8, 9, 10, 11, 12],
      });
    } else {
      onUpdateLoraConfig({ profile });
    }
  };

  const toggleSf = (sf: LoraSpreadFactor) => {
    const exists = loraConfig.spreadingFactors.includes(sf);
    let next: LoraSpreadFactor[];
    if (exists) {
      if (loraConfig.spreadingFactors.length <= 1) return;
      next = loraConfig.spreadingFactors.filter((s) => s !== sf);
    } else {
      next = [...loraConfig.spreadingFactors, sf].sort((a, b) => a - b);
    }
    onUpdateLoraConfig({ profile: 'custom', spreadingFactors: next });
  };

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Protocol Decoders</h3>
        <button className="btn-tiny" onClick={onToggleConsole}>
          {consoleOpen ? 'Hide Log' : 'Show Log'}
        </button>
      </div>

      {/* Modular Protocol Selector (3x2 grid) */}
      <div className="decoder-mode-grid">
        <button
          className={`mode-btn ${activeDecoder === 'dab' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('dab')}
        >
          DAB {dabConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'adsb' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('adsb')}
        >
          ADS-B {adsbConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'acars' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('acars')}
        >
          ACARS {acarsConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'dmr' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('dmr')}
        >
          DMR {dmrConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'ism' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('ism')}
        >
          ISM {ismConfig.enabled ? '●' : ''}
        </button>
        <button
          className={`mode-btn ${activeDecoder === 'lora' ? 'active' : ''}`}
          onClick={() => onSelectDecoder('lora')}
        >
          LoRa {loraConfig.enabled ? '●' : ''}
        </button>
      </div>

      <div className="divider" />

      {activeDecoder === 'dab' ? (
        <>
          <div className="card-header">
            <span className="device-meta">DAB / DAB+ Mode I Ensemble Scanner</span>
            <button
              className={`btn-tiny ${dabConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateDabConfig({ enabled: !dabConfig.enabled })}
            >
              {dabConfig.enabled ? 'Scanning' : 'Enable'}
            </button>
          </div>

          {(() => {
            const primaryMux = regionProfile.dab.primaryMux;
            const selectedEntry =
              DAB_BAND3_CHANNELS.find((c) => c.block === dabConfig.channelBlock) ??
              DAB_BAND3_CHANNELS[0];
            const btnBlock = primaryMux ? primaryMux.block : selectedEntry.block;
            const btnFreq = primaryMux ? primaryMux.freqHz : selectedEntry.freqHz;
            const btnLabel = primaryMux
              ? `Tune ${primaryMux.block} ${primaryMux.name} & Start (2.048 MSPS)`
              : `Tune ${selectedEntry.block} (${(selectedEntry.freqHz / 1_000_000).toFixed(3)} MHz) & Start DAB`;
            return (
              <button
                className="btn btn-primary"
                onClick={() => onTuneDabChannel(btnBlock, btnFreq)}
                title={`Tunes to Band III block ${btnBlock} (${(btnFreq / 1_000_000).toFixed(3)} MHz) at 2.048 MSPS and locks OFDM Mode I`}
              >
                {btnLabel}
              </button>
            );
          })()}

          {Math.abs(sampleRateHz - 2_048_000) > 50_000 && (
            <div className="error-strip">
              DAB Mode I requires 2.048 MSPS sample rate (currently{' '}
              {(sampleRateHz / 1_000_000).toFixed(3)} MSPS).
            </div>
          )}

          {regionProfile.dab.note && (
            <div className="monitor-empty">{regionProfile.dab.note}</div>
          )}

          {regionProfile.dab.multiplexes.length > 0 && (
            <>
              <div className="field-label-row">
                <span>{regionProfile.name} Multiplexes</span>
              </div>
              <div className="preset-row">
                {regionProfile.dab.multiplexes.map((ch) => (
                  <button
                    key={ch.block}
                    className={`btn-chip ${dabConfig.channelBlock === ch.block && dabConfig.enabled ? 'active' : ''}`}
                    onClick={() => onTuneDabChannel(ch.block, ch.freqHz)}
                    title={`${ch.block} ${ch.name} (${(ch.freqHz / 1_000_000).toFixed(3)} MHz)`}
                  >
                    {ch.block} {ch.name.replace(' National', '')}
                  </button>
                ))}
              </div>
            </>
          )}

          <label className="stack-field">
            <span>Band III Channel (5A–13F)</span>
            <select
              value={dabConfig.channelBlock}
              onChange={(e) => {
                const entry = DAB_BAND3_CHANNELS.find((c) => c.block === e.target.value);
                if (entry) onTuneDabChannel(entry.block, entry.freqHz);
              }}
            >
              {DAB_BAND3_CHANNELS.map((c) => {
                const hint = regionProfile.dab.blockHints[c.block];
                return (
                  <option key={c.block} value={c.block}>
                    {c.block} — {(c.freqHz / 1_000_000).toFixed(3)} MHz
                    {hint ? ` (${hint})` : ''}
                  </option>
                );
              })}
            </select>
          </label>

          {/* Live Now Playing DAB / DAB+ Audio Bar */}
          {dabAudioStatus && dabAudioStatus.playingSid && (
            <div className="dab-player-card">
              <div className="card-header">
                <div className="dab-player-title">
                  <span className="dab-live-dot" />
                  <strong className="dab-station-name">{dabAudioStatus.label}</strong>
                </div>
                <button
                  className="btn-tiny btn-danger"
                  onClick={() => onSelectDabService(null)}
                  title="Stop DAB audio playback"
                >
                  ■ Stop
                </button>
              </div>

              <div className="dab-metrics-row mono">
                <span>{dabAudioStatus.codecDetail ?? dabAudioStatus.codec}</span>
                <span>
                  {dabAudioStatus.bitrateKbps ? `${dabAudioStatus.bitrateKbps} kbps` : ''}
                  {dabAudioStatus.codec === 'DAB+' && dabAudioStatus.rsCorrected > 0
                    ? ` · RS ${dabAudioStatus.rsCorrected}`
                    : ''}
                </span>
              </div>

              {/* Live MOT Slideshow (Album Art / Station Logo / News Slides) */}
              {dabAudioStatus.motSlide && (
                <div className="dab-slide-wrap">
                  {dabAudioStatus.motSlide.clickThroughUrl &&
                  /^https?:\/\//i.test(dabAudioStatus.motSlide.clickThroughUrl) ? (
                    <a
                      href={dabAudioStatus.motSlide.clickThroughUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={dabAudioStatus.motSlide.clickThroughUrl}
                    >
                      <img
                        src={dabAudioStatus.motSlide.dataUrl}
                        alt={
                          dabAudioStatus.motSlide.categoryTitle ??
                          dabAudioStatus.motSlide.contentName ??
                          'DAB Slideshow'
                        }
                        className="dab-slide-img"
                      />
                    </a>
                  ) : (
                    <img
                      src={dabAudioStatus.motSlide.dataUrl}
                      alt={
                        dabAudioStatus.motSlide.categoryTitle ??
                        dabAudioStatus.motSlide.contentName ??
                        'DAB Slideshow'
                      }
                      className="dab-slide-img"
                    />
                  )}
                  <div className="dab-slide-caption mono">
                    <span>
                      {dabAudioStatus.motSlide.categoryTitle ??
                        dabAudioStatus.motSlide.contentName ??
                        'MOT Slideshow'}
                    </span>
                    <span>Slide #{dabAudioStatus.motSlideCount}</span>
                  </div>
                </div>
              )}

              {/* DL Plus Structured Track / Artist / Show Metadata */}
              {dabAudioStatus.dlPlusItems.length > 0 && (
                <div className="dab-dlplus-list">
                  {dabAudioStatus.dlPlusItems.map((item, idx) => (
                    <div key={`${item.contentType}-${idx}`} className="dab-dlplus-row">
                      <span className="dab-dlplus-tag">{item.label}</span>
                      <span className="dab-dlplus-val">{item.text}</span>
                    </div>
                  ))}
                </div>
              )}

              {dabAudioStatus.dlsText ? (
                <div className="dab-dls-banner" title={dabAudioStatus.dlsText}>
                  {dabAudioStatus.dlsText}
                </div>
              ) : (
                <div className="dab-dls-placeholder">
                  {dabAudioStatus.audioLocked
                    ? 'Waiting for station DLS / album art…'
                    : 'Locking MSC audio superframe…'}
                </div>
              )}

              {dabAudioStatus.error && (
                <div className="error-strip">{dabAudioStatus.error}</div>
              )}
            </div>
          )}

          {/* Live Ensemble Lock & Station List */}
          <div className="dab-ensemble-card">
            <div className="card-header">
              <strong className="mono accent-text">
                {dabEnsemble?.ensembleLabel ?? 'No Ensemble Locked'}
              </strong>
              <span
                className={`badge ${
                  dabEnsemble?.synced ? 'badge-live' : 'badge-scan'
                }`}
              >
                {dabEnsemble?.synced ? 'OFDM LOCK' : 'SEARCHING'}
              </span>
            </div>

            <div className="dab-metrics-row mono">
              <span>
                EId: {dabEnsemble?.ensembleId ?? '—'}
                {dabEnsemble?.eccHex ? ` (${dabEnsemble.eccHex})` : ''}
              </span>
              <span>SNR: {dabEnsemble?.synced ? `+${dabEnsemble.snrDb.toFixed(1)} dB` : '—'}</span>
              <span>
                CFO:{' '}
                {dabEnsemble?.synced
                  ? `${dabEnsemble.cfoHz >= 0 ? '+' : ''}${dabEnsemble.cfoHz} Hz`
                  : '—'}
              </span>
              <span>FIB: {dabEnsemble ? `${dabEnsemble.fibCrcRatePct}%` : '—'}</span>
            </div>

            {dabEnsemble?.dateTimeLabel && (
              <div className="dab-meta-line mono">
                <span className="dab-meta-key">Clock</span>
                <span>{dabEnsemble.dateTimeLabel}</span>
              </div>
            )}

            {dabEnsemble && dabEnsemble.tiiTransmitters.length > 0 && (
              <div className="dab-tii-box">
                <span className="dab-meta-key mono">TII Masts</span>
                <div className="dab-tii-chips">
                  {dabEnsemble.tiiTransmitters.map((tx) => {
                    const code = `${String(tx.mainId).padStart(2, '0')}-${String(tx.subId).padStart(2, '0')}`;
                    return (
                      <span
                        key={code}
                        className="dab-tii-chip mono"
                        title={`MainId ${tx.mainId}, SubId ${tx.subId} (+${tx.strengthDb.toFixed(1)} dB)`}
                      >
                        <strong>{code}</strong>
                        {tx.siteHint ? ` ${tx.siteHint}` : ''}
                        <span className="dab-tii-db">+{tx.strengthDb.toFixed(0)}dB</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {dabEnsemble && dabEnsemble.services.length > 0 ? (
              <div className="dab-station-list">
                {dabEnsemble.services.map((svc) => {
                  const playable =
                    svc.subChId !== null &&
                    svc.startCu !== null &&
                    svc.sizeCu !== null &&
                    svc.bitrateKbps !== null &&
                    svc.protectionType !== null;
                  const isPlaying = dabAudioStatus?.playingSid === svc.sid;
                  return (
                    <button
                      key={svc.sid}
                      type="button"
                      disabled={!playable}
                      className={`dab-station-row ${playable ? 'playable' : ''} ${
                        isPlaying ? 'playing' : ''
                      }`}
                      onClick={() => onSelectDabService(isPlaying ? null : svc)}
                      title={
                        playable
                          ? isPlaying
                            ? `Stop ${svc.label}`
                            : `Play ${svc.label} (${svc.codec} ${svc.bitrateKbps} kbps ${svc.protection ?? ''})`
                          : 'Waiting for subchannel metadata…'
                      }
                    >
                      <span className="dab-play-glyph">{isPlaying ? '■' : '▶'}</span>
                      <div className="dab-station-main">
                        <span className="dab-station-name">{svc.label}</span>
                        <span className="dab-station-sub mono">
                          {svc.pty ?? `SId ${svc.sid}`}
                          {svc.protection ? ` · ${svc.protection}` : ''}
                        </span>
                      </div>
                      <div className="dab-station-badges">
                        <span
                          className={`proto-pill ${svc.codec === 'DAB+' ? 'proto-meshtastic' : 'proto-lorawan'}`}
                        >
                          {svc.codec}
                        </span>
                        {svc.bitrateKbps !== null && (
                          <span className="mono dab-bitrate">{svc.bitrateKbps}k</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="monitor-empty">
                Select a Band III channel above (or choose a <strong>Region</strong> in the top bar
                for local multiplex presets), or click <strong>Test DAB</strong> below.
              </div>
            )}
          </div>

          <div className="toggle-row">
            <span className="device-meta">DAB+ HE-AACv2 &amp; DAB MP2 Audio</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('dab')}
              title="Synthesize a noisy, +2.35 kHz CFO-shifted ETSI Mode I DAB frame and decode it"
            >
              Test DAB
            </button>
          </div>
        </>
      ) : activeDecoder === 'adsb' ? (
        <>
          <div className="card-header">
            <span className="device-meta">Mode S Extended Squitter (1090 MHz)</span>
            <button
              className={`btn-tiny ${adsbConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateAdsbConfig({ enabled: !adsbConfig.enabled })}
            >
              {adsbConfig.enabled ? 'Listening' : 'Enable'}
            </button>
          </div>

          <button
            className="btn btn-primary"
            onClick={onTuneAdsb1090}
            title="Tunes to 1090.000 MHz at 2.0 MSPS, enables ADS-B decoding, and opens the Packet Console"
          >
            Tune 1090 MHz &amp; Start ADS-B (2.0 MSPS)
          </button>

          {sampleRateHz < 1_950_000 && (
            <div className="error-strip">
              ADS-B requires at least 2.0 MSPS sample rate (currently{' '}
              {(sampleRateHz / 1_000_000).toFixed(3)} MSPS).
            </div>
          )}

          <div className="kv-row">
            <span>Decoded / Aircraft</span>
            <span className="mono">
              {adsbFramesDecoded} frames ·{' '}
              <strong className="accent-text">{aircraftCount} aircraft</strong>
            </span>
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>Min Preamble SNR</span>
              <span className="mono">+{adsbConfig.minSnrDb.toFixed(1)} dB</span>
            </div>
            <input
              type="range"
              min={2.0}
              max={12.0}
              step={0.5}
              value={adsbConfig.minSnrDb}
              onChange={(e) => onUpdateAdsbConfig({ minSnrDb: Number(e.target.value) })}
            />
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Also log 56-bit DF11 Mode S All-Call replies alongside 112-bit DF17/DF18 ADS-B frames"
            >
              <input
                type="checkbox"
                checked={adsbConfig.includeDf11}
                onChange={(e) => onUpdateAdsbConfig({ includeDf11: e.target.checked })}
              />
              <span>Include DF11 All-Call</span>
            </label>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('adsb')}
              title="Modulate and decode synthetic DF17 callsign, CPR position, and velocity frames"
            >
              Test ADS-B
            </button>
          </div>

          <p className="monitor-empty">
            Tip: At 1090 MHz, a short vertical dipole (~6.5–7 cm per element) with gain around 38–48
            dB picks up nearby aircraft transponders cleanly. Open the <strong>Aircraft</strong>{' '}
            tab or switch to <strong>Radar</strong> view for live per-ICAO telemetry.
          </p>
        </>
      ) : activeDecoder === 'acars' ? (
        <>
          <div className="card-header">
            <span className="device-meta">VHF ACARS 2400 bps AM-MSK (Multi-Ch)</span>
            <button
              className={`btn-tiny ${acarsConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateAcarsConfig({ enabled: !acarsConfig.enabled })}
            >
              {acarsConfig.enabled ? 'Listening' : 'Enable'}
            </button>
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneAcarsPreset(regionProfile.acarsRegion)}
            title={`Tunes center to ${(ACARS_REGION_PRESETS[regionProfile.acarsRegion].centerFreqHz / 1_000_000).toFixed(3)} MHz at 1.024 MSPS and decodes all active ${ACARS_REGION_PRESETS[regionProfile.acarsRegion].label} ACARS channels simultaneously`}
          >
            Tune {ACARS_REGION_PRESETS[regionProfile.acarsRegion].label} ACARS &amp; Start
          </button>

          <div className="kv-row">
            <span>Decoded Messages</span>
            <span className="mono">
              <strong className="accent-text">{acarsMessagesDecoded} msgs</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>Region Channel Bank</span>
          </div>
          <div className="preset-row">
            {(['europe', 'north_america', 'asia_pacific', 'global'] as const).map((key) => (
              <button
                key={key}
                className={`btn-chip ${acarsConfig.region === key ? 'active' : ''}`}
                onClick={() => onTuneAcarsPreset(key)}
              >
                {ACARS_REGION_PRESETS[key].label}
              </button>
            ))}
            <button
              className={`btn-chip ${acarsConfig.region === 'vfo' ? 'active' : ''}`}
              onClick={() =>
                onUpdateAcarsConfig({
                  region: 'vfo',
                  channelsHz: [],
                  enabled: true,
                })
              }
              title="Decode only the single frequency your VFO is currently tuned to"
            >
              Current VFO
            </button>
          </div>

          <div className="field-label-row">
            <span>Monitored Channels (green = in span)</span>
          </div>
          <div className="preset-row">
            {(acarsConfig.region === 'vfo'
              ? [centerFreqHz + vfoOffsetHz]
              : acarsConfig.channelsHz
            ).map((f) => {
              const inSpan = Math.abs(f - centerFreqHz) <= sampleRateHz * 0.46;
              return (
                <button
                  key={f}
                  className={`acars-channel-chip ${inSpan ? 'in-span' : ''}`}
                  onClick={() => onJumpToFreq(f)}
                  title="Click to tune audio VFO to this ACARS channel"
                >
                  {(f / 1_000_000).toFixed(3)}
                </button>
              );
            })}
          </div>

          <div className="toggle-row">
            <span className="device-meta">ARINC 618/620 + 1-bit CRC FEC</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('acars')}
              title="Synthesize simultaneous multi-channel VHF ACARS bursts and decode through the scanner"
            >
              Test ACARS
            </button>
          </div>

          <p className="monitor-empty">{regionProfile.acarsTip}</p>
        </>
      ) : activeDecoder === 'dmr' ? (
        <>
          <div className="card-header">
            <span className="device-meta">DMR Tier II (4-FSK · 9600 bps)</span>
            <div className="header-actions">
              {dmrState && dmrState.framesDecoded > 0 && (
                <button className="btn-tiny" onClick={onClearDmr} title="Reset DMR slot display">
                  Reset
                </button>
              )}
              <button
                className={`btn-tiny ${dmrConfig.enabled ? 'btn-play' : ''}`}
                onClick={() => onUpdateDmrConfig({ enabled: !dmrConfig.enabled })}
              >
                {dmrConfig.enabled ? 'Listening' : 'Enable'}
              </button>
            </div>
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneDmrBand()}
            title="Set 12.5 kHz narrowband channel on the current VFO and start decoding DMR frames"
          >
            {dmrConfig.enabled
              ? `Monitoring ${((centerFreqHz + vfoOffsetHz) / 1_000_000).toFixed(4)} MHz`
              : 'Start DMR on Current VFO (12.5 kHz)'}
          </button>

          <div className="kv-row">
            <span>Decoded Events</span>
            <span className="mono">
              <strong className="accent-text">{dmrPacketsDecoded}</strong>
              {dmrState && dmrState.framesDecoded > 0
                ? ` (${dmrState.framesDecoded} bursts · CC ${dmrState.colorCode ?? '—'})`
                : ''}
            </span>
          </div>

          {/* Live Timeslot 1 & Timeslot 2 Cards */}
          <div className="dmr-slots-grid">
            {([1, 2] as const).map((slotNum) => {
              const info = slotNum === 1 ? dmrState?.slot1 ?? null : dmrState?.slot2 ?? null;
              return (
                <div
                  key={slotNum}
                  className={`dmr-slot-card ${info?.active ? 'is-live' : info ? 'has-data' : ''}`}
                >
                  <div className="dmr-slot-top">
                    <span className="dmr-slot-title mono">
                      TS{slotNum}
                      {info ? ` · CC${info.colorCode}` : ''}
                    </span>
                    {info ? (
                      <span className={`dmr-sec-pill ${info.encrypted ? 'enc' : 'clear'}`}>
                        {info.encrypted ? 'ENC' : 'CLEAR'}
                      </span>
                    ) : (
                      <span className="dmr-idle-label">Idle</span>
                    )}
                  </div>
                  {info ? (
                    <>
                      <div className="dmr-slot-call">
                        {info.sourceType} · {info.callType}
                      </div>
                      <div className="dmr-slot-ids mono">
                        {info.srcId ?? '—'} → {info.dstId ?? '—'}
                      </div>
                    </>
                  ) : (
                    <div className="dmr-slot-empty">Waiting for 4-FSK sync…</div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="field-label-row">
            <span>Common DMR Bands (12.5 kHz grid)</span>
          </div>
          <div className="preset-row">
            {[
              { label: '2m 145.6', freqHz: 145_600_000 },
              { label: 'VHF 148.6', freqHz: 148_593_750 },
              { label: '70cm 439.0', freqHz: 439_000_000 },
              { label: 'UHF 446.1', freqHz: 446_100_000 },
            ].map((b) => (
              <button
                key={b.label}
                className="btn-chip"
                onClick={() => onTuneDmrBand(b.freqHz)}
                title={`Jump to ${(b.freqHz / 1_000_000).toFixed(4)} MHz and enable DMR decoding`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="toggle-row">
            <span className="device-meta">ETSI TS 102 361 · BS/MS/Direct</span>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('dmr')}
              title="Synthesize BS Voice LC Header + MS CSBK 4-FSK IQ bursts and decode through the DMR worker"
            >
              Test DMR
            </button>
          </div>

          <p className="monitor-empty">
            Tune your VFO onto any 12.5 kHz DMR channel (7.6 kHz wide pulsing 4-FSK on the
            waterfall) to decode Color Code, Timeslots, Call Type, Talkgroup &amp; Radio IDs,
            CSBK, and Data Headers.
          </p>
        </>
      ) : activeDecoder === 'ism' ? (
        <>
          <div className="card-header">
            <span className="device-meta">ISM OOK Sensors &amp; Remotes</span>
            <button
              className={`btn-tiny ${ismConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateIsmConfig({ enabled: !ismConfig.enabled })}
            >
              {ismConfig.enabled ? 'Listening' : 'Enable'}
            </button>
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneIsmPreset(regionProfile.ism.primaryFreqHz)}
            title={`Tunes VFO to ${regionProfile.ism.primaryLabel} (offset from DC spike) at 1.024 MSPS and starts OOK sensor decoding`}
          >
            Tune {regionProfile.ism.primaryLabel} &amp; Start ISM
          </button>

          <div className="kv-row">
            <span>Decoded Devices</span>
            <span className="mono">
              <strong className="accent-text">{ismPacketsDecoded} pkts</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>ISM Quick Tune</span>
          </div>
          <div className="preset-row">
            {regionProfile.ism.presets.map((p) => (
              <button key={p.freqHz} className="btn-chip" onClick={() => onTuneIsmPreset(p.freqHz)}>
                {p.label}
              </button>
            ))}
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>OOK Burst Trigger SNR</span>
              <span className="mono">+{ismConfig.thresholdDb} dB</span>
            </div>
            <input
              type="range"
              min={5}
              max={18}
              step={1}
              value={ismConfig.thresholdDb}
              onChange={(e) => onUpdateIsmConfig({ thresholdDb: Number(e.target.value) })}
            />
          </div>

          <div className="toggle-row">
            <label
              className="checkbox-label"
              title="Also log unrecognised repeating OOK-PWM / OOK-PPM bursts with hex & pulse timing signatures"
            >
              <input
                type="checkbox"
                checked={ismConfig.includeUnknown}
                onChange={(e) => onUpdateIsmConfig({ includeUnknown: e.target.checked })}
              />
              <span>Log Generic OOK Bursts</span>
            </label>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('ism')}
              title="Synthesize Fine Offset WH2, Nexus Weather, and EV1527 keyfob 433 MHz bursts through the OOK slicer"
            >
              Test ISM
            </button>
          </div>

          <p className="monitor-empty">
            Decodes <strong>Fine Offset / Ecowitt WH2</strong> (CRC-8),{' '}
            <strong>Nexus / Rubicson / Auriol</strong> weather sensors,{' '}
            <strong>EV1527 / PT2262</strong> doorbells &amp; fobs, plus a generic OOK pulse/hex
            analyzer across your <strong>{(ismConfig.bandwidthHz / 1000).toFixed(0)} kHz</strong>{' '}
            ISM passband (drag waterfall edges or BW slider to narrow out interferers).
          </p>
        </>
      ) : (
        <>
          <div className="card-header">
            <span className="device-meta">
              LoRa CSS ({regionProfile.lora.bandLabel} · LoRaWAN / Meshtastic)
            </span>
            <button
              className={`btn-tiny ${loraConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateLoraConfig({ enabled: !loraConfig.enabled })}
            >
              {loraConfig.enabled ? 'Listening' : 'Enable'}
            </button>
          </div>

          <div className="kv-row">
            <span>Bursts / Decoded</span>
            <span className="mono">
              {burstsDetected} bursts ·{' '}
              <strong className="accent-text">{loraPacketsDecoded} pkts</strong>
            </span>
          </div>

          <div className="field-label-row">
            <span>{regionProfile.lora.bandLabel} Quick Tune</span>
          </div>
          <div className="preset-row">
            {regionProfile.lora.presets.map((p) => (
              <button
                key={p.label}
                className="btn-chip"
                onClick={() => onApplyLoraPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="divider" />

          <div className="two-col">
            <label className="stack-field">
              <span>Profile</span>
              <select
                value={loraConfig.profile}
                onChange={(e) => handleProfileChange(e.target.value as LoraProfileId)}
              >
                <option value="meshtastic_eu868">Meshtastic LongFast</option>
                <option value="lorawan_eu868_auto">LoRaWAN Auto (SF7–12)</option>
                <option value="custom">Custom</option>
              </select>
            </label>

            <label className="stack-field">
              <span>LoRa Bandwidth</span>
              <select
                value={loraConfig.bandwidthHz}
                onChange={(e) =>
                  onUpdateLoraConfig({
                    profile: 'custom',
                    bandwidthHz: Number(e.target.value) as 125_000 | 250_000,
                  })
                }
              >
                <option value={125_000}>125 kHz</option>
                <option value={250_000}>250 kHz</option>
              </select>
            </label>
          </div>

          <div className="field-label-row">
            <span>Spreading Factors</span>
            <span className="mono">
              {loraConfig.spreadingFactors.map((s) => `SF${s}`).join(', ')}
            </span>
          </div>
          <div className="sf-grid">
            {ALL_SFS.map((sf) => (
              <button
                key={sf}
                className={`mode-btn ${loraConfig.spreadingFactors.includes(sf) ? 'active' : ''}`}
                onClick={() => toggleSf(sf)}
              >
                {sf}
              </button>
            ))}
          </div>

          <div className="slider-field">
            <div className="field-label-row">
              <span>Burst Trigger SNR</span>
              <span className="mono">+{loraConfig.burstThresholdDb} dB</span>
            </div>
            <input
              type="range"
              min={4}
              max={18}
              step={1}
              value={loraConfig.burstThresholdDb}
              onChange={(e) => onUpdateLoraConfig({ burstThresholdDb: Number(e.target.value) })}
            />
          </div>

          <div className="divider" />

          <div className="field-label-row">
            <span>Verify &amp; Replay</span>
          </div>
          <div className="preset-row">
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('meshtastic')}
              title="Synthesize a noisy CFO-shifted Meshtastic EU868 packet and decode it through the worker"
            >
              Test Meshtastic
            </button>
            <button
              className="btn-tiny"
              onClick={() => onRunLoopback('lorawan')}
              title="Synthesize a noisy CFO-shifted LoRaWAN SF7 packet and decode it through the worker"
            >
              Test LoRaWAN
            </button>
            <button
              className="btn-tiny"
              disabled={!hasLastBurst}
              onClick={onExportLastBurst}
              title="Download the most recent captured IQ burst (even if undecoded) as JSON"
            >
              Save Last Burst
            </button>
            <button
              className="btn-tiny"
              onClick={() => fileInputRef.current?.click()}
              title="Load a previously exported burst JSON file and replay it through the LoRa decoder"
            >
              Replay JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportBurstFile(file);
                e.target.value = '';
              }}
            />
          </div>
        </>
      )}
    </section>
  );
};
