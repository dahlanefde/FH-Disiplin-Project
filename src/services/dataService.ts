import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  increment,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { APPS_SCRIPT_URL, firebaseConfig } from '../config.js';
import {
  createSeedAttendanceLogs,
  SEED_ACTIVITIES,
  SEED_OVERRIDES,
  SEED_SCHEDULES,
  SEED_STUDENTS,
  SEED_USERS,
} from '../data/seedData';
import type {
  AbsenceValue,
  AcademicPeriod,
  Activity,
  AttendanceLog,
  MasterConfigBundle,
  MasterDataBundle,
  MonthlyJournalDoc,
  MonthlyJournalEntry,
  MonthlyRecapDoc,
  MonthlyRecapEntry,
  MonthlyRecapFetchResult,
  MonthlyRecapSource,
  PeriodStudentSummary,
  PeriodSummaryDoc,
  PromotionOutcome,
  Schedule,
  ScheduleOverride,
  ScheduleUnit,
  Student,
  StudentArchiveDoc,
  SubjectProgressDoc,
  SubjectProgressItem,
  UnitFilter,
  UnitType,
  UserProfile,
  UserRole,
} from '../types';
import { normalizePinWali } from '../utils/attendanceUtils';
import {
  getLocalDateString,
  getLocalDateTimeString,
  getLocalMonthFolder,
  getMonthEndDate,
} from '../utils/dateUtils';
import {
  createDefaultMasterConfig,
  inferActivityProgramId,
  normalizeAbsenceValue,
  normalizeActivity,
  normalizeMasterConfig,
  normalizeSchedule,
  normalizeStudent,
} from '../utils/masterConfigUtils';
import {
  getFirebaseAuth,
  getFirebaseDb,
  getSecondaryFirebaseAuth,
  isOnlineMode,
} from './firebaseClient';

// Storage keys
const LS_KEYS = {
  MASTER_CACHE: 'sisantri_master_cache_v1',
  LOCAL_LOGS: 'sisantri_local_logs_v1',
  LOCAL_OVERRIDES: 'sisantri_local_overrides_v1',
  LOCAL_SESSION: 'sisantri_local_session_v1',
  WALI_YESTERDAY_CACHE: 'sisantri_wali_yesterday_cache_v1',
  GURU_ATTENDANCE_CACHE: 'sisantri_guru_attendance_cache_v1',
  AUTH_USER_CACHE: 'sisantri_auth_user_cache_v1',
  OVERRIDES_CACHE: 'sisantri_overrides_cache_v1',
  ADMIN_DAILY_CACHE: 'sisantri_admin_daily_cache_v1',
  MONTHLY_RECAP_CACHE: 'sisantri_monthly_recap_cache_v1',
  MONTHLY_JOURNALS_CACHE: 'sisantri_monthly_journals_cache_v1',
  STUDENT_ABSENCE_CACHE: 'sisantri_student_absence_cache_v1',
  LOCAL_JOURNALS: 'sisantri_local_journals_v1',
  LOCAL_SUBJECT_PROGRESS: 'sisantri_local_subject_progress_v1',
  SUBJECT_PROGRESS_CACHE: 'sisantri_subject_progress_cache_v1',
  INTERNAL_NOTES_CACHE: 'sisantri_internal_notes_cache_v1',
  PERIOD_SUMMARIES_CACHE: 'sisantri_period_summaries_cache_v1',
  LOCAL_PERIOD_SUMMARIES: 'sisantri_local_period_summaries_v1',
  STUDENT_ARCHIVES_CACHE: 'sisantri_student_archives_cache_v1',
  LOCAL_STUDENT_ARCHIVES: 'sisantri_local_student_archives_v1',
  MODE_SCOPE: 'sisantri_mode_scope_v1',
};

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

function assertOnlineForAdminMutation(actionLabel: string): void {
  if (isOnlineMode() && isBrowserOffline()) {
    throw new Error(
      `Perangkat sedang offline. Sambungkan ke internet untuk ${actionLabel}.`
    );
  }
}

function ensureCacheScopeMatchesMode(): void {
  const scope = isOnlineMode()
    ? `online:${firebaseConfig.projectId || 'default'}`
    : 'local';
  try {
    const prevScope = localStorage.getItem(LS_KEYS.MODE_SCOPE);
    if (prevScope === scope) return;
    localStorage.removeItem(LS_KEYS.MASTER_CACHE);
    localStorage.removeItem(LS_KEYS.WALI_YESTERDAY_CACHE);
    localStorage.removeItem(LS_KEYS.GURU_ATTENDANCE_CACHE);
    localStorage.removeItem(LS_KEYS.AUTH_USER_CACHE);
    localStorage.removeItem(LS_KEYS.OVERRIDES_CACHE);
    localStorage.removeItem(LS_KEYS.ADMIN_DAILY_CACHE);
    localStorage.removeItem(LS_KEYS.MONTHLY_RECAP_CACHE);
    localStorage.removeItem(LS_KEYS.MONTHLY_JOURNALS_CACHE);
    localStorage.removeItem(LS_KEYS.STUDENT_ABSENCE_CACHE);
    localStorage.removeItem(LS_KEYS.SUBJECT_PROGRESS_CACHE);
    localStorage.removeItem(LS_KEYS.INTERNAL_NOTES_CACHE);
    localStorage.removeItem(LS_KEYS.PERIOD_SUMMARIES_CACHE);
    localStorage.removeItem(LS_KEYS.STUDENT_ARCHIVES_CACHE);
    localStorage.setItem(LS_KEYS.MODE_SCOPE, scope);
  } catch {
    // ignore storage errors
  }
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isLocalStorageQuotaError(err: unknown): boolean {
  if (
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

function safeSetLocalStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    if (!isLocalStorageQuotaError(err)) {
      return false;
    }
    // Evict secondary caches on QuotaExceededError and retry once
    const secondaryCacheKeys = [
      LS_KEYS.ADMIN_DAILY_CACHE,
      LS_KEYS.MONTHLY_RECAP_CACHE,
      LS_KEYS.MONTHLY_JOURNALS_CACHE,
      LS_KEYS.STUDENT_ABSENCE_CACHE,
    ];
    for (const cacheKey of secondaryCacheKeys) {
      if (cacheKey !== key) {
        try {
          localStorage.removeItem(cacheKey);
        } catch {
          // ignore eviction errors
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

function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// ==========================================
// LOCAL STORAGE HELPERS (MODE LOKAL & CACHE)
// ==========================================

function parseUserRole(raw: unknown): UserRole {
  if (raw === 'admin') return 'admin';
  if (raw === 'wali_santri') return 'wali_santri';
  return 'guru';
}

function hydrateUserProfile(
  uid: string,
  data: Record<string, unknown>,
  fallbackEmail = ''
): UserProfile {
  const units = Array.isArray(data.units)
    ? data.units.filter((u): u is UnitType => u === 'putra' || u === 'putri')
    : undefined;
  const programIds = Array.isArray(data.program_ids)
    ? data.program_ids
        .map((p) => String(p ?? '').trim())
        .filter((p) => p.length > 0)
    : undefined;

  return {
    uid,
    nama: String(data.nama || fallbackEmail || 'Pengguna'),
    email: String(data.email || fallbackEmail || ''),
    role: parseUserRole(data.role),
    unit: data.unit === 'putri' ? 'putri' : 'putra',
    ...(units && units.length > 0 ? { units } : {}),
    ...(programIds && programIds.length > 0 ? { program_ids: programIds } : {}),
    status_aktif: data.status_aktif !== false,
    child_nis: data.child_nis ? String(data.child_nis) : undefined,
    child_student_ids: Array.isArray(data.child_student_ids)
      ? data.child_student_ids.map(String)
      : undefined,
  };
}

function ensureLocalMasterSeeded(): MasterDataBundle {
  const existing = safeJsonParse<MasterDataBundle | null>(
    localStorage.getItem(LS_KEYS.MASTER_CACHE),
    null
  );
  if (
    existing &&
    Array.isArray(existing.students) &&
    Array.isArray(existing.activities) &&
    Array.isArray(existing.schedules) &&
    Array.isArray(existing.users)
  ) {
    let mutated = false;
    let nextStudents = existing.students;
    let nextActivities = existing.activities;
    let nextSchedules = existing.schedules;
    let nextUsers = existing.users;
    let nextDataVersion = existing.dataVersion || 1;
    let nextLastSyncedAt = existing.lastSyncedAt;

    // Auto-upgrade legacy 10-student demo seed to the 121-student template
    const isLegacyDemoStudents =
      existing.students.length <= 10 &&
      existing.students.some(
        (s) => s.id === 's-001' && s.nama === 'Ahmad Fauzan Hakim'
      );

    if (isLegacyDemoStudents) {
      nextStudents = SEED_STUDENTS;
      nextDataVersion += 1;
      nextLastSyncedAt = getLocalDateTimeString();
      mutated = true;

      nextUsers = nextUsers.map((u) => {
        if (u.uid === 'wali-1' && u.nama.includes('Hendra Wijaya')) {
          const seedWali = SEED_USERS.find((su) => su.uid === 'wali-1');
          return seedWali || u;
        }
        return u;
      });
    } else {
      const seedStudentMap = new Map(SEED_STUDENTS.map((s) => [s.id, s]));
      nextStudents = existing.students.map((s, idx) => {
        const hasNis = Boolean(s.nis && s.nis.trim().length > 0);
        const hasPin = Boolean(s.pin_wali && s.pin_wali.trim().length > 0);
        if (hasNis && hasPin) return s;
        mutated = true;
        const seeded = seedStudentMap.get(s.id);
        const resolvedNis = hasNis
          ? s.nis
          : seeded?.nis || `2025${String(idx + 1).padStart(3, '0')}`;
        return {
          ...s,
          nis: resolvedNis,
          pin_wali: hasPin
            ? s.pin_wali
            : seeded?.pin_wali || normalizePinWali(s.pin_wali, resolvedNis),
        };
      });
    }

    // Auto-upgrade legacy 4 placeholder activities to the 8 official daily activities
    const isLegacyDemoActivities =
      existing.activities.length === 4 &&
      existing.activities.some(
        (a) => a.id === 'act-1' && a.nama_kegiatan === "Ngaji Al-Qur'an Shubuh"
      ) &&
      existing.activities.some(
        (a) => a.id === 'act-2' && a.nama_kegiatan === 'Sekolah Formal Pagi'
      );

    if (isLegacyDemoActivities) {
      nextActivities = SEED_ACTIVITIES;
      nextDataVersion += 1;
      nextLastSyncedAt = getLocalDateTimeString();
      mutated = true;
    }

    const isLegacyDemoUsers = existing.users.some(
      (u) => u.uid === 'guru-1' && u.nama === 'Ust. Abdullah Mansur'
    );
    const hasPlaceholderAdmin = existing.users.some(
      (u) => u.uid === 'admin-1' && u.nama === 'Ust. H. Ahmad Syafiq'
    );
    const hasLegacyDemoWali = existing.users.some(
      (u) => u.uid === 'wali-1' && u.email === 'wali@pesantren.id'
    );
    const needsDahlanAdminUpgrade = existing.users.some(
      (u) =>
        u.uid === 'guru-10' &&
        (u.role !== 'admin' || u.email === 'dahlan@pesantren.id')
    );

    if (
      isLegacyDemoUsers ||
      hasPlaceholderAdmin ||
      hasLegacyDemoWali ||
      needsDahlanAdminUpgrade
    ) {
      const cleanedExistingUsers = existing.users
        .filter(
          (u) =>
            !(u.uid === 'guru-1' && u.nama === 'Ust. Abdullah Mansur') &&
            !(u.uid === 'guru-2' && u.nama === 'Ustdz. Siti Aminah') &&
            !(u.uid === 'admin-1' && u.nama === 'Ust. H. Ahmad Syafiq') &&
            !(u.uid === 'wali-1' && u.email === 'wali@pesantren.id')
        )
        .map((u) => {
          if (u.uid === 'guru-10' && u.nama === 'M. Dahlan Firdaus') {
            return {
              ...u,
              role: 'admin' as const,
              email:
                u.email === 'dahlan@pesantren.id'
                  ? 'dahlanefde@gmail.com'
                  : u.email,
            };
          }
          return u;
        });

      const cleanedMap = new Map(cleanedExistingUsers.map((u) => [u.uid, u]));
      const mergedUsers: UserProfile[] = [];
      for (const seedU of SEED_USERS) {
        mergedUsers.push(cleanedMap.get(seedU.uid) || seedU);
        cleanedMap.delete(seedU.uid);
      }
      for (const extraU of cleanedMap.values()) {
        mergedUsers.push(extraU);
      }
      nextUsers = mergedUsers;
      nextDataVersion += 1;
      nextLastSyncedAt = getLocalDateTimeString();
      mutated = true;
    }

    const isLegacyDemoSchedules =
      (existing.schedules.length === 10 &&
        existing.schedules.some(
          (sch) => sch.id === 'sch-1' && sch.target_grup === 'Halaqah Al-Fatih'
        )) ||
      (existing.schedules.length === 7 &&
        existing.schedules.some(
          (sch) => sch.id === 'sch-3' && sch.target_grup === 'MTs 1'
        )) ||
      (existing.schedules.length === 16 &&
        existing.schedules.some(
          (sch) =>
            sch.id === 'sch-9' &&
            sch.guru_utama_id === 'admin-1' &&
            sch.target_grup === 'Kelompok 2'
        ));

    if (
      isLegacyDemoSchedules &&
      (isLegacyDemoStudents || isLegacyDemoActivities || isLegacyDemoUsers)
    ) {
      nextSchedules = SEED_SCHEDULES;
      nextDataVersion += 1;
      nextLastSyncedAt = getLocalDateTimeString();
      mutated = true;
    }

    const existingUids = new Set(nextUsers.map((u) => u.uid));
    const missingUsers = SEED_USERS.filter((u) => !existingUids.has(u.uid));
    if (missingUsers.length > 0) {
      nextUsers = [...nextUsers, ...missingUsers];
      mutated = true;
    }

    const hadConfig = Boolean(
      existing.config &&
        Array.isArray(existing.config.programs) &&
        Array.isArray(existing.config.group_categories)
    );
    const normalizedStudents = nextStudents.map((s, idx) =>
      normalizeStudent(s, idx)
    );
    const normalizedActivities = nextActivities.map((a) =>
      normalizeActivity(a)
    );
    const actMap = new Map(normalizedActivities.map((a) => [a.id, a]));
    const normalizedSchedules = nextSchedules.map((sch, idx) =>
      normalizeSchedule(sch, actMap, idx)
    );
    const resolvedConfig = hadConfig
      ? normalizeMasterConfig(
          existing.config,
          normalizedStudents,
          normalizedActivities
        )
      : createDefaultMasterConfig(normalizedStudents, normalizedActivities);

    const needsStudentGroupsMigration = nextStudents.some(
      (s) => !s.groups || !s.status
    );
    if (mutated || !hadConfig || needsStudentGroupsMigration) {
      const migrated: MasterDataBundle = {
        ...existing,
        students: normalizedStudents,
        activities: normalizedActivities,
        schedules: normalizedSchedules,
        users: nextUsers,
        config: resolvedConfig,
        dataVersion: nextDataVersion,
        lastSyncedAt: nextLastSyncedAt,
      };
      safeSetLocalStorage(LS_KEYS.MASTER_CACHE, JSON.stringify(migrated));
      return migrated;
    }
    return {
      ...existing,
      students: normalizedStudents,
      activities: normalizedActivities,
      schedules: normalizedSchedules,
      config: resolvedConfig,
    };
  }
  const seededStudents = SEED_STUDENTS.map((s, idx) =>
    normalizeStudent(s, idx)
  );
  const seededActivities = SEED_ACTIVITIES.map((a) => normalizeActivity(a));
  const seededActMap = new Map(seededActivities.map((a) => [a.id, a]));
  const seededSchedules = SEED_SCHEDULES.map((sch, idx) =>
    normalizeSchedule(sch, seededActMap, idx)
  );
  const initial: MasterDataBundle = {
    students: seededStudents,
    activities: seededActivities,
    schedules: seededSchedules,
    users: SEED_USERS,
    config: createDefaultMasterConfig(seededStudents, seededActivities),
    dataVersion: 1,
    lastSyncedAt: getLocalDateTimeString(),
  };
  safeSetLocalStorage(LS_KEYS.MASTER_CACHE, JSON.stringify(initial));
  return initial;
}

function saveMasterCache(bundle: MasterDataBundle): void {
  safeSetLocalStorage(LS_KEYS.MASTER_CACHE, JSON.stringify(bundle));
}

function getLocalLogs(): AttendanceLog[] {
  const raw = localStorage.getItem(LS_KEYS.LOCAL_LOGS);
  if (raw === null) {
    const seeded = createSeedAttendanceLogs();
    safeSetLocalStorage(LS_KEYS.LOCAL_LOGS, JSON.stringify(seeded));
    return seeded;
  }
  const parsed = safeJsonParse<AttendanceLog[]>(raw, []);
  if (
    parsed.length === 1 &&
    parsed[0].schedule_id === 'sch-1' &&
    (parsed[0].target_grup === 'Halaqah Al-Fatih' ||
      parsed[0].waktu_kirim?.endsWith('05:12'))
  ) {
    const seeded = createSeedAttendanceLogs();
    safeSetLocalStorage(LS_KEYS.LOCAL_LOGS, JSON.stringify(seeded));
    return seeded;
  }
  return parsed;
}

function saveLocalLogs(logs: AttendanceLog[]): void {
  safeSetLocalStorage(LS_KEYS.LOCAL_LOGS, JSON.stringify(logs));
}

function getLocalOverrides(): ScheduleOverride[] {
  const raw = localStorage.getItem(LS_KEYS.LOCAL_OVERRIDES);
  if (raw === null) {
    safeSetLocalStorage(
      LS_KEYS.LOCAL_OVERRIDES,
      JSON.stringify(SEED_OVERRIDES)
    );
    return SEED_OVERRIDES;
  }
  return safeJsonParse<ScheduleOverride[]>(raw, []);
}

function saveLocalOverrides(overrides: ScheduleOverride[]): void {
  safeSetLocalStorage(LS_KEYS.LOCAL_OVERRIDES, JSON.stringify(overrides));
}

// ==========================================
// AUTHENTICATION (LOCAL + FIREBASE AUTH)
// ==========================================

export async function restoreSession(): Promise<UserProfile | null> {
  ensureCacheScopeMatchesMode();
  if (!isOnlineMode()) {
    const savedUid = localStorage.getItem(LS_KEYS.LOCAL_SESSION);
    if (!savedUid) return null;
    const master = ensureLocalMasterSeeded();
    const matched = master.users.find(
      (u) => u.uid === savedUid && u.status_aktif
    );
    if (matched) return matched;
    if (savedUid === 'admin-1') {
      const adminUser = master.users.find(
        (u) => u.role === 'admin' && u.status_aktif
      );
      if (adminUser) {
        safeSetLocalStorage(LS_KEYS.LOCAL_SESSION, adminUser.uid);
        return adminUser;
      }
    }
    return null;
  }

  const cachedAuth = safeJsonParse<{
    uid: string;
    date: string;
    profile: UserProfile;
  } | null>(localStorage.getItem(LS_KEYS.AUTH_USER_CACHE), null);

  const auth = getFirebaseAuth();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (profile: UserProfile | null) => {
      if (settled) return;
      settled = true;
      resolve(profile);
    };

    // Offline safety timeout so launching PWA without network never hangs on splash
    const offlineTimer = isBrowserOffline()
      ? setTimeout(() => {
          if (cachedAuth?.profile && cachedAuth.profile.status_aktif !== false) {
            finish(cachedAuth.profile);
          } else {
            finish(null);
          }
        }, 2000)
      : null;

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      unsubscribe();
      if (offlineTimer) clearTimeout(offlineTimer);

      if (!fbUser) {
        if (
          isBrowserOffline() &&
          cachedAuth?.profile &&
          cachedAuth.profile.status_aktif !== false
        ) {
          finish(cachedAuth.profile);
          return;
        }
        localStorage.removeItem(LS_KEYS.AUTH_USER_CACHE);
        finish(null);
        return;
      }

      const today = getLocalDateString();
      const hasValidCachedForUid =
        Boolean(cachedAuth) &&
        cachedAuth!.uid === fbUser.uid &&
        cachedAuth!.profile.status_aktif !== false;

      if (
        hasValidCachedForUid &&
        (cachedAuth!.date === today || isBrowserOffline())
      ) {
        finish(cachedAuth!.profile);
        return;
      }

      try {
        const db = getFirebaseDb();
        const userSnap = await getDoc(doc(db, 'users', fbUser.uid));
        if (userSnap.exists()) {
          const profile = hydrateUserProfile(
            fbUser.uid,
            userSnap.data() as Record<string, unknown>,
            fbUser.email || ''
          );
          if (profile.status_aktif !== false) {
            try {
              localStorage.setItem(
                LS_KEYS.AUTH_USER_CACHE,
                JSON.stringify({ uid: fbUser.uid, date: today, profile })
              );
            } catch {
              // ignore storage errors
            }
          }
          finish(profile);
        } else {
          finish(null);
        }
      } catch {
        // Network/offline error while validating profile: fall back to last cached active profile
        if (hasValidCachedForUid) {
          finish(cachedAuth!.profile);
        } else {
          finish(null);
        }
      }
    });
  });
}

export async function loginWithEmailPassword(
  email: string,
  password: string
): Promise<UserProfile> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('Email dan kata sandi wajib diisi.');
  }

  if (!isOnlineMode()) {
    const master = ensureLocalMasterSeeded();
    const matched = master.users.find(
      (u) => u.email.toLowerCase() === cleanEmail && u.status_aktif
    );
    if (!matched) {
      throw new Error(
        'Akun tidak ditemukan pada Mode Lokal. Gunakan dahlanefde@gmail.com (Admin & Guru) atau email guru (contoh: farkhan@pesantren.id), atau klik tombol masuk cepat di bawah.'
      );
    }
    if (password.length < 4) {
      throw new Error('Kata sandi minimal 4 karakter (contoh Mode Lokal: 123456).');
    }
    safeSetLocalStorage(LS_KEYS.LOCAL_SESSION, matched.uid);
    return matched;
  }

  // Online Mode: Real Firebase Auth + 1 getDoc for profile
  const auth = getFirebaseAuth();
  let uid = '';
  try {
    const credential = await signInWithEmailAndPassword(auth, cleanEmail, password);
    uid = credential.user.uid;
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password' ||
      code === 'auth/user-not-found' ||
      code === 'auth/invalid-email'
    ) {
      throw new Error(
        'Email atau kata sandi salah, atau akun belum didaftarkan di Firebase Authentication.'
      );
    }
    if (code === 'auth/user-disabled') {
      throw new Error('Akun login ini sedang dinonaktifkan di Firebase Authentication.');
    }
    if (code === 'auth/too-many-requests') {
      throw new Error(
        'Terlalu banyak percobaan login gagal. Silakan tunggu beberapa menit lalu coba lagi.'
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error('Koneksi internet bermasalah. Gagal terhubung ke Firebase.');
    }
    throw err;
  }
  const db = getFirebaseDb();
  let userSnap;
  try {
    userSnap = await getDoc(doc(db, 'users', uid));
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (
      code === 'unavailable' ||
      msg.includes('offline') ||
      msg.includes('could not reach cloud firestore')
    ) {
      throw new Error(
        'Gagal terhubung ke server database Firestore. Periksa koneksi internet Anda lalu coba masuk kembali.'
      );
    }
    throw err;
  }

  if (!userSnap.exists()) {
    await signOut(auth);
    throw new Error(
      `Profil pengguna (users/${uid}) belum terdaftar di Firestore. Hubungi Admin Pesantren.`
    );
  }

  const data = userSnap.data();
  if (data.status_aktif === false) {
    await signOut(auth);
    throw new Error('Akun Anda berstatus non-aktif. Hubungi Admin Pesantren.');
  }

  const profile = hydrateUserProfile(
    uid,
    data as Record<string, unknown>,
    cleanEmail
  );
  try {
    localStorage.setItem(
      LS_KEYS.AUTH_USER_CACHE,
      JSON.stringify({ uid, date: getLocalDateString(), profile })
    );
  } catch {
    // ignore storage errors
  }
  return profile;
}

export function loginLocalQuick(
  role: UserRole,
  preferredUid?: string
): UserProfile {
  const master = ensureLocalMasterSeeded();
  const byPreferred = preferredUid
    ? master.users.find(
        (u) => u.uid === preferredUid && u.role === role && u.status_aktif
      )
    : undefined;
  const target =
    byPreferred ||
    master.users.find((u) => u.role === role && u.status_aktif) ||
    SEED_USERS.find((u) => u.role === role) ||
    SEED_USERS[1];
  safeSetLocalStorage(LS_KEYS.LOCAL_SESSION, target.uid);
  return target;
}

export async function logoutUser(): Promise<void> {
  localStorage.removeItem(LS_KEYS.AUTH_USER_CACHE);
  if (!isOnlineMode()) {
    localStorage.removeItem(LS_KEYS.LOCAL_SESSION);
    return;
  }
  await signOut(getFirebaseAuth());
}

// ==========================================
// MASTER DATA SYNC (QUOTA-SAVING BUNDLE + VERSION CACHE)
// NEVER uses onSnapshot — ONLY getDoc & getDocs
// ==========================================

export interface SyncResult {
  bundle: MasterDataBundle;
  fromCache: boolean;
}

