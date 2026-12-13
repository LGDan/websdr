/**
 * Modular interface for RF tuner chips attached to the RTL2832U I2C bus.
 * Allows plugging in R820T/R820T2 (Blog V3), R828D (Blog V4), E4000, etc.
 */
export interface TunerDriver {
  readonly name: string;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly gainsTenthsDb: readonly number[];
  readonly ifFreqHz: number;

  init(): Promise<void>;
  setFrequency(freqHz: number): Promise<number>;
  setGain(gainTenthsDb: number): Promise<number>;
  setAutoGain(enabled: boolean): Promise<void>;
  setBandwidth(bandwidthHz: number, sampleRateHz: number): Promise<number>;
  standby(): Promise<void>;
}
