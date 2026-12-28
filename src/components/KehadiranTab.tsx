import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  CalendarOff,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  UploadCloud,
  UserCheck,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { APPS_SCRIPT_URL } from '../config.js';
import {
  fetchSubjectProgress,
  getCachedJournalInternalNote,
  getSubjectProgressKey,
} from '../services/dataService';
import type {
  AbsenceValue,
  Activity,
  AttendanceLog,
  AttendanceStatus,
  AttendanceSubmitInput,
  AttendanceSubmitResult,
  MasterConfigBundle,
  PendingPhotoUpload,
  Schedule,
  ScheduleOverride,
  ScheduleUnit,
  Student,
  SubjectProgressItem,
  UnitType,
  UserProfile,
} from '../types';
import {
  findOverrideForSchedule,
  getEffectiveScheduleStartTime,
  getStudentsForSchedule,
  getUserAllowedUnits,
  getUserName,
  isScheduleUsableOnDate,
} from '../utils/attendanceUtils';
import {
  formatIndonesianDate,
  formatIndonesianMonth,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalDateTimeString,
  getLocalMonthFolder,
  getTargetTypeLabel,
  getYesterdayDateString,
  isScheduleActiveOnDate,
  TARGET_TYPE_LABELS,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  extractAbsenceCode,
  getActivityTeacherLabel,
  getEffectiveScheduleWeight,
  inferActivityProgramId,
  parseAbsenceEntry,
} from '../utils/masterConfigUtils';
import {
  compressAndWatermarkPhoto,
  deriveDirectPhotoPreviewUrl,
  deriveDriveThumbnailUrl,
} from '../utils/photoUtils';
import {
  type AttendanceDraftText,
  clearDraftForSchedule,
  deleteDraftPhoto,
  deleteDraftText,
  getLatestTodayDraft,
  loadDraftPhoto,
  loadDraftText,
  purgeStaleDrafts,
  saveDraftPhoto,
  saveDraftText,
} from '../utils/attendanceDraftStorage';
import { AttendanceJournalSection } from './AttendanceJournalSection';

export interface KehadiranJumpTarget {
  activityId: string;
  scheduleId: string;
  nonce: number;
}

interface KehadiranTabProps {
  isVisible?: boolean;
  onNotify?: (message: string) => void;
  hasOpenModal?: boolean;
  onCloseTopModal?: () => void;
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
  jumpTarget: KehadiranJumpTarget | null;
  onEnsureScheduleLog?: (tanggal: string, scheduleId: string) => Promise<void>;
  onSaveAttendance: (
    input: AttendanceSubmitInput
  ) => Promise<AttendanceSubmitResult>;
  onPreviewPhoto: (url: string, caption: string) => void;
}

function parseTimeToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function getActivityEffectiveStartTime(
  activity: Activity,
  activeSchedules: Schedule[]
): string {
  const actSchedules = activeSchedules.filter(
    (s) => s.activity_id === activity.id
  );
  if (actSchedules.length === 0) {
    return (activity.jam_mulai || '').trim() || '00:00';
  }
  let earliest = '';
  for (const sch of actSchedules) {
    const t = getEffectiveScheduleStartTime(sch, activity);
    if (!earliest || t.localeCompare(earliest) < 0) {
      earliest = t;
    }
  }
  return earliest || '00:00';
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

function parseOptionalTimeToMinutes(timeStr?: string): number | null {
  const trimmed = (timeStr || '').trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

interface AutoSelectSessionResult {
  activityId: string;
  scheduleId: string;
}

function serializeAbsenceMap(map: Record<string, AbsenceValue>): string {
  const keys = Object.keys(map).sort();
  return JSON.stringify(keys.map((k) => [k, map[k]]));
}

interface StudentSearchMatch {
  matched: boolean;
  matchedIdLabel: string | null;
}

function matchStudentNameOrNis(
  student: Student,
  normalizedQuery: string
): StudentSearchMatch {
  if (!normalizedQuery) return { matched: true, matchedIdLabel: null };

  const nameMatches = student.nama.toLowerCase().includes(normalizedQuery);
  const nis = (student.nis || '').trim();
  const nisLama = (student.nis_lama || '').trim();
  const nisMatches = Boolean(nis && nis.toLowerCase().includes(normalizedQuery));
  const nisLamaMatches = Boolean(
    nisLama && nisLama.toLowerCase().includes(normalizedQuery)
  );

  let matchedProgramId: string | null = null;
  if (student.nomor_induk_program) {
    for (const val of Object.values(student.nomor_induk_program)) {
      const cleanVal = (val || '').trim();
      if (cleanVal && cleanVal.toLowerCase().includes(normalizedQuery)) {
        matchedProgramId = cleanVal;
        break;
      }
    }
  }

  if (!nameMatches && !nisMatches && !nisLamaMatches && !matchedProgramId) {
    return { matched: false, matchedIdLabel: null };
  }

  // Show subtle inline NIS label when matched via NIS/ID or when query contains digits
  const hasDigits = /\d/.test(normalizedQuery);
  if (nisMatches) {
    return { matched: true, matchedIdLabel: `NIS ${nis}` };
  }
  if (nisLamaMatches) {
    return { matched: true, matchedIdLabel: `NIS Lama ${nisLama}` };
  }
  if (matchedProgramId) {
    return { matched: true, matchedIdLabel: `No. Induk ${matchedProgramId}` };
  }
  if (hasDigits && nis) {
    return { matched: true, matchedIdLabel: `NIS ${nis}` };
  }
  return { matched: true, matchedIdLabel: null };
}

function parseLocalDateTimeMs(dateTimeStr: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(
    dateTimeStr.trim()
  );
  if (!match) return 0;
  const [, y, mo, d, h, mi] = match;
  return new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    0,
    0
  ).getTime();
}

function isServerLogNewerThanDraft(
  log: AttendanceLog | undefined,
  draft: AttendanceDraftText
): boolean {
  if (!log) return false;
  const serverTime = (log.waktu_kirim || '').trim();
  if (!serverTime) return false;
  if (draft.baseLogUpdatedAt !== undefined) {
    return serverTime !== draft.baseLogUpdatedAt;
  }
  const serverMs = parseLocalDateTimeMs(serverTime);
  return serverMs > draft.updatedAt;
}

/**
 * Picks initial Activity + Schedule for a date using ONLY local state (0 Firestore reads).
 * For today (WIB local time), strictly prioritizes the current teacher's own non-overridden
 * schedules with a 30-minute grace window after each schedule's effective end time.
 */
function pickAutoSelectSession(params: {
  activities: Activity[];
  activeSchedules: Schedule[];
  activityMap: Map<string, Activity>;
  overrides: ScheduleOverride[];
  logsBySchedule: Record<string, AttendanceLog>;
  selectedDate: string;
  today: string;
  userUid: string;
}): AutoSelectSessionResult {
  const {
    activities,
    activeSchedules,
    activityMap,
    overrides,
    logsBySchedule,
    selectedDate,
    today,
    userUid,
  } = params;

  const hasLog = (scheduleId: string): boolean =>
    Object.prototype.hasOwnProperty.call(logsBySchedule, scheduleId);

  const ownCandidates = activeSchedules
    .filter((s) => {
      if (s.guru_utama_id !== userUid) return false;
      const act = activityMap.get(s.activity_id);
      if (!act) return false;
      return !findOverrideForSchedule(overrides, selectedDate, s, act);
    })
    .map((s) => {
      const act = activityMap.get(s.activity_id)!;
      const startTime = getEffectiveScheduleStartTime(s, act);
      const startMin = parseTimeToMinutes(startTime);
      return {
        schedule: s,
        activity: act,
        startTime,
        startMin,
        explicitEndMin: parseOptionalTimeToMinutes(s.jam_selesai),
      };
    })
    .sort((a, b) => {
      if (a.startMin !== b.startMin) return a.startMin - b.startMin;
      const actCmp = a.activity.nama_kegiatan.localeCompare(
        b.activity.nama_kegiatan,
        'id'
      );
      if (actCmp !== 0) return actCmp;
      return a.schedule.target_grup.localeCompare(b.schedule.target_grup, 'id', {
        numeric: true,
      });
    });

  if (ownCandidates.length > 0) {
    // Non-today date: pick teacher's earliest own schedule on that date
    if (selectedDate !== today) {
      const first = ownCandidates[0];
      return {
        activityId: first.activity.id,
        scheduleId: first.schedule.id,
      };
    }

    // Compute effective end time for each own schedule:
    // jam_selesai if valid -> else next own schedule's startMin (> startMin) -> else startMin + 60
    const enriched = ownCandidates.map((item, idx) => {
      let effectiveEndMin: number;
      if (item.explicitEndMin !== null && item.explicitEndMin > item.startMin) {
        effectiveEndMin = item.explicitEndMin;
      } else {
        let nextStart: number | null = null;
        for (let j = idx + 1; j < ownCandidates.length; j++) {
          if (ownCandidates[j].startMin > item.startMin) {
            nextStart = ownCandidates[j].startMin;
            break;
          }
        }
        effectiveEndMin = nextStart !== null ? nextStart : item.startMin + 60;
      }
      return {
        ...item,
        effectiveEndMin,
        filled: hasLog(item.schedule.id),
      };
    });

    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    // Priority 1: Unfilled own schedule within [jam_mulai, akhir_efektif + 30 min] (earliest start wins)
    const graceMatch = enriched.find(
      (item) =>
        !item.filled &&
        nowMinutes >= item.startMin &&
        nowMinutes <= item.effectiveEndMin + 30
    );
    if (graceMatch) {
      return {
        activityId: graceMatch.activity.id,
        scheduleId: graceMatch.schedule.id,
      };
    }

    // Priority 2: Currently ongoing own schedule (prefer unfilled if overlapping)
    const ongoingList = enriched.filter(
      (item) => nowMinutes >= item.startMin && nowMinutes <= item.effectiveEndMin
    );
    if (ongoingList.length > 0) {
      const chosenOngoing =
        ongoingList.find((item) => !item.filled) || ongoingList[0];
      return {
        activityId: chosenOngoing.activity.id,
        scheduleId: chosenOngoing.schedule.id,
      };
    }

    // Priority 2b: Nearest upcoming own schedule today
    const upcoming = enriched.find((item) => item.startMin > nowMinutes);
    if (upcoming) {
      return {
        activityId: upcoming.activity.id,
        scheduleId: upcoming.schedule.id,
      };
    }

    // All own schedules today have ended & passed grace window: stay on teacher's latest own schedule
    const latest = enriched[enriched.length - 1];
    return {
      activityId: latest.activity.id,
      scheduleId: latest.schedule.id,
    };
  }

  // Fallback ONLY when user has 0 own non-overridden schedules on selectedDate (e.g. Admin without teaching load)
  const sortedActs = [...activities].sort((a, b) => {
    const timeCmp = getActivityEffectiveStartTime(a, activeSchedules).localeCompare(
      getActivityEffectiveStartTime(b, activeSchedules)
    );
    if (timeCmp !== 0) return timeCmp;
    return a.nama_kegiatan.localeCompare(b.nama_kegiatan, 'id');
  });
  if (sortedActs.length === 0) return { activityId: '', scheduleId: '' };

  const activeActIds = new Set(activeSchedules.map((s) => s.activity_id));
  const pool =
    activeActIds.size > 0
      ? sortedActs.filter((a) => activeActIds.has(a.id))
      : sortedActs;

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  let chosenAct = pool[0];
  if (selectedDate === today) {
    for (const act of pool) {
      const effTime = getActivityEffectiveStartTime(act, activeSchedules);
      if (parseTimeToMinutes(effTime) <= nowMinutes) {
        chosenAct = act;
      }
    }
  }
  const firstSch = activeSchedules.find((s) => s.activity_id === chosenAct.id);
  return {
    activityId: chosenAct.id,
    scheduleId: firstSch?.id || '',
  };
}

export const KehadiranTab: React.FC<KehadiranTabProps> = ({
  isVisible = true,
  onNotify,
  hasOpenModal = false,
  onCloseTopModal,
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
  jumpTarget,
  onEnsureScheduleLog,
  onSaveAttendance,
  onPreviewPhoto,
}) => {
  const today = getLocalDateString();
  const isFutureDate = selectedDate > today;

  // Purge stale drafts from previous WIB days once on mount / day change
  useEffect(() => {
    void purgeStaleDrafts(currentUser.uid, today);
  }, [currentUser.uid, today]);

  // Preserve scroll position smoothly across keep-alive tab switches
  const savedScrollYRef = useRef(0);
  const prevVisibleRef = useRef(isVisible);
  const pendingJumpScrollRef = useRef(false);

  useEffect(() => {
    if (jumpTarget) {
      pendingJumpScrollRef.current = true;
    }
  }, [jumpTarget]);

  useEffect(() => {
    if (!isVisible) return;
    const handleScroll = () => {
      savedScrollYRef.current = window.scrollY;
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isVisible]);

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isVisible;
    if (wasVisible && !isVisible) {
      return;
    }
    if (!wasVisible && isVisible) {
      if (pendingJumpScrollRef.current) {
        pendingJumpScrollRef.current = false;
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: 0, behavior: 'auto' });
        });
        return;
      }
      const targetY = savedScrollYRef.current;
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    }
  }, [isVisible]);

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const programMap = useMemo(
    () => new Map(config.programs.map((p) => [p.id, p])),
    [config.programs]
  );

  const subjectMap = useMemo(
    () => new Map(config.subjects.map((s) => [s.id, s])),
    [config.subjects]
  );

  const allowedUnitsKey = getUserAllowedUnits(currentUser).join('|');
  const allowedUnitSet = useMemo(
    () =>
      new Set<UnitType>(
        allowedUnitsKey
          ? (allowedUnitsKey.split('|') as UnitType[])
          : ['putra']
      ),
    [allowedUnitsKey]
  );

  // Active schedules on selectedDate filtered by multi-unit teacher scope & archive visibility
  const activeSchedulesOnDate = useMemo(
    () =>
      schedules.filter((s) => {
        if (!isScheduleActiveOnDate(s.hari, selectedDate)) return false;
        const log: AttendanceLog | undefined = Object.prototype.hasOwnProperty.call(
          logsBySchedule,
          s.id
        )
          ? logsBySchedule[s.id]
          : undefined;
        const act = activityMap.get(s.activity_id);
        if (!isScheduleUsableOnDate(s, act, log, selectedDate)) return false;
        if (currentUser.role !== 'admin') {
          const isOwn = s.guru_utama_id === currentUser.uid;
          if (!isOwn && !log && s.unit !== 'semua' && !allowedUnitSet.has(s.unit)) {
            return false;
          }
        }
        return true;
      }),
    [
      schedules,
      selectedDate,
      logsBySchedule,
      activityMap,
      currentUser.role,
      currentUser.uid,
      allowedUnitSet,
    ]
  );

  const availableActivities = useMemo(() => {
    const activeIds = new Set(activeSchedulesOnDate.map((s) => s.activity_id));
    const filtered = activities.filter((a) => activeIds.has(a.id));
    return [...filtered].sort((a, b) => {
      const timeCmp = getActivityEffectiveStartTime(
        a,
        activeSchedulesOnDate
      ).localeCompare(getActivityEffectiveStartTime(b, activeSchedulesOnDate));
      if (timeCmp !== 0) return timeCmp;
      return a.nama_kegiatan.localeCompare(b.nama_kegiatan, 'id');
    });
  }, [activities, activeSchedulesOnDate]);

  const ownActivityIdSet = useMemo(() => {
    const ids = new Set<string>();
    for (const sch of activeSchedulesOnDate) {
      if (sch.guru_utama_id === currentUser.uid) {
        ids.add(sch.activity_id);
      }
    }
    return ids;
  }, [activeSchedulesOnDate, currentUser.uid]);

  const yesterday = useMemo(() => getYesterdayDateString(today), [today]);

  // Filter state: Kegiatan & Kelompok
  const initialPick = pickAutoSelectSession({
    activities: availableActivities,
    activeSchedules: activeSchedulesOnDate,
    activityMap,
    overrides,
    logsBySchedule,
    selectedDate,
    today,
    userUid: currentUser.uid,
  });
  const [selectedActivityId, setSelectedActivityId] = useState<string>(
    () => jumpTarget?.activityId || initialPick.activityId
  );
  const [selectedScheduleId, setSelectedScheduleId] = useState<string>(
    () => jumpTarget?.scheduleId || initialPick.scheduleId
  );

  // Track auto-select per date so it runs once on mount/date-change (after logs finish loading)
  // and NEVER overrides a teacher's manual selection or jump from Jadwal tab.
  const autoSelectedDateRef = useRef<string | null>(
    jumpTarget ? selectedDate : null
  );
  const userManuallySelectedRef = useRef<boolean>(Boolean(jumpTarget));
  const prevDateRef = useRef<string>(selectedDate);

  useEffect(() => {
    if (prevDateRef.current !== selectedDate) {
      prevDateRef.current = selectedDate;
      autoSelectedDateRef.current = null;
      userManuallySelectedRef.current = false;
    }
  }, [selectedDate]);

  // Apply external jump target (when user taps a session from the Jadwal tab)
  const lastAppliedJumpNonceRef = useRef<number | null>(
    jumpTarget ? jumpTarget.nonce : null
  );
  useEffect(() => {
    if (!jumpTarget) return;
    if (lastAppliedJumpNonceRef.current === jumpTarget.nonce) return;
    lastAppliedJumpNonceRef.current = jumpTarget.nonce;
    userManuallySelectedRef.current = true;
    autoSelectedDateRef.current = selectedDate;
    setSelectedActivityId((prev) =>
      prev === jumpTarget.activityId ? prev : jumpTarget.activityId
    );
    setSelectedScheduleId((prev) =>
      prev === jumpTarget.scheduleId ? prev : jumpTarget.scheduleId
    );
  }, [jumpTarget, selectedDate]);

  // Run draft-recovery priority (today cold reload) -> fallback to 30-min grace-period auto-select
  useEffect(() => {
    if (loadingLogs) return;
    if (userManuallySelectedRef.current) return;
    if (autoSelectedDateRef.current === selectedDate) return;
    if (activeSchedulesOnDate.length === 0) return;

    if (selectedDate === today) {
      const latestDraft = getLatestTodayDraft(currentUser.uid, today);
      if (latestDraft) {
        const draftedSchedule = activeSchedulesOnDate.find(
          (s) => s.id === latestDraft.scheduleId
        );
        const draftedAct = draftedSchedule
          ? activityMap.get(draftedSchedule.activity_id)
          : undefined;
        const draftedOverride =
          draftedSchedule && draftedAct
            ? findOverrideForSchedule(
                overrides,
                selectedDate,
                draftedSchedule,
                draftedAct
              )
            : undefined;
        const existingLog = draftedSchedule
          ? Object.prototype.hasOwnProperty.call(
              logsBySchedule,
              draftedSchedule.id
            )
            ? logsBySchedule[draftedSchedule.id]
            : undefined
          : undefined;
        const lockedForUser = Boolean(
          existingLog &&
            existingLog.guru_pengisi_id !== currentUser.uid &&
            currentUser.role !== 'admin'
        );

        if (
          draftedSchedule &&
          draftedAct &&
          !draftedOverride &&
          !lockedForUser &&
          !isServerLogNewerThanDraft(existingLog, latestDraft)
        ) {
          autoSelectedDateRef.current = selectedDate;
          setSelectedActivityId((prev) =>
            prev === draftedAct.id ? prev : draftedAct.id
          );
          setSelectedScheduleId((prev) =>
            prev === draftedSchedule.id ? prev : draftedSchedule.id
          );
          return;
        }
      }
    }

    const picked = pickAutoSelectSession({
      activities: availableActivities,
      activeSchedules: activeSchedulesOnDate,
      activityMap,
      overrides,
      logsBySchedule,
      selectedDate,
      today,
      userUid: currentUser.uid,
    });
    autoSelectedDateRef.current = selectedDate;
    if (picked.activityId) {
      setSelectedActivityId((prev) =>
        prev === picked.activityId ? prev : picked.activityId
      );
    }
    if (picked.scheduleId) {
      setSelectedScheduleId((prev) =>
        prev === picked.scheduleId ? prev : picked.scheduleId
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    loadingLogs,
    selectedDate,
    activeSchedulesOnDate.length,
    currentUser.uid,
  ]);

  const availableActivityIdsSig = useMemo(
    () => availableActivities.map((a) => a.id).join(','),
    [availableActivities]
  );

  // Keep selectedActivityId valid if current choice disappears (e.g. after switching program filter)
  useEffect(() => {
    if (availableActivities.length === 0) {
      setSelectedActivityId((prev) => (prev === '' ? prev : ''));
      return;
    }
    const stillValid = availableActivities.some(
      (a) => a.id === selectedActivityId
    );
    if (!stillValid) {
      const picked = pickAutoSelectSession({
        activities: availableActivities,
        activeSchedules: activeSchedulesOnDate,
        activityMap,
        overrides,
        logsBySchedule,
        selectedDate,
        today,
        userUid: currentUser.uid,
      });
      setSelectedActivityId((prev) =>
        prev === picked.activityId ? prev : picked.activityId
      );
      if (picked.scheduleId) {
        setSelectedScheduleId((prev) =>
          prev === picked.scheduleId ? prev : picked.scheduleId
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableActivityIdsSig, selectedActivityId, currentUser.uid]);

  // Schedules for the chosen activity on selectedDate (own group listed first, then by effective start time)
  const schedulesForActivity = useMemo(() => {
    const act = activityMap.get(selectedActivityId);
    const list = activeSchedulesOnDate.filter(
      (s) => s.activity_id === selectedActivityId
    );
    return [...list].sort((a, b) => {
      const aOwn = a.guru_utama_id === currentUser.uid ? 0 : 1;
      const bOwn = b.guru_utama_id === currentUser.uid ? 0 : 1;
      if (aOwn !== bOwn) return aOwn - bOwn;
      const timeCmp = getEffectiveScheduleStartTime(a, act).localeCompare(
        getEffectiveScheduleStartTime(b, act)
      );
      if (timeCmp !== 0) return timeCmp;
      if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
      return a.target_grup.localeCompare(b.target_grup, 'id', { numeric: true });
    });
  }, [activeSchedulesOnDate, selectedActivityId, activityMap, currentUser.uid]);

  const schedulesForActivityIdsSig = useMemo(
    () => schedulesForActivity.map((s) => s.id).join(','),
    [schedulesForActivity]
  );

  // Automatically pick teacher's own group whenever activity or date changes and current schedule is no longer valid
  useEffect(() => {
    if (schedulesForActivity.length === 0) {
      setSelectedScheduleId((prev) => (prev === '' ? prev : ''));
      return;
    }
    const stillValid = schedulesForActivity.some(
      (s) => s.id === selectedScheduleId
    );
    if (!stillValid) {
      const own = schedulesForActivity.find(
        (s) => s.guru_utama_id === currentUser.uid
      );
      const nextId = own ? own.id : schedulesForActivity[0].id;
      setSelectedScheduleId((prev) => (prev === nextId ? prev : nextId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedulesForActivityIdsSig, selectedScheduleId, currentUser.uid]);

  const selectedActivity = activityMap.get(selectedActivityId);
  const selectedSchedule = schedulesForActivity.find(
    (s) => s.id === selectedScheduleId
  );

  // Deduplicate Kelompok/Kelas dropdown so a class with multiple schedule blocks today appears ONCE
  const groupOptions = useMemo(() => {
    const grouped = new Map<
      string,
      {
        key: string;
        targetGrup: string;
        displayLabel: string;
        unit: ScheduleUnit;
        schedules: Schedule[];
        hasOwnSchedule: boolean;
        defaultScheduleId: string;
      }
    >();

    for (const sch of schedulesForActivity) {
      const key = `${sch.unit}::${sch.target_grup.trim().toLowerCase()}`;
      let entry = grouped.get(key);
      if (!entry) {
        const catId =
          sch.target_category_id ||
          selectedActivity?.target_category_id ||
          selectedActivity?.tipe_target ||
          '';
        const displayLabel =
          sch.target_grup === 'ALL'
            ? getTargetTypeLabel(catId, config.group_categories)
            : sch.target_grup;
        entry = {
          key,
          targetGrup: sch.target_grup,
          displayLabel,
          unit: sch.unit,
          schedules: [],
          hasOwnSchedule: false,
          defaultScheduleId: sch.id,
        };
        grouped.set(key, entry);
      }
      entry.schedules.push(sch);
      if (sch.guru_utama_id === currentUser.uid) {
        entry.hasOwnSchedule = true;
      }
    }

    const list = Array.from(grouped.values()).map((opt) => {
      const chronoSchedules = [...opt.schedules].sort((a, b) => {
        const timeCmp = getEffectiveScheduleStartTime(
          a,
          selectedActivity
        ).localeCompare(getEffectiveScheduleStartTime(b, selectedActivity));
        if (timeCmp !== 0) return timeCmp;
        const aOwn = a.guru_utama_id === currentUser.uid ? 0 : 1;
        const bOwn = b.guru_utama_id === currentUser.uid ? 0 : 1;
        return aOwn - bOwn;
      });
      const ownSchedules = chronoSchedules.filter(
        (s) => s.guru_utama_id === currentUser.uid
      );
      const preferredOwn =
        ownSchedules.find(
          (s) => !Object.prototype.hasOwnProperty.call(logsBySchedule, s.id)
        ) || ownSchedules[0];
      const defaultScheduleId =
        preferredOwn?.id || chronoSchedules[0]?.id || '';
      return {
        ...opt,
        schedules: chronoSchedules,
        defaultScheduleId,
      };
    });

    return list.sort((a, b) => {
      const aOwn = a.hasOwnSchedule ? 0 : 1;
      const bOwn = b.hasOwnSchedule ? 0 : 1;
      if (aOwn !== bOwn) return aOwn - bOwn;
      if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
      return a.displayLabel.localeCompare(b.displayLabel, 'id', {
        numeric: true,
      });
    });
  }, [
    schedulesForActivity,
    selectedActivity,
    config.group_categories,
    currentUser.uid,
    logsBySchedule,
  ]);

  const selectedGroupKey = selectedSchedule
    ? `${selectedSchedule.unit}::${selectedSchedule.target_grup
        .trim()
        .toLowerCase()}`
    : '';
  const activeGroupOption = groupOptions.find(
    (opt) => opt.key === selectedGroupKey
  );
  const activeGroupBlocks = activeGroupOption?.schedules || [];

  const selectedProgramId = selectedSchedule
    ? selectedSchedule.program_id ||
      (selectedActivity ? inferActivityProgramId(selectedActivity) : '')
    : selectedActivity
    ? inferActivityProgramId(selectedActivity)
    : '';
  const selectedProgram = selectedProgramId
    ? programMap.get(selectedProgramId)
    : undefined;
  const selectedSubject = selectedSchedule?.subject_id
    ? subjectMap.get(selectedSchedule.subject_id)
    : undefined;
  const isKbmWithSubject = Boolean(
    selectedActivity?.mode === 'kbm' && selectedSubject
  );
  const effectiveStartTime = selectedSchedule
    ? getEffectiveScheduleStartTime(selectedSchedule, selectedActivity)
    : selectedActivity?.jam_mulai || '';
  const effectiveJpWeight =
    selectedSchedule && selectedActivity
      ? getEffectiveScheduleWeight(
          selectedSchedule,
          selectedActivity,
          config.score_settings
        )
      : Math.max(1, selectedSchedule?.jp_weight || 1);
  const isPerJpSession = selectedProgram?.counting_mode === 'per_jp';
  const isFlexibleTeacher = Boolean(selectedActivity?.guru_fleksibel);
  const isPhotoRequired = selectedActivity
    ? selectedActivity.wajib_foto !== false
    : false;
  const journalPolicy = selectedActivity?.mode_jurnal || 'off';
  const targetCategoryId =
    selectedSchedule?.target_category_id ||
    selectedActivity?.target_category_id ||
    selectedActivity?.tipe_target ||
    '';
  const activeGroupRowLabel = useMemo(() => {
    if (!targetCategoryId) return 'Kelompok / Kelas';
    if (targetCategoryId === 'ALL_UNIT') return 'Unit';
    const matchedCategory = config.group_categories.find(
      (cat) => cat.id === targetCategoryId
    );
    if (matchedCategory?.nama?.trim()) return matchedCategory.nama.trim();
    return TARGET_TYPE_LABELS[targetCategoryId] || 'Kelompok / Kelas';
  }, [targetCategoryId, config.group_categories]);

  const isNonOwnSchedule = Boolean(
    selectedSchedule && selectedSchedule.guru_utama_id !== currentUser.uid
  );
  // Flexible/piket activities allow any teacher to submit without Badal mode
  const isBadalSelection = Boolean(isNonOwnSchedule && !isFlexibleTeacher);
  const activeTeacherLabel = useMemo(
    () =>
      getActivityTeacherLabel(
        selectedActivity?.id,
        config.score_settings,
        selectedSchedule?.unit
      ),
    [selectedActivity?.id, config.score_settings, selectedSchedule?.unit]
  );
  const activitySectionTeacherLabel = useMemo(
    () => getActivityTeacherLabel(selectedActivity?.id, config.score_settings),
    [selectedActivity?.id, config.score_settings]
  );

  const [activePickerModal, setActivePickerModal] = useState<
    'kegiatan' | 'kelompok' | 'tanggal' | 'jp' | null
  >(null);
  const [pickerSearchOpen, setPickerSearchOpen] = useState(false);
  const [pickerSearchQuery, setPickerSearchQuery] = useState('');
  const [calendarViewMonth, setCalendarViewMonth] = useState<string>(() =>
    selectedDate.slice(0, 7)
  );
  const pickerSearchInputRef = useRef<HTMLInputElement>(null);

  const selectedLog: AttendanceLog | undefined = selectedSchedule
    ? Object.prototype.hasOwnProperty.call(logsBySchedule, selectedSchedule.id)
      ? logsBySchedule[selectedSchedule.id]
      : undefined
    : undefined;

  const selectedOverride =
    selectedActivity && selectedSchedule
      ? findOverrideForSchedule(
          overrides,
          selectedDate,
          selectedSchedule,
          selectedActivity
        )
      : undefined;

  const isCombinedSelectedSchedule = selectedSchedule?.unit === 'semua';

  const roster = useMemo(() => {
    if (!selectedSchedule || !selectedActivity) return [];
    return getStudentsForSchedule(
      students,
      selectedActivity,
      selectedSchedule,
      selectedDate
    );
  }, [students, selectedActivity, selectedSchedule, selectedDate]);

  const [rosterUnitFilter, setRosterUnitFilter] = useState<'semua' | UnitType>(
    'semua'
  );
  const [activeStatusFilter, setActiveStatusFilter] = useState<
    'semua' | AttendanceStatus | 'belum'
  >('semua');
  const [searchOpen, setSearchOpen] = useState(false);
  const [studentSearchQuery, setStudentSearchQuery] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const rosterTopRef = useRef<HTMLDivElement>(null);
  const fotoSectionRef = useRef<HTMLDivElement>(null);
  const materiInputRef = useRef<HTMLTextAreaElement>(null);
  const badalInputRef = useRef<HTMLInputElement>(null);
  const confirmAlphaRef = useRef<HTMLDivElement>(null);

  const selectedScheduleIdVal = selectedSchedule?.id || '';

  useEffect(() => {
    setRosterUnitFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    setActiveStatusFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    setStudentSearchQuery((prev) => (prev === '' ? prev : ''));
    setSearchOpen(false);
    setMoreMenuOpen(false);
  }, [selectedScheduleIdVal, selectedDate]);

  useEffect(() => {
    if (activePickerModal === 'tanggal') {
      setCalendarViewMonth((selectedDate || today).slice(0, 7));
    }
    setPickerSearchOpen(false);
    setPickerSearchQuery('');
  }, [activePickerModal, selectedDate, today]);

  useEffect(() => {
    if (!pickerSearchOpen) return;
    const raf = window.requestAnimationFrame(() => {
      pickerSearchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pickerSearchOpen]);

  useEffect(() => {
    if (!activePickerModal) return;
    const handlePickerKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setActivePickerModal(null);
      }
    };
    document.addEventListener('keydown', handlePickerKey);
    return () => document.removeEventListener('keydown', handlePickerKey);
  }, [activePickerModal]);

  useEffect(() => {
    if (!searchOpen) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [searchOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(event.target as Node)
      ) {
        setMoreMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [moreMenuOpen]);

  const rosterUnitCounts = useMemo(() => {
    let putra = 0;
    let putri = 0;
    for (const st of roster) {
      if (st.unit === 'putri') putri++;
      else putra++;
    }
    return { putra, putri };
  }, [roster]);

  const unitScopedRoster = useMemo(() => {
    if (!isCombinedSelectedSchedule || rosterUnitFilter === 'semua') {
      return roster;
    }
    return roster.filter((s) => s.unit === rosterUnitFilter);
  }, [roster, isCombinedSelectedSchedule, rosterUnitFilter]);

  // Permissions Hierarchy: Guru Asli = Admin > Guru Pengganti
  const isAdminUser = currentUser.role === 'admin';
  const isScheduledTeacher = Boolean(
    selectedSchedule && selectedSchedule.guru_utama_id === currentUser.uid
  );
  const isFilledByOther = Boolean(
    selectedLog && selectedLog.guru_pengisi_id !== currentUser.uid
  );
  const existingFillerUser = useMemo(
    () =>
      selectedLog
        ? users.find((u) => u.uid === selectedLog.guru_pengisi_id)
        : undefined,
    [selectedLog, users]
  );
  const isFilledByBadal = Boolean(isFilledByOther && selectedLog?.is_pengganti);
  const isFilledByAdmin = Boolean(
    isFilledByOther &&
      !selectedLog?.is_pengganti &&
      existingFillerUser?.role === 'admin'
  );
  const existingFillerName = selectedLog
    ? selectedLog.guru_pengisi_nama ||
      getUserName(users, selectedLog.guru_pengisi_id)
    : '';
  const canTakeOverAsScheduled = Boolean(
    isFilledByOther && isScheduledTeacher && !isAdminUser
  );

  const [isTakingOver, setIsTakingOver] = useState(false);
  const [confirmAdminTakeover, setConfirmAdminTakeover] = useState(false);

  // Locked when filled by someone else unless Admin or Guru Asli explicitly activated takeover
  const isLockedByOtherTeacher = Boolean(
    isFilledByOther &&
      !isAdminUser &&
      !(canTakeOverAsScheduled && isTakingOver)
  );

  const effectiveIsBadal = isTakingOver
    ? false
    : selectedLog
    ? selectedLog.is_pengganti
    : isBadalSelection;

  const [missedBannerExpanded, setMissedBannerExpanded] = useState(false);
  const [clockMinuteTick, setClockMinuteTick] = useState(0);

  useEffect(() => {
    if (selectedDate !== today) return;
    const timer = window.setInterval(() => {
      setClockMinuteTick((t) => t + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [selectedDate, today]);

  // Yellow reminder check (0 Firestore reads):
  // Own non-overridden unfilled schedules today (WIB) that started <= active schedule,
  // have already started (now >= start), ended within 30 minutes before active schedule start,
  // and are still within 30 minutes after their effective end time.
  const earlierUnfilledOwnSchedules = useMemo(() => {
    void clockMinuteTick;
    if (
      selectedDate !== today ||
      !selectedSchedule ||
      !selectedActivity ||
      selectedOverride
    ) {
      return [];
    }

    const ownSorted = activeSchedulesOnDate
      .filter((sch) => {
        if (sch.guru_utama_id !== currentUser.uid) return false;
        const act = activityMap.get(sch.activity_id);
        if (!act) return false;
        return !findOverrideForSchedule(overrides, selectedDate, sch, act);
      })
      .map((sch) => {
        const act = activityMap.get(sch.activity_id)!;
        const subj = sch.subject_id ? subjectMap.get(sch.subject_id) : undefined;
        const startTime = getEffectiveScheduleStartTime(sch, act);
        const startMin = parseTimeToMinutes(startTime);
        const label =
          act.mode === 'kbm' && subj
            ? `${act.nama_kegiatan} — ${subj.nama_mapel}`
            : act.nama_kegiatan;
        const itemTargetCatId =
          sch.target_category_id ||
          act.target_category_id ||
          act.tipe_target ||
          '';
        const groupLabel =
          sch.target_grup === 'ALL'
            ? getTargetTypeLabel(itemTargetCatId, config.group_categories)
            : sch.target_grup;
        return {
          schedule: sch,
          activity: act,
          startTime,
          startMin,
          explicitEndMin: parseOptionalTimeToMinutes(sch.jam_selesai),
          label,
          groupLabel,
        };
      })
      .sort((a, b) => {
        if (a.startMin !== b.startMin) return a.startMin - b.startMin;
        const actCmp = a.activity.nama_kegiatan.localeCompare(
          b.activity.nama_kegiatan,
          'id'
        );
        if (actCmp !== 0) return actCmp;
        return a.schedule.target_grup.localeCompare(
          b.schedule.target_grup,
          'id',
          { numeric: true }
        );
      });

    if (ownSorted.length === 0) return [];

    // Compute effective end time identical to auto-select:
    // jam_selesai if valid (> startMin) -> else next own schedule startMin (> startMin) -> else startMin + 60
    const enriched = ownSorted.map((item, idx) => {
      let effectiveEndMin: number;
      if (item.explicitEndMin !== null && item.explicitEndMin > item.startMin) {
        effectiveEndMin = item.explicitEndMin;
      } else {
        let nextStart: number | null = null;
        for (let j = idx + 1; j < ownSorted.length; j++) {
          if (ownSorted[j].startMin > item.startMin) {
            nextStart = ownSorted[j].startMin;
            break;
          }
        }
        effectiveEndMin = nextStart !== null ? nextStart : item.startMin + 60;
      }
      return { ...item, effectiveEndMin };
    });

    const activeStartMin = parseTimeToMinutes(effectiveStartTime);
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    return enriched.filter((item) => {
      if (item.schedule.id === selectedSchedule.id) return false;
      if (Object.prototype.hasOwnProperty.call(logsBySchedule, item.schedule.id)) {
        return false;
      }
      if (item.startMin > activeStartMin) return false;
      if (nowMinutes < item.startMin) return false;
      if (item.effectiveEndMin < activeStartMin - 30) return false;
      if (nowMinutes > item.effectiveEndMin + 30) return false;
      return true;
    });
  }, [
    clockMinuteTick,
    selectedDate,
    today,
    selectedSchedule,
    selectedActivity,
    selectedOverride,
    effectiveStartTime,
    activeSchedulesOnDate,
    currentUser.uid,
    logsBySchedule,
    activityMap,
    overrides,
    subjectMap,
    config.group_categories,
  ]);

  useEffect(() => {
    if (earlierUnfilledOwnSchedules.length <= 1) {
      setMissedBannerExpanded(false);
    }
  }, [earlierUnfilledOwnSchedules.length]);

  const handleJumpToMissedSchedule = (
    item: (typeof earlierUnfilledOwnSchedules)[number]
  ) => {
    userManuallySelectedRef.current = true;
    setMissedBannerExpanded(false);
    setSelectedActivityId(item.activity.id);
    setSelectedScheduleId(item.schedule.id);
  };

  // --- Inline Attendance Form State ---
  const [tidakHadir, setTidakHadir] = useState<Record<string, AbsenceValue>>({});
  const [checkedHadir, setCheckedHadir] = useState<Record<string, true>>({});
  const [alasanGanti, setAlasanGanti] = useState('');
  const [catatan, setCatatan] = useState('');
  const [jurnalMateri, setJurnalMateri] = useState('');
  const [jurnalReferensi, setJurnalReferensi] = useState('');
  const [jurnalTindakLanjut, setJurnalTindakLanjut] = useState('');
  const [catatanInternal, setCatatanInternal] = useState('');
  const [latestProgress, setLatestProgress] =
    useState<SubjectProgressItem | null>(null);
  const [loadingProgress, setLoadingProgress] = useState(false);

  const [showJournal, setShowJournal] = useState(false);
  const [showCatatan, setShowCatatan] = useState(false);
  const [showFoto, setShowFoto] = useState(false);
  const [photoDataUrl, setPhotoDataUrl] = useState('');
  const [photoThumbUrl, setPhotoThumbUrl] = useState('');
  const [photoSizeKB, setPhotoSizeKB] = useState<number | null>(null);
  const [hasNewPhoto, setHasNewPhoto] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkingBadal, setCheckingBadal] = useState(false);
  const [submitStatus, setSubmitStatus] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmAllAlpha, setConfirmAllAlpha] = useState(false);
  const [hasDraftRecovered, setHasDraftRecovered] = useState(false);
  const [hasDraftPhotoLoaded, setHasDraftPhotoLoaded] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const checkedBadalKeysRef = useRef<Set<string>>(new Set());
  const hydratingSessionRef = useRef(false);

  const selectedScheduleGuruId = selectedSchedule?.guru_utama_id || '';
  const hasSelectedLog = Boolean(selectedLog);

  useEffect(() => {
    if (
      isFutureDate ||
      currentUser.role !== 'guru' ||
      !onEnsureScheduleLog ||
      !selectedScheduleIdVal ||
      selectedScheduleGuruId === currentUser.uid ||
      hasSelectedLog
    ) {
      return;
    }
    const checkKey = `${selectedDate}::${selectedScheduleIdVal}`;
    if (checkedBadalKeysRef.current.has(checkKey)) {
      return;
    }
    checkedBadalKeysRef.current.add(checkKey);
    let active = true;
    setCheckingBadal(true);
    onEnsureScheduleLog(selectedDate, selectedScheduleIdVal).finally(() => {
      if (active) setCheckingBadal(false);
    });
    return () => {
      active = false;
    };
  }, [
    currentUser.role,
    currentUser.uid,
    onEnsureScheduleLog,
    selectedDate,
    selectedScheduleIdVal,
    selectedScheduleGuruId,
    hasSelectedLog,
  ]);

  const selectedActivityIdVal = selectedActivity?.id || '';
  const selectedScheduleTargetGrup = selectedSchedule?.target_grup || '';
  const selectedScheduleSubjectId = selectedSchedule?.subject_id || '';
  const selectedScheduleUnit = selectedSchedule?.unit || '';
  const selectedLogUpdatedAt = selectedLog?.waktu_kirim || '';

  // Lazily fetch latest teaching progress hint (max 1 read/day per program+unit)
  useEffect(() => {
    if (
      isFutureDate ||
      !selectedActivityIdVal ||
      !selectedScheduleIdVal ||
      !selectedScheduleUnit ||
      journalPolicy === 'off' ||
      !selectedProgramId
    ) {
      setLatestProgress((prev) => (prev === null ? prev : null));
      setLoadingProgress((prev) => (prev ? false : prev));
      return;
    }

    let active = true;
    setLoadingProgress(true);
    const progressKey = getSubjectProgressKey(
      selectedScheduleTargetGrup,
      selectedScheduleSubjectId || undefined,
      selectedActivityIdVal
    );

    fetchSubjectProgress(
      selectedProgramId,
      selectedScheduleUnit as ScheduleUnit
    )
      .then((docData) => {
        if (!active) return;
        const item = docData?.latest?.[progressKey] || null;
        setLatestProgress(item);
      })
      .catch(() => {
        if (active) setLatestProgress(null);
      })
      .finally(() => {
        if (active) setLoadingProgress(false);
      });

    return () => {
      active = false;
    };
  }, [
    isFutureDate,
    selectedActivityIdVal,
    selectedScheduleIdVal,
    selectedScheduleTargetGrup,
    selectedScheduleSubjectId,
    selectedScheduleUnit,
    journalPolicy,
    selectedProgramId,
    selectedLogUpdatedAt,
  ]);

  const applyBaselineFromLog = (log?: AttendanceLog) => {
    const internalVal = log ? getCachedJournalInternalNote(log.id) : '';
    const hasAnyJournalText = Boolean(
      log?.jurnal_materi?.trim() ||
        log?.jurnal_referensi?.trim() ||
        log?.jurnal_tindak_lanjut?.trim() ||
        internalVal.trim() ||
        log?.catatan?.trim()
    );
    setTidakHadir({ ...(log?.tidak_hadir || {}) });
    setCheckedHadir({});
    setAlasanGanti(log?.alasan_ganti || '');
    setCatatan(log?.catatan || '');
    setJurnalMateri(log?.jurnal_materi || '');
    setJurnalReferensi(log?.jurnal_referensi || '');
    setJurnalTindakLanjut(log?.jurnal_tindak_lanjut || '');
    setCatatanInternal(internalVal);
    setShowJournal(journalPolicy === 'wajib' || hasAnyJournalText);
    setShowCatatan(Boolean(log?.catatan));
    setShowFoto(Boolean(isPhotoRequired && !log?.foto_url));
    setPhotoDataUrl(log?.foto_url || '');
    setPhotoThumbUrl(log?.foto_thumb || log?.foto_url || '');
    setPhotoSizeKB(null);
    setHasNewPhoto(false);
    setHasDraftPhotoLoaded(false);
    setHasDraftRecovered(false);
    setErrorMsg(null);
    setConfirmAllAlpha(false);
  };

  // Sync form state whenever selected session or saved log updates (+ recover draft if valid)
  const sessionSyncKey = `${selectedDate}_${selectedSchedule?.id || ''}_${
    selectedLog?.waktu_kirim || 'empty'
  }`;

  useEffect(() => {
    let active = true;
    hydratingSessionRef.current = true;
    setIsTakingOver(false);
    setConfirmAdminTakeover(false);

    const isSessionEditableOnOpen = Boolean(
      !isFutureDate &&
        selectedSchedule &&
        !selectedOverride &&
        !(isFilledByOther && !isAdminUser)
    );
    const draft =
      isSessionEditableOnOpen && selectedSchedule
        ? loadDraftText(currentUser.uid, selectedDate, selectedSchedule.id)
        : null;

    if (
      draft &&
      selectedSchedule &&
      !isServerLogNewerThanDraft(selectedLog, draft)
    ) {
      const hasDraftJournalText = Boolean(
        draft.jurnal_materi?.trim() ||
          draft.jurnal_refleksi?.trim() ||
          draft.jurnal_tindak_lanjut?.trim() ||
          draft.jurnal_internal?.trim() ||
          draft.catatan?.trim()
      );
      const restoredCheckedHadir: Record<string, true> = {};
      if (!selectedLog && Array.isArray(draft.checked_hadir_ids)) {
        for (const studentId of draft.checked_hadir_ids) {
          if (typeof studentId === 'string' && studentId) {
            restoredCheckedHadir[studentId] = true;
          }
        }
      }
      setTidakHadir({ ...(draft.tidak_hadir || {}) });
      setCheckedHadir(restoredCheckedHadir);
      setAlasanGanti(draft.alasan_ganti || '');
      setCatatan(draft.catatan || '');
      setJurnalMateri(draft.jurnal_materi || '');
      setJurnalReferensi(draft.jurnal_refleksi || '');
      setJurnalTindakLanjut(draft.jurnal_tindak_lanjut || '');
      setCatatanInternal(draft.jurnal_internal || '');
      setShowJournal(journalPolicy === 'wajib' || hasDraftJournalText);
      setShowCatatan(Boolean(draft.catatan));
      setShowFoto(Boolean(isPhotoRequired || draft.hasPhoto));
      setPhotoDataUrl(draft.hasPhoto ? selectedLog?.foto_url || '' : '');
      setPhotoThumbUrl(
        draft.hasPhoto
          ? selectedLog?.foto_thumb || selectedLog?.foto_url || ''
          : ''
      );
      setPhotoSizeKB(null);
      setHasNewPhoto(false);
      setHasDraftPhotoLoaded(false);
      setHasDraftRecovered(true);
      setErrorMsg(null);
      setConfirmAllAlpha(false);

      if (draft.hasPhoto) {
        loadDraftPhoto(currentUser.uid, selectedDate, selectedSchedule.id)
          .then((photoDraft) => {
            if (!active || !photoDraft?.dataUrl) return;
            setPhotoDataUrl(photoDraft.dataUrl);
            setPhotoThumbUrl(photoDraft.thumbDataUrl || photoDraft.dataUrl);
            setHasNewPhoto(true);
            setHasDraftPhotoLoaded(true);
            setShowFoto(true);
          })
          .finally(() => {
            if (active) {
              hydratingSessionRef.current = false;
            }
          });
      } else {
        Promise.resolve().then(() => {
          if (active) hydratingSessionRef.current = false;
        });
      }
      return () => {
        active = false;
      };
    }

    if (
      draft &&
      selectedSchedule &&
      isServerLogNewerThanDraft(selectedLog, draft)
    ) {
      void clearDraftForSchedule(
        currentUser.uid,
        selectedDate,
        selectedSchedule.id
      );
    }

    applyBaselineFromLog(selectedLog);
    Promise.resolve().then(() => {
      if (active) hydratingSessionRef.current = false;
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionSyncKey]);

  const baseInternalNote = useMemo(
    () => (selectedLog ? getCachedJournalInternalNote(selectedLog.id) : ''),
    [selectedLog]
  );

  const isDirty = useMemo(() => {
    if (
      isFutureDate ||
      !selectedSchedule ||
      !selectedActivity ||
      selectedOverride ||
      isLockedByOtherTeacher
    ) {
      return false;
    }
    const baseTidakHadir = selectedLog?.tidak_hadir || {};
    if (
      serializeAbsenceMap(tidakHadir) !== serializeAbsenceMap(baseTidakHadir)
    ) {
      return true;
    }
    if (!selectedLog && Object.keys(checkedHadir).length > 0) return true;
    if (alasanGanti !== (selectedLog?.alasan_ganti || '')) return true;
    if (catatan !== (selectedLog?.catatan || '')) return true;
    if (jurnalMateri !== (selectedLog?.jurnal_materi || '')) return true;
    if (jurnalReferensi !== (selectedLog?.jurnal_referensi || '')) return true;
    if (jurnalTindakLanjut !== (selectedLog?.jurnal_tindak_lanjut || '')) {
      return true;
    }
    if (catatanInternal !== baseInternalNote) return true;
    if (hasNewPhoto || hasDraftPhotoLoaded) return true;
    if (Boolean(selectedLog?.foto_url) && !photoDataUrl) return true;
    return false;
  }, [
    selectedSchedule,
    selectedActivity,
    selectedOverride,
    isLockedByOtherTeacher,
    selectedLog,
    tidakHadir,
    checkedHadir,
    alasanGanti,
    catatan,
    jurnalMateri,
    jurnalReferensi,
    jurnalTindakLanjut,
    catatanInternal,
    baseInternalNote,
    hasNewPhoto,
    hasDraftPhotoLoaded,
    photoDataUrl,
  ]);

  // Debounced 300ms text auto-save ONLY when form is genuinely dirty
  useEffect(() => {
    if (
      isFutureDate ||
      hydratingSessionRef.current ||
      !selectedSchedule ||
      selectedOverride ||
      isLockedByOtherTeacher
    ) {
      return;
    }
    if (!isDirty) {
      deleteDraftText(currentUser.uid, selectedDate, selectedSchedule.id);
      setHasDraftRecovered((prev) => (prev ? false : prev));
      return;
    }
    const timer = window.setTimeout(() => {
      if (hydratingSessionRef.current) return;
      saveDraftText(currentUser.uid, {
        dateStr: selectedDate,
        scheduleId: selectedSchedule.id,
        tidak_hadir: tidakHadir,
        ...(!selectedLog ? { checked_hadir_ids: Object.keys(checkedHadir) } : {}),
        catatan,
        jurnal_materi: jurnalMateri,
        jurnal_refleksi: jurnalReferensi,
        jurnal_tindak_lanjut: jurnalTindakLanjut,
        jurnal_internal: catatanInternal,
        is_pengganti: effectiveIsBadal,
        alasan_ganti: alasanGanti,
        hasPhoto: Boolean(photoDataUrl),
        updatedAt: Date.now(),
        baseLogUpdatedAt: selectedLog?.waktu_kirim || '',
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    isFutureDate,
    currentUser.uid,
    selectedDate,
    selectedSchedule,
    selectedOverride,
    isLockedByOtherTeacher,
    isDirty,
    tidakHadir,
    checkedHadir,
    catatan,
    jurnalMateri,
    jurnalReferensi,
    jurnalTindakLanjut,
    catatanInternal,
    effectiveIsBadal,
    alasanGanti,
    photoDataUrl,
    selectedLog,
  ]);

  const handleResetDraft = () => {
    if (!selectedSchedule) return;
    void clearDraftForSchedule(
      currentUser.uid,
      selectedDate,
      selectedSchedule.id
    );
    hydratingSessionRef.current = true;
    applyBaselineFromLog(selectedLog);
    Promise.resolve().then(() => {
      hydratingSessionRef.current = false;
    });
    onNotify?.('Draf dikembalikan ke kondisi awal.');
  };

  // --- History Back Guard & Unload Protection ---
  const isVisibleRef = useRef(isVisible);
  const isDirtyRef = useRef(isDirty);
  const hasOpenModalRef = useRef(hasOpenModal);
  const onCloseTopModalRef = useRef(onCloseTopModal);
  const onNotifyRef = useRef(onNotify);

  useEffect(() => {
    isVisibleRef.current = isVisible;
  }, [isVisible]);
  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty]);
  useEffect(() => {
    hasOpenModalRef.current = hasOpenModal;
  }, [hasOpenModal]);
  useEffect(() => {
    onCloseTopModalRef.current = onCloseTopModal;
  }, [onCloseTopModal]);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  }, [onNotify]);

  const guardPushedRef = useRef(false);
  const allowNextPopExitRef = useRef(false);
  const rearmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const shouldArm = Boolean(isVisible && isDirty);
    if (shouldArm && !guardPushedRef.current) {
      try {
        const currentState = window.history.state as {
          fhDraftGuard?: boolean;
        } | null;
        if (!currentState?.fhDraftGuard) {
          window.history.pushState({ fhDraftGuard: true }, '');
        }
        guardPushedRef.current = true;
      } catch {
        // Ignore restricted history API environments
      }
    } else if (!shouldArm) {
      allowNextPopExitRef.current = false;
      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
        rearmTimerRef.current = null;
      }
      if (!isDirty) {
        guardPushedRef.current = false;
      }
    }
  }, [isVisible, isDirty]);

  useEffect(() => {
    const handlePopState = () => {
      if (hasOpenModalRef.current) {
        onCloseTopModalRef.current?.();
        if (isVisibleRef.current && isDirtyRef.current) {
          try {
            const st = window.history.state as {
              fhDraftGuard?: boolean;
            } | null;
            if (!st?.fhDraftGuard) {
              window.history.pushState({ fhDraftGuard: true }, '');
            }
            guardPushedRef.current = true;
          } catch {
            // ignore
          }
        }
        return;
      }

      if (!isVisibleRef.current || !isDirtyRef.current) {
        guardPushedRef.current = Boolean(
          (window.history.state as { fhDraftGuard?: boolean } | null)
            ?.fhDraftGuard
        );
        return;
      }

      if (allowNextPopExitRef.current) {
        allowNextPopExitRef.current = false;
        guardPushedRef.current = false;
        if (rearmTimerRef.current !== null) {
          window.clearTimeout(rearmTimerRef.current);
          rearmTimerRef.current = null;
        }
        return;
      }

      allowNextPopExitRef.current = true;
      guardPushedRef.current = false;
      onNotifyRef.current?.(
        'Draf aman tersimpan sementara. Tekan Kembali sekali lagi untuk keluar.'
      );

      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
      }
      rearmTimerRef.current = window.setTimeout(() => {
        rearmTimerRef.current = null;
        allowNextPopExitRef.current = false;
        if (isVisibleRef.current && isDirtyRef.current) {
          try {
            const st = window.history.state as {
              fhDraftGuard?: boolean;
            } | null;
            if (!st?.fhDraftGuard) {
              window.history.pushState({ fhDraftGuard: true }, '');
            }
            guardPushedRef.current = true;
          } catch {
            // ignore
          }
        }
      }, 3500);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
        rearmTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const counts = useMemo(() => {
    let h = 0;
    let i = 0;
    let s = 0;
    let a = 0;
    let unmarked = 0;
    for (const st of roster) {
      const code = Object.prototype.hasOwnProperty.call(tidakHadir, st.id)
        ? extractAbsenceCode(tidakHadir[st.id])
        : null;
      if (code === 'I') i++;
      else if (code === 'S') s++;
      else if (code === 'A') a++;
      else if (selectedLog || checkedHadir[st.id]) h++;
      else unmarked++;
    }
    return {
      H: h,
      I: i,
      S: s,
      A: a,
      unmarked,
    };
  }, [roster, tidakHadir, checkedHadir, selectedLog]);

  const summaryCounts = useMemo(() => {
    if (!isCombinedSelectedSchedule || rosterUnitFilter === 'semua') {
      return counts;
    }
    let h = 0;
    let i = 0;
    let s = 0;
    let a = 0;
    let unmarked = 0;
    for (const st of unitScopedRoster) {
      const code = Object.prototype.hasOwnProperty.call(tidakHadir, st.id)
        ? extractAbsenceCode(tidakHadir[st.id])
        : null;
      if (code === 'I') i++;
      else if (code === 'S') s++;
      else if (code === 'A') a++;
      else if (selectedLog || checkedHadir[st.id]) h++;
      else unmarked++;
    }
    return {
      H: h,
      I: i,
      S: s,
      A: a,
      unmarked,
    };
  }, [
    isCombinedSelectedSchedule,
    rosterUnitFilter,
    counts,
    unitScopedRoster,
    tidakHadir,
    checkedHadir,
    selectedLog,
  ]);

  const rosterIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    unitScopedRoster.forEach((st, idx) => {
      map.set(st.id, idx + 1);
    });
    return map;
  }, [unitScopedRoster]);

  const normalizedSearchQuery = searchOpen
    ? studentSearchQuery.trim().toLowerCase()
    : '';

  const displayedRosterEntries = useMemo(() => {
    const entries: Array<{ student: Student; matchedIdLabel: string | null }> =
      [];
    for (const st of unitScopedRoster) {
      if (activeStatusFilter !== 'semua') {
        const code = Object.prototype.hasOwnProperty.call(tidakHadir, st.id)
          ? extractAbsenceCode(tidakHadir[st.id])
          : null;
        const stStatus: AttendanceStatus | null = code
          ? code
          : selectedLog || checkedHadir[st.id]
          ? 'H'
          : null;
        if (activeStatusFilter === 'belum') {
          if (stStatus !== null) continue;
        } else if (stStatus !== activeStatusFilter) {
          continue;
        }
      }
      if (normalizedSearchQuery) {
        const res = matchStudentNameOrNis(st, normalizedSearchQuery);
        if (!res.matched) continue;
        entries.push({ student: st, matchedIdLabel: res.matchedIdLabel });
      } else {
        entries.push({ student: st, matchedIdLabel: null });
      }
    }
    return entries;
  }, [
    unitScopedRoster,
    activeStatusFilter,
    tidakHadir,
    checkedHadir,
    selectedLog,
    normalizedSearchQuery,
  ]);

  useEffect(() => {
    if (activeStatusFilter === 'belum' && counts.unmarked === 0) {
      setActiveStatusFilter('semua');
    }
  }, [activeStatusFilter, counts.unmarked]);

  const handleFocusIncomplete = () => {
    setErrorMsg(null);
    setStudentSearchQuery('');
    setSearchOpen(false);
    if (
      isCombinedSelectedSchedule &&
      summaryCounts.unmarked === 0 &&
      counts.unmarked > 0
    ) {
      setRosterUnitFilter('semua');
    }
    setActiveStatusFilter('belum');
    window.requestAnimationFrame(() => {
      rosterTopRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  };

  const toggleStatusFilter = (
    status: AttendanceStatus,
    scrollToTop = false
  ) => {
    setActiveStatusFilter((prev) => {
      const next = prev === status ? 'semua' : status;
      if (scrollToTop && next !== 'semua') {
        window.requestAnimationFrame(() => {
          rosterTopRef.current?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        });
      }
      return next;
    });
  };

  const handleToggleSearch = () => {
    setSearchOpen((prev) => {
      if (prev) {
        setStudentSearchQuery('');
        return false;
      }
      return true;
    });
  };

  const handleSelectActivity = (nextActId: string) => {
    userManuallySelectedRef.current = true;
    setSelectedActivityId(nextActId);
    const nextList = activeSchedulesOnDate.filter(
      (s) => s.activity_id === nextActId
    );
    const own = nextList.find((s) => s.guru_utama_id === currentUser.uid);
    setSelectedScheduleId(own ? own.id : nextList[0]?.id || '');
  };

  const setStudentStatus = (studentId: string, status: AttendanceStatus) => {
    if (isLockedByOtherTeacher || selectedOverride) return;
    setConfirmAllAlpha(false);
    if (!selectedLog) {
      const currentBase = extractAbsenceCode(tidakHadir[studentId]);
      const isCurrentlyH = !currentBase && Boolean(checkedHadir[studentId]);
      if (status === 'H') {
        if (isCurrentlyH) {
          setCheckedHadir((prev) => {
            if (!prev[studentId]) return prev;
            const next = { ...prev };
            delete next[studentId];
            return next;
          });
        } else {
          setTidakHadir((prev) => {
            if (!Object.prototype.hasOwnProperty.call(prev, studentId)) {
              return prev;
            }
            const next = { ...prev };
            delete next[studentId];
            return next;
          });
          setCheckedHadir((prev) =>
            prev[studentId] ? prev : { ...prev, [studentId]: true }
          );
        }
        return;
      }

      setCheckedHadir((prev) => {
        if (!prev[studentId]) return prev;
        const next = { ...prev };
        delete next[studentId];
        return next;
      });
      setTidakHadir((prev) => {
        const next = { ...prev };
        if (currentBase === status) {
          delete next[studentId];
        } else {
          next[studentId] = status;
        }
        return next;
      });
      return;
    }

    setTidakHadir((prev) => {
      const next = { ...prev };
      const currentBase = extractAbsenceCode(prev[studentId]);
      if (status === 'H' || currentBase === status) {
        delete next[studentId];
      } else {
        // Uniform full session weight (plain 'I' | 'S' | 'A')
        next[studentId] = status;
      }
      return next;
    });
  };

  const handleMarkAllPresent = () => {
    if (isLockedByOtherTeacher || selectedOverride) return;
    setConfirmAllAlpha(false);
    setTidakHadir({});
    if (!selectedLog) {
      const nextChecked: Record<string, true> = {};
      for (const student of roster) {
        nextChecked[student.id] = true;
      }
      setCheckedHadir(nextChecked);
    }
  };

  const handleMarkAllAlpha = () => {
    if (isLockedByOtherTeacher || selectedOverride) return;
    const next: Record<string, AbsenceValue> = {};
    for (const student of roster) {
      next[student.id] = 'A';
    }
    setTidakHadir(next);
    setCheckedHadir({});
    setConfirmAllAlpha(false);
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedSchedule) return;
    setErrorMsg(null);
    setCompressing(true);
    try {
      const result = await compressAndWatermarkPhoto(file, {
        tanggal: selectedDate,
        namaKegiatan: isKbmWithSubject
          ? `${selectedActivity?.nama_kegiatan} — ${selectedSubject!.nama_mapel}`
          : selectedActivity?.nama_kegiatan,
        targetGrup: selectedSchedule.target_grup,
        unit: selectedSchedule.unit,
      });
      setPhotoDataUrl(result.imageDataUrl);
      setPhotoThumbUrl(result.thumbDataUrl);
      setPhotoSizeKB(result.sizeKB);
      setHasNewPhoto(true);
      setHasDraftPhotoLoaded(true);

      const safeGroup = selectedSchedule.target_grup
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 32);
      const fileName = `${selectedDate}_${selectedSchedule.id}_${safeGroup}.jpg`;
      void saveDraftPhoto(currentUser.uid, selectedDate, selectedSchedule.id, {
        dataUrl: result.imageDataUrl,
        thumbDataUrl: result.thumbDataUrl,
        fileName,
      });
      saveDraftText(currentUser.uid, {
        dateStr: selectedDate,
        scheduleId: selectedSchedule.id,
        tidak_hadir: tidakHadir,
        ...(!selectedLog ? { checked_hadir_ids: Object.keys(checkedHadir) } : {}),
        catatan,
        jurnal_materi: jurnalMateri,
        jurnal_refleksi: jurnalReferensi,
        jurnal_tindak_lanjut: jurnalTindakLanjut,
        jurnal_internal: catatanInternal,
        is_pengganti: effectiveIsBadal,
        alasan_ganti: alasanGanti,
        hasPhoto: true,
        updatedAt: Date.now(),
        baseLogUpdatedAt: selectedLog?.waktu_kirim || '',
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal memproses foto.'
      );
    } finally {
      setCompressing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const validateBeforeSubmit = (): boolean => {
    if (selectedDate > getLocalDateString()) {
      setErrorMsg('Absensi tidak dapat disimpan untuk tanggal yang belum tiba.');
      return false;
    }
    if (roster.length === 0) {
      setErrorMsg(
        'Belum ada santri aktif pada jadwal ini sehingga absensi belum dapat disimpan.'
      );
      return false;
    }
    if (!selectedLog && roster.length > 0 && counts.unmarked > 0) {
      setErrorMsg(
        `Masih ada ${counts.unmarked} santri yang belum dipilih status kehadirannya. Tandai satu per satu atau ketuk Hadir Semua.`
      );
      window.requestAnimationFrame(() => {
        rosterTopRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
      return false;
    }
    if (effectiveIsBadal && !alasanGanti.trim()) {
      setErrorMsg('Mohon isi alasan menggantikan terlebih dahulu.');
      window.requestAnimationFrame(() => {
        badalInputRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
        badalInputRef.current?.focus();
      });
      return false;
    }
    if (journalPolicy === 'wajib' && !jurnalMateri.trim()) {
      setShowJournal(true);
      setErrorMsg(
        'Mohon isi Materi / Pokok Bahasan pada Jurnal Mengajar terlebih dahulu.'
      );
      window.requestAnimationFrame(() => {
        materiInputRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
        materiInputRef.current?.focus();
      });
      return false;
    }
    if (isPhotoRequired && !photoDataUrl) {
      setShowFoto(true);
      setErrorMsg('Foto bukti kegiatan wajib dilampirkan untuk sesi ini.');
      window.requestAnimationFrame(() => {
        fotoSectionRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      });
      return false;
    }
    return true;
  };

  const executeSubmit = async () => {
    if (!selectedSchedule || !selectedActivity) return;
    setErrorMsg(null);
    setConfirmAllAlpha(false);

    if (!validateBeforeSubmit()) return;

    setSubmitting(true);
    try {
      const existingFotoUrl = photoDataUrl || '';
      const existingThumbUrl = existingFotoUrl
        ? deriveDriveThumbnailUrl(
            existingFotoUrl,
            photoThumbUrl || existingFotoUrl
          )
        : '';

      let pendingPhoto: PendingPhotoUpload | undefined;
      if (photoDataUrl && hasNewPhoto) {
        const safeGroup = selectedSchedule.target_grup
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 32);
        pendingPhoto = {
          imageDataUrl: photoDataUrl,
          thumbDataUrl: photoThumbUrl || photoDataUrl,
          fileName: `${selectedDate}_${selectedSchedule.id}_${safeGroup}.jpg`,
          monthFolder: getLocalMonthFolder(selectedDate),
        };
      }

      setSubmitStatus(
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'Menyimpan ke antrean perangkat...'
          : pendingPhoto
          ? 'Mengunggah foto & menyimpan absensi...'
          : 'Menyimpan catatan absensi...'
      );

      const cleanSubjectId = (selectedSchedule.subject_id || '').trim();
      const cleanTargetCategory = targetCategoryId.trim();
      const cleanMateri =
        journalPolicy !== 'off' ? jurnalMateri.trim() : '';
      const cleanRef =
        journalPolicy !== 'off' && selectedActivity.jurnal_fields?.referensi
          ? jurnalReferensi.trim()
          : '';
      const cleanTindakLanjut =
        journalPolicy !== 'off' && selectedActivity.jurnal_fields?.tindak_lanjut
          ? jurnalTindakLanjut.trim()
          : '';
      const cleanInternalNote =
        journalPolicy !== 'off' &&
        selectedActivity.jurnal_fields?.catatan_internal
          ? catatanInternal.trim()
          : '';

      const shouldTakeOverMetadata = Boolean(
        canTakeOverAsScheduled && isTakingOver
      );
      const payload: AttendanceSubmitInput['payload'] = {
        tanggal: selectedDate,
        activity_id: selectedActivity.id,
        schedule_id: selectedSchedule.id,
        target_grup: selectedSchedule.target_grup,
        unit: selectedSchedule.unit,
        guru_terjadwal_id: selectedSchedule.guru_utama_id,
        guru_pengisi_id: shouldTakeOverMetadata
          ? currentUser.uid
          : selectedLog
          ? selectedLog.guru_pengisi_id
          : currentUser.uid,
        guru_pengisi_nama: shouldTakeOverMetadata
          ? currentUser.nama
          : selectedLog
          ? selectedLog.guru_pengisi_nama ||
            getUserName(users, selectedLog.guru_pengisi_id)
          : currentUser.nama,
        is_pengganti: shouldTakeOverMetadata ? false : effectiveIsBadal,
        alasan_ganti: shouldTakeOverMetadata
          ? ''
          : effectiveIsBadal
          ? alasanGanti.trim()
          : '',
        tidak_hadir: tidakHadir,
        catatan: catatan.trim(),
        foto_url: pendingPhoto ? '' : existingFotoUrl,
        foto_thumb: pendingPhoto ? '' : existingThumbUrl,
        waktu_kirim: getLocalDateTimeString(),
        jp_weight: effectiveJpWeight,
        ...(selectedProgramId ? { program_id: selectedProgramId } : {}),
        ...(cleanSubjectId ? { subject_id: cleanSubjectId } : {}),
        ...(cleanTargetCategory
          ? { target_category_id: cleanTargetCategory }
          : {}),
        ...(cleanMateri ? { jurnal_materi: cleanMateri } : {}),
        ...(cleanRef ? { jurnal_referensi: cleanRef } : {}),
        ...(cleanTindakLanjut
          ? { jurnal_tindak_lanjut: cleanTindakLanjut }
          : {}),
      };

      const result = await onSaveAttendance({
        activityName: isKbmWithSubject
          ? `${selectedActivity.nama_kegiatan} — ${selectedSubject!.nama_mapel}`
          : selectedActivity.nama_kegiatan,
        pendingPhoto,
        hadPreviousAbsences: Boolean(
          selectedLog && Object.keys(selectedLog.tidak_hadir || {}).length > 0
        ),
        hadPreviousJournal: Boolean(
          selectedLog &&
            (selectedLog.jurnal_materi?.trim() ||
              selectedLog.jurnal_referensi?.trim() ||
              selectedLog.jurnal_tindak_lanjut?.trim() ||
              getCachedJournalInternalNote(selectedLog.id))
        ),
        ...(cleanInternalNote
          ? { journalInternalNote: cleanInternalNote }
          : {}),
        participantCount: roster.length,
        ...(shouldTakeOverMetadata ? { forceOverwrite: true } : {}),
        payload,
      });
      setPhotoDataUrl(result.log.foto_url || '');
      setPhotoThumbUrl(result.log.foto_thumb || result.log.foto_url || '');
      setHasNewPhoto(false);
      setHasDraftPhotoLoaded(false);
      setHasDraftRecovered(false);
      setIsTakingOver(false);
      setConfirmAdminTakeover(false);
      void clearDraftForSchedule(
        currentUser.uid,
        selectedDate,
        selectedSchedule.id
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal menyimpan absensi.'
      );
    } finally {
      setSubmitting(false);
      setSubmitStatus('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSchedule || !selectedActivity) return;
    setErrorMsg(null);

    if (!validateBeforeSubmit()) return;

    if (roster.length > 0 && counts.A === roster.length && !confirmAllAlpha) {
      setConfirmAllAlpha(true);
      window.requestAnimationFrame(() => {
        confirmAlphaRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      });
      return;
    }

    await executeSubmit();
  };

  const displayGroupLabel = selectedSchedule
    ? selectedSchedule.target_grup === 'ALL'
      ? getTargetTypeLabel(targetCategoryId, config.group_categories)
      : selectedSchedule.target_grup
    : '';
  const sessionDisplayName = selectedActivity
    ? isKbmWithSubject
      ? `${selectedActivity.nama_kegiatan} — ${selectedSubject!.nama_mapel}`
      : selectedActivity.nama_kegiatan
    : '';

  const hasActiveWorkspace = Boolean(
    !loadingLogs &&
      !checkingBadal &&
      !isFutureDate &&
      selectedSchedule &&
      selectedActivity &&
      !selectedOverride
  );
  const notAllPresentCount = Math.max(0, roster.length - counts.H);
  const hasEmptyRoster = !isLockedByOtherTeacher && roster.length === 0;
  const isIncompleteAttendance = Boolean(
    !isLockedByOtherTeacher &&
      !selectedLog &&
      roster.length > 0 &&
      counts.unmarked > 0
  );
  const isSubmitBlockedByRoster = hasEmptyRoster || isIncompleteAttendance;

  return (
    <div
      className={`space-y-3 ${
        hasActiveWorkspace ? 'pb-20 lg:pb-4' : ''
      }`}
    >
      {/* Unified Top Filter Card (visual parity with Daftar Hadir, Catatan, and Foto Bukti) */}
      <section
        aria-label="Kendali sesi absensi"
        className="rounded-xl border-[1.5px] border-slate-300 bg-white divide-y divide-slate-200/80 shadow-xs overflow-hidden"
      >
        {/* Row 1: Kegiatan */}
        <div>
          <button
            type="button"
            id="kehadiran-kegiatan"
            onClick={() => setActivePickerModal('kegiatan')}
            disabled={availableActivities.length === 0}
            aria-haspopup="dialog"
            aria-expanded={activePickerModal === 'kegiatan'}
            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer disabled:cursor-default disabled:hover:bg-white"
          >
            <div className="min-w-0 flex-1 flex items-center">
              <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                <ClipboardCheck className="w-4 h-4 text-slate-500 shrink-0" />
                <span className="text-sm font-semibold text-slate-800 truncate">
                  Kegiatan
                </span>
              </div>
              <span className="flex-1 min-w-0 text-xs sm:text-sm truncate">
                {selectedActivity ? (
                  <span className="text-slate-700 font-medium">
                    {getActivityEffectiveStartTime(
                      selectedActivity,
                      activeSchedulesOnDate
                    )}{' '}
                    — {selectedActivity.nama_kegiatan}
                  </span>
                ) : (
                  <span className="text-slate-400">Belum ada kegiatan</span>
                )}
              </span>
            </div>
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          </button>
        </div>

        {/* Row 2: Kelompok / Kelas / Unit (dinamis mengikuti kategori kegiatan aktif) */}
        <div className={isBadalSelection ? 'bg-sky-50/65' : ''}>
          <button
            type="button"
            id="kehadiran-kelompok"
            onClick={() => setActivePickerModal('kelompok')}
            disabled={groupOptions.length === 0}
            aria-haspopup="dialog"
            aria-expanded={activePickerModal === 'kelompok'}
            className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer disabled:cursor-default ${
              isBadalSelection ? 'hover:bg-sky-50' : 'hover:bg-slate-50'
            }`}
          >
            <div className="min-w-0 flex-1 flex items-center">
              <div
                title={activeGroupRowLabel}
                className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2"
              >
                <Layers
                  className={`w-4 h-4 shrink-0 ${
                    isBadalSelection ? 'text-sky-700' : 'text-slate-500'
                  }`}
                />
                <span
                  className={`text-sm font-semibold truncate ${
                    isBadalSelection ? 'text-sky-950' : 'text-slate-800'
                  }`}
                >
                  {activeGroupRowLabel}
                </span>
              </div>
              <span className="flex-1 min-w-0 text-xs sm:text-sm truncate">
                {activeGroupOption ? (
                  <span
                    className={
                      isBadalSelection
                        ? 'text-sky-900 font-medium'
                        : activeGroupOption.hasOwnSchedule
                        ? 'text-emerald-700 font-medium'
                        : 'text-slate-700 font-medium'
                    }
                  >
                    {activeGroupOption.displayLabel} (
                    {activeGroupOption.unit === 'semua'
                      ? 'Gabungan'
                      : UNIT_LABELS[activeGroupOption.unit]}
                    )
                    {activeGroupOption.schedules.length > 1
                      ? ` · ${activeGroupOption.schedules.length} blok`
                      : ''}
                    {activeGroupOption.hasOwnSchedule ? ' · Saya' : ''}
                  </span>
                ) : (
                  <span className="text-slate-400">Tidak ada jadwal</span>
                )}
              </span>
            </div>
            <span className="flex items-center gap-1.5 shrink-0">
              {isBadalSelection && selectedSchedule && (
                <span
                  role="img"
                  aria-label={`Menggantikan ${getUserName(
                    users,
                    selectedSchedule.guru_utama_id
                  )}`}
                  title={`Menggantikan ${getUserName(
                    users,
                    selectedSchedule.guru_utama_id
                  )}`}
                  className="w-2.5 h-2.5 rounded-full bg-sky-600 shrink-0"
                />
              )}
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            </span>
          </button>
        </div>

        {/* Row 3: Tanggal */}
        <div className="flex items-center">
          <button
            type="button"
            id="kehadiran-tanggal"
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

        {/* Row 4: Jam / JP (muncul otomatis ONLY jika kelas terpilih punya >1 blok/JP hari ini) */}
        {activeGroupBlocks.length > 1 && selectedActivity && selectedSchedule && (
          <div className={isBadalSelection ? 'bg-sky-50/45' : ''}>
            <button
              type="button"
              id="kehadiran-jp"
              onClick={() => setActivePickerModal('jp')}
              aria-haspopup="dialog"
              aria-expanded={activePickerModal === 'jp'}
              className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                isBadalSelection ? 'hover:bg-sky-50' : 'hover:bg-slate-50'
              }`}
            >
              <div className="min-w-0 flex-1 flex items-center">
                <div className="w-[116px] sm:w-[144px] shrink-0 flex items-center gap-2 pr-2">
                  <Clock
                    className={`w-4 h-4 shrink-0 ${
                      isBadalSelection ? 'text-sky-700' : 'text-slate-500'
                    }`}
                  />
                  <span
                    className={`text-sm font-semibold truncate ${
                      isBadalSelection ? 'text-sky-950' : 'text-slate-800'
                    }`}
                  >
                    Jam / JP
                  </span>
                </div>
                <span className="flex-1 min-w-0 text-xs sm:text-sm truncate tabular-nums">
                  <span
                    className={
                      isBadalSelection
                        ? 'text-sky-900 font-medium'
                        : selectedSchedule.guru_utama_id === currentUser.uid
                        ? 'text-emerald-700 font-medium'
                        : 'text-slate-700 font-medium'
                    }
                  >
                    {selectedSchedule.jam_ke_label?.trim() || effectiveStartTime}
                    {selectedSubject ? ` · ${selectedSubject.nama_mapel}` : ''}
                    {selectedProgram?.counting_mode === 'per_jp'
                      ? ` (${effectiveJpWeight} JP)`
                      : effectiveJpWeight > 1
                      ? ` (×${effectiveJpWeight})`
                      : ''}
                    {selectedSchedule.guru_utama_id === currentUser.uid
                      ? ' · Saya'
                      : ''}
                  </span>
                </span>
              </div>
              <span className="flex items-center gap-1.5 shrink-0">
                {Boolean(selectedLog) && (
                  <Check
                    aria-label="Sudah diabsen"
                    className="w-3.5 h-3.5 text-emerald-700 shrink-0"
                  />
                )}
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </span>
            </button>
          </div>
        )}
      </section>

      {/* Centered Floating Picker Popup (Kegiatan / Kelompok / Tanggal / Jam JP) */}
      {activePickerModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
          onClick={() => setActivePickerModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              activePickerModal === 'kegiatan'
                ? 'Pilih Kegiatan'
                : activePickerModal === 'kelompok'
                ? `Pilih ${activeGroupRowLabel}`
                : activePickerModal === 'jp'
                ? 'Pilih Jam / JP'
                : 'Pilih Tanggal'
            }
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[82vh] rounded-2xl border border-slate-200 bg-white shadow-xl flex flex-col overflow-hidden"
          >
            {/* Popup Header */}
            {(() => {
              const showPickerSearchToggle =
                (activePickerModal === 'kegiatan' &&
                  availableActivities.length > 5) ||
                (activePickerModal === 'kelompok' && groupOptions.length > 6) ||
                (activePickerModal === 'jp' && activeGroupBlocks.length > 6);
              return (
                <>
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold text-slate-900 truncate">
                        {activePickerModal === 'kegiatan'
                          ? 'Pilih Kegiatan'
                          : activePickerModal === 'kelompok'
                          ? `Pilih ${activeGroupRowLabel}`
                          : activePickerModal === 'jp'
                          ? 'Pilih Jam / JP'
                          : 'Pilih Tanggal'}
                      </h2>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {activePickerModal === 'kegiatan'
                          ? formatIndonesianDate(selectedDate)
                          : activePickerModal === 'kelompok'
                          ? selectedActivity?.nama_kegiatan || ''
                          : activePickerModal === 'jp'
                          ? `${selectedActivity?.nama_kegiatan || ''}${
                              activeGroupOption
                                ? ` · ${activeGroupOption.displayLabel}`
                                : ''
                            }`
                          : 'Zona waktu WIB'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {showPickerSearchToggle && (
                        <button
                          type="button"
                          onClick={() =>
                            setPickerSearchOpen((prev) => {
                              if (prev) setPickerSearchQuery('');
                              return !prev;
                            })
                          }
                          aria-pressed={pickerSearchOpen}
                          aria-label="Cari di daftar"
                          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                            pickerSearchOpen
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
                          }`}
                        >
                          <Search className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setActivePickerModal(null)}
                        aria-label="Tutup popup pilihan"
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Optional Search bar — ONLY shown when user explicitly toggles search */}
                  {showPickerSearchToggle && pickerSearchOpen && (
                    <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 shrink-0">
                      <div className="relative flex items-center">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                        <input
                          ref={pickerSearchInputRef}
                          type="text"
                          value={pickerSearchQuery}
                          onChange={(e) => setPickerSearchQuery(e.target.value)}
                          placeholder={
                            activePickerModal === 'kegiatan'
                              ? 'Cari kegiatan...'
                              : activePickerModal === 'jp'
                              ? 'Cari jam, mapel, atau pengajar...'
                              : `Cari ${activeGroupRowLabel.toLowerCase()} atau pengajar...`
                          }
                          className="w-full min-h-[36px] pl-8 pr-8 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        />
                        {pickerSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setPickerSearchQuery('')}
                            aria-label="Bersihkan pencarian"
                            className="absolute right-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}

            {/* Popup Body */}
            <div className="flex-1 overflow-y-auto">
              {activePickerModal === 'kegiatan' && (() => {
                const q = pickerSearchQuery.trim().toLowerCase();
                const filteredActs = q
                  ? availableActivities.filter((act) =>
                      act.nama_kegiatan.toLowerCase().includes(q)
                    )
                  : availableActivities;
                if (filteredActs.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-slate-500">
                      Tidak ada kegiatan yang cocok.
                    </div>
                  );
                }
                return (
                  <div className="divide-y divide-slate-100">
                    {filteredActs.map((act) => {
                      const effJam = getActivityEffectiveStartTime(
                        act,
                        activeSchedulesOnDate
                      );
                      const isSelected = act.id === selectedActivityId;
                      const isOwnAct = ownActivityIdSet.has(act.id);
                      return (
                        <button
                          key={act.id}
                          type="button"
                          onClick={() => {
                            handleSelectActivity(act.id);
                            setActivePickerModal(null);
                          }}
                          className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-50/80'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-3">
                            <span className="font-mono text-xs font-semibold text-slate-600 tabular-nums shrink-0 w-11">
                              {effJam}
                            </span>
                            <div className="min-w-0">
                              <div
                                className={`text-sm truncate ${
                                  isSelected
                                    ? 'font-bold text-emerald-900'
                                    : 'font-semibold text-slate-900'
                                }`}
                              >
                                {act.nama_kegiatan}
                              </div>
                              {isOwnAct && (
                                <div className="text-[11px] font-semibold text-emerald-700 mt-0.5">
                                  Jadwal saya
                                </div>
                              )}
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {activePickerModal === 'kelompok' && (() => {
                const q = pickerSearchQuery.trim().toLowerCase();
                const filteredGroups = q
                  ? groupOptions.filter((opt) => {
                      const teacherNames = opt.schedules
                        .map((s) => getUserName(users, s.guru_utama_id))
                        .join(' ')
                        .toLowerCase();
                      const unitText =
                        opt.unit === 'semua'
                          ? 'gabungan'
                          : UNIT_LABELS[opt.unit].toLowerCase();
                      return (
                        opt.displayLabel.toLowerCase().includes(q) ||
                        unitText.includes(q) ||
                        teacherNames.includes(q)
                      );
                    })
                  : groupOptions;

                const ownOpts = filteredGroups.filter((o) => o.hasOwnSchedule);
                const otherOpts = filteredGroups.filter((o) => !o.hasOwnSchedule);

                if (filteredGroups.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-slate-500">
                      Tidak ada {activeGroupRowLabel.toLowerCase()} yang cocok.
                    </div>
                  );
                }

                const renderGroupItem = (
                  opt: (typeof groupOptions)[number],
                  isOwnSection: boolean
                ) => {
                  const isSelected = opt.key === selectedGroupKey;
                  const unitSuffix =
                    opt.unit === 'semua' ? 'Gabungan' : UNIT_LABELS[opt.unit];
                  const blockSuffix =
                    opt.schedules.length > 1
                      ? ` · ${opt.schedules.length} blok`
                      : '';
                  const uniqueTeacherIds = Array.from(
                    new Set(opt.schedules.map((s) => s.guru_utama_id))
                  );
                  const teacherSubtitle = isOwnSection
                    ? 'Saya'
                    : selectedActivity?.guru_fleksibel
                    ? 'Piket'
                    : uniqueTeacherIds.length === 1
                    ? getUserName(users, uniqueTeacherIds[0])
                    : `${uniqueTeacherIds.length} pengajar`;

                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        userManuallySelectedRef.current = true;
                        setSelectedScheduleId(opt.defaultScheduleId);
                        setActivePickerModal(null);
                      }}
                      className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? isOwnSection
                            ? 'bg-emerald-50/85'
                            : selectedActivity?.guru_fleksibel
                            ? 'bg-teal-50/75'
                            : 'bg-sky-50/85'
                          : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {opt.displayLabel}{' '}
                          <span className="font-normal text-slate-500">
                            ({unitSuffix}){blockSuffix}
                          </span>
                        </div>
                        <div
                          className={`text-[11px] font-medium mt-0.5 ${
                            isOwnSection
                              ? 'text-emerald-700 font-semibold'
                              : selectedActivity?.guru_fleksibel
                              ? 'text-teal-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {teacherSubtitle}
                        </div>
                      </div>
                      {isSelected && (
                        <Check
                          className={`w-4 h-4 shrink-0 ${
                            isOwnSection ? 'text-emerald-700' : 'text-sky-700'
                          }`}
                        />
                      )}
                    </button>
                  );
                };

                return (
                  <div>
                    {ownOpts.length > 0 && (
                      <div>
                        <div className="px-4 py-2 bg-emerald-50/60 border-b border-emerald-100 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                          Jadwal Saya
                        </div>
                        <div className="divide-y divide-slate-100">
                          {ownOpts.map((opt) => renderGroupItem(opt, true))}
                        </div>
                      </div>
                    )}
                    {otherOpts.length > 0 && (
                      <div>
                        <div className="px-4 py-2 bg-slate-50 border-y border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Jadwal {activitySectionTeacherLabel} Lain
                        </div>
                        <div className="divide-y divide-slate-100">
                          {otherOpts.map((opt) => renderGroupItem(opt, false))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {activePickerModal === 'tanggal' && (() => {
                const todayMonth = today.slice(0, 7);
                const canGoNextMonth = calendarViewMonth < todayMonth;
                const cells = buildCalendarCells(calendarViewMonth);
                return (
                  <div className="p-4 space-y-4">
                    {/* Quick Shortcuts */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onChangeDate(today);
                          setActivePickerModal(null);
                        }}
                        className={`px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                          selectedDate === today
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                            : 'border-slate-200 hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="text-xs font-bold">Hari Ini</div>
                        <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                          {formatShortIndonesianDate(today)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onChangeDate(yesterday);
                          setActivePickerModal(null);
                        }}
                        className={`px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                          selectedDate === yesterday
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                            : 'border-slate-200 hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="text-xs font-bold">Kemarin</div>
                        <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                          {formatShortIndonesianDate(yesterday)}
                        </div>
                      </button>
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
                        disabled={!canGoNextMonth}
                        onClick={() =>
                          setCalendarViewMonth((m) => shiftMonthKey(m, 1))
                        }
                        aria-label="Bulan berikutnya"
                        className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-700 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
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
                          const isDisabled = cell.dateStr > today;
                          const isSelected = cell.dateStr === selectedDate;
                          const isTodayCell = cell.dateStr === today;
                          return (
                            <button
                              key={cell.dateStr}
                              type="button"
                              disabled={isDisabled}
                              onClick={() => {
                                onChangeDate(cell.dateStr);
                                setActivePickerModal(null);
                              }}
                              className={`h-9 rounded-xl text-xs font-semibold flex items-center justify-center transition-colors ${
                                isDisabled
                                  ? 'text-slate-300 cursor-not-allowed'
                                  : isSelected
                                  ? 'bg-emerald-700 text-white font-bold cursor-pointer'
                                  : isTodayCell
                                  ? 'ring-1 ring-emerald-500 bg-emerald-50/70 text-emerald-800 font-bold hover:bg-emerald-100 cursor-pointer'
                                  : 'text-slate-800 hover:bg-slate-100 cursor-pointer'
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

              {activePickerModal === 'jp' && selectedActivity && (() => {
                const q = pickerSearchQuery.trim().toLowerCase();
                const filteredBlocks = q
                  ? activeGroupBlocks.filter((blk) => {
                      const blkSubj = blk.subject_id
                        ? subjectMap.get(blk.subject_id)
                        : undefined;
                      const slot = blk.jam_ke_label || '';
                      const jam = getEffectiveScheduleStartTime(
                        blk,
                        selectedActivity
                      );
                      const teacherName = getUserName(users, blk.guru_utama_id);
                      return `${slot} ${jam} ${blkSubj?.nama_mapel || ''} ${teacherName}`
                        .toLowerCase()
                        .includes(q);
                    })
                  : activeGroupBlocks;

                if (filteredBlocks.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-slate-500">
                      Tidak ada jam / JP yang cocok.
                    </div>
                  );
                }

                return (
                  <div className="divide-y divide-slate-100">
                    {filteredBlocks.map((blk) => {
                      const isActive = blk.id === selectedScheduleId;
                      const isOwnBlock = blk.guru_utama_id === currentUser.uid;
                      const isLogged = Object.prototype.hasOwnProperty.call(
                        logsBySchedule,
                        blk.id
                      );
                      const blkSubj = blk.subject_id
                        ? subjectMap.get(blk.subject_id)
                        : undefined;
                      const blkProgId =
                        blk.program_id || inferActivityProgramId(selectedActivity);
                      const blkProg = programMap.get(blkProgId);
                      const blkWeight = getEffectiveScheduleWeight(
                        blk,
                        selectedActivity,
                        config.score_settings
                      );
                      const blkStartTime = getEffectiveScheduleStartTime(
                        blk,
                        selectedActivity
                      );
                      const slotTitle =
                        blk.jam_ke_label?.trim() ||
                        (blkSubj ? '' : activeGroupOption?.displayLabel || 'Sesi');
                      const mainLabel =
                        slotTitle && blkSubj
                          ? `${slotTitle} · ${blkSubj.nama_mapel}`
                          : blkSubj
                          ? blkSubj.nama_mapel
                          : slotTitle;
                      const weightTag =
                        blkProg?.counting_mode === 'per_jp'
                          ? `${blkWeight} JP`
                          : blkWeight > 1
                          ? `×${blkWeight}`
                          : '';
                      const teacherSubtitle = isOwnBlock
                        ? 'Saya'
                        : selectedActivity.guru_fleksibel
                        ? 'Piket'
                        : getUserName(users, blk.guru_utama_id);

                      return (
                        <button
                          key={blk.id}
                          type="button"
                          onClick={() => {
                            userManuallySelectedRef.current = true;
                            setSelectedScheduleId(blk.id);
                            setActivePickerModal(null);
                          }}
                          className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                            isActive
                              ? isOwnBlock
                                ? 'bg-emerald-50/85'
                                : selectedActivity.guru_fleksibel
                                ? 'bg-teal-50/75'
                                : 'bg-sky-50/85'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-3">
                            <span className="font-mono text-xs font-semibold text-slate-600 tabular-nums shrink-0 w-11">
                              {blkStartTime}
                            </span>
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 truncate">
                                {mainLabel}
                                {weightTag && (
                                  <span className="font-mono text-xs font-medium text-slate-500">
                                    {' '}
                                    ({weightTag})
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={
                                    isOwnBlock
                                      ? 'font-semibold text-emerald-700'
                                      : selectedActivity.guru_fleksibel
                                      ? 'font-medium text-teal-700'
                                      : 'font-medium text-slate-500'
                                  }
                                >
                                  {teacherSubtitle}
                                </span>
                                {isLogged && (
                                  <span className="font-semibold text-emerald-700">
                                    · Sudah diabsen
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          {isActive ? (
                            <Check
                              className={`w-4 h-4 shrink-0 ${
                                isOwnBlock ? 'text-emerald-700' : 'text-sky-700'
                              }`}
                            />
                          ) : (
                            isLogged && (
                              <Check className="w-3.5 h-3.5 text-emerald-600/75 shrink-0" />
                            )
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Main Attendance Workspace */}
      {loadingLogs || checkingBadal ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 flex items-center justify-center gap-2.5 text-sm text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
          <span>Memuat data absensi tanggal {selectedDate}...</span>
        </div>
      ) : isFutureDate ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">
                Tanggal mendatang belum dapat diabsen
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Absensi untuk {formatIndonesianDate(selectedDate)} baru dibuka
                pada hari pelaksanaan. Anda dapat melihat daftar kelasnya di
                menu Jadwal.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onChangeDate(today)}
            className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors self-start sm:self-center"
          >
            Kembali ke Hari Ini
          </button>
        </div>
      ) : !selectedSchedule || !selectedActivity ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
            <ClipboardCheck className="w-6 h-6" />
          </div>
          <h2 className="text-base font-semibold text-slate-900">
            Tidak ada jadwal untuk pilihan ini
          </h2>
          <p className="text-sm text-slate-500 mt-1 max-w-sm mx-auto">
            Pilih kegiatan, kelompok, atau tanggal lain pada kendali di atas.
          </p>
        </div>
      ) : selectedOverride ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 flex items-start gap-3.5 text-amber-950">
          <CalendarOff className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h2 className="text-base font-bold">
              Sesi Diliburkan: {selectedOverride.alasan}
            </h2>
            <p className="text-sm text-amber-900/90">
              Absensi untuk{' '}
              {isKbmWithSubject
                ? `${selectedActivity.nama_kegiatan} — ${selectedSubject!.nama_mapel}`
                : selectedActivity.nama_kegiatan}{' '}
              ({displayGroupLabel}) pada {formatIndonesianDate(selectedDate)}{' '}
              dikunci oleh Admin.
            </p>
          </div>
        </div>
      ) : (
        <form
          id="kehadiran-attendance-form"
          onSubmit={handleSubmit}
          className="space-y-3.5"
        >
          {/* Role-Aware Info & Takeover Banner when filled by someone else */}
          {isFilledByOther && !isAdminUser && selectedLog && (
            <div
              className={`rounded-xl border p-3.5 space-y-2.5 text-xs leading-relaxed ${
                isTakingOver
                  ? 'border-emerald-200 bg-emerald-50/85 text-emerald-950'
                  : canTakeOverAsScheduled
                  ? isFilledByAdmin
                    ? 'border-amber-200 bg-amber-50/85 text-amber-950'
                    : 'border-sky-200 bg-sky-50/85 text-sky-950'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {isTakingOver ? (
                  <UserCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <Lock
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      canTakeOverAsScheduled
                        ? isFilledByAdmin
                          ? 'text-amber-700'
                          : 'text-sky-700'
                        : 'text-slate-500'
                    }`}
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  {isTakingOver ? (
                    <>
                      <p className="font-semibold text-emerald-900">
                        Mode Ambil Alih {activeTeacherLabel} Asli Aktif
                      </p>
                      <p className="text-emerald-800">
                        Saat disimpan, pengisi absensi akan tercatat atas nama
                        Anda (<strong>{currentUser.nama}</strong>) sebagai{' '}
                        {activeTeacherLabel} Asli.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-semibold">
                        {isFilledByBadal
                          ? `Sesi ini sudah diisi oleh ${activeTeacherLabel} Pengganti (${existingFillerName})`
                          : isFilledByAdmin
                          ? `Sesi ini sudah diisi oleh Admin (${existingFillerName})`
                          : `Sesi ini sudah diisi oleh ${existingFillerName}`}
                        {selectedLog.waktu_kirim
                          ? ` · ${selectedLog.waktu_kirim} WIB`
                          : ''}
                      </p>
                      <p className="opacity-90">
                        {canTakeOverAsScheduled
                          ? isFilledByAdmin
                            ? `Formulir dikunci agar data Admin tidak berubah tanpa sengaja. Anda sebagai ${activeTeacherLabel} Asli dapat mengambil alih bila diperlukan.`
                            : `Formulir dikunci dari edit tak sengaja. Jika Anda hadir bertugas, ketuk tombol di bawah untuk mengambil alih sebagai ${activeTeacherLabel} Asli.`
                          : `Formulir hanya-baca. Hanya pengisi awal, ${activeTeacherLabel} Asli jadwal ini, atau Admin yang berwenang mengubah.`}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {canTakeOverAsScheduled && (
                <div className="pt-0.5">
                  {isTakingOver ? (
                    <button
                      type="button"
                      onClick={() => {
                        setIsTakingOver(false);
                        setConfirmAdminTakeover(false);
                      }}
                      className="min-h-[36px] px-3 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 font-semibold text-xs cursor-pointer transition-colors"
                    >
                      Batal Ambil Alih
                    </button>
                  ) : confirmAdminTakeover ? (
                    <div className="rounded-lg border border-amber-300 bg-white p-3 space-y-2">
                      <p className="text-xs font-medium text-amber-950">
                        Absensi ini diisi oleh Admin (
                        <strong>{existingFillerName}</strong>). Yakin ingin
                        mengedit &amp; mengambil alih atas nama Anda?
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmAdminTakeover(false)}
                          className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs cursor-pointer"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsTakingOver(true);
                            setConfirmAdminTakeover(false);
                          }}
                          className="min-h-[34px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs cursor-pointer"
                        >
                          Ya, Aktifkan Edit &amp; Ambil Alih
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (isFilledByAdmin) {
                          setConfirmAdminTakeover(true);
                        } else {
                          setIsTakingOver(true);
                        }
                      }}
                      className={`min-h-[38px] px-3.5 rounded-lg font-semibold text-xs text-white inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        isFilledByAdmin
                          ? 'bg-amber-600 hover:bg-amber-700'
                          : 'bg-sky-700 hover:bg-sky-800'
                      }`}
                    >
                      <UserCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isFilledByBadal
                          ? `Ambil Alih sebagai ${activeTeacherLabel} Asli`
                          : isFilledByAdmin
                          ? 'Edit / Ambil Alih Absensi'
                          : `Ambil Alih sebagai ${activeTeacherLabel} Asli`}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Pending Offline Queue Indicator */}
          {selectedLog?.pending_sync && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-900">
              <UploadCloud className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>Menunggu Terkirim:</strong> Absensi ini tersimpan aman
                di antrean perangkat (termasuk foto bila ada) dan akan dikirim
                otomatis saat koneksi kembali online.
              </span>
            </div>
          )}

          {/* Direct Student Roster Section */}
          <div ref={rosterTopRef} className="scroll-mt-20 space-y-2">
            {/* Concise Flat Session Info Strip directly above Daftar Hadir card (Zero-Pill) */}
            <div className="px-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] sm:text-xs text-slate-500 tabular-nums leading-snug">
              {isKbmWithSubject && (
                <>
                  <span className="font-bold text-slate-900">
                    {selectedSubject!.nama_mapel}
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                </>
              )}
              <span className="inline-flex items-center gap-1 font-mono font-medium text-slate-700">
                <Clock className="w-3 h-3 text-emerald-700 shrink-0" />
                {effectiveStartTime}
                {selectedSchedule.jam_selesai
                  ? `–${selectedSchedule.jam_selesai}`
                  : ''}{' '}
                WIB
              </span>
              {(isPerJpSession ||
                effectiveJpWeight > 1 ||
                Boolean(selectedSchedule.jam_ke_label)) && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="font-mono font-semibold text-indigo-700">
                    {isPerJpSession
                      ? selectedSchedule.jam_ke_label
                        ? `${selectedSchedule.jam_ke_label} (${effectiveJpWeight} JP)`
                        : `${effectiveJpWeight} JP`
                      : selectedSchedule.jam_ke_label
                      ? `${selectedSchedule.jam_ke_label} (Bobot ${effectiveJpWeight})`
                      : `Bobot ${effectiveJpWeight}`}
                  </span>
                </>
              )}
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              {effectiveIsBadal ? (
                <span className="inline-flex items-center gap-1 font-semibold text-sky-700">
                  <UserCheck className="w-3 h-3 shrink-0" />
                  Menggantikan{' '}
                  {getUserName(users, selectedSchedule.guru_utama_id)}
                </span>
              ) : (
                <span className="font-medium text-slate-700">
                  {activeTeacherLabel}:{' '}
                  {getUserName(users, selectedSchedule.guru_utama_id)}
                </span>
              )}
              {isFlexibleTeacher && isNonOwnSchedule && !effectiveIsBadal && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-teal-700">
                    <UserCheck className="w-3 h-3 shrink-0" />
                    Piket
                  </span>
                </>
              )}
              {selectedLog?.jurnal_materi?.trim() && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <BookOpen className="w-3 h-3 shrink-0" />
                    Jurnal
                  </span>
                </>
              )}
            </div>

            {/* Unified Daftar Hadir Card (Header + Search + Unit Tabs + Roster) */}
            <div
              className={`rounded-xl border-[1.5px] bg-white shadow-xs ${
                effectiveIsBadal ? 'border-sky-300' : 'border-slate-300'
              }`}
            >
              {/* Daftar Hadir Card Header (white bar matching Kegiatan, Kelompok, Tanggal, Catatan, Foto Bukti) */}
              <div
                className={`px-3.5 py-2.5 flex items-center justify-between gap-2 rounded-t-xl bg-white border-b ${
                  effectiveIsBadal ? 'border-sky-200' : 'border-slate-200'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Users
                    className={`w-4 h-4 shrink-0 ${
                      effectiveIsBadal ? 'text-sky-700' : 'text-emerald-700'
                    }`}
                  />
                  <span className="text-sm font-semibold text-slate-800 truncate">
                    Daftar Hadir
                  </span>
                </div>

                {/* Contextual Roster Controls: Search + Overflow Menu */}
                {roster.length > 0 && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={handleToggleSearch}
                      aria-pressed={searchOpen}
                      aria-label="Cari santri dengan nama atau NIS"
                      className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] sm:text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                        searchOpen
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <Search className="w-3.5 h-3.5 shrink-0" />
                      <span>Cari</span>
                    </button>

                    {!isLockedByOtherTeacher && (
                      <div ref={moreMenuRef} className="relative">
                        <button
                          type="button"
                          onClick={() => setMoreMenuOpen((prev) => !prev)}
                          aria-haspopup="menu"
                          aria-expanded={moreMenuOpen}
                          aria-label="Aksi daftar hadir lainnya"
                          className={`min-h-[30px] w-8 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer ${
                            moreMenuOpen
                              ? 'border-slate-300 bg-slate-100 text-slate-900'
                              : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-600'
                          }`}
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </button>

                        {moreMenuOpen && (
                          <div
                            role="menu"
                            className="absolute right-0 top-full mt-1.5 z-30 w-48 rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-xs"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              disabled={notAllPresentCount === 0}
                              onClick={() => {
                                setMoreMenuOpen(false);
                                handleMarkAllPresent();
                              }}
                              className="w-full px-3 py-2 text-left flex items-center gap-2 font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-45 disabled:hover:bg-transparent cursor-pointer"
                            >
                              <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                              <span>
                                {notAllPresentCount === 0
                                  ? 'Sudah Hadir Semua'
                                  : 'Tandai Hadir Semua'}
                              </span>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              disabled={counts.A === roster.length}
                              onClick={() => {
                                setMoreMenuOpen(false);
                                handleMarkAllAlpha();
                              }}
                              className="w-full px-3 py-2 text-left flex items-center gap-2 font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-45 disabled:hover:bg-transparent cursor-pointer"
                            >
                              <UserX className="w-3.5 h-3.5 shrink-0" />
                              <span>
                                {counts.A === roster.length
                                  ? 'Sudah Alpha Semua'
                                  : 'Tandai Alpha Semua'}
                              </span>
                            </button>

                            {(isDirty || hasDraftRecovered) && (
                              <button
                                type="button"
                                role="menuitem"
                                disabled={submitting || compressing}
                                onClick={() => {
                                  setMoreMenuOpen(false);
                                  handleResetDraft();
                                }}
                                className="w-full px-3 py-2 text-left flex items-center gap-2 font-semibold text-slate-700 hover:bg-slate-50 border-t border-slate-100 disabled:opacity-50 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                <span>Reset Draf</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Toggleable Name / NIS Search Bar (0px height when closed) */}
              {searchOpen && roster.length > 0 && (
                <div className="px-3 py-2 border-b border-slate-100 bg-slate-50/40">
                  <div className="relative flex items-center">
                    <Search className="w-4 h-4 text-emerald-700 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={studentSearchQuery}
                      onChange={(e) => setStudentSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          handleToggleSearch();
                        }
                      }}
                      placeholder="Cari nama atau NIS santri..."
                      aria-label="Cari nama atau NIS santri"
                      className="w-full h-9 pl-9 pr-20 rounded-lg border border-emerald-500 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
                    />
                    <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      {studentSearchQuery.trim() && (
                        <span className="text-[11px] font-mono font-medium text-slate-400 tabular-nums pr-0.5">
                          {displayedRosterEntries.length}/{unitScopedRoster.length}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (studentSearchQuery) {
                            setStudentSearchQuery('');
                            searchInputRef.current?.focus();
                          } else {
                            setSearchOpen(false);
                          }
                        }}
                        aria-label={
                          studentSearchQuery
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

              {/* Unit Filter Tabs (ONLY for combined Putra & Putri schedules) */}
              {isCombinedSelectedSchedule && roster.length > 0 && (
                <div
                  role="tablist"
                  aria-label="Filter unit santri"
                  className="px-3 py-2 border-b border-slate-100 bg-slate-50/40 flex items-center gap-1.5 flex-wrap"
                >
                  {(
                    [
                      {
                        key: 'semua',
                        label: 'Semua',
                        count: roster.length,
                      },
                      {
                        key: 'putra',
                        label: 'Putra',
                        count: rosterUnitCounts.putra,
                      },
                      {
                        key: 'putri',
                        label: 'Putri',
                        count: rosterUnitCounts.putri,
                      },
                    ] as const
                  ).map((tab) => {
                    const active = rosterUnitFilter === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setRosterUnitFilter(tab.key)}
                        className={`min-h-[30px] px-2.5 rounded-lg text-xs font-semibold border transition-colors tabular-nums cursor-pointer whitespace-nowrap ${
                          active
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {tab.label} ({tab.count})
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Compact Active Status Filter Strip */}
              {activeStatusFilter !== 'semua' && roster.length > 0 && (
                <div
                  role="status"
                  className={`px-3 py-1.5 border-b border-slate-100 flex items-center justify-between gap-2 text-xs ${
                    activeStatusFilter === 'H'
                      ? 'bg-emerald-50/85 text-emerald-950'
                      : activeStatusFilter === 'I'
                      ? 'bg-sky-50/85 text-sky-950'
                      : activeStatusFilter === 'S' ||
                        activeStatusFilter === 'belum'
                      ? 'bg-amber-50/85 text-amber-950'
                      : 'bg-rose-50/85 text-rose-950'
                  }`}
                >
                  <span className="truncate leading-snug">
                    Menampilkan:{' '}
                    <strong className="font-semibold">
                      {activeStatusFilter === 'belum'
                        ? 'Belum Diisi'
                        : activeStatusFilter === 'H'
                        ? 'Hadir'
                        : activeStatusFilter === 'I'
                        ? 'Izin'
                        : activeStatusFilter === 'S'
                        ? 'Sakit'
                        : 'Alfa'}
                    </strong>{' '}
                    <span className="tabular-nums opacity-85">
                      ({displayedRosterEntries.length} santri)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveStatusFilter('semua')}
                    className="min-h-[28px] px-2.5 rounded-lg border border-slate-300/80 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    Semua
                  </button>
                </div>
              )}

              {/* Roster List / Empty States */}
              {roster.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500 rounded-b-xl">
                  Belum ada santri aktif pada grup{' '}
                  <strong>{displayGroupLabel}</strong> (
                  {isCombinedSelectedSchedule
                    ? 'Putra & Putri'
                    : `Unit ${UNIT_LABELS[selectedSchedule.unit]}`}
                  ).
                </div>
              ) : unitScopedRoster.length === 0 ? (
                <div className="p-5 text-center text-xs text-slate-500 rounded-b-xl">
                  Tidak ada santri unit {UNIT_LABELS[rosterUnitFilter]} pada
                  sesi ini.
                </div>
              ) : displayedRosterEntries.length === 0 ? (
                <div className="p-5 text-center space-y-2.5 rounded-b-xl">
                  <p className="text-xs sm:text-sm text-slate-600">
                    {normalizedSearchQuery && activeStatusFilter !== 'semua'
                      ? `Tidak ada santri ${
                          activeStatusFilter === 'belum'
                            ? 'yang belum diisi'
                            : `berstatus ${activeStatusFilter}`
                        } yang cocok dengan "${studentSearchQuery.trim()}".`
                      : normalizedSearchQuery
                      ? `Tidak ada santri (Nama/NIS) yang cocok dengan "${studentSearchQuery.trim()}".`
                      : activeStatusFilter === 'belum'
                      ? 'Semua santri pada tampilan ini sudah diisi statusnya.'
                      : `Belum ada santri berstatus ${
                          activeStatusFilter === 'H'
                            ? 'Hadir'
                            : activeStatusFilter === 'I'
                            ? 'Izin'
                            : activeStatusFilter === 'S'
                            ? 'Sakit'
                            : 'Alfa'
                        }.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveStatusFilter('semua');
                      setStudentSearchQuery('');
                    }}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Tampilkan Semua Santri
                  </button>
                </div>
              ) : (
                <div className="rounded-b-xl overflow-hidden grid grid-cols-1 lg:grid-cols-2">
                  {displayedRosterEntries.map(
                    ({ student, matchedIdLabel }, index) => {
                      const rowNumber =
                        rosterIndexMap.get(student.id) || index + 1;
                      const rawAbsence = Object.prototype.hasOwnProperty.call(
                        tidakHadir,
                        student.id
                      )
                        ? tidakHadir[student.id]
                        : undefined;
                      const parsedAbsence = parseAbsenceEntry(
                        rawAbsence,
                        effectiveJpWeight
                      );
                      const status: AttendanceStatus | null = parsedAbsence
                        ? parsedAbsence.code
                        : selectedLog || checkedHadir[student.id]
                        ? 'H'
                        : null;

                      const rowTint =
                        status === 'I'
                          ? 'bg-sky-50/60'
                          : status === 'S'
                          ? 'bg-amber-50/60'
                          : status === 'A'
                          ? 'bg-rose-50/60'
                          : status === 'H'
                          ? 'bg-emerald-50/35'
                          : 'bg-slate-50/70';

                      return (
                        <div
                          key={student.id}
                          className={`px-3 py-1.5 sm:px-3.5 sm:py-2 border-b border-slate-200/70 lg:odd:border-r lg:odd:border-slate-200/70 ${rowTint}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1 flex items-baseline gap-2">
                              <span className="text-[11px] font-mono font-medium text-slate-400 shrink-0 tabular-nums">
                                {String(rowNumber).padStart(2, '0')}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center flex-wrap gap-1.5">
                                  <span className="text-[13px] sm:text-sm font-medium text-slate-900 leading-snug break-words">
                                    {student.nama}
                                  </span>
                                  {isCombinedSelectedSchedule && (
                                    <span
                                      className={`text-[10px] font-semibold shrink-0 ${
                                        student.unit === 'putri'
                                          ? 'text-pink-700'
                                          : 'text-sky-700'
                                      }`}
                                    >
                                      · {UNIT_LABELS[student.unit]}
                                    </span>
                                  )}
                                </div>
                                {matchedIdLabel && (
                                  <p className="text-[11px] font-mono text-emerald-700 tabular-nums leading-tight mt-0.5">
                                    {matchedIdLabel}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={isLockedByOtherTeacher}
                                onClick={() => setStudentStatus(student.id, 'H')}
                                aria-label={`${student.nama} Hadir`}
                                aria-pressed={status === 'H'}
                                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                                  status === 'H'
                                    ? 'bg-emerald-600 text-white'
                                    : 'border border-slate-200/80 bg-white text-slate-500 hover:bg-slate-100'
                                } ${
                                  isLockedByOtherTeacher
                                    ? 'opacity-75 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                H
                              </button>
                              <button
                                type="button"
                                disabled={isLockedByOtherTeacher}
                                onClick={() => setStudentStatus(student.id, 'I')}
                                aria-label={`${student.nama} Izin`}
                                aria-pressed={status === 'I'}
                                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                                  status === 'I'
                                    ? 'bg-sky-600 text-white'
                                    : 'border border-slate-200/80 bg-white text-slate-600 hover:bg-sky-50 hover:text-sky-700'
                                } ${
                                  isLockedByOtherTeacher
                                    ? 'opacity-75 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                I
                              </button>
                              <button
                                type="button"
                                disabled={isLockedByOtherTeacher}
                                onClick={() => setStudentStatus(student.id, 'S')}
                                aria-label={`${student.nama} Sakit`}
                                aria-pressed={status === 'S'}
                                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                                  status === 'S'
                                    ? 'bg-amber-500 text-white'
                                    : 'border border-slate-200/80 bg-white text-slate-600 hover:bg-amber-50 hover:text-amber-700'
                                } ${
                                  isLockedByOtherTeacher
                                    ? 'opacity-75 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                S
                              </button>
                              <button
                                type="button"
                                disabled={isLockedByOtherTeacher}
                                onClick={() => setStudentStatus(student.id, 'A')}
                                aria-label={`${student.nama} Alfa`}
                                aria-pressed={status === 'A'}
                                className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                                  status === 'A'
                                    ? 'bg-rose-600 text-white'
                                    : 'border border-slate-200/80 bg-white text-slate-600 hover:bg-rose-50 hover:text-rose-700'
                                } ${
                                  isLockedByOtherTeacher
                                    ? 'opacity-75 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                A
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Unified Attachments Panel: Jurnal & Catatan + Foto Bukti */}
          <div className="rounded-xl border-[1.5px] border-slate-300 bg-white divide-y divide-slate-200/80 shadow-xs overflow-hidden">
            {journalPolicy !== 'off' ? (
              <AttendanceJournalSection
                key={sessionSyncKey}
                idPrefix="kehadiran"
                variant="accordion"
                expanded={showJournal}
                onToggleExpanded={() => setShowJournal((prev) => !prev)}
                activity={selectedActivity}
                program={selectedProgram}
                subjectName={selectedSubject?.nama_mapel}
                disabled={isLockedByOtherTeacher}
                materi={jurnalMateri}
                onChangeMateri={setJurnalMateri}
                referensi={jurnalReferensi}
                onChangeReferensi={setJurnalReferensi}
                tindakLanjut={jurnalTindakLanjut}
                onChangeTindakLanjut={setJurnalTindakLanjut}
                catatanInternal={catatanInternal}
                onChangeCatatanInternal={setCatatanInternal}
                catatan={catatan}
                onChangeCatatan={setCatatan}
                latestProgress={latestProgress}
                loadingProgress={loadingProgress}
                materiInputRef={materiInputRef}
              />
            ) : (
              /* Standalone Catatan row ONLY when mode_jurnal === 'off' */
              <div>
                <button
                  type="button"
                  onClick={() => setShowCatatan((prev) => !prev)}
                  aria-expanded={showCatatan}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                    <span className="text-sm font-semibold text-slate-800 shrink-0">
                      Catatan
                    </span>
                    <span className="text-xs truncate">
                      {catatan.trim() ? (
                        <span className="text-emerald-700 font-medium">
                          · {catatan.trim()}
                        </span>
                      ) : (
                        <span className="text-slate-400">· Opsional</span>
                      )}
                    </span>
                  </div>
                  <ChevronRight
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
                      showCatatan ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {showCatatan && (
                  <div className="px-3.5 pb-3 pt-2 bg-slate-50/50 border-t border-slate-100">
                    <textarea
                      rows={2}
                      disabled={isLockedByOtherTeacher}
                      value={catatan}
                      onChange={(e) => setCatatan(e.target.value)}
                      placeholder="Tulis catatan kegiatan atau kendala (opsional)..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500 resize-y"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Foto Bukti Kegiatan */}
            <div ref={fotoSectionRef}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoSelect}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => setShowFoto((prev) => !prev)}
                aria-expanded={showFoto}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex items-center gap-2.5">
                  <Camera className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="text-sm font-semibold text-slate-800 shrink-0">
                    Foto Bukti Kegiatan
                  </span>
                  <span className="text-xs truncate">
                    {photoDataUrl ? (
                      <span className="text-emerald-700 font-medium">
                        · Terlampir
                      </span>
                    ) : isPhotoRequired ? (
                      <span className="text-rose-600 font-semibold">
                        · Wajib
                      </span>
                    ) : (
                      <span className="text-slate-400">· Opsional</span>
                    )}
                  </span>
                </div>
                <ChevronRight
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
                    showFoto ? 'rotate-90' : ''
                  }`}
                />
              </button>

              {showFoto && (
                <div className="px-3.5 pb-3 pt-2 bg-slate-50/50 border-t border-slate-100 space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>Foto jernih maks. 1280px + watermark</span>
                    {APPS_SCRIPT_URL.trim() && (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                        <UploadCloud className="w-3 h-3" />
                        Google Drive
                      </span>
                    )}
                  </div>

                  {photoDataUrl ? (
                    <div className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50">
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewPhoto(
                            photoDataUrl,
                            `${
                              isKbmWithSubject
                                ? `${selectedActivity.nama_kegiatan} — ${selectedSubject!.nama_mapel}`
                                : selectedActivity.nama_kegiatan
                            } · ${displayGroupLabel} (${selectedDate})`
                          )
                        }
                        className="block w-full bg-slate-900 cursor-pointer"
                      >
                        <img
                          src={deriveDirectPhotoPreviewUrl(
                            photoDataUrl,
                            photoThumbUrl,
                            960
                          )}
                          alt={`Foto bukti ${displayGroupLabel}`}
                          referrerPolicy="no-referrer"
                          className="w-full max-h-56 object-contain mx-auto"
                        />
                      </button>
                      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-white border-t border-slate-200">
                        <div className="text-xs text-slate-600 tabular-nums">
                          {photoSizeKB !== null ? (
                            <span className="text-emerald-700 font-medium">
                              Terkompresi ({photoSizeKB} KB)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <ImageIcon className="w-3.5 h-3.5 text-slate-400" />
                              Foto bukti tersimpan
                            </span>
                          )}
                        </div>
                        {!isLockedByOtherTeacher && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPhotoDataUrl('');
                                setPhotoThumbUrl('');
                                setPhotoSizeKB(null);
                                setHasNewPhoto(false);
                                setHasDraftPhotoLoaded(false);
                                if (selectedSchedule) {
                                  void deleteDraftPhoto(
                                    currentUser.uid,
                                    selectedDate,
                                    selectedSchedule.id
                                  );
                                }
                              }}
                              disabled={compressing}
                              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 text-xs font-semibold text-rose-700 cursor-pointer"
                            >
                              Hapus
                            </button>
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              disabled={compressing}
                              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Ambil Ulang
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : !isLockedByOtherTeacher ? (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={compressing}
                      className="w-full min-h-[72px] rounded-xl border border-dashed border-slate-300 hover:border-emerald-600 hover:bg-emerald-50/40 transition-colors flex items-center justify-center gap-2.5 p-3 text-center cursor-pointer bg-white"
                    >
                      {compressing ? (
                        <>
                          <Loader2 className="w-4 h-4 text-emerald-700 animate-spin" />
                          <span className="text-xs font-medium text-slate-700">
                            Mengompres &amp; menambahkan watermark...
                          </span>
                        </>
                      ) : (
                        <>
                          <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                            <Camera className="w-4 h-4" />
                          </div>
                          <span className="text-sm font-semibold text-slate-800">
                            Ambil Foto dari Kamera
                          </span>
                        </>
                      )}
                    </button>
                  ) : (
                    <div className="text-xs text-slate-500 py-2">
                      Tidak ada foto bukti yang dilampirkan.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Badal Reason Input (only when Badal mode is active & editable) */}
          {effectiveIsBadal && !isLockedByOtherTeacher && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/75 px-3.5 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-sky-900 tabular-nums">
                <label
                  htmlFor="inline-alasan-badal"
                  className="font-semibold text-sky-950"
                >
                  Alasan Menggantikan{' '}
                  <span className="text-rose-600 font-semibold">· Wajib</span>
                </label>
                <span className="text-[11px] text-sky-800 truncate">
                  {getUserName(users, selectedSchedule.guru_utama_id)}
                </span>
              </div>
              <input
                ref={badalInputRef}
                id="inline-alasan-badal"
                type="text"
                disabled={isLockedByOtherTeacher}
                value={alasanGanti}
                onChange={(e) => setAlasanGanti(e.target.value)}
                placeholder="Contoh: Ust. sedang tugas luar / sakit / izin"
                className="w-full min-h-[38px] px-3 rounded-lg border border-sky-200 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>
          )}

          {/* Adaptive Compact Yellow Reminder Banner (30-min window, today WIB only, 0 reads) */}
          {!isLockedByOtherTeacher && earlierUnfilledOwnSchedules.length === 1 && (
            <div
              role="status"
              className="rounded-xl border border-amber-300 bg-amber-50/95 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-950"
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <p className="truncate leading-snug">
                  <span className="font-semibold">Belum diabsen:</span>{' '}
                  <strong className="font-semibold">
                    {earlierUnfilledOwnSchedules[0].label}
                  </strong>{' '}
                  — {earlierUnfilledOwnSchedules[0].groupLabel}{' '}
                  <span className="tabular-nums text-amber-800">
                    ({earlierUnfilledOwnSchedules[0].startTime})
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleJumpToMissedSchedule(earlierUnfilledOwnSchedules[0])
                }
                className="min-h-[30px] px-2.5 rounded-lg border border-amber-400 bg-white hover:bg-amber-100/70 text-amber-950 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                Buka
              </button>
            </div>
          )}

          {!isLockedByOtherTeacher && earlierUnfilledOwnSchedules.length > 1 && (
            <div
              role="status"
              className="rounded-xl border border-amber-300 bg-amber-50/95 overflow-hidden text-xs text-amber-950"
            >
              <div className="px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <p className="truncate leading-snug">
                    <span className="font-semibold">Belum diabsen:</span>{' '}
                    <strong className="font-semibold">
                      {earlierUnfilledOwnSchedules[0].label}
                    </strong>{' '}
                    <span className="font-semibold text-amber-800 tabular-nums">
                      (+{earlierUnfilledOwnSchedules.length - 1} lainnya)
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  aria-expanded={missedBannerExpanded}
                  onClick={() => setMissedBannerExpanded((prev) => !prev)}
                  className="min-h-[30px] px-2.5 rounded-lg border border-amber-400 bg-white hover:bg-amber-100/70 text-amber-950 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  {missedBannerExpanded ? 'Tutup ▴' : 'Lihat ▾'}
                </button>
              </div>

              {missedBannerExpanded && (
                <div className="border-t border-amber-200/80 divide-y divide-amber-200/70 bg-amber-50/60">
                  {earlierUnfilledOwnSchedules.map((item) => (
                    <div
                      key={item.schedule.id}
                      className="px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1 truncate leading-snug">
                        <span className="font-mono text-[11px] font-semibold text-amber-800 tabular-nums mr-1.5">
                          {item.startTime}
                        </span>
                        <span className="font-semibold text-amber-950">
                          {item.label}
                        </span>
                        <span className="text-amber-800">
                          {' '}
                          — {item.groupLabel}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleJumpToMissedSchedule(item)}
                        className="min-h-[28px] px-2.5 rounded-lg border border-amber-400 bg-white hover:bg-amber-100/70 text-amber-950 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                      >
                        Buka
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Error Alert */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* All-Alpha Safety Confirmation */}
          {confirmAllAlpha && !isLockedByOtherTeacher && (
            <div
              ref={confirmAlphaRef}
              role="alert"
              className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-3 text-amber-950"
            >
              <div className="flex items-start gap-2.5 text-xs leading-relaxed">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <p>
                  <strong className="font-semibold">
                    Semua {roster.length} santri masih berstatus Alpha (A).
                  </strong>{' '}
                  Pastikan santri yang hadir sudah ditandai H sebelum menyimpan.
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmAllAlpha(false)}
                  disabled={submitting}
                  className="flex-1 min-h-[40px] px-3.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/60 text-amber-950 font-semibold text-xs sm:text-sm whitespace-nowrap transition-colors cursor-pointer"
                >
                  Kembali Cek
                </button>
                <button
                  type="button"
                  onClick={() => void executeSubmit()}
                  disabled={submitting || compressing}
                  className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-rose-700 hover:bg-rose-800 active:scale-[0.99] text-white font-semibold text-xs sm:text-sm whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{submitStatus || 'Menyimpan...'}</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Ya, Tetap Simpan</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Locked Notice */}
          {isLockedByOtherTeacher && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 flex items-center justify-center gap-2 text-xs font-semibold text-slate-600 text-center">
              <Lock className="w-4 h-4 text-slate-400 shrink-0" />
              <span>
                {canTakeOverAsScheduled
                  ? 'Terkunci · Gunakan tombol Ambil Alih di atas untuk mengedit'
                  : `Terkunci (Hanya pengisi, ${activeTeacherLabel} Asli, atau Admin dapat mengubah)`}
              </span>
            </div>
          )}
        </form>
      )}

      {/* Compact Sticky Bottom Action Bar (Thumb Zone: H/I/S/A Filter Counters + Simpan CTA) */}
      {isVisible && hasActiveWorkspace && (
        <div
          aria-label="Ringkasan kehadiran dan tombol simpan"
          className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] left-0 right-0 z-20 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-4px_12px_-4px_rgba(15,23,42,0.08)] lg:sticky lg:bottom-3 lg:left-auto lg:right-auto lg:rounded-xl lg:border lg:border-slate-200 lg:shadow-md lg:overflow-hidden"
        >
          {hasEmptyRoster ? (
            <div
              role="status"
              className="px-2.5 sm:px-3.5 py-1.5 bg-slate-100/95 border-b border-slate-200"
            >
              <div className="max-w-5xl mx-auto flex items-center gap-1.5 text-xs text-slate-600">
                <AlertCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="truncate">
                  Belum ada santri aktif pada jadwal ini
                </span>
              </div>
            </div>
          ) : (
            isIncompleteAttendance && (
              <div
                role="status"
                className="px-2.5 sm:px-3.5 py-1.5 bg-amber-50/95 border-b border-amber-200/80"
              >
                <div className="max-w-5xl mx-auto flex items-center justify-between gap-2 text-xs text-amber-950">
                  <span className="flex items-center gap-1.5 min-w-0 truncate">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span className="truncate">
                      Daftar hadir belum lengkap ({counts.unmarked} belum diisi)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleFocusIncomplete}
                    className="min-h-[28px] px-2.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100/70 text-amber-900 font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    Lengkapi
                  </button>
                </div>
              </div>
            )
          )}

          <div className="px-2.5 sm:px-3.5 py-2 flex items-center justify-between gap-2 max-w-5xl mx-auto">
            {/* Left: Interactive H / I / S / A Compact Counters */}
            <div
              role="group"
              aria-label="Saring santri berdasarkan status"
              className="flex items-center gap-1 sm:gap-1.5 tabular-nums min-w-0"
            >
              {(
                [
                  {
                    code: 'H' as const,
                    label: 'Hadir',
                    count: summaryCounts.H,
                    activeCls: 'bg-emerald-600 text-white border-emerald-600',
                    idleCls:
                      summaryCounts.H > 0
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200/80 hover:bg-emerald-100/70'
                        : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100',
                  },
                  {
                    code: 'I' as const,
                    label: 'Izin',
                    count: summaryCounts.I,
                    activeCls: 'bg-sky-600 text-white border-sky-600',
                    idleCls:
                      summaryCounts.I > 0
                        ? 'bg-sky-50 text-sky-800 border-sky-200/80 hover:bg-sky-100/70'
                        : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100',
                  },
                  {
                    code: 'S' as const,
                    label: 'Sakit',
                    count: summaryCounts.S,
                    activeCls: 'bg-amber-500 text-white border-amber-500',
                    idleCls:
                      summaryCounts.S > 0
                        ? 'bg-amber-50 text-amber-800 border-amber-200/80 hover:bg-amber-100/70'
                        : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100',
                  },
                  {
                    code: 'A' as const,
                    label: 'Alfa',
                    count: summaryCounts.A,
                    activeCls: 'bg-rose-600 text-white border-rose-600',
                    idleCls:
                      summaryCounts.A > 0
                        ? 'bg-rose-50 text-rose-800 border-rose-200/80 hover:bg-rose-100/70'
                        : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100',
                  },
                ] as const
              ).map((item) => {
                const active = activeStatusFilter === item.code;
                return (
                  <button
                    key={item.code}
                    type="button"
                    aria-pressed={active}
                    aria-label={`${item.label} ${item.count}`}
                    onClick={() => toggleStatusFilter(item.code, true)}
                    className={`min-h-[38px] px-1.5 sm:px-2.5 rounded-lg border text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-0.5 sm:gap-1 transition-colors cursor-pointer ${
                      active ? item.activeCls : item.idleCls
                    }`}
                  >
                    <span className="opacity-85">{item.code}:</span>
                    <span>{item.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Right: Primary Submit CTA */}
            {isLockedByOtherTeacher ? (
              <span className="min-h-[38px] px-3 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Terkunci</span>
              </span>
            ) : (
              <button
                type="submit"
                form="kehadiran-attendance-form"
                disabled={submitting || compressing || isSubmitBlockedByRoster}
                aria-label={`${
                  isTakingOver
                    ? 'Ambil Alih & Simpan'
                    : selectedLog
                    ? effectiveIsBadal
                      ? 'Perbarui Pengganti'
                      : 'Perbarui'
                    : effectiveIsBadal
                    ? 'Simpan Pengganti'
                    : 'Simpan'
                } ${sessionDisplayName} ${displayGroupLabel}`}
                className={`min-h-[40px] px-3 sm:px-5 rounded-xl font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
                  isSubmitBlockedByRoster
                    ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                    : isTakingOver
                    ? 'bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white disabled:opacity-60 cursor-pointer'
                    : effectiveIsBadal
                    ? 'bg-sky-700 hover:bg-sky-800 active:scale-[0.98] text-white disabled:opacity-60 cursor-pointer'
                    : 'bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white disabled:opacity-60 cursor-pointer'
                }`}
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="hidden sm:inline">
                      {submitStatus || 'Menyimpan...'}
                    </span>
                    <span className="sm:hidden">Simpan...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>
                      {isTakingOver ? (
                        'Ambil Alih'
                      ) : selectedLog ? (
                        <>
                          Perbarui
                          {effectiveIsBadal && (
                            <span className="hidden sm:inline"> Pengganti</span>
                          )}
                        </>
                      ) : (
                        <>
                          Simpan
                          {effectiveIsBadal && (
                            <span className="hidden sm:inline"> Pengganti</span>
                          )}
                        </>
                      )}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
