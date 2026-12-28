import React, { useEffect, useRef } from 'react';
import type {
  DmrAudioFocus,
  DmrLiveState,
  DmrTier3ActiveTraffic,
  DmrTransmissionRecord,
} from '../../decoders/types';
import {
  lookupAmateurDmrCountry,
  makeDmrBookKey,
  resolveDmrLabel,
  type DmrBookLabels,
  type DmrContact,
} from '../../decoders/dmr/dmrBook';
import type { SourceAliasColor } from '../../sdr/sourceAliasesStore';

export interface DmrLiveWaveBuffer {
  /** Ring buffer of 128 recent normalized speech envelope/amplitude samples (-1..+1). */
  samples: Float32Array;
  writeIdx: number;
  rms: number;
  lastUpdateMs: number;
}

export function createDmrLiveWaveBuffer(): DmrLiveWaveBuffer {
  return {
    samples: new Float32Array(128),
    writeIdx: 0,
    rms: 0,
    lastUpdateMs: 0,
  };
}

export function pushDmrWaveChunk(buf: DmrLiveWaveBuffer, pcm: Float32Array): void {
  if (pcm.length === 0) return;
  // Downsample 2,880-sample 60 ms PCM chunk into 8 smooth peak-signed visual bins
  const bins = 8;
  const step = Math.max(1, Math.floor(pcm.length / bins));
  let sumSq = 0;
  for (let b = 0; b < bins; b++) {
    const start = b * step;
    const end = Math.min(pcm.length, start + step);
    let maxAbs = 0;
    let signed = 0;
    for (let i = start; i < end; i++) {
      const v = pcm[i];
      sumSq += v * v;
      const a = Math.abs(v);
      if (a > maxAbs) {
        maxAbs = a;
        signed = v;
      }
    }
    buf.samples[buf.writeIdx] = Math.max(-1, Math.min(1, signed * 2.2));
    buf.writeIdx = (buf.writeIdx + 1) & 127;
  }
  buf.rms = Math.min(1, Math.sqrt(sumSq / pcm.length) * 3.2);
  buf.lastUpdateMs = performance.now();
}

const COLOR_HEX: Record<SourceAliasColor, string> = {
  cyan: '#22d3ee',
  emerald: '#34d399',
  amber: '#fbbf24',
  violet: '#a78bfa',
  rose: '#fb7185',
  slate: '#94a3b8',
};

interface DmrVisualizerCanvasProps {
  dmrState: DmrLiveState | null;
  dmrEnabled: boolean;
  dmrBook: DmrBookLabels;
  dmrContacts: readonly DmrContact[];
  dmrTier3Traffics: readonly DmrTier3ActiveTraffic[];
  dmrAudioFocus?: DmrAudioFocus;
  transmissions: readonly DmrTransmissionRecord[];
  liveWaveRef: React.MutableRefObject<DmrLiveWaveBuffer>;
  tunedFreqHz: number;
  /** Optional user-resized canvas height in CSS pixels. */
  heightPx?: number;
  onSelectConversationKey?: (convKey: string) => void;
}

interface StageNode {
  id: string;
  label: string;
  sub: string;
  color: string;
  active: boolean;
  speaking: boolean;
  emergency?: boolean;
  encrypted?: boolean;
  convKey?: string;
}

interface StageLink {
  fromIdx: number;
  toIdx: number;
  slot: 1 | 2;
  isTraffic: boolean;
  active: boolean;
  speaking: boolean;
  emergency: boolean;
  encrypted: boolean;
  color: string;
  ageNorm: number; // 0 = fresh, 1 = old
}

