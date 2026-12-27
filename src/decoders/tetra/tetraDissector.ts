/**
 * TETRA V+D Lower/Upper MAC, Broadcast, CMCE & Clear SDS Dissector (ETSI EN 300 392-2).
 *
 * Decodes live over-the-air:
 *   - BSCH (SYNC PDU): MCC, MNC, Country, Operator Hint, Colour Code, TN/FN/MN, Sharing Mode
 *   - BNCH (SYSINFO): Main Carrier Frequency, Duplex Spacing, Location Area, BS Service Details
 *     (including Air Interface Encryption AIE, Voice, SNDCP flags), Hyperframe Number
 *   - AACH (ACCESS-ASSIGN): Live 4-timeslot (TS1..TS4) Downlink/Uplink usage markers
 *   - SCH/F & SCH/HD (MAC-RESOURCE / MAC-BROADCAST): Encryption flag, 24-bit SSI/GSSI,
 *     Neighbour Cell frequencies (D-NWRK-BROADCAST), CMCE call events, Clear SDS text & LIP GPS
 */

import type {
  DecodedPacket,
  TetraLiveState,
  TetraNeighbourCell,
  TetraRawBurst,
  TetraSdsMessage,
  TetraSeenEntity,
  TetraSlotState,
} from '../types';
import {
  appendTetraCrc16,
  decodeTetraBlock23,
  encodeTetraRcpc23,
  makeTetraCellScrambleCode,
  parseTetraAach,
  readTetraBits,
  tetraInterleaveBits,
  tetraScrambleSequence,
} from './tetraFec';
import {
  TETRA_ETS_BITS,
  TETRA_ETS_OFFSET,
  TETRA_FREQ_CORR_BITS,
  TETRA_SLOT_BITS,
} from './tetraPhy';

const MCC_COUNTRIES: Record<number, string> = {
  202: 'Greece',
  204: 'Netherlands',
  206: 'Belgium',
  208: 'France',
  214: 'Spain',
  216: 'Hungary',
  219: 'Croatia',
  222: 'Italy',
  226: 'Romania',
  228: 'Switzerland',
  230: 'Czechia',
  231: 'Slovakia',
  232: 'Austria',
  234: 'United Kingdom',
  235: 'United Kingdom',
  238: 'Denmark',
  240: 'Sweden',
  242: 'Norway',
  244: 'Finland',
  246: 'Lithuania',
  247: 'Latvia',
  248: 'Estonia',
  250: 'Russia',
  260: 'Poland',
  262: 'Germany',
  268: 'Portugal',
  272: 'Ireland',
  274: 'Iceland',
  284: 'Bulgaria',
  286: 'Turkey',
  293: 'Slovenia',
  302: 'Canada',
  310: 'United States',
  311: 'United States',
  424: 'UAE',
  440: 'Japan',
  454: 'Hong Kong',
  460: 'China',
  502: 'Malaysia',
  505: 'Australia',
  525: 'Singapore',
  530: 'New Zealand',
  655: 'South Africa',
  724: 'Brazil',
};

const KNOWN_TETRA_NETWORKS: Record<string, string> = {
  '234:78': 'Airwave UK (Emergency Services)',
  '234:84': 'UK Commercial TETRA',
  '234:10': 'UK Commercial / Transport TETRA',
  '234:30': 'UK Commercial TETRA',
  '235:78': 'Airwave UK',
  '204:9001': 'C2000 (Netherlands Public Safety)',
  '206:1001': 'ASTRID (Belgium Public Safety)',
  '238:100': 'SINE (Denmark Public Safety)',
  '240:100': 'RAKEL (Sweden Public Safety)',
  '242:100': 'Nødnett (Norway Public Safety)',
  '244:100': 'VIRVE (Finland Public Safety)',
  '262:1001': 'BOS-Funk (Germany Public Safety)',
  '272:10': 'NDRS (Ireland Public Safety)',
};

const SHARING_MODES = [
  'Continuous',
  'Carrier sharing',
  'MCCH sharing',
  'Traffic carrier sharing',
] as const;

const OFFSET_KHZ = [0, 6.25, -6.25, 12.5] as const;

// ETSI EN 300 392-2 Table 21.74 duplex spacing lookup (MHz) for common UHF bands
function lookupDuplexSpacingMhz(freqBand: number, duplexIdx: number): number | null {
  if (duplexIdx === 0) return null;
  // Standard European UHF TETRA (380-470 MHz): bands 3 & 4
  if (freqBand === 3 || freqBand === 4) {
    const tbl = [null, 1.6, 4.5, 10, 7, 8, 9.5, 10];
    return tbl[duplexIdx] ?? null;
  }
  if (freqBand === 8 || freqBand === 9) {
    const tbl = [null, 1.6, 4.5, 10, 18, 45, 39, 45];
    return tbl[duplexIdx] ?? null;
  }
  return null;
}

export function computeTetraCarrierFreqHz(
  freqBand: number,
  carrierNum: number,
  offsetIdx: number,
): number {
  const offHz = (OFFSET_KHZ[offsetIdx & 3] ?? 0) * 1_000;
  return freqBand * 100_000_000 + carrierNum * 25_000 + offHz;
}

