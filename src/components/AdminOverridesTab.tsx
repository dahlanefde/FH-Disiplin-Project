import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CalendarOff,
  ChevronDown,
  ChevronUp,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Activity, Program, ScheduleOverride, UnitType } from '../types';
import {
  formatIndonesianDate,
  formatShortIndonesianDate,
  getLocalDateString,
  parseLocalDate,
  UNIT_LABELS,
} from '../utils/dateUtils';
import { inferActivityProgramId } from '../utils/masterConfigUtils';

const MAX_HOLIDAY_RANGE_DAYS = 90;

interface AdminOverridesTabProps {
  programs?: Program[];
  activities: Activity[];
  overrides: ScheduleOverride[];
  onAddOverride: (data: Omit<ScheduleOverride, 'id'>) => Promise<void>;
  onAddOverridesBatch?: (
    items: Array<Omit<ScheduleOverride, 'id'>>
  ) => Promise<void>;
  onDeleteOverride: (id: string) => Promise<void>;
  onDeleteOverridesBatch?: (ids: string[]) => Promise<void>;
}

type DateInputMode = 'single' | 'range';

interface GroupedHolidayEntry {
  key: string;
  startDate: string;
  endDate: string;
  items: ScheduleOverride[];
  activity_id: string;
  program_id?: 'ALL' | string;
  unit?: 'ALL' | UnitType;
  alasan: string;
}

