// src/utils/db.ts
export type Point = {
  x: number;
  y: number;
  color: string;
  size: "S" | "M" | "L";
};

export type PhotoRecord = {
  imageDataUrl: string;
  points: Point[];
};

export type ManualEntry = {
  id: string;
  expr: string;
  value: number;
  createdAt: number;
};

export type InventoryRecord = {
  id: string;
  createdAt: number;

  voucherNo?: string;
  inspector?: string;
  memo: string;

  photos: PhotoRecord[];
  manualEntries: ManualEntry[];
};

const DB_NAME = "inventory_marker_db";
const DB_VERSION = 1;
const STORE = "records";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecord(record: InventoryRecord): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadRecords(): Promise<InventoryRecord[]> {
  const db = await openDB();
  const items = await new Promise<InventoryRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result as InventoryRecord[]);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return items || [];
}

export async function deleteRecord(id: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
