import type { DecodedPacket } from '../decoders/types';

export interface PacketLogPrefs {
  /** Automatically persist decoded packets to IndexedDB */
  enabled: boolean;
  /** Maximum number of packets retained in IndexedDB before oldest are pruned */
  maxPackets: number;
  /** Skip high-rate ADS-B frames so they don't evict lower-rate pager/DMR/ACARS/APRS logs */
  excludeAdsb: boolean;
}

export const PACKET_LOG_RETENTION_OPTIONS = [1000, 5000, 10000, 25000, 50000] as const;

export const DEFAULT_PACKET_LOG_PREFS: PacketLogPrefs = {
  enabled: true,
  maxPackets: 5000,
  excludeAdsb: true,
};

const PREFS_STORAGE_KEY = 'websdr.packetLogPrefs.v1';
const DB_NAME = 'websdr.packetLog.v1';
const DB_VERSION = 1;
const STORE_NAME = 'packets';
const INDEX_TIMESTAMP = 'by_timestamp';
const INDEX_PROTOCOL = 'by_protocol';

export function loadPacketLogPrefs(): PacketLogPrefs {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_PACKET_LOG_PREFS };
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PACKET_LOG_PREFS };
    const parsed = JSON.parse(raw) as Partial<PacketLogPrefs>;
    const maxPackets =
      typeof parsed.maxPackets === 'number' &&
      Number.isFinite(parsed.maxPackets) &&
      parsed.maxPackets >= 250 &&
      parsed.maxPackets <= 200_000
        ? Math.round(parsed.maxPackets)
        : DEFAULT_PACKET_LOG_PREFS.maxPackets;
    return {
      enabled:
        typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PACKET_LOG_PREFS.enabled,
      maxPackets,
      excludeAdsb:
        typeof parsed.excludeAdsb === 'boolean'
          ? parsed.excludeAdsb
          : DEFAULT_PACKET_LOG_PREFS.excludeAdsb,
    };
  } catch {
    return { ...DEFAULT_PACKET_LOG_PREFS };
  }
}

export function savePacketLogPrefs(prefs: PacketLogPrefs): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

/** Filter newly received packets according to user persistence preferences. */
export function filterPacketsForPersistence(
  packets: readonly DecodedPacket[],
  prefs: PacketLogPrefs,
): DecodedPacket[] {
  if (!prefs.enabled || packets.length === 0) return [];
  if (!prefs.excludeAdsb) return [...packets];
  return packets.filter((p) => p.protocol !== 'adsb');
}

/** Merge two packet lists (newest-first), deduplicating by `id` and capping to `maxInMemory`. */
export function mergeRestoredPackets(
  livePackets: readonly DecodedPacket[],
  restoredPackets: readonly DecodedPacket[],
  maxInMemory: number,
): DecodedPacket[] {
  const byId = new Map<string, DecodedPacket>();
  for (const p of livePackets) {
    byId.set(p.id, p);
  }
  for (const p of restoredPackets) {
    if (!byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }
  const merged = Array.from(byId.values()).sort((a, b) => b.timestampMs - a.timestampMs);
  return merged.slice(0, Math.max(1, maxInMemory));
}

/** Serialize packets as newline-delimited JSON (JSONL) for streaming / archival export. */
export function serializePacketsJsonl(packets: readonly DecodedPacket[]): string {
  return packets.map((p) => JSON.stringify(p)).join('\n');
}

function isDecodedPacketLike(obj: unknown): obj is DecodedPacket {
  if (!obj || typeof obj !== 'object') return false;
  const r = obj as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.timestampMs === 'number' &&
    Number.isFinite(r.timestampMs) &&
    typeof r.protocol === 'string' &&
    typeof r.summary === 'string'
  );
}

function normalizeImportedPacket(raw: Record<string, unknown>): DecodedPacket {
  const details =
    raw.details && typeof raw.details === 'object' && !Array.isArray(raw.details)
      ? (raw.details as Record<string, string | number | boolean | null>)
      : {};
  return {
    id: String(raw.id),
    timestampMs: Number(raw.timestampMs),
    freqHz: typeof raw.freqHz === 'number' && Number.isFinite(raw.freqHz) ? raw.freqHz : 0,
    sf: (
      typeof raw.sf === 'number' && [7, 8, 9, 10, 11, 12].includes(raw.sf) ? raw.sf : 7
    ) as DecodedPacket['sf'],
    bandwidthHz:
      typeof raw.bandwidthHz === 'number' && Number.isFinite(raw.bandwidthHz)
        ? raw.bandwidthHz
        : 0,
    codingRate: typeof raw.codingRate === 'string' ? raw.codingRate : '',
    syncWord: typeof raw.syncWord === 'number' && Number.isFinite(raw.syncWord) ? raw.syncWord : 0,
    phyLabel: typeof raw.phyLabel === 'string' ? raw.phyLabel : undefined,
    snrDb: typeof raw.snrDb === 'number' && Number.isFinite(raw.snrDb) ? raw.snrDb : 0,
    cfoHz: typeof raw.cfoHz === 'number' && Number.isFinite(raw.cfoHz) ? raw.cfoHz : 0,
    crcValid:
      typeof raw.crcValid === 'boolean' || raw.crcValid === null ? raw.crcValid : null,
    protocol: raw.protocol as DecodedPacket['protocol'],
    sourceLabel: typeof raw.sourceLabel === 'string' ? raw.sourceLabel : '',
    summary: String(raw.summary),
    payloadHex: typeof raw.payloadHex === 'string' ? raw.payloadHex : '',
    payloadBytes: Array.isArray(raw.payloadBytes)
      ? raw.payloadBytes.filter((b): b is number => typeof b === 'number' && Number.isFinite(b))
      : [],
    details,
    burstId: typeof raw.burstId === 'string' ? raw.burstId : undefined,
  };
}

