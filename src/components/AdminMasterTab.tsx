import React, { Suspense, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Link2,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  isPlaceholderUserUid,
  type AttendanceBatchImportResult,
  type UpdateMasterUserInput,
} from '../services/dataService';
import { isOnlineMode } from '../services/firebaseClient';
import { AdminAttendanceImportPanel } from './AdminAttendanceImportPanel';
import { AdminGroupMigrationModal } from './admin/AdminGroupMigrationModal';
import { AdminNisUpdateModal } from './admin/AdminNisUpdateModal';
import type {
  Activity,
  ActivityMode,
  DayOfWeek,
  GroupCategory,
  JournalPolicy,
  MasterConfigBundle,
  MasterDataBundle,
  Schedule,
  ScheduleOverride,
  ScheduleUnit,
  Student,
  StudentLifecycleStatus,
  UnitFilter,
  UnitType,
  UserProfile,
  UserRole,
} from '../types';
import {
  buildStudentsCsv,
  deriveDefaultPinWali,
  downloadCsvFile,
  filterByUnit,
  getUserName,
  normalizePinWali,
  parseStudentsCsv,
  slugifyFilenameSegment,
} from '../utils/attendanceUtils';
import {
  formatScheduleDays,
  getLocalDateString,
  getTargetTypeLabel,
  parseScheduleDays,
  SPECIFIC_DAYS,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  formatTeacherLabelDisplay,
  formatTwoTierGroupValue,
  getActivityDefaultWeight,
  getActivityPillarId,
  getDisciplinePillars,
  getRawActivityTeacherLabel,
  getStudentGroupValue,
  inferActivityProgramId,
  parseTwoTierGroupValue,
  TEACHER_LABEL_AUTO_USTADZ,
} from '../utils/masterConfigUtils';

const AdminArchiveCenterPanel = React.lazy(() =>
  import('./admin/AdminArchiveCenterPanel').then((m) => ({
    default: m.AdminArchiveCenterPanel,
  }))
);
const AdminConfigPanel = React.lazy(() =>
  import('./admin/AdminConfigPanel').then((m) => ({
    default: m.AdminConfigPanel,
  }))
);
const AdminPeriodCloseWizard = React.lazy(() =>
  import('./admin/AdminPeriodCloseWizard').then((m) => ({
    default: m.AdminPeriodCloseWizard,
  }))
);

const LazySubPanelFallback: React.FC<{ label?: string }> = ({
  label = 'Memuat panel...',
}) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-8 flex items-center justify-center gap-2.5 text-sm text-slate-500">
    <Loader2 className="w-4 h-4 animate-spin text-emerald-700 shrink-0" />
    <span>{label}</span>
  </div>
);

interface AdminMasterTabProps {
  currentUserUid: string;
  currentUserName?: string;
  unitFilter: UnitFilter;
  bundle: MasterDataBundle;
  overrides?: ScheduleOverride[];
  students: Student[];
  activities: Activity[];
  schedules: Schedule[];
  users: UserProfile[];
  dataVersion: number;
  lastSyncedAt: string;
  onBundleUpdated?: (nextBundle: MasterDataBundle) => void;
  onSaveConfig: (nextConfig: MasterConfigBundle) => Promise<void>;
  onSaveStudents: (students: Student[]) => Promise<void>;
  onAddActivity: (data: Omit<Activity, 'id'>) => Promise<Activity | void>;
  onUpdateActivity: (activity: Activity) => Promise<void>;
  onToggleArchiveActivity: (id: string, aktif: boolean) => Promise<void>;
  onDeleteActivity: (id: string) => Promise<void>;
  onAddSchedule: (data: Omit<Schedule, 'id'>) => Promise<void>;
  onUpdateSchedule: (schedule: Schedule) => Promise<void>;
  onToggleArchiveSchedule: (id: string, aktif: boolean) => Promise<void>;
  onDeleteSchedule: (id: string) => Promise<void>;
  onAddUser: (
    data: Omit<UserProfile, 'uid'> & { uid?: string; password?: string }
  ) => Promise<void>;
  onUpdateUser: (input: UpdateMasterUserInput) => Promise<void>;
  onSendPasswordReset?: (email: string) => Promise<void>;
  onToggleUserStatus: (uid: string) => Promise<void>;
  onDeleteUser: (uid: string) => Promise<void>;
  onSeedFirestore?: () => Promise<void>;
  onAttendanceImported?: (result: AttendanceBatchImportResult) => void;
  onNotify: (message: string) => void;
}

type MasterSubTab =
  | 'santri'
  | 'kegiatan'
  | 'jadwal'
  | 'pengguna'
  | 'impor_absensi'
  | 'pengaturan'
  | 'arsip_periode';
type RoleFilter = 'semua' | UserRole;
type StudentStatusFilter = 'semua' | StudentLifecycleStatus;

const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  guru: 'Guru / Ustadz',
  wali_santri: 'Wali Santri',
};

const STUDENT_STATUS_LABELS: Record<StudentLifecycleStatus, string> = {
  aktif: 'Aktif',
  lulus: 'Lulus',
  boyong: 'Boyong / Pindah',
  cuti: 'Cuti',
};

const JOURNAL_POLICY_LABELS: Record<JournalPolicy, string> = {
  off: 'Nonaktif',
  opsional: 'Opsional',
  wajib: 'Wajib',
};

function resolveStudentStatus(s: Student): StudentLifecycleStatus {
  if (s.status) return s.status;
  return s.status_aktif === false ? 'boyong' : 'aktif';
}

function buildSyncedStudentGroups(
  groupsDraft: Record<string, string | string[]>,
  categories: GroupCategory[]
): {
  groups: Record<string, string | string[]>;
  kelas_formal: string;
  kelas_madin: string;
  kelompok_belajar: string;
} {
  const cleanGroups: Record<string, string | string[]> = {};
  const catModeMap = new Map(categories.map((c) => [c.id, c.mode_pilih]));

  for (const [catId, rawVal] of Object.entries(groupsDraft)) {
    const mode = catModeMap.get(catId);
    if (mode === 'multi' || Array.isArray(rawVal)) {
      const list = (Array.isArray(rawVal) ? rawVal : [rawVal])
        .map((v) => String(v ?? '').trim())
        .filter((v) => v && v !== '-');
      cleanGroups[catId] = Array.from(new Set(list));
    } else {
      const val = String(rawVal ?? '').trim();
      cleanGroups[catId] = val === '-' ? '' : val;
    }
  }

  const getSingleLegacy = (key: string): string => {
    const val = cleanGroups[key];
    if (Array.isArray(val)) return val[0] || '-';
    if (typeof val === 'string' && val.trim()) return val.trim();
    return '-';
  };

  return {
    groups: cleanGroups,
    kelas_formal: getSingleLegacy('kelas_formal'),
    kelas_madin: getSingleLegacy('kelas_madin'),
    kelompok_belajar: getSingleLegacy('kelompok_belajar'),
  };
}

function buildInitialGroupsDraft(
  categories: GroupCategory[],
  student?: Student
): Record<string, string | string[]> {
  const draft: Record<string, string | string[]> = {};
  if (student?.groups) {
    for (const [k, v] of Object.entries(student.groups)) {
      draft[k] = Array.isArray(v) ? [...v] : v;
    }
  }
  for (const cat of categories) {
    const raw = student ? getStudentGroupValue(student, cat.id) : '';
    if (cat.mode_pilih === 'multi') {
      draft[cat.id] = Array.isArray(raw) ? raw : raw ? [raw] : [];
    } else {
      draft[cat.id] = Array.isArray(raw) ? raw[0] || '' : raw || '';
    }
  }
  return draft;
}

