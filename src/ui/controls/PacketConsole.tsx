import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_EXTRACTOR_RULES,
  EXTRACTOR_CATEGORIES,
  buildHighlightSegments,
  extractPacketMatches,
  getCachedPacketSummarySegments,
  type ExtractedMatch,
  type ExtractorCategory,
  type HighlightSegment,
} from '../../decoders/packetExtractors';
import type {
  AdsbAircraftState,
  BurstDiagnostic,
  DecodedPacket,
} from '../../decoders/types';
import {
  SOURCE_ALIAS_COLORS,
  SOURCE_ALIAS_PROTOCOLS,
  buildSourceAliasLookup,
  parseSourceAliasesImport,
  serializeSourceAliases,
  type SourceAlias,
  type SourceAliasColor,
  type SourceAliasDraft,
} from '../../sdr/sourceAliasesStore';
import {
  PACKET_LOG_RETENTION_OPTIONS,
  parseImportedPackets,
  type PacketLogPrefs,
} from '../../sdr/packetLogStore';
import { PacketTimeline, TIMELINE_WINDOW_OPTIONS } from './PacketTimeline';
import { ToggleSwitch } from './ToggleSwitch';

export type PacketConsoleVariant = 'docked' | 'full';
export type PacketConsoleSubView = 'packets' | 'extracted' | 'aliases' | 'aircraft' | 'bursts';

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
  isMobile?: boolean;
  activeSubView?: PacketConsoleSubView;
  onChangeSubView?: (view: PacketConsoleSubView) => void;
  onExtractedCountChange?: (count: number) => void;
  onFocusRadar?: (pkt?: DecodedPacket) => void;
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
  gsmEnabled?: boolean;
  lteEnabled?: boolean;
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
  sourceAliases?: readonly SourceAlias[];
  onUpsertSourceAlias?: (draft: SourceAliasDraft) => void;
  onDeleteSourceAlias?: (id: string) => void;
  onImportSourceAliases?: (
    incoming: readonly SourceAlias[],
    mode: 'merge' | 'replace',
  ) => { added: number; updated: number };
  onClearSourceAliases?: () => void;
  packetLogPrefs?: PacketLogPrefs;
  storedPacketCount?: number;
  indexedDbAvailable?: boolean;
  onUpdatePacketLogPrefs?: (partial: Partial<PacketLogPrefs>) => void;
  onExportFullPacketLog?: () => void;
  onImportPacketLog?: (packets: readonly DecodedPacket[]) => Promise<number>;
  onClearPacketLogDb?: () => void;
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

function buildPacketSearchCorpus(pkt: DecodedPacket, resolvedAlias: SourceAlias | null): string {
  const detailParts: string[] = [];
  for (const [k, v] of Object.entries(pkt.details)) {
    if (v !== null && v !== undefined) {
      detailParts.push(`${k}:${String(v)}`);
    }
  }
  const aliasPart = resolvedAlias ? ` ${resolvedAlias.alias} ${resolvedAlias.notes}` : '';
  return `${pkt.protocol} ${pkt.sourceLabel}${aliasPart} ${pkt.summary} ${pkt.payloadHex} ${detailParts.join(' ')}`;
}

