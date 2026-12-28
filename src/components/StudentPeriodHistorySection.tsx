import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { fetchPeriodSummaries } from '../services/dataService';
import type {
  PeriodStudentSummary,
  PeriodSummaryDoc,
  Program,
  PromotionOutcome,
} from '../types';
import { getProgramScoreColorClass } from '../utils/attendanceUtils';

interface StudentPeriodHistorySectionProps {
  studentId: string;
  programs: Program[];
  viewerMode?: 'admin' | 'wali';
  defaultOpen?: boolean;
}

interface StudentHistoryCardItem {
  periodId: string;
  periodName: string;
  programId: string;
  programName: string;
  closedAt: string;
  entry: PeriodStudentSummary;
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
        label: 'Boyong / Pindah',
        className: 'bg-rose-50 text-rose-800 border-rose-200',
      };
    default:
      return {
        label: String(outcome || '-'),
        className: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

function formatNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export const StudentPeriodHistorySection: React.FC<
  StudentPeriodHistorySectionProps
> = ({ studentId, programs, viewerMode = 'admin', defaultOpen = false }) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [summaries, setSummaries] = useState<PeriodSummaryDoc[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const programMap = useMemo(
    () => new Map(programs.map((p) => [p.id, p])),
    [programs]
  );

  const loadSummaries = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const list = await fetchPeriodSummaries(undefined, { forceRefresh });
      setSummaries(list);
      setHasLoaded(true);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal memuat riwayat periode.';
      setErrorMsg(msg);
      setHasLoaded(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && !hasLoaded && !loading) {
      loadSummaries(false);
    }
  }, [isOpen, hasLoaded, loading, loadSummaries]);

  const studentHistoryCards = useMemo<StudentHistoryCardItem[]>(() => {
    const cards: StudentHistoryCardItem[] = [];
    for (const docItem of summaries) {
      const entry = docItem.students?.[studentId];
      if (!entry) continue;
      const prog = programMap.get(docItem.program_id);
      cards.push({
        periodId: docItem.period_id,
        periodName: docItem.nama_periode || docItem.period_id,
        programId: docItem.program_id,
        programName: prog?.nama || docItem.program_id,
        closedAt: docItem.closed_at || '',
        entry,
      });
    }
    return cards.sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  }, [summaries, studentId, programMap]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 transition-colors cursor-pointer"
        aria-expanded={isOpen}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
            <History className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Riwayat Tahun Ajaran Sebelumnya
              </h3>
              {hasLoaded && studentHistoryCards.length > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800 tabular-nums">
                  {studentHistoryCards.length} periode
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Rapor terbeku dari periode tahun ajaran yang sudah ditutup (terpisah dari tahun berjalan).
            </p>
          </div>
        </div>
        <span className="text-slate-400 shrink-0">
          {isOpen ? (
            <ChevronUp className="w-5 h-5" />
          ) : (
            <ChevronDown className="w-5 h-5" />
          )}
        </span>
      </button>

      {isOpen && (
        <div className="border-t border-slate-200 px-5 py-4 space-y-3 bg-slate-50/40">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">
              {viewerMode === 'wali'
                ? 'Menampilkan rekap resmi milik santri ini saja untuk setiap periode yang telah ditutup.'
                : 'Data skor & kelas di bawah bersifat permanen sesuai kondisi saat tutup buku periode.'}
            </p>
            <button
              type="button"
              onClick={() => loadSummaries(true)}
              disabled={loading}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              <span>Segarkan</span>
            </button>
          </div>

          {loading && !hasLoaded && (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
              <span>Memuat riwayat periode lampau...</span>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
              {errorMsg}
            </div>
          )}

          {hasLoaded && !errorMsg && studentHistoryCards.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-200 bg-white px-4 py-6 text-center text-xs text-slate-500">
              Belum ada riwayat periode tahun ajaran sebelumnya yang tercatat untuk santri ini.
            </div>
          )}

          {studentHistoryCards.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {studentHistoryCards.map((card) => {
                const outcome = getOutcomeBadge(card.entry.hasil_kenaikan);
                const scoreColor = getProgramScoreColorClass(
                  card.entry.skor_akhir
                );
                return (
                  <div
                    key={`${card.periodId}-${card.programId}`}
                    className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-emerald-700">
                          {card.programName}
                        </div>
                        <div className="text-sm font-bold text-slate-900 truncate mt-0.5">
                          {card.periodName}
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5">
                          Kelas / Grup:{' '}
                          <strong className="font-semibold text-slate-900">
                            {card.entry.grup_saat_itu || '-'}
                          </strong>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                          Skor Akhir
                        </div>
                        <div
                          className={`text-xl font-extrabold tabular-nums leading-tight mt-0.5 ${scoreColor}`}
                        >
                          {card.entry.skor_akhir === null ||
                          !Number.isFinite(card.entry.skor_akhir)
                            ? '—'
                            : card.entry.skor_akhir.toFixed(1)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${outcome.className}`}
                      >
                        {outcome.label}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        Total: {formatNum(card.entry.total_beban)}{' '}
                        {card.entry.satuan}
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-center">
                      <div className="rounded-lg bg-emerald-50/70 border border-emerald-100 py-1.5 px-1">
                        <div className="text-[10px] text-emerald-700 font-medium">
                          Hadir
                        </div>
                        <div className="text-xs font-bold text-emerald-900 tabular-nums">
                          {formatNum(card.entry.hadir)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-sky-50/70 border border-sky-100 py-1.5 px-1">
                        <div className="text-[10px] text-sky-700 font-medium">
                          Sakit
                        </div>
                        <div className="text-xs font-bold text-sky-900 tabular-nums">
                          {formatNum(card.entry.sakit)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-amber-50/70 border border-amber-100 py-1.5 px-1">
                        <div className="text-[10px] text-amber-700 font-medium">
                          Izin
                        </div>
                        <div className="text-xs font-bold text-amber-900 tabular-nums">
                          {formatNum(card.entry.izin)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-rose-50/70 border border-rose-100 py-1.5 px-1">
                        <div className="text-[10px] text-rose-700 font-medium">
                          Alfa
                        </div>
                        <div className="text-xs font-bold text-rose-900 tabular-nums">
                          {formatNum(card.entry.alfa)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
