import React, { useState } from 'react';
import { AlertTriangle, Link2, Sparkles } from 'lucide-react';
import type { WorkspaceProfile } from '../types';
import { formatNumericValue } from '../lib/csvEngine';

interface SchemaProfilerProps {
  profile: WorkspaceProfile;
  onAskQuestion: (question: string) => void;
}

export const SchemaProfiler: React.FC<SchemaProfilerProps> = ({
  profile,
  onAskQuestion,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const table = profile.tables[selectedIdx] || profile.tables[0];

  if (!table) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
        Upload one or more CSVs to view automated schema inference, missingness audits, and numeric correlations.
      </div>
    );
  }

  const delimLabel =
    table.delimiter === '\t'
      ? 'Tab (\\t)'
      : table.delimiter === ';'
        ? 'Semicolon (;)'
        : table.delimiter === '|'
          ? 'Pipe (|)'
          : 'Comma (,)';

  return (
    <div className="space-y-6">
      {/* Table Switcher if multi-CSV */}
      {profile.tables.length > 1 && (
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {profile.tables.map((t, idx) => (
              <button
                key={t.fileName}
                onClick={() => setSelectedIdx(idx)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  idx === selectedIdx
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.tableName} ({t.rowCount.toLocaleString()} rows)
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Dataset Health Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">Total Rows</div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {table.rowCount.toLocaleString()}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">Columns</div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {table.columnCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">Completeness</div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {table.completenessPct.toFixed(1)}%
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">Duplicate Rows</div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {table.duplicateRows.toLocaleString()}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">Delimiter</div>
          <div className="mt-1 text-base font-semibold font-mono text-slate-900 truncate">
            {delimLabel}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500 font-medium">File Size</div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {table.sizeBytes >= 1024 * 1024
              ? `${(table.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
              : `${(table.sizeBytes / 1024).toFixed(1)} KB`}
          </div>
        </div>
      </div>

      {/* Relational Join Keys */}
      {profile.joinKeys.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Detected Relational Join Keys
              </h3>
            </div>
            <span className="text-xs text-slate-500">
              Automatically matched across uploaded tables
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {profile.joinKeys.map((jk, idx) => (
              <div
                key={idx}
                className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2 font-mono text-slate-800">
                  <span className="font-semibold">{jk.leftTable}</span>
                  <span className="text-slate-400">.{jk.column}</span>
                  <span className="text-slate-400">↔</span>
                  <span className="font-semibold">{jk.rightTable}</span>
                  <span className="text-slate-400">.{jk.column}</span>
                </div>
                <div className="flex items-center gap-4">
                  <span className="font-mono tabular-nums text-slate-600">
                    {jk.overlapPct}% key overlap
                  </span>
                  <button
                    onClick={() =>
                      onAskQuestion(
                        `Join ${jk.leftTable} and ${jk.rightTable} on ${jk.column} and summarize the top combined performance drivers.`,
                      )
                    }
                    className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Analyze Join
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Column Statistical Profile Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Column Schema & Quality Audit
          </h3>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {table.columns.length} columns profiled
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Column</th>
                <th className="px-4 py-2.5 text-left font-semibold">Type</th>
                <th className="px-4 py-2.5 text-right font-semibold">Missing</th>
                <th className="px-4 py-2.5 text-right font-semibold">Distinct</th>
                <th className="px-4 py-2.5 text-left font-semibold">Summary Statistics</th>
                <th className="px-4 py-2.5 text-left font-semibold">Top Values / Sample</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {table.columns.map((col) => {
                const highMissing = col.missingPct > 0.15;
                const hasOutliers = (col.numericStats?.outlierCount || 0) > 0;
                return (
                  <tr key={col.name} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span>{col.name}</span>
                        {col.isUniqueId && (
                          <span className="text-[11px] font-mono text-blue-600">ID</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {col.inferredType}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className={highMissing ? 'text-amber-700 font-medium inline-flex items-center gap-1' : 'text-slate-600'}>
                        {highMissing && <AlertTriangle className="w-3 h-3" />}
                        {col.missingCount.toLocaleString()} ({(col.missingPct * 100).toFixed(1)}%)
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {col.distinctCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {col.numericStats ? (
                        <div className="space-y-0.5">
                          <div>
                            min {formatNumericValue(col.numericStats.min)} · med{' '}
                            {formatNumericValue(col.numericStats.median)} · max{' '}
                            {formatNumericValue(col.numericStats.max)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            mean {formatNumericValue(col.numericStats.mean)} · std{' '}
                            {formatNumericValue(col.numericStats.std)}
                            {hasOutliers && (
                              <span className="text-amber-700 ml-2">
                                · {col.numericStats.outlierCount} IQR outliers
                              </span>
                            )}
                          </div>
                        </div>
                      ) : col.dateStats ? (
                        <div>
                          {col.dateStats.min} → {col.dateStats.max} ({col.dateStats.spanDays}d)
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600 max-w-xs">
                      {col.topValues && col.topValues.length > 0 ? (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                          {col.topValues.slice(0, 3).map((tv) => (
                            <span key={tv.value} className="truncate max-w-[140px]">
                              <span className="text-slate-800 font-medium">{tv.value}</span>{' '}
                              <span className="font-mono text-slate-400 tabular-nums">
                                ({tv.pct.toFixed(0)}%)
                              </span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pearson Correlation Matrix */}
      {table.numericMatrix && table.numericMatrix.columns.length >= 2 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Pearson Correlation Matrix
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Computed locally across numeric columns. Click any strong off-diagonal cell to ask the AI analyst to investigate.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="text-xs border-collapse font-mono tabular-nums">
              <thead>
                <tr>
                  <th className="p-2 text-left text-slate-500 font-sans font-medium" />
                  {table.numericMatrix.columns.map((c) => (
                    <th
                      key={c}
                      className="p-2 text-center text-slate-700 font-sans font-semibold max-w-[110px] truncate"
                      title={c}
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.numericMatrix.columns.map((rowCol, rIdx) => (
                  <tr key={rowCol}>
                    <td className="p-2 pr-3 text-right text-slate-700 font-sans font-semibold whitespace-nowrap">
                      {rowCol}
                    </td>
                    {table.numericMatrix!.correlations[rIdx].map((val, cIdx) => {
                      const abs = Math.abs(val);
                      const isDiag = rIdx === cIdx;
                      let bg = 'bg-slate-50 text-slate-600';
                      if (isDiag) {
                        bg = 'bg-slate-100 text-slate-400';
                      } else if (val >= 0.5) {
                        bg = 'bg-blue-600 text-white';
                      } else if (val >= 0.25) {
                        bg = 'bg-blue-100 text-blue-900';
                      } else if (val <= -0.5) {
                        bg = 'bg-red-600 text-white';
                      } else if (val <= -0.25) {
                        bg = 'bg-red-100 text-red-900';
                      }
                      return (
                        <td key={cIdx} className="p-1">
                          <button
                            disabled={isDiag}
                            onClick={() => {
                              const colA = table.numericMatrix!.columns[rIdx];
                              const colB = table.numericMatrix!.columns[cIdx];
                              onAskQuestion(
                                `Examine the statistical relationship (r=${val}) between ${colA} and ${colB} in ${table.tableName}, including regression fit, segment differences, and outliers.`,
                              );
                            }}
                            title={
                              isDiag
                                ? rowCol
                                : `Click to investigate ${rowCol} vs ${table.numericMatrix!.columns[cIdx]} (r=${val})`
                            }
                            className={`w-20 h-9 rounded-md flex items-center justify-center transition-opacity ${bg} ${
                              isDiag ? 'cursor-default' : 'cursor-pointer hover:opacity-85'
                            }`}
                          >
                            {val.toFixed(2)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
