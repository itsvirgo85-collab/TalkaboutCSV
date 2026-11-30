/**
 * Cloudflare Workers entry for TalkaboutCSV ("DataLens Studio").
 *
 * This is a port of the Express server (server.ts) to the standard Web
 * Fetch API so the app can run on Cloudflare Workers (free tier, no card).
 * The Express server is untouched and keeps working via `npm run build` /
 * `npm start`; this entry reuses server/lib/*.ts unchanged.
 *
 * API surface is identical to server.ts: same paths, methods, request /
 * response shapes and SSE event formats.
 *
 * Workers-specific differences (see README section in wrangler.toml):
 * - Sessions (freeAnalysisSessions) and active generations live in
 *   in-memory Maps. A Worker isolate is not guaranteed to serve the next
 *   request, so a follow-up analysis may not find its session and the
 *   client will see "The previous analysis session has expired." and must
 *   start a fresh analysis. This is acceptable for the free tier.
 * - Quota is tracked in an in-memory Map instead of quota_cache.json, so
 *   counts reset when the isolate is recycled.
 * - There is no GCP metadata server on Workers, so the service-account
 *   access token is always null: /api/download-file and GCS fetches are
 *   always anonymous (public objects only). Buckets must still be
 *   allowlisted via GCS_ALLOWED_BUCKETS.
 * - The /output/:runId/charts/:chartFile route is dropped: nothing ever
 *   writes chart PNG/JPEG files (charts are in-memory SVG data URIs).
 * - GEMINI_API_KEY comes from the Worker environment only (wrangler
 *   secret). It is synced into process.env at the top of each request so
 *   server/lib/*.ts (which reads process.env.GEMINI_API_KEY) works
 *   unchanged. The key is never logged or returned to the client.
 */

import {
  parseAndProfileCsv,
  type ParsedTable,
} from "../server/lib/dataEngine.ts";
import { runFreeGeminiAnalysis } from "../server/lib/freeGeminiAnalyst.ts";
import {
  enrichReportWithGemini,
  needsNarrativeEnrichment,
} from "../server/lib/reportSynthesizer.ts";
import {
  buildGcsObjectMediaUrl,
  isBucketAllowed,
  isBucketProxyAllowed,
  parseAllowedBuckets,
  parseGcsUri,
  type GcsObjectRef,
} from "../server/lib/gcsSources.ts";

const ENV_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const GEN_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const HOST_HEADER_RE = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;
const UNSAFE_FILE_NAME_CHARS_RE = /[^a-zA-Z0-9._-]/g;
const FALLBACK_DATASET_FILE_NAME = "dataset.csv";
const GCS_FETCH_FAILED_ERROR = "Failed to fetch object from Cloud Storage.";
/** Upper bound for objects served by /api/download-file (bytes). */
const MAX_PROXIED_OBJECT_BYTES = 200 * 1024 * 1024;

