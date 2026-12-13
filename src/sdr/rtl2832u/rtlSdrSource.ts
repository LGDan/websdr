import type { DeviceInfo, DirectSamplingMode } from '../../types/sdr';
import type { IQSource, IqChunkCallback } from '../iqSource';
import {
  R820T_I2C_ADDR,
  R828D_I2C_ADDR,
  R82XX_CHECK_ADDR,
  R82XX_CHECK_VAL,
  RTLSDR_USB_FILTERS,
} from './constants';
import { R820tTuner } from './r820t';
import { Rtl2832uDevice } from './rtl2832u';
import type { TunerDriver } from './tuner';

const DEFAULT_BULK_CHUNK_BYTES = 32_768; // 16,384 complex IQ samples per transfer
const IN_FLIGHT_USB_READS = 3;

/**
 * WebUSB-backed IQSource for RTL2832U + R820T/R820T2 dongles (e.g., RTL-SDR Blog V3).
 */
export class WebUsbRtlSdrSource implements IQSource {
  readonly info: DeviceInfo;

  private readonly rtl: Rtl2832uDevice;
  private readonly tuner: TunerDriver;
  private _isStreaming = false;
  private stopRequested = false;
  private streamLoopPromise: Promise<void> | null = null;
  private centerFreqHz = 100_000_000;

  private constructor(rtl: Rtl2832uDevice, tuner: TunerDriver, info: DeviceInfo) {
    this.rtl = rtl;
    this.tuner = tuner;
    this.info = info;
  }

  get isStreaming(): boolean {
    return this._isStreaming;
  }

