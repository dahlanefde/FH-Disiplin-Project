import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import type { Student } from '../../types';
import { downloadCsvFile } from '../../utils/attendanceUtils';
import { getLocalDateString, UNIT_LABELS } from '../../utils/dateUtils';

interface AdminNisUpdateModalProps {
  students: Student[];
  onApplyUpdates: (nextStudents: Student[], updatedCount: number) => Promise<void>;
  onClose: () => void;
}

interface ParsedChangeRow {
  rowNumber: number;
  student: Student;
  oldNis: string;
  newNis: string;
  duplicateReason?: string;
}

interface ParseAnalysis {
  changes: ParsedChangeRow[];
  unchangedCount: number;
  unknownIds: Array<{ rowNumber: number; id: string; nama: string }>;
  duplicateErrors: string[];
  formatError: string | null;
}

function quoteCsvAlways(value: string): string {
  const safe = String(value ?? '').replace(/"/g, '""');
  return `"${safe}"`;
}

function quoteCsvIfNeeded(value: string): string {
  const str = String(value ?? '');
  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function cleanExcelCell(raw: string): string {
  let value = (raw || '').trim();
  // Strip Excel text-formula wrapper like ="00123"
  const excelTextMatch = value.match(/^="([\s\S]*)"$/);
  if (excelTextMatch) {
    value = excelTextMatch[1].replace(/""/g, '"').trim();
  }
  if (value.startsWith("'") && value.length > 1) {
    value = value.slice(1).trim();
  }
  return value;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result.map((cell) => cleanExcelCell(cell));
}

function buildUpdateNisTemplateCsv(students: Student[]): string {
  const header = 'id,nama,unit,nis_saat_ini,nis_baru';
  const sorted = [...students].sort((a, b) => {
    if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
    return a.nama.localeCompare(b.nama, 'id');
  });

  const lines = sorted.map((s) =>
    [
      quoteCsvAlways(s.id),
      quoteCsvIfNeeded(s.nama),
      quoteCsvIfNeeded(s.unit),
      quoteCsvAlways(s.nis || ''),
      '',
    ].join(',')
  );

  return '\uFEFF' + [header, ...lines].join('\n');
}

function analyzeNisUpdateCsv(csvText: string, students: Student[]): ParseAnalysis {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const rawLines = cleanText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (rawLines.length < 2) {
    return {
      changes: [],
      unchangedCount: 0,
      unknownIds: [],
      duplicateErrors: [],
      formatError:
        'File CSV tidak memiliki baris data. Pastikan baris header dan minimal satu baris santri tersedia.',
    };
  }

  const firstLine = rawLines[0];
  const delimiter =
    firstLine.includes(';') && !firstLine.includes(',')
      ? ';'
      : firstLine.includes('\t') && !firstLine.includes(',')
      ? '\t'
      : ',';

  const headerCols = splitCsvLine(firstLine, delimiter).map((h) =>
    h.toLowerCase().replace(/\s+/g, '_')
  );

  const idIdx = headerCols.findIndex((h) => h === 'id' || h === 'student_id');
  const nisBaruIdx = headerCols.findIndex(
    (h) => h === 'nis_baru' || h === 'nisbaru' || h === 'new_nis'
  );
  const namaIdx = headerCols.findIndex((h) => h === 'nama' || h.includes('nama'));

  if (idIdx < 0 || nisBaruIdx < 0) {
    return {
      changes: [],
      unchangedCount: 0,
      unknownIds: [],
      duplicateErrors: [],
      formatError:
        'Header CSV harus memiliki kolom "id" dan "nis_baru". Gunakan file dari tombol Unduh Template Update NIS.',
    };
  }

  const studentById = new Map(students.map((s) => [s.id, s]));
  const changesByStudentId = new Map<string, ParsedChangeRow>();
  const duplicateRowIdErrors: string[] = [];
  const unknownIds: Array<{ rowNumber: number; id: string; nama: string }> = [];
  let unchangedCount = 0;

  for (let i = 1; i < rawLines.length; i++) {
    const cols = splitCsvLine(rawLines[i], delimiter);
    const id = (cols[idIdx] || '').trim();
    const newNis = (cols[nisBaruIdx] || '').trim();
    const csvNama = namaIdx >= 0 ? (cols[namaIdx] || '').trim() : '';

    if (!id) continue;

    const student = studentById.get(id);
    if (!student) {
      if (newNis) {
        unknownIds.push({ rowNumber: i + 1, id, nama: csvNama || '-' });
      }
      continue;
    }

    const currentNis = (student.nis || '').trim();
    if (!newNis || newNis === currentNis) {
      unchangedCount += 1;
      continue;
    }

    if (changesByStudentId.has(student.id)) {
      duplicateRowIdErrors.push(
        `Baris ${i + 1}: ID santri "${student.id}" (${student.nama}) muncul lebih dari satu kali di file CSV.`
      );
      continue;
    }

    changesByStudentId.set(student.id, {
      rowNumber: i + 1,
      student,
      oldNis: currentNis,
      newNis,
    });
  }

  const changes = Array.from(changesByStudentId.values());

  // Build final effective NIS map across ALL students to catch both intra-CSV and existing-student collisions
  const ownersByNormalizedNis = new Map<
    string,
    Array<{ studentId: string; nama: string; nis: string; isChanged: boolean }>
  >();

  for (const s of students) {
    const change = changesByStudentId.get(s.id);
    const finalNis = (change ? change.newNis : s.nis || '').trim();
    if (!finalNis) continue;
    const key = finalNis.toLowerCase();
    const list = ownersByNormalizedNis.get(key) || [];
    list.push({
      studentId: s.id,
      nama: s.nama,
      nis: finalNis,
      isChanged: Boolean(change),
    });
    ownersByNormalizedNis.set(key, list);
  }

  const duplicateErrors: string[] = [...duplicateRowIdErrors];
  const flaggedNisKeys = new Set<string>();

  for (const [nisKey, owners] of ownersByNormalizedNis.entries()) {
    if (owners.length <= 1) continue;
    // Only flag collisions involving at least one student being changed in this CSV
    if (!owners.some((o) => o.isChanged)) continue;
    flaggedNisKeys.add(nisKey);
    const names = owners
      .map((o) => (o.isChanged ? `${o.nama} (baru)` : `${o.nama} (sudah ada)`))
      .join(' & ');
    duplicateErrors.push(`NIS "${owners[0].nis}" bentrok antara: ${names}.`);
  }

  const annotatedChanges = changes.map((row) => {
    const key = row.newNis.toLowerCase();
    if (!flaggedNisKeys.has(key)) return row;
    const others = (ownersByNormalizedNis.get(key) || [])
      .filter((o) => o.studentId !== row.student.id)
      .map((o) => o.nama);
    return {
      ...row,
      duplicateReason: `Bentrok dengan ${others.join(', ')}`,
    };
  });

  return {
    changes: annotatedChanges,
    unchangedCount,
    unknownIds,
    duplicateErrors,
    formatError: null,
  };
}

export const AdminNisUpdateModal: React.FC<AdminNisUpdateModalProps> = ({
  students,
  onApplyUpdates,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string>('');
  const [csvText, setCsvText] = useState<string>('');
  const [applying, setApplying] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const analysis = useMemo<ParseAnalysis | null>(() => {
    if (!csvText.trim()) return null;
    return analyzeNisUpdateCsv(csvText, students);
  }, [csvText, students]);

  const handleDownloadTemplate = () => {
    const csv = buildUpdateNisTemplateCsv(students);
    downloadCsvFile(csv, `template-update-nis-${getLocalDateString()}.csv`);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setSubmitError(null);
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const canApply =
    Boolean(analysis) &&
    !analysis!.formatError &&
    analysis!.duplicateErrors.length === 0 &&
    analysis!.changes.length > 0 &&
    !applying;

  const handleConfirmApply = async () => {
    if (!analysis || !canApply) return;
    setSubmitError(null);
    setApplying(true);
    try {
      const updateMap = new Map(
        analysis.changes.map((c) => [c.student.id, c.newNis])
      );
      const nextStudents = students.map((s) => {
        const nextNis = updateMap.get(s.id);
        if (!nextNis) return s;
        return {
          ...s,
          nis_lama: (s.nis || '').trim() || s.nis_lama,
          nis: nextNis,
          // Strictly preserve s.id and existing s.pin_wali untouched
        };
      });
      await onApplyUpdates(nextStudents, analysis.changes.length);
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan pembaruan NIS santri.'
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nis-update-modal-title"
      onClick={() => {
        if (!applying) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
          <div>
            <h3
              id="nis-update-modal-title"
              className="text-base font-bold text-slate-900"
            >
              Update NIS Massal via CSV
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Perbarui NIS banyak santri sekaligus tanpa merusak riwayat absensi atau mengubah PIN Wali.
            </p>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            aria-label="Tutup modal update NIS"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Step 1: Download Template & Important Guidance */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold text-emerald-950">
                  Langkah 1 — Unduh Template Santri Saat Ini
                </div>
                <p className="text-xs text-emerald-900/85 leading-relaxed">
                  Template berisi kolom{' '}
                  <code className="font-mono font-semibold">
                    id, nama, unit, nis_saat_ini, nis_baru
                  </code>{' '}
                  untuk seluruh {students.length} santri.
                </p>
              </div>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Unduh Template Update NIS (CSV)
              </button>
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 flex items-start gap-2 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>Penting:</strong> Jangan ubah kolom <code className="font-mono font-semibold">id</code> di file CSV agar pencocokan santri tetap akurat. Isi kolom{' '}
                <code className="font-mono font-semibold">nis_baru</code> hanya untuk santri yang berubah; baris kosong otomatis dilewati.
              </span>
            </div>
          </div>

          {/* Step 2: Upload Edited CSV */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800">
                Langkah 2 — Unggah File CSV Hasil Edit
              </div>
              {fileName && (
                <button
                  type="button"
                  onClick={() => {
                    setFileName('');
                    setCsvText('');
                    setSubmitError(null);
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-rose-700 cursor-pointer"
                >
                  Hapus file
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-4 h-4 text-emerald-700" />
                {fileName ? 'Ganti File CSV' : 'Pilih File CSV Update NIS'}
              </button>
              {fileName && (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 font-medium">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                  {fileName}
                </span>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>
          </div>

          {/* Analysis & Preview */}
          {analysis && (
            <div className="space-y-3">
              {analysis.formatError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{analysis.formatError}</span>
                </div>
              ) : (
                <>
                  {/* Summary Strip */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 tabular-nums">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        {analysis.changes.length} santri akan diperbarui
                      </span>
                      <span className="text-slate-500 tabular-nums">
                        · {analysis.unchangedCount} tidak berubah
                      </span>
                      {analysis.unknownIds.length > 0 && (
                        <span className="text-amber-700 font-medium tabular-nums">
                          · {analysis.unknownIds.length} ID tidak ditemukan (dilewati)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Duplicate Conflicts Alert */}
                  {analysis.duplicateErrors.length > 0 && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 space-y-1.5 text-xs text-rose-900"
                    >
                      <div className="font-semibold flex items-center gap-1.5 text-rose-800">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        Ditemukan {analysis.duplicateErrors.length} duplikat NIS — perbaiki CSV sebelum menerapkan:
                      </div>
                      <ul className="list-disc pl-5 space-y-0.5 text-rose-800">
                        {analysis.duplicateErrors.slice(0, 8).map((err, idx) => (
                          <li key={idx}>{err}</li>
                        ))}
                        {analysis.duplicateErrors.length > 8 && (
                          <li>
                            ...dan {analysis.duplicateErrors.length - 8} konflik lainnya.
                          </li>
                        )}
                      </ul>
                    </div>
                  )}

                  {/* Unknown IDs Warning */}
                  {analysis.unknownIds.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900">
                      <span className="font-semibold">
                        {analysis.unknownIds.length} baris memiliki ID tidak dikenali dan akan diabaikan:
                      </span>{' '}
                      {analysis.unknownIds
                        .slice(0, 4)
                        .map((u) => `Baris ${u.rowNumber} (${u.id})`)
                        .join(', ')}
                      {analysis.unknownIds.length > 4 ? ', ...' : ''}
                    </div>
                  )}

                  {/* Preview Table */}
                  {analysis.changes.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-center text-xs text-slate-500">
                      Tidak ada perubahan NIS terdeteksi pada file CSV yang diunggah.
                    </div>
                  ) : (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="max-h-[260px] overflow-y-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold sticky top-0">
                            <tr>
                              <th className="px-3.5 py-2.5">Nama Santri</th>
                              <th className="px-3.5 py-2.5">Unit</th>
                              <th className="px-3.5 py-2.5">Perubahan NIS</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {analysis.changes.map((row) => {
                              const hasError = Boolean(row.duplicateReason);
                              return (
                                <tr
                                  key={row.student.id}
                                  className={hasError ? 'bg-rose-50/80' : 'bg-white'}
                                >
                                  <td className="px-3.5 py-2.5">
                                    <div className="font-semibold text-slate-900">
                                      {row.student.nama}
                                    </div>
                                    <div className="text-[11px] text-slate-400 font-mono">
                                      {row.student.id}
                                    </div>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-slate-600 whitespace-nowrap">
                                    {UNIT_LABELS[row.student.unit]}
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
                                      <span className="text-slate-500 line-through">
                                        {row.oldNis || '-'}
                                      </span>
                                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                      <span
                                        className={`font-semibold ${
                                          hasError ? 'text-rose-700' : 'text-emerald-700'
                                        }`}
                                      >
                                        {row.newNis}
                                      </span>
                                    </div>
                                    {row.duplicateReason && (
                                      <div className="text-[11px] font-medium text-rose-700 mt-0.5">
                                        {row.duplicateReason}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={handleConfirmApply}
            className="min-h-[42px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <Check className="w-4 h-4" />
            {applying
              ? 'Menyimpan NIS...'
              : analysis && analysis.changes.length > 0
              ? `Terapkan NIS Baru (${analysis.changes.length})`
              : 'Terapkan NIS Baru'}
          </button>
        </div>
      </div>
    </div>
  );
};
