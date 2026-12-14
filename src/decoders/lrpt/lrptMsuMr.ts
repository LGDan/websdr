/**
 * Meteor-M2-4 LRPT M_PDU CCSDS Space Packet Deframer & MSU-MR Image Decoder.
 *
 * Extracts APID 64 (Ch1 Visible), APID 65 (Ch2 Near-IR), APID 66 (Ch3 SWIR),
 * APID 68 (Ch5 Thermal IR), and APID 70 (Onboard Time) from RS-corrected 892-byte VCDUs,
 * decompresses the 14 x (8x8) JPEG-baseline Huffman/DCT MCUs per packet (1568 px wide swath),
 * and composites live RGB/IR Earth imagery rows!
 */

export const LRPT_SWATH_WIDTH = 1568; // 196 MCUs x 8 pixels
export const LRPT_MCUS_PER_LINE = 196;
export const LRPT_MCUS_PER_PACKET = 14;

export type LrptCompositeMode = 'rgb122' | 'ch1' | 'ch2' | 'ch3' | 'ir';

export interface LrptStripEvent {
  timestampMs: number;
  width: number;
  /** Number of new image rows (always 8 = one MCU band). */
  height: number;
  /** Row index from top of pass (0, 8, 16, ...). */
  stripIndex: number;
  /** Packed RGBA bytes (`width * height * 4`). */
  rgba: Uint8ClampedArray;
  /** Per-channel grayscale rows (for re-compositing / channel switching). */
  ch64: Uint8Array | null;
  ch65: Uint8Array | null;
  ch66: Uint8Array | null;
  ch68: Uint8Array | null;
  activeApids: number[];
  onboardTime: string | null;
}

// ---------------------------------------------------------------------------
// Standard ITU-T T.81 JPEG Baseline Luminance Quantization, Zig-Zag & Huffman Tables
// ---------------------------------------------------------------------------

const JPEG_ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

// Standard JPEG Luminance Quantization Table (natural order)
const JPEG_LUMA_QUANT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

const DC_LUM_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUM_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const AC_LUM_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_LUM_VALS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12,
  0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16,
  0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39,
  0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
  0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79,
  0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98,
  0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
  0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4,
  0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
  0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

interface HuffmanTable {
  minCode: Int32Array;
  maxCode: Int32Array;
  valPtr: Int32Array;
  vals: Uint8Array;
  encCode: Uint16Array;
  encLen: Uint8Array;
}

function buildHuffmanTable(bits: readonly number[], vals: readonly number[]): HuffmanTable {
  const minCode = new Int32Array(17);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17);
  const encCode = new Uint16Array(256);
  const encLen = new Uint8Array(256);

  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    const count = bits[len - 1];
    if (count > 0) {
      valPtr[len] = k;
      minCode[len] = code;
      for (let i = 0; i < count; i++) {
        const sym = vals[k++];
        encCode[sym] = code;
        encLen[sym] = len;
        code++;
      }
      maxCode[len] = code - 1;
    }
    code <<= 1;
  }
  return { minCode, maxCode, valPtr, vals: Uint8Array.from(vals), encCode, encLen };
}

const HUFF_DC = buildHuffmanTable(DC_LUM_BITS, DC_LUM_VALS);
const HUFF_AC = buildHuffmanTable(AC_LUM_BITS, AC_LUM_VALS);

// Precompute 8x8 DCT/IDCT cosine basis matrix: C[u][x] = alpha(u) * cos((2x+1)*u*pi/16)
const DCT_COS = new Float64Array(64);
{
  for (let u = 0; u < 8; u++) {
    const alpha = u === 0 ? Math.sqrt(1 / 8) : Math.sqrt(2 / 8);
    for (let x = 0; x < 8; x++) {
      DCT_COS[u * 8 + x] = alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
}

function buildScaledQuant(q: number): Float32Array {
  const quality = Math.max(1, Math.min(100, q));
  const f = quality > 20 && quality < 50 ? 5000 / quality : 200 - 2 * quality;
  const out = new Float32Array(64);
  for (let i = 0; i < 64; i++) {
    const s = Math.round((JPEG_LUMA_QUANT[i] * f) / 100);
    out[i] = Math.max(1, s);
  }
  return out;
}

function idct8x8(coeffs: Float32Array, dst: Uint8Array, dstOffset: number, stride: number): void {
  const tmp = new Float64Array(64);
  // 1D IDCT along rows
  for (let y = 0; y < 8; y++) {
    const rowOff = y * 8;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let u = 0; u < 8; u++) {
        sum += coeffs[rowOff + u] * DCT_COS[u * 8 + x];
      }
      tmp[rowOff + x] = sum;
    }
  }
  // 1D IDCT along columns + level shift (+128)
  for (let y = 0; y < 8; y++) {
    const outRow = dstOffset + y * stride;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) {
        sum += tmp[v * 8 + x] * DCT_COS[v * 8 + y];
      }
      const px = Math.round(sum + 128);
      dst[outRow + x] = px <= 0 ? 0 : px >= 255 ? 255 : px;
    }
  }
}

