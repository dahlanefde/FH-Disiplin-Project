import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  MoreVertical,
  PlusSquare,
  Share,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'banner' | 'full' | 'compact';
  dismissible?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'full',
  dismissible = false,
  className = '',
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroid,
    isInAppBrowser,
    promptInstall,
  } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowGuide(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showGuide]);

  if (isInstalled || dismissed) {
    return null;
  }

  // Keep compact & full staff buttons clean when native prompt / iOS isn't ready;
  // banner variant ALWAYS renders in regular browsers so users always have a clear Download shortcut.
  if (variant !== 'banner' && !isInstallable && !isIOS) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await promptInstall();
      if (!accepted) return;
      return;
    }
    setCopiedLink(false);
    setShowGuide(true);
  };

  const handleCopyAppLink = async () => {
    if (typeof window === 'undefined') return;
    const cleanUrl = `${window.location.origin}/`;
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setCopiedLink(true);
    } catch {
      try {
        const input = document.createElement('input');
        input.value = cleanUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        setCopiedLink(true);
      } catch {
        // Ignore clipboard denial cleanly
      }
    }
  };

  const guideTitle = isInAppBrowser
    ? 'Buka di Browser untuk Download'
    : isIOS
    ? 'Pasang FH Disiplin di iPhone / iPad'
    : 'Pasang Aplikasi FH Disiplin';

  const guideSubtitle = isInAppBrowser
    ? 'Browser bawaan WhatsApp/aplikasi belum mendukung pasang langsung'
    : isIOS
    ? 'Tambahkan ke Layar Utama Safari'
    : 'Pasang ke layar utama agar lebih cepat dibuka setiap hari';

  return (
    <>
      {variant === 'banner' ? (
        <section
          aria-label="Pintasan download aplikasi FH Disiplin"
          className={`rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-3 flex items-center justify-between gap-3 ${className}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-bold text-slate-900 leading-tight truncate">
                Download Aplikasi FH Disiplin
              </div>
              <p className="text-[11px] text-emerald-900/80 mt-0.5 leading-snug truncate">
                {isInstallable
                  ? 'Pasang di layar utama HP sekali ketuk'
                  : 'Pasang di layar utama HP agar lebih cepat dibuka'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleClick}
              className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-all cursor-pointer shadow-xs"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Download</span>
            </button>

            {dismissible && (
              <button
                type="button"
                onClick={() => setDismissed(true)}
                aria-label="Sembunyikan pintasan download sementara"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-emerald-800/70 hover:text-emerald-950 hover:bg-emerald-100/80 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </section>
      ) : variant === 'compact' ? (
        <button
          type="button"
          onClick={handleClick}
          aria-label="Pasang aplikasi FH Disiplin"
          className={`min-h-[38px] px-2.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${className}`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>Pasang</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${className}`}
        >
          <Download className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            {isIOS ? 'Pasang FH Disiplin di iPhone' : 'Pasang Aplikasi FH Disiplin'}
          </span>
        </button>
      )}

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="Logo FH Disiplin"
                  className="w-11 h-11 rounded-xl shadow-xs shrink-0"
                />
                <div className="min-w-0">
                  <h3
                    id="pwa-install-guide-title"
                    className="text-sm font-bold text-slate-900 leading-snug"
                  >
                    {guideTitle}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 leading-snug">
                    {guideSubtitle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Tutup panduan"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInAppBrowser ? (
              <ol className="space-y-3 text-xs text-slate-700 leading-relaxed">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Ketuk ikon{' '}
                    <span className="inline-flex items-center gap-0.5 font-semibold text-slate-900">
                      <MoreVertical className="w-3.5 h-3.5 text-emerald-700" />{' '}
                      titik tiga
                    </span>{' '}
                    di pojok kanan atas lalu pilih{' '}
                    <strong className="text-slate-900">
                      {isIOS ? 'Buka di Safari' : 'Buka di Chrome'}
                    </strong>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Setelah terbuka di {isIOS ? 'Safari' : 'Chrome'}, ketuk tombol{' '}
                    <strong className="text-slate-900">Download</strong> di bagian
                    atas halaman untuk memasang ke layar utama HP.
                  </span>
                </li>
              </ol>
            ) : isIOS ? (
              <ol className="space-y-3 text-xs text-slate-700 leading-relaxed">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Ketuk ikon{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <Share className="w-3.5 h-3.5 text-emerald-700" /> Bagikan
                    </span>{' '}
                    di bilah bawah Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Gulir ke bawah lalu pilih{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <PlusSquare className="w-3.5 h-3.5 text-emerald-700" />{' '}
                      Tambah ke Layar Utama
                    </span>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <span>
                    Ketuk <strong className="text-slate-900">Tambah</strong> di
                    pojok kanan atas agar ikon{' '}
                    <strong className="text-slate-900">FH Disiplin</strong> muncul
                    di beranda.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-3 text-xs text-slate-700 leading-relaxed">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Ketuk ikon menu{' '}
                    <span className="inline-flex items-center gap-0.5 font-semibold text-slate-900">
                      <MoreVertical className="w-3.5 h-3.5 text-emerald-700" />{' '}
                      titik tiga
                    </span>{' '}
                    di pojok kanan atas browser {isAndroid ? 'Chrome' : 'Anda'}.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Pilih{' '}
                    <strong className="text-slate-900">
                      Pasang aplikasi / Tambahkan ke layar utama
                    </strong>
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center shrink-0 mt-0.5">
                    3
                  </span>
                  <span>
                    Konfirmasi <strong className="text-slate-900">Pasang</strong>{' '}
                    agar ikon <strong className="text-slate-900">FH Disiplin</strong>{' '}
                    tersimpan di beranda perangkat.
                  </span>
                </li>
              </ol>
            )}

            <div className="space-y-2 pt-1">
              {isInAppBrowser && (
                <button
                  type="button"
                  onClick={handleCopyAppLink}
                  className="w-full min-h-[42px] rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-700" />
                      <span>Link Tersalin — Tempel di {isIOS ? 'Safari' : 'Chrome'}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Salin Link Aplikasi</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="w-full min-h-[42px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Mengerti
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
