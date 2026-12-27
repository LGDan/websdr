export type LabelColor = 'cyan' | 'emerald' | 'amber' | 'violet' | 'rose' | 'slate';

export type LabelCategory = 'voice' | 'digital' | 'broadcast' | 'utility' | 'rfi' | 'other';

export interface FrequencyLabel {
  id: string;
  /** Short label displayed directly on the FFT spectrum pill. */
  name: string;
  /** Center frequency in Hz. */
  freqHz: number;
  /** Optional signal bandwidth in Hz (draws a soft shaded band on the FFT when > 0). */
  bandwidthHz?: number;
  /** Optional descriptive notes shown on FFT hover and in the Labels manager. */
  notes: string;
  category: LabelCategory;
  color: LabelColor;
  /** Whether this label is currently drawn on the FFT & waterfall. */
  visible: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LabelsExportBundle {
  schema: 'websdr-labels';
  version: 1;
  exportedAtIso: string;
  labels: FrequencyLabel[];
}

export interface LabelColorPalette {
  id: LabelColor;
  label: string;
  swatch: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  line: string;
  lineHighlight: string;
  bandFill: string;
  wfLine: string;
}

export const LABEL_COLOR_PALETTES: Record<LabelColor, LabelColorPalette> = {
  cyan: {
    id: 'cyan',
    label: 'Cyan',
    swatch: '#38bdf8',
    pillBg: 'rgba(12, 74, 110, 0.90)',
    pillBorder: 'rgba(56, 189, 248, 0.80)',
    pillText: '#e0f2fe',
    line: 'rgba(56, 189, 248, 0.65)',
    lineHighlight: '#7dd3fc',
    bandFill: 'rgba(56, 189, 248, 0.11)',
    wfLine: 'rgba(56, 189, 248, 0.36)',
  },
  emerald: {
    id: 'emerald',
    label: 'Green',
    swatch: '#34d399',
    pillBg: 'rgba(6, 78, 59, 0.90)',
    pillBorder: 'rgba(52, 211, 153, 0.80)',
    pillText: '#d1fae5',
    line: 'rgba(52, 211, 153, 0.65)',
    lineHighlight: '#6ee7b7',
    bandFill: 'rgba(52, 211, 153, 0.11)',
    wfLine: 'rgba(52, 211, 153, 0.36)',
  },
  violet: {
    id: 'violet',
    label: 'Violet',
    swatch: '#a78bfa',
    pillBg: 'rgba(76, 29, 149, 0.90)',
    pillBorder: 'rgba(167, 139, 250, 0.82)',
    pillText: '#ede9fe',
    line: 'rgba(167, 139, 250, 0.68)',
    lineHighlight: '#c4b5fd',
    bandFill: 'rgba(167, 139, 250, 0.12)',
    wfLine: 'rgba(167, 139, 250, 0.38)',
  },
  amber: {
    id: 'amber',
    label: 'Amber',
    swatch: '#fbbf24',
    pillBg: 'rgba(120, 53, 15, 0.90)',
    pillBorder: 'rgba(251, 191, 36, 0.80)',
    pillText: '#fef3c7',
    line: 'rgba(251, 191, 36, 0.65)',
    lineHighlight: '#fde68a',
    bandFill: 'rgba(251, 191, 36, 0.11)',
    wfLine: 'rgba(251, 191, 36, 0.36)',
  },
  rose: {
    id: 'rose',
    label: 'Rose',
    swatch: '#fb7185',
    pillBg: 'rgba(136, 19, 55, 0.90)',
    pillBorder: 'rgba(251, 113, 133, 0.82)',
    pillText: '#ffe4e6',
    line: 'rgba(251, 113, 133, 0.68)',
    lineHighlight: '#fda4af',
    bandFill: 'rgba(251, 113, 133, 0.12)',
    wfLine: 'rgba(251, 113, 133, 0.38)',
  },
  slate: {
    id: 'slate',
    label: 'Slate',
    swatch: '#94a3b8',
    pillBg: 'rgba(30, 41, 59, 0.92)',
    pillBorder: 'rgba(148, 163, 184, 0.72)',
    pillText: '#e2e8f0',
    line: 'rgba(148, 163, 184, 0.58)',
    lineHighlight: '#cbd5e1',
    bandFill: 'rgba(148, 163, 184, 0.10)',
    wfLine: 'rgba(148, 163, 184, 0.30)',
  },
};

export const LABEL_COLOR_LIST: readonly LabelColorPalette[] = [
  LABEL_COLOR_PALETTES.cyan,
  LABEL_COLOR_PALETTES.emerald,
  LABEL_COLOR_PALETTES.violet,
  LABEL_COLOR_PALETTES.amber,
  LABEL_COLOR_PALETTES.rose,
  LABEL_COLOR_PALETTES.slate,
];

export const LABEL_CATEGORIES: readonly {
  id: LabelCategory;
  label: string;
  defaultColor: LabelColor;
}[] = [
  { id: 'voice', label: 'Voice', defaultColor: 'emerald' },
  { id: 'digital', label: 'Digital', defaultColor: 'violet' },
  { id: 'broadcast', label: 'Broadcast', defaultColor: 'cyan' },
  { id: 'utility', label: 'Utility', defaultColor: 'amber' },
  { id: 'rfi', label: 'Noise / RFI', defaultColor: 'rose' },
  { id: 'other', label: 'Other', defaultColor: 'slate' },
];

export const LABELS_STORAGE_KEY = 'websdr.labels.v1';

const VALID_COLORS = new Set<LabelColor>(['cyan', 'emerald', 'amber', 'violet', 'rose', 'slate']);
const VALID_CATEGORIES = new Set<LabelCategory>([
  'voice',
  'digital',
  'broadcast',
  'utility',
  'rfi',
  'other',
]);

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function makeLabelId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatDefaultLabelName(freqHz: number): string {
  const mhz = freqHz / 1_000_000;
  return Math.abs(freqHz % 1_000) < 50 ? `${mhz.toFixed(3)} MHz` : `${mhz.toFixed(4)} MHz`;
}

export function getCategoryMeta(category: LabelCategory): {
  id: LabelCategory;
  label: string;
  defaultColor: LabelColor;
} {
  return LABEL_CATEGORIES.find((c) => c.id === category) ?? LABEL_CATEGORIES[LABEL_CATEGORIES.length - 1];
}

export function createFrequencyLabel(input: {
  id?: string;
  name?: string;
  freqHz: number;
  bandwidthHz?: number;
  notes?: string;
  category?: LabelCategory;
  color?: LabelColor;
  visible?: boolean;
  createdAtMs?: number;
}): FrequencyLabel {
  const now = Date.now();
  const freqHz = Math.round(clamp(input.freqHz, 100_000, 2_200_000_000, 100_000_000));
  const category: LabelCategory =
    input.category && VALID_CATEGORIES.has(input.category) ? input.category : 'other';
  const defaultColor = getCategoryMeta(category).defaultColor;
  const color: LabelColor =
    input.color && VALID_COLORS.has(input.color) ? input.color : defaultColor;
  const trimmedName = input.name?.trim();
  const bw =
    typeof input.bandwidthHz === 'number' && Number.isFinite(input.bandwidthHz) && input.bandwidthHz > 0
      ? Math.round(clamp(input.bandwidthHz, 500, 10_000_000, 0))
      : undefined;

  return {
    id: input.id && input.id.trim() ? input.id.trim() : makeLabelId(),
    name: trimmedName && trimmedName.length > 0 ? trimmedName.slice(0, 64) : formatDefaultLabelName(freqHz),
    freqHz,
    ...(bw ? { bandwidthHz: bw } : {}),
    notes: (input.notes ?? '').trim().slice(0, 240),
    category,
    color,
    visible: input.visible !== false,
    createdAtMs: input.createdAtMs ?? now,
    updatedAtMs: now,
  };
}

export function sanitizeFrequencyLabel(raw: unknown): FrequencyLabel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.freqHz !== 'number' || !Number.isFinite(obj.freqHz)) return null;

  const freqHz = Math.round(clamp(obj.freqHz, 100_000, 2_200_000_000, 100_000_000));
  const category: LabelCategory = VALID_CATEGORIES.has(obj.category as LabelCategory)
    ? (obj.category as LabelCategory)
    : 'other';
  const color: LabelColor = VALID_COLORS.has(obj.color as LabelColor)
    ? (obj.color as LabelColor)
    : getCategoryMeta(category).defaultColor;
  const rawBw =
    typeof obj.bandwidthHz === 'number' && Number.isFinite(obj.bandwidthHz) && obj.bandwidthHz > 0
      ? Math.round(clamp(obj.bandwidthHz, 500, 10_000_000, 0))
      : undefined;
  const now = Date.now();
  const name =
    typeof obj.name === 'string' && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 64)
      : formatDefaultLabelName(freqHz);
  const notes = typeof obj.notes === 'string' ? obj.notes.trim().slice(0, 240) : '';

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : makeLabelId(),
    name,
    freqHz,
    ...(rawBw ? { bandwidthHz: rawBw } : {}),
    notes,
    category,
    color,
    visible: obj.visible !== false,
    createdAtMs:
      typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs)
        ? obj.createdAtMs
        : now,
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
        ? obj.updatedAtMs
        : now,
  };
}

