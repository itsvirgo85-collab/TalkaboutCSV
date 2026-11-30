import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Check,
  Database,
  FileSpreadsheet,
  FolderPlus,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ActivityLog,
  AnalysisMode,
  AnalysisReport,
  ChatMessage,
  Status,
  UploadedFile,
  WorkspaceTab,
} from './types';
import {
  buildSchemaHintsText,
  buildWorkspaceProfile,
  generateSmartQuestions,
  getSampleDatasets,
  type SampleDatasetPreset,
} from './lib/csvEngine';
import { deleteReport, getReports, saveReport, type SavedReport } from './lib/firestore';
import { DataExplorer } from './components/DataExplorer';
import { SchemaProfiler } from './components/SchemaProfiler';
import { InteractiveStudio } from './components/InteractiveStudio';
import { ReportDashboard } from './components/ReportDashboard';
import { FormattedMarkdown } from './components/FormattedMarkdown';

const CLIENT_ID_STORAGE_KEY = 'ai_data_analyst_client_id';
let cachedClientId: string | null = null;

function getClientId(): string {
  if (cachedClientId) return cachedClientId;
  try {
    const existing = window.sessionStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) {
      cachedClientId = existing;
      return existing;
    }
  } catch {
    // sessionStorage unavailable
  }
  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  cachedClientId = generated;
  try {
    window.sessionStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
  } catch {
    // ignore
  }
  return generated;
}

function createUploadSessionId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const nowStamp = () => new Date().toISOString().split('T')[1].split('.')[0];

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      signal.removeEventListener('abort', handleAbort);
      resolve();
    }, delayMs);

    const handleAbort = () => {
      window.clearTimeout(timeoutId);
      reject(new DOMException('The request was cancelled.', 'AbortError'));
    };

    signal.addEventListener('abort', handleAbort, { once: true });
  });
}

function stageFromCommand(cmd: string): string | null {
  if (/curl|wget|gsutil|storage\.googleapis|download_gcs/.test(cmd)) return 'Loading dataset...';
  if (/profil(e|ing)|profile\.json/.test(cmd)) return 'Profiling schema & types...';
  if (cmd.includes('make_chart.py')) return 'Rendering charts...';
  if (cmd.includes('build_report.py')) return 'Compiling final report...';
  if (/sklearn|RandomForest|KMeans|LinearRegression|LogisticRegression/.test(cmd)) return 'Running statistical/ML model...';
  if (/groupby|merge|pivot|pd\.|pandas|resample/.test(cmd)) return 'Executing Pandas analysis...';
  if (cmd.includes('pip install')) return 'Preparing Python environment...';
  return null;
}

