import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CalendarRange,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  ListPlus,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AcademicPeriod,
  CountingMode,
  DisciplinePillar,
  GroupCategory,
  MasterConfigBundle,
  MasterDataBundle,
  Program,
  ScoreSettings,
  Subject,
} from '../../types';
import { formatShortIndonesianDate, getLocalDateString } from '../../utils/dateUtils';
import {
  getActivityDefaultWeight,
  getActivityPillarId,
  getDisciplinePillars,
  getPillarWarningThreshold,
  inferActivityProgramId,
} from '../../utils/masterConfigUtils';

export interface AdminConfigPanelProps {
  bundle: MasterDataBundle;
  onSaveConfig: (nextConfig: MasterConfigBundle) => Promise<void>;
  saving?: boolean;
}

type ConfigSubSection = 'programs' | 'categories' | 'subjects' | 'periods';

const BUILTIN_PROGRAM_IDS = new Set(['ponpes', 'madin', 'formal']);
const BUILTIN_PILLAR_IDS = new Set(['ibadah', 'pesantren', 'formal']);
const BUILTIN_CATEGORY_IDS = new Set([
  'kelompok_belajar',
  'kelas_madin',
  'kelas_formal',
]);

function slugifyId(raw: string, prefix: string): string {
  const base = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (base) return base;
  return `${prefix}_${Date.now().toString(36)}`;
}

function makeUniqueId(base: string, existingIds: Set<string>): string {
  if (!existingIds.has(base)) return base;
  let counter = 2;
  while (existingIds.has(`${base}_${counter}`)) {
    counter++;
  }
  return `${base}_${counter}`;
}

function cloneConfig(config: MasterConfigBundle): MasterConfigBundle {
  const pillars = getDisciplinePillars(config.score_settings).map((p) => ({
    ...p,
  }));
  const activityPillarMap: Record<string, string> = {};
  if (config.score_settings?.activity_pillar_map) {
    for (const [k, v] of Object.entries(
      config.score_settings.activity_pillar_map
    )) {
      if (k && v) activityPillarMap[k] = v;
    }
  }
  const activityDefaultWeight: Record<string, number> = {};
  if (config.score_settings?.activity_default_weight) {
    for (const [k, v] of Object.entries(
      config.score_settings.activity_default_weight
    )) {
      if (k && Number.isFinite(v) && v >= 1) {
        activityDefaultWeight[k] = Math.min(12, Math.max(1, Math.round(v)));
      }
    }
  }

  const activityTeacherLabel: Record<string, string> = {};
  if (config.score_settings?.activity_teacher_label) {
    for (const [k, v] of Object.entries(
      config.score_settings.activity_teacher_label
    )) {
      const cleanK = String(k || '').trim();
      const cleanV = String(v || '').trim().slice(0, 32);
      if (cleanK && cleanV && cleanV.toLowerCase() !== 'guru') {
        activityTeacherLabel[cleanK] = cleanV;
      }
    }
  }

  return {
    programs: (config.programs || []).map((p) => ({ ...p })),
    group_categories: (config.group_categories || []).map((c) => ({
      ...c,
      opsi: [...(c.opsi || [])],
      ...(c.jumlah_lapis === 2
        ? {
            jumlah_lapis: 2 as const,
            sub_opsi: [...(c.sub_opsi || [])],
          }
        : { jumlah_lapis: 1 as const }),
    })),
    subjects: (config.subjects || []).map((s) => ({ ...s })),
    academic_periods: (config.academic_periods || []).map((ap) => ({ ...ap })),
    score_settings: {
      penalti_sakit: config.score_settings?.penalti_sakit ?? 0,
      penalti_izin: config.score_settings?.penalti_izin ?? 0.25,
      penalti_alfa: config.score_settings?.penalti_alfa ?? 1,
      pillars,
      activity_pillar_map: activityPillarMap,
      activity_default_weight: activityDefaultWeight,
      activity_teacher_label: activityTeacherLabel,
      pillar_warning_threshold: getPillarWarningThreshold(
        config.score_settings
      ),
    },
    ...(config.updated_at ? { updated_at: config.updated_at } : {}),
  };
}

/**
 * Strips undefined/empty optional properties so the payload strictly matches
 * firestore.rules (isValidConfigBundleDoc) and produces stable dirty-comparisons.
 */
function sanitizeConfigForComparison(
  config: MasterConfigBundle
): Omit<MasterConfigBundle, 'updated_at'> {
  const programs: Program[] = config.programs.slice(0, 50).map((p) => {
    const cleanRef = (p.label_referensi || '').trim();
    const cleanFollowUp = (p.label_tindak_lanjut || '').trim();
    const base: Program = {
      id: p.id.trim(),
      nama: p.nama.trim() || p.id.trim(),
      counting_mode: p.counting_mode === 'per_jp' ? 'per_jp' : 'per_kegiatan',
      satuan_label:
        p.satuan_label.trim() ||
        (p.counting_mode === 'per_jp' ? 'JP' : 'Kegiatan'),
      bobot_skor: Number.isFinite(p.bobot_skor)
        ? Math.min(100, Math.max(0, Number(p.bobot_skor)))
        : 0,
      tampil_jurnal_wali: Boolean(p.tampil_jurnal_wali),
      aktif: p.aktif !== false,
    };
    if (cleanRef) base.label_referensi = cleanRef;
    if (cleanFollowUp) base.label_tindak_lanjut = cleanFollowUp;
    return base;
  });

  const group_categories: GroupCategory[] = [...config.group_categories]
    .slice(0, 50)
    .sort((a, b) => a.urutan - b.urutan)
    .map((c, idx) => {
      const mode_pilih: 'single' | 'multi' =
        c.mode_pilih === 'multi' ? 'multi' : 'single';
      const jumlah_lapis: 1 | 2 =
        mode_pilih === 'multi' ? 1 : c.jumlah_lapis === 2 ? 2 : 1;
      const base: GroupCategory = {
        id: c.id.trim(),
        nama: c.nama.trim() || c.id.trim(),
        mode_pilih,
        jumlah_lapis,
        opsi: Array.from(
          new Set(
            (c.opsi || [])
              .map((o) => o.trim())
              .filter((o) => o.length > 0 && o !== '-')
          )
        ),
        urutan:
          Number.isFinite(c.urutan) && c.urutan > 0
            ? Math.round(c.urutan)
            : idx + 1,
        aktif: c.aktif !== false,
      };
      if (jumlah_lapis === 2) {
        base.sub_opsi = Array.from(
          new Set(
            (c.sub_opsi || [])
              .map((o) => o.trim())
              .filter((o) => o.length > 0 && o !== '-')
          )
        );
      }
      return base;
    });

  const subjects: Subject[] = config.subjects
    .slice(0, 500)
    .filter((s) => s.nama_mapel.trim().length > 0)
    .map((s) => {
      const cleanKode = (s.kode || '').trim();
      const entry: Subject = {
        id: s.id.trim(),
        program_id: s.program_id.trim() || 'formal',
        nama_mapel: s.nama_mapel.trim(),
        aktif: s.aktif !== false,
      };
      if (cleanKode) entry.kode = cleanKode;
      return entry;
    });

  const academic_periods: AcademicPeriod[] = config.academic_periods
    .slice(0, 100)
    .map((ap) => ({
      id: ap.id.trim(),
      program_id: ap.program_id.trim() || 'ponpes',
      nama: ap.nama.trim() || ap.id.trim(),
      sistem_kalender: ap.sistem_kalender === 'hijriah' ? 'hijriah' : 'masehi',
      tanggal_mulai: ap.tanggal_mulai.trim(),
      tanggal_selesai: ap.tanggal_selesai.trim(),
      is_active: Boolean(ap.is_active),
    }));

  const sanitizedPillars: DisciplinePillar[] = getDisciplinePillars(
    config.score_settings
  )
    .slice(0, 30)
    .sort((a, b) => a.urutan - b.urutan)
    .map((p, idx) => {
      const entry: DisciplinePillar = {
        id: p.id.trim(),
        nama: p.nama.trim() || p.id.trim(),
        bobot: Number.isFinite(p.bobot)
          ? Math.min(100, Math.max(0, Math.round(p.bobot)))
          : 0,
        urutan:
          Number.isFinite(p.urutan) && p.urutan > 0
            ? Math.round(p.urutan)
            : idx + 1,
        aktif: p.aktif !== false,
      };
      if (
        typeof p.batas_alfa_kritis === 'number' &&
        Number.isFinite(p.batas_alfa_kritis) &&
        p.batas_alfa_kritis > 0
      ) {
        entry.batas_alfa_kritis = Math.min(
          100,
          Math.round(p.batas_alfa_kritis)
        );
      }
      return entry;
    });

  const validPillarIds = new Set(sanitizedPillars.map((p) => p.id));

  const sortedActivityPillarMap: Record<string, string> = {};
  if (config.score_settings.activity_pillar_map) {
    Object.keys(config.score_settings.activity_pillar_map)
      .sort()
      .forEach((actId) => {
        const cleanActId = actId.trim();
        const pillarId = String(
          config.score_settings.activity_pillar_map?.[actId] || ''
        ).trim();
        if (cleanActId && pillarId && validPillarIds.has(pillarId)) {
          sortedActivityPillarMap[cleanActId] = pillarId;
        }
      });
  }

  const sortedActivityDefaultWeight: Record<string, number> = {};
  if (config.score_settings.activity_default_weight) {
    Object.keys(config.score_settings.activity_default_weight)
      .sort()
      .forEach((actId) => {
        const cleanActId = actId.trim();
        const rawW = Number(
          config.score_settings.activity_default_weight?.[actId]
        );
        if (cleanActId && Number.isFinite(rawW) && rawW >= 1) {
          sortedActivityDefaultWeight[cleanActId] = Math.min(
            12,
            Math.max(1, Math.round(rawW))
          );
        }
      });
  }

  const sortedActivityTeacherLabel: Record<string, string> = {};
  if (config.score_settings.activity_teacher_label) {
    Object.keys(config.score_settings.activity_teacher_label)
      .sort()
      .forEach((actId) => {
        const cleanActId = actId.trim();
        const cleanLabel = String(
          config.score_settings.activity_teacher_label?.[actId] || ''
        )
          .trim()
          .slice(0, 32);
        if (cleanActId && cleanLabel && cleanLabel.toLowerCase() !== 'guru') {
          sortedActivityTeacherLabel[cleanActId] = cleanLabel;
        }
      });
  }

  const score_settings: ScoreSettings = {
    penalti_sakit: Number.isFinite(config.score_settings.penalti_sakit)
      ? Math.max(0, Number(config.score_settings.penalti_sakit))
      : 0,
    penalti_izin: Number.isFinite(config.score_settings.penalti_izin)
      ? Math.max(0, Number(config.score_settings.penalti_izin))
      : 0.25,
    penalti_alfa: Number.isFinite(config.score_settings.penalti_alfa)
      ? Math.max(0, Number(config.score_settings.penalti_alfa))
      : 1,
    pillars: sanitizedPillars,
    activity_pillar_map: sortedActivityPillarMap,
    activity_default_weight: sortedActivityDefaultWeight,
    activity_teacher_label: sortedActivityTeacherLabel,
    pillar_warning_threshold: getPillarWarningThreshold(config.score_settings),
  };

  return {
    programs,
    group_categories,
    subjects,
    academic_periods,
    score_settings,
  };
}

