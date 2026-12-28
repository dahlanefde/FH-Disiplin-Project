import type {
  AbsenceValue,
  Activity,
  AttendanceLog,
  CountingMode,
  DisciplinePillar,
  MasterConfigBundle,
  MonthlyRecapEntry,
  PendingAttendanceItem,
  Program,
  Schedule,
  ScheduleOverride,
  ScheduleUnit,
  ScoreSettings,
  Student,
  Subject,
  UnitFilter,
  UnitType,
  UserProfile,
} from '../types';
import {
  formatIndonesianDate,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalMonthFolder,
  getLocalTimeString,
  isScheduleActiveOnDate,
  parseLocalDate,
  UNIT_LABELS,
} from './dateUtils';
import {
  extractAbsenceCode,
  getActivityDefaultWeight,
  getActivityPillarId,
  getDisciplinePillars,
  getEffectiveScheduleWeight,
  getPillarWarningThreshold,
  getStudentGroupValue,
  inferActivityProgramId,
  matchesGroupValue,
  parseAbsenceEntry,
} from './masterConfigUtils';

function hasNonEmptyGroupValue(val: string | string[] | undefined): boolean {
  if (Array.isArray(val)) return val.some((item) => item.trim().length > 0);
  if (typeof val === 'string') {
    const clean = val.trim();
    return clean.length > 0 && clean !== '-';
  }
  return false;
}

/**
 * Checks whether a student should be considered active on a given YYYY-MM-DD date.
 * - If status is 'aktif' (and status_aktif !== false): active.
 * - If status !== 'aktif' (lulus / boyong / cuti) and `tanggal_nonaktif` is set:
 *   * Excluded on or after `tanggal_nonaktif` (`tanggal_nonaktif <= tanggal`).
 *   * Still included on historical dates strictly before `tanggal_nonaktif`.
 */
