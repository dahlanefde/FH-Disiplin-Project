import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import {
  importAttendanceLogsBatch,
  type AttendanceBatchImportProgress,
  type AttendanceBatchImportResult,
} from '../services/dataService';
import { isOnlineMode } from '../services/firebaseClient';
import type {
  Activity,
  Schedule,
  Student,
  UserProfile,
} from '../types';
import {
  buildAttendanceImportTemplateCsv,
  parseAttendanceHistoryCsv,
} from '../utils/attendanceCsvImport';
import { getLocalDateString, UNIT_LABELS } from '../utils/dateUtils';
import { extractAbsenceCode } from '../utils/masterConfigUtils';

interface AdminAttendanceImportPanelProps {
  currentUserUid: string;
  currentUserName: string;
  activities: Activity[];
  schedules: Schedule[];
  students: Student[];
  users: UserProfile[];
  onImportCompleted?: (result: AttendanceBatchImportResult) => void;
  onNotify: (message: string) => void;
}

export const AdminAttendanceImportPanel: React.FC<
  AdminAttendanceImportPanelProps
> = ({
  currentUserUid,
  currentUserName,
  activities,
  schedules,
  students,
  users,
  onImportCompleted,
  onNotify,
}) => {
  const online = isOnlineMode();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] =
    useState<AttendanceBatchImportProgress | null>(null);
  const [lastResult, setLastResult] =
    useState<AttendanceBatchImportResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activityMap = useMemo(
    () => new Map(activities.map((a) => [a.id, a])),
    [activities]
  );

  const parseResult = useMemo(() => {
    if (!csvText.trim()) return null;
    return parseAttendanceHistoryCsv({
      csvText,
      activities,
      schedules,
      students,
      users,
      fallbackAdminUid: currentUserUid,
      fallbackAdminNama: currentUserName,
    });
  }, [
    csvText,
    activities,
    schedules,
    students,
    users,
    currentUserUid,
    currentUserName,
  ]);

  const validTotals = useMemo(() => {
    if (!parseResult) return { totalAbsences: 0, matchedByNis: 0, matchedByNama: 0 };
    let totalAbsences = 0;
    let matchedByNis = 0;
    let matchedByNama = 0;
    for (const row of parseResult.validRows) {
      totalAbsences += row.log.absent_ids.length;
      if (row.matchedBy === 'nis') matchedByNis++;
      else if (row.matchedBy === 'nama') matchedByNama++;
    }
    return { totalAbsences, matchedByNis, matchedByNama };
  }, [parseResult]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setLastResult(null);
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
    };
    reader.onerror = () => {
      setErrorMsg('Gagal membaca file CSV. Pastikan file tidak rusak.');
    };
    reader.readAsText(file, 'utf-8');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClearFile = () => {
    setFileName('');
    setCsvText('');
    setLastResult(null);
    setErrorMsg(null);
    setProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDownloadTemplate = () => {
    const today = getLocalDateString();
    const content = buildAttendanceImportTemplateCsv({
      activities,
      schedules,
      students,
      users,
      today,
    });
    const blob = new Blob(['\uFEFF' + content], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `template-impor-riwayat-absensi-${today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Template CSV riwayat absensi berhasil diunduh.');
  };

  const handleRunImport = async () => {
    if (!parseResult || parseResult.validRows.length === 0) return;
    setImporting(true);
    setErrorMsg(null);
    setLastResult(null);
    setProgress({
      phase: overwriteExisting ? 'writing' : 'checking',
      processed: 0,
      total: parseResult.validRows.length,
      currentBatch: 0,
      totalBatches: Math.ceil(parseResult.validRows.length / 400),
    });

    try {
      const result = await importAttendanceLogsBatch({
        logs: parseResult.validRows.map((r) => r.log),
        overwriteExisting,
        onProgress: (p) => setProgress(p),
      });
      setLastResult(result);
      onImportCompleted?.(result);

      if (result.importedCount > 0) {
        const skippedNote =
          result.skippedExistingCount > 0
            ? ` (${result.skippedExistingCount} sesi dilewati karena sudah ada)`
            : '';
        onNotify(
          `Berhasil menanam ${result.importedCount} sesi riwayat absensi${skippedNote}.`
        );
      } else if (result.skippedExistingCount > 0) {
        onNotify(
          `Semua ${result.skippedExistingCount} sesi sudah ada di database. Centang "Timpa sesi yang sudah ada" jika ingin memperbarui.`
        );
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Gagal mengimpor riwayat absensi CSV.';
      setErrorMsg(message);
      onNotify(message);
    } finally {
      setImporting(false);
    }
  };

  const progressPercent = useMemo(() => {
    if (!progress || progress.total <= 0) return 0;
    if (progress.phase === 'checking') return 12;
    if (progress.phase === 'recap') return 96;
    return Math.min(95, Math.round((progress.processed / progress.total) * 90) + 5);
  }, [progress]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Impor CSV Riwayat Absensi
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tanam data historis absensi ke koleksi{' '}
            <span className="font-mono text-slate-700">attendance_logs</span>{' '}
            melalui pencocokan otomatis ke Data Master (tanpa tambahan read).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            disabled={importing}
            className="min-h-[38px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Template CSV
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            Pilih File CSV
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.txt"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </div>

      <div className="p-5 space-y-5">
        {/* Empty / Upload Guidance Area */}
        {!csvText.trim() ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-6 sm:p-8 text-center space-y-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-lg mx-auto">
              <div className="text-sm font-semibold text-slate-900">
                Unggah file CSV riwayat absensi (.csv)
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Hanya baris dengan{' '}
                <span className="font-medium text-slate-700">
                  Status Sesi = Selesai
                </span>{' '}
                yang akan diproses. Pencocokan santri memprioritaskan kolom{' '}
                <span className="font-medium text-slate-700">
                  Rincian NIS Tidak Hadir
                </span>{' '}
                (misal <span className="font-mono">003:A; 010:I</span>), lalu
                otomatis mundur ke{' '}
                <span className="font-medium text-slate-700">
                  Rincian Tidak Hadir
                </span>{' '}
                berdasarkan nama santri.
              </p>
            </div>
            <div className="pt-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[42px] px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-2 cursor-pointer"
              >
                <Upload className="w-4 h-4 text-emerald-700" />
                Pilih File CSV dari Perangkat
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Selected File Strip */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {fileName || 'File CSV dipilih'}
                  </div>
                  {parseResult && (
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      {parseResult.totalDataRows} baris data terbaca
                      {parseResult.duplicateRowsCollapsed > 0
                        ? ` · ${parseResult.duplicateRowsCollapsed} duplikat tanggal & jadwal digabung`
                        : ''}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={handleClearFile}
                disabled={importing}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-600 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
                Ganti / Hapus
              </button>
            </div>

            {/* Validation Summary Metrics */}
            {parseResult && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
                  <div className="text-[11px] font-medium text-emerald-800">
                    Siap Impor (Valid)
                  </div>
                  <div className="text-xl font-bold text-emerald-700 font-mono tabular-nums mt-0.5">
                    {parseResult.validRows.length}
                  </div>
                  <div className="text-[11px] text-emerald-800/80 mt-0.5 tabular-nums">
                    {Math.ceil(parseResult.validRows.length / 400) || 0} batch
                    write
                  </div>
                </div>

                <div
                  className={`rounded-xl border p-3.5 ${
                    parseResult.issues.length > 0
                      ? 'border-rose-200 bg-rose-50/70'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div
                    className={`text-[11px] font-medium ${
                      parseResult.issues.length > 0
                        ? 'text-rose-800'
                        : 'text-slate-500'
                    }`}
                  >
                    Bermasalah / Dilewati
                  </div>
                  <div
                    className={`text-xl font-bold font-mono tabular-nums mt-0.5 ${
                      parseResult.issues.length > 0
                        ? 'text-rose-700'
                        : 'text-slate-900'
                    }`}
                  >
                    {parseResult.issues.length}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Perlu cek Data Master
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    Bukan &ldquo;Selesai&rdquo;
                  </div>
                  <div className="text-xl font-bold text-slate-800 font-mono tabular-nums mt-0.5">
                    {parseResult.ignoredNonCompleted}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Diabaikan otomatis
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    Catatan Tidak Hadir
                  </div>
                  <div className="text-xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                    {validTotals.totalAbsences}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    NIS: {validTotals.matchedByNis} · Nama:{' '}
                    {validTotals.matchedByNama}
                  </div>
                </div>
              </div>
            )}

            {/* Problematic / Skipped Rows List */}
            {parseResult && parseResult.issues.length > 0 && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/50 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-rose-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-900">
                    <AlertCircle className="w-4 h-4 text-rose-700 shrink-0" />
                    <span>
                      Daftar Baris Bermasalah / Dilewati (
                      {parseResult.issues.length})
                    </span>
                  </div>
                  <span className="text-[11px] text-rose-800">
                    Tidak akan ditulis ke database
                  </span>
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-rose-100">
                  {parseResult.issues.slice(0, 100).map((issue, idx) => (
                    <div
                      key={`${issue.rowNumber}-${idx}`}
                      className="px-4 py-2.5 text-xs flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3"
                    >
                      <span className="font-mono font-semibold text-rose-800 tabular-nums shrink-0">
                        Baris {issue.rowNumber}
                      </span>
                      <span className="text-slate-700 shrink-0">
                        {issue.tanggal} · {issue.kegiatan} ({issue.targetGrup})
                      </span>
                      <span className="text-rose-900 sm:ml-auto">
                        {issue.reason}
                      </span>
                    </div>
                  ))}
                  {parseResult.issues.length > 100 && (
                    <div className="px-4 py-2 text-[11px] text-rose-800 bg-rose-50">
                      Menampilkan 100 dari {parseResult.issues.length} baris
                      bermasalah.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Valid Rows Sample Preview */}
            {parseResult && parseResult.validRows.length > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Pratinjau Sesi Siap Impor
                  </span>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    Menampilkan {Math.min(15, parseResult.validRows.length)} dari{' '}
                    {parseResult.validRows.length} sesi
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-white text-[11px] text-slate-500 font-semibold">
                        <th className="px-3.5 py-2 whitespace-nowrap">
                          Tanggal
                        </th>
                        <th className="px-3.5 py-2">Kegiatan &amp; Grup</th>
                        <th className="px-3.5 py-2">Pengisi</th>
                        <th className="px-3.5 py-2 text-right whitespace-nowrap">
                          Tidak Hadir
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parseResult.validRows.slice(0, 15).map((item) => {
                        const act = activityMap.get(item.log.activity_id);
                        let a = 0;
                        let iCount = 0;
                        let s = 0;
                        for (const rawCode of Object.values(
                          item.log.tidak_hadir
                        )) {
                          const code = extractAbsenceCode(rawCode);
                          if (code === 'A') a++;
                          else if (code === 'I') iCount++;
                          else if (code === 'S') s++;
                        }
                        const parts: string[] = [];
                        if (a > 0) parts.push(`A:${a}`);
                        if (iCount > 0) parts.push(`I:${iCount}`);
                        if (s > 0) parts.push(`S:${s}`);

                        return (
                          <tr key={item.log.id} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {item.log.tanggal}
                            </td>
                            <td className="px-3.5 py-2 min-w-[180px]">
                              <div className="font-medium text-slate-900">
                                {act?.nama_kegiatan || item.log.activity_id}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {item.log.target_grup} · Unit{' '}
                                {item.log.unit
                                  ? UNIT_LABELS[item.log.unit]
                                  : '-'}
                              </div>
                            </td>
                            <td className="px-3.5 py-2 text-slate-700">
                              <div>{item.log.guru_pengisi_nama || '-'}</div>
                              {item.log.is_pengganti && (
                                <div className="text-[11px] text-sky-700">
                                  Badal
                                  {item.log.alasan_ganti
                                    ? ` · ${item.log.alasan_ganti}`
                                    : ''}
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                              {parts.length > 0 ? (
                                <span className="text-slate-800 font-medium">
                                  {parts.join(' · ')}
                                </span>
                              ) : (
                                <span className="font-sans text-emerald-700">
                                  Hadir penuh
                                </span>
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

            {/* Overwrite Toggle + Action Bar */}
            {parseResult && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={overwriteExisting}
                    onChange={(e) => setOverwriteExisting(e.target.checked)}
                    disabled={importing}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    <strong className="font-semibold text-slate-900 block">
                      Timpa sesi yang sudah ada
                    </strong>
                    {overwriteExisting
                      ? 'Sesi dengan tanggal & jadwal sama di database akan ditimpa ulang.'
                      : 'Sesi yang sudah tersimpan di tanggal & jadwal sama akan dilewati otomatis.'}
                  </span>
                </label>

                <button
                  type="button"
                  onClick={handleRunImport}
                  disabled={importing || parseResult.validRows.length === 0}
                  className="min-h-[44px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {importing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Mengimpor...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>
                        Tanam {parseResult.validRows.length} Sesi ke{' '}
                        {online ? 'Firestore' : 'Simulasi Lokal'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Progress Indicator */}
            {importing && progress && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-emerald-950">
                  <span>
                    {progress.phase === 'checking'
                      ? 'Memeriksa sesi yang sudah ada di rentang tanggal...'
                      : progress.phase === 'recap'
                      ? 'Menyinkronkan rekap kedisiplinan bulanan...'
                      : `Menyimpan batch ${progress.currentBatch}/${progress.totalBatches} (${progress.processed}/${progress.total} sesi)...`}
                  </span>
                  <span className="font-mono tabular-nums">
                    {progressPercent}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-emerald-100 overflow-hidden">
                  <div
                    className="h-full bg-emerald-700 transition-all duration-200"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            {/* Error Alert */}
            {errorMsg && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 flex items-start gap-2.5 text-xs text-rose-900">
                <AlertCircle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Success Result */}
            {lastResult && !importing && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 flex items-start gap-3 text-xs text-emerald-950">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    Impor Selesai · {lastResult.importedCount} sesi berhasil
                    ditanam
                    {lastResult.batchesCommitted > 0
                      ? ` (${lastResult.batchesCommitted} batch)`
                      : ''}
                  </div>
                  <div className="text-emerald-900/90 tabular-nums">
                    {lastResult.skippedExistingCount > 0
                      ? `${lastResult.skippedExistingCount} sesi dilewati karena sudah ada di database.`
                      : 'Seluruh sesi valid telah tersimpan dan cache lokal telah disegarkan.'}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
