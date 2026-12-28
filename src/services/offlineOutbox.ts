import { doc, getDoc } from 'firebase/firestore';
import { APPS_SCRIPT_URL } from '../config.js';
import type {
  AbsenceValue,
  AttendanceLog,
  AttendanceSubmitInput,
  AttendanceSubmitResult,
  PendingAttendanceItem,
} from '../types';
import {
  getLocalDateString,
  getLocalDateTimeString,
} from '../utils/dateUtils';
import { normalizeAbsenceValue } from '../utils/masterConfigUtils';
import {
  deriveDriveThumbnailUrl,
  uploadPhotoToAppsScript,
} from '../utils/photoUtils';
import {
  saveAttendanceLog,
  upsertPendingJournalInLocalCache,
  upsertPendingLogInLocalCache,
} from './dataService';
import { getFirebaseDb, isOnlineMode } from './firebaseClient';

const DB_NAME = 'fh_disiplin_offline_v1';
const DB_VERSION = 1;
const STORE_NAME = 'pending_attendance';
const FALLBACK_LS_KEY = 'fh_disiplin_pending_attendance_fallback_v1';

// Progressive backoff steps for weak-signal automatic retries: 15s -> 30s -> 60s -> 2m
const RETRY_BACKOFF_STEPS_MS = [15_000, 30_000, 60_000, 120_000];

export function computeRetryBackoffMs(attempts: number): number {
  const idx = Math.max(
    0,
    Math.min(RETRY_BACKOFF_STEPS_MS.length - 1, attempts - 1)
  );
  return RETRY_BACKOFF_STEPS_MS[idx];
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOutboxDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function readFallbackItems(): PendingAttendanceItem[] {
  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingAttendanceItem[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackItems(items: PendingAttendanceItem[]): void {
  try {
    localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(items));
  } catch (err) {
    const isQuotaError =
      (err instanceof DOMException &&
        (err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
          err.code === 22)) ||
      (err instanceof Error && err.name === 'QuotaExceededError');
    if (isQuotaError) {
      throw new Error(
        'Penyimpanan lokal perangkat penuh. Hapus cache browser atau sinkronkan antrean absen terlebih dahulu sebelum menyimpan absen baru.'
      );
    }
    throw err instanceof Error
      ? err
      : new Error('Gagal menyimpan antrean absen ke penyimpanan lokal perangkat.');
  }
}

function sortPendingItems(
  items: PendingAttendanceItem[]
): PendingAttendanceItem[] {
  return [...items].sort((a, b) =>
    (b.queuedAt || '').localeCompare(a.queuedAt || '')
  );
}

async function getSinglePendingAttendanceItem(
  id: string
): Promise<PendingAttendanceItem | null> {
  const db = await openOutboxDb();
  if (!db) {
    return readFallbackItems().find((item) => item.id === id) || null;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () =>
        resolve((req.result as PendingAttendanceItem | undefined) || null);
      req.onerror = () =>
        resolve(readFallbackItems().find((item) => item.id === id) || null);
    } catch {
      resolve(readFallbackItems().find((item) => item.id === id) || null);
    }
  });
}

export async function getPendingAttendanceItems(): Promise<
  PendingAttendanceItem[]
> {
  const db = await openOutboxDb();
  const rawItems: PendingAttendanceItem[] = !db
    ? sortPendingItems(readFallbackItems())
    : await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () => {
            const items = Array.isArray(req.result)
              ? (req.result as PendingAttendanceItem[])
              : [];
            resolve(sortPendingItems(items));
          };
          req.onerror = () => resolve(sortPendingItems(readFallbackItems()));
        } catch {
          resolve(sortPendingItems(readFallbackItems()));
        }
      });

  // Recover any item left in 'syncing' state after an interrupted tab close or crash
  if (activeSyncRuns === 0 && rawItems.some((item) => item.status === 'syncing')) {
    const recovered: PendingAttendanceItem[] = [];
    for (const item of rawItems) {
      if (item.status === 'syncing') {
        const resetItem: PendingAttendanceItem = {
          ...item,
          status: 'pending',
        };
        recovered.push(resetItem);
        if (!db) {
          continue;
        }
        await new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(resetItem);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          } catch {
            resolve();
          }
        });
      } else {
        recovered.push(item);
      }
    }
    if (!db) {
      writeFallbackItems(recovered);
    }
    return sortPendingItems(recovered);
  }

  return rawItems;
}

