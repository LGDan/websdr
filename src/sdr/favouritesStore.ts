import type {
  AudioAgcSpeed,
  DemodulationMode,
  DenoiseEngine,
  MonitorChannel,
  MonitorConfig,
  RadioConfig,
} from '../types/sdr';

export interface FavouriteNoiseSettings {
  clarityBypass: boolean;
  noiseBlankerEnabled: boolean;
  noiseBlankerThreshold: number;
  autoNotchEnabled: boolean;
  voiceEqEnabled: boolean;
  voiceEqPresenceDb: number;
  denoiseEngine: DenoiseEngine;
  denoiseStrength: number;
  denoiseMix: number;
}

export interface FavouriteSquelchSettings {
  enabled: boolean;
  thresholdDb: number;
  audioAgc: AudioAgcSpeed;
}

export interface FavouriteMonitorSnapshot {
  config: MonitorConfig;
  channels: MonitorChannel[];
}

export interface FavouritePreset {
  id: string;
  name: string;
  createdAtMs: number;
  updatedAtMs: number;
  /** Exact tuned frequency in Hz (`centerFreqHz + vfoOffsetHz`). */
  tunedFreqHz: number;
  centerFreqHz: number;
  vfoOffsetHz: number;
  sampleRateHz: number;
  mode: DemodulationMode;
  bandwidthHz: number;
  squelch: FavouriteSquelchSettings;
  noise: FavouriteNoiseSettings;
  /** Optional saved Auto-Monitor configuration & pinned channels. */
  monitor: FavouriteMonitorSnapshot | null;
}

export interface FavouritesExportBundle {
  schema: 'websdr-favourites';
  version: 1;
  exportedAtIso: string;
  favourites: FavouritePreset[];
}

export const FAVOURITES_STORAGE_KEY = 'websdr.favourites.v1';

