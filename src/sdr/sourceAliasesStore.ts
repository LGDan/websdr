export type SourceAliasColor = 'cyan' | 'emerald' | 'amber' | 'violet' | 'rose' | 'slate';

export interface SourceAlias {
  id: string;
  /** Raw decoded packet sourceLabel to match (case-insensitive trimmed). */
  sourceKey: string;
  /** Protocol scope ('all' matches any protocol, or e.g. 'pocsag', 'acars', 'dmr'). */
  protocol: string;
  /** Human-readable alias shown in place of the raw source ID. */
  alias: string;
  /** Optional notes (e.g. location, feed description, frequency). */
  notes: string;
  color: SourceAliasColor;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SourceAliasesExportBundle {
  schema: 'websdr-source-aliases';
  version: 1;
  exportedAtIso: string;
  aliases: SourceAlias[];
}

export const SOURCE_ALIAS_COLORS: readonly { id: SourceAliasColor; label: string; swatch: string }[] = [
  { id: 'cyan', label: 'Cyan', swatch: '#38bdf8' },
  { id: 'emerald', label: 'Green', swatch: '#34d399' },
  { id: 'amber', label: 'Amber', swatch: '#fbbf24' },
  { id: 'violet', label: 'Violet', swatch: '#a78bfa' },
  { id: 'rose', label: 'Rose', swatch: '#fb7185' },
  { id: 'slate', label: 'Slate', swatch: '#94a3b8' },
];

export const SOURCE_ALIAS_PROTOCOLS: readonly { id: string; label: string }[] = [
  { id: 'all', label: 'All protocols' },
  { id: 'pocsag', label: 'POCSAG' },
  { id: 'flex', label: 'FLEX' },
  { id: 'acars', label: 'ACARS' },
  { id: 'vdl2', label: 'VDL2' },
  { id: 'adsb', label: 'ADS-B' },
  { id: 'aprs', label: 'APRS' },
  { id: 'dmr', label: 'DMR' },
  { id: 'tetra', label: 'TETRA' },
  { id: 'mpt1327', label: 'MPT-1327' },
  { id: 'ism', label: 'ISM' },
  { id: 'tpms', label: 'TPMS' },
  { id: 'geo', label: 'GEO' },
  { id: 'gsm', label: '2G GSM' },
  { id: 'lte', label: '4G LTE' },
  { id: 'meshtastic', label: 'Meshtastic' },
  { id: 'lorawan', label: 'LoRaWAN' },
  { id: 'lora', label: 'LoRa' },
];

export const SOURCE_ALIASES_STORAGE_KEY = 'websdr.sourceAliases.v1';

const VALID_COLORS = new Set<SourceAliasColor>([
  'cyan',
  'emerald',
  'amber',
  'violet',
  'rose',
  'slate',
]);

function normalizeKey(sourceKey: string): string {
  return sourceKey.trim().toLowerCase();
}

function normalizeProtocol(protocol: unknown): string {
  if (typeof protocol !== 'string') return 'all';
  const trimmed = protocol.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : 'all';
}

function generateAliasId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeSourceAlias(raw: unknown): SourceAlias | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const sourceKey = typeof obj.sourceKey === 'string' ? obj.sourceKey.trim() : '';
  const alias = typeof obj.alias === 'string' ? obj.alias.trim() : '';
  if (!sourceKey || !alias) return null;

  const protocol = normalizeProtocol(obj.protocol);
  const notes = typeof obj.notes === 'string' ? obj.notes.trim().slice(0, 300) : '';
  const color: SourceAliasColor =
    typeof obj.color === 'string' && VALID_COLORS.has(obj.color as SourceAliasColor)
      ? (obj.color as SourceAliasColor)
      : 'cyan';
  const now = Date.now();
  const createdAtMs =
    typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs)
      ? obj.createdAtMs
      : now;
  const updatedAtMs =
    typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
      ? obj.updatedAtMs
      : createdAtMs;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim()
      : generateAliasId();

  return {
    id,
    sourceKey: sourceKey.slice(0, 80),
    protocol,
    alias: alias.slice(0, 80),
    notes,
    color,
    createdAtMs,
    updatedAtMs,
  };
}

