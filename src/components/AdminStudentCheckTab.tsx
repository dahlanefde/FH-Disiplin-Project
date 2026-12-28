import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Database,
  FileDown,
  Info,
  Link2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  fetchMonthlyRecapsForRange,
  fetchStudentAbsenceLogs,
  getCachedMonthlyRecaps,
  getCachedStudentAbsenceLogs,
  MONTHLY_RECAP_RULES_SNIPPET,
  rebuildMonthlyRecap,
} from '../services/dataService';
import type {
  AbsenceValue,
  Activity,
  AttendanceLog,
  MasterConfigBundle,
  MonthlyRecapDoc,
  MonthlyRecapEntry,
  PendingAttendanceItem,
  Schedule,
  ScheduleOverride,
  Student,
  TargetType,
  UnitFilter,
  UnitType,
  UserProfile,
} from '../types';
import {
  buildStudentDisciplineWhatsApp,
  calculateBatchMultiProgramDisciplineMap,
  calculateStudentCombinedDiscipline,
  calculateStudentDisciplineStats,
  calculateStudentDisciplineTrend,
  calculateStudentPillarDiscipline,
  deriveDefaultPinWali,
  DISCIPLINE_CATEGORY_NOTE,
  filterByUnit,
  formatAbsenceBadgeLabel,
  getEffectiveScheduleStartTime,
  getProgramScoreColorClass,
  getStudentsTaughtByTeacher,
  getUserName,
} from '../utils/attendanceUtils';
import { DisciplineTrendCard } from './DisciplineTrendCard';
import { StudentPeriodHistorySection } from './StudentPeriodHistorySection';
import {
  enumerateMonthKeys,
  formatIndonesianDate,
  formatIndonesianMonth,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalMonthFolder,
  getLocalTimeString,
  getMonthEndDate,
  getTargetTypeLabel,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  createDefaultMasterConfig,
  extractAbsenceCode,
  getActivityDefaultWeight,
  getEffectiveScheduleWeight,
  getStudentGroupValue,
  inferActivityProgramId,
  normalizeAbsenceValue,
} from '../utils/masterConfigUtils';

interface AdminStudentCheckTabProps {
  currentUser: UserProfile;
  unitFilter: UnitFilter;
  students: Student[];
  activities: Activity[];
  schedules: Schedule[];
  users: UserProfile[];
  config?: MasterConfigBundle;
  overrides?: ScheduleOverride[];
  pendingQueue?: PendingAttendanceItem[];
  todayLogsBySchedule?: Record<string, AttendanceLog>;
  hasAuthoritativeTodayLogs?: boolean;
  onNotify: (message: string) => void;
}

type PeriodMode =
  | 'bulan_ini'
  | 'hari_ini'
  | 'pilih_bulan'
  | 'rentang'
  | 'tahun_ajaran';
type SearchByFilter = 'semua' | 'nama' | 'nis';
type StudentSortBy =
  | 'nama_asc'
  | 'disiplin_desc'
  | 'disiplin_asc'
  | 'tidak_hadir_desc'
  | 'alpha_desc';
type DisciplineQuickFilter =
  | 'semua'
  | 'ada_tidak_hadir'
  | 'ada_alpha'
  | 'izin_sakit'
  | 'sangat_baik'
  | 'baik'
  | 'cukup'
  | 'perlu_pembinaan'
  | 'sangat_perlu_pembinaan'
  | 'hadir_penuh';

const MAX_RECAP_RANGE_MONTHS = 12;

const DISCIPLINE_FILTER_LABELS: Record<DisciplineQuickFilter, string> = {
  semua: 'Semua Status',
  ada_tidak_hadir: 'Ada Tidak Hadir (A/I/S)',
  ada_alpha: 'Ada Alfa',
  izin_sakit: 'Izin / Sakit',
  sangat_baik: 'Sangat Baik (≥95%)',
  baik: 'Baik (90–94,9%)',
  cukup: 'Cukup (80–89,9%)',
  perlu_pembinaan: 'Perlu Pembinaan (70–79,9%)',
  sangat_perlu_pembinaan: 'Sangat Perlu Pembinaan (<70%)',
  hadir_penuh: 'Hadir Penuh (100%)',
};