export function isStudentActiveOnDate(
  student: Student,
  tanggal?: string
): boolean {
  const lifecycleStatus =
    student.status || (student.status_aktif === false ? 'boyong' : 'aktif');
  if (lifecycleStatus === 'aktif' && student.status_aktif !== false) {
    return true;
  }
  const nonaktifDate = (student.tanggal_nonaktif || '').trim();
  if (
    tanggal &&
    nonaktifDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(nonaktifDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(tanggal)
  ) {
    return tanggal < nonaktifDate;
  }
  return false;
}

/**
 * Returns the list of pesantren units a user is permitted to view & teach in.
 */
export function getUserAllowedUnits(user: UserProfile): UnitType[] {
  if (Array.isArray(user.units) && user.units.length > 0) {
    const valid = user.units.filter(
      (u): u is UnitType => u === 'putra' || u === 'putri'
    );
    if (valid.length > 0) {
      return Array.from(new Set(valid));
    }
  }
  return [user.unit === 'putri' ? 'putri' : 'putra'];
}

export function canUserAccessUnit(
  user: UserProfile,
  unit: ScheduleUnit
): boolean {
  if (user.role === 'admin') return true;
  if (unit === 'semua') return true;
  return getUserAllowedUnits(user).includes(unit);
}

/**
 * Returns the effective start time (HH:mm) of a schedule, falling back to its activity.
 */
export function getEffectiveScheduleStartTime(
  schedule: Schedule,
  activity?: Activity
): string {
  const schTime = (schedule.jam_mulai || '').trim();
  if (schTime) return schTime;
  const actTime = (activity?.jam_mulai || '').trim();
  if (actTime) return actTime;
  return '00:00';
}

/**
 * Checks whether a schedule falls within its optional effective date window
 * (`berlaku_mulai` <= dateStr <= `berlaku_sampai`).
 */
export function isScheduleWithinEffectiveDates(
  schedule: Schedule,
  dateStr?: string
): boolean {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return true;
  const start = (schedule.berlaku_mulai || '').trim();
  if (start && /^\d{4}-\d{2}-\d{2}$/.test(start) && dateStr < start) {
    return false;
  }
  const end = (schedule.berlaku_sampai || '').trim();
  if (end && /^\d{4}-\d{2}-\d{2}$/.test(end) && dateStr > end) {
    return false;
  }
  return true;
}

/**
 * Checks whether a schedule should be counted in attendance/discipline calculations
 * on a specific historical or current date (YYYY-MM-DD).
 * - Archived schedules WITH `berlaku_sampai` remain counted on historical dates
 *   within [berlaku_mulai, berlaku_sampai], and stop being counted strictly after `berlaku_sampai`.
 * - Legacy archived schedules without `berlaku_sampai` remain excluded.
 */
export function isScheduleCountedOnDate(
  schedule: Schedule,
  activity: Activity | undefined,
  dateStr: string
): boolean {
  if (!activity || activity.aktif === false) return false;
  if (schedule.aktif === false) {
    const end = (schedule.berlaku_sampai || '').trim();
    if (!end || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
  }
  if (!isScheduleWithinEffectiveDates(schedule, dateStr)) return false;
  return isScheduleActiveOnDate(schedule.hari, dateStr);
}

/**
 * Hides archived or out-of-window schedules/activities from active attendance lists
 * while keeping historical sessions visible whenever an AttendanceLog already exists.
 */
export function isScheduleUsableOnDate(
  schedule: Schedule,
  activity: Activity | undefined,
  existingLog?: AttendanceLog,
  dateStr?: string
): boolean {
  if (existingLog) return true;
  if (!activity) return false;
  if (schedule.aktif === false || activity.aktif === false) return false;
  return isScheduleWithinEffectiveDates(schedule, dateStr);
}

function matchesAllUnitProgramScope(
  student: Student,
  programId?: string
): boolean {
  const hasKelompok = hasNonEmptyGroupValue(
    getStudentGroupValue(student, 'kelompok_belajar')
  );
  const hasMadin = hasNonEmptyGroupValue(
    getStudentGroupValue(student, 'kelas_madin')
  );
  const hasFormal = hasNonEmptyGroupValue(
    getStudentGroupValue(student, 'kelas_formal')
  );
  const hasAnyOtherCustom = Object.entries(student.groups || {}).some(
    ([key, val]) =>
      key !== 'kelas_formal' &&
      key !== 'kelas_madin' &&
      key !== 'kelompok_belajar' &&
      hasNonEmptyGroupValue(val)
  );
  const hasAnyGroup = hasKelompok || hasMadin || hasFormal || hasAnyOtherCustom;
  if (!hasAnyGroup) return true;

  if (programId === 'formal') {
    return hasFormal;
  }
  if (programId === 'madin') {
    return hasMadin;
  }
  if (programId === 'ponpes') {
    return hasKelompok || hasMadin || hasAnyOtherCustom;
  }
  return true;
}

function matchesStudentGroup(
  student: Student,
  categoryId: string,
  normalizedTarget: string,
  programId?: string
): boolean {
  if (categoryId === 'ALL_UNIT' || normalizedTarget === 'all') {
    return matchesAllUnitProgramScope(student, programId);
  }
  const val = getStudentGroupValue(student, categoryId);
  if (Array.isArray(val)) {
    return val.some((item) => matchesGroupValue(item, normalizedTarget));
  }
  return matchesGroupValue(val, normalizedTarget);
}

/**
 * Returns students belonging to a specific schedule + activity target.
 * When `tanggal` is provided, respects student lifecycle `tanggal_nonaktif`
 * so historical dates preserve inactive/graduated students while current/future dates exclude them.
 */
export function getStudentsForSchedule(
  students: Student[],
  activity: Activity | undefined,
  schedule: Schedule,
  tanggal?: string
): Student[] {
  if (!activity) return [];
  const targetCategory =
    schedule.target_category_id ||
    activity.target_category_id ||
    activity.tipe_target;
  const normalizedTarget = schedule.target_grup.trim().toLowerCase();
  const programId = schedule.program_id || inferActivityProgramId(activity);

  return students
    .filter((s) => {
      if (!isStudentActiveOnDate(s, tanggal)) return false;
      if (schedule.unit !== 'semua' && s.unit !== schedule.unit) return false;
      return matchesStudentGroup(s, targetCategory, normalizedTarget, programId);
    })
    .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
}

/**
 * Returns unique active students taught by a given teacher across ALL of their
 * assigned schedules (any day of the week), using only cached master data (0 Firestore reads).
 */
export function getStudentsTaughtByTeacher(
  students: Student[],
  activities: Activity[],
  schedules: Schedule[],
  teacherUid: string
): { students: Student[]; taughtGroups: string[] } {
  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const teacherSchedules = schedules.filter(
    (s) => s.guru_utama_id === teacherUid && s.aktif !== false
  );

  const studentMap = new Map<string, Student>();
  const groupSet = new Set<string>();

  for (const sch of teacherSchedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act || act.aktif === false) continue;
    groupSet.add(sch.target_grup);
    const matched = getStudentsForSchedule(students, act, sch);
    for (const st of matched) {
      studentMap.set(st.id, st);
    }
  }

  return {
    students: Array.from(studentMap.values()).sort((a, b) =>
      a.nama.localeCompare(b.nama, 'id')
    ),
    taughtGroups: Array.from(groupSet).sort((a, b) => a.localeCompare(b, 'id')),
  };
}

function matchesOverrideScope(
  override: ScheduleOverride,
  dateStr: string,
  activityId: string,
  context?: { programId?: string; unit?: ScheduleUnit }
): boolean {
  if (override.tanggal !== dateStr) return false;

  const ovProgram = (override.program_id || '').trim();
  const programMatches =
    !ovProgram ||
    ovProgram === 'ALL' ||
    (Boolean(context?.programId) && ovProgram === context!.programId);
  if (!programMatches) return false;

  const ovUnit = override.unit;
  const unitMatches =
    !ovUnit ||
    ovUnit === 'ALL' ||
    (Boolean(context?.unit) &&
      context!.unit !== 'semua' &&
      ovUnit === context!.unit);
  if (!unitMatches) return false;

  return override.activity_id === 'ALL' || override.activity_id === activityId;
}

/**
 * Checks if an activity (optionally scoped by programId & unit) is overridden (holiday)
 * on a given local YYYY-MM-DD date.
 */
export function findOverrideForActivity(
  overrides: ScheduleOverride[],
  dateStr: string,
  activityId: string,
  context?: { programId?: string; unit?: ScheduleUnit }
): ScheduleOverride | undefined {
  const allOverride = overrides.find(
    (o) =>
      o.activity_id === 'ALL' &&
      matchesOverrideScope(o, dateStr, activityId, context)
  );
  if (allOverride) return allOverride;
  return overrides.find((o) =>
    matchesOverrideScope(o, dateStr, activityId, context)
  );
}

/**
 * Schedule-aware holiday lookup matching program_id (inferred from activity if blank),
 * unit, and activity_id.
 */
export function findOverrideForSchedule(
  overrides: ScheduleOverride[],
  dateStr: string,
  schedule: Schedule,
  activity?: Activity
): ScheduleOverride | undefined {
  const programId =
    schedule.program_id || (activity ? inferActivityProgramId(activity) : undefined);
  return findOverrideForActivity(overrides, dateStr, schedule.activity_id, {
    programId,
    unit: schedule.unit,
  });
}

export function getUserName(
  users: UserProfile[],
  uid: string | undefined
): string {
  if (!uid) return 'Belum ditentukan';
  const found = users.find((u) => u.uid === uid);
  return found ? found.nama : uid;
}

export function filterByUnit<T extends { unit: ScheduleUnit }>(
  items: T[],
  unitFilter: UnitFilter
): T[] {
  if (unitFilter === 'semua') return items;
  return items.filter((item) => item.unit === unitFilter);
}

/**
 * Filters schedules by selected unit while ALWAYS keeping combined schedules
 * (`unit === 'semua'`) visible under both 'putra' and 'putri' views.
 */
export function filterSchedulesByUnit<T extends { unit: ScheduleUnit }>(
  items: T[],
  unitFilter: UnitFilter
): T[] {
  if (unitFilter === 'semua') return items;
  return items.filter(
    (item) => item.unit === 'semua' || item.unit === unitFilter
  );
}

export interface ScopedSessionAttendance {
  fullRoster: Student[];
  roster: Student[];
  absentEntries: [string, string][];
  hadirCount: number;
  izinCount: number;
  sakitCount: number;
  alfaCount: number;
  isCombined: boolean;
  isUnitScopedCombined: boolean;
  showStudentUnitMarker: boolean;
}

export function getShortStudentUnitLabel(
  unit: Student['unit'] | undefined
): 'Pa' | 'Pi' | '' {
  if (unit === 'putra') return 'Pa';
  if (unit === 'putri') return 'Pi';
  return '';
}

/**
 * Resolves a session's roster, hadir count, and absent entries scoped to the active
 * `unitFilter` purely client-side (0 Firebase reads/writes).
 *
 * - For combined schedules (`schedule.unit === 'semua'`) when `unitFilter` is `'putra'`
 *   or `'putri'`, both the roster and `tidak_hadir` entries are narrowed to students
 *   belonging to `unitFilter`.
 * - For combined schedules under `unitFilter === 'semua'`, all students are shown and
 *   `showStudentUnitMarker` is true so callers can display compact `(Pa)` / `(Pi)` tags.
 * - Single-unit schedules behave unchanged.
 */
export function resolveSessionAttendanceForUnitFilter(params: {
  students: Student[];
  studentMap?: Map<string, Student>;
  activity: Activity | undefined;
  schedule: Schedule;
  log?: AttendanceLog;
  tanggal?: string;
  unitFilter: UnitFilter;
}): ScopedSessionAttendance {
  const {
    students,
    studentMap,
    activity,
    schedule,
    log,
    tanggal,
    unitFilter,
  } = params;

  const lookup =
    studentMap || new Map(students.map((st) => [st.id, st] as const));
  const fullRoster = getStudentsForSchedule(
    students,
    activity,
    schedule,
    tanggal
  );
  const isCombined = schedule.unit === 'semua';
  const isUnitScopedCombined = isCombined && unitFilter !== 'semua';
  const showStudentUnitMarker = isCombined && unitFilter === 'semua';

  const roster = isUnitScopedCombined
    ? fullRoster.filter((st) => st.unit === unitFilter)
    : fullRoster;

  const rawEntries: [string, string][] = log
    ? Object.entries(log.tidak_hadir || {})
    : [];
  const absentEntries = isUnitScopedCombined
    ? rawEntries.filter(([sid]) => lookup.get(sid)?.unit === unitFilter)
    : rawEntries;

  let izinCount = 0;
  let sakitCount = 0;
  let alfaCount = 0;
  for (const [, rawCode] of absentEntries) {
    const code = extractAbsenceCode(rawCode);
    if (code === 'I') izinCount++;
    else if (code === 'S') sakitCount++;
    else if (code === 'A') alfaCount++;
  }

  const hadirCount = Math.max(0, roster.length - absentEntries.length);

  return {
    fullRoster,
    roster,
    absentEntries,
    hadirCount,
    izinCount,
    sakitCount,
    alfaCount,
    isCombined,
    isUnitScopedCombined,
    showStudentUnitMarker,
  };
}

/**
 * Formats clean WhatsApp daily report text ready to copy & paste.
 */
export function buildWhatsAppRekap(params: {
  tanggal: string;
  unitFilter: UnitFilter;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  logsBySchedule: Record<string, AttendanceLog>;
  overrides: ScheduleOverride[];
  activityId?: string;
  targetGroup?: string;
  subjects?: Subject[];
  programs?: Program[];
}): string {
  const {
    tanggal,
    unitFilter,
    activities,
    schedules,
    students,
    users,
    logsBySchedule,
    overrides,
    activityId,
    targetGroup,
    subjects = [],
    programs = [],
  } = params;

  const normalizedActivityId =
    activityId && activityId !== 'semua' ? activityId : '';
  const normalizedTargetGroup =
    targetGroup && targetGroup !== 'semua'
      ? targetGroup.trim().toLowerCase()
      : '';

  const subjectMap = new Map(subjects.map((s) => [s.id, s]));
  const programMap = new Map(programs.map((p) => [p.id, p]));
  const studentMap = new Map(students.map((st) => [st.id, st]));

  const activeSchedules = filterSchedulesByUnit(schedules, unitFilter).filter(
    (s) => {
      if (!isScheduleActiveOnDate(s.hari, tanggal)) return false;
      if (normalizedActivityId && s.activity_id !== normalizedActivityId) {
        return false;
      }
      if (
        normalizedTargetGroup &&
        s.target_grup.trim().toLowerCase() !== normalizedTargetGroup
      ) {
        return false;
      }
      return true;
    }
  );

  // Pre-group usable schedules per activity and sort chronologically by effective start time
  const usableSchedulesByAct = new Map<string, Schedule[]>();
  for (const act of activities) {
    const actSchedules = activeSchedules
      .filter((s) => {
        if (s.activity_id !== act.id) return false;
        return isScheduleUsableOnDate(s, act, logsBySchedule[s.id], tanggal);
      })
      .sort((a, b) => {
        const ta = getEffectiveScheduleStartTime(a, act);
        const tb = getEffectiveScheduleStartTime(b, act);
        if (ta !== tb) return ta.localeCompare(tb);
        return a.target_grup.localeCompare(b.target_grup, 'id', {
          numeric: true,
        });
      });
    if (actSchedules.length > 0) {
      usableSchedulesByAct.set(act.id, actSchedules);
    }
  }

  const sortedActivities = [...activities]
    .filter((act) => usableSchedulesByAct.has(act.id))
    .sort((a, b) => {
      const aSchedules = usableSchedulesByAct.get(a.id) || [];
      const bSchedules = usableSchedulesByAct.get(b.id) || [];
      const aTime = aSchedules[0]
        ? getEffectiveScheduleStartTime(aSchedules[0], a)
        : a.jam_mulai || '99:99';
      const bTime = bSchedules[0]
        ? getEffectiveScheduleStartTime(bSchedules[0], b)
        : b.jam_mulai || '99:99';
      if (aTime !== bTime) return aTime.localeCompare(bTime);
      return a.nama_kegiatan.localeCompare(b.nama_kegiatan, 'id');
    });

  const unitHeading =
    unitFilter === 'semua'
      ? 'Semua Unit (Putra & Putri)'
      : `Unit ${UNIT_LABELS[unitFilter]}`;

  const filterParts: string[] = [];
  if (normalizedActivityId) {
    const matchedAct = activities.find((a) => a.id === normalizedActivityId);
    if (matchedAct) {
      filterParts.push(`Kegiatan: ${matchedAct.nama_kegiatan}`);
    }
  }
  if (normalizedTargetGroup) {
    const matchedLabel =
      activeSchedules[0]?.target_grup || targetGroup?.trim() || '';
    if (matchedLabel) {
      filterParts.push(`Kelompok: ${matchedLabel}`);
    }
  }

  const lines: string[] = [
    `*REKAP ABSENSI SANTRI PONDOK PESANTREN*`,
    `Tanggal: ${formatIndonesianDate(tanggal)}`,
    `Cakupan: ${unitHeading}`,
  ];
  if (filterParts.length > 0) {
    lines.push(`Filter: ${filterParts.join(' · ')}`);
  }
  lines.push(``);

  const globalAllDayOverride = overrides.find(
    (o) =>
      o.tanggal === tanggal &&
      o.activity_id === 'ALL' &&
      (!o.program_id || o.program_id === 'ALL') &&
      (!o.unit ||
        o.unit === 'ALL' ||
        (unitFilter !== 'semua' && o.unit === unitFilter))
  );
  if (globalAllDayOverride) {
    lines.push(`*STATUS: LIBUR PENUH*`);
    lines.push(`Alasan: ${globalAllDayOverride.alasan}`);
    return lines.join('\n');
  }

  let totalSessions = 0;
  let completedSessions = 0;
  let totalAbsent = 0;

  for (const act of sortedActivities) {
    const actSchedules = usableSchedulesByAct.get(act.id) || [];
    if (actSchedules.length === 0) continue;

    const actDisplayTime =
      act.jam_mulai || getEffectiveScheduleStartTime(actSchedules[0], act);
    const allSchedulesOverridden = actSchedules.every((s) =>
      Boolean(findOverrideForSchedule(overrides, tanggal, s, act))
    );
    if (allSchedulesOverridden) {
      const sampleOverride = findOverrideForSchedule(
        overrides,
        tanggal,
        actSchedules[0],
        act
      );
      lines.push(`*${act.nama_kegiatan}* (${actDisplayTime} WIB)`);
      lines.push(`- Diliburkan: ${sampleOverride?.alasan || 'Libur'}`);
      lines.push(``);
      continue;
    }

    const doneCount = actSchedules.filter((s) =>
      Boolean(logsBySchedule[s.id])
    ).length;
    totalSessions += actSchedules.length;
    completedSessions += doneCount;

    lines.push(
      `*${act.nama_kegiatan}* (${actDisplayTime} WIB) — ${doneCount}/${actSchedules.length} Selesai`
    );

    for (const sch of actSchedules) {
      const log = logsBySchedule[sch.id];
      const scoped = resolveSessionAttendanceForUnitFilter({
        students,
        studentMap,
        activity: act,
        schedule: sch,
        log,
        tanggal,
        unitFilter,
      });
      const unitTag = scoped.isUnitScopedCombined
        ? ` [Gabungan · Khusus ${UNIT_LABELS[unitFilter]}]`
        : sch.unit === 'semua'
        ? ' [Gabungan]'
        : unitFilter === 'semua'
        ? ` [${UNIT_LABELS[sch.unit]}]`
        : '';
      const subjectId = log?.subject_id || sch.subject_id;
      const subjectName = subjectId
        ? subjectMap.get(subjectId)?.nama_mapel
        : undefined;
      const subjectTag = subjectName ? ` — ${subjectName}` : '';
      const progId =
        log?.program_id || sch.program_id || inferActivityProgramId(act);
      const prog = programMap.get(progId);
      const sessionWeight = log?.jp_weight || sch.jp_weight || 1;
      const countingMode: CountingMode =
        prog?.counting_mode || (sessionWeight > 1 ? 'per_jp' : 'per_kegiatan');

      const schOverride = findOverrideForSchedule(overrides, tanggal, sch, act);
      if (schOverride) {
        lines.push(
          `• ${sch.target_grup}${subjectTag}${unitTag}: Diliburkan (${schOverride.alasan})`
        );
        continue;
      }

      if (!log) {
        lines.push(
          `• ${sch.target_grup}${subjectTag}${unitTag}: Belum diisi (Guru: ${getUserName(
            users,
            sch.guru_utama_id
          )})`
        );
        continue;
      }

      const { roster, absentEntries, hadirCount } = scoped;
      totalAbsent += absentEntries.length;

      const badalInfo = log.is_pengganti
        ? ` | Pengganti: ${getUserName(users, log.guru_pengisi_id)} (${log.alasan_ganti})`
        : '';

      const catatanInfo = log.catatan?.trim()
        ? ` | Catatan: ${log.catatan.trim()}`
        : '';

      if (absentEntries.length === 0) {
        lines.push(
          `• ${sch.target_grup}${subjectTag}${unitTag}: Hadir semua (${hadirCount}/${roster.length})${badalInfo}${catatanInfo}`
        );
      } else {
        const absentNames = absentEntries
          .map(([sid, code]) => {
            const st = studentMap.get(sid);
            const rawStr = String(code || '');
            const useDetailedLabel =
              countingMode === 'per_jp' ||
              sessionWeight > 1 ||
              rawStr.includes(':');
            const statusDisplay = useDetailedLabel
              ? formatAbsenceBadgeLabel(rawStr, sessionWeight, countingMode)
              : rawStr;
            const unitMarker = scoped.showStudentUnitMarker
              ? getShortStudentUnitLabel(st?.unit)
              : '';
            const nameLabel = `${st ? st.nama : sid}${
              unitMarker ? ` (${unitMarker})` : ''
            }`;
            return `${nameLabel} (${statusDisplay})`;
          })
          .join(', ');
        lines.push(
          `• ${sch.target_grup}${subjectTag}${unitTag}: Hadir ${hadirCount}/${roster.length} | Tidak hadir: ${absentNames}${badalInfo}${catatanInfo}`
        );
      }
    }
    lines.push(``);
  }

  lines.push(
    `*Ringkasan:* ${completedSessions}/${totalSessions} sesi selesai | Total tidak hadir: ${totalAbsent} santri`
  );

  return lines.join('\n');
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function slugifyFilenameSegment(value: string): string {
  const clean = (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'semua';
}

export function downloadCsvFile(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Generates UTF-8 CSV content for Admin Monitoring and Jadwal download (1 row per schedule session).
 */
export function buildAttendanceCsv(params: {
  tanggal: string;
  unitFilter: UnitFilter;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  logsBySchedule: Record<string, AttendanceLog>;
  overrides: ScheduleOverride[];
  scheduleIds?: string[];
  activityId?: string;
  targetGroup?: string;
}): string {
  const {
    tanggal,
    unitFilter,
    activities,
    schedules,
    students,
    users,
    logsBySchedule,
    overrides,
    scheduleIds,
    activityId,
    targetGroup,
  } = params;

  const header = [
    'Tanggal',
    'Kegiatan',
    'Jam Mulai',
    'Unit',
    'Target Grup',
    'Status Sesi',
    'Guru Terjadwal',
    'Guru Pengisi',
    'Badal',
    'Alasan Badal',
    'Total Santri',
    'Hadir',
    'Izin (I)',
    'Sakit (S)',
    'Alfa (A)',
    'Rincian Tidak Hadir',
    'Catatan',
    'Waktu Kirim',
    'Tautan Foto',
  ];

  const rows: string[][] = [header];
  const allowedIdSet =
    Array.isArray(scheduleIds) ? new Set(scheduleIds) : null;
  const normalizedActivityId =
    activityId && activityId !== 'semua' ? activityId : '';
  const normalizedTargetGroup =
    targetGroup && targetGroup !== 'semua'
      ? targetGroup.trim().toLowerCase()
      : '';

  const activeSchedules = filterSchedulesByUnit(schedules, unitFilter).filter((s) => {
    if (!isScheduleActiveOnDate(s.hari, tanggal)) return false;
    if (allowedIdSet && !allowedIdSet.has(s.id)) return false;
    if (normalizedActivityId && s.activity_id !== normalizedActivityId) {
      return false;
    }
    if (
      normalizedTargetGroup &&
      s.target_grup.trim().toLowerCase() !== normalizedTargetGroup
    ) {
      return false;
    }
    return true;
  });

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const studentMap = new Map(students.map((st) => [st.id, st]));
  const sortedSchedules = [...activeSchedules].sort((a, b) => {
    const actA = activityMap.get(a.activity_id);
    const actB = activityMap.get(b.activity_id);
    const timeCmp = getEffectiveScheduleStartTime(a, actA).localeCompare(
      getEffectiveScheduleStartTime(b, actB)
    );
    if (timeCmp !== 0) return timeCmp;
    return a.target_grup.localeCompare(b.target_grup, 'id', { numeric: true });
  });

  for (const sch of sortedSchedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act) continue;
    const log = logsBySchedule[sch.id];
    if (!isScheduleUsableOnDate(sch, act, log, tanggal)) continue;
    const override = findOverrideForSchedule(overrides, tanggal, sch, act);
    const scoped = resolveSessionAttendanceForUnitFilter({
      students,
      studentMap,
      activity: act,
      schedule: sch,
      log,
      tanggal,
      unitFilter,
    });
    const { roster } = scoped;

    let statusSesi = 'Belum Diisi';
    let izin = 0;
    let sakit = 0;
    let alfa = 0;
    let hadir = 0;
    let rincian = '';

    if (override) {
      statusSesi = `Diliburkan: ${override.alasan}`;
    } else if (log) {
      statusSesi = 'Selesai';
      izin = scoped.izinCount;
      sakit = scoped.sakitCount;
      alfa = scoped.alfaCount;
      hadir = scoped.hadirCount;
      rincian = scoped.absentEntries
        .map(([sid, code]) => {
          const st = studentMap.get(sid);
          const unitMarker = scoped.showStudentUnitMarker
            ? getShortStudentUnitLabel(st?.unit)
            : '';
          const nameLabel = `${st ? st.nama : sid}${
            unitMarker ? ` (${unitMarker})` : ''
          }`;
          return `${nameLabel} (${code})`;
        })
        .join('; ');
    }

    const unitLabel = scoped.isUnitScopedCombined
      ? `${UNIT_LABELS[sch.unit]} (Khusus ${UNIT_LABELS[unitFilter]})`
      : UNIT_LABELS[sch.unit];

    const fotoLink =
      log?.foto_url && log.foto_url.startsWith('http')
        ? log.foto_url
        : log?.foto_url
        ? 'Tersimpan Lokal (Base64)'
        : '';

    rows.push([
      tanggal,
      act.nama_kegiatan,
      getEffectiveScheduleStartTime(sch, act),
      unitLabel,
      sch.target_grup,
      statusSesi,
      getUserName(users, sch.guru_utama_id),
      log ? getUserName(users, log.guru_pengisi_id) : '-',
      log?.is_pengganti ? 'Ya' : 'Tidak',
      log?.alasan_ganti || '',
      String(roster.length),
      log ? String(hadir) : '-',
      log ? String(izin) : '-',
      log ? String(sakit) : '-',
      log ? String(alfa) : '-',
      rincian,
      log?.catatan || '',
      log?.waktu_kirim || '',
      fotoLink,
    ]);
  }

  return '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

/**
 * Generates a UTF-8 CSV (19 standard columns matching Admin Monitoring export)
 * from locally queued offline attendance items without modifying the queue.
 */
export function buildPendingQueueCsv(params: {
  pendingItems: PendingAttendanceItem[];
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
}): string {
  const { pendingItems, activities, schedules, students, users } = params;

  const header = [
    'Tanggal',
    'Kegiatan',
    'Jam Mulai',
    'Unit',
    'Target Grup',
    'Status Sesi',
    'Guru Terjadwal',
    'Guru Pengisi',
    'Badal',
    'Alasan Badal',
    'Total Santri',
    'Hadir',
    'Izin (I)',
    'Sakit (S)',
    'Alfa (A)',
    'Rincian Tidak Hadir',
    'Catatan',
    'Waktu Kirim',
    'Tautan Foto',
  ];

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));
  const studentMap = new Map(students.map((st) => [st.id, st]));

  const sortedItems = [...pendingItems].sort((a, b) => {
    const dateCmp = a.payload.tanggal.localeCompare(b.payload.tanggal);
    if (dateCmp !== 0) return dateCmp;
    const jamA = activityMap.get(a.payload.activity_id)?.jam_mulai || '';
    const jamB = activityMap.get(b.payload.activity_id)?.jam_mulai || '';
    const jamCmp = jamA.localeCompare(jamB);
    if (jamCmp !== 0) return jamCmp;
    return a.queuedAt.localeCompare(b.queuedAt);
  });

  const rows: string[][] = [header];

  for (const item of sortedItems) {
    const p = item.payload;
    const act = activityMap.get(p.activity_id);
    const sch = scheduleMap.get(p.schedule_id);
    const roster = act && sch ? getStudentsForSchedule(students, act, sch) : [];

    const entries = Object.entries(p.tidak_hadir || {});
    let izin = 0;
    let sakit = 0;
    let alfa = 0;
    for (const [, rawCode] of entries) {
      const code = extractAbsenceCode(rawCode);
      if (code === 'I') izin++;
      else if (code === 'S') sakit++;
      else if (code === 'A') alfa++;
    }

    const totalSantri = roster.length;
    const hadir = Math.max(0, totalSantri - entries.length);
    const rincian = entries
      .map(([sid, code]) => {
        const st = studentMap.get(sid);
        return `${st ? st.nama : sid} (${code})`;
      })
      .join('; ');

    const resolvedUnit = p.unit || sch?.unit || 'putra';
    const fotoLink =
      p.foto_url && p.foto_url.startsWith('http') ? p.foto_url : '-';

    rows.push([
      p.tanggal,
      act?.nama_kegiatan || item.activityName || p.activity_id,
      act?.jam_mulai || '',
      UNIT_LABELS[resolvedUnit],
      p.target_grup,
      'Selesai',
      getUserName(users, p.guru_terjadwal_id),
      p.guru_pengisi_nama || getUserName(users, p.guru_pengisi_id),
      p.is_pengganti ? 'Ya' : 'Tidak',
      p.is_pengganti ? p.alasan_ganti || '' : '',
      String(totalSantri),
      String(hadir),
      String(izin),
      String(sakit),
      String(alfa),
      rincian,
      p.catatan || '',
      p.waktu_kirim || item.queuedAt || '',
      fotoLink,
    ]);
  }

  return '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result.map((c) => c.replace(/^"|"$/g, '').trim());
}

/**
 * Derives a deterministic 4-digit fallback PIN from a student's NIS
 * (last 4 digits zero-padded, e.g. "001" -> "0001", "2025011" -> "5011").
 */
export function deriveDefaultPinWali(nis: string): string {
  const clean = (nis || '').trim();
  const digitsOnly = clean.replace(/\D/g, '');
  const source = digitsOnly || clean;
  if (!source) return '0000';
  return source.slice(-4).padStart(4, '0');
}

/**
 * Normalizes a 4-digit pin_wali string, falling back to the last 4 digits of NIS if blank.
 */
export function normalizePinWali(
  rawPin: string | undefined,
  nis: string
): string {
  const cleanPin = (rawPin || '').trim();
  if (!cleanPin) return deriveDefaultPinWali(nis);
  const digits = cleanPin.replace(/\D/g, '');
  if (digits.length >= 4) return digits.slice(0, 4);
  if (digits.length > 0) return digits.padStart(4, '0');
  return deriveDefaultPinWali(nis);
}

/**
 * Parses CSV bulk student import:
 * - Standard 6-7 columns: NIS,Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit[,PinWali]
 * - Rekap CSV format: NIS,Nama Santri,Kelas Formal,Madrasah Diniyyah,Kelompok Belajar,Hadir,Izin,... (extra stats ignored, Unit defaults to putra)
 * - Legacy 5-6 columns: Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit[,PinWali]
 */
export function parseStudentsCsv(csvText: string): {
  parsed: Student[];
  errors: string[];
} {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const lines = cleanText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const parsed: Student[] = [];
  const errors: string[] = [];
  let hasNisColumn: boolean | null = null;
  let colMap: {
    nis: number;
    nama: number;
    formal: number;
    madin: number;
    kelompok: number;
    unit: number;
    pin: number;
  } | null = null;

  lines.forEach((line, idx) => {
    // Support comma, semicolon, and tab delimiters
    const delimiter =
      line.includes(';') && !line.includes(',')
        ? ';'
        : line.includes('\t') && !line.includes(',')
        ? '\t'
        : ',';
    const cols = splitCsvLine(line, delimiter);
    const lowerCols = cols.map((c) => c.toLowerCase());

    // Detect and skip header row automatically
    const c0 = lowerCols[0] || '';
    const c1 = lowerCols[1] || '';
    if (
      idx === 0 &&
      ((c0.includes('nis') && c1.includes('nama')) ||
        (c0.includes('nama') && c1.includes('kelas')))
    ) {
      hasNisColumn = c0.includes('nis');
      const findCol = (matcher: (h: string) => boolean) =>
        lowerCols.findIndex(matcher);

      const nisIdx = findCol((h) => h === 'nis' || h.includes('nis'));
      const namaIdx = findCol((h) => h.includes('nama'));
      const formalIdx = findCol((h) => h.includes('formal'));
      const madinIdx = findCol(
        (h) => h.includes('madin') || h.includes('diniyyah') || h.includes('diniyah')
      );
      const kelompokIdx = findCol(
        (h) => h.includes('kelompok') || h.includes('halaqah') || h.includes('grup')
      );
      const unitIdx = findCol((h) => h === 'unit' || h.includes('unit'));
      const pinIdx = findCol(
        (h) =>
          h === 'pinwali' ||
          h === 'pin_wali' ||
          h === 'pin' ||
          h.includes('pin')
      );

      colMap = {
        nis: nisIdx,
        nama: namaIdx >= 0 ? namaIdx : hasNisColumn ? 1 : 0,
        formal: formalIdx >= 0 ? formalIdx : hasNisColumn ? 2 : 1,
        madin: madinIdx >= 0 ? madinIdx : hasNisColumn ? 3 : 2,
        kelompok: kelompokIdx >= 0 ? kelompokIdx : hasNisColumn ? 4 : 3,
        unit: unitIdx,
        pin: pinIdx,
      };
      return;
    }

    if (colMap) {
      const nama = (cols[colMap.nama] || '').trim();
      if (!nama) {
        errors.push(`Baris ${idx + 1}: nama santri kosong (${line})`);
        return;
      }
      const resolvedNis =
        (colMap.nis >= 0 ? (cols[colMap.nis] || '').trim() : '') ||
        `2025${String(idx + 1).padStart(3, '0')}`;
      const rawUnit =
        colMap.unit >= 0 ? (cols[colMap.unit] || '').toLowerCase() : 'putra';
      const unit: UnitType = rawUnit.includes('putri') ? 'putri' : 'putra';
      const rawPin = colMap.pin >= 0 ? (cols[colMap.pin] || '').trim() : '';

      parsed.push({
        id: `s-${Date.now().toString(36)}-${idx}-${Math.random()
          .toString(36)
          .slice(2, 5)}`,
        nis: resolvedNis,
        pin_wali: normalizePinWali(rawPin, resolvedNis),
        nama,
        kelas_formal: (cols[colMap.formal] || '').trim() || '-',
        kelas_madin: (cols[colMap.madin] || '').trim() || '-',
        kelompok_belajar: (cols[colMap.kelompok] || '').trim() || '-',
        unit,
        status_aktif: true,
      });
      return;
    }

    // Headerless fallback
    const useNis = hasNisColumn !== null ? hasNisColumn : cols.length >= 6;

    if (useNis) {
      if (cols.length < 5 || !cols[1]) {
        errors.push(`Baris ${idx + 1}: format tidak lengkap (${line})`);
        return;
      }
      const resolvedNis = cols[0] || `2025${String(idx + 1).padStart(3, '0')}`;
      const rawCol5 = (cols[5] || '').trim().toLowerCase();
      const isUnitValue =
        rawCol5.includes('putra') || rawCol5.includes('putri');
      const unit: UnitType =
        isUnitValue && rawCol5.includes('putri') ? 'putri' : 'putra';
      const rawPin =
        isUnitValue && cols.length >= 7 ? (cols[6] || '').trim() : '';
      parsed.push({
        id: `s-${Date.now().toString(36)}-${idx}-${Math.random()
          .toString(36)
          .slice(2, 5)}`,
        nis: resolvedNis,
        pin_wali: normalizePinWali(rawPin, resolvedNis),
        nama: cols[1],
        kelas_formal: cols[2] || '-',
        kelas_madin: cols[3] || '-',
        kelompok_belajar: cols[4] || '-',
        unit,
        status_aktif: true,
      });
    } else {
      if (cols.length < 4 || !cols[0]) {
        errors.push(`Baris ${idx + 1}: format tidak lengkap (${line})`);
        return;
      }
      const resolvedNis = `2025${String(idx + 1).padStart(3, '0')}`;
      const rawUnit = (cols[4] || 'putra').toLowerCase();
      const unit: UnitType = rawUnit.includes('putri') ? 'putri' : 'putra';
      const rawPin = cols.length >= 6 ? (cols[5] || '').trim() : '';
      parsed.push({
        id: `s-${Date.now().toString(36)}-${idx}-${Math.random()
          .toString(36)
          .slice(2, 5)}`,
        nis: resolvedNis,
        pin_wali: normalizePinWali(rawPin, resolvedNis),
        nama: cols[0],
        kelas_formal: cols[1] || '-',
        kelas_madin: cols[2] || '-',
        kelompok_belajar: cols[3] || '-',
        unit,
        status_aktif: true,
      });
    }
  });

  return { parsed, errors };
}

/**
 * Generates UTF-8 CSV (with BOM for Excel) matching the exact 7-column student
 * import schema: NIS,Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit,PinWali.
 */
export function buildStudentsCsv(students: Student[]): string {
  const headers = [
    'NIS',
    'Nama',
    'KelasFormal',
    'KelasMadin',
    'KelompokBelajar',
    'Unit',
    'PinWali',
  ];

  const rows: (string | number)[][] = students.map((s) => {
    const nis = (s.nis || '').trim();
    const pinWali = (s.pin_wali || '').trim() || deriveDefaultPinWali(nis);
    return [
      nis,
      (s.nama || '').trim(),
      (s.kelas_formal || '-').trim() || '-',
      (s.kelas_madin || '-').trim() || '-',
      (s.kelompok_belajar || '-').trim() || '-',
      s.unit || 'putra',
      pinWali,
    ];
  });

  const csvLines = [headers, ...rows].map((row) =>
    row.map(escapeCsvCell).join(',')
  );
  return '\uFEFF' + csvLines.join('\n');
}

export interface StudentDisciplineStats {
  percentage: number | null;
  predikat:
    | 'Sangat Baik'
    | 'Baik'
    | 'Cukup'
    | 'Perlu Pembinaan'
    | 'Sangat Perlu Pembinaan'
    | 'Belum ada data bulan ini'
    | 'Belum ada data pada periode ini';
  tone: 'emerald' | 'sky' | 'amber' | 'orange' | 'rose' | 'slate';
  totalSessions: number;
  hadirCount: number;
  absentCount: number;
  alpha: number;
  izin: number;
  sakit: number;
}

/**
 * Weighted discipline calculation constants, 5-tier thresholds, and helpers (zero extra Firestore reads).
 */
export const DISCIPLINE_WEIGHTS = {
  A: 1,
  I: 0.25,
  S: 0,
} as const;

export const DISCIPLINE_THRESHOLDS = {
  sangatBaik: 95,
  baik: 90,
  cukup: 80,
  perluPembinaan: 70,
} as const;

export const DISCIPLINE_WEIGHT_NOTE =
  'Bobot pengurangan: Alfa 1 · Izin 0,25 · Sakit 0 (tidak mengurangi)';

export const DISCIPLINE_CATEGORY_NOTE =
  'Kategori: Sangat Baik ≥95% · Baik 90–94,9% · Cukup 80–89,9% · Perlu Pembinaan 70–79,9% · Sangat Perlu Pembinaan <70%';

export function getDisciplinePercentageColorClass(
  percentage: number | null
): string {
  if (percentage === null) return 'text-slate-400';
  if (percentage >= DISCIPLINE_THRESHOLDS.sangatBaik) return 'text-emerald-700';
  if (percentage >= DISCIPLINE_THRESHOLDS.baik) return 'text-sky-700';
  if (percentage >= DISCIPLINE_THRESHOLDS.cukup) return 'text-amber-700';
  if (percentage >= DISCIPLINE_THRESHOLDS.perluPembinaan) return 'text-orange-700';
  return 'text-rose-700';
}

/**
 * Computes weighted discipline percentage, 5-tier predikat, and color tone:
 * - Hadir / Belum Diabsen: 0 penalty
 * - Sakit (S): 0 penalty (udzur, does not penalize discipline score)
 * - Izin (I): 0.25 penalty (4x Izin = 1x Alfa)
 * - Alfa (A): 1.0 penalty (full penalty)
 * Thresholds: >=95 Sangat Baik, 90-94.9 Baik, 80-89.9 Cukup, 70-79.9 Perlu Pembinaan, <70 Sangat Perlu Pembinaan
 */
export function computeWeightedDisciplineScore(params: {
  totalSessions: number;
  alpha: number;
  izin: number;
  sakit: number;
}): {
  percentage: number | null;
  predikat: StudentDisciplineStats['predikat'];
  tone: StudentDisciplineStats['tone'];
} {
  const { totalSessions, alpha, izin, sakit } = params;
  if (totalSessions <= 0) {
    return {
      percentage: null,
      predikat: 'Belum ada data bulan ini',
      tone: 'slate',
    };
  }

  const weightedPenalty =
    alpha * DISCIPLINE_WEIGHTS.A +
    izin * DISCIPLINE_WEIGHTS.I +
    sakit * DISCIPLINE_WEIGHTS.S;
  const effectiveScore = Math.max(0, totalSessions - weightedPenalty);
  const percentage = Math.min(
    100,
    Math.max(0, Math.round((effectiveScore / totalSessions) * 1000) / 10)
  );

  let predikat: StudentDisciplineStats['predikat'] = 'Sangat Perlu Pembinaan';
  let tone: StudentDisciplineStats['tone'] = 'rose';
  if (percentage >= DISCIPLINE_THRESHOLDS.sangatBaik) {
    predikat = 'Sangat Baik';
    tone = 'emerald';
  } else if (percentage >= DISCIPLINE_THRESHOLDS.baik) {
    predikat = 'Baik';
    tone = 'sky';
  } else if (percentage >= DISCIPLINE_THRESHOLDS.cukup) {
    predikat = 'Cukup';
    tone = 'amber';
  } else if (percentage >= DISCIPLINE_THRESHOLDS.perluPembinaan) {
    predikat = 'Perlu Pembinaan';
    tone = 'orange';
  }

  return { percentage, predikat, tone };
}

export function calculateStudentDisciplineStats(params: {
  student: Student;
  logs: AttendanceLog[];
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  period: 'bulan_ini' | 'semua';
  startDate?: string;
  endDate?: string;
  today?: string;
  maxDate?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
}): StudentDisciplineStats {
  const {
    student,
    logs,
    activities,
    schedules,
    overrides,
    period,
    startDate,
    endDate,
    today,
    maxDate,
    currentTime,
    todayLogsBySchedule,
  } = params;

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();
  const currentMonth = getLocalMonthFolder(todayStr);

  const hasExplicitRange = Boolean(startDate && endDate);
  let effectiveEndStr =
    maxDate && maxDate < todayStr ? maxDate : todayStr;
  if (hasExplicitRange && endDate && endDate < effectiveEndStr) {
    effectiveEndStr = endDate;
  }

  let alpha = 0;
  let izin = 0;
  let sakit = 0;
  let minLogDate = `${currentMonth}-01`;
  const absentTodayScheduleIds = new Set<string>();

  for (const log of logs) {
    const code = extractAbsenceCode(log.tidak_hadir?.[student.id]);
    if (!code) continue;
    if (log.tanggal && log.tanggal > effectiveEndStr) {
      continue;
    }
    if (hasExplicitRange && startDate) {
      if (!log.tanggal || log.tanggal < startDate) {
        continue;
      }
    } else if (period === 'bulan_ini' && !log.tanggal.startsWith(currentMonth)) {
      continue;
    }
    if (code === 'A') alpha++;
    else if (code === 'I') izin++;
    else if (code === 'S') sakit++;

    if (log.tanggal && log.tanggal < minLogDate) {
      minLogDate = log.tanggal;
    }
    if (log.tanggal === todayStr) {
      absentTodayScheduleIds.add(log.schedule_id);
    }
  }

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const matchingSchedules: Array<{ sch: Schedule; act: Activity }> = [];

  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act) continue;
    if (getStudentsForSchedule([student], act, sch).length > 0) {
      matchingSchedules.push({ sch, act });
    }
  }

  const monthStart = `${currentMonth}-01`;
  let startDateStr = hasExplicitRange && startDate ? startDate : monthStart;
  if (!hasExplicitRange && period === 'semua' && minLogDate < monthStart) {
    startDateStr = minLogDate;
  }

  let scheduledSessions = 0;

  if (startDateStr <= effectiveEndStr) {
    const endDateObj = parseLocalDate(effectiveEndStr);
    const maxLookback = parseLocalDate(effectiveEndStr);
    maxLookback.setDate(maxLookback.getDate() - 730);

    let cursor = parseLocalDate(startDateStr);
    if (cursor < maxLookback) {
      cursor = maxLookback;
    }

    while (cursor <= endDateObj) {
      const dateStr = getLocalDateString(cursor);
      if (isStudentActiveOnDate(student, dateStr)) {
        for (const { sch, act } of matchingSchedules) {
          if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
          if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

          if (dateStr === todayStr && !maxDate) {
            const alreadyLoggedToday =
              absentTodayScheduleIds.has(sch.id) ||
              Boolean(todayLogsBySchedule?.[sch.id]);
            const effectiveTime = getEffectiveScheduleStartTime(sch, act);
            if (!alreadyLoggedToday && effectiveTime > nowTime) {
              continue;
            }
          }
          scheduledSessions++;
        }
      }
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  const absentCount = alpha + izin + sakit;
  const totalSessions = Math.max(scheduledSessions, absentCount);
  const hadirCount = Math.max(0, totalSessions - absentCount);

  if (totalSessions === 0) {
    return {
      percentage: null,
      predikat: hasExplicitRange
        ? 'Belum ada data pada periode ini'
        : 'Belum ada data bulan ini',
      tone: 'slate',
      totalSessions: 0,
      hadirCount: 0,
      absentCount: 0,
      alpha: 0,
      izin: 0,
      sakit: 0,
    };
  }

  const { percentage, predikat, tone } = computeWeightedDisciplineScore({
    totalSessions,
    alpha,
    izin,
    sakit,
  });

  return {
    percentage,
    predikat,
    tone,
    totalSessions,
    hadirCount,
    absentCount,
    alpha,
    izin,
    sakit,
  };
}

/**
 * Batch-computes current-month discipline stats for an entire student roster
 * using the 1-document monthly recap (0 extra Firestore reads), guaranteeing
 * 100% numeric parity with calculateStudentDisciplineStats(..., period: 'bulan_ini').
 */
export function calculateMonthlyDisciplineMap(params: {
  students: Student[];
  recapLogs: Record<string, MonthlyRecapEntry>;
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  startDate?: string;
  endDate?: string;
  today?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
}): Map<string, StudentDisciplineStats> {
  const {
    students,
    recapLogs,
    activities,
    schedules,
    overrides,
    startDate,
    endDate,
    today,
    currentTime,
    todayLogsBySchedule,
  } = params;

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();
  const currentMonth = getLocalMonthFolder(todayStr);
  const hasExplicitRange = Boolean(startDate && endDate);
  const rangeStart = startDate || `${currentMonth}-01`;
  const effectiveEndStr =
    endDate && endDate < todayStr ? endDate : todayStr;

  // 1. Aggregate absences per student in O(logs)
  const absenceByStudent = new Map<
    string,
    { alpha: number; izin: number; sakit: number; absentTodaySchedules: Set<string> }
  >();

  for (const entry of Object.values(recapLogs)) {
    if (!entry || !entry.t) continue;
    if (entry.t < rangeStart || entry.t > effectiveEndStr) continue;
    if (!entry.n) continue;
    for (const [studentId, rawCode] of Object.entries(entry.n)) {
      const code = extractAbsenceCode(rawCode);
      if (!code) continue;
      let bucket = absenceByStudent.get(studentId);
      if (!bucket) {
        bucket = {
          alpha: 0,
          izin: 0,
          sakit: 0,
          absentTodaySchedules: new Set(),
        };
        absenceByStudent.set(studentId, bucket);
      }
      if (code === 'A') bucket.alpha++;
      else if (code === 'I') bucket.izin++;
      else if (code === 'S') bucket.sakit++;

      if (entry.t === todayStr && entry.s) {
        bucket.absentTodaySchedules.add(entry.s);
      }
    }
  }

  // 2. Precompute active session count per schedule in O(days * schedules)
  const activityMap = new Map(activities.map((a) => [a.id, a]));

  const rangeDates: string[] = [];
  if (rangeStart <= effectiveEndStr) {
    const endDateObj = parseLocalDate(effectiveEndStr);
    const maxLookback = parseLocalDate(effectiveEndStr);
    maxLookback.setDate(maxLookback.getDate() - 730);
    let cursor = parseLocalDate(rangeStart);
    if (cursor < maxLookback) {
      cursor = maxLookback;
    }
    while (cursor <= endDateObj) {
      rangeDates.push(getLocalDateString(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  const enrichedSchedules: Array<{
    sch: Schedule;
    targetField: Activity['tipe_target'];
    normalizedTarget: string;
    programId: string;
    dueSessions: number;
    dueDates: string[];
    hasFutureTodaySession: boolean;
  }> = [];

  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act || act.aktif === false) continue;
    if (sch.aktif === false && !(sch.berlaku_sampai || '').trim()) continue;

    let dueSessions = 0;
    const dueDates: string[] = [];
    let hasFutureTodaySession = false;
    const effectiveTime = getEffectiveScheduleStartTime(sch, act);

    for (const dateStr of rangeDates) {
      if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
      if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

      if (dateStr === todayStr && effectiveTime > nowTime) {
        const loggedEarlyToday =
          todayLogsBySchedule?.[sch.id]?.tanggal === todayStr;
        if (!loggedEarlyToday) {
          hasFutureTodaySession = true;
          continue;
        }
      }
      dueSessions++;
      dueDates.push(dateStr);
    }

    enrichedSchedules.push({
      sch,
      targetField:
        sch.target_category_id || act.target_category_id || act.tipe_target,
      normalizedTarget: sch.target_grup.trim().toLowerCase(),
      programId: sch.program_id || inferActivityProgramId(act),
      dueSessions,
      dueDates,
      hasFutureTodaySession,
    });
  }

  // 3. Compute stats per student using precomputed schedule counts (with exact per-date check for mid-range boyong/lulus)
  const result = new Map<string, StudentDisciplineStats>();
  const firstRangeDate = rangeDates[0] || effectiveEndStr;
  const lastRangeDate = rangeDates[rangeDates.length - 1] || effectiveEndStr;

  for (const student of students) {
    const bucket = absenceByStudent.get(student.id);
    const alpha = bucket?.alpha || 0;
    const izin = bucket?.izin || 0;
    const sakit = bucket?.sakit || 0;
    const absentTodaySchedules = bucket?.absentTodaySchedules;

    const activeAtStart = isStudentActiveOnDate(student, firstRangeDate);
    const activeAtEnd = isStudentActiveOnDate(student, lastRangeDate);
    const isFullRangeActive = activeAtStart && activeAtEnd;
    const isMidRangeDeactivated = activeAtStart && !activeAtEnd;

    let scheduledSessions = 0;
    if (isFullRangeActive || isMidRangeDeactivated) {
      for (const item of enrichedSchedules) {
        if (item.sch.unit !== 'semua' && student.unit !== item.sch.unit) {
          continue;
        }
        if (
          !matchesStudentGroup(
            student,
            item.targetField,
            item.normalizedTarget,
            item.programId
          )
        ) {
          continue;
        }

        if (isFullRangeActive) {
          scheduledSessions += item.dueSessions;
          if (
            item.hasFutureTodaySession &&
            absentTodaySchedules?.has(item.sch.id)
          ) {
            scheduledSessions += 1;
          }
        } else {
          for (const dateStr of item.dueDates) {
            if (isStudentActiveOnDate(student, dateStr)) {
              scheduledSessions += 1;
            }
          }
          if (
            item.hasFutureTodaySession &&
            isStudentActiveOnDate(student, todayStr) &&
            absentTodaySchedules?.has(item.sch.id)
          ) {
            scheduledSessions += 1;
          }
        }
      }
    }

    const absentCount = alpha + izin + sakit;
    const totalSessions = Math.max(scheduledSessions, absentCount);
    const hadirCount = Math.max(0, totalSessions - absentCount);

    if (totalSessions === 0) {
      result.set(student.id, {
        percentage: null,
        predikat: hasExplicitRange
          ? 'Belum ada data pada periode ini'
          : 'Belum ada data bulan ini',
        tone: 'slate',
        totalSessions: 0,
        hadirCount: 0,
        absentCount: 0,
        alpha: 0,
        izin: 0,
        sakit: 0,
      });
      continue;
    }

    const { percentage, predikat, tone } = computeWeightedDisciplineScore({
      totalSessions,
      alpha,
      izin,
      sakit,
    });

    result.set(student.id, {
      percentage,
      predikat,
      tone,
      totalSessions,
      hadirCount,
      absentCount,
      alpha,
      izin,
      sakit,
    });
  }

  return result;
}

/**
 * Formats a neat WhatsApp discipline summary report for a single student
 * ready to send to Wali Santri or Pengurus.
 */
export function buildStudentDisciplineWhatsApp(params: {
  student: Student;
  periodLabel: string;
  logs: AttendanceLog[];
  activities: Activity[];
  users: UserProfile[];
  stats?: StudentDisciplineStats;
  combinedDiscipline?: StudentCombinedDisciplineResult;
  pillarDiscipline?: StudentPillarCombinedResult;
  selectedProgramId?: string;
  scoreSettings?: ScoreSettings;
  schedules?: Schedule[];
  subjects?: Subject[];
  programs?: Program[];
}): string {
  const {
    student,
    periodLabel,
    logs,
    activities,
    users,
    stats,
    combinedDiscipline,
    pillarDiscipline,
    selectedProgramId,
    scoreSettings,
    schedules = [],
    subjects = [],
    programs = [],
  } = params;
  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s]));
  const programMap = new Map(programs.map((p) => [p.id, p]));
  if (combinedDiscipline) {
    for (const pStats of combinedDiscipline.allPrograms) {
      if (!programMap.has(pStats.program.id)) {
        programMap.set(pStats.program.id, pStats.program);
      }
    }
  }

  let logAlpha = 0;
  let logIzin = 0;
  let logSakit = 0;

  const detailLines: string[] = [];

  for (const log of logs) {
    const rawCode = log.tidak_hadir?.[student.id];
    const code = extractAbsenceCode(rawCode);
    if (!code) continue;
    if (code === 'A') logAlpha++;
    else if (code === 'I') logIzin++;
    else if (code === 'S') logSakit++;

    const act = activityMap.get(log.activity_id);
    const sch = scheduleMap.get(log.schedule_id);
    const subjectId = log.subject_id || sch?.subject_id;
    const subjectName = subjectId
      ? subjectMap.get(subjectId)?.nama_mapel
      : undefined;
    const actBaseName = act ? act.nama_kegiatan : log.activity_id;
    const actName = subjectName
      ? `${subjectName} — ${actBaseName}`
      : actBaseName;
    const progId =
      log.program_id ||
      sch?.program_id ||
      (act ? inferActivityProgramId(act) : '');
    const prog = progId ? programMap.get(progId) : undefined;
    const fallbackW = act ? getActivityDefaultWeight(act, scoreSettings) : 1;
    const sessionWeight = resolveWeightPositive(
      log.jp_weight ?? sch?.jp_weight,
      fallbackW
    );
    const countingMode: CountingMode =
      prog?.counting_mode || 'per_kegiatan';
    const statusLabel = formatAbsenceBadgeLabel(
      rawCode,
      sessionWeight,
      countingMode
    );
    const teacherName = getUserName(users, log.guru_pengisi_id);
    detailLines.push(
      `• ${formatIndonesianDate(log.tanggal)} — ${actName}: *${statusLabel}* (Pengisi: ${teacherName})`
    );
  }

  const activeProgramStats =
    combinedDiscipline && selectedProgramId && selectedProgramId !== 'semua'
      ? combinedDiscipline.allPrograms.find(
          (p) => p.program.id === selectedProgramId
        ) || null
      : null;

  const formatScoreText = (val: number) =>
    `${val.toFixed(1).replace(/\.0$/, '')}%`;

  const weightNote = scoreSettings
    ? `Bobot pengurangan: Alfa ${scoreSettings.penalti_alfa} · Izin ${String(
        scoreSettings.penalti_izin
      ).replace('.', ',')} · Sakit ${String(scoreSettings.penalti_sakit).replace(
        '.',
        ','
      )}`
    : DISCIPLINE_WEIGHT_NOTE;

  const lines: string[] = [
    `*LAPORAN KEDISIPLINAN SANTRI*`,
    `Nama: *${student.nama}*`,
    `NIS: ${student.nis || '-'}`,
    `Unit: ${UNIT_LABELS[student.unit]}`,
    `Kelas Formal: ${student.kelas_formal} | Kelas Madin: ${student.kelas_madin}`,
    `Kelompok Belajar: ${student.kelompok_belajar}`,
    `Periode: ${periodLabel}`,
  ];

  let summaryAlpha = logAlpha;
  let summaryIzin = logIzin;
  let summarySakit = logSakit;
  let summaryUnit = 'bobot';

  if (activeProgramStats) {
    const isSakitOnly =
      activeProgramStats.score === 100 &&
      activeProgramStats.alfaWeight === 0 &&
      activeProgramStats.izinWeight === 0 &&
      activeProgramStats.sakitWeight > 0;
    lines.push(`Lembaga: ${activeProgramStats.program.nama}`);
    lines.push(
      activeProgramStats.score === null ||
        !Number.isFinite(activeProgramStats.score)
        ? `Skor Kedisiplinan: *— (${activeProgramStats.predikat})*`
        : `Skor Kedisiplinan: *${formatScoreText(activeProgramStats.score)} (${
            isSakitOnly ? 'Udzur Sakit' : activeProgramStats.predikat
          })* — Hadir ${activeProgramStats.hadirWeight} dari ${activeProgramStats.totalWeight} ${activeProgramStats.unitLabel}`
    );
    lines.push(`_${weightNote}_`);
    summaryAlpha = activeProgramStats.alfaWeight;
    summaryIzin = activeProgramStats.izinWeight;
    summarySakit = activeProgramStats.sakitWeight;
    summaryUnit = activeProgramStats.unitLabel;
  } else if (
    pillarDiscipline &&
    pillarDiscipline.followedPillars.length > 0
  ) {
    const followed = pillarDiscipline.followedPillars;
    const predikatLabel = pillarDiscipline.isSakitOnlyPerfect
      ? `${pillarDiscipline.predikat} · Udzur Sakit`
      : pillarDiscipline.predikat;

    lines.push(
      pillarDiscipline.combinedScore === null ||
        !Number.isFinite(pillarDiscipline.combinedScore)
        ? `Skor Kedisiplinan Gabungan: *— (${predikatLabel})*`
        : `Skor Kedisiplinan Gabungan: *${formatScoreText(
            pillarDiscipline.combinedScore
          )} (${predikatLabel})* — Rata-rata terbobot ${followed.length} pilar`
    );
    if (pillarDiscipline.alfaBrakeTriggered) {
      lines.push(
        `⚠️ _Rem Batas Alfa aktif pada: ${pillarDiscipline.alfaBrakePillarNames.join(', ')}_`
      );
    }
    if (pillarDiscipline.hasPillarWarning) {
      lines.push(
        `⚠️ _Perlu perhatian (<${pillarDiscipline.warningThreshold}%): ${pillarDiscipline.warningPillarNames.join(', ')}_`
      );
    }
    lines.push(`_${weightNote}_`);

    lines.push(``, `*Rincian per Pilar:*`);
    for (const fp of followed) {
      const scText =
        fp.score === null || !Number.isFinite(fp.score)
          ? '—'
          : formatScoreText(fp.score);
      const flags: string[] = [];
      if (fp.alfaBrakeTriggered) flags.push('Batas Alfa');
      else if (fp.isBelowWarning) flags.push(`<${pillarDiscipline.warningThreshold}%`);
      const flagSuffix = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
      lines.push(
        `- ${fp.pillar.nama} (${fp.pillar.bobot}%): *${scText}* (${fp.predikat})${flagSuffix} · Hadir ${fp.hadirWeight}/${fp.totalWeight} (A:${fp.alfaWeight} I:${fp.izinWeight} S:${fp.sakitWeight})`
      );
    }

    summaryAlpha = pillarDiscipline.alfaWeight;
    summaryIzin = pillarDiscipline.izinWeight;
    summarySakit = pillarDiscipline.sakitWeight;
    summaryUnit = 'bobot';
  } else if (
    combinedDiscipline &&
    combinedDiscipline.followedPrograms.length > 0
  ) {
    const followed = combinedDiscipline.followedPrograms;
    const onlyProg = followed.length === 1 ? followed[0] : null;
    const allSameUnit = followed.every(
      (p) => p.unitLabel === followed[0].unitLabel
    );

    if (onlyProg) {
      lines.push(
        onlyProg.score === null || !Number.isFinite(onlyProg.score)
          ? `Skor Kedisiplinan: *— (${onlyProg.predikat})*`
          : `Skor Kedisiplinan: *${formatScoreText(onlyProg.score)} (${onlyProg.predikat})* — Hadir ${onlyProg.hadirWeight} dari ${onlyProg.totalWeight} ${onlyProg.unitLabel}`
      );
    } else {
      lines.push(
        combinedDiscipline.combinedScore === null ||
          !Number.isFinite(combinedDiscipline.combinedScore)
          ? `Skor Kedisiplinan Gabungan: *— (${combinedDiscipline.predikat})*`
          : `Skor Kedisiplinan Gabungan: *${formatScoreText(combinedDiscipline.combinedScore)} (${combinedDiscipline.predikat})* — Rata-rata terbobot ${followed.length} program`
      );
    }
    lines.push(`_${weightNote}_`);

    if (followed.length > 1) {
      lines.push(``, `*Rincian per Program:*`);
      for (const fp of followed) {
        const scText =
          fp.score === null || !Number.isFinite(fp.score)
            ? '—'
            : formatScoreText(fp.score);
        lines.push(
          `- ${fp.program.nama}: *${scText}* (${fp.predikat}) · Hadir ${fp.hadirWeight}/${fp.totalWeight} ${fp.unitLabel} (A:${fp.alfaWeight} I:${fp.izinWeight} S:${fp.sakitWeight})`
        );
      }
    }

    summaryAlpha = followed.reduce((acc, p) => acc + p.alfaWeight, 0);
    summaryIzin = followed.reduce((acc, p) => acc + p.izinWeight, 0);
    summarySakit = followed.reduce((acc, p) => acc + p.sakitWeight, 0);
    summaryUnit = onlyProg
      ? onlyProg.unitLabel
      : allSameUnit
      ? followed[0].unitLabel
      : 'bobot';
  } else if (stats) {
    lines.push(
      stats.percentage === null
        ? `Persentase Kedisiplinan: *— (${stats.predikat})*`
        : `Persentase Kedisiplinan: *${stats.percentage}% (${stats.predikat})* — Hadir ${stats.hadirCount} dari ${stats.totalSessions} sesi`
    );
    lines.push(`_${weightNote}_`);
    summaryUnit = 'kali';
  }

  lines.push(
    ``,
    `*Ringkasan Ketidakhadiran:*`,
    `- Alfa (A): ${summaryAlpha} ${summaryUnit}`,
    `- Izin (I): ${summaryIzin} ${summaryUnit}`,
    `- Sakit (S): ${summarySakit} ${summaryUnit}`,
    ``
  );

  if (detailLines.length === 0) {
    lines.push(
      `Alhamdulillah, tidak terdapat catatan ketidakhadiran pada periode ini.`
    );
  } else {
    lines.push(`*Riwayat Ketidakhadiran (${detailLines.length}):*`);
    lines.push(...detailLines);
  }

  return lines.join('\n');
}

export type DisciplineTrendGranularity = 'harian' | 'pekanan';
export type DisciplineTrendDirection = 'naik' | 'turun' | 'stabil' | 'belum_cukup';

export interface DisciplineTrendPoint {
  key: string;
  shortLabel: string;
  fullLabel: string;
  startDate: string;
  endDate: string;
  percentage: number;
  totalSessions: number;
  hadirCount: number;
  alpha: number;
  izin: number;
  sakit: number;
  calendarDays: number;
  isPartial?: boolean;
}

export interface DisciplineTrendSummary {
  granularity: DisciplineTrendGranularity;
  granularityLabel: string;
  points: DisciplineTrendPoint[];
  direction: DisciplineTrendDirection;
  deltaPercentage: number | null;
  comparisonLabel: string;
  highestPoint: DisciplineTrendPoint | null;
  lowestPoint: DisciplineTrendPoint | null;
}

function formatCompactDayMonth(dateStr: string): string {
  const shortFull = formatShortIndonesianDate(dateStr); // e.g. "12 Des 2026"
  const parts = shortFull.split(' ');
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : shortFull;
}

function formatCompactDateRange(startDate: string, endDate: string): string {
  if (startDate === endDate) {
    return formatCompactDayMonth(startDate);
  }
  const sParts = formatShortIndonesianDate(startDate).split(' ');
  const eParts = formatShortIndonesianDate(endDate).split(' ');
  if (sParts.length >= 2 && eParts.length >= 2) {
    if (sParts[1] === eParts[1] && sParts[2] === eParts[2]) {
      return `${sParts[0]}–${eParts[0]} ${eParts[1]}`;
    }
    return `${sParts[0]} ${sParts[1]}–${eParts[0]} ${eParts[1]}`;
  }
  return `${startDate} – ${endDate}`;
}

/**
 * Computes in-period discipline progression (daily for <=14 calendar days,
 * weekly 7-day blocks for >14 calendar days) strictly from already-loaded logs
 * and master schedules (0 extra Firestore reads / 0 writes).
 */
export function calculateStudentDisciplineTrend(params: {
  student: Student;
  logs: AttendanceLog[];
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  startDate: string;
  endDate: string;
  today?: string;
  maxDate?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
  programId?: string;
  program?: Program;
  programs?: Program[];
  scoreSettings?: ScoreSettings;
}): DisciplineTrendSummary {
  const {
    student,
    logs,
    activities,
    schedules,
    overrides,
    startDate,
    endDate,
    today,
    maxDate,
    currentTime,
    todayLogsBySchedule,
    programId,
    program,
    programs,
    scoreSettings,
  } = params;

  const activeProgramFilter =
    programId && programId !== 'semua' ? programId.trim() : '';
  const activeProgramsList = (programs || []).filter((p) => p.aktif !== false);
  const programMap = new Map<string, Program>(
    activeProgramsList.map((p) => [p.id, p])
  );
  if (program && !programMap.has(program.id)) {
    programMap.set(program.id, program);
  }

  const activePillars = getDisciplinePillars(scoreSettings).filter(
    (p) => p.aktif !== false
  );
  const pillarWeightMap = new Map<string, number>(
    activePillars.map((p) => [p.id, p.bobot])
  );
  const usePillarWeighting = !activeProgramFilter && activePillars.length > 0;
  const useMultiProgramWeighting =
    usePillarWeighting || (!activeProgramFilter && activeProgramsList.length > 0);

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();

  let effectiveEndStr = maxDate && maxDate < todayStr ? maxDate : todayStr;
  if (endDate && endDate < effectiveEndStr) {
    effectiveEndStr = endDate;
  }

  if (!startDate || startDate > effectiveEndStr) {
    return {
      granularity: 'harian',
      granularityLabel: 'Per Hari',
      points: [],
      direction: 'belum_cukup',
      deltaPercentage: null,
      comparisonLabel: '',
      highestPoint: null,
      lowestPoint: null,
    };
  }

  // Enumerate calendar dates inside [startDate, effectiveEndStr]
  const calendarDates: string[] = [];
  const endDateObj = parseLocalDate(effectiveEndStr);
  const maxLookback = parseLocalDate(effectiveEndStr);
  maxLookback.setDate(maxLookback.getDate() - 730);
  let cursor = parseLocalDate(startDate);
  if (cursor < maxLookback) {
    cursor = maxLookback;
  }
  while (cursor <= endDateObj) {
    calendarDates.push(getLocalDateString(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  const granularity: DisciplineTrendGranularity =
    calendarDates.length <= 14 ? 'harian' : 'pekanan';
  const granularityLabel = granularity === 'harian' ? 'Per Hari' : 'Per Pekan';

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));

  interface ProgMetricBucket {
    total: number;
    alpha: number;
    izin: number;
    sakit: number;
  }

  const resolveTrendBucketKey = (
    act: Activity | undefined,
    progId: string
  ): string | null => {
    if (!usePillarWeighting) return progId;
    if (act) {
      const pid = getActivityPillarId(act, scoreSettings);
      return pillarWeightMap.has(pid) ? pid : null;
    }
    if (progId === 'formal' && pillarWeightMap.has('formal')) return 'formal';
    if (progId === 'madin' && pillarWeightMap.has('pesantren')) return 'pesantren';
    if (pillarWeightMap.has('ibadah')) return 'ibadah';
    return activePillars[0]?.id || null;
  };

  // Aggregate absences per date (and per pillar/program when combined weighting is active) in O(logs)
  const absenceByDate = new Map<
    string,
    {
      alpha: number;
      izin: number;
      sakit: number;
      absentScheduleIds: Set<string>;
      byProgram: Map<string, { alpha: number; izin: number; sakit: number }>;
    }
  >();
  for (const log of logs) {
    if (!log.tanggal || log.tanggal < startDate || log.tanggal > effectiveEndStr) {
      continue;
    }
    const rawVal = log.tidak_hadir?.[student.id];
    if (!rawVal) continue;

    const sch = scheduleMap.get(log.schedule_id);
    const act = activityMap.get(log.activity_id);
    const logProgId =
      log.program_id?.trim() ||
      sch?.program_id?.trim() ||
      (act ? inferActivityProgramId(act) : 'ponpes');
    if (activeProgramFilter && logProgId !== activeProgramFilter) {
      continue;
    }
    if (!usePillarWeighting && useMultiProgramWeighting && !programMap.has(logProgId)) {
      continue;
    }
    const bucketKey = resolveTrendBucketKey(act, logProgId);
    if (usePillarWeighting && !bucketKey) {
      continue;
    }

    const fallbackWeight = act
      ? getActivityDefaultWeight(act, scoreSettings)
      : 1;
    const sessionWeight = resolveWeightPositive(
      log.jp_weight ?? sch?.jp_weight,
      fallbackWeight
    );
    const parsed = parseAbsenceEntry(rawVal, sessionWeight);
    if (!parsed) continue;

    let bucket = absenceByDate.get(log.tanggal);
    if (!bucket) {
      bucket = {
        alpha: 0,
        izin: 0,
        sakit: 0,
        absentScheduleIds: new Set(),
        byProgram: new Map(),
      };
      absenceByDate.set(log.tanggal, bucket);
    }
    const addedWeight = parsed.weight;
    if (parsed.code === 'A') bucket.alpha += addedWeight;
    else if (parsed.code === 'I') bucket.izin += addedWeight;
    else if (parsed.code === 'S') bucket.sakit += addedWeight;

    const mapKey = bucketKey || logProgId;
    let pBucket = bucket.byProgram.get(mapKey);
    if (!pBucket) {
      pBucket = { alpha: 0, izin: 0, sakit: 0 };
      bucket.byProgram.set(mapKey, pBucket);
    }
    if (parsed.code === 'A') pBucket.alpha += addedWeight;
    else if (parsed.code === 'I') pBucket.izin += addedWeight;
    else if (parsed.code === 'S') pBucket.sakit += addedWeight;

    if (log.schedule_id) {
      bucket.absentScheduleIds.add(log.schedule_id);
    }
  }

  // Match student's schedules once (ignoring date lifecycle here; checked per-date below)
  const matchingSchedules: Array<{
    sch: Schedule;
    act: Activity;
    progId: string;
    unitWeight: number;
  }> = [];
  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act) continue;
    const schProgId = sch.program_id?.trim() || inferActivityProgramId(act);
    if (activeProgramFilter && schProgId !== activeProgramFilter) continue;
    if (!usePillarWeighting && useMultiProgramWeighting && !programMap.has(schProgId)) continue;
    const bucketKey = resolveTrendBucketKey(act, schProgId);
    if (usePillarWeighting && !bucketKey) continue;
    if (
      (sch.unit === 'semua' || student.unit === sch.unit) &&
      matchesStudentGroup(
        student,
        sch.target_category_id || act.target_category_id || act.tipe_target,
        sch.target_grup.trim().toLowerCase(),
        schProgId
      )
    ) {
      const unitWeight = getEffectiveScheduleWeight(sch, act, scoreSettings);
      matchingSchedules.push({
        sch,
        act,
        progId: bucketKey || schProgId,
        unitWeight,
      });
    }
  }

  const calcTrendPct = (
    total: number,
    alpha: number,
    izin: number,
    sakit: number
  ): number | null => {
    if (scoreSettings) {
      return computeScoreFromWeights(total, sakit, izin, alpha, scoreSettings);
    }
    return computeWeightedDisciplineScore({
      totalSessions: total,
      alpha,
      izin,
      sakit,
    }).percentage;
  };

  const combineProgramMetrics = (
    byProgram: Map<string, ProgMetricBucket>
  ): number | null => {
    let weightedSum = 0;
    let totalBobot = 0;
    let fallbackSum = 0;
    let fallbackCount = 0;

    for (const [pid, m] of byProgram.entries()) {
      if (m.total <= 0) continue;
      const sc = calcTrendPct(m.total, m.alpha, m.izin, m.sakit);
      if (sc === null || !Number.isFinite(sc)) continue;
      fallbackSum += sc;
      fallbackCount += 1;
      const bobot = usePillarWeighting
        ? pillarWeightMap.get(pid) ?? 0
        : programMap.get(pid)?.bobot_skor ?? 0;
      if (Number.isFinite(bobot) && bobot > 0) {
        weightedSum += sc * bobot;
        totalBobot += bobot;
      }
    }

    if (totalBobot > 0) {
      const avg = weightedSum / totalBobot;
      return Number.isFinite(avg)
        ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
        : null;
    }
    if (fallbackCount > 0) {
      const avg = fallbackSum / fallbackCount;
      return Number.isFinite(avg)
        ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
        : null;
    }
    return null;
  };

  // Per-day session + absence counts (plus per-program breakdown for combined weighting)
  const dailyMetrics = calendarDates.map((dateStr) => {
    const abs = absenceByDate.get(dateStr);
    const alpha = abs?.alpha || 0;
    const izin = abs?.izin || 0;
    const sakit = abs?.sakit || 0;

    let scheduledSessions = 0;
    const scheduledByProg = new Map<string, number>();

    if (isStudentActiveOnDate(student, dateStr)) {
      for (const { sch, act, progId, unitWeight } of matchingSchedules) {
        if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
        if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

        if (dateStr === todayStr && !maxDate) {
          const alreadyLoggedToday =
            Boolean(abs?.absentScheduleIds.has(sch.id)) ||
            Boolean(todayLogsBySchedule?.[sch.id]);
          const effectiveTime = getEffectiveScheduleStartTime(sch, act);
          if (!alreadyLoggedToday && effectiveTime > nowTime) {
            continue;
          }
        }
        scheduledSessions += unitWeight;
        if (useMultiProgramWeighting) {
          scheduledByProg.set(
            progId,
            (scheduledByProg.get(progId) || 0) + unitWeight
          );
        }
      }
    }

    const byProgram = new Map<string, ProgMetricBucket>();
    if (useMultiProgramWeighting) {
      const progIds = new Set<string>([
        ...scheduledByProg.keys(),
        ...(abs ? abs.byProgram.keys() : []),
      ]);
      for (const pid of progIds) {
        const pAbs = abs?.byProgram.get(pid);
        const pAlpha = pAbs?.alpha || 0;
        const pIzin = pAbs?.izin || 0;
        const pSakit = pAbs?.sakit || 0;
        const pSched = scheduledByProg.get(pid) || 0;
        const pTotal = Math.max(pSched, pAlpha + pIzin + pSakit);
        if (pTotal > 0) {
          byProgram.set(pid, {
            total: pTotal,
            alpha: pAlpha,
            izin: pIzin,
            sakit: pSakit,
          });
        }
      }
    }

    const absentCount = alpha + izin + sakit;
    const totalSessions = useMultiProgramWeighting
      ? Array.from(byProgram.values()).reduce((sum, m) => sum + m.total, 0)
      : Math.max(scheduledSessions, absentCount);

    return {
      dateStr,
      totalSessions,
      alpha,
      izin,
      sakit,
      byProgram,
    };
  });

  const points: DisciplineTrendPoint[] = [];
  const activeDailyMetricsForHalfDelta: typeof dailyMetrics = [];

  if (granularity === 'harian') {
    for (const day of dailyMetrics) {
      if (day.totalSessions <= 0) continue;
      const absentCount = day.alpha + day.izin + day.sakit;
      const hadirCount = Math.max(0, day.totalSessions - absentCount);
      const percentage = useMultiProgramWeighting
        ? combineProgramMetrics(day.byProgram)
        : calcTrendPct(day.totalSessions, day.alpha, day.izin, day.sakit);
      if (percentage === null || !Number.isFinite(percentage)) continue;
      activeDailyMetricsForHalfDelta.push(day);
      points.push({
        key: day.dateStr,
        shortLabel: formatCompactDayMonth(day.dateStr),
        fullLabel: formatIndonesianDate(day.dateStr),
        startDate: day.dateStr,
        endDate: day.dateStr,
        percentage,
        totalSessions: day.totalSessions,
        hadirCount,
        alpha: day.alpha,
        izin: day.izin,
        sakit: day.sakit,
        calendarDays: 1,
        isPartial: false,
      });
    }
  } else {
    // Group into 7-day blocks: Pekan 1, Pekan 2, ...
    for (let idx = 0; idx < dailyMetrics.length; idx += 7) {
      const slice = dailyMetrics.slice(idx, idx + 7);
      if (slice.length === 0) continue;
      let totalSessions = 0;
      let alpha = 0;
      let izin = 0;
      let sakit = 0;
      const weekByProg = new Map<string, ProgMetricBucket>();
      for (const day of slice) {
        totalSessions += day.totalSessions;
        alpha += day.alpha;
        izin += day.izin;
        sakit += day.sakit;
        if (useMultiProgramWeighting) {
          for (const [pid, pm] of day.byProgram.entries()) {
            const cur = weekByProg.get(pid) || {
              total: 0,
              alpha: 0,
              izin: 0,
              sakit: 0,
            };
            cur.total += pm.total;
            cur.alpha += pm.alpha;
            cur.izin += pm.izin;
            cur.sakit += pm.sakit;
            weekByProg.set(pid, cur);
          }
        }
      }
      if (totalSessions <= 0) continue;

      const weekNum = Math.floor(idx / 7) + 1;
      const blockStart = slice[0].dateStr;
      const blockEnd = slice[slice.length - 1].dateStr;
      const absentCount = alpha + izin + sakit;
      const hadirCount = Math.max(0, totalSessions - absentCount);
      const percentage = useMultiProgramWeighting
        ? combineProgramMetrics(weekByProg)
        : calcTrendPct(totalSessions, alpha, izin, sakit);
      if (percentage === null || !Number.isFinite(percentage)) continue;

      points.push({
        key: `week-${weekNum}-${blockStart}`,
        shortLabel: `Pkn ${weekNum}`,
        fullLabel: `Pekan ${weekNum} (${formatCompactDateRange(blockStart, blockEnd)})`,
        startDate: blockStart,
        endDate: blockEnd,
        percentage,
        totalSessions,
        hadirCount,
        alpha,
        izin,
        sakit,
        calendarDays: slice.length,
        isPartial: slice.length < 7,
      });
    }
  }

  let highestPoint: DisciplineTrendPoint | null = null;
  let lowestPoint: DisciplineTrendPoint | null = null;
  for (const pt of points) {
    if (!highestPoint || pt.percentage >= highestPoint.percentage) {
      highestPoint = pt;
    }
    if (!lowestPoint || pt.percentage <= lowestPoint.percentage) {
      lowestPoint = pt;
    }
  }

  if (points.length < 2) {
    return {
      granularity,
      granularityLabel,
      points,
      direction: 'belum_cukup',
      deltaPercentage: null,
      comparisonLabel: '',
      highestPoint,
      lowestPoint,
    };
  }

  let rawDelta = 0;
  let comparisonLabel = '';

  if (granularity === 'pekanan') {
    const prev = points[points.length - 2];
    const last = points[points.length - 1];
    rawDelta = Number((last.percentage - prev.percentage).toFixed(1));
    const lastName = last.shortLabel.replace('Pkn', 'Pekan');
    const prevName = prev.shortLabel.replace('Pkn', 'Pekan');
    comparisonLabel = last.isPartial
      ? `${lastName} (berjalan, ${last.calendarDays} hari) vs ${prevName}`
      : `${lastName} vs ${prevName}`;
  } else {
    const halfSize = Math.floor(points.length / 2);
    let firstScore: number | null = null;
    let secondScore: number | null = null;

    if (useMultiProgramWeighting) {
      const mergeDailySlice = (slice: typeof dailyMetrics) => {
        const map = new Map<string, ProgMetricBucket>();
        for (const d of slice) {
          for (const [pid, pm] of d.byProgram.entries()) {
            const cur = map.get(pid) || {
              total: 0,
              alpha: 0,
              izin: 0,
              sakit: 0,
            };
            cur.total += pm.total;
            cur.alpha += pm.alpha;
            cur.izin += pm.izin;
            cur.sakit += pm.sakit;
            map.set(pid, cur);
          }
        }
        return map;
      };
      firstScore = combineProgramMetrics(
        mergeDailySlice(activeDailyMetricsForHalfDelta.slice(0, halfSize))
      );
      secondScore = combineProgramMetrics(
        mergeDailySlice(
          activeDailyMetricsForHalfDelta.slice(
            activeDailyMetricsForHalfDelta.length - halfSize
          )
        )
      );
    } else {
      const firstHalf = points.slice(0, halfSize);
      const secondHalf = points.slice(points.length - halfSize);

      const sumSlice = (slice: DisciplineTrendPoint[]) =>
        slice.reduce(
          (acc, pt) => ({
            totalSessions: acc.totalSessions + pt.totalSessions,
            alpha: acc.alpha + pt.alpha,
            izin: acc.izin + pt.izin,
            sakit: acc.sakit + pt.sakit,
          }),
          { totalSessions: 0, alpha: 0, izin: 0, sakit: 0 }
        );

      const firstTotals = sumSlice(firstHalf);
      const secondTotals = sumSlice(secondHalf);
      firstScore = calcTrendPct(
        firstTotals.totalSessions,
        firstTotals.alpha,
        firstTotals.izin,
        firstTotals.sakit
      );
      secondScore = calcTrendPct(
        secondTotals.totalSessions,
        secondTotals.alpha,
        secondTotals.izin,
        secondTotals.sakit
      );
    }

    rawDelta =
      firstScore !== null &&
      secondScore !== null &&
      Number.isFinite(secondScore - firstScore)
        ? Number((secondScore - firstScore).toFixed(1))
        : 0;
    comparisonLabel =
      points.length === 2
        ? `${points[1].shortLabel} vs ${points[0].shortLabel}`
        : 'Paruh akhir vs paruh awal';
  }

  let direction: DisciplineTrendDirection = 'stabil';
  if (rawDelta >= 0.5) {
    direction = 'naik';
  } else if (rawDelta <= -0.5) {
    direction = 'turun';
  }

  return {
    granularity,
    granularityLabel,
    points,
    direction,
    deltaPercentage: Number.isFinite(rawDelta) ? rawDelta : null,
    comparisonLabel,
    highestPoint,
    lowestPoint,
  };
}

