import { RING_BUFFER_WORKLET_SOURCE } from './ringBufferWorkletSource';

/**
 * Manages the Web Audio API AudioContext, GainNode, and AudioWorkletNode
 * receiving demodulated PCM chunks from the DSP worker.
 */
export class SdrAudioEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private gainNode: GainNode | null = null;
  private blobUrl: string | null = null;
  private volume = 0.6;
  private muted = false;

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48_000;
  }

  get isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  /**
   * Initializes (or resumes) the AudioContext and AudioWorklet.
   * Must be invoked inside a user gesture handler (e.g., clicking Connect or Unmute).
   */
  async ensureStarted(): Promise<number> {
    if (!this.ctx) {
      const ctx = new AudioContext({ sampleRate: 48_000 });
      this.ctx = ctx;

      const blob = new Blob([RING_BUFFER_WORKLET_SOURCE], { type: 'application/javascript' });
      this.blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(this.blobUrl);

      const worklet = new AudioWorkletNode(ctx, 'sdr-ring-buffer-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      const gain = ctx.createGain();
      gain.gain.value = this.muted ? 0 : this.volume;

      worklet.connect(gain);
      gain.connect(ctx.destination);

      this.workletNode = worklet;
      this.gainNode = gain;
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx.sampleRate;
  }

  pushSamples(samples: Float32Array): void {
    if (!this.workletNode || !this.ctx || this.ctx.state !== 'running') return;
    // Transfer the buffer directly to the AudioWorklet thread with zero copy
    this.workletNode.port.postMessage(samples, [samples.buffer]);
  }

  pushStereoSamples(left: Float32Array, right: Float32Array): void {
    if (!this.workletNode || !this.ctx || this.ctx.state !== 'running') return;
    const rightBuf = left.buffer === right.buffer ? new Float32Array(right) : right;
    this.workletNode.port.postMessage({ stereo: true, left, right: rightBuf }, [
      left.buffer,
      rightBuf.buffer,
    ]);
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.applyGain();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
  }

  private applyGain(): void {
    if (!this.gainNode || !this.ctx) return;
    const target = this.muted ? 0 : this.volume;
    this.gainNode.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  clearBuffer(): void {
    this.workletNode?.port.postMessage('clear');
  }

  async suspend(): Promise<void> {
    this.clearBuffer();
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  async dispose(): Promise<void> {
    this.workletNode?.disconnect();
    this.gainNode?.disconnect();
    this.workletNode = null;
    this.gainNode = null;
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
  }
}
