import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FolderOpen,
  GraduationCap,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  deleteArchivedStudentPermanently,
  deletePeriodSummary,
  deleteStudentArchiveYear,
  fetchPeriodSummaries,
  fetchStudentArchives,
  purgeOldAttendanceLogsForMonth,
  restoreStudentFromArchive,
} from '../../services/dataService';
import type {
  MasterDataBundle,
  PeriodStudentSummary,
  PeriodSummaryDoc,
  PromotionOutcome,
  SelfContainedArchiveFile,
  Student,
  StudentArchiveDoc,
} from '../../types';
import {
  formatArchiveFileSlug,
  generateArchivedStudentsCsv,
  generatePeriodJournalsCsv,
  generatePeriodRecapCsv,
  validateAndParseArchiveJson,
} from '../../utils/archiveUtils';
import {
  formatAbsenceBadgeLabel,
  getProgramScoreColorClass,
} from '../../utils/attendanceUtils';
import {
  enumerateMonthKeys,
  formatIndonesianDate,
  formatIndonesianMonth,
  getMonthEndDate,
  UNIT_LABELS,
} from '../../utils/dateUtils';
import { extractAbsenceCode } from '../../utils/masterConfigUtils';

interface AdminArchiveCenterPanelProps {
  bundle: MasterDataBundle;
  onOpenCloseWizard: () => void;
  onBundleUpdated: (nextBundle: MasterDataBundle) => void;
  onNotify: (message: string) => void;
  refreshToken?: number;
}

type ArchiveSubTab = 'summaries' | 'alumni' | 'local_viewer';
type LocalViewerTab = 'rapor' | 'jurnal' | 'alumni';