// ==========================================
// MULTI-PROGRAM WEIGHTED DISCIPLINE ENGINE (FASE 3B)
// ==========================================

const DEFAULT_ENGINE_SCORE_SETTINGS: ScoreSettings = {
  penalti_sakit: 0,
  penalti_izin: 0.25,
  penalti_alfa: 1,
};

function resolveWeightPositive(raw: unknown, fallback = 1): number {
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) {
    return Math.min(12, Math.max(1, Math.round(num)));
  }
  return fallback;
}

export function formatAbsenceBadgeLabel(
  rawVal: AbsenceValue | string | undefined,
  sessionWeight = 1,
  countingMode: CountingMode = 'per_kegiatan'
): string {
  const parsed = parseAbsenceEntry(rawVal, sessionWeight);
  if (!parsed) return '-';
  const names: Record<'I' | 'S' | 'A', string> = {
    I: 'Izin',
    S: 'Sakit',
    A: 'Alfa',
  };
  if (countingMode === 'per_jp' && sessionWeight > 1) {
    if (parsed.weight < sessionWeight) {
      return `${names[parsed.code]} (${parsed.weight}/${sessionWeight} JP)`;
    }
    return `${names[parsed.code]} (${sessionWeight} JP)`;
  }
  if (countingMode === 'per_jp' && sessionWeight === 1) {
    return `${names[parsed.code]} (1 JP)`;
  }
  if (sessionWeight > 1) {
    if (parsed.weight < sessionWeight) {
      return `${names[parsed.code]} (${parsed.weight}/${sessionWeight})`;
    }
    return `${names[parsed.code]} (×${sessionWeight})`;
  }
  return `${names[parsed.code]} (${parsed.code})`;
}

