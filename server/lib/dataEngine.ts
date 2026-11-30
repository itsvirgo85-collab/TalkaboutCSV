export type InferredColumnType =
  | "numeric"
  | "datetime"
  | "boolean"
  | "categorical"
  | "text";

export interface ColumnProfile {
  name: string;
  inferredType: InferredColumnType;
  missingCount: number;
  missingPct: number;
  distinctCount: number;
  isUniqueId: boolean;
  sampleValues: string[];
  numericStats?: {
    min: number;
    max: number;
    mean: number;
    median: number;
    std: number;
    sum: number;
    q1: number;
    q3: number;
    outlierCount: number;
  };
  dateStats?: {
    min: string;
    max: string;
    spanDays: number;
  };
  topValues?: Array<{ value: string; count: number; pct: number }>;
}

export interface ParsedTable {
  fileName: string;
  tableName: string;
  delimiter: string;
  rowCount: number;
  columnCount: number;
  duplicateRows: number;
  completenessPct: number;
  headers: string[];
  rows: string[][];
  columns: ColumnProfile[];
}

export interface JoinKeyCandidate {
  leftTable: string;
  leftColumn: string;
  rightTable: string;
  rightColumn: string;
  overlapRatio: number;
}

export interface CorrelationPair {
  tableName: string;
  colA: string;
  colB: string;
  r: number;
}

const NULL_TOKENS = new Set(["", "null", "nan", "na", "n/a", "none", "nil", "-", "--", "undefined"]);
const BOOL_TRUE = new Set(["true", "yes", "y", "1", "on"]);
const BOOL_FALSE = new Set(["false", "no", "n", "0", "off"]);

export function isNullishCell(raw: string | undefined | null): boolean {
  if (raw === undefined || raw === null) return true;
  return NULL_TOKENS.has(String(raw).trim().toLowerCase());
}

export function parseSmartNumber(raw: string | undefined | null): number | null {
  if (isNullishCell(raw)) return null;
  let s = String(raw).trim();

  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[$€£¥₹\s]/g, "");
  if (s.endsWith("%")) s = s.slice(0, -1).trim();
  if (!s) return null;

  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (/^-?\d+,\d{1,2}$/.test(s)) {
    s = s.replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }

  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  return negative ? -Math.abs(num) : num;
}

export function parseSmartDate(raw: string | undefined | null): Date | null {
  if (isNullishCell(raw)) return null;
  const s = String(raw).trim();
  if (s.length < 6 || s.length > 40) return null;
  if (/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  if (
    !/^\d{4}[-/]\d{1,2}/.test(s) &&
    !/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(s) &&
    !/^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}/.test(s)
  ) {
    return null;
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const yr = d.getUTCFullYear();
  if (yr < 1900 || yr > 2100) return null;
  return d;
}

export function detectDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);
  if (sampleLines.length === 0) return ",";

  const candidates = [",", "\t", ";", "|"];
  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === delim && !inQuotes) count++;
      }
      return count;
    });
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    if (avg === 0) continue;
    const variance = counts.reduce((a, c) => a + Math.pow(c - avg, 2), 0) / counts.length;
    const score = avg / (1 + variance);
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

