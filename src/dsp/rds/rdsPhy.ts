/**
 * FM Broadcast RDS / RBDS Physical Layer Demodulator (IEC 62106 / NRSC-4-B)
 * + 19 kHz Stereo Pilot Detector.
 *
 * Operates directly on the real FM multiplex (MPX) baseband signal out of the
 * WFM quadrature discriminator (typically 240–256 kHz sample rate):
 *  1. 19 kHz coherent stereo pilot detector vs 17.2 kHz guard-band reference
 *  2. 57 kHz complex downconverter + Stage-1 Blackman decimating LPF (~40–43 kHz)
 *  3. Stage-2 Root-Raised Cosine (alpha = 1.0, T = 1/2375 s) matched filter & decimate-by-2
 *  4. Complex RMS AGC + 2nd-order BPSK Costas loop (±45 Hz frequency clamp)
 *  5. Gardner 2375 Hz half-symbol timing recovery + bi-phase (Manchester) pair alignment
 *  6. Differential bit decoding -> emits 1187.5 bps RDS bit stream
 */

const RDS_CARRIER_HZ = 57_000;
const RDS_HALF_SYMBOL_RATE_HZ = 2_375; // 2 * 1187.5 bps
const PILOT_HZ = 19_000;
const PILOT_REF_HZ = 17_200; // Empty guard band between 15 kHz mono audio & 19 kHz pilot

