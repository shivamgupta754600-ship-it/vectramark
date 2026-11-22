import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import type { Candle, Level } from "../api";

const RANGES = [
  { label: "1M", days: 31 },
  { label: "3M", days: 92 },
  { label: "6M", days: 183 },
  { label: "1Y", days: 366 },
] as const;

type RangeLabel = (typeof RANGES)[number]["label"];

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function toTime(iso: string): UTCTimestamp {
  return Math.floor(new Date(iso).getTime() / 1000) as UTCTimestamp;
}

interface PriceChartProps {
  candles: Candle[];
  levels: Level[];
  decimals: number;
}

export function PriceChart({ candles, levels, decimals }: PriceChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [range, setRange] = useState<RangeLabel>("6M");
  const hasVolume = candles.some((c) => c.volume != null && c.volume > 0);

  // Build the chart once per data set.
  useEffect(() => {
    if (!host.current || candles.length === 0) return;

    const up = cssVar("--up");
    const down = cssVar("--down");
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: cssVar("--text-dim"),
        fontFamily: "JetBrains Mono, ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: cssVar("--grid") },
        horzLines: { color: cssVar("--grid") },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, rightOffset: 4 },
      localization: { priceFormatter: (p: number) => p.toFixed(decimals) },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      wickUpColor: up,
      wickDownColor: down,
      borderVisible: false,
      priceFormat: { type: "price", precision: decimals, minMove: 1 / 10 ** decimals },
    });
    series.setData(
      candles.map((c) => ({ time: toTime(c.timestamp), open: c.open, high: c.high, low: c.low, close: c.close })),
    );

    if (hasVolume) {
      const volume = chart.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "",
        lastValueVisible: false,
        priceLineVisible: false,
      });
      volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      volume.setData(
        candles.map((c) => ({
          time: toTime(c.timestamp),
          value: c.volume ?? 0,
          color: c.close >= c.open ? cssVar("--up-soft") : cssVar("--down-soft"),
        })),
      );
    }

    chartRef.current = chart;
    seriesRef.current = series;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [candles, decimals, hasVolume]);

  // Support and resistance as labelled price lines.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    // Label only the two nearest levels on each side of price; the rest stay
    // as faint lines so the axis remains readable.
    const close = candles.at(-1)?.close ?? 0;
    const above = levels.filter((l) => l.price >= close).sort((a, b) => a.price - b.price).slice(0, 2);
    const below = levels.filter((l) => l.price < close).sort((a, b) => b.price - a.price).slice(0, 2);
    const labelled = new Set([...above, ...below]);

    const lines = levels.map((level) => {
      const base = level.kind === "support" ? "--up" : level.kind === "resistance" ? "--down" : "--accent";
      const primary = labelled.has(level);
      return series.createPriceLine({
        price: level.price,
        color: cssVar(primary ? base : `${base}-soft`) || cssVar(base),
        lineWidth: 1,
        lineStyle: primary ? LineStyle.Dashed : LineStyle.Dotted,
        axisLabelVisible: primary,
        title: primary ? (level.kind === "support" ? "S" : level.kind === "resistance" ? "R" : "") : "",
      });
    });
    return () => {
      // The chart may already be torn down when the data set changes.
      if (seriesRef.current !== series) return;
      lines.forEach((line) => series.removePriceLine(line));
    };
  }, [levels, candles]);

  // Visible window.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || candles.length === 0) return;
    const days = RANGES.find((r) => r.label === range)?.days ?? 183;
    const last = toTime(candles[candles.length - 1].timestamp);
    const first = toTime(candles[0].timestamp);
    const from = Math.max(first, last - days * 86400) as UTCTimestamp;
    chart.timeScale().setVisibleRange({ from, to: last });
  }, [range, candles]);

  return (
    <div className="chart-wrap">
      <div className="chart-tools" role="group" aria-label="Chart range">
        {RANGES.map((r) => (
          <button
            key={r.label}
            type="button"
            className={r.label === range ? "active" : ""}
            onClick={() => setRange(r.label)}
          >
            {r.label}
          </button>
        ))}
        <span className="chart-legend">
          <i className="dot dot-up" /> Support <i className="dot dot-down" /> Resistance
        </span>
      </div>
      <div ref={host} className="chart" />
    </div>
  );
}
