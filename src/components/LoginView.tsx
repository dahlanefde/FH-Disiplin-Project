import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  GraduationCap,
  HardDrive,
  Lock,
  Mail,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { SEED_USERS } from '../data/seedData';
import {
  loginLocalQuick,
  loginWithEmailPassword,
} from '../services/dataService';
import { isOnlineMode } from '../services/firebaseClient';
import type { UserProfile, UserRole } from '../types';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { NetworkStatusBadge } from './OfflineStatusUI';
import { PWAInstallButton } from './PWAInstallButton';

interface LoginViewProps {
  onLoginSuccess: (user: UserProfile) => void;
  onOpenWaliPortal: () => void;
}

type LandingStep = 'choose' | 'staff';

const LOCAL_TEACHERS = SEED_USERS.filter(
  (u) => u.role === 'guru' || u.role === 'admin'
);

export const LoginView: React.FC<LoginViewProps> = ({
  onLoginSuccess,
  onOpenWaliPortal,
}) => {
  const online = isOnlineMode();
  const isBrowserOnline = useOnlineStatus();
  const [viewStep, setViewStep] = useState<LandingStep>('choose');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedTeacherUid, setSelectedTeacherUid] = useState<string>(
    LOCAL_TEACHERS[0]?.uid || 'guru-1'
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setLoading(true);
    try {
      const user = await loginWithEmailPassword(email, password);
      onLoginSuccess(user);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal masuk. Periksa kembali email dan kata sandi Anda.';
      setErrorMessage(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickLogin = (role: UserRole, preferredUid?: string) => {
    setErrorMessage(null);
    const user = loginLocalQuick(role, preferredUid);
    onLoginSuccess(user);
  };

  const handleBackToChooser = () => {
    setErrorMessage(null);
    setViewStep('choose');
  };

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-12">
      {/* Left institutional emerald panel on desktop */}
      <div className="hidden lg:flex lg:col-span-5 xl:col-span-6 bg-emerald-900 text-white relative overflow-hidden flex-col justify-between p-12">
        <svg
          aria-hidden="true"
          className="absolute inset-0 w-full h-full opacity-[0.07] pointer-events-none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern
              id="islamic-grid"
              width="72"
              height="72"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M36 0 L72 36 L36 72 L0 36 Z M36 12 L60 36 L36 60 L12 36 Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#islamic-grid)" />
        </svg>

        <div className="relative z-10 flex items-center gap-3">
          <img
            src="/pwa-192x192.png"
            alt="Logo FH Disiplin"
            className="w-10 h-10 rounded-xl ring-1 ring-emerald-700/80 shadow-sm shrink-0"
          />
          <span className="text-xl font-bold tracking-tight">FH Disiplin</span>
        </div>

        <div className="relative z-10 max-w-lg space-y-5">
          <h1 className="text-4xl font-bold tracking-tight leading-tight text-balance">
            Sistem Kedisiplinan &amp; Absensi Santri
          </h1>
          <p className="text-emerald-100/90 text-base leading-relaxed">
            Pencatatan kehadiran harian santri lintas halaqah, sekolah formal, dan madrasah diniyah. Memudahkan ustadz mencatat kehadiran serta wali santri memantau kedisiplinan putra/putrinya setiap hari.
          </p>
          <div className="pt-4 border-t border-emerald-800 grid grid-cols-3 gap-6">
            <div>
              <div className="text-2xl font-bold tabular-nums">500+</div>
              <div className="text-xs text-emerald-200/80 mt-0.5">
                Kapasitas Santri
              </div>
            </div>
            <div>
              <div className="text-2xl font-bold tabular-nums">100</div>
              <div className="text-xs text-emerald-200/80 mt-0.5">
                Akun Ustadz
              </div>
            </div>
            <div>
              <div className="text-2xl font-bold tabular-nums">2 Unit</div>
              <div className="text-xs text-emerald-200/80 mt-0.5">
                Putra &amp; Putri
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-xs text-emerald-200/75">
          Ponpes &amp; Madrasah Fathul Huda · Damai Makmur, Rimbo Ulu
        </div>
      </div>

      {/* Right entry container */}
      <div className="lg:col-span-7 xl:col-span-6 flex flex-col justify-center px-5 py-8 sm:px-10 lg:px-14">
        <div
          className={`w-full mx-auto ${
            viewStep === 'choose' ? 'max-w-xl' : 'max-w-md'
          }`}
        >
          {/* Mobile Brand Header */}
          <div className="flex items-center justify-between gap-3 mb-5 lg:hidden">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src="/pwa-192x192.png"
                alt="Logo FH Disiplin"
                className="w-10 h-10 rounded-xl shadow-xs shrink-0"
              />
              <div className="min-w-0">
                <div className="text-lg font-bold tracking-tight text-slate-900 truncate">
                  FH Disiplin
                </div>
                <div className="text-xs text-slate-500 truncate">
                  Ponpes &amp; Madrasah Fathul Huda
                </div>
              </div>
            </div>
            <NetworkStatusBadge
              isOnline={isBrowserOnline}
              pendingCount={0}
              variant="compact"
            />
          </div>

          {viewStep === 'choose' ? (
            <div className="space-y-6">
              {/* Pintasan Download Aplikasi tepat di bawah bar FH Disiplin */}
              <PWAInstallButton variant="banner" />
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                    Pilih Akses Masuk
                  </h2>
                  <p className="text-sm text-slate-500 mt-1 leading-relaxed">
                    Pilih sesuai peran Anda agar langsung diarahkan ke halaman yang tepat.
                  </p>
                </div>
                <div className="hidden lg:block shrink-0 pt-1">
                  <NetworkStatusBadge
                    isOnline={isBrowserOnline}
                    pendingCount={0}
                    variant="compact"
                  />
                </div>
              </div>

              {/* Status Banner (Hanya tampil pada Mode Simulasi Lokal) */}
              {!online && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 flex items-start gap-3">
                  <HardDrive className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-900 leading-relaxed">
                    <div className="font-semibold">
                      Mode Simulasi Lokal (Belum terhubung Firebase)
                    </div>
                    <div className="text-amber-800/90 mt-0.5">
                      Data tersimpan di browser perangkat ini. Isi{' '}
                      <code className="font-mono text-[11px]">src/config.js</code>{' '}
                      untuk beralih otomatis ke Mode Online.
                    </div>
                  </div>
                </div>
              )}

              {/* Two Clear Role Choice Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-4">
                {/* Card 1: Wali Santri */}
                <button
                  type="button"
                  onClick={onOpenWaliPortal}
                  className="group text-left rounded-2xl border-2 border-emerald-200 hover:border-emerald-500 bg-white hover:bg-emerald-50/40 p-5 sm:p-6 flex flex-col justify-between gap-5 shadow-xs transition-all active:scale-[0.99] cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
                >
                  <div className="space-y-3.5">
                    <div className="w-12 h-12 rounded-2xl bg-emerald-700 text-white flex items-center justify-center shadow-xs">
                      <GraduationCap className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-slate-900 tracking-tight">
                        Wali Santri
                      </h3>
                      <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                        Pantau kehadiran dan kedisiplinan putra/putri cukup dengan NIS dan PIN 4 digit.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3 pt-3 border-t border-emerald-100">
                    <p className="text-xs font-medium text-emerald-800">
                      Tanpa email · Tersimpan otomatis di HP
                    </p>
                    <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700 group-hover:text-emerald-800">
                      <span>Buka Portal Wali</span>
                      <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </div>
                </button>

                {/* Card 2: Ustadz & Admin */}
                <button
                  type="button"
                  onClick={() => setViewStep('staff')}
                  className="group text-left rounded-2xl border border-slate-200 hover:border-slate-400 bg-white hover:bg-slate-50/80 p-5 sm:p-6 flex flex-col justify-between gap-5 shadow-xs transition-all active:scale-[0.99] cursor-pointer focus:outline-none focus:ring-2 focus:ring-slate-500/20"
                >
                  <div className="space-y-3.5">
                    <div className="w-12 h-12 rounded-2xl bg-slate-900 text-white flex items-center justify-center shadow-xs">
                      <ShieldCheck className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-slate-900 tracking-tight">
                        Ustadz &amp; Admin
                      </h3>
                      <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                        Isi absensi kegiatan harian, kelola jadwal, dan pantau laporan kedisiplinan.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3 pt-3 border-t border-slate-100">
                    <p className="text-xs font-medium text-slate-500">
                      Masuk dengan email &amp; kata sandi
                    </p>
                    <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 group-hover:text-slate-950">
                      <span>Masuk Akun Staf</span>
                      <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </div>
                </button>
              </div>

              <p className="text-xs text-slate-400 text-center lg:text-left">
                Ponpes &amp; Madrasah Diniyyah Fathul Huda · Damai Makmur, Rimbo Ulu
              </p>
            </div>
          ) : (
            <div>
              {/* Back to Role Chooser */}
              <button
                type="button"
                onClick={handleBackToChooser}
                className="mb-5 min-h-[40px] px-3 -ml-3 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Kembali ke Pilihan Peran
              </button>

              <div className="mb-6 flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                    Masuk Ustadz &amp; Admin
                  </h2>
                  <p className="text-sm text-slate-500 mt-1">
                    Gunakan email dan kata sandi akun asatidz atau pengurus pesantren.
                  </p>
                </div>
                <div className="hidden lg:block shrink-0 pt-1">
                  <NetworkStatusBadge
                    isOnline={isBrowserOnline}
                    pendingCount={0}
                    variant="compact"
                  />
                </div>
              </div>

              {/* Status Banner (Hanya tampil pada Mode Simulasi Lokal) */}
              {!online && (
                <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 flex items-start gap-3">
                  <HardDrive className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-900 leading-relaxed">
                    <div className="font-semibold">
                      Mode Simulasi Lokal (Belum terhubung Firebase)
                    </div>
                    <div className="text-amber-800/90 mt-0.5">
                      Data tersimpan di browser perangkat ini. Isi{' '}
                      <code className="font-mono text-[11px]">src/config.js</code>{' '}
                      untuk beralih otomatis ke Mode Online.
                    </div>
                  </div>
                </div>
              )}

              {/* Error Alert */}
              {errorMessage && (
                <div
                  role="alert"
                  className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-3 text-sm text-rose-800"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span className="leading-snug">{errorMessage}</span>
                </div>
              )}

              {/* Email & Password Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-email"
                    className="block text-sm font-medium text-slate-700 mb-1.5"
                  >
                    Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="nama@pesantren.id"
                      className="w-full min-h-[46px] pl-10 pr-4 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-sm font-medium text-slate-700 mb-1.5"
                  >
                    Kata Sandi
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan kata sandi"
                      className="w-full min-h-[46px] pl-10 pr-12 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword
                          ? 'Sembunyikan kata sandi'
                          : 'Lihat kata sandi'
                      }
                      className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg transition-colors cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] text-white font-semibold text-sm transition-all disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {loading ? 'Memverifikasi...' : 'Masuk'}
                </button>
              </form>

              {/* Instant Demo Login Buttons (ONLY in Mode Lokal) */}
              {!online && (
                <div className="mt-7 pt-6 border-t border-slate-200">
                  <div className="text-xs font-medium text-slate-500 mb-3">
                    Akses Cepat Pengujian (Mode Lokal)
                  </div>
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => handleQuickLogin('admin')}
                      className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border border-emerald-700/25 bg-emerald-50/70 hover:bg-emerald-100/70 text-emerald-900 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                      Masuk sebagai Admin · M. Dahlan Firdaus
                    </button>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <select
                        aria-label="Pilih Guru Mode Lokal"
                        value={selectedTeacherUid}
                        onChange={(e) => setSelectedTeacherUid(e.target.value)}
                        className="flex-1 min-h-[46px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      >
                        {LOCAL_TEACHERS.map((t, idx) => (
                          <option key={t.uid} value={t.uid}>
                            {t.nama} (Kelompok {idx + 1}
                            {t.role === 'admin' ? ' · Admin' : ''})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const chosen = LOCAL_TEACHERS.find(
                            (t) => t.uid === selectedTeacherUid
                          );
                          handleQuickLogin(
                            chosen?.role || 'guru',
                            selectedTeacherUid
                          );
                        }}
                        className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                        Masuk sebagai Guru
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-3 leading-relaxed">
                    Akun simulasi manual:{' '}
                    <span className="font-mono">dahlanefde@gmail.com</span> (Admin
                    &amp; Pengajar) atau{' '}
                    <span className="font-mono">farkhan@pesantren.id</span> (sandi
                    bebas min. 4 karakter).
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
