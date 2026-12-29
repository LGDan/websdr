/**
 * Pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–10).
 * Supports up to 213 UTF-8 bytes — ideal for WebSDR invite URLs & room keys with zero dependencies.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  totalDataCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignments: readonly number[];
}

// Exact ISO/IEC 18004 Table 9 parameters for ECC Level M (Versions 1..10)
const VERSION_SPECS_M: readonly QrVersionSpec[] = [
  { version: 1, size: 21, totalDataCodewords: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignments: [] },
  { version: 2, size: 25, totalDataCodewords: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignments: [6, 18] },
  { version: 3, size: 29, totalDataCodewords: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignments: [6, 22] },
  { version: 4, size: 33, totalDataCodewords: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignments: [6, 26] },
  { version: 5, size: 37, totalDataCodewords: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignments: [6, 30] },
  { version: 6, size: 41, totalDataCodewords: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignments: [6, 34] },
  { version: 7, size: 45, totalDataCodewords: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignments: [6, 22, 38] },
  { version: 8, size: 49, totalDataCodewords: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignments: [6, 24, 42] },
  { version: 9, size: 53, totalDataCodewords: 182, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 26, 46] },
  { version: 10, size: 57, totalDataCodewords: 216, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignments: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// BCH(15,5) format info for ECC Level M (indicator 00) + mask 0..7, XORed with 0x5412
function computeFormatBitsM(mask: number): number {
  const data = (0b00 << 3) | (mask & 0x07); // Level M = 00
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let bit = 14; bit >= 10; bit--) {
    if (rem & (1 << bit)) rem ^= poly << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

// BCH(18,6) version info for Versions >= 7
function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let bit = 17; bit >= 12; bit--) {
    if (rem & (1 << bit)) rem ^= poly << (bit - 12);
  }
  return (version << 12) | rem;
}

export interface QrMatrix {
  version: number;
  size: number;
  /** Row-major boolean modules (`1` = dark, `0` = light), length = size * size. */
  modules: Uint8Array;
}

