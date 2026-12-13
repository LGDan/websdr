/**
 * AudioWorkletProcessor script (loaded via Blob URL for bundler-independent Web Audio support).
 *
 * Implements a Float32 circular ring buffer with soft underrun muting and high-watermark
 * trimming to absorb minor sample-clock drift between the RTL-SDR 28.8 MHz TCXO and the host DAC.
 */
export const RING_BUFFER_WORKLET_SOURCE = `
class SdrRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 16384;
    this.buffer = new Float32Array(this.capacity);
    this.readIndex = 0;
    this.writeIndex = 0;
    this.available = 0;
    this.maxTargetFill = 4096;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data === 'clear') {
        this.readIndex = 0;
        this.writeIndex = 0;
        this.available = 0;
        return;
      }
      if (!(data instanceof Float32Array)) return;
      this.pushSamples(data);
    };
  }

  pushSamples(samples) {
    const cap = this.capacity;
    // Trim excess backlog if SDR clock runs slightly faster than soundcard clock
    if (this.available + samples.length > this.maxTargetFill * 2) {
      const drop = this.available - this.maxTargetFill;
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
      this.buffer[this.writeIndex] = samples[i];
      this.writeIndex = (this.writeIndex + 1) % cap;
      this.available++;
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const ch0 = output[0];
    const frames = ch0.length;

    if (this.available >= frames) {
      for (let i = 0; i < frames; i++) {
        ch0[i] = this.buffer[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
      }
      this.available -= frames;
    } else {
      // Underrun: drain remaining samples then pad silence
      let i = 0;
      while (i < frames && this.available > 0) {
        ch0[i++] = this.buffer[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
        this.available--;
      }
      while (i < frames) {
        ch0[i++] = 0;
      }
    }

    // Mirror mono to stereo if output has 2 channels
    for (let c = 1; c < output.length; c++) {
      output[c].set(ch0);
    }
    return true;
  }
}

registerProcessor('sdr-ring-buffer-processor', SdrRingBufferProcessor);
`;