export const AdminMasterTab: React.FC<AdminMasterTabProps> = ({
  currentUserUid,
  currentUserName = 'Admin',
  unitFilter,
  bundle,
  overrides = [],
  students,
  activities,
  schedules,
  users,
  dataVersion,
  lastSyncedAt,
  onBundleUpdated,
  onSaveConfig,
  onSaveStudents,
  onAddActivity,
  onUpdateActivity,
  onToggleArchiveActivity,
  onDeleteActivity,
  onAddSchedule,
  onUpdateSchedule,
  onToggleArchiveSchedule,
  onDeleteSchedule,
  onAddUser,
  onUpdateUser,
  onSendPasswordReset,
  onToggleUserStatus,
  onDeleteUser,
  onSeedFirestore,
  onAttendanceImported,
  onNotify,
}) => {
  const online = isOnlineMode();
  const [subTab, setSubTab] = useState<MasterSubTab>('santri');
  const [savingConfig, setSavingConfig] = useState(false);
  const [confirmSeedFirestore, setConfirmSeedFirestore] = useState(false);
  const [seedingFirestore, setSeedingFirestore] = useState(false);
  const [closeWizardOpen, setCloseWizardOpen] = useState(false);
  const [archiveRefreshToken, setArchiveRefreshToken] = useState(0);

  // Master config derivatives
  const programs = bundle.config.programs;
  const activePrograms = useMemo(
    () => programs.filter((p) => p.aktif !== false),
    [programs]
  );
  const programMap = useMemo(
    () => new Map(programs.map((p) => [p.id, p])),
    [programs]
  );
  const defaultProgramId = activePrograms[0]?.id || programs[0]?.id || 'ponpes';

  const groupCategories = useMemo(
    () => [...bundle.config.group_categories].sort((a, b) => a.urutan - b.urutan),
    [bundle.config.group_categories]
  );
  const activeGroupCategories = useMemo(
    () => groupCategories.filter((c) => c.aktif !== false),
    [groupCategories]
  );
  const groupCategoryMap = useMemo(
    () => new Map(groupCategories.map((c) => [c.id, c])),
    [groupCategories]
  );

  const subjects = bundle.config.subjects;
  const subjectMap = useMemo(
    () => new Map(subjects.map((s) => [s.id, s])),
    [subjects]
  );

  const disciplinePillars = useMemo(
    () => getDisciplinePillars(bundle.config.score_settings),
    [bundle.config.score_settings]
  );
  const pillarNameMap = useMemo(
    () => new Map(disciplinePillars.map((p) => [p.id, p.nama])),
    [disciplinePillars]
  );

  const resolveDefaultWeightForActivity = (
    act: Activity | undefined,
    prog: { counting_mode?: string } | undefined
  ): number => {
    if (act) {
      const explicit =
        bundle.config.score_settings.activity_default_weight?.[act.id];
      if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 1) {
        return Math.min(12, Math.max(1, Math.round(explicit)));
      }
      if (prog?.counting_mode === 'per_jp') {
        return 2;
      }
      return getActivityDefaultWeight(act, bundle.config.score_settings);
    }
    return prog?.counting_mode === 'per_jp' ? 2 : 1;
  };

  // Merge configured category options with existing student values so legacy options always appear
  const { categoryOptionsMap, categorySubOptionsMap } = useMemo(() => {
    const optMap = new Map<string, string[]>();
    const subMap = new Map<string, string[]>();
    for (const cat of groupCategories) {
      const isTwoTier = cat.mode_pilih === 'single' && cat.jumlah_lapis === 2;
      const set = new Set<string>();
      const subSet = new Set<string>();
      for (const opt of cat.opsi) {
        const clean = opt.trim();
        if (!clean || clean === '-') continue;
        if (isTwoTier) {
          const parsed = parseTwoTierGroupValue(clean);
          if (parsed.lapis1) set.add(parsed.lapis1);
          if (parsed.lapis2) subSet.add(parsed.lapis2);
        } else {
          set.add(clean);
        }
      }
      if (isTwoTier) {
        for (const sub of cat.sub_opsi || []) {
          const clean = sub.trim();
          if (clean && clean !== '-') subSet.add(clean);
        }
      }
      for (const s of students) {
        const raw = getStudentGroupValue(s, cat.id);
        const vals = Array.isArray(raw) ? raw : [raw];
        for (const item of vals) {
          const clean = item.trim();
          if (!clean || clean === '-') continue;
          if (isTwoTier) {
            const parsed = parseTwoTierGroupValue(clean);
            if (parsed.lapis1) set.add(parsed.lapis1);
            if (parsed.lapis2) subSet.add(parsed.lapis2);
          } else {
            set.add(clean);
          }
        }
      }
      optMap.set(
        cat.id,
        Array.from(set).sort((a, b) =>
          a.localeCompare(b, 'id', { numeric: true })
        )
      );
      if (isTwoTier) {
        subMap.set(
          cat.id,
          Array.from(subSet).sort((a, b) =>
            a.localeCompare(b, 'id', { numeric: true })
          )
        );
      }
    }
    return { categoryOptionsMap: optMap, categorySubOptionsMap: subMap };
  }, [groupCategories, students]);

  const handleSaveConfig = async (nextConfig: MasterConfigBundle) => {
    setSavingConfig(true);
    try {
      await onSaveConfig(nextConfig);
    } finally {
      setSavingConfig(false);
    }
  };
  const needsInitialFirestoreSeed =
    online &&
    Boolean(onSeedFirestore) &&
    (students.length === 0 || activities.length === 0 || schedules.length === 0);

  // Filtered views based on top Unit Filter
  const unitScopedStudents = useMemo(
    () => filterByUnit(students, unitFilter),
    [students, unitFilter]
  );
  const activeUnitStudentsCount = useMemo(
    () => unitScopedStudents.filter((s) => s.status_aktif !== false).length,
    [unitScopedStudents]
  );
  const visibleSchedules = useMemo(
    () => filterByUnit(schedules, unitFilter),
    [schedules, unitFilter]
  );
  const activeScheduleCount = useMemo(
    () => visibleSchedules.filter((s) => s.aktif !== false).length,
    [visibleSchedules]
  );
  const visibleUsers = useMemo(() => {
    if (unitFilter === 'semua') return users;
    return users.filter(
      (u) => u.unit === unitFilter || Boolean(u.units?.includes(unitFilter))
    );
  }, [users, unitFilter]);

  // --- CSV Bulk Import & Bulk NIS Update State ---
  const csvFileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState('');
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [importingCsv, setImportingCsv] = useState(false);
  const [showNisUpdateModal, setShowNisUpdateModal] = useState(false);
  const [showGroupMigrationModal, setShowGroupMigrationModal] = useState(false);

  const csvPreview = useMemo(() => {
    if (!csvText.trim()) return { parsed: [], errors: [] };
    return parseStudentsCsv(csvText);
  }, [csvText]);

  // --- Student Search, Status Filter & Quick Add ---
  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] =
    useState<StudentStatusFilter>('aktif');
  const [showQuickAddStudent, setShowQuickAddStudent] = useState(false);
  const [newStudentNis, setNewStudentNis] = useState('');
  const [newStudentPin, setNewStudentPin] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentUnit, setNewStudentUnit] = useState<UnitType>(
    unitFilter === 'putri' ? 'putri' : 'putra'
  );
  const [newStudentStatus, setNewStudentStatus] =
    useState<StudentLifecycleStatus>('aktif');
  const [newStudentTanggalNonaktif, setNewStudentTanggalNonaktif] = useState('');
  const [newStudentAlasanNonaktif, setNewStudentAlasanNonaktif] = useState('');
  const [newStudentGroups, setNewStudentGroups] = useState<
    Record<string, string | string[]>
  >(() => buildInitialGroupsDraft(activeGroupCategories));
  const [newStudentManualCats, setNewStudentManualCats] = useState<
    Record<string, boolean>
  >({});
  const [newStudentProgramIds, setNewStudentProgramIds] = useState<
    Record<string, string>
  >({});
  const [showQuickAddProgramIds, setShowQuickAddProgramIds] = useState(false);
  const [savingStudent, setSavingStudent] = useState(false);

  // --- Edit Single Student Modal State ---
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [editStudentNis, setEditStudentNis] = useState('');
  const [editStudentPin, setEditStudentPin] = useState('');
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentUnit, setEditStudentUnit] = useState<UnitType>('putra');
  const [editStudentStatus, setEditStudentStatus] =
    useState<StudentLifecycleStatus>('aktif');
  const [editStudentTanggalNonaktif, setEditStudentTanggalNonaktif] =
    useState('');
  const [editStudentAlasanNonaktif, setEditStudentAlasanNonaktif] = useState('');
  const [editStudentGroups, setEditStudentGroups] = useState<
    Record<string, string | string[]>
  >({});
  const [editStudentManualCats, setEditStudentManualCats] = useState<
    Record<string, boolean>
  >({});
  const [editStudentProgramIds, setEditStudentProgramIds] = useState<
    Record<string, string>
  >({});
  const [showEditProgramIds, setShowEditProgramIds] = useState(false);
  const [savingEditStudent, setSavingEditStudent] = useState(false);
  const [editStudentError, setEditStudentError] = useState<string | null>(null);

  // --- Refs for Smooth Guru Edit Scroll & Focus ---
  const userFormSectionRef = useRef<HTMLElement>(null);
  const userNameInputRef = useRef<HTMLInputElement>(null);

  // --- Activity Form State (Create + Edit) ---
  const [editingActId, setEditingActId] = useState<string | null>(null);
  const [actProgramId, setActProgramId] = useState<string>(defaultProgramId);
  const [actPillarId, setActPillarId] = useState<string>(() =>
    getActivityPillarId(
      { program_id: defaultProgramId },
      bundle.config.score_settings
    )
  );
  const [actPillarTouched, setActPillarTouched] = useState(false);
  const [actMode, setActMode] = useState<ActivityMode>('non_kbm');
  const [actName, setActName] = useState('');
  const [actTime, setActTime] = useState('05:00');
  const [actTarget, setActTarget] = useState<string>(
    activeGroupCategories[0]?.id || 'kelompok_belajar'
  );
  const [actJournalPolicy, setActJournalPolicy] =
    useState<JournalPolicy>('off');
  const [actJournalRef, setActJournalRef] = useState(true);
  const [actJournalFollowUp, setActJournalFollowUp] = useState(false);
  const [actJournalInternal, setActJournalInternal] = useState(false);
  const [actWajibFoto, setActWajibFoto] = useState(true);
  const [actGuruFleksibel, setActGuruFleksibel] = useState(false);
  const [actTeacherPreset, setActTeacherPreset] = useState<
    'guru' | 'ustadz_ustadzah' | 'Pendamping' | '__custom__'
  >('guru');
  const [actTeacherCustom, setActTeacherCustom] = useState('');
  const [savingAct, setSavingAct] = useState(false);
  const [archivingActId, setArchivingActId] = useState<string | null>(null);
  const [confirmDeleteActId, setConfirmDeleteActId] = useState<string | null>(
    null
  );
  const [activityProgramFilter, setActivityProgramFilter] =
    useState<string>('semua');

  // --- Schedule Form State (Create + Edit) & Filters ---
  const teacherCandidates = useMemo(
    () =>
      users.filter((u) => u.status_aktif !== false && u.role !== 'wali_santri'),
    [users]
  );
  const sortedActivities = useMemo(
    () =>
      [...activities].sort((a, b) => {
        const activeDiff =
          Number(b.aktif !== false) - Number(a.aktif !== false);
        if (activeDiff !== 0) return activeDiff;
        const timeA = a.jam_mulai || '99:99';
        const timeB = b.jam_mulai || '99:99';
        if (timeA !== timeB) return timeA.localeCompare(timeB);
        return a.nama_kegiatan.localeCompare(b.nama_kegiatan, 'id');
      }),
    [activities]
  );

  const [editingSchId, setEditingSchId] = useState<string | null>(null);
  const [schProgramId, setSchProgramId] = useState<string>(
    sortedActivities[0]
      ? inferActivityProgramId(sortedActivities[0])
      : defaultProgramId
  );
  const [schActId, setSchActId] = useState<string>(
    sortedActivities[0]?.id || ''
  );
  const [schSubjectId, setSchSubjectId] = useState<string>('');
  const [schDays, setSchDays] = useState<DayOfWeek[]>(['Setiap Hari']);
  const [schUnit, setSchUnit] = useState<ScheduleUnit>(
    unitFilter === 'putri' ? 'putri' : 'putra'
  );
  const [schJamMulai, setSchJamMulai] = useState<string>(
    sortedActivities[0]?.jam_mulai || ''
  );
  const [schJamSelesai, setSchJamSelesai] = useState<string>('');
  const [schJamKeLabel, setSchJamKeLabel] = useState<string>('');
  const [schJpWeight, setSchJpWeight] = useState<number>(2);
  const [schGroup, setSchGroup] = useState('');
  const [schManualGroup, setSchManualGroup] = useState(false);
  const [schTeacherId, setSchTeacherId] = useState<string>(
    teacherCandidates[0]?.uid || ''
  );
  const [savingSch, setSavingSch] = useState(false);
  const [archivingSchId, setArchivingSchId] = useState<string | null>(null);
  const [confirmDeleteSchId, setConfirmDeleteSchId] = useState<string | null>(
    null
  );
  const [scheduleProgramFilter, setScheduleProgramFilter] =
    useState<string>('semua');
  const [scheduleTeacherFilter, setScheduleTeacherFilter] =
    useState<string>('semua');
  const [scheduleActivityFilter, setScheduleActivityFilter] =
    useState<string>('semua');
  const [scheduleDayFilters, setScheduleDayFilters] = useState<DayOfWeek[]>([]);
  const [showArchivedSchedules, setShowArchivedSchedules] = useState(false);

  // --- User (Guru / Admin) Form & Filter State ---
  const [editingUserUid, setEditingUserUid] = useState<string | null>(null);
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [showUserPassword, setShowUserPassword] = useState(false);
  const [showManualUidField, setShowManualUidField] = useState(false);
  const [userCustomUid, setUserCustomUid] = useState('');
  const [userRole, setUserRole] = useState<UserRole>('guru');
  const [userUnit, setUserUnit] = useState<UnitType>(
    unitFilter === 'putri' ? 'putri' : 'putra'
  );
  const [userExtraUnits, setUserExtraUnits] = useState<UnitType[]>([]);
  const [userProgramIds, setUserProgramIds] = useState<string[]>([]);
  const [savingUser, setSavingUser] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [userFormError, setUserFormError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('semua');
  const [userSearch, setUserSearch] = useState('');
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(
    null
  );
  const [copiedPortalLink, setCopiedPortalLink] = useState(false);

  const generalWaliLink = useMemo(() => {
    if (typeof window === 'undefined') return '?wali=1';
    return `${window.location.origin}${window.location.pathname}?wali=1`;
  }, []);

  const studentStatusCounts = useMemo(() => {
    const counts: Record<StudentStatusFilter, number> = {
      semua: unitScopedStudents.length,
      aktif: 0,
      lulus: 0,
      boyong: 0,
      cuti: 0,
    };
    for (const s of unitScopedStudents) {
      counts[resolveStudentStatus(s)] += 1;
    }
    return counts;
  }, [unitScopedStudents]);

  const filteredStudentRows = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return unitScopedStudents
      .filter((s) => {
        if (
          studentStatusFilter !== 'semua' &&
          resolveStudentStatus(s) !== studentStatusFilter
        ) {
          return false;
        }
        if (!q) return true;
        if (
          (s.nis || '').toLowerCase().includes(q) ||
          (s.nis_lama || '').toLowerCase().includes(q) ||
          s.nama.toLowerCase().includes(q) ||
          s.kelas_formal.toLowerCase().includes(q) ||
          s.kelas_madin.toLowerCase().includes(q) ||
          s.kelompok_belajar.toLowerCase().includes(q)
        ) {
          return true;
        }
        if (s.groups) {
          for (const val of Object.values(s.groups)) {
            if (Array.isArray(val)) {
              if (val.some((item) => item.toLowerCase().includes(q))) return true;
            } else if (typeof val === 'string' && val.toLowerCase().includes(q)) {
              return true;
            }
          }
        }
        return false;
      })
      .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  }, [unitScopedStudents, studentStatusFilter, studentSearch]);

  const scheduledTeacherUids = useMemo(
    () => new Set(schedules.map((s) => s.guru_utama_id)),
    [schedules]
  );

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return visibleUsers
      .filter((u) => {
        if (u.role === 'wali_santri') return false;
        if (roleFilter === 'guru') {
          if (
            u.role !== 'guru' &&
            !(u.role === 'admin' && scheduledTeacherUids.has(u.uid))
          ) {
            return false;
          }
        } else if (roleFilter !== 'semua' && u.role !== roleFilter) {
          return false;
        }
        if (!q) return true;
        return (
          u.nama.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  }, [visibleUsers, roleFilter, userSearch, scheduledTeacherUids]);

  const filteredActivityRows = useMemo(() => {
    return sortedActivities.filter((act) => {
      if (activityProgramFilter === 'semua') return true;
      return inferActivityProgramId(act) === activityProgramFilter;
    });
  }, [sortedActivities, activityProgramFilter]);

  const activitiesForScheduleForm = useMemo(() => {
    return sortedActivities.filter((act) => {
      const matchesProg = inferActivityProgramId(act) === schProgramId;
      if (!matchesProg) return false;
      if (act.aktif === false && act.id !== schActId) return false;
      return true;
    });
  }, [sortedActivities, schProgramId, schActId]);

  const resolvedScheduleActivityId = useMemo(() => {
    if (activitiesForScheduleForm.some((a) => a.id === schActId)) {
      return schActId;
    }
    return activitiesForScheduleForm[0]?.id || '';
  }, [activitiesForScheduleForm, schActId]);

  const activeScheduleActivity = useMemo(
    () => activities.find((a) => a.id === resolvedScheduleActivityId),
    [activities, resolvedScheduleActivityId]
  );

  const activeScheduleProgram = useMemo(
    () => programMap.get(schProgramId),
    [programMap, schProgramId]
  );

  const subjectsForScheduleForm = useMemo(() => {
    return subjects
      .filter(
        (subj) =>
          subj.program_id === schProgramId &&
          (subj.aktif !== false || subj.id === schSubjectId)
      )
      .sort((a, b) => a.nama_mapel.localeCompare(b.nama_mapel, 'id'));
  }, [subjects, schProgramId, schSubjectId]);

  const activeScheduleCategoryId = useMemo(() => {
    if (!activeScheduleActivity) return '';
    return (
      activeScheduleActivity.target_category_id ||
      activeScheduleActivity.tipe_target
    );
  }, [activeScheduleActivity]);

  const isAllUnitScheduleTarget = activeScheduleCategoryId === 'ALL_UNIT';

  const activeScheduleCategory = useMemo(
    () => groupCategoryMap.get(activeScheduleCategoryId),
    [groupCategoryMap, activeScheduleCategoryId]
  );

  const isTwoTierScheduleCategory = Boolean(
    activeScheduleCategory &&
      activeScheduleCategory.mode_pilih === 'single' &&
      activeScheduleCategory.jumlah_lapis === 2
  );

  // Pull group options from GroupCategory.opsi merged with existing student values in the chosen unit
  const { groupSuggestions, twoTierScheduleOptions } = useMemo(() => {
    if (!activeScheduleActivity || isAllUnitScheduleTarget) {
      return {
        groupSuggestions: [] as string[],
        twoTierScheduleOptions: { tier1: [] as string[], tier2: [] as string[] },
      };
    }
    const categoryId = activeScheduleCategoryId;
    const cat = groupCategoryMap.get(categoryId);
    const isTwoTier = Boolean(
      cat && cat.mode_pilih === 'single' && cat.jumlah_lapis === 2
    );

    if (isTwoTier && cat) {
      const tier1Set = new Set<string>();
      const subSet = new Set<string>();
      const tier2Set = new Set<string>();

      for (const opt of cat.opsi) {
        const parsed = parseTwoTierGroupValue(opt);
        if (parsed.lapis1) tier1Set.add(parsed.lapis1);
        if (parsed.lapis2) subSet.add(parsed.lapis2);
      }
      for (const sub of cat.sub_opsi || []) {
        const clean = sub.trim();
        if (clean && clean !== '-') subSet.add(clean);
      }
      students
        .filter(
          (s) =>
            s.status_aktif !== false &&
            (schUnit === 'semua' || s.unit === schUnit)
        )
        .forEach((s) => {
          const raw = getStudentGroupValue(s, categoryId);
          const vals = Array.isArray(raw) ? raw : [raw];
          for (const item of vals) {
            const parsed = parseTwoTierGroupValue(item);
            if (parsed.lapis1) tier1Set.add(parsed.lapis1);
            if (parsed.lapis2) {
              subSet.add(parsed.lapis2);
              tier2Set.add(
                formatTwoTierGroupValue(parsed.lapis1, parsed.lapis2)
              );
            }
          }
        });

      const sortedTier1 = Array.from(tier1Set).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true })
      );
      const sortedSubs = Array.from(subSet).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true })
      );
      for (const t1 of sortedTier1) {
        for (const sub of sortedSubs) {
          tier2Set.add(formatTwoTierGroupValue(t1, sub));
        }
      }
      const sortedTier2 = Array.from(tier2Set).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true })
      );

      return {
        groupSuggestions: [...sortedTier1, ...sortedTier2],
        twoTierScheduleOptions: { tier1: sortedTier1, tier2: sortedTier2 },
      };
    }

    const set = new Set<string>();
    if (cat) {
      for (const opt of cat.opsi) {
        const clean = opt.trim();
        if (clean && clean !== '-') set.add(clean);
      }
    }
    students
      .filter(
        (s) =>
          s.status_aktif !== false &&
          (schUnit === 'semua' || s.unit === schUnit)
      )
      .forEach((s) => {
        const raw = getStudentGroupValue(s, categoryId);
        const vals = Array.isArray(raw) ? raw : [raw];
        for (const item of vals) {
          const val = item.trim();
          if (val && val !== '-') set.add(val);
        }
      });
    const sorted = Array.from(set).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true })
    );
    return {
      groupSuggestions: sorted,
      twoTierScheduleOptions: { tier1: sorted, tier2: [] as string[] },
    };
  }, [
    activeScheduleActivity,
    isAllUnitScheduleTarget,
    activeScheduleCategoryId,
    groupCategoryMap,
    students,
    schUnit,
  ]);

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const archivedScheduleCount = useMemo(
    () => visibleSchedules.filter((s) => s.aktif === false).length,
    [visibleSchedules]
  );

  const scheduleFilterActivityOptions = useMemo(() => {
    if (scheduleProgramFilter === 'semua') return sortedActivities;
    return sortedActivities.filter(
      (a) => inferActivityProgramId(a) === scheduleProgramFilter
    );
  }, [sortedActivities, scheduleProgramFilter]);

  const filteredScheduleRows = useMemo(() => {
    return visibleSchedules
      .filter((sch) => {
        if (!showArchivedSchedules && sch.aktif === false) {
          return false;
        }
        const act = activityMap.get(sch.activity_id);
        const schProg =
          sch.program_id || (act ? inferActivityProgramId(act) : '');
        if (
          scheduleProgramFilter !== 'semua' &&
          schProg !== scheduleProgramFilter
        ) {
          return false;
        }
        if (
          scheduleTeacherFilter !== 'semua' &&
          sch.guru_utama_id !== scheduleTeacherFilter
        ) {
          return false;
        }
        if (
          scheduleActivityFilter !== 'semua' &&
          sch.activity_id !== scheduleActivityFilter
        ) {
          return false;
        }
        if (scheduleDayFilters.length > 0) {
          const parsedDays = parseScheduleDays(sch.hari);
          if (scheduleDayFilters.includes('Setiap Hari')) {
            if (!parsedDays.includes('Setiap Hari')) return false;
          } else {
            const activeOnSelectedDay =
              parsedDays.includes('Setiap Hari') ||
              scheduleDayFilters.some((d) => parsedDays.includes(d));
            if (!activeOnSelectedDay) return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        const activeDiff =
          Number(b.aktif !== false) - Number(a.aktif !== false);
        if (activeDiff !== 0) return activeDiff;
        const jamA = a.jam_mulai || activityMap.get(a.activity_id)?.jam_mulai || '99:99';
        const jamB = b.jam_mulai || activityMap.get(b.activity_id)?.jam_mulai || '99:99';
        if (jamA !== jamB) return jamA.localeCompare(jamB);
        return a.target_grup.localeCompare(b.target_grup, 'id', { numeric: true });
      });
  }, [
    visibleSchedules,
    showArchivedSchedules,
    scheduleProgramFilter,
    scheduleTeacherFilter,
    scheduleActivityFilter,
    scheduleDayFilters,
    activityMap,
  ]);

  // Handlers
  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
    };
    reader.readAsText(file);
    if (csvFileRef.current) csvFileRef.current.value = '';
  };

  const handleDownloadSampleCsv = () => {
    const sample = [
      'NIS,Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit,PinWali',
      '2025011,Abdullah Azzam,VII-A,Ula 1,Halaqah Al-Fatih,putra,0512',
      '2025012,Salman Al-Farisi,VIII-A,Wustha 1,Halaqah Al-Kindi,putra,1408',
      '2025013,Hafshah Az-Zahra,VII-A,Ula 1,Halaqah Al-Fatih,putri,',
    ].join('\n');
    const blob = new Blob(['\uFEFF' + sample], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'template-impor-santri.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportStudentsCsv = () => {
    if (filteredStudentRows.length === 0) return;
    const csv = buildStudentsCsv(filteredStudentRows);
    const today = getLocalDateString();
    const trimmedQuery = studentSearch.trim();
    const searchSlug = trimmedQuery
      ? slugifyFilenameSegment(trimmedQuery).slice(0, 32)
      : '';
    const filename = searchSlug
      ? `data-santri-${unitFilter}-filter-${searchSlug}-${today}.csv`
      : `data-santri-${unitFilter}-${today}.csv`;
    downloadCsvFile(csv, filename);
    onNotify(
      `Berhasil mengekspor ${filteredStudentRows.length} data santri ke file CSV.`
    );
  };

  const handleRunCsvImport = async () => {
    if (csvPreview.parsed.length === 0) return;
    setImportingCsv(true);
    try {
      const nextList =
        importMode === 'replace'
          ? csvPreview.parsed
          : [...students, ...csvPreview.parsed];
      await onSaveStudents(nextList);
      setCsvText('');
      onNotify(
        `Berhasil mengimpor ${csvPreview.parsed.length} data santri ke bundel master.`
      );
    } finally {
      setImportingCsv(false);
    }
  };

  const handleApplyBulkNisUpdates = async (
    nextStudents: Student[],
    updatedCount: number
  ) => {
    await onSaveStudents(nextStudents);
    onNotify(
      `NIS ${updatedCount} santri berhasil diperbarui tanpa mengubah riwayat absensi.`
    );
  };

  const handleToggleQuickAddStudent = () => {
    const nextOpen = !showQuickAddStudent;
    setShowQuickAddStudent(nextOpen);
    if (nextOpen) {
      setNewStudentGroups(buildInitialGroupsDraft(activeGroupCategories));
      setNewStudentManualCats({});
      setNewStudentProgramIds({});
      setShowQuickAddProgramIds(false);
      setNewStudentStatus('aktif');
      setNewStudentTanggalNonaktif('');
      setNewStudentAlasanNonaktif('');
    }
  };

  const handleAddSingleStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStudentName.trim()) return;
    setSavingStudent(true);
    try {
      const fallbackNis = `2025${String(students.length + 1).padStart(3, '0')}`;
      const resolvedNis = newStudentNis.trim() || fallbackNis;
      const synced = buildSyncedStudentGroups(newStudentGroups, groupCategories);

      const cleanProgramNums: Record<string, string> = {};
      for (const [progId, num] of Object.entries(newStudentProgramIds)) {
        const trimmed = num.trim();
        if (trimmed) cleanProgramNums[progId] = trimmed;
      }

      const created: Student = {
        id: `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        nis: resolvedNis,
        pin_wali: normalizePinWali(newStudentPin, resolvedNis),
        nama: newStudentName.trim(),
        kelas_formal: synced.kelas_formal,
        kelas_madin: synced.kelas_madin,
        kelompok_belajar: synced.kelompok_belajar,
        groups: synced.groups,
        unit: newStudentUnit,
        status: newStudentStatus,
        status_aktif: newStudentStatus === 'aktif',
        ...(Object.keys(cleanProgramNums).length > 0
          ? { nomor_induk_program: cleanProgramNums }
          : {}),
        ...(newStudentStatus !== 'aktif' && newStudentTanggalNonaktif.trim()
          ? { tanggal_nonaktif: newStudentTanggalNonaktif.trim() }
          : {}),
        ...(newStudentStatus !== 'aktif' && newStudentAlasanNonaktif.trim()
          ? { alasan_nonaktif: newStudentAlasanNonaktif.trim() }
          : {}),
      };
      await onSaveStudents([...students, created]);
      setNewStudentNis('');
      setNewStudentPin('');
      setNewStudentName('');
      setNewStudentGroups(buildInitialGroupsDraft(activeGroupCategories));
      setNewStudentProgramIds({});
      setNewStudentStatus('aktif');
      setNewStudentTanggalNonaktif('');
      setNewStudentAlasanNonaktif('');
      setShowQuickAddStudent(false);
      onNotify(`Santri ${created.nama} ditambahkan.`);
    } finally {
      setSavingStudent(false);
    }
  };

  const handleDeleteStudent = async (studentId: string) => {
    const next = students.filter((s) => s.id !== studentId);
    await onSaveStudents(next);
    if (editingStudent?.id === studentId) {
      setEditingStudent(null);
    }
    onNotify('Data santri dihapus dari bundel master.');
  };

  const handleOpenEditStudent = (student: Student) => {
    setEditingStudent(student);
    setEditStudentNis(student.nis || '');
    setEditStudentPin(
      student.pin_wali || deriveDefaultPinWali(student.nis || '')
    );
    setEditStudentName(student.nama || '');
    setEditStudentUnit(student.unit);
    setEditStudentStatus(resolveStudentStatus(student));
    setEditStudentTanggalNonaktif(student.tanggal_nonaktif || '');
    setEditStudentAlasanNonaktif(student.alasan_nonaktif || '');
    setEditStudentGroups(buildInitialGroupsDraft(groupCategories, student));
    setEditStudentManualCats({});
    setEditStudentProgramIds({ ...(student.nomor_induk_program || {}) });
    setShowEditProgramIds(
      Boolean(
        student.nomor_induk_program &&
          Object.keys(student.nomor_induk_program).length > 0
      )
    );
    setEditStudentError(null);
  };

  const handleCloseEditStudent = () => {
    if (savingEditStudent) return;
    setEditingStudent(null);
    setEditStudentError(null);
  };

  const handleSubmitEditStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;

    const cleanName = editStudentName.trim();
    const cleanNis = editStudentNis.trim();
    if (!cleanName) {
      setEditStudentError('Nama santri tidak boleh kosong.');
      return;
    }
    if (!cleanNis) {
      setEditStudentError('NIS santri tidak boleh kosong.');
      return;
    }

    const duplicateNis = students.find(
      (s) =>
        s.id !== editingStudent.id &&
        (s.nis || '').trim().toLowerCase() === cleanNis.toLowerCase()
    );
    if (duplicateNis) {
      setEditStudentError(
        `NIS ${cleanNis} sudah digunakan oleh santri ${duplicateNis.nama}.`
      );
      return;
    }

    setEditStudentError(null);
    setSavingEditStudent(true);
    try {
      const synced = buildSyncedStudentGroups(
        editStudentGroups,
        groupCategories
      );
      const cleanProgramNums: Record<string, string> = {};
      for (const [progId, num] of Object.entries(editStudentProgramIds)) {
        const trimmed = num.trim();
        if (trimmed) cleanProgramNums[progId] = trimmed;
      }

      const oldNisTrimmed = (editingStudent.nis || '').trim();
      const resolvedNisLama =
        oldNisTrimmed && oldNisTrimmed !== cleanNis
          ? oldNisTrimmed
          : editingStudent.nis_lama;

      const updatedStudent: Student = {
        ...editingStudent,
        // Strictly preserve editingStudent.id
        id: editingStudent.id,
        nis: cleanNis,
        pin_wali: normalizePinWali(editStudentPin, cleanNis),
        nama: cleanName,
        kelas_formal: synced.kelas_formal,
        kelas_madin: synced.kelas_madin,
        kelompok_belajar: synced.kelompok_belajar,
        groups: synced.groups,
        unit: editStudentUnit,
        status: editStudentStatus,
        status_aktif: editStudentStatus === 'aktif',
        nis_lama: resolvedNisLama,
        nomor_induk_program:
          Object.keys(cleanProgramNums).length > 0 ? cleanProgramNums : undefined,
        tanggal_nonaktif:
          editStudentStatus !== 'aktif' && editStudentTanggalNonaktif.trim()
            ? editStudentTanggalNonaktif.trim()
            : undefined,
        alasan_nonaktif:
          editStudentStatus !== 'aktif' && editStudentAlasanNonaktif.trim()
            ? editStudentAlasanNonaktif.trim()
            : undefined,
      };
      const nextList = students.map((s) =>
        s.id === editingStudent.id ? updatedStudent : s
      );
      await onSaveStudents(nextList);
      setEditingStudent(null);
      onNotify(`Data santri "${updatedStudent.nama}" berhasil diperbarui.`);
    } catch (err) {
      setEditStudentError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan perubahan data santri.'
      );
    } finally {
      setSavingEditStudent(false);
    }
  };

  const handleCopyStudentWaliLink = async (student: Student) => {
    const pin = student.pin_wali || deriveDefaultPinWali(student.nis || '');
    const link = `${generalWaliLink}&nis=${encodeURIComponent(
      student.nis || ''
    )}&pin=${encodeURIComponent(pin)}`;
    try {
      await navigator.clipboard.writeText(link);
      onNotify(
        `Link wali santri ${student.nama} (NIS ${student.nis} · PIN ${pin}) disalin.`
      );
    } catch {
      onNotify(`Link santri: ${link}`);
    }
  };

  const handleCopyGeneralWaliLink = async () => {
    try {
      await navigator.clipboard.writeText(generalWaliLink);
      setCopiedPortalLink(true);
      onNotify('Link Portal Wali Santri berhasil disalin.');
      setTimeout(() => setCopiedPortalLink(false), 2500);
    } catch {
      onNotify(`Link Portal Wali: ${generalWaliLink}`);
    }
  };

  // Activity Create / Edit
  const handleStartEditActivity = (act: Activity) => {
    setEditingActId(act.id);
    setActProgramId(inferActivityProgramId(act));
    setActPillarId(getActivityPillarId(act, bundle.config.score_settings));
    setActPillarTouched(true);
    setActMode(act.mode || 'non_kbm');
    setActName(act.nama_kegiatan);
    setActTime(act.jam_mulai || '');
    setActTarget(act.target_category_id || act.tipe_target);
    setActJournalPolicy(act.mode_jurnal || 'off');
    setActJournalRef(act.jurnal_fields?.referensi ?? true);
    setActJournalFollowUp(act.jurnal_fields?.tindak_lanjut ?? false);
    setActJournalInternal(act.jurnal_fields?.catatan_internal ?? false);
    setActWajibFoto(act.wajib_foto !== false);
    setActGuruFleksibel(Boolean(act.guru_fleksibel));
    const rawTeacherLabel = getRawActivityTeacherLabel(
      act.id,
      bundle.config.score_settings
    );
    if (!rawTeacherLabel) {
      setActTeacherPreset('guru');
      setActTeacherCustom('');
    } else if (rawTeacherLabel === TEACHER_LABEL_AUTO_USTADZ) {
      setActTeacherPreset('ustadz_ustadzah');
      setActTeacherCustom('');
    } else if (rawTeacherLabel === 'Pendamping') {
      setActTeacherPreset('Pendamping');
      setActTeacherCustom('');
    } else {
      setActTeacherPreset('__custom__');
      setActTeacherCustom(rawTeacherLabel);
    }
    setConfirmDeleteActId(null);
  };

  const handleCancelEditActivity = () => {
    setEditingActId(null);
    setActProgramId(defaultProgramId);
    setActPillarId(
      getActivityPillarId(
        { program_id: defaultProgramId },
        bundle.config.score_settings
      )
    );
    setActPillarTouched(false);
    setActMode('non_kbm');
    setActName('');
    setActTime('05:00');
    setActTarget(activeGroupCategories[0]?.id || 'kelompok_belajar');
    setActJournalPolicy('off');
    setActJournalRef(true);
    setActJournalFollowUp(false);
    setActJournalInternal(false);
    setActWajibFoto(true);
    setActGuruFleksibel(false);
    setActTeacherPreset('guru');
    setActTeacherCustom('');
  };

  const handleSubmitActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actName.trim()) return;
    if (actMode === 'non_kbm' && !actTime.trim()) return;
    setSavingAct(true);
    try {
      const resolvedTime = actMode === 'kbm' ? actTime.trim() : actTime.trim();
      const nextRawTeacherLabel =
        actTeacherPreset === 'guru'
          ? ''
          : actTeacherPreset === 'ustadz_ustadzah'
          ? TEACHER_LABEL_AUTO_USTADZ
          : actTeacherPreset === 'Pendamping'
          ? 'Pendamping'
          : actTeacherCustom.trim().slice(0, 32);
      const payload: Omit<Activity, 'id'> = {
        nama_kegiatan: actName.trim(),
        jam_mulai: resolvedTime,
        tipe_target: actTarget,
        target_category_id: actTarget,
        program_id: actProgramId || defaultProgramId,
        mode: actMode,
        mode_jurnal: actJournalPolicy,
        ...(actJournalPolicy !== 'off'
          ? {
              jurnal_fields: {
                referensi: actJournalRef,
                tindak_lanjut: actJournalFollowUp,
                catatan_internal: actJournalInternal,
              },
            }
          : {}),
        wajib_foto: actWajibFoto,
        guru_fleksibel: actGuruFleksibel,
        aktif: editingActId
          ? activities.find((a) => a.id === editingActId)?.aktif !== false
          : true,
      };
      if (editingActId) {
        await onUpdateActivity({ id: editingActId, ...payload });
        const prevRawLabel = getRawActivityTeacherLabel(
          editingActId,
          bundle.config.score_settings
        );
        const prevPillarId = getActivityPillarId(
          { id: editingActId, ...payload },
          bundle.config.score_settings
        );
        const labelChanged = nextRawTeacherLabel !== prevRawLabel;
        const pillarChanged =
          Boolean(actPillarId) && actPillarId !== prevPillarId;

        if (labelChanged || pillarChanged) {
          const nextLabelMap = {
            ...(bundle.config.score_settings.activity_teacher_label || {}),
          };
          if (labelChanged) {
            if (nextRawTeacherLabel) {
              nextLabelMap[editingActId] = nextRawTeacherLabel;
            } else {
              delete nextLabelMap[editingActId];
            }
          }
          const nextPillarMap = {
            ...(bundle.config.score_settings.activity_pillar_map || {}),
          };
          if (pillarChanged && actPillarId) {
            nextPillarMap[editingActId] = actPillarId;
          }
          await onSaveConfig({
            ...bundle.config,
            score_settings: {
              ...bundle.config.score_settings,
              activity_teacher_label: nextLabelMap,
              activity_pillar_map: nextPillarMap,
            },
          });
        }
        handleCancelEditActivity();
      } else {
        const createdActivity = await onAddActivity(payload);
        if (createdActivity?.id) {
          const inferredDefaultPillar = getActivityPillarId(
            { ...payload },
            bundle.config.score_settings
          );
          const shouldSavePillar =
            Boolean(actPillarId) &&
            (actPillarTouched || actPillarId !== inferredDefaultPillar);
          const shouldSaveLabel = Boolean(nextRawTeacherLabel);

          if (shouldSaveLabel || shouldSavePillar) {
            const nextLabelMap = {
              ...(bundle.config.score_settings.activity_teacher_label || {}),
            };
            if (shouldSaveLabel) {
              nextLabelMap[createdActivity.id] = nextRawTeacherLabel;
            }
            const nextPillarMap = {
              ...(bundle.config.score_settings.activity_pillar_map || {}),
            };
            if (shouldSavePillar && actPillarId) {
              nextPillarMap[createdActivity.id] = actPillarId;
            }
            await onSaveConfig({
              ...bundle.config,
              score_settings: {
                ...bundle.config.score_settings,
                activity_teacher_label: nextLabelMap,
                activity_pillar_map: nextPillarMap,
              },
            });
          }
        }
        setActName('');
        setActTeacherPreset('guru');
        setActTeacherCustom('');
        setActPillarTouched(false);
        setActPillarId(
          getActivityPillarId(
            { program_id: actProgramId || defaultProgramId },
            bundle.config.score_settings
          )
        );
      }
    } finally {
      setSavingAct(false);
    }
  };

  const handleToggleArchiveAct = async (act: Activity) => {
    setArchivingActId(act.id);
    try {
      await onToggleArchiveActivity(act.id, act.aktif === false);
    } finally {
      setArchivingActId(null);
    }
  };

  const handleToggleSchDay = (day: DayOfWeek) => {
    if (day === 'Setiap Hari') {
      setSchDays(['Setiap Hari']);
      return;
    }
    setSchDays((prev) => {
      const base = prev.filter((d) => d !== 'Setiap Hari');
      const exists = base.includes(day);
      const next: DayOfWeek[] = exists
        ? base.filter((d) => d !== day)
        : [...base, day];
      if (next.length === 0 || next.length === SPECIFIC_DAYS.length) {
        return ['Setiap Hari'];
      }
      return SPECIFIC_DAYS.filter((d) => next.includes(d));
    });
  };

  const handleToggleScheduleDayFilter = (day: 'semua' | DayOfWeek) => {
    if (day === 'semua') {
      setScheduleDayFilters([]);
      return;
    }
    if (day === 'Setiap Hari') {
      setScheduleDayFilters((prev) =>
        prev.includes('Setiap Hari') ? [] : ['Setiap Hari']
      );
      return;
    }
    setScheduleDayFilters((prev) => {
      const base = prev.filter((d) => d !== 'Setiap Hari');
      const exists = base.includes(day);
      const next: DayOfWeek[] = exists
        ? base.filter((d) => d !== day)
        : [...base, day];
      return SPECIFIC_DAYS.filter((d) => next.includes(d));
    });
  };

  // Schedule Create / Edit
  const handleSelectScheduleProgram = (nextProgramId: string) => {
    setSchProgramId(nextProgramId);
    const matchingActs = sortedActivities.filter(
      (a) => inferActivityProgramId(a) === nextProgramId && a.aktif !== false
    );
    const nextAct = matchingActs[0];
    setSchActId(nextAct?.id || '');
    setSchSubjectId('');
    setSchJamMulai(nextAct?.jam_mulai || '');
    setSchGroup('');
    setSchManualGroup(false);
    const nextProg = programMap.get(nextProgramId);
    setSchJpWeight(resolveDefaultWeightForActivity(nextAct, nextProg));
  };

  const handleSelectScheduleActivity = (nextActId: string) => {
    setSchActId(nextActId);
    const nextAct = activityMap.get(nextActId);
    if (nextAct?.jam_mulai && !schJamMulai) {
      setSchJamMulai(nextAct.jam_mulai);
    } else if (nextAct?.jam_mulai) {
      setSchJamMulai(nextAct.jam_mulai);
    }
    if (nextAct?.mode !== 'kbm') {
      setSchSubjectId('');
    }
    const nextProg = nextAct
      ? programMap.get(inferActivityProgramId(nextAct))
      : activeScheduleProgram;
    setSchJpWeight(resolveDefaultWeightForActivity(nextAct, nextProg));
    setSchGroup('');
    setSchManualGroup(false);
  };

  const handleStartEditSchedule = (sch: Schedule) => {
    const linkedAct = activityMap.get(sch.activity_id);
    const progId =
      sch.program_id ||
      (linkedAct ? inferActivityProgramId(linkedAct) : defaultProgramId);
    const prog = programMap.get(progId);
    setEditingSchId(sch.id);
    setSchProgramId(progId);
    setSchActId(sch.activity_id);
    setSchSubjectId(sch.subject_id || '');
    setSchDays(parseScheduleDays(sch.hari));
    setSchUnit(sch.unit);
    setSchJamMulai(sch.jam_mulai || linkedAct?.jam_mulai || '');
    setSchJamSelesai(sch.jam_selesai || '');
    setSchJamKeLabel(sch.jam_ke_label || '');
    setSchJpWeight(
      typeof sch.jp_weight === 'number' && sch.jp_weight > 0
        ? Math.min(12, Math.max(1, Math.round(sch.jp_weight)))
        : resolveDefaultWeightForActivity(linkedAct, prog)
    );
    setSchGroup(sch.target_grup);
    setSchTeacherId(sch.guru_utama_id);
    setSchManualGroup(false);
    setConfirmDeleteSchId(null);
  };

  const handleCancelEditSchedule = () => {
    setEditingSchId(null);
    setSchSubjectId('');
    setSchDays(['Setiap Hari']);
    setSchJamSelesai('');
    setSchJamKeLabel('');
    setSchJpWeight(
      resolveDefaultWeightForActivity(
        activeScheduleActivity,
        activeScheduleProgram
      )
    );
    setSchGroup('');
    setSchManualGroup(false);
  };

  const handleSubmitSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedActId = resolvedScheduleActivityId;
    const resolvedAct = activityMap.get(resolvedActId);
    const resolvedTeacherId = schTeacherId || teacherCandidates[0]?.uid;
    const isAllUnit =
      (resolvedAct?.target_category_id || resolvedAct?.tipe_target) ===
      'ALL_UNIT';
    const resolvedGroup = isAllUnit
      ? 'ALL'
      : schManualGroup || groupSuggestions.length === 0
      ? schGroup.trim()
      : schGroup.trim() || groupSuggestions[0] || '';
    const resolvedHari = formatScheduleDays(schDays);
    const resolvedJamMulai = schJamMulai.trim() || resolvedAct?.jam_mulai || '';

    if (!resolvedActId || !resolvedGroup || !resolvedTeacherId) return;
    if (!resolvedJamMulai) return;

    const resolvedJpWeight = Math.min(
      12,
      Math.max(1, Math.round(Number(schJpWeight) || 1))
    );

    setSavingSch(true);
    try {
      const payload: Omit<Schedule, 'id'> = {
        activity_id: resolvedActId,
        program_id: schProgramId || defaultProgramId,
        ...(resolvedAct?.mode === 'kbm' && schSubjectId
          ? { subject_id: schSubjectId }
          : {}),
        hari: resolvedHari,
        jam_mulai: resolvedJamMulai,
        ...(schJamSelesai.trim() ? { jam_selesai: schJamSelesai.trim() } : {}),
        ...(schJamKeLabel.trim() ? { jam_ke_label: schJamKeLabel.trim() } : {}),
        jp_weight: resolvedJpWeight,
        target_category_id:
          resolvedAct?.target_category_id || resolvedAct?.tipe_target,
        target_grup: resolvedGroup,
        guru_utama_id: resolvedTeacherId,
        unit: schUnit,
        aktif: editingSchId
          ? schedules.find((s) => s.id === editingSchId)?.aktif !== false
          : true,
      };
      if (editingSchId) {
        await onUpdateSchedule({ id: editingSchId, ...payload });
        handleCancelEditSchedule();
      } else {
        await onAddSchedule(payload);
        setSchGroup('');
        setSchJamKeLabel('');
      }
    } finally {
      setSavingSch(false);
    }
  };

  const handleToggleArchiveSch = async (sch: Schedule) => {
    setArchivingSchId(sch.id);
    try {
      await onToggleArchiveSchedule(sch.id, sch.aktif === false);
    } finally {
      setArchivingSchId(null);
    }
  };

  const handleStartEditUser = (u: UserProfile) => {
    setEditingUserUid(u.uid);
    setUserName(u.nama);
    setUserEmail(u.email);
    setUserRole(u.role === 'wali_santri' ? 'guru' : u.role);
    setUserUnit(u.unit);
    setUserExtraUnits(u.units ? [...u.units] : []);
    setUserProgramIds(u.program_ids ? [...u.program_ids] : []);
    setUserPassword('');
    setUserCustomUid('');
    setShowManualUidField(false);
    setShowUserPassword(false);
    setUserFormError(null);
    requestAnimationFrame(() => {
      userFormSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
      userNameInputRef.current?.focus();
    });
  };

  const handleCancelEditUser = () => {
    setEditingUserUid(null);
    setUserName('');
    setUserEmail('');
    setUserPassword('');
    setUserCustomUid('');
    setShowManualUidField(false);
    setShowUserPassword(false);
    setUserRole('guru');
    setUserUnit(unitFilter === 'putri' ? 'putri' : 'putra');
    setUserExtraUnits([]);
    setUserProgramIds([]);
    setUserFormError(null);
  };

  const handleToggleUserExtraUnit = (targetUnit: UnitType) => {
    setUserExtraUnits((prev) =>
      prev.includes(targetUnit)
        ? prev.filter((u) => u !== targetUnit)
        : [...prev, targetUnit]
    );
  };

  const handleToggleUserProgram = (progId: string) => {
    setUserProgramIds((prev) =>
      prev.includes(progId)
        ? prev.filter((p) => p !== progId)
        : [...prev, progId]
    );
  };

  const handleSubmitUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userName.trim() || !userEmail.trim()) return;
    setUserFormError(null);
    setSavingUser(true);
    try {
      const normalizedUnits: UnitType[] =
        userExtraUnits.length > 0
          ? Array.from(new Set<UnitType>([userUnit, ...userExtraUnits]))
          : [];
      const normalizedProgramIds = Array.from(new Set(userProgramIds));

      if (editingUserUid) {
        const existing = users.find((u) => u.uid === editingUserUid);
        await onUpdateUser({
          previousUid: editingUserUid,
          nama: userName.trim(),
          email: userEmail.trim().toLowerCase(),
          role: userRole,
          unit: userUnit,
          units: normalizedUnits,
          program_ids: normalizedProgramIds,
          status_aktif: existing ? existing.status_aktif !== false : true,
          password: userPassword.trim() || undefined,
          customAuthUid: userCustomUid.trim() || undefined,
        });
        handleCancelEditUser();
      } else {
        await onAddUser({
          nama: userName.trim(),
          email: userEmail.trim().toLowerCase(),
          role: userRole,
          unit: userUnit,
          ...(normalizedUnits.length > 0 ? { units: normalizedUnits } : {}),
          ...(normalizedProgramIds.length > 0
            ? { program_ids: normalizedProgramIds }
            : {}),
          status_aktif: true,
          password: userPassword.trim() || undefined,
          uid: userCustomUid.trim() || undefined,
        });
        setUserName('');
        setUserEmail('');
        setUserPassword('');
        setUserCustomUid('');
        setUserExtraUnits([]);
        setUserProgramIds([]);
        setShowManualUidField(false);
        setShowUserPassword(false);
      }
    } catch (err) {
      setUserFormError(
        err instanceof Error ? err.message : 'Gagal menyimpan data pengguna.'
      );
    } finally {
      setSavingUser(false);
    }
  };

  const handleTriggerResetPassword = async () => {
    if (!onSendPasswordReset || !userEmail.trim()) return;
    setUserFormError(null);
    setSendingReset(true);
    try {
      await onSendPasswordReset(userEmail.trim());
    } catch (err) {
      setUserFormError(
        err instanceof Error ? err.message : 'Gagal mengirim email reset sandi.'
      );
    } finally {
      setSendingReset(false);
    }
  };

  const teacherCount = visibleUsers.filter(
    (u) =>
      u.status_aktif !== false &&
      (u.role === 'guru' ||
        (u.role === 'admin' && scheduledTeacherUids.has(u.uid)))
  ).length;

  const selectedGroupValue =
    !schManualGroup && groupSuggestions.length > 0
      ? groupSuggestions.includes(schGroup)
        ? schGroup
        : groupSuggestions[0]
      : schGroup;

  // Dynamic Group Category Field Renderer (shared by Quick Add & Edit Student Modal)
  const renderDynamicGroupFields = (
    draft: Record<string, string | string[]>,
    setDraft: React.Dispatch<
      React.SetStateAction<Record<string, string | string[]>>
    >,
    manualMap: Record<string, boolean>,
    setManualMap: React.Dispatch<React.SetStateAction<Record<string, boolean>>>,
    idPrefix: string
  ) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {activeGroupCategories.map((cat) => {
        const baseOptions = categoryOptionsMap.get(cat.id) || [];
        const currentRaw = draft[cat.id];

        if (cat.mode_pilih === 'multi') {
          const selectedList = Array.isArray(currentRaw)
            ? currentRaw
            : typeof currentRaw === 'string' && currentRaw
            ? [currentRaw]
            : [];
          const mergedOptions = Array.from(
            new Set([...baseOptions, ...selectedList])
          );

          return (
            <div key={cat.id} className="sm:col-span-2">
              <div className="text-xs font-semibold text-slate-700 mb-1.5">
                {cat.nama}{' '}
                <span className="font-normal text-slate-400">(Pilih banyak)</span>
              </div>
              {mergedOptions.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-xl border border-dashed border-slate-200 px-3 py-2">
                  Belum ada opsi untuk {cat.nama}. Tambahkan opsi di tab{' '}
                  <em>Pengaturan &amp; Kurikulum</em>.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {mergedOptions.map((opt) => {
                    const checked = selectedList.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          setDraft((prev) => {
                            const prevArr = Array.isArray(prev[cat.id])
                              ? (prev[cat.id] as string[])
                              : [];
                            const nextArr = prevArr.includes(opt)
                              ? prevArr.filter((item) => item !== opt)
                              : [...prevArr, opt];
                            return { ...prev, [cat.id]: nextArr };
                          });
                        }}
                        className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          checked
                            ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                        <span>{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        const currentStr = Array.isArray(currentRaw)
          ? currentRaw[0] || ''
          : currentRaw || '';
        const isTwoTier = cat.jumlah_lapis === 2;

        if (isTwoTier) {
          const parsed = parseTwoTierGroupValue(currentStr);
          const mergedTier1 =
            parsed.lapis1 && !baseOptions.includes(parsed.lapis1)
              ? [...baseOptions, parsed.lapis1]
              : baseOptions;
          const baseSubs = categorySubOptionsMap.get(cat.id) || [];
          const mergedTier2 =
            parsed.lapis2 && !baseSubs.includes(parsed.lapis2)
              ? [...baseSubs, parsed.lapis2]
              : baseSubs;
          const isManual =
            Boolean(manualMap[cat.id]) || mergedTier1.length === 0;

          return (
            <div key={cat.id}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor={`${idPrefix}-cat-${cat.id}`}
                  className="block text-xs font-semibold text-slate-700 truncate"
                >
                  {cat.nama}{' '}
                  <span className="font-normal text-slate-400">
                    (Tingkat + Ruang)
                  </span>
                </label>
                {mergedTier1.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setManualMap((prev) => ({
                        ...prev,
                        [cat.id]: !prev[cat.id],
                      }))
                    }
                    className="text-[11px] font-medium text-emerald-700 hover:underline shrink-0 cursor-pointer"
                  >
                    {isManual ? 'Pilih daftar' : 'Ketik baru'}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-12 gap-2">
                <div className="col-span-7">
                  {isManual ? (
                    <input
                      id={`${idPrefix}-cat-${cat.id}`}
                      type="text"
                      value={parsed.lapis1}
                      onChange={(e) => {
                        const nextTier1 = e.target.value;
                        const formatted = nextTier1.trim()
                          ? formatTwoTierGroupValue(nextTier1, parsed.lapis2)
                          : '';
                        setDraft((prev) => ({
                          ...prev,
                          [cat.id]: formatted,
                        }));
                      }}
                      placeholder="Tingkat (misal: MA 1)"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  ) : (
                    <select
                      id={`${idPrefix}-cat-${cat.id}`}
                      value={parsed.lapis1}
                      onChange={(e) => {
                        const nextTier1 = e.target.value;
                        const formatted = nextTier1
                          ? formatTwoTierGroupValue(nextTier1, parsed.lapis2)
                          : '';
                        setDraft((prev) => ({
                          ...prev,
                          [cat.id]: formatted,
                        }));
                      }}
                      className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    >
                      <option value="">Tidak Ikut / Kosong</option>
                      {mergedTier1.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="col-span-5">
                  <select
                    id={`${idPrefix}-cat-${cat.id}-sub`}
                    aria-label={`Ruang / paralel untuk ${cat.nama}`}
                    disabled={!parsed.lapis1}
                    value={parsed.lapis2}
                    onChange={(e) => {
                      const nextTier2 = e.target.value;
                      setDraft((prev) => ({
                        ...prev,
                        [cat.id]: formatTwoTierGroupValue(
                          parsed.lapis1,
                          nextTier2
                        ),
                      }));
                    }}
                    className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="">Umum / —</option>
                    {mergedTier2.map((sub) => (
                      <option key={sub} value={sub}>
                        Ruang {sub}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          );
        }

        const mergedOptions =
          currentStr && !baseOptions.includes(currentStr)
            ? [...baseOptions, currentStr]
            : baseOptions;
        const isManual = Boolean(manualMap[cat.id]) || mergedOptions.length === 0;

        return (
          <div key={cat.id}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor={`${idPrefix}-cat-${cat.id}`}
                className="block text-xs font-semibold text-slate-700 truncate"
              >
                {cat.nama}
              </label>
              {mergedOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setManualMap((prev) => ({
                      ...prev,
                      [cat.id]: !prev[cat.id],
                    }))
                  }
                  className="text-[11px] font-medium text-emerald-700 hover:underline shrink-0 cursor-pointer"
                >
                  {isManual ? 'Pilih daftar' : 'Ketik baru'}
                </button>
              )}
            </div>
            {isManual ? (
              <input
                id={`${idPrefix}-cat-${cat.id}`}
                type="text"
                value={currentStr}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, [cat.id]: e.target.value }))
                }
                placeholder={`Kosongkan jika tidak ikut ${cat.nama}`}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            ) : (
              <select
                id={`${idPrefix}-cat-${cat.id}`}
                value={currentStr}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, [cat.id]: e.target.value }))
                }
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                <option value="">Tidak Ikut / Kosong</option>
                {mergedOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Header & Stats */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Data Master Pesantren
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Kelola santri, kegiatan, jadwal guru, serta akun pengguna (versi cache{' '}
              <span className="font-mono">v{dataVersion}</span> · Sinkron {lastSyncedAt}).
            </p>
          </div>
        </div>

        {needsInitialFirestoreSeed && onSeedFirestore && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/90 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-amber-950">
                Firestore masih kosong — Data awal belum ditanam
              </div>
              <p className="text-xs text-amber-900/90 leading-relaxed">
                Klik tombol di samping untuk mengisi data awal pesantren (121
                santri, 8 kegiatan, 96 jadwal paralel, dan daftar ustadz) secara
                aman tanpa menimpa data yang sudah ada.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {confirmSeedFirestore ? (
                <>
                  <button
                    type="button"
                    disabled={seedingFirestore}
                    onClick={async () => {
                      setSeedingFirestore(true);
                      try {
                        await onSeedFirestore();
                        setConfirmSeedFirestore(false);
                      } catch (err) {
                        onNotify(
                          err instanceof Error
                            ? err.message
                            : 'Gagal menanam data awal ke Firestore.'
                        );
                      } finally {
                        setSeedingFirestore(false);
                      }
                    }}
                    className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {seedingFirestore ? 'Menanam data...' : 'Ya, Tanam Data Awal'}
                  </button>
                  <button
                    type="button"
                    disabled={seedingFirestore}
                    onClick={() => setConfirmSeedFirestore(false)}
                    className="min-h-[38px] px-3 rounded-xl border border-amber-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    Batal
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSeedFirestore(true)}
                  className="min-h-[38px] px-4 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  Tanam Data Awal ke Firestore
                </button>
              )}
            </div>
          </div>
        )}

        {/* Statistik Ringkas */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Users className="w-3.5 h-3.5 text-emerald-700" />
              <span>Santri Aktif</span>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {activeUnitStudentsCount}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <BookOpen className="w-3.5 h-3.5 text-emerald-700" />
              <span>Kegiatan</span>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {activities.filter((a) => a.aktif !== false).length}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <CalendarClock className="w-3.5 h-3.5 text-emerald-700" />
              <span>Jadwal Guru</span>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {activeScheduleCount}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <UserCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span>Guru Aktif</span>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {teacherCount}
            </div>
          </div>
        </div>

        {/* Sub-Navigasi Data Master: 4 menu terpisah & jelas */}
        <div
          role="tablist"
          aria-label="Kategori Data Master"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-200/70"
        >
          {(
            [
              { id: 'santri', label: 'Data Santri', icon: Users },
              { id: 'kegiatan', label: 'Kegiatan', icon: BookOpen },
              { id: 'jadwal', label: 'Jadwal Guru', icon: CalendarClock },
              { id: 'pengguna', label: 'Guru & Admin', icon: UserPlus },
              { id: 'impor_absensi', label: 'Impor Absensi', icon: FileSpreadsheet },
              { id: 'pengaturan', label: 'Pengaturan & Kurikulum', icon: Settings },
              { id: 'arsip_periode', label: 'Tutup Periode & Arsip', icon: Archive },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(item.id)}
                className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-emerald-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: DATA SANTRI */}
      {subTab === 'santri' && (
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Bundel Santri &amp; Impor CSV Massal
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Format kolom:{' '}
                <code className="font-mono text-slate-700">
                  NIS,Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit,PinWali
                </code>{' '}
                (kolom PinWali opsional — jika kosong otomatis diisi 4 digit terakhir NIS)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700" />
                Template CSV
              </button>
              <button
                type="button"
                onClick={() => setShowGroupMigrationModal(true)}
                className="min-h-[40px] px-3.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-semibold text-indigo-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-700" />
                Migrasi Kelas Massal
              </button>
              <button
                type="button"
                onClick={() => setShowNisUpdateModal(true)}
                className="min-h-[40px] px-3.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-xs font-semibold text-amber-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-amber-700" />
                Update NIS Massal (CSV)
              </button>
              <button
                type="button"
                onClick={handleExportStudentsCsv}
                disabled={filteredStudentRows.length === 0}
                title={
                  studentSearch.trim() || unitFilter !== 'semua'
                    ? 'Ekspor daftar santri sesuai filter Unit & pencarian aktif'
                    : 'Ekspor seluruh data santri ke file CSV siap impor ulang'
                }
                className="min-h-[40px] px-3.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700" />
                <span>Ekspor CSV</span>
                <span className="tabular-nums text-emerald-700/80">
                  ({filteredStudentRows.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => csvFileRef.current?.click()}
                className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                Pilih File CSV
              </button>
              <input
                ref={csvFileRef}
                type="file"
                accept=".csv,.txt"
                onChange={handleCsvFileUpload}
                className="hidden"
              />
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="csv-paste"
                className="block text-xs font-medium text-slate-600"
              >
                Tempel teks CSV langsung atau unggah file di atas:
              </label>
              <textarea
                id="csv-paste"
                rows={3}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={`NIS,Nama,KelasFormal,KelasMadin,KelompokBelajar,Unit,PinWali\n2025011,Ahmad Fauzan,VII-A,Ula 1,Halaqah Al-Fatih,putra,0512`}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs font-mono text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            </div>

            {csvText.trim().length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {csvPreview.parsed.length} santri siap diimpor
                    </span>
                    {csvPreview.errors.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-rose-700 font-medium tabular-nums">
                        <AlertCircle className="w-3.5 h-3.5" />
                        {csvPreview.errors.length} baris dilewati
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setImportMode('append')}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        importMode === 'append'
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Tambahkan
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('replace')}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        importMode === 'replace'
                          ? 'bg-rose-600 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Ganti Semua
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRunCsvImport}
                    disabled={importingCsv || csvPreview.parsed.length === 0}
                    className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    {importingCsv
                      ? 'Menyimpan Bundel...'
                      : `Simpan ${csvPreview.parsed.length} Santri ke Bundel`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCsvText('')}
                    className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                  >
                    Batal
                  </button>
                </div>
              </div>
            )}

            {/* Student List Search & Quick Add */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      placeholder="Cari NIS, nama santri, kelas, atau kelompok..."
                      className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  </div>

                  <div
                    role="tablist"
                    aria-label="Filter status santri"
                    className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100"
                  >
                    {(
                      [
                        { id: 'aktif', label: 'Aktif' },
                        { id: 'lulus', label: 'Lulus' },
                        { id: 'boyong', label: 'Boyong' },
                        { id: 'cuti', label: 'Cuti' },
                        { id: 'semua', label: 'Semua' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={studentStatusFilter === opt.id}
                        onClick={() => setStudentStatusFilter(opt.id)}
                        className={`min-h-[32px] px-2.5 rounded-lg text-xs font-semibold transition-all cursor-pointer tabular-nums ${
                          studentStatusFilter === opt.id
                            ? 'bg-white text-emerald-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}{' '}
                        <span className="text-[11px] opacity-75">
                          ({studentStatusCounts[opt.id]})
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleToggleQuickAddStudent}
                  className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4 text-emerald-700" />
                  Tambah Santri Satuan
                </button>
              </div>

              {showQuickAddStudent && (
                <form
                  onSubmit={handleAddSingleStudent}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                    <div>
                      <label
                        htmlFor="add-st-nis"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        NIS
                      </label>
                      <input
                        id="add-st-nis"
                        type="text"
                        required
                        value={newStudentNis}
                        onChange={(e) => setNewStudentNis(e.target.value)}
                        placeholder="2025011"
                        className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="add-st-pin"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        PIN Wali (4 Digit)
                      </label>
                      <input
                        id="add-st-pin"
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        value={newStudentPin}
                        onChange={(e) =>
                          setNewStudentPin(
                            e.target.value.replace(/\D/g, '').slice(0, 4)
                          )
                        }
                        placeholder="Auto 4 digit"
                        className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono"
                      />
                    </div>
                    <div className="lg:col-span-2">
                      <label
                        htmlFor="add-st-name"
                        className="block text-xs font-semibold text-slate-700 mb-1"
                      >
                        Nama Santri
                      </label>
                      <input
                        id="add-st-name"
                        type="text"
                        required
                        value={newStudentName}
                        onChange={(e) => setNewStudentName(e.target.value)}
                        placeholder="Nama lengkap santri"
                        className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor="add-st-unit"
                          className="block text-xs font-semibold text-slate-700 mb-1"
                        >
                          Unit
                        </label>
                        <select
                          id="add-st-unit"
                          value={newStudentUnit}
                          onChange={(e) =>
                            setNewStudentUnit(e.target.value as UnitType)
                          }
                          className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-sm"
                        >
                          <option value="putra">Putra</option>
                          <option value="putri">Putri</option>
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="add-st-status"
                          className="block text-xs font-semibold text-slate-700 mb-1"
                        >
                          Status
                        </label>
                        <select
                          id="add-st-status"
                          value={newStudentStatus}
                          onChange={(e) =>
                            setNewStudentStatus(
                              e.target.value as StudentLifecycleStatus
                            )
                          }
                          className="w-full min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-sm"
                        >
                          <option value="aktif">Aktif</option>
                          <option value="lulus">Lulus</option>
                          <option value="boyong">Boyong</option>
                          <option value="cuti">Cuti</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {newStudentStatus !== 'aktif' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                      <div>
                        <label
                          htmlFor="add-st-nonaktif-date"
                          className="block text-xs font-semibold text-amber-950 mb-1"
                        >
                          Tanggal Non-Aktif (Opsional)
                        </label>
                        <input
                          id="add-st-nonaktif-date"
                          type="date"
                          value={newStudentTanggalNonaktif}
                          onChange={(e) =>
                            setNewStudentTanggalNonaktif(e.target.value)
                          }
                          className="w-full min-h-[38px] px-3 rounded-lg border border-amber-200 bg-white text-sm"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="add-st-nonaktif-reason"
                          className="block text-xs font-semibold text-amber-950 mb-1"
                        >
                          Alasan / Keterangan (Opsional)
                        </label>
                        <input
                          id="add-st-nonaktif-reason"
                          type="text"
                          value={newStudentAlasanNonaktif}
                          onChange={(e) =>
                            setNewStudentAlasanNonaktif(e.target.value)
                          }
                          placeholder="Contoh: Lulus angkatan 2026 / Pindah"
                          className="w-full min-h-[38px] px-3 rounded-lg border border-amber-200 bg-white text-sm"
                        />
                      </div>
                    </div>
                  )}

                  {/* Dynamic Group Categories */}
                  {renderDynamicGroupFields(
                    newStudentGroups,
                    setNewStudentGroups,
                    newStudentManualCats,
                    setNewStudentManualCats,
                    'add-st'
                  )}

                  {/* Collapsible Nomor Induk per Lembaga */}
                  <div className="border-t border-slate-200/80 pt-2.5">
                    <button
                      type="button"
                      onClick={() => setShowQuickAddProgramIds((p) => !p)}
                      className="text-xs font-semibold text-slate-700 hover:text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {showQuickAddProgramIds ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      Nomor Induk per Lembaga (Opsional)
                    </button>
                    {showQuickAddProgramIds && (
                      <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {activePrograms.map((prog) => (
                          <div key={prog.id}>
                            <label
                              htmlFor={`add-st-progid-${prog.id}`}
                              className="block text-[11px] font-medium text-slate-600 mb-1"
                            >
                              No. Induk {prog.nama}
                            </label>
                            <input
                              id={`add-st-progid-${prog.id}`}
                              type="text"
                              value={newStudentProgramIds[prog.id] || ''}
                              onChange={(e) =>
                                setNewStudentProgramIds((prev) => ({
                                  ...prev,
                                  [prog.id]: e.target.value,
                                }))
                              }
                              placeholder="Opsional"
                              className="w-full min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowQuickAddStudent(false)}
                      className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={savingStudent}
                      className="min-h-[40px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      {savingStudent ? 'Menyimpan...' : 'Simpan Santri'}
                    </button>
                  </div>
                </form>
              )}

              {/* Compact Student Table */}
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">NIS</th>
                      <th className="px-4 py-2.5">PIN Wali</th>
                      <th className="px-4 py-2.5">Nama Santri</th>
                      <th className="px-4 py-2.5">Formal</th>
                      <th className="px-4 py-2.5">Madin</th>
                      <th className="px-4 py-2.5">Kelompok Belajar</th>
                      <th className="px-4 py-2.5">Unit</th>
                      <th className="px-4 py-2.5 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStudentRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="px-4 py-6 text-center text-xs text-slate-500"
                        >
                          Tidak ada santri yang sesuai filter.
                        </td>
                      </tr>
                    ) : (
                      filteredStudentRows.slice(0, 50).map((s) => {
                        const lifecycle = resolveStudentStatus(s);
                        const extraGroupBadges = activeGroupCategories
                          .filter(
                            (c) =>
                              c.id !== 'kelas_formal' &&
                              c.id !== 'kelas_madin' &&
                              c.id !== 'kelompok_belajar'
                          )
                          .map((c) => {
                            const val = getStudentGroupValue(s, c.id);
                            const label = Array.isArray(val)
                              ? val.join(', ')
                              : val;
                            return label ? `${c.nama}: ${label}` : '';
                          })
                          .filter(Boolean);

                        return (
                          <tr key={s.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap tabular-nums">
                              <div>{s.nis || '-'}</div>
                              {s.nis_lama && (
                                <div className="text-[10px] text-slate-400">
                                  lama: {s.nis_lama}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-xs text-emerald-700 font-semibold whitespace-nowrap tabular-nums">
                              {s.pin_wali || deriveDefaultPinWali(s.nis || '')}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-slate-900">
                                  {s.nama}
                                </span>
                                {lifecycle !== 'aktif' && (
                                  <span className="px-1.5 py-0.5 rounded-md border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-semibold">
                                    {STUDENT_STATUS_LABELS[lifecycle]}
                                  </span>
                                )}
                              </div>
                              {extraGroupBadges.length > 0 && (
                                <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[260px]">
                                  {extraGroupBadges.join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                              {s.kelas_formal}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                              {s.kelas_madin}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                              {s.kelompok_belajar}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                              {UNIT_LABELS[s.unit]}
                            </td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditStudent(s)}
                                  title={`Edit data ${s.nama}`}
                                  aria-label={`Edit santri ${s.nama}`}
                                  className="min-h-[34px] px-2 inline-flex items-center gap-1 rounded-lg text-xs font-medium text-slate-700 hover:text-emerald-800 hover:bg-emerald-50 transition-colors cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Edit</span>
                                </button>
                                {s.nis && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyStudentWaliLink(s)}
                                    title={`Salin link wali ${s.nama}`}
                                    aria-label={`Salin link wali ${s.nama}`}
                                    className="min-h-[34px] px-2 inline-flex items-center gap-1 rounded-lg text-xs font-medium text-emerald-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                                  >
                                    <Link2 className="w-3.5 h-3.5" />
                                    <span className="hidden sm:inline">
                                      Link Wali
                                    </span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteStudent(s.id)}
                                  aria-label={`Hapus ${s.nama}`}
                                  className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
                {filteredStudentRows.length > 50 && (
                  <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-500">
                    Menampilkan 50 dari {filteredStudentRows.length} santri. Gunakan pencarian untuk menyaring daftar.
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: KEGIATAN (Tambah, Edit, Arsipkan, Hapus) */}
      {subTab === 'kegiatan' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingActId ? 'Edit Kegiatan' : 'Tambah Kegiatan Baru'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingActId
                    ? 'Sesuaikan program, mode KBM, jurnal, atau target santri.'
                    : 'Buat kegiatan KBM ber-mapel atau Non-KBM harian.'}
                </p>
              </div>
              {editingActId && (
                <button
                  type="button"
                  onClick={handleCancelEditActivity}
                  className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Batal
                </button>
              )}
            </div>

            <form
              onSubmit={handleSubmitActivity}
              className="p-5 space-y-3.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="act-program"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Program / Lembaga
                  </label>
                  <select
                    id="act-program"
                    value={actProgramId}
                    onChange={(e) => {
                      const nextProg = e.target.value;
                      setActProgramId(nextProg);
                      if (!editingActId && !actPillarTouched) {
                        setActPillarId(
                          getActivityPillarId(
                            { program_id: nextProg, nama_kegiatan: actName },
                            bundle.config.score_settings
                          )
                        );
                      }
                    }}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  >
                    {programs.map((prog) => (
                      <option key={prog.id} value={prog.id}>
                        {prog.nama}
                        {prog.aktif === false ? ' (Nonaktif)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="act-pillar"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Pilar Penilaian
                  </label>
                  <select
                    id="act-pillar"
                    value={actPillarId}
                    onChange={(e) => {
                      setActPillarId(e.target.value);
                      setActPillarTouched(true);
                    }}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  >
                    {disciplinePillars.map((pillar) => (
                      <option key={pillar.id} value={pillar.id}>
                        {pillar.nama} ({pillar.bobot}%)
                        {!pillar.aktif ? ' · Nonaktif' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1">
                  Mode Kegiatan
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setActMode('non_kbm');
                      if (!actTime) setActTime('05:00');
                    }}
                    className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold text-left transition-colors cursor-pointer ${
                      actMode === 'non_kbm'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div>Non-KBM</div>
                    <div className="text-[10px] font-normal opacity-80">
                      Tanpa mapel (Jamaah / Apel)
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActMode('kbm')}
                    className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold text-left transition-colors cursor-pointer ${
                      actMode === 'kbm'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div>KBM</div>
                    <div className="text-[10px] font-normal opacity-80">
                      Ber-mapel (Formal / Madin)
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="act-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nama Kegiatan
                </label>
                <input
                  id="act-name"
                  type="text"
                  required
                  value={actName}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setActName(nextName);
                    if (!editingActId && !actPillarTouched) {
                      setActPillarId(
                        getActivityPillarId(
                          { program_id: actProgramId, nama_kegiatan: nextName },
                          bundle.config.score_settings
                        )
                      );
                    }
                  }}
                  placeholder={
                    actMode === 'kbm'
                      ? 'Contoh: KBM Sekolah Formal / KBM Madin'
                      : 'Contoh: Tahfidz Pagi / Sholat Subuh'
                  }
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <label
                      htmlFor="act-time"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Jam Mulai {actMode === 'kbm' ? '(Opsional)' : '(WIB)'}
                    </label>
                    {actMode === 'kbm' && actTime && (
                      <button
                        type="button"
                        onClick={() => setActTime('')}
                        className="text-[11px] font-medium text-slate-500 hover:text-rose-700 cursor-pointer"
                      >
                        Kosongkan
                      </button>
                    )}
                  </div>
                  <input
                    id="act-time"
                    type="time"
                    required={actMode === 'non_kbm'}
                    value={actTime}
                    onChange={(e) => setActTime(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm tabular-nums"
                  />
                  {actMode === 'kbm' && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      Boleh kosong jika jam diatur per jadwal kelas.
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="act-target"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Basis Kelompok / Kelas
                  </label>
                  <select
                    id="act-target"
                    value={actTarget}
                    onChange={(e) => setActTarget(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  >
                    {activeGroupCategories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.nama}
                      </option>
                    ))}
                    {actTarget &&
                      actTarget !== 'ALL_UNIT' &&
                      !activeGroupCategories.some((c) => c.id === actTarget) && (
                        <option value={actTarget}>
                          {getTargetTypeLabel(actTarget, groupCategories)}
                        </option>
                      )}
                    <option value="ALL_UNIT">Semua Santri di Unit</option>
                  </select>
                </div>
              </div>

              {/* Pengaturan Jurnal Kustom */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Jurnal Materi Kustom
                  </span>
                  <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-white border border-slate-200">
                    {(['off', 'opsional', 'wajib'] as const).map((policy) => (
                      <button
                        key={policy}
                        type="button"
                        onClick={() => setActJournalPolicy(policy)}
                        className={`min-h-[28px] px-2.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                          actJournalPolicy === policy
                            ? 'bg-emerald-700 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {JOURNAL_POLICY_LABELS[policy]}
                      </button>
                    ))}
                  </div>
                </div>

                {actJournalPolicy !== 'off' && (
                  <div className="space-y-1.5 pt-1 border-t border-slate-200/70">
                    <div className="text-[11px] text-slate-500">
                      Kolom tambahan jurnal selain Ringkasan Materi:
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={actJournalRef}
                        onChange={(e) => setActJournalRef(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>
                        {programMap.get(actProgramId)?.label_referensi ||
                          'Referensi Materi (Kitab / Bab / Halaman)'}
                      </span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={actJournalFollowUp}
                        onChange={(e) => setActJournalFollowUp(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>
                        {programMap.get(actProgramId)?.label_tindak_lanjut ||
                          'Tindak Lanjut / PR / Hafalan'}
                      </span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={actJournalInternal}
                        onChange={(e) => setActJournalInternal(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>Catatan Internal Guru (tidak tampil ke wali)</span>
                    </label>
                  </div>
                )}
              </div>

              {/* Opsi Bukti Foto & Guru Fleksibel */}
              <div className="space-y-2 pt-0.5">
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={actWajibFoto}
                    onChange={(e) => setActWajibFoto(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>
                    <strong className="font-semibold text-slate-800">
                      Wajib Foto Bukti Kelas
                    </strong>
                    <span className="block text-[11px] text-slate-500">
                      Jika dimatikan, foto bukti kelas bersifat opsional saat guru absen.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={actGuruFleksibel}
                    onChange={(e) => setActGuruFleksibel(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                    <span>
                      <strong className="font-semibold text-slate-800">
                        Guru Fleksibel
                      </strong>
                      <span className="block text-[11px] text-slate-500">
                        Boleh diisi guru lain yang bertugas tanpa harus tercatat sebagai guru pengganti.
                      </span>
                    </span>
                  </label>
                </div>

                {/* Sebutan Pengajar per Kegiatan */}
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <label
                    htmlFor="act-teacher-label"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Sebutan Pengajar
                  </label>
                  <select
                    id="act-teacher-label"
                    value={actTeacherPreset}
                    onChange={(e) =>
                      setActTeacherPreset(
                        e.target.value as
                          | 'guru'
                          | 'ustadz_ustadzah'
                          | 'Pendamping'
                          | '__custom__'
                      )
                    }
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="guru">Guru (Bawaan)</option>
                    <option value="ustadz_ustadzah">
                      Ustadz / Ustadzah (otomatis Putra/Putri)
                    </option>
                    <option value="Pendamping">Pendamping</option>
                    <option value="__custom__">Kustom...</option>
                  </select>
                  {actTeacherPreset === '__custom__' && (
                    <input
                      type="text"
                      maxLength={32}
                      value={actTeacherCustom}
                      onChange={(e) => setActTeacherCustom(e.target.value)}
                      placeholder="Contoh: Pembina, Musyrif, Murobbi"
                      aria-label="Sebutan pengajar kustom"
                      className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                  )}
                  <p className="text-[11px] text-slate-500">
                    Ditampilkan di layar Kehadiran, Modal Absensi, Jadwal, dan Portal Wali untuk kegiatan ini.
                  </p>
                </div>

              <button
                type="submit"
                disabled={savingAct}
                className="w-full min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {editingActId ? (
                  <>
                    <Check className="w-4 h-4" />
                    {savingAct ? 'Menyimpan...' : 'Simpan Perubahan Kegiatan'}
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4" />
                    {savingAct ? 'Menyimpan...' : 'Tambah Kegiatan'}
                  </>
                )}
              </button>
            </form>
          </section>

          <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Daftar Kegiatan
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {filteredActivityRows.length} kegiatan ditampilkan
                </p>
              </div>

              <select
                aria-label="Filter kegiatan berdasarkan program"
                value={activityProgramFilter}
                onChange={(e) => setActivityProgramFilter(e.target.value)}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-800"
              >
                <option value="semua">Semua Program</option>
                {programs.map((prog) => (
                  <option key={prog.id} value={prog.id}>
                    {prog.nama}
                  </option>
                ))}
              </select>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredActivityRows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  Belum ada kegiatan pada filter ini. Tambahkan kegiatan baru di samping.
                </div>
              ) : (
                filteredActivityRows.map((act) => {
                  const isEditing = editingActId === act.id;
                  const isArchived = act.aktif === false;
                  const progName =
                    programMap.get(inferActivityProgramId(act))?.nama ||
                    inferActivityProgramId(act);
                  const modeLabel = act.mode === 'kbm' ? 'KBM' : 'Non-KBM';
                  const journalPolicy = act.mode_jurnal || 'off';
                  const targetLabel = getTargetTypeLabel(
                    act.target_category_id || act.tipe_target,
                    groupCategories
                  );
                  const resolvedPillarId = getActivityPillarId(
                    act,
                    bundle.config.score_settings
                  );
                  const resolvedPillarName =
                    pillarNameMap.get(resolvedPillarId) || resolvedPillarId;
                  const resolvedDefaultWeight = getActivityDefaultWeight(
                    act,
                    bundle.config.score_settings
                  );
                  const rawTeacherLabel = getRawActivityTeacherLabel(
                    act.id,
                    bundle.config.score_settings
                  );

                  return (
                    <div
                      key={act.id}
                      className={`px-5 py-3.5 flex items-start sm:items-center justify-between gap-3 ${
                        isEditing
                          ? 'bg-emerald-50/70'
                          : isArchived
                          ? 'bg-slate-50/70 opacity-75'
                          : ''
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {act.nama_kegiatan}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-md border text-[10px] font-semibold ${
                              act.mode === 'kbm'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                            }`}
                          >
                            {modeLabel}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-md border border-indigo-200 bg-indigo-50/80 text-indigo-800 text-[10px] font-semibold">
                            {resolvedPillarName}
                          </span>
                          {resolvedDefaultWeight > 1 && (
                            <span className="px-1.5 py-0.5 rounded-md border border-emerald-200 bg-emerald-50/80 text-emerald-800 text-[10px] font-semibold tabular-nums">
                              Bobot {resolvedDefaultWeight}
                            </span>
                          )}
                          {isArchived && (
                            <span className="px-1.5 py-0.5 rounded-md border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-semibold">
                              Diarsipkan
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                          <span className="font-medium text-slate-700">
                            {progName}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-700">
                            {act.jam_mulai ? `${act.jam_mulai} WIB` : 'Jam per jadwal'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{targetLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Jurnal: {JOURNAL_POLICY_LABELS[journalPolicy]}
                          </span>
                          {act.wajib_foto === false && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">Foto opsional</span>
                            </>
                          )}
                          {act.guru_fleksibel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">Guru fleksibel</span>
                            </>
                          )}
                          {rawTeacherLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600">
                                Sebutan: {formatTeacherLabelDisplay(rawTeacherLabel)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {confirmDeleteActId === act.id ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteActivity(act.id);
                              if (editingActId === act.id) {
                                handleCancelEditActivity();
                              }
                              setConfirmDeleteActId(null);
                            }}
                            className="min-h-[34px] px-2.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteActId(null)}
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEditActivity(act)}
                            aria-label={`Edit kegiatan ${act.nama_kegiatan}`}
                            title="Edit kegiatan"
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={archivingActId === act.id}
                            onClick={() => handleToggleArchiveAct(act)}
                            aria-label={
                              isArchived
                                ? `Aktifkan kembali kegiatan ${act.nama_kegiatan}`
                                : `Arsipkan kegiatan ${act.nama_kegiatan}`
                            }
                            title={isArchived ? 'Aktifkan kembali' : 'Arsipkan'}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isArchived ? (
                              <ArchiveRestore className="w-4 h-4 text-emerald-700" />
                            ) : (
                              <Archive className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteActId(act.id)}
                            aria-label={`Hapus kegiatan ${act.nama_kegiatan}`}
                            title="Hapus permanen"
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: JADWAL GURU (Menentukan Jadwal Guru sesuai Program, Kegiatan, Mapel, & JP) */}
      {subTab === 'jadwal' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingSchId ? 'Edit Jadwal Guru' : 'Atur Jadwal Mengajar Guru'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Hubungkan program, kegiatan, mapel/JP, kelas target, dan guru pengampu.
                </p>
              </div>
              {editingSchId && (
                <button
                  type="button"
                  onClick={handleCancelEditSchedule}
                  className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Batal
                </button>
              )}
            </div>

            <form
              onSubmit={handleSubmitSchedule}
              className="p-5 space-y-3.5"
            >
              <div>
                <label
                  htmlFor="sch-program"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Program / Lembaga
                </label>
                <select
                  id="sch-program"
                  value={schProgramId}
                  onChange={(e) => handleSelectScheduleProgram(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                >
                  {programs.map((prog) => (
                    <option key={prog.id} value={prog.id}>
                      {prog.nama} ({prog.satuan_label})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="sch-activity"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Kegiatan
                </label>
                <select
                  id="sch-activity"
                  required
                  value={resolvedScheduleActivityId}
                  onChange={(e) => handleSelectScheduleActivity(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                >
                  {activitiesForScheduleForm.length === 0 ? (
                    <option value="">
                      Belum ada kegiatan aktif di program ini
                    </option>
                  ) : (
                    activitiesForScheduleForm.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.jam_mulai ? `${a.jam_mulai} — ` : ''}
                        {a.nama_kegiatan} (
                        {getTargetTypeLabel(
                          a.target_category_id || a.tipe_target,
                          groupCategories
                        )}
                        )
                      </option>
                    ))
                  )}
                </select>
              </div>

              {/* Conditional Mata Pelajaran / Kitab for KBM activities */}
              {activeScheduleActivity?.mode === 'kbm' && (
                <div>
                  <label
                    htmlFor="sch-subject"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Mata Pelajaran / Kitab
                  </label>
                  <select
                    id="sch-subject"
                    value={schSubjectId}
                    onChange={(e) => setSchSubjectId(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  >
                    <option value="">— Tanpa Mapel Spesifik —</option>
                    {subjectsForScheduleForm.map((subj) => (
                      <option key={subj.id} value={subj.id}>
                        {subj.kode ? `[${subj.kode}] ` : ''}
                        {subj.nama_mapel}
                      </option>
                    ))}
                  </select>
                  {subjectsForScheduleForm.length === 0 && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      Belum ada mapel di program ini. Tambahkan di tab{' '}
                      <em>Pengaturan &amp; Kurikulum</em>.
                    </p>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="sch-jam-mulai"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Jam Mulai (WIB)
                  </label>
                  <input
                    id="sch-jam-mulai"
                    type="time"
                    required
                    value={schJamMulai}
                    onChange={(e) => setSchJamMulai(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="sch-jam-selesai"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Jam Selesai (Opsional)
                  </label>
                  <input
                    id="sch-jam-selesai"
                    type="time"
                    value={schJamSelesai}
                    onChange={(e) => setSchJamSelesai(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm tabular-nums"
                  />
                </div>
              </div>

              {/* Uniform Session Weight (1-12) & Optional Block Label */}
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3">
                <div>
                  <label
                    htmlFor="sch-jp-weight"
                    className="block text-xs font-semibold text-emerald-950 mb-1"
                  >
                    Bobot Sesi{' '}
                    {activeScheduleProgram?.counting_mode === 'per_jp'
                      ? `(${activeScheduleProgram.satuan_label || 'JP'})`
                      : '(1–12)'}
                  </label>
                  <input
                    id="sch-jp-weight"
                    type="number"
                    min={1}
                    max={12}
                    required
                    value={schJpWeight}
                    onChange={(e) =>
                      setSchJpWeight(
                        Math.min(12, Math.max(1, Number(e.target.value) || 1))
                      )
                    }
                    className="w-full min-h-[38px] px-3 rounded-lg border border-emerald-200 bg-white text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="sch-jam-ke"
                    className="block text-xs font-semibold text-emerald-950 mb-1"
                  >
                    Label Sesi / Jam Ke
                  </label>
                  <input
                    id="sch-jam-ke"
                    type="text"
                    value={schJamKeLabel}
                    onChange={(e) => setSchJamKeLabel(e.target.value)}
                    placeholder={
                      activeScheduleProgram?.counting_mode === 'per_jp'
                        ? 'Contoh: JP 1-2'
                        : 'Opsional (misal: Sesi 1)'
                    }
                    className="w-full min-h-[38px] px-3 rounded-lg border border-emerald-200 bg-white text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="sch-unit"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Unit Santri
                </label>
                <select
                  id="sch-unit"
                  value={schUnit}
                  onChange={(e) => {
                    setSchUnit(e.target.value as ScheduleUnit);
                    setSchGroup('');
                  }}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                >
                  <option value="putra">Putra</option>
                  <option value="putri">Putri</option>
                  <option value="semua">Putra &amp; Putri (Gabungan)</option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-medium text-slate-700">
                    Hari Pelaksanaan
                  </span>
                  <span className="text-[11px] font-medium text-emerald-700">
                    {formatScheduleDays(schDays)}
                  </span>
                </div>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => handleToggleSchDay('Setiap Hari')}
                    className={`w-full min-h-[36px] px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      schDays.includes('Setiap Hari')
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    Setiap Hari
                  </button>
                  <div className="grid grid-cols-4 gap-1.5">
                    {SPECIFIC_DAYS.map((day) => {
                      const active =
                        !schDays.includes('Setiap Hari') && schDays.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => handleToggleSchDay(day)}
                          className={`min-h-[34px] px-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="sch-group"
                    className="block text-xs font-medium text-slate-700"
                  >
                    {activeScheduleActivity
                      ? getTargetTypeLabel(
                          activeScheduleCategoryId,
                          groupCategories
                        )
                      : 'Kelas / Kelompok Target'}
                  </label>
                  {!isAllUnitScheduleTarget && groupSuggestions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSchManualGroup((prev) => !prev);
                        setSchGroup('');
                      }}
                      className="text-[11px] font-medium text-emerald-700 hover:underline cursor-pointer"
                    >
                      {schManualGroup ? 'Pilih dari daftar' : 'Ketik manual'}
                    </button>
                  )}
                </div>

                {isAllUnitScheduleTarget ? (
                  <div className="min-h-[42px] px-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-700">
                    <span>
                      {schUnit === 'semua'
                        ? 'Seluruh santri aktif (Putra & Putri)'
                        : `Seluruh santri aktif di Unit ${UNIT_LABELS[schUnit]}`}
                    </span>
                    <span className="font-mono font-semibold text-emerald-800">
                      ALL
                    </span>
                  </div>
                ) : !schManualGroup && groupSuggestions.length > 0 ? (
                  <select
                    id="sch-group"
                    required
                    value={selectedGroupValue}
                    onChange={(e) => setSchGroup(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  >
                    {isTwoTierScheduleCategory ? (
                      <>
                        {twoTierScheduleOptions.tier1.length > 0 && (
                          <optgroup label="Lapis 1 — Semua Ruang (Tingkat)">
                            {twoTierScheduleOptions.tier1.map((g) => (
                              <option key={g} value={g}>
                                {g} · Semua Ruang
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {twoTierScheduleOptions.tier2.length > 0 && (
                          <optgroup label="Lapis 2 — Ruang / Kelas Spesifik">
                            {twoTierScheduleOptions.tier2.map((g) => (
                              <option key={g} value={g}>
                                {g}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </>
                    ) : (
                      groupSuggestions.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))
                    )}
                  </select>
                ) : (
                  <input
                    id="sch-group"
                    type="text"
                    required
                    value={schGroup}
                    onChange={(e) => setSchGroup(e.target.value)}
                    placeholder="Contoh: Halaqah Al-Fatih / VII-A"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                  />
                )}
              </div>

              <div>
                <label
                  htmlFor="sch-teacher"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Guru Pengampu
                </label>
                <select
                  id="sch-teacher"
                  required
                  value={schTeacherId || teacherCandidates[0]?.uid || ''}
                  onChange={(e) => setSchTeacherId(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                >
                  {teacherCandidates.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {u.nama} (
                      {u.units && u.units.length > 1
                        ? 'Putra & Putri'
                        : UNIT_LABELS[u.unit]}
                      )
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={
                  savingSch ||
                  !resolvedScheduleActivityId ||
                  teacherCandidates.length === 0
                }
                className="w-full min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {editingSchId ? (
                  <>
                    <Check className="w-4 h-4" />
                    {savingSch ? 'Menyimpan...' : 'Simpan Perubahan Jadwal'}
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4" />
                    {savingSch ? 'Menyimpan...' : 'Simpan Jadwal Guru'}
                  </>
                )}
              </button>
            </form>
          </section>

          <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Daftar Jadwal Guru
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {filteredScheduleRows.length} jadwal ditampilkan
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showArchivedSchedules}
                    onChange={(e) => setShowArchivedSchedules(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>
                    Tampilkan Jadwal Diarsipkan
                    {archivedScheduleCount > 0
                      ? ` (${archivedScheduleCount})`
                      : ''}
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  aria-label="Filter jadwal berdasarkan program"
                  value={scheduleProgramFilter}
                  onChange={(e) => {
                    setScheduleProgramFilter(e.target.value);
                    setScheduleActivityFilter('semua');
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-800"
                >
                  <option value="semua">Semua Program</option>
                  {programs.map((prog) => (
                    <option key={prog.id} value={prog.id}>
                      {prog.nama}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter jadwal berdasarkan guru"
                  value={scheduleTeacherFilter}
                  onChange={(e) => setScheduleTeacherFilter(e.target.value)}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-800"
                >
                  <option value="semua">Semua Guru</option>
                  {teacherCandidates.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {u.nama}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter jadwal berdasarkan kegiatan"
                  value={scheduleActivityFilter}
                  onChange={(e) => setScheduleActivityFilter(e.target.value)}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-800"
                >
                  <option value="semua">Semua Kegiatan</option>
                  {scheduleFilterActivityOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.jam_mulai ? `${a.jam_mulai} — ` : ''}
                      {a.nama_kegiatan}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleToggleScheduleDayFilter('semua')}
                  className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                    scheduleDayFilters.length === 0
                      ? 'border-emerald-700 bg-emerald-700 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Semua Hari
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleScheduleDayFilter('Setiap Hari')}
                  className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                    scheduleDayFilters.includes('Setiap Hari')
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  Setiap Hari
                </button>
                {SPECIFIC_DAYS.map((day) => {
                  const active = scheduleDayFilters.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => handleToggleScheduleDayFilter(day)}
                      className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto">
              {filteredScheduleRows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  Belum ada jadwal yang sesuai filter.
                </div>
              ) : (
                filteredScheduleRows.map((sch) => {
                  const act = activityMap.get(sch.activity_id);
                  const subj = sch.subject_id
                    ? subjectMap.get(sch.subject_id)
                    : undefined;
                  const prog = programMap.get(
                    sch.program_id || (act ? inferActivityProgramId(act) : '')
                  );
                  const isEditing = editingSchId === sch.id;
                  const isArchived = sch.aktif === false;
                  const startTime = sch.jam_mulai || act?.jam_mulai || '--:--';
                  const timeLabel = sch.jam_selesai
                    ? `${startTime}–${sch.jam_selesai} WIB`
                    : `${startTime} WIB`;
                  const effectiveWeight =
                    typeof sch.jp_weight === 'number' && sch.jp_weight > 0
                      ? sch.jp_weight
                      : 1;
                  const showJpInfo =
                    prog?.counting_mode === 'per_jp' ||
                    effectiveWeight > 1 ||
                    Boolean(sch.jam_ke_label);
                  const weightUnitText =
                    prog?.counting_mode === 'per_jp'
                      ? `${effectiveWeight} ${prog?.satuan_label || 'JP'}`
                      : `Bobot ${effectiveWeight}`;

                  const schCatId =
                    sch.target_category_id ||
                    act?.target_category_id ||
                    act?.tipe_target ||
                    '';
                  const schCat = groupCategoryMap.get(schCatId);
                  const isTwoTierAllRooms = Boolean(
                    schCat &&
                      schCat.mode_pilih === 'single' &&
                      schCat.jumlah_lapis === 2 &&
                      sch.target_grup !== 'ALL' &&
                      !parseTwoTierGroupValue(sch.target_grup).lapis2
                  );

                  return (
                    <div
                      key={sch.id}
                      className={`px-5 py-3.5 flex items-start sm:items-center justify-between gap-3 ${
                        isEditing
                          ? 'bg-emerald-50/70'
                          : isArchived
                          ? 'bg-slate-50/70 opacity-75'
                          : ''
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {act ? act.nama_kegiatan : sch.activity_id}
                            {subj ? ` — ${subj.nama_mapel}` : ''} ·{' '}
                            <span className="text-emerald-800">
                              {sch.target_grup === 'ALL'
                                ? 'Semua Santri'
                                : sch.target_grup}
                            </span>
                            {isTwoTierAllRooms && (
                              <span className="text-xs font-normal text-slate-500">
                                {' '}
                                · Semua Ruang
                              </span>
                            )}
                          </span>
                          {showJpInfo && (
                            <span className="px-1.5 py-0.5 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10px] font-semibold tabular-nums">
                              {sch.jam_ke_label
                                ? `${sch.jam_ke_label} (${weightUnitText})`
                                : weightUnitText}
                            </span>
                          )}
                          {isArchived && (
                            <span className="px-1.5 py-0.5 rounded-md border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-semibold">
                              Diarsipkan
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {prog && (
                            <>
                              <span className="font-medium text-slate-700">
                                {prog.nama}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span className="font-mono text-slate-700 tabular-nums">
                            {timeLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-slate-700">
                            {sch.hari}
                          </span>
                          <span aria-hidden="true">·</span>
                          {sch.unit === 'semua' ? (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[11px]">
                              Putra &amp; Putri
                            </span>
                          ) : (
                            <span>Unit {UNIT_LABELS[sch.unit]}</span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-700">
                            {getUserName(users, sch.guru_utama_id)}
                          </span>
                        </div>
                      </div>

                      {confirmDeleteSchId === sch.id ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteSchedule(sch.id);
                              if (editingSchId === sch.id) {
                                handleCancelEditSchedule();
                              }
                              setConfirmDeleteSchId(null);
                            }}
                            className="min-h-[34px] px-2.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSchId(null)}
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEditSchedule(sch)}
                            aria-label={`Edit jadwal ${sch.target_grup}`}
                            title="Edit jadwal"
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={archivingSchId === sch.id}
                            onClick={() => handleToggleArchiveSch(sch)}
                            aria-label={
                              isArchived
                                ? `Aktifkan kembali jadwal ${sch.target_grup}`
                                : `Arsipkan jadwal ${sch.target_grup}`
                            }
                            title={isArchived ? 'Aktifkan kembali' : 'Arsipkan'}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isArchived ? (
                              <ArchiveRestore className="w-4 h-4 text-emerald-700" />
                            ) : (
                              <Archive className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSchId(sch.id)}
                            aria-label={`Hapus jadwal ${sch.target_grup}`}
                            title="Hapus permanen"
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: GURU, ADMIN & WALI SANTRI + LINK PORTAL */}
      {subTab === 'pengguna' && (
        <div className="space-y-6">
          {/* Card: Shareable Wali Santri Portal Link */}
          <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold text-emerald-950 flex items-center gap-2">
                <Link2 className="w-4 h-4 text-emerald-700 shrink-0" />
                Link Portal Wali Santri (Tanpa Akun)
              </div>
              <p className="text-xs text-emerald-900/80 leading-relaxed">
                Bagikan link ini ke wali santri agar dapat mengecek kehadiran kemarin, persentase kedisiplinan, dan riwayat anaknya dengan memasukkan <strong>NIS</strong> dan <strong>PIN Wali (4 digit)</strong>. Anda juga bisa menyalin link langsung beserta PIN per santri dari tab <em>Data Santri</em> atau <em>Cek Santri</em>.
              </p>
              <div className="text-[11px] font-mono text-emerald-800 truncate pt-0.5">
                {generalWaliLink}
              </div>
            </div>

            <button
              type="button"
              onClick={handleCopyGeneralWaliLink}
              className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shrink-0 cursor-pointer whitespace-nowrap"
            >
              {copiedPortalLink ? (
                <>
                  <Check className="w-4 h-4" />
                  Link Tersalin
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  Salin Link Portal Wali
                </>
              )}
            </button>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Form Tambah / Edit Guru / Admin */}
            <section
              ref={userFormSectionRef}
              className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white overflow-hidden scroll-mt-20"
            >
              <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {editingUserUid ? 'Edit Guru / Admin' : 'Tambah Guru / Admin'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {editingUserUid
                      ? 'Perbarui nama lengkap, peran, unit, atau akun login guru.'
                      : 'Daftarkan pengajar baru atau akun pengurus/admin.'}
                  </p>
                </div>
                {editingUserUid && (
                  <button
                    type="button"
                    onClick={handleCancelEditUser}
                    aria-label="Batal edit pengguna"
                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <form onSubmit={handleSubmitUser} className="p-5 space-y-3.5">
                <div>
                  <label
                    htmlFor="usr-name"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Nama Lengkap
                  </label>
                  <input
                    ref={userNameInputRef}
                    id="usr-name"
                    type="text"
                    required
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder="Contoh: Ust. Ahmad Fauzi"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="usr-email"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Email Login
                  </label>
                  <input
                    id="usr-email"
                    type="email"
                    required
                    disabled={
                      online &&
                      Boolean(editingUserUid) &&
                      !isPlaceholderUserUid(editingUserUid || '')
                    }
                    value={userEmail}
                    onChange={(e) => setUserEmail(e.target.value)}
                    placeholder="nama@gmail.com"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {online &&
                    editingUserUid &&
                    !isPlaceholderUserUid(editingUserUid) && (
                      <p className="text-[11px] text-slate-500 mt-1">
                        Email akun login aktif terikat ke Firebase Authentication.
                      </p>
                    )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="usr-role"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Peran
                    </label>
                    <select
                      id="usr-role"
                      value={userRole}
                      disabled={editingUserUid === currentUserUid}
                      onChange={(e) => setUserRole(e.target.value as UserRole)}
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm disabled:bg-slate-100 disabled:text-slate-500"
                    >
                      <option value="guru">Guru / Ustadz</option>
                      <option value="admin">Admin / Pengurus</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="usr-unit"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      Unit Utama
                    </label>
                    <select
                      id="usr-unit"
                      value={userUnit}
                      onChange={(e) => setUserUnit(e.target.value as UnitType)}
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm"
                    >
                      <option value="putra">Putra</option>
                      <option value="putri">Putri</option>
                    </select>
                  </div>
                </div>

                {/* Multi-Unit & Program Scope (Opsional) */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 mb-1">
                      Akses Unit Tambahan (Opsional)
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      {(['putra', 'putri'] as const).map((unitOpt) => (
                        <label
                          key={unitOpt}
                          className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={userExtraUnits.includes(unitOpt)}
                            onChange={() => handleToggleUserExtraUnit(unitOpt)}
                            className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                          />
                          <span>Unit {UNIT_LABELS[unitOpt]}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Centang Putra &amp; Putri jika guru mengajar lintas unit. Kosongkan untuk mengikuti Unit Utama saja.
                    </p>
                  </div>

                  <div className="pt-2 border-t border-slate-200/70">
                    <div className="text-xs font-semibold text-slate-800 mb-1">
                      Cakupan Program (Opsional)
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      {activePrograms.map((prog) => (
                        <label
                          key={prog.id}
                          className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={userProgramIds.includes(prog.id)}
                            onChange={() => handleToggleUserProgram(prog.id)}
                            className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                          />
                          <span>{prog.nama}</span>
                        </label>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Kosongkan jika guru/admin dapat mengakses seluruh program.
                    </p>
                  </div>
                </div>

                {/* Provision Login Credentials OR Password Reset */}
                {(!editingUserUid || isPlaceholderUserUid(editingUserUid)) ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5">
                    <div>
                      <label
                        htmlFor="usr-password"
                        className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 mb-1"
                      >
                        <KeyRound className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          {editingUserUid
                            ? 'Buat Akun Login (Kata Sandi)'
                            : 'Kata Sandi Login (Opsional)'}
                        </span>
                      </label>
                      <div className="relative">
                        <input
                          id="usr-password"
                          type={showUserPassword ? 'text' : 'password'}
                          value={userPassword}
                          onChange={(e) => setUserPassword(e.target.value)}
                          placeholder={
                            online ? 'Minimal 6 karakter' : 'Minimal 4 karakter'
                          }
                          className="w-full min-h-[40px] pl-3 pr-10 rounded-xl border border-slate-200 bg-white text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowUserPassword((p) => !p)}
                          aria-label={
                            showUserPassword
                              ? 'Sembunyikan sandi'
                              : 'Lihat sandi'
                          }
                          className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          {showUserPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                        {online
                          ? editingUserUid
                            ? 'Isi sandi untuk langsung mengaktifkan login Firebase Auth guru ini tanpa keluar dari sesi Admin; jadwal mengajarnya otomatis terhubung.'
                            : 'Jika diisi, akun login langsung dibuat di Firebase Authentication tanpa keluar dari sesi Admin.'
                          : 'Pada Mode Lokal, guru dapat masuk menggunakan email di atas.'}
                      </p>
                    </div>

                    {online && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowManualUidField((p) => !p)}
                          className="text-[11px] font-medium text-emerald-700 hover:underline cursor-pointer"
                        >
                          {showManualUidField
                            ? 'Sembunyikan input UID manual'
                            : 'Sudah buat akun di Firebase Console? Tautkan UID manual'}
                        </button>
                        {showManualUidField && (
                          <input
                            type="text"
                            value={userCustomUid}
                            onChange={(e) => setUserCustomUid(e.target.value)}
                            placeholder="Tempel User UID dari Firebase Authentication"
                            className="mt-1.5 w-full min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                          />
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  online && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-emerald-900 inline-flex items-center gap-1.5">
                          <KeyRound className="w-3.5 h-3.5 text-emerald-700" />
                          Akun Login Aktif
                        </span>
                        <span className="text-[10px] font-mono text-emerald-800/80 truncate max-w-[140px]">
                          UID: {editingUserUid}
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-900/80 leading-relaxed">
                        Jika guru lupa sandi atau ingin mengganti sandi, kirim link reset sandi resmi ke email di atas (atau ubah langsung di Firebase Console).
                      </p>
                      {onSendPasswordReset && (
                        <button
                          type="button"
                          disabled={sendingReset}
                          onClick={handleTriggerResetPassword}
                          className="w-full min-h-[36px] px-3 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-xs font-semibold text-emerald-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          {sendingReset
                            ? 'Mengirim link reset...'
                            : 'Kirim Link Reset Sandi ke Email'}
                        </button>
                      )}
                    </div>
                  )
                )}

                {userFormError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 flex items-start gap-2 text-xs text-rose-800"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{userFormError}</span>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={savingUser}
                    className="flex-1 min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    {editingUserUid ? (
                      <>
                        <Check className="w-4 h-4" />
                        {savingUser ? 'Menyimpan...' : 'Simpan Perubahan'}
                      </>
                    ) : (
                      <>
                        <Plus className="w-4 h-4" />
                        {savingUser ? 'Menyimpan...' : 'Tambah Pengguna'}
                      </>
                    )}
                  </button>

                  {editingUserUid && (
                    <button
                      type="button"
                      disabled={savingUser}
                      onClick={handleCancelEditUser}
                      className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Batal
                    </button>
                  )}
                </div>
              </form>
            </section>

            {/* Daftar Guru & Admin */}
            <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Daftar Guru &amp; Admin
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {filteredUsers.length} akun ditampilkan
                    </p>
                  </div>

                  <div
                    role="tablist"
                    aria-label="Filter peran pengguna"
                    className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100"
                  >
                    {(
                      [
                        { id: 'semua', label: 'Semua' },
                        { id: 'guru', label: 'Guru' },
                        { id: 'admin', label: 'Admin' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={roleFilter === opt.id}
                        onClick={() => setRoleFilter(opt.id)}
                        className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                          roleFilter === opt.id
                            ? 'bg-white text-emerald-800 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Cari nama atau email..."
                    className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50/70 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                {filteredUsers.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Tidak ada pengguna sesuai filter.
                  </div>
                ) : (
                  filteredUsers.map((u) => {
                    const isSelf = u.uid === currentUserUid;
                    const active = u.status_aktif !== false;
                    const needsAuthActivation =
                      online && isPlaceholderUserUid(u.uid);
                    const isEditingThis = editingUserUid === u.uid;
                    const roleBadgeClass =
                      u.role === 'admin'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700';

                    return (
                      <div
                        key={u.uid}
                        className={`px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isEditingThis ? 'bg-emerald-50/40' : ''
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {u.nama}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${roleBadgeClass}`}
                            >
                              {u.role === 'admin' && scheduledTeacherUids.has(u.uid)
                                ? 'Admin & Pengajar'
                                : ROLE_LABELS[u.role]}
                            </span>
                            {needsAuthActivation && (
                              <span className="px-2 py-0.5 rounded-md border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-semibold">
                                Belum ada sandi login
                              </span>
                            )}
                            {!active && (
                              <span className="px-2 py-0.5 rounded-md border border-rose-200 bg-rose-50 text-rose-700 text-[11px] font-semibold">
                                Non-aktif
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-mono">{u.email}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {u.units && u.units.length > 1
                                ? 'Unit Putra & Putri'
                                : `Unit ${UNIT_LABELS[u.unit]}`}
                            </span>
                            {u.program_ids && u.program_ids.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-800 font-medium">
                                  {u.program_ids
                                    .map((pid) => programMap.get(pid)?.nama || pid)
                                    .join(', ')}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEditUser(u)}
                            aria-label={`Edit pengguna ${u.nama}`}
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5 text-slate-500" />
                            <span>Edit</span>
                          </button>

                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => onToggleUserStatus(u.uid)}
                              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                            >
                              {active ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                          )}

                          {!isSelf && (
                            confirmDeleteUserId === u.uid ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onDeleteUser(u.uid);
                                    if (editingUserUid === u.uid) {
                                      handleCancelEditUser();
                                    }
                                    setConfirmDeleteUserId(null);
                                  }}
                                  className="min-h-[34px] px-2.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                                >
                                  Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteUserId(null)}
                                  className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUserId(u.uid)}
                                aria-label={`Hapus pengguna ${u.nama}`}
                                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 5: IMPOR CSV RIWAYAT ABSENSI */}
      {subTab === 'impor_absensi' && (
        <AdminAttendanceImportPanel
          currentUserUid={currentUserUid}
          currentUserName={currentUserName}
          activities={activities}
          schedules={schedules}
          students={students}
          users={users}
          onImportCompleted={onAttendanceImported}
          onNotify={onNotify}
        />
      )}

      {/* TAB 6: PENGATURAN & KURIKULUM */}
      {subTab === 'pengaturan' && (
        <Suspense
          fallback={<LazySubPanelFallback label="Memuat Pengaturan & Kurikulum..." />}
        >
          <AdminConfigPanel
            bundle={bundle}
            onSaveConfig={handleSaveConfig}
            saving={savingConfig}
          />
        </Suspense>
      )}

      {/* TAB 7: TUTUP PERIODE & ARSIP */}
      {subTab === 'arsip_periode' && (
        <Suspense
          fallback={<LazySubPanelFallback label="Memuat Pusat Arsip & Periode..." />}
        >
          <AdminArchiveCenterPanel
            bundle={bundle}
            onOpenCloseWizard={() => setCloseWizardOpen(true)}
            onBundleUpdated={(nextBundle) => {
              onBundleUpdated?.(nextBundle);
            }}
            onNotify={onNotify}
            refreshToken={archiveRefreshToken}
          />
        </Suspense>
      )}

      {closeWizardOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="rounded-2xl border border-slate-200 bg-white px-6 py-4 shadow-xl flex items-center gap-2.5 text-sm text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-700 shrink-0" />
                <span>Memuat Wizard Tutup Periode...</span>
              </div>
            </div>
          }
        >
          <AdminPeriodCloseWizard
            isOpen={closeWizardOpen}
            bundle={bundle}
            overrides={overrides}
            onClose={() => setCloseWizardOpen(false)}
            onCompleted={(res) => {
              onBundleUpdated?.(res.bundle);
              setArchiveRefreshToken((prev) => prev + 1);
            }}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* Modal Edit Data Santri */}
      {editingStudent && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-student-modal-title"
          onClick={handleCloseEditStudent}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3
                  id="edit-student-modal-title"
                  className="text-base font-bold text-slate-900"
                >
                  Edit Data Santri
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Perubahan tidak menghapus riwayat absensi santri yang sudah tercatat.
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseEditStudent}
                disabled={savingEditStudent}
                aria-label="Tutup modal edit santri"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSubmitEditStudent}
              className="p-5 space-y-4 max-h-[80vh] overflow-y-auto"
            >
              <div>
                <label
                  htmlFor="edit-st-name"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Nama Santri
                </label>
                <input
                  id="edit-st-name"
                  type="text"
                  required
                  autoFocus
                  value={editStudentName}
                  onChange={(e) => setEditStudentName(e.target.value)}
                  placeholder="Nama lengkap santri"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-st-nis"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    NIS
                  </label>
                  <input
                    id="edit-st-nis"
                    type="text"
                    required
                    value={editStudentNis}
                    onChange={(e) => setEditStudentNis(e.target.value)}
                    placeholder="2025011"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                  {editingStudent.nis_lama && (
                    <p className="text-[11px] text-slate-500 mt-1 font-mono">
                      NIS sebelumnya: {editingStudent.nis_lama}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="edit-st-pin"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    PIN Wali (4 Digit)
                  </label>
                  <input
                    id="edit-st-pin"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={editStudentPin}
                    onChange={(e) =>
                      setEditStudentPin(
                        e.target.value.replace(/\D/g, '').slice(0, 4)
                      )
                    }
                    placeholder="Kosongkan = 4 digit akhir NIS"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-st-unit"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Unit Pesantren
                  </label>
                  <select
                    id="edit-st-unit"
                    value={editStudentUnit}
                    onChange={(e) =>
                      setEditStudentUnit(e.target.value as UnitType)
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="putra">Putra</option>
                    <option value="putri">Putri</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="edit-st-status"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Status Santri
                  </label>
                  <select
                    id="edit-st-status"
                    value={editStudentStatus}
                    onChange={(e) =>
                      setEditStudentStatus(
                        e.target.value as StudentLifecycleStatus
                      )
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="aktif">Aktif</option>
                    <option value="lulus">Lulus</option>
                    <option value="boyong">Boyong / Pindah</option>
                    <option value="cuti">Cuti</option>
                  </select>
                </div>
              </div>

              {editStudentStatus !== 'aktif' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                  <div>
                    <label
                      htmlFor="edit-st-nonaktif-date"
                      className="block text-xs font-semibold text-amber-950 mb-1"
                    >
                      Tanggal Non-Aktif
                    </label>
                    <input
                      id="edit-st-nonaktif-date"
                      type="date"
                      value={editStudentTanggalNonaktif}
                      onChange={(e) =>
                        setEditStudentTanggalNonaktif(e.target.value)
                      }
                      className="w-full min-h-[38px] px-3 rounded-lg border border-amber-200 bg-white text-sm"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="edit-st-nonaktif-reason"
                      className="block text-xs font-semibold text-amber-950 mb-1"
                    >
                      Alasan / Keterangan
                    </label>
                    <input
                      id="edit-st-nonaktif-reason"
                      type="text"
                      value={editStudentAlasanNonaktif}
                      onChange={(e) =>
                        setEditStudentAlasanNonaktif(e.target.value)
                      }
                      placeholder="Contoh: Lulus / Pindah sekolah"
                      className="w-full min-h-[38px] px-3 rounded-lg border border-amber-200 bg-white text-sm"
                    />
                  </div>
                </div>
              )}

              {/* Dynamic Group Categories */}
              <div className="space-y-2 pt-1 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-500">
                  Penempatan Kelompok &amp; Kelas
                </div>
                {renderDynamicGroupFields(
                  editStudentGroups,
                  setEditStudentGroups,
                  editStudentManualCats,
                  setEditStudentManualCats,
                  'edit-st'
                )}
              </div>

              {/* Collapsible Nomor Induk per Lembaga */}
              <div className="pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowEditProgramIds((p) => !p)}
                  className="text-xs font-semibold text-slate-700 hover:text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {showEditProgramIds ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  Nomor Induk per Lembaga (Opsional)
                </button>
                {showEditProgramIds && (
                  <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {programs.map((prog) => (
                      <div key={prog.id}>
                        <label
                          htmlFor={`edit-st-progid-${prog.id}`}
                          className="block text-[11px] font-medium text-slate-600 mb-1"
                        >
                          No. Induk {prog.nama}
                        </label>
                        <input
                          id={`edit-st-progid-${prog.id}`}
                          type="text"
                          value={editStudentProgramIds[prog.id] || ''}
                          onChange={(e) =>
                            setEditStudentProgramIds((prev) => ({
                              ...prev,
                              [prog.id]: e.target.value,
                            }))
                          }
                          placeholder="Opsional (mis. NISN / No. Madin)"
                          className="w-full min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {editStudentError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{editStudentError}</span>
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCloseEditStudent}
                  disabled={savingEditStudent}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEditStudent}
                  className="min-h-[44px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  {savingEditStudent ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Update NIS Massal via CSV */}
      {showNisUpdateModal && (
        <AdminNisUpdateModal
          students={students}
          onApplyUpdates={handleApplyBulkNisUpdates}
          onClose={() => setShowNisUpdateModal(false)}
        />
      )}

      {/* Modal Migrasi / Ubah Nama Kelas Massal */}
      {showGroupMigrationModal && (
        <AdminGroupMigrationModal
          bundle={bundle}
          students={students}
          schedules={schedules}
          activities={activities}
          groupCategories={groupCategories}
          defaultUnitFilter={unitFilter}
          onMigrated={(result) => {
            onBundleUpdated?.(result.bundle);
            setShowGroupMigrationModal(false);
            const parts: string[] = [];
            if (result.updatedStudentsCount > 0) {
              parts.push(`${result.updatedStudentsCount} santri`);
            }
            if (result.updatedSchedulesCount > 0) {
              parts.push(`${result.updatedSchedulesCount} jadwal`);
            }
            const summary = parts.length > 0 ? parts.join(' & ') : 'opsi kelas';
            onNotify(
              `Migrasi selesai: ${summary} berhasil dipindahkan tanpa mengubah riwayat absensi.${
                result.removedOldOption ? ' Opsi lama yang kosong juga telah dirapikan.' : ''
              }`
            );
          }}
          onClose={() => setShowGroupMigrationModal(false)}
        />
      )}
    </div>
  );
};
