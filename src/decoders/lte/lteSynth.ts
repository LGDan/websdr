import {
  buildLteMib24Bits,
  buildNbIotMib34Bits,
  buildNbIotSib1Bits,
  encodeLtePbch,
  encodeNbIotNpbch,
  encodeNbIotSib1,
  NBIOT_SIB1_REPS_TABLE,
  NBIOT_SIB1_TBS_TABLE,
  type NbIotOperationMode,
} from './lteDissector';
import {
  buildLteSssSequence,
  buildNbIotSf0NrsRef,
  buildNbIotSfNrsRef,
  buildNbIotSymbolScramPhasors,
  fft128,
  LTE_PSS_FREQ_IM,
  LTE_PSS_FREQ_RE,
  NBIOT_NPSS_COVER,
  NBIOT_NPSS_ZC_IM,
  NBIOT_NPSS_ZC_RE,
  NBIOT_NSSS_BQ,
} from './ltePhy';

/**
 * End-to-end 4G LTE & NB-IoT Synthetic OFDM RF Signal Generator.
 * Generates genuine 3GPP TS 36.211 waveforms:
 *  - Standard 4G LTE: PSS + SSS + PBCH/MIB at 2.048 MSPS
 *  - 4G NB-IoT: NPSS + NSSS + 2-Port NRS + Rel-14 Alamouti SFBC NPBCH (MIB-NB) at 256 kHz
 */

export interface SyntheticLteOptions {
  sampleRateHz?: number;
  pci?: number;
  dlBandwidthMhz?: 1.4 | 3 | 5 | 10 | 15 | 20;
  txPorts?: 1 | 2 | 4;
  sfn?: number;
  cfoHz?: number;
  snrDb?: number;
}

export interface SyntheticNbIotOptions {
  sampleRateHz?: number;
  ncellId?: number;
  txPorts?: 1 | 2;
  sfnMsb4?: number;
  hyperSfnLsb2?: number;
  schedulingInfoSIB1?: number;
  systemInfoValueTag?: number;
  operationMode?: NbIotOperationMode;
  rasterOffsetKhz?: -7.5 | -2.5 | 2.5 | 7.5;
  mcc?: number;
  mnc?: number;
  tac?: number;
  cellIdentity?: number;
  freqBandIndicator?: number;
  cfoHz?: number;
  snrDb?: number;
}

function makePrng(seed: number): () => number {
  let rng = seed >>> 0;
  return () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, rng / 4294967296);
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    const u2 = rng / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

function writeOfdmSym(
  fRe: Float32Array,
  fIm: Float32Array,
  cpLen: number,
  outI: Float32Array,
  outQ: Float32Array,
  pos: number,
): number {
  const tRe = new Float32Array(fRe);
  const tIm = new Float32Array(fIm);
  fft128(tRe, tIm, true);
  const gain = 12;
  for (let k = 0; k < cpLen; k++) {
    const src = 128 - cpLen + k;
    outI[pos + k] = tRe[src] * gain;
    outQ[pos + k] = tIm[src] * gain;
  }
  for (let k = 0; k < 128; k++) {
    outI[pos + cpLen + k] = tRe[k] * gain;
    outQ[pos + cpLen + k] = tIm[k] * gain;
  }
  return pos + cpLen + 128;
}

