/**
 * Motorola FLEX Paging Protocol Decoder & Synthetic Frame Encoder.
 *
 * Supports:
 *  - Sync 1 Mode detection: 1600/2-FSK (0x870C), 1600/4-FSK (0xB068),
 *    3200/2-FSK (0x7B18), 3200/4-FSK (0xDEA0), 6400/4-FSK (0x4C7C)
 *  - Frame Information Word (FIW) BCH(31,21) + 4-bit nibble checksum -> Cycle (0..14) & Frame (0..127)
 *  - 8×32 bit-interleaved block deinterleaving + BCH(31,21) FEC across all 11 blocks (88 words/phase)
 *  - Block Information Word (BIW), Short (7-digit) & Long (9-digit) Capcodes
 *  - Alphanumeric (Vector 5), Numeric (Vector 3/4), and Tone-Only (Vector 1/2) message extraction
 */

import { decodeBch3121, encodeFlexBch3121, reverseBits32 } from './bch3121';

export type FlexModeName =
  | '1600/2-FSK'
  | '1600/4-FSK'
  | '3200/2-FSK'
  | '3200/4-FSK'
  | '6400/4-FSK';

export interface FlexModeSpec {
  name: FlexModeName;
  codeA: number;
  symbolRate: 1600 | 3200;
  levels: 2 | 4;
  phases: 1 | 2 | 4;
}

export const FLEX_SYNC_B = 0xa6c6;
export const FLEX_SYNC_B_INV = 0x5939;

export const FLEX_MODE_SPECS: readonly FlexModeSpec[] = [
  { name: '1600/2-FSK', codeA: 0x870c, symbolRate: 1600, levels: 2, phases: 1 },
  { name: '1600/4-FSK', codeA: 0xb068, symbolRate: 1600, levels: 4, phases: 2 },
  { name: '3200/2-FSK', codeA: 0x7b18, symbolRate: 3200, levels: 2, phases: 2 },
  { name: '3200/4-FSK', codeA: 0xdea0, symbolRate: 3200, levels: 4, phases: 4 },
  { name: '6400/4-FSK', codeA: 0x4c7c, symbolRate: 3200, levels: 4, phases: 4 },
];

export interface FlexFiwInfo {
  valid: boolean;
  cycle: number; // 0..14
  frame: number; // 0..127
  repeat: boolean;
  lowTraffic: boolean;
  bchErrors: number;
}

export interface FlexMessage {
  capcode: string;
  phase: 'A' | 'B' | 'C' | 'D';
  mode: FlexModeName;
  cycle: number;
  frame: number;
  kind: 'alpha' | 'numeric' | 'tone';
  text: string;
  bchErrors: number;
}

const FLEX_NUMERIC_CHARS = '0123456789 U -][';

/** Decodes a 32-bit FLEX FIW word (supplied in MSB-first received shift order). */
export function decodeFlexFiw(rawMsbFirst: number): FlexFiwInfo {
  const bch = decodeBch3121(rawMsbFirst);
  if (!bch.valid) {
    return { valid: false, cycle: 0, frame: 0, repeat: false, lowTraffic: false, bchErrors: 3 };
  }
  const lsb = reverseBits32(bch.word);
  // 4-bit nibble checksum across bits 0..20 must equal 0xF mod 16
  const sum =
    (lsb & 0xf) +
    ((lsb >>> 4) & 0xf) +
    ((lsb >>> 8) & 0xf) +
    ((lsb >>> 12) & 0xf) +
    ((lsb >>> 16) & 0xf) +
    ((lsb >>> 20) & 0x1);
  if ((sum & 0xf) !== 0xf) {
    return { valid: false, cycle: 0, frame: 0, repeat: false, lowTraffic: false, bchErrors: 3 };
  }

  return {
    valid: true,
    cycle: (lsb >>> 4) & 0xf,
    frame: (lsb >>> 8) & 0x7f,
    repeat: ((lsb >>> 19) & 1) === 1,
    lowTraffic: ((lsb >>> 20) & 1) === 1,
    bchErrors: bch.errors,
  };
}

