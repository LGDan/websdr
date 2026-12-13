import type { DirectSamplingMode } from '../../types/sdr';
import {
  BULK_ENDPOINT_NUMBER,
  Block,
  DEFAULT_FIR_COEFFS,
  DEFAULT_XTAL_FREQ,
  SysReg,
  UsbReg,
} from './constants';

/**
 * Packs the 16 RTL2832U FIR filter taps into the 20-byte hardware register layout
 * (first 8 taps as 8-bit signed; last 8 taps as 12-bit signed big-endian pairs).
 */
export function packRtl2832uFirCoeffs(coeffs: readonly number[]): Uint8Array {
  const packed = new Uint8Array(20);
  // First 8 coefficients are 8-bit signed
  for (let i = 0; i < 8; i++) {
    packed[i] = coeffs[i] & 0xff;
  }
  // Next 8 coefficients are 12-bit signed, packed big-endian: 2 coefficients -> 3 bytes
  // Matches librtlsdr.c rtlsdr_set_fir():
  //   byte 0 = val0 >> 4
  //   byte 1 = ((val0 & 0x0f) << 4) | ((val1 >> 8) & 0x0f)
  //   byte 2 = val1 & 0xff
  for (let i = 0; i < 4; i++) {
    const c0 = coeffs[8 + 2 * i];
    const c1 = coeffs[8 + 2 * i + 1];
    packed[8 + 3 * i] = (c0 >> 4) & 0xff;
    packed[8 + 3 * i + 1] = ((c0 & 0x0f) << 4) | ((c1 >> 8) & 0x0f);
    packed[8 + 3 * i + 2] = c1 & 0xff;
  }
  return packed;
}

/**
 * Low-level WebUSB driver for the Realtek RTL2832U USB bridge & baseband demodulator.
 *
 * All control/I2C register transactions are serialized through an internal promise queue
 * so UI tuning/gain updates never interleave with active I2C repeater sequences.
 */
export class Rtl2832uDevice {
  private readonly device: USBDevice;
  private controlQueue: Promise<unknown> = Promise.resolve();
  private xtalFreqHz = DEFAULT_XTAL_FREQ;
  private ppmCorrection = 0;
  private sampleRateHz = 2_048_000;
  private directSamplingMode: DirectSamplingMode = 0;
  private closed = false;

  constructor(device: USBDevice) {
    this.device = device;
  }

  get usbDevice(): USBDevice {
    return this.device;
  }

  get effectiveXtalFreqHz(): number {
    return Math.round(this.xtalFreqHz * (1 + this.ppmCorrection / 1_000_000));
  }

  get currentSampleRateHz(): number {
    return this.sampleRateHz;
  }

  get currentDirectSampling(): DirectSamplingMode {
    return this.directSamplingMode;
  }

  /** Opens the USB device, selects configuration 1, and claims Interface 0. */
  async open(): Promise<void> {
    if (!this.device.opened) {
      await this.device.open();
    }
    if (this.device.configuration === null) {
      await this.device.selectConfiguration(1);
    }
    await this.device.claimInterface(0);
    this.closed = false;
  }