/** Parse either a JSON array/bundle or newline-delimited JSONL packet export file. */
export function parseImportedPackets(text: string): {
  packets: DecodedPacket[];
  skipped: number;
} {
  const trimmed = text.trim();
  if (!trimmed) return { packets: [], skipped: 0 };

  const out: DecodedPacket[] = [];
  let skipped = 0;

  // Try standard JSON first (array or { packets: [...] })
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { packets?: unknown }).packets)
          ? (parsed as { packets: unknown[] }).packets
          : [parsed];
      for (const item of list) {
        if (isDecodedPacketLike(item)) {
          out.push(normalizeImportedPacket(item as unknown as Record<string, unknown>));
        } else {
          skipped++;
        }
      }
      return { packets: out, skipped };
    } catch {
      // Fall through to JSONL line-by-line parser
    }
  }

  // JSONL (one JSON packet object per line)
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    const l = line.trim();
    if (!l) continue;
    try {
      const item = JSON.parse(l) as unknown;
      if (isDecodedPacketLike(item)) {
        out.push(normalizeImportedPacket(item as unknown as Record<string, unknown>));
      } else {
        skipped++;
      }
    } catch {
      skipped++;
    }
  }

  return { packets: out, skipped };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openPacketLogDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      let store: IDBObjectStore;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      } else {
        store = req.transaction!.objectStore(STORE_NAME);
      }
      if (!store.indexNames.contains(INDEX_TIMESTAMP)) {
        store.createIndex(INDEX_TIMESTAMP, 'timestampMs', { unique: false });
      }
      if (!store.indexNames.contains(INDEX_PROTOCOL)) {
        store.createIndex(INDEX_PROTOCOL, 'protocol', { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB packet log'));
    };
  });

  return dbPromise;
}

/** Load up to `limit` most recent packets from IndexedDB, sorted newest-first. */
export async function loadRecentPacketsFromDb(limit: number): Promise<DecodedPacket[]> {
  if (!isIndexedDbAvailable() || limit <= 0) return [];
  try {
    const db = await openPacketLogDb();
    return await new Promise<DecodedPacket[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index(INDEX_TIMESTAMP);
      const result: DecodedPacket[] = [];

      const cursorReq = index.openCursor(null, 'prev');
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || result.length >= limit) {
          resolve(result);
          return;
        }
        result.push(cursor.value as DecodedPacket);
        cursor.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  } catch {
    return [];
  }
}

/** Return total number of packets currently persisted in IndexedDB. */
export async function countStoredPacketsInDb(): Promise<number> {
  if (!isIndexedDbAvailable()) return 0;
  try {
    const db = await openPacketLogDb();
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return 0;
  }
}

/**
 * Append a batch of packets to IndexedDB and prune oldest entries past `maxPackets`
 * inside a single atomic transaction. Returns the resulting total count in IndexedDB.
 */
export async function appendPacketsToDb(
  packets: readonly DecodedPacket[],
  maxPackets: number,
): Promise<number> {
  if (!isIndexedDbAvailable()) return 0;
  try {
    const db = await openPacketLogDb();
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      for (let i = 0; i < packets.length; i++) {
        store.put(packets[i]);
      }

      let finalCount = 0;
      const countReq = store.count();
      countReq.onsuccess = () => {
        const total = countReq.result;
        const excess = total - Math.max(1, maxPackets);
        if (excess <= 0) {
          finalCount = total;
          return;
        }
        let deleted = 0;
        finalCount = total - excess;
        const idx = store.index(INDEX_TIMESTAMP);
        const curReq = idx.openCursor(null, 'next');
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (!cursor || deleted >= excess) return;
          cursor.delete();
          deleted++;
          if (deleted < excess) {
            cursor.continue();
          }
        };
      };

      tx.oncomplete = () => resolve(finalCount);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } catch {
    return 0;
  }
}

/** Prune IndexedDB down to `maxPackets` without adding new records. */
export async function prunePacketLogDb(maxPackets: number): Promise<number> {
  return appendPacketsToDb([], maxPackets);
}

/** Export ALL packets currently persisted in IndexedDB (newest-first). */
export async function exportAllStoredPacketsFromDb(): Promise<DecodedPacket[]> {
  return loadRecentPacketsFromDb(Number.MAX_SAFE_INTEGER);
}

/** Permanently clear all packets stored in IndexedDB. */
export async function clearPacketLogDb(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openPacketLogDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore errors when clearing unavailable DB
  }
}
