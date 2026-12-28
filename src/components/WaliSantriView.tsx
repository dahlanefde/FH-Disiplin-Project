import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Calendar,
  CalendarOff,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  GraduationCap,
  Info,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { fetchWaliYesterdayData } from '../services/dataService';
import type {
  AbsenceCode,
  AbsenceValue,
  Activity,
  AttendanceLog,
  MasterConfigBundle,
  Schedule,
  ScheduleOverride,
  Student,
  UserProfile,
} from '../types';
import {
  calculateStudentCombinedDiscipline,
  calculateStudentDisciplineStats,
  calculateStudentDisciplineTrend,
  calculateStudentPillarDiscipline,
  computeScoreFromWeights,
  deriveDefaultPinWali,
  DISCIPLINE_CATEGORY_NOTE,
  DISCIPLINE_WEIGHT_NOTE,
  findOverrideForSchedule,
  formatAbsenceBadgeLabel,
  getDisciplinePercentageColorClass,
  getEffectiveScheduleStartTime,
  getProgramScoreColorClass,
  getStudentsForSchedule,
  getUserName,
  isScheduleUsableOnDate,
} from '../utils/attendanceUtils';
import { DisciplineTrendCard } from './DisciplineTrendCard';
import { StudentPeriodHistorySection } from './StudentPeriodHistorySection';
import {
  formatIndonesianDate,
  formatIndonesianMonth,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalMonthFolder,
  getYesterdayDateString,
  isScheduleActiveOnDate,
  parseLocalDate,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  createDefaultMasterConfig,
  extractAbsenceCode,
  getActivityDefaultWeight,
  getActivityTeacherLabel,
  getEffectiveScheduleWeight,
  getStudentGroupValue,
  inferActivityProgramId,
  parseAbsenceEntry,
} from '../utils/masterConfigUtils';
import {
  clearSavedWaliSession,
  getSavedWaliSession,
  removeSavedWaliChild,
  setActiveSavedWaliChild,
  upsertSavedWaliChild,
  type SavedWaliSession,
} from '../utils/waliSessionStorage';

interface WaliSantriViewProps {
  mode?: 'account' | 'link';
  initialNis?: string;
  initialPin?: string;
  initialPeriod?: 'semua' | 'hari' | 'rentang' | '';
  initialFrom?: string;
  initialTo?: string;
  currentUser?: UserProfile | null;
  config?: MasterConfigBundle;
  students: Student[];
  activities: Activity[];
  schedules: Schedule[];
  users: UserProfile[];
  overrides: ScheduleOverride[];
  onExitLinkMode?: () => void;
  onCalendarDayChange?: (nextToday: string) => void;
  onNotify?: (message: string) => void;
}

type PeriodMode = 'bulan_ini' | 'hari' | 'rentang' | 'semua';

function isValidIsoDateString(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return getLocalDateString(parseLocalDate(value)) === value;
}

function isStudentPinMatch(
  candidate: Student,
  cleanPin: string,
  allowOldNisDefaultPin: boolean
): boolean {
  const explicitPin = (candidate.pin_wali || '').trim();
  if (explicitPin) {
    return cleanPin === explicitPin;
  }
  if (cleanPin === deriveDefaultPinWali(candidate.nis)) {
    return true;
  }
  if (
    allowOldNisDefaultPin &&
    candidate.nis_lama &&
    cleanPin === deriveDefaultPinWali(candidate.nis_lama)
  ) {
    return true;
  }
  return false;
}

function findVerifiedStudentByCredentials(
  students: Student[],
  rawNis: string,
  rawPin: string
): { student: Student; matchedViaOldNis: boolean } | null {
  const cleanNis = rawNis.trim().toLowerCase();
  const cleanPin = rawPin.trim();
  if (!cleanNis || !cleanPin) return null;

  const activeStudents = students.filter((s) => s.status_aktif !== false);
  const directMatch = activeStudents.find(
    (s) => (s.nis || '').trim().toLowerCase() === cleanNis
  );
  if (directMatch) {
    return isStudentPinMatch(directMatch, cleanPin, false)
      ? { student: directMatch, matchedViaOldNis: false }
      : null;
  }

  const oldNisMatch = activeStudents.find(
    (s) => (s.nis_lama || '').trim().toLowerCase() === cleanNis
  );
  if (oldNisMatch && isStudentPinMatch(oldNisMatch, cleanPin, true)) {
    return { student: oldNisMatch, matchedViaOldNis: true };
  }
  return null;
}

