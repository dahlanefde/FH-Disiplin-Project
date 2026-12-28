import type {
  AcademicPeriod,
  Activity,
  GroupCategory,
  MonthlyJournalDoc,
  MonthlyRecapDoc,
  PeriodSummaryDoc,
  Program,
  PromotionOutcome,
  Schedule,
  ScheduleOverride,
  ScoreSettings,
  SelfContainedArchiveFile,
  Student,
  Subject,
  UserProfile,
} from '../types';
import { getLocalDateTimeString } from './dateUtils';

const UTF8_BOM = '\uFEFF';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/[",\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Bungkus kode teks seperti NIS agar nol di depan tidak terpotong oleh Excel,
 * tetap aman dibaca oleh Excel maupun parser CSV standar.
 */
function formatCsvTextCode(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return escapeCsvCell(raw);
}

function formatSafeNumber(value: unknown, decimals = 1): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  if (Number.isInteger(num)) return String(num);
  return num.toFixed(decimals);
}

function formatPromotionOutcomeLabel(outcome: PromotionOutcome | string): string {
  switch (outcome) {
    case 'naik':
      return 'Naik Kelas';
    case 'tinggal_kelas':
      return 'Tinggal Kelas';
    case 'lulus_program':
      return 'Lulus Program';
    case 'lulus_arsip':
      return 'Lulus & Diarsipkan';
    case 'boyong':
      return 'Boyong / Pindah';
    case 'lulus':
      return 'Lulus';
    default:
      return String(outcome || '-');
  }
}