export async function syncMasterData(
  force = false,
  options?: { skipUsers?: boolean }
): Promise<SyncResult> {
  ensureCacheScopeMatchesMode();
  const skipUsers = Boolean(options?.skipUsers);

  if (!isOnlineMode()) {
    const localBundle = ensureLocalMasterSeeded();
    const updated: MasterDataBundle = {
      ...localBundle,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(updated);
    return { bundle: updated, fromCache: !force };
  }

  const db = getFirebaseDb();
  const cached = safeJsonParse<MasterDataBundle | null>(
    localStorage.getItem(LS_KEYS.MASTER_CACHE),
    null
  );

  const hydrateCachedBundle = (rawCached: MasterDataBundle): MasterDataBundle => {
    const normalizedStudents = (rawCached.students || []).map((s, idx) =>
      normalizeStudent(s, idx)
    );
    const normalizedActivities = (rawCached.activities || []).map((a) =>
      normalizeActivity(a)
    );
    const actMap = new Map(normalizedActivities.map((a) => [a.id, a]));
    const normalizedSchedules = (rawCached.schedules || []).map((sch, idx) =>
      normalizeSchedule(sch, actMap, idx)
    );
    const resolvedConfig = rawCached.config
      ? normalizeMasterConfig(
          rawCached.config,
          normalizedStudents,
          normalizedActivities
        )
      : createDefaultMasterConfig(normalizedStudents, normalizedActivities);
    return {
      ...rawCached,
      students: normalizedStudents,
      activities: normalizedActivities,
      schedules: normalizedSchedules,
      config: resolvedConfig,
    };
  };

  // Offline fast-path: use cached master bundle immediately
  if (isBrowserOffline()) {
    if (cached) {
      const hydrated = hydrateCachedBundle(cached);
      if (!cached.config) saveMasterCache(hydrated);
      return { bundle: hydrated, fromCache: true };
    }
    throw new Error(
      'Perangkat sedang offline dan belum ada data tersimpan. Buka aplikasi minimal sekali saat online.'
    );
  }

  try {
    // Step 1: Read ONLY 1 document: app_metadata/version
    const versionSnap = await getDoc(doc(db, 'app_metadata', 'version'));
    const serverVersion = versionSnap.exists()
      ? Number(versionSnap.data().data_version ?? 1)
      : 1;

    const cacheHasUsersIfRequired = skipUsers || (cached?.users?.length ?? 0) > 0;
    const cacheHasConfig = Boolean(
      cached?.config &&
        Array.isArray(cached.config.programs) &&
        Array.isArray(cached.config.group_categories)
    );
    if (
      !force &&
      versionSnap.exists() &&
      cached &&
      cached.dataVersion === serverVersion &&
      cacheHasUsersIfRequired &&
      cacheHasConfig
    ) {
      return { bundle: hydrateCachedBundle(cached), fromCache: true };
    }

    // Step 2: Version changed or forced sync — fetch master bundles (1 read each for students, activities, schedules, config, staff_directory!)
    // Fallback to individual collections ONLY when bundle documents have not been created yet.
    // Note: Unauthenticated/Wali portals skip reading `staff_directory` / `users` to protect staff email PII.
    const [
      studentsSnap,
      activitiesBundleSnap,
      schedulesSnap,
      configSnap,
      staffDirectorySnap,
    ] = await Promise.all([
      getDoc(doc(db, 'master_bundles', 'students')),
      getDoc(doc(db, 'master_bundles', 'activities')).catch(() => null),
      getDoc(doc(db, 'master_bundles', 'schedules')),
      getDoc(doc(db, 'master_bundles', 'config')).catch(() => null),
      skipUsers
        ? Promise.resolve(null)
        : getDoc(doc(db, 'master_bundles', 'staff_directory')).catch(() => null),
    ]);

    const rawStudents = studentsSnap.exists()
      ? ((studentsSnap.data().items as Array<Partial<Student>>) || [])
      : [];
    const students: Student[] = rawStudents.map((s, idx) =>
      normalizeStudent(s, idx)
    );

    let activities: Activity[];
    if (activitiesBundleSnap && activitiesBundleSnap.exists()) {
      const rawActivities =
        (activitiesBundleSnap.data().items as Array<Partial<Activity>>) || [];
      activities = rawActivities.map((a) => normalizeActivity(a, a.id));
    } else {
      const activitiesSnap = await getDocs(collection(db, 'activities'));
      activities = activitiesSnap.docs.map((d) =>
        normalizeActivity(d.data() as Partial<Activity>, d.id)
      );
    }
    const activitiesMap = new Map(activities.map((a) => [a.id, a]));

    const rawSchedules = schedulesSnap.exists()
      ? ((schedulesSnap.data().items as Array<Partial<Schedule>>) || [])
      : [];
    const schedules: Schedule[] = rawSchedules.map((d, idx) =>
      normalizeSchedule(d, activitiesMap, idx)
    );

    const config: MasterConfigBundle =
      configSnap && configSnap.exists()
        ? normalizeMasterConfig(
            configSnap.data() as Partial<MasterConfigBundle>,
            students,
            activities
          )
        : createDefaultMasterConfig(students, activities);

    let users: UserProfile[] = [];
    if (!skipUsers) {
      if (staffDirectorySnap && staffDirectorySnap.exists()) {
        const rawStaff =
          (staffDirectorySnap.data().items as Array<Record<string, unknown>>) ||
          [];
        users = rawStaff
          .map((raw) => hydrateUserProfile(String(raw?.uid || ''), raw || {}))
          .filter((u) => Boolean(u.uid));
      } else {
        const usersSnap = await getDocs(collection(db, 'users'));
        users = usersSnap.docs.map((d) =>
          hydrateUserProfile(d.id, d.data() as Record<string, unknown>)
        );
      }
    }

    const freshBundle: MasterDataBundle = {
      students,
      activities,
      schedules,
      users,
      config,
      dataVersion: serverVersion,
      lastSyncedAt: getLocalDateTimeString(),
    };

    saveMasterCache(freshBundle);
    return { bundle: freshBundle, fromCache: false };
  } catch (err) {
    // Graceful network fallback: serve cached master data so app still opens on poor/dead signal
    if (cached) {
      const hydrated = hydrateCachedBundle(cached);
      if (!cached.config) saveMasterCache(hydrated);
      return { bundle: hydrated, fromCache: true };
    }
    throw err;
  }
}

async function bumpRemoteDataVersion(): Promise<number> {
  const db = getFirebaseDb();
  const versionRef = doc(db, 'app_metadata', 'version');
  await setDoc(versionRef, { data_version: increment(1) }, { merge: true });
  const snap = await getDoc(versionRef);
  return snap.exists() ? Number(snap.data().data_version ?? 1) : 1;
}

async function writeActivitiesBundle(
  db: ReturnType<typeof getFirebaseDb>,
  activities: Activity[]
): Promise<void> {
  await setDoc(doc(db, 'master_bundles', 'activities'), {
    items: activities.map((a) =>
      stripUndefinedFields(a as unknown as Record<string, unknown>)
    ),
  });
}

async function writeStaffDirectoryBundle(
  db: ReturnType<typeof getFirebaseDb>,
  users: UserProfile[]
): Promise<void> {
  await setDoc(doc(db, 'master_bundles', 'staff_directory'), {
    items: users.map((u) =>
      stripUndefinedFields(u as unknown as Record<string, unknown>)
    ),
  });
}

// ==========================================
// DAILY ATTENDANCE LOGS (1 SESSION = 1 DETERMINISTIC DOC)
// ==========================================

function stripUndefinedFields<T extends Record<string, unknown>>(
  obj: T
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined)
  );
}

function sanitizeTidakHadirMap(raw: unknown): Record<string, AbsenceValue> {
  const clean: Record<string, AbsenceValue> = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [studentId, status] of Object.entries(
    raw as Record<string, unknown>
  )) {
    const normalized = normalizeAbsenceValue(status);
    if (normalized) {
      clean[studentId] = normalized;
    }
  }
  return clean;
}

function normalizeScheduleUnit(raw: unknown): ScheduleUnit | undefined {
  if (raw === 'semua' || raw === 'putra' || raw === 'putri') {
    return raw;
  }
  return undefined;
}

function lookupScheduleUnitFromCache(scheduleId: string): ScheduleUnit | undefined {
  if (!scheduleId) return undefined;
  const cachedMaster = safeJsonParse<MasterDataBundle | null>(
    localStorage.getItem(LS_KEYS.MASTER_CACHE),
    null
  );
  const found = cachedMaster?.schedules?.find((s) => s.id === scheduleId);
  return found ? normalizeScheduleUnit(found.unit) : undefined;
}

function hasCombinedScheduleForProgram(programId: string): boolean {
  const cleanProg = (programId || '').trim();
  if (!cleanProg) return false;
  const cachedMaster = safeJsonParse<MasterDataBundle | null>(
    localStorage.getItem(LS_KEYS.MASTER_CACHE),
    null
  );
  if (!cachedMaster?.schedules?.length) return false;
  const activityById = new Map(
    (cachedMaster.activities || []).map((a) => [a.id, a])
  );
  return cachedMaster.schedules.some((sch) => {
    if (sch.unit !== 'semua') return false;
    const linkedAct = activityById.get(sch.activity_id);
    const resolvedProg =
      sch.program_id?.trim() ||
      (linkedAct ? inferActivityProgramId(linkedAct) : 'ponpes');
    return resolvedProg === cleanProg;
  });
}

export function getRecapShardKey(
  monthKey: string,
  programId?: string,
  unit?: ScheduleUnit
): string {
  const cleanProg = (programId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (cleanProg && (unit === 'putra' || unit === 'putri' || unit === 'semua')) {
    return `${monthKey}_${cleanProg}_${unit}`;
  }
  return monthKey;
}

export function getSubjectProgressKey(
  targetGrup: string,
  subjectId?: string,
  activityId?: string
): string {
  return `${(targetGrup || '').trim()}__${(subjectId || activityId || '').trim()}`;
}

function buildMonthlyRecapEntry(
  record: AttendanceLog,
  participantCount?: number
): MonthlyRecapEntry {
  const entry: MonthlyRecapEntry = {
    t: record.tanggal,
    a: record.activity_id,
    s: record.schedule_id,
    w:
      typeof record.jp_weight === 'number' &&
      Number.isFinite(record.jp_weight) &&
      record.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(record.jp_weight)))
        : 1,
    n: sanitizeTidakHadirMap(record.tidak_hadir),
  };
  if (typeof record.program_id === 'string' && record.program_id.trim()) {
    entry.p = record.program_id.trim();
  }
  if (
    typeof participantCount === 'number' &&
    Number.isFinite(participantCount) &&
    participantCount >= 0
  ) {
    entry.c = Math.round(participantCount);
  }
  return entry;
}

function hydrateAttendanceLog(
  docId: string,
  d: Record<string, unknown>,
  fallbackTanggal = ''
): AttendanceLog {
  const tidakHadir = sanitizeTidakHadirMap(d.tidak_hadir);
  const absentIds = Array.isArray(d.absent_ids)
    ? (d.absent_ids as string[])
    : Object.keys(tidakHadir);
  const scheduleIdStr = String(d.schedule_id || '');
  const resolvedUnit: ScheduleUnit =
    normalizeScheduleUnit(d.unit) ??
    lookupScheduleUnitFromCache(scheduleIdStr) ??
    'putra';
  const log: AttendanceLog = {
    id: docId,
    tanggal: String(d.tanggal || fallbackTanggal),
    activity_id: String(d.activity_id || ''),
    schedule_id: scheduleIdStr,
    target_grup: String(d.target_grup || ''),
    unit: resolvedUnit,
    guru_terjadwal_id: String(d.guru_terjadwal_id || ''),
    guru_pengisi_id: String(d.guru_pengisi_id || ''),
    guru_pengisi_nama: d.guru_pengisi_nama
      ? String(d.guru_pengisi_nama)
      : undefined,
    is_pengganti: Boolean(d.is_pengganti),
    alasan_ganti: String(d.alasan_ganti || ''),
    tidak_hadir: tidakHadir,
    absent_ids: absentIds,
    catatan: String(d.catatan || ''),
    foto_url: String(d.foto_url || ''),
    foto_thumb: String(d.foto_thumb || ''),
    waktu_kirim: String(d.waktu_kirim || ''),
  };

  if (typeof d.program_id === 'string' && d.program_id.trim()) {
    log.program_id = d.program_id.trim();
  }
  if (typeof d.subject_id === 'string' && d.subject_id.trim()) {
    log.subject_id = d.subject_id.trim();
  }
  if (
    typeof d.jp_weight === 'number' &&
    Number.isFinite(d.jp_weight) &&
    d.jp_weight > 0
  ) {
    log.jp_weight = d.jp_weight;
  }
  if (typeof d.target_category_id === 'string' && d.target_category_id.trim()) {
    log.target_category_id = d.target_category_id.trim();
  }
  if (typeof d.jurnal_materi === 'string' && d.jurnal_materi.trim()) {
    log.jurnal_materi = d.jurnal_materi;
  }
  if (typeof d.jurnal_referensi === 'string' && d.jurnal_referensi.trim()) {
    log.jurnal_referensi = d.jurnal_referensi;
  }
  if (
    typeof d.jurnal_tindak_lanjut === 'string' &&
    d.jurnal_tindak_lanjut.trim()
  ) {
    log.jurnal_tindak_lanjut = d.jurnal_tindak_lanjut;
  }

  return log;
}

interface AdminDailyCacheEntry {
  tanggal: string;
  logs: Record<string, AttendanceLog>;
  updatedAt: string;
}

function readAdminDailyCache(): Record<string, AdminDailyCacheEntry> {
  return safeJsonParse<Record<string, AdminDailyCacheEntry>>(
    localStorage.getItem(LS_KEYS.ADMIN_DAILY_CACHE),
    {}
  );
}

function writeAdminDailyCache(
  tanggal: string,
  logs: Record<string, AttendanceLog>
): void {
  const all = readAdminDailyCache();
  all[tanggal] = {
    tanggal,
    logs,
    updatedAt: getLocalDateTimeString(),
  };
  // Keep only 2 most recent dates so localStorage stays lightweight within 5 MB cap
  const prunedEntries = Object.entries(all)
    .sort((a, b) => (b[1].updatedAt || '').localeCompare(a[1].updatedAt || ''))
    .slice(0, 2);
  const pruned: Record<string, AdminDailyCacheEntry> = {};
  for (const [k, v] of prunedEntries) {
    pruned[k] = v;
  }
  try {
    localStorage.setItem(LS_KEYS.ADMIN_DAILY_CACHE, JSON.stringify(pruned));
  } catch {
    // ignore storage quota errors
  }
}

function upsertRecordInAdminDailyCache(record: AttendanceLog): void {
  if (!record.tanggal || !record.schedule_id) return;
  const all = readAdminDailyCache();
  const existing = all[record.tanggal];
  const nextLogs: Record<string, AttendanceLog> = {
    ...(existing?.logs || {}),
    [record.schedule_id]: record,
  };
  writeAdminDailyCache(record.tanggal, nextLogs);
}

function removeRecordFromAdminDailyCache(
  tanggal: string,
  scheduleId: string
): void {
  if (!tanggal || !scheduleId) return;
  const all = readAdminDailyCache();
  const existing = all[tanggal];
  if (!existing || !existing.logs?.[scheduleId]) return;
  const nextLogs = { ...existing.logs };
  delete nextLogs[scheduleId];
  writeAdminDailyCache(tanggal, nextLogs);
}

export async function fetchAttendanceByDate(
  tanggal: string
): Promise<Record<string, AttendanceLog>> {
  const map: Record<string, AttendanceLog> = {};

  if (!isOnlineMode()) {
    const logs = getLocalLogs().filter((l) => l.tanggal === tanggal);
    for (const log of logs) {
      map[log.schedule_id] = log;
    }
    return map;
  }

  const cachedForDate = readAdminDailyCache()[tanggal]?.logs;
  if (isBrowserOffline()) {
    return cachedForDate ? { ...cachedForDate } : {};
  }

  try {
    const db = getFirebaseDb();
    const q = query(
      collection(db, 'attendance_logs'),
      where('tanggal', '==', tanggal)
    );
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const log = hydrateAttendanceLog(
        docSnap.id,
        docSnap.data() as Record<string, unknown>,
        tanggal
      );
      map[log.schedule_id] = log;
    });
    writeAdminDailyCache(tanggal, map);
    return map;
  } catch {
    return cachedForDate ? { ...cachedForDate } : {};
  }
}

/**
 * Quota-saving fetch for Wali Santri: reads ONLY the deterministic docs
 * (${tanggal}_${scheduleId}) belonging to the child's own schedules/group.
 */
export async function fetchAttendanceForSchedules(
  tanggal: string,
  scheduleIds: string[]
): Promise<Record<string, AttendanceLog>> {
  const map: Record<string, AttendanceLog> = {};
  const uniqueIds = Array.from(new Set(scheduleIds.filter(Boolean)));
  if (uniqueIds.length === 0) return map;

  if (!isOnlineMode()) {
    const idSet = new Set(uniqueIds);
    const logs = getLocalLogs().filter(
      (l) => l.tanggal === tanggal && idSet.has(l.schedule_id)
    );
    for (const log of logs) {
      map[log.schedule_id] = log;
    }
    return map;
  }

  const db = getFirebaseDb();
  const snaps = await Promise.all(
    uniqueIds.map((sid) =>
      getDoc(doc(db, 'attendance_logs', `${tanggal}_${sid}`))
    )
  );

  snaps.forEach((docSnap) => {
    if (!docSnap.exists()) return;
    const log = hydrateAttendanceLog(
      docSnap.id,
      docSnap.data() as Record<string, unknown>,
      tanggal
    );
    map[log.schedule_id] = log;
  });

  return map;
}

interface GuruAttendanceCacheEntry {
  userId: string;
  tanggal: string;
  logs: Record<string, AttendanceLog>;
  badalScheduleIds: string[];
  updatedAt: string;
}

function readGuruCacheMap(): Record<string, GuruAttendanceCacheEntry> {
  return safeJsonParse<Record<string, GuruAttendanceCacheEntry>>(
    localStorage.getItem(LS_KEYS.GURU_ATTENDANCE_CACHE),
    {}
  );
}

function writeGuruCacheEntry(entry: GuruAttendanceCacheEntry): void {
  const cacheMap = readGuruCacheMap();
  const key = `${entry.userId}::${entry.tanggal}`;
  cacheMap[key] = entry;

  // Keep only the 7 most recently updated entries so localStorage stays compact
  const sortedEntries = Object.entries(cacheMap)
    .sort((a, b) => (b[1].updatedAt || '').localeCompare(a[1].updatedAt || ''))
    .slice(0, 7);
  const pruned: Record<string, GuruAttendanceCacheEntry> = {};
  for (const [k, v] of sortedEntries) {
    pruned[k] = v;
  }

  try {
    localStorage.setItem(LS_KEYS.GURU_ATTENDANCE_CACHE, JSON.stringify(pruned));
  } catch {
    // ignore quota exceeded
  }
}

function upsertRecordInGuruCache(record: AttendanceLog): void {
  if (!record.guru_pengisi_id || !record.tanggal || !record.schedule_id) return;
  const cacheMap = readGuruCacheMap();
  const key = `${record.guru_pengisi_id}::${record.tanggal}`;
  const existing: GuruAttendanceCacheEntry = cacheMap[key] || {
    userId: record.guru_pengisi_id,
    tanggal: record.tanggal,
    logs: {},
    badalScheduleIds: [],
    updatedAt: '',
  };

  const nextLogs = {
    ...existing.logs,
    [record.schedule_id]: record,
  };
  const nextBadalIds = Array.from(
    new Set(
      record.is_pengganti && record.guru_terjadwal_id !== record.guru_pengisi_id
        ? [...existing.badalScheduleIds, record.schedule_id]
        : existing.badalScheduleIds
    )
  );

  writeGuruCacheEntry({
    ...existing,
    logs: nextLogs,
    badalScheduleIds: nextBadalIds,
    updatedAt: getLocalDateTimeString(),
  });

  // Also update scheduled teacher's entry on the same device if it exists
  if (
    record.guru_terjadwal_id &&
    record.guru_terjadwal_id !== record.guru_pengisi_id
  ) {
    const ownerKey = `${record.guru_terjadwal_id}::${record.tanggal}`;
    const ownerEntry = cacheMap[ownerKey];
    if (ownerEntry) {
      writeGuruCacheEntry({
        ...ownerEntry,
        logs: {
          ...ownerEntry.logs,
          [record.schedule_id]: record,
        },
        updatedAt: getLocalDateTimeString(),
      });
    }
  }
}

function removeRecordFromGuruCache(tanggal: string, scheduleId: string): void {
  if (!tanggal || !scheduleId) return;
  const cacheMap = readGuruCacheMap();
  let changed = false;
  const nextMap: Record<string, GuruAttendanceCacheEntry> = { ...cacheMap };

  for (const [key, entry] of Object.entries(cacheMap)) {
    if (entry.tanggal !== tanggal) continue;
    const hasLog = Boolean(entry.logs?.[scheduleId]);
    const hasBadal = Array.isArray(entry.badalScheduleIds)
      ? entry.badalScheduleIds.includes(scheduleId)
      : false;
    if (!hasLog && !hasBadal) continue;

    const nextLogs = { ...entry.logs };
    delete nextLogs[scheduleId];
    nextMap[key] = {
      ...entry,
      logs: nextLogs,
      badalScheduleIds: (entry.badalScheduleIds || []).filter(
        (id) => id !== scheduleId
      ),
      updatedAt: getLocalDateTimeString(),
    };
    changed = true;
  }

  if (changed) {
    try {
      localStorage.setItem(
        LS_KEYS.GURU_ATTENDANCE_CACHE,
        JSON.stringify(nextMap)
      );
    } catch {
      // ignore storage quota errors
    }
  }
}

/**
 * Quota-saving fetch for Guru:
 * - Reads ONLY this teacher's own schedules + any Badal schedules they performed.
 * - Uses device cache (localStorage) for logs already saved/fetched on this date,
 *   so reopening the app later in the day checks ONLY unfilled own schedules
 *   (or 0 reads if all 8 own schedules are already done).
 */
export async function fetchGuruAttendanceByDate(params: {
  userId: string;
  tanggal: string;
  ownScheduleIds: string[];
  forceRefresh?: boolean;
}): Promise<Record<string, AttendanceLog>> {
  const { userId, tanggal, ownScheduleIds, forceRefresh = false } = params;
  const uniqueOwnIds = Array.from(new Set(ownScheduleIds.filter(Boolean)));
  const ownSet = new Set(uniqueOwnIds);

  if (!isOnlineMode()) {
    const map: Record<string, AttendanceLog> = {};
    const logs = getLocalLogs().filter(
      (l) =>
        l.tanggal === tanggal &&
        (ownSet.has(l.schedule_id) || l.guru_pengisi_id === userId)
    );
    const badalIds: string[] = [];
    for (const log of logs) {
      map[log.schedule_id] = log;
      if (!ownSet.has(log.schedule_id) && log.guru_pengisi_id === userId) {
        badalIds.push(log.schedule_id);
      }
    }
    writeGuruCacheEntry({
      userId,
      tanggal,
      logs: map,
      badalScheduleIds: badalIds,
      updatedAt: getLocalDateTimeString(),
    });
    return map;
  }

  const cacheMap = readGuruCacheMap();
  const existing = cacheMap[`${userId}::${tanggal}`];
  const cachedLogs = existing?.logs || {};
  const cachedBadalIds = existing?.badalScheduleIds || [];

  if (isBrowserOffline()) {
    return cachedLogs;
  }

  if (forceRefresh) {
    try {
      const targetIds = Array.from(new Set([...uniqueOwnIds, ...cachedBadalIds]));
      const freshMap = await fetchAttendanceForSchedules(tanggal, targetIds);
      const scopedMap: Record<string, AttendanceLog> = {};
      const keptBadalIds: string[] = [];

      for (const [sid, log] of Object.entries(freshMap)) {
        if (ownSet.has(sid) || log.guru_pengisi_id === userId) {
          scopedMap[sid] = log;
          if (!ownSet.has(sid) && log.guru_pengisi_id === userId) {
            keptBadalIds.push(sid);
          }
        }
      }

      writeGuruCacheEntry({
        userId,
        tanggal,
        logs: scopedMap,
        badalScheduleIds: keptBadalIds,
        updatedAt: getLocalDateTimeString(),
      });
      return scopedMap;
    } catch {
      return cachedLogs;
    }
  }

  const missingOwnIds = uniqueOwnIds.filter(
    (sid) => !Object.prototype.hasOwnProperty.call(cachedLogs, sid)
  );

  if (missingOwnIds.length === 0) {
    return cachedLogs;
  }

  try {
    const fetchedMissing = await fetchAttendanceForSchedules(
      tanggal,
      missingOwnIds
    );
    const mergedLogs: Record<string, AttendanceLog> = {
      ...cachedLogs,
      ...fetchedMissing,
    };

    writeGuruCacheEntry({
      userId,
      tanggal,
      logs: mergedLogs,
      badalScheduleIds: cachedBadalIds,
      updatedAt: getLocalDateTimeString(),
    });

    return mergedLogs;
  } catch {
    return cachedLogs;
  }
}

export function upsertPendingLogInLocalCache(record: AttendanceLog): void {
  // Store lightweight metadata copy (omit huge base64 strings from localStorage;
  // full HD photo stays safely inside IndexedDB outbox)
  const lightweightCopy: AttendanceLog = {
    ...record,
    foto_url: record.foto_url.startsWith('data:') ? '' : record.foto_url,
    foto_thumb: record.foto_thumb.startsWith('data:') ? '' : record.foto_thumb,
    pending_sync: true,
  };
  upsertRecordInGuruCache(lightweightCopy);
  upsertRecordInAdminDailyCache(lightweightCopy);
}

/**
 * Clears an optimistic pending_sync entry from local Guru & Admin daily caches
 * when a user discards a queued offline item.
 */
export function removePendingLogFromLocalCache(
  tanggal: string,
  scheduleId: string
): void {
  removeRecordFromGuruCache(tanggal, scheduleId);
  removeRecordFromAdminDailyCache(tanggal, scheduleId);
}

/**
 * On-demand single-session check when a Guru selects another teacher's group for Badal.
 * Reads at most 1 deterministic doc and caches it if performed by this Guru.
 */
export async function fetchSingleScheduleLogForGuru(params: {
  userId: string;
  tanggal: string;
  scheduleId: string;
}): Promise<AttendanceLog | null> {
  const { userId, tanggal, scheduleId } = params;
  const map = await fetchAttendanceForSchedules(tanggal, [scheduleId]);
  const found = map[scheduleId] || null;
  if (found && found.guru_pengisi_id === userId) {
    upsertRecordInGuruCache(found);
  }
  return found;
}

export interface WaliYesterdayBundle {
  yesterdayLogs: Record<string, AttendanceLog>;
  yesterdayLogsLoaded: boolean;
  absenceLogs: AttendanceLog[];
  cachedAt: string;
  fromCache: boolean;
}

interface WaliYesterdayCacheEntry {
  viewDate: string;
  targetDate: string;
  scheduleSig: string;
  yesterdayLogs: Record<string, AttendanceLog>;
  /** Undefined in legacy cache entries (which always included yesterdayLogs) */
  yesterdayLogsLoaded?: boolean;
  absenceLogs: AttendanceLog[];
  cachedAt: string;
}

function clearWaliYesterdayCache(): void {
  try {
    localStorage.removeItem(LS_KEYS.WALI_YESTERDAY_CACHE);
  } catch {
    // ignore storage errors
  }
}

function saveWaliYesterdayCacheEntry(
  cacheMap: Record<string, WaliYesterdayCacheEntry>,
  studentId: string,
  viewDate: string,
  entry: WaliYesterdayCacheEntry
): void {
  // Prune stale dates from other days to keep localStorage tiny
  const prunedMap: Record<string, WaliYesterdayCacheEntry> = {};
  for (const [key, item] of Object.entries(cacheMap)) {
    if (item && item.viewDate === viewDate) {
      prunedMap[key] = item;
    }
  }
  prunedMap[studentId] = entry;

  try {
    localStorage.setItem(
      LS_KEYS.WALI_YESTERDAY_CACHE,
      JSON.stringify(prunedMap)
    );
  } catch {
    // ignore quota exceeded
  }
}

/**
 * Two-stage full-day device cache for Wali Santri ("Mode Data Kemarin"):
 * - Stage 1 (includeYesterdaySessions = false): Fetches ONLY the child's absenceLogs (I/S/A)
 *   once per calendar day (0 extra reads on filter switches or reopens).
 * - Stage 2 (includeYesterdaySessions = true): Lazy-loads yesterday's per-session logs
 *   only when the parent expands the "Kehadiran Kemarin" (>) card, then caches them
 *   for the rest of the day (0 extra reads on subsequent expand/collapse or reopens).
 */
