import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Camera,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  UploadCloud,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { clearDraftForSchedule } from '../utils/attendanceDraftStorage';
import { APPS_SCRIPT_URL } from '../config.js';
import {
  fetchSubjectProgress,
  getCachedJournalInternalNote,
  getSubjectProgressKey,
} from '../services/dataService';
import type {
  AbsenceCode,
  AbsenceValue,
  Activity,
  AttendanceLog,
  AttendanceStatus,
  AttendanceSubmitInput,
  AttendanceSubmitResult,
  MasterConfigBundle,
  PendingPhotoUpload,
  Schedule,
  Student,
  SubjectProgressItem,
  UnitType,
  UserProfile,
} from '../types';
import {
  getEffectiveScheduleStartTime,
  getStudentsForSchedule,
  getUserName,
} from '../utils/attendanceUtils';
import {
  getLocalDateString,
  getLocalDateTimeString,
  getLocalMonthFolder,
  getTargetTypeLabel,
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
import { AttendanceJournalSection } from './AttendanceJournalSection';

interface AttendanceModalProps {
  tanggal: string;
  schedule: Schedule;
  activity: Activity;
  config?: MasterConfigBundle;
  students: Student[];
  users: UserProfile[];
  currentUser: UserProfile;
  existingLog?: AttendanceLog;
  isBadal: boolean;
  onClose: () => void;
  onSave: (input: AttendanceSubmitInput) => Promise<AttendanceSubmitResult>;
}

function serializeAbsenceMap(map: Record<string, AbsenceValue>): string {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((k) => [k, map[k]])
  );
}

