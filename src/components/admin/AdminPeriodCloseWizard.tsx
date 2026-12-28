import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FileSpreadsheet,
  GraduationCap,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  executePeriodCloseTransition,
  fetchMonthlyJournals,
  fetchMonthlyRecapsForRange,
  uploadPeriodArchiveToDrive,
  type ExecutePeriodCloseResult,
  type PeriodPromotionDecision,
  type UploadPeriodArchiveResult,
} from '../../services/dataService';
import { isOnlineMode } from '../../services/firebaseClient';
import type {
  AcademicPeriod,
  GroupCategory,
  MasterDataBundle,
  MonthlyJournalDoc,
  MonthlyRecapDoc,
  MonthlyRecapEntry,
  PeriodStudentSummary,
  PeriodSummaryDoc,
  PromotionOutcome,
  ScheduleOverride,
  SelfContainedArchiveFile,
  Student,
} from '../../types';
import {
  buildSelfContainedArchive,
  formatArchiveFileSlug,
  generateArchivedStudentsCsv,
  generatePeriodJournalsCsv,
  generatePeriodRecapCsv,
} from '../../utils/archiveUtils';
import {
  calculateStudentProgramStats,
  downloadCsvFile,
  getProgramScoreColorClass,
} from '../../utils/attendanceUtils';
import {
  enumerateMonthKeys,
  getLocalDateString,
  getLocalDateTimeString,
  UNIT_LABELS,
} from '../../utils/dateUtils';
import {
  getStudentGroupValue,
  inferActivityProgramId,
} from '../../utils/masterConfigUtils';

interface AdminPeriodCloseWizardProps {
  isOpen: boolean;
  bundle: MasterDataBundle;
  overrides: ScheduleOverride[];
  onClose: () => void;
  onCompleted: (result: ExecutePeriodCloseResult) => void;
  onNotify: (message: string) => void;
}

type WizardStep = 1 | 2 | 3 | 4;

interface GroupDefaultRule {
  outcome: Exclude<PromotionOutcome, 'boyong'>;
  nextGroup: string;
  customMode?: boolean;
}

interface StudentComputedMetrics {
  student: Student;
  currentGroup: string;
  totalBeban: number;
  satuan: string;
  hadir: number;
  sakit: number;
  izin: number;
  alfa: number;
  skorAkhir: number | null;
}

function downloadTextFile(
  filename: string,
  content: string,
  mimeType: string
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

function resolveDefaultCategoryForProgram(
  programId: string,
  bundle: MasterDataBundle
): string {
  const activeCats = bundle.config.group_categories.filter(
    (c) => c.aktif !== false
  );
  if (activeCats.length === 0) return 'kelas_formal';

  const idLower = programId.toLowerCase();
  if (idLower.includes('formal') && activeCats.some((c) => c.id === 'kelas_formal')) {
    return 'kelas_formal';
  }
  if (idLower.includes('madin') && activeCats.some((c) => c.id === 'kelas_madin')) {
    return 'kelas_madin';
  }
  if (
    (idLower.includes('ponpes') || idLower.includes('pondok')) &&
    activeCats.some((c) => c.id === 'kelompok_belajar')
  ) {
    return 'kelompok_belajar';
  }

  // Hitung kategori paling sering dipakai pada kegiatan / jadwal program ini
  const counts = new Map<string, number>();
  const actMap = new Map(bundle.activities.map((a) => [a.id, a]));
  for (const sch of bundle.schedules) {
    const act = actMap.get(sch.activity_id);
    const schProg = sch.program_id || (act ? inferActivityProgramId(act) : '');
    if (schProg !== programId) continue;
    const catId = sch.target_category_id || act?.target_category_id || act?.tipe_target;
    if (catId && catId !== 'ALL_UNIT' && activeCats.some((c) => c.id === catId)) {
      counts.set(catId, (counts.get(catId) || 0) + 1);
    }
  }
  let bestCat = activeCats[0].id;
  let bestCount = -1;
  for (const [catId, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestCat = catId;
    }
  }
  return bestCat;
}

function getStudentCategoryString(student: Student, categoryId: string): string {
  const raw = getStudentGroupValue(student, categoryId);
  if (Array.isArray(raw)) return raw.filter(Boolean).join(', ');
  const cleaned = String(raw || '').trim();
  return cleaned === '-' ? '' : cleaned;
}

function suggestNextPeriodDraft(current?: AcademicPeriod): {
  nama: string;
  sistem_kalender: 'masehi' | 'hijriah';
  tanggal_mulai: string;
  tanggal_selesai: string;
} {
  const today = getLocalDateString();
  const curYear = Number(today.slice(0, 4)) || 2026;
  if (!current) {
    return {
      nama: `${curYear}/${curYear + 1}`,
      sistem_kalender: 'masehi',
      tanggal_mulai: `${curYear}-07-01`,
      tanggal_selesai: `${curYear + 1}-06-30`,
    };
  }

  const nextName = current.nama.replace(/(\d{4})/g, (match) => {
    const n = Number(match);
    return Number.isFinite(n) ? String(n + 1) : match;
  });

  const bumpIsoYear = (iso: string, fallback: string): string => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return fallback;
    const y = Number(iso.slice(0, 4));
    return `${y + 1}${iso.slice(4)}`;
  };

  return {
    nama: nextName !== current.nama ? nextName : `${current.nama} (Baru)`,
    sistem_kalender: current.sistem_kalender || 'masehi',
    tanggal_mulai: bumpIsoYear(current.tanggal_mulai, `${curYear}-07-01`),
    tanggal_selesai: bumpIsoYear(current.tanggal_selesai, `${curYear + 1}-06-30`),
  };
}

function suggestGroupDefaultRule(
  groupName: string,
  allOptions: string[]
): GroupDefaultRule {
  // Deteksi pola angka di awal/akhir misal "7A" -> "8A", "Ula 1" -> "Ula 2", "10 IPA 1" -> "11 IPA 1"
  const match = groupName.match(/^(.*?)(\d+)(.*)$/);
  if (match) {
    const [, prefix, numStr, suffix] = match;
    const num = Number(numStr);
    if (Number.isFinite(num)) {
      const candidate = `${prefix}${num + 1}${suffix}`;
      if (allOptions.includes(candidate)) {
        return { outcome: 'naik', nextGroup: candidate };
      }
      // Jika angka akhir jenjang umum (6, 9, 12) dan tidak ada kelas berikutnya -> lulus_program
      if ([6, 9, 12].includes(num)) {
        return { outcome: 'lulus_program', nextGroup: '' };
      }
    }
  }
  const idx = allOptions.indexOf(groupName);
  if (idx >= 0 && idx < allOptions.length - 1) {
    return { outcome: 'naik', nextGroup: allOptions[idx + 1] };
  }
  if (idx === allOptions.length - 1 && allOptions.length > 1) {
    return { outcome: 'lulus_program', nextGroup: '' };
  }
  return { outcome: 'tinggal_kelas', nextGroup: groupName };
}

