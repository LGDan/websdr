/**
 * MPT-1327 Control Channel Protocol Dissector & Session Tracker.
 *
 * Parses BCH-verified 48-bit MPT-1327 codewords:
 *   - ALH / ALHS / ALHD / ALHE / ALHR / ALHX / ALHF (Aloha slot invitations & idle markers)
 *   - GTC (Go To Channel — voice / traffic channel grants)
 *   - BCAST (System Broadcasts: SYSDEF 0..5 including Adjacent Site Control Channels & Vote Now Advice)
 *   - ACK / ACKI / ACKQ / ACKX / ACKV / ACKE / ACKT / ACKB (Acknowledgements)
 *   - AHY / AHYC / AHYX / AHYP / AHYQ / MARK / MAINT (Availability checks & system control)
 *   - CLEAR / MOVE (Traffic channel release & control channel handover)
 *   - HEAD + Data Codewords (SDM short data messages)
 */

import type {
  DecodedPacket,
  Mpt1327AdjacentSite,
  Mpt1327Grant,
  Mpt1327LiveState,
  Mpt1327RawFrame,
  Mpt1327SeenIdent,
} from '../types';

export interface Mpt1327ParsedCodeword {
  mnemonic: string;
  category: 'aloha' | 'grant' | 'bcast' | 'ack' | 'ahoy' | 'control' | 'data';
  prefix: number | null;
  ident1: number | null;
  ident2: number | null;
  channel: number | null;
  isGroup: boolean;
  adjSysId: number | null;
  adjSite: number | null;
  alohaWaitTime: number | null;
  alohaFrameLen: number | null;
  summary: string;
  details: Record<string, string | number | boolean | null>;
}

const ALOHA_SUBTYPES = ['ALH', 'ALHS', 'ALHD', 'ALHE', 'ALHR', 'ALHX', 'ALHF', 'ALH7'] as const;
const ACK_SUBTYPES = ['ACK', 'ACKI', 'ACKQ', 'ACKX', 'ACKV', 'ACKE', 'ACKT', 'ACKB'] as const;
const AHY_SUBTYPES = ['AHY', 'AHYC', 'AHYX', 'AHYP', 'AHYQ', 'MARK', 'MAINT', 'CLEAR'] as const;

const BCAST_SYSDEF_LABELS: Readonly<Record<number, string>> = {
  0: 'Announce Control Channel',
  1: 'Withdraw Control Channel',
  2: 'Call Maintenance Params',
  3: 'Registration Params',
  4: 'Adjacent Site Control Ch',
  5: 'Vote Now Advice',
  6: 'System Parameters',
  7: 'Extended System Broadcast',
};

function readBits(info6: Uint8Array, startBit: number, width: number): number {
  let out = 0;
  for (let i = 0; i < width; i++) {
    const bitIdx = startBit + i;
    const bit = (info6[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
    out = (out << 1) | bit;
  }
  return out >>> 0;
}

function writeBits(info6: Uint8Array, startBit: number, width: number, value: number): void {
  for (let i = 0; i < width; i++) {
    const bitIdx = startBit + i;
    const bit = (value >>> (width - 1 - i)) & 1;
    if (bit) info6[bitIdx >>> 3] |= 1 << (7 - (bitIdx & 7));
    else info6[bitIdx >>> 3] &= ~(1 << (7 - (bitIdx & 7)));
  }
}

export function formatMpt1327Ident(prefix: number, ident: number): string {
  if (ident === 0) return 'ALL/DUMMY';
  if (ident === 8190) return `${String(prefix).padStart(3, '0')}-ALLI`;
  if (ident === 8191) return `${String(prefix).padStart(3, '0')}-DUMMY`;
  if (ident === 8187) return `${String(prefix).padStart(3, '0')}-REGI`;
  if (ident === 8188) return `${String(prefix).padStart(3, '0')}-DIVERT`;
  if (ident === 8189) return `${String(prefix).padStart(3, '0')}-SYSI`;
  return `${String(prefix).padStart(3, '0')}-${String(ident).padStart(4, '0')}`;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

function extractAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i] & 0x7f;
    if (c >= 32 && c <= 126) out += String.fromCharCode(c);
  }
  return out.trim();
}