export async function fetchWaliYesterdayData(params: {
  studentId: string;
  viewDate: string;
  targetDate: string;
  scheduleIds: string[];
  forceRefresh?: boolean;
  includeYesterdaySessions?: boolean;
}): Promise<WaliYesterdayBundle> {
  const {
    studentId,
    viewDate,
    targetDate,
    scheduleIds,
    forceRefresh = false,
    includeYesterdaySessions = false,
  } = params;
  const uniqueIds = Array.from(new Set(scheduleIds.filter(Boolean))).sort();
  const scheduleSig = uniqueIds.join('|');

  const cacheMap = safeJsonParse<Record<string, WaliYesterdayCacheEntry>>(
    localStorage.getItem(LS_KEYS.WALI_YESTERDAY_CACHE),
    {}
  );
  const existing = cacheMap[studentId];
  const isSameDayCache = Boolean(
    existing &&
      existing.viewDate === viewDate &&
      existing.targetDate === targetDate &&
      existing.scheduleSig === scheduleSig
  );
  const existingSessionsLoaded = isSameDayCache
    ? existing!.yesterdayLogsLoaded !== undefined
      ? existing!.yesterdayLogsLoaded
      : true
    : false;

  if (!forceRefresh && isSameDayCache) {
    // Stage 1 hit or Stage 2 already cached today -> 0 Firebase Reads
    if (!includeYesterdaySessions || existingSessionsLoaded) {
      return {
        yesterdayLogs: existingSessionsLoaded ? existing!.yesterdayLogs : {},
        yesterdayLogsLoaded: existingSessionsLoaded,
        absenceLogs: existing!.absenceLogs,
        cachedAt: existing!.cachedAt,
        fromCache: true,
      };
    }

    // Stage 2 lazy-load: absenceLogs already cached today, fetch ONLY yesterday's sessions
    if (isOnlineMode() && isBrowserOffline()) {
      throw new Error(
        'Perangkat sedang offline dan rincian sesi kemarin belum tersimpan di perangkat.'
      );
    }

    const yesterdayLogs = await fetchAttendanceForSchedules(targetDate, uniqueIds);
    const cachedAt = getLocalDateTimeString();
    const nextEntry: WaliYesterdayCacheEntry = {
      ...existing!,
      yesterdayLogs,
      yesterdayLogsLoaded: true,
      cachedAt,
    };
    saveWaliYesterdayCacheEntry(cacheMap, studentId, viewDate, nextEntry);

    return {
      yesterdayLogs,
      yesterdayLogsLoaded: true,
      absenceLogs: existing!.absenceLogs,
      cachedAt,
      fromCache: false,
    };
  }

  if (isOnlineMode() && isBrowserOffline()) {
    if (existing) {
      const cachedSessionsLoaded =
        existing.yesterdayLogsLoaded !== undefined
          ? existing.yesterdayLogsLoaded
          : true;
      if (includeYesterdaySessions && !cachedSessionsLoaded) {
        throw new Error(
          'Perangkat sedang offline dan rincian sesi kemarin belum tersimpan di perangkat.'
        );
      }
      return {
        yesterdayLogs: cachedSessionsLoaded ? existing.yesterdayLogs : {},
        yesterdayLogsLoaded: cachedSessionsLoaded,
        absenceLogs: existing.absenceLogs,
        cachedAt: existing.cachedAt,
        fromCache: true,
      };
    }
    throw new Error(
      'Perangkat sedang offline dan riwayat santri ini belum tersimpan di perangkat.'
    );
  }

  try {
    let yesterdayLogs: Record<string, AttendanceLog> = {};
    let absenceLogs: AttendanceLog[] = [];
    let yesterdayLogsLoaded = false;

    if (includeYesterdaySessions) {
      const [sessionsMap, absList] = await Promise.all([
        fetchAttendanceForSchedules(targetDate, uniqueIds),
        fetchStudentAbsenceLogs(studentId, { forceRefresh: Boolean(forceRefresh) }),
      ]);
      yesterdayLogs = sessionsMap;
      absenceLogs = absList;
      yesterdayLogsLoaded = true;
    } else {
      absenceLogs = await fetchStudentAbsenceLogs(studentId, {
        forceRefresh: Boolean(forceRefresh),
      });
      yesterdayLogs = {};
      yesterdayLogsLoaded = false;
    }

    const cachedAt = getLocalDateTimeString();
    const nextEntry: WaliYesterdayCacheEntry = {
      viewDate,
      targetDate,
      scheduleSig,
      yesterdayLogs,
      yesterdayLogsLoaded,
      absenceLogs,
      cachedAt,
    };

    saveWaliYesterdayCacheEntry(cacheMap, studentId, viewDate, nextEntry);

    return {
      yesterdayLogs,
      yesterdayLogsLoaded,
      absenceLogs,
      cachedAt,
      fromCache: false,
    };
  } catch (err) {
    if (existing && !forceRefresh) {
      const cachedSessionsLoaded =
        existing.yesterdayLogsLoaded !== undefined
          ? existing.yesterdayLogsLoaded
          : true;
      return {
        yesterdayLogs: cachedSessionsLoaded ? existing.yesterdayLogs : {},
        yesterdayLogsLoaded: cachedSessionsLoaded,
        absenceLogs: existing.absenceLogs,
        cachedAt: existing.cachedAt,
        fromCache: true,
      };
    }
    throw err;
  }
}

interface StudentAbsenceCacheEntry {
  fetchedAt: number;
  logs: AttendanceLog[];
}

const STUDENT_ABSENCE_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_STUDENT_ABSENCES = 40;

function readStudentAbsenceCacheMap(): Record<string, StudentAbsenceCacheEntry> {
  return safeJsonParse<Record<string, StudentAbsenceCacheEntry>>(
    localStorage.getItem(LS_KEYS.STUDENT_ABSENCE_CACHE),
    {}
  );
}

function writeStudentAbsenceCacheEntry(
  studentId: string,
  logs: AttendanceLog[]
): void {
  try {
    const map = readStudentAbsenceCacheMap();
    // Keep cache compact by stripping inline data-URL photos
    const compactLogs: AttendanceLog[] = logs.map((l) => ({
      ...l,
      foto_url: l.foto_url?.startsWith('data:') ? '' : l.foto_url || '',
      foto_thumb: l.foto_thumb?.startsWith('data:') ? '' : l.foto_thumb || '',
    }));
    map[studentId] = {
      fetchedAt: Date.now(),
      logs: compactLogs,
    };

    const entries = Object.entries(map);
    if (entries.length > MAX_CACHED_STUDENT_ABSENCES) {
      entries.sort((a, b) => (b[1]?.fetchedAt || 0) - (a[1]?.fetchedAt || 0));
      const trimmed = Object.fromEntries(
        entries.slice(0, MAX_CACHED_STUDENT_ABSENCES)
      );
      localStorage.setItem(
        LS_KEYS.STUDENT_ABSENCE_CACHE,
        JSON.stringify(trimmed)
      );
      return;
    }

    localStorage.setItem(LS_KEYS.STUDENT_ABSENCE_CACHE, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearStudentAbsenceCache(): void {
  try {
    localStorage.removeItem(LS_KEYS.STUDENT_ABSENCE_CACHE);
  } catch {
    // ignore storage errors
  }
}

export function getCachedStudentAbsenceLogs(
  studentId: string
): AttendanceLog[] | null {
  if (!isOnlineMode()) return null;
  const entry = readStudentAbsenceCacheMap()[studentId];
  if (!entry || !Array.isArray(entry.logs)) return null;
  if (Date.now() - entry.fetchedAt >= STUDENT_ABSENCE_CACHE_TTL_MS) {
    return null;
  }
  return entry.logs;
}

/**
 * Fetches absence history for a specific student.
 * Online Mode: quota-saving query where("absent_ids", "array-contains", studentId) via getDocs (NO onSnapshot)
 * with a bounded 10-minute LRU localStorage cache so repeated student clicks cost 0 reads.
 * Local Mode: filters directly from localStorage attendance logs.
 */
export async function fetchStudentAbsenceLogs(
  studentId: string,
  options?: { forceRefresh?: boolean }
): Promise<AttendanceLog[]> {
  if (!isOnlineMode()) {
    return getLocalLogs()
      .filter((log) => {
        const hasInIds =
          Array.isArray(log.absent_ids) && log.absent_ids.includes(studentId);
        const hasInMap = Boolean(
          log.tidak_hadir &&
            Object.prototype.hasOwnProperty.call(log.tidak_hadir, studentId)
        );
        return hasInIds || hasInMap;
      })
      .map((log) => ({
        ...log,
        absent_ids: Array.isArray(log.absent_ids)
          ? log.absent_ids
          : Object.keys(log.tidak_hadir || {}),
      }))
      .sort((a, b) => {
        const dateCmp = b.tanggal.localeCompare(a.tanggal);
        if (dateCmp !== 0) return dateCmp;
        return (b.waktu_kirim || '').localeCompare(a.waktu_kirim || '');
      });
  }

  const cachedEntry = readStudentAbsenceCacheMap()[studentId];
  if (
    !options?.forceRefresh &&
    cachedEntry &&
    Array.isArray(cachedEntry.logs) &&
    Date.now() - cachedEntry.fetchedAt < STUDENT_ABSENCE_CACHE_TTL_MS
  ) {
    return cachedEntry.logs;
  }

  if (isBrowserOffline()) {
    if (cachedEntry && Array.isArray(cachedEntry.logs)) {
      return cachedEntry.logs;
    }
    const currentMonth = getLocalMonthFolder();
    const cachedRecap = getCachedMonthlyRecap(currentMonth);
    if (!cachedRecap) return [];
    const fallbackLogs: AttendanceLog[] = [];
    for (const [logId, entry] of Object.entries(cachedRecap.logs)) {
      const code = entry.n?.[studentId];
      if (!code) continue;
      fallbackLogs.push({
        id: logId,
        tanggal: entry.t,
        activity_id: entry.a,
        schedule_id: entry.s,
        target_grup: '',
        guru_terjadwal_id: '',
        guru_pengisi_id: '',
        is_pengganti: false,
        alasan_ganti: '',
        tidak_hadir: { [studentId]: code },
        absent_ids: [studentId],
        foto_url: '',
        foto_thumb: '',
        waktu_kirim: '',
      });
    }
    return fallbackLogs.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }

  const db = getFirebaseDb();
  const q = query(
    collection(db, 'attendance_logs'),
    where('absent_ids', 'array-contains', studentId)
  );
  const snap = await getDocs(q);

  const results: AttendanceLog[] = [];
  snap.forEach((docSnap) => {
    results.push(
      hydrateAttendanceLog(
        docSnap.id,
        docSnap.data() as Record<string, unknown>
      )
    );
  });

  const sorted = results.sort((a, b) => {
    const dateCmp = b.tanggal.localeCompare(a.tanggal);
    if (dateCmp !== 0) return dateCmp;
    return (b.waktu_kirim || '').localeCompare(a.waktu_kirim || '');
  });
  writeStudentAbsenceCacheEntry(studentId, sorted);
  return sorted;
}

// ==========================================
// MONTHLY RECAP (1-DOCUMENT / 1-READ DISCIPLINE SUMMARY)
// ==========================================

interface MonthlyRecapCacheEnvelope {
  month: string;
  docId?: string;
  fetchedAt: number;
  missing?: boolean;
  recap: MonthlyRecapDoc;
}

interface MonthlyRecapMultiCache {
  byMonth: Record<string, MonthlyRecapCacheEnvelope>;
}

const MONTHLY_RECAP_CURRENT_TTL_MS = 2 * 60 * 1000;
const MONTHLY_RECAP_PAST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHED_RECAP_MONTHS = 64;

export const MONTHLY_RECAP_RULES_SNIPPET = `    function isValidMonthKey(key) {
      return key is string
        && key.size() == 7
        && key.matches('^[0-9]{4}-[0-9]{2}$');
    }

    function isValidRecapDocId(recapId) {
      return recapId is string
        && recapId.size() >= 7
        && recapId.size() <= 96
        && recapId.matches('^[0-9]{4}-[0-9]{2}(_[a-zA-Z0-9\\\\-]+_(putra|putri))?$');
    }

    function isValidMonthlyRecap(data, recapId) {
      return data.keys().hasAll(['month', 'updated_at', 'logs'])
        && data.keys().hasOnly(['month', 'updated_at', 'logs', 'program_id', 'unit'])
        && isValidMonthKey(data.month)
        && recapId.matches('^' + data.month + '.*$')
        && data.updated_at is string
        && data.updated_at.size() >= 1
        && data.updated_at.size() <= 32
        && (!('program_id' in data) || (data.program_id is string && data.program_id.size() >= 1 && data.program_id.size() <= 64))
        && (!('unit' in data) || data.unit in ['putra', 'putri'])
        && data.logs is map
        && data.logs.size() <= 4000;
    }

    match /monthly_recaps/{recapId} {
      allow get: if isActiveStaff() && isValidRecapDocId(recapId);
      allow create, update: if isActiveStaff()
        && isValidRecapDocId(recapId)
        && isValidMonthlyRecap(incoming(), recapId);
      allow delete: if isAdmin() && isValidRecapDocId(recapId);
    }`;

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '').toLowerCase();
  if (code.includes('permission-denied') || code.includes('permission_denied')) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied') ||
    msg.includes('permission denied')
  );
}

function sanitizeMonthlyRecapLogs(
  rawLogs: unknown
): Record<string, MonthlyRecapEntry> {
  const clean: Record<string, MonthlyRecapEntry> = {};
  if (!rawLogs || typeof rawLogs !== 'object') return clean;

  for (const [logId, rawEntry] of Object.entries(
    rawLogs as Record<string, unknown>
  )) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const e = rawEntry as Record<string, unknown>;
    const t = String(e.t || '');
    const a = String(e.a || '');
    const s = String(e.s || '');
    const rawN = e.n;
    if (!t || !rawN || typeof rawN !== 'object') continue;

    const cleanN = sanitizeTidakHadirMap(rawN);
    if (Object.keys(cleanN).length > 0) {
      const entry: MonthlyRecapEntry = { t, a, s, n: cleanN };
      if (typeof e.p === 'string' && e.p.trim()) {
        entry.p = e.p.trim();
      }
      if (typeof e.w === 'number' && Number.isFinite(e.w) && e.w > 0) {
        entry.w = e.w;
      }
      if (typeof e.c === 'number' && Number.isFinite(e.c)) {
        entry.c = e.c;
      }
      clean[logId] = entry;
    }
  }
  return clean;
}

function readMonthlyRecapMultiCache(): Record<string, MonthlyRecapCacheEnvelope> {
  ensureCacheScopeMatchesMode();
  const raw = safeJsonParse<
    MonthlyRecapMultiCache | MonthlyRecapCacheEnvelope | null
  >(localStorage.getItem(LS_KEYS.MONTHLY_RECAP_CACHE), null);
  if (!raw) return {};

  // Multi-month map format
  if ('byMonth' in raw && raw.byMonth && typeof raw.byMonth === 'object') {
    return raw.byMonth;
  }

  // Backward-compatible single-month format migration
  if (
    'month' in raw &&
    typeof raw.month === 'string' &&
    raw.recap &&
    typeof raw.recap.logs === 'object'
  ) {
    return { [raw.month]: raw };
  }
  return {};
}

function readMonthlyRecapCacheEnvelope(
  docId: string
): MonthlyRecapCacheEnvelope | null {
  const byMonth = readMonthlyRecapMultiCache();
  const entry = byMonth[docId];
  if (
    entry &&
    (entry.docId === docId || entry.month === docId) &&
    entry.recap &&
    typeof entry.recap.logs === 'object'
  ) {
    return entry;
  }
  return null;
}

export interface MonthlyRecapReadOptions {
  forceRefresh?: boolean;
  programIds?: string[];
  units?: ScheduleUnit[];
}

function resolveRecapQueryTargets(
  monthKey: string,
  options?: { programIds?: string[]; units?: ScheduleUnit[] }
): { legacyId: string; shardIds: string[] } {
  let programIds = (options?.programIds || [])
    .map((p) => p.trim())
    .filter(Boolean);

  if (programIds.length === 0) {
    const cachedMaster = safeJsonParse<MasterDataBundle | null>(
      localStorage.getItem(LS_KEYS.MASTER_CACHE),
      null
    );
    const configPrograms = cachedMaster?.config?.programs || [];
    programIds = configPrograms
      .filter((p) => p.aktif !== false && p.id)
      .map((p) => p.id.trim());
  }
  if (programIds.length === 0) {
    programIds = ['ponpes', 'madin', 'formal'];
  }
  const uniquePrograms = Array.from(new Set(programIds));

  const rawUnits = (options?.units || []).filter(
    (u): u is ScheduleUnit => u === 'putra' || u === 'putri' || u === 'semua'
  );
  const baseUnits: ScheduleUnit[] =
    rawUnits.length > 0 ? Array.from(new Set(rawUnits)) : ['putra', 'putri'];

  const shardSet = new Set<string>();
  for (const pid of uniquePrograms) {
    const unitsForProg = new Set<ScheduleUnit>(
      baseUnits.filter((u) => u === 'putra' || u === 'putri')
    );
    // Quota guard: ONLY include `_semua` shard when this program actually has a combined schedule.
    if (hasCombinedScheduleForProgram(pid)) {
      unitsForProg.add('semua');
    }
    for (const u of unitsForProg) {
      const key = getRecapShardKey(monthKey, pid, u);
      if (key !== monthKey) {
        shardSet.add(key);
      }
    }
  }

  return {
    legacyId: monthKey,
    shardIds: Array.from(shardSet),
  };
}

function mergeMonthlyRecapDocs(
  monthKey: string,
  legacyDoc: MonthlyRecapDoc | null,
  shardDocs: MonthlyRecapDoc[]
): MonthlyRecapDoc {
  const mergedLogs: Record<string, MonthlyRecapEntry> = {};
  let latestUpdatedAt = '';

  if (legacyDoc) {
    if (legacyDoc.updated_at && legacyDoc.updated_at > latestUpdatedAt) {
      latestUpdatedAt = legacyDoc.updated_at;
    }
    for (const [logId, entry] of Object.entries(legacyDoc.logs || {})) {
      mergedLogs[logId] = entry;
    }
  }

  // Sharded docs take precedence over legacy entries for the same logId
  // because they carry richer metadata (`p`, `w`, `c`).
  for (const docItem of shardDocs) {
    if (docItem.updated_at && docItem.updated_at > latestUpdatedAt) {
      latestUpdatedAt = docItem.updated_at;
    }
    for (const [logId, entry] of Object.entries(docItem.logs || {})) {
      const enriched: MonthlyRecapEntry =
        !entry.p && docItem.program_id
          ? { ...entry, p: docItem.program_id }
          : entry;
      mergedLogs[logId] = enriched;
    }
  }

  return {
    month: monthKey,
    updated_at: latestUpdatedAt,
    logs: mergedLogs,
  };
}

function saveMonthlyRecapCache(
  recap: MonthlyRecapDoc,
  options?: { docId?: string; missing?: boolean }
): void {
  try {
    const byMonth = readMonthlyRecapMultiCache();
    const cacheKey = options?.docId || recap.month;
    byMonth[cacheKey] = {
      month: recap.month,
      docId: cacheKey,
      fetchedAt: Date.now(),
      ...(options?.missing ? { missing: true } : {}),
      recap,
    };

    const prunedEntries = Object.entries(byMonth)
      .sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0))
      .slice(0, MAX_CACHED_RECAP_MONTHS);

    const pruned: Record<string, MonthlyRecapCacheEnvelope> = {};
    for (const [k, v] of prunedEntries) {
      pruned[k] = v;
    }

    localStorage.setItem(
      LS_KEYS.MONTHLY_RECAP_CACHE,
      JSON.stringify({ byMonth: pruned } satisfies MonthlyRecapMultiCache)
    );
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedMonthlyRecap(
  monthKey: string,
  options?: { programIds?: string[]; units?: ScheduleUnit[] }
): MonthlyRecapDoc | null {
  const byMonth = readMonthlyRecapMultiCache();
  const { legacyId, shardIds } = resolveRecapQueryTargets(monthKey, options);

  const legacyEnv = byMonth[legacyId];
  const legacyDoc =
    legacyEnv && !legacyEnv.missing && legacyEnv.recap ? legacyEnv.recap : null;

  const shardDocs: MonthlyRecapDoc[] = [];
  for (const sid of shardIds) {
    const env = byMonth[sid];
    if (env && !env.missing && env.recap) {
      shardDocs.push(env.recap);
    }
  }

  if (!legacyDoc && shardDocs.length === 0) return null;
  return mergeMonthlyRecapDocs(monthKey, legacyDoc, shardDocs);
}

export function getCachedMonthlyRecaps(
  monthKeys: string[],
  options?: { programIds?: string[]; units?: ScheduleUnit[] }
): Record<string, MonthlyRecapDoc> {
  const result: Record<string, MonthlyRecapDoc> = {};
  for (const key of monthKeys) {
    const merged = getCachedMonthlyRecap(key, options);
    if (merged) {
      result[key] = merged;
    }
  }
  return result;
}

/**
 * Updates local monthly recap cache (both sharded and legacy entries if cached)
 * immediately after a log is saved so Cek Santri shows fresh percentages without
 * an extra Firestore read.
 * Returns whether the cached recap previously held an entry for this logId.
 */
function upsertRecordInMonthlyRecapCache(
  record: AttendanceLog,
  participantCount?: number
): boolean {
  const monthKey = getLocalMonthFolder(record.tanggal);
  const shardKey = getRecapShardKey(monthKey, record.program_id, record.unit);
  const hasAbsences = Object.keys(record.tidak_hadir || {}).length > 0;
  const updatedAt = record.waktu_kirim || getLocalDateTimeString();

  const shardEnv = readMonthlyRecapCacheEnvelope(shardKey);
  const legacyEnv =
    shardKey !== monthKey ? readMonthlyRecapCacheEnvelope(monthKey) : null;

  const hadPreviousInCache =
    Boolean(shardEnv && !shardEnv.missing && shardEnv.recap.logs?.[record.id]) ||
    Boolean(legacyEnv && !legacyEnv.missing && legacyEnv.recap.logs?.[record.id]);

  if (shardEnv) {
    const nextLogs: Record<string, MonthlyRecapEntry> = {
      ...(shardEnv.missing ? {} : shardEnv.recap.logs),
    };
    if (hasAbsences) {
      nextLogs[record.id] = buildMonthlyRecapEntry(record, participantCount);
    } else {
      delete nextLogs[record.id];
    }
    const stillMissing = Boolean(shardEnv.missing && !hasAbsences);
    saveMonthlyRecapCache(
      {
        month: monthKey,
        updated_at: updatedAt,
        ...(record.program_id ? { program_id: record.program_id } : {}),
        ...(record.unit === 'putra' ||
        record.unit === 'putri' ||
        record.unit === 'semua'
          ? { unit: record.unit }
          : {}),
        logs: nextLogs,
      },
      { docId: shardKey, missing: stillMissing }
    );
  }

  // Keep legacy cache in sync if this logId previously lived in legacy cache
  if (legacyEnv && !legacyEnv.missing && legacyEnv.recap.logs?.[record.id]) {
    const nextLegacyLogs: Record<string, MonthlyRecapEntry> = {
      ...legacyEnv.recap.logs,
    };
    if (hasAbsences) {
      nextLegacyLogs[record.id] = buildMonthlyRecapEntry(
        record,
        participantCount
      );
    } else {
      delete nextLegacyLogs[record.id];
    }
    saveMonthlyRecapCache(
      {
        month: monthKey,
        updated_at: updatedAt,
        logs: nextLegacyLogs,
      },
      { docId: monthKey }
    );
  }

  return hadPreviousInCache;
}

function removeRecordFromMonthlyRecapCache(
  tanggal: string,
  logId: string
): boolean {
  const monthKey = getLocalMonthFolder(tanggal);
  const byMonth = readMonthlyRecapMultiCache();
  let removed = false;

  for (const [cacheKey, env] of Object.entries(byMonth)) {
    if (cacheKey !== monthKey && !cacheKey.startsWith(`${monthKey}_`)) continue;
    if (!env || env.missing || !env.recap?.logs?.[logId]) continue;

    const nextLogs: Record<string, MonthlyRecapEntry> = {
      ...env.recap.logs,
    };
    delete nextLogs[logId];
    saveMonthlyRecapCache(
      {
        ...env.recap,
        updated_at: getLocalDateTimeString(),
        logs: nextLogs,
      },
      { docId: cacheKey }
    );
    removed = true;
  }

  return removed;
}

/**
 * Fail-safe Firestore sync for monthly_recaps/{YYYY-MM}_{programId}_{unit}
 * (falling back to monthly_recaps/{YYYY-MM} if program_id or unit is unavailable).
 * - +0 Write when session is 100% present and had no prior absences.
 * - +1 Write (idempotent FieldPath replacement) when absences exist or are cleared.
 * - NEVER throws back to caller so saving attendance_logs is never disrupted.
 */
async function syncRecordToMonthlyRecapFirestore(
  record: AttendanceLog,
  options?: {
    hadPreviousAbsences?: boolean;
    hadPreviousInCache?: boolean;
    participantCount?: number;
  }
): Promise<void> {
  const monthKey = getLocalMonthFolder(record.tanggal);
  if (!/^[0-9]{4}-[0-9]{2}$/.test(monthKey)) return;

  const hasAbsences = Object.keys(record.tidak_hadir || {}).length > 0;
  const shouldClearExisting =
    Boolean(options?.hadPreviousAbsences) ||
    Boolean(options?.hadPreviousInCache);

  // Optimization: +0 extra writes for 100% present sessions that weren't previously absent
  if (!hasAbsences && !shouldClearExisting) {
    return;
  }

  const cleanProgramId = (record.program_id || '').trim();
  const validUnit = normalizeScheduleUnit(record.unit);
  const shardKey = getRecapShardKey(monthKey, cleanProgramId, validUnit);
  const isSharded = shardKey !== monthKey;

  try {
    const db = getFirebaseDb();
    const recapRef = doc(db, 'monthly_recaps', shardKey);
    const updatedAt = record.waktu_kirim || getLocalDateTimeString();

    if (hasAbsences) {
      const entry = buildMonthlyRecapEntry(record, options?.participantCount);
      const docPayload: Record<string, unknown> = {
        month: monthKey,
        updated_at: updatedAt,
        logs: {
          [record.id]: entry,
        },
      };
      const mergeFields: Array<string | FieldPath> = [
        'month',
        'updated_at',
        new FieldPath('logs', record.id),
      ];
      if (isSharded && cleanProgramId) {
        docPayload.program_id = cleanProgramId;
        mergeFields.push('program_id');
        if (validUnit) {
          docPayload.unit = validUnit;
          mergeFields.push('unit');
        }
      }
      await setDoc(recapRef, docPayload, { mergeFields });
    } else {
      await updateDoc(
        recapRef,
        'updated_at',
        updatedAt,
        new FieldPath('logs', record.id),
        deleteField()
      );
    }
  } catch {
    // Intentionally swallowed: monthly_recaps is a secondary read-optimization doc.
  }
}