function finalizeResample(
  inI: Float32Array,
  inQ: Float32Array,
  targetRateHz: number,
  cfoHz: number,
  snrDb: number,
  seed: number,
): Float32Array {
  const step = 1_920_000 / targetRateHz;
  const outLen = Math.floor((inI.length - 2) / step);
  const out = new Float32Array(outLen * 2);

  let power = 0;
  let activeCnt = 0;
  for (let i = 0; i < inI.length; i++) {
    const p = inI[i] * inI[i] + inQ[i] * inQ[i];
    if (p > 1e-6) {
      power += p;
      activeCnt++;
    }
  }
  const sigRms = Math.sqrt(power / Math.max(1, activeCnt));
  const noiseAmp = sigRms * Math.pow(10, -snrDb / 20) * 0.7071;
  const nextGauss = makePrng(seed);
  const cfoInc = (2 * Math.PI * cfoHz) / targetRateHz;

  let phase = 0;
  for (let n = 0; n < outLen; n++) {
    const src = n * step;
    const i0 = Math.floor(src);
    const frac = src - i0;
    const re = inI[i0] + frac * (inI[i0 + 1] - inI[i0]);
    const im = inQ[i0] + frac * (inQ[i0 + 1] - inQ[i0]);
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    out[n * 2] = re * c - im * s + noiseAmp * nextGauss();
    out[n * 2 + 1] = re * s + im * c + noiseAmp * nextGauss();
    phase += cfoInc;
  }
  return out;
}

export function modulateSyntheticLteFrameIq(opts: SyntheticLteOptions = {}): Float32Array {
  const targetFs = opts.sampleRateHz ?? 2_048_000;
  const pci = (opts.pci ?? 347) % 504;
  const nId1 = Math.floor(pci / 3);
  const nId2 = pci % 3;
  const dlBandwidthMhz = opts.dlBandwidthMhz ?? 10;
  const txPorts = opts.txPorts ?? 2;
  const sfn = (opts.sfn ?? 516) & 0x3ff;
  const cfoHz = opts.cfoHz ?? -1_850;
  const snrDb = opts.snrDb ?? 16;

  const total192 = 34_560;
  const bufI = new Float32Array(total192);
  const bufQ = new Float32Array(total192);

  const mib24 = buildLteMib24Bits({ dlBandwidthMhz, phichDuration: 'Normal', phichNg: '1', sfn });
  const pbch1920 = encodeLtePbch(mib24, pci, txPorts);
  const pbchPhase = sfn & 3;
  const pbch480 = pbch1920.subarray(pbchPhase * 480, (pbchPhase + 1) * 480);

  const pssRe = LTE_PSS_FREQ_RE[nId2];
  const pssIm = LTE_PSS_FREQ_IM[nId2];
  const sss0 = buildLteSssSequence(nId1, nId2, 0);
  const sss5 = buildLteSssSequence(nId1, nId2, 5);
  const vShiftMod3 = pci % 3;

  const populateSubframe = (sfStart: number, sfNum: 0 | 5): void => {
    const sss = sfNum === 0 ? sss0 : sss5;
    let pos = sfStart;
    let pbchBitIdx = 0;

    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);

        if (slot === 0 && l === 5) {
          for (let n = 0; n < 62; n++) {
            const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
            fRe[bin] = sss[n];
          }
        } else if (slot === 0 && l === 6) {
          for (let n = 0; n < 62; n++) {
            const bin = n < 31 ? 128 - 31 + n : n - 31 + 1;
            fRe[bin] = pssRe[n];
            fIm[bin] = pssIm[n];
          }
        } else if (sfNum === 0 && slot === 1 && l < 4) {
          const invSqrt2 = 0.70710678;
          for (let sc = 0; sc < 72; sc++) {
            if (l < 2 && sc % 3 === vShiftMod3) continue;
            const bin = sc < 36 ? 128 - 36 + sc : sc - 36 + 1;
            const b0 = pbch480[pbchBitIdx++];
            const b1 = pbch480[pbchBitIdx++];
            fRe[bin] = b0 ? -invSqrt2 : invSqrt2;
            fIm[bin] = b1 ? -invSqrt2 : invSqrt2;
          }
        }

        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }
  };

  populateSubframe(600, 0);
  populateSubframe(600 + 9_600, 5);
  populateSubframe(600 + 19_200, 0);

  return finalizeResample(bufI, bufQ, targetFs, cfoHz, snrDb, 0x471e9a11);
}

/**
 * Generates 780 ms (78 frames) of genuine 4G NB-IoT downlink signal at `sampleRateHz` (default 256 kHz),
 * containing NPSS (SF5), NSSS (even-frame SF9), 2-Port NRS (SF0), and a complete 640 ms Rel-14 NPBCH (MIB-NB)!
 */
