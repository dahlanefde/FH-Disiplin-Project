import type { AbsenceValue } from '../types';

export interface AttendanceDraftText {
  dateStr: string;
  scheduleId: string;
  tidak_hadir: Record<string, AbsenceValue>;
  checked_hadir_ids?: string[];
  catatan: string;
  jurnal_materi: string;
  jurnal_refleksi: string;
  jurnal_tindak_lanjut: string;
  jurnal_internal: string;
  is_pengganti: boolean;
  alasan_ganti: string;
  hasPhoto: boolean;
  updatedAt: number;
  baseLogUpdatedAt?: string;
}

export interface AttendanceDraftPhoto {
  key: string;
  uid: string;
  dateStr: string;
  scheduleId: string;
  dataUrl: string;
  thumbDataUrl: string;
  fileName: string;
  updatedAt: number;
}

const DRAFT_LS_PREFIX = 'fh_att_drafts_v1_';
const PHOTO_DB_NAME = 'fh_disiplin_draft_photos_v1';
const PHOTO_DB_VERSION = 1;
const PHOTO_STORE_NAME = 'photos';

// Secondary cache keys that may be safely evicted if localStorage hits quota
const EVICTABLE_SECONDARY_CACHE_KEYS = [
  'fh_disiplin_daily_cache_v1',
  'fh_disiplin_recap_cache_v1',
  'fh_disiplin_journals_cache_v1',
  'fh_disiplin_student_cache_v1',
];

function getDraftTextStorageKey(uid: string): string {
  return `${DRAFT_LS_PREFIX}${uid}`;
}

export function getDraftEntryKey(dateStr: string, scheduleId: string): string {
  return `${dateStr}_${scheduleId}`;
}

export function getDraftPhotoKey(
  uid: string,
  dateStr: string,
  scheduleId: string
): string {
  return `${uid}_${dateStr}_${scheduleId}`;
}

function isQuotaExceededError(err: unknown): boolean {
  if (
    typeof DOMException !== 'undefined' &&
    err instanceof DOMException &&
    (err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014)
  ) {
    return true;
  }
  return err instanceof Error && err.name === 'QuotaExceededError';
}

export function safeSetLocalStorage(key: string, value: string): boolean {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return false;
  }
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    if (!isQuotaExceededError(err)) {
      return false;
    }
    for (const cacheKey of EVICTABLE_SECONDARY_CACHE_KEYS) {
      if (cacheKey !== key) {
        try {
          localStorage.removeItem(cacheKey);
        } catch {
          // Ignore storage eviction errors
        }
      }
    }
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

function readDraftTextMap(uid: string): Record<string, AttendanceDraftText> {
  if (!uid || typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return {};
  }
  try {
    const raw = localStorage.getItem(getDraftTextStorageKey(uid));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, AttendanceDraftText>;
  } catch {
    return {};
  }
}

function writeDraftTextMap(
  uid: string,
  map: Record<string, AttendanceDraftText>
): boolean {
  if (!uid || typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return false;
  }
  const storageKey = getDraftTextStorageKey(uid);
  const keys = Object.keys(map);
  if (keys.length === 0) {
    try {
      localStorage.removeItem(storageKey);
      return true;
    } catch {
      return false;
    }
  }
  return safeSetLocalStorage(storageKey, JSON.stringify(map));
}

export function saveDraftText(uid: string, draft: AttendanceDraftText): boolean {
  if (!uid || !draft.dateStr || !draft.scheduleId) return false;
  const map = readDraftTextMap(uid);
  const entryKey = getDraftEntryKey(draft.dateStr, draft.scheduleId);
  map[entryKey] = {
    ...draft,
    updatedAt: draft.updatedAt || Date.now(),
  };
  return writeDraftTextMap(uid, map);
}

export function loadDraftText(
  uid: string,
  dateStr: string,
  scheduleId: string
): AttendanceDraftText | null {
  if (!uid || !dateStr || !scheduleId) return null;
  const map = readDraftTextMap(uid);
  const entry = map[getDraftEntryKey(dateStr, scheduleId)];
  if (!entry || entry.dateStr !== dateStr || entry.scheduleId !== scheduleId) {
    return null;
  }
  return entry;
}

export function deleteDraftText(
  uid: string,
  dateStr: string,
  scheduleId: string
): void {
  if (!uid || !dateStr || !scheduleId) return;
  const map = readDraftTextMap(uid);
  const entryKey = getDraftEntryKey(dateStr, scheduleId);
  if (!Object.prototype.hasOwnProperty.call(map, entryKey)) return;
  delete map[entryKey];
  writeDraftTextMap(uid, map);
}