// ==========================================
// MONTHLY JOURNALS & SUBJECT PROGRESS (STAFF-ONLY)
// ==========================================

interface SubjectProgressCacheEntry {
  date: string;
  doc: SubjectProgressDoc | null;
}

function readInternalNotesCache(): Record<string, string> {
  return safeJsonParse<Record<string, string>>(
    localStorage.getItem(LS_KEYS.INTERNAL_NOTES_CACHE),
    {}
  );
}

function writeInternalNoteCache(logId: string, note: string): void {
  try {
    const map = readInternalNotesCache();
    const clean = note.trim();
    if (clean) {
      map[logId] = clean;
    } else {
      delete map[logId];
    }
    const entries = Object.entries(map).slice(-60);
    localStorage.setItem(
      LS_KEYS.INTERNAL_NOTES_CACHE,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedJournalInternalNote(logId: string): string {
  if (!logId) return '';
  if (!isOnlineMode()) {
    const journals = safeJsonParse<Record<string, MonthlyJournalDoc>>(
      localStorage.getItem(LS_KEYS.LOCAL_JOURNALS),
      {}
    );
    for (const jDoc of Object.values(journals)) {
      const entry = jDoc?.entries?.[logId];
      if (entry?.internal) return entry.internal;
    }
  }
  return readInternalNotesCache()[logId] || '';
}

function readSubjectProgressCacheMap(): Record<string, SubjectProgressCacheEntry> {
  return safeJsonParse<Record<string, SubjectProgressCacheEntry>>(
    localStorage.getItem(LS_KEYS.SUBJECT_PROGRESS_CACHE),
    {}
  );
}

function writeSubjectProgressCacheEntry(
  progressDocId: string,
  progressDoc: SubjectProgressDoc | null
): void {
  try {
    const map = readSubjectProgressCacheMap();
    map[progressDocId] = {
      date: getLocalDateString(),
      doc: progressDoc,
    };
    localStorage.setItem(LS_KEYS.SUBJECT_PROGRESS_CACHE, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function upsertSubjectProgressItemInCache(
  programId: string,
  unit: ScheduleUnit,
  entryKey: string,
  item: SubjectProgressItem,
  updatedAt: string
): void {
  const cleanProg = programId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanProg) return;
  const progressDocId = `${cleanProg}_${unit}`;

  if (!isOnlineMode()) {
    try {
      const allLocal = safeJsonParse<Record<string, SubjectProgressDoc>>(
        localStorage.getItem(LS_KEYS.LOCAL_SUBJECT_PROGRESS),
        {}
      );
      const prev = allLocal[progressDocId];
      allLocal[progressDocId] = {
        program_id: programId.trim(),
        unit,
        updated_at: updatedAt,
        latest: {
          ...(prev?.latest || {}),
          [entryKey]: item,
        },
      };
      localStorage.setItem(
        LS_KEYS.LOCAL_SUBJECT_PROGRESS,
        JSON.stringify(allLocal)
      );
    } catch {
      // ignore storage errors
    }
    return;
  }

  const cacheMap = readSubjectProgressCacheMap();
  const prevDoc = cacheMap[progressDocId]?.doc;
  const nextDoc: SubjectProgressDoc = {
    program_id: programId.trim(),
    unit,
    updated_at: updatedAt,
    latest: {
      ...(prevDoc?.latest || {}),
      [entryKey]: item,
    },
  };
  writeSubjectProgressCacheEntry(progressDocId, nextDoc);
}

/**
 * Updates device-local journal internal note & subject progress caches optimistically
 * when saving via offline outbox so subsequent views reflect changes immediately.
 */
export function upsertPendingJournalInLocalCache(
  record: AttendanceLog,
  journalInternalNote?: string
): void {
  if (typeof journalInternalNote === 'string') {
    writeInternalNoteCache(record.id, journalInternalNote);
  }
  const materi = (record.jurnal_materi || '').trim();
  if (!materi) return;
  const programId = (record.program_id || 'ponpes').trim();
  const unit: ScheduleUnit = normalizeScheduleUnit(record.unit) ?? 'putra';
  const entryKey = getSubjectProgressKey(
    record.target_grup,
    record.subject_id,
    record.activity_id
  );
  const item: SubjectProgressItem = {
    tanggal: record.tanggal,
    guru_nama: record.guru_pengisi_nama || record.guru_pengisi_id || 'Guru',
    materi: materi.slice(0, 1000),
    ...(record.jurnal_referensi?.trim()
      ? { referensi: record.jurnal_referensi.trim().slice(0, 300) }
      : {}),
    ...(record.jurnal_tindak_lanjut?.trim()
      ? { tindak_lanjut: record.jurnal_tindak_lanjut.trim().slice(0, 500) }
      : {}),
    schedule_id: record.schedule_id,
  };
  upsertSubjectProgressItemInCache(
    programId,
    unit,
    entryKey,
    item,
    record.waktu_kirim || getLocalDateTimeString()
  );
}

async function syncRecordToMonthlyJournal(
  record: AttendanceLog,
  journalInternalNote?: string,
  options?: { hadPreviousJournal?: boolean }
): Promise<void> {
  const materi = (record.jurnal_materi || '').trim().slice(0, 1000);
  const ref = (record.jurnal_referensi || '').trim().slice(0, 300);
  const tl = (record.jurnal_tindak_lanjut || '').trim().slice(0, 500);
  const hasExplicitInternalNote = typeof journalInternalNote === 'string';
  const internal = hasExplicitInternalNote
    ? journalInternalNote.trim().slice(0, 1000)
    : '';
  const hadCachedInternalNote = Boolean(readInternalNotesCache()[record.id]);

  if (hasExplicitInternalNote) {
    writeInternalNoteCache(record.id, internal);
  }

  const monthKey = getLocalMonthFolder(record.tanggal);
  if (!/^[0-9]{4}-[0-9]{2}$/.test(monthKey)) return;

  const programId = (record.program_id || 'ponpes').trim();
  const unit: ScheduleUnit = normalizeScheduleUnit(record.unit) ?? 'putra';
  const journalDocId = getRecapShardKey(monthKey, programId, unit);
  const updatedAt = record.waktu_kirim || getLocalDateTimeString();

  // If all journal fields are empty, delete any stale journal entry (0 writes if session never had a journal)
  if (!materi && !ref && !tl && !internal) {
    const removedFromCache = removeEntryFromMonthlyJournalsCache(
      monthKey,
      record.id
    );
    const removedFromLocal = removeEntryFromLocalJournals(monthKey, record.id);
    if (hadCachedInternalNote) {
      writeInternalNoteCache(record.id, '');
    }

    const shouldDeleteRemotely =
      Boolean(options?.hadPreviousJournal) ||
      removedFromCache ||
      removedFromLocal ||
      hadCachedInternalNote ||
      hasExplicitInternalNote;

    if (!isOnlineMode() || !shouldDeleteRemotely) {
      return;
    }

    try {
      const db = getFirebaseDb();
      await updateDoc(
        doc(db, 'monthly_journals', journalDocId),
        'updated_at',
        updatedAt,
        new FieldPath('entries', record.id),
        deleteField()
      );
    } catch {
      if (journalDocId !== monthKey) {
        try {
          const db = getFirebaseDb();
          await updateDoc(
            doc(db, 'monthly_journals', monthKey),
            'updated_at',
            updatedAt,
            new FieldPath('entries', record.id),
            deleteField()
          );
        } catch {
          // Non-blocking: journal shard may not exist
        }
      }
    }
    return;
  }

  const entry: MonthlyJournalEntry = {
    t: record.tanggal,
    a: record.activity_id,
    s: record.schedule_id,
    ...(record.subject_id ? { sub: record.subject_id } : {}),
    g: record.guru_pengisi_id,
    ...(record.guru_pengisi_nama ? { gn: record.guru_pengisi_nama } : {}),
    ...(record.is_pengganti ? { badal: true } : {}),
    w:
      typeof record.jp_weight === 'number' &&
      Number.isFinite(record.jp_weight) &&
      record.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(record.jp_weight)))
        : 1,
    grup: record.target_grup,
    materi,
    ...(ref ? { ref } : {}),
    ...(tl ? { tl } : {}),
    ...(internal ? { internal } : {}),
    updated_at: updatedAt,
  };

  if (!isOnlineMode()) {
    try {
      const all = safeJsonParse<Record<string, MonthlyJournalDoc>>(
        localStorage.getItem(LS_KEYS.LOCAL_JOURNALS),
        {}
      );
      const prev = all[journalDocId];
      const prevInternal = prev?.entries?.[record.id]?.internal;
      const mergedEntry: MonthlyJournalEntry =
        !hasExplicitInternalNote && prevInternal
          ? { ...entry, internal: prevInternal }
          : entry;
      all[journalDocId] = {
        month: monthKey,
        program_id: programId,
        unit,
        updated_at: updatedAt,
        entries: {
          ...(prev?.entries || {}),
          [record.id]: mergedEntry,
        },
      };
      safeSetLocalStorage(LS_KEYS.LOCAL_JOURNALS, JSON.stringify(all));
    } catch {
      // ignore storage errors
    }
    return;
  }

  // Optimistically update local journal cache if already present, preserving existing `internal` when undefined
  const cachedMap = readMonthlyJournalsCacheMap();
  const cachedPrevInternal =
    cachedMap[journalDocId]?.doc?.entries?.[record.id]?.internal;
  const cacheEntry: MonthlyJournalEntry =
    !hasExplicitInternalNote && cachedPrevInternal
      ? { ...entry, internal: cachedPrevInternal }
      : entry;
  upsertEntryInMonthlyJournalsCache(
    journalDocId,
    monthKey,
    programId,
    unit,
    record.id,
    cacheEntry,
    updatedAt
  );

  try {
    const db = getFirebaseDb();
    if (hasExplicitInternalNote) {
      const journalPayload: Record<string, unknown> = {
        month: monthKey,
        program_id: programId,
        unit,
        updated_at: updatedAt,
        entries: {
          [record.id]: stripUndefinedFields(
            entry as unknown as Record<string, unknown>
          ),
        },
      };
      const mergeFields: Array<string | FieldPath> = [
        'month',
        'program_id',
        'unit',
        'updated_at',
        new FieldPath('entries', record.id),
      ];
      await setDoc(doc(db, 'monthly_journals', journalDocId), journalPayload, {
        mergeFields,
      });
    } else {
      // Selective sub-field merge so existing server-side `internal` note is NEVER overwritten or wiped
      const selectiveEntryPayload: Record<string, unknown> = {
        t: entry.t,
        a: entry.a,
        s: entry.s,
        g: entry.g,
        w: entry.w,
        grup: entry.grup,
        materi: entry.materi,
        updated_at: entry.updated_at,
        sub: entry.sub ?? deleteField(),
        gn: entry.gn ?? deleteField(),
        badal: entry.badal ? true : deleteField(),
        ref: entry.ref ?? deleteField(),
        tl: entry.tl ?? deleteField(),
      };
      const journalPayload: Record<string, unknown> = {
        month: monthKey,
        program_id: programId,
        unit,
        updated_at: updatedAt,
        entries: {
          [record.id]: selectiveEntryPayload,
        },
      };
      const mergeFields: Array<string | FieldPath> = [
        'month',
        'program_id',
        'unit',
        'updated_at',
        new FieldPath('entries', record.id, 't'),
        new FieldPath('entries', record.id, 'a'),
        new FieldPath('entries', record.id, 's'),
        new FieldPath('entries', record.id, 'g'),
        new FieldPath('entries', record.id, 'w'),
        new FieldPath('entries', record.id, 'grup'),
        new FieldPath('entries', record.id, 'materi'),
        new FieldPath('entries', record.id, 'updated_at'),
        new FieldPath('entries', record.id, 'sub'),
        new FieldPath('entries', record.id, 'gn'),
        new FieldPath('entries', record.id, 'badal'),
        new FieldPath('entries', record.id, 'ref'),
        new FieldPath('entries', record.id, 'tl'),
      ];
      await setDoc(doc(db, 'monthly_journals', journalDocId), journalPayload, {
        mergeFields,
      });
    }
  } catch {
    // Fail-safe: never block primary attendance save
  }
}

interface MonthlyJournalCacheEnvelope {
  docId: string;
  month: string;
  fetchedAt: number;
  missing?: boolean;
  doc: MonthlyJournalDoc;
}

const MAX_CACHED_JOURNAL_SHARDS = 48;

function readMonthlyJournalsCacheMap(): Record<string, MonthlyJournalCacheEnvelope> {
  ensureCacheScopeMatchesMode();
  return safeJsonParse<Record<string, MonthlyJournalCacheEnvelope>>(
    localStorage.getItem(LS_KEYS.MONTHLY_JOURNALS_CACHE),
    {}
  );
}

function saveMonthlyJournalCacheEntry(
  docId: string,
  journalDoc: MonthlyJournalDoc,
  missing = false
): void {
  try {
    const map = readMonthlyJournalsCacheMap();
    map[docId] = {
      docId,
      month: journalDoc.month,
      fetchedAt: Date.now(),
      ...(missing ? { missing: true } : {}),
      doc: journalDoc,
    };
    const pruned = Object.entries(map)
      .sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0))
      .slice(0, MAX_CACHED_JOURNAL_SHARDS);
    localStorage.setItem(
      LS_KEYS.MONTHLY_JOURNALS_CACHE,
      JSON.stringify(Object.fromEntries(pruned))
    );
  } catch {
    // ignore storage quota errors
  }
}

function upsertEntryInMonthlyJournalsCache(
  docId: string,
  monthKey: string,
  programId: string,
  unit: ScheduleUnit,
  logId: string,
  entry: MonthlyJournalEntry,
  updatedAt: string
): void {
  const map = readMonthlyJournalsCacheMap();
  const prev = map[docId];
  if (!prev) return;
  saveMonthlyJournalCacheEntry(
    docId,
    {
      month: monthKey,
      program_id: programId,
      unit,
      updated_at: updatedAt,
      entries: {
        ...(prev.missing ? {} : prev.doc.entries || {}),
        [logId]: entry,
      },
    },
    false
  );
}

function removeEntryFromMonthlyJournalsCache(
  monthKey: string,
  logId: string
): boolean {
  if (!logId) return false;
  try {
    const map = readMonthlyJournalsCacheMap();
    let changed = false;
    for (const [docId, env] of Object.entries(map)) {
      if (monthKey && env.month !== monthKey && !docId.startsWith(monthKey)) {
        continue;
      }
      if (env.doc?.entries && logId in env.doc.entries) {
        const nextEntries = { ...env.doc.entries };
        delete nextEntries[logId];
        map[docId] = {
          ...env,
          doc: {
            ...env.doc,
            updated_at: getLocalDateTimeString(),
            entries: nextEntries,
          },
        };
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem(LS_KEYS.MONTHLY_JOURNALS_CACHE, JSON.stringify(map));
    }
    return changed;
  } catch {
    // ignore storage errors
    return false;
  }
}

function removeEntryFromLocalJournals(monthKey: string, logId: string): boolean {
  if (!logId) return false;
  try {
    const all = safeJsonParse<Record<string, MonthlyJournalDoc>>(
      localStorage.getItem(LS_KEYS.LOCAL_JOURNALS),
      {}
    );
    let changed = false;
    for (const [docId, jDoc] of Object.entries(all)) {
      if (monthKey && jDoc?.month !== monthKey && !docId.startsWith(monthKey)) {
        continue;
      }
      if (jDoc?.entries && logId in jDoc.entries) {
        const nextEntries = { ...jDoc.entries };
        delete nextEntries[logId];
        all[docId] = {
          ...jDoc,
          updated_at: getLocalDateTimeString(),
          entries: nextEntries,
        };
        changed = true;
      }
    }
    if (changed) {
      safeSetLocalStorage(LS_KEYS.LOCAL_JOURNALS, JSON.stringify(all));
    }
    return changed;
  } catch {
    // ignore storage errors
    return false;
  }
}

function sanitizeMonthlyJournalEntries(
  rawEntries: unknown
): Record<string, MonthlyJournalEntry> {
  const clean: Record<string, MonthlyJournalEntry> = {};
  if (!rawEntries || typeof rawEntries !== 'object') return clean;
  for (const [logId, raw] of Object.entries(
    rawEntries as Record<string, unknown>
  )) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const t = String(e.t || '');
    const a = String(e.a || '');
    const s = String(e.s || '');
    const g = String(e.g || '');
    if (!t || !s) continue;
    const wRaw = Number(e.w);
    const w = Number.isFinite(wRaw) && wRaw > 0 ? Math.min(12, Math.round(wRaw)) : 1;
    clean[logId] = {
      t,
      a,
      s,
      ...(typeof e.sub === 'string' && e.sub.trim() ? { sub: e.sub.trim() } : {}),
      g,
      ...(typeof e.gn === 'string' && e.gn.trim() ? { gn: e.gn.trim() } : {}),
      ...(e.badal === true ? { badal: true } : {}),
      w,
      grup: String(e.grup || ''),
      materi: String(e.materi || ''),
      ...(typeof e.ref === 'string' && e.ref.trim() ? { ref: e.ref.trim() } : {}),
      ...(typeof e.tl === 'string' && e.tl.trim() ? { tl: e.tl.trim() } : {}),
      ...(typeof e.internal === 'string' && e.internal.trim()
        ? { internal: e.internal.trim() }
        : {}),
      updated_at: String(e.updated_at || ''),
    };
  }
  return clean;
}

export interface MonthlyJournalsFetchResult {
  entries: Record<string, MonthlyJournalEntry>;
  updatedAt: string;
  source: MonthlyRecapSource;
}

/**
 * Fetches staff-only monthly teaching journals (1 read per unit, 0 reads when cached).
 * NEVER call this from public Portal Wali views.
 */
export async function fetchMonthlyJournals(
  monthKey: string,
  programId: string,
  unit?: UnitFilter,
  options?: { forceRefresh?: boolean; units?: ScheduleUnit[] }
): Promise<MonthlyJournalsFetchResult> {
  const cleanProg = (programId || '').trim();
  let unitsToFetch: ScheduleUnit[];
  if (options?.units && options.units.length > 0) {
    unitsToFetch = Array.from(new Set(options.units));
  } else {
    unitsToFetch =
      unit === 'putra' || unit === 'putri' ? [unit] : ['putra', 'putri'];
    if (
      (!unit || unit === 'semua') &&
      hasCombinedScheduleForProgram(cleanProg)
    ) {
      unitsToFetch.push('semua');
    }
  }

  if (!/^[0-9]{4}-[0-9]{2}$/.test(monthKey) || !cleanProg) {
    return { entries: {}, updatedAt: '', source: 'missing' };
  }

  const shardIds = unitsToFetch.map((u) => ({
    unit: u,
    docId: getRecapShardKey(monthKey, cleanProg, u),
  }));

  if (!isOnlineMode()) {
    const allLocal = safeJsonParse<Record<string, MonthlyJournalDoc>>(
      localStorage.getItem(LS_KEYS.LOCAL_JOURNALS),
      {}
    );
    const merged: Record<string, MonthlyJournalEntry> = {};
    let updatedAt = '';
    for (const { docId } of shardIds) {
      const jDoc = allLocal[docId];
      if (!jDoc?.entries) continue;
      if (jDoc.updated_at && jDoc.updated_at > updatedAt) {
        updatedAt = jDoc.updated_at;
      }
      Object.assign(merged, jDoc.entries);
    }
    return { entries: merged, updatedAt, source: 'local' };
  }

  const currentMonthKey = getLocalMonthFolder();
  const ttlMs =
    monthKey < currentMonthKey
      ? MONTHLY_RECAP_PAST_TTL_MS
      : MONTHLY_RECAP_CURRENT_TTL_MS;
  const cacheMap = readMonthlyJournalsCacheMap();

  if (isBrowserOffline()) {
    const merged: Record<string, MonthlyJournalEntry> = {};
    let updatedAt = '';
    let hasCached = false;
    for (const { docId } of shardIds) {
      const env = cacheMap[docId];
      if (env && !env.missing && env.doc) {
        hasCached = true;
        if (env.doc.updated_at > updatedAt) updatedAt = env.doc.updated_at;
        Object.assign(merged, env.doc.entries || {});
      }
    }
    return {
      entries: merged,
      updatedAt,
      source: hasCached ? 'cache' : 'offline',
    };
  }

  let anyServer = false;
  let anyPermissionDenied = false;
  let anyOffline = false;
  let anyExists = false;
  const merged: Record<string, MonthlyJournalEntry> = {};
  let updatedAt = '';

  const db = getFirebaseDb();
  await Promise.all(
    shardIds.map(async ({ unit: u, docId }) => {
      const env = cacheMap[docId];
      const isFresh =
        !options?.forceRefresh && env && Date.now() - env.fetchedAt < ttlMs;
      if (isFresh) {
        if (!env.missing && env.doc) {
          anyExists = true;
          if (env.doc.updated_at > updatedAt) updatedAt = env.doc.updated_at;
          Object.assign(merged, env.doc.entries || {});
        }
        return;
      }

      try {
        const snap = await getDoc(doc(db, 'monthly_journals', docId));
        if (!snap.exists()) {
          saveMonthlyJournalCacheEntry(
            docId,
            {
              month: monthKey,
              program_id: cleanProg,
              unit: u,
              updated_at: '',
              entries: {},
            },
            true
          );
          return;
        }
        const raw = snap.data() as Record<string, unknown>;
        const entries = sanitizeMonthlyJournalEntries(raw.entries);
        const docUpdatedAt = String(raw.updated_at || '');
        const hydrated: MonthlyJournalDoc = {
          month: String(raw.month || monthKey),
          program_id: String(raw.program_id || cleanProg),
          unit:
            normalizeScheduleUnit(raw.unit) ??
            (docId.endsWith('_semua') ? 'semua' : u),
          updated_at: docUpdatedAt,
          entries,
        };
        saveMonthlyJournalCacheEntry(docId, hydrated, false);
        anyServer = true;
        anyExists = true;
        if (docUpdatedAt > updatedAt) updatedAt = docUpdatedAt;
        Object.assign(merged, entries);
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          anyPermissionDenied = true;
        } else {
          anyOffline = true;
        }
        if (env && !env.missing && env.doc) {
          anyExists = true;
          if (env.doc.updated_at > updatedAt) updatedAt = env.doc.updated_at;
          Object.assign(merged, env.doc.entries || {});
        }
      }
    })
  );

  if (anyExists) {
    return {
      entries: merged,
      updatedAt,
      source: anyServer ? 'server' : 'cache',
    };
  }
  if (anyPermissionDenied) {
    return { entries: {}, updatedAt: '', source: 'permission_denied' };
  }
  if (anyOffline) {
    return { entries: {}, updatedAt: '', source: 'offline' };
  }
  return { entries: {}, updatedAt: '', source: 'missing' };
}

async function syncRecordToSubjectProgress(record: AttendanceLog): Promise<void> {
  const materi = (record.jurnal_materi || '').trim().slice(0, 1000);
  if (!materi) return;

  const programId = (record.program_id || 'ponpes').trim();
  const cleanProg = programId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanProg) return;

  const unit: ScheduleUnit = normalizeScheduleUnit(record.unit) ?? 'putra';
  const progressDocId = `${cleanProg}_${unit}`;
  const entryKey = getSubjectProgressKey(
    record.target_grup,
    record.subject_id,
    record.activity_id
  );
  const updatedAt = record.waktu_kirim || getLocalDateTimeString();

  const item: SubjectProgressItem = {
    tanggal: record.tanggal,
    guru_nama: record.guru_pengisi_nama || record.guru_pengisi_id || 'Guru',
    materi,
    ...(record.jurnal_referensi?.trim()
      ? { referensi: record.jurnal_referensi.trim().slice(0, 300) }
      : {}),
    ...(record.jurnal_tindak_lanjut?.trim()
      ? { tindak_lanjut: record.jurnal_tindak_lanjut.trim().slice(0, 500) }
      : {}),
    schedule_id: record.schedule_id,
  };

  upsertSubjectProgressItemInCache(programId, unit, entryKey, item, updatedAt);

  if (!isOnlineMode()) {
    return;
  }

  try {
    const db = getFirebaseDb();
    const progressPayload: Record<string, unknown> = {
      program_id: programId,
      unit,
      updated_at: updatedAt,
      latest: {
        [entryKey]: stripUndefinedFields(
          item as unknown as Record<string, unknown>
        ),
      },
    };
    const mergeFields: Array<string | FieldPath> = [
      'program_id',
      'unit',
      'updated_at',
      new FieldPath('latest', entryKey),
    ];
    await setDoc(doc(db, 'subject_progress', progressDocId), progressPayload, {
      mergeFields,
    });
  } catch {
    // Fail-safe: never block primary attendance save
  }
}

/**
 * Fetches latest teaching progress for a program + unit with daily localStorage cache
 * (at most 1 Firestore read per program+unit per calendar day).
 */
export async function fetchSubjectProgress(
  programId: string,
  unit: ScheduleUnit
): Promise<SubjectProgressDoc | null> {
  const cleanProg = (programId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanProg) return null;
  const progressDocId = `${cleanProg}_${unit}`;

  if (!isOnlineMode()) {
    const allLocal = safeJsonParse<Record<string, SubjectProgressDoc>>(
      localStorage.getItem(LS_KEYS.LOCAL_SUBJECT_PROGRESS),
      {}
    );
    return allLocal[progressDocId] || null;
  }

  const today = getLocalDateString();
  const cacheMap = readSubjectProgressCacheMap();
  const cached = cacheMap[progressDocId];

  if (cached && cached.date === today) {
    return cached.doc;
  }
  if (isBrowserOffline()) {
    return cached?.doc || null;
  }

  try {
    const db = getFirebaseDb();
    const snap = await getDoc(doc(db, 'subject_progress', progressDocId));
    if (!snap.exists()) {
      writeSubjectProgressCacheEntry(progressDocId, null);
      return null;
    }
    const raw = snap.data() as Record<string, unknown>;
    const rawLatest =
      raw.latest && typeof raw.latest === 'object'
        ? (raw.latest as Record<string, Record<string, unknown>>)
        : {};
    const latest: Record<string, SubjectProgressItem> = {};
    for (const [k, v] of Object.entries(rawLatest)) {
      if (!v || typeof v !== 'object') continue;
      const mat = String(v.materi || '').trim();
      if (!mat) continue;
      latest[k] = {
        tanggal: String(v.tanggal || ''),
        guru_nama: String(v.guru_nama || ''),
        materi: mat,
        ...(v.referensi ? { referensi: String(v.referensi) } : {}),
        ...(v.tindak_lanjut ? { tindak_lanjut: String(v.tindak_lanjut) } : {}),
        schedule_id: String(v.schedule_id || ''),
      };
    }

    const hydrated: SubjectProgressDoc = {
      program_id: String(raw.program_id || programId.trim()),
      unit:
        normalizeScheduleUnit(raw.unit) ??
        (progressDocId.endsWith('_semua') ? 'semua' : unit),
      updated_at: String(raw.updated_at || ''),
      latest,
    };
    writeSubjectProgressCacheEntry(progressDocId, hydrated);
    return hydrated;
  } catch {
    return cached?.doc || null;
  }
}