export function parseCsvMatrix(rawText: string, delimiter: string): string[][] {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        currentRow.push(currentField);
        currentField = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        currentRow.push(currentField);
        if (currentRow.some((cell) => cell.trim() !== "")) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = "";
      } else {
        currentField += ch;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim() !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function parseAndProfileCsv(fileName: string, content: string): ParsedTable {
  const delimiter = detectDelimiter(content);
  const matrix = parseCsvMatrix(content, delimiter);
  const tableName = fileName.replace(/\.[^.]+$/, "");

  if (matrix.length === 0) {
    return {
      fileName,
      tableName,
      delimiter,
      rowCount: 0,
      columnCount: 0,
      duplicateRows: 0,
      completenessPct: 100,
      headers: [],
      rows: [],
      columns: [],
    };
  }

  const rawHeaders = matrix[0].map((h, idx) => h.trim() || `column_${idx + 1}`);
  const headerCounts = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const count = (headerCounts.get(h) || 0) + 1;
    headerCounts.set(h, count);
    return count === 1 ? h : `${h}_${count}`;
  });

  const colCount = headers.length;
  const rows = matrix.slice(1).map((r) => {
    if (r.length === colCount) return r;
    if (r.length > colCount) return r.slice(0, colCount);
    return [...r, ...Array(colCount - r.length).fill("")];
  });

  const rowSignatures = new Set<string>();
  let duplicateRows = 0;
  for (const r of rows) {
    const sig = r.join("\u0001");
    if (rowSignatures.has(sig)) duplicateRows++;
    else rowSignatures.add(sig);
  }

  let totalCells = rows.length * colCount;
  let nonMissingCells = 0;

  const columns: ColumnProfile[] = headers.map((name, ci) => {
    let missingCount = 0;
    const distinctValues = new Map<string, number>();
    const numericVals: number[] = [];
    const dateVals: Date[] = [];
    let boolHits = 0;
    const sampleValues: string[] = [];

    for (let ri = 0; ri < rows.length; ri++) {
      const raw = (rows[ri][ci] ?? "").trim();
      if (isNullishCell(raw)) {
        missingCount++;
        continue;
      }
      nonMissingCells++;
      if (sampleValues.length < 4 && !sampleValues.includes(raw)) {
        sampleValues.push(raw);
      }
      distinctValues.set(raw, (distinctValues.get(raw) || 0) + 1);

      const lower = raw.toLowerCase();
      if (BOOL_TRUE.has(lower) || BOOL_FALSE.has(lower)) boolHits++;

      const num = parseSmartNumber(raw);
      if (num !== null) numericVals.push(num);
      else {
        const dt = parseSmartDate(raw);
        if (dt) dateVals.push(dt);
      }
    }

    const nonNull = rows.length - missingCount;
    const distinctCount = distinctValues.size;
    let inferredType: InferredColumnType = "text";

    if (nonNull > 0) {
      const numRatio = numericVals.length / nonNull;
      const dateRatio = dateVals.length / nonNull;
      const boolRatio = boolHits / nonNull;

      if (boolRatio >= 0.9 && distinctCount <= 2 && numRatio < 0.9) {
        inferredType = "boolean";
      } else if (numRatio >= 0.8) {
        inferredType = "numeric";
      } else if (dateRatio >= 0.75) {
        inferredType = "datetime";
      } else if (distinctCount <= Math.min(50, Math.max(12, nonNull * 0.45))) {
        inferredType = "categorical";
      } else {
        inferredType = "text";
      }
    }

    const isUniqueId =
      nonNull > 5 &&
      distinctCount === nonNull &&
      (inferredType !== "numeric" || /id|code|key|sku|uuid/i.test(name));

    const profile: ColumnProfile = {
      name,
      inferredType,
      missingCount,
      missingPct: rows.length > 0 ? Number(((missingCount / rows.length) * 100).toFixed(1)) : 0,
      distinctCount,
      isUniqueId,
      sampleValues,
    };

    if (inferredType === "numeric" && numericVals.length > 0) {
      const sorted = [...numericVals].sort((a, b) => a - b);
      const sum = sorted.reduce((a, b) => a + b, 0);
      const mean = sum / sorted.length;
      const median = quantile(sorted, 0.5);
      const q1 = quantile(sorted, 0.25);
      const q3 = quantile(sorted, 0.75);
      const iqr = q3 - q1;
      const variance = sorted.reduce((a, v) => a + Math.pow(v - mean, 2), 0) / sorted.length;
      const std = Math.sqrt(variance);
      const low = q1 - 1.5 * iqr;
      const high = q3 + 1.5 * iqr;
      const outlierCount = iqr > 0 ? sorted.filter((v) => v < low || v > high).length : 0;

      profile.numericStats = {
        min: sorted[0],
        max: sorted[sorted.length - 1],
        mean,
        median,
        std,
        sum,
        q1,
        q3,
        outlierCount,
      };
    } else if (inferredType === "datetime" && dateVals.length > 0) {
      const times = dateVals.map((d) => d.getTime()).sort((a, b) => a - b);
      const minD = new Date(times[0]).toISOString().split("T")[0];
      const maxD = new Date(times[times.length - 1]).toISOString().split("T")[0];
      const spanDays = Math.round((times[times.length - 1] - times[0]) / (1000 * 60 * 60 * 24));
      profile.dateStats = { min: minD, max: maxD, spanDays };
    } else if (distinctValues.size > 0) {
      profile.topValues = [...distinctValues.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([value, count]) => ({
          value,
          count,
          pct: nonNull > 0 ? Number(((count / nonNull) * 100).toFixed(1)) : 0,
        }));
    }

    return profile;
  });

  const completenessPct =
    totalCells > 0 ? Number(((nonMissingCells / totalCells) * 100).toFixed(1)) : 100;

  return {
    fileName,
    tableName,
    delimiter,
    rowCount: rows.length,
    columnCount: colCount,
    duplicateRows,
    completenessPct,
    headers,
    rows,
    columns,
  };
}

export function detectJoinKeys(tables: ParsedTable[]): JoinKeyCandidate[] {
  if (tables.length < 2) return [];
  const candidates: JoinKeyCandidate[] = [];

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const left = tables[i];
      const right = tables[j];

      for (let li = 0; li < left.headers.length; li++) {
        const lh = left.headers[li];
        const lNorm = lh.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (left.columns[li]?.inferredType === "numeric" && !/id|key|code|num|sku/i.test(lh)) {
          continue;
        }
        const lSet = new Set<string>();
        for (const r of left.rows.slice(0, 1500)) {
          const v = (r[li] ?? "").trim();
          if (!isNullishCell(v)) lSet.add(v.toLowerCase());
        }
        if (lSet.size < 2) continue;

        for (let ri = 0; ri < right.headers.length; ri++) {
          const rh = right.headers[ri];
          const rNorm = rh.toLowerCase().replace(/[^a-z0-9]/g, "");
          if (lNorm !== rNorm && !lNorm.includes(rNorm) && !rNorm.includes(lNorm)) continue;

          const rSet = new Set<string>();
          for (const r of right.rows.slice(0, 1500)) {
            const v = (r[ri] ?? "").trim();
            if (!isNullishCell(v)) rSet.add(v.toLowerCase());
          }
          if (rSet.size < 2) continue;

          let overlap = 0;
          for (const v of lSet) {
            if (rSet.has(v)) overlap++;
          }
          const minSize = Math.min(lSet.size, rSet.size);
          const overlapRatio = minSize > 0 ? overlap / minSize : 0;
          if (overlapRatio >= 0.2) {
            candidates.push({
              leftTable: left.tableName,
              leftColumn: lh,
              rightTable: right.tableName,
              rightColumn: rh,
              overlapRatio: Number(overlapRatio.toFixed(2)),
            });
          }
        }
      }
    }
  }

  return candidates.sort((a, b) => b.overlapRatio - a.overlapRatio).slice(0, 10);
}

