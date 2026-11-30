#!/usr/bin/env python3
"""Build a structured report.json for the AI Data Analyst.

Reads data/profile.json, data/analysis/*.csv, charts/*.png, and optional
data/narrative.json written by the analyst script, and deterministically builds
a valid, query-tailored report.json.
"""

import argparse
import glob
import json
import os
from datetime import datetime

import pandas as pd

MAX_TABLE_ROWS = 50


def load_json_if_exists(path):
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: could not parse {path}: {e}")
    return None


def load_profile(workspace):
    return load_json_if_exists(os.path.join(workspace, "data", "profile.json")) or {}


def load_narrative(workspace):
    return load_json_if_exists(os.path.join(workspace, "data", "narrative.json")) or {}


def load_analysis_tables(workspace):
    """Return {name: DataFrame} for every CSV in data/analysis/."""
    tables = {}
    analysis_dir = os.path.join(workspace, "data", "analysis")
    if not os.path.isdir(analysis_dir):
        return tables
    for path in sorted(glob.glob(os.path.join(analysis_dir, "*.csv"))):
        name = os.path.splitext(os.path.basename(path))[0]
        try:
            tables[name] = pd.read_csv(path)
        except Exception as e:  # noqa: BLE001
            print(f"Warning: could not read {path}: {e}")
    return tables


def list_charts(workspace, charts_arg):
    """Return list of {file, title} for charts/*.png."""
    charts = []
    if charts_arg:
        for pair in charts_arg.split(","):
            if ":" in pair:
                file, title = pair.split(":", 1)
            else:
                file, title = pair, ""
            charts.append({"file": file.strip(), "title": title.strip()})
        return charts
    charts_dir = os.path.join(workspace, "charts")
    if os.path.isdir(charts_dir):
        for path in sorted(glob.glob(os.path.join(charts_dir, "*.png"))):
            base = os.path.basename(path)
            title = os.path.splitext(base)[0].replace("_", " ").title()
            charts.append({"file": f"charts/{base}", "title": title})
    return charts


def build_display_tables(tables, table_captions=None):
    table_captions = table_captions or {}
    out = []
    for name, df in tables.items():
        preview = df.head(MAX_TABLE_ROWS)
        caption = table_captions.get(name, "") or table_captions.get(f"{name}.csv", "")
        out.append({
            "title": name.replace("_", " ").title(),
            "columns": [str(c) for c in preview.columns],
            "rows": preview.astype(object).where(pd.notna(preview), None).values.tolist(),
            "caption": str(caption) if caption else "",
        })
    return out


def format_value(value):
    if pd.isna(value):
        return "N/A"
    if isinstance(value, float):
        return f"{value:,.2f}".rstrip("0").rstrip(".")
    return str(value)


def build_fallback_insights(tables):
    insights = []

    def table_priority(item):
        name = item[0].lower()
        if "correlation" in name:
            return 99
        if "segment" in name and ("overview" in name or "summary" in name):
            return 0
        if "overview" in name or "summary" in name or "result" in name:
            return 1
        if "segment" in name:
            return 2
        return 3

    def metric_priority(column):
        name = str(column).lower()
        if name.startswith("total_") or "total" in name:
            return 0
        if any(token in name for token in ("value", "revenue", "sales", "profit", "distance")):
            return 1
        if name.startswith("avg_") or "average" in name or "mean" in name:
            return 2
        if "count" in name:
            return 3
        return 4

    for name, df in sorted(tables.items(), key=table_priority):
        if len(insights) >= 6 or df.empty:
            break
        if "correlation" in name.lower():
            continue
        numeric_cols = list(df.select_dtypes(include="number").columns)
        if not numeric_cols:
            continue
        label_col = df.columns[0]
        metric_cols = [column for column in numeric_cols if column != label_col]
        ranked_metrics = sorted(metric_cols or numeric_cols, key=metric_priority)
        for value_col in ranked_metrics[:2]:
            if len(insights) >= 6:
                break
            valid_values = df[value_col].dropna()
            if valid_values.empty:
                continue
            row = df.loc[valid_values.idxmax()]
            label = (
                format_value(row[label_col])
                if label_col != value_col
                else name.replace("_", " ")
            )
            value = format_value(row[value_col])
            readable_metric = str(value_col).replace("_", " ")
            insights.append({
                "title": f"Highest {readable_metric}",
                "detail": (
                    f"{label} has the highest {readable_metric} "
                    f"in {name.replace('_', ' ')} at {value}."
                ),
                "metric": readable_metric.title(),
                "value": value,
            })
    return insights


def infer_chart_type(chart):
    text = f"{chart.get('file', '')} {chart.get('title', '')}".lower()
    if any(token in text for token in ("trend", "progress", "timeline", "over time", "yearly", "monthly", "forecast")):
        return "line"
    if any(token in text for token in ("share", "distribution", "composition", "mix", "donut")):
        return "pie"
    if any(token in text for token in ("correlation", "heatmap", "matrix")):
        return "heatmap"
    if any(token in text for token in ("scatter", "relationship")):
        return "scatter"
    return "bar"