function fdct8x8(src: Uint8Array, srcOffset: number, stride: number, quant: Float32Array): Int16Array {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y++) {
    const inRow = srcOffset + y * stride;
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < 8; x++) {
        sum += (src[inRow + x] - 128) * DCT_COS[u * 8 + x];
      }
      tmp[y * 8 + u] = sum;
    }
  }
  const out = new Int16Array(64);
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) {
        sum += tmp[y * 8 + u] * DCT_COS[v * 8 + y];
      }
      const idx = v * 8 + u;
      out[idx] = Math.round(sum / quant[idx]);
    }
  }
  return out;
}

class BitReader {
  private bitPos = 0;
  private readonly totalBits: number;

  constructor(private readonly data: Uint8Array, startByte: number) {
    this.bitPos = startByte * 8;
    this.totalBits = data.length * 8;
  }

  readBit(): number {
    if (this.bitPos >= this.totalBits) return -1;
    const b = (this.data[this.bitPos >>> 3] >>> (7 - (this.bitPos & 7))) & 1;
    this.bitPos++;
    return b;
  }

  readBits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const b = this.readBit();
      if (b < 0) return -1;
      v = (v << 1) | b;
    }
    return v;
  }

  decodeHuff(table: HuffmanTable): number {
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      const bit = this.readBit();
      if (bit < 0) return -1;
      code = (code << 1) | bit;
      if (table.maxCode[len] >= 0 && code <= table.maxCode[len]) {
        const idx = table.valPtr[len] + (code - table.minCode[len]);
        return table.vals[idx];
      }
    }
    return -1;
  }
}

function receiveExtend(bits: number, n: number): number {
  if (n === 0) return 0;
  const threshold = 1 << (n - 1);
  return bits < threshold ? bits - ((1 << n) - 1) : bits;
}

function magnitudeCategory(val: number): { cat: number; bits: number } {
  if (val === 0) return { cat: 0, bits: 0 };
  const abs = Math.abs(val);
  let cat = 0;
  let t = abs;
  while (t > 0) {
    cat++;
    t >>>= 1;
  }
  const bits = val > 0 ? val : val + ((1 << cat) - 1);
  return { cat, bits };
}

/**
 * Decodes up to 14 JPEG-baseline luminance MCUs from an MSU-MR LRPT packet payload
 * into `dstRowBand` (`1568 * 8` bytes) starting at column `mcuId * 8`.
 */
export function decodeMsuMrPacketMcus(
  payload: Uint8Array,
  dstBand: Uint8Array,
): { mcuId: number; q: number; decodedMcus: number } | null {
  if (payload.length < 16) return null;
  const mcuId = payload[8];
  const q = payload[13];
  if (mcuId >= LRPT_MCUS_PER_LINE || q === 0 || q > 100) return null;

  const quant = buildScaledQuant(q);
  const reader = new BitReader(payload, 14);
  const block = new Float32Array(64);
  let prevDc = 0;
  let decodedMcus = 0;

  for (let m = 0; m < LRPT_MCUS_PER_PACKET; m++) {
    const colMcu = mcuId + m;
    if (colMcu >= LRPT_MCUS_PER_LINE) break;

    // 1. DC coefficient
    const dcCat = reader.decodeHuff(HUFF_DC);
    if (dcCat < 0 || dcCat > 11) break;
    let dcDiff = 0;
    if (dcCat > 0) {
      const dcBits = reader.readBits(dcCat);
      if (dcBits < 0) break;
      dcDiff = receiveExtend(dcBits, dcCat);
    }
    prevDc += dcDiff;
    block.fill(0);
    block[0] = prevDc * quant[0];

    // 2. AC coefficients (1..63 in zig-zag order)
    let k = 1;
    let ok = true;
    while (k < 64) {
      const sym = reader.decodeHuff(HUFF_AC);
      if (sym < 0) {
        ok = false;
        break;
      }
      if (sym === 0x00) break; // EOB
      if (sym === 0xf0) {
        k += 16; // ZRL (16 zeros)
        continue;
      }
      const run = sym >>> 4;
      const size = sym & 0x0f;
      k += run;
      if (k >= 64) {
        ok = false;
        break;
      }
      const acBits = reader.readBits(size);
      if (acBits < 0) {
        ok = false;
        break;
      }
      const val = receiveExtend(acBits, size);
      const natIdx = JPEG_ZIGZAG[k];
      block[natIdx] = val * quant[natIdx];
      k++;
    }

    if (!ok) break;
    idct8x8(block, dstBand, colMcu * 8, LRPT_SWATH_WIDTH);
    decodedMcus++;
  }

  return { mcuId, q, decodedMcus };
}

