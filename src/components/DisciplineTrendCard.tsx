import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  getDisciplinePercentageColorClass,
  type DisciplineTrendSummary,
} from '../utils/attendanceUtils';
import { getLocalDateString } from '../utils/dateUtils';

interface DisciplineTrendCardProps {
  trend: DisciplineTrendSummary;
  periodLabel: string;
  referenceToday?: string;
  unitLabel?: string;
  programLabel?: string;
}

function formatDeltaId(delta: number): string {
  if (!Number.isFinite(delta)) return '0,0%';
  const abs = Math.abs(delta).toFixed(1).replace('.', ',');
  if (delta > 0) return `+${abs}%`;
  if (delta < 0) return `-${abs}%`;
  return '0,0%';
}

function formatPctId(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${Number.isInteger(value) ? value : value.toFixed(1).replace('.', ',')}%`;
}

export const DisciplineTrendCard: React.FC<DisciplineTrendCardProps> = ({
  trend,
  periodLabel,
  referenceToday,
  unitLabel = 'sesi',
  programLabel,
}) => {
  const safeUnitLabel = unitLabel.trim() || 'sesi';
  const gradientId = useId();
  const todayRef = referenceToday || getLocalDateString();
  const {
    granularity,
    granularityLabel,
    points,
    direction,
    deltaPercentage,
    comparisonLabel,
    highestPoint,
    lowestPoint,
  } = trend;

  const pointsSig = useMemo(
    () => points.map((p) => `${p.key}:${p.percentage}`).join('|'),
    [points]
  );

  const [activeIndex, setActiveIndex] = useState<number>(() =>
    Math.max(0, points.length - 1)
  );

  // Reset active point to latest whenever student / period changes
  useEffect(() => {
    setActiveIndex(Math.max(0, points.length - 1));
  }, [pointsSig, points.length]);

  const safeIndex =
    points.length > 0 ? Math.min(activeIndex, points.length - 1) : 0;
  const activePoint = points[safeIndex] || null;

  // Chart geometry (responsive SVG viewBox)
  const chartGeom = useMemo(() => {
    const width = 360;
    const height = 148;
    const padLeft = 36;
    const padRight = 14;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    if (points.length === 0) {
      return null;
    }

    const minPct = Math.min(...points.map((p) => p.percentage));
    const yMin = minPct >= 80 ? 70 : minPct >= 55 ? 50 : 0;
    const yMax = 100;
    const yMid = Math.round((yMin + yMax) / 2);

    const getX = (idx: number) => {
      if (points.length === 1) return padLeft + plotW / 2;
      return padLeft + (idx / (points.length - 1)) * plotW;
    };
    const getY = (pct: number) => {
      const clamped = Math.max(yMin, Math.min(yMax, pct));
      const ratio = (clamped - yMin) / (yMax - yMin || 1);
      return padTop + plotH - ratio * plotH;
    };

    const coords = points.map((pt, idx) => ({
      x: getX(idx),
      y: getY(pt.percentage),
      pt,
      idx,
    }));

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    const baselineY = padTop + plotH;
    const areaPath =
      coords.length >= 2
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`
        : '';

    // Determine which X-axis labels to show so they never overlap on mobile
    const maxLabels = 6;
    const visibleTickIndices = new Set<number>();
    if (points.length <= maxLabels) {
      points.forEach((_, i) => visibleTickIndices.add(i));
    } else {
      visibleTickIndices.add(0);
      visibleTickIndices.add(points.length - 1);
      const step = (points.length - 1) / (maxLabels - 1);
      for (let k = 1; k < maxLabels - 1; k++) {
        visibleTickIndices.add(Math.round(k * step));
      }
    }

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      baselineY,
      yTicks: [yMax, yMid, yMin],
      getY,
      coords,
      linePath,
      areaPath,
      visibleTickIndices,
    };
  }, [points]);

  // Empty period (no active scheduled sessions yet)
  if (points.length === 0) {
    return null;
  }

  // Semantic colors driven by trend direction & latest score (no hue-only signaling: paired with explicit icons & text)
  const latestPct = points[points.length - 1]?.percentage ?? 100;
  const strokeColor =
    direction === 'turun'
      ? '#e11d48' // rose-600
      : direction === 'naik'
      ? '#059669' // emerald-600
      : latestPct >= 90
      ? '#059669' // emerald-600
      : latestPct >= 80
      ? '#d97706' // amber-600
      : '#e11d48'; // rose-600

  const statusMeta = (() => {
    if (direction === 'naik' && deltaPercentage !== null) {
      return {
        label: `Meningkat ${formatDeltaId(deltaPercentage)}`,
        className: 'text-emerald-700',
        Icon: TrendingUp,
      };
    }
    if (direction === 'turun' && deltaPercentage !== null) {
      return {
        label: `Menurun ${formatDeltaId(deltaPercentage)}`,
        className: 'text-rose-700',
        Icon: TrendingDown,
      };
    }
    if (direction === 'stabil') {
      const allPerfect =
        highestPoint && lowestPoint && highestPoint.percentage === 100 && lowestPoint.percentage === 100;
      return {
        label: allPerfect ? 'Stabil di 100%' : 'Stabil',
        className: latestPct >= 90 ? 'text-emerald-700' : 'text-slate-600',
        Icon: Minus,
      };
    }
    const isHistoricalSingleDay =
      points.length === 1 &&
      granularity === 'harian' &&
      Boolean(points[0]?.endDate && points[0].endDate < todayRef);
    return {
      label: isHistoricalSingleDay
        ? 'Rentang 1 hari aktif'
        : `Baru 1 ${granularity === 'harian' ? 'hari' : 'pekan'} berjalan`,
      className: 'text-slate-500',
      Icon: Minus,
    };
  })();

  const StatusIcon = statusMeta.Icon;
  const isConsistentAll =
    highestPoint &&
    lowestPoint &&
    points.length >= 2 &&
    highestPoint.percentage === lowestPoint.percentage;

  return (
    <section
      aria-label={`Perkembangan kedisiplinan ${periodLabel}`}
      className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-500">
            Perkembangan Kedisiplinan{programLabel ? ` · ${programLabel}` : ''}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500">
            <span>{granularityLabel}</span>
            {comparisonLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{comparisonLabel}</span>
              </>
            )}
          </div>
        </div>

        <div
          className={`inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${statusMeta.className}`}
        >
          <StatusIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{statusMeta.label}</span>
        </div>
      </div>

      {/* Single-Point Early Period State */}
      {points.length === 1 && activePoint ? (
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-3 space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800">
              {activePoint.fullLabel}
            </span>
            <span
              className={`text-sm font-bold tabular-nums ${getDisciplinePercentageColorClass(
                activePoint.percentage
              )}`}
            >
              {formatPctId(activePoint.percentage)}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Hadir {activePoint.hadirCount}/{activePoint.totalSessions} {safeUnitLabel}
            {activePoint.alpha + activePoint.izin + activePoint.sakit > 0
              ? ` · A:${activePoint.alpha} · I:${activePoint.izin} · S:${activePoint.sakit}`
              : ' · Hadir penuh'}
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-200/70">
            {granularity === 'harian' && activePoint.endDate < todayRef
              ? 'Pilih rentang minimal 2 hari aktif untuk melihat grafik tren naik-turun.'
              : `Grafik tren naik-turun akan muncul otomatis setelah terdapat minimal 2 ${
                  granularity === 'harian' ? 'hari' : 'pekan'
                } aktif pada periode ini.`}
          </p>
        </div>
      ) : (
        chartGeom && (
          <>
            {/* Responsive Lightweight SVG Line Chart with Wide Touch Targets */}
            <div className="w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${chartGeom.width} ${chartGeom.height}`}
                className="w-full h-auto block select-none"
                role="img"
                aria-label={`Grafik perkembangan kedisiplinan ${granularityLabel.toLowerCase()} pada ${periodLabel}`}
              >
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={strokeColor} stopOpacity="0.16" />
                    <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Horizontal Y-Axis Gridlines & Labels */}
                {chartGeom.yTicks.map((tickVal) => {
                  const y = chartGeom.getY(tickVal);
                  return (
                    <g key={tickVal}>
                      <line
                        x1={chartGeom.padLeft}
                        y1={y}
                        x2={chartGeom.width - chartGeom.padRight}
                        y2={y}
                        stroke="#e2e8f0"
                        strokeWidth="1"
                        strokeDasharray={tickVal === 100 ? undefined : '2 3'}
                      />
                      <text
                        x={chartGeom.padLeft - 6}
                        y={y + 3.5}
                        textAnchor="end"
                        fill="#64748b"
                        fontSize="9.5"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {tickVal}%
                      </text>
                    </g>
                  );
                })}

                {/* Soft Area Fill Under Curve */}
                {chartGeom.areaPath && (
                  <path d={chartGeom.areaPath} fill={`url(#${gradientId})`} />
                )}

                {/* Vertical Guide Hairline for Active Point */}
                {chartGeom.coords[safeIndex] && (
                  <line
                    x1={chartGeom.coords[safeIndex].x}
                    y1={chartGeom.padTop}
                    x2={chartGeom.coords[safeIndex].x}
                    y2={chartGeom.baselineY}
                    stroke="#94a3b8"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                )}

                {/* Main Trend Line */}
                <path
                  d={chartGeom.linePath}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                {/* Interactive Data Points + Non-Overlapping Midpoint Touch Columns */}
                {chartGeom.coords.map(({ x, y, pt, idx }) => {
                  const isActive = idx === safeIndex;
                  const prevCoord = idx > 0 ? chartGeom.coords[idx - 1] : null;
                  const nextCoord =
                    idx < chartGeom.coords.length - 1
                      ? chartGeom.coords[idx + 1]
                      : null;
                  const leftEdge = prevCoord
                    ? (prevCoord.x + x) / 2
                    : chartGeom.padLeft - 6;
                  const rightEdge = nextCoord
                    ? (x + nextCoord.x) / 2
                    : chartGeom.width - chartGeom.padRight + 6;
                  const hitX = leftEdge;
                  const hitW = Math.max(1, rightEdge - leftEdge);

                  return (
                    <g
                      key={pt.key}
                      role="button"
                      tabIndex={0}
                      aria-label={`${pt.fullLabel}: ${formatPctId(pt.percentage)}, hadir ${pt.hadirCount} dari ${pt.totalSessions} sesi`}
                      aria-pressed={isActive}
                      onClick={() => setActiveIndex(idx)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveIndex(idx);
                        } else if (e.key === 'ArrowLeft' && idx > 0) {
                          e.preventDefault();
                          setActiveIndex(idx - 1);
                        } else if (
                          e.key === 'ArrowRight' &&
                          idx < points.length - 1
                        ) {
                          e.preventDefault();
                          setActiveIndex(idx + 1);
                        }
                      }}
                      className="cursor-pointer focus:outline-none"
                    >
                      {/* Invisible full-height touch hit column */}
                      <rect
                        x={hitX}
                        y={chartGeom.padTop - 8}
                        width={hitW}
                        height={chartGeom.plotH + chartGeom.padBottom + 6}
                        fill="transparent"
                      />

                      {/* Active outer focus halo */}
                      {isActive && (
                        <circle
                          cx={x}
                          cy={y}
                          r="7.5"
                          fill={strokeColor}
                          fillOpacity="0.16"
                        />
                      )}

                      {/* Point dot */}
                      <circle
                        cx={x}
                        cy={y}
                        r={isActive ? '4.5' : '3'}
                        fill={isActive ? strokeColor : '#ffffff'}
                        stroke={strokeColor}
                        strokeWidth={isActive ? '2' : '2'}
                      />

                      {/* X-Axis Tick Label (thinned automatically for dense ranges) */}
                      {chartGeom.visibleTickIndices.has(idx) && (
                        <text
                          x={x}
                          y={chartGeom.height - 6}
                          textAnchor={
                            idx === 0
                              ? 'start'
                              : idx === points.length - 1
                              ? 'end'
                              : 'middle'
                          }
                          fill={isActive ? '#0f172a' : '#64748b'}
                          fontWeight={isActive ? '700' : '500'}
                          fontSize="9.5"
                        >
                          {pt.shortLabel}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Active Point Inspect Strip (Inline — Never Clips on Mobile) */}
            {activePoint && (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/75 px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-xs font-semibold text-slate-900">
                      {activePoint.fullLabel}
                    </span>
                    <span
                      className={`text-sm font-bold tabular-nums ${getDisciplinePercentageColorClass(
                        activePoint.percentage
                      )}`}
                    >
                      {formatPctId(activePoint.percentage)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    Hadir {activePoint.hadirCount}/{activePoint.totalSessions}{' '}
                    {safeUnitLabel}
                    {activePoint.alpha + activePoint.izin + activePoint.sakit > 0
                      ? ` · A:${activePoint.alpha} · I:${activePoint.izin} · S:${activePoint.sakit}`
                      : ' · Hadir penuh'}
                    {activePoint.isPartial
                      ? ` · pekan berjalan (${activePoint.calendarDays} hari)`
                      : ''}
                  </div>
                </div>

                {/* Compact Prev / Next point steppers for effortless thumb inspection */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                    disabled={safeIndex <= 0}
                    aria-label="Titik sebelumnya"
                    className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveIndex((i) => Math.min(points.length - 1, i + 1))
                    }
                    disabled={safeIndex >= points.length - 1}
                    aria-label="Titik berikutnya"
                    className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Clean Unboxed High / Low Range Footer */}
            {highestPoint && lowestPoint && (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-500 tabular-nums">
                {isConsistentAll ? (
                  <span>
                    Konsisten{' '}
                    <strong className="font-semibold text-slate-700">
                      {formatPctId(highestPoint.percentage)}
                    </strong>{' '}
                    di seluruh {points.length}{' '}
                    {granularity === 'harian' ? 'hari' : 'pekan'} aktif
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      Tertinggi{' '}
                      <strong className="font-semibold text-emerald-700">
                        {formatPctId(highestPoint.percentage)}
                      </strong>{' '}
                      ({highestPoint.shortLabel})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Terendah{' '}
                      <strong className="font-semibold text-slate-700">
                        {formatPctId(lowestPoint.percentage)}
                      </strong>{' '}
                      ({lowestPoint.shortLabel})
                    </span>
                  </div>
                )}
                <span className="text-slate-400">Ketuk titik untuk rincian</span>
              </div>
            )}
          </>
        )
      )}
    </section>
  );
};