export function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || xs.length !== ys.length) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  if (den === 0) return null;
  return num / den;
}

export function computeTopCorrelations(table: ParsedTable, limit = 12): CorrelationPair[] {
  const numCols = table.columns
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => c.inferredType === "numeric" && !c.isUniqueId);

  const pairs: CorrelationPair[] = [];
  for (let i = 0; i < numCols.length; i++) {
    for (let j = i + 1; j < numCols.length; j++) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const row of table.rows) {
        const vx = parseSmartNumber(row[numCols[i].idx]);
        const vy = parseSmartNumber(row[numCols[j].idx]);
        if (vx !== null && vy !== null) {
          xs.push(vx);
          ys.push(vy);
        }
      }
      const r = pearsonCorrelation(xs, ys);
      if (r !== null && Number.isFinite(r)) {
        pairs.push({
          tableName: table.tableName,
          colA: numCols[i].c.name,
          colB: numCols[j].c.name,
          r: Number(r.toFixed(3)),
        });
      }
    }
  }
  return pairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, limit);
}

function findTable(tables: ParsedTable[], name?: string): ParsedTable | null {
  if (tables.length === 0) return null;
  if (!name) return tables[0];
  const lower = name.trim().toLowerCase();
  return (
    tables.find((t) => t.tableName.toLowerCase() === lower || t.fileName.toLowerCase() === lower) ||
    tables.find((t) => t.tableName.toLowerCase().includes(lower)) ||
    tables[0]
  );
}

function resolveColIndex(headers: string[], name: string): number {
  const exact = headers.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.trim().toLowerCase();
  const ci = headers.findIndex((h) => h.trim().toLowerCase() === lower);
  if (ci !== -1) return ci;
  const norm = lower.replace(/[^a-z0-9]/g, "");
  return headers.findIndex((h) => h.toLowerCase().replace(/[^a-z0-9]/g, "") === norm);
}

