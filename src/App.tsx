import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  ClipboardCheck,
  Database,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  UserSearch,
  X,
} from 'lucide-react';
import { AttendanceModal } from './components/AttendanceModal';
import { GuruScheduleTab } from './components/GuruScheduleTab';
import {
  KehadiranTab,
  type KehadiranJumpTarget,
} from './components/KehadiranTab';
import { LoginView } from './components/LoginView';
import {
  NetworkStatusBadge,
  OfflineQueueBanner,
  OfflineQueueModal,
} from './components/OfflineStatusUI';
import { PhotoLightboxModal } from './components/PhotoLightboxModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  addMasterActivity,
  addMasterSchedule,
  addMasterUser,
  addScheduleOverride,
  addScheduleOverridesBatch,
  deleteAttendanceLog,
  deleteMasterActivity,
  deleteMasterSchedule,
  deleteMasterUser,
  deleteScheduleOverride,
  deleteScheduleOverridesBatch,
  fetchAttendanceByDate,
  fetchGuruAttendanceByDate,
  fetchScheduleOverrides,
  fetchSingleScheduleLogForGuru,
  logoutUser,
  removePendingLogFromLocalCache,
  restoreSession,
  saveMasterConfig,
  saveStudentsBundle,
  seedInitialMasterToFirestore,
  sendUserPasswordReset,
  syncMasterData,
  toggleArchiveMasterActivity,
  toggleArchiveMasterSchedule,
  toggleMasterUserStatus,
  updateMasterActivity,
  updateMasterSchedule,
  updateMasterUser,
  type UpdateMasterUserInput,
} from './services/dataService';
import { isOnlineMode } from './services/firebaseClient';
import {
  buildOptimisticLogFromPending,
  getPendingAttendanceItems,
  removePendingAttendanceItem,
  submitAttendanceWithOfflineSupport,
  syncPendingAttendanceQueue,
} from './services/offlineOutbox';
import type {
  Activity,
  AdminSection,
  AppTab,
  AttendanceLog,
  AttendanceSubmitInput,
  AttendanceSubmitResult,
  MasterConfigBundle,
  MasterDataBundle,
  PendingAttendanceItem,
  Schedule,
  ScheduleOverride,
  Student,
  UnitFilter,
  UserProfile,
} from './types';
import {
  buildPendingQueueCsv,
  isScheduleWithinEffectiveDates,
} from './utils/attendanceUtils';
import {
  getLocalDateString,
  isScheduleActiveOnDate,
  UNIT_LABELS,
} from './utils/dateUtils';
import { getSavedWaliSession } from './utils/waliSessionStorage';

const AdminJournalRecapPanel = React.lazy(() =>
  import('./components/admin/AdminJournalRecapPanel').then((m) => ({
    default: m.AdminJournalRecapPanel,
  }))
);
const AdminMasterTab = React.lazy(() =>
  import('./components/AdminMasterTab').then((m) => ({
    default: m.AdminMasterTab,
  }))
);
const AdminMonitorTab = React.lazy(() =>
  import('./components/AdminMonitorTab').then((m) => ({
    default: m.AdminMonitorTab,
  }))
);
const AdminOverridesTab = React.lazy(() =>
  import('./components/AdminOverridesTab').then((m) => ({
    default: m.AdminOverridesTab,
  }))
);
const AdminStudentCheckTab = React.lazy(() =>
  import('./components/AdminStudentCheckTab').then((m) => ({
    default: m.AdminStudentCheckTab,
  }))
);
const WaliSantriView = React.lazy(() =>
  import('./components/WaliSantriView').then((m) => ({
    default: m.WaliSantriView,
  }))
);

const LazyTabFallback: React.FC<{ label?: string }> = ({
  label = 'Memuat halaman...',
}) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-8 flex items-center justify-center gap-2.5 text-sm text-slate-500">
    <Loader2 className="w-4 h-4 animate-spin text-emerald-700 shrink-0" />
    <span>{label}</span>
  </div>
);

interface ActiveModalState {
  tanggal: string;
  schedule: Schedule;
  activity: Activity;
  existingLog?: AttendanceLog;
  isBadal: boolean;
}

