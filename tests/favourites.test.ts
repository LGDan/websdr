import { describe, expect, it } from 'vitest';
import {
  buildFavouriteFromState,
  exportFavouritesJson,
  FAVOURITES_STORAGE_KEY,
  formatDefaultFavouriteName,
  loadFavouritesFromStorage,
  mergeImportedFavourites,
  parseImportedFavouritesJson,
  saveFavouritesToStorage,
} from '../src/sdr/favouritesStore';
import type { MonitorChannel, MonitorConfig, RadioConfig } from '../src/types/sdr';

function makeRadio(overrides: Partial<RadioConfig> = {}): RadioConfig {
  return {
    centerFreqHz: 118_500_000,
    vfoOffsetHz: 25_000,
    sampleRateHz: 2_048_000,
    gainTenthsDb: 280,
    autoGain: false,
    ppmCorrection: 0,
    directSampling: 0,
    biasTee: false,
    dcRemoval: true,
    mode: 'AM',
    bandwidthHz: 10_000,
    demodPlaying: true,
    squelchEnabled: true,
    squelchDb: -72,
    audioAgc: 'fast',
    clarityBypass: false,
    noiseBlankerEnabled: true,
    noiseBlankerThreshold: 9,
    autoNotchEnabled: true,
    voiceEqEnabled: true,
    voiceEqPresenceDb: 5.5,
    denoiseEngine: 'mmse',
    denoiseStrength: 0.7,
    denoiseMix: 0.9,
    volume: 0.7,
    muted: false,
    ...overrides,
  };
}

const SAMPLE_CHANNELS: MonitorChannel[] = [
  {
    id: 'ch-1',
    label: 'Tower',
    freqHz: 118_525_000,
    mode: 'AM',
    bandwidthHz: 10_000,
    enabled: true,
  },
  {
    id: 'ch-2',
    label: 'Approach',
    freqHz: 119_725_000,
    mode: 'AM',
    bandwidthHz: 10_000,
    enabled: true,
  },
];

const SAMPLE_MONITOR_CONFIG: MonitorConfig = {
  enabled: true,
  thresholdDb: -58,
  hangTimeMs: 1500,
  syncModeAndBandwidth: true,
};

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => {
      map.set(key, val);
    },
  };
}

