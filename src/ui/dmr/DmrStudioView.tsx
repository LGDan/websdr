import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatDmrClipFilename,
  type DmrVoiceClip,
} from '../../decoders/dmr/dmrAudioRecorder';
import {
  lookupAmateurDmrCountry,
  makeDmrBookKey,
  parseDmrContactsImport,
  resolveDmrLabel,
  serializeDmrContactsJson,
  type DmrBookLabels,
  type DmrContact,
  type DmrEntityKind,
} from '../../decoders/dmr/dmrBook';
import type {
  DmrAudioFocus,
  DmrDecoderConfig,
  DmrLiveState,
  DmrTier3ActiveTraffic,
  DmrTier3Grant,
  DmrTier3LcnPlan,
  DmrTransmissionRecord,
  DmrVoiceSlotFilter,
} from '../../decoders/types';
import {
  SOURCE_ALIAS_COLORS,
  type SourceAliasColor,
} from '../../sdr/sourceAliasesStore';
import { ToggleSwitch } from '../controls/ToggleSwitch';
import { DmrHelpModal } from './DmrHelpModal';
import { DmrTimeline } from './DmrTimeline';
import {
  DmrVisualizerCanvas,
  type DmrLiveWaveBuffer,
} from './DmrVisualizerCanvas';

type StudioTab = 'conversations' | 'radios' | 'recordings' | 'contacts';

const COLOR_HEX: Record<SourceAliasColor, string> = {
  cyan: '#22d3ee',
  emerald: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  rose: '#fb7185',
  slate: '#94a3b8',
};

const DMR_LAYOUT_STORAGE_KEY = 'websdr.dmr.layout.v1';
const DEFAULT_STAGE_H = 186;
const DEFAULT_TIMELINE_H = 132;
const DEFAULT_LCN_PLAN: DmrTier3LcnPlan = { baseMhz: '', refLcn: '0', stepKhz: '12.5' };

