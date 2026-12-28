import type {
  AbsenceCode,
  Activity,
  AttendanceLog,
  Schedule,
  ScheduleUnit,
  Student,
  UserProfile,
} from '../types';
import { getStudentsForSchedule } from './attendanceUtils';
import {
  getLocalDateTimeString,
  isScheduleActiveOnDate,
  UNIT_LABELS,
} from './dateUtils';
import { deriveDriveThumbnailUrl } from './photoUtils';

export interface AttendanceImportIssue {
  rowNumber: number;
  tanggal: string;
  kegiatan: string;
  targetGrup: string;
  reason: string;
}

export interface ParsedAttendanceImportRow {
  rowNumber: number;
  log: AttendanceLog;
  matchedBy: 'nis' | 'nama' | 'hadir_penuh';
}

export interface AttendanceCsvParseResult {
  totalDataRows: number;
  ignoredNonCompleted: number;
  duplicateRowsCollapsed: number;
  validRows: ParsedAttendanceImportRow[];
  issues: AttendanceImportIssue[];
  detectedHeaders: string[];
  missingRequiredHeaders: string[];
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizeNis(value: string): string {
  const cleaned = value.trim().replace(/\s+/g, '');
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) {
    return cleaned.replace(/^0+/, '') || '0';
  }
  return cleaned.toLowerCase();
}

function cleanOptionalCell(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '-' || trimmed === '—') return '';
  return trimmed;
}

function parseUnit(raw: string): ScheduleUnit | null {
  const norm = normalizeText(raw);
  if (!norm) return null;
  if (
    norm === 'semua' ||
    norm === 'gabungan' ||
    norm.includes('gabungan') ||
    (norm.includes('putra') && norm.includes('putri'))
  ) {
    return 'semua';
  }
  if (
    norm === 'putri' ||
    norm === 'unit putri' ||
    norm === 'pi' ||
    norm.includes('putri')
  ) {
    return 'putri';
  }
  if (
    norm === 'putra' ||
    norm === 'unit putra' ||
    norm === 'pa' ||
    norm.includes('putra')
  ) {
    return 'putra';
  }
  return null;
}

