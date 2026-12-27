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
    this.stereoTargetFill = 19200; // 400 ms headroom for 120 ms DAB+ superframes
    this.stereoPrebuffer = 5760;   // 120 ms initial prebuffer before releasing stereo DAB
    this.bufferingStereo = false;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data === 'clear') {
        this.readIndex = 0;
        this.writeIndex = 0;
        this.available = 0;
        this.bufferingStereo = false;
        return;
      }
      if (data instanceof Float32Array) {
        this.bufferingStereo = false;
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

    if (this.available === 0) {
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
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const ch0 = output[0];
    const ch1 = output.length > 1 ? output[1] : null;
    const frames = ch0.length;

    if (this.bufferingStereo) {
      ch0.fill(0);
      if (ch1) ch1.fill(0);
      return true;
    }

    if (this.available >= frames) {
      for (let i = 0; i < frames; i++) {
        ch0[i] = this.bufL[this.readIndex];
        if (ch1) ch1[i] = this.bufR[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
      }
      this.available -= frames;
    } else {
      let i = 0;
      while (i < frames && this.available > 0) {
        ch0[i] = this.bufL[this.readIndex];
        if (ch1) ch1[i] = this.bufR[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
        this.available--;
        i++;
      }
      while (i < frames) {
        ch0[i] = 0;
        if (ch1) ch1[i] = 0;
        i++;
      }
    }

    return true;
  }
}

registerProcessor('sdr-ring-buffer-processor', SdrRingBufferProcessor);
`;
