import type {
  AbsenceCode,
  AbsenceValue,
  AcademicPeriod,
  Activity,
  ActivityMode,
  DisciplinePillar,
  GroupCategory,
  JournalPolicy,
  MasterConfigBundle,
  Program,
  Schedule,
  ScheduleUnit,
  ScoreSettings,
  Student,
  StudentLifecycleStatus,
  Subject,
  UnitType,
} from '../types';
import { getLocalDateTimeString } from './dateUtils';

const VALID_LIFECYCLE_STATUSES: ReadonlySet<StudentLifecycleStatus> = new Set([
  'aktif',
  'lulus',
  'boyong',
  'cuti',
]);

const VALID_ACTIVITY_MODES: ReadonlySet<ActivityMode> = new Set([
  'kbm',
  'non_kbm',
]);

const VALID_JOURNAL_POLICIES: ReadonlySet<JournalPolicy> = new Set([
  'off',
  'opsional',
  'wajib',
]);

export const DEFAULT_DISCIPLINE_PILLARS: readonly DisciplinePillar[] = [
  {
    id: 'ibadah',
    nama: 'Ibadah & Amaliyah',
    bobot: 40,
    batas_alfa_kritis: 9,
    urutan: 1,
    aktif: true,
  },
  {
    id: 'pesantren',
    nama: 'Pendidikan Pesantren',
    bobot: 35,
    batas_alfa_kritis: 10,
    urutan: 2,
    aktif: true,
  },
  {
    id: 'formal',
    nama: 'Sekolah Formal',
    bobot: 25,
    batas_alfa_kritis: 12,
    urutan: 3,
    aktif: true,
  },
];

export const DEFAULT_PILLAR_WARNING_THRESHOLD = 80;

const DEFAULT_SCORE_SETTINGS: ScoreSettings = {
  penalti_sakit: 0,
  penalti_izin: 0.25,
  penalti_alfa: 1,
  pillars: DEFAULT_DISCIPLINE_PILLARS.map((p) => ({ ...p })),
  activity_pillar_map: {},
  activity_default_weight: {},
  activity_teacher_label: {},
  pillar_warning_threshold: DEFAULT_PILLAR_WARNING_THRESHOLD,
};

export const TEACHER_LABEL_AUTO_USTADZ = 'ustadz_ustadzah';
export const DEFAULT_TEACHER_LABEL = 'Guru';

const ABSENCE_VALUE_REGEX = /^([ISA])(?::([1-9]|1[0-2]))?$/;

const IBADAH_ACTIVITY_REGEX =
  /\b(sholat|shalat|salat|jamaah|jama'ah|subuh|shubuh|dzuhur|zuhur|ashar|asar|maghrib|magrib|isya|tahajud|tahajjud|dhuha|duha|mujahadah|wirid|rotib|ratib|tahlil|yasin|istighosah|istighotsah|dzikir|zikir|ibadah|qiyamul)\b/i;

const MADIN_ACTIVITY_REGEX = /\b(madin|diniyah|diniyyah)\b/i;

const PESANTREN_ACTIVITY_REGEX =
  /\b(madin|diniyah|diniyyah|ngaji|mengaji|sorogan|bandongan|kitab|tahfidz|tahfizh|kajian|setoran|halaqah|halaqoh|murojaah|murajaah|takror|musyawarah|bahtsul)\b/i;

const FORMAL_ACTIVITY_REGEX =
  /\b(formal|kbm sekolah|mts|ma|smp|sma|sd|mi|pelajaran umum)\b/i;

function clampSessionWeight(raw: unknown, fallback = 1): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(12, Math.max(1, Math.round(num)));
}

/**
 * Returns the sorted list of configured DisciplinePillars,
 * falling back to the 3 default pillars (Ibadah 40%, Pesantren 35%, Formal 25%).
 */
export function getDisciplinePillars(
  scoreSettings?: ScoreSettings
): DisciplinePillar[] {
  const raw = scoreSettings?.pillars;
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .filter((p): p is DisciplinePillar =>
        Boolean(p && typeof p === 'object' && p.id)
      )
      .map((p, idx) => ({
        id: String(p.id).trim(),
        nama: String(p.nama || p.id).trim(),
        bobot:
          typeof p.bobot === 'number' && Number.isFinite(p.bobot)
            ? Math.min(100, Math.max(0, p.bobot))
            : 0,
        ...(typeof p.batas_alfa_kritis === 'number' &&
        Number.isFinite(p.batas_alfa_kritis) &&
        p.batas_alfa_kritis > 0
          ? { batas_alfa_kritis: Math.round(p.batas_alfa_kritis) }
          : {}),
        urutan:
          typeof p.urutan === 'number' && Number.isFinite(p.urutan)
            ? p.urutan
            : idx + 1,
        aktif: p.aktif !== false,
      }))
      .sort((a, b) => a.urutan - b.urutan);
  }
  return DEFAULT_DISCIPLINE_PILLARS.map((p) => ({ ...p }));
}

/**
 * Infers the default pillar ID for an activity based on its program and name.
 */
export function inferDefaultActivityPillarId(
  activity: Partial<Activity>
): string {
  const name = String(activity.nama_kegiatan || '').trim();
  const programId = inferActivityProgramId(activity);

  if (programId === 'formal') return 'formal';
  if (programId === 'madin') return 'pesantren';
  if (IBADAH_ACTIVITY_REGEX.test(name)) return 'ibadah';
  if (PESANTREN_ACTIVITY_REGEX.test(name)) return 'pesantren';
  if (FORMAL_ACTIVITY_REGEX.test(name)) return 'formal';
  return 'pesantren';
}

