import React, { useRef } from 'react';
import type { ActiveDecoderId } from '../../decoders/types';
import type { SignalDetectiveReport } from '../../dsp/signalDetective';
import { ErrorStrip } from './ErrorStrip';

interface SignalDetectivePanelProps {
  isConnected: boolean;
  tunedFreqHz: number;
  capturing: boolean;
  captureElapsedSec: number;
  captureTargetSec: number;
  analyzing: boolean;
  report: SignalDetectiveReport | null;
  error: string | null;
  onStartLiveCapture: () => void;
  onAnalyzeWavFile: (file: File) => void;
  onOpenDecoder: (decoderId: ActiveDecoderId) => void;
  onClearReport: () => void;
}

const DECODER_LABELS: Record<ActiveDecoderId, string> = {
  dab: 'DAB',
  adsb: 'ADS-B',
  acars: 'ACARS',
  vdl2: 'VDL2',
  aprs: 'APRS',
  tpms: 'TPMS',
  geo: 'GEO Energy',
  dmr: 'DMR',
  tetra: 'TETRA',
  mpt1327: 'MPT-1327',
  pager: 'Pager (POCSAG/FLEX)',
  sstv: 'SSTV',
  lrpt: 'Meteor LRPT',
  ism: 'ISM OOK',
  lora: 'LoRa',
  gsm: '2G GSM',
  lte: '4G LTE / NB-IoT',
};

const VERDICT_BADGE: Record<SignalDetectiveReport['verdictKind'], string> = {
  confirmed: 'CONFIRMED',
  likely: 'LIKELY ID',
  rfi: 'LOCAL RFI',
  noise: 'NO SIGNAL',
  unknown: 'UNIDENTIFIED',
};

