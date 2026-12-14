/**
 * ETSI TS 102 563 Reed-Solomon RS(120, 110) FEC over GF(2^8)
 * (shortened from RS(255, 245) with 135 leading zero-padding bytes,
 * primitive polynomial 0x11D = x^8 + x^4 + x^3 + x^2 + 1,
 * first consecutive root fcr = 0, prim = 1, nroots = 10, t = 5).
 *
 * Matches welle.io / DABlin `init_rs_char(8, 0x11D, 0, 1, 10, 135)`.
 */

const GF_PRIM_POLY = 0x11d;
const RS_N = 120;
const RS_K = 110;
const RS_NROOTS = 10; // RS_N - RS_K = 2t -> corrects up to t = 5 symbol errors

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= GF_PRIM_POLY;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfDiv(a: number, b: number): number {
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a] + 255 - GF_LOG[b]) % 255];
}

// Generator polynomial g(x) = prod_{j=0..9} (x - alpha^j), stored high-degree first:
// g[0] = 1 (x^10), ..., g[10] = const term
const RS_GEN = new Uint8Array(RS_NROOTS + 1);
(function initGenerator() {
  RS_GEN[0] = 1;
  let deg = 0;
  for (let j = 0; j < RS_NROOTS; j++) {
    const root = GF_EXP[j]; // alpha^(fcr + j) with fcr = 0
    for (let k = deg + 1; k > 0; k--) {
      RS_GEN[k] = RS_GEN[k] ^ gfMul(RS_GEN[k - 1], root);
    }
    deg++;
  }
})();

/**
 * Encodes 110 data bytes into a 120-byte systematic RS(120, 110) codeword
 * (data in `[0..109]`, 10 parity bytes in `[110..119]`).
 */
export function rs120Encode(data110: Uint8Array): Uint8Array {
  const cw = new Uint8Array(RS_N);
  cw.set(data110.subarray(0, RS_K), 0);

  const rem = new Uint8Array(RS_NROOTS);
  for (let i = 0; i < RS_K; i++) {
    const fb = cw[i] ^ rem[0];
    for (let j = 0; j < RS_NROOTS - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(fb, RS_GEN[j + 1]);
    }
    rem[RS_NROOTS - 1] = gfMul(fb, RS_GEN[RS_NROOTS]);
  }

  cw.set(rem, RS_K);
  return cw;
}

/**
 * Decodes and corrects up to 5 byte errors in-place inside a 120-byte RS(120, 110) codeword.
 *
 * Returns:
 *   - `0..5`: number of corrected byte errors (`codeword` updated in place)
 *   - `-1`: uncorrectable error (> 5 errors or root outside valid 120-byte range); `codeword` untouched.
 */
