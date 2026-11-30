import type {
  ColumnProfile,
  InferredColumnType,
  JoinKeyMatch,
  ParsedTable,
  UploadedFile,
  WorkspaceProfile,
} from '../types';

const DELIMITERS = [',', ';', '\t', '|'] as const;

export function detectDelimiter(text: string): string {
  const sampleLines: string[] = [];
  let inQuotes = false;
  let current = '';

  for (let i = 0; i < text.length && sampleLines.length < 15; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (current.trim().length > 0) sampleLines.push(current);
      current = '';
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0 && sampleLines.length < 15) {
    sampleLines.push(current);
  }
  if (sampleLines.length === 0) return ',';

  let bestDelimiter = ',';
  let bestScore = -1;

  for (const delim of DELIMITERS) {
    const counts = sampleLines.map((line) => {
      let count = 0;
      let quoted = false;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') quoted = !quoted;
        else if (line[i] === delim && !quoted) count++;
      }
      return count;
    });

    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;

    const first = counts[0];
    const consistency = counts.filter((c) => c === first).length / counts.length;
    const avgCount = nonZero.reduce((a, b) => a + b, 0) / counts.length;
    const score = consistency * 100 + Math.min(avgCount, 30);

    if (score > bestScore && first > 0) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }

  return bestDelimiter;
}

export function parseCsvText(rawText: string): {
  headers: string[];
  rows: string[][];
  delimiter: string;
} {
  let text = rawText;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  const delimiter = detectDelimiter(text);

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field.trim());
        field = '';
        if (row.some((cell) => cell !== '')) {
          parsedRows.push(row);
        }
        row = [];
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) {
      parsedRows.push(row);
    }
  }

  if (parsedRows.length === 0) {
    return { headers: [], rows: [], delimiter };
  }

  // Detect leading metadata/title lines (if line 0 has far fewer cols than modal width)
  let headerIdx = 0;
  if (parsedRows.length > 2) {
    const widths = parsedRows.slice(0, 10).map((r) => r.length);
    const modalWidth = widths
      .slice()
      .sort(
        (a, b) =>
          widths.filter((v) => v === b).length -
          widths.filter((v) => v === a).length,
      )[0];
    while (
      headerIdx < Math.min(5, parsedRows.length - 1) &&
      parsedRows[headerIdx].length < modalWidth &&
      modalWidth > 1
    ) {
      headerIdx++;
    }
  }

  const rawHeaders = parsedRows[headerIdx];
  const colCount = rawHeaders.length;
  const seenNames = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h || `column_${idx + 1}`;
    const count = seenNames.get(base) || 0;
    seenNames.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows = parsedRows.slice(headerIdx + 1).map((r) => {
    if (r.length === colCount) return r;
    if (r.length < colCount) {
      return [...r, ...Array(colCount - r.length).fill('')];
    }
    return r.slice(0, colCount);
  });

  return { headers, rows, delimiter };
}

export function parseSmartNumber(raw: string): number | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s || s === '-' || s === '—' || /^(null|nan|na|n\/a|none)$/i.test(s)) {
    return null;
  }

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  s = s.replace(/[$€£¥₹\s%]/g, '');
  if (!s) return null;

  // European format e.g. 1.234,56 or 123,45 (only comma decimal, no dot after comma)
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s) || /^-?\d+,\d{1,2}$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(/,/g, '');
  }

  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) {
    return null;
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  return negative ? -Math.abs(num) : num;
}

const DATE_PATTERNS = [
  /^\d{4}-\d{1,2}-\d{1,2}([T\s]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/,
  /^\d{1,2}\/\d{1,2}\/\d{2,4}(\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?)?$/i,
  /^\d{1,2}-\d{1,2}-\d{4}$/,
  /^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}$/,
  /^\d{4}\/\d{1,2}\/\d{1,2}$/,
];

export function parseSmartDate(raw: string): number | null {
  const s = raw.trim();
  if (!s || s.length < 6 || s.length > 40) return null;
  if (!DATE_PATTERNS.some((re) => re.test(s))) return null;
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : null;
}

