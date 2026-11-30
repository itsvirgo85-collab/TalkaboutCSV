import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionDeclaration,
  type GenerateContentResponse,
} from "@google/genai";
import {
  buildCompactSchemaSummary,
  executeDataQuery,
  executeStatisticalAnalysis,
  renderSvgChartDataUrl,
  type ChartSpec,
  type DataQueryArgs,
  type ParsedTable,
  type StatisticalAnalysisArgs,
} from "./dataEngine.ts";

const FREE_MODELS = ["gemini-4-hydrogen", "gemini-3.1-flash-lite"] as const;

export interface FreeAnalystEvent {
  type: "info" | "thinking" | "text" | "tool_call" | "tool_result";
  message?: string;
  text?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  result?: string;
}

export interface FreeAnalysisInput {
  tables: ParsedTable[];
  question: string;
  datasetName: string;
  analysisMode: string;
  schemaHints?: string;
  previousTurns?: Array<{ question: string; summary: string }>;
  signal?: AbortSignal;
  onEvent: (event: FreeAnalystEvent) => void;
}

function createFreeClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please add your free Gemini API key in Settings > Secrets.",
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The request was cancelled.", "AbortError"));
      return;
    }
    const id = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(new DOMException("The request was cancelled.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRetryableError(err: any): { retryable: boolean; status?: number; message: string } {
  const msg = String(err?.message || err || "Unknown Gemini API error");
  const status = typeof err?.status === "number" ? err.status : undefined;
  const lower = msg.toLowerCase();
  const is429 = status === 429 || lower.includes("429") || lower.includes("resource_exhausted") || lower.includes("rate limit");
  const is5xx = (status !== undefined && status >= 500) || lower.includes("503") || lower.includes("unavailable") || lower.includes("overloaded") || lower.includes("fetch failed");
  return { retryable: is429 || is5xx, status, message: msg };
}

function formatGeminiApiError(err: any): string {
  const msg = String(err?.message || err || "Gemini API request failed");
  const lower = msg.toLowerCase();
  if (lower.includes("api_key_invalid") || lower.includes("permission_denied") || lower.includes("403") || lower.includes("api key not valid")) {
    return `Gemini API authentication error (${msg}). Please check your Gemini API key in Settings > Secrets.`;
  }
  if (lower.includes("resource_exhausted") || lower.includes("429") || lower.includes("quota")) {
    return `Free Gemini API rate limit reached (${msg}). Please wait a moment and try again, or verify your API key in Settings > Secrets.`;
  }
  return msg;
}

const queryDatasetDeclaration: FunctionDeclaration = {
  name: "query_dataset",
  description:
    "Run an exact filter, join, group-by, date aggregation, or sorted row query across the loaded CSV tables. Optionally save the output as a named report table.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      table: {
        type: Type.STRING,
        description: "Name of the primary table to query (defaults to first table).",
      },
      join: {
        type: Type.OBJECT,
        description: "Optional relational join with a second loaded table.",
        properties: {
          rightTable: { type: Type.STRING },
          leftKey: { type: Type.STRING },
          rightKey: { type: Type.STRING },
          how: { type: Type.STRING, description: "inner or left" },
        },
        required: ["rightTable", "leftKey", "rightKey"],
      },
      filters: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            column: { type: Type.STRING },
            op: {
              type: Type.STRING,
              description: "eq, neq, gt, gte, lt, lte, contains, not_contains, empty, not_empty",
            },
            value: { type: Type.STRING },
          },
          required: ["column", "op"],
        },
      },
      groupBy: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      dateGranularity: {
        type: Type.STRING,
        description: "Optional bucket for grouped date columns: day, month, quarter, year",
      },
      aggregations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            column: { type: Type.STRING, description: "Column name or * for row count" },
            op: {
              type: Type.STRING,
              description: "sum, avg, min, max, count, count_distinct, median, std",
            },
            alias: { type: Type.STRING },
          },
          required: ["column", "op"],
        },
      },
      selectColumns: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      sortBy: { type: Type.STRING },
      sortDir: { type: Type.STRING, description: "asc or desc" },
      limit: { type: Type.INTEGER, description: "Max rows to return (1-50)" },
      saveAsTable: {
        type: Type.OBJECT,
        description: "If provided, adds this computed result to the final dashboard's Derived Tables.",
        properties: {
          title: { type: Type.STRING },
          caption: { type: Type.STRING },
        },
        required: ["title"],
      },
    },
  },
};