/**
 * Dual-read monthly discipline recap loader:
 * Reads both sharded docs (`monthly_recaps/{YYYY-MM}_{programId}_{unit}`)
 * AND legacy doc (`monthly_recaps/{YYYY-MM}`) in parallel with per-docId TTL cache
 * (24h TTL for past months, 0 reads when fresh in cache), merging entries by logId
 * with sharded entries taking priority over legacy duplicates.
 */
export async function fetchMonthlyRecap(
  monthKey: string,
  options?: MonthlyRecapReadOptions
): Promise<MonthlyRecapFetchResult> {
  if (!isOnlineMode()) {
    const logs: Record<string, MonthlyRecapEntry> = {};
    for (const log of getLocalLogs()) {
      if (!log.tanggal.startsWith(monthKey)) continue;
      if (Object.keys(log.tidak_hadir || {}).length === 0) continue;
      logs[log.id] = buildMonthlyRecapEntry(log);
    }
    return {
      recap: {
        month: monthKey,
        updated_at: getLocalDateTimeString(),
        logs,
      },
      source: 'local',
    };
  }

  const { legacyId, shardIds } = resolveRecapQueryTargets(monthKey, options);
  const allDocIds = [legacyId, ...shardIds];
  const byMonth = readMonthlyRecapMultiCache();

  if (isBrowserOffline()) {
    const cachedMerged = getCachedMonthlyRecap(monthKey, options);
    return {
      recap: cachedMerged,
      source: cachedMerged ? 'cache' : 'offline',
    };
  }

  const currentMonthKey = getLocalMonthFolder();
  const ttlMs =
    monthKey < currentMonthKey
      ? MONTHLY_RECAP_PAST_TTL_MS
      : MONTHLY_RECAP_CURRENT_TTL_MS;

  let anyServerHit = false;
  let anyPermissionDenied = false;
  let anyNetworkError = false;

  const resolvedDocs = new Map<string, MonthlyRecapDoc | null>();
  const db = getFirebaseDb();

  await Promise.all(
    allDocIds.map(async (docId) => {
      const env = byMonth[docId];
      const isFresh =
        !options?.forceRefresh && env && Date.now() - env.fetchedAt < ttlMs;

      if (isFresh) {
        resolvedDocs.set(docId, env.missing ? null : env.recap);
        return;
      }

      try {
        const snap = await getDoc(doc(db, 'monthly_recaps', docId));
        if (!snap.exists()) {
          saveMonthlyRecapCache(
            {
              month: monthKey,
              updated_at: '',
              logs: {},
            },
            { docId, missing: true }
          );
          resolvedDocs.set(docId, null);
          return;
        }

        const d = snap.data();
        const recap: MonthlyRecapDoc = {
          month: String(d.month || monthKey),
          updated_at: String(d.updated_at || ''),
          ...(typeof d.program_id === 'string' && d.program_id.trim()
            ? { program_id: d.program_id.trim() }
            : {}),
          ...(d.unit === 'putri' || d.unit === 'putra'
            ? { unit: d.unit }
            : docId.endsWith('_semua')
            ? { unit: 'semua' as ScheduleUnit }
            : {}),
          logs: sanitizeMonthlyRecapLogs(d.logs),
        };
        saveMonthlyRecapCache(recap, { docId, missing: false });
        anyServerHit = true;
        resolvedDocs.set(docId, recap);
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          anyPermissionDenied = true;
        } else {
          anyNetworkError = true;
        }
        if (env && !env.missing && env.recap) {
          resolvedDocs.set(docId, env.recap);
        } else {
          resolvedDocs.set(docId, null);
        }
      }
    })
  );

  const legacyDoc = resolvedDocs.get(legacyId) || null;
  const shardDocs: MonthlyRecapDoc[] = [];
  for (const sid of shardIds) {
    const docItem = resolvedDocs.get(sid);
    if (docItem) shardDocs.push(docItem);
  }

  if (legacyDoc || shardDocs.length > 0) {
    return {
      recap: mergeMonthlyRecapDocs(monthKey, legacyDoc, shardDocs),
      source: anyServerHit ? 'server' : 'cache',
    };
  }

  if (anyPermissionDenied) {
    return { recap: null, source: 'permission_denied' };
  }
  if (anyNetworkError) {
    return { recap: null, source: 'offline' };
  }
  return { recap: null, source: 'missing' };
}

export interface MultiMonthRecapResult {
  recapsByMonth: Record<string, MonthlyRecapDoc>;
  missingMonths: string[];
  permissionDenied: boolean;
  offlineMissing: boolean;
  hasAnyServer: boolean;
  isLocalMode: boolean;
  latestUpdatedAt: string;
}

/**
 * Fetches dual-read monthly recaps across multiple months (0 reads when already
 * fresh in multi-month local cache; supports programIds & units filtering to
 * minimize Firestore reads).
 */
export async function fetchMonthlyRecapsForRange(
  monthKeys: string[],
  options?: MonthlyRecapReadOptions
): Promise<MultiMonthRecapResult> {
  const uniqueKeys = Array.from(
    new Set(monthKeys.filter((k) => /^[0-9]{4}-[0-9]{2}$/.test(k)))
  ).sort();

  const results = await Promise.all(
    uniqueKeys.map(async (key) => ({
      key,
      res: await fetchMonthlyRecap(key, options),
    }))
  );

  const recapsByMonth: Record<string, MonthlyRecapDoc> = {};
  const missingMonths: string[] = [];
  let permissionDenied = false;
  let offlineMissing = false;
  let hasAnyServer = false;
  let isLocalMode = false;
  let latestUpdatedAt = '';

  for (const { key, res } of results) {
    if (res.source === 'local') isLocalMode = true;
    if (res.source === 'server') hasAnyServer = true;
    if (res.source === 'permission_denied') permissionDenied = true;
    if (res.source === 'offline' && !res.recap) offlineMissing = true;
    if (res.source === 'missing' && !res.recap) {
      missingMonths.push(key);
    }
    if (res.recap) {
      recapsByMonth[key] = res.recap;
      if (
        res.recap.updated_at &&
        res.recap.updated_at > latestUpdatedAt
      ) {
        latestUpdatedAt = res.recap.updated_at;
      }
    }
  }

  return {
    recapsByMonth,
    missingMonths,
    permissionDenied,
    offlineMissing,
    hasAnyServer,
    isLocalMode,
    latestUpdatedAt,
  };
}

export interface RebuildMonthlyRecapResult {
  recap: MonthlyRecapDoc;
  scannedLogs: number;
  savedToServer: boolean;
  permissionDenied: boolean;
}

/**
 * Admin one-time / manual backfill: scans attendance_logs for `monthKey` (single-field range
 * query, zero composite index needed), groups entries into sharded monthly_recaps/{YYYY-MM}_{programId}_{unit}
 * documents (inferring program_id from activities for legacy logs), updates local cache immediately,
 * and writes every shard document to Firestore.
 */
export async function rebuildMonthlyRecap(
  monthKey: string,
  options?: { activities?: Activity[]; schedules?: Schedule[] }
): Promise<RebuildMonthlyRecapResult> {
  assertOnlineForAdminMutation('membangun rekap bulanan');

  if (!isOnlineMode()) {
    const localRes = await fetchMonthlyRecap(monthKey, { forceRefresh: true });
    const recap: MonthlyRecapDoc = localRes.recap || {
      month: monthKey,
      updated_at: getLocalDateTimeString(),
      logs: {},
    };
    return {
      recap,
      scannedLogs: Object.keys(recap.logs).length,
      savedToServer: true,
      permissionDenied: false,
    };
  }

  const cachedMaster = safeJsonParse<MasterDataBundle | null>(
    localStorage.getItem(LS_KEYS.MASTER_CACHE),
    null
  );
  const activitiesList = options?.activities || cachedMaster?.activities || [];
  const schedulesList = options?.schedules || cachedMaster?.schedules || [];
  const activityById = new Map(activitiesList.map((a) => [a.id, a]));
  const scheduleById = new Map(schedulesList.map((s) => [s.id, s]));

  const db = getFirebaseDb();
  const q = query(
    collection(db, 'attendance_logs'),
    where('tanggal', '>=', `${monthKey}-01`),
    where('tanggal', '<=', `${monthKey}-31`)
  );
  const snap = await getDocs(q);

  const updatedAt = getLocalDateTimeString();
  const shardBuckets = new Map<
    string,
    {
      programId?: string;
      unit?: ScheduleUnit;
      logs: Record<string, MonthlyRecapEntry>;
    }
  >();
  const combinedLogs: Record<string, MonthlyRecapEntry> = {};

  snap.forEach((docSnap) => {
    const d = docSnap.data();
    const cleanN = sanitizeTidakHadirMap(d.tidak_hadir);
    if (Object.keys(cleanN).length === 0) return;

    const activityId = String(d.activity_id || '');
    const scheduleId = String(d.schedule_id || '');
    const act = activityById.get(activityId);
    const sch = scheduleById.get(scheduleId);

    const resolvedProgramId =
      typeof d.program_id === 'string' && d.program_id.trim()
        ? d.program_id.trim()
        : sch?.program_id?.trim() || (act ? inferActivityProgramId(act) : 'ponpes');

    const resolvedUnit: ScheduleUnit | undefined =
      normalizeScheduleUnit(d.unit) ?? normalizeScheduleUnit(sch?.unit);

    const resolvedWeight =
      typeof d.jp_weight === 'number' &&
      Number.isFinite(d.jp_weight) &&
      d.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(d.jp_weight)))
        : sch?.jp_weight && sch.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(sch.jp_weight)))
        : undefined;

    const entry: MonthlyRecapEntry = {
      t: String(d.tanggal || ''),
      a: activityId,
      s: scheduleId,
      p: resolvedProgramId,
      ...(resolvedWeight ? { w: resolvedWeight } : {}),
      n: cleanN,
    };

    combinedLogs[docSnap.id] = entry;

    const shardKey = getRecapShardKey(monthKey, resolvedProgramId, resolvedUnit);
    const bucket = shardBuckets.get(shardKey) || {
      programId: shardKey !== monthKey ? resolvedProgramId : undefined,
      unit: shardKey !== monthKey ? resolvedUnit : undefined,
      logs: {},
    };
    bucket.logs[docSnap.id] = entry;
    shardBuckets.set(shardKey, bucket);
  });

  // Ensure at least one recap document exists even if 0 absences were recorded this month
  if (shardBuckets.size === 0) {
    shardBuckets.set(monthKey, { logs: {} });
  }

  const shardDocsToWrite: Array<{
    docId: string;
    firestoreDocData: Record<string, unknown>;
  }> = [];
  for (const [shardKey, bucket] of shardBuckets.entries()) {
    const cacheDocData: MonthlyRecapDoc = {
      month: monthKey,
      updated_at: updatedAt,
      ...(bucket.programId ? { program_id: bucket.programId } : {}),
      ...(bucket.unit ? { unit: bucket.unit } : {}),
      logs: bucket.logs,
    };
    saveMonthlyRecapCache(cacheDocData, { docId: shardKey, missing: false });
    const firestoreDocData: Record<string, unknown> = {
      month: monthKey,
      updated_at: updatedAt,
      ...(bucket.programId ? { program_id: bucket.programId } : {}),
      ...(bucket.unit ? { unit: bucket.unit } : {}),
      logs: bucket.logs,
    };
    shardDocsToWrite.push({ docId: shardKey, firestoreDocData });
  }

  const combinedRecap: MonthlyRecapDoc = {
    month: monthKey,
    updated_at: updatedAt,
    logs: combinedLogs,
  };

  try {
    await Promise.all(
      shardDocsToWrite.map(({ docId, firestoreDocData }) =>
        setDoc(doc(db, 'monthly_recaps', docId), firestoreDocData)
      )
    );
    return {
      recap: combinedRecap,
      scannedLogs: snap.size,
      savedToServer: true,
      permissionDenied: false,
    };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return {
        recap: combinedRecap,
        scannedLogs: snap.size,
        savedToServer: false,
        permissionDenied: true,
      };
    }
    throw err;
  }
}

export async function saveAttendanceLog(
  payload: Omit<AttendanceLog, 'id' | 'absent_ids'>,
  options?: {
    hadPreviousAbsences?: boolean;
    hadPreviousJournal?: boolean;
    journalInternalNote?: string;
    participantCount?: number;
  }
): Promise<AttendanceLog> {
  // Deterministic document ID: YYYY-MM-DD_scheduleId (anti-duplicate)
  const deterministicId = `${payload.tanggal}_${payload.schedule_id}`;

  // Clean tidak_hadir so ONLY valid absent entries ('I'|'S'|'A' or partial 'A:2') are stored
  const cleanTidakHadir = sanitizeTidakHadirMap(payload.tidak_hadir);

  // Always store absent_ids = Object.keys(tidak_hadir) for array-contains queries
  const absentIds = Object.keys(cleanTidakHadir);

  const record: AttendanceLog = {
    ...payload,
    program_id: payload.program_id?.trim() || undefined,
    subject_id: payload.subject_id?.trim() || undefined,
    jp_weight:
      typeof payload.jp_weight === 'number' &&
      Number.isFinite(payload.jp_weight) &&
      payload.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(payload.jp_weight)))
        : undefined,
    target_category_id: payload.target_category_id?.trim() || undefined,
    jurnal_materi: payload.jurnal_materi
      ? payload.jurnal_materi.trim().slice(0, 1000) || undefined
      : undefined,
    jurnal_referensi: payload.jurnal_referensi
      ? payload.jurnal_referensi.trim().slice(0, 300) || undefined
      : undefined,
    jurnal_tindak_lanjut: payload.jurnal_tindak_lanjut
      ? payload.jurnal_tindak_lanjut.trim().slice(0, 500) || undefined
      : undefined,
    guru_pengisi_nama: payload.guru_pengisi_nama
      ? payload.guru_pengisi_nama.trim().slice(0, 120)
      : '',
    alasan_ganti: payload.is_pengganti
      ? (payload.alasan_ganti || '').trim().slice(0, 300)
      : '',
    catatan: payload.catatan ? payload.catatan.trim().slice(0, 1000) : '',
    foto_url: (payload.foto_url || '').slice(0, 300000),
    foto_thumb: (payload.foto_thumb || '').slice(0, 100000),
    waktu_kirim: (payload.waktu_kirim || getLocalDateTimeString()).slice(0, 32),
    id: deterministicId,
    tidak_hadir: cleanTidakHadir,
    absent_ids: absentIds,
  };

  if (!isOnlineMode()) {
    const allLogs = getLocalLogs();
    const idx = allLogs.findIndex((l) => l.id === deterministicId);
    if (idx >= 0) {
      allLogs[idx] = record;
    } else {
      allLogs.push(record);
    }
    saveLocalLogs(allLogs);
    upsertRecordInGuruCache(record);
    clearWaliYesterdayCache();
    await syncRecordToMonthlyJournal(record, options?.journalInternalNote, {
      hadPreviousJournal: options?.hadPreviousJournal,
    });
    await syncRecordToSubjectProgress(record);
    return record;
  }

  const db = getFirebaseDb();
  const {
    id: _ignore,
    pending_sync: _pendingSync,
    ...rawFirestoreData
  } = record;
  // PRIVACY & RULES GUARD: strip undefined and ensure private internal note fields NEVER touch attendance_logs.
  const firestoreData = Object.fromEntries(
    Object.entries(rawFirestoreData).filter(
      ([key, value]) =>
        value !== undefined &&
        key !== 'catatan_internal' &&
        key !== 'journalInternalNote'
    )
  );
  await setDoc(doc(db, 'attendance_logs', deterministicId), firestoreData);
  const cleanSyncedRecord: AttendanceLog = {
    ...record,
    pending_sync: false,
  };
  upsertRecordInGuruCache(cleanSyncedRecord);
  upsertRecordInAdminDailyCache(cleanSyncedRecord);
  const hadPreviousInCache = upsertRecordInMonthlyRecapCache(
    cleanSyncedRecord,
    options?.participantCount
  );
  clearWaliYesterdayCache();
  clearStudentAbsenceCache();

  // Fail-safe secondary syncs (recap shard, staff-only monthly_journals, subject_progress)
  await Promise.all([
    syncRecordToMonthlyRecapFirestore(cleanSyncedRecord, {
      hadPreviousAbsences: options?.hadPreviousAbsences,
      hadPreviousInCache,
      participantCount: options?.participantCount,
    }),
    syncRecordToMonthlyJournal(cleanSyncedRecord, options?.journalInternalNote, {
      hadPreviousJournal: options?.hadPreviousJournal,
    }),
    syncRecordToSubjectProgress(cleanSyncedRecord),
  ]);

  return cleanSyncedRecord;
}

/**
 * Resets / deletes an attendance session log (Admin only in Firestore rules).
 * - Online server log: 1 Delete on attendance_logs + conditional 0/1 Write on monthly_recaps (0 extra Reads).
 * - Local-only / unsynced offline item: cleans device caches only (0 Firestore operations).
 */
export async function deleteAttendanceLog(
  log: AttendanceLog,
  options?: { localOnly?: boolean }
): Promise<void> {
  const deterministicId = log.id || `${log.tanggal}_${log.schedule_id}`;

  if (!options?.localOnly && isOnlineMode()) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error(
        'Reset absen yang sudah tersimpan di server membutuhkan koneksi internet.'
      );
    }

    const db = getFirebaseDb();
    await deleteDoc(doc(db, 'attendance_logs', deterministicId));

    removeRecordFromGuruCache(log.tanggal, log.schedule_id);
    removeRecordFromAdminDailyCache(log.tanggal, log.schedule_id);
    const hadPreviousInCache = removeRecordFromMonthlyRecapCache(
      log.tanggal,
      deterministicId
    );
    const monthKey = getLocalMonthFolder(log.tanggal);
    removeEntryFromMonthlyJournalsCache(monthKey, deterministicId);
    removeEntryFromLocalJournals(monthKey, deterministicId);
    clearWaliYesterdayCache();
    clearStudentAbsenceCache();

    // Fail-safe monthly recap cleanup (+0 Write if 100% present & not in recap cache, +1 Write otherwise)
    const hadAbsences = Object.keys(log.tidak_hadir || {}).length > 0;
    const shardKey = getRecapShardKey(monthKey, log.program_id, log.unit);
    if (
      (hadAbsences || hadPreviousInCache) &&
      /^[0-9]{4}-[0-9]{2}$/.test(monthKey)
    ) {
      try {
        const recapRef = doc(db, 'monthly_recaps', shardKey);
        await updateDoc(
          recapRef,
          'updated_at',
          getLocalDateTimeString(),
          new FieldPath('logs', deterministicId),
          deleteField()
        );
      } catch {
        if (shardKey !== monthKey) {
          try {
            await updateDoc(
              doc(db, 'monthly_recaps', monthKey),
              'updated_at',
              getLocalDateTimeString(),
              new FieldPath('logs', deterministicId),
              deleteField()
            );
          } catch {
            // Non-blocking
          }
        }
      }
    }

    // Fail-safe monthly journal cleanup so deleted attendance logs never leave ghost KBM journals
    if (/^[0-9]{4}-[0-9]{2}$/.test(monthKey)) {
      try {
        await updateDoc(
          doc(db, 'monthly_journals', shardKey),
          'updated_at',
          getLocalDateTimeString(),
          new FieldPath('entries', deterministicId),
          deleteField()
        );
      } catch {
        if (shardKey !== monthKey) {
          try {
            await updateDoc(
              doc(db, 'monthly_journals', monthKey),
              'updated_at',
              getLocalDateTimeString(),
              new FieldPath('entries', deterministicId),
              deleteField()
            );
          } catch {
            // Non-blocking: journal shard may not exist
          }
        }
      }
    }
    return;
  }

  const localMonthKey = getLocalMonthFolder(log.tanggal);
  if (!isOnlineMode()) {
    const allLogs = getLocalLogs().filter((l) => l.id !== deterministicId);
    saveLocalLogs(allLogs);
  }
  removeRecordFromGuruCache(log.tanggal, log.schedule_id);
  removeRecordFromAdminDailyCache(log.tanggal, log.schedule_id);
  removeRecordFromMonthlyRecapCache(log.tanggal, deterministicId);
  removeEntryFromMonthlyJournalsCache(localMonthKey, deterministicId);
  removeEntryFromLocalJournals(localMonthKey, deterministicId);
  clearWaliYesterdayCache();
  clearStudentAbsenceCache();
}

export interface AttendanceBatchImportProgress {
  phase: 'checking' | 'writing' | 'recap';
  processed: number;
  total: number;
  currentBatch: number;
  totalBatches: number;
}

export interface AttendanceBatchImportResult {
  importedCount: number;
  skippedExistingCount: number;
  batchesCommitted: number;
  importedDates: string[];
}

/**
 * Quota-efficient batch importer for historical attendance logs.
 * - Online Mode: checks existing IDs with a single date-range query when overwriteExisting=false,
 *   then writes to `attendance_logs/{YYYY-MM-DD_scheduleId}` via `writeBatch` (400 docs/batch)
 *   and fail-safely updates `monthly_recaps/{YYYY-MM}`.
 * - Local Mode: persists directly into localStorage logs and refreshes local caches.
 */
export async function importAttendanceLogsBatch(params: {
  logs: AttendanceLog[];
  overwriteExisting: boolean;
  onProgress?: (progress: AttendanceBatchImportProgress) => void;
}): Promise<AttendanceBatchImportResult> {
  const { logs, overwriteExisting, onProgress } = params;
  if (logs.length === 0) {
    return {
      importedCount: 0,
      skippedExistingCount: 0,
      batchesCommitted: 0,
      importedDates: [],
    };
  }

  // Sanitize every log to guarantee strict schema compliance
  const normalizedLogs: AttendanceLog[] = logs.map((item) => {
    const cleanTidakHadir = sanitizeTidakHadirMap(item.tidak_hadir);
    const deterministicId = `${item.tanggal}_${item.schedule_id}`;
    return {
      ...item,
      id: deterministicId,
      program_id: item.program_id?.trim() || undefined,
      subject_id: item.subject_id?.trim() || undefined,
      jp_weight:
        typeof item.jp_weight === 'number' &&
        Number.isFinite(item.jp_weight) &&
        item.jp_weight > 0
          ? Math.min(12, Math.max(1, Math.round(item.jp_weight)))
          : undefined,
      target_category_id: item.target_category_id?.trim() || undefined,
      jurnal_materi: item.jurnal_materi
        ? item.jurnal_materi.trim().slice(0, 1000) || undefined
        : undefined,
      jurnal_referensi: item.jurnal_referensi
        ? item.jurnal_referensi.trim().slice(0, 300) || undefined
        : undefined,
      jurnal_tindak_lanjut: item.jurnal_tindak_lanjut
        ? item.jurnal_tindak_lanjut.trim().slice(0, 500) || undefined
        : undefined,
      guru_pengisi_nama: item.guru_pengisi_nama
        ? item.guru_pengisi_nama.trim().slice(0, 120)
        : '',
      alasan_ganti: item.is_pengganti
        ? (item.alasan_ganti || '').trim().slice(0, 300)
        : '',
      catatan: item.catatan ? item.catatan.trim().slice(0, 1000) : '',
      tidak_hadir: cleanTidakHadir,
      absent_ids: Object.keys(cleanTidakHadir),
      foto_url: (item.foto_url || '').slice(0, 300000),
      foto_thumb: (item.foto_thumb || '').slice(0, 100000),
      waktu_kirim: (item.waktu_kirim || getLocalDateTimeString()).slice(0, 32),
      pending_sync: false,
    };
  });

  // LOCAL SIMULATION MODE
  if (!isOnlineMode()) {
    const existingLogs = getLocalLogs();
    const byId = new Map<string, AttendanceLog>(
      existingLogs.map((l) => [l.id, l])
    );

    let importedCount = 0;
    let skippedExistingCount = 0;
    const importedDatesSet = new Set<string>();

    for (const log of normalizedLogs) {
      if (!overwriteExisting && byId.has(log.id)) {
        skippedExistingCount++;
        continue;
      }
      byId.set(log.id, log);
      upsertRecordInGuruCache(log);
      importedCount++;
      importedDatesSet.add(log.tanggal);
    }

    if (importedCount > 0) {
      saveLocalLogs(Array.from(byId.values()));
      clearWaliYesterdayCache();
    }

    onProgress?.({
      phase: 'writing',
      processed: importedCount,
      total: importedCount,
      currentBatch: importedCount > 0 ? 1 : 0,
      totalBatches: importedCount > 0 ? 1 : 0,
    });

    return {
      importedCount,
      skippedExistingCount,
      batchesCommitted: importedCount > 0 ? 1 : 0,
      importedDates: Array.from(importedDatesSet).sort(),
    };
  }

  // ONLINE FIRESTORE MODE
  assertOnlineForAdminMutation('mengimpor riwayat absensi CSV');
  const db = getFirebaseDb();

  let logsToWrite = normalizedLogs;
  let skippedExistingCount = 0;

  if (!overwriteExisting) {
    onProgress?.({
      phase: 'checking',
      processed: 0,
      total: normalizedLogs.length,
      currentBatch: 0,
      totalBatches: 0,
    });

    let minDate = normalizedLogs[0].tanggal;
    let maxDate = normalizedLogs[0].tanggal;
    for (const l of normalizedLogs) {
      if (l.tanggal < minDate) minDate = l.tanggal;
      if (l.tanggal > maxDate) maxDate = l.tanggal;
    }

    // Single-field range query (zero composite index required)
    const existingSnap = await getDocs(
      query(
        collection(db, 'attendance_logs'),
        where('tanggal', '>=', minDate),
        where('tanggal', '<=', maxDate)
      )
    );
    const existingIds = new Set<string>();
    existingSnap.forEach((docSnap) => existingIds.add(docSnap.id));

    logsToWrite = [];
    for (const l of normalizedLogs) {
      if (existingIds.has(l.id)) {
        skippedExistingCount++;
      } else {
        logsToWrite.push(l);
      }
    }
  }

  if (logsToWrite.length === 0) {
    return {
      importedCount: 0,
      skippedExistingCount,
      batchesCommitted: 0,
      importedDates: [],
    };
  }

  const BATCH_CHUNK_SIZE = 400;
  const totalBatches = Math.ceil(logsToWrite.length / BATCH_CHUNK_SIZE);
  let processed = 0;
  const importedDatesSet = new Set<string>();

  for (let b = 0; b < totalBatches; b++) {
    const start = b * BATCH_CHUNK_SIZE;
    const chunk = logsToWrite.slice(start, start + BATCH_CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const record of chunk) {
      const {
        id: _ignore,
        pending_sync: _pendingSync,
        ...rawFirestoreData
      } = record;
      const firestoreData = Object.fromEntries(
        Object.entries(rawFirestoreData).filter(
          ([key, value]) =>
            value !== undefined &&
            key !== 'catatan_internal' &&
            key !== 'journalInternalNote'
        )
      );
      batch.set(doc(db, 'attendance_logs', record.id), firestoreData);
    }

    await batch.commit();

    for (const record of chunk) {
      upsertRecordInGuruCache(record);
      upsertRecordInAdminDailyCache(record);
      upsertRecordInMonthlyRecapCache(record);
      importedDatesSet.add(record.tanggal);
    }

    processed += chunk.length;
    onProgress?.({
      phase: 'writing',
      processed,
      total: logsToWrite.length,
      currentBatch: b + 1,
      totalBatches,
    });
  }

  clearWaliYesterdayCache();
  clearStudentAbsenceCache();

  // Fail-safe batch sync into monthly_recaps/{YYYY-MM} (1 write per affected month chunk)
  onProgress?.({
    phase: 'recap',
    processed: logsToWrite.length,
    total: logsToWrite.length,
    currentBatch: totalBatches,
    totalBatches,
  });

  interface RecapShardBucket {
    shardKey: string;
    monthKey: string;
    programId?: string;
    unit?: ScheduleUnit;
    entries: Record<string, MonthlyRecapEntry>;
  }
  const recapByShard = new Map<string, RecapShardBucket>();
  const recapDeletesByShard = new Map<string, string[]>();
  for (const record of logsToWrite) {
    const monthKey = getLocalMonthFolder(record.tanggal);
    if (!/^[0-9]{4}-[0-9]{2}$/.test(monthKey)) continue;
    const cleanProg = (record.program_id || '').trim();
    const validUnit = normalizeScheduleUnit(record.unit);
    const shardKey = getRecapShardKey(monthKey, cleanProg, validUnit);
    if (Object.keys(record.tidak_hadir).length === 0) {
      // Only clear existing recap keys when overwriting existing sessions (+0 writes otherwise)
      if (overwriteExisting) {
        const list = recapDeletesByShard.get(shardKey) || [];
        list.push(record.id);
        recapDeletesByShard.set(shardKey, list);
      }
      continue;
    }
    let bucket = recapByShard.get(shardKey);
    if (!bucket) {
      bucket = {
        shardKey,
        monthKey,
        ...(shardKey !== monthKey && cleanProg && validUnit
          ? { programId: cleanProg, unit: validUnit }
          : {}),
        entries: {},
      };
      recapByShard.set(shardKey, bucket);
    }
    bucket.entries[record.id] = buildMonthlyRecapEntry(record);
  }

  const nowTs = getLocalDateTimeString();
  const RECAP_CHUNK = 300;
  for (const bucket of recapByShard.values()) {
    const entryKeys = Object.keys(bucket.entries);
    if (entryKeys.length === 0) continue;
    try {
      const recapRef = doc(db, 'monthly_recaps', bucket.shardKey);
      for (let i = 0; i < entryKeys.length; i += RECAP_CHUNK) {
        const sliceKeys = entryKeys.slice(i, i + RECAP_CHUNK);
        const partialLogs: Record<string, MonthlyRecapEntry> = {};
        const mergeFields: Array<string | FieldPath> = ['month', 'updated_at'];
        const payloadDoc: Record<string, unknown> = {
          month: bucket.monthKey,
          updated_at: nowTs,
          logs: partialLogs,
        };
        if (bucket.programId) {
          payloadDoc.program_id = bucket.programId;
          mergeFields.push('program_id');
          if (bucket.unit) {
            payloadDoc.unit = bucket.unit;
            mergeFields.push('unit');
          }
        }
        for (const key of sliceKeys) {
          partialLogs[key] = bucket.entries[key];
          mergeFields.push(new FieldPath('logs', key));
        }
        await setDoc(recapRef, payloadDoc, { mergeFields });
      }
    } catch {
      // Non-blocking: monthly_recaps sync never fails the primary attendance_logs import
    }
  }

  for (const [shardKey, deleteIds] of recapDeletesByShard.entries()) {
    if (deleteIds.length === 0) continue;
    try {
      const recapRef = doc(db, 'monthly_recaps', shardKey);
      for (let i = 0; i < deleteIds.length; i += RECAP_CHUNK) {
        const sliceIds = deleteIds.slice(i, i + RECAP_CHUNK);
        const args: unknown[] = ['updated_at', nowTs];
        for (const id of sliceIds) {
          args.push(new FieldPath('logs', id), deleteField());
        }
        await (
          updateDoc as (
            ref: ReturnType<typeof doc>,
            field: string | FieldPath,
            value: unknown,
            ...more: unknown[]
          ) => Promise<void>
        )(recapRef, args[0] as string, args[1], ...args.slice(2));
      }
    } catch {
      // Non-blocking: recap doc may not exist yet for that shard
    }
  }

  return {
    importedCount: logsToWrite.length,
    skippedExistingCount,
    batchesCommitted: totalBatches,
    importedDates: Array.from(importedDatesSet).sort(),
  };
}