function isBooleanString(raw: string): boolean {
  return /^(true|false|yes|no|y|n|0|1)$/i.test(raw.trim());
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function profileParsedTable(
  fileName: string,
  rawText: string,
  sizeBytes?: number,
): ParsedTable {
  const { headers, rows, delimiter } = parseCsvText(rawText);
  const rowCount = rows.length;
  const columnCount = headers.length;

  const sampleLimit = Math.min(rowCount, 5000);
  const rowHashes = new Set<string>();
  let duplicateRows = 0;
  for (let r = 0; r < sampleLimit; r++) {
    const key = rows[r].join('\u0001');
    if (rowHashes.has(key)) duplicateRows++;
    else rowHashes.add(key);
  }
  if (rowCount > sampleLimit && sampleLimit > 0) {
    duplicateRows = Math.round((duplicateRows / sampleLimit) * rowCount);
  }

  let totalMissingCells = 0;
  const numericColsData: Map<string, number[]> = new Map();

  const columns: ColumnProfile[] = headers.map((colName, colIdx) => {
    let missingCount = 0;
    const nonEmptyValues: string[] = [];
    const distinctSet = new Set<string>();
    const freqMap = new Map<string, number>();

    for (let r = 0; r < rowCount; r++) {
      const val = (rows[r][colIdx] ?? '').trim();
      if (!val || /^(null|nan|na|n\/a|none)$/i.test(val)) {
        missingCount++;
      } else {
        nonEmptyValues.push(val);
        distinctSet.add(val);
        freqMap.set(val, (freqMap.get(val) || 0) + 1);
      }
    }

    totalMissingCells += missingCount;
    const nonEmptyCount = nonEmptyValues.length;
    const missingPct = rowCount > 0 ? missingCount / rowCount : 0;
    const distinctCount = distinctSet.size;
    const isUniqueId =
      rowCount > 5 &&
      missingCount === 0 &&
      distinctCount === rowCount &&
      /(id|key|code|uuid|sku|email|index)/i.test(colName);

    let inferredType: InferredColumnType = 'categorical';
    const checkSample = nonEmptyValues.slice(0, 500);

    let numericStats: ColumnProfile['numericStats'];
    let dateStats: ColumnProfile['dateStats'];

    if (checkSample.length > 0) {
      const parsedNums = checkSample.map(parseSmartNumber);
      const numMatches = parsedNums.filter((n) => n !== null).length;
      const parsedDates = checkSample.map(parseSmartDate);
      const dateMatches = parsedDates.filter((d) => d !== null).length;
      const boolMatches = checkSample.filter(isBooleanString).length;

      const looksLikeId =
        /^(id|.*_id|zip|postal|phone|code)$/i.test(colName) &&
        distinctCount > rowCount * 0.7;

      if (boolMatches / checkSample.length >= 0.95 && distinctCount <= 2) {
        inferredType = 'boolean';
      } else if (dateMatches / checkSample.length >= 0.8) {
        inferredType = 'datetime';
      } else if (numMatches / checkSample.length >= 0.85 && !looksLikeId) {
        inferredType = 'numeric';
      } else if (
        distinctCount > Math.max(50, rowCount * 0.6) &&
        checkSample.some((v) => v.length > 28)
      ) {
        inferredType = 'text';
      } else {
        inferredType = 'categorical';
      }
    }

    if (inferredType === 'numeric') {
      const allNums: number[] = [];
      for (const v of nonEmptyValues) {
        const n = parseSmartNumber(v);
        if (n !== null) allNums.push(n);
      }
      if (allNums.length > 0) {
        numericColsData.set(colName, allNums);
        const sorted = allNums.slice().sort((a, b) => a - b);
        const sum = allNums.reduce((acc, v) => acc + v, 0);
        const mean = sum / allNums.length;
        const median = quantile(sorted, 0.5);
        const q1 = quantile(sorted, 0.25);
        const q3 = quantile(sorted, 0.75);
        const iqr = q3 - q1;
        const lowerBound = q1 - 1.5 * iqr;
        const upperBound = q3 + 1.5 * iqr;
        const outlierCount =
          iqr > 0
            ? allNums.filter((v) => v < lowerBound || v > upperBound).length
            : 0;
        const variance =
          allNums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / allNums.length;
        numericStats = {
          min: sorted[0],
          max: sorted[sorted.length - 1],
          mean,
          median,
          std: Math.sqrt(variance),
          sum,
          q1,
          q3,
          outlierCount,
        };
      }
    } else if (inferredType === 'datetime') {
      const timestamps: number[] = [];
      for (const v of nonEmptyValues) {
        const ts = parseSmartDate(v);
        if (ts !== null) timestamps.push(ts);
      }
      if (timestamps.length > 0) {
        const minTs = Math.min(...timestamps);
        const maxTs = Math.max(...timestamps);
        dateStats = {
          min: new Date(minTs).toISOString().split('T')[0],
          max: new Date(maxTs).toISOString().split('T')[0],
          spanDays: Math.max(0, Math.round((maxTs - minTs) / (1000 * 60 * 60 * 24))),
        };
      }
    }

    const topValues = Array.from(freqMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([value, count]) => ({
        value,
        count,
        pct: nonEmptyCount > 0 ? (count / nonEmptyCount) * 100 : 0,
      }));

    return {
      name: colName,
      inferredType,
      missingCount,
      missingPct,
      distinctCount,
      isUniqueId,
      sampleValues: nonEmptyValues.slice(0, 4),
      numericStats,
      dateStats,
      topValues,
    };
  });

  // Compute Pearson correlation matrix across up to 10 numeric columns
  const numCols = columns
    .filter((c) => c.inferredType === 'numeric' && c.numericStats && c.numericStats.std > 0)
    .slice(0, 10)
    .map((c) => c.name);

  let numericMatrix: ParsedTable['numericMatrix'];
  if (numCols.length >= 2 && rowCount >= 3) {
    const colIdxMap = new Map(headers.map((h, i) => [h, i]));
    const correlations: number[][] = numCols.map(() =>
      Array(numCols.length).fill(0),
    );

    for (let i = 0; i < numCols.length; i++) {
      correlations[i][i] = 1;
      for (let j = i + 1; j < numCols.length; j++) {
        const idxA = colIdxMap.get(numCols[i])!;
        const idxB = colIdxMap.get(numCols[j])!;
        const pairs: Array<[number, number]> = [];
        for (let r = 0; r < Math.min(rowCount, 5000); r++) {
          const a = parseSmartNumber(rows[r][idxA] ?? '');
          const b = parseSmartNumber(rows[r][idxB] ?? '');
          if (a !== null && b !== null) pairs.push([a, b]);
        }
        let corr = 0;
        if (pairs.length >= 3) {
          const meanA = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
          const meanB = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
          let num = 0;
          let denA = 0;
          let denB = 0;
          for (const [a, b] of pairs) {
            const da = a - meanA;
            const db = b - meanB;
            num += da * db;
            denA += da * da;
            denB += db * db;
          }
          const den = Math.sqrt(denA * denB);
          corr = den > 0 ? num / den : 0;
        }
        correlations[i][j] = Number(corr.toFixed(3));
        correlations[j][i] = Number(corr.toFixed(3));
      }
    }
    numericMatrix = { columns: numCols, correlations };
  }

  const totalCells = rowCount * columnCount;
  const completenessPct =
    totalCells > 0 ? ((totalCells - totalMissingCells) / totalCells) * 100 : 100;

  return {
    fileName,
    tableName: fileName.replace(/\.(csv|tsv|txt)$/i, ''),
    delimiter,
    rowCount,
    columnCount,
    duplicateRows,
    completenessPct,
    sizeBytes: sizeBytes ?? rawText.length,
    headers,
    rows,
    columns,
    numericMatrix,
  };
}

export function detectJoinKeys(tables: ParsedTable[]): JoinKeyMatch[] {
  if (tables.length < 2) return [];
  const matches: JoinKeyMatch[] = [];

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const left = tables[i];
      const right = tables[j];

      for (const leftHeader of left.headers) {
        const rightHeader = right.headers.find(
          (rh) => rh.toLowerCase() === leftHeader.toLowerCase(),
        );
        if (!rightHeader) continue;

        const lIdx = left.headers.indexOf(leftHeader);
        const rIdx = right.headers.indexOf(rightHeader);
        const leftVals = new Set(
          left.rows.slice(0, 1000).map((r) => (r[lIdx] ?? '').trim()).filter(Boolean),
        );
        const rightVals = new Set(
          right.rows.slice(0, 1000).map((r) => (r[rIdx] ?? '').trim()).filter(Boolean),
        );
        if (leftVals.size === 0 || rightVals.size === 0) continue;

        let overlap = 0;
        for (const v of leftVals) {
          if (rightVals.has(v)) overlap++;
        }
        const overlapPct = Math.round(
          (overlap / Math.min(leftVals.size, rightVals.size)) * 100,
        );
        if (overlapPct > 0) {
          matches.push({
            leftTable: left.tableName,
            rightTable: right.tableName,
            column: leftHeader,
            overlapPct,
          });
        }
      }
    }
  }
  return matches.sort((a, b) => b.overlapPct - a.overlapPct);
}

