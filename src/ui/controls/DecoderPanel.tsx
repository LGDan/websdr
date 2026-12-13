import React, { useRef } from 'react';
import type {
  LoraDecoderConfig,
  LoraProfileId,
  LoraSpreadFactor,
} from '../../decoders/types';

interface DecoderPanelProps {
  config: LoraDecoderConfig;
  burstsDetected: number;
  packetsDecoded: number;
  hasLastBurst: boolean;
  consoleOpen: boolean;
  onUpdateConfig: (partial: Partial<LoraDecoderConfig>) => void;
  onApplyEu868Preset: (preset: {
    label: string;
    freqHz: number;
    centerFreqHz: number;
    profile: LoraProfileId;
    bandwidthHz: 125_000 | 250_000;
    spreadingFactors: LoraSpreadFactor[];
  }) => void;
  onRunLoopback: (kind: 'meshtastic' | 'lorawan') => void;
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
  config,
  burstsDetected,
  packetsDecoded,
  hasLastBurst,
  consoleOpen,
  onUpdateConfig,
  onApplyEu868Preset,
  onRunLoopback,
  onExportLastBurst,
  onImportBurstFile,
  onToggleConsole,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleProfileChange = (profile: LoraProfileId) => {
    if (profile === 'meshtastic_eu868') {
      onUpdateConfig({
        profile,
        bandwidthHz: 250_000,
        spreadingFactors: [11],
      });
    } else if (profile === 'lorawan_eu868_auto') {
      onUpdateConfig({
        profile,
        bandwidthHz: 125_000,
        spreadingFactors: [7, 8, 9, 10, 11, 12],
      });
    } else {
      onUpdateConfig({ profile });
    }
  };

  const toggleSf = (sf: LoraSpreadFactor) => {
    const exists = config.spreadingFactors.includes(sf);
    let next: LoraSpreadFactor[];
    if (exists) {
      if (config.spreadingFactors.length <= 1) return; // keep at least 1 SF
      next = config.spreadingFactors.filter((s) => s !== sf);
    } else {
      next = [...config.spreadingFactors, sf].sort((a, b) => a - b);
    }
    onUpdateConfig({ profile: 'custom', spreadingFactors: next });
  };

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>LoRa 868 MHz Decoder</h3>
        <div className="header-actions">
          <button
            className={`btn-tiny ${config.enabled ? 'btn-play' : ''}`}
            onClick={() => onUpdateConfig({ enabled: !config.enabled })}
          >
            {config.enabled ? 'Listening' : 'Enable'}
          </button>
          <button className="btn-tiny" onClick={onToggleConsole}>
            {consoleOpen ? 'Hide Log' : 'Show Log'}
          </button>
        </div>
      </div>

      <div className="kv-row">
        <span>Bursts / Decoded</span>
        <span className="mono">
          {burstsDetected} bursts · <strong className="accent-text">{packetsDecoded} pkts</strong>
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
            value={config.profile}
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
            value={config.bandwidthHz}
            onChange={(e) =>
              onUpdateConfig({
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
          {config.spreadingFactors.map((s) => `SF${s}`).join(', ')}
        </span>
      </div>
      <div className="sf-grid">
        {ALL_SFS.map((sf) => (
          <button
            key={sf}
            className={`mode-btn ${config.spreadingFactors.includes(sf) ? 'active' : ''}`}
            onClick={() => toggleSf(sf)}
          >
            {sf}
          </button>
        ))}
      </div>

      <div className="slider-field">
        <div className="field-label-row">
          <span>Burst Trigger SNR</span>
          <span className="mono">+{config.burstThresholdDb} dB</span>
        </div>
        <input
          type="range"
          min={4}
          max={18}
          step={1}
          value={config.burstThresholdDb}
          onChange={(e) => onUpdateConfig({ burstThresholdDb: Number(e.target.value) })}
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

      <p className="monitor-empty">
        Tip: Tune VFO onto an 868 MHz LoRa channel (short ~8.5 cm dipole works best at 868 MHz).
        You can stop audio playback while keeping the decoder running.
      </p>
    </section>
  );
};
