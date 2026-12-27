import React from 'react';
import { ToggleSwitch } from './ToggleSwitch';
import { GEO_LEGATO_DEFAULT_FREQ_HZ } from '../../decoders/geo/geoDissector';
import type { GeoDecoderConfig, GeoLiveState, GeoTransmitterState } from '../../decoders/types';

interface GeoPanelProps {
  config: GeoDecoderConfig;
  state: GeoLiveState | null;
  tunedFreqHz: number;
  packetsDecoded: number;
  onUpdateConfig: (partial: Partial<GeoDecoderConfig>) => void;
  onTuneGeoFreq: (freqHz?: number) => void;
  onClearGeo: () => void;
  onRunLoopback: () => void;
}

function formatWatts(w: number): string {
  if (w >= 1000) return `${(w / 1000).toFixed(2)} kW`;
  return `${Math.round(w)} W`;
}

const CALIBRATION_PRESETS = [8, 9.2, 10, 10.4, 12] as const;

const PowerSparkline: React.FC<{ tx: GeoTransmitterState }> = ({ tx }) => {
  const pts = tx.history;
  if (pts.length < 2) return null;

  const w = 260;
  const h = 48;
  const padY = 4;
  const minW = Math.min(...pts.map((p) => p.watts));
  const maxW = Math.max(...pts.map((p) => p.watts), minW + 100);
  const span = Math.max(1, maxW - minW);

  const coords = pts.map((p, idx) => {
    const x = (idx / Math.max(1, pts.length - 1)) * w;
    const y = h - padY - ((p.watts - minW) / span) * (h - padY * 2);
    return { x, y };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${w},${h} L0,${h} Z`;

  return (
    <div className="geo-sparkline-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} className="geo-sparkline" preserveAspectRatio="none">
        <defs>
          <linearGradient id={`geo-grad-${tx.idHex}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.38" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#geo-grad-${tx.idHex})`} />
        <path d={linePath} fill="none" stroke="#34d399" strokeWidth="1.8" strokeLinejoin="round" />
      </svg>
      <div className="geo-spark-axis mono">
        <span>Min {formatWatts(minW)}</span>
        <span>{pts.length} readings</span>
        <span>Peak {formatWatts(maxW)}</span>
      </div>
    </div>
  );
};

export const GeoPanel: React.FC<GeoPanelProps> = ({
  config,
  state,
  tunedFreqHz,
  packetsDecoded,
  onUpdateConfig,
  onTuneGeoFreq,
  onClearGeo,
  onRunLoopback,
}) => {
  const transmitters = state?.transmitters ?? [];
  const primary = transmitters[0] ?? null;
  const totalPackets = state?.packetsDecoded ?? packetsDecoded;

  return (
    <>
      <div className="card-header">
        <span className="device-meta">GEO Legato / Minim+ (868 MHz 2-FSK)</span>
        <div className="header-actions">
          {totalPackets > 0 && (
            <button className="btn-tiny" onClick={onClearGeo} title="Reset GEO energy session">
              Reset
            </button>
          )}
          <ToggleSwitch
            checked={config.enabled}
            onChange={(enabled) => onUpdateConfig({ enabled })}
            onLabel="Listening"
            offLabel="Off"
            ariaLabel="Enable GEO Legato decoder"
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        onClick={() => onTuneGeoFreq(GEO_LEGATO_DEFAULT_FREQ_HZ)}
        title="Tune 240 kHz wideband 2-FSK tap to 868.300 MHz (offset clear of DC spike) and enable GEO Legato decoding"
      >
        {config.enabled
          ? `Monitoring ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`
          : 'Tune 868.30 MHz & Start GEO'}
      </button>

      {/* Primary Live Energy Dashboard Card */}
      <div className={`tetra-cell-box ${primary ? 'is-locked' : ''}`}>
        <div className="tetra-cell-head">
          <span className={`tetra-lock-badge ${primary ? 'locked' : ''}`}>
            {primary
              ? 'CRC-16 LOCK'
              : config.enabled
                ? 'LISTENING'
                : 'STANDBY'}
          </span>
          <span className="tetra-enc-badge clear mono">
            {primary ? `ID ${primary.idHex}` : '0x7BB9 · 38.4k'}
          </span>
        </div>

        {primary ? (
          <>
            <div className="geo-power-hero">
              <div className="geo-power-main mono">
                {formatWatts(primary.watts)}
                {primary.watts >= 1000 && (
                  <span className="geo-power-sub"> ({primary.watts} W)</span>
                )}
              </div>
              <div className="geo-power-raw mono" title="Raw 12-bit power count before W/unit multiplier">
                raw {primary.rawPowerUnits} · +{primary.snrDb.toFixed(1)} dB
              </div>
            </div>

            <PowerSparkline tx={primary} />

            <div className="tetra-metrics-strip mono">
              <div className="tetra-metric">
                <span>SESSION</span>
                <strong className="tetra-snr-val">+{primary.sessionDeltaWh.toFixed(0)} Wh</strong>
              </div>
              <div className="tetra-metric">
                <span>CUMULATIVE</span>
                <strong>{primary.cumulativeKwh.toFixed(3)} kWh</strong>
              </div>
              <div className="tetra-metric">
                <span>PACKETS</span>
                <strong>{primary.packetsDecoded}</strong>
              </div>
            </div>

            <div className="tetra-kv-list mono">
              <div className="tetra-kv-row">
                <span>Peak / Min</span>
                <strong>
                  {formatWatts(primary.peakWatts)} / {formatWatts(primary.minWatts)}
                </strong>
              </div>
              <div className="tetra-kv-row">
                <span>Energy Rate Check</span>
                <strong>
                  {primary.impliedWattsFromEnergy !== null
                    ? `~${formatWatts(primary.impliedWattsFromEnergy)}`
                    : 'Waiting ΔWh…'}
                </strong>
              </div>
              <div className="tetra-kv-row">
                <span>Status / Raw Hex</span>
                <strong>
                  0x{primary.statusNibble.toString(16).toUpperCase()} · {primary.lastHex.slice(12)}
                </strong>
              </div>
            </div>
          </>
        ) : (
          <div className="tetra-metrics-strip mono">
            <div className="tetra-metric">
              <span>DECODED</span>
              <strong className="tetra-snr-val">{totalPackets}</strong>
            </div>
            <div className="tetra-metric">
              <span>BAUD / DEV</span>
              <strong>38.3k · ±85k</strong>
            </div>
            <div className="tetra-metric">
              <span>CRC</span>
              <strong>0x8005</strong>
            </div>
          </div>
        )}
      </div>

      {/* Live Calibration Adjuster (1:1 alignment against the user's Geo IHD display) */}
      <div className="slider-field">
        <div className="field-label-row">
          <span>Power Scale (W / raw unit)</span>
          <span className="mono">{config.wattsPerUnit.toFixed(1)} W</span>
        </div>
        <input
          type="range"
          min={1}
          max={25}
          step={0.1}
          value={config.wattsPerUnit}
          onChange={(e) => onUpdateConfig({ wattsPerUnit: Number(e.target.value) })}
        />
        <div className="preset-row">
          {CALIBRATION_PRESETS.map((v) => (
            <button
              key={v}
              className={`btn-chip mono ${Math.abs(config.wattsPerUnit - v) < 0.05 ? 'active' : ''}`}
              onClick={() => onUpdateConfig({ wattsPerUnit: v })}
              title={`Set calibration scale to ${v} Watts per raw unit`}
            >
              {v} W
            </button>
          ))}
        </div>
      </div>

      {/* Additional Transmitters (if multiple Geo clamps/sensors are in range) */}
      {transmitters.length > 1 && (
        <div className="tetra-section-box">
          <div className="field-label-row">
            <span>All Transmitters ({transmitters.length})</span>
            <span className="device-meta">868 MHz Legato</span>
          </div>
          <div className="tetra-entity-list mono">
            {transmitters.map((tx) => (
              <div key={tx.idHex} className="tetra-entity-row">
                <span className="tetra-ssi">ID {tx.idHex}</span>
                <span className="tetra-entity-desc">
                  {formatWatts(tx.watts)} · {tx.cumulativeKwh.toFixed(2)} kWh
                </span>
                <span className="tetra-entity-hits">×{tx.packetsDecoded}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="toggle-row">
        <span className="device-meta">Sync 0x7BB9 · CRC-16/BUYPASS</span>
        <button
          className="btn-tiny"
          onClick={onRunLoopback}
          title="Synthesize baseline + kettle 868.3 MHz GEO Legato 2-FSK bursts and decode end-to-end"
        >
          Loopback
        </button>
      </div>

      <p className="monitor-empty">
        Decodes GEO <strong>Legato / Minim+</strong> 868.3 MHz 2-FSK clamp telemetry (~2.85 s
        cadence). Compare live Watts against your display and tweak <strong>W / raw unit</strong>{' '}
        above if needed.
      </p>
    </>
  );
};