export function getProgramScoreMeta(score: number | null): {
  predikat: string;
  tone: StudentDisciplineStats['tone'];
} {
  if (score === null || !Number.isFinite(score)) {
    return { predikat: 'Belum Ada Data', tone: 'slate' };
  }
  if (score >= DISCIPLINE_THRESHOLDS.sangatBaik) {
    return { predikat: 'Sangat Baik', tone: 'emerald' };
  }
  if (score >= DISCIPLINE_THRESHOLDS.baik) {
    return { predikat: 'Baik', tone: 'sky' };
  }
  if (score >= DISCIPLINE_THRESHOLDS.cukup) {
    return { predikat: 'Cukup', tone: 'amber' };
  }
  if (score >= DISCIPLINE_THRESHOLDS.perluPembinaan) {
    return { predikat: 'Perlu Pembinaan', tone: 'orange' };
  }
  return { predikat: 'Sangat Perlu Pembinaan', tone: 'rose' };
}

export function applyAlfaBrakeToPredikat(
  score: number | null,
  alfaBrakeTriggered: boolean
): {
  predikat: string;
  tone: StudentDisciplineStats['tone'];
} {
  const base = getProgramScoreMeta(score);
  if (!alfaBrakeTriggered || score === null || !Number.isFinite(score)) {
    return base;
  }
  if (
    base.predikat === 'Sangat Baik' ||
    base.predikat === 'Baik' ||
    base.predikat === 'Cukup'
  ) {
    return { predikat: 'Perlu Pembinaan', tone: 'orange' };
  }
  return base;
}

