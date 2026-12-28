import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Download,
  FileText,
  Layers,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import {
  fetchMonthlyJournals,
  type MonthlyJournalsFetchResult,
} from '../services/dataService';
import type {
  Activity,
  AttendanceLog,
  MasterConfigBundle,
  MonthlyJournalEntry,
  Program,
  Schedule,
  ScheduleOverride,
  ScheduleUnit,
  Student,
  UserProfile,
} from '../types';
import {
  downloadCsvFile,
  findOverrideForSchedule,
  getEffectiveScheduleStartTime,
  getStudentsForSchedule,
  getUserAllowedUnits,
  getUserName,
  isScheduleUsableOnDate,
  slugifyFilenameSegment,
} from '../utils/attendanceUtils';
import {
  formatIndonesianMonth,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalMonthFolder,
  getTargetTypeLabel,
  getYesterdayDateString,
  isScheduleActiveOnDate,
  shiftDateString,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  getActivityTeacherLabel,
  getEffectiveScheduleWeight,
  inferActivityProgramId,
} from '../utils/masterConfigUtils';
import { deriveDriveThumbnailUrl } from '../utils/photoUtils';

interface GuruScheduleTabProps {
  selectedDate: string;
  onChangeDate: (date: string) => void;
  loadingLogs: boolean;
  currentUser: UserProfile;
  config: MasterConfigBundle;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  logsBySchedule: Record<string, AttendanceLog>;
  overrides: ScheduleOverride[];
  onOpenAttendance: (params: {
    schedule: Schedule;
    activity: Activity;
    existingLog?: AttendanceLog;
    isBadal: boolean;
    targetDate?: string;
  }) => void;
  onOpenKehadiranTab?: () => void;
  onPreviewPhoto: (url: string, caption: string) => void;
  onNotify: (message: string) => void;
}

type ScheduleSubTab = 'jadwal' | 'jurnal';
type StatusFilter = 'semua' | 'belum' | 'sudah';
type JournalModeFilter = 'semua' | 'reguler' | 'badal';
type SessionTimingState = 'ongoing' | 'next' | null;
type SchedulePickerModalType =
  | 'tanggal'
  | 'program'
  | 'bulan'
  | 'jurnal_program'
  | 'jurnal_kegiatan'
  | 'jurnal_kelompok'
  | null;

const INDONESIAN_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

interface TeacherJournalItem {
  id: string;
  entry: MonthlyJournalEntry;
  programId: string;
  program?: Program;
  activity?: Activity;
  schedule?: Schedule;
  activityName: string;
  subjectName: string;
  scheduleTime: string;
  jamKeLabel: string;
  unitLabel: string;
  weight: number;
  isPerJp: boolean;
  isPendingLocal?: boolean;
}

function escapeCsvCell(value: string | number | undefined): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseTimeToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function getCurrentLocalMinutes(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return getLocalDateString().slice(0, 7);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function buildCalendarCells(
  monthKey: string
): Array<{ day: number; dateStr: string } | null> {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return [];
  const firstDay = new Date(y, m - 1, 1);
  const leadingEmpty = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m, 0).getDate();
  const cells: Array<{ day: number; dateStr: string } | null> = [];
  for (let i = 0; i < leadingEmpty; i++) {
    cells.push(null);
  }
  const monthPrefix = `${y}-${String(m).padStart(2, '0')}`;
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push({
      day,
      dateStr: `${monthPrefix}-${String(day).padStart(2, '0')}`,
    });
  }
  return cells;
}

