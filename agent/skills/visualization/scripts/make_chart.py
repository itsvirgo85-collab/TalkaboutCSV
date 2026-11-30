#!/usr/bin/env python3
"""Render publication-grade charts (PNG) from analysis CSV tables."""

import argparse
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import matplotlib.ticker as mticker  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

PALETTE = [
    "#2563EB",  # Cobalt Blue
    "#0D9488",  # Teal
    "#D97706",  # Amber
    "#7C3AED",  # Violet
    "#DC2626",  # Crimson
    "#059669",  # Emerald
    "#EA580C",  # Burnt Orange
    "#4F46E5",  # Indigo
    "#0284C7",  # Sky
    "#64748B",  # Slate
]


def format_compact(val, pos=None):
    if abs(val) >= 1_000_000_000:
        return f"{val / 1_000_000_000:.1f}B"
    if abs(val) >= 1_000_000:
        return f"{val / 1_000_000:.1f}M"
    if abs(val) >= 10_000:
        return f"{val / 1_000:.1f}K"
    if float(val).is_integer():
        return f"{int(val):,}"
    return f"{val:,.2f}".rstrip("0").rstrip(".")


def style_axes(ax, title, xlabel, ylabel, horizontal=False):
    if title:
        ax.set_title(title, fontsize=13, fontweight="bold", pad=14, color="#0F172A", loc="left")
    if xlabel:
        ax.set_xlabel(xlabel, fontsize=10, color="#475569", labelpad=8)
    if ylabel:
        ax.set_ylabel(ylabel, fontsize=10, color="#475569", labelpad=8)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.spines["left"].set_color("#CBD5E1")
    ax.spines["bottom"].set_color("#CBD5E1")
    ax.tick_params(colors="#475569", labelsize=9)
    axis_grid = "x" if horizontal else "y"
    ax.grid(axis=axis_grid, color="#E2E8F0", linestyle="-", linewidth=0.7, alpha=0.8)
    ax.set_axisbelow(True)