export function lookupTetraCountry(mcc: number): string | null {
  return MCC_COUNTRIES[mcc] ?? null;
}

export function lookupTetraNetworkHint(mcc: number, mnc: number): string | null {
  return KNOWN_TETRA_NETWORKS[`${mcc}:${mnc}`] ?? null;
}

function bitsToBytes(bits: Uint8Array, startBit: number, numBytes: number): Uint8Array {
  const out = new Uint8Array(numBytes);
  for (let i = 0; i < numBytes; i++) {
    let b = 0;
    const base = startBit + i * 8;
    if (base + 8 > bits.length) break;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | (bits[base + j] & 1);
    }
    out[i] = b;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

function decodePrintableText(bytes: Uint8Array): string | null {
  let out = '';
  let printable = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if ((c >= 32 && c <= 126) || c === 10 || c === 13) {
      out += String.fromCharCode(c);
      printable++;
    } else if (c >= 160 && c <= 255) {
      out += String.fromCharCode(c);
      printable++;
    }
  }
  const trimmed = out.trim();
  if (trimmed.length >= 2 && printable / Math.max(1, trimmed.length) >= 0.8) {
    return trimmed;
  }
  return null;
}

/**
 * Decodes ETSI TS 100 392-18-1 LIP Short Location Report (PDU type 0, PID 0x0A).
 * 25-bit signed longitude + 24-bit signed latitude starting right after 2-bit PDU type + 2-bit time elapsed.
 */
function tryDecodeLipGps(bits: Uint8Array, payloadStartBit: number): { lat: number; lon: number } | null {
  if (payloadStartBit + 53 > bits.length) return null;
  const pduType = readTetraBits(bits, payloadStartBit, 2);
  if (pduType !== 0) return null; // Only Short Location Report
  const lonRaw = readTetraBits(bits, payloadStartBit + 4, 25);
  const latRaw = readTetraBits(bits, payloadStartBit + 29, 24);
  const lonSigned = lonRaw & 0x1000000 ? lonRaw - 0x2000000 : lonRaw;
  const latSigned = latRaw & 0x800000 ? latRaw - 0x1000000 : latRaw;
  const lon = (lonSigned * 360) / 0x2000000;
  const lat = (latSigned * 180) / 0x1000000;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01)) {
    return null;
  }
  return { lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) };
}

function makeEmptySlots(): [TetraSlotState, TetraSlotState, TetraSlotState, TetraSlotState] {
  return [1, 2, 3, 4].map((ts) => ({
    timeslot: ts as 1 | 2 | 3 | 4,
    usage: 'idle' as const,
    usageMarker: null,
    label: 'Idle',
    ssi: null,
    encrypted: false,
    lastSeenMs: 0,
  })) as [TetraSlotState, TetraSlotState, TetraSlotState, TetraSlotState];
}

export class TetraSessionTracker {
  private readonly bschScram = tetraScrambleSequence(0, 120);
  private cellScramCode: number | null = null;
  private cellScram432: Uint8Array | null = null;

  private freqHz = 0;
  private snrDb = 0;
  private cfoHz = 0;
  private mcc: number | null = null;
  private mnc: number | null = null;
  private colorCode: number | null = null;
  private locationArea: number | null = null;
  private sysCode: number | null = null;
  private mainCarrierFreqHz: number | null = null;
  private mainFreqBand = 4;
  private duplexSpacingMhz: number | null = null;
  private airEncryption: boolean | null = null;
  private voiceService: boolean | null = null;
  private sndcpService: boolean | null = null;
  private sharingMode: string | null = null;
  private frameNum: number | null = null;
  private multiframeNum: number | null = null;
  private timeslotNum: number | null = null;
  private hyperframeNum: number | null = null;

  private bschDecoded = 0;
  private sysinfoDecoded = 0;
  private macDecoded = 0;
  private crcFailed = 0;
  private packetSeq = 0;
  private lastSysinfoPacketMs = 0;

  private slots: [TetraSlotState, TetraSlotState, TetraSlotState, TetraSlotState] = makeEmptySlots();
  private neighbours = new Map<number, TetraNeighbourCell>();
  private seenEntities = new Map<number, TetraSeenEntity>();
  private sdsMessages: TetraSdsMessage[] = [];

  public reset(): void {
    this.cellScramCode = null;
    this.cellScram432 = null;
    this.freqHz = 0;
    this.snrDb = 0;
    this.cfoHz = 0;
    this.mcc = null;
    this.mnc = null;
    this.colorCode = null;
    this.locationArea = null;
    this.sysCode = null;
    this.mainCarrierFreqHz = null;
    this.duplexSpacingMhz = null;
    this.airEncryption = null;
    this.voiceService = null;
    this.sndcpService = null;
    this.sharingMode = null;
    this.frameNum = null;
    this.multiframeNum = null;
    this.timeslotNum = null;
    this.hyperframeNum = null;
    this.bschDecoded = 0;
    this.sysinfoDecoded = 0;
    this.macDecoded = 0;
    this.crcFailed = 0;
    this.lastSysinfoPacketMs = 0;
    this.slots = makeEmptySlots();
    this.neighbours.clear();
    this.seenEntities.clear();
    this.sdsMessages = [];
  }

