import type { Positioning, Seasonality, Volatility } from "../api";
import { percent, price, shortDate } from "../format";
import type { AsyncState } from "../useAsync";
import { CROWD_LABEL, TREND_LABEL, VOL_LABEL, crowdTone } from "../views/TodayView";
import { Card, Notice, Pill, Skeleton } from "./Card";

function compact(n: number | undefined | null): string {
  if (n == null) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : n > 0 ? "+" : "";
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(abs >= 100000 ? 0 : 1)}k`;
  return `${sign}${abs}`;
}

/* ---------- COT positioning ---------- */

export function PositioningPanel({ state }: { state: AsyncState<Positioning> }) {
  const p = state.data;
  return (
    <Card
      title="Positioning (COT)"
      aside={p?.available && p.crowding ? <Pill tone={crowdTone(p.crowding)}>{CROWD_LABEL[p.crowding]}</Pill> : null}
    >
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {p && !p.available && <p className="muted small">{p.reason}</p>}
      {p?.available && (
        <>
          <div className="cot-head">
            <div>
              <span className="eyebrow">{p.trader_group} net</span>
              <strong className={`mono big-num tone-${(p.net ?? 0) >= 0 ? "up" : "down"}`}>{compact(p.net)}</strong>
              <small className={`mono tone-${(p.net_change_1w ?? 0) >= 0 ? "up" : "down"}`}>
                {compact(p.net_change_1w)} w/w
              </small>
            </div>
            <CotGauge value={p.cot_index ?? 50} />
          </div>
          <CotBars history={p.history ?? []} />
          <div className="cot-foot small muted">
            <span>{p.contract} · as of {shortDate(p.as_of)}</span>
            {p.secondary_group && p.secondary_net != null && (
              <span>
                {p.secondary_group}: <span className="mono">{compact(p.secondary_net)}</span>
              </span>
            )}
          </div>
          <details className="explain">
            <summary>How to read this</summary>
            <p className="small muted">{p.note}</p>
          </details>
        </>
      )}
    </Card>
  );
}

function CotGauge({ value }: { value: number }) {
  // Semicircle gauge: 0 (most short in 3y) to 100 (most long).
  const angle = Math.PI * (1 - value / 100);
  const x = 50 + 38 * Math.cos(angle);
  const y = 50 - 38 * Math.sin(angle);
  return (
    <div className="gauge" role="img" aria-label={`COT index ${value.toFixed(0)} of 100`}>
      <svg viewBox="0 0 100 58">
        <defs>
          <linearGradient id="gaugeGrad" x1="0" x2="1">
            <stop offset="0" stopColor="var(--down)" />
            <stop offset="0.5" stopColor="var(--text-faint)" />
            <stop offset="1" stopColor="var(--up)" />
          </linearGradient>
        </defs>
        <path d="M12 50 A38 38 0 0 1 88 50" stroke="url(#gaugeGrad)" strokeWidth="7" fill="none" strokeLinecap="round" />
        <line x1="50" y1="50" x2={x} y2={y} stroke="var(--text)" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="50" cy="50" r="4" fill="var(--text)" stroke="none" />
      </svg>
      <span className="mono">{value.toFixed(0)}</span>
      <small>COT index</small>
    </div>
  );
}

function CotBars({ history }: { history: { date: string; net: number }[] }) {
  if (history.length < 2) return null;
  const max = Math.max(...history.map((h) => Math.abs(h.net)), 1);
  const w = 100 / history.length;
  return (
    <svg className="cot-bars" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="52-week net positioning">
      <line x1="0" x2="100" y1="20" y2="20" className="zero" />
      {history.map((h, i) => {
        const height = (Math.abs(h.net) / max) * 19;
        return (
          <rect
            key={h.date}
            x={i * w + w * 0.15}
            width={w * 0.7}
            y={h.net >= 0 ? 20 - height : 20}
            height={Math.max(height, 0.4)}
            className={h.net >= 0 ? "pos" : "neg"}
          >
            <title>{`${shortDate(h.date)}: ${h.net.toLocaleString()}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

/* ---------- Volatility & expected move ---------- */

