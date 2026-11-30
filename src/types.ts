export interface ReportInsight {
  title: string;
  detail: string;
  metric?: string;
  value?: string;
}

export interface ReportChart {
  title: string;
  file: string;
  caption?: string;
  type?: string;
  /** URL or base64 data URL injected by the server after extracting the PNG from the sandbox. */
  image?: string;
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
  caption?: string;
}

export interface AnalysisReport {
  dataset_name: string;
  question: string;
  title: string;
  direct_answer?: string;
  executive_summary: string;
  insights: ReportInsight[];
  charts: ReportChart[];
  tables: ReportTable[];
  methodology?: string;
  limitations?: string;
  recommendations?: string[];
  generated_at?: string;
  analysis_mode?: AnalysisMode;
}

export type AnalysisMode =
  | 'auto'
  | 'deep_stats'
  | 'forecast'
  | 'anomaly'
  | 'executive';

export type ActivityType =
  | 'info'
  | 'thinking'
  | 'text'
  | 'tool_call'
  | 'tool_result'
  | 'error';

export interface ActivityLog {
  id: string;
  timestamp: string;
  type: ActivityType;
  content?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: string;
}

export interface UploadedFile {
  name: string;
  content?: string;
  gsUri?: string;
  localPath?: string;
  isLocal?: boolean;
  isGcsUri?: boolean;
  size?: number;
  driveId?: string;
  mimeType?: string;
}

export type InferredColumnType =
  | 'numeric'
  | 'datetime'
  | 'boolean'
  | 'categorical'
  | 'text';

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
  sizeBytes: number;
  headers: string[];
  rows: string[][];
  columns: ColumnProfile[];
  numericMatrix?: {
    columns: string[];
    correlations: number[][];
  };
}

export interface JoinKeyMatch {
  leftTable: string;
  rightTable: string;
  column: string;
  overlapPct: number;
}

export interface WorkspaceProfile {
  tables: ParsedTable[];
  joinKeys: JoinKeyMatch[];
  totalRows: number;
  totalColumns: number;
}

export type Status = 'idle' | 'uploading' | 'running' | 'done' | 'error';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status?: Status;
  logs?: ActivityLog[];
  report?: AnalysisReport | null;
  stage?: string;
  question?: string;
  mode?: AnalysisMode;
}

export type WorkspaceTab =
  | 'report'
  | 'explorer'
  | 'schema'
  | 'studio'
  | 'history';

declare global {
  interface Window {
    gapi: any;
    google?: any;
  }
  const google: any;
}
