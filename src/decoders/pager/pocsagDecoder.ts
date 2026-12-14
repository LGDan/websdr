/**
 * POCSAG (ITU-R M.584-2) Protocol Decoder & Synthetic Batch Encoder.
 *
 * Decodes 512 / 1200 / 2400 bps POCSAG batches (16 × 32-bit BCH(31,21) codewords per batch):
 *  - 21-bit RIC / Capcode + 2-bit Function (0..3)
 *  - Alphanumeric (7-bit ASCII, LSB-first within each 7-bit char)
 *  - Numeric (4-bit BCD, LSB-first per nibble)
 *  - Tone-Only alerts
 */

import { decodeBch3121, encodeBch3121 } from './bch3121';

export const POCSAG_SYNC_WORD = 0x7cd215d8;
export const POCSAG_IDLE_WORD = 0x7a89c197;

const POCSAG_NUMERIC_CHARS = '0123456789*U -()';

export interface PocsagMessage {
  ric: number;
  func: number;
  baud: 512 | 1200 | 2400;
  kind: 'alpha' | 'numeric' | 'tone';
  text: string;
  bchErrors: number;
  codewordCount: number;
  rawHex: string;
}

function decodePocsagAlpha(dataWords: number[]): string {
  const bits: number[] = [];
  for (const w of dataWords) {
    // Message bits sit in bits 30..11 (20 bits MSB-first)
    for (let b = 30; b >= 11; b--) {
      bits.push((w >>> b) & 1);
    }
  }
  let out = '';
  for (let i = 0; i + 7 <= bits.length; i += 7) {
    // Each 7-bit ASCII char is transmitted LSB-first
    let ch = 0;
    for (let k = 0; k < 7; k++) {
      ch |= bits[i + k] << k;
    }
    if (ch === 0x00 || ch === 0x04) continue; // NUL / EOT padding
    if (ch === 0x0a || ch === 0x0d) {
      out += ' ';
    } else if (ch >= 0x20 && ch <= 0x7e) {
      out += String.fromCharCode(ch);
    } else {
      out += '·';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function decodePocsagNumeric(dataWords: number[]): string {
  let out = '';
  for (const w of dataWords) {
    // 5 nibbles of 4 bits (bits 30..11), each nibble transmitted LSB-first
    for (let nib = 0; nib < 5; nib++) {
      const shift = 27 - nib * 4;
      const raw4 = (w >>> shift) & 0xf;
      const rev4 =
        ((raw4 & 1) << 3) | ((raw4 & 2) << 1) | ((raw4 & 4) >>> 1) | ((raw4 & 8) >>> 3);
      out += POCSAG_NUMERIC_CHARS[rev4] ?? ' ';
    }
  }
  return out.trim();
}

function alphaPrintableRatio(text: string): number {
  if (text.length === 0) return 0;
  let good = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x20 && c <= 0x7e && text[i] !== '·') good++;
  }
  return good / text.length;
}

/**
 * Decodes one or more consecutive POCSAG batches (16 codewords per batch)
 * into structured `PocsagMessage` objects.
 */
export function decodePocsagBatches(
  batches: readonly Uint32Array[],
  baud: 512 | 1200 | 2400,
): PocsagMessage[] {
  const messages: PocsagMessage[] = [];
  let activeRic: number | null = null;
  let activeFunc = 0;
  let dataWords: number[] = [];
  let totalErrors = 0;

  const flush = () => {
    if (activeRic === null) return;
    const rawHex = dataWords
      .map((w) => ((w >>> 11) & 0xfffff).toString(16).toUpperCase().padStart(5, '0'))
      .join(' ');

    if (dataWords.length === 0) {
      messages.push({
        ric: activeRic,
        func: activeFunc,
        baud,
        kind: 'tone',
        text: `Tone-Only Alert (Func ${activeFunc})`,
        bchErrors: totalErrors,
        codewordCount: 1,
        rawHex: '',
      });
    } else {
      const alpha = decodePocsagAlpha(dataWords);
      const numeric = decodePocsagNumeric(dataWords);
      // ITU-R M.584: Func 0 is standard Numeric; Func 3 is Alphanumeric; Func 1/2 vary by network
      const preferNumeric =
        activeFunc === 0 || (activeFunc !== 3 && alphaPrintableRatio(alpha) < 0.75);
      const useAlpha = !preferNumeric && alpha.length > 0 && alphaPrintableRatio(alpha) >= 0.65;

      messages.push({
        ric: activeRic,
        func: activeFunc,
        baud,
        kind: useAlpha ? 'alpha' : 'numeric',
        text: useAlpha ? alpha : numeric || alpha,
        bchErrors: totalErrors,
        codewordCount: 1 + dataWords.length,
        rawHex,
      });
    }

    activeRic = null;
    dataWords = [];
    totalErrors = 0;
  };

  for (const batch of batches) {
    for (let slot = 0; slot < Math.min(16, batch.length); slot++) {
      const raw = batch[slot];
      const dec = decodeBch3121(raw);
      if (!dec.valid) {
        // Skip badly corrupted codeword (keep accumulating if message already open)
        if (activeRic !== null && dataWords.length > 0) totalErrors += 3;
        continue;
      }

      const cw = dec.word;
      if (cw === POCSAG_IDLE_WORD) {
        flush();
        continue;
      }

      const isMessage = ((cw >>> 31) & 1) === 1;
      if (!isMessage) {
        // Address codeword starts a new page
        flush();
        const frameIdx = slot >>> 1; // 0..7
        const addr18 = (cw >>> 13) & 0x3ffff;
        activeRic = (addr18 << 3) | frameIdx;
        activeFunc = (cw >>> 11) & 0x3;
        dataWords = [];
        totalErrors = dec.errors;
      } else if (activeRic !== null) {
        dataWords.push(cw);
        totalErrors += dec.errors;
      }
    }
  }

  flush();
  return messages;
}

/**
 * Encodes an alphanumeric or numeric POCSAG page into a complete bitstream
 * (576-bit preamble + Sync Word + 1+ 16-codeword batches) for loopback & unit tests.
 */
export function encodePocsagMessageBits(options: {
  ric: number;
  func?: number;
  text: string;
  kind?: 'alpha' | 'numeric';
}): Uint8Array {
  const func = options.func ?? (options.kind === 'numeric' ? 0 : 3);
  const frameIdx = options.ric & 7;
  const addr18 = (options.ric >>> 3) & 0x3ffff;
  const addrInfo21 = (0 << 20) | (addr18 << 2) | (func & 3);
  const addrCw = encodeBch3121(addrInfo21);

  const msgCodewords: number[] = [];
  if (options.kind === 'numeric') {
    const padded = options.text.toUpperCase();
    const nibbles: number[] = [];
    for (let i = 0; i < padded.length; i++) {
      const idx = POCSAG_NUMERIC_CHARS.indexOf(padded[i]);
      const val = idx >= 0 ? idx : 12; // space
      // Transmit LSB-first inside 4-bit nibble
      const rev = ((val & 1) << 3) | ((val & 2) << 1) | ((val & 4) >>> 1) | ((val & 8) >>> 3);
      nibbles.push(rev);
    }
    while (nibbles.length % 5 !== 0) nibbles.push(0x3); // space (12 reversed = 0011)
    for (let i = 0; i < nibbles.length; i += 5) {
      let info20 = 0;
      for (let k = 0; k < 5; k++) info20 = (info20 << 4) | nibbles[i + k];
      msgCodewords.push(encodeBch3121((1 << 20) | info20));
    }
  } else {
    const bits: number[] = [];
    for (let i = 0; i < options.text.length; i++) {
      const ch = options.text.charCodeAt(i) & 0x7f;
      for (let k = 0; k < 7; k++) bits.push((ch >>> k) & 1);
    }
    while (bits.length % 20 !== 0) bits.push(0);
    for (let i = 0; i < bits.length; i += 20) {
      let info20 = 0;
      for (let k = 0; k < 20; k++) info20 = (info20 << 1) | bits[i + k];
      msgCodewords.push(encodeBch3121((1 << 20) | info20));
    }
  }

  // Place address at frameIdx * 2, followed by message codewords across batches
  const startSlot = frameIdx * 2;
  const totalSlotsNeeded = startSlot + 1 + msgCodewords.length + 1;
  const numBatches = Math.ceil(totalSlotsNeeded / 16);
  const flatSlots = new Uint32Array(numBatches * 16).fill(POCSAG_IDLE_WORD);
  flatSlots[startSlot] = addrCw;
  for (let i = 0; i < msgCodewords.length; i++) {
    flatSlots[startSlot + 1 + i] = msgCodewords[i];
  }

  // Build bitstream: 576-bit 1010... preamble + per-batch [SyncWord + 16 codewords]
  const totalBits = 576 + numBatches * (17 * 32);
  const out = new Uint8Array(totalBits);
  let pos = 0;
  for (let i = 0; i < 576; i++) out[pos++] = (i & 1) === 0 ? 1 : 0;

  const pushWord = (w: number) => {
    for (let b = 31; b >= 0; b--) out[pos++] = (w >>> b) & 1;
  };
  for (let batch = 0; batch < numBatches; batch++) {
    pushWord(POCSAG_SYNC_WORD);
    for (let s = 0; s < 16; s++) pushWord(flatSlots[batch * 16 + s]);
  }
  return out;
}
