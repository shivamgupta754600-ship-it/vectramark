import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import type { Candle, Indicators, Level, Point } from "../api";

const RANGES = [
  { label: "1M", days: 31 },
  { label: "3M", days: 92 },
  { label: "6M", days: 183 },
  { label: "1Y", days: 366 },
] as const;

type RangeLabel = (typeof RANGES)[number]["label"];

const OVERLAYS = [
  { id: "ema20", label: "EMA 20", color: "--ind-1" },
  { id: "ema50", label: "EMA 50", color: "--ind-2" },
  { id: "ema200", label: "EMA 200", color: "--ind-3" },
  { id: "bb", label: "Bollinger", color: "--ind-4" },
  { id: "rsi", label: "RSI", color: "--ind-5" },
  { id: "macd", label: "MACD", color: "--ind-1" },
] as const;

type OverlayId = (typeof OVERLAYS)[number]["id"];

const STORAGE_KEY = "vectramark.chart.overlays";

function loadToggles(): Set<OverlayId> {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(saved)) return new Set(saved as OverlayId[]);
  } catch {
    /* storage unavailable */
  }
  return new Set<OverlayId>(["ema20", "ema50", "rsi"]);
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function toTime(iso: string): UTCTimestamp {
  return Math.floor(new Date(iso).getTime() / 1000) as UTCTimestamp;
}

function line(points: Point[] | undefined) {
  return (points ?? []).map((p) => ({ time: toTime(p.time), value: p.value }));
}

interface PriceChartProps {
  candles: Candle[];
  levels: Level[];
  decimals: number;
  indicators?: Indicators;
}

export function PriceChart({ candles, levels, decimals, indicators }: PriceChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [range, setRange] = useState<RangeLabel>("6M");
  const [toggles, setToggles] = useState<Set<OverlayId>>(loadToggles);
  const hasVolume = candles.some((c) => c.volume != null && c.volume > 0);
  const showRsi = toggles.has("rsi") && !!indicators;
  const showMacd = toggles.has("macd") && !!indicators;

  const toggle = (id: OverlayId) =>
    setToggles((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
      } catch {
        /* storage unavailable */
      }
      return next;
    });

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
        panes: { separatorColor: cssVar("--border"), separatorHoverColor: cssVar("--border-strong") },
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
      volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
      volume.setData(
        candles.map((c) => ({
          time: toTime(c.timestamp),
          value: c.volume ?? 0,
          color: c.close >= c.open ? cssVar("--up-soft") : cssVar("--down-soft"),
        })),
      );
    }

    const s = indicators?.series;
    const overlay = (key: string, color: string, width: 1 | 2 = 1, style = LineStyle.Solid) => {
      const l = chart.addSeries(LineSeries, {
        color,
        lineWidth: width,
        lineStyle: style,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      l.setData(line(s?.[key]));
    };
    if (s) {
      if (toggles.has("ema20")) overlay("ema20", cssVar("--ind-1"));
      if (toggles.has("ema50")) overlay("ema50", cssVar("--ind-2"));
      if (toggles.has("ema200")) overlay("ema200", cssVar("--ind-3"), 2);
      if (toggles.has("bb")) {
        overlay("bb_upper", cssVar("--ind-4"), 1, LineStyle.Dashed);
        overlay("bb_middle", cssVar("--ind-4"), 1, LineStyle.Dotted);
        overlay("bb_lower", cssVar("--ind-4"), 1, LineStyle.Dashed);
      }
    }

    let pane = 1;
    if (s && showRsi) {
      const rsi = chart.addSeries(
        LineSeries,
        { color: cssVar("--ind-5"), lineWidth: 1, priceLineVisible: false, lastValueVisible: true },
        pane,
      );
      rsi.setData(line(s.rsi14));
      for (const [value, color] of [[70, "--down"], [30, "--up"]] as const) {
        rsi.createPriceLine({ price: value, color: cssVar(color), lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: "" });
      }
      pane += 1;
    }
    if (s && showMacd) {
      const hist = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
      hist.setData(
        (s.macd_histogram ?? []).map((p) => ({
          time: toTime(p.time),
          value: p.value,
          color: p.value >= 0 ? cssVar("--up-soft") : cssVar("--down-soft"),
        })),
      );
      const macd = chart.addSeries(LineSeries, { color: cssVar("--ind-1"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, pane);
      macd.setData(line(s.macd));
      const signal = chart.addSeries(LineSeries, { color: cssVar("--ind-3"), lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, pane);
      signal.setData(line(s.macd_signal));
    }
    const panes = chart.panes();
    for (let i = 1; i < panes.length; i += 1) panes[i].setHeight(110);

    chartRef.current = chart;
    seriesRef.current = series;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [candles, decimals, hasVolume, indicators, toggles, showRsi, showMacd]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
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
      if (seriesRef.current !== series) return;
      lines.forEach((l) => series.removePriceLine(l));
    };
  }, [levels, candles, indicators, toggles]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || candles.length === 0) return;
    const days = RANGES.find((r) => r.label === range)?.days ?? 183;
    const last = toTime(candles[candles.length - 1].timestamp);
    const first = toTime(candles[0].timestamp);
    const from = Math.max(first, last - days * 86400) as UTCTimestamp;
    chart.timeScale().setVisibleRange({ from, to: last });
  }, [range, candles, indicators, toggles]);

  const height = 400 + (showRsi ? 110 : 0) + (showMacd ? 110 : 0);

  return (
    <div className="chart-wrap">
      <div className="chart-tools">
        <div className="chart-ranges" role="group" aria-label="Chart range">
          {RANGES.map((r) => (
            <button key={r.label} type="button" className={r.label === range ? "active" : ""} onClick={() => setRange(r.label)}>
              {r.label}
            </button>
          ))}
        </div>
        <div className="chart-toggles" role="group" aria-label="Indicators">
          {OVERLAYS.map((o) => (
            <button
              key={o.id}
              type="button"
              className={`chip ${toggles.has(o.id) ? "on" : ""}`}
              aria-pressed={toggles.has(o.id)}
              onClick={() => toggle(o.id)}
              disabled={!indicators}
            >
              <i style={{ background: `var(${o.color})` }} />
              {o.label}
            </button>
          ))}
        </div>
      </div>
      <div ref={host} className="chart" style={{ height }} />
    </div>
  );
}