export function buildWorkspaceProfile(files: UploadedFile[]): WorkspaceProfile {
  const tables = files
    .filter((f) => typeof f.content === 'string' && f.content.trim().length > 0)
    .map((f) => profileParsedTable(f.name, f.content!, f.size));
  const joinKeys = detectJoinKeys(tables);
  return {
    tables,
    joinKeys,
    totalRows: tables.reduce((s, t) => s + t.rowCount, 0),
    totalColumns: tables.reduce((s, t) => s + t.columnCount, 0),
  };
}

export type AggOp = 'sum' | 'mean' | 'median' | 'count' | 'min' | 'max';

export function aggregateTable(
  table: ParsedTable,
  xCol: string,
  yCol: string | null,
  agg: AggOp,
  options?: {
    dateBucket?: 'none' | 'month' | 'year' | 'day';
    sortBy?: 'value_desc' | 'value_asc' | 'label_asc';
    topN?: number;
  },
): Array<{ label: string; value: number; count: number }> {
  const xIdx = table.headers.indexOf(xCol);
  if (xIdx === -1) return [];
  const yIdx = yCol ? table.headers.indexOf(yCol) : -1;
  const xProfile = table.columns[xIdx];
  const dateBucket = options?.dateBucket || 'none';

  const groups = new Map<string, number[]>();

  for (const row of table.rows) {
    let rawLabel = (row[xIdx] ?? '').trim();
    if (!rawLabel) rawLabel = '(Missing)';

    if (
      xProfile?.inferredType === 'datetime' &&
      dateBucket !== 'none' &&
      rawLabel !== '(Missing)'
    ) {
      const ts = parseSmartDate(rawLabel);
      if (ts !== null) {
        const d = new Date(ts);
        if (dateBucket === 'year') {
          rawLabel = String(d.getUTCFullYear());
        } else if (dateBucket === 'month') {
          rawLabel = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        } else if (dateBucket === 'day') {
          rawLabel = d.toISOString().split('T')[0];
        }
      }
    }

    if (!groups.has(rawLabel)) groups.set(rawLabel, []);
    if (agg === 'count' || yIdx === -1) {
      groups.get(rawLabel)!.push(1);
    } else {
      const n = parseSmartNumber(row[yIdx] ?? '');
      if (n !== null) groups.get(rawLabel)!.push(n);
    }
  }

  const results: Array<{ label: string; value: number; count: number }> = [];
  for (const [label, vals] of groups.entries()) {
    if (vals.length === 0) continue;
    let value = 0;
    if (agg === 'count') {
      value = vals.length;
    } else if (agg === 'sum') {
      value = vals.reduce((a, b) => a + b, 0);
    } else if (agg === 'mean') {
      value = vals.reduce((a, b) => a + b, 0) / vals.length;
    } else if (agg === 'min') {
      value = Math.min(...vals);
    } else if (agg === 'max') {
      value = Math.max(...vals);
    } else if (agg === 'median') {
      const sorted = vals.slice().sort((a, b) => a - b);
      value = quantile(sorted, 0.5);
    }
    results.push({
      label,
      value: Number(value.toFixed(4)),
      count: vals.length,
    });
  }

  const sortBy = options?.sortBy || 'value_desc';
  if (sortBy === 'value_desc') {
    results.sort((a, b) => b.value - a.value);
  } else if (sortBy === 'value_asc') {
    results.sort((a, b) => a.value - b.value);
  } else {
    results.sort((a, b) => a.label.localeCompare(b.label));
  }

  if (options?.topN && options.topN > 0) {
    return results.slice(0, options.topN);
  }
  return results;
}