export function rs120DecodeInPlace(codeword: Uint8Array): number {
  // 1. Compute 10 syndromes S_j = C(alpha^j) for j = 0..9
  const syn = new Uint8Array(RS_NROOTS);
  let hasError = false;
  for (let j = 0; j < RS_NROOTS; j++) {
    const root = GF_EXP[j];
    let s = 0;
    for (let i = 0; i < RS_N; i++) {
      s = gfMul(s, root) ^ codeword[i];
    }
    syn[j] = s;
    if (s !== 0) hasError = true;
  }
  if (!hasError) return 0;

  // 2. Berlekamp-Massey algorithm -> error locator polynomial Lambda(x)
  const C = new Uint8Array(RS_NROOTS + 1);
  const B = new Uint8Array(RS_NROOTS + 1);
  const T = new Uint8Array(RS_NROOTS + 1);
  C[0] = 1;
  B[0] = 1;
  let L = 0;
  let m = 1;
  let b = 1;

  for (let n = 0; n < RS_NROOTS; n++) {
    let d = syn[n];
    for (let i = 1; i <= L; i++) {
      d ^= gfMul(C[i], syn[n - i]);
    }
    if (d === 0) {
      m++;
    } else {
      T.set(C);
      const factor = gfDiv(d, b);
      for (let i = 0; i <= RS_NROOTS - m; i++) {
        if (B[i] !== 0) {
          C[i + m] ^= gfMul(factor, B[i]);
        }
      }
      if (2 * L <= n) {
        L = n + 1 - L;
        B.set(T);
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }

  if (L === 0 || L > RS_NROOTS / 2) {
    return -1;
  }

  // 3. Chien search over valid shortened codeword powers p = 0..119 (array index = 119 - p)
  //    Error at power p has locator X = alpha^p, so Lambda(alpha^(-p)) == 0.
  const errPos: number[] = [];
  const errX: number[] = [];
  const errXInv: number[] = [];

  for (let p = 0; p < RS_N; p++) {
    const xInv = p === 0 ? 1 : GF_EXP[255 - p];
    let val = C[0];
    let xPow = xInv;
    for (let i = 1; i <= L; i++) {
      if (C[i] !== 0) {
        val ^= gfMul(C[i], xPow);
      }
      xPow = gfMul(xPow, xInv);
    }
    if (val === 0) {
      errPos.push(RS_N - 1 - p);
      errX.push(GF_EXP[p]);
      errXInv.push(xInv);
    }
  }

  // Every root of Lambda(x) MUST fall within the 120 non-padded positions
  if (errPos.length !== L) {
    return -1;
  }

  // 4. Error evaluator polynomial Omega(x) = S(x) * Lambda(x) mod x^10
  const omega = new Uint8Array(RS_NROOTS);
  for (let i = 0; i < RS_NROOTS; i++) {
    let acc = 0;
    for (let j = 0; j <= Math.min(i, L); j++) {
      acc ^= gfMul(syn[i - j], C[j]);
    }
    omega[i] = acc;
  }

  // 5. Forney algorithm (for fcr = 0: e_i = X_i * Omega(X_i^-1) / Lambda'(X_i^-1))
  const errMag = new Uint8Array(L);
  for (let k = 0; k < L; k++) {
    const xInv = errXInv[k];
    // Evaluate Omega(xInv)
    let num = 0;
    let xPow = 1;
    for (let i = 0; i < RS_NROOTS; i++) {
      if (omega[i] !== 0) num ^= gfMul(omega[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    // Evaluate formal derivative Lambda'(xInv) = sum_{i odd} C[i] * xInv^(i-1)
    let den = 0;
    let xEven = 1;
    const xInvSq = gfMul(xInv, xInv);
    for (let i = 1; i <= L; i += 2) {
      if (C[i] !== 0) den ^= gfMul(C[i], xEven);
      xEven = gfMul(xEven, xInvSq);
    }
    if (den === 0) return -1;
    errMag[k] = gfMul(errX[k], gfDiv(num, den));
  }

  // Apply corrections to a temporary copy first, then verify zero syndromes before committing
  const candidate = codeword.slice();
  for (let k = 0; k < L; k++) {
    candidate[errPos[k]] ^= errMag[k];
  }

  for (let j = 0; j < RS_NROOTS; j++) {
    const root = GF_EXP[j];
    let s = 0;
    for (let i = 0; i < RS_N; i++) {
      s = gfMul(s, root) ^ candidate[i];
    }
    if (s !== 0) return -1;
  }

  codeword.set(candidate);
  return L;
}

/**
 * Runs ETSI TS 102 563 virtually deinterleaved RS(120, 110) FEC across a complete
 * DAB+ superframe (`sfLen = 5 * 3 * bitrateKbps = 120 * subchIndex`).
 * Matches `RSDecoder::DecodeSuperframe` in welle.io `dabplus_decoder.cpp`.
 */
export function rsDecodeDabPlusSuperframe(superframe: Uint8Array): {
  correctedBytes: number;
  uncorrectableBlocks: number;
} {
  const subchIndex = Math.floor(superframe.length / RS_N);
  const packet = new Uint8Array(RS_N);
  let correctedBytes = 0;
  let uncorrectableBlocks = 0;

  for (let col = 0; col < subchIndex; col++) {
    for (let pos = 0; pos < RS_N; pos++) {
      packet[pos] = superframe[pos * subchIndex + col];
    }
    const corr = rs120DecodeInPlace(packet);
    if (corr < 0) {
      uncorrectableBlocks++;
    } else if (corr > 0) {
      correctedBytes += corr;
      for (let pos = 0; pos < RS_N; pos++) {
        superframe[pos * subchIndex + col] = packet[pos];
      }
    }
  }

  return { correctedBytes, uncorrectableBlocks };
}