export function getProgramScoreColorClass(score: number | null): string {
  if (score === null || !Number.isFinite(score)) return 'text-slate-400';
  if (score >= DISCIPLINE_THRESHOLDS.sangatBaik) return 'text-emerald-700';
  if (score >= DISCIPLINE_THRESHOLDS.baik) return 'text-sky-700';
  if (score >= DISCIPLINE_THRESHOLDS.cukup) return 'text-amber-700';
  if (score >= DISCIPLINE_THRESHOLDS.perluPembinaan) return 'text-orange-700';
  return 'text-rose-700';
}

export function computeScoreFromWeights(
  totalWeight: number,
  sakitWeight: number,
  izinWeight: number,
  alfaWeight: number,
  scoreSettings?: ScoreSettings
): number | null {
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) return null;
  const s = scoreSettings || DEFAULT_ENGINE_SCORE_SETTINGS;
  const pSakit = Number.isFinite(s.penalti_sakit) ? Math.max(0, s.penalti_sakit) : 0;
  const pIzin = Number.isFinite(s.penalti_izin) ? Math.max(0, s.penalti_izin) : 0.25;
  const pAlfa = Number.isFinite(s.penalti_alfa) ? Math.max(0, s.penalti_alfa) : 1;

  const totalPenalty =
    sakitWeight * pSakit + izinWeight * pIzin + alfaWeight * pAlfa;
  const raw = ((totalWeight - totalPenalty) / totalWeight) * 100;
  if (!Number.isFinite(raw)) return null;
  return Math.min(100, Math.max(0, Math.round(raw * 10) / 10));
}

