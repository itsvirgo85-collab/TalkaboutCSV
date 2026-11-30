import React, { useMemo, useState } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  Check,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Maximize2,
  Search,
  X,
} from 'lucide-react';
import type { AnalysisReport, ReportChart, ReportTable } from '../types';
import { FormattedMarkdown } from './FormattedMarkdown';

interface ReportDashboardProps {
  report: AnalysisReport;
  onSaveReport: (report: AnalysisReport) => void;
  isSaved?: boolean;
}

type ReportSubTab = 'overview' | 'charts' | 'tables' | 'methodology';

export const ReportDashboard: React.FC<ReportDashboardProps> = ({
  report,
  onSaveReport,
  isSaved = false,
}) => {
  const [subTab, setSubTab] = useState<ReportSubTab>('overview');
  const [zoomedChart, setZoomedChart] = useState<ReportChart | null>(null);
  const [tableSearch, setTableSearch] = useState('');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const validCharts = useMemo(
    () => (report.charts || []).filter((c) => c.image),
    [report.charts],
  );

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(report.dataset_name || 'report').replace(/[^a-z0-9]/gi, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCsvSummary = () => {
    const baseName = (report.dataset_name || 'report').replace(/[^a-z0-9]/gi, '_');
    const summaryPayload = {
      metadata: {
        title: report.title,
        dataset_name: report.dataset_name,
        question: report.question,
        analysis_mode: report.analysis_mode || 'auto',
        generated_at: report.generated_at || new Date().toISOString(),
        chart_count: validCharts.length,
        table_count: (report.tables || []).length,
      },
      key_metrics: (report.insights || []).map((ins) => ({
        title: ins.title,
        metric: ins.metric || null,
        value: ins.value || null,
        detail: ins.detail,
      })),
      direct_answer: report.direct_answer || null,
      executive_summary: report.executive_summary || '',
    };

    const blob = new Blob([JSON.stringify(summaryPayload, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}_summary.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const downloadMarkdown = () => {
    const lines: string[] = [
      `# ${report.title}`,
      '',
      `Dataset: ${report.dataset_name} | Generated: ${report.generated_at || new Date().toISOString().split('T')[0]}`,
      `Question: ${report.question}`,
      '',
      '## Direct Answer',
      report.direct_answer || report.executive_summary,
      '',
      '## Key Insights',
      ...(report.insights || []).map(
        (i) => `- **${i.title}** (${i.metric ? `${i.metric}: ` : ''}${i.value || ''}): ${i.detail}`,
      ),
      '',
      '## Recommendations',
      ...(report.recommendations || []).map((r, idx) => `${idx + 1}. ${r}`),
    ];
    if (report.methodology) {
      lines.push('', '## Methodology', report.methodology);
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(report.dataset_name || 'report').replace(/[^a-z0-9]/gi, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadReportCsv = () => {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const baseName = (report.dataset_name || 'report').replace(/[^a-z0-9]/gi, '_');
    const hasFilter = tableSearch.trim().length > 0;
    const tables = report.tables || [];

    let csvContent = '';
    let filename = `${baseName}_insights.csv`;

    if ((subTab === 'tables' || hasFilter) && tables.length > 0) {
      const q = tableSearch.trim().toLowerCase();
      const lines: string[] = [];
      tables.forEach((t, tIdx) => {
        const filtered = q
          ? (t.rows || []).filter((row) =>
              row.some((cell) => cell !== null && String(cell).toLowerCase().includes(q)),
            )
          : t.rows || [];
        if (tables.length > 1) {
          if (tIdx > 0) lines.push('');
          lines.push(esc(`Table: ${t.title}`));
        }
        lines.push(t.columns.map(esc).join(','));
        filtered.forEach((row) => lines.push(row.map(esc).join(',')));
      });
      csvContent = lines.join('\n');
      filename = hasFilter
        ? `${baseName}_filtered_data.csv`
        : `${baseName}_tables.csv`;
    } else if (report.insights && report.insights.length > 0) {
      const header = ['Title', 'Metric', 'Value', 'Detail'].map(esc).join(',');
      const rows = report.insights.map((ins) =>
        [ins.title, ins.metric || '', ins.value || '', ins.detail].map(esc).join(','),
      );
      csvContent = [header, ...rows].join('\n');
      filename = `${baseName}_insights.csv`;
    } else if (tables.length > 0) {
      const t = tables[0];
      csvContent = [
        t.columns.map(esc).join(','),
        ...(t.rows || []).map((row) => row.map(esc).join(',')),
      ].join('\n');
      filename = `${baseName}_data.csv`;
    } else {
      csvContent = ['Title,Question,Summary', [report.title, report.question, report.executive_summary].map(esc).join(',')].join('\n');
    }

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportDashboardToPDF = async () => {
    setIsExportingPdf(true);
    setExportError(null);
    try {
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4',
      });
      const pageHeight = pdf.internal.pageSize.getHeight();
      const pageWidth = pdf.internal.pageSize.getWidth();
      const margin = 15;
      const contentWidth = pageWidth - margin * 2;
      let y = 16;

      const checkPageBreak = (needed: number) => {
        if (y + needed > pageHeight - 18) {
          pdf.addPage();
          y = 18;
        }
      };

      pdf.setFillColor(37, 99, 235);
      pdf.rect(0, 0, pageWidth, 3, 'F');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      pdf.setTextColor(37, 99, 235);
      pdf.text(`${(report.dataset_name || 'DATASET').toUpperCase()} · ANALYTICS REPORT`, margin, y);

      y += 7;
      pdf.setFontSize(18);
      pdf.setTextColor(15, 23, 42);
      const titleLines = pdf.splitTextToSize(report.title || 'Analysis Report', contentWidth);
      pdf.text(titleLines, margin, y);
      y += titleLines.length * 7.5 + 2;

      if (report.question) {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(10);
        pdf.setTextColor(71, 85, 105);
        const qLines = pdf.splitTextToSize(`Query: ${report.question}`, contentWidth);
        pdf.text(qLines, margin, y);
        y += qLines.length * 5 + 4;
      }

      pdf.setDrawColor(226, 232, 240);
      pdf.line(margin, y, margin + contentWidth, y);
      y += 7;

      const answerText = (report.direct_answer || report.executive_summary || '').replace(/[*#`]/g, '');
      if (answerText) {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(12);
        pdf.setTextColor(15, 23, 42);
        pdf.text('Executive Answer', margin, y);
        y += 6;

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9.5);
        pdf.setTextColor(51, 65, 85);
        const lines = pdf.splitTextToSize(answerText, contentWidth - 8);
        const boxH = lines.length * 4.8 + 8;
        checkPageBreak(boxH + 4);
        pdf.setFillColor(248, 250, 252);
        pdf.setDrawColor(226, 232, 240);
        pdf.roundedRect(margin, y, contentWidth, boxH, 2, 2, 'FD');
        pdf.text(lines, margin + 4, y + 6);
        y += boxH + 8;
      }

      if (report.insights && report.insights.length > 0) {
        checkPageBreak(30);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(12);
        pdf.setTextColor(15, 23, 42);
        pdf.text('Key Findings & Metrics', margin, y);
        y += 6;

        for (const ins of report.insights.slice(0, 6)) {
          const lineText = `${ins.title}${ins.value ? ` (${ins.value})` : ''}: ${ins.detail}`;
          const wrapped = pdf.splitTextToSize(lineText, contentWidth - 4);
          checkPageBreak(wrapped.length * 4.8 + 4);
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(9.5);
          pdf.setTextColor(51, 65, 85);
          pdf.text(wrapped, margin + 2, y);
          y += wrapped.length * 4.8 + 3;
        }
        y += 4;
      }

      for (const chart of validCharts) {
        checkPageBreak(70);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(11);
        pdf.setTextColor(15, 23, 42);
        pdf.text(chart.title || 'Chart', margin, y);
        y += 5;

        try {
          const res = await fetch(chart.image!);
          if (res.ok) {
            const blob = await res.blob();
            const dataUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result as string);
              reader.readAsDataURL(blob);
            });
            const imgInfo = await new Promise<{ w: number; h: number; pngDataUrl: string }>((resolve) => {
              const img = new Image();
              img.onload = () => {
                const w = img.naturalWidth || 900;
                const h = img.naturalHeight || 520;
                if (dataUrl.startsWith('data:image/svg+xml')) {
                  try {
                    const canvas = document.createElement('canvas');
                    canvas.width = w * 2;
                    canvas.height = h * 2;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.fillStyle = '#FFFFFF';
                      ctx.fillRect(0, 0, canvas.width, canvas.height);
                      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                      resolve({ w, h, pngDataUrl: canvas.toDataURL('image/png') });
                      return;
                    }
                  } catch {
                    // fall back to original
                  }
                }
                resolve({ w, h, pngDataUrl: dataUrl });
              };
              img.onerror = () => resolve({ w: 900, h: 520, pngDataUrl: dataUrl });
              img.src = dataUrl;
            });
            const maxW = contentWidth;
            const maxH = 95;
            let imgW = maxW;
            let imgH = (imgInfo.h * imgW) / imgInfo.w;
            if (imgH > maxH) {
              imgH = maxH;
              imgW = (imgInfo.w * imgH) / imgInfo.h;
            }
            checkPageBreak(imgH + 8);
            pdf.addImage(imgInfo.pngDataUrl, 'PNG', margin + (contentWidth - imgW) / 2, y, imgW, imgH);
            y += imgH + 8;
          }
        } catch {
          // ignore single chart image failure
        }
      }

      if (report.tables && report.tables.length > 0) {
        for (const table of report.tables) {
          checkPageBreak(24);
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(11);
          pdf.setTextColor(15, 23, 42);
          pdf.text(table.title, margin, y);
          y += 4;
          autoTable(pdf, {
            startY: y,
            margin: { left: margin, right: margin },
            head: [table.columns],
            body: table.rows.slice(0, 40).map((row) =>
              row.map((cell) => (cell === null ? '—' : String(cell))),
            ),
            headStyles: { fillColor: [37, 99, 235], textColor: 255, fontSize: 8 },
            bodyStyles: { textColor: [51, 65, 85], fontSize: 7.5 },
          });
          y = (pdf as any).lastAutoTable?.finalY
            ? (pdf as any).lastAutoTable.finalY + 8
            : y + 25;
        }
      }

      const totalPages = pdf.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8);
        pdf.setTextColor(148, 163, 184);
        pdf.text(`DataLens Studio · ${report.generated_at || ''}`, margin, pageHeight - 7);
        pdf.text(`Page ${i} of ${totalPages}`, pageWidth - margin - 18, pageHeight - 7);
      }

      const cleanName = (report.dataset_name || 'Analysis').replace(/[^a-zA-Z0-9]/g, '_');
      pdf.save(`${cleanName}_Report.pdf`);
    } catch (err: any) {
      setExportError(err?.message || 'Could not generate PDF report.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Report Header & Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-medium text-slate-700">{report.dataset_name}</span>
              {report.analysis_mode && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{report.analysis_mode.replace('_', ' ')} mode</span>
                </>
              )}
              {report.generated_at && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{report.generated_at}</span>
                </>
              )}
            </div>
            <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900">
              {report.title}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Query: <span className="text-slate-800 font-medium">{report.question}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={() => onSaveReport(report)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isSaved
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isSaved ? <Check className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
              {isSaved ? 'Saved' : 'Save'}
            </button>
            <button
              onClick={downloadReportCsv}
              title={
                subTab === 'tables' || tableSearch.trim()
                  ? 'Download filtered dataset rows as CSV'
                  : 'Download generated insights as CSV'
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              {subTab === 'tables' || tableSearch.trim() ? 'Export Filtered CSV' : 'Export CSV'}
            </button>
            <button
              onClick={downloadCsvSummary}
              title="Download compact JSON summary with metadata, key metrics, and executive summary"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileJson className="w-3.5 h-3.5" />
              Download CSV Summary
            </button>
            <button
              onClick={downloadMarkdown}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              Markdown
            </button>
            <button
              onClick={downloadJson}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              JSON
            </button>
            <button
              onClick={exportDashboardToPDF}
              disabled={isExportingPdf}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isExportingPdf ? 'Exporting...' : 'Export PDF'}
            </button>
          </div>
        </div>

        {exportError && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {exportError}
          </div>
        )}

        {/* Sub-navigation */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {(
            [
              ['overview', 'Overview & Answer'],
              ['charts', `Charts (${validCharts.length})`],
              ['tables', `Derived Tables (${report.tables?.length || 0})`],
              ['methodology', 'Recommendations & Audit'],
            ] as Array<[ReportSubTab, string]>
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              onClick={() => setSubTab(tabId)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === tabId
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {report.limitations && report.limitations.trim() !== '' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Data Caveat: </span>
            {report.limitations}
          </div>
        </div>
      )}

      {/* Overview Tab */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* Direct Answer */}
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-xs font-semibold text-slate-500 mb-2">
              Answer to Your Query
            </h3>
            <FormattedMarkdown
              content={report.direct_answer || report.executive_summary}
            />
          </section>

          {/* KPI Strip */}
          {report.insights && report.insights.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {report.insights.slice(0, 4).map((kpi, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between min-w-0"
                >
                  <div className="text-xs font-medium text-slate-500 truncate" title={kpi.metric || kpi.title}>
                    {kpi.metric || kpi.title}
                  </div>
                  <div className="mt-1.5 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-slate-900 break-words">
                    {kpi.value || 'Finding'}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-600 leading-relaxed line-clamp-3">
                    {kpi.detail}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* Charts + Priority Recommendations */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
            <div className="xl:col-span-2 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Generated Visualizations
                </h3>
                {validCharts.length > 2 && (
                  <button
                    onClick={() => setSubTab('charts')}
                    className="text-xs font-medium text-blue-600 hover:underline cursor-pointer"
                  >
                    View all {validCharts.length} charts
                  </button>
                )}
              </div>
              {validCharts.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {validCharts.slice(0, 2).map((c, idx) => (
                    <ReportChartCard
                      key={idx}
                      chart={c}
                      onZoom={() => setZoomedChart(c)}
                    />
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                  No charts were generated for this query. Check Derived Tables or Interactive Studio to plot any column.
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Actionable Recommendations
              </h3>
              {report.recommendations && report.recommendations.length > 0 ? (
                <ol className="space-y-2.5 text-xs sm:text-sm text-slate-700 list-decimal list-outside ml-4">
                  {report.recommendations.slice(0, 5).map((rec, i) => (
                    <li key={i} className="leading-relaxed pl-1">
                      {rec}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-xs text-slate-500">No specific recommendations provided.</p>
              )}
            </div>
          </div>

          {/* Primary Supporting Table Preview */}
          {report.tables && report.tables.length > 0 && (
            <DerivedTableCard table={report.tables[0]} />
          )}
        </div>
      )}

      {/* All Charts Tab */}
      {subTab === 'charts' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {validCharts.map((c, idx) => (
            <ReportChartCard key={idx} chart={c} onZoom={() => setZoomedChart(c)} />
          ))}
          {validCharts.length === 0 && (
            <div className="md:col-span-2 rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
              No chart images were generated for this analysis.
            </div>
          )}
        </div>
      )}

      {/* Derived Tables Tab */}
      {subTab === 'tables' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-semibold text-slate-900">
              Supporting Analysis Tables ({report.tables?.length || 0})
            </span>
            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Filter rows across tables..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-blue-600 outline-none"
              />
            </div>
          </div>
          {(report.tables || []).map((t, i) => (
            <DerivedTableCard key={i} table={t} searchQuery={tableSearch} />
          ))}
          {(!report.tables || report.tables.length === 0) && (
            <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
              No derived tables returned.
            </div>
          )}
        </div>
      )}

      {/* Methodology & All Insights Tab */}
      {subTab === 'methodology' && (
        <div className="space-y-5">
          {report.methodology && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-2">
                Methodology & Statistical Notes
              </h3>
              <p className="text-sm text-slate-700 leading-relaxed">{report.methodology}</p>
            </section>
          )}

          {report.insights && report.insights.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">
                All Extracted Insights
              </h3>
              <div className="divide-y divide-slate-100">
                {report.insights.map((ins, i) => (
                  <div key={i} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{ins.title}</div>
                      <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{ins.detail}</p>
                    </div>
                    {ins.value && (
                      <div className="text-right shrink-0">
                        <div className="text-sm font-semibold font-mono tabular-nums text-blue-600">
                          {ins.value}
                        </div>
                        {ins.metric && (
                          <div className="text-[11px] text-slate-400">{ins.metric}</div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {report.recommendations && report.recommendations.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">
                Strategic Recommendations
              </h3>
              <ol className="space-y-2 text-sm text-slate-700 list-decimal list-outside ml-5">
                {report.recommendations.map((rec, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {rec}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}

      {/* Lightbox Modal */}
      {zoomedChart && (
        <div
          onClick={() => setZoomedChart(null)}
          className="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-4 sm:p-8"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{zoomedChart.title}</h3>
                {zoomedChart.caption && (
                  <p className="text-xs text-slate-500 mt-0.5">{zoomedChart.caption}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {zoomedChart.image && (
                  <a
                    href={zoomedChart.image}
                    download={`${zoomedChart.title.replace(/[^a-z0-9]/gi, '_')}.${
                      zoomedChart.image.startsWith('data:image/svg+xml') ? 'svg' : 'png'
                    }`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {zoomedChart.image.startsWith('data:image/svg+xml') ? 'SVG' : 'PNG'}
                  </a>
                )}
                <button
                  onClick={() => setZoomedChart(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                  aria-label="Close zoom modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-6 overflow-auto flex-1 flex items-center justify-center bg-white">
              <img
                src={zoomedChart.image}
                alt={zoomedChart.title}
                referrerPolicy="no-referrer"
                className="max-h-[75vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const ReportChartCard: React.FC<{
  chart: ReportChart;
  onZoom: () => void;
}> = ({ chart, onZoom }) => {
  const [imgErr, setImgErr] = useState(false);

  return (
    <figure className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col group">
      <div className="relative p-3 bg-white flex-1 flex items-center justify-center min-h-[220px]">
        {imgErr || !chart.image ? (
          <div className="w-full h-48 rounded-lg bg-slate-50 border border-dashed border-slate-200 flex items-center justify-center text-xs text-slate-400">
            Chart preview unavailable
          </div>
        ) : (
          <img
            src={chart.image}
            alt={chart.title}
            referrerPolicy="no-referrer"
            onError={() => setImgErr(true)}
            className="w-full h-auto max-h-72 object-contain cursor-zoom-in"
            onClick={onZoom}
          />
        )}
        <button
          onClick={onZoom}
          className="absolute right-3 top-3 opacity-0 group-hover:opacity-100 transition-opacity bg-slate-900/80 text-white px-2.5 py-1.5 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer"
          title="Inspect full resolution"
        >
          <Maximize2 className="w-3 h-3" />
          Zoom
        </button>
      </div>
      <figcaption className="px-4 py-3 border-t border-slate-100 bg-slate-50/50">
        <div className="text-xs font-semibold text-slate-900">{chart.title}</div>
        {chart.caption && (
          <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">{chart.caption}</p>
        )}
      </figcaption>
    </figure>
  );
};

const DerivedTableCard: React.FC<{
  table: ReportTable;
  searchQuery?: string;
}> = ({ table, searchQuery = '' }) => {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const rows = useMemo(() => {
    let list = table.rows || [];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter((r) =>
        r.some((cell) => cell !== null && String(cell).toLowerCase().includes(q)),
      );
    }
    if (sortCol !== null) {
      const mult = sortDir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const va = a[sortCol];
        const vb = b[sortCol];
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        const na = typeof va === 'number' ? va : Number(String(va).replace(/[$,%]/g, ''));
        const nb = typeof vb === 'number' ? vb : Number(String(vb).replace(/[$,%]/g, ''));
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return (na - nb) * mult;
        return String(va).localeCompare(String(vb)) * mult;
      });
    }
    return list;
  }, [table.rows, searchQuery, sortCol, sortDir]);

  const toggleSort = (colIdx: number) => {
    if (sortCol === colIdx) {
      if (sortDir === 'desc') setSortDir('asc');
      else setSortCol(null);
    } else {
      setSortCol(colIdx);
      setSortDir('desc');
    }
  };

  const downloadCsv = () => {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [
      table.columns.map(esc).join(','),
      ...rows.map((r) => r.map(esc).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${table.title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
        <div>
          <h4 className="text-xs font-semibold text-slate-900">{table.title}</h4>
          {table.caption && <p className="text-[11px] text-slate-500 mt-0.5">{table.caption}</p>}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-[11px] font-mono tabular-nums text-slate-500">
            {rows.length} rows
          </span>
          <button
            onClick={downloadCsv}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            CSV
          </button>
        </div>
      </div>

      <div className="overflow-x-auto max-h-[420px]">
        <table className="w-full text-xs border-collapse">
          <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-700">
            <tr>
              {table.columns.map((c, idx) => (
                <th
                  key={idx}
                  onClick={() => toggleSort(idx)}
                  className="px-4 py-2.5 text-left font-semibold whitespace-nowrap cursor-pointer hover:bg-slate-100 select-none"
                >
                  <div className="inline-flex items-center gap-1">
                    <span>{c}</span>
                    {sortCol === idx ? (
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
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row, ri) => (
              <tr key={ri} className="hover:bg-slate-50">
                {row.map((cell, ci) => {
                  const isNum =
                    typeof cell === 'number' ||
                    (typeof cell === 'string' && /^-?[$€£]?\d[\d,.]*%?$/.test(cell.trim()));
                  return (
                    <td
                      key={ci}
                      className={`px-4 py-2 whitespace-nowrap ${
                        isNum ? 'font-mono tabular-nums text-slate-900' : 'text-slate-700'
                      }`}
                    >
                      {cell === null ? <span className="text-slate-300">—</span> : String(cell)}
                    </td>
                  );
                })}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={table.columns.length}
                  className="px-4 py-8 text-center text-slate-400"
                >
                  No matching rows found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