export function modulateSyntheticNbIotIq(opts: SyntheticNbIotOptions = {}): Float32Array {
  const targetFs = opts.sampleRateHz ?? 256_000;
  const ncellId = (opts.ncellId ?? 284) % 504;
  const txPorts = opts.txPorts ?? 2;
  const sfnMsb4 = (opts.sfnMsb4 ?? 6) & 0x0f;
  const schedulingInfoSIB1 = (opts.schedulingInfoSIB1 ?? 5) & 0x0f;
  const systemInfoValueTag = (opts.systemInfoValueTag ?? 17) & 0x1f;
  const operationMode = opts.operationMode ?? 'guardband';
  const rasterOffsetKhz = opts.rasterOffsetKhz ?? 2.5;
  const cfoHz = opts.cfoHz ?? -1_420;
  const snrDb = opts.snrDb ?? 16;

  // 78 frames at 1.92 MSPS = 1,497,600 samples -> resampled to 256 kHz = 199,680 samples (0.78 s)
  const numFrames = 78;
  const lead = 480;
  const total192 = lead + numFrames * 19_200 + 2400;
  const bufI = new Float32Array(total192);
  const bufQ = new Float32Array(total192);

  const u = (ncellId % 126) + 3;
  const q = Math.floor(ncellId / 126);
  const bq = NBIOT_NSSS_BQ[q];
  const k0 = -6;
  const vs = ncellId % 6;
  const vMod3 = ncellId % 3;
  const skipLs = new Set([4, 5, 6, 7, 8, 11, 12, 13]);

  const mib34 = buildNbIotMib34Bits({
    sfnMsb4,
    hyperSfnLsb2: opts.hyperSfnLsb2 ?? 2,
    schedulingInfoSIB1,
    systemInfoValueTag,
    abEnabled: false,
    operationMode,
    rasterOffsetKhz,
  });
  const npbch1600 = encodeNbIotNpbch(mib34, ncellId, txPorts);
  const nrsRef = buildNbIotSf0NrsRef(ncellId);
  const sf4NrsRef = buildNbIotSfNrsRef(ncellId, 4);
  const phTables = Array.from({ length: 8 }, (_, j) => buildNbIotSymbolScramPhasors(ncellId, j));

  // Build SIB1-NB payload & scheduling parameters
  const sib1Sched = Math.min(11, schedulingInfoSIB1);
  const sib1Tbs = NBIOT_SIB1_TBS_TABLE[sib1Sched] as 208 | 328 | 440 | 680;
  const sib1Reps = NBIOT_SIB1_REPS_TABLE[sib1Sched];
  const sib1Period = sib1Reps === 4 ? 64 : sib1Reps === 8 ? 32 : 16;
  const sib1StartMod =
    sib1Reps === 4 ? (ncellId % 4) * 16 : sib1Reps === 8 ? (ncellId % 2) * 16 : ncellId % 2;
  const sib1BitsPerSf = txPorts === 2 ? 304 : 320;
  const sib1Payload = buildNbIotSib1Bits({
    tbsBits: sib1Tbs,
    hyperSfnMsb: 0,
    mcc: opts.mcc ?? 262,
    mnc: opts.mnc ?? 1,
    tac: opts.tac ?? 12345,
    cellIdentity: opts.cellIdentity ?? 31_604_737, // eNB 123456, Sector 1
    qRxLevMinDbm: -138,
    qQualMinDb: -26,
    freqBandIndicator: opts.freqBandIndicator ?? 20,
  });
  const sfnBase = sfnMsb4 * 64;
  const sib1RepCache = new Map<number, Uint8Array>();
  const getSib1RepBits = (nf0: number): Uint8Array => {
    let b = sib1RepCache.get(nf0);
    if (!b) {
      b = encodeNbIotSib1(sib1Payload, ncellId, nf0, 8 * sib1BitsPerSf);
      sib1RepCache.set(nf0, b);
    }
    return b;
  };
  const sf4NrsLs = new Set([5, 6, 12, 13]);

  // Optional 2-port channel gains (simulate realistic MIMO with different phases on Port 0 vs Port 1)
  const h0Re = 0.85, h0Im = 0.25;
  const h1Re = txPorts === 2 ? -0.35 : 0;
  const h1Im = txPorts === 2 ? 0.78 : 0;
  const invSqrt2 = 0.70710678;

  for (let f = 0; f < numFrames; f++) {
    const fStart = lead + f * 19_200;

    // 1. Subframe 0: NPBCH (MIB-NB) + NRS (l=5,6,12,13)
    const sb = Math.floor((f % 64) / 8); // 0..7
    const rep = f & 7; // 0..7
    const ph = phTables[rep];
    const sbBits = npbch1600.subarray(sb * 200, (sb + 1) * 200);
    // Modulate 100 QPSK symbols for this sub-block
    const qpskRe = new Float32Array(100);
    const qpskIm = new Float32Array(100);
    for (let m = 0; m < 100; m++) {
      qpskRe[m] = sbBits[2 * m] ? -invSqrt2 : invSqrt2;
      qpskIm[m] = sbBits[2 * m + 1] ? -invSqrt2 : invSqrt2;
    }

    let pos = fStart;
    let mIdx = 0;
    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const lTot = slot * 7 + l;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);

        if (lTot >= 3) {
          // Data REs (always even count per symbol -> Alamouti pairs)
          const rowSc: number[] = [];
          for (let sc = 0; sc < 12; sc++) {
            if (!(skipLs.has(lTot) && sc % 3 === vMod3)) rowSc.push(sc);
          }
          for (let pi = 0; pi < rowSc.length; pi += 2) {
            const ka = rowSc[pi];
            const kb = rowSc[pi + 1];
            const s0r = qpskRe[mIdx], s0i = qpskIm[mIdx];
            const s1r = qpskRe[mIdx + 1], s1i = qpskIm[mIdx + 1];

            // Transmit diversity: Port 0 = [s0, s1], Port 1 = [-conj(s1), conj(s0)]
            let y0r = h0Re * s0r - h0Im * s0i;
            let y0i = h0Re * s0i + h0Im * s0r;
            let y1r = h0Re * s1r - h0Im * s1i;
            let y1i = h0Re * s1i + h0Im * s1r;
            if (txPorts === 2) {
              // Add H1 * (-conj(s1)) to y0, H1 * conj(s0) to y1
              y0r += -(h1Re * s1r + h1Im * s1i);
              y0i += h1Re * s1i - h1Im * s1r;
              y1r += h1Re * s0r + h1Im * s0i;
              y1i += h1Im * s0r - h1Re * s0i;
            }
            // Apply Rel-14 symbol-level scrambling AFTER SFBC!
            const p0r = ph.re[mIdx], p0i = ph.im[mIdx];
            const p1r = ph.re[mIdx + 1], p1i = ph.im[mIdx + 1];
            const binA = (k0 + ka + 128) & 127;
            const binB = (k0 + kb + 128) & 127;
            fRe[binA] = y0r * p0r - y0i * p0i;
            fIm[binA] = y0r * p0i + y0i * p0r;
            fRe[binB] = y1r * p1r - y1i * p1i;
            fIm[binB] = y1r * p1i + y1i * p1r;
            mIdx += 2;
          }

          // Add SF0 NRS pilots on l = 5, 6, 12, 13
          if (l === 5 || l === 6) {
            const ri = slot * 2 + (l === 5 ? 0 : 1);
            const v0 = l === 5 ? 0 : 3;
            const v1 = l === 5 ? 3 : 0;
            const k0a = (v0 + vs) % 6;
            const k0b = 6 + k0a;
            const k1a = (v1 + vs) % 6;
            const k1b = 6 + k1a;
            const r0r = nrsRef.r0Re[ri], r0i = nrsRef.r0Im[ri];
            const r1r = nrsRef.r1Re[ri], r1i = nrsRef.r1Im[ri];

            fRe[(k0 + k0a + 128) & 127] = h0Re * r0r - h0Im * r0i;
            fIm[(k0 + k0a + 128) & 127] = h0Re * r0i + h0Im * r0r;
            fRe[(k0 + k0b + 128) & 127] = h0Re * r1r - h0Im * r1i;
            fIm[(k0 + k0b + 128) & 127] = h0Re * r1i + h0Im * r1r;
            if (txPorts === 2) {
              fRe[(k0 + k1a + 128) & 127] = h1Re * r0r - h1Im * r0i;
              fIm[(k0 + k1a + 128) & 127] = h1Re * r0i + h1Im * r0r;
              fRe[(k0 + k1b + 128) & 127] = h1Re * r1r - h1Im * r1i;
              fIm[(k0 + k1b + 128) & 127] = h1Re * r1i + h1Im * r1r;
            }
          }
        }
        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }

    // 1b. Subframe 4: SIB1-NB NPDSCH + NRS (on active SIB1-NB frames)
    const nfAbs = (sfnBase + f) & 1023;
    const modPer = nfAbs % sib1Period;
    const relFromStart = (modPer - sib1StartMod + sib1Period) % sib1Period;
    if (relFromStart < 16 && (relFromStart & 1) === 0) {
      const kSf = relFromStart >> 1; // 0..7
      const nf0 = (nfAbs - relFromStart + 1024) & 1023;
      const repBits = getSib1RepBits(nf0);
      const sfBits = repBits.subarray(kSf * sib1BitsPerSf, (kSf + 1) * sib1BitsPerSf);
      let symIdx = 0;
      pos = fStart + 4 * 1920;
      for (let slot = 0; slot < 2; slot++) {
        for (let l = 0; l < 7; l++) {
          const cp = l === 0 ? 10 : 9;
          const lTot = slot * 7 + l;
          const fRe = new Float32Array(128);
          const fIm = new Float32Array(128);

          const isNrsL = sf4NrsLs.has(lTot);
          const k0Only = ((l === 5 ? 0 : 3) + vs) % 6;
          const rowSc: number[] = [];
          for (let sc = 0; sc < 12; sc++) {
            if (isNrsL) {
              if (txPorts === 2) {
                if (sc % 3 === vMod3) continue;
              } else {
                if (sc % 6 === k0Only) continue;
              }
            }
            rowSc.push(sc);
          }

          if (txPorts === 2) {
            for (let pi = 0; pi < rowSc.length; pi += 2) {
              const ka = rowSc[pi];
              const kb = rowSc[pi + 1];
              const s0r = sfBits[symIdx * 2] ? -invSqrt2 : invSqrt2;
              const s0i = sfBits[symIdx * 2 + 1] ? -invSqrt2 : invSqrt2;
              const s1r = sfBits[(symIdx + 1) * 2] ? -invSqrt2 : invSqrt2;
              const s1i = sfBits[(symIdx + 1) * 2 + 1] ? -invSqrt2 : invSqrt2;
              const y0r = h0Re * s0r - h0Im * s0i - (h1Re * s1r + h1Im * s1i);
              const y0i = h0Re * s0i + h0Im * s0r + (h1Re * s1i - h1Im * s1r);
              const y1r = h0Re * s1r - h0Im * s1i + (h1Re * s0r + h1Im * s0i);
              const y1i = h0Re * s1i + h0Im * s1r + (h1Im * s0r - h1Re * s0i);
              fRe[(k0 + ka + 128) & 127] = y0r;
              fIm[(k0 + ka + 128) & 127] = y0i;
              fRe[(k0 + kb + 128) & 127] = y1r;
              fIm[(k0 + kb + 128) & 127] = y1i;
              symIdx += 2;
            }
          } else {
            for (let pi = 0; pi < rowSc.length; pi++) {
              const ka = rowSc[pi];
              const sr = sfBits[symIdx * 2] ? -invSqrt2 : invSqrt2;
              const si = sfBits[symIdx * 2 + 1] ? -invSqrt2 : invSqrt2;
              fRe[(k0 + ka + 128) & 127] = h0Re * sr - h0Im * si;
              fIm[(k0 + ka + 128) & 127] = h0Re * si + h0Im * sr;
              symIdx++;
            }
          }

          if (l === 5 || l === 6) {
            const ri = slot * 2 + (l === 5 ? 0 : 1);
            const v0 = l === 5 ? 0 : 3;
            const v1 = l === 5 ? 3 : 0;
            const k0a = (v0 + vs) % 6;
            const k0b = 6 + k0a;
            const k1a = (v1 + vs) % 6;
            const k1b = 6 + k1a;
            const r0r = sf4NrsRef.r0Re[ri], r0i = sf4NrsRef.r0Im[ri];
            const r1r = sf4NrsRef.r1Re[ri], r1i = sf4NrsRef.r1Im[ri];
            fRe[(k0 + k0a + 128) & 127] = h0Re * r0r - h0Im * r0i;
            fIm[(k0 + k0a + 128) & 127] = h0Re * r0i + h0Im * r0r;
            fRe[(k0 + k0b + 128) & 127] = h0Re * r1r - h0Im * r1i;
            fIm[(k0 + k0b + 128) & 127] = h0Re * r1i + h0Im * r1r;
            if (txPorts === 2) {
              fRe[(k0 + k1a + 128) & 127] = h1Re * r0r - h1Im * r0i;
              fIm[(k0 + k1a + 128) & 127] = h1Re * r0i + h1Im * r0r;
              fRe[(k0 + k1b + 128) & 127] = h1Re * r1r - h1Im * r1i;
              fIm[(k0 + k1b + 128) & 127] = h1Re * r1i + h1Im * r1r;
            }
          }
          pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
        }
      }
    }

    // 2. Subframe 5: NPSS
    pos = fStart + 5 * 1920;
    for (let slot = 0; slot < 2; slot++) {
      for (let l = 0; l < 7; l++) {
        const cp = l === 0 ? 10 : 9;
        const lTot = slot * 7 + l;
        const fRe = new Float32Array(128);
        const fIm = new Float32Array(128);
        if (lTot >= 3) {
          const sgn = NBIOT_NPSS_COVER[lTot - 3];
          for (let sc = 0; sc < 11; sc++) {
            const bin = (k0 + sc + 128) & 127;
            fRe[bin] = sgn * NBIOT_NPSS_ZC_RE[sc];
            fIm[bin] = sgn * NBIOT_NPSS_ZC_IM[sc];
          }
        }
        pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
      }
    }

    // 3. Subframe 9 (even frames only): NSSS
    if (f % 2 === 0) {
      const thetaF = 0.25 * ((f >> 1) & 3);
      pos = fStart + 9 * 1920;
      for (let slot = 0; slot < 2; slot++) {
        for (let l = 0; l < 7; l++) {
          const cp = l === 0 ? 10 : 9;
          const lTot = slot * 7 + l;
          const fRe = new Float32Array(128);
          const fIm = new Float32Array(128);
          if (lTot >= 3) {
            const symIdx = lTot - 3;
            for (let sc = 0; sc < 12; sc++) {
              const n = symIdx * 12 + sc;
              const np = n % 131;
              const ang = -2 * Math.PI * thetaF * n - (Math.PI * u * np * (np + 1)) / 131;
              const sgn = bq[n & 127];
              const bin = (k0 + sc + 128) & 127;
              fRe[bin] = sgn * Math.cos(ang);
              fIm[bin] = sgn * Math.sin(ang);
            }
          }
          pos = writeOfdmSym(fRe, fIm, cp, bufI, bufQ, pos);
        }
      }
    }
  }

  // Shift by +7.5 kHz because k0=-6 centers the 12 subcarriers (-6..+5) at -0.5*15 kHz = -7.5 kHz,
  // so the synthesized PRB sits centered at 0 Hz + cfoHz!
  return finalizeResample(bufI, bufQ, targetFs, cfoHz + 7_500, snrDb, 0x9b107c43);
}