export async function upsertPendingAttendanceItem(
  item: PendingAttendanceItem
): Promise<PendingAttendanceItem[]> {
  const db = await openOutboxDb();
  if (!db) {
    const existing = readFallbackItems().filter((x) => x.id !== item.id);
    const next = sortPendingItems([item, ...existing]);
    writeFallbackItems(next);
    return next;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  return getPendingAttendanceItems();
}

export async function removePendingAttendanceItem(
  id: string
): Promise<PendingAttendanceItem[]> {
  const db = await openOutboxDb();
  if (!db) {
    const next = readFallbackItems().filter((x) => x.id !== id);
    writeFallbackItems(next);
    return sortPendingItems(next);
  }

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

  return getPendingAttendanceItems();
}

export function buildOptimisticLogFromPending(
  item: PendingAttendanceItem
): AttendanceLog {
  const cleanTidakHadir: Record<string, AbsenceValue> = {};
  for (const [sid, rawCode] of Object.entries(item.payload.tidak_hadir || {})) {
    const normalized = normalizeAbsenceValue(rawCode);
    if (normalized) {
      cleanTidakHadir[sid] = normalized;
    }
  }
  const previewUrl =
    item.pendingPhoto?.imageDataUrl || item.payload.foto_url || '';
  const previewThumb =
    item.pendingPhoto?.thumbDataUrl ||
    item.payload.foto_thumb ||
    previewUrl;

  return {
    ...item.payload,
    id: item.id,
    tidak_hadir: cleanTidakHadir,
    absent_ids: Object.keys(cleanTidakHadir),
    foto_url: previewUrl,
    foto_thumb: previewThumb,
    pending_sync: true,
  };
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  if (!err) return false;

  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'auth/network-request-failed'
  ) {
    return true;
  }

  if (err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('permission') ||
    msg.includes('missing or insufficient') ||
    msg.includes('invalid')
  ) {
    return false;
  }

  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('waktu unggah foto habis') ||
    msg.includes('gagal mengunggah foto ke google drive') ||
    msg.includes('load failed') ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('http 5') ||
    msg.includes('http 408') ||
    msg.includes('http 429')
  );
}

/**
 * Local-First Outbox submission:
 * - In Local Simulation Mode: saves directly to localStorage.
 * - In Online Mode (whether online or offline): ALWAYS persists full payload + compressed HD photo
 *   into IndexedDB outbox first (< 20ms) and returns an optimistic log immediately so the modal
 *   closes without waiting for slow signals; background queue sync uploads it automatically.
 */
