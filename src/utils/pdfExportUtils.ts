import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  Activity,
  AttendanceLog,
  CountingMode,
  Program,
  Schedule,
  ScheduleOverride,
  ScoreSettings,
  Student,
  Subject,
  UnitFilter,
  UserProfile,
} from '../types';
import {
  filterSchedulesByUnit,
  findOverrideForSchedule,
  formatAbsenceBadgeLabel,
  getEffectiveScheduleStartTime,
  getShortStudentUnitLabel,
  getUserName,
  isScheduleUsableOnDate,
  resolveSessionAttendanceForUnitFilter,
  slugifyFilenameSegment,
  type DisciplineTrendSummary,
  type StudentCombinedDisciplineResult,
  type StudentDisciplineStats,
  type StudentPillarCombinedResult,
} from './attendanceUtils';
import {
  formatIndonesianDate,
  formatIndonesianDateOnly,
  formatShortIndonesianDate,
  getLocalDateString,
  getLocalDateTimeString,
  isScheduleActiveOnDate,
  UNIT_LABELS,
} from './dateUtils';
import { extractAbsenceCode, inferActivityProgramId } from './masterConfigUtils';

export interface AdminMonitorPdfParams {
  tanggal: string;
  unitFilter: UnitFilter;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  logsBySchedule: Record<string, AttendanceLog>;
  overrides: ScheduleOverride[];
  activityId?: string;
  targetGroup?: string;
  adminName?: string;
}

/**
 * Generates and downloads an official A4 Portrait PDF report for Admin Monitoring.
 * Runs 100% client-side from in-memory data (0 Firebase reads, 0 Firebase writes).
 */
