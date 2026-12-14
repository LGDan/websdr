/**
 * Stateful Pager Dissector combining POCSAG (512/1200/2400) + Motorola FLEX (1600/3200/6400).
 * Produces `DecodedPacket` rows for the Packet Console and `PagerLiveState` for the UI panel.
 */

import type {
  DecodedPacket,
  PagerLiveState,
  PagerRawEvent,
  PagerRecentMessage,
} from '../types';
import { decodeFlexPhaseBlocks } from './flexDecoder';
import { decodePocsagBatches } from './pocsagDecoder';

const PHASE_LETTERS = ['A', 'B', 'C', 'D'] as const;

export class PagerSessionTracker {
  private msgCounter = 0;
  private flexMode: string | null = null;
  private flexCycle: number | null = null;
  private flexFrame: number | null = null;
  private flexSnrDb = 0;
  private flexLastSyncMs = 0;
  private flexSyncCount = 0;
  private pocsagBatchesDecoded = 0;
  private messagesDecoded = 0;
  private recentMessages: PagerRecentMessage[] = [];

  reset(): void {
    this.msgCounter = 0;
    this.flexMode = null;
    this.flexCycle = null;
    this.flexFrame = null;
    this.flexSnrDb = 0;
    this.flexLastSyncMs = 0;
    this.flexSyncCount = 0;
    this.pocsagBatchesDecoded = 0;
    this.messagesDecoded = 0;
    this.recentMessages = [];
  }

  getLiveState(): PagerLiveState {
    const now = Date.now();
    return {
      flexSynced: this.flexLastSyncMs > 0 && now - this.flexLastSyncMs < 8_000,
      flexMode: this.flexMode,
      flexCycle: this.flexCycle,
      flexFrame: this.flexFrame,
      flexSnrDb: this.flexSnrDb,
      flexLastSyncMs: this.flexLastSyncMs,
      flexSyncCount: this.flexSyncCount,
      pocsagBatchesDecoded: this.pocsagBatchesDecoded,
      messagesDecoded: this.messagesDecoded,
      recentMessages: this.recentMessages.slice(0, 20).map((m) => ({ ...m })),
    };
  }

  processEvent(ev: PagerRawEvent): DecodedPacket[] {
    const packets: DecodedPacket[] = [];

    if (ev.kind === 'pocsag') {
      this.pocsagBatchesDecoded += ev.batches.length;
      const msgs = decodePocsagBatches(ev.batches, ev.baud);
      for (const m of msgs) {
        this.msgCounter++;
        this.messagesDecoded++;
        const ricStr = String(m.ric).padStart(7, '0');
        const id = `pocsag-${ev.timestampMs}-${this.msgCounter}`;
        this.recentMessages.unshift({
          id,
          timestampMs: ev.timestampMs,
          protocol: 'pocsag',
          baudLabel: `${m.baud} bps`,
          capcode: ricStr,
          kind: m.kind,
          text: m.text,
          freqHz: ev.freqHz,
        });
        if (this.recentMessages.length > 25) this.recentMessages.length = 25;

        packets.push({
          id,
          timestampMs: ev.timestampMs,
          freqHz: ev.freqHz,
          protocol: 'pocsag',
          phyLabel: `${m.baud} bps · F${m.func}`,
          sf: 7,
          bandwidthHz: 16_000,
          codingRate: 'BCH(31,21)',
          syncWord: 0x7cd2,
          snrDb: ev.snrDb,
          cfoHz: ev.cfoHz,
          crcValid: m.bchErrors <= 4,
          payloadHex: m.rawHex,
          payloadBytes: [],
          sourceLabel: `RIC ${ricStr}`,
          summary: `POCSAG-${m.baud} [${ricStr}] ${m.kind === 'tone' ? m.text : `"${m.text}"`}`,
          details: {
            Protocol: 'POCSAG',
            Baud: `${m.baud} bps`,
            'RIC / Capcode': ricStr,
            Function: m.func,
            Type: m.kind,
            'Message Text': m.text,
            'BCH Corrections': m.bchErrors,
          },
        });
      }
      return packets;
    }

    // FLEX event
    this.flexMode = ev.mode;
    this.flexCycle = ev.fiw.cycle;
    this.flexFrame = ev.fiw.frame;
    this.flexSnrDb = ev.snrDb;
    this.flexLastSyncMs = ev.timestampMs;
    this.flexSyncCount++;

    for (let p = 0; p < ev.phaseBits.length; p++) {
      const phaseLetter = PHASE_LETTERS[p] ?? 'A';
      const msgs = decodeFlexPhaseBlocks(ev.phaseBits[p], phaseLetter, ev.mode, ev.fiw);
      for (const m of msgs) {
        this.msgCounter++;
        this.messagesDecoded++;
        const id = `flex-${ev.timestampMs}-${this.msgCounter}`;
        this.recentMessages.unshift({
          id,
          timestampMs: ev.timestampMs,
          protocol: 'flex',
          baudLabel: `${ev.mode} Ph.${m.phase}`,
          capcode: m.capcode,
          kind: m.kind,
          text: m.text,
          freqHz: ev.freqHz,
        });
        if (this.recentMessages.length > 25) this.recentMessages.length = 25;

        packets.push({
          id,
          timestampMs: ev.timestampMs,
          freqHz: ev.freqHz,
          protocol: 'flex',
          phyLabel: `${ev.mode} · Ph.${m.phase}`,
          sf: 7,
          bandwidthHz: 16_000,
          codingRate: 'BCH(31,21)',
          syncWord: 0xa6c6,
          snrDb: ev.snrDb,
          cfoHz: ev.cfoHz,
          crcValid: true,
          payloadHex: '',
          payloadBytes: [],
          sourceLabel: `CAP ${m.capcode}`,
          summary: `FLEX ${ev.mode} [${m.capcode}] (C${m.cycle}/F${m.frame}): ${m.kind === 'tone' ? m.text : `"${m.text}"`}`,
          details: {
            Protocol: 'Motorola FLEX',
            Mode: ev.mode,
            Phase: m.phase,
            Cycle: m.cycle,
            Frame: `${m.frame}/127`,
            Capcode: m.capcode,
            Type: m.kind,
            'Message Text': m.text,
            'BCH Corrections': m.bchErrors,
          },
        });
      }
    }

    return packets;
  }
}
