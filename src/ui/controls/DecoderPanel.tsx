import React, { useRef } from 'react';
import type {
  AcarsDecoderConfig,
  AcarsRegionPresetId,
  ActiveDecoderId,
  AdsbDecoderConfig,
  IsmDecoderConfig,
  LoraDecoderConfig,
  LoraProfileId,
  LoraSpreadFactor,
} from '../../decoders/types';

export const ACARS_REGION_PRESETS: Record<
  Exclude<AcarsRegionPresetId, 'vfo'>,
  { label: string; centerFreqHz: number; channelsHz: number[] }
> = {
  europe_uk: {
    label: 'Europe / UK',
    centerFreqHz: 131_650_000,
    channelsHz: [131_450_000, 131_525_000, 131_725_000, 131_825_000, 131_850_000],
  },
  north_america: {
    label: 'North America',
    centerFreqHz: 131_450_000,
    channelsHz: [131_125_000, 131_450_000, 131_475_000, 131_550_000, 131_725_000],
  },
  global: {
    label: 'Global Mix',
    centerFreqHz: 131_600_000,
    channelsHz: [131_450_000, 131_525_000, 131_550_000, 131_725_000, 131_825_000],
  },
};

interface DecoderPanelProps {
  activeDecoder: ActiveDecoderId;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  loraConfig: LoraDecoderConfig;
  adsbConfig: AdsbDecoderConfig;
  acarsConfig: AcarsDecoderConfig;
  ismConfig: IsmDecoderConfig;
  burstsDetected: number;
  loraPacketsDecoded: number;
  adsbFramesDecoded: number;
  acarsMessagesDecoded: number;
  ismPacketsDecoded: number;
  aircraftCount: number;
  hasLastBurst: boolean;
  consoleOpen: boolean;
  onSelectDecoder: (id: ActiveDecoderId) => void;
  onUpdateLoraConfig: (partial: Partial<LoraDecoderConfig>) => void;
  onUpdateAdsbConfig: (partial: Partial<AdsbDecoderConfig>) => void;
  onUpdateAcarsConfig: (partial: Partial<AcarsDecoderConfig>) => void;
  onUpdateIsmConfig: (partial: Partial<IsmDecoderConfig>) => void;
  onTuneAcarsPreset: (region: Exclude<AcarsRegionPresetId, 'vfo'>) => void;
  onTuneIsmPreset: (freqHz: number) => void;
  onJumpToFreq: (freqHz: number) => void;
  onApplyEu868Preset: (preset: {
    label: string;
    freqHz: number;
    centerFreqHz: number;
    profile: LoraProfileId;
    bandwidthHz: 125_000 | 250_000;
    spreadingFactors: LoraSpreadFactor[];
  }) => void;
  onTuneAdsb1090: () => void;
  onRunLoopback: (kind: 'meshtastic' | 'lorawan' | 'adsb' | 'acars' | 'ism') => void;
  onExportLastBurst: () => void;
  onImportBurstFile: (file: File) => void;
  onToggleConsole: () => void;
}

const ALL_SFS: readonly LoraSpreadFactor[] = [7, 8, 9, 10, 11, 12];