export const WaliSantriView: React.FC<WaliSantriViewProps> = ({
  mode = 'account',
  initialNis = '',
  initialPin = '',
  initialPeriod = '',
  initialFrom = '',
  initialTo = '',
  currentUser,
  config,
  students,
  activities,
  schedules,
  users,
  overrides,
  onExitLinkMode,
  onCalendarDayChange,
  onNotify,
}) => {
  const resolvedConfig = useMemo(
    () => config || createDefaultMasterConfig(students, activities),
    [config, students, activities]
  );
  const programMap = useMemo(
    () => new Map((resolvedConfig.programs || []).map((p) => [p.id, p])),
    [resolvedConfig.programs]
  );
  const subjectMap = useMemo(
    () => new Map((resolvedConfig.subjects || []).map((s) => [s.id, s])),
    [resolvedConfig.subjects]
  );
  const scheduleMap = useMemo(
    () => new Map(schedules.map((s) => [s.id, s])),
    [schedules]
  );

  const [nisTransitionNotice, setNisTransitionNotice] = useState<{
    oldNis: string;
    newNis: string;
    studentName: string;
  } | null>(null);
  const [expandedProgramSubjects, setExpandedProgramSubjects] = useState<
    Record<string, boolean>
  >({});

  const isLinkMode = mode === 'link';
  const [today, setToday] = useState<string>(() => getLocalDateString());
  const yesterday = useMemo(() => getYesterdayDateString(today), [today]);
  // Anchor month to yesterday so day 1 of a new month stays safely bounded (monthStart <= yesterday)
  const activeMonth = useMemo(() => getLocalMonthFolder(yesterday), [yesterday]);
  const monthStart = `${activeMonth}-01`;
  const prevTodayRef = useRef<string>(today);
  const prevYesterdayRef = useRef<string>(yesterday);

  // Auto-update local calendar date after 00.00 WIB when tab returns to foreground or stays open overnight (0 polling reads)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const syncLocalDate = () => {
      if (document.visibilityState === 'hidden') return;
      const currentLocalDate = getLocalDateString();
      setToday((prev) => (prev === currentLocalDate ? prev : currentLocalDate));
    };
    const intervalId = window.setInterval(syncLocalDate, 60_000);
    document.addEventListener('visibilitychange', syncLocalDate);
    window.addEventListener('focus', syncLocalDate);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', syncLocalDate);
      window.removeEventListener('focus', syncLocalDate);
    };
  }, []);

  // Notify parent App when calendar day rolls over so master data/overrides also stay fresh automatically
  useEffect(() => {
    if (prevTodayRef.current !== today) {
      prevTodayRef.current = today;
      onCalendarDayChange?.(today);
    }
  }, [today, onCalendarDayChange]);

  // Track if parent manually searched a different NIS (clears initial link's period params)
  const [clearedInitialLinkPeriod, setClearedInitialLinkPeriod] = useState(false);
  const userChangedPeriodRef = useRef(false);

  useEffect(() => {
    setClearedInitialLinkPeriod((prev) => (prev ? false : prev));
    userChangedPeriodRef.current = false;
  }, [initialNis, initialPeriod, initialFrom, initialTo]);

  // Resolve optional pre-selected period from shared admin link (evaluated dynamically at open-time against yesterday)
  const parsedInitialLinkPeriod = useMemo<{
    mode: PeriodMode;
    selectedDay: string | null;
    rangeStart: string | null;
    rangeEnd: string | null;
    minDateFloor: string | null;
    adjustmentNote: string | null;
  } | null>(() => {
    if (!isLinkMode || clearedInitialLinkPeriod) return null;

    if (initialPeriod === 'semua') {
      return {
        mode: 'semua',
        selectedDay: null,
        rangeStart: null,
        rangeEnd: null,
        minDateFloor: null,
        adjustmentNote: null,
      };
    }

    if (initialPeriod === 'hari' && isValidIsoDateString(initialFrom)) {
      if (initialFrom > yesterday) {
        const isFutureBeyondToday = initialFrom > today;
        return {
          mode: 'hari',
          selectedDay: yesterday,
          rangeStart: null,
          rangeEnd: null,
          minDateFloor: yesterday,
          adjustmentNote: isFutureBeyondToday
            ? `Data tanggal ${formatShortIndonesianDate(
                initialFrom
              )} melebihi batas data kemarin di Portal Wali, sehingga ditampilkan data terakhir s/d kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`
            : `Data tanggal ${formatShortIndonesianDate(
                initialFrom
              )} belum tersedia di Portal Wali (baru tampil pukul 00.00 WIB esok hari), sehingga ditampilkan data terakhir s/d kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`,
        };
      }
      return {
        mode: 'hari',
        selectedDay: initialFrom,
        rangeStart: null,
        rangeEnd: null,
        minDateFloor: initialFrom,
        adjustmentNote: null,
      };
    }

    if (isValidIsoDateString(initialFrom) && isValidIsoDateString(initialTo)) {
      const rawStart = initialFrom <= initialTo ? initialFrom : initialTo;
      const rawEnd = initialFrom <= initialTo ? initialTo : initialFrom;

      if (rawStart > yesterday) {
        const rawLabel =
          rawStart === rawEnd
            ? formatShortIndonesianDate(rawStart)
            : `${formatShortIndonesianDate(rawStart)} – ${formatShortIndonesianDate(
                rawEnd
              )}`;
        const isFutureBeyondToday = rawEnd > today;
        return {
          mode: 'rentang',
          selectedDay: null,
          rangeStart: yesterday,
          rangeEnd: yesterday,
          minDateFloor: yesterday,
          adjustmentNote: isFutureBeyondToday
            ? `Periode tautan (${rawLabel}) melebihi batas data maksimal kemarin di Portal Wali, sehingga otomatis disesuaikan ke kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`
            : `Periode tautan (${rawLabel}) mencakup hari ini yang belum tersedia di Portal Wali, sehingga otomatis disesuaikan ke kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`,
        };
      }

      if (rawEnd > yesterday) {
        const isFutureBeyondToday = rawEnd > today;
        return {
          mode: 'rentang',
          selectedDay: null,
          rangeStart: rawStart,
          rangeEnd: yesterday,
          minDateFloor: rawStart,
          adjustmentNote: isFutureBeyondToday
            ? `Periode tautan (${formatShortIndonesianDate(
                rawStart
              )} – ${formatShortIndonesianDate(
                rawEnd
              )}) melebihi batas data kemarin, sehingga otomatis disesuaikan hingga kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`
            : `Periode tautan (${formatShortIndonesianDate(
                rawStart
              )} – ${formatShortIndonesianDate(
                rawEnd
              )}) mencakup hari ini, sehingga otomatis disesuaikan hingga kemarin (${formatShortIndonesianDate(
                yesterday
              )}).`,
        };
      }

      return {
        mode: 'rentang',
        selectedDay: null,
        rangeStart: rawStart,
        rangeEnd: rawEnd,
        minDateFloor: rawStart,
        adjustmentNote: null,
      };
    }

    return null;
  }, [
    isLinkMode,
    clearedInitialLinkPeriod,
    initialPeriod,
    initialFrom,
    initialTo,
    today,
    yesterday,
  ]);

  // Link mode state: persistent multi-child device session + NIS/PIN verification
  const [savedSession, setSavedSession] = useState<SavedWaliSession | null>(
    () => (isLinkMode ? getSavedWaliSession() : null)
  );
  const [nisInput, setNisInput] = useState(() => {
    const clean = initialNis.trim();
    if (clean) return clean;
    if (isLinkMode) {
      const stored = getSavedWaliSession();
      return stored?.activeNis || '';
    }
    return '';
  });
  const [pinInput, setPinInput] = useState(() => {
    const clean = initialPin.trim();
    if (clean) return clean;
    if (isLinkMode) {
      const stored = getSavedWaliSession();
      const activeEntry = stored?.children.find(
        (c) => c.nis.toLowerCase() === (stored.activeNis || '').toLowerCase()
      );
      return activeEntry?.pin || '';
    }
    return '';
  });
  const [showPin, setShowPin] = useState(false);
  const [submittedCredentials, setSubmittedCredentials] = useState<{
    nis: string;
    pin: string;
  }>(() => {
    const cleanNis = initialNis.trim();
    const cleanPin = initialPin.trim();
    if (cleanNis || cleanPin) {
      return { nis: cleanNis, pin: cleanPin };
    }
    if (isLinkMode) {
      const stored = getSavedWaliSession();
      const activeEntry = stored?.children.find(
        (c) => c.nis.toLowerCase() === (stored.activeNis || '').toLowerCase()
      );
      if (activeEntry) {
        return { nis: activeEntry.nis, pin: activeEntry.pin };
      }
    }
    return { nis: '', pin: '' };
  });

  // Multi-child management UI state
  const [addChildOpen, setAddChildOpen] = useState(false);
  const [addNisInput, setAddNisInput] = useState('');
  const [addPinInput, setAddPinInput] = useState('');
  const [showAddPin, setShowAddPin] = useState(false);
  const [addChildError, setAddChildError] = useState<string | null>(null);
  const [invalidSessionNotice, setInvalidSessionNotice] = useState<
    string | null
  >(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [removeChildTarget, setRemoveChildTarget] = useState<Student | null>(
    null
  );

  useEffect(() => {
    const cleanNis = initialNis.trim();
    const cleanPin = initialPin.trim();
    if (cleanNis || cleanPin) {
      setNisInput((prev) => (prev === cleanNis ? prev : cleanNis));
      setPinInput((prev) => (prev === cleanPin ? prev : cleanPin));
      setSubmittedCredentials((prev) =>
        prev.nis === cleanNis && prev.pin === cleanPin
          ? prev
          : { nis: cleanNis, pin: cleanPin }
      );
      setInvalidSessionNotice((prev) => (prev === null ? prev : null));
    }
  }, [initialNis, initialPin]);

  useEffect(() => {
    if (!logoutConfirmOpen && !removeChildTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLogoutConfirmOpen(false);
        setRemoveChildTarget(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [logoutConfirmOpen, removeChildTarget]);

  // Scope strictly to children linked to this Wali Santri account (account mode)
  const linkedChildren = useMemo(() => {
    if (isLinkMode || !currentUser) return [];
    const idSet = new Set(currentUser.child_student_ids || []);
    const targetNis = (currentUser.child_nis || '').trim().toLowerCase();

    return students.filter((s) => {
      if (s.status_aktif === false) return false;
      if (idSet.has(s.id)) return true;
      if (targetNis && (s.nis || '').trim().toLowerCase() === targetNis) {
        return true;
      }
      return false;
    });
  }, [isLinkMode, students, currentUser]);

  const linkValidation = useMemo((): {
    matchedChild: Student | null;
    matchedViaOldNis: boolean;
    errorTitle: string | null;
    errorDetail: string | null;
  } => {
    if (!isLinkMode) {
      return {
        matchedChild: null,
        matchedViaOldNis: false,
        errorTitle: null,
        errorDetail: null,
      };
    }
    const cleanNis = submittedCredentials.nis.trim().toLowerCase();
    const cleanPin = submittedCredentials.pin.trim();

    if (!cleanNis && !cleanPin) {
      return {
        matchedChild: null,
        matchedViaOldNis: false,
        errorTitle: null,
        errorDetail: null,
      };
    }

    if (!cleanNis || !cleanPin) {
      return {
        matchedChild: null,
        matchedViaOldNis: false,
        errorTitle: 'NIS dan PIN Wali Wajib Diisi',
        errorDetail:
          'Masukkan Nomor Induk Santri (NIS) dan PIN Wali 4 digit secara lengkap untuk membuka laporan kehadiran anak Anda.',
      };
    }

    const activeStudents = students.filter((s) => s.status_aktif !== false);
    const directCandidate = activeStudents.find(
      (s) => (s.nis || '').trim().toLowerCase() === cleanNis
    );
    const oldCandidate = !directCandidate
      ? activeStudents.find(
          (s) => (s.nis_lama || '').trim().toLowerCase() === cleanNis
        )
      : undefined;
    const candidate = directCandidate || oldCandidate;
    const matchedViaOldNis = Boolean(!directCandidate && oldCandidate);

    if (!candidate) {
      return {
        matchedChild: null,
        matchedViaOldNis: false,
        errorTitle: 'Kombinasi NIS dan PIN Wali Tidak Cocok',
        errorDetail:
          'Periksa kembali NIS santri aktif dan PIN Wali 4 digit yang Anda masukkan, atau hubungi pengurus pesantren.',
      };
    }

    if (!isStudentPinMatch(candidate, cleanPin, matchedViaOldNis)) {
      return {
        matchedChild: null,
        matchedViaOldNis: false,
        errorTitle: 'Kombinasi NIS dan PIN Wali Tidak Cocok',
        errorDetail:
          'PIN Wali 4 digit tidak sesuai dengan NIS tersebut. Silakan periksa kembali PIN Anda atau hubungi pengurus pesantren.',
      };
    }

    return {
      matchedChild: candidate,
      matchedViaOldNis,
      errorTitle: null,
      errorDetail: null,
    };
  }, [isLinkMode, submittedCredentials, students]);

  const linkMatchedChild = linkValidation.matchedChild;

  // Resolve valid saved children against live master students list (also transparently migrates old NIS)
  const savedChildrenEntries = useMemo(() => {
    if (!isLinkMode || !savedSession || students.length === 0) return [];
    const list: Array<{ nis: string; pin: string; student: Student }> = [];
    const seenIds = new Set<string>();
    for (const item of savedSession.children) {
      const verified = findVerifiedStudentByCredentials(
        students,
        item.nis,
        item.pin
      );
      if (verified && !seenIds.has(verified.student.id)) {
        seenIds.add(verified.student.id);
        list.push({
          nis: verified.student.nis,
          pin: item.pin,
          student: verified.student,
        });
      }
    }
    return list;
  }, [isLinkMode, savedSession, students]);

  const linkMatchedChildId = linkMatchedChild?.id || '';
  const linkMatchedChildNis = linkMatchedChild?.nis || '';
  const linkMatchedChildOldNis = linkMatchedChild?.nis_lama || '';
  const linkMatchedChildName = linkMatchedChild?.nama || '';
  const linkMatchedChildPin = linkMatchedChild?.pin_wali || '';

  // Auto-save verified child to device storage (using NEW NIS if matched via nis_lama) and clean sensitive PIN query params
  useEffect(() => {
    if (!isLinkMode || !linkMatchedChildId) return;
    const cleanPin = submittedCredentials.pin.trim();
    if (!cleanPin) return;

    if (linkValidation.matchedViaOldNis && linkMatchedChildOldNis) {
      setNisTransitionNotice((prev) =>
        prev &&
        prev.oldNis === linkMatchedChildOldNis &&
        prev.newNis === linkMatchedChildNis &&
        prev.studentName === linkMatchedChildName
          ? prev
          : {
              oldNis: linkMatchedChildOldNis,
              newNis: linkMatchedChildNis,
              studentName: linkMatchedChildName,
            }
      );
      // Replace any saved entry under old NIS with the new NIS
      if (
        savedSession?.children.some(
          (c) => c.nis.toLowerCase() === linkMatchedChildOldNis.toLowerCase()
        )
      ) {
        removeSavedWaliChild(linkMatchedChildOldNis);
      }
    }

    const effectivePin =
      linkMatchedChildPin.trim() || deriveDefaultPinWali(linkMatchedChildNis);
    const pinToStore =
      linkValidation.matchedViaOldNis && !linkMatchedChildPin.trim()
        ? effectivePin
        : cleanPin;

    const alreadyActiveAndSynced =
      savedSession &&
      savedSession.activeNis.toLowerCase() ===
        linkMatchedChildNis.toLowerCase() &&
      savedSession.children.some(
        (c) =>
          c.nis.toLowerCase() === linkMatchedChildNis.toLowerCase() &&
          c.pin === pinToStore
      );

    if (!alreadyActiveAndSynced) {
      const updated = upsertSavedWaliChild(
        linkMatchedChildNis,
        pinToStore,
        true
      );
      setSavedSession(updated);
    }

    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (
        url.searchParams.has('pin') ||
        url.searchParams.has('nis') ||
        url.searchParams.has('wali')
      ) {
        url.searchParams.delete('wali');
        url.searchParams.delete('nis');
        url.searchParams.delete('pin');
        url.searchParams.delete('periode');
        url.searchParams.delete('from');
        url.searchParams.delete('to');
        window.history.replaceState({}, '', url.pathname + url.search);
      }
    }
  }, [
    isLinkMode,
    linkMatchedChildId,
    linkMatchedChildNis,
    linkMatchedChildOldNis,
    linkMatchedChildName,
    linkMatchedChildPin,
    linkValidation.matchedViaOldNis,
    submittedCredentials.pin,
    savedSession,
  ]);

  // Auto-prune saved children if Admin changed a student's PIN or deactivated the student
  useEffect(() => {
    if (!isLinkMode || !savedSession || students.length === 0) return;

    const invalidEntries = savedSession.children.filter(
      (item) => !findVerifiedStudentByCredentials(students, item.nis, item.pin)
    );
    if (invalidEntries.length === 0) return;

    let nextSession: SavedWaliSession | null = savedSession;
    for (const bad of invalidEntries) {
      nextSession = removeSavedWaliChild(bad.nis);
    }
    setSavedSession(nextSession);

    const invalidNisList = invalidEntries.map((e) => e.nis).join(', ');
    setInvalidSessionNotice(
      `PIN untuk NIS ${invalidNisList} telah berubah atau data santri sudah tidak aktif. Silakan masukkan PIN terbaru jika masih diperlukan.`
    );

    const activeWasInvalid = invalidEntries.some(
      (bad) =>
        bad.nis.toLowerCase() === submittedCredentials.nis.trim().toLowerCase()
    );
    if (activeWasInvalid) {
      if (nextSession && nextSession.children.length > 0) {
        const fallback =
          nextSession.children.find(
            (c) =>
              c.nis.toLowerCase() === nextSession!.activeNis.toLowerCase()
          ) || nextSession.children[0];
        setNisInput(fallback.nis);
        setPinInput(fallback.pin);
        setSubmittedCredentials({ nis: fallback.nis, pin: fallback.pin });
      } else {
        setNisInput(invalidEntries[0].nis);
        setPinInput('');
        setSubmittedCredentials({ nis: '', pin: '' });
      }
    }
  }, [isLinkMode, savedSession, students, submittedCredentials.nis]);

  const [selectedChildId, setSelectedChildId] = useState<string>(
    () => linkedChildren[0]?.id || ''
  );
  const [periodMode, setPeriodMode] = useState<PeriodMode>(
    () => parsedInitialLinkPeriod?.mode ?? 'bulan_ini'
  );
  const [selectedDay, setSelectedDay] = useState<string>(
    () => parsedInitialLinkPeriod?.selectedDay ?? yesterday
  );
  const [rangeStart, setRangeStart] = useState<string>(
    () => parsedInitialLinkPeriod?.rangeStart ?? monthStart
  );
  const [rangeEnd, setRangeEnd] = useState<string>(
    () => parsedInitialLinkPeriod?.rangeEnd ?? yesterday
  );
  const [linkAdjustmentNote, setLinkAdjustmentNote] = useState<string | null>(
    () => parsedInitialLinkPeriod?.adjustmentNote ?? null
  );

  useEffect(() => {
    if (!parsedInitialLinkPeriod || userChangedPeriodRef.current) return;
    setPeriodMode((prev) =>
      prev === parsedInitialLinkPeriod.mode
        ? prev
        : parsedInitialLinkPeriod.mode
    );
    if (parsedInitialLinkPeriod.selectedDay) {
      const nextDay = parsedInitialLinkPeriod.selectedDay;
      setSelectedDay((prev) => (prev === nextDay ? prev : nextDay));
    }
    if (parsedInitialLinkPeriod.rangeStart) {
      const nextStart = parsedInitialLinkPeriod.rangeStart;
      setRangeStart((prev) => (prev === nextStart ? prev : nextStart));
    }
    if (parsedInitialLinkPeriod.rangeEnd) {
      const nextEnd = parsedInitialLinkPeriod.rangeEnd;
      setRangeEnd((prev) => (prev === nextEnd ? prev : nextEnd));
    }
    setLinkAdjustmentNote((prev) =>
      prev === parsedInitialLinkPeriod.adjustmentNote
        ? prev
        : parsedInitialLinkPeriod.adjustmentNote
    );
  }, [parsedInitialLinkPeriod]);

  const [rawLogs, setRawLogs] = useState<AttendanceLog[]>([]);
  const [loadedStudentId, setLoadedStudentId] = useState<string | null>(null);
  const [childYesterdayLogs, setChildYesterdayLogs] = useState<
    Record<string, AttendanceLog>
  >({});
  const [yesterdayLogsLoaded, setYesterdayLogsLoaded] = useState(false);
  const [isYesterdayExpanded, setIsYesterdayExpanded] = useState(false);
  const [loadingYesterdaySessions, setLoadingYesterdaySessions] =
    useState(false);
  const [yesterdayErrorMsg, setYesterdayErrorMsg] = useState<string | null>(
    null
  );
  const [refreshingData, setRefreshingData] = useState(false);
  const [lastManualRefreshAt, setLastManualRefreshAt] = useState<number>(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const historyReqIdRef = useRef(0);
  const yesterdayReqIdRef = useRef(0);

  const linkedChildIdsSig = useMemo(
    () => linkedChildren.map((c) => c.id).join(','),
    [linkedChildren]
  );

  useEffect(() => {
    if (isLinkMode) return;
    if (linkedChildren.length === 0) {
      setSelectedChildId((prev) => (prev === '' ? prev : ''));
      return;
    }
    const stillValid = linkedChildren.some((c) => c.id === selectedChildId);
    if (!stillValid) {
      const nextId = linkedChildren[0].id;
      setSelectedChildId((prev) => (prev === nextId ? prev : nextId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLinkMode, linkedChildIdsSig, selectedChildId]);

  const activeChild = useMemo(
    () =>
      isLinkMode
        ? linkMatchedChild
        : linkedChildren.find((c) => c.id === selectedChildId) || null,
    [isLinkMode, linkMatchedChild, linkedChildren, selectedChildId]
  );

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const activeChildId = activeChild?.id || '';

  // Base schedule IDs eligible for fetching yesterday's sessions (NEVER depends on childYesterdayLogs)
  const childYesterdayScheduleIds = useMemo(() => {
    if (!activeChild) return [];
    const activeYesterday = schedules.filter((s) =>
      isScheduleActiveOnDate(s.hari, yesterday)
    );
    const ids: string[] = [];
    for (const sch of activeYesterday) {
      const act = activityMap.get(sch.activity_id);
      if (!act) continue;
      if (!isScheduleUsableOnDate(sch, act, undefined, yesterday)) continue;
      if (getStudentsForSchedule([activeChild], act, sch, yesterday).length > 0) {
        ids.push(sch.id);
      }
    }
    return ids.sort();
  }, [activeChild, schedules, activityMap, yesterday]);

  const childYesterdayScheduleIdsSig = useMemo(
    () => childYesterdayScheduleIds.join(','),
    [childYesterdayScheduleIds]
  );

  // Schedules active YESTERDAY belonging ONLY to activeChild (for display, preserving any logged archived schedule)
  const childYesterdayScheduleItems = useMemo(() => {
    if (!activeChild) return [];
    const activeYesterday = schedules.filter((s) =>
      isScheduleActiveOnDate(s.hari, yesterday)
    );
    const items: Array<{ schedule: Schedule; activity: Activity }> = [];
    for (const sch of activeYesterday) {
      const act = activityMap.get(sch.activity_id);
      if (!act) continue;
      if (!isScheduleUsableOnDate(sch, act, childYesterdayLogs[sch.id], yesterday)) continue;
      if (getStudentsForSchedule([activeChild], act, sch, yesterday).length > 0) {
        items.push({ schedule: sch, activity: act });
      }
    }
    return items.sort((a, b) =>
      getEffectiveScheduleStartTime(a.schedule, a.activity).localeCompare(
        getEffectiveScheduleStartTime(b.schedule, b.activity)
      )
    );
  }, [activeChild, schedules, activityMap, yesterday, childYesterdayLogs]);

  const formatCachedAtLabel = (cachedAt: string): string => {
    const [datePart, timePart] = cachedAt.split(' ');
    if (datePart && timePart) {
      return `${formatIndonesianDate(datePart)}, ${timePart} WIB`;
    }
    return cachedAt;
  };

  // Stage 1: Load absence history (I/S/A) once per calendar day (0 reads for yesterday sessions until ">" is tapped)
  const loadChildHistory = useCallback(
    async (studentId: string, scheduleIds: string[]) => {
      const reqId = ++historyReqIdRef.current;
      setLoadingLogs(true);
      setErrorMsg(null);
      setYesterdayErrorMsg(null);
      try {
        const res = await fetchWaliYesterdayData({
          studentId,
          viewDate: today,
          targetDate: yesterday,
          scheduleIds,
          forceRefresh: false,
          includeYesterdaySessions: false,
        });
        if (reqId !== historyReqIdRef.current) return;
        setChildYesterdayLogs(res.yesterdayLogs);
        setYesterdayLogsLoaded(res.yesterdayLogsLoaded);
        setRawLogs(res.absenceLogs);
        setLoadedStudentId(studentId);
        setLastUpdatedAt(formatCachedAtLabel(res.cachedAt));
      } catch (err) {
        if (reqId !== historyReqIdRef.current) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal mengambil riwayat kehadiran anak.'
        );
        setRawLogs([]);
        setChildYesterdayLogs({});
        setYesterdayLogsLoaded(false);
        setLoadedStudentId(studentId);
      } finally {
        if (reqId === historyReqIdRef.current) {
          setLoadingLogs(false);
        }
      }
    },
    [today, yesterday]
  );

  // Stage 2: Lazy-load yesterday's per-session logs ONLY when ">" is expanded (cached for the whole day)
  const loadYesterdaySessions = useCallback(
    async (studentId: string, scheduleIds: string[], forceRefresh = false) => {
      const reqId = ++yesterdayReqIdRef.current;
      setLoadingYesterdaySessions(true);
      setYesterdayErrorMsg(null);
      try {
        const res = await fetchWaliYesterdayData({
          studentId,
          viewDate: today,
          targetDate: yesterday,
          scheduleIds,
          forceRefresh,
          includeYesterdaySessions: true,
        });
        if (reqId !== yesterdayReqIdRef.current) return;
        setChildYesterdayLogs(res.yesterdayLogs);
        setYesterdayLogsLoaded(res.yesterdayLogsLoaded);
        setRawLogs(res.absenceLogs);
        setLoadedStudentId(studentId);
        setLastUpdatedAt(formatCachedAtLabel(res.cachedAt));
      } catch (err) {
        if (reqId !== yesterdayReqIdRef.current) return;
        setYesterdayErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal memuat rincian kegiatan kemarin.'
        );
      } finally {
        if (reqId === yesterdayReqIdRef.current) {
          setLoadingYesterdaySessions(false);
        }
      }
    },
    [today, yesterday]
  );

  useEffect(() => {
    historyReqIdRef.current += 1;
    yesterdayReqIdRef.current += 1;
    setIsYesterdayExpanded((prev) => (prev ? false : prev));
    setYesterdayErrorMsg((prev) => (prev === null ? prev : null));
    setRawLogs((prev) => (prev.length === 0 ? prev : []));
    setChildYesterdayLogs((prev) =>
      Object.keys(prev).length === 0 ? prev : {}
    );
    setYesterdayLogsLoaded((prev) => (prev ? false : prev));
    setLoadedStudentId((prev) => (prev === null ? prev : null));
    if (!activeChildId) {
      setLastUpdatedAt((prev) => (prev === null ? prev : null));
      setLoadingLogs((prev) => (prev ? false : prev));
      return;
    }
    const scheduleIds = childYesterdayScheduleIdsSig
      ? childYesterdayScheduleIdsSig.split(',')
      : [];
    loadChildHistory(activeChildId, scheduleIds);
  }, [activeChildId, childYesterdayScheduleIdsSig, loadChildHistory]);

  const handleToggleYesterday = () => {
    if (isYesterdayExpanded) {
      setIsYesterdayExpanded(false);
      return;
    }
    setIsYesterdayExpanded(true);
    if (activeChild && !yesterdayLogsLoaded && !loadingYesterdaySessions) {
      loadYesterdaySessions(activeChild.id, childYesterdayScheduleIds, false);
    }
  };

  // Adaptive manual refresh: only re-fetches yesterday's per-session logs if ">" is open or already loaded today
  const handleManualRefresh = async () => {
    if (!activeChild || refreshingData || loadingLogs || loadingYesterdaySessions) {
      return;
    }
    const now = Date.now();
    if (now - lastManualRefreshAt < 10_000) {
      onNotify?.('Data baru saja diperbarui. Tunggu beberapa detik sebelum menyegarkan lagi.');
      return;
    }
    const studentId = activeChild.id;
    const reqId = ++historyReqIdRef.current;
    setRefreshingData(true);
    setErrorMsg(null);
    setYesterdayErrorMsg(null);
    const shouldIncludeSessions = isYesterdayExpanded || yesterdayLogsLoaded;
    try {
      const res = await fetchWaliYesterdayData({
        studentId,
        viewDate: today,
        targetDate: yesterday,
        scheduleIds: childYesterdayScheduleIds,
        forceRefresh: true,
        includeYesterdaySessions: shouldIncludeSessions,
      });
      if (reqId !== historyReqIdRef.current) return;
      setChildYesterdayLogs(res.yesterdayLogs);
      setYesterdayLogsLoaded(res.yesterdayLogsLoaded);
      setRawLogs(res.absenceLogs);
      setLoadedStudentId(studentId);
      setLastUpdatedAt(formatCachedAtLabel(res.cachedAt));
      setLastManualRefreshAt(Date.now());
      onNotify?.('Data kehadiran berhasil diperbarui.');
    } catch (err) {
      if (reqId !== historyReqIdRef.current) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal menyegarkan data kehadiran.';
      setErrorMsg(msg);
    } finally {
      if (reqId === historyReqIdRef.current) {
        setRefreshingData(false);
      }
    }
  };

  // Yesterday's absences derived directly from Stage 1 absenceLogs (0 extra reads)
  const yesterdayAbsenceBySchedule = useMemo(() => {
    const map = new Map<string, AbsenceCode>();
    if (!activeChild) return map;
    for (const log of rawLogs) {
      if (log.tanggal !== yesterday) continue;
      const code = extractAbsenceCode(log.tidak_hadir?.[activeChild.id]);
      if (code) {
        map.set(log.schedule_id, code);
      }
    }
    return map;
  }, [activeChild, rawLogs, yesterday]);

  // Yesterday's activity status for this child
  const yesterdaySessions = useMemo(() => {
    if (!activeChild) return [];
    return childYesterdayScheduleItems.map(({ schedule: sch, activity: act }) => {
      const log = Object.prototype.hasOwnProperty.call(
        childYesterdayLogs,
        sch.id
      )
        ? childYesterdayLogs[sch.id]
        : undefined;
      const override = findOverrideForSchedule(overrides, yesterday, sch, act);
      return { schedule: sch, activity: act, log, override };
    });
  }, [activeChild, childYesterdayScheduleItems, childYesterdayLogs, overrides, yesterday]);

  const yesterdayStats = useMemo(() => {
    if (!activeChild) return null;
    const activeSessions = yesterdaySessions.filter((s) => !s.override);
    const totalActive = activeSessions.length;
    let totalWeight = 0;
    let alphaWeight = 0;
    let izinWeight = 0;
    let sakitWeight = 0;
    let absentSessions = 0;

    for (const s of activeSessions) {
      const sessionWeight =
        s.log?.jp_weight ||
        getEffectiveScheduleWeight(
          s.schedule,
          s.activity,
          resolvedConfig.score_settings
        );
      totalWeight += sessionWeight;

      const rawVal =
        s.log?.tidak_hadir?.[activeChild.id] ??
        yesterdayAbsenceBySchedule.get(s.schedule.id);
      const parsed = parseAbsenceEntry(rawVal, sessionWeight);
      if (parsed) {
        absentSessions += 1;
        if (parsed.code === 'A') alphaWeight += parsed.weight;
        else if (parsed.code === 'I') izinWeight += parsed.weight;
        else if (parsed.code === 'S') sakitWeight += parsed.weight;
      }
    }

    const absentYesterday = absentSessions;
    const unfilledCount = yesterdayLogsLoaded
      ? activeSessions.filter((s) => !s.log).length
      : 0;
    const loggedHadirCount = yesterdayLogsLoaded
      ? activeSessions.filter(
          (s) => Boolean(s.log) && !s.log?.tidak_hadir?.[activeChild.id]
        ).length
      : Math.max(0, totalActive - absentYesterday);
    // "Belum Tercatat" (!s.log) is NOT counted as absence and does NOT reduce percentage
    const hadirCount = Math.max(0, totalActive - absentYesterday);
    const percentage = computeScoreFromWeights(
      totalWeight,
      sakitWeight,
      izinWeight,
      alphaWeight,
      resolvedConfig.score_settings
    );
    const isSakitOnlyPerfect =
      percentage === 100 &&
      alphaWeight === 0 &&
      izinWeight === 0 &&
      sakitWeight > 0;

    return {
      totalActive,
      totalWeight,
      hadirCount,
      loggedHadirCount,
      absentYesterday,
      unfilledCount,
      alphaWeight,
      izinWeight,
      sakitWeight,
      percentage,
      isSakitOnlyPerfect,
    };
  }, [
    activeChild,
    yesterdaySessions,
    yesterdayAbsenceBySchedule,
    yesterdayLogsLoaded,
    resolvedConfig.score_settings,
  ]);

  // Minimum selectable date strictly bounded to current month, shared link floor, or dates in on-device cache (0 extra reads)
  const minAvailableDate = useMemo(() => {
    let earliest = monthStart;
    if (
      parsedInitialLinkPeriod?.minDateFloor &&
      parsedInitialLinkPeriod.minDateFloor < earliest
    ) {
      earliest = parsedInitialLinkPeriod.minDateFloor;
    }
    if (activeChild) {
      for (const log of rawLogs) {
        if (!log.tanggal || log.tanggal > yesterday) continue;
        if (
          !log.tidak_hadir ||
          !Object.prototype.hasOwnProperty.call(log.tidak_hadir, activeChild.id)
        ) {
          continue;
        }
        const logMonthStart = `${getLocalMonthFolder(log.tanggal)}-01`;
        if (logMonthStart < earliest) {
          earliest = logMonthStart;
        }
      }
    }
    return earliest <= yesterday ? earliest : yesterday;
  }, [activeChild, rawLogs, monthStart, yesterday, parsedInitialLinkPeriod]);

  // Keep user-picked dates clamped inside [minAvailableDate, yesterday] and advance cleanly when a new day starts
  useEffect(() => {
    const prevYest = prevYesterdayRef.current;
    const dayRolledOver = prevYest !== yesterday;
    prevYesterdayRef.current = yesterday;

    setSelectedDay((prev) => {
      if (!prev || prev > yesterday || (dayRolledOver && prev === prevYest)) {
        return yesterday;
      }
      if (prev < minAvailableDate) return minAvailableDate;
      return prev;
    });
    setRangeStart((prev) => {
      if (!prev || prev < minAvailableDate) return minAvailableDate;
      if (prev > yesterday) return yesterday;
      return prev;
    });
    setRangeEnd((prev) => {
      if (!prev || prev > yesterday || (dayRolledOver && prev === prevYest)) {
        return yesterday;
      }
      if (prev < minAvailableDate) return minAvailableDate;
      return prev;
    });
  }, [minAvailableDate, yesterday]);

  const resolvedPeriod = useMemo(() => {
    if (periodMode === 'hari') {
      const clampedDay =
        !selectedDay || selectedDay > yesterday
          ? yesterday
          : selectedDay < minAvailableDate
          ? minAvailableDate
          : selectedDay;
      const isYest = clampedDay === yesterday;
      return {
        startDate: clampedDay,
        endDate: clampedDay,
        shortLabel: isYest
          ? `Kemarin (${formatShortIndonesianDate(clampedDay)})`
          : formatShortIndonesianDate(clampedDay),
        emptyText: `Alhamdulillah, ananda hadir penuh pada ${formatIndonesianDate(
          clampedDay
        )}.`,
      };
    }

    if (periodMode === 'rentang') {
      const a =
        !rangeStart || rangeStart < minAvailableDate
          ? minAvailableDate
          : rangeStart > yesterday
          ? yesterday
          : rangeStart;
      const b =
        !rangeEnd || rangeEnd > yesterday
          ? yesterday
          : rangeEnd < minAvailableDate
          ? minAvailableDate
          : rangeEnd;
      const safeStart = a <= b ? a : b;
      const safeEnd = a <= b ? b : a;
      const label =
        safeStart === safeEnd
          ? formatShortIndonesianDate(safeStart)
          : `${formatShortIndonesianDate(safeStart)} – ${formatShortIndonesianDate(
              safeEnd
            )}`;
      return {
        startDate: safeStart,
        endDate: safeEnd,
        shortLabel: label,
        emptyText: `Alhamdulillah, ananda hadir penuh pada periode ${label}.`,
      };
    }

    if (periodMode === 'semua') {
      return {
        startDate: undefined,
        endDate: undefined,
        shortLabel: 'Semua Riwayat s/d Kemarin',
        emptyText: 'Belum pernah tercatat Izin, Sakit, maupun Alpha s/d kemarin.',
      };
    }

    // Default: bulan_ini
    return {
      startDate: monthStart,
      endDate: yesterday,
      shortLabel: `Bulan Ini (${formatIndonesianMonth(activeMonth)} s/d Kemarin)`,
      emptyText:
        'Alhamdulillah, ananda hadir penuh s/d kemarin pada bulan ini.',
    };
  }, [
    periodMode,
    selectedDay,
    rangeStart,
    rangeEnd,
    minAvailableDate,
    yesterday,
    monthStart,
    activeMonth,
  ]);

  // Period-filtered absence history strictly from on-device cache (0 extra reads)
  const visibleLogs = useMemo(() => {
    if (!activeChild) return [];
    return rawLogs.filter((log) => {
      if (log.tanggal && log.tanggal > yesterday) return false;
      const hasStatus = Boolean(
        log.tidak_hadir &&
          Object.prototype.hasOwnProperty.call(log.tidak_hadir, activeChild.id)
      );
      if (!hasStatus) return false;
      if (periodMode === 'semua') return true;
      return Boolean(
        resolvedPeriod.startDate &&
          resolvedPeriod.endDate &&
          log.tanggal >= resolvedPeriod.startDate &&
          log.tanggal <= resolvedPeriod.endDate
      );
    });
  }, [
    rawLogs,
    activeChild,
    periodMode,
    yesterday,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
  ]);

  const combinedDiscipline = useMemo(() => {
    if (!activeChild) return null;
    const evalStart = resolvedPeriod.startDate || minAvailableDate;
    const evalEnd = resolvedPeriod.endDate || yesterday;
    return calculateStudentCombinedDiscipline({
      student: activeChild,
      config: resolvedConfig,
      logs: rawLogs,
      activities,
      schedules,
      overrides,
      startDate: evalStart,
      endDate: evalEnd,
      today,
      maxDate: yesterday,
      currentTime: '23:59',
      todayLogsBySchedule: childYesterdayLogs,
    });
  }, [
    activeChild,
    resolvedConfig,
    rawLogs,
    activities,
    schedules,
    overrides,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    minAvailableDate,
    today,
    yesterday,
    childYesterdayLogs,
  ]);

  const pillarDiscipline = useMemo(() => {
    if (!activeChild) return null;
    const evalStart = resolvedPeriod.startDate || minAvailableDate;
    const evalEnd = resolvedPeriod.endDate || yesterday;
    return calculateStudentPillarDiscipline({
      student: activeChild,
      config: resolvedConfig,
      logs: rawLogs,
      activities,
      schedules,
      overrides,
      startDate: evalStart,
      endDate: evalEnd,
      today,
      maxDate: yesterday,
      currentTime: '23:59',
      todayLogsBySchedule: childYesterdayLogs,
    });
  }, [
    activeChild,
    resolvedConfig,
    rawLogs,
    activities,
    schedules,
    overrides,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    minAvailableDate,
    today,
    yesterday,
    childYesterdayLogs,
  ]);

  const disciplineStats = useMemo(() => {
    if (!activeChild) return null;
    return calculateStudentDisciplineStats({
      student: activeChild,
      logs: rawLogs,
      activities,
      schedules,
      overrides,
      period: periodMode === 'semua' ? 'semua' : 'bulan_ini',
      startDate: resolvedPeriod.startDate,
      endDate: resolvedPeriod.endDate,
      today,
      maxDate: yesterday,
      currentTime: '23:59',
      todayLogsBySchedule: childYesterdayLogs,
    });
  }, [
    activeChild,
    rawLogs,
    activities,
    schedules,
    overrides,
    periodMode,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    today,
    yesterday,
    childYesterdayLogs,
  ]);

  const disciplineTrend = useMemo(() => {
    if (!activeChild) return null;
    if (periodMode !== 'bulan_ini' && periodMode !== 'rentang') return null;
    if (!resolvedPeriod.startDate || !resolvedPeriod.endDate) return null;
    return calculateStudentDisciplineTrend({
      student: activeChild,
      logs: rawLogs,
      activities,
      schedules,
      overrides,
      startDate: resolvedPeriod.startDate,
      endDate: resolvedPeriod.endDate,
      today,
      maxDate: yesterday,
      currentTime: '23:59',
      todayLogsBySchedule: childYesterdayLogs,
      programs: resolvedConfig.programs,
      scoreSettings: resolvedConfig.score_settings,
    });
  }, [
    activeChild,
    rawLogs,
    activities,
    schedules,
    overrides,
    periodMode,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    today,
    yesterday,
    childYesterdayLogs,
    resolvedConfig.programs,
    resolvedConfig.score_settings,
  ]);

  const summary = useMemo(() => {
    if (pillarDiscipline && pillarDiscipline.followedPillars.length > 0) {
      return {
        alpha: pillarDiscipline.alfaWeight,
        izin: pillarDiscipline.izinWeight,
        sakit: pillarDiscipline.sakitWeight,
        unitLabel: '',
      };
    }
    if (combinedDiscipline && combinedDiscipline.followedPrograms.length > 0) {
      const followed = combinedDiscipline.followedPrograms;
      const onlyProg = followed.length === 1 ? followed[0] : null;
      const allSameUnit = followed.every(
        (p) => p.unitLabel === followed[0].unitLabel
      );
      return {
        alpha: followed.reduce((acc, p) => acc + p.alfaWeight, 0),
        izin: followed.reduce((acc, p) => acc + p.izinWeight, 0),
        sakit: followed.reduce((acc, p) => acc + p.sakitWeight, 0),
        unitLabel: onlyProg
          ? onlyProg.unitLabel
          : allSameUnit
          ? followed[0].unitLabel
          : '',
      };
    }
    if (disciplineStats) {
      return {
        alpha: disciplineStats.alpha,
        izin: disciplineStats.izin,
        sakit: disciplineStats.sakit,
        unitLabel: '',
      };
    }
    return { alpha: 0, izin: 0, sakit: 0, unitLabel: '' };
  }, [pillarDiscipline, combinedDiscipline, disciplineStats]);

  const getStatusMeta = (rawCode: AbsenceValue | string | undefined) => {
    const code = extractAbsenceCode(rawCode);
    if (code === 'A') {
      return {
        label: 'Alfa (A)',
        textClass: 'text-rose-700',
        borderClass: 'border-rose-200 bg-rose-50',
      };
    }
    if (code === 'I') {
      return {
        label: 'Izin (I)',
        textClass: 'text-sky-700',
        borderClass: 'border-sky-200 bg-sky-50',
      };
    }
    return {
      label: 'Sakit (S)',
      textClass: 'text-amber-800',
      borderClass: 'border-amber-200 bg-amber-50',
    };
  };

  const resetPeriodForChildSwitch = useCallback(() => {
    setClearedInitialLinkPeriod(true);
    userChangedPeriodRef.current = false;
    setPeriodMode('bulan_ini');
    setSelectedDay(yesterday);
    setRangeStart(monthStart);
    setRangeEnd(yesterday);
    setLinkAdjustmentNote(null);
  }, [yesterday, monthStart]);

  const handleSearchNis = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNis = nisInput.trim();
    const cleanPin = pinInput.trim();
    const switchedToDifferentNis =
      cleanNis.toLowerCase() !== submittedCredentials.nis.trim().toLowerCase();

    if (switchedToDifferentNis) {
      resetPeriodForChildSwitch();
    }

    setInvalidSessionNotice(null);
    setSubmittedCredentials({ nis: cleanNis, pin: cleanPin });
  };

  const handleSwitchSavedChild = (nis: string, pin: string) => {
    if (nis.toLowerCase() === activeChild?.nis.toLowerCase()) return;
    const updated = setActiveSavedWaliChild(nis);
    setSavedSession(updated);
    setNisInput(nis);
    setPinInput(pin);
    setSubmittedCredentials({ nis, pin });
    setAddChildOpen(false);
    setAddChildError(null);
    setInvalidSessionNotice(null);
    resetPeriodForChildSwitch();
  };

  const handleAddChildSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNis = addNisInput.trim();
    const cleanPin = addPinInput.trim();

    if (!cleanNis || !cleanPin) {
      setAddChildError('Masukkan NIS santri dan PIN Wali 4 digit secara lengkap.');
      return;
    }

    const verified = findVerifiedStudentByCredentials(
      students,
      cleanNis,
      cleanPin
    );
    if (!verified) {
      setAddChildError(
        'Kombinasi NIS dan PIN Wali 4 digit tidak cocok dengan santri aktif. Periksa kembali atau hubungi pengurus pesantren.'
      );
      return;
    }

    const { student: matched, matchedViaOldNis } = verified;
    const pinToStore =
      matchedViaOldNis && !(matched.pin_wali || '').trim()
        ? deriveDefaultPinWali(matched.nis)
        : cleanPin;

    if (matchedViaOldNis && matched.nis_lama) {
      setNisTransitionNotice({
        oldNis: matched.nis_lama,
        newNis: matched.nis,
        studentName: matched.nama,
      });
    }

    const alreadySaved = savedChildrenEntries.some(
      (entry) => entry.nis.toLowerCase() === matched.nis.toLowerCase()
    );
    const updated = upsertSavedWaliChild(matched.nis, pinToStore, true);
    setSavedSession(updated);
    setNisInput(matched.nis);
    setPinInput(pinToStore);
    setSubmittedCredentials({ nis: matched.nis, pin: pinToStore });
    setAddNisInput('');
    setAddPinInput('');
    setShowAddPin(false);
    setAddChildError(null);
    setAddChildOpen(false);
    setInvalidSessionNotice(null);
    resetPeriodForChildSwitch();
    onNotify?.(
      alreadySaved
        ? `Data ${matched.nama} diperbarui dan dibuka.`
        : `${matched.nama} berhasil ditambahkan ke perangkat ini.`
    );
  };

  const handleConfirmRemoveChild = () => {
    if (!removeChildTarget) return;
    const targetName = removeChildTarget.nama;
    const updated = removeSavedWaliChild(removeChildTarget.nis);
    setSavedSession(updated);
    setRemoveChildTarget(null);

    if (updated && updated.children.length > 0) {
      const nextActive =
        updated.children.find(
          (c) => c.nis.toLowerCase() === updated.activeNis.toLowerCase()
        ) || updated.children[0];
      setNisInput(nextActive.nis);
      setPinInput(nextActive.pin);
      setSubmittedCredentials({ nis: nextActive.nis, pin: nextActive.pin });
      resetPeriodForChildSwitch();
    } else {
      setNisInput('');
      setPinInput('');
      setSubmittedCredentials({ nis: '', pin: '' });
    }
    onNotify?.(`${targetName} dihapus dari daftar perangkat ini.`);
  };

  const handleConfirmExitPortal = () => {
    clearSavedWaliSession();
    setSavedSession(null);
    setLogoutConfirmOpen(false);
    onExitLinkMode?.();
  };

  const isInitialHistoryPending = Boolean(
    activeChild && (loadingLogs || loadedStudentId !== activeChild.id) && !errorMsg
  );

  if (!isLinkMode && linkedChildren.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center max-w-lg mx-auto">
        <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
          <GraduationCap className="w-6 h-6" />
        </div>
        <h1 className="text-lg font-bold text-slate-900">
          Data Santri Belum Tertaut
        </h1>
        <p className="text-sm text-slate-500 mt-1.5 leading-relaxed">
          Akun wali santri Anda belum dihubungkan dengan NIS atau data anak di sistem. Silakan hubungi Admin Pesantren untuk menautkan data santri.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-emerald-700">
            Portal Wali Santri
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 mt-0.5">
            Riwayat Kehadiran Anak
          </h1>
        </div>

        {isLinkMode && !activeChild && onExitLinkMode && (
          <button
            type="button"
            onClick={onExitLinkMode}
            className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Kembali ke Pilihan Peran
          </button>
        )}

        {isLinkMode && activeChild && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setAddChildOpen((prev) => !prev);
                setAddChildError(null);
              }}
              className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                addChildOpen
                  ? 'border-emerald-700 bg-emerald-700 text-white'
                  : 'border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/70 text-emerald-800'
              }`}
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              Tambah Anak
            </button>
            {onExitLinkMode && (
              <button
                type="button"
                onClick={() => setLogoutConfirmOpen(true)}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                Keluar
              </button>
            )}
          </div>
        )}

        {!isLinkMode && linkedChildren.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {linkedChildren.map((child) => {
              const active = child.id === activeChild?.id;
              return (
                <button
                  key={child.id}
                  type="button"
                  onClick={() => setSelectedChildId(child.id)}
                  className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {child.nama} ({child.nis})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Friendly Transition Banner when Wali signed in using old NIS */}
      {isLinkMode && nisTransitionNotice && (
        <div
          role="status"
          className="rounded-2xl border border-sky-200 bg-sky-50/90 px-4 py-3 flex items-start justify-between gap-3 text-xs text-sky-900"
        >
          <div className="flex items-start gap-2.5">
            <Info className="w-4 h-4 text-sky-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              NIS santri <strong className="font-semibold">{nisTransitionNotice.studentName}</strong> telah diperbarui dari{' '}
              <span className="font-mono font-semibold">{nisTransitionNotice.oldNis}</span> menjadi{' '}
              <strong className="font-mono font-bold text-sky-950">{nisTransitionNotice.newNis}</strong>. Perangkat ini otomatis diperbarui; gunakan NIS baru ini untuk masuk berikutnya.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setNisTransitionNotice(null)}
            aria-label="Tutup informasi pembaruan NIS"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-sky-700 hover:bg-sky-100 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Notice if a previously saved child's PIN changed or was deactivated */}
      {isLinkMode && invalidSessionNotice && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 flex items-start justify-between gap-3 text-xs text-amber-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">{invalidSessionNotice}</p>
          </div>
          <button
            type="button"
            onClick={() => setInvalidSessionNotice(null)}
            aria-label="Tutup pemberitahuan"
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-amber-700 hover:bg-amber-100 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Multi-Child Quick Switcher Bar (Link Mode when 2+ children saved) */}
      {isLinkMode && activeChild && savedChildrenEntries.length > 1 && (
        <div
          role="tablist"
          aria-label="Pilih anak tersimpan"
          className="flex items-center gap-2 overflow-x-auto pb-1"
        >
          {savedChildrenEntries.map((entry) => {
            const isCurrent =
              entry.student.id === activeChild.id;
            return (
              <button
                key={entry.student.id}
                type="button"
                role="tab"
                aria-selected={isCurrent}
                onClick={() => handleSwitchSavedChild(entry.nis, entry.pin)}
                className={`min-h-[44px] px-4 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                  isCurrent
                    ? 'border-emerald-700 bg-emerald-700 text-white shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{entry.student.nama}</span>
                <span
                  className={`font-mono text-[11px] ${
                    isCurrent ? 'text-emerald-100' : 'text-slate-400'
                  }`}
                >
                  {entry.student.nis}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Inline "+ Tambah Anak" Form (only shown on demand when already verified) */}
      {isLinkMode && activeChild && addChildOpen && (
        <section className="rounded-2xl border border-emerald-200 bg-white p-4 sm:p-5 space-y-3 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Tambahkan Anak Lain
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                Masukkan NIS dan PIN Wali 4 digit anak lainnya agar dapat berpindah laporan tanpa keluar.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setAddChildOpen(false);
                setAddChildError(null);
              }}
              aria-label="Tutup formulir tambah anak"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {addChildError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="leading-snug">{addChildError}</span>
            </div>
          )}

          <form
            onSubmit={handleAddChildSubmit}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2.5"
          >
            <div className="relative sm:col-span-5">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={addNisInput}
                onChange={(e) => setAddNisInput(e.target.value)}
                placeholder="NIS Santri (contoh: 002)"
                aria-label="NIS Santri Tambahan"
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-200 bg-slate-50/70 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            </div>
            <div className="relative sm:col-span-4">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showAddPin ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={4}
                value={addPinInput}
                onChange={(e) =>
                  setAddPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                }
                placeholder="PIN Wali (4 digit)"
                aria-label="PIN Wali 4 digit Tambahan"
                className="w-full min-h-[44px] pl-10 pr-10 rounded-xl border border-slate-200 bg-slate-50/70 text-sm font-mono tracking-widest text-slate-900 placeholder:tracking-normal placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
              <button
                type="button"
                onClick={() => setShowAddPin((prev) => !prev)}
                aria-label={showAddPin ? 'Sembunyikan PIN' : 'Lihat PIN'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                {showAddPin ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
            <button
              type="submit"
              className="sm:col-span-3 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              Simpan &amp; Buka
            </button>
          </form>
        </section>
      )}

      {/* Initial NIS + 4-digit PIN Wali Verification Box (ONLY shown when no child is active yet) */}
      {isLinkMode && !activeChild && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              Masuk dengan NIS &amp; PIN Wali
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Cukup masukkan NIS dan PIN Wali 4 digit satu kali. Data ananda tersimpan otomatis di perangkat ini dan diperbarui setiap hari selama Anda tidak menekan Keluar.
            </p>
          </div>

          <form
            onSubmit={handleSearchNis}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2.5"
          >
            <div className="relative sm:col-span-5">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={nisInput}
                onChange={(e) => setNisInput(e.target.value)}
                placeholder="NIS Santri (contoh: 001)"
                aria-label="NIS Santri"
                className="w-full min-h-[46px] pl-10 pr-4 rounded-xl border border-slate-200 bg-slate-50/70 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            </div>
            <div className="relative sm:col-span-4">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={4}
                value={pinInput}
                onChange={(e) =>
                  setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))
                }
                placeholder="PIN Wali (4 digit)"
                aria-label="PIN Wali 4 digit"
                className="w-full min-h-[46px] pl-10 pr-10 rounded-xl border border-slate-200 bg-slate-50/70 text-sm font-mono tracking-widest text-slate-900 placeholder:tracking-normal placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
              <button
                type="button"
                onClick={() => setShowPin((prev) => !prev)}
                aria-label={showPin ? 'Sembunyikan PIN' : 'Lihat PIN'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                {showPin ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
            <button
              type="submit"
              className="sm:col-span-3 min-h-[46px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              Buka Laporan
            </button>
          </form>

          {linkValidation.errorTitle && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold text-rose-900">
                  {linkValidation.errorTitle}
                </div>
                <p className="leading-relaxed text-rose-800/90">
                  {linkValidation.errorDetail}
                </p>
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500 leading-relaxed">
            Belum tahu PIN Wali ananda? Silakan hubungi pengurus pesantren atau pendamping kelompok.
          </p>
        </section>
      )}

      {activeChild && (
        <>
          {/* Child Profile Card */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-emerald-700">
                  <span className="font-mono font-semibold tabular-nums">
                    NIS {activeChild.nis || '-'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Unit {UNIT_LABELS[activeChild.unit]}</span>
                </div>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5 break-words">
                  {activeChild.nama}
                </h2>
                <div className="mt-2 flex flex-wrap gap-y-1 gap-x-4 text-xs text-slate-600">
                  {(() => {
                    const cats = resolvedConfig.group_categories || [];
                    const dynamicItems = cats
                      .map((cat) => {
                        const raw = getStudentGroupValue(activeChild, cat.id);
                        const text = Array.isArray(raw)
                          ? raw.filter((v) => v.trim()).join(', ')
                          : (raw || '').trim();
                        if (!text || text === '-') return null;
                        return { id: cat.id, label: cat.nama, value: text };
                      })
                      .filter(
                        (item): item is { id: string; label: string; value: string } =>
                          Boolean(item)
                      );
                    if (dynamicItems.length > 0) {
                      return dynamicItems.map((item) => (
                        <div key={item.id}>
                          {item.label}:{' '}
                          <strong className="font-semibold text-slate-900">
                            {item.value}
                          </strong>
                        </div>
                      ));
                    }
                    return (
                      <>
                        <div>
                          Kelas Formal:{' '}
                          <strong className="font-semibold text-slate-900">
                            {activeChild.kelas_formal}
                          </strong>
                        </div>
                        <div>
                          Kelas Madin:{' '}
                          <strong className="font-semibold text-slate-900">
                            {activeChild.kelas_madin}
                          </strong>
                        </div>
                        <div>
                          Kelompok:{' '}
                          <strong className="font-semibold text-slate-900">
                            {activeChild.kelompok_belajar}
                          </strong>
                        </div>
                      </>
                    );
                  })()}
                </div>
              </div>

              {isLinkMode && savedChildrenEntries.length > 1 && (
                <button
                  type="button"
                  onClick={() => setRemoveChildTarget(activeChild)}
                  title="Hapus anak ini dari daftar tersimpan di perangkat"
                  className="min-h-[36px] px-2.5 rounded-xl text-[11px] font-medium text-slate-400 hover:text-rose-600 hover:bg-rose-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Hapus anak ini</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 min-w-0">
                <Clock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span className="truncate">
                  {lastUpdatedAt ? (
                    <>
                      Data terakhir diperbarui:{' '}
                      <strong className="font-medium text-slate-700">
                        {lastUpdatedAt}
                      </strong>
                    </>
                  ) : (
                    'Memuat data kehadiran...'
                  )}
                </span>
              </div>

              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={
                  refreshingData || loadingLogs || loadingYesterdaySessions
                }
                title="Tarik ulang data terbaru jika ada revisi absensi hari ini"
                className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-emerald-700 ${
                    refreshingData ? 'animate-spin' : ''
                  }`}
                />
                <span>{refreshingData ? 'Menyegarkan...' : 'Segarkan'}</span>
              </button>
            </div>

            {/* Zero-Extra-Read Period Filter (bounded to current month & on-device cache) */}
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <span className="text-xs font-medium text-slate-500">
                  Periode Ringkasan &amp; Riwayat
                </span>
                <div className="overflow-x-auto pb-0.5 sm:pb-0">
                  <div
                    role="tablist"
                    aria-label="Filter periode riwayat anak"
                    className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 shrink-0"
                  >
                    {(
                      [
                        { id: 'bulan_ini' as const, label: 'Bulan Ini' },
                        { id: 'hari' as const, label: 'Pilih Hari' },
                        { id: 'rentang' as const, label: 'Rentang Tanggal' },
                        { id: 'semua' as const, label: 'Semua Riwayat' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={periodMode === tab.id}
                        onClick={() => {
                          userChangedPeriodRef.current = true;
                          setPeriodMode(tab.id);
                          setLinkAdjustmentNote(null);
                        }}
                        className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                          periodMode === tab.id
                            ? 'bg-white text-emerald-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {periodMode === 'hari' && (
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex items-center">
                      <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                      <input
                        type="date"
                        min={minAvailableDate}
                        max={yesterday}
                        value={selectedDay}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          userChangedPeriodRef.current = true;
                          setSelectedDay(e.target.value);
                          setLinkAdjustmentNote(null);
                        }}
                        aria-label="Pilih tanggal riwayat anak"
                        className="min-h-[38px] pl-8 pr-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                      />
                    </div>
                    {selectedDay !== yesterday && (
                      <button
                        type="button"
                        onClick={() => {
                          userChangedPeriodRef.current = true;
                          setSelectedDay(yesterday);
                          setLinkAdjustmentNote(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
                      >
                        Kemarin
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    Data perangkat: {formatShortIndonesianDate(minAvailableDate)}{' '}
                    – {formatShortIndonesianDate(yesterday)}
                  </span>
                </div>
              )}

              {periodMode === 'rentang' && (
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-500">
                        Dari
                      </span>
                      <input
                        type="date"
                        min={minAvailableDate}
                        max={yesterday}
                        value={rangeStart}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) return;
                          userChangedPeriodRef.current = true;
                          setRangeStart(v);
                          if (v > rangeEnd) setRangeEnd(v);
                          setLinkAdjustmentNote(null);
                        }}
                        aria-label="Tanggal mulai rentang riwayat anak"
                        className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                      />
                    </div>
                    <span className="text-xs text-slate-400">s/d</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-medium text-slate-500">
                        Sampai
                      </span>
                      <input
                        type="date"
                        min={rangeStart < minAvailableDate ? minAvailableDate : rangeStart}
                        max={yesterday}
                        value={rangeEnd}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) return;
                          userChangedPeriodRef.current = true;
                          setRangeEnd(v);
                          if (v < rangeStart) setRangeStart(v);
                          setLinkAdjustmentNote(null);
                        }}
                        aria-label="Tanggal akhir rentang riwayat anak"
                        className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                      />
                    </div>
                    {(rangeStart !== monthStart || rangeEnd !== yesterday) && (
                      <button
                        type="button"
                        onClick={() => {
                          userChangedPeriodRef.current = true;
                          setRangeStart(monthStart);
                          setRangeEnd(yesterday);
                          setLinkAdjustmentNote(null);
                        }}
                        className="min-h-[36px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
                      >
                        Bulan Ini
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    Data perangkat: {formatShortIndonesianDate(minAvailableDate)}{' '}
                    – {formatShortIndonesianDate(yesterday)}
                  </span>
                </div>
              )}

              {linkAdjustmentNote && (
                <div
                  role="status"
                  className="flex items-start justify-between gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs text-amber-900 leading-relaxed"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span className="tabular-nums">{linkAdjustmentNote}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLinkAdjustmentNote(null)}
                    aria-label="Tutup informasi penyesuaian periode"
                    className="p-1 -m-0.5 rounded-lg text-amber-700 hover:bg-amber-100/80 shrink-0 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Yesterday's Final Activity Attendance — Collapsed (>) by Default with Lazy-Load */}
          <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <button
              type="button"
              onClick={handleToggleYesterday}
              aria-expanded={isYesterdayExpanded}
              aria-controls="wali-yesterday-sessions-panel"
              className="w-full min-h-[64px] px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 active:bg-slate-100/60 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Kehadiran Kemarin
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {formatIndonesianDate(yesterday)}
                </p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {loadingLogs && !lastUpdatedAt ? (
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    Memuat...
                  </span>
                ) : (
                  yesterdayStats &&
                  (yesterdayStats.totalActive === 0 ||
                  yesterdayStats.percentage === null ||
                  !Number.isFinite(yesterdayStats.percentage) ? (
                    <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                      — · Libur / Tidak ada jadwal
                    </span>
                  ) : yesterdayStats.isSakitOnlyPerfect ? (
                    <span className="text-xs sm:text-sm font-semibold text-amber-700 tabular-nums whitespace-nowrap">
                      100% · Udzur Sakit
                    </span>
                  ) : (
                    <span
                      className={`text-sm font-bold tabular-nums whitespace-nowrap ${getDisciplinePercentageColorClass(
                        yesterdayStats.percentage
                      )}`}
                    >
                      {yesterdayStats.percentage.toFixed(1).replace(/\.0$/, '')}%
                    </span>
                  ))
                )}

                <span
                  aria-hidden="true"
                  className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0"
                >
                  <ChevronRight
                    className={`w-4 h-4 transition-transform duration-200 ${
                      isYesterdayExpanded ? 'rotate-90 text-emerald-700' : ''
                    }`}
                  />
                </span>
              </div>
            </button>

            {isYesterdayExpanded && (
              <div
                id="wali-yesterday-sessions-panel"
                className="border-t border-slate-200"
              >
                {loadingYesterdaySessions ? (
                  <div className="p-5 space-y-3">
                    <div className="text-xs text-slate-500">
                      Memuat rincian kegiatan kemarin...
                    </div>
                    <div className="h-12 rounded-xl bg-slate-100 animate-pulse" />
                    <div className="h-12 rounded-xl bg-slate-100 animate-pulse" />
                    <div className="h-12 rounded-xl bg-slate-100 animate-pulse" />
                  </div>
                ) : yesterdayErrorMsg ? (
                  <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-rose-50/60">
                    <div className="flex items-start gap-2 text-xs text-rose-800">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{yesterdayErrorMsg}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        activeChild &&
                        loadYesterdaySessions(
                          activeChild.id,
                          childYesterdayScheduleIds,
                          false
                        )
                      }
                      className="min-h-[38px] px-3.5 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700 whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
                    >
                      Coba Lagi
                    </button>
                  </div>
                ) : yesterdaySessions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Tidak ada jadwal kegiatan tercatat untuk hari kemarin.
                  </div>
                ) : (
                  <>
                    {yesterdayStats &&
                      yesterdayStats.totalActive > 0 &&
                      yesterdayStats.percentage !== null && (
                        <div className="px-5 py-2.5 bg-slate-50/70 border-b border-slate-100 text-[11px] text-slate-600 tabular-nums">
                          {yesterdayStats.unfilledCount > 0 ? (
                            <>
                              Tercatat hadir {yesterdayStats.loggedHadirCount}/
                              {yesterdayStats.totalActive} sesi ·{' '}
                              {yesterdayStats.unfilledCount} belum tercatat
                            </>
                          ) : (
                            <>
                              Hadir {yesterdayStats.hadirCount} dari{' '}
                              {yesterdayStats.totalActive} sesi aktif
                            </>
                          )}
                        </div>
                      )}
                    <div className="divide-y divide-slate-100">
                      {yesterdaySessions.map(
                        ({ schedule, activity, log, override }) => {
                          const absentCode = log?.tidak_hadir?.[activeChild.id];
                          const programId =
                            log?.program_id ||
                            schedule.program_id ||
                            inferActivityProgramId(activity);
                          const program = programMap.get(programId);
                          const subjectId =
                            log?.subject_id || schedule.subject_id;
                          const subject = subjectId
                            ? subjectMap.get(subjectId)
                            : undefined;
                          const sessionWeight =
                            log?.jp_weight ||
                            getEffectiveScheduleWeight(
                              schedule,
                              activity,
                              resolvedConfig.score_settings
                            );
                          const effectiveStart = getEffectiveScheduleStartTime(
                            schedule,
                            activity
                          );
                          const canShowJournal =
                            program?.tampil_jurnal_wali === true;
                          const tlLabel =
                            program?.label_tindak_lanjut?.trim() ||
                            'Tindak Lanjut / PR';

                          let badgeText = 'Belum Tercatat';
                          let badgeClass =
                            'border-slate-200 bg-slate-100 text-slate-600';

                          if (override) {
                            badgeText = 'Diliburkan';
                            badgeClass =
                              'border-amber-200 bg-amber-50 text-amber-800';
                          } else if (log) {
                            if (absentCode) {
                              const meta = getStatusMeta(absentCode);
                              badgeText = formatAbsenceBadgeLabel(
                                absentCode,
                                sessionWeight,
                                program?.counting_mode
                              );
                              badgeClass = `${meta.borderClass} ${meta.textClass}`;
                            } else {
                              badgeText = 'Hadir';
                              badgeClass =
                                'border-emerald-200 bg-emerald-50 text-emerald-700';
                            }
                          }

                          return (
                            <div
                              key={schedule.id}
                              className="px-5 py-3 flex items-start justify-between gap-3"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono tabular-nums">
                                  <Clock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  <span>{effectiveStart} WIB</span>
                                  {program && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-sans font-semibold text-emerald-700">
                                        {program.nama}
                                      </span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span className="font-sans truncate">
                                    {schedule.target_grup}
                                  </span>
                                  {program?.counting_mode === 'per_jp' ? (
                                    <span className="font-sans px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold text-slate-600">
                                      {sessionWeight} JP
                                    </span>
                                  ) : (
                                    sessionWeight > 1 && (
                                      <span className="font-sans px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold text-slate-600">
                                        Bobot {sessionWeight}
                                      </span>
                                    )
                                  )}
                                </div>
                                <div className="text-sm font-semibold text-slate-900">
                                  {subject
                                    ? `${activity.nama_kegiatan} — ${subject.nama_mapel}`
                                    : activity.nama_kegiatan}
                                </div>
                                {override ? (
                                  <div className="text-xs text-amber-800 inline-flex items-center gap-1">
                                    <CalendarOff className="w-3 h-3" />
                                    <span>{override.alasan}</span>
                                  </div>
                                ) : (
                                  <>
                                    {canShowJournal &&
                                      (log?.jurnal_materi?.trim() ||
                                        log?.jurnal_tindak_lanjut?.trim()) && (
                                        <div className="rounded-lg bg-slate-50 border border-slate-200/70 px-2.5 py-1.5 text-xs space-y-0.5">
                                          {log?.jurnal_materi?.trim() && (
                                            <div className="text-slate-700">
                                              <span className="font-semibold text-slate-900">
                                                Materi:{' '}
                                              </span>
                                              {log.jurnal_materi.trim()}
                                            </div>
                                          )}
                                          {log?.jurnal_tindak_lanjut?.trim() && (
                                            <div className="text-slate-600">
                                              <span className="font-semibold text-slate-800">
                                                {tlLabel}:{' '}
                                              </span>
                                              {log.jurnal_tindak_lanjut.trim()}
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    {log?.catatan && (
                                      <div className="text-xs text-slate-600">
                                        Catatan: {log.catatan}
                                      </div>
                                    )}
                                  </>
                                )}
                              </div>

                              <div
                                className={`shrink-0 px-3 py-1 rounded-lg border text-xs font-bold ${badgeClass}`}
                              >
                                {badgeText}
                              </div>
                            </div>
                          );
                        }
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          {/* Discipline Percentage, Multi-Program Breakdown, Trend Chart, & Summary Cards */}
          {isInitialHistoryPending ? (
            <div className="space-y-5" aria-busy="true" aria-label="Memuat statistik kedisiplinan">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-2 flex-1">
                    <div className="h-3.5 w-44 rounded-md bg-slate-100 animate-pulse" />
                    <div className="h-8 w-36 rounded-lg bg-slate-100 animate-pulse" />
                  </div>
                  <div className="h-7 w-24 rounded-lg bg-slate-100 animate-pulse" />
                </div>
                <div className="h-2 w-full rounded-full bg-slate-100 animate-pulse" />
              </div>
              {(periodMode === 'bulan_ini' || periodMode === 'rentang') && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="h-3.5 w-40 rounded-md bg-slate-100 animate-pulse" />
                    <div className="h-4 w-24 rounded-md bg-slate-100 animate-pulse" />
                  </div>
                  <div className="h-32 w-full rounded-xl bg-slate-100 animate-pulse" />
                </div>
              )}
              <div className="grid grid-cols-3 gap-3 sm:gap-4">
                <div className="h-24 rounded-2xl border border-slate-200 bg-white p-4 animate-pulse" />
                <div className="h-24 rounded-2xl border border-slate-200 bg-white p-4 animate-pulse" />
                <div className="h-24 rounded-2xl border border-slate-200 bg-white p-4 animate-pulse" />
              </div>
            </div>
          ) : (
            <>
              {/* Combined Weighted Discipline Score Card (Pillar-Based) */}
              {(pillarDiscipline || combinedDiscipline || disciplineStats) &&
                (() => {
                  const usePillar = Boolean(
                    pillarDiscipline &&
                      pillarDiscipline.followedPillars.length > 0
                  );
                  const useCombined = Boolean(
                    !usePillar &&
                      combinedDiscipline &&
                      combinedDiscipline.followedPrograms.length > 0
                  );
                  const isSingleDayView = periodMode === 'hari';

                  const rawScore = usePillar
                    ? pillarDiscipline!.combinedScore
                    : useCombined
                    ? combinedDiscipline!.combinedScore
                    : disciplineStats?.percentage ?? null;
                  const displayScore =
                    rawScore !== null && Number.isFinite(rawScore)
                      ? rawScore
                      : null;
                  const displayPredikat = usePillar
                    ? pillarDiscipline!.predikat
                    : useCombined
                    ? combinedDiscipline!.predikat
                    : disciplineStats?.predikat || 'Belum Ada Data';
                  const displayTone = usePillar
                    ? pillarDiscipline!.tone
                    : useCombined
                    ? combinedDiscipline!.tone
                    : disciplineStats?.tone || 'slate';

                  const isSakitOnlyPerfect = Boolean(
                    usePillar
                      ? pillarDiscipline!.isSakitOnlyPerfect
                      : displayScore === 100 &&
                          summary.alpha === 0 &&
                          summary.izin === 0 &&
                          summary.sakit > 0
                  );

                  const toneMap = {
                    emerald: {
                      badge: 'border-emerald-200 bg-emerald-50 text-emerald-800',
                      bar: 'bg-emerald-600',
                      pct: 'text-emerald-700',
                    },
                    sky: {
                      badge: 'border-sky-200 bg-sky-50 text-sky-800',
                      bar: 'bg-sky-600',
                      pct: 'text-sky-700',
                    },
                    amber: {
                      badge: 'border-amber-200 bg-amber-50 text-amber-800',
                      bar: 'bg-amber-500',
                      pct: 'text-amber-700',
                    },
                    orange: {
                      badge: 'border-orange-200 bg-orange-50 text-orange-800',
                      bar: 'bg-orange-500',
                      pct: 'text-orange-700',
                    },
                    rose: {
                      badge: 'border-rose-200 bg-rose-50 text-rose-800',
                      bar: 'bg-rose-600',
                      pct: 'text-rose-700',
                    },
                    slate: {
                      badge: 'border-slate-200 bg-slate-100 text-slate-600',
                      bar: 'bg-slate-300',
                      pct: 'text-slate-500',
                    },
                  }[displayTone];

                  const followedPillars =
                    pillarDiscipline?.followedPillars || [];
                  const followedPrograms =
                    combinedDiscipline?.followedPrograms || [];

                  return (
                    <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-500">
                            {usePillar
                              ? `Skor Kedisiplinan Gabungan (${resolvedPeriod.shortLabel})`
                              : `Tingkat Kedisiplinan (${resolvedPeriod.shortLabel})`}
                          </div>
                          <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                            <span
                              className={`text-3xl font-bold tracking-tight tabular-nums ${
                                isSakitOnlyPerfect
                                  ? 'text-amber-700'
                                  : toneMap.pct
                              }`}
                            >
                              {displayScore === null
                                ? '—'
                                : `${displayScore
                                    .toFixed(1)
                                    .replace(/\.0$/, '')}%`}
                            </span>
                            <span className="text-xs text-slate-500 tabular-nums">
                              {displayScore === null
                                ? isSingleDayView
                                  ? 'Libur / Tidak ada jadwal'
                                  : displayPredikat
                                : isSakitOnlyPerfect
                                ? '100% · Udzur Sakit'
                                : usePillar
                                ? `Rata-rata terbobot dari ${followedPillars.length} pilar diikuti`
                                : followedPrograms.length > 1
                                ? `Rata-rata terbobot dari ${followedPrograms.length} program diikuti`
                                : followedPrograms.length === 1
                                ? `Hadir ${followedPrograms[0].hadirWeight} dari ${followedPrograms[0].totalWeight} ${followedPrograms[0].unitLabel} terjadwal`
                                : disciplineStats
                                ? `Hadir ${disciplineStats.hadirCount} dari ${disciplineStats.totalSessions} sesi terjadwal`
                                : displayPredikat}
                            </span>
                          </div>
                        </div>

                        {/* Guard: No 5-tier predikat on single-day view; show neutral Udzur Sakit badge when sakit-only 100% */}
                        {isSakitOnlyPerfect ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold">
                            100% · Udzur Sakit
                          </span>
                        ) : !isSingleDayView ? (
                          <span
                            className={`shrink-0 px-2.5 py-1 rounded-lg border text-xs font-semibold ${toneMap.badge}`}
                          >
                            {displayPredikat}
                          </span>
                        ) : displayScore === null ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-slate-600 text-xs font-semibold">
                            Libur / Tidak ada jadwal
                          </span>
                        ) : null}
                      </div>

                      <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${toneMap.bar}`}
                          style={{
                            width: `${
                              displayScore === null
                                ? 0
                                : Math.min(100, Math.max(0, displayScore))
                            }%`,
                          }}
                        />
                      </div>

                      {/* Rem Batas Alfa & Ambang Peringatan Pilar notices (multi-day periods) */}
                      {usePillar &&
                        !isSingleDayView &&
                        pillarDiscipline!.alfaBrakeTriggered && (
                          <div className="rounded-xl border border-orange-200 bg-orange-50/80 px-3 py-2 flex items-start gap-2 text-xs text-orange-900">
                            <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                            <span>
                              Catatan pembinaan: batas Alfa tercapai pada pilar{' '}
                              <strong>
                                {pillarDiscipline!.alfaBrakePillarNames.join(
                                  ', '
                                )}
                              </strong>
                              , sehingga predikat periode ini dibatasi maksimal{' '}
                              <strong>Perlu Pembinaan</strong>.
                            </span>
                          </div>
                        )}
                      {usePillar &&
                        !isSingleDayView &&
                        !pillarDiscipline!.alfaBrakeTriggered &&
                        pillarDiscipline!.hasPillarWarning && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 flex items-start gap-2 text-xs text-amber-900">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <span>
                              Perlu perhatian (di bawah{' '}
                              {pillarDiscipline!.warningThreshold}%):{' '}
                              <strong>
                                {pillarDiscipline!.warningPillarNames.join(
                                  ', '
                                )}
                              </strong>
                              .
                            </span>
                          </div>
                        )}

                      {/* Compact Followed Pillar Summary Chips */}
                      {usePillar && followedPillars.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {followedPillars.map((pl) => (
                            <span
                              key={pl.pillar.id}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium tabular-nums ${
                                pl.alfaBrakeTriggered
                                  ? 'border-orange-200 bg-orange-50/70 text-orange-900'
                                  : pl.isBelowWarning
                                  ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                                  : 'border-slate-200 bg-slate-50 text-slate-700'
                              }`}
                            >
                              <span>{pl.pillar.nama}</span>
                              <strong
                                className={`font-bold ${
                                  pl.alfaBrakeTriggered
                                    ? 'text-orange-700'
                                    : getProgramScoreColorClass(pl.score)
                                }`}
                              >
                                {pl.score === null || !Number.isFinite(pl.score)
                                  ? '—'
                                  : `${pl.score
                                      .toFixed(1)
                                      .replace(/\.0$/, '')}%`}
                              </strong>
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="space-y-1 text-[11px] text-slate-500 leading-relaxed">
                        <p>
                          {resolvedConfig.score_settings
                            ? `Bobot pengurangan: Alfa ${resolvedConfig.score_settings.penalti_alfa} · Izin ${String(
                                resolvedConfig.score_settings.penalti_izin
                              ).replace('.', ',')} · Sakit ${String(
                                resolvedConfig.score_settings.penalti_sakit
                              ).replace('.', ',')}`
                            : DISCIPLINE_WEIGHT_NOTE}
                        </p>
                        {!isSingleDayView && <p>{DISCIPLINE_CATEGORY_NOTE}</p>}
                      </div>
                    </section>
                  );
                })()}

              {/* Per-Pillar Breakdown Cards (ONLY pillars followed by this child) */}
              {pillarDiscipline &&
                pillarDiscipline.followedPillars.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Rincian per Pilar Diikuti
                      </h3>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {pillarDiscipline.followedPillars.length} pilar
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-3">
                      {pillarDiscipline.followedPillars.map((pl) => {
                        const safeScore =
                          pl.score !== null && Number.isFinite(pl.score)
                            ? pl.score
                            : null;
                        const isSingleDayView = periodMode === 'hari';
                        const cardBorderClass = pl.alfaBrakeTriggered
                          ? 'border-orange-300 bg-orange-50/15'
                          : pl.isBelowWarning
                          ? 'border-amber-300 bg-amber-50/15'
                          : 'border-slate-200 bg-white';
                        return (
                          <div
                            key={pl.pillar.id}
                            className={`rounded-2xl border p-4 space-y-3 ${cardBorderClass}`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h4 className="text-sm font-bold text-slate-900">
                                    {pl.pillar.nama}
                                  </h4>
                                  <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                                    (Bobot {pl.pillar.bobot}%)
                                  </span>
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                                  Hadir {pl.hadirWeight} dari {pl.totalWeight}{' '}
                                  bobot terjadwal
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div
                                  className={`text-xl font-bold tabular-nums ${
                                    pl.alfaBrakeTriggered
                                      ? 'text-orange-700'
                                      : getProgramScoreColorClass(safeScore)
                                  }`}
                                >
                                  {safeScore === null
                                    ? '—'
                                    : `${safeScore
                                        .toFixed(1)
                                        .replace(/\.0$/, '')}%`}
                                </div>
                                {!isSingleDayView && (
                                  <div className="text-[11px] font-semibold text-slate-500">
                                    {pl.isSakitOnlyPerfect
                                      ? 'Udzur Sakit'
                                      : pl.predikat}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                              <div className="rounded-xl bg-rose-50/70 border border-rose-200/70 px-3 py-2">
                                <div className="text-[11px] text-rose-700 font-medium">
                                  Alfa
                                </div>
                                <div className="font-bold text-rose-800 mt-0.5">
                                  {pl.alfaWeight}
                                </div>
                              </div>
                              <div className="rounded-xl bg-sky-50/70 border border-sky-200/70 px-3 py-2">
                                <div className="text-[11px] text-sky-700 font-medium">
                                  Izin
                                </div>
                                <div className="font-bold text-sky-800 mt-0.5">
                                  {pl.izinWeight}
                                </div>
                              </div>
                              <div className="rounded-xl bg-amber-50/80 border border-amber-200/70 px-3 py-2">
                                <div className="text-[11px] text-amber-800 font-medium">
                                  Sakit
                                </div>
                                <div className="font-bold text-amber-800 mt-0.5">
                                  {pl.sakitWeight}
                                </div>
                              </div>
                            </div>

                            {!isSingleDayView &&
                              (pl.alfaBrakeTriggered || pl.isBelowWarning) && (
                                <div
                                  className={`text-xs font-medium flex items-center gap-1.5 ${
                                    pl.alfaBrakeTriggered
                                      ? 'text-orange-700'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    {pl.alfaBrakeTriggered
                                      ? `Mencapai batas Alfa kritis (${pl.alfaWeight}/${pl.maxAlfaLimit})`
                                      : `Skor pilar di bawah ambang ${pillarDiscipline.warningThreshold}%`}
                                  </span>
                                </div>
                              )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Preserve collapsible per-subject KBM breakdown if applicable */}
                    {combinedDiscipline &&
                      combinedDiscipline.followedPrograms.some(
                        (fp) => fp.bySubject.length > 0
                      ) && (
                        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5">
                          {combinedDiscipline.followedPrograms
                            .filter((fp) => fp.bySubject.length > 0)
                            .map((fp) => {
                              const isSubjectExpanded = Boolean(
                                expandedProgramSubjects[fp.program.id]
                              );
                              return (
                                <div key={fp.program.id}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedProgramSubjects((prev) => ({
                                        ...prev,
                                        [fp.program.id]: !prev[fp.program.id],
                                      }))
                                    }
                                    className="w-full min-h-[34px] flex items-center justify-between text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                                  >
                                    <span>
                                      Rincian per Mata Pelajaran ·{' '}
                                      {fp.program.nama} ({fp.bySubject.length})
                                    </span>
                                    {isSubjectExpanded ? (
                                      <ChevronUp className="w-4 h-4" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4" />
                                    )}
                                  </button>
                                  {isSubjectExpanded && (
                                    <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200/70 bg-slate-50/60">
                                      {fp.bySubject.map((sub) => {
                                        const subScore =
                                          sub.score !== null &&
                                          Number.isFinite(sub.score)
                                            ? sub.score
                                            : null;
                                        return (
                                          <div
                                            key={sub.subjectId}
                                            className="px-3 py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                                          >
                                            <div className="min-w-0">
                                              <div className="font-semibold text-slate-800 truncate">
                                                {sub.subjectName}
                                              </div>
                                              <div className="text-[11px] text-slate-500">
                                                A: {sub.alfaWeight} · I:{' '}
                                                {sub.izinWeight} · S:{' '}
                                                {sub.sakitWeight} {fp.unitLabel}
                                              </div>
                                            </div>
                                            <span
                                              className={`font-bold shrink-0 ${getProgramScoreColorClass(
                                                subScore
                                              )}`}
                                            >
                                              {subScore === null
                                                ? '—'
                                                : `${subScore
                                                    .toFixed(1)
                                                    .replace(/\.0$/, '')}%`}
                                            </span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                        </div>
                      )}
                  </section>
                )}

              {/* Statistik Perkembangan Kedisiplinan (Bulan Ini & Rentang Tanggal) */}
              {disciplineTrend && (
                <DisciplineTrendCard
                  trend={disciplineTrend}
                  periodLabel={resolvedPeriod.shortLabel}
                  referenceToday={yesterday}
                />
              )}

              {/* 3 Summary Cards: Alfa, Izin, Sakit (aligned with multi-program JP weights) */}
              <div className="grid grid-cols-3 gap-3 sm:gap-4">
                <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4">
                  <div className="text-xs font-semibold text-rose-700">
                    Total Alfa
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold text-rose-700 mt-1 tabular-nums">
                    {summary.alpha}
                    {summary.unitLabel ? (
                      <span className="text-xs font-semibold ml-1">
                        {summary.unitLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-rose-700/80 mt-0.5">
                    Tanpa keterangan
                  </div>
                </div>

                <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4">
                  <div className="text-xs font-semibold text-sky-700">
                    Total Izin
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold text-sky-700 mt-1 tabular-nums">
                    {summary.izin}
                    {summary.unitLabel ? (
                      <span className="text-xs font-semibold ml-1">
                        {summary.unitLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-sky-700/80 mt-0.5">
                    Izin resmi
                  </div>
                </div>

                <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-4">
                  <div className="text-xs font-semibold text-amber-800">
                    Total Sakit
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold text-amber-700 mt-1 tabular-nums">
                    {summary.sakit}
                    {summary.unitLabel ? (
                      <span className="text-xs font-semibold ml-1">
                        {summary.unitLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-amber-800/80 mt-0.5">
                    Udzur kesehatan
                  </div>
                </div>
              </div>
            </>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-sm text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Chronological Absence History */}
          <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Riwayat Ketidakhadiran
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">
                {visibleLogs.length} catatan
              </span>
            </div>

            {loadingLogs ? (
              <div className="p-5 space-y-3">
                <div className="h-14 rounded-xl bg-slate-100 animate-pulse" />
                <div className="h-14 rounded-xl bg-slate-100 animate-pulse" />
              </div>
            ) : visibleLogs.length === 0 ? (
              <div className="p-10 text-center">
                <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto mb-3">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Tidak ada catatan ketidakhadiran
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {resolvedPeriod.emptyText}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {visibleLogs.map((log) => {
                  const code = log.tidak_hadir[activeChild.id];
                  const meta = getStatusMeta(code);
                  const act = activityMap.get(log.activity_id);
                  const sch = scheduleMap.get(log.schedule_id);
                  const programId =
                    log.program_id ||
                    sch?.program_id ||
                    (act ? inferActivityProgramId(act) : '');
                  const program = programId
                    ? programMap.get(programId)
                    : undefined;
                  const subjectId = log.subject_id || sch?.subject_id;
                  const subject = subjectId
                    ? subjectMap.get(subjectId)
                    : undefined;
                  const sessionWeight =
                    log.jp_weight ||
                    (sch && act
                      ? getEffectiveScheduleWeight(
                          sch,
                          act,
                          resolvedConfig.score_settings
                        )
                      : act
                      ? getActivityDefaultWeight(
                          act,
                          resolvedConfig.score_settings
                        )
                      : sch?.jp_weight || 1);
                  const badgeLabel = formatAbsenceBadgeLabel(
                    code,
                    sessionWeight,
                    program?.counting_mode
                  );
                  const canShowJournal = program?.tampil_jurnal_wali === true;
                  const tlLabel =
                    program?.label_tindak_lanjut?.trim() || 'Tindak Lanjut / PR';
                  const teacherName =
                    log.guru_pengisi_nama ||
                    (users.length > 0
                      ? getUserName(users, log.guru_pengisi_id)
                      : 'Guru / Ustadz');
                  const teacherLabel = getActivityTeacherLabel(
                    log.activity_id,
                    resolvedConfig.score_settings,
                    activeChild.unit
                  );

                  return (
                    <div
                      key={log.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1 font-medium text-slate-700 tabular-nums">
                            <Calendar className="w-3.5 h-3.5 text-emerald-700" />
                            {formatIndonesianDate(log.tanggal)}
                          </span>
                          {act?.jam_mulai && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {act.jam_mulai} WIB
                              </span>
                            </>
                          )}
                          {program && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-emerald-700">
                                {program.nama}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="text-sm font-semibold text-slate-900">
                          {subject
                            ? `${act ? act.nama_kegiatan : log.activity_id} — ${subject.nama_mapel}`
                            : act
                            ? act.nama_kegiatan
                            : log.activity_id}
                        </div>

                        <div className="text-xs text-slate-500">
                          {teacherLabel} pengisi:{' '}
                          <span className="font-medium text-slate-700">
                            {teacherName}
                          </span>
                          {log.is_pengganti && (
                            <span className="text-sky-700"> (Pengganti)</span>
                          )}
                        </div>

                        {canShowJournal &&
                          (log.jurnal_materi?.trim() ||
                            log.jurnal_tindak_lanjut?.trim()) && (
                            <div className="rounded-lg bg-slate-50 border border-slate-200/70 px-3 py-2 text-xs space-y-0.5">
                              {log.jurnal_materi?.trim() && (
                                <div className="flex items-start gap-1.5 text-slate-700">
                                  <BookOpen className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                                  <span>
                                    <strong className="font-semibold text-slate-900">
                                      Materi:{' '}
                                    </strong>
                                    {log.jurnal_materi.trim()}
                                  </span>
                                </div>
                              )}
                              {log.jurnal_tindak_lanjut?.trim() && (
                                <div className="pl-5 text-slate-600">
                                  <strong className="font-semibold text-slate-800">
                                    {tlLabel}:{' '}
                                  </strong>
                                  {log.jurnal_tindak_lanjut.trim()}
                                </div>
                              )}
                            </div>
                          )}

                        {log.catatan && (
                          <div className="text-xs text-slate-600">
                            Catatan: {log.catatan}
                          </div>
                        )}
                      </div>

                      <div
                        className={`self-start shrink-0 px-3 py-1.5 rounded-lg border text-xs font-bold ${meta.borderClass} ${meta.textClass}`}
                      >
                        {badgeLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Frozen Historical Period Reports (strictly for selected child only) */}
          <StudentPeriodHistorySection
            studentId={activeChild.id}
            programs={resolvedConfig.programs}
            viewerMode="wali"
          />
        </>
      )}

      {/* Confirm Sign Out Modal (clears saved device session) */}
      {logoutConfirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setLogoutConfirmOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="wali-logout-title"
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2
                id="wali-logout-title"
                className="text-base font-bold text-slate-900"
              >
                Keluar dari Portal Wali?
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Data NIS &amp; PIN yang tersimpan di perangkat ini akan dihapus. Anda perlu memasukkannya lagi saat membuka laporan berikutnya.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setLogoutConfirmOpen(false)}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmExitPortal}
                className="min-h-[42px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                Ya, Keluar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Remove Single Child Modal */}
      {removeChildTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setRemoveChildTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="wali-remove-child-title"
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h2
                id="wali-remove-child-title"
                className="text-base font-bold text-slate-900"
              >
                Hapus {removeChildTarget.nama}?
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Santri dengan NIS <strong className="font-mono">{removeChildTarget.nis}</strong> akan dihapus dari daftar cepat di perangkat ini. Anda tetap bisa menambahkannya lagi kapan saja.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRemoveChildTarget(null)}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmRemoveChild}
                className="min-h-[42px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                Hapus
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