function downloadTextBlob(
  filename: string,
  content: string,
  mimeType = 'text/csv;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function getOutcomeBadge(outcome: PromotionOutcome | string): {
  label: string;
  className: string;
} {
  switch (outcome) {
    case 'naik':
      return {
        label: 'Naik Kelas',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'tinggal_kelas':
      return {
        label: 'Tinggal Kelas',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'lulus_program':
      return {
        label: 'Lulus Program',
        className: 'bg-sky-50 text-sky-800 border-sky-200',
      };
    case 'lulus_arsip':
      return {
        label: 'Lulus (Alumni)',
        className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      };
    case 'boyong':
      return {
        label: 'Boyong',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    default:
      return {
        label: String(outcome || '-'),
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

export const AdminArchiveCenterPanel: React.FC<
  AdminArchiveCenterPanelProps
> = ({
  bundle,
  onOpenCloseWizard,
  onBundleUpdated,
  onNotify,
  refreshToken = 0,
}) => {
  const [activeTab, setActiveTab] = useState<ArchiveSubTab>('summaries');

  // --- A. Period Summaries state ---
  const [summaries, setSummaries] = useState<PeriodSummaryDoc[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState(false);
  const [summaryProgramFilter, setSummaryProgramFilter] = useState('semua');
  const [selectedSummaryId, setSelectedSummaryId] = useState<string | null>(
    null
  );
  const [summaryStudentSearch, setSummaryStudentSearch] = useState('');
  const [summaryOutcomeFilter, setSummaryOutcomeFilter] = useState('semua');

  // Delete period summary state
  const [deletePeriodTarget, setDeletePeriodTarget] =
    useState<PeriodSummaryDoc | null>(null);
  const [deletePeriodConfirmText, setDeletePeriodConfirmText] = useState('');
  const [deletingPeriod, setDeletingPeriod] = useState(false);

  // Purge old logs state (incremental per month — Spark Plan safe)
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeStart, setPurgeStart] = useState('');
  const [purgeEnd, setPurgeEnd] = useState('');
  const [purgeVerified, setPurgeVerified] = useState(false);
  const [confirmPurgeMonth, setConfirmPurgeMonth] = useState<string | null>(
    null
  );
  const [purgeMonthConfirmText, setPurgeMonthConfirmText] = useState('');
  const [purgingMonthKey, setPurgingMonthKey] = useState<string | null>(null);
  const [purgedMonthsMap, setPurgedMonthsMap] = useState<
    Record<string, { deletedCount: number; batches: number }>
  >({});

  // --- B. Student Archives state ---
  const [studentArchives, setStudentArchives] = useState<StudentArchiveDoc[]>(
    []
  );
  const [loadingArchives, setLoadingArchives] = useState(false);
  const [archiveYearFilter, setArchiveYearFilter] = useState('semua');
  const [archiveSearch, setArchiveSearch] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<{
    year: string;
    student: Student;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [deleteArchiveTarget, setDeleteArchiveTarget] = useState<
    | { mode: 'student'; year: string; student: Student }
    | { mode: 'year'; year: string; count: number }
    | null
  >(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingArchive, setDeletingArchive] = useState(false);

  // --- C. Local Archive Viewer state ---
  const [localArchive, setLocalArchive] =
    useState<SelfContainedArchiveFile | null>(null);
  const [localArchiveFileName, setLocalArchiveFileName] = useState('');
  const [localArchiveError, setLocalArchiveError] = useState<string | null>(
    null
  );
  const [localViewerTab, setLocalViewerTab] =
    useState<LocalViewerTab>('rapor');
  const [localSearch, setLocalSearch] = useState('');
  const [localSelectedStudentId, setLocalSelectedStudentId] = useState<
    string | null
  >(null);
  const [dragOver, setDragOver] = useState(false);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const programMap = useMemo(
    () => new Map(bundle.config.programs.map((p) => [p.id, p])),
    [bundle.config.programs]
  );

  const loadSummaries = useCallback(async (forceRefresh = false) => {
    setLoadingSummaries(true);
    try {
      const list = await fetchPeriodSummaries(undefined, { forceRefresh });
      setSummaries(list);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal memuat ringkasan periode lampau.'
      );
    } finally {
      setLoadingSummaries(false);
    }
  }, [onNotify]);

  const loadStudentArchives = useCallback(async (forceRefresh = false) => {
    setLoadingArchives(true);
    try {
      const list = await fetchStudentArchives({ forceRefresh });
      setStudentArchives(list);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Gagal memuat arsip santri alumni.'
      );
    } finally {
      setLoadingArchives(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (activeTab === 'summaries') {
      loadSummaries(refreshToken > 0);
    } else if (activeTab === 'alumni') {
      loadStudentArchives(refreshToken > 0);
    }
  }, [activeTab, refreshToken, loadSummaries, loadStudentArchives]);

  const filteredSummaries = useMemo(() => {
    return summaries.filter(
      (s) =>
        summaryProgramFilter === 'semua' ||
        s.program_id === summaryProgramFilter
    );
  }, [summaries, summaryProgramFilter]);

  const selectedSummary = useMemo(
    () => summaries.find((s) => s.period_id === selectedSummaryId) || null,
    [summaries, selectedSummaryId]
  );

  const matchedSummaryPeriod = useMemo(
    () =>
      selectedSummaryId
        ? bundle.config.academic_periods.find(
            (p) => p.id === selectedSummaryId
          ) || null
        : null,
    [bundle.config.academic_periods, selectedSummaryId]
  );
  const matchedPeriodStart = matchedSummaryPeriod?.tanggal_mulai || '';
  const matchedPeriodEnd = matchedSummaryPeriod?.tanggal_selesai || '';

  // Isi otomatis rentang tanggal pembersihan log saat detail periode dibuka
  useEffect(() => {
    if (!selectedSummaryId) {
      setPurgeOpen((prev) => (prev ? false : prev));
      setPurgeVerified((prev) => (prev ? false : prev));
      setConfirmPurgeMonth(null);
      setPurgeMonthConfirmText('');
      setPurgedMonthsMap({});
      return;
    }
    setPurgeStart((prev) =>
      prev === matchedPeriodStart ? prev : matchedPeriodStart
    );
    setPurgeEnd((prev) => (prev === matchedPeriodEnd ? prev : matchedPeriodEnd));
    setPurgeVerified((prev) => (prev ? false : prev));
    setConfirmPurgeMonth(null);
    setPurgeMonthConfirmText('');
    setPurgedMonthsMap({});
    setPurgeOpen((prev) => (prev ? false : prev));
  }, [selectedSummaryId, matchedPeriodStart, matchedPeriodEnd]);

  const purgeMonthKeys = useMemo(() => {
    if (!purgeStart || !purgeEnd || purgeStart > purgeEnd) return [];
    return enumerateMonthKeys(purgeStart, purgeEnd);
  }, [purgeStart, purgeEnd]);

  const selectedSummaryStudents = useMemo<PeriodStudentSummary[]>(() => {
    if (!selectedSummary) return [];
    const q = summaryStudentSearch.trim().toLowerCase();
    return Object.values(selectedSummary.students || {})
      .filter((item) => {
        if (
          summaryOutcomeFilter !== 'semua' &&
          item.hasil_kenaikan !== summaryOutcomeFilter
        ) {
          return false;
        }
        if (q) {
          const hay =
            `${item.nama} ${item.nis_saat_itu} ${item.grup_saat_itu}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const sA = a.skor_akhir ?? -1;
        const sB = b.skor_akhir ?? -1;
        if (sB !== sA) return sB - sA;
        return a.nama.localeCompare(b.nama, 'id');
      });
  }, [selectedSummary, summaryStudentSearch, summaryOutcomeFilter]);

  const handleConfirmDeletePeriod = async () => {
    if (!deletePeriodTarget) return;
    if (deletePeriodConfirmText.trim().toUpperCase() !== 'HAPUS') return;

    setDeletingPeriod(true);
    try {
      await deletePeriodSummary(deletePeriodTarget.period_id);
      setSummaries((prev) =>
        prev.filter((item) => item.period_id !== deletePeriodTarget.period_id)
      );
      if (selectedSummaryId === deletePeriodTarget.period_id) {
        setSelectedSummaryId(null);
      }
      onNotify(
        `Arsip periode "${deletePeriodTarget.nama_periode || deletePeriodTarget.period_id}" berhasil dihapus permanen dari aplikasi & Portal Wali.`
      );
      setDeletePeriodTarget(null);
      setDeletePeriodConfirmText('');
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal menghapus arsip ringkasan periode.'
      );
    } finally {
      setDeletingPeriod(false);
    }
  };

  const handlePurgeLogsForMonth = async (monthKey: string) => {
    if (!selectedSummary) return;
    if (!purgeVerified) {
      onNotify('Centang verifikasi cadangan Google Drive terlebih dahulu.');
      return;
    }
    if (purgeMonthConfirmText.trim().toUpperCase() !== 'HAPUS') return;

    setPurgingMonthKey(monthKey);
    try {
      const res = await purgeOldAttendanceLogsForMonth(
        monthKey,
        selectedSummary.program_id,
        {
          activities: bundle.activities,
          schedules: bundle.schedules,
          clampStartDate: purgeStart || undefined,
          clampEndDate: purgeEnd || undefined,
        }
      );
      setPurgedMonthsMap((prev) => ({
        ...prev,
        [monthKey]: {
          deletedCount: res.deletedCount,
          batches: res.batches,
        },
      }));
      setConfirmPurgeMonth(null);
      setPurgeMonthConfirmText('');
      onNotify(
        res.deletedCount > 0
          ? `Bulan ${formatIndonesianMonth(monthKey)}: berhasil membersihkan ${res.deletedCount} log harian (${res.batches} batch). Rapor terbeku tetap aman.`
          : `Bulan ${formatIndonesianMonth(monthKey)}: tidak ditemukan log harian yang perlu dihapus untuk program ini.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : `Gagal membersihkan log harian bulan ${formatIndonesianMonth(monthKey)}.`
      );
    } finally {
      setPurgingMonthKey(null);
    }
  };

  // --- B. Alumni flattened list ---
  const filteredArchivedRows = useMemo(() => {
    const q = archiveSearch.trim().toLowerCase();
    const rows: Array<{ year: string; student: Student }> = [];
    for (const docItem of studentArchives) {
      if (archiveYearFilter !== 'semua' && docItem.year !== archiveYearFilter) {
        continue;
      }
      for (const s of docItem.items || []) {
        if (q) {
          const hay =
            `${s.nama} ${s.nis} ${s.nis_lama || ''} ${s.alasan_nonaktif || ''}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        rows.push({ year: docItem.year, student: s });
      }
    }
    return rows;
  }, [studentArchives, archiveYearFilter, archiveSearch]);

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const nextBundle = await restoreStudentFromArchive(
        restoreTarget.year,
        restoreTarget.student.id,
        bundle
      );
      onBundleUpdated(nextBundle);
      await loadStudentArchives(true);
      onNotify(
        `Santri "${restoreTarget.student.nama}" berhasil dipulihkan kembali ke daftar aktif.`
      );
      setRestoreTarget(null);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal memulihkan santri dari arsip.'
      );
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDeleteArchive = async () => {
    if (!deleteArchiveTarget) return;
    if (deleteConfirmText.trim().toUpperCase() !== 'HAPUS') return;

    setDeletingArchive(true);
    try {
      if (deleteArchiveTarget.mode === 'student') {
        const { year, student } = deleteArchiveTarget;
        await deleteArchivedStudentPermanently(year, student.id);
        setStudentArchives((prev) =>
          prev
            .map((docItem) =>
              docItem.year === year
                ? {
                    ...docItem,
                    items: docItem.items.filter((s) => s.id !== student.id),
                  }
                : docItem
            )
            .filter((docItem) => docItem.items.length > 0)
        );
        if (
          archiveYearFilter === year &&
          (studentArchives.find((d) => d.year === year)?.items.length || 0) <= 1
        ) {
          setArchiveYearFilter('semua');
        }
        onNotify(
          `Data arsip "${student.nama}" berhasil dihapus permanen dari aplikasi.`
        );
      } else {
        const { year, count } = deleteArchiveTarget;
        await deleteStudentArchiveYear(year);
        setStudentArchives((prev) =>
          prev.filter((docItem) => docItem.year !== year)
        );
        setArchiveYearFilter('semua');
        onNotify(
          `Seluruh arsip tahun ${year} (${count} santri) berhasil dihapus permanen dari aplikasi.`
        );
      }
      setDeleteArchiveTarget(null);
      setDeleteConfirmText('');
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Gagal menghapus permanen data arsip.'
      );
    } finally {
      setDeletingArchive(false);
    }
  };

  // --- C. Local Archive JSON handling ---
  const handleLoadJsonFile = async (file: File) => {
    setLocalArchiveError(null);
    try {
      const text = await file.text();
      const parsed = validateAndParseArchiveJson(text);
      if (!parsed.ok) {
        setLocalArchive(null);
        setLocalArchiveFileName('');
        setLocalArchiveError(parsed.error);
        return;
      }
      setLocalArchive(parsed.data);
      setLocalArchiveFileName(file.name);
      setLocalViewerTab('rapor');
      setLocalSearch('');
      setLocalSelectedStudentId(null);
      onNotify(`Arsip "${parsed.data.period.nama}" berhasil dimuat secara lokal (0 read Firestore).`);
    } catch {
      setLocalArchiveError('Gagal membaca file JSON dari perangkat.');
    }
  };

  // Derived lookups strictly from localArchive.snapshot_master
  const localDerived = useMemo(() => {
    if (!localArchive) return null;
    const sm = localArchive.snapshot_master;
    const actMap = new Map(sm.activities.map((a) => [a.id, a]));
    const schMap = new Map(sm.schedules.map((s) => [s.id, s]));
    const subMap = new Map(sm.subjects.map((s) => [s.id, s]));
    const usrMap = new Map(sm.users.map((u) => [u.uid, u]));

    const raporRows = Object.values(localArchive.summary.students || {}).sort(
      (a, b) => {
        const sA = a.skor_akhir ?? -1;
        const sB = b.skor_akhir ?? -1;
        if (sB !== sA) return sB - sA;
        return a.nama.localeCompare(b.nama, 'id');
      }
    );

    // Flatten journals + rekap JP guru
    interface LocalJournalFlat {
      id: string;
      tanggal: string;
      unit: string;
      grup: string;
      mapel: string;
      guru: string;
      guruId: string;
      badal: boolean;
      jp: number;
      materi: string;
      ref: string;
      tl: string;
      internal: string;
    }

    const journalRows: LocalJournalFlat[] = [];
    const teacherRecapMap = new Map<
      string,
      { guruId: string; nama: string; sesi: number; badal: number; totalJp: number }
    >();

    for (const jDoc of Object.values(localArchive.monthly_journals || {})) {
      if (!jDoc?.entries) continue;
      for (const [entryId, entry] of Object.entries(jDoc.entries)) {
        const sch = schMap.get(entry.s);
        const act = actMap.get(entry.a);
        const subId = entry.sub || sch?.subject_id;
        const sub = subId ? subMap.get(subId) : undefined;
        const guruNama = entry.gn || usrMap.get(entry.g)?.nama || entry.g || '-';
        const jpVal = Number.isFinite(Number(entry.w)) ? Number(entry.w) : 1;

        journalRows.push({
          id: `${jDoc.month}_${entryId}`,
          tanggal: entry.t,
          unit: jDoc.unit || sch?.unit || '-',
          grup: entry.grup || sch?.target_grup || '-',
          mapel: sub?.nama_mapel || act?.nama_kegiatan || entry.a,
          guru: guruNama,
          guruId: entry.g,
          badal: Boolean(entry.badal),
          jp: jpVal,
          materi: entry.materi || '',
          ref: entry.ref || '',
          tl: entry.tl || '',
          internal: entry.internal || '',
        });

        const prevTeacher = teacherRecapMap.get(entry.g) || {
          guruId: entry.g,
          nama: guruNama,
          sesi: 0,
          badal: 0,
          totalJp: 0,
        };
        prevTeacher.sesi += 1;
        if (entry.badal) prevTeacher.badal += 1;
        prevTeacher.totalJp += jpVal;
        teacherRecapMap.set(entry.g, prevTeacher);
      }
    }

    journalRows.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
    const teacherRecapList = Array.from(teacherRecapMap.values()).sort(
      (a, b) => b.totalJp - a.totalJp
    );

    return {
      actMap,
      schMap,
      subMap,
      usrMap,
      raporRows,
      journalRows,
      teacherRecapList,
    };
  }, [localArchive]);

  // Ekstrak detail ketidakhadiran 1 santri dari monthly_recaps di dalam JSON lokal
  const localStudentAbsences = useMemo(() => {
    if (!localArchive || !localDerived || !localSelectedStudentId) return [];
    const items: Array<{
      id: string;
      tanggal: string;
      kegiatan: string;
      mapel?: string;
      guru: string;
      badge: string;
      code: 'S' | 'I' | 'A';
    }> = [];

    for (const recapDoc of Object.values(localArchive.monthly_recaps || {})) {
      if (!recapDoc?.logs) continue;
      for (const [logId, entry] of Object.entries(recapDoc.logs)) {
        const rawAbs = entry.n?.[localSelectedStudentId];
        if (!rawAbs) continue;
        const code = extractAbsenceCode(rawAbs);
        if (!code) continue;
        const sch = localDerived.schMap.get(entry.s);
        const act = localDerived.actMap.get(entry.a);
        const sub = sch?.subject_id
          ? localDerived.subMap.get(sch.subject_id)
          : undefined;
        const guru = sch?.guru_utama_id
          ? localDerived.usrMap.get(sch.guru_utama_id)?.nama || sch.guru_utama_id
          : '-';
        const weight = entry.w || sch?.jp_weight || 1;
        items.push({
          id: logId,
          tanggal: entry.t,
          kegiatan: act?.nama_kegiatan || entry.a,
          mapel: sub?.nama_mapel,
          guru,
          badge: formatAbsenceBadgeLabel(
            rawAbs,
            weight,
            localArchive.program.counting_mode || 'per_kegiatan'
          ),
          code,
        });
      }
    }

    return items.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }, [localArchive, localDerived, localSelectedStudentId]);

  return (
    <div className="space-y-5">
      {/* Banner Utama Tutup Periode & Pusat Arsip */}
      <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/90 via-white to-slate-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800">
            <GraduationCap className="w-4 h-4" />
            <span>Siklus Lintas Tahun Ajaran &amp; Arsip Mandiri</span>
          </div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Tutup Periode, Kenaikan Kelas &amp; Pusat Arsip
          </h2>
          <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
            Jalankan tutup tahun ajaran terpisah per lembaga (Madin Hijriah / Sekolah Formal Masehi), arsipkan santri lulus atau boyong, serta buka kembali kapsul arsip JSON lama tanpa memakai kuota Firestore.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenCloseWizard}
          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs shrink-0 cursor-pointer"
        >
          <GraduationCap className="w-4 h-4" />
          <span>Mulai Tutup Periode</span>
        </button>
      </section>

      {/* Sub-Navigasi 3 Bagian Pusat Arsip */}
      <div
        role="tablist"
        aria-label="Bagian Pusat Arsip"
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-200/70"
      >
        {(
          [
            {
              id: 'summaries',
              label: 'Ringkasan Periode Lampau',
              icon: Archive,
            },
            {
              id: 'alumni',
              label: 'Arsip Alumni & Boyong',
              icon: Users,
            },
            {
              id: 'local_viewer',
              label: 'Penampil Arsip Lokal (0 Kuota)',
              icon: HardDrive,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                active
                  ? 'bg-white text-emerald-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ============================================================
          TAB A: RINGKASAN PERIODE LAMPAU (period_summaries)
         ============================================================ */}
      {activeTab === 'summaries' && (
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          {!selectedSummary ? (
            <>
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Daftar Periode yang Sudah Ditutup
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Rapor &amp; kelas setiap periode dibekukan permanen — klik salah satu untuk melihat rincian.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={summaryProgramFilter}
                    onChange={(e) => setSummaryProgramFilter(e.target.value)}
                    className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800"
                  >
                    <option value="semua">Semua Program</option>
                    {bundle.config.programs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nama}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => loadSummaries(true)}
                    disabled={loadingSummaries}
                    className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${loadingSummaries ? 'animate-spin' : ''}`}
                    />
                    <span>Segarkan</span>
                  </button>
                </div>
              </div>

              <div className="p-5">
                {loadingSummaries && summaries.length === 0 ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                    <span>Memuat ringkasan periode...</span>
                  </div>
                ) : filteredSummaries.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-200 py-10 px-4 text-center space-y-2">
                    <Archive className="w-8 h-8 text-slate-300 mx-auto" />
                    <div className="text-sm font-semibold text-slate-700">
                      Belum Ada Periode yang Ditutup
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Gunakan tombol <strong>Mulai Tutup Periode</strong> di atas saat akhir tahun ajaran untuk membekukan rapor dan memproses kenaikan kelas.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {filteredSummaries.map((item) => {
                      const prog = programMap.get(item.program_id);
                      const studentCount = Object.keys(item.students || {}).length;
                      return (
                        <div
                          key={item.period_id}
                          className="rounded-xl border border-slate-200 hover:border-emerald-300 bg-white p-4 transition-all flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-emerald-700">
                                {prog?.nama || item.program_id}
                              </span>
                              <span className="text-[11px] text-slate-400 font-mono">
                                {item.closed_at?.slice(0, 10) || '-'}
                              </span>
                            </div>
                            <h4 className="text-base font-bold text-slate-900">
                              {item.nama_periode || item.period_id}
                            </h4>
                            <p className="text-xs text-slate-500 tabular-nums">
                              {studentCount} santri tercatat dalam rapor terbeku
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSummaryId(item.period_id);
                                setSummaryStudentSearch('');
                                setSummaryOutcomeFilter('semua');
                              }}
                              className="min-h-[36px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                            >
                              Buka Rapor Periode
                            </button>
                            <div className="flex items-center gap-1.5">
                              {item.drive_archive_url && (
                                <a
                                  href={item.drive_archive_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[36px] px-2.5 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-semibold inline-flex items-center gap-1"
                                >
                                  <span>Drive</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const csv = generatePeriodRecapCsv(item);
                                  const slug = formatArchiveFileSlug(
                                    `${item.nama_periode || item.period_id}_${prog?.nama || item.program_id}`
                                  );
                                  downloadTextBlob(`Rapor_${slug}.csv`, csv);
                                }}
                                className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                                title="Ekspor ulang ke CSV"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>CSV</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeletePeriodTarget(item);
                                  setDeletePeriodConfirmText('');
                                }}
                                className="min-h-[36px] px-2.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                                title="Hapus arsip periode ini dari aplikasi & Portal Wali"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Hapus Arsip Periode</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* DETAIL 1 PERIODE TERTUTUP */
            <div className="p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedSummaryId(null)}
                    className="min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-600 cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div>
                    <div className="text-xs font-semibold text-emerald-700">
                      {programMap.get(selectedSummary.program_id)?.nama ||
                        selectedSummary.program_id}
                    </div>
                    <h3 className="text-base font-bold text-slate-900">
                      Rapor Terbeku: {selectedSummary.nama_periode || selectedSummary.period_id}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Ditutup pada {selectedSummary.closed_at || '-'} ·{' '}
                      {Object.keys(selectedSummary.students || {}).length} santri
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedSummary.drive_archive_url && (
                    <a
                      href={selectedSummary.drive_archive_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[38px] px-3 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 text-xs font-semibold text-sky-800 inline-flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Buka Folder Drive</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const csv = generatePeriodRecapCsv(selectedSummary);
                      const slug = formatArchiveFileSlug(
                        `${selectedSummary.nama_periode || selectedSummary.period_id}_${selectedSummary.program_id}`
                      );
                      downloadTextBlob(`Rapor_${slug}.csv`, csv);
                      onNotify('File CSV rapor periode berhasil diunduh.');
                    }}
                    className="min-h-[38px] px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Ekspor Ulang CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeletePeriodTarget(selectedSummary);
                      setDeletePeriodConfirmText('');
                    }}
                    className="min-h-[38px] px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Arsip Periode</span>
                  </button>
                </div>
              </div>

              {/* Filter tabel rapor */}
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={summaryStudentSearch}
                    onChange={(e) => setSummaryStudentSearch(e.target.value)}
                    placeholder="Cari nama, NIS, atau kelas saat itu..."
                    className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                  />
                </div>
                <select
                  value={summaryOutcomeFilter}
                  onChange={(e) => setSummaryOutcomeFilter(e.target.value)}
                  className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800"
                >
                  <option value="semua">Semua Hasil Kenaikan</option>
                  <option value="naik">Naik Kelas</option>
                  <option value="tinggal_kelas">Tinggal Kelas</option>
                  <option value="lulus_program">Lulus Program</option>
                  <option value="lulus_arsip">Lulus (Alumni)</option>
                  <option value="boyong">Boyong</option>
                </select>
              </div>

              {/* Tabel Rapor Terbeku */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2.5 px-3 font-semibold">#</th>
                      <th className="py-2.5 px-3 font-semibold">Santri &amp; NIS</th>
                      <th className="py-2.5 px-3 font-semibold">Kelas Saat Itu</th>
                      <th className="py-2.5 px-3 font-semibold">Hasil</th>
                      <th className="py-2.5 px-3 font-semibold text-right">H / S / I / A</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Skor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedSummaryStudents.map((st, idx) => {
                      const badge = getOutcomeBadge(st.hasil_kenaikan);
                      const scoreColor = getProgramScoreColorClass(st.skor_akhir);
                      return (
                        <tr key={st.student_id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 text-slate-400 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900">
                              {st.nama}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              {st.nis_saat_itu} · {UNIT_LABELS[st.unit]}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-800">
                            {st.grup_saat_itu}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                            {formatNum(st.hadir)} / {formatNum(st.sakit)} /{' '}
                            {formatNum(st.izin)} /{' '}
                            <strong
                              className={st.alfa > 0 ? 'text-rose-700' : ''}
                            >
                              {formatNum(st.alfa)}
                            </strong>{' '}
                            <span className="text-[10px] text-slate-400">
                              {st.satuan}
                            </span>
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-bold tabular-nums ${scoreColor}`}
                          >
                            {st.skor_akhir === null
                              ? '—'
                              : st.skor_akhir.toFixed(1)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Kotak Lipat Pembersihan Log Harian Lama (Bertahap per Bulan — Aman Kuota Spark) */}
              <div className="rounded-2xl border border-rose-200 bg-rose-50/40 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setPurgeOpen((prev) => !prev)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-rose-50"
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-rose-900">
                    <Trash2 className="w-4 h-4 text-rose-700 shrink-0" />
                    <span>
                      Pembersihan Log Harian Lama — Bertahap per Bulan (Opsional)
                    </span>
                  </div>
                  {purgeOpen ? (
                    <ChevronUp className="w-4 h-4 text-rose-700" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-rose-700" />
                  )}
                </button>

                {purgeOpen && (
                  <div className="px-4 pb-4 pt-2 border-t border-rose-200/80 space-y-3">
                    <div className="rounded-xl bg-white border border-rose-200 p-3 text-xs text-rose-900 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <p className="leading-relaxed">
                        <strong>Pembersihan Aman Kuota Spark:</strong> Penghapusan dokumen log harian mentah (<code className="font-mono">attendance_logs</code>) dilakukan <strong>satu bulan per satu bulan</strong> (batch maks 400 dokumen) agar tidak menabrak batas harian 50.000 read / 20.000 delete Firebase Spark Plan. <strong>Rapor terbeku ini tetap aman.</strong> Jalankan hanya setelah cadangan arsip JSON &amp; CSV di Google Drive / komputer lokal terverifikasi.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-semibold text-rose-950">
                          Tanggal Mulai Periode Log
                        </label>
                        <input
                          type="date"
                          value={purgeStart}
                          onChange={(e) => {
                            setPurgeStart(e.target.value);
                            setConfirmPurgeMonth(null);
                            setPurgeMonthConfirmText('');
                          }}
                          className="w-full min-h-[40px] rounded-xl border border-rose-300 bg-white px-3 text-xs text-slate-900"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-semibold text-rose-950">
                          Tanggal Selesai Periode Log
                        </label>
                        <input
                          type="date"
                          value={purgeEnd}
                          onChange={(e) => {
                            setPurgeEnd(e.target.value);
                            setConfirmPurgeMonth(null);
                            setPurgeMonthConfirmText('');
                          }}
                          className="w-full min-h-[40px] rounded-xl border border-rose-300 bg-white px-3 text-xs text-slate-900"
                        />
                      </div>
                    </div>

                    <label className="flex items-start gap-2 text-xs text-rose-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={purgeVerified}
                        onChange={(e) => setPurgeVerified(e.target.checked)}
                        className="mt-0.5 rounded border-rose-400 text-rose-700"
                      />
                      <span>
                        Saya telah memeriksa dan memastikan cadangan arsip Google Drive / file lokal periode ini sudah tersimpan aman.
                      </span>
                    </label>

                    {purgeMonthKeys.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-rose-200 bg-white/70 px-3.5 py-4 text-xs text-rose-800 text-center">
                        Isi rentang tanggal mulai dan selesai periode yang valid untuk menampilkan daftar bulan yang dapat dibersihkan satu per satu.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-rose-950">
                          <span>
                            Daftar Bulan dalam Periode ({purgeMonthKeys.length} bulan)
                          </span>
                          <span className="tabular-nums text-rose-700">
                            {
                              purgeMonthKeys.filter((mk) => Boolean(purgedMonthsMap[mk]))
                                .length
                            }{' '}
                            / {purgeMonthKeys.length} dibersihkan sesi ini
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {purgeMonthKeys.map((mk) => {
                            const monthStart =
                              purgeStart > `${mk}-01` ? purgeStart : `${mk}-01`;
                            const fullEnd = getMonthEndDate(mk);
                            const monthEnd =
                              purgeEnd < fullEnd ? purgeEnd : fullEnd;
                            const purgedInfo = purgedMonthsMap[mk];
                            const isConfirming = confirmPurgeMonth === mk;
                            const isPurgingThis = purgingMonthKey === mk;

                            return (
                              <div
                                key={mk}
                                className={`rounded-xl border p-3 bg-white space-y-2 ${
                                  purgedInfo
                                    ? 'border-emerald-200 bg-emerald-50/40'
                                    : isConfirming
                                      ? 'border-rose-400 ring-1 ring-rose-300'
                                      : 'border-rose-200/80'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold text-slate-900">
                                      {formatIndonesianMonth(mk)}
                                    </div>
                                    <div className="text-[11px] text-slate-500 font-mono">
                                      {monthStart} s.d. {monthEnd}
                                    </div>
                                  </div>

                                  {purgedInfo ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 text-[11px] font-semibold shrink-0">
                                      <CheckCircle2 className="w-3 h-3" />
                                      <span>
                                        {purgedInfo.deletedCount > 0
                                          ? `${purgedInfo.deletedCount} dihapus`
                                          : 'Sudah bersih'}
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 text-slate-600 text-[11px] font-medium shrink-0">
                                      Belum dibersihkan
                                    </span>
                                  )}
                                </div>

                                {isConfirming ? (
                                  <div className="pt-2 border-t border-rose-100 space-y-2">
                                    <label className="block text-[11px] font-semibold text-rose-950">
                                      Ketik{' '}
                                      <code className="font-mono px-1 bg-rose-50 rounded border border-rose-200">
                                        HAPUS
                                      </code>{' '}
                                      untuk menghapus log {formatIndonesianMonth(mk)}:
                                    </label>
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        value={purgeMonthConfirmText}
                                        onChange={(e) =>
                                          setPurgeMonthConfirmText(e.target.value)
                                        }
                                        placeholder="HAPUS"
                                        autoFocus
                                        className="flex-1 min-h-[36px] rounded-lg border border-rose-300 bg-white px-2.5 text-xs text-slate-900"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handlePurgeLogsForMonth(mk)}
                                        disabled={
                                          isPurgingThis ||
                                          purgingMonthKey !== null ||
                                          !purgeVerified ||
                                          purgeMonthConfirmText.trim().toUpperCase() !==
                                            'HAPUS'
                                        }
                                        className="min-h-[36px] px-3 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 shrink-0"
                                      >
                                        {isPurgingThis ? (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                          <Trash2 className="w-3.5 h-3.5" />
                                        )}
                                        <span>Konfirmasi</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setConfirmPurgeMonth(null);
                                          setPurgeMonthConfirmText('');
                                        }}
                                        disabled={isPurgingThis}
                                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 cursor-pointer shrink-0"
                                      >
                                        Batal
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex justify-end">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmPurgeMonth(mk);
                                        setPurgeMonthConfirmText('');
                                      }}
                                      disabled={!purgeVerified || purgingMonthKey !== null}
                                      className="min-h-[34px] px-3 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>
                                        {purgedInfo
                                          ? 'Cek & Bersihkan Ulang'
                                          : 'Hapus Log Bulan Ini'}
                                      </span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ============================================================
          TAB B: ARSIP ALUMNI & SANTRI BOYONG (student_archives)
         ============================================================ */}
      {activeTab === 'alumni' && (
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Arsip Alumni &amp; Santri Boyong
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Santri yang lulus atau boyong dipisahkan dari daftar aktif agar bundel harian tetap ringan, namun bisa dipulihkan kapan saja.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const list = filteredArchivedRows.map((r) => r.student);
                  if (list.length === 0) {
                    onNotify('Tidak ada data santri arsip untuk diekspor.');
                    return;
                  }
                  const csv = generateArchivedStudentsCsv(
                    list,
                    archiveYearFilter === 'semua'
                      ? 'Semua Tahun'
                      : archiveYearFilter
                  );
                  downloadTextBlob(
                    `Arsip_Alumni_Boyong_${archiveYearFilter}.csv`,
                    csv
                  );
                }}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor CSV</span>
              </button>
              <button
                type="button"
                onClick={() => loadStudentArchives(true)}
                disabled={loadingArchives}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingArchives ? 'animate-spin' : ''}`}
                />
                <span>Segarkan</span>
              </button>
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={archiveSearch}
                  onChange={(e) => setArchiveSearch(e.target.value)}
                  placeholder="Cari nama, NIS, NIS lama, atau alasan keluar..."
                  className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                />
              </div>
              <select
                value={archiveYearFilter}
                onChange={(e) => setArchiveYearFilter(e.target.value)}
                className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800"
              >
                <option value="semua">
                  Semua Tahun ({studentArchives.reduce((s, d) => s + d.items.length, 0)})
                </option>
                {studentArchives.map((d) => (
                  <option key={d.year} value={d.year}>
                    Tahun {d.year} ({d.items.length} santri)
                  </option>
                ))}
              </select>
              {archiveYearFilter !== 'semua' &&
                (() => {
                  const activeYearDoc = studentArchives.find(
                    (d) => d.year === archiveYearFilter
                  );
                  if (!activeYearDoc) return null;
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteConfirmText('');
                        setDeleteArchiveTarget({
                          mode: 'year',
                          year: activeYearDoc.year,
                          count: activeYearDoc.items.length,
                        });
                      }}
                      className="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Hapus Arsip Tahun {activeYearDoc.year}</span>
                    </button>
                  );
                })()}
            </div>

            {loadingArchives && studentArchives.length === 0 ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                <span>Memuat arsip santri alumni...</span>
              </div>
            ) : filteredArchivedRows.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 py-10 px-4 text-center text-xs text-slate-500">
                Belum ada santri di dalam arsip alumni / boyong yang sesuai filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredArchivedRows.map(({ year, student }) => {
                  const historyEntries = Object.entries(
                    student.riwayat_periode || {}
                  );
                  const isBoyong = student.status === 'boyong';
                  return (
                    <div
                      key={`${year}-${student.id}`}
                      className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {student.nama}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                              isBoyong
                                ? 'bg-rose-50 text-rose-800 border-rose-200'
                                : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                            }`}
                          >
                            {isBoyong ? 'Boyong' : 'Lulus'} · {year}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {UNIT_LABELS[student.unit]}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                          <span className="font-mono">NIS: {student.nis}</span>
                          {student.nis_lama && (
                            <span className="font-mono text-slate-500">
                              NIS Lama: {student.nis_lama}
                            </span>
                          )}
                          {student.tanggal_nonaktif && (
                            <span>Keluar: {student.tanggal_nonaktif}</span>
                          )}
                        </div>
                        {student.alasan_nonaktif && (
                          <div className="text-xs text-slate-500">
                            Alasan: {student.alasan_nonaktif}
                          </div>
                        )}
                        {historyEntries.length > 0 && (
                          <div className="text-[11px] text-slate-500 pt-0.5">
                            Riwayat:{' '}
                            {historyEntries
                              .map(([pid, info]) => `${pid} (${info.grup})`)
                              .join(' · ')}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setRestoreTarget({ year, student })}
                          className="min-h-[38px] px-3.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <ArchiveRestore className="w-3.5 h-3.5" />
                          <span>Pulihkan ke Santri Aktif</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteConfirmText('');
                            setDeleteArchiveTarget({
                              mode: 'student',
                              year,
                              student,
                            });
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          title="Hapus permanen dari arsip (khusus data uji coba/duplikat)"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Hapus Permanen</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* ============================================================
          TAB C: PENAMPIL ARSIP LOKAL (0 KUOTA FIRESTORE)
         ============================================================ */}
      {activeTab === 'local_viewer' && (
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Penampil Arsip Lokal Mandiri (0 Kuota Firestore)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Buka file <code className="font-mono">.json</code> hasil tutup periode dari Google Drive atau komputer lokal. Seluruh data dibaca langsung di browser menggunakan snapshot master asli periode tersebut.
              </p>
            </div>
            {localArchive && (
              <button
                type="button"
                onClick={() => jsonInputRef.current?.click()}
                className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Ganti File JSON</span>
              </button>
            )}
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) handleLoadJsonFile(f);
              }}
            />
          </div>

          <div className="p-5 space-y-5">
            {!localArchive && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleLoadJsonFile(f);
                }}
                onClick={() => jsonInputRef.current?.click()}
                className={`rounded-2xl border-2 border-dashed p-10 text-center space-y-3 cursor-pointer transition-colors ${
                  dragOver
                    ? 'border-emerald-600 bg-emerald-50/70'
                    : 'border-slate-300 hover:border-emerald-500 bg-slate-50/60'
                }`}
              >
                <FileJson className="w-10 h-10 text-emerald-700 mx-auto" />
                <div className="space-y-1">
                  <div className="text-sm font-bold text-slate-900">
                    Pilih atau Seret File Arsip Mandiri (.json) ke Sini
                  </div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Mendukung file arsip skema v1 hasil tutup periode FH Disiplin. Tidak mengunggah ke server dan tidak menggunakan kuota Firestore.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Pilih File JSON</span>
                </span>
              </div>
            )}

            {localArchiveError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{localArchiveError}</span>
              </div>
            )}

            {localArchive && localDerived && (
              <div className="space-y-5">
                {/* Banner Metadata Arsip Lokal */}
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-mono text-emerald-800">
                        {localArchiveFileName} · Skema v{localArchive.archive_schema_version}
                      </div>
                      <h4 className="text-base font-bold text-slate-900 mt-0.5">
                        {localArchive.program.nama} — {localArchive.period.nama}
                      </h4>
                      <div className="text-xs text-slate-600">
                        Rentang: {localArchive.period.tanggal_mulai} s.d.{' '}
                        {localArchive.period.tanggal_selesai} (
                        {localArchive.period.sistem_kalender === 'hijriah'
                          ? 'Hijriah'
                          : 'Masehi'}
                        ) · Diekspor {localArchive.exported_at}
                      </div>
                    </div>
                    <div className="rounded-xl bg-white border border-emerald-200 px-3 py-2 text-[11px] text-slate-700 space-y-0.5">
                      <div className="font-bold text-emerald-900">
                        Rumus Penalti Skor Saat Itu
                      </div>
                      <div className="tabular-nums">
                        Sakit: <strong>{localArchive.score_settings.penalti_sakit}</strong> ·
                        Izin: <strong>{localArchive.score_settings.penalti_izin}</strong> ·
                        Alfa: <strong>{localArchive.score_settings.penalti_alfa}</strong>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Sub-tab Penampil Arsip Lokal */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100">
                    {(
                      [
                        {
                          id: 'rapor',
                          label: `Rapor Santri (${localDerived.raporRows.length})`,
                          icon: Users,
                        },
                        {
                          id: 'jurnal',
                          label: `Buku Jurnal & JP (${localDerived.journalRows.length})`,
                          icon: BookOpen,
                        },
                        {
                          id: 'alumni',
                          label: `Alumni & Boyong (${localArchive.archived_students.length})`,
                          icon: GraduationCap,
                        },
                      ] as const
                    ).map((t) => {
                      const Icon = t.icon;
                      const active = localViewerTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setLocalViewerTab(t.id);
                            setLocalSearch('');
                            setLocalSelectedStudentId(null);
                          }}
                          className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                            active
                              ? 'bg-white text-emerald-800 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 sm:w-56">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={localSearch}
                        onChange={(e) => setLocalSearch(e.target.value)}
                        placeholder="Cari di tab ini..."
                        className="w-full min-h-[36px] pl-8 pr-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const slug = formatArchiveFileSlug(
                          `${localArchive.period.nama}_${localArchive.program.nama}`
                        );
                        if (localViewerTab === 'rapor') {
                          downloadTextBlob(
                            `Arsip_Rapor_${slug}.csv`,
                            generatePeriodRecapCsv(localArchive.summary)
                          );
                        } else if (localViewerTab === 'jurnal') {
                          downloadTextBlob(
                            `Arsip_Jurnal_${slug}.csv`,
                            generatePeriodJournalsCsv(
                              localArchive.monthly_journals,
                              localArchive.snapshot_master,
                              localArchive.program.nama
                            )
                          );
                        } else {
                          downloadTextBlob(
                            `Arsip_Alumni_${slug}.csv`,
                            generateArchivedStudentsCsv(
                              localArchive.archived_students,
                              localArchive.period.nama
                            )
                          );
                        }
                      }}
                      className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>CSV</span>
                    </button>
                  </div>
                </div>

                {/* Tab 1 Lokal: Rapor Santri + Detail Ketidakhadiran */}
                {localViewerTab === 'rapor' && (
                  <div className="space-y-4">
                    {localSelectedStudentId && (
                      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/30 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-emerald-900">
                              Rincian Ketidakhadiran:{' '}
                              {localArchive.summary.students[localSelectedStudentId]?.nama}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              Diekstrak langsung dari rekap bulanan di dalam file JSON arsip ini.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setLocalSelectedStudentId(null)}
                            className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-slate-200/70 flex items-center justify-center text-slate-600 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                        {localStudentAbsences.length === 0 ? (
                          <div className="rounded-xl bg-white border border-slate-200 px-3 py-4 text-center text-xs text-slate-500">
                            Tidak ada catatan ketidakhadiran (Sakit/Izin/Alfa) di rekap bulanan arsip ini.
                          </div>
                        ) : (
                          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white max-h-60 overflow-y-auto">
                            {localStudentAbsences.map((abs) => (
                              <div
                                key={abs.id}
                                className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                                    <Calendar className="w-3 h-3 text-emerald-700" />
                                    <span>{formatIndonesianDate(abs.tanggal)}</span>
                                  </div>
                                  <div className="font-semibold text-slate-900 truncate">
                                    {abs.mapel
                                      ? `${abs.mapel} (${abs.kegiatan})`
                                      : abs.kegiatan}
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    Guru: {abs.guru}
                                  </div>
                                </div>
                                <span
                                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold shrink-0 ${
                                    abs.code === 'A'
                                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                                      : abs.code === 'I'
                                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                                        : 'bg-sky-50 text-sky-800 border-sky-200'
                                  }`}
                                >
                                  {abs.badge}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            <th className="py-2.5 px-3 font-semibold">Santri</th>
                            <th className="py-2.5 px-3 font-semibold">Kelas Saat Itu</th>
                            <th className="py-2.5 px-3 font-semibold">Hasil</th>
                            <th className="py-2.5 px-3 font-semibold text-right">H / S / I / A</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Skor</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {localDerived.raporRows
                            .filter((st) => {
                              const q = localSearch.trim().toLowerCase();
                              if (!q) return true;
                              return `${st.nama} ${st.nis_saat_itu} ${st.grup_saat_itu}`
                                .toLowerCase()
                                .includes(q);
                            })
                            .map((st) => {
                              const badge = getOutcomeBadge(st.hasil_kenaikan);
                              const scoreColor = getProgramScoreColorClass(
                                st.skor_akhir
                              );
                              const activeRow =
                                localSelectedStudentId === st.student_id;
                              return (
                                <tr
                                  key={st.student_id}
                                  onClick={() =>
                                    setLocalSelectedStudentId(
                                      activeRow ? null : st.student_id
                                    )
                                  }
                                  className={`cursor-pointer transition-colors ${
                                    activeRow
                                      ? 'bg-emerald-50/70'
                                      : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <td className="py-2.5 px-3">
                                    <div className="font-semibold text-slate-900">
                                      {st.nama}
                                    </div>
                                    <div className="text-[11px] font-mono text-slate-500">
                                      {st.nis_saat_itu} · {UNIT_LABELS[st.unit]}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-800">
                                    {st.grup_saat_itu}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span
                                      className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-semibold ${badge.className}`}
                                    >
                                      {badge.label}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                                    {formatNum(st.hadir)} / {formatNum(st.sakit)} /{' '}
                                    {formatNum(st.izin)} /{' '}
                                    <strong
                                      className={
                                        st.alfa > 0 ? 'text-rose-700' : ''
                                      }
                                    >
                                      {formatNum(st.alfa)}
                                    </strong>
                                  </td>
                                  <td
                                    className={`py-2.5 px-3 text-right font-bold tabular-nums ${scoreColor}`}
                                  >
                                    {st.skor_akhir === null
                                      ? '—'
                                      : st.skor_akhir.toFixed(1)}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Tab 2 Lokal: Buku Jurnal & Rekap JP Guru */}
                {localViewerTab === 'jurnal' && (
                  <div className="space-y-4">
                    {localDerived.teacherRecapList.length > 0 && (
                      <div className="rounded-xl border border-slate-200 overflow-hidden">
                        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                          Rekap Mengajar &amp; JP Guru ({localArchive.period.nama})
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs border-collapse">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500">
                                <th className="py-2 px-3 font-semibold">Guru Pengisi</th>
                                <th className="py-2 px-3 font-semibold text-right">Total Sesi</th>
                                <th className="py-2 px-3 font-semibold text-right">Badal</th>
                                <th className="py-2 px-3 font-semibold text-right">Total JP</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {localDerived.teacherRecapList.map((t) => (
                                <tr key={t.guruId}>
                                  <td className="py-2 px-3 font-semibold text-slate-900">
                                    {t.nama}
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums">
                                    {t.sesi}
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums text-sky-700">
                                    {t.badal}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-emerald-800 tabular-nums">
                                    {formatNum(t.totalJp)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {localDerived.journalRows.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                        Tidak ada entri jurnal mengajar di dalam file arsip ini.
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[46vh] overflow-y-auto pr-1">
                        {localDerived.journalRows
                          .filter((j) => {
                            const q = localSearch.trim().toLowerCase();
                            if (!q) return true;
                            return `${j.tanggal} ${j.mapel} ${j.guru} ${j.grup} ${j.materi} ${j.ref}`
                              .toLowerCase()
                              .includes(q);
                          })
                          .map((j) => (
                            <div
                              key={j.id}
                              className="rounded-xl border border-slate-200 p-3.5 space-y-1 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-bold text-slate-900">
                                  {j.mapel} · {j.grup}
                                </span>
                                <span className="text-[11px] text-slate-500 font-mono">
                                  {j.tanggal} · {formatNum(j.jp)} JP
                                </span>
                              </div>
                              <div className="text-slate-600">
                                Pengisi: <strong>{j.guru}</strong>
                                {j.badal && (
                                  <span className="text-sky-700 font-semibold">
                                    {' '}
                                    (Badal)
                                  </span>
                                )}
                              </div>
                              {j.materi && (
                                <div className="text-slate-800">
                                  Materi: {j.materi}
                                </div>
                              )}
                              {j.ref && (
                                <div className="text-slate-600">
                                  Referensi: {j.ref}
                                </div>
                              )}
                              {j.tl && (
                                <div className="text-slate-600">
                                  Tindak Lanjut: {j.tl}
                                </div>
                              )}
                              {j.internal && (
                                <div className="text-amber-800 bg-amber-50/70 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1">
                                  Catatan Internal: {j.internal}
                                </div>
                              )}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 3 Lokal: Alumni & Boyong */}
                {localViewerTab === 'alumni' && (
                  <div className="space-y-2">
                    {localArchive.archived_students.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                        Tidak ada santri yang diarsipkan sebagai alumni/boyong pada periode ini.
                      </div>
                    ) : (
                      localArchive.archived_students
                        .filter((s) => {
                          const q = localSearch.trim().toLowerCase();
                          if (!q) return true;
                          return `${s.nama} ${s.nis} ${s.nis_lama || ''} ${s.alasan_nonaktif || ''}`
                            .toLowerCase()
                            .includes(q);
                        })
                        .map((s) => (
                          <div
                            key={s.id}
                            className="rounded-xl border border-slate-200 p-3.5 text-xs space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-sm font-bold text-slate-900">
                                {s.nama}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold">
                                {s.status === 'boyong' ? 'Boyong' : 'Lulus'} ·{' '}
                                {UNIT_LABELS[s.unit]}
                              </span>
                            </div>
                            <div className="text-slate-600 font-mono">
                              NIS: {s.nis}
                              {s.nis_lama ? ` · NIS Lama: ${s.nis_lama}` : ''}
                              {s.tanggal_nonaktif
                                ? ` · Keluar: ${s.tanggal_nonaktif}`
                                : ''}
                            </div>
                            {s.alasan_nonaktif && (
                              <div className="text-slate-500">
                                Alasan: {s.alasan_nonaktif}
                              </div>
                            )}
                          </div>
                        ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Modal Konfirmasi Pulihkan Santri dari Arsip */}
      {restoreTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => !restoring && setRestoreTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-bold text-slate-900">
                Pulihkan Santri ke Daftar Aktif?
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                <strong>{restoreTarget.student.nama}</strong> (NIS{' '}
                <span className="font-mono">{restoreTarget.student.nis}</span>)
                akan dipindahkan dari arsip tahun {restoreTarget.year} kembali ke daftar santri aktif dengan ID &amp; riwayat periode tetap utuh.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRestoreTarget(null)}
                disabled={restoring}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                disabled={restoring}
                className="min-h-[40px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {restoring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Ya, Pulihkan</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Ganda Hapus Permanen Arsip */}
      {deleteArchiveTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-archive-modal-title"
          onClick={() => {
            if (!deletingArchive) {
              setDeleteArchiveTarget(null);
              setDeleteConfirmText('');
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-rose-200 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3
                  id="delete-archive-modal-title"
                  className="text-base font-bold text-slate-900"
                >
                  {deleteArchiveTarget.mode === 'student'
                    ? `Hapus Permanen ${deleteArchiveTarget.student.nama}?`
                    : `Hapus Seluruh Arsip Tahun ${deleteArchiveTarget.year}?`}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {deleteArchiveTarget.mode === 'student' ? (
                    <>
                      Santri{' '}
                      <strong>{deleteArchiveTarget.student.nama}</strong> (NIS{' '}
                      <span className="font-mono">
                        {deleteArchiveTarget.student.nis}
                      </span>
                      ) pada arsip tahun {deleteArchiveTarget.year}.
                    </>
                  ) : (
                    <>
                      Sebanyak{' '}
                      <strong>{deleteArchiveTarget.count} santri</strong> pada
                      arsip tahun {deleteArchiveTarget.year} akan dihapus.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900 leading-relaxed">
              Aksi ini menghapus data santri dari arsip aplikasi secara permanen (khusus disarankan untuk data uji coba/duplikat; file cadangan di Google Drive tidak ikut terhapus).
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-800">
                Ketik{' '}
                <code className="font-mono px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800">
                  HAPUS
                </code>{' '}
                untuk mengonfirmasi penghapusan permanen:
              </label>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="Ketik HAPUS"
                autoFocus
                className="w-full min-h-[42px] rounded-xl border border-rose-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDeleteArchiveTarget(null);
                  setDeleteConfirmText('');
                }}
                disabled={deletingArchive}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteArchive}
                disabled={
                  deletingArchive ||
                  deleteConfirmText.trim().toUpperCase() !== 'HAPUS'
                }
                className="min-h-[40px] px-4 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {deletingArchive ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Permanen</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal Konfirmasi Ganda Hapus Arsip Periode */}
      {deletePeriodTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-period-modal-title"
          onClick={() => {
            if (!deletingPeriod) {
              setDeletePeriodTarget(null);
              setDeletePeriodConfirmText('');
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-rose-200 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3
                  id="delete-period-modal-title"
                  className="text-base font-bold text-slate-900"
                >
                  Hapus Arsip Periode &ldquo;
                  {deletePeriodTarget.nama_periode ||
                    deletePeriodTarget.period_id}
                  &rdquo;?
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Program{' '}
                  <strong>
                    {programMap.get(deletePeriodTarget.program_id)?.nama ||
                      deletePeriodTarget.program_id}
                  </strong>{' '}
                  · {Object.keys(deletePeriodTarget.students || {}).length}{' '}
                  santri tercatat · ditutup{' '}
                  {deletePeriodTarget.closed_at?.slice(0, 10) || '-'}.
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900 leading-relaxed">
              <strong>Peringatan Permanen:</strong> Ringkasan rapor periode ini
              di aplikasi dan riwayat Portal Wali akan terhapus secara permanen.
              File cadangan arsip (JSON &amp; CSV) yang sudah tersimpan di
              Google Drive tetap aman dan tidak ikut terhapus.
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-800">
                Ketik{' '}
                <code className="font-mono px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800">
                  HAPUS
                </code>{' '}
                untuk mengonfirmasi penghapusan permanen:
              </label>
              <input
                type="text"
                value={deletePeriodConfirmText}
                onChange={(e) => setDeletePeriodConfirmText(e.target.value)}
                placeholder="Ketik HAPUS"
                autoFocus
                className="w-full min-h-[42px] rounded-xl border border-rose-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDeletePeriodTarget(null);
                  setDeletePeriodConfirmText('');
                }}
                disabled={deletingPeriod}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDeletePeriod}
                disabled={
                  deletingPeriod ||
                  deletePeriodConfirmText.trim().toUpperCase() !== 'HAPUS'
                }
                className="min-h-[40px] px-4 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {deletingPeriod ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Arsip Periode</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
