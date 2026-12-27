import type { DemodulationMode, DemodulatorMetadata } from '../../types/sdr';
import { AmDemodulator } from './am';
import { NfmDemodulator } from './nfm';
import { SsbDemodulator } from './ssb';
import type { Demodulator } from './types';
import { WfmDemodulator } from './wfm';

type DemodulatorFactory = () => Demodulator;

/**
 * Central registry for modular demodulation plugins.
 * Registering a new mode here automatically exposes its metadata to the UI and DSP pipeline.
 */
export class DemodulatorRegistry {
  private readonly factories = new Map<DemodulationMode, DemodulatorFactory>();
  private readonly metadataCache = new Map<DemodulationMode, DemodulatorMetadata>();

  constructor() {
    this.register('WFM', () => new WfmDemodulator());
    this.register('NFM', () => new NfmDemodulator());
    this.register('AM', () => new AmDemodulator());
    this.register('USB', () => new SsbDemodulator('USB'));
    this.register('LSB', () => new SsbDemodulator('LSB'));
  }

  register(mode: DemodulationMode, factory: DemodulatorFactory): void {
    this.factories.set(mode, factory);
    const probe = factory();
    this.metadataCache.set(mode, probe.meta);
  }

  create(mode: DemodulationMode): Demodulator {
    const factory = this.factories.get(mode);
    if (!factory) {
      throw new Error(`No demodulator registered for mode "${mode}"`);
    }
    return factory();
  }

  getMetadata(mode: DemodulationMode): DemodulatorMetadata {
    const meta = this.metadataCache.get(mode);
    if (!meta) {
      throw new Error(`No demodulator metadata registered for mode "${mode}"`);
    }
    return meta;
  }

  listModes(): DemodulatorMetadata[] {
    return Array.from(this.metadataCache.values());
  }
}

export const defaultDemodulatorRegistry = new DemodulatorRegistry();