export interface SubjectAbsenceBreakdown {
  subjectId: string;
  subjectName: string;
  totalWeight: number;
  hadirWeight: number;
  sakitWeight: number;
  izinWeight: number;
  alfaWeight: number;
  score: number | null;
}

export interface StudentProgramDisciplineStats {
  program: Program;
  enrolled: boolean;
  countingMode: CountingMode;
  unitLabel: string;
  totalWeight: number;
  hadirWeight: number;
  sakitWeight: number;
  izinWeight: number;
  alfaWeight: number;
  absentEvents: number;
  score: number | null;
  predikat: string;
  tone: StudentDisciplineStats['tone'];
  bySubject: SubjectAbsenceBreakdown[];
  periodLabel?: string;
  startDate: string;
  endDate: string;
}

export interface StudentCombinedDisciplineResult {
  combinedScore: number | null;
  predikat: string;
  tone: StudentDisciplineStats['tone'];
  followedPrograms: StudentProgramDisciplineStats[];
  allPrograms: StudentProgramDisciplineStats[];
  totalWeightUsed: number;
}

function enumerateRangeDates(startDate: string, endDate: string): string[] {
  if (!startDate || !endDate || startDate > endDate) return [];
  const dates: string[] = [];
  const endObj = parseLocalDate(endDate);
  const maxLookback = parseLocalDate(endDate);
  maxLookback.setDate(maxLookback.getDate() - 730);
  let cursor = parseLocalDate(startDate);
  if (cursor < maxLookback) {
    cursor = maxLookback;
  }
  while (cursor <= endObj) {
    dates.push(getLocalDateString(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

export function calculateStudentProgramStats(params: {
  student: Student;
  program: Program;
  logs?: AttendanceLog[];
  recapLogs?: Record<string, MonthlyRecapEntry>;
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  subjects?: Subject[];
  scoreSettings?: ScoreSettings;
  startDate: string;
  endDate: string;
  today?: string;
  maxDate?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
  periodLabel?: string;
}): StudentProgramDisciplineStats {
  const {
    student,
    program,
    logs,
    recapLogs,
    activities,
    schedules,
    overrides,
    subjects = [],
    scoreSettings,
    startDate,
    endDate,
    today,
    maxDate,
    currentTime,
    todayLogsBySchedule,
    periodLabel,
  } = params;

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();
  let effectiveEndStr = maxDate && maxDate < todayStr ? maxDate : todayStr;
  if (endDate && endDate < effectiveEndStr) {
    effectiveEndStr = endDate;
  }

  const isPerJp = program.counting_mode === 'per_jp';
  const unitLabel = program.satuan_label || (isPerJp ? 'JP' : 'Kegiatan');
  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));
  const subjectNameMap = new Map(subjects.map((sub) => [sub.id, sub.nama_mapel]));

  // 1. Identify student's matching schedules for this program
  const matchingSchedules: Array<{ sch: Schedule; act: Activity }> = [];
  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act) continue;
    const schProgId = sch.program_id?.trim() || inferActivityProgramId(act);
    if (schProgId !== program.id) continue;
    if (sch.unit !== 'semua' && student.unit !== sch.unit) continue;
    const catId =
      sch.target_category_id || act.target_category_id || act.tipe_target;
    if (
      matchesStudentGroup(
        student,
        catId,
        sch.target_grup.trim().toLowerCase(),
        schProgId
      )
    ) {
      matchingSchedules.push({ sch, act });
    }
  }

  // 2. Aggregate absences strictly within this program & date range
  let sakitWeight = 0;
  let izinWeight = 0;
  let alfaWeight = 0;
  let absentEvents = 0;
  const absentTodayScheduleIds = new Set<string>();
  const subjectBuckets = new Map<
    string,
    {
      subjectName: string;
      scheduledWeight: number;
      sakitWeight: number;
      izinWeight: number;
      alfaWeight: number;
    }
  >();

  const ensureSubjectBucket = (subjectId: string) => {
    let b = subjectBuckets.get(subjectId);
    if (!b) {
      b = {
        subjectName: subjectNameMap.get(subjectId) || subjectId,
        scheduledWeight: 0,
        sakitWeight: 0,
        izinWeight: 0,
        alfaWeight: 0,
      };
      subjectBuckets.set(subjectId, b);
    }
    return b;
  };

  const processAbsenceRecord = (
    tanggal: string,
    activityId: string,
    scheduleId: string,
    rawVal: AbsenceValue | string | undefined,
    explicitProgramId?: string,
    explicitWeight?: number,
    explicitSubjectId?: string
  ) => {
    if (!rawVal || !tanggal || tanggal < startDate || tanggal > effectiveEndStr) {
      return;
    }
    const act = activityMap.get(activityId);
    const sch = scheduleMap.get(scheduleId);
    const resolvedProg =
      explicitProgramId?.trim() ||
      sch?.program_id?.trim() ||
      (act ? inferActivityProgramId(act) : 'ponpes');
    if (resolvedProg !== program.id) return;

    const fallbackWeight = act
      ? getActivityDefaultWeight(act, scoreSettings)
      : 1;
    const sessionWeight = resolveWeightPositive(
      explicitWeight ?? sch?.jp_weight,
      fallbackWeight
    );
    const parsed = parseAbsenceEntry(rawVal, sessionWeight);
    if (!parsed) return;

    const w = parsed.weight;
    absentEvents += 1;
    if (parsed.code === 'S') sakitWeight += w;
    else if (parsed.code === 'I') izinWeight += w;
    else if (parsed.code === 'A') alfaWeight += w;

    if (tanggal === todayStr && scheduleId) {
      absentTodayScheduleIds.add(scheduleId);
    }

    const subId = (explicitSubjectId || sch?.subject_id || '').trim();
    if (subId) {
      const sb = ensureSubjectBucket(subId);
      if (parsed.code === 'S') sb.sakitWeight += w;
      else if (parsed.code === 'I') sb.izinWeight += w;
      else if (parsed.code === 'A') sb.alfaWeight += w;
    }
  };

  if (Array.isArray(logs)) {
    for (const log of logs) {
      processAbsenceRecord(
        log.tanggal,
        log.activity_id,
        log.schedule_id,
        log.tidak_hadir?.[student.id],
        log.program_id,
        log.jp_weight,
        log.subject_id
      );
    }
  } else if (recapLogs) {
    for (const entry of Object.values(recapLogs)) {
      if (!entry || !entry.n) continue;
      processAbsenceRecord(
        entry.t,
        entry.a,
        entry.s,
        entry.n[student.id],
        entry.p,
        entry.w
      );
    }
  }

  const enrolled = matchingSchedules.length > 0 || absentEvents > 0;
  if (!enrolled) {
    return {
      program,
      enrolled: false,
      countingMode: program.counting_mode,
      unitLabel,
      totalWeight: 0,
      hadirWeight: 0,
      sakitWeight: 0,
      izinWeight: 0,
      alfaWeight: 0,
      absentEvents: 0,
      score: null,
      predikat: 'Tidak Diikuti',
      tone: 'slate',
      bySubject: [],
      periodLabel,
      startDate,
      endDate: effectiveEndStr,
    };
  }

  // 3. Calculate scheduled weights over [startDate, effectiveEndStr]
  let scheduledWeight = 0;
  const dates = enumerateRangeDates(startDate, effectiveEndStr);

  for (const dateStr of dates) {
    if (!isStudentActiveOnDate(student, dateStr)) continue;
    for (const { sch, act } of matchingSchedules) {
      if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
      if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

      if (dateStr === todayStr && !maxDate) {
        const alreadyLoggedToday =
          absentTodayScheduleIds.has(sch.id) ||
          Boolean(todayLogsBySchedule?.[sch.id]);
        const effectiveTime = getEffectiveScheduleStartTime(sch, act);
        if (!alreadyLoggedToday && effectiveTime > nowTime) {
          continue;
        }
      }

      const w = getEffectiveScheduleWeight(sch, act, scoreSettings);
      scheduledWeight += w;

      const subId = (sch.subject_id || '').trim();
      if (subId) {
        const sb = ensureSubjectBucket(subId);
        sb.scheduledWeight += w;
      }
    }
  }

  const absentWeight = sakitWeight + izinWeight + alfaWeight;
  const totalWeight = Math.max(scheduledWeight, absentWeight);
  const hadirWeight = Math.max(0, totalWeight - absentWeight);
  const score = computeScoreFromWeights(
    totalWeight,
    sakitWeight,
    izinWeight,
    alfaWeight,
    scoreSettings
  );
  const { predikat, tone } = getProgramScoreMeta(score);

  const bySubject: SubjectAbsenceBreakdown[] = Array.from(
    subjectBuckets.entries()
  )
    .map(([subjectId, sb]) => {
      const subAbsent = sb.sakitWeight + sb.izinWeight + sb.alfaWeight;
      const subTotal = Math.max(sb.scheduledWeight, subAbsent);
      const subHadir = Math.max(0, subTotal - subAbsent);
      return {
        subjectId,
        subjectName: sb.subjectName,
        totalWeight: subTotal,
        hadirWeight: subHadir,
        sakitWeight: sb.sakitWeight,
        izinWeight: sb.izinWeight,
        alfaWeight: sb.alfaWeight,
        score: computeScoreFromWeights(
          subTotal,
          sb.sakitWeight,
          sb.izinWeight,
          sb.alfaWeight,
          scoreSettings
        ),
      };
    })
    .sort((a, b) => a.subjectName.localeCompare(b.subjectName, 'id'));

  return {
    program,
    enrolled: true,
    countingMode: program.counting_mode,
    unitLabel,
    totalWeight,
    hadirWeight,
    sakitWeight,
    izinWeight,
    alfaWeight,
    absentEvents,
    score,
    predikat,
    tone,
    bySubject,
    periodLabel,
    startDate,
    endDate: effectiveEndStr,
  };
}

export function calculateStudentCombinedDiscipline(params: {
  student: Student;
  config: MasterConfigBundle;
  logs?: AttendanceLog[];
  recapLogs?: Record<string, MonthlyRecapEntry>;
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  startDate?: string;
  endDate?: string;
  useProgramActivePeriods?: boolean;
  today?: string;
  maxDate?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
}): StudentCombinedDisciplineResult {
  const {
    student,
    config,
    logs,
    recapLogs,
    activities,
    schedules,
    overrides,
    startDate,
    endDate,
    useProgramActivePeriods = false,
    today,
    maxDate,
    currentTime,
    todayLogsBySchedule,
  } = params;

  const todayStr = today || getLocalDateString();
  const currentMonth = getLocalMonthFolder(todayStr);
  const fallbackStart = startDate || `${currentMonth}-01`;
  const fallbackEnd = endDate || todayStr;

  const activePrograms = (config.programs || []).filter((p) => p.aktif !== false);
  const activePeriodByProgram = new Map<string, { start: string; end: string; nama: string }>();
  for (const period of config.academic_periods || []) {
    if (period.is_active && period.program_id && period.tanggal_mulai && period.tanggal_selesai) {
      activePeriodByProgram.set(period.program_id, {
        start: period.tanggal_mulai,
        end: period.tanggal_selesai,
        nama: period.nama,
      });
    }
  }

  const allPrograms: StudentProgramDisciplineStats[] = activePrograms.map(
    (program) => {
      const activePer = useProgramActivePeriods
        ? activePeriodByProgram.get(program.id)
        : undefined;
      const pStart = activePer ? activePer.start : fallbackStart;
      const pEnd = activePer ? activePer.end : fallbackEnd;
      return calculateStudentProgramStats({
        student,
        program,
        logs,
        recapLogs,
        activities,
        schedules,
        overrides,
        subjects: config.subjects,
        scoreSettings: config.score_settings,
        startDate: pStart,
        endDate: pEnd,
        today: todayStr,
        maxDate,
        currentTime,
        todayLogsBySchedule,
        periodLabel: activePer?.nama,
      });
    }
  );

  const followedPrograms = allPrograms.filter((p) => p.enrolled);

  // Normalized weighted average across enrolled programs that have valid scores
  const scoredPrograms = followedPrograms.filter(
    (p) => p.score !== null && Number.isFinite(p.score)
  );

  let weightedSum = 0;
  let totalWeightUsed = 0;
  for (const item of scoredPrograms) {
    const w =
      Number.isFinite(item.program.bobot_skor) && item.program.bobot_skor > 0
        ? item.program.bobot_skor
        : 0;
    if (w > 0 && item.score !== null) {
      weightedSum += item.score * w;
      totalWeightUsed += w;
    }
  }

  let combinedScore: number | null = null;
  if (totalWeightUsed > 0) {
    const avg = weightedSum / totalWeightUsed;
    combinedScore = Number.isFinite(avg)
      ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
      : null;
  } else if (scoredPrograms.length > 0) {
    // Safe fallback if all configured bobot_skor are 0
    const avg =
      scoredPrograms.reduce((sum, p) => sum + (p.score || 0), 0) /
      scoredPrograms.length;
    combinedScore = Number.isFinite(avg)
      ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
      : null;
  }

  const { predikat, tone } = getProgramScoreMeta(combinedScore);

  return {
    combinedScore,
    predikat,
    tone,
    followedPrograms,
    allPrograms,
    totalWeightUsed,
  };
}