export function downloadAdminMonitorA4Pdf(params: AdminMonitorPdfParams): {
  filename: string;
  rowCount: number;
} {
  const {
    tanggal,
    unitFilter,
    activities,
    schedules,
    students,
    users,
    logsBySchedule,
    overrides,
    activityId,
    targetGroup,
    adminName,
  } = params;

  const normalizedActivityId =
    activityId && activityId !== 'semua' ? activityId : '';
  const normalizedTargetGroup =
    targetGroup && targetGroup !== 'semua'
      ? targetGroup.trim().toLowerCase()
      : '';

  const activeSchedules = filterSchedulesByUnit(schedules, unitFilter).filter(
    (s) => {
      if (!isScheduleActiveOnDate(s.hari, tanggal)) return false;
      if (normalizedActivityId && s.activity_id !== normalizedActivityId) {
        return false;
      }
      if (
        normalizedTargetGroup &&
        s.target_grup.trim().toLowerCase() !== normalizedTargetGroup
      ) {
        return false;
      }
      return true;
    }
  );

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const studentMap = new Map(students.map((st) => [st.id, st]));

  const sortedSchedules = [...activeSchedules].sort((a, b) => {
    const actA = activityMap.get(a.activity_id);
    const actB = activityMap.get(b.activity_id);
    const timeCmp = getEffectiveScheduleStartTime(a, actA).localeCompare(
      getEffectiveScheduleStartTime(b, actB)
    );
    if (timeCmp !== 0) return timeCmp;
    return a.target_grup.localeCompare(b.target_grup, 'id', { numeric: true });
  });

  const allDayOverride = overrides.find(
    (o) =>
      o.tanggal === tanggal &&
      o.activity_id === 'ALL' &&
      (!o.program_id || o.program_id === 'ALL') &&
      (!o.unit ||
        o.unit === 'ALL' ||
        (unitFilter !== 'semua' && o.unit === unitFilter))
  );

  // Compute summary metrics matching the filtered scope
  let totalSessions = 0;
  let completedSessions = 0;
  let holidaySessions = 0;
  let totalIzin = 0;
  let totalSakit = 0;
  let totalAlfa = 0;

  const tableRows: string[][] = [];

  sortedSchedules.forEach((sch) => {
    const act = activityMap.get(sch.activity_id);
    if (!act) return;

    const log = logsBySchedule[sch.id];
    if (!isScheduleUsableOnDate(sch, act, log, tanggal)) return;
    const override = findOverrideForSchedule(overrides, tanggal, sch, act);
    const scoped = resolveSessionAttendanceForUnitFilter({
      students,
      studentMap,
      activity: act,
      schedule: sch,
      log,
      tanggal,
      unitFilter,
    });
    const { roster } = scoped;

    const groupCell = scoped.isUnitScopedCombined
      ? `${sch.target_grup}\nGabungan (Khusus ${UNIT_LABELS[unitFilter]})`
      : sch.unit === 'semua'
      ? `${sch.target_grup}\nGabungan`
      : unitFilter === 'semua'
      ? `${sch.target_grup}\nUnit ${UNIT_LABELS[sch.unit]}`
      : sch.target_grup;

    const scheduledTeacher = getUserName(users, sch.guru_utama_id);
    let teacherCell = scheduledTeacher;
    let statusCell = 'Belum Diisi';
    let detailCell = '-';

    if (override) {
      holidaySessions++;
      statusCell = 'Diliburkan';
      detailCell = `Alasan: ${override.alasan}`;
    } else if (log) {
      totalSessions++;
      completedSessions++;

      if (log.is_pengganti) {
        const badalName = getUserName(users, log.guru_pengisi_id);
        teacherCell = `${badalName} (Pengganti)\nTerjadwal: ${scheduledTeacher}`;
      }

      const entries = scoped.absentEntries;
      const izin = scoped.izinCount;
      const sakit = scoped.sakitCount;
      const alfa = scoped.alfaCount;
      totalIzin += izin;
      totalSakit += sakit;
      totalAlfa += alfa;

      const hadir = scoped.hadirCount;
      const waktuKirim = log.waktu_kirim ? log.waktu_kirim.slice(11, 16) : '';
      const statusLines = [
        waktuKirim ? `Selesai (${waktuKirim})` : 'Selesai',
        `Hadir ${hadir}/${roster.length}`,
      ];
      if (entries.length > 0) {
        const breakdown: string[] = [];
        if (alfa > 0) breakdown.push(`A:${alfa}`);
        if (izin > 0) breakdown.push(`I:${izin}`);
        if (sakit > 0) breakdown.push(`S:${sakit}`);
        statusLines.push(breakdown.join(' · '));
      } else {
        statusLines.push('Nihil');
      }
      statusCell = statusLines.join('\n');

      const detailParts: string[] = [];
      if (entries.length > 0) {
        const names = entries
          .map(([sid, code]) => {
            const st = studentMap.get(sid);
            const unitMarker = scoped.showStudentUnitMarker
              ? getShortStudentUnitLabel(st?.unit)
              : '';
            const nameLabel = `${st ? st.nama : sid}${
              unitMarker ? ` (${unitMarker})` : ''
            }`;
            return `${nameLabel} (${code})`;
          })
          .join(', ');
        detailParts.push(names);
      } else {
        detailParts.push('Hadir semua');
      }
      if (log.is_pengganti && log.alasan_ganti?.trim()) {
        detailParts.push(`Pengganti: ${log.alasan_ganti.trim()}`);
      }
      if (log.catatan?.trim()) {
        detailParts.push(`Catatan: ${log.catatan.trim()}`);
      }
      detailCell = detailParts.join('\n');
    } else {
      totalSessions++;
      statusCell = `Belum Diisi\n(${roster.length} santri)`;
      detailCell = 'Laporan absensi belum dikirim';
    }

    tableRows.push([
      String(tableRows.length + 1),
      `${act.nama_kegiatan}\n${act.jam_mulai} WIB`,
      groupCell,
      teacherCell,
      statusCell,
      detailCell,
    ]);
  });

  const pendingSessions = Math.max(0, totalSessions - completedSessions);
  const totalAbsent = totalIzin + totalSakit + totalAlfa;

  // Initialize A4 Portrait PDF (210 x 297 mm)
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2; // 182mm

  // 1. KOP PESANTREN RESMI
  let cursorY = 16;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(6, 95, 70); // Emerald-800 (#065F46)
  doc.text(
    'PONDOK PESANTREN & MADRASAH FATHUL HUDA',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  cursorY += 5.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42); // Slate-900
  doc.text(
    'LAPORAN PANTAUAN ABSENSI HARIAN SANTRI',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  cursorY += 4.2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105); // Slate-600
  doc.text(
    'Sistem Informasi Kedisiplinan & Kehadiran Digital (FH Disiplin)',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  // Double horizontal divider under Kop
  cursorY += 3.5;
  doc.setDrawColor(6, 95, 70);
  doc.setLineWidth(0.7);
  doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.25);
  doc.line(marginX, cursorY + 1.1, pageWidth - marginX, cursorY + 1.1);

  // 2. BLOK METADATA & RINGKASAN
  cursorY += 6.5;
  const unitHeading =
    unitFilter === 'semua'
      ? 'Semua Unit (Putra & Putri)'
      : `Unit ${UNIT_LABELS[unitFilter]}`;

  const matchedActivity = normalizedActivityId
    ? activityMap.get(normalizedActivityId)
    : undefined;
  const filterParts: string[] = [];
  if (matchedActivity) {
    filterParts.push(`Kegiatan: ${matchedActivity.nama_kegiatan}`);
  }
  if (normalizedTargetGroup) {
    const label = activeSchedules[0]?.target_grup || targetGroup?.trim() || '';
    if (label) filterParts.push(`Kelompok: ${label}`);
  }
  const filterSummary =
    filterParts.length > 0 ? filterParts.join(' · ') : 'Semua Kegiatan & Kelompok';

  const leftColX = marginX;
  const rightColX = marginX + contentWidth * 0.56;

  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);

  const drawMetaRow = (
    x: number,
    y: number,
    label: string,
    value: string,
    labelWidth = 22
  ) => {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(label, x, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(`: ${value}`, x + labelWidth, y);
  };

  drawMetaRow(leftColX, cursorY, 'Tanggal', formatIndonesianDate(tanggal), 18);
  drawMetaRow(
    rightColX,
    cursorY,
    'Sesi Selesai',
    `${completedSessions} / ${totalSessions} sesi${
      holidaySessions > 0 ? ` (+${holidaySessions} libur)` : ''
    }`,
    24
  );

  cursorY += 4.8;
  drawMetaRow(leftColX, cursorY, 'Cakupan', unitHeading, 18);
  drawMetaRow(
    rightColX,
    cursorY,
    'Belum Diisi',
    `${pendingSessions} sesi`,
    24
  );

  cursorY += 4.8;
  const wrappedFilter = doc.splitTextToSize(
    `: ${filterSummary}`,
    contentWidth * 0.54 - 20
  );
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  doc.text('Filter', leftColX, cursorY);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(wrappedFilter, leftColX + 18, cursorY);

  drawMetaRow(
    rightColX,
    cursorY,
    'Tidak Hadir',
    `${totalAbsent} santri (A:${totalAlfa} · I:${totalIzin} · S:${totalSakit})`,
    24
  );

  cursorY += Math.max(1, wrappedFilter.length) * 4.2 + 3.5;

  // 3. TABEL REKAP ATAU BANNER LIBUR PENUH
  let finalY = cursorY;

  if (allDayOverride) {
    doc.setFillColor(254, 243, 199); // Amber-100
    doc.setDrawColor(217, 119, 6); // Amber-600
    doc.setLineWidth(0.3);
    doc.roundedRect(marginX, cursorY, contentWidth, 18, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(146, 64, 14);
    doc.text('STATUS: LIBUR PENUH', marginX + 5, cursorY + 7);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(120, 53, 15);
    doc.text(`Alasan: ${allDayOverride.alasan}`, marginX + 5, cursorY + 13);

    finalY = cursorY + 24;
  } else {
    autoTable(doc, {
      startY: cursorY,
      margin: { left: marginX, right: marginX, top: 14, bottom: 16 },
      head: [
        [
          'No',
          'Kegiatan & Jam',
          'Kelompok',
          'Guru',
          'Kehadiran',
          'Rincian Tidak Hadir & Catatan',
        ],
      ],
      body:
        tableRows.length > 0
          ? tableRows
          : [['-', 'Tidak ada jadwal pada cakupan ini', '-', '-', '-', '-']],
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7.8,
        cellPadding: 2.3,
        textColor: [15, 23, 42],
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        valign: 'top',
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [6, 95, 70], // Emerald-800
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8,
        halign: 'left',
        valign: 'middle',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252], // Slate-50
      },
      columnStyles: {
        0: { cellWidth: 9, halign: 'center' },
        1: { cellWidth: 33 },
        2: { cellWidth: 26 },
        3: { cellWidth: 30 },
        4: { cellWidth: 26 },
        5: { cellWidth: 58 },
      },
      rowPageBreak: 'avoid',
    });

    const tableMeta = (doc as jsPDF & { lastAutoTable?: { finalY?: number } })
      .lastAutoTable;
    finalY = (tableMeta?.finalY ?? cursorY) + 10;
  }

  // 4. BLOK TANDA TANGAN ANTI-POTONG
  const signatureBlockHeight = 42;
  if (finalY + signatureBlockHeight > pageHeight - 16) {
    doc.addPage();
    finalY = 22;
  }

  const leftSignCenter = marginX + contentWidth * 0.23;
  const rightSignCenter = marginX + contentWidth * 0.77;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(15, 23, 42);

  doc.text('Mengetahui,', leftSignCenter, finalY, { align: 'center' });
  doc.text('Pengasuh / Kepala Madrasah', leftSignCenter, finalY + 4.8, {
    align: 'center',
  });

  doc.text(formatIndonesianDate(tanggal), rightSignCenter, finalY, {
    align: 'center',
  });
  doc.text('Admin / Bagian Kedisiplinan', rightSignCenter, finalY + 4.8, {
    align: 'center',
  });

  const signLineY = finalY + 26;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.25);
  doc.line(leftSignCenter - 28, signLineY, leftSignCenter + 28, signLineY);
  doc.line(rightSignCenter - 28, signLineY, rightSignCenter + 28, signLineY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text('( ........................................... )', leftSignCenter, signLineY + 5, {
    align: 'center',
  });
  const cleanAdminName = (adminName || '').trim();
  doc.text(
    cleanAdminName ? `( ${cleanAdminName} )` : '( ........................................... )',
    rightSignCenter,
    signLineY + 5,
    { align: 'center' }
  );

  // 5. FOOTER SETIAP HALAMAN (Nomor Halaman & Waktu Cetak)
  const totalPages = doc.getNumberOfPages();
  const printedAt = getLocalDateTimeString();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Dicetak dari FH Disiplin · ${printedAt} WIB`,
      marginX,
      pageHeight - 8
    );
    doc.text(
      `Halaman ${i} dari ${totalPages}`,
      pageWidth - marginX,
      pageHeight - 8,
      { align: 'right' }
    );
  }

  // Construct descriptive filename
  const suffixParts = [tanggal, unitFilter];
  if (matchedActivity) {
    suffixParts.push(slugifyFilenameSegment(matchedActivity.nama_kegiatan));
  }
  if (normalizedTargetGroup) {
    const label = activeSchedules[0]?.target_grup || targetGroup?.trim() || '';
    if (label) suffixParts.push(slugifyFilenameSegment(label));
  }
  const filename = `laporan-absensi-${suffixParts.join('-')}.pdf`;
  doc.save(filename);

  return {
    filename,
    rowCount: tableRows.length,
  };
}

export interface StudentDisciplinePdfParams {
  student: Student;
  periodLabel: string;
  periodSlug?: string;
  stats: StudentDisciplineStats;
  combinedDiscipline?: StudentCombinedDisciplineResult;
  pillarDiscipline?: StudentPillarCombinedResult;
  selectedProgramId?: string;
  scoreSettings?: ScoreSettings;
  schedules?: Schedule[];
  subjects?: Subject[];
  programs?: Program[];
  trend: DisciplineTrendSummary | null;
  logs: AttendanceLog[];
  activities: Activity[];
  users?: UserProfile[];
  printedByName?: string;
  printedByRole?: UserProfile['role'];
  referenceToday?: string;
}

type RgbTuple = [number, number, number];

function formatPdfPct(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1).replace('.', ',')}%`;
}

