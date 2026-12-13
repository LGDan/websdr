import { R820T_I2C_ADDR, R82XX_IF_FREQ } from './constants';
import type { Rtl2832uDevice } from './rtl2832u';
import type { TunerDriver } from './tuner';

/** Initial register values for R820T / R820T2 registers 0x05..0x1f (from librtlsdr). */
const R82XX_INIT_ARRAY: readonly number[] = [
  0x83, 0x32, 0x75, 0xc0, 0x40, 0xd6, 0x6c, 0xf5,
  0x63, 0x75, 0x68, 0x6c, 0x83, 0x80, 0x00, 0x0f,
  0x00, 0xc0, 0x30, 0x48, 0xcc, 0x60, 0x00, 0x54,
  0xae, 0x4a, 0xc0,
];

/** Exact 29 discrete gain steps (in tenths of dB) supported by R820T / R820T2. */
export const R820T_GAINS_TENTHS_DB: readonly number[] = [
  0, 9, 14, 27, 37, 77, 87, 125, 144, 157,
  166, 197, 207, 229, 254, 280, 297, 328, 338, 364,
  372, 386, 402, 421, 434, 439, 445, 480, 496,
];

const LNA_GAIN_STEPS: readonly number[] = [
  0, 9, 13, 40, 38, 13, 31, 22, 26, 31, 26, 14, 19, 5, 35, 13,
];

const MIXER_GAIN_STEPS: readonly number[] = [
  0, 5, 10, 10, 19, 9, 10, 25, 17, 10, 8, 16, 13, 6, 3, -8,
];

interface FreqRangeEntry {
  freqMhz: number;
  openD: number;
  rfMuxPloy: number;
  tfC: number;
  xtalCap20p: number;
  xtalCap10p: number;
  xtalCap0p: number;
}

