import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DmrAudioFocus,
  DmrLiveState,
  DmrTier3ActiveTraffic,
  DmrTransmissionRecord,
} from '../../decoders/types';
import {
  makeDmrBookKey,
  resolveDmrLabel,
  type DmrBookLabels,
  type DmrContact,
} from '../../decoders/dmr/dmrBook';
import type { SourceAliasColor } from '../../sdr/sourceAliasesStore';

const WINDOW_OPTIONS = [
  { label: '2m', ms: 2 * 60_000, tickMs: 30_000 },
  { label: '5m', ms: 5 * 60_000, tickMs: 60_000 },
  { label: '15m', ms: 15 * 60_000, tickMs: 3 * 60_000 },
  { label: '30m', ms: 30 * 60_000, tickMs: 5 * 60_000 },
] as const;

const COLOR_HEX: Record<SourceAliasColor, string> = {
  cyan: '#22d3ee',
  emerald: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  rose: '#fb7185',
  slate: '#94a3b8',
};

const TG_PALETTE = ['#22d3ee', '#a78bfa', '#34d399', '#38bdf8', '#fb923c', '#f472b6'];
const ROW_H_CSS = 28;

type LaneGroupMode = 'channel' | 'talkgroup' | 'radio' | 'site';

interface TimelineLane {
  id: string;
  label: string;
  sub: string;
  accent: string;
  isTraffic: boolean;
  isSpeaking: boolean;
  isPinned: boolean;
  pinFocus: DmrAudioFocus | null;
}

interface DmrTimelineProps {
  transmissions: readonly DmrTransmissionRecord[];
  dmrState: DmrLiveState | null;
  dmrTier3Traffics: readonly DmrTier3ActiveTraffic[];
  dmrAudioFocus: DmrAudioFocus;
  dmrBook: DmrBookLabels;
  dmrContacts: readonly DmrContact[];
  selectedTxId: string | null;
  /** Optional user-resized viewport height in CSS pixels. */
  viewportHeightPx?: number;
  onSelectTransmission: (tx: DmrTransmissionRecord) => void;
  onChangeAudioFocus: (focus: DmrAudioFocus) => void;
}