export const AttendanceModal: React.FC<AttendanceModalProps> = ({
  tanggal,
  schedule,
  activity,
  config,
  students,
  users,
  currentUser,
  existingLog,
  isBadal,
  onClose,
  onSave,
}) => {
  const resolvedProgramId =
    schedule.program_id || inferActivityProgramId(activity);
  const program = useMemo(
    () => config?.programs.find((p) => p.id === resolvedProgramId),
    [config?.programs, resolvedProgramId]
  );
  const subject = useMemo(
    () =>
      schedule.subject_id
        ? config?.subjects.find((s) => s.id === schedule.subject_id)
        : undefined,
    [config?.subjects, schedule.subject_id]
  );

  const isKbmWithSubject = Boolean(activity.mode === 'kbm' && subject);
  const effectiveStartTime = getEffectiveScheduleStartTime(schedule, activity);
  const effectiveJpWeight = getEffectiveScheduleWeight(
    schedule,
    activity,
    config?.score_settings
  );
  const isPerJpSession = program?.counting_mode === 'per_jp';
  const weightUnitLabel = isPerJpSession
    ? program?.satuan_label || 'JP'
    : 'Poin';
  const showWeightBadge =
    effectiveJpWeight > 1 || Boolean(schedule.jam_ke_label) || isPerJpSession;
  const supportsPartialJp = effectiveJpWeight > 1;
  const isFlexibleTeacher = Boolean(activity.guru_fleksibel);
  const isAdminUser = currentUser.role === 'admin';
  const isScheduledTeacher = schedule.guru_utama_id === currentUser.uid;
  const isNonOwnSchedule = !isScheduledTeacher;
  const isFilledByOther = Boolean(
    existingLog && existingLog.guru_pengisi_id !== currentUser.uid
  );
  const existingFillerUser = useMemo(
    () =>
      existingLog
        ? users.find((u) => u.uid === existingLog.guru_pengisi_id)
        : undefined,
    [existingLog, users]
  );
  const isFilledByBadal = Boolean(isFilledByOther && existingLog?.is_pengganti);
  const isFilledByAdmin = Boolean(
    isFilledByOther &&
      !existingLog?.is_pengganti &&
      existingFillerUser?.role === 'admin'
  );
  const existingFillerName = existingLog
    ? existingLog.guru_pengisi_nama ||
      getUserName(users, existingLog.guru_pengisi_id)
    : '';
  const canTakeOverAsScheduled = Boolean(
    isFilledByOther && isScheduledTeacher && !isAdminUser
  );

  const today = getLocalDateString();
  const isFutureDate = tanggal > today;

  const [isTakingOver, setIsTakingOver] = useState(false);
  const [confirmAdminTakeover, setConfirmAdminTakeover] = useState(false);

  const isFormLocked = Boolean(
    isFutureDate ||
      (isFilledByOther &&
        !isAdminUser &&
        !(canTakeOverAsScheduled && isTakingOver))
  );
  const effectiveIsBadal = isTakingOver
    ? false
    : existingLog
    ? existingLog.is_pengganti
    : Boolean(isBadal && !isFlexibleTeacher);
  const activeTeacherLabel = getActivityTeacherLabel(
    activity.id,
    config?.score_settings,
    schedule.unit
  );
  const isPhotoRequired = activity.wajib_foto !== false;
  const journalPolicy = activity.mode_jurnal || 'off';
  const targetCategoryId =
    schedule.target_category_id ||
    activity.target_category_id ||
    activity.tipe_target;
  const displayGroupLabel =
    schedule.target_grup === 'ALL'
      ? getTargetTypeLabel(targetCategoryId, config?.group_categories)
      : schedule.target_grup;
  const sessionDisplayName = isKbmWithSubject
    ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
    : activity.nama_kegiatan;

  const isCombinedSchedule = schedule.unit === 'semua';

  const roster = useMemo(
    () => getStudentsForSchedule(students, activity, schedule, tanggal),
    [students, activity, schedule, tanggal]
  );

  const [rosterUnitFilter, setRosterUnitFilter] = useState<'semua' | UnitType>(
    'semua'
  );
  const [activeStatusFilter, setActiveStatusFilter] = useState<
    'semua' | AttendanceStatus | 'belum'
  >('semua');
  const [studentSearchQuery, setStudentSearchQuery] = useState('');
  const rosterSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRosterUnitFilter('semua');
    setActiveStatusFilter('semua');
    setStudentSearchQuery('');
  }, [schedule.id, tanggal]);

  const rosterUnitCounts = useMemo(() => {
    let putra = 0;
    let putri = 0;
    for (const st of roster) {
      if (st.unit === 'putri') putri++;
      else putra++;
    }
    return { putra, putri };
  }, [roster]);

  const rosterIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    roster.forEach((st, idx) => map.set(st.id, idx + 1));
    return map;
  }, [roster]);

  const unitScopedRoster = useMemo(() => {
    if (!isCombinedSchedule || rosterUnitFilter === 'semua') return roster;
    return roster.filter((s) => s.unit === rosterUnitFilter);
  }, [roster, isCombinedSchedule, rosterUnitFilter]);

  const showStudentSearch = roster.length > 15;
  const normalizedSearchQuery = studentSearchQuery.trim().toLowerCase();

  // Store ONLY non-present students (I / S / A or partial A:2); unsaved sessions start unmarked until checked or Hadir Semua is tapped
  const [tidakHadir, setTidakHadir] = useState<Record<string, AbsenceValue>>(
    () => ({ ...(existingLog?.tidak_hadir || {}) })
  );
  const [checkedHadir, setCheckedHadir] = useState<Record<string, true>>({});
  const [partialPickerStudentId, setPartialPickerStudentId] = useState<
    string | null
  >(null);
  const [alasanGanti, setAlasanGanti] = useState(
    existingLog?.alasan_ganti || ''
  );
  const [catatan, setCatatan] = useState(existingLog?.catatan || '');
  const [jurnalMateri, setJurnalMateri] = useState(
    existingLog?.jurnal_materi || ''
  );
  const [jurnalReferensi, setJurnalReferensi] = useState(
    existingLog?.jurnal_referensi || ''
  );
  const [jurnalTindakLanjut, setJurnalTindakLanjut] = useState(
    existingLog?.jurnal_tindak_lanjut || ''
  );
  const [catatanInternal, setCatatanInternal] = useState(() =>
    existingLog ? getCachedJournalInternalNote(existingLog.id) : ''
  );
  const [latestProgress, setLatestProgress] =
    useState<SubjectProgressItem | null>(null);
  const [loadingProgress, setLoadingProgress] = useState(false);

  const [showCatatan, setShowCatatan] = useState(Boolean(existingLog?.catatan));
  const [showFoto, setShowFoto] = useState(
    Boolean(isPhotoRequired && !existingLog?.foto_url)
  );

  // Photo state
  const [photoDataUrl, setPhotoDataUrl] = useState<string>(
    existingLog?.foto_url || ''
  );
  const [photoThumbUrl, setPhotoThumbUrl] = useState<string>(
    existingLog?.foto_thumb || existingLog?.foto_url || ''
  );
  const [photoSizeKB, setPhotoSizeKB] = useState<number | null>(null);
  const [hasNewPhoto, setHasNewPhoto] = useState(false);
  const [compressing, setCompressing] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmAllAlpha, setConfirmAllAlpha] = useState(false);
  const [confirmCloseDirty, setConfirmCloseDirty] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Lazily fetch latest teaching progress hint (max 1 read/day per program+unit)
  useEffect(() => {
    if (isFutureDate || journalPolicy === 'off' || !resolvedProgramId) {
      setLatestProgress((prev) => (prev === null ? prev : null));
      setLoadingProgress((prev) => (prev ? false : prev));
      return;
    }

    let active = true;
    setLoadingProgress(true);
    const progressKey = getSubjectProgressKey(
      schedule.target_grup,
      schedule.subject_id,
      activity.id
    );

    fetchSubjectProgress(resolvedProgramId, schedule.unit)
      .then((docData) => {
        if (!active) return;
        setLatestProgress(docData?.latest?.[progressKey] || null);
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
    journalPolicy,
    resolvedProgramId,
    schedule.target_grup,
    schedule.subject_id,
    schedule.unit,
    activity.id,
  ]);

  const counts = useMemo(() => {
    let h = 0;
    let i = 0;
    let s = 0;
    let a = 0;
    let unmarked = 0;
    for (const st of roster) {
      const code = extractAbsenceCode(tidakHadir[st.id]);
      if (code === 'I') i++;
      else if (code === 'S') s++;
      else if (code === 'A') a++;
      else if (existingLog || checkedHadir[st.id]) h++;
      else unmarked++;
    }
    return {
      H: h,
      I: i,
      S: s,
      A: a,
      unmarked,
    };
  }, [roster, tidakHadir, checkedHadir, existingLog]);

  const summaryCounts = useMemo(() => {
    let h = 0;
    let i = 0;
    let s = 0;
    let a = 0;
    let unmarked = 0;
    for (const st of unitScopedRoster) {
      const code = extractAbsenceCode(tidakHadir[st.id]);
      if (code === 'I') i++;
      else if (code === 'S') s++;
      else if (code === 'A') a++;
      else if (existingLog || checkedHadir[st.id]) h++;
      else unmarked++;
    }
    return {
      H: h,
      I: i,
      S: s,
      A: a,
      unmarked,
    };
  }, [unitScopedRoster, tidakHadir, checkedHadir, existingLog]);

  const displayedRoster = useMemo(() => {
    return unitScopedRoster.filter((st) => {
      if (activeStatusFilter !== 'semua') {
        const code = extractAbsenceCode(tidakHadir[st.id]);
        const status: AttendanceStatus | null = code
          ? code
          : existingLog || checkedHadir[st.id]
          ? 'H'
          : null;
        if (activeStatusFilter === 'belum') {
          if (status !== null) return false;
        } else if (status !== activeStatusFilter) {
          return false;
        }
      }
      if (normalizedSearchQuery) {
        if (!st.nama.toLowerCase().includes(normalizedSearchQuery)) {
          return false;
        }
      }
      return true;
    });
  }, [
    unitScopedRoster,
    activeStatusFilter,
    tidakHadir,
    checkedHadir,
    existingLog,
    normalizedSearchQuery,
  ]);

  useEffect(() => {
    if (activeStatusFilter === 'belum' && counts.unmarked === 0) {
      setActiveStatusFilter('semua');
    }
  }, [activeStatusFilter, counts.unmarked]);

  const hasEmptyRoster = !isFormLocked && roster.length === 0;
  const isIncompleteAttendance = Boolean(
    !isFormLocked &&
      !existingLog &&
      roster.length > 0 &&
      counts.unmarked > 0
  );
  const isSubmitBlockedByRoster = hasEmptyRoster || isIncompleteAttendance;

  const handleFocusIncomplete = () => {
    setErrorMsg(null);
    setStudentSearchQuery('');
    if (
      isCombinedSchedule &&
      summaryCounts.unmarked === 0 &&
      counts.unmarked > 0
    ) {
      setRosterUnitFilter('semua');
    }
    setActiveStatusFilter('belum');
    window.requestAnimationFrame(() => {
      rosterSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  };

  const toggleStatusFilter = (status: AttendanceStatus) => {
    setActiveStatusFilter((prev) => (prev === status ? 'semua' : status));
  };

  const baseInternalNote = useMemo(
    () => (existingLog ? getCachedJournalInternalNote(existingLog.id) : ''),
    [existingLog]
  );

  const isDirty = useMemo(() => {
    if (isFormLocked) return false;
    const baseTidakHadir = existingLog?.tidak_hadir || {};
    if (
      serializeAbsenceMap(tidakHadir) !== serializeAbsenceMap(baseTidakHadir)
    ) {
      return true;
    }
    if (!existingLog && Object.keys(checkedHadir).length > 0) return true;
    if (alasanGanti !== (existingLog?.alasan_ganti || '')) return true;
    if (catatan !== (existingLog?.catatan || '')) return true;
    if (jurnalMateri !== (existingLog?.jurnal_materi || '')) return true;
    if (jurnalReferensi !== (existingLog?.jurnal_referensi || '')) return true;
    if (jurnalTindakLanjut !== (existingLog?.jurnal_tindak_lanjut || '')) {
      return true;
    }
    if (catatanInternal !== baseInternalNote) return true;
    if (hasNewPhoto) return true;
    if (Boolean(existingLog?.foto_url) && !photoDataUrl) return true;
    if (isTakingOver) return true;
    return false;
  }, [
    isFormLocked,
    existingLog,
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
    photoDataUrl,
    isTakingOver,
  ]);

  useEffect(() => {
    if (!isDirty && confirmCloseDirty) {
      setConfirmCloseDirty(false);
    }
  }, [isDirty, confirmCloseDirty]);

  const handleRequestClose = () => {
    if (submitting) return;
    if (isDirty && !confirmCloseDirty) {
      setConfirmCloseDirty(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (submitting) return;
      if (isDirty && !confirmCloseDirty) {
        setConfirmCloseDirty(true);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, isDirty, confirmCloseDirty, onClose]);

  const setStudentStatus = (studentId: string, status: AttendanceStatus) => {
    if (isFormLocked) return;
    setConfirmAllAlpha(false);
    if (!existingLog) {
      const currentBase = extractAbsenceCode(tidakHadir[studentId]);
      const isCurrentlyH = !currentBase && Boolean(checkedHadir[studentId]);
      if (status === 'H') {
        if (partialPickerStudentId === studentId) {
          setPartialPickerStudentId(null);
        }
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
          if (partialPickerStudentId === studentId) {
            setPartialPickerStudentId(null);
          }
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
        if (partialPickerStudentId === studentId) {
          setPartialPickerStudentId(null);
        }
      } else {
        next[studentId] = status;
      }
      return next;
    });
  };

  const setStudentPartialJp = (
    studentId: string,
    code: AbsenceCode,
    jpCount: number
  ) => {
    if (isFormLocked) return;
    const clamped = Math.max(1, Math.min(effectiveJpWeight, Math.round(jpCount)));
    setCheckedHadir((prev) => {
      if (!prev[studentId]) return prev;
      const next = { ...prev };
      delete next[studentId];
      return next;
    });
    setTidakHadir((prev) => ({
      ...prev,
      [studentId]: clamped >= effectiveJpWeight ? code : `${code}:${clamped}`,
    }));
    setPartialPickerStudentId(null);
  };

  const handleMarkAllPresent = () => {
    if (isFormLocked) return;
    setConfirmAllAlpha(false);
    setPartialPickerStudentId(null);
    setTidakHadir({});
    if (!existingLog) {
      const nextChecked: Record<string, true> = {};
      for (const student of roster) {
        nextChecked[student.id] = true;
      }
      setCheckedHadir(nextChecked);
    }
  };

  const handleMarkAllAlpha = () => {
    if (isFormLocked) return;
    const next: Record<string, AbsenceValue> = {};
    for (const student of roster) {
      next[student.id] = 'A';
    }
    setTidakHadir(next);
    setCheckedHadir({});
    setPartialPickerStudentId(null);
    setConfirmAllAlpha(false);
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setCompressing(true);
    try {
      const result = await compressAndWatermarkPhoto(file, {
        tanggal,
        namaKegiatan: isKbmWithSubject
          ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
          : activity.nama_kegiatan,
        targetGrup: schedule.target_grup,
        unit: schedule.unit,
      });
      setPhotoDataUrl(result.imageDataUrl);
      setPhotoThumbUrl(result.thumbDataUrl);
      setPhotoSizeKB(result.sizeKB);
      setHasNewPhoto(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal memproses foto.'
      );
    } finally {
      setCompressing(false);
      // Allow re-selecting the same camera capture
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const validateBeforeSubmit = (): boolean => {
    if (tanggal > getLocalDateString()) {
      setErrorMsg('Absensi tidak dapat disimpan untuk tanggal yang belum tiba.');
      return false;
    }
    if (roster.length === 0) {
      setErrorMsg(
        'Belum ada santri aktif pada jadwal ini sehingga absensi belum dapat disimpan.'
      );
      return false;
    }
    if (!existingLog && roster.length > 0 && counts.unmarked > 0) {
      setErrorMsg(
        `Masih ada ${counts.unmarked} santri yang belum dipilih status kehadirannya. Tandai satu per satu atau ketuk Hadir Semua.`
      );
      return false;
    }
    if (effectiveIsBadal && !alasanGanti.trim()) {
      setErrorMsg('Mohon isi alasan menggantikan terlebih dahulu.');
      return false;
    }
    if (journalPolicy === 'wajib' && !jurnalMateri.trim()) {
      setErrorMsg(
        'Mohon isi Materi / Pokok Bahasan pada Jurnal Mengajar terlebih dahulu.'
      );
      return false;
    }
    if (isPhotoRequired && !photoDataUrl) {
      setShowFoto(true);
      setErrorMsg('Foto bukti kegiatan wajib dilampirkan untuk sesi ini.');
      return false;
    }
    return true;
  };

  const executeSubmit = async () => {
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
        const safeGroup = schedule.target_grup
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 32);
        pendingPhoto = {
          imageDataUrl: photoDataUrl,
          thumbDataUrl: photoThumbUrl || photoDataUrl,
          fileName: `${tanggal}_${schedule.id}_${safeGroup}.jpg`,
          monthFolder: getLocalMonthFolder(tanggal),
        };
      }

      setSubmitStatus('Menyimpan ke perangkat...');

      const cleanSubjectId = (schedule.subject_id || '').trim();
      const cleanTargetCategory = (targetCategoryId || '').trim();
      const cleanMateri =
        journalPolicy !== 'off' ? jurnalMateri.trim() : '';
      const cleanRef =
        journalPolicy !== 'off' && activity.jurnal_fields?.referensi
          ? jurnalReferensi.trim()
          : '';
      const cleanTindakLanjut =
        journalPolicy !== 'off' && activity.jurnal_fields?.tindak_lanjut
          ? jurnalTindakLanjut.trim()
          : '';
      const cleanInternalNote =
        journalPolicy !== 'off' && activity.jurnal_fields?.catatan_internal
          ? catatanInternal.trim()
          : '';

      const shouldTakeOverMetadata = Boolean(
        canTakeOverAsScheduled && isTakingOver
      );
      const payload: AttendanceSubmitInput['payload'] = {
        tanggal,
        activity_id: activity.id,
        schedule_id: schedule.id,
        target_grup: schedule.target_grup,
        unit: schedule.unit,
        guru_terjadwal_id: schedule.guru_utama_id,
        guru_pengisi_id: shouldTakeOverMetadata
          ? currentUser.uid
          : existingLog
          ? existingLog.guru_pengisi_id
          : currentUser.uid,
        guru_pengisi_nama: shouldTakeOverMetadata
          ? currentUser.nama
          : existingLog
          ? existingLog.guru_pengisi_nama ||
            getUserName(users, existingLog.guru_pengisi_id)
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
        ...(resolvedProgramId ? { program_id: resolvedProgramId } : {}),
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

      await onSave({
        activityName: isKbmWithSubject
          ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
          : activity.nama_kegiatan,
        pendingPhoto,
        hadPreviousAbsences: Boolean(
          existingLog && Object.keys(existingLog.tidak_hadir || {}).length > 0
        ),
        hadPreviousJournal: Boolean(
          existingLog &&
            (existingLog.jurnal_materi?.trim() ||
              existingLog.jurnal_referensi?.trim() ||
              existingLog.jurnal_tindak_lanjut?.trim() ||
              getCachedJournalInternalNote(existingLog.id))
        ),
        ...(cleanInternalNote
          ? { journalInternalNote: cleanInternalNote }
          : {}),
        participantCount: roster.length,
        ...(shouldTakeOverMetadata ? { forceOverwrite: true } : {}),
        payload,
      });
      void clearDraftForSchedule(currentUser.uid, tanggal, schedule.id);
      onClose();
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
    if (isFormLocked) return;
    setErrorMsg(null);

    if (!validateBeforeSubmit()) return;

    if (roster.length > 0 && counts.A === roster.length && !confirmAllAlpha) {
      setConfirmAllAlpha(true);
      return;
    }

    await executeSubmit();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-xs sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="attendance-modal-title"
    >
      <div className="w-full sm:max-w-2xl lg:max-w-4xl bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Mobile drag affordance */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-slate-300" />
        </div>

        {/* Condensed Sticky Modal Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] sm:text-xs text-slate-500 tabular-nums">
              {program && (
                <span className="font-semibold text-slate-700">
                  {program.nama}
                </span>
              )}
              {showWeightBadge && (
                <>
                  {program && (
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                  )}
                  <span className="font-mono font-semibold text-indigo-700">
                    {schedule.jam_ke_label
                      ? `${schedule.jam_ke_label} (${
                          isPerJpSession
                            ? `${effectiveJpWeight} ${weightUnitLabel}`
                            : `Bobot ${effectiveJpWeight}`
                        })`
                      : isPerJpSession
                      ? `${effectiveJpWeight} ${weightUnitLabel}`
                      : `Bobot ${effectiveJpWeight}`}
                  </span>
                </>
              )}
              {existingLog?.jurnal_materi?.trim() && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <BookOpen className="w-3 h-3 shrink-0" />
                    Jurnal terisi
                  </span>
                </>
              )}
              {isFlexibleTeacher && isNonOwnSchedule && !effectiveIsBadal && (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-teal-700">
                    <UserCheck className="w-3 h-3 shrink-0" />
                    Piket / Fleksibel
                  </span>
                </>
              )}
            </div>

            <h2
              id="attendance-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 truncate leading-snug"
            >
              {isKbmWithSubject
                ? `${activity.nama_kegiatan} — ${subject!.nama_mapel}`
                : activity.nama_kegiatan}{' '}
              · {displayGroupLabel}
            </h2>

            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
              <span>{tanggal}</span>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="inline-flex items-center gap-1 font-mono text-slate-700">
                <Clock className="w-3 h-3 text-emerald-700" />
                {effectiveStartTime}
                {schedule.jam_selesai ? `–${schedule.jam_selesai}` : ''} WIB
              </span>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span
                className={
                  isCombinedSchedule ? 'font-semibold text-indigo-700' : ''
                }
              >
                {isCombinedSchedule
                  ? 'Putra & Putri'
                  : `Unit ${UNIT_LABELS[schedule.unit]}`}
              </span>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span>
                {effectiveIsBadal
                  ? `Menggantikan ${getUserName(users, schedule.guru_utama_id)}`
                  : `${activeTeacherLabel}: ${getUserName(
                      users,
                      schedule.guru_utama_id
                    )}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            disabled={submitting}
            aria-label="Tutup modal absen"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-1 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form
          id="attendance-form"
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto px-5 py-4 space-y-5"
        >
          {isFutureDate && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex items-start gap-2.5 text-xs text-slate-700 leading-relaxed">
              <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold text-slate-900">
                  Tanggal mendatang belum dibuka
                </p>
                <p>
                  Pengisian absensi untuk tanggal ini baru dapat dilakukan pada hari pelaksanaan.
                </p>
              </div>
            </div>
          )}

          {/* Role-Aware Info & Takeover Banner when filled by someone else */}
          {!isFutureDate && isFilledByOther && !isAdminUser && existingLog && (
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
                        Saat disimpan, pengisi absensi akan tercatat atas nama Anda (
                        <strong>{currentUser.nama}</strong>) sebagai{' '}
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
                        {existingLog.waktu_kirim
                          ? ` · ${existingLog.waktu_kirim} WIB`
                          : ''}
                      </p>
                      <p className="opacity-90">
                        {canTakeOverAsScheduled
                          ? isFilledByAdmin
                            ? `Formulir dikunci untuk mencegah perubahan data Admin tanpa sengaja. Anda sebagai ${activeTeacherLabel} Asli dapat mengambil alih bila perlu.`
                            : `Formulir dikunci untuk mencegah edit tak sengaja. Jika Anda hadir bertugas, Anda dapat mengambil alih sebagai ${activeTeacherLabel} Asli.`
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
                        Absensi ini diisi oleh Admin (<strong>{existingFillerName}</strong>). Yakin ingin mengedit &amp; mengambil alih atas nama Anda?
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

          {/* Badal Reason Field (only when non-flexible substitution) */}
          {effectiveIsBadal && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-2">
              <label
                htmlFor="alasan-badal"
                className="block text-sm font-semibold text-sky-950"
              >
                Alasan Menggantikan{' '}
                <span className="text-rose-600">*</span>
              </label>
              <input
                id="alasan-badal"
                type="text"
                required
                disabled={isFormLocked}
                value={alasanGanti}
                onChange={(e) => setAlasanGanti(e.target.value)}
                placeholder="Contoh: Ust. sedang sakit / izin keperluan keluarga"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-sky-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>
          )}

          {/* Student List */}
          <div ref={rosterSectionRef} className="scroll-mt-2">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Daftar Santri ({roster.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  {supportsPartialJp
                    ? `Ketuk H / I / S / A · Ketuk bobot untuk ketidak-hadiran parsial (maks ${effectiveJpWeight} ${weightUnitLabel})${
                        !existingLog && counts.unmarked > 0
                          ? ` · Belum dipilih: ${counts.unmarked}/${roster.length}`
                          : ''
                      }`
                    : !existingLog && counts.unmarked > 0
                    ? `Ketuk H / I / S / A · Belum dipilih: ${counts.unmarked}/${roster.length} santri`
                    : 'Ketuk H / I / S / A'}
                </p>
              </div>
              {roster.length > 0 && !isFormLocked && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleMarkAllPresent}
                    disabled={counts.H === roster.length}
                    className={`min-h-[34px] px-2.5 sm:px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0 ${
                      counts.H === roster.length
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 cursor-default'
                        : 'border-emerald-700 bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer'
                    }`}
                  >
                    <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {counts.H === roster.length
                        ? 'Semua Hadir'
                        : 'Hadir Semua'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleMarkAllAlpha}
                    disabled={counts.A === roster.length}
                    className={`min-h-[34px] px-2.5 sm:px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shrink-0 ${
                      counts.A === roster.length
                        ? 'border-rose-200 bg-rose-50 text-rose-700 cursor-default'
                        : 'border-rose-200 bg-white hover:bg-rose-50 text-rose-700 cursor-pointer'
                    }`}
                  >
                    <UserX className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {counts.A === roster.length
                        ? 'Semua Alpha'
                        : 'Alpha Semua'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {((isCombinedSchedule && roster.length > 0) ||
              showStudentSearch) && (
              <div className="mb-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                {isCombinedSchedule && roster.length > 0 ? (
                  <div
                    role="tablist"
                    aria-label="Filter unit santri"
                    className="flex items-center gap-1.5 flex-wrap"
                  >
                    {(
                      [
                        { key: 'semua', label: 'Semua', count: roster.length },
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
                          className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors tabular-nums cursor-pointer whitespace-nowrap ${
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
                ) : (
                  <div className="hidden sm:block" />
                )}

                {showStudentSearch && (
                  <div className="relative flex-1 sm:flex-initial sm:w-64 lg:w-72">
                    <Search className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={studentSearchQuery}
                      onChange={(e) => setStudentSearchQuery(e.target.value)}
                      placeholder="Cari nama santri..."
                      aria-label="Cari nama santri"
                      className="w-full h-9 pl-8 pr-8 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-colors"
                    />
                    {studentSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setStudentSearchQuery('')}
                        aria-label="Hapus pencarian"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Compact Reset Filter Bar when status filter is active */}
            {activeStatusFilter !== 'semua' && roster.length > 0 && (
              <div
                role="status"
                className={`mb-2.5 rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                  activeStatusFilter === 'H'
                    ? 'border-emerald-200 bg-emerald-50/85 text-emerald-950'
                    : activeStatusFilter === 'I'
                    ? 'border-sky-200 bg-sky-50/85 text-sky-950'
                    : activeStatusFilter === 'S' ||
                      activeStatusFilter === 'belum'
                    ? 'border-amber-200 bg-amber-50/85 text-amber-950'
                    : 'border-rose-200 bg-rose-50/85 text-rose-950'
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
                    ({displayedRoster.length} santri)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setActiveStatusFilter('semua')}
                  className="min-h-[32px] px-2.5 rounded-lg border border-slate-300/80 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  Semua
                </button>
              </div>
            )}

            {roster.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
                Belum ada santri aktif pada grup{' '}
                <strong>{displayGroupLabel}</strong> (
                {isCombinedSchedule
                  ? 'Putra & Putri'
                  : `Unit ${UNIT_LABELS[schedule.unit]}`}
                ).
              </div>
            ) : unitScopedRoster.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center text-xs text-slate-500">
                Tidak ada santri unit {UNIT_LABELS[rosterUnitFilter]} pada sesi
                ini.
              </div>
            ) : displayedRoster.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center space-y-2.5">
                <p className="text-xs sm:text-sm text-slate-600">
                  {normalizedSearchQuery && activeStatusFilter !== 'semua'
                    ? `Tidak ada santri ${
                        activeStatusFilter === 'belum'
                          ? 'yang belum diisi'
                          : `berstatus ${activeStatusFilter}`
                      } yang cocok dengan "${studentSearchQuery.trim()}".`
                    : normalizedSearchQuery
                    ? `Tidak ada santri yang cocok dengan "${studentSearchQuery.trim()}".`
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
                  className="min-h-[36px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
                >
                  Tampilkan Semua Santri
                </button>
              </div>
            ) : (
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white grid grid-cols-1 lg:grid-cols-2">
                {displayedRoster.map((student, index) => {
                  const rowNumber = rosterIndexMap.get(student.id) || index + 1;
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
                    : existingLog || checkedHadir[student.id]
                    ? 'H'
                    : null;
                  const isPartialJp = Boolean(
                    supportsPartialJp &&
                      parsedAbsence &&
                      parsedAbsence.weight < effectiveJpWeight
                  );
                  const isPickerOpen =
                    supportsPartialJp &&
                    parsedAbsence !== null &&
                    partialPickerStudentId === student.id;

                  const rowTint =
                    status === 'I'
                      ? 'bg-sky-50/45'
                      : status === 'S'
                      ? 'bg-amber-50/45'
                      : status === 'A'
                      ? 'bg-rose-50/45'
                      : status === 'H'
                      ? 'bg-emerald-50/25'
                      : 'bg-white';

                  return (
                    <div
                      key={student.id}
                      className={`px-3 py-1.5 sm:px-3.5 sm:py-2 border-b border-slate-100 lg:odd:border-r lg:odd:border-slate-100 space-y-1.5 ${rowTint}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 flex items-center flex-wrap gap-1.5">
                          <span className="text-[11px] font-mono font-medium text-slate-400 shrink-0 tabular-nums">
                            {String(rowNumber).padStart(2, '0')}
                          </span>
                          <span className="text-[13px] sm:text-sm font-medium text-slate-900 leading-snug break-words">
                            {student.nama}
                          </span>
                          {isCombinedSchedule && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${
                                student.unit === 'putri'
                                  ? 'bg-pink-50 text-pink-700 border-pink-200'
                                  : 'bg-sky-50 text-sky-700 border-sky-200'
                              }`}
                            >
                              {UNIT_LABELS[student.unit]}
                            </span>
                          )}
                        </div>

                        {/* Compact Thumb-Friendly Status Buttons + Optional Partial JP Pill */}
                        <div className="flex items-center gap-1 shrink-0">
                          {supportsPartialJp && parsedAbsence && (
                            <button
                              type="button"
                              disabled={isFormLocked}
                              onClick={() =>
                                setPartialPickerStudentId((prev) =>
                                  prev === student.id ? null : student.id
                                )
                              }
                              title={`Atur bobot ketidakhadiran (${weightUnitLabel})`}
                              className={`h-8 sm:h-9 px-2 rounded-lg border text-[11px] font-bold tabular-nums transition-colors ${
                                isPartialJp
                                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                              } ${
                                isFormLocked
                                  ? 'opacity-75 cursor-not-allowed'
                                  : 'cursor-pointer'
                              }`}
                            >
                              {parsedAbsence.weight}/{effectiveJpWeight}{' '}
                              {isPerJpSession ? weightUnitLabel : ''}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isFormLocked}
                            onClick={() => setStudentStatus(student.id, 'H')}
                            aria-label={`${student.nama} Hadir`}
                            aria-pressed={status === 'H'}
                            className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                              status === 'H'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                            } ${
                              isFormLocked
                                ? 'opacity-75 cursor-not-allowed'
                                : 'cursor-pointer'
                            }`}
                          >
                            H
                          </button>
                          <button
                            type="button"
                            disabled={isFormLocked}
                            onClick={() => setStudentStatus(student.id, 'I')}
                            aria-label={`${student.nama} Izin`}
                            aria-pressed={status === 'I'}
                            className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                              status === 'I'
                                ? 'bg-sky-600 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-sky-50 hover:text-sky-700'
                            } ${
                              isFormLocked
                                ? 'opacity-75 cursor-not-allowed'
                                : 'cursor-pointer'
                            }`}
                          >
                            I
                          </button>
                          <button
                            type="button"
                            disabled={isFormLocked}
                            onClick={() => setStudentStatus(student.id, 'S')}
                            aria-label={`${student.nama} Sakit`}
                            aria-pressed={status === 'S'}
                            className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                              status === 'S'
                                ? 'bg-amber-500 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-amber-50 hover:text-amber-700'
                            } ${
                              isFormLocked
                                ? 'opacity-75 cursor-not-allowed'
                                : 'cursor-pointer'
                            }`}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            disabled={isFormLocked}
                            onClick={() => setStudentStatus(student.id, 'A')}
                            aria-label={`${student.nama} Alfa`}
                            aria-pressed={status === 'A'}
                            className={`w-8 h-8 sm:w-9 sm:h-9 rounded-lg text-xs font-bold transition-colors ${
                              status === 'A'
                                ? 'bg-rose-600 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-700'
                            } ${
                              isFormLocked
                                ? 'opacity-75 cursor-not-allowed'
                                : 'cursor-pointer'
                            }`}
                          >
                            A
                          </button>
                        </div>
                      </div>

                      {isPickerOpen && parsedAbsence && !isFormLocked && (
                        <div className="pt-1.5 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-600">
                            Bobot {weightUnitLabel} ({parsedAbsence.code}):
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            {Array.from(
                              { length: effectiveJpWeight },
                              (_, idx) => idx + 1
                            ).map((jpNum) => {
                              const selected = parsedAbsence.weight === jpNum;
                              return (
                                <button
                                  key={jpNum}
                                  type="button"
                                  onClick={() =>
                                    setStudentPartialJp(
                                      student.id,
                                      parsedAbsence.code,
                                      jpNum
                                    )
                                  }
                                  className={`min-h-[28px] px-2.5 rounded-md text-[11px] font-semibold tabular-nums border transition-colors cursor-pointer ${
                                    selected
                                      ? 'border-indigo-600 bg-indigo-600 text-white'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  {jpNum === effectiveJpWeight
                                    ? `${jpNum} ${weightUnitLabel} (Penuh)`
                                    : `${jpNum} ${weightUnitLabel}`}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Relocated Interactive H/I/S/A Summary Filter Strip (below last student row) */}
            {roster.length > 0 && (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-500">
                  <span>
                    Ringkasan kehadiran · ketuk status untuk menyaring daftar
                  </span>
                  {activeStatusFilter !== 'semua' && (
                    <button
                      type="button"
                      onClick={() => setActiveStatusFilter('semua')}
                      className="font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div
                  role="group"
                  aria-label="Ringkasan dan filter status kehadiran"
                  className="grid grid-cols-4 gap-1.5 sm:gap-2 tabular-nums"
                >
                  {(
                    [
                      {
                        code: 'H' as const,
                        label: 'Hadir',
                        count: summaryCounts.H,
                        activeCls:
                          'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/20 text-emerald-900',
                        idleCls:
                          'border-slate-200 bg-slate-50/70 hover:bg-emerald-50/60 hover:border-emerald-200 text-emerald-800',
                        labelCls: 'text-emerald-700',
                      },
                      {
                        code: 'I' as const,
                        label: 'Izin',
                        count: summaryCounts.I,
                        activeCls:
                          'border-sky-600 bg-sky-50 ring-2 ring-sky-500/20 text-sky-900',
                        idleCls:
                          'border-slate-200 bg-slate-50/70 hover:bg-sky-50/60 hover:border-sky-200 text-sky-800',
                        labelCls: 'text-sky-700',
                      },
                      {
                        code: 'S' as const,
                        label: 'Sakit',
                        count: summaryCounts.S,
                        activeCls:
                          'border-amber-500 bg-amber-50 ring-2 ring-amber-500/20 text-amber-950',
                        idleCls:
                          'border-slate-200 bg-slate-50/70 hover:bg-amber-50/60 hover:border-amber-200 text-amber-800',
                        labelCls: 'text-amber-700',
                      },
                      {
                        code: 'A' as const,
                        label: 'Alfa',
                        count: summaryCounts.A,
                        activeCls:
                          'border-rose-600 bg-rose-50 ring-2 ring-rose-500/20 text-rose-900',
                        idleCls:
                          'border-slate-200 bg-slate-50/70 hover:bg-rose-50/60 hover:border-rose-200 text-rose-800',
                        labelCls: 'text-rose-700',
                      },
                    ] as const
                  ).map((item) => {
                    const active = activeStatusFilter === item.code;
                    return (
                      <button
                        key={item.code}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleStatusFilter(item.code)}
                        className={`min-h-[52px] sm:min-h-[56px] px-2 py-1.5 rounded-xl border text-center flex flex-col items-center justify-center transition-colors cursor-pointer ${
                          active ? item.activeCls : item.idleCls
                        }`}
                      >
                        <span
                          className={`text-[11px] font-semibold leading-tight whitespace-nowrap ${item.labelCls}`}
                        >
                          {item.label}{' '}
                          <span className="hidden sm:inline">
                            ({item.code})
                          </span>
                        </span>
                        <span className="text-base sm:text-lg font-bold leading-tight mt-0.5">
                          {item.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Custom Teaching Journal + Latest Progress Hint */}
          <AttendanceJournalSection
            idPrefix="modal"
            activity={activity}
            program={program}
            subjectName={subject?.nama_mapel}
            disabled={isFormLocked}
            materi={jurnalMateri}
            onChangeMateri={setJurnalMateri}
            referensi={jurnalReferensi}
            onChangeReferensi={setJurnalReferensi}
            tindakLanjut={jurnalTindakLanjut}
            onChangeTindakLanjut={setJurnalTindakLanjut}
            catatanInternal={catatanInternal}
            onChangeCatatanInternal={setCatatanInternal}
            latestProgress={latestProgress}
            loadingProgress={loadingProgress}
          />

          {/* Simplified Collapsible Features: Catatan & Foto Bukti */}
          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200 overflow-hidden">
            {/* 1. Catatan (Collapsible ">") */}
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
                      <span className="text-slate-400">Opsional</span>
                    )}
                  </span>
                </div>
                <ChevronRight
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                    showCatatan ? 'rotate-90' : ''
                  }`}
                />
              </button>

              {showCatatan && (
                <div className="px-3.5 pb-3 pt-1 bg-slate-50/50 border-t border-slate-100">
                  <textarea
                    rows={2}
                    disabled={isFormLocked}
                    value={catatan}
                    onChange={(e) => setCatatan(e.target.value)}
                    placeholder="Tulis catatan kegiatan, materi, atau kendala (opsional)..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500 resize-y"
                  />
                </div>
              )}
            </div>

            {/* 2. Foto Bukti Kegiatan (Collapsible ">") */}
            <div>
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
                      <span className="text-slate-400">Opsional</span>
                    )}
                  </span>
                </div>
                <ChevronRight
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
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
                      <img
                        src={deriveDirectPhotoPreviewUrl(
                          photoDataUrl,
                          photoThumbUrl,
                          960
                        )}
                        alt={`Foto bukti ${displayGroupLabel}`}
                        referrerPolicy="no-referrer"
                        className="w-full max-h-56 object-contain bg-slate-900"
                      />
                      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-white border-t border-slate-200">
                        <div className="text-xs text-slate-600 tabular-nums">
                          {photoSizeKB !== null ? (
                            <span className="text-emerald-700 font-medium">
                              Terkompresi ({photoSizeKB} KB)
                            </span>
                          ) : (
                            <span>Foto tersimpan</span>
                          )}
                        </div>
                        {!isFormLocked && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPhotoDataUrl('');
                                setPhotoThumbUrl('');
                                setPhotoSizeKB(null);
                                setHasNewPhoto(false);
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
                  ) : !isFormLocked ? (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={compressing}
                      className="w-full min-h-[76px] rounded-xl border border-dashed border-slate-300 hover:border-emerald-600 hover:bg-emerald-50/40 transition-colors flex items-center justify-center gap-2.5 p-3 text-center cursor-pointer bg-white"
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
        </form>

        {/* Sticky Bottom CTA */}
        <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 bg-white shrink-0 space-y-2.5 pb-safe">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isFormLocked ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 min-w-0">
                <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="truncate">
                  {isFutureDate
                    ? 'Terkunci · Pengisian absensi baru dibuka pada hari pelaksanaan'
                    : canTakeOverAsScheduled
                    ? 'Terkunci · Gunakan tombol Ambil Alih di atas untuk mengedit'
                    : `Terkunci (Hanya pengisi, ${activeTeacherLabel} Asli, atau Admin dapat mengubah)`}
                </span>
              </div>
              <button
                type="button"
                onClick={handleRequestClose}
                className="min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm transition-colors cursor-pointer shrink-0"
              >
                Tutup
              </button>
            </div>
          ) : confirmCloseDirty ? (
            <div
              role="alertdialog"
              aria-label="Konfirmasi tutup tanpa menyimpan"
              className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-3 text-amber-950"
            >
              <div className="flex items-start gap-2.5 text-xs leading-relaxed">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <p>
                  <strong className="font-semibold">
                    Perubahan belum disimpan.
                  </strong>{' '}
                  Tetap tutup jendela ini? Perubahan yang baru diisi akan hilang.
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmCloseDirty(false)}
                  disabled={submitting}
                  className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/60 text-amber-950 font-semibold text-xs sm:text-sm whitespace-nowrap transition-colors cursor-pointer"
                >
                  Lanjut Edit
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={submitting}
                  className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-semibold text-xs sm:text-sm whitespace-nowrap transition-colors cursor-pointer"
                >
                  Ya, Tutup
                </button>
              </div>
            </div>
          ) : confirmAllAlpha ? (
            <div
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
                  className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/60 text-amber-950 font-semibold text-xs sm:text-sm whitespace-nowrap transition-colors cursor-pointer"
                >
                  Kembali Cek
                </button>
                <button
                  type="button"
                  onClick={() => void executeSubmit()}
                  disabled={submitting || compressing}
                  className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-rose-700 hover:bg-rose-800 active:scale-[0.99] text-white font-semibold text-xs sm:text-sm whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-60 cursor-pointer"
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
          ) : (
            <div className="space-y-2.5">
              {hasEmptyRoster ? (
                <div
                  role="status"
                  className="rounded-xl border border-slate-200 bg-slate-100/95 px-3 py-2 flex items-center gap-1.5 text-xs text-slate-600"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="truncate">
                    Belum ada santri aktif pada jadwal ini
                  </span>
                </div>
              ) : (
                isIncompleteAttendance && (
                  <div
                    role="status"
                    className="rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-950"
                  >
                    <span className="flex items-center gap-1.5 min-w-0 truncate">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      <span className="truncate">
                        Daftar hadir belum lengkap ({counts.unmarked} belum diisi)
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={handleFocusIncomplete}
                      className="min-h-[30px] px-2.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100/70 text-amber-900 font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      Lengkapi
                    </button>
                  </div>
                )
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleRequestClose}
                  disabled={submitting}
                  className="min-h-[48px] px-3.5 sm:px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm transition-colors cursor-pointer shrink-0"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  form="attendance-form"
                  disabled={submitting || compressing || isSubmitBlockedByRoster}
                  className={`flex-1 min-w-0 min-h-[48px] px-3.5 sm:px-4 py-2 rounded-xl font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all ${
                    isSubmitBlockedByRoster
                      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      : isTakingOver
                      ? 'bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] text-white disabled:opacity-60 cursor-pointer'
                      : effectiveIsBadal
                      ? 'bg-sky-700 hover:bg-sky-800 active:scale-[0.99] text-white disabled:opacity-60 cursor-pointer'
                      : 'bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] text-white disabled:opacity-60 cursor-pointer'
                  }`}
                >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="truncate">
                      {submitStatus || 'Menyimpan...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span className="line-clamp-2 text-left sm:text-center leading-snug">
                      {isTakingOver
                        ? `Ambil Alih & Simpan: ${sessionDisplayName} — ${displayGroupLabel}`
                        : existingLog
                        ? `${
                            effectiveIsBadal ? 'Perbarui Pengganti' : 'Perbarui'
                          }: ${sessionDisplayName} — ${displayGroupLabel}`
                        : `${
                            effectiveIsBadal ? 'Simpan Pengganti' : 'Simpan'
                          }: ${sessionDisplayName} — ${displayGroupLabel}`}
                    </span>
                  </>
                )}
              </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
