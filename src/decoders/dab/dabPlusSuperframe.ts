import { rsDecodeDabPlusSuperframe } from './dabReedSolomon';
import { computeFibCrc16 } from './dabViterbi';

/**
 * ETSI TS 102 563 FireCode CRC-16 (poly 0x782F, init 0x0000, xorout 0x0000)
 * computed over superframe bytes `sf[2..10]` (9 bytes) to verify `sf[0..1]`.
 * Matches `CalcCRC::CalcCRC_FIRE_CODE(false, false, 0x782F)` in welle.io `tools.cpp`.
 */
export function computeFireCodeCrc16(bytes: Uint8Array, offset = 2, length = 9): number {
  let crc = 0x0000;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[offset + i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x782f) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export interface DabPlusFormat {
  dacRate48k: boolean; // true = 48 kHz, false = 32 kHz
  sbrFlag: boolean;
  aacChannelModeStereo: boolean;
  psFlag: boolean;
  mpegSurround: number;
  sampleRateHz: number;
  channels: number;
  codecDetail: string;
  /** Exact MPEG-4 AudioSpecificConfig bytes with 960-sample `frameLengthFlag = 1` for FAAD2. */
  audioSpecificConfig: Uint8Array;
  ascKey: string;
}

export interface DabPlusPadChunk {
  xpad: Uint8Array;
  fpad: Uint8Array;
}

export interface DabPlusSuperframeResult {
  format: DabPlusFormat;
  accessUnits: Uint8Array[];
  padChunks: DabPlusPadChunk[];
  rsCorrectedBytes: number;
  rsUncorrectableBlocks: number;
  auCrcOk: number;
  auCrcFailed: number;
}

/**
 * Builds the MPEG-4 AudioSpecificConfig for DAB+ (960-sample transform `frameLengthFlag = 1`)
 * with backwards-compatible explicit SBR and PS signaling, matching `AACDecoder` in welle.io.
 */
export function buildDabPlusAudioSpecificConfig(
  dacRate48k: boolean,
  sbrFlag: boolean,
  aacChannelModeStereo: boolean,
  psFlag: boolean,
): Uint8Array {
  // ISO/IEC 14496-3 samplingFrequencyIndex: 3 = 48k, 5 = 32k, 6 = 24k, 8 = 16k
  const coreSrIndex = dacRate48k ? (sbrFlag ? 6 : 3) : sbrFlag ? 8 : 5;
  const extSrIndex = dacRate48k ? 3 : 5;
  const coreChConfig = aacChannelModeStereo ? 2 : 1;

  const bytes: number[] = [];
  // AudioObjectType 2 (AAC-LC) + 4-bit coreSrIndex + 4-bit coreChConfig + 3-bit GASpecificConfig(100 = 960 transform)
  bytes.push((0b00010 << 3) | (coreSrIndex >> 1));
  bytes.push(((coreSrIndex & 1) << 7) | (coreChConfig << 3) | 0b100);

  if (sbrFlag) {
    // Explicit backwards-compatible SBR extension (sync 0x2B7, AOT 5, sbrPresent=1, extSrIndex)
    bytes.push(0x56);
    bytes.push(0xe5);
    bytes.push(0x80 | (extSrIndex << 3));

    if (psFlag) {
      // Explicit backwards-compatible PS extension (sync 0x548, psPresent=1)
      bytes[bytes.length - 1] |= 0x05;
      bytes.push(0x48);
      bytes.push(0x80);
    }
  }

  return new Uint8Array(bytes);
}

/**
 * Extracts DAB+ PAD (F-PAD + X-PAD) embedded in an AAC Access Unit's leading
 * Data Stream Element (DSE, syntax element ID = 4) per ETSI TS 102 563 Section 5.4.3.
 */
export function extractDabPlusAuPad(au: Uint8Array): DabPlusPadChunk | null {
  if (au.length < 4) return null;
  // Leading 3 bits == 4 (ID_DSE)
  if ((au[0] >> 5) !== 4) return null;

  // Read bit-aligned DSE header:
  //   3 bits id (4), 4 bits element_instance_tag, 1 bit data_byte_align_flag, 8 bits count (+8 if count==255)
  let padStart = 2;
  let padLen = au[1];
  if (padLen === 255) {
    if (au.length < 3) return null;
    padLen += au[2];
    padStart = 3;
  }

  // Must fit in AU and contain at least 2 bytes of F-PAD
  if (padLen < 2 || padStart + padLen > au.length) return null;

  // ETSI TS 102 563: F-PAD is the final 2 bytes; X-PAD precedes it (in reverse byte order)
  const xpadLen = padLen - 2;
  const xpad = au.slice(padStart, padStart + xpadLen);
  const fpad = au.slice(padStart + xpadLen, padStart + padLen);
  return { xpad, fpad };
}

/**
 * Stateful ETSI TS 102 563 DAB+ Superframe Framer & Decoder.
 *
 * Collects 5 × 24 ms logical frames (`sfLen = 15 * bitrateKbps`), locks onto FireCode
 * sync, runs RS(120, 110) FEC, validates per-AU CRC-16-CCITT, and outputs raw 960-sample
 * AAC Access Units + embedded PAD chunks.
 */
export class DabPlusSuperframeDecoder {
  private readonly frameLen: number;
  private readonly sfLen: number;
  private readonly subchIndex: number;
  private readonly ring: Uint8Array;
  private filledFrames = 0;
  private synced = false;
  private syncLossCount = 0;

  constructor(bitrateKbps: number) {
    this.frameLen = 3 * bitrateKbps;
    this.sfLen = 5 * this.frameLen;
    this.subchIndex = Math.floor(this.sfLen / 120);
    this.ring = new Uint8Array(this.sfLen);
  }

  reset(): void {
    this.ring.fill(0);
    this.filledFrames = 0;
    this.synced = false;
    this.syncLossCount = 0;
  }

  get isSynced(): boolean {
    return this.synced;
  }

  /**
   * Feeds one 24 ms logical frame (`3 * bitrateKbps` bytes).
   * Returns a decoded superframe every 5 logical frames (120 ms) once FireCode-locked.
   */
  pushLogicalFrame(frame: Uint8Array): DabPlusSuperframeResult | null {
    if (frame.length < this.frameLen) return null;

    if (!this.synced) {
      // Shift window by 1 logical frame to hunt for FireCode alignment on frame boundaries
      if (this.filledFrames < 5) {
        this.ring.set(frame.subarray(0, this.frameLen), this.filledFrames * this.frameLen);
        this.filledFrames++;
        if (this.filledFrames < 5) return null;
      } else {
        this.ring.copyWithin(0, this.frameLen, this.sfLen);
        this.ring.set(frame.subarray(0, this.frameLen), 4 * this.frameLen);
      }

      if (!this.checkFireCodeQuick(this.ring)) {
        // Also try RS-corrected candidate once per frame in case FireCode header had 1-5 byte errors
        const cand = this.ring.slice();
        const rs = rsDecodeDabPlusSuperframe(cand);
        if (rs.uncorrectableBlocks === 0 && this.checkFireCodeQuick(cand)) {
          this.ring.set(cand);
          this.synced = true;
          this.syncLossCount = 0;
          const res = this.parseSuperframe(this.ring, rs.correctedBytes, rs.uncorrectableBlocks);
          this.filledFrames = 0;
          return res;
        }
        return null;
      }

      this.synced = true;
      this.syncLossCount = 0;
      const res = this.decodeSynchronizedSuperframe(this.ring);
      this.filledFrames = 0;
      return res;
    }

    // Already synchronized: accumulate 5 full logical frames
    this.ring.set(frame.subarray(0, this.frameLen), this.filledFrames * this.frameLen);
    this.filledFrames++;
    if (this.filledFrames < 5) return null;
    this.filledFrames = 0;

    return this.decodeSynchronizedSuperframe(this.ring);
  }

  private checkFireCodeQuick(sf: Uint8Array): boolean {
    const stored = (sf[0] << 8) | sf[1];
    // Reject all-zero frame false positives and reserved rfa bit (bit 7 of sf[2] must be 0)
    if (stored === 0 && sf[2] === 0 && sf[3] === 0) return false;
    if ((sf[2] & 0x80) !== 0) return false;
    return computeFireCodeCrc16(sf, 2, 9) === stored;
  }

  private decodeSynchronizedSuperframe(sfBuf: Uint8Array): DabPlusSuperframeResult | null {
    const sf = sfBuf.slice();
    const rs = rsDecodeDabPlusSuperframe(sf);

    if (!this.checkFireCodeQuick(sf)) {
      this.syncLossCount++;
      if (this.syncLossCount >= 3) {
        this.synced = false;
        this.syncLossCount = 0;
      }
      return null;
    }
    this.syncLossCount = 0;
    return this.parseSuperframe(sf, rs.correctedBytes, rs.uncorrectableBlocks);
  }

  private parseSuperframe(
    sf: Uint8Array,
    rsCorrectedBytes: number,
    rsUncorrectableBlocks: number,
  ): DabPlusSuperframeResult | null {
    const fmtByte = sf[2];
    const dacRate48k = (fmtByte & 0x40) !== 0;
    const sbrFlag = (fmtByte & 0x20) !== 0;
    const aacChannelModeStereo = (fmtByte & 0x10) !== 0;
    const psFlag = (fmtByte & 0x08) !== 0;
    const mpegSurround = fmtByte & 0x07;

    const numAus = dacRate48k ? (sbrFlag ? 3 : 6) : sbrFlag ? 2 : 4;
    const auStart = new Int32Array(numAus + 1);
    auStart[0] = dacRate48k ? (sbrFlag ? 6 : 11) : sbrFlag ? 5 : 8;
    auStart[numAus] = this.subchIndex * 110; // payload bytes before RS parity

    // Unpack 12-bit au_start[1..numAus-1] starting at sf[3]
    for (let i = 1; i < numAus; i++) {
      const pairIdx = Math.floor((i - 1) / 2);
      const byteOff = 3 + pairIdx * 3;
      if ((i & 1) === 1) {
        auStart[i] = (sf[byteOff] << 4) | (sf[byteOff + 1] >> 4);
      } else {
        auStart[i] = ((sf[byteOff + 1] & 0x0f) << 8) | sf[byteOff + 2];
      }
    }

    const asc = buildDabPlusAudioSpecificConfig(
      dacRate48k,
      sbrFlag,
      aacChannelModeStereo,
      psFlag,
    );
    const sampleRateHz = dacRate48k ? 48_000 : 32_000;
    const channels = aacChannelModeStereo || psFlag ? 2 : 1;
    const profileLabel = sbrFlag ? (psFlag ? 'HE-AAC v2' : 'HE-AAC v1') : 'AAC-LC';
    const chLabel = channels === 2 ? 'Stereo' : 'Mono';

    const format: DabPlusFormat = {
      dacRate48k,
      sbrFlag,
      aacChannelModeStereo,
      psFlag,
      mpegSurround,
      sampleRateHz,
      channels,
      codecDetail: `${profileLabel} · ${sampleRateHz / 1000} kHz · ${chLabel}`,
      audioSpecificConfig: asc,
      ascKey: Array.from(asc).join(','),
    };

    const accessUnits: Uint8Array[] = [];
    const padChunks: DabPlusPadChunk[] = [];
    let auCrcOk = 0;
    let auCrcFailed = 0;

    for (let i = 0; i < numAus; i++) {
      const start = auStart[i];
      const end = auStart[i + 1];
      if (start < auStart[0] || end <= start + 2 || end > auStart[numAus]) {
        auCrcFailed++;
        continue;
      }

      const auWithCrc = sf.subarray(start, end);
      const auLen = auWithCrc.length - 2;
      const storedCrc = (auWithCrc[auLen] << 8) | auWithCrc[auLen + 1];
      const calcCrc = computeFibCrc16(auWithCrc, auLen);

      if (storedCrc !== calcCrc) {
        auCrcFailed++;
        continue;
      }

      auCrcOk++;
      const rawAu = sf.slice(start, start + auLen);
      accessUnits.push(rawAu);

      const pad = extractDabPlusAuPad(rawAu);
      if (pad) {
        padChunks.push(pad);
      }
    }

    return {
      format,
      accessUnits,
      padChunks,
      rsCorrectedBytes,
      rsUncorrectableBlocks,
      auCrcOk,
      auCrcFailed,
    };
  }
}
