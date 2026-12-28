import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Lock,
  RefreshCw,
  UserCheck,
  UserRoundCheck,
} from 'lucide-react';
import {
  fetchMonthlyJournals,
  type MonthlyJournalsFetchResult,
} from '../../services/dataService';
import type {
  Activity,
  MasterConfigBundle,
  MonthlyJournalEntry,
  Schedule,
  UnitFilter,
  UserProfile,
} from '../../types';
import {
  downloadCsvFile,
  getEffectiveScheduleStartTime,
  getUserName,
  slugifyFilenameSegment,
} from '../../utils/attendanceUtils';
import {
  formatIndonesianDate,
  formatIndonesianMonth,
  getLocalMonthFolder,
  UNIT_LABELS,
} from '../../utils/dateUtils';

interface AdminJournalRecapPanelProps {
  config: MasterConfigBundle;
  activities: Activity[];
  schedules: Schedule[];
  users: UserProfile[];
  unitFilter: UnitFilter;
  onNotify: (message: string) => void;
}

type JournalViewMode = 'rekap_guru' | 'buku_jurnal';

interface EnrichedJournalItem {
  id: string;
  entry: MonthlyJournalEntry;
  activityName: string;
  subjectName: string;
  teacherName: string;
  scheduleTime: string;
  jamKeLabel: string;
  unitLabel: string;
  weight: number;
}

interface TeacherJpSummary {
  teacherId: string;
  teacherName: string;
  regulerSesi: number;
  badalSesi: number;
  totalSesi: number;
  regulerJp: number;
  badalJp: number;
  totalJp: number;
  items: EnrichedJournalItem[];
}