  public getLiveState(): TetraLiveState {
    const now = Date.now();
    // Expire stale slot activity labels after 4 seconds of silence
    const slotSnapshots = this.slots.map((s) =>
      s.lastSeenMs > 0 && now - s.lastSeenMs > 4_000
        ? { ...s, usage: 'idle' as const, label: 'Idle', ssi: null }
        : { ...s },
    ) as [TetraSlotState, TetraSlotState, TetraSlotState, TetraSlotState];

    return {
      locked: this.bschDecoded > 0,
      freqHz: this.freqHz,
      snrDb: this.snrDb,
      cfoHz: this.cfoHz,
      mcc: this.mcc,
      mnc: this.mnc,
      countryName: this.mcc !== null ? lookupTetraCountry(this.mcc) : null,
      networkHint:
        this.mcc !== null && this.mnc !== null ? lookupTetraNetworkHint(this.mcc, this.mnc) : null,
      colorCode: this.colorCode,
      locationArea: this.locationArea,
      sysCode: this.sysCode,
      mainCarrierFreqHz: this.mainCarrierFreqHz,
      duplexSpacingMhz: this.duplexSpacingMhz,
      airEncryption: this.airEncryption,
      voiceService: this.voiceService,
      sndcpService: this.sndcpService,
      sharingMode: this.sharingMode,
      frameNum: this.frameNum,
      multiframeNum: this.multiframeNum,
      timeslotNum: this.timeslotNum,
      hyperframeNum: this.hyperframeNum,
      bschDecoded: this.bschDecoded,
      sysinfoDecoded: this.sysinfoDecoded,
      macDecoded: this.macDecoded,
      crcFailed: this.crcFailed,
      slots: slotSnapshots,
      neighbours: Array.from(this.neighbours.values()).sort((a, b) => a.freqHz - b.freqHz),
      seenEntities: Array.from(this.seenEntities.values())
        .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
        .slice(0, 40),
      sdsMessages: this.sdsMessages.slice(0, 30),
    };
  }

  private advanceSlotCounter(): void {
    if (this.timeslotNum === null) return;
    this.timeslotNum++;
    if (this.timeslotNum > 4) {
      this.timeslotNum = 1;
      if (this.frameNum !== null) {
        this.frameNum++;
        if (this.frameNum > 18) {
          this.frameNum = 1;
          if (this.multiframeNum !== null) {
            this.multiframeNum = (this.multiframeNum + 1) % 60;
          }
        }
      }
    }
  }

