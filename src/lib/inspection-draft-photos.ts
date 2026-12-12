type StoredPhoto = { unitId: string; file: File };

function openPhotoStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("techtracker-inspection-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("photos");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openPhotoStore();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("photos", mode);
      const request = operation(transaction.objectStore("photos"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function scopeRange(scope: string) {
  // Unit IDs are strings, which sort before arrays in IndexedDB keys.
  return IDBKeyRange.bound([scope], [scope, []]);
}

export async function readDraftPhotos(scope: string): Promise<Record<string, File>> {
  const rows = await transact("readonly", (store) => store.getAll(scopeRange(scope))) as StoredPhoto[];
  return Object.fromEntries(rows.map(({ unitId, file }) => [unitId, file]));
}

export function writeDraftPhoto(scope: string, unitId: string, file: File) {
  return transact("readwrite", (store) =>
    store.put({ unitId, file } satisfies StoredPhoto, [scope, unitId]));
}

export function deleteDraftPhoto(scope: string, unitId: string) {
  return transact("readwrite", (store) => store.delete([scope, unitId]));
}

export function deleteDraftPhotos(scope: string) {
  return transact("readwrite", (store) => store.delete(scopeRange(scope)));
}
