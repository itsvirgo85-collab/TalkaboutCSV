import { GoogleGenAI, Type } from "@google/genai";

let cachedClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedClient;
}

export function needsNarrativeEnrichment(report: any): boolean {
  if (!report || typeof report !== "object") return false;
  const exec = String(report.executive_summary || "");
  const direct = String(report.direct_answer || "");
  const isGenericExec =
    !exec.trim() ||
    exec.startsWith("The analysis completed successfully.") ||
    exec.startsWith("The dataset was processed successfully") ||
    exec.startsWith("The data analyst has finished processing your calculations.");
  const isGenericRecs =
    Array.isArray(report.recommendations) &&
    report.recommendations.length > 0 &&
    report.recommendations[0] ===
      "Validate the leading metrics against business context before acting.";
  return isGenericExec || !direct.trim() || isGenericRecs;
}

export async function enrichReportWithGemini(params: {
  report: any;
  question: string;
  datasetName: string;
  analysisMode?: string;
  profile?: any;
  agentText?: string;
}): Promise<any> {
  const { report, question, datasetName, analysisMode, profile, agentText } = params;
  const ai = getAiClient();
  if (!ai) return report;

  try {
    const compactTables = (Array.isArray(report.tables) ? report.tables : [])
      .slice(0, 8)
      .map((t: any) => ({
        title: t.title,
        columns: t.columns,
        rows: Array.isArray(t.rows) ? t.rows.slice(0, 30) : [],
      }));

    const compactCharts = (Array.isArray(report.charts) ? report.charts : []).map(
      (c: any) => ({
        title: c.title,
        file: c.file,
        type: c.type,
      }),
    );

    const compactProfile = profile
      ? {
          row_count: profile.row_count,
          column_count: profile.column_count,
          table_names: profile.table_names,
          columns: Array.isArray(profile.columns)
            ? profile.columns.slice(0, 25).map((c: any) => ({
                name: c.name,
                inferred_type: c.inferred_type,
                missing_pct: c.missing_pct,
                distinct: c.distinct,
                stats: c.stats,
              }))
            : [],
        }
      : null;

    const prompt = `You are a principal data scientist synthesizing a decision-ready report from verified Pandas analysis outputs.

USER QUESTION:
${question}

ANALYSIS MODE: ${analysisMode || "auto"}
DATASET NAME: ${datasetName}

COMPUTED TABLES (TRUTH SOURCE — ONLY USE NUMBERS PRESENT HERE OR IN PROFILE/AGENT LOG):
${JSON.stringify(compactTables)}

CHARTS GENERATED:
${JSON.stringify(compactCharts)}

DATASET PROFILE:
${JSON.stringify(compactProfile)}

AGENT COMPUTATION LOG / NOTES:
${(agentText || "").slice(0, 4000)}

INSTRUCTIONS:
1. Answer the user's EXACT question directly and thoroughly using ONLY verified figures from the tables, profile, and computation log above. Never invent or extrapolate unverified numbers.
2. Write "direct_answer" in clean Markdown (concise paragraphs and bullet points with exact numbers/percentages/comparisons directly answering the user's question).
3. Write "executive_summary" in 2-4 crisp executive sentences summarizing the key answer.
4. Write 3-6 ranked "insights" with concrete "metric" labels and formatted "value" strings pulled from the tables.
5. Write 2-4 specific, actionable "recommendations" grounded in these findings.
6. Write "methodology" noting actual row/column counts, joins/aggregations/models applied, and any data caveats in "limitations" (or empty string if none).`;

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: prompt,
      config: {
        systemInstruction:
          "You synthesize strictly factual, query-specific analytical narratives from verified Python/Pandas outputs. Never fabricate statistics.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            direct_answer: { type: Type.STRING },
            executive_summary: { type: Type.STRING },
            methodology: { type: Type.STRING },
            limitations: { type: Type.STRING },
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
      },
    });

    const text = response.text?.trim();
    if (!text) return report;
    const synthesized = JSON.parse(text);

    return {
      ...report,
      title: synthesized.title || report.title,
      direct_answer: synthesized.direct_answer || report.direct_answer,
      executive_summary: synthesized.executive_summary || report.executive_summary,
      insights:
        Array.isArray(synthesized.insights) && synthesized.insights.length > 0
          ? synthesized.insights
          : report.insights,
      recommendations:
        Array.isArray(synthesized.recommendations) &&
        synthesized.recommendations.length > 0
          ? synthesized.recommendations
          : report.recommendations,
      methodology: synthesized.methodology || report.methodology,
      limitations:
        typeof synthesized.limitations === "string"
          ? synthesized.limitations
          : report.limitations,
    };
  } catch (err) {
    console.warn("[reportSynthesizer] Enrichment skipped due to error:", err);
    return report;
  }
}