export function formatArchiveFileSlug(label: string, fallback = 'arsip'): string {
  const cleaned = String(label || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  return cleaned || fallback;
}

export interface BuildSelfContainedArchiveParams {
  period: AcademicPeriod;
  program: Program;
  scoreSettings: ScoreSettings;
  groupCategories: GroupCategory[];
  activities: Activity[];
  subjects: Subject[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  overrides: ScheduleOverride[];
  monthlyRecaps: Record<string, MonthlyRecapDoc>;
  monthlyJournals: Record<string, MonthlyJournalDoc>;
  summary: PeriodSummaryDoc;
  archivedStudents?: Student[];
  exportedAt?: string;
}

/**
 * Menyusun kapsul arsip JSON mandiri (self-contained) untuk 1 periode tahun ajaran + 1 program.
 * File hasil arsip dapat dibuka ulang secara offline kapan saja di masa depan tanpa
 * bergantung pada perubahan struktur master Firestore.
 *
 * Keamanan: hanya menyalin { uid, nama, role, unit } untuk data user — email & kredensial
 * tidak pernah ikut diekspor ke dalam file arsip.
 */
export function buildSelfContainedArchive(
  params: BuildSelfContainedArchiveParams
): SelfContainedArchiveFile {
  const {
    period,
    program,
    scoreSettings,
    groupCategories,
    activities,
    subjects,
    schedules,
    students,
    users,
    overrides,
    monthlyRecaps,
    monthlyJournals,
    summary,
    archivedStudents = [],
    exportedAt,
  } = params;

  const startDate = String(period.tanggal_mulai || '').trim();
  const endDate = String(period.tanggal_selesai || '').trim();

  const filteredOverrides = overrides
    .filter((ov) => {
      if (!ov || !ov.tanggal) return false;
      if (startDate && ov.tanggal < startDate) return false;
      if (endDate && ov.tanggal > endDate) return false;
      return true;
    })
    .map((ov) => ({ ...ov }))
    .sort((a, b) => a.tanggal.localeCompare(b.tanggal));

  const safeUsers: Array<Pick<UserProfile, 'uid' | 'nama' | 'role' | 'unit'>> =
    users.map((u) => ({
      uid: u.uid,
      nama: u.nama,
      role: u.role,
      unit: u.unit,
    }));

  const clonedRecaps: Record<string, MonthlyRecapDoc> = {};
  for (const [key, recap] of Object.entries(monthlyRecaps || {})) {
    if (!recap) continue;
    clonedRecaps[key] = {
      ...recap,
      logs: { ...(recap.logs || {}) },
    };
  }

  const clonedJournals: Record<string, MonthlyJournalDoc> = {};
  for (const [key, journal] of Object.entries(monthlyJournals || {})) {
    if (!journal) continue;
    clonedJournals[key] = {
      ...journal,
      entries: { ...(journal.entries || {}) },
    };
  }

  return {
    archive_schema_version: 1,
    exported_at: exportedAt || getLocalDateTimeString(),
    period: { ...period },
    program: { ...program },
    score_settings: { ...scoreSettings },
    snapshot_master: {
      group_categories: groupCategories.map((c) => ({
        ...c,
        opsi: Array.isArray(c.opsi) ? [...c.opsi] : [],
      })),
      activities: activities.map((a) => ({
        ...a,
        ...(a.jurnal_fields ? { jurnal_fields: { ...a.jurnal_fields } } : {}),
      })),
      subjects: subjects.map((s) => ({ ...s })),
      schedules: schedules.map((s) => ({ ...s })),
      students: students.map((s) => ({
        ...s,
        ...(s.groups ? { groups: { ...s.groups } } : {}),
        ...(s.nomor_induk_program
          ? { nomor_induk_program: { ...s.nomor_induk_program } }
          : {}),
        ...(s.riwayat_periode
          ? { riwayat_periode: { ...s.riwayat_periode } }
          : {}),
      })),
      users: safeUsers,
    },
    overrides: filteredOverrides,
    monthly_recaps: clonedRecaps,
    monthly_journals: clonedJournals,
    summary: {
      ...summary,
      students: { ...(summary.students || {}) },
    },
    archived_students: archivedStudents.map((s) => ({
      ...s,
      ...(s.groups ? { groups: { ...s.groups } } : {}),
      ...(s.nomor_induk_program
        ? { nomor_induk_program: { ...s.nomor_induk_program } }
        : {}),
      ...(s.riwayat_periode
        ? { riwayat_periode: { ...s.riwayat_periode } }
        : {}),
    })),
  };
}

/**
 * Menghasilkan file CSV siap-Excel (UTF-8 BOM) untuk rekap kedisiplinan santri pada 1 periode.
 */
export function generatePeriodRecapCsv(summary: PeriodSummaryDoc): string {
  const headers = [
    'NIS',
    'Nama',
    'Unit',
    'Grup/Kelas',
    'Hasil',
    'Total Beban',
    'Satuan',
    'Hadir',
    'Sakit',
    'Izin',
    'Alfa',
    'Skor Akhir',
  ];

  const rows = Object.values(summary.students || {}).sort((a, b) => {
    const unitCmp = String(a.unit || '').localeCompare(String(b.unit || ''));
    if (unitCmp !== 0) return unitCmp;
    const grupCmp = String(a.grup_saat_itu || '').localeCompare(
      String(b.grup_saat_itu || ''),
      'id',
      { numeric: true }
    );
    if (grupCmp !== 0) return grupCmp;
    return String(a.nama || '').localeCompare(String(b.nama || ''), 'id');
  });

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const item of rows) {
    const skorCell =
      item.skor_akhir === null ||
      item.skor_akhir === undefined ||
      !Number.isFinite(Number(item.skor_akhir))
        ? '-'
        : formatSafeNumber(item.skor_akhir, 1);

    lines.push(
      [
        formatCsvTextCode(item.nis_saat_itu),
        escapeCsvCell(item.nama),
        escapeCsvCell(item.unit === 'putri' ? 'Putri' : 'Putra'),
        escapeCsvCell(item.grup_saat_itu || '-'),
        escapeCsvCell(formatPromotionOutcomeLabel(item.hasil_kenaikan)),
        escapeCsvCell(formatSafeNumber(item.total_beban, 1)),
        escapeCsvCell(item.satuan || 'Kegiatan'),
        escapeCsvCell(formatSafeNumber(item.hadir, 1)),
        escapeCsvCell(formatSafeNumber(item.sakit, 1)),
        escapeCsvCell(formatSafeNumber(item.izin, 1)),
        escapeCsvCell(formatSafeNumber(item.alfa, 1)),
        escapeCsvCell(skorCell),
      ].join(',')
    );
  }

  return UTF8_BOM + lines.join('\r\n');
}

/**
 * Menghasilkan file CSV siap-Excel (UTF-8 BOM) untuk seluruh jurnal mengajar & catatan internal periode.
 */
export function generatePeriodJournalsCsv(
  journals: Record<string, MonthlyJournalDoc>,
  snapshotMaster: SelfContainedArchiveFile['snapshot_master'],
  programLabel?: string
): string {
  const headers = [
    'Tanggal',
    'Program',
    'Unit',
    'Kelas/Grup',
    'Mapel',
    'Guru Pengisi',
    'Badal',
    'Bobot JP',
    'Materi',
    'Referensi',
    'Tindak Lanjut',
    'Catatan Internal',
  ];

  const subjectMap = new Map(
    (snapshotMaster.subjects || []).map((s) => [s.id, s.nama_mapel])
  );
  const activityMap = new Map(
    (snapshotMaster.activities || []).map((a) => [a.id, a.nama_kegiatan])
  );
  const scheduleMap = new Map(
    (snapshotMaster.schedules || []).map((s) => [s.id, s])
  );
  const userMap = new Map(
    (snapshotMaster.users || []).map((u) => [u.uid, u.nama])
  );

  interface FlatJournalRow {
    tanggal: string;
    program: string;
    unit: string;
    grup: string;
    mapel: string;
    guru: string;
    badal: string;
    jp: string;
    materi: string;
    referensi: string;
    tindakLanjut: string;
    catatanInternal: string;
    sortKey: string;
  }

  const flatRows: FlatJournalRow[] = [];

  for (const docItem of Object.values(journals || {})) {
    if (!docItem || !docItem.entries) continue;
    for (const [entryId, entry] of Object.entries(docItem.entries)) {
      if (!entry) continue;
      const sch = scheduleMap.get(entry.s);
      const resolvedUnit = docItem.unit || sch?.unit || '';
      const resolvedMapel =
        (entry.sub ? subjectMap.get(entry.sub) : undefined) ||
        (sch?.subject_id ? subjectMap.get(sch.subject_id) : undefined) ||
        activityMap.get(entry.a) ||
        entry.sub ||
        '-';
      const resolvedGuru =
        entry.gn || userMap.get(entry.g) || entry.g || '-';

      flatRows.push({
        tanggal: entry.t || '',
        program: programLabel || docItem.program_id || '-',
        unit:
          resolvedUnit === 'semua'
            ? 'Gabungan (Putra & Putri)'
            : resolvedUnit === 'putri'
              ? 'Putri'
              : resolvedUnit === 'putra'
                ? 'Putra'
                : '-',
        grup: entry.grup || sch?.target_grup || '-',
        mapel: resolvedMapel,
        guru: resolvedGuru,
        badal: entry.badal ? 'Ya' : 'Tidak',
        jp: formatSafeNumber(entry.w ?? sch?.jp_weight ?? 1, 1),
        materi: entry.materi || '',
        referensi: entry.ref || '',
        tindakLanjut: entry.tl || '',
        catatanInternal: entry.internal || '',
        sortKey: `${entry.t || ''}_${entry.s || entryId}`,
      });
    }
  }

  flatRows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const row of flatRows) {
    lines.push(
      [
        escapeCsvCell(row.tanggal),
        escapeCsvCell(row.program),
        escapeCsvCell(row.unit),
        escapeCsvCell(row.grup),
        escapeCsvCell(row.mapel),
        escapeCsvCell(row.guru),
        escapeCsvCell(row.badal),
        escapeCsvCell(row.jp),
        escapeCsvCell(row.materi),
        escapeCsvCell(row.referensi),
        escapeCsvCell(row.tindakLanjut),
        escapeCsvCell(row.catatanInternal),
      ].join(',')
    );
  }

  return UTF8_BOM + lines.join('\r\n');
}