export function generateSmartQuestions(profile: WorkspaceProfile): string[] {
  if (profile.tables.length === 0) {
    return [
      'Summarize the key trends, top segments, and primary drivers in this dataset.',
      'Identify statistical outliers, anomalies, and data quality issues.',
      'What are the strongest correlations and predictive drivers?',
    ];
  }

  const primary = profile.tables[0];
  const numerics = primary.columns.filter((c) => c.inferredType === 'numeric');
  const dates = primary.columns.filter((c) => c.inferredType === 'datetime');
  const cats = primary.columns.filter(
    (c) =>
      c.inferredType === 'categorical' &&
      !c.isUniqueId &&
      c.distinctCount > 1 &&
      c.distinctCount <= 50,
  );

  const questions: string[] = [];

  if (dates.length > 0 && numerics.length > 0) {
    questions.push(
      `How has ${numerics[0].name} trended over ${dates[0].name}, and what is the period-over-period growth rate?`,
    );
  }

  if (cats.length > 0 && numerics.length > 0) {
    questions.push(
      `Which ${cats[0].name} segments generate the highest and lowest ${numerics[0].name}, and what is the 80/20 concentration?`,
    );
  }

  if (numerics.length >= 2) {
    questions.push(
      `What are the strongest statistical drivers and correlations behind ${numerics[0].name} across ${numerics.slice(1, 4).map((c) => c.name).join(', ')}?`,
    );
  }

  if (numerics.length > 0) {
    questions.push(
      `Detect anomalies, extreme outliers, and unexpected spikes in ${numerics[0].name}.`,
    );
  }

  if (dates.length > 0 && numerics.length > 0) {
    questions.push(
      `Forecast ${numerics[0].name} for the next 3 periods based on historical ${dates[0].name} patterns and report model accuracy.`,
    );
  }

  if (profile.joinKeys.length > 0) {
    const jk = profile.joinKeys[0];
    questions.push(
      `Join ${jk.leftTable} and ${jk.rightTable} on ${jk.column} to uncover cross-table performance insights.`,
    );
  }

  if (cats.length >= 2) {
    questions.push(
      `Compare performance across ${cats[0].name} and ${cats[1].name} using a breakdown matrix.`,
    );
  }

  const fallbacks = [
    'Give me an executive KPI overview with key drivers and strategic recommendations.',
    'Audit data quality: summarize missing values, duplicates, and suspicious records.',
  ];

  for (const fb of fallbacks) {
    if (questions.length < 6) questions.push(fb);
  }

  return questions.slice(0, 6);
}