export function loadLabelsFromStorage(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): FrequencyLabel[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LABELS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as Record<string, unknown>).labels)
        ? ((parsed as Record<string, unknown>).labels as unknown[])
        : [];
    return list
      .map(sanitizeFrequencyLabel)
      .filter((item): item is FrequencyLabel => item !== null)
      .sort((a, b) => a.freqHz - b.freqHz);
  } catch {
    return [];
  }
}

export function saveLabelsToStorage(
  labels: readonly FrequencyLabel[],
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(LABELS_STORAGE_KEY, JSON.stringify(labels));
  } catch {
    // Ignore storage quota errors
  }
}

export function exportLabelsJson(labels: readonly FrequencyLabel[]): string {
  const bundle: LabelsExportBundle = {
    schema: 'websdr-labels',
    version: 1,
    exportedAtIso: new Date().toISOString(),
    labels: [...labels].sort((a, b) => a.freqHz - b.freqHz),
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseImportedLabelsJson(jsonText: string): {
  labels: FrequencyLabel[];
  skipped: number;
} {
  const parsed: unknown = JSON.parse(jsonText);
  let candidates: unknown[];

  if (Array.isArray(parsed)) {
    candidates = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).labels)
  ) {
    candidates = (parsed as Record<string, unknown>).labels as unknown[];
  } else if (parsed && typeof parsed === 'object') {
    candidates = [parsed];
  } else {
    throw new Error('JSON file does not contain any frequency labels.');
  }

  const labels: FrequencyLabel[] = [];
  let skipped = 0;
  for (const item of candidates) {
    const clean = sanitizeFrequencyLabel(item);
    if (clean) labels.push(clean);
    else skipped++;
  }

  if (labels.length === 0) {
    throw new Error('No valid frequency labels found in the selected file.');
  }

  return { labels, skipped };
}