function formatStudentHistoryCell(
  student: Student,
  periodName?: string
): string {
  const entries = Object.entries(student.riwayat_periode || {});
  if (entries.length > 0) {
    return entries
      .map(
        ([periodId, info]) =>
          `${periodId}: ${info.grup || '-'} (${formatPromotionOutcomeLabel(info.hasil)})`
      )
      .join('; ');
  }

  const fallbackParts: string[] = [];
  if (student.kelas_formal && student.kelas_formal !== '-') {
    fallbackParts.push(`Formal: ${student.kelas_formal}`);
  }
  if (student.kelas_madin && student.kelas_madin !== '-') {
    fallbackParts.push(`Madin: ${student.kelas_madin}`);
  }
  if (student.kelompok_belajar && student.kelompok_belajar !== '-') {
    fallbackParts.push(`Kelompok: ${student.kelompok_belajar}`);
  }
  if (fallbackParts.length === 0) return periodName ? `${periodName}: -` : '-';
  return periodName
    ? `${periodName}: ${fallbackParts.join(' / ')}`
    : fallbackParts.join(' / ');
}

/**
 * Menghasilkan file CSV siap-Excel (UTF-8 BOM) untuk daftar santri lulus / boyong yang diarsipkan.
 */
export function generateArchivedStudentsCsv(
  students: Student[],
  periodName?: string
): string {
  const headers = [
    'ID',
    'NIS',
    'NIS Lama',
    'Nama',
    'Unit',
    'Status',
    'Tanggal Keluar',
    'Alasan',
    'Riwayat Kelas',
  ];

  const sorted = [...(students || [])].sort((a, b) => {
    const unitCmp = String(a.unit || '').localeCompare(String(b.unit || ''));
    if (unitCmp !== 0) return unitCmp;
    return String(a.nama || '').localeCompare(String(b.nama || ''), 'id');
  });

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const s of sorted) {
    const statusLabel =
      s.status === 'boyong'
        ? 'Boyong'
        : s.status === 'lulus'
          ? 'Lulus'
          : s.status === 'cuti'
            ? 'Cuti'
            : s.status_aktif === false
              ? 'Nonaktif'
              : 'Aktif';

    lines.push(
      [
        formatCsvTextCode(s.id),
        formatCsvTextCode(s.nis),
        formatCsvTextCode(s.nis_lama || ''),
        escapeCsvCell(s.nama),
        escapeCsvCell(s.unit === 'putri' ? 'Putri' : 'Putra'),
        escapeCsvCell(statusLabel),
        escapeCsvCell(s.tanggal_nonaktif || ''),
        escapeCsvCell(s.alasan_nonaktif || ''),
        escapeCsvCell(formatStudentHistoryCell(s, periodName)),
      ].join(',')
    );
  }

  return UTF8_BOM + lines.join('\r\n');
}

