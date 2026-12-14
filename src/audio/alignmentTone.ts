/**
 * Low-latency Web Audio sonic peaking tone generator for hands-free antenna alignment.
 *
 * Uses a softly filtered triangle + sine harmonic blend with exponential smoothing
 * (`setTargetAtTime`) so pitch glides cleanly with zero zipper noise or clicks,
 * plus an optional 2-note high chime whenever a new signal peak is achieved.
 */
export class AlignmentToneEngine {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private toneGain: GainNode | null = null;
  private masterGain: GainNode | null = null;

  private running = false;
  private volume = 0.25;
  private currentFreqHz = 520;

  get isRunning(): boolean {
    return this.running;
  }

  async start(initialFreqHz = 520): Promise<void> {
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return;

    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (this.running) {
      this.setFrequency(initialFreqHz);
      return;
    }

    const now = this.ctx.currentTime;
    this.currentFreqHz = Math.max(120, Math.min(2400, initialFreqHz));

    this.filter = this.ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.setValueAtTime(2200, now);
    this.filter.Q.setValueAtTime(0.7, now);

    this.toneGain = this.ctx.createGain();
    this.toneGain.gain.setValueAtTime(0.0001, now);
    this.toneGain.gain.linearRampToValueAtTime(0.32, now + 0.045);

    this.oscMain = this.ctx.createOscillator();
    this.oscMain.type = 'triangle';
    this.oscMain.frequency.setValueAtTime(this.currentFreqHz, now);

    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.4, now);
    this.oscSub = this.ctx.createOscillator();
    this.oscSub.type = 'sine';
    this.oscSub.frequency.setValueAtTime(this.currentFreqHz, now);

    this.oscMain.connect(this.filter);
    this.oscSub.connect(subGain);
    subGain.connect(this.filter);
    this.filter.connect(this.toneGain);
    this.toneGain.connect(this.masterGain!);

    this.oscMain.start(now);
    this.oscSub.start(now);
    this.running = true;
  }

  setFrequency(freqHz: number): void {
    const clamped = Math.max(140, Math.min(2400, freqHz));
    this.currentFreqHz = clamped;
    if (!this.running || !this.ctx || !this.oscMain || !this.oscSub) return;

    const now = this.ctx.currentTime;
    this.oscMain.frequency.setTargetAtTime(clamped, now, 0.035);
    this.oscSub.frequency.setTargetAtTime(clamped, now, 0.035);
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (!this.ctx || !this.masterGain) return;
    this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
  }

  /**
   * Plays a brief, pleasant two-note chime (G6 -> C7) to alert the user from across
   * the room that they just achieved a new signal peak.
   */
  playPeakChime(): void {
    if (!this.running || !this.ctx || !this.masterGain || this.volume <= 0.005) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1567.98, now); // G6
    osc.frequency.setValueAtTime(2093.0, now + 0.055); // C7

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.45, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);

    osc.connect(env);
    env.connect(this.masterGain);

    osc.start(now);
    osc.stop(now + 0.18);
  }

  stop(): void {
    if (!this.running || !this.ctx) return;
    this.running = false;
    const now = this.ctx.currentTime;

    const g = this.toneGain;
    const o1 = this.oscMain;
    const o2 = this.oscSub;
    this.toneGain = null;
    this.oscMain = null;
    this.oscSub = null;
    this.filter = null;

    if (g) {
      try {
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
        g.gain.linearRampToValueAtTime(0.0001, now + 0.03);
      } catch {
        // Ignore
      }
    }
    try {
      o1?.stop(now + 0.035);
      o2?.stop(now + 0.035);
    } catch {
      // Ignore
    }
  }

  async dispose(): Promise<void> {
    this.stop();
    if (this.ctx) {
      const c = this.ctx;
      this.ctx = null;
      this.masterGain = null;
      try {
        await c.close();
      } catch {
        // Ignore
      }
    }
  }
}