/**
 * Resolves the effective DisciplinePillar ID for an activity,
 * respecting Admin's explicit mapping in score_settings.activity_pillar_map.
 */
export function getActivityPillarId(
  activity: Partial<Activity>,
  scoreSettings?: ScoreSettings
): string {
  const pillars = getDisciplinePillars(scoreSettings);
  const validIds = new Set(pillars.map((p) => p.id));
  const actId = String(activity.id || '').trim();
  const mapped = actId
    ? String(scoreSettings?.activity_pillar_map?.[actId] || '').trim()
    : '';
  if (mapped && validIds.has(mapped)) {
    return mapped;
  }
  const inferred = inferDefaultActivityPillarId(activity);
  if (validIds.has(inferred)) {
    return inferred;
  }
  return pillars.find((p) => p.aktif)?.id || pillars[0]?.id || 'pesantren';
}

/**
 * Infers default uniform session weight (1..12) when not explicitly configured:
 * - Madin activities default to 3
 * - Other activities default to 1
 */
export function inferDefaultActivityWeight(
  activity: Partial<Activity>
): number {
  const name = String(activity.nama_kegiatan || '').trim();
  const programId = inferActivityProgramId(activity);
  if (programId === 'madin' || MADIN_ACTIVITY_REGEX.test(name)) {
    return 3;
  }
  return 1;
}

/**
 * Resolves an activity's default uniform weight (1..12) from score_settings.activity_default_weight,
 * falling back to inferDefaultActivityWeight.
 */
export function getActivityDefaultWeight(
  activity: Partial<Activity>,
  scoreSettings?: ScoreSettings
): number {
  const actId = String(activity.id || '').trim();
  if (actId && scoreSettings?.activity_default_weight) {
    const raw = scoreSettings.activity_default_weight[actId];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1) {
      return clampSessionWeight(raw, 1);
    }
  }
  return inferDefaultActivityWeight(activity);
}

/**
 * Returns the raw configured teacher label setting for an activity
 * ('' = default 'Guru', 'ustadz_ustadzah' = unit-aware Ustadz/Ustadzah, or custom text).
 */
export function getRawActivityTeacherLabel(
  activityId: string | undefined,
  scoreSettings?: ScoreSettings
): string {
  const actId = String(activityId || '').trim();
  if (!actId || !scoreSettings?.activity_teacher_label) return '';
  return String(scoreSettings.activity_teacher_label[actId] || '').trim();
}

/**
 * Resolves the display teacher term for an activity & unit (defaults to 'Guru').
 * Supports unit-aware 'ustadz_ustadzah' ('Ustadz' for putra, 'Ustadzah' for putri).
 */
export function getActivityTeacherLabel(
  activityId: string | undefined,
  scoreSettings?: ScoreSettings,
  unit?: ScheduleUnit | UnitType
): string {
  const raw = getRawActivityTeacherLabel(activityId, scoreSettings);
  if (!raw) return DEFAULT_TEACHER_LABEL;
  if (raw === TEACHER_LABEL_AUTO_USTADZ) {
    if (unit === 'putra') return 'Ustadz';
    if (unit === 'putri') return 'Ustadzah';
    return 'Ustadz/Ustadzah';
  }
  return raw;
}

export function formatTeacherLabelDisplay(raw: string): string {
  const clean = raw.trim();
  if (!clean) return DEFAULT_TEACHER_LABEL;
  if (clean === TEACHER_LABEL_AUTO_USTADZ) return 'Ustadz / Ustadzah';
  return clean;
}

/**
 * Resolves the effective session weight (1..12) for a Schedule:
 * Uses schedule.jp_weight when explicitly set (>= 1), otherwise falls back
 * to the activity's configured/inferred default weight.
 */
export function getEffectiveScheduleWeight(
  schedule: Partial<Schedule>,
  activity?: Partial<Activity>,
  scoreSettings?: ScoreSettings
): number {
  if (
    typeof schedule.jp_weight === 'number' &&
    Number.isFinite(schedule.jp_weight) &&
    schedule.jp_weight >= 1
  ) {
    return clampSessionWeight(schedule.jp_weight, 1);
  }
  if (activity) {
    return getActivityDefaultWeight(activity, scoreSettings);
  }
  return 1;
}

/**
 * Returns the warning threshold percentage (50..99) for individual pillar alerts.
 */
export function getPillarWarningThreshold(
  scoreSettings?: ScoreSettings
): number {
  const raw = scoreSettings?.pillar_warning_threshold;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.min(99, Math.max(50, Math.round(raw)));
  }
  return DEFAULT_PILLAR_WARNING_THRESHOLD;
}

function cleanGroupOption(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value || value === '-') return '';
  return value;
}

function deriveFallbackPinWali(nis: string): string {
  const clean = (nis || '').trim();
  const digitsOnly = clean.replace(/\D/g, '');
  const source = digitsOnly || clean;
  if (!source) return '0000';
  return source.slice(-4).padStart(4, '0');
}

function normalizePinWaliInternal(rawPin: unknown, nis: string): string {
  const cleanPin = String(rawPin ?? '').trim();
  if (!cleanPin) return deriveFallbackPinWali(nis);
  const digits = cleanPin.replace(/\D/g, '');
  if (digits.length >= 4) return digits.slice(0, 4);
  if (digits.length > 0) return digits.padStart(4, '0');
  return deriveFallbackPinWali(nis);
}

function getCurrentHijriYear(date: Date): number {
  try {
    const formatted = new Intl.DateTimeFormat('en-u-ca-islamic', {
      year: 'numeric',
    }).format(date);
    const match = formatted.match(/\d{4}/);
    if (match) {
      const parsed = Number(match[0]);
      if (Number.isFinite(parsed) && parsed >= 1400 && parsed <= 1600) {
        return parsed;
      }
    }
  } catch {
    // Fallback below for environments without islamic ICU calendar
  }
  return Math.round((date.getFullYear() - 622) * (33 / 32));
}

