import dotenv from "dotenv";
// Load local environment overrides (.env.local takes precedence over .env).
// In hosted environments (e.g. AI Studio) the API key is injected directly,
// so a missing file here is fine.
dotenv.config({ path: [".env.local", ".env"] });

import express from "express";
import path from "path";
import {
  parseAndProfileCsv,
  type ParsedTable,
} from "./server/lib/dataEngine.ts";
import { runFreeGeminiAnalysis } from "./server/lib/freeGeminiAnalyst.ts";
import {
  enrichReportWithGemini,
  needsNarrativeEnrichment,
} from "./server/lib/reportSynthesizer.ts";
import {
  buildGcsObjectMediaUrl,
  isBucketAllowed,
  isBucketProxyAllowed,
  parseAllowedBuckets,
  parseGcsUri,
  type GcsObjectRef,
} from "./server/lib/gcsSources.ts";
import fs from "fs";
import crypto from "crypto";
import multer from "multer";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

const ENV_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const GEN_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function getClientId(req: express.Request): string | null {
  const raw = req.headers["x-client-id"];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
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

const HOST_HEADER_RE = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;
const UNSAFE_FILE_NAME_CHARS_RE = /[^a-zA-Z0-9._-]/g;
const FALLBACK_DATASET_FILE_NAME = "dataset.csv";
const GCS_FETCH_FAILED_ERROR = "Failed to fetch object from Cloud Storage.";
/** Upper bound for objects served by /api/download-file (bytes). */
const MAX_PROXIED_OBJECT_BYTES = 200 * 1024 * 1024;

/**
 * Fetches an access token for the service account this server runs as.
 *
 * SECURITY: the token is only ever used server-side (see /api/download-file).
 * It must never be written into sandbox files, prompts, or the sandbox
 * network allowlist (b/575856796).
 */
async function getGcpAccessToken(): Promise<string | null> {
  try {
    const res = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
      },
    );
    if (res.ok) {
      const data: any = await res.json();
      return data.access_token || null;
    }
  } catch (err) {
    console.warn(
      "[getGcpAccessToken] Could not fetch token from metadata server:",
      err,
    );
  }
  return null;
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

/** Reduces a user-supplied file name to a safe, non-empty sandbox basename. */
function sanitizeFileName(name: string): string {
  const base = path.posix.basename(name).replace(UNSAFE_FILE_NAME_CHARS_RE, "_");
  return base === "" || base === "." || base === ".."
    ? FALLBACK_DATASET_FILE_NAME
    : base;
}

/**
 * Returns the public base URL of this server for the sandbox download proxy.
 *
 * `PUBLIC_SERVER_URL` wins when configured. Otherwise the value is derived
 * from request headers but only if they have a strictly conventional shape;
 * anything else yields `null` and the sandbox falls back to anonymous GCS
 * downloads.
 */
function getPublicServerUrl(req: express.Request): string | null {
  const configured = (process.env.PUBLIC_SERVER_URL || process.env.APP_URL || "").trim();
  if (configured) return configured.replace(/\/+$/, "");

  const forwardedProto = req.headers["x-forwarded-proto"];
  const protocol =
    typeof forwardedProto === "string" ? forwardedProto.split(",")[0].trim() : "http";
  const host = req.headers.host;
  if (
    (protocol !== "http" && protocol !== "https") ||
    typeof host !== "string" ||
    !HOST_HEADER_RE.test(host)
  ) {
    return null;
  }
  return `${protocol}://${host}`;
}

