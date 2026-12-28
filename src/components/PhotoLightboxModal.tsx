import React, { useEffect, useMemo, useState } from 'react';
import { ExternalLink, ImageOff, Loader2, X } from 'lucide-react';
import {
  deriveDirectPhotoPreviewCandidates,
  deriveOriginalDriveUrl,
} from '../utils/photoUtils';

interface PhotoLightboxModalProps {
  url: string;
  caption: string;
  onClose: () => void;
}

export const PhotoLightboxModal: React.FC<PhotoLightboxModalProps> = ({
  url,
  caption,
  onClose,
}) => {
  const candidates = useMemo(
    () => deriveDirectPhotoPreviewCandidates(url, '', 1280),
    [url]
  );
  const driveUrl = useMemo(() => deriveOriginalDriveUrl(url), [url]);

  const [candidateIndex, setCandidateIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [hasFailed, setHasFailed] = useState(false);

  useEffect(() => {
    setCandidateIndex(0);
    setIsLoading(true);
    setHasFailed(candidates.length === 0);
  }, [url, candidates.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeSrc = candidates[candidateIndex] || '';

  const handleImageError = () => {
    if (candidateIndex + 1 < candidates.length) {
      setCandidateIndex((prev) => prev + 1);
      setIsLoading(true);
    } else {
      setHasFailed(true);
      setIsLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={caption}
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-slate-100 truncate">
            {caption}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {driveUrl && (
              <a
                href={driveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                Buka di Drive
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup pratinjau foto"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="relative bg-black flex items-center justify-center p-2 min-h-[240px]">
          {hasFailed || !activeSrc ? (
            <div className="py-10 px-6 text-center space-y-3 max-w-sm">
              <div className="w-12 h-12 rounded-2xl bg-slate-800 text-slate-300 flex items-center justify-center mx-auto">
                <ImageOff className="w-6 h-6" />
              </div>
              <p className="text-sm font-medium text-slate-200">
                Pratinjau foto tidak dapat dimuat langsung di sini.
              </p>
              <p className="text-xs text-slate-400 leading-relaxed">
                Periksa koneksi internet atau buka file aslinya langsung di
                Google Drive.
              </p>
              {driveUrl && (
                <a
                  href={driveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
                >
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  Buka di Drive
                </a>
              )}
            </div>
          ) : (
            <>
              {isLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs pointer-events-none">
                  <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                  <span>Memuat pratinjau foto...</span>
                </div>
              )}
              <img
                key={activeSrc}
                src={activeSrc}
                alt={caption}
                referrerPolicy="no-referrer"
                onLoad={() => setIsLoading(false)}
                onError={handleImageError}
                className={`max-h-[75vh] w-auto object-contain rounded-lg transition-opacity duration-200 ${
                  isLoading ? 'opacity-0' : 'opacity-100'
                }`}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
