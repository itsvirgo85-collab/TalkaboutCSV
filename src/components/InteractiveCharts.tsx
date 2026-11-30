import React, { useState } from 'react';
import { formatNumericValue } from '../lib/csvEngine';

const PALETTE = [
  '#2563EB',
  '#0D9488',
  '#D97706',
  '#7C3AED',
  '#DC2626',
  '#059669',
  '#EA580C',
  '#4F46E5',
  '#0284C7',
  '#64748B',
];

export interface ChartDatum {
  label: string;
  value: number;
  count?: number;
}

export const LocalSvgBarChart: React.FC<{
  data: ChartDatum[];
  horizontal?: boolean;
  valueLabel?: string;
}> = ({ data, horizontal = false, valueLabel = 'Value' }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  if (data.length === 0) {
    return (
      <div className="h-72 flex items-center justify-center text-sm text-slate-500">
        No numeric data available for this selection.
      </div>
    );
  }

  const maxVal = Math.max(...data.map((d) => Math.abs(d.value)), 1e-9);
  const minVal = Math.min(...data.map((d) => d.value), 0);
  const range = Math.max(maxVal - Math.min(minVal, 0), 1e-9);

  if (horizontal) {
    const rowH = 32;
    const height = Math.max(240, data.length * rowH + 40);
    const width = 720;
    const labelW = 150;
    const rightPad = 76;
    const plotW = width - labelW - rightPad;

    return (
      <div className="relative w-full overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto min-w-[480px]">
          {data.map((d, i) => {
            const y = 16 + i * rowH;
            const barW = Math.max(2, (Math.abs(d.value) / maxVal) * plotW);
            const isHovered = hoveredIdx === i;
            return (
              <g
                key={`${d.label}-${i}`}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={0}
                  y={y}
                  width={width}
                  height={rowH - 4}
                  rx={4}
                  fill={isHovered ? '#F8FAFC' : 'transparent'}
                />
                <text
                  x={labelW - 10}
                  y={y + (rowH - 4) / 2 + 4}
                  textAnchor="end"
                  className="fill-slate-700 text-[11px] font-medium"
                >
                  {d.label.length > 20 ? `${d.label.slice(0, 19)}…` : d.label}
                </text>
                <rect
                  x={labelW}
                  y={y + 4}
                  width={barW}
                  height={rowH - 12}
                  rx={4}
                  fill={d.value < 0 ? '#DC2626' : PALETTE[0]}
                  opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
                />
                <text
                  x={labelW + barW + 8}
                  y={y + (rowH - 4) / 2 + 4}
                  className="fill-slate-700 text-[11px] font-mono tabular-nums font-medium"
                >
                  {formatNumericValue(d.value)}
                </text>
              </g>
            );
          })}
        </svg>
        {hoveredIdx !== null && data[hoveredIdx] && (
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums flex items-center gap-3">
            <span className="font-semibold text-slate-900">{data[hoveredIdx].label}</span>
            <span aria-hidden="true">·</span>
            <span>
              {valueLabel}: {formatNumericValue(data[hoveredIdx].value)}
            </span>
            {typeof data[hoveredIdx].count === 'number' && (
              <>
                <span aria-hidden="true">·</span>
                <span>{data[hoveredIdx].count.toLocaleString()} rows</span>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  const width = 760;
  const height = 320;
  const padL = 64;
  const padR = 24;
  const padT = 20;
  const padB = 64;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const zeroY = padT + (maxVal / range) * plotH;
  const step = plotW / data.length;
  const barW = Math.max(8, Math.min(48, step * 0.64));

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = maxVal - t * range;
          const y = padT + t * plotH;
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeWidth={1} />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {formatNumericValue(val)}
              </text>
            </g>
          );
        })}

        {data.map((d, i) => {
          const x = padL + i * step + (step - barW) / 2;
          const barH = Math.max(2, (Math.abs(d.value) / range) * plotH);
          const y = d.value >= 0 ? zeroY - barH : zeroY;
          const isHovered = hoveredIdx === i;
          return (
            <g
              key={`${d.label}-${i}`}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={3}
                fill={d.value < 0 ? '#DC2626' : PALETTE[0]}
                opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
              />
              {data.length <= 16 && (
                <text
                  x={x + barW / 2}
                  y={padT + plotH + 16}
                  textAnchor={data.length > 8 ? 'end' : 'middle'}
                  transform={
                    data.length > 8
                      ? `rotate(-32 ${x + barW / 2} ${padT + plotH + 16})`
                      : undefined
                  }
                  className="fill-slate-600 text-[10px]"
                >
                  {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hoveredIdx !== null && data[hoveredIdx] && (
        <div className="mt-2 px-3 py-1.5 rounded-md bg-slate-100 border border-slate-200 text-xs text-slate-700 font-mono tabular-nums inline-flex items-center gap-3">
          <span className="font-semibold text-slate-900 font-sans">{data[hoveredIdx].label}</span>
          <span>{valueLabel}: {formatNumericValue(data[hoveredIdx].value)}</span>
          {typeof data[hoveredIdx].count === 'number' && (
            <span>({data[hoveredIdx].count.toLocaleString()} records)</span>
          )}
        </div>
      )}
    </div>
  );
};

export const LocalSvgLineChart: React.FC<{
  data: ChartDatum[];
  area?: boolean;
  valueLabel?: string;
}> = ({ data, area = false, valueLabel = 'Value' }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  if (data.length < 2) {
    return (
      <div className="h-72 flex items-center justify-center text-sm text-slate-500">
        Need at least 2 distinct points to plot a trend line.
      </div>
    );
  }

  const width = 760;
  const height = 320;
  const padL = 64;
  const padR = 24;
  const padT = 20;
  const padB = 56;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const vals = data.map((d) => d.value);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = Math.max(maxVal - minVal, 1e-9);

  const pts = data.map((d, i) => ({
    x: padL + (i / (data.length - 1)) * plotW,
    y: padT + ((maxVal - d.value) / span) * plotH,
    d,
  }));

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const areaD = `${pathD} L ${pts[pts.length - 1].x} ${padT + plotH} L ${pts[0].x} ${padT + plotH} Z`;

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = maxVal - t * span;
          const y = padT + t * plotH;
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeWidth={1} />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {formatNumericValue(val)}
              </text>
            </g>
          );
        })}

        {area && <path d={areaD} fill="#2563EB" opacity={0.12} />}
        <path d={pathD} fill="none" stroke="#2563EB" strokeWidth={2.5} strokeLinejoin="round" />

        {pts.map((p, i) => {
          const showLabel =
            data.length <= 12 ||
            i === 0 ||
            i === data.length - 1 ||
            i % Math.ceil(data.length / 8) === 0;
          const isHovered = hoveredIdx === i;
          return (
            <g
              key={`${p.d.label}-${i}`}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <circle
                cx={p.x}
                cy={p.y}
                r={isHovered ? 6 : data.length > 35 ? 2.5 : 4}
                fill={isHovered ? '#1D4ED8' : '#2563EB'}
                stroke="#FFFFFF"
                strokeWidth={1.5}
              />
              {showLabel && (
                <text
                  x={p.x}
                  y={padT + plotH + 18}
                  textAnchor="middle"
                  className="fill-slate-600 text-[10px]"
                >
                  {p.d.label.length > 12 ? `${p.d.label.slice(0, 11)}…` : p.d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hoveredIdx !== null && data[hoveredIdx] && (
        <div className="mt-2 px-3 py-1.5 rounded-md bg-slate-100 border border-slate-200 text-xs text-slate-700 font-mono tabular-nums inline-flex items-center gap-3">
          <span className="font-semibold text-slate-900 font-sans">{data[hoveredIdx].label}</span>
          <span>{valueLabel}: {formatNumericValue(data[hoveredIdx].value)}</span>
        </div>
      )}
    </div>
  );
};

export const LocalSvgScatterChart: React.FC<{
  points: Array<{ x: number; y: number; label?: string }>;
  xLabel: string;
  yLabel: string;
}> = ({ points, xLabel, yLabel }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  if (points.length === 0) {
    return (
      <div className="h-72 flex items-center justify-center text-sm text-slate-500">
        Select two numeric columns to render a scatter plot.
      </div>
    );
  }

  const width = 760;
  const height = 320;
  const padL = 64;
  const padR = 24;
  const padT = 20;
  const padB = 48;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);

  return (
    <div className="relative w-full">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const yVal = maxY - t * spanY;
          const y = padT + t * plotH;
          const xVal = minX + t * spanX;
          const x = padL + t * plotW;
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeWidth={1} />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {formatNumericValue(yVal)}
              </text>
              <text
                x={x}
                y={padT + plotH + 18}
                textAnchor="middle"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {formatNumericValue(xVal)}
              </text>
            </g>
          );
        })}

        <text
          x={padL + plotW / 2}
          y={height - 6}
          textAnchor="middle"
          className="fill-slate-600 text-[11px] font-medium"
        >
          {xLabel}
        </text>

        {points.slice(0, 600).map((p, i) => {
          const cx = padL + ((p.x - minX) / spanX) * plotW;
          const cy = padT + ((maxY - p.y) / spanY) * plotH;
          const isHovered = hoveredIdx === i;
          return (
            <circle
              key={i}
              cx={cx}
              cy={cy}
              r={isHovered ? 6 : 4}
              fill="#2563EB"
              fillOpacity={isHovered ? 1 : 0.65}
              stroke="#FFFFFF"
              strokeWidth={1}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            />
          );
        })}
      </svg>
      {hoveredIdx !== null && points[hoveredIdx] && (
        <div className="mt-2 px-3 py-1.5 rounded-md bg-slate-100 border border-slate-200 text-xs text-slate-700 font-mono tabular-nums inline-flex items-center gap-3">
          <span>{xLabel}: {formatNumericValue(points[hoveredIdx].x)}</span>
          <span aria-hidden="true">·</span>
          <span>{yLabel}: {formatNumericValue(points[hoveredIdx].y)}</span>
        </div>
      )}
    </div>
  );
};

export const LocalSvgDonutChart: React.FC<{
  data: ChartDatum[];
}> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const positive = data.filter((d) => d.value > 0).slice(0, 9);
  const total = positive.reduce((s, d) => s + d.value, 0);

  if (positive.length === 0 || total <= 0) {
    return (
      <div className="h-72 flex items-center justify-center text-sm text-slate-500">
        No positive numeric values to display as share breakdown.
      </div>
    );
  }

  const size = 260;
  const cx = size / 2;
  const cy = size / 2;
  const r = 92;
  const innerR = 54;
  let currentAngle = -Math.PI / 2;

  const slices = positive.map((d, idx) => {
    const angle = (d.value / total) * Math.PI * 2;
    const startAngle = currentAngle;
    const endAngle = currentAngle + angle;
    currentAngle = endAngle;

    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const ix1 = cx + innerR * Math.cos(endAngle);
    const iy1 = cy + innerR * Math.sin(endAngle);
    const ix2 = cx + innerR * Math.cos(startAngle);
    const iy2 = cy + innerR * Math.sin(startAngle);
    const largeArc = angle > Math.PI ? 1 : 0;

    const path =
      positive.length === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
        : [
            `M ${x1} ${y1}`,
            `A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}`,
            `L ${ix1} ${iy1}`,
            `A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2}`,
            'Z',
          ].join(' ');

    return {
      d,
      idx,
      pct: (d.value / total) * 100,
      color: PALETTE[idx % PALETTE.length],
      path,
    };
  });

  return (
    <div className="flex flex-col sm:flex-row items-center gap-6 py-2">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        {slices.map((s) => (
          <path
            key={s.idx}
            d={s.path}
            fill={s.color}
            stroke="#FFFFFF"
            strokeWidth={2}
            opacity={hoveredIdx === null || hoveredIdx === s.idx ? 1 : 0.45}
            onMouseEnter={() => setHoveredIdx(s.idx)}
            onMouseLeave={() => setHoveredIdx(null)}
            className="cursor-pointer transition-opacity"
          />
        ))}
        <text
          x={cx}
          y={cy - 4}
          textAnchor="middle"
          className="fill-slate-500 text-[11px] font-medium"
        >
          {hoveredIdx !== null ? slices[hoveredIdx].d.label.slice(0, 12) : 'Total'}
        </text>
        <text
          x={cx}
          y={cy + 16}
          textAnchor="middle"
          className="fill-slate-900 text-sm font-mono tabular-nums font-semibold"
        >
          {hoveredIdx !== null
            ? `${slices[hoveredIdx].pct.toFixed(1)}%`
            : formatNumericValue(total)}
        </text>
      </svg>

      <div className="flex-1 w-full space-y-2">
        {slices.map((s) => (
          <div
            key={s.idx}
            onMouseEnter={() => setHoveredIdx(s.idx)}
            onMouseLeave={() => setHoveredIdx(null)}
            className={`flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
              hoveredIdx === s.idx ? 'bg-slate-100' : ''
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: s.color }}
              />
              <span className="truncate text-slate-800 font-medium">{s.d.label}</span>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums text-slate-600 shrink-0">
              <span>{formatNumericValue(s.d.value)}</span>
              <span className="text-slate-400 w-12 text-right">{s.pct.toFixed(1)}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