  static isWebUsbSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator && Boolean(navigator.usb);
  }

  /**
   * Prompts the user via the browser's WebUSB picker, opens the dongle, probes the tuner,
   * and initializes the RTL2832U baseband + R820T2 RF front-end.
   */
  static async requestAndConnect(): Promise<WebUsbRtlSdrSource> {
    if (!WebUsbRtlSdrSource.isWebUsbSupported()) {
      throw new Error(
        'WebUSB is not available in this browser. Use Chrome, Edge, Brave, or Arc on https:// or localhost.',
      );
    }

    const usbDevice = await navigator.usb.requestDevice({ filters: RTLSDR_USB_FILTERS });
    return WebUsbRtlSdrSource.openDevice(usbDevice);
  }

  /** Connects to an already-authorized USBDevice (e.g., from navigator.usb.getDevices()). */
  static async openDevice(usbDevice: USBDevice): Promise<WebUsbRtlSdrSource> {
    const rtl = new Rtl2832uDevice(usbDevice);
    await rtl.open();
    await rtl.initBaseband();

    // Probe supported tuners over I2C repeater
    const tuner = await WebUsbRtlSdrSource.probeTuner(rtl);
    await rtl.configureLowIfMode(tuner.ifFreqHz);
    await tuner.init();
    await rtl.setSampleRate(2_048_000);
    await rtl.resetBuffer();

    const info: DeviceInfo = {
      source: 'webusb',
      name: usbDevice.productName || 'RTL2832U SDR',
      manufacturer: usbDevice.manufacturerName || 'Realtek',
      serialNumber: usbDevice.serialNumber || undefined,
      tunerName: tuner.name,
      gainsTenthsDb: tuner.gainsTenthsDb,
      minFreqHz: tuner.minFreqHz,
      maxFreqHz: tuner.maxFreqHz,
      supportsDirectSampling: true,
      supportsBiasTee: true,
    };

    return new WebUsbRtlSdrSource(rtl, tuner, info);
  }

  private static async probeTuner(rtl: Rtl2832uDevice): Promise<TunerDriver> {
    const r820tId = await rtl.withI2cRepeater(async () => {
      try {
        return await rtl.i2cReadReg(R820T_I2C_ADDR, R82XX_CHECK_ADDR);
      } catch {
        return -1;
      }
    });
    if (r820tId === R82XX_CHECK_VAL) {
      return new R820tTuner(rtl, R820T_I2C_ADDR);
    }

    const r828dId = await rtl.withI2cRepeater(async () => {
      try {
        return await rtl.i2cReadReg(R828D_I2C_ADDR, R82XX_CHECK_ADDR);
      } catch {
        return -1;
      }
    });
    if (r828dId === R82XX_CHECK_VAL) {
      // Fallback: R828D shares much of R820T register map for VHF/UHF; dedicated V4 HF upconverter can be added next
      return new R820tTuner(rtl, R828D_I2C_ADDR);
    }

    throw new Error(
      `Unsupported or undetected tuner chip (R820T probe=0x${Math.max(0, r820tId).toString(16)}). Currently supported: R820T/R820T2.`,
    );
  }

  async setCenterFrequency(freqHz: number): Promise<number> {
    this.centerFreqHz = freqHz;
    if (this.rtl.currentDirectSampling !== 0) {
      // In direct sampling mode (HF), the RTL2832U DDC tunes directly
      await this.rtl.setIfFreq(freqHz);
      return freqHz;
    }
    return this.tuner.setFrequency(freqHz);
  }

  async setSampleRate(sampleRateHz: number): Promise<number> {
    const actualRate = await this.rtl.setSampleRate(sampleRateHz);
    if (this.rtl.currentDirectSampling === 0) {
      await this.tuner.setBandwidth(0, actualRate);
    }
    return actualRate;
  }

  async setGain(gainTenthsDb: number): Promise<number> {
    return this.tuner.setGain(gainTenthsDb);
  }

  async setAutoGain(enabled: boolean): Promise<void> {
    await this.tuner.setAutoGain(enabled);
    await this.rtl.setAgcMode(enabled);
  }

  async setPpmCorrection(ppm: number): Promise<void> {
    await this.rtl.setFreqCorrection(ppm);
    if (this.rtl.currentDirectSampling === 0) {
      await this.tuner.setFrequency(this.centerFreqHz);
    }
  }

  async setDirectSampling(mode: DirectSamplingMode): Promise<void> {
    await this.rtl.setDirectSampling(mode, this.tuner.ifFreqHz);
    await this.setCenterFrequency(this.centerFreqHz);
  }

  async setBiasTee(enabled: boolean): Promise<void> {
    await this.rtl.setBiasTee(enabled);
  }

  async setTunerBandwidth(bandwidthHz: number): Promise<number> {
    return this.tuner.setBandwidth(bandwidthHz, this.rtl.currentSampleRateHz);
  }

  async startStreaming(onChunk: IqChunkCallback, onError?: (err: Error) => void): Promise<void> {
    if (this._isStreaming) return;
    this._isStreaming = true;
    this.stopRequested = false;

    await this.rtl.resetBuffer();

    // Pre-queue multiple USB bulk IN transfers, then drain strictly in FIFO order
    // so phase-sensitive demodulators (WFM/NFM/SSB) never receive out-of-order IQ chunks.
    const queue: Promise<Uint8Array>[] = [];
    for (let i = 0; i < IN_FLIGHT_USB_READS; i++) {
      queue.push(this.rtl.readSamples(DEFAULT_BULK_CHUNK_BYTES));
    }

    this.streamLoopPromise = (async () => {
      try {
        while (!this.stopRequested) {
          const nextPromise = queue.shift();
          if (!nextPromise) break;
          const chunk = await nextPromise;
          if (this.stopRequested) break;
          queue.push(this.rtl.readSamples(DEFAULT_BULK_CHUNK_BYTES));
          if (chunk.byteLength > 0) {
            onChunk(chunk);
          }
        }
      } catch (err) {
        if (!this.stopRequested) {
          this.stopRequested = true;
          this._isStreaming = false;
          onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        await Promise.allSettled(queue);
      }
    })();
  }

  async stopStreaming(): Promise<void> {
    this.stopRequested = true;
    this._isStreaming = false;
    if (this.streamLoopPromise) {
      await this.streamLoopPromise.catch(() => undefined);
      this.streamLoopPromise = null;
    }
  }

  async close(): Promise<void> {
    await this.stopStreaming();
    try {
      await this.tuner.standby();
    } catch {
      // Ignore disconnect errors on standby
    }
    await this.rtl.close();
  }
}
