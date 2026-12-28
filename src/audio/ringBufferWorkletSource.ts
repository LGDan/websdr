/**
 * AudioWorkletProcessor script (loaded via Blob URL for bundler-independent Web Audio support).
 *
 * Implements a dual-channel (stereo) Float32 circular ring buffer supporting:
 *   - Low-latency mono SDR demodulator chunks (`Float32Array`)
 *   - Burst-tolerant stereo DAB / DAB+ PCM chunks (`{ stereo: true, left, right }`)
 * with soft underrun fade-out and high-watermark trimming to absorb clock drift
 * between the RTL-SDR 28.8 MHz TCXO and the host soundcard.
 */
export const RING_BUFFER_WORKLET_SOURCE = `
class SdrRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 48000; // 1.0 sec @ 48 kHz
    this.bufL = new Float32Array(this.capacity);
    this.bufR = new Float32Array(this.capacity);
    this.readIndex = 0;
    this.writeIndex = 0;
    this.available = 0;
    this.monoTargetFill = 4096;
    this.stereoTargetFill = 19200; // 400 ms headroom for DAB+ / DMR bursts
    this.stereoPrebuffer = 4320;   // 90 ms initial prebuffer before releasing burst audio
    this.bufferingStereo = false;
    this.emptyBlocks = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeInRemaining = 0;
    this.fadeInTotal = 128;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data === 'clear') {
        this.readIndex = 0;
        this.writeIndex = 0;
        this.available = 0;
        this.bufferingStereo = false;
        this.emptyBlocks = 0;
        this.fadeInRemaining = this.fadeInTotal;
        return;
      }
      if (data instanceof Float32Array) {
        this.bufferingStereo = false;
        this.emptyBlocks = 0;
        this.pushMono(data);
        return;
      }
      if (data && data.stereo && data.left instanceof Float32Array && data.right instanceof Float32Array) {
        this.pushStereo(data.left, data.right);
      }
    };
  }

  pushMono(samples) {
    const cap = this.capacity;
    if (this.available + samples.length > this.monoTargetFill * 2) {
      const drop = this.available - this.monoTargetFill;
      if (drop > 0) {
        this.readIndex = (this.readIndex + drop) % cap;
        this.available -= drop;
      }
    }
    for (let i = 0; i < samples.length; i++) {
      if (this.available >= cap) {
        this.readIndex = (this.readIndex + 1) % cap;
        this.available--;
      }
      const s = samples[i];
      this.bufL[this.writeIndex] = s;
      this.bufR[this.writeIndex] = s;
      this.writeIndex = (this.writeIndex + 1) % cap;
      this.available++;
    }
  }

  pushStereo(left, right) {
    const cap = this.capacity;
    const len = Math.min(left.length, right.length);
    if (len === 0) return;

    // Only re-enter prebuffer after a genuine pause (> 4 empty blocks ~ 11 ms), not a 1 ms jitter blip
    if (this.available === 0 && this.emptyBlocks >= 4) {
      this.bufferingStereo = true;
    }

    if (this.available + len > this.stereoTargetFill * 2) {
      const drop = this.available - this.stereoTargetFill;
      if (drop > 0) {
        this.readIndex = (this.readIndex + drop) % cap;
        this.available -= drop;
      }
    }

    for (let i = 0; i < len; i++) {
      if (this.available >= cap) {
        this.readIndex = (this.readIndex + 1) % cap;
        this.available--;
      }
      this.bufL[this.writeIndex] = left[i];
      this.bufR[this.writeIndex] = right[i];
      this.writeIndex = (this.writeIndex + 1) % cap;
      this.available++;
    }

    if (this.bufferingStereo && this.available >= this.stereoPrebuffer) {
      this.bufferingStereo = false;
      this.emptyBlocks = 0;
      this.fadeInRemaining = this.fadeInTotal;
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const ch0 = output[0];
    const ch1 = output.length > 1 ? output[1] : null;
    const frames = ch0.length;

    if (this.bufferingStereo) {
      // Smoothly decay any residual tail to zero
      for (let i = 0; i < frames; i++) {
        this.lastL *= 0.92;
        this.lastR *= 0.92;
        ch0[i] = this.lastL;
        if (ch1) ch1[i] = this.lastR;
      }
      return true;
    }

    if (this.available >= frames) {
      this.emptyBlocks = 0;
      for (let i = 0; i < frames; i++) {
        let sL = this.bufL[this.readIndex];
        let sR = this.bufR[this.readIndex];
        if (this.fadeInRemaining > 0) {
          const g = 1 - this.fadeInRemaining / this.fadeInTotal;
          sL *= g;
          sR *= g;
          this.fadeInRemaining--;
        }
        ch0[i] = sL;
        if (ch1) ch1[i] = sR;
        this.lastL = sL;
        this.lastR = sR;
        this.readIndex = (this.readIndex + 1) % this.capacity;
      }
      this.available -= frames;
    } else {
      let i = 0;
      while (i < frames && this.available > 0) {
        let sL = this.bufL[this.readIndex];
        let sR = this.bufR[this.readIndex];
        if (this.fadeInRemaining > 0) {
          const g = 1 - this.fadeInRemaining / this.fadeInTotal;
          sL *= g;
          sR *= g;
          this.fadeInRemaining--;
        }
        ch0[i] = sL;
        if (ch1) ch1[i] = sR;
        this.lastL = sL;
        this.lastR = sR;
        this.readIndex = (this.readIndex + 1) % this.capacity;
        this.available--;
        i++;
      }
      // Soft exponential underrun fade-out (eliminates hard click/pop on brief RF dropout)
      while (i < frames) {
        this.lastL *= 0.92;
        this.lastR *= 0.92;
        ch0[i] = this.lastL;
        if (ch1) ch1[i] = this.lastR;
        i++;
      }
      this.emptyBlocks++;
      if (this.emptyBlocks === 1) {
        this.fadeInRemaining = this.fadeInTotal;
      }
    }

    return true;
  }
}

registerProcessor('sdr-ring-buffer-processor', SdrRingBufferProcessor);
`;