export async function submitAttendanceWithOfflineSupport(
  input: AttendanceSubmitInput
): Promise<AttendanceSubmitResult> {
  if (input.payload.tanggal > getLocalDateString()) {
    throw new Error('Absensi tidak dapat disimpan untuk tanggal yang belum tiba.');
  }
  const deterministicId = `${input.payload.tanggal}_${input.payload.schedule_id}`;

  if (!isOnlineMode()) {
    const localFotoUrl =
      input.pendingPhoto?.imageDataUrl || input.payload.foto_url || '';
    const localThumbUrl =
      input.pendingPhoto?.thumbDataUrl ||
      input.payload.foto_thumb ||
      localFotoUrl;
    const saved = await saveAttendanceLog(
      {
        ...input.payload,
        foto_url: localFotoUrl,
        foto_thumb: localThumbUrl,
      },
      {
        hadPreviousAbsences: input.hadPreviousAbsences,
        hadPreviousJournal: input.hadPreviousJournal,
        journalInternalNote: input.journalInternalNote,
        participantCount: input.participantCount,
      }
    );
    return { log: saved, queuedOffline: false };
  }

  // If teacher edited a still-queued session without re-taking the photo, preserve the queued HD photo
  // so it still gets uploaded to Google Drive instead of writing a data URL into Firestore.
  let resolvedPendingPhoto = input.pendingPhoto;
  let resolvedFotoUrl = input.payload.foto_url || '';
  let resolvedFotoThumb = input.payload.foto_thumb || '';

  const existingQueued = await getSinglePendingAttendanceItem(deterministicId);
  if (
    !resolvedPendingPhoto &&
    existingQueued?.pendingPhoto &&
    (!resolvedFotoUrl ||
      resolvedFotoUrl === existingQueued.pendingPhoto.imageDataUrl)
  ) {
    resolvedPendingPhoto = existingQueued.pendingPhoto;
    resolvedFotoUrl = '';
    resolvedFotoThumb = '';
  }

  const nextRevision = Math.max(
    Date.now(),
    (existingQueued?.revision ?? 0) + 1
  );

  const item: PendingAttendanceItem = {
    id: deterministicId,
    activityName: input.activityName,
    payload: {
      ...input.payload,
      foto_url: resolvedFotoUrl,
      foto_thumb: resolvedFotoThumb,
      waktu_kirim: input.payload.waktu_kirim || getLocalDateTimeString(),
    },
    pendingPhoto: resolvedPendingPhoto,
    revision: nextRevision,
    hadPreviousAbsences: Boolean(
      input.hadPreviousAbsences || existingQueued?.hadPreviousAbsences
    ),
    hadPreviousJournal: Boolean(
      input.hadPreviousJournal || existingQueued?.hadPreviousJournal
    ),
    journalInternalNote:
      input.journalInternalNote !== undefined
        ? input.journalInternalNote
        : existingQueued?.journalInternalNote,
    participantCount:
      input.participantCount !== undefined
        ? input.participantCount
        : existingQueued?.participantCount,
    forceOverwrite: Boolean(
      input.forceOverwrite || existingQueued?.forceOverwrite
    ),
    status: 'pending',
    queuedAt: getLocalDateTimeString(),
    attempts: 0,
    retryable: true,
    nextRetryAt: undefined,
    lastError: undefined,
    conflictInfo: undefined,
  };

  await upsertPendingAttendanceItem(item);
  const optimisticLog = buildOptimisticLogFromPending(item);
  upsertPendingLogInLocalCache(optimisticLog);
  upsertPendingJournalInLocalCache(optimisticLog, item.journalInternalNote);
  return { log: optimisticLog, queuedOffline: true };
}

export interface OutboxSyncSummary {
  syncedLogs: AttendanceLog[];
  conflictCount: number;
  failedCount: number;
  remainingItems: PendingAttendanceItem[];
}

let inFlightSync: Promise<OutboxSyncSummary> | null = null;
let activeSyncRuns = 0;

/**
 * Drains queued attendance items sequentially in the background with:
 * - Single-flight lock + catch-up sweep for newly saved items arriving mid-upload
 * - Monotonic revision guard so a slow upload never deletes a newer teacher edit
 * - 1-doc conflict guard (prevents silently overwriting an Admin or Badal entry)
 * - Progressive backoff metadata on transient weak-signal errors
 * - Drive photo upload -> Firestore save -> IndexedDB cleanup
 */
