import { describe, expect, it } from 'vitest';
import {
  formatBuildCopyString,
  MONIKER_ADJECTIVES,
  MONIKER_NOUNS,
  monikerFromHash,
} from '../src/utils/buildStamp';

describe('Build Stamp Moniker', () => {
  it('has 64 unique adjectives and 64 unique non-overlapping nouns', () => {
    const adjSet = new Set<string>(MONIKER_ADJECTIVES);
    const nounSet = new Set<string>(MONIKER_NOUNS);
    expect(adjSet.size).toBe(64);
    expect(nounSet.size).toBe(64);
    for (const a of adjSet) {
      expect(nounSet.has(a)).toBe(false);
    }
  });

  it('deterministically derives identical monikers from identical SHA-256 digests', () => {
    const hashA = '9f2b14a7c3d801e56f42b7c9d1a3e5f80123456789abcdef0123456789abcdef';
    const hashB = '4c108e9a2b7d551100ff88aa33cc66ee0123456789abcdef0123456789abcdef';

    const first = monikerFromHash(hashA);
    const repeat = monikerFromHash(hashA.toUpperCase());
    const different = monikerFromHash(hashB);

    expect(first).toEqual(repeat);
    expect(first.shortHash).toBe('9f2b14a');
    expect(first.moniker).toContain('-');
    expect(first.accentHue).toBeGreaterThanOrEqual(0);
    expect(first.accentHue).toBeLessThan(360);
    expect(different.moniker).not.toBe(first.moniker);
  });

  it('formats a clean copyable version stamp', () => {
    const formatted = formatBuildCopyString({
      appVersion: '0.1.0',
      moniker: 'cobalt-pulsar',
      shortHash: '8f4a2c1',
      fullHash: '8f4a2c1'.padEnd(64, '0'),
      accentHue: 210,
      fileCount: 95,
      builtAtIso: '2026-12-29T13:15:00.000Z',
      mode: 'production',
    });
    expect(formatted).toBe('WebSDR v0.1.0 · cobalt-pulsar (8f4a2c1)');
  });
});