/** Generates a symmetric Blackman-windowed low-pass FIR kernel with unity DC gain. */
function designBlackmanLpf(numTaps: number, cutoffHz: number, sampleRateHz: number): Float32Array {
  const taps = new Float32Array(numTaps);
  const mid = (numTaps - 1) / 2;
  const fc = cutoffHz / sampleRateHz;
  let sum = 0;

  for (let i = 0; i < numTaps; i++) {
    const n = i - mid;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const w =
      0.42 -
      0.5 * Math.cos((2 * Math.PI * i) / (numTaps - 1)) +
      0.08 * Math.cos((4 * Math.PI * i) / (numTaps - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }

  if (sum !== 0) {
    for (let i = 0; i < numTaps; i++) taps[i] /= sum;
  }
  return taps;
}

/**
 * Generates an IEC 62106 Root-Raised Cosine (alpha = 1.0) matched filter
 * for half-symbol rate f_half = 2375 Hz at the Stage-1 sample rate.
 */
function designRdsRrcFilter(numTaps: number, sampleRateHz: number): Float32Array {
  const taps = new Float32Array(numTaps);
  const mid = (numTaps - 1) / 2;
  const sps = sampleRateHz / RDS_HALF_SYMBOL_RATE_HZ;
  let energy = 0;

  for (let i = 0; i < numTaps; i++) {
    const u = (i - mid) / sps; // t / T_half
    let h: number;
    if (Math.abs(u) < 1e-8) {
      h = 4 / Math.PI;
    } else if (Math.abs(Math.abs(u) - 0.25) < 1e-5) {
      h = 1.0;
    } else {
      h = (4 * Math.cos(2 * Math.PI * u)) / (Math.PI * (1 - 16 * u * u));
    }
    // Gentle Hann taper at extreme edges to guarantee >55 dB stopband against 53 kHz stereo
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (numTaps - 1));
    taps[i] = h * w;
    energy += taps[i] * taps[i];
  }

  const norm = energy > 0 ? 1 / Math.sqrt(energy) : 1;
  for (let i = 0; i < numTaps; i++) taps[i] *= norm;
  return taps;
}

export class RdsPhy {
  private enabled = true;

  // 19 kHz stereo pilot + 17.2 kHz guard-band reference correlators
  private pilotCos = 1;
  private pilotSin = 0;
  private pilotStepCos = 1;
  private pilotStepSin = 0;
  private refCos = 1;
  private refSin = 0;
  private refStepCos = 1;
  private refStepSin = 0;
  private pilotAccI = 0;
  private pilotAccQ = 0;
  private refAccI = 0;
  private refAccQ = 0;
  private pilotAccCount = 0;
  private pilotWindowSamples = 5120;
  private pilotRenormCount = 0;
  private _stereoPilot = false;
  private _pilotSnrDb = 0;

  // 57 kHz complex downconverter LO
  private loCos = 1;
  private loSin = 0;
  private loStepCos = 1;
  private loStepSin = 0;
  private loRenormCount = 0;

  // Stage-1 decimating FIR (Fs -> ~40-43 kHz)
  private d1 = 6;
  private phase1 = 0;
  private fir1Taps: Float32Array = new Float32Array(49);
  private fir1Re: Float32Array = new Float32Array(49);
  private fir1Im: Float32Array = new Float32Array(49);
  private fir1Pos = 0;

  // Stage-2 RRC matched filter & decimate-by-2 (~42 kHz -> ~21 kHz)
  private phase2 = 0;
  private fir2Taps: Float32Array = new Float32Array(97);
  private fir2Re: Float32Array = new Float32Array(97);
  private fir2Im: Float32Array = new Float32Array(97);
  private fir2Pos = 0;

  // Baseband AGC + 2nd-order BPSK Costas loop
  private bbRateHz = 21_333.33;
  private rmsSq = 1e-4;
  private costasPhase = 0;
  private costasFreq = 0;
  private costasAlpha = 0;
  private costasBeta = 0;
  private costasMaxFreq = 0;

  // Gardner 2375 Hz half-symbol timing recovery
  private omegaNom = 8.98;
  private omega = 8.98;
  private timingPhase = 0;
  private nextIsStrobe = false;
  private prevSample = 0;
  private midSample = 0;
  private prevStrobe = 0;

  // Bi-phase (Manchester) pair alignment & differential decoder
  private halfIndex = 0;
  private prevHalf = 0;
  private evenScore = 0;
  private oddScore = 0;
  private alignParity = 0;
  private prevRawBit = 0;

  constructor(sampleRateHz = 256_000) {
    this.configure(sampleRateHz);
  }

  get stereoPilot(): boolean {
    return this._stereoPilot;
  }

  get pilotSnrDb(): number {
    return this._pilotSnrDb;
  }

  configure(sampleRateHz: number): void {
    // RDS 57 kHz ± 2.4 kHz requires Nyquist >= 65 kHz (Fs >= 130 kHz)
    this.enabled = sampleRateHz >= 130_000;

    // 19 kHz stereo pilot + 17.2 kHz guard-band reference oscillators
    const pilotOmega = (2 * Math.PI * PILOT_HZ) / sampleRateHz;
    this.pilotStepCos = Math.cos(pilotOmega);
    this.pilotStepSin = Math.sin(pilotOmega);

    const refOmega = (2 * Math.PI * PILOT_REF_HZ) / sampleRateHz;
    this.refStepCos = Math.cos(refOmega);
    this.refStepSin = Math.sin(refOmega);
    this.pilotWindowSamples = Math.max(256, Math.round(sampleRateHz * 0.025));

    // 57 kHz LO (negative frequency mix -> exp(-j * omega * n))
    const loOmega = (2 * Math.PI * RDS_CARRIER_HZ) / sampleRateHz;
    this.loStepCos = Math.cos(loOmega);
    this.loStepSin = -Math.sin(loOmega);

    // Stage 1: decimate to ~38–44 kHz
    this.d1 = Math.max(1, Math.floor(sampleRateHz / 38_000));
    const fs1 = sampleRateHz / this.d1;
    this.fir1Taps = designBlackmanLpf(49, 4_500, sampleRateHz);
    this.fir1Re = new Float32Array(this.fir1Taps.length);
    this.fir1Im = new Float32Array(this.fir1Taps.length);

    // Stage 2: RRC matched filter (alpha=1.0, T=1/2375s) + decimate by 2 (~19–22 kHz)
    this.fir2Taps = designRdsRrcFilter(97, fs1);
    this.fir2Re = new Float32Array(this.fir2Taps.length);
    this.fir2Im = new Float32Array(this.fir2Taps.length);
    this.bbRateHz = fs1 * 0.5;

    // 2nd-order Costas loop (natural freq 12 Hz, damping 0.707, max offset ±45 Hz)
    const wn = (2 * Math.PI * 12) / this.bbRateHz;
    const zeta = 0.7071;
    this.costasAlpha = 2 * zeta * wn;
    this.costasBeta = wn * wn;
    this.costasMaxFreq = (2 * Math.PI * 45) / this.bbRateHz;

    // Gardner half-symbol clock recovery (2375 Hz)
    this.omegaNom = this.bbRateHz / RDS_HALF_SYMBOL_RATE_HZ;
    this.reset();
  }

  reset(): void {
    this.pilotCos = 1;
    this.pilotSin = 0;
    this.refCos = 1;
    this.refSin = 0;
    this.pilotAccI = 0;
    this.pilotAccQ = 0;
    this.refAccI = 0;
    this.refAccQ = 0;
    this.pilotAccCount = 0;
    this.pilotRenormCount = 0;
    this._stereoPilot = false;
    this._pilotSnrDb = 0;

    this.loCos = 1;
    this.loSin = 0;
    this.loRenormCount = 0;

    this.phase1 = 0;
    this.fir1Re.fill(0);
    this.fir1Im.fill(0);
    this.fir1Pos = 0;

    this.phase2 = 0;
    this.fir2Re.fill(0);
    this.fir2Im.fill(0);
    this.fir2Pos = 0;

    this.rmsSq = 1e-4;
    this.costasPhase = 0;
    this.costasFreq = 0;

    this.omega = this.omegaNom;
    this.timingPhase = 0;
    this.nextIsStrobe = false;
    this.prevSample = 0;
    this.midSample = 0;
    this.prevStrobe = 0;

    this.halfIndex = 0;
    this.prevHalf = 0;
    this.evenScore = 0;
    this.oddScore = 0;
    this.alignParity = 0;
    this.prevRawBit = 0;
  }

  /**
   * Feeds a block of real FM multiplex (MPX) samples and invokes `onBit(0 | 1)`
   * for each differentially decoded 1187.5 bps RDS bit.
   */
  processMpx(mpx: Float32Array, count: number, onBit: (bit: number) => void): void {
    if (!this.enabled || count <= 0) return;

    const fir1Taps = this.fir1Taps;
    const fir1Len = fir1Taps.length;
    const fir1Re = this.fir1Re;
    const fir1Im = this.fir1Im;
    const d1 = this.d1;

    let loCos = this.loCos;
    let loSin = this.loSin;
    const loStepCos = this.loStepCos;
    const loStepSin = this.loStepSin;

    let pilotCos = this.pilotCos;
    let pilotSin = this.pilotSin;
    const pilotStepCos = this.pilotStepCos;
    const pilotStepSin = this.pilotStepSin;

    let refCos = this.refCos;
    let refSin = this.refSin;
    const refStepCos = this.refStepCos;
    const refStepSin = this.refStepSin;

    for (let n = 0; n < count; n++) {
      const s = mpx[n];

      // 1. 19 kHz stereo pilot + 17.2 kHz guard-band reference
      this.pilotAccI += s * pilotCos;
      this.pilotAccQ += s * pilotSin;
      this.refAccI += s * refCos;
      this.refAccQ += s * refSin;

      const nextPCos = pilotCos * pilotStepCos - pilotSin * pilotStepSin;
      const nextPSin = pilotSin * pilotStepCos + pilotCos * pilotStepSin;
      pilotCos = nextPCos;
      pilotSin = nextPSin;

      const nextRCos = refCos * refStepCos - refSin * refStepSin;
      const nextRSin = refSin * refStepCos + refCos * refStepSin;
      refCos = nextRCos;
      refSin = nextRSin;

      this.pilotAccCount++;
      if (this.pilotAccCount >= this.pilotWindowSamples) {
        const invN = 2 / this.pilotAccCount;
        const pMag = Math.hypot(this.pilotAccI, this.pilotAccQ) * invN;
        const rMag = Math.hypot(this.refAccI, this.refAccQ) * invN;
        const snrDb = 20 * Math.log10((pMag + 1e-7) / (rMag + 1e-6));
        this._pilotSnrDb = 0.65 * this._pilotSnrDb + 0.35 * snrDb;
        if (this._stereoPilot) {
          if (pMag < 0.015 || this._pilotSnrDb < 6) this._stereoPilot = false;
        } else {
          if (pMag > 0.025 && this._pilotSnrDb > 10) this._stereoPilot = true;
        }
        this.pilotAccI = 0;
        this.pilotAccQ = 0;
        this.refAccI = 0;
        this.refAccQ = 0;
        this.pilotAccCount = 0;
      }

      if (++this.pilotRenormCount >= 2048) {
        this.pilotRenormCount = 0;
        const pNorm = 1 / Math.hypot(pilotCos, pilotSin);
        pilotCos *= pNorm;
        pilotSin *= pNorm;
        const rNorm = 1 / Math.hypot(refCos, refSin);
        refCos *= rNorm;
        refSin *= rNorm;
      }

      // 2. Mix 57 kHz -> complex baseband & push into Stage-1 ring buffer
      const mixRe = s * loCos;
      const mixIm = s * loSin;
      const nextLoCos = loCos * loStepCos - loSin * loStepSin;
      const nextLoSin = loSin * loStepCos + loCos * loStepSin;
      loCos = nextLoCos;
      loSin = nextLoSin;

      if (++this.loRenormCount >= 2048) {
        this.loRenormCount = 0;
        const lNorm = 1 / Math.hypot(loCos, loSin);
        loCos *= lNorm;
        loSin *= lNorm;
      }

      fir1Re[this.fir1Pos] = mixRe;
      fir1Im[this.fir1Pos] = mixIm;
      this.fir1Pos++;
      if (this.fir1Pos >= fir1Len) this.fir1Pos = 0;

      // Decimate by d1
      this.phase1++;
      if (this.phase1 >= d1) {
        this.phase1 = 0;
        let accRe = 0;
        let accIm = 0;
        let idx = this.fir1Pos;
        for (let k = 0; k < fir1Len; k++) {
          const tap = fir1Taps[k];
          accRe += fir1Re[idx] * tap;
          accIm += fir1Im[idx] * tap;
          idx++;
          if (idx >= fir1Len) idx = 0;
        }
        this.feedStage2(accRe, accIm, onBit);
      }
    }

    this.loCos = loCos;
    this.loSin = loSin;
    this.pilotCos = pilotCos;
    this.pilotSin = pilotSin;
    this.refCos = refCos;
    this.refSin = refSin;
  }

  private feedStage2(re: number, im: number, onBit: (bit: number) => void): void {
    const fir2Taps = this.fir2Taps;
    const fir2Len = fir2Taps.length;
    const fir2Re = this.fir2Re;
    const fir2Im = this.fir2Im;

    fir2Re[this.fir2Pos] = re;
    fir2Im[this.fir2Pos] = im;
    this.fir2Pos++;
    if (this.fir2Pos >= fir2Len) this.fir2Pos = 0;

    // Decimate by 2 -> ~20–21.3 kHz RRC-matched baseband
    this.phase2 ^= 1;
    if (this.phase2 !== 0) return;

    let accRe = 0;
    let accIm = 0;
    let idx = this.fir2Pos;
    for (let k = 0; k < fir2Len; k++) {
      const tap = fir2Taps[k];
      accRe += fir2Re[idx] * tap;
      accIm += fir2Im[idx] * tap;
      idx++;
      if (idx >= fir2Len) idx = 0;
    }

    this.processBasebandSample(accRe, accIm, onBit);
  }

  private processBasebandSample(re: number, im: number, onBit: (bit: number) => void): void {
    // 1. Complex RMS AGC so Costas & Gardner gains stay invariant across stations
    const pwr = re * re + im * im;
    this.rmsSq = 0.996 * this.rmsSq + 0.004 * pwr;
    const gain = Math.min(500, 1 / Math.sqrt(this.rmsSq + 1e-10));
    const nRe = re * gain;
    const nIm = im * gain;

    // 2. 2nd-order BPSK Costas loop
    const c = Math.cos(this.costasPhase);
    const s = Math.sin(this.costasPhase);
    const i = nRe * c + nIm * s;
    const q = nIm * c - nRe * s;

    const phaseErr = Math.tanh(2.0 * i) * q;
    this.costasFreq += this.costasBeta * phaseErr;
    if (this.costasFreq > this.costasMaxFreq) this.costasFreq = this.costasMaxFreq;
    else if (this.costasFreq < -this.costasMaxFreq) this.costasFreq = -this.costasMaxFreq;

    this.costasPhase += this.costasFreq + this.costasAlpha * phaseErr;
    if (this.costasPhase > Math.PI) this.costasPhase -= 2 * Math.PI;
    else if (this.costasPhase < -Math.PI) this.costasPhase += 2 * Math.PI;

    // 3. Gardner half-symbol timing recovery (2375 Hz -> 2 ticks/half-symbol = 4750 Hz)
    const x0 = i;
    const x1 = this.prevSample;
    this.prevSample = x0;

    this.timingPhase += 1;
    let halfStep = this.omega * 0.5;
    while (this.timingPhase >= halfStep) {
      const frac = Math.max(0, Math.min(1, this.timingPhase - halfStep));
      const val = x0 * (1 - frac) + x1 * frac;
      this.timingPhase -= halfStep;

      if (!this.nextIsStrobe) {
        this.midSample = val;
        this.nextIsStrobe = true;
      } else {
        const currStrobe = val;
        let ted = this.midSample * (currStrobe - this.prevStrobe);
        if (ted > 1.5) ted = 1.5;
        else if (ted < -1.5) ted = -1.5;

        // Positive TED => sampled late => advance timingPhase & slightly decrease omega
        this.timingPhase += 0.035 * this.omegaNom * ted;
        this.omega -= 0.0004 * this.omegaNom * ted;
        const minOmega = this.omegaNom * 0.996;
        const maxOmega = this.omegaNom * 1.004;
        if (this.omega < minOmega) this.omega = minOmega;
        else if (this.omega > maxOmega) this.omega = maxOmega;
        halfStep = this.omega * 0.5;

        this.prevStrobe = currStrobe;
        this.nextIsStrobe = false;

        this.feedHalfSymbol(currStrobe, onBit);
      }
    }
  }

  private feedHalfSymbol(h: number, onBit: (bit: number) => void): void {
    const diff = Math.abs(this.prevHalf - h);
    if (this.halfIndex === 0) {
      this.evenScore = 0.96 * this.evenScore + 0.04 * diff;
      if (this.alignParity === 1 && this.evenScore > this.oddScore * 1.18) {
        this.alignParity = 0;
      }
    } else {
      this.oddScore = 0.96 * this.oddScore + 0.04 * diff;
      if (this.alignParity === 0 && this.oddScore > this.evenScore * 1.18) {
        this.alignParity = 1;
      }
    }

    if (this.halfIndex === this.alignParity) {
      // Combine bi-phase pair (prevHalf, h) and differentially decode
      const rawBit = this.prevHalf - h >= 0 ? 1 : 0;
      const dataBit = rawBit ^ this.prevRawBit;
      this.prevRawBit = rawBit;
      onBit(dataBit);
    }

    this.prevHalf = h;
    this.halfIndex ^= 1;
  }
}