/** Parses a single BCH-verified 48-bit (6-byte) MPT-1327 codeword. */
export function parseMpt1327Codeword(info6: Uint8Array): Mpt1327ParsedCodeword {
  const isAddress = readBits(info6, 0, 1) === 1;
  if (!isAddress) {
    const text = extractAscii(info6);
    return {
      mnemonic: 'DCW',
      category: 'data',
      prefix: null,
      ident1: null,
      ident2: null,
      channel: null,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary: text.length >= 2 ? `DCW Data · "${text}"` : `DCW Data · ${bytesToHex(info6)}`,
      details: {
        Type: 'Data Codeword (DCW)',
        'Payload Hex': bytesToHex(info6),
        ...(text.length >= 2 ? { 'ASCII Hint': text } : {}),
      },
    };
  }

  const pfix = readBits(info6, 1, 7);
  const ident1 = readBits(info6, 8, 13);
  const cat = readBits(info6, 21, 3);
  const sub = readBits(info6, 24, 3);

  // CAT 0: GTC (Go To Channel — Traffic Channel Grant)
  if (cat === 0) {
    const channel = readBits(info6, 24, 10);
    const dFlag = readBits(info6, 34, 1);
    const ident2 = readBits(info6, 35, 13);
    const isGroup = dFlag === 1 || ident1 >= 8100;
    const id1Str = formatMpt1327Ident(pfix, ident1);
    const id2Str = ident2 > 0 ? formatMpt1327Ident(pfix, ident2) : null;
    const partyStr = id2Str ? `${id2Str} → ${id1Str}` : id1Str;
    return {
      mnemonic: 'GTC',
      category: 'grant',
      prefix: pfix,
      ident1,
      ident2: ident2 > 0 ? ident2 : null,
      channel,
      isGroup,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary: `GTC · CH ${channel} · ${partyStr}${isGroup ? ' [Group]' : ''}`,
      details: {
        Message: 'GTC (Go To Traffic Channel)',
        'Traffic Channel': channel,
        'Target Ident': id1Str,
        'Calling Ident': id2Str,
        'Call Mode': isGroup ? 'Group / Extended' : 'Individual',
      },
    };
  }

  // CAT 1: ACK family
  if (cat === 1) {
    const mn = ACK_SUBTYPES[sub] ?? 'ACK';
    const qual = readBits(info6, 27, 8);
    const ident2 = readBits(info6, 35, 13);
    const id1Str = formatMpt1327Ident(pfix, ident1);
    const id2Str = ident2 > 0 ? formatMpt1327Ident(pfix, ident2) : null;
    return {
      mnemonic: mn,
      category: 'ack',
      prefix: pfix,
      ident1,
      ident2: ident2 > 0 ? ident2 : null,
      channel: null,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary: `${mn} · ${id1Str}${id2Str ? ` ↔ ${id2Str}` : ''}`,
      details: {
        Message: `${mn} (Acknowledgement)`,
        'Target Ident': id1Str,
        'Peer Ident': id2Str,
        Qualifier: `0x${qual.toString(16).toUpperCase().padStart(2, '0')}`,
      },
    };
  }

  // CAT 2: AHY / MARK / MAINT / CLEAR family
  if (cat === 2) {
    const mn = AHY_SUBTYPES[sub] ?? 'AHY';
    const channel = mn === 'CLEAR' ? readBits(info6, 27, 10) : null;
    const ident2 = readBits(info6, 35, 13);
    const id1Str = formatMpt1327Ident(pfix, ident1);
    const id2Str = ident2 > 0 ? formatMpt1327Ident(pfix, ident2) : null;
    return {
      mnemonic: mn,
      category: mn === 'CLEAR' || mn === 'MAINT' || mn === 'MARK' ? 'control' : 'ahoy',
      prefix: pfix,
      ident1,
      ident2: ident2 > 0 ? ident2 : null,
      channel,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary:
        mn === 'CLEAR' && channel
          ? `CLEAR · CH ${channel} · ${id1Str}`
          : `${mn} · ${id1Str}${id2Str ? ` ← ${id2Str}` : ''}`,
      details: {
        Message: mn === 'CLEAR' ? 'CLEAR (Channel Release)' : `${mn} (Ahoy / Control)`,
        'Target Ident': id1Str,
        'Peer Ident': id2Str,
        ...(channel !== null ? { Channel: channel } : {}),
      },
    };
  }

  // CAT 4: ALH (Aloha) & BCAST (System Broadcasts — sub=3 with SYSDEF in b1..5, SYS in b6..20!)
  if (cat === 4) {
    // Check BCAST (verified live on UK 162.701 MHz: b21..26 = 100 011 -> SYSDEF(5) + SYS(15) + CHAN(10) + ADJSITE(4))
    if (sub === 3 && (pfix !== 0 || ident1 !== 0)) {
      const sysDef = readBits(info6, 1, 5);
      const adjSysId = readBits(info6, 6, 15);
      const chan = readBits(info6, 27, 10);
      const adjSite = readBits(info6, 37, 4);
      const kindLabel = BCAST_SYSDEF_LABELS[sysDef] ?? `SYSDEF ${sysDef}`;
      const sysHex = `0x${adjSysId.toString(16).toUpperCase().padStart(4, '0')}`;
      return {
        mnemonic: 'BCAST',
        category: 'bcast',
        prefix: null,
        ident1: null,
        ident2: null,
        channel: chan > 0 ? chan : null,
        isGroup: false,
        adjSysId: adjSysId > 0 ? adjSysId : null,
        adjSite,
        alohaWaitTime: null,
        alohaFrameLen: null,
        summary: `BCAST · ${kindLabel} · SYS ${sysHex}${chan > 0 ? ` · CH ${chan}` : ''}${adjSite > 0 ? ` (Site #${adjSite})` : ''}`,
        details: {
          Message: 'BCAST (System Broadcast)',
          SYSDEF: `${sysDef} (${kindLabel})`,
          'Adjacent SYSID': sysHex,
          'Control Channel': chan,
          'Adjacent Site #': adjSite,
        },
      };
    }

    // Standard ALH / ALHS / ALHD / ALHE / ALHR / ALHX / ALHF
    const mn = ALOHA_SUBTYPES[sub] ?? 'ALH';
    const rsvd = readBits(info6, 27, 5);
    const activeFlag = readBits(info6, 32, 1);
    const waitTime = readBits(info6, 33, 3);
    const mVal = readBits(info6, 36, 5);
    const nVal = readBits(info6, 41, 7);
    const targetStr = ident1 > 0 ? formatMpt1327Ident(pfix, ident1) : 'All Units';
    return {
      mnemonic: mn,
      category: 'aloha',
      prefix: ident1 > 0 ? pfix : null,
      ident1: ident1 > 0 ? ident1 : null,
      ident2: null,
      channel: null,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: waitTime,
      alohaFrameLen: nVal,
      summary: `${mn} · ${targetStr} · WT=${waitTime} M=${mVal} N=${nVal}`,
      details: {
        Message: `${mn} (Aloha Control Idle)`,
        Target: targetStr,
        'Wait Time (WT)': waitTime,
        'Subdivision (M)': mVal,
        'Frame Slots (N)': nVal,
        Active: activeFlag === 1,
        Reserved: rsvd,
      },
    };
  }

  // CAT 5: MOVE / Control Channel Handover
  if (cat === 5) {
    const channel = readBits(info6, 24, 10);
    const id1Str = formatMpt1327Ident(pfix, ident1);
    return {
      mnemonic: 'MOVE',
      category: 'control',
      prefix: pfix,
      ident1,
      ident2: null,
      channel,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary: `MOVE · ${id1Str} → CH ${channel}`,
      details: {
        Message: 'MOVE (Control Channel Reallocation)',
        'Target Ident': id1Str,
        'New Channel': channel,
      },
    };
  }

  // CAT 6: HEAD (Multi-codeword Short Data / Extended Addressing)
  if (cat === 6) {
    const cwCount = readBits(info6, 24, 3);
    const id1Str = formatMpt1327Ident(pfix, ident1);
    return {
      mnemonic: 'HEAD',
      category: 'data',
      prefix: pfix,
      ident1,
      ident2: null,
      channel: null,
      isGroup: false,
      adjSysId: null,
      adjSite: null,
      alohaWaitTime: null,
      alohaFrameLen: null,
      summary: `HEAD · ${id1Str} · ${cwCount} data codeword(s)`,
      details: {
        Message: 'HEAD (Short Data / Multi-Codeword Header)',
        'Target Ident': id1Str,
        'Following DCWs': cwCount,
      },
    };
  }

  // CAT 3 (Requests) or CAT 7 (Extended)
  const id1Str = formatMpt1327Ident(pfix, ident1);
  const mn = cat === 3 ? 'RQS' : `CAT${cat}`;
  return {
    mnemonic: mn,
    category: 'control',
    prefix: ident1 > 0 ? pfix : null,
    ident1: ident1 > 0 ? ident1 : null,
    ident2: null,
    channel: null,
    isGroup: false,
    adjSysId: null,
    adjSite: null,
    alohaWaitTime: null,
    alohaFrameLen: null,
    summary: `${mn} · ${id1Str} · ${bytesToHex(info6)}`,
    details: {
      Message: mn,
      Ident: id1Str,
      'Raw Hex': bytesToHex(info6),
    },
  };
}

/** Stateful MPT-1327 trunking session tracker. */
export class Mpt1327SessionTracker {
  private locked = false;
  private freqHz = 0;
  private snrDb = 0;
  private cfoHz = 0;
  private sysId: number | null = null;
  private alohaLabel: string | null = null;
  private alohaWaitTime: number | null = null;
  private alohaFrameLen: number | null = null;
  private ccscCount = 0;
  private codewordsDecoded = 0;
  private grantsCount = 0;
  private bcastCount = 0;
  private bchCorrected = 0;
  private bchFailed = 0;

  private grants = new Map<number, Mpt1327Grant>();
  private adjacentSites = new Map<string, Mpt1327AdjacentSite>();
  private seenIdents = new Map<string, Mpt1327SeenIdent>();
  private packetSeq = 0;
  private lastAlohaLogMs = 0;
  private lastAlohaKey = '';

  public reset(): void {
    this.locked = false;
    this.sysId = null;
    this.alohaLabel = null;
    this.alohaWaitTime = null;
    this.alohaFrameLen = null;
    this.ccscCount = 0;
    this.codewordsDecoded = 0;
    this.grantsCount = 0;
    this.bcastCount = 0;
    this.bchCorrected = 0;
    this.bchFailed = 0;
    this.grants.clear();
    this.adjacentSites.clear();
    this.seenIdents.clear();
    this.lastAlohaLogMs = 0;
    this.lastAlohaKey = '';
  }

  public getLiveState(): Mpt1327LiveState {
    return {
      locked: this.locked,
      freqHz: this.freqHz,
      snrDb: this.snrDb,
      cfoHz: this.cfoHz,
      sysId: this.sysId,
      alohaLabel: this.alohaLabel,
      alohaWaitTime: this.alohaWaitTime,
      alohaFrameLen: this.alohaFrameLen,
      ccscCount: this.ccscCount,
      codewordsDecoded: this.codewordsDecoded,
      grantsCount: this.grantsCount,
      bcastCount: this.bcastCount,
      bchCorrected: this.bchCorrected,
      bchFailed: this.bchFailed,
      grants: Array.from(this.grants.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 16),
      adjacentSites: Array.from(this.adjacentSites.values())
        .sort((a, b) => a.adjSite - b.adjSite || a.sysId - b.sysId)
        .slice(0, 16),
      seenIdents: Array.from(this.seenIdents.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 32),
    };
  }

  private recordIdent(prefix: number, ident: number, activity: string, nowMs: number): void {
    if (ident <= 0 || ident >= 8187) return;
    const key = formatMpt1327Ident(prefix, ident);
    const prev = this.seenIdents.get(key);
    if (prev) {
      prev.hits++;
      prev.lastActivity = activity;
      prev.lastSeenMs = nowMs;
    } else {
      this.seenIdents.set(key, {
        key,
        prefix,
        ident,
        hits: 1,
        lastActivity: activity,
        lastSeenMs: nowMs,
      });
    }
  }

  public processFrame(frame: Mpt1327RawFrame): DecodedPacket[] {
    this.freqHz = frame.freqHz;
    this.snrDb = frame.snrDb;
    this.cfoHz = frame.cfoHz;
    this.bchCorrected += frame.bchCorrected;
    this.bchFailed += frame.bchFailed;

    if (frame.ccscValid && frame.sysId !== null) {
      this.locked = true;
      this.sysId = frame.sysId;
      this.ccscCount++;
    }

    const sysHex =
      this.sysId !== null ? `0x${this.sysId.toString(16).toUpperCase().padStart(4, '0')}` : '—';
    const packets: DecodedPacket[] = [];

    for (const cw6 of frame.codewords) {
      this.codewordsDecoded++;
      const parsed = parseMpt1327Codeword(cw6);

      if (parsed.category === 'aloha') {
        this.alohaLabel = parsed.mnemonic;
        this.alohaWaitTime = parsed.alohaWaitTime;
        this.alohaFrameLen = parsed.alohaFrameLen;
      } else if (parsed.category === 'grant' && parsed.channel !== null && parsed.prefix !== null && parsed.ident1 !== null) {
        this.grantsCount++;
        this.grants.set(parsed.channel, {
          channel: parsed.channel,
          prefix: parsed.prefix,
          ident1: parsed.ident1,
          ident2: parsed.ident2,
          isGroup: parsed.isGroup,
          lastSeenMs: frame.timestampMs,
        });
      } else if (parsed.category === 'bcast' && parsed.adjSysId !== null && parsed.channel !== null) {
        this.bcastCount++;
        const key = `${parsed.adjSysId}-${parsed.channel}`;
        this.adjacentSites.set(key, {
          sysId: parsed.adjSysId,
          channel: parsed.channel,
          adjSite: parsed.adjSite ?? 0,
          kind: String(parsed.details.SYSDEF ?? 'BCAST'),
          lastSeenMs: frame.timestampMs,
        });
      } else if (parsed.category === 'bcast') {
        this.bcastCount++;
      }

      if (parsed.prefix !== null && parsed.ident1 !== null) {
        this.recordIdent(parsed.prefix, parsed.ident1, parsed.summary, frame.timestampMs);
        if (parsed.ident2 !== null) {
          this.recordIdent(parsed.prefix, parsed.ident2, parsed.summary, frame.timestampMs);
        }
      }

      // Rate-limit idle broadcast ALH frames in the Packet Console (at most once every 5s)
      // while always logging addressed ALH, BCAST, GTC, AHY, ACK, CLEAR, MOVE, HEAD/DCW!
      if (parsed.category === 'aloha' && parsed.ident1 === null) {
        const isFirst = this.lastAlohaKey === '';
        if (!isFirst && frame.timestampMs - this.lastAlohaLogMs < 5000) {
          continue;
        }
        this.lastAlohaKey = `${sysHex}:${parsed.mnemonic}`;
        this.lastAlohaLogMs = frame.timestampMs;
      }

      packets.push({
        id: `mpt1327-${frame.timestampMs}-${++this.packetSeq}`,
        timestampMs: frame.timestampMs,
        freqHz: frame.freqHz,
        protocol: 'mpt1327',
        phyLabel: `MPT-1327 · ${parsed.mnemonic}`,
        sf: 7,
        bandwidthHz: 12_500,
        codingRate: 'BCH(63,48)',
        syncWord: frame.isTrafficChannel ? 0x3b28 : 0xc4d7,
        snrDb: frame.snrDb,
        cfoHz: frame.cfoHz,
        crcValid: true,
        payloadHex: bytesToHex(cw6),
        payloadBytes: Array.from(cw6),
        sourceLabel:
          parsed.prefix !== null && parsed.ident1 !== null
            ? formatMpt1327Ident(parsed.prefix, parsed.ident1)
            : `SYS ${sysHex}`,
        summary: `SYS ${sysHex} · ${parsed.summary}`,
        details: {
          'System ID (SYS)': sysHex,
          Channel: frame.isTrafficChannel ? 'Traffic (SYND)' : 'Control (SYNT)',
          ...parsed.details,
          'BCH Fixes': frame.bchCorrected,
        },
      });
    }

    return packets;
  }
}

// ---------------------------------------------------------------------------
// Synthetic Codeword Builders (for unit tests & in-app loopback)
// ---------------------------------------------------------------------------

export function buildMpt1327AlhCodeword(options?: {
  subtype?: number;
  waitTime?: number;
  m?: number;
  n?: number;
}): Uint8Array {
  const cw = new Uint8Array(6);
  writeBits(cw, 0, 1, 1); // Address CW
  writeBits(cw, 21, 3, 4); // CAT = 4 (ALH)
  writeBits(cw, 24, 3, (options?.subtype ?? 0) & 7);
  writeBits(cw, 32, 1, 1); // Active
  writeBits(cw, 33, 3, (options?.waitTime ?? 7) & 7);
  writeBits(cw, 36, 5, (options?.m ?? 0) & 31);
  writeBits(cw, 41, 7, (options?.n ?? 0) & 127);
  return cw;
}

export function buildMpt1327GtcCodeword(options: {
  prefix: number;
  ident1: number;
  channel: number;
  ident2?: number;
  isGroup?: boolean;
}): Uint8Array {
  const cw = new Uint8Array(6);
  writeBits(cw, 0, 1, 1);
  writeBits(cw, 1, 7, options.prefix & 0x7f);
  writeBits(cw, 8, 13, options.ident1 & 0x1fff);
  writeBits(cw, 21, 3, 0); // CAT = 0 (GTC)
  writeBits(cw, 24, 10, options.channel & 0x3ff);
  writeBits(cw, 34, 1, options.isGroup ? 1 : 0);
  writeBits(cw, 35, 13, (options.ident2 ?? 0) & 0x1fff);
  return cw;
}

export function buildMpt1327BcastAdjCodeword(options: {
  sysDef?: number;
  adjSysId: number;
  channel: number;
  adjSite?: number;
}): Uint8Array {
  const cw = new Uint8Array(6);
  writeBits(cw, 0, 1, 1);
  writeBits(cw, 1, 5, (options.sysDef ?? 5) & 0x1f);
  writeBits(cw, 6, 15, options.adjSysId & 0x7fff);
  writeBits(cw, 21, 3, 4); // CAT = 4
  writeBits(cw, 24, 3, 3); // sub = 3 (BCAST)
  writeBits(cw, 27, 10, options.channel & 0x3ff);
  writeBits(cw, 37, 4, (options.adjSite ?? 1) & 0x0f);
  writeBits(cw, 47, 1, 1);
  return cw;
}

export function buildMpt1327AhyCodeword(options: {
  prefix: number;
  ident1: number;
  ident2?: number;
  subtype?: number;
}): Uint8Array {
  const cw = new Uint8Array(6);
  writeBits(cw, 0, 1, 1);
  writeBits(cw, 1, 7, options.prefix & 0x7f);
  writeBits(cw, 8, 13, options.ident1 & 0x1fff);
  writeBits(cw, 21, 3, 2); // CAT = 2 (AHY)
  writeBits(cw, 24, 3, (options.subtype ?? 0) & 7);
  writeBits(cw, 35, 13, (options.ident2 ?? 0) & 0x1fff);
  return cw;
}
