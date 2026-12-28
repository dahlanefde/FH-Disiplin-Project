export type UserRole = 'admin' | 'guru' | 'wali_santri';
export type UnitType = 'putra' | 'putri';
export type ScheduleUnit = UnitType | 'semua';
export type UnitFilter = 'semua' | UnitType;
export type TargetType = 'kelompok_belajar' | 'kelas_formal' | 'kelas_madin';
export type DayOfWeek =
  | 'Setiap Hari'
  | 'Senin'
  | 'Selasa'
  | 'Rabu'
  | 'Kamis'
  | 'Jumat'
  | 'Sabtu'
  | 'Ahad';

export type AbsenceCode = 'I' | 'S' | 'A';
export type AbsenceValue = AbsenceCode | `${AbsenceCode}:${number}`;
export type AttendanceStatus = 'H' | AbsenceCode;

export type CountingMode = 'per_kegiatan' | 'per_jp';
export type ActivityMode = 'kbm' | 'non_kbm';
export type JournalPolicy = 'off' | 'opsional' | 'wajib';
export type StudentLifecycleStatus = 'aktif' | 'lulus' | 'boyong' | 'cuti';
export type PromotionOutcome =
  | 'naik'
  | 'tinggal_kelas'
  | 'lulus_program'
  | 'lulus_arsip'
  | 'boyong';

export interface Program {
  id: string;
  nama: string;
  counting_mode: CountingMode;
  satuan_label: string;
  bobot_skor: number;
  label_referensi?: string;
  label_tindak_lanjut?: string;
  tampil_jurnal_wali?: boolean;
  aktif: boolean;
}

export interface GroupCategory {
  id: string;
  nama: string;
  mode_pilih: 'single' | 'multi';
  opsi: string[];
  jumlah_lapis?: 1 | 2;
  sub_opsi?: string[];
  urutan: number;
  aktif: boolean;
}

export interface Subject {
  id: string;
  program_id: string;
  nama_mapel: string;
  kode?: string;
  aktif: boolean;
}

export interface AcademicPeriod {
  id: string;
  program_id: string;
  nama: string;
  sistem_kalender: 'masehi' | 'hijriah';
  tanggal_mulai: string;
  tanggal_selesai: string;
  is_active: boolean;
}

export interface DisciplinePillar {
  id: string;
  nama: string;
  bobot: number;
  batas_alfa_kritis?: number;
  urutan: number;
  aktif: boolean;
}

export interface ScoreSettings {
  penalti_sakit: number;
  penalti_izin: number;
  penalti_alfa: number;
  pillars?: DisciplinePillar[];
  activity_pillar_map?: Record<string, string>;
  activity_default_weight?: Record<string, number>;
  activity_teacher_label?: Record<string, string>;
  pillar_warning_threshold?: number;
}

export interface MasterConfigBundle {
  programs: Program[];
  group_categories: GroupCategory[];
  subjects: Subject[];
  academic_periods: AcademicPeriod[];
  score_settings: ScoreSettings;
  updated_at?: string;
}

export interface UserProfile {
  uid: string;
  nama: string;
  email: string;
  role: UserRole;
  unit: UnitType;
  units?: UnitType[];
  program_ids?: string[];
  status_aktif: boolean;
  child_nis?: string;
  child_student_ids?: string[];
}

export interface Student {
  id: string;
  nis: string;
  pin_wali?: string;
  nama: string;
  kelas_formal: string;
  kelas_madin: string;
  kelompok_belajar: string;
  groups?: Record<string, string | string[]>;
  unit: UnitType;
  status_aktif: boolean;
  status?: StudentLifecycleStatus;
  nis_lama?: string;
  nomor_induk_program?: Record<string, string>;
  tanggal_masuk?: string;
  tanggal_nonaktif?: string;
  alasan_nonaktif?: string;
  riwayat_periode?: Record<
    string,
    { grup: string; hasil: PromotionOutcome | 'lulus' }
  >;
}

export interface Activity {
  id: string;
  nama_kegiatan: string;
  jam_mulai: string; // HH:mm
  tipe_target: string;
  program_id?: string;
  mode?: ActivityMode;
  target_category_id?: string;
  mode_jurnal?: JournalPolicy;
  jurnal_fields?: {
    referensi: boolean;
    tindak_lanjut: boolean;
    catatan_internal: boolean;
  };
  wajib_foto?: boolean;
  guru_fleksibel?: boolean;
  aktif?: boolean;
}