const DEFAULT_TWO_TIER_CATEGORY_IDS = new Set(['kelas_madin', 'kelas_formal']);
const DEFAULT_TWO_TIER_SUB_OPSI = ['A', 'B'];
const TWO_TIER_VALUE_REGEX = /^(.+?)\s*\(([^()]+)\)\s*$/;

/**
 * Splits a 2-tier group value like "MA 1 (A)" into { lapis1: 'MA 1', lapis2: 'A' }.
 * Legacy/1-tier values without parentheses like "MA 1" return { lapis1: 'MA 1', lapis2: '' }.
 */
export function parseTwoTierGroupValue(raw: string): {
  lapis1: string;
  lapis2: string;
} {
  const cleaned = cleanGroupOption(raw);
  if (!cleaned) return { lapis1: '', lapis2: '' };
  const match = cleaned.match(TWO_TIER_VALUE_REGEX);
  if (match) {
    const lapis1 = cleanGroupOption(match[1]);
    const lapis2 = cleanGroupOption(match[2]);
    if (lapis1 && lapis2) {
      return { lapis1, lapis2 };
    }
  }
  return { lapis1: cleaned, lapis2: '' };
}

/**
 * Formats a 2-tier group value into "Tingkat (Ruang)" when lapis2 is provided,
 * or plain "Tingkat" when lapis2 is empty.
 */
export function formatTwoTierGroupValue(
  lapis1: string,
  lapis2?: string
): string {
  const clean1 = cleanGroupOption(lapis1);
  if (!clean1) return '';
  const clean2 = cleanGroupOption(lapis2 || '');
  return clean2 ? `${clean1} (${clean2})` : clean1;
}

/**
 * Case-insensitive group matcher supporting both 1-tier and 2-tier values:
 * - Target "MA 1" (no lapis2) matches "MA 1", "MA 1 (A)", and "MA 1 (B)".
 * - Target "MA 1 (A)" (with lapis2) ONLY matches "MA 1 (A)".
 */
export function matchesGroupValue(
  studentValue: string,
  targetValue: string
): boolean {
  const cleanStudent = cleanGroupOption(studentValue);
  const cleanTarget = cleanGroupOption(targetValue);
  if (!cleanStudent || !cleanTarget) return false;
  if (cleanStudent.toLowerCase() === cleanTarget.toLowerCase()) return true;

  const studentParsed = parseTwoTierGroupValue(cleanStudent);
  const targetParsed = parseTwoTierGroupValue(cleanTarget);
  if (!studentParsed.lapis1 || !targetParsed.lapis1) return false;

  if (studentParsed.lapis1.toLowerCase() !== targetParsed.lapis1.toLowerCase()) {
    return false;
  }
  if (!targetParsed.lapis2) {
    return true;
  }
  return (
    studentParsed.lapis2.toLowerCase() === targetParsed.lapis2.toLowerCase()
  );
}

function getRawStudentGroupCandidates(
  student: Student,
  categoryId: string
): string[] {
  const rawGroup = student.groups?.[categoryId];
  const candidates: string[] = [];
  if (Array.isArray(rawGroup)) {
    candidates.push(...rawGroup);
  } else if (typeof rawGroup === 'string') {
    candidates.push(rawGroup);
  }
  if (
    categoryId === 'kelompok_belajar' ||
    categoryId === 'kelas_madin' ||
    categoryId === 'kelas_formal'
  ) {
    const legacy = student[categoryId];
    if (typeof legacy === 'string') {
      candidates.push(legacy);
    }
  }
  return candidates;
}

function collectUniqueOptions(
  students: Student[],
  categoryId: string,
  twoTier = false
): string[] {
  const uniqueMap = new Map<string, string>();
  for (const student of students) {
    const candidates = getRawStudentGroupCandidates(student, categoryId);
    for (const item of candidates) {
      const cleaned = cleanGroupOption(item);
      if (!cleaned) continue;
      const optionValue = twoTier
        ? parseTwoTierGroupValue(cleaned).lapis1
        : cleaned;
      if (!optionValue) continue;
      const key = optionValue.toLowerCase();
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, optionValue);
      }
    }
  }
  return Array.from(uniqueMap.values()).sort((a, b) =>
    a.localeCompare(b, 'id', { numeric: true })
  );
}

function collectUniqueSubOptions(
  students: Student[],
  categoryId: string,
  seedDefaults: string[] = []
): string[] {
  const uniqueMap = new Map<string, string>();
  for (const seed of seedDefaults) {
    const cleaned = cleanGroupOption(seed);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, cleaned);
    }
  }
  for (const student of students) {
    const candidates = getRawStudentGroupCandidates(student, categoryId);
    for (const item of candidates) {
      const { lapis2 } = parseTwoTierGroupValue(item);
      if (!lapis2) continue;
      const key = lapis2.toLowerCase();
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, lapis2);
      }
    }
  }
  return Array.from(uniqueMap.values()).sort((a, b) =>
    a.localeCompare(b, 'id', { numeric: true })
  );
}

/**
 * Builds the default MasterConfigBundle from existing students & activities
 * so legacy Firestore databases and localStorage caches upgrade seamlessly.
 */