function cleanUpOldGenerations() {
  const outputDir = path.join(process.cwd(), "output");
  if (!fs.existsSync(outputDir)) return;

  const maxAgeMs = 24 * 60 * 60 * 1000; // 24 hours threshold
  const now = Date.now();

  try {
    const items = fs.readdirSync(outputDir);
    for (const item of items) {
      if (item.startsWith(".")) continue; // ignore hidden items
      const itemPath = path.join(outputDir, item);
      const stats = fs.statSync(itemPath);

      if (stats.isDirectory()) {
        const age = now - stats.mtimeMs;
        if (age > maxAgeMs) {
          console.log(
            `[cleanup] Directory ${item} is older than 24 hours (${Math.round(age / 1000 / 60 / 60)} hrs). Deleting to prevent storage bloat.`,
          );
          try {
            fs.rmSync(itemPath, { recursive: true, force: true });
            const zipPath = `${itemPath}.zip`;
            if (fs.existsSync(zipPath)) {
              fs.unlinkSync(zipPath);
            }
          } catch (itemErr) {
            console.error(`[cleanup] Failed to delete ${itemPath}:`, itemErr);
          }
        }
      }
    }
  } catch (err) {
    console.error("[cleanup] Error cleaning up old generations:", err);
  }
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 2);
  const PORT = Number(process.env.PORT) || 3000;

  // Run initial cleanup on startup
  cleanUpOldGenerations();

  app.use(express.json({ limit: "50mb" }));
  app.get("/output/:runId/charts/:chartFile", (req, res) => {
    const runId = String(req.params.runId || "");
    const chartFile = String(req.params.chartFile || "");
    if (
      !/^gen-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId) ||
      !/^[A-Za-z0-9_.-]+\.(?:png|jpe?g)$/i.test(chartFile) ||
      chartFile.includes("..")
    ) {
      return res.status(404).end();
    }
    const root = path.resolve(process.cwd(), "output");
    const target = path.resolve(root, runId, "charts", chartFile);
    if (!target.startsWith(root + path.sep) || !fs.existsSync(target)) {
      return res.status(404).end();
    }
    const st = fs.lstatSync(target);
    if (!st.isFile()) {
      return res.status(404).end();
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader(
      "Content-Type",
      chartFile.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
    );
    return res.send(fs.readFileSync(target));
  });

  // API routes FIRST
  const handleCancelGeneration = (
    req: express.Request,
    res: express.Response,
    generationId: unknown,
    label: string,
  ) => {
    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(401).json({ error: "Missing or invalid x-client-id header." });
    }
    if (typeof generationId !== "string" || !GEN_ID_RE.test(generationId)) {
      return res.status(404).json({ error: "Not found or already completed" });
    }
    const entry = activeGenerations.get(generationId);
    if (!entry) {
      return res.status(404).json({ error: "Not found or already completed" });
    }
    if (entry.clientId !== clientId) {
      return res.status(401).json({ error: "Unauthorized: generation belongs to another client." });
    }
    console.log(`[${label}] Human requested abort for ${generationId}`);
    entry.controller.abort();
    activeGenerations.delete(generationId);
    return res.json({ success: true });
  };

  app.post("/api/abort/:generationId", (req, res) => {
    handleCancelGeneration(req, res, req.params.generationId, "abort");
  });

  app.post("/api/cancel-show", (req, res) => {
    handleCancelGeneration(req, res, req.body?.generationId, "cancel-show");
  });

  const QUOTA_CACHE_FILE = path.join(
    process.cwd(),
    "output",
    "quota_cache.json",
  );
  const DEFAULT_QUOTA_LIMIT = 999999;

  function getQuotaLimit(): number {
    const limitStr = process.env.DAILY_QUOTA_LIMIT;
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

  let isFirebaseAdminInitialized = false;

  function ensureFirebaseAdmin() {
    // Firebase is disabled
  }

  async function getUserHash(req: express.Request): Promise<string | null> {
    // Fallback during local development or unauthenticated preview testing
    return "dev-user-hash";
  }

  function getQuotaCount(userHash: string | null): number {
    if (!userHash) return 0;
    try {
      const outputDir = path.dirname(QUOTA_CACHE_FILE);
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      if (fs.existsSync(QUOTA_CACHE_FILE)) {
        const data = fs.readFileSync(QUOTA_CACHE_FILE, "utf-8");
        const cache = JSON.parse(data);
        const cacheKey = `${getTodayStr()}_${userHash}`;
        return cache[cacheKey] || 0;
      }
    } catch (err) {
      console.error("Error reading quota cache:", err);
    }
    return 0;
  }

  function incrementQuotaCount(userHash: string | null): void {
    if (!userHash) return;
    try {
      const outputDir = path.dirname(QUOTA_CACHE_FILE);
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      let cache: Record<string, number> = {};
      if (fs.existsSync(QUOTA_CACHE_FILE)) {
        try {
          const data = fs.readFileSync(QUOTA_CACHE_FILE, "utf-8");
          cache = JSON.parse(data);
        } catch (e) {
          console.error("Error parsing quota file cache on increment:", e);
        }
      }
      const cacheKey = `${getTodayStr()}_${userHash}`;
      cache[cacheKey] = (cache[cacheKey] || 0) + 1;
      fs.writeFileSync(
        QUOTA_CACHE_FILE,
        JSON.stringify(cache, null, 2),
        "utf-8",
      );
    } catch (err) {
      console.error("Error incrementing quota cache:", err);
    }
  }

  app.get("/api/quota", async (req, res) => {
    if (process.env.NODE_ENV !== "production") {
      return res.json({ used: 0, limit: 999999 });
    }
    const userHash = await getUserHash(req);
    const limit = getQuotaLimit();
    if (!userHash) {
      return res.json({ used: 0, limit });
    }
    const count = getQuotaCount(userHash);
    return res.json({ used: count, limit });
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB limit
  });

  const uploadSingle = upload.single("file");

  app.post(
    "/api/upload",
    (req, res, next) => {
      uploadSingle(req, res, (err) => {
        if (err) {
          if (err instanceof multer.MulterError) {
            if (err.code === "LIMIT_FILE_SIZE") {
              return res
                .status(400)
                .json({
                  error: "File is too large. The maximum allowed size is 50MB.",
                });
            }
            return res
              .status(400)
              .json({ error: `Upload error: ${err.message}` });
          }
          return res
            .status(500)
            .json({
              error: err.message || "An unknown error occurred during upload.",
            });
        }
        next();
      });
    },
    async (req, res) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: "No file uploaded" });
        }

        // Inline limit: 5 MB per file
        const MAX_INLINE_SIZE = 5 * 1024 * 1024; // 5 MB
        if (req.file.size > MAX_INLINE_SIZE) {
          return res.status(400).json({
            error: `File "${req.file.originalname}" is ${(req.file.size / (1024 * 1024)).toFixed(2)} MB, which exceeds the 5MB inline limit. For CSV files larger than 5MB, please use the "Paste a GCS URI" option.`,
          });
        }

        let content = req.file.buffer.toString("utf-8");
        if (content.charCodeAt(0) === 0xfeff) {
          content = content.slice(1);
        }
        const safeOriginalName = req.file.originalname.replace(
          /[^a-zA-Z0-9._-]/g,
          "_",
        );
        let gsUri: string | undefined = undefined;
        let url: string | undefined = undefined;

        try {
          const sessionId =
            typeof req.body?.sessionId === "string"
              ? req.body.sessionId.trim()
              : "default";
          const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
          const filename = `uploads/${sessionId}/${uniqueSuffix}-${safeOriginalName}`;

          // Firebase upload omitted
        } catch (gcsErr) {
          console.warn("[api/upload] Optional GCS upload omitted:", gcsErr);
        }

        console.log(
          `[api/upload] Processed inline CSV upload for ${safeOriginalName} (${req.file.size} bytes)`,
        );
        return res.json({
          name: req.file.originalname,
          content,
          size: req.file.size,
          gsUri,
          url,
        });
      } catch (err: any) {
        console.error("[api/upload] CSV upload failed:", err);
        res
          .status(500)
          .json({ error: `Upload failed: ${err.message || err}` });
      }
    },
  );

  async function deleteGcsFiles(files: any[]) {
    // Disabled
  }

  /**
   * Server-side download proxy used by `agent/download_gcs.py`.
   *
   * This endpoint is unauthenticated, so it only serves objects from buckets
   * explicitly allowlisted via `GCS_ALLOWED_BUCKETS`. The service-account
   * token stays in this process; upstream error bodies are not forwarded
   * because they reveal the service-account identity.
   */
  app.get("/api/download-file", async (req, res) => {
    const parsed = parseGcsUri(req.query.gsUri);
    if (!parsed.ok) {
      const errMsg = "error" in parsed ? parsed.error : "Invalid GCS URI.";
      return res.status(400).json({ error: errMsg });
    }
    const allowedBuckets = parseAllowedBuckets(process.env.GCS_ALLOWED_BUCKETS);
    if (!isBucketProxyAllowed(parsed.ref.bucket, allowedBuckets)) {
      return res
        .status(400)
        .json({ error: "Bucket is not allowlisted for server-side download." });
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
      return res.status(502).json({ error: GCS_FETCH_FAILED_ERROR });
    }
    if (!upstream.ok || !upstream.body) {
      return res
        .status(upstream.status === 404 ? 404 : 502)
        .json({ error: GCS_FETCH_FAILED_ERROR });
    }
    const contentLength = Number(upstream.headers.get("content-length"));
    if (contentLength > MAX_PROXIED_OBJECT_BYTES) {
      return res.status(413).json({ error: "Object is too large to proxy." });
    }
    res.setHeader("Content-Type", "application/octet-stream");
    if (contentLength > 0) res.setHeader("Content-Length", contentLength);
    Readable.fromWeb(upstream.body as WebReadableStream)
      .on("error", (err) => {
        console.error("[download-file] Upstream stream failed:", err);
        res.destroy(err);
      })
      .pipe(res);
  });

  app.post("/api/clear-files", async (req, res) => {
    return res.json({ success: true });
  });

  app.post("/api/analyze", async (req, res) => {
    // Run background cleanup whenever a new analysis is requested to optimize disk space
    cleanUpOldGenerations();

    const {
      question,
      files,
      datasetName = "Dataset",
      generationId,
      environmentId,
      analysisMode = "auto",
      schemaHints,
    } = req.body;

    if (!question || typeof question !== "string" || question.trim() === "") {
      return res
        .status(400)
        .json({ error: "Missing required field: question" });
    }

    const clientId = getClientId(req);
    if (!clientId) {
      return res.status(400).json({ error: "Missing or invalid x-client-id header." });
    }

    // Reusing the environment is sufficient. Do not chain to the prior
    // interaction because the report can be retrieved before that interaction
    // has formally completed in the hosted runtime.
    if (environmentId !== undefined && environmentId !== null && environmentId !== "") {
      if (typeof environmentId !== "string" || !isEnvironmentOwnedBy(environmentId, clientId)) {
        return res.status(401).json({ error: "Invalid or unauthorized environmentId." });
      }
    }
    if (
      typeof generationId === "string" &&
      GEN_ID_RE.test(generationId) &&
      activeGenerations.has(generationId) &&
      activeGenerations.get(generationId)?.clientId !== clientId
    ) {
      return res.status(409).json({ error: "Generation ID conflict." });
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
      return res.status(400).json({ error: "Provide at least one CSV file." });
    }

    console.log(`[analyze] Skipping daily quota tracking as requested.`);

    const effectiveDatasetName = datasetName;

    // SECURITY: validate every user-supplied gs:// URI at the API boundary.
    // Anything that is not a well-formed bucket/object pair is rejected here so
    // nothing downstream ever sees an unexpected shape (b/575856796).
    const allowedBuckets = parseAllowedBuckets(process.env.GCS_ALLOWED_BUCKETS);
    const gcsSources: Array<{ name: string; ref: GcsObjectRef }> = [];
    for (const file of uploadedFiles) {
      if (!file.gsUri) continue;
      const parsed = parseGcsUri(file.gsUri);
      if (!parsed.ok) {
        const errMsg = "error" in parsed ? parsed.error : "Invalid GCS URI.";
        return res
          .status(400)
          .json({ error: `Invalid GCS URI for "${file.name}": ${errMsg}` });
      }
      if (!isBucketAllowed(parsed.ref.bucket, allowedBuckets)) {
        return res.status(400).json({
          error: `GCS bucket "${parsed.ref.bucket}" is not permitted for "${file.name}".`,
        });
      }
      gcsSources.push({ name: file.name, ref: parsed.ref });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sendEvent = (event: any) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
    let reportDelivered = false;
    let streamFailed = false;
    const sendError = (message: string) => {
      streamFailed = true;
      sendEvent({ type: "error", message });
    };

    const heartbeatInterval = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`:\n\n`);
      }
    }, 15000);

    let isFinished = false;
    const abortController = new AbortController();

    if (typeof generationId === "string" && GEN_ID_RE.test(generationId) && clientId) {
      registerActiveGeneration(generationId, abortController, clientId);
    }

    req.on("aborted", () => {
      if (!isFinished) {
        abortController.abort();
      }
      clearInterval(heartbeatInterval);
    });
    req.on("close", () => {
      clearInterval(heartbeatInterval);
    });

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
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Vite middleware for development (with a robust fallback to dev middleware if dist/index.html is missing)
  const distPath = path.join(process.cwd(), "dist");
  const indexHtmlExists = fs.existsSync(path.join(distPath, "index.html"));

  if (process.env.NODE_ENV !== "production" || !indexHtmlExists) {
    if (process.env.NODE_ENV === "production") {
      console.warn(
        "Production mode enabled, but dist/index.html not found. Falling back to Vite dev server middleware to ensure app stays operational.",
      );
    }
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(["/server.cjs", "/server.cjs.map"], (_req: any, res: any) => res.status(404).end());
    app.use(express.static(distPath));
    // Express 5 format for catch-all (if using express 5) or Express 4. Let's use *all for v5 or * for v4.
    // We can use default express 4 catch-all
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const startListening = (port: number) => {
    const server = app
      .listen(port, "0.0.0.0", () => {
        console.log(`Server running on http://localhost:${port}`);
      })
      .on("error", (err: any) => {
        if (err.code === "EADDRINUSE") {
          console.log(`Port ${port} is in use, trying ${port + 1}...`);
          startListening(port + 1);
        } else {
          console.error(err);
        }
      });

    // Disable timeouts for long-running agent interactions
    server.setTimeout(0);
    server.requestTimeout = 0;
    server.headersTimeout = 0;
    server.keepAliveTimeout = 0;
  };

  startListening(PORT);
}

startServer();
