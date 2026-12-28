/**
 * DMR Radio Book, Rich Contact / Alias Store (`localStorage`) with JSON/CSV Import & Export,
 * and Global 7-digit Amateur DMR ID MCC Country Prefix Lookup.
 */

import type { SourceAliasColor } from '../../sdr/sourceAliasesStore';

export const DMR_BOOK_STORAGE_KEY = 'websdr.dmr.book.v1';
export const DMR_CONTACTS_STORAGE_KEY = 'websdr.dmr.contacts.v2';

export type DmrEntityKind = 'radio' | 'tg';

export interface DmrBookLabels {
  /** Keyed by `radio:<id>` or `tg:<id>`. */
  [key: string]: string;
}

export interface DmrContact {
  key: string;
  kind: DmrEntityKind;
  id: number;
  alias: string;
  color: SourceAliasColor;
  notes: string;
  updatedAtMs: number;
}

const VALID_COLORS = new Set<SourceAliasColor>([
  'cyan',
  'emerald',
  'amber',
  'violet',
  'rose',
  'slate',
]);

export function makeDmrBookKey(kind: DmrEntityKind, id: number): string {
  return `${kind}:${id}`;
}

export function loadDmrBookFromStorage(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): DmrBookLabels {
  if (!storage) return {};
  try {
    const raw = storage.getItem(DMR_BOOK_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: DmrBookLabels = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if ((k.startsWith('radio:') || k.startsWith('tg:')) && typeof v === 'string') {
        const trimmed = v.trim().slice(0, 48);
        if (trimmed.length > 0) clean[k] = trimmed;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveDmrBookToStorage(
  labels: DmrBookLabels,
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(DMR_BOOK_STORAGE_KEY, JSON.stringify(labels));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadDmrContactsFromStorage(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): DmrContact[] {
  if (!storage) return [];
  const byKey = new Map<string, DmrContact>();

  // 1. Migrate any legacy v1 simple label entries first
  const legacy = loadDmrBookFromStorage(storage);
  for (const [k, alias] of Object.entries(legacy)) {
    const [kindRaw, idRaw] = k.split(':');
    const kind: DmrEntityKind = kindRaw === 'tg' ? 'tg' : 'radio';
    const id = Number.parseInt(idRaw, 10);
    if (!Number.isFinite(id) || id < 0) continue;
    byKey.set(k, {
      key: k,
      kind,
      id,
      alias,
      color: kind === 'tg' ? 'violet' : 'cyan',
      notes: '',
      updatedAtMs: Date.now(),
    });
  }

  // 2. Overlay rich v2 contacts
  try {
    const raw = storage.getItem(DMR_CONTACTS_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const kind: DmrEntityKind = r.kind === 'tg' ? 'tg' : 'radio';
          const id = Number(r.id);
          const alias = typeof r.alias === 'string' ? r.alias.trim().slice(0, 48) : '';
          if (!Number.isFinite(id) || id < 0 || !alias) continue;
          const key = makeDmrBookKey(kind, Math.round(id));
          const color = VALID_COLORS.has(r.color as SourceAliasColor)
            ? (r.color as SourceAliasColor)
            : kind === 'tg'
              ? 'violet'
              : 'cyan';
          byKey.set(key, {
            key,
            kind,
            id: Math.round(id),
            alias,
            color,
            notes: typeof r.notes === 'string' ? r.notes.trim().slice(0, 120) : '',
            updatedAtMs:
              typeof r.updatedAtMs === 'number' && Number.isFinite(r.updatedAtMs)
                ? r.updatedAtMs
                : Date.now(),
          });
        }
      }
    }
  } catch {
    // Keep migrated legacy contacts
  }

  return Array.from(byKey.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function saveDmrContactsToStorage(
  contacts: readonly DmrContact[],
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage) return;
  try {
    storage.setItem(DMR_CONTACTS_STORAGE_KEY, JSON.stringify(contacts));
    saveDmrBookToStorage(contactsToBookLabels(contacts), storage);
  } catch {
    // Ignore storage quota errors
  }
}

export function contactsToBookLabels(contacts: readonly DmrContact[]): DmrBookLabels {
  const out: DmrBookLabels = {};
  for (const c of contacts) {
    out[c.key] = c.alias;
  }
  return out;
}

export function upsertDmrContact(
  list: readonly DmrContact[],
  draft: {
    kind: DmrEntityKind;
    id: number;
    alias: string;
    color?: SourceAliasColor;
    notes?: string;
  },
): DmrContact[] {
  const id = Math.round(draft.id);
  const key = makeDmrBookKey(draft.kind, id);
  const trimmed = draft.alias.trim().slice(0, 48);
  if (!trimmed) {
    return list.filter((c) => c.key !== key);
  }
  const existing = list.find((c) => c.key === key);
  const next: DmrContact = {
    key,
    kind: draft.kind,
    id,
    alias: trimmed,
    color: draft.color ?? existing?.color ?? (draft.kind === 'tg' ? 'violet' : 'cyan'),
    notes: (draft.notes ?? existing?.notes ?? '').trim().slice(0, 120),
    updatedAtMs: Date.now(),
  };
  return [next, ...list.filter((c) => c.key !== key)];
}

export function deleteDmrContact(list: readonly DmrContact[], key: string): DmrContact[] {
  return list.filter((c) => c.key !== key);
}

export function serializeDmrContactsJson(contacts: readonly DmrContact[]): string {
  return JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), contacts }, null, 2);
}

/**
 * Parses imported DMR contacts from either JSON or CSV (supports RadioID.net CSV
 * `RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,...` as well as `kind,id,alias,color,notes`).
 */
export function parseDmrContactsImport(
  text: string,
): { ok: true; contacts: DmrContact[] } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'File is empty' };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { contacts?: unknown }).contacts)
          ? (parsed as { contacts: unknown[] }).contacts
          : null;
      if (!arr) return { ok: false, error: 'Invalid JSON contact list format' };
      const out: DmrContact[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const kind: DmrEntityKind = r.kind === 'tg' ? 'tg' : 'radio';
        const id = Number(r.id);
        const alias = typeof r.alias === 'string' ? r.alias.trim().slice(0, 48) : '';
        if (!Number.isFinite(id) || id < 0 || !alias) continue;
        const color = VALID_COLORS.has(r.color as SourceAliasColor)
          ? (r.color as SourceAliasColor)
          : kind === 'tg'
            ? 'violet'
            : 'cyan';
        out.push({
          key: makeDmrBookKey(kind, Math.round(id)),
          kind,
          id: Math.round(id),
          alias,
          color,
          notes: typeof r.notes === 'string' ? r.notes.trim().slice(0, 120) : '',
          updatedAtMs: Date.now(),
        });
      }
      if (out.length === 0) return { ok: false, error: 'No valid DMR contacts found in JSON' };
      return { ok: true, contacts: out };
    } catch {
      return { ok: false, error: 'Failed to parse JSON' };
    }
  }

  // CSV parser (supports RadioID CSV & simple `kind,id,alias,notes` CSV)
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ok: false, error: 'No rows found' };
  const out: DmrContact[] = [];
  const firstCols = lines[0].split(',').map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
  const isHeader = firstCols.some((c) => c.includes('id') || c.includes('callsign') || c === 'kind');
  const startIdx = isHeader ? 1 : 0;

  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 2) continue;

    // Detect `kind,id,alias,color?,notes?` vs `radio_id,callsign,name,...`
    const c0Lower = cols[0].toLowerCase();
    let kind: DmrEntityKind = 'radio';
    let id = NaN;
    let alias = '';
    let notes = '';
    let color: SourceAliasColor = 'cyan';

    if (c0Lower === 'radio' || c0Lower === 'tg' || c0Lower === 'talkgroup') {
      kind = c0Lower === 'radio' ? 'radio' : 'tg';
      id = Number.parseInt(cols[1], 10);
      alias = (cols[2] ?? '').slice(0, 48);
      if (cols[3] && VALID_COLORS.has(cols[3] as SourceAliasColor)) {
        color = cols[3] as SourceAliasColor;
        notes = (cols[4] ?? '').slice(0, 120);
      } else {
        color = kind === 'tg' ? 'violet' : 'cyan';
        notes = (cols[3] ?? '').slice(0, 120);
      }
    } else {
      id = Number.parseInt(cols[0], 10);
      const callsign = cols[1] ?? '';
      const firstName = cols[2] ?? '';
      alias = (firstName ? `${callsign} ${firstName}` : callsign).trim().slice(0, 48);
      notes = cols.slice(3).filter(Boolean).join(', ').slice(0, 120);
    }

    if (!Number.isFinite(id) || id < 0 || !alias) continue;
    out.push({
      key: makeDmrBookKey(kind, id),
      kind,
      id,
      alias,
      color,
      notes,
      updatedAtMs: Date.now(),
    });
  }

  if (out.length === 0) return { ok: false, error: 'No valid DMR contacts found in CSV' };
  return { ok: true, contacts: out };
}