  /** Serializes a control/register operation so I2C repeater state stays consistent. */
  enqueueControl<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.controlQueue.then(fn, fn);
    // Keep the queue alive even if an individual transaction rejects
    this.controlQueue = next.catch(() => undefined);
    return next;
  }

  // ---------------------------------------------------------------------------
  // Raw USB Vendor Control Transfers (librtlsdr register protocol)
  // ---------------------------------------------------------------------------

  async readArray(block: Block, addr: number, length: number): Promise<Uint8Array> {
    const result = await this.device.controlTransferIn(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: addr & 0xffff,
        index: (block << 8) & 0xffff,
      },
      length,
    );
    if (result.status !== 'ok' || !result.data) {
      throw new Error(`RTL2832U readArray failed (block=${block}, addr=0x${addr.toString(16)}, status=${result.status})`);
    }
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }

  async writeArray(block: Block, addr: number, data: Uint8Array): Promise<void> {
    const buffer = new Uint8Array(data).buffer;
    const result = await this.device.controlTransferOut(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: addr & 0xffff,
        index: ((block << 8) | 0x10) & 0xffff,
      },
      buffer,
    );
    if (result.status !== 'ok') {
      throw new Error(`RTL2832U writeArray failed (block=${block}, addr=0x${addr.toString(16)}, status=${result.status})`);
    }
  }

  async readReg(block: Block, addr: number, len: 1 | 2): Promise<number> {
    const data = await this.readArray(block, addr, len);
    return len === 1 ? data[0] : (data[1] << 8) | data[0];
  }

  async writeReg(block: Block, addr: number, val: number, len: 1 | 2): Promise<void> {
    const data =
      len === 1
        ? new Uint8Array([val & 0xff])
        : new Uint8Array([(val >> 8) & 0xff, val & 0xff]);
    await this.writeArray(block, addr, data);
  }

  async demodReadReg(page: number, addr: number, len: 1 | 2): Promise<number> {
    const result = await this.device.controlTransferIn(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: ((addr << 8) | 0x20) & 0xffff,
        index: page & 0xffff,
      },
      len,
    );
    if (result.status !== 'ok' || !result.data) {
      throw new Error(`RTL2832U demodReadReg failed (page=${page}, addr=0x${addr.toString(16)})`);
    }
    const bytes = new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
    return len === 1 ? bytes[0] : (bytes[1] << 8) | bytes[0];
  }

  async demodWriteReg(page: number, addr: number, val: number, len: 1 | 2): Promise<void> {
    const data =
      len === 1
        ? new Uint8Array([val & 0xff])
        : new Uint8Array([(val >> 8) & 0xff, val & 0xff]);
    const result = await this.device.controlTransferOut(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: ((addr << 8) | 0x20) & 0xffff,
        index: (0x10 | page) & 0xffff,
      },
      data.buffer,
    );
    if (result.status !== 'ok') {
      throw new Error(`RTL2832U demodWriteReg failed (page=${page}, addr=0x${addr.toString(16)})`);
    }
    // Hardware quirk: RTL2832U requires a dummy demod read after every demod write
    await this.demodReadReg(0x0a, 0x01, 1);
  }

  // ---------------------------------------------------------------------------
  // I2C Bridge (for Tuner Communication)
  // ---------------------------------------------------------------------------

  async setI2cRepeater(enabled: boolean): Promise<void> {
    await this.demodWriteReg(1, 0x01, enabled ? 0x18 : 0x10, 1);
  }

  async withI2cRepeater<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueueControl(async () => {
      await this.setI2cRepeater(true);
      try {
        return await fn();
      } finally {
        await this.setI2cRepeater(false);
      }
    });
  }

  async i2cRead(i2cAddr: number, length: number): Promise<Uint8Array> {
    return this.readArray(Block.IIC, i2cAddr, length);
  }

  async i2cWrite(i2cAddr: number, data: Uint8Array): Promise<void> {
    await this.writeArray(Block.IIC, i2cAddr, data);
  }

  async i2cReadReg(i2cAddr: number, reg: number): Promise<number> {
    await this.i2cWrite(i2cAddr, new Uint8Array([reg & 0xff]));
    const data = await this.i2cRead(i2cAddr, 1);
    return data[0];
  }

  async i2cWriteReg(i2cAddr: number, reg: number, val: number): Promise<void> {
    await this.i2cWrite(i2cAddr, new Uint8Array([reg & 0xff, val & 0xff]));
  }

  // ---------------------------------------------------------------------------
  // Baseband Initialization & Configuration
  // ---------------------------------------------------------------------------

  async initBaseband(): Promise<void> {
    await this.enqueueControl(async () => {
      // 1. Initialize USB bridge
      await this.writeReg(Block.USB, UsbReg.SYSCTL, 0x09, 1);
      await this.writeReg(Block.USB, UsbReg.EPA_MAXPKT, 0x0002, 2);
      await this.writeReg(Block.USB, UsbReg.EPA_CTL, 0x1002, 2);

      // 2. Power on demodulator
      await this.writeReg(Block.SYS, SysReg.DEMOD_CTL_1, 0x22, 1);
      await this.writeReg(Block.SYS, SysReg.DEMOD_CTL, 0xe8, 1);

      // 3. Soft-reset demodulator (bit 3)
      await this.demodWriteReg(1, 0x01, 0x14, 1);
      await this.demodWriteReg(1, 0x01, 0x10, 1);

      // 4. Disable spectrum inversion and adjacent channel rejection
      await this.demodWriteReg(1, 0x15, 0x00, 1);
      await this.demodWriteReg(1, 0x16, 0x0000, 2);

      // 5. Clear DDC shift and IF frequency registers
      for (let i = 0; i < 6; i++) {
        await this.demodWriteReg(1, 0x16 + i, 0x00, 1);
      }

      // 6. Program default anti-aliasing FIR filter
      await this.setFirCoefficients(DEFAULT_FIR_COEFFS);

      // 7. Enable SDR mode, disable digital AGC
      await this.demodWriteReg(0, 0x19, 0x05, 1);

      // 8. Initialize FSM state-holding registers
      await this.demodWriteReg(1, 0x93, 0xf0, 1);
      await this.demodWriteReg(1, 0x94, 0x0f, 1);

      // 9. Disable AGC loop
      await this.demodWriteReg(1, 0x11, 0x00, 1);
      await this.demodWriteReg(1, 0x04, 0x00, 1);

      // 10. Disable PID filter
      await this.demodWriteReg(0, 0x61, 0x60, 1);

      // 11. Default ADC_I / ADC_Q datapath
      await this.demodWriteReg(0, 0x06, 0x80, 1);

      // 12. Enable Zero-IF mode, DC cancellation, and IQ estimation
      await this.demodWriteReg(1, 0xb1, 0x1b, 1);

      // 13. Disable 4.096 MHz clock output on TP_CK0
      await this.demodWriteReg(0, 0x0d, 0x83, 1);
    });
  }

  private async setFirCoefficients(coeffs: readonly number[]): Promise<void> {
    const packed = packRtl2832uFirCoeffs(coeffs);
    for (let i = 0; i < packed.length; i++) {
      await this.demodWriteReg(1, 0x1c + i, packed[i], 1);
    }
  }

  /** Configures RTL2832U for Low-IF tuners such as R820T / R820T2. */
  async configureLowIfMode(ifFreqHz: number): Promise<void> {
    await this.enqueueControl(async () => {
      // Disable Zero-IF mode
      await this.demodWriteReg(1, 0xb1, 0x1a, 1);
      // Enable only In-phase ADC input
      await this.demodWriteReg(0, 0x08, 0x4d, 1);
      // Enable spectrum inversion (R820T uses high-side LO injection)
      await this.demodWriteReg(1, 0x15, 0x01, 1);
    });
    await this.setIfFreq(ifFreqHz);
  }

  /** Programs the 22-bit signed DDC IF frequency offset register. */
  async setIfFreq(freqHz: number): Promise<void> {
    await this.enqueueControl(async () => {
      const rtlXtal = this.effectiveXtalFreqHz;
      // 22-bit signed two's complement: -round(freq * 2^22 / rtlXtal)
      const raw = -Math.round((freqHz * 4_194_304) / rtlXtal);
      const ifFreq = raw & 0x3fffff;
      await this.demodWriteReg(1, 0x19, (ifFreq >> 16) & 0x3f, 1);
      await this.demodWriteReg(1, 0x1a, (ifFreq >> 8) & 0xff, 1);
      await this.demodWriteReg(1, 0x1b, ifFreq & 0xff, 1);
    });
  }

  /** Sets the baseband sample rate (225 kSPS – 3.2 MSPS). Returns achieved sample rate. */
  async setSampleRate(sampRateHz: number): Promise<number> {
    if (sampRateHz < 225_001 || sampRateHz > 3_200_000 || (sampRateHz > 300_000 && sampRateHz < 900_001)) {
      throw new Error(
        `Unsupported RTL2832U sample rate ${sampRateHz} Hz (valid: 225–300 kHz or 900 kHz–3.2 MHz)`,
      );
    }

    return this.enqueueControl(async () => {
      const rtlXtal = this.effectiveXtalFreqHz;
      let rsampRatio = Math.floor((rtlXtal * 4_194_304) / sampRateHz);
      rsampRatio &= 0x0ffffffc;

      const realRate = Math.round((rtlXtal * 4_194_304) / rsampRatio);

      await this.demodWriteReg(1, 0x9f, (rsampRatio >> 16) & 0xffff, 2);
      await this.demodWriteReg(1, 0xa1, rsampRatio & 0xffff, 2);

      // Reset demodulator to latch new resampling ratio
      await this.demodWriteReg(1, 0x01, 0x14, 1);
      await this.demodWriteReg(1, 0x01, 0x10, 1);

      this.sampleRateHz = realRate;
      await this.applySampleRateOffset();
      return realRate;
    });
  }

  /** Sets crystal frequency correction in parts-per-million (PPM). */
  async setFreqCorrection(ppm: number): Promise<void> {
    this.ppmCorrection = ppm;
    await this.enqueueControl(async () => {
      await this.applySampleRateOffset();
    });
  }

  private async applySampleRateOffset(): Promise<void> {
    const offs = Math.round((-this.ppmCorrection * 16_777_216) / 1_000_000);
    await this.demodWriteReg(1, 0x3e, (offs >> 8) & 0x3f, 1);
    await this.demodWriteReg(1, 0x3f, offs & 0xff, 1);
  }

  /** Enables or disables RTL2832U internal digital AGC. */
  async setAgcMode(enabled: boolean): Promise<void> {
    await this.enqueueControl(async () => {
      await this.demodWriteReg(0, 0x19, enabled ? 0x25 : 0x05, 1);
    });
  }

  /**
   * Configures Direct Sampling mode (RTL-SDR Blog V3 uses mode 2 = Q-branch for HF < 28.8 MHz).
   */
  async setDirectSampling(mode: DirectSamplingMode, lowIfFreqHz: number): Promise<void> {
    this.directSamplingMode = mode;
    await this.enqueueControl(async () => {
      if (mode === 0) {
        // Restore normal R820T Low-IF quadrature path
        await this.demodWriteReg(0, 0x06, 0x80, 1);
        await this.demodWriteReg(1, 0xb1, 0x1a, 1);
        await this.demodWriteReg(0, 0x08, 0x4d, 1);
        await this.demodWriteReg(1, 0x15, 0x01, 1);
      } else {
        // Direct sampling: bypass tuner, feed I-ADC (mode 1) or Q-ADC (mode 2)
        await this.demodWriteReg(1, 0xb1, 0x1b, 1);
        await this.demodWriteReg(1, 0x15, 0x00, 1);
        await this.demodWriteReg(0, 0x08, 0xcd, 1);
        // Swap I/Q input mux when using Q-branch (mode 2)
        await this.demodWriteReg(0, 0x06, mode === 2 ? 0x90 : 0x80, 1);
      }
    });
    if (mode === 0) {
      await this.setIfFreq(lowIfFreqHz);
    }
  }

  /**
   * Controls the 4.5 V Bias-T power injector on RTL-SDR Blog V3 (GPIO 0).
   */
  async setBiasTee(enabled: boolean): Promise<void> {
    await this.enqueueControl(async () => {
      const gpioBit = 1 << 0;
      // Set GPIO 0 as output (clear in GPD, set in GPOE)
      let r = await this.readReg(Block.SYS, SysReg.GPD, 1);
      await this.writeReg(Block.SYS, SysReg.GPD, r & ~gpioBit, 1);
      r = await this.readReg(Block.SYS, SysReg.GPOE, 1);
      await this.writeReg(Block.SYS, SysReg.GPOE, r | gpioBit, 1);

      // Drive GPIO 0 high/low
      r = await this.readReg(Block.SYS, SysReg.GPO, 1);
      const next = enabled ? r | gpioBit : r & ~gpioBit;
      await this.writeReg(Block.SYS, SysReg.GPO, next, 1);
    });
  }

  /** Resets the USB EPA FIFO buffer before starting bulk streaming. */
  async resetBuffer(): Promise<void> {
    await this.enqueueControl(async () => {
      await this.writeReg(Block.USB, UsbReg.EPA_CTL, 0x1002, 2);
      await this.writeReg(Block.USB, UsbReg.EPA_CTL, 0x0000, 2);
    });
  }

  /** Reads a single chunk of interleaved uint8 I/Q samples from bulk IN endpoint 0x81. */
  async readSamples(byteLength: number): Promise<Uint8Array> {
    const result = await this.device.transferIn(BULK_ENDPOINT_NUMBER, byteLength);
    if (result.status === 'stall') {
      await this.device.clearHalt('in', BULK_ENDPOINT_NUMBER);
      return new Uint8Array(0);
    }
    if (result.status !== 'ok' || !result.data) {
      throw new Error(`RTL2832U bulk transferIn failed: status=${result.status}`);
    }
    return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.enqueueControl(async () => {
        await this.writeReg(Block.SYS, SysReg.DEMOD_CTL, 0x20, 1);
      });
    } catch {
      // Ignore disconnect errors during teardown
    }
    try {
      await this.device.releaseInterface(0);
    } catch {
      // Ignore if already released
    }
    try {
      await this.device.close();
    } catch {
      // Ignore if already closed
    }
  }
}