  private toFloatSoft(soft: Int8Array, start: number, len: number): Float32Array {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = soft[start + i] / 127;
    }
    return out;
  }

  private recordEntity(
    ssi: number,
    kind: 'SSI' | 'GSSI' | 'Broadcast',
    encrypted: boolean,
    activity: string,
    nowMs: number,
  ): void {
    if (ssi <= 0 || ssi === 0xffffff) return;
    const prev = this.seenEntities.get(ssi);
    if (prev) {
      prev.hits++;
      prev.encrypted = encrypted;
      prev.lastActivity = activity;
      prev.lastSeenMs = nowMs;
      if (kind === 'GSSI') prev.kind = 'GSSI';
    } else {
      this.seenEntities.set(ssi, {
        ssi,
        kind,
        encrypted,
        hits: 1,
        lastActivity: activity,
        lastSeenMs: nowMs,
      });
    }
  }

  /**
   * Processes one synchronized 510-bit TETRA downlink burst and returns any
   * notable decoded control/SYSINFO/MAC/SDS packets for the Packet Console.
   */
  public processBurst(burst: TetraRawBurst): DecodedPacket[] {
    const packets: DecodedPacket[] = [];
    this.freqHz = burst.freqHz;
    this.snrDb = burst.snrDb;
    this.cfoHz = burst.cfoHz;

    if (burst.kind === 'SB') {
      // 1. Decode BSCH (bits 94..213 = 120 bits right before ETS@214)
      const bschSoft = this.toFloatSoft(burst.softBits, TETRA_ETS_OFFSET - 120, 120);
      const bschInfo = decodeTetraBlock23({
        rawSoftBits: bschSoft,
        scrambleBits: this.bschScram,
        K: 120,
        a: 11,
        infoBitsLen: 60,
      });
      if (bschInfo) {
        this.bschDecoded++;
        this.sysCode = readTetraBits(bschInfo, 0, 4);
        const cc = readTetraBits(bschInfo, 4, 6);
        this.timeslotNum = readTetraBits(bschInfo, 10, 2) + 1;
        this.frameNum = readTetraBits(bschInfo, 12, 5);
        this.multiframeNum = readTetraBits(bschInfo, 17, 6);
        const sharingIdx = readTetraBits(bschInfo, 23, 2);
        this.sharingMode = SHARING_MODES[sharingIdx] ?? 'Continuous';
        const mcc = readTetraBits(bschInfo, 31, 10);
        const mnc = readTetraBits(bschInfo, 41, 14);
        this.mcc = mcc;
        this.mnc = mnc;
        this.colorCode = cc;

        const nextCode = makeTetraCellScrambleCode(mcc, mnc, cc);
        if (this.cellScramCode !== nextCode) {
          this.cellScramCode = nextCode;
          this.cellScram432 = tetraScrambleSequence(nextCode, 432);
        }
      } else {
        this.crcFailed++;
        this.advanceSlotCounter();
      }

      // 2. Decode AACH (bits 252..281) & BK2 (BNCH/SYSINFO or SCH/HD, bits 282..497)
      if (this.cellScram432) {
        const aachSoft = this.toFloatSoft(burst.softBits, 252, 30);
        this.updateSlotFromAach(aachSoft, burst.timestampMs, 'SB');

        const bk2Soft = this.toFloatSoft(burst.softBits, 282, 216);
        const bk2Info = decodeTetraBlock23({
          rawSoftBits: bk2Soft,
          scrambleBits: this.cellScram432,
          K: 216,
          a: 101,
          infoBitsLen: 124,
        });
        if (bk2Info) {
          const pkt = this.dissectMacPdu(bk2Info, burst, 'BNCH/SCH-HD');
          if (pkt) packets.push(pkt);
        } else {
          this.crcFailed++;
        }
      }
      return packets;
    }

    // Normal Downlink Burst (NDB1 or NDB2)
    this.advanceSlotCounter();
    if (!this.cellScram432) return packets;

    // Assemble 30-bit AACH from BB1 (230..243) + BB2 (266..281)
    const aachSoft = new Float32Array(30);
    for (let i = 0; i < 14; i++) aachSoft[i] = burst.softBits[230 + i] / 127;
    for (let i = 0; i < 16; i++) aachSoft[14 + i] = burst.softBits[266 + i] / 127;
    const aach = this.updateSlotFromAach(aachSoft, burst.timestampMs, burst.kind);

    if (burst.kind === 'NDB1') {
      // Full-slot signalling (SCH/F: 432 bits across BK1=14..229 + BK2=282..497) or Traffic (TCH)
      const fullSoft = new Float32Array(432);
      for (let i = 0; i < 216; i++) fullSoft[i] = burst.softBits[14 + i] / 127;
      for (let i = 0; i < 216; i++) fullSoft[216 + i] = burst.softBits[282 + i] / 127;
      const schfInfo = decodeTetraBlock23({
        rawSoftBits: fullSoft,
        scrambleBits: this.cellScram432,
        K: 432,
        a: 103,
        infoBitsLen: 268,
      });
      if (schfInfo) {
        const pkt = this.dissectMacPdu(schfInfo, burst, 'SCH/F');
        if (pkt) packets.push(pkt);
      } else if (aach && aach.dlUsage !== null && aach.dlUsage >= 4 && this.timeslotNum !== null) {
        // Active Traffic slot (TCH/S voice or TCH data — doesn't use SCH/F CRC)
        const slot = this.slots[this.timeslotNum - 1];
        slot.usage = this.airEncryption ? 'encrypted' : 'traffic';
        slot.usageMarker = aach.dlUsage;
        slot.encrypted = Boolean(this.airEncryption);
        slot.label = this.airEncryption
          ? `Traffic #${aach.dlUsage} (Enc)`
          : `Traffic #${aach.dlUsage}`;
        slot.lastSeenMs = burst.timestampMs;
      }
    } else {
      // NDB2: two independent half-slots (BK1=14..229, BK2=282..497)
      for (const offset of [14, 282]) {
        const halfSoft = this.toFloatSoft(burst.softBits, offset, 216);
        const halfInfo = decodeTetraBlock23({
          rawSoftBits: halfSoft,
          scrambleBits: this.cellScram432,
          K: 216,
          a: 101,
          infoBitsLen: 124,
        });
        if (halfInfo) {
          const pkt = this.dissectMacPdu(halfInfo, burst, 'SCH/HD');
          if (pkt) packets.push(pkt);
        } else {
          this.crcFailed++;
        }
      }
    }

    return packets;
  }

  private updateSlotFromAach(
    aachSoft30: Float32Array,
    nowMs: number,
    burstKind: 'SB' | 'NDB1' | 'NDB2',
  ) {
    if (!this.cellScram432 || this.timeslotNum === null) return null;
    const aach = parseTetraAach(aachSoft30, this.cellScram432);
    if (!aach.parityOk) return null;

    const slot = this.slots[this.timeslotNum - 1];
    slot.lastSeenMs = nowMs;
    if (aach.dlUsage === null) {
      slot.usage = 'control';
      slot.label = burstKind === 'SB' ? 'Sync / MCCH' : 'Common Ctrl';
      slot.usageMarker = null;
    } else if (aach.dlUsage === 0) {
      slot.usage = burstKind === 'SB' ? 'control' : 'idle';
      slot.label = burstKind === 'SB' ? 'Sync / Idle' : 'Idle';
      slot.usageMarker = 0;
    } else if (aach.dlUsage <= 3) {
      slot.usage = 'control';
      slot.label = aach.dlUsage === 1 ? 'Assigned Ctrl' : 'Common Ctrl';
      slot.usageMarker = aach.dlUsage;
    } else {
      slot.usage = this.airEncryption ? 'encrypted' : 'traffic';
      slot.encrypted = Boolean(this.airEncryption);
      slot.usageMarker = aach.dlUsage;
      slot.label = this.airEncryption
        ? `Traffic #${aach.dlUsage} (Enc)`
        : `Traffic #${aach.dlUsage}`;
    }
    return aach;
  }

  private dissectMacPdu(
    bits: Uint8Array,
    burst: TetraRawBurst,
    channelLabel: string,
  ): DecodedPacket | null {
    this.macDecoded++;
    const macPduType = readTetraBits(bits, 0, 2);

    // MAC-BROADCAST (type 2)
    if (macPduType === 2) {
      const bcastType = readTetraBits(bits, 2, 2);
      if (bcastType === 0) {
        return this.dissectSysinfo(bits, burst, channelLabel);
      }
      if (bcastType === 1) {
        // ACCESS-DEFINE (Table 21.73) — silently tracked
        return null;
      }
      return null;
    }

    // MAC-RESOURCE (type 0)
    if (macPduType === 0) {
      return this.dissectMacResource(bits, burst, channelLabel);
    }

    return null;
  }

  private dissectSysinfo(
    bits: Uint8Array,
    burst: TetraRawBurst,
    channelLabel: string,
  ): DecodedPacket | null {
    this.sysinfoDecoded++;
    const mainCarrier = readTetraBits(bits, 4, 12);
    const freqBand = readTetraBits(bits, 16, 4);
    const offsetIdx = readTetraBits(bits, 20, 2);
    const duplexIdx = readTetraBits(bits, 22, 3);
    const numSecCch = readTetraBits(bits, 26, 2);
    const hfnOrCch = bits[43] & 1;
    if (hfnOrCch === 0) {
      this.hyperframeNum = readTetraBits(bits, 44, 16);
    }
    // MLE SYSINFO at bit 82 (Location Area 14b, Subscriber Class 16b, BS Service Details 12b)
    const la = readTetraBits(bits, 82, 14);
    const bsSvc = readTetraBits(bits, 112, 12);

    this.mainFreqBand = freqBand;
    this.mainCarrierFreqHz = computeTetraCarrierFreqHz(freqBand, mainCarrier, offsetIdx);
    this.duplexSpacingMhz = lookupDuplexSpacingMhz(freqBand, duplexIdx);
    this.locationArea = la;
    this.voiceService = ((bsSvc >>> 5) & 1) === 1;
    this.sndcpService = ((bsSvc >>> 2) & 1) === 1;
    this.airEncryption = ((bsSvc >>> 1) & 1) === 1;

    // Rate-limit SYSINFO log lines to once every 8 seconds per session so console stays clean
    if (this.lastSysinfoPacketMs > 0 && burst.timestampMs - this.lastSysinfoPacketMs < 8_000) {
      return null;
    }
    this.lastSysinfoPacketMs = burst.timestampMs;

    const bytes = bitsToBytes(bits, 0, Math.floor(bits.length / 8));
    const mccStr = this.mcc !== null ? String(this.mcc) : '?';
    const mncStr = this.mnc !== null ? String(this.mnc) : '?';
    const ccStr = this.colorCode !== null ? `CC${this.colorCode}` : 'CC?';
    const encStr = this.airEncryption ? 'Encrypted (AIE)' : 'Clear';
    const hint =
      this.mcc !== null && this.mnc !== null ? lookupTetraNetworkHint(this.mcc, this.mnc) : null;

    return {
      id: `tetra-${burst.timestampMs}-${++this.packetSeq}`,
      timestampMs: burst.timestampMs,
      freqHz: burst.freqHz,
      protocol: 'tetra',
      phyLabel: `TETRA · ${channelLabel}`,
      sf: 7,
      bandwidthHz: 25_000,
      codingRate: '2/3',
      syncWord: this.colorCode ?? 0,
      snrDb: burst.snrDb,
      cfoHz: burst.cfoHz,
      crcValid: true,
      payloadHex: bytesToHex(bytes),
      payloadBytes: Array.from(bytes),
      sourceLabel: `MCC ${mccStr} / MNC ${mncStr}`,
      summary: `SYSINFO · ${ccStr} LA ${la} · Main ${(this.mainCarrierFreqHz / 1_000_000).toFixed(4)} MHz · ${encStr}${hint ? ` (${hint})` : ''}`,
      details: {
        MCC: this.mcc,
        MNC: this.mnc,
        Country: this.mcc !== null ? lookupTetraCountry(this.mcc) : null,
        Network: hint,
        'Color Code': this.colorCode,
        'Location Area': la,
        'Main Carrier': `${(this.mainCarrierFreqHz / 1_000_000).toFixed(4)} MHz`,
        'Secondary CCH': numSecCch,
        'Air Encryption': this.airEncryption ? 'Yes (AIE)' : 'No (Clear)',
        'Voice Service': this.voiceService ? 'Yes' : 'No',
        'BS Service Flags': `0x${bsSvc.toString(16).toUpperCase().padStart(3, '0')}`,
      },
    };
  }

  private dissectMacResource(
    bits: Uint8Array,
    burst: TetraRawBurst,
    channelLabel: string,
  ): DecodedPacket | null {
    const encMode = readTetraBits(bits, 4, 2);
    const encrypted = encMode !== 0;
    const lenInd = readTetraBits(bits, 6, 6);
    const addrType = readTetraBits(bits, 12, 3);

    // Null / empty MAC-RESOURCE filler (addrType === 0, lenInd === 0)
    if (addrType === 0) return null;

    let pos = 15;
    let ssi: number | null = null;
    let eventLabel: number | null = null;
    let usageMarker: number | null = null;

    if (addrType === 1 || addrType === 3 || addrType === 4) {
      if (pos + 24 > bits.length) return null;
      ssi = readTetraBits(bits, pos, 24);
      pos += 24;
    } else if (addrType === 2) {
      if (pos + 10 > bits.length) return null;
      eventLabel = readTetraBits(bits, pos, 10);
      pos += 10;
    } else if (addrType === 5) {
      if (pos + 34 > bits.length) return null;
      ssi = readTetraBits(bits, pos, 24);
      eventLabel = readTetraBits(bits, pos + 24, 10);
      pos += 34;
    } else if (addrType === 6) {
      if (pos + 30 > bits.length) return null;
      ssi = readTetraBits(bits, pos, 24);
      usageMarker = readTetraBits(bits, pos + 24, 6);
      pos += 30;
    } else if (addrType === 7) {
      if (pos + 34 > bits.length) return null;
      ssi = readTetraBits(bits, pos, 24);
      eventLabel = readTetraBits(bits, pos + 24, 10);
      pos += 34;
    }

    // Power control flag (1b) + Slot granting flag (1b) + Channel alloc flag (1b)
    if (pos + 3 > bits.length) return null;
    const pwrCtrl = bits[pos++];
    if (pwrCtrl) pos += 4;
    const slotGrant = bits[pos++];
    if (slotGrant) pos += 8;
    const chanAlloc = bits[pos++];
    let allocNote = '';
    if (chanAlloc && pos + 20 <= bits.length) {
      const allocType = readTetraBits(bits, pos, 2);
      const tsAssigned = readTetraBits(bits, pos + 2, 4);
      const carrier = readTetraBits(bits, pos + 8, 12);
      const activeTs: number[] = [];
      for (let t = 0; t < 4; t++) {
        if ((tsAssigned >>> (3 - t)) & 1) activeTs.push(t + 1);
      }
      if (carrier > 0 && carrier < 4095) {
        const targetHz = computeTetraCarrierFreqHz(this.mainFreqBand, carrier, 0);
        allocNote = ` → ${(targetHz / 1_000_000).toFixed(4)} MHz TS[${activeTs.join(',') || '-'}]`;
      } else if (activeTs.length > 0) {
        allocNote = ` → TS[${activeTs.join(',')}]`;
      }
      pos += 20 + (allocType === 3 ? 2 : 0);
    }

    // Update live timeslot & entity directory
    const ts = (this.timeslotNum ?? 1) as 1 | 2 | 3 | 4;
    const slot = this.slots[ts - 1];
    if (ssi !== null && ssi !== 0xffffff) {
      slot.ssi = ssi;
      slot.encrypted = encrypted;
      slot.lastSeenMs = burst.timestampMs;
      if (usageMarker !== null) slot.usageMarker = usageMarker;
    }

    // Attempt clear TM-SDU (LLC -> MLE -> CMCE / Neighbour Broadcast / SDS) dissection when unencrypted
    let sduSummary = '';
    if (!encrypted && pos + 16 < bits.length && lenInd !== 0) {
      const sduRes = this.dissectClearTmSdu(bits, pos, ssi, burst.timestampMs);
      if (sduRes) sduSummary = sduRes;
    }

    const entityKind = ssi === 0xffffff ? 'Broadcast' : usageMarker !== null ? 'GSSI' : 'SSI';
    const activity =
      sduSummary ||
      (encrypted
        ? `Encrypted MAC-RESOURCE${allocNote}`
        : `Clear MAC-RESOURCE${allocNote}`);

    if (ssi !== null && ssi !== 0xffffff) {
      this.recordEntity(ssi, entityKind, encrypted, activity, burst.timestampMs);
    }

    // Only emit notable packets to the Packet Console (skip noisy empty broadcast polls)
    if (!sduSummary && !allocNote && (ssi === null || ssi === 0xffffff)) {
      return null;
    }

    const bytes = bitsToBytes(bits, 0, Math.min(20, Math.floor(bits.length / 8)));
    const ssiLabel =
      ssi === null
        ? eventLabel !== null
          ? `Event ${eventLabel}`
          : 'MAC'
        : ssi === 0xffffff
          ? 'Broadcast'
          : `${entityKind} ${ssi}`;

    return {
      id: `tetra-${burst.timestampMs}-${++this.packetSeq}`,
      timestampMs: burst.timestampMs,
      freqHz: burst.freqHz,
      protocol: 'tetra',
      phyLabel: `TETRA · TS${ts} ${channelLabel}`,
      sf: 7,
      bandwidthHz: 25_000,
      codingRate: '2/3',
      syncWord: this.colorCode ?? 0,
      snrDb: burst.snrDb,
      cfoHz: burst.cfoHz,
      crcValid: true,
      payloadHex: bytesToHex(bytes),
      payloadBytes: Array.from(bytes),
      sourceLabel: ssiLabel,
      summary: `TS${ts} · ${ssiLabel} · ${activity}${encrypted ? ' [Enc]' : ' [Clear]'}`,
      details: {
        Timeslot: ts,
        Channel: channelLabel,
        Address: ssiLabel,
        'Usage Marker': usageMarker,
        Encrypted: encrypted,
        LengthInd: lenInd,
      },
    };
  }

  private dissectClearTmSdu(
    bits: Uint8Array,
    llcStart: number,
    dstSsi: number | null,
    nowMs: number,
  ): string | null {
    // LLC PDU type (4 bits, EN 300 392-2 Table 21.1):
    // 0 = BL-ADATA, 1 = BL-DATA, 2 = BL-UDATA (4b header), 3 = BL-ACK
    if (llcStart + 12 >= bits.length) return null;
    const llcType = readTetraBits(bits, llcStart, 4);
    let mlePos = llcStart + 4;
    if (llcType === 0 || llcType === 1) mlePos += 2; // + N(S), N(R)
    else if (llcType !== 2) return null;

    if (mlePos + 8 >= bits.length) return null;
    const mleProto = readTetraBits(bits, mlePos, 3);
    const pduPos = mlePos + 3;

    // MLE Protocol 5 = MLE (D-NWRK-BROADCAST = PDU type 2 -> Neighbour Cells!)
    if (mleProto === 5 && pduPos + 24 < bits.length) {
      const mlePdu = readTetraBits(bits, pduPos, 3);
      if (mlePdu === 2) {
        // D-NWRK-BROADCAST: Cell re-select params (16b) + Neighbour cell info count (3b)
        const count = readTetraBits(bits, pduPos + 19, 3);
        let nPos = pduPos + 22;
        let found = 0;
        for (let i = 0; i < count && nPos + 20 <= bits.length; i++) {
          const cellId = readTetraBits(bits, nPos, 5);
          const mainCarrier = readTetraBits(bits, nPos + 5, 12);
          const hasLa = bits[nPos + 17] & 1;
          nPos += 18;
          let nLa: number | null = null;
          if (hasLa && nPos + 14 <= bits.length) {
            nLa = readTetraBits(bits, nPos, 14);
            nPos += 14;
          }
          if (mainCarrier > 0 && mainCarrier < 4095) {
            const fHz = computeTetraCarrierFreqHz(this.mainFreqBand, mainCarrier, 0);
            this.neighbours.set(fHz, {
              freqHz: fHz,
              carrier: mainCarrier,
              locationArea: nLa,
              colorCode: cellId,
              lastSeenMs: nowMs,
            });
            found++;
          }
        }
        return found > 0 ? `D-NWRK-BROADCAST (${found} neighbour cell${found > 1 ? 's' : ''})` : null;
      }
      return null;
    }

    // MLE Protocol 2 = CMCE (Circuit Mode Control Entity: Call setup / TX granted / SDS)
    if (mleProto === 2 && pduPos + 10 < bits.length) {
      const cmcePdu = readTetraBits(bits, pduPos, 5);
      switch (cmcePdu) {
        case 0x00:
          return 'D-ALERT';
        case 0x02:
          return 'D-CONNECT';
        case 0x04:
          return 'D-DISCONNECT';
        case 0x05:
          return 'D-INFO';
        case 0x06:
          return 'D-RELEASE';
        case 0x07:
          return 'D-SETUP (Call Setup)';
        case 0x09:
          return 'D-TX CEASED';
        case 0x0b:
          return 'D-TX GRANTED';
        case 0x0f: {
          // D-SDS-DATA (Short Data Service, EN 300 392-2 Section 14.7.1.10)
          return this.dissectCmceSds(bits, pduPos + 5, dstSsi, nowMs);
        }
        default:
          return null;
      }
    }

    return null;
  }

  private dissectCmceSds(
    bits: Uint8Array,
    pos: number,
    dstSsi: number | null,
    nowMs: number,
  ): string {
    if (pos + 8 > bits.length) return 'D-SDS-DATA';
    const callingType = readTetraBits(bits, pos, 2);
    pos += 2;
    let srcSsi: number | null = null;
    if (callingType === 1 && pos + 24 <= bits.length) {
      srcSsi = readTetraBits(bits, pos, 24);
      pos += 24;
    } else if (callingType === 2 && pos + 48 <= bits.length) {
      srcSsi = readTetraBits(bits, pos, 24);
      pos += 48;
    }
    if (pos + 2 > bits.length) return 'D-SDS-DATA';
    const sdsType = readTetraBits(bits, pos, 2);
    pos += 2;

    let payloadLenBits = 0;
    if (sdsType === 0) payloadLenBits = 16;
    else if (sdsType === 1) payloadLenBits = 32;
    else if (sdsType === 2) payloadLenBits = 64;
    else if (pos + 11 <= bits.length) {
      payloadLenBits = readTetraBits(bits, pos, 11);
      pos += 11;
    }

    const availBits = Math.min(payloadLenBits, Math.max(0, bits.length - pos));
    if (sdsType === 3 && availBits >= 16) {
      const pid = readTetraBits(bits, pos, 8);
      if (pid === 0x0a) {
        const gps = tryDecodeLipGps(bits, pos + 8);
        if (gps) {
          const text = `GPS ${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}`;
          this.sdsMessages.unshift({
            id: `sds-${nowMs}-${++this.packetSeq}`,
            timestampMs: nowMs,
            srcSsi,
            dstSsi,
            protocol: 'LIP GPS',
            text,
            gps,
          });
          if (this.sdsMessages.length > 30) this.sdsMessages.length = 30;
          return `D-SDS LIP ${text}`;
        }
      }
      // Text SDS (PID 0x82 = SDS-TL Simple Text, or raw ASCII payload)
      const skipBits = pid === 0x82 ? 32 : 8;
      const numBytes = Math.floor(Math.max(0, availBits - skipBits) / 8);
      if (numBytes >= 2) {
        const text = decodePrintableText(bitsToBytes(bits, pos + skipBits, numBytes));
        if (text) {
          this.sdsMessages.unshift({
            id: `sds-${nowMs}-${++this.packetSeq}`,
            timestampMs: nowMs,
            srcSsi,
            dstSsi,
            protocol: pid === 0x82 ? 'SDS-TL Text' : `SDS PID 0x${pid.toString(16).toUpperCase()}`,
            text,
            gps: null,
          });
          if (this.sdsMessages.length > 30) this.sdsMessages.length = 30;
          return `D-SDS "${text.slice(0, 48)}"`;
        }
      }
    }
    return `D-SDS-DATA (Type ${sdsType + 1})`;
  }
}