/** Encodes a FLEX FIW (cycle 0..14, frame 0..127) into MSB-first transmit bit order. */
export function encodeFlexFiwMsb(cycle: number, frame: number): number {
  const body = ((cycle & 0xf) << 4) | ((frame & 0x7f) << 8);
  const partialSum =
    ((body >>> 4) & 0xf) +
    ((body >>> 8) & 0xf) +
    ((body >>> 12) & 0xf) +
    ((body >>> 16) & 0xf) +
    ((body >>> 20) & 0x1);
  const checksum = (15 - (partialSum & 0xf)) & 0xf;
  const info21 = body | checksum;
  // encodeFlexBch3121 returns LSB-first; reverseBits32 puts it into MSB-first shift order
  return reverseBits32(encodeFlexBch3121(info21));
}

/**
 * Deinterleaves one 256-bit FLEX block (8 interleaved 32-bit codewords)
 * into 8 BCH-corrected 21-bit FLEX LSB-first words.
 */
export function deinterleaveFlexBlock(
  bits256: Uint8Array,
  offset = 0,
): { words21: Uint32Array; validFlags: Uint8Array; totalErrors: number } {
  const words21 = new Uint32Array(8);
  const validFlags = new Uint8Array(8);
  let totalErrors = 0;

  for (let w = 0; w < 8; w++) {
    let rawMsb = 0;
    for (let b = 0; b < 32; b++) {
      rawMsb = ((rawMsb << 1) | (bits256[offset + b * 8 + w] & 1)) >>> 0;
    }
    const dec = decodeBch3121(rawMsb);
    validFlags[w] = dec.valid ? 1 : 0;
    totalErrors += dec.errors;
    words21[w] = dec.valid ? reverseBits32(dec.word) & 0x1fffff : 0;
  }

  return { words21, validFlags, totalErrors };
}

/** Interleaves 8 × 21-bit FLEX LSB-first info words into 256 transmitted bits. */
export function interleaveFlexBlock(infoWords8: readonly number[]): Uint8Array {
  const msbWords = new Uint32Array(8);
  for (let w = 0; w < 8; w++) {
    msbWords[w] = reverseBits32(encodeFlexBch3121(infoWords8[w] ?? 0));
  }
  const out = new Uint8Array(256);
  for (let b = 0; b < 32; b++) {
    for (let w = 0; w < 8; w++) {
      out[b * 8 + w] = (msbWords[w] >>> (31 - b)) & 1;
    }
  }
  return out;
}

