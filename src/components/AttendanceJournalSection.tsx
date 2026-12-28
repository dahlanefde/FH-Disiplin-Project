import React, { useEffect, useState } from 'react';
import { BookOpen, ChevronRight, History, Loader2, Lock, Plus } from 'lucide-react';
import type { Activity, Program, SubjectProgressItem } from '../types';
import { formatShortIndonesianDate } from '../utils/dateUtils';

interface AttendanceJournalSectionProps {
  idPrefix: string;
  activity: Activity;
  program?: Program;
  subjectName?: string;
  disabled?: boolean;
  materi: string;
  onChangeMateri: (val: string) => void;
  referensi: string;
  onChangeReferensi: (val: string) => void;
  tindakLanjut: string;
  onChangeTindakLanjut: (val: string) => void;
  catatanInternal: string;
  onChangeCatatanInternal: (val: string) => void;
  latestProgress: SubjectProgressItem | null;
  loadingProgress?: boolean;
  /** Optional general note merged into Journal to avoid duplicate Catatan boxes */
  catatan?: string;
  onChangeCatatan?: (val: string) => void;
  /** 'card' preserves standalone styling (AttendanceModal); 'accordion' renders flat inside unified attachments panel */
  variant?: 'card' | 'accordion';
  expanded?: boolean;
  onToggleExpanded?: () => void;
  materiInputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

export const AttendanceJournalSection: React.FC<
  AttendanceJournalSectionProps
> = ({
  idPrefix,
  activity,
  program,
  subjectName,
  disabled = false,
  materi,
  onChangeMateri,
  referensi,
  onChangeReferensi,
  tindakLanjut,
  onChangeTindakLanjut,
  catatanInternal,
  onChangeCatatanInternal,
  latestProgress,
  loadingProgress = false,
  catatan = '',
  onChangeCatatan,
  variant = 'card',
  expanded = true,
  onToggleExpanded,
  materiInputRef,
}) => {
  const policy = activity.mode_jurnal || 'off';

  const isRequired = policy === 'wajib';
  const showRef = Boolean(activity.jurnal_fields?.referensi);
  const showTindakLanjut = Boolean(activity.jurnal_fields?.tindak_lanjut);
  const showInternal = Boolean(activity.jurnal_fields?.catatan_internal);
  const hasGeneralNote = typeof onChangeCatatan === 'function';

  const hasAnySecondaryField =
    showRef || showTindakLanjut || showInternal || hasGeneralNote;
  const hasSecondaryContent = Boolean(
    (showRef && referensi.trim()) ||
      (showTindakLanjut && tindakLanjut.trim()) ||
      (showInternal && catatanInternal.trim()) ||
      (hasGeneralNote && catatan.trim())
  );

  const [showSecondaryFields, setShowSecondaryFields] =
    useState<boolean>(hasSecondaryContent);

  useEffect(() => {
    if (hasSecondaryContent) {
      setShowSecondaryFields(true);
    }
  }, [hasSecondaryContent]);

  if (policy === 'off') {
    return null;
  }

  const labelReferensi =
    (program?.label_referensi || '').trim() || 'Referensi / Halaman';
  const labelTindakLanjut =
    (program?.label_tindak_lanjut || '').trim() || 'Tindak Lanjut / PR';

  const secondaryLabels: string[] = [];
  if (showRef) secondaryLabels.push(labelReferensi.split('/')[0].trim());
  if (showTindakLanjut) {
    secondaryLabels.push(labelTindakLanjut.split('/')[0].trim());
  }
  if (hasGeneralNote) secondaryLabels.push('Catatan');
  if (showInternal) secondaryLabels.push('Internal');

  const summaryPreview =
    materi.trim() ||
    catatan.trim() ||
    referensi.trim() ||
    tindakLanjut.trim() ||
    catatanInternal.trim();

  const renderJournalFields = (compactSecondary: boolean) => (
    <>
      {/* Latest Teaching Progress Hint (Pertemuan Terakhir) */}
      {loadingProgress ? (
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 shrink-0" />
          <span>Memuat progres pertemuan terakhir...</span>
        </div>
      ) : latestProgress ? (
        <div className="rounded-lg border border-sky-200/90 bg-sky-50/75 px-3 py-2 space-y-1 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-sky-900">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <History className="w-3.5 h-3.5 text-sky-700 shrink-0" />
              Pertemuan Terakhir
            </span>
            <span className="text-[11px] text-sky-800 font-medium tabular-nums">
              {latestProgress.tanggal
                ? formatShortIndonesianDate(latestProgress.tanggal)
                : '-'}{' '}
              · {latestProgress.guru_nama || 'Guru'}
            </span>
          </div>
          <p className="text-slate-800 leading-relaxed font-medium">
            {latestProgress.materi}
          </p>
          {latestProgress.referensi && (
            <p className="text-[11px] text-slate-600">
              <span className="font-semibold text-slate-700">
                {labelReferensi}:
              </span>{' '}
              {latestProgress.referensi}
            </p>
          )}
        </div>
      ) : null}

      {/* Materi / Pokok Bahasan */}
      <div className="space-y-1">
        <label
          htmlFor={`${idPrefix}-jurnal-materi`}
          className="block text-xs font-semibold text-slate-800"
        >
          Materi / Pokok Bahasan{' '}
          {isRequired && <span className="text-rose-600">*</span>}
        </label>
        <textarea
          ref={materiInputRef}
          id={`${idPrefix}-jurnal-materi`}
          rows={2}
          disabled={disabled}
          value={materi}
          onChange={(e) => onChangeMateri(e.target.value)}
          placeholder="Tulis materi / pokok bahasan yang disampaikan pada sesi ini..."
          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500 resize-y"
        />
      </div>

      {/* Compact Optional Fields Expander (in accordion mode when all secondary fields are empty) */}
      {compactSecondary && hasAnySecondaryField && !showSecondaryFields && (
        <button
          type="button"
          onClick={() => setShowSecondaryFields(true)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-800 py-0.5 cursor-pointer transition-colors"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          <span>
            Tambah {secondaryLabels.join(', ')} (opsional)
          </span>
        </button>
      )}

      {/* Optional Reference, Follow-up, General Note & Internal Note */}
      {(!compactSecondary || showSecondaryFields) && (
        <div className="space-y-3">
          {(showRef || showTindakLanjut) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {showRef && (
                <div className="space-y-1">
                  <label
                    htmlFor={`${idPrefix}-jurnal-ref`}
                    className="block text-xs font-semibold text-slate-700"
                  >
                    {labelReferensi}{' '}
                    <span className="font-normal text-slate-400">
                      (opsional)
                    </span>
                  </label>
                  <input
                    id={`${idPrefix}-jurnal-ref`}
                    type="text"
                    disabled={disabled}
                    value={referensi}
                    onChange={(e) => onChangeReferensi(e.target.value)}
                    placeholder={`Isi ${labelReferensi.toLowerCase()}...`}
                    className="w-full min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
              )}

              {showTindakLanjut && (
                <div className="space-y-1">
                  <label
                    htmlFor={`${idPrefix}-jurnal-tl`}
                    className="block text-xs font-semibold text-slate-700"
                  >
                    {labelTindakLanjut}{' '}
                    <span className="font-normal text-slate-400">
                      (opsional)
                    </span>
                  </label>
                  <input
                    id={`${idPrefix}-jurnal-tl`}
                    type="text"
                    disabled={disabled}
                    value={tindakLanjut}
                    onChange={(e) => onChangeTindakLanjut(e.target.value)}
                    placeholder={`Isi ${labelTindakLanjut.toLowerCase()}...`}
                    className="w-full min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
              )}
            </div>
          )}

          {hasGeneralNote && (
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-jurnal-catatan`}
                className="block text-xs font-semibold text-slate-700"
              >
                Catatan Tambahan{' '}
                <span className="font-normal text-slate-400">(opsional)</span>
              </label>
              <textarea
                id={`${idPrefix}-jurnal-catatan`}
                rows={2}
                disabled={disabled}
                value={catatan}
                onChange={(e) => onChangeCatatan(e.target.value)}
                placeholder="Catatan umum kegiatan atau kendala kelas..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 disabled:bg-slate-100 disabled:text-slate-500 resize-y"
              />
            </div>
          )}

          {showInternal && (
            <div className="space-y-1 pt-2 border-t border-slate-200/70">
              <label
                htmlFor={`${idPrefix}-jurnal-internal`}
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"
              >
                <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>Catatan Internal (Guru &amp; Admin saja)</span>
              </label>
              <textarea
                id={`${idPrefix}-jurnal-internal`}
                rows={2}
                disabled={disabled}
                value={catatanInternal}
                onChange={(e) => onChangeCatatanInternal(e.target.value)}
                placeholder="Evaluasi kelas / perilaku khusus untuk arsip internal staf..."
                className="w-full px-3 py-2 rounded-lg border border-amber-200 bg-amber-50/40 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-600/20 focus:border-amber-500 disabled:bg-slate-100 disabled:text-slate-500 resize-y"
              />
            </div>
          )}
        </div>
      )}
    </>
  );

  if (variant === 'accordion') {
    return (
      <div>
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
        >
          <div className="min-w-0 flex items-center gap-2.5">
            <BookOpen className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="text-sm font-semibold text-slate-800 shrink-0">
              Jurnal &amp; Catatan
            </span>
            <span className="text-xs truncate">
              {summaryPreview ? (
                <span className="text-emerald-700 font-medium">
                  · {summaryPreview}
                </span>
              ) : isRequired ? (
                <span className="text-rose-600 font-semibold">· Wajib</span>
              ) : (
                <span className="text-slate-400">
                  {subjectName ? `· ${subjectName}` : '· Opsional'}
                </span>
              )}
            </span>
          </div>
          <ChevronRight
            className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </button>

        {expanded && (
          <div className="px-3.5 pb-3.5 pt-2.5 bg-slate-50/50 border-t border-slate-100 space-y-2.5">
            {renderJournalFields(true)}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/30 p-3.5 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-emerald-700 shrink-0" />
          <h3 className="text-sm font-semibold text-slate-900 truncate">
            Jurnal Mengajar{subjectName ? ` — ${subjectName}` : ''}
          </h3>
        </div>
        <span
          className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
            isRequired
              ? 'bg-rose-100 text-rose-800 border border-rose-200'
              : 'bg-slate-100 text-slate-600 border border-slate-200'
          }`}
        >
          {isRequired ? 'Wajib Diisi' : 'Opsional'}
        </span>
      </div>
      {renderJournalFields(false)}
    </div>
  );
};
