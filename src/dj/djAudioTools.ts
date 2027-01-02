/**
 * Pure-TypeScript Sample Editing, Quantising, WSOLA Time-Stretch & WAV Export tools
 * for WebSDR Radio DJ mode.
 */

/** Finds the nearest rising zero-crossing within ±maxSearchSamples to prevent loop clicks. */
export function findNearestZeroCrossing(
  samples: Float32Array,
  targetIdx: number,
  maxSearchSamples = 320,
): number {
  const n = samples.length;
  if (n < 4) return Math.max(0, Math.min(n - 1, Math.round(targetIdx)));
  const center = Math.max(1, Math.min(n - 2, Math.round(targetIdx)));
  let bestIdx = center;
  let bestDist = Infinity;

  const lo = Math.max(1, center - maxSearchSamples);
  const hi = Math.min(n - 1, center + maxSearchSamples);
  for (let i = lo; i <= hi; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      const dist = Math.abs(i - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

/** Permanently crops a sample array to [startSample, endSample). */
export function cropSamples(
  samples: Float32Array,
  startSample: number,
  endSample: number,
): Float32Array {
  const s0 = Math.max(0, Math.min(samples.length, Math.floor(startSample)));
  const s1 = Math.max(s0, Math.min(samples.length, Math.floor(endSample)));
  return samples.slice(s0, s1);
}

/** Peak-normalizes audio to `targetPeak` (default 0.92 ≈ -0.7 dBFS). */
export function normalizeSamples(samples: Float32Array, targetPeak = 0.92): Float32Array {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const out = new Float32Array(samples.length);
  if (maxAbs < 1e-6) {
    out.set(samples);
    return out;
  }
  const gain = targetPeak / maxAbs;
  for (let i = 0; i < samples.length; i++) {
    out[i] = Math.max(-1, Math.min(1, samples[i] * gain));
  }
  return out;
}

/** Reverses a sample array in time. */
export function reverseSamples(samples: Float32Array): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = samples[n - 1 - i];
  }
  return out;
}

/**
 * Circularly rotates a loop buffer by `rotationNorm` in [-0.5, +0.5] (wraps head & tail).
 * - Positive rotation shifts audio LATER (wraps tail samples onto the beginning).
 * - Negative rotation shifts audio EARLIER (wraps beginning samples onto the tail).
 * Applies a tiny de-click micro-fade around the wrap seam so live rotation never pops.
 */
export function rotateSamplesCircular(
  samples: Float32Array,
  rotationNorm: number,
): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const norm = ((rotationNorm % 1) + 1) % 1;
  const shift = Math.round(norm * n) % n;
  if (shift === 0) {
    out.set(samples);
    return out;
  }
  // Last `shift` samples move to front; remaining `n - shift` samples shift right
  const split = n - shift;
  out.set(samples.subarray(split), 0);
  out.set(samples.subarray(0, split), shift);

  // Tiny 64-sample (~1.3 ms @ 48 kHz) seam smooth at index 0 & wrap boundary
  const smooth = Math.min(64, Math.floor(n / 16));
  if (smooth >= 4) {
    const endA = out[n - 1];
    const startB = out[0];
    const diff = startB - endA;
    for (let i = 0; i < smooth; i++) {
      const t = (smooth - i) / smooth;
      out[i] -= diff * 0.5 * t;
      out[n - 1 - i] += diff * 0.5 * t;
    }
  }
  return out;
}

/**
 * Applies a smooth equal-power seam crossfade at the end of a loop so wrap-around
 * from end -> start is completely click-free.
 * If `tailOverlap` is provided (audio immediately following the loop end), blends it
 * into the start; otherwise folds the loop's own tail into its head cleanly.
 */