export function createDefaultMasterConfig(
  students: Student[],
  activities: Activity[]
): MasterConfigBundle {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1..12
  const masehiStartYear = month >= 7 ? year : year - 1;
  const masehiEndYear = masehiStartYear + 1;
  const masehiStartDate = `${masehiStartYear}-07-01`;
  const masehiEndDate = `${masehiEndYear}-06-30`;
  const masehiLabel = `${masehiStartYear}/${masehiEndYear}`;

  const hijriStartYear = getCurrentHijriYear(now);
  const hijriEndYear = hijriStartYear + 1;
  const hijriLabel = `${hijriStartYear}/${hijriEndYear} H`;

  const programs: Program[] = [
    {
      id: 'ponpes',
      nama: 'Pondok Pesantren',
      counting_mode: 'per_kegiatan',
      satuan_label: 'Kegiatan',
      bobot_skor: 40,
      label_referensi: 'Kitab / Halaman',
      label_tindak_lanjut: 'Tindak Lanjut / Murajaah',
      tampil_jurnal_wali: true,
      aktif: true,
    },
    {
      id: 'madin',
      nama: 'Madrasah Diniyah',
      counting_mode: 'per_kegiatan',
      satuan_label: 'Pertemuan',
      bobot_skor: 30,
      label_referensi: 'Kitab / Bab / Halaman',
      label_tindak_lanjut: 'Tugas / Hafalan',
      tampil_jurnal_wali: true,
      aktif: true,
    },
    {
      id: 'formal',
      nama: 'Sekolah Formal',
      counting_mode: 'per_jp',
      satuan_label: 'JP',
      bobot_skor: 30,
      label_referensi: 'Bab / Halaman / KD',
      label_tindak_lanjut: 'PR / Tugas',
      tampil_jurnal_wali: true,
      aktif: true,
    },
  ];

  const groupCategories: GroupCategory[] = [
    {
      id: 'kelompok_belajar',
      nama: 'Kelompok Belajar',
      mode_pilih: 'single',
      jumlah_lapis: 1,
      opsi: collectUniqueOptions(students, 'kelompok_belajar', false),
      urutan: 1,
      aktif: true,
    },
    {
      id: 'kelas_madin',
      nama: 'Kelas Madin',
      mode_pilih: 'single',
      jumlah_lapis: 2,
      opsi: collectUniqueOptions(students, 'kelas_madin', true),
      sub_opsi: collectUniqueSubOptions(
        students,
        'kelas_madin',
        DEFAULT_TWO_TIER_SUB_OPSI
      ),
      urutan: 2,
      aktif: true,
    },
    {
      id: 'kelas_formal',
      nama: 'Kelas Formal',
      mode_pilih: 'single',
      jumlah_lapis: 2,
      opsi: collectUniqueOptions(students, 'kelas_formal', true),
      sub_opsi: collectUniqueSubOptions(
        students,
        'kelas_formal',
        DEFAULT_TWO_TIER_SUB_OPSI
      ),
      urutan: 3,
      aktif: true,
    },
  ];

  // Preserve any custom category IDs already referenced by existing activities
  const knownCategoryIds = new Set(groupCategories.map((c) => c.id));
  for (const act of activities) {
    const customCatId = (act.target_category_id || act.tipe_target || '').trim();
    if (!customCatId || customCatId === 'ALL_UNIT' || knownCategoryIds.has(customCatId)) continue;
    knownCategoryIds.add(customCatId);
    groupCategories.push({
      id: customCatId,
      nama: customCatId.replace(/_/g, ' '),
      mode_pilih: 'single',
      jumlah_lapis: 1,
      opsi: [],
      urutan: groupCategories.length + 1,
      aktif: true,
    });
  }

  const academicPeriods: AcademicPeriod[] = [
    {
      id: `per-ponpes-${masehiStartYear}`,
      program_id: 'ponpes',
      nama: `Tahun Ajaran ${masehiLabel}`,
      sistem_kalender: 'masehi',
      tanggal_mulai: masehiStartDate,
      tanggal_selesai: masehiEndDate,
      is_active: true,
    },
    {
      id: `per-madin-${hijriStartYear}`,
      program_id: 'madin',
      nama: `Tahun Ajaran ${hijriLabel}`,
      sistem_kalender: 'hijriah',
      tanggal_mulai: masehiStartDate,
      tanggal_selesai: masehiEndDate,
      is_active: true,
    },
    {
      id: `per-formal-${masehiStartYear}`,
      program_id: 'formal',
      nama: `Tahun Ajaran ${masehiLabel}`,
      sistem_kalender: 'masehi',
      tanggal_mulai: masehiStartDate,
      tanggal_selesai: masehiEndDate,
      is_active: true,
    },
  ];

  return {
    programs,
    group_categories: groupCategories,
    subjects: [],
    academic_periods: academicPeriods,
    score_settings: {
      penalti_sakit: DEFAULT_SCORE_SETTINGS.penalti_sakit,
      penalti_izin: DEFAULT_SCORE_SETTINGS.penalti_izin,
      penalti_alfa: DEFAULT_SCORE_SETTINGS.penalti_alfa,
      pillars: DEFAULT_DISCIPLINE_PILLARS.map((p) => ({ ...p })),
      activity_pillar_map: {},
      activity_default_weight: {},
      activity_teacher_label: {},
      pillar_warning_threshold: DEFAULT_PILLAR_WARNING_THRESHOLD,
    },
    updated_at: getLocalDateTimeString(),
  };
}

/**
 * Safely hydrates a partial/stored MasterConfigBundle from Firestore or localStorage
 * without discarding any custom programs, categories, subjects, or periods.
 */