export interface StudentPillarDisciplineStats {
  pillar: DisciplinePillar;
  enrolled: boolean;
  totalWeight: number;
  hadirWeight: number;
  sakitWeight: number;
  izinWeight: number;
  alfaWeight: number;
  absentEvents: number;
  score: number | null;
  predikat: string;
  tone: StudentDisciplineStats['tone'];
  isBelowWarning: boolean;
  alfaBrakeTriggered: boolean;
  maxAlfaLimit: number | null;
  isSakitOnlyPerfect: boolean;
  activityNames: string[];
}

export interface StudentPillarCombinedResult {
  combinedScore: number | null;
  predikat: string;
  tone: StudentDisciplineStats['tone'];
  followedPillars: StudentPillarDisciplineStats[];
  allPillars: StudentPillarDisciplineStats[];
  totalWeightUsed: number;
  warningThreshold: number;
  hasPillarWarning: boolean;
  warningPillarNames: string[];
  alfaBrakeTriggered: boolean;
  alfaBrakePillarNames: string[];
  isSakitOnlyPerfect: boolean;
  totalWeight: number;
  hadirWeight: number;
  sakitWeight: number;
  izinWeight: number;
  alfaWeight: number;
  absentEvents: number;
}

function resolveFallbackPillarIdForProgram(
  progId: string,
  activePillars: DisciplinePillar[],
  activePillarSet: Set<string>
): string | null {
  if (progId === 'formal' && activePillarSet.has('formal')) return 'formal';
  if (progId === 'madin' && activePillarSet.has('pesantren')) return 'pesantren';
  if (activePillarSet.has('ibadah')) return 'ibadah';
  return activePillars[0]?.id || null;
}

/**
 * Computes single-student Pillar-based discipline scores (e.g. Ibadah, Pendidikan Pesantren, Pendidikan Formal,
 * or any custom active Pillar configured in score_settings.pillars) using uniform session weight (jp_weight 1..12),
 * normalized weights across followed pillars, Rem Batas Alfa, and per-pillar warning threshold.
 */
export function calculateStudentPillarDiscipline(params: {
  student: Student;
  config: MasterConfigBundle;
  logs?: AttendanceLog[];
  recapLogs?: Record<string, MonthlyRecapEntry>;
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  startDate?: string;
  endDate?: string;
  useProgramActivePeriods?: boolean;
  today?: string;
  maxDate?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
}): StudentPillarCombinedResult {
  const {
    student,
    config,
    logs,
    recapLogs,
    activities,
    schedules,
    overrides,
    startDate,
    endDate,
    useProgramActivePeriods = false,
    today,
    maxDate,
    currentTime,
    todayLogsBySchedule,
  } = params;

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();
  const currentMonth = getLocalMonthFolder(todayStr);
  const fallbackStart = startDate || `${currentMonth}-01`;
  let fallbackEnd = maxDate && maxDate < todayStr ? maxDate : todayStr;
  if (endDate && endDate < fallbackEnd) {
    fallbackEnd = endDate;
  }

  const scoreSettings = config.score_settings;
  const activePillars = getDisciplinePillars(scoreSettings).filter(
    (p) => p.aktif !== false
  );
  const activePillarSet = new Set(activePillars.map((p) => p.id));
  const warningThreshold = getPillarWarningThreshold(scoreSettings);

  const activePeriodByProgram = new Map<string, { start: string; end: string }>();
  for (const period of config.academic_periods || []) {
    if (
      period.is_active &&
      period.program_id &&
      period.tanggal_mulai &&
      period.tanggal_selesai
    ) {
      const clampedEnd =
        maxDate && maxDate < period.tanggal_selesai
          ? maxDate
          : period.tanggal_selesai < todayStr
          ? period.tanggal_selesai
          : todayStr;
      activePeriodByProgram.set(period.program_id, {
        start: period.tanggal_mulai,
        end: clampedEnd,
      });
    }
  }

  const getProgramWindow = (progId: string) => {
    if (useProgramActivePeriods) {
      const per = activePeriodByProgram.get(progId);
      if (per) return per;
    }
    return { start: fallbackStart, end: fallbackEnd };
  };

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));

  interface PillarBucket {
    pillar: DisciplinePillar;
    matchedSchedules: Array<{ sch: Schedule; act: Activity; progId: string }>;
    activityNameSet: Set<string>;
    scheduledWeight: number;
    sakitWeight: number;
    izinWeight: number;
    alfaWeight: number;
    absentEvents: number;
    absentTodayScheduleIds: Set<string>;
  }

  const pillarBuckets = new Map<string, PillarBucket>();
  for (const pillar of activePillars) {
    pillarBuckets.set(pillar.id, {
      pillar,
      matchedSchedules: [],
      activityNameSet: new Set(),
      scheduledWeight: 0,
      sakitWeight: 0,
      izinWeight: 0,
      alfaWeight: 0,
      absentEvents: 0,
      absentTodayScheduleIds: new Set(),
    });
  }

  // 1. Match schedules to student & bucket by Pillar
  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act) continue;
    const schProgId = sch.program_id?.trim() || inferActivityProgramId(act);
    if (sch.unit !== 'semua' && student.unit !== sch.unit) continue;
    const catId =
      sch.target_category_id || act.target_category_id || act.tipe_target;
    if (
      !matchesStudentGroup(
        student,
        catId,
        sch.target_grup.trim().toLowerCase(),
        schProgId
      )
    ) {
      continue;
    }
    const pillarId = getActivityPillarId(act, scoreSettings);
    const bucket = pillarBuckets.get(pillarId);
    if (!bucket) continue;
    bucket.matchedSchedules.push({ sch, act, progId: schProgId });
    bucket.activityNameSet.add(act.nama_kegiatan);
  }

  // 2. Aggregate absence weights per Pillar
  const processAbsence = (
    tanggal: string,
    activityId: string,
    scheduleId: string,
    rawVal: AbsenceValue | string | undefined,
    explicitProgramId?: string,
    explicitWeight?: number
  ) => {
    if (!rawVal || !tanggal) return;
    const act = activityMap.get(activityId);
    const sch = scheduleMap.get(scheduleId);
    const progId =
      explicitProgramId?.trim() ||
      sch?.program_id?.trim() ||
      (act ? inferActivityProgramId(act) : 'ponpes');
    const win = getProgramWindow(progId);
    if (tanggal < win.start || tanggal > win.end) return;

    const pillarId = act
      ? getActivityPillarId(act, scoreSettings)
      : resolveFallbackPillarIdForProgram(progId, activePillars, activePillarSet);
    if (!pillarId) return;
    const bucket = pillarBuckets.get(pillarId);
    if (!bucket) return;

    const fallbackWeight = act
      ? getActivityDefaultWeight(act, scoreSettings)
      : 1;
    const sessionWeight = resolveWeightPositive(
      explicitWeight ?? sch?.jp_weight,
      fallbackWeight
    );
    const parsed = parseAbsenceEntry(rawVal, sessionWeight);
    if (!parsed) return;

    const w = parsed.weight;
    bucket.absentEvents += 1;
    if (parsed.code === 'S') bucket.sakitWeight += w;
    else if (parsed.code === 'I') bucket.izinWeight += w;
    else if (parsed.code === 'A') bucket.alfaWeight += w;
    if (act?.nama_kegiatan) {
      bucket.activityNameSet.add(act.nama_kegiatan);
    }
    if (tanggal === todayStr && scheduleId) {
      bucket.absentTodayScheduleIds.add(scheduleId);
    }
  };

  if (Array.isArray(logs)) {
    for (const log of logs) {
      processAbsence(
        log.tanggal,
        log.activity_id,
        log.schedule_id,
        log.tidak_hadir?.[student.id],
        log.program_id,
        log.jp_weight
      );
    }
  } else if (recapLogs) {
    for (const entry of Object.values(recapLogs)) {
      if (!entry || !entry.n) continue;
      processAbsence(
        entry.t,
        entry.a,
        entry.s,
        entry.n[student.id],
        entry.p,
        entry.w
      );
    }
  }

  // 3. Cache date arrays per window and compute scheduled weights per Pillar
  const datesByWindowKey = new Map<string, string[]>();
  const getDatesForWindow = (start: string, end: string) => {
    const key = `${start}|${end}`;
    let arr = datesByWindowKey.get(key);
    if (!arr) {
      arr = enumerateRangeDates(start, end);
      datesByWindowKey.set(key, arr);
    }
    return arr;
  };

  const allPillars: StudentPillarDisciplineStats[] = [];

  for (const pillar of activePillars) {
    const bucket = pillarBuckets.get(pillar.id)!;
    const enrolled =
      bucket.matchedSchedules.length > 0 || bucket.absentEvents > 0;
    const maxAlfaLimit =
      typeof pillar.batas_alfa_kritis === 'number' &&
      Number.isFinite(pillar.batas_alfa_kritis) &&
      pillar.batas_alfa_kritis > 0
        ? Math.round(pillar.batas_alfa_kritis)
        : null;

    if (!enrolled) {
      allPillars.push({
        pillar,
        enrolled: false,
        totalWeight: 0,
        hadirWeight: 0,
        sakitWeight: 0,
        izinWeight: 0,
        alfaWeight: 0,
        absentEvents: 0,
        score: null,
        predikat: 'Tidak Diikuti',
        tone: 'slate',
        isBelowWarning: false,
        alfaBrakeTriggered: false,
        maxAlfaLimit,
        isSakitOnlyPerfect: false,
        activityNames: [],
      });
      continue;
    }

    for (const { sch, act, progId } of bucket.matchedSchedules) {
      const win = getProgramWindow(progId);
      const dates = getDatesForWindow(win.start, win.end);
      const w = getEffectiveScheduleWeight(sch, act, scoreSettings);
      const effectiveTime = getEffectiveScheduleStartTime(sch, act);

      for (const dateStr of dates) {
        if (!isStudentActiveOnDate(student, dateStr)) continue;
        if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
        if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

        if (dateStr === todayStr && !maxDate) {
          const alreadyLoggedToday =
            bucket.absentTodayScheduleIds.has(sch.id) ||
            Boolean(todayLogsBySchedule?.[sch.id]);
          if (!alreadyLoggedToday && effectiveTime > nowTime) {
            continue;
          }
        }
        bucket.scheduledWeight += w;
      }
    }

    const absentW = bucket.sakitWeight + bucket.izinWeight + bucket.alfaWeight;
    const totalWeight = Math.max(bucket.scheduledWeight, absentW);
    const hadirWeight = Math.max(0, totalWeight - absentW);
    const score = computeScoreFromWeights(
      totalWeight,
      bucket.sakitWeight,
      bucket.izinWeight,
      bucket.alfaWeight,
      scoreSettings
    );
    const alfaBrakeTriggered =
      maxAlfaLimit !== null && bucket.alfaWeight >= maxAlfaLimit;
    const isBelowWarning =
      score !== null && Number.isFinite(score) && score < warningThreshold;
    const isSakitOnlyPerfect =
      score === 100 &&
      bucket.alfaWeight === 0 &&
      bucket.izinWeight === 0 &&
      bucket.sakitWeight > 0;
    const { predikat, tone } = applyAlfaBrakeToPredikat(
      score,
      alfaBrakeTriggered
    );

    allPillars.push({
      pillar,
      enrolled: true,
      totalWeight,
      hadirWeight,
      sakitWeight: bucket.sakitWeight,
      izinWeight: bucket.izinWeight,
      alfaWeight: bucket.alfaWeight,
      absentEvents: bucket.absentEvents,
      score,
      predikat,
      tone,
      isBelowWarning,
      alfaBrakeTriggered,
      maxAlfaLimit,
      isSakitOnlyPerfect,
      activityNames: Array.from(bucket.activityNameSet).sort((a, b) =>
        a.localeCompare(b, 'id')
      ),
    });
  }

  const followedPillars = allPillars.filter((p) => p.enrolled);
  const scoredPillars = followedPillars.filter(
    (p) => p.score !== null && Number.isFinite(p.score)
  );

  let weightedSum = 0;
  let totalWeightUsed = 0;
  for (const item of scoredPillars) {
    const w =
      Number.isFinite(item.pillar.bobot) && item.pillar.bobot > 0
        ? item.pillar.bobot
        : 0;
    if (w > 0 && item.score !== null) {
      weightedSum += item.score * w;
      totalWeightUsed += w;
    }
  }

  let combinedScore: number | null = null;
  if (totalWeightUsed > 0) {
    const avg = weightedSum / totalWeightUsed;
    combinedScore = Number.isFinite(avg)
      ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
      : null;
  } else if (scoredPillars.length > 0) {
    const avg =
      scoredPillars.reduce((sum, p) => sum + (p.score || 0), 0) /
      scoredPillars.length;
    combinedScore = Number.isFinite(avg)
      ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
      : null;
  }

  const alfaBrakePillarNames = followedPillars
    .filter((p) => p.alfaBrakeTriggered)
    .map((p) => p.pillar.nama);
  const alfaBrakeTriggered = alfaBrakePillarNames.length > 0;
  const warningPillarNames = followedPillars
    .filter((p) => p.isBelowWarning)
    .map((p) => p.pillar.nama);
  const hasPillarWarning = warningPillarNames.length > 0;

  const { predikat, tone } = applyAlfaBrakeToPredikat(
    combinedScore,
    alfaBrakeTriggered
  );

  const aggTotalWeight = followedPillars.reduce(
    (sum, p) => sum + p.totalWeight,
    0
  );
  const aggHadirWeight = followedPillars.reduce(
    (sum, p) => sum + p.hadirWeight,
    0
  );
  const aggSakitWeight = followedPillars.reduce(
    (sum, p) => sum + p.sakitWeight,
    0
  );
  const aggIzinWeight = followedPillars.reduce(
    (sum, p) => sum + p.izinWeight,
    0
  );
  const aggAlfaWeight = followedPillars.reduce(
    (sum, p) => sum + p.alfaWeight,
    0
  );
  const aggAbsentEvents = followedPillars.reduce(
    (sum, p) => sum + p.absentEvents,
    0
  );
  const isSakitOnlyPerfect =
    combinedScore === 100 &&
    aggAlfaWeight === 0 &&
    aggIzinWeight === 0 &&
    aggSakitWeight > 0;

  return {
    combinedScore,
    predikat,
    tone,
    followedPillars,
    allPillars,
    totalWeightUsed,
    warningThreshold,
    hasPillarWarning,
    warningPillarNames,
    alfaBrakeTriggered,
    alfaBrakePillarNames,
    isSakitOnlyPerfect,
    totalWeight: aggTotalWeight,
    hadirWeight: aggHadirWeight,
    sakitWeight: aggSakitWeight,
    izinWeight: aggIzinWeight,
    alfaWeight: aggAlfaWeight,
    absentEvents: aggAbsentEvents,
  };
}

export interface StudentDirectoryDisciplineSummary {
  score: number | null;
  predikat: string;
  tone: StudentDisciplineStats['tone'];
  unitLabel: string;
  totalWeight: number;
  hadirWeight: number;
  sakitWeight: number;
  izinWeight: number;
  alfaWeight: number;
  absentEvents: number;
  followedProgramIds: string[];
  programScores: Array<{
    programId: string;
    programName: string;
    score: number | null;
    unitLabel: string;
    alfaWeight: number;
    izinWeight: number;
    sakitWeight: number;
  }>;
  scoringMode?: 'pillar' | 'program';
  pillarScores?: Array<{
    pillarId: string;
    pillarName: string;
    bobot: number;
    score: number | null;
    alfaWeight: number;
    izinWeight: number;
    sakitWeight: number;
    isBelowWarning: boolean;
    alfaBrakeTriggered: boolean;
  }>;
  hasPillarWarning?: boolean;
  warningPillarNames?: string[];
  alfaBrakeTriggered?: boolean;
  alfaBrakePillarNames?: string[];
  isSakitOnlyPerfect?: boolean;
}

/**
 * Fast batch discipline calculator for AdminStudentCheckTab student directory.
 * - When programFilter === 'semua': computes Pillar-based combined scores with uniform jp_weight,
 *   normalized weights across followed pillars, Rem Batas Alfa, and per-pillar warning flags.
 * - When programFilter !== 'semua': computes pure single-Lembaga scores with uniform jp_weight.
 * Runs in O(logs + days*schedules) with 0 extra Firestore reads.
 */