/**
 * Encodes 14 MCUs from a `1568 * 8` grayscale strip into a genuine Meteor MSU-MR CCSDS Space Packet
 * (6-byte CCSDS header + 8-byte timestamp + 6-byte MSU-MR header + JPEG Huffman bitstream).
 */
export function encodeMsuMrPacket(options: {
  apid: number;
  seqCount: number;
  mcuId: number;
  q?: number;
  bandPixels: Uint8Array;
}): Uint8Array {
  const q = options.q ?? 75;
  const quant = buildScaledQuant(q);

  const bitBytes: number[] = [];
  let curByte = 0;
  let curBits = 0;
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      curByte = (curByte << 1) | ((val >>> i) & 1);
      curBits++;
      if (curBits === 8) {
        bitBytes.push(curByte);
        curByte = 0;
        curBits = 0;
      }
    }
  };

  let prevDc = 0;
  for (let m = 0; m < LRPT_MCUS_PER_PACKET; m++) {
    const colMcu = options.mcuId + m;
    if (colMcu >= LRPT_MCUS_PER_LINE) break;
    const coeffs = fdct8x8(options.bandPixels, colMcu * 8, LRPT_SWATH_WIDTH, quant);

    // DC
    const dcDiff = coeffs[0] - prevDc;
    prevDc = coeffs[0];
    const dcMag = magnitudeCategory(dcDiff);
    pushBits(HUFF_DC.encCode[dcMag.cat], HUFF_DC.encLen[dcMag.cat]);
    if (dcMag.cat > 0) pushBits(dcMag.bits, dcMag.cat);

    // AC
    let zeroRun = 0;
    for (let k = 1; k < 64; k++) {
      const val = coeffs[JPEG_ZIGZAG[k]];
      if (val === 0) {
        zeroRun++;
      } else {
        while (zeroRun >= 16) {
          pushBits(HUFF_AC.encCode[0xf0], HUFF_AC.encLen[0xf0]);
          zeroRun -= 16;
        }
        const mag = magnitudeCategory(val);
        const sym = (zeroRun << 4) | mag.cat;
        pushBits(HUFF_AC.encCode[sym], HUFF_AC.encLen[sym]);
        pushBits(mag.bits, mag.cat);
        zeroRun = 0;
      }
    }
    if (zeroRun > 0) {
      pushBits(HUFF_AC.encCode[0x00], HUFF_AC.encLen[0x00]); // EOB
    }
  }
  if (curBits > 0) {
    bitBytes.push(curByte << (8 - curBits));
  }

  // Payload: 8-byte timestamp + 6-byte MSU-MR header + bitstream
  const payloadLen = 14 + bitBytes.length;
  const pkt = new Uint8Array(6 + payloadLen);
  // CCSDS Primary Header (version=0, type=0, secHdr=1, apid)
  pkt[0] = 0x08 | ((options.apid >>> 8) & 0x07);
  pkt[1] = options.apid & 0xff;
  pkt[2] = 0xc0 | ((options.seqCount >>> 8) & 0x3f);
  pkt[3] = options.seqCount & 0xff;
  const lenField = payloadLen - 1;
  pkt[4] = (lenField >>> 8) & 0xff;
  pkt[5] = lenField & 0xff;

  // MSU-MR header
  pkt[6 + 8] = options.mcuId & 0xff;
  pkt[6 + 9] = 0x00;
  pkt[6 + 10] = 0x00;
  pkt[6 + 11] = 0x00;
  pkt[6 + 12] = 0x00;
  pkt[6 + 13] = q & 0xff;
  pkt.set(bitBytes, 6 + 14);
  return pkt;
}