/**
 * Helper for unit tests: builds a complete 510-bit TETRA Synchronization Burst (SB)
 * carrying valid BSCH (SYNC) + AACH + BNCH (SYSINFO) with ETSI EN 300 392-2 FEC & scrambling.
 */
export function buildTetraSyncSlotBits(options: {
  mcc: number;
  mnc: number;
  colorCode: number;
  timeslot?: number; // 1..4
  frameNum?: number; // 1..18
  multiframeNum?: number; // 0..59
  freqBand?: number;
  mainCarrier?: number;
  offsetIdx?: number;
  locationArea?: number;
  airEncryption?: boolean;
}): Uint8Array {
  const slot = new Uint8Array(TETRA_SLOT_BITS);

  const writeBits = (arr: Uint8Array, off: number, len: number, val: number) => {
    for (let i = 0; i < len; i++) {
      arr[off + i] = (val >>> (len - 1 - i)) & 1;
    }
  };

  // 1. Frequency correction field (bits 14..93)
  slot.set(TETRA_FREQ_CORR_BITS, 14);

  // 2. BSCH (60 info bits -> +16 CRC -> RCPC 2/3 -> interleave K=120,a=11 -> scramble e30=0)
  const bschInfo = new Uint8Array(60);
  writeBits(bschInfo, 0, 4, 2); // sysCode
  writeBits(bschInfo, 4, 6, options.colorCode);
  writeBits(bschInfo, 10, 2, (options.timeslot ?? 1) - 1);
  writeBits(bschInfo, 12, 5, options.frameNum ?? 1);
  writeBits(bschInfo, 17, 6, options.multiframeNum ?? 0);
  writeBits(bschInfo, 31, 10, options.mcc);
  writeBits(bschInfo, 41, 14, options.mnc);
  bschInfo[59] = 1; // lateEntry
  const bschCoded = encodeTetraRcpc23(appendTetraCrc16(bschInfo));
  const bschInt = tetraInterleaveBits(bschCoded, 120, 11);
  const bschScram = tetraScrambleSequence(0, 120);
  for (let i = 0; i < 120; i++) {
    slot[94 + i] = bschInt[i] ^ bschScram[i];
  }

  // 3. Extended Training Sequence (bits 214..251)
  slot.set(TETRA_ETS_BITS, TETRA_ETS_OFFSET);

  // 4. Cell scrambling code for AACH & BNCH
  const e30 = makeTetraCellScrambleCode(options.mcc, options.mnc, options.colorCode);
  const cellScram = tetraScrambleSequence(e30, 216);

  // AACH (30 bits at 252..281): valid even-weight idle marker 11 000000 000000 | 1011011010000000
  const aachPattern = '110000000000001011011010000000';
  for (let i = 0; i < 30; i++) {
    slot[252 + i] = (aachPattern.charCodeAt(i) - 48) ^ cellScram[i];
  }

  // 5. BNCH SYSINFO (124 info bits -> +16 CRC -> RCPC 2/3 -> interleave K=216,a=101 -> scramble)
  const sysInfo = new Uint8Array(124);
  writeBits(sysInfo, 0, 2, 2); // MAC-BROADCAST
  writeBits(sysInfo, 2, 2, 0); // SYSINFO
  writeBits(sysInfo, 4, 12, options.mainCarrier ?? 1626);
  writeBits(sysInfo, 16, 4, options.freqBand ?? 4);
  writeBits(sysInfo, 20, 2, options.offsetIdx ?? 0);
  writeBits(sysInfo, 22, 3, 7); // duplex 10 MHz
  writeBits(sysInfo, 82, 14, options.locationArea ?? 42);
  const bsSvc = 0x0d65 | (options.airEncryption ? 0x002 : 0);
  writeBits(sysInfo, 112, 12, bsSvc);

  const sysCoded = encodeTetraRcpc23(appendTetraCrc16(sysInfo));
  const sysInt = tetraInterleaveBits(sysCoded, 216, 101);
  for (let i = 0; i < 216; i++) {
    slot[282 + i] = sysInt[i] ^ cellScram[i];
  }

  return slot;
}