function enumerateLocalDates(
  startDate: string,
  endDate: string,
  maxDays = MAX_HOLIDAY_RANGE_DAYS
): { dates: string[]; exceedsLimit: boolean } {
  if (!startDate || !endDate || startDate > endDate) {
    return { dates: [], exceedsLimit: false };
  }
  const start = parseLocalDate(startDate);
  const end = parseLocalDate(endDate);
  const cursor = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate()
  );
  const dates: string[] = [];
  while (cursor <= end) {
    if (dates.length >= maxDays) {
      return { dates, exceedsLimit: true };
    }
    dates.push(getLocalDateString(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return { dates, exceedsLimit: false };
}

function isNextLocalDay(earlierDate: string, laterDate: string): boolean {
  const d = parseLocalDate(earlierDate);
  d.setDate(d.getDate() + 1);
  return getLocalDateString(d) === laterDate;
}

function buildHolidayGroups(
  overrides: ScheduleOverride[]
): GroupedHolidayEntry[] {
  if (overrides.length === 0) return [];

  // Bucket by identical scope + reason, then merge consecutive calendar days
  const buckets = new Map<string, ScheduleOverride[]>();
  for (const item of overrides) {
    const scopeKey = [
      item.activity_id,
      item.program_id || 'ALL',
      item.unit || 'ALL',
      item.alasan.trim().toLowerCase(),
    ].join('||');
    const existing = buckets.get(scopeKey);
    if (existing) {
      existing.push(item);
    } else {
      buckets.set(scopeKey, [item]);
    }
  }

  const groups: GroupedHolidayEntry[] = [];
  for (const [scopeKey, bucketItems] of buckets.entries()) {
    const asc = [...bucketItems].sort((a, b) =>
      a.tanggal.localeCompare(b.tanggal)
    );
    let currentItems: ScheduleOverride[] = [];

    const flush = () => {
      if (currentItems.length === 0) return;
      const first = currentItems[0];
      const last = currentItems[currentItems.length - 1];
      groups.push({
        key: `${scopeKey}::${first.tanggal}::${last.tanggal}`,
        startDate: first.tanggal,
        endDate: last.tanggal,
        items: [...currentItems].sort((a, b) =>
          b.tanggal.localeCompare(a.tanggal)
        ),
        activity_id: first.activity_id,
        program_id: first.program_id,
        unit: first.unit,
        alasan: first.alasan,
      });
      currentItems = [];
    };

    for (const item of asc) {
      if (currentItems.length === 0) {
        currentItems.push(item);
        continue;
      }
      const prev = currentItems[currentItems.length - 1];
      if (
        item.tanggal === prev.tanggal ||
        isNextLocalDay(prev.tanggal, item.tanggal)
      ) {
        currentItems.push(item);
      } else {
        flush();
        currentItems.push(item);
      }
    }
    flush();
  }

  return groups.sort((a, b) => {
    const endCmp = b.endDate.localeCompare(a.endDate);
    if (endCmp !== 0) return endCmp;
    return b.startDate.localeCompare(a.startDate);
  });
}

export const AdminOverridesTab: React.FC<AdminOverridesTabProps> = ({
  programs = [],
  activities,
  overrides,
  onAddOverride,
  onAddOverridesBatch,
  onDeleteOverride,
  onDeleteOverridesBatch,
}) => {
  const todayStr = useMemo(() => getLocalDateString(), []);
  const [dateMode, setDateMode] = useState<DateInputMode>('single');
  const [tanggal, setTanggal] = useState(todayStr);
  const [tanggalSelesai, setTanggalSelesai] = useState(todayStr);
  const [programId, setProgramId] = useState<'ALL' | string>('ALL');
  const [unit, setUnit] = useState<'ALL' | UnitType>('ALL');
  const [activityId, setActivityId] = useState<'ALL' | string>('ALL');
  const [alasan, setAlasan] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<
    Record<string, boolean>
  >({});

  const programMap = useMemo(
    () => new Map(programs.map((p) => [p.id, p])),
    [programs]
  );

  const filteredActivities = useMemo(() => {
    const sorted = [...activities].sort((a, b) =>
      a.jam_mulai.localeCompare(b.jam_mulai)
    );
    if (programId === 'ALL') return sorted;
    return sorted.filter((act) => inferActivityProgramId(act) === programId);
  }, [activities, programId]);

  const rangePreview = useMemo(() => {
    if (dateMode === 'single') {
      return { dates: tanggal ? [tanggal] : [], exceedsLimit: false };
    }
    return enumerateLocalDates(tanggal, tanggalSelesai, MAX_HOLIDAY_RANGE_DAYS);
  }, [dateMode, tanggal, tanggalSelesai]);

  const holidayGroups = useMemo(
    () => buildHolidayGroups(overrides),
    [overrides]
  );

  const handleStartDateChange = (nextStart: string) => {
    setTanggal(nextStart);
    setFormError(null);
    if (dateMode === 'range' && nextStart && tanggalSelesai < nextStart) {
      setTanggalSelesai(nextStart);
    }
  };

  const handleEndDateChange = (nextEnd: string) => {
    setTanggalSelesai(nextEnd);
    setFormError(null);
  };

  const handleModeChange = (nextMode: DateInputMode) => {
    setDateMode(nextMode);
    setFormError(null);
    if (nextMode === 'range' && tanggal && tanggalSelesai < tanggal) {
      setTanggalSelesai(tanggal);
    }
  };

  const handleProgramChange = (nextProgramId: string) => {
    setProgramId(nextProgramId);
    if (activityId !== 'ALL') {
      const stillMatches =
        nextProgramId === 'ALL' ||
        activities.some(
          (act) =>
            act.id === activityId &&
            inferActivityProgramId(act) === nextProgramId
        );
      if (!stillMatches) {
        setActivityId('ALL');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAlasan = alasan.trim();
    if (!tanggal || !cleanAlasan) return;

    if (dateMode === 'range') {
      if (!tanggalSelesai || tanggalSelesai < tanggal) {
        setFormError(
          'Tanggal selesai harus sama atau lebih besar dari tanggal mulai.'
        );
        return;
      }
      if (rangePreview.exceedsLimit) {
        setFormError(
          `Rentang libur maksimal ${MAX_HOLIDAY_RANGE_DAYS} hari dalam satu kali simpan.`
        );
        return;
      }
    }

    setFormError(null);
    setSaving(true);
    try {
      const targetDates = rangePreview.dates;
      if (targetDates.length === 0) return;

      if (targetDates.length === 1) {
        await onAddOverride({
          tanggal: targetDates[0],
          activity_id: activityId,
          alasan: cleanAlasan,
          program_id: programId,
          unit,
        });
      } else {
        const entries: Array<Omit<ScheduleOverride, 'id'>> = targetDates.map(
          (d) => ({
            tanggal: d,
            activity_id: activityId,
            alasan: cleanAlasan,
            program_id: programId,
            unit,
          })
        );
        if (onAddOverridesBatch) {
          await onAddOverridesBatch(entries);
        } else {
          for (const entry of entries) {
            await onAddOverride(entry);
          }
        }
      }
      setAlasan('');
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Gagal menyimpan jadwal libur.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteGroup = async (group: GroupedHolidayEntry) => {
    const ids = group.items.map((item) => item.id);
    setDeletingKey(group.key);
    try {
      if (ids.length > 1 && onDeleteOverridesBatch) {
        await onDeleteOverridesBatch(ids);
      } else {
        for (const id of ids) {
          await onDeleteOverride(id);
        }
      }
      setConfirmDeleteKey(null);
    } finally {
      setDeletingKey(null);
    }
  };

  const handleConfirmDeleteSingleItem = async (id: string) => {
    setDeletingKey(id);
    try {
      await onDeleteOverride(id);
      setConfirmDeleteKey(null);
    } finally {
      setDeletingKey(null);
    }
  };

  const toggleGroupExpand = (key: string) => {
    setExpandedGroupKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const getActivityLabel = (item: {
    activity_id: string;
    program_id?: string;
  }) => {
    if (item.activity_id === 'ALL') {
      if (item.program_id && item.program_id !== 'ALL') {
        const progName =
          programMap.get(item.program_id)?.nama || item.program_id;
        return `Semua Kegiatan (${progName})`;
      }
      return 'Semua Kegiatan (Libur Penuh)';
    }
    const act = activities.find((a) => a.id === item.activity_id);
    return act ? `${act.nama_kegiatan} (${act.jam_mulai} WIB)` : item.activity_id;
  };

  const getProgramScopeLabel = (progId?: string) => {
    if (!progId || progId === 'ALL') return 'Semua Program';
    return programMap.get(progId)?.nama || progId;
  };

  const getUnitScopeLabel = (u?: 'ALL' | UnitType) => {
    if (!u || u === 'ALL') return 'Semua Unit';
    return `Unit ${UNIT_LABELS[u]}`;
  };

  const selectedProgramName =
    programId === 'ALL'
      ? ''
      : programMap.get(programId)?.nama || programId;

  const submitDisabled =
    saving ||
    !tanggal ||
    !alasan.trim() ||
    (dateMode === 'range' &&
      (!tanggalSelesai ||
        tanggalSelesai < tanggal ||
        rangePreview.exceedsLimit ||
        rangePreview.dates.length === 0));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Jadwal Libur
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Atur libur 1 hari maupun libur panjang (rentang tanggal) untuk seluruh kegiatan atau berdasarkan program, unit (Putra/Putri), maupun kegiatan tertentu. Sesi yang diliburkan otomatis terkunci di halaman guru dan tidak mengurangi skor santri.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Form Card */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Tambah Jadwal Libur
            </h2>
            <div
              role="group"
              aria-label="Mode tanggal libur"
              className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold"
            >
              <button
                type="button"
                onClick={() => handleModeChange('single')}
                className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  dateMode === 'single'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                1 Hari
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('range')}
                className={`px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  dateMode === 'range'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Rentang Tanggal
              </button>
            </div>
          </div>

          {dateMode === 'single' ? (
            <div>
              <label
                htmlFor="override-date"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Tanggal Libur (WIB)
              </label>
              <input
                id="override-date"
                type="date"
                required
                value={tanggal}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="override-start-date"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Tanggal Mulai (WIB)
                  </label>
                  <input
                    id="override-start-date"
                    type="date"
                    required
                    value={tanggal}
                    onChange={(e) => handleStartDateChange(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label
                    htmlFor="override-end-date"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Tanggal Selesai (WIB)
                  </label>
                  <input
                    id="override-end-date"
                    type="date"
                    required
                    min={tanggal || undefined}
                    value={tanggalSelesai}
                    onChange={(e) => handleEndDateChange(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              {rangePreview.exceedsLimit ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    Rentang terlalu panjang. Maksimal {MAX_HOLIDAY_RANGE_DAYS}{' '}
                    hari per simpan.
                  </span>
                </div>
              ) : rangePreview.dates.length > 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="tabular-nums">
                    Total{' '}
                    <strong>{rangePreview.dates.length} hari</strong> (
                    {formatShortIndonesianDate(tanggal)} –{' '}
                    {formatShortIndonesianDate(tanggalSelesai)})
                  </span>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Pilih tanggal selesai yang sama atau setelah tanggal mulai.
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="override-program"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Cakupan Program
              </label>
              <select
                id="override-program"
                value={programId}
                onChange={(e) => handleProgramChange(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                <option value="ALL">Semua Program</option>
                {programs.map((prog) => (
                  <option key={prog.id} value={prog.id}>
                    {prog.nama}
                    {!prog.aktif ? ' (Nonaktif)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="override-unit"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Cakupan Unit
              </label>
              <select
                id="override-unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value as 'ALL' | UnitType)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                <option value="ALL">Putra &amp; Putri (Semua Unit)</option>
                <option value="putra">Unit Putra</option>
                <option value="putri">Unit Putri</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="override-activity"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Cakupan Kegiatan
            </label>
            <select
              id="override-activity"
              value={activityId}
              onChange={(e) => setActivityId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            >
              <option value="ALL">
                {programId === 'ALL'
                  ? 'Semua Kegiatan (Libur Penuh)'
                  : `Semua Kegiatan di ${selectedProgramName}`}
              </option>
              {filteredActivities.map((act) => (
                <option key={act.id} value={act.id}>
                  {act.jam_mulai} — {act.nama_kegiatan}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="override-reason"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Alasan Libur
            </label>
            <input
              id="override-reason"
              type="text"
              required
              value={alasan}
              onChange={(e) => setAlasan(e.target.value)}
              placeholder="Contoh: Libur Ramadan / Libur Semester / Tanggal Merah Nasional"
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
          </div>

          {formError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitDisabled}
            className="w-full min-h-[46px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {saving
              ? 'Menyimpan...'
              : dateMode === 'range' && rangePreview.dates.length > 1
              ? `Tetapkan Libur (${rangePreview.dates.length} Hari)`
              : 'Tetapkan Libur'}
          </button>
        </form>

        {/* Active Overrides List (consecutive same-scope days grouped cleanly) */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Daftar Jadwal Libur
            </h2>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              {holidayGroups.length === overrides.length
                ? `${overrides.length} hari`
                : `${holidayGroups.length} jadwal (${overrides.length} hari)`}
            </span>
          </div>

          {holidayGroups.length === 0 ? (
            <div className="p-10 text-center">
              <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
                <CalendarOff className="w-5 h-5" />
              </div>
              <p className="text-sm font-medium text-slate-800">
                Belum ada jadwal libur
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Semua kegiatan berjalan normal sesuai jadwal rutin.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {holidayGroups.map((group) => {
                const isRange = group.items.length > 1;
                const isExpanded = Boolean(expandedGroupKeys[group.key]);
                const isSpecificProgram = Boolean(
                  group.program_id && group.program_id !== 'ALL'
                );
                const isSpecificUnit = Boolean(
                  group.unit && group.unit !== 'ALL'
                );
                const programLabel = getProgramScopeLabel(group.program_id);
                const unitLabel = getUnitScopeLabel(group.unit);

                return (
                  <div key={group.key} className="px-5 py-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className="font-semibold text-amber-800 tabular-nums">
                            {isRange
                              ? `${formatShortIndonesianDate(
                                  group.startDate
                                )} – ${formatShortIndonesianDate(
                                  group.endDate
                                )}`
                              : formatIndonesianDate(group.startDate)}
                          </span>
                          {isRange && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold tabular-nums">
                              {group.items.length} hari
                            </span>
                          )}
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-medium text-slate-600">
                            {getActivityLabel(group)}
                          </span>
                        </div>

                        <p className="text-sm font-semibold text-slate-900">
                          {group.alasan}
                        </p>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
                          {!isSpecificProgram && !isSpecificUnit ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">
                              Semua Program • Semua Unit
                            </span>
                          ) : (
                            <>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md ${
                                  isSpecificProgram
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {programLabel}
                              </span>
                              <span
                                aria-hidden="true"
                                className="text-slate-300"
                              >
                                •
                              </span>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md ${
                                  isSpecificUnit
                                    ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {unitLabel}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {isRange && (
                          <button
                            type="button"
                            onClick={() => toggleGroupExpand(group.key)}
                            className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            {isExpanded ? (
                              <>
                                Tutup
                                <ChevronUp className="w-3.5 h-3.5" />
                              </>
                            ) : (
                              <>
                                Rincian
                                <ChevronDown className="w-3.5 h-3.5" />
                              </>
                            )}
                          </button>
                        )}

                        {confirmDeleteKey === group.key ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleConfirmDeleteGroup(group)}
                              disabled={deletingKey === group.key}
                              className="min-h-[38px] px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {deletingKey === group.key
                                ? 'Menghapus...'
                                : isRange
                                ? `Ya, Hapus (${group.items.length} Hari)`
                                : 'Ya, Hapus'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(null)}
                              className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium cursor-pointer"
                            >
                              Batal
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(group.key)}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {isRange ? 'Hapus Rentang' : 'Hapus'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isRange && isExpanded && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/70">
                        {group.items.map((item) => (
                          <div
                            key={item.id}
                            className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="font-medium text-slate-700 tabular-nums">
                              {formatIndonesianDate(item.tanggal)}
                            </span>
                            {confirmDeleteKey === item.id ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleConfirmDeleteSingleItem(item.id)
                                  }
                                  disabled={deletingKey === item.id}
                                  className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                                >
                                  {deletingKey === item.id
                                    ? 'Menghapus...'
                                    : 'Hapus Hari Ini'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(null)}
                                  className="px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 text-[11px] font-medium cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKey(item.id)}
                                className="px-2 py-1 rounded-md text-slate-500 hover:text-rose-700 hover:bg-rose-50 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                Hapus 1 Hari
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