const statisticalAnalysisDeclaration: FunctionDeclaration = {
  name: "statistical_analysis",
  description:
    "Run statistical computations: Pearson correlations, linear regression trend/forecasting with R2/MAE/RMSE, IQR/Z-score anomaly detection, or Pareto 80/20 concentration.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      table: { type: Type.STRING },
      analysisType: {
        type: Type.STRING,
        description: "One of: correlations, trend_forecast, anomalies, pareto_segments",
      },
      metricColumn: { type: Type.STRING },
      dimensionColumn: { type: Type.STRING },
      dateColumn: { type: Type.STRING },
      forecastSteps: { type: Type.INTEGER },
    },
    required: ["analysisType"],
  },
};

const createChartDeclaration: FunctionDeclaration = {
  name: "create_chart",
  description:
    "Render a crisp dashboard chart visualization from verified aggregated numbers returned by queries or statistics.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      caption: { type: Type.STRING },
      chartType: {
        type: Type.STRING,
        description: "One of: bar, barh, line, area, scatter, donut",
      },
      xLabel: { type: Type.STRING },
      yLabel: { type: Type.STRING },
      labels: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "Category or time labels for bar, barh, line, area, or donut charts.",
      },
      values: {
        type: Type.ARRAY,
        items: { type: Type.NUMBER },
        description: "Numeric values matching labels.",
      },
      points: {
        type: Type.ARRAY,
        description: "XY points for scatter charts.",
        items: {
          type: Type.OBJECT,
          properties: {
            x: { type: Type.NUMBER },
            y: { type: Type.NUMBER },
            label: { type: Type.STRING },
          },
          required: ["x", "y"],
        },
      },
    },
    required: ["title", "chartType"],
  },
};

const finalizeReportDeclaration: FunctionDeclaration = {
  name: "finalize_report",
  description:
    "Submit the final verified analytical report answering the user's question.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      direct_answer: {
        type: Type.STRING,
        description: "Markdown directly answering the user's question with exact verified figures.",
      },
      executive_summary: {
        type: Type.STRING,
        description: "2-4 crisp sentences summarizing the key takeaways.",
      },
      insights: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            detail: { type: Type.STRING },
            metric: { type: Type.STRING },
            value: { type: Type.STRING },
          },
          required: ["title", "detail", "metric", "value"],
        },
      },
      recommendations: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      methodology: { type: Type.STRING },
      limitations: { type: Type.STRING },
    },
    required: [
      "title",
      "direct_answer",
      "executive_summary",
      "insights",
      "recommendations",
      "methodology",
    ],
  },
};

async function callGenerateContentWithRetry(
  ai: GoogleGenAI,
  contents: Content[],
  systemInstruction: string,
  tools: FunctionDeclaration[],
  signal?: AbortSignal,
): Promise<{ response: GenerateContentResponse; modelUsed: string }> {
  let lastErr: any = null;

  for (const model of FREE_MODELS) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal?.aborted) {
        throw new DOMException("The request was cancelled.", "AbortError");
      }
      try {
        const response = await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: tools }],
          },
        });
        return { response, modelUsed: model };
      } catch (err: any) {
        lastErr = err;
        if (signal?.aborted) {
          throw new DOMException("The request was cancelled.", "AbortError");
        }
        const { retryable, status, message } = isRetryableError(err);
        const isModelNotFound = status === 404 || message.toLowerCase().includes("not found");
        if (isModelNotFound) break; // try next free model
        if (!retryable || attempt === 3) {
          if (status === 429) break; // try secondary free model before failing
          throw err;
        }
        await waitWithAbort(attempt * 2000, signal);
      }
    }
  }

  throw lastErr || new Error("Gemini API call failed.");
}

