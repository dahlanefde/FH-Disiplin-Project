import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileText,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  UserRoundCheck,
  X,
} from 'lucide-react';
import type {
  Activity,
  AttendanceLog,
  MasterConfigBundle,
  Schedule,
  ScheduleOverride,
  Student,
  UnitFilter,
  UserProfile,
} from '../types';
import {
  buildAttendanceCsv,
  buildWhatsAppRekap,
  downloadCsvFile,
  filterSchedulesByUnit,
  findOverrideForSchedule,
  formatAbsenceBadgeLabel,
  getEffectiveScheduleStartTime,
  getShortStudentUnitLabel,
  getUserName,
  isScheduleUsableOnDate,
  resolveSessionAttendanceForUnitFilter,
  slugifyFilenameSegment,
} from '../utils/attendanceUtils';
import { deriveDriveThumbnailUrl } from '../utils/photoUtils';
import {
  formatIndonesianDate,
  getLocalDateString,
  getTargetTypeLabel,
  isScheduleActiveOnDate,
  UNIT_LABELS,
} from '../utils/dateUtils';
import {
  createDefaultMasterConfig,
  extractAbsenceCode,
  inferActivityProgramId,
} from '../utils/masterConfigUtils';

interface AdminMonitorTabProps {
  selectedDate: string;
  onChangeDate: (date: string) => void;
  unitFilter: UnitFilter;
  config?: MasterConfigBundle;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  logsBySchedule: Record<string, AttendanceLog>;
  overrides: ScheduleOverride[];
  loadingLogs: boolean;
  currentUserName?: string;
  onRefreshLogs: () => void;
  onOpenAttendance: (params: {
    schedule: Schedule;
    activity: Activity;
    existingLog?: AttendanceLog;
    isBadal: boolean;
  }) => void;
  onPreviewPhoto: (url: string, caption: string) => void;
  onDeleteAttendance?: (log: AttendanceLog) => Promise<void>;
  onNotify: (message: string) => void;
}

type MonitorStatusFilter = 'semua' | 'belum' | 'selesai';

