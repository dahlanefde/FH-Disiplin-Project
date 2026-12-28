import type {
  AbsenceCode,
  AttendanceStatus,
  DayOfWeek,
  ScheduleUnit,
} from '../types';

export const DAYS_OF_WEEK: DayOfWeek[] = [
  'Setiap Hari',
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
  'Ahad',
];

export const SPECIFIC_DAYS: DayOfWeek[] = [
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
  'Ahad',
];

const INDONESIAN_DAYS: DayOfWeek[] = [
  'Ahad',
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
];

const INDONESIAN_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export const TARGET_TYPE_LABELS: Record<string, string> = {
  kelompok_belajar: 'Kelompok Belajar',
  kelas_formal: 'Kelas Formal',
  kelas_madin: 'Kelas Madin',
  ALL_UNIT: 'Semua Santri di Unit',
};

export function getTargetTypeLabel(
  targetKey: string,
  categories?: Array<{ id: string; nama: string }>
): string {
  if (targetKey === 'ALL_UNIT') return TARGET_TYPE_LABELS.ALL_UNIT;
  if (categories && categories.length > 0) {
    const matched = categories.find((c) => c.id === targetKey);
    if (matched?.nama) return matched.nama;
  }
  return TARGET_TYPE_LABELS[targetKey] || targetKey;
}

export const UNIT_LABELS: Record<ScheduleUnit, string> = {
  putra: 'Putra',
  putri: 'Putri',
  semua: 'Gabungan',
};

export const SCHEDULE_UNIT_LABELS: Record<ScheduleUnit, string> = {
  putra: 'Putra',
  putri: 'Putri',
  semua: 'Putra & Putri (Gabungan)',
};

export const ABSENCE_LABELS: Record<AttendanceStatus, string> = {
  H: 'Hadir',
  I: 'Izin',
  S: 'Sakit',
  A: 'Alfa',
};

export const ABSENCE_CODES: AbsenceCode[] = ['I', 'S', 'A'];

/**
 * Returns local device date string YYYY-MM-DD (WIB/local timezone).
 * NEVER uses toISOString() (UTC) to avoid date shifting during Tahajjud/Shubuh (00:00-06:59).
 */
export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getYesterdayDateString(baseDateStr?: string): string {
  const date = baseDateStr ? parseLocalDate(baseDateStr) : new Date();
  date.setDate(date.getDate() - 1);
  return getLocalDateString(date);
}

export function shiftDateString(baseDateStr: string, deltaDays: number): string {
  const date = parseLocalDate(baseDateStr);
  date.setDate(date.getDate() + deltaDays);
  return getLocalDateString(date);
}

export function shiftMonthString(baseMonthStr: string, deltaMonths: number): string {
  const [y, m] = baseMonthStr.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return getLocalMonthFolder();
  const date = new Date(y, m - 1 + deltaMonths, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Returns the 7 YYYY-MM-DD strings from Senin (Monday) to Ahad (Sunday)
 * for the week containing `baseDateStr`.
 */
export function getWeekDatesMondayToSunday(baseDateStr: string): string[] {
  const date = parseLocalDate(baseDateStr);
  const day = date.getDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + diffToMonday);
  const result: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    result.push(getLocalDateString(d));
  }
  return result;
}

export function getLocalTimeString(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function getLocalDateTimeString(date: Date = new Date()): string {
  return `${getLocalDateString(date)} ${getLocalTimeString(date)}`;
}

export function getLocalMonthFolder(dateStr?: string): string {
  const d = dateStr || getLocalDateString();
  return d.slice(0, 7);
}

/**
 * Parses YYYY-MM-DD in local time (no UTC offset shift).
 */
export function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

export function getIndonesianDayName(dateStr: string): DayOfWeek {
  const date = parseLocalDate(dateStr);
  return INDONESIAN_DAYS[date.getDay()];
}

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

export function formatIndonesianDate(dateStr: string): string {
  const date = parseLocalDate(dateStr);
  const dayName = INDONESIAN_DAYS[date.getDay()];
  const dayNum = date.getDate();
  const monthName = INDONESIAN_MONTHS[date.getMonth()];
  const year = date.getFullYear();
  return `${dayName}, ${dayNum} ${monthName} ${year}`;
}

export function formatIndonesianDateOnly(dateStr: string): string {
  const date = parseLocalDate(dateStr);
  const dayNum = date.getDate();
  const monthName = INDONESIAN_MONTHS[date.getMonth()];
  const year = date.getFullYear();
  return `${dayNum} ${monthName} ${year}`;
}

export function formatShortIndonesianDate(dateStr: string): string {
  const date = parseLocalDate(dateStr);
  const dayNum = date.getDate();
  const monthName = INDONESIAN_MONTHS_SHORT[date.getMonth()];
  const year = date.getFullYear();
  return `${dayNum} ${monthName} ${year}`;
}

export function formatIndonesianMonth(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return monthKey;
  return `${INDONESIAN_MONTHS[m - 1]} ${y}`;
}

export function getMonthEndDate(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return `${monthKey}-31`;
  const lastDay = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

/**
 * Returns sorted list of YYYY-MM keys spanned between startDate and endDate inclusive.
 */
export function enumerateMonthKeys(
  startDate: string,
  endDate: string
): string[] {
  if (!startDate || !endDate || startDate > endDate) return [];
  const start = parseLocalDate(startDate);
  const end = parseLocalDate(endDate);
  const keys: string[] = [];
  let y = start.getFullYear();
  let m = start.getMonth() + 1;
  const endY = end.getFullYear();
  const endM = end.getMonth() + 1;

  while (y < endY || (y === endY && m <= endM)) {
    keys.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (keys.length >= 24) break;
  }
  return keys;
}

export function parseScheduleDays(scheduleDay: string): DayOfWeek[] {
  const raw = (scheduleDay || '').trim();
  if (!raw || raw.toLowerCase() === 'setiap hari') {
    return ['Setiap Hari'];
  }
  const tokens = raw
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const valid = SPECIFIC_DAYS.filter((d) =>
    tokens.includes(d.toLowerCase())
  );
  if (valid.length === 0 || valid.length === SPECIFIC_DAYS.length) {
    return ['Setiap Hari'];
  }
  return valid;
}

export function formatScheduleDays(days: DayOfWeek[]): string {
  if (days.length === 0 || days.includes('Setiap Hari')) {
    return 'Setiap Hari';
  }
  const ordered = SPECIFIC_DAYS.filter((d) => days.includes(d));
  if (ordered.length === 0 || ordered.length === SPECIFIC_DAYS.length) {
    return 'Setiap Hari';
  }
  return ordered.join(', ');
}

export function isScheduleActiveOnDate(scheduleDay: string, dateStr: string): boolean {
  const parsed = parseScheduleDays(scheduleDay);
  if (parsed.includes('Setiap Hari')) return true;
  return parsed.includes(getIndonesianDayName(dateStr));
}