export function buildSchemaHintsText(profile: WorkspaceProfile): string {
  if (profile.tables.length === 0) return '';
  const lines: string[] = [];
  for (const t of profile.tables) {
    const colDesc = t.columns
      .slice(0, 30)
      .map((c) => `${c.name}:${c.inferredType}(distinct=${c.distinctCount},missing=${Math.round(c.missingPct * 100)}%)`)
      .join(', ');
    lines.push(
      `File "${t.fileName}" | delimiter="${t.delimiter === '\t' ? '\\t' : t.delimiter}" | rows=${t.rowCount} | cols=${t.columnCount} | columns=[${colDesc}]`,
    );
  }
  if (profile.joinKeys.length > 0) {
    lines.push(
      `Detected join keys: ${profile.joinKeys
        .map((j) => `${j.leftTable}.${j.column} <-> ${j.rightTable}.${j.column} (${j.overlapPct}% overlap)`)
        .join('; ')}`,
    );
  }
  return lines.join('\n');
}

export function formatNumericValue(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 1_000_000_000) {
    return `${(val / 1_000_000_000).toFixed(2)}B`;
  }
  if (Math.abs(val) >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(2)}M`;
  }
  if (Number.isInteger(val)) return val.toLocaleString();
  return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/* ────────────────────── Built-in Real Sample Datasets ────────────────────── */

export interface SampleDatasetPreset {
  id: string;
  name: string;
  subtitle: string;
  defaultQuestion: string;
  files: Array<{ name: string; content: string }>;
}

function generateRetailSampleCsv(): { orders: string; products: string } {
  const regions = ['North America', 'Europe', 'Asia Pacific', 'Latin America'];
  const channels = ['Direct Web', 'Enterprise Sales', 'Partner Marketplace'];
  const segments = ['Enterprise', 'Mid-Market', 'SMB'];
  const products = [
    ['PRD-101', 'Cloud Analytics Suite', 'Software', '1200', '320'],
    ['PRD-102', 'Edge Telemetry Gateway', 'Hardware', '850', '410'],
    ['PRD-103', 'Data Pipeline Pro', 'Software', '640', '140'],
    ['PRD-104', 'Managed Storage Node', 'Infrastructure', '1950', '980'],
    ['PRD-105', 'Compliance Audit Pack', 'Services', '480', '110'],
    ['PRD-106', 'Realtime Stream Engine', 'Software', '1450', '390'],
  ];

  const prodLines = ['product_id,product_name,category,unit_price,unit_cost'];
  for (const p of products) prodLines.push(p.join(','));

  const orderLines = [
    'order_id,order_date,region,channel,customer_segment,product_id,quantity,discount_pct,revenue,profit,delivery_days',
  ];

  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let i = 1; i <= 160; i++) {
    const month = Math.floor(((i - 1) / 160) * 12) + 1;
    const day = Math.floor(rand() * 27) + 1;
    const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const region = regions[Math.floor(rand() * regions.length)];
    const channel = channels[Math.floor(rand() * channels.length)];
    const segment = segments[Math.floor(rand() * segments.length)];
    const prod = products[Math.floor(rand() * products.length)];
    const baseQty = segment === 'Enterprise' ? 12 : segment === 'Mid-Market' ? 6 : 2;
    const qty = Math.max(1, Math.round(baseQty * (0.6 + rand() * 1.1) * (1 + month * 0.03)));
    const disc = rand() > 0.7 ? (0.05 + Math.floor(rand() * 3) * 0.05) : 0;
    const unitPrice = Number(prod[3]);
    const unitCost = Number(prod[4]);
    const revenue = Number((unitPrice * qty * (1 - disc)).toFixed(2));
    const profit = Number((revenue - unitCost * qty).toFixed(2));
    const deliveryDays = region === 'North America' ? 2 + Math.floor(rand() * 3) : 4 + Math.floor(rand() * 6);

    orderLines.push(
      `ORD-${1000 + i},${date},${region},${channel},${segment},${prod[0]},${qty},${(disc * 100).toFixed(0)}%,$${revenue.toFixed(2)},$${profit.toFixed(2)},${deliveryDays}`,
    );
  }

  return { orders: orderLines.join('\n'), products: prodLines.join('\n') };
}

function generateSaasChurnSampleCsv(): string {
  const plans = ['Starter', 'Growth', 'Scale', 'Enterprise'];
  const industries = ['Fintech', 'Healthcare', 'E-Commerce', 'Logistics', 'SaaS'];
  const lines = [
    'account_id,signup_date,plan_tier,industry,monthly_mrr,seats_used,weekly_active_pct,support_tickets_30d,nps_score,churned',
  ];
  let seed = 109;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 1; i <= 140; i++) {
    const month = Math.floor(rand() * 12) + 1;
    const day = Math.floor(rand() * 27) + 1;
    const tierIdx = Math.floor(rand() * plans.length);
    const tier = plans[tierIdx];
    const industry = industries[Math.floor(rand() * industries.length)];
    const mrrBase = [99, 399, 1199, 3499][tierIdx];
    const mrr = Number((mrrBase * (0.85 + rand() * 0.5)).toFixed(2));
    const seats = (tierIdx + 1) * (3 + Math.floor(rand() * 12));
    const activePct = Math.round(25 + rand() * 72);
    const tickets = Math.floor(rand() * (activePct < 45 ? 9 : 4));
    const nps = Math.min(10, Math.max(1, Math.round(activePct / 11 - tickets * 0.4 + rand() * 2)));
    const churned = activePct < 42 || tickets >= 6 ? 'Yes' : 'No';
    lines.push(
      `ACC-${2000 + i},2025-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')},${tier},${industry},${mrr},${seats},${activePct}%,${tickets},${nps},${churned}`,
    );
  }
  return lines.join('\n');
}

export function getSampleDatasets(): SampleDatasetPreset[] {
  const retail = generateRetailSampleCsv();
  const saas = generateSaasChurnSampleCsv();

  return [
    {
      id: 'retail_relational',
      name: 'Global B2B Orders & Catalog',
      subtitle: '2 relational CSVs · 160 orders + 6 products · Currency & % strings',
      defaultQuestion:
        'Join orders and products to find which product categories and regions drive the highest revenue and profit margin, and how monthly revenue is trending.',
      files: [
        { name: 'orders.csv', content: retail.orders },
        { name: 'products.csv', content: retail.products },
      ],
    },
    {
      id: 'saas_churn',
      name: 'SaaS Accounts & Churn Telemetry',
      subtitle: '140 accounts · MRR, usage %, support tickets, NPS, churn flag',
      defaultQuestion:
        'What are the strongest drivers of customer churn, which plan tiers have the highest MRR at risk, and what early warning thresholds should we monitor?',
      files: [{ name: 'saas_accounts.csv', content: saas }],
    },
  ];
}