export function getLatestTodayDraft(
  uid: string,
  todayWib: string
): AttendanceDraftText | null {
  if (!uid || !todayWib) return null;
  const map = readDraftTextMap(uid);
  let latest: AttendanceDraftText | null = null;
  for (const draft of Object.values(map)) {
    if (!draft || draft.dateStr !== todayWib || !draft.scheduleId) continue;
    if (!latest || (draft.updatedAt || 0) > (latest.updatedAt || 0)) {
      latest = draft;
    }
  }
  return latest;
}

// ==========================================
// TEMPORARY PHOTO DRAFTS (SEPARATE INDEXEDDB)
// ==========================================

let photoDbPromise: Promise<IDBDatabase | null> | null = null;

function openDraftPhotoDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (photoDbPromise) return photoDbPromise;

  photoDbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(PHOTO_DB_NAME, PHOTO_DB_VERSION);
      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
            db.createObjectStore(PHOTO_STORE_NAME, { keyPath: 'key' });
          }
        } catch {
          // Ignore upgrade errors in restricted environments
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return photoDbPromise;
}

export async function saveDraftPhoto(
  uid: string,
  dateStr: string,
  scheduleId: string,
  photo: {
    dataUrl: string;
    thumbDataUrl: string;
    fileName: string;
    updatedAt?: number;
  }
): Promise<boolean> {
  if (!uid || !dateStr || !scheduleId || !photo.dataUrl) return false;
  const db = await openDraftPhotoDb();
  if (!db) return false;

  const record: AttendanceDraftPhoto = {
    key: getDraftPhotoKey(uid, dateStr, scheduleId),
    uid,
    dateStr,
    scheduleId,
    dataUrl: photo.dataUrl,
    thumbDataUrl: photo.thumbDataUrl || photo.dataUrl,
    fileName: photo.fileName,
    updatedAt: photo.updatedAt || Date.now(),
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function loadDraftPhoto(
  uid: string,
  dateStr: string,
  scheduleId: string
): Promise<AttendanceDraftPhoto | null> {
  if (!uid || !dateStr || !scheduleId) return null;
  const db = await openDraftPhotoDb();
  if (!db) return null;

  const key = getDraftPhotoKey(uid, dateStr, scheduleId);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readonly');
      const req = tx.objectStore(PHOTO_STORE_NAME).get(key);
      req.onsuccess = () =>
        resolve((req.result as AttendanceDraftPhoto | undefined) || null);
      req.onerror = () => resolve(null);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteDraftPhoto(
  uid: string,
  dateStr: string,
  scheduleId: string
): Promise<void> {
  if (!uid || !dateStr || !scheduleId) return;
  const db = await openDraftPhotoDb();
  if (!db) return;

  const key = getDraftPhotoKey(uid, dateStr, scheduleId);
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readwrite');
      tx.objectStore(PHOTO_STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearDraftForSchedule(
  uid: string,
  dateStr: string,
  scheduleId: string
): Promise<void> {
  deleteDraftText(uid, dateStr, scheduleId);
  await deleteDraftPhoto(uid, dateStr, scheduleId);
}

export async function purgeStaleDrafts(
  uid: string,
  todayWib: string
): Promise<void> {
  if (!uid || !todayWib) return;

  // 1. Purge stale text drafts from localStorage
  const map = readDraftTextMap(uid);
  let textChanged = false;
  for (const [entryKey, draft] of Object.entries(map)) {
    if (!draft || draft.dateStr !== todayWib) {
      delete map[entryKey];
      textChanged = true;
    }
  }
  if (textChanged) {
    writeDraftTextMap(uid, map);
  }

  // 2. Purge stale temporary photo drafts for this user from IndexedDB
  const db = await openDraftPhotoDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PHOTO_STORE_NAME, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        try {
          const cursor = req.result;
          if (!cursor) return;
          const record = cursor.value as Partial<AttendanceDraftPhoto> | undefined;
          const belongsToUser =
            record?.uid === uid ||
            (typeof cursor.key === 'string' && cursor.key.startsWith(`${uid}_`));
          if (belongsToUser && record?.dateStr !== todayWib) {
            cursor.delete();
          }
          cursor.continue();
        } catch {
          resolve();
        }
      };
      req.onerror = () => resolve();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