/** Composites available MSU-MR channel strips into an RGBA (`1568 * 8 * 4`) image strip. */
export function compositeLrptStrip(
  ch64: Uint8Array | null,
  ch65: Uint8Array | null,
  ch66: Uint8Array | null,
  ch68: Uint8Array | null,
  mode: LrptCompositeMode = 'rgb122',
): Uint8ClampedArray {
  const n = LRPT_SWATH_WIDTH * 8;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    let r = 0;
    let g = 0;
    let b = 0;
    const v1 = ch64 ? ch64[i] : 0;
    const v2 = ch65 ? ch65[i] : v1;
    const v3 = ch66 ? ch66[i] : v2;
    const ir = ch68 ? ch68[i] : 0;

    if (mode === 'ch1') {
      r = g = b = v1;
    } else if (mode === 'ch2') {
      r = g = b = v2;
    } else if (mode === 'ch3') {
      r = g = b = v3;
    } else if (mode === 'ir') {
      const inv = 255 - ir;
      r = g = b = inv;
    } else {
      // Classic Meteor-M2-4 "122" natural/vegetation RGB composite (falls back gracefully to IR at night)
      if (ch64 || ch65 || ch66) {
        r = v3 !== 0 && ch66 ? v3 : v2;
        g = v2;
        b = v1;
      } else {
        const inv = 255 - ir;
        r = g = b = inv;
      }
    }
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = 255;
  }
  return rgba;
}

/**
 * Stateful Meteor-M2-4 VCDU -> M_PDU -> MSU-MR Image Strip Assembler.
 */
export class MeteorMsuMrAssembler {
  private mpduBuf = new Uint8Array(0);
  private syncedMpdu = false;
  private stripIndex = 0;
  private compositeMode: LrptCompositeMode = 'rgb122';
  private onboardTime: string | null = null;
  private packetsDecoded = 0;

  // Current 8-row swath accumulators per APID (64, 65, 66, 68)
  private curBands = new Map<number, Uint8Array>();
  private curMaxMcu = new Map<number, number>();
  private seenApids = new Set<number>();

  setCompositeMode(mode: LrptCompositeMode): void {
    this.compositeMode = mode;
  }

  reset(): void {
    this.mpduBuf = new Uint8Array(0);
    this.syncedMpdu = false;
    this.stripIndex = 0;
    this.onboardTime = null;
    this.packetsDecoded = 0;
    this.curBands.clear();
    this.curMaxMcu.clear();
    this.seenApids.clear();
  }

  get stats(): {
    packetsDecoded: number;
    stripsDecoded: number;
    activeApids: number[];
    onboardTime: string | null;
  } {
    return {
      packetsDecoded: this.packetsDecoded,
      stripsDecoded: this.stripIndex,
      activeApids: Array.from(this.seenApids).sort((a, b) => a - b),
      onboardTime: this.onboardTime,
    };
  }