export const AdminStudentCheckTab: React.FC<AdminStudentCheckTabProps> = ({
  currentUser,
  unitFilter,
  students,
  activities,
  schedules,
  users,
  config,
  overrides = [],
  pendingQueue = [],
  todayLogsBySchedule = {},
  hasAuthoritativeTodayLogs = false,
  onNotify,
}) => {
  const today = useMemo(() => getLocalDateString(), []);
  const [currentTime, setCurrentTime] = useState<string>(() =>
    getLocalTimeString()
  );
  const currentMonth = useMemo(() => getLocalMonthFolder(today), [today]);

  const resolvedConfig = useMemo<MasterConfigBundle>(
    () => config || createDefaultMasterConfig(students, activities),
    [config, students, activities]
  );

  const activePrograms = useMemo(
    () => (resolvedConfig.programs || []).filter((p) => p.aktif !== false),
    [resolvedConfig.programs]
  );

  const programMap = useMemo(
    () => new Map(resolvedConfig.programs.map((p) => [p.id, p])),
    [resolvedConfig.programs]
  );

  const subjectMap = useMemo(
    () => new Map((resolvedConfig.subjects || []).map((s) => [s.id, s])),
    [resolvedConfig.subjects]
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(getLocalTimeString());
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  const [programFilter, setProgramFilter] = useState<string>('semua');
  const [selectedAcademicPeriodId, setSelectedAcademicPeriodId] =
    useState<string>('');
  const [expandedSubjectProgramIds, setExpandedSubjectProgramIds] = useState<
    Record<string, boolean>
  >({});

  const [searchQuery, setSearchQuery] = useState('');
  const [searchBy, setSearchBy] = useState<SearchByFilter>('semua');
  const [classFilter, setClassFilter] = useState<string>('semua');
  const [sortBy, setSortBy] = useState<StudentSortBy>('nama_asc');
  const [disciplineFilter, setDisciplineFilter] =
    useState<DisciplineQuickFilter>('semua');
  const [showAllStudents, setShowAllStudents] = useState(false);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [showFormulaInfo, setShowFormulaInfo] = useState(false);
  const [showAllTaughtGroups, setShowAllTaughtGroups] = useState(false);

  // Synchronized Period Filter state (drives both student list and student detail)
  const [periodMode, setPeriodMode] = useState<PeriodMode>('bulan_ini');
  const [selectedDay, setSelectedDay] = useState<string>(today);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [rangeStart, setRangeStart] = useState<string>(`${currentMonth}-01`);
  const [rangeEnd, setRangeEnd] = useState<string>(today);
  const [detailShowAllHistory, setDetailShowAllHistory] = useState(false);

  const selectedProgramObj = useMemo(
    () => (programFilter !== 'semua' ? programMap.get(programFilter) : undefined),
    [programFilter, programMap]
  );

  // Academic periods matching the selected program (or active periods across programs)
  const availableAcademicPeriods = useMemo(() => {
    const all = resolvedConfig.academic_periods || [];
    if (programFilter !== 'semua') {
      return all.filter((p) => p.program_id === programFilter);
    }
    return all;
  }, [resolvedConfig.academic_periods, programFilter]);

  const availableAcademicPeriodSig = useMemo(
    () =>
      availableAcademicPeriods
        .map((p) => `${p.id}:${p.is_active ? '1' : '0'}`)
        .join(','),
    [availableAcademicPeriods]
  );

  useEffect(() => {
    if (programFilter === 'semua') {
      setSelectedAcademicPeriodId((prev) => (prev === '' ? prev : ''));
      return;
    }
    const stillValid = availableAcademicPeriods.some(
      (p) => p.id === selectedAcademicPeriodId
    );
    if (!stillValid) {
      const active =
        availableAcademicPeriods.find((p) => p.is_active) ||
        availableAcademicPeriods[0];
      const nextId = active?.id || '';
      setSelectedAcademicPeriodId((prev) => (prev === nextId ? prev : nextId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programFilter, availableAcademicPeriodSig, selectedAcademicPeriodId]);

  const activeAcademicPeriod = useMemo(
    () =>
      availableAcademicPeriods.find((p) => p.id === selectedAcademicPeriodId) ||
      availableAcademicPeriods.find((p) => p.is_active) ||
      null,
    [availableAcademicPeriods, selectedAcademicPeriodId]
  );

  const useProgramActivePeriods =
    periodMode === 'tahun_ajaran' && programFilter === 'semua';

  const resolvedPeriod = useMemo(() => {
    if (periodMode === 'tahun_ajaran') {
      if (programFilter !== 'semua' && activeAcademicPeriod) {
        const s = activeAcademicPeriod.tanggal_mulai || `${currentMonth}-01`;
        const eRaw = activeAcademicPeriod.tanggal_selesai || today;
        const e = eRaw > today ? today : eRaw;
        return {
          startDate: s <= e ? s : e,
          endDate: e,
          shortLabel: activeAcademicPeriod.nama,
          fullLabel: `${activeAcademicPeriod.nama} (${formatShortIndonesianDate(s)} – ${formatShortIndonesianDate(e)})`,
        };
      }
      // Combined across programs: span earliest active start to today
      const activeList = (resolvedConfig.academic_periods || []).filter(
        (p) => p.is_active && p.tanggal_mulai
      );
      if (activeList.length > 0) {
        const earliestStart = activeList.reduce(
          (min, item) => (item.tanggal_mulai < min ? item.tanggal_mulai : min),
          activeList[0].tanggal_mulai
        );
        const latestEndRaw = activeList.reduce(
          (max, item) =>
            item.tanggal_selesai > max ? item.tanggal_selesai : max,
          activeList[0].tanggal_selesai
        );
        const boundedEnd = latestEndRaw > today ? today : latestEndRaw;
        return {
          startDate: earliestStart <= boundedEnd ? earliestStart : boundedEnd,
          endDate: boundedEnd,
          shortLabel: 'Tahun Ajaran Aktif',
          fullLabel: 'Tahun Ajaran Aktif (Per Program)',
        };
      }
    }

    if (periodMode === 'hari_ini') {
      const safeDay = selectedDay || today;
      const isToday = safeDay === today;
      return {
        startDate: safeDay,
        endDate: safeDay,
        shortLabel: isToday ? 'Hari Ini' : formatShortIndonesianDate(safeDay),
        fullLabel: isToday
          ? `Hari Ini (${formatShortIndonesianDate(safeDay)})`
          : formatIndonesianDate(safeDay),
      };
    }

    if (periodMode === 'pilih_bulan') {
      const safeMonth =
        /^[0-9]{4}-[0-9]{2}$/.test(selectedMonth) ? selectedMonth : currentMonth;
      const monthEnd = getMonthEndDate(safeMonth);
      return {
        startDate: `${safeMonth}-01`,
        endDate: monthEnd > today ? today : monthEnd,
        shortLabel: formatIndonesianMonth(safeMonth),
        fullLabel: formatIndonesianMonth(safeMonth),
      };
    }

    if (periodMode === 'rentang') {
      const a = rangeStart || `${currentMonth}-01`;
      const b = rangeEnd || today;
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
        fullLabel: label,
      };
    }

    // Default: bulan_ini
    return {
      startDate: `${currentMonth}-01`,
      endDate: today,
      shortLabel: formatIndonesianMonth(currentMonth),
      fullLabel: `Bulan Ini (${formatIndonesianMonth(currentMonth)})`,
    };
  }, [
    periodMode,
    programFilter,
    activeAcademicPeriod,
    resolvedConfig.academic_periods,
    selectedDay,
    selectedMonth,
    rangeStart,
    rangeEnd,
    today,
    currentMonth,
  ]);

  const activeMonthKeys = useMemo(
    () => enumerateMonthKeys(resolvedPeriod.startDate, resolvedPeriod.endDate),
    [resolvedPeriod.startDate, resolvedPeriod.endDate]
  );
  const activeMonthKeysSig = activeMonthKeys.join(',');
  const exceedsRangeLimit = activeMonthKeys.length > MAX_RECAP_RANGE_MONTHS;

  const recapReadProgramIds = useMemo(() => {
    if (programFilter !== 'semua') return [programFilter];
    return activePrograms.map((p) => p.id);
  }, [programFilter, activePrograms]);
  const recapReadProgramIdsSig = recapReadProgramIds.join(',');

  const recapReadUnits = useMemo<UnitType[]>(
    () => (unitFilter === 'semua' ? ['putra', 'putri'] : [unitFilter]),
    [unitFilter]
  );
  const recapReadUnitsSig = recapReadUnits.join(',');

  const [recapsByMonth, setRecapsByMonth] = useState<
    Record<string, MonthlyRecapDoc>
  >(() =>
    getCachedMonthlyRecaps([currentMonth], {
      programIds: recapReadProgramIds,
      units: recapReadUnits,
    })
  );
  const [missingMonths, setMissingMonths] = useState<string[]>([]);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [offlineMissing, setOfflineMissing] = useState(false);
  const [isLocalRecap, setIsLocalRecap] = useState(false);
  const [latestRecapUpdatedAt, setLatestRecapUpdatedAt] = useState<string>(
    () =>
      getCachedMonthlyRecaps([currentMonth], {
        programIds: recapReadProgramIds,
        units: recapReadUnits,
      })[currentMonth]?.updated_at || ''
  );
  const [loadingRecap, setLoadingRecap] = useState(false);
  const [rebuildingRecap, setRebuildingRecap] = useState(false);

  const [rawLogs, setRawLogs] = useState<AttendanceLog[]>([]);
  const [rawLogsStudentId, setRawLogsStudentId] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [copiedWa, setCopiedWa] = useState(false);
  const [waFallbackText, setWaFallbackText] = useState<string | null>(null);

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const scheduleMap = useMemo(
    () => new Map(schedules.map((s) => [s.id, s])),
    [schedules]
  );

  const isAdmin = currentUser.role === 'admin';

  // Determine base student pool strictly from local cache (0 Firestore reads):
  // - Admin: all active students filtered by selected Unit
  // - Guru: ONLY active students belonging to classes/groups taught by this teacher
  const { scopedStudents, taughtGroups } = useMemo(() => {
    if (isAdmin) {
      return {
        scopedStudents: filterByUnit(
          students.filter((s) => s.status_aktif !== false),
          unitFilter
        ),
        taughtGroups: [] as string[],
      };
    }
    const result = getStudentsTaughtByTeacher(
      students,
      activities,
      schedules,
      currentUser.uid
    );
    return {
      scopedStudents: result.students,
      taughtGroups: result.taughtGroups,
    };
  }, [isAdmin, students, activities, schedules, currentUser.uid, unitFilter]);

  // Build class/group filter options strictly from local cache (0 Firestore reads),
  // supporting both built-in and custom group categories via getStudentGroupValue.
  const classFilterGroups = useMemo(() => {
    const categories =
      resolvedConfig.group_categories && resolvedConfig.group_categories.length > 0
        ? resolvedConfig.group_categories
        : [
            { id: 'kelas_formal', nama: getTargetTypeLabel('kelas_formal') },
            { id: 'kelas_madin', nama: getTargetTypeLabel('kelas_madin') },
            {
              id: 'kelompok_belajar',
              nama: getTargetTypeLabel('kelompok_belajar'),
            },
          ];

    const categoryLabelMap = new Map<string, string>(
      categories.map((c) => [c.id, c.nama])
    );
    const orderedIds = categories.map((c) => c.id);
    const buckets: Record<string, Map<string, string>> = {};
    for (const id of orderedIds) {
      buckets[id] = new Map();
    }

    const addValue = (catId: string, rawVal: string) => {
      const clean = rawVal.trim();
      if (!clean || clean === '-') return;
      if (!buckets[catId]) {
        buckets[catId] = new Map();
        orderedIds.push(catId);
        if (!categoryLabelMap.has(catId)) {
          categoryLabelMap.set(catId, getTargetTypeLabel(catId as TargetType));
        }
      }
      const norm = clean.toLowerCase();
      if (!buckets[catId].has(norm)) {
        buckets[catId].set(norm, clean);
      }
    };

    if (isAdmin) {
      for (const st of scopedStudents) {
        for (const catId of orderedIds) {
          const val = getStudentGroupValue(st, catId);
          if (Array.isArray(val)) {
            for (const item of val) {
              addValue(catId, item);
            }
          } else if (val) {
            addValue(catId, val);
          }
        }
      }
    } else {
      for (const sch of schedules) {
        if (sch.guru_utama_id !== currentUser.uid) continue;
        const act = activityMap.get(sch.activity_id);
        if (!act) continue;
        const catId =
          sch.target_category_id || act.target_category_id || act.tipe_target;
        addValue(catId, sch.target_grup);
      }
    }

    return orderedIds
      .map((catId) => ({
        type: catId,
        label:
          categoryLabelMap.get(catId) ||
          getTargetTypeLabel(catId as TargetType),
        options: Array.from((buckets[catId] || new Map()).entries())
          .map(([norm, name]) => ({
            key: `${catId}::${norm}`,
            name,
          }))
          .sort((a, b) => a.name.localeCompare(b.name, 'id', { numeric: true })),
      }))
      .filter((g) => g.options.length > 0);
  }, [
    isAdmin,
    scopedStudents,
    schedules,
    activityMap,
    currentUser.uid,
    resolvedConfig.group_categories,
  ]);

  const classFilterKeysSig = useMemo(
    () =>
      classFilterGroups
        .flatMap((g) => g.options.map((opt) => opt.key))
        .join(','),
    [classFilterGroups]
  );

  // Reset classFilter if it is no longer valid (e.g. unitFilter changed)
  useEffect(() => {
    if (classFilter === 'semua') return;
    const stillExists = classFilterGroups.some((g) =>
      g.options.some((opt) => opt.key === classFilter)
    );
    if (!stillExists) {
      setClassFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classFilter, classFilterKeysSig]);

  // Whenever the synced period filter changes, switch detail panel back to synced mode
  // and refresh currentTime so "Hari Ini" always evaluates against the latest minute.
  useEffect(() => {
    setDetailShowAllHistory((prev) => (prev ? false : prev));
    setCurrentTime((prev) => {
      const next = getLocalTimeString();
      return prev === next ? prev : next;
    });
  }, [periodMode, selectedDay, selectedMonth, rangeStart, rangeEnd]);

  const periodShortLabelRef = useRef(resolvedPeriod.shortLabel);
  useEffect(() => {
    periodShortLabelRef.current = resolvedPeriod.shortLabel;
  }, [resolvedPeriod.shortLabel]);

  // Load dual-read monthly recaps ONLY when activeMonthKeys, programFilter, or unitFilter changes
  const loadRecapsForActivePeriod = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) {
        setCurrentTime(getLocalTimeString());
      }
      if (exceedsRangeLimit || activeMonthKeys.length === 0) {
        setLoadingRecap(false);
        return;
      }

      const readOpts = {
        programIds: recapReadProgramIds,
        units: recapReadUnits,
      };

      // Immediately seed from multi-month local cache for instant switching
      if (!forceRefresh) {
        const cached = getCachedMonthlyRecaps(activeMonthKeys, readOpts);
        if (Object.keys(cached).length > 0) {
          setRecapsByMonth((prev) => ({ ...prev, ...cached }));
        }
      }

      setLoadingRecap(true);
      try {
        const res = await fetchMonthlyRecapsForRange(activeMonthKeys, {
          forceRefresh,
          ...readOpts,
        });
        setRecapsByMonth((prev) => ({ ...prev, ...res.recapsByMonth }));
        setMissingMonths(res.missingMonths);
        setPermissionDenied(res.permissionDenied);
        setOfflineMissing(res.offlineMissing);
        setIsLocalRecap(res.isLocalMode);
        setLatestRecapUpdatedAt(res.latestUpdatedAt);

        if (forceRefresh) {
          if (res.permissionDenied) {
            onNotify(
              'Izin koleksi monthly_recaps belum aktif di Firebase Console.'
            );
          } else if (res.offlineMissing) {
            onNotify(
              'Perangkat sedang offline. Rekap bulan yang dipilih belum tersimpan di cache perangkat.'
            );
          } else if (res.missingMonths.length > 0) {
            onNotify(
              `Rekap untuk ${res.missingMonths
                .map(formatIndonesianMonth)
                .join(', ')} belum dibuat. Admin dapat membangunnya lewat tombol Bangun Rekap.`
            );
          } else if (res.hasAnyServer || res.isLocalMode) {
            onNotify(
              `Rekap kedisiplinan periode ${periodShortLabelRef.current} berhasil diperbarui.`
            );
          }
        }
      } finally {
        setLoadingRecap(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeMonthKeysSig,
      recapReadProgramIdsSig,
      recapReadUnitsSig,
      exceedsRangeLimit,
      onNotify,
    ]
  );

  useEffect(() => {
    loadRecapsForActivePeriod(false);
  }, [loadRecapsForActivePeriod]);

  const handleRebuildRecap = async (targetMonths?: string[]) => {
    const monthsToBuild =
      targetMonths && targetMonths.length > 0 ? targetMonths : activeMonthKeys;
    if (monthsToBuild.length === 0 || monthsToBuild.length > MAX_RECAP_RANGE_MONTHS) {
      return;
    }

    setRebuildingRecap(true);
    try {
      let totalScanned = 0;
      let anyDenied = false;
      const builtMap: Record<string, MonthlyRecapDoc> = {};
      let latestUpdated = latestRecapUpdatedAt;

      for (const mk of monthsToBuild) {
        const res = await rebuildMonthlyRecap(mk, { activities, schedules });
        builtMap[mk] = res.recap;
        totalScanned += res.scannedLogs;
        if (res.permissionDenied) anyDenied = true;
        if (res.recap.updated_at && res.recap.updated_at > latestUpdated) {
          latestUpdated = res.recap.updated_at;
        }
      }

      setRecapsByMonth((prev) => ({ ...prev, ...builtMap }));
      setMissingMonths((prev) =>
        prev.filter((m) => !Object.prototype.hasOwnProperty.call(builtMap, m))
      );
      setLatestRecapUpdatedAt(latestUpdated);

      if (anyDenied) {
        setPermissionDenied(true);
        onNotify(
          `Rekap ditampilkan lokal (${totalScanned} log), tetapi penyimpanan ke server butuh pembaruan Firestore Rules.`
        );
      } else {
        setPermissionDenied(false);
        const monthText =
          monthsToBuild.length === 1
            ? formatIndonesianMonth(monthsToBuild[0])
            : `${monthsToBuild.length} bulan`;
        onNotify(
          `Rekap ${monthText} berhasil dibangun dari ${totalScanned} log absensi.`
        );
      }
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal membangun rekap bulanan.'
      );
    } finally {
      setRebuildingRecap(false);
    }
  };

  const handleCopyRecapRules = async () => {
    try {
      await navigator.clipboard.writeText(MONTHLY_RECAP_RULES_SNIPPET);
      onNotify(
        'Cuplikan Firestore Rules untuk monthly_recaps berhasil disalin.'
      );
    } catch {
      setWaFallbackText(MONTHLY_RECAP_RULES_SNIPPET);
    }
  };

  // Combine recaps across all activeMonthKeys + overlay live today logs in memory + pending offline queue (0 extra reads)
  const mergedRecapLogs = useMemo<Record<string, MonthlyRecapEntry> | null>(() => {
    if (exceedsRangeLimit || activeMonthKeys.length === 0) {
      return null;
    }

    const monthKeySet = new Set(activeMonthKeys);
    const availableRecaps = activeMonthKeys
      .map((mk) => recapsByMonth[mk])
      .filter((doc): doc is MonthlyRecapDoc => Boolean(doc));

    const todayLogsInRange = monthKeySet.has(currentMonth)
      ? Object.values(todayLogsBySchedule).filter(
          (log) => Boolean(log) && log.tanggal === today
        )
      : [];

    const rangePending = pendingQueue.filter((item) =>
      monthKeySet.has(getLocalMonthFolder(item.payload.tanggal))
    );

    if (
      availableRecaps.length === 0 &&
      todayLogsInRange.length === 0 &&
      rangePending.length === 0
    ) {
      return null;
    }

    const merged: Record<string, MonthlyRecapEntry> = {};
    for (const recap of availableRecaps) {
      for (const [logId, entry] of Object.entries(recap.logs || {})) {
        merged[logId] = entry;
      }
    }

    // If Admin already has the complete authoritative list of today's attendance_logs
    // in memory, prune any stale today entries from monthly_recaps that were reset/deleted.
    if (hasAuthoritativeTodayLogs && monthKeySet.has(currentMonth)) {
      const liveTodayIds = new Set(todayLogsInRange.map((l) => l.id));
      for (const [logId, entry] of Object.entries(merged)) {
        if (entry.t === today && !liveTodayIds.has(logId)) {
          delete merged[logId];
        }
      }
    }

    // Overlay live today logs already fetched in Pantauan Admin / Jadwal Guru (0 extra reads)
    for (const log of todayLogsInRange) {
      const cleanN: Record<string, AbsenceValue> = {};
      for (const [sid, rawCode] of Object.entries(log.tidak_hadir || {})) {
        const normalized = normalizeAbsenceValue(rawCode);
        if (normalized) {
          cleanN[sid] = normalized;
        }
      }
      if (Object.keys(cleanN).length > 0) {
        merged[log.id] = {
          t: log.tanggal,
          a: log.activity_id,
          s: log.schedule_id,
          ...(log.program_id ? { p: log.program_id } : {}),
          ...(log.jp_weight ? { w: log.jp_weight } : {}),
          n: cleanN,
        };
      } else {
        delete merged[log.id];
      }
    }

    // Overlay unsynced local offline queue with highest precedence
    for (const item of rangePending) {
      const cleanN: Record<string, AbsenceValue> = {};
      for (const [sid, rawCode] of Object.entries(
        item.payload.tidak_hadir || {}
      )) {
        const normalized = normalizeAbsenceValue(rawCode);
        if (normalized) {
          cleanN[sid] = normalized;
        }
      }
      if (Object.keys(cleanN).length > 0) {
        merged[item.id] = {
          t: item.payload.tanggal,
          a: item.payload.activity_id,
          s: item.payload.schedule_id,
          ...(item.payload.program_id ? { p: item.payload.program_id } : {}),
          ...(item.payload.jp_weight ? { w: item.payload.jp_weight } : {}),
          n: cleanN,
        };
      } else {
        delete merged[item.id];
      }
    }
    return merged;
  }, [
    exceedsRangeLimit,
    activeMonthKeys,
    recapsByMonth,
    currentMonth,
    todayLogsBySchedule,
    hasAuthoritativeTodayLogs,
    today,
    pendingQueue,
  ]);

  const hasRecapData = mergedRecapLogs !== null;

  // Batch-calculate multi-program weighted discipline stats for the active period across all scoped students (0 extra reads)
  const multiStatsByStudent = useMemo(() => {
    if (!mergedRecapLogs) return null;
    return calculateBatchMultiProgramDisciplineMap({
      students: scopedStudents,
      config: resolvedConfig,
      recapLogs: mergedRecapLogs,
      activities,
      schedules,
      overrides,
      programFilter,
      startDate: resolvedPeriod.startDate,
      endDate: resolvedPeriod.endDate,
      useProgramActivePeriods,
      today,
      currentTime,
      todayLogsBySchedule,
    });
  }, [
    mergedRecapLogs,
    scopedStudents,
    resolvedConfig,
    activities,
    schedules,
    overrides,
    programFilter,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    useProgramActivePeriods,
    today,
    currentTime,
    todayLogsBySchedule,
  ]);

  // Reset pagination expansion when filters or sort change
  useEffect(() => {
    setShowAllStudents((prev) => (prev ? false : prev));
  }, [
    searchQuery,
    searchBy,
    classFilter,
    programFilter,
    selectedAcademicPeriodId,
    sortBy,
    disciplineFilter,
    unitFilter,
    periodMode,
    selectedDay,
    selectedMonth,
    rangeStart,
    rangeEnd,
  ]);

  // Instant search + program + class + discipline filter + sort strictly in memory (0 Firestore reads)
  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let filterType: string | null = null;
    let filterValueNorm = '';
    if (classFilter !== 'semua') {
      const sepIdx = classFilter.indexOf('::');
      if (sepIdx > 0) {
        filterType = classFilter.slice(0, sepIdx);
        filterValueNorm = classFilter.slice(sepIdx + 2);
      }
    }

    const filtered = scopedStudents.filter((s) => {
      if (filterType) {
        const rawGroupVal = getStudentGroupValue(s, filterType);
        if (Array.isArray(rawGroupVal)) {
          if (
            !rawGroupVal.some((v) => v.trim().toLowerCase() === filterValueNorm)
          ) {
            return false;
          }
        } else if (rawGroupVal.trim().toLowerCase() !== filterValueNorm) {
          return false;
        }
      }

      if (programFilter !== 'semua' && multiStatsByStudent) {
        const st = multiStatsByStudent.get(s.id);
        if (!st || !st.followedProgramIds.includes(programFilter)) {
          return false;
        }
      }

      if (disciplineFilter !== 'semua' && multiStatsByStudent) {
        const st = multiStatsByStudent.get(s.id);
        if (disciplineFilter === 'ada_tidak_hadir') {
          if (!st || st.absentEvents <= 0) return false;
        } else if (disciplineFilter === 'ada_alpha') {
          if (!st || st.alfaWeight <= 0) return false;
        } else if (disciplineFilter === 'izin_sakit') {
          if (!st || st.izinWeight + st.sakitWeight <= 0) return false;
        } else if (disciplineFilter === 'sangat_baik') {
          if (!st || st.predikat !== 'Sangat Baik') {
            return false;
          }
        } else if (disciplineFilter === 'baik') {
          if (!st || st.predikat !== 'Baik') {
            return false;
          }
        } else if (disciplineFilter === 'cukup') {
          if (!st || st.predikat !== 'Cukup') {
            return false;
          }
        } else if (disciplineFilter === 'perlu_pembinaan') {
          if (!st || st.predikat !== 'Perlu Pembinaan') {
            return false;
          }
        } else if (disciplineFilter === 'sangat_perlu_pembinaan') {
          if (!st || st.predikat !== 'Sangat Perlu Pembinaan') {
            return false;
          }
        } else if (disciplineFilter === 'hadir_penuh') {
          if (
            !st ||
            st.score !== 100 ||
            st.absentEvents > 0 ||
            st.isSakitOnlyPerfect
          ) {
            return false;
          }
        }
      }

      if (!q) return true;
      const nis = (s.nis || '').toLowerCase();
      const nisLama = (s.nis_lama || '').toLowerCase();
      const nama = s.nama.toLowerCase();
      if (searchBy === 'nis') return nis.includes(q) || nisLama.includes(q);
      if (searchBy === 'nama') return nama.includes(q);
      const customGroupsMatch = s.groups
        ? Object.values(s.groups).some((v) =>
            Array.isArray(v)
              ? v.some((x) => x.toLowerCase().includes(q))
              : String(v || '').toLowerCase().includes(q)
          )
        : false;
      return (
        nis.includes(q) ||
        nisLama.includes(q) ||
        nama.includes(q) ||
        s.kelas_formal.toLowerCase().includes(q) ||
        s.kelas_madin.toLowerCase().includes(q) ||
        s.kelompok_belajar.toLowerCase().includes(q) ||
        customGroupsMatch
      );
    });

    if (sortBy === 'nama_asc' || !multiStatsByStudent) {
      return filtered.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
    }

    return filtered.sort((a, b) => {
      const sa = multiStatsByStudent.get(a.id);
      const sb = multiStatsByStudent.get(b.id);
      const pa = sa?.score ?? null;
      const pb = sb?.score ?? null;

      if (sortBy === 'tidak_hadir_desc') {
        const absDiff = (sb?.absentEvents || 0) - (sa?.absentEvents || 0);
        if (absDiff !== 0) return absDiff;
        const alphaDiff = (sb?.alfaWeight || 0) - (sa?.alfaWeight || 0);
        if (alphaDiff !== 0) return alphaDiff;
        if (pa === null && pb !== null) return 1;
        if (pb === null && pa !== null) return -1;
        if (pa !== null && pb !== null && pa !== pb) return pa - pb;
        return a.nama.localeCompare(b.nama, 'id');
      }

      if (sortBy === 'alpha_desc') {
        const alphaDiff = (sb?.alfaWeight || 0) - (sa?.alfaWeight || 0);
        if (alphaDiff !== 0) return alphaDiff;
        const absDiff = (sb?.absentEvents || 0) - (sa?.absentEvents || 0);
        if (absDiff !== 0) return absDiff;
        if (pa === null && pb !== null) return 1;
        if (pb === null && pa !== null) return -1;
        if (pa !== null && pb !== null && pa !== pb) return pa - pb;
        return a.nama.localeCompare(b.nama, 'id');
      }

      if (pa === null && pb === null) {
        return a.nama.localeCompare(b.nama, 'id');
      }
      if (pa === null) return 1;
      if (pb === null) return -1;

      if (sortBy === 'disiplin_desc') {
        if (pb !== pa) return pb - pa;
        const alphaDiff = (sa?.alfaWeight || 0) - (sb?.alfaWeight || 0);
        if (alphaDiff !== 0) return alphaDiff;
        const absDiff = (sa?.absentEvents || 0) - (sb?.absentEvents || 0);
        if (absDiff !== 0) return absDiff;
        return a.nama.localeCompare(b.nama, 'id');
      }

      if (pa !== pb) return pa - pb;
      const alphaDiff = (sb?.alfaWeight || 0) - (sa?.alfaWeight || 0);
      if (alphaDiff !== 0) return alphaDiff;
      const absDiff = (sb?.absentEvents || 0) - (sa?.absentEvents || 0);
      if (absDiff !== 0) return absDiff;
      return a.nama.localeCompare(b.nama, 'id');
    });
  }, [
    scopedStudents,
    searchQuery,
    searchBy,
    classFilter,
    programFilter,
    disciplineFilter,
    sortBy,
    multiStatsByStudent,
  ]);

  const displayedStudents = useMemo(
    () => (showAllStudents ? filteredStudents : filteredStudents.slice(0, 80)),
    [filteredStudents, showAllStudents]
  );

  const selectedStudent = useMemo(
    () => scopedStudents.find((s) => s.id === selectedStudentId) || null,
    [scopedStudents, selectedStudentId]
  );

  const selectedStudentIndex = useMemo(
    () =>
      selectedStudentId
        ? filteredStudents.findIndex((s) => s.id === selectedStudentId)
        : -1,
    [filteredStudents, selectedStudentId]
  );

  const prevStudent =
    selectedStudentIndex > 0
      ? filteredStudents[selectedStudentIndex - 1]
      : null;

  const nextStudent =
    selectedStudentIndex >= 0 &&
    selectedStudentIndex < filteredStudents.length - 1
      ? filteredStudents[selectedStudentIndex + 1]
      : null;

  const handleSelectStudent = useCallback((studentId: string) => {
    setSelectedStudentId(studentId);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const scopedStudentIdsSig = useMemo(
    () => scopedStudents.map((s) => s.id).join(','),
    [scopedStudents]
  );

  // Clear selection if student falls outside current scope/unit filter
  useEffect(() => {
    if (
      selectedStudentId &&
      !scopedStudents.some((s) => s.id === selectedStudentId)
    ) {
      setSelectedStudentId((prev) => (prev === null ? prev : null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStudentId, scopedStudentIdsSig]);

  const loadStudentHistory = useCallback(
    async (studentId: string, forceRefresh = false) => {
      setLoadingLogs(true);
      setErrorMsg(null);
      try {
        const logs = await fetchStudentAbsenceLogs(studentId, { forceRefresh });
        setRawLogs(logs);
        setRawLogsStudentId(studentId);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal mengambil riwayat ketidakhadiran santri.'
        );
        setRawLogs([]);
        setRawLogsStudentId(null);
      } finally {
        setLoadingLogs(false);
      }
    },
    []
  );

  // Zero-read detail strategy:
  // 1. Reuse 10-minute per-student cache immediately if present (0 reads).
  // 2. In active period mode with available monthly recaps, synthesize detail directly from mergedRecapLogs (0 reads).
  // 3. Only query Firestore when user opens "Semua Riwayat", recap is missing/exceeds range, or user clicks "Muat Catatan".
  const needsServerDetail = useMemo(() => {
    if (!selectedStudentId) return false;
    if (detailShowAllHistory) return true;
    if (exceedsRangeLimit || missingMonths.length > 0) return true;
    if (!loadingRecap && mergedRecapLogs === null) return true;
    return false;
  }, [
    selectedStudentId,
    detailShowAllHistory,
    exceedsRangeLimit,
    missingMonths.length,
    loadingRecap,
    mergedRecapLogs,
  ]);

  useEffect(() => {
    if (!selectedStudentId) {
      setRawLogs((prev) => (prev.length === 0 ? prev : []));
      setRawLogsStudentId((prev) => (prev === null ? prev : null));
      setErrorMsg((prev) => (prev === null ? prev : null));
      setLoadingLogs((prev) => (prev ? false : prev));
      return;
    }

    // Already loaded in state for this student
    if (rawLogsStudentId === selectedStudentId) {
      return;
    }

    // Check bounded 10-minute on-device cache first (0 reads)
    const cached = getCachedStudentAbsenceLogs(selectedStudentId);
    if (cached !== null) {
      setRawLogs(cached);
      setRawLogsStudentId((prev) =>
        prev === selectedStudentId ? prev : selectedStudentId
      );
      setErrorMsg((prev) => (prev === null ? prev : null));
      setLoadingLogs((prev) => (prev ? false : prev));
      return;
    }

    // Clear previous student's server logs
    setRawLogs((prev) => (prev.length === 0 ? prev : []));
    setRawLogsStudentId((prev) => (prev === null ? prev : null));
    setErrorMsg((prev) => (prev === null ? prev : null));

    if (needsServerDetail) {
      loadStudentHistory(selectedStudentId, false);
    } else {
      setLoadingLogs((prev) => (prev ? false : prev));
    }
  }, [
    selectedStudentId,
    rawLogsStudentId,
    needsServerDetail,
    loadStudentHistory,
  ]);

  // Zero-read synthesized logs from mergedRecapLogs for the selected student
  const recapDerivedLogs = useMemo<AttendanceLog[]>(() => {
    if (!selectedStudent || !mergedRecapLogs) return [];
    const results: AttendanceLog[] = [];
    for (const [logId, entry] of Object.entries(mergedRecapLogs)) {
      const code = entry.n?.[selectedStudent.id];
      if (!code) continue;
      const sch = scheduleMap.get(entry.s);
      const scheduledTeacherId = sch?.guru_utama_id || '';
      results.push({
        id: logId,
        tanggal: entry.t,
        activity_id: entry.a,
        schedule_id: entry.s,
        target_grup: sch?.target_grup || '',
        unit: sch?.unit,
        program_id: entry.p || sch?.program_id,
        subject_id: sch?.subject_id,
        jp_weight: entry.w || sch?.jp_weight,
        guru_terjadwal_id: scheduledTeacherId,
        guru_pengisi_id: scheduledTeacherId,
        is_pengganti: false,
        alasan_ganti: '',
        tidak_hadir: { [selectedStudent.id]: code },
        absent_ids: [selectedStudent.id],
        catatan: '',
        foto_url: '',
        foto_thumb: '',
        waktu_kirim: '',
      });
    }
    return results.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }, [selectedStudent, mergedRecapLogs, scheduleMap]);

  const hasServerLogsForSelected = Boolean(
    selectedStudent && rawLogsStudentId === selectedStudent.id
  );
  const effectiveDetailLogs = hasServerLogsForSelected
    ? rawLogs
    : recapDerivedLogs;
  const isUsingRecapDetail = Boolean(
    selectedStudent && !hasServerLogsForSelected && mergedRecapLogs !== null
  );

  // Filter logs by synchronized active period + program filter (or "Semua Riwayat")
  const visibleLogs = useMemo(() => {
    if (!selectedStudent) return [];
    return effectiveDetailLogs.filter((log) => {
      const hasStatus = Boolean(
        log.tidak_hadir &&
          Object.prototype.hasOwnProperty.call(log.tidak_hadir, selectedStudent.id)
      );
      if (!hasStatus) return false;
      if (programFilter !== 'semua') {
        const sch = scheduleMap.get(log.schedule_id);
        const act = activityMap.get(log.activity_id);
        const logProg =
          log.program_id?.trim() ||
          sch?.program_id?.trim() ||
          (act ? inferActivityProgramId(act) : 'ponpes');
        if (logProg !== programFilter) return false;
      }
      if (detailShowAllHistory) return true;
      return (
        log.tanggal >= resolvedPeriod.startDate &&
        log.tanggal <= resolvedPeriod.endDate
      );
    });
  }, [
    effectiveDetailLogs,
    selectedStudent,
    programFilter,
    scheduleMap,
    activityMap,
    detailShowAllHistory,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
  ]);

  // Multi-program weighted discipline detail (0 extra reads)
  const combinedDetail = useMemo(() => {
    if (!selectedStudent) return null;
    const minLogDate = effectiveDetailLogs.reduce(
      (min, l) => (l.tanggal && l.tanggal < min ? l.tanggal : min),
      `${currentMonth}-01`
    );
    return calculateStudentCombinedDiscipline({
      student: selectedStudent,
      config: resolvedConfig,
      logs: effectiveDetailLogs,
      activities,
      schedules,
      overrides,
      startDate: detailShowAllHistory ? minLogDate : resolvedPeriod.startDate,
      endDate: detailShowAllHistory ? today : resolvedPeriod.endDate,
      useProgramActivePeriods:
        !detailShowAllHistory && useProgramActivePeriods,
      today,
      currentTime,
      todayLogsBySchedule,
    });
  }, [
    selectedStudent,
    resolvedConfig,
    effectiveDetailLogs,
    activities,
    schedules,
    overrides,
    detailShowAllHistory,
    currentMonth,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    useProgramActivePeriods,
    today,
    currentTime,
    todayLogsBySchedule,
  ]);

  const activeProgramDetailStats = useMemo(() => {
    if (!combinedDetail || programFilter === 'semua') return null;
    return (
      combinedDetail.allPrograms.find((p) => p.program.id === programFilter) ||
      null
    );
  }, [combinedDetail, programFilter]);

  // Pillar-based combined discipline detail (used when programFilter === 'semua')
  const pillarDetail = useMemo(() => {
    if (!selectedStudent) return null;
    const minLogDate = effectiveDetailLogs.reduce(
      (min, l) => (l.tanggal && l.tanggal < min ? l.tanggal : min),
      `${currentMonth}-01`
    );
    return calculateStudentPillarDiscipline({
      student: selectedStudent,
      config: resolvedConfig,
      logs: effectiveDetailLogs,
      activities,
      schedules,
      overrides,
      startDate: detailShowAllHistory ? minLogDate : resolvedPeriod.startDate,
      endDate: detailShowAllHistory ? today : resolvedPeriod.endDate,
      useProgramActivePeriods:
        !detailShowAllHistory && useProgramActivePeriods,
      today,
      currentTime,
      todayLogsBySchedule,
    });
  }, [
    selectedStudent,
    resolvedConfig,
    effectiveDetailLogs,
    activities,
    schedules,
    overrides,
    detailShowAllHistory,
    currentMonth,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    useProgramActivePeriods,
    today,
    currentTime,
    todayLogsBySchedule,
  ]);

  // Keep legacy stats for PDF & WA report export backward-compatibility
  const disciplineStats = useMemo(() => {
    if (!selectedStudent) return null;
    return calculateStudentDisciplineStats({
      student: selectedStudent,
      logs: effectiveDetailLogs,
      activities,
      schedules,
      overrides,
      period: detailShowAllHistory ? 'semua' : 'bulan_ini',
      startDate: detailShowAllHistory ? undefined : resolvedPeriod.startDate,
      endDate: detailShowAllHistory ? undefined : resolvedPeriod.endDate,
      today,
      currentTime,
      todayLogsBySchedule,
    });
  }, [
    selectedStudent,
    effectiveDetailLogs,
    activities,
    schedules,
    overrides,
    detailShowAllHistory,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    today,
    currentTime,
    todayLogsBySchedule,
  ]);

  const disciplineTrend = useMemo(() => {
    if (!selectedStudent || detailShowAllHistory || periodMode === 'hari_ini') {
      return null;
    }
    if (!resolvedPeriod.startDate || !resolvedPeriod.endDate) return null;
    return calculateStudentDisciplineTrend({
      student: selectedStudent,
      logs: effectiveDetailLogs,
      activities,
      schedules,
      overrides,
      startDate: resolvedPeriod.startDate,
      endDate: resolvedPeriod.endDate,
      today,
      currentTime,
      todayLogsBySchedule,
      programId: programFilter,
      program: selectedProgramObj,
      programs: resolvedConfig.programs,
      scoreSettings: resolvedConfig.score_settings,
    });
  }, [
    selectedStudent,
    detailShowAllHistory,
    periodMode,
    effectiveDetailLogs,
    activities,
    schedules,
    overrides,
    resolvedPeriod.startDate,
    resolvedPeriod.endDate,
    today,
    currentTime,
    todayLogsBySchedule,
    programFilter,
    selectedProgramObj,
    resolvedConfig.programs,
    resolvedConfig.score_settings,
  ]);

  // Compute summary counts matching selected Lembaga (native unit) or combined Pillars (uniform bobot)
  const summary = useMemo(() => {
    if (activeProgramDetailStats) {
      return {
        hadir: activeProgramDetailStats.hadirWeight,
        total: activeProgramDetailStats.totalWeight,
        alpha: activeProgramDetailStats.alfaWeight,
        izin: activeProgramDetailStats.izinWeight,
        sakit: activeProgramDetailStats.sakitWeight,
        unitLabel: activeProgramDetailStats.unitLabel,
      };
    }
    if (pillarDetail && pillarDetail.followedPillars.length > 0) {
      return {
        hadir: pillarDetail.hadirWeight,
        total: pillarDetail.totalWeight,
        alpha: pillarDetail.alfaWeight,
        izin: pillarDetail.izinWeight,
        sakit: pillarDetail.sakitWeight,
        unitLabel: 'bobot',
      };
    }
    if (combinedDetail && combinedDetail.followedPrograms.length > 0) {
      return {
        hadir: combinedDetail.followedPrograms.reduce(
          (s, p) => s + p.hadirWeight,
          0
        ),
        total: combinedDetail.followedPrograms.reduce(
          (s, p) => s + p.totalWeight,
          0
        ),
        alpha: combinedDetail.followedPrograms.reduce(
          (s, p) => s + p.alfaWeight,
          0
        ),
        izin: combinedDetail.followedPrograms.reduce(
          (s, p) => s + p.izinWeight,
          0
        ),
        sakit: combinedDetail.followedPrograms.reduce(
          (s, p) => s + p.sakitWeight,
          0
        ),
        unitLabel: '',
      };
    }
    if (disciplineStats) {
      return {
        hadir: disciplineStats.hadirCount,
        total: disciplineStats.totalSessions,
        alpha: disciplineStats.alpha,
        izin: disciplineStats.izin,
        sakit: disciplineStats.sakit,
        unitLabel: '',
      };
    }
    return { hadir: 0, total: 0, alpha: 0, izin: 0, sakit: 0, unitLabel: '' };
  }, [activeProgramDetailStats, pillarDetail, combinedDetail, disciplineStats]);

  const handleCopyStudentWa = async () => {
    if (!selectedStudent) return;
    const periodLabel = detailShowAllHistory
      ? 'Semua Riwayat'
      : resolvedPeriod.fullLabel;

    const text = buildStudentDisciplineWhatsApp({
      student: selectedStudent,
      periodLabel,
      logs: visibleLogs,
      activities,
      users,
      stats: disciplineStats || undefined,
      combinedDiscipline: combinedDetail || undefined,
      pillarDiscipline:
        programFilter === 'semua' ? pillarDetail || undefined : undefined,
      selectedProgramId: programFilter,
      scoreSettings: resolvedConfig.score_settings,
      schedules,
      subjects: resolvedConfig.subjects,
      programs: resolvedConfig.programs,
    });

    try {
      await navigator.clipboard.writeText(text);
      setCopiedWa(true);
      onNotify(`Laporan WA ${selectedStudent.nama} berhasil disalin.`);
      setTimeout(() => setCopiedWa(false), 2500);
    } catch {
      setWaFallbackText(text);
    }
  };

  const handleCopyWaliLink = async () => {
    if (!selectedStudent) return;
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const pin =
      selectedStudent.pin_wali || deriveDefaultPinWali(selectedStudent.nis || '');
    const params = new URLSearchParams();
    params.set('wali', '1');
    params.set('nis', selectedStudent.nis || '');
    params.set('pin', pin);

    let periodNote = '';
    if (detailShowAllHistory) {
      params.set('periode', 'semua');
      periodNote = ' · periode Semua Riwayat';
    } else if (periodMode === 'rentang' || periodMode === 'pilih_bulan') {
      if (resolvedPeriod.startDate && resolvedPeriod.endDate) {
        params.set('from', resolvedPeriod.startDate);
        params.set('to', resolvedPeriod.endDate);
        periodNote = ` · periode ${resolvedPeriod.shortLabel}`;
      }
    } else if (periodMode === 'hari_ini') {
      if (resolvedPeriod.startDate) {
        params.set('periode', 'hari');
        params.set('from', resolvedPeriod.startDate);
        periodNote = ` · periode ${resolvedPeriod.shortLabel}`;
      }
    }

    const link = `${baseUrl}?${params.toString()}`;
    try {
      await navigator.clipboard.writeText(link);
      onNotify(
        `Link wali santri ${selectedStudent.nama} (NIS ${selectedStudent.nis} · PIN ${pin}${periodNote}) disalin.`
      );
    } catch {
      setWaFallbackText(link);
    }
  };

  const handleDownloadStudentPdf = async () => {
    if (!selectedStudent || !disciplineStats) return;
    const periodLabel = detailShowAllHistory
      ? 'Semua Riwayat'
      : resolvedPeriod.fullLabel;
    const periodShort = detailShowAllHistory
      ? 'Semua Riwayat'
      : resolvedPeriod.shortLabel;

    try {
      const { downloadStudentDisciplineA4Pdf } = await import(
        '../utils/pdfExportUtils'
      );
      downloadStudentDisciplineA4Pdf({
        student: selectedStudent,
        periodLabel,
        periodSlug: periodShort,
        stats: disciplineStats,
        combinedDiscipline: combinedDetail || undefined,
        pillarDiscipline:
          programFilter === 'semua' ? pillarDetail || undefined : undefined,
        selectedProgramId: programFilter,
        scoreSettings: resolvedConfig.score_settings,
        schedules,
        subjects: resolvedConfig.subjects,
        programs: resolvedConfig.programs,
        trend: disciplineTrend,
        logs: visibleLogs,
        activities,
        users,
        printedByName: currentUser.nama,
        printedByRole: currentUser.role,
        referenceToday: today,
      });
      onNotify(
        `Laporan PDF ${selectedStudent.nama} (${periodShort}) berhasil diunduh.`
      );
    } catch {
      onNotify('Gagal membuat file PDF laporan santri. Silakan coba lagi.');
    }
  };

  const getStatusMeta = (rawCode: AbsenceValue | string | undefined) => {
    const code = extractAbsenceCode(rawCode);
    if (code === 'A') {
      return {
        label: 'Alpha (A)',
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

  const activeAdvancedFilterCount =
    (sortBy !== 'nama_asc' ? 1 : 0) +
    (disciplineFilter !== 'semua' ? 1 : 0) +
    (searchBy !== 'semua' ? 1 : 0);

  const hasAnyListFilter = Boolean(
    searchQuery ||
      classFilter !== 'semua' ||
      programFilter !== 'semua' ||
      disciplineFilter !== 'semua' ||
      sortBy !== 'nama_asc' ||
      searchBy !== 'semua'
  );

  const resetAllListFilters = () => {
    setSearchQuery('');
    setClassFilter('semua');
    setProgramFilter('semua');
    setDisciplineFilter('semua');
    setSortBy('nama_asc');
    setSearchBy('semua');
  };

  // Shared compact 1-line 5-mode period selector (list bar & detail toolbar)
  const renderCompactPeriodControl = (compactForDetail = false) => (
    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
      <div className="relative flex items-center shrink-0">
        <Calendar className="w-3.5 h-3.5 text-emerald-700 absolute left-2.5 pointer-events-none" />
        <select
          value={periodMode}
          onChange={(e) => {
            const nextMode = e.target.value as PeriodMode;
            setPeriodMode(nextMode);
            if (nextMode === 'hari_ini' && !selectedDay) {
              setSelectedDay(today);
            }
          }}
          aria-label="Mode periode evaluasi kedisiplinan"
          className={`${
            compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
          } pl-8 pr-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer`}
        >
          <option value="bulan_ini">Bulan Ini</option>
          <option value="hari_ini">Hari Ini / Tanggal</option>
          <option value="pilih_bulan">Pilih Bulan</option>
          <option value="rentang">Rentang Tanggal</option>
          <option value="tahun_ajaran">Tahun Ajaran</option>
        </select>
      </div>

      {periodMode === 'bulan_ini' && !compactForDetail && (
        <span className="text-[11px] font-medium text-slate-500 tabular-nums whitespace-nowrap px-1">
          {formatShortIndonesianDate(`${currentMonth}-01`)} –{' '}
          {formatShortIndonesianDate(today)}
        </span>
      )}

      {periodMode === 'tahun_ajaran' &&
        (programFilter !== 'semua' && availableAcademicPeriods.length > 0 ? (
          <select
            value={selectedAcademicPeriodId}
            onChange={(e) => setSelectedAcademicPeriodId(e.target.value)}
            aria-label="Pilih periode tahun ajaran"
            className={`${
              compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
            } px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer max-w-[210px] truncate`}
          >
            {availableAcademicPeriods.map((per) => (
              <option key={per.id} value={per.id}>
                {per.nama} (
                {per.sistem_kalender === 'hijriah' ? 'Hijriah' : 'Masehi'})
                {per.is_active ? ' · Aktif' : ''}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap px-1">
            Periode Aktif Program
          </span>
        ))}

      {periodMode === 'hari_ini' && (
        <div className="flex items-center gap-1.5">
          <input
            type="date"
            max={today}
            value={selectedDay}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) return;
              const currentToday = getLocalDateString();
              if (val > currentToday) {
                onNotify('Evaluasi maksimal sampai hari ini (WIB).');
                setSelectedDay(currentToday);
                return;
              }
              setSelectedDay(val);
            }}
            aria-label="Pilih tanggal evaluasi santri"
            className={`${
              compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
            } px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer`}
          />
          {selectedDay !== today && (
            <button
              type="button"
              onClick={() => setSelectedDay(today)}
              className="min-h-[34px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
            >
              Hari Ini
            </button>
          )}
        </div>
      )}

      {periodMode === 'pilih_bulan' && (
        <div className="flex items-center gap-1.5">
          <input
            type="month"
            max={currentMonth}
            value={selectedMonth}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) return;
              const nowMonth = getLocalMonthFolder(getLocalDateString());
              if (val > nowMonth) {
                onNotify('Evaluasi maksimal sampai bulan ini.');
                setSelectedMonth(nowMonth);
                return;
              }
              setSelectedMonth(val);
            }}
            aria-label="Pilih bulan evaluasi santri"
            className={`${
              compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
            } px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer`}
          />
          {selectedMonth !== currentMonth && (
            <button
              type="button"
              onClick={() => setSelectedMonth(currentMonth)}
              className="min-h-[34px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
            >
              Bulan Ini
            </button>
          )}
        </div>
      )}

      {periodMode === 'rentang' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="date"
            max={today}
            value={rangeStart}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              const currentToday = getLocalDateString();
              const clamped = v > currentToday ? currentToday : v;
              setRangeStart(clamped);
              if (clamped > rangeEnd) setRangeEnd(clamped);
            }}
            aria-label="Tanggal mulai rentang"
            className={`${
              compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
            } px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer`}
          />
          <span className="text-[11px] text-slate-400">–</span>
          <input
            type="date"
            min={rangeStart}
            max={today}
            value={rangeEnd}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              const currentToday = getLocalDateString();
              const clamped = v > currentToday ? currentToday : v;
              setRangeEnd(clamped);
              if (clamped < rangeStart) setRangeStart(clamped);
            }}
            aria-label="Tanggal akhir rentang"
            className={`${
              compactForDetail ? 'min-h-[36px]' : 'min-h-[38px]'
            } px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer`}
          />
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {!selectedStudent ? (
        <>
          {/* Compact Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
            <div className="min-w-0">
              <div className="text-[11px] sm:text-xs font-semibold text-emerald-700 leading-tight">
                {resolvedPeriod.shortLabel}
                {!isAdmin && taughtGroups.length > 0
                  ? ` · ${taughtGroups.length} kelas ajaran`
                  : ''}
              </div>
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 leading-tight mt-0.5">
                Cek Kedisiplinan Santri
              </h1>
              {!isAdmin && (
                <div className="text-xs text-slate-500 mt-0.5">
                  {taughtGroups.length === 0 ? (
                    'Anda belum memiliki jadwal kelas atau kelompok binaan yang ditetapkan.'
                  ) : taughtGroups.length <= 4 || showAllTaughtGroups ? (
                    <span>
                      Kelas ajaran:{' '}
                      <span className="font-medium text-slate-700">
                        {taughtGroups.join(', ')}
                      </span>
                      {taughtGroups.length > 4 && (
                        <>
                          {' '}
                          <button
                            type="button"
                            onClick={() => setShowAllTaughtGroups(false)}
                            className="font-semibold text-emerald-700 hover:underline cursor-pointer"
                          >
                            Ringkas
                          </button>
                        </>
                      )}
                    </span>
                  ) : (
                    <span>
                      Kelas ajaran:{' '}
                      <span className="font-medium text-slate-700">
                        {taughtGroups.slice(0, 4).join(', ')}
                      </span>{' '}
                      <button
                        type="button"
                        onClick={() => setShowAllTaughtGroups(true)}
                        className="font-semibold text-emerald-700 hover:underline cursor-pointer"
                      >
                        +{taughtGroups.length - 4} lainnya
                      </button>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Program Filter Chips (clean strip above panel, matching Kehadiran & Jadwal) */}
          {activePrograms.length > 0 && (
            <div
              role="tablist"
              aria-label="Filter program kedisiplinan santri"
              className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={programFilter === 'semua'}
                onClick={() => setProgramFilter('semua')}
                className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  programFilter === 'semua'
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Semua Program
              </button>
              {activePrograms.map((prog) => (
                <button
                  key={prog.id}
                  type="button"
                  role="tab"
                  aria-selected={programFilter === prog.id}
                  onClick={() => setProgramFilter(prog.id)}
                  className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    programFilter === prog.id
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {prog.nama}
                </button>
              ))}
            </div>
          )}

          {/* Unified Single Filter Panel */}
          <section
            aria-label="Filter pencarian dan periode kedisiplinan santri"
            className="rounded-2xl border border-slate-200 bg-white overflow-hidden"
          >
            <div className="p-3 sm:p-3.5 space-y-2.5">
              {/* Row 1: Search Input + Filter Lanjutan Toggle */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={
                      searchBy === 'nis'
                        ? 'Cari NIS santri...'
                        : searchBy === 'nama'
                        ? 'Cari nama santri...'
                        : 'Cari nama, NIS, kelas, atau halaqah...'
                    }
                    className="w-full min-h-[40px] pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50/70 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Hapus pencarian santri"
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAdvancedFilters((prev) => !prev)}
                  aria-expanded={showAdvancedFilters}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    showAdvancedFilters || activeAdvancedFilterCount > 0
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Filter Lanjutan</span>
                  <span className="sm:hidden">Filter</span>
                  {activeAdvancedFilterCount > 0 && (
                    <span className="font-mono font-bold tabular-nums text-emerald-700">
                      ({activeAdvancedFilterCount})
                    </span>
                  )}
                  {showAdvancedFilters ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
              </div>

              {/* Row 2: Class Dropdown + 1-Line Compact Period Selector */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                {classFilterGroups.length > 0 && (
                  <select
                    id="student-class-filter"
                    value={classFilter}
                    onChange={(e) => setClassFilter(e.target.value)}
                    aria-label={isAdmin ? 'Filter kelas' : 'Filter kelas diampu'}
                    className="w-full lg:w-auto lg:min-w-[200px] lg:max-w-[260px] min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-colors cursor-pointer"
                  >
                    <option value="semua">
                      {isAdmin ? 'Semua Kelas & Kelompok' : 'Semua Kelas Diampu'}
                    </option>
                    {classFilterGroups.map((group) => (
                      <optgroup key={group.type} label={group.label}>
                        {group.options.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                )}

                {renderCompactPeriodControl(false)}
              </div>
            </div>

            {/* Collapsible Advanced Filters Drawer (Urut, Status Disiplin, Target Cari) */}
            {showAdvancedFilters && (
              <div className="border-t border-slate-100 bg-slate-50/50 px-3 sm:px-3.5 py-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="student-sort-by"
                    className="text-[11px] font-semibold text-slate-500 shrink-0 inline-flex items-center gap-1"
                  >
                    <ArrowUpDown className="w-3 h-3 text-slate-400" />
                    <span>Urut</span>
                  </label>
                  <select
                    id="student-sort-by"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as StudentSortBy)}
                    className="flex-1 min-w-0 min-h-[36px] px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                  >
                    <option value="nama_asc">Nama (A–Z)</option>
                    <option value="disiplin_desc" disabled={!hasRecapData}>
                      Disiplin Tertinggi
                    </option>
                    <option value="disiplin_asc" disabled={!hasRecapData}>
                      Disiplin Terendah
                    </option>
                    <option value="tidak_hadir_desc" disabled={!hasRecapData}>
                      Tidak Hadir Terbanyak
                    </option>
                    <option value="alpha_desc" disabled={!hasRecapData}>
                      Alpha Terbanyak
                    </option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="student-discipline-filter"
                    className="text-[11px] font-semibold text-slate-500 shrink-0"
                  >
                    Status
                  </label>
                  <select
                    id="student-discipline-filter"
                    value={disciplineFilter}
                    onChange={(e) =>
                      setDisciplineFilter(
                        e.target.value as DisciplineQuickFilter
                      )
                    }
                    disabled={!hasRecapData}
                    className="flex-1 min-w-0 min-h-[36px] px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:opacity-50 cursor-pointer"
                  >
                    <option value="semua">Semua Status</option>
                    <option value="ada_tidak_hadir">
                      Ada Tidak Hadir (A/I/S)
                    </option>
                    <option value="ada_alpha">Ada Alfa</option>
                    <option value="izin_sakit">Izin / Sakit</option>
                    <option value="sangat_baik">Sangat Baik (≥95%)</option>
                    <option value="baik">Baik (90–94,9%)</option>
                    <option value="cukup">Cukup (80–89,9%)</option>
                    <option value="perlu_pembinaan">
                      Perlu Pembinaan (70–79,9%)
                    </option>
                    <option value="sangat_perlu_pembinaan">
                      Sangat Perlu Pembinaan (&lt;70%)
                    </option>
                    <option value="hadir_penuh">Hadir Penuh (100%)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-2">
                  <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                    Cari di
                  </span>
                  <div
                    role="tablist"
                    aria-label="Mode filter pencarian santri"
                    className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-200/70"
                  >
                    {(
                      [
                        { id: 'semua', label: 'Semua' },
                        { id: 'nis', label: 'NIS' },
                        { id: 'nama', label: 'Nama' },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={searchBy === mode.id}
                        onClick={() => setSearchBy(mode.id)}
                        className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold transition-all whitespace-nowrap cursor-pointer ${
                          searchBy === mode.id
                            ? 'bg-white text-emerald-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Slim Bottom Status & Recap Action Strip */}
            <div className="border-t border-slate-100 px-3 sm:px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                <span className="font-semibold text-slate-700 tabular-nums">
                  {filteredStudents.length} santri
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{resolvedPeriod.shortLabel}</span>
                {hasAnyListFilter && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={resetAllListFilters}
                      className="font-semibold text-emerald-700 hover:text-emerald-800 underline underline-offset-2 cursor-pointer"
                    >
                      Reset filter
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isAdmin &&
                  hasRecapData &&
                  missingMonths.length === 0 &&
                  !permissionDenied &&
                  !isLocalRecap &&
                  !exceedsRangeLimit && (
                    <button
                      type="button"
                      onClick={() => handleRebuildRecap(activeMonthKeys)}
                      disabled={rebuildingRecap}
                      title={
                        latestRecapUpdatedAt
                          ? `Pembaruan rekap: ${latestRecapUpdatedAt}`
                          : 'Sinkron ulang rekap bulanan'
                      }
                      className="text-emerald-700 hover:text-emerald-800 font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      {rebuildingRecap ? 'Menyusun...' : 'Sinkron Ulang Rekap'}
                    </button>
                  )}

                <button
                  type="button"
                  onClick={() => loadRecapsForActivePeriod(true)}
                  disabled={loadingRecap || rebuildingRecap || exceedsRangeLimit}
                  title="Segarkan skor kedisiplinan periode aktif"
                  aria-label="Segarkan skor kedisiplinan periode aktif"
                  className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      loadingRecap ? 'animate-spin text-emerald-700' : ''
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          {/* Conditional Range / Permission / Missing Recap Notices */}
          {exceedsRangeLimit && (
            <div
              role="alert"
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-900"
            >
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Rentang terpilih mencakup {activeMonthKeys.length} bulan. Untuk menjaga
                kuota tetap hemat, daftar semua santri dibatasi maksimal{' '}
                {MAX_RECAP_RANGE_MONTHS} bulan (detail 1 santri tetap tampil penuh).
              </span>
            </div>
          )}

          {permissionDenied && !exceedsRangeLimit && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3 text-xs text-amber-950 space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>Izin rekap bulanan belum aktif di Firebase</span>
              </div>
              <p className="text-[11px] text-amber-900/90 leading-relaxed">
                {isAdmin
                  ? 'Tambahkan aturan koleksi monthly_recaps di Firebase Console agar semua guru dapat memuat persentase dengan hemat kuota.'
                  : 'Skor daftar santri menunggu pembaruan izin Firebase oleh Admin. Anda tetap dapat mengetuk nama santri untuk melihat detail.'}
              </p>
              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={handleCopyRecapRules}
                    className="min-h-[34px] px-3 rounded-lg border border-amber-300 bg-white hover:bg-amber-50 text-[11px] font-semibold text-amber-950 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    Salin Aturan Rules
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRebuildRecap()}
                    disabled={rebuildingRecap}
                    className="min-h-[34px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Database className="w-3 h-3" />
                    {rebuildingRecap ? 'Menghitung...' : 'Hitung Lokal'}
                  </button>
                </div>
              )}
            </div>
          )}

          {offlineMissing && !permissionDenied && !exceedsRangeLimit && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              Perangkat sedang offline dan rekap bulan pada periode ini belum
              tersimpan di cache lokal. Sambungkan internet untuk memuatnya.
            </div>
          )}

          {missingMonths.length > 0 && !permissionDenied && !exceedsRangeLimit && (
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs text-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900">
                  Rekap {missingMonths.map(formatIndonesianMonth).join(', ')}{' '}
                  belum dibangun
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {isAdmin
                    ? 'Bangun rekap satu kali dari log absensi bulan terkait agar skor seluruh santri langsung tampil.'
                    : 'Menunggu Admin membangun rekap bulan tersebut. Anda tetap dapat mengetuk nama santri untuk melihat detailnya.'}
                </p>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => handleRebuildRecap(missingMonths)}
                  disabled={rebuildingRecap}
                  className="min-h-[36px] px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
                >
                  <Database className="w-3.5 h-3.5" />
                  {rebuildingRecap
                    ? 'Membangun Rekap...'
                    : missingMonths.length === 1
                    ? `Bangun Rekap ${formatIndonesianMonth(missingMonths[0])}`
                    : `Bangun Rekap (${missingMonths.length} Bulan)`}
                </button>
              )}
            </div>
          )}

          {/* Student Directory Grid (2 Columns on PC/Tablet, 1 Column on Mobile) */}
          {filteredStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-2.5">
              <p className="text-sm font-medium text-slate-700">
                {disciplineFilter !== 'semua'
                  ? `Tidak ada santri dengan status "${DISCIPLINE_FILTER_LABELS[disciplineFilter]}" pada ${resolvedPeriod.shortLabel}.`
                  : 'Santri tidak ditemukan.'}
              </p>
              {hasAnyListFilter && (
                <button
                  type="button"
                  onClick={resetAllListFilters}
                  className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-emerald-700 whitespace-nowrap cursor-pointer"
                >
                  Reset Filter
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3">
                {displayedStudents.map((student) => {
                  const rowStats = multiStatsByStudent?.get(student.id) || null;
                  const scoreVal = rowStats?.score ?? null;
                  const pctColorClass = getProgramScoreColorClass(scoreVal);
                  const unitSuffix =
                    programFilter !== 'semua' &&
                    selectedProgramObj?.counting_mode === 'per_jp'
                      ? ' JP'
                      : '';

                  const absenceParts: string[] = [];
                  if (rowStats) {
                    if (rowStats.alfaWeight > 0)
                      absenceParts.push(`A:${rowStats.alfaWeight}${unitSuffix}`);
                    if (rowStats.izinWeight > 0)
                      absenceParts.push(`I:${rowStats.izinWeight}${unitSuffix}`);
                    if (rowStats.sakitWeight > 0)
                      absenceParts.push(`S:${rowStats.sakitWeight}${unitSuffix}`);
                  }

                  return (
                    <button
                      key={student.id}
                      type="button"
                      onClick={() => handleSelectStudent(student.id)}
                      className="w-full rounded-2xl border border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/20 p-3.5 sm:p-4 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-sm sm:text-base font-bold text-slate-900 truncate leading-snug">
                          {student.nama}
                        </div>
                        <div className="text-[11px] sm:text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-mono font-semibold text-slate-700 tabular-nums">
                            NIS {student.nis || '-'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>Unit {UNIT_LABELS[student.unit]}</span>
                          <span aria-hidden="true">·</span>
                          <span>{student.kelas_formal}</span>
                          {student.kelompok_belajar &&
                            student.kelompok_belajar !== '-' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">
                                  {student.kelompok_belajar}
                                </span>
                              </>
                            )}
                        </div>
                        {programFilter === 'semua' &&
                        rowStats &&
                        rowStats.pillarScores &&
                        rowStats.pillarScores.length > 0 ? (
                          <div className="pt-1 border-t border-slate-100 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                            {rowStats.pillarScores.map((ps, idx) => (
                              <React.Fragment key={ps.pillarId}>
                                {idx > 0 && (
                                  <span
                                    aria-hidden="true"
                                    className="text-slate-300"
                                  >
                                    ·
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-1">
                                  <span
                                    className={
                                      ps.alfaBrakeTriggered
                                        ? 'text-orange-700 font-semibold'
                                        : ps.isBelowWarning
                                        ? 'text-amber-700 font-medium'
                                        : ''
                                    }
                                  >
                                    {ps.pillarName}
                                  </span>
                                  {ps.score !== null && (
                                    <span
                                      className={`font-mono font-semibold ${getProgramScoreColorClass(
                                        ps.score
                                      )}`}
                                    >
                                      {ps.score.toFixed(1).replace(/\.0$/, '')}%
                                    </span>
                                  )}
                                  {ps.alfaBrakeTriggered && (
                                    <AlertTriangle
                                      aria-label="Rem Batas Alfa aktif"
                                      className="w-3 h-3 text-orange-600 shrink-0"
                                    />
                                  )}
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                        ) : (
                          programFilter === 'semua' &&
                          rowStats &&
                          rowStats.programScores.length > 0 && (
                            <div className="pt-1 border-t border-slate-100 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                              {rowStats.programScores.map((ps, idx) => (
                                <React.Fragment key={ps.programId}>
                                  {idx > 0 && (
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                  )}
                                  <span className="inline-flex items-center gap-1">
                                    <span>{ps.programName}</span>
                                    {ps.score !== null && (
                                      <span
                                        className={`font-mono font-semibold ${getProgramScoreColorClass(
                                          ps.score
                                        )}`}
                                      >
                                        {ps.score.toFixed(1).replace(/\.0$/, '')}%
                                      </span>
                                    )}
                                  </span>
                                </React.Fragment>
                              ))}
                            </div>
                          )
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          {loadingRecap && !hasRecapData ? (
                            <div className="text-xs font-mono text-slate-400 tabular-nums">
                              ...
                            </div>
                          ) : scoreVal !== null && Number.isFinite(scoreVal) ? (
                            <>
                              <div className="flex items-center justify-end gap-1">
                                {rowStats?.alfaBrakeTriggered && (
                                  <span
                                    title={`Rem Batas Alfa: ${rowStats.alfaBrakePillarNames?.join(', ')}`}
                                    className="px-1.5 py-0.5 rounded border border-orange-200 bg-orange-50 text-[10px] font-semibold text-orange-700 leading-none"
                                  >
                                    Rem Alfa
                                  </span>
                                )}
                                <div
                                  className={`text-base sm:text-lg font-mono font-bold tabular-nums leading-tight ${
                                    rowStats?.alfaBrakeTriggered
                                      ? 'text-orange-700'
                                      : pctColorClass
                                  }`}
                                >
                                  {scoreVal.toFixed(1).replace(/\.0$/, '')}%
                                </div>
                              </div>
                              <div className="text-[11px] font-mono tabular-nums text-slate-500 leading-tight mt-0.5 whitespace-nowrap">
                                {rowStats?.isSakitOnlyPerfect ? (
                                  <span className="font-sans text-amber-700 font-medium">
                                    Udzur sakit · S:{rowStats.sakitWeight}
                                    {unitSuffix}
                                  </span>
                                ) : absenceParts.length > 0 ? (
                                  absenceParts.join(' · ')
                                ) : (
                                  <span className="font-sans text-emerald-700/80 font-medium">
                                    Hadir penuh
                                  </span>
                                )}
                              </div>
                            </>
                          ) : (
                            <div className="text-xs font-mono text-slate-400 tabular-nums">
                              —
                            </div>
                          )}
                        </div>

                        <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>

              {filteredStudents.length > 80 && !showAllStudents && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllStudents(true)}
                    className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                  >
                    Tampilkan semua ({filteredStudents.length} santri)
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        /* Streamlined Full-Width Student Discipline Detail */
        <section className="space-y-4">
          {/* Top Navigation Bar: Back + Prev/Next */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => setSelectedStudentId(null)}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 text-slate-500" />
              Kembali ke Daftar
            </button>

            {selectedStudentIndex >= 0 && filteredStudents.length > 1 && (
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-mono font-medium text-slate-500 tabular-nums px-1">
                  {selectedStudentIndex + 1} / {filteredStudents.length}
                </span>
                <button
                  type="button"
                  onClick={() => prevStudent && handleSelectStudent(prevStudent.id)}
                  disabled={!prevStudent}
                  title={
                    prevStudent
                      ? `Santri sebelumnya: ${prevStudent.nama}`
                      : 'Sudah di santri pertama'
                  }
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span className="hidden sm:inline">Sebelumnya</span>
                </button>
                <button
                  type="button"
                  onClick={() => nextStudent && handleSelectStudent(nextStudent.id)}
                  disabled={!nextStudent}
                  title={
                    nextStudent
                      ? `Santri berikutnya: ${nextStudent.nama}`
                      : 'Sudah di santri terakhir'
                  }
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <span className="hidden sm:inline">Berikutnya</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Synchronized Compact Program + 1-Line Period Bar for Detail */}
          <div className="rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {activePrograms.length > 0 && (
                <select
                  value={programFilter}
                  onChange={(e) => setProgramFilter(e.target.value)}
                  aria-label="Filter program pada detail santri"
                  className="min-h-[36px] px-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                >
                  <option value="semua">Semua Program</option>
                  {activePrograms.map((prog) => (
                    <option key={prog.id} value={prog.id}>
                      {prog.nama}
                    </option>
                  ))}
                </select>
              )}

              {!detailShowAllHistory && renderCompactPeriodControl(true)}
            </div>

            <div
              role="tablist"
              aria-label="Cakupan riwayat detail santri"
              className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-slate-100 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!detailShowAllHistory}
                onClick={() => setDetailShowAllHistory(false)}
                className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                  !detailShowAllHistory
                    ? 'bg-white text-emerald-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sesuai Periode
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailShowAllHistory}
                onClick={() => setDetailShowAllHistory(true)}
                className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                  detailShowAllHistory
                    ? 'bg-white text-emerald-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Semua Riwayat
              </button>
            </div>
          </div>

          {/* Student Brief Profile & Action Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-emerald-700 flex flex-wrap items-center gap-x-1.5">
                  <span className="font-mono font-semibold tabular-nums">
                    NIS {selectedStudent.nis || '-'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Unit {UNIT_LABELS[selectedStudent.unit]}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {detailShowAllHistory
                      ? 'Semua Riwayat'
                      : resolvedPeriod.shortLabel}
                  </span>
                </div>
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 mt-0.5 truncate">
                  {selectedStudent.nama}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                  <span>
                    Formal:{' '}
                    <strong className="font-semibold text-slate-900">
                      {selectedStudent.kelas_formal}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span>
                    Madin:{' '}
                    <strong className="font-semibold text-slate-900">
                      {selectedStudent.kelas_madin}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span>
                    Kelompok:{' '}
                    <strong className="font-semibold text-slate-900">
                      {selectedStudent.kelompok_belajar}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => loadStudentHistory(selectedStudent.id, true)}
                  disabled={loadingLogs}
                  aria-label="Muat ulang riwayat santri"
                  className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center cursor-pointer"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${
                      loadingLogs ? 'animate-spin text-emerald-700' : ''
                    }`}
                  />
                </button>
                {selectedStudent.nis && (
                  <button
                    type="button"
                    onClick={handleCopyWaliLink}
                    className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5 text-emerald-700" />
                    Link Wali
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDownloadStudentPdf}
                  disabled={loadingLogs || !disciplineStats}
                  className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <FileDown className="w-3.5 h-3.5 text-emerald-700" />
                  Unduh PDF
                </button>
                <button
                  type="button"
                  onClick={handleCopyStudentWa}
                  disabled={loadingLogs}
                  className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {copiedWa ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Tersalin
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Salin WA
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Unified Score Card (with absorbed 4-col H/A/I/S strip), Breakdown Grid, Trend & History */}
          {loadingLogs && !hasServerLogsForSelected && mergedRecapLogs === null ? (
            <div
              className="space-y-4"
              aria-busy="true"
              aria-label="Memuat statistik kedisiplinan santri"
            >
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
              {!detailShowAllHistory && periodMode !== 'hari_ini' && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="h-3.5 w-40 rounded-md bg-slate-100 animate-pulse" />
                    <div className="h-4 w-24 rounded-md bg-slate-100 animate-pulse" />
                  </div>
                  <div className="h-32 w-full rounded-xl bg-slate-100 animate-pulse" />
                </div>
              )}
            </div>
          ) : (
            <>
              {(pillarDetail || combinedDetail) &&
                (() => {
                  const usePillarView = Boolean(
                    !activeProgramDetailStats &&
                      pillarDetail &&
                      pillarDetail.followedPillars.length > 0
                  );
                  const displayScore = activeProgramDetailStats
                    ? activeProgramDetailStats.score
                    : usePillarView
                    ? pillarDetail!.combinedScore
                    : combinedDetail?.combinedScore ?? null;
                  const displayPredikat = activeProgramDetailStats
                    ? activeProgramDetailStats.predikat
                    : usePillarView
                    ? pillarDetail!.predikat
                    : combinedDetail?.predikat || 'Belum Ada Data';
                  const displayTone = activeProgramDetailStats
                    ? activeProgramDetailStats.tone
                    : usePillarView
                    ? pillarDetail!.tone
                    : combinedDetail?.tone || 'slate';

                  const isSakitOnlyPerfect = activeProgramDetailStats
                    ? activeProgramDetailStats.score === 100 &&
                      activeProgramDetailStats.alfaWeight === 0 &&
                      activeProgramDetailStats.izinWeight === 0 &&
                      activeProgramDetailStats.sakitWeight > 0
                    : Boolean(usePillarView && pillarDetail?.isSakitOnlyPerfect);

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

                  const ss = resolvedConfig.score_settings;
                  const programCards = activeProgramDetailStats
                    ? [activeProgramDetailStats]
                    : combinedDetail?.followedPrograms || [];
                  const subjectPrograms = usePillarView
                    ? (combinedDetail?.followedPrograms || []).filter(
                        (p) => p.bySubject.length > 0
                      )
                    : [];

                  return (
                    <div className="space-y-4">
                      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-500">
                              {activeProgramDetailStats
                                ? `Skor Kedisiplinan · ${activeProgramDetailStats.program.nama}`
                                : usePillarView
                                ? 'Skor Kedisiplinan Gabungan · Pilar'
                                : 'Skor Kedisiplinan Gabungan'}{' '}
                              (
                              {detailShowAllHistory
                                ? 'Semua Riwayat'
                                : resolvedPeriod.shortLabel}
                              )
                            </div>
                            <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                              <span
                                className={`text-3xl font-bold tracking-tight tabular-nums ${toneMap.pct}`}
                              >
                                {displayScore === null ||
                                !Number.isFinite(displayScore)
                                  ? '—'
                                  : `${displayScore.toFixed(1).replace(/\.0$/, '')}%`}
                              </span>
                              <span className="text-xs text-slate-500 tabular-nums">
                                {activeProgramDetailStats
                                  ? displayScore === null
                                    ? displayPredikat
                                    : isSakitOnlyPerfect
                                    ? `Udzur sakit · Hadir ${activeProgramDetailStats.hadirWeight}/${activeProgramDetailStats.totalWeight} ${activeProgramDetailStats.unitLabel}`
                                    : `Hadir ${activeProgramDetailStats.hadirWeight}/${activeProgramDetailStats.totalWeight} ${activeProgramDetailStats.unitLabel}`
                                  : usePillarView
                                  ? isSakitOnlyPerfect
                                    ? `Udzur sakit · Rata-rata terbobot ${pillarDetail!.followedPillars.length} pilar`
                                    : `Rata-rata terbobot ${pillarDetail!.followedPillars.length} pilar diikuti`
                                  : combinedDetail &&
                                    combinedDetail.followedPrograms.length > 0
                                  ? `Rata-rata terbobot ${combinedDetail.followedPrograms.length} program`
                                  : 'Belum ada jadwal kegiatan diikuti'}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 px-2.5 py-1 rounded-lg border text-xs font-semibold ${
                              isSakitOnlyPerfect
                                ? 'border-amber-200 bg-amber-50 text-amber-800'
                                : toneMap.badge
                            }`}
                          >
                            {isSakitOnlyPerfect
                              ? '100% · Udzur Sakit'
                              : displayPredikat}
                          </span>
                        </div>

                        <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${toneMap.bar}`}
                            style={{
                              width: `${
                                displayScore === null ||
                                !Number.isFinite(displayScore)
                                  ? 0
                                  : Math.min(100, Math.max(0, displayScore))
                              }%`,
                            }}
                          />
                        </div>

                        {/* Rem Batas Alfa & Ambang Peringatan Pilar Notices */}
                        {usePillarView && pillarDetail!.alfaBrakeTriggered && (
                          <div className="rounded-xl border border-orange-200 bg-orange-50/80 px-3 py-2 flex items-start gap-2 text-xs text-orange-900">
                            <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                            <span>
                              <strong>Rem Batas Alfa aktif</strong> pada pilar{' '}
                              <strong>
                                {pillarDetail!.alfaBrakePillarNames.join(', ')}
                              </strong>{' '}
                              — predikat dibatasi maksimal{' '}
                              <strong>Perlu Pembinaan</strong>.
                            </span>
                          </div>
                        )}
                        {usePillarView &&
                          !pillarDetail!.alfaBrakeTriggered &&
                          pillarDetail!.hasPillarWarning && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 flex items-start gap-2 text-xs text-amber-900">
                              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                              <span>
                                Perlu perhatian (di bawah{' '}
                                {pillarDetail!.warningThreshold}%):{' '}
                                <strong>
                                  {pillarDetail!.warningPillarNames.join(', ')}
                                </strong>
                                .
                              </span>
                            </div>
                          )}

                        {/* Unified 4-Column Summary Strip */}
                        <div className="grid grid-cols-4 divide-x divide-slate-100 pt-2 border-t border-slate-100 text-center tabular-nums">
                          <div className="px-1">
                            <div className="text-[11px] font-medium text-emerald-700">
                              Hadir
                            </div>
                            <div className="text-base sm:text-lg font-mono font-bold text-emerald-800 mt-0.5">
                              {summary.hadir}
                            </div>
                          </div>
                          <div className="px-1">
                            <div className="text-[11px] font-medium text-rose-700">
                              Alfa
                            </div>
                            <div className="text-base sm:text-lg font-mono font-bold text-rose-700 mt-0.5">
                              {summary.alpha}
                            </div>
                          </div>
                          <div className="px-1">
                            <div className="text-[11px] font-medium text-sky-700">
                              Izin
                            </div>
                            <div className="text-base sm:text-lg font-mono font-bold text-sky-700 mt-0.5">
                              {summary.izin}
                            </div>
                          </div>
                          <div className="px-1">
                            <div className="text-[11px] font-medium text-amber-800">
                              Sakit
                            </div>
                            <div className="text-base sm:text-lg font-mono font-bold text-amber-700 mt-0.5">
                              {summary.sakit}
                            </div>
                          </div>
                        </div>

                        {/* Optional Formula & Legend Toggle */}
                        <div className="pt-1 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => setShowFormulaInfo((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            <Info className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {showFormulaInfo
                                ? 'Sembunyikan info rumus & predikat'
                                : `Info rumus penalti (A:${ss.penalti_alfa} · I:${String(
                                    ss.penalti_izin
                                  ).replace('.', ',')} · S:${String(
                                    ss.penalti_sakit
                                  ).replace('.', ',')}) & predikat`}
                            </span>
                          </button>
                          {showFormulaInfo && (
                            <div className="mt-2 space-y-1 text-[11px] text-slate-500 leading-relaxed">
                              <p>
                                Penalti aktif: Alfa {ss.penalti_alfa} · Izin{' '}
                                {String(ss.penalti_izin).replace('.', ',')} ·
                                Sakit {String(ss.penalti_sakit).replace('.', ',')}
                                {usePillarView && pillarDetail
                                  ? ` · Bobot sesi seragam · Ambang perhatian pilar <${pillarDetail.warningThreshold}%`
                                  : summary.unitLabel
                                  ? ` · Satuan hitung: ${summary.unitLabel}`
                                  : ''}
                              </p>
                              {usePillarView && (
                                <p>
                                  Skor gabungan dihitung dari rata-rata terbobot pilar yang diikuti santri (otomatis dinormalisasi jika hanya mengikuti sebagian pilar). Jika Alfa pada suatu pilar mencapai batas kritis, Rem Batas Alfa membatasi predikat maksimal Perlu Pembinaan.
                                </p>
                              )}
                              <p>{DISCIPLINE_CATEGORY_NOTE}</p>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Dual-Mode Breakdown: Pillar Cards in Gabungan mode vs Pure Lembaga Cards when filtered */}
                      {usePillarView && pillarDetail ? (
                        <>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            {pillarDetail.followedPillars.map((pl) => {
                              const cardBorderClass = pl.alfaBrakeTriggered
                                ? 'border-orange-300 bg-orange-50/20'
                                : pl.isBelowWarning
                                ? 'border-amber-300 bg-amber-50/20'
                                : 'border-slate-200 bg-white';
                              return (
                                <div
                                  key={pl.pillar.id}
                                  className={`rounded-2xl border p-4 space-y-2.5 ${cardBorderClass}`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="text-sm font-bold text-slate-900 truncate">
                                        {pl.pillar.nama}
                                      </div>
                                      <div className="text-[11px] text-slate-500 tabular-nums">
                                        Bobot Pilar {pl.pillar.bobot}%
                                        {pl.maxAlfaLimit !== null
                                          ? ` · Batas A: ${pl.alfaWeight}/${pl.maxAlfaLimit}`
                                          : ''}
                                      </div>
                                    </div>
                                    <div className="text-right shrink-0">
                                      <div
                                        className={`text-lg font-mono font-bold tabular-nums ${
                                          pl.alfaBrakeTriggered
                                            ? 'text-orange-700'
                                            : getProgramScoreColorClass(pl.score)
                                        }`}
                                      >
                                        {pl.score === null ||
                                        !Number.isFinite(pl.score)
                                          ? '—'
                                          : `${pl.score
                                              .toFixed(1)
                                              .replace(/\.0$/, '')}%`}
                                      </div>
                                      <div className="text-[10px] font-semibold text-slate-500">
                                        {pl.isSakitOnlyPerfect
                                          ? 'Udzur Sakit'
                                          : pl.predikat}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="text-xs text-slate-600 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1 pt-1.5 border-t border-slate-100">
                                    <span>
                                      Hadir{' '}
                                      <strong className="text-slate-900">
                                        {pl.hadirWeight}/{pl.totalWeight}
                                      </strong>
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-rose-700 font-medium">
                                      A: {pl.alfaWeight}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-sky-700 font-medium">
                                      I: {pl.izinWeight}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-amber-700 font-medium">
                                      S: {pl.sakitWeight}
                                    </span>
                                  </div>

                                  {(pl.alfaBrakeTriggered ||
                                    pl.isBelowWarning) && (
                                    <div
                                      className={`text-[11px] font-medium flex items-center gap-1 ${
                                        pl.alfaBrakeTriggered
                                          ? 'text-orange-700'
                                          : 'text-amber-700'
                                      }`}
                                    >
                                      <AlertTriangle className="w-3 h-3 shrink-0" />
                                      <span>
                                        {pl.alfaBrakeTriggered
                                          ? `Melebihi batas Alfa (${pl.alfaWeight}/${pl.maxAlfaLimit})`
                                          : `Di bawah ambang ${pillarDetail.warningThreshold}%`}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* Collapsible KBM per-subject breakdown if enrolled in subject-based programs */}
                          {subjectPrograms.length > 0 && (
                            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 space-y-2.5">
                              {subjectPrograms.map((ps) => {
                                const isSubjectsOpen = Boolean(
                                  expandedSubjectProgramIds[ps.program.id]
                                );
                                return (
                                  <div key={ps.program.id}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedSubjectProgramIds((prev) => ({
                                          ...prev,
                                          [ps.program.id]:
                                            !prev[ps.program.id],
                                        }))
                                      }
                                      className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                                    >
                                      <span>
                                        Rincian Mata Pelajaran · {ps.program.nama}{' '}
                                        ({ps.bySubject.length})
                                      </span>
                                      {isSubjectsOpen ? (
                                        <ChevronUp className="w-4 h-4 shrink-0" />
                                      ) : (
                                        <ChevronDown className="w-4 h-4 shrink-0" />
                                      )}
                                    </button>
                                    {isSubjectsOpen && (
                                      <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100 bg-slate-50/70">
                                        {ps.bySubject.map((sub) => (
                                          <div
                                            key={sub.subjectId}
                                            className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                          >
                                            <div className="min-w-0">
                                              <div className="font-semibold text-slate-800 truncate">
                                                {sub.subjectName}
                                              </div>
                                              <div className="text-[11px] text-slate-500 tabular-nums">
                                                Hadir {sub.hadirWeight}/
                                                {sub.totalWeight} {ps.unitLabel}
                                                {sub.alfaWeight +
                                                  sub.izinWeight +
                                                  sub.sakitWeight >
                                                0
                                                  ? ` · A:${sub.alfaWeight} I:${sub.izinWeight} S:${sub.sakitWeight}`
                                                  : ''}
                                              </div>
                                            </div>
                                            <span
                                              className={`font-mono font-bold tabular-nums shrink-0 ${getProgramScoreColorClass(
                                                sub.score
                                              )}`}
                                            >
                                              {sub.score === null
                                                ? '—'
                                                : `${sub.score
                                                    .toFixed(1)
                                                    .replace(/\.0$/, '')}%`}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </>
                      ) : (
                        programCards.length > 0 && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {programCards.map((ps) => {
                              const isSubjectsOpen = Boolean(
                                expandedSubjectProgramIds[ps.program.id]
                              );
                              return (
                                <div
                                  key={ps.program.id}
                                  className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5"
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="text-sm font-bold text-slate-900 truncate">
                                        {ps.program.nama}
                                      </div>
                                      <div className="text-[11px] text-slate-500">
                                        Satuan: {ps.unitLabel}
                                        {ps.periodLabel
                                          ? ` · ${ps.periodLabel}`
                                          : ''}
                                      </div>
                                    </div>
                                    <div className="text-right shrink-0">
                                      <div
                                        className={`text-lg font-mono font-bold tabular-nums ${getProgramScoreColorClass(
                                          ps.score
                                        )}`}
                                      >
                                        {ps.score === null ||
                                        !Number.isFinite(ps.score)
                                          ? '—'
                                          : `${ps.score
                                              .toFixed(1)
                                              .replace(/\.0$/, '')}%`}
                                      </div>
                                      <div className="text-[10px] font-semibold text-slate-500">
                                        {ps.score === 100 &&
                                        ps.alfaWeight === 0 &&
                                        ps.izinWeight === 0 &&
                                        ps.sakitWeight > 0
                                          ? 'Udzur Sakit'
                                          : ps.predikat}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="text-xs text-slate-600 tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1.5 border-t border-slate-100">
                                    <span>
                                      Hadir{' '}
                                      <strong className="text-slate-900">
                                        {ps.hadirWeight}/{ps.totalWeight}
                                      </strong>{' '}
                                      {ps.unitLabel}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-rose-700 font-medium">
                                      A: {ps.alfaWeight}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-sky-700 font-medium">
                                      I: {ps.izinWeight}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-amber-700 font-medium">
                                      S: {ps.sakitWeight}
                                    </span>
                                  </div>

                                  {ps.bySubject.length > 0 && (
                                    <div className="pt-1.5 border-t border-slate-100">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedSubjectProgramIds(
                                            (prev) => ({
                                              ...prev,
                                              [ps.program.id]:
                                                !prev[ps.program.id],
                                            })
                                          )
                                        }
                                        className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                                      >
                                        {isSubjectsOpen
                                          ? `Sembunyikan Rincian Mapel (${ps.bySubject.length})`
                                          : `Lihat Rincian per Mata Pelajaran (${ps.bySubject.length})`}
                                      </button>

                                      {isSubjectsOpen && (
                                        <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100 bg-slate-50/70">
                                          {ps.bySubject.map((sub) => (
                                            <div
                                              key={sub.subjectId}
                                              className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                            >
                                              <div className="min-w-0">
                                                <div className="font-semibold text-slate-800 truncate">
                                                  {sub.subjectName}
                                                </div>
                                                <div className="text-[11px] text-slate-500 tabular-nums">
                                                  Hadir {sub.hadirWeight}/
                                                  {sub.totalWeight}{' '}
                                                  {ps.unitLabel}
                                                  {sub.alfaWeight +
                                                    sub.izinWeight +
                                                    sub.sakitWeight >
                                                  0
                                                    ? ` · A:${sub.alfaWeight} I:${sub.izinWeight} S:${sub.sakitWeight}`
                                                    : ''}
                                                </div>
                                              </div>
                                              <span
                                                className={`font-mono font-bold tabular-nums shrink-0 ${getProgramScoreColorClass(
                                                  sub.score
                                                )}`}
                                              >
                                                {sub.score === null
                                                  ? '—'
                                                  : `${sub.score
                                                      .toFixed(1)
                                                      .replace(/\.0$/, '')}%`}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )
                      )}
                    </div>
                  );
                })()}

              {/* Statistik Perkembangan Kedisiplinan */}
              {disciplineTrend && (
                <DisciplineTrendCard
                  trend={disciplineTrend}
                  periodLabel={resolvedPeriod.shortLabel}
                  referenceToday={today}
                  unitLabel={selectedProgramObj?.satuan_label || 'sesi'}
                  programLabel={selectedProgramObj?.nama}
                />
              )}
            </>
          )}

          {/* Error State */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-sm text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Chronological Absence History List */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Riwayat Ketidakhadiran
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">
                  ({visibleLogs.length} catatan)
                </span>
              </div>
              {selectedStudent && isUsingRecapDetail && visibleLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => loadStudentHistory(selectedStudent.id, false)}
                  disabled={loadingLogs}
                  className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      loadingLogs ? 'animate-spin' : ''
                    }`}
                  />
                  Muat Catatan &amp; Badal
                </button>
              )}
            </div>

            {loadingLogs ? (
              <div className="p-5 space-y-3">
                <div className="h-14 rounded-xl bg-slate-100 animate-pulse" />
                <div className="h-14 rounded-xl bg-slate-100 animate-pulse" />
              </div>
            ) : visibleLogs.length === 0 ? (
              <div className="p-8 text-center">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto mb-2.5">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Tidak ada catatan ketidakhadiran
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {detailShowAllHistory
                    ? 'Belum pernah tercatat Izin, Sakit, maupun Alfa.'
                    : `Santri hadir penuh pada periode ${resolvedPeriod.shortLabel}.`}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {visibleLogs.map((log) => {
                  const rawCode = log.tidak_hadir[selectedStudent.id];
                  const meta = getStatusMeta(rawCode);
                  const act = activityMap.get(log.activity_id);
                  const sch = scheduleMap.get(log.schedule_id);
                  const logProgId =
                    log.program_id ||
                    sch?.program_id ||
                    (act ? inferActivityProgramId(act) : 'ponpes');
                  const logProg = programMap.get(logProgId);
                  const subId = log.subject_id || sch?.subject_id;
                  const subjectObj = subId ? subjectMap.get(subId) : undefined;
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
                    rawCode,
                    sessionWeight,
                    logProg?.counting_mode || 'per_kegiatan'
                  );
                  const effectiveJam = sch
                    ? getEffectiveScheduleStartTime(sch, act)
                    : act?.jam_mulai || '';
                  const teacherName = getUserName(users, log.guru_pengisi_id);

                  return (
                    <div
                      key={log.id}
                      className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1 font-medium text-slate-700 tabular-nums">
                            <Calendar className="w-3.5 h-3.5 text-emerald-700" />
                            {formatIndonesianDate(log.tanggal)}
                          </span>
                          {effectiveJam && effectiveJam !== '00:00' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {effectiveJam} WIB
                              </span>
                            </>
                          )}
                          {logProg && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-emerald-700">
                                {logProg.nama}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="text-sm font-semibold text-slate-900">
                          {subjectObj
                            ? `${act ? act.nama_kegiatan : log.activity_id} — ${subjectObj.nama_mapel}`
                            : act
                            ? act.nama_kegiatan
                            : log.activity_id}
                        </div>

                        <div className="text-xs text-slate-500">
                          {isUsingRecapDetail
                            ? 'Guru terjadwal: '
                            : 'Guru pengisi: '}
                          <span className="font-medium text-slate-700">
                            {teacherName}
                          </span>
                          {log.is_pengganti && (
                            <span className="text-sky-700"> (Badal)</span>
                          )}
                        </div>

                        {log.catatan && (
                          <div className="text-xs text-slate-600">
                            Catatan: {log.catatan}
                          </div>
                        )}
                      </div>

                      <div
                        className={`self-start sm:self-center shrink-0 px-2.5 py-1 rounded-lg border text-xs font-bold ${meta.borderClass} ${meta.textClass}`}
                      >
                        {badgeLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <StudentPeriodHistorySection
            studentId={selectedStudent.id}
            programs={resolvedConfig.programs}
            viewerMode="admin"
          />
        </section>
      )}

      {/* Fallback WhatsApp Copy Modal */}
      {waFallbackText && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Salin Laporan WhatsApp Santri
              </h3>
              <button
                type="button"
                onClick={() => setWaFallbackText(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={waFallbackText}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-mono text-slate-800 focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setWaFallbackText(null)}
                className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
