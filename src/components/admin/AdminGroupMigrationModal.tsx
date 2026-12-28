import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowRightLeft,
  CalendarClock,
  Check,
  Loader2,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  migrateMasterGroupName,
  type MigrateMasterGroupResult,
} from '../../services/dataService';
import type {
  Activity,
  GroupCategory,
  MasterDataBundle,
  Schedule,
  Student,
  UnitFilter,
} from '../../types';
import { UNIT_LABELS } from '../../utils/dateUtils';
import {
  formatTwoTierGroupValue,
  getStudentGroupValue,
  parseTwoTierGroupValue,
} from '../../utils/masterConfigUtils';

interface AdminGroupMigrationModalProps {
  bundle: MasterDataBundle;
  students: Student[];
  schedules: Schedule[];
  activities: Activity[];
  groupCategories: GroupCategory[];
  defaultUnitFilter: UnitFilter;
  onMigrated: (result: MigrateMasterGroupResult) => void;
  onClose: () => void;
}

/**
 * Smart suggestion for splitting flat class names like "Kelas 1 A", "MTs 1B", "1 A", "Ula 2 B"
 * into { tier1: "Kelas 1", tier2: "A" }.
 */
function suggestTwoTierSplit(
  raw: string,
  knownSubOptions: string[]
): { tier1: string; tier2: string } {
  const cleaned = raw.trim();
  if (!cleaned) return { tier1: '', tier2: '' };

  const parsed = parseTwoTierGroupValue(cleaned);
  if (parsed.lapis2) {
    return { tier1: parsed.lapis1, tier2: parsed.lapis2 };
  }

  // Try matching trailing space + sub-option (e.g. "Kelas 1 A", "MTs 1 Putra", "1 B")
  const subPattern = knownSubOptions
    .filter((s) => s.trim().length > 0)
    .map((s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  if (subPattern) {
    const knownMatch = cleaned.match(
      new RegExp(`^(.+?)[\\s\\-/]+(${subPattern})$`, 'i')
    );
    if (knownMatch && knownMatch[1].trim()) {
      return {
        tier1: knownMatch[1].trim(),
        tier2: knownMatch[2].trim().toUpperCase(),
      };
    }
  }

  // Fallback: trailing single letter A-F after space/dash/digit (e.g. "Kelas 1 A" or "MTs 1A")
  const spaceLetter = cleaned.match(/^(.+?)\s+([A-Fa-f])$/);
  if (spaceLetter && spaceLetter[1].trim()) {
    return {
      tier1: spaceLetter[1].trim(),
      tier2: spaceLetter[2].toUpperCase(),
    };
  }
  const dashLetter = cleaned.match(/^(.+?)-([A-Fa-f])$/);
  if (dashLetter && dashLetter[1].trim()) {
    return {
      tier1: dashLetter[1].trim(),
      tier2: dashLetter[2].toUpperCase(),
    };
  }
  const digitLetter = cleaned.match(/^(.+?\d)([A-Fa-f])$/);
  if (digitLetter && digitLetter[1].trim()) {
    return {
      tier1: digitLetter[1].trim(),
      tier2: digitLetter[2].toUpperCase(),
    };
  }

  return { tier1: cleaned, tier2: '' };
}

export const AdminGroupMigrationModal: React.FC<
  AdminGroupMigrationModalProps
> = ({
  bundle,
  students,
  schedules,
  activities,
  groupCategories,
  defaultUnitFilter,
  onMigrated,
  onClose,
}) => {
  const activeCategories = useMemo(
    () => groupCategories.filter((c) => c.aktif !== false),
    [groupCategories]
  );

  const defaultCatId = useMemo(() => {
    const twoTierCat = activeCategories.find(
      (c) => c.mode_pilih === 'single' && c.jumlah_lapis === 2
    );
    return twoTierCat?.id || activeCategories[0]?.id || 'kelas_madin';
  }, [activeCategories]);

  const [categoryId, setCategoryId] = useState<string>(defaultCatId);
  const [unitScope, setUnitScope] = useState<UnitFilter>(defaultUnitFilter);
  const [sourceValue, setSourceValue] = useState<string>('');

  // Target fields
  const [useTwoTierFormat, setUseTwoTierFormat] = useState<boolean>(true);
  const [targetTier1, setTargetTier1] = useState<string>('');
  const [targetTier2, setTargetTier2] = useState<string>('');
  const [targetFlat, setTargetFlat] = useState<string>('');

  // Options
  const [includeSchedules, setIncludeSchedules] = useState<boolean>(true);
  const [cleanOldOption, setCleanOldOption] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedCategory = useMemo(
    () =>
      activeCategories.find((c) => c.id === categoryId) || activeCategories[0],
    [activeCategories, categoryId]
  );

  const canUseTwoTier = selectedCategory?.mode_pilih !== 'multi';

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  // Sync two-tier toggle when switching category
  useEffect(() => {
    if (!selectedCategory) return;
    const isTwoTier =
      selectedCategory.mode_pilih === 'single' &&
      selectedCategory.jumlah_lapis === 2;
    setUseTwoTierFormat(isTwoTier);
    setSourceValue('');
    setTargetTier1('');
    setTargetTier2('');
    setTargetFlat('');
    setErrorMsg(null);
  }, [selectedCategory?.id]);

  // Distinct existing values currently used by students/schedules in this category + unitScope
  const sourceOptions = useMemo(() => {
    if (!selectedCategory) return [];
    const counts = new Map<
      string,
      { label: string; studentCount: number; scheduleCount: number }
    >();

    const touch = (raw: string) => {
      const clean = raw.trim();
      if (!clean || clean === '-' || clean === 'ALL') return null;
      const key = clean.toLowerCase();
      let entry = counts.get(key);
      if (!entry) {
        entry = { label: clean, studentCount: 0, scheduleCount: 0 };
        counts.set(key, entry);
      }
      return entry;
    };

    for (const s of students) {
      if (unitScope !== 'semua' && s.unit !== unitScope) continue;
      const raw = getStudentGroupValue(s, selectedCategory.id);
      const vals = Array.isArray(raw) ? raw : [raw];
      for (const v of vals) {
        const entry = touch(v);
        if (entry) entry.studentCount += 1;
      }
    }

    for (const sch of schedules) {
      const act = activityMap.get(sch.activity_id);
      const schCatId =
        sch.target_category_id || act?.target_category_id || act?.tipe_target;
      if (schCatId !== selectedCategory.id) continue;
      if (unitScope !== 'semua' && sch.unit !== unitScope) continue;
      const entry = touch(sch.target_grup);
      if (entry) entry.scheduleCount += 1;
    }

    // Also include configured options even if currently 0
    for (const opt of selectedCategory.opsi || []) {
      touch(opt);
    }

    return Array.from(counts.values())
      .filter((o) => o.studentCount > 0 || o.scheduleCount > 0)
      .sort((a, b) => a.label.localeCompare(b.label, 'id', { numeric: true }));
  }, [selectedCategory, students, schedules, activityMap, unitScope]);

  // Known tier-1 and tier-2 suggestions for the category
  const { tier1Suggestions, tier2Suggestions } = useMemo(() => {
    const t1 = new Set<string>();
    const t2 = new Set<string>(selectedCategory?.sub_opsi || ['A', 'B']);
    for (const opt of selectedCategory?.opsi || []) {
      const p = parseTwoTierGroupValue(opt);
      if (p.lapis1) t1.add(p.lapis1);
      if (p.lapis2) t2.add(p.lapis2);
    }
    for (const opt of sourceOptions) {
      const p = parseTwoTierGroupValue(opt.label);
      if (p.lapis1) t1.add(p.lapis1);
      if (p.lapis2) t2.add(p.lapis2);
    }
    return {
      tier1Suggestions: Array.from(t1).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true })
      ),
      tier2Suggestions: Array.from(t2).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true })
      ),
    };
  }, [selectedCategory, sourceOptions]);

  // Auto-fill smart suggestion when user picks a source class
  const handleSelectSource = (nextSource: string) => {
    setSourceValue(nextSource);
    setErrorMsg(null);
    if (!nextSource) {
      setTargetTier1('');
      setTargetTier2('');
      setTargetFlat('');
      return;
    }
    if (canUseTwoTier && useTwoTierFormat) {
      const suggested = suggestTwoTierSplit(nextSource, tier2Suggestions);
      setTargetTier1(suggested.tier1);
      setTargetTier2(suggested.tier2);
    } else {
      setTargetFlat(nextSource);
    }
  };

  const resolvedTargetValue = useMemo(() => {
    if (canUseTwoTier && useTwoTierFormat) {
      return formatTwoTierGroupValue(targetTier1, targetTier2);
    }
    return targetFlat.trim();
  }, [canUseTwoTier, useTwoTierFormat, targetTier1, targetTier2, targetFlat]);

  // Real-time preview of affected students & schedules
  const preview = useMemo(() => {
    if (!selectedCategory || !sourceValue.trim()) {
      return {
        matchedStudents: [] as Student[],
        matchedSchedules: [] as Schedule[],
        sharedSchedulesSkipped: 0,
      };
    }
    const sourceLower = sourceValue.trim().toLowerCase();

    const matchedStudents = students.filter((s) => {
      if (unitScope !== 'semua' && s.unit !== unitScope) return false;
      const raw = getStudentGroupValue(s, selectedCategory.id);
      const vals = Array.isArray(raw) ? raw : [raw];
      return vals.some((v) => v.trim().toLowerCase() === sourceLower);
    });

    const matchedSchedules: Schedule[] = [];
    let sharedSchedulesSkipped = 0;
    for (const sch of schedules) {
      const act = activityMap.get(sch.activity_id);
      const schCatId =
        sch.target_category_id || act?.target_category_id || act?.tipe_target;
      if (schCatId !== selectedCategory.id) continue;
      if ((sch.target_grup || '').trim().toLowerCase() !== sourceLower) continue;
      if (unitScope !== 'semua' && sch.unit !== unitScope) {
        if (sch.unit === 'semua') sharedSchedulesSkipped += 1;
        continue;
      }
      matchedSchedules.push(sch);
    }

    return { matchedStudents, matchedSchedules, sharedSchedulesSkipped };
  }, [selectedCategory, sourceValue, students, schedules, activityMap, unitScope]);

  const isSameValue =
    Boolean(sourceValue.trim()) &&
    Boolean(resolvedTargetValue) &&
    sourceValue.trim().toLowerCase() === resolvedTargetValue.toLowerCase();

  const canSubmit =
    !submitting &&
    Boolean(selectedCategory) &&
    Boolean(sourceValue.trim()) &&
    Boolean(resolvedTargetValue) &&
    !isSameValue &&
    (preview.matchedStudents.length > 0 ||
      (includeSchedules && preview.matchedSchedules.length > 0));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCategory || !canSubmit) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await migrateMasterGroupName(
        {
          categoryId: selectedCategory.id,
          sourceValue: sourceValue.trim(),
          targetValue: resolvedTargetValue,
          unitScope,
          includeSchedules,
          cleanOldOption,
          ...(canUseTwoTier && useTwoTierFormat && targetTier1.trim()
            ? {
                ensureTwoTier: {
                  tier1: targetTier1.trim(),
                  ...(targetTier2.trim() ? { tier2: targetTier2.trim() } : {}),
                },
              }
            : {}),
        },
        bundle
      );
      onMigrated(result);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Gagal memindahkan nama kelas secara massal.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-migration-title"
    >
      <div className="w-full max-w-lg max-h-[92vh] rounded-2xl border border-slate-200 bg-white shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
              <ArrowRightLeft className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="group-migration-title"
                className="text-sm sm:text-base font-bold text-slate-900 truncate"
              >
                Migrasi / Ubah Nama Kelas Massal
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                Pindahkan santri &amp; jadwal lama ke format 2 lapis tanpa
                merusak riwayat
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Tutup modal"
            className="w-8 h-8 rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form
          onSubmit={handleSubmit}
          className="p-4 sm:p-5 overflow-y-auto space-y-4"
        >
          {/* Safety Guarantee Strip */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 flex items-start gap-2 text-xs text-emerald-900">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              <strong className="font-semibold">Aman untuk data lama:</strong>{' '}
              ID santri dan ID jadwal tidak berubah, sehingga seluruh log
              absensi dan rekap bulanan lama tetap utuh.
            </span>
          </div>

          {/* Step 1: Category & Unit Scope */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="mig-category"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                1. Kategori Kelas / Kelompok
              </label>
              <select
                id="mig-category"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                disabled={submitting}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                {activeCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.nama}
                    {cat.mode_pilih === 'single' && cat.jumlah_lapis === 2
                      ? ' (2 Lapis)'
                      : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="mig-unit"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                2. Cakupan Unit
              </label>
              <select
                id="mig-unit"
                value={unitScope}
                onChange={(e) => {
                  setUnitScope(e.target.value as UnitFilter);
                  setSourceValue('');
                }}
                disabled={submitting}
                className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                <option value="semua">Semua Unit (Putra &amp; Putri)</option>
                <option value="putra">Khusus Unit Putra</option>
                <option value="putri">Khusus Unit Putri</option>
              </select>
            </div>
          </div>

          {/* Step 2: Source Class */}
          <div>
            <label
              htmlFor="mig-source"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              3. Pilih Nama Kelas Lama yang Akan Dipindahkan
            </label>
            <select
              id="mig-source"
              value={sourceValue}
              onChange={(e) => handleSelectSource(e.target.value)}
              disabled={submitting}
              className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            >
              <option value="">— Pilih kelas/kelompok asal —</option>
              {sourceOptions.map((opt) => (
                <option key={opt.label} value={opt.label}>
                  {opt.label} ({opt.studentCount} santri · {opt.scheduleCount}{' '}
                  jadwal)
                </option>
              ))}
            </select>
            {sourceOptions.length === 0 && (
              <p className="text-[11px] text-slate-500 mt-1">
                Belum ada santri atau jadwal aktif pada kategori &amp; unit ini.
              </p>
            )}
          </div>

          {/* Step 3: Target Format & Values */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                4. Tujuan Kelas Baru
              </span>
              {canUseTwoTier && (
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={useTwoTierFormat}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setUseTwoTierFormat(next);
                      if (next && sourceValue) {
                        const s = suggestTwoTierSplit(
                          sourceValue,
                          tier2Suggestions
                        );
                        setTargetTier1(s.tier1);
                        setTargetTier2(s.tier2);
                      } else if (!next && sourceValue) {
                        setTargetFlat(resolvedTargetValue || sourceValue);
                      }
                    }}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  Format 2 Lapis (Tingkat + Ruang)
                </label>
              )}
            </div>

            {canUseTwoTier && useTwoTierFormat ? (
              <div className="space-y-2">
                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-7">
                    <label
                      htmlFor="mig-tier1"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Lapis 1 (Tingkat)
                    </label>
                    <input
                      id="mig-tier1"
                      type="text"
                      list="mig-tier1-list"
                      value={targetTier1}
                      onChange={(e) => setTargetTier1(e.target.value)}
                      placeholder="Contoh: Kelas 1"
                      disabled={submitting}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                    <datalist id="mig-tier1-list">
                      {tier1Suggestions.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </div>

                  <div className="col-span-5">
                    <label
                      htmlFor="mig-tier2"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Lapis 2 (Ruang)
                    </label>
                    <input
                      id="mig-tier2"
                      type="text"
                      list="mig-tier2-list"
                      value={targetTier2}
                      onChange={(e) => setTargetTier2(e.target.value)}
                      placeholder="Contoh: A / B"
                      disabled={submitting}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                    />
                    <datalist id="mig-tier2-list">
                      {tier2Suggestions.map((sub) => (
                        <option key={sub} value={sub} />
                      ))}
                    </datalist>
                  </div>
                </div>

                {resolvedTargetValue && (
                  <div className="text-[11px] text-slate-600 flex items-center gap-1.5">
                    <span>Hasil tersimpan:</span>
                    <span className="font-mono font-semibold text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded-md">
                      {resolvedTargetValue}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label
                  htmlFor="mig-flat"
                  className="block text-[11px] font-medium text-slate-600 mb-1"
                >
                  Nama Baru
                </label>
                <input
                  id="mig-flat"
                  type="text"
                  value={targetFlat}
                  onChange={(e) => setTargetFlat(e.target.value)}
                  placeholder="Ketik nama kelompok/kelas baru..."
                  disabled={submitting}
                  className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>
            )}
          </div>

          {/* Options */}
          <div className="space-y-2">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeSchedules}
                onChange={(e) => setIncludeSchedules(e.target.checked)}
                disabled={submitting}
                className="mt-0.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span>
                <strong className="font-semibold text-slate-800">
                  Perbarui target jadwal lama otomatis
                </strong>{' '}
                — jadwal bertarget{' '}
                <span className="font-semibold">
                  {sourceValue || 'kelas lama'}
                </span>{' '}
                diubah langsung tanpa menghapus jadwal agar riwayat absensi
                tetap terhubung.
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={cleanOldOption}
                onChange={(e) => setCleanOldOption(e.target.checked)}
                disabled={submitting}
                className="mt-0.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span>
                <strong className="font-semibold text-slate-800">
                  Hapus opsi lama dari daftar pengaturan jika sudah kosong
                </strong>{' '}
                — otomatis hanya dihapus bila tidak ada lagi santri/jadwal yang
                memakainya.
              </span>
            </label>
          </div>

          {/* Live Impact Preview */}
          {sourceValue && resolvedTargetValue && (
            <div
              className={`rounded-xl border px-3.5 py-3 space-y-2 text-xs ${
                isSameValue
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              <div className="flex items-center flex-wrap gap-1.5 font-semibold text-slate-900">
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono text-[11px]">
                  {sourceValue}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 font-mono text-[11px]">
                  {resolvedTargetValue}
                </span>
                {unitScope !== 'semua' && (
                  <span className="text-[11px] font-medium text-slate-500">
                    (Unit {UNIT_LABELS[unitScope]})
                  </span>
                )}
              </div>

              {isSameValue ? (
                <p className="text-amber-800">
                  Nama tujuan masih sama dengan nama asal. Ubah Tingkat atau
                  Ruang terlebih dahulu.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-800">
                      <Users className="w-3.5 h-3.5 shrink-0" />
                      {preview.matchedStudents.length} santri akan dipindahkan
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-800">
                      <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                      {includeSchedules ? preview.matchedSchedules.length : 0}{' '}
                      jadwal akan diperbarui
                    </span>
                  </div>

                  {preview.matchedStudents.length > 0 && (
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      Santri terdampak:{' '}
                      {preview.matchedStudents
                        .slice(0, 5)
                        .map((s) => s.nama)
                        .join(', ')}
                      {preview.matchedStudents.length > 5
                        ? ` dan ${preview.matchedStudents.length - 5} santri lainnya.`
                        : '.'}
                    </p>
                  )}

                  {includeSchedules && preview.sharedSchedulesSkipped > 0 && (
                    <p className="text-[11px] text-amber-800">
                      Catatan: {preview.sharedSchedulesSkipped} jadwal gabungan
                      (Putra &amp; Putri) tidak diubah karena cakupan unit hanya{' '}
                      {UNIT_LABELS[unitScope]}. Pilih &ldquo;Semua Unit&rdquo;
                      jika ingin ikut memindahkannya.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="min-h-[42px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Memindahkan...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Pindahkan {preview.matchedStudents.length} Santri
                    {includeSchedules && preview.matchedSchedules.length > 0
                      ? ` & ${preview.matchedSchedules.length} Jadwal`
                      : ''}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