function normalizeDateString(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  let year = 0;
  let month = 0;
  let day = 0;

  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
  } else {
    // DD/MM/YYYY or DD-MM-YYYY
    m = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (!m) return null;
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  }

  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return null;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(
    day
  ).padStart(2, '0')}`;
}

function parseBadalFlag(raw: string): boolean {
  const norm = normalizeText(raw);
  return norm === 'ya' || norm === 'yes' || norm === 'true' || norm === '1' || norm === 'badal';
}

function parseAbsenceCode(raw: string): AbsenceCode | null {
  const norm = raw.trim().toUpperCase();
  if (norm === 'A' || norm === 'ALFA' || norm === 'ALPHA') return 'A';
  if (norm === 'I' || norm === 'IZIN') return 'I';
  if (norm === 'S' || norm === 'SAKIT') return 'S';
  return null;
}

/**
 * RFC-4180 CSV parser supporting quoted commas/newlines, escaped double quotes,
 * UTF-8 BOM, and auto-detected ',' vs ';' delimiter.
 */
function parseCsvMatrix(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  // Auto-detect delimiter from the first non-empty line outside quotes
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  let commaCount = 0;
  let semiCount = 0;
  let inQ = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commaCount++;
      else if (ch === ';') semiCount++;
    }
  }
  const delimiter = semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i++;
      }
      row.push(cell);
      if (row.some((c) => c.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((c) => c.trim().length > 0)) {
    rows.push(row);
  }

  return rows;
}

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Parses an Attendance History CSV file and matches every completed row against
 * local Master Data (activities, schedules, students, users) with ZERO Firestore reads.
 */
export function parseAttendanceHistoryCsv(params: {
  csvText: string;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  fallbackAdminUid: string;
  fallbackAdminNama: string;
}): AttendanceCsvParseResult {
  const {
    csvText,
    activities,
    schedules,
    students,
    users,
    fallbackAdminUid,
    fallbackAdminNama,
  } = params;

  const matrix = parseCsvMatrix(csvText);
  if (matrix.length === 0) {
    return {
      totalDataRows: 0,
      ignoredNonCompleted: 0,
      duplicateRowsCollapsed: 0,
      validRows: [],
      issues: [],
      detectedHeaders: [],
      missingRequiredHeaders: ['Tanggal', 'Kegiatan', 'Target Grup', 'Status Sesi'],
    };
  }

  const rawHeaders = matrix[0];
  const headerIndex = new Map<string, number>();
  rawHeaders.forEach((h, idx) => {
    const norm = normalizeHeader(h);
    if (norm && !headerIndex.has(norm)) {
      headerIndex.set(norm, idx);
    }
  });

  const findCol = (...aliases: string[]): number => {
    for (const alias of aliases) {
      const idx = headerIndex.get(normalizeHeader(alias));
      if (idx !== undefined) return idx;
    }
    return -1;
  };

  const colTanggal = findCol('Tanggal');
  const colKegiatan = findCol('Kegiatan', 'Nama Kegiatan');
  const colJamMulai = findCol('Jam Mulai');
  const colUnit = findCol('Unit');
  const colTargetGrup = findCol('Target Grup', 'Kelompok / Kelas', 'Kelompok');
  const colStatusSesi = findCol('Status Sesi', 'Status');
  const colGuruPengisi = findCol('Guru Pengisi');
  const colBadal = findCol('Badal');
  const colAlasanBadal = findCol('Alasan Badal', 'Alasan Ganti');
  const colRincianTidakHadir = findCol('Rincian Tidak Hadir');
  const colRincianNis = findCol('Rincian NIS Tidak Hadir', 'NIS Tidak Hadir');
  const colCatatan = findCol('Catatan');
  const colWaktuKirim = findCol('Waktu Kirim');
  const colTautanFoto = findCol('Tautan Foto', 'Foto URL');

  const missingRequiredHeaders: string[] = [];
  if (colTanggal < 0) missingRequiredHeaders.push('Tanggal');
  if (colKegiatan < 0) missingRequiredHeaders.push('Kegiatan');
  if (colTargetGrup < 0) missingRequiredHeaders.push('Target Grup');
  if (colStatusSesi < 0) missingRequiredHeaders.push('Status Sesi');

  if (missingRequiredHeaders.length > 0) {
    return {
      totalDataRows: Math.max(0, matrix.length - 1),
      ignoredNonCompleted: 0,
      duplicateRowsCollapsed: 0,
      validRows: [],
      issues: [
        {
          rowNumber: 1,
          tanggal: '-',
          kegiatan: '-',
          targetGrup: '-',
          reason: `Header wajib tidak ditemukan: ${missingRequiredHeaders.join(', ')}`,
        },
      ],
      detectedHeaders: rawHeaders.map((h) => h.trim()),
      missingRequiredHeaders,
    };
  }

  // Build fast O(1) lookup indexes from Master Data
  const activityByName = new Map<string, Activity>();
  for (const act of activities) {
    activityByName.set(normalizeText(act.nama_kegiatan), act);
  }

  const userByName = new Map<string, UserProfile>();
  const userByUid = new Map<string, UserProfile>();
  for (const u of users) {
    userByName.set(normalizeText(u.nama), u);
    userByUid.set(u.uid, u);
  }

  // Index students by unit for fallback matching when student moved groups
  const studentsByUnit: Record<ScheduleUnit, Student[]> = {
    putra: students.filter((s) => s.unit === 'putra'),
    putri: students.filter((s) => s.unit === 'putri'),
    semua: students,
  };

  const getCell = (row: string[], idx: number): string =>
    idx >= 0 && idx < row.length ? row[idx] : '';

  let ignoredNonCompleted = 0;
  let duplicateRowsCollapsed = 0;
  const validMap = new Map<string, ParsedAttendanceImportRow>();
  const issues: AttendanceImportIssue[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    const rowNumber = i + 1;

    const rawStatus = getCell(row, colStatusSesi).trim();
    if (normalizeText(rawStatus) !== 'selesai') {
      ignoredNonCompleted++;
      continue;
    }

    const rawTanggal = getCell(row, colTanggal).trim();
    const rawKegiatan = getCell(row, colKegiatan).trim();
    const rawTargetGrup = getCell(row, colTargetGrup).trim();
    const rawUnit = getCell(row, colUnit).trim();
    const rawJamMulai = getCell(row, colJamMulai).trim();

    const tanggal = normalizeDateString(rawTanggal);
    if (!tanggal) {
      issues.push({
        rowNumber,
        tanggal: rawTanggal || '-',
        kegiatan: rawKegiatan || '-',
        targetGrup: rawTargetGrup || '-',
        reason: `Format tanggal tidak valid ("${rawTanggal}"). Gunakan YYYY-MM-DD.`,
      });
      continue;
    }

    const activity = activityByName.get(normalizeText(rawKegiatan));
    if (!activity) {
      issues.push({
        rowNumber,
        tanggal,
        kegiatan: rawKegiatan || '-',
        targetGrup: rawTargetGrup || '-',
        reason: `Kegiatan "${rawKegiatan}" tidak ditemukan di Data Master.`,
      });
      continue;
    }

    const parsedUnit = parseUnit(rawUnit);
    const targetNorm = normalizeText(rawTargetGrup);

    // Match schedule by (activity_id, target_grup, optional unit) + active day of Tanggal
    const matchingGroupSchedules = schedules.filter((sch) => {
      if (sch.activity_id !== activity.id) return false;
      if (normalizeText(sch.target_grup) !== targetNorm) return false;
      if (parsedUnit && sch.unit !== parsedUnit) return false;
      return true;
    });

    const activeDayMatches = matchingGroupSchedules.filter((sch) =>
      isScheduleActiveOnDate(sch.hari, tanggal)
    );

    const schedule =
      activeDayMatches.length === 1
        ? activeDayMatches[0]
        : activeDayMatches.length > 1
        ? activeDayMatches[0]
        : null;

    if (!schedule) {
      const reason =
        matchingGroupSchedules.length > 0
          ? `Jadwal "${rawKegiatan} — ${rawTargetGrup}" tidak aktif pada hari untuk tanggal ${tanggal}.`
          : `Jadwal untuk kegiatan "${rawKegiatan}", grup "${rawTargetGrup}"${
              rawUnit ? ` (${rawUnit})` : ''
            } tidak ditemukan di Data Master.`;
      issues.push({
        rowNumber,
        tanggal,
        kegiatan: rawKegiatan,
        targetGrup: rawTargetGrup,
        reason,
      });
      continue;
    }

    const deterministicId = `${tanggal}_${schedule.id}`;
    if (!VALID_DOC_ID_REGEX.test(deterministicId)) {
      issues.push({
        rowNumber,
        tanggal,
        kegiatan: rawKegiatan,
        targetGrup: rawTargetGrup,
        reason: `ID dokumen "${deterministicId}" tidak memenuhi aturan karakter Firestore.`,
      });
      continue;
    }

    // Build student lookup maps: prioritize schedule roster, fallback to same-unit students
    const roster = getStudentsForSchedule(students, activity, schedule);
    const unitPool = studentsByUnit[schedule.unit];

    const rosterByNis = new Map<string, Student>();
    const rosterByName = new Map<string, Student>();
    for (const st of roster) {
      const nKey = normalizeNis(st.nis || '');
      if (nKey) rosterByNis.set(nKey, st);
      rosterByName.set(normalizeText(st.nama), st);
    }

    const unitByNis = new Map<string, Student>();
    const unitByName = new Map<string, Student>();
    for (const st of unitPool) {
      const nKey = normalizeNis(st.nis || '');
      if (nKey && !unitByNis.has(nKey)) unitByNis.set(nKey, st);
      const nameKey = normalizeText(st.nama);
      if (nameKey && !unitByName.has(nameKey)) unitByName.set(nameKey, st);
    }

    const rawNisList = cleanOptionalCell(getCell(row, colRincianNis));
    const rawNameList = cleanOptionalCell(getCell(row, colRincianTidakHadir));

    const tidakHadir: Record<string, AbsenceCode> = {};
    const unmatchedTokens: string[] = [];
    let matchedBy: 'nis' | 'nama' | 'hadir_penuh' = 'hadir_penuh';

    if (rawNisList) {
      // Priority 1: Rincian NIS Tidak Hadir (e.g. "003:A; 010:I")
      matchedBy = 'nis';
      const tokens = rawNisList
        .split(/[;|]/)
        .map((t) => t.trim())
        .filter(Boolean);

      for (const token of tokens) {
        const matchColon = token.match(/^([^:()]+?)\s*[:=-]\s*([a-zA-Z]+)$/);
        const matchParen = token.match(/^([^()]+?)\s*\(\s*([a-zA-Z]+)\s*\)$/);
        const m = matchColon || matchParen;
        if (!m) {
          unmatchedTokens.push(`Format NIS tidak valid: "${token}"`);
          continue;
        }
        const nisKey = normalizeNis(m[1]);
        const code = parseAbsenceCode(m[2]);
        if (!nisKey || !code) {
          unmatchedTokens.push(`Kode/NIS tidak valid: "${token}"`);
          continue;
        }
        const st = rosterByNis.get(nisKey) || unitByNis.get(nisKey);
        if (!st) {
          unmatchedTokens.push(`NIS "${m[1].trim()}" tidak ditemukan`);
          continue;
        }
        tidakHadir[st.id] = code;
      }
    } else if (rawNameList) {
      // Priority 2: Fallback Rincian Tidak Hadir (e.g. "Nama Santri (A); Nama Lain (I)")
      matchedBy = 'nama';
      const tokens = rawNameList
        .split(/[;|]/)
        .map((t) => t.trim())
        .filter(Boolean);

      for (const token of tokens) {
        const matchParen = token.match(/^(.+?)\s*\(\s*([a-zA-Z]+)\s*\)$/);
        const matchColon = token.match(/^(.+?)\s*:\s*([a-zA-Z]+)$/);
        const m = matchParen || matchColon;
        if (!m) {
          unmatchedTokens.push(`Format rincian tidak valid: "${token}"`);
          continue;
        }
        const nameKey = normalizeText(m[1]);
        const code = parseAbsenceCode(m[2]);
        if (!nameKey || !code) {
          unmatchedTokens.push(`Nama/kode tidak valid: "${token}"`);
          continue;
        }
        const st = rosterByName.get(nameKey) || unitByName.get(nameKey);
        if (!st) {
          unmatchedTokens.push(`Santri "${m[1].trim()}" tidak ditemukan`);
          continue;
        }
        tidakHadir[st.id] = code;
      }
    }

    if (unmatchedTokens.length > 0) {
      issues.push({
        rowNumber,
        tanggal,
        kegiatan: rawKegiatan,
        targetGrup: rawTargetGrup,
        reason: unmatchedTokens.join(' · '),
      });
      continue;
    }

    // Resolve guru_terjadwal_id, guru_pengisi_id, guru_pengisi_nama
    const isPengganti = parseBadalFlag(getCell(row, colBadal));
    const alasanGanti = cleanOptionalCell(getCell(row, colAlasanBadal)).slice(
      0,
      300
    );
    const rawPengisiNama = cleanOptionalCell(getCell(row, colGuruPengisi));
    const matchedPengisi = rawPengisiNama
      ? userByName.get(normalizeText(rawPengisiNama))
      : undefined;
    const scheduledTeacher = userByUid.get(schedule.guru_utama_id);

    const guruTerjadwalId =
      (schedule.guru_utama_id || fallbackAdminUid).slice(0, 128);
    const guruPengisiId = (
      matchedPengisi?.uid ||
      (!isPengganti ? guruTerjadwalId : fallbackAdminUid)
    ).slice(0, 128);
    const guruPengisiNama = (
      rawPengisiNama ||
      matchedPengisi?.nama ||
      scheduledTeacher?.nama ||
      fallbackAdminNama
    ).slice(0, 120);

    const catatan = cleanOptionalCell(getCell(row, colCatatan)).slice(0, 1000);
    const rawFotoUrl = cleanOptionalCell(getCell(row, colTautanFoto));
    const fotoUrl = rawFotoUrl.slice(0, 300000);
    const fotoThumb = fotoUrl
      ? deriveDriveThumbnailUrl(fotoUrl, '').slice(0, 100000)
      : '';

    const rawWaktuKirim = cleanOptionalCell(getCell(row, colWaktuKirim));
    const waktuKirim = (
      rawWaktuKirim ||
      `${tanggal} ${rawJamMulai || activity.jam_mulai || '00:00'}:00`
    ).slice(0, 32);

    const absentIds = Object.keys(tidakHadir);
    const log: AttendanceLog = {
      id: deterministicId,
      tanggal,
      activity_id: activity.id,
      schedule_id: schedule.id,
      target_grup: schedule.target_grup.slice(0, 120),
      unit: schedule.unit,
      guru_terjadwal_id: guruTerjadwalId,
      guru_pengisi_id: guruPengisiId,
      guru_pengisi_nama: guruPengisiNama,
      is_pengganti: isPengganti,
      alasan_ganti: isPengganti ? alasanGanti : '',
      tidak_hadir: tidakHadir,
      absent_ids: absentIds,
      catatan,
      foto_url: fotoUrl,
      foto_thumb: fotoThumb,
      waktu_kirim: waktuKirim,
    };

    if (validMap.has(deterministicId)) {
      duplicateRowsCollapsed++;
    }
    validMap.set(deterministicId, {
      rowNumber,
      log,
      matchedBy,
    });
  }

  return {
    totalDataRows: Math.max(0, matrix.length - 1),
    ignoredNonCompleted,
    duplicateRowsCollapsed,
    validRows: Array.from(validMap.values()),
    issues,
    detectedHeaders: rawHeaders.map((h) => h.trim()),
    missingRequiredHeaders: [],
  };
}

/**
 * Generates a downloadable UTF-8 CSV template for historical attendance import
 * pre-populated with a realistic example row from current Master Data.
 */
export function buildAttendanceImportTemplateCsv(params: {
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  today: string;
}): string {
  const { activities, schedules, students, users, today } = params;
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
    'Rincian NIS Tidak Hadir',
  ];

  const escapeCsv = (val: string | number): string => {
    const str = String(val ?? '');
    if (/[",\r\n;]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const sampleSchedule =
    schedules.find((s) => isScheduleActiveOnDate(s.hari, today)) || schedules[0];
  const sampleActivity = sampleSchedule
    ? activities.find((a) => a.id === sampleSchedule.activity_id)
    : activities[0];
  const sampleTeacher = sampleSchedule
    ? users.find((u) => u.uid === sampleSchedule.guru_utama_id)
    : undefined;
  const sampleRoster =
    sampleSchedule && sampleActivity
      ? getStudentsForSchedule(students, sampleActivity, sampleSchedule)
      : [];

  const firstStudent = sampleRoster[0] || students[0];
  const secondStudent = sampleRoster[1] || students[1];
  const totalSantri = sampleRoster.length || 20;

  const sampleRincianNama = [
    firstStudent ? `${firstStudent.nama} (A)` : 'Ahmad Fauzi (A)',
    secondStudent ? `${secondStudent.nama} (I)` : 'Budi Santoso (I)',
  ].join('; ');

  const sampleRincianNis = [
    firstStudent?.nis ? `${firstStudent.nis}:A` : '001:A',
    secondStudent?.nis ? `${secondStudent.nis}:I` : '002:I',
  ].join('; ');

  const sampleRow = [
    today,
    sampleActivity?.nama_kegiatan || 'Shalat Subuh Berjamaah',
    sampleActivity?.jam_mulai || '04:30',
    sampleSchedule ? UNIT_LABELS[sampleSchedule.unit] : 'Putra',
    sampleSchedule?.target_grup || 'Kelas 7A',
    'Selesai',
    sampleTeacher?.nama || 'Ust. Pengampu',
    sampleTeacher?.nama || 'Ust. Pengampu',
    'Tidak',
    '',
    totalSantri,
    Math.max(0, totalSantri - 2),
    1,
    0,
    1,
    sampleRincianNama,
    'Contoh catatan sesi',
    getLocalDateTimeString(),
    '',
    sampleRincianNis,
  ];

  return [header, sampleRow]
    .map((r) => r.map(escapeCsv).join(','))
    .join('\r\n');
}