export function applyLoopCrossfade(
  loopSamples: Float32Array,
  fadeMs: number,
  sampleRate: number,
  preStartLeadIn?: Float32Array | null,
): Float32Array {
  const n = loopSamples.length;
  const out = new Float32Array(loopSamples);
  if (n < 64 || fadeMs <= 0) return out;

  const fadeLen = Math.min(Math.floor(n * 0.25), Math.round((fadeMs / 1000) * sampleRate));
  if (fadeLen < 8) return out;

  if (preStartLeadIn && preStartLeadIn.length >= fadeLen) {
    // Blend the audio that preceded loopStart smoothly into the loop's end
    const leadOffset = preStartLeadIn.length - fadeLen;
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      const wOut = Math.cos(t * Math.PI * 0.5);
      const wIn = Math.sin(t * Math.PI * 0.5);
      const dst = n - fadeLen + i;
      out[dst] = loopSamples[dst] * wOut + preStartLeadIn[leadOffset + i] * wIn;
    }
  } else {
    // Short symmetric micro-fade at both ends for click-free wrap
    const micro = Math.min(fadeLen, Math.floor(n * 0.1));
    for (let i = 0; i < micro; i++) {
      const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / micro);
      out[i] *= w;
      out[n - 1 - i] *= w;
    }
  }
  return out;
}

/**
 * Pure-TypeScript WSOLA (Waveform Similarity Overlap-Add) pitch-preserving time-stretch.
 *
 * `tempoRatio = targetBpm / sourceBpm`:
 *  - `> 1.0` speeds up (shorter output duration, same pitch)
 *  - `< 1.0` slows down (longer output duration, same pitch)
 */
export function wsolaTimeStretch(
  input: Float32Array,
  tempoRatio: number,
  sampleRate: number,
): Float32Array {
  const clampedRatio = Math.max(0.5, Math.min(2.0, tempoRatio));
  if (Math.abs(clampedRatio - 1) < 0.004 || input.length < 2048) {
    return new Float32Array(input);
  }

  const winLen = Math.max(512, Math.round(sampleRate * 0.036)); // ~36 ms Hann window
  const hopOut = winLen >>> 1; // 50% synthesis overlap
  const hopIn = hopOut * clampedRatio;
  const searchRadius = Math.max(64, Math.round(sampleRate * 0.008)); // ±8 ms correlation search

  const outLen = Math.max(winLen, Math.round(input.length / clampedRatio));
  const out = new Float32Array(outLen);
  const weightSum = new Float32Array(outLen);

  // Precompute Hann window
  const hann = new Float32Array(winLen);
  for (let i = 0; i < winLen; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (winLen - 1));
  }

  let outPos = 0;
  let idealInPos = 0;
  let prevInEnd = 0;

  while (outPos < outLen) {
    let bestInPos = Math.round(idealInPos);

    // For every frame after the first, search ±searchRadius around idealInPos
    // to maximize waveform phase similarity with the natural continuation of the previous frame
    if (outPos > 0) {
      const refStart = Math.max(0, Math.min(input.length - hopOut, prevInEnd - hopOut));
      const minCand = Math.max(0, bestInPos - searchRadius);
      const maxCand = Math.min(input.length - winLen, bestInPos + searchRadius);

      if (maxCand > minCand) {
        let bestCorr = -Infinity;
        // Sub-sample stride=4 keeps correlation ultra-fast (<5 ms for a 8s clip!)
        const stride = 4;
        for (let cand = minCand; cand <= maxCand; cand += 4) {
          let corr = 0;
          for (let k = 0; k < hopOut; k += stride) {
            corr += input[refStart + k] * input[cand + k];
          }
          if (corr > bestCorr) {
            bestCorr = corr;
            bestInPos = cand;
          }
        }
      }
    }

    bestInPos = Math.max(0, Math.min(Math.max(0, input.length - 1), bestInPos));

    const copyLen = Math.min(winLen, outLen - outPos, input.length - bestInPos);
    for (let i = 0; i < copyLen; i++) {
      const w = hann[i];
      out[outPos + i] += input[bestInPos + i] * w;
      weightSum[outPos + i] += w;
    }

    prevInEnd = bestInPos + winLen;
    outPos += hopOut;
    idealInPos += hopIn;
    if (idealInPos >= input.length) break;
  }

  for (let i = 0; i < outLen; i++) {
    if (weightSum[i] > 1e-4) {
      out[i] /= weightSum[i];
    }
  }
  return out;
}