interface HitBar {
  tx: DmrTransmissionRecord;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function channelLaneId(channelKey: string, slot: 1 | 2): string {
  return `${channelKey}:${slot}`;
}

function tgLaneId(tx: { dstIsGroup: boolean; dstId: number | null; timeslot: 1 | 2 }): string {
  if (tx.dstIsGroup && tx.dstId !== null) return `tg:${tx.dstId}`;
  if (!tx.dstIsGroup && tx.dstId !== null) return `priv:${tx.dstId}`;
  return `slot:${tx.timeslot}`;
}

function siteLaneId(siteLabel?: string | null): string {
  return siteLabel && siteLabel.trim().length > 0 ? `site:${siteLabel}` : 'site:vfo';
}

function radioLaneId(srcId: number | null): string {
  return srcId !== null && srcId > 0 ? `radio:${srcId}` : 'radio:unknown';
}

export const DmrTimeline: React.FC<DmrTimelineProps> = ({
  transmissions,
  dmrState,
  dmrTier3Traffics,
  dmrAudioFocus,
  dmrBook,
  dmrContacts,
  selectedTxId,
  viewportHeightPx,
  onSelectTransmission,
  onChangeAudioFocus,
}) => {
  const barsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const axisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitBarsRef = useRef<HitBar[]>([]);
  const stableOrderRef = useRef<Map<string, number>>(new Map());
  const nextOrderSeqRef = useRef(10);

  const [groupMode, setGroupMode] = useState<LaneGroupMode>('channel');
  const [windowIdx, setWindowIdx] = useState(1); // Default 5m
  const [paused, setPaused] = useState(false);
  const pausedAtRef = useRef(Date.now());
  const [hovered, setHovered] = useState<{
    tx: DmrTransmissionRecord;
    xCss: number;
    stageW: number;
  } | null>(null);

  const colorMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of dmrContacts) m.set(c.key, COLOR_HEX[c.color] ?? '#22d3ee');
    return m;
  }, [dmrContacts]);

  // Build stable-ordered swimlanes (rows never shuffle/jump once added!)
  const lanes = useMemo<TimelineLane[]>(() => {
    const order = stableOrderRef.current;
    const ensureRank = (id: string, fixedRank?: number): number => {
      if (fixedRank !== undefined) {
        order.set(id, fixedRank);
        return fixedRank;
      }
      const existing = order.get(id);
      if (existing !== undefined) return existing;
      const r = nextOrderSeqRef.current++;
      order.set(id, r);
      return r;
    };

    const speakingChKey = dmrState?.voiceAudioActive ? dmrState.activeAudioChannelKey ?? null : null;
    const speakingSlot = dmrState?.voiceAudioActive ? dmrState.activeAudioSlot ?? null : null;

    if (groupMode === 'channel') {
      const map = new Map<string, TimelineLane>();

      // Always keep CC TS1 & CC TS2 as stable anchor rows (zero jitter when idle)
      for (const slot of [1, 2] as const) {
        const id = channelLaneId('cc', slot);
        ensureRank(id, slot);
        const isPinned =
          dmrAudioFocus.mode === 'channel' &&
          dmrAudioFocus.channelKey === 'cc' &&
          (dmrAudioFocus.slot === undefined || dmrAudioFocus.slot === slot);
        map.set(id, {
          id,
          label: `CC · TS${slot}`,
          sub: 'Main VFO',
          accent: '#38bdf8',
          isTraffic: false,
          isSpeaking: speakingChKey === 'cc' && speakingSlot === slot,
          isPinned,
          pinFocus: { mode: 'channel', channelKey: 'cc', slot, label: `CC · TS${slot}` },
        });
      }

      const multiSite = (dmrState?.tier3Sites?.length ?? 0) > 1;

      // Add currently active Tier III traffic channels
      for (const tr of dmrTier3Traffics) {
        const id = channelLaneId(tr.channelKey, tr.timeslot);
        ensureRank(id);
        const isPinned =
          dmrAudioFocus.mode === 'channel' &&
          dmrAudioFocus.channelKey === tr.channelKey &&
          (dmrAudioFocus.slot === undefined || dmrAudioFocus.slot === tr.timeslot);
        const sitePrefix = multiSite && tr.siteLabel ? `${tr.siteLabel} ` : '';
        const chLabel =
          tr.lpcn < 4095
            ? `${sitePrefix}L${tr.lpcn}·S${tr.timeslot}`
            : `${sitePrefix}${(tr.freqHz / 1e6).toFixed(3)}·S${tr.timeslot}`;
        map.set(id, {
          id,
          label: chLabel,
          sub: `${tr.siteLabel ? `${tr.siteLabel} · ` : ''}${(tr.freqHz / 1e6).toFixed(4)} MHz`,
          accent: '#34d399',
          isTraffic: true,
          isSpeaking: speakingChKey === tr.channelKey && speakingSlot === tr.timeslot,
          isPinned,
          pinFocus: {
            mode: 'channel',
            channelKey: tr.channelKey,
            slot: tr.timeslot,
            label: chLabel,
          },
        });
      }

      // Add any other channels present in transmission history
      for (const tx of transmissions) {
        const chKey = tx.channelKey || (tx.source === 'traffic' ? `f:${Math.round(tx.freqHz / 500) * 500}` : 'cc');
        const id = channelLaneId(chKey, tx.timeslot);
        if (map.has(id)) continue;
        ensureRank(id);
        const isTraffic = chKey !== 'cc';
        const sitePrefix = multiSite && tx.siteLabel ? `${tx.siteLabel} ` : '';
        const chLabel =
          isTraffic && tx.lpcn !== null && tx.lpcn < 4095
            ? `${sitePrefix}L${tx.lpcn}·S${tx.timeslot}`
            : isTraffic
              ? `${sitePrefix}${(tx.freqHz / 1e6).toFixed(3)}·S${tx.timeslot}`
              : `CC · TS${tx.timeslot}`;
        const isPinned =
          dmrAudioFocus.mode === 'channel' &&
          dmrAudioFocus.channelKey === chKey &&
          (dmrAudioFocus.slot === undefined || dmrAudioFocus.slot === tx.timeslot);
        map.set(id, {
          id,
          label: chLabel,
          sub: `${tx.siteLabel ? `${tx.siteLabel} · ` : ''}${(tx.freqHz / 1e6).toFixed(4)} MHz`,
          accent: isTraffic ? '#22d3ee' : '#38bdf8',
          isTraffic,
          isSpeaking: speakingChKey === chKey && speakingSlot === tx.timeslot,
          isPinned,
          pinFocus: { mode: 'channel', channelKey: chKey, slot: tx.timeslot, label: chLabel },
        });
      }

      return Array.from(map.values()).sort(
        (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
      );
    }

    if (groupMode === 'site') {
      const map = new Map<string, TimelineLane>();
      const allSites =
        dmrState?.tier3Sites && dmrState.tier3Sites.length > 0
          ? dmrState.tier3Sites.filter((s) => s.detected)
          : dmrState?.tier3?.detected
            ? [dmrState.tier3]
            : [];

      const siteColors = ['#34d399', '#22d3ee', '#a78bfa', '#fbbf24', '#fb7185'];
      allSites.forEach((s, idx) => {
        const sLbl = s.siteLabel ?? `TSCC ${idx + 1}`;
        const id = siteLaneId(sLbl);
        ensureRank(id, 10 + idx);
        const speakingHere =
          dmrTier3Traffics.some(
            (tr) =>
              tr.siteLabel === sLbl &&
              speakingChKey === tr.channelKey &&
              speakingSlot === tr.timeslot,
          ) || (s.channelKey !== undefined && speakingChKey === s.channelKey);
        const isPinned = dmrAudioFocus.mode === 'site' && dmrAudioFocus.siteLabel === sLbl;
        map.set(id, {
          id,
          label: sLbl,
          sub: `${(s.ccFreqHz / 1e6).toFixed(4)} MHz`,
          accent: siteColors[idx % siteColors.length],
          isTraffic: true,
          isSpeaking: speakingHere,
          isPinned,
          pinFocus: { mode: 'site', siteLabel: sLbl, label: `Site ${sLbl}` },
        });
      });

      for (const tx of transmissions) {
        const id = siteLaneId(tx.siteLabel);
        if (map.has(id)) {
          if (tx.active && tx.isSpeakingLive) map.get(id)!.isSpeaking = true;
          continue;
        }
        ensureRank(id);
        const label = tx.siteLabel ?? 'Main VFO';
        const isPinned =
          Boolean(tx.siteLabel) &&
          dmrAudioFocus.mode === 'site' &&
          dmrAudioFocus.siteLabel === tx.siteLabel;
        map.set(id, {
          id,
          label,
          sub: `${(tx.freqHz / 1e6).toFixed(4)} MHz`,
          accent: tx.siteLabel ? '#22d3ee' : '#38bdf8',
          isTraffic: Boolean(tx.siteLabel),
          isSpeaking: tx.active && tx.isSpeakingLive,
          isPinned,
          pinFocus: tx.siteLabel
            ? { mode: 'site', siteLabel: tx.siteLabel, label: `Site ${tx.siteLabel}` }
            : { mode: 'channel', channelKey: 'cc', label: 'Main VFO' },
        });
      }

      if (map.size === 0) {
        map.set('site:vfo', {
          id: 'site:vfo',
          label: 'Main VFO',
          sub: 'Conventional / TSCC',
          accent: '#38bdf8',
          isTraffic: false,
          isSpeaking: speakingChKey === 'cc',
          isPinned: dmrAudioFocus.mode === 'channel' && dmrAudioFocus.channelKey === 'cc',
          pinFocus: { mode: 'channel', channelKey: 'cc', label: 'Main VFO' },
        });
      }

      return Array.from(map.values()).sort(
        (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
      );
    }

    if (groupMode === 'radio') {
      const map = new Map<string, TimelineLane>();

      for (const tr of dmrTier3Traffics) {
        if (!tr.srcId || tr.srcId <= 0) continue;
        const id = radioLaneId(tr.srcId);
        const speakingHere = speakingChKey === tr.channelKey && speakingSlot === tr.timeslot;
        const existing = map.get(id);
        if (existing) {
          if (speakingHere) existing.isSpeaking = true;
          continue;
        }
        ensureRank(id);
        const label = resolveDmrLabel('radio', tr.srcId, dmrBook) ?? `Radio ${tr.srcId}`;
        const col =
          colorMap.get(makeDmrBookKey('radio', tr.srcId)) ??
          TG_PALETTE[Math.abs(tr.srcId) % TG_PALETTE.length];
        const isPinned = dmrAudioFocus.mode === 'radio' && dmrAudioFocus.radioId === tr.srcId;
        map.set(id, {
          id,
          label,
          sub: `ID ${tr.srcId}`,
          accent: col,
          isTraffic: true,
          isSpeaking: speakingHere,
          isPinned,
          pinFocus: { mode: 'radio', radioId: tr.srcId, label },
        });
      }

      for (const tx of transmissions) {
        const id = radioLaneId(tx.srcId);
        const speakingHere =
          tx.active &&
          tx.isSpeakingLive &&
          speakingChKey === tx.channelKey &&
          speakingSlot === tx.timeslot;
        const existing = map.get(id);
        if (existing) {
          if (speakingHere) existing.isSpeaking = true;
          continue;
        }
        ensureRank(id);
        const hasId = tx.srcId !== null && tx.srcId > 0;
        const label = hasId
          ? (resolveDmrLabel('radio', tx.srcId, dmrBook, tx.talkerAlias) ?? `Radio ${tx.srcId}`)
          : 'Unknown Radio';
        const col =
          (hasId ? colorMap.get(makeDmrBookKey('radio', tx.srcId!)) : undefined) ??
          TG_PALETTE[Math.abs(tx.srcId ?? tx.timeslot) % TG_PALETTE.length];
        const isPinned = hasId && dmrAudioFocus.mode === 'radio' && dmrAudioFocus.radioId === tx.srcId;
        map.set(id, {
          id,
          label,
          sub: hasId ? `ID ${tx.srcId}` : `TS${tx.timeslot}`,
          accent: col,
          isTraffic: tx.source === 'traffic',
          isSpeaking: speakingHere,
          isPinned,
          pinFocus: hasId ? { mode: 'radio', radioId: tx.srcId!, label } : null,
        });
      }

      if (map.size === 0) {
        map.set('empty-radio', {
          id: 'empty-radio',
          label: 'Waiting…',
          sub: 'Any Radio',
          accent: '#64748b',
          isTraffic: false,
          isSpeaking: false,
          isPinned: false,
          pinFocus: null,
        });
      }

      return Array.from(map.values()).sort(
        (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
      );
    }

    // By Talkgroup mode: one stable row per Talkgroup / Private Call
    const map = new Map<string, TimelineLane>();
    for (const tr of dmrTier3Traffics) {
      const id = tgLaneId({ dstIsGroup: tr.dstIsGroup, dstId: tr.dstId, timeslot: tr.timeslot });
      if (map.has(id)) continue;
      ensureRank(id);
      const label =
        resolveDmrLabel(tr.dstIsGroup ? 'tg' : 'radio', tr.dstId, dmrBook) ??
        `${tr.dstIsGroup ? 'TG ' : 'Priv '}${tr.dstId}`;
      const col =
        colorMap.get(makeDmrBookKey(tr.dstIsGroup ? 'tg' : 'radio', tr.dstId)) ??
        TG_PALETTE[Math.abs(tr.dstId) % TG_PALETTE.length];
      const privIds = tr.dstIsGroup
        ? []
        : Array.from(new Set([tr.dstId, tr.srcId].filter((x): x is number => x > 0))).sort(
            (a, b) => a - b,
          );
      const isPinned = tr.dstIsGroup
        ? dmrAudioFocus.mode === 'tg' && dmrAudioFocus.tgId === tr.dstId
        : dmrAudioFocus.mode === 'private' && dmrAudioFocus.radioIds.includes(tr.dstId);
      map.set(id, {
        id,
        label,
        sub: tr.dstIsGroup ? `TG ${tr.dstId}` : `ID ${tr.dstId}`,
        accent: col,
        isTraffic: true,
        isSpeaking: speakingChKey === tr.channelKey && speakingSlot === tr.timeslot,
        isPinned,
        pinFocus: tr.dstIsGroup
          ? { mode: 'tg', tgId: tr.dstId, label }
          : privIds.length > 0
            ? { mode: 'private', radioIds: privIds, label }
            : null,
      });
    }

    for (const tx of transmissions) {
      const id = tgLaneId(tx);
      const speakingHere =
        tx.active &&
        tx.isSpeakingLive &&
        speakingChKey === tx.channelKey &&
        speakingSlot === tx.timeslot;
      const existing = map.get(id);
      if (existing) {
        if (speakingHere) existing.isSpeaking = true;
        continue;
      }
      ensureRank(id);
      const label =
        resolveDmrLabel(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId, dmrBook) ??
        (tx.dstId !== null
          ? `${tx.dstIsGroup ? 'TG ' : 'Priv '}${tx.dstId}`
          : `Slot TS${tx.timeslot}`);
      const col =
        (tx.dstId !== null
          ? colorMap.get(makeDmrBookKey(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId))
          : undefined) ?? TG_PALETTE[Math.abs(tx.dstId ?? tx.timeslot) % TG_PALETTE.length];
      const privIds =
        !tx.dstIsGroup && tx.dstId !== null
          ? Array.from(
              new Set([tx.dstId, ...(tx.srcId !== null ? [tx.srcId] : [])]),
            ).sort((a, b) => a - b)
          : [];
      const isPinned =
        tx.dstId !== null &&
        (tx.dstIsGroup
          ? dmrAudioFocus.mode === 'tg' && dmrAudioFocus.tgId === tx.dstId
          : dmrAudioFocus.mode === 'private' && dmrAudioFocus.radioIds.includes(tx.dstId));
      map.set(id, {
        id,
        label,
        sub: tx.dstId !== null ? (tx.dstIsGroup ? `TG ${tx.dstId}` : `ID ${tx.dstId}`) : `TS${tx.timeslot}`,
        accent: col,
        isTraffic: tx.source === 'traffic',
        isSpeaking: speakingHere,
        isPinned,
        pinFocus:
          tx.dstId !== null
            ? tx.dstIsGroup
              ? { mode: 'tg', tgId: tx.dstId, label }
              : { mode: 'private', radioIds: privIds, label }
            : null,
      });
    }

    if (map.size === 0) {
      map.set('empty-tg', {
        id: 'empty-tg',
        label: 'Waiting…',
        sub: 'Any TG',
        accent: '#64748b',
        isTraffic: false,
        isSpeaking: false,
        isPinned: false,
        pinFocus: null,
      });
    }

    return Array.from(map.values()).sort(
      (a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999),
    );
  }, [groupMode, transmissions, dmrTier3Traffics, dmrState, dmrAudioFocus, dmrBook, colorMap]);

  const stateRef = useRef({
    transmissions,
    lanes,
    groupMode,
    dmrBook,
    colorMap,
    selectedTxId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hovered?.tx.id ?? null,
  });
  stateRef.current = {
    transmissions,
    lanes,
    groupMode,
    dmrBook,
    colorMap,
    selectedTxId,
    windowOpt: WINDOW_OPTIONS[windowIdx],
    paused,
    hoveredId: hovered?.tx.id ?? null,
  };

  useEffect(() => {
    const barsCanvas = barsCanvasRef.current;
    const axisCanvas = axisCanvasRef.current;
    if (!barsCanvas || !axisCanvas) return;
    let rafId = 0;

    const draw = () => {
      const {
        transmissions: txs,
        lanes: curLanes,
        groupMode: mode,
        dmrBook: book,
        colorMap: cMap,
        selectedTxId: selId,
        windowOpt,
        paused: isPaused,
        hoveredId,
      } = stateRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nowMs = isPaused ? pausedAtRef.current : Date.now();
      const startMs = nowMs - windowOpt.ms;

      // 1. Bars Canvas (matches lane stack height inside fixed-height scroll area)
      const bRect = barsCanvas.getBoundingClientRect();
      const bw = Math.max(1, Math.round(bRect.width * dpr));
      const bh = Math.max(1, Math.round(bRect.height * dpr));
      if (barsCanvas.width !== bw || barsCanvas.height !== bh) {
        barsCanvas.width = bw;
        barsCanvas.height = bh;
      }
      const bCtx = barsCanvas.getContext('2d');
      const padRight = 8 * dpr;
      const plotW = Math.max(1, bw - padRight);
      const timeToX = (ts: number) => ((ts - startMs) / windowOpt.ms) * plotW;

      if (bCtx) {
        bCtx.fillStyle = '#060b14';
        bCtx.fillRect(0, 0, bw, bh);

        const rowH = ROW_H_CSS * dpr;
        const laneIndexById = new Map<string, number>();
        for (let i = 0; i < curLanes.length; i++) {
          laneIndexById.set(curLanes[i].id, i);
          const y0 = i * rowH;
          if (curLanes[i].isPinned) {
            bCtx.fillStyle = 'rgba(2, 132, 199, 0.14)';
            bCtx.fillRect(0, y0, bw, rowH);
          } else if (curLanes[i].isSpeaking) {
            bCtx.fillStyle = 'rgba(16, 185, 129, 0.10)';
            bCtx.fillRect(0, y0, bw, rowH);
          } else if (i % 2 === 1) {
            bCtx.fillStyle = 'rgba(30, 41, 59, 0.22)';
            bCtx.fillRect(0, y0, bw, rowH);
          }
          bCtx.strokeStyle = 'rgba(30, 45, 74, 0.52)';
          bCtx.lineWidth = Math.max(1, dpr);
          bCtx.beginPath();
          bCtx.moveTo(0, y0 + rowH);
          bCtx.lineTo(bw, y0 + rowH);
          bCtx.stroke();
        }

        // Vertical time gridlines
        const firstTick = Math.ceil(startMs / windowOpt.tickMs) * windowOpt.tickMs;
        bCtx.strokeStyle = 'rgba(30, 45, 74, 0.42)';
        bCtx.lineWidth = Math.max(1, dpr);
        for (let t = firstTick; t <= nowMs; t += windowOpt.tickMs) {
          const x = timeToX(t);
          bCtx.beginPath();
          bCtx.moveTo(x, 0);
          bCtx.lineTo(x, bh);
          bCtx.stroke();
        }

        // Draw transmission duration bars
        const nextHits: HitBar[] = [];
        const barPadY = 4 * dpr;
        const barH = Math.max(10 * dpr, rowH - barPadY * 2);

        for (const tx of txs) {
          const endT = tx.active ? nowMs : tx.endedAtMs;
          if (endT < startMs || tx.startedAtMs > nowMs) continue;

          const lid =
            mode === 'channel'
              ? channelLaneId(
                  tx.channelKey ||
                    (tx.source === 'traffic' ? `f:${Math.round(tx.freqHz / 500) * 500}` : 'cc'),
                  tx.timeslot,
                )
              : mode === 'site'
                ? siteLaneId(tx.siteLabel)
                : mode === 'radio'
                  ? radioLaneId(tx.srcId)
                  : tgLaneId(tx);
          const laneIdx = laneIndexById.get(lid);
          if (laneIdx === undefined) continue;

          const y0 = laneIdx * rowH + barPadY;
          const x0 = Math.max(0, timeToX(Math.max(startMs, tx.startedAtMs)));
          const x1 = Math.max(x0 + 5 * dpr, timeToX(Math.min(nowMs, endT)));
          const barW = x1 - x0;

          const targetKey =
            tx.dstId !== null ? makeDmrBookKey(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId) : '';
          const baseColor = tx.encrypted
            ? '#fbbf24'
            : (targetKey && cMap.get(targetKey)) ||
              TG_PALETTE[Math.abs(tx.dstId ?? tx.timeslot) % TG_PALETTE.length];

          const isSel = tx.id === selId;
          const isHov = tx.id === hoveredId;

          bCtx.save();
          bCtx.fillStyle = baseColor;
          bCtx.globalAlpha = tx.active ? 0.92 : isSel || isHov ? 0.88 : 0.65;
          bCtx.fillRect(x0, y0, barW, barH);

          if (isSel || isHov || tx.active) {
            bCtx.globalAlpha = 1;
            bCtx.strokeStyle = tx.active ? '#ecfdf5' : '#f8fafc';
            bCtx.lineWidth = Math.max(1, 1.3 * dpr);
            bCtx.strokeRect(x0, y0, barW, barH);
          }

          if (barW >= 44 * dpr) {
            const barPrimaryLabel =
              mode === 'radio'
                ? `→ ${
                    resolveDmrLabel(tx.dstIsGroup ? 'tg' : 'radio', tx.dstId, book) ??
                    (tx.dstId !== null
                      ? `${tx.dstIsGroup ? 'TG ' : 'Priv '}${tx.dstId}`
                      : `TS${tx.timeslot}`)
                  }`
                : (resolveDmrLabel('radio', tx.srcId, book, tx.talkerAlias) ??
                    (tx.srcId !== null ? String(tx.srcId) : 'Voice'));
            const suffix =
              (mode === 'talkgroup' || mode === 'radio') && tx.lpcn !== null && tx.lpcn < 4095
                ? ` [L${tx.lpcn}]`
                : '';
            bCtx.globalAlpha = 0.95;
            bCtx.fillStyle = '#040812';
            bCtx.font = `700 ${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
            bCtx.textAlign = 'left';
            bCtx.beginPath();
            bCtx.rect(x0 + 3 * dpr, y0, barW - 6 * dpr, barH);
            bCtx.clip();
            bCtx.fillText(
              `${tx.clipId ? '▶ ' : ''}${barPrimaryLabel}${suffix}`,
              x0 + 4 * dpr,
              y0 + barH * 0.5 + 3 * dpr,
            );
          } else if (tx.clipId) {
            bCtx.globalAlpha = 1;
            bCtx.fillStyle = '#ffffff';
            bCtx.beginPath();
            bCtx.arc(x0 + barW * 0.5, y0 + barH * 0.5, 2 * dpr, 0, Math.PI * 2);
            bCtx.fill();
          }
          bCtx.restore();

          nextHits.push({
            tx,
            x0: x0 / dpr,
            x1: x1 / dpr,
            y0: y0 / dpr,
            y1: (y0 + barH) / dpr,
          });
        }

        // Playhead hairline
        const nowX = timeToX(nowMs);
        bCtx.strokeStyle = isPaused ? 'rgba(251, 191, 36, 0.78)' : 'rgba(52, 211, 153, 0.88)';
        bCtx.lineWidth = Math.max(1, 1.5 * dpr);
        bCtx.beginPath();
        bCtx.moveTo(nowX, 0);
        bCtx.lineTo(nowX, bh);
        bCtx.stroke();

        hitBarsRef.current = nextHits;
      }

      // 2. Sticky Bottom Time Axis Canvas (always visible regardless of vertical lane scroll!)
      const aRect = axisCanvas.getBoundingClientRect();
      const aw = Math.max(1, Math.round(aRect.width * dpr));
      const ah = Math.max(1, Math.round(aRect.height * dpr));
      if (axisCanvas.width !== aw || axisCanvas.height !== ah) {
        axisCanvas.width = aw;
        axisCanvas.height = ah;
      }
      const aCtx = axisCanvas.getContext('2d');
      if (aCtx) {
        aCtx.fillStyle = '#070d19';
        aCtx.fillRect(0, 0, aw, ah);
        const aPlotW = Math.max(1, aw - padRight);
        const aTimeToX = (ts: number) => ((ts - startMs) / windowOpt.ms) * aPlotW;
        const firstTick = Math.ceil(startMs / windowOpt.tickMs) * windowOpt.tickMs;
        aCtx.font = `${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        aCtx.fillStyle = '#64748b';
        aCtx.textAlign = 'center';
        for (let t = firstTick; t <= nowMs; t += windowOpt.tickMs) {
          const x = aTimeToX(t);
          const d = new Date(t);
          const lbl = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          aCtx.fillText(lbl, Math.max(18 * dpr, Math.min(aw - 18 * dpr, x)), ah - 4 * dpr);
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const findBarAt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (let i = hitBarsRef.current.length - 1; i >= 0; i--) {
      const b = hitBarsRef.current[i];
      if (x >= b.x0 - 3 && x <= b.x1 + 3 && y >= b.y0 - 2 && y <= b.y1 + 2) {
        return { tx: b.tx, xCss: x, stageW: rect.width };
      }
    }
    return null;
  };

  const stackHeightPx = Math.max(112, lanes.length * ROW_H_CSS);

  return (
    <div className="dmr-timeline-card">
      <div className="dmr-timeline-head">
        <div className="dmr-timeline-head-left">
          <span className="dmr-timeline-title">
            Transmission Timeline
            <span className="dmr-timeline-count mono"> ({transmissions.length})</span>
          </span>
          <div className="dmr-studio-slot-seg" role="group" aria-label="Timeline swimlane grouping">
            <button
              type="button"
              className={`dmr-seg-btn ${groupMode === 'channel' ? 'active' : ''}`}
              onClick={() => setGroupMode('channel')}
              title="One swimlane per RF channel & timeslot (shows simultaneous LCNs stacked)"
            >
              By Channel
            </button>
            <button
              type="button"
              className={`dmr-seg-btn ${groupMode === 'talkgroup' ? 'active' : ''}`}
              onClick={() => setGroupMode('talkgroup')}
              title="One swimlane per Talkgroup (merges multi-LCN conversations onto one row)"
            >
              By Talkgroup
            </button>
            <button
              type="button"
              className={`dmr-seg-btn ${groupMode === 'radio' ? 'active' : ''}`}
              onClick={() => setGroupMode('radio')}
              title="One swimlane per Radio ID (shows every talkgroup & private call made by each radio; click lane to pin audio)"
            >
              By Radio
            </button>
            <button
              type="button"
              className={`dmr-seg-btn ${groupMode === 'site' ? 'active' : ''}`}
              onClick={() => setGroupMode('site')}
              title="One swimlane per Tier III TSCC Site (click a site lane to pin audio to that site)"
            >
              By Site
            </button>
          </div>
          {dmrAudioFocus.mode !== 'auto' && (
            <button
              type="button"
              className="dmr-focus-chip"
              onClick={() => onChangeAudioFocus({ mode: 'auto' })}
              title="Live speaker is pinned — click to return to Auto follow"
            >
              📌 {dmrAudioFocus.label} ×
            </button>
          )}
        </div>

        <div className="dmr-timeline-controls">
          <div className="dmr-tl-win-group">
            {WINDOW_OPTIONS.map((opt, idx) => (
              <button
                key={opt.label}
                type="button"
                className={`btn-tiny ${windowIdx === idx ? 'btn-play' : ''}`}
                onClick={() => setWindowIdx(idx)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`btn-tiny ${paused ? 'btn-stop' : ''}`}
            onClick={() => {
              if (!paused) pausedAtRef.current = Date.now();
              setPaused((p) => !p);
            }}
          >
            {paused ? 'Paused' : 'Live'}
          </button>
        </div>
      </div>

      {/* Fixed-height (user-resizable) scroll viewport -> NEVER shifts elements below! */}
      <div
        className="dmr-timeline-viewport"
        style={viewportHeightPx !== undefined ? { height: `${viewportHeightPx}px` } : undefined}
      >
        <div className="dmr-timeline-scroll">
          <div className="dmr-timeline-grid" style={{ height: `${stackHeightPx}px` }}>
            <div className="dmr-timeline-lanes-col">
              {lanes.map((lane) => (
                <button
                  key={lane.id}
                  type="button"
                  disabled={!lane.pinFocus}
                  className={`dmr-tl-lane-btn ${lane.isSpeaking ? 'speaking' : ''} ${lane.isPinned ? 'pinned' : ''}`}
                  style={{ height: `${ROW_H_CSS}px` }}
                  onClick={() => {
                    if (!lane.pinFocus) return;
                    if (lane.isPinned) {
                      onChangeAudioFocus({ mode: 'auto' });
                    } else {
                      onChangeAudioFocus(lane.pinFocus);
                    }
                  }}
                  title={
                    lane.pinFocus
                      ? lane.isPinned
                        ? `Pinned to ${lane.label} — click to return to Auto`
                        : `Click to pin live speaker audio to ${lane.label} (${lane.sub})`
                      : lane.label
                  }
                >
                  <span
                    className="dmr-tl-lane-dot"
                    style={{ backgroundColor: lane.isSpeaking ? '#34d399' : lane.accent }}
                  />
                  <span className="dmr-tl-lane-name mono">{lane.label}</span>
                  {lane.isPinned ? (
                    <span className="dmr-tl-lane-badge" aria-label="Pinned">📌</span>
                  ) : lane.isSpeaking ? (
                    <span className="dmr-tl-lane-badge" aria-label="Speaking">🔊</span>
                  ) : null}
                </button>
              ))}
            </div>

            <div className="dmr-timeline-bars-col">
              <canvas
                ref={barsCanvasRef}
                className="dmr-timeline-canvas"
                onMouseMove={(e) => setHovered(findBarAt(e))}
                onMouseLeave={() => setHovered(null)}
                onClick={(e) => {
                  const hit = findBarAt(e);
                  if (hit) onSelectTransmission(hit.tx);
                }}
                aria-label="DMR multidimensional transmission timeline"
              />
            </div>
          </div>
        </div>

        {/* Sticky bottom time axis (never scrolls out of view) */}
        <div className="dmr-timeline-axis-row">
          <div className="dmr-timeline-axis-corner mono">
            {lanes.length}{' '}
            {groupMode === 'channel'
              ? 'ch'
              : groupMode === 'site'
                ? 'site'
                : groupMode === 'radio'
                  ? 'radio'
                  : 'tg'}
          </div>
          <div className="dmr-timeline-axis-wrap">
            <canvas ref={axisCanvasRef} className="dmr-timeline-axis-canvas" />
          </div>
        </div>

        {hovered && (
          <div
            className="dmr-tl-tooltip"
            style={{
              left: Math.max(122, Math.min(hovered.stageW - 110, 114 + hovered.xCss - 90)),
            }}
          >
            <div className="mono dmr-tl-tt-main">
              {resolveDmrLabel('radio', hovered.tx.srcId, dmrBook, hovered.tx.talkerAlias) ??
                hovered.tx.srcId ??
                'Voice'}{' '}
              →{' '}
              {resolveDmrLabel(
                hovered.tx.dstIsGroup ? 'tg' : 'radio',
                hovered.tx.dstId,
                dmrBook,
              ) ?? `${hovered.tx.dstIsGroup ? 'TG ' : ''}${hovered.tx.dstId ?? '—'}`}
            </div>
            <div className="mono dmr-tl-tt-sub">
              {formatClock(hovered.tx.startedAtMs)} ·{' '}
              {Math.max(
                0.2,
                ((hovered.tx.active ? Date.now() : hovered.tx.endedAtMs) -
                  hovered.tx.startedAtMs) /
                  1000,
              ).toFixed(1)}
              s · TS{hovered.tx.timeslot}
              {hovered.tx.siteLabel ? ` · ${hovered.tx.siteLabel}` : ''}
              {hovered.tx.lpcn !== null && hovered.tx.lpcn < 4095
                ? ` · LCN ${hovered.tx.lpcn}`
                : ''}
              {hovered.tx.clipId ? ' · ▶ Clip ready' : ''}
            </div>
          </div>
        )}
      </div>

      <div className="dmr-legend-bar" aria-label="Transmission timeline key">
        <span className="dmr-legend-heading">KEY</span>
        <span className="dmr-legend-item" title="Click any swimlane label on the left to pin or unpin live audio">
          Click lane to 📌 pin audio · 🔊 Live speaker
        </span>
        <span className="dmr-legend-sep" aria-hidden="true">·</span>
        <span className="dmr-legend-item" title="Bar fill colour identifies the Talkgroup or saved Contact colour">
          <span className="dmr-key-bar multi" aria-hidden="true" />
          Talkgroup / Contact
        </span>
        <span className="dmr-legend-item" title="Encrypted transmission (no clear voice decoded)">
          <span className="dmr-key-bar enc" aria-hidden="true" />
          Encrypted
        </span>
        <span className="dmr-legend-item" title="Bright border highlights live or selected bars">
          <span className="dmr-key-bar live" aria-hidden="true" />
          Live / selected
        </span>
        <span className="dmr-legend-item" title="Click bar to play its recorded WAV clip">
          <span className="dmr-key-play" aria-hidden="true">▶</span>
          Clip ready
        </span>
        <span className="dmr-legend-sep" aria-hidden="true">·</span>
        <span className="dmr-legend-item" title="Right-edge playhead hairline: green when live scrolling, amber when paused">
          <span className="dmr-key-hairline live" aria-hidden="true" />
          Now
          <span className="dmr-key-hairline paused" aria-hidden="true" />
          Paused
        </span>
      </div>
    </div>
  );
};