const PacketConsoleInner: React.FC<PacketConsoleProps> = ({
  variant = 'docked',
  isMobile = false,
  activeSubView,
  onChangeSubView,
  onExtractedCountChange,
  onFocusRadar,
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
  gsmEnabled = false,
  lteEnabled = false,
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
  sourceAliases = [],
  onUpsertSourceAlias,
  onDeleteSourceAlias,
  onImportSourceAliases,
  onClearSourceAliases,
  packetLogPrefs,
  storedPacketCount = 0,
  indexedDbAvailable = true,
  onUpdatePacketLogPrefs,
  onExportFullPacketLog,
  onImportPacketLog,
  onClearPacketLogDb,
  onClose,
  onExpandFull,
  onDockBottom,
}) => {
  const isFull = variant === 'full';
  const [internalView, setInternalView] = useState<PacketConsoleSubView>('packets');
  const view = activeSubView ?? internalView;
  const setView = (next: PacketConsoleSubView) => {
    if (onChangeSubView) onChangeSubView(next);
    else setInternalView(next);
  };
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [timelineWindowIdx, setTimelineWindowIdx] = useState<number>(1); // Default 5m
  const [mgrProtocolFilter, setMgrProtocolFilter] = useState<string>('all');
  const [mobileAliasAddOpen, setMobileAliasAddOpen] = useState(false);
  const [mobileAliasFilterOpen, setMobileAliasFilterOpen] = useState(false);
  const [logSettingsOpen, setLogSettingsOpen] = useState(false);
  const [logImportStatus, setLogImportStatus] = useState<string | null>(null);
  const packetLogFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImportPacketLogFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportPacketLog) return;
    try {
      const text = await file.text();
      const { packets: parsed, skipped } = parseImportedPackets(text);
      if (parsed.length === 0) {
        setLogImportStatus('No valid packets found in file.');
        return;
      }
      const added = await onImportPacketLog(parsed);
      setLogImportStatus(
        `Imported ${added.toLocaleString()} packets${skipped > 0 ? ` (${skipped} skipped)` : ''}.`,
      );
    } catch {
      setLogImportStatus('Failed to read packet log file.');
    }
  };
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [useRegex, setUseRegex] = useState<boolean>(false);
  const [matchesOnly, setMatchesOnly] = useState<boolean>(false);
  const [enabledRules, setEnabledRules] = useState<Record<string, boolean>>(() =>
    loadExtractorPrefs(),
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Quick inline alias editor inside Packet Inspector
  const [inlineAliasOpen, setInlineAliasOpen] = useState(false);
  const [inlineAliasName, setInlineAliasName] = useState('');
  const [inlineAliasScope, setInlineAliasScope] = useState<string>('all');
  const [inlineAliasColor, setInlineAliasColor] = useState<SourceAliasColor>('cyan');
  const [inlineAliasNotes, setInlineAliasNotes] = useState('');

  // Aliases Manager tab state
  const [mgrEditId, setMgrEditId] = useState<string | undefined>(undefined);
  const [mgrSourceKey, setMgrSourceKey] = useState('');
  const [mgrAliasName, setMgrAliasName] = useState('');
  const [mgrProtocol, setMgrProtocol] = useState('all');
  const [mgrColor, setMgrColor] = useState<SourceAliasColor>('cyan');
  const [mgrNotes, setMgrNotes] = useState('');
  const [mgrFilter, setMgrFilter] = useState('');
  const [mgrStatus, setMgrStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [confirmClearAliases, setConfirmClearAliases] = useState(false);
  const aliasFileInputRef = useRef<HTMLInputElement | null>(null);
  const mgrAliasInputRef = useRef<HTMLInputElement | null>(null);
  const consoleBodyRef = useRef<HTMLDivElement | null>(null);
  const streamPaneRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState<{ scrollTop: number; height: number }>({
    scrollTop: 0,
    height: 600,
  });

  // Track scroll position + viewport height of the active list scroll container for O(1) virtualization
  useEffect(() => {
    const el =
      view === 'packets' && isFull && !isMobile
        ? streamPaneRef.current
        : consoleBodyRef.current;
    if (!el) return;

    let rafId = 0;
    const syncMetrics = () => {
      rafId = 0;
      const nextTop = el.scrollTop;
      const nextHeight = el.clientHeight || 600;
      setScrollState((prev) =>
        Math.abs(prev.scrollTop - nextTop) < 8 && Math.abs(prev.height - nextHeight) < 8
          ? prev
          : { scrollTop: nextTop, height: nextHeight },
      );
    };

    const onScroll = () => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(syncMetrics);
      }
    };

    syncMetrics();
    el.addEventListener('scroll', onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onScroll);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (ro) ro.disconnect();
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [view, isFull, isMobile]);

  const scrollToPacketByIdRef = useRef<(id: string) => void>(() => {});

  const handleSelectPacketFromTimeline = (id: string | null) => {
    setInlineAliasOpen(false);
    setSelectedId(id);
    if (!id) return;
    if (view !== 'packets') {
      setView('packets');
    }
    requestAnimationFrame(() => {
      scrollToPacketByIdRef.current(id);
    });
  };

  const aliasLookup = useMemo(() => buildSourceAliasLookup(sourceAliases), [sourceAliases]);

  // Unique unaliased sources currently visible in packet buffer for 1-click quick-pick (only computed on Aliases tab)
  const recentUnaliasedSources = useMemo(() => {
    if (view !== 'aliases') return [];
    const seen = new Map<string, { sourceLabel: string; protocol: string; count: number }>();
    for (const pkt of packets) {
      if (!pkt.sourceLabel) continue;
      if (aliasLookup.resolve(pkt.sourceLabel, pkt.protocol)) continue;
      const key = `${pkt.protocol}|${pkt.sourceLabel.trim().toLowerCase()}`;
      const existing = seen.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        seen.set(key, { sourceLabel: pkt.sourceLabel, protocol: pkt.protocol, count: 1 });
      }
    }
    return Array.from(seen.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
  }, [view, packets, aliasLookup]);

  const filteredAliases = useMemo(() => {
    const q = mgrFilter.trim().toLowerCase();
    return sourceAliases.filter((a) => {
      if (mgrProtocolFilter !== 'all' && a.protocol !== mgrProtocolFilter) return false;
      if (!q) return true;
      return (
        a.alias.toLowerCase().includes(q) ||
        a.sourceKey.toLowerCase().includes(q) ||
        a.protocol.toLowerCase().includes(q) ||
        a.notes.toLowerCase().includes(q)
      );
    });
  }, [sourceAliases, mgrFilter, mgrProtocolFilter]);

  const activeAliasFilterCount =
    (mgrFilter.trim().length > 0 ? 1 : 0) + (mgrProtocolFilter !== 'all' ? 1 : 0);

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

  useEffect(() => {
    onExtractedCountChange?.(extractedFeed.length);
  }, [extractedFeed.length, onExtractedCountChange]);

  const activeMobileFilterCount =
    (protocolFilter !== 'all' ? 1 : 0) +
    (searchQuery.trim().length > 0 ? 1 : 0) +
    (matchesOnly ? 1 : 0);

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
      const resolved = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
      const corpus = buildPacketSearchCorpus(pkt, resolved);
      return compiledRegex ? compiledRegex.test(corpus) : corpus.toLowerCase().includes(qLower);
    });
    return { filteredPackets: out, regexError: null as string | null };
  }, [
    isFull,
    packets,
    protocolFilter,
    searchQuery,
    useRegex,
    matchesOnly,
    matchesByPacketId,
    aliasLookup,
  ]);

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
    const payload = filteredPackets.map((p) => {
      const resolved = aliasLookup.resolve(p.sourceLabel, p.protocol);
      return {
        id: p.id,
        timestamp: new Date(p.timestampMs).toISOString(),
        protocol: p.protocol,
        freqHz: p.freqHz,
        snrDb: p.snrDb,
        cfoHz: p.cfoHz,
        crcValid: p.crcValid,
        source: p.sourceLabel,
        sourceAlias: resolved?.alias ?? null,
        summary: p.summary,
        details: p.details,
        payloadHex: p.payloadHex,
      };
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-packets-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openInlineAliasForPacket = (pkt: DecodedPacket) => {
    const existing = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
    setSelectedId(pkt.id);
    setInlineAliasName(existing?.alias ?? '');
    setInlineAliasScope(existing?.protocol ?? pkt.protocol);
    setInlineAliasColor(existing?.color ?? 'cyan');
    setInlineAliasNotes(existing?.notes ?? '');
    setInlineAliasOpen(true);
  };

  const handleSaveInlineAlias = (e: React.FormEvent, pkt: DecodedPacket) => {
    e.preventDefault();
    if (!onUpsertSourceAlias || !inlineAliasName.trim()) return;
    const existing = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
    onUpsertSourceAlias({
      id: existing && existing.protocol === inlineAliasScope ? existing.id : undefined,
      sourceKey: pkt.sourceLabel,
      protocol: inlineAliasScope,
      alias: inlineAliasName.trim(),
      notes: inlineAliasNotes.trim(),
      color: inlineAliasColor,
    });
    setInlineAliasOpen(false);
  };

  const resetManagerForm = () => {
    setMgrEditId(undefined);
    setMgrSourceKey('');
    setMgrAliasName('');
    setMgrProtocol('all');
    setMgrColor('cyan');
    setMgrNotes('');
  };

  const handleSaveManagerAlias = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpsertSourceAlias || !mgrSourceKey.trim() || !mgrAliasName.trim()) return;
    onUpsertSourceAlias({
      id: mgrEditId,
      sourceKey: mgrSourceKey.trim(),
      protocol: mgrProtocol,
      alias: mgrAliasName.trim(),
      notes: mgrNotes.trim(),
      color: mgrColor,
    });
    setMgrStatus({
      kind: 'ok',
      text: mgrEditId ? `Updated "${mgrAliasName.trim()}"` : `Saved "${mgrAliasName.trim()}"`,
    });
    resetManagerForm();
  };

  const handleExportAliasesJson = () => {
    const json = serializeSourceAliases(sourceAliases);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-source-aliases-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportAliasesFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportSourceAliases) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseSourceAliasesImport(text);
      if (!parsed.ok) {
        setMgrStatus({ kind: 'err', text: parsed.error });
        return;
      }
      const stats = onImportSourceAliases(parsed.aliases, 'merge');
      setMgrStatus({
        kind: 'ok',
        text: `Imported ${parsed.aliases.length} alias${parsed.aliases.length === 1 ? '' : 'es'} (${stats.added} new, ${stats.updated} updated)`,
      });
    };
    reader.onerror = () => setMgrStatus({ kind: 'err', text: 'Failed to read file' });
    reader.readAsText(file);
  };

  const renderSourceCell = (pkt: DecodedPacket) => {
    const resolved = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
    return (
      <span className="source-cell-wrap">
        {resolved ? (
          <span
            className={`source-alias-badge color-${resolved.color}`}
            title={`Alias for ${pkt.sourceLabel}${resolved.notes ? ` · ${resolved.notes}` : ''}`}
          >
            {resolved.alias}
          </span>
        ) : (
          <span>{pkt.sourceLabel}</span>
        )}
        {onUpsertSourceAlias && pkt.sourceLabel && (
          <button
            type="button"
            className="source-alias-edit-btn"
            title={
              resolved
                ? `Edit alias for ${pkt.sourceLabel}`
                : `Alias / rename ${pkt.sourceLabel}`
            }
            aria-label={`Alias source ${pkt.sourceLabel}`}
            onClick={(e) => {
              e.stopPropagation();
              openInlineAliasForPacket(pkt);
            }}
          >
            ✎
          </button>
        )}
      </span>
    );
  };

  const latestSavedBurst = burstLogs.find((b) => hasSavedBurst(b.burstId));
  const activeLabels: string[] = [];
  if (adsbEnabled) activeLabels.push('ADS-B');
  if (acarsEnabled) activeLabels.push('ACARS');
  if (vdl2Enabled) activeLabels.push('VDL2');
  if (aprsEnabled) activeLabels.push('APRS');
  if (tpmsEnabled) activeLabels.push('TPMS');
  if (geoEnabled) activeLabels.push('GEO');
  if (gsmEnabled) activeLabels.push('GSM');
  if (lteEnabled) activeLabels.push('LTE');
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

  const renderSegments = (segments: readonly HighlightSegment[], fallback: string): React.ReactNode => {
    if (segments.length === 0) return fallback;
    if (segments.length === 1 && !segments[0].match) return segments[0].text;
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

  const renderPacketSummary = (pkt: DecodedPacket): React.ReactNode => {
    if (activeRules.length === 0 || !pkt.summary) return pkt.summary;
    const segments = getCachedPacketSummarySegments(pkt, activeRules);
    return renderSegments(segments, pkt.summary);
  };

  const renderHighlightedText = (text: string, sourceField: string): React.ReactNode => {
    if (activeRules.length === 0 || !text) return text;
    const segments = buildHighlightSegments(text, sourceField, activeRules);
    return renderSegments(segments, text);
  };

  const renderInspector = (pkt: DecodedPacket) => {
    const messageText =
      typeof pkt.details['Message Text'] === 'string' && pkt.details['Message Text'].length > 0
        ? pkt.details['Message Text']
        : null;
    const extracted = matchesByPacketId.get(pkt.id) ?? [];
    const resolvedAlias = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);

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
        {onUpsertSourceAlias && pkt.sourceLabel && (
          <div className="inspector-source-bar">
            <div className="inspector-source-row">
              <span className="inspector-extracted-label">Source</span>
              {resolvedAlias ? (
                <>
                  <span className={`source-alias-badge color-${resolvedAlias.color}`}>
                    {resolvedAlias.alias}
                  </span>
                  <span className="mono device-meta">({pkt.sourceLabel})</span>
                </>
              ) : (
                <span className="mono">{pkt.sourceLabel}</span>
              )}
              <button
                type="button"
                className="btn-tiny"
                style={{ marginLeft: 'auto' }}
                onClick={() =>
                  inlineAliasOpen ? setInlineAliasOpen(false) : openInlineAliasForPacket(pkt)
                }
              >
                {inlineAliasOpen ? 'Cancel' : resolvedAlias ? 'Edit Alias' : '+ Alias Source'}
              </button>
            </div>
            {resolvedAlias?.notes && !inlineAliasOpen && (
              <div className="inspector-alias-notes">{resolvedAlias.notes}</div>
            )}
            {inlineAliasOpen && (
              <form
                className="alias-inline-form"
                onSubmit={(e) => handleSaveInlineAlias(e, pkt)}
              >
                <div className="alias-form-row">
                  <input
                    type="text"
                    className="alias-input"
                    value={inlineAliasName}
                    onChange={(e) => setInlineAliasName(e.target.value)}
                    placeholder={`Friendly name for ${pkt.sourceLabel}…`}
                    aria-label="Source alias name"
                    autoFocus
                  />
                  <select
                    className="alias-select"
                    value={inlineAliasScope}
                    onChange={(e) => setInlineAliasScope(e.target.value)}
                    aria-label="Alias protocol scope"
                  >
                    <option value={pkt.protocol}>{formatProtocolLabel(pkt.protocol)} only</option>
                    <option value="all">All protocols</option>
                  </select>
                </div>
                <div className="alias-form-row">
                  <input
                    type="text"
                    className="alias-input"
                    value={inlineAliasNotes}
                    onChange={(e) => setInlineAliasNotes(e.target.value)}
                    placeholder="Optional notes…"
                    aria-label="Source alias notes"
                  />
                  <div className="alias-color-row" role="group" aria-label="Badge color">
                    {SOURCE_ALIAS_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`alias-color-dot ${inlineAliasColor === c.id ? 'active' : ''}`}
                        style={{ background: c.swatch }}
                        title={c.label}
                        onClick={() => setInlineAliasColor(c.id)}
                      />
                    ))}
                  </div>
                </div>
                <div className="alias-form-actions">
                  <button
                    type="submit"
                    className="btn-tiny btn-play"
                    disabled={!inlineAliasName.trim()}
                  >
                    Save Alias
                  </button>
                  {resolvedAlias && onDeleteSourceAlias && (
                    <button
                      type="button"
                      className="btn-tiny btn-stop"
                      onClick={() => {
                        onDeleteSourceAlias(resolvedAlias.id);
                        setInlineAliasOpen(false);
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        )}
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

  const rowEstPx = isMobile ? 64 : 30;
  const pktOverscan = isMobile ? 10 : 16;
  const pktStartIdx = Math.max(0, Math.floor(scrollState.scrollTop / rowEstPx) - pktOverscan);
  const pktVisibleCount = Math.ceil(scrollState.height / rowEstPx) + pktOverscan * 2;
  const pktEndIdx = Math.min(filteredPackets.length, pktStartIdx + pktVisibleCount);
  const visiblePackets = filteredPackets.slice(pktStartIdx, pktEndIdx);
  const pktTopPadPx = pktStartIdx * rowEstPx;
  const pktBottomPadPx = Math.max(0, (filteredPackets.length - pktEndIdx) * rowEstPx);

  const extRowEstPx = 30;
  const extStartIdx = Math.max(0, Math.floor(scrollState.scrollTop / extRowEstPx) - 16);
  const extVisibleCount = Math.ceil(scrollState.height / extRowEstPx) + 32;
  const extEndIdx = Math.min(extractedFeed.length, extStartIdx + extVisibleCount);
  const visibleExtractedFeed = extractedFeed.slice(extStartIdx, extEndIdx);
  const extTopPadPx = extStartIdx * extRowEstPx;
  const extBottomPadPx = Math.max(0, (extractedFeed.length - extEndIdx) * extRowEstPx);

  const scrollToPacketById = useCallback(
    (id: string) => {
      const idx = filteredPackets.findIndex((p) => p.id === id);
      const container =
        isFull && !isMobile ? streamPaneRef.current : consoleBodyRef.current;
      if (container && idx >= 0) {
        const targetTop = Math.max(0, idx * rowEstPx - (container.clientHeight || 400) * 0.35);
        container.scrollTop = targetTop;
      }
      requestAnimationFrame(() => {
        const el = isFull && !isMobile ? streamPaneRef.current : consoleBodyRef.current;
        if (!el) return;
        const rows = el.querySelectorAll<HTMLElement>('[data-pkt-id]');
        for (const row of rows) {
          if (row.dataset.pktId === id) {
            row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            break;
          }
        }
      });
    },
    [filteredPackets, isFull, isMobile, rowEstPx],
  );
  scrollToPacketByIdRef.current = scrollToPacketById;

  return (
    <section className={`packet-console ${isFull ? 'is-full' : 'is-docked'} ${isMobile ? 'is-mobile' : ''}`}>
      <input
        ref={packetLogFileInputRef}
        type="file"
        accept=".jsonl,.ndjson,.json,application/json,text/plain"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportPacketLogFile(e)}
      />
      {!(isMobile && isFull) && (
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
              className={`btn-tiny ${view === 'aliases' ? 'btn-play' : ''}`}
              onClick={() => setView('aliases')}
              title="Rename / alias known packet sources and import/export your alias list"
            >
              Aliases ({sourceAliases.length})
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
          {isFull && packetLogPrefs && onUpdatePacketLogPrefs && (
            <>
              <ToggleSwitch
                checked={packetLogPrefs.enabled}
                disabled={!indexedDbAvailable}
                onChange={(enabled) => onUpdatePacketLogPrefs({ enabled })}
                label="Save to DB"
                variant="green"
                ariaLabel="Enable or disable saving packets to IndexedDB database"
                title={
                  indexedDbAvailable
                    ? 'Enable or disable automatic saving of incoming packets to the browser IndexedDB database'
                    : 'IndexedDB is unavailable in this browser'
                }
              />
              <button
                type="button"
                className={`btn-tiny ${logSettingsOpen ? 'btn-play' : ''}`}
                onClick={() => setLogSettingsOpen((o) => !o)}
                title="IndexedDB persistent packet log settings, full JSONL export & import"
              >
                {packetLogPrefs.enabled && <span className="tab-dot live" style={{ marginRight: 4 }} />}
                DB Log ({storedPacketCount.toLocaleString()})
              </button>
            </>
          )}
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
      )}

      {/* Desktop IndexedDB Persistence Settings Bar */}
      {isFull && !isMobile && logSettingsOpen && packetLogPrefs && onUpdatePacketLogPrefs && (
        <div className="packet-log-bar">
          <div className="packet-log-bar-group">
            <ToggleSwitch
              checked={packetLogPrefs.enabled}
              disabled={!indexedDbAvailable}
              onChange={(enabled) => onUpdatePacketLogPrefs({ enabled })}
              label="Auto-Save (IndexedDB)"
              variant="green"
            />
            <ToggleSwitch
              checked={packetLogPrefs.excludeAdsb}
              disabled={!packetLogPrefs.enabled}
              onChange={(excludeAdsb) => onUpdatePacketLogPrefs({ excludeAdsb })}
              label="Exclude ADS-B"
              variant="accent"
              title="Skip high-volume 1090 MHz ADS-B frames so they don't evict pager/DMR/ACARS/APRS history"
            />
            <label className="packet-log-retention">
              <span>Keep</span>
              <select
                className="alias-select mono"
                value={packetLogPrefs.maxPackets}
                onChange={(e) => onUpdatePacketLogPrefs({ maxPackets: Number(e.target.value) })}
              >
                {PACKET_LOG_RETENTION_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n >= 1000 ? `${n / 1000}k` : n} pkts
                  </option>
                ))}
              </select>
            </label>
            <span className="mono device-meta">
              {indexedDbAvailable
                ? `${storedPacketCount.toLocaleString()} stored`
                : 'IndexedDB unavailable'}
            </span>
          </div>
          <div className="packet-log-bar-group">
            {logImportStatus && <span className="packet-log-status">{logImportStatus}</span>}
            {onExportFullPacketLog && (
              <button
                type="button"
                className="btn-tiny"
                disabled={storedPacketCount === 0 && packets.length === 0}
                onClick={onExportFullPacketLog}
                title="Export all persisted packets from IndexedDB as newline-delimited JSON (.jsonl)"
              >
                Export JSONL
              </button>
            )}
            {onImportPacketLog && (
              <button
                type="button"
                className="btn-tiny"
                onClick={() => packetLogFileInputRef.current?.click()}
                title="Import packets from a .jsonl or .json export file into IndexedDB"
              >
                Import Log
              </button>
            )}
            {onClearPacketLogDb && storedPacketCount > 0 && (
              <button
                type="button"
                className="btn-tiny btn-stop"
                onClick={() => {
                  onClearPacketLogDb();
                  setLogImportStatus('Cleared IndexedDB packet log.');
                }}
              >
                Purge DB
              </button>
            )}
          </div>
        </div>
      )}

      {isFull && (!isMobile || view === 'packets') && (
        <PacketTimeline
          packets={filteredPackets}
          selectedId={selectedId}
          onSelectPacket={handleSelectPacketFromTimeline}
          resolveSourceName={(pkt) =>
            aliasLookup.resolve(pkt.sourceLabel, pkt.protocol)?.alias ?? pkt.sourceLabel
          }
          windowIdx={timelineWindowIdx}
          onChangeWindowIdx={setTimelineWindowIdx}
          hideWindowControls={isMobile}
        />
      )}

      {/* Active filter summary chips on mobile (only shown when a filter is active) */}
      {isMobile && isFull && view === 'packets' && activeMobileFilterCount > 0 && (
        <div className="m-pkt-active-filters">
          {protocolFilter !== 'all' && (
            <button
              type="button"
              className="m-active-filter-chip"
              onClick={() => setProtocolFilter('all')}
            >
              {formatProtocolLabel(protocolFilter)} ×
            </button>
          )}
          {matchesOnly && (
            <button
              type="button"
              className="m-active-filter-chip green"
              onClick={() => setMatchesOnly(false)}
            >
              Matches Only ×
            </button>
          )}
          {searchQuery.trim().length > 0 && (
            <button
              type="button"
              className="m-active-filter-chip"
              onClick={() => setSearchQuery('')}
            >
              {useRegex ? `/${searchQuery.trim()}/` : `"${searchQuery.trim()}"`} ×
            </button>
          )}
        </div>
      )}

      {isFull && !isMobile && view === 'packets' && (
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

      <div
        ref={consoleBodyRef}
        className={`packet-console-body ${isFull && view === 'packets' && !isMobile ? 'is-workbench' : ''}`}
      >
        {view === 'packets' && (
          <div className={isFull && !isMobile ? 'packet-workbench' : 'packet-docked-stack'}>
            <div ref={streamPaneRef} className={isFull ? 'packet-stream-pane' : ''}>
              {packets.length === 0 ? (
                <div className="packet-empty">
                  No decoded packets yet. Open <strong>Controls → Decode</strong> to enable{' '}
                  <strong>ADS-B</strong>, <strong>ACARS</strong>, <strong>DMR</strong>,{' '}
                  <strong>Pager</strong>, <strong>ISM</strong>, or <strong>LoRa</strong>.
                </div>
              ) : filteredPackets.length === 0 ? (
                <div className="packet-empty">
                  No packets match the current filter ({packets.length} total captured).
                </div>
              ) : isMobile ? (
                <div
                  className="m-pkt-list"
                  style={
                    pktTopPadPx > 0 || pktBottomPadPx > 0
                      ? { paddingTop: pktTopPadPx, paddingBottom: pktBottomPadPx }
                      : undefined
                  }
                >
                  {visiblePackets.map((pkt) => {
                    const isSel = pkt.id === selectedId;
                    const matches = matchesByPacketId.get(pkt.id) ?? [];
                    const hasCoord = matches.some((m) => m.category === 'coordinate');
                    const hasPostal = matches.some((m) => m.category === 'postal');
                    const hasTimeOrDate = matches.some(
                      (m) => m.category === 'time' || m.category === 'date',
                    );
                    const resolved = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
                    return (
                      <button
                        key={pkt.id}
                        type="button"
                        data-pkt-id={pkt.id}
                        className={`m-pkt-row proto-accent-${pkt.protocol} ${isSel ? 'selected' : ''}`}
                        onClick={() => {
                          setInlineAliasOpen(false);
                          setSelectedId(pkt.id);
                          setMobileInspectorOpen(true);
                        }}
                      >
                        <div className="m-pkt-row-main">
                          <div className="m-pkt-row-top">
                            <span className={`proto-pill proto-${pkt.protocol}`}>
                              {formatProtocolLabel(pkt.protocol)}
                            </span>
                            <span className="m-pkt-row-source">
                              {resolved ? (
                                <span className={`source-alias-badge color-${resolved.color}`}>
                                  {resolved.alias}
                                </span>
                              ) : (
                                <span className="mono">{pkt.sourceLabel}</span>
                              )}
                            </span>
                            {(hasCoord || hasPostal || hasTimeOrDate) && (
                              <span className="m-pkt-row-icons" aria-hidden="true">
                                {hasCoord ? '📍' : ''}
                                {hasPostal ? '📮' : ''}
                                {hasTimeOrDate ? '🕒' : ''}
                              </span>
                            )}
                            <span className="m-pkt-row-time mono">
                              {formatTime(pkt.timestampMs)}
                            </span>
                          </div>
                          <div className="m-pkt-row-preview">
                            {renderPacketSummary(pkt)}
                          </div>
                        </div>
                        <span className="m-pkt-row-chevron" aria-hidden="true">
                          ›
                        </span>
                      </button>
                    );
                  })}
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
                    {pktTopPadPx > 0 && (
                      <tr className="pkt-virt-spacer" aria-hidden="true">
                        <td colSpan={7} style={{ height: pktTopPadPx, padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {visiblePackets.map((pkt) => {
                      const isSel = pkt.id === selectedId;
                      const phyText =
                        pkt.phyLabel ??
                        `SF${pkt.sf}/${pkt.bandwidthHz / 1000}k · ${pkt.codingRate}`;
                      return (
                        <tr
                          key={pkt.id}
                          data-pkt-id={pkt.id}
                          className={isSel ? 'selected' : ''}
                          onClick={() => {
                            setInlineAliasOpen(false);
                            setSelectedId(isSel ? null : pkt.id);
                          }}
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
                          <td className="mono">{renderSourceCell(pkt)}</td>
                          <td className="summary-cell">
                            {renderPacketSummary(pkt)}
                          </td>
                        </tr>
                      );
                    })}
                    {pktBottomPadPx > 0 && (
                      <tr className="pkt-virt-spacer" aria-hidden="true">
                        <td colSpan={7} style={{ height: pktBottomPadPx, padding: 0, border: 0 }} />
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>

            {isFull && !isMobile ? (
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
            ) : !isMobile && selectedPacket ? (
              renderInspector(selectedPacket)
            ) : null}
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
                  {extTopPadPx > 0 && (
                    <tr className="pkt-virt-spacer" aria-hidden="true">
                      <td colSpan={7} style={{ height: extTopPadPx, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleExtractedFeed.map(({ packet, match }, idx) => (
                    <tr
                      key={`${packet.id}-${match.ruleId}-${match.start}-${extStartIdx + idx}`}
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
                      <td className="mono">{renderSourceCell(packet)}</td>
                    </tr>
                  ))}
                  {extBottomPadPx > 0 && (
                    <tr className="pkt-virt-spacer" aria-hidden="true">
                      <td colSpan={7} style={{ height: extBottomPadPx, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}

        {view === 'aliases' && (
          isMobile && isFull ? (
            <div className="m-aliases-view">
              <input
                ref={aliasFileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={handleImportAliasesFile}
              />

              {activeAliasFilterCount > 0 && (
                <div className="m-pkt-active-filters">
                  {mgrProtocolFilter !== 'all' && (
                    <button
                      type="button"
                      className="m-active-filter-chip"
                      onClick={() => setMgrProtocolFilter('all')}
                    >
                      {formatProtocolLabel(mgrProtocolFilter)} ×
                    </button>
                  )}
                  {mgrFilter.trim().length > 0 && (
                    <button
                      type="button"
                      className="m-active-filter-chip"
                      onClick={() => setMgrFilter('')}
                    >
                      &ldquo;{mgrFilter.trim()}&rdquo; ×
                    </button>
                  )}
                </div>
              )}

              {mgrStatus && (
                <div className={`m-alias-status-banner ${mgrStatus.kind}`}>
                  <span>{mgrStatus.text}</span>
                  <button
                    type="button"
                    className="m-error-close"
                    onClick={() => setMgrStatus(null)}
                    aria-label="Dismiss status"
                  >
                    ✕
                  </button>
                </div>
              )}

              {filteredAliases.length === 0 ? (
                <div className="packet-empty">
                  {sourceAliases.length === 0 ? (
                    <>
                      No saved source aliases yet. Tap <strong>+ Add Alias</strong> below to rename
                      a known RIC, ICAO, DMR ID, or callsign, or import a JSON list from{' '}
                      <strong>Filter</strong>.
                    </>
                  ) : (
                    <>No saved aliases match the current filter.</>
                  )}
                </div>
              ) : (
                <div className="m-alias-list">
                  {filteredAliases.map((a) => {
                    const colorDef =
                      SOURCE_ALIAS_COLORS.find((c) => c.id === a.color) ?? SOURCE_ALIAS_COLORS[0];
                    return (
                      <article
                        key={a.id}
                        className="m-alias-card"
                        style={{ borderLeftColor: colorDef.swatch }}
                      >
                        <div className="m-alias-card-top">
                          <span className={`source-alias-badge color-${a.color}`}>{a.alias}</span>
                          <span className="m-alias-proto-pill mono">
                            {a.protocol === 'all' ? 'ALL' : formatProtocolLabel(a.protocol)}
                          </span>
                        </div>
                        <div className="m-alias-card-raw mono">{a.sourceKey}</div>
                        {a.notes && <div className="m-alias-card-notes">{a.notes}</div>}
                        <div className="m-alias-card-actions">
                          <button
                            type="button"
                            className="m-alias-act-btn"
                            onClick={() => {
                              setUseRegex(false);
                              setSearchQuery(a.sourceKey);
                              setProtocolFilter(a.protocol === 'all' ? 'all' : a.protocol);
                              setView('packets');
                            }}
                          >
                            Filter Feed
                          </button>
                          <button
                            type="button"
                            className="m-alias-act-btn"
                            onClick={() => {
                              setMgrEditId(a.id);
                              setMgrSourceKey(a.sourceKey);
                              setMgrAliasName(a.alias);
                              setMgrProtocol(a.protocol);
                              setMgrColor(a.color);
                              setMgrNotes(a.notes);
                              setMobileAliasAddOpen(true);
                            }}
                          >
                            Edit
                          </button>
                          {onDeleteSourceAlias && (
                            <button
                              type="button"
                              className="m-alias-act-btn danger"
                              aria-label={`Delete alias ${a.alias}`}
                              onClick={() => onDeleteSourceAlias(a.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {/* Separate Floating Filter & Add Alias Buttons */}
              <div className="m-alias-fab-row">
                <button
                  type="button"
                  className={`m-alias-filter-fab ${activeAliasFilterCount > 0 ? 'has-active' : ''}`}
                  onClick={() => setMobileAliasFilterOpen(true)}
                  aria-label="Filter and manage aliases"
                >
                  <span>⚡ Filter</span>
                  {activeAliasFilterCount > 0 && (
                    <span className="m-pkt-filter-badge">{activeAliasFilterCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  className="m-alias-add-fab"
                  onClick={() => {
                    resetManagerForm();
                    setMobileAliasAddOpen(true);
                  }}
                >
                  + Add Alias
                </button>
              </div>

              {/* Mobile Alias Filter & Import/Export Sheet */}
              {mobileAliasFilterOpen && (
                <div
                  className="m-modal-backdrop"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Filter aliases"
                  onClick={() => setMobileAliasFilterOpen(false)}
                >
                  <div className="m-filter-sheet" onClick={(e) => e.stopPropagation()}>
                    <div className="m-sheet-grabber-row">
                      <span className="m-sheet-grabber" />
                    </div>
                    <div className="m-modal-header">
                      <h2>Filter Aliases</h2>
                      <div className="m-filter-head-actions">
                        <button
                          type="button"
                          className="m-pill-done-btn"
                          onClick={() => {
                            setMgrFilter('');
                            setMgrProtocolFilter('all');
                          }}
                        >
                          Reset
                        </button>
                        <button
                          type="button"
                          className="m-pill-apply-btn"
                          onClick={() => setMobileAliasFilterOpen(false)}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div className="m-filter-search-row">
                      <input
                        type="text"
                        className="m-filter-search-input"
                        value={mgrFilter}
                        onChange={(e) => setMgrFilter(e.target.value)}
                        placeholder="Search alias, raw source, notes…"
                        aria-label="Filter saved aliases"
                      />
                    </div>

                    <div className="m-card-eyebrow">PROTOCOL SCOPE</div>
                    <div className="m-region-grid">
                      {SOURCE_ALIAS_PROTOCOLS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`m-seg-pill ${mgrProtocolFilter === p.id ? 'active' : ''}`}
                          onClick={() => setMgrProtocolFilter(p.id)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    <div className="m-card-eyebrow" style={{ marginTop: 6 }}>
                      BACKUP &amp; MANAGE
                    </div>
                    <div className="m-alias-io-row">
                      {onImportSourceAliases && (
                        <button
                          type="button"
                          className="m-btn secondary"
                          onClick={() => {
                            setMobileAliasFilterOpen(false);
                            aliasFileInputRef.current?.click();
                          }}
                        >
                          Import JSON
                        </button>
                      )}
                      {sourceAliases.length > 0 && (
                        <button
                          type="button"
                          className="m-btn secondary"
                          onClick={handleExportAliasesJson}
                        >
                          Export JSON
                        </button>
                      )}
                      {sourceAliases.length > 0 && onClearSourceAliases && (
                        confirmClearAliases ? (
                          <button
                            type="button"
                            className="m-btn danger"
                            onClick={() => {
                              onClearSourceAliases();
                              setConfirmClearAliases(false);
                              setMobileAliasFilterOpen(false);
                              setMgrStatus({ kind: 'ok', text: 'Cleared all source aliases' });
                            }}
                          >
                            Confirm Clear?
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="m-btn danger"
                            onClick={() => setConfirmClearAliases(true)}
                          >
                            Clear All
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Mobile Add / Edit Alias Sheet */}
              {mobileAliasAddOpen && (
                <div
                  className="m-modal-backdrop"
                  role="dialog"
                  aria-modal="true"
                  aria-label={mgrEditId ? 'Edit source alias' : 'Add source alias'}
                  onClick={() => setMobileAliasAddOpen(false)}
                >
                  <form
                    className="m-filter-sheet"
                    onClick={(e) => e.stopPropagation()}
                    onSubmit={(e) => {
                      handleSaveManagerAlias(e);
                      setMobileAliasAddOpen(false);
                    }}
                  >
                    <div className="m-sheet-grabber-row">
                      <span className="m-sheet-grabber" />
                    </div>
                    <div className="m-modal-header">
                      <h2>{mgrEditId ? 'Edit Alias' : 'New Source Alias'}</h2>
                      <button
                        type="button"
                        className="m-pill-done-btn"
                        onClick={() => setMobileAliasAddOpen(false)}
                      >
                        Cancel
                      </button>
                    </div>

                    {!mgrEditId && recentUnaliasedSources.length > 0 && (
                      <>
                        <div className="m-card-eyebrow">SEEN SOURCES (TAP TO PREFILL)</div>
                        <div className="m-quick-bands-rail">
                          {recentUnaliasedSources.map((s) => (
                            <button
                              key={`${s.protocol}-${s.sourceLabel}`}
                              type="button"
                              className={`m-quick-band-pill ${mgrSourceKey === s.sourceLabel ? 'active' : ''}`}
                              onClick={() => {
                                setMgrSourceKey(s.sourceLabel);
                                setMgrProtocol(s.protocol);
                                mgrAliasInputRef.current?.focus();
                              }}
                            >
                              + {s.sourceLabel} ({s.count})
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    <div className="m-card-eyebrow">RAW SOURCE IDENTIFIER</div>
                    <input
                      type="text"
                      className="m-filter-search-input mono"
                      value={mgrSourceKey}
                      onChange={(e) => setMgrSourceKey(e.target.value)}
                      placeholder="Raw source"
                      aria-label="Raw source identifier"
                    />

                    <div className="m-card-eyebrow">ALIAS NAME</div>
                    <input
                      ref={mgrAliasInputRef}
                      type="text"
                      className="m-filter-search-input"
                      value={mgrAliasName}
                      onChange={(e) => setMgrAliasName(e.target.value)}
                      placeholder="Alias name"
                      aria-label="Human readable alias"
                    />

                    <div className="m-card-eyebrow">PROTOCOL SCOPE</div>
                    <select
                      className="m-filter-search-input"
                      value={mgrProtocol}
                      onChange={(e) => setMgrProtocol(e.target.value)}
                      aria-label="Protocol scope"
                    >
                      {SOURCE_ALIAS_PROTOCOLS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>

                    <div className="m-card-eyebrow">NOTES (OPTIONAL)</div>
                    <input
                      type="text"
                      className="m-filter-search-input"
                      value={mgrNotes}
                      onChange={(e) => setMgrNotes(e.target.value)}
                      placeholder="Optional notes…"
                      aria-label="Alias notes"
                    />

                    <div className="m-card-eyebrow">BADGE COLOR</div>
                    <div className="m-alias-color-row" role="group" aria-label="Alias badge color">
                      {SOURCE_ALIAS_COLORS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className={`m-alias-color-swatch ${mgrColor === c.id ? 'active' : ''}`}
                          style={{ background: c.swatch }}
                          title={c.label}
                          aria-label={c.label}
                          onClick={() => setMgrColor(c.id)}
                        />
                      ))}
                    </div>

                    <button
                      type="submit"
                      className="m-keypad-tune-cta"
                      style={{ marginTop: 4 }}
                      disabled={!mgrSourceKey.trim() || !mgrAliasName.trim() || !onUpsertSourceAlias}
                    >
                      {mgrEditId ? 'Update Alias' : 'Save Alias'}
                    </button>
                  </form>
                </div>
              )}
            </div>
          ) : (
          <div className="aliases-manager">
            <form className="aliases-editor-bar" onSubmit={handleSaveManagerAlias}>
              <input
                type="text"
                className="alias-input mono"
                value={mgrSourceKey}
                onChange={(e) => setMgrSourceKey(e.target.value)}
                placeholder="Raw source"
                aria-label="Raw source identifier"
              />
              <input
                ref={mgrAliasInputRef}
                type="text"
                className="alias-input"
                value={mgrAliasName}
                onChange={(e) => setMgrAliasName(e.target.value)}
                placeholder="Alias name"
                aria-label="Human readable alias"
              />
              <select
                className="alias-select"
                value={mgrProtocol}
                onChange={(e) => setMgrProtocol(e.target.value)}
                aria-label="Protocol scope"
              >
                {SOURCE_ALIAS_PROTOCOLS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="alias-input"
                value={mgrNotes}
                onChange={(e) => setMgrNotes(e.target.value)}
                placeholder="Notes (optional)"
                aria-label="Alias notes"
              />
              <div className="alias-color-row" role="group" aria-label="Alias badge color">
                {SOURCE_ALIAS_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`alias-color-dot ${mgrColor === c.id ? 'active' : ''}`}
                    style={{ background: c.swatch }}
                    title={c.label}
                    onClick={() => setMgrColor(c.id)}
                  />
                ))}
              </div>
              <button
                type="submit"
                className="btn-tiny btn-play"
                disabled={!mgrSourceKey.trim() || !mgrAliasName.trim() || !onUpsertSourceAlias}
              >
                {mgrEditId ? 'Update' : '+ Add Alias'}
              </button>
              {mgrEditId && (
                <button type="button" className="btn-tiny" onClick={resetManagerForm}>
                  Cancel
                </button>
              )}
            </form>

            {recentUnaliasedSources.length > 0 && (
              <div className="aliases-quickpick-bar">
                <span className="inspector-extracted-label">Seen Sources:</span>
                {recentUnaliasedSources.map((s) => (
                  <button
                    key={`${s.protocol}-${s.sourceLabel}`}
                    type="button"
                    className="btn-chip"
                    title={`Prefill raw source "${s.sourceLabel}" (${formatProtocolLabel(s.protocol)})`}
                    onClick={() => {
                      setMgrEditId(undefined);
                      setMgrSourceKey(s.sourceLabel);
                      setMgrProtocol(s.protocol);
                      mgrAliasInputRef.current?.focus();
                    }}
                  >
                    + {s.sourceLabel} ({s.count})
                  </button>
                ))}
              </div>
            )}

            <div className="aliases-toolbar">
              <input
                type="text"
                className="packet-search-input"
                value={mgrFilter}
                onChange={(e) => setMgrFilter(e.target.value)}
                placeholder="Filter saved aliases…"
                aria-label="Filter saved aliases"
              />
              <div className="aliases-io-actions">
                <input
                  ref={aliasFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={handleImportAliasesFile}
                />
                {onImportSourceAliases && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => aliasFileInputRef.current?.click()}
                    title="Import aliases JSON bundle or simple key/value map"
                  >
                    Import JSON
                  </button>
                )}
                {sourceAliases.length > 0 && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={handleExportAliasesJson}
                    title="Export your saved source aliases to JSON for backup or sharing"
                  >
                    Export JSON
                  </button>
                )}
                {sourceAliases.length > 0 && onClearSourceAliases && (
                  confirmClearAliases ? (
                    <button
                      type="button"
                      className="btn-tiny btn-stop"
                      onClick={() => {
                        onClearSourceAliases();
                        setConfirmClearAliases(false);
                        setMgrStatus({ kind: 'ok', text: 'Cleared all source aliases' });
                      }}
                    >
                      Confirm Clear?
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => setConfirmClearAliases(true)}
                    >
                      Clear All
                    </button>
                  )
                )}
              </div>
              {mgrStatus && (
                <span className={`aliases-status ${mgrStatus.kind}`}>{mgrStatus.text}</span>
              )}
            </div>

            {filteredAliases.length === 0 ? (
              <div className="packet-empty">
                {sourceAliases.length === 0 ? (
                  <>
                    No saved source aliases yet. Click the <strong>✎</strong> icon beside any
                    source in the Packets table, pick one from <strong>Seen Sources</strong> above,
                    or import a JSON list. Saved automatically to your browser.
                  </>
                ) : (
                  <>No saved aliases match &ldquo;{mgrFilter}&rdquo;.</>
                )}
              </div>
            ) : (
              <table className="packet-table">
                <thead>
                  <tr>
                    <th>Alias</th>
                    <th>Raw Source</th>
                    <th>Protocol</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAliases.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <span className={`source-alias-badge color-${a.color}`}>{a.alias}</span>
                      </td>
                      <td className="mono">{a.sourceKey}</td>
                      <td>
                        <span className="device-meta mono">
                          {a.protocol === 'all' ? 'ALL' : formatProtocolLabel(a.protocol)}
                        </span>
                      </td>
                      <td className="summary-cell device-meta">{a.notes || '—'}</td>
                      <td>
                        <div className="alias-row-actions">
                          {isFull && (
                            <button
                              type="button"
                              className="btn-tiny"
                              title="Filter packet stream to this source"
                              onClick={() => {
                                setUseRegex(false);
                                setSearchQuery(a.sourceKey);
                                setProtocolFilter(a.protocol === 'all' ? 'all' : a.protocol);
                                setView('packets');
                              }}
                            >
                              Filter
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-tiny"
                            onClick={() => {
                              setMgrEditId(a.id);
                              setMgrSourceKey(a.sourceKey);
                              setMgrAliasName(a.alias);
                              setMgrProtocol(a.protocol);
                              setMgrColor(a.color);
                              setMgrNotes(a.notes);
                              mgrAliasInputRef.current?.focus();
                            }}
                          >
                            Edit
                          </button>
                          {onDeleteSourceAlias && (
                            <button
                              type="button"
                              className="btn-tiny btn-stop"
                              aria-label={`Delete alias ${a.alias}`}
                              onClick={() => onDeleteSourceAlias(a.id)}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          )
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

      {/* Mobile Floating Filter FAB (Screen 09) */}
      {isMobile && isFull && view === 'packets' && !mobileInspectorOpen && (
        <button
          type="button"
          className={`m-pkt-filter-fab ${activeMobileFilterCount > 0 ? 'has-active' : ''}`}
          onClick={() => setMobileFilterOpen(true)}
          aria-label="Open packet filters and search"
        >
          <span>⚡ Filter</span>
          {activeMobileFilterCount > 0 && (
            <span className="m-pkt-filter-badge">{activeMobileFilterCount}</span>
          )}
        </button>
      )}

      {/* Mobile Filter & Search Bottom Sheet (Screen 10) */}
      {isMobile && isFull && mobileFilterOpen && (
        <div
          className="m-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Filter and search packets"
          onClick={() => setMobileFilterOpen(false)}
        >
          <div className="m-filter-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-grabber-row">
              <span className="m-sheet-grabber" />
            </div>
            <div className="m-modal-header">
              <h2>Filter &amp; Search</h2>
              <div className="m-filter-head-actions">
                <button
                  type="button"
                  className="m-pill-done-btn"
                  onClick={() => {
                    setProtocolFilter('all');
                    setSearchQuery('');
                    setMatchesOnly(false);
                    setUseRegex(false);
                    setTimelineWindowIdx(1);
                  }}
                >
                  Reset
                </button>
                <button
                  type="button"
                  className="m-pill-apply-btn"
                  onClick={() => setMobileFilterOpen(false)}
                >
                  Apply
                </button>
              </div>
            </div>

            {/* Search + Regex Toggle */}
            <div className="m-filter-search-row">
              <input
                type="text"
                className={`m-filter-search-input ${regexError ? 'invalid' : ''}`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  useRegex
                    ? 'Regex pattern (e.g. FL\\d{3}|SW1A)…'
                    : 'Search text, alias, postcode…'
                }
                aria-label="Search decoded packets"
              />
              <button
                type="button"
                className={`m-filter-regex-btn mono ${useRegex ? 'active' : ''}`}
                onClick={() => setUseRegex((r) => !r)}
                aria-pressed={useRegex}
                title="Toggle regular expression search"
              >
                .*
              </button>
            </div>
            {regexError && <div className="packet-regex-err">Invalid regex: {regexError}</div>}

            {/* Arrival Timeline Window Selector (Moved from timeline bar) */}
            <div className="m-card-eyebrow">ARRIVAL TIMELINE WINDOW</div>
            <div className="m-seg-grid cols-4 mono" role="group" aria-label="Timeline window">
              {TIMELINE_WINDOW_OPTIONS.map((opt, idx) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`m-seg-pill ${timelineWindowIdx === idx ? 'active' : ''}`}
                  onClick={() => setTimelineWindowIdx(idx)}
                >
                  Last {opt.label}
                </button>
              ))}
            </div>

            {/* Protocols */}
            <div className="m-card-eyebrow">PROTOCOLS</div>
            <div className="m-region-grid">
              <button
                type="button"
                className={`m-seg-pill ${protocolFilter === 'all' ? 'active' : ''}`}
                onClick={() => setProtocolFilter('all')}
              >
                All ({packets.length})
              </button>
              {protocolCounts.map(([proto, count]) => (
                <button
                  key={proto}
                  type="button"
                  className={`m-seg-pill ${protocolFilter === proto ? 'active' : ''}`}
                  onClick={() => setProtocolFilter((cur) => (cur === proto ? 'all' : proto))}
                >
                  {formatProtocolLabel(proto)} ({count})
                </button>
              ))}
            </div>

            {/* Highlight Extractors Toggle Switches */}
            <div className="m-card-eyebrow" style={{ marginTop: 6 }}>
              HIGHLIGHT EXTRACTORS
            </div>
            <div className="m-toggle-list">
              {EXTRACTOR_CATEGORIES.map((cat) => {
                const on = isCategoryEnabled(cat.id);
                const count = categoryCounts[cat.id];
                const icon =
                  cat.id === 'coordinate'
                    ? '📍'
                    : cat.id === 'postal'
                      ? '📮'
                      : cat.id === 'date'
                        ? '📅'
                        : '🕒';
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className="m-toggle-row"
                    onClick={() => toggleCategory(cat.id)}
                    aria-pressed={on}
                  >
                    <span>
                      {icon} {cat.label}
                      {count > 0 ? ` (${count})` : ''}
                    </span>
                    <span className={`m-switch cat-${cat.id} ${on ? 'on' : ''}`}>
                      <span className="m-switch-thumb" />
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                className="m-toggle-row highlight"
                onClick={() => setMatchesOnly((m) => !m)}
                aria-pressed={matchesOnly}
              >
                <span>Only show packets with matches</span>
                <span className={`m-switch ${matchesOnly ? 'on' : ''}`}>
                  <span className="m-switch-thumb" />
                </span>
              </button>
            </div>

            {/* Persistent IndexedDB Packet Log Controls on Mobile */}
            {packetLogPrefs && onUpdatePacketLogPrefs && (
              <>
                <div className="m-card-eyebrow" style={{ marginTop: 8 }}>
                  PERSISTENT PACKET LOG (INDEXEDDB · {storedPacketCount.toLocaleString()} SAVED)
                </div>
                <div className="m-toggle-list">
                  <button
                    type="button"
                    className="m-toggle-row"
                    disabled={!indexedDbAvailable}
                    onClick={() => onUpdatePacketLogPrefs({ enabled: !packetLogPrefs.enabled })}
                    aria-pressed={packetLogPrefs.enabled}
                  >
                    <span>Auto-Save packets across sessions</span>
                    <span className={`m-switch ${packetLogPrefs.enabled ? 'on cat-coordinate' : ''}`}>
                      <span className="m-switch-thumb" />
                    </span>
                  </button>
                  <button
                    type="button"
                    className="m-toggle-row"
                    disabled={!packetLogPrefs.enabled}
                    onClick={() =>
                      onUpdatePacketLogPrefs({ excludeAdsb: !packetLogPrefs.excludeAdsb })
                    }
                    aria-pressed={packetLogPrefs.excludeAdsb}
                  >
                    <span>Exclude ADS-B (1090 MHz)</span>
                    <span className={`m-switch ${packetLogPrefs.excludeAdsb ? 'on' : ''}`}>
                      <span className="m-switch-thumb" />
                    </span>
                  </button>
                </div>

                <div className="m-seg-grid mono" style={{ gridTemplateColumns: 'repeat(5, 1fr)' }}>
                  {PACKET_LOG_RETENTION_OPTIONS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`m-seg-pill ${packetLogPrefs.maxPackets === n ? 'active' : ''}`}
                      onClick={() => onUpdatePacketLogPrefs({ maxPackets: n })}
                    >
                      {n / 1000}k
                    </button>
                  ))}
                </div>

                {logImportStatus && <div className="packet-log-status">{logImportStatus}</div>}

                <div className="m-alias-io-row">
                  {onExportFullPacketLog && (
                    <button
                      type="button"
                      className="m-btn secondary"
                      disabled={storedPacketCount === 0 && packets.length === 0}
                      onClick={onExportFullPacketLog}
                    >
                      Export JSONL
                    </button>
                  )}
                  {onImportPacketLog && (
                    <button
                      type="button"
                      className="m-btn secondary"
                      onClick={() => packetLogFileInputRef.current?.click()}
                    >
                      Import Log
                    </button>
                  )}
                  {onClearPacketLogDb && storedPacketCount > 0 && (
                    <button
                      type="button"
                      className="m-btn danger"
                      onClick={() => {
                        onClearPacketLogDb();
                        setLogImportStatus('Cleared IndexedDB packet log.');
                      }}
                    >
                      Purge DB
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Mobile Full-Screen Drill-In Packet Inspector (Screen 11) */}
      {isMobile && isFull && mobileInspectorOpen && selectedPacket && (() => {
        const pkt = selectedPacket;
        const resolved = aliasLookup.resolve(pkt.sourceLabel, pkt.protocol);
        const extracted = matchesByPacketId.get(pkt.id) ?? [];
        const messageText =
          typeof pkt.details['Message Text'] === 'string' && pkt.details['Message Text'].trim().length > 0
            ? pkt.details['Message Text']
            : pkt.summary;
        const phyText =
          pkt.phyLabel ?? `SF${pkt.sf}/${pkt.bandwidthHz / 1000}k · ${pkt.codingRate}`;
        const detailEntries = Object.entries(pkt.details).filter(
          ([k, v]) => k !== 'Message Text' && v !== null && v !== undefined && String(v).trim() !== '',
        );

        return (
          <div
            className="m-inspector-screen"
            role="dialog"
            aria-modal="true"
            aria-label="Packet Inspector"
          >
            <div className="m-inspector-topbar">
              <button
                type="button"
                className="m-inspector-back"
                onClick={() => {
                  setInlineAliasOpen(false);
                  setMobileInspectorOpen(false);
                }}
              >
                ‹ Back
              </button>
              <strong className="m-inspector-title">Packet Inspector</strong>
              <button
                type="button"
                className="m-inspector-copy"
                onClick={() => handleCopy('mobile-msg', messageText || pkt.payloadHex)}
              >
                {copiedKey === 'mobile-msg' ? 'Copied ✓' : 'Copy'}
              </button>
            </div>

            <div className="m-inspector-scroll">
              {/* Card 1: Source Header & Quick Alias */}
              <section className="m-card m-insp-source-card">
                <div className="m-insp-source-meta">
                  <span className={`proto-pill proto-${pkt.protocol}`}>
                    {formatProtocolLabel(pkt.protocol)}
                  </span>
                  <span className="mono m-insp-ts">
                    {formatTime(pkt.timestampMs)} ·{' '}
                    {(pkt.freqHz / 1_000_000).toFixed(pkt.protocol === 'adsb' ? 1 : 4)} MHz
                  </span>
                </div>
                <div className="m-insp-source-row">
                  <div className="m-insp-source-names">
                    <div className="m-insp-primary-name">
                      {resolved ? (
                        <span className={`source-alias-badge color-${resolved.color}`}>
                          {resolved.alias}
                        </span>
                      ) : (
                        <span className="mono">{pkt.sourceLabel}</span>
                      )}
                    </div>
                    {resolved && (
                      <div className="m-insp-raw-id mono">Raw: {pkt.sourceLabel}</div>
                    )}
                    {resolved?.notes && (
                      <div className="m-insp-notes">{resolved.notes}</div>
                    )}
                  </div>
                  {onUpsertSourceAlias && pkt.sourceLabel && (
                    <button
                      type="button"
                      className="m-seg-pill active"
                      onClick={() =>
                        inlineAliasOpen ? setInlineAliasOpen(false) : openInlineAliasForPacket(pkt)
                      }
                    >
                      {inlineAliasOpen ? 'Cancel' : resolved ? '✎ Edit Alias' : '+ Alias'}
                    </button>
                  )}
                </div>

                {inlineAliasOpen && (
                  <form
                    className="alias-inline-form"
                    onSubmit={(e) => handleSaveInlineAlias(e, pkt)}
                  >
                    <div className="alias-form-row">
                      <input
                        type="text"
                        className="alias-input"
                        value={inlineAliasName}
                        onChange={(e) => setInlineAliasName(e.target.value)}
                        placeholder="Alias name"
                        aria-label="Source alias name"
                        autoFocus
                      />
                      <select
                        className="alias-select"
                        value={inlineAliasScope}
                        onChange={(e) => setInlineAliasScope(e.target.value)}
                        aria-label="Alias protocol scope"
                      >
                        <option value={pkt.protocol}>{formatProtocolLabel(pkt.protocol)} only</option>
                        <option value="all">All protocols</option>
                      </select>
                    </div>
                    <div className="alias-form-row">
                      <input
                        type="text"
                        className="alias-input"
                        value={inlineAliasNotes}
                        onChange={(e) => setInlineAliasNotes(e.target.value)}
                        placeholder="Optional notes…"
                        aria-label="Source alias notes"
                      />
                      <div className="alias-color-row">
                        {SOURCE_ALIAS_COLORS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className={`alias-color-dot ${inlineAliasColor === c.id ? 'active' : ''}`}
                            style={{ background: c.swatch }}
                            onClick={() => setInlineAliasColor(c.id)}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="alias-form-actions">
                      <button
                        type="submit"
                        className="m-btn sm primary"
                        disabled={!inlineAliasName.trim()}
                      >
                        Save Alias
                      </button>
                      {resolved && onDeleteSourceAlias && (
                        <button
                          type="button"
                          className="m-btn sm danger"
                          onClick={() => {
                            onDeleteSourceAlias(resolved.id);
                            setInlineAliasOpen(false);
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </form>
                )}
              </section>

              {/* Card 2: Full Decoded Message */}
              <section className="m-card">
                <div className="m-card-eyebrow">DECODED MESSAGE</div>
                <div className="m-insp-message">
                  {renderHighlightedText(messageText, 'Message Text')}
                </div>
              </section>

              {/* Card 3: Actionable Extracted Entities */}
              {extracted.length > 0 && (
                <section className="m-card">
                  <div className="m-card-eyebrow">EXTRACTED ENTITIES</div>
                  <div className="m-insp-entities">
                    {extracted.map((m, idx) => {
                      const isGeo = m.category === 'coordinate' || m.category === 'postal';
                      const icon =
                        m.category === 'coordinate'
                          ? '📍'
                          : m.category === 'postal'
                            ? '📮'
                            : m.category === 'date'
                              ? '📅'
                              : '🕒';
                      const key = `m-ext-${idx}-${m.value}`;
                      return isGeo && onFocusRadar ? (
                        <button
                          key={key}
                          type="button"
                          className={`m-insp-entity-row cat-${m.category}`}
                          onClick={() => {
                            setMobileInspectorOpen(false);
                            onFocusRadar(pkt);
                          }}
                        >
                          <span className="mono">
                            {icon} {m.normalized ?? m.value}
                          </span>
                          <span className="m-insp-entity-cta">Open on Map →</span>
                        </button>
                      ) : (
                        <button
                          key={key}
                          type="button"
                          className={`m-insp-entity-row cat-${m.category}`}
                          onClick={() => handleCopy(key, m.normalized ?? m.value)}
                        >
                          <span className="mono">
                            {icon} {m.value}
                            {m.normalized && m.normalized !== m.value ? ` (${m.normalized})` : ''}
                          </span>
                          <span className="m-insp-entity-cta">
                            {copiedKey === key ? 'Copied ✓' : 'Copy'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Card 4: RF & Protocol Details */}
              <section className="m-card">
                <div className="m-card-eyebrow">RF &amp; PROTOCOL DETAILS</div>
                <div className="m-radar-metrics-grid mono">
                  <div className="m-radar-metric-box">
                    <span>SNR</span>
                    <strong className="accent">+{pkt.snrDb.toFixed(1)} dB</strong>
                  </div>
                  <div className="m-radar-metric-box">
                    <span>PHY / RATE</span>
                    <strong>{phyText}</strong>
                  </div>
                  <div className="m-radar-metric-box">
                    <span>CRC / FEC</span>
                    <strong className={pkt.crcValid === false ? 'warn' : ''}>
                      {pkt.crcValid === null ? 'NONE' : pkt.crcValid ? 'OK ✓' : 'BAD'}
                    </strong>
                  </div>
                </div>
                {detailEntries.length > 0 && (
                  <div className="m-insp-kv-list">
                    {detailEntries.map(([k, v]) => (
                      <div key={k} className="m-insp-kv">
                        <span>{k}</span>
                        <strong className="mono">
                          {typeof v === 'string' ? renderHighlightedText(v, k) : String(v)}
                        </strong>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Card 5: Raw Hex & Burst Export */}
              <section className="m-card">
                <div className="m-insp-hex-head">
                  <div className="m-card-eyebrow">RAW HEX PAYLOAD</div>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => handleCopy('mobile-hex', pkt.payloadHex)}
                  >
                    {copiedKey === 'mobile-hex' ? 'Copied' : 'Copy Hex'}
                  </button>
                </div>
                <div className="inspector-hex mono">{pkt.payloadHex}</div>
                {pkt.burstId && hasSavedBurst(pkt.burstId) && (
                  <button
                    type="button"
                    className="m-btn secondary"
                    onClick={() => onExportBurst(pkt.burstId!)}
                  >
                    Save IQ Burst JSON
                  </button>
                )}
              </section>
            </div>
          </div>
        );
      })()}
    </section>
  );
};

export const PacketConsole = memo(PacketConsoleInner);
