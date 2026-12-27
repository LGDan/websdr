import type { DeviceInfo, DirectSamplingMode } from '../types/sdr';

export type IqChunkCallback = (rawU8Iq: Uint8Array) => void;

/**
 * Unified abstraction over any I/Q sample provider:
 *  - WebUsbRtlSdrSource (physical RTL2832U + R820T2 dongle via WebUSB)
 *  - SyntheticIqSource (built-in test signal generator for offline development)
 *  - Future: IqFileSource, RtlTcpWebSocketSource, etc.
 */
export interface IQSource {
  readonly info: DeviceInfo;
  readonly isStreaming: boolean;

  setCenterFrequency(freqHz: number): Promise<number>;
  setSampleRate(sampleRateHz: number): Promise<number>;
  setGain(gainTenthsDb: number): Promise<number>;
  setAutoGain(enabled: boolean): Promise<void>;
  setPpmCorrection(ppm: number): Promise<void>;
  setDirectSampling(mode: DirectSamplingMode): Promise<void>;
  setBiasTee(enabled: boolean): Promise<void>;
  setTunerBandwidth?(bandwidthHz: number): Promise<number>;

  startStreaming(onChunk: IqChunkCallback, onError?: (err: Error) => void): Promise<void>;
  stopStreaming(): Promise<void>;
  close(): Promise<void>;
}