export function calculateBatchMultiProgramDisciplineMap(params: {
  students: Student[];
  config: MasterConfigBundle;
  recapLogs: Record<string, MonthlyRecapEntry>;
  activities: Activity[];
  schedules: Schedule[];
  overrides: ScheduleOverride[];
  programFilter: 'semua' | string;
  startDate?: string;
  endDate?: string;
  useProgramActivePeriods?: boolean;
  today?: string;
  currentTime?: string;
  todayLogsBySchedule?: Record<string, AttendanceLog>;
}): Map<string, StudentDirectoryDisciplineSummary> {
  const {
    students,
    config,
    recapLogs,
    activities,
    schedules,
    overrides,
    programFilter,
    startDate,
    endDate,
    useProgramActivePeriods = false,
    today,
    currentTime,
    todayLogsBySchedule,
  } = params;

  const todayStr = today || getLocalDateString();
  const nowTime = currentTime || getLocalTimeString();
  const currentMonth = getLocalMonthFolder(todayStr);
  const fallbackStart = startDate || `${currentMonth}-01`;
  const fallbackEnd =
    endDate && endDate < todayStr ? endDate : todayStr;

  const scoreSettings = config.score_settings;
  const activePrograms = (config.programs || []).filter((p) => p.aktif !== false);
  const isCombinedPillarMode = !programFilter || programFilter === 'semua';
  const targetPrograms = !isCombinedPillarMode
    ? activePrograms.filter((p) => p.id === programFilter)
    : activePrograms;

  const activePillars = getDisciplinePillars(scoreSettings).filter(
    (p) => p.aktif !== false
  );
  const activePillarSet = new Set(activePillars.map((p) => p.id));
  const warningThreshold = getPillarWarningThreshold(scoreSettings);

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));

  // Resolve date window per program
  const programDateRange = new Map<string, { start: string; end: string; dates: string[] }>();
  const activePeriodMap = new Map<string, { start: string; end: string }>();
  for (const per of config.academic_periods || []) {
    if (per.is_active && per.program_id && per.tanggal_mulai && per.tanggal_selesai) {
      activePeriodMap.set(per.program_id, {
        start: per.tanggal_mulai,
        end: per.tanggal_selesai < todayStr ? per.tanggal_selesai : todayStr,
      });
    }
  }

  for (const prog of targetPrograms) {
    const activePer = useProgramActivePeriods
      ? activePeriodMap.get(prog.id)
      : undefined;
    const pStart = activePer ? activePer.start : fallbackStart;
    const pEnd = activePer ? activePer.end : fallbackEnd;
    programDateRange.set(prog.id, {
      start: pStart,
      end: pEnd,
      dates: enumerateRangeDates(pStart, pEnd),
    });
  }

  // 1. Aggregate absences per (studentId -> programId) and (studentId -> pillarId) in O(logs)
  interface AbsenceBucket {
    sakitWeight: number;
    izinWeight: number;
    alfaWeight: number;
    absentEvents: number;
    absentTodaySchedules: Set<string>;
  }
  const absenceMap = new Map<string, Map<string, AbsenceBucket>>();
  const pillarAbsenceMap = new Map<string, Map<string, AbsenceBucket>>();

  const targetProgramMap = new Map(targetPrograms.map((p) => [p.id, p]));

  for (const entry of Object.values(recapLogs)) {
    if (!entry || !entry.t || !entry.n) continue;
    const act = activityMap.get(entry.a);
    const sch = scheduleMap.get(entry.s);
    const progId =
      entry.p?.trim() ||
      sch?.program_id?.trim() ||
      (act ? inferActivityProgramId(act) : 'ponpes');
    const prog = targetProgramMap.get(progId);
    if (!prog) continue;

    const range = programDateRange.get(progId);
    if (!range || entry.t < range.start || entry.t > range.end) continue;

    const fallbackWeight = act
      ? getActivityDefaultWeight(act, scoreSettings)
      : 1;
    const sessionWeight = resolveWeightPositive(
      entry.w ?? sch?.jp_weight,
      fallbackWeight
    );
    const pillarId = isCombinedPillarMode
      ? act
        ? getActivityPillarId(act, scoreSettings)
        : resolveFallbackPillarIdForProgram(progId, activePillars, activePillarSet)
      : null;

    for (const [studentId, rawVal] of Object.entries(entry.n)) {
      const parsed = parseAbsenceEntry(rawVal, sessionWeight);
      if (!parsed) continue;
      const w = parsed.weight;

      let byProg = absenceMap.get(studentId);
      if (!byProg) {
        byProg = new Map();
        absenceMap.set(studentId, byProg);
      }
      let bucket = byProg.get(progId);
      if (!bucket) {
        bucket = {
          sakitWeight: 0,
          izinWeight: 0,
          alfaWeight: 0,
          absentEvents: 0,
          absentTodaySchedules: new Set(),
        };
        byProg.set(progId, bucket);
      }
      bucket.absentEvents += 1;
      if (parsed.code === 'S') bucket.sakitWeight += w;
      else if (parsed.code === 'I') bucket.izinWeight += w;
      else if (parsed.code === 'A') bucket.alfaWeight += w;
      if (entry.t === todayStr && entry.s) {
        bucket.absentTodaySchedules.add(entry.s);
      }

      if (isCombinedPillarMode && pillarId && activePillarSet.has(pillarId)) {
        let byPil = pillarAbsenceMap.get(studentId);
        if (!byPil) {
          byPil = new Map();
          pillarAbsenceMap.set(studentId, byPil);
        }
        let pBucket = byPil.get(pillarId);
        if (!pBucket) {
          pBucket = {
            sakitWeight: 0,
            izinWeight: 0,
            alfaWeight: 0,
            absentEvents: 0,
            absentTodaySchedules: new Set(),
          };
          byPil.set(pillarId, pBucket);
        }
        pBucket.absentEvents += 1;
        if (parsed.code === 'S') pBucket.sakitWeight += w;
        else if (parsed.code === 'I') pBucket.izinWeight += w;
        else if (parsed.code === 'A') pBucket.alfaWeight += w;
        if (entry.t === todayStr && entry.s) {
          pBucket.absentTodaySchedules.add(entry.s);
        }
      }
    }
  }

  // 2. Precompute due scheduled weight & active dates per schedule in O(days * schedules)
  interface EnrichedScheduleItem {
    sch: Schedule;
    progId: string;
    pillarId: string | null;
    targetField: string;
    normalizedTarget: string;
    unitWeight: number;
    dueWeight: number;
    dueDates: string[];
    todayFutureWeight: number;
  }

  const enrichedSchedulesByProgram = new Map<string, EnrichedScheduleItem[]>();
  for (const prog of targetPrograms) {
    enrichedSchedulesByProgram.set(prog.id, []);
  }

  for (const sch of schedules) {
    const act = activityMap.get(sch.activity_id);
    if (!act || act.aktif === false) continue;
    if (sch.aktif === false && !(sch.berlaku_sampai || '').trim()) continue;
    const progId = sch.program_id?.trim() || inferActivityProgramId(act);
    const prog = targetProgramMap.get(progId);
    if (!prog) continue;
    const range = programDateRange.get(progId);
    if (!range) continue;

    const unitWeight = getEffectiveScheduleWeight(sch, act, scoreSettings);
    const effectiveTime = getEffectiveScheduleStartTime(sch, act);
    const pillarId = isCombinedPillarMode
      ? getActivityPillarId(act, scoreSettings)
      : null;

    let dueWeight = 0;
    const dueDates: string[] = [];
    let todayFutureWeight = 0;

    for (const dateStr of range.dates) {
      if (!isScheduleCountedOnDate(sch, act, dateStr)) continue;
      if (findOverrideForSchedule(overrides, dateStr, sch, act)) continue;

      if (dateStr === todayStr && effectiveTime > nowTime) {
        const loggedEarlyToday =
          todayLogsBySchedule?.[sch.id]?.tanggal === todayStr;
        if (!loggedEarlyToday) {
          todayFutureWeight = unitWeight;
          continue;
        }
      }
      dueWeight += unitWeight;
      dueDates.push(dateStr);
    }

    enrichedSchedulesByProgram.get(progId)!.push({
      sch,
      progId,
      pillarId: pillarId && activePillarSet.has(pillarId) ? pillarId : null,
      targetField:
        sch.target_category_id || act.target_category_id || act.tipe_target,
      normalizedTarget: sch.target_grup.trim().toLowerCase(),
      unitWeight,
      dueWeight,
      dueDates,
      todayFutureWeight,
    });
  }

  // 3. Build directory summary per student (O(1) fast path for active students; per-date check for mid-range boyong/lulus)
  const result = new Map<string, StudentDirectoryDisciplineSummary>();

  for (const student of students) {
    const byProg = absenceMap.get(student.id);
    const byPil = pillarAbsenceMap.get(student.id);
    const followedProgramIds: string[] = [];
    const programScores: StudentDirectoryDisciplineSummary['programScores'] = [];

    const pillarScheduledWeight = new Map<string, number>();
    const pillarMatchedSchedule = new Set<string>();

    let aggTotalWeight = 0;
    let aggHadirWeight = 0;
    let aggSakitWeight = 0;
    let aggIzinWeight = 0;
    let aggAlfaWeight = 0;
    let aggAbsentEvents = 0;

    let weightedProgramSum = 0;
    let totalProgramBobot = 0;
    let fallbackProgramSum = 0;
    let fallbackProgramCount = 0;

    for (const prog of targetPrograms) {
      const range = programDateRange.get(prog.id);
      const activeAtStart = range
        ? isStudentActiveOnDate(student, range.start)
        : isStudentActiveOnDate(student, todayStr);
      const activeAtEnd = range
        ? isStudentActiveOnDate(student, range.end)
        : activeAtStart;
      const isFullRangeActive = activeAtStart && activeAtEnd;
      const isMidRangeDeactivated = activeAtStart && !activeAtEnd;

      const absBucket = byProg?.get(prog.id);
      const progSchedules = enrichedSchedulesByProgram.get(prog.id) || [];

      let matchedAnySchedule = false;
      let scheduledWeight = 0;

      for (const item of progSchedules) {
        if (item.sch.unit !== 'semua' && student.unit !== item.sch.unit) {
          continue;
        }
        if (
          !matchesStudentGroup(
            student,
            item.targetField,
            item.normalizedTarget,
            prog.id
          )
        ) {
          continue;
        }
        matchedAnySchedule = true;
        let itemWeightAdded = 0;
        if (isFullRangeActive) {
          itemWeightAdded = item.dueWeight;
          if (
            item.todayFutureWeight > 0 &&
            absBucket?.absentTodaySchedules.has(item.sch.id)
          ) {
            itemWeightAdded += item.todayFutureWeight;
          }
        } else if (isMidRangeDeactivated) {
          let activeDaysCount = 0;
          for (const dateStr of item.dueDates) {
            if (isStudentActiveOnDate(student, dateStr)) {
              activeDaysCount += 1;
            }
          }
          itemWeightAdded = activeDaysCount * item.unitWeight;
          if (
            item.todayFutureWeight > 0 &&
            isStudentActiveOnDate(student, todayStr) &&
            absBucket?.absentTodaySchedules.has(item.sch.id)
          ) {
            itemWeightAdded += item.todayFutureWeight;
          }
        }
        scheduledWeight += itemWeightAdded;

        if (isCombinedPillarMode && item.pillarId) {
          pillarMatchedSchedule.add(item.pillarId);
          pillarScheduledWeight.set(
            item.pillarId,
            (pillarScheduledWeight.get(item.pillarId) || 0) + itemWeightAdded
          );
        }
      }

      const sakitW = absBucket?.sakitWeight || 0;
      const izinW = absBucket?.izinWeight || 0;
      const alfaW = absBucket?.alfaWeight || 0;
      const events = absBucket?.absentEvents || 0;
      const enrolled = matchedAnySchedule || events > 0;
      if (!enrolled) continue;

      followedProgramIds.push(prog.id);
      const absentW = sakitW + izinW + alfaW;
      const totalW = Math.max(scheduledWeight, absentW);
      const hadirW = Math.max(0, totalW - absentW);
      const score = computeScoreFromWeights(
        totalW,
        sakitW,
        izinW,
        alfaW,
        scoreSettings
      );
      const unitLabel =
        prog.satuan_label ||
        (prog.counting_mode === 'per_jp' ? 'JP' : 'Kegiatan');

      programScores.push({
        programId: prog.id,
        programName: prog.nama,
        score,
        unitLabel,
        alfaWeight: alfaW,
        izinWeight: izinW,
        sakitWeight: sakitW,
      });

      aggTotalWeight += totalW;
      aggHadirWeight += hadirW;
      aggSakitWeight += sakitW;
      aggIzinWeight += izinW;
      aggAlfaWeight += alfaW;
      aggAbsentEvents += events;

      if (score !== null && Number.isFinite(score)) {
        fallbackProgramSum += score;
        fallbackProgramCount += 1;
        if (Number.isFinite(prog.bobot_skor) && prog.bobot_skor > 0) {
          weightedProgramSum += score * prog.bobot_skor;
          totalProgramBobot += prog.bobot_skor;
        }
      }
    }

    if (isCombinedPillarMode && activePillars.length > 0) {
      const pillarScores: NonNullable<
        StudentDirectoryDisciplineSummary['pillarScores']
      > = [];
      let pWeightedSum = 0;
      let pTotalBobot = 0;
      let pFallbackSum = 0;
      let pFallbackCount = 0;
      const warningPillarNames: string[] = [];
      const alfaBrakePillarNames: string[] = [];

      let pilAggTotal = 0;
      let pilAggHadir = 0;
      let pilAggSakit = 0;
      let pilAggIzin = 0;
      let pilAggAlfa = 0;
      let pilAggEvents = 0;

      for (const pillar of activePillars) {
        const pAbs = byPil?.get(pillar.id);
        const pSakit = pAbs?.sakitWeight || 0;
        const pIzin = pAbs?.izinWeight || 0;
        const pAlfa = pAbs?.alfaWeight || 0;
        const pEvents = pAbs?.absentEvents || 0;
        const pEnrolled = pillarMatchedSchedule.has(pillar.id) || pEvents > 0;
        if (!pEnrolled) continue;

        const pSched = pillarScheduledWeight.get(pillar.id) || 0;
        const pAbsent = pSakit + pIzin + pAlfa;
        const pTotal = Math.max(pSched, pAbsent);
        const pHadir = Math.max(0, pTotal - pAbsent);
        const pScore = computeScoreFromWeights(
          pTotal,
          pSakit,
          pIzin,
          pAlfa,
          scoreSettings
        );
        const maxAlfa =
          typeof pillar.batas_alfa_kritis === 'number' &&
          Number.isFinite(pillar.batas_alfa_kritis) &&
          pillar.batas_alfa_kritis > 0
            ? Math.round(pillar.batas_alfa_kritis)
            : null;
        const pAlfaBrake = maxAlfa !== null && pAlfa >= maxAlfa;
        const pBelowWarning =
          pScore !== null &&
          Number.isFinite(pScore) &&
          pScore < warningThreshold;

        if (pAlfaBrake) alfaBrakePillarNames.push(pillar.nama);
        if (pBelowWarning) warningPillarNames.push(pillar.nama);

        pillarScores.push({
          pillarId: pillar.id,
          pillarName: pillar.nama,
          bobot: pillar.bobot,
          score: pScore,
          alfaWeight: pAlfa,
          izinWeight: pIzin,
          sakitWeight: pSakit,
          isBelowWarning: pBelowWarning,
          alfaBrakeTriggered: pAlfaBrake,
        });

        pilAggTotal += pTotal;
        pilAggHadir += pHadir;
        pilAggSakit += pSakit;
        pilAggIzin += pIzin;
        pilAggAlfa += pAlfa;
        pilAggEvents += pEvents;

        if (pScore !== null && Number.isFinite(pScore)) {
          pFallbackSum += pScore;
          pFallbackCount += 1;
          if (Number.isFinite(pillar.bobot) && pillar.bobot > 0) {
            pWeightedSum += pScore * pillar.bobot;
            pTotalBobot += pillar.bobot;
          }
        }
      }

      let finalScore: number | null = null;
      if (pTotalBobot > 0) {
        const avg = pWeightedSum / pTotalBobot;
        finalScore = Number.isFinite(avg)
          ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
          : null;
      } else if (pFallbackCount > 0) {
        const avg = pFallbackSum / pFallbackCount;
        finalScore = Number.isFinite(avg)
          ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
          : null;
      }

      const alfaBrakeTriggered = alfaBrakePillarNames.length > 0;
      const { predikat, tone } = applyAlfaBrakeToPredikat(
        finalScore,
        alfaBrakeTriggered
      );
      const isSakitOnlyPerfect =
        finalScore === 100 &&
        pilAggAlfa === 0 &&
        pilAggIzin === 0 &&
        pilAggSakit > 0;

      result.set(student.id, {
        score: finalScore,
        predikat,
        tone,
        unitLabel: 'Bobot',
        totalWeight: pilAggTotal,
        hadirWeight: pilAggHadir,
        sakitWeight: pilAggSakit,
        izinWeight: pilAggIzin,
        alfaWeight: pilAggAlfa,
        absentEvents: pilAggEvents,
        followedProgramIds,
        programScores,
        scoringMode: 'pillar',
        pillarScores,
        hasPillarWarning: warningPillarNames.length > 0,
        warningPillarNames,
        alfaBrakeTriggered,
        alfaBrakePillarNames,
        isSakitOnlyPerfect,
      });
      continue;
    }

    let finalScore: number | null = null;
    if (programFilter !== 'semua' && programScores.length === 1) {
      finalScore = programScores[0].score;
    } else if (totalProgramBobot > 0) {
      const avg = weightedProgramSum / totalProgramBobot;
      finalScore = Number.isFinite(avg)
        ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
        : null;
    } else if (fallbackProgramCount > 0) {
      const avg = fallbackProgramSum / fallbackProgramCount;
      finalScore = Number.isFinite(avg)
        ? Math.min(100, Math.max(0, Math.round(avg * 10) / 10))
        : null;
    }

    const { predikat, tone } = getProgramScoreMeta(finalScore);
    const resolvedUnitLabel =
      programFilter !== 'semua' && targetPrograms[0]
        ? targetPrograms[0].satuan_label ||
          (targetPrograms[0].counting_mode === 'per_jp' ? 'JP' : 'Kegiatan')
        : 'Gabungan';
    const isSakitOnlyPerfect =
      finalScore === 100 &&
      aggAlfaWeight === 0 &&
      aggIzinWeight === 0 &&
      aggSakitWeight > 0;

    result.set(student.id, {
      score: finalScore,
      predikat,
      tone,
      unitLabel: resolvedUnitLabel,
      totalWeight: aggTotalWeight,
      hadirWeight: aggHadirWeight,
      sakitWeight: aggSakitWeight,
      izinWeight: aggIzinWeight,
      alfaWeight: aggAlfaWeight,
      absentEvents: aggAbsentEvents,
      followedProgramIds,
      programScores,
      scoringMode: 'program',
      isSakitOnlyPerfect,
    });
  }

  return result;
}