export function normalizeMasterConfig(
  raw: Partial<MasterConfigBundle> | null | undefined,
  students: Student[],
  activities: Activity[]
): MasterConfigBundle {
  const defaults = createDefaultMasterConfig(students, activities);
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const programs: Program[] =
    Array.isArray(raw.programs) && raw.programs.length > 0
      ? raw.programs
          .filter((p): p is Program => Boolean(p && typeof p === 'object' && p.id))
          .map((p) => ({
            id: String(p.id).trim(),
            nama: String(p.nama || p.id).trim(),
            counting_mode: p.counting_mode === 'per_jp' ? 'per_jp' : 'per_kegiatan',
            satuan_label: String(
              p.satuan_label || (p.counting_mode === 'per_jp' ? 'JP' : 'Kegiatan')
            ).trim(),
            bobot_skor:
              typeof p.bobot_skor === 'number' && Number.isFinite(p.bobot_skor)
                ? Math.max(0, p.bobot_skor)
                : 0,
            ...(p.label_referensi ? { label_referensi: String(p.label_referensi) } : {}),
            ...(p.label_tindak_lanjut
              ? { label_tindak_lanjut: String(p.label_tindak_lanjut) }
              : {}),
            ...(typeof p.tampil_jurnal_wali === 'boolean'
              ? { tampil_jurnal_wali: p.tampil_jurnal_wali }
              : {}),
            aktif: p.aktif !== false,
          }))
      : defaults.programs;

  const group_categories: GroupCategory[] =
    Array.isArray(raw.group_categories) && raw.group_categories.length > 0
      ? raw.group_categories
          .filter(
            (c): c is GroupCategory => Boolean(c && typeof c === 'object' && c.id)
          )
          .map((c, idx): GroupCategory => {
            const id = String(c.id).trim();
            const mode_pilih: 'single' | 'multi' =
              c.mode_pilih === 'multi' ? 'multi' : 'single';
            const jumlah_lapis: 1 | 2 =
              mode_pilih === 'multi'
                ? 1
                : c.jumlah_lapis === 1 || c.jumlah_lapis === 2
                ? c.jumlah_lapis
                : DEFAULT_TWO_TIER_CATEGORY_IDS.has(id)
                ? 2
                : 1;

            const rawOpsi = Array.isArray(c.opsi)
              ? c.opsi.map(cleanGroupOption).filter(Boolean)
              : [];

            if (jumlah_lapis === 2) {
              const tier1Map = new Map<string, string>();
              const extractedTier2: string[] = [];
              for (const item of rawOpsi) {
                const parsed = parseTwoTierGroupValue(item);
                if (parsed.lapis1) {
                  const key = parsed.lapis1.toLowerCase();
                  if (!tier1Map.has(key)) tier1Map.set(key, parsed.lapis1);
                }
                if (parsed.lapis2) {
                  extractedTier2.push(parsed.lapis2);
                }
              }

              const subMap = new Map<string, string>();
              const rawSubSource = Array.isArray(c.sub_opsi)
                ? [...c.sub_opsi, ...extractedTier2]
                : [
                    ...DEFAULT_TWO_TIER_SUB_OPSI,
                    ...collectUniqueSubOptions(students, id),
                    ...extractedTier2,
                  ];
              for (const sub of rawSubSource) {
                const cleaned = cleanGroupOption(sub);
                if (!cleaned) continue;
                const key = cleaned.toLowerCase();
                if (!subMap.has(key)) subMap.set(key, cleaned);
              }

              return {
                id,
                nama: String(c.nama || id).trim(),
                mode_pilih,
                jumlah_lapis: 2,
                opsi: Array.from(tier1Map.values()),
                sub_opsi: Array.from(subMap.values()),
                urutan:
                  typeof c.urutan === 'number' && Number.isFinite(c.urutan)
                    ? c.urutan
                    : idx + 1,
                aktif: c.aktif !== false,
              };
            }

            return {
              id,
              nama: String(c.nama || id).trim(),
              mode_pilih,
              jumlah_lapis: 1,
              opsi: Array.from(new Set(rawOpsi)),
              urutan:
                typeof c.urutan === 'number' && Number.isFinite(c.urutan)
                  ? c.urutan
                  : idx + 1,
              aktif: c.aktif !== false,
            };
          })
          .sort((a, b) => a.urutan - b.urutan)
      : defaults.group_categories;

  const subjects: Subject[] = Array.isArray(raw.subjects)
    ? raw.subjects
        .filter((s): s is Subject => Boolean(s && typeof s === 'object' && s.id))
        .map((s) => ({
          id: String(s.id).trim(),
          program_id: String(s.program_id || 'formal').trim(),
          nama_mapel: String(s.nama_mapel || '').trim(),
          ...(s.kode ? { kode: String(s.kode).trim() } : {}),
          aktif: s.aktif !== false,
        }))
        .filter((s) => s.nama_mapel.length > 0)
    : [];

  const academic_periods: AcademicPeriod[] =
    Array.isArray(raw.academic_periods) && raw.academic_periods.length > 0
      ? raw.academic_periods
          .filter(
            (ap): ap is AcademicPeriod =>
              Boolean(ap && typeof ap === 'object' && ap.id)
          )
          .map((ap) => ({
            id: String(ap.id).trim(),
            program_id: String(ap.program_id || 'ponpes').trim(),
            nama: String(ap.nama || ap.id).trim(),
            sistem_kalender:
              ap.sistem_kalender === 'hijriah' ? 'hijriah' : 'masehi',
            tanggal_mulai: String(ap.tanggal_mulai || ''),
            tanggal_selesai: String(ap.tanggal_selesai || ''),
            is_active: Boolean(ap.is_active),
          }))
      : defaults.academic_periods;

  const rawScore = raw.score_settings;
  const normalizedPillars = getDisciplinePillars(rawScore);
  const validPillarIds = new Set(normalizedPillars.map((p) => p.id));

  const activityPillarMap: Record<string, string> = {};
  if (
    rawScore?.activity_pillar_map &&
    typeof rawScore.activity_pillar_map === 'object' &&
    !Array.isArray(rawScore.activity_pillar_map)
  ) {
    for (const [actId, pillarId] of Object.entries(
      rawScore.activity_pillar_map
    )) {
      const cleanActId = String(actId || '').trim();
      const cleanPillarId = String(pillarId || '').trim();
      if (cleanActId && cleanPillarId && validPillarIds.has(cleanPillarId)) {
        activityPillarMap[cleanActId] = cleanPillarId;
      }
    }
  }

  const activityDefaultWeight: Record<string, number> = {};
  if (
    rawScore?.activity_default_weight &&
    typeof rawScore.activity_default_weight === 'object' &&
    !Array.isArray(rawScore.activity_default_weight)
  ) {
    for (const [actId, weight] of Object.entries(
      rawScore.activity_default_weight
    )) {
      const cleanActId = String(actId || '').trim();
      const num = Number(weight);
      if (cleanActId && Number.isFinite(num) && num >= 1) {
        activityDefaultWeight[cleanActId] = clampSessionWeight(num, 1);
      }
    }
  }

  const activityTeacherLabel: Record<string, string> = {};
  if (
    rawScore?.activity_teacher_label &&
    typeof rawScore.activity_teacher_label === 'object' &&
    !Array.isArray(rawScore.activity_teacher_label)
  ) {
    for (const [actId, label] of Object.entries(
      rawScore.activity_teacher_label
    )) {
      const cleanActId = String(actId || '').trim();
      const cleanLabel = String(label || '')
        .trim()
        .slice(0, 32);
      if (
        cleanActId &&
        cleanLabel &&
        cleanLabel.toLowerCase() !== 'guru'
      ) {
        activityTeacherLabel[cleanActId] = cleanLabel;
      }
    }
  }

  const score_settings: ScoreSettings = {
    penalti_sakit:
      typeof rawScore?.penalti_sakit === 'number' &&
      Number.isFinite(rawScore.penalti_sakit)
        ? Math.max(0, rawScore.penalti_sakit)
        : DEFAULT_SCORE_SETTINGS.penalti_sakit,
    penalti_izin:
      typeof rawScore?.penalti_izin === 'number' &&
      Number.isFinite(rawScore.penalti_izin)
        ? Math.max(0, rawScore.penalti_izin)
        : DEFAULT_SCORE_SETTINGS.penalti_izin,
    penalti_alfa:
      typeof rawScore?.penalti_alfa === 'number' &&
      Number.isFinite(rawScore.penalti_alfa)
        ? Math.max(0, rawScore.penalti_alfa)
        : DEFAULT_SCORE_SETTINGS.penalti_alfa,
    pillars: normalizedPillars,
    activity_pillar_map: activityPillarMap,
    activity_default_weight: activityDefaultWeight,
    activity_teacher_label: activityTeacherLabel,
    pillar_warning_threshold: getPillarWarningThreshold(rawScore),
  };

  return {
    programs,
    group_categories,
    subjects,
    academic_periods,
    score_settings,
    updated_at: raw.updated_at ? String(raw.updated_at) : defaults.updated_at,
  };
}

