import type { ColormapName } from '../../types/sdr';

type RgbStop = readonly [number, number, number, number]; // [pos 0..1, r, g, b]

const COLORMAP_STOPS: Record<ColormapName, readonly RgbStop[]> = {
  classic: [
    [0.0, 4, 8, 22],
    [0.2, 8, 26, 84],
    [0.45, 0, 118, 182],
    [0.68, 38, 208, 168],
    [0.85, 250, 212, 54],
    [0.95, 255, 92, 34],
    [1.0, 255, 250, 240],
  ],
  viridis: [
    [0.0, 68, 1, 84],
    [0.25, 59, 82, 139],
    [0.5, 33, 145, 140],
    [0.75, 94, 201, 98],
    [1.0, 253, 231, 37],
  ],
  magma: [
    [0.0, 0, 0, 4],
    [0.25, 81, 18, 124],
    [0.5, 183, 55, 121],
    [0.75, 251, 136, 97],
    [1.0, 252, 253, 191],
  ],
  turbo: [
    [0.0, 48, 18, 59],
    [0.2, 65, 69, 171],
    [0.4, 42, 185, 238],
    [0.6, 123, 240, 108],
    [0.8, 250, 178, 42],
    [1.0, 180, 24, 24],
  ],
  grayscale: [
    [0.0, 8, 10, 14],
    [0.5, 128, 134, 144],
    [1.0, 248, 250, 255],
  ],
};

const lutCache = new Map<ColormapName, Uint8Array>();

/**
 * Generates a 256 x 4 RGBA8 lookup table for GPU colormap shaders or Canvas 2D fallback.
 */
export function getColormapLut(name: ColormapName): Uint8Array {
  const cached = lutCache.get(name);
  if (cached) return cached;

  const stops = COLORMAP_STOPS[name] ?? COLORMAP_STOPS.classic;
  const lut = new Uint8Array(256 * 4);

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = Math.max(1e-6, s1[0] - s0[0]);
    const f = Math.max(0, Math.min(1, (t - s0[0]) / span));
    lut[i * 4] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    lut[i * 4 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    lut[i * 4 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
    lut[i * 4 + 3] = 255;
  }

  lutCache.set(name, lut);
  return lut;
}