export const DmrVisualizerCanvas: React.FC<DmrVisualizerCanvasProps> = ({
  dmrState,
  dmrEnabled,
  dmrBook,
  dmrContacts,
  dmrTier3Traffics,
  dmrAudioFocus,
  transmissions,
  liveWaveRef,
  tunedFreqHz,
  heightPx,
  onSelectConversationKey,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitTargetsRef = useRef<Array<{ x: number; y: number; w: number; h: number; convKey: string }>>([]);

  const contactColorMapRef = useRef<Map<string, string>>(new Map());
  const stateRef = useRef({
    dmrState,
    dmrEnabled,
    dmrBook,
    dmrTier3Traffics,
    dmrAudioFocus,
    transmissions,
    tunedFreqHz,
  });
  stateRef.current = {
    dmrState,
    dmrEnabled,
    dmrBook,
    dmrTier3Traffics,
    dmrAudioFocus,
    transmissions,
    tunedFreqHz,
  };

  useEffect(() => {
    const m = new Map<string, string>();
    for (const c of dmrContacts) {
      m.set(c.key, COLOR_HEX[c.color] ?? '#22d3ee');
    }
    contactColorMapRef.current = m;
  }, [dmrContacts]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    const drawRoundedRect = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      w: number,
      h: number,
      r: number,
    ) => {
      const rr = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    };

    const draw = (nowPerf: number) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }

      const {
        dmrState: st,
        dmrEnabled: enabled,
        dmrBook: book,
        dmrTier3Traffics: traffics,
        dmrAudioFocus: focus,
        transmissions: txs,
        tunedFreqHz: freq,
      } = stateRef.current;
      const traffic =
        traffics.find((t) => t.channelKey === st?.activeAudioChannelKey) ?? traffics[0] ?? null;
      const colorMap = contactColorMapRef.current;
      const nowMs = Date.now();
      const tSec = nowPerf * 0.001;

      // 1. Deep telemetry background + subtle grid
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, '#070d1a');
      bgGrad.addColorStop(1, '#040812');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.05)';
      ctx.lineWidth = Math.max(1, dpr);
      const gridStep = 28 * dpr;
      ctx.beginPath();
      for (let gx = gridStep; gx < w; gx += gridStep) {
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
      }
      for (let gy = gridStep; gy < h; gy += gridStep) {
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
      }
      ctx.stroke();

      // Build up to 4 active/recent Radio nodes (left) and Target/TG nodes (right) + links
      const radioNodes: StageNode[] = [];
      const radioIdxById = new Map<string, number>();
      const targetNodes: StageNode[] = [];
      const targetIdxById = new Map<string, number>();
      const links: StageLink[] = [];

      const addPair = (opts: {
        srcId: number | null;
        talkerAlias: string | null;
        dstId: number | null;
        dstIsGroup: boolean;
        slot: 1 | 2;
        isTraffic: boolean;
        lpcn: number | null;
        siteLabel?: string | null;
        active: boolean;
        speaking: boolean;
        emergency: boolean;
        encrypted: boolean;
        ageMs: number;
      }) => {
        if (opts.srcId === null && opts.dstId === null) return;
        const rKey = opts.srcId !== null ? `r:${opts.srcId}` : `r:slot${opts.slot}`;
        let rIdx = radioIdxById.get(rKey);
        if (rIdx === undefined) {
          if (radioNodes.length >= 4) return;
          const label =
            resolveDmrLabel('radio', opts.srcId, book, opts.talkerAlias) ??
            (opts.srcId !== null ? `ID ${opts.srcId}` : `TS${opts.slot} Caller`);
          const ccTag = lookupAmateurDmrCountry(opts.srcId);
          const col =
            (opts.srcId !== null ? colorMap.get(makeDmrBookKey('radio', opts.srcId)) : undefined) ??
            (opts.speaking ? '#34d399' : '#38bdf8');
          rIdx = radioNodes.length;
          radioIdxById.set(rKey, rIdx);
          radioNodes.push({
            id: rKey,
            label,
            sub: opts.srcId !== null ? `${opts.srcId}${ccTag ? ` · ${ccTag}` : ''}` : `TS${opts.slot}`,
            color: col,
            active: opts.active,
            speaking: opts.speaking,
          });
        } else if (opts.speaking) {
          radioNodes[rIdx].speaking = true;
          radioNodes[rIdx].active = true;
        }

        const tKey =
          opts.dstId !== null
            ? `${opts.dstIsGroup ? 'tg' : 'p'}:${opts.dstId}`
            : `slot:${opts.slot}`;
        let tIdx = targetIdxById.get(tKey);
        if (tIdx === undefined) {
          if (targetNodes.length >= 4) return;
          const label =
            resolveDmrLabel(opts.dstIsGroup ? 'tg' : 'radio', opts.dstId, book) ??
            (opts.dstId !== null
              ? `${opts.dstIsGroup ? 'TG ' : 'ID '}${opts.dstId}`
              : `Slot ${opts.slot}`);
          const col =
            (opts.dstId !== null
              ? colorMap.get(makeDmrBookKey(opts.dstIsGroup ? 'tg' : 'radio', opts.dstId))
              : undefined) ?? (opts.dstIsGroup ? '#a78bfa' : '#22d3ee');
          const subParts: string[] = [];
          if (opts.siteLabel) subParts.push(opts.siteLabel);
          if (opts.dstId !== null) subParts.push(opts.dstIsGroup ? `TG ${opts.dstId}` : `Priv ${opts.dstId}`);
          if (opts.lpcn !== null && opts.lpcn < 4095) subParts.push(`L${opts.lpcn}`);
          subParts.push(`TS${opts.slot}`);
          tIdx = targetNodes.length;
          targetIdxById.set(tKey, tIdx);
          targetNodes.push({
            id: tKey,
            label,
            sub: subParts.join(' · '),
            color: col,
            active: opts.active,
            speaking: opts.speaking,
            emergency: opts.emergency,
            encrypted: opts.encrypted,
            convKey: tKey,
          });
        } else if (opts.speaking) {
          targetNodes[tIdx].speaking = true;
          targetNodes[tIdx].active = true;
        }

        links.push({
          fromIdx: rIdx,
          toIdx: tIdx,
          slot: opts.slot,
          isTraffic: opts.isTraffic,
          active: opts.active,
          speaking: opts.speaking,
          emergency: opts.emergency,
          encrypted: opts.encrypted,
          color: opts.emergency
            ? '#f87171'
            : opts.encrypted
              ? '#fbbf24'
              : opts.speaking
                ? '#34d399'
                : '#22d3ee',
          ageNorm: Math.min(1, Math.max(0, opts.ageMs / 20_000)),
        });
      };

      // Priority 1: All Active Simultaneous Tier III Multi-Tap Traffic Calls (across all sites!)
      const allSites =
        st?.tier3Sites && st.tier3Sites.length > 0
          ? st.tier3Sites.filter((s) => s.detected)
          : st?.tier3?.detected
            ? [st.tier3]
            : [];
      const multiSite = allSites.length > 1;

      for (const tr of traffics) {
        const isSpeakerOwner =
          Boolean(st?.voiceAudioActive) &&
          st?.activeAudioChannelKey === tr.channelKey &&
          st?.activeAudioSlot === tr.timeslot;
        addPair({
          srcId: tr.srcId,
          talkerAlias: null,
          dstId: tr.dstId,
          dstIsGroup: tr.dstIsGroup,
          slot: tr.timeslot,
          isTraffic: true,
          lpcn: tr.lpcn,
          siteLabel: multiSite ? tr.siteLabel : null,
          active: true,
          speaking: isSpeakerOwner,
          emergency: false,
          encrypted: false,
          ageMs: 0,
        });
      }

      // Priority 2: Active Tier III Grants across ALL monitored TSCC sites
      for (const site of allSites) {
        for (const g of site.activeGrants.slice(0, 4)) {
          if (g.cleared) continue;
          const ageMs = nowMs - g.timestampMs;
          if (ageMs > 25_000) continue;
          const matchedTap = traffics.find((t) => t.grantId === g.id);
          if (matchedTap) continue; // Already drawn in Priority 1
          addPair({
            srcId: g.srcId,
            talkerAlias: null,
            dstId: g.dstId,
            dstIsGroup: g.dstIsGroup,
            slot: g.timeslot,
            isTraffic: true,
            lpcn: g.lpcn,
            siteLabel: multiSite ? site.siteLabel : null,
            active: ageMs < 6_000,
            speaking: false,
            emergency: g.emergency,
            encrypted: false,
            ageMs,
          });
        }
      }

      // Priority 3: Recent & live transmissions
      for (const tx of txs.slice(0, 10)) {
        const ageMs = tx.active ? 0 : nowMs - tx.endedAtMs;
        if (ageMs > 30_000 && radioNodes.length >= 2) break;
        addPair({
          srcId: tx.srcId,
          talkerAlias: tx.talkerAlias,
          dstId: tx.dstId,
          dstIsGroup: tx.dstIsGroup,
          slot: tx.timeslot,
          isTraffic: tx.source === 'traffic',
          lpcn: tx.lpcn,
          active: tx.active,
          speaking: tx.isSpeakingLive,
          emergency: false,
          encrypted: tx.encrypted,
          ageMs,
        });
      }

      // Fallback: Active Tier II slot1/slot2 cards
      for (const slotInfo of [st?.slot1, st?.slot2]) {
        if (!slotInfo || (slotInfo.srcId === null && slotInfo.dstId === null)) continue;
        addPair({
          srcId: slotInfo.srcId,
          talkerAlias: slotInfo.talkerAlias,
          dstId: slotInfo.dstId,
          dstIsGroup: slotInfo.dstIsGroup,
          slot: slotInfo.timeslot,
          isTraffic: false,
          lpcn: null,
          active: slotInfo.active,
          speaking:
            slotInfo.active &&
            Boolean(st?.voiceAudioActive) &&
            st?.activeAudioSlot === slotInfo.timeslot,
          emergency: false,
          encrypted: slotInfo.encrypted,
          ageMs: nowMs - slotInfo.lastSeenMs,
        });
      }

      // Geometry
      const isCompact = rect.width < 520;
      const padX = (isCompact ? 10 : 18) * dpr;
      const nodeW = Math.min((isCompact ? 116 : 164) * dpr, w * 0.28);
      const nodeH = (isCompact ? 32 : 36) * dpr;
      const leftX = padX;
      const rightX = w - padX - nodeW;
      const cx = w * 0.5;
      const cy = h * 0.54;
      const hubW = Math.max(110 * dpr, Math.min(230 * dpr, rightX - (leftX + nodeW) - 36 * dpr));
      const hubH = Math.min(110 * dpr, h * 0.54);
      const hubX = cx - hubW * 0.5;
      const hubY = cy - hubH * 0.5;

      const nodeCenterY = (idx: number, count: number) => {
        const top = 30 * dpr;
        const bot = h - 14 * dpr;
        if (count <= 1) return cy;
        const span = Math.min(bot - top - nodeH, (count - 1) * (nodeH + 10 * dpr));
        const startY = top + (bot - top - span - nodeH) * 0.5;
        return startY + (idx / Math.max(1, count - 1)) * span + nodeH * 0.5;
      };

      // Ambient glow behind Center TDMA/Audio Hub
      const wave = liveWaveRef.current;
      const waveAgeMs = nowPerf - wave.lastUpdateMs;
      const liveRms = waveAgeMs < 350 ? wave.rms * (1 - waveAgeMs / 350) : 0;
      const anySpeaking = Boolean(st?.voiceAudioActive) || liveRms > 0.02;

      const glowR = Math.max(hubW, hubH) * (0.75 + liveRms * 0.35);
      const rad = ctx.createRadialGradient(cx, cy, 8 * dpr, cx, cy, glowR);
      if (anySpeaking) {
        rad.addColorStop(0, `rgba(52, 211, 153, ${0.22 + liveRms * 0.25})`);
        rad.addColorStop(0.55, 'rgba(34, 211, 238, 0.07)');
        rad.addColorStop(1, 'rgba(7, 13, 26, 0)');
      } else if (st?.tier3?.detected) {
        rad.addColorStop(0, 'rgba(34, 211, 238, 0.16)');
        rad.addColorStop(0.6, 'rgba(56, 189, 248, 0.04)');
        rad.addColorStop(1, 'rgba(7, 13, 26, 0)');
      } else {
        rad.addColorStop(0, 'rgba(56, 189, 248, 0.09)');
        rad.addColorStop(1, 'rgba(7, 13, 26, 0)');
      }
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, w, h);

      // Draw animated Bézier transmission arcs (Radio -> Hub -> Talkgroup)
      for (let li = 0; li < links.length; li++) {
        const lk = links[li];
        const y1 = nodeCenterY(lk.fromIdx, radioNodes.length);
        const y2 = nodeCenterY(lk.toIdx, targetNodes.length);
        const x1 = leftX + nodeW;
        const x2 = rightX;
        const alpha = lk.speaking ? 0.92 : lk.active ? 0.65 : Math.max(0.16, 0.45 * (1 - lk.ageNorm));

        const drawArc = (sx: number, sy: number, ex: number, ey: number, phaseShift: number) => {
          const midX = (sx + ex) * 0.5;
          ctx.save();
          ctx.strokeStyle = lk.color;
          ctx.globalAlpha = alpha;
          ctx.lineWidth = (lk.speaking ? 2.4 : lk.active ? 1.6 : 1.1) * dpr;
          if (!lk.active && !lk.speaking) {
            ctx.setLineDash([4 * dpr, 4 * dpr]);
          }
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.bezierCurveTo(midX, sy, midX, ey, ex, ey);
          ctx.stroke();

          // Traveling luminous pulse beads along active arcs
          if (lk.active || lk.speaking) {
            const count = lk.speaking ? 3 : 2;
            const speed = lk.speaking ? 0.95 : 0.45;
            for (let p = 0; p < count; p++) {
              const u = (tSec * speed + p / count + phaseShift) % 1;
              const inv = 1 - u;
              const px =
                inv * inv * inv * sx +
                3 * inv * inv * u * midX +
                3 * inv * u * u * midX +
                u * u * u * ex;
              const py =
                inv * inv * inv * sy +
                3 * inv * inv * u * sy +
                3 * inv * u * u * ey +
                u * u * u * ey;
              ctx.globalAlpha = 0.95;
              ctx.fillStyle = lk.speaking ? '#ecfdf5' : lk.color;
              ctx.beginPath();
              ctx.arc(px, py, (lk.speaking ? 3.2 : 2.3) * dpr, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        };

        drawArc(x1, y1, hubX, cy, li * 0.17);
        drawArc(hubX + hubW, cy, x2, y2, li * 0.17 + 0.5);
      }

      // Draw Center TDMA & Live Audio Core Hub
      drawRoundedRect(ctx, hubX, hubY, hubW, hubH, 10 * dpr);
      ctx.fillStyle = 'rgba(10, 18, 34, 0.90)';
      ctx.fill();
      ctx.strokeStyle = anySpeaking
        ? 'rgba(52, 211, 153, 0.72)'
        : st?.tier3?.detected
          ? 'rgba(34, 211, 238, 0.52)'
          : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = Math.max(1, 1.3 * dpr);
      ctx.stroke();

      // Hub Top: Multi-Channel Parallel Pipes (when >= 2 parallel LCNs active) OR TDMA TS1/TS2 indicator
      const tdmaPhase = Math.floor((nowPerf / 30) % 2); // 0 -> TS1, 1 -> TS2
      const tsBarY = hubY + 8 * dpr;
      const tsBarH = 16 * dpr;
      const tsGap = 5 * dpr;

      if (traffics.length >= 2) {
        const shown = traffics.slice(0, 4);
        const pillW = (hubW - 18 * dpr - tsGap * (shown.length - 1)) / shown.length;
        for (let pi = 0; pi < shown.length; pi++) {
          const tr = shown[pi];
          const px = hubX + 9 * dpr + pi * (pillW + tsGap);
          const isOwner =
            anySpeaking &&
            st?.activeAudioChannelKey === tr.channelKey &&
            st?.activeAudioSlot === tr.timeslot;
          const pulse = tdmaPhase === tr.timeslot - 1 ? 1 : 0.65;
          drawRoundedRect(ctx, px, tsBarY, pillW, tsBarH, 4 * dpr);
          ctx.fillStyle = isOwner
            ? `rgba(16, 185, 129, ${0.34 * pulse + 0.2})`
            : `rgba(34, 211, 238, ${0.22 * pulse + 0.1})`;
          ctx.fill();
          ctx.strokeStyle = isOwner ? '#34d399' : 'rgba(34, 211, 238, 0.65)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.stroke();
          ctx.fillStyle = isOwner ? '#a7f3d0' : '#cffafe';
          ctx.font = `700 ${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'center';
          const lbl = tr.lpcn < 4095 ? `L${tr.lpcn}` : `CH${pi + 1}`;
          ctx.fillText(
            isOwner ? `● ${lbl}` : `${lbl}·S${tr.timeslot}`,
            px + pillW * 0.5,
            tsBarY + 11 * dpr,
          );
        }
      } else {
        const tsW = (hubW - 18 * dpr - tsGap) * 0.5;
        const ts1Active =
          Boolean(st?.slot1?.active) ||
          (traffic?.timeslot === 1 && anySpeaking) ||
          st?.activeAudioSlot === 1;
        const ts2Active =
          Boolean(st?.slot2?.active) ||
          (traffic?.timeslot === 2 && anySpeaking) ||
          st?.activeAudioSlot === 2;

        for (const slot of [1, 2] as const) {
          const sx = hubX + 9 * dpr + (slot === 2 ? tsW + tsGap : 0);
          const slotOn = slot === 1 ? ts1Active : ts2Active;
          const slotAudio = st?.activeAudioSlot === slot && anySpeaking;
          const pulse = slotOn && tdmaPhase === slot - 1 ? 1 : 0.55;

          drawRoundedRect(ctx, sx, tsBarY, tsW, tsBarH, 4 * dpr);
          ctx.fillStyle = slotAudio
            ? `rgba(16, 185, 129, ${0.32 * pulse + 0.18})`
            : slotOn
              ? `rgba(34, 211, 238, ${0.24 * pulse + 0.1})`
              : 'rgba(30, 41, 59, 0.55)';
          ctx.fill();
          ctx.strokeStyle = slotAudio
            ? '#34d399'
            : slotOn
              ? 'rgba(34, 211, 238, 0.65)'
              : 'rgba(148, 163, 184, 0.18)';
          ctx.lineWidth = Math.max(1, dpr);
          ctx.stroke();

          ctx.fillStyle = slotAudio ? '#a7f3d0' : slotOn ? '#cffafe' : '#64748b';
          ctx.font = `700 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(
            slotAudio ? `● TS${slot} LIVE` : `TS${slot}`,
            sx + tsW * 0.5,
            tsBarY + 11.5 * dpr,
          );
        }
      }

      // Hub Center: Live AMBE+2 Audio Waveform Ribbon
      const waveTop = tsBarY + tsBarH + 8 * dpr;
      const waveH = Math.max(24 * dpr, hubH - (waveTop - hubY) - 22 * dpr);
      const waveMidY = waveTop + waveH * 0.5;
      const waveX0 = hubX + 10 * dpr;
      const waveW = hubW - 20 * dpr;

      // Subtle center baseline
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      ctx.moveTo(waveX0, waveMidY);
      ctx.lineTo(waveX0 + waveW, waveMidY);
      ctx.stroke();

      const nPts = 64;
      ctx.beginPath();
      for (let i = 0; i < nPts; i++) {
        const u = i / (nPts - 1);
        const x = waveX0 + u * waveW;
        const winEnv = Math.sin(u * Math.PI);
        let amp = 0;
        if (waveAgeMs < 400) {
          const idx = (wave.writeIdx - nPts + i + 256) & 127;
          const decay = 1 - waveAgeMs / 400;
          amp = wave.samples[idx] * decay * winEnv;
        } else if (enabled && st?.active) {
          // Gentle alive carrier shimmer when RF sync is locked but voice is idle
          amp = Math.sin(u * Math.PI * 6 + tSec * 3.2) * 0.08 * winEnv;
        }
        const y = waveMidY - amp * (waveH * 0.46);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = anySpeaking ? '#34d399' : st?.active ? '#22d3ee' : '#475569';
      ctx.lineWidth = (anySpeaking ? 2.0 : 1.2) * dpr;
      ctx.stroke();

      // Hub Bottom Caption: Multi-Site / Parallel Channel Count / Mode / Focus
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const siteNames = allSites.map((s) => s.siteLabel ?? 'TSCC').slice(0, 3).join(' · ');
      const hubCaption =
        multiSite && traffics.length > 0
          ? `${allSites.length} SITES · ${traffics.length} TCH${traffic ? ` · 🔊 ${traffic.siteLabel ?? ''} L${traffic.lpcn}` : ''}`
          : multiSite
            ? `${allSites.length} TSCC SITES · ${siteNames}`
            : traffics.length > 1
              ? `${traffics.length} PARALLEL TCH${traffic ? ` · 🔊 LCN ${traffic.lpcn}` : ''}`
              : traffic
                ? `TCH ${(traffic.freqHz / 1e6).toFixed(4)} MHz · LCN ${traffic.lpcn}`
                : focus && focus.mode !== 'auto'
                  ? `PINNED · ${focus.label}`
                  : st?.tier3?.detected
                    ? `TIER III ${st.tier3.siteLabel ?? 'TSCC'} · CC${st.colorCode ?? 0}`
                    : st?.active
                      ? `${(freq / 1e6).toFixed(4)} MHz · CC${st.colorCode ?? 0}`
                      : enabled
                        ? 'SCANNING 4-FSK SYNC…'
                        : 'DMR STANDBY';
      ctx.fillStyle = traffic ? '#86efac' : allSites.length > 0 ? '#67e8f9' : '#94a3b8';
      ctx.fillText(hubCaption, cx, hubY + hubH - 7 * dpr);

      // Column headers
      ctx.font = `700 ${Math.round(9 * dpr)}px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.textAlign = 'left';
      ctx.fillText('RADIOS', leftX + 2 * dpr, 16 * dpr);
      ctx.textAlign = 'right';
      ctx.fillText('TALKGROUPS / CHANNELS', rightX + nodeW - 2 * dpr, 16 * dpr);
      ctx.textAlign = 'center';
      ctx.fillText(
        traffics.length > 0 || st?.tier3?.detected
          ? 'MULTI-CHANNEL TDMA · AMBE+2 ENGINE'
          : 'TDMA · AMBE+2 AUDIO ENGINE',
        cx,
        16 * dpr,
      );

      // Helper to render node cards
      const drawNodeCard = (node: StageNode, x: number, centerY: number, alignRight: boolean) => {
        const y = centerY - nodeH * 0.5;

        // Pulsing RF halo for speaking nodes
        if (node.speaking) {
          const pulseU = (tSec * 1.4) % 1;
          ctx.save();
          ctx.strokeStyle = node.color;
          ctx.globalAlpha = (1 - pulseU) * 0.55;
          ctx.lineWidth = 1.6 * dpr;
          drawRoundedRect(
            ctx,
            x - pulseU * 6 * dpr,
            y - pulseU * 5 * dpr,
            nodeW + pulseU * 12 * dpr,
            nodeH + pulseU * 10 * dpr,
            8 * dpr,
          );
          ctx.stroke();
          ctx.restore();
        }

        drawRoundedRect(ctx, x, y, nodeW, nodeH, 7 * dpr);
        ctx.fillStyle = node.speaking
          ? 'rgba(12, 34, 28, 0.92)'
          : node.active
            ? 'rgba(13, 25, 46, 0.9)'
            : 'rgba(10, 17, 30, 0.78)';
        ctx.fill();
        ctx.strokeStyle = node.emergency
          ? '#f87171'
          : node.speaking
            ? '#34d399'
            : node.active
              ? node.color
              : 'rgba(148, 163, 184, 0.22)';
        ctx.lineWidth = (node.speaking ? 1.8 : 1.0) * dpr;
        ctx.stroke();

        // Colour dot
        const dotX = alignRight ? x + nodeW - 10 * dpr : x + 10 * dpr;
        ctx.fillStyle = node.speaking ? '#34d399' : node.color;
        ctx.beginPath();
        ctx.arc(dotX, centerY, (node.speaking ? 4 : 3.2) * dpr, 0, Math.PI * 2);
        ctx.fill();

        // Label + subtext (clipped cleanly inside card)
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 4 * dpr, y, nodeW - 8 * dpr, nodeH);
        ctx.clip();

        const tx = alignRight ? x + nodeW - 19 * dpr : x + 19 * dpr;
        ctx.textAlign = alignRight ? 'right' : 'left';
        ctx.fillStyle = '#f1f5f9';
        ctx.font = `600 ${Math.round(10.5 * dpr)}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(node.label, tx, y + 14 * dpr);

        ctx.fillStyle = node.speaking ? '#86efac' : '#94a3b8';
        ctx.font = `500 ${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(
          `${node.sub}${node.encrypted ? ' 🔒' : ''}`,
          tx,
          y + 26.5 * dpr,
        );
        ctx.restore();
      };

      // Draw Left Radio Nodes
      for (let i = 0; i < radioNodes.length; i++) {
        drawNodeCard(radioNodes[i], leftX, nodeCenterY(i, radioNodes.length), false);
      }

      // Draw Right Target Nodes & record clickable hit rects (in CSS pixels)
      const nextHits: Array<{ x: number; y: number; w: number; h: number; convKey: string }> = [];
      for (let i = 0; i < targetNodes.length; i++) {
        const cyN = nodeCenterY(i, targetNodes.length);
        drawNodeCard(targetNodes[i], rightX, cyN, true);
        if (targetNodes[i].convKey) {
          nextHits.push({
            x: rightX / dpr,
            y: (cyN - nodeH * 0.5) / dpr,
            w: nodeW / dpr,
            h: nodeH / dpr,
            convKey: targetNodes[i].convKey!,
          });
        }
      }
      hitTargetsRef.current = nextHits;

      // Empty hint when no radios heard yet
      if (radioNodes.length === 0 && targetNodes.length === 0) {
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.font = `500 ${Math.round(10 * dpr)}px system-ui, -apple-system, sans-serif`;
        ctx.fillText('Waiting for callers…', leftX + 2 * dpr, cy + 3 * dpr);
        ctx.textAlign = 'right';
        ctx.fillText('Waiting for talkgroups…', rightX + nodeW - 2 * dpr, cy + 3 * dpr);
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [liveWaveRef]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onSelectConversationKey) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (const hit of hitTargetsRef.current) {
      if (x >= hit.x && x <= hit.x + hit.w && y >= hit.y && y <= hit.y + hit.h) {
        onSelectConversationKey(hit.convKey);
        return;
      }
    }
  };

  return (
    <div className="dmr-stage-card">
      <div
        className="dmr-stage-wrap"
        style={heightPx !== undefined ? { height: `${heightPx}px` } : undefined}
      >
        <canvas
          ref={canvasRef}
          className="dmr-stage-canvas"
          onClick={handleClick}
          aria-label="Live DMR TDMA and conversation activity visualizer"
        />
      </div>
      <div className="dmr-legend-bar" aria-label="Visualizer key">
        <span className="dmr-legend-heading">KEY</span>
        <span className="dmr-legend-item" title="Live unencrypted voice currently routed to speaker">
          <span className="dmr-key-line speaking" aria-hidden="true" />
          Live voice
        </span>
        <span className="dmr-legend-item" title="Active RF call or Tier III channel grant">
          <span className="dmr-key-line active" aria-hidden="true" />
          Active link / grant
        </span>
        <span className="dmr-legend-item" title="Recently ended transmission fading out">
          <span className="dmr-key-line recent" aria-hidden="true" />
          Recent / ended
        </span>
        <span className="dmr-legend-item" title="Encrypted DMR voice or data call">
          <span className="dmr-key-line encrypted" aria-hidden="true" />
          Encrypted
        </span>
        <span className="dmr-legend-item" title="Emergency priority grant">
          <span className="dmr-key-line emergency" aria-hidden="true" />
          Emergency
        </span>
        <span className="dmr-legend-sep" aria-hidden="true">·</span>
        <span className="dmr-legend-item" title="Right-hand channel node colour (overridden by saved Contact colour)">
          <span className="dmr-key-dot tg" aria-hidden="true" />
          Talkgroup
        </span>
        <span className="dmr-legend-item" title="Private / direct radio-to-radio call">
          <span className="dmr-key-dot priv" aria-hidden="true" />
          Private
        </span>
      </div>
    </div>
  );
};