/**
 * Validates and normalizes an absence value:
 * Accepts 'I' | 'S' | 'A' as well as partial JP strings 'I:1'..'A:12'.
 */
export function normalizeAbsenceValue(raw: unknown): AbsenceValue | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  const match = cleaned.match(ABSENCE_VALUE_REGEX);
  if (!match) return null;
  const code = match[1] as AbsenceCode;
  if (!match[2]) return code;
  const count = Number(match[2]);
  if (!Number.isInteger(count) || count < 1 || count > 12) return null;
  return `${code}:${count}`;
}

/**
 * Splits an AbsenceValue into its AbsenceCode and effective numeric weight.
 * - 'A'   -> { code: 'A', weight: sessionWeight }
 * - 'A:2' -> { code: 'A', weight: Math.min(2, sessionWeight) }
 */
export function parseAbsenceEntry(
  raw: AbsenceValue | string | undefined,
  sessionWeight = 1
): { code: AbsenceCode; weight: number } | null {
  const normalized = normalizeAbsenceValue(raw);
  if (!normalized) return null;

  const safeSessionWeight =
    typeof sessionWeight === 'number' &&
    Number.isFinite(sessionWeight) &&
    sessionWeight > 0
      ? sessionWeight
      : 1;

  const [codePart, countPart] = normalized.split(':');
  const code = codePart as AbsenceCode;
  if (!countPart) {
    return { code, weight: safeSessionWeight };
  }
  const partialCount = Number(countPart);
  if (!Number.isFinite(partialCount) || partialCount <= 0) {
    return { code, weight: safeSessionWeight };
  }
  return { code, weight: Math.min(partialCount, safeSessionWeight) };
}

/**
 * Extracts the base AbsenceCode ('I' | 'S' | 'A') from any AbsenceValue
 * so legacy UI badges and filters render safely without crashing on 'A:2'.
 */
export function extractAbsenceCode(
  raw: AbsenceValue | string | undefined
): AbsenceCode | null {
  const normalized = normalizeAbsenceValue(raw);
  if (!normalized) return null;
  return normalized.charAt(0) as AbsenceCode;
}

/**
 * Normalizes a Student object while strictly preserving existing student.id,
 * hydrating `groups` from legacy fields, and keeping `status` & `status_aktif` in sync.
 */