const VALID_MODES = new Set<DemodulationMode>(['WFM', 'NFM', 'AM', 'USB', 'LSB']);
const VALID_AGC = new Set<AudioAgcSpeed>(['off', 'fast', 'medium', 'slow']);
const VALID_DENOISE = new Set<DenoiseEngine>(['off', 'mmse', 'rnnoise']);

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function makeFavouriteId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `fav-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatDefaultFavouriteName(radio: RadioConfig): string {
  const tunedMhz = ((radio.centerFreqHz + radio.vfoOffsetHz) / 1_000_000).toFixed(3);
  return `${tunedMhz} MHz ${radio.mode}`;
}

/**
 * Captures a complete favourite preset snapshot from the current radio & monitor state.
 */
export function buildFavouriteFromState(options: {
  name?: string;
  id?: string;
  createdAtMs?: number;
  radio: RadioConfig;
  monitorChannels: readonly MonitorChannel[];
  monitorConfig: MonitorConfig;
  includeMonitor: boolean;
}): FavouritePreset {
  const { radio, monitorChannels, monitorConfig, includeMonitor } = options;
  const now = Date.now();
  const trimmedName = options.name?.trim();
  const tunedFreqHz = Math.round(radio.centerFreqHz + radio.vfoOffsetHz);

  return {
    id: options.id ?? makeFavouriteId(),
    name: trimmedName && trimmedName.length > 0 ? trimmedName : formatDefaultFavouriteName(radio),
    createdAtMs: options.createdAtMs ?? now,
    updatedAtMs: now,
    tunedFreqHz,
    centerFreqHz: Math.round(radio.centerFreqHz),
    vfoOffsetHz: Math.round(radio.vfoOffsetHz),
    sampleRateHz: Math.round(radio.sampleRateHz),
    mode: radio.mode,
    bandwidthHz: Math.round(radio.bandwidthHz),
    squelch: {
      enabled: Boolean(radio.squelchEnabled),
      thresholdDb: radio.squelchDb,
      audioAgc: radio.audioAgc,
    },
    noise: {
      clarityBypass: Boolean(radio.clarityBypass),
      noiseBlankerEnabled: Boolean(radio.noiseBlankerEnabled),
      noiseBlankerThreshold: radio.noiseBlankerThreshold,
      autoNotchEnabled: Boolean(radio.autoNotchEnabled),
      voiceEqEnabled: Boolean(radio.voiceEqEnabled),
      voiceEqPresenceDb: radio.voiceEqPresenceDb,
      denoiseEngine: radio.denoiseEngine,
      denoiseStrength: radio.denoiseStrength,
      denoiseMix: radio.denoiseMix,
    },
    monitor: includeMonitor
      ? {
          config: { ...monitorConfig },
          channels: monitorChannels.map((c) => ({ ...c })),
        }
      : null,
  };
}

function sanitizeMonitorChannel(raw: unknown): MonitorChannel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.freqHz !== 'number' || !Number.isFinite(obj.freqHz)) return null;
  const mode = VALID_MODES.has(obj.mode as DemodulationMode)
    ? (obj.mode as DemodulationMode)
    : 'AM';
  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : makeFavouriteId(),
    label:
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 48)
        : `${(obj.freqHz / 1_000_000).toFixed(3)}`,
    freqHz: Math.round(clamp(obj.freqHz, 100_000, 2_200_000_000, 100_000_000)),
    mode,
    bandwidthHz: Math.round(clamp(Number(obj.bandwidthHz), 1_000, 300_000, 12_500)),
    enabled: obj.enabled !== false,
  };
}

/**
 * Validates and sanitizes an unknown JSON object into a safe `FavouritePreset`.
 */
export function sanitizeFavouritePreset(raw: unknown): FavouritePreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const centerFreqHz =
    typeof obj.centerFreqHz === 'number' && Number.isFinite(obj.centerFreqHz)
      ? Math.round(clamp(obj.centerFreqHz, 100_000, 2_200_000_000, 100_000_000))
      : null;
  const tunedFromField =
    typeof obj.tunedFreqHz === 'number' && Number.isFinite(obj.tunedFreqHz)
      ? Math.round(clamp(obj.tunedFreqHz, 100_000, 2_200_000_000, 100_000_000))
      : null;

  if (centerFreqHz === null && tunedFromField === null) return null;

  const sampleRateHz = Math.round(clamp(Number(obj.sampleRateHz), 225_001, 3_200_000, 2_048_000));
  const resolvedCenter = centerFreqHz ?? tunedFromField!;
  const maxOffset = Math.round(sampleRateHz * 0.48);
  const rawOffset =
    typeof obj.vfoOffsetHz === 'number' && Number.isFinite(obj.vfoOffsetHz)
      ? obj.vfoOffsetHz
      : tunedFromField !== null
        ? tunedFromField - resolvedCenter
        : 0;
  const vfoOffsetHz = Math.round(clamp(rawOffset, -maxOffset, maxOffset, 0));
  const tunedFreqHz = tunedFromField ?? resolvedCenter + vfoOffsetHz;

  const mode: DemodulationMode = VALID_MODES.has(obj.mode as DemodulationMode)
    ? (obj.mode as DemodulationMode)
    : 'WFM';
  const bandwidthHz = Math.round(clamp(Number(obj.bandwidthHz), 1_000, 300_000, 12_500));

  const sqRaw = (obj.squelch && typeof obj.squelch === 'object'
    ? obj.squelch
    : {}) as Record<string, unknown>;
  const squelch: FavouriteSquelchSettings = {
    enabled: Boolean(sqRaw.enabled),
    thresholdDb: clamp(Number(sqRaw.thresholdDb), -120, 0, -80),
    audioAgc: VALID_AGC.has(sqRaw.audioAgc as AudioAgcSpeed)
      ? (sqRaw.audioAgc as AudioAgcSpeed)
      : 'medium',
  };

  const nRaw = (obj.noise && typeof obj.noise === 'object'
    ? obj.noise
    : {}) as Record<string, unknown>;
  const noise: FavouriteNoiseSettings = {
    clarityBypass: Boolean(nRaw.clarityBypass),
    noiseBlankerEnabled: Boolean(nRaw.noiseBlankerEnabled),
    noiseBlankerThreshold: clamp(Number(nRaw.noiseBlankerThreshold), 3, 25, 10),
    autoNotchEnabled: Boolean(nRaw.autoNotchEnabled),
    voiceEqEnabled: Boolean(nRaw.voiceEqEnabled),
    voiceEqPresenceDb: clamp(Number(nRaw.voiceEqPresenceDb), 0, 12, 4.5),
    denoiseEngine: VALID_DENOISE.has(nRaw.denoiseEngine as DenoiseEngine)
      ? (nRaw.denoiseEngine as DenoiseEngine)
      : 'off',
    denoiseStrength: clamp(Number(nRaw.denoiseStrength), 0, 1, 0.6),
    denoiseMix: clamp(Number(nRaw.denoiseMix), 0, 1, 0.85),
  };

  let monitor: FavouriteMonitorSnapshot | null = null;
  if (obj.monitor && typeof obj.monitor === 'object') {
    const mRaw = obj.monitor as Record<string, unknown>;
    const cfgRaw = (mRaw.config && typeof mRaw.config === 'object'
      ? mRaw.config
      : {}) as Record<string, unknown>;
    const channels = Array.isArray(mRaw.channels)
      ? mRaw.channels
          .map(sanitizeMonitorChannel)
          .filter((c): c is MonitorChannel => c !== null)
      : [];
    monitor = {
      config: {
        enabled: Boolean(cfgRaw.enabled),
        thresholdDb: clamp(Number(cfgRaw.thresholdDb), -120, 0, -60),
        hangTimeMs: Math.round(clamp(Number(cfgRaw.hangTimeMs), 100, 10_000, 1200)),
        syncModeAndBandwidth: cfgRaw.syncModeAndBandwidth !== false,
      },
      channels,
    };
  }

  const now = Date.now();
  const name =
    typeof obj.name === 'string' && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 80)
      : `${(tunedFreqHz / 1_000_000).toFixed(3)} MHz ${mode}`;

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : makeFavouriteId(),
    name,
    createdAtMs:
      typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs)
        ? obj.createdAtMs
        : now,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
        ? obj.updatedAtMs
        : now,
    tunedFreqHz,
    centerFreqHz: resolvedCenter,
    vfoOffsetHz,
    sampleRateHz,
    mode,
    bandwidthHz,
    squelch,
    noise,
    monitor,
  };
}

export function loadFavouritesFromStorage(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): FavouritePreset[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(FAVOURITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).favourites)
        ? ((parsed as Record<string, unknown>).favourites as unknown[])
        : [];
    return list
      .map(sanitizeFavouritePreset)
      .filter((item): item is FavouritePreset => item !== null);
  } catch {
    return [];
  }
}

export function saveFavouritesToStorage(
  favourites: readonly FavouritePreset[],
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(FAVOURITES_STORAGE_KEY, JSON.stringify(favourites));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Serializes favourites into a shareable versioned JSON file string.
 */
export function exportFavouritesJson(favourites: readonly FavouritePreset[]): string {
  const bundle: FavouritesExportBundle = {
    schema: 'websdr-favourites',
    version: 1,
    exportedAtIso: new Date().toISOString(),
    favourites: [...favourites],
  };
  return JSON.stringify(bundle, null, 2);
}

/**
 * Parses an imported JSON string (supports our `websdr-favourites` bundle, a raw array
 * of favourites, or a single favourite object) and returns validated presets.
 */
export function parseImportedFavouritesJson(jsonText: string): {
  presets: FavouritePreset[];
  skipped: number;
} {
  const parsed: unknown = JSON.parse(jsonText);
  let candidates: unknown[];

  if (Array.isArray(parsed)) {
    candidates = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).favourites)
  ) {
    candidates = (parsed as Record<string, unknown>).favourites as unknown[];
  } else if (parsed && typeof parsed === 'object') {
    candidates = [parsed];
  } else {
    throw new Error('JSON file does not contain any favourite presets.');
  }

  const presets: FavouritePreset[] = [];
  let skipped = 0;
  for (const item of candidates) {
    const clean = sanitizeFavouritePreset(item);
    if (clean) presets.push(clean);
    else skipped++;
  }

  if (presets.length === 0) {
    throw new Error('No valid favourite presets found in the selected file.');
  }

  return { presets, skipped };
}

/**
 * Merges imported presets into an existing list without clobbering IDs
 * (updates matching IDs or appends new ones, ensuring unique IDs).
 */
export function mergeImportedFavourites(
  existing: readonly FavouritePreset[],
  incoming: readonly FavouritePreset[],
): { merged: FavouritePreset[]; addedCount: number; updatedCount: number } {
  const byId = new Map<string, FavouritePreset>();
  for (const f of existing) {
    byId.set(f.id, f);
  }

  let addedCount = 0;
  let updatedCount = 0;
  for (const item of incoming) {
    if (byId.has(item.id)) {
      byId.set(item.id, { ...item, updatedAtMs: Date.now() });
      updatedCount++;
    } else {
      byId.set(item.id, item);
      addedCount++;
    }
  }

  return {
    merged: Array.from(byId.values()),
    addedCount,
    updatedCount,
  };
}
