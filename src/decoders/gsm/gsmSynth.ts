import {
  buildSyntheticGsmSi3Block,
  encodeGsmControlBlock,
  encodeGsmSchBits,
} from './gsmDissector';
import {
  GSM_SCH_SYNC_BITS,
  GSM_SYMBOL_RATE_HZ,
  GSM_TSC_BITS,
} from './gsmPhy';

/**
 * End-to-end GSM-900 BCCH Synthetic RF Signal Generator (GMSK BT=0.3).
 * Generates real FCCH + SCH + 4× Normal Burst (SI Type 3) complex baseband IQ
 * for loopback self-testing and unit test verification.
 */

export interface SyntheticGsmOptions {
  sampleRateHz?: number;
  cfoHz?: number;
  snrDb?: number;
  ncc?: number;
  bcc?: number;
  fn?: number;
  mcc?: number;
  mnc?: number;
  lac?: number;
  cellId?: number;
}

/** Builds a 148-bit FCCH burst (all zeros -> constant +67.708 kHz GMSK tone). */
function buildFcchBurstBits(): Uint8Array {
  return new Uint8Array(148);
}

/** Builds a 148-bit SCH burst from 78 coded bits. */
function buildSchBurstBits(coded78: Uint8Array): Uint8Array {
  const b = new Uint8Array(148);
  // 3 tail zeros (0..2)
  b.set(coded78.subarray(0, 39), 3);
  b.set(GSM_SCH_SYNC_BITS, 42);
  b.set(coded78.subarray(39, 78), 106);
  // 3 tail zeros (145..147)
  return b;
}

/** Builds a 148-bit Normal Burst from 114 interleaved coded bits and TSC 0..7. */
function buildNormalBurstBits(coded114: Uint8Array, tsc: number): Uint8Array {
  const b = new Uint8Array(148);
  b.set(coded114.subarray(0, 57), 3);
  b[60] = 0; // stealing flag
  b.set(GSM_TSC_BITS[tsc & 7], 61);
  b[87] = 0; // stealing flag
  b.set(coded114.subarray(57, 114), 88);
  return b;
}

/**
 * Modulates a sequence of 148-bit GSM bursts (with 8.25-bit guard periods + idle gaps)
 * using GMSK (Gaussian BT=0.3 phase-pulse approximation) at `sampleRateHz`.
 */
export function modulateSyntheticGsmBcchIq(opts: SyntheticGsmOptions = {}): Float32Array {
  const fs = opts.sampleRateHz ?? 512_000;
  const cfoHz = opts.cfoHz ?? 11_750; // ~+12.5 ppm @ 940 MHz!
  const snrDb = opts.snrDb ?? 18;
  const ncc = opts.ncc ?? 3;
  const bcc = opts.bcc ?? 5;
  const fn = opts.fn ?? 1_234_558; // t3 = 1 (SCH frame in 51-multiframe!)
  const mcc = opts.mcc ?? 234;
  const mnc = opts.mnc ?? 15;
  const lac = opts.lac ?? 4102;
  const cellId = opts.cellId ?? 18432;

  const schCoded = encodeGsmSchBits(ncc, bcc, fn);
  const si3L2 = buildSyntheticGsmSi3Block({ mcc, mnc, lac, cellId });
  const nbBursts4 = encodeGsmControlBlock(si3L2);

  // Assemble a mini BCCH sequence: FCCH -> guard -> SCH -> 4x Normal Bursts (SI3)
  const burstBitArrays: Uint8Array[] = [
    buildFcchBurstBits(),
    buildSchBurstBits(schCoded),
    buildNormalBurstBits(nbBursts4[0], bcc),
    buildNormalBurstBits(nbBursts4[1], bcc),
    buildNormalBurstBits(nbBursts4[2], bcc),
    buildNormalBurstBits(nbBursts4[3], bcc),
  ];

  // Concatenate into one continuous symbol stream with 40-symbol guard/padding between bursts
  const padSyms = 40;
  const totalSyms = padSyms + burstBitArrays.length * (148 + padSyms) + 80;
  const diffSyms = new Float32Array(totalSyms);

  let symOff = padSyms;
  for (const bits of burstBitArrays) {
    // Differential encoding: d_hat[i] = +1 if bits[i] == bits[i-1], else -1
    let prev = 0;
    for (let i = 0; i < bits.length; i++) {
      diffSyms[symOff + i] = (bits[i] ^ prev) === 0 ? 1 : -1;
      prev = bits[i];
    }
    symOff += 148 + padSyms;
  }

  // Generate complex baseband IQ at `fs` with mild Gaussian smoothing (3-tap BT=0.3 pulse) + CFO + AWGN
  const samplesPerSym = fs / GSM_SYMBOL_RATE_HZ;
  const totalSamples = Math.ceil(totalSyms * samplesPerSym);
  const iq = new Float32Array(totalSamples * 2);

  // Pre-smooth diffSyms slightly to emulate GMSK Gaussian pulse (keeps ±π/2 total integral per symbol)
  const smooth = new Float32Array(totalSyms);
  for (let i = 0; i < totalSyms; i++) {
    const prev = i > 0 ? diffSyms[i - 1] : 0;
    const next = i + 1 < totalSyms ? diffSyms[i + 1] : 0;
    smooth[i] = 0.14 * prev + 0.72 * diffSyms[i] + 0.14 * next;
  }

  // Deterministic PRNG for repeatable AWGN
  let rng = 0x51a7c321;
  const nextGauss = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, rng / 4294967296);
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u2 = rng / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const noiseAmp = Math.pow(10, -snrDb / 20) * 0.7071;
  const cfoInc = (2 * Math.PI * cfoHz) / fs;
  const symPhaseScale = (Math.PI * 0.5) / samplesPerSym;

  let phase = 0;
  for (let n = 0; n < totalSamples; n++) {
    const symPos = n / samplesPerSym;
    const sIdx = Math.min(totalSyms - 1, Math.floor(symPos));
    phase += smooth[sIdx] * symPhaseScale + cfoInc;
    iq[n * 2] = Math.cos(phase) + noiseAmp * nextGauss();
    iq[n * 2 + 1] = Math.sin(phase) + noiseAmp * nextGauss();
  }

  return iq;
}
