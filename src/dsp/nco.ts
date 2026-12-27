/**
 * Complex Numerically Controlled Oscillator (NCO) for frequency-shifting
 * a selected VFO offset down to 0 Hz baseband.
 */
export class ComplexNco {
  private phase = 0;
  private phaseIncrement = 0;
  private cosInc = 1;
  private sinInc = 0;

  configure(offsetHz: number, sampleRateHz: number): void {
    // Multiply by exp(-j * 2 * pi * offsetHz * n / fs) to shift +offsetHz -> 0 Hz
    const inc = (-2 * Math.PI * offsetHz) / sampleRateHz;
    this.phaseIncrement = inc;
    this.cosInc = Math.cos(inc);
    this.sinInc = Math.sin(inc);
  }

  reset(): void {
    this.phase = 0;
  }

  /**
   * Shifts interleaved complex IQ samples in-place or into `out`.
   * Uses a complex phasor recurrence resynced to exact trig every 512 samples
   * (~15-20x faster than per-sample Math.cos/Math.sin with < 1e-12 phase error).
   */
  mix(iqIn: Float32Array, numComplexSamples: number, iqOut: Float32Array): void {
    let ph = this.phase;
    const inc = this.phaseIncrement;

    if (inc === 0) {
      if (iqIn !== iqOut) {
        iqOut.set(iqIn.subarray(0, numComplexSamples * 2));
      }
      return;
    }

    const twoPi = Math.PI * 2;
    const cosInc = this.cosInc;
    const sinInc = this.sinInc;
    const blockSize = 512;

    for (let base = 0; base < numComplexSamples; base += blockSize) {
      const end = Math.min(numComplexSamples, base + blockSize);
      let c = Math.cos(ph);
      let s = Math.sin(ph);
      for (let n = base; n < end; n++) {
        const idx = n * 2;
        const i = iqIn[idx];
        const q = iqIn[idx + 1];
        iqOut[idx] = i * c - q * s;
        iqOut[idx + 1] = i * s + q * c;
        const nc = c * cosInc - s * sinInc;
        s = s * cosInc + c * sinInc;
        c = nc;
      }
      ph = (ph + inc * (end - base)) % twoPi;
    }

    this.phase = ph;
  }
}
