/**
 * Zero-allocation iterative Radix-2 Cooley-Tukey Complex FFT with Blackman-Harris windowing.
 * Outputs FFT-shifted power spectrum in dBFS (-Fs/2 .. +Fs/2).
 */
export class ComplexFft {
  readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;
  private readonly window: Float32Array;
  private readonly windowCoherentGain: number;
  private readonly re: Float32Array;
  private readonly im: Float32Array;

  constructor(size: number) {
    if ((size & (size - 1)) !== 0 || size < 16) {
      throw new Error(`FFT size must be a power of 2 >= 16, got ${size}`);
    }
    this.size = size;
    this.bitRev = new Uint32Array(size);
    this.cosTable = new Float32Array(size / 2);
    this.sinTable = new Float32Array(size / 2);
    this.window = new Float32Array(size);
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);

    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      let v = i;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (v & 1);
        v >>= 1;
      }
      this.bitRev[i] = r;
    }

    for (let i = 0; i < size / 2; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    // 4-term Blackman-Harris window (high sidelobe suppression ~ -92 dB for clean SDR waterfalls)
    let winSum = 0;
    const a0 = 0.35875;
    const a1 = 0.48829;
    const a2 = 0.14128;
    const a3 = 0.01168;
    const denom = size - 1;
    for (let n = 0; n < size; n++) {
      const f = (2 * Math.PI * n) / denom;
      const w = a0 - a1 * Math.cos(f) + a2 * Math.cos(2 * f) - a3 * Math.cos(3 * f);
      this.window[n] = w;
      winSum += w;
    }
    this.windowCoherentGain = winSum / size;
  }

  /**
   * Computes FFT-shifted power spectrum (dBFS) from interleaved Float32 complex IQ samples.
   * Bin 0 corresponds to -Fs/2, bin N/2 to DC (0 Hz), bin N-1 to +Fs/2.
   */
  computePowerSpectrumDb(
    iqInterleaved: Float32Array,
    sampleOffset: number,
    outDb: Float32Array,
    outLinearPower?: Float32Array,
  ): void {
    const n = this.size;
    const re = this.re;
    const im = this.im;
    const win = this.window;
    const bitRev = this.bitRev;

    // Load windowed IQ into bit-reversed order
    for (let i = 0; i < n; i++) {
      const idx = (sampleOffset + i) * 2;
      const w = win[i];
      const dst = bitRev[i];
      re[dst] = iqInterleaved[idx] * w;
      im[dst] = iqInterleaved[idx + 1] * w;
    }

    // Iterative Cooley-Tukey butterflies
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let twIdx = 0;
        for (let j = 0; j < half; j++) {
          const wr = cosTable[twIdx];
          const wi = sinTable[twIdx];
          twIdx += step;

          const uIdx = i + j;
          const vIdx = uIdx + half;
          const vr = re[vIdx];
          const vi = im[vIdx];

          const tr = wr * vr - wi * vi;
          const ti = wr * vi + wi * vr;

          re[vIdx] = re[uIdx] - tr;
          im[vIdx] = im[uIdx] - ti;
          re[uIdx] += tr;
          im[uIdx] += ti;
        }
      }
    }

    // Convert to FFT-shifted dBFS (and optional linear power for radiometry)
    const norm = 1 / (n * this.windowCoherentGain);
    const normSq = norm * norm;
    const halfN = n >> 1;
    const floorPower = 1e-14;

    for (let i = 0; i < n; i++) {
      // Shift DC from bin 0 to bin N/2
      const src = (i + halfN) & (n - 1);
      const p = (re[src] * re[src] + im[src] * im[src]) * normSq;
      if (outLinearPower) outLinearPower[i] = p;
      outDb[i] = 10 * Math.log10(p + floorPower);
    }
  }
}