/** Encodes a UTF-8 string into an ISO/IEC 18004 QR Code matrix (ECC Level M). */
export function generateQrMatrix(text: string): QrMatrix {
  const payload = new TextEncoder().encode(text);
  const spec = VERSION_SPECS_M.find((v) => {
    const countBits = v.version <= 9 ? 8 : 16;
    const neededBytes = Math.ceil((4 + countBits + payload.length * 8) / 8);
    return neededBytes <= v.totalDataCodewords;
  });
  if (!spec) {
    throw new Error(`QR payload too long (${payload.length} bytes, max 213 bytes).`);
  }

  // 1. Build bit stream: Byte mode (0100) + length + payload + terminator + pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, spec.version <= 9 ? 8 : 16);
  for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8);

  const totalDataBits = spec.totalDataCodewords * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(spec.totalDataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCodewords[i] = b;
  }
  const padBytes = [0xec, 0x11];
  let pIdx = 0;
  for (let i = bits.length / 8; i < spec.totalDataCodewords; i++) {
    dataCodewords[i] = padBytes[pIdx++ & 1];
  }

  // 2. Split into Reed-Solomon blocks & interleave data + ECC codewords
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const blk = dataCodewords.subarray(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEcc(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const blk = dataCodewords.subarray(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEcc(blk, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) interleaved.push(ec[i]);
  }

  // 3. Place fixed function patterns (finders, separators, timing, alignments, dark module, format/version reserves)
  const size = spec.size;
  const baseModules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onBorder || inCore));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, (i & 1) === 0);
    setFn(i, 6, (i & 1) === 0);
  }

  // Alignment patterns
  const aligns = spec.alignments;
  for (const ar of aligns) {
    for (const ac of aligns) {
      if (
        (ar <= 8 && ac <= 8) ||
        (ar <= 8 && ac >= size - 9) ||
        (ar >= size - 9 && ac <= 8)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Reserve format info strips + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true); // Dark module

  // Version info blocks for Versions >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFn(r, c, dark);
      setFn(c, r, dark);
    }
  }

  // 4. Zig-zag place interleaved data + ECC bits
  let bitIdx = 0;
  const totalStreamBits = interleaved.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing column
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunction[r * size + c]) continue;
        let bit = 0;
        if (bitIdx < totalStreamBits) {
          bit = (interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseModules[r * size + c] = bit;
      }
    }
    upward = !upward;
  }

  // 5. Evaluate all 8 ISO masks & pick lowest penalty
  const maskPred = (m: number, r: number, c: number): boolean => {
    switch (m) {
      case 0: return ((r + c) & 1) === 0;
      case 1: return (r & 1) === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (((r >>> 1) + Math.floor(c / 3)) & 1) === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return ((((r * c) % 2) + ((r * c) % 3)) & 1) === 0;
      case 7: return ((((r + c) % 2) + ((r * c) % 3)) & 1) === 0;
      default: return false;
    }
  };

  const applyFormat = (mods: Uint8Array, mask: number) => {
    const fBits = computeFormatBitsM(mask);
    // Bit 0 is LSB, placed near top-right/bottom-left per ISO 18004 Fig 25
    const getBit = (i: number) => (fBits >>> i) & 1;
    // Around top-left finder
    const tlCoords: [number, number][] = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = tlCoords[i];
      mods[r * size + c] = getBit(14 - i);
    }
    // Bottom-left vertical (bits 14..8) & top-right horizontal (bits 7..0)
    for (let i = 0; i < 7; i++) {
      mods[(size - 1 - i) * size + 8] = getBit(14 - i);
    }
    for (let i = 0; i < 8; i++) {
      mods[8 * size + (size - 8 + i)] = getBit(7 - i);
    }
  };

  const calcPenalty = (mods: Uint8Array): number => {
    let pen = 0;
    // Rule 1: runs of >= 5 identical modules in rows & cols
    for (let r = 0; r < size; r++) {
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (mods[r * size + c] === mods[r * size + c - 1]) {
          runLen++;
          if (runLen === 5) pen += 3;
          else if (runLen > 5) pen += 1;
        } else {
          runLen = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (mods[r * size + c] === mods[(r - 1) * size + c]) {
          runLen++;
          if (runLen === 5) pen += 3;
          else if (runLen > 5) pen += 1;
        } else {
          runLen = 1;
        }
      }
    }
    // Rule 2: 2x2 solid blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mods[r * size + c];
        if (
          v === mods[r * size + c + 1] &&
          v === mods[(r + 1) * size + c] &&
          v === mods[(r + 1) * size + c + 1]
        ) {
          pen += 3;
        }
      }
    }
    // Rule 4: dark module balance near 50%
    let dark = 0;
    for (let i = 0; i < mods.length; i++) dark += mods[i];
    const pct = (dark * 100) / mods.length;
    pen += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return pen;
  };

  let bestMods = baseModules;
  let bestPen = Infinity;
  for (let m = 0; m < 8; m++) {
    const candidate = new Uint8Array(baseModules);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!isFunction[idx] && maskPred(m, r, c)) {
          candidate[idx] ^= 1;
        }
      }
    }
    applyFormat(candidate, m);
    const p = calcPenalty(candidate);
    if (p < bestPen) {
      bestPen = p;
      bestMods = candidate;
    }
  }

  return { version: spec.version, size, modules: bestMods };
}

/** Builds a compact SVG path `d` string for all dark modules (with 4-module quiet zone offset). */
export function qrMatrixToSvgPath(qr: QrMatrix, quietZone = 4): {
  viewBoxSize: number;
  pathD: string;
} {
  const parts: string[] = [];
  const s = qr.size;
  for (let r = 0; r < s; r++) {
    for (let c = 0; c < s; c++) {
      if (qr.modules[r * s + c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    viewBoxSize: s + quietZone * 2,
    pathD: parts.join(''),
  };
}