function loadDmrLayout(): { stageH: number; timelineH: number } {
  try {
    const raw = localStorage.getItem(DMR_LAYOUT_STORAGE_KEY);
    if (!raw) return { stageH: DEFAULT_STAGE_H, timelineH: DEFAULT_TIMELINE_H };
    const p = JSON.parse(raw) as Partial<{ stageH: number; timelineH: number }>;
    const stageH =
      typeof p.stageH === 'number' && Number.isFinite(p.stageH)
        ? Math.max(110, Math.min(380, Math.round(p.stageH)))
        : DEFAULT_STAGE_H;
    const timelineH =
      typeof p.timelineH === 'number' && Number.isFinite(p.timelineH)
        ? Math.max(84, Math.min(360, Math.round(p.timelineH)))
        : DEFAULT_TIMELINE_H;
    return { stageH, timelineH };
  } catch {
    return { stageH: DEFAULT_STAGE_H, timelineH: DEFAULT_TIMELINE_H };
  }
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatAge(ms: number, nowMs: number): string {
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function initialsOf(label: string | null, id: number | null): string {
  if (label && label.trim().length > 0) {
    const parts = label.trim().split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return label.trim().slice(0, 2).toUpperCase();
  }
  if (id !== null) return String(id).slice(-2);
  return 'DM';
}

function makeConversationKey(tx: {
  dstIsGroup: boolean;
  dstId: number | null;
  srcId: number | null;
  timeslot: 1 | 2;
}): string {
  if (tx.dstIsGroup && tx.dstId !== null) return `tg:${tx.dstId}`;
  if (!tx.dstIsGroup && tx.dstId !== null && tx.srcId !== null) {
    const a = Math.min(tx.srcId, tx.dstId);
    const b = Math.max(tx.srcId, tx.dstId);
    return `priv:${a}-${b}`;
  }
  if (tx.dstId !== null) return `dst:${tx.dstId}`;
  return `ts:${tx.timeslot}`;
}

export interface DmrStudioViewProps {
  dmrConfig: DmrDecoderConfig;
  dmrState: DmrLiveState | null;
  dmrBook: DmrBookLabels;
  dmrContacts: readonly DmrContact[];
  dmrRecording: boolean;
  dmrClips: readonly DmrVoiceClip[];
  dmrTransmissions: readonly DmrTransmissionRecord[];
  dmrTier3TrunkTrack: boolean;
  dmrTier3Plan: DmrTier3LcnPlan;
  dmrTier3Plans?: Record<string, DmrTier3LcnPlan>;
  dmrExtraTsccFreqsHz?: readonly number[];
  dmrTier3Traffics: readonly DmrTier3ActiveTraffic[];
  dmrAudioFocus: DmrAudioFocus;
  liveWaveRef: React.MutableRefObject<DmrLiveWaveBuffer>;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  audioVolume: number;
  audioMuted: boolean;
  onUpdateDmrConfig: (partial: Partial<DmrDecoderConfig>) => void;
  onChangeDmrVoiceSlot: (slot: DmrVoiceSlotFilter) => void;
  onChangeDmrAudioFocus: (focus: DmrAudioFocus) => void;
  onToggleDmrRecording: () => void;
  onDeleteDmrClip: (id: string) => void;
  onClearDmrClips: () => void;
  onClearDmr: () => void;
  onTuneDmrBand: (freqHz?: number) => void;
  onRunDmrLoopback: () => void;
  onToggleDmrTier3TrunkTrack: (enabled: boolean) => void;
  onUpdateDmrTier3Plan: (partial: Partial<DmrTier3LcnPlan>, siteKey?: string) => void;
  onAddDmrTscc?: (freqHz: number) => void;
  onRemoveDmrTscc?: (freqHz: number) => void;
  onFollowDmrTier3Grant: (
    grant: DmrTier3Grant,
    freqHz: number,
    siteLabel?: string | null,
  ) => void;
  onReleaseDmrTier3Traffic: (channelKey?: string) => void;
  onUpsertDmrContact: (draft: {
    kind: DmrEntityKind;
    id: number;
    alias: string;
    color?: SourceAliasColor;
    notes?: string;
  }) => void;
  onDeleteDmrContact: (key: string) => void;
  onImportDmrContacts: (contacts: readonly DmrContact[]) => void;
  onOpenRadar?: () => void;
}

export const DmrStudioView: React.FC<DmrStudioViewProps> = ({
  dmrConfig,
  dmrState,
  dmrBook,
  dmrContacts,
  dmrRecording,
  dmrClips,
  dmrTransmissions,
  dmrTier3TrunkTrack,
  dmrTier3Plan,
  dmrTier3Plans = {},
  dmrExtraTsccFreqsHz = [],
  dmrTier3Traffics,
  dmrAudioFocus,
  liveWaveRef,
  centerFreqHz,
  vfoOffsetHz,
  sampleRateHz,
  audioVolume,
  audioMuted,
  onUpdateDmrConfig,
  onChangeDmrVoiceSlot,
  onChangeDmrAudioFocus,
  onToggleDmrRecording,
  onDeleteDmrClip,
  onClearDmrClips,
  onClearDmr,
  onTuneDmrBand,
  onRunDmrLoopback,
  onToggleDmrTier3TrunkTrack,
  onUpdateDmrTier3Plan,
  onAddDmrTscc,
  onRemoveDmrTscc,
  onFollowDmrTier3Grant,
  onReleaseDmrTier3Traffic,
  onUpsertDmrContact,
  onDeleteDmrContact,
  onImportDmrContacts,
  onOpenRadar,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTab>('conversations');
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [convFilterKey, setConvFilterKey] = useState<string | null>(null);
  const [t3PlanOpen, setT3PlanOpen] = useState(false);
  const [selectedSiteKey, setSelectedSiteKey] = useState<string | null>(null);
  const [newTsccMhz, setNewTsccMhz] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);

  // Persisted resizable heights for Visualizer & Multidimensional Timeline
  const [stageHeightPx, setStageHeightPx] = useState<number>(() => loadDmrLayout().stageH);
  const [timelineHeightPx, setTimelineHeightPx] = useState<number>(() => loadDmrLayout().timelineH);
  const [resizingTarget, setResizingTarget] = useState<'stage' | 'timeline' | null>(null);
  const dragStateRef = useRef<{ target: 'stage' | 'timeline'; startY: number; startH: number } | null>(
    null,
  );

  useEffect(() => {
    try {
      localStorage.setItem(
        DMR_LAYOUT_STORAGE_KEY,
        JSON.stringify({ stageH: stageHeightPx, timelineH: timelineHeightPx }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [stageHeightPx, timelineHeightPx]);

  const startResize = (target: 'stage' | 'timeline', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startH = target === 'stage' ? stageHeightPx : timelineHeightPx;
    dragStateRef.current = { target, startY: e.clientY, startH };
    setResizingTarget(target);
  };

  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    if (!d) return;
    const nextH = d.startH + (e.clientY - d.startY);
    if (d.target === 'stage') {
      setStageHeightPx(Math.max(110, Math.min(380, Math.round(nextH))));
    } else {
      setTimelineHeightPx(Math.max(84, Math.min(360, Math.round(nextH))));
    }
  };

  const endResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
    setResizingTarget(null);
  };

  // Audio playback state for recorded DMR clips
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const [playingClipId, setPlayingClipId] = useState<string | null>(null);

  // Radios tab filters
  const [radioQuery, setRadioQuery] = useState('');
  const [radioSort, setRadioSort] = useState<'recent' | 'calls' | 'id'>('recent');

  // Recordings tab filters
  const [clipQuery, setClipQuery] = useState('');

  // Contacts tab state
  const [contactFilter, setContactFilter] = useState<'all' | 'radio' | 'tg'>('all');
  const [contactQuery, setContactQuery] = useState('');
  const [editingContact, setEditingContact] = useState<{
    kind: DmrEntityKind;
    idText: string;
    alias: string;
    color: SourceAliasColor;
    notes: string;
  } | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Periodic tick for relative "last seen" labels
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  // Sync HTMLAudioElement volume / mute with master app controls
  useEffect(() => {
    const el = clipAudioRef.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, audioVolume));
    el.muted = audioMuted;
  }, [audioVolume, audioMuted]);

  useEffect(() => {
    return () => {
      if (clipAudioRef.current) {
        clipAudioRef.current.pause();
        clipAudioRef.current = null;
      }
    };
  }, []);

  const contactByKey = useMemo(() => {
    const m = new Map<string, DmrContact>();
    for (const c of dmrContacts) m.set(c.key, c);
    return m;
  }, [dmrContacts]);

  const clipById = useMemo(() => {
    const m = new Map<string, DmrVoiceClip>();
    for (const c of dmrClips) m.set(c.id, c);
    return m;
  }, [dmrClips]);

  const tunedFreqHz = centerFreqHz + vfoOffsetHz;

  const detectedSites = useMemo(() => {
    if (dmrState?.tier3Sites && dmrState.tier3Sites.length > 0) {
      return dmrState.tier3Sites.filter((s) => s.detected);
    }
    return dmrState?.tier3?.detected ? [dmrState.tier3] : [];
  }, [dmrState?.tier3Sites, dmrState?.tier3]);

  const activeSiteObj = useMemo(() => {
    if (detectedSites.length === 0) return null;
    if (selectedSiteKey) {
      const hit = detectedSites.find(
        (s) => (s.siteLabel ?? s.channelKey ?? 'site') === selectedSiteKey,
      );
      if (hit) return hit;
    }
    return detectedSites[0];
  }, [detectedSites, selectedSiteKey]);

  const activeSitePlanKey = activeSiteObj?.siteLabel ?? 'default';
  const activeSitePlan: DmrTier3LcnPlan =
    dmrTier3Plans[activeSitePlanKey] ?? dmrTier3Plan ?? DEFAULT_LCN_PLAN;

  const resolveT3GrantFreqHz = (
    lpcn: number,
    absoluteTxHz: number | null,
    plan: DmrTier3LcnPlan = activeSitePlan,
  ): number | null => {
    if (absoluteTxHz !== null && Number.isFinite(absoluteTxHz) && absoluteTxHz > 0) {
      return absoluteTxHz;
    }
    const baseMhz = Number.parseFloat(plan.baseMhz);
    const refLcn = Number.parseInt(plan.refLcn || '0', 10);
    const stepKhz = Number.parseFloat(plan.stepKhz || '12.5');
    if (
      !Number.isFinite(baseMhz) ||
      baseMhz <= 0 ||
      !Number.isFinite(refLcn) ||
      !Number.isFinite(stepKhz) ||
      stepKhz <= 0
    ) {
      return null;
    }
    return Math.round(baseMhz * 1e6 + (lpcn - refLcn) * stepKhz * 1e3);
  };

  const handleTogglePlayClip = (clip: DmrVoiceClip) => {
    if (playingClipId === clip.id && clipAudioRef.current) {
      clipAudioRef.current.pause();
      clipAudioRef.current.currentTime = 0;
      setPlayingClipId(null);
      return;
    }
    if (clipAudioRef.current) {
      clipAudioRef.current.pause();
    }
    const audio = new Audio(clip.blobUrl);
    audio.volume = Math.max(0, Math.min(1, audioVolume));
    audio.muted = audioMuted;
    audio.onended = () => setPlayingClipId(null);
    audio.onerror = () => setPlayingClipId(null);
    clipAudioRef.current = audio;
    setPlayingClipId(clip.id);
    void audio.play().catch(() => setPlayingClipId(null));
  };

  const handleDownloadClip = (clip: DmrVoiceClip, srcLabel: string | null) => {
    const a = document.createElement('a');
    a.href = clip.blobUrl;
    a.download = formatDmrClipFilename(clip, srcLabel);
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const openContactEditor = (kind: DmrEntityKind, id: number, defaultAlias = '') => {
    const existing = contactByKey.get(makeDmrBookKey(kind, id));
    setEditingContact({
      kind,
      idText: String(id),
      alias: existing?.alias ?? defaultAlias,
      color: existing?.color ?? (kind === 'tg' ? 'violet' : 'cyan'),
      notes: existing?.notes ?? '',
    });
    setActiveTab('contacts');
  };

  const handleSaveContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingContact) return;
    const id = Number.parseInt(editingContact.idText.trim(), 10);
    if (!Number.isFinite(id) || id < 0) return;
    onUpsertDmrContact({
      kind: editingContact.kind,
      id,
      alias: editingContact.alias,
      color: editingContact.color,
      notes: editingContact.notes,
    });
    setEditingContact(null);
  };

  const handleExportContacts = () => {
    const json = serializeDmrContactsJson(dmrContacts);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `websdr-dmr-contacts-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    const text = await file.text();
    const res = parseDmrContactsImport(text);
    if (!res.ok) {
      setImportNotice(`Import failed: ${res.error}`);
      return;
    }
    onImportDmrContacts(res.contacts);
    setImportNotice(`Imported ${res.contacts.length} contact${res.contacts.length === 1 ? '' : 's'} (synced with Packet Aliases).`);
  };

  const handleSelectTimelineTx = (tx: DmrTransmissionRecord) => {
    setSelectedTxId(tx.id);
    setActiveTab('conversations');
    setConvFilterKey(null);
    if (tx.clipId) {
      const clip = clipById.get(tx.clipId);
      if (clip) handleTogglePlayClip(clip);
    }
  };

  // Group transmissions into conversations (ordered by most recent activity)
  const conversations = useMemo(() => {
    interface ConvGroup {
      key: string;
      dstIsGroup: boolean;
      dstId: number | null;
      title: string;
      subTitle: string;
      color: string;
      active: boolean;
      lastActivityMs: number;
      participants: Set<number>;
      items: DmrTransmissionRecord[];
    }
    const map = new Map<string, ConvGroup>();
    for (const tx of dmrTransmissions) {
      const key = makeConversationKey(tx);
      let g = map.get(key);
      if (!g) {
        const dstContact =
          tx.dstId !== null
            ? contactByKey.get(makeDmrBookKey(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId))
            : undefined;
        const dstLabel = resolveDmrLabel(
          tx.dstIsGroup ? 'tg' : 'radio',
          tx.dstId,
          dmrBook,
        );
        const title = tx.dstIsGroup
          ? dstLabel
            ? `${dstLabel}`
            : tx.dstId !== null
              ? `Talkgroup ${tx.dstId}`
              : `Timeslot ${tx.timeslot}`
          : dstLabel
            ? `Private · ${dstLabel}`
            : tx.dstId !== null
              ? `Private · ${tx.dstId}`
              : `Timeslot ${tx.timeslot}`;
        const subTitle = tx.dstIsGroup
          ? tx.dstId !== null
            ? `TG ${tx.dstId}`
            : `TS${tx.timeslot}`
          : tx.dstId !== null
            ? `Direct / Private ID ${tx.dstId}`
            : `TS${tx.timeslot}`;
        g = {
          key,
          dstIsGroup: tx.dstIsGroup,
          dstId: tx.dstId,
          title,
          subTitle,
          color: dstContact ? COLOR_HEX[dstContact.color] : tx.dstIsGroup ? '#a78bfa' : '#38bdf8',
          active: false,
          lastActivityMs: tx.endedAtMs,
          participants: new Set<number>(),
          items: [],
        };
        map.set(key, g);
      }
      g.items.push(tx);
      if (tx.active) g.active = true;
      if (tx.endedAtMs > g.lastActivityMs) g.lastActivityMs = tx.endedAtMs;
      if (tx.srcId !== null) g.participants.add(tx.srcId);
    }

    const list = Array.from(map.values()).sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return b.lastActivityMs - a.lastActivityMs;
    });
    if (convFilterKey) {
      const filtered = list.filter((c) => c.key === convFilterKey);
      if (filtered.length > 0) return filtered;
    }
    return list;
  }, [dmrTransmissions, contactByKey, dmrBook, convFilterKey]);

  // Filtered & sorted seen radios
  const seenRadiosFiltered = useMemo(() => {
    const raw = dmrState?.seenRadios ?? [];
    const q = radioQuery.trim().toLowerCase();
    const filtered = q
      ? raw.filter((r) => {
          const contact = contactByKey.get(makeDmrBookKey('radio', r.id));
          const hay = `${r.id} ${contact?.alias ?? ''} ${r.talkerAlias ?? ''} ${contact?.notes ?? ''}`.toLowerCase();
          return hay.includes(q);
        })
      : [...raw];

    filtered.sort((a, b) => {
      if (radioSort === 'calls') return b.callsCount - a.callsCount || b.lastSeenMs - a.lastSeenMs;
      if (radioSort === 'id') return a.id - b.id;
      return b.lastSeenMs - a.lastSeenMs;
    });
    return filtered;
  }, [dmrState?.seenRadios, radioQuery, radioSort, contactByKey]);

  // Filtered clips
  const filteredClips = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    if (!q) return dmrClips;
    return dmrClips.filter((clip) => {
      const src = resolveDmrLabel('radio', clip.srcId, dmrBook, clip.talkerAlias) ?? '';
      const dst = resolveDmrLabel(clip.dstIsGroup ? 'tg' : 'radio', clip.dstId, dmrBook) ?? '';
      const hay = `${clip.srcId ?? ''} ${clip.dstId ?? ''} ${src} ${dst} ts${clip.timeslot} cc${clip.colorCode}`.toLowerCase();
      return hay.includes(q);
    });
  }, [dmrClips, clipQuery, dmrBook]);

  // Filtered contacts + unaliased heard quick-picks
  const filteredContacts = useMemo(() => {
    const q = contactQuery.trim().toLowerCase();
    return dmrContacts.filter((c) => {
      if (contactFilter !== 'all' && c.kind !== contactFilter) return false;
      if (!q) return true;
      return `${c.id} ${c.alias} ${c.notes}`.toLowerCase().includes(q);
    });
  }, [dmrContacts, contactFilter, contactQuery]);

  const unaliasedQuickPicks = useMemo(() => {
    const picks: { kind: DmrEntityKind; id: number; hint: string }[] = [];
    const seen = new Set<string>();
    for (const r of dmrState?.seenRadios ?? []) {
      const k = makeDmrBookKey('radio', r.id);
      if (!contactByKey.has(k) && !seen.has(k)) {
        seen.add(k);
        picks.push({ kind: 'radio', id: r.id, hint: r.talkerAlias ?? `${r.callsCount}×` });
      }
      if (r.lastDstId !== null && r.lastDstIsGroup) {
        const tgK = makeDmrBookKey('tg', r.lastDstId);
        if (!contactByKey.has(tgK) && !seen.has(tgK)) {
          seen.add(tgK);
          picks.push({ kind: 'tg', id: r.lastDstId, hint: 'TG' });
        }
      }
    }
    return picks.slice(0, 10);
  }, [dmrState?.seenRadios, contactByKey]);

  const radioCallCountById = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of dmrState?.seenRadios ?? []) m.set(r.id, r.callsCount);
    return m;
  }, [dmrState?.seenRadios]);

  const isTier3 = detectedSites.length > 0;
  const isSpeaking = Boolean(dmrState?.voiceAudioActive);
  const activeSpeakerTraffic = useMemo(
    () =>
      dmrTier3Traffics.find((t) => t.channelKey === dmrState?.activeAudioChannelKey) ??
      dmrTier3Traffics[0] ??
      null,
    [dmrTier3Traffics, dmrState?.activeAudioChannelKey],
  );
  const activeSpeakerDesc = useMemo(() => {
    if (!isSpeaking) return null;
    if (dmrState?.activeAudioSource === 'traffic' && activeSpeakerTraffic) {
      return `TCH LCN ${activeSpeakerTraffic.lpcn} · TS${dmrState.activeAudioSlot ?? activeSpeakerTraffic.timeslot}`;
    }
    if (dmrState?.activeAudioSlot) {
      return `CC · TS${dmrState.activeAudioSlot}`;
    }
    return 'LIVE AUDIO';
  }, [isSpeaking, dmrState?.activeAudioSource, dmrState?.activeAudioSlot, activeSpeakerTraffic]);

  return (
    <div className="dmr-studio-view">
      {/* Studio Top Bar */}
      <div className="dmr-studio-header">
        <div className="dmr-studio-title-group">
          <div className="dmr-studio-heading">
            <span className={`dmr-mode-pill ${isTier3 ? 'tier3' : 'tier2'}`}>
              {detectedSites.length > 1
                ? `TIER III · ${detectedSites.length} SITES`
                : isTier3
                  ? `TIER III TSCC${detectedSites[0]?.siteLabel ? ` · ${detectedSites[0].siteLabel}` : ''}`
                  : 'DMR TIER II'}
            </span>
            <span className="mono dmr-studio-freq">
              {(tunedFreqHz / 1_000_000).toFixed(4)} MHz
            </span>
            {dmrState?.colorCode !== null && dmrState?.colorCode !== undefined && (
              <span className="mono dmr-studio-meta-pill">CC {dmrState.colorCode}</span>
            )}
            {dmrState?.active && (
              <span className="mono dmr-studio-meta-pill">
                SNR +{dmrState.snrDb.toFixed(1)} dB
              </span>
            )}
            {isSpeaking ? (
              <span className="dmr-speaking-pill">
                <span className="dmr-speaking-dot" />
                {activeSpeakerDesc}
              </span>
            ) : (
              <span className="dmr-standby-pill">
                {dmrConfig.enabled ? (dmrState?.active ? 'LOCKED' : 'LISTENING') : 'OFF'}
              </span>
            )}
          </div>
        </div>

        <div className="dmr-studio-controls">
          <ToggleSwitch
            checked={dmrConfig.enabled}
            onChange={(enabled) => onUpdateDmrConfig({ enabled })}
            onLabel="DMR On"
            offLabel="Off"
            ariaLabel="Enable DMR decoder"
          />

          <div className="dmr-studio-slot-seg" role="group" aria-label="Live voice slot">
            {(
              [
                { id: 'off', label: 'Mute' },
                { id: 'any', label: 'Auto' },
                { id: 'ts1', label: 'TS1' },
                { id: 'ts2', label: 'TS2' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`dmr-seg-btn ${dmrConfig.voiceSlot === opt.id ? 'active' : ''}`}
                onClick={() => onChangeDmrVoiceSlot(opt.id)}
                title={
                  opt.id === 'any'
                    ? 'Single-speaker sticky voice playback (no channel mixing)'
                    : `Play live DMR AMBE+2 voice on ${opt.label}`
                }
              >
                {opt.label}
              </button>
            ))}
          </div>

          <ToggleSwitch
            checked={dmrTier3TrunkTrack}
            onChange={onToggleDmrTier3TrunkTrack}
            onLabel="Auto-Follow"
            offLabel="Follow"
            ariaLabel="Enable Tier III dual-tap auto-follow"
          />

          <button
            type="button"
            className={`btn-tiny ${dmrRecording ? 'btn-rec-active' : ''}`}
            onClick={onToggleDmrRecording}
            title={
              dmrRecording
                ? 'Stop recording DMR voice clips'
                : 'Arm recording of every unencrypted DMR voice transmission'
            }
          >
            {dmrRecording ? '■ Recording' : '● Record'}
          </button>

          <button
            type="button"
            className="btn-tiny"
            onClick={onClearDmr}
            title="Clear DMR live session, heard radios, and transmission history"
          >
            Reset
          </button>

          <button
            type="button"
            className="btn-tiny"
            onClick={() => setHelpOpen(true)}
            title="Open DMR Studio guide, how DMR works, and acronym glossary"
            aria-label="Open DMR Studio help guide"
          >
            ? Guide
          </button>
        </div>
      </div>

      {/* Hero Animated Stage + Resizable Grab Handles + Multidimensional Timeline */}
      <div className="dmr-studio-hero">
        <DmrVisualizerCanvas
          dmrState={dmrState}
          dmrEnabled={dmrConfig.enabled}
          dmrBook={dmrBook}
          dmrContacts={dmrContacts}
          dmrTier3Traffics={dmrTier3Traffics}
          dmrAudioFocus={dmrAudioFocus}
          transmissions={dmrTransmissions}
          liveWaveRef={liveWaveRef}
          tunedFreqHz={tunedFreqHz}
          heightPx={stageHeightPx}
          onSelectConversationKey={(key) => {
            setConvFilterKey((prev) => (prev === key ? null : key));
            setActiveTab('conversations');
          }}
        />

        {/* Resizable Horizontal Grab Handle #1: Visualizer Height */}
        <div
          className={`dmr-resize-handle ${resizingTarget === 'stage' ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize DMR visualizer height"
          tabIndex={0}
          title="Drag vertically to resize visualizer · Double-click to reset"
          onPointerDown={(e) => startResize('stage', e)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => setStageHeightPx(DEFAULT_STAGE_H)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setStageHeightPx((h) => Math.max(110, h - 12));
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setStageHeightPx((h) => Math.min(380, h + 12));
            }
          }}
        >
          <span className="dmr-resize-grip" aria-hidden="true" />
          {resizingTarget === 'stage' && (
            <span className="dmr-resize-readout mono">{stageHeightPx} px</span>
          )}
        </div>

        <DmrTimeline
          transmissions={dmrTransmissions}
          dmrState={dmrState}
          dmrTier3Traffics={dmrTier3Traffics}
          dmrAudioFocus={dmrAudioFocus}
          dmrBook={dmrBook}
          dmrContacts={dmrContacts}
          selectedTxId={selectedTxId}
          viewportHeightPx={timelineHeightPx}
          onSelectTransmission={handleSelectTimelineTx}
          onChangeAudioFocus={onChangeDmrAudioFocus}
        />

        {/* Resizable Horizontal Grab Handle #2: Timeline Height */}
        <div
          className={`dmr-resize-handle ${resizingTarget === 'timeline' ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize DMR transmission timeline height"
          tabIndex={0}
          title="Drag vertically to resize transmission timeline · Double-click to reset"
          onPointerDown={(e) => startResize('timeline', e)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => setTimelineHeightPx(DEFAULT_TIMELINE_H)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setTimelineHeightPx((h) => Math.max(84, h - 12));
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setTimelineHeightPx((h) => Math.min(360, h + 12));
            }
          }}
        >
          <span className="dmr-resize-grip" aria-hidden="true" />
          {resizingTarget === 'timeline' && (
            <span className="dmr-resize-readout mono">{timelineHeightPx} px</span>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="dmr-studio-tabs" role="tablist" aria-label="DMR Studio sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'conversations'}
          className={`dmr-studio-tab ${activeTab === 'conversations' ? 'active' : ''}`}
          onClick={() => setActiveTab('conversations')}
        >
          Conversations
          {conversations.length > 0 && <span className="tab-count">{conversations.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'radios'}
          className={`dmr-studio-tab ${activeTab === 'radios' ? 'active' : ''}`}
          onClick={() => setActiveTab('radios')}
        >
          Radios
          {(dmrState?.seenRadios.length ?? 0) > 0 && (
            <span className="tab-count">{dmrState?.seenRadios.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'recordings'}
          className={`dmr-studio-tab ${activeTab === 'recordings' ? 'active' : ''}`}
          onClick={() => setActiveTab('recordings')}
        >
          Recordings
          {dmrClips.length > 0 && <span className="tab-count">{dmrClips.length}</span>}
          {dmrRecording && <span className="dmr-rec-dot" />}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'contacts'}
          className={`dmr-studio-tab ${activeTab === 'contacts' ? 'active' : ''}`}
          onClick={() => setActiveTab('contacts')}
        >
          Contacts
          {dmrContacts.length > 0 && <span className="tab-count">{dmrContacts.length}</span>}
        </button>
      </div>

      {/* Main Content Area */}
      <div className="dmr-studio-body">
        {activeTab === 'conversations' && (
          <div className="dmr-conv-layout">
            {/* Left: Grouped Conversation Cards */}
            <div className="dmr-conv-main">
              {convFilterKey && (
                <div className="dmr-filter-banner">
                  <span>Filtered to selected channel from visualizer</span>
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => setConvFilterKey(null)}
                  >
                    Show all ×
                  </button>
                </div>
              )}

              {conversations.length === 0 ? (
                <div className="dmr-empty-panel">
                  <div className="dmr-empty-title">No DMR conversations captured yet</div>
                  <p className="dmr-empty-sub">
                    Enable DMR and tune a 12.5 kHz Tier II repeater or Tier III control channel.
                    Voice overs will group cleanly by Talkgroup / Private Call with isolated
                    single-channel speaker playback and one-click WAV replay.
                  </p>
                  <div className="dmr-empty-actions">
                    {!dmrConfig.enabled && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => onUpdateDmrConfig({ enabled: true })}
                      >
                        Enable DMR Decoder
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={onRunDmrLoopback}
                    >
                      Run Test DMR Burst
                    </button>
                  </div>
                </div>
              ) : (
                <div className="dmr-conv-list">
                  {conversations.map((conv) => (
                    <section
                      key={conv.key}
                      className={`dmr-conv-card ${conv.active ? 'is-live' : ''}`}
                    >
                      <header className="dmr-conv-card-head">
                        <div className="dmr-conv-card-title">
                          <span
                            className="dmr-color-dot"
                            style={{ backgroundColor: conv.color }}
                          />
                          <div>
                            <strong>{conv.title}</strong>
                            <span className="mono dmr-conv-sub">
                              {conv.subTitle} · {conv.participants.size} radio
                              {conv.participants.size === 1 ? '' : 's'} · {conv.items.length} over
                              {conv.items.length === 1 ? '' : 's'}
                            </span>
                          </div>
                        </div>
                        <div className="dmr-conv-head-right">
                          {conv.active && <span className="dmr-live-chip">LIVE</span>}
                          {conv.dstId !== null && (() => {
                            const privateRadioIds = conv.dstIsGroup
                              ? []
                              : Array.from(new Set([conv.dstId, ...conv.participants])).sort(
                                  (a, b) => a - b,
                                );
                            const isPinned = conv.dstIsGroup
                              ? dmrAudioFocus.mode === 'tg' && dmrAudioFocus.tgId === conv.dstId
                              : dmrAudioFocus.mode === 'private' &&
                                dmrAudioFocus.radioIds.length === privateRadioIds.length &&
                                privateRadioIds.every((id, i) => dmrAudioFocus.radioIds[i] === id);
                            return (
                              <button
                                type="button"
                                className={`btn-tiny ${isPinned ? 'btn-play' : ''}`}
                                onClick={() => {
                                  if (isPinned) {
                                    onChangeDmrAudioFocus({ mode: 'auto' });
                                  } else if (conv.dstIsGroup) {
                                    onChangeDmrAudioFocus({
                                      mode: 'tg',
                                      tgId: conv.dstId!,
                                      label: conv.title,
                                    });
                                  } else {
                                    onChangeDmrAudioFocus({
                                      mode: 'private',
                                      radioIds: privateRadioIds,
                                      label: conv.title,
                                    });
                                  }
                                }}
                                title={
                                  isPinned
                                    ? 'Unpin audio focus (return to Auto)'
                                    : conv.dstIsGroup
                                      ? `Pin live speaker audio to ${conv.title} while other channels keep recording`
                                      : `Pin live speaker audio to both sides of ${conv.title} (${privateRadioIds.join(' ↔ ')})`
                                }
                              >
                                {isPinned ? '📌 Pinned' : '📌 Listen'}
                              </button>
                            );
                          })()}
                          {conv.dstId !== null && (
                            <button
                              type="button"
                              className="fav-icon-btn"
                              onClick={() =>
                                openContactEditor(
                                  conv.dstIsGroup ? 'tg' : 'radio',
                                  conv.dstId!,
                                  resolveDmrLabel(
                                    conv.dstIsGroup ? 'tg' : 'radio',
                                    conv.dstId,
                                    dmrBook,
                                  ) ?? '',
                                )
                              }
                              title={`Rename ${conv.dstIsGroup ? 'Talkgroup' : 'Radio'} ${conv.dstId}`}
                            >
                              ✎
                            </button>
                          )}
                        </div>
                      </header>

                      <div className="dmr-overs-list">
                        {conv.items.slice(0, 12).map((tx) => {
                          const srcContact =
                            tx.srcId !== null
                              ? contactByKey.get(makeDmrBookKey('radio', tx.srcId))
                              : undefined;
                          const srcLabel = resolveDmrLabel(
                            'radio',
                            tx.srcId,
                            dmrBook,
                            tx.talkerAlias,
                          );
                          const country = lookupAmateurDmrCountry(tx.srcId);
                          const clip = tx.clipId ? clipById.get(tx.clipId) ?? null : null;
                          const isPlaying = clip !== null && playingClipId === clip.id;
                          const durSec = Math.max(0.1, (tx.endedAtMs - tx.startedAtMs) / 1000);
                          const avatarColor = srcContact
                            ? COLOR_HEX[srcContact.color]
                            : tx.source === 'traffic'
                              ? '#34d399'
                              : '#22d3ee';

                          return (
                            <div
                              key={tx.id}
                              className={`dmr-over-row ${tx.active ? 'is-live' : ''} ${selectedTxId === tx.id ? 'is-selected' : ''}`}
                              onClick={() => setSelectedTxId(tx.id)}
                            >
                              <div
                                className="dmr-avatar"
                                style={{
                                  borderColor: avatarColor,
                                  color: avatarColor,
                                }}
                              >
                                {initialsOf(srcLabel, tx.srcId)}
                              </div>

                              <div className="dmr-over-body">
                                <div className="dmr-over-top">
                                  <span className="dmr-over-caller">
                                    {srcLabel ?? (tx.srcId !== null ? `Radio ${tx.srcId}` : 'Voice')}
                                  </span>
                                  {tx.srcId !== null && srcLabel && (
                                    <span className="mono dmr-over-id">{tx.srcId}</span>
                                  )}
                                  {country && <span className="dmr-country-pill">{country}</span>}
                                  {tx.encrypted && (
                                    <span className="dmr-sec-pill enc">ENC</span>
                                  )}
                                  {tx.isSpeakingLive && tx.active && (
                                    <span className="dmr-speaking-mini">🔊 ON AIR</span>
                                  )}
                                </div>
                                <div className="dmr-over-meta mono">
                                  <span>
                                    {tx.siteLabel ? `${tx.siteLabel} · ` : ''}
                                    {tx.source === 'traffic' && tx.lpcn !== null
                                      ? `TCH LCN ${tx.lpcn} · TS${tx.timeslot}`
                                      : `TS${tx.timeslot} · CC${tx.colorCode}`}
                                  </span>
                                  <span>{tx.active ? 'LIVE' : `${durSec.toFixed(1)}s`}</span>
                                  <span>{formatClock(tx.startedAtMs)}</span>
                                </div>
                              </div>

                              <div className="dmr-over-actions">
                                {clip && (
                                  <>
                                    <button
                                      type="button"
                                      className={`dmr-clip-play ${isPlaying ? 'playing' : ''}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleTogglePlayClip(clip);
                                      }}
                                      title={isPlaying ? 'Stop playback' : 'Play recorded over'}
                                    >
                                      {isPlaying ? '■' : '▶'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-tiny"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDownloadClip(clip, srcLabel);
                                      }}
                                      title="Download 16-bit WAV"
                                    >
                                      WAV
                                    </button>
                                  </>
                                )}
                                {tx.srcId !== null && (
                                  <button
                                    type="button"
                                    className="fav-icon-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openContactEditor('radio', tx.srcId!, srcLabel ?? '');
                                    }}
                                    title={`Edit contact for Radio ${tx.srcId}`}
                                  >
                                    ✎
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}

              {/* Recent SMS / Short Data strip */}
              {dmrState && dmrState.recentMessages.length > 0 && (
                <section className="dmr-side-card">
                  <div className="card-header">
                    <h4>Decoded SMS / Short Data ({dmrState.recentMessages.length})</h4>
                  </div>
                  <div className="dmr-sms-list">
                    {dmrState.recentMessages.slice(0, 8).map((m) => {
                      const sender = resolveDmrLabel('radio', m.srcId, dmrBook) ?? `${m.srcId}`;
                      return (
                        <div key={m.id} className="dmr-sms-item">
                          <span className="mono dmr-sms-from">
                            {formatClock(m.timestampMs)} · TS{m.timeslot} {sender}:
                          </span>{' '}
                          <span className="dmr-sms-text">{m.text}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>

            {/* Right Rail: Stable Parallel RF Channels Card, Live Slots, Tier III Matrix, Quick Bands */}
            <aside className="dmr-conv-rail">
              {/* Always-present Parallel RF Channels Card (zero layout shift!) */}
              <div className="dmr-side-card">
                <div className="card-header">
                  <h4>
                    Parallel RF Channels{' '}
                    <span className="mono accent-text">
                      ({dmrTier3Traffics.length}/6 TCH)
                    </span>
                  </h4>
                  <div className="dmr-toolbar-actions">
                    {dmrAudioFocus.mode !== 'auto' && (
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => onChangeDmrAudioFocus({ mode: 'auto' })}
                        title="Return live audio focus to Auto"
                      >
                        Auto Focus
                      </button>
                    )}
                    {dmrTier3Traffics.length > 0 && (
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => onReleaseDmrTier3Traffic()}
                        title="Release all active traffic channel taps"
                      >
                        Release All
                      </button>
                    )}
                  </div>
                </div>

                {dmrTier3Traffics.length === 0 ? (
                  <div className="dmr-parallel-empty mono">
                    CC locked on {(tunedFreqHz / 1e6).toFixed(4)} MHz · Up to 6 simultaneous in-span
                    LCN traffic taps decode &amp; record in parallel when grants arrive.
                  </div>
                ) : (
                  <div className="dmr-parallel-ch-list">
                    {dmrTier3Traffics.map((tr) => {
                      const isSpeaker =
                        dmrState?.voiceAudioActive &&
                        dmrState.activeAudioChannelKey === tr.channelKey &&
                        dmrState.activeAudioSlot === tr.timeslot;
                      const isPinned =
                        dmrAudioFocus.mode === 'channel' &&
                        dmrAudioFocus.channelKey === tr.channelKey;
                      const chLabel =
                        tr.lpcn < 4095
                          ? `${tr.siteLabel ? `${tr.siteLabel} · ` : ''}LCN ${tr.lpcn} · TS${tr.timeslot}`
                          : `${tr.siteLabel ? `${tr.siteLabel} · ` : ''}${(tr.freqHz / 1e6).toFixed(4)} · TS${tr.timeslot}`;
                      return (
                        <div
                          key={tr.channelKey}
                          className={`dmr-parallel-ch-row ${isSpeaker ? 'speaking' : ''} ${isPinned ? 'pinned' : ''}`}
                        >
                          <div className="dmr-parallel-ch-info">
                            <div className="dmr-parallel-ch-title mono">
                              <span
                                className={`dmr-t3-live-dot ${isSpeaker ? 'speaking' : ''}`}
                                aria-hidden="true"
                              />
                              {chLabel} · {(tr.freqHz / 1e6).toFixed(4)} MHz
                              {tr.manual ? ' · Locked' : ''}
                              {isSpeaker ? ' 🔊' : ''}
                            </div>
                            <div className="dmr-parallel-ch-sub mono">
                              {resolveDmrLabel('radio', tr.srcId, dmrBook) ?? tr.srcId} →{' '}
                              {resolveDmrLabel(tr.dstIsGroup ? 'tg' : 'radio', tr.dstId, dmrBook) ??
                                `${tr.dstIsGroup ? 'TG ' : ''}${tr.dstId}`}
                            </div>
                          </div>
                          <div className="dmr-toolbar-actions">
                            <button
                              type="button"
                              className={`btn-tiny ${isPinned ? 'btn-play' : ''}`}
                              onClick={() => {
                                if (isPinned) {
                                  onChangeDmrAudioFocus({ mode: 'auto' });
                                } else {
                                  onChangeDmrAudioFocus({
                                    mode: 'channel',
                                    channelKey: tr.channelKey,
                                    slot: tr.timeslot,
                                    label: chLabel,
                                  });
                                }
                              }}
                              title={isPinned ? 'Unpin audio' : `Pin speaker to ${chLabel}`}
                            >
                              {isPinned ? '📌' : 'Listen'}
                            </button>
                            <button
                              type="button"
                              className="fav-icon-btn danger"
                              onClick={() => onReleaseDmrTier3Traffic(tr.channelKey)}
                              title={`Release ${chLabel}`}
                              aria-label={`Release ${chLabel}`}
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

              {/* Live Timeslot 1 & 2 Monitor */}
              <div className="dmr-side-card">
                <div className="card-header">
                  <h4>RF Timeslots (Main VFO)</h4>
                  <span className="mono device-meta">
                    {dmrState?.framesDecoded ?? 0} bursts · {dmrState?.voiceFramesDecoded ?? 0} voice
                  </span>
                </div>
                <div className="dmr-slots-grid">
                  {([1, 2] as const).map((slotNum) => {
                    const info = slotNum === 1 ? dmrState?.slot1 ?? null : dmrState?.slot2 ?? null;
                    const srcLabel = info
                      ? resolveDmrLabel('radio', info.srcId, dmrBook, info.talkerAlias)
                      : null;
                    const dstLabel = info
                      ? resolveDmrLabel(info.dstIsGroup ? 'tg' : 'radio', info.dstId, dmrBook)
                      : null;
                    const isOwner =
                      dmrState?.voiceAudioActive &&
                      dmrState.activeAudioSource === 'cc' &&
                      dmrState.activeAudioSlot === slotNum;
                    return (
                      <div
                        key={slotNum}
                        className={`dmr-slot-card ${info?.active ? 'is-live' : info ? 'has-data' : ''}`}
                      >
                        <div className="dmr-slot-top">
                          <span className="dmr-slot-title mono">
                            TS{slotNum}
                            {info ? ` · CC${info.colorCode}` : ''}
                            {isOwner ? ' 🔊' : ''}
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
                              {srcLabel ?? info.srcId ?? '—'} →{' '}
                              {dstLabel ?? `${info.dstIsGroup ? 'TG ' : ''}${info.dstId ?? '—'}`}
                            </div>
                          </>
                        ) : (
                          <div className="dmr-slot-empty">Waiting for 4-FSK sync…</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Multi-TSCC Tier III Sites & Per-Site LCN Map / Grants Card */}
              <div className="dmr-side-card">
                <div className="card-header">
                  <h4>
                    Tier III TSCC Sites{' '}
                    <span className="mono accent-text">
                      ({detectedSites.length} locked · {dmrExtraTsccFreqsHz.length}/4 extra)
                    </span>
                  </h4>
                  <div className="dmr-toolbar-actions">
                    {onAddDmrTscc && (
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => onAddDmrTscc(tunedFreqHz)}
                        disabled={
                          dmrExtraTsccFreqsHz.length >= 4 ||
                          dmrExtraTsccFreqsHz.some((f) => Math.abs(f - tunedFreqHz) <= 3_500)
                        }
                        title="Pin current Main VFO frequency as a persistent background TSCC so you can tune to another TSCC"
                      >
                        + Pin VFO
                      </button>
                    )}
                    {activeSiteObj && (
                      <button
                        type="button"
                        className="btn-tiny"
                        onClick={() => setT3PlanOpen((v) => !v)}
                      >
                        {t3PlanOpen ? 'Hide LCN' : 'LCN Map'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Add Extra TSCC by Frequency (MHz) */}
                {onAddDmrTscc && (
                  <form
                    className="dmr-tscc-add-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const mhz = Number.parseFloat(newTsccMhz.trim());
                      if (Number.isFinite(mhz) && mhz >= 24 && mhz <= 1766) {
                        onAddDmrTscc(Math.round(mhz * 1_000_000));
                        setNewTsccMhz('');
                      }
                    }}
                  >
                    <input
                      type="text"
                      className="dmr-search-input mono"
                      placeholder="Add extra TSCC MHz (in span)…"
                      value={newTsccMhz}
                      onChange={(e) => setNewTsccMhz(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn-tiny btn-primary"
                      disabled={dmrExtraTsccFreqsHz.length >= 4 || newTsccMhz.trim().length === 0}
                    >
                      + Add TSCC
                    </button>
                  </form>
                )}

                {/* Active & Configured TSCC Site Pills */}
                {(detectedSites.length > 0 || dmrExtraTsccFreqsHz.length > 0) && (
                  <div className="dmr-tscc-pills">
                    {detectedSites.map((site) => {
                      const sKey = site.siteLabel ?? site.channelKey ?? 'site';
                      const isSel = activeSiteObj === site;
                      const isPinnedSite =
                        site.siteLabel !== null &&
                        dmrAudioFocus.mode === 'site' &&
                        dmrAudioFocus.siteLabel === site.siteLabel;
                      const matchingExtraFreq = dmrExtraTsccFreqsHz.find(
                        (f) => Math.abs(f - site.ccFreqHz) <= 4_000,
                      );
                      return (
                        <div
                          key={sKey}
                          className={`dmr-tscc-pill locked ${isSel ? 'selected' : ''}`}
                        >
                          <button
                            type="button"
                            className="dmr-tscc-pill-main mono"
                            onClick={() => setSelectedSiteKey(sKey)}
                            title={`Inspect ${site.siteLabel ?? 'TSCC'} (${(site.ccFreqHz / 1e6).toFixed(4)} MHz)`}
                          >
                            <span className="dmr-t3-live-dot" aria-hidden="true" />
                            <strong>{site.siteLabel ?? 'TSCC'}</strong>
                            <span>{(site.ccFreqHz / 1e6).toFixed(4)}</span>
                          </button>
                          {site.siteLabel && (
                            <button
                              type="button"
                              className={`dmr-tscc-pill-act ${isPinnedSite ? 'active' : ''}`}
                              onClick={() => {
                                if (isPinnedSite) {
                                  onChangeDmrAudioFocus({ mode: 'auto' });
                                } else {
                                  onChangeDmrAudioFocus({
                                    mode: 'site',
                                    siteLabel: site.siteLabel!,
                                    label: `Site ${site.siteLabel}`,
                                  });
                                }
                              }}
                              title={
                                isPinnedSite
                                  ? `Unpin audio from ${site.siteLabel}`
                                  : `Pin live audio to ${site.siteLabel}`
                              }
                            >
                              📌
                            </button>
                          )}
                          {matchingExtraFreq !== undefined && onRemoveDmrTscc && (
                            <button
                              type="button"
                              className="dmr-tscc-pill-act danger"
                              onClick={() => onRemoveDmrTscc(matchingExtraFreq)}
                              title={`Remove extra TSCC ${(matchingExtraFreq / 1e6).toFixed(4)} MHz`}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {/* Show extra TSCCs that are configured but not yet locked */}
                    {dmrExtraTsccFreqsHz
                      .filter(
                        (f) => !detectedSites.some((s) => Math.abs(s.ccFreqHz - f) <= 4_000),
                      )
                      .map((f) => {
                        const inSpan = Math.abs(f - centerFreqHz) <= sampleRateHz * 0.46;
                        return (
                          <div key={f} className="dmr-tscc-pill">
                            <span className="dmr-tscc-pill-main mono">
                              <span>{(f / 1e6).toFixed(4)} MHz</span>
                              <span className="device-meta">
                                {inSpan ? 'searching' : 'out of span'}
                              </span>
                            </span>
                            {onRemoveDmrTscc && (
                              <button
                                type="button"
                                className="dmr-tscc-pill-act danger"
                                onClick={() => onRemoveDmrTscc(f)}
                                title={`Remove extra TSCC ${(f / 1e6).toFixed(4)} MHz`}
                              >
                                ×
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}

                {activeSiteObj ? (
                  <>
                    <div className="dmr-t3-meta-grid mono">
                      <div className="dmr-t3-meta-item">
                        <span>Model</span>
                        <strong>
                          {activeSiteObj.model ?? '—'} · Net {activeSiteObj.netId ?? '—'} / Site{' '}
                          {activeSiteObj.siteId ?? '—'}
                        </strong>
                      </div>
                      <div className="dmr-t3-meta-item">
                        <span>SysCode</span>
                        <strong>
                          {activeSiteObj.sysCodeHex ?? '—'} ({activeSiteObj.par ?? '—'})
                        </strong>
                      </div>
                      <div className="dmr-t3-meta-item">
                        <span>Service</span>
                        <strong>
                          {activeSiteObj.serviceFunction ?? '—'}
                          {activeSiteObj.regRequired ? ' · Reg' : ''}
                        </strong>
                      </div>
                      <div className="dmr-t3-meta-item">
                        <span>TSCC</span>
                        <strong>
                          {activeSiteObj.alohaCount} Aloha · {activeSiteObj.grantCount} Grants
                        </strong>
                      </div>
                    </div>

                    {t3PlanOpen && (
                      <div className="dmr-t3-plan-row">
                        <label className="dmr-t3-plan-field">
                          <span>Base MHz ({activeSiteObj.siteLabel ?? 'Site'})</span>
                          <input
                            type="text"
                            className="mono"
                            placeholder="e.g. 140.000"
                            value={activeSitePlan.baseMhz}
                            onChange={(e) =>
                              onUpdateDmrTier3Plan(
                                { baseMhz: e.target.value },
                                activeSitePlanKey,
                              )
                            }
                          />
                        </label>
                        <label className="dmr-t3-plan-field">
                          <span>Ref LCN</span>
                          <input
                            type="text"
                            className="mono"
                            placeholder="0"
                            value={activeSitePlan.refLcn}
                            onChange={(e) =>
                              onUpdateDmrTier3Plan(
                                { refLcn: e.target.value },
                                activeSitePlanKey,
                              )
                            }
                          />
                        </label>
                        <label className="dmr-t3-plan-field">
                          <span>Step kHz</span>
                          <input
                            type="text"
                            className="mono"
                            placeholder="12.5"
                            value={activeSitePlan.stepKhz}
                            onChange={(e) =>
                              onUpdateDmrTier3Plan(
                                { stepKhz: e.target.value },
                                activeSitePlanKey,
                              )
                            }
                          />
                        </label>
                      </div>
                    )}

                    {activeSiteObj.activeGrants.length > 0 ? (
                      <div className="dmr-t3-grants">
                        {activeSiteObj.activeGrants.slice(0, 12).map((g) => {
                          const srcLabel = resolveDmrLabel('radio', g.srcId, dmrBook);
                          const dstLabel = resolveDmrLabel(
                            g.dstIsGroup ? 'tg' : 'radio',
                            g.dstId,
                            dmrBook,
                          );
                          const targetFreqHz = resolveT3GrantFreqHz(
                            g.lpcn,
                            g.txFreqHz,
                            activeSitePlan,
                          );
                          const inSpan =
                            targetFreqHz !== null &&
                            Math.abs(targetFreqHz - centerFreqHz) <= sampleRateHz * 0.46;
                          const followedTap = dmrTier3Traffics.find(
                            (t) =>
                              t.grantId === g.id ||
                              (targetFreqHz !== null && Math.abs(t.freqHz - targetFreqHz) <= 500),
                          );
                          const isFollowing = Boolean(followedTap);
                          const isManualFollow = Boolean(followedTap?.manual);
                          return (
                            <div
                              key={g.id}
                              className={`dmr-t3-grant-row ${g.cleared ? 'cleared' : ''} ${g.emergency ? 'emergency' : ''} ${isFollowing ? 'following' : ''}`}
                            >
                              <div className="dmr-t3-grant-main">
                                <div className="dmr-t3-grant-ids mono">
                                  {srcLabel ?? g.srcId} →{' '}
                                  {dstLabel ?? `${g.dstIsGroup ? 'TG ' : ''}${g.dstId}`}
                                </div>
                                <div className="dmr-t3-grant-sub mono">
                                  LCN {g.lpcn} · TS{g.timeslot} · {g.callType.split(' ')[0]}
                                  {g.emergency ? ' · EMERG' : ''}
                                  {g.cleared ? ' · Cleared' : ''}
                                  {targetFreqHz !== null
                                    ? ` · ${(targetFreqHz / 1e6).toFixed(4)} MHz`
                                    : ''}
                                </div>
                              </div>
                              {targetFreqHz !== null && (
                                <button
                                  type="button"
                                  className={`btn-tiny ${isFollowing ? 'btn-play' : ''}`}
                                  onClick={() =>
                                    onFollowDmrTier3Grant(
                                      g,
                                      targetFreqHz,
                                      activeSiteObj.siteLabel,
                                    )
                                  }
                                  title={
                                    isManualFollow
                                      ? `Locked onto ${(targetFreqHz / 1e6).toFixed(4)} MHz — click to unfollow`
                                      : isFollowing
                                        ? `Auto-following ${(targetFreqHz / 1e6).toFixed(4)} MHz — click to keep locked until you unfollow`
                                        : inSpan
                                          ? `Follow ${(targetFreqHz / 1e6).toFixed(4)} MHz and stay locked until you click Unfollow`
                                          : `Retune Main VFO to ${(targetFreqHz / 1e6).toFixed(4)} MHz (outside current span)`
                                  }
                                >
                                  {isManualFollow
                                    ? 'Unfollow'
                                    : isFollowing
                                      ? 'Pin Live'
                                      : inSpan
                                        ? 'Follow'
                                        : 'Tune'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="monitor-empty">
                        Monitoring {activeSiteObj.siteLabel ?? 'TSCC'} for channel grants…
                      </div>
                    )}

                    {activeSiteObj.adjacentSites.length > 0 && (
                      <div className="dmr-t3-adj-list mono">
                        {activeSiteObj.adjacentSites.map((adj) => (
                          <span key={adj.sysCodeHex} className="dmr-t3-adj-pill">
                            Adj {adj.siteLabel}
                            {adj.lpcn !== null ? ` LCN ${adj.lpcn}` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="dmr-parallel-empty mono">
                    Tune a Tier III Control Channel or add extra in-span TSCC frequencies above to
                    monitor multiple trunked sites simultaneously.
                  </div>
                )}
              </div>

              {/* Quick Tune Bands & Test */}
              <div className="dmr-side-card">
                <div className="card-header">
                  <h4>Quick DMR Bands</h4>
                  <button type="button" className="btn-tiny" onClick={onRunDmrLoopback}>
                    Test DMR
                  </button>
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
                      type="button"
                      className="btn-chip"
                      onClick={() => onTuneDmrBand(b.freqHz)}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* RADIOS TAB */}
        {activeTab === 'radios' && (
          <div className="dmr-tab-pane">
            <div className="dmr-pane-toolbar">
              <input
                type="search"
                className="dmr-search-input"
                placeholder="Search heard Radio ID, alias, or notes…"
                value={radioQuery}
                onChange={(e) => setRadioQuery(e.target.value)}
              />
              <div className="dmr-studio-slot-seg">
                {(
                  [
                    { id: 'recent', label: 'Recent' },
                    { id: 'calls', label: 'Most Active' },
                    { id: 'id', label: 'ID' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`dmr-seg-btn ${radioSort === s.id ? 'active' : ''}`}
                    onClick={() => setRadioSort(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {seenRadiosFiltered.length === 0 ? (
              <div className="dmr-empty-panel">
                <div className="dmr-empty-title">No radios heard yet</div>
                <p className="dmr-empty-sub">
                  As DMR radios key up on either the Main VFO or Dual-Tap traffic channel, their
                  cards will appear here with call counts, Talker Aliases, GPS fixes, and quick
                  contact saving.
                </p>
              </div>
            ) : (
              <div className="dmr-radio-grid">
                {seenRadiosFiltered.map((r) => {
                  const contact = contactByKey.get(makeDmrBookKey('radio', r.id));
                  const displayName = contact?.alias || r.talkerAlias || `Radio ${r.id}`;
                  const accent = contact ? COLOR_HEX[contact.color] : '#22d3ee';
                  const country = lookupAmateurDmrCountry(r.id);
                  const dstLabel = resolveDmrLabel(
                    r.lastDstIsGroup ? 'tg' : 'radio',
                    r.lastDstId,
                    dmrBook,
                  );
                  return (
                    <article key={r.id} className="dmr-radio-card">
                      <div className="dmr-radio-card-top">
                        <div
                          className="dmr-avatar lg"
                          style={{ borderColor: accent, color: accent }}
                        >
                          {initialsOf(contact?.alias ?? r.talkerAlias, r.id)}
                        </div>
                        <div className="dmr-radio-card-idblock">
                          <div className="dmr-radio-name">{displayName}</div>
                          <div className="dmr-radio-sub mono">
                            <span>ID {r.id}</span>
                            {country && <span className="dmr-country-pill">{country}</span>}
                            {r.talkerAlias && contact?.alias && (
                              <span className="device-meta">TA: {r.talkerAlias}</span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={() =>
                            openContactEditor('radio', r.id, r.talkerAlias ?? '')
                          }
                        >
                          {contact ? 'Edit' : '+ Contact'}
                        </button>
                      </div>

                      <div className="dmr-radio-stats mono">
                        <span>{r.callsCount} calls</span>
                        <span>TS{r.lastTimeslot} · CC{r.lastColorCode}</span>
                        <span>{formatAge(r.lastSeenMs, nowMs)}</span>
                      </div>

                      {r.lastDstId !== null && (
                        <div className="dmr-radio-detail mono">
                          Last →{' '}
                          {dstLabel ?? `${r.lastDstIsGroup ? 'TG ' : ''}${r.lastDstId}`}
                        </div>
                      )}

                      {contact?.notes && (
                        <div className="dmr-radio-notes">{contact.notes}</div>
                      )}

                      {r.lastGps && (
                        <div className="dmr-radio-gps-row mono">
                          <span>
                            GPS {r.lastGps.lat.toFixed(4)}°, {r.lastGps.lon.toFixed(4)}° (
                            {r.lastGps.source})
                          </span>
                          {onOpenRadar && (
                            <button
                              type="button"
                              className="btn-tiny"
                              onClick={onOpenRadar}
                            >
                              Radar ↗
                            </button>
                          )}
                        </div>
                      )}

                      {r.lastText && (
                        <div className="dmr-radio-sms">SMS: “{r.lastText}”</div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* RECORDINGS TAB */}
        {activeTab === 'recordings' && (
          <div className="dmr-tab-pane">
            <div className="dmr-pane-toolbar">
              <input
                type="search"
                className="dmr-search-input"
                placeholder="Filter clips by caller, talkgroup, or timeslot…"
                value={clipQuery}
                onChange={(e) => setClipQuery(e.target.value)}
              />
              <div className="dmr-toolbar-actions">
                <button
                  type="button"
                  className={`btn-tiny ${dmrRecording ? 'btn-rec-active' : ''}`}
                  onClick={onToggleDmrRecording}
                >
                  {dmrRecording ? '■ Stop Recording' : '● Arm Recording'}
                </button>
                {dmrClips.length > 0 && (
                  <button
                    type="button"
                    className="btn-tiny"
                    onClick={() => {
                      clipAudioRef.current?.pause();
                      setPlayingClipId(null);
                      onClearDmrClips();
                    }}
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>

            {filteredClips.length === 0 ? (
              <div className="dmr-empty-panel">
                <div className="dmr-empty-title">
                  {dmrRecording ? 'Recording armed — waiting for voice' : 'No recorded DMR voice clips'}
                </div>
                <p className="dmr-empty-sub">
                  Arm recording to automatically capture each unencrypted DMR over cleanly into
                  isolated 48 kHz WAV clips (Main VFO and Dual-Tap traffic channels are buffered
                  independently so channels never mix).
                </p>
              </div>
            ) : (
              <div className="dmr-recordings-list">
                {filteredClips.map((clip) => {
                  const isPlaying = playingClipId === clip.id;
                  const srcContact =
                    clip.srcId !== null
                      ? contactByKey.get(makeDmrBookKey('radio', clip.srcId))
                      : undefined;
                  const srcLabel = resolveDmrLabel(
                    'radio',
                    clip.srcId,
                    dmrBook,
                    clip.talkerAlias,
                  );
                  const dstLabel = resolveDmrLabel(
                    clip.dstIsGroup ? 'tg' : 'radio',
                    clip.dstId,
                    dmrBook,
                  );
                  return (
                    <div
                      key={clip.id}
                      className={`dmr-rec-card ${isPlaying ? 'playing' : ''}`}
                    >
                      <button
                        type="button"
                        className={`dmr-clip-play lg ${isPlaying ? 'playing' : ''}`}
                        onClick={() => handleTogglePlayClip(clip)}
                        aria-label={isPlaying ? 'Stop clip' : 'Play clip'}
                      >
                        {isPlaying ? '■' : '▶'}
                      </button>

                      <div className="dmr-rec-info">
                        <div className="dmr-rec-title">
                          {srcContact && (
                            <span
                              className="dmr-color-dot"
                              style={{ backgroundColor: COLOR_HEX[srcContact.color] }}
                            />
                          )}
                          <strong>{srcLabel ?? clip.srcId ?? 'Voice'}</strong>
                          <span className="device-meta">→</span>
                          <span>
                            {dstLabel ??
                              `${clip.dstIsGroup ? 'TG ' : ''}${clip.dstId ?? '—'}`}
                          </span>
                        </div>
                        <div className="dmr-rec-meta mono">
                          <span>{(clip.freqHz / 1e6).toFixed(4)} MHz</span>
                          <span>TS{clip.timeslot} · CC{clip.colorCode}</span>
                          <span>{clip.durationSec.toFixed(1)}s</span>
                          <span>{formatClock(clip.timestampMs)}</span>
                        </div>
                      </div>

                      <div className="dmr-rec-actions">
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={() => handleDownloadClip(clip, srcLabel)}
                        >
                          Save WAV
                        </button>
                        <button
                          type="button"
                          className="fav-icon-btn danger"
                          onClick={() => {
                            if (playingClipId === clip.id) {
                              clipAudioRef.current?.pause();
                              setPlayingClipId(null);
                            }
                            onDeleteDmrClip(clip.id);
                          }}
                          title="Delete clip"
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

        {/* CONTACTS TAB */}
        {activeTab === 'contacts' && (
          <div className="dmr-tab-pane">
            <div className="dmr-pane-toolbar">
              <div className="dmr-studio-slot-seg">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'radio', label: 'Radios' },
                    { id: 'tg', label: 'Talkgroups' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`dmr-seg-btn ${contactFilter === f.id ? 'active' : ''}`}
                    onClick={() => setContactFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <input
                type="search"
                className="dmr-search-input"
                placeholder="Search contacts by ID, alias, or notes…"
                value={contactQuery}
                onChange={(e) => setContactQuery(e.target.value)}
              />

              <div className="dmr-toolbar-actions">
                <button
                  type="button"
                  className="btn-tiny btn-primary"
                  onClick={() =>
                    setEditingContact({
                      kind: 'radio',
                      idText: '',
                      alias: '',
                      color: 'cyan',
                      notes: '',
                    })
                  }
                >
                  + Add Contact
                </button>
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => fileInputRef.current?.click()}
                  title="Import JSON or RadioID.net CSV contact list"
                >
                  Import CSV/JSON
                </button>
                <button
                  type="button"
                  className="btn-tiny"
                  disabled={dmrContacts.length === 0}
                  onClick={handleExportContacts}
                >
                  Export JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.csv,.txt"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleImportFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            {importNotice && (
              <div className="dmr-filter-banner">
                <span>{importNotice}</span>
                <button
                  type="button"
                  className="btn-tiny"
                  onClick={() => setImportNotice(null)}
                >
                  ×
                </button>
              </div>
            )}

            {/* Quick-pick recently heard unaliased IDs */}
            {unaliasedQuickPicks.length > 0 && !editingContact && (
              <div className="dmr-quickpicks">
                <span className="device-meta">Heard (unaliased):</span>
                {unaliasedQuickPicks.map((p) => (
                  <button
                    key={`${p.kind}:${p.id}`}
                    type="button"
                    className="btn-chip"
                    onClick={() =>
                      openContactEditor(
                        p.kind,
                        p.id,
                        p.kind === 'radio' && p.hint !== 'TG' && !p.hint.endsWith('×')
                          ? p.hint
                          : '',
                      )
                    }
                  >
                    + {p.kind === 'tg' ? `TG ${p.id}` : `ID ${p.id}`}
                  </button>
                ))}
              </div>
            )}

            {/* Add / Edit Contact Form */}
            {editingContact && (
              <form className="dmr-contact-form" onSubmit={handleSaveContact}>
                <div className="dmr-contact-form-grid">
                  <label className="stack-field">
                    <span>Type</span>
                    <select
                      value={editingContact.kind}
                      onChange={(e) =>
                        setEditingContact({
                          ...editingContact,
                          kind: e.target.value as DmrEntityKind,
                        })
                      }
                    >
                      <option value="radio">Radio ID</option>
                      <option value="tg">Talkgroup (TG)</option>
                    </select>
                  </label>

                  <label className="stack-field">
                    <span>Numeric ID</span>
                    <input
                      type="number"
                      min={0}
                      max={16777215}
                      required
                      className="mono"
                      value={editingContact.idText}
                      onChange={(e) =>
                        setEditingContact({ ...editingContact, idText: e.target.value })
                      }
                    />
                  </label>

                  <label className="stack-field">
                    <span>Alias / Name</span>
                    <input
                      type="text"
                      maxLength={48}
                      required
                      autoFocus
                      value={editingContact.alias}
                      onChange={(e) =>
                        setEditingContact({ ...editingContact, alias: e.target.value })
                      }
                    />
                  </label>

                  <label className="stack-field">
                    <span>Notes</span>
                    <input
                      type="text"
                      maxLength={120}
                      value={editingContact.notes}
                      onChange={(e) =>
                        setEditingContact({ ...editingContact, notes: e.target.value })
                      }
                    />
                  </label>
                </div>

                <div className="dmr-contact-form-foot">
                  <div className="dmr-swatch-row">
                    {SOURCE_ALIAS_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`dmr-swatch-btn ${editingContact.color === c.id ? 'active' : ''}`}
                        style={{ backgroundColor: c.swatch }}
                        onClick={() =>
                          setEditingContact({ ...editingContact, color: c.id })
                        }
                        title={c.label}
                        aria-label={c.label}
                      />
                    ))}
                  </div>
                  <div className="dmr-toolbar-actions">
                    <button
                      type="button"
                      className="btn-tiny"
                      onClick={() => setEditingContact(null)}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="btn-tiny btn-primary">
                      Save Contact
                    </button>
                  </div>
                </div>
              </form>
            )}

            {filteredContacts.length === 0 ? (
              <div className="dmr-empty-panel">
                <div className="dmr-empty-title">No DMR contacts saved</div>
                <p className="dmr-empty-sub">
                  Add Radio IDs or Talkgroups manually, click any heard radio, or import a
                  RadioID.net CSV / JSON list. Contacts sync automatically with Packet Console
                  Source Aliases.
                </p>
              </div>
            ) : (
              <div className="dmr-contacts-grid">
                {filteredContacts.map((c) => {
                  const accent = COLOR_HEX[c.color];
                  const country = c.kind === 'radio' ? lookupAmateurDmrCountry(c.id) : null;
                  const heardCount = c.kind === 'radio' ? radioCallCountById.get(c.id) ?? 0 : 0;
                  return (
                    <article key={c.key} className="dmr-contact-card">
                      <div className="dmr-contact-card-head">
                        <span
                          className="dmr-color-dot"
                          style={{ backgroundColor: accent }}
                        />
                        <div className="dmr-contact-card-title">
                          <strong>{c.alias}</strong>
                          <span className="mono dmr-contact-id">
                            {c.kind === 'tg' ? `TG ${c.id}` : `ID ${c.id}`}
                            {country ? ` · ${country}` : ''}
                            {heardCount > 0 ? ` · ${heardCount}× heard` : ''}
                          </span>
                        </div>
                        <span className={`dmr-kind-pill ${c.kind}`}>
                          {c.kind === 'tg' ? 'TG' : 'RADIO'}
                        </span>
                      </div>
                      {c.notes && <div className="dmr-radio-notes">{c.notes}</div>}
                      <div className="dmr-contact-card-foot">
                        <button
                          type="button"
                          className="btn-tiny"
                          onClick={() =>
                            setEditingContact({
                              kind: c.kind,
                              idText: String(c.id),
                              alias: c.alias,
                              color: c.color,
                              notes: c.notes,
                            })
                          }
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="fav-icon-btn danger"
                          onClick={() => onDeleteDmrContact(c.key)}
                          title="Delete contact"
                        >
                          ×
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <DmrHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
};