  /** Feeds one RS-decoded 892-byte VCDU and returns any completed 8-row Earth image strips. */
  processVcdu(vcdu892: Uint8Array): LrptStripEvent[] {
    if (vcdu892.length < 892) return [];
    const vcid = vcdu892[1] & 0x3f;
    // VCID 63 is CCSDS idle fill
    if (vcid === 63) return [];

    const fhp = ((vcdu892[6] & 0x07) << 8) | vcdu892[7];
    const dataZone = vcdu892.subarray(8, 892); // 884 bytes
    if (fhp === 0x7fe) return []; // idle M_PDU

    const strips: LrptStripEvent[] = [];

    if (!this.syncedMpdu) {
      if (fhp === 0x7ff || fhp >= dataZone.length) return [];
      this.mpduBuf = dataZone.slice(fhp);
      this.syncedMpdu = true;
    } else {
      const merged = new Uint8Array(this.mpduBuf.length + dataZone.length);
      merged.set(this.mpduBuf, 0);
      merged.set(dataZone, this.mpduBuf.length);
      this.mpduBuf = merged;
    }

    // Drain complete CCSDS Space Packets from mpduBuf
    let offset = 0;
    while (offset + 6 <= this.mpduBuf.length) {
      const apid = ((this.mpduBuf[offset] & 0x07) << 8) | this.mpduBuf[offset + 1];
      const pktDataLen = ((this.mpduBuf[offset + 4] << 8) | this.mpduBuf[offset + 5]) + 1;
      const totalLen = 6 + pktDataLen;

      // Idle/fill APID (2047) or implausible packet length -> resync on next FHP
      if (apid === 2047 || totalLen > 4096) {
        this.syncedMpdu = false;
        this.mpduBuf = new Uint8Array(0);
        break;
      }

      if (offset + totalLen > this.mpduBuf.length) break;

      const payload = this.mpduBuf.subarray(offset + 6, offset + totalLen);
      offset += totalLen;
      this.handleSpacePacket(apid, payload, strips);
    }

    if (offset > 0 && this.syncedMpdu) {
      this.mpduBuf = this.mpduBuf.slice(offset);
    }

    return strips;
  }

  /** Flushes any partially-filled final 8-row strip (useful at end of pass or loopback). */
  flushPendingStrip(): LrptStripEvent | null {
    if (this.curBands.size === 0) return null;
    return this.emitStrip();
  }

  private handleSpacePacket(apid: number, payload: Uint8Array, strips: LrptStripEvent[]): void {
    this.packetsDecoded++;

    if (apid === 70 && payload.length >= 12) {
      const hh = payload[8];
      const mm = payload[9];
      const ss = payload[10];
      if (hh < 24 && mm < 60 && ss < 60) {
        this.onboardTime = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')} UTC`;
      }
      return;
    }

    if (apid === 64 || apid === 65 || apid === 66 || apid === 68) {
      this.seenApids.add(apid);
      if (payload.length < 16) return;
      const mcuId = payload[8];
      if (mcuId >= LRPT_MCUS_PER_LINE) return;

      // Detect wrap-around to a new 8-row scan band (e.g. mcuId dropped back to 0)
      const prevMax = this.curMaxMcu.get(apid) ?? -1;
      if (prevMax >= 0 && mcuId <= prevMax) {
        strips.push(this.emitStrip());
      }

      let band = this.curBands.get(apid);
      if (!band) {
        band = new Uint8Array(LRPT_SWATH_WIDTH * 8);
        this.curBands.set(apid, band);
      }
      const res = decodeMsuMrPacketMcus(payload, band);
      if (res && res.decodedMcus > 0) {
        this.curMaxMcu.set(apid, mcuId);
      }
    }
  }

  private emitStrip(): LrptStripEvent {
    const ch64 = this.curBands.get(64) ?? null;
    const ch65 = this.curBands.get(65) ?? null;
    const ch66 = this.curBands.get(66) ?? null;
    const ch68 = this.curBands.get(68) ?? null;

    const rgba = compositeLrptStrip(ch64, ch65, ch66, ch68, this.compositeMode);
    const ev: LrptStripEvent = {
      timestampMs: Date.now(),
      width: LRPT_SWATH_WIDTH,
      height: 8,
      stripIndex: this.stripIndex++,
      rgba,
      ch64,
      ch65,
      ch66,
      ch68,
      activeApids: Array.from(this.seenApids).sort((a, b) => a - b),
      onboardTime: this.onboardTime,
    };

    this.curBands.clear();
    this.curMaxMcu.clear();
    return ev;
  }
}

/**
 * Generates a synthetic multi-band Earth weather swath (ocean, green landmass, swirling white clouds)
 * packed into real CCSDS VCDUs for end-to-end Meteor-M2-4 LRPT loopback testing!
 */