const FREQ_RANGES: readonly FreqRangeEntry[] = [
  { freqMhz: 0, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xdf, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 50, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xbe, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 55, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x8b, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 60, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x7b, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 65, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x69, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 70, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x58, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 75, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x44, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 80, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x44, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 90, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x34, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 100, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x34, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 110, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x24, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 120, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x24, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 140, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x14, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 180, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x13, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 220, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x13, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 250, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x11, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 280, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 310, openD: 0x00, rfMuxPloy: 0x41, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 450, openD: 0x00, rfMuxPloy: 0x41, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 588, openD: 0x00, rfMuxPloy: 0x40, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 650, openD: 0x00, rfMuxPloy: 0x40, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
];

const REG_SHADOW_START = 0x05;

export interface R820tPllPlan {
  mixDiv: number;
  divNum: number;
  nint: number;
  ni: number;
  si: number;
  sdm: number;
  actualLoHz: number;
}

/**
 * Pure helper computing R820T / R820T2 fractional-N PLL divider registers
 * for a requested LO frequency (matching librtlsdr tuner_r82xx.c).
 */
export function computeR820tPll(loFreqHz: number, xtalHz: number): R820tPllPlan {
  const pllRefHz = xtalHz; // refdiv2 = 0 for 28.8 MHz TCXO
  const vcoMin = 1_770_000_000;
  const vcoMax = vcoMin * 2;

  let mixDiv = 2;
  let divNum = 0;
  while (mixDiv <= 64) {
    if (loFreqHz * mixDiv >= vcoMin && loFreqHz * mixDiv < vcoMax) {
      break;
    }
    mixDiv <<= 1;
    divNum++;
  }

  const vcoFreq = loFreqHz * mixDiv;
  const twoRef = 2 * pllRefHz;
  let nint = Math.floor(vcoFreq / twoRef);
  let vcoFra = vcoFreq - twoRef * nint;

  // Boundary spur prevention (matches librtlsdr tuner_r82xx.c)
  const spurMargin = Math.floor(pllRefHz / 128);
  if (vcoFra < spurMargin) {
    vcoFra = 0;
  } else if (vcoFra > twoRef - spurMargin) {
    vcoFra = 0;
    nint++;
  } else if (vcoFra > pllRefHz - spurMargin && vcoFra < pllRefHz) {
    vcoFra = pllRefHz - spurMargin;
  } else if (vcoFra > pllRefHz && vcoFra < pllRefHz + spurMargin) {
    vcoFra = pllRefHz + spurMargin;
  }

  const clampedNint = Math.max(13, Math.min(76, nint));
  const ni = Math.floor((clampedNint - 13) / 4);
  const si = (clampedNint - 13) % 4;
  const sdm = vcoFra === 0 ? 0 : Math.min(0xffff, Math.round((vcoFra * 65536) / twoRef));

  const actualVco = twoRef * clampedNint + (sdm * twoRef) / 65536;
  const actualLoHz = Math.round(actualVco / mixDiv);

  return { mixDiv, divNum, nint: clampedNint, ni, si, sdm, actualLoHz };
}

function bitRev(v: number): number {
  const lut = [0x0, 0x8, 0x4, 0xc, 0x2, 0xa, 0x6, 0xe, 0x1, 0x9, 0x5, 0xd, 0x3, 0xb, 0x7, 0xf];
  return (lut[v & 0x0f] << 4) | lut[(v >> 4) & 0x0f];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Custom zero-dependency TypeScript driver for the Rafael Micro R820T / R820T2
 * RF tuner chip (used in the RTL-SDR Blog V3).
 */
export class R820tTuner implements TunerDriver {
  readonly name = 'Rafael Micro R820T / R820T2';
  readonly minFreqHz = 24_000_000;
  readonly maxFreqHz = 1_766_000_000;
  readonly gainsTenthsDb = R820T_GAINS_TENTHS_DB;

  private readonly rtl: Rtl2832uDevice;
  private readonly i2cAddr: number;
  private readonly regs = new Uint8Array(R82XX_INIT_ARRAY.length);
  private filCalCode = 0;
  private _ifFreqHz = R82XX_IF_FREQ;
  private hasLock = false;

  constructor(rtl: Rtl2832uDevice, i2cAddr = R820T_I2C_ADDR) {
    this.rtl = rtl;
    this.i2cAddr = i2cAddr;
    this.regs.set(R82XX_INIT_ARRAY);
  }

  get ifFreqHz(): number {
    return this._ifFreqHz;
  }

  get pllLocked(): boolean {
    return this.hasLock;
  }

  // ---------------------------------------------------------------------------
  // Shadow-Cached I2C Register Helpers (must run inside rtl.withI2cRepeater)
  // ---------------------------------------------------------------------------

  private async writeReg(reg: number, val: number): Promise<void> {
    const idx = reg - REG_SHADOW_START;
    if (idx >= 0 && idx < this.regs.length) {
      this.regs[idx] = val & 0xff;
    }
    await this.rtl.i2cWriteReg(this.i2cAddr, reg, val & 0xff);
  }

  private async writeRegMask(reg: number, val: number, mask: number): Promise<void> {
    const idx = reg - REG_SHADOW_START;
    const prev = idx >= 0 && idx < this.regs.length ? this.regs[idx] : 0;
    const next = (prev & ~mask) | (val & mask);
    await this.writeReg(reg, next);
  }

  private async readRegs(length: number): Promise<Uint8Array> {
    const raw = await this.rtl.i2cRead(this.i2cAddr, length);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = bitRev(raw[i]);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Tuner Lifecycle & Calibration
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    await this.rtl.withI2cRepeater(async () => {
      // Write full initial register block 0x05..0x1f
      this.regs.set(R82XX_INIT_ARRAY);
      for (let i = 0; i < this.regs.length; i++) {
        await this.rtl.i2cWriteReg(this.i2cAddr, REG_SHADOW_START + i, this.regs[i]);
      }

      // Configure SDR / DVB-T Low-IF operating mode
      await this.initSdrMode();
    });
  }

  private async initSdrMode(): Promise<void> {
    // Enable normal LNA / Mixer / VGA power, disable clock out
    await this.writeRegMask(0x0f, 0x00, 0x04); // clk_out off
    await this.writeRegMask(0x0c, 0x00, 0x0f); // VGA gain = 0 during cal
    await this.writeRegMask(0x13, 0x49, 0x3f); // PLL defaults
    await this.writeRegMask(0x0a, 0x10, 0x10); // filter cap
    await this.writeRegMask(0x0b, 0x6b, 0xef); // HPF/LPF
    await this.writeRegMask(0x07, 0x00, 0x80); // image polarity
    await this.writeRegMask(0x06, 0x10, 0x30); // LNA power
    await this.writeRegMask(0x1e, 0x40, 0x60); // RF filter
    await this.writeRegMask(0x05, 0x00, 0x80); // loop through off
    await this.writeRegMask(0x1f, 0x00, 0x80); // ring PLL off
    await this.writeRegMask(0x0f, 0x00, 0x80); // xtal drive
    await this.writeRegMask(0x19, 0x60, 0x60); // PLL cp
    await this.writeRegMask(0x1d, 0xe5, 0xc7); // LNA/mixer current
    await this.writeRegMask(0x1c, 0x24, 0xf8); // mixer bias
    await this.writeRegMask(0x0d, 0x53, 0xff); // LNA top
    await this.writeRegMask(0x0e, 0x75, 0xff); // mixer top
    await this.writeRegMask(0x05, 0x00, 0x60); // LNA mode
    await this.writeRegMask(0x06, 0x00, 0x08); // LNA power
    await this.writeRegMask(0x11, 0x38, 0x38); // PLL
    await this.writeRegMask(0x17, 0x30, 0x30); // PLL
    await this.writeRegMask(0x0a, 0x40, 0x60); // filter current
    await this.writeRegMask(0x1d, 0x00, 0x38); // mixer
    await this.writeRegMask(0x1c, 0x00, 0x04); // mixer
    await this.writeRegMask(0x06, 0x00, 0x40); // LNA
    await this.writeRegMask(0x1a, 0x30, 0x30); // PLL
    await this.writeRegMask(0x1d, 0x18, 0x38); // mixer
    await this.writeRegMask(0x1c, 0x24, 0x04); // mixer
    await this.writeRegMask(0x1e, 0x0d, 0x1f); // filter
    await this.writeRegMask(0x1a, 0x20, 0x30); // PLL

    // Run RC filter calibration (cal_lo = 1)
    await this.calibrate(1);

    // Apply calibrated filter code
    await this.writeRegMask(0x0a, 0x10 | (this.filCalCode & 0x0f), 0x1f);
    await this.writeRegMask(0x0b, 0x6b, 0xef);
    await this.writeRegMask(0x07, 0x00, 0x80);
    await this.writeRegMask(0x06, 0x10, 0x30);
    await this.writeRegMask(0x1e, 0x40, 0x60);

    // Default to manual gain ~28 dB until caller configures gain/AGC
    await this.applyAutoGain(false);
    await this.applyManualGain(280);
  }

  private async calibrate(calLo: number): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      // Set filter cap
      await this.writeRegMask(0x0b, 0x6b, 0x60);
      // Set cal clock on
      await this.writeRegMask(0x0f, 0x04, 0x04);
      // X'tal cap 0pF for PLL
      await this.writeRegMask(0x10, 0x00, 0x03);

      await this.setPllInternal(56_000_000);

      // Start trigger
      await this.writeRegMask(0x0b, 0x10, 0x10);
      await sleep(2);
      // Stop trigger
      await this.writeRegMask(0x0b, 0x00, 0x10);
      // Set cal clock off
      await this.writeRegMask(0x0f, 0x00, 0x04);

      const status = await this.readRegs(5);
      let calCode = status[4] & 0x0f;
      if (calCode !== 0 && calCode !== 15) {
        if (calCode === 0) calCode = 1;
        this.filCalCode = calCode;
        return;
      }
      if (calLo === 0) break;
    }
    this.filCalCode = 8;
  }

  // ---------------------------------------------------------------------------
  // Tuning (RF Mux + Fractional-N PLL)
  // ---------------------------------------------------------------------------

  async setFrequency(freqHz: number): Promise<number> {
    const clamped = Math.max(this.minFreqHz, Math.min(this.maxFreqHz, Math.round(freqHz)));
    let actualLo = clamped + this._ifFreqHz;

    await this.rtl.withI2cRepeater(async () => {
      await this.setMux(clamped);
      actualLo = await this.setPllInternal(clamped + this._ifFreqHz);
    });

    return actualLo - this._ifFreqHz;
  }

  private async setMux(freqHz: number): Promise<void> {
    const freqMhz = freqHz / 1_000_000;
    let range = FREQ_RANGES[0];
    for (let i = 0; i < FREQ_RANGES.length - 1; i++) {
      if (freqMhz < FREQ_RANGES[i + 1].freqMhz) {
        range = FREQ_RANGES[i];
        break;
      }
      range = FREQ_RANGES[i + 1];
    }

    // Open Drain
    await this.writeRegMask(0x17, range.openD, 0x08);
    // RF_MUX, Polymux
    await this.writeRegMask(0x1a, range.rfMuxPloy, 0xc3);
    // TF Band
    await this.writeReg(0x1b, range.tfC);
    // XTAL CAP & Drive (0pF for Blog V3 TCXO)
    await this.writeRegMask(0x10, range.xtalCap0p | 0x08, 0x0b);
    // Clear RF_MUX glitch
    await this.writeRegMask(0x08, 0x00, 0x3f);
    await this.writeRegMask(0x09, 0x00, 0x3f);
  }

  private async setPllInternal(loFreqHz: number): Promise<number> {
    const xtalHz = this.rtl.effectiveXtalFreqHz;

    // Reference divider = 1, PLL autotune 128 kHz
    await this.writeRegMask(0x10, 0x00, 0x10);
    await this.writeRegMask(0x1a, 0x00, 0x0c);
    // VCO current = 100
    await this.writeRegMask(0x12, 0x80, 0xe0);

    const plan = computeR820tPll(loFreqHz, xtalHz);

    // Read VCO divider refinement flag from reg 0x04 (status[4], NOT status[0]!)
    const status = await this.readRegs(5);
    const vcoPowerRef = 2;
    const vcoFineTune = (status[4] & 0x30) >> 4;
    let hwDivNum = plan.divNum;
    if (vcoFineTune > vcoPowerRef && hwDivNum > 0) {
      hwDivNum -= 1;
    } else if (vcoFineTune < vcoPowerRef && hwDivNum < 5) {
      hwDivNum += 1;
    }

    await this.writeRegMask(0x10, hwDivNum << 5, 0xe0);
    await this.writeReg(0x14, (plan.ni + (plan.si << 6)) & 0xff);

    // Enable or bypass fractional Sigma-Delta Modulator (SDM)
    if (plan.sdm === 0) {
      await this.writeRegMask(0x12, 0x08, 0x08); // disable SDM
      await this.writeReg(0x15, 0x00);
      await this.writeReg(0x16, 0x00);
    } else {
      await this.writeRegMask(0x12, 0x00, 0x08); // enable SDM
      await this.writeReg(0x16, (plan.sdm >> 8) & 0xff);
      await this.writeReg(0x15, plan.sdm & 0xff);
    }

    // Wait briefly and check PLL lock bit (bit 6 of reg 0x02)
    this.hasLock = false;
    for (let i = 0; i < 2; i++) {
      const check = await this.readRegs(3);
      if ((check[2] & 0x40) !== 0) {
        this.hasLock = true;
        break;
      }
      // Boost VCO current if initial lock didn't engage
      await this.writeRegMask(0x12, 0x60, 0xe0);
      await sleep(2);
    }

    // Set PLL autotune to 8 kHz (low phase noise once locked)
    await this.writeRegMask(0x1a, 0x08, 0x08);

    return plan.actualLoHz;
  }

  // ---------------------------------------------------------------------------
  // Gain & AGC Control
  // ---------------------------------------------------------------------------

  async setGain(gainTenthsDb: number): Promise<number> {
    let applied = gainTenthsDb;
    await this.rtl.withI2cRepeater(async () => {
      applied = await this.applyManualGain(gainTenthsDb);
    });
    return applied;
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    await this.rtl.withI2cRepeater(async () => {
      await this.applyAutoGain(enabled);
    });
  }

  private async applyAutoGain(enabled: boolean): Promise<void> {
    if (enabled) {
      // LNA auto (bit 4 = 0), Mixer auto (bit 4 = 1), VGA = 16.3 dB (0x0b)
      await this.writeRegMask(0x05, 0x00, 0x10);
      await this.writeRegMask(0x07, 0x10, 0x10);
      await this.writeRegMask(0x0c, 0x0b, 0x9f);
    } else {
      // LNA manual (bit 4 = 1), Mixer manual (bit 4 = 0), VGA fixed = 0x0b
      await this.writeRegMask(0x05, 0x10, 0x10);
      await this.writeRegMask(0x07, 0x00, 0x10);
      await this.writeRegMask(0x0c, 0x0b, 0x9f);
    }
  }

  private async applyManualGain(targetTenthsDb: number): Promise<number> {
    // Snap to closest discrete gain step
    let nearest = R820T_GAINS_TENTHS_DB[0];
    let bestDiff = Math.abs(targetTenthsDb - nearest);
    for (const g of R820T_GAINS_TENTHS_DB) {
      const diff = Math.abs(targetTenthsDb - g);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearest = g;
      }
    }

    // Reconstruct LNA + Mixer register indices matching librtlsdr r82xx_set_gain()
    let totalGain = 0;
    let lnaIndex = 0;
    let mixIndex = 0;
    for (let i = 0; i < 15; i++) {
      if (totalGain >= nearest) break;
      totalGain += LNA_GAIN_STEPS[++lnaIndex];
      if (totalGain >= nearest) break;
      totalGain += MIXER_GAIN_STEPS[++mixIndex];
    }

    // Ensure manual gain bits are set, then apply LNA & Mixer steps
    await this.writeRegMask(0x05, 0x10 | (lnaIndex & 0x0f), 0x1f);
    await this.writeRegMask(0x07, mixIndex & 0x0f, 0x1f);
    await this.writeRegMask(0x0c, 0x0b, 0x9f);

    return nearest;
  }

  // ---------------------------------------------------------------------------
  // IF Filter Bandwidth Control
  // ---------------------------------------------------------------------------

  async setBandwidth(bandwidthHz: number, _sampleRateHz: number): Promise<number> {
    // Keep the R820T2's calibrated 6 MHz Low-IF filter centered cleanly at 3.57 MHz IF
    // (preserving filCalCode in reg 0x0a bits 3:0, matching default librtlsdr behavior).
    await this.rtl.withI2cRepeater(async () => {
      await this.writeRegMask(0x0a, 0x10 | (this.filCalCode & 0x0f), 0x1f);
      await this.writeRegMask(0x0b, 0x6b, 0xef);
    });

    this._ifFreqHz = R82XX_IF_FREQ;
    return bandwidthHz > 0 ? bandwidthHz : 6_000_000;
  }

  async standby(): Promise<void> {
    await this.rtl.withI2cRepeater(async () => {
      await this.writeReg(0x06, 0xb1);
      await this.writeReg(0x05, 0xa0);
      await this.writeReg(0x07, 0x3a);
      await this.writeReg(0x08, 0x40);
      await this.writeReg(0x09, 0xc0);
      await this.writeReg(0x0a, 0x36);
      await this.writeReg(0x0c, 0x35);
      await this.writeReg(0x0f, 0x68);
      await this.writeReg(0x11, 0x03);
      await this.writeReg(0x17, 0xf4);
      await this.writeReg(0x19, 0x0c);
    });
  }
}