// ==========================================
// SCHEDULE OVERRIDES (LIBUR AKSIDENTAL)
// ==========================================

function clearOverridesCache(): void {
  try {
    localStorage.removeItem(LS_KEYS.OVERRIDES_CACHE);
  } catch {
    // ignore storage errors
  }
}

export async function fetchScheduleOverrides(
  useDailyCache = false
): Promise<ScheduleOverride[]> {
  if (!isOnlineMode()) {
    return getLocalOverrides().sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }

  const today = getLocalDateString();
  const cached = safeJsonParse<{
    date: string;
    items: ScheduleOverride[];
  } | null>(localStorage.getItem(LS_KEYS.OVERRIDES_CACHE), null);

  if (isBrowserOffline()) {
    return Array.isArray(cached?.items) ? cached!.items : [];
  }

  if (useDailyCache && cached && cached.date === today && Array.isArray(cached.items)) {
    return cached.items;
  }

  try {
    const db = getFirebaseDb();
    const snap = await getDocs(collection(db, 'schedule_overrides'));
    const items: ScheduleOverride[] = snap.docs
      .map((d) => {
        const raw = d.data();
        const item: ScheduleOverride = {
          id: d.id,
          tanggal: String(raw.tanggal || ''),
          activity_id: String(raw.activity_id || 'ALL'),
          alasan: String(raw.alasan || ''),
        };
        if (typeof raw.program_id === 'string' && raw.program_id.trim()) {
          item.program_id = raw.program_id.trim();
        }
        if (
          raw.unit === 'ALL' ||
          raw.unit === 'putra' ||
          raw.unit === 'putri'
        ) {
          item.unit = raw.unit;
        }
        return item;
      })
      .sort((a, b) => b.tanggal.localeCompare(a.tanggal));

    try {
      localStorage.setItem(
        LS_KEYS.OVERRIDES_CACHE,
        JSON.stringify({ date: today, items })
      );
    } catch {
      // ignore storage errors
    }

    return items;
  } catch {
    return Array.isArray(cached?.items) ? cached!.items : [];
  }
}

function buildScheduleOverrideRecord(data: Omit<ScheduleOverride, 'id'>): {
  item: ScheduleOverride;
  payload: Record<string, unknown>;
} {
  const cleanProgramId =
    data.program_id && data.program_id.trim()
      ? data.program_id.trim()
      : undefined;
  const cleanUnit =
    data.unit === 'ALL' || data.unit === 'putra' || data.unit === 'putri'
      ? data.unit
      : undefined;

  const hasSpecificProgram = Boolean(cleanProgramId && cleanProgramId !== 'ALL');
  const hasSpecificUnit = Boolean(cleanUnit && cleanUnit !== 'ALL');
  const idSuffix = `${
    hasSpecificProgram
      ? `_p-${cleanProgramId!.replace(/[^a-zA-Z0-9_-]/g, '')}`
      : ''
  }${hasSpecificUnit ? `_u-${cleanUnit}` : ''}`;
  const id = `${data.tanggal}_${data.activity_id}${idSuffix}`;

  const cleanAlasan = data.alasan.trim().slice(0, 300);
  const item: ScheduleOverride = {
    id,
    tanggal: data.tanggal,
    activity_id: data.activity_id,
    alasan: cleanAlasan,
    ...(cleanProgramId ? { program_id: cleanProgramId } : {}),
    ...(cleanUnit ? { unit: cleanUnit } : {}),
  };

  const payload: Record<string, unknown> = {
    tanggal: data.tanggal,
    activity_id: data.activity_id,
    alasan: cleanAlasan,
  };
  if (cleanProgramId) payload.program_id = cleanProgramId;
  if (cleanUnit) payload.unit = cleanUnit;

  return { item, payload };
}

export async function addScheduleOverride(
  data: Omit<ScheduleOverride, 'id'>
): Promise<ScheduleOverride> {
  assertOnlineForAdminMutation('menetapkan jadwal libur');
  const { item, payload } = buildScheduleOverrideRecord(data);

  if (!isOnlineMode()) {
    const list = getLocalOverrides().filter((o) => o.id !== item.id);
    list.unshift(item);
    saveLocalOverrides(list);
    clearOverridesCache();
    clearWaliYesterdayCache();
    return item;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'schedule_overrides', item.id), payload);
  clearOverridesCache();
  clearWaliYesterdayCache();
  return item;
}

export async function addScheduleOverridesBatch(
  entries: Array<Omit<ScheduleOverride, 'id'>>
): Promise<ScheduleOverride[]> {
  assertOnlineForAdminMutation('menetapkan jadwal libur');
  if (entries.length === 0) return [];

  const deduped = new Map<
    string,
    { item: ScheduleOverride; payload: Record<string, unknown> }
  >();
  for (const entry of entries) {
    const built = buildScheduleOverrideRecord(entry);
    deduped.set(built.item.id, built);
  }
  const builtList = Array.from(deduped.values());
  const items = builtList.map((b) => b.item);

  if (!isOnlineMode()) {
    const replaceIds = new Set(items.map((i) => i.id));
    const list = [
      ...items,
      ...getLocalOverrides().filter((o) => !replaceIds.has(o.id)),
    ].sort((a, b) => b.tanggal.localeCompare(a.tanggal));
    saveLocalOverrides(list);
    clearOverridesCache();
    clearWaliYesterdayCache();
    return items;
  }

  const db = getFirebaseDb();
  const CHUNK_SIZE = 400;
  for (let i = 0; i < builtList.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const chunk = builtList.slice(i, i + CHUNK_SIZE);
    for (const { item, payload } of chunk) {
      batch.set(doc(db, 'schedule_overrides', item.id), payload);
    }
    await batch.commit();
  }

  clearOverridesCache();
  clearWaliYesterdayCache();
  return items;
}

export async function deleteScheduleOverride(id: string): Promise<void> {
  assertOnlineForAdminMutation('menghapus jadwal libur');
  if (!isOnlineMode()) {
    const list = getLocalOverrides().filter((o) => o.id !== id);
    saveLocalOverrides(list);
    clearOverridesCache();
    clearWaliYesterdayCache();
    return;
  }

  const db = getFirebaseDb();
  await deleteDoc(doc(db, 'schedule_overrides', id));
  clearOverridesCache();
  clearWaliYesterdayCache();
}

export async function deleteScheduleOverridesBatch(
  ids: string[]
): Promise<void> {
  assertOnlineForAdminMutation('menghapus jadwal libur');
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  if (!isOnlineMode()) {
    const idSet = new Set(uniqueIds);
    const list = getLocalOverrides().filter((o) => !idSet.has(o.id));
    saveLocalOverrides(list);
    clearOverridesCache();
    clearWaliYesterdayCache();
    return;
  }

  const db = getFirebaseDb();
  const CHUNK_SIZE = 400;
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    for (const id of chunk) {
      batch.delete(doc(db, 'schedule_overrides', id));
    }
    await batch.commit();
  }

  clearOverridesCache();
  clearWaliYesterdayCache();
}

// ==========================================
// ADMIN MASTER DATA MUTATIONS (WITH VERSION +1)
// ==========================================