export function mergeImportedLabels(
  existing: readonly FrequencyLabel[],
  incoming: readonly FrequencyLabel[],
): { merged: FrequencyLabel[]; addedCount: number; updatedCount: number } {
  const byId = new Map<string, FrequencyLabel>();
  for (const item of existing) {
    byId.set(item.id, item);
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
    merged: Array.from(byId.values()).sort((a, b) => a.freqHz - b.freqHz),
    addedCount,
    updatedCount,
  };
}

/**
 * Finds the closest visible label to `freqHz` for spectrum hover readouts.
 * Matches if `freqHz` lies inside the label's optional bandwidth span OR within `toleranceHz`.
 */
export function findNearestVisibleLabel(
  labels: readonly FrequencyLabel[],
  freqHz: number,
  toleranceHz: number,
): FrequencyLabel | null {
  let best: FrequencyLabel | null = null;
  let bestDist = Infinity;

  for (const lbl of labels) {
    if (!lbl.visible) continue;
    const dist = Math.abs(freqHz - lbl.freqHz);
    const halfBw = lbl.bandwidthHz ? lbl.bandwidthHz * 0.5 : 0;
    const hitRadius = Math.max(toleranceHz, halfBw);
    if (dist <= hitRadius && dist < bestDist) {
      bestDist = dist;
      best = lbl;
    }
  }

  return best;
}