export function VolatilityPanel({ state, decimals }: { state: AsyncState<Volatility>; decimals: number }) {
  const v = state.data;
  return (
    <Card
      title="Volatility & expected move"
      aside={v ? <span className={`vol-label vol-${v.regime}`}>{VOL_LABEL[v.regime]}</span> : null}
    >
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {v && (
        <>
          <div className="vol-stats">
            <div>
              <span className="eyebrow">Realized 20d</span>
              <strong className="mono">{v.realized_vol_20d?.toFixed(1) ?? "—"}%</strong>
            </div>
            {v.implied && (
              <div>
                <span className="eyebrow">Implied</span>
                <strong className="mono">{v.implied.value.toFixed(1)}%</strong>
              </div>
            )}
            <div>
              <span className="eyebrow">1y percentile</span>
              <strong className="mono">{v.realized_vol_percentile_1y?.toFixed(0) ?? "—"}</strong>
            </div>
          </div>
          <span className="pctbar wide" title="Realized volatility percentile over the past year">
            <span style={{ width: `${v.realized_vol_percentile_1y ?? 0}%` }} />
          </span>

          <div className="ranges">
            <RangeRow label="Today (realized)" band={v.expected_move.day} decimals={decimals} />
            <RangeRow label="This week (realized)" band={v.expected_move.week} decimals={decimals} />
            {v.implied?.day && <RangeRow label="Today (implied)" band={v.implied.day} decimals={decimals} />}
          </div>
          <p className="small muted">
            Trend: <strong>{TREND_LABEL[v.trend.label]}</strong>
            {v.trend.efficiency_ratio != null && ` · efficiency ${v.trend.efficiency_ratio.toFixed(2)}`}
            {v.implied?.premium_vs_realized != null &&
              ` · implied ${v.implied.premium_vs_realized >= 0 ? "above" : "below"} realized by ${Math.abs(
                v.implied.premium_vs_realized,
              ).toFixed(1)} pts`}
            {v.implied && ` (${v.implied.index})`}
          </p>
        </>
      )}
    </Card>
  );
}

function RangeRow({ label, band, decimals }: { label: string; band: Volatility["expected_move"]["day"]; decimals: number }) {
  if (!band) return null;
  return (
    <div className="range-row">
      <span className="small muted">{label}</span>
      <span className="range-vals mono">
        <span className="tone-down">{price(band.low, decimals)}</span>
        <span className="range-mid">±{band.move_pct.toFixed(2)}%</span>
        <span className="tone-up">{price(band.high, decimals)}</span>
      </span>
    </div>
  );
}

/* ---------- Seasonality ---------- */

export function SeasonalityPanel({ state }: { state: AsyncState<Seasonality> }) {
  const s = state.data;
  const values = s?.months.map((m) => m.avg_return_pct ?? 0) ?? [];
  const max = Math.max(...values.map(Math.abs), 0.5);
  const current = s?.months.find((m) => m.month === s.current_month);
  return (
    <Card
      title="Seasonality"
      aside={s ? <span className="muted small">{s.years_covered} years</span> : null}
    >
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {s && (
        <>
          <div className="season" role="img" aria-label="Average return by month">
            {s.months.map((m) => {
              const v = m.avg_return_pct ?? 0;
              const h = (Math.abs(v) / max) * 50;
              return (
                <div
                  key={m.month}
                  className={`season-col ${m.month === s.current_month ? "current" : ""}`}
                  title={`${m.name}: avg ${percent(m.avg_return_pct)}, positive ${m.win_rate_pct ?? "—"}% of ${m.years} years`}
                >
                  <div className="season-bar-area">
                    <span
                      className={`season-bar ${v >= 0 ? "pos" : "neg"}`}
                      style={v >= 0 ? { bottom: "50%", height: `${h}%` } : { top: "50%", height: `${h}%` }}
                    />
                  </div>
                  <small>{m.name[0]}</small>
                </div>
              );
            })}
          </div>
          {current && (
            <p className="small">
              <strong>{current.name}</strong> averaged{" "}
              <span className={`mono tone-${(current.avg_return_pct ?? 0) >= 0 ? "up" : "down"}`}>
                {percent(current.avg_return_pct)}
              </span>{" "}
              and closed higher in <span className="mono">{current.win_rate_pct ?? "—"}%</span> of years.
              {s.month_to_date_pct != null && (
                <>
                  {" "}This month so far:{" "}
                  <span className={`mono tone-${s.month_to_date_pct >= 0 ? "up" : "down"}`}>
                    {percent(s.month_to_date_pct)}
                  </span>
                  .
                </>
              )}
            </p>
          )}
          <p className="tiny muted">History is context, not a forecast.</p>
        </>
      )}
    </Card>
  );
}