function decodeFlexAlphaWords(words: Uint32Array, startWord: number, numWords: number): string {
  // First word in alphanumeric message is fragment header (frag/maildrop/checksum);
  // 2nd word begins text at bit 7 (skipping signature bits 0..6) or bit 0 for continuations.
  let out = '';
  const end = Math.min(words.length, startWord + numWords);
  for (let i = startWord + 1; i < end; i++) {
    const w = words[i] & 0x1fffff;
    const firstChar = i === startWord + 1 ? 1 : 0; // skip 7-bit signature in 1st payload word
    for (let c = firstChar; c < 3; c++) {
      const ch = (w >>> (c * 7)) & 0x7f;
      if (ch === 0x00 || ch === 0x03 || ch === 0x04) continue; // NUL / ETX / EOT
      if (ch === 0x0a || ch === 0x0d) out += ' ';
      else if (ch >= 0x20 && ch <= 0x7e) out += String.fromCharCode(ch);
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function decodeFlexNumericWords(words: Uint32Array, startWord: number, numWords: number): string {
  let out = '';
  const end = Math.min(words.length, startWord + numWords);
  // First 2 bits of startWord are header/count; digits are 4-bit groups across 21-bit words
  let bitBuf = 0;
  let bitCount = 0;
  let skipped = false;
  for (let i = startWord; i < end; i++) {
    const w = words[i] & 0x1fffff;
    const startBit = !skipped ? 2 : 0;
    skipped = true;
    for (let b = startBit; b < 21; b++) {
      bitBuf |= ((w >>> b) & 1) << bitCount;
      bitCount++;
      if (bitCount === 4) {
        out += FLEX_NUMERIC_CHARS[bitBuf & 0xf] ?? ' ';
        bitBuf = 0;
        bitCount = 0;
      }
    }
  }
  return out.trim();
}

/**
 * Decodes one FLEX phase (up to 11 blocks = 88 words) into `FlexMessage` entries.
 */
export function decodeFlexPhaseBlocks(
  phaseBits: Uint8Array,
  phaseLetter: 'A' | 'B' | 'C' | 'D',
  mode: FlexModeName,
  fiw: FlexFiwInfo,
): FlexMessage[] {
  const numBlocks = Math.min(11, Math.floor(phaseBits.length / 256));
  if (numBlocks < 1) return [];

  const words = new Uint32Array(numBlocks * 8);
  const valid = new Uint8Array(numBlocks * 8);
  let totalErrors = fiw.bchErrors;

  for (let blk = 0; blk < numBlocks; blk++) {
    const res = deinterleaveFlexBlock(phaseBits, blk * 256);
    words.set(res.words21, blk * 8);
    valid.set(res.validFlags, blk * 8);
    totalErrors += res.totalErrors;
  }

  // Word 0 = Block Information Word (BIW)
  if (!valid[0]) return [];
  const biw = words[0];
  // Verify BIW 4-bit checksum
  const biwSum =
    (biw & 0xf) +
    ((biw >>> 4) & 0xf) +
    ((biw >>> 8) & 0xf) +
    ((biw >>> 12) & 0xf) +
    ((biw >>> 16) & 0xf) +
    ((biw >>> 20) & 0x1);
  if ((biwSum & 0xf) !== 0xf) return [];

  const addrStart = 1 + ((biw >>> 8) & 0x3); // skip extra BIW words (e.g. local time)
  const vecStart = (biw >>> 10) & 0x3f;
  if (vecStart <= addrStart || vecStart >= words.length) {
    // Idle / empty phase (no pages in this frame!)
    return [];
  }

  const messages: FlexMessage[] = [];
  let addrIdx = addrStart;

  while (addrIdx < vecStart) {
    if (!valid[addrIdx]) {
      addrIdx++;
      continue;
    }
    const aw = words[addrIdx];
    const vecIdx = vecStart + (addrIdx - addrStart);

    // Idle/filler address words (0x000000 or 0x1FFFFF)
    if (aw === 0 || aw === 0x1fffff) {
      addrIdx++;
      continue;
    }

    let capcode: string;
    let isLong = false;

    if (aw >= 0x008001 && aw <= 0x1e7fff) {
      // Standard 7-digit Short Capcode
      capcode = String(aw - 0x008000).padStart(7, '0');
    } else if (
      (aw >= 0x1e8000 && aw <= 0x1f7fff) &&
      addrIdx + 1 < vecStart &&
      valid[addrIdx + 1]
    ) {
      // 9-digit Long Capcode (2 consecutive address words)
      const aw2 = words[addrIdx + 1];
      const longVal = ((aw2 ^ 0x1fffff) * 32768) + (aw - 0x1e8000) + 2_068_480;
      capcode = String(longVal).padStart(9, '0');
      isLong = true;
    } else {
      addrIdx++;
      continue;
    }

    if (vecIdx < words.length && valid[vecIdx]) {
      const vw = words[vecIdx];
      const vecType = (vw >>> 4) & 0x7;

      if (vecType === 5) {
        // Alphanumeric Vector
        const msgStart = (vw >>> 7) & 0x7f;
        const msgWords = (vw >>> 14) & 0x7f;
        if (msgStart >= vecStart && msgWords >= 2 && msgStart + msgWords <= words.length) {
          const text = decodeFlexAlphaWords(words, msgStart, msgWords);
          if (text.length > 0) {
            messages.push({
              capcode,
              phase: phaseLetter,
              mode,
              cycle: fiw.cycle,
              frame: fiw.frame,
              kind: 'alpha',
              text,
              bchErrors: totalErrors,
            });
          }
        }
      } else if (vecType === 3 || vecType === 4) {
        // Numeric / Special Numeric Vector
        const msgStart = (vw >>> 7) & 0x7f;
        const msgWords = ((vw >>> 14) & 0x7) + 1;
        if (msgStart >= vecStart && msgStart + msgWords <= words.length) {
          const text = decodeFlexNumericWords(words, msgStart, msgWords);
          if (text.length > 0) {
            messages.push({
              capcode,
              phase: phaseLetter,
              mode,
              cycle: fiw.cycle,
              frame: fiw.frame,
              kind: 'numeric',
              text,
              bchErrors: totalErrors,
            });
          }
        }
      } else if (vecType === 1 || vecType === 2) {
        messages.push({
          capcode,
          phase: phaseLetter,
          mode,
          cycle: fiw.cycle,
          frame: fiw.frame,
          kind: 'tone',
          text: 'Tone-Only Alert',
          bchErrors: totalErrors,
        });
      }
    }

    addrIdx += isLong ? 2 : 1;
  }

  return messages;
}

/**
 * Encodes a complete synthetic 1600 bps 2-FSK FLEX frame (Sync 1 + FIW + Sync 2 + 11 blocks)
 * carrying an alphanumeric page for loopback self-tests & unit tests.
 */
export function encodeFlex1600FrameBits(options: {
  capcode: number;
  text: string;
  cycle?: number;
  frame?: number;
}): Uint8Array {
  const cycle = options.cycle ?? 4;
  const frame = options.frame ?? 57;

  // Build 11 blocks (88 × 21-bit words) for Phase A
  const words = new Uint32Array(88);
  const vecStart = 2; // Word 0 = BIW, Word 1 = Address, Word 2 = Vector, Word 3.. = Message
  const biwBody = (0 << 8) | (vecStart << 10);
  const biwSum =
    ((biwBody >>> 4) & 0xf) +
    ((biwBody >>> 8) & 0xf) +
    ((biwBody >>> 12) & 0xf) +
    ((biwBody >>> 16) & 0xf);
  words[0] = biwBody | ((15 - (biwSum & 0xf)) & 0xf);

  // Word 1: Short Capcode
  words[1] = (options.capcode + 0x008000) & 0x1fffff;

  // Pack text into 21-bit FLEX alphanumeric words starting at word 3:
  // Word 3 = fragment header (0), Word 4 = [7-bit sig=0 | char0 | char1], Word 5.. = [char | char | char]
  const chars = Array.from(options.text).map((c) => c.charCodeAt(0) & 0x7f);
  const msgWords: number[] = [0]; // fragment header
  let ci = 0;
  // First payload word holds 2 chars in bits 7..13 and 14..20
  let w1 = 0;
  if (ci < chars.length) w1 |= chars[ci++] << 7;
  if (ci < chars.length) w1 |= chars[ci++] << 14;
  msgWords.push(w1);
  while (ci < chars.length) {
    let w = 0;
    if (ci < chars.length) w |= chars[ci++];
    if (ci < chars.length) w |= chars[ci++] << 7;
    if (ci < chars.length) w |= chars[ci++] << 14;
    msgWords.push(w);
  }

  // Word 2: Alphanumeric Vector (type=5, start=3, len=msgWords.length)
  words[2] = (5 << 4) | (3 << 7) | ((msgWords.length & 0x7f) << 14);
  for (let i = 0; i < msgWords.length && 3 + i < 88; i++) {
    words[3 + i] = msgWords[i];
  }

  // Assemble bitstream:
  // BS1 (32 bits 0xAAAAAAAA) + ~A (0x78F3) + ~B (0x5939) + BS2 (0x5555) + A (0x870C) + B (0xA6C6)
  // + FIW (32 bits) + Sync2 (40 bits alternating) + 11 interleaved 256-bit blocks
  const syncBits = 32 + 16 + 16 + 16 + 16 + 16 + 32 + 40; // 184 bits = 115 ms @ 1600 bps
  const out = new Uint8Array(syncBits + 11 * 256);
  let pos = 0;
  const pushBits = (val: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) out[pos++] = (val >>> i) & 1;
  };
  pushBits(0xaaaaaaaa, 32);
  pushBits(0x870c ^ 0xffff, 16);
  pushBits(FLEX_SYNC_B_INV, 16);
  pushBits(0x5555, 16);
  pushBits(0x870c, 16);
  pushBits(FLEX_SYNC_B, 16);
  pushBits(encodeFlexFiwMsb(cycle, frame), 32);
  for (let i = 0; i < 40; i++) out[pos++] = i & 1; // Sync 2 (25 ms)

  for (let blk = 0; blk < 11; blk++) {
    const blkBits = interleaveFlexBlock(Array.from(words.subarray(blk * 8, blk * 8 + 8)));
    out.set(blkBits, pos);
    pos += 256;
  }
  return out;
}