export function normalizeStudent(
  s: Partial<Student>,
  fallbackIndex = 0
): Student {
  const resolvedId =
    typeof s.id === 'string' && s.id.trim().length > 0
      ? s.id
      : `s-${fallbackIndex + 1}`;
  const resolvedNis = String(
    s.nis || `2025${String(fallbackIndex + 1).padStart(3, '0')}`
  ).trim();

  const rawGroups: Record<string, string | string[]> = {};
  if (s.groups && typeof s.groups === 'object' && !Array.isArray(s.groups)) {
    for (const [key, val] of Object.entries(s.groups)) {
      const cleanKey = key.trim();
      if (!cleanKey) continue;
      if (Array.isArray(val)) {
        rawGroups[cleanKey] = val.map(cleanGroupOption).filter(Boolean);
      } else if (typeof val === 'string') {
        rawGroups[cleanKey] = cleanGroupOption(val);
      }
    }
  }

  const legacyFormal = cleanGroupOption(s.kelas_formal);
  const legacyMadin = cleanGroupOption(s.kelas_madin);
  const legacyKelompok = cleanGroupOption(s.kelompok_belajar);

  if (rawGroups.kelas_formal === undefined) {
    rawGroups.kelas_formal = legacyFormal;
  }
  if (rawGroups.kelas_madin === undefined) {
    rawGroups.kelas_madin = legacyMadin;
  }
  if (rawGroups.kelompok_belajar === undefined) {
    rawGroups.kelompok_belajar = legacyKelompok;
  }

  const resolveSingleLegacy = (
    groupVal: string | string[] | undefined,
    fallback: string
  ): string => {
    if (typeof groupVal === 'string' && groupVal.trim()) return groupVal.trim();
    if (Array.isArray(groupVal) && groupVal.length > 0) return groupVal[0];
    return fallback || '-';
  };

  const hasExplicitStatus =
    typeof s.status === 'string' &&
    VALID_LIFECYCLE_STATUSES.has(s.status as StudentLifecycleStatus);
  const resolvedStatus: StudentLifecycleStatus = hasExplicitStatus
    ? (s.status as StudentLifecycleStatus)
    : s.status_aktif === false
    ? 'boyong'
    : 'aktif';
  const statusAktif = hasExplicitStatus
    ? resolvedStatus === 'aktif'
    : s.status_aktif !== false;

  const normalized: Student = {
    id: resolvedId,
    nis: resolvedNis,
    pin_wali: normalizePinWaliInternal(s.pin_wali, resolvedNis),
    nama: String(s.nama || '').trim(),
    kelas_formal: resolveSingleLegacy(rawGroups.kelas_formal, legacyFormal),
    kelas_madin: resolveSingleLegacy(rawGroups.kelas_madin, legacyMadin),
    kelompok_belajar: resolveSingleLegacy(
      rawGroups.kelompok_belajar,
      legacyKelompok
    ),
    groups: rawGroups,
    unit: s.unit === 'putri' ? 'putri' : 'putra',
    status_aktif: statusAktif,
    status: resolvedStatus,
  };

  if (typeof s.nis_lama === 'string' && s.nis_lama.trim()) {
    normalized.nis_lama = s.nis_lama.trim();
  }
  if (
    s.nomor_induk_program &&
    typeof s.nomor_induk_program === 'object' &&
    !Array.isArray(s.nomor_induk_program)
  ) {
    const cleanMap: Record<string, string> = {};
    for (const [progId, num] of Object.entries(s.nomor_induk_program)) {
      const trimmed = String(num ?? '').trim();
      if (progId.trim() && trimmed) cleanMap[progId.trim()] = trimmed;
    }
    if (Object.keys(cleanMap).length > 0) {
      normalized.nomor_induk_program = cleanMap;
    }
  }
  if (typeof s.tanggal_masuk === 'string' && s.tanggal_masuk.trim()) {
    normalized.tanggal_masuk = s.tanggal_masuk.trim();
  }
  if (typeof s.tanggal_nonaktif === 'string' && s.tanggal_nonaktif.trim()) {
    normalized.tanggal_nonaktif = s.tanggal_nonaktif.trim();
  }
  if (typeof s.alasan_nonaktif === 'string' && s.alasan_nonaktif.trim()) {
    normalized.alasan_nonaktif = s.alasan_nonaktif.trim();
  }
  if (
    s.riwayat_periode &&
    typeof s.riwayat_periode === 'object' &&
    !Array.isArray(s.riwayat_periode)
  ) {
    const cleanHistory: NonNullable<Student['riwayat_periode']> = {};
    for (const [periodId, entry] of Object.entries(s.riwayat_periode)) {
      if (!entry || typeof entry !== 'object') continue;
      const hasil = entry.hasil;
      if (
        hasil === 'naik' ||
        hasil === 'tinggal_kelas' ||
        hasil === 'lulus' ||
        hasil === 'lulus_program' ||
        hasil === 'lulus_arsip' ||
        hasil === 'boyong'
      ) {
        cleanHistory[periodId] = {
          grup: String(entry.grup || '').trim(),
          hasil,
        };
      }
    }
    if (Object.keys(cleanHistory).length > 0) {
      normalized.riwayat_periode = cleanHistory;
    }
  }

  return normalized;
}

/**
 * Reads a student's assigned group(s) for any categoryId, falling back safely
 * to the legacy top-level fields (`kelas_formal`, `kelas_madin`, `kelompok_belajar`).
 */
export function getStudentGroupValue(
  student: Student,
  categoryId: string
): string | string[] {
  const fromGroups = student.groups?.[categoryId];
  if (Array.isArray(fromGroups)) {
    return fromGroups.map(cleanGroupOption).filter(Boolean);
  }
  if (typeof fromGroups === 'string') {
    const cleaned = cleanGroupOption(fromGroups);
    if (cleaned) return cleaned;
  }

  if (
    categoryId === 'kelas_formal' ||
    categoryId === 'kelas_madin' ||
    categoryId === 'kelompok_belajar'
  ) {
    return cleanGroupOption(student[categoryId]);
  }
  return '';
}