function parseBulkOptions(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,;]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item !== '-')
    )
  );
}

export const AdminConfigPanel: React.FC<AdminConfigPanelProps> = ({
  bundle,
  onSaveConfig,
  saving = false,
}) => {
  const [section, setSection] = useState<ConfigSubSection>('programs');
  const [draft, setDraft] = useState<MasterConfigBundle>(() =>
    cloneConfig(bundle.config)
  );
  const [localSaving, setLocalSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Sync draft when server config changes (e.g. after save or manual refresh)
  const syncSignature = `${bundle.dataVersion}_${bundle.config.updated_at || ''}`;
  useEffect(() => {
    setDraft(cloneConfig(bundle.config));
    setSaveError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncSignature]);

  const isBusy = saving || localSaving;

  const isDirty = useMemo(() => {
    const baseStr = JSON.stringify(sanitizeConfigForComparison(bundle.config));
    const draftStr = JSON.stringify(sanitizeConfigForComparison(draft));
    return baseStr !== draftStr;
  }, [bundle.config, draft]);

  // --- Sub-section A: Program & Pillar states ---
  const [expandedProgramId, setExpandedProgramId] = useState<string | null>(
    () => bundle.config.programs[0]?.id || null
  );
  const [showAddProgram, setShowAddProgram] = useState(false);
  const [newProgName, setNewProgName] = useState('');
  const [newProgMode, setNewProgMode] = useState<CountingMode>('per_kegiatan');
  const [newProgSatuan, setNewProgSatuan] = useState('Kegiatan');
  const [showAddPillar, setShowAddPillar] = useState(false);
  const [newPillarName, setNewPillarName] = useState('');
  const [newPillarBobot, setNewPillarBobot] = useState('10');
  const [newPillarMaxAlfa, setNewPillarMaxAlfa] = useState('10');
  const [showActivityMapping, setShowActivityMapping] = useState(true);

  // --- Sub-section B: Group Category states ---
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatMode, setNewCatMode] = useState<'single' | 'multi'>('single');
  const [newCatLapis, setNewCatLapis] = useState<1 | 2>(1);
  const [newCatInitialOptions, setNewCatInitialOptions] = useState('');
  const [newCatInitialSubOptions, setNewCatInitialSubOptions] = useState('A, B');
  const [singleOptionInputs, setSingleOptionInputs] = useState<
    Record<string, string>
  >({});
  const [singleSubOptionInputs, setSingleSubOptionInputs] = useState<
    Record<string, string>
  >({});
  const [bulkOptionOpenIds, setBulkOptionOpenIds] = useState<
    Record<string, boolean>
  >({});
  const [bulkOptionTexts, setBulkOptionTexts] = useState<
    Record<string, string>
  >({});

  // --- Sub-section C: Subjects states ---
  const defaultSubjectProgramId = useMemo(() => {
    const formal = draft.programs.find((p) => p.id === 'formal');
    return formal ? formal.id : draft.programs[0]?.id || 'formal';
  }, [draft.programs]);
  const [subjectProgramFilter, setSubjectProgramFilter] = useState<string>('ALL');
  const [subjectSearch, setSubjectSearch] = useState('');
  const [subjectAddMode, setSubjectAddMode] = useState<'single' | 'bulk'>('single');
  const [newSubjProgramId, setNewSubjProgramId] = useState<string>(
    defaultSubjectProgramId
  );
  const [newSubjName, setNewSubjName] = useState('');
  const [newSubjCode, setNewSubjCode] = useState('');
  const [bulkSubjectsText, setBulkSubjectsText] = useState('');
  const [editingSubjectId, setEditingSubjectId] = useState<string | null>(null);
  const [editSubjName, setEditSubjName] = useState('');
  const [editSubjCode, setEditSubjCode] = useState('');
  const [editSubjProgramId, setEditSubjProgramId] = useState('');

  // --- Sub-section D: Academic Periods states ---
  const [addingPeriodForProgram, setAddingPeriodForProgram] = useState<
    string | null
  >(null);
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [periodNama, setPeriodNama] = useState('');
  const [periodCalendar, setPeriodCalendar] = useState<'masehi' | 'hijriah'>(
    'masehi'
  );
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [periodMakeActive, setPeriodMakeActive] = useState(true);

  const programNameMap = useMemo(
    () => new Map(draft.programs.map((p) => [p.id, p.nama])),
    [draft.programs]
  );

  const sortedPillars = useMemo(
    () => getDisciplinePillars(draft.score_settings),
    [draft.score_settings]
  );

  const activePillarWeightSum = useMemo(
    () =>
      sortedPillars
        .filter((p) => p.aktif)
        .reduce((acc, p) => acc + (Number(p.bobot) || 0), 0),
    [sortedPillars]
  );

  const sortedBundleActivities = useMemo(
    () =>
      [...(bundle.activities || [])]
        .filter((a) => a.aktif !== false)
        .sort((a, b) => {
          const progA = inferActivityProgramId(a);
          const progB = inferActivityProgramId(b);
          if (progA !== progB) return progA.localeCompare(progB);
          return (a.jam_mulai || '99:99').localeCompare(b.jam_mulai || '99:99');
        }),
    [bundle.activities]
  );

  // Score penalty live simulation (20 sessions/JP: 1 Alfa, 2 Izin, 1 Sakit)
  const scoreSimulation = useMemo(() => {
    const totalUnit = 20;
    const pSakit = Number(draft.score_settings.penalti_sakit) || 0;
    const pIzin = Number(draft.score_settings.penalti_izin) || 0;
    const pAlfa = Number(draft.score_settings.penalti_alfa) || 0;
    const totalPenalty = 1 * pAlfa + 2 * pIzin + 1 * pSakit;
    const effective = Math.max(0, totalUnit - totalPenalty);
    const pct = Math.min(
      100,
      Math.max(0, Math.round((effective / totalUnit) * 1000) / 10)
    );
    return { totalUnit, totalPenalty, pct };
  }, [draft.score_settings]);

  // Filtered subjects
  const filteredSubjects = useMemo(() => {
    const q = subjectSearch.trim().toLowerCase();
    return draft.subjects
      .filter((s) => {
        if (
          subjectProgramFilter !== 'ALL' &&
          s.program_id !== subjectProgramFilter
        ) {
          return false;
        }
        if (!q) return true;
        return (
          s.nama_mapel.toLowerCase().includes(q) ||
          (s.kode || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.aktif !== b.aktif) return a.aktif ? -1 : 1;
        return a.nama_mapel.localeCompare(b.nama_mapel, 'id');
      });
  }, [draft.subjects, subjectProgramFilter, subjectSearch]);

  // --- Save & Reset Handlers ---
  const handleSave = async () => {
    setSaveError(null);
    const clean = sanitizeConfigForComparison(draft);
    if (clean.programs.length === 0) {
      setSaveError('Minimal harus ada 1 program aktif di dalam pengaturan.');
      return;
    }
    if (clean.group_categories.length === 0) {
      setSaveError('Minimal harus ada 1 kategori kelompok santri.');
      return;
    }
    setLocalSaving(true);
    try {
      await onSaveConfig({
        ...clean,
        updated_at: bundle.config.updated_at,
      });
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan pengaturan. Pastikan perangkat online dan Anda login sebagai Admin.'
      );
    } finally {
      setLocalSaving(false);
    }
  };

  const handleDiscardChanges = () => {
    setDraft(cloneConfig(bundle.config));
    setSaveError(null);
    setShowAddProgram(false);
    setShowAddPillar(false);
    setShowAddCategory(false);
    setEditingSubjectId(null);
    setAddingPeriodForProgram(null);
    setEditingPeriodId(null);
  };

  // --- Discipline Pillar & Activity Mapping Mutations ---
  const updatePillar = (id: string, patch: Partial<DisciplinePillar>) => {
    setDraft((prev) => {
      const current = getDisciplinePillars(prev.score_settings);
      return {
        ...prev,
        score_settings: {
          ...prev.score_settings,
          pillars: current.map((p) => (p.id === id ? { ...p, ...patch } : p)),
        },
      };
    });
  };

  const movePillarOrder = (id: string, direction: -1 | 1) => {
    setDraft((prev) => {
      const sorted = getDisciplinePillars(prev.score_settings);
      const idx = sorted.findIndex((p) => p.id === id);
      const swapIdx = idx + direction;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const reordered = [...sorted];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(swapIdx, 0, moved);
      return {
        ...prev,
        score_settings: {
          ...prev.score_settings,
          pillars: reordered.map((p, i) => ({ ...p, urutan: i + 1 })),
        },
      };
    });
  };

  const handleAddPillar = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newPillarName.trim();
    if (!cleanName) return;
    const current = getDisciplinePillars(draft.score_settings);
    if (current.length >= 30) {
      setSaveError('Maksimal 30 pilar kedisiplinan dapat disimpan.');
      return;
    }
    const existingIds = new Set(current.map((p) => p.id));
    const id = makeUniqueId(slugifyId(cleanName, 'pilar'), existingIds);
    const maxUrutan = current.reduce((max, p) => Math.max(max, p.urutan || 0), 0);
    const bobot = Math.min(100, Math.max(0, Math.round(Number(newPillarBobot) || 0)));
    const maxAlfaNum = Math.round(Number(newPillarMaxAlfa) || 0);
    const created: DisciplinePillar = {
      id,
      nama: cleanName,
      bobot,
      ...(maxAlfaNum > 0 ? { batas_alfa_kritis: Math.min(100, maxAlfaNum) } : {}),
      urutan: maxUrutan + 1,
      aktif: true,
    };
    setDraft((prev) => ({
      ...prev,
      score_settings: {
        ...prev.score_settings,
        pillars: [...getDisciplinePillars(prev.score_settings), created],
      },
    }));
    setNewPillarName('');
    setNewPillarBobot('10');
    setNewPillarMaxAlfa('10');
    setShowAddPillar(false);
  };

  const handleDeleteCustomPillar = (id: string) => {
    if (BUILTIN_PILLAR_IDS.has(id)) return;
    setDraft((prev) => {
      const nextPillars = getDisciplinePillars(prev.score_settings)
        .filter((p) => p.id !== id)
        .map((p, idx) => ({ ...p, urutan: idx + 1 }));
      const nextMap: Record<string, string> = {};
      for (const [actId, pillarId] of Object.entries(
        prev.score_settings.activity_pillar_map || {}
      )) {
        if (pillarId !== id) nextMap[actId] = pillarId;
      }
      return {
        ...prev,
        score_settings: {
          ...prev.score_settings,
          pillars: nextPillars,
          activity_pillar_map: nextMap,
        },
      };
    });
  };

  const handleSetActivityPillar = (actId: string, pillarId: string) => {
    setDraft((prev) => ({
      ...prev,
      score_settings: {
        ...prev.score_settings,
        activity_pillar_map: {
          ...(prev.score_settings.activity_pillar_map || {}),
          [actId]: pillarId,
        },
      },
    }));
  };

  const handleSetActivityDefaultWeight = (actId: string, weight: number) => {
    const clamped = Math.min(12, Math.max(1, Math.round(weight) || 1));
    setDraft((prev) => ({
      ...prev,
      score_settings: {
        ...prev.score_settings,
        activity_default_weight: {
          ...(prev.score_settings.activity_default_weight || {}),
          [actId]: clamped,
        },
      },
    }));
  };

  // --- Program Mutations ---
  const updateProgram = (id: string, patch: Partial<Program>) => {
    setDraft((prev) => ({
      ...prev,
      programs: prev.programs.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const handleAddProgram = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newProgName.trim();
    if (!cleanName) return;
    if (draft.programs.length >= 50) {
      setSaveError('Maksimal 50 program dapat disimpan.');
      return;
    }
    const existingIds = new Set(draft.programs.map((p) => p.id));
    const id = makeUniqueId(slugifyId(cleanName, 'program'), existingIds);
    const created: Program = {
      id,
      nama: cleanName,
      counting_mode: newProgMode,
      satuan_label:
        newProgSatuan.trim() || (newProgMode === 'per_jp' ? 'JP' : 'Kegiatan'),
      bobot_skor: 0,
      tampil_jurnal_wali: false,
      aktif: true,
    };
    const year = new Date().getFullYear();
    const defaultPeriod: AcademicPeriod = {
      id: makeUniqueId(
        `${id}_${year}_${year + 1}`,
        new Set(draft.academic_periods.map((ap) => ap.id))
      ),
      program_id: id,
      nama: `TA ${year}/${year + 1}`,
      sistem_kalender: 'masehi',
      tanggal_mulai: `${year}-07-01`,
      tanggal_selesai: `${year + 1}-06-30`,
      is_active: true,
    };

    setDraft((prev) => ({
      ...prev,
      programs: [...prev.programs, created],
      academic_periods: [...prev.academic_periods, defaultPeriod],
    }));
    setExpandedProgramId(id);
    setNewProgName('');
    setNewProgMode('per_kegiatan');
    setNewProgSatuan('Kegiatan');
    setShowAddProgram(false);
  };

  const handleRemoveCustomProgram = (id: string) => {
    if (BUILTIN_PROGRAM_IDS.has(id)) return;
    setDraft((prev) => ({
      ...prev,
      programs: prev.programs.filter((p) => p.id !== id),
    }));
    if (expandedProgramId === id) {
      setExpandedProgramId(null);
    }
  };

  // --- Group Category Mutations ---
  const updateCategory = (id: string, patch: Partial<GroupCategory>) => {
    setDraft((prev) => ({
      ...prev,
      group_categories: prev.group_categories.map((c) =>
        c.id === id ? { ...c, ...patch } : c
      ),
    }));
  };

  const moveCategoryOrder = (id: string, direction: -1 | 1) => {
    setDraft((prev) => {
      const sorted = [...prev.group_categories].sort(
        (a, b) => a.urutan - b.urutan
      );
      const idx = sorted.findIndex((c) => c.id === id);
      const swapIdx = idx + direction;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const reordered = [...sorted];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(swapIdx, 0, moved);
      return {
        ...prev,
        group_categories: reordered.map((c, i) => ({ ...c, urutan: i + 1 })),
      };
    });
  };

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newCatName.trim();
    if (!cleanName) return;
    if (draft.group_categories.length >= 50) {
      setSaveError('Maksimal 50 kategori santri dapat disimpan.');
      return;
    }
    const existingIds = new Set(draft.group_categories.map((c) => c.id));
    const id = makeUniqueId(slugifyId(cleanName, 'kategori'), existingIds);
    const maxUrutan = draft.group_categories.reduce(
      (max, c) => Math.max(max, c.urutan || 0),
      0
    );
    const opsi = parseBulkOptions(newCatInitialOptions);
    const resolvedLapis: 1 | 2 = newCatMode === 'multi' ? 1 : newCatLapis;
    const parsedSub = parseBulkOptions(newCatInitialSubOptions);
    const created: GroupCategory = {
      id,
      nama: cleanName,
      mode_pilih: newCatMode,
      jumlah_lapis: resolvedLapis,
      opsi,
      ...(resolvedLapis === 2
        ? { sub_opsi: parsedSub.length > 0 ? parsedSub : ['A', 'B'] }
        : {}),
      urutan: maxUrutan + 1,
      aktif: true,
    };
    setDraft((prev) => ({
      ...prev,
      group_categories: [...prev.group_categories, created],
    }));
    setNewCatName('');
    setNewCatMode('single');
    setNewCatLapis(1);
    setNewCatInitialOptions('');
    setNewCatInitialSubOptions('A, B');
    setShowAddCategory(false);
  };

  const handleDeleteCustomCategory = (id: string) => {
    if (BUILTIN_CATEGORY_IDS.has(id)) return;
    setDraft((prev) => ({
      ...prev,
      group_categories: prev.group_categories
        .filter((c) => c.id !== id)
        .sort((a, b) => a.urutan - b.urutan)
        .map((c, idx) => ({ ...c, urutan: idx + 1 })),
    }));
  };

  const handleAddSingleOption = (categoryId: string) => {
    const raw = (singleOptionInputs[categoryId] || '').trim();
    if (!raw || raw === '-') return;
    const cat = draft.group_categories.find((c) => c.id === categoryId);
    if (!cat) return;
    const exists = cat.opsi.some(
      (o) => o.toLowerCase() === raw.toLowerCase()
    );
    if (!exists) {
      updateCategory(categoryId, { opsi: [...cat.opsi, raw] });
    }
    setSingleOptionInputs((prev) => ({ ...prev, [categoryId]: '' }));
  };

  const handleAddBulkOptions = (categoryId: string) => {
    const raw = bulkOptionTexts[categoryId] || '';
    const parsed = parseBulkOptions(raw);
    if (parsed.length === 0) return;
    const cat = draft.group_categories.find((c) => c.id === categoryId);
    if (!cat) return;
    const existingLower = new Set(cat.opsi.map((o) => o.toLowerCase()));
    const additions = parsed.filter((o) => !existingLower.has(o.toLowerCase()));
    if (additions.length > 0) {
      updateCategory(categoryId, { opsi: [...cat.opsi, ...additions] });
    }
    setBulkOptionTexts((prev) => ({ ...prev, [categoryId]: '' }));
    setBulkOptionOpenIds((prev) => ({ ...prev, [categoryId]: false }));
  };

  const handleRemoveOption = (categoryId: string, optionToRemove: string) => {
    const cat = draft.group_categories.find((c) => c.id === categoryId);
    if (!cat) return;
    updateCategory(categoryId, {
      opsi: cat.opsi.filter((o) => o !== optionToRemove),
    });
  };

  const handleAddSubOption = (categoryId: string) => {
    const raw = (singleSubOptionInputs[categoryId] || '').trim();
    if (!raw || raw === '-') return;
    const cat = draft.group_categories.find((c) => c.id === categoryId);
    if (!cat) return;
    const currentSubs = cat.sub_opsi || [];
    const exists = currentSubs.some(
      (o) => o.toLowerCase() === raw.toLowerCase()
    );
    if (!exists) {
      updateCategory(categoryId, { sub_opsi: [...currentSubs, raw] });
    }
    setSingleSubOptionInputs((prev) => ({ ...prev, [categoryId]: '' }));
  };

  const handleRemoveSubOption = (
    categoryId: string,
    subOptionToRemove: string
  ) => {
    const cat = draft.group_categories.find((c) => c.id === categoryId);
    if (!cat) return;
    updateCategory(categoryId, {
      sub_opsi: (cat.sub_opsi || []).filter((o) => o !== subOptionToRemove),
    });
  };

  // --- Subject Mutations ---
  const handleAddSingleSubject = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newSubjName.trim();
    if (!cleanName) return;
    if (draft.subjects.length >= 500) {
      setSaveError('Maksimal 500 mata pelajaran dapat disimpan.');
      return;
    }
    const targetProgram = newSubjProgramId || defaultSubjectProgramId;
    const duplicate = draft.subjects.some(
      (s) =>
        s.program_id === targetProgram &&
        s.nama_mapel.toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      setSaveError(
        `Mata pelajaran "${cleanName}" sudah ada pada program ${
          programNameMap.get(targetProgram) || targetProgram
        }.`
      );
      return;
    }
    const existingIds = new Set(draft.subjects.map((s) => s.id));
    const id = makeUniqueId(
      `mp_${slugifyId(`${targetProgram}_${cleanName}`, 'mapel')}`,
      existingIds
    );
    const cleanCode = newSubjCode.trim().toUpperCase();
    const created: Subject = {
      id,
      program_id: targetProgram,
      nama_mapel: cleanName,
      ...(cleanCode ? { kode: cleanCode } : {}),
      aktif: true,
    };
    setDraft((prev) => ({
      ...prev,
      subjects: [...prev.subjects, created],
    }));
    setNewSubjName('');
    setNewSubjCode('');
    setSaveError(null);
  };

  const handleAddBulkSubjects = (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkSubjectsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const targetProgram = newSubjProgramId || defaultSubjectProgramId;
    const existingIds = new Set(draft.subjects.map((s) => s.id));
    const existingKeys = new Set(
      draft.subjects
        .filter((s) => s.program_id === targetProgram)
        .map((s) => s.nama_mapel.toLowerCase())
    );

    const added: Subject[] = [];
    for (const line of lines) {
      if (draft.subjects.length + added.length >= 500) break;
      let kode = '';
      let nama = line;
      if (line.includes('|')) {
        const [left, ...rest] = line.split('|');
        const right = rest.join('|').trim();
        if (left.trim() && right) {
          kode = left.trim().toUpperCase().slice(0, 16);
          nama = right;
        }
      }
      if (!nama || existingKeys.has(nama.toLowerCase())) continue;
      existingKeys.add(nama.toLowerCase());
      const id = makeUniqueId(
        `mp_${slugifyId(`${targetProgram}_${nama}`, 'mapel')}`,
        existingIds
      );
      existingIds.add(id);
      added.push({
        id,
        program_id: targetProgram,
        nama_mapel: nama,
        ...(kode ? { kode } : {}),
        aktif: true,
      });
    }

    if (added.length > 0) {
      setDraft((prev) => ({
        ...prev,
        subjects: [...prev.subjects, ...added],
      }));
    }
    setBulkSubjectsText('');
    setSaveError(null);
  };

  const handleStartEditSubject = (subj: Subject) => {
    setEditingSubjectId(subj.id);
    setEditSubjName(subj.nama_mapel);
    setEditSubjCode(subj.kode || '');
    setEditSubjProgramId(subj.program_id);
  };

  const handleSaveEditSubject = (id: string) => {
    const cleanName = editSubjName.trim();
    if (!cleanName) return;
    const cleanCode = editSubjCode.trim().toUpperCase();
    setDraft((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) => {
        if (s.id !== id) return s;
        const updated: Subject = {
          id: s.id,
          program_id: editSubjProgramId || s.program_id,
          nama_mapel: cleanName,
          aktif: s.aktif,
        };
        if (cleanCode) updated.kode = cleanCode;
        return updated;
      }),
    }));
    setEditingSubjectId(null);
  };

  const handleToggleSubjectActive = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) =>
        s.id === id ? { ...s, aktif: !s.aktif } : s
      ),
    }));
  };

  const handleDeleteSubject = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      subjects: prev.subjects.filter((s) => s.id !== id),
    }));
    if (editingSubjectId === id) {
      setEditingSubjectId(null);
    }
  };

  // --- Academic Period Mutations ---
  const openAddPeriodForm = (programId: string) => {
    const today = getLocalDateString();
    const year = Number(today.slice(0, 4)) || new Date().getFullYear();
    const isMadin = programId === 'madin';
    setEditingPeriodId(null);
    setAddingPeriodForProgram(programId);
    setPeriodCalendar(isMadin ? 'hijriah' : 'masehi');
    setPeriodNama(isMadin ? `TA 1447/1448 H` : `TA ${year}/${year + 1}`);
    setPeriodStart(`${year}-07-01`);
    setPeriodEnd(`${year + 1}-06-30`);
    setPeriodMakeActive(true);
  };

  const openEditPeriodForm = (period: AcademicPeriod) => {
    setAddingPeriodForProgram(period.program_id);
    setEditingPeriodId(period.id);
    setPeriodNama(period.nama);
    setPeriodCalendar(period.sistem_kalender);
    setPeriodStart(period.tanggal_mulai);
    setPeriodEnd(period.tanggal_selesai);
    setPeriodMakeActive(period.is_active);
  };

  const closePeriodForm = () => {
    setAddingPeriodForProgram(null);
    setEditingPeriodId(null);
  };

  const handleSubmitPeriod = (e: React.FormEvent, programId: string) => {
    e.preventDefault();
    const cleanName = periodNama.trim();
    if (!cleanName || !periodStart || !periodEnd) return;
    if (periodEnd < periodStart) {
      setSaveError('Tanggal selesai periode harus setelah atau sama dengan tanggal mulai.');
      return;
    }

    setSaveError(null);

    if (editingPeriodId) {
      setDraft((prev) => ({
        ...prev,
        academic_periods: prev.academic_periods.map((ap) => {
          if (ap.id === editingPeriodId) {
            return {
              ...ap,
              nama: cleanName,
              sistem_kalender: periodCalendar,
              tanggal_mulai: periodStart,
              tanggal_selesai: periodEnd,
              is_active: periodMakeActive ? true : ap.is_active,
            };
          }
          if (periodMakeActive && ap.program_id === programId) {
            return { ...ap, is_active: false };
          }
          return ap;
        }),
      }));
    } else {
      if (draft.academic_periods.length >= 100) {
        setSaveError('Maksimal 100 periode tahun ajaran dapat disimpan.');
        return;
      }
      const existingIds = new Set(draft.academic_periods.map((ap) => ap.id));
      const id = makeUniqueId(
        slugifyId(`${programId}_${cleanName}`, 'periode'),
        existingIds
      );
      const hasAnyInProgram = draft.academic_periods.some(
        (ap) => ap.program_id === programId
      );
      const shouldActivate = periodMakeActive || !hasAnyInProgram;

      const created: AcademicPeriod = {
        id,
        program_id: programId,
        nama: cleanName,
        sistem_kalender: periodCalendar,
        tanggal_mulai: periodStart,
        tanggal_selesai: periodEnd,
        is_active: shouldActivate,
      };

      setDraft((prev) => ({
        ...prev,
        academic_periods: [
          ...prev.academic_periods.map((ap) =>
            shouldActivate && ap.program_id === programId
              ? { ...ap, is_active: false }
              : ap
          ),
          created,
        ],
      }));
    }

    closePeriodForm();
  };

  const handleSetActivePeriod = (periodId: string, programId: string) => {
    setDraft((prev) => ({
      ...prev,
      academic_periods: prev.academic_periods.map((ap) =>
        ap.program_id === programId
          ? { ...ap, is_active: ap.id === periodId }
          : ap
      ),
    }));
  };

  const handleDeletePeriod = (periodId: string) => {
    const target = draft.academic_periods.find((ap) => ap.id === periodId);
    if (!target || target.is_active) return;
    setDraft((prev) => ({
      ...prev,
      academic_periods: prev.academic_periods.filter((ap) => ap.id !== periodId),
    }));
  };

  const sortedCategories = useMemo(
    () => [...draft.group_categories].sort((a, b) => a.urutan - b.urutan),
    [draft.group_categories]
  );

  return (
    <div className="space-y-5">
      {/* Top Action & Unsaved Changes Header Bar */}
      <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900">
            Pengaturan Lembaga &amp; Kurikulum
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {isDirty ? (
              <span className="font-semibold text-amber-700">
                Ada perubahan belum disimpan · Klik Simpan Pengaturan untuk menerapkan ke seluruh perangkat.
              </span>
            ) : (
              <span>
                Konfigurasi program, penalti skor, kategori santri, mata pelajaran, dan tahun ajaran tersinkron dalam 1 dokumen.
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isDirty && (
            <button
              type="button"
              onClick={handleDiscardChanges}
              disabled={isBusy}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Batalkan
            </button>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={!isDirty || isBusy}
            className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              isDirty
                ? 'bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer'
                : 'bg-slate-100 text-slate-400 cursor-not-allowed'
            } disabled:opacity-60`}
          >
            {isBusy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Menyimpan...
              </>
            ) : (
              <>
                <Save className="w-3.5 h-3.5" />
                Simpan Pengaturan
              </>
            )}
          </button>
        </div>
      </section>

      {saveError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start justify-between gap-3 text-xs text-rose-800"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{saveError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            aria-label="Tutup pesan galat"
            className="text-rose-500 hover:text-rose-700 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Sub-Section Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Bagian Pengaturan Konfigurasi"
        className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200"
      >
        {(
          [
            {
              id: 'programs',
              label: `Program & Skor (${draft.programs.length})`,
              icon: SlidersHorizontal,
            },
            {
              id: 'categories',
              label: `Kategori Santri (${draft.group_categories.length})`,
              icon: Layers,
            },
            {
              id: 'subjects',
              label: `Mata Pelajaran (${draft.subjects.length})`,
              icon: BookOpen,
            },
            {
              id: 'periods',
              label: `Periode Ajaran (${draft.academic_periods.length})`,
              icon: CalendarRange,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(tab.id)}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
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

      {/* ================================================================= */}
      {/* SUB-SECTION A: PROGRAM & SKOR KEDISIPLINAN                        */}
      {/* ================================================================= */}
      {section === 'programs' && (
        <div className="space-y-5">
          {/* Programs List */}
          <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Daftar Program / Lembaga
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Mengatur mode hitung (Per Kegiatan / Per JP), label satuan, dan tampilan jurnal untuk tiap lembaga.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddProgram((v) => !v)}
                className="min-h-[38px] px-3.5 rounded-xl border border-emerald-700 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer self-start sm:self-auto"
              >
                <Plus className="w-3.5 h-3.5" />
                Tambah Program
              </button>
            </div>

            {showAddProgram && (
              <form
                onSubmit={handleAddProgram}
                className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-800">
                  Tambah Program Baru
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Nama Program
                    </label>
                    <input
                      type="text"
                      required
                      value={newProgName}
                      onChange={(e) => setNewProgName(e.target.value)}
                      placeholder="Misal: Tahfidz Al-Qur'an"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Mode Hitung
                    </label>
                    <select
                      value={newProgMode}
                      onChange={(e) => {
                        const mode = e.target.value as CountingMode;
                        setNewProgMode(mode);
                        if (
                          !newProgSatuan.trim() ||
                          newProgSatuan === 'Kegiatan' ||
                          newProgSatuan === 'JP'
                        ) {
                          setNewProgSatuan(mode === 'per_jp' ? 'JP' : 'Kegiatan');
                        }
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                    >
                      <option value="per_kegiatan">Per Kegiatan / Sesi</option>
                      <option value="per_jp">Per Jam Pelajaran (JP)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Label Satuan
                    </label>
                    <input
                      type="text"
                      required
                      value={newProgSatuan}
                      onChange={(e) => setNewProgSatuan(e.target.value)}
                      placeholder="Kegiatan / Pertemuan / JP"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddProgram(false)}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="min-h-[36px] px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    Tambahkan ke Draf
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-slate-100">
              {draft.programs.map((prog) => {
                const isExpanded = expandedProgramId === prog.id;
                const isBuiltIn = BUILTIN_PROGRAM_IDS.has(prog.id);
                return (
                  <div key={prog.id} className="bg-white">
                    <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedProgramId(isExpanded ? null : prog.id)
                        }
                        className="min-w-0 flex-1 text-left flex items-center gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span
                              className={`text-sm font-semibold ${
                                prog.aktif
                                  ? 'text-slate-900'
                                  : 'text-slate-400 line-through'
                              }`}
                            >
                              {prog.nama}
                            </span>
                            <span className="text-xs font-mono text-slate-400">
                              {prog.id}
                            </span>
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                            <span>
                              {prog.counting_mode === 'per_jp'
                                ? 'Per JP'
                                : 'Per Kegiatan'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>Satuan: {prog.satuan_label}</span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                prog.aktif
                                  ? 'text-emerald-700 font-medium'
                                  : 'text-slate-400'
                              }
                            >
                              {prog.aktif ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={prog.aktif}
                            onChange={(e) =>
                              updateProgram(prog.id, { aktif: e.target.checked })
                            }
                            className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                          />
                          <span className="hidden sm:inline">Aktif</span>
                        </label>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedProgramId(isExpanded ? null : prog.id)
                          }
                          aria-expanded={isExpanded}
                          aria-label={`Ubah pengaturan ${prog.nama}`}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="px-5 pb-5 pt-3 bg-slate-50/70 border-t border-slate-100 space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Nama Program
                            </label>
                            <input
                              type="text"
                              value={prog.nama}
                              onChange={(e) =>
                                updateProgram(prog.id, { nama: e.target.value })
                              }
                              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Mode Perhitungan
                            </label>
                            <select
                              value={prog.counting_mode}
                              onChange={(e) =>
                                updateProgram(prog.id, {
                                  counting_mode: e.target.value as CountingMode,
                                })
                              }
                              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                            >
                              <option value="per_kegiatan">
                                Per Kegiatan / Pertemuan
                              </option>
                              <option value="per_jp">
                                Per Jam Pelajaran (JP)
                              </option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Label Satuan
                            </label>
                            <input
                              type="text"
                              value={prog.satuan_label}
                              onChange={(e) =>
                                updateProgram(prog.id, {
                                  satuan_label: e.target.value,
                                })
                              }
                              placeholder="Kegiatan / Pertemuan / JP"
                              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Label Referensi Jurnal (Opsional)
                            </label>
                            <input
                              type="text"
                              value={prog.label_referensi || ''}
                              onChange={(e) =>
                                updateProgram(prog.id, {
                                  label_referensi: e.target.value,
                                })
                              }
                              placeholder="Contoh: Halaman/Bait Kitab atau Bab/KD/TP"
                              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Label Tindak Lanjut Jurnal (Opsional)
                            </label>
                            <input
                              type="text"
                              value={prog.label_tindak_lanjut || ''}
                              onChange={(e) =>
                                updateProgram(prog.id, {
                                  label_tindak_lanjut: e.target.value,
                                })
                              }
                              placeholder="Contoh: PR / Hafalan / Tugas Rumah"
                              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                          <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={Boolean(prog.tampil_jurnal_wali)}
                              onChange={(e) =>
                                updateProgram(prog.id, {
                                  tampil_jurnal_wali: e.target.checked,
                                })
                              }
                              className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                            />
                            <span>
                              Tampilkan ringkasan jurnal materi ke Portal Wali Santri
                            </span>
                          </label>

                          {!isBuiltIn && (
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomProgram(prog.id)}
                              className="min-h-[34px] px-3 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Hapus Program
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Dynamic Discipline Pillars & Rem Batas Alfa */}
          <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Pilar Penilaian Kedisiplinan &amp; Rem Batas Alfa
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  Total bobot pilar aktif:{' '}
                  <span
                    className={`font-semibold ${
                      activePillarWeightSum === 100
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {activePillarWeightSum}%
                  </span>
                  {activePillarWeightSum !== 100 &&
                    ' (disarankan total 100%; sistem otomatis menormalkan bobot aktif)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddPillar((v) => !v)}
                className="min-h-[38px] px-3.5 rounded-xl border border-emerald-700 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer self-start sm:self-auto"
              >
                <Plus className="w-3.5 h-3.5" />
                Tambah Pilar
              </button>
            </div>

            {showAddPillar && (
              <form
                onSubmit={handleAddPillar}
                className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-800">
                  Tambah Pilar Kedisiplinan Baru
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Nama Pilar
                    </label>
                    <input
                      type="text"
                      required
                      value={newPillarName}
                      onChange={(e) => setNewPillarName(e.target.value)}
                      placeholder="Misal: Tahfidz & Bahasa"
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Bobot Pilar (0–100%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={newPillarBobot}
                      onChange={(e) => setNewPillarBobot(e.target.value)}
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Rem Batas Alfa (0 = nonaktif)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={newPillarMaxAlfa}
                      onChange={(e) => setNewPillarMaxAlfa(e.target.value)}
                      className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddPillar(false)}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="min-h-[36px] px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    Tambahkan Pilar
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-slate-100">
              {sortedPillars.map((pillar, idx) => {
                const isBuiltIn = BUILTIN_PILLAR_IDS.has(pillar.id);
                return (
                  <div
                    key={pillar.id}
                    className="px-5 py-3.5 flex flex-col lg:flex-row lg:items-end justify-between gap-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 flex-1">
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Nama Pilar{' '}
                          <span className="font-mono text-slate-400">
                            ({pillar.id})
                          </span>
                        </label>
                        <input
                          type="text"
                          value={pillar.nama}
                          onChange={(e) =>
                            updatePillar(pillar.id, { nama: e.target.value })
                          }
                          className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Bobot (%)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={pillar.bobot}
                          onChange={(e) =>
                            updatePillar(pillar.id, {
                              bobot: Math.min(
                                100,
                                Math.max(0, Number(e.target.value) || 0)
                              ),
                            })
                          }
                          className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Rem Batas Alfa (poin/periode)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={pillar.batas_alfa_kritis || 0}
                          onChange={(e) => {
                            const nextVal = Math.max(
                              0,
                              Math.round(Number(e.target.value) || 0)
                            );
                            updatePillar(pillar.id, {
                              batas_alfa_kritis:
                                nextVal > 0 ? Math.min(100, nextVal) : undefined,
                            });
                          }}
                          className="w-full min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 pb-0.5">
                      <button
                        type="button"
                        onClick={() => movePillarOrder(pillar.id, -1)}
                        disabled={idx === 0}
                        aria-label={`Naikkan urutan ${pillar.nama}`}
                        className="min-h-[34px] min-w-[30px] flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePillarOrder(pillar.id, 1)}
                        disabled={idx === sortedPillars.length - 1}
                        aria-label={`Turunkan urutan ${pillar.nama}`}
                        className="min-h-[34px] min-w-[30px] flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none px-1">
                        <input
                          type="checkbox"
                          checked={pillar.aktif}
                          onChange={(e) =>
                            updatePillar(pillar.id, { aktif: e.target.checked })
                          }
                          className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                        <span>Aktif</span>
                      </label>
                      {isBuiltIn ? (
                        <span className="text-[11px] text-slate-400 whitespace-nowrap">
                          Bawaan
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomPillar(pillar.id)}
                          aria-label={`Hapus pilar ${pillar.nama}`}
                          className="min-h-[34px] px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Ambang Peringatan Pilar + Activity -> Pillar & Weight Mapping */}
            <div className="px-5 py-4 bg-slate-50/80 border-t border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <label
                    htmlFor="pillar-warning-threshold"
                    className="block text-xs font-semibold text-slate-800"
                  >
                    Ambang Peringatan Pilar (%)
                  </label>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Pilar santri di bawah nilai ini akan ditandai perlu perhatian meski skor gabungannya tinggi.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    id="pillar-warning-threshold"
                    type="number"
                    min={50}
                    max={99}
                    step={1}
                    value={getPillarWarningThreshold(draft.score_settings)}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        score_settings: {
                          ...prev.score_settings,
                          pillar_warning_threshold: Math.min(
                            99,
                            Math.max(50, Math.round(Number(e.target.value) || 80))
                          ),
                        },
                      }))
                    }
                    className="w-24 min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                  />
                  <span className="text-xs font-semibold text-slate-600">%</span>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setShowActivityMapping((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Pemetaan Kegiatan → Pilar &amp; Bobot Bawaan Sesi ({sortedBundleActivities.length})
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Tentukan pilar penilaian dan bobot sesi bawaan (1–12, misal Madin = 3, Jamaah/Ngaji = 1) untuk setiap kegiatan.
                    </p>
                  </div>
                  {showActivityMapping ? (
                    <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                </button>

                {showActivityMapping && (
                  <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                    {sortedBundleActivities.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        Belum ada kegiatan aktif. Tambahkan di tab Kegiatan.
                      </div>
                    ) : (
                      sortedBundleActivities.map((act) => {
                        const resolvedPillarId = getActivityPillarId(
                          act,
                          draft.score_settings
                        );
                        const resolvedWeight = getActivityDefaultWeight(
                          act,
                          draft.score_settings
                        );
                        const progLabel =
                          programNameMap.get(inferActivityProgramId(act)) ||
                          inferActivityProgramId(act);

                        return (
                          <div
                            key={act.id}
                            className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 truncate">
                                {act.nama_kegiatan}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {progLabel}
                                {act.jam_mulai ? ` · ${act.jam_mulai} WIB` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <select
                                aria-label={`Pilar untuk ${act.nama_kegiatan}`}
                                value={resolvedPillarId}
                                onChange={(e) =>
                                  handleSetActivityPillar(act.id, e.target.value)
                                }
                                className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-800 max-w-[190px]"
                              >
                                {sortedPillars.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.nama}
                                    {!p.aktif ? ' (Nonaktif)' : ''}
                                  </option>
                                ))}
                              </select>
                              <div className="flex items-center gap-1">
                                <span className="text-[11px] text-slate-500">
                                  Bobot
                                </span>
                                <input
                                  type="number"
                                  min={1}
                                  max={12}
                                  step={1}
                                  aria-label={`Bobot bawaan untuk ${act.nama_kegiatan}`}
                                  value={resolvedWeight}
                                  onChange={(e) =>
                                    handleSetActivityDefaultWeight(
                                      act.id,
                                      Number(e.target.value) || 1
                                    )
                                  }
                                  className="w-14 min-h-[34px] px-2 rounded-lg border border-slate-200 bg-white text-xs font-mono font-semibold text-slate-900 text-center tabular-nums"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Score Penalty Settings Block */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Aturan Penalti Skor Kedisiplinan
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tentukan pengurangan poin per ketidakhadiran (Sakit, Izin, Alfa) pada perhitungan skor kedisiplinan santri.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="penalty-sakit"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Penalti Sakit (S)
                </label>
                <input
                  id="penalty-sakit"
                  type="number"
                  min={0}
                  max={5}
                  step={0.05}
                  value={draft.score_settings.penalti_sakit}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      score_settings: {
                        ...prev.score_settings,
                        penalti_sakit: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 0 (udzur tidak mengurangi skor)
                </p>
              </div>

              <div>
                <label
                  htmlFor="penalty-izin"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Penalti Izin (I)
                </label>
                <input
                  id="penalty-izin"
                  type="number"
                  min={0}
                  max={5}
                  step={0.05}
                  value={draft.score_settings.penalti_izin}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      score_settings: {
                        ...prev.score_settings,
                        penalti_izin: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 0,25 (4× Izin setara 1× Alfa)
                </p>
              </div>

              <div>
                <label
                  htmlFor="penalty-alfa"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Penalti Alfa (A)
                </label>
                <input
                  id="penalty-alfa"
                  type="number"
                  min={0}
                  max={5}
                  step={0.05}
                  value={draft.score_settings.penalti_alfa}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      score_settings: {
                        ...prev.score_settings,
                        penalti_alfa: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Default: 1 (pengurangan penuh per sesi/JP)
                </p>
              </div>
            </div>

            {/* Live Simulation Summary */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2 tabular-nums">
              <div>
                <span className="font-semibold text-slate-900">
                  Simulasi Singkat:
                </span>{' '}
                Dari {scoreSimulation.totalUnit} sesi/JP dengan 1 Alfa, 2 Izin, dan 1 Sakit → total penalti{' '}
                <strong className="text-slate-900">
                  {scoreSimulation.totalPenalty.toLocaleString('id-ID', {
                    maximumFractionDigits: 2,
                  })}
                </strong>{' '}
                poin.
              </div>
              <div className="font-bold text-emerald-800 whitespace-nowrap">
                Skor Kedisiplinan: {scoreSimulation.pct}%
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-SECTION B: KATEGORI KELOMPOK SANTRI                           */}
      {/* ================================================================= */}
      {section === 'categories' && (
        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Kategori Kelompok &amp; Kelas Santri
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Atur kategori pengelompokan santri (bawaan maupun kustom seperti Kamar Asrama, Halaqah Tahfidz, atau Ekskul).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddCategory((v) => !v)}
              className="min-h-[38px] px-3.5 rounded-xl border border-emerald-700 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer self-start sm:self-auto"
            >
              <Plus className="w-3.5 h-3.5" />
              Tambah Kategori Baru
            </button>
          </div>

          {showAddCategory && (
            <form
              onSubmit={handleAddCategory}
              className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3"
            >
              <div className="text-xs font-semibold text-slate-800">
                Kategori Santri Baru
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Nama Kategori
                  </label>
                  <input
                    type="text"
                    required
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    placeholder="Misal: Kamar Asrama / Halaqah Tahfidz / Ekskul"
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Mode Pilihan per Santri
                  </label>
                  <select
                    value={newCatMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as 'single' | 'multi';
                      setNewCatMode(nextMode);
                      if (nextMode === 'multi') {
                        setNewCatLapis(1);
                      }
                    }}
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                  >
                    <option value="single">Pilih Satu (Single)</option>
                    <option value="multi">
                      Pilih Banyak (Multi — misal Ekskul)
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Struktur Lapis
                  </label>
                  <select
                    value={newCatMode === 'multi' ? 1 : newCatLapis}
                    disabled={newCatMode === 'multi'}
                    onChange={(e) =>
                      setNewCatLapis(Number(e.target.value) === 2 ? 2 : 1)
                    }
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    <option value={1}>1 Lapis (Datar)</option>
                    <option value={2}>2 Lapis (Tingkat + Ruang)</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className={newCatMode === 'single' && newCatLapis === 2 ? '' : 'sm:col-span-2'}>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    {newCatMode === 'single' && newCatLapis === 2
                      ? 'Opsi Lapis 1 / Tingkat (pisahkan koma atau baris baru)'
                      : 'Opsi Awal (Opsional, pisahkan dengan koma atau baris baru)'}
                  </label>
                  <textarea
                    rows={2}
                    value={newCatInitialOptions}
                    onChange={(e) => setNewCatInitialOptions(e.target.value)}
                    placeholder={
                      newCatMode === 'single' && newCatLapis === 2
                        ? 'Contoh: Kelas 7, Kelas 8, Kelas 9'
                        : 'Contoh: Kamar A1, Kamar A2, Kamar B1'
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                  />
                </div>
                {newCatMode === 'single' && newCatLapis === 2 && (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Opsi Lapis 2 / Ruang (pisahkan koma)
                    </label>
                    <textarea
                      rows={2}
                      value={newCatInitialSubOptions}
                      onChange={(e) =>
                        setNewCatInitialSubOptions(e.target.value)
                      }
                      placeholder="Contoh: A, B, C"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddCategory(false)}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="min-h-[36px] px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Tambahkan Kategori
                </button>
              </div>
            </form>
          )}

          <div className="divide-y divide-slate-200">
            {sortedCategories.map((cat, idx) => {
              const isBuiltIn = BUILTIN_CATEGORY_IDS.has(cat.id);
              const isBulkOpen = Boolean(bulkOptionOpenIds[cat.id]);
              const isTwoTier =
                cat.mode_pilih === 'single' && cat.jumlah_lapis === 2;
              const subOpsiList = cat.sub_opsi || [];
              return (
                <div key={cat.id} className="p-5 space-y-4">
                  {/* Category Header & Core Controls */}
                  <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 flex-1">
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Nama Kategori{' '}
                          <span className="font-mono text-slate-400">
                            ({cat.id})
                          </span>
                        </label>
                        <input
                          type="text"
                          value={cat.nama}
                          onChange={(e) =>
                            updateCategory(cat.id, { nama: e.target.value })
                          }
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-900"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Mode Pilih
                        </label>
                        <select
                          value={cat.mode_pilih}
                          onChange={(e) => {
                            const nextMode = e.target.value as
                              | 'single'
                              | 'multi';
                            updateCategory(cat.id, {
                              mode_pilih: nextMode,
                              ...(nextMode === 'multi'
                                ? { jumlah_lapis: 1, sub_opsi: undefined }
                                : {}),
                            });
                          }}
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                        >
                          <option value="single">Pilih Satu (Single)</option>
                          <option value="multi">Pilih Banyak (Multi)</option>
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Struktur Lapis
                        </label>
                        <select
                          value={isTwoTier ? 2 : 1}
                          disabled={cat.mode_pilih === 'multi'}
                          onChange={(e) => {
                            const nextLapis =
                              Number(e.target.value) === 2 ? 2 : 1;
                            if (nextLapis === 2) {
                              updateCategory(cat.id, {
                                jumlah_lapis: 2,
                                sub_opsi:
                                  cat.sub_opsi && cat.sub_opsi.length > 0
                                    ? cat.sub_opsi
                                    : ['A', 'B'],
                              });
                            } else {
                              updateCategory(cat.id, {
                                jumlah_lapis: 1,
                                sub_opsi: undefined,
                              });
                            }
                          }}
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          <option value={1}>1 Lapis (Datar)</option>
                          <option value={2}>2 Lapis (Tingkat + Ruang)</option>
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Urutan
                        </label>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={99}
                            value={cat.urutan}
                            onChange={(e) =>
                              updateCategory(cat.id, {
                                urutan: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="w-full min-h-[40px] px-2 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => moveCategoryOrder(cat.id, -1)}
                            disabled={idx === 0}
                            aria-label={`Naikkan urutan ${cat.nama}`}
                            className="min-h-[40px] min-w-[30px] flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-35 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveCategoryOrder(cat.id, 1)}
                            disabled={idx === sortedCategories.length - 1}
                            aria-label={`Turunkan urutan ${cat.nama}`}
                            className="min-h-[40px] min-w-[30px] flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-35 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 pb-1">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={cat.aktif}
                          onChange={(e) =>
                            updateCategory(cat.id, { aktif: e.target.checked })
                          }
                          className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                        <span>{cat.aktif ? 'Aktif' : 'Nonaktif'}</span>
                      </label>

                      {isBuiltIn ? (
                        <span className="text-[11px] text-slate-400 whitespace-nowrap">
                          Bawaan sistem
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomCategory(cat.id)}
                          aria-label={`Hapus kategori ${cat.nama}`}
                          className="min-h-[34px] px-2.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Options List & Quick Add (Lapis 1) */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 tabular-nums">
                        {isTwoTier
                          ? `Opsi Lapis 1 / Tingkat (${cat.opsi.length})`
                          : `Daftar Opsi (${cat.opsi.length})`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setBulkOptionOpenIds((prev) => ({
                            ...prev,
                            [cat.id]: !prev[cat.id],
                          }))
                        }
                        className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ListPlus className="w-3.5 h-3.5" />
                        {isBulkOpen
                          ? 'Tutup Tambah Massal'
                          : 'Tambah Banyak Sekaligus'}
                      </button>
                    </div>

                    {cat.opsi.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        Belum ada opsi. Tambahkan opsi di bawah agar muncul di pilihan santri &amp; jadwal.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {cat.opsi.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => handleRemoveOption(cat.id, opt)}
                            title={`Hapus opsi "${opt}"`}
                            className="min-h-[32px] pl-2.5 pr-2 rounded-lg border border-slate-200 bg-slate-50 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <span>{opt}</span>
                            <X className="w-3 h-3 text-slate-400" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Single option quick-add */}
                    <div className="flex items-center gap-2 max-w-md">
                      <input
                        type="text"
                        value={singleOptionInputs[cat.id] || ''}
                        onChange={(e) =>
                          setSingleOptionInputs((prev) => ({
                            ...prev,
                            [cat.id]: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddSingleOption(cat.id);
                          }
                        }}
                        placeholder={
                          isTwoTier
                            ? `Tambah tingkat baru (misal: MA 1, Kelas 7)...`
                            : `Tambah opsi baru untuk ${cat.nama}...`
                        }
                        className="flex-1 min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                      />
                      <button
                        type="button"
                        onClick={() => handleAddSingleOption(cat.id)}
                        className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Tambah
                      </button>
                    </div>

                    {/* Bulk options textarea */}
                    {isBulkOpen && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 max-w-xl">
                        <label className="block text-[11px] font-medium text-slate-600">
                          Tempel banyak opsi dipisahkan koma atau baris baru:
                        </label>
                        <textarea
                          rows={3}
                          value={bulkOptionTexts[cat.id] || ''}
                          onChange={(e) =>
                            setBulkOptionTexts((prev) => ({
                              ...prev,
                              [cat.id]: e.target.value,
                            }))
                          }
                          placeholder={
                            isTwoTier
                              ? 'MA 1, MA 2, MA 3\natau satu baris per tingkat'
                              : '7A, 7B, 8A, 8B\natau satu baris per opsi'
                          }
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setBulkOptionOpenIds((prev) => ({
                                ...prev,
                                [cat.id]: false,
                              }))
                            }
                            className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 cursor-pointer"
                          >
                            Batal
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddBulkOptions(cat.id)}
                            className="min-h-[32px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                          >
                            Tambahkan Opsi
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Lapis 2 / Ruang Manager (Only for 2-tier single categories) */}
                  {isTwoTier && (
                    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-semibold text-emerald-950 tabular-nums">
                            Opsi Lapis 2 / Ruang ({subOpsiList.length})
                          </span>
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Jadwal bertarget Lapis 1 (misal <span className="font-mono text-slate-800">MA 1</span>) otomatis mencakup semua ruang; jadwal spesifik (misal <span className="font-mono text-slate-800">MA 1 (A)</span>) hanya mencakup ruang tersebut.
                          </p>
                        </div>
                      </div>

                      {subOpsiList.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Belum ada opsi ruang. Tambahkan seperti A, B, C di bawah.
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {subOpsiList.map((sub) => (
                            <button
                              key={sub}
                              type="button"
                              onClick={() => handleRemoveSubOption(cat.id, sub)}
                              title={`Hapus ruang "${sub}"`}
                              className="min-h-[30px] pl-2.5 pr-2 rounded-lg border border-emerald-200 bg-white hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 text-xs font-medium text-emerald-900 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <span>Ruang {sub}</span>
                              <X className="w-3 h-3 text-slate-400" />
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2 max-w-xs">
                        <input
                          type="text"
                          value={singleSubOptionInputs[cat.id] || ''}
                          onChange={(e) =>
                            setSingleSubOptionInputs((prev) => ({
                              ...prev,
                              [cat.id]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddSubOption(cat.id);
                            }
                          }}
                          placeholder="Tambah ruang (misal: A, B, C)..."
                          className="flex-1 min-h-[36px] px-3 rounded-xl border border-emerald-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddSubOption(cat.id)}
                          className="min-h-[36px] px-3 rounded-xl border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Tambah
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ================================================================= */}
      {/* SUB-SECTION C: MASTER MATA PELAJARAN / KITAB                      */}
      {/* ================================================================= */}
      {section === 'subjects' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Add Single or Bulk Subjects */}
          <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Tambah Mapel / Kitab
              </h3>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200">
                <button
                  type="button"
                  onClick={() => setSubjectAddMode('single')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                    subjectAddMode === 'single'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Satuan
                </button>
                <button
                  type="button"
                  onClick={() => setSubjectAddMode('bulk')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                    subjectAddMode === 'bulk'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Banyak Baris
                </button>
              </div>
            </div>

            {subjectAddMode === 'single' ? (
              <form
                onSubmit={handleAddSingleSubject}
                className="p-5 space-y-3.5"
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Program
                  </label>
                  <select
                    value={newSubjProgramId}
                    onChange={(e) => setNewSubjProgramId(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                  >
                    {draft.programs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nama}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Mata Pelajaran / Kitab
                  </label>
                  <input
                    type="text"
                    required
                    value={newSubjName}
                    onChange={(e) => setNewSubjName(e.target.value)}
                    placeholder="Contoh: Matematika / Fathul Qorib / Nahwu"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Kode Singkat (Opsional)
                  </label>
                  <input
                    type="text"
                    value={newSubjCode}
                    onChange={(e) => setNewSubjCode(e.target.value)}
                    placeholder="Contoh: MTK / FQH / NHW"
                    maxLength={16}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-mono uppercase text-slate-900 placeholder:normal-case placeholder:font-sans placeholder:text-slate-400"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[42px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Tambah ke Daftar Mapel
                </button>
              </form>
            ) : (
              <form
                onSubmit={handleAddBulkSubjects}
                className="p-5 space-y-3.5"
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Program Tujuan
                  </label>
                  <select
                    value={newSubjProgramId}
                    onChange={(e) => setNewSubjProgramId(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                  >
                    {draft.programs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nama}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Daftar Mapel (Satu baris satu mapel)
                  </label>
                  <textarea
                    rows={6}
                    required
                    value={bulkSubjectsText}
                    onChange={(e) => setBulkSubjectsText(e.target.value)}
                    placeholder={
                      'MTK | Matematika\nBIN | Bahasa Indonesia\nBahasa Arab\nFiqih'
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Opsional: gunakan pemisah <code className="font-mono">|</code> untuk menyertakan kode singkat.
                  </p>
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[42px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ListPlus className="w-4 h-4" />
                  Tambahkan Semua Baris
                </button>
              </form>
            )}
          </section>

          {/* Right: Filterable Subjects List */}
          <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Daftar Mata Pelajaran / Kitab
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">
                  {filteredSubjects.length} dari {draft.subjects.length}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={subjectProgramFilter}
                  onChange={(e) => setSubjectProgramFilter(e.target.value)}
                  aria-label="Filter mapel berdasarkan program"
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800"
                >
                  <option value="ALL">Semua Program</option>
                  {draft.programs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.nama}
                    </option>
                  ))}
                </select>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={subjectSearch}
                    onChange={(e) => setSubjectSearch(e.target.value)}
                    placeholder="Cari nama atau kode mapel..."
                    className="w-full min-h-[38px] pl-8 pr-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                  />
                </div>
              </div>
            </div>

            {filteredSubjects.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada mata pelajaran untuk filter ini. Tambahkan melalui formulir di samping.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                {filteredSubjects.map((subj) => {
                  const isEditing = editingSubjectId === subj.id;
                  return (
                    <div key={subj.id} className="px-5 py-3">
                      {isEditing ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <input
                              type="text"
                              value={editSubjName}
                              onChange={(e) => setEditSubjName(e.target.value)}
                              className="sm:col-span-5 min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                              placeholder="Nama mapel"
                            />
                            <input
                              type="text"
                              value={editSubjCode}
                              onChange={(e) => setEditSubjCode(e.target.value)}
                              maxLength={16}
                              className="sm:col-span-3 min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs font-mono uppercase text-slate-900"
                              placeholder="Kode"
                            />
                            <select
                              value={editSubjProgramId}
                              onChange={(e) =>
                                setEditSubjProgramId(e.target.value)
                              }
                              className="sm:col-span-4 min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                            >
                              {draft.programs.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.nama}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingSubjectId(null)}
                              className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                            >
                              Batal
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEditSubject(subj.id)}
                              className="min-h-[32px] px-3 rounded-lg bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Terapkan
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span
                                className={`text-sm font-medium ${
                                  subj.aktif
                                    ? 'text-slate-900'
                                    : 'text-slate-400 line-through'
                                }`}
                              >
                                {subj.nama_mapel}
                              </span>
                              {subj.kode && (
                                <span className="text-xs font-mono text-slate-500">
                                  [{subj.kode}]
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                              <span>
                                {programNameMap.get(subj.program_id) ||
                                  subj.program_id}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span
                                className={
                                  subj.aktif
                                    ? 'text-emerald-700 font-medium'
                                    : 'text-slate-400'
                                }
                              >
                                {subj.aktif ? 'Aktif' : 'Nonaktif'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleSubjectActive(subj.id)}
                              className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                            >
                              {subj.aktif ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartEditSubject(subj)}
                              aria-label={`Edit ${subj.nama_mapel}`}
                              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSubject(subj.id)}
                              aria-label={`Hapus ${subj.nama_mapel}`}
                              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-SECTION D: PERIODE TAHUN AJARAN PER PROGRAM                   */}
      {/* ================================================================= */}
      {section === 'periods' && (
        <div className="space-y-4">
          {draft.programs.map((prog) => {
            const programPeriods = draft.academic_periods
              .filter((ap) => ap.program_id === prog.id)
              .sort((a, b) => {
                if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
                return b.tanggal_mulai.localeCompare(a.tanggal_mulai);
              });
            const activePeriod = programPeriods.find((ap) => ap.is_active);
            const isFormOpen = addingPeriodForProgram === prog.id;

            return (
              <section
                key={prog.id}
                className="rounded-2xl border border-slate-200 bg-white overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {prog.nama}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {activePeriod ? (
                        <>
                          Periode aktif:{' '}
                          <span className="font-semibold text-emerald-700">
                            {activePeriod.nama}
                          </span>{' '}
                          · Kalender{' '}
                          {activePeriod.sistem_kalender === 'hijriah'
                            ? 'Hijriah'
                            : 'Masehi'}
                        </>
                      ) : (
                        'Belum ada periode aktif untuk program ini.'
                      )}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => openAddPeriodForm(prog.id)}
                    className="min-h-[36px] px-3 rounded-xl border border-emerald-700 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer self-start sm:self-auto"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah Periode
                  </button>
                </div>

                {isFormOpen && (
                  <form
                    onSubmit={(e) => handleSubmitPeriod(e, prog.id)}
                    className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3"
                  >
                    <div className="text-xs font-semibold text-slate-800">
                      {editingPeriodId
                        ? `Edit Periode — ${prog.nama}`
                        : `Periode Baru — ${prog.nama}`}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Nama Periode
                        </label>
                        <input
                          type="text"
                          required
                          value={periodNama}
                          onChange={(e) => setPeriodNama(e.target.value)}
                          placeholder="TA 2026/2027 atau TA 1447/1448 H"
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Sistem Kalender
                        </label>
                        <select
                          value={periodCalendar}
                          onChange={(e) =>
                            setPeriodCalendar(
                              e.target.value as 'masehi' | 'hijriah'
                            )
                          }
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900"
                        >
                          <option value="masehi">Masehi</option>
                          <option value="hijriah">Hijriah</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Tanggal Mulai (Masehi)
                        </label>
                        <input
                          type="date"
                          required
                          value={periodStart}
                          onChange={(e) => setPeriodStart(e.target.value)}
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Tanggal Selesai (Masehi)
                        </label>
                        <input
                          type="date"
                          required
                          value={periodEnd}
                          onChange={(e) => setPeriodEnd(e.target.value)}
                          className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={periodMakeActive}
                          onChange={(e) =>
                            setPeriodMakeActive(e.target.checked)
                          }
                          className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                        <span>
                          Jadikan periode aktif untuk {prog.nama}
                        </span>
                      </label>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={closePeriodForm}
                          className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                        >
                          Batal
                        </button>
                        <button
                          type="submit"
                          className="min-h-[36px] px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                        >
                          {editingPeriodId ? 'Perbarui Periode' : 'Tambahkan'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                {programPeriods.length === 0 ? (
                  <div className="px-5 py-6 text-xs text-slate-500 text-center">
                    Belum ada periode ajaran pada program {prog.nama}.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {programPeriods.map((period) => (
                      <div
                        key={period.id}
                        className={`px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          period.is_active ? 'bg-emerald-50/40' : ''
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="text-sm font-semibold text-slate-900">
                              {period.nama}
                            </span>
                            {period.is_active && (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Aktif
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                            <span>
                              Kalender{' '}
                              {period.sistem_kalender === 'hijriah'
                                ? 'Hijriah'
                                : 'Masehi'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {period.tanggal_mulai
                                ? formatShortIndonesianDate(period.tanggal_mulai)
                                : '-'}{' '}
                              –{' '}
                              {period.tanggal_selesai
                                ? formatShortIndonesianDate(period.tanggal_selesai)
                                : '-'}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!period.is_active && (
                            <button
                              type="button"
                              onClick={() =>
                                handleSetActivePeriod(period.id, prog.id)
                              }
                              className="min-h-[34px] px-3 rounded-lg border border-emerald-700 bg-white hover:bg-emerald-50 text-emerald-800 text-xs font-semibold whitespace-nowrap cursor-pointer"
                            >
                              Jadikan Aktif
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditPeriodForm(period)}
                            aria-label={`Edit periode ${period.nama}`}
                            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {!period.is_active && (
                            <button
                              type="button"
                              onClick={() => handleDeletePeriod(period.id)}
                              aria-label={`Hapus periode ${period.nama}`}
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
