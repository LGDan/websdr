/**
 * Complex Numerically Controlled Oscillator (NCO) for frequency-shifting
 * a selected VFO offset down to 0 Hz baseband.
 */
export class ComplexNco {
  private phase = 0;
  private phaseIncrement = 0;

  configure(offsetHz: number, sampleRateHz: number): void {
    // Multiply by exp(-j * 2 * pi * offsetHz * n / fs) to shift +offsetHz -> 0 Hz
    this.phaseIncrement = (-2 * Math.PI * offsetHz) / sampleRateHz;
  }

  reset(): void {
    this.phase = 0;
  }

  /**
   * Shifts interleaved complex IQ samples in-place or into `out`.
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
    for (let n = 0; n < numComplexSamples; n++) {
      const c = Math.cos(ph);
      const s = Math.sin(ph);
      const idx = n * 2;
      const i = iqIn[idx];
      const q = iqIn[idx + 1];
      iqOut[idx] = i * c - q * s;
      iqOut[idx + 1] = i * s + q * c;
      ph += inc;
      if (ph > twoPi) ph -= twoPi;
      else if (ph < -twoPi) ph += twoPi;
    }

    this.phase = ph;
  }
}
