import React from 'react';
import {
  AlertTriangle,
  Camera,
  CloudUpload,
  Download,
  Loader2,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { PendingAttendanceItem } from '../types';
import { UNIT_LABELS } from '../utils/dateUtils';

interface NetworkStatusBadgeProps {
  isOnline: boolean;
  pendingCount: number;
  variant?: 'compact' | 'sidebar';
  onOpenQueue?: () => void;
}

export const NetworkStatusBadge: React.FC<NetworkStatusBadgeProps> = ({
  isOnline,
  pendingCount,
  variant = 'compact',
  onOpenQueue,
}) => {
  const hasPending = pendingCount > 0;

  if (variant === 'sidebar') {
    const content = (
      <>
        <span className="inline-flex items-center gap-2 min-w-0">
          {isOnline ? (
            <Wifi className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
          ) : (
            <WifiOff className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          )}
          <span className="truncate">
            {isOnline ? 'Online' : 'Offline'}
          </span>
        </span>
        {hasPending ? (
          <span className="font-mono text-[11px] font-semibold tabular-nums text-amber-800 shrink-0">
            {pendingCount} antrean
          </span>
        ) : (
          <span
            className={`text-[11px] font-medium shrink-0 ${
              isOnline ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {isOnline ? 'Terhubung' : 'Mode Cache'}
          </span>
        )}
      </>
    );

    const baseClasses = `w-full min-h-[40px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 transition-colors ${
      !isOnline || hasPending
        ? 'border-amber-200 bg-amber-50/90 text-amber-900 hover:bg-amber-100/70'
        : 'border-emerald-200/80 bg-emerald-50/60 text-emerald-900'
    }`;

    if (hasPending && onOpenQueue) {
      return (
        <button
          type="button"
          onClick={onOpenQueue}
          className={`${baseClasses} cursor-pointer`}
        >
          {content}
        </button>
      );
    }

    return <div className={baseClasses}>{content}</div>;
  }

  // Compact header badge for mobile top bar
  const compactClasses = `min-h-[34px] px-2.5 rounded-xl border text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
    !isOnline
      ? 'border-amber-300 bg-amber-50 text-amber-900'
      : hasPending
      ? 'border-amber-200 bg-amber-50 text-amber-900'
      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
  }`;

  const inner = (
    <>
      {isOnline ? (
        <Wifi className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
      ) : (
        <WifiOff className="w-3.5 h-3.5 text-amber-700 shrink-0" />
      )}
      <span>{isOnline ? 'Online' : 'Offline'}</span>
      {hasPending && (
        <span className="font-mono tabular-nums text-amber-800">
          · {pendingCount}
        </span>
      )}
    </>
  );

  if (hasPending && onOpenQueue) {
    return (
      <button
        type="button"
        onClick={onOpenQueue}
        aria-label={`Status ${isOnline ? 'Online' : 'Offline'}, ${pendingCount} absensi tertunda`}
        className={`${compactClasses} cursor-pointer`}
      >
        {inner}
      </button>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      className={compactClasses}
    >
      {inner}
    </span>
  );
};

interface OfflineQueueBannerProps {
  isOnline: boolean;
  pendingItems: PendingAttendanceItem[];
  syncingQueue: boolean;
  onSyncNow: () => void;
  onOpenQueue: () => void;
}

export const OfflineQueueBanner: React.FC<OfflineQueueBannerProps> = ({
  isOnline,
  pendingItems,
  syncingQueue,
  onSyncNow,
  onOpenQueue,
}) => {
  const pendingCount = pendingItems.length;
  if (isOnline && pendingCount === 0) {
    return null;
  }

  const conflictCount = pendingItems.filter(
    (item) => item.status === 'conflict'
  ).length;
  const failedCount = pendingItems.filter(
    (item) => item.status === 'failed'
  ).length;
  const nonRetryableFailedCount = pendingItems.filter(
    (item) => item.status === 'failed' && item.retryable === false
  ).length;
  const syncableCount = pendingItems.filter(
    (item) => item.status !== 'conflict'
  ).length;

  // Compact calm bar during normal online background upload (auto-hides once queue reaches 0)
  if (isOnline && conflictCount === 0 && failedCount === 0 && pendingCount > 0) {
    return (
      <section
        role="status"
        aria-live="polite"
        className="rounded-2xl border border-emerald-200 bg-emerald-50/90 px-4 py-2.5 flex items-center justify-between gap-3 text-emerald-950"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Loader2 className="w-4 h-4 text-emerald-700 animate-spin shrink-0" />
          <div className="text-xs sm:text-sm font-medium leading-snug truncate">
            {syncingQueue
              ? `Mengunggah ${pendingCount} absensi di latar belakang...`
              : `${pendingCount} absensi tersimpan di perangkat · Menyiapkan unggahan...`}
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenQueue}
          className="min-h-[36px] px-3 rounded-xl border border-emerald-200 bg-white hover:bg-emerald-50 text-xs font-semibold text-emerald-800 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          Lihat ({pendingCount})
        </button>
      </section>
    );
  }

  const isAlertTone =
    conflictCount > 0 || (isOnline && nonRetryableFailedCount > 0);

  return (
    <section
      role="status"
      aria-live="polite"
      className={`rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
        isAlertTone
          ? 'border-rose-200 bg-rose-50/85 text-rose-950'
          : 'border-amber-200 bg-amber-50/90 text-amber-950'
      }`}
    >
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
            isAlertTone
              ? 'bg-rose-100 text-rose-700'
              : 'bg-amber-100 text-amber-800'
          }`}
        >
          {!isOnline ? (
            <WifiOff className="w-4 h-4" />
          ) : isAlertTone ? (
            <AlertTriangle className="w-4 h-4" />
          ) : (
            <CloudUpload className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-semibold leading-snug">
            {!isOnline
              ? pendingCount > 0
                ? `Sedang Offline · ${pendingCount} absensi aman di perangkat`
                : 'Sedang Offline · Menggunakan data cache perangkat'
              : conflictCount > 0
              ? `${conflictCount} absensi tertunda perlu konfirmasi bentrok`
              : nonRetryableFailedCount > 0
              ? `${nonRetryableFailedCount} absensi gagal dikirim dan perlu diperiksa`
              : `${pendingCount} absensi aman di perangkat · Menunggu sinyal stabil`}
          </div>
          <p
            className={`text-xs leading-relaxed ${
              isAlertTone ? 'text-rose-800' : 'text-amber-800'
            }`}
          >
            {!isOnline
              ? 'Absensi dan foto yang Anda simpan aman di perangkat, lalu otomatis terunggah saat koneksi kembali online.'
              : conflictCount > 0
              ? 'Sebagian sesi sudah diisi pengurus/guru lain di server. Buka rincian antrean untuk memilih tetap kirim atau hapus.'
              : nonRetryableFailedCount > 0
              ? 'Periksa detail galat pada rincian antrean atau coba kirim ulang secara manual.'
              : 'Sinyal sedang lemah. Sistem akan mencoba kirim ulang otomatis berkala, atau ketuk Kirim Sekarang.'}
          </p>
        </div>
      </div>

      {pendingCount > 0 && (
        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <button
            type="button"
            onClick={onOpenQueue}
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 whitespace-nowrap transition-colors cursor-pointer"
          >
            Lihat Antrean ({pendingCount})
          </button>
          {isOnline && syncableCount > 0 && (
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncingQueue}
              className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-60 cursor-pointer"
            >
              {syncingQueue ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{syncingQueue ? 'Mengirim...' : 'Kirim Sekarang'}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
};

interface OfflineQueueModalProps {
  isOpen: boolean;
  isOnline: boolean;
  pendingItems: PendingAttendanceItem[];
  syncingQueue: boolean;
  currentUserUid?: string;
  isAdmin?: boolean;
  onClose: () => void;
  onSyncAll: () => void;
  onExportCsv?: () => void;
  onRetryItem: (itemId: string) => void;
  onForceOverwriteItem: (itemId: string) => void;
  onDiscardItem: (itemId: string) => void;
}

export const OfflineQueueModal: React.FC<OfflineQueueModalProps> = ({
  isOpen,
  isOnline,
  pendingItems,
  syncingQueue,
  currentUserUid,
  isAdmin = false,
  onClose,
  onSyncAll,
  onExportCsv,
  onRetryItem,
  onForceOverwriteItem,
  onDiscardItem,
}) => {
  if (!isOpen) return null;

  const syncableCount = pendingItems.filter(
    (item) => item.status !== 'conflict'
  ).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-queue-modal-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-slate-300" />
        </div>

        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="offline-queue-modal-title"
              className="text-base font-bold text-slate-900"
            >
              Antrean Absensi Perangkat ({pendingItems.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isOnline
                ? 'Perangkat online — data & foto di bawah siap dikirim ke Drive dan Firestore.'
                : 'Perangkat offline — data & foto aman tersimpan di memori perangkat.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup daftar antrean"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {pendingItems.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Tidak ada absensi tertunda. Semua data sudah tersinkron ke server.
            </div>
          ) : (
            pendingItems.map((item) => {
              const absentCount = Object.keys(
                item.payload.tidak_hadir || {}
              ).length;
              const isConflict = item.status === 'conflict';
              const isFailed = item.status === 'failed';
              const isSyncing = item.status === 'syncing';
              const canForceOverwrite =
                isAdmin ||
                Boolean(
                  currentUserUid &&
                    item.payload.guru_terjadwal_id === currentUserUid
                );

              return (
                <div
                  key={item.id}
                  className={`rounded-2xl border p-4 space-y-3 ${
                    isConflict || isFailed
                      ? 'border-rose-200 bg-rose-50/40'
                      : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs text-slate-500 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span>{item.payload.tanggal}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {item.payload.unit === 'semua'
                            ? 'Putra & Putri (Gabungan)'
                            : item.payload.unit
                            ? `Unit ${UNIT_LABELS[item.payload.unit]}`
                            : 'Pesantren'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Simpan {item.queuedAt.slice(11, 16) || item.queuedAt} WIB</span>
                      </div>
                      <div className="text-sm font-bold text-slate-900">
                        {item.activityName} — {item.payload.target_grup}
                      </div>
                      <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>
                          {absentCount === 0
                            ? 'Semua hadir'
                            : `${absentCount} santri tidak hadir`}
                        </span>
                        {item.pendingPhoto && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <Camera className="w-3.5 h-3.5" />
                              Foto HD siap unggah
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {item.pendingPhoto?.thumbDataUrl && (
                      <img
                        src={item.pendingPhoto.thumbDataUrl}
                        alt={`Pratinjau foto ${item.payload.target_grup}`}
                        className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0"
                      />
                    )}
                  </div>

                  {/* Status row */}
                  {isSyncing && (
                    <div className="text-xs font-medium text-emerald-800 flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>Mengunggah foto &amp; menyimpan ke server...</span>
                    </div>
                  )}

                  {isFailed && (
                    <div
                      className={`text-xs leading-relaxed ${
                        item.retryable === false
                          ? 'text-rose-800'
                          : 'text-amber-900'
                      }`}
                    >
                      <strong>
                        {item.retryable === false
                          ? 'Gagal mengirim:'
                          : 'Menunggu sinyal stabil (coba ulang otomatis):'}
                      </strong>{' '}
                      {item.lastError || 'Koneksi terputus saat mengirim.'}
                    </div>
                  )}

                  {isConflict && item.conflictInfo && (
                    <div className="rounded-xl border border-rose-200 bg-white px-3 py-2.5 text-xs text-rose-900 leading-relaxed space-y-1">
                      <div className="font-semibold flex items-center gap-1.5 text-rose-800">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Sesi ini sudah diisi di server</span>
                      </div>
                      <p className="text-slate-600">
                        Diisi oleh{' '}
                        <strong className="text-slate-900">
                          {item.conflictInfo.existingPengisiNama}
                        </strong>
                        {item.conflictInfo.existingWaktuKirim
                          ? ` pada ${item.conflictInfo.existingWaktuKirim} WIB`
                          : ''}
                        .{' '}
                        {canForceOverwrite
                          ? 'Pilih tindakan di bawah agar tidak saling menimpa tanpa sengaja.'
                          : 'Sesi sudah diisi sebelumnya — hanya Guru Asli atau Admin yang berwenang menimpa data server.'}
                      </p>
                    </div>
                  )}

                  {/* Per-item Actions */}
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {isConflict ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onDiscardItem(item.id)}
                          disabled={syncingQueue}
                          className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Batalkan / Ikuti Data Server</span>
                        </button>
                        {canForceOverwrite && (
                          <button
                            type="button"
                            onClick={() => onForceOverwriteItem(item.id)}
                            disabled={!isOnline || syncingQueue}
                            className="min-h-[40px] px-3 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            <CloudUpload className="w-3.5 h-3.5" />
                            <span>Timpa Data Server</span>
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onDiscardItem(item.id)}
                          disabled={isSyncing}
                          className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Batalkan</span>
                        </button>
                        {isOnline && (
                          <button
                            type="button"
                            onClick={() => onRetryItem(item.id)}
                            disabled={syncingQueue || isSyncing}
                            className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>{isFailed ? 'Coba Lagi' : 'Kirim'}</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div>
            {pendingItems.length > 0 && onExportCsv && (
              <button
                type="button"
                onClick={onExportCsv}
                className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span>Unduh CSV</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
            >
              Tutup
            </button>
            {isOnline && syncableCount > 0 && (
              <button
                type="button"
                onClick={onSyncAll}
                disabled={syncingQueue}
                className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60 cursor-pointer"
              >
                {syncingQueue ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                <span>
                  {syncingQueue
                    ? 'Mengirim Antrean...'
                    : `Kirim Semua (${syncableCount})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
