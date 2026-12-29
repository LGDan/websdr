export interface BuildInfo {
  /** Package semver version (from package.json). */
  appVersion: string;
  /** Deterministic human-readable moniker derived from the source hash (e.g. "cobalt-pulsar"). */
  moniker: string;
  /** First 7 hex characters of the SHA-256 source tree digest. */
  shortHash: string;
  /** Full 64-character SHA-256 digest of the normalized source tree. */
  fullHash: string;
  /** Deterministic hue (0..359) derived from the hash for subtle visual distinction. */
  accentHue: number;
  /** Number of source files included in the hash. */
  fileCount: number;
  /** ISO-8601 build timestamp (UTC). */
  builtAtIso: string;
  /** Vite mode ("development" | "production" | etc.). */
  mode: string;
}

/** 64 short, evocative adjectives for deterministic build monikers. */
export const MONIKER_ADJECTIVES = [
  'amber', 'arctic', 'astral', 'azure', 'binary', 'brass', 'bright', 'carbon',
  'cedar', 'chrome', 'cinder', 'cobalt', 'copper', 'coral', 'cosmic', 'crimson',
  'crystal', 'cyan', 'delta', 'dusk', 'echo', 'ember', 'ferrite', 'frost',
  'gamma', 'gold', 'granite', 'helium', 'indigo', 'ion', 'iron', 'jade',
  'kelvin', 'laser', 'lunar', 'magnet', 'mercury', 'mist', 'neon', 'nickel',
  'nimbus', 'nordic', 'nova', 'ochre', 'omega', 'opal', 'orbital', 'oxide',
  'phantom', 'photon', 'plasma', 'polar', 'prism', 'pulse', 'quartz', 'radiant',
  'ruby', 'sable', 'scarlet', 'silver', 'solar', 'sonic', 'velvet', 'vivid',
] as const;

/** 64 short RF, SDR, and radio-astronomy nouns for deterministic build monikers. */
export const MONIKER_NOUNS = [
  'aerial', 'atlas', 'aurora', 'balun', 'beacon', 'bessel', 'bolide', 'carrier',
  'cascade', 'cavity', 'choke', 'cipher', 'comet', 'compass', 'corona', 'coupler',
  'cursor', 'dipole', 'dish', 'doppler', 'duplex', 'filter', 'flare', 'flux',
  'helix', 'hertz', 'horizon', 'impulse', 'lobe', 'loop', 'maser', 'meteor',
  'mixer', 'modem', 'nebula', 'notch', 'orbit', 'phase', 'pilot', 'probe',
  'pulsar', 'quasar', 'radar', 'radix', 'relay', 'rotor', 'scanner', 'sector',
  'signal', 'simplex', 'soliton', 'spark', 'squelch', 'stator', 'strobe', 'sweep',
  'sync', 'tuner', 'vector', 'vortex', 'wave', 'whip', 'yagi', 'zenith',
] as const;

/**
 * Deterministically maps a hex hash string (e.g. SHA-256 digest) to a
 * human-readable `<adjective>-<noun>` moniker and accent hue.
 */
export function monikerFromHash(hashHex: string): {
  moniker: string;
  shortHash: string;
  accentHue: number;
} {
  const clean = hashHex.replace(/[^0-9a-f]/gi, '').toLowerCase().padEnd(16, '0');
  const a = parseInt(clean.slice(0, 4), 16);
  const b = parseInt(clean.slice(4, 8), 16);
  const c = parseInt(clean.slice(8, 12), 16);
  const adj = MONIKER_ADJECTIVES[a % MONIKER_ADJECTIVES.length];
  const noun = MONIKER_NOUNS[b % MONIKER_NOUNS.length];
  return {
    moniker: `${adj}-${noun}`,
    shortHash: clean.slice(0, 7),
    accentHue: c % 360,
  };
}

export function formatBuildCopyString(info: BuildInfo): string {
  return `WebSDR v${info.appVersion} · ${info.moniker} (${info.shortHash})`;
}

const FALLBACK_BUILD_INFO: BuildInfo = {
  appVersion: '0.1.0',
  moniker: 'local-dev',
  shortHash: '0000000',
  fullHash: '0'.repeat(64),
  accentHue: 205,
  fileCount: 0,
  builtAtIso: '',
  mode: 'development',
};

export function getInitialBuildInfo(): BuildInfo {
  if (typeof __WEBSDR_BUILD_INFO__ !== 'undefined' && __WEBSDR_BUILD_INFO__) {
    return __WEBSDR_BUILD_INFO__;
  }
  return FALLBACK_BUILD_INFO;
}