export type ParseArchiveJsonResult =
  | { ok: true; data: SelfContainedArchiveFile }
  | { ok: false; error: string };

/**
 * Memvalidasi dan mem-parsing file JSON arsip mandiri FH Disiplin (schema v1).
 */
export function validateAndParseArchiveJson(
  rawText: string
): ParseArchiveJsonResult {
  const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, error: 'File arsip kosong.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Format JSON tidak valid atau file rusak.',
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      error: 'Struktur file arsip tidak dikenali (harus berupa objek JSON).',
    };
  }

  if (parsed.archive_schema_version !== 1) {
    return {
      ok: false,
      error: `Versi skema arsip tidak didukung (${String(parsed.archive_schema_version ?? 'kosong')}). Versi yang didukung: 1.`,
    };
  }

  if (
    !isPlainObject(parsed.period) ||
    typeof parsed.period.id !== 'string' ||
    typeof parsed.period.nama !== 'string' ||
    typeof parsed.period.program_id !== 'string'
  ) {
    return {
      ok: false,
      error: 'Metadata periode tahun ajaran (period) tidak lengkap.',
    };
  }

  if (
    !isPlainObject(parsed.program) ||
    typeof parsed.program.id !== 'string' ||
    typeof parsed.program.nama !== 'string'
  ) {
    return {
      ok: false,
      error: 'Metadata program lembaga (program) tidak lengkap.',
    };
  }

  if (
    !isPlainObject(parsed.score_settings) ||
    typeof parsed.score_settings.penalti_sakit !== 'number' ||
    typeof parsed.score_settings.penalti_izin !== 'number' ||
    typeof parsed.score_settings.penalti_alfa !== 'number'
  ) {
    return {
      ok: false,
      error: 'Konfigurasi aturan skor (score_settings) tidak valid.',
    };
  }

  if (!isPlainObject(parsed.snapshot_master)) {
    return {
      ok: false,
      error: 'Snapshot data master (snapshot_master) tidak ditemukan.',
    };
  }

  const sm = parsed.snapshot_master;
  if (
    !Array.isArray(sm.group_categories) ||
    !Array.isArray(sm.activities) ||
    !Array.isArray(sm.subjects) ||
    !Array.isArray(sm.schedules) ||
    !Array.isArray(sm.students) ||
    !Array.isArray(sm.users)
  ) {
    return {
      ok: false,
      error:
        'Struktur snapshot_master tidak lengkap (memerlukan group_categories, activities, subjects, schedules, students, users).',
    };
  }

  if (!Array.isArray(parsed.overrides)) {
    return {
      ok: false,
      error: 'Daftar hari libur (overrides) tidak valid.',
    };
  }

  if (!isPlainObject(parsed.monthly_recaps)) {
    return {
      ok: false,
      error: 'Data rekap bulanan (monthly_recaps) tidak valid.',
    };
  }

  if (!isPlainObject(parsed.monthly_journals)) {
    return {
      ok: false,
      error: 'Data jurnal bulanan (monthly_journals) tidak valid.',
    };
  }

  if (
    !isPlainObject(parsed.summary) ||
    typeof parsed.summary.period_id !== 'string' ||
    typeof parsed.summary.program_id !== 'string' ||
    !isPlainObject(parsed.summary.students)
  ) {
    return {
      ok: false,
      error: 'Ringkasan tutup buku periode (summary) tidak lengkap.',
    };
  }

  if (!Array.isArray(parsed.archived_students)) {
    return {
      ok: false,
      error: 'Daftar santri arsip (archived_students) tidak valid.',
    };
  }

  return {
    ok: true,
    data: parsed as unknown as SelfContainedArchiveFile,
  };
}
