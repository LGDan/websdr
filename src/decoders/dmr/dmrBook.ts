/**
 * DMR Radio Book & Persistent Nickname Store (`localStorage`) +
 * Global 7-digit Amateur DMR ID MCC Country Prefix Lookup.
 */

export const DMR_BOOK_STORAGE_KEY = 'websdr.dmr.book.v1';

export type DmrEntityKind = 'radio' | 'tg';

export interface DmrBookLabels {
  /** Keyed by `radio:<id>` or `tg:<id>`. */
  [key: string]: string;
}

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
