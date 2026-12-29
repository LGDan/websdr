import type { SweepSnapshot, SweepSummaryMeta } from './sweepEngine';

const DB_NAME = 'websdr.sweeps.v1';
const DB_VERSION = 1;
const STORE_NAME = 'sweeps';
const MAX_SAVED_SWEEPS = 20;

interface StoredSweepRow {
  id: string;
  name: string;
  createdAtMs: number;
  updatedAtMs: number;
  startFreqHz: number;
  endFreqHz: number;
  binWidthHz: number;
  numBins: number;
  sampleRateHz: number;
  dwellMs: number;
  gainTenthsDb: number;
  autoGain: boolean;
  regionId: SweepSnapshot['regionId'];
  passesCompleted: number;
  hopsCompleted: number;
  totalHops: number;
  peakCount: number;
  avgDb: Float32Array;
  maxDb: Float32Array;
  floorDb: Float32Array;
  sampleCounts: Uint32Array;
  hitCounts: Uint16Array;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openSweepDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('by_updated', 'updatedAtMs', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function rowToMeta(row: StoredSweepRow): SweepSummaryMeta {
  return {
    id: row.id,
    name: row.name,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
    startFreqHz: row.startFreqHz,
    endFreqHz: row.endFreqHz,
    binWidthHz: row.binWidthHz,
    numBins: row.numBins,
    sampleRateHz: row.sampleRateHz,
    dwellMs: row.dwellMs,
    gainTenthsDb: row.gainTenthsDb,
    autoGain: row.autoGain,
    regionId: row.regionId,
    passesCompleted: row.passesCompleted,
    peakCount: row.peakCount ?? 0,
  };
}

function rowToSnapshot(row: StoredSweepRow): SweepSnapshot {
  return {
    id: row.id,
    name: row.name,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
    startFreqHz: row.startFreqHz,
    endFreqHz: row.endFreqHz,
    binWidthHz: row.binWidthHz,
    numBins: row.numBins,
    sampleRateHz: row.sampleRateHz,
    dwellMs: row.dwellMs,
    gainTenthsDb: row.gainTenthsDb,
    autoGain: row.autoGain,
    regionId: row.regionId,
    passesCompleted: row.passesCompleted,
    hopsCompleted: row.hopsCompleted,
    totalHops: row.totalHops,
    avgDb: row.avgDb instanceof Float32Array ? row.avgDb : new Float32Array(row.avgDb),
    maxDb: row.maxDb instanceof Float32Array ? row.maxDb : new Float32Array(row.maxDb),
    floorDb: row.floorDb instanceof Float32Array ? row.floorDb : new Float32Array(row.floorDb),
    sampleCounts:
      row.sampleCounts instanceof Uint32Array ? row.sampleCounts : new Uint32Array(row.sampleCounts),
    hitCounts:
      row.hitCounts instanceof Uint16Array ? row.hitCounts : new Uint16Array(row.hitCounts),
  };
}

export async function saveSweepToDb(snapshot: SweepSnapshot, peakCount: number): Promise<void> {
  const db = await openSweepDb();
  if (!db) return;

  const row: StoredSweepRow = {
    id: snapshot.id,
    name: snapshot.name,
    createdAtMs: snapshot.createdAtMs,
    updatedAtMs: Date.now(),
    startFreqHz: snapshot.startFreqHz,
    endFreqHz: snapshot.endFreqHz,
    binWidthHz: snapshot.binWidthHz,
    numBins: snapshot.numBins,
    sampleRateHz: snapshot.sampleRateHz,
    dwellMs: snapshot.dwellMs,
    gainTenthsDb: snapshot.gainTenthsDb,
    autoGain: snapshot.autoGain,
    regionId: snapshot.regionId,
    passesCompleted: snapshot.passesCompleted,
    hopsCompleted: snapshot.hopsCompleted,
    totalHops: snapshot.totalHops,
    peakCount,
    avgDb: new Float32Array(snapshot.avgDb),
    maxDb: new Float32Array(snapshot.maxDb),
    floorDb: new Float32Array(snapshot.floorDb),
    sampleCounts: new Uint32Array(snapshot.sampleCounts),
    hitCounts: new Uint16Array(snapshot.hitCounts),
  };

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  // Prune oldest beyond MAX_SAVED_SWEEPS
  const list = await listSavedSweeps();
  if (list.length > MAX_SAVED_SWEEPS) {
    const toDrop = list.slice(MAX_SAVED_SWEEPS);
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const old of toDrop) store.delete(old.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export async function listSavedSweeps(): Promise<SweepSummaryMeta[]> {
  const db = await openSweepDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredSweepRow[]) ?? [];
        const metas = rows.map(rowToMeta).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        resolve(metas);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function loadSavedSweep(id: string): Promise<SweepSnapshot | null> {
  const db = await openSweepDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const row = req.result as StoredSweepRow | undefined;
        resolve(row ? rowToSnapshot(row) : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function renameSavedSweep(id: string, name: string): Promise<void> {
  const db = await openSweepDb();
  if (!db) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => {
        const row = req.result as StoredSweepRow | undefined;
        if (row) {
          row.name = trimmed;
          row.updatedAtMs = Date.now();
          store.put(row);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteSavedSweep(id: string): Promise<void> {
  const db = await openSweepDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