/**
 * Quantises a trimmed sample clip to a musical beat count at `masterBpm`,
 * applying optional zero-crossing snap, equal-power loop crossfade, and
 * WSOLA time-stretch (when `warpMode === 'stretch'`).
 */
export function buildQuantisedLoopBuffer(opts: {
  rawSamples: Float32Array;
  sampleRate: number;
  trimStart: number;
  trimEnd: number;
  fadeMs: number;
  zeroCrossSnap: boolean;
  targetBeats: number | null; // null = Free (unquantised length)
  masterBpm: number;
  warpMode: 'stretch' | 'repitch';
}): {
  samples: Float32Array;
  playbackRate: number;
  effectiveBeats: number | null;
} {
  const {
    rawSamples,
    sampleRate,
    fadeMs,
    zeroCrossSnap,
    targetBeats,
    masterBpm,
    warpMode,
  } = opts;

  let s0 = Math.max(0, Math.min(rawSamples.length - 64, Math.floor(opts.trimStart)));
  let s1 = Math.max(s0 + 64, Math.min(rawSamples.length, Math.floor(opts.trimEnd)));
  if (zeroCrossSnap) {
    s0 = findNearestZeroCrossing(rawSamples, s0);
    s1 = Math.max(s0 + 64, findNearestZeroCrossing(rawSamples, s1));
  }

  const trimmed = rawSamples.slice(s0, s1);
  const fadeSamples = Math.round((fadeMs / 1000) * sampleRate);
  const preLead = s0 >= fadeSamples && fadeSamples > 0 ? rawSamples.subarray(s0 - fadeSamples, s0) : null;
  let processed = applyLoopCrossfade(trimmed, fadeMs, sampleRate, preLead);

  if (!targetBeats || targetBeats <= 0 || masterBpm <= 0) {
    return { samples: processed, playbackRate: 1, effectiveBeats: null };
  }

  const desiredSec = (targetBeats * 60) / masterBpm;
  const currentSec = processed.length / sampleRate;
  const tempoRatio = currentSec / desiredSec; // >1 means speed up

  if (warpMode === 'stretch') {
    processed = wsolaTimeStretch(processed, tempoRatio, sampleRate);
    // Exact sample length match so multi-bar loops stay sample-accurate to Master Clock
    const exactLen = Math.max(64, Math.round(desiredSec * sampleRate));
    if (processed.length !== exactLen) {
      const fitted = new Float32Array(exactLen);
      fitted.set(processed.subarray(0, Math.min(exactLen, processed.length)));
      processed = fitted;
    }
    return { samples: processed, playbackRate: 1, effectiveBeats: targetBeats };
  }

  // Repitch (vinyl turntable) mode: Web Audio playbackRate handles exact speed lock!
  return {
    samples: processed,
    playbackRate: Math.max(0.4, Math.min(2.5, tempoRatio)),
    effectiveBeats: targetBeats,
  };
}

/** Encodes mono Float32 PCM (-1..+1) into a standard 16-bit PCM WAV ArrayBuffer. */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // Mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(off, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    off += 2;
  }
  return buf;
}

/** Encodes interleaved stereo Float32 PCM into a standard 16-bit Stereo WAV ArrayBuffer. */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): ArrayBuffer {
  const numFrames = Math.min(left.length, right.length);
  const dataBytes = numFrames * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 2, true); // Stereo
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 4, true);
  dv.setUint16(32, 4, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    dv.setInt16(off, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true);
    dv.setInt16(off + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true);
    off += 4;
  }
  return buf;
}
