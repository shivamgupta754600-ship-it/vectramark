import {
  AreaSeries,
  ColorType,
  LineSeries,
  createChart,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef } from "react";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

interface EquityChartProps {
  points: { time: string; value: number }[];
  drawdown?: { time: string; value: number }[];
  height?: number;
  baseline?: number;
  format?: (value: number) => string;
}

/** Equity curve with an optional drawdown pane underneath. */
export function EquityChart({ points, drawdown, height = 280, baseline, format }: EquityChartProps) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current || points.length === 0) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: cssVar("--text-dim"),
        fontFamily: "JetBrains Mono, ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
        panes: { separatorColor: cssVar("--border") },
      },
      grid: { vertLines: { visible: false }, horzLines: { color: cssVar("--grid") } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false },
      localization: format ? { priceFormatter: format } : undefined,
    });

    // Points can share a timestamp (several trades closing the same day).
    const dedupe = (rows: { time: string; value: number }[]) => {
      const byTime = new Map<number, number>();
      for (const row of rows) byTime.set(Math.floor(new Date(row.time).getTime() / 1000), row.value);
      return [...byTime.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
    };

    const last = points.at(-1)?.value ?? 0;
    const up = baseline == null || last >= baseline;
    const equity = chart.addSeries(AreaSeries, {
      lineColor: cssVar(up ? "--up" : "--down"),
      topColor: cssVar(up ? "--up-soft" : "--down-soft"),
      bottomColor: "transparent",
      lineWidth: 2,
      priceLineVisible: false,
    });
    equity.setData(dedupe(points));
    if (baseline != null) {
      equity.createPriceLine({ price: baseline, color: cssVar("--text-faint"), lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" });
    }

    if (drawdown?.length) {
      const dd = chart.addSeries(
        LineSeries,
        { color: cssVar("--down"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false },
        1,
      );
      dd.setData(dedupe(drawdown));
      chart.panes()[1]?.setHeight(80);
    }
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [points, drawdown, baseline, format]);

  return <div ref={host} style={{ height }} className="chart" />;
}