describe('favouritesStore', () => {
  it('captures frequency, mode, bandwidth, squelch, noise filter, and monitor settings', () => {
    const radio = makeRadio();
    const fav = buildFavouriteFromState({
      name: 'Local Airband Scan',
      radio,
      monitorChannels: SAMPLE_CHANNELS,
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: true,
    });

    expect(fav.name).toBe('Local Airband Scan');
    expect(fav.tunedFreqHz).toBe(118_525_000);
    expect(fav.centerFreqHz).toBe(118_500_000);
    expect(fav.vfoOffsetHz).toBe(25_000);
    expect(fav.mode).toBe('AM');
    expect(fav.bandwidthHz).toBe(10_000);
    expect(fav.squelch).toEqual({
      enabled: true,
      thresholdDb: -72,
      audioAgc: 'fast',
    });
    expect(fav.noise).toEqual({
      clarityBypass: false,
      noiseBlankerEnabled: true,
      noiseBlankerThreshold: 9,
      autoNotchEnabled: true,
      voiceEqEnabled: true,
      voiceEqPresenceDb: 5.5,
      denoiseEngine: 'mmse',
      denoiseStrength: 0.7,
      denoiseMix: 0.9,
    });
    expect(fav.monitor?.config).toEqual(SAMPLE_MONITOR_CONFIG);
    expect(fav.monitor?.channels).toEqual(SAMPLE_CHANNELS);
    // Deep-cloned channels
    expect(fav.monitor?.channels[0]).not.toBe(SAMPLE_CHANNELS[0]);
  });

  it('uses default formatted name when blank and omits monitor when includeMonitor is false', () => {
    const radio = makeRadio({ centerFreqHz: 145_500_000, vfoOffsetHz: 0, mode: 'NFM' });
    expect(formatDefaultFavouriteName(radio)).toBe('145.500 MHz NFM');

    const fav = buildFavouriteFromState({
      name: '   ',
      radio,
      monitorChannels: SAMPLE_CHANNELS,
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: false,
    });

    expect(fav.name).toBe('145.500 MHz NFM');
    expect(fav.monitor).toBeNull();
  });

  it('persists and reloads favourites cleanly via storage and handles corrupt JSON safely', () => {
    const storage = createMemoryStorage();
    const fav = buildFavouriteFromState({
      id: 'fav-air-1',
      name: 'Airband Tower',
      radio: makeRadio(),
      monitorChannels: SAMPLE_CHANNELS,
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: true,
    });

    saveFavouritesToStorage([fav], storage);
    const loaded = loadFavouritesFromStorage(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('fav-air-1');
    expect(loaded[0].name).toBe('Airband Tower');
    expect(loaded[0].noise.denoiseEngine).toBe('mmse');
    expect(loaded[0].monitor?.channels).toHaveLength(2);

    storage.setItem(FAVOURITES_STORAGE_KEY, '{broken json');
    expect(loadFavouritesFromStorage(storage)).toEqual([]);
  });

  it('roundtrips shareable JSON export and import, clamping out-of-range fields and skipping invalid entries', () => {
    const fav1 = buildFavouriteFromState({
      id: 'id-1',
      name: 'FM Broadcast',
      radio: makeRadio({
        centerFreqHz: 100_000_000,
        vfoOffsetHz: 0,
        mode: 'WFM',
        bandwidthHz: 200_000,
        denoiseEngine: 'rnnoise',
      }),
      monitorChannels: [],
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: false,
    });
    const fav2 = buildFavouriteFromState({
      id: 'id-2',
      name: 'Airband Monitor',
      radio: makeRadio(),
      monitorChannels: SAMPLE_CHANNELS,
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: true,
    });

    const exported = exportFavouritesJson([fav1, fav2]);
    const parsedBundle = parseImportedFavouritesJson(exported);
    expect(parsedBundle.skipped).toBe(0);
    expect(parsedBundle.presets).toHaveLength(2);
    expect(parsedBundle.presets[0].noise.denoiseEngine).toBe('rnnoise');
    expect(parsedBundle.presets[1].monitor?.channels).toHaveLength(2);

    // Raw array containing one valid entry with out-of-range values and one invalid entry
    const messyJson = JSON.stringify([
      {
        name: 'Clamped Preset',
        centerFreqHz: 433_920_000,
        mode: 'NFM',
        bandwidthHz: 999_999,
        squelch: { enabled: true, thresholdDb: -999, audioAgc: 'invalid' },
        noise: { denoiseEngine: 'mmse', denoiseStrength: 5, voiceEqPresenceDb: 99 },
      },
      { garbage: true },
    ]);
    const messyParsed = parseImportedFavouritesJson(messyJson);
    expect(messyParsed.presets).toHaveLength(1);
    expect(messyParsed.skipped).toBe(1);
    expect(messyParsed.presets[0].bandwidthHz).toBe(300_000);
    expect(messyParsed.presets[0].squelch.thresholdDb).toBe(-120);
    expect(messyParsed.presets[0].squelch.audioAgc).toBe('medium');
    expect(messyParsed.presets[0].noise.denoiseStrength).toBe(1);
    expect(messyParsed.presets[0].noise.voiceEqPresenceDb).toBe(12);
  });

  it('merges imported favourites by ID without duplicating existing entries', () => {
    const a = buildFavouriteFromState({
      id: 'a',
      name: 'Station A',
      radio: makeRadio(),
      monitorChannels: [],
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: false,
    });
    const b = buildFavouriteFromState({
      id: 'b',
      name: 'Station B',
      radio: makeRadio({ centerFreqHz: 145_500_000, vfoOffsetHz: 0, mode: 'NFM' }),
      monitorChannels: [],
      monitorConfig: SAMPLE_MONITOR_CONFIG,
      includeMonitor: false,
    });

    const aRenamed = { ...a, name: 'Station A (Updated)' };
    const { merged, addedCount, updatedCount } = mergeImportedFavourites([a], [aRenamed, b]);

    expect(addedCount).toBe(1);
    expect(updatedCount).toBe(1);
    expect(merged).toHaveLength(2);
    expect(merged.find((f) => f.id === 'a')?.name).toBe('Station A (Updated)');
    expect(merged.find((f) => f.id === 'b')?.name).toBe('Station B');
  });
});
