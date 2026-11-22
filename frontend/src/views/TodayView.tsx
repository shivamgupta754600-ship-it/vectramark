import { useEffect, useState } from "react";
import { api, type Crowding, type OverviewRow, type TrendLabel, type VolRegime } from "../api";
import { Card, Notice, Pill, Skeleton } from "../components/Card";
import { CalendarPanel, EventBanner } from "../components/Insights";
import { percent, price, relativeTime } from "../format";
import { findMarket } from "../markets";
import { useAsync } from "../useAsync";

type Horizon = "1d" | "1w" | "1m" | "3m" | "ytd";
const HORIZONS: { id: Horizon; label: string }[] = [
  { id: "1d", label: "1D" },
  { id: "1w", label: "1W" },
  { id: "1m", label: "1M" },
  { id: "3m", label: "3M" },
  { id: "ytd", label: "YTD" },
];

export const TREND_LABEL: Record<TrendLabel, string> = {
  trending_up: "Trending up",
  trending_down: "Trending down",
  ranging: "Ranging",
  transition: "Transition",
  unknown: "—",
};
export const VOL_LABEL: Record<VolRegime, string> = {
  calm: "Calm",
  normal: "Normal",
  elevated: "Elevated",
  extreme: "Extreme",
  unknown: "—",
};
export const CROWD_LABEL: Record<Crowding, string> = {
  crowded_long: "Crowded long",
  leaning_long: "Leaning long",
  neutral: "Neutral",
  leaning_short: "Leaning short",
  crowded_short: "Crowded short",
};

export function crowdTone(c?: Crowding): "up" | "down" | "flat" | "info" {
  if (c === "crowded_long" || c === "crowded_short") return "flat";
  if (c === "leaning_long") return "up";
  if (c === "leaning_short") return "down";
  return "info";
}

/* ---------- Trading sessions ---------- */

const SESSIONS = [
  { city: "Sydney", tz: "Australia/Sydney", open: 7, close: 16 },
  { city: "Tokyo", tz: "Asia/Tokyo", open: 9, close: 18 },
  { city: "London", tz: "Europe/London", open: 8, close: 17 },
  { city: "New York", tz: "America/New_York", open: 8, close: 17 },
];

function localParts(tz: string, now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { weekday: get("weekday"), hour: Number(get("hour")), minute: Number(get("minute")) };
}

function SessionClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="sessions" aria-label="Trading sessions">
      {SESSIONS.map((s) => {
        const p = localParts(s.tz, now);
        const weekday = !["Sat", "Sun"].includes(p.weekday);
        const open = weekday && p.hour >= s.open && p.hour < s.close;
        const minutes = p.hour * 60 + p.minute;
        const progress = open ? ((minutes - s.open * 60) / ((s.close - s.open) * 60)) * 100 : 0;
        return (
          <div key={s.city} className={`session ${open ? "open" : ""}`}>
            <div className="session-top">
              <span>{s.city}</span>
              <span className={`dot-status ${open ? "on" : ""}`}>{open ? "Open" : "Closed"}</span>
            </div>
            <strong className="mono">
              {String(p.hour).padStart(2, "0")}:{String(p.minute).padStart(2, "0")}
            </strong>
            <span className="session-bar">
              <span style={{ width: `${progress}%` }} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Heatmap ---------- */

function heatColor(value: number | null | undefined, scale: number): string {
  if (value == null) return "var(--panel-2)";
  const strength = Math.min(Math.abs(value) / scale, 1);
  const mix = Math.round(10 + strength * 45);
  const base = value >= 0 ? "var(--up)" : "var(--down)";
  return `color-mix(in srgb, ${base} ${mix}%, var(--panel))`;
}

const SCALE: Record<Horizon, number> = { "1d": 3, "1w": 6, "1m": 10, "3m": 18, ytd: 30 };

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - min) / span) * 26}`).join(" ");
  return (
    <svg className="tile-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" />
    </svg>
  );
}

function Heatmap({ rows, onOpen }: { rows: OverviewRow[]; onOpen: (symbol: string) => void }) {
  const [horizon, setHorizon] = useState<Horizon>("1d");
  return (
    <Card
      title="Market heatmap"
      aside={
        <div className="segmented small-seg" role="group" aria-label="Return horizon">
          {HORIZONS.map((h) => (
            <button key={h.id} type="button" className={h.id === horizon ? "active" : ""} onClick={() => setHorizon(h.id)}>
              {h.label}
            </button>
          ))}
        </div>
      }
    >
      <div className="heatmap">
        {rows.map((row, i) => {
          const m = findMarket(row.symbol);
          const value = row.returns?.[horizon];
          return (
            <button
              key={row.symbol}
              type="button"
              className="heat-tile"
              style={{ background: heatColor(value, SCALE[horizon]), animationDelay: `${i * 30}ms` }}
              onClick={() => onOpen(row.symbol)}
              aria-label={`${row.name} ${percent(value)}`}
            >
              <span className="heat-top">
                <strong>{m.label}</strong>
                <small>{row.instrument_type}</small>
              </span>
              <span className="heat-value mono">{row.error ? "n/a" : percent(value)}</span>
              <span className="heat-price mono">{row.last != null ? price(row.last, m.decimals) : "—"}</span>
              {row.spark && <Spark values={row.spark} />}
            </button>
          );
        })}
      </div>
    </Card>
  );
}

/* ---------- Regime board ---------- */

function RegimeBoard({ rows, onOpen }: { rows: OverviewRow[]; onOpen: (symbol: string) => void }) {
  return (
    <Card title="Regime board" aside={<span className="muted small">trend · volatility · positioning</span>}>
      <div className="table-wrap">
        <table className="data-table regime">
          <thead>
            <tr>
              <th>Market</th>
              <th>Trend</th>
              <th>Volatility</th>
              <th>Exp. daily move</th>
              <th>Bias</th>
              <th>COT</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const m = findMarket(row.symbol);
              const vol = row.volatility;
              const trend = row.trend?.label ?? "unknown";
              return (
                <tr key={row.symbol} onClick={() => onOpen(row.symbol)} className="clickable">
                  <td>
                    <strong title={row.name}>{m.label}</strong>
                  </td>
                  <td>
                    <Pill tone={trend === "trending_up" ? "up" : trend === "trending_down" ? "down" : "flat"}>
                      {TREND_LABEL[trend]}
                    </Pill>
                  </td>
                  <td>
                    {vol ? (
                      <span className="vol-cell">
                        <span className={`vol-label vol-${vol.regime}`}>{VOL_LABEL[vol.regime]}</span>
                        <span className="pctbar" title={`${vol.percentile ?? "—"} percentile of the past year`}>
                          <span style={{ width: `${vol.percentile ?? 0}%` }} />
                        </span>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="mono">{vol?.day_move_pct != null ? `±${vol.day_move_pct.toFixed(2)}%` : "—"}</td>
                  <td>
                    {row.bias ? (
                      <span className={`tone-${row.bias.label === "bullish" ? "up" : row.bias.label === "bearish" ? "down" : "flat"}`}>
                        {row.bias.label} <small className="mono muted">{row.bias.score > 0 ? "+" : ""}{row.bias.score}</small>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {row.positioning ? (
                      <Pill tone={crowdTone(row.positioning.crowding)}>
                        {CROWD_LABEL[row.positioning.crowding]} · {row.positioning.cot_index.toFixed(0)}
                      </Pill>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- Page ---------- */

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "Late session";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export function TodayView({ refreshKey, onOpen }: { refreshKey: number; onOpen: (symbol: string) => void }) {
  const fresh = refreshKey > 0;
  const overview = useAsync(() => api.overview(fresh), [refreshKey]);
  const brief = useAsync(() => api.overviewBrief(fresh), [refreshKey]);
  const calendar = useAsync(() => api.calendar(fresh), [refreshKey]);
  const rows = overview.data?.markets ?? [];
  const tradable = rows.filter((r) => r.category !== "macro");

  return (
    <>
      <EventBanner calendar={calendar.data} />
      <section className="today-hero">
        <div>
          <span className="eyebrow">
            {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
          </span>
          <h1>{greeting()}.</h1>
          <p className="muted">Here is what is moving across gold, silver, US indices, and the dollar.</p>
        </div>
        <SessionClock />
      </section>

      <Card
        title="Cross-market brief"
        className="brief"
        aside={
          brief.data ? (
            <span className="meta">
              <Pill tone="info">{brief.data.writer === "llm" ? "AI" : "Rules"}</Pill>
              <span className="muted">{relativeTime(brief.data.generated_at)}</span>
            </span>
          ) : null
        }
      >
        {brief.status === "loading" && <Skeleton lines={4} />}
        {brief.status === "error" && <Notice>{brief.error.message}</Notice>}
        {brief.data && (
          <>
            <h3 className="brief-headline">{brief.data.headline}</h3>
            <p className="brief-summary">{brief.data.summary}</p>
            {brief.data.watch_items.length > 0 && (
              <div className="watch-items">
                <span className="eyebrow">What to watch</span>
                <ul>
                  {brief.data.watch_items.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Card>

      {overview.status === "loading" && (
        <Card title="Market heatmap">
          <div className="heatmap">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="heat-tile shimmer" />
            ))}
          </div>
        </Card>
      )}
      {overview.status === "error" && <Notice>{overview.error.message}</Notice>}
      {overview.data && (
        <>
          <Heatmap rows={rows} onOpen={onOpen} />
          <div className="today-grid">
            <RegimeBoard rows={tradable} onOpen={onOpen} />
            <CalendarPanel state={calendar} />
          </div>
        </>
      )}
      <footer className="disclaimer">
        {brief.data?.disclaimer ??
          "Research summary only, not financial advice. Market data may be delayed."}
      </footer>
    </>
  );
}