const EU868_PRESETS: readonly {
  label: string;
  freqHz: number;
  centerFreqHz: number;
  profile: LoraProfileId;
  bandwidthHz: 125_000 | 250_000;
  spreadingFactors: LoraSpreadFactor[];
}[] = [
  {
    label: 'Meshtastic UK 869.525',
    freqHz: 869_525_000,
    centerFreqHz: 868_600_000,
    profile: 'meshtastic_eu868',
    bandwidthHz: 250_000,
    spreadingFactors: [11],
  },
  {
    label: 'LoRaWAN 868.1',
    freqHz: 868_100_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 868.3',
    freqHz: 868_300_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
  {
    label: 'LoRaWAN 868.5',
    freqHz: 868_500_000,
    centerFreqHz: 868_300_000,
    profile: 'lorawan_eu868_auto',
    bandwidthHz: 125_000,
    spreadingFactors: [7, 8, 9, 10, 11, 12],
  },
];

export const DecoderPanel: React.FC<DecoderPanelProps> = ({
  activeDecoder,
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  loraConfig,
  adsbConfig,
  acarsConfig,
  ismConfig,
  burstsDetected,
  loraPacketsDecoded,
  adsbFramesDecoded,
  acarsMessagesDecoded,
  ismPacketsDecoded,
  aircraftCount,
  hasLastBurst,
  consoleOpen,
  onSelectDecoder,
  onUpdateLoraConfig,
  onUpdateAdsbConfig,
  onUpdateAcarsConfig,
  onUpdateIsmConfig,
  onTuneAcarsPreset,
  onTuneIsmPreset,
  onJumpToFreq,
  onApplyEu868Preset,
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

      {/* Modular Protocol Selector */}
      <div className="four-col">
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

      {activeDecoder === 'adsb' ? (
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
              title="Modulate and decode synthetic Heathrow DF17 callsign, CPR position, and velocity frames"
            >
              Test ADS-B
            </button>
          </div>

          <p className="monitor-empty">
            Tip: At 1090 MHz, a short vertical dipole (~6.5–7 cm per element) with gain around 38–48
            dB picks up Heathrow &amp; London traffic easily. Open the <strong>Aircraft</strong>{' '}
            tab in the Packet Console for live per-ICAO telemetry.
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
            onClick={() =>
              onTuneAcarsPreset(
                acarsConfig.region === 'vfo' ? 'europe_uk' : acarsConfig.region,
              )
            }
            title="Tunes center to 131.650 MHz at 1.024 MSPS and decodes all active ACARS channels simultaneously"
          >
            Tune{' '}
            {acarsConfig.region === 'vfo'
              ? 'Europe / UK'
              : ACARS_REGION_PRESETS[acarsConfig.region].label}{' '}
            ACARS &amp; Start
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
            {(['europe_uk', 'north_america', 'global'] as const).map((key) => (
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
              title="Synthesize simultaneous 131.725 & 131.525 MHz Heathrow ACARS bursts and decode through the multi-channel scanner"
            >
              Test ACARS
            </button>
          </div>

          <p className="monitor-empty">
            Tip: Around London, <strong>131.725</strong> and <strong>131.525 MHz</strong> carry
            constant Heathrow/Gatwick traffic. All green channels above are decoded simultaneously
            even if audio is paused.
          </p>
        </>
      ) : activeDecoder === 'ism' ? (
        <>
          <div className="card-header">
            <span className="device-meta">ISM OOK Sensors &amp; Remotes (433 / 868 MHz)</span>
            <button
              className={`btn-tiny ${ismConfig.enabled ? 'btn-play' : ''}`}
              onClick={() => onUpdateIsmConfig({ enabled: !ismConfig.enabled })}
            >
              {ismConfig.enabled ? 'Listening' : 'Enable'}
            </button>
          </div>

          <button
            className="btn btn-primary"
            onClick={() => onTuneIsmPreset(433_920_000)}
            title="Tunes VFO to 433.920 MHz (offset from DC spike) at 1.024 MSPS and starts OOK sensor decoding"
          >
            Tune 433.92 MHz &amp; Start ISM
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
            <button className="btn-chip" onClick={() => onTuneIsmPreset(433_920_000)}>
              433.920 MHz (UK/EU)
            </button>
            <button className="btn-chip" onClick={() => onTuneIsmPreset(868_350_000)}>
              868.350 MHz (EU SRD)
            </button>
            <button className="btn-chip" onClick={() => onTuneIsmPreset(315_000_000)}>
              315.000 MHz (US)
            </button>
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
            <span className="device-meta">LoRa CSS (EU868 LoRaWAN / Meshtastic)</span>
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
            <span>EU868 Quick Tune</span>
          </div>
          <div className="preset-row">
            {EU868_PRESETS.map((p) => (
              <button
                key={p.label}
                className="btn-chip"
                onClick={() => onApplyEu868Preset(p)}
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
                <option value="meshtastic_eu868">Meshtastic EU868</option>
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