export interface Schedule {
  id: string;
  activity_id: string;
  hari: DayOfWeek | string; // 'Setiap Hari', single DayOfWeek, or comma-separated days (e.g. 'Senin, Kamis')
  target_grup: string;
  guru_utama_id: string;
  unit: ScheduleUnit;
  program_id?: string;
  subject_id?: string;
  jam_mulai?: string;
  jam_selesai?: string;
  jam_ke_label?: string;
  jp_weight?: number;
  target_category_id?: string;
  aktif?: boolean;
  /** YYYY-MM-DD — jadwal mulai dihitung sejak tanggal ini */
  berlaku_mulai?: string;
  /** YYYY-MM-DD — jadwal berhenti dihitung setelah tanggal ini */
  berlaku_sampai?: string;
}

export interface ScheduleOverride {
  id: string;
  tanggal: string; // YYYY-MM-DD (local WIB)
  activity_id: 'ALL' | string;
  alasan: string;
  program_id?: 'ALL' | string;
  unit?: 'ALL' | UnitType;
}

export interface AttendanceLog {
  id: string; // deterministic: YYYY-MM-DD_scheduleId
  tanggal: string; // YYYY-MM-DD (local WIB)
  activity_id: string;
  schedule_id: string;
  target_grup: string;
  unit?: ScheduleUnit;
  program_id?: string;
  subject_id?: string;
  jp_weight?: number;
  target_category_id?: string;
  guru_terjadwal_id: string;
  guru_pengisi_id: string;
  guru_pengisi_nama?: string;
  is_pengganti: boolean;
  alasan_ganti: string;
  tidak_hadir: Record<string, AbsenceValue>;
  absent_ids: string[];
  catatan?: string;
  jurnal_materi?: string;
  jurnal_referensi?: string;
  jurnal_tindak_lanjut?: string;
  foto_url: string;
  foto_thumb: string;
  waktu_kirim: string;
  /** UI-only marker when saved locally in offline outbox (never written to Firestore) */
  pending_sync?: boolean;
}

export interface PendingPhotoUpload {
  imageDataUrl: string;
  thumbDataUrl: string;
  fileName: string;
  monthFolder: string;
}

export type PendingAttendanceStatus =
  | 'pending'
  | 'syncing'
  | 'conflict'
  | 'failed';

export interface PendingAttendanceConflict {
  existingPengisiId: string;
  existingPengisiNama: string;
  existingWaktuKirim: string;
}

export interface PendingAttendanceItem {
  id: string; // deterministic: YYYY-MM-DD_scheduleId
  activityName: string;
  payload: Omit<AttendanceLog, 'id' | 'absent_ids' | 'pending_sync'>;
  pendingPhoto?: PendingPhotoUpload;
  /** Monotonic timestamp revision to prevent stale uploads from deleting newer edits */
  revision?: number;
  /** Optimization hint preserved across queued edits */
  hadPreviousAbsences?: boolean;
  /** Optimization hint: true if the edited log previously had a journal entry */
  hadPreviousJournal?: boolean;
  /** Private staff-only internal journal note (NEVER written to attendance_logs) */
  journalInternalNote?: string;
  /** Active participant count snapshot for monthly recap metadata */
  participantCount?: number;
  /** True when the scheduled teacher explicitly took over an existing log from another filler */
  forceOverwrite?: boolean;
  status: PendingAttendanceStatus;
  queuedAt: string;
  attempts: number;
  /** Whether automatic backoff retry should run on failure (true for network/timeout errors) */
  retryable?: boolean;
  /** Epoch ms timestamp when next automatic background retry is eligible */
  nextRetryAt?: number;
  lastError?: string;
  conflictInfo?: PendingAttendanceConflict;
}

export interface AttendanceSubmitInput {
  payload: Omit<AttendanceLog, 'id' | 'absent_ids' | 'pending_sync'>;
  activityName: string;
  pendingPhoto?: PendingPhotoUpload;
  /** Optimization hint: true if the edited log previously had non-present students */
  hadPreviousAbsences?: boolean;
  /** Optimization hint: true if the edited log previously had a journal entry */
  hadPreviousJournal?: boolean;
  /** Private staff-only internal journal note (saved ONLY to monthly_journals) */
  journalInternalNote?: string;
  /** Active student roster count at submission time */
  participantCount?: number;
  /** True when the scheduled teacher explicitly took over an existing log */
  forceOverwrite?: boolean;
}

export interface AttendanceSubmitResult {
  log: AttendanceLog;
  queuedOffline: boolean;
}