function environmentIdFromInteraction(interaction: any): string | null {
  if (!interaction || typeof interaction !== 'object') return null;
  const environment = interaction.environment;
  const candidates = [
    environment?.env_id,
    environment?.environment_id,
    environment?.id,
    environment?.name,
    interaction.environment_id,
    interaction.env_id,
  ];
  const value = candidates.find(
    (candidate) => typeof candidate === 'string' && candidate.trim(),
  );
  if (typeof value !== 'string') return null;
  return value.replace(/^environments?\//, '').replace(/^environment-/, '');
}

const MODE_OPTIONS: Array<{ id: AnalysisMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Auto', hint: 'Balanced BI & adaptive statistical routing' },
  { id: 'deep_stats', label: 'Stats', hint: 'Correlations, distributions, tests & drivers' },
  { id: 'forecast', label: 'Forecast', hint: 'Time-series trends, seasonality & predictions' },
  { id: 'anomaly', label: 'Anomaly', hint: 'IQR/Z-score outliers & data audit' },
  { id: 'executive', label: 'Executive', hint: 'Pareto 80/20 concentration & KPI actions' },
];

const App: React.FC = () => {
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [question, setQuestion] = useState('');
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('auto');
  const [activeWorkspaceTab, setActiveWorkspaceTab] = useState<WorkspaceTab>('report');

  const [status, setStatus] = useState<Status>('idle');
  const [stage, setStage] = useState('');
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [uploadSessionId, setUploadSessionId] = useState(createUploadSessionId);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [viewedMessageId, setViewedMessageId] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<'chat' | 'activity'>('chat');

  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [savedReportKeys, setSavedReportKeys] = useState<Set<string>>(new Set());

  // Ingestion UI states
  const [ingestTab, setIngestTab] = useState<'upload' | 'paste' | 'gcs'>('upload');
  const [pasteName, setPasteName] = useState('pasted_data.csv');
  const [pasteContent, setPasteContent] = useState('');
  const [gcsInput, setGcsInput] = useState('');

  const activeMessageIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const generationIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const addMoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const activityScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    getReports().then(setSavedReports).catch(() => {});
  }, []);

  useEffect(() => {
    if (status === 'running') {
      setSidebarTab('activity');
    }
  }, [status]);

  useEffect(() => {
    const el = activityScrollRef.current;
    if (sidebarTab === 'activity' && el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs, sidebarTab]);

  const workspaceProfile = useMemo(() => buildWorkspaceProfile(files), [files]);
  const smartQuestions = useMemo(
    () => generateSmartQuestions(workspaceProfile),
    [workspaceProfile],
  );
  const schemaHints = useMemo(
    () => buildSchemaHintsText(workspaceProfile),
    [workspaceProfile],
  );

  const datasetName =
    files.length === 1
      ? files[0].name.replace(/\.(csv|tsv|txt)$/i, '')
      : files.length > 1
        ? `${files.length} tables`
        : 'Dataset';

  const canRun = status !== 'running' && question.trim() !== '' && files.length > 0;

  const addFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const valid = Array.from(fileList).filter((f) =>
        /\.(csv|tsv|txt|dat)$/i.test(f.name),
      );
      if (valid.length === 0) {
        setErrorMsg('Please select valid tabular files (.csv, .tsv, or .txt).');
        return;
      }

      const MAX_INLINE_SIZE = 5 * 1024 * 1024;
      const oversized = valid.filter((f) => f.size > MAX_INLINE_SIZE);
      if (oversized.length > 0) {
        setErrorMsg(
          `File exceeds the 5MB inline limit: ${oversized.map((f) => `${f.name} (${(f.size / (1024 * 1024)).toFixed(2)} MB)`).join(', ')}. Use the GCS URI option for larger datasets.`,
        );
        setStatus('error');
        return;
      }

      setStatus('uploading');
      setErrorMsg(null);
      try {
        const uploaded = await Promise.all(
          valid.map(async (file) => {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('sessionId', uploadSessionId);

            const maxAttempts = 4;
            let res: Response | null = null;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
              res = await fetch('/api/upload', {
                method: 'POST',
                headers: { 'x-client-id': getClientId() },
                body: formData,
                redirect: 'manual',
              });
              const redirected =
                res.type === 'opaqueredirect' ||
                res.redirected ||
                (res.status >= 300 && res.status < 400);
              if (!redirected) break;
              if (attempt === maxAttempts) {
                throw new Error('Upload service kept redirecting. Please try again.');
              }
              await new Promise((r) => window.setTimeout(r, 1500));
            }

            if (!res) throw new Error('No response from upload service.');
            const ct = res.headers.get('content-type')?.toLowerCase() || '';
            if (!res.ok) {
              const errData = ct.includes('application/json')
                ? await res.json().catch(() => ({}))
                : {};
              throw new Error(errData.error || `Failed to upload ${file.name}`);
            }
            const data = await res.json();
            const normalizedName = file.name.replace(/\.(tsv|txt|dat)$/i, '.csv');
            return {
              name: normalizedName,
              content: data.content,
              size: file.size,
              gsUri: data.gsUri,
            } as UploadedFile;
          }),
        );

        setFiles((prev) => {
          const map = new Map(prev.map((f) => [f.name, f]));
          for (const f of uploaded) map.set(f.name, f);
          return Array.from(map.values());
        });
        // Reset session environment when dataset changes so new files are mounted
        setEnvironmentId(null);
        setStatus('idle');
      } catch (err: any) {
        setErrorMsg(err?.message || 'Error uploading files.');
        setStatus('error');
      }
    },
    [uploadSessionId],
  );

  const addGcsUriFile = useCallback((uri: string) => {
    const trimmed = uri.trim();
    if (!trimmed.startsWith('gs://')) {
      setErrorMsg('GCS URI must start with gs:// (e.g. gs://bucket/dataset.csv).');
      return;
    }
    const filename = trimmed.split('/').pop() || 'dataset.csv';
    const name = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
    setFiles((prev) => {
      const map = new Map(prev.map((f) => [f.name, f]));
      map.set(name, { name, gsUri: trimmed, isGcsUri: true });
      return Array.from(map.values());
    });
    setEnvironmentId(null);
    setErrorMsg(null);
  }, []);

  const addPastedCsv = () => {
    if (!pasteContent.trim()) {
      setErrorMsg('Paste CSV or TSV text before adding.');
      return;
    }
    const cleanName = (pasteName.trim() || 'pasted_data.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
    const finalName = cleanName.toLowerCase().endsWith('.csv')
      ? cleanName
      : `${cleanName}.csv`;
    setFiles((prev) => {
      const map = new Map(prev.map((f) => [f.name, f]));
      map.set(finalName, {
        name: finalName,
        content: pasteContent,
        size: pasteContent.length,
      });
      return Array.from(map.values());
    });
    setEnvironmentId(null);
    setPasteContent('');
    setErrorMsg(null);
  };

  const loadSamplePreset = (preset: SampleDatasetPreset) => {
    setFiles(
      preset.files.map((f) => ({
        name: f.name,
        content: f.content,
        size: f.content.length,
      })),
    );
    setQuestion(preset.defaultQuestion);
    setEnvironmentId(null);
    setReport(null);
    setChatMessages([]);
    setLogs([]);
    setErrorMsg(null);
    setActiveWorkspaceTab('report');
  };

  const removeFile = (name: string) => {
    setFiles((prev) => prev.filter((f) => f.name !== name));
    setEnvironmentId(null);
  };

  const pushLog = (log: Omit<ActivityLog, 'id' | 'timestamp'>) => {
    const fullLog: ActivityLog = {
      ...log,
      id: Math.random().toString(36).slice(2),
      timestamp: nowStamp(),
    };
    setLogs((prev) => [...prev, fullLog]);
    setChatMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === activeMessageIdRef.current);
      if (idx === -1) return prev;
      const next = [...prev];
      const msg = next[idx];
      next[idx] = {
        ...msg,
        logs: [...(msg.logs || []), fullLog],
        stage: log.content || msg.stage,
      };
      return next;
    });
  };

  const appendStreamingText = (type: 'thinking' | 'text', chunk: string) => {
    setLogs((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.type === type) {
        const prevContent = last.content ?? '';
        if (chunk === prevContent) return prev;
        const merged = chunk.startsWith(prevContent) ? chunk : prevContent + chunk;
        const copy = [...prev];
        copy[copy.length - 1] = { ...last, content: merged, timestamp: nowStamp() };
        return copy;
      }
      return [
        ...prev,
        { id: Math.random().toString(36).slice(2), timestamp: nowStamp(), type, content: chunk },
      ];
    });

    setChatMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === activeMessageIdRef.current);
      if (idx === -1) return prev;
      const next = [...prev];
      const msg = next[idx];
      const nextLogs = [...(msg.logs || [])];
      if (nextLogs.length > 0 && nextLogs[nextLogs.length - 1].type === type) {
        const lastLog = nextLogs[nextLogs.length - 1];
        const prevContent = lastLog.content ?? '';
        const merged = chunk.startsWith(prevContent) ? chunk : prevContent + chunk;
        nextLogs[nextLogs.length - 1] = { ...lastLog, content: merged, timestamp: nowStamp() };
      } else {
        nextLogs.push({
          id: Math.random().toString(36).slice(2),
          timestamp: nowStamp(),
          type,
          content: chunk,
        });
      }
      next[idx] = {
        ...msg,
        text: type === 'text' ? (msg.text || '') + chunk : msg.text,
        logs: nextLogs,
      };
      return next;
    });
  };

  const stopAnalysis = async () => {
    abortRef.current?.abort();
    if (generationIdRef.current) {
      try {
        await fetch('/api/cancel-show', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-client-id': getClientId(),
          },
          body: JSON.stringify({ generationId: generationIdRef.current }),
        });
      } catch {
        // ignore
      }
    }
    setStatus('idle');
    setStage('');
  };

  const runAnalysis = async (customQuestion?: string) => {
    const queryText = (typeof customQuestion === 'string' ? customQuestion : question).trim();
    if (!queryText || files.length === 0 || status === 'running') return;

    if (typeof customQuestion === 'string') {
      setQuestion(customQuestion);
    }

    setActiveWorkspaceTab('report');
    setStatus('running');
    setStage('Provisioning Python sandbox...');
    setErrorMsg(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const generationId = Math.random().toString(36).slice(2);
    generationIdRef.current = generationId;

    const isFollowUp = !!environmentId;
    const userMsgId = `user-${Math.random().toString(36).slice(2)}`;
    const assistantMsgId = `assistant-${Math.random().toString(36).slice(2)}`;
    activeMessageIdRef.current = assistantMsgId;

    const userMsg: ChatMessage = {
      id: userMsgId,
      role: 'user',
      text: queryText,
      mode: analysisMode,
    };
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      text: '',
      status: 'running',
      logs: [],
      stage: 'Provisioning Python sandbox...',
      question: queryText,
      mode: analysisMode,
    };

    if (isFollowUp) {
      setChatMessages((prev) => [...prev, userMsg, assistantMsg]);
      setLogs([]);
    } else {
      setLogs([]);
      setReport(null);
      setChatMessages([userMsg, assistantMsg]);
    }
    setViewedMessageId(assistantMsgId);

    const payload: Record<string, unknown> = {
      question: queryText,
      datasetName,
      generationId,
      analysisMode,
      schemaHints,
      environmentId: isFollowUp ? environmentId : undefined,
    };
    if (!isFollowUp) {
      payload.files = files;
    }

    try {
      const maxAttempts = 4;
      let response: Response | null = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        response = await fetch('/api/analyze', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-client-id': getClientId(),
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
          redirect: 'manual',
        });
        const redirected =
          response.type === 'opaqueredirect' ||
          response.redirected ||
          (response.status >= 300 && response.status < 400);
        if (!redirected) break;
        if (attempt === maxAttempts) {
          throw new Error('Analysis service kept redirecting. Please try again.');
        }
        setStage('Waiting for analysis service...');
        await waitForRetry(1800, controller.signal);
      }

      if (!response) throw new Error('No response from analysis service.');
      if (!response.ok || !response.body) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Request failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let receivedReport = false;
      let streamError: string | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const dataStr = trimmed.slice(6);
          if (dataStr === '[DONE]') continue;

          let event: any;
          try {
            event = JSON.parse(dataStr);
          } catch {
            streamError = streamError || 'Stream interrupted before completion.';
            break;
          }

          switch (event.type) {
            case 'info':
              if (event.message) setStage(event.message);
              pushLog({ type: 'info', content: event.message });
              break;
            case 'thinking':
            case 'text':
              if (typeof event.text === 'string' && event.text) {
                appendStreamingText(event.type, event.text);
              }
              break;
            case 'tool_call': {
              const cmd = String(event.arguments?.command ?? event.arguments?.code ?? '');
              const s = stageFromCommand(cmd);
              if (s) setStage(s);
              pushLog({ type: 'tool_call', name: event.name, args: event.arguments });
              break;
            }
            case 'tool_result': {
              let result = String(event.result ?? '');
              if (result.length > 3000) result = result.slice(0, 3000) + '…';
              pushLog({ type: 'tool_result', name: event.name, result });
              break;
            }
            case 'report_data':
              if (event.data) {
                receivedReport = true;
                const reportData = event.data as AnalysisReport;
                setReport(reportData);
                setSidebarTab('chat');
                setChatMessages((prev) => {
                  const idx = prev.findIndex((m) => m.id === assistantMsgId);
                  if (idx === -1) return prev;
                  const next = [...prev];
                  next[idx] = { ...next[idx], report: reportData };
                  return next;
                });
              }
              break;
            case 'interaction':
            case 'complete':
              if (event.interaction) {
                const envId = environmentIdFromInteraction(event.interaction);
                if (envId) setEnvironmentId(envId);
              }
              break;
            case 'session':
              if (typeof event.environmentId === 'string' && event.environmentId) {
                setEnvironmentId(event.environmentId);
              }
              break;
            case 'error':
              streamError = event.message || 'Analysis failed.';
              setErrorMsg(streamError);
              setStatus('error');
              pushLog({ type: 'error', content: streamError });
              break;
            default:
              break;
          }
        }
        if (streamError) break;
      }

      setStage('');
      if (streamError || !receivedReport) {
        const finalError =
          streamError || 'Analysis stream ended before producing a report.';
        setErrorMsg(finalError);
        setStatus('error');
        setChatMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === assistantMsgId);
          if (idx === -1) return prev;
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            status: 'error',
            text: next[idx].text || finalError,
          };
          return next;
        });
        return;
      }

      setStatus('done');
      setChatMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === assistantMsgId);
        if (idx === -1) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], status: 'done' };
        return next;
      });
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      setErrorMsg(e?.message || 'Unexpected error');
      setStatus('error');
    } finally {
      generationIdRef.current = null;
    }
  };

  const selectMessage = (msgId: string) => {
    const msg = chatMessages.find((m) => m.id === msgId);
    if (msg && msg.role === 'assistant') {
      setViewedMessageId(msgId);
      if (msg.report) {
        setReport(msg.report);
        setActiveWorkspaceTab('report');
      }
      if (msg.logs) setLogs(msg.logs);
    }
  };

  const resetWorkspace = () => {
    if (status === 'running') stopAnalysis();
    setStatus('idle');
    setReport(null);
    setLogs([]);
    setErrorMsg(null);
    setStage('');
    setEnvironmentId(null);
    setChatMessages([]);
    setViewedMessageId(null);
    activeMessageIdRef.current = null;
    setFiles([]);
    setQuestion('');
    setActiveWorkspaceTab('report');
    setUploadSessionId(createUploadSessionId());
    fetch('/api/clear-files', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': getClientId(),
      },
      body: JSON.stringify({ sessionId: uploadSessionId }),
    }).catch(() => {});
  };

  const handleSaveReport = async (rep: AnalysisReport) => {
    const key = `${rep.title}::${rep.question}::${rep.generated_at}`;
    if (savedReportKeys.has(key)) return;
    await saveReport(rep);
    setSavedReportKeys((prev) => new Set(prev).add(key));
    const list = await getReports();
    setSavedReports(list);
  };

  const handleDeleteSaved = async (id: string) => {
    await deleteReport(id);
    const list = await getReports();
    setSavedReports(list);
  };

  const samplePresets = useMemo(() => getSampleDatasets(), []);
  const activeReportKey = report
    ? `${report.title}::${report.question}::${report.generated_at}`
    : '';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between gap-8 sticky top-0 z-30">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveWorkspaceTab('report');
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          DataLens Studio
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          {(
            [
              ['report', 'Report & Insights'],
              ['explorer', 'Data Explorer'],
              ['schema', 'Schema & Quality'],
              ['studio', 'Interactive Studio'],
              ['history', `History (${savedReports.length})`],
            ] as Array<[WorkspaceTab, string]>
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              onClick={() => setActiveWorkspaceTab(tabId)}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeWorkspaceTab === tabId
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center shrink-0">
          {files.length > 0 ? (
            <button
              onClick={resetWorkspace}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              New Dataset
            </button>
          ) : (
            <button
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload CSV
            </button>
          )}
        </div>
      </header>

      {/* Mobile Tab Bar */}
      <div className="md:hidden border-b border-slate-200 bg-white px-4 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
        {(
          [
            ['report', 'Report'],
            ['explorer', 'Explorer'],
            ['schema', 'Schema'],
            ['studio', 'Studio'],
            ['history', `History (${savedReports.length})`],
          ] as Array<[WorkspaceTab, string]>
        ).map(([tabId, label]) => (
          <button
            key={tabId}
            onClick={() => setActiveWorkspaceTab(tabId)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeWorkspaceTab === tabId
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-screen-2xl mx-auto px-4 sm:px-6 py-6">
        {errorMsg && (
          <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs sm:text-sm text-red-700 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              onClick={() => setErrorMsg(null)}
              className="text-xs font-medium hover:underline shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* History view accessible anytime */}
        {activeWorkspaceTab === 'history' ? (
          <SavedHistoryView
            savedReports={savedReports}
            onLoadReport={(rep) => {
              setReport(rep);
              setActiveWorkspaceTab('report');
            }}
            onDelete={handleDeleteSaved}
          />
        ) : files.length === 0 && !report ? (
          /* ── Onboarding Launchpad ── */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start pt-4">
            {/* Left Ingestion Column */}
            <div className="lg:col-span-7 space-y-6">
              <div className="space-y-2">
                <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight [text-wrap:balance]">
                  Universal CSV Analytics & Autonomous Data Science
                </h1>
                <p className="text-sm sm:text-base text-slate-600 max-w-2xl leading-relaxed">
                  Load any single or multi-table CSV, inspect schemas and correlations instantly in-browser, or ask complex natural-language questions.
                </p>
              </div>

              <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                  {(
                    [
                      ['upload', 'Upload Files'],
                      ['paste', 'Paste Raw CSV'],
                      ['gcs', 'Cloud Storage URI'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      onClick={() => setIngestTab(id)}
                      className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        ingestTab === id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {ingestTab === 'upload' && (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors cursor-pointer ${
                      dragOver
                        ? 'border-blue-600 bg-blue-50/50'
                        : 'border-slate-300 hover:border-slate-400 bg-slate-50/40'
                    }`}
                  >
                    {status === 'uploading' ? (
                      <div className="space-y-2">
                        <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin mx-auto" />
                        <p className="text-sm font-medium text-slate-700">
                          Parsing and staging dataset...
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <Upload className="w-7 h-7 text-slate-400 mx-auto" />
                        <p className="text-sm font-semibold text-slate-800">
                          Drop CSV, TSV, or TXT files here, or click to browse
                        </p>
                        <p className="text-xs text-slate-500">
                          Up to 5 MB per file inline · Multiple relational CSVs supported · Auto-detects delimiters, encodings & currency formats
                        </p>
                      </div>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.tsv,.txt,.dat,text/csv,text/tab-separated-values"
                      multiple
                      className="hidden"
                      onChange={(e) => e.target.files && addFiles(e.target.files)}
                    />
                  </div>
                )}

                {ingestTab === 'paste' && (
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <label className="text-xs font-medium text-slate-600 shrink-0">
                        Table name:
                      </label>
                      <input
                        type="text"
                        value={pasteName}
                        onChange={(e) => setPasteName(e.target.value)}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 outline-none focus:border-blue-600 font-mono w-56"
                      />
                    </div>
                    <textarea
                      value={pasteContent}
                      onChange={(e) => setPasteContent(e.target.value)}
                      rows={7}
                      placeholder="Paste comma, semicolon, tab, or pipe-delimited tabular data here..."
                      className="w-full rounded-lg border border-slate-200 p-3 text-xs font-mono outline-none focus:border-blue-600"
                    />
                    <button
                      onClick={addPastedCsv}
                      disabled={!pasteContent.trim()}
                      className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 cursor-pointer"
                    >
                      Load Pasted Table
                    </button>
                  </div>
                )}

                {ingestTab === 'gcs' && (
                  <div className="space-y-3">
                    <label className="text-xs font-medium text-slate-700 block">
                      Google Cloud Storage URI (for datasets larger than 5 MB)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={gcsInput}
                        onChange={(e) => setGcsInput(e.target.value)}
                        placeholder="gs://bucket-name/path/to/dataset.csv"
                        className="flex-1 px-3.5 py-2 text-xs font-mono rounded-lg border border-slate-200 outline-none focus:border-blue-600"
                      />
                      <button
                        onClick={() => {
                          addGcsUriFile(gcsInput);
                          setGcsInput('');
                        }}
                        disabled={!gcsInput.trim()}
                        className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Attach URI
                      </button>
                    </div>
                  </div>
                )}

                {/* Quick Sample Datasets */}
                <div className="pt-4 border-t border-slate-100">
                  <div className="text-xs font-semibold text-slate-700 mb-2.5">
                    Or launch immediately with a sample dataset
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {samplePresets.map((preset) => (
                      <button
                        key={preset.id}
                        onClick={() => loadSamplePreset(preset)}
                        className="text-left rounded-lg border border-slate-200 p-3.5 hover:border-blue-600 hover:bg-blue-50/20 transition-colors cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-slate-900">
                          {preset.name}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-1">
                          {preset.subtitle}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            </div>

            {/* Right Capabilities Overview */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <h2 className="text-sm font-semibold text-slate-900">
                Built for Every CSV & Analytical Question
              </h2>
              <div className="divide-y divide-slate-100 text-xs sm:text-sm">
                <div className="py-3 first:pt-0">
                  <div className="font-semibold text-slate-900">
                    01. Resilient Universal Ingestion
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Auto-detects comma, semicolon, tab, or pipe delimiters, strips BOM/metadata headers, normalizes currency ($1,234.50) and accounting negatives, and parses mixed date formats.
                  </p>
                </div>
                <div className="py-3">
                  <div className="font-semibold text-slate-900">
                    02. Instant Local Explorer & Pivot Studio
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Filter, sort, audit column completeness, inspect Pearson correlation heatmaps, and build interactive charts locally with zero latency.
                  </p>
                </div>
                <div className="py-3">
                  <div className="font-semibold text-slate-900">
                    03. Autonomous Python & ML Execution
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Ask any query — cohort analysis, multi-CSV relational joins, anomaly audits, regression drivers, or forecasts — answered from verified Pandas & scikit-learn runs.
                  </p>
                </div>
                <div className="py-3 last:pb-0">
                  <div className="font-semibold text-slate-900">
                    04. Executive Exports
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Export decision-ready A4 PDFs, Markdown summaries, JSON payloads, and filtered or aggregated CSV tables in one click.
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* ── Active Single-Page Pro Workbench ── */
          <div className="flex flex-col lg:flex-row gap-6 items-start">
            {/* Left Sticky Control & Analyst Sidebar */}
            <aside className="w-full lg:w-[390px] xl:w-[420px] shrink-0 lg:sticky lg:top-20 space-y-4">
              {/* Loaded Files Registry */}
              <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">
                    Loaded Tables ({files.length})
                  </span>
                  <button
                    onClick={() => addMoreFileInputRef.current?.click()}
                    disabled={status === 'running' || status === 'uploading'}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-40 cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    Add CSV
                  </button>
                  <input
                    ref={addMoreFileInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt,.dat,text/csv"
                    multiple
                    className="hidden"
                    onChange={(e) => e.target.files && addFiles(e.target.files)}
                  />
                </div>

                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {files.map((f) => {
                    const parsed = workspaceProfile.tables.find(
                      (t) => t.fileName === f.name,
                    );
                    return (
                      <div
                        key={f.name}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200/80 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 truncate flex items-center gap-1.5">
                            {f.isGcsUri ? (
                              <Database className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            ) : (
                              <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="truncate">{f.name}</span>
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                            {parsed
                              ? `${parsed.rowCount.toLocaleString()} rows · ${parsed.columnCount} cols`
                              : f.gsUri || 'Remote GCS'}
                          </div>
                        </div>
                        <button
                          onClick={() => removeFile(f.name)}
                          disabled={status === 'running'}
                          className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer shrink-0"
                          title="Remove file"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Query Composer + Analysis Mode */}
              <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-800">
                    Analysis Query
                  </label>
                  <span className="text-[11px] text-slate-400 font-mono">
                    {environmentId ? 'Follow-up ready' : 'New session'}
                  </span>
                </div>

                {/* Mode Segmented Control */}
                <div
                  className="grid grid-cols-5 gap-1 p-1 bg-slate-100 rounded-lg"
                  title={MODE_OPTIONS.find((m) => m.id === analysisMode)?.hint}
                >
                  {MODE_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={status === 'running'}
                      onClick={() => setAnalysisMode(m.id)}
                      className={`py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        analysisMode === m.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <textarea
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canRun) {
                      e.preventDefault();
                      runAnalysis();
                    }
                  }}
                  disabled={status === 'running'}
                  rows={3}
                  placeholder="Ask any question about your CSV data (trends, joins, drivers, anomalies, forecasts)..."
                  className="w-full resize-none rounded-lg border border-slate-200 px-3 py-2.5 text-xs sm:text-sm outline-none focus:border-blue-600 bg-slate-50 focus:bg-white transition-colors disabled:opacity-60"
                />

                <div className="flex items-center gap-2">
                  {status === 'running' ? (
                    <button
                      onClick={stopAnalysis}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Stop Execution
                    </button>
                  ) : (
                    <button
                      onClick={() => runAnalysis()}
                      disabled={!canRun}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {environmentId ? 'Run Follow-Up Query' : 'Run Analysis'}
                    </button>
                  )}
                </div>

                {status === 'running' && (
                  <div className="flex items-center gap-2 text-xs text-slate-600 pt-1">
                    <span className="h-2 w-2 rounded-full bg-blue-600 animate-pulse shrink-0" />
                    <span className="truncate">{stage || 'Analyzing...'}</span>
                  </div>
                )}

                {/* Schema-Aware Quick Prompts */}
                {status !== 'running' && smartQuestions.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500">
                      Suggested for this dataset
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {smartQuestions.slice(0, 4).map((q) => (
                        <button
                          key={q}
                          onClick={() => runAnalysis(q)}
                          className="w-full text-left px-2.5 py-1.5 rounded-md text-[11px] text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200/60 transition-colors line-clamp-2 cursor-pointer"
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* Analyst Thread & Execution Log */}
              <section className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col max-h-[380px]">
                <div className="p-1.5 border-b border-slate-200 bg-slate-50 flex items-center gap-1">
                  <button
                    onClick={() => setSidebarTab('chat')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      sidebarTab === 'chat'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Answers ({chatMessages.filter((m) => m.role === 'assistant').length})
                  </button>
                  <button
                    onClick={() => setSidebarTab('activity')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      sidebarTab === 'activity'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Python Log ({logs.length})
                  </button>
                </div>

                <div
                  ref={activityScrollRef}
                  className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs"
                >
                  {sidebarTab === 'chat' ? (
                    chatMessages.length === 0 ? (
                      <p className="text-slate-400 text-center py-6">
                        Ask a question above or explore your CSV immediately on the right.
                      </p>
                    ) : (
                      chatMessages.map((msg) => {
                        if (msg.role === 'user') {
                          return (
                            <div
                              key={msg.id}
                              className="bg-slate-100 rounded-lg px-3 py-2 text-slate-800 font-medium"
                            >
                              {msg.text}
                            </div>
                          );
                        }
                        const isActive = viewedMessageId === msg.id;
                        return (
                          <div
                            key={msg.id}
                            onClick={() => msg.report && selectMessage(msg.id)}
                            className={`rounded-lg border p-3 space-y-2 transition-colors ${
                              msg.report ? 'cursor-pointer' : ''
                            } ${
                              isActive
                                ? 'border-blue-300 bg-blue-50/30'
                                : 'border-slate-200 bg-white hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span className="font-semibold text-slate-700">Analyst</span>
                              {msg.report && (
                                <span className={isActive ? 'text-blue-600 font-medium' : ''}>
                                  {isActive ? 'Showing on canvas' : 'Click to view'}
                                </span>
                              )}
                            </div>
                            {msg.text ? (
                              <FormattedMarkdown content={msg.text} className="text-xs" />
                            ) : msg.status === 'running' ? (
                              <div className="text-slate-500 font-mono">
                                {msg.stage || 'Running Python analysis...'}
                              </div>
                            ) : msg.report?.executive_summary ? (
                              <p className="text-slate-700 leading-relaxed">
                                {msg.report.executive_summary}
                              </p>
                            ) : null}
                          </div>
                        );
                      })
                    )
                  ) : logs.length === 0 ? (
                    <p className="text-slate-400 text-center py-6">
                      Python sandbox executions and output logs appear here during runs.
                    </p>
                  ) : (
                    logs.map((log) => <ActivityLogRow key={log.id} log={log} />)
                  )}
                </div>
              </section>
            </aside>

            {/* Right Main Canvas */}
            <div className="flex-1 w-full min-w-0">
              {activeWorkspaceTab === 'explorer' && (
                <DataExplorer tables={workspaceProfile.tables} />
              )}

              {activeWorkspaceTab === 'schema' && (
                <SchemaProfiler
                  profile={workspaceProfile}
                  onAskQuestion={(q) => runAnalysis(q)}
                />
              )}

              {activeWorkspaceTab === 'studio' && (
                <InteractiveStudio
                  profile={workspaceProfile}
                  onAskQuestion={(q) => runAnalysis(q)}
                />
              )}

              {activeWorkspaceTab === 'report' && (
                <>
                  {status === 'running' && !report ? (
                    <div className="rounded-xl border border-slate-200 bg-white p-10 space-y-6">
                      <div className="space-y-2">
                        <div className="text-xs font-mono text-blue-600">
                          {stage || 'Executing analysis...'}
                        </div>
                        <h2 className="text-lg font-semibold text-slate-900">
                          Analyzing {datasetName}
                        </h2>
                        <p className="text-sm text-slate-500">
                          The sandboxed Python agent is profiling columns, computing exact Pandas aggregations, and rendering charts. Meanwhile, you can browse Data Explorer, Schema & Quality, or Interactive Studio in the top bar.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="h-24 rounded-lg bg-slate-100 animate-pulse" />
                        <div className="h-24 rounded-lg bg-slate-100 animate-pulse" />
                        <div className="h-24 rounded-lg bg-slate-100 animate-pulse" />
                      </div>
                      <div className="h-64 rounded-lg bg-slate-100 animate-pulse" />
                    </div>
                  ) : report ? (
                    <ReportDashboard
                      report={report}
                      onSaveReport={handleSaveReport}
                      isSaved={savedReportKeys.has(activeReportKey)}
                    />
                  ) : (
                    <PreAnalysisOverview
                      profile={workspaceProfile}
                      smartQuestions={smartQuestions}
                      onRunQuestion={(q) => runAnalysis(q)}
                      onSwitchTab={setActiveWorkspaceTab}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

const PreAnalysisOverview: React.FC<{
  profile: ReturnType<typeof buildWorkspaceProfile>;
  smartQuestions: string[];
  onRunQuestion: (q: string) => void;
  onSwitchTab: (tab: WorkspaceTab) => void;
}> = ({ profile, smartQuestions, onRunQuestion, onSwitchTab }) => {
  const firstTable = profile.tables[0];

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Dataset Staged & Profiled Locally
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              {profile.tables.length} table(s) · {profile.totalRows.toLocaleString()} total rows ·{' '}
              {profile.totalColumns} columns
              {profile.joinKeys.length > 0 &&
                ` · ${profile.joinKeys.length} join key(s) detected`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onSwitchTab('explorer')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Inspect Spreadsheet
            </button>
            <button
              onClick={() => onSwitchTab('studio')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Open Pivot Studio
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
          {smartQuestions.map((q) => (
            <button
              key={q}
              onClick={() => onRunQuestion(q)}
              className="text-left rounded-lg border border-slate-200 p-4 hover:border-blue-600 hover:bg-blue-50/20 transition-colors cursor-pointer"
            >
              <div className="text-xs font-medium text-blue-600 mb-1">
                Run AI Analysis →
              </div>
              <div className="text-xs sm:text-sm font-medium text-slate-800 leading-snug">
                {q}
              </div>
            </button>
          ))}
        </div>
      </section>

      {firstTable && (
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">
              Quick Preview: {firstTable.tableName} (first 8 rows)
            </span>
            <button
              onClick={() => onSwitchTab('schema')}
              className="text-xs font-medium text-blue-600 hover:underline cursor-pointer"
            >
              Full Schema & Correlations →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                <tr>
                  {firstTable.headers.slice(0, 10).map((h) => (
                    <th key={h} className="px-4 py-2 text-left font-semibold whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {firstTable.rows.slice(0, 8).map((row, ri) => (
                  <tr key={ri} className="hover:bg-slate-50">
                    {row.slice(0, 10).map((cell, ci) => (
                      <td
                        key={ci}
                        className="px-4 py-2 whitespace-nowrap text-slate-700 max-w-[180px] truncate"
                      >
                        {cell || <span className="text-slate-300">—</span>}
                      </td>
                    ))}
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

const SavedHistoryView: React.FC<{
  savedReports: SavedReport[];
  onLoadReport: (report: AnalysisReport) => void;
  onDelete: (id: string) => void;
}> = ({ savedReports, onLoadReport, onDelete }) => {
  if (savedReports.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center space-y-2">
        <Bookmark className="w-6 h-6 text-slate-300 mx-auto" />
        <h3 className="text-sm font-semibold text-slate-800">No Saved Reports Yet</h3>
        <p className="text-xs text-slate-500 max-w-md mx-auto">
          Run any analysis and click Save on the report header to bookmark findings locally for future comparison.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {savedReports.map((item) => (
        <div
          key={item.id}
          className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-1.5">
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <span className="font-medium text-slate-700">{item.report.dataset_name}</span>
              {item.report.generated_at && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{item.report.generated_at}</span>
                </>
              )}
            </div>
            <h3 className="text-sm font-semibold text-slate-900 line-clamp-2">
              {item.report.title}
            </h3>
            <p className="text-xs text-slate-600 line-clamp-2">{item.report.question}</p>
          </div>
          <div className="flex items-center justify-between pt-3 border-t border-slate-100">
            <button
              onClick={() => onLoadReport(item.report)}
              className="text-xs font-medium text-blue-600 hover:underline cursor-pointer"
            >
              Open Report →
            </button>
            <button
              onClick={() => onDelete(item.id)}
              className="text-xs text-slate-400 hover:text-red-600 cursor-pointer"
            >
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

const ActivityLogRow: React.FC<{ log: ActivityLog }> = ({ log }) => {
  const [open, setOpen] = useState(false);

  if (log.type === 'thinking' || log.type === 'text') {
    return (
      <div className={`text-xs ${log.type === 'thinking' ? 'text-slate-500 italic' : 'text-slate-700'}`}>
        <FormattedMarkdown content={log.content || ''} />
      </div>
    );
  }

  if (log.type === 'tool_call') {
    const args = (log.args || {}) as Record<string, any>;
    const cmd = args.command || args.code || args.content || '';
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50">
        <button
          onClick={() => setOpen((o) => !o)}
          className="w-full px-3 py-2 flex items-center justify-between text-left font-mono text-[11px] text-slate-700 cursor-pointer"
        >
          <span className="truncate">{log.name || 'python'}</span>
          <span className="text-slate-400">{open ? 'Hide' : 'Code'}</span>
        </button>
        {open && (
          <pre className="border-t border-slate-200 p-2.5 font-mono text-[10px] overflow-x-auto max-h-52 text-slate-700">
            {cmd ? String(cmd) : JSON.stringify(args, null, 2)}
          </pre>
        )}
      </div>
    );
  }

  if (log.type === 'tool_result') {
    return (
      <div className="rounded-lg border border-slate-200 bg-white">
        <button
          onClick={() => setOpen((o) => !o)}
          className="w-full px-3 py-1.5 flex items-center justify-between text-left text-[11px] text-slate-600 cursor-pointer"
        >
          <span>Output{log.name ? ` · ${log.name}` : ''}</span>
          <span className="text-slate-400">{open ? 'Hide' : 'View'}</span>
        </button>
        {open && (
          <pre className="border-t border-slate-200 p-2.5 font-mono text-[10px] overflow-auto max-h-48 text-slate-600">
            {log.result}
          </pre>
        )}
      </div>
    );
  }

  if (log.type === 'error') {
    return (
      <div className="text-xs text-red-700 font-medium flex items-center gap-1.5">
        <Check className="hidden" />
        <span>Error: {log.content}</span>
      </div>
    );
  }

  return <div className="text-[11px] text-slate-500">{log.content}</div>;
};

export default App;