export const GuruScheduleTab: React.FC<GuruScheduleTabProps> = ({
  selectedDate,
  onChangeDate,
  loadingLogs,
  currentUser,
  config,
  activities,
  schedules,
  students,
  users,
  logsBySchedule,
  overrides,
  onOpenAttendance,
  onOpenKehadiranTab,
  onPreviewPhoto,
  onNotify,
}) => {
  const today = getLocalDateString();
  const yesterday = useMemo(() => getYesterdayDateString(today), [today]);
  const tomorrow = useMemo(() => shiftDateString(today, 1), [today]);
  const currentMonth = getLocalMonthFolder(today);
  const currentYear = Number(currentMonth.slice(0, 4));
  const isFutureDate = selectedDate > today;

  // Sub-tab state: 'jadwal' (default) | 'jurnal' (Jurnal Saya)
  const [activeSubTab, setActiveSubTab] = useState<ScheduleSubTab>('jadwal');

  // Shared Picker Dialog state (matches KehadiranTab UX)
  const [activePickerModal, setActivePickerModal] =
    useState<SchedulePickerModalType>(null);
  const [calendarViewMonth, setCalendarViewMonth] = useState<string>(() =>
    (selectedDate || today).slice(0, 7)
  );
  const [monthPickerYear, setMonthPickerYear] = useState<number>(() =>
    Number((selectedDate || today).slice(0, 4))
  );

  const [pickerSearchQuery, setPickerSearchQuery] = useState<string>('');

  useEffect(() => {
    setPickerSearchQuery('');
    if (activePickerModal === 'tanggal') {
      setCalendarViewMonth((selectedDate || today).slice(0, 7));
    } else if (activePickerModal === 'bulan') {
      setMonthPickerYear(Number(journalMonth.slice(0, 4)) || currentYear);
    }
  }, [activePickerModal, selectedDate, today]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!activePickerModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePickerModal(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePickerModal]);

  // Live clock (WIB local minutes) for ongoing / next session highlight today
  const [nowMinutes, setNowMinutes] = useState<number>(() =>
    getCurrentLocalMinutes()
  );

  useEffect(() => {
    if (activeSubTab !== 'jadwal' || selectedDate !== today) {
      return;
    }
    setNowMinutes(getCurrentLocalMinutes());
    const timer = window.setInterval(() => {
      setNowMinutes(getCurrentLocalMinutes());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [activeSubTab, selectedDate, today]);

  // Daftar Jadwal filters & search (Opsi 2: toggleable search button)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('semua');
  const [programFilter, setProgramFilter] = useState<string>('semua');
  const [scheduleSearchOpen, setScheduleSearchOpen] = useState<boolean>(false);
  const [scheduleSearchQuery, setScheduleSearchQuery] = useState<string>('');
  const scheduleSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!scheduleSearchOpen) return;
    const id = window.requestAnimationFrame(() => {
      scheduleSearchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [scheduleSearchOpen]);

  // Jurnal Saya filters, search & cached data state
  const [journalMonth, setJournalMonth] = useState<string>(() =>
    getLocalMonthFolder(selectedDate || today)
  );
  const [journalProgramFilter, setJournalProgramFilter] =
    useState<string>('semua');
  const [journalClassFilter, setJournalClassFilter] = useState<string>('semua');
  const [journalActivityFilter, setJournalActivityFilter] =
    useState<string>('semua');
  const [journalModeFilter, setJournalModeFilter] =
    useState<JournalModeFilter>('semua');
  const [journalSearchOpen, setJournalSearchOpen] = useState<boolean>(false);
  const [journalSearchQuery, setJournalSearchQuery] = useState<string>('');
  const journalSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!journalSearchOpen) return;
    const id = window.requestAnimationFrame(() => {
      journalSearchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [journalSearchOpen]);

  const [loadingJournals, setLoadingJournals] = useState(false);
  const [journalError, setJournalError] = useState<string | null>(null);
  const [journalSource, setJournalSource] = useState<
    MonthlyJournalsFetchResult['source'] | null
  >(null);
  const [fetchedJournalEntries, setFetchedJournalEntries] = useState<
    Record<string, { programId: string; entry: MonthlyJournalEntry }>
  >({});

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const scheduleMap = useMemo(
    () => new Map(schedules.map((s) => [s.id, s])),
    [schedules]
  );

  const programMap = useMemo(
    () => new Map(config.programs.map((p) => [p.id, p])),
    [config.programs]
  );

  const subjectMap = useMemo(
    () => new Map(config.subjects.map((s) => [s.id, s])),
    [config.subjects]
  );

  const allowedUnits = useMemo(
    () => getUserAllowedUnits(currentUser),
    [currentUser]
  );

  const allowedUnitSet = useMemo(
    () => new Set(allowedUnits),
    [allowedUnits]
  );

  // ==========================================
  // SUB-TAB 1: DAFTAR JADWAL
  // ==========================================

  // All schedules assigned to current user on selectedDate + any Badal sessions filled by current user
  const myItems = useMemo(() => {
    const activeOnDate = schedules.filter((s) =>
      isScheduleActiveOnDate(s.hari, selectedDate)
    );
    const mine = activeOnDate.filter((s) => {
      const log: AttendanceLog | undefined = Object.prototype.hasOwnProperty.call(
        logsBySchedule,
        s.id
      )
        ? logsBySchedule[s.id]
        : undefined;
      const isOwn = s.guru_utama_id === currentUser.uid;
      const isMyBadal = Boolean(log && log.guru_pengisi_id === currentUser.uid);
      if (!isOwn && !isMyBadal) return false;
      if (
        currentUser.role !== 'admin' &&
        !isOwn &&
        s.unit !== 'semua' &&
        !allowedUnitSet.has(s.unit)
      ) {
        return false;
      }
      const act = activityMap.get(s.activity_id);
      return isScheduleUsableOnDate(s, act, log, selectedDate);
    });

    return mine
      .flatMap((schedule) => {
        const activity = activityMap.get(schedule.activity_id);
        if (!activity) return [];
        const log: AttendanceLog | undefined = Object.prototype.hasOwnProperty.call(
          logsBySchedule,
          schedule.id
        )
          ? logsBySchedule[schedule.id]
          : undefined;
        const override = findOverrideForSchedule(
          overrides,
          selectedDate,
          schedule,
          activity
        );
        const programId =
          schedule.program_id || inferActivityProgramId(activity);
        const program = programMap.get(programId);
        const subject = schedule.subject_id
          ? subjectMap.get(schedule.subject_id)
          : undefined;
        const effectiveStartTime = getEffectiveScheduleStartTime(
          schedule,
          activity
        );
        return [
          {
            schedule,
            activity,
            log,
            override,
            programId,
            program,
            subject,
            effectiveStartTime,
          },
        ];
      })
      .sort((a, b) => {
        const timeCmp = a.effectiveStartTime.localeCompare(b.effectiveStartTime);
        if (timeCmp !== 0) return timeCmp;
        return a.schedule.target_grup.localeCompare(b.schedule.target_grup, 'id', {
          numeric: true,
        });
      });
  }, [
    schedules,
    selectedDate,
    logsBySchedule,
    currentUser.uid,
    currentUser.role,
    allowedUnitSet,
    activityMap,
    overrides,
    programMap,
    subjectMap,
  ]);

  // Identify ongoing and next upcoming session for Today (zero server reads)
  const sessionTimingById = useMemo(() => {
    const map = new Map<string, SessionTimingState>();
    if (selectedDate !== today) return map;

    let assignedNext = false;
    for (const item of myItems) {
      if (item.override) continue;
      const startMin = parseTimeToMinutes(item.effectiveStartTime);
      const rawEnd = item.schedule.jam_selesai
        ? parseTimeToMinutes(item.schedule.jam_selesai)
        : 0;
      const endMin = rawEnd > startMin ? rawEnd : startMin + 45;

      if (nowMinutes >= startMin && nowMinutes <= endMin) {
        map.set(item.schedule.id, 'ongoing');
      } else if (!assignedNext && !item.log && startMin > nowMinutes) {
        map.set(item.schedule.id, 'next');
        assignedNext = true;
      }
    }
    return map;
  }, [myItems, selectedDate, today, nowMinutes]);

  // Only show programs that actually have schedules in myItems
  const visibleProgramChips = useMemo(() => {
    const countsByProgram = new Map<string, number>();
    for (const item of myItems) {
      countsByProgram.set(
        item.programId,
        (countsByProgram.get(item.programId) || 0) + 1
      );
    }

    const activePrograms = config.programs.filter(
      (p) => p.aktif !== false && (countsByProgram.get(p.id) || 0) > 0
    );
    const knownIds = new Set(activePrograms.map((p) => p.id));
    const extras = myItems
      .map((item) => item.program)
      .filter(
        (p): p is NonNullable<typeof p> =>
          Boolean(p && !knownIds.has(p.id) && (countsByProgram.get(p.id) || 0) > 0)
      );
    const dedupExtras = Array.from(
      new Map(extras.map((p) => [p.id, p])).values()
    );
    return [...activePrograms, ...dedupExtras].map((prog) => ({
      prog,
      count: countsByProgram.get(prog.id) || 0,
    }));
  }, [config.programs, myItems]);

  // Keep programFilter valid when changing date
  useEffect(() => {
    if (programFilter === 'semua') return;
    const stillExists = visibleProgramChips.some(
      (c) => c.prog.id === programFilter
    );
    if (!stillExists) {
      setProgramFilter('semua');
    }
  }, [programFilter, visibleProgramChips]);

  const activeScheduleProgramEntry = useMemo(
    () =>
      visibleProgramChips.find((entry) => entry.prog.id === programFilter) ||
      null,
    [visibleProgramChips, programFilter]
  );

  const programFilteredItems = useMemo(() => {
    if (programFilter === 'semua') return myItems;
    return myItems.filter((item) => item.programId === programFilter);
  }, [myItems, programFilter]);

  const counts = useMemo(() => {
    let sudah = 0;
    let belum = 0;
    let libur = 0;
    for (const item of programFilteredItems) {
      if (item.override) libur++;
      else if (item.log) sudah++;
      else belum++;
    }
    return { total: programFilteredItems.length, sudah, belum, libur };
  }, [programFilteredItems]);

  const statusFilteredItems = useMemo(() => {
    if (statusFilter === 'sudah') {
      return programFilteredItems.filter(
        (item) => Boolean(item.log) && !item.override
      );
    }
    if (statusFilter === 'belum') {
      return programFilteredItems.filter(
        (item) => !item.log && !item.override
      );
    }
    return programFilteredItems;
  }, [programFilteredItems, statusFilter]);

  const filteredItems = useMemo(() => {
    const q = scheduleSearchQuery.trim().toLowerCase();
    if (!q) return statusFilteredItems;
    return statusFilteredItems.filter((item) => {
      const targetCategoryId =
        item.schedule.target_category_id ||
        item.activity.target_category_id ||
        item.activity.tipe_target;
      const targetLabel =
        item.schedule.target_grup === 'ALL'
          ? getTargetTypeLabel(targetCategoryId, config.group_categories)
          : item.schedule.target_grup;
      const haystack = [
        item.activity.nama_kegiatan,
        item.subject?.nama_mapel,
        item.program?.nama,
        targetLabel,
        item.effectiveStartTime,
        UNIT_LABELS[item.schedule.unit],
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [statusFilteredItems, scheduleSearchQuery, config.group_categories]);

  const handleToggleScheduleSearch = () => {
    setScheduleSearchOpen((prev) => {
      if (prev) setScheduleSearchQuery('');
      return !prev;
    });
  };

  // ==========================================
  // SUB-TAB 2: JURNAL SAYA (QUOTA-FRUGAL CACHED)
  // ==========================================

  const activePrograms = useMemo(
    () => (config.programs || []).filter((p) => p.aktif !== false),
    [config.programs]
  );

  const journalEnabledProgramIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const act of activities) {
      if ((act.mode_jurnal || 'off') !== 'off') {
        set.add(inferActivityProgramId(act));
      }
    }
    for (const sch of schedules) {
      const act = activityMap.get(sch.activity_id);
      if (act && (act.mode_jurnal || 'off') !== 'off') {
        set.add(sch.program_id || inferActivityProgramId(act));
      }
    }
    return set;
  }, [activities, schedules, activityMap]);

  const hasAssignedJournalSchedule = useMemo(
    () =>
      schedules.some((sch) => {
        if (sch.guru_utama_id !== currentUser.uid) return false;
        const act = activityMap.get(sch.activity_id);
        return Boolean(act && (act.mode_jurnal || 'off') !== 'off');
      }),
    [schedules, currentUser.uid, activityMap]
  );

  // Programs directly relevant to this teacher's journaled classes (avoids shard reads for non-journal programs)
  const teacherRelevantProgramIds = useMemo(() => {
    const idSet = new Set<string>();
    for (const sch of schedules) {
      if (sch.guru_utama_id !== currentUser.uid) continue;
      const act = activityMap.get(sch.activity_id);
      if (!act || (act.mode_jurnal || 'off') === 'off') continue;
      const pid = sch.program_id || inferActivityProgramId(act);
      if (pid) idSet.add(pid);
    }
    for (const log of Object.values(logsBySchedule)) {
      if (!log || log.guru_pengisi_id !== currentUser.uid) continue;
      const hasJournalText =
        Boolean((log.jurnal_materi || '').trim()) ||
        Boolean((log.jurnal_referensi || '').trim()) ||
        Boolean((log.jurnal_tindak_lanjut || '').trim());
      if (!hasJournalText) continue;
      const sch = scheduleMap.get(log.schedule_id);
      const act = activityMap.get(log.activity_id);
      const pid =
        log.program_id ||
        sch?.program_id ||
        (act ? inferActivityProgramId(act) : '');
      if (pid) idSet.add(pid);
    }
    if (idSet.size === 0 && Array.isArray(currentUser.program_ids)) {
      for (const pid of currentUser.program_ids) {
        if (pid && journalEnabledProgramIdSet.has(pid)) {
          idSet.add(pid);
        }
      }
    }
    if (idSet.size === 0) {
      for (const prog of activePrograms) {
        if (journalEnabledProgramIdSet.has(prog.id)) {
          idSet.add(prog.id);
        }
      }
    }
    return Array.from(idSet);
  }, [
    schedules,
    logsBySchedule,
    currentUser.uid,
    currentUser.program_ids,
    activityMap,
    scheduleMap,
    activePrograms,
    journalEnabledProgramIdSet,
  ]);

  const teacherJournalPrograms = useMemo(() => {
    const idSet = new Set(teacherRelevantProgramIds);
    return activePrograms.filter(
      (p) => idSet.has(p.id) && journalEnabledProgramIdSet.has(p.id)
    );
  }, [activePrograms, teacherRelevantProgramIds, journalEnabledProgramIdSet]);

  useEffect(() => {
    if (journalProgramFilter === 'semua') return;
    if (
      teacherJournalPrograms.length <= 1 ||
      !teacherJournalPrograms.some((p) => p.id === journalProgramFilter)
    ) {
      setJournalProgramFilter('semua');
    }
  }, [journalProgramFilter, teacherJournalPrograms]);

  const canShowJournalSubTab =
    journalEnabledProgramIdSet.size > 0 ||
    Object.keys(fetchedJournalEntries).length > 0;

  useEffect(() => {
    if (!canShowJournalSubTab && activeSubTab === 'jurnal') {
      setActiveSubTab('jadwal');
    }
  }, [canShowJournalSubTab, activeSubTab]);

  // Exact unit shards needed per program for this teacher (prevents reading irrelevant unit shards)
  const getUnitsForProgramFetch = useCallback(
    (progId: string): ScheduleUnit[] => {
      const units = new Set<ScheduleUnit>(
        currentUser.role === 'admin' ? ['putra', 'putri'] : allowedUnits
      );
      const hasCombined = schedules.some((sch) => {
        if (sch.unit !== 'semua') return false;
        const act = activityMap.get(sch.activity_id);
        const resolvedProg =
          sch.program_id || (act ? inferActivityProgramId(act) : 'ponpes');
        return resolvedProg === progId;
      });
      if (hasCombined) {
        units.add('semua');
      }
      return Array.from(units);
    },
    [currentUser.role, allowedUnits, schedules, activityMap]
  );

  const loadMyJournals = useCallback(
    async (forceRefresh = false) => {
      if (!journalMonth || !/^[0-9]{4}-[0-9]{2}$/.test(journalMonth)) return;
      const targetProgramIds =
        journalProgramFilter === 'semua'
          ? teacherRelevantProgramIds
          : [journalProgramFilter];
      if (targetProgramIds.length === 0) {
        setFetchedJournalEntries({});
        setJournalSource('missing');
        return;
      }

      setLoadingJournals(true);
      setJournalError(null);
      try {
        const results = await Promise.all(
          targetProgramIds.map(async (progId) => {
            const units = getUnitsForProgramFetch(progId);
            const res = await fetchMonthlyJournals(
              journalMonth,
              progId,
              undefined,
              { forceRefresh, units }
            );
            return { progId, res };
          })
        );

        const nextEntries: Record<
          string,
          { programId: string; entry: MonthlyJournalEntry }
        > = {};
        let resolvedSource: MonthlyJournalsFetchResult['source'] = 'missing';
        let anyServer = false;
        let anyCache = false;
        let anyLocal = false;
        let anyDenied = false;
        let anyOffline = false;

        for (const { progId, res } of results) {
          if (res.source === 'server') anyServer = true;
          else if (res.source === 'cache') anyCache = true;
          else if (res.source === 'local') anyLocal = true;
          else if (res.source === 'permission_denied') anyDenied = true;
          else if (res.source === 'offline') anyOffline = true;

          for (const [logId, entry] of Object.entries(res.entries || {})) {
            if (!entry || entry.g !== currentUser.uid) continue;
            nextEntries[logId] = { programId: progId, entry };
          }
        }

        if (anyLocal) resolvedSource = 'local';
        else if (anyServer) resolvedSource = 'server';
        else if (anyCache) resolvedSource = 'cache';
        else if (anyDenied) resolvedSource = 'permission_denied';
        else if (anyOffline) resolvedSource = 'offline';

        setFetchedJournalEntries(nextEntries);
        setJournalSource(resolvedSource);

        if (forceRefresh) {
          onNotify(
            `Jurnal mengajar bulan ${formatIndonesianMonth(journalMonth)} disegarkan.`
          );
        }
      } catch (err) {
        setJournalError(
          err instanceof Error
            ? err.message
            : 'Gagal memuat riwayat jurnal mengajar.'
        );
      } finally {
        setLoadingJournals(false);
      }
    },
    [
      journalMonth,
      journalProgramFilter,
      teacherRelevantProgramIds,
      getUnitsForProgramFetch,
      currentUser.uid,
      onNotify,
    ]
  );

  // Lazy-load journals ONLY when user opens the 'Jurnal Saya' sub-tab
  useEffect(() => {
    if (activeSubTab !== 'jurnal') return;
    setJournalClassFilter('semua');
    setJournalActivityFilter('semua');
    loadMyJournals(false);
  }, [activeSubTab, loadMyJournals]);

  // Merge fetched monthly_journals with any local/pending logs on selectedDate in the same month
  const myJournalItems = useMemo<TeacherJournalItem[]>(() => {
    const mergedMap = new Map<
      string,
      { programId: string; entry: MonthlyJournalEntry; isPendingLocal?: boolean }
    >();

    for (const [id, item] of Object.entries(fetchedJournalEntries)) {
      mergedMap.set(id, item);
    }

    // Overlay selectedDate's own logs that have journal fields (handles offline pending_sync immediately)
    for (const log of Object.values(logsBySchedule)) {
      if (!log || log.guru_pengisi_id !== currentUser.uid) continue;
      if (!log.tanggal || log.tanggal.slice(0, 7) !== journalMonth) continue;
      const materi = (log.jurnal_materi || '').trim();
      const ref = (log.jurnal_referensi || '').trim();
      const tl = (log.jurnal_tindak_lanjut || '').trim();
      if (!materi && !ref && !tl) continue;

      const sch = scheduleMap.get(log.schedule_id);
      const act = activityMap.get(log.activity_id);
      const progId =
        log.program_id ||
        sch?.program_id ||
        (act ? inferActivityProgramId(act) : 'ponpes');
      if (
        journalProgramFilter !== 'semua' &&
        progId !== journalProgramFilter
      ) {
        continue;
      }

      const existing = mergedMap.get(log.id);
      const weight =
        typeof log.jp_weight === 'number' &&
        Number.isFinite(log.jp_weight) &&
        log.jp_weight > 0
          ? Math.round(log.jp_weight)
          : sch
          ? getEffectiveScheduleWeight(sch, act, config.score_settings)
          : 1;

      mergedMap.set(log.id, {
        programId: progId,
        isPendingLocal: Boolean(log.pending_sync),
        entry: {
          t: log.tanggal,
          a: log.activity_id,
          s: log.schedule_id,
          ...(log.subject_id ? { sub: log.subject_id } : {}),
          g: log.guru_pengisi_id,
          ...(log.guru_pengisi_nama ? { gn: log.guru_pengisi_nama } : {}),
          ...(log.is_pengganti ? { badal: true } : {}),
          w: weight,
          grup: log.target_grup,
          materi,
          ...(ref ? { ref } : {}),
          ...(tl ? { tl } : {}),
          ...(existing?.entry.internal
            ? { internal: existing.entry.internal }
            : {}),
          updated_at: log.waktu_kirim || existing?.entry.updated_at || '',
        },
      });
    }

    const list: TeacherJournalItem[] = [];
    for (const [id, { programId, entry, isPendingLocal }] of mergedMap.entries()) {
      if (!entry.t) continue;
      const act = activityMap.get(entry.a);
      const sch = scheduleMap.get(entry.s);
      const prog = programMap.get(programId);
      const sub = entry.sub ? subjectMap.get(entry.sub) : undefined;
      const weight =
        typeof entry.w === 'number' && Number.isFinite(entry.w) && entry.w > 0
          ? entry.w
          : sch
          ? getEffectiveScheduleWeight(sch, act, config.score_settings)
          : 1;
      const scheduleTime = sch
        ? getEffectiveScheduleStartTime(sch, act)
        : act?.jam_mulai || '';
      const unitLabel = sch?.unit ? UNIT_LABELS[sch.unit] : '';

      list.push({
        id,
        entry,
        programId,
        program: prog,
        activity: act,
        schedule: sch,
        activityName: act?.nama_kegiatan || entry.a,
        subjectName: sub?.nama_mapel || (entry.sub ? entry.sub : ''),
        scheduleTime,
        jamKeLabel: sch?.jam_ke_label || '',
        unitLabel,
        weight,
        isPerJp: prog?.counting_mode === 'per_jp',
        isPendingLocal,
      });
    }

    return list.sort((a, b) => {
      if (a.entry.t !== b.entry.t) return b.entry.t.localeCompare(a.entry.t);
      if (a.scheduleTime !== b.scheduleTime) {
        return b.scheduleTime.localeCompare(a.scheduleTime);
      }
      return a.entry.grup.localeCompare(b.entry.grup, 'id', { numeric: true });
    });
  }, [
    fetchedJournalEntries,
    logsBySchedule,
    currentUser.uid,
    journalMonth,
    journalProgramFilter,
    scheduleMap,
    activityMap,
    programMap,
    subjectMap,
    config.score_settings,
  ]);

  const journalActivityOptions = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const item of myJournalItems) {
      const key = item.entry.sub ? `sub:${item.entry.sub}` : `act:${item.entry.a}`;
      const label = item.subjectName || item.activityName;
      if (!label) continue;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { label, count: 1 });
      }
    }
    return Array.from(map.entries())
      .map(([key, val]) => ({ key, label: val.label, count: val.count }))
      .sort((a, b) => a.label.localeCompare(b.label, 'id'));
  }, [myJournalItems]);

  useEffect(() => {
    if (journalActivityFilter === 'semua') return;
    if (
      journalActivityOptions.length <= 1 ||
      !journalActivityOptions.some((opt) => opt.key === journalActivityFilter)
    ) {
      setJournalActivityFilter('semua');
    }
  }, [journalActivityFilter, journalActivityOptions]);

  const activityScopedJournalItems = useMemo(() => {
    if (journalActivityFilter === 'semua') return myJournalItems;
    return myJournalItems.filter((item) => {
      const key = item.entry.sub ? `sub:${item.entry.sub}` : `act:${item.entry.a}`;
      return key === journalActivityFilter;
    });
  }, [myJournalItems, journalActivityFilter]);

  const journalClassOptions = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of activityScopedJournalItems) {
      const cls = item.entry.grup.trim();
      if (!cls) continue;
      map.set(cls, (map.get(cls) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([cls, count]) => ({ cls, count }))
      .sort((a, b) => a.cls.localeCompare(b.cls, 'id', { numeric: true }));
  }, [activityScopedJournalItems]);

  useEffect(() => {
    if (journalClassFilter === 'semua') return;
    if (
      journalClassOptions.length <= 1 ||
      !journalClassOptions.some((opt) => opt.cls === journalClassFilter)
    ) {
      setJournalClassFilter('semua');
    }
  }, [journalClassFilter, journalClassOptions]);

  const baseJournalItems = useMemo(() => {
    const q = journalSearchQuery.trim().toLowerCase();
    return activityScopedJournalItems.filter((item) => {
      if (
        journalClassFilter !== 'semua' &&
        item.entry.grup.trim() !== journalClassFilter
      ) {
        return false;
      }
      if (q) {
        const haystack = [
          item.entry.materi,
          item.entry.ref,
          item.entry.tl,
          item.entry.internal,
          item.entry.grup,
          item.activityName,
          item.subjectName,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [activityScopedJournalItems, journalClassFilter, journalSearchQuery]);

  const filteredJournalItems = useMemo(() => {
    if (journalModeFilter === 'semua') return baseJournalItems;
    if (journalModeFilter === 'reguler') {
      return baseJournalItems.filter((item) => !item.entry.badal);
    }
    return baseJournalItems.filter((item) => Boolean(item.entry.badal));
  }, [baseJournalItems, journalModeFilter]);

  const journalSummary = useMemo(() => {
    let totalSesi = 0;
    let totalBobot = 0;
    let badalSesi = 0;
    let badalBobot = 0;
    let hasPerJp = false;
    for (const item of baseJournalItems) {
      totalSesi += 1;
      totalBobot += item.weight;
      if (item.isPerJp) hasPerJp = true;
      if (item.entry.badal) {
        badalSesi += 1;
        badalBobot += item.weight;
      }
    }
    return {
      totalSesi,
      totalBobot,
      badalSesi,
      badalBobot,
      regulerSesi: totalSesi - badalSesi,
      regulerBobot: totalBobot - badalBobot,
      weightUnit: hasPerJp ? 'JP' : 'bobot',
    };
  }, [baseJournalItems]);

  const handleDownloadMyJournalCsv = () => {
    if (filteredJournalItems.length === 0) return;
    const header = [
      'Tanggal',
      'Jam',
      'Program',
      'Kegiatan',
      'Mapel',
      'Kelas/Grup',
      'Unit',
      'Status',
      'Bobot/JP',
      'Materi / Pokok Bahasan',
      'Referensi / Kitab',
      'Tindak Lanjut / PR',
      'Catatan Internal',
    ];
    const rows = filteredJournalItems.map((item) => [
      item.entry.t,
      item.scheduleTime,
      item.program?.nama || item.programId,
      item.activityName,
      item.subjectName,
      item.entry.grup,
      item.unitLabel,
      item.entry.badal ? 'Pengganti' : 'Reguler',
      item.weight,
      item.entry.materi,
      item.entry.ref || '',
      item.entry.tl || '',
      item.entry.internal || '',
    ]);
    const csv = [
      header.map(escapeCsvCell).join(','),
      ...rows.map((r) => r.map(escapeCsvCell).join(',')),
    ].join('\r\n');
    const teacherSlug = slugifyFilenameSegment(currentUser.nama || 'guru');
    downloadCsvFile(csv, `jurnal-${teacherSlug}-${journalMonth}.csv`);
    onNotify(
      `CSV ${filteredJournalItems.length} entri jurnal Anda (${formatIndonesianMonth(journalMonth)}) berhasil diunduh.`
    );
  };

  return (
    <div className="space-y-3">
      {/* KOTAK 1: PENGALIH SUB-TAB (Daftar Jadwal | Jurnal Saya) */}
      {canShowJournalSubTab && (
        <div
          role="tablist"
          aria-label="Pilih tampilan jadwal atau jurnal saya"
          className="grid grid-cols-2 sm:inline-grid p-1 rounded-xl border border-slate-200 bg-slate-100/80"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'jadwal'}
            onClick={() => setActiveSubTab('jadwal')}
            className={`min-h-[36px] px-4 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
              activeSubTab === 'jadwal'
                ? 'bg-white text-emerald-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Daftar Jadwal</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'jurnal'}
            onClick={() => setActiveSubTab('jurnal')}
            className={`min-h-[36px] px-4 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
              activeSubTab === 'jurnal'
                ? 'bg-white text-emerald-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Jurnal Saya</span>
          </button>
        </div>
      )}

      {/* ========================================== */}
      {/* SUB-TAB 1: DAFTAR JADWAL                   */}
      {/* ========================================== */}
      {activeSubTab === 'jadwal' && (
        <div className="space-y-3">
          {/* KOTAK 2: KENDALI TANGGAL & PROGRAM (Gaya seragam dengan Kotak 1 Kehadiran) */}
          <section
            aria-label="Kendali tanggal dan program jadwal"
            className="rounded-xl border-[1.5px] border-slate-300 bg-white divide-y divide-slate-200/80 shadow-xs overflow-hidden"
          >
            {/* Row 1: Tanggal */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => setActivePickerModal('tanggal')}
                aria-haspopup="dialog"
                aria-expanded={activePickerModal === 'tanggal'}
                className="flex-1 min-w-0 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1 flex items-center">
                  <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                    <Calendar className="w-4 h-4 text-slate-500 shrink-0" />
                    <span className="text-sm font-semibold text-slate-800 truncate">
                      Tanggal
                    </span>
                  </div>
                  <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                    <span className="text-slate-700 font-medium">
                      {formatShortIndonesianDate(selectedDate)}
                      {selectedDate === today
                        ? ' · Hari ini'
                        : selectedDate === yesterday
                        ? ' · Kemarin'
                        : selectedDate === tomorrow
                        ? ' · Besok'
                        : ''}
                    </span>
                  </span>
                </div>
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
              {selectedDate !== today && (
                <button
                  type="button"
                  onClick={() => onChangeDate(today)}
                  className="min-h-[30px] mr-2.5 px-2 rounded-lg text-[11px] font-bold text-emerald-700 hover:bg-emerald-50 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  Hari ini
                </button>
              )}
            </div>

            {/* Row 2: Program (muncul otomatis bila guru memiliki >1 program aktif pada tanggal ini) */}
            {visibleProgramChips.length > 1 && (
              <div>
                <button
                  type="button"
                  onClick={() => setActivePickerModal('program')}
                  aria-haspopup="dialog"
                  aria-expanded={activePickerModal === 'program'}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1 flex items-center">
                    <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                      <Layers className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="text-sm font-semibold text-slate-800 truncate">
                        Program
                      </span>
                    </div>
                    <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                      <span className="text-slate-700 font-medium">
                        {activeScheduleProgramEntry
                          ? `${activeScheduleProgramEntry.prog.nama} (${activeScheduleProgramEntry.count})`
                          : `Semua Program (${myItems.length})`}
                      </span>
                    </span>
                  </div>
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              </div>
            )}
          </section>

          {/* KOTAK 3: DAFTAR KEGIATAN */}
          <section
            aria-label="Daftar kegiatan"
            className="rounded-xl border-[1.5px] border-slate-300 bg-white shadow-xs overflow-hidden"
          >
            {/* Header Kotak 3 (mirip header Daftar Hadir + tombol Cari opsional) */}
            <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ClipboardCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <h2 className="text-sm font-semibold text-slate-800 truncate">
                  Daftar Kegiatan
                </h2>
              </div>

              {programFilteredItems.length > 0 && (
                <button
                  type="button"
                  onClick={handleToggleScheduleSearch}
                  aria-pressed={scheduleSearchOpen}
                  aria-label="Cari kegiatan, mapel, atau kelompok"
                  className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                    scheduleSearchOpen
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <Search className="w-3.5 h-3.5 shrink-0" />
                  <span>Cari</span>
                </button>
              )}
            </div>

            {/* Toggleable Search Bar (0px height when closed — Opsi 2) */}
            {scheduleSearchOpen && programFilteredItems.length > 0 && (
              <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/40">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 text-emerald-700 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={scheduleSearchInputRef}
                    type="search"
                    value={scheduleSearchQuery}
                    onChange={(e) => setScheduleSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        handleToggleScheduleSearch();
                      }
                    }}
                    placeholder="Cari kegiatan, mapel, atau kelas..."
                    aria-label="Cari kegiatan, mapel, atau kelas"
                    className="w-full h-9 pl-9 pr-20 rounded-lg border border-emerald-500 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    {scheduleSearchQuery.trim() && (
                      <span className="text-[11px] font-mono font-medium text-slate-400 tabular-nums pr-0.5">
                        {filteredItems.length}/{statusFilteredItems.length}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (scheduleSearchQuery) {
                          setScheduleSearchQuery('');
                          scheduleSearchInputRef.current?.focus();
                        } else {
                          setScheduleSearchOpen(false);
                        }
                      }}
                      aria-label={
                        scheduleSearchQuery
                          ? 'Hapus kata kunci'
                          : 'Tutup pencarian'
                      }
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Compact Status Filter Strip (Semua | Belum | Sudah) */}
            <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/40 space-y-1.5">
              <div
                role="tablist"
                aria-label="Filter status kegiatan"
                className="grid grid-cols-3 gap-1.5 sm:inline-flex sm:items-center sm:gap-1.5 tabular-nums"
              >
                {(
                  [
                    {
                      id: 'semua' as const,
                      label: 'Semua',
                      count: counts.total,
                      activeCls: 'border-slate-800 bg-slate-800 text-white',
                      idleCls:
                        'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                    },
                    {
                      id: 'belum' as const,
                      label: 'Belum',
                      count: counts.belum,
                      activeCls: 'border-amber-600 bg-amber-600 text-white',
                      idleCls:
                        'border-slate-200 bg-white text-amber-800 hover:bg-amber-50/60',
                    },
                    {
                      id: 'sudah' as const,
                      label: 'Sudah',
                      count: counts.sudah,
                      activeCls: 'border-emerald-700 bg-emerald-700 text-white',
                      idleCls:
                        'border-slate-200 bg-white text-emerald-800 hover:bg-emerald-50/60',
                    },
                  ] as const
                ).map((tab) => {
                  const active = statusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStatusFilter(tab.id)}
                      className={`min-h-[32px] px-2.5 sm:px-3 rounded-lg border text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
                        active ? tab.activeCls : tab.idleCls
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span>({tab.count})</span>
                    </button>
                  );
                })}
              </div>

              {counts.libur > 0 && (
                <p className="text-[11px] text-amber-800 flex items-center gap-1.5">
                  <CalendarOff className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <span>
                    Termasuk <strong>{counts.libur}</strong> kegiatan
                    diliburkan (tampil di tab{' '}
                    <button
                      type="button"
                      onClick={() => setStatusFilter('semua')}
                      className="font-semibold underline underline-offset-2 cursor-pointer"
                    >
                      Semua
                    </button>
                    ).
                  </span>
                </p>
              )}
            </div>

            {/* Body Kotak 3 */}
            <div className="p-3 sm:p-3.5 bg-slate-50/35">
              {loadingLogs ? (
                <div className="py-8 flex items-center justify-center gap-2.5 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                  <span>Memuat daftar kegiatan...</span>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-7 px-3 text-center space-y-2.5">
                  <div className="w-11 h-11 rounded-2xl bg-white border border-slate-200 text-slate-500 flex items-center justify-center mx-auto">
                    <ClipboardCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-slate-900">
                      {scheduleSearchQuery.trim()
                        ? 'Tidak ada kegiatan yang cocok'
                        : statusFilter === 'belum'
                        ? 'Semua kegiatan sudah diabsen'
                        : statusFilter === 'sudah'
                        ? 'Belum ada kegiatan yang diabsen'
                        : 'Tidak ada kegiatan pada pilihan ini'}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md mx-auto">
                      {scheduleSearchQuery.trim() ? (
                        'Coba kata kunci lain atau bersihkan pencarian.'
                      ) : (
                        <>
                          Ingin menggantikan kelas guru lain? Pilih kelompoknya
                          langsung di{' '}
                          {onOpenKehadiranTab ? (
                            <button
                              type="button"
                              onClick={onOpenKehadiranTab}
                              className="font-semibold text-emerald-700 hover:text-emerald-800 underline underline-offset-2 cursor-pointer"
                            >
                              tab Kehadiran
                            </button>
                          ) : (
                            'tab Kehadiran'
                          )}
                          .
                        </>
                      )}
                    </p>
                  </div>
                  {scheduleSearchQuery.trim() ? (
                    <button
                      type="button"
                      onClick={() => setScheduleSearchQuery('')}
                      className="min-h-[34px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                    >
                      Bersihkan Pencarian
                    </button>
                  ) : (
                    statusFilter !== 'semua' &&
                    counts.total > 0 && (
                      <button
                        type="button"
                        onClick={() => setStatusFilter('semua')}
                        className="min-h-[34px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                      >
                        Tampilkan Semua Kegiatan ({counts.total})
                      </button>
                    )
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3">
                  {filteredItems.map(
                    ({
                      schedule,
                      activity,
                      log,
                      override,
                      program,
                      subject,
                      effectiveStartTime,
                    }) => {
                      const roster = getStudentsForSchedule(
                        students,
                        activity,
                        schedule,
                        selectedDate
                      );
                      const hasNoStudents = roster.length === 0;
                      const absentCount = log
                        ? Object.keys(log.tidak_hadir || {}).length
                        : 0;
                      const hadirCount = Math.max(
                        0,
                        roster.length - absentCount
                      );
                      const isOwnSchedule =
                        schedule.guru_utama_id === currentUser.uid;
                      const isFilledByMe =
                        Boolean(log) &&
                        log!.guru_pengisi_id === currentUser.uid;
                      const canDirectEdit =
                        Boolean(log) &&
                        (isFilledByMe || currentUser.role === 'admin');
                      const canTakeOver =
                        Boolean(log) && !canDirectEdit && isOwnSchedule;
                      const isBadalByMe =
                        Boolean(log) &&
                        log!.is_pengganti &&
                        isFilledByMe &&
                        !isOwnSchedule;
                      const isPiketByMe =
                        Boolean(log) &&
                        !log!.is_pengganti &&
                        isFilledByMe &&
                        !isOwnSchedule;
                      const isKbmWithSubject =
                        activity.mode === 'kbm' && Boolean(subject);
                      const isPerJp = program?.counting_mode === 'per_jp';
                      const jpWeight = getEffectiveScheduleWeight(
                        schedule,
                        activity,
                        config.score_settings
                      );
                      const showWeightMeta =
                        isPerJp ||
                        jpWeight > 1 ||
                        Boolean(schedule.jam_ke_label);
                      const weightMetaText = schedule.jam_ke_label
                        ? `${schedule.jam_ke_label} (${jpWeight} ${
                            isPerJp ? 'JP' : 'bobot'
                          })`
                        : isPerJp
                        ? `${jpWeight} JP`
                        : `Bobot ${jpWeight}`;
                      const targetCategoryId =
                        schedule.target_category_id ||
                        activity.target_category_id ||
                        activity.tipe_target;
                      const thumbSrc = log
                        ? log.foto_thumb ||
                          deriveDriveThumbnailUrl(log.foto_url)
                        : '';
                      const teacherLabel = getActivityTeacherLabel(
                        activity.id,
                        config.score_settings,
                        schedule.unit
                      );
                      const timingState =
                        sessionTimingById.get(schedule.id) || null;

                      const cardBorderClass =
                        timingState === 'ongoing'
                          ? 'border-emerald-400 ring-1 ring-emerald-500/20 bg-white'
                          : timingState === 'next'
                          ? 'border-sky-300 bg-white'
                          : 'border-slate-200 bg-white hover:border-slate-300';

                      return (
                        <article
                          key={schedule.id}
                          className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition-colors ${cardBorderClass}`}
                        >
                          <div className="space-y-1.5">
                            {/* Top Metadata Line */}
                            <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs text-slate-500">
                              <div className="min-w-0 flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
                                <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-700 tabular-nums shrink-0">
                                  <Clock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  {effectiveStartTime}
                                  {schedule.jam_selesai
                                    ? `–${schedule.jam_selesai}`
                                    : ''}{' '}
                                  WIB
                                </span>
                                {showWeightMeta && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono font-semibold text-indigo-700 tabular-nums shrink-0">
                                      {weightMetaText}
                                    </span>
                                  </>
                                )}
                                {program && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="truncate">
                                      {program.nama}
                                    </span>
                                  </>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {timingState === 'ongoing' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold whitespace-nowrap">
                                    Berlangsung
                                  </span>
                                )}
                                {timingState === 'next' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[10px] font-bold whitespace-nowrap">
                                    Berikutnya
                                  </span>
                                )}
                                <span
                                  className={`font-medium ${
                                    schedule.unit === 'semua'
                                      ? 'text-indigo-700 font-semibold'
                                      : 'text-slate-600'
                                  }`}
                                >
                                  {schedule.unit === 'semua'
                                    ? 'Putra & Putri'
                                    : `Unit ${UNIT_LABELS[schedule.unit]}`}
                                </span>
                              </div>
                            </div>

                            {/* Title & Group Subline */}
                            <div>
                              <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
                                {isKbmWithSubject
                                  ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
                                  : activity.nama_kegiatan}
                              </h3>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-600">
                                <span className="font-semibold text-slate-800">
                                  {schedule.target_grup === 'ALL'
                                    ? getTargetTypeLabel(
                                        targetCategoryId,
                                        config.group_categories
                                      )
                                    : schedule.target_grup}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className="text-slate-300"
                                >
                                  ·
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 tabular-nums ${
                                    hasNoStudents
                                      ? 'text-amber-700 font-medium'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  <Users className="w-3 h-3 shrink-0" />
                                  {roster.length} santri
                                </span>

                                {/* Show teacher name only when covering/replacing someone else */}
                                {!isOwnSchedule && !isBadalByMe && (
                                  <>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="text-slate-600">
                                      {teacherLabel}:{' '}
                                      {getUserName(
                                        users,
                                        schedule.guru_utama_id
                                      )}
                                    </span>
                                  </>
                                )}
                                {isBadalByMe && (
                                  <>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="font-semibold text-sky-700">
                                      Pengganti · Menggantikan{' '}
                                      {getUserName(
                                        users,
                                        schedule.guru_utama_id
                                      )}
                                    </span>
                                  </>
                                )}
                                {isPiketByMe && (
                                  <>
                                    <span
                                      aria-hidden="true"
                                      className="text-slate-300"
                                    >
                                      ·
                                    </span>
                                    <span className="font-semibold text-teal-700">
                                      Piket oleh Anda
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            {/* Concise Status Strip */}
                            <div className="pt-2 border-t border-slate-100">
                              {override ? (
                                <div className="flex items-start gap-2 text-xs text-amber-800">
                                  <CalendarOff className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                                  <span>
                                    <strong className="font-semibold">
                                      Diliburkan:
                                    </strong>{' '}
                                    {override.alasan}
                                  </span>
                                </div>
                              ) : log ? (
                                <div className="flex items-center justify-between gap-2.5">
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div
                                      className={`flex items-start gap-1.5 text-xs ${
                                        log.pending_sync
                                          ? 'text-amber-800'
                                          : 'text-emerald-800'
                                      }`}
                                    >
                                      {log.pending_sync ? (
                                        <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                                      ) : (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                                      )}
                                      <div className="min-w-0">
                                        <span className="font-semibold">
                                          {log.pending_sync
                                            ? 'Menunggu terkirim (Antrean perangkat)'
                                            : isFilledByMe
                                            ? 'Sudah Anda absen'
                                            : `Diisi oleh ${getUserName(
                                                users,
                                                log.guru_pengisi_id
                                              )}`}
                                        </span>
                                        {log.is_pengganti &&
                                          log.alasan_ganti && (
                                            <span className="text-slate-600">
                                              {' '}
                                              ({log.alasan_ganti})
                                            </span>
                                          )}
                                      </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-600 tabular-nums pl-5">
                                      <span>Hadir {hadirCount}</span>
                                      <span aria-hidden="true">·</span>
                                      <span>Tidak Hadir {absentCount}</span>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono">
                                        {log.waktu_kirim.slice(11, 16) ||
                                          log.waktu_kirim}{' '}
                                        WIB
                                      </span>
                                    </div>
                                  </div>

                                  {thumbSrc && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onPreviewPhoto(
                                          log.foto_url || log.foto_thumb,
                                          `${
                                            isKbmWithSubject
                                              ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
                                              : activity.nama_kegiatan
                                          } · ${schedule.target_grup}`
                                        )
                                      }
                                      aria-label="Lihat foto bukti"
                                      className="shrink-0 w-9 h-9 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 cursor-pointer"
                                    >
                                      <img
                                        src={thumbSrc}
                                        alt={`Bukti ${schedule.target_grup}`}
                                        loading="lazy"
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                    </button>
                                  )}
                                </div>
                              ) : isFutureDate ? (
                                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                                  <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                  <span>Belum dibuka (Tanggal mendatang)</span>
                                </div>
                              ) : hasNoStudents ? (
                                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                                  <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <span>
                                    Belum ada santri aktif pada jadwal ini
                                  </span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800">
                                  <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  <span>Belum diabsen</span>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Single Action Footer (Option A -> jumps directly to tab Kehadiran) */}
                          <div className="pt-0.5">
                            {override ? (
                              <button
                                type="button"
                                disabled
                                className="w-full min-h-[40px] px-4 rounded-xl bg-slate-100 text-slate-400 text-xs sm:text-sm font-medium flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                <span>Diliburkan</span>
                              </button>
                            ) : isFutureDate ? (
                              <button
                                type="button"
                                disabled
                                className="w-full min-h-[40px] px-4 rounded-xl border border-slate-200 bg-slate-100 text-slate-500 text-xs sm:text-sm font-medium flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                <span>Belum Dibuka</span>
                              </button>
                            ) : log ? (
                              canDirectEdit ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenAttendance({
                                      schedule,
                                      activity,
                                      existingLog: log,
                                      isBadal: Boolean(log.is_pengganti),
                                      targetDate: selectedDate,
                                    })
                                  }
                                  className="w-full min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  <span className="truncate">
                                    Buka &amp; Edit di Kehadiran
                                  </span>
                                </button>
                              ) : canTakeOver ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenAttendance({
                                      schedule,
                                      activity,
                                      existingLog: log,
                                      isBadal: false,
                                      targetDate: selectedDate,
                                    })
                                  }
                                  className="w-full min-h-[40px] px-4 rounded-xl border border-sky-200 bg-sky-50/70 hover:bg-sky-100/70 text-sky-900 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                                  <span className="truncate">
                                    Ambil Alih &amp; Edit
                                  </span>
                                </button>
                              ) : (
                                <div className="w-full min-h-[40px] px-3 rounded-xl bg-slate-50 text-slate-500 text-xs font-medium flex items-center justify-center gap-1.5 min-w-0">
                                  <Lock className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">
                                    Terkunci (Diisi oleh{' '}
                                    {getUserName(users, log.guru_pengisi_id)})
                                  </span>
                                </div>
                              )
                            ) : hasNoStudents ? (
                              <button
                                type="button"
                                disabled
                                className="w-full min-h-[40px] px-4 rounded-xl bg-slate-100 text-slate-400 text-xs sm:text-sm font-medium flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap"
                              >
                                <Users className="w-3.5 h-3.5 shrink-0" />
                                <span>Belum Ada Santri</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenAttendance({
                                    schedule,
                                    activity,
                                    isBadal: Boolean(
                                      !isOwnSchedule && !activity.guru_fleksibel
                                    ),
                                    targetDate: selectedDate,
                                  })
                                }
                                className="w-full min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-all whitespace-nowrap cursor-pointer"
                              >
                                <ClipboardCheck className="w-4 h-4 shrink-0" />
                                <span>Isi Absensi</span>
                              </button>
                            )}
                          </div>
                        </article>
                      );
                    }
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ========================================== */}
      {/* SUB-TAB 2: JURNAL SAYA                     */}
      {/* ========================================== */}
      {activeSubTab === 'jurnal' && (
        <div className="space-y-3">
          {/* KOTAK 2: KENDALI FILTER JURNAL (Bulan → Program → Kegiatan → Kelompok) */}
          <section
            aria-label="Kendali filter jurnal"
            className="rounded-xl border-[1.5px] border-slate-300 bg-white divide-y divide-slate-200/80 shadow-xs overflow-hidden"
          >
            {/* Row 1: Bulan */}
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => setActivePickerModal('bulan')}
                aria-haspopup="dialog"
                aria-expanded={activePickerModal === 'bulan'}
                className="flex-1 min-w-0 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1 flex items-center">
                  <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                    <Calendar className="w-4 h-4 text-slate-500 shrink-0" />
                    <span className="text-sm font-semibold text-slate-800 truncate">
                      Bulan
                    </span>
                  </div>
                  <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                    <span className="text-slate-700 font-medium">
                      {formatIndonesianMonth(journalMonth)}
                      {journalMonth === currentMonth ? ' · Bulan ini' : ''}
                    </span>
                  </span>
                </div>
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
              {journalMonth !== currentMonth && (
                <button
                  type="button"
                  onClick={() => setJournalMonth(currentMonth)}
                  className="min-h-[30px] mr-2.5 px-2 rounded-lg text-[11px] font-bold text-emerald-700 hover:bg-emerald-50 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  Bulan ini
                </button>
              )}
            </div>

            {/* Row 2: Program (muncul otomatis jika guru memiliki >1 program berjurnal yang relevan) */}
            {teacherJournalPrograms.length > 1 &&
              (hasAssignedJournalSchedule || myJournalItems.length > 0) && (
              <div>
                <button
                  type="button"
                  onClick={() => setActivePickerModal('jurnal_program')}
                  aria-haspopup="dialog"
                  aria-expanded={activePickerModal === 'jurnal_program'}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1 flex items-center">
                    <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                      <Layers className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="text-sm font-semibold text-slate-800 truncate">
                        Program
                      </span>
                    </div>
                    <span className="flex-1 min-w-0 text-xs sm:text-sm truncate">
                      <span className="text-slate-700 font-medium">
                        {journalProgramFilter === 'semua'
                          ? 'Semua Program'
                          : programMap.get(journalProgramFilter)?.nama ||
                            'Semua Program'}
                      </span>
                    </span>
                  </div>
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              </div>
            )}

            {/* Row 3: Kegiatan (muncul otomatis jika ada >1 kegiatan/mapel pada bulan ini) */}
            {!loadingJournals &&
              journalActivityOptions.length > 1 &&
              (() => {
                const selectedActivity = journalActivityOptions.find(
                  (opt) => opt.key === journalActivityFilter
                );
                return (
                  <div>
                    <button
                      type="button"
                      onClick={() => setActivePickerModal('jurnal_kegiatan')}
                      aria-haspopup="dialog"
                      aria-expanded={activePickerModal === 'jurnal_kegiatan'}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 flex items-center">
                        <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                          <BookOpen className="w-4 h-4 text-slate-500 shrink-0" />
                          <span className="text-sm font-semibold text-slate-800 truncate">
                            Kegiatan
                          </span>
                        </div>
                        <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                          <span className="text-slate-700 font-medium">
                            {selectedActivity
                              ? `${selectedActivity.label} (${selectedActivity.count})`
                              : `Semua Kegiatan (${myJournalItems.length})`}
                          </span>
                        </span>
                      </div>
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  </div>
                );
              })()}

            {/* Row 4: Kelompok (muncul otomatis jika ada >1 kelompok/kelas) */}
            {!loadingJournals &&
              journalClassOptions.length > 1 &&
              (() => {
                const selectedClass = journalClassOptions.find(
                  (opt) => opt.cls === journalClassFilter
                );
                return (
                  <div>
                    <button
                      type="button"
                      onClick={() => setActivePickerModal('jurnal_kelompok')}
                      aria-haspopup="dialog"
                      aria-expanded={activePickerModal === 'jurnal_kelompok'}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 flex items-center">
                        <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                          <Users className="w-4 h-4 text-slate-500 shrink-0" />
                          <span className="text-sm font-semibold text-slate-800 truncate">
                            Kelompok
                          </span>
                        </div>
                        <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                          <span className="text-slate-700 font-medium">
                            {selectedClass
                              ? `${selectedClass.cls} (${selectedClass.count})`
                              : `Semua Kelompok (${activityScopedJournalItems.length})`}
                          </span>
                        </span>
                      </div>
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  </div>
                );
              })()}
          </section>

          {/* KOTAK 3: RIWAYAT JURNAL */}
          <section
            aria-label="Riwayat jurnal mengajar"
            className="rounded-xl border-[1.5px] border-slate-300 bg-white shadow-xs overflow-hidden"
          >
            {/* Header Kotak 3 + Contextual Controls (Cari, Segarkan, CSV) */}
            <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <BookOpen className="w-4 h-4 text-emerald-700 shrink-0" />
                <h2 className="text-sm font-semibold text-slate-800 truncate">
                  Riwayat Jurnal
                </h2>
                {!loadingJournals && (
                  <span className="text-[11px] font-semibold text-slate-500 tabular-nums shrink-0">
                    ({filteredJournalItems.length})
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {myJournalItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setJournalSearchOpen((prev) => {
                        if (prev) setJournalSearchQuery('');
                        return !prev;
                      })
                    }
                    aria-pressed={journalSearchOpen}
                    aria-label="Cari materi atau catatan jurnal"
                    className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                      journalSearchOpen
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <Search className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">Cari</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => loadMyJournals(true)}
                  disabled={loadingJournals}
                  title="Muat ulang jurnal dari server"
                  aria-label="Segarkan jurnal"
                  className="min-h-[30px] w-8 sm:w-auto sm:px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-emerald-700 shrink-0 ${
                      loadingJournals ? 'animate-spin' : ''
                    }`}
                  />
                  <span className="hidden sm:inline">Segarkan</span>
                </button>

                <button
                  type="button"
                  onClick={handleDownloadMyJournalCsv}
                  disabled={
                    loadingJournals || filteredJournalItems.length === 0
                  }
                  title="Unduh CSV jurnal bulanan"
                  aria-label="Unduh CSV jurnal"
                  className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>CSV</span>
                </button>
              </div>
            </div>

            {/* Toggleable Search Input (0px height when closed) */}
            {journalSearchOpen && myJournalItems.length > 0 && (
              <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/40">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 text-emerald-700 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={journalSearchInputRef}
                    type="search"
                    value={journalSearchQuery}
                    onChange={(e) => setJournalSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setJournalSearchQuery('');
                        setJournalSearchOpen(false);
                      }
                    }}
                    placeholder="Cari materi, kitab, atau kelas..."
                    aria-label="Cari materi atau catatan jurnal"
                    className="w-full h-9 pl-9 pr-20 rounded-lg border border-emerald-500 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                  />
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    {journalSearchQuery.trim() && (
                      <span className="text-[11px] font-mono font-medium text-slate-400 tabular-nums pr-0.5">
                        {filteredJournalItems.length}/
                        {activityScopedJournalItems.length}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (journalSearchQuery) {
                          setJournalSearchQuery('');
                          journalSearchInputRef.current?.focus();
                        } else {
                          setJournalSearchOpen(false);
                        }
                      }}
                      aria-label={
                        journalSearchQuery
                          ? 'Hapus pencarian'
                          : 'Tutup pencarian'
                      }
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Strip Ringkasan & Filter Mode Interaktif (Semua | Reguler | Pengganti) */}
            {!loadingJournals && myJournalItems.length > 0 && (
              <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/40">
                <div
                  role="tablist"
                  aria-label="Filter jenis sesi jurnal"
                  className="grid grid-cols-3 gap-1.5 p-1 rounded-xl border border-slate-200 bg-slate-100/75"
                >
                  {(
                    [
                      {
                        key: 'semua' as const,
                        label: 'Semua',
                        count: journalSummary.totalSesi,
                        weight: journalSummary.totalBobot,
                        activeClass: 'bg-white text-slate-900 shadow-xs',
                        subActiveClass: 'text-emerald-700',
                      },
                      {
                        key: 'reguler' as const,
                        label: 'Reguler',
                        count: journalSummary.regulerSesi,
                        weight: journalSummary.regulerBobot,
                        activeClass: 'bg-white text-emerald-800 shadow-xs',
                        subActiveClass: 'text-emerald-700',
                      },
                      {
                        key: 'badal' as const,
                        label: 'Pengganti',
                        count: journalSummary.badalSesi,
                        weight: journalSummary.badalBobot,
                        activeClass: 'bg-white text-sky-800 shadow-xs',
                        subActiveClass: 'text-sky-700',
                      },
                    ] as const
                  ).map((tab) => {
                    const active = journalModeFilter === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setJournalModeFilter(tab.key)}
                        className={`min-h-[42px] px-2 py-1 rounded-lg text-center transition-colors cursor-pointer tabular-nums ${
                          active
                            ? tab.activeClass
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <div className="text-[11px] sm:text-xs font-semibold truncate">
                          {tab.label} ({tab.count})
                        </div>
                        <div
                          className={`text-[10px] sm:text-[11px] font-mono font-medium leading-tight mt-0.5 ${
                            active ? tab.subActiveClass : 'text-slate-500'
                          }`}
                        >
                          {tab.weight} {journalSummary.weightUnit}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Body Kotak 3 */}
            <div className="p-3 sm:p-3.5 bg-slate-50/35 space-y-2.5">
              {/* Error / Permission / Offline Alerts */}
              {journalError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{journalError}</span>
                </div>
              )}

              {!journalError && journalSource === 'permission_denied' && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-amber-900">
                  <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Akses koleksi jurnal bulanan tidak tersedia untuk akun ini.
                    Pastikan akun Anda berstatus staf aktif.
                  </span>
                </div>
              )}

              {!journalError &&
                journalSource === 'offline' &&
                filteredJournalItems.length === 0 && (
                  <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 flex items-start gap-2 text-xs text-slate-700">
                    <AlertCircle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                    <span>
                      Perangkat sedang offline dan cache jurnal bulan ini belum
                      tersimpan. Hubungkan ke internet lalu tekan Segarkan.
                    </span>
                  </div>
                )}

              {/* Journal Entries List */}
              {loadingJournals ? (
                <div className="py-8 flex items-center justify-center gap-2.5 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                  <span>Memuat riwayat jurnal mengajar...</span>
                </div>
              ) : filteredJournalItems.length === 0 ? (
                <div className="py-7 px-3 text-center space-y-2.5">
                  <div className="w-11 h-11 rounded-2xl bg-white border border-slate-200 text-slate-500 flex items-center justify-center mx-auto">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-semibold text-slate-900">
                      {myJournalItems.length === 0
                        ? hasAssignedJournalSchedule
                          ? 'Belum ada jurnal pada bulan ini'
                          : 'Anda belum memiliki jadwal berjurnal'
                        : 'Tidak ada jurnal yang cocok dengan pencarian/filter'}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md mx-auto">
                      {myJournalItems.length === 0
                        ? hasAssignedJournalSchedule
                          ? 'Jurnal otomatis muncul di sini setiap kali Anda mengisi materi pembelajaran saat menyimpan absensi.'
                          : 'Jadwal tugas Anda saat ini tidak mengaktifkan fitur jurnal. Catatan absensi biasa tetap tersimpan di menu Kehadiran, dan halaman ini hanya terisi jika Anda mengisi jurnal sebagai guru pengganti.'
                        : 'Ubah kata kunci pencarian atau pilihan filter untuk melihat entri lainnya.'}
                    </p>
                  </div>
                  {myJournalItems.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setJournalClassFilter('semua');
                        setJournalActivityFilter('semua');
                        setJournalModeFilter('semua');
                        setJournalSearchQuery('');
                      }}
                      className="min-h-[34px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                    >
                      Reset Filter ({myJournalItems.length} jurnal)
                    </button>
                  ) : !hasAssignedJournalSchedule ? (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveSubTab('jadwal')}
                        className="min-h-[34px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                      >
                        Kembali ke Daftar Jadwal
                      </button>
                      {onOpenKehadiranTab && (
                        <button
                          type="button"
                          onClick={onOpenKehadiranTab}
                          className="min-h-[34px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer transition-colors"
                        >
                          Buka Tab Kehadiran
                        </button>
                      )}
                    </div>
                  ) : onOpenKehadiranTab ? (
                    <button
                      type="button"
                      onClick={onOpenKehadiranTab}
                      className="min-h-[34px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Buka Tab Kehadiran
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredJournalItems.map((item) => {
                    const refLabel =
                      item.program?.label_referensi?.trim() || 'Referensi';
                    const tlLabel =
                      item.program?.label_tindak_lanjut?.trim() ||
                      'Tindak Lanjut';
                    const weightLabel = item.jamKeLabel
                      ? `${item.jamKeLabel} (${item.weight} ${
                          item.isPerJp ? 'JP' : 'bobot'
                        })`
                      : item.isPerJp
                      ? `${item.weight} JP`
                      : item.weight > 1
                      ? `Bobot ${item.weight}`
                      : '1 sesi';

                    return (
                      <article
                        key={item.id}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 hover:border-slate-300 transition-colors"
                      >
                        {/* Top Metadata Line */}
                        <div className="flex items-start justify-between gap-2 text-[11px] sm:text-xs text-slate-500">
                          <div className="min-w-0 flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
                            <span className="font-semibold text-slate-800 whitespace-nowrap">
                              {formatShortIndonesianDate(item.entry.t)}
                            </span>
                            {item.scheduleTime && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-slate-600">
                                  {item.scheduleTime} WIB
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-indigo-700 tabular-nums">
                              {weightLabel}
                            </span>
                            {item.program && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">
                                  {item.program.nama}
                                </span>
                              </>
                            )}
                          </div>

                          {(item.isPendingLocal || item.entry.badal) && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              {item.isPendingLocal && (
                                <span className="text-[10px] font-semibold text-amber-700">
                                  Antrean
                                </span>
                              )}
                              {item.entry.badal && (
                                <span className="text-[11px] font-semibold text-sky-700">
                                  Pengganti
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Title & Class Subline */}
                        <div>
                          <h3 className="text-sm font-bold text-slate-900 leading-snug">
                            {item.subjectName
                              ? `${item.activityName} — ${item.subjectName}`
                              : item.activityName}
                          </h3>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-600">
                            <span className="font-semibold text-slate-800">
                              {item.entry.grup}
                            </span>
                            {item.unitLabel && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="text-slate-300"
                                >
                                  ·
                                </span>
                                <span className="text-slate-500">
                                  Unit {item.unitLabel}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Journal Content */}
                        <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-700">
                          {item.entry.materi && (
                            <p className="leading-relaxed whitespace-pre-line">
                              <span className="font-semibold text-slate-900">
                                Materi:{' '}
                              </span>
                              {item.entry.materi}
                            </p>
                          )}
                          {item.entry.ref && (
                            <p className="text-slate-600">
                              <span className="font-semibold text-slate-700">
                                {refLabel}:{' '}
                              </span>
                              {item.entry.ref}
                            </p>
                          )}
                          {item.entry.tl && (
                            <p className="text-slate-600">
                              <span className="font-semibold text-slate-700">
                                {tlLabel}:{' '}
                              </span>
                              {item.entry.tl}
                            </p>
                          )}
                          {item.entry.internal && (
                            <div className="pt-1 flex items-start gap-1.5 text-[11px] text-amber-900">
                              <Lock className="w-3 h-3 text-amber-700 shrink-0 mt-0.5" />
                              <span>
                                <strong className="font-semibold">
                                  Catatan Internal (Staf):
                                </strong>{' '}
                                {item.entry.internal}
                              </span>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ========================================== */}
      {/* CENTERED PICKER MODALS (Gaya KehadiranTab) */}
      {/* ========================================== */}
      {activePickerModal && (
        <div
          onClick={() => setActivePickerModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              activePickerModal === 'tanggal'
                ? 'Pilih Tanggal'
                : activePickerModal === 'program'
                ? 'Pilih Program Jadwal'
                : activePickerModal === 'bulan'
                ? 'Pilih Bulan Jurnal'
                : activePickerModal === 'jurnal_program'
                ? 'Pilih Program Jurnal'
                : activePickerModal === 'jurnal_kegiatan'
                ? 'Pilih Kegiatan Jurnal'
                : 'Pilih Kelompok Jurnal'
            }
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[82vh] rounded-2xl border border-slate-200 bg-white shadow-xl flex flex-col overflow-hidden"
          >
            {/* Popup Header */}
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 truncate">
                  {activePickerModal === 'tanggal'
                    ? 'Pilih Tanggal'
                    : activePickerModal === 'program'
                    ? 'Pilih Program'
                    : activePickerModal === 'bulan'
                    ? 'Pilih Bulan'
                    : activePickerModal === 'jurnal_program'
                    ? 'Pilih Program Jurnal'
                    : activePickerModal === 'jurnal_kegiatan'
                    ? 'Pilih Kegiatan'
                    : 'Pilih Kelompok'}
                </h2>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                  {activePickerModal === 'tanggal'
                    ? 'Zona waktu WIB (termasuk pratinjau hari mendatang)'
                    : activePickerModal === 'program'
                    ? formatShortIndonesianDate(selectedDate)
                    : activePickerModal === 'bulan'
                    ? 'Riwayat jurnal bulanan Anda'
                    : activePickerModal === 'jurnal_kegiatan'
                    ? `${formatIndonesianMonth(journalMonth)}${
                        journalProgramFilter !== 'semua'
                          ? ` · ${
                              programMap.get(journalProgramFilter)?.nama || ''
                            }`
                          : ''
                      }`
                    : activePickerModal === 'jurnal_kelompok'
                    ? `${formatIndonesianMonth(journalMonth)}${
                        journalActivityFilter !== 'semua'
                          ? ` · ${
                              journalActivityOptions.find(
                                (opt) => opt.key === journalActivityFilter
                              )?.label || ''
                            }`
                          : ''
                      }`
                    : formatIndonesianMonth(journalMonth)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePickerModal(null)}
                aria-label="Tutup popup pilihan"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Popup Body */}
            <div className="flex-1 overflow-y-auto">
              {activePickerModal === 'tanggal' && (() => {
                const cells = buildCalendarCells(calendarViewMonth);
                return (
                  <div className="p-4 space-y-4">
                    {/* Quick Shortcuts: Kemarin | Hari Ini | Besok */}
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { label: 'Kemarin', dateStr: yesterday },
                          { label: 'Hari Ini', dateStr: today },
                          { label: 'Besok', dateStr: tomorrow },
                        ] as const
                      ).map((shortcut) => (
                        <button
                          key={shortcut.label}
                          type="button"
                          onClick={() => {
                            onChangeDate(shortcut.dateStr);
                            setActivePickerModal(null);
                          }}
                          className={`px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                            selectedDate === shortcut.dateStr
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                              : 'border-slate-200 hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="text-xs font-bold">
                            {shortcut.label}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums mt-0.5 truncate">
                            {formatShortIndonesianDate(shortcut.dateStr)}
                          </div>
                        </button>
                      ))}
                    </div>

                    {/* Month Header Navigation */}
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() =>
                          setCalendarViewMonth((m) => shiftMonthKey(m, -1))
                        }
                        aria-label="Bulan sebelumnya"
                        className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <span className="text-sm font-bold text-slate-900">
                        {formatIndonesianMonth(calendarViewMonth)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCalendarViewMonth((m) => shiftMonthKey(m, 1))
                        }
                        aria-label="Bulan berikutnya"
                        className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Calendar Weekday Header + Days Grid */}
                    <div>
                      <div className="grid grid-cols-7 gap-1 mb-1 text-center text-[11px] font-semibold text-slate-400">
                        <span>Sen</span>
                        <span>Sel</span>
                        <span>Rab</span>
                        <span>Kam</span>
                        <span>Jum</span>
                        <span>Sab</span>
                        <span>Aha</span>
                      </div>
                      <div className="grid grid-cols-7 gap-1 tabular-nums">
                        {cells.map((cell, idx) => {
                          if (!cell) {
                            return <div key={`empty-${idx}`} className="h-9" />;
                          }
                          const isSelected = cell.dateStr === selectedDate;
                          const isTodayCell = cell.dateStr === today;
                          return (
                            <button
                              key={cell.dateStr}
                              type="button"
                              onClick={() => {
                                onChangeDate(cell.dateStr);
                                setActivePickerModal(null);
                              }}
                              className={`h-9 rounded-xl text-xs font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-emerald-700 text-white font-bold'
                                  : isTodayCell
                                  ? 'ring-1 ring-emerald-500 bg-emerald-50/70 text-emerald-800 font-bold hover:bg-emerald-100'
                                  : 'text-slate-800 hover:bg-slate-100'
                              }`}
                            >
                              {cell.day}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {activePickerModal === 'program' && (
                <div className="divide-y divide-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setProgramFilter('semua');
                      setActivePickerModal(null);
                    }}
                    className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      programFilter === 'semua'
                        ? 'bg-emerald-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-sm ${
                          programFilter === 'semua'
                            ? 'font-bold text-emerald-900'
                            : 'font-semibold text-slate-900'
                        }`}
                      >
                        Semua Program
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {myItems.length} kegiatan pada tanggal ini
                      </div>
                    </div>
                    {programFilter === 'semua' && (
                      <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    )}
                  </button>

                  {visibleProgramChips.map(({ prog, count }) => {
                    const selected = programFilter === prog.id;
                    return (
                      <button
                        key={prog.id}
                        type="button"
                        onClick={() => {
                          setProgramFilter(prog.id);
                          setActivePickerModal(null);
                        }}
                        className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                          selected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-sm ${
                              selected
                                ? 'font-bold text-emerald-900'
                                : 'font-semibold text-slate-900'
                            }`}
                          >
                            {prog.nama}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            {count} kegiatan
                          </div>
                        </div>
                        {selected && (
                          <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {activePickerModal === 'bulan' && (
                <div className="p-4 space-y-4">
                  {/* Shortcut Bulan Ini */}
                  <button
                    type="button"
                    onClick={() => {
                      setJournalMonth(currentMonth);
                      setActivePickerModal(null);
                    }}
                    className={`w-full px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                      journalMonth === currentMonth
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="text-xs font-bold">Bulan Ini</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {formatIndonesianMonth(currentMonth)}
                    </div>
                  </button>

                  {/* Year Navigation */}
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setMonthPickerYear((y) => y - 1)}
                      aria-label="Tahun sebelumnya"
                      className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-sm font-bold text-slate-900 tabular-nums">
                      {monthPickerYear}
                    </span>
                    <button
                      type="button"
                      disabled={monthPickerYear >= currentYear}
                      onClick={() => setMonthPickerYear((y) => y + 1)}
                      aria-label="Tahun berikutnya"
                      className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* 12-Month Grid */}
                  <div className="grid grid-cols-3 gap-2 tabular-nums">
                    {INDONESIAN_MONTHS_SHORT.map((shortName, idx) => {
                      const monthKey = `${monthPickerYear}-${String(
                        idx + 1
                      ).padStart(2, '0')}`;
                      const isDisabled = monthKey > currentMonth;
                      const isSelected = monthKey === journalMonth;
                      const isCurrentMonthCell = monthKey === currentMonth;
                      return (
                        <button
                          key={monthKey}
                          type="button"
                          disabled={isDisabled}
                          onClick={() => {
                            setJournalMonth(monthKey);
                            setActivePickerModal(null);
                          }}
                          className={`min-h-[40px] rounded-xl text-xs font-semibold flex items-center justify-center transition-colors ${
                            isDisabled
                              ? 'text-slate-300 bg-slate-50 cursor-not-allowed'
                              : isSelected
                              ? 'bg-emerald-700 text-white font-bold cursor-pointer'
                              : isCurrentMonthCell
                              ? 'ring-1 ring-emerald-500 bg-emerald-50/70 text-emerald-800 font-bold hover:bg-emerald-100 cursor-pointer'
                              : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer'
                          }`}
                        >
                          {shortName}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {activePickerModal === 'jurnal_program' && (
                <div className="divide-y divide-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setJournalProgramFilter('semua');
                      setActivePickerModal(null);
                    }}
                    className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                      journalProgramFilter === 'semua'
                        ? 'bg-emerald-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`text-sm ${
                        journalProgramFilter === 'semua'
                          ? 'font-bold text-emerald-900'
                          : 'font-semibold text-slate-900'
                      }`}
                    >
                      Semua Program
                    </span>
                    {journalProgramFilter === 'semua' && (
                      <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    )}
                  </button>

                  {teacherJournalPrograms.map((prog) => {
                    const selected = journalProgramFilter === prog.id;
                    return (
                      <button
                        key={prog.id}
                        type="button"
                        onClick={() => {
                          setJournalProgramFilter(prog.id);
                          setActivePickerModal(null);
                        }}
                        className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                          selected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`text-sm ${
                            selected
                              ? 'font-bold text-emerald-900'
                              : 'font-semibold text-slate-900'
                          }`}
                        >
                          {prog.nama}
                        </span>
                        {selected && (
                          <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {activePickerModal === 'jurnal_kegiatan' && (() => {
                const q = pickerSearchQuery.trim().toLowerCase();
                const visibleOptions = q
                  ? journalActivityOptions.filter((opt) =>
                      opt.label.toLowerCase().includes(q)
                    )
                  : journalActivityOptions;
                return (
                  <div>
                    {journalActivityOptions.length > 6 && (
                      <div className="p-3 border-b border-slate-100 sticky top-0 bg-white z-10">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="search"
                            value={pickerSearchQuery}
                            onChange={(e) => setPickerSearchQuery(e.target.value)}
                            placeholder="Cari kegiatan atau mapel..."
                            aria-label="Cari kegiatan atau mapel"
                            className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500 focus:bg-white"
                          />
                        </div>
                      </div>
                    )}
                    <div className="divide-y divide-slate-100">
                      {!q && (
                        <button
                          type="button"
                          onClick={() => {
                            setJournalActivityFilter('semua');
                            setActivePickerModal(null);
                          }}
                          className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                            journalActivityFilter === 'semua'
                              ? 'bg-emerald-50/70'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-sm ${
                                journalActivityFilter === 'semua'
                                  ? 'font-bold text-emerald-900'
                                  : 'font-semibold text-slate-900'
                              }`}
                            >
                              Semua Kegiatan
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {myJournalItems.length} entri jurnal
                            </div>
                          </div>
                          {journalActivityFilter === 'semua' && (
                            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                          )}
                        </button>
                      )}

                      {visibleOptions.length === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-slate-500">
                          Kegiatan tidak ditemukan.
                        </div>
                      ) : (
                        visibleOptions.map((opt) => {
                          const selected = journalActivityFilter === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => {
                                setJournalActivityFilter(opt.key);
                                setActivePickerModal(null);
                              }}
                              className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                                selected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  className={`text-sm truncate ${
                                    selected
                                      ? 'font-bold text-emerald-900'
                                      : 'font-semibold text-slate-900'
                                  }`}
                                >
                                  {opt.label}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                  {opt.count} entri jurnal
                                </div>
                              </div>
                              {selected && (
                                <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })()}

              {activePickerModal === 'jurnal_kelompok' && (() => {
                const q = pickerSearchQuery.trim().toLowerCase();
                const visibleOptions = q
                  ? journalClassOptions.filter((opt) =>
                      opt.cls.toLowerCase().includes(q)
                    )
                  : journalClassOptions;
                return (
                  <div>
                    {journalClassOptions.length > 6 && (
                      <div className="p-3 border-b border-slate-100 sticky top-0 bg-white z-10">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="search"
                            value={pickerSearchQuery}
                            onChange={(e) => setPickerSearchQuery(e.target.value)}
                            placeholder="Cari kelompok atau kelas..."
                            aria-label="Cari kelompok atau kelas"
                            className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500 focus:bg-white"
                          />
                        </div>
                      </div>
                    )}
                    <div className="divide-y divide-slate-100">
                      {!q && (
                        <button
                          type="button"
                          onClick={() => {
                            setJournalClassFilter('semua');
                            setActivePickerModal(null);
                          }}
                          className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                            journalClassFilter === 'semua'
                              ? 'bg-emerald-50/70'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-sm ${
                                journalClassFilter === 'semua'
                                  ? 'font-bold text-emerald-900'
                                  : 'font-semibold text-slate-900'
                              }`}
                            >
                              Semua Kelompok
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {activityScopedJournalItems.length} entri jurnal
                            </div>
                          </div>
                          {journalClassFilter === 'semua' && (
                            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                          )}
                        </button>
                      )}

                      {visibleOptions.length === 0 ? (
                        <div className="px-4 py-6 text-center text-xs text-slate-500">
                          Kelompok tidak ditemukan.
                        </div>
                      ) : (
                        visibleOptions.map((opt) => {
                          const selected = journalClassFilter === opt.cls;
                          return (
                            <button
                              key={opt.cls}
                              type="button"
                              onClick={() => {
                                setJournalClassFilter(opt.cls);
                                setActivePickerModal(null);
                              }}
                              className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                                selected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  className={`text-sm truncate ${
                                    selected
                                      ? 'font-bold text-emerald-900'
                                      : 'font-semibold text-slate-900'
                                  }`}
                                >
                                  {opt.cls}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                  {opt.count} entri jurnal
                                </div>
                              </div>
                              {selected && (
                                <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