/** Well-known international amateur DMR talkgroups (BrandMeister / DMR-MARC). */
const KNOWN_AMATEUR_TGS: Record<number, string> = {
  9: 'Local',
  91: 'Worldwide',
  92: 'Europe',
  93: 'North America',
  9990: 'Parrot (Echo Test)',
};

/** 3-digit ITU E.212 MCC prefixes used on 7-digit Amateur Radio DMR IDs (1000000..7999999). */
const DMR_MCC_COUNTRY: Record<number, string> = {
  202: 'GR',
  204: 'NL',
  206: 'BE',
  208: 'FR',
  214: 'ES',
  222: 'IT',
  228: 'CH',
  232: 'AT',
  234: 'UK',
  235: 'UK',
  238: 'DK',
  240: 'SE',
  242: 'NO',
  244: 'FI',
  260: 'PL',
  262: 'DE',
  268: 'PT',
  272: 'IE',
  302: 'CA',
  310: 'US',
  311: 'US',
  312: 'US',
  313: 'US',
  314: 'US',
  315: 'US',
  316: 'US',
  334: 'MX',
  440: 'JP',
  441: 'JP',
  450: 'KR',
  460: 'CN',
  505: 'AU',
  530: 'NZ',
  655: 'ZA',
  724: 'BR',
};

/** Returns a country hint (e.g. "UK", "US") for 7-digit Amateur DMR Radio IDs, or null. */
export function lookupAmateurDmrCountry(radioId: number | null): string | null {
  if (radioId === null || radioId < 1_000_000 || radioId > 7_999_999) return null;
  const mcc = Math.floor(radioId / 10_000);
  return DMR_MCC_COUNTRY[mcc] ?? null;
}

/** Resolves a display label for a Radio ID or Talkgroup (user label > talker alias > well-known TG). */
export function resolveDmrLabel(
  kind: DmrEntityKind,
  id: number | null,
  book: DmrBookLabels,
  talkerAlias?: string | null,
): string | null {
  if (id === null) return null;
  const custom = book[makeDmrBookKey(kind, id)];
  if (custom) return custom;
  if (kind === 'radio' && talkerAlias) return talkerAlias;
  if (kind === 'tg' && KNOWN_AMATEUR_TGS[id]) return KNOWN_AMATEUR_TGS[id];
  return null;
}