def main():
    parser = argparse.ArgumentParser(description="Render a chart from a CSV")
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--data", required=True, help="CSV path relative to workspace")
    parser.add_argument(
        "--type",
        required=True,
        choices=[
            "bar", "barh", "line", "area", "scatter",
            "hist", "box", "pie", "donut", "heatmap", "stacked_bar",
        ],
    )
    parser.add_argument("--x", default=None, help="X-axis column")
    parser.add_argument("--y", default=None, help="Y-axis column(s), comma-separated")
    parser.add_argument("--title", default="")
    parser.add_argument("--xlabel", default=None)
    parser.add_argument("--ylabel", default=None)
    parser.add_argument("--top", type=int, default=None, help="Keep top N rows by --y")
    parser.add_argument("--output", required=True, help="Output PNG relative to workspace")
    args = parser.parse_args()

    data_path = os.path.join(args.workspace, args.data)
    if not os.path.exists(data_path):
        print(f"ERROR: Data file not found at {data_path}")
        sys.exit(1)

    df = pd.read_csv(data_path)
    y_cols = [c.strip() for c in args.y.split(",")] if args.y else []

    if args.top and y_cols and y_cols[0] in df.columns:
        df = df.sort_values(y_cols[0], ascending=False).head(args.top)

    out_path = os.path.join(args.workspace, args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    plt.rcParams.update({
        "figure.autolayout": True,
        "font.size": 10,
        "font.family": "sans-serif",
    })
    fig, ax = plt.subplots(figsize=(9.5, 5.4), dpi=150)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")

    try:
        if args.type == "bar":
            x_vals = df[args.x].astype(str)
            y_vals = pd.to_numeric(df[y_cols[0]], errors="coerce").fillna(0)
            bars = ax.bar(x_vals, y_vals, color=PALETTE[0], width=0.62, edgecolor="none", zorder=3)
            if len(x_vals) > 6 or x_vals.str.len().max() > 10:
                plt.xticks(rotation=35, ha="right")
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or y_cols[0])
            ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_compact))
            if len(bars) <= 12:
                for bar in bars:
                    h = bar.get_height()
                    ax.text(
                        bar.get_x() + bar.get_width() / 2, h,
                        format_compact(h), ha="center", va="bottom",
                        fontsize=8, color="#334155", fontweight="bold",
                    )

        elif args.type == "barh":
            df_plot = df.iloc[::-1]
            x_vals = df_plot[args.x].astype(str)
            y_vals = pd.to_numeric(df_plot[y_cols[0]], errors="coerce").fillna(0)
            bars = ax.barh(x_vals, y_vals, color=PALETTE[0], height=0.62, zorder=3)
            style_axes(ax, args.title, args.xlabel or y_cols[0], args.ylabel or args.x, horizontal=True)
            ax.xaxis.set_major_formatter(mticker.FuncFormatter(format_compact))
            if len(bars) <= 15:
                for bar in bars:
                    w = bar.get_width()
                    ax.text(
                        w, bar.get_y() + bar.get_height() / 2,
                        f" {format_compact(w)}", ha="left", va="center",
                        fontsize=8, color="#334155", fontweight="bold",
                    )

        elif args.type == "stacked_bar":
            x_vals = df[args.x].astype(str)
            bottom = np.zeros(len(df))
            for i, col in enumerate(y_cols):
                vals = pd.to_numeric(df[col], errors="coerce").fillna(0).values
                ax.bar(x_vals, vals, bottom=bottom, label=col, color=PALETTE[i % len(PALETTE)], width=0.62, zorder=3)
                bottom += vals
            if len(x_vals) > 6:
                plt.xticks(rotation=35, ha="right")
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or "Value")
            ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_compact))
            ax.legend(frameon=False, fontsize=9, loc="upper right")

        elif args.type in ("line", "area"):
            x_vals = df[args.x].astype(str) if df[args.x].dtype == object else df[args.x]
            for i, col in enumerate(y_cols):
                y_vals = pd.to_numeric(df[col], errors="coerce")
                color = PALETTE[i % len(PALETTE)]
                ax.plot(
                    x_vals, y_vals, marker="o", markersize=4,
                    linewidth=2.2, color=color, label=col, zorder=4,
                )
                if args.type == "area":
                    ax.fill_between(range(len(x_vals)) if df[args.x].dtype == object else x_vals, y_vals, alpha=0.12, color=color, zorder=2)
            if len(x_vals) > 8:
                plt.xticks(rotation=35, ha="right")
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or (y_cols[0] if len(y_cols) == 1 else "Value"))
            ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_compact))
            if len(y_cols) > 1:
                ax.legend(frameon=False, fontsize=9)

        elif args.type == "scatter":
            x_vals = pd.to_numeric(df[args.x], errors="coerce")
            y_vals = pd.to_numeric(df[y_cols[0]], errors="coerce")
            ax.scatter(x_vals, y_vals, color=PALETTE[0], alpha=0.65, edgecolors="white", linewidth=0.6, s=48, zorder=3)
            style_axes(ax, args.title, args.xlabel or args.x, args.ylabel or y_cols[0])
            ax.xaxis.set_major_formatter(mticker.FuncFormatter(format_compact))
            ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_compact))

        elif args.type == "hist":
            target_col = args.x or (y_cols[0] if y_cols else df.columns[0])
            vals = pd.to_numeric(df[target_col], errors="coerce").dropna()
            ax.hist(vals, bins=min(25, max(8, int(np.sqrt(len(vals))))), color=PALETTE[0], edgecolor="white", alpha=0.9, zorder=3)
            style_axes(ax, args.title, args.xlabel or target_col, args.ylabel or "Frequency")
            ax.xaxis.set_major_formatter(mticker.FuncFormatter(format_compact))

        elif args.type == "box":
            cols_to_plot = y_cols if y_cols else [args.x]
            data_arrays = [pd.to_numeric(df[c], errors="coerce").dropna().values for c in cols_to_plot]
            bp = ax.boxplot(data_arrays, labels=cols_to_plot, patch_artist=True)
            for i, patch in enumerate(bp["boxes"]):
                patch.set_facecolor(PALETTE[i % len(PALETTE)])
                patch.set_alpha(0.75)
            style_axes(ax, args.title, args.xlabel or "", args.ylabel or "Distribution")
            ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_compact))

        elif args.type in ("pie", "donut"):
            labels = df[args.x].astype(str) if args.x else df.iloc[:, 0].astype(str)
            values = pd.to_numeric(df[y_cols[0]] if y_cols else df.iloc[:, 1], errors="coerce").fillna(0)
            wedgeprops = {"edgecolor": "white", "linewidth": 1.8}
            if args.type == "donut":
                wedgeprops["width"] = 0.45
            ax.pie(
                values, labels=labels, autopct="%1.1f%%", startangle=90,
                colors=PALETTE, wedgeprops=wedgeprops, pctdistance=0.78,
                textprops={"fontsize": 9, "color": "#1E293B"},
            )
            ax.axis("equal")
            if args.title:
                ax.set_title(args.title, fontsize=13, fontweight="bold", pad=14, color="#0F172A")

        elif args.type == "heatmap":
            matrix = df.set_index(df.columns[0])
            matrix = matrix.apply(pd.to_numeric, errors="coerce")
            im = ax.imshow(matrix.values, cmap="Blues", aspect="auto")
            ax.set_xticks(range(len(matrix.columns)))
            ax.set_xticklabels(matrix.columns, rotation=35, ha="right", fontsize=8.5, color="#334155")
            ax.set_yticks(range(len(matrix.index)))
            ax.set_yticklabels(matrix.index, fontsize=8.5, color="#334155")
            if matrix.shape[0] <= 12 and matrix.shape[1] <= 12:
                vmax = np.nanmax(matrix.values) if matrix.size > 0 else 1
                vmin = np.nanmin(matrix.values) if matrix.size > 0 else 0
                mid = (vmax + vmin) / 2
                for r in range(matrix.shape[0]):
                    for c in range(matrix.shape[1]):
                        v = matrix.values[r, c]
                        if not np.isnan(v):
                            ax.text(
                                c, r, format_compact(v),
                                ha="center", va="center", fontsize=7.5,
                                color="white" if v > mid else "#0F172A",
                            )
            fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
            if args.title:
                ax.set_title(args.title, fontsize=13, fontweight="bold", pad=14, color="#0F172A", loc="left")

        fig.savefig(out_path, bbox_inches="tight", facecolor="white", dpi=150)
        plt.close(fig)
        print(f"Chart saved to {out_path}")
    except Exception as e:  # noqa: BLE001
        plt.close(fig)
        print(f"ERROR: Failed to render chart: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