export function buildSyntheticMeteorVcdus(numStrips = 8): Uint8Array[] {
  const allPackets: Uint8Array[] = [];
  let seq = 0;

  // Build synthetic APID 64 (Visible Blue/Green), APID 65 (Near-IR Land), APID 66 (SWIR Clouds)
  const ch64 = new Uint8Array(LRPT_SWATH_WIDTH * 8);
  const ch65 = new Uint8Array(LRPT_SWATH_WIDTH * 8);
  const ch66 = new Uint8Array(LRPT_SWATH_WIDTH * 8);

  for (let strip = 0; strip < numStrips; strip++) {
    for (let y = 0; y < 8; y++) {
      const gy = strip * 8 + y;
      const ny = gy / (numStrips * 8);
      for (let x = 0; x < LRPT_SWATH_WIDTH; x++) {
        const nx = x / LRPT_SWATH_WIDTH;
        // Curved coastline + swirling weather front clouds
        const coast = 0.42 + 0.14 * Math.sin(ny * Math.PI * 2.2) + 0.06 * Math.cos(ny * 9);
        const isLand = nx > coast && nx < 0.88;
        const swirl =
          Math.sin((nx - 0.38) * 14 + Math.cos(ny * 10) * 1.8) *
          Math.cos((ny - 0.5) * 9 - nx * 4);
        const cloud = swirl > 0.35 ? Math.min(1, (swirl - 0.35) * 2.1) : 0;

        let v64: number; // Blue-ish visible
        let v65: number; // Near-IR (bright land, dark ocean!)
        let v66: number; // SWIR / Red

        if (isLand) {
          v64 = 78;
          v65 = 162;
          v66 = 110;
        } else {
          // Deep ocean
          v64 = 95;
          v65 = 42;
          v66 = 28;
        }
        // Blend bright white clouds on top
        v64 = Math.round(v64 * (1 - cloud) + 242 * cloud);
        v65 = Math.round(v65 * (1 - cloud) + 246 * cloud);
        v66 = Math.round(v66 * (1 - cloud) + 240 * cloud);

        const idx = y * LRPT_SWATH_WIDTH + x;
        ch64[idx] = v64;
        ch65[idx] = v65;
        ch66[idx] = v66;
      }
    }

    for (let mcu = 0; mcu < LRPT_MCUS_PER_LINE; mcu += LRPT_MCUS_PER_PACKET) {
      allPackets.push(encodeMsuMrPacket({ apid: 64, seqCount: seq++, mcuId: mcu, q: 70, bandPixels: ch64 }));
      allPackets.push(encodeMsuMrPacket({ apid: 65, seqCount: seq++, mcuId: mcu, q: 70, bandPixels: ch65 }));
      allPackets.push(encodeMsuMrPacket({ apid: 66, seqCount: seq++, mcuId: mcu, q: 70, bandPixels: ch66 }));
    }
  }

  // Pack all Space Packets sequentially into 892-byte CCSDS VCDUs (884-byte M_PDU data zone)
  let totalBytes = 0;
  for (const p of allPackets) totalBytes += p.length;
  const flat = new Uint8Array(totalBytes);
  const pktStarts: number[] = [];
  let pos = 0;
  for (const p of allPackets) {
    pktStarts.push(pos);
    flat.set(p, pos);
    pos += p.length;
  }

  const vcdus: Uint8Array[] = [];
  let vcduCnt = 0;
  let startPtrIdx = 0;
  for (let off = 0; off < flat.length; off += 884) {
    const vcdu = new Uint8Array(892);
    // VCDU Header: ver=01, SCID=0, VCID=5
    vcdu[0] = 0x40;
    vcdu[1] = 0x05;
    vcdu[2] = (vcduCnt >>> 16) & 0xff;
    vcdu[3] = (vcduCnt >>> 8) & 0xff;
    vcdu[4] = vcduCnt & 0xff;
    vcdu[5] = 0x00;
    vcduCnt++;

    // Find first packet header starting inside [off, off + 884)
    while (startPtrIdx < pktStarts.length && pktStarts[startPtrIdx] < off) {
      startPtrIdx++;
    }
    const fhp =
      startPtrIdx < pktStarts.length && pktStarts[startPtrIdx] < off + 884
        ? pktStarts[startPtrIdx] - off
        : 0x7ff;
    vcdu[6] = (fhp >>> 8) & 0x07;
    vcdu[7] = fhp & 0xff;

    const avail = Math.min(884, flat.length - off);
    vcdu.set(flat.subarray(off, off + avail), 8);
    if (avail < 884) {
      // Fill trailing space with idle APID 2047 header
      vcdu[8 + avail] = 0x07;
      vcdu[8 + avail + 1] = 0xff;
    }
    vcdus.push(vcdu);
  }

  return vcdus;
}