function escapeCsvCell(value: string | number | undefined): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const AdminJournalRecapPanel: React.FC<AdminJournalRecapPanelProps> = ({
  config,
  activities,
  schedules,
  users,
  unitFilter,
  onNotify,
}) => {
  const currentMonth = useMemo(() => getLocalMonthFolder(), []);
  const activePrograms = useMemo(
    () => (config.programs || []).filter((p) => p.aktif !== false),
    [config.programs]
  );

  const defaultProgramId = useMemo(() => {
    const kbmProg = activePrograms.find((p) => p.counting_mode === 'per_jp');
    return kbmProg?.id || activePrograms[0]?.id || 'formal';
  }, [activePrograms]);

  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [selectedProgramId, setSelectedProgramId] =
    useState<string>(defaultProgramId);
  const [viewMode, setViewMode] = useState<JournalViewMode>('rekap_guru');
  const [classFilter, setClassFilter] = useState<string>('semua');
  const [subjectFilter, setSubjectFilter] = useState<string>('semua');
  const [expandedTeachers, setExpandedTeachers] = useState<
    Record<string, boolean>
  >({});

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MonthlyJournalsFetchResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeProgramIdsSig = useMemo(
    () => activePrograms.map((p) => p.id).join(','),
    [activePrograms]
  );

  useEffect(() => {
    if (
      activePrograms.length > 0 &&
      !activePrograms.some((p) => p.id === selectedProgramId)
    ) {
      setSelectedProgramId((prev) =>
        prev === defaultProgramId ? prev : defaultProgramId
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProgramIdsSig, selectedProgramId, defaultProgramId]);

  const selectedProgram = useMemo(
    () => activePrograms.find((p) => p.id === selectedProgramId) || null,
    [activePrograms, selectedProgramId]
  );

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );
  const scheduleMap = useMemo(
    () => new Map(schedules.map((s) => [s.id, s])),
    [schedules]
  );
  const subjectMap = useMemo(
    () => new Map((config.subjects || []).map((s) => [s.id, s])),
    [config.subjects]
  );

  const loadJournals = useCallback(
    async (forceRefresh = false) => {
      if (!selectedProgramId || !selectedMonth) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchMonthlyJournals(
          selectedMonth,
          selectedProgramId,
          unitFilter,
          { forceRefresh }
        );
        setResult(res);
        if (forceRefresh) {
          onNotify(
            `Buku jurnal ${selectedProgram?.nama || selectedProgramId} (${formatIndonesianMonth(selectedMonth)}) disegarkan.`
          );
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal memuat data buku jurnal bulanan.'
        );
        setResult(null);
      } finally {
        setLoading(false);
      }
    },
    [selectedMonth, selectedProgramId, unitFilter, selectedProgram?.nama, onNotify]
  );

  useEffect(() => {
    setClassFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    setSubjectFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    setExpandedTeachers((prev) =>
      Object.keys(prev).length === 0 ? prev : {}
    );
    loadJournals(false);
  }, [loadJournals]);

  const enrichedItems = useMemo<EnrichedJournalItem[]>(() => {
    if (!result?.entries) return [];
    const list: EnrichedJournalItem[] = [];
    for (const [id, entry] of Object.entries(result.entries)) {
      if (!entry || !entry.t) continue;
      const act = activityMap.get(entry.a);
      const sch = scheduleMap.get(entry.s);
      const sub = entry.sub ? subjectMap.get(entry.sub) : undefined;
      const teacherName =
        (entry.gn || '').trim() || getUserName(users, entry.g);
      const weight =
        typeof entry.w === 'number' && Number.isFinite(entry.w) && entry.w > 0
          ? entry.w
          : sch?.jp_weight || 1;
      const scheduleTime = sch
        ? getEffectiveScheduleStartTime(sch, act)
        : act?.jam_mulai || '';
      const unitLabel = sch?.unit ? UNIT_LABELS[sch.unit] : '';

      list.push({
        id,
        entry,
        activityName: act?.nama_kegiatan || entry.a,
        subjectName: sub?.nama_mapel || (entry.sub ? entry.sub : ''),
        teacherName,
        scheduleTime,
        jamKeLabel: sch?.jam_ke_label || '',
        unitLabel,
        weight,
      });
    }

    return list.sort((a, b) => {
      if (a.entry.t !== b.entry.t) return b.entry.t.localeCompare(a.entry.t);
      if (a.scheduleTime !== b.scheduleTime) {
        return b.scheduleTime.localeCompare(a.scheduleTime);
      }
      return a.entry.grup.localeCompare(b.entry.grup, 'id', { numeric: true });
    });
  }, [result, activityMap, scheduleMap, subjectMap, users]);

  // Distinct class & subject filter options for Buku Jurnal mode
  const classOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of enrichedItems) {
      if (item.entry.grup.trim()) set.add(item.entry.grup.trim());
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true })
    );
  }, [enrichedItems]);

  const subjectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of enrichedItems) {
      if (item.entry.sub && item.subjectName) {
        map.set(item.entry.sub, item.subjectName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [enrichedItems]);

  const filteredJournalItems = useMemo(() => {
    return enrichedItems.filter((item) => {
      if (
        classFilter !== 'semua' &&
        item.entry.grup.trim() !== classFilter
      ) {
        return false;
      }
      if (subjectFilter !== 'semua' && (item.entry.sub || '') !== subjectFilter) {
        return false;
      }
      return true;
    });
  }, [enrichedItems, classFilter, subjectFilter]);

  // Teacher JP & Session Aggregation
  const teacherSummaries = useMemo<TeacherJpSummary[]>(() => {
    const map = new Map<string, TeacherJpSummary>();
    for (const item of enrichedItems) {
      const tid = item.entry.g || 'unknown';
      const existing = map.get(tid);
      const isBadal = Boolean(item.entry.badal);
      if (!existing) {
        map.set(tid, {
          teacherId: tid,
          teacherName: item.teacherName,
          regulerSesi: isBadal ? 0 : 1,
          badalSesi: isBadal ? 1 : 0,
          totalSesi: 1,
          regulerJp: isBadal ? 0 : item.weight,
          badalJp: isBadal ? item.weight : 0,
          totalJp: item.weight,
          items: [item],
        });
      } else {
        if (isBadal) {
          existing.badalSesi += 1;
          existing.badalJp += item.weight;
        } else {
          existing.regulerSesi += 1;
          existing.regulerJp += item.weight;
        }
        existing.totalSesi += 1;
        existing.totalJp += item.weight;
        existing.items.push(item);
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (b.totalJp !== a.totalJp) return b.totalJp - a.totalJp;
      return a.teacherName.localeCompare(b.teacherName, 'id');
    });
  }, [enrichedItems]);

  const totals = useMemo(() => {
    let totalSesi = 0;
    let totalJp = 0;
    let totalBadalSesi = 0;
    let totalBadalJp = 0;
    for (const row of teacherSummaries) {
      totalSesi += row.totalSesi;
      totalJp += row.totalJp;
      totalBadalSesi += row.badalSesi;
      totalBadalJp += row.badalJp;
    }
    return {
      guruCount: teacherSummaries.length,
      totalSesi,
      totalJp,
      totalBadalSesi,
      totalBadalJp,
    };
  }, [teacherSummaries]);

  const unitLabelText =
    selectedProgram?.satuan_label?.trim() ||
    (selectedProgram?.counting_mode === 'per_jp' ? 'JP' : 'Sesi');
  const refFieldLabel =
    selectedProgram?.label_referensi?.trim() || 'Referensi / Halaman';
  const tlFieldLabel =
    selectedProgram?.label_tindak_lanjut?.trim() || 'Tindak Lanjut / PR';

  const handleExportCsv = () => {
    const programSlug = slugifyFilenameSegment(
      selectedProgram?.nama || selectedProgramId
    );
    const unitLabel =
      unitFilter === 'semua' ? 'semua-unit' : `unit-${unitFilter}`;

    if (viewMode === 'rekap_guru') {
      if (teacherSummaries.length === 0) return;
      const headers = [
        'No',
        'Nama Guru',
        'Sesi Reguler',
        'Sesi Badal',
        'Total Sesi',
        `${unitLabelText} Reguler`,
        `${unitLabelText} Badal`,
        `Total ${unitLabelText}`,
      ];
      const rows = teacherSummaries.map((row, idx) =>
        [
          idx + 1,
          row.teacherName,
          row.regulerSesi,
          row.badalSesi,
          row.totalSesi,
          row.regulerJp,
          row.badalJp,
          row.totalJp,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
      const csv = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
      downloadCsvFile(
        csv,
        `rekap-jp-guru-${programSlug}-${selectedMonth}-${unitLabel}.csv`
      );
      onNotify('Rekap JP Guru (CSV) berhasil diunduh.');
      return;
    }

    if (filteredJournalItems.length === 0) return;
    const headers = [
      'Tanggal',
      'Jam',
      'Unit',
      'Kelas/Grup',
      'Kegiatan',
      'Mata Pelajaran',
      'Guru Pengisi',
      'Status Guru',
      `Bobot (${unitLabelText})`,
      'Pokok Bahasan / Materi',
      refFieldLabel,
      tlFieldLabel,
      'Catatan Internal Staf',
    ];
    const rows = filteredJournalItems.map((item) =>
      [
        item.entry.t,
        item.scheduleTime || '-',
        item.unitLabel || '-',
        item.entry.grup,
        item.activityName,
        item.subjectName || '-',
        item.teacherName,
        item.entry.badal ? 'Badal' : 'Reguler',
        item.weight,
        item.entry.materi || '-',
        item.entry.ref || '-',
        item.entry.tl || '-',
        item.entry.internal || '-',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    const csv = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
    downloadCsvFile(
      csv,
      `buku-jurnal-${programSlug}-${selectedMonth}-${unitLabel}.csv`
    );
    onNotify('Buku Jurnal Mengajar (CSV) berhasil diunduh.');
  };

  const handleExportPdf = async () => {
    if (viewMode === 'rekap_guru' && teacherSummaries.length === 0) return;
    if (viewMode !== 'rekap_guru' && filteredJournalItems.length === 0) return;

    const programName = selectedProgram?.nama || selectedProgramId;
    const monthLabel = formatIndonesianMonth(selectedMonth);
    const unitTitle =
      unitFilter === 'semua'
        ? 'Semua Unit (Putra & Putri)'
        : `Unit ${UNIT_LABELS[unitFilter]}`;
    const programSlug = slugifyFilenameSegment(programName);

    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);

      if (viewMode === 'rekap_guru') {
        const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(13);
        doc.text(`REKAP ${unitLabelText.toUpperCase()} & SESI MENGAJAR GURU`, 14, 16);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.5);
        doc.text(
          `Program: ${programName}  |  Periode: ${monthLabel}  |  ${unitTitle}`,
          14,
          22
        );
        doc.text(
          `Total Guru Aktif: ${totals.guruCount}  |  Total Sesi: ${totals.totalSesi} (${totals.totalBadalSesi} Badal)  |  Total ${unitLabelText}: ${totals.totalJp}`,
          14,
          27
        );

        autoTable(doc, {
          startY: 32,
          head: [
            [
              'No',
              'Nama Guru',
              'Sesi Reg.',
              'Sesi Badal',
              'Total Sesi',
              `${unitLabelText} Reg.`,
              `${unitLabelText} Badal`,
              `Total ${unitLabelText}`,
            ],
          ],
          body: teacherSummaries.map((row, idx) => [
            String(idx + 1),
            row.teacherName,
            String(row.regulerSesi),
            String(row.badalSesi),
            String(row.totalSesi),
            String(row.regulerJp),
            String(row.badalJp),
            String(row.totalJp),
          ]),
          styles: { fontSize: 8.5, cellPadding: 2.5 },
          headStyles: { fillColor: [4, 120, 87], textColor: 255 },
          columnStyles: {
            0: { halign: 'center', cellWidth: 10 },
            2: { halign: 'right' },
            3: { halign: 'right' },
            4: { halign: 'right', fontStyle: 'bold' },
            5: { halign: 'right' },
            6: { halign: 'right' },
            7: { halign: 'right', fontStyle: 'bold' },
          },
        });

        doc.save(`rekap-jp-guru-${programSlug}-${selectedMonth}.pdf`);
        onNotify('Rekap JP Guru (PDF A4) berhasil diunduh.');
        return;
      }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.text(`BUKU JURNAL MENGAJAR — ${programName.toUpperCase()}`, 14, 15);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const filterParts = [
        `Periode: ${monthLabel}`,
        unitTitle,
        classFilter !== 'semua' ? `Kelas: ${classFilter}` : null,
        subjectFilter !== 'semua'
          ? `Mapel: ${subjectMap.get(subjectFilter)?.nama_mapel || subjectFilter}`
          : null,
      ].filter(Boolean);
      doc.text(filterParts.join('  |  '), 14, 21);

      autoTable(doc, {
        startY: 26,
        head: [
          [
            'Tanggal',
            'Kelas',
            'Mapel / Kegiatan',
            'Guru',
            unitLabelText,
            'Pokok Bahasan / Materi',
            refFieldLabel,
            tlFieldLabel,
            'Catatan Internal',
          ],
        ],
        body: filteredJournalItems.map((item) => [
          `${item.entry.t}${item.scheduleTime ? `\n${item.scheduleTime}` : ''}`,
          `${item.entry.grup}${item.unitLabel ? `\n(${item.unitLabel})` : ''}`,
          item.subjectName
            ? `${item.subjectName}\n(${item.activityName})`
            : item.activityName,
          `${item.teacherName}${item.entry.badal ? '\n(Badal)' : ''}`,
          String(item.weight),
          item.entry.materi || '-',
          item.entry.ref || '-',
          item.entry.tl || '-',
          item.entry.internal || '-',
        ]),
        styles: { fontSize: 7.5, cellPadding: 2, overflow: 'linebreak' },
        headStyles: { fillColor: [4, 120, 87], textColor: 255 },
        columnStyles: {
          0: { cellWidth: 22 },
          1: { cellWidth: 22 },
          4: { halign: 'center', cellWidth: 14 },
        },
      });

      doc.save(`buku-jurnal-${programSlug}-${selectedMonth}.pdf`);
      onNotify('Buku Jurnal Mengajar (PDF A4) berhasil diunduh.');
    } catch (error) {
      console.error('Gagal membuat PDF Jurnal Mengajar:', error);
      onNotify('Gagal membuat file PDF A4. Silakan coba lagi.');
    }
  };

  const canExport =
    viewMode === 'rekap_guru'
      ? teacherSummaries.length > 0
      : filteredJournalItems.length > 0;

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-emerald-700">
            Administrasi Kurikulum &amp; Honorarium
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 mt-0.5">
            Buku Jurnal &amp; Rekap JP Guru
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Ringkasan jam mengajar reguler/badal dan catatan materi KBM bulanan (khusus staf, 1 baca per unit).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              type="month"
              max={currentMonth}
              value={selectedMonth}
              onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
              aria-label="Pilih bulan buku jurnal"
              className="min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
          </div>

          <select
            value={selectedProgramId}
            onChange={(e) => setSelectedProgramId(e.target.value)}
            aria-label="Pilih program buku jurnal"
            className="min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
          >
            {activePrograms.map((prog) => (
              <option key={prog.id} value={prog.id}>
                {prog.nama}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => loadJournals(true)}
            disabled={loading}
            aria-label="Muat ulang buku jurnal"
            className="min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${loading ? 'animate-spin text-emerald-700' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!canExport || loading}
            className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Download className="w-4 h-4 text-emerald-700" />
            Unduh CSV
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            disabled={!canExport || loading}
            className="min-h-[42px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            Unduh PDF
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Guru Tercatat</div>
          <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {totals.guruCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {formatIndonesianMonth(selectedMonth)}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Sesi Jurnal</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
            {totals.totalSesi}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Reguler {totals.totalSesi - totals.totalBadalSesi} · Badal{' '}
            {totals.totalBadalSesi}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total {unitLabelText}</div>
          <div className="text-2xl font-bold text-sky-700 mt-1 tabular-nums">
            {totals.totalJp}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Reguler {totals.totalJp - totals.totalBadalJp} · Badal{' '}
            {totals.totalBadalJp}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Cakupan Data</div>
          <div className="text-sm font-bold text-slate-900 mt-1.5 truncate">
            {selectedProgram?.nama || selectedProgramId}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {unitFilter === 'semua'
              ? 'Putra, Putri & Gabungan'
              : `Unit ${UNIT_LABELS[unitFilter]}`}
          </div>
        </div>
      </div>

      {/* Mode Switcher + Buku Jurnal Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Mode tampilan jurnal"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'rekap_guru'}
            onClick={() => setViewMode('rekap_guru')}
            className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-all ${
              viewMode === 'rekap_guru'
                ? 'bg-white text-emerald-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            <span>Rekap JP Guru</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'buku_jurnal'}
            onClick={() => setViewMode('buku_jurnal')}
            className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-all ${
              viewMode === 'buku_jurnal'
                ? 'bg-white text-emerald-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Buku Jurnal ({enrichedItems.length})</span>
          </button>
        </div>

        {viewMode === 'buku_jurnal' && enrichedItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              aria-label="Filter kelas buku jurnal"
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            >
              <option value="semua">
                Semua Kelas ({classOptions.length})
              </option>
              {classOptions.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>

            {subjectOptions.length > 0 && (
              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                aria-label="Filter mata pelajaran buku jurnal"
                className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              >
                <option value="semua">
                  Semua Mapel ({subjectOptions.length})
                </option>
                {subjectOptions.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* Status & Error Notices */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {result?.source === 'permission_denied' && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-900"
        >
          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            Akses ke koleksi <code>monthly_journals</code> ditolak oleh aturan Firestore. Pastikan akun Anda berstatus staf aktif dan aturan keamanan terbaru sudah dideploy.
          </span>
        </div>
      )}

      {result?.source === 'offline' && (
        <div className="rounded-xl border border-slate-200 bg-slate-100/80 px-4 py-3 text-xs text-slate-700">
          Perangkat sedang offline dan buku jurnal bulan ini belum tersimpan di cache perangkat.
        </div>
      )}

      {/* Main Content */}
      {loading ? (
        <div className="space-y-3">
          <div className="h-20 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          <div className="h-20 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          <div className="h-20 rounded-2xl bg-white border border-slate-200 animate-pulse" />
        </div>
      ) : enrichedItems.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <BookOpen className="w-5 h-5" />
          </div>
          <h2 className="text-base font-semibold text-slate-900">
            Belum ada catatan jurnal pada bulan ini
          </h2>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            Jurnal mengajar otomatis terisi saat guru menyimpan absensi pada kegiatan KBM di program{' '}
            <strong className="font-semibold text-slate-700">
              {selectedProgram?.nama || selectedProgramId}
            </strong>{' '}
            untuk {formatIndonesianMonth(selectedMonth)}.
          </p>
        </div>
      ) : viewMode === 'rekap_guru' ? (
        /* Mode A: Rekap JP & Sesi per Guru */
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Rekap {unitLabelText} &amp; Sesi per Guru
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {teacherSummaries.length} guru
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {teacherSummaries.map((row) => {
              const isOpen = Boolean(expandedTeachers[row.teacherId]);
              return (
                <div key={row.teacherId}>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedTeachers((prev) => ({
                        ...prev,
                        [row.teacherId]: !prev[row.teacherId],
                      }))
                    }
                    aria-expanded={isOpen}
                    className="w-full px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left hover:bg-slate-50/80 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {row.teacherName}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 tabular-nums">
                        <span>
                          Sesi Reguler:{' '}
                          <strong className="text-slate-800">
                            {row.regulerSesi}
                          </strong>
                        </span>
                        <span>
                          Sesi Badal:{' '}
                          <strong className="text-sky-700">
                            {row.badalSesi}
                          </strong>
                        </span>
                        <span>
                          {unitLabelText} Reguler:{' '}
                          <strong className="text-slate-800">
                            {row.regulerJp}
                          </strong>
                        </span>
                        <span>
                          {unitLabelText} Badal:{' '}
                          <strong className="text-sky-700">
                            {row.badalJp}
                          </strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                      <div className="text-left sm:text-right">
                        <div className="text-lg font-bold text-emerald-700 tabular-nums leading-tight">
                          {row.totalJp} {unitLabelText}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {row.totalSesi} sesi total
                        </div>
                      </div>
                      <span className="w-8 h-8 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                        {isOpen ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3 divide-y divide-slate-200/60">
                      {row.items.map((item) => (
                        <div
                          key={item.id}
                          className="py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-500 tabular-nums">
                              <span className="font-semibold text-slate-700">
                                {formatIndonesianDate(item.entry.t)}
                              </span>
                              {item.scheduleTime && (
                                <span className="font-mono">
                                  {item.scheduleTime} WIB
                                </span>
                              )}
                              <span>·</span>
                              <span className="font-semibold text-slate-800">
                                {item.entry.grup}
                              </span>
                              {item.unitLabel &&
                                (item.unitLabel === 'Gabungan' ? (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[10px]">
                                    Gabungan
                                  </span>
                                ) : (
                                  <span className="text-slate-500">
                                    ({item.unitLabel})
                                  </span>
                                ))}
                              {item.entry.badal && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold text-[10px]">
                                  <UserRoundCheck className="w-3 h-3" />
                                  Badal
                                </span>
                              )}
                            </div>
                            <div className="font-semibold text-slate-900">
                              {item.subjectName
                                ? `${item.subjectName} — ${item.activityName}`
                                : item.activityName}
                            </div>
                            {item.entry.materi && (
                              <p className="text-slate-600 leading-relaxed">
                                {item.entry.materi}
                              </p>
                            )}
                          </div>
                          <span className="shrink-0 self-start px-2 py-0.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 font-bold tabular-nums">
                            {item.weight} {unitLabelText}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        /* Mode B: Buku Jurnal per Kelas & Mapel */
        <div className="space-y-3">
          {filteredJournalItems.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              Tidak ada entri jurnal yang cocok dengan filter kelas/mapel ini.
            </div>
          ) : (
            filteredJournalItems.map((item) => (
              <article
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span className="font-semibold text-slate-800 tabular-nums">
                        {formatIndonesianDate(item.entry.t)}
                      </span>
                      {item.scheduleTime && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {item.scheduleTime} WIB
                          </span>
                        </>
                      )}
                      {item.jamKeLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.jamKeLabel}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-emerald-800">
                        {item.entry.grup}
                      </span>
                      {item.unitLabel &&
                        (item.unitLabel === 'Gabungan' ? (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[11px]">
                            Gabungan
                          </span>
                        ) : (
                          <span className="text-slate-500">
                            (Unit {item.unitLabel})
                          </span>
                        ))}
                    </div>

                    <h3 className="text-sm sm:text-base font-bold text-slate-900">
                      {item.subjectName
                        ? `${item.activityName} — ${item.subjectName}`
                        : item.activityName}
                    </h3>

                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                      <span>
                        Pengajar:{' '}
                        <strong className="font-semibold text-slate-800">
                          {item.teacherName}
                        </strong>
                      </span>
                      {item.entry.badal && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-semibold">
                          <UserRoundCheck className="w-3 h-3" />
                          Badal
                        </span>
                      )}
                    </div>
                  </div>

                  <span className="self-start shrink-0 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-bold tabular-nums">
                    {item.weight} {unitLabelText}
                  </span>
                </div>

                {/* Pokok Bahasan / Materi */}
                <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3 space-y-2 text-xs">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500">
                      Pokok Bahasan / Materi
                    </div>
                    <p className="text-slate-900 mt-0.5 leading-relaxed whitespace-pre-wrap">
                      {item.entry.materi || '—'}
                    </p>
                  </div>

                  {(item.entry.ref || item.entry.tl) && (
                    <div className="pt-2 border-t border-slate-200/70 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {item.entry.ref && (
                        <div>
                          <div className="text-[11px] font-semibold text-slate-500">
                            {refFieldLabel}
                          </div>
                          <p className="text-slate-800 mt-0.5 leading-relaxed">
                            {item.entry.ref}
                          </p>
                        </div>
                      )}
                      {item.entry.tl && (
                        <div>
                          <div className="text-[11px] font-semibold text-slate-500">
                            {tlFieldLabel}
                          </div>
                          <p className="text-slate-800 mt-0.5 leading-relaxed">
                            {item.entry.tl}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Staff-Only Private Internal Note */}
                {item.entry.internal && item.entry.internal.trim() && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                      <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      <span>Catatan Internal Staf (Privat)</span>
                    </div>
                    <p className="text-amber-950/90 leading-relaxed whitespace-pre-wrap">
                      {item.entry.internal.trim()}
                    </p>
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      )}
    </div>
  );
};