/**
 * Infers an activity's program_id when not explicitly set:
 * - 'kelas_formal' -> 'formal'
 * - 'kelas_madin'  -> 'madin'
 * - otherwise      -> 'ponpes'
 */
export function inferActivityProgramId(activity: Partial<Activity>): string {
  if (typeof activity.program_id === 'string' && activity.program_id.trim()) {
    return activity.program_id.trim();
  }
  const target = (
    activity.target_category_id ||
    activity.tipe_target ||
    ''
  ).trim();
  if (target === 'kelas_formal') return 'formal';
  if (target === 'kelas_madin') return 'madin';
  return 'ponpes';
}

/**
 * Normalizes an Activity document while preserving all optional Phase 1 fields.
 */
export function normalizeActivity(a: Partial<Activity>, id?: string): Activity {
  const resolvedTarget = String(
    a.tipe_target || a.target_category_id || 'kelompok_belajar'
  ).trim();
  const rawJamMulai = String(a.jam_mulai ?? '').trim();
  const resolvedJamMulai =
    rawJamMulai || (a.mode === 'kbm' ? '' : '00:00');
  const normalized: Activity = {
    id: String(id || a.id || '').trim(),
    nama_kegiatan: String(a.nama_kegiatan || '').trim(),
    jam_mulai: resolvedJamMulai,
    tipe_target: resolvedTarget || 'kelompok_belajar',
    program_id: inferActivityProgramId(a),
    target_category_id:
      String(a.target_category_id || resolvedTarget || 'kelompok_belajar').trim(),
    aktif: a.aktif !== false,
  };

  if (a.mode && VALID_ACTIVITY_MODES.has(a.mode)) {
    normalized.mode = a.mode;
  }
  if (a.mode_jurnal && VALID_JOURNAL_POLICIES.has(a.mode_jurnal)) {
    normalized.mode_jurnal = a.mode_jurnal;
  }
  if (a.jurnal_fields && typeof a.jurnal_fields === 'object') {
    normalized.jurnal_fields = {
      referensi: Boolean(a.jurnal_fields.referensi),
      tindak_lanjut: Boolean(a.jurnal_fields.tindak_lanjut),
      catatan_internal: Boolean(a.jurnal_fields.catatan_internal),
    };
  }
  if (typeof a.wajib_foto === 'boolean') {
    normalized.wajib_foto = a.wajib_foto;
  }
  if (typeof a.guru_fleksibel === 'boolean') {
    normalized.guru_fleksibel = a.guru_fleksibel;
  }

  return normalized;
}

/**
 * Normalizes a Schedule item while preserving all optional Phase 1 fields
 * and setting safe defaults (`jp_weight ?? 1`, `aktif ?? true`).
 */
export function normalizeSchedule(
  sch: Partial<Schedule>,
  activitiesMap?: Map<string, Activity>,
  fallbackIndex = 0
): Schedule {
  const activityId = String(sch.activity_id || '').trim();
  const linkedActivity = activitiesMap?.get(activityId);

  const rawJpWeight =
    typeof sch.jp_weight === 'number' &&
    Number.isFinite(sch.jp_weight) &&
    sch.jp_weight > 0
      ? Math.round(sch.jp_weight)
      : 1;

  const resolvedProgramId =
    typeof sch.program_id === 'string' && sch.program_id.trim()
      ? sch.program_id.trim()
      : linkedActivity
      ? inferActivityProgramId(linkedActivity)
      : undefined;

  const resolvedTargetCategoryId =
    typeof sch.target_category_id === 'string' && sch.target_category_id.trim()
      ? sch.target_category_id.trim()
      : linkedActivity?.target_category_id || linkedActivity?.tipe_target;

  const normalized: Schedule = {
    id:
      typeof sch.id === 'string' && sch.id.trim()
        ? sch.id.trim()
        : `sch-${fallbackIndex + 1}`,
    activity_id: activityId,
    hari: String(sch.hari || 'Setiap Hari').trim() || 'Setiap Hari',
    target_grup: String(sch.target_grup || '').trim(),
    guru_utama_id: String(sch.guru_utama_id || '').trim(),
    unit: sch.unit === 'semua' ? 'semua' : sch.unit === 'putri' ? 'putri' : 'putra',
    jp_weight: rawJpWeight,
    aktif: sch.aktif !== false,
  };

  if (resolvedProgramId) {
    normalized.program_id = resolvedProgramId;
  }
  if (typeof sch.subject_id === 'string' && sch.subject_id.trim()) {
    normalized.subject_id = sch.subject_id.trim();
  }
  if (typeof sch.jam_mulai === 'string' && sch.jam_mulai.trim()) {
    normalized.jam_mulai = sch.jam_mulai.trim();
  }
  if (typeof sch.jam_selesai === 'string' && sch.jam_selesai.trim()) {
    normalized.jam_selesai = sch.jam_selesai.trim();
  }
  if (typeof sch.jam_ke_label === 'string' && sch.jam_ke_label.trim()) {
    normalized.jam_ke_label = sch.jam_ke_label.trim();
  }
  if (resolvedTargetCategoryId) {
    normalized.target_category_id = resolvedTargetCategoryId;
  }
  if (
    typeof sch.berlaku_mulai === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(sch.berlaku_mulai.trim())
  ) {
    normalized.berlaku_mulai = sch.berlaku_mulai.trim();
  }
  if (
    typeof sch.berlaku_sampai === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(sch.berlaku_sampai.trim())
  ) {
    normalized.berlaku_sampai = sch.berlaku_sampai.trim();
  }

  return normalized;
}
