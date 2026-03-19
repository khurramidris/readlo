import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type ReaderDoc = {
  id: string;
  title: string;
  mimeType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt?: string;
  lastPage: number;
  pageCount?: number;
  zoom: number;
};

export type StoredReaderDoc = ReaderDoc & {
  blob: Blob;
};

type ReaderFile = {
  id: string;
  blob: Blob;
};

type LegacyReaderDoc = ReaderDoc & {
  blob?: Blob;
};

export type ReaderSettings = {
  key: string;
  value: string;
};

interface ReadloDB extends DBSchema {
  docs: {
    key: string;
    value: ReaderDoc;
    indexes: {
      'by-updatedAt': string;
      'by-lastOpenedAt': string;
    };
  };
  files: {
    key: string;
    value: ReaderFile;
  };
  settings: {
    key: string;
    value: ReaderSettings;
  };
}

const DB_NAME = 'readlo-db';
const DB_VERSION = 2;

function getDocActivityTime(doc: ReaderDoc) {
  return new Date(doc.lastOpenedAt ?? doc.updatedAt).getTime();
}

export function sortDocsByActivity(docs: ReaderDoc[]) {
  return [...docs].sort((a, b) => getDocActivityTime(b) - getDocActivityTime(a));
}

async function normalizeDocRecord(db: IDBPDatabase<ReadloDB>, record: LegacyReaderDoc | undefined) {
  if (!record) {
    return null;
  }

  if (!record.blob) {
    return record;
  }

  const { blob, ...doc } = record;
  const tx = db.transaction(['docs', 'files'], 'readwrite');
  await tx.objectStore('docs').put(doc);
  await tx.objectStore('files').put({ id: doc.id, blob });
  await tx.done;
  return doc;
}

const dbPromise = openDB<ReadloDB>(DB_NAME, DB_VERSION, {
  upgrade(db, oldVersion) {
    if (oldVersion === 0) {
      const docs = db.createObjectStore('docs', { keyPath: 'id' });
      docs.createIndex('by-updatedAt', 'updatedAt');
      docs.createIndex('by-lastOpenedAt', 'lastOpenedAt');
      db.createObjectStore('settings', { keyPath: 'key' });
    }

    if (!db.objectStoreNames.contains('files')) {
      db.createObjectStore('files', { keyPath: 'id' });
    }
  },
});

export async function saveImportedDoc(doc: StoredReaderDoc) {
  const db = await dbPromise;
  const { blob, ...metadata } = doc;
  const tx = db.transaction(['docs', 'files'], 'readwrite');
  await tx.objectStore('docs').put(metadata);
  await tx.objectStore('files').put({ id: metadata.id, blob });
  await tx.done;
}

export async function updateDoc(id: string, updates: Partial<ReaderDoc>) {
  const db = await dbPromise;
  const existing = await normalizeDocRecord(db, (await db.get('docs', id)) as LegacyReaderDoc | undefined);
  if (!existing) {
    return null;
  }

  const nextDoc: ReaderDoc = {
    ...existing,
    ...updates,
    id: existing.id,
    createdAt: existing.createdAt,
  };

  await db.put('docs', nextDoc);
  return nextDoc;
}

export async function getDoc(id: string) {
  const db = await dbPromise;
  return normalizeDocRecord(db, (await db.get('docs', id)) as LegacyReaderDoc | undefined);
}

export async function getStoredDoc(id: string): Promise<StoredReaderDoc | null> {
  const db = await dbPromise;
  const doc = await normalizeDocRecord(db, (await db.get('docs', id)) as LegacyReaderDoc | undefined);
  if (!doc) {
    return null;
  }

  const file = await db.get('files', id);
  if (!file) {
    return null;
  }

  return {
    ...doc,
    blob: file.blob,
  };
}

export async function getAllDocs() {
  const db = await dbPromise;
  const records = (await db.getAll('docs')) as LegacyReaderDoc[];
  const docs = await Promise.all(records.map((record) => normalizeDocRecord(db, record)));
  return sortDocsByActivity(docs.filter((doc): doc is ReaderDoc => doc !== null));
}

export async function deleteDoc(id: string) {
  const db = await dbPromise;
  const tx = db.transaction(['docs', 'files', 'settings'], 'readwrite');
  await tx.objectStore('docs').delete(id);
  await tx.objectStore('files').delete(id);

  const lastOpen = await tx.objectStore('settings').get('lastOpenDocId');
  if (lastOpen?.value === id) {
    await tx.objectStore('settings').put({ key: 'lastOpenDocId', value: '' });
  }

  await tx.done;
}

export async function setSetting(key: string, value: string) {
  const db = await dbPromise;
  await db.put('settings', { key, value });
}

export async function getSetting(key: string) {
  const db = await dbPromise;
  const record = await db.get('settings', key);
  return record?.value ?? null;
}