function bucketDate(raw: string, granularity?: string): string {
  const d = parseSmartDate(raw);
  if (!d) return raw.trim() || "(Blank)";
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  if (granularity === "year") return String(y);
  if (granularity === "quarter") return `${y}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
  if (granularity === "month") return `${y}-${m}`;
  return `${y}-${m}-${day}`;
}

export interface QueryFilter {
  column: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "not_contains" | "empty" | "not_empty";
  value?: string | number;
}

export interface QueryAggregation {
  column: string;
  op: "sum" | "avg" | "min" | "max" | "count" | "count_distinct" | "median" | "std";
  alias?: string;
}

export interface DataQueryArgs {
  table?: string;
  join?: {
    rightTable: string;
    leftKey: string;
    rightKey: string;
    how?: "inner" | "left";
  };
  filters?: QueryFilter[];
  groupBy?: string[];
  dateGranularity?: "day" | "month" | "quarter" | "year";
  aggregations?: QueryAggregation[];
  selectColumns?: string[];
  sortBy?: string;
  sortDir?: "asc" | "desc";
  limit?: number;
  saveAsTable?: {
    title: string;
    caption?: string;
  };
}

export function executeDataQuery(
  tables: ParsedTable[],
  args: DataQueryArgs,
): {
  columns: string[];
  rows: Array<Array<string | number | null>>;
  totalMatchedRows: number;
  returnedRows: number;
  error?: string;
} {
  const baseTable = findTable(tables, args.table);
  if (!baseTable) {
    return { columns: [], rows: [], totalMatchedRows: 0, returnedRows: 0, error: "No datasets loaded." };
  }

  let workingHeaders = [...baseTable.headers];
  let workingRows = baseTable.rows;

  // Optional join
  if (args.join && args.join.rightTable) {
    const rightTable = findTable(tables, args.join.rightTable);
    if (!rightTable) {
      return {
        columns: [],
        rows: [],
        totalMatchedRows: 0,
        returnedRows: 0,
        error: `Right join table "${args.join.rightTable}" not found.`,
      };
    }
    const lKeyIdx = resolveColIndex(workingHeaders, args.join.leftKey);
    const rKeyIdx = resolveColIndex(rightTable.headers, args.join.rightKey);
    if (lKeyIdx === -1 || rKeyIdx === -1) {
      return {
        columns: [],
        rows: [],
        totalMatchedRows: 0,
        returnedRows: 0,
        error: `Join keys not found: left "${args.join.leftKey}", right "${args.join.rightKey}".`,
      };
    }

    const rColsToKeep = rightTable.headers
      .map((h, idx) => ({ h, idx }))
      .filter((c) => c.idx !== rKeyIdx);
    const rightHeadersPrefixed = rColsToKeep.map((c) =>
      workingHeaders.includes(c.h) ? `${rightTable.tableName}.${c.h}` : c.h,
    );

    const rightIndex = new Map<string, string[][]>();
    for (const rRow of rightTable.rows) {
      const key = (rRow[rKeyIdx] ?? "").trim().toLowerCase();
      if (!key) continue;
      const list = rightIndex.get(key) || [];
      list.push(rRow);
      rightIndex.set(key, list);
    }

    const how = args.join.how === "inner" ? "inner" : "left";
    const joined: string[][] = [];
    for (const lRow of workingRows) {
      const key = (lRow[lKeyIdx] ?? "").trim().toLowerCase();
      const matches = key ? rightIndex.get(key) : undefined;
      if (matches && matches.length > 0) {
        for (const rRow of matches) {
          joined.push([...lRow, ...rColsToKeep.map((c) => rRow[c.idx] ?? "")]);
        }
      } else if (how === "left") {
        joined.push([...lRow, ...Array(rColsToKeep.length).fill("")]);
      }
    }
    workingHeaders = [...workingHeaders, ...rightHeadersPrefixed];
    workingRows = joined;
  }

  // Filters
  let filteredRows = workingRows;
  if (Array.isArray(args.filters) && args.filters.length > 0) {
    filteredRows = workingRows.filter((row) => {
      for (const f of args.filters!) {
        const ci = resolveColIndex(workingHeaders, f.column);
        if (ci === -1) continue;
        const raw = (row[ci] ?? "").trim();
        const empty = isNullishCell(raw);
        if (f.op === "empty") {
          if (!empty) return false;
          continue;
        }
        if (f.op === "not_empty") {
          if (empty) return false;
          continue;
        }
        const targetStr = String(f.value ?? "").trim();
        const lowerRaw = raw.toLowerCase();
        const lowerTarget = targetStr.toLowerCase();

        if (f.op === "eq") {
          const nA = parseSmartNumber(raw);
          const nB = parseSmartNumber(targetStr);
          if (nA !== null && nB !== null) {
            if (nA !== nB) return false;
          } else if (lowerRaw !== lowerTarget) {
            return false;
          }
        } else if (f.op === "neq") {
          if (lowerRaw === lowerTarget) return false;
        } else if (f.op === "contains") {
          if (!lowerRaw.includes(lowerTarget)) return false;
        } else if (f.op === "not_contains") {
          if (lowerRaw.includes(lowerTarget)) return false;
        } else {
          const nCell = parseSmartNumber(raw);
          const nVal = parseSmartNumber(targetStr);
          if (nCell !== null && nVal !== null) {
            if (f.op === "gt" && !(nCell > nVal)) return false;
            if (f.op === "gte" && !(nCell >= nVal)) return false;
            if (f.op === "lt" && !(nCell < nVal)) return false;
            if (f.op === "lte" && !(nCell <= nVal)) return false;
          } else {
            const dCell = parseSmartDate(raw);
            const dVal = parseSmartDate(targetStr);
            if (!dCell || !dVal) return false;
            const tA = dCell.getTime();
            const tB = dVal.getTime();
            if (f.op === "gt" && !(tA > tB)) return false;
            if (f.op === "gte" && !(tA >= tB)) return false;
            if (f.op === "lt" && !(tA < tB)) return false;
            if (f.op === "lte" && !(tA <= tB)) return false;
          }
        }
      }
      return true;
    });
  }

  const totalMatchedRows = filteredRows.length;
  const groupCols = (args.groupBy || []).map((g) => ({
    name: g,
    idx: resolveColIndex(workingHeaders, g),
  })).filter((g) => g.idx !== -1);
  const aggs = args.aggregations || [];

  let outColumns: string[] = [];
  let outRows: Array<Array<string | number | null>> = [];

  if (groupCols.length > 0 || aggs.length > 0) {
    const effectiveAggs: QueryAggregation[] =
      aggs.length > 0 ? aggs : [{ column: workingHeaders[0], op: "count", alias: "row_count" }];

    const groups = new Map<string, { keys: string[]; rows: string[][] }>();
    for (const row of filteredRows) {
      const keys = groupCols.map((g) => {
        const raw = (row[g.idx] ?? "").trim();
        if (isNullishCell(raw)) return "(Blank)";
        if (args.dateGranularity) {
          const dt = parseSmartDate(raw);
          if (dt) return bucketDate(raw, args.dateGranularity);
        }
        return raw;
      });
      const sig = keys.join("\u0001");
      const entry = groups.get(sig);
      if (entry) entry.rows.push(row);
      else groups.set(sig, { keys, rows: [row] });
    }

    const aggHeaders = effectiveAggs.map((a) => a.alias || `${a.op}_${a.column}`);
    outColumns = [...groupCols.map((g) => workingHeaders[g.idx]), ...aggHeaders];

    for (const { keys, rows: gRows } of groups.values()) {
      const aggValues = effectiveAggs.map((agg) => {
        if (agg.op === "count" && (agg.column === "*" || !agg.column)) {
          return gRows.length;
        }
        const ci = resolveColIndex(workingHeaders, agg.column);
        if (ci === -1) return agg.op === "count" ? gRows.length : null;

        if (agg.op === "count") {
          let c = 0;
          for (const r of gRows) if (!isNullishCell(r[ci])) c++;
          return c;
        }
        if (agg.op === "count_distinct") {
          const set = new Set<string>();
          for (const r of gRows) {
            const v = (r[ci] ?? "").trim();
            if (!isNullishCell(v)) set.add(v);
          }
          return set.size;
        }

        const nums: number[] = [];
        for (const r of gRows) {
          const n = parseSmartNumber(r[ci]);
          if (n !== null) nums.push(n);
        }
        if (nums.length === 0) return null;

        if (agg.op === "sum") return Number(nums.reduce((a, b) => a + b, 0).toFixed(4));
        if (agg.op === "avg") return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4));
        if (agg.op === "min") return Math.min(...nums);
        if (agg.op === "max") return Math.max(...nums);
        if (agg.op === "median") {
          const s = [...nums].sort((a, b) => a - b);
          return Number(quantile(s, 0.5).toFixed(4));
        }
        if (agg.op === "std") {
          const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
          const variance = nums.reduce((a, v) => a + Math.pow(v - mean, 2), 0) / nums.length;
          return Number(Math.sqrt(variance).toFixed(4));
        }
        return null;
      });

      outRows.push([...keys, ...aggValues]);
    }
  } else {
    const selectedIndices =
      args.selectColumns && args.selectColumns.length > 0
        ? args.selectColumns
            .map((c) => resolveColIndex(workingHeaders, c))
            .filter((idx) => idx !== -1)
        : workingHeaders.map((_, idx) => idx);

    outColumns = selectedIndices.map((idx) => workingHeaders[idx]);
    outRows = filteredRows.map((r) =>
      selectedIndices.map((idx) => {
        const raw = (r[idx] ?? "").trim();
        if (isNullishCell(raw)) return null;
        const n = parseSmartNumber(raw);
        return n !== null ? n : raw;
      }),
    );
  }

  // Sort
  if (args.sortBy) {
    const sortIdx = resolveColIndex(outColumns, args.sortBy);
    if (sortIdx !== -1) {
      const mult = args.sortDir === "asc" ? 1 : -1;
      outRows.sort((a, b) => {
        const va = a[sortIdx];
        const vb = b[sortIdx];
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * mult;
        const na = parseSmartNumber(String(va));
        const nb = parseSmartNumber(String(vb));
        if (na !== null && nb !== null) return (na - nb) * mult;
        return String(va).localeCompare(String(vb), undefined, { numeric: true }) * mult;
      });
    }
  } else if (groupCols.length > 0 && outColumns.length > groupCols.length) {
    const firstMetricIdx = groupCols.length;
    outRows.sort((a, b) => {
      const va = typeof a[firstMetricIdx] === "number" ? (a[firstMetricIdx] as number) : -Infinity;
      const vb = typeof b[firstMetricIdx] === "number" ? (b[firstMetricIdx] as number) : -Infinity;
      return vb - va;
    });
  }

  const limit = Math.min(Math.max(1, Number(args.limit || 25)), 50);
  const sliced = outRows.slice(0, limit);

  return {
    columns: outColumns,
    rows: sliced,
    totalMatchedRows,
    returnedRows: sliced.length,
  };
}

export interface StatisticalAnalysisArgs {
  table?: string;
  analysisType: "correlations" | "trend_forecast" | "anomalies" | "pareto_segments";
  metricColumn?: string;
  dimensionColumn?: string;
  dateColumn?: string;
  forecastSteps?: number;
}

export function executeStatisticalAnalysis(
  tables: ParsedTable[],
  args: StatisticalAnalysisArgs,
): Record<string, unknown> {
  const table = findTable(tables, args.table);
  if (!table) return { error: "Dataset not found." };

  if (args.analysisType === "correlations") {
    const pairs = computeTopCorrelations(table, 20);
    const filtered = args.metricColumn
      ? pairs.filter(
          (p) =>
            p.colA.toLowerCase() === args.metricColumn!.toLowerCase() ||
            p.colB.toLowerCase() === args.metricColumn!.toLowerCase(),
        )
      : pairs;
    return {
      table: table.tableName,
      analysisType: "correlations",
      pairs: filtered,
    };
  }

  if (args.analysisType === "anomalies") {
    const numCols = args.metricColumn
      ? table.columns.filter((c) => c.name.toLowerCase() === args.metricColumn!.toLowerCase())
      : table.columns.filter((c) => c.inferredType === "numeric" && !c.isUniqueId);

    const results = numCols.slice(0, 6).map((col) => {
      const ci = table.headers.indexOf(col.name);
      const stats = col.numericStats;
      if (ci === -1 || !stats) return { column: col.name, outliers: [] };

      const iqr = stats.q3 - stats.q1;
      const low = stats.q1 - 1.5 * iqr;
      const high = stats.q3 + 1.5 * iqr;
      const flagged: Array<{ rowNumber: number; value: number; zScore: number; context: Record<string, string> }> = [];

      const contextCols = table.columns
        .map((c, idx) => ({ c, idx }))
        .filter(({ idx }) => idx !== ci)
        .slice(0, 3);

      for (let ri = 0; ri < table.rows.length; ri++) {
        const val = parseSmartNumber(table.rows[ri][ci]);
        if (val === null) continue;
        const z = stats.std > 0 ? (val - stats.mean) / stats.std : 0;
        if ((iqr > 0 && (val < low || val > high)) || Math.abs(z) >= 2.5) {
          const context: Record<string, string> = {};
          for (const cc of contextCols) {
            context[cc.c.name] = table.rows[ri][cc.idx] ?? "";
          }
          flagged.push({
            rowNumber: ri + 1,
            value: val,
            zScore: Number(z.toFixed(2)),
            context,
          });
        }
      }

      flagged.sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
      return {
        column: col.name,
        mean: Number(stats.mean.toFixed(2)),
        median: Number(stats.median.toFixed(2)),
        std: Number(stats.std.toFixed(2)),
        iqrBounds: [Number(low.toFixed(2)), Number(high.toFixed(2))],
        totalOutliers: flagged.length,
        topOutliers: flagged.slice(0, 10),
      };
    });

    return {
      table: table.tableName,
      analysisType: "anomalies",
      columnsAnalyzed: results,
    };
  }

  if (args.analysisType === "pareto_segments") {
    const dimCol =
      args.dimensionColumn ||
      table.columns.find((c) => c.inferredType === "categorical")?.name ||
      table.headers[0];
    const metCol =
      args.metricColumn ||
      table.columns.find((c) => c.inferredType === "numeric" && !c.isUniqueId)?.name;

    if (!dimCol || !metCol) {
      return { error: "Need a categorical dimensionColumn and numeric metricColumn for Pareto analysis." };
    }

    const qRes = executeDataQuery(tables, {
      table: table.tableName,
      groupBy: [dimCol],
      aggregations: [
        { column: metCol, op: "sum", alias: "total" },
        { column: "*", op: "count", alias: "records" },
      ],
      sortBy: "total",
      sortDir: "desc",
      limit: 50,
    });

    const grandTotal = qRes.rows.reduce(
      (acc, r) => acc + (typeof r[1] === "number" ? r[1] : 0),
      0,
    );
    let cumulative = 0;
    const segments = qRes.rows.slice(0, 20).map((r) => {
      const val = typeof r[1] === "number" ? r[1] : 0;
      cumulative += val;
      return {
        segment: r[0],
        total: Number(val.toFixed(2)),
        records: r[2],
        sharePct: grandTotal > 0 ? Number(((val / grandTotal) * 100).toFixed(2)) : 0,
        cumulativePct: grandTotal > 0 ? Number(((cumulative / grandTotal) * 100).toFixed(2)) : 0,
      };
    });

    return {
      table: table.tableName,
      analysisType: "pareto_segments",
      dimension: dimCol,
      metric: metCol,
      grandTotal: Number(grandTotal.toFixed(2)),
      segments,
    };
  }

  // trend_forecast
  const dateCol =
    args.dateColumn || table.columns.find((c) => c.inferredType === "datetime")?.name;
  const metCol =
    args.metricColumn ||
    table.columns.find((c) => c.inferredType === "numeric" && !c.isUniqueId)?.name;
  if (!metCol) return { error: "No numeric metricColumn available for trend analysis." };

  const series = dateCol
    ? executeDataQuery(tables, {
        table: table.tableName,
        groupBy: [dateCol],
        dateGranularity: "month",
        aggregations: [{ column: metCol, op: "sum", alias: "value" }],
        sortBy: dateCol,
        sortDir: "asc",
        limit: 50,
      }).rows.map((r) => ({ label: String(r[0]), value: Number(r[1] ?? 0) }))
    : table.rows
        .map((r, i) => {
          const ci = resolveColIndex(table.headers, metCol);
          const v = ci !== -1 ? parseSmartNumber(r[ci]) : null;
          return v !== null ? { label: String(i + 1), value: v } : null;
        })
        .filter((x): x is { label: string; value: number } => x !== null)
        .slice(0, 50);

  if (series.length < 3) {
    return { error: "Not enough numeric time-series points (>= 3) to fit a trend." };
  }

  const n = series.length;
  const xs = series.map((_, i) => i);
  const ys = series.map((s) => s.value);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += Math.pow(xs[i] - mx, 2);
  }
  const slope = den !== 0 ? num / den : 0;
  const intercept = my - slope * mx;
  const preds = xs.map((x) => slope * x + intercept);
  const ssRes = ys.reduce((a, y, i) => a + Math.pow(y - preds[i], 2), 0);
  const ssTot = ys.reduce((a, y) => a + Math.pow(y - my, 2), 0);
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  const mae = ys.reduce((a, y, i) => a + Math.abs(y - preds[i]), 0) / n;
  const rmse = Math.sqrt(ssRes / n);

  const steps = Math.min(Math.max(1, Number(args.forecastSteps || 3)), 12);
  const forecast = Array.from({ length: steps }, (_, i) => ({
    period: `Forecast +${i + 1}`,
    predictedValue: Number((slope * (n + i) + intercept).toFixed(2)),
  }));

  return {
    table: table.tableName,
    analysisType: "trend_forecast",
    dateColumn: dateCol || "(Row Sequence)",
    metricColumn: metCol,
    observations: n,
    firstPeriod: series[0],
    lastPeriod: series[n - 1],
    slopePerPeriod: Number(slope.toFixed(4)),
    r2: Number(r2.toFixed(3)),
    mae: Number(mae.toFixed(2)),
    rmse: Number(rmse.toFixed(2)),
    historicalSeries: series,
    forecast,
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatCompactNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2);
}

const CHART_PALETTE = [
  "#2563EB",
  "#0891B2",
  "#0F172A",
  "#16A34A",
  "#D97706",
  "#7C3AED",
  "#DC2626",
  "#475569",
];

export interface ChartSpec {
  title: string;
  caption?: string;
  chartType: "bar" | "barh" | "line" | "area" | "scatter" | "donut";
  xLabel?: string;
  yLabel?: string;
  labels?: string[];
  values?: number[];
  points?: Array<{ x: number; y: number; label?: string }>;
}

export function renderSvgChartDataUrl(spec: ChartSpec): string {
  const W = 900;
  const H = 520;
  const title = escapeXml(spec.title || "Chart");
  const xLabel = escapeXml(spec.xLabel || "");
  const yLabel = escapeXml(spec.yLabel || "");

  let body = "";

  if (spec.chartType === "scatter" && Array.isArray(spec.points) && spec.points.length > 0) {
    const pts = spec.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).slice(0, 300);
    const padL = 82;
    const padR = 36;
    const padT = 64;
    const padB = 72;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) === minX ? minX + 1 : Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys) === minY ? minY + 1 : Math.max(...ys);

    const gridLines = [0, 0.25, 0.5, 0.75, 1]
      .map((f) => {
        const y = padT + plotH * (1 - f);
        const val = minY + (maxY - minY) * f;
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#E2E8F0" stroke-dasharray="3,3" />
        <text x="${padL - 10}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748B" font-family="monospace">${escapeXml(formatCompactNum(val))}</text>`;
      })
      .join("");

    const dots = pts
      .map((p) => {
        const cx = padL + ((p.x - minX) / (maxX - minX)) * plotW;
        const cy = padT + plotH - ((p.y - minY) / (maxY - minY)) * plotH;
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="#2563EB" fill-opacity="0.72" stroke="#FFFFFF" stroke-width="1" />`;
      })
      .join("");

    const xTicks = [0, 0.5, 1]
      .map((f) => {
        const x = padL + plotW * f;
        const val = minX + (maxX - minX) * f;
        return `<text x="${x}" y="${padT + plotH + 22}" text-anchor="middle" font-size="11" fill="#64748B" font-family="monospace">${escapeXml(formatCompactNum(val))}</text>`;
      })
      .join("");

    body = `${gridLines}${xTicks}${dots}`;
  } else {
    const labels = (spec.labels || []).slice(0, 20).map((l) => String(l));
    const values = (spec.values || []).slice(0, labels.length).map((v) => (Number.isFinite(v) ? v : 0));

    if (labels.length === 0 || values.length === 0) {
      body = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="14" fill="#64748B">No chart data points available</text>`;
    } else if (spec.chartType === "donut") {
      const positive = values.map((v) => Math.max(0, v));
      const total = positive.reduce((a, b) => a + b, 0) || 1;
      const cx = 310;
      const cy = 275;
      const rOut = 150;
      const rIn = 82;
      let startAngle = -Math.PI / 2;

      const slices = positive.slice(0, 8).map((val, idx) => {
        const frac = val / total;
        const angle = frac * Math.PI * 2;
        const endAngle = startAngle + angle;
        const largeArc = angle > Math.PI ? 1 : 0;
        const x1 = cx + rOut * Math.cos(startAngle);
        const y1 = cy + rOut * Math.sin(startAngle);
        const x2 = cx + rOut * Math.cos(endAngle);
        const y2 = cy + rOut * Math.sin(endAngle);
        const x3 = cx + rIn * Math.cos(endAngle);
        const y3 = cy + rIn * Math.sin(endAngle);
        const x4 = cx + rIn * Math.cos(startAngle);
        const y4 = cy + rIn * Math.sin(startAngle);
        startAngle = endAngle;
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        if (frac >= 0.999) {
          return `<circle cx="${cx}" cy="${cy}" r="${(rOut + rIn) / 2}" fill="none" stroke="${color}" stroke-width="${rOut - rIn}" />`;
        }
        return `<path d="M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rOut} ${rOut} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${rIn} ${rIn} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z" fill="${color}" stroke="#FFFFFF" stroke-width="2" />`;
      });

      const legend = positive.slice(0, 8).map((val, idx) => {
        const y = 135 + idx * 34;
        const pct = ((val / total) * 100).toFixed(1);
        const lbl = labels[idx].length > 22 ? labels[idx].slice(0, 21) + "…" : labels[idx];
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        return `<rect x="520" y="${y}" width="12" height="12" rx="3" fill="${color}" />
        <text x="540" y="${y + 10}" font-size="12" fill="#1E293B" font-weight="600">${escapeXml(lbl)}</text>
        <text x="860" y="${y + 10}" text-anchor="end" font-size="12" fill="#475569" font-family="monospace">${escapeXml(formatCompactNum(val))} (${pct}%)</text>`;
      });

      body = `${slices.join("")}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="12" fill="#64748B">Total</text>
      <text x="${cx}" y="${cy + 18}" text-anchor="middle" font-size="18" font-weight="700" fill="#0F172A" font-family="monospace">${escapeXml(formatCompactNum(total))}</text>
      ${legend.join("")}`;
    } else if (spec.chartType === "barh") {
      const items = labels.slice(0, 12).map((l, i) => ({ label: l, val: values[i] }));
      const padL = 195;
      const padR = 76;
      const padT = 64;
      const padB = 48;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxV = Math.max(...items.map((x) => Math.abs(x.val)), 1);
      const rowH = plotH / items.length;
      const barH = Math.min(28, rowH * 0.62);

      const bars = items
        .map((it, idx) => {
          const y = padT + idx * rowH + (rowH - barH) / 2;
          const bw = Math.max(2, (Math.max(0, it.val) / maxV) * plotW);
          const lbl = it.label.length > 24 ? it.label.slice(0, 23) + "…" : it.label;
          return `<text x="${padL - 10}" y="${y + barH / 2 + 4}" text-anchor="end" font-size="11.5" fill="#334155" font-weight="500">${escapeXml(lbl)}</text>
          <rect x="${padL}" y="${y}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" rx="4" fill="#2563EB" />
          <text x="${padL + bw + 8}" y="${y + barH / 2 + 4}" font-size="11" fill="#0F172A" font-family="monospace" font-weight="600">${escapeXml(formatCompactNum(it.val))}</text>`;
        })
        .join("");

      body = `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#CBD5E1" stroke-width="1" />${bars}`;
    } else {
      // bar, line, or area
      const padL = 82;
      const padR = 32;
      const padT = 64;
      const padB = labels.length > 6 ? 95 : 68;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const minV = Math.min(0, ...values);
      const maxV = Math.max(...values, 1);
      const range = maxV - minV || 1;
      const zeroY = padT + ((maxV - 0) / range) * plotH;

      const gridLines = [0, 0.25, 0.5, 0.75, 1]
        .map((f) => {
          const y = padT + plotH * (1 - f);
          const v = minV + range * f;
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#E2E8F0" stroke-dasharray="3,3" />
          <text x="${padL - 10}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748B" font-family="monospace">${escapeXml(formatCompactNum(v))}</text>`;
        })
        .join("");

      if (spec.chartType === "line" || spec.chartType === "area") {
        const coords = values.map((v, i) => {
          const x = padL + (values.length === 1 ? plotW / 2 : (i / (values.length - 1)) * plotW);
          const y = padT + ((maxV - v) / range) * plotH;
          return { x, y, v, label: labels[i] };
        });
        const polyPts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
        const areaPath =
          spec.chartType === "area"
            ? `<polygon points="${padL},${zeroY.toFixed(1)} ${polyPts} ${coords[coords.length - 1].x.toFixed(1)},${zeroY.toFixed(1)}" fill="#2563EB" fill-opacity="0.14" />`
            : "";
        const dots = coords
          .map((c, idx) => {
            const showLabel = coords.length <= 12 || idx === 0 || idx === coords.length - 1 || idx % Math.ceil(coords.length / 8) === 0;
            const lbl = c.label.length > 14 ? c.label.slice(0, 13) + "…" : c.label;
            const xText = showLabel
              ? labels.length > 6
                ? `<text x="${c.x.toFixed(1)}" y="${padT + plotH + 16}" text-anchor="end" transform="rotate(-32 ${c.x.toFixed(1)} ${padT + plotH + 16})" font-size="10.5" fill="#475569">${escapeXml(lbl)}</text>`
                : `<text x="${c.x.toFixed(1)}" y="${padT + plotH + 20}" text-anchor="middle" font-size="11" fill="#475569">${escapeXml(lbl)}</text>`
              : "";
            return `${xText}<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.5" />`;
          })
          .join("");

        body = `${gridLines}${areaPath}<polyline fill="none" stroke="#2563EB" stroke-width="2.5" points="${polyPts}" />${dots}`;
      } else {
        const slotW = plotW / labels.length;
        const barW = Math.min(48, slotW * 0.62);
        const bars = values
          .map((v, i) => {
            const x = padL + i * slotW + (slotW - barW) / 2;
            const yVal = padT + ((maxV - v) / range) * plotH;
            const yTop = v >= 0 ? yVal : zeroY;
            const bh = Math.max(2, Math.abs(zeroY - yVal));
            const lbl = labels[i].length > 14 ? labels[i].slice(0, 13) + "…" : labels[i];
            const valY = v >= 0 ? yTop - 6 : yTop + bh + 13;
            const xLabelSvg =
              labels.length > 6
                ? `<text x="${(x + barW / 2).toFixed(1)}" y="${padT + plotH + 16}" text-anchor="end" transform="rotate(-32 ${(x + barW / 2).toFixed(1)} ${padT + plotH + 16})" font-size="10.5" fill="#475569">${escapeXml(lbl)}</text>`
                : `<text x="${(x + barW / 2).toFixed(1)}" y="${padT + plotH + 20}" text-anchor="middle" font-size="11" fill="#475569">${escapeXml(lbl)}</text>`;
            return `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="#2563EB" />
            <text x="${(x + barW / 2).toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle" font-size="10.5" fill="#0F172A" font-family="monospace" font-weight="600">${escapeXml(formatCompactNum(v))}</text>
            ${xLabelSvg}`;
          })
          .join("");
        body = `${gridLines}<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#94A3B8" stroke-width="1" />${bars}`;
      }
    }
  }

  const axisTitles = `
    ${xLabel ? `<text x="${W / 2}" y="${H - 12}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#475569">${xLabel}</text>` : ""}
    ${yLabel ? `<text x="18" y="${H / 2}" text-anchor="middle" transform="rotate(-90 18 ${H / 2})" font-size="11.5" font-weight="600" fill="#475569">${yLabel}</text>` : ""}
  `;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <rect width="${W}" height="${H}" fill="#FFFFFF" />
    <text x="32" y="34" font-size="16" font-weight="700" fill="#0F172A">${title}</text>
    ${body}
    ${axisTitles}
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

