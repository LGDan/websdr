import React, { useEffect, useMemo, useState } from 'react';
import {
  BUILTIN_EXTRACTOR_RULES,
  EXTRACTOR_CATEGORIES,
  buildHighlightSegments,
  extractPacketMatches,
  type ExtractedMatch,
  type ExtractorCategory,
} from '../../decoders/packetExtractors';
import type {
  AdsbAircraftState,
  BurstDiagnostic,
  DecodedPacket,
} from '../../decoders/types';

export type PacketConsoleVariant = 'docked' | 'full';

const EXTRACTOR_PREFS_KEY = 'websdr.packetExtractors.v1';

function loadExtractorPrefs(): Record<string, boolean> {
  const defaults: Record<string, boolean> = {};
  for (const rule of BUILTIN_EXTRACTOR_RULES) {
    defaults[rule.id] = rule.defaultEnabled;
  }
  try {
    const raw = localStorage.getItem(EXTRACTOR_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const rule of BUILTIN_EXTRACTOR_RULES) {
      if (typeof parsed[rule.id] === 'boolean') {
        defaults[rule.id] = parsed[rule.id] as boolean;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return defaults;
}

interface PacketConsoleProps {
  variant?: PacketConsoleVariant;
  packets: readonly DecodedPacket[];
  aircraft: readonly AdsbAircraftState[];
  burstLogs: readonly BurstDiagnostic[];
  burstsDetected: number;
  loraEnabled: boolean;
  adsbEnabled: boolean;
  acarsEnabled: boolean;
  vdl2Enabled: boolean;
  aprsEnabled: boolean;
  tpmsEnabled: boolean;
  geoEnabled?: boolean;
  ismEnabled: boolean;
  dmrEnabled: boolean;
  tetraEnabled: boolean;
  mpt1327Enabled: boolean;
  pagerEnabled: boolean;
  sstvEnabled: boolean;
  lrptEnabled: boolean;
  onClearPackets: () => void;
  onExportBurst: (burstId: string) => void;
  hasSavedBurst: (burstId: string) => boolean;
  onClose?: () => void;
  onExpandFull?: () => void;
  onDockBottom?: () => void;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

function formatProtocolLabel(protocol: string): string {
  return protocol === 'adsb' ? 'ADS-B' : protocol.toUpperCase();
}

function buildPacketSearchCorpus(pkt: DecodedPacket): string {
  const detailParts: string[] = [];
  for (const [k, v] of Object.entries(pkt.details)) {
    if (v !== null && v !== undefined) {
      detailParts.push(`${k}:${String(v)}`);
    }
  }
  return `${pkt.protocol} ${pkt.sourceLabel} ${pkt.summary} ${pkt.payloadHex} ${detailParts.join(' ')}`;
}

export const PacketConsole: React.FC<PacketConsoleProps> = ({
  variant = 'docked',
  packets,
  aircraft,
  burstLogs,
  burstsDetected,
  loraEnabled,
  adsbEnabled,
  acarsEnabled,
  vdl2Enabled,
  aprsEnabled,
  tpmsEnabled,
  geoEnabled = false,
  ismEnabled,
  dmrEnabled,
  tetraEnabled,
  mpt1327Enabled,
  pagerEnabled,
  sstvEnabled,
  lrptEnabled,
  onClearPackets,
  onExportBurst,
  hasSavedBurst,
  onClose,
  onExpandFull,
  onDockBottom,
}) => {
  const isFull = variant === 'full';
  const [view, setView] = useState<'packets' | 'extracted' | 'aircraft' | 'bursts'>('packets');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [useRegex, setUseRegex] = useState<boolean>(false);
  const [matchesOnly, setMatchesOnly] = useState<boolean>(false);
  const [enabledRules, setEnabledRules] = useState<Record<string, boolean>>(() =>
    loadExtractorPrefs(),
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(EXTRACTOR_PREFS_KEY, JSON.stringify(enabledRules));
    } catch {
      // Ignore storage quota errors
    }
  }, [enabledRules]);

  const activeRules = useMemo(
    () => BUILTIN_EXTRACTOR_RULES.filter((r) => enabledRules[r.id] !== false),
    [enabledRules],
  );

  const { matchesByPacketId, categoryCounts, extractedFeed } = useMemo(() => {
    const map = new Map<string, ExtractedMatch[]>();
    const counts: Record<ExtractorCategory, number> = {
      date: 0,
      time: 0,
      coordinate: 0,
      postal: 0,
    };
    const feed: Array<{ packet: DecodedPacket; match: ExtractedMatch }> = [];

    for (const pkt of packets) {
      const matches = extractPacketMatches(pkt, activeRules);
      if (matches.length > 0) {
        map.set(pkt.id, matches);
        for (const m of matches) {
          counts[m.category] += 1;
          feed.push({ packet: pkt, match: m });
        }
      }
    }
    return { matchesByPacketId: map, categoryCounts: counts, extractedFeed: feed };
  }, [packets, activeRules]);

  const isCategoryEnabled = (cat: ExtractorCategory): boolean =>
    BUILTIN_EXTRACTOR_RULES.some((r) => r.category === cat && enabledRules[r.id] !== false);

  const toggleCategory = (cat: ExtractorCategory) => {
    const currentlyOn = isCategoryEnabled(cat);
    setEnabledRules((prev) => {
      const next = { ...prev };
      for (const r of BUILTIN_EXTRACTOR_RULES) {
        if (r.category === cat) next[r.id] = !currentlyOn;
      }
      return next;
    });
  };

  const toggleSingleRule = (ruleId: string) => {
    setEnabledRules((prev) => ({ ...prev, [ruleId]: prev[ruleId] === false }));
  };

  // Protocol breakdown counts for quick filter chips in full workbench mode
  const protocolCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pkt of packets) {
      counts.set(pkt.protocol, (counts.get(pkt.protocol) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [packets]);

  const { filteredPackets, regexError } = useMemo(() => {
    if (!isFull) return { filteredPackets: packets, regexError: null as string | null };

    const q = searchQuery.trim();
    let compiledRegex: RegExp | null = null;
    if (q.length > 0 && useRegex) {
      try {
        compiledRegex = new RegExp(q, 'i');
      } catch (err) {
        return {
          filteredPackets: packets.filter((p) => {
            if (protocolFilter !== 'all' && p.protocol !== protocolFilter) return false;
            if (matchesOnly && !matchesByPacketId.has(p.id)) return false;
            return true;
          }),
          regexError: err instanceof Error ? err.message : 'Invalid regex',
        };
      }
    }

    const qLower = q.toLowerCase();
    const out = packets.filter((pkt) => {
      if (protocolFilter !== 'all' && pkt.protocol !== protocolFilter) return false;
      if (matchesOnly && !matchesByPacketId.has(pkt.id)) return false;
      if (q.length === 0) return true;
      const corpus = buildPacketSearchCorpus(pkt);
      return compiledRegex ? compiledRegex.test(corpus) : corpus.toLowerCase().includes(qLower);
    });
    return { filteredPackets: out, regexError: null as string | null };
  }, [isFull, packets, protocolFilter, searchQuery, useRegex, matchesOnly, matchesByPacketId]);

  const selectedPacket = selectedId
    ? packets.find((p) => p.id === selectedId) ?? null
    : null;

  const handleCopy = (label: string, text: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(label);
      window.setTimeout(() => setCopiedKey((curr) => (curr === label ? null : curr)), 1200);
    });
  };

  const handleExportPacketsJson = () => {
    const payload = filteredPackets.map((p) => ({
      id: p.id,
      timestamp: new Date(p.timestampMs).toISOString(),
      protocol: p.protocol,
      freqHz: p.freqHz,
      snrDb: p.snrDb,
      cfoHz: p.cfoHz,
      crcValid: p.crcValid,
      source: p.sourceLabel,
      summary: p.summary,
      details: p.details,
      payloadHex: p.payloadHex,
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-packets-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const latestSavedBurst = burstLogs.find((b) => hasSavedBurst(b.burstId));
  const activeLabels: string[] = [];
  if (adsbEnabled) activeLabels.push('ADS-B');
  if (acarsEnabled) activeLabels.push('ACARS');
  if (vdl2Enabled) activeLabels.push('VDL2');
  if (aprsEnabled) activeLabels.push('APRS');
  if (tpmsEnabled) activeLabels.push('TPMS');
  if (geoEnabled) activeLabels.push('GEO');
  if (dmrEnabled) activeLabels.push('DMR');
  if (tetraEnabled) activeLabels.push('TETRA');
  if (mpt1327Enabled) activeLabels.push('MPT1327');
  if (pagerEnabled) activeLabels.push('PAGER');
  if (sstvEnabled) activeLabels.push('SSTV');
  if (lrptEnabled) activeLabels.push('METEOR');
  if (ismEnabled) activeLabels.push('ISM');
  if (loraEnabled) activeLabels.push('LORA');
  const statusBadge = activeLabels.length > 0 ? `${activeLabels.join(' + ')} LIVE` : 'STANDBY';
  const anyActive = activeLabels.length > 0;

  const renderHighlightedText = (text: string, sourceField: string): React.ReactNode => {
    if (activeRules.length === 0 || !text) return text;
    const segments = buildHighlightSegments(text, sourceField, activeRules);
    if (segments.length === 1 && !segments[0].match) return text;
    return segments.map((seg, idx) =>
      seg.match ? (
        <mark
          key={`${idx}-${seg.match.start}`}
          className={`pkt-hl pkt-hl-${seg.match.category}`}
          title={
            seg.match.normalized
              ? `${seg.match.ruleName} → ${seg.match.normalized}`
              : seg.match.ruleName
          }
        >
          {seg.text}
        </mark>
      ) : (
        <React.Fragment key={idx}>{seg.text}</React.Fragment>
      ),
    );
  };

  const renderInspector = (pkt: DecodedPacket) => {
    const messageText =
      typeof pkt.details['Message Text'] === 'string' && pkt.details['Message Text'].length > 0
        ? pkt.details['Message Text']
        : null;
    const extracted = matchesByPacketId.get(pkt.id) ?? [];

    return (
      <div className="packet-inspector">
        <div className="inspector-top">
          <span className="mono">
            {pkt.protocol === 'adsb'
              ? `Mode S DF${pkt.syncWord} · ${pkt.payloadBytes.length} bytes`
              : pkt.protocol === 'acars'
                ? `ACARS VHF ${(pkt.freqHz / 1_000_000).toFixed(3)} MHz · ${pkt.payloadBytes.length} bytes`
                : pkt.protocol === 'ism'
                  ? `ISM OOK ${(pkt.freqHz / 1_000_000).toFixed(3)} MHz · ${pkt.payloadBytes.length} bytes`
                  : pkt.protocol === 'pocsag' || pkt.protocol === 'flex'
                    ? `${pkt.protocol.toUpperCase()} ${(pkt.freqHz / 1_000_000).toFixed(4)} MHz · CFO ${pkt.cfoHz >= 0 ? '+' : ''}${pkt.cfoHz} Hz · ${pkt.payloadBytes.length} bytes`
                    : pkt.protocol === 'dmr'
                      ? `DMR ${(pkt.freqHz / 1_000_000).toFixed(4)} MHz · CFO ${pkt.cfoHz >= 0 ? '+' : ''}${pkt.cfoHz} Hz · ${pkt.payloadBytes.length} bytes`
                      : `CFO: ${pkt.cfoHz >= 0 ? '+' : ''}${pkt.cfoHz} Hz · Sync: 0x${pkt.syncWord.toString(16).padStart(2, '0').toUpperCase()} · ${pkt.payloadBytes.length} bytes`}
          </span>
          <div className="inspector-actions">
            {messageText && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => handleCopy('text', messageText)}
              >
                {copiedKey === 'text' ? 'Copied' : 'Copy Text'}
              </button>
            )}
            <button
              type="button"
              className="btn-tiny"
              onClick={() => handleCopy('hex', pkt.payloadHex)}
            >
              {copiedKey === 'hex' ? 'Copied' : 'Copy Hex'}
            </button>
            {pkt.burstId && hasSavedBurst(pkt.burstId) && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => onExportBurst(pkt.burstId!)}
              >
                Save Burst JSON
              </button>
            )}
          </div>
        </div>
        {extracted.length > 0 && (
          <div className="inspector-extracted">
            <span className="inspector-extracted-label">Extracted</span>
            <div className="inspector-extracted-chips">
              {extracted.map((m, idx) => {
                const copyVal = m.normalized ?? m.value;
                const key = `ext-${idx}-${m.value}`;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`extracted-pill cat-${m.category}`}
                    title={`${m.ruleName} (${m.sourceField}) · Click to copy`}
                    onClick={() => handleCopy(key, copyVal)}
                  >
                    <span className="extracted-pill-cat">
                      {m.category === 'coordinate'
                        ? 'COORD'
                        : m.category === 'postal'
                          ? 'POSTAL'
                          : m.category === 'date'
                            ? 'DATE'
                            : 'TIME'}
                    </span>
                    <span className="mono">{copiedKey === key ? 'Copied' : m.value}</span>
                    {m.normalized && copiedKey !== key && (
                      <span className="extracted-pill-norm mono">→ {m.normalized}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="inspector-kv-grid">
          {Object.entries(pkt.details)
            .filter(([k]) => k !== 'Message Text')
            .map(([k, v]) => (
              <div key={k} className="inspector-kv">
                <span>{k}</span>
                <strong className="mono">
                  {v === null
                    ? '—'
                    : typeof v === 'string'
                      ? renderHighlightedText(v, k)
                      : String(v)}
                </strong>
              </div>
            ))}
        </div>
        {messageText && (
          <pre className="inspector-message-box">
            {renderHighlightedText(messageText, 'Message Text')}
          </pre>
        )}
        <div className="inspector-hex mono">{pkt.payloadHex}</div>
      </div>
    );
  };

  return (
    <section className={`packet-console ${isFull ? 'is-full' : 'is-docked'}`}>
      <div className="packet-console-header">
        <div className="packet-console-title">
          <strong>Packet Console</strong>
          <span className={`badge ${anyActive ? 'badge-live' : 'badge-scan'}`}>
            {statusBadge}
          </span>
          <div className="console-subtabs">
            <button
              type="button"
              className={`btn-tiny ${view === 'packets' ? 'btn-play' : ''}`}
              onClick={() => setView('packets')}
            >
              Packets ({isFull && filteredPackets.length !== packets.length ? `${filteredPackets.length}/${packets.length}` : packets.length})
            </button>
            <button
              type="button"
              className={`btn-tiny ${view === 'extracted' ? 'btn-play' : ''}`}
              onClick={() => setView('extracted')}
              title="View regex-extracted dates, times, coordinates, and postcodes/ZIPs across all packets"
            >
              Extracted ({extractedFeed.length})
            </button>
            <button
              type="button"
              className={`btn-tiny ${view === 'aircraft' ? 'btn-play' : ''}`}
              onClick={() => setView('aircraft')}
            >
              Aircraft ({aircraft.length})
            </button>
            <button
              type="button"
              className={`btn-tiny ${view === 'bursts' ? 'btn-play' : ''}`}
              onClick={() => setView('bursts')}
            >
              LoRa Bursts ({burstsDetected})
            </button>
          </div>
        </div>
        <div className="header-actions">
          {isFull && view === 'packets' && filteredPackets.length > 0 && (
            <button
              type="button"
              className="btn-tiny"
              onClick={handleExportPacketsJson}
              title="Export currently filtered packets as JSON"
            >
              Export JSON
            </button>
          )}
          {latestSavedBurst && view === 'bursts' && (
            <button
              type="button"
              className="btn-tiny btn-warn"
              onClick={() => onExportBurst(latestSavedBurst.burstId)}
              title="Download the most recent captured LoRa IQ burst as JSON"
            >
              Save Last Burst JSON
            </button>
          )}
          {(packets.length > 0 || burstLogs.length > 0 || aircraft.length > 0) && (
            <button type="button" className="btn-tiny" onClick={onClearPackets}>
              Clear
            </button>
          )}
          {!isFull && onExpandFull && (
            <button
              type="button"
              className="btn-tiny"
              onClick={onExpandFull}
              title="Open full-screen Packet Console view"
            >
              Expand ⤢
            </button>
          )}
          {isFull && onDockBottom && (
            <button
              type="button"
              className="btn-tiny"
              onClick={onDockBottom}
              title="Return to Spectrum view with Packet Console docked at bottom"
            >
              Dock Bottom
            </button>
          )}
          {!isFull && onClose && (
            <button type="button" className="btn-tiny" onClick={onClose}>
              Collapse
            </button>
          )}
        </div>
      </div>

      {isFull && view === 'packets' && (
        <div className="packet-toolbar">
          <div className="packet-filter-chips" role="group" aria-label="Filter by protocol">
            <button
              type="button"
              className={`btn-chip ${protocolFilter === 'all' ? 'active' : ''}`}
              onClick={() => setProtocolFilter('all')}
            >
              All ({packets.length})
            </button>
            {protocolCounts.map(([proto, count]) => (
              <button
                key={proto}
                type="button"
                className={`btn-chip ${protocolFilter === proto ? 'active' : ''}`}
                onClick={() => setProtocolFilter((cur) => (cur === proto ? 'all' : proto))}
              >
                {formatProtocolLabel(proto)} ({count})
              </button>
            ))}
          </div>

          <div className="packet-extractor-chips" role="group" aria-label="Highlight extractors">
            {EXTRACTOR_CATEGORIES.map((cat) => {
              const on = isCategoryEnabled(cat.id);
              const count = categoryCounts[cat.id];
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`btn-chip extractor-chip cat-${cat.id} ${on ? 'active' : ''}`}
                  onClick={() => toggleCategory(cat.id)}
                  title={`${cat.label}: ${cat.description}`}
                  aria-pressed={on}
                >
                  {cat.label}
                  {count > 0 ? ` (${count})` : ''}
                </button>
              );
            })}
            <button
              type="button"
              className={`btn-chip ${matchesOnly ? 'active' : ''}`}
              onClick={() => setMatchesOnly((m) => !m)}
              title="Show only packets containing at least one extracted match"
              aria-pressed={matchesOnly}
            >
              Matches Only
            </button>
          </div>

          <div className="packet-search-group">
            <input
              type="text"
              className={`packet-search-input ${regexError ? 'invalid' : ''}`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                useRegex
                  ? 'Regex filter (e.g. FLIGHT|FL\\d{3}|0x[0-9A-F]+)…'
                  : 'Filter packets by text, source, field, or hex…'
              }
              aria-label="Filter decoded packets"
              title={regexError ?? 'Search decoded packets'}
            />
            <button
              type="button"
              className={`btn-tiny mono ${useRegex ? 'btn-play' : ''}`}
              onClick={() => setUseRegex((r) => !r)}
              title="Toggle Regular Expression matching"
              aria-pressed={useRegex}
            >
              .*
            </button>
            {searchQuery.length > 0 && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => setSearchQuery('')}
                aria-label="Clear filter"
              >
                ×
              </button>
            )}
            {regexError && (
              <span className="packet-regex-err" title={regexError}>
                Invalid regex
              </span>
            )}
          </div>
        </div>
      )}

      <div className={`packet-console-body ${isFull && view === 'packets' ? 'is-workbench' : ''}`}>
        {view === 'packets' && (
          <div className={isFull ? 'packet-workbench' : 'packet-docked-stack'}>
            <div className={isFull ? 'packet-stream-pane' : ''}>
              {packets.length === 0 ? (
                <div className="packet-empty">
                  No decoded packets yet. Tune to <strong>1090 MHz (ADS-B)</strong>,{' '}
                  <strong>131 MHz (ACARS)</strong>, <strong>DMR</strong>,{' '}
                  <strong>POCSAG / FLEX Pager</strong>, <strong>433.92 MHz (ISM)</strong>, or{' '}
                  <strong>868 MHz (LoRa)</strong> in the Decoders tab, or click a{' '}
                  <strong>Test</strong> loopback button.
                </div>
              ) : filteredPackets.length === 0 ? (
                <div className="packet-empty">
                  No packets match the current filter ({packets.length} total captured).
                </div>
              ) : (
                <table className="packet-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Proto</th>
                      <th>Freq / PHY</th>
                      <th>SNR</th>
                      <th>CRC</th>
                      <th>Source</th>
                      <th>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPackets.map((pkt) => {
                      const isSel = pkt.id === selectedId;
                      const phyText =
                        pkt.phyLabel ??
                        `SF${pkt.sf}/${pkt.bandwidthHz / 1000}k · ${pkt.codingRate}`;
                      return (
                        <tr
                          key={pkt.id}
                          className={isSel ? 'selected' : ''}
                          onClick={() => setSelectedId(isSel ? null : pkt.id)}
                        >
                          <td className="mono">{formatTime(pkt.timestampMs)}</td>
                          <td>
                            <span className={`proto-pill proto-${pkt.protocol}`}>
                              {formatProtocolLabel(pkt.protocol)}
                            </span>
                          </td>
                          <td className="mono">
                            {(pkt.freqHz / 1_000_000).toFixed(pkt.protocol === 'adsb' ? 1 : 3)} ·{' '}
                            {phyText}
                          </td>
                          <td className="mono">+{pkt.snrDb.toFixed(1)} dB</td>
                          <td>
                            {pkt.crcValid === null ? (
                              <span className="crc-pill none">NONE</span>
                            ) : pkt.crcValid ? (
                              <span className="crc-pill ok">OK</span>
                            ) : (
                              <span className="crc-pill bad">BAD</span>
                            )}
                          </td>
                          <td className="mono">{pkt.sourceLabel}</td>
                          <td className="summary-cell">
                            {renderHighlightedText(pkt.summary, 'Summary')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {isFull ? (
              <aside className="packet-detail-pane" aria-label="Packet Inspector">
                {selectedPacket ? (
                  renderInspector(selectedPacket)
                ) : (
                  <div className="packet-inspector-empty">
                    <strong>Packet Inspector</strong>
                    <p>
                      Select any packet row to inspect decoded fields, message text, and raw
                      payload hex.
                    </p>
                  </div>
                )}
              </aside>
            ) : (
              selectedPacket && renderInspector(selectedPacket)
            )}
          </div>
        )}

        {view === 'extracted' && (
          <div className="extracted-view">
            <div className="extractor-rules-bar">
              {BUILTIN_EXTRACTOR_RULES.map((rule) => {
                const checked = enabledRules[rule.id] !== false;
                return (
                  <label
                    key={rule.id}
                    className={`extractor-rule-pill cat-${rule.category} ${checked ? 'on' : 'off'}`}
                    title={`${rule.description}\nPattern: /${rule.pattern}/${rule.flags}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSingleRule(rule.id)}
                    />
                    <span>{rule.name}</span>
                  </label>
                );
              })}
            </div>

            {extractedFeed.length === 0 ? (
              <div className="packet-empty">
                No dates, times, coordinates, or postcodes/ZIPs extracted yet. Enable decoders like{' '}
                <strong>ACARS</strong>, <strong>APRS</strong>, <strong>ADS-B</strong>, or{' '}
                <strong>Pager</strong> — matching values will highlight inline and appear here.
              </div>
            ) : (
              <table className="packet-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Proto</th>
                    <th>Type</th>
                    <th>Extracted Match</th>
                    <th>Normalized</th>
                    <th>Field</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {extractedFeed.map(({ packet, match }, idx) => (
                    <tr
                      key={`${packet.id}-${match.ruleId}-${match.start}-${idx}`}
                      className={packet.id === selectedId ? 'selected' : ''}
                      onClick={() => {
                        setSelectedId(packet.id);
                        setView('packets');
                      }}
                      title="Click to inspect this packet"
                    >
                      <td className="mono">{formatTime(packet.timestampMs)}</td>
                      <td>
                        <span className={`proto-pill proto-${packet.protocol}`}>
                          {formatProtocolLabel(packet.protocol)}
                        </span>
                      </td>
                      <td>
                        <span className={`extracted-cat-badge cat-${match.category}`}>
                          {match.category === 'coordinate'
                            ? 'COORD'
                            : match.category === 'postal'
                              ? 'POSTAL'
                              : match.category === 'date'
                                ? 'DATE'
                                : 'TIME'}
                        </span>
                      </td>
                      <td className="mono">
                        <mark className={`pkt-hl pkt-hl-${match.category}`}>{match.value}</mark>
                      </td>
                      <td className="mono">{match.normalized ?? '—'}</td>
                      <td className="device-meta">{match.sourceField}</td>
                      <td className="mono">{packet.sourceLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {view === 'aircraft' &&
          (aircraft.length === 0 ? (
            <div className="packet-empty">
              No aircraft tracked yet. Click <strong>Tune 1090 MHz &amp; Start ADS-B</strong> in
              the Decoders tab to populate live ICAO telemetry (callsign, altitude, speed, heading,
              vertical rate, and CPR lat/lon).
            </div>
          ) : (
            <table className="packet-table">
              <thead>
                <tr>
                  <th>ICAO</th>
                  <th>Callsign</th>
                  <th>Altitude</th>
                  <th>Speed</th>
                  <th>HDG</th>
                  <th>Vert Rate</th>
                  <th>Position (CPR)</th>
                  <th>Squawk</th>
                  <th>SNR</th>
                  <th>Msgs</th>
                </tr>
              </thead>
              <tbody>
                {aircraft.map((ac) => (
                  <tr key={ac.icao}>
                    <td className="mono accent-text">{ac.icao}</td>
                    <td className="mono">{ac.callsign ?? '—'}</td>
                    <td className="mono">
                      {ac.altitudeFt !== null ? `${ac.altitudeFt.toLocaleString()} ft` : '—'}
                    </td>
                    <td className="mono">
                      {ac.groundSpeedKt !== null ? `${ac.groundSpeedKt} kt` : '—'}
                    </td>
                    <td className="mono">
                      {ac.headingDeg !== null ? `${ac.headingDeg}°` : '—'}
                    </td>
                    <td className="mono">
                      {ac.verticalRateFpm !== null
                        ? `${ac.verticalRateFpm >= 0 ? '+' : ''}${ac.verticalRateFpm} fpm`
                        : '—'}
                    </td>
                    <td className="mono">
                      {ac.lat !== null && ac.lon !== null
                        ? `${ac.lat.toFixed(4)}, ${ac.lon.toFixed(4)}`
                        : '—'}
                    </td>
                    <td className="mono">{ac.squawk ?? '—'}</td>
                    <td className="mono">+{ac.snrDb.toFixed(1)} dB</td>
                    <td className="mono">{ac.messages}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}

        {view === 'bursts' &&
          (burstLogs.length === 0 ? (
            <div className="packet-empty">
              No LoRa IQ bursts captured yet. When signal energy exceeds the Burst Trigger SNR,
              bursts will appear here with PHY sync diagnostics and Save JSON buttons.
            </div>
          ) : (
            <table className="packet-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Freq</th>
                  <th>Len</th>
                  <th>Peak SNR</th>
                  <th>Stage</th>
                  <th>Diagnostic</th>
                  <th>Export</th>
                </tr>
              </thead>
              <tbody>
                {burstLogs.map((b) => (
                  <tr key={b.burstId}>
                    <td className="mono">{formatTime(b.timestampMs)}</td>
                    <td className="mono">{(b.freqHz / 1_000_000).toFixed(3)} MHz</td>
                    <td className="mono">{b.durationMs} ms</td>
                    <td className="mono">+{b.peakSnrDb.toFixed(1)} dB</td>
                    <td>
                      <span className={`crc-pill ${b.stage === 'decoded' ? 'ok' : 'bad'}`}>
                        {b.stage.toUpperCase()}
                      </span>
                    </td>
                    <td className="summary-cell">{b.note}</td>
                    <td>
                      {hasSavedBurst(b.burstId) ? (
                        <button
                          className="btn-tiny"
                          onClick={() => onExportBurst(b.burstId)}
                        >
                          Save JSON
                        </button>
                      ) : (
                        <span className="device-meta">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
      </div>
    </section>
  );
};