/** Bindings provided by the Worker runtime (see wrangler.toml). */
export interface WorkerEnv {
  /** Set with `wrangler secret put GEMINI_API_KEY`. Never committed. */
  GEMINI_API_KEY?: string;
  /** Comma-separated bucket allowlist, e.g. "my-bucket,other-bucket". */
  GCS_ALLOWED_BUCKETS?: string;
  DAILY_QUOTA_LIMIT?: string;
  PUBLIC_SERVER_URL?: string;
  APP_URL?: string;
  NODE_ENV?: string;
  /** Static Assets binding (injected by wrangler for the ./dist directory). */
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

/** Minimal execution-context shape (only waitUntil is used). */
interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

function getClientId(request: Request): string | null {
  const raw = request.headers.get("x-client-id");
  if (!raw) return null;
  const trimmed = raw.trim();
  return CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

interface FreeSessionEntry {
  clientId: string;
  tables: ParsedTable[];
  turns: Array<{ question: string; summary: string }>;
}

const freeAnalysisSessions = new Map<string, FreeSessionEntry>();
function saveFreeSession(id: string, entry: FreeSessionEntry): void {
  if (freeAnalysisSessions.has(id)) {
    freeAnalysisSessions.delete(id);
  }
  freeAnalysisSessions.set(id, entry);
  if (freeAnalysisSessions.size > 100) {
    const oldest = freeAnalysisSessions.keys().next().value;
    if (oldest) freeAnalysisSessions.delete(oldest);
  }
}

function isEnvironmentOwnedBy(id: string | undefined, clientId: string | null): boolean {
  if (!id || id === "remote" || !ENV_ID_RE.test(id) || !clientId) return false;
  return freeAnalysisSessions.get(id)?.clientId === clientId;
}

interface ActiveGenerationEntry {
  controller: AbortController;
  clientId: string;
}

const activeGenerations = new Map<string, ActiveGenerationEntry>();
function registerActiveGeneration(
  generationId: string,
  controller: AbortController,
  clientId: string,
): void {
  if (activeGenerations.has(generationId)) {
    activeGenerations.delete(generationId);
  }
  activeGenerations.set(generationId, { controller, clientId });
  if (activeGenerations.size > 500) {
    const oldest = activeGenerations.keys().next().value;
    if (oldest) activeGenerations.delete(oldest);
  }
}

/** Reduces a user-supplied file name to a safe, non-empty basename. */
function sanitizeFileName(name: string): string {
  const base = name
    .split(/[\\/]/)
    .pop()
    ?.replace(UNSAFE_FILE_NAME_CHARS_RE, "_");
  return !base || base === "." || base === ".." ? FALLBACK_DATASET_FILE_NAME : base;
}

/**
 * Returns the public base URL of this Worker for the sandbox download proxy.
 *
 * `PUBLIC_SERVER_URL` wins when configured. Otherwise the value is derived
 * from request headers but only if they have a strictly conventional shape;
 * anything else yields `null` and the sandbox falls back to anonymous GCS
 * downloads.
 */
function getPublicServerUrl(request: Request, env: WorkerEnv): string | null {
  const configured = ((env.PUBLIC_SERVER_URL || env.APP_URL || "") as string).trim();
  if (configured) return configured.replace(/\/+$/, "");

  const url = new URL(request.url);
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const protocol = forwardedProto
    ? forwardedProto.split(",")[0].trim()
    : url.protocol.replace(":", "");
  const host = request.headers.get("host") || url.host;
  if (
    (protocol !== "http" && protocol !== "https") ||
    !HOST_HEADER_RE.test(host)
  ) {
    return null;
  }
  return `${protocol}://${host}`;
}

/**
 * Workers have no GCP metadata server, so there is no service-account token
 * to fetch. GCS access from a Worker is always anonymous (public objects
 * only); the bucket allowlist still applies.
 */
async function getGcpAccessToken(): Promise<string | null> {
  return null;
}

/** In-memory daily quota (replaces output/quota_cache.json on Express). */
const quotaCounts = new Map<string, number>();
const DEFAULT_QUOTA_LIMIT = 999999;

function getQuotaLimit(env: WorkerEnv): number {
  const limitStr = env.DAILY_QUOTA_LIMIT;
  if (limitStr) {
    const parsed = parseInt(limitStr, 10);
    if (!isNaN(parsed)) {
      return parsed;
    }
  }
  return DEFAULT_QUOTA_LIMIT;
}

function getTodayStr(): string {
  return new Date().toISOString().split("T")[0];
}

function getUserHash(): string | null {
  // Fallback during local development or unauthenticated preview testing
  return "dev-user-hash";
}

function getQuotaCount(userHash: string | null): number {
  if (!userHash) return 0;
  const cacheKey = `${getTodayStr()}_${userHash}`;
  return quotaCounts.get(cacheKey) || 0;
}

function incrementQuotaCount(userHash: string | null): void {
  if (!userHash) return;
  // Prune yesterday's entries so the map stays small across isolates.
  const today = getTodayStr();
  for (const key of quotaCounts.keys()) {
    if (!key.startsWith(today)) quotaCounts.delete(key);
  }
  const cacheKey = `${today}_${userHash}`;
  quotaCounts.set(cacheKey, (quotaCounts.get(cacheKey) || 0) + 1);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function handleCancelGeneration(
  request: Request,
  generationId: unknown,
  label: string,
): Response {
  const clientId = getClientId(request);
  if (!clientId) {
    return jsonResponse({ error: "Missing or invalid x-client-id header." }, 401);
  }
  if (typeof generationId !== "string" || !GEN_ID_RE.test(generationId)) {
    return jsonResponse({ error: "Not found or already completed" }, 404);
  }
  const entry = activeGenerations.get(generationId);
  if (!entry) {
    return jsonResponse({ error: "Not found or already completed" }, 404);
  }
  if (entry.clientId !== clientId) {
    return jsonResponse(
      { error: "Unauthorized: generation belongs to another client." },
      401,
    );
  }
  console.log(`[${label}] Human requested abort for ${generationId}`);
  entry.controller.abort();
  activeGenerations.delete(generationId);
  return jsonResponse({ success: true });
}

async function handleUpload(request: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch (err: any) {
    console.error("[api/upload] Failed to parse multipart body:", err);
    return jsonResponse(
      { error: `Upload failed: ${err?.message || err}` },
      500,
    );
  }

  const fileValue = form.get("file");
  if (!fileValue || typeof fileValue === "string") {
    return jsonResponse({ error: "No file uploaded" }, 400);
  }
  const file = fileValue as File;

  // Multer-equivalent limit: 50 MB per file.
  if (file.size > 50 * 1024 * 1024) {
    return jsonResponse(
      { error: "File is too large. The maximum allowed size is 50MB." },
      400,
    );
  }

  try {
    // Inline limit: 5 MB per file
    const MAX_INLINE_SIZE = 5 * 1024 * 1024; // 5 MB
    if (file.size > MAX_INLINE_SIZE) {
      return jsonResponse({
        error: `File "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(2)} MB, which exceeds the 5MB inline limit. For CSV files larger than 5MB, please use the "Paste a GCS URI" option.`,
      }, 400);
    }

    let content = new TextDecoder("utf-8").decode(await file.arrayBuffer());
    if (content.charCodeAt(0) === 0xfeff) {
      content = content.slice(1);
    }
    const safeOriginalName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");

    console.log(
      `[api/upload] Processed inline CSV upload for ${safeOriginalName} (${file.size} bytes)`,
    );
    return jsonResponse({
      name: file.name,
      content,
      size: file.size,
      gsUri: undefined,
      url: undefined,
    });
  } catch (err: any) {
    console.error("[api/upload] CSV upload failed:", err);
    return jsonResponse(
      { error: `Upload failed: ${err?.message || err}` },
      500,
    );
  }
}

/**
 * Server-side download proxy used by `agent/download_gcs.py`.
 *
 * This endpoint is unauthenticated, so it only serves objects from buckets
 * explicitly allowlisted via `GCS_ALLOWED_BUCKETS`. Upstream error bodies
 * are not forwarded because they reveal the service-account identity.
 * On Workers the fetch is always anonymous (no GCP metadata token).
 */
async function handleDownloadFile(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const parsed = parseGcsUri(url.searchParams.get("gsUri"));
  if (!parsed.ok) {
    const errMsg = "error" in parsed ? parsed.error : "Invalid GCS URI.";
    return jsonResponse({ error: errMsg }, 400);
  }
  const allowedBuckets = parseAllowedBuckets(env.GCS_ALLOWED_BUCKETS);
  if (!isBucketProxyAllowed(parsed.ref.bucket, allowedBuckets)) {
    return jsonResponse(
      { error: "Bucket is not allowlisted for server-side download." },
      400,
    );
  }
  const token = await getGcpAccessToken();
  let upstream: Response;
  try {
    upstream = await fetch(buildGcsObjectMediaUrl(parsed.ref), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      redirect: "error",
    });
  } catch (err) {
    console.error("[download-file] Upstream fetch failed:", err);
    return jsonResponse({ error: GCS_FETCH_FAILED_ERROR }, 502);
  }
  if (!upstream.ok || !upstream.body) {
    return jsonResponse(
      { error: GCS_FETCH_FAILED_ERROR },
      upstream.status === 404 ? 404 : 502,
    );
  }
  const contentLength = Number(upstream.headers.get("content-length"));
  if (contentLength > MAX_PROXIED_OBJECT_BYTES) {
    return jsonResponse({ error: "Object is too large to proxy." }, 413);
  }
  const headers = new Headers();
  headers.set("Content-Type", "application/octet-stream");
  if (contentLength > 0) headers.set("Content-Length", String(contentLength));
  return new Response(upstream.body, { status: 200, headers });
}

async function handleAnalyze(
  request: Request,
  env: WorkerEnv,
  ctx: WorkerContext,
): Promise<Response> {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Missing required field: question" }, 400);
  }

  const {
    question,
    files,
    datasetName = "Dataset",
    generationId,
    environmentId,
    analysisMode = "auto",
    schemaHints,
  } = body ?? {};

  if (!question || typeof question !== "string" || question.trim() === "") {
    return jsonResponse({ error: "Missing required field: question" }, 400);
  }

  const clientId = getClientId(request);
  if (!clientId) {
    return jsonResponse({ error: "Missing or invalid x-client-id header." }, 400);
  }

  // Reusing the environment is sufficient. Do not chain to the prior
  // interaction because the report can be retrieved before that interaction
  // has formally completed in the hosted runtime.
  if (environmentId !== undefined && environmentId !== null && environmentId !== "") {
    if (typeof environmentId !== "string" || !isEnvironmentOwnedBy(environmentId, clientId)) {
      return jsonResponse({ error: "Invalid or unauthorized environmentId." }, 401);
    }
  }
  if (
    typeof generationId === "string" &&
    GEN_ID_RE.test(generationId) &&
    activeGenerations.has(generationId) &&
    activeGenerations.get(generationId)?.clientId !== clientId
  ) {
    return jsonResponse({ error: "Generation ID conflict." }, 409);
  }
  const isFollowUp = !!environmentId;
  const uploadedFiles: Array<{ name: string; content?: string; gsUri?: string }> =
    Array.isArray(files)
      ? files.filter(
          (f: any) =>
            f &&
            typeof f.name === "string" &&
            ((typeof f.content === "string" && f.content.trim() !== "") ||
              (typeof f.gsUri === "string" && f.gsUri.trim() !== "")),
        )
      : [];
  if (!isFollowUp && uploadedFiles.length === 0) {
    return jsonResponse({ error: "Provide at least one CSV file." }, 400);
  }

  console.log(`[analyze] Skipping daily quota tracking as requested.`);

  const effectiveDatasetName = datasetName;

  // SECURITY: validate every user-supplied gs:// URI at the API boundary.
  // Anything that is not a well-formed bucket/object pair is rejected here so
  // nothing downstream ever sees an unexpected shape (b/575856796).
  const allowedBuckets = parseAllowedBuckets(env.GCS_ALLOWED_BUCKETS);
  const gcsSources: Array<{ name: string; ref: GcsObjectRef }> = [];
  for (const file of uploadedFiles) {
    if (!file.gsUri) continue;
    const parsed = parseGcsUri(file.gsUri);
    if (!parsed.ok) {
      const errMsg = "error" in parsed ? parsed.error : "Invalid GCS URI.";
      return jsonResponse(
        { error: `Invalid GCS URI for "${file.name}": ${errMsg}` },
        400,
      );
    }
    if (!isBucketAllowed(parsed.ref.bucket, allowedBuckets)) {
      return jsonResponse({
        error: `GCS bucket "${parsed.ref.bucket}" is not permitted for "${file.name}".`,
      }, 400);
    }
    gcsSources.push({ name: file.name, ref: parsed.ref });
  }

  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  const encoder = new TextEncoder();
  let streamClosed = false;

  const sendEvent = (event: any) => {
    if (streamClosed) return;
    writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)).catch(() => {
      streamClosed = true;
    });
  };
  let reportDelivered = false;
  let streamFailed = false;
  const sendError = (message: string) => {
    streamFailed = true;
    sendEvent({ type: "error", message });
  };

  const heartbeatInterval = setInterval(() => {
    if (streamClosed) return;
    writer.write(encoder.encode(`:\n\n`)).catch(() => {
      streamClosed = true;
    });
  }, 15000);

  let isFinished = false;
  const abortController = new AbortController();

  if (typeof generationId === "string" && GEN_ID_RE.test(generationId) && clientId) {
    registerActiveGeneration(generationId, abortController, clientId);
  }

  // Client disconnect aborts the generation (Express: req "aborted").
  request.signal.addEventListener("abort", () => {
    if (!isFinished) {
      abortController.abort();
    }
    clearInterval(heartbeatInterval);
  });

  const runAnalysis = async () => {
    try {
      if (!(process.env.GEMINI_API_KEY || "").trim()) {
        sendError(
          "GEMINI_API_KEY is not set. Please configure your free Gemini API key in Settings > Secrets.",
        );
        return;
      }

      let sessionTables: ParsedTable[] = [];
      let previousTurns: Array<{ question: string; summary: string }> = [];
      let activeEnvId =
        typeof environmentId === "string" && environmentId.trim()
          ? environmentId.trim()
          : `free-${crypto.randomUUID()}`;

      if (isFollowUp) {
        const existing = freeAnalysisSessions.get(activeEnvId);
        if (!existing || existing.clientId !== clientId) {
          sendError(
            "The previous analysis session has expired. Please upload or select your CSV files again to start a fresh session.",
          );
          return;
        }
        sessionTables = existing.tables;
        previousTurns = existing.turns;
        sendEvent({
          type: "info",
          message: "Continuing analysis with Gemini...",
        });
      } else {
        sendEvent({
          type: "info",
          message: "Parsing and profiling CSV tables...",
        });

        const parsedTables: ParsedTable[] = [];
        const gcsToken = gcsSources.length > 0 ? await getGcpAccessToken() : null;

        for (const file of uploadedFiles) {
          let csvText = file.content || "";
          if (!csvText && file.gsUri) {
            const parsedUri = parseGcsUri(file.gsUri);
            if (parsedUri.ok) {
              const proxyable = isBucketProxyAllowed(parsedUri.ref.bucket, allowedBuckets);
              const headers: Record<string, string> =
                proxyable && gcsToken ? { Authorization: `Bearer ${gcsToken}` } : {};
              const gcsRes = await fetch(buildGcsObjectMediaUrl(parsedUri.ref), {
                headers,
                signal: abortController.signal,
              });
              if (!gcsRes.ok) {
                throw new Error(
                  `Failed to download "${file.name}" from Cloud Storage (${gcsRes.status}).`,
                );
              }
              csvText = await gcsRes.text();
            }
          }

          if (csvText.trim()) {
            const parsed = parseAndProfileCsv(sanitizeFileName(file.name), csvText);
            if (parsed.rowCount > 0 || parsed.columnCount > 0) {
              parsedTables.push(parsed);
            }
          }
        }

        if (parsedTables.length === 0) {
          sendError("No readable CSV rows or headers were found in the uploaded files.");
          return;
        }

        sessionTables = parsedTables;
        saveFreeSession(activeEnvId, {
          clientId,
          tables: sessionTables,
          turns: [],
        });
      }

      sendEvent({ type: "session", environmentId: activeEnvId });

      const { report: initialReport, profilePayload } = await runFreeGeminiAnalysis({
        tables: sessionTables,
        question: question.trim(),
        datasetName: String(effectiveDatasetName || "Dataset"),
        analysisMode: String(analysisMode || "auto"),
        schemaHints: typeof schemaHints === "string" ? schemaHints : undefined,
        previousTurns,
        signal: abortController.signal,
        onEvent: (ev) => sendEvent(ev),
      });

      if (profilePayload) {
        sendEvent({ type: "profile_data", data: profilePayload });
      }

      let finalReport: any = initialReport;
      if (needsNarrativeEnrichment(finalReport)) {
        sendEvent({
          type: "info",
          message: "Refining executive summary...",
        });
        finalReport = await enrichReportWithGemini({
          report: finalReport,
          question: question.trim(),
          datasetName: String(effectiveDatasetName || "Dataset"),
          analysisMode: String(analysisMode || "auto"),
          profile: profilePayload,
        });
      }

      finalReport.analysis_mode = String(analysisMode || "auto");

      const currentSession = freeAnalysisSessions.get(activeEnvId);
      if (currentSession) {
        currentSession.turns.push({
          question: question.trim(),
          summary: String(finalReport.executive_summary || finalReport.direct_answer || "").slice(0, 600),
        });
      }

      reportDelivered = true;
      sendEvent({ type: "report_data", data: finalReport });
      sendEvent({ type: "status", status: "completed" });
    } catch (err: any) {
      if (err?.name === "AbortError") {
        console.log(`[analyze] Analysis aborted cleanly.`);
      } else {
        console.error(`[analyze] Error:`, err);
        sendError(err instanceof Error ? err.message : "Analysis failed.");
      }
    } finally {
      isFinished = true;
      clearInterval(heartbeatInterval);
      if (
        typeof generationId === "string" &&
        activeGenerations.get(generationId)?.controller === abortController
      ) {
        activeGenerations.delete(generationId);
      }
      if (!reportDelivered && !streamFailed && !abortController.signal.aborted) {
        sendError("Analysis ended before a report was produced.");
      }
      // Give pending writes a tick to flush before closing the stream.
      await new Promise((resolve) => setTimeout(resolve, 0));
      streamClosed = true;
      try {
        await writer.close();
      } catch {
        // Client already gone; nothing to do.
      }
    }
  };

  ctx.waitUntil(runAnalysis());

  return new Response(stream.readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    // Sync Worker bindings into process.env so server/lib/*.ts (which reads
    // process.env.GEMINI_API_KEY) works unchanged. With nodejs_compat
    // wrangler already populates process.env from bindings; this assignment
    // makes the dependency explicit and keeps local `wrangler dev` working
    // with .dev.vars. Values are never logged or returned to clients.
    for (const key of [
      "GEMINI_API_KEY",
      "GCS_ALLOWED_BUCKETS",
      "DAILY_QUOTA_LIMIT",
      "PUBLIC_SERVER_URL",
      "APP_URL",
      "NODE_ENV",
    ] as const) {
      const value = env[key];
      if (typeof value === "string" && value) {
        process.env[key] = value;
      }
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    // API routes first.
    if (request.method === "GET" && pathname === "/api/health") {
      return jsonResponse({ status: "ok" });
    }

    if (request.method === "GET" && pathname === "/api/quota") {
      const nodeEnv = env.NODE_ENV || process.env.NODE_ENV || "production";
      if (nodeEnv !== "production") {
        return jsonResponse({ used: 0, limit: 999999 });
      }
      const userHash = getUserHash();
      const limit = getQuotaLimit(env);
      if (!userHash) {
        return jsonResponse({ used: 0, limit });
      }
      const count = getQuotaCount(userHash);
      return jsonResponse({ used: count, limit });
    }

    if (request.method === "POST" && pathname === "/api/upload") {
      return handleUpload(request);
    }

    if (request.method === "GET" && pathname === "/api/download-file") {
      return handleDownloadFile(request, env);
    }

    if (request.method === "POST" && pathname === "/api/clear-files") {
      return jsonResponse({ success: true });
    }

    if (request.method === "POST" && pathname === "/api/analyze") {
      return handleAnalyze(request, env, ctx);
    }

    if (request.method === "POST" && pathname.startsWith("/api/abort/")) {
      const generationId = decodeURIComponent(pathname.slice("/api/abort/".length));
      return handleCancelGeneration(request, generationId, "abort");
    }

    if (request.method === "POST" && pathname === "/api/cancel-show") {
      let generationId: unknown;
      try {
        const body = await request.json();
        generationId = body?.generationId;
      } catch {
        generationId = undefined;
      }
      return handleCancelGeneration(request, generationId, "cancel-show");
    }

    // Never serve server bundles as static assets (Express 404s these too).
    if (
      pathname === "/server.cjs" ||
      pathname === "/server.cjs.map" ||
      pathname === "/worker.js"
    ) {
      return new Response("Not Found", { status: 404 });
    }

    // Everything else is a static asset; wrangler's SPA fallback serves
    // index.html for non-asset paths (see wrangler.toml).
    return env.ASSETS.fetch(request);
  },
};