export async function runFreeGeminiAnalysis(input: FreeAnalysisInput) {
  const {
    tables,
    question,
    datasetName,
    analysisMode,
    schemaHints,
    previousTurns,
    signal,
    onEvent,
  } = input;

  const ai = createFreeClient();
  const schemaSummary = buildCompactSchemaSummary(tables);

  const savedTables: Array<{
    title: string;
    columns: string[];
    rows: Array<Array<string | number | null>>;
    caption?: string;
  }> = [];

  const createdCharts: Array<{
    title: string;
    file: string;
    caption?: string;
    type: string;
    image: string;
  }> = [];

  const modeDirectiveMap: Record<string, string> = {
    auto: "Choose the most informative aggregations, comparisons, correlations, or trend metrics for the question.",
    deep_stats: "Prioritize distributions, correlations, medians/std, and statistical drivers.",
    forecast: "Prioritize time-series trend_forecast analysis with R2/MAE/RMSE and forward projections.",
    anomaly: "Prioritize IQR/Z-score anomaly detection, missingness/duplicate audit, and extreme rows.",
    executive: "Prioritize KPI totals, Pareto 80/20 segment concentration, top/bottom performers, and concrete actions.",
  };

  const systemInstruction = `You are a principal data scientist running inside DataLens Studio using the free Gemini API.
You have real data tools bound to the user's loaded CSV tables:
- query_dataset: run exact filters, multi-table joins, group-by aggregations, date bucketing, and save derived tables.
- statistical_analysis: compute exact Pearson correlations, linear regression trend/forecasts, IQR/Z-score anomalies, and Pareto 80/20 concentration.
- create_chart: render crisp SVG visualizations (bar, barh, line, area, scatter, donut) using verified numbers from your queries.
- finalize_report: submit the complete final report.

RULES:
1. NEVER fabricate or guess statistics. Run query_dataset and/or statistical_analysis to compute exact figures.
2. You may call multiple tools in parallel in a single turn to save API calls.
3. Always save at least 1 supporting table via query_dataset(saveAsTable) and render 1-3 relevant charts via create_chart when data supports it.
4. Once you have the verified numbers and charts, immediately call finalize_report with exact figures from the tool outputs.
5. Keep methodology honest: mention exact table/row counts and statistical methods used.`;

  const historyContext =
    previousTurns && previousTurns.length > 0
      ? `\nPREVIOUS CONVERSATION CONTEXT:\n${previousTurns
          .slice(-4)
          .map((t, i) => `${i + 1}. Q: ${t.question}\n   Summary: ${t.summary}`)
          .join("\n")}\n`
      : "";

  const userPrompt = `DATASET NAME: ${datasetName}
ANALYSIS MODE: ${analysisMode} — ${modeDirectiveMap[analysisMode] || modeDirectiveMap.auto}
${historyContext}
LOADED DATASET SCHEMA & SUMMARY PROFILE:
${JSON.stringify(schemaSummary)}
${schemaHints ? `\nADDITIONAL SCHEMA NOTES:\n${schemaHints.slice(0, 1500)}` : ""}

USER QUESTION:
${question}

Use query_dataset / statistical_analysis to compute exact answers, create_chart for 1-3 clear charts, and call finalize_report.`;

  const contents: Content[] = [{ role: "user", parts: [{ text: userPrompt }] }];
  const tools = [
    queryDatasetDeclaration,
    statisticalAnalysisDeclaration,
    createChartDeclaration,
    finalizeReportDeclaration,
  ];

  let finalizedPayload: any = null;
  let lastModelText = "";
  let modelUsed = FREE_MODELS[0] as string;

  const MAX_TURNS = 6;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    if (signal?.aborted) {
      throw new DOMException("The request was cancelled.", "AbortError");
    }

    onEvent({
      type: "info",
      message:
        turn === 0
          ? "Analyzing dataset schema with Gemini..."
          : "Synthesizing findings and visualizations...",
    });

    let response: GenerateContentResponse;
    try {
      const result = await callGenerateContentWithRetry(
        ai,
        contents,
        systemInstruction,
        tools,
        signal,
      );
      response = result.response;
      modelUsed = result.modelUsed;
    } catch (err: any) {
      throw new Error(formatGeminiApiError(err));
    }

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) {
      contents.push(candidateContent);
    }

    const textOut = response.text?.trim();
    if (textOut) {
      lastModelText = textOut;
      onEvent({ type: "text", text: textOut });
    }

    const fnCalls = response.functionCalls;
    if (!fnCalls || fnCalls.length === 0) {
      break;
    }

    const responseParts: Array<{
      functionResponse: { id?: string; name: string; response: Record<string, unknown> };
    }> = [];

    for (const call of fnCalls) {
      const name = call.name || "unknown_tool";
      const args = (call.args || {}) as Record<string, unknown>;

      onEvent({
        type: "tool_call",
        name,
        arguments: args,
      });

      let toolResult: Record<string, unknown>;

      if (name === "query_dataset") {
        const qArgs = args as unknown as DataQueryArgs;
        const res = executeDataQuery(tables, qArgs);
        if (!res.error && qArgs.saveAsTable?.title && res.columns.length > 0) {
          savedTables.push({
            title: qArgs.saveAsTable.title,
            caption: qArgs.saveAsTable.caption,
            columns: res.columns,
            rows: res.rows,
          });
        }
        toolResult = res;
      } else if (name === "statistical_analysis") {
        toolResult = executeStatisticalAnalysis(
          tables,
          args as unknown as StatisticalAnalysisArgs,
        );
      } else if (name === "create_chart") {
        const spec = args as unknown as ChartSpec;
        const dataUrl = renderSvgChartDataUrl(spec);
        const idx = createdCharts.length + 1;
        createdCharts.push({
          title: spec.title || `Chart ${idx}`,
          file: `charts/chart_${idx}.svg`,
          caption: spec.caption || "",
          type: spec.chartType || "bar",
          image: dataUrl,
        });
        toolResult = {
          status: "rendered",
          title: spec.title,
          chartType: spec.chartType,
          chartIndex: idx,
        };
      } else if (name === "finalize_report") {
        finalizedPayload = args;
        toolResult = { status: "finalized" };
      } else {
        toolResult = { error: `Unknown tool: ${name}` };
      }

      onEvent({
        type: "tool_result",
        name,
        result: JSON.stringify(toolResult).slice(0, 1500),
      });

      responseParts.push({
        functionResponse: {
          id: call.id,
          name,
          response: toolResult,
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });

    if (finalizedPayload) {
      break;
    }
  }

  // Fallback if model returned JSON in text instead of calling finalize_report
  if (!finalizedPayload && lastModelText) {
    const match =
      lastModelText.match(/```json\s*([\s\S]*?)\s*```/) ||
      lastModelText.match(/(\{[\s\S]*\})/);
    if (match) {
      try {
        finalizedPayload = JSON.parse(match[1]);
      } catch {
        // fallback below
      }
    }
  }

  // Fallback: ensure at least one derived table if none explicitly saved
  if (savedTables.length === 0 && tables[0]) {
    const t = tables[0];
    const numCol = t.columns.find((c) => c.inferredType === "numeric" && !c.isUniqueId);
    const catCol = t.columns.find((c) => c.inferredType === "categorical");
    if (catCol && numCol) {
      const autoAgg = executeDataQuery(tables, {
        table: t.tableName,
        groupBy: [catCol.name],
        aggregations: [
          { column: numCol.name, op: "sum", alias: `sum_${numCol.name}` },
          { column: numCol.name, op: "avg", alias: `avg_${numCol.name}` },
          { column: "*", op: "count", alias: "rows" },
        ],
        sortBy: `sum_${numCol.name}`,
        sortDir: "desc",
        limit: 20,
      });
      if (autoAgg.rows.length > 0) {
        savedTables.push({
          title: `${numCol.name} by ${catCol.name}`,
          columns: autoAgg.columns,
          rows: autoAgg.rows,
          caption: `Grouped summary across ${t.rowCount.toLocaleString()} rows`,
        });
      }
    }
  }

  const report = {
    dataset_name: datasetName,
    question,
    title: finalizedPayload?.title || `Analysis: ${datasetName}`,
    direct_answer:
      finalizedPayload?.direct_answer ||
      lastModelText ||
      finalizedPayload?.executive_summary ||
      "Analysis completed.",
    executive_summary:
      finalizedPayload?.executive_summary ||
      (lastModelText ? lastModelText.slice(0, 400) : "Analysis completed using the free Gemini API."),
    insights: Array.isArray(finalizedPayload?.insights) ? finalizedPayload.insights : [],
    charts: createdCharts,
    tables: savedTables,
    methodology:
      finalizedPayload?.methodology ||
      `Analyzed ${tables.reduce((a, t) => a + t.rowCount, 0).toLocaleString()} rows across ${tables.length} CSV table(s) using deterministic in-memory aggregations and ${modelUsed} via the free Gemini API.`,
    limitations: finalizedPayload?.limitations || "",
    recommendations: Array.isArray(finalizedPayload?.recommendations)
      ? finalizedPayload.recommendations
      : [],
    generated_at: new Date().toISOString().split("T")[0],
    analysis_mode: analysisMode,
  };

  return {
    report,
    profilePayload: schemaSummary,
    modelUsed,
  };
}
