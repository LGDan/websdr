import { describe, expect, it } from 'vitest';
import {
  createFrequencyLabel,
  exportLabelsJson,
  findNearestVisibleLabel,
  loadLabelsFromStorage,
  mergeImportedLabels,
  parseImportedLabelsJson,
  sanitizeFrequencyLabel,
  saveLabelsToStorage,
} from '../src/sdr/labelsStore';

describe('Frequency Labels Store', () => {
  it('creates, sanitizes, and defaults color from category cleanly', () => {
    const lbl = createFrequencyLabel({
      name: '  Local DMR Repeater  ',
      freqHz: 446_093_750,
      bandwidthHz: 12_500,
      notes: 'CC1 TS1 security',
      category: 'digital',
    });

    expect(lbl.name).toBe('Local DMR Repeater');
    expect(lbl.freqHz).toBe(446_093_750);
    expect(lbl.bandwidthHz).toBe(12_500);
    expect(lbl.color).toBe('violet');
    expect(lbl.visible).toBe(true);

    // Invalid inputs return null or clamp safely
    expect(sanitizeFrequencyLabel(null)).toBeNull();
    expect(sanitizeFrequencyLabel({ name: 'Missing freq' })).toBeNull();
    const clamped = sanitizeFrequencyLabel({
      freqHz: 145_500_000,
      name: '',
      category: 'unknown-cat',
      color: 'neon-pink',
      bandwidthHz: -100,
    });
    expect(clamped).not.toBeNull();
    expect(clamped!.name).toBe('145.500 MHz');
    expect(clamped!.category).toBe('other');
    expect(clamped!.color).toBe('slate');
    expect(clamped!.bandwidthHz).toBeUndefined();
  });

  it('persists sorted labels to storage and round-trips export/import/merge', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    const a = createFrequencyLabel({ id: 'lbl-2', name: '433 ISM', freqHz: 433_920_000, category: 'digital' });
    const b = createFrequencyLabel({ id: 'lbl-1', name: '2m Calling', freqHz: 145_500_000, category: 'voice' });
    saveLabelsToStorage([a, b], storage);

    const loaded = loadLabelsFromStorage(storage);
    expect(loaded.map((l) => l.id)).toEqual(['lbl-1', 'lbl-2']);

    const json = exportLabelsJson(loaded);
    const parsed = parseImportedLabelsJson(json);
    expect(parsed.skipped).toBe(0);
    expect(parsed.labels.length).toBe(2);

    const updated = { ...parsed.labels[0], name: '2m FM Calling' };
    const extra = createFrequencyLabel({ id: 'lbl-3', name: 'HDMI RFI', freqHz: 148_500_000, category: 'rfi' });
    const { merged, addedCount, updatedCount } = mergeImportedLabels(loaded, [updated, extra]);

    expect(addedCount).toBe(1);
    expect(updatedCount).toBe(1);
    expect(merged.map((l) => l.name)).toEqual(['2m FM Calling', 'HDMI RFI', '433 ISM']);
  });

  it('finds nearest visible label within point tolerance or bandwidth span and skips hidden ones', () => {
    const wide = createFrequencyLabel({
      id: 'wfm',
      name: 'Local FM',
      freqHz: 95_800_000,
      bandwidthHz: 200_000,
      category: 'broadcast',
      visible: true,
    });
    const hidden = createFrequencyLabel({
      id: 'hid',
      name: 'Hidden Carrier',
      freqHz: 95_820_000,
      category: 'rfi',
      visible: false,
    });
    const point = createFrequencyLabel({
      id: 'pt',
      name: 'Beacon',
      freqHz: 96_200_000,
      category: 'utility',
      visible: true,
    });

    const list = [wide, hidden, point];

    // Inside wide's 200 kHz span (±100 kHz) even when point tolerance is tiny (5 kHz)
    expect(findNearestVisibleLabel(list, 95_880_000, 5_000)?.id).toBe('wfm');
    // Hidden label directly under cursor must NOT match
    expect(findNearestVisibleLabel([hidden], 95_820_000, 5_000)).toBeNull();
    // Point label matches within tolerance, misses outside
    expect(findNearestVisibleLabel(list, 96_204_000, 5_000)?.id).toBe('pt');
    expect(findNearestVisibleLabel(list, 96_215_000, 5_000)).toBeNull();
  });
});