export function loadSourceAliases(): SourceAlias[] {
  try {
    const raw = localStorage.getItem(SOURCE_ALIASES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const list: SourceAlias[] = [];
    for (const item of parsed) {
      const clean = sanitizeSourceAlias(item);
      if (clean) list.push(clean);
    }
    return list;
  } catch {
    return [];
  }
}

export function saveSourceAliases(aliases: readonly SourceAlias[]): void {
  try {
    localStorage.setItem(SOURCE_ALIASES_STORAGE_KEY, JSON.stringify(aliases));
  } catch {
    // Ignore storage quota errors
  }
}

export interface SourceAliasDraft {
  id?: string;
  sourceKey: string;
  protocol?: string;
  alias: string;
  notes?: string;
  color?: SourceAliasColor;
}

/**
 * Add a new alias or update an existing alias matching by `id` or `(sourceKey, protocol)`.
 */
export function upsertSourceAlias(
  existing: readonly SourceAlias[],
  draft: SourceAliasDraft,
): SourceAlias[] {
  const sourceKey = draft.sourceKey.trim().slice(0, 80);
  const alias = draft.alias.trim().slice(0, 80);
  if (!sourceKey || !alias) return [...existing];

  const protocol = normalizeProtocol(draft.protocol);
  const notes = (draft.notes ?? '').trim().slice(0, 300);
  const color: SourceAliasColor =
    draft.color && VALID_COLORS.has(draft.color) ? draft.color : 'cyan';
  const now = Date.now();
  const normKey = normalizeKey(sourceKey);

  const matchIdx = existing.findIndex(
    (item) =>
      (draft.id && item.id === draft.id) ||
      (normalizeKey(item.sourceKey) === normKey && item.protocol === protocol),
  );

  if (matchIdx >= 0) {
    const prev = existing[matchIdx];
    const updated: SourceAlias = {
      ...prev,
      sourceKey,
      protocol,
      alias,
      notes,
      color,
      updatedAtMs: now,
    };
    const next = existing.filter(
      (item, idx) =>
        idx === matchIdx ||
        !(normalizeKey(item.sourceKey) === normKey && item.protocol === protocol),
    );
    const updatedIdx = next.findIndex((i) => i.id === prev.id);
    if (updatedIdx >= 0) next[updatedIdx] = updated;
    return next;
  }

  return [
    {
      id: generateAliasId(),
      sourceKey,
      protocol,
      alias,
      notes,
      color,
      createdAtMs: now,
      updatedAtMs: now,
    },
    ...existing,
  ];
}

export function deleteSourceAlias(existing: readonly SourceAlias[], id: string): SourceAlias[] {
  return existing.filter((item) => item.id !== id);
}

/**
 * Fast O(1) lookup table built from the alias list.
 * Protocol-specific entries take precedence over `'all'` entries.
 */
export interface SourceAliasLookup {
  resolve: (sourceLabel: string, protocol: string) => SourceAlias | null;
}

export function buildSourceAliasLookup(aliases: readonly SourceAlias[]): SourceAliasLookup {
  const byProtoAndKey = new Map<string, SourceAlias>();
  const byGlobalKey = new Map<string, SourceAlias>();

  for (const item of aliases) {
    const key = normalizeKey(item.sourceKey);
    if (!key) continue;
    if (item.protocol === 'all') {
      if (!byGlobalKey.has(key)) byGlobalKey.set(key, item);
    } else {
      const composite = `${item.protocol}|${key}`;
      if (!byProtoAndKey.has(composite)) byProtoAndKey.set(composite, item);
    }
  }

  return {
    resolve(sourceLabel: string, protocol: string): SourceAlias | null {
      const key = normalizeKey(sourceLabel);
      if (!key) return null;
      const proto = normalizeProtocol(protocol);
      return byProtoAndKey.get(`${proto}|${key}`) ?? byGlobalKey.get(key) ?? null;
    },
  };
}

export function serializeSourceAliases(aliases: readonly SourceAlias[]): string {
  const bundle: SourceAliasesExportBundle = {
    schema: 'websdr-source-aliases',
    version: 1,
    exportedAtIso: new Date().toISOString(),
    aliases: [...aliases],
  };
  return JSON.stringify(bundle, null, 2);
}

/**
 * Parse imported aliases JSON. Accepts:
 * 1. Standard `{ schema: 'websdr-source-aliases', aliases: [...] }` export bundle
 * 2. Plain array of alias objects `[ { sourceKey, alias, ... } ]`
 * 3. Simple key-value dictionary `{ "RIC 1234567": "Rare Bird Alert UK" }`
 */
export function parseSourceAliasesImport(
  jsonText: string,
): { ok: true; aliases: SourceAlias[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Invalid JSON file' };
  }

  let candidates: unknown[] = [];

  if (Array.isArray(parsed)) {
    candidates = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.aliases)) {
      candidates = obj.aliases;
    } else {
      // Allow simple { "rawSource": "Friendly Name" } map
      const entries = Object.entries(obj).filter(
        ([k, v]) => typeof v === 'string' && k.trim().length > 0 && v.trim().length > 0,
      );
      if (entries.length > 0) {
        candidates = entries.map(([sourceKey, alias]) => ({
          sourceKey,
          alias,
          protocol: 'all',
          color: 'cyan',
          notes: '',
        }));
      } else {
        return { ok: false, error: 'JSON does not contain an aliases list or key/value map' };
      }
    }
  } else {
    return { ok: false, error: 'Unsupported JSON structure' };
  }

  const clean: SourceAlias[] = [];
  for (const item of candidates) {
    const sanitized = sanitizeSourceAlias(item);
    if (sanitized) clean.push(sanitized);
  }

  if (clean.length === 0) {
    return { ok: false, error: 'No valid source aliases found in file' };
  }
  return { ok: true, aliases: clean };
}

export function mergeSourceAliases(
  existing: readonly SourceAlias[],
  incoming: readonly SourceAlias[],
  mode: 'merge' | 'replace' = 'merge',
): { aliases: SourceAlias[]; added: number; updated: number } {
  if (mode === 'replace') {
    const deduped: SourceAlias[] = [];
    const seen = new Set<string>();
    for (const item of incoming) {
      const k = `${item.protocol}|${normalizeKey(item.sourceKey)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push(item);
    }
    return { aliases: deduped, added: deduped.length, updated: 0 };
  }

  let next = [...existing];
  let added = 0;
  let updated = 0;

  for (const item of incoming) {
    const key = `${item.protocol}|${normalizeKey(item.sourceKey)}`;
    const idx = next.findIndex((e) => `${e.protocol}|${normalizeKey(e.sourceKey)}` === key);
    if (idx >= 0) {
      next[idx] = {
        ...next[idx],
        sourceKey: item.sourceKey,
        alias: item.alias,
        notes: item.notes || next[idx].notes,
        color: item.color,
        updatedAtMs: Date.now(),
      };
      updated += 1;
    } else {
      next = [item, ...next];
      added += 1;
    }
  }

  return { aliases: next, added, updated };
}