function renderSparklinePath(values: readonly number[], w: number, h: number): string {
  if (values.length === 0) return '';
  return values
    .map((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * w;
      const y = h - Math.max(0, Math.min(1, v)) * (h - 3) - 1.5;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export const SignalDetectivePanel: React.FC<SignalDetectivePanelProps> = ({
  isConnected,
  tunedFreqHz,
  capturing,
  captureElapsedSec,
  captureTargetSec,
  analyzing,
  report,
  error,
  onStartLiveCapture,
  onAnalyzeWavFile,
  onOpenDecoder,
  onClearReport,
}) => {
  const wavInputRef = useRef<HTMLInputElement | null>(null);
  const progressPct = capturing
    ? Math.min(100, Math.round((captureElapsedSec / Math.max(0.1, captureTargetSec)) * 100))
    : 0;

  return (
    <section className="control-card">
      <div className="card-header">
        <h3>Signal Detective</h3>
        <div className="header-actions">
          {report && (
            <button className="btn-tiny" onClick={onClearReport}>
              Clear
            </button>
          )}
          <button
            className="btn-tiny"
            disabled={capturing || analyzing}
            onClick={() => wavInputRef.current?.click()}
            title="Analyze a saved 16-bit stereo I/Q WAV recording offline"
          >
            Open WAV
          </button>
          <input
            ref={wavInputRef}
            type="file"
            accept=".wav,audio/wav"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onAnalyzeWavFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <button
        className="btn btn-primary"
        disabled={!isConnected || capturing || analyzing}
        onClick={onStartLiveCapture}
        title="Captures 2.5 seconds of 256 kHz baseband IQ around your VFO and runs RF forensics + live sync probes"
      >
        {capturing
          ? `Capturing IQ (${captureElapsedSec.toFixed(1)} / ${captureTargetSec.toFixed(1)} s)…`
          : analyzing
            ? 'Analyzing RF Fingerprint…'
            : `Identify Signal at ${(tunedFreqHz / 1_000_000).toFixed(3)} MHz`}
      </button>

      {capturing && (
        <div className="sstv-progress-track">
          <div className="sstv-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      )}

      <ErrorStrip message={error} />

      {report ? (
        <div className="detective-report">
          {/* Primary Verdict Card */}
          <div className={`detective-verdict kind-${report.verdictKind}`}>
            <div className="detective-verdict-top">
              <span className={`detective-badge kind-${report.verdictKind}`}>
                {VERDICT_BADGE[report.verdictKind]}
              </span>
              <span className="mono detective-conf">{report.confidencePct}%</span>
            </div>
            <div className="detective-title">{report.title}</div>
            <p className="detective-desc">{report.explanation}</p>

            {report.recommendedDecoder && (
              <button
                className="btn-tiny btn-play detective-open-btn"
                onClick={() => onOpenDecoder(report.recommendedDecoder!)}
              >
                Open in {DECODER_LABELS[report.recommendedDecoder]} Decoder →
              </button>
            )}
          </div>

          {/* Live Decoded Probe Highlights */}
          {report.probeHighlights.length > 0 && (
            <div className="detective-probes">
              <div className="field-label-row">
                <span>Live Sync Probe Hits</span>
              </div>
              {report.probeHighlights.map((line, idx) => (
                <div key={idx} className="detective-probe-row mono">
                  {line}
                </div>
              ))}
            </div>
          )}

          {/* Mini RF Diagnostic Charts */}
          <div className="detective-charts">
            <div className="detective-chart-card">
              <div className="detective-chart-label">
                <span>Spectrum (±32 kHz)</span>
                <span className="mono">
                  {(report.bw10DbHz / 1000).toFixed(1)} kHz
                </span>
              </div>
              <svg viewBox="0 0 120 34" className="detective-svg" preserveAspectRatio="none">
                <path
                  d={renderSparklinePath(report.spectrumProfile, 120, 34)}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                />
              </svg>
            </div>

            <div className="detective-chart-card">
              <div className="detective-chart-label">
                <span>Envelope ({report.durationSec}s)</span>
                <span className="mono">
                  {report.envelopeMode === 'pulsed'
                    ? `${report.burstCount} bursts`
                    : 'Continuous'}
                </span>
              </div>
              <svg viewBox="0 0 120 34" className="detective-svg" preserveAspectRatio="none">
                <path
                  d={renderSparklinePath(report.envelopeTimeline, 120, 34)}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="1.4"
                />
              </svg>
            </div>

            <div className="detective-chart-card">
              <div className="detective-chart-label">
                <span>FM Deviation (±6 kHz)</span>
                <span className="mono">σ {report.fmStdHz} Hz</span>
              </div>
              <svg viewBox="0 0 120 30" className="detective-svg" preserveAspectRatio="none">
                {report.fmHistogram.map((v, idx) => {
                  const bw = 120 / report.fmHistogram.length;
                  const bh = Math.max(1, v * 28);
                  return (
                    <rect
                      key={idx}
                      x={idx * bw + 0.5}
                      y={30 - bh}
                      width={Math.max(1, bw - 1)}
                      height={bh}
                      fill="rgba(251, 191, 36, 0.8)"
                    />
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Detailed RF Fingerprint Table */}
          <div className="detective-kv-list mono">
            <div className="detective-kv">
              <span>Exact Peak</span>
              <strong>{(report.exactPeakFreqHz / 1_000_000).toFixed(6)} MHz</strong>
            </div>
            <div className="detective-kv">
              <span>Peak SNR</span>
              <strong>+{report.peakSnrDb.toFixed(1)} dB</strong>
            </div>
            <div className="detective-kv">
              <span>BW (-6 / -10 / -20 dB)</span>
              <strong>
                {(report.bw6DbHz / 1000).toFixed(1)} / {(report.bw10DbHz / 1000).toFixed(1)} /{' '}
                {(report.bw20DbHz / 1000).toFixed(1)} kHz
              </strong>
            </div>
            <div className="detective-kv">
              <span>Envelope</span>
              <strong>
                {report.envelopeCv < 0.19 ? 'Const (FM/FSK)' : 'Var (AM/PSK/QAM)'} · CV{' '}
                {report.envelopeCv}
              </strong>
            </div>
            <div className="detective-kv">
              <span>CW Coherence</span>
              <strong>{(report.carrierCoherence * 100).toFixed(0)}%</strong>
            </div>
            {report.dominantSymbolRateHz !== null && (
              <div className="detective-kv">
                <span>Symbol / Tone Rate</span>
                <strong className="accent-text">{report.dominantSymbolRateHz} Hz</strong>
              </div>
            )}
            {report.avgBurstMs !== null && (
              <div className="detective-kv">
                <span>Burst / Repeat</span>
                <strong>
                  ~{report.avgBurstMs} ms
                  {report.repeatPeriodMs !== null ? ` / ${report.repeatPeriodMs} ms` : ''}
                </strong>
              </div>
            )}
            {report.harmonicMatch && (
              <div className="detective-kv">
                <span>Oscillator Match</span>
                <strong className="detective-rfi-text">
                  {report.harmonicMatch.label} ({report.harmonicMatch.ppm} ppm)
                </strong>
              </div>
            )}
            {report.bandContext && (
              <div className="detective-band-line">{report.bandContext}</div>
            )}
          </div>
        </div>
      ) : (
        <p className="monitor-empty">
          Tune your VFO onto any unknown signal and click <strong>Identify Signal</strong> (or load
          any saved <code>websdr-iq-*.wav</code> file) to measure bandwidth, symbol rate, carrier
          coherence, oscillator RFI harmonics, and probe DMR / POCSAG / FLEX / ISM sync words
          automatically.
        </p>
      )}
    </section>
  );
};