export function buildCompactSchemaSummary(tables: ParsedTable[]): Record<string, unknown> {
  const joinKeys = detectJoinKeys(tables);
  return {
    tableCount: tables.length,
    joinCandidates: joinKeys,
    tables: tables.map((t) => ({
      tableName: t.tableName,
      fileName: t.fileName,
      rowCount: t.rowCount,
      columnCount: t.columnCount,
      duplicateRows: t.duplicateRows,
      completenessPct: t.completenessPct,
      topCorrelations: computeTopCorrelations(t, 8),
      columns: t.columns.slice(0, 40).map((c) => ({
        name: c.name,
        type: c.inferredType,
        missingPct: c.missingPct,
        distinctCount: c.distinctCount,
        numericStats: c.numericStats
          ? {
              min: Number(c.numericStats.min.toFixed(2)),
              max: Number(c.numericStats.max.toFixed(2)),
              mean: Number(c.numericStats.mean.toFixed(2)),
              median: Number(c.numericStats.median.toFixed(2)),
              sum: Number(c.numericStats.sum.toFixed(2)),
              outlierCount: c.numericStats.outlierCount,
            }
          : undefined,
        dateStats: c.dateStats,
        topValues: c.topValues?.slice(0, 5),
        samples: c.sampleValues.slice(0, 3),
      })),
      sampleRows: t.rows.slice(0, 5).map((r) => {
        const obj: Record<string, string> = {};
        t.headers.slice(0, 20).forEach((h, idx) => {
          obj[h] = r[idx] ?? "";
        });
        return obj;
      }),
    })),
  };
}