export async function syncPendingAttendanceQueue(options?: {
  forceOverwriteId?: string;
  onlyItemId?: string;
  /** When true, only retries failed items whose nextRetryAt is due (plus all fresh 'pending' items) */
  onlyDueRetries?: boolean;
  onProgress?: (items: PendingAttendanceItem[]) => void;
  onItemSynced?: (log: AttendanceLog) => void;
}): Promise<OutboxSyncSummary> {
  if (!isOnlineMode()) {
    const remaining = await getPendingAttendanceItems();
    return {
      syncedLogs: [],
      conflictCount: 0,
      failedCount: 0,
      remainingItems: remaining,
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const remaining = await getPendingAttendanceItems();
    return {
      syncedLogs: [],
      conflictCount: 0,
      failedCount: 0,
      remainingItems: remaining,
    };
  }

  if (inFlightSync && !options?.forceOverwriteId && !options?.onlyItemId) {
    return inFlightSync;
  }

  const run = async (): Promise<OutboxSyncSummary> => {
    activeSyncRuns += 1;
    const syncedLogs: AttendanceLog[] = [];
    let conflictCount = 0;
    let failedCount = 0;
    const attemptedRevisions = new Map<string, number>();

    try {
      const maxPasses = options?.onlyItemId || options?.forceOverwriteId ? 1 : 6;

      for (let pass = 0; pass < maxPasses; pass++) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          break;
        }

        const allItems = await getPendingAttendanceItems();
        const now = Date.now();
        const targetItems = options?.onlyItemId
          ? allItems.filter((i) => i.id === options.onlyItemId)
          : allItems.filter((item) => {
              const rev = item.revision ?? 0;
              if (attemptedRevisions.get(item.id) === rev) {
                return false;
              }
              if (item.status === 'conflict') {
                return options?.forceOverwriteId === item.id;
              }
              if (item.status === 'pending') {
                return true;
              }
              if (item.status === 'failed') {
                if (pass > 0) return false; // only retry failed on first pass of this run
                if (options?.onlyDueRetries) {
                  return (
                    item.retryable !== false &&
                    (!item.nextRetryAt || item.nextRetryAt <= now)
                  );
                }
                return true;
              }
              return false;
            });

        if (targetItems.length === 0) {
          break;
        }

        for (const item of targetItems) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            break;
          }

          const itemRevision = item.revision ?? 0;
          attemptedRevisions.set(item.id, itemRevision);

          const syncingItem: PendingAttendanceItem = {
            ...item,
            status: 'syncing',
            lastError: undefined,
            nextRetryAt: undefined,
          };
          const updatedList = await upsertPendingAttendanceItem(syncingItem);
          options?.onProgress?.(updatedList);

          try {
            // 1. 1-Doc Conflict Check before writing (skipped on explicit force overwrite / Guru Asli takeover)
            if (options?.forceOverwriteId !== item.id && !item.forceOverwrite) {
              const db = getFirebaseDb();
              const existingSnap = await getDoc(
                doc(db, 'attendance_logs', item.id)
              );
              if (existingSnap.exists()) {
                const existingData = existingSnap.data() as Record<
                  string,
                  unknown
                >;
                const existingPengisiId = String(
                  existingData.guru_pengisi_id || ''
                );
                if (
                  existingPengisiId &&
                  existingPengisiId !== item.payload.guru_pengisi_id
                ) {
                  const latestBeforeConflict =
                    await getSinglePendingAttendanceItem(item.id);
                  if (
                    latestBeforeConflict &&
                    (latestBeforeConflict.revision ?? 0) > itemRevision
                  ) {
                    continue;
                  }
                  const conflictItem: PendingAttendanceItem = {
                    ...item,
                    status: 'conflict',
                    attempts: item.attempts + 1,
                    retryable: false,
                    nextRetryAt: undefined,
                    lastError: undefined,
                    conflictInfo: {
                      existingPengisiId,
                      existingPengisiNama: String(
                        existingData.guru_pengisi_nama || existingPengisiId
                      ),
                      existingWaktuKirim: String(
                        existingData.waktu_kirim || ''
                      ),
                    },
                  };
                  const listAfterConflict =
                    await upsertPendingAttendanceItem(conflictItem);
                  options?.onProgress?.(listAfterConflict);
                  conflictCount++;
                  continue;
                }
              }
            }

            // 2. Upload pending photo to Google Drive (if any)
            let finalFotoUrl = item.payload.foto_url || '';
            let finalThumbUrl = item.payload.foto_thumb || '';
            const hasAppsScriptEndpoint = APPS_SCRIPT_URL.trim().length > 0;

            if (item.pendingPhoto) {
              if (hasAppsScriptEndpoint) {
                const uploaded = await uploadPhotoToAppsScript(
                  item.pendingPhoto.imageDataUrl,
                  item.pendingPhoto.fileName,
                  item.pendingPhoto.monthFolder
                );
                if (
                  !uploaded.uploadedToDrive ||
                  !uploaded.fotoUrl ||
                  uploaded.fotoUrl.startsWith('data:')
                ) {
                  throw new Error(
                    'Gagal mengunggah foto ke Google Drive (koneksi belum stabil). Foto tetap aman di antrean perangkat dan akan dicoba ulang otomatis.'
                  );
                }
                finalFotoUrl = uploaded.fotoUrl;
                finalThumbUrl = uploaded.thumbUrl;
              } else {
                finalFotoUrl = item.pendingPhoto.imageDataUrl;
                finalThumbUrl = deriveDriveThumbnailUrl(
                  item.pendingPhoto.imageDataUrl,
                  item.pendingPhoto.thumbDataUrl
                );
              }
            }

            // Hard guard: never let base64 data:image/... leak into Firestore when Google Drive endpoint is configured
            if (
              hasAppsScriptEndpoint &&
              (finalFotoUrl.startsWith('data:') ||
                finalThumbUrl.startsWith('data:'))
            ) {
              throw new Error(
                'Gagal mengunggah foto ke Google Drive (string base64 diblokir agar tidak memenuhi Firestore). Akan dicoba ulang otomatis.'
              );
            }

            // 3. Save deterministic log to Firestore
            const savedLog = await saveAttendanceLog(
              {
                ...item.payload,
                foto_url: finalFotoUrl,
                foto_thumb: finalThumbUrl,
              },
              {
                hadPreviousAbsences:
                  item.hadPreviousAbsences !== undefined
                    ? item.hadPreviousAbsences
                    : true,
                hadPreviousJournal: item.hadPreviousJournal,
                journalInternalNote: item.journalInternalNote,
                participantCount: item.participantCount,
              }
            );

            // 4. Revision guard: only remove from IndexedDB if teacher did not save a newer edit mid-upload
            const latestAfterSave = await getSinglePendingAttendanceItem(
              item.id
            );
            if (
              latestAfterSave &&
              (latestAfterSave.revision ?? 0) > itemRevision
            ) {
              // Newer edit arrived during upload — keep it in queue for next pass!
              const currentList = await getPendingAttendanceItems();
              options?.onProgress?.(currentList);
              continue;
            }

            const listAfterRemove = await removePendingAttendanceItem(item.id);
            options?.onProgress?.(listAfterRemove);
            options?.onItemSynced?.(savedLog);
            syncedLogs.push(savedLog);
          } catch (err) {
            // If teacher already saved a newer revision while this attempt failed, don't clobber the newer edit
            const latestOnError = await getSinglePendingAttendanceItem(item.id);
            if (
              latestOnError &&
              (latestOnError.revision ?? 0) > itemRevision
            ) {
              const currentList = await getPendingAttendanceItems();
              options?.onProgress?.(currentList);
              continue;
            }

            const retryable = isLikelyNetworkError(err);
            const nextAttempts = item.attempts + 1;
            const message =
              err instanceof Error
                ? err.message
                : 'Gagal mengirim ke server. Akan dicoba ulang otomatis saat sinyal stabil.';

            const failedItem: PendingAttendanceItem = {
              ...item,
              status: 'failed',
              attempts: nextAttempts,
              retryable,
              nextRetryAt: retryable
                ? Date.now() + computeRetryBackoffMs(nextAttempts)
                : undefined,
              lastError: message,
            };
            const listAfterFail = await upsertPendingAttendanceItem(failedItem);
            options?.onProgress?.(listAfterFail);
            failedCount++;
          }
        }
      }

      const remainingItems = await getPendingAttendanceItems();
      const totalConflicts = remainingItems.filter(
        (i) => i.status === 'conflict'
      ).length;
      return {
        syncedLogs,
        conflictCount: Math.max(conflictCount, totalConflicts),
        failedCount,
        remainingItems,
      };
    } finally {
      activeSyncRuns = Math.max(0, activeSyncRuns - 1);
    }
  };

  if (!options?.forceOverwriteId && !options?.onlyItemId) {
    inFlightSync = run().finally(() => {
      inFlightSync = null;
    });
    return inFlightSync;
  }

  return run();
}
