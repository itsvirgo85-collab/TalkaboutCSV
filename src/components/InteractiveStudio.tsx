import React, { useEffect, useMemo, useState } from 'react';
import { Download, Sparkles } from 'lucide-react';
import type { WorkspaceProfile } from '../types';
import {
  aggregateTable,
  formatNumericValue,
  parseSmartNumber,
  type AggOp,
} from '../lib/csvEngine';
import {
  LocalSvgBarChart,
  LocalSvgDonutChart,
  LocalSvgLineChart,
  LocalSvgScatterChart,
} from './InteractiveCharts';

interface InteractiveStudioProps {
  profile: WorkspaceProfile;
  onAskQuestion: (question: string) => void;
}

type LocalChartType = 'bar' | 'barh' | 'line' | 'area' | 'donut' | 'scatter';

export const InteractiveStudio: React.FC<InteractiveStudioProps> = ({
  profile,
  onAskQuestion,
}) => {
  const [tableIdx, setTableIdx] = useState(0);
  const table = profile.tables[tableIdx] || profile.tables[0];

  const [chartType, setChartType] = useState<LocalChartType>('bar');
  const [xCol, setXCol] = useState('');
  const [yCol, setYCol] = useState('');
  const [agg, setAgg] = useState<AggOp>('sum');
  const [dateBucket, setDateBucket] = useState<'none' | 'month' | 'year' | 'day'>('month');
  const [sortBy, setSortBy] = useState<'value_desc' | 'value_asc' | 'label_asc'>('value_desc');
  const [topN, setTopN] = useState(15);

  useEffect(() => {
    if (!table) return;
    const dateCol = table.columns.find((c) => c.inferredType === 'datetime');
    const catCol = table.columns.find(
      (c) => c.inferredType === 'categorical' && !c.isUniqueId,
    );
    const numCols = table.columns.filter((c) => c.inferredType === 'numeric');

    const defaultX = catCol?.name || dateCol?.name || table.headers[0] || '';
    const defaultY = numCols[0]?.name || '';
    setXCol(defaultX);
    setYCol(defaultY);
    if (!defaultY) setAgg('count');
    else setAgg('sum');
    if (defaultX === dateCol?.name) {
      setChartType('line');
      setSortBy('label_asc');
      setDateBucket('month');
    } else {
      setChartType('bar');
      setSortBy('value_desc');
      setDateBucket('none');
    }
  }, [table]);

  const xProfile = table?.columns.find((c) => c.name === xCol);
  const numericCols = useMemo(
    () => table?.columns.filter((c) => c.inferredType === 'numeric') || [],
    [table],
  );

  const aggregated = useMemo(() => {
    if (!table || !xCol || chartType === 'scatter') return [];
    return aggregateTable(table, xCol, yCol || null, yCol ? agg : 'count', {
      dateBucket: xProfile?.inferredType === 'datetime' ? dateBucket : 'none',
      sortBy,
      topN,
    });
  }, [table, xCol, yCol, agg, dateBucket, sortBy, topN, chartType, xProfile]);

  const scatterPoints = useMemo(() => {
    if (!table || chartType !== 'scatter') return [];
    const xi = table.headers.indexOf(xCol);
    const yi = table.headers.indexOf(yCol);
    if (xi === -1 || yi === -1) return [];
    const pts: Array<{ x: number; y: number }> = [];
    for (const row of table.rows) {
      const xv = parseSmartNumber(row[xi] ?? '');
      const yv = parseSmartNumber(row[yi] ?? '');
      if (xv !== null && yv !== null) pts.push({ x: xv, y: yv });
    }
    return pts;
  }, [table, chartType, xCol, yCol]);

  if (!table) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
        Upload a CSV file to build interactive local charts and pivot breakdowns.
      </div>
    );
  }

  const exportPivotCsv = () => {
    const metricHeader = yCol ? `${agg}_${yCol}` : 'row_count';
    const lines = [
      `${xCol},${metricHeader},record_count`,
      ...aggregated.map((r) => `"${r.label.replace(/"/g, '""')}",${r.value},${r.count}`),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${table.tableName}_pivot_${xCol}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const metricLabel = yCol ? `${agg.toUpperCase()}(${yCol})` : 'Row Count';

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            {profile.tables.length > 1 && (
              <select
                value={tableIdx}
                onChange={(e) => setTableIdx(Number(e.target.value))}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600"
              >
                {profile.tables.map((t, idx) => (
                  <option key={t.fileName} value={idx}>
                    Table: {t.tableName}
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['bar', 'Bar'],
                  ['barh', 'Horizontal'],
                  ['line', 'Line'],
                  ['area', 'Area'],
                  ['donut', 'Donut'],
                  ['scatter', 'Scatter'],
                ] as Array<[LocalChartType, string]>
              ).map(([typeKey, label]) => (
                <button
                  key={typeKey}
                  onClick={() => setChartType(typeKey)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    chartType === typeKey
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {chartType !== 'scatter' && (
              <button
                onClick={exportPivotCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Export Pivot CSV
              </button>
            )}
            <button
              onClick={() =>
                onAskQuestion(
                  chartType === 'scatter'
                    ? `Analyze the relationship and outliers between ${xCol} and ${yCol} in ${table.tableName}.`
                    : `Deep-dive into ${yCol ? `${agg} of ${yCol}` : 'record count'} grouped by ${xCol} in ${table.tableName}. Explain what drives the top and bottom segments.`,
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Ask AI to Deep-Dive
            </button>
          </div>
        </div>

        {/* Axis & Aggregation Selectors */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 border-t border-slate-100 text-xs">
          <div>
            <label className="block text-slate-500 font-medium mb-1">
              {chartType === 'scatter' ? 'X Numeric Axis' : 'Group By (X)'}
            </label>
            <select
              value={xCol}
              onChange={(e) => setXCol(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600"
            >
              {(chartType === 'scatter' ? numericCols : table.columns).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-slate-500 font-medium mb-1">
              {chartType === 'scatter' ? 'Y Numeric Axis' : 'Measure (Y)'}
            </label>
            <select
              value={yCol}
              onChange={(e) => setYCol(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600"
            >
              {chartType !== 'scatter' && <option value="">Row Count only</option>}
              {numericCols.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {chartType !== 'scatter' && (
            <>
              <div>
                <label className="block text-slate-500 font-medium mb-1">Aggregation</label>
                <select
                  value={agg}
                  disabled={!yCol}
                  onChange={(e) => setAgg(e.target.value as AggOp)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600 disabled:opacity-50"
                >
                  <option value="sum">Sum</option>
                  <option value="mean">Average</option>
                  <option value="median">Median</option>
                  <option value="count">Count</option>
                  <option value="min">Min</option>
                  <option value="max">Max</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-500 font-medium mb-1">Date Bucket</label>
                <select
                  value={dateBucket}
                  disabled={xProfile?.inferredType !== 'datetime'}
                  onChange={(e) => setDateBucket(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600 disabled:opacity-50"
                >
                  <option value="none">Exact Value</option>
                  <option value="day">Day</option>
                  <option value="month">Month</option>
                  <option value="year">Year</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-500 font-medium mb-1">Sort Order</label>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600"
                >
                  <option value="value_desc">Highest First</option>
                  <option value="value_asc">Lowest First</option>
                  <option value="label_asc">Label (A → Z)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-500 font-medium mb-1">Show Top N</label>
                <select
                  value={topN}
                  onChange={(e) => setTopN(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-800 outline-none focus:border-blue-600 font-mono"
                >
                  <option value={10}>Top 10</option>
                  <option value={15}>Top 15</option>
                  <option value={25}>Top 25</option>
                  <option value={50}>Top 50</option>
                  <option value={0}>All</option>
                </select>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Interactive Chart + Pivot Table Split */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
        <div className="xl:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {chartType === 'scatter'
                  ? `${yCol || 'Select Y'} vs ${xCol}`
                  : `${metricLabel} by ${xCol}`}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Instant client-side computation on {table.rowCount.toLocaleString()} rows
              </p>
            </div>
          </div>

          {chartType === 'bar' && (
            <LocalSvgBarChart data={aggregated} valueLabel={metricLabel} />
          )}
          {chartType === 'barh' && (
            <LocalSvgBarChart data={aggregated} horizontal valueLabel={metricLabel} />
          )}
          {chartType === 'line' && (
            <LocalSvgLineChart data={aggregated} valueLabel={metricLabel} />
          )}
          {chartType === 'area' && (
            <LocalSvgLineChart data={aggregated} area valueLabel={metricLabel} />
          )}
          {chartType === 'donut' && <LocalSvgDonutChart data={aggregated} />}
          {chartType === 'scatter' && (
            <LocalSvgScatterChart
              points={scatterPoints}
              xLabel={xCol}
              yLabel={yCol}
            />
          )}
        </div>

        {chartType !== 'scatter' && (
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">
                Pivot Summary
              </span>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                {aggregated.length} groups
              </span>
            </div>
            <div className="max-h-[400px] overflow-y-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3.5 py-2 text-left font-semibold">{xCol}</th>
                    <th className="px-3.5 py-2 text-right font-semibold">{metricLabel}</th>
                    <th className="px-3.5 py-2 text-right font-semibold">Rows</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {aggregated.map((row) => (
                    <tr key={row.label} className="hover:bg-slate-50">
                      <td className="px-3.5 py-2 text-slate-800 font-medium truncate max-w-[140px]" title={row.label}>
                        {row.label}
                      </td>
                      <td className="px-3.5 py-2 text-right font-mono tabular-nums text-slate-900">
                        {formatNumericValue(row.value)}
                      </td>
                      <td className="px-3.5 py-2 text-right font-mono tabular-nums text-slate-500">
                        {row.count.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                  {aggregated.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-slate-400">
                        No grouped rows.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