export const AdminMonitorTab: React.FC<AdminMonitorTabProps> = ({
  selectedDate,
  onChangeDate,
  unitFilter,
  config,
  activities,
  schedules,
  students,
  users,
  logsBySchedule,
  overrides,
  loadingLogs,
  currentUserName,
  onRefreshLogs,
  onOpenAttendance,
  onPreviewPhoto,
  onDeleteAttendance,
  onNotify,
}) => {
  const today = getLocalDateString();
  const [statusFilter, setStatusFilter] = useState<MonitorStatusFilter>('semua');
  const [programFilter, setProgramFilter] = useState<string>('semua');
  const [activityFilter, setActivityFilter] = useState<string>('semua');
  const [groupFilter, setGroupFilter] = useState<string>('semua');
  const [expandedActivities, setExpandedActivities] = useState<
    Record<string, boolean>
  >({});

  const resolvedConfig = useMemo(
    () => config || createDefaultMasterConfig(students, activities),
    [config, students, activities]
  );

  const activePrograms = useMemo(
    () => (resolvedConfig.programs || []).filter((p) => p.aktif !== false),
    [resolvedConfig.programs]
  );

  const programMap = useMemo(
    () => new Map((resolvedConfig.programs || []).map((p) => [p.id, p])),
    [resolvedConfig.programs]
  );

  const subjectMap = useMemo(
    () => new Map((resolvedConfig.subjects || []).map((s) => [s.id, s])),
    [resolvedConfig.subjects]
  );

  const categoryMap = useMemo(
    () => new Map((resolvedConfig.group_categories || []).map((c) => [c.id, c])),
    [resolvedConfig.group_categories]
  );

  const activityById = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const studentById = useMemo(
    () => new Map(students.map((st) => [st.id, st])),
    [students]
  );
  const [waCopied, setWaCopied] = useState(false);
  const [waFallbackText, setWaFallbackText] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<{
    schedule: Schedule;
    activity: Activity;
    log: AttendanceLog;
  } | null>(null);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    if (!resetTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !resetting) {
        setResetTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetTarget, resetting]);

  const handleConfirmReset = async () => {
    if (!resetTarget || !onDeleteAttendance || resetting) return;
    setResetting(true);
    try {
      await onDeleteAttendance(resetTarget.log);
      setResetTarget(null);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal mereset absen sesi. Silakan coba lagi.'
      );
    } finally {
      setResetting(false);
    }
  };

  // All active schedules on selectedDate + unitFilter (keeps combined unit='semua' visible under putra/putri)
  const baseActiveSchedules = useMemo(
    () =>
      filterSchedulesByUnit(schedules, unitFilter).filter((s) => {
        if (!isScheduleActiveOnDate(s.hari, selectedDate)) return false;
        const act = activityById.get(s.activity_id);
        return isScheduleUsableOnDate(s, act, logsBySchedule[s.id], selectedDate);
      }),
    [schedules, unitFilter, selectedDate, activityById, logsBySchedule]
  );

  // Schedules narrowed by selected Program
  const programScopedSchedules = useMemo(() => {
    if (programFilter === 'semua') return baseActiveSchedules;
    return baseActiveSchedules.filter((s) => {
      const act = activityById.get(s.activity_id);
      const pid = s.program_id || (act ? inferActivityProgramId(act) : '');
      return pid === programFilter;
    });
  }, [baseActiveSchedules, programFilter, activityById]);

  // Dropdown options for Kegiatan (only activities with active schedules today in selected program)
  const activityOptions = useMemo(() => {
    const activeActivityIds = new Set(
      programScopedSchedules.map((s) => s.activity_id)
    );
    return [...activities]
      .filter((a) => activeActivityIds.has(a.id))
      .sort((a, b) => (a.jam_mulai || '99:99').localeCompare(b.jam_mulai || '99:99'));
  }, [activities, programScopedSchedules]);

  // Cascading dropdown options for Kelompok (narrowed by selected Program & Kegiatan)
  const groupOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const sch of programScopedSchedules) {
      if (activityFilter !== 'semua' && sch.activity_id !== activityFilter) {
        continue;
      }
      const raw = sch.target_grup.trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      if (!map.has(key)) {
        map.set(key, raw);
      }
    }
    return Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'id', { numeric: true }));
  }, [programScopedSchedules, activityFilter]);

  const activeProgramIdsSig = useMemo(
    () => activePrograms.map((p) => p.id).join(','),
    [activePrograms]
  );
  const activityOptionIdsSig = useMemo(
    () => activityOptions.map((a) => a.id).join(','),
    [activityOptions]
  );
  const groupOptionKeysSig = useMemo(
    () => groupOptions.map((g) => g.key).join(','),
    [groupOptions]
  );

  // Reset activityFilter / groupFilter automatically if invalidated by date, unit, program, or activity change
  useEffect(() => {
    if (
      programFilter !== 'semua' &&
      !activePrograms.some((p) => p.id === programFilter)
    ) {
      setProgramFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programFilter, activeProgramIdsSig]);

  useEffect(() => {
    if (
      activityFilter !== 'semua' &&
      !activityOptions.some((a) => a.id === activityFilter)
    ) {
      setActivityFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityFilter, activityOptionIdsSig]);

  useEffect(() => {
    if (
      groupFilter !== 'semua' &&
      !groupOptions.some((g) => g.key === groupFilter)
    ) {
      setGroupFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupFilter, groupOptionKeysSig]);

  const selectedProgramObj = useMemo(
    () =>
      programFilter === 'semua' ? null : programMap.get(programFilter) || null,
    [programFilter, programMap]
  );

  const selectedActivityObj = useMemo(
    () =>
      activityFilter === 'semua'
        ? null
        : activityOptions.find((a) => a.id === activityFilter) || null,
    [activityFilter, activityOptions]
  );

  const selectedGroupObj = useMemo(
    () =>
      groupFilter === 'semua'
        ? null
        : groupOptions.find((g) => g.key === groupFilter) || null,
    [groupFilter, groupOptions]
  );

  const hasScopeFilter =
    programFilter !== 'semua' ||
    activityFilter !== 'semua' ||
    groupFilter !== 'semua';
  const hasAnyFilter = statusFilter !== 'semua' || hasScopeFilter;

  // Single source of truth for KPIs, Activity Cards, CSV export, and WA Recap
  const activeSchedules = useMemo(
    () =>
      programScopedSchedules.filter((s) => {
        if (activityFilter !== 'semua' && s.activity_id !== activityFilter) {
          return false;
        }
        if (
          groupFilter !== 'semua' &&
          s.target_grup.trim().toLowerCase() !== groupFilter
        ) {
          return false;
        }
        return true;
      }),
    [programScopedSchedules, activityFilter, groupFilter]
  );

  const groupedActivities = useMemo(() => {
    return [...activities]
      .sort((a, b) => (a.jam_mulai || '99:99').localeCompare(b.jam_mulai || '99:99'))
      .map((activity) => {
        const items = activeSchedules
          .filter((s) => s.activity_id === activity.id)
          .sort((a, b) => {
            const ta = getEffectiveScheduleStartTime(a, activity);
            const tb = getEffectiveScheduleStartTime(b, activity);
            if (ta !== tb) return ta.localeCompare(tb);
            return a.target_grup.localeCompare(b.target_grup, 'id', {
              numeric: true,
            });
          });
        const overrideBySchedule: Record<string, ScheduleOverride | undefined> =
          {};
        let holidayCount = 0;
        let doneCount = 0;
        let firstOverride: ScheduleOverride | undefined;
        for (const sch of items) {
          const ov = findOverrideForSchedule(
            overrides,
            selectedDate,
            sch,
            activity
          );
          overrideBySchedule[sch.id] = ov;
          if (ov) {
            holidayCount += 1;
            if (!firstOverride) firstOverride = ov;
          } else if (logsBySchedule[sch.id]) {
            doneCount += 1;
          }
        }
        const allHoliday = items.length > 0 && holidayCount === items.length;
        const activeCount = Math.max(0, items.length - holidayCount);
        const programId = inferActivityProgramId(activity);
        const program = programMap.get(programId);
        return {
          activity,
          program,
          items,
          overrideBySchedule,
          override: allHoliday ? firstOverride : undefined,
          holidayCount,
          activeCount,
          doneCount,
        };
      })
      .filter((group) => group.items.length > 0);
  }, [activities, activeSchedules, overrides, selectedDate, logsBySchedule, programMap]);

  const kpis = useMemo(() => {
    let totalSessions = 0;
    let completed = 0;
    let holidaySessions = 0;
    let totalAbsent = 0;

    for (const group of groupedActivities) {
      holidaySessions += group.holidayCount;
      totalSessions += group.activeCount;
      completed += group.doneCount;
      for (const sch of group.items) {
        if (group.overrideBySchedule[sch.id]) continue;
        const log = logsBySchedule[sch.id];
        if (log) {
          const scoped = resolveSessionAttendanceForUnitFilter({
            students,
            studentMap: studentById,
            activity: group.activity,
            schedule: sch,
            log,
            tanggal: selectedDate,
            unitFilter,
          });
          totalAbsent += scoped.absentEntries.length;
        }
      }
    }

    return {
      totalSessions,
      completed,
      pending: Math.max(0, totalSessions - completed),
      holidaySessions,
      totalAbsent,
    };
  }, [
    groupedActivities,
    logsBySchedule,
    students,
    studentById,
    selectedDate,
    unitFilter,
  ]);

  const filteredActivities = useMemo(() => {
    return groupedActivities
      .map((group) => {
        if (statusFilter === 'semua') {
          return { ...group, visibleItems: group.items };
        }
        const visibleItems =
          statusFilter === 'belum'
            ? group.items.filter(
                (s) => !group.overrideBySchedule[s.id] && !logsBySchedule[s.id]
              )
            : group.items.filter(
                (s) =>
                  !group.overrideBySchedule[s.id] && Boolean(logsBySchedule[s.id])
              );
        return { ...group, visibleItems };
      })
      .filter((group) => group.visibleItems.length > 0);
  }, [groupedActivities, statusFilter, logsBySchedule]);

  const toggleExpand = (activityId: string, currentlyExpanded: boolean) => {
    setExpandedActivities((prev) => ({
      ...prev,
      [activityId]: !currentlyExpanded,
    }));
  };

  const handleSelectStatusFilter = (next: MonitorStatusFilter) => {
    setStatusFilter(next);
    if (next === 'belum') {
      // Clear manual collapses so pending groups show immediately on tap
      setExpandedActivities({});
    }
  };

  const handleChangeProgramFilter = (next: string) => {
    setProgramFilter(next);
    setActivityFilter('semua');
    setGroupFilter('semua');
    if (next !== 'semua') {
      setExpandedActivities({});
    }
  };

  const handleChangeActivityFilter = (next: string) => {
    setActivityFilter(next);
    if (next !== 'semua') {
      setExpandedActivities({});
    }
  };

  const handleChangeGroupFilter = (next: string) => {
    setGroupFilter(next);
    if (next !== 'semua') {
      setExpandedActivities({});
    }
  };

  const handleResetAllFilters = () => {
    setStatusFilter('semua');
    setProgramFilter('semua');
    setActivityFilter('semua');
    setGroupFilter('semua');
    setExpandedActivities({});
  };

  const scopeDescription = useMemo(() => {
    const parts: string[] = [];
    if (selectedProgramObj) parts.push(selectedProgramObj.nama);
    if (selectedActivityObj) parts.push(selectedActivityObj.nama_kegiatan);
    if (selectedGroupObj) parts.push(selectedGroupObj.label);
    return parts.join(' · ');
  }, [selectedProgramObj, selectedActivityObj, selectedGroupObj]);

  const exportSchedules =
    programFilter === 'semua' ? schedules : activeSchedules;

  const handleCopyWA = async () => {
    if (activeSchedules.length === 0) return;
    const text = buildWhatsAppRekap({
      tanggal: selectedDate,
      unitFilter,
      activities,
      schedules: exportSchedules,
      students,
      users,
      logsBySchedule,
      overrides,
      activityId: activityFilter,
      targetGroup: selectedGroupObj?.label,
      subjects: resolvedConfig.subjects,
      programs: resolvedConfig.programs,
    });

    try {
      await navigator.clipboard.writeText(text);
      setWaCopied(true);
      onNotify(
        scopeDescription
          ? `Rekap WhatsApp (${scopeDescription}) berhasil disalin.`
          : 'Rekap WhatsApp berhasil disalin ke papan klip.'
      );
      setTimeout(() => setWaCopied(false), 2500);
    } catch {
      // Fallback modal if browser/iframe blocks clipboard API
      setWaFallbackText(text);
    }
  };

  const handleDownloadCsv = () => {
    if (activeSchedules.length === 0) return;
    const csv = buildAttendanceCsv({
      tanggal: selectedDate,
      unitFilter,
      activities,
      schedules: exportSchedules,
      students,
      users,
      logsBySchedule,
      overrides,
      activityId: activityFilter,
      targetGroup: selectedGroupObj?.label,
    });
    const suffixParts = [selectedDate, unitFilter];
    if (selectedProgramObj) {
      suffixParts.push(slugifyFilenameSegment(selectedProgramObj.nama));
    }
    if (selectedActivityObj) {
      suffixParts.push(slugifyFilenameSegment(selectedActivityObj.nama_kegiatan));
    }
    if (selectedGroupObj) {
      suffixParts.push(slugifyFilenameSegment(selectedGroupObj.label));
    }
    downloadCsvFile(csv, `rekap-absensi-${suffixParts.join('-')}.csv`);
    onNotify(
      scopeDescription
        ? `File CSV (${scopeDescription}) tanggal ${selectedDate} berhasil diunduh.`
        : `File CSV rekap tanggal ${selectedDate} berhasil diunduh.`
    );
  };

  const handleDownloadPdf = async () => {
    if (activeSchedules.length === 0) return;
    try {
      const { downloadAdminMonitorA4Pdf } = await import(
        '../utils/pdfExportUtils'
      );
      downloadAdminMonitorA4Pdf({
        tanggal: selectedDate,
        unitFilter,
        activities,
        schedules: exportSchedules,
        students,
        users,
        logsBySchedule,
        overrides,
        activityId: activityFilter,
        targetGroup: selectedGroupObj?.label,
        adminName: currentUserName,
      });
      onNotify(
        scopeDescription
          ? `Laporan PDF A4 (${scopeDescription}) tanggal ${selectedDate} berhasil diunduh.`
          : `Laporan PDF A4 tanggal ${selectedDate} berhasil diunduh.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal membuat file PDF A4. Silakan coba lagi.'
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-emerald-700">
            {formatIndonesianDate(selectedDate)}
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 mt-0.5">
            Pantauan Absensi Admin
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Date Picker */}
          <div className="relative flex items-center">
            <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              type="date"
              max={today}
              value={selectedDate}
              onChange={(e) => {
                const val = e.target.value;
                if (!val) return;
                const currentToday = getLocalDateString();
                if (val > currentToday) {
                  onNotify('Pantauan absensi maksimal sampai hari ini (WIB).');
                  onChangeDate(currentToday);
                  return;
                }
                onChangeDate(val);
              }}
              aria-label="Pilih tanggal pantauan"
              className="min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
          </div>

          {selectedDate !== today && (
            <button
              type="button"
              onClick={() => onChangeDate(today)}
              className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
            >
              Hari Ini
            </button>
          )}

          <button
            type="button"
            onClick={onRefreshLogs}
            disabled={loadingLogs}
            aria-label="Muat ulang pantauan"
            className="min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${loadingLogs ? 'animate-spin text-emerald-700' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={handleCopyWA}
            disabled={activeSchedules.length === 0}
            className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {waCopied ? (
              <>
                <Check className="w-4 h-4" />
                Tersalin
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                Salin Rekap WA
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={activeSchedules.length === 0}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Download className="w-4 h-4 text-emerald-700" />
            Unduh CSV
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={activeSchedules.length === 0}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <FileText className="w-4 h-4 text-emerald-700" />
            Unduh PDF
          </button>
        </div>
      </div>

      {/* Interactive KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() => handleSelectStatusFilter('semua')}
          aria-pressed={statusFilter === 'semua'}
          className={`rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/30 ${
            statusFilter === 'semua'
              ? 'border-slate-400 bg-slate-50/70'
              : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500">Total Sesi Aktif</span>
            {statusFilter === 'semua' && (
              <span className="text-[10px] font-semibold text-slate-600 whitespace-nowrap">
                Semua tampil
              </span>
            )}
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {kpis.totalSessions}
          </div>
          {kpis.holidaySessions > 0 ? (
            <div className="text-[11px] text-amber-700 mt-0.5 tabular-nums">
              +{kpis.holidaySessions} sesi diliburkan
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 mt-0.5">
              Klik untuk tampilkan semua
            </div>
          )}
        </button>

        <button
          type="button"
          onClick={() =>
            handleSelectStatusFilter(
              statusFilter === 'selesai' ? 'semua' : 'selesai'
            )
          }
          aria-pressed={statusFilter === 'selesai'}
          className={`rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/30 ${
            statusFilter === 'selesai'
              ? 'border-emerald-500 bg-emerald-50/45'
              : 'border-slate-200 bg-white hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500">Sesi Selesai</span>
            {statusFilter === 'selesai' && (
              <span className="text-[10px] font-semibold text-emerald-700 whitespace-nowrap">
                Filter aktif
              </span>
            )}
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
            {kpis.completed}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {kpis.totalSessions > 0
              ? `${Math.round((kpis.completed / kpis.totalSessions) * 100)}% tercapai`
              : '0% tercapai'}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            handleSelectStatusFilter(
              statusFilter === 'belum' ? 'semua' : 'belum'
            )
          }
          aria-pressed={statusFilter === 'belum'}
          className={`rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/30 ${
            statusFilter === 'belum'
              ? 'border-amber-500 bg-amber-50/55'
              : 'border-slate-200 bg-white hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-slate-500">Belum Diisi</span>
            {statusFilter === 'belum' && (
              <span className="text-[10px] font-semibold text-amber-700 whitespace-nowrap">
                Filter aktif
              </span>
            )}
          </div>
          <div className="text-2xl font-bold text-amber-600 mt-1 tabular-nums">
            {kpis.pending}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {statusFilter === 'belum'
              ? 'Klik lagi untuk semua'
              : 'Klik untuk saring belum absen'}
          </div>
        </button>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Santri Tidak Hadir</div>
          <div className="text-2xl font-bold text-rose-600 mt-1 tabular-nums">
            {kpis.totalAbsent}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Akumulasi I / S / A
          </div>
        </div>
      </div>

      {/* Unified Filter Bar: Program + Status + Kegiatan + Kelompok (0 extra reads, synced to Screen, CSV & WA) */}
      {baseActiveSchedules.length > 0 && (
        <div className="space-y-2.5">
          {activePrograms.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => handleChangeProgramFilter('semua')}
                className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  programFilter === 'semua'
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                Semua Program
              </button>
              {activePrograms.map((prog) => {
                const active = programFilter === prog.id;
                return (
                  <button
                    key={prog.id}
                    type="button"
                    onClick={() => handleChangeProgramFilter(prog.id)}
                    className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      active
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    {prog.nama}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Filter status absensi kegiatan"
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200/70 self-start overflow-x-auto max-w-full"
            >
              {(
                [
                  {
                    id: 'semua' as const,
                    label: 'Semua',
                    count: kpis.totalSessions + kpis.holidaySessions,
                  },
                  {
                    id: 'belum' as const,
                    label: 'Belum Diabsen',
                    count: kpis.pending,
                  },
                  {
                    id: 'selesai' as const,
                    label: 'Selesai',
                    count: kpis.completed,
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
                    onClick={() => handleSelectStatusFilter(tab.id)}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                      active
                        ? tab.id === 'belum'
                          ? 'bg-white text-amber-800 shadow-xs'
                          : 'bg-white text-emerald-800 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        active
                          ? tab.id === 'belum'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                          : 'text-slate-400'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={activityFilter}
                onChange={(e) => handleChangeActivityFilter(e.target.value)}
                aria-label="Filter kegiatan untuk tampilan, CSV, dan WA"
                className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer ${
                  activityFilter !== 'semua'
                    ? 'border-emerald-500 bg-emerald-50/50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <option value="semua">
                  Semua Kegiatan ({activityOptions.length})
                </option>
                {activityOptions.map((act) => (
                  <option key={act.id} value={act.id}>
                    {act.jam_mulai} · {act.nama_kegiatan}
                  </option>
                ))}
              </select>

              <select
                value={groupFilter}
                onChange={(e) => handleChangeGroupFilter(e.target.value)}
                aria-label="Filter kelompok untuk tampilan, CSV, dan WA"
                className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer ${
                  groupFilter !== 'semua'
                    ? 'border-emerald-500 bg-emerald-50/50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <option value="semua">
                  Semua Kelompok ({groupOptions.length})
                </option>
                {groupOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {hasAnyFilter && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              {hasScopeFilter && (
                <span>
                  Cakupan tampilan, CSV &amp; WA:{' '}
                  <span className="font-semibold text-slate-800">
                    {scopeDescription}
                  </span>
                </span>
              )}
              {hasScopeFilter && statusFilter !== 'semua' && (
                <span aria-hidden="true">·</span>
              )}
              {statusFilter !== 'semua' && (
                <span className="tabular-nums">
                  {statusFilter === 'belum'
                    ? `Menampilkan ${filteredActivities.length} kegiatan belum diisi`
                    : `Menampilkan ${filteredActivities.length} kegiatan sudah terisi`}
                </span>
              )}
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="font-semibold text-emerald-700 hover:text-emerald-800 whitespace-nowrap cursor-pointer"
              >
                Reset Filter
              </button>
            </div>
          )}
        </div>
      )}

      {/* Grouped Activity Cards */}
      {groupedActivities.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {hasScopeFilter
                ? 'Tidak ada jadwal yang cocok dengan filter ini'
                : 'Tidak ada jadwal pada tanggal ini'}
            </h2>
            <p className="text-sm text-slate-500 mt-1">
              {hasScopeFilter
                ? 'Coba ubah pilihan Kegiatan atau Kelompok, atau klik Reset Filter.'
                : 'Periksa filter Unit di bagian atas atau tambahkan jadwal pada tab Data Master.'}
            </p>
          </div>
          {hasScopeFilter && (
            <button
              type="button"
              onClick={handleResetAllFilters}
              className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
            >
              Reset Filter
            </button>
          )}
        </div>
      ) : filteredActivities.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-3">
          <div
            className={`w-12 h-12 rounded-2xl mx-auto flex items-center justify-center ${
              statusFilter === 'belum'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-700'
            }`}
          >
            {statusFilter === 'belum' ? (
              <CheckCircle2 className="w-6 h-6" />
            ) : (
              <Clock className="w-6 h-6" />
            )}
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {statusFilter === 'belum'
                ? 'Semua sesi pada cakupan ini sudah terabsen'
                : 'Belum ada sesi yang selesai diisi'}
            </h2>
            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
              {statusFilter === 'belum'
                ? 'Alhamdulillah, seluruh kelompok aktif pada filter yang dipilih sudah melaporkan absensi.'
                : 'Belum ada guru yang mengirim laporan absensi pada cakupan yang dipilih.'}
            </p>
          </div>
          <div className="pt-1">
            <button
              type="button"
              onClick={() =>
                handleSelectStatusFilter(
                  statusFilter === 'selesai' ? 'belum' : 'semua'
                )
              }
              className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap cursor-pointer"
            >
              {statusFilter === 'selesai'
                ? 'Lihat yang Belum Diabsen'
                : 'Tampilkan Semua Sesi'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredActivities.map(
            ({
              activity,
              program,
              items,
              visibleItems,
              overrideBySchedule,
              override,
              activeCount,
              doneCount,
            }) => {
              const isExpanded =
                statusFilter === 'belum' || hasScopeFilter
                  ? expandedActivities[activity.id] !== false
                  : Boolean(expandedActivities[activity.id]);
              const progressPct =
                activeCount > 0
                  ? Math.min(100, Math.round((doneCount / activeCount) * 100))
                  : 0;
              const targetCategoryId =
                activity.target_category_id || activity.tipe_target;
              const categoryLabel =
                categoryMap.get(targetCategoryId)?.nama ||
                getTargetTypeLabel(activity.tipe_target);
              const isKbm = activity.mode === 'kbm';

              return (
                <section
                  key={activity.id}
                  className="rounded-2xl border border-slate-200 bg-white overflow-hidden"
                >
                  {/* Clickable Activity Header */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(activity.id, isExpanded)}
                    aria-expanded={isExpanded}
                    className="w-full px-5 py-4 text-left hover:bg-slate-50/80 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                          {activity.jam_mulai && (
                            <>
                              <span className="inline-flex items-center gap-1 font-mono font-medium text-slate-700 tabular-nums">
                                <Clock className="w-3.5 h-3.5 text-emerald-700" />
                                {activity.jam_mulai} WIB
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          {program && (
                            <>
                              <span className="font-semibold text-emerald-700">
                                {program.nama}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span>{categoryLabel}</span>
                          {isKbm && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[10px] font-semibold text-sky-800">
                              KBM
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                          <h2 className="text-base font-semibold text-slate-900">
                            {activity.nama_kegiatan}
                          </h2>
                          {override ? (
                            <span className="text-xs font-semibold text-amber-700">
                              — Diliburkan: {override.alasan}
                            </span>
                          ) : statusFilter === 'belum' ? (
                            <span className="text-sm font-semibold text-amber-700 tabular-nums">
                              — {visibleItems.length} belum diisi (dari {activeCount})
                            </span>
                          ) : (
                            <span className="text-sm font-semibold text-emerald-700 tabular-nums">
                              — {doneCount} / {activeCount} Selesai
                            </span>
                          )}
                        </div>

                        {/* Progress Bar */}
                        {!override && activeCount > 0 && (
                          <div className="pt-1.5 max-w-md">
                            <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 shrink-0">
                        {isExpanded ? (
                          <ChevronUp className="w-5 h-5" />
                        ) : (
                          <ChevronDown className="w-5 h-5" />
                        )}
                      </div>
                    </div>
                  </button>

                  {/* Expanded Group Details */}
                  {isExpanded && (
                    <div className="border-t border-slate-200 divide-y divide-slate-100 bg-slate-50/40">
                      {visibleItems.map((schedule) => {
                      const log = logsBySchedule[schedule.id];
                      const itemOverride = overrideBySchedule[schedule.id];
                      const scoped = resolveSessionAttendanceForUnitFilter({
                        students,
                        studentMap: studentById,
                        activity,
                        schedule,
                        log,
                        tanggal: selectedDate,
                        unitFilter,
                      });
                      const { roster, absentEntries, hadirCount } = scoped;
                      const subjectId = log?.subject_id || schedule.subject_id;
                      const subject = subjectId
                        ? subjectMap.get(subjectId)
                        : undefined;
                      const sessionWeight =
                        log?.jp_weight || schedule.jp_weight || 1;
                      const effectiveStart = getEffectiveScheduleStartTime(
                        schedule,
                        activity
                      );
                      const showJpBadge =
                        program?.counting_mode === 'per_jp' ||
                        sessionWeight > 1 ||
                        Boolean(schedule.jam_ke_label);
                      const journalMissing =
                        Boolean(log) &&
                        !itemOverride &&
                        isKbm &&
                        activity.mode_jurnal !== 'off' &&
                        !(log?.jurnal_materi || '').trim();
                      const refLabel =
                        program?.label_referensi?.trim() || 'Referensi';
                      const tlLabel =
                        program?.label_tindak_lanjut?.trim() || 'Tindak Lanjut';

                      return (
                        <div
                          key={schedule.id}
                          className="px-5 py-4 flex flex-col md:flex-row md:items-start justify-between gap-4"
                        >
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="text-sm font-semibold text-slate-900">
                                {schedule.target_grup}
                              </span>
                              {subject && (
                                <>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="text-xs font-semibold text-slate-800">
                                    {subject.nama_mapel}
                                  </span>
                                </>
                              )}
                              {showJpBadge && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-200/70 text-[11px] font-semibold text-slate-700 tabular-nums">
                                  {schedule.jam_ke_label
                                    ? `${schedule.jam_ke_label} · `
                                    : ''}
                                  {sessionWeight} JP
                                </span>
                              )}
                              {schedule.jam_mulai &&
                                schedule.jam_mulai !== activity.jam_mulai && (
                                  <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                                    {effectiveStart} WIB
                                  </span>
                                )}
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              {schedule.unit === 'semua' ? (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-semibold">
                                  Gabungan
                                </span>
                              ) : (
                                <span className="text-xs text-slate-500">
                                  Unit {UNIT_LABELS[schedule.unit]}
                                </span>
                              )}
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              {itemOverride ? (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                                  <CalendarOff className="w-3.5 h-3.5" />
                                  Diliburkan ({itemOverride.alasan})
                                </span>
                              ) : log ? (
                                log.pending_sync ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                                    <Clock className="w-3.5 h-3.5" />
                                    Menunggu Terkirim (Antrean)
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Selesai ({log.waktu_kirim.slice(11, 16) || log.waktu_kirim} WIB)
                                  </span>
                                )
                              ) : (
                                <span className="text-xs font-semibold text-amber-600">
                                  Belum Diisi
                                </span>
                              )}
                              {journalMissing && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-[11px] font-semibold text-amber-800">
                                  Tanpa Jurnal
                                </span>
                              )}
                            </div>

                            <div className="text-xs text-slate-600">
                              Guru terjadwal:{' '}
                              <span className="font-medium text-slate-800">
                                {getUserName(users, schedule.guru_utama_id)}
                              </span>
                            </div>

                            {log?.is_pengganti && (
                              <div className="text-xs text-sky-800 flex items-center gap-1.5">
                                <UserRoundCheck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                                <span>
                                  <strong>Pengganti oleh {getUserName(users, log.guru_pengisi_id)}</strong>
                                  {' — '}Alasan: {log.alasan_ganti}
                                </span>
                              </div>
                            )}

                            {log && (
                              <div className="pt-1 space-y-1.5">
                                <div className="text-xs text-slate-700 tabular-nums">
                                  Kehadiran:{' '}
                                  <strong className="text-emerald-700">
                                    Hadir {hadirCount}/{roster.length}
                                  </strong>
                                  {scoped.isUnitScopedCombined && (
                                    <span className="ml-1 text-[11px] font-medium text-indigo-700">
                                      (khusus {UNIT_LABELS[unitFilter]})
                                    </span>
                                  )}
                                  {' · '}
                                  <strong
                                    className={
                                      absentEntries.length > 0
                                        ? 'text-rose-700'
                                        : 'text-slate-600'
                                    }
                                  >
                                    Tidak Hadir {absentEntries.length}
                                  </strong>
                                </div>

                                {absentEntries.length > 0 && (
                                  <div className="text-xs text-slate-600 leading-relaxed">
                                    Rincian:{' '}
                                    {absentEntries.map(([sid, code], idx) => {
                                      const st = studentById.get(sid);
                                      const baseCode = extractAbsenceCode(code);
                                      const label = formatAbsenceBadgeLabel(
                                        code,
                                        sessionWeight,
                                        program?.counting_mode
                                      );
                                      const unitMarker =
                                        scoped.showStudentUnitMarker
                                          ? getShortStudentUnitLabel(st?.unit)
                                          : '';
                                      return (
                                        <span key={sid}>
                                          {idx > 0 && ', '}
                                          <span className="font-medium text-slate-800">
                                            {st ? st.nama : sid}
                                          </span>
                                          {unitMarker && (
                                            <span className="text-[11px] font-medium text-slate-500">
                                              {' '}
                                              ({unitMarker})
                                            </span>
                                          )}{' '}
                                          <span
                                            className={`font-semibold ${
                                              baseCode === 'A'
                                                ? 'text-rose-700'
                                                : baseCode === 'S'
                                                ? 'text-amber-700'
                                                : 'text-sky-700'
                                            }`}
                                          >
                                            ({label})
                                          </span>
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}

                                {log.jurnal_materi?.trim() && (
                                  <div className="rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs space-y-1">
                                    <div className="flex items-start gap-1.5 text-slate-800">
                                      <BookOpen className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                                      <div className="min-w-0">
                                        <span className="font-semibold text-slate-900">
                                          Materi:{' '}
                                        </span>
                                        <span>{log.jurnal_materi.trim()}</span>
                                      </div>
                                    </div>
                                    {(log.jurnal_referensi?.trim() ||
                                      log.jurnal_tindak_lanjut?.trim()) && (
                                      <div className="pl-5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                                        {log.jurnal_referensi?.trim() && (
                                          <span>
                                            <strong className="font-semibold text-slate-700">
                                              {refLabel}:
                                            </strong>{' '}
                                            {log.jurnal_referensi.trim()}
                                          </span>
                                        )}
                                        {log.jurnal_tindak_lanjut?.trim() && (
                                          <span>
                                            <strong className="font-semibold text-slate-700">
                                              {tlLabel}:
                                            </strong>{' '}
                                            {log.jurnal_tindak_lanjut.trim()}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {log.catatan && (
                                  <div className="text-xs text-slate-600 leading-relaxed">
                                    Catatan:{' '}
                                    <span className="text-slate-800">
                                      {log.catatan}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Right Actions & Photo Thumbnail */}
                          <div className="flex items-center gap-2.5 shrink-0">
                            {log && (log.foto_thumb || log.foto_url) && (() => {
                              const thumbSrc =
                                log.foto_thumb ||
                                deriveDriveThumbnailUrl(log.foto_url);
                              if (!thumbSrc) return null;
                              return (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onPreviewPhoto(
                                      log.foto_url || log.foto_thumb,
                                      `${activity.nama_kegiatan} · ${schedule.target_grup} (${selectedDate})`
                                    )
                                  }
                                  className="group relative w-14 h-11 rounded-lg overflow-hidden border border-slate-200 bg-slate-900 cursor-pointer shrink-0"
                                  title="Lihat foto bukti"
                                  aria-label={`Lihat foto bukti ${schedule.target_grup}`}
                                >
                                  <img
                                    src={thumbSrc}
                                    alt={`Foto bukti ${schedule.target_grup}`}
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover group-hover:opacity-85 transition-opacity"
                                  />
                                </button>
                              );
                            })()}

                            {!itemOverride && (
                              <>
                                {log && onDeleteAttendance && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setResetTarget({
                                        schedule,
                                        activity,
                                        log,
                                      })
                                    }
                                    className="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                                    title="Reset sesi ke Belum Diabsen"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    Reset
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenAttendance({
                                      schedule,
                                      activity,
                                      existingLog: log,
                                      isBadal: log ? log.is_pengganti : false,
                                    })
                                  }
                                  className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-emerald-700" />
                                  {log ? 'Edit' : 'Isi'}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  )}
                </section>
              );
            }
          )}
        </div>
      )}

      {/* Confirmation Modal for Resetting an Attendance Session */}
      {resetTarget && (() => {
        const { schedule, activity, log } = resetTarget;
        const fillerName =
          log.guru_pengisi_nama || getUserName(users, log.guru_pengisi_id);
        let alphaCount = 0;
        let izinCount = 0;
        let sakitCount = 0;
        for (const rawCode of Object.values(log.tidak_hadir || {})) {
          const code = extractAbsenceCode(rawCode);
          if (code === 'A') alphaCount++;
          else if (code === 'I') izinCount++;
          else if (code === 'S') sakitCount++;
        }
        const totalAbsent = alphaCount + izinCount + sakitCount;
        const absenceSummary =
          totalAbsent === 0
            ? 'Hadir 100% (0 tidak hadir)'
            : [
                alphaCount > 0 ? `Alpha ${alphaCount}` : '',
                izinCount > 0 ? `Izin ${izinCount}` : '',
                sakitCount > 0 ? `Sakit ${sakitCount}` : '',
              ]
                .filter(Boolean)
                .join(' · ');

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-session-modal-title"
            onClick={() => {
              if (!resetting) setResetTarget(null);
            }}
          >
            <div
              className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="reset-session-modal-title"
                      className="text-base font-bold text-slate-900"
                    >
                      Reset Absen Sesi?
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Pastikan sesi yang akan dihapus sudah sesuai.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setResetTarget(null)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  aria-label="Tutup dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-3 space-y-1.5 text-xs text-slate-700">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Kegiatan</span>
                  <span className="font-semibold text-slate-900 text-right tabular-nums">
                    {activity.jam_mulai} — {activity.nama_kegiatan}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Kelompok</span>
                  <span className="font-semibold text-slate-900 text-right">
                    {schedule.target_grup} ({UNIT_LABELS[schedule.unit]})
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Tanggal</span>
                  <span className="font-medium text-slate-800 text-right tabular-nums">
                    {formatIndonesianDate(log.tanggal)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Pengisi</span>
                  <span className="font-medium text-slate-800 text-right">
                    {fillerName}
                    {log.is_pengganti ? ' (Pengganti)' : ''}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-slate-200/80">
                  <span className="text-slate-500 shrink-0">Catatan Absen</span>
                  <span className="font-medium text-slate-800 text-right tabular-nums">
                    {absenceSummary}
                  </span>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                Status sesi ini akan kembali menjadi{' '}
                <strong className="text-slate-900">Belum Diabsen</strong> dan
                catatan ketidakhadirannya dihapus dari rekap kedisiplinan.
                {schedule.unit === 'semua'
                  ? ' Karena ini adalah sesi gabungan, reset akan menghapus catatan absen seluruh santri Putra dan Putri pada sesi ini.'
                  : ''}
                {log.foto_url && log.foto_url.startsWith('http')
                  ? ' Foto yang sudah terunggah ke Google Drive tetap tersimpan di Drive.'
                  : ''}
              </p>

              <div className="flex items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setResetTarget(null)}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs sm:text-sm whitespace-nowrap transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void handleConfirmReset()}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white font-semibold text-xs sm:text-sm whitespace-nowrap inline-flex items-center justify-center gap-2 transition-all disabled:opacity-60 cursor-pointer"
                >
                  {resetting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Mereset...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-4 h-4" />
                      <span>Ya, Reset Sesi</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Fallback WhatsApp Copy Modal if clipboard permission is blocked */}
      {waFallbackText && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Salin Teks Rekap WhatsApp
              </h3>
              <button
                type="button"
                onClick={() => setWaFallbackText(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={waFallbackText}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-mono text-slate-800 focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setWaFallbackText(null)}
                className="min-h-[44px] px-5 rounded-xl bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