export default function App() {
  const online = isOnlineMode();
  const isBrowserOnline = useOnlineStatus();
  const [today] = useState(() => getLocalDateString());

  // Session state & optional public Wali Santri link mode (?wali=1&nis=...&pin=...&periode=...&from=...&to=...)
  const [authChecking, setAuthChecking] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [waliLinkState, setWaliLinkState] = useState<{
    active: boolean;
    fromUrlLink: boolean;
    initialNis: string;
    initialPin: string;
    initialPeriod: 'semua' | 'hari' | 'rentang' | '';
    initialFrom: string;
    initialTo: string;
  }>(() => {
    if (typeof window === 'undefined') {
      return {
        active: false,
        fromUrlLink: false,
        initialNis: '',
        initialPin: '',
        initialPeriod: '',
        initialFrom: '',
        initialTo: '',
      };
    }
    const params = new URLSearchParams(window.location.search);
    const nis = (params.get('nis') || '').trim();
    const pin = (params.get('pin') || '').trim();
    const rawPeriod = (params.get('periode') || '').trim().toLowerCase();
    const initialPeriod: 'semua' | 'hari' | 'rentang' | '' =
      rawPeriod === 'semua' || rawPeriod === 'hari' || rawPeriod === 'rentang'
        ? rawPeriod
        : '';
    const rawFrom = (params.get('from') || '').trim();
    const rawTo = (params.get('to') || '').trim();
    const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
    const initialFrom = isoDatePattern.test(rawFrom) ? rawFrom : '';
    const initialTo = isoDatePattern.test(rawTo) ? rawTo : '';
    const isWali = params.get('wali') === '1' || nis.length > 0;
    return {
      active: isWali,
      fromUrlLink: isWali,
      initialNis: nis,
      initialPin: pin,
      initialPeriod,
      initialFrom,
      initialTo,
    };
  });

  // Streamlined Navigation:
  // - Guru (3 tabs): 'kehadiran' | 'jadwal' | 'santri'
  // - Admin (4 tabs): 'kehadiran' | 'jadwal' | 'santri' | 'admin'
  const [activeTab, setActiveTab] = useState<AppTab>('kehadiran');
  const [adminSection, setAdminSection] = useState<AdminSection>('pantauan');
  const [unitFilter, setUnitFilter] = useState<UnitFilter>('semua');
  const [kehadiranJump, setKehadiranJump] =
    useState<KehadiranJumpTarget | null>(null);

  // Master Data Bundle (cached in localStorage, synced via data_version)
  const [master, setMaster] = useState<MasterDataBundle | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Daily Operational Data
  const [scheduleDate, setScheduleDate] = useState<string>(today);
  const [scheduleLogs, setScheduleLogs] = useState<Record<string, AttendanceLog>>({});
  const [loadingScheduleLogs, setLoadingScheduleLogs] = useState(false);

  const [monitorDate, setMonitorDate] = useState<string>(today);
  const [monitorLogs, setMonitorLogs] = useState<Record<string, AttendanceLog>>({});
  const [loadingMonitorLogs, setLoadingMonitorLogs] = useState(false);
  const [overrides, setOverrides] = useState<ScheduleOverride[]>([]);

  // Offline Outbox Queue (IndexedDB-backed)
  const [pendingQueue, setPendingQueue] = useState<PendingAttendanceItem[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);

  // Modals & Toast
  const [attendanceModal, setAttendanceModal] = useState<ActiveModalState | null>(
    null
  );
  const [photoLightbox, setPhotoLightbox] = useState<{
    url: string;
    caption: string;
  } | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!logoutConfirmOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loggingOut) {
        setLogoutConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [logoutConfirmOpen, loggingOut]);

  // Hydrate pending offline queue from IndexedDB on mount
  const refreshPendingQueue = useCallback(async () => {
    const items = await getPendingAttendanceItems();
    setPendingQueue(items);
    return items;
  }, []);

  useEffect(() => {
    refreshPendingQueue();
  }, [refreshPendingQueue]);

  // Overlay queued offline attendance onto active date logs so teachers/admins
  // always see their locally queued sessions & photos immediately
  const mergedScheduleLogs = useMemo(() => {
    const relevant = pendingQueue.filter(
      (item) => item.payload.tanggal === scheduleDate
    );
    if (relevant.length === 0) return scheduleLogs;
    const next: Record<string, AttendanceLog> = { ...scheduleLogs };
    for (const item of relevant) {
      next[item.payload.schedule_id] = buildOptimisticLogFromPending(item);
    }
    return next;
  }, [scheduleLogs, pendingQueue, scheduleDate]);

  const mergedMonitorLogs = useMemo(() => {
    const relevant = pendingQueue.filter(
      (item) => item.payload.tanggal === monitorDate
    );
    if (relevant.length === 0) return monitorLogs;
    const next: Record<string, AttendanceLog> = { ...monitorLogs };
    for (const item of relevant) {
      next[item.payload.schedule_id] = buildOptimisticLogFromPending(item);
    }
    return next;
  }, [monitorLogs, pendingQueue, monitorDate]);

  // Combine already-loaded today logs in memory for Cek Kedisiplinan "Hari Ini" (0 extra reads)
  const todayLogsForStudentCheck = useMemo(() => {
    const combined: Record<string, AttendanceLog> = {};
    if (monitorDate === today) {
      Object.assign(combined, mergedMonitorLogs);
    }
    if (scheduleDate === today) {
      Object.assign(combined, mergedScheduleLogs);
    }
    return combined;
  }, [monitorDate, scheduleDate, today, mergedMonitorLogs, mergedScheduleLogs]);

  // 1. Restore session once on mount (Staff Auth > URL deep link > Saved Wali device session > Role Chooser)
  useEffect(() => {
    let active = true;
    restoreSession()
      .then((user) => {
        if (!active) return;
        setCurrentUser(user);
        if (user) {
          if (user.role === 'admin') {
            setActiveTab('admin');
            setAdminSection('pantauan');
          } else {
            setActiveTab('kehadiran');
          }
          return;
        }

        // No staff session: auto-restore saved Wali Santri session unless an explicit URL link is already active
        setWaliLinkState((prev) => {
          if (prev.fromUrlLink) return prev;
          const saved = getSavedWaliSession();
          if (!saved || saved.children.length === 0) return prev;
          const activeEntry =
            saved.children.find(
              (c) => c.nis.toLowerCase() === saved.activeNis.toLowerCase()
            ) || saved.children[0];
          return {
            active: true,
            fromUrlLink: false,
            initialNis: activeEntry.nis,
            initialPin: activeEntry.pin,
            initialPeriod: '',
            initialFrom: '',
            initialTo: '',
          };
        });
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 2. Load master data + active date logs + overrides when user logs in
  const loadWorkspaceData = useCallback(
    async (forceSync = false) => {
      if (forceSync && online && !isBrowserOnline) {
        showToast('Perangkat sedang offline. Menampilkan data cache terakhir.');
        return;
      }
      setSyncing(true);
      try {
        const isWaliWorkspace =
          waliLinkState.active || currentUser?.role === 'wali_santri';

        if (isWaliWorkspace) {
          // For Wali Santri: check version only (0 extra master reads if no schedule change)
          // and skip reading all-pondok daily attendance; WaliSantriView fetches ONLY its child's group
          // and caches it for the full day on the parent's device.
          const [syncRes, overrideList] = await Promise.all([
            syncMasterData(false, { skipUsers: true }),
            fetchScheduleOverrides(true),
          ]);
          setMaster(syncRes.bundle);
          setOverrides(overrideList);
          setScheduleLogs({});
          setMonitorLogs({});
          return;
        }

        const currentToday = getLocalDateString();
        const isScheduleFuture = scheduleDate > currentToday;
        const safeMonitorDate =
          monitorDate > currentToday ? currentToday : monitorDate;
        if (monitorDate > currentToday) {
          setMonitorDate(currentToday);
        }

        if (currentUser?.role === 'guru') {
          const [syncRes, overrideList] = await Promise.all([
            syncMasterData(false),
            fetchScheduleOverrides(!forceSync),
          ]);
          let logsForGuru: Record<string, AttendanceLog> = {};
          if (!isScheduleFuture) {
            const ownScheduleIds = syncRes.bundle.schedules
              .filter(
                (s) =>
                  s.guru_utama_id === currentUser.uid &&
                  isScheduleActiveOnDate(s.hari, scheduleDate) &&
                  isScheduleWithinEffectiveDates(s, scheduleDate)
              )
              .map((s) => s.id);
            logsForGuru = await fetchGuruAttendanceByDate({
              userId: currentUser.uid,
              tanggal: scheduleDate,
              ownScheduleIds,
              forceRefresh: forceSync,
            });
          }
          setMaster(syncRes.bundle);
          setOverrides(overrideList);
          setScheduleLogs(logsForGuru);
          setMonitorLogs({});
          if (forceSync) {
            showToast(
              online
                ? syncRes.fromCache
                  ? `Jadwal & santri tetap (v${syncRes.bundle.dataVersion}) · Absensi Anda diperbarui.`
                  : `Sinkronisasi selesai (versi data v${syncRes.bundle.dataVersion}).`
                : 'Data lokal berhasil disegarkan.'
            );
          }
          return;
        }

        const [syncRes, logsForSchedule, overrideList] = await Promise.all([
          syncMasterData(false),
          isScheduleFuture
            ? Promise.resolve<Record<string, AttendanceLog>>({})
            : fetchAttendanceByDate(scheduleDate),
          fetchScheduleOverrides(!forceSync),
        ]);
        setMaster(syncRes.bundle);
        setScheduleLogs(logsForSchedule);
        setOverrides(overrideList);
        if (safeMonitorDate === scheduleDate && !isScheduleFuture) {
          setMonitorLogs(logsForSchedule);
        } else {
          const mLogs = await fetchAttendanceByDate(safeMonitorDate);
          setMonitorLogs(mLogs);
        }
        if (forceSync) {
          showToast(
            online
              ? syncRes.fromCache
                ? `Data master tetap (v${syncRes.bundle.dataVersion}) · Pantauan absensi diperbarui.`
                : `Sinkronisasi selesai (versi data v${syncRes.bundle.dataVersion}).`
              : 'Data lokal berhasil disegarkan.'
          );
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Gagal menyinkronkan data dari server.'
        );
      } finally {
        setSyncing(false);
      }
    },
    [
      waliLinkState.active,
      currentUser?.role,
      currentUser?.uid,
      scheduleDate,
      monitorDate,
      online,
      isBrowserOnline,
      showToast,
    ]
  );

  useEffect(() => {
    if (!currentUser && !waliLinkState.active) return;
    loadWorkspaceData(false);
    // Intentionally triggered only when authenticated user or wali link portal activates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid, waliLinkState.active]);

  // 3. Fetch schedule logs when teacher/admin changes Tanggal filter in Jadwal Saya
  const handleScheduleDateChange = useCallback(
    async (nextDate: string) => {
      setScheduleDate(nextDate);
      if (nextDate > getLocalDateString()) {
        setScheduleLogs({});
        setLoadingScheduleLogs(false);
        return;
      }
      setLoadingScheduleLogs(true);
      try {
        if (currentUser?.role === 'guru' && master) {
          const ownIds = master.schedules
            .filter(
              (s) =>
                s.guru_utama_id === currentUser.uid &&
                isScheduleActiveOnDate(s.hari, nextDate) &&
                isScheduleWithinEffectiveDates(s, nextDate)
            )
            .map((s) => s.id);
          const logs = await fetchGuruAttendanceByDate({
            userId: currentUser.uid,
            tanggal: nextDate,
            ownScheduleIds: ownIds,
            forceRefresh: false,
          });
          setScheduleLogs(logs);
          return;
        }

        const logs = await fetchAttendanceByDate(nextDate);
        setScheduleLogs(logs);
        if (nextDate === monitorDate) {
          setMonitorLogs(logs);
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Gagal memuat absensi untuk tanggal tersebut.'
        );
      } finally {
        setLoadingScheduleLogs(false);
      }
    },
    [currentUser?.role, currentUser?.uid, master, monitorDate, showToast]
  );

  const currentUserUid = currentUser?.uid || '';
  const currentUserRole = currentUser?.role || '';

  const handleEnsureGuruScheduleLog = useCallback(
    async (tanggal: string, scheduleId: string) => {
      if (!currentUserUid || currentUserRole !== 'guru') return;
      if (tanggal > getLocalDateString()) return;
      try {
        const found = await fetchSingleScheduleLogForGuru({
          userId: currentUserUid,
          tanggal,
          scheduleId,
        });
        if (found && tanggal === scheduleDate) {
          setScheduleLogs((prev) => ({ ...prev, [scheduleId]: found }));
        }
      } catch {
        // silent fallback if offline/transient
      }
    },
    [currentUserUid, currentUserRole, scheduleDate]
  );

  const handleClosePhotoLightbox = useCallback(() => {
    setPhotoLightbox(null);
  }, []);

  const hasOpenAppModal = Boolean(
    logoutConfirmOpen || queueModalOpen || photoLightbox || attendanceModal
  );

  const handleCloseTopModal = useCallback(() => {
    if (logoutConfirmOpen) {
      if (!loggingOut) setLogoutConfirmOpen(false);
      return;
    }
    if (queueModalOpen) {
      setQueueModalOpen(false);
      return;
    }
    if (photoLightbox) {
      setPhotoLightbox(null);
      return;
    }
    if (attendanceModal) {
      setAttendanceModal(null);
    }
  }, [
    logoutConfirmOpen,
    loggingOut,
    queueModalOpen,
    photoLightbox,
    attendanceModal,
  ]);

  // 4. Fetch monitor logs when Admin changes monitorDate
  const refreshMonitorLogs = useCallback(
    async (dateStr: string) => {
      const currentToday = getLocalDateString();
      if (dateStr > currentToday) {
        showToast('Pantauan absensi maksimal sampai hari ini (WIB).');
        setMonitorDate(currentToday);
        setLoadingMonitorLogs(false);
        return;
      }
      setLoadingMonitorLogs(true);
      try {
        const logs = await fetchAttendanceByDate(dateStr);
        setMonitorLogs(logs);
        if (dateStr === scheduleDate) {
          setScheduleLogs(logs);
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Gagal memuat pantauan tanggal.'
        );
      } finally {
        setLoadingMonitorLogs(false);
      }
    },
    [scheduleDate, showToast]
  );

  const handleMonitorDateChange = (nextDate: string) => {
    const currentToday = getLocalDateString();
    if (nextDate > currentToday) {
      showToast('Pantauan absensi maksimal sampai hari ini (WIB).');
      setMonitorDate(currentToday);
      refreshMonitorLogs(currentToday);
      return;
    }
    setMonitorDate(nextDate);
    refreshMonitorLogs(nextDate);
  };

  // Auth Handlers
  const handleLoginSuccess = (user: UserProfile) => {
    setCurrentUser(user);
    if (user.role === 'admin') {
      setActiveTab('admin');
      setAdminSection('pantauan');
    } else {
      setActiveTab('kehadiran');
    }
  };

  const handleRequestLogout = () => {
    setLogoutConfirmOpen(true);
  };

  const handleConfirmLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutUser();
      setLogoutConfirmOpen(false);
      setCurrentUser(null);
      setMaster(null);
      setScheduleLogs({});
      setMonitorLogs({});
      setAttendanceModal(null);
    } finally {
      setLoggingOut(false);
    }
  };

  // Keep latest viewed dates in refs so background uploads finishing after a date/tab switch
  // still update the currently active view cleanly.
  const scheduleDateRef = useRef(scheduleDate);
  const monitorDateRef = useRef(monitorDate);
  useEffect(() => {
    scheduleDateRef.current = scheduleDate;
  }, [scheduleDate]);
  useEffect(() => {
    monitorDateRef.current = monitorDate;
  }, [monitorDate]);

  // Local-First Outbox Sync Handlers (Background Auto + Backoff Retry + Manual + Conflict Resolution)
  const handleSyncPendingQueue = useCallback(
    async (opts?: {
      manual?: boolean;
      onlyItemId?: string;
      forceOverwriteId?: string;
      onlyDueRetries?: boolean;
    }) => {
      if (!online) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (opts?.manual) {
          showToast(
            'Perangkat masih offline. Antrean akan otomatis dikirim saat koneksi tersedia.'
          );
        }
        return;
      }

      setSyncingQueue(true);
      try {
        const summary = await syncPendingAttendanceQueue({
          onlyItemId: opts?.onlyItemId,
          forceOverwriteId: opts?.forceOverwriteId,
          onlyDueRetries: opts?.onlyDueRetries,
          onProgress: (items) => setPendingQueue(items),
          onItemSynced: (syncedLog) => {
            if (syncedLog.tanggal === scheduleDateRef.current) {
              setScheduleLogs((prev) => ({
                ...prev,
                [syncedLog.schedule_id]: syncedLog,
              }));
            }
            if (syncedLog.tanggal === monitorDateRef.current) {
              setMonitorLogs((prev) => ({
                ...prev,
                [syncedLog.schedule_id]: syncedLog,
              }));
            }
          },
        });
        setPendingQueue(summary.remainingItems);

        if (summary.syncedLogs.length > 0 && summary.conflictCount === 0) {
          showToast(
            summary.syncedLogs.length === 1
              ? `Absensi ${summary.syncedLogs[0].target_grup} berhasil terunggah ke server.`
              : `${summary.syncedLogs.length} absensi berhasil terunggah ke server.`
          );
        } else if (summary.conflictCount > 0) {
          showToast(
            `${
              summary.syncedLogs.length > 0
                ? `${summary.syncedLogs.length} absensi terkirim · `
                : ''
            }${summary.conflictCount} sesi sudah diisi pengisi lain. Buka Lihat Antrean untuk memilih.`
          );
        } else if (summary.failedCount > 0 && opts?.manual) {
          showToast(
            'Pengiriman masih tertunda karena sinyal tidak stabil. Akan dicoba ulang otomatis.'
          );
        }
      } finally {
        setSyncingQueue(false);
      }
    },
    [online, showToast]
  );

  const handleDiscardPendingItem = useCallback(
    async (itemId: string) => {
      const target = pendingQueue.find((i) => i.id === itemId);
      const next = await removePendingAttendanceItem(itemId);
      setPendingQueue(next);
      if (target) {
        const sid = target.payload.schedule_id;
        removePendingLogFromLocalCache(target.payload.tanggal, sid);
        if (target.payload.tanggal === scheduleDate) {
          setScheduleLogs((prev) => {
            if (!prev[sid]?.pending_sync) return prev;
            const copy = { ...prev };
            delete copy[sid];
            return copy;
          });
        }
        if (target.payload.tanggal === monitorDate) {
          setMonitorLogs((prev) => {
            if (!prev[sid]?.pending_sync) return prev;
            const copy = { ...prev };
            delete copy[sid];
            return copy;
          });
        }
        // Pull fresh server version for that date if online
        if (isBrowserOnline && currentUser) {
          if (target.payload.tanggal === monitorDate && currentUser.role === 'admin') {
            refreshMonitorLogs(monitorDate);
          } else if (target.payload.tanggal === scheduleDate) {
            handleScheduleDateChange(scheduleDate);
          }
        }
      }
      showToast('Antrean sesi tersebut telah dihapus dari perangkat.');
    },
    [
      pendingQueue,
      scheduleDate,
      monitorDate,
      isBrowserOnline,
      currentUser,
      refreshMonitorLogs,
      handleScheduleDateChange,
      showToast,
    ]
  );

  const handleExportPendingQueueCsv = useCallback(() => {
    if (pendingQueue.length === 0) return;
    const csvContent = buildPendingQueueCsv({
      pendingItems: pendingQueue,
      activities: master?.activities || [],
      schedules: master?.schedules || [],
      students: master?.students || [],
      users: master?.users || [],
    });
    const todayStr = getLocalDateString();
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `antrean-absensi-offline-${todayStr}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(
      `${pendingQueue.length} sesi antrean offline berhasil diunduh ke CSV (antrean tetap tersimpan).`
    );
  }, [pendingQueue, master, showToast]);

  // 1) Immediate background upload for newly saved ('pending') items when online
  const hasFreshPending = useMemo(
    () => pendingQueue.some((item) => item.status === 'pending'),
    [pendingQueue]
  );

  useEffect(() => {
    if (
      !online ||
      !isBrowserOnline ||
      !currentUserUid ||
      currentUserRole === 'wali_santri' ||
      !hasFreshPending ||
      syncingQueue
    ) {
      return;
    }
    const timer = setTimeout(() => {
      handleSyncPendingQueue({ manual: false, onlyDueRetries: true });
    }, 250);
    return () => clearTimeout(timer);
  }, [
    online,
    isBrowserOnline,
    currentUserUid,
    currentUserRole,
    hasFreshPending,
    syncingQueue,
    handleSyncPendingQueue,
  ]);

  // 2) Progressive periodic auto-retry for weak-signal ('failed' & retryable) items
  const earliestNextRetryAt = useMemo(() => {
    let earliest: number | null = null;
    for (const item of pendingQueue) {
      if (item.status !== 'failed' || item.retryable === false) continue;
      const candidate = item.nextRetryAt ?? Date.now() + 15_000;
      if (earliest === null || candidate < earliest) {
        earliest = candidate;
      }
    }
    return earliest;
  }, [pendingQueue]);

  useEffect(() => {
    if (
      !online ||
      !isBrowserOnline ||
      !currentUserUid ||
      currentUserRole === 'wali_santri' ||
      syncingQueue ||
      hasFreshPending ||
      earliestNextRetryAt === null
    ) {
      return;
    }
    const delayMs = Math.max(1_000, earliestNextRetryAt - Date.now());
    const timer = setTimeout(() => {
      handleSyncPendingQueue({ manual: false, onlyDueRetries: true });
    }, delayMs);
    return () => clearTimeout(timer);
  }, [
    online,
    isBrowserOnline,
    currentUserUid,
    currentUserRole,
    syncingQueue,
    hasFreshPending,
    earliestNextRetryAt,
    handleSyncPendingQueue,
  ]);

  // 3) Retry both 'pending' and 'failed' items immediately whenever connection recovers (offline -> online)
  const wasOfflineRef = useRef(!isBrowserOnline);
  useEffect(() => {
    const wasOffline = wasOfflineRef.current;
    wasOfflineRef.current = !isBrowserOnline;
    if (
      wasOffline &&
      isBrowserOnline &&
      online &&
      currentUserUid &&
      currentUserRole !== 'wali_santri'
    ) {
      const hasRetryable = pendingQueue.some(
        (item) => item.status === 'pending' || item.status === 'failed'
      );
      if (hasRetryable && !syncingQueue) {
        const timer = setTimeout(() => {
          handleSyncPendingQueue({ manual: false });
        }, 500);
        return () => clearTimeout(timer);
      }
    }
  }, [
    isBrowserOnline,
    online,
    currentUserUid,
    currentUserRole,
    pendingQueue,
    syncingQueue,
    handleSyncPendingQueue,
  ]);

  // 4) Retry pending/failed items when teacher returns to the app from background
  useEffect(() => {
    if (!online || !currentUserUid || currentUserRole === 'wali_santri') return;
    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        typeof navigator !== 'undefined' &&
        navigator.onLine
      ) {
        refreshPendingQueue().then((items) => {
          if (
            items.some(
              (i) =>
                i.status === 'pending' ||
                (i.status === 'failed' && i.retryable !== false)
            )
          ) {
            handleSyncPendingQueue({ manual: false });
          }
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    online,
    currentUserUid,
    currentUserRole,
    refreshPendingQueue,
    handleSyncPendingQueue,
  ]);

  // Attendance Save Handler (Local-First: Instant Save to Device + Auto Background Upload)
  const handleSaveAttendance = async (
    input: AttendanceSubmitInput
  ): Promise<AttendanceSubmitResult> => {
    if (input.payload.tanggal > getLocalDateString()) {
      throw new Error('Absensi tidak dapat disimpan untuk tanggal yang belum tiba.');
    }
    const result = await submitAttendanceWithOfflineSupport(input);
    const saved = result.log;

    if (saved.tanggal === scheduleDate) {
      setScheduleLogs((prev) => ({ ...prev, [saved.schedule_id]: saved }));
    }
    if (saved.tanggal === monitorDate) {
      setMonitorLogs((prev) => ({ ...prev, [saved.schedule_id]: saved }));
    }
    await refreshPendingQueue();

    if (!result.queuedOffline) {
      showToast(`Absensi ${saved.target_grup} berhasil disimpan.`);
    } else if (isBrowserOnline) {
      showToast(
        `Absensi ${saved.target_grup} tersimpan — mengunggah di latar belakang.`
      );
    } else {
      showToast(
        input.pendingPhoto
          ? `Offline — absensi & foto ${saved.target_grup} aman di perangkat, akan terunggah saat online.`
          : `Offline — absensi ${saved.target_grup} aman di perangkat, akan terunggah saat online.`
      );
    }
    return result;
  };

  // Attendance Reset / Delete Handler (Admin Monitor Only)
  const handleDeleteAttendance = async (log: AttendanceLog): Promise<void> => {
    const deterministicId = log.id || `${log.tanggal}_${log.schedule_id}`;
    const hasPending = pendingQueue.some((item) => item.id === deterministicId);
    const serverMonitorLog =
      log.tanggal === monitorDate ? monitorLogs[log.schedule_id] : undefined;
    const isPendingOnly =
      Boolean(log.pending_sync) &&
      hasPending &&
      (!serverMonitorLog || Boolean(serverMonitorLog.pending_sync));

    await deleteAttendanceLog(log, { localOnly: isPendingOnly });

    if (hasPending) {
      await removePendingAttendanceItem(deterministicId);
      await refreshPendingQueue();
    }

    if (log.tanggal === monitorDate) {
      setMonitorLogs((prev) => {
        if (!prev[log.schedule_id]) return prev;
        const next = { ...prev };
        delete next[log.schedule_id];
        return next;
      });
    }
    if (log.tanggal === scheduleDate) {
      setScheduleLogs((prev) => {
        if (!prev[log.schedule_id]) return prev;
        const next = { ...prev };
        delete next[log.schedule_id];
        return next;
      });
    }

    showToast(
      `Absen sesi ${log.target_grup} berhasil di-reset ke Belum Diabsen.`
    );
  };

  // Override Handlers
  const handleAddOverride = async (data: Omit<ScheduleOverride, 'id'>) => {
    const created = await addScheduleOverride(data);
    setOverrides((prev) =>
      [created, ...prev.filter((o) => o.id !== created.id)].sort((a, b) =>
        b.tanggal.localeCompare(a.tanggal)
      )
    );
    showToast('Jadwal libur berhasil ditetapkan.');
  };

  const handleAddOverridesBatch = async (
    items: Array<Omit<ScheduleOverride, 'id'>>
  ) => {
    const createdList = await addScheduleOverridesBatch(items);
    if (createdList.length === 0) return;
    const replacedIds = new Set(createdList.map((c) => c.id));
    setOverrides((prev) =>
      [...createdList, ...prev.filter((o) => !replacedIds.has(o.id))].sort(
        (a, b) => b.tanggal.localeCompare(a.tanggal)
      )
    );
    showToast(
      createdList.length > 1
        ? `Jadwal libur berhasil ditetapkan (${createdList.length} hari).`
        : 'Jadwal libur berhasil ditetapkan.'
    );
  };

  const handleDeleteOverride = async (id: string) => {
    await deleteScheduleOverride(id);
    setOverrides((prev) => prev.filter((o) => o.id !== id));
    showToast('Jadwal libur berhasil dihapus.');
  };

  const handleDeleteOverridesBatch = async (ids: string[]) => {
    if (ids.length === 0) return;
    await deleteScheduleOverridesBatch(ids);
    const idSet = new Set(ids);
    setOverrides((prev) => prev.filter((o) => !idSet.has(o.id)));
    showToast(
      ids.length > 1
        ? `${ids.length} hari jadwal libur berhasil dihapus.`
        : 'Jadwal libur berhasil dihapus.'
    );
  };

  // Master Data Handlers (all bump data_version)
  const handleSaveConfig = async (nextConfig: MasterConfigBundle) => {
    if (!master) return;
    const updated = await saveMasterConfig(nextConfig, master);
    setMaster(updated);
    showToast('Pengaturan lembaga & kurikulum berhasil disimpan.');
  };

  const handleSaveStudents = async (nextStudents: Student[]) => {
    if (!master) return;
    const updated = await saveStudentsBundle(nextStudents, master);
    setMaster(updated);
  };

  const handleAddActivity = async (
    data: Omit<Activity, 'id'>
  ): Promise<Activity | void> => {
    if (!master) return;
    const updated = await addMasterActivity(data, master);
    setMaster(updated);
    showToast(`Kegiatan "${data.nama_kegiatan}" ditambahkan.`);
    return updated.activities[updated.activities.length - 1];
  };

  const handleUpdateActivity = async (activity: Activity) => {
    if (!master) return;
    const updated = await updateMasterActivity(activity, master);
    setMaster(updated);
    showToast(`Kegiatan "${activity.nama_kegiatan}" diperbarui.`);
  };

  const handleToggleArchiveActivity = async (id: string, aktif: boolean) => {
    if (!master) return;
    const updated = await toggleArchiveMasterActivity(id, aktif, master);
    setMaster(updated);
    showToast(
      aktif
        ? 'Kegiatan berhasil diaktifkan kembali.'
        : 'Kegiatan berhasil diarsipkan.'
    );
  };

  const handleDeleteActivity = async (id: string) => {
    if (!master) return;
    const updated = await deleteMasterActivity(id, master);
    setMaster(updated);
    showToast('Kegiatan dan jadwal terkait berhasil dihapus.');
  };

  const handleAddSchedule = async (data: Omit<Schedule, 'id'>) => {
    if (!master) return;
    const updated = await addMasterSchedule(data, master);
    setMaster(updated);
    showToast(`Jadwal grup "${data.target_grup}" ditambahkan.`);
  };

  const handleUpdateSchedule = async (schedule: Schedule) => {
    if (!master) return;
    const updated = await updateMasterSchedule(schedule, master);
    setMaster(updated);
    showToast(`Jadwal grup "${schedule.target_grup}" diperbarui.`);
  };

  const handleToggleArchiveSchedule = async (id: string, aktif: boolean) => {
    if (!master) return;
    const updated = await toggleArchiveMasterSchedule(id, aktif, master);
    setMaster(updated);
    showToast(
      aktif
        ? 'Jadwal berhasil diaktifkan kembali.'
        : 'Jadwal berhasil diarsipkan.'
    );
  };

  const handleDeleteSchedule = async (id: string) => {
    if (!master) return;
    const updated = await deleteMasterSchedule(id, master);
    setMaster(updated);
    showToast('Jadwal paralel berhasil dihapus.');
  };

  const handleAddUser = async (
    data: Omit<UserProfile, 'uid'> & { uid?: string; password?: string }
  ) => {
    if (!master) return;
    const updated = await addMasterUser(data, master);
    setMaster(updated);
    showToast(
      data.password?.trim() && online
        ? `Akun login "${data.nama}" berhasil dibuat & disimpan.`
        : `Pengguna "${data.nama}" berhasil ditambahkan.`
    );
  };

  const handleUpdateUser = async (input: UpdateMasterUserInput) => {
    if (!master) return;
    const res = await updateMasterUser(input, master);
    setMaster(res.bundle);
    if (currentUser && input.previousUid === currentUser.uid) {
      const targetUid = input.customAuthUid?.trim() || input.previousUid;
      const updatedSelf = res.bundle.users.find((u) => u.uid === targetUid);
      if (updatedSelf) {
        setCurrentUser(updatedSelf);
      }
    }
    if (res.authCreated) {
      showToast(
        res.migratedScheduleCount > 0
          ? `Akun login "${input.nama}" dibuat & ${res.migratedScheduleCount} jadwal ditautkan.`
          : `Akun login "${input.nama}" berhasil dibuat.`
      );
    } else {
      showToast(`Profil "${input.nama}" berhasil diperbarui.`);
    }
  };

  const handleSendPasswordReset = async (email: string) => {
    await sendUserPasswordReset(email);
    showToast(`Link reset kata sandi dikirim ke ${email}.`);
  };

  const handleToggleUserStatus = async (uid: string) => {
    if (!master) return;
    const updated = await toggleMasterUserStatus(uid, master);
    setMaster(updated);
    showToast('Status pengguna berhasil diperbarui.');
  };

  const handleDeleteUser = async (uid: string) => {
    if (!master) return;
    const updated = await deleteMasterUser(uid, master);
    setMaster(updated);
    showToast('Pengguna berhasil dihapus dari daftar.');
  };

  const handleSeedFirestore = async () => {
    if (!master || !currentUser) return;
    const res = await seedInitialMasterToFirestore(currentUser, master);
    setMaster(res.bundle);
    showToast(
      `Data awal ditanam (${res.seeded.students} santri, ${res.seeded.activities} kegiatan, ${res.seeded.schedules} jadwal, ${res.seeded.users} guru).`
    );
  };

  const handleOpenWaliPortal = () => {
    const saved = getSavedWaliSession();
    const activeEntry = saved?.children.find(
      (c) => c.nis.toLowerCase() === saved.activeNis.toLowerCase()
    ) || saved?.children[0];

    setWaliLinkState({
      active: true,
      fromUrlLink: false,
      initialNis: activeEntry?.nis || '',
      initialPin: activeEntry?.pin || '',
      initialPeriod: '',
      initialFrom: '',
      initialTo: '',
    });
  };

  const handleExitWaliPortal = () => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('wali');
      url.searchParams.delete('nis');
      url.searchParams.delete('pin');
      url.searchParams.delete('periode');
      url.searchParams.delete('from');
      url.searchParams.delete('to');
      window.history.replaceState({}, '', url.pathname + url.search);
    }
    setWaliLinkState({
      active: false,
      fromUrlLink: false,
      initialNis: '',
      initialPin: '',
      initialPeriod: '',
      initialFrom: '',
      initialTo: '',
    });
  };

  const handleWaliCalendarDayChange = useCallback(() => {
    loadWorkspaceData(false);
  }, [loadWorkspaceData]);

  // Loading splash while restoring auth
  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-600">
          <img
            src="/pwa-192x192.png"
            alt="Logo FH Disiplin"
            className="w-12 h-12 rounded-xl shadow-xs"
          />
          <span className="text-sm font-medium">Memuat FH Disiplin...</span>
        </div>
      </div>
    );
  }

  // Public Link Mode for Wali Santri (?wali=1 or ?nis=...)
  if (waliLinkState.active) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/pwa-192x192.png"
              alt="Logo FH Disiplin"
              className="w-8 h-8 rounded-lg shadow-xs shrink-0"
            />
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 truncate leading-tight">
                FH Disiplin
              </div>
              <div className="text-[11px] text-slate-500 truncate leading-tight">
                Portal Wali Santri
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <NetworkStatusBadge
              isOnline={isBrowserOnline}
              pendingCount={0}
              variant="compact"
            />
          </div>
        </header>

        <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-6">
          <PWAInstallButton
            variant="banner"
            dismissible
            className="mb-5 max-w-3xl mx-auto"
          />
          {!master ? (
            <div className="space-y-4 max-w-3xl mx-auto">
              <div className="h-8 w-56 rounded-xl bg-slate-200 animate-pulse" />
              <div className="h-36 rounded-2xl bg-white border border-slate-200 animate-pulse" />
              <div className="h-44 rounded-2xl bg-white border border-slate-200 animate-pulse" />
            </div>
          ) : (
            <Suspense
              fallback={<LazyTabFallback label="Memuat Portal Wali Santri..." />}
            >
              <WaliSantriView
                mode="link"
                initialNis={waliLinkState.initialNis}
                initialPin={waliLinkState.initialPin}
                initialPeriod={waliLinkState.initialPeriod}
                initialFrom={waliLinkState.initialFrom}
                initialTo={waliLinkState.initialTo}
                config={master.config}
                students={master.students}
                activities={master.activities}
                schedules={master.schedules}
                users={master.users}
                overrides={overrides}
                onExitLinkMode={handleExitWaliPortal}
                onCalendarDayChange={handleWaliCalendarDayChange}
                onNotify={showToast}
              />
            </Suspense>
          )}
        </main>

        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 right-4 left-4 sm:left-auto z-50 sm:max-w-sm rounded-xl bg-slate-900 text-white px-4 py-3 text-xs font-medium flex items-center gap-2.5 shadow-xl"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="leading-snug">{toast}</span>
          </div>
        )}
      </div>
    );
  }

  // Unauthenticated -> Login View
  if (!currentUser) {
    return (
      <LoginView
        onLoginSuccess={handleLoginSuccess}
        onOpenWaliPortal={handleOpenWaliPortal}
      />
    );
  }

  const isAdmin = currentUser.role === 'admin';
  const isWaliSantri = currentUser.role === 'wali_santri';

  // Streamlined Navigation:
  // Wali Santri: Riwayat Anak only (single view)
  // Guru (3 tabs): Kehadiran | Jadwal | Santri
  // Admin (4 tabs): Kehadiran | Jadwal | Santri | Admin
  const navItems: Array<{
    id: AppTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = isWaliSantri
    ? [
        {
          id: 'santri',
          label: 'Riwayat Kehadiran Anak',
          shortLabel: 'Riwayat',
          icon: UserSearch,
        },
      ]
    : isAdmin
    ? [
        {
          id: 'kehadiran',
          label: 'Kehadiran',
          shortLabel: 'Kehadiran',
          icon: ClipboardCheck,
        },
        {
          id: 'jadwal',
          label: 'Jadwal',
          shortLabel: 'Jadwal',
          icon: CalendarDays,
        },
        {
          id: 'santri',
          label: 'Cek Santri',
          shortLabel: 'Santri',
          icon: UserSearch,
        },
        {
          id: 'admin',
          label: 'Panel Admin',
          shortLabel: 'Admin',
          icon: ShieldCheck,
        },
      ]
    : [
        {
          id: 'kehadiran',
          label: 'Kehadiran',
          shortLabel: 'Kehadiran',
          icon: ClipboardCheck,
        },
        {
          id: 'jadwal',
          label: 'Jadwal',
          shortLabel: 'Jadwal',
          icon: CalendarDays,
        },
        {
          id: 'santri',
          label: 'Cek Santri',
          shortLabel: 'Santri',
          icon: UserSearch,
        },
      ];

  const adminSubTabs: Array<{
    id: AdminSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'pantauan', label: 'Pantauan', icon: BarChart3 },
    { id: 'jurnal', label: 'Jurnal & JP', icon: BookOpen },
    { id: 'libur', label: 'Libur', icon: CalendarOff },
    { id: 'master', label: 'Data Master', icon: Database },
  ];

  const showUnitFilterInAdmin =
    isAdmin &&
    activeTab === 'admin' &&
    (adminSection === 'pantauan' ||
      adminSection === 'jurnal' ||
      adminSection === 'master');

  const showUnitFilterInSantri = isAdmin && activeTab === 'santri';

  const renderUnitFilterControl = () => (
    <div
      role="tablist"
      aria-label="Filter unit pesantren"
      className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70"
    >
      {(
        [
          { id: 'semua', label: 'Semua' },
          { id: 'putra', label: 'Putra' },
          { id: 'putri', label: 'Putri' },
        ] as const
      ).map((opt) => (
        <button
          key={opt.id}
          type="button"
          role="tab"
          aria-selected={unitFilter === opt.id}
          onClick={() => setUnitFilter(opt.id)}
          className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
            unitFilter === opt.id
              ? 'bg-white text-emerald-800 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-30">
        <div className="px-6 py-5 border-b border-slate-200 flex items-center gap-3">
          <img
            src="/pwa-192x192.png"
            alt="Logo FH Disiplin"
            className="w-9 h-9 rounded-xl shadow-xs shrink-0"
          />
          <div className="min-w-0">
            <div className="text-base font-bold tracking-tight text-slate-900 truncate">
              FH Disiplin
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              {online ? 'Sistem Absensi Santri' : 'Mode Simulasi Lokal'}
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <div key={item.id}>
                <button
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full min-h-[44px] px-3.5 rounded-xl text-sm font-medium flex items-center gap-3 transition-colors cursor-pointer whitespace-nowrap ${
                    isWaliSantri || active
                      ? 'bg-emerald-50 text-emerald-800 font-semibold'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-emerald-700' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>

                {/* Nested quick sub-links under Panel Admin on desktop sidebar */}
                {item.id === 'admin' && isAdmin && active && (
                  <div className="mt-1 ml-6 pl-3 border-l border-slate-200 space-y-0.5">
                    {adminSubTabs.map((sub) => {
                      const subActive = adminSection === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => setAdminSection(sub.id)}
                          className={`w-full min-h-[36px] px-3 rounded-lg text-xs font-medium text-left flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                            subActive
                              ? 'text-emerald-800 bg-emerald-50/70 font-semibold'
                              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-50'
                          }`}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Footer: Network Status + Manual Sync (Guru/Admin) + User Info + Logout */}
        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <NetworkStatusBadge
            isOnline={isBrowserOnline}
            pendingCount={pendingQueue.length}
            variant="sidebar"
            onOpenQueue={() => setQueueModalOpen(true)}
          />

          {!isWaliSantri && (
            <button
              type="button"
              onClick={() => loadWorkspaceData(true)}
              disabled={syncing}
              className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <RefreshCw
                  className={`w-3.5 h-3.5 text-emerald-700 ${
                    syncing ? 'animate-spin' : ''
                  }`}
                />
                {syncing ? 'Menyinkronkan...' : 'Sinkron Data'}
              </span>
              {master && (
                <span className="font-mono text-[11px] text-slate-500">
                  v{master.dataVersion}
                </span>
              )}
            </button>
          )}

          <PWAInstallButton variant="full" />

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {currentUser.nama}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {isAdmin
                  ? 'Admin'
                  : isWaliSantri
                  ? 'Wali Santri'
                  : 'Guru'}{' '}
                · Unit {UNIT_LABELS[currentUser.unit]}
              </div>
            </div>
            <button
              type="button"
              onClick={handleRequestLogout}
              aria-label="Keluar dari akun"
              title="Keluar"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Sticky Top App Bar (~56px) */}
      <header className="lg:hidden sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-slate-200 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/pwa-192x192.png"
            alt="Logo FH Disiplin"
            className="w-8 h-8 rounded-lg shadow-xs shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate leading-tight">
              FH Disiplin
            </div>
            <div className="text-[11px] text-slate-500 truncate leading-tight">
              {currentUser.nama}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <NetworkStatusBadge
            isOnline={isBrowserOnline}
            pendingCount={pendingQueue.length}
            variant="compact"
            onOpenQueue={() => setQueueModalOpen(true)}
          />
          <PWAInstallButton variant="compact" />
          {!isWaliSantri && (
            <button
              type="button"
              onClick={() => loadWorkspaceData(true)}
              disabled={syncing}
              aria-label="Sinkronkan data"
              className="min-h-[42px] px-2.5 rounded-xl text-slate-600 hover:bg-slate-100 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 text-emerald-700 ${
                  syncing ? 'animate-spin' : ''
                }`}
              />
              <span className="hidden xs:inline">Sinkron</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleRequestLogout}
            aria-label="Keluar"
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main
        className={`flex-1 lg:pl-64 ${
          isWaliSantri ? 'pb-8 lg:pb-10' : 'pb-24 lg:pb-10'
        }`}
      >
        <div
          className={`max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 ${
            activeTab === 'santri'
              ? 'py-3.5 sm:py-4 space-y-2.5 sm:space-y-3'
              : 'py-5 sm:py-7 space-y-6'
          }`}
        >
          {/* Non-sticky Offline & Pending Queue Banner */}
          {!isWaliSantri && (
            <OfflineQueueBanner
              isOnline={isBrowserOnline}
              pendingItems={pendingQueue}
              syncingQueue={syncingQueue}
              onSyncNow={() => handleSyncPendingQueue({ manual: true })}
              onOpenQueue={() => setQueueModalOpen(true)}
            />
          )}

          {/* Unified Panel Admin Toolbar: Sub-Tabs + Unit Filter */}
          {isAdmin && activeTab === 'admin' && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
              <div
                role="tablist"
                aria-label="Sub-menu Panel Admin"
                className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 self-start overflow-x-auto max-w-full"
              >
                {adminSubTabs.map((sub) => {
                  const Icon = sub.icon;
                  const active = adminSection === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setAdminSection(sub.id)}
                      className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer ${
                        active
                          ? 'bg-white text-emerald-800 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{sub.label}</span>
                    </button>
                  );
                })}
              </div>

              {showUnitFilterInAdmin && (
                <div className="flex items-center gap-2.5 self-start sm:self-auto">
                  <span className="text-xs font-medium text-slate-500 hidden md:inline">
                    Unit:
                  </span>
                  {renderUnitFilterControl()}
                </div>
              )}
            </div>
          )}

          {/* Unit Filter Bar on Cek Santri for Admin */}
          {showUnitFilterInSantri && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
              <div className="text-xs font-medium text-slate-500">
                Filter Unit Pesantren
              </div>
              {renderUnitFilterControl()}
            </div>
          )}

          {/* Skeleton / Initial Load */}
          {!master ? (
            <div className="space-y-4">
              <div className="h-8 w-56 rounded-xl bg-slate-200 animate-pulse" />
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="h-44 rounded-2xl bg-white border border-slate-200 animate-pulse" />
                <div className="h-44 rounded-2xl bg-white border border-slate-200 animate-pulse" />
              </div>
            </div>
          ) : isWaliSantri ? (
            <Suspense
              fallback={<LazyTabFallback label="Memuat Portal Wali Santri..." />}
            >
              <WaliSantriView
                currentUser={currentUser}
                config={master.config}
                students={master.students}
                activities={master.activities}
                schedules={master.schedules}
                users={master.users}
                overrides={overrides}
                onNotify={showToast}
              />
            </Suspense>
          ) : (
            <>
              {/* Tab 1: Kehadiran — Keep-Alive khusus agar progres absensi tidak hilang saat pindah tab */}
              <div className={activeTab === 'kehadiran' ? '' : 'hidden'}>
                <KehadiranTab
                  key={currentUser.uid}
                  isVisible={activeTab === 'kehadiran'}
                  onNotify={showToast}
                  hasOpenModal={hasOpenAppModal}
                  onCloseTopModal={handleCloseTopModal}
                  selectedDate={scheduleDate}
                  onChangeDate={handleScheduleDateChange}
                  loadingLogs={loadingScheduleLogs}
                  currentUser={currentUser}
                  config={master.config}
                  activities={master.activities}
                  schedules={master.schedules}
                  students={master.students}
                  users={master.users}
                  logsBySchedule={mergedScheduleLogs}
                  overrides={overrides}
                  jumpTarget={kehadiranJump}
                  onEnsureScheduleLog={handleEnsureGuruScheduleLog}
                  onSaveAttendance={handleSaveAttendance}
                  onPreviewPhoto={(url, caption) =>
                    setPhotoLightbox({ url, caption })
                  }
                />
              </div>

              {/* Tab 2: Jadwal — Daftar jadwal yang sudah diabsen dan belum diabsen */}
              {activeTab === 'jadwal' && (
                <GuruScheduleTab
                  selectedDate={scheduleDate}
                  onChangeDate={handleScheduleDateChange}
                  loadingLogs={loadingScheduleLogs}
                  currentUser={currentUser}
                  config={master.config}
                  activities={master.activities}
                  schedules={master.schedules}
                  students={master.students}
                  users={master.users}
                  logsBySchedule={mergedScheduleLogs}
                  overrides={overrides}
                  onOpenAttendance={({
                    schedule,
                    activity,
                    targetDate,
                  }) => {
                    const effectiveDate = targetDate || scheduleDate;
                    if (effectiveDate > getLocalDateString()) {
                      showToast(
                        'Absensi hanya dapat diisi maksimal pada hari ini (WIB).'
                      );
                      return;
                    }
                    if (effectiveDate !== scheduleDate) {
                      handleScheduleDateChange(effectiveDate);
                    }
                    setKehadiranJump({
                      activityId: activity.id,
                      scheduleId: schedule.id,
                      nonce: Date.now(),
                    });
                    setActiveTab('kehadiran');
                  }}
                  onOpenKehadiranTab={() => setActiveTab('kehadiran')}
                  onPreviewPhoto={(url, caption) =>
                    setPhotoLightbox({ url, caption })
                  }
                  onNotify={showToast}
                />
              )}

              {/* Tab 2: Cek Santri (Admin: semua santri + unit filter; Guru: santri kelas ajaran saja) */}
              {activeTab === 'santri' && (
                <Suspense
                  fallback={<LazyTabFallback label="Memuat Cek Santri..." />}
                >
                  <AdminStudentCheckTab
                    currentUser={currentUser}
                    unitFilter={unitFilter}
                    config={master.config}
                    students={master.students}
                    activities={master.activities}
                    schedules={master.schedules}
                    users={master.users}
                    overrides={overrides}
                    pendingQueue={pendingQueue}
                    todayLogsBySchedule={todayLogsForStudentCheck}
                    hasAuthoritativeTodayLogs={
                      isAdmin &&
                      (monitorDate === today || scheduleDate === today) &&
                      !loadingMonitorLogs &&
                      !loadingScheduleLogs
                    }
                    onNotify={showToast}
                  />
                </Suspense>
              )}

              {/* Tab 3 (Admin Only): Panel Admin Terpadu */}
              {activeTab === 'admin' && isAdmin && (
                <Suspense
                  fallback={<LazyTabFallback label="Memuat Panel Admin..." />}
                >
                  {adminSection === 'pantauan' && (
                    <AdminMonitorTab
                      selectedDate={monitorDate}
                      onChangeDate={handleMonitorDateChange}
                      unitFilter={unitFilter}
                      config={master.config}
                      activities={master.activities}
                      schedules={master.schedules}
                      students={master.students}
                      users={master.users}
                      logsBySchedule={mergedMonitorLogs}
                      overrides={overrides}
                      loadingLogs={loadingMonitorLogs}
                      currentUserName={currentUser.nama}
                      onRefreshLogs={() => refreshMonitorLogs(monitorDate)}
                      onOpenAttendance={({
                        schedule,
                        activity,
                        existingLog,
                        isBadal,
                      }) => {
                        if (monitorDate > getLocalDateString()) {
                          showToast(
                            'Absensi hanya dapat diisi maksimal pada hari ini (WIB).'
                          );
                          return;
                        }
                        setAttendanceModal({
                          tanggal: monitorDate,
                          schedule,
                          activity,
                          existingLog,
                          isBadal,
                        });
                      }}
                      onPreviewPhoto={(url, caption) =>
                        setPhotoLightbox({ url, caption })
                      }
                      onDeleteAttendance={handleDeleteAttendance}
                      onNotify={showToast}
                    />
                  )}

                  {adminSection === 'jurnal' && (
                    <AdminJournalRecapPanel
                      config={master.config}
                      activities={master.activities}
                      schedules={master.schedules}
                      users={master.users}
                      unitFilter={unitFilter}
                      onNotify={showToast}
                    />
                  )}

                  {adminSection === 'libur' && (
                    <AdminOverridesTab
                      programs={master.config.programs}
                      activities={master.activities}
                      overrides={overrides}
                      onAddOverride={handleAddOverride}
                      onAddOverridesBatch={handleAddOverridesBatch}
                      onDeleteOverride={handleDeleteOverride}
                      onDeleteOverridesBatch={handleDeleteOverridesBatch}
                    />
                  )}

                  {adminSection === 'master' && (
                    <AdminMasterTab
                      currentUserUid={currentUser.uid}
                      currentUserName={currentUser.nama}
                      unitFilter={unitFilter}
                      bundle={master}
                      overrides={overrides}
                      students={master.students}
                      activities={master.activities}
                      schedules={master.schedules}
                      users={master.users}
                      dataVersion={master.dataVersion}
                      lastSyncedAt={master.lastSyncedAt}
                      onBundleUpdated={(nextBundle) => setMaster(nextBundle)}
                      onSaveConfig={handleSaveConfig}
                      onSaveStudents={handleSaveStudents}
                      onAddActivity={handleAddActivity}
                      onUpdateActivity={handleUpdateActivity}
                      onToggleArchiveActivity={handleToggleArchiveActivity}
                      onDeleteActivity={handleDeleteActivity}
                      onAddSchedule={handleAddSchedule}
                      onUpdateSchedule={handleUpdateSchedule}
                      onToggleArchiveSchedule={handleToggleArchiveSchedule}
                      onDeleteSchedule={handleDeleteSchedule}
                      onAddUser={handleAddUser}
                      onUpdateUser={handleUpdateUser}
                      onSendPasswordReset={handleSendPasswordReset}
                      onToggleUserStatus={handleToggleUserStatus}
                      onDeleteUser={handleDeleteUser}
                      onSeedFirestore={handleSeedFirestore}
                      onAttendanceImported={(result) => {
                        if (result.importedDates.includes(monitorDate)) {
                          refreshMonitorLogs(monitorDate);
                        }
                        if (result.importedDates.includes(scheduleDate)) {
                          handleScheduleDateChange(scheduleDate);
                        }
                      }}
                      onNotify={showToast}
                    />
                  )}
                </Suspense>
              )}
            </>
          )}
        </div>
      </main>

      {/* Mobile Fixed Bottom Navigation Bar — 3 tabs Guru / 4 tabs Admin (hidden for Wali Santri single view) */}
      {!isWaliSantri && (
        <nav
          aria-label="Navigasi utama"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
        >
          <div
            className={`grid h-16 items-center ${
              navItems.length === 3 ? 'grid-cols-3' : 'grid-cols-4'
            }`}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-1 px-1 transition-colors cursor-pointer ${
                    active ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                    {item.shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Attendance Modal */}
      {attendanceModal && master && (
        <AttendanceModal
          tanggal={attendanceModal.tanggal}
          schedule={attendanceModal.schedule}
          activity={attendanceModal.activity}
          config={master.config}
          students={master.students}
          users={master.users}
          currentUser={currentUser}
          existingLog={attendanceModal.existingLog}
          isBadal={attendanceModal.isBadal}
          onClose={() => setAttendanceModal(null)}
          onSave={handleSaveAttendance}
        />
      )}

      {/* Photo Lightbox */}
      {photoLightbox && (
        <PhotoLightboxModal
          url={photoLightbox.url}
          caption={photoLightbox.caption}
          onClose={handleClosePhotoLightbox}
        />
      )}

      {/* Offline Pending Queue Drawer / Modal */}
      <OfflineQueueModal
        isOpen={queueModalOpen}
        isOnline={isBrowserOnline}
        pendingItems={pendingQueue}
        syncingQueue={syncingQueue}
        currentUserUid={currentUser.uid}
        isAdmin={isAdmin}
        onClose={() => setQueueModalOpen(false)}
        onSyncAll={() => handleSyncPendingQueue({ manual: true })}
        onExportCsv={handleExportPendingQueueCsv}
        onRetryItem={(itemId) =>
          handleSyncPendingQueue({ manual: true, onlyItemId: itemId })
        }
        onForceOverwriteItem={(itemId) => {
          const targetItem = pendingQueue.find((i) => i.id === itemId);
          const allowed =
            isAdmin ||
            Boolean(
              targetItem &&
                targetItem.payload.guru_terjadwal_id === currentUser.uid
            );
          if (!allowed) {
            showToast(
              'Hanya Guru Asli atau Admin yang berwenang menimpa data server.'
            );
            return;
          }
          void handleSyncPendingQueue({
            manual: true,
            onlyItemId: itemId,
            forceOverwriteId: itemId,
          });
        }}
        onDiscardItem={handleDiscardPendingItem}
      />

      {/* Logout Confirmation Modal (0 extra Firebase reads/writes) */}
      {logoutConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-confirm-title"
          onClick={() => {
            if (!loggingOut) setLogoutConfirmOpen(false);
          }}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white shadow-xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-700 flex items-center justify-center shrink-0">
                  <LogOut className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2
                    id="logout-confirm-title"
                    className="text-base font-bold text-slate-900"
                  >
                    Keluar dari Akun?
                  </h2>
                  <p className="text-xs text-slate-500 truncate mt-0.5">
                    {currentUser.nama} ·{' '}
                    {isAdmin
                      ? 'Admin'
                      : isWaliSantri
                      ? 'Wali Santri'
                      : 'Guru'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setLogoutConfirmOpen(false)}
                aria-label="Tutup dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!isWaliSantri && pendingQueue.length > 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5">
                <div className="flex items-start gap-2.5 text-xs text-amber-900 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Masih ada{' '}
                    <strong className="font-semibold tabular-nums">
                      {pendingQueue.length} absensi offline
                    </strong>{' '}
                    di antrean perangkat yang belum terkirim ke server. Sebaiknya
                    kirim terlebih dahulu sebelum keluar.
                  </span>
                </div>
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => {
                    setLogoutConfirmOpen(false);
                    setQueueModalOpen(true);
                  }}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-amber-300 bg-white hover:bg-amber-50 text-amber-900 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer"
                >
                  Buka Antrean Offline
                </button>
              </div>
            ) : (
              <p className="text-sm text-slate-600 leading-relaxed">
                Anda perlu masuk kembali untuk mengakses halaman ini.
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setLogoutConfirmOpen(false)}
                className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={handleConfirmLogout}
                className="min-h-[44px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60"
              >
                {loggingOut ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Keluar...</span>
                  </>
                ) : (
                  <span>Ya, Keluar</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 right-4 left-4 sm:left-auto z-50 sm:max-w-sm rounded-xl bg-slate-900 text-white px-4 py-3 text-xs font-medium flex items-center gap-2.5 shadow-xl"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="leading-snug">{toast}</span>
        </div>
      )}
    </div>
  );
}