def extract_limitation(tables):
    for name, df in tables.items():
        if "limitation" not in name.lower() or df.empty:
            continue
        row = df.iloc[0]
        limitation = str(row.get(
            "limitation",
            "The question could not be answered from the available dataset.",
        ))
        detail = str(row.get("detail", "")).strip()
        required_data = str(row.get("required_data", "")).strip()
        return {
            "limitation": limitation,
            "detail": detail,
            "required_data": required_data,
        }
    return None


def build_report(question, dataset_name, profile, tables, charts, narrative):
    print("Building deterministic report from analysis outputs...", flush=True)
    limitation = extract_limitation(tables)

    narrative_insights = narrative.get("insights")
    if isinstance(narrative_insights, list) and len(narrative_insights) > 0:
        insights = [
            {
                "title": str(item.get("title", "Finding")),
                "detail": str(item.get("detail", "")),
                "metric": str(item.get("metric", "")),
                "value": str(item.get("value", "")),
            }
            for item in narrative_insights
            if isinstance(item, dict)
        ]
    elif limitation:
        insights = [{
            "title": "Data limitation",
            "detail": limitation["detail"] or limitation["limitation"],
            "metric": "Status",
            "value": "Insufficient data",
        }]
    else:
        insights = build_fallback_insights(tables)

    chart_captions = narrative.get("chart_captions") if isinstance(narrative.get("chart_captions"), dict) else {}
    table_captions = narrative.get("table_captions") if isinstance(narrative.get("table_captions"), dict) else {}

    executive_summary = narrative.get("executive_summary")
    if not isinstance(executive_summary, str) or not executive_summary.strip():
        table_count = len(tables)
        chart_count = len(charts)
        if limitation:
            executive_summary = limitation["limitation"]
            if limitation["detail"] and limitation["detail"] != limitation["limitation"]:
                executive_summary += f" {limitation['detail']}"
        elif insights:
            lead = insights[0]
            executive_summary = (
                f"The analysis completed successfully. {lead['detail']} "
                f"The dashboard includes {table_count} supporting table(s) and "
                f"{chart_count} chart(s) for further review."
            )
        else:
            executive_summary = (
                "The dataset was processed successfully. Review the supporting tables and charts below."
            )

    direct_answer = narrative.get("direct_answer")
    if not isinstance(direct_answer, str) or not direct_answer.strip():
        direct_answer = executive_summary

    recommendations = narrative.get("recommendations")
    if not isinstance(recommendations, list) or len(recommendations) == 0:
        recommendations = (
            [f"Provide the following data: {limitation['required_data']}"]
            if limitation and limitation["required_data"]
            else [
                "Validate the leading metrics against operational context before acting.",
                "Review the supporting tables and visualizations for segment-level shifts.",
            ]
        )

    methodology = narrative.get("methodology")
    if not isinstance(methodology, str) or not methodology.strip():
        methodology = (
            f"Profiled {profile.get('row_count', 'N/A')} rows across "
            f"{profile.get('column_count', 'N/A')} columns, then aggregated with Pandas."
        )

    limitations_str = narrative.get("limitations")
    if not isinstance(limitations_str, str):
        limitations_str = limitation["detail"] if limitation else ""

    title = narrative.get("title")
    if not isinstance(title, str) or not title.strip():
        title = f"Analysis: {dataset_name}"

    built_charts = []
    for c in charts:
        base = os.path.basename(c["file"])
        caption = chart_captions.get(base, "") or chart_captions.get(c["file"], "")
        built_charts.append({
            "title": c["title"],
            "file": c["file"],
            "caption": str(caption) if caption else "",
            "type": infer_chart_type(c),
        })

    return {
        "dataset_name": dataset_name,
        "question": question,
        "title": title,
        "direct_answer": direct_answer,
        "executive_summary": executive_summary,
        "insights": insights,
        "charts": built_charts,
        "tables": build_display_tables(tables, table_captions),
        "methodology": methodology,
        "limitations": limitations_str,
        "recommendations": [str(r) for r in recommendations],
        "generated_at": datetime.now().strftime("%Y-%m-%d"),
    }


def main():
    parser = argparse.ArgumentParser(description="Build the final analysis report.json")
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--question", required=True)
    parser.add_argument("--dataset-name", default="Dataset")
    parser.add_argument("--charts", default="", help="Comma-separated file:title pairs")
    args = parser.parse_args()

    print("=== AI Data Analyst: Report Synthesis ===\n")
    profile = load_profile(args.workspace)
    narrative = load_narrative(args.workspace)
    tables = load_analysis_tables(args.workspace)
    charts = list_charts(args.workspace, args.charts)
    print(
        f"Loaded profile ({profile.get('row_count', '?')} rows), "
        f"{len(tables)} analysis table(s), {len(charts)} chart(s), "
        f"narrative={'yes' if narrative else 'no'}."
    )

    output_path = os.path.join(args.workspace, "data", "report.json")
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    report = build_report(args.question, args.dataset_name, profile, tables, charts, narrative)

    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, default=str)
    print(f"\nReport saved to {output_path}", flush=True)
    print(
        f"  Insights: {len(report.get('insights', []))}, "
        f"Charts: {len(report.get('charts', []))}, "
        f"Tables: {len(report.get('tables', []))}"
    )


if __name__ == "__main__":
    main()
