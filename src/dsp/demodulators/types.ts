import type { DemodulatorMetadata } from '../../types/sdr';

/**
 * Modular contract for all baseband audio demodulators.
 *
 * Each demodulator receives decimated, channel-filtered complex baseband I/Q
 * centered at 0 Hz (or sideband-shifted for LSB/USB) and writes mono PCM
 * audio samples in [-1, +1] to `audioOut`.
 */
export interface Demodulator {
  readonly meta: DemodulatorMetadata;

  /**
   * Preferred intermediate complex baseband sample rate fed into `process()`.
   * For narrow modes (AM/NFM/SSB) this matches audio output (e.g., 48 kHz);
   * for wideband modes (WFM) this is wider (e.g., 240 kHz) so the discriminator
   * has full ±75 kHz deviation headroom before internal audio decimation.
   */
  getPreferredInputRateHz(audioSampleRateHz: number): number;

  /**
   * Reconfigures internal filter state whenever sample rate or bandwidth changes.
   */
  configure(inputSampleRateHz: number, bandwidthHz: number, audioSampleRateHz: number): void;

  /** Clears internal delay lines / phase state. */
  reset(): void;

  /**
   * Demodulates `numComplexSamples` interleaved baseband I/Q samples into `audioOut`.
   * Returns the number of audio samples written.
   */
  process(basebandIq: Float32Array, numComplexSamples: number, audioOut: Float32Array): number;
}
