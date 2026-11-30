import React, { useMemo, useState } from 'react';
import { Download, Search, ArrowUpDown, ArrowUp, ArrowDown, Filter, X, Columns3 } from 'lucide-react';
import type { ParsedTable } from '../types';
import { parseSmartNumber } from '../lib/csvEngine';

interface DataExplorerProps {
  tables: ParsedTable[];
}

type FilterOp = 'contains' | 'equals' | 'gt' | 'lt' | 'empty' | 'not_empty';

export const DataExplorer: React.FC<DataExplorerProps> = ({ tables }) => {
  const [selectedTableIdx, setSelectedTableIdx] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [columnSearch, setColumnSearch] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [filterCol, setFilterCol] = useState<number>(-1);
  const [filterOp, setFilterOp] = useState<FilterOp>('contains');
  const [filterVal, setFilterVal] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);

  const table = tables[selectedTableIdx] || tables[0];

  const visibleColumns = useMemo(() => {
    if (!table) return [];
    const q = columnSearch.trim().toLowerCase();
    return table.headers
      .map((header, index) => ({ header, index }))
      .filter(({ header }) => !q || header.toLowerCase().includes(q));
  }, [table, columnSearch]);

  const handleSelectTable = (idx: number) => {
    setSelectedTableIdx(idx);
    setSortCol(null);
    setFilterCol(-1);
    setFilterVal('');
    setSearchQuery('');
    setPage(0);
  };

  const toggleSort = (colIdx: number) => {
    if (sortCol === colIdx) {
      if (sortDir === 'asc') setSortDir('desc');
      else setSortCol(null);
    } else {
      setSortCol(colIdx);
      setSortDir('asc');
    }
    setPage(0);
  };

  const processedRows = useMemo(() => {
    if (!table) return [];
    let rows = table.rows;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      rows = rows.filter((row) =>
        row.some((cell) => cell.toLowerCase().includes(q)),
      );
    }

    if (filterCol >= 0 && filterCol < table.headers.length) {
      rows = rows.filter((row) => {
        const raw = (row[filterCol] ?? '').trim();
        if (filterOp === 'empty') return raw === '';
        if (filterOp === 'not_empty') return raw !== '';
        if (!filterVal.trim()) return true;
        if (filterOp === 'contains') {
          return raw.toLowerCase().includes(filterVal.toLowerCase());
        }
        if (filterOp === 'equals') {
          return raw.toLowerCase() === filterVal.trim().toLowerCase();
        }
        const numCell = parseSmartNumber(raw);
        const numTarget = parseSmartNumber(filterVal);
        if (numCell === null || numTarget === null) return false;
        return filterOp === 'gt' ? numCell > numTarget : numCell < numTarget;
      });
    }

    if (sortCol !== null) {
      const colType = table.columns[sortCol]?.inferredType;
      const mult = sortDir === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        const va = (a[sortCol] ?? '').trim();
        const vb = (b[sortCol] ?? '').trim();
        if (!va && !vb) return 0;
        if (!va) return 1;
        if (!vb) return -1;

        if (colType === 'numeric') {
          const na = parseSmartNumber(va);
          const nb = parseSmartNumber(vb);
          if (na !== null && nb !== null) return (na - nb) * mult;
        }
        return va.localeCompare(vb, undefined, { numeric: true }) * mult;
      });
    }

    return rows;
  }, [table, searchQuery, filterCol, filterOp, filterVal, sortCol, sortDir]);

  if (!table) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
        Upload a CSV file or select a sample dataset to inspect raw rows.
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(processedRows.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = processedRows.slice(
    safePage * pageSize,
    safePage * pageSize + pageSize,
  );

  const exportFilteredCsv = () => {
    const escapeCell = (val: string) =>
      /[",\n\r]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
    const colsToExport =
      visibleColumns.length > 0
        ? visibleColumns
        : table.headers.map((header, index) => ({ header, index }));
    const csv = [
      colsToExport.map((c) => escapeCell(c.header)).join(','),
      ...processedRows.map((r) =>
        colsToExport.map((c) => escapeCell(r[c.index] ?? '')).join(','),
      ),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${table.tableName}_filtered.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            {tables.length > 1 && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {tables.map((t, idx) => (
                  <button
                    key={t.fileName}
                    onClick={() => handleSelectTable(idx)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      idx === selectedTableIdx
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.tableName}
                  </button>
                ))}
              </div>
            )}
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              {processedRows.length.toLocaleString()} of {table.rowCount.toLocaleString()} rows
              <span className="mx-1.5" aria-hidden="true">·</span>
              {columnSearch.trim()
                ? `${visibleColumns.length} of ${table.columnCount} columns`
                : `${table.columnCount} columns`}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Columns3 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={columnSearch}
                onChange={(e) => setColumnSearch(e.target.value)}
                placeholder="Find column by name..."
                aria-label="Find column by name"
                className="pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20 outline-none w-48 sm:w-52 transition-colors"
              />
              {columnSearch && (
                <button
                  type="button"
                  onClick={() => setColumnSearch('')}
                  aria-label="Clear column search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search across all cells..."
                aria-label="Search across all cells"
                className="pl-8 pr-7 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20 outline-none w-48 sm:w-52 transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setPage(0);
                  }}
                  aria-label="Clear cell search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              onClick={exportFilteredCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {/* Column Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
            <Filter className="w-3.5 h-3.5" />
            Column filter:
          </span>
          <select
            value={filterCol}
            onChange={(e) => {
              setFilterCol(Number(e.target.value));
              setPage(0);
            }}
            className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 outline-none focus:border-blue-600"
          >
            <option value={-1}>All columns</option>
            {table.headers.map((h, i) => (
              <option key={h} value={i}>
                {h}
              </option>
            ))}
          </select>

          {filterCol >= 0 && (
            <>
              <select
                value={filterOp}
                onChange={(e) => {
                  setFilterOp(e.target.value as FilterOp);
                  setPage(0);
                }}
                className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 outline-none focus:border-blue-600"
              >
                <option value="contains">contains</option>
                <option value="equals">equals</option>
                <option value="gt">greater than (&gt;)</option>
                <option value="lt">less than (&lt;)</option>
                <option value="empty">is empty</option>
                <option value="not_empty">is not empty</option>
              </select>

              {filterOp !== 'empty' && filterOp !== 'not_empty' && (
                <input
                  type="text"
                  value={filterVal}
                  onChange={(e) => {
                    setFilterVal(e.target.value);
                    setPage(0);
                  }}
                  placeholder="Value..."
                  className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 outline-none focus:border-blue-600 w-40"
                />
              )}

              <button
                onClick={() => {
                  setFilterCol(-1);
                  setFilterVal('');
                  setPage(0);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Clear
              </button>
            </>
          )}
        </div>
      </div>

      {/* Spreadsheet Grid */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto max-h-[64vh]">
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200">
              <tr>
                <th className="px-3 py-2.5 text-left font-mono text-[11px] font-medium text-slate-400 w-12 border-r border-slate-200/70">
                  #
                </th>
                {visibleColumns.map(({ header: h, index: i }) => {
                  const colProf = table.columns[i];
                  const isNumeric = colProf?.inferredType === 'numeric';
                  const isSorted = sortCol === i;
                  return (
                    <th
                      key={`${h}-${i}`}
                      onClick={() => toggleSort(i)}
                      className={`px-3.5 py-2.5 font-semibold text-slate-800 whitespace-nowrap cursor-pointer select-none hover:bg-slate-200/60 transition-colors border-r border-slate-200/50 last:border-r-0 ${
                        isNumeric ? 'text-right' : 'text-left'
                      }`}
                    >
                      <div className={`inline-flex items-center gap-1.5 ${isNumeric ? 'flex-row-reverse' : ''}`}>
                        <span>{h}</span>
                        <span className="text-[10px] font-mono font-normal text-slate-400">
                          {colProf?.inferredType.slice(0, 3)}
                        </span>
                        {isSorted ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="w-3 h-3 text-blue-600" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-blue-600" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 text-slate-300" />
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleColumns.length === 0 ? (
                <tr>
                  <td colSpan={1} className="px-4 py-10 text-center text-slate-500 text-xs">
                    <div className="space-y-2">
                      <p>
                        No columns match <span className="font-mono text-slate-700">"{columnSearch}"</span> in {table.tableName}.
                      </p>
                      <button
                        type="button"
                        onClick={() => setColumnSearch('')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Clear column filter
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                <>
                  {pageRows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-slate-50 transition-colors">
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400 tabular-nums border-r border-slate-100">
                        {safePage * pageSize + ri + 1}
                      </td>
                      {visibleColumns.map(({ index: ci }) => {
                        const cell = row[ci] ?? '';
                        const isNumeric = table.columns[ci]?.inferredType === 'numeric';
                        const isEmpty = !cell || /^(null|nan|na|n\/a|none)$/i.test(cell.trim());
                        return (
                          <td
                            key={ci}
                            className={`px-3.5 py-2 whitespace-nowrap max-w-[260px] truncate border-r border-slate-100/70 last:border-r-0 ${
                              isNumeric
                                ? 'text-right font-mono tabular-nums text-slate-800'
                                : 'text-left text-slate-700'
                            }`}
                            title={cell}
                          >
                            {isEmpty ? (
                              <span className="text-slate-300 font-mono">—</span>
                            ) : (
                              cell
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {pageRows.length === 0 && (
                    <tr>
                      <td
                        colSpan={visibleColumns.length + 1}
                        className="px-4 py-10 text-center text-slate-500 text-xs"
                      >
                        No rows match your current search or column filter.
                      </td>
                    </tr>
                  )}
                </>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <span>Rows per page:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
              className="px-2 py-1 rounded border border-slate-200 bg-white font-mono text-xs"
            >
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={250}>250</option>
            </select>
          </div>

          <div className="flex items-center gap-2 font-mono tabular-nums">
            <button
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed font-sans"
            >
              Previous
            </button>
            <span>
              Page {safePage + 1} / {totalPages}
            </span>
            <button
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed font-sans"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