export interface MonthlyJournalEntry {
  /** Tanggal (YYYY-MM-DD, local WIB) */
  t: string;
  /** activity_id */
  a: string;
  /** schedule_id */
  s: string;
  /** subject_id opsional */
  sub?: string;
  /** guru_pengisi_id */
  g: string;
  /** guru_pengisi_nama opsional */
  gn?: string;
  /** Apakah diisi guru badal */
  badal?: boolean;
  /** Bobot JP / sesi */
  w: number;
  /** Target grup / kelas */
  grup: string;
  /** Pokok bahasan / materi */
  materi: string;
  /** Referensi / halaman / kitab opsional */
  ref?: string;
  /** Tindak lanjut / PR opsional */
  tl?: string;
  /** Catatan internal staf (PRIVAT — hanya di monthly_journals) */
  internal?: string;
  /** Waktu pembaruan terakhir */
  updated_at: string;
}

export interface MonthlyJournalDoc {
  month: string; // YYYY-MM
  program_id: string;
  unit?: ScheduleUnit;
  updated_at: string;
  entries: Record<string, MonthlyJournalEntry>;
}

export interface SubjectProgressItem {
  tanggal: string;
  guru_nama: string;
  materi: string;
  referensi?: string;
  tindak_lanjut?: string;
  schedule_id: string;
}

export interface SubjectProgressDoc {
  program_id: string;
  unit?: ScheduleUnit;
  updated_at: string;
  latest: Record<string, SubjectProgressItem>;
}

export interface MonthlyRecapEntry {
  /** Tanggal (YYYY-MM-DD, local WIB) */
  t: string;
  /** activity_id */
  a: string;
  /** schedule_id */
  s: string;
  /** program_id opsional */
  p?: string;
  /** Bobot JP / sesi opsional */
  w?: number;
  /** Jumlah peserta aktif sesi opsional */
  c?: number;
  /** Peta santri tidak hadir: studentId -> 'I' | 'S' | 'A' | 'A:2' */
  n: Record<string, AbsenceValue>;
}

export interface MonthlyRecapDoc {
  month: string; // YYYY-MM
  updated_at: string;
  program_id?: string;
  unit?: ScheduleUnit;
  logs: Record<string, MonthlyRecapEntry>;
}

export type MonthlyRecapSource =
  | 'server'
  | 'cache'
  | 'local'
  | 'missing'
  | 'permission_denied'
  | 'offline';

export interface MonthlyRecapFetchResult {
  recap: MonthlyRecapDoc | null;
  source: MonthlyRecapSource;
}

export interface PeriodStudentSummary {
  student_id: string;
  nama: string;
  nis_saat_itu: string;
  unit: UnitType;
  grup_saat_itu: string;
  hasil_kenaikan: PromotionOutcome;
  total_beban: number;
  satuan: string;
  hadir: number;
  sakit: number;
  izin: number;
  alfa: number;
  skor_akhir: number | null;
}

export interface PeriodSummaryDoc {
  period_id: string;
  program_id: string;
  nama_periode?: string;
  closed_at: string;
  drive_archive_url?: string;
  students: Record<string, PeriodStudentSummary>;
}

export interface StudentArchiveDoc {
  year: string;
  updated_at: string;
  drive_archive_url?: string;
  items: Student[];
}

export interface SelfContainedArchiveFile {
  archive_schema_version: 1;
  exported_at: string;
  period: AcademicPeriod;
  program: Program;
  score_settings: ScoreSettings;
  snapshot_master: {
    group_categories: GroupCategory[];
    activities: Activity[];
    subjects: Subject[];
    schedules: Schedule[];
    students: Student[];
    users: Array<Pick<UserProfile, 'uid' | 'nama' | 'role' | 'unit'>>;
  };
  overrides: ScheduleOverride[];
  monthly_recaps: Record<string, MonthlyRecapDoc>;
  monthly_journals: Record<string, MonthlyJournalDoc>;
  summary: PeriodSummaryDoc;
  archived_students: Student[];
}

export interface MasterDataBundle {
  students: Student[];
  activities: Activity[];
  schedules: Schedule[];
  users: UserProfile[];
  config: MasterConfigBundle;
  dataVersion: number;
  lastSyncedAt: string;
}

export type AppTab = 'kehadiran' | 'jadwal' | 'santri' | 'admin';

export type AdminSection = 'pantauan' | 'jurnal' | 'libur' | 'master';