function formatPdfDelta(delta: number): string {
  const abs = Math.abs(delta).toFixed(1).replace('.', ',');
  if (delta > 0) return `+${abs}%`;
  if (delta < 0) return `-${abs}%`;
  return '0,0%';
}

/**
 * Generates and downloads a compact A4 Portrait PDF report of an individual
 * student's discipline summary, vector trend chart, absence/ta'zir log table,
 * official signature block, and per-page student identity footer.
 * Runs 100% client-side (0 Firebase reads / 0 writes).
 */
export function downloadStudentDisciplineA4Pdf(
  params: StudentDisciplinePdfParams
): {
  filename: string;
  rowCount: number;
} {
  const {
    student,
    periodLabel,
    periodSlug,
    stats,
    combinedDiscipline,
    pillarDiscipline,
    selectedProgramId,
    scoreSettings,
    schedules = [],
    subjects = [],
    programs = [],
    trend,
    logs,
    activities,
    referenceToday,
  } = params;

  const todayRef = referenceToday || getLocalDateString();
  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const scheduleMap = new Map(schedules.map((s) => [s.id, s]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s]));
  const programMap = new Map(programs.map((p) => [p.id, p]));
  if (combinedDiscipline) {
    for (const pStats of combinedDiscipline.allPrograms) {
      if (!programMap.has(pStats.program.id)) {
        programMap.set(pStats.program.id, pStats.program);
      }
    }
  }

  // Resolve active discipline data (per-program when filtered, or Pillar + Rem Batas Alfa when gabungan)
  const activeProgramStats =
    combinedDiscipline && selectedProgramId && selectedProgramId !== 'semua'
      ? combinedDiscipline.allPrograms.find(
          (p) => p.program.id === selectedProgramId
        ) || null
      : null;

  const followedPillars = pillarDiscipline?.followedPillars || [];
  const usePillarCombined = Boolean(
    !activeProgramStats && pillarDiscipline && followedPillars.length > 0
  );

  const followedPrograms = combinedDiscipline?.followedPrograms || [];
  const useMultiCombined = Boolean(
    !activeProgramStats &&
      !usePillarCombined &&
      combinedDiscipline &&
      followedPrograms.length > 0
  );

  let displayCardTitle = 'PERSENTASE KEDISIPLINAN';
  let displayPercentage: number | null = stats.percentage;
  let displayPredikat: string = stats.predikat;
  let displayTone: StudentDisciplineStats['tone'] = stats.tone;
  let displaySessionSubtitle =
    stats.percentage === null
      ? 'Belum ada sesi terjadwal'
      : `Hadir ${stats.hadirCount} dari ${stats.totalSessions} sesi terjadwal`;
  let displayAlpha = stats.alpha;
  let displayIzin = stats.izin;
  let displaySakit = stats.sakit;
  let displayUnitSuffix = '';

  if (activeProgramStats) {
    const isSakitOnly =
      activeProgramStats.score === 100 &&
      activeProgramStats.alfaWeight === 0 &&
      activeProgramStats.izinWeight === 0 &&
      activeProgramStats.sakitWeight > 0;
    displayCardTitle = `SKOR KEDISIPLINAN · ${activeProgramStats.program.nama.toUpperCase()}`;
    displayPercentage = activeProgramStats.score;
    displayPredikat = isSakitOnly ? 'Udzur Sakit' : activeProgramStats.predikat;
    displayTone = activeProgramStats.tone;
    displaySessionSubtitle =
      activeProgramStats.score === null
        ? 'Belum ada jadwal terjadwal'
        : `Hadir ${activeProgramStats.hadirWeight} dari ${activeProgramStats.totalWeight} ${activeProgramStats.unitLabel}`;
    displayAlpha = activeProgramStats.alfaWeight;
    displayIzin = activeProgramStats.izinWeight;
    displaySakit = activeProgramStats.sakitWeight;
    displayUnitSuffix = activeProgramStats.unitLabel;
  } else if (usePillarCombined && pillarDiscipline) {
    const onlyPillar =
      followedPillars.length === 1 ? followedPillars[0] : null;
    displayCardTitle =
      followedPillars.length > 1
        ? 'SKOR KEDISIPLINAN GABUNGAN'
        : `SKOR KEDISIPLINAN · ${followedPillars[0].pillar.nama.toUpperCase()}`;
    displayPercentage = pillarDiscipline.combinedScore;
    displayPredikat = pillarDiscipline.isSakitOnlyPerfect
      ? 'Udzur Sakit'
      : pillarDiscipline.predikat;
    displayTone = pillarDiscipline.tone;
    displaySessionSubtitle =
      displayPercentage === null
        ? 'Belum ada jadwal kegiatan diikuti'
        : onlyPillar
        ? `Hadir ${onlyPillar.hadirWeight} dari ${onlyPillar.totalWeight} bobot sesi`
        : `Rata-rata terbobot ${followedPillars.length} pilar diikuti`;
    displayAlpha = pillarDiscipline.alfaWeight;
    displayIzin = pillarDiscipline.izinWeight;
    displaySakit = pillarDiscipline.sakitWeight;
    displayUnitSuffix = '';
  } else if (useMultiCombined && combinedDiscipline) {
    const onlyProg =
      followedPrograms.length === 1 ? followedPrograms[0] : null;
    const allSameUnit = followedPrograms.every(
      (p) => p.unitLabel === followedPrograms[0].unitLabel
    );
    displayCardTitle =
      followedPrograms.length > 1
        ? 'SKOR KEDISIPLINAN GABUNGAN'
        : `SKOR KEDISIPLINAN · ${followedPrograms[0].program.nama.toUpperCase()}`;
    displayPercentage = combinedDiscipline.combinedScore;
    displayPredikat = combinedDiscipline.predikat;
    displayTone = combinedDiscipline.tone;
    displaySessionSubtitle =
      displayPercentage === null
        ? 'Belum ada jadwal program diikuti'
        : onlyProg
        ? `Hadir ${onlyProg.hadirWeight} dari ${onlyProg.totalWeight} ${onlyProg.unitLabel}`
        : `Rata-rata terbobot dari ${followedPrograms.length} program`;
    displayAlpha = followedPrograms.reduce((acc, p) => acc + p.alfaWeight, 0);
    displayIzin = followedPrograms.reduce((acc, p) => acc + p.izinWeight, 0);
    displaySakit = followedPrograms.reduce((acc, p) => acc + p.sakitWeight, 0);
    displayUnitSuffix = onlyProg
      ? onlyProg.unitLabel
      : allSameUnit
      ? followedPrograms[0].unitLabel
      : '';
  }

  const pdfWeightNote = scoreSettings
    ? `Bobot penalti: Alfa ${scoreSettings.penalti_alfa} · Izin ${String(
        scoreSettings.penalti_izin
      ).replace('.', ',')} · Sakit ${String(scoreSettings.penalti_sakit).replace(
        '.',
        ','
      )}`
    : 'Bobot ketidakhadiran: Alfa 1 · Izin 0,25 · Sakit 0';

  // Initialize A4 Portrait PDF (210 x 297 mm)
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 13;
  const contentWidth = pageWidth - marginX * 2; // 184mm

  // 1. KOP PESANTREN RESMI (3 Baris Padat)
  let cursorY = 12;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42); // Slate-900
  doc.text(
    'LAPORAN KEDISIPLINAN KEGIATAN SANTRI',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  cursorY += 4.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(6, 95, 70); // Emerald-800
  doc.text(
    'PONDOK PESANTREN DAN MADRASAH DINIYYAH FATHUL HUDA',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  cursorY += 3.4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(71, 85, 105); // Slate-600
  doc.text(
    'Sistem Informasi Kedisiplinan Kegiatan Santri Digital',
    pageWidth / 2,
    cursorY,
    { align: 'center' }
  );

  // Double horizontal divider under Kop with clean breathing clearance
  cursorY += 3.8;
  doc.setDrawColor(6, 95, 70);
  doc.setLineWidth(0.65);
  doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.2);
  doc.line(marginX, cursorY + 1, pageWidth - marginX, cursorY + 1);

  // 2. BLOK IDENTITAS SANTRI & PERIODE (Padat + Border Tegas)
  cursorY += 3.2;
  const infoBoxHeight = 15.5;
  doc.setFillColor(248, 250, 252); // Slate-50
  doc.setDrawColor(148, 163, 184); // Slate-400 (crisp print border)
  doc.setLineWidth(0.45);
  doc.roundedRect(marginX, cursorY, contentWidth, infoBoxHeight, 1.8, 1.8, 'FD');

  const leftColX = marginX + 3.2;
  const rightColX = marginX + contentWidth * 0.56;
  const leftValMaxW = contentWidth * 0.54 - 23;
  const rightValMaxW = contentWidth * 0.44 - 27;

  const drawInfoRow = (
    x: number,
    y: number,
    label: string,
    value: string,
    labelW: number,
    maxValW: number
  ) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.7);
    doc.setTextColor(100, 116, 139);
    doc.text(label, x, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    const lines = doc.splitTextToSize(`: ${value || '-'}`, maxValW) as string[];
    const displayLine =
      lines.length > 1
        ? `${lines[0].slice(0, Math.max(1, lines[0].length - 1))}...`
        : lines[0];
    doc.text(displayLine, x + labelW, y);
  };

  const row1Y = cursorY + 4.4;
  const row2Y = row1Y + 4.2;
  const row3Y = row2Y + 4.2;

  drawInfoRow(leftColX, row1Y, 'Nama Santri', student.nama, 20, leftValMaxW);
  drawInfoRow(
    rightColX,
    row1Y,
    'Kelas Formal',
    student.kelas_formal || '-',
    22,
    rightValMaxW
  );

  const nisUnit = `${student.nis || '-'} (Unit ${UNIT_LABELS[student.unit]})`;
  drawInfoRow(leftColX, row2Y, 'NIS / Unit', nisUnit, 20, leftValMaxW);
  drawInfoRow(
    rightColX,
    row2Y,
    'Kelas Madin',
    student.kelas_madin || '-',
    22,
    rightValMaxW
  );

  drawInfoRow(
    leftColX,
    row3Y,
    'Periode',
    periodLabel.replace(/\u2013/g, '-'),
    20,
    leftValMaxW
  );
  drawInfoRow(
    rightColX,
    row3Y,
    'Kelompok',
    student.kelompok_belajar || '-',
    22,
    rightValMaxW
  );

  cursorY += infoBoxHeight + 2.2;

  // 3. BARIS RINGKASAN: PERSENTASE KEDISIPLINAN (KIRI) + 3 KOTAK A/I/S (KANAN)
  const summaryRowH = 21.5;
  const pctCardW = 102;
  const cardGap = 2.5;
  const statGroupX = marginX + pctCardW + cardGap;
  const statGroupW = contentWidth - pctCardW - cardGap; // 79.5mm
  const miniGap = 2;
  const miniBoxW = (statGroupW - miniGap * 2) / 3; // ~25.17mm each

  const tonePalette: Record<
    StudentDisciplineStats['tone'],
    {
      text: RgbTuple;
      bar: RgbTuple;
      badgeBg: RgbTuple;
      badgeBorder: RgbTuple;
      badgeText: RgbTuple;
    }
  > = {
    emerald: {
      text: [4, 120, 87],
      bar: [5, 150, 105],
      badgeBg: [236, 253, 245],
      badgeBorder: [52, 211, 153],
      badgeText: [6, 95, 70],
    },
    sky: {
      text: [3, 105, 161],
      bar: [2, 132, 199],
      badgeBg: [240, 249, 255],
      badgeBorder: [56, 189, 248],
      badgeText: [7, 89, 133],
    },
    amber: {
      text: [180, 83, 9],
      bar: [245, 158, 11],
      badgeBg: [255, 251, 235],
      badgeBorder: [245, 158, 11],
      badgeText: [146, 64, 14],
    },
    orange: {
      text: [194, 65, 12],
      bar: [249, 115, 22],
      badgeBg: [255, 247, 237],
      badgeBorder: [251, 146, 60],
      badgeText: [154, 52, 18],
    },
    rose: {
      text: [190, 18, 60],
      bar: [225, 29, 72],
      badgeBg: [255, 241, 242],
      badgeBorder: [251, 113, 133],
      badgeText: [159, 18, 57],
    },
    slate: {
      text: [100, 116, 139],
      bar: [203, 213, 225],
      badgeBg: [241, 245, 249],
      badgeBorder: [148, 163, 184],
      badgeText: [71, 85, 105],
    },
  };

  const tone = tonePalette[displayTone];

  // Left Percentage Card (crisp 0.45mm border)
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.45);
  doc.roundedRect(marginX, cursorY, pctCardW, summaryRowH, 1.8, 1.8, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.6);
  doc.setTextColor(100, 116, 139);
  const titleLines = doc.splitTextToSize(displayCardTitle, pctCardW - 48) as string[];
  doc.text(titleLines[0] || 'SKOR KEDISIPLINAN', marginX + 3.2, cursorY + 4.2);

  // Predikat badge on top-right of percentage card
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.4);
  const badgeText = displayPredikat;
  const badgeW = Math.min(46, doc.getTextWidth(badgeText) + 4.6);
  const badgeX = marginX + pctCardW - 2.8 - badgeW;
  const badgeY = cursorY + 1.6;
  doc.setFillColor(...tone.badgeBg);
  doc.setDrawColor(...tone.badgeBorder);
  doc.setLineWidth(0.28);
  doc.roundedRect(badgeX, badgeY, badgeW, 4.2, 1, 1, 'FD');
  doc.setTextColor(...tone.badgeText);
  doc.text(badgeText, badgeX + badgeW / 2, badgeY + 2.9, { align: 'center' });

  // Big percentage number + sessions subtitle
  const pctStr =
    displayPercentage === null || !Number.isFinite(displayPercentage)
      ? '-'
      : formatPdfPct(displayPercentage);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15.5);
  doc.setTextColor(...tone.text);
  doc.text(pctStr, marginX + 3.2, cursorY + 11.4);

  const pctNumW = doc.getTextWidth(pctStr);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.1);
  doc.setTextColor(71, 85, 105);
  doc.text(displaySessionSubtitle, marginX + 3.2 + pctNumW + 2.2, cursorY + 11.0);

  // Progress bar
  const barX = marginX + 3.2;
  const barY = cursorY + 13.8;
  const barW = pctCardW - 6.4;
  const barH = 1.8;
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(barX, barY, barW, barH, 0.9, 0.9, 'F');
  const clampedPct =
    displayPercentage === null || !Number.isFinite(displayPercentage)
      ? 0
      : Math.min(100, Math.max(0, displayPercentage));
  if (clampedPct > 0) {
    doc.setFillColor(...tone.bar);
    doc.roundedRect(
      barX,
      barY,
      Math.max(2, (clampedPct / 100) * barW),
      barH,
      0.9,
      0.9,
      'F'
    );
  }

  // Weight note
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.setTextColor(100, 116, 139);
  doc.text(pdfWeightNote, marginX + 3.2, cursorY + 19.2);

  // Right 3 Mini Summary Boxes: Alfa, Izin, Sakit (matching crisp 0.45mm borders)
  const miniBoxes: Array<{
    title: string;
    value: number;
    sub: string;
    bg: RgbTuple;
    border: RgbTuple;
    titleColor: RgbTuple;
    numColor: RgbTuple;
  }> = [
    {
      title: 'ALFA',
      value: displayAlpha,
      sub: displayUnitSuffix ? displayUnitSuffix : 'Tanpa ket.',
      bg: [255, 241, 242],
      border: [251, 113, 133],
      titleColor: [190, 18, 60],
      numColor: [190, 18, 60],
    },
    {
      title: 'IZIN',
      value: displayIzin,
      sub: displayUnitSuffix ? displayUnitSuffix : 'Izin resmi',
      bg: [240, 249, 255],
      border: [56, 189, 248],
      titleColor: [3, 105, 161],
      numColor: [3, 105, 161],
    },
    {
      title: 'SAKIT',
      value: displaySakit,
      sub: displayUnitSuffix ? displayUnitSuffix : 'Udzur sakit',
      bg: [255, 251, 235],
      border: [245, 158, 11],
      titleColor: [146, 64, 14],
      numColor: [180, 83, 9],
    },
  ];

  miniBoxes.forEach((box, idx) => {
    const bx = statGroupX + idx * (miniBoxW + miniGap);
    doc.setFillColor(...box.bg);
    doc.setDrawColor(...box.border);
    doc.setLineWidth(0.45);
    doc.roundedRect(bx, cursorY, miniBoxW, summaryRowH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...box.titleColor);
    doc.text(box.title, bx + miniBoxW / 2, cursorY + 4.5, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14.5);
    doc.setTextColor(...box.numColor);
    doc.text(String(box.value), bx + miniBoxW / 2, cursorY + 13.2, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    doc.setTextColor(...box.titleColor);
    doc.text(box.sub, bx + miniBoxW / 2, cursorY + 18.8, { align: 'center' });
  });

  cursorY += summaryRowH + 2.2;

  // 3A. NOTICE REM BATAS ALFA / PERINGATAN PILAR (bila aktif)
  const hasPillarNotice = Boolean(
    usePillarCombined &&
      pillarDiscipline &&
      (pillarDiscipline.alfaBrakeTriggered || pillarDiscipline.hasPillarWarning)
  );
  if (usePillarCombined && pillarDiscipline && hasPillarNotice) {
    const isBrake = pillarDiscipline.alfaBrakeTriggered;
    const noticeText = isBrake
      ? `Rem Batas Alfa aktif pada pilar: ${pillarDiscipline.alfaBrakePillarNames.join(', ')} - predikat dibatasi maksimal Perlu Pembinaan.`
      : `Perlu perhatian: skor pilar ${pillarDiscipline.warningPillarNames.join(', ')} berada di bawah ambang ${pillarDiscipline.warningThreshold}%.`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    const wrappedNotice = doc.splitTextToSize(
      noticeText,
      contentWidth - 6.4
    ) as string[];
    const noticeLines = wrappedNotice.slice(0, 2);
    const noticeH = noticeLines.length > 1 ? 8.6 : 6.0;
    doc.setFillColor(...(isBrake ? ([255, 247, 237] as RgbTuple) : ([255, 251, 235] as RgbTuple)));
    doc.setDrawColor(...(isBrake ? ([251, 146, 60] as RgbTuple) : ([245, 158, 11] as RgbTuple)));
    doc.setLineWidth(0.35);
    doc.roundedRect(marginX, cursorY, contentWidth, noticeH, 1.4, 1.4, 'FD');
    doc.setTextColor(...(isBrake ? ([154, 52, 18] as RgbTuple) : ([146, 64, 14] as RgbTuple)));
    noticeLines.forEach((line, idx) => {
      doc.text(line, marginX + 3.2, cursorY + 3.8 + idx * 3.2);
    });
    cursorY += noticeH + 2.0;
  }

  // 3B. RINGKASAN PER PILAR / PROGRAM (ketika viewing combined > 1 item)
  if (usePillarCombined && pillarDiscipline && followedPillars.length > 1) {
    const cols = Math.min(3, followedPillars.length);
    const pillarGap = 2.0;
    const pillarCardW = (contentWidth - pillarGap * (cols - 1)) / cols;
    const pillarCardH = 11.4;
    const rowCount = Math.ceil(followedPillars.length / cols);

    followedPillars.forEach((pl, idx) => {
      const colIdx = idx % cols;
      const rowIdx = Math.floor(idx / cols);
      const px = marginX + colIdx * (pillarCardW + pillarGap);
      const py = cursorY + rowIdx * (pillarCardH + 1.8);
      const plTone = tonePalette[pl.tone];
      const plScoreStr =
        pl.score === null || !Number.isFinite(pl.score)
          ? '-'
          : formatPdfPct(pl.score);

      const cardFill: RgbTuple = pl.alfaBrakeTriggered
        ? [255, 247, 237]
        : pl.isBelowWarning
        ? [255, 251, 235]
        : [248, 250, 252];
      const cardBorder: RgbTuple = pl.alfaBrakeTriggered
        ? [251, 146, 60]
        : pl.isBelowWarning
        ? [245, 158, 11]
        : [203, 213, 225];

      doc.setFillColor(...cardFill);
      doc.setDrawColor(...cardBorder);
      doc.setLineWidth(0.32);
      doc.roundedRect(px, py, pillarCardW, pillarCardH, 1.4, 1.4, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(15, 23, 42);
      const labelTitle = `${pl.pillar.nama} (${pl.pillar.bobot}%)`;
      const nameClip = (
        doc.splitTextToSize(labelTitle, pillarCardW - 18) as string[]
      )[0];
      doc.text(nameClip || pl.pillar.nama, px + 2.4, py + 4.0);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(
        ...(pl.alfaBrakeTriggered ? ([194, 65, 12] as RgbTuple) : plTone.text)
      );
      doc.text(plScoreStr, px + pillarCardW - 2.4, py + 4.2, { align: 'right' });

      const statusFlag = pl.alfaBrakeTriggered
        ? ` · Batas A:${pl.alfaWeight}/${pl.maxAlfaLimit}`
        : pl.isBelowWarning
        ? ` · <${pillarDiscipline.warningThreshold}%`
        : '';
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.0);
      doc.setTextColor(
        ...(pl.alfaBrakeTriggered ? ([154, 52, 18] as RgbTuple) : ([71, 85, 105] as RgbTuple))
      );
      doc.text(
        `Hadir ${pl.hadirWeight}/${pl.totalWeight} · A:${pl.alfaWeight} I:${pl.izinWeight} S:${pl.sakitWeight}${statusFlag}`,
        px + 2.4,
        py + 8.7
      );
    });

    cursorY += rowCount * pillarCardH + (rowCount - 1) * 1.8 + 2.4;
  } else if (useMultiCombined && followedPrograms.length > 1) {
    const cols = Math.min(3, followedPrograms.length);
    const progGap = 2.0;
    const progCardW = (contentWidth - progGap * (cols - 1)) / cols;
    const progCardH = 11.2;
    const rowCount = Math.ceil(followedPrograms.length / cols);

    followedPrograms.forEach((fp, idx) => {
      const colIdx = idx % cols;
      const rowIdx = Math.floor(idx / cols);
      const px = marginX + colIdx * (progCardW + progGap);
      const py = cursorY + rowIdx * (progCardH + 1.8);
      const fpTone = tonePalette[fp.tone];
      const fpScoreStr =
        fp.score === null || !Number.isFinite(fp.score)
          ? '-'
          : formatPdfPct(fp.score);

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.32);
      doc.roundedRect(px, py, progCardW, progCardH, 1.4, 1.4, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(15, 23, 42);
      const nameClip = (
        doc.splitTextToSize(fp.program.nama, progCardW - 18) as string[]
      )[0];
      doc.text(nameClip || fp.program.nama, px + 2.4, py + 4.0);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(...fpTone.text);
      doc.text(fpScoreStr, px + progCardW - 2.4, py + 4.2, { align: 'right' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.1);
      doc.setTextColor(71, 85, 105);
      doc.text(
        `Hadir ${fp.hadirWeight}/${fp.totalWeight} ${fp.unitLabel} · A:${fp.alfaWeight} I:${fp.izinWeight} S:${fp.sakitWeight}`,
        px + 2.4,
        py + 8.6
      );
    });

    cursorY += rowCount * progCardH + (rowCount - 1) * 1.8 + 2.4;
  } else if (!hasPillarNotice) {
    const hasTrendBlock = Boolean(trend && trend.points.length > 0);
    if (!hasTrendBlock) {
      cursorY += 2.3;
    }
  }

  // 4. BLOK GRAFIK PERKEMBANGAN KEDISIPLINAN (Padat + Border Tegas)
  if (trend && trend.points.length > 0) {
    if (trend.points.length === 1) {
      // Compact 1-row summary strip when only 1 active day/week exists
      const pt = trend.points[0];
      const isHistoricalSingleDay =
        trend.granularity === 'harian' && pt.endDate < todayRef;
      const stripH = 10.5;

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.45);
      doc.roundedRect(marginX, cursorY, contentWidth, stripH, 1.8, 1.8, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(15, 23, 42);
      doc.text(
        `Perkembangan Kedisiplinan · ${pt.fullLabel.replace(/\u2013/g, '-')}`,
        marginX + 3.2,
        cursorY + 4.3
      );

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.7);
      doc.setTextColor(100, 116, 139);
      const absSummary =
        pt.alpha + pt.izin + pt.sakit > 0
          ? `A:${pt.alpha} · I:${pt.izin} · S:${pt.sakit}`
          : 'Hadir penuh';
      doc.text(
        `Hadir ${pt.hadirCount}/${pt.totalSessions} sesi · ${absSummary}`,
        marginX + 3.2,
        cursorY + 8.3
      );

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(71, 85, 105);
      const statusText = isHistoricalSingleDay
        ? `Rentang 1 hari aktif (${formatPdfPct(pt.percentage)})`
        : `Baru 1 ${trend.granularity === 'harian' ? 'hari' : 'pekan'} berjalan (${formatPdfPct(
            pt.percentage
          )})`;
      doc.text(statusText, marginX + contentWidth - 3.2, cursorY + 6.3, {
        align: 'right',
      });

      cursorY += stripH + 4.8;
    } else {
      // Compact vector line chart (height: 34mm, crisp 0.45mm border)
      const chartCardH = 34;
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.45);
      doc.roundedRect(marginX, cursorY, contentWidth, chartCardH, 1.8, 1.8, 'FD');

      const latestPct = trend.points[trend.points.length - 1]?.percentage ?? 100;
      const strokeRgb: RgbTuple =
        trend.direction === 'turun'
          ? [225, 29, 72] // rose-600
          : trend.direction === 'naik'
          ? [5, 150, 105] // emerald-600
          : latestPct >= 90
          ? [5, 150, 105]
          : latestPct >= 80
          ? [217, 119, 6]
          : [225, 29, 72];

      // Header row inside chart card
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(15, 23, 42);
      const subMeta = trend.comparisonLabel
        ? `${trend.granularityLabel} · ${trend.comparisonLabel}`
        : trend.granularityLabel;
      doc.text('PERKEMBANGAN KEDISIPLINAN', marginX + 3.2, cursorY + 4.3);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(100, 116, 139);
      doc.text(subMeta, marginX + 47.5, cursorY + 4.3);

      // Trend status on right
      let trendStatusLabel = 'Stabil';
      let trendStatusColor: RgbTuple =
        latestPct >= 90 ? [4, 120, 87] : [71, 85, 105];
      if (trend.direction === 'naik' && trend.deltaPercentage !== null) {
        trendStatusLabel = `Meningkat ${formatPdfDelta(trend.deltaPercentage)}`;
        trendStatusColor = [4, 120, 87];
      } else if (trend.direction === 'turun' && trend.deltaPercentage !== null) {
        trendStatusLabel = `Menurun ${formatPdfDelta(trend.deltaPercentage)}`;
        trendStatusColor = [190, 18, 60];
      } else if (
        trend.direction === 'stabil' &&
        trend.highestPoint?.percentage === 100 &&
        trend.lowestPoint?.percentage === 100
      ) {
        trendStatusLabel = 'Stabil di 100%';
        trendStatusColor = [4, 120, 87];
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...trendStatusColor);
      doc.text(trendStatusLabel, marginX + contentWidth - 3.2, cursorY + 4.3, {
        align: 'right',
      });

      // Plot area math
      const plotLeft = marginX + 12.2;
      const plotRight = marginX + contentWidth - 4.2;
      const plotTop = cursorY + 7.6;
      const plotBottom = cursorY + 24.1;
      const plotW = plotRight - plotLeft;
      const plotH = plotBottom - plotTop;

      const minPct = Math.min(...trend.points.map((p) => p.percentage));
      const yMin = minPct >= 80 ? 70 : minPct >= 55 ? 50 : 0;
      const yMax = 100;
      const yMid = Math.round((yMin + yMax) / 2);

      const getX = (idx: number) =>
        plotLeft + (idx / (trend.points.length - 1)) * plotW;
      const getY = (pct: number) => {
        const clamped = Math.max(yMin, Math.min(yMax, pct));
        const ratio = (clamped - yMin) / (yMax - yMin || 1);
        return plotBottom - ratio * plotH;
      };

      // Y-axis gridlines & labels
      [yMax, yMid, yMin].forEach((tick) => {
        const ty = getY(tick);
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(tick === 100 ? 0.25 : 0.18);
        doc.line(plotLeft, ty, plotRight, ty);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.4);
        doc.setTextColor(100, 116, 139);
        doc.text(`${tick}%`, plotLeft - 1.8, ty + 0.9, { align: 'right' });
      });

      // Polyline segments
      const coords = trend.points.map((pt, idx) => ({
        x: getX(idx),
        y: getY(pt.percentage),
        pt,
        idx,
      }));

      doc.setDrawColor(...strokeRgb);
      doc.setLineWidth(0.6);
      for (let i = 1; i < coords.length; i++) {
        doc.line(coords[i - 1].x, coords[i - 1].y, coords[i].x, coords[i].y);
      }

      // Data points
      coords.forEach(({ x, y, idx }) => {
        const isLast = idx === coords.length - 1;
        doc.setDrawColor(...strokeRgb);
        doc.setLineWidth(0.45);
        if (isLast) {
          doc.setFillColor(...strokeRgb);
          doc.circle(x, y, 1.05, 'FD');
        } else {
          doc.setFillColor(255, 255, 255);
          doc.circle(x, y, 0.8, 'FD');
        }
      });

      // Thinned X-axis labels (up to 7 labels cleanly spaced)
      const maxLabels = 7;
      const visibleTicks = new Set<number>();
      if (coords.length <= maxLabels) {
        coords.forEach((_, i) => visibleTicks.add(i));
      } else {
        visibleTicks.add(0);
        visibleTicks.add(coords.length - 1);
        const step = (coords.length - 1) / (maxLabels - 1);
        for (let k = 1; k < maxLabels - 1; k++) {
          visibleTicks.add(Math.round(k * step));
        }
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.3);
      doc.setTextColor(100, 116, 139);
      coords.forEach(({ x, pt, idx }) => {
        if (!visibleTicks.has(idx)) return;
        const align: 'left' | 'center' | 'right' =
          idx === 0 ? 'left' : idx === coords.length - 1 ? 'right' : 'center';
        doc.text(pt.shortLabel, x, plotBottom + 3.1, { align });
      });

      // Footer range line inside chart card
      const footerY = cursorY + chartCardH - 2.0;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(71, 85, 105);

      const hi = trend.highestPoint;
      const lo = trend.lowestPoint;
      if (hi && lo) {
        const rangeText =
          hi.percentage === lo.percentage
            ? `Konsisten ${formatPdfPct(hi.percentage)} di seluruh ${
                trend.points.length
              } ${trend.granularity === 'harian' ? 'hari' : 'pekan'} aktif`
            : `Tertinggi: ${formatPdfPct(hi.percentage)} (${
                hi.shortLabel
              })  ·  Terendah: ${formatPdfPct(lo.percentage)} (${lo.shortLabel})`;
        doc.text(rangeText, marginX + 3.2, footerY);
      }

      const lastPt = trend.points[trend.points.length - 1];
      if (lastPt) {
        const latestStr = `Terbaru (${lastPt.shortLabel}): ${formatPdfPct(
          lastPt.percentage
        )} · Hadir ${lastPt.hadirCount}/${lastPt.totalSessions} sesi`;
        doc.text(latestStr, marginX + contentWidth - 3.2, footerY, {
          align: 'right',
        });
      }

      cursorY += chartCardH + 4.8;
    }
  }

  // 5. RIWAYAT KETIDAKHADIRAN & PENCATATAN SANKSI / TA'ZIR
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `RIWAYAT KETIDAKHADIRAN (${logs.length} Catatan)`,
    marginX,
    cursorY + 2.6
  );
  cursorY += 4.2;

  let finalY = cursorY;
  const sortedLogs = [...logs].sort((a, b) => {
    const cmp = (b.tanggal || '').localeCompare(a.tanggal || '');
    if (cmp !== 0) return cmp;
    const actA = activityMap.get(a.activity_id);
    const actB = activityMap.get(b.activity_id);
    return (actB?.jam_mulai || '').localeCompare(actA?.jam_mulai || '');
  });

  if (sortedLogs.length === 0) {
    doc.setFillColor(236, 253, 245); // Emerald-50
    doc.setDrawColor(52, 211, 153); // Emerald-400 (crisp border)
    doc.setLineWidth(0.4);
    doc.roundedRect(marginX, cursorY, contentWidth, 12, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(6, 95, 70);
    doc.text(
      'Alhamdulillah, santri hadir penuh tanpa catatan Alpha, Izin, maupun Sakit pada periode ini.',
      pageWidth / 2,
      cursorY + 7.2,
      { align: 'center' }
    );
    finalY = cursorY + 21;
  } else {
    const statusLabelMap: Record<'A' | 'I' | 'S', string> = {
      A: 'Alfa',
      I: 'Izin',
      S: 'Sakit',
    };

    const tableRows: string[][] = sortedLogs.map((log, idx) => {
      const rawCode = log.tidak_hadir?.[student.id];
      const baseCode = extractAbsenceCode(rawCode);
      const act = activityMap.get(log.activity_id);
      const sch = scheduleMap.get(log.schedule_id);
      const subjectId = log.subject_id || sch?.subject_id;
      const subjectName = subjectId
        ? subjectMap.get(subjectId)?.nama_mapel
        : undefined;
      const baseActText = act ? act.nama_kegiatan : log.activity_id || '-';
      const actText = subjectName
        ? `${subjectName} - ${baseActText}`
        : baseActText;

      const progId =
        log.program_id ||
        sch?.program_id ||
        (act ? inferActivityProgramId(act) : '');
      const prog = progId ? programMap.get(progId) : undefined;
      const sessionWeight = log.jp_weight || sch?.jp_weight || 1;
      const countingMode: CountingMode =
        prog?.counting_mode || (sessionWeight > 1 ? 'per_jp' : 'per_kegiatan');
      const useJpLabel =
        countingMode === 'per_jp' ||
        sessionWeight > 1 ||
        String(rawCode || '').includes(':');
      const statusText = useJpLabel
        ? formatAbsenceBadgeLabel(rawCode, sessionWeight, countingMode)
        : baseCode
        ? statusLabelMap[baseCode]
        : rawCode || '-';

      return [
        String(idx + 1),
        formatShortIndonesianDate(log.tanggal),
        actText,
        statusText,
        '', // Sanksi / Ta'zir — kosong untuk diisi manual
        '', // Pelaksanaan (Tgl/Paraf) — kosong untuk diisi manual
      ];
    });

    autoTable(doc, {
      startY: cursorY,
      margin: { left: marginX, right: marginX, top: 13, bottom: 15 },
      head: [
        [
          'No',
          'Tanggal',
          'Kegiatan',
          'Status',
          "Sanksi / Ta'zir",
          'Pelaksanaan (Tgl/Paraf)',
        ],
      ],
      body: tableRows,
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7.5,
        minCellHeight: 6.8,
        cellPadding: { top: 2.0, right: 2, bottom: 2.0, left: 2 },
        textColor: [15, 23, 42],
        lineColor: [148, 163, 184],
        lineWidth: 0.25,
        valign: 'middle',
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [6, 95, 70], // Emerald-800
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 7.4,
        minCellHeight: 7.0,
        cellPadding: { top: 2.0, right: 2, bottom: 2.0, left: 2 },
        halign: 'center',
        valign: 'middle',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252], // Slate-50
      },
      columnStyles: {
        0: { cellWidth: 8, halign: 'center' },
        1: { cellWidth: 21 },
        2: { cellWidth: 44 },
        3: { cellWidth: 22, halign: 'center', fontStyle: 'bold' },
        4: { cellWidth: 48 },
        5: { cellWidth: 41 },
      },
      didParseCell: (hookData) => {
        if (hookData.section === 'body' && hookData.column.index === 3) {
          const val = String(hookData.cell.raw || '');
          if (val.startsWith('Alfa') || val.startsWith('Alpha')) {
            hookData.cell.styles.textColor = [190, 18, 60];
          } else if (val.startsWith('Izin')) {
            hookData.cell.styles.textColor = [3, 105, 161];
          } else if (val.startsWith('Sakit')) {
            hookData.cell.styles.textColor = [146, 64, 14];
          }
        }
      },
      rowPageBreak: 'avoid',
    });

    const tableMeta = (doc as jsPDF & { lastAutoTable?: { finalY?: number } })
      .lastAutoTable;
    finalY = (tableMeta?.finalY ?? cursorY) + 12;
  }

  // 6. BLOK TANDA TANGAN PENGESAHAN (ANTI-POTONG — otomatis pindah ke halaman berikutnya bila ruang kurang)
  const signatureBlockHeight = 38;
  if (finalY + signatureBlockHeight > pageHeight - 14) {
    doc.addPage();
    finalY = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.4);
  doc.setTextColor(15, 23, 42);

  // Tempat & tanggal tanpa nama hari/jam, rata kanan sejajar aman di dalam tepi konten
  doc.text(
    `Damai Makmur, ${formatIndonesianDateOnly(todayRef)}`,
    pageWidth - marginX,
    finalY,
    { align: 'right' }
  );

  // Spasi 1 baris di atas Mengetahui, dan 1 baris di bawah Mengetahui,
  const mengetahuiY = finalY + 7.2;
  doc.text('Mengetahui,', pageWidth / 2, mengetahuiY, { align: 'center' });

  const leftSignCenter = marginX + contentWidth * 0.25;
  const rightSignCenter = marginX + contentWidth * 0.75;
  const roleY = mengetahuiY + 7.2;

  doc.text('Pengasuh Pondok Pesantren', leftSignCenter, roleY, {
    align: 'center',
  });
  doc.text('Pendamping Kelompok', rightSignCenter, roleY, {
    align: 'center',
  });

  const signDotsY = roleY + 19.5;
  const dottedPlaceholder = '( ............................................. )';
  doc.text(dottedPlaceholder, leftSignCenter, signDotsY, { align: 'center' });
  doc.text(dottedPlaceholder, rightSignCenter, signDotsY, { align: 'center' });

  // 7. FOOTER SETIAP HALAMAN (Nama Santri & NIS Anti-Tertukar + Waktu Cetak + Nomor Halaman)
  const totalPages = doc.getNumberOfPages();
  const printedAt = getLocalDateTimeString();
  const nisLabel = student.nis ? ` (NIS: ${student.nis})` : '';

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 11.5, pageWidth - marginX, pageHeight - 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.1);
    doc.setTextColor(100, 116, 139);

    const rightFooterText = `Dicetak ${printedAt} WIB  ·  Halaman ${i} dari ${totalPages}`;
    const rightFooterWidth = doc.getTextWidth(rightFooterText);
    const maxLeftWidth = Math.max(35, contentWidth - rightFooterWidth - 6);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    const nisWidth = doc.getTextWidth(nisLabel);
    const rawName = (student.nama || 'Santri').trim();
    let displayName = rawName;
    if (doc.getTextWidth(displayName) + nisWidth > maxLeftWidth) {
      while (
        displayName.length > 3 &&
        doc.getTextWidth(`${displayName}...`) + nisWidth > maxLeftWidth
      ) {
        displayName = displayName.slice(0, -1).trimEnd();
      }
      displayName = `${displayName}...`;
    }

    doc.text(`${displayName}${nisLabel}`, marginX, pageHeight - 7.8);

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text(rightFooterText, pageWidth - marginX, pageHeight - 7.8, {
      align: 'right',
    });
  }

  const safeName = slugifyFilenameSegment(student.nama) || 'santri';
  const safePeriod =
    slugifyFilenameSegment(periodSlug || periodLabel) || todayRef;
  const filename = `laporan-kedisiplinan-${safeName}-${safePeriod}.pdf`;
  doc.save(filename);

  return {
    filename,
    rowCount: sortedLogs.length,
  };
}