export async function saveMasterConfig(
  config: MasterConfigBundle,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menyimpan konfigurasi master');
  const normalizedConfig = normalizeMasterConfig(
    {
      ...config,
      updated_at: getLocalDateTimeString(),
    },
    currentBundle.students,
    currentBundle.activities
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      config: normalizedConfig,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  await setDoc(
    doc(db, 'master_bundles', 'config'),
    stripUndefinedFields(
      normalizedConfig as unknown as Record<string, unknown>
    )
  );
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    config: normalizedConfig,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function saveStudentsBundle(
  students: Student[],
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menyimpan perubahan data santri');
  const normalizedStudents = students.map((s, idx) =>
    normalizeStudent(
      {
        ...s,
        pin_wali: normalizePinWali(s.pin_wali, s.nis),
      },
      idx
    )
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      students: normalizedStudents,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  // Store ALL students in ONE bundle document: master_bundles/students
  await setDoc(doc(db, 'master_bundles', 'students'), {
    items: normalizedStudents.map((s) =>
      stripUndefinedFields(s as unknown as Record<string, unknown>)
    ),
  });
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    students: normalizedStudents,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export interface MigrateMasterGroupInput {
  categoryId: string;
  sourceValue: string;
  targetValue: string;
  unitScope: UnitFilter;
  includeSchedules: boolean;
  cleanOldOption: boolean;
  ensureTwoTier?: {
    tier1: string;
    tier2?: string;
  };
}

export interface MigrateMasterGroupResult {
  bundle: MasterDataBundle;
  updatedStudentsCount: number;
  updatedSchedulesCount: number;
  removedOldOption: boolean;
}

/**
 * Safely migrates/renames a group/class name across students, matching schedules,
 * and category options in a single atomic bundle update while strictly preserving
 * every `student.id` and `schedule.id` so historical attendance logs stay intact.
 */
export async function migrateMasterGroupName(
  input: MigrateMasterGroupInput,
  currentBundle: MasterDataBundle
): Promise<MigrateMasterGroupResult> {
  assertOnlineForAdminMutation('memindahkan nama kelas secara massal');

  const categoryId = (input.categoryId || '').trim();
  const sourceClean = (input.sourceValue || '').trim();
  const targetClean = (input.targetValue || '').trim();
  if (!categoryId || !sourceClean || !targetClean) {
    throw new Error('Kategori, kelas asal, dan kelas tujuan wajib diisi.');
  }
  if (sourceClean.toLowerCase() === targetClean.toLowerCase()) {
    throw new Error('Nama kelas tujuan tidak boleh sama dengan kelas asal.');
  }

  const sourceLower = sourceClean.toLowerCase();
  const targetCat = (currentBundle.config.group_categories || []).find(
    (c) => c.id === categoryId
  );
  const isMulti = targetCat?.mode_pilih === 'multi';
  const isLegacyCat =
    categoryId === 'kelas_formal' ||
    categoryId === 'kelas_madin' ||
    categoryId === 'kelompok_belajar';

  const unitMatchesStudent = (unit: UnitType): boolean =>
    input.unitScope === 'semua' || unit === input.unitScope;

  let updatedStudentsCount = 0;
  const nextStudents: Student[] = currentBundle.students.map((student, idx) => {
    if (!unitMatchesStudent(student.unit)) return student;

    const existingGroups: Record<string, string | string[]> = {
      ...(student.groups || {}),
    };
    const rawGroupVal = existingGroups[categoryId];
    const legacyVal = isLegacyCat ? student[categoryId] : undefined;

    let changed = false;
    if (isMulti || Array.isArray(rawGroupVal)) {
      const list = Array.isArray(rawGroupVal)
        ? rawGroupVal
        : typeof rawGroupVal === 'string' && rawGroupVal.trim()
        ? [rawGroupVal.trim()]
        : [];
      const mapped = list.map((item) => {
        if (item.trim().toLowerCase() === sourceLower) {
          changed = true;
          return targetClean;
        }
        return item;
      });
      if (changed) {
        existingGroups[categoryId] = Array.from(new Set(mapped));
      }
    } else {
      const currentSingle =
        (typeof rawGroupVal === 'string' && rawGroupVal.trim()) ||
        (typeof legacyVal === 'string' && legacyVal.trim() !== '-'
          ? legacyVal.trim()
          : '');
      if (currentSingle && currentSingle.toLowerCase() === sourceLower) {
        changed = true;
        existingGroups[categoryId] = targetClean;
      }
    }

    if (!changed) return student;
    updatedStudentsCount += 1;

    const updatedStudent: Student = {
      ...student,
      groups: existingGroups,
      ...(categoryId === 'kelas_formal' ? { kelas_formal: targetClean } : {}),
      ...(categoryId === 'kelas_madin' ? { kelas_madin: targetClean } : {}),
      ...(categoryId === 'kelompok_belajar'
        ? { kelompok_belajar: targetClean }
        : {}),
    };
    return normalizeStudent(updatedStudent, idx);
  });

  const activityMap = new Map(currentBundle.activities.map((a) => [a.id, a]));
  let updatedSchedulesCount = 0;
  const nextSchedules: Schedule[] = currentBundle.schedules.map((sch) => {
    if (!input.includeSchedules) return sch;
    const act = activityMap.get(sch.activity_id);
    const schCatId =
      sch.target_category_id || act?.target_category_id || act?.tipe_target;
    if (schCatId !== categoryId) return sch;
    if ((sch.target_grup || '').trim().toLowerCase() !== sourceLower) {
      return sch;
    }
    if (input.unitScope !== 'semua' && sch.unit !== input.unitScope) {
      return sch;
    }
    updatedSchedulesCount += 1;
    // Preserve sch.id and all metadata strictly
    return {
      ...sch,
      target_grup: targetClean,
    };
  });

  // Check if any student or schedule still references sourceValue after migration
  const stillUsedByStudent = nextStudents.some((s) => {
    const raw = s.groups?.[categoryId];
    if (Array.isArray(raw)) {
      return raw.some((v) => v.trim().toLowerCase() === sourceLower);
    }
    if (typeof raw === 'string' && raw.trim().toLowerCase() === sourceLower) {
      return true;
    }
    if (isLegacyCat && (s[categoryId] || '').trim().toLowerCase() === sourceLower) {
      return true;
    }
    return false;
  });

  const stillUsedBySchedule = nextSchedules.some((sch) => {
    const act = activityMap.get(sch.activity_id);
    const schCatId =
      sch.target_category_id || act?.target_category_id || act?.tipe_target;
    return (
      schCatId === categoryId &&
      (sch.target_grup || '').trim().toLowerCase() === sourceLower
    );
  });

  let removedOldOption = false;
  let configChanged = false;
  const nextCategories = (currentBundle.config.group_categories || []).map(
    (cat) => {
      if (cat.id !== categoryId) return cat;
      let nextOpsi = [...(cat.opsi || [])];
      let nextSubOpsi = [...(cat.sub_opsi || [])];
      let nextJumlahLapis = cat.jumlah_lapis;

      const tier1ToEnsure = (input.ensureTwoTier?.tier1 || '').trim();
      const tier2ToEnsure = (input.ensureTwoTier?.tier2 || '').trim();

      if (tier1ToEnsure && cat.mode_pilih === 'single') {
        if (tier2ToEnsure && nextJumlahLapis !== 2) {
          nextJumlahLapis = 2;
          configChanged = true;
        }
        if (
          !nextOpsi.some((o) => o.trim().toLowerCase() === tier1ToEnsure.toLowerCase())
        ) {
          nextOpsi.push(tier1ToEnsure);
          configChanged = true;
        }
        if (
          tier2ToEnsure &&
          !nextSubOpsi.some(
            (s) => s.trim().toLowerCase() === tier2ToEnsure.toLowerCase()
          )
        ) {
          nextSubOpsi.push(tier2ToEnsure);
          configChanged = true;
        }
      } else if (
        !nextOpsi.some((o) => o.trim().toLowerCase() === targetClean.toLowerCase())
      ) {
        nextOpsi.push(targetClean);
        configChanged = true;
      }

      if (
        input.cleanOldOption &&
        !stillUsedByStudent &&
        !stillUsedBySchedule &&
        sourceLower !== tier1ToEnsure.toLowerCase()
      ) {
        const beforeLen = nextOpsi.length;
        nextOpsi = nextOpsi.filter((o) => o.trim().toLowerCase() !== sourceLower);
        if (nextOpsi.length !== beforeLen) {
          removedOldOption = true;
          configChanged = true;
        }
      }

      return {
        ...cat,
        opsi: nextOpsi,
        ...(nextJumlahLapis === 2
          ? { jumlah_lapis: 2 as const, sub_opsi: nextSubOpsi }
          : {}),
      };
    }
  );

  const normalizedConfig = configChanged
    ? normalizeMasterConfig(
        {
          ...currentBundle.config,
          group_categories: nextCategories,
          updated_at: getLocalDateTimeString(),
        },
        nextStudents,
        currentBundle.activities
      )
    : currentBundle.config;

  if (updatedStudentsCount === 0 && updatedSchedulesCount === 0 && !configChanged) {
    return {
      bundle: currentBundle,
      updatedStudentsCount: 0,
      updatedSchedulesCount: 0,
      removedOldOption: false,
    };
  }

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      students: nextStudents,
      schedules: nextSchedules,
      config: normalizedConfig,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return {
      bundle: next,
      updatedStudentsCount,
      updatedSchedulesCount,
      removedOldOption,
    };
  }

  const db = getFirebaseDb();
  const writes: Promise<void>[] = [];
  if (updatedStudentsCount > 0) {
    writes.push(
      setDoc(doc(db, 'master_bundles', 'students'), {
        items: nextStudents.map((s) =>
          stripUndefinedFields(s as unknown as Record<string, unknown>)
        ),
      })
    );
  }
  if (updatedSchedulesCount > 0) {
    writes.push(
      setDoc(doc(db, 'master_bundles', 'schedules'), {
        items: nextSchedules.map((s) =>
          stripUndefinedFields(s as unknown as Record<string, unknown>)
        ),
      })
    );
  }
  if (configChanged) {
    writes.push(
      setDoc(
        doc(db, 'master_bundles', 'config'),
        stripUndefinedFields(
          normalizedConfig as unknown as Record<string, unknown>
        )
      )
    );
  }

  await Promise.all(writes);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    students: nextStudents,
    schedules: nextSchedules,
    config: normalizedConfig,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);

  return {
    bundle: next,
    updatedStudentsCount,
    updatedSchedulesCount,
    removedOldOption,
  };
}

export async function addMasterActivity(
  activityInput: Omit<Activity, 'id'>,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menambah kegiatan baru');
  const newActivity: Activity = normalizeActivity({
    id: generateId('act'),
    ...activityInput,
  });

  const nextActivities = [...currentBundle.activities, newActivity];

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      activities: nextActivities,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const { id, ...data } = newActivity;
  await Promise.all([
    setDoc(
      doc(db, 'activities', id),
      stripUndefinedFields(data as unknown as Record<string, unknown>)
    ),
    writeActivitiesBundle(db, nextActivities),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    activities: nextActivities,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function deleteMasterActivity(
  activityId: string,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menghapus kegiatan');
  const nextActivities = currentBundle.activities.filter(
    (a) => a.id !== activityId
  );
  const nextSchedules = currentBundle.schedules.filter(
    (s) => s.activity_id !== activityId
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      activities: nextActivities,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const writeOps: Array<Promise<unknown>> = [
    deleteDoc(doc(db, 'activities', activityId)),
    writeActivitiesBundle(db, nextActivities),
  ];
  // Also clean up linked schedules inside ONE bundle document: master_bundles/schedules
  if (nextSchedules.length !== currentBundle.schedules.length) {
    writeOps.push(
      setDoc(doc(db, 'master_bundles', 'schedules'), {
        items: nextSchedules.map((s) =>
          stripUndefinedFields(s as unknown as Record<string, unknown>)
        ),
      })
    );
  }
  await Promise.all(writeOps);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    activities: nextActivities,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function updateMasterActivity(
  activity: Activity,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('memperbarui kegiatan');
  const normalizedActivity = normalizeActivity(activity, activity.id);
  const nextActivities = currentBundle.activities.map((a) =>
    a.id === activity.id ? normalizedActivity : a
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      activities: nextActivities,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const { id, ...data } = normalizedActivity;
  await Promise.all([
    setDoc(
      doc(db, 'activities', id),
      stripUndefinedFields(data as unknown as Record<string, unknown>)
    ),
    writeActivitiesBundle(db, nextActivities),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    activities: nextActivities,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function toggleArchiveMasterActivity(
  activityId: string,
  aktif: boolean,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation(
    aktif ? 'mengaktifkan kembali kegiatan' : 'mengarsipkan kegiatan'
  );
  const target = currentBundle.activities.find((a) => a.id === activityId);
  if (!target) return currentBundle;

  const updatedActivity: Activity = normalizeActivity(
    { ...target, aktif },
    activityId
  );
  const nextActivities = currentBundle.activities.map((a) =>
    a.id === activityId ? updatedActivity : a
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      activities: nextActivities,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const { id, ...data } = updatedActivity;
  await Promise.all([
    setDoc(
      doc(db, 'activities', id),
      stripUndefinedFields(data as unknown as Record<string, unknown>)
    ),
    writeActivitiesBundle(db, nextActivities),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    activities: nextActivities,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function addMasterSchedule(
  scheduleInput: Omit<Schedule, 'id'>,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menambah jadwal baru');
  const activitiesMap = new Map(currentBundle.activities.map((a) => [a.id, a]));
  const newSchedule: Schedule = normalizeSchedule(
    {
      id: generateId('sch'),
      ...scheduleInput,
      berlaku_mulai:
        scheduleInput.berlaku_mulai === undefined
          ? getLocalDateString()
          : scheduleInput.berlaku_mulai,
    },
    activitiesMap
  );
  const nextSchedules = [...currentBundle.schedules, newSchedule];

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  // Store ALL schedules in ONE bundle document: master_bundles/schedules
  await setDoc(doc(db, 'master_bundles', 'schedules'), {
    items: nextSchedules.map((s) =>
      stripUndefinedFields(s as unknown as Record<string, unknown>)
    ),
  });
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function deleteMasterSchedule(
  scheduleId: string,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menghapus jadwal');
  const nextSchedules = currentBundle.schedules.filter(
    (s) => s.id !== scheduleId
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'master_bundles', 'schedules'), {
    items: nextSchedules.map((s) =>
      stripUndefinedFields(s as unknown as Record<string, unknown>)
    ),
  });
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function updateMasterSchedule(
  schedule: Schedule,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('memperbarui jadwal');
  const activitiesMap = new Map(currentBundle.activities.map((a) => [a.id, a]));
  const normalizedSchedule = normalizeSchedule(schedule, activitiesMap);
  const nextSchedules = currentBundle.schedules.map((s) =>
    s.id === schedule.id ? normalizedSchedule : s
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'master_bundles', 'schedules'), {
    items: nextSchedules.map((s) =>
      stripUndefinedFields(s as unknown as Record<string, unknown>)
    ),
  });
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function toggleArchiveMasterSchedule(
  scheduleId: string,
  aktif: boolean,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation(
    aktif ? 'mengaktifkan kembali jadwal' : 'mengarsipkan jadwal'
  );
  const target = currentBundle.schedules.find((s) => s.id === scheduleId);
  if (!target) return currentBundle;

  const todayStr = getLocalDateString();
  const nextSchedules = currentBundle.schedules.map((s) => {
    if (s.id !== scheduleId) return s;
    if (!aktif) {
      return {
        ...s,
        aktif: false,
        berlaku_sampai: todayStr,
      };
    }
    const { berlaku_sampai: _removed, ...rest } = s;
    return {
      ...rest,
      aktif: true,
    };
  });

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'master_bundles', 'schedules'), {
    items: nextSchedules.map((s) =>
      stripUndefinedFields(s as unknown as Record<string, unknown>)
    ),
  });
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export function isPlaceholderUserUid(uid: string): boolean {
  return /^(guru-|usr-|adm-|wali-)/i.test(uid.trim());
}

async function provisionFirebaseAuthAccount(
  email: string,
  password: string
): Promise<string> {
  const trimmedPass = password.trim();
  if (trimmedPass.length < 6) {
    throw new Error('Kata sandi akun login minimal 6 karakter.');
  }
  const secondaryAuth = getSecondaryFirebaseAuth();
  try {
    const cred = await createUserWithEmailAndPassword(
      secondaryAuth,
      email.trim().toLowerCase(),
      trimmedPass
    );
    return cred.user.uid;
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (code === 'auth/email-already-in-use') {
      throw new Error(
        'Email tersebut sudah terdaftar di Firebase Authentication. Gunakan email lain, atau masukkan User UID-nya secara manual di kolom UID.'
      );
    }
    if (code === 'auth/weak-password') {
      throw new Error('Kata sandi terlalu lemah (minimal 6 karakter).');
    }
    if (code === 'auth/invalid-email') {
      throw new Error('Format alamat email tidak valid.');
    }
    throw err;
  } finally {
    await signOut(secondaryAuth).catch(() => {});
  }
}

export async function addMasterUser(
  userInput: Omit<UserProfile, 'uid'> & { uid?: string; password?: string },
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menambah akun guru/admin');
  const cleanEmail = userInput.email.trim().toLowerCase();
  const hasPassword = Boolean(userInput.password && userInput.password.trim().length > 0);
  if (!isOnlineMode() && hasPassword && userInput.password!.trim().length < 4) {
    throw new Error('Kata sandi minimal 4 karakter.');
  }

  let uid = (userInput.uid || '').trim();
  if (isOnlineMode() && hasPassword) {
    uid = await provisionFirebaseAuthAccount(cleanEmail, userInput.password!);
  } else if (!uid) {
    uid = generateId('usr');
  }

  const newUser: UserProfile = {
    uid,
    nama: userInput.nama.trim(),
    email: cleanEmail,
    role: userInput.role,
    unit: userInput.unit,
    ...(userInput.units && userInput.units.length > 0
      ? { units: userInput.units }
      : {}),
    ...(userInput.program_ids && userInput.program_ids.length > 0
      ? { program_ids: userInput.program_ids }
      : {}),
    status_aktif: userInput.status_aktif !== false,
    ...(userInput.role === 'wali_santri' && userInput.child_nis?.trim()
      ? { child_nis: userInput.child_nis.trim() }
      : {}),
    ...(userInput.role === 'wali_santri' &&
    userInput.child_student_ids &&
    userInput.child_student_ids.length > 0
      ? { child_student_ids: userInput.child_student_ids }
      : {}),
  };

  const nextUsers = [
    ...currentBundle.users.filter((u) => u.uid !== uid),
    newUser,
  ];

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      users: nextUsers,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const { uid: _uid, ...firestorePayload } = newUser;
  await Promise.all([
    setDoc(
      doc(db, 'users', uid),
      stripUndefinedFields(firestorePayload as unknown as Record<string, unknown>),
      { merge: true }
    ),
    writeStaffDirectoryBundle(db, nextUsers),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    users: nextUsers,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export interface UpdateMasterUserInput {
  previousUid: string;
  nama: string;
  email: string;
  role: UserRole;
  unit: UnitType;
  units?: UnitType[];
  program_ids?: string[];
  status_aktif: boolean;
  password?: string;
  customAuthUid?: string;
}

export interface UpdateMasterUserResult {
  bundle: MasterDataBundle;
  authCreated: boolean;
  migratedScheduleCount: number;
}

export async function updateMasterUser(
  input: UpdateMasterUserInput,
  currentBundle: MasterDataBundle
): Promise<UpdateMasterUserResult> {
  assertOnlineForAdminMutation('memperbarui akun guru/admin');
  const existing = currentBundle.users.find((u) => u.uid === input.previousUid);
  if (!existing) {
    throw new Error('Data pengguna tidak ditemukan.');
  }

  const cleanEmail = input.email.trim().toLowerCase();
  const hasPassword = Boolean(input.password && input.password.trim().length > 0);
  if (!isOnlineMode() && hasPassword && input.password!.trim().length < 4) {
    throw new Error('Kata sandi minimal 4 karakter.');
  }

  let nextUid = input.previousUid;
  let authCreated = false;

  if (isOnlineMode() && hasPassword) {
    nextUid = await provisionFirebaseAuthAccount(cleanEmail, input.password!);
    authCreated = true;
  } else if (input.customAuthUid && input.customAuthUid.trim().length > 0) {
    nextUid = input.customAuthUid.trim();
  }

  const resolvedUnits =
    input.units !== undefined
      ? Array.from(new Set(input.units))
      : existing.units;
  const resolvedProgramIds =
    input.program_ids !== undefined
      ? Array.from(new Set(input.program_ids.map((p) => p.trim()).filter(Boolean)))
      : existing.program_ids;

  const updatedUser: UserProfile = {
    uid: nextUid,
    nama: input.nama.trim(),
    email: cleanEmail,
    role: input.role,
    unit: input.unit,
    ...(resolvedUnits && resolvedUnits.length > 0
      ? { units: resolvedUnits }
      : {}),
    ...(resolvedProgramIds && resolvedProgramIds.length > 0
      ? { program_ids: resolvedProgramIds }
      : {}),
    status_aktif: input.status_aktif,
    ...(input.role === 'wali_santri' && existing.child_nis
      ? { child_nis: existing.child_nis }
      : {}),
    ...(input.role === 'wali_santri' && existing.child_student_ids?.length
      ? { child_student_ids: existing.child_student_ids }
      : {}),
  };

  const uidChanged = nextUid !== input.previousUid;
  let migratedScheduleCount = 0;
  const nextSchedules = uidChanged
    ? currentBundle.schedules.map((sch) => {
        if (sch.guru_utama_id === input.previousUid) {
          migratedScheduleCount += 1;
          return { ...sch, guru_utama_id: nextUid };
        }
        return sch;
      })
    : currentBundle.schedules;

  const nextUsers = [
    ...currentBundle.users.filter(
      (u) => u.uid !== input.previousUid && u.uid !== nextUid
    ),
    updatedUser,
  ];

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      users: nextUsers,
      schedules: nextSchedules,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return { bundle: next, authCreated: false, migratedScheduleCount };
  }

  const db = getFirebaseDb();
  const { uid: _uid, ...firestorePayload } = updatedUser;
  await setDoc(
    doc(db, 'users', nextUid),
    stripUndefinedFields(firestorePayload as unknown as Record<string, unknown>)
  );

  if (uidChanged) {
    if (migratedScheduleCount > 0) {
      await setDoc(doc(db, 'master_bundles', 'schedules'), {
        items: nextSchedules.map((s) =>
          stripUndefinedFields(s as unknown as Record<string, unknown>)
        ),
      });
    }
    const currentAdminUid = getFirebaseAuth().currentUser?.uid;
    if (input.previousUid !== currentAdminUid) {
      await deleteDoc(doc(db, 'users', input.previousUid));
    }
  }

  await writeStaffDirectoryBundle(db, nextUsers);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    users: nextUsers,
    schedules: nextSchedules,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return { bundle: next, authCreated, migratedScheduleCount };
}

export async function sendUserPasswordReset(email: string): Promise<void> {
  assertOnlineForAdminMutation('mengirim email reset kata sandi');
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error('Alamat email pengguna tidak valid.');
  }
  if (!isOnlineMode()) {
    throw new Error('Reset kata sandi melalui email hanya tersedia pada Mode Online Firebase.');
  }
  try {
    await sendPasswordResetEmail(getFirebaseAuth(), cleanEmail);
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (code === 'auth/user-not-found') {
      throw new Error('Email ini belum memiliki akun di Firebase Authentication.');
    }
    if (code === 'auth/invalid-email') {
      throw new Error('Format email tidak valid.');
    }
    throw err;
  }
}

export async function toggleMasterUserStatus(
  uid: string,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('mengubah status aktif pengguna');
  const target = currentBundle.users.find((u) => u.uid === uid);
  if (!target) return currentBundle;
  const nextStatus = !target.status_aktif;
  const nextUsers = currentBundle.users.map((u) =>
    u.uid === uid ? { ...u, status_aktif: nextStatus } : u
  );

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      users: nextUsers,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  const updatedTarget: UserProfile = {
    ...target,
    status_aktif: nextStatus,
  };
  const { uid: _uid, ...firestorePayload } = updatedTarget;
  await Promise.all([
    setDoc(
      doc(db, 'users', uid),
      stripUndefinedFields(firestorePayload as unknown as Record<string, unknown>),
      { merge: true }
    ),
    writeStaffDirectoryBundle(db, nextUsers),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    users: nextUsers,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export async function deleteMasterUser(
  uid: string,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('menghapus pengguna');
  const nextUsers = currentBundle.users.filter((u) => u.uid !== uid);

  if (!isOnlineMode()) {
    const next: MasterDataBundle = {
      ...currentBundle,
      users: nextUsers,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(next);
    return next;
  }

  const db = getFirebaseDb();
  await Promise.all([
    deleteDoc(doc(db, 'users', uid)),
    writeStaffDirectoryBundle(db, nextUsers),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const next: MasterDataBundle = {
    ...currentBundle,
    users: nextUsers,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(next);
  return next;
}

export interface SeedFirestoreResult {
  bundle: MasterDataBundle;
  seeded: {
    students: number;
    activities: number;
    schedules: number;
    users: number;
  };
}

/**
 * Menanam data awal pesantren (121 santri, 8 kegiatan, 96 jadwal, dan daftar guru bawaan)
 * ke Firestore secara aman tanpa menimpa data yang sudah ada.
 * Hanya dipanggil secara eksplisit oleh Admin melalui tombol di Data Master.
 */
export async function seedInitialMasterToFirestore(
  currentUser: UserProfile,
  currentBundle: MasterDataBundle
): Promise<SeedFirestoreResult> {
  assertOnlineForAdminMutation('menanam data awal ke Firestore');
  if (!isOnlineMode()) {
    const localBundle = ensureLocalMasterSeeded();
    return {
      bundle: localBundle,
      seeded: {
        students: localBundle.students.length,
        activities: localBundle.activities.length,
        schedules: localBundle.schedules.length,
        users: localBundle.users.length,
      },
    };
  }

  const db = getFirebaseDb();
  const currentEmail = currentUser.email.trim().toLowerCase();
  const existingUserMap = new Map(
    currentBundle.users.map((u) => [u.uid, u])
  );
  existingUserMap.set(currentUser.uid, currentUser);

  const existingEmailToUid = new Map<string, string>();
  for (const u of existingUserMap.values()) {
    if (u.email) {
      existingEmailToUid.set(u.email.trim().toLowerCase(), u.uid);
    }
  }

  // Remap seed teacher UID if current Admin email matches a seed teacher (e.g. dahlanefde@gmail.com)
  const uidRemap = new Map<string, string>();
  const usersToWrite: UserProfile[] = [];

  for (const seedUser of SEED_USERS) {
    const seedEmail = seedUser.email.trim().toLowerCase();
    const matchedUid =
      seedEmail === currentEmail
        ? currentUser.uid
        : existingEmailToUid.get(seedEmail);

    if (matchedUid) {
      uidRemap.set(seedUser.uid, matchedUid);
      continue;
    }

    if (!existingUserMap.has(seedUser.uid)) {
      existingUserMap.set(seedUser.uid, seedUser);
      usersToWrite.push(seedUser);
    }
  }

  const shouldSeedStudents = currentBundle.students.length === 0;
  const shouldSeedActivities = currentBundle.activities.length === 0;
  const shouldSeedSchedules = currentBundle.schedules.length === 0;

  const nextStudents = shouldSeedStudents
    ? SEED_STUDENTS.map((s) => ({
        ...s,
        pin_wali: normalizePinWali(s.pin_wali, s.nis),
      }))
    : currentBundle.students;

  const nextActivities = shouldSeedActivities
    ? SEED_ACTIVITIES
    : currentBundle.activities;

  const nextSchedules = shouldSeedSchedules
    ? SEED_SCHEDULES.map((sch) => ({
        ...sch,
        guru_utama_id: uidRemap.get(sch.guru_utama_id) || sch.guru_utama_id,
      }))
    : currentBundle.schedules;

  const writeOps: Array<Promise<unknown>> = [];

  if (shouldSeedStudents) {
    writeOps.push(
      setDoc(doc(db, 'master_bundles', 'students'), {
        items: nextStudents,
      })
    );
  }

  const normalizedNextActivities = nextActivities.map((a) =>
    normalizeActivity(a)
  );
  const allNextUsers = Array.from(existingUserMap.values());

  if (shouldSeedActivities) {
    for (const act of normalizedNextActivities) {
      const { id, ...actData } = act;
      writeOps.push(
        setDoc(
          doc(db, 'activities', id),
          stripUndefinedFields(actData as unknown as Record<string, unknown>)
        )
      );
    }
  }
  // Always keep master_bundles/activities in sync (1-read bundle for teachers & Wali Portal)
  writeOps.push(writeActivitiesBundle(db, normalizedNextActivities));

  if (shouldSeedSchedules) {
    writeOps.push(
      setDoc(doc(db, 'master_bundles', 'schedules'), {
        items: nextSchedules,
      })
    );
  }

  for (const u of usersToWrite) {
    const payload: Record<string, unknown> = {
      nama: u.nama,
      email: u.email.trim().toLowerCase(),
      role: u.role,
      unit: u.unit,
      status_aktif: u.status_aktif !== false,
    };
    if (u.child_nis) payload.child_nis = u.child_nis;
    if (u.child_student_ids && u.child_student_ids.length > 0) {
      payload.child_student_ids = u.child_student_ids;
    }
    writeOps.push(setDoc(doc(db, 'users', u.uid), payload, { merge: true }));
  }
  // Always keep master_bundles/staff_directory in sync (1-read bundle for active staff)
  writeOps.push(writeStaffDirectoryBundle(db, allNextUsers));

  await Promise.all(writeOps);
  const nextVersion = await bumpRemoteDataVersion();

  const nextBundle: MasterDataBundle = {
    students: nextStudents.map((s, idx) => normalizeStudent(s, idx)),
    activities: normalizedNextActivities,
    schedules: nextSchedules,
    users: allNextUsers,
    config:
      currentBundle.config ||
      createDefaultMasterConfig(nextStudents, nextActivities),
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };

  saveMasterCache(nextBundle);

  return {
    bundle: nextBundle,
    seeded: {
      students: shouldSeedStudents ? nextStudents.length : 0,
      activities: shouldSeedActivities ? nextActivities.length : 0,
      schedules: shouldSeedSchedules ? nextSchedules.length : 0,
      users: usersToWrite.length,
    },
  };
}

// ==========================================
// FASE 4A: ARSIP PERIODE, ARSIP ALUMNI, TUTUP BUKU & PEMBERSIHAN LOG
// ==========================================

const ARCHIVE_COLLECTION_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue;
      out[key] = stripUndefinedDeep(val);
    }
    return out as T;
  }
  return value;
}

function sanitizeFirestoreDocId(raw: string, fallback: string, maxLen = 64): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeDriveFolderSegment(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned || fallback;
}

export interface ArchiveUploadFileItem {
  name: string;
  mimeType: string;
  content: string;
}

export interface UploadPeriodArchiveParams {
  periodFolder: string;
  programFolder: string;
  files: ArchiveUploadFileItem[];
}

export interface UploadPeriodArchiveResult {
  ok: boolean;
  folderUrl?: string;
  folderId?: string;
  files?: Array<{ name: string; url: string }>;
  error?: string;
  notConfigured?: boolean;
}

/**
 * Mengunggah paket arsip tutup buku (JSON + CSV) ke folder PRIVAT Google Drive
 * melalui Google Apps Script Web App (`action: 'upload_archive'`).
 * Tidak pernah melempar error agar UI selalu dapat menyediakan fallback unduh lokal.
 */
export async function uploadPeriodArchiveToDrive(
  params: UploadPeriodArchiveParams
): Promise<UploadPeriodArchiveResult> {
  const endpoint = String(APPS_SCRIPT_URL || '').trim();
  if (
    !endpoint ||
    endpoint.includes('PASTE_') ||
    !endpoint.startsWith('https://')
  ) {
    return {
      ok: false,
      notConfigured: true,
      error:
        'URL Google Apps Script belum dikonfigurasi di src/config.js. Silakan unduh arsip secara lokal.',
    };
  }

  if (isBrowserOffline()) {
    return {
      ok: false,
      error:
        'Perangkat sedang offline. Arsip belum dapat dikirim ke Google Drive — silakan unduh file lokal.',
    };
  }

  if (!Array.isArray(params.files) || params.files.length === 0) {
    return {
      ok: false,
      error: 'Daftar file arsip kosong.',
    };
  }

  const folderPath = [
    'FH-Disiplin-Arsip',
    sanitizeDriveFolderSegment(params.periodFolder, 'Periode'),
    sanitizeDriveFolderSegment(params.programFolder, 'Program'),
  ];

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'upload_archive',
        folderPath,
        periodFolder: folderPath[1],
        programFolder: folderPath[2],
        files: params.files,
      }),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        error:
          'Respon Google Apps Script bukan JSON valid. Pastikan versi terbaru Code.gs sudah di-deploy ulang.',
      };
    }

    if (!response.ok || parsed.error || (!parsed.ok && !parsed.success)) {
      return {
        ok: false,
        error:
          typeof parsed.error === 'string' && parsed.error.trim()
            ? parsed.error.trim()
            : `Upload arsip ke Google Drive gagal (HTTP ${response.status}).`,
      };
    }

    const folderUrl =
      typeof parsed.folderUrl === 'string' ? parsed.folderUrl.trim() : '';
    const folderId =
      typeof parsed.folderId === 'string' ? parsed.folderId.trim() : undefined;
    const filesList = Array.isArray(parsed.files)
      ? parsed.files
          .filter(
            (f): f is { name: string; url: string } =>
              Boolean(f) &&
              typeof (f as Record<string, unknown>).name === 'string' &&
              typeof (f as Record<string, unknown>).url === 'string'
          )
          .map((f) => ({ name: f.name, url: f.url }))
      : [];

    return {
      ok: true,
      folderUrl: folderUrl || undefined,
      folderId,
      files: filesList,
    };
  } catch (err) {
    const isAbort =
      err instanceof Error &&
      (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
    return {
      ok: false,
      error: isAbort
        ? 'Koneksi ke Google Drive melebihi batas waktu (timeout). Silakan coba lagi atau unduh file lokal.'
        : err instanceof Error
          ? err.message
          : 'Gagal terhubung ke Google Apps Script.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

interface PeriodSummariesCacheEnvelope {
  fetchedAt: number;
  items: PeriodSummaryDoc[];
}

function readPeriodSummariesCache(): PeriodSummariesCacheEnvelope | null {
  try {
    const raw = localStorage.getItem(LS_KEYS.PERIOD_SUMMARIES_CACHE);
    const parsed = safeJsonParse<PeriodSummariesCacheEnvelope | null>(raw, null);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePeriodSummariesCache(items: PeriodSummaryDoc[]): void {
  try {
    const envelope: PeriodSummariesCacheEnvelope = {
      fetchedAt: Date.now(),
      items,
    };
    localStorage.setItem(LS_KEYS.PERIOD_SUMMARIES_CACHE, JSON.stringify(envelope));
  } catch {
    // ignore quota errors
  }
}

function getLocalPeriodSummariesMap(): Record<string, PeriodSummaryDoc> {
  return safeJsonParse<Record<string, PeriodSummaryDoc>>(
    localStorage.getItem(LS_KEYS.LOCAL_PERIOD_SUMMARIES),
    {}
  );
}

function saveLocalPeriodSummariesMap(
  map: Record<string, PeriodSummaryDoc>
): void {
  safeSetLocalStorage(LS_KEYS.LOCAL_PERIOD_SUMMARIES, JSON.stringify(map));
}

function buildSanitizedPeriodSummaryDoc(
  summary: PeriodSummaryDoc
): PeriodSummaryDoc {
  const periodId = sanitizeFirestoreDocId(summary.period_id, 'period', 64);
  const programId = sanitizeFirestoreDocId(summary.program_id, 'program', 64);
  const closedAt = (summary.closed_at || getLocalDateTimeString())
    .trim()
    .slice(0, 32);

  const cleanStudents: Record<string, PeriodStudentSummary> = {};
  for (const [sid, item] of Object.entries(summary.students || {})) {
    if (!item || !sid) continue;
    cleanStudents[sid] = {
      student_id: item.student_id || sid,
      nama: String(item.nama || ''),
      nis_saat_itu: String(item.nis_saat_itu || ''),
      unit: item.unit === 'putri' ? 'putri' : 'putra',
      grup_saat_itu: String(item.grup_saat_itu || '-'),
      hasil_kenaikan: item.hasil_kenaikan || 'naik',
      total_beban: Number.isFinite(Number(item.total_beban))
        ? Number(item.total_beban)
        : 0,
      satuan: String(item.satuan || 'Kegiatan'),
      hadir: Number.isFinite(Number(item.hadir)) ? Number(item.hadir) : 0,
      sakit: Number.isFinite(Number(item.sakit)) ? Number(item.sakit) : 0,
      izin: Number.isFinite(Number(item.izin)) ? Number(item.izin) : 0,
      alfa: Number.isFinite(Number(item.alfa)) ? Number(item.alfa) : 0,
      skor_akhir:
        item.skor_akhir === null ||
        item.skor_akhir === undefined ||
        !Number.isFinite(Number(item.skor_akhir))
          ? null
          : Number(item.skor_akhir),
    };
  }

  const out: PeriodSummaryDoc = {
    period_id: periodId,
    program_id: programId,
    closed_at: closedAt,
    students: cleanStudents,
  };

  const trimmedName = String(summary.nama_periode || '').trim().slice(0, 120);
  if (trimmedName) {
    out.nama_periode = trimmedName;
  }

  const trimmedDriveUrl = String(summary.drive_archive_url || '')
    .trim()
    .slice(0, 500);
  if (trimmedDriveUrl) {
    out.drive_archive_url = trimmedDriveUrl;
  }

  return stripUndefinedDeep(out);
}

/**
 * Menyimpan ringkasan tutup buku periode ke `period_summaries/{periodId}`.
 */
export async function savePeriodSummary(
  summary: PeriodSummaryDoc
): Promise<PeriodSummaryDoc> {
  assertOnlineForAdminMutation('menyimpan ringkasan tutup buku periode');
  const sanitized = buildSanitizedPeriodSummaryDoc(summary);

  if (!isOnlineMode()) {
    const localMap = getLocalPeriodSummariesMap();
    localMap[sanitized.period_id] = sanitized;
    saveLocalPeriodSummariesMap(localMap);
    writePeriodSummariesCache(
      Object.values(localMap).sort((a, b) =>
        b.closed_at.localeCompare(a.closed_at)
      )
    );
    return sanitized;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'period_summaries', sanitized.period_id), sanitized);

  // Perbarui cache lokal tanpa read tambahan
  const cached = readPeriodSummariesCache();
  const prevItems = cached?.items || [];
  const nextItems = [
    sanitized,
    ...prevItems.filter((item) => item.period_id !== sanitized.period_id),
  ].sort((a, b) => b.closed_at.localeCompare(a.closed_at));
  writePeriodSummariesCache(nextItems);

  return sanitized;
}

/**
 * Menghapus dokumen ringkasan periode terbeku dari `period_summaries/{periodId}`
 * dan memperbarui cache lokal (file cadangan di Google Drive tidak ikut terhapus).
 */
export async function deletePeriodSummary(periodId: string): Promise<void> {
  assertOnlineForAdminMutation('menghapus arsip ringkasan periode');
  const cleanId = String(periodId || '').trim();
  if (!cleanId) {
    throw new Error('ID periode tidak valid.');
  }

  if (!isOnlineMode()) {
    const localMap = getLocalPeriodSummariesMap();
    delete localMap[cleanId];
    saveLocalPeriodSummariesMap(localMap);
    writePeriodSummariesCache(
      Object.values(localMap).sort((a, b) =>
        b.closed_at.localeCompare(a.closed_at)
      )
    );
    return;
  }

  const db = getFirebaseDb();
  await deleteDoc(doc(db, 'period_summaries', cleanId));

  const cached = readPeriodSummariesCache();
  if (cached) {
    writePeriodSummariesCache(
      cached.items.filter((item) => item.period_id !== cleanId)
    );
  }
}

/**
 * Mengambil daftar ringkasan periode yang telah ditutup (mendukung filter opsional `programId` & cache 6 jam).
 */
export async function fetchPeriodSummaries(
  programId?: string,
  options?: { forceRefresh?: boolean }
): Promise<PeriodSummaryDoc[]> {
  ensureCacheScopeMatchesMode();

  const filterAndSort = (list: PeriodSummaryDoc[]): PeriodSummaryDoc[] =>
    list
      .filter((item) => !programId || item.program_id === programId)
      .sort((a, b) => b.closed_at.localeCompare(a.closed_at));

  if (!isOnlineMode()) {
    const localMap = getLocalPeriodSummariesMap();
    return filterAndSort(Object.values(localMap));
  }

  const cached = readPeriodSummariesCache();
  const isFresh =
    cached && Date.now() - cached.fetchedAt < ARCHIVE_COLLECTION_CACHE_TTL_MS;

  if (!options?.forceRefresh && isFresh) {
    return filterAndSort(cached.items);
  }

  if (isBrowserOffline()) {
    return filterAndSort(cached?.items || []);
  }

  const db = getFirebaseDb();
  try {
    const snap = await getDocs(collection(db, 'period_summaries'));
    const allItems: PeriodSummaryDoc[] = snap.docs
      .map((d) => {
        const data = d.data() as Partial<PeriodSummaryDoc>;
        if (!data || typeof data.program_id !== 'string') return null;
        return buildSanitizedPeriodSummaryDoc({
          period_id: data.period_id || d.id,
          program_id: data.program_id,
          nama_periode: data.nama_periode,
          closed_at: data.closed_at || '',
          drive_archive_url: data.drive_archive_url,
          students: data.students || {},
        });
      })
      .filter((item): item is PeriodSummaryDoc => item !== null);

    writePeriodSummariesCache(allItems);
    return filterAndSort(allItems);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code || '';
    if (
      code.includes('permission-denied') ||
      (err instanceof Error &&
        err.message.toLowerCase().includes('permission'))
    ) {
      return filterAndSort(cached?.items || []);
    }
    throw err;
  }
}

interface StudentArchivesCacheEnvelope {
  fetchedAt: number;
  items: StudentArchiveDoc[];
}

function readStudentArchivesCache(): StudentArchivesCacheEnvelope | null {
  try {
    const raw = localStorage.getItem(LS_KEYS.STUDENT_ARCHIVES_CACHE);
    const parsed = safeJsonParse<StudentArchivesCacheEnvelope | null>(raw, null);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStudentArchivesCache(items: StudentArchiveDoc[]): void {
  try {
    const envelope: StudentArchivesCacheEnvelope = {
      fetchedAt: Date.now(),
      items,
    };
    localStorage.setItem(LS_KEYS.STUDENT_ARCHIVES_CACHE, JSON.stringify(envelope));
  } catch {
    // ignore quota errors
  }
}

function getLocalStudentArchivesMap(): Record<string, StudentArchiveDoc> {
  return safeJsonParse<Record<string, StudentArchiveDoc>>(
    localStorage.getItem(LS_KEYS.LOCAL_STUDENT_ARCHIVES),
    {}
  );
}

function saveLocalStudentArchivesMap(
  map: Record<string, StudentArchiveDoc>
): void {
  safeSetLocalStorage(LS_KEYS.LOCAL_STUDENT_ARCHIVES, JSON.stringify(map));
}

function buildSanitizedStudentArchiveDoc(
  yearKey: string,
  items: Student[],
  driveArchiveUrl?: string,
  updatedAt?: string
): StudentArchiveDoc {
  const safeYear = sanitizeFirestoreDocId(
    yearKey,
    getLocalDateString().slice(0, 4),
    32
  );
  const cleanItems = items.map((s, idx) =>
    stripUndefinedDeep(normalizeStudent(s, idx))
  );

  const out: StudentArchiveDoc = {
    year: safeYear,
    updated_at: (updatedAt || getLocalDateTimeString()).trim().slice(0, 32),
    items: cleanItems,
  };

  const trimmedUrl = String(driveArchiveUrl || '').trim().slice(0, 500);
  if (trimmedUrl) {
    out.drive_archive_url = trimmedUrl;
  }

  return stripUndefinedDeep(out);
}

/**
 * Menambahkan/menggabungkan daftar santri lulus atau boyong ke `student_archives/{yearKey}`.
 * Deduplikasi dilakukan secara ketat berdasarkan `student.id`.
 */
export async function appendStudentsToArchive(
  yearKey: string,
  studentsToArchive: Student[],
  driveArchiveUrl?: string
): Promise<StudentArchiveDoc> {
  assertOnlineForAdminMutation('mengarsipkan data santri alumni/boyong');
  const safeYear = sanitizeFirestoreDocId(
    yearKey,
    getLocalDateString().slice(0, 4),
    32
  );

  let existingItems: Student[] = [];
  let existingDriveUrl: string | undefined;

  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    const existingDoc = localMap[safeYear];
    if (existingDoc) {
      existingItems = existingDoc.items || [];
      existingDriveUrl = existingDoc.drive_archive_url;
    }
  } else {
    const db = getFirebaseDb();
    const existingSnap = await getDoc(doc(db, 'student_archives', safeYear));
    if (existingSnap.exists()) {
      const data = existingSnap.data() as Partial<StudentArchiveDoc>;
      if (Array.isArray(data.items)) {
        existingItems = data.items;
      }
      if (typeof data.drive_archive_url === 'string') {
        existingDriveUrl = data.drive_archive_url;
      }
    }
  }

  const mergedById = new Map<string, Student>();
  for (const s of existingItems) {
    if (s && s.id) mergedById.set(s.id, s);
  }
  for (const s of studentsToArchive) {
    if (s && s.id) mergedById.set(s.id, s);
  }

  const nextDoc = buildSanitizedStudentArchiveDoc(
    safeYear,
    Array.from(mergedById.values()),
    driveArchiveUrl || existingDriveUrl
  );

  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    localMap[safeYear] = nextDoc;
    saveLocalStudentArchivesMap(localMap);
    writeStudentArchivesCache(
      Object.values(localMap).sort((a, b) => b.year.localeCompare(a.year))
    );
    return nextDoc;
  }

  const db = getFirebaseDb();
  await setDoc(doc(db, 'student_archives', safeYear), nextDoc);

  const cached = readStudentArchivesCache();
  const prevDocs = cached?.items || [];
  const nextDocs = [
    nextDoc,
    ...prevDocs.filter((d) => d.year !== safeYear),
  ].sort((a, b) => b.year.localeCompare(a.year));
  writeStudentArchivesCache(nextDocs);

  return nextDoc;
}

/**
 * Membaca seluruh dokumen arsip santri alumni / boyong dari `student_archives`.
 */
export async function fetchStudentArchives(options?: {
  forceRefresh?: boolean;
}): Promise<StudentArchiveDoc[]> {
  ensureCacheScopeMatchesMode();

  const sortDocs = (list: StudentArchiveDoc[]): StudentArchiveDoc[] =>
    [...list].sort((a, b) => {
      const yearCmp = b.year.localeCompare(a.year);
      if (yearCmp !== 0) return yearCmp;
      return b.updated_at.localeCompare(a.updated_at);
    });

  if (!isOnlineMode()) {
    return sortDocs(Object.values(getLocalStudentArchivesMap()));
  }

  const cached = readStudentArchivesCache();
  const isFresh =
    cached && Date.now() - cached.fetchedAt < ARCHIVE_COLLECTION_CACHE_TTL_MS;

  if (!options?.forceRefresh && isFresh) {
    return sortDocs(cached.items);
  }

  if (isBrowserOffline()) {
    return sortDocs(cached?.items || []);
  }

  const db = getFirebaseDb();
  const snap = await getDocs(collection(db, 'student_archives'));
  const docs: StudentArchiveDoc[] = snap.docs
    .map((d) => {
      const data = d.data() as Partial<StudentArchiveDoc>;
      const rawItems = Array.isArray(data.items) ? data.items : [];
      return buildSanitizedStudentArchiveDoc(
        data.year || d.id,
        rawItems,
        data.drive_archive_url,
        data.updated_at
      );
    });

  const sorted = sortDocs(docs);
  writeStudentArchivesCache(sorted);
  return sorted;
}

/**
 * Memulihkan 1 santri dari `student_archives/{yearKey}` kembali ke daftar santri aktif
 * (`master_bundles/students`) dengan mempertahankan `student.id` dan riwayatnya.
 */
export async function restoreStudentFromArchive(
  yearKey: string,
  studentId: string,
  currentBundle: MasterDataBundle
): Promise<MasterDataBundle> {
  assertOnlineForAdminMutation('memulihkan santri dari arsip');
  const safeYear = sanitizeFirestoreDocId(yearKey, yearKey, 32);

  let archiveDoc: StudentArchiveDoc | null = null;
  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    archiveDoc = localMap[safeYear] || null;
  } else {
    const db = getFirebaseDb();
    const snap = await getDoc(doc(db, 'student_archives', safeYear));
    if (snap.exists()) {
      const data = snap.data() as Partial<StudentArchiveDoc>;
      archiveDoc = buildSanitizedStudentArchiveDoc(
        data.year || safeYear,
        Array.isArray(data.items) ? data.items : [],
        data.drive_archive_url,
        data.updated_at
      );
    }
  }

  if (!archiveDoc) {
    throw new Error(`Dokumen arsip santri "${safeYear}" tidak ditemukan.`);
  }

  const targetStudent = archiveDoc.items.find((s) => s.id === studentId);
  if (!targetStudent) {
    throw new Error('Data santri yang akan dipulihkan tidak ditemukan di arsip.');
  }

  const remainingArchiveItems = archiveDoc.items.filter(
    (s) => s.id !== studentId
  );
  const updatedArchiveDoc = buildSanitizedStudentArchiveDoc(
    safeYear,
    remainingArchiveItems,
    archiveDoc.drive_archive_url
  );

  // Pulihkan status menjadi aktif sambil mempertahankan student.id & riwayat_periode
  const {
    tanggal_nonaktif: _removedDate,
    alasan_nonaktif: _removedReason,
    ...restStudent
  } = targetStudent;
  const restoredStudent = normalizeStudent(
    {
      ...restStudent,
      status: 'aktif',
      status_aktif: true,
    },
    currentBundle.students.length
  );

  const existsInActive = currentBundle.students.some(
    (s) => s.id === restoredStudent.id
  );
  const nextStudents = existsInActive
    ? currentBundle.students.map((s) =>
        s.id === restoredStudent.id ? restoredStudent : s
      )
    : [...currentBundle.students, restoredStudent];

  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    localMap[safeYear] = updatedArchiveDoc;
    saveLocalStudentArchivesMap(localMap);
    writeStudentArchivesCache(
      Object.values(localMap).sort((a, b) => b.year.localeCompare(a.year))
    );

    const nextBundle: MasterDataBundle = {
      ...currentBundle,
      students: nextStudents,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(nextBundle);
    return nextBundle;
  }

  const db = getFirebaseDb();
  await Promise.all([
    setDoc(doc(db, 'student_archives', safeYear), updatedArchiveDoc),
    setDoc(doc(db, 'master_bundles', 'students'), {
      items: nextStudents.map((s) =>
        stripUndefinedDeep(s as unknown as Record<string, unknown>)
      ),
    }),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  // Sinkronkan cache arsip & cache master
  const cachedArchives = readStudentArchivesCache();
  if (cachedArchives) {
    writeStudentArchivesCache(
      [
        updatedArchiveDoc,
        ...cachedArchives.items.filter((d) => d.year !== safeYear),
      ].sort((a, b) => b.year.localeCompare(a.year))
    );
  }

  const nextBundle: MasterDataBundle = {
    ...currentBundle,
    students: nextStudents,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(nextBundle);
  return nextBundle;
}

/**
 * Menghapus permanen 1 santri dari dokumen `student_archives/{yearKey}`
 * (khusus pembersihan data uji coba atau duplikat; file Google Drive tidak ikut dihapus).
 * Jika setelah penghapusan daftar `items` menjadi kosong, dokumen tahun tersebut ikut dihapus.
 */
export async function deleteArchivedStudentPermanently(
  yearKey: string,
  studentId: string
): Promise<void> {
  assertOnlineForAdminMutation('menghapus permanen data arsip santri');
  const safeYear = sanitizeFirestoreDocId(yearKey, yearKey, 32);

  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    const existingDoc = localMap[safeYear];
    if (!existingDoc) return;

    const remainingItems = (existingDoc.items || []).filter(
      (s) => s.id !== studentId
    );
    if (remainingItems.length === 0) {
      delete localMap[safeYear];
    } else {
      localMap[safeYear] = buildSanitizedStudentArchiveDoc(
        safeYear,
        remainingItems,
        existingDoc.drive_archive_url
      );
    }
    saveLocalStudentArchivesMap(localMap);
    writeStudentArchivesCache(
      Object.values(localMap).sort((a, b) => b.year.localeCompare(a.year))
    );
    return;
  }

  const db = getFirebaseDb();
  const docRef = doc(db, 'student_archives', safeYear);
  const snap = await getDoc(docRef);
  if (!snap.exists()) {
    const cached = readStudentArchivesCache();
    if (cached) {
      writeStudentArchivesCache(
        cached.items.filter((d) => d.year !== safeYear)
      );
    }
    return;
  }

  const data = snap.data() as Partial<StudentArchiveDoc>;
  const existingItems = Array.isArray(data.items) ? data.items : [];
  const remainingItems = existingItems.filter((s) => s.id !== studentId);

  if (remainingItems.length === 0) {
    await deleteDoc(docRef);
    const cached = readStudentArchivesCache();
    if (cached) {
      writeStudentArchivesCache(
        cached.items.filter((d) => d.year !== safeYear)
      );
    }
    return;
  }

  const updatedDoc = buildSanitizedStudentArchiveDoc(
    safeYear,
    remainingItems,
    typeof data.drive_archive_url === 'string'
      ? data.drive_archive_url
      : undefined
  );
  await setDoc(docRef, updatedDoc);

  const cached = readStudentArchivesCache();
  if (cached) {
    writeStudentArchivesCache(
      [
        updatedDoc,
        ...cached.items.filter((d) => d.year !== safeYear),
      ].sort((a, b) => b.year.localeCompare(a.year))
    );
  }
}

/**
 * Menghapus permanen seluruh dokumen arsip santri untuk satu tahun (`student_archives/{yearKey}`)
 * untuk membersihkan data uji coba satu tahun sekaligus.
 */
export async function deleteStudentArchiveYear(
  yearKey: string
): Promise<void> {
  assertOnlineForAdminMutation('menghapus dokumen arsip santri satu tahun');
  const safeYear = sanitizeFirestoreDocId(yearKey, yearKey, 32);

  if (!isOnlineMode()) {
    const localMap = getLocalStudentArchivesMap();
    delete localMap[safeYear];
    saveLocalStudentArchivesMap(localMap);
    writeStudentArchivesCache(
      Object.values(localMap).sort((a, b) => b.year.localeCompare(a.year))
    );
    return;
  }

  const db = getFirebaseDb();
  await deleteDoc(doc(db, 'student_archives', safeYear));

  const cached = readStudentArchivesCache();
  if (cached) {
    writeStudentArchivesCache(cached.items.filter((d) => d.year !== safeYear));
  }
}

export interface PeriodPromotionDecision {
  outcome: PromotionOutcome;
  nextGroup?: string;
  reason?: string;
}

export interface ExecutePeriodCloseParams {
  currentBundle: MasterDataBundle;
  period: AcademicPeriod;
  targetCategoryId: string;
  summary: PeriodSummaryDoc;
  decisions: Record<string, PeriodPromotionDecision>;
  nextPeriod?: Omit<AcademicPeriod, 'id'> & { id?: string };
  archiveYearKey?: string;
  driveArchiveUrl?: string;
}

export interface ExecutePeriodCloseResult {
  bundle: MasterDataBundle;
  summary: PeriodSummaryDoc;
  archiveDoc: StudentArchiveDoc | null;
  updatedCount: number;
  archivedCount: number;
}

/**
 * Menjalankan transisi tutup buku akhir tahun ajaran untuk 1 program secara terisolasi:
 * 1. Simpan `period_summaries/{periodId}`
 * 2. Mutasi rombel / status santri sesuai keputusan kenaikan & simpan `riwayat_periode`
 * 3. Pindahkan santri `lulus_arsip` / `boyong` ke `student_archives/{yearKey}`
 * 4. Nonaktifkan periode lama & aktifkan periode baru KHUSUS untuk `period.program_id`
 * 5. Simpan `master_bundles/students` & `master_bundles/config` + naikkan `data_version`
 */
export async function executePeriodCloseTransition(
  params: ExecutePeriodCloseParams
): Promise<ExecutePeriodCloseResult> {
  assertOnlineForAdminMutation('menjalankan proses tutup buku periode');
  const {
    currentBundle,
    period,
    targetCategoryId,
    summary,
    decisions,
    nextPeriod,
    archiveYearKey,
    driveArchiveUrl,
  } = params;

  // 1. Simpan ringkasan tutup buku periode
  const savedSummary = await savePeriodSummary({
    ...summary,
    period_id: period.id,
    program_id: period.program_id,
    nama_periode: summary.nama_periode || period.nama,
    ...(driveArchiveUrl ? { drive_archive_url: driveArchiveUrl } : {}),
  });

  // 2. Proses keputusan kenaikan/kelulusan setiap santri
  const category = currentBundle.config.group_categories.find(
    (c) => c.id === targetCategoryId
  );
  const isMultiSelect = category?.mode_pilih === 'multi';
  const todayStr = getLocalDateString();

  const remainingActiveStudents: Student[] = [];
  const studentsToArchive: Student[] = [];
  let updatedCount = 0;

  for (let i = 0; i < currentBundle.students.length; i++) {
    const student = currentBundle.students[i];
    const decision = decisions[student.id];

    if (!decision) {
      remainingActiveStudents.push(student);
      continue;
    }

    updatedCount += 1;

    const currentGroupRaw = student.groups?.[targetCategoryId];
    const prevGroupFromStudent = Array.isArray(currentGroupRaw)
      ? currentGroupRaw.join(', ')
      : String(currentGroupRaw || '').trim();
    const prevGroupLabel =
      summary.students[student.id]?.grup_saat_itu ||
      prevGroupFromStudent ||
      '-';

    const nextHistory: NonNullable<Student['riwayat_periode']> = {
      ...(student.riwayat_periode || {}),
      [period.id]: {
        grup: prevGroupLabel,
        hasil: decision.outcome,
      },
    };

    const nextGroups: Record<string, string | string[]> = {
      ...(student.groups || {}),
    };

    if (
      decision.outcome === 'lulus_arsip' ||
      decision.outcome === 'boyong'
    ) {
      const archivedStudent = normalizeStudent(
        {
          ...student,
          groups: nextGroups,
          status: decision.outcome === 'boyong' ? 'boyong' : 'lulus',
          status_aktif: false,
          tanggal_nonaktif: student.tanggal_nonaktif || todayStr,
          alasan_nonaktif:
            decision.reason?.trim() ||
            (decision.outcome === 'boyong'
              ? `Boyong (${period.nama})`
              : `Lulus (${period.nama})`),
          riwayat_periode: nextHistory,
        },
        i
      );
      studentsToArchive.push(archivedStudent);
      continue;
    }

    if (decision.outcome === 'lulus_program') {
      // Kosongkan HANYA kategori milik program ini; santri tetap aktif di program lain
      nextGroups[targetCategoryId] = isMultiSelect ? [] : '';
    } else {
      // 'naik' atau 'tinggal_kelas'
      const resolvedNextGroup = String(
        decision.nextGroup !== undefined ? decision.nextGroup : prevGroupFromStudent
      ).trim();
      nextGroups[targetCategoryId] = isMultiSelect
        ? resolvedNextGroup
          ? resolvedNextGroup
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : []
        : resolvedNextGroup;
    }

    const updatedStudent = normalizeStudent(
      {
        ...student,
        groups: nextGroups,
        riwayat_periode: nextHistory,
      },
      i
    );
    remainingActiveStudents.push(updatedStudent);
  }

  // 3. Arsipkan santri lulus_arsip / boyong ke student_archives/{yearKey}
  let archiveDoc: StudentArchiveDoc | null = null;
  if (studentsToArchive.length > 0) {
    const resolvedYearKey = sanitizeFirestoreDocId(
      archiveYearKey ||
        period.tanggal_selesai?.slice(0, 4) ||
        period.nama ||
        todayStr.slice(0, 4),
      todayStr.slice(0, 4),
      32
    );
    archiveDoc = await appendStudentsToArchive(
      resolvedYearKey,
      studentsToArchive,
      driveArchiveUrl
    );
  }

  // 4. Perbarui academic_periods HANYA untuk program ini (program lain tidak disentuh)
  let nextPeriods: AcademicPeriod[] = currentBundle.config.academic_periods.map(
    (p) => {
      if (p.program_id !== period.program_id) return p;
      if (p.id === period.id) {
        return { ...p, is_active: false };
      }
      if (nextPeriod) {
        return { ...p, is_active: false };
      }
      return p;
    }
  );

  if (nextPeriod) {
    const nextPeriodId = sanitizeFirestoreDocId(
      nextPeriod.id || generateId(`per-${period.program_id}`),
      generateId('per'),
      64
    );
    const createdPeriod: AcademicPeriod = {
      id: nextPeriodId,
      program_id: period.program_id,
      nama: nextPeriod.nama.trim(),
      sistem_kalender: nextPeriod.sistem_kalender,
      tanggal_mulai: nextPeriod.tanggal_mulai,
      tanggal_selesai: nextPeriod.tanggal_selesai,
      is_active: true,
    };

    const existsIdx = nextPeriods.findIndex((p) => p.id === nextPeriodId);
    if (existsIdx >= 0) {
      nextPeriods = nextPeriods.map((p, idx) =>
        idx === existsIdx ? createdPeriod : p
      );
    } else {
      nextPeriods = [...nextPeriods, createdPeriod];
    }
  }

  const normalizedConfig = normalizeMasterConfig(
    {
      ...currentBundle.config,
      academic_periods: nextPeriods,
      updated_at: getLocalDateTimeString(),
    },
    remainingActiveStudents,
    currentBundle.activities
  );

  // 5. Simpan bundel students & config + naikkan data_version
  if (!isOnlineMode()) {
    const nextBundle: MasterDataBundle = {
      ...currentBundle,
      students: remainingActiveStudents,
      config: normalizedConfig,
      dataVersion: currentBundle.dataVersion + 1,
      lastSyncedAt: getLocalDateTimeString(),
    };
    saveMasterCache(nextBundle);
    return {
      bundle: nextBundle,
      summary: savedSummary,
      archiveDoc,
      updatedCount,
      archivedCount: studentsToArchive.length,
    };
  }

  const db = getFirebaseDb();
  await Promise.all([
    setDoc(doc(db, 'master_bundles', 'students'), {
      items: remainingActiveStudents.map((s) =>
        stripUndefinedDeep(s as unknown as Record<string, unknown>)
      ),
    }),
    setDoc(
      doc(db, 'master_bundles', 'config'),
      stripUndefinedDeep(normalizedConfig as unknown as Record<string, unknown>)
    ),
  ]);
  const nextVersion = await bumpRemoteDataVersion();

  const nextBundle: MasterDataBundle = {
    ...currentBundle,
    students: remainingActiveStudents,
    config: normalizedConfig,
    dataVersion: nextVersion,
    lastSyncedAt: getLocalDateTimeString(),
  };
  saveMasterCache(nextBundle);

  return {
    bundle: nextBundle,
    summary: savedSummary,
    archiveDoc,
    updatedCount,
    archivedCount: studentsToArchive.length,
  };
}

export interface PurgeOldLogsResult {
  deletedCount: number;
  batches: number;
}

/**
 * Menghapus log harian mentah `attendance_logs` pada rentang tanggal & program tertentu
 * dalam potongan `writeBatch` (maks 400 dokumen per batch) untuk menghemat ruang Firestore.
 * Ringkasan `period_summaries` dan arsip tidak pernah ikut terhapus.
 */
export async function purgeOldAttendanceLogsForPeriod(
  startDate: string,
  endDate: string,
  programId: string,
  options?: {
    activities?: Activity[];
    schedules?: Schedule[];
  }
): Promise<PurgeOldLogsResult> {
  assertOnlineForAdminMutation('membersihkan log absensi periode lama');
  const cleanStart = String(startDate || '').trim();
  const cleanEnd = String(endDate || '').trim();
  const cleanProgram = String(programId || '').trim();

  if (!cleanStart || !cleanEnd || !cleanProgram) {
    throw new Error(
      'Rentang tanggal mulai, tanggal selesai, dan ID program wajib diisi untuk pembersihan log.'
    );
  }

  const activityMap = new Map(
    (options?.activities || []).map((a) => [a.id, a])
  );
  const scheduleMap = new Map(
    (options?.schedules || []).map((s) => [s.id, s])
  );

  const matchesProgram = (log: Partial<AttendanceLog>): boolean => {
    if (log.program_id) {
      return log.program_id === cleanProgram;
    }
    const sch = log.schedule_id ? scheduleMap.get(log.schedule_id) : undefined;
    if (sch?.program_id) {
      return sch.program_id === cleanProgram;
    }
    const act = log.activity_id ? activityMap.get(log.activity_id) : undefined;
    if (act) {
      return inferActivityProgramId(act) === cleanProgram;
    }
    return false;
  };

  if (!isOnlineMode()) {
    const allLocal = getLocalLogs();
    const remaining: AttendanceLog[] = [];
    let deletedCount = 0;
    for (const log of allLocal) {
      if (
        log.tanggal >= cleanStart &&
        log.tanggal <= cleanEnd &&
        matchesProgram(log)
      ) {
        deletedCount += 1;
      } else {
        remaining.push(log);
      }
    }
    if (deletedCount > 0) {
      saveLocalLogs(remaining);
    }
    return {
      deletedCount,
      batches: deletedCount > 0 ? 1 : 0,
    };
  }

  const db = getFirebaseDb();
  const logsQuery = query(
    collection(db, 'attendance_logs'),
    where('tanggal', '>=', cleanStart),
    where('tanggal', '<=', cleanEnd)
  );
  const snap = await getDocs(logsQuery);

  const refsToDelete = snap.docs
    .filter((d) => matchesProgram(d.data() as Partial<AttendanceLog>))
    .map((d) => d.ref);

  if (refsToDelete.length === 0) {
    return { deletedCount: 0, batches: 0 };
  }

  const CHUNK_SIZE = 400;
  let batches = 0;

  for (let i = 0; i < refsToDelete.length; i += CHUNK_SIZE) {
    const chunk = refsToDelete.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const ref of chunk) {
      batch.delete(ref);
    }
    await batch.commit();
    batches += 1;
  }

  // Bersihkan cache harian lokal agar data terhapus tidak tersisa di cache
  try {
    localStorage.removeItem(LS_KEYS.ADMIN_DAILY_CACHE);
    localStorage.removeItem(LS_KEYS.GURU_ATTENDANCE_CACHE);
    localStorage.removeItem(LS_KEYS.STUDENT_ABSENCE_CACHE);
  } catch {
    // ignore storage errors
  }

  return {
    deletedCount: refsToDelete.length,
    batches,
  };
}

export interface PurgeMonthLogsResult extends PurgeOldLogsResult {
  monthKey: string;
  startDate: string;
  endDate: string;
}

/**
 * Menghapus log harian mentah `attendance_logs` hanya untuk SATU bulan (`YYYY-MM`)
 * pada program tertentu dalam potongan `writeBatch` (maks 400 dokumen per batch).
 * Aman terhadap kuota harian Firebase Spark Plan (50.000 read / 20.000 delete).
 */
export async function purgeOldAttendanceLogsForMonth(
  monthKey: string,
  programId: string,
  options?: {
    activities?: Activity[];
    schedules?: Schedule[];
    clampStartDate?: string;
    clampEndDate?: string;
  }
): Promise<PurgeMonthLogsResult> {
  const cleanMonth = String(monthKey || '').trim();
  if (!/^[0-9]{4}-[0-9]{2}$/.test(cleanMonth)) {
    throw new Error('Format bulan pembersihan log tidak valid (harus YYYY-MM).');
  }
  const monthStart = `${cleanMonth}-01`;
  const monthEnd = getMonthEndDate(cleanMonth);
  const startDate =
    options?.clampStartDate && options.clampStartDate > monthStart
      ? options.clampStartDate
      : monthStart;
  const endDate =
    options?.clampEndDate && options.clampEndDate < monthEnd
      ? options.clampEndDate
      : monthEnd;

  if (startDate > endDate) {
    return {
      monthKey: cleanMonth,
      startDate,
      endDate,
      deletedCount: 0,
      batches: 0,
    };
  }

  const result = await purgeOldAttendanceLogsForPeriod(
    startDate,
    endDate,
    programId,
    {
      activities: options?.activities,
      schedules: options?.schedules,
    }
  );
  return {
    monthKey: cleanMonth,
    startDate,
    endDate,
    ...result,
  };
}