function parseCsvLineSimple(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function formatNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export const AdminPeriodCloseWizard: React.FC<AdminPeriodCloseWizardProps> = ({
  isOpen,
  bundle,
  overrides,
  onClose,
  onCompleted,
  onNotify,
}) => {
  const online = isOnlineMode();
  const programs = useMemo(
    () => bundle.config.programs.filter((p) => p.aktif !== false),
    [bundle.config.programs]
  );
  const activeCategories = useMemo(
    () =>
      [...bundle.config.group_categories]
        .filter((c) => c.aktif !== false)
        .sort((a, b) => a.urutan - b.urutan),
    [bundle.config.group_categories]
  );

  const [step, setStep] = useState<WizardStep>(1);
  const [selectedProgramId, setSelectedProgramId] = useState<string>(
    programs[0]?.id || 'formal'
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(() =>
    resolveDefaultCategoryForProgram(programs[0]?.id || 'formal', bundle)
  );
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('');
  const [customClosePeriodName, setCustomClosePeriodName] = useState('');
  const [customCloseStart, setCustomCloseStart] = useState('');
  const [customCloseEnd, setCustomCloseEnd] = useState('');
  const [customCloseCalendar, setCustomCloseCalendar] = useState<
    'masehi' | 'hijriah'
  >('masehi');

  // Form Periode Baru
  const [newPeriodName, setNewPeriodName] = useState('');
  const [newPeriodCalendar, setNewPeriodCalendar] = useState<
    'masehi' | 'hijriah'
  >('masehi');
  const [newPeriodStart, setNewPeriodStart] = useState('');
  const [newPeriodEnd, setNewPeriodEnd] = useState('');

  // Data hasil penarikan periode
  const [loadingPeriodData, setLoadingPeriodData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fetchedRecaps, setFetchedRecaps] = useState<
    Record<string, MonthlyRecapDoc>
  >({});
  const [fetchedJournals, setFetchedJournals] = useState<
    Record<string, MonthlyJournalDoc>
  >({});
  const [studentMetrics, setStudentMetrics] = useState<
    StudentComputedMetrics[]
  >([]);

  // Langkah 2 & 3 state
  const [groupRules, setGroupRules] = useState<Record<string, GroupDefaultRule>>(
    {}
  );
  const [studentOverrides, setStudentOverrides] = useState<
    Record<string, PeriodPromotionDecision>
  >({});
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState('semua');
  const [onlyRiskyFilter, setOnlyRiskyFilter] = useState(false);
  const csvImportRef = useRef<HTMLInputElement | null>(null);
  const scheduledTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timerId of scheduledTimersRef.current) {
        window.clearTimeout(timerId);
      }
      scheduledTimersRef.current = [];
    };
  }, []);

  // Langkah 4 state
  const [uploadToDriveChecked, setUploadToDriveChecked] = useState(online);
  const [confirmText, setConfirmText] = useState('');
  const [executing, setExecuting] = useState(false);
  const [driveWarning, setDriveWarning] = useState<string | null>(null);
  const [completedState, setCompletedState] = useState<{
    result: ExecutePeriodCloseResult;
    driveResult?: UploadPeriodArchiveResult;
    archiveFile: SelfContainedArchiveFile;
    csvFiles: { recap: string; journals: string; alumni: string };
    filePrefix: string;
  } | null>(null);

  const selectedProgram = useMemo(
    () =>
      bundle.config.programs.find((p) => p.id === selectedProgramId) ||
      programs[0],
    [bundle.config.programs, programs, selectedProgramId]
  );

  const selectedCategory: GroupCategory | undefined = useMemo(
    () =>
      activeCategories.find((c) => c.id === selectedCategoryId) ||
      activeCategories[0],
    [activeCategories, selectedCategoryId]
  );

  const periodsForProgram = useMemo(
    () =>
      bundle.config.academic_periods.filter(
        (p) => p.program_id === selectedProgramId
      ),
    [bundle.config.academic_periods, selectedProgramId]
  );

  // Reset saat modal dibuka
  useEffect(() => {
    if (!isOpen) return;
    setStep((prev) => (prev === 1 ? prev : 1));
    setLoadError((prev) => (prev === null ? prev : null));
    setDriveWarning((prev) => (prev === null ? prev : null));
    setConfirmText((prev) => (prev === '' ? prev : ''));
    setCompletedState((prev) => (prev === null ? prev : null));
    setStudentOverrides((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    setSearchQuery((prev) => (prev === '' ? prev : ''));
    setGroupFilter((prev) => (prev === 'semua' ? prev : 'semua'));
    setOnlyRiskyFilter((prev) => (prev ? false : prev));
    const nextUpload = isOnlineMode();
    setUploadToDriveChecked((prev) => (prev === nextUpload ? prev : nextUpload));
  }, [isOpen]);

  // Sinkronkan kategori & periode saat program berubah
  useEffect(() => {
    if (!isOpen) return;
    const defaultCat = resolveDefaultCategoryForProgram(
      selectedProgramId,
      bundle
    );
    setSelectedCategoryId(defaultCat);

    const activePeriod =
      periodsForProgram.find((p) => p.is_active) || periodsForProgram[0];
    if (activePeriod) {
      setSelectedPeriodId(activePeriod.id);
      setCustomClosePeriodName(activePeriod.nama);
      setCustomCloseStart(activePeriod.tanggal_mulai);
      setCustomCloseEnd(activePeriod.tanggal_selesai);
      setCustomCloseCalendar(activePeriod.sistem_kalender);
      const nextDraft = suggestNextPeriodDraft(activePeriod);
      setNewPeriodName(nextDraft.nama);
      setNewPeriodCalendar(nextDraft.sistem_kalender);
      setNewPeriodStart(nextDraft.tanggal_mulai);
      setNewPeriodEnd(nextDraft.tanggal_selesai);
    } else {
      const today = getLocalDateString();
      const y = Number(today.slice(0, 4)) || 2026;
      setSelectedPeriodId('custom');
      setCustomClosePeriodName(`${y - 1}/${y}`);
      setCustomCloseStart(`${y - 1}-07-01`);
      setCustomCloseEnd(today);
      setCustomCloseCalendar('masehi');
      const nextDraft = suggestNextPeriodDraft(undefined);
      setNewPeriodName(nextDraft.nama);
      setNewPeriodCalendar(nextDraft.sistem_kalender);
      setNewPeriodStart(nextDraft.tanggal_mulai);
      setNewPeriodEnd(nextDraft.tanggal_selesai);
    }
  }, [selectedProgramId, isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectPeriodChange = (periodId: string) => {
    setSelectedPeriodId(periodId);
    const found = periodsForProgram.find((p) => p.id === periodId);
    if (found) {
      setCustomClosePeriodName(found.nama);
      setCustomCloseStart(found.tanggal_mulai);
      setCustomCloseEnd(found.tanggal_selesai);
      setCustomCloseCalendar(found.sistem_kalender);
      const nextDraft = suggestNextPeriodDraft(found);
      setNewPeriodName(nextDraft.nama);
      setNewPeriodCalendar(nextDraft.sistem_kalender);
      setNewPeriodStart(nextDraft.tanggal_mulai);
      setNewPeriodEnd(nextDraft.tanggal_selesai);
    }
  };

  const activeClosingPeriod: AcademicPeriod = useMemo(() => {
    const existing = periodsForProgram.find((p) => p.id === selectedPeriodId);
    if (existing) {
      return {
        ...existing,
        nama: customClosePeriodName.trim() || existing.nama,
        tanggal_mulai: customCloseStart || existing.tanggal_mulai,
        tanggal_selesai: customCloseEnd || existing.tanggal_selesai,
        sistem_kalender: customCloseCalendar,
      };
    }
    return {
      id: `per-${selectedProgramId}-${formatArchiveFileSlug(customClosePeriodName || 'lama')}`.slice(
        0,
        64
      ),
      program_id: selectedProgramId,
      nama: customClosePeriodName.trim() || 'Periode Berjalan',
      sistem_kalender: customCloseCalendar,
      tanggal_mulai: customCloseStart,
      tanggal_selesai: customCloseEnd,
      is_active: true,
    };
  }, [
    periodsForProgram,
    selectedPeriodId,
    selectedProgramId,
    customClosePeriodName,
    customCloseStart,
    customCloseEnd,
    customCloseCalendar,
  ]);

  // Daftar opsi grup yang tersedia pada kategori terpilih
  const allAvailableGroupOptions = useMemo(() => {
    const set = new Set<string>(selectedCategory?.opsi || []);
    for (const m of studentMetrics) {
      if (m.currentGroup) set.add(m.currentGroup);
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true })
    );
  }, [selectedCategory, studentMetrics]);

  // Kelompok grup yang benar-benar memiliki santri pada periode ini
  const populatedGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of studentMetrics) {
      const grp = m.currentGroup || '(Tanpa Grup)';
      counts.set(grp, (counts.get(grp) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([groupName, count]) => ({ groupName, count }))
      .sort((a, b) =>
        a.groupName.localeCompare(b.groupName, 'id', { numeric: true })
      );
  }, [studentMetrics]);

  // Langkah 1 -> Langkah 2: tarik seluruh monthly_recaps & monthly_journals periode
  const handleLoadPeriodAndContinue = async () => {
    if (!selectedProgram) return;
    if (!activeClosingPeriod.tanggal_mulai || !activeClosingPeriod.tanggal_selesai) {
      setLoadError('Tanggal mulai dan tanggal selesai periode wajib diisi.');
      return;
    }
    if (activeClosingPeriod.tanggal_mulai > activeClosingPeriod.tanggal_selesai) {
      setLoadError('Tanggal mulai periode tidak boleh melebihi tanggal selesai.');
      return;
    }
    if (!newPeriodName.trim() || !newPeriodStart || !newPeriodEnd) {
      setLoadError('Lengkapi nama dan rentang tanggal untuk Periode Baru.');
      return;
    }

    setLoadingPeriodData(true);
    setLoadError(null);

    try {
      const monthKeys = enumerateMonthKeys(
        activeClosingPeriod.tanggal_mulai,
        activeClosingPeriod.tanggal_selesai
      );

      // 1. Tarik seluruh rekap bulanan (terfilter program ini agar hemat read)
      const recapResult = await fetchMonthlyRecapsForRange(monthKeys, {
        programIds: [selectedProgram.id],
      });

      // 2. Tarik seluruh jurnal bulanan (putra, putri, dan gabungan bila ada) pada rentang periode
      const programHasCombined = bundle.schedules.some((sch) => {
        if (sch.unit !== 'semua') return false;
        const linkedAct = bundle.activities.find((a) => a.id === sch.activity_id);
        const schProg =
          sch.program_id?.trim() ||
          (linkedAct ? inferActivityProgramId(linkedAct) : 'ponpes');
        return schProg === selectedProgram.id;
      });
      const journalEntriesByDoc: Record<string, MonthlyJournalDoc> = {};
      await Promise.all(
        monthKeys.map(async (monthKey) => {
          const seenEntryIds = new Set<string>();
          for (const unit of ['putra', 'putri'] as const) {
            const jRes = await fetchMonthlyJournals(
              monthKey,
              selectedProgram.id,
              unit
            );
            const entryKeys = Object.keys(jRes.entries);
            if (entryKeys.length > 0) {
              for (const k of entryKeys) seenEntryIds.add(k);
              const key = `${monthKey}_${selectedProgram.id}_${unit}`;
              journalEntriesByDoc[key] = {
                month: monthKey,
                program_id: selectedProgram.id,
                unit,
                updated_at: jRes.updatedAt || getLocalDateTimeString(),
                entries: jRes.entries,
              };
            }
          }
          if (programHasCombined) {
            const allRes = await fetchMonthlyJournals(
              monthKey,
              selectedProgram.id,
              'semua'
            );
            const combinedOnlyEntries: Record<
              string,
              (typeof allRes.entries)[string]
            > = {};
            for (const [eid, entry] of Object.entries(allRes.entries)) {
              if (!seenEntryIds.has(eid)) {
                combinedOnlyEntries[eid] = entry;
              }
            }
            if (Object.keys(combinedOnlyEntries).length > 0) {
              const key = `${monthKey}_${selectedProgram.id}_semua`;
              journalEntriesByDoc[key] = {
                month: monthKey,
                program_id: selectedProgram.id,
                unit: 'semua',
                updated_at: allRes.updatedAt || getLocalDateTimeString(),
                entries: combinedOnlyEntries,
              };
            }
          }
        })
      );

      // Gabungkan seluruh entri rekap untuk kalkulator skor
      const mergedRecapLogs: Record<string, MonthlyRecapEntry> = {};
      for (const recapDoc of Object.values(recapResult.recapsByMonth)) {
        if (!recapDoc?.logs) continue;
        Object.assign(mergedRecapLogs, recapDoc.logs);
      }

      // Ambil seluruh santri aktif yang tergabung dalam kategori kelompok program terpilih
      const eligibleStudents = bundle.students.filter((s) => {
        const isActive =
          s.status ? s.status === 'aktif' : s.status_aktif !== false;
        if (!isActive) return false;
        const grp = getStudentCategoryString(s, selectedCategoryId);
        return grp.length > 0;
      });

      const computed: StudentComputedMetrics[] = eligibleStudents.map((s) => {
        const currentGroup = getStudentCategoryString(s, selectedCategoryId);
        const stats = calculateStudentProgramStats({
          student: s,
          program: selectedProgram,
          recapLogs: mergedRecapLogs,
          activities: bundle.activities,
          schedules: bundle.schedules,
          overrides,
          subjects: bundle.config.subjects,
          scoreSettings: bundle.config.score_settings,
          startDate: activeClosingPeriod.tanggal_mulai,
          endDate: activeClosingPeriod.tanggal_selesai,
          maxDate: activeClosingPeriod.tanggal_selesai,
          periodLabel: activeClosingPeriod.nama,
        });
        return {
          student: s,
          currentGroup,
          totalBeban: stats.totalWeight,
          satuan: stats.unitLabel,
          hadir: stats.hadirWeight,
          sakit: stats.sakitWeight,
          izin: stats.izinWeight,
          alfa: stats.alfaWeight,
          skorAkhir: stats.score,
        };
      });

      computed.sort((a, b) => {
        const grpCmp = a.currentGroup.localeCompare(b.currentGroup, 'id', {
          numeric: true,
        });
        if (grpCmp !== 0) return grpCmp;
        return a.student.nama.localeCompare(b.student.nama, 'id');
      });

      // Bangun aturan default massal untuk setiap grup
      const optionsPool = Array.from(
        new Set([
          ...(selectedCategory?.opsi || []),
          ...computed.map((c) => c.currentGroup).filter(Boolean),
        ])
      ).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));

      const nextGroupRules: Record<string, GroupDefaultRule> = {};
      for (const m of computed) {
        if (!nextGroupRules[m.currentGroup]) {
          nextGroupRules[m.currentGroup] = suggestGroupDefaultRule(
            m.currentGroup,
            optionsPool
          );
        }
      }

      setFetchedRecaps(recapResult.recapsByMonth);
      setFetchedJournals(journalEntriesByDoc);
      setStudentMetrics(computed);
      setGroupRules(nextGroupRules);
      setStudentOverrides({});
      setStep(2);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat rekap dan jurnal periode.'
      );
    } finally {
      setLoadingPeriodData(false);
    }
  };

  // Resolusi keputusan final untuk setiap santri (gabungan default Langkah 2 + override Langkah 3)
  const effectiveDecisions = useMemo<
    Record<string, PeriodPromotionDecision>
  >(() => {
    const out: Record<string, PeriodPromotionDecision> = {};
    for (const m of studentMetrics) {
      const ov = studentOverrides[m.student.id];
      if (ov) {
        out[m.student.id] = ov;
      } else {
        const rule = groupRules[m.currentGroup] || {
          outcome: 'tinggal_kelas' as const,
          nextGroup: m.currentGroup,
        };
        out[m.student.id] = {
          outcome: rule.outcome,
          nextGroup:
            rule.outcome === 'naik'
              ? rule.nextGroup || m.currentGroup
              : rule.outcome === 'tinggal_kelas'
                ? m.currentGroup
                : '',
        };
      }
    }
    return out;
  }, [studentMetrics, groupRules, studentOverrides]);

  // Statistik ringkas untuk Langkah 3 & 4
  const summaryCounts = useMemo(() => {
    let naik = 0;
    let tinggal = 0;
    let lulusProgram = 0;
    let lulusArsip = 0;
    let boyong = 0;

    for (const m of studentMetrics) {
      const dec = effectiveDecisions[m.student.id];
      switch (dec?.outcome) {
        case 'naik':
          naik++;
          break;
        case 'tinggal_kelas':
          tinggal++;
          break;
        case 'lulus_program':
          lulusProgram++;
          break;
        case 'lulus_arsip':
          lulusArsip++;
          break;
        case 'boyong':
          boyong++;
          break;
      }
    }

    const recapSessionCount = Object.values(fetchedRecaps).reduce(
      (sum, docItem) => sum + Object.keys(docItem.logs || {}).length,
      0
    );
    const journalEntryCount = Object.values(fetchedJournals).reduce(
      (sum, docItem) => sum + Object.keys(docItem.entries || {}).length,
      0
    );

    return {
      total: studentMetrics.length,
      naik,
      tinggal,
      lulusProgram,
      lulusArsip,
      boyong,
      totalArchived: lulusArsip + boyong,
      recapSessionCount,
      journalEntryCount,
    };
  }, [studentMetrics, effectiveDecisions, fetchedRecaps, fetchedJournals]);

  // Filter daftar santri di Langkah 3
  const filteredMetricsStep3 = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return studentMetrics.filter((m) => {
      if (groupFilter !== 'semua' && m.currentGroup !== groupFilter) {
        return false;
      }
      if (onlyRiskyFilter) {
        const lowScore = m.skorAkhir !== null && m.skorAkhir < 80;
        const hasAlfa = m.alfa > 0;
        if (!lowScore && !hasAlfa) return false;
      }
      if (q) {
        const hay = `${m.student.nama} ${m.student.nis} ${m.currentGroup}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [studentMetrics, groupFilter, onlyRiskyFilter, searchQuery]);

  // Ekspor & Impor CSV Penempatan di Langkah 3
  const handleExportPlacementCsv = () => {
    const headers = [
      'ID',
      'NIS',
      'Nama',
      'Unit',
      'GrupSaatIni',
      'Alfa',
      'SkorAkhir',
      'Hasil',
      'GrupTujuan',
      'Alasan',
    ];
    const escapeCell = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [headers.join(',')];
    for (const m of studentMetrics) {
      const dec = effectiveDecisions[m.student.id] || {
        outcome: 'tinggal_kelas',
        nextGroup: m.currentGroup,
      };
      lines.push(
        [
          escapeCell(m.student.id),
          escapeCell(m.student.nis),
          escapeCell(m.student.nama),
          escapeCell(m.student.unit),
          escapeCell(m.currentGroup),
          escapeCell(formatNum(m.alfa)),
          escapeCell(m.skorAkhir === null ? '-' : m.skorAkhir.toFixed(1)),
          escapeCell(dec.outcome),
          escapeCell(dec.nextGroup || ''),
          escapeCell(dec.reason || ''),
        ].join(',')
      );
    }
    const slug = formatArchiveFileSlug(
      `${selectedProgram?.nama || 'program'}_${activeClosingPeriod.nama}`
    );
    downloadCsvFile(`Penempatan_Kenaikan_${slug}.csv`, lines.join('\r\n'));
    onNotify('Template penempatan kenaikan kelas berhasil diunduh.');
  };

  const handleImportPlacementCsv = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      const rawLines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (rawLines.length < 2) {
        onNotify('File CSV penempatan kosong atau tidak memiliki baris data.');
        return;
      }
      const header = parseCsvLineSimple(rawLines[0]).map((h) =>
        h.toLowerCase().replace(/[^a-z0-9]/g, '')
      );
      const idIdx = header.indexOf('id');
      const nisIdx = header.indexOf('nis');
      const hasilIdx = header.indexOf('hasil');
      const tujuanIdx = header.indexOf('gruptujuan');
      const alasanIdx = header.indexOf('alasan');

      if (hasilIdx < 0 || (idIdx < 0 && nisIdx < 0)) {
        onNotify(
          'Kolom wajib CSV (ID/NIS dan Hasil) tidak ditemukan. Gunakan file hasil ekspor.'
        );
        return;
      }

      const byId = new Map(studentMetrics.map((m) => [m.student.id, m]));
      const byNis = new Map(
        studentMetrics.map((m) => [m.student.nis.trim().toLowerCase(), m])
      );
      const validOutcomes = new Set<PromotionOutcome>([
        'naik',
        'tinggal_kelas',
        'lulus_program',
        'lulus_arsip',
        'boyong',
      ]);

      const nextOverrides = { ...studentOverrides };
      let updated = 0;

      for (let i = 1; i < rawLines.length; i++) {
        const cols = parseCsvLineSimple(rawLines[i]);
        const idVal = idIdx >= 0 ? cols[idIdx] || '' : '';
        const nisVal = nisIdx >= 0 ? (cols[nisIdx] || '').toLowerCase() : '';
        const matched = (idVal && byId.get(idVal)) || (nisVal && byNis.get(nisVal));
        if (!matched) continue;

        const rawOutcome = (cols[hasilIdx] || '').toLowerCase() as PromotionOutcome;
        if (!validOutcomes.has(rawOutcome)) continue;

        const nextGroup = tujuanIdx >= 0 ? cols[tujuanIdx] || '' : '';
        const reason = alasanIdx >= 0 ? cols[alasanIdx] || '' : '';

        nextOverrides[matched.student.id] = {
          outcome: rawOutcome,
          nextGroup:
            rawOutcome === 'naik' || rawOutcome === 'tinggal_kelas'
              ? nextGroup || matched.currentGroup
              : '',
          ...(reason ? { reason } : {}),
        };
        updated++;
      }

      setStudentOverrides(nextOverrides);
      onNotify(`Berhasil menerapkan penempatan CSV untuk ${updated} santri.`);
    } catch {
      onNotify('Gagal membaca file CSV penempatan.');
    }
  };

  // Penyusun paket arsip (PeriodSummaryDoc + SelfContainedArchiveFile + 3 CSV)
  const buildArchiveArtifacts = (driveUrl?: string) => {
    const program = selectedProgram || bundle.config.programs[0];
    const nowStamp = getLocalDateTimeString();
    const todayStr = getLocalDateString();

    const studentsSummaryMap: Record<string, PeriodStudentSummary> = {};
    const archivedPreviewStudents: Student[] = [];

    for (const m of studentMetrics) {
      const dec = effectiveDecisions[m.student.id] || {
        outcome: 'tinggal_kelas' as const,
        nextGroup: m.currentGroup,
      };
      studentsSummaryMap[m.student.id] = {
        student_id: m.student.id,
        nama: m.student.nama,
        nis_saat_itu: m.student.nis,
        unit: m.student.unit,
        grup_saat_itu: m.currentGroup || '-',
        hasil_kenaikan: dec.outcome,
        total_beban: m.totalBeban,
        satuan: m.satuan,
        hadir: m.hadir,
        sakit: m.sakit,
        izin: m.izin,
        alfa: m.alfa,
        skor_akhir: m.skorAkhir,
      };

      if (dec.outcome === 'lulus_arsip' || dec.outcome === 'boyong') {
        archivedPreviewStudents.push({
          ...m.student,
          status: dec.outcome === 'boyong' ? 'boyong' : 'lulus',
          status_aktif: false,
          tanggal_nonaktif: m.student.tanggal_nonaktif || todayStr,
          alasan_nonaktif:
            dec.reason?.trim() ||
            (dec.outcome === 'boyong'
              ? `Boyong (${activeClosingPeriod.nama})`
              : `Lulus (${activeClosingPeriod.nama})`),
          riwayat_periode: {
            ...(m.student.riwayat_periode || {}),
            [activeClosingPeriod.id]: {
              grup: m.currentGroup || '-',
              hasil: dec.outcome,
            },
          },
        });
      }
    }

    const summaryDoc: PeriodSummaryDoc = {
      period_id: activeClosingPeriod.id,
      program_id: program.id,
      nama_periode: activeClosingPeriod.nama,
      closed_at: nowStamp,
      ...(driveUrl ? { drive_archive_url: driveUrl } : {}),
      students: studentsSummaryMap,
    };

    const archiveFile = buildSelfContainedArchive({
      period: activeClosingPeriod,
      program,
      scoreSettings: bundle.config.score_settings,
      groupCategories: bundle.config.group_categories,
      activities: bundle.activities,
      subjects: bundle.config.subjects,
      schedules: bundle.schedules,
      students: bundle.students,
      users: bundle.users,
      overrides,
      monthlyRecaps: fetchedRecaps,
      monthlyJournals: fetchedJournals,
      summary: summaryDoc,
      archivedStudents: archivedPreviewStudents,
      exportedAt: nowStamp,
    });

    const recapCsv = generatePeriodRecapCsv(summaryDoc);
    const journalsCsv = generatePeriodJournalsCsv(
      fetchedJournals,
      archiveFile.snapshot_master,
      program.nama
    );
    const alumniCsv = generateArchivedStudentsCsv(
      archivedPreviewStudents,
      activeClosingPeriod.nama
    );

    const filePrefix = formatArchiveFileSlug(
      `${activeClosingPeriod.nama}_${program.nama}`
    );

    return {
      summaryDoc,
      archiveFile,
      csvFiles: {
        recap: recapCsv,
        journals: journalsCsv,
        alumni: alumniCsv,
      },
      filePrefix,
    };
  };

  const handleDownloadLocalPackage = (
    overrideArtifacts?: ReturnType<typeof buildArchiveArtifacts>
  ) => {
    const artifacts = overrideArtifacts || buildArchiveArtifacts();
    const { archiveFile, csvFiles, filePrefix } = artifacts;

    downloadTextFile(
      `Arsip_Mandiri_${filePrefix}.json`,
      JSON.stringify(archiveFile, null, 2),
      'application/json;charset=utf-8'
    );
    const scheduleDownload = (fn: () => void, delayMs: number) => {
      const id = window.setTimeout(() => {
        scheduledTimersRef.current = scheduledTimersRef.current.filter(
          (t) => t !== id
        );
        fn();
      }, delayMs);
      scheduledTimersRef.current.push(id);
    };

    scheduleDownload(() => {
      downloadTextFile(
        `Rekap_Santri_${filePrefix}.csv`,
        csvFiles.recap,
        'text/csv;charset=utf-8'
      );
    }, 180);
    scheduleDownload(() => {
      downloadTextFile(
        `Buku_Jurnal_${filePrefix}.csv`,
        csvFiles.journals,
        'text/csv;charset=utf-8'
      );
    }, 360);
    scheduleDownload(() => {
      downloadTextFile(
        `Santri_Alumni_Boyong_${filePrefix}.csv`,
        csvFiles.alumni,
        'text/csv;charset=utf-8'
      );
    }, 540);

    onNotify('Paket arsip lokal (1 JSON + 3 CSV) sedang diunduh ke perangkat.');
  };

  const executeFinalClose = async (skipDriveUpload = false) => {
    if (!selectedProgram) return;
    setExecuting(true);
    setDriveWarning(null);

    try {
      const initialArtifacts = buildArchiveArtifacts();
      let driveResult: UploadPeriodArchiveResult | undefined;
      let driveUrl: string | undefined;

      if (uploadToDriveChecked && !skipDriveUpload) {
        driveResult = await uploadPeriodArchiveToDrive({
          periodFolder: activeClosingPeriod.nama,
          programFolder: selectedProgram.nama,
          files: [
            {
              name: `Arsip_Mandiri_${initialArtifacts.filePrefix}.json`,
              mimeType: 'application/json;charset=utf-8',
              content: JSON.stringify(initialArtifacts.archiveFile, null, 2),
            },
            {
              name: `Rekap_Santri_${initialArtifacts.filePrefix}.csv`,
              mimeType: 'text/csv;charset=utf-8',
              content: initialArtifacts.csvFiles.recap,
            },
            {
              name: `Buku_Jurnal_${initialArtifacts.filePrefix}.csv`,
              mimeType: 'text/csv;charset=utf-8',
              content: initialArtifacts.csvFiles.journals,
            },
            {
              name: `Santri_Alumni_Boyong_${initialArtifacts.filePrefix}.csv`,
              mimeType: 'text/csv;charset=utf-8',
              content: initialArtifacts.csvFiles.alumni,
            },
          ],
        });

        if (driveResult.ok && driveResult.folderUrl) {
          driveUrl = driveResult.folderUrl;
        } else {
          setDriveWarning(
            driveResult.error ||
              'Gagal mengunggah arsip ke Google Drive. Silakan unduh cadangan lokal sebelum melanjutkan.'
          );
          setExecuting(false);
          return;
        }
      }

      const finalArtifacts = driveUrl
        ? buildArchiveArtifacts(driveUrl)
        : initialArtifacts;

      const yearKey =
        activeClosingPeriod.tanggal_selesai?.slice(0, 4) ||
        getLocalDateString().slice(0, 4);

      const transitionResult = await executePeriodCloseTransition({
        currentBundle: bundle,
        period: activeClosingPeriod,
        targetCategoryId: selectedCategoryId,
        summary: finalArtifacts.summaryDoc,
        decisions: effectiveDecisions,
        nextPeriod: {
          program_id: selectedProgram.id,
          nama: newPeriodName.trim(),
          sistem_kalender: newPeriodCalendar,
          tanggal_mulai: newPeriodStart,
          tanggal_selesai: newPeriodEnd,
          is_active: true,
        },
        archiveYearKey: yearKey,
        driveArchiveUrl: driveUrl,
      });

      setCompletedState({
        result: transitionResult,
        driveResult,
        archiveFile: finalArtifacts.archiveFile,
        csvFiles: finalArtifacts.csvFiles,
        filePrefix: finalArtifacts.filePrefix,
      });

      onCompleted(transitionResult);
      onNotify(
        `Tutup periode "${activeClosingPeriod.nama}" berhasil diterapkan (${transitionResult.updatedCount} santri diproses).`
      );
    } catch (err) {
      setDriveWarning(
        err instanceof Error
          ? err.message
          : 'Gagal menjalankan proses tutup periode.'
      );
    } finally {
      setExecuting(false);
    }
  };

  if (!isOpen) return null;

  const expectedConfirmToken = activeClosingPeriod.nama.trim();
  const isConfirmMatched =
    confirmText.trim().toLowerCase() === expectedConfirmToken.toLowerCase() &&
    expectedConfirmToken.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="period-close-wizard-title"
    >
      <div className="w-full max-w-5xl max-h-[94vh] rounded-2xl bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        {/* Header Wizard */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="period-close-wizard-title"
                className="text-base font-bold text-slate-900 truncate"
              >
                Wizard Tutup Periode &amp; Kenaikan Kelas
              </h2>
              <p className="text-xs text-slate-500">
                Terisolasi per program — program lain tidak akan terpengaruh.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 flex items-center justify-center cursor-pointer disabled:opacity-40"
            aria-label="Tutup wizard"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Stepper Progress */}
        {!completedState && (
          <div className="px-5 py-3 border-b border-slate-200 bg-white">
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  { num: 1, label: 'Program & Periode' },
                  { num: 2, label: 'Peta Kenaikan' },
                  { num: 3, label: 'Review Santri' },
                  { num: 4, label: 'Arsip & Eksekusi' },
                ] as const
              ).map((item) => {
                const active = step === item.num;
                const done = step > item.num;
                return (
                  <div
                    key={item.num}
                    className={`rounded-xl px-2.5 py-2 border text-xs flex items-center gap-2 ${
                      active
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-900 font-semibold'
                        : done
                          ? 'border-emerald-200 bg-emerald-50/40 text-emerald-800 font-medium'
                          : 'border-slate-200 bg-slate-50 text-slate-500'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                        active
                          ? 'bg-emerald-700 text-white'
                          : done
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {done ? '✓' : item.num}
                    </span>
                    <span className="truncate hidden sm:inline">
                      {item.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Body Konten Wizard */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* LAYAR SUKSES */}
          {completedState && (
            <div className="max-w-2xl mx-auto py-4 space-y-5">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 text-center space-y-2">
                <CheckCircle2 className="w-12 h-12 text-emerald-700 mx-auto" />
                <h3 className="text-lg font-bold text-emerald-950">
                  Tutup Periode Berhasil Diterapkan
                </h3>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Periode{' '}
                  <strong>{activeClosingPeriod.nama}</strong> untuk program{' '}
                  <strong>{selectedProgram?.nama}</strong> telah dibekukan.{' '}
                  <strong>{completedState.result.updatedCount}</strong> santri
                  diperbarui dan{' '}
                  <strong>{completedState.result.archivedCount}</strong> santri
                  dipindahkan ke arsip alumni/boyong.
                </p>
              </div>

              {completedState.driveResult?.ok &&
                completedState.driveResult.folderUrl && (
                  <div className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold text-sky-900 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-sky-700" />
                        <span>Arsip Privat Tersimpan di Google Drive</span>
                      </div>
                      <p className="text-[11px] text-sky-800">
                        Folder arsip bersifat Restricted (hanya pemilik akun Drive pondok yang dapat membuka).
                      </p>
                    </div>
                    <a
                      href={completedState.driveResult.folderUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[40px] px-3.5 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
                    >
                      <span>Buka Folder Drive</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}

              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="text-xs font-bold text-slate-900">
                  Unduh Ulang Cadangan File Arsip
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        `Arsip_Mandiri_${completedState.filePrefix}.json`,
                        JSON.stringify(completedState.archiveFile, null, 2),
                        'application/json;charset=utf-8'
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Arsip Mandiri (.json)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        `Rekap_Santri_${completedState.filePrefix}.csv`,
                        completedState.csvFiles.recap,
                        'text/csv;charset=utf-8'
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Rekap Santri (.csv)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        `Buku_Jurnal_${completedState.filePrefix}.csv`,
                        completedState.csvFiles.journals,
                        'text/csv;charset=utf-8'
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Buku Jurnal (.csv)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        `Santri_Alumni_Boyong_${completedState.filePrefix}.csv`,
                        completedState.csvFiles.alumni,
                        'text/csv;charset=utf-8'
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Alumni &amp; Boyong (.csv)</span>
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-600 leading-relaxed">
                <strong className="text-slate-800">
                  Tip Penghematan Ruang Firestore:
                </strong>{' '}
                Setelah memastikan file arsip di Google Drive / perangkat lokal tersimpan aman, Anda dapat membersihkan log harian mentah periode ini secara bertahap <strong>per bulan satu per satu</strong> melalui tab <strong>Ringkasan Periode Lampau → Pembersihan Log Harian Lama</strong> agar aman terhadap kuota Spark Plan.
              </div>
            </div>
          )}

          {/* LANGKAH 1: PILIH PROGRAM & PERIODE */}
          {!completedState && step === 1 && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    1. Pilih Program Lembaga
                  </label>
                  <select
                    value={selectedProgramId}
                    onChange={(e) => setSelectedProgramId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  >
                    {programs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nama} ({p.counting_mode === 'per_jp' ? 'Berbasis JP' : 'Per Kegiatan'})
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500">
                    Misalnya tutup Madin di bulan Syawal tanpa mengubah tahun ajaran Sekolah Formal.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    2. Kategori Kelompok / Kelas Utama
                  </label>
                  <select
                    value={selectedCategoryId}
                    onChange={(e) => setSelectedCategoryId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  >
                    {activeCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nama} ({c.id})
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500">
                    Santri aktif yang memiliki grup pada kategori ini akan masuk daftar kenaikan kelas.
                  </p>
                </div>
              </div>

              {/* Periode yang Ditutup */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    Periode yang Akan Ditutup
                  </h3>
                  {periodsForProgram.length > 0 && (
                    <select
                      value={selectedPeriodId}
                      onChange={(e) => handleSelectPeriodChange(e.target.value)}
                      className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
                    >
                      {periodsForProgram.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.nama} {p.is_active ? '(Aktif)' : ''}
                        </option>
                      ))}
                      <option value="custom">+ Buat rentang kustom...</option>
                    </select>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600">
                      Nama Periode Ditutup
                    </label>
                    <input
                      type="text"
                      value={customClosePeriodName}
                      onChange={(e) => setCustomClosePeriodName(e.target.value)}
                      placeholder="Contoh: 2025/2026 atau 1446/1447 H"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600">
                      Mulai (Masehi)
                    </label>
                    <input
                      type="date"
                      value={customCloseStart}
                      onChange={(e) => setCustomCloseStart(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600">
                      Selesai (Masehi)
                    </label>
                    <input
                      type="date"
                      value={customCloseEnd}
                      onChange={(e) => setCustomCloseEnd(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {/* Periode Baru */}
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-emerald-950">
                    Periode Tahun Ajaran Baru (Langsung Diaktifkan)
                  </h3>
                  <p className="text-[11px] text-emerald-800 mt-0.5">
                    Periode baru ini akan otomatis berstatus Aktif untuk program{' '}
                    <strong>{selectedProgram?.nama}</strong> begitu tutup buku selesai.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-700">
                      Nama Periode Baru
                    </label>
                    <input
                      type="text"
                      value={newPeriodName}
                      onChange={(e) => setNewPeriodName(e.target.value)}
                      placeholder="Contoh: 2026/2027"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-700">
                      Sistem Kalender
                    </label>
                    <select
                      value={newPeriodCalendar}
                      onChange={(e) =>
                        setNewPeriodCalendar(
                          e.target.value === 'hijriah' ? 'hijriah' : 'masehi'
                        )
                      }
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    >
                      <option value="masehi">Masehi (Juli – Juni)</option>
                      <option value="hijriah">Hijriah (Syawal – Sya'ban)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-700">
                      Tanggal Mulai Baru
                    </label>
                    <input
                      type="date"
                      value={newPeriodStart}
                      onChange={(e) => setNewPeriodStart(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-700">
                      Tanggal Selesai Baru
                    </label>
                    <input
                      type="date"
                      value={newPeriodEnd}
                      onChange={(e) => setNewPeriodEnd(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {loadError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{loadError}</span>
                </div>
              )}
            </div>
          )}

          {/* LANGKAH 2: PETA KENAIKAN KELAS MASSAL */}
          {!completedState && step === 2 && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  Program: <strong className="text-slate-900">{selectedProgram?.nama}</strong> ·
                  Periode: <strong className="text-slate-900">{activeClosingPeriod.nama}</strong> ·
                  Peserta: <strong className="text-emerald-800">{studentMetrics.length} santri</strong>
                </div>
                <div className="text-slate-500">
                  {summaryCounts.recapSessionCount} sesi rekap · {summaryCounts.journalEntryCount} jurnal ditemukan
                </div>
              </div>

              {populatedGroups.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
                  Tidak ada santri aktif yang tergabung pada kategori{' '}
                  <strong>{selectedCategory?.nama}</strong>. Kembali ke Langkah 1 untuk memilih kategori lain.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs text-slate-600">
                    Tentukan aturan kenaikan default per kelas/grup. Di langkah berikutnya Anda tetap dapat mengubah status santri satu per satu (misal yang tinggal kelas atau boyong).
                  </p>

                  {populatedGroups.map(({ groupName, count }) => {
                    const rule = groupRules[groupName] || {
                      outcome: 'tinggal_kelas',
                      nextGroup: groupName,
                    };

                    return (
                      <div
                        key={groupName}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                      >
                        <div className="md:col-span-3 flex items-center justify-between md:block">
                          <div className="text-sm font-bold text-slate-900">
                            {groupName}
                          </div>
                          <div className="text-xs text-slate-500 inline-flex items-center gap-1 mt-0.5">
                            <Users className="w-3.5 h-3.5" />
                            <span>{count} santri</span>
                          </div>
                        </div>

                        <div className="md:col-span-5">
                          <select
                            value={rule.outcome}
                            onChange={(e) => {
                              const nextOutcome = e.target
                                .value as GroupDefaultRule['outcome'];
                              setGroupRules((prev) => ({
                                ...prev,
                                [groupName]: {
                                  ...rule,
                                  outcome: nextOutcome,
                                  nextGroup:
                                    nextOutcome === 'naik'
                                      ? rule.nextGroup || groupName
                                      : nextOutcome === 'tinggal_kelas'
                                        ? groupName
                                        : '',
                                },
                              }));
                            }}
                            className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                          >
                            <option value="naik">Naik ke Grup / Kelas Baru</option>
                            <option value="tinggal_kelas">
                              Tinggal / Tetap di Grup Sama
                            </option>
                            <option value="lulus_program">
                              Lulus Program Saja (Tetap Aktif di Program Lain)
                            </option>
                            <option value="lulus_arsip">
                              Lulus &amp; Arsipkan sebagai Alumni
                            </option>
                          </select>
                        </div>

                        <div className="md:col-span-4">
                          {rule.outcome === 'naik' ? (
                            <div className="flex gap-1.5">
                              {!rule.customMode ? (
                                <select
                                  value={
                                    allAvailableGroupOptions.includes(rule.nextGroup)
                                      ? rule.nextGroup
                                      : '__custom__'
                                  }
                                  onChange={(e) => {
                                    if (e.target.value === '__custom__') {
                                      setGroupRules((prev) => ({
                                        ...prev,
                                        [groupName]: {
                                          ...rule,
                                          customMode: true,
                                          nextGroup: '',
                                        },
                                      }));
                                    } else {
                                      setGroupRules((prev) => ({
                                        ...prev,
                                        [groupName]: {
                                          ...rule,
                                          nextGroup: e.target.value,
                                        },
                                      }));
                                    }
                                  }}
                                  className="w-full min-h-[40px] rounded-xl border border-emerald-300 bg-emerald-50/40 px-3 text-xs font-semibold text-emerald-950"
                                >
                                  {allAvailableGroupOptions.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                  <option value="__custom__">
                                    + Ketik nama grup baru...
                                  </option>
                                </select>
                              ) : (
                                <>
                                  <input
                                    type="text"
                                    value={rule.nextGroup}
                                    onChange={(e) =>
                                      setGroupRules((prev) => ({
                                        ...prev,
                                        [groupName]: {
                                          ...rule,
                                          nextGroup: e.target.value,
                                        },
                                      }))
                                    }
                                    placeholder="Nama grup tujuan..."
                                    className="w-full min-h-[40px] rounded-xl border border-emerald-300 bg-white px-3 text-xs text-slate-900"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setGroupRules((prev) => ({
                                        ...prev,
                                        [groupName]: {
                                          ...rule,
                                          customMode: false,
                                          nextGroup:
                                            allAvailableGroupOptions[0] ||
                                            groupName,
                                        },
                                      }))
                                    }
                                    className="px-2.5 rounded-xl border border-slate-200 text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
                                    title="Pilih dari daftar"
                                  >
                                    Daftar
                                  </button>
                                </>
                              )}
                            </div>
                          ) : (
                            <div className="text-xs text-slate-500 px-2">
                              {rule.outcome === 'tinggal_kelas'
                                ? `Tetap di ${groupName}`
                                : rule.outcome === 'lulus_program'
                                  ? 'Grup program dikosongkan, santri tetap aktif'
                                  : 'Dipindah ke Arsip Alumni'}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* LANGKAH 3: REVIEW & PENGECUALIAN PER SANTRI */}
          {!completedState && step === 3 && (
            <div className="space-y-4">
              {/* Toolbar filter + CSV */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Cari nama atau NIS santri..."
                      className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-xs text-slate-900"
                    />
                  </div>
                  <select
                    value={groupFilter}
                    onChange={(e) => setGroupFilter(e.target.value)}
                    className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-800"
                  >
                    <option value="semua">Semua Grup ({studentMetrics.length})</option>
                    {populatedGroups.map((g) => (
                      <option key={g.groupName} value={g.groupName}>
                        {g.groupName} ({g.count})
                      </option>
                    ))}
                  </select>
                  <label className="min-h-[40px] px-3 rounded-xl border border-amber-200 bg-amber-50/70 inline-flex items-center gap-2 text-xs font-medium text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyRiskyFilter}
                      onChange={(e) => setOnlyRiskyFilter(e.target.checked)}
                      className="rounded border-amber-400 text-amber-700"
                    />
                    <span>Sorot Alfa / Skor &lt; 80</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportPlacementCsv}
                    className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Ekspor CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => csvImportRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Impor CSV</span>
                  </button>
                  <input
                    ref={csvImportRef}
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    onChange={handleImportPlacementCsv}
                  />
                </div>
              </div>

              {/* Strip Ringkasan Real-time */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 py-2 px-2">
                  <div className="text-[10px] font-semibold text-emerald-700">Naik</div>
                  <div className="text-base font-bold text-emerald-950 tabular-nums">{summaryCounts.naik}</div>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 py-2 px-2">
                  <div className="text-[10px] font-semibold text-amber-700">Tinggal Kelas</div>
                  <div className="text-base font-bold text-amber-950 tabular-nums">{summaryCounts.tinggal}</div>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50/60 py-2 px-2">
                  <div className="text-[10px] font-semibold text-sky-700">Lulus Program</div>
                  <div className="text-base font-bold text-sky-950 tabular-nums">{summaryCounts.lulusProgram}</div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 py-2 px-2">
                  <div className="text-[10px] font-semibold text-indigo-700">Lulus Alumni</div>
                  <div className="text-base font-bold text-indigo-950 tabular-nums">{summaryCounts.lulusArsip}</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/60 py-2 px-2 col-span-2 sm:col-span-1">
                  <div className="text-[10px] font-semibold text-rose-700">Boyong</div>
                  <div className="text-base font-bold text-rose-950 tabular-nums">{summaryCounts.boyong}</div>
                </div>
              </div>

              {/* Daftar Santri */}
              <div className="space-y-2 max-h-[44vh] overflow-y-auto pr-1">
                {filteredMetricsStep3.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                    Tidak ada santri yang sesuai dengan filter pencarian.
                  </div>
                ) : (
                  filteredMetricsStep3.map((m) => {
                    const dec = effectiveDecisions[m.student.id] || {
                      outcome: 'tinggal_kelas' as const,
                      nextGroup: m.currentGroup,
                    };
                    const isOverridden = Boolean(studentOverrides[m.student.id]);
                    const scoreColor = getProgramScoreColorClass(m.skorAkhir);
                    const isRisky =
                      m.alfa >= 3 || (m.skorAkhir !== null && m.skorAkhir < 80);

                    const updateStudentDecision = (
                      patch: Partial<PeriodPromotionDecision>
                    ) => {
                      setStudentOverrides((prev) => ({
                        ...prev,
                        [m.student.id]: {
                          ...dec,
                          ...patch,
                        },
                      }));
                    };

                    return (
                      <div
                        key={m.student.id}
                        className={`rounded-xl border p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                          isOverridden
                            ? 'border-amber-300 bg-amber-50/30'
                            : isRisky
                              ? 'border-rose-200 bg-rose-50/20'
                              : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">
                              {m.student.nama}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              {m.student.nis}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              · {UNIT_LABELS[m.student.unit]} ·{' '}
                              <strong className="text-slate-700">{m.currentGroup}</strong>
                            </span>
                            {isOverridden && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                                Pengecualian
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                            <span className="text-slate-600">
                              Skor:{' '}
                              <strong className={scoreColor}>
                                {m.skorAkhir === null ? '—' : m.skorAkhir.toFixed(1)}
                              </strong>
                            </span>
                            <span
                              className={
                                m.alfa > 0
                                  ? 'text-rose-700 font-semibold'
                                  : 'text-slate-500'
                              }
                            >
                              Alfa: {formatNum(m.alfa)} {m.satuan}
                            </span>
                            <span className="text-slate-500">
                              S: {formatNum(m.sakit)} · I: {formatNum(m.izin)}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                          <select
                            value={dec.outcome}
                            onChange={(e) => {
                              const nextOutcome = e.target
                                .value as PromotionOutcome;
                              updateStudentDecision({
                                outcome: nextOutcome,
                                nextGroup:
                                  nextOutcome === 'tinggal_kelas'
                                    ? m.currentGroup
                                    : nextOutcome === 'naik'
                                      ? dec.nextGroup ||
                                        groupRules[m.currentGroup]?.nextGroup ||
                                        m.currentGroup
                                      : '',
                              });
                            }}
                            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900"
                          >
                            <option value="naik">Naik Kelas</option>
                            <option value="tinggal_kelas">Tinggal Kelas</option>
                            <option value="lulus_program">
                              Lulus Program Saja (Tetap Aktif)
                            </option>
                            <option value="lulus_arsip">
                              Lulus &amp; Arsipkan (Alumni)
                            </option>
                            <option value="boyong">
                              Boyong / Keluar &amp; Arsipkan
                            </option>
                          </select>

                          {(dec.outcome === 'naik' ||
                            dec.outcome === 'tinggal_kelas') && (
                            <input
                              type="text"
                              list={`grp-options-${selectedCategoryId}`}
                              value={dec.nextGroup || ''}
                              onChange={(e) =>
                                updateStudentDecision({
                                  nextGroup: e.target.value,
                                })
                              }
                              placeholder={
                                dec.outcome === 'tinggal_kelas'
                                  ? 'Grup tetap / paralel'
                                  : 'Grup tujuan'
                              }
                              className="w-full sm:w-32 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                            />
                          )}

                          {dec.outcome === 'boyong' && (
                            <input
                              type="text"
                              value={dec.reason || ''}
                              onChange={(e) =>
                                updateStudentDecision({
                                  reason: e.target.value,
                                })
                              }
                              placeholder="Alasan singkat boyong..."
                              className="w-full sm:w-44 min-h-[38px] rounded-lg border border-rose-300 bg-white px-2.5 text-xs text-slate-900"
                            />
                          )}

                          {isOverridden && (
                            <button
                              type="button"
                              onClick={() =>
                                setStudentOverrides((prev) => {
                                  const copy = { ...prev };
                                  delete copy[m.student.id];
                                  return copy;
                                })
                              }
                              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                              title="Kembalikan ke default grup"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <datalist id={`grp-options-${selectedCategoryId}`}>
                {allAvailableGroupOptions.map((opt) => (
                  <option key={opt} value={opt} />
                ))}
              </datalist>
            </div>
          )}

          {/* LANGKAH 4: KUNCI ARSIP & EKSEKUSI */}
          {!completedState && step === 4 && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  Ringkasan Tutup Periode ({selectedProgram?.nama})
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-xl bg-white border border-slate-200 p-3">
                    <div className="text-slate-500">Periode Ditutup</div>
                    <div className="font-bold text-slate-900 mt-0.5">
                      {activeClosingPeriod.nama}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white border border-slate-200 p-3">
                    <div className="text-slate-500">Periode Baru Aktif</div>
                    <div className="font-bold text-emerald-800 mt-0.5">
                      {newPeriodName}
                    </div>
                  </div>
                  <div className="rounded-xl bg-white border border-slate-200 p-3 col-span-2 sm:col-span-1">
                    <div className="text-slate-500">Arsip Dibekukan</div>
                    <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                      {summaryCounts.recapSessionCount} sesi ·{' '}
                      {summaryCounts.journalEntryCount} jurnal
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center pt-1">
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 py-2">
                    <div className="text-[11px] text-emerald-700">Naik Kelas</div>
                    <div className="text-lg font-extrabold text-emerald-950 tabular-nums">
                      {summaryCounts.naik}
                    </div>
                  </div>
                  <div className="rounded-xl bg-amber-50 border border-amber-200 py-2">
                    <div className="text-[11px] text-amber-700">Tinggal Kelas</div>
                    <div className="text-lg font-extrabold text-amber-950 tabular-nums">
                      {summaryCounts.tinggal}
                    </div>
                  </div>
                  <div className="rounded-xl bg-sky-50 border border-sky-200 py-2">
                    <div className="text-[11px] text-sky-700">Lulus Program Saja</div>
                    <div className="text-lg font-extrabold text-sky-950 tabular-nums">
                      {summaryCounts.lulusProgram}
                    </div>
                  </div>
                  <div className="rounded-xl bg-rose-50 border border-rose-200 py-2">
                    <div className="text-[11px] text-rose-700">Diarsipkan Alumni/Boyong</div>
                    <div className="text-lg font-extrabold text-rose-950 tabular-nums">
                      {summaryCounts.totalArchived}
                    </div>
                  </div>
                </div>
              </div>

              {/* Pengamanan Arsip */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  Pengamanan Paket Arsip (JSON Mandiri + 3 File CSV)
                </h3>

                <label className="flex items-start gap-3 p-3 rounded-xl border border-sky-200 bg-sky-50/50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uploadToDriveChecked}
                    onChange={(e) => setUploadToDriveChecked(e.target.checked)}
                    className="mt-0.5 rounded border-sky-400 text-sky-700"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-sky-950 flex items-center gap-1.5">
                      <CloudUpload className="w-4 h-4 text-sky-700" />
                      <span>
                        Kirim Arsip Mandiri (JSON + 3 file CSV) otomatis ke Google Drive (Privat)
                      </span>
                    </div>
                    <p className="text-[11px] text-sky-800">
                      Disimpan di folder <code className="font-mono">FH-Disiplin-Arsip/{activeClosingPeriod.nama}/{selectedProgram?.nama}</code> dengan akses Restricted (hanya pemilik akun Drive).
                    </p>
                  </div>
                </label>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
                  <div className="text-xs text-slate-600">
                    Simpan salinan cadangan langsung ke perangkat Anda sekarang (selalu tersedia meski Drive sedang offline).
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDownloadLocalPackage()}
                    className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Unduh Paket Arsip ke Perangkat (.json &amp; .csv)</span>
                  </button>
                </div>
              </div>

              {driveWarning && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-3">
                  <div className="flex items-start gap-2.5 text-xs text-amber-900">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                    <div>
                      <div className="font-bold">Kendala Upload Google Drive</div>
                      <p className="mt-0.5">{driveWarning}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleDownloadLocalPackage()}
                      className="min-h-[38px] px-3 rounded-xl bg-white border border-amber-300 text-xs font-semibold text-amber-900 cursor-pointer"
                    >
                      Unduh Cadangan Lokal
                    </button>
                    <button
                      type="button"
                      onClick={() => executeFinalClose(true)}
                      disabled={executing || !isConfirmMatched}
                      className="min-h-[38px] px-3 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Lanjutkan Tutup Periode Tanpa Drive
                    </button>
                  </div>
                </div>
              )}

              {/* Konfirmasi Ketik */}
              <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-4 space-y-2.5">
                <div className="flex items-start gap-2 text-xs text-rose-900">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-700" />
                  <span>
                    <strong>Perhatian:</strong> Menekan tombol eksekusi akan membekukan rapor periode{' '}
                    <strong>{activeClosingPeriod.nama}</strong>, mengubah kelas santri pada program{' '}
                    <strong>{selectedProgram?.nama}</strong>, memindahkan santri alumni/boyong ke arsip, dan mengaktifkan periode baru{' '}
                    <strong>{newPeriodName}</strong>.
                  </span>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-rose-950">
                    Ketik persis <code className="font-mono px-1.5 py-0.5 rounded bg-white border border-rose-200">{expectedConfirmToken}</code> untuk konfirmasi:
                  </label>
                  <input
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder={expectedConfirmToken}
                    className="w-full min-h-[42px] rounded-xl border border-rose-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigasi Wizard */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3">
          {completedState ? (
            <div className="w-full flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-6 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold cursor-pointer"
              >
                Selesai &amp; Tutup
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  if (step === 1) onClose();
                  else setStep((prev) => (prev - 1) as WizardStep);
                }}
                disabled={loadingPeriodData || executing}
                className="min-h-[42px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{step === 1 ? 'Batal' : 'Kembali'}</span>
              </button>

              {step === 1 && (
                <button
                  type="button"
                  onClick={handleLoadPeriodAndContinue}
                  disabled={loadingPeriodData}
                  className="min-h-[42px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {loadingPeriodData ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Menghitung Skor Periode...</span>
                    </>
                  ) : (
                    <>
                      <span>Muat Data &amp; Lanjut</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              )}

              {step === 2 && (
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  disabled={studentMetrics.length === 0}
                  className="min-h-[42px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <span>Review Per Santri</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}

              {step === 3 && (
                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="min-h-[42px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <span>Lanjut ke Arsip &amp; Eksekusi</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}

              {step === 4 && (
                <button
                  type="button"
                  onClick={() => executeFinalClose(false)}
                  disabled={executing || !isConfirmMatched}
                  className="min-h-[42px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-45"
                >
                  {executing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Menyimpan Arsip &amp; Menerapkan...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Tutup Periode &amp; Terapkan Kenaikan Kelas</span>
                    </>
                  )}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
