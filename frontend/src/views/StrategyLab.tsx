import { useMemo, useState } from "react";
import { api, type BacktestResult } from "../api";
import { Card, Notice, Pill, Skeleton } from "../components/Card";
import { EquityChart } from "../components/EquityChart";
import { percent, price, shortDate } from "../format";
import { TRADABLE, findMarket } from "../markets";
import { saveStrategyStats } from "../shared";
import { useAsync } from "../useAsync";

interface Params {
  period: string;
  direction: string;
  risk_pct: number;
  stop_atr: number;
  take_profit_r: number;
  cost_bps: number;
  starting_balance: number;
}

const DEFAULTS: Params = {
  period: "5y",
  direction: "both",
  risk_pct: 1,
  stop_atr: 2,
  take_profit_r: 2,
  cost_bps: 2,
  starting_balance: 100_000,
};

/** Pre-built setup presets traders can apply in one click */
const PARAM_PRESETS: { label: string; desc: string; params: Partial<Params> }[] = [
  {
    label: "Conservative",
    desc: "0.5% risk, wide stop, 2R target — suits beginners and prop-eval prep",
    params: { risk_pct: 0.5, stop_atr: 2.5, take_profit_r: 2, cost_bps: 3 },
  },
  {
    label: "Balanced",
    desc: "1% risk, 2× ATR stop, 2R target — the textbook starting point",
    params: { risk_pct: 1, stop_atr: 2, take_profit_r: 2, cost_bps: 2 },
  },
  {
    label: "Aggressive",
    desc: "2% risk, tight stop, 3R target — higher variance, faster equity swings",
    params: { risk_pct: 2, stop_atr: 1.5, take_profit_r: 3, cost_bps: 2 },
  },
  {
    label: "Scalp / Swing",
    desc: "0.75% risk, 1× ATR stop, 1.5R target — faster cycle, more trades",
    params: { risk_pct: 0.75, stop_atr: 1, take_profit_r: 1.5, cost_bps: 4 },
  },
];

/** Market-condition → recommended strategy */
const ADVISOR_OPTIONS: {
  question: string;
  choices: { label: string; hint: string; strategies: string[] }[];
}[] = [
  {
    question: "What is the market doing right now?",
    choices: [
      { label: "Trending up/down", hint: "Clear direction, higher highs or lower lows", strategies: ["ema_trend", "donchian_breakout"] },
      { label: "Ranging / sideways", hint: "Price bouncing between support and resistance", strategies: ["bollinger_reversion", "rsi_pullback"] },
      { label: "Just broke out", hint: "Big candle through a key level", strategies: ["donchian_breakout"] },
      { label: "Not sure", hint: "Let the backtest results guide you", strategies: ["ema_trend", "rsi_pullback", "bollinger_reversion", "donchian_breakout"] },
    ],
  },
];

/** Per-strategy detailed guidance */
const STRATEGY_GUIDES: Record<string, {
  entry: string;
  stop: string;
  target: string;
  riskManagement: string[];
  avoid: string;
}> = {
  donchian_breakout: {
    entry: "Buy when today's close is higher than any close in the last 20 days. Sell short when it's lower than any close in the last 20 days.",
    stop: "Place your initial stop at the entry price minus (ATR × your Stop multiplier). This keeps you in the trade through normal volatility.",
    target: "Set your target at entry ± (stop distance × your Target R). At 2R, a $100 risk aims for $200 profit.",
    riskManagement: [
      "Win rate is usually 35–45% — that's normal. Profitability comes from large winners.",
      "If you lose 3 trades in a row, reduce size by half for the next 5 trades.",
      "Never risk more than 1% per trade when in a prop evaluation.",
      "False breakouts are common. Wait for a full candle close beyond the level.",
    ],
    avoid: "Avoid ranging, low-volatility markets. Works best when volatility (ATR) is expanding.",
  },
  ema_trend: {
    entry: "Go long when the 20-day EMA crosses above the 50-day EMA AND price is above the 200-day EMA. Do the opposite for shorts.",
    stop: "Stop goes below the most recent swing low (long) or above the swing high (short), sized to your ATR multiplier.",
    target: "Target is entry ± stop_distance × R. The strategy works on big trends, so using 2R or higher makes sense.",
    riskManagement: [
      "Moving average crossovers lag — you will always enter after the trend starts. That's the trade-off.",
      "In sideways markets, you'll get many small losses from whipsaws. That is expected behavior.",
      "Best used when the 200 EMA is rising (uptrend) or falling (downtrend) — not flat.",
      "Scale out at 1R (take half profit) and let the rest run to 3–4R on strong trends.",
    ],
    avoid: "Do not trade when the 200 EMA is flat or when daily ATR is below its 20-day average (low volatility).",
  },
  rsi_pullback: {
    entry: "Buy when RSI drops below 30 (oversold) while price is still above its 200-day EMA. Sell short when RSI spikes above 70 below the 200 EMA.",
    stop: "Place stop just below the swing low of the pullback candle. Use ATR to size — typically 1.5–2× ATR.",
    target: "Since this is a mean-reversion entry, 1R–2R targets are realistic. RSI recovering to 55+ (long) often signals exit.",
    riskManagement: [
      "Only trade in the direction of the 200 EMA trend — this avoids fighting the dominant move.",
      "RSI can stay below 30 in a strong downtrend ('oversold can get more oversold').",
      "Best entries come after 2–3 red candles in a row during an overall uptrend.",
      "If price closes below the 200 EMA after entry, exit immediately — the thesis is wrong.",
    ],
    avoid: "Avoid when the 200 EMA is flat or when there is a major news event (earnings, FOMC). Fundamental shocks override technical setups.",
  },
  bollinger_reversion: {
    entry: "Buy when price closes back inside the lower Bollinger Band after briefly breaking below it. Sell short when it closes back inside the upper band.",
    stop: "Stop goes just outside the Bollinger Band that triggered the entry — if price breaks further outside after entry, the reversion idea is wrong.",
    target: "The 20-day moving average (middle band) is the natural target. That's roughly 1–2R in most markets.",
    riskManagement: [
      "This is a mean-reversion strategy — it assumes extreme moves snap back. In a strong trend, they don't.",
      "Confirm the trade only when the band-width is wide (volatility has expanded). Tight bands = no edge.",
      "Reduce position size when overall market volatility (VIX or ATR) is very high.",
      "Take profit at the middle band even if the trade still looks good — greed kills reversion trades.",
    ],
    avoid: "Do not use during major trend days or after a gap open. Trending markets will push through Bollinger Bands without reverting.",
  },
};

function validateParams(params: Params): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isFinite(params.starting_balance) || params.starting_balance < 1000) {
    errors.push("Starting balance must be at least $1,000.");
  }
  if (!Number.isFinite(params.risk_pct) || params.risk_pct <= 0) {
    errors.push("Risk per trade must be greater than 0%.");
  }
  if (!Number.isFinite(params.stop_atr) || params.stop_atr <= 0) {
    errors.push("Stop multiplier must be greater than 0.");
  }
  if (!Number.isFinite(params.take_profit_r) || params.take_profit_r <= 0) {
    errors.push("Target R must be greater than 0.");
  }
  if (!Number.isFinite(params.cost_bps) || params.cost_bps < 0) {
    errors.push("Costs cannot be negative.");
  }

  if (params.risk_pct > 3) {
    warnings.push(`${params.risk_pct}% risk per trade is high. 3 losing trades = ${(params.risk_pct * 3).toFixed(1)}% drawdown. Consider 1–2% for real accounts.`);
  }
  if (params.take_profit_r < 1.5 && params.risk_pct >= 1) {
    warnings.push(`Target ${params.take_profit_r}R with ${params.risk_pct}% risk means you need a win rate above ${(100 / (1 + params.take_profit_r)).toFixed(0)}% just to break even.`);
  }
  if (params.cost_bps > 8) {
    warnings.push(`${params.cost_bps} bps costs are high (retail broker spread). Actual fills may vary — this will eat into profits significantly.`);
  }

  return { errors, warnings };
}

export function StrategyLab({ symbol, onSymbol }: { symbol: string; onSymbol: (s: string) => void }) {
  const strategies = useAsync(() => api.strategies(), []);
  const [selected, setSelected] = useState("donchian_breakout");
  const [params, setParams] = useState<Params>(DEFAULTS);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState(false);
  const [advisorChoice, setAdvisorChoice] = useState<number | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const tradable = TRADABLE.some((m) => m.symbol === symbol) ? symbol : "GOLD_FUT";

  const { errors: validErrors, warnings: validWarns } = validateParams(params);

  const run = async () => {
    if (validErrors.length > 0) return;
    setRunning(true);
    setError(null);
    setExported(false);
    try {
      setResult(await api.backtest(selected, tradable, { ...params }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const set = <K extends keyof Params>(key: K, value: Params[K]) => setParams((p) => ({ ...p, [key]: value }));
  const applyPreset = (preset: (typeof PARAM_PRESETS)[number]) => setParams((p) => ({ ...p, ...preset.params }));
  const info = strategies.data?.find((s) => s.id === selected);
  const guide = STRATEGY_GUIDES[selected];
  const m = result?.metrics;
  const decimals = findMarket(result?.symbol ?? tradable).decimals;

  const advisorRecs = advisorChoice !== null
    ? ADVISOR_OPTIONS[0].choices[advisorChoice].strategies
    : null;

  const curve = useMemo(
    () => ({
      equity: result?.equity_curve.map((p) => ({ time: p.time, value: p.equity })) ?? [],
      drawdown: result?.equity_curve.map((p) => ({ time: p.time, value: p.drawdown_pct })) ?? [],
    }),
    [result],
  );

  const exportStats = () => {
    if (!m || m.win_rate_pct == null || m.avg_win_r == null) return;
    saveStrategyStats({
      source: `${result!.strategy.name} on ${findMarket(result!.symbol).name}`,
      win_rate: m.win_rate_pct / 100,
      reward_risk: Math.max(0.1, m.avg_win_r / Math.abs(m.avg_loss_r ?? -1)),
      trades_per_day: Math.max(0.2, (m.trades_per_month ?? 4) / 21),
    });
    setExported(true);
  };

  return (
    <>
      <section className="page-head">
        <div>
          <h1>Strategy Lab</h1>
          <p className="muted">
            Backtest classic rule-based strategies on daily data with realistic fills, ATR-based stops, and
            fixed risk per trade. Use the advisor below if you're unsure which strategy to test.
          </p>
        </div>
      </section>

      {/* Strategy Advisor */}
      <div className="advisor">
        <h4>🧭 Which strategy should I test?</h4>
        <div className="advisor-grid">
          {ADVISOR_OPTIONS[0].choices.map((c, i) => (
            <button
              key={c.label}
              type="button"
              className={`advisor-opt${advisorChoice === i ? " selected" : ""}`}
              onClick={() => setAdvisorChoice(i === advisorChoice ? null : i)}
            >
              <strong>{c.label}</strong>
              <small>{c.hint}</small>
            </button>
          ))}
        </div>
        {advisorRecs && advisorRecs.length > 0 && (
          <div className="advisor-rec">
            <span>✅ Recommended:</span>
            <span>
              {strategies.data
                ?.filter((s) => advisorRecs.includes(s.id))
                .map((s) => (
                  <strong
                    key={s.id}
                    style={{ cursor: "pointer", marginRight: 8 }}
                    onClick={() => setSelected(s.id)}
                  >
                    {s.name}
                  </strong>
                ))}
            </span>
            <span className="muted" style={{ marginLeft: "auto", fontSize: 11 }}>Click a name to select it</span>
          </div>
        )}
      </div>

      <div className="strategy-cards">
        {strategies.status === "loading" && <Skeleton lines={3} />}
        {strategies.data?.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`strategy-card ${s.id === selected ? "active" : ""}`}
            onClick={() => setSelected(s.id)}
          >
            <span className="eyebrow">{s.style}</span>
            <strong>{s.name}</strong>
            <span className="muted small">{s.summary}</span>
            {advisorRecs?.includes(s.id) && (
              <span style={{ fontSize: 10, color: "var(--accent)", fontWeight: 700, marginTop: 2 }}>⭐ Recommended</span>
            )}
          </button>
        ))}
      </div>

      <div className="lab">
        <Card title="Setup" className="lab-form">
          {/* Quick presets */}
          <div style={{ marginBottom: 12 }}>
            <span className="eyebrow" style={{ display: "block", marginBottom: 6 }}>Quick presets</span>
            <div className="preset-strip">
              {PARAM_PRESETS.map((p) => (
                <button key={p.label} type="button" className="preset-btn" title={p.desc} onClick={() => applyPreset(p)}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="form">
            <label>
              Market
              <select value={tradable} onChange={(e) => onSymbol(e.target.value)}>
                {TRADABLE.map((mk) => (
                  <option key={mk.symbol} value={mk.symbol}>
                    {mk.label} · {mk.name}
                  </option>
                ))}
              </select>
              <span className="field-help">The instrument the strategy will be tested on.</span>
            </label>
            <label>
              History to test
              <select value={params.period} onChange={(e) => set("period", e.target.value)}>
                <option value="2y">2 years — faster, less data</option>
                <option value="5y">5 years — recommended</option>
                <option value="10y">10 years — full market cycles</option>
              </select>
              <span className="field-help">More history = more reliable results, but includes older market regimes.</span>
            </label>
            <label>
              Trade direction
              <select value={params.direction} onChange={(e) => set("direction", e.target.value)}>
                <option value="both">Long & short (both ways)</option>
                <option value="long_only">Long only (buy only)</option>
                <option value="short_only">Short only (sell only)</option>
              </select>
              <span className="field-help">Long = buy expecting price to rise. Short = sell expecting price to fall.</span>
            </label>
            <NumberField
              label="Risk per trade"
              value={params.risk_pct}
              step={0.25}
              min={0.1}
              max={10}
              suffix="%"
              onChange={(v) => set("risk_pct", v)}
              help={`${Number.isFinite(params.risk_pct) && Number.isFinite(params.starting_balance) ? `= $${((params.starting_balance * params.risk_pct) / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })} on a $${params.starting_balance.toLocaleString("en-US", { maximumFractionDigits: 0 })} account` : "% of your account balance risked on each trade"}`}
              warn={params.risk_pct > 3 ? `⚠ ${params.risk_pct}% is aggressive — consider 0.5–2% for real trading` : undefined}
            />
            <NumberField
              label="Stop loss width (× ATR)"
              value={params.stop_atr}
              step={0.25}
              min={0.5}
              max={6}
              onChange={(v) => set("stop_atr", v)}
              help="How wide the stop-loss is, as a multiple of the Average True Range (ATR). ATR = average daily price movement. 2× ATR is the most common setting."
            />
            <NumberField
              label="Profit target (R multiple)"
              value={params.take_profit_r}
              step={0.5}
              min={0.5}
              max={10}
              suffix="R"
              onChange={(v) => set("take_profit_r", v)}
              help={`Target = ${params.take_profit_r}× your risk. If you risk $100, target is $${params.take_profit_r * 100}. Break-even win rate = ${(100 / (1 + (Number.isFinite(params.take_profit_r) ? params.take_profit_r : 2))).toFixed(0)}%`}
            />
            <NumberField
              label="Transaction costs"
              value={params.cost_bps}
              step={0.5}
              min={0}
              max={30}
              suffix="bps"
              onChange={(v) => set("cost_bps", v)}
              help={`${Number.isFinite(params.cost_bps) && Number.isFinite(params.starting_balance) && Number.isFinite(params.risk_pct) ? `1 bps = 0.01% of trade value. ${params.cost_bps} bps per side ≈ ${(params.cost_bps / 100).toFixed(2)}% roundtrip. Covers broker spread + commission.` : "Broker spread + commission. 1 bps = 0.01% of position size. Typical: 1–3 bps futures, 3–8 bps CFD/spot."}`}
            />
            <NumberField
              label="Starting account balance"
              value={params.starting_balance}
              step={10000}
              min={1000}
              max={10_000_000}
              prefix="$"
              onChange={(v) => set("starting_balance", v)}
              help="Your simulated account size in US dollars. Affects position sizing but not win/loss percentages."
            />
          </div>

          {/* Validation banners */}
          {validErrors.length > 0 && (
            <div className="val-banner error" style={{ marginBottom: 10 }}>
              <strong>Fix before running:</strong>
              <ul>{validErrors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
          {validWarns.length > 0 && validErrors.length === 0 && (
            <div className="val-banner warn" style={{ marginBottom: 10 }}>
              <strong>⚠ Heads up:</strong>
              <ul>{validWarns.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary"
            onClick={run}
            disabled={running || validErrors.length > 0}
          >
            {running ? "Running…" : `Run backtest on ${findMarket(tradable).label}`}
          </button>
          {tradable !== symbol && (
            <p className="muted small" style={{ marginTop: 6 }}>Macro series (DXY, US10Y) are not tradable; using Gold Futures.</p>
          )}

          {/* Strategy detail guide */}
          {info && (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ width: "100%", justifyContent: "center", fontSize: 12 }}
                onClick={() => setShowGuide((v) => !v)}
              >
                {showGuide ? "▲ Hide strategy guide" : "▼ How does this strategy work?"}
              </button>

              {showGuide && guide && (
                <div className="strategy-guide">
                  <h5>{info.name} — Detailed Guide</h5>
                  <div className="guide-grid">
                    <div className="guide-block">
                      <span className="eyebrow">📍 Entry rule</span>
                      <p>{guide.entry}</p>
                    </div>
                    <div className="guide-block">
                      <span className="eyebrow">🛑 Stop placement</span>
                      <p>{guide.stop}</p>
                    </div>
                    <div className="guide-block">
                      <span className="eyebrow">🎯 Profit target</span>
                      <p>{guide.target}</p>
                    </div>
                    <div className="guide-block">
                      <span className="eyebrow">🚫 When to avoid</span>
                      <p>{guide.avoid}</p>
                    </div>
                  </div>
                  <div style={{ marginTop: 12 }}>
                    <span className="eyebrow" style={{ display: "block", marginBottom: 6 }}>💡 Risk management rules</span>
                    <ul className="guide-steps">
                      {guide.riskManagement.map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  </div>
                  <div style={{ marginTop: 12, padding: "10px 12px", background: "var(--surface)", borderRadius: 8, border: "1px solid var(--border)" }}>
                    <span className="eyebrow" style={{ display: "block", marginBottom: 4 }}>📋 Backtester rules</span>
                    <ul className="guide-steps">
                      {info.rules.map((r) => <li key={r}>{r}</li>)}
                    </ul>
                    <p style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 8 }}>
                      <strong>Works best:</strong> {info.best_for} · <strong>Watch out:</strong> {info.risks}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="lab-results">
          {error && <Notice>{error}</Notice>}
          {!result && !error && (
            <Card title="Results">
              <p className="muted">Select a strategy above, pick your market and risk settings, then click Run backtest.</p>
              <p className="muted small" style={{ marginTop: 8 }}>
                Tip: use the <strong>Quick presets</strong> to auto-fill sensible values, then customise from there.
              </p>
            </Card>
          )}
          {result && m && (
            <>
              <div className="tiles">
                <Tile label="Total return" value={percent(m.total_return_pct)} tone={m.total_return_pct >= 0 ? "up" : "down"} sub={`Buy & hold ${percent(m.buy_and_hold_pct)}`} />
                <Tile label="Win rate" value={m.win_rate_pct == null ? "—" : `${m.win_rate_pct}%`} sub={`${m.trades} trades total`} />
                <Tile label="Expectancy" value={m.expectancy_r == null ? "—" : `${m.expectancy_r > 0 ? "+" : ""}${m.expectancy_r}R`} tone={(m.expectancy_r ?? 0) > 0 ? "up" : "down"} sub="avg profit per trade" />
                <Tile label="Profit factor" value={m.profit_factor?.toFixed(2) ?? "—"} sub={`Sharpe ${m.sharpe ?? "—"}`} />
                <Tile label="Max drawdown" value={`${m.max_drawdown_pct}%`} tone="down" sub={`${m.max_consecutive_losses} losses in a row`} />
                <Tile label="Avg win / loss" value={`${m.avg_win_r ?? "—"}R / ${m.avg_loss_r ?? "—"}R`} sub={`${m.trades_per_month ?? "—"} trades/month`} />
              </div>

              {m.expectancy_r != null && m.expectancy_r <= 0 && (
                <div className="val-banner error">
                  <strong>⚠ Negative edge</strong>
                  <ul>
                    <li>Expectancy {m.expectancy_r}R — this strategy lost money with these settings on this market.</li>
                    <li>Try a wider target R, a tighter stop multiplier, or a different strategy.</li>
                    <li>Do not trade a negative-expectancy strategy on a live account.</li>
                  </ul>
                </div>
              )}

              <Card
                title={`Equity · ${result.strategy.name} · ${findMarket(result.symbol).name}`}
                aside={
                  <button type="button" className="btn" onClick={exportStats} disabled={!m.trades}>
                    {exported ? "Sent to Prop Eval ✓" : "Use in Prop Eval →"}
                  </button>
                }
              >
                <EquityChart
                  points={curve.equity}
                  drawdown={curve.drawdown}
                  baseline={params.starting_balance}
                  height={320}
                  format={(v) => price(v, 0)}
                />
                <p className="muted small">{result.disclaimer}</p>
              </Card>

              <Card title={`Trades (${result.trades.length})`}>
                {result.trades.length === 0 ? (
                  <p className="muted">No trades triggered in this period. Try a longer history or a different market.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Side</th>
                          <th>Entry date @ price</th>
                          <th>Exit date @ price</th>
                          <th>Exit reason</th>
                          <th>R multiple</th>
                          <th>Profit / Loss ($)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...result.trades].reverse().slice(0, 60).map((t) => (
                          <tr key={t.entry_time}>
                            <td><Pill tone={t.side === "long" ? "up" : "down"}>{t.side}</Pill></td>
                            <td className="mono">{shortDate(t.entry_time)} @ {price(t.entry_price, decimals)}</td>
                            <td className="mono">{shortDate(t.exit_time)} @ {price(t.exit_price, decimals)}</td>
                            <td className="muted">{t.exit_reason.replace("_", " ")}</td>
                            <td className={`mono tone-${t.r_multiple >= 0 ? "up" : "down"}`} title="How many R (risk units) the trade made or lost">{t.r_multiple.toFixed(2)}R</td>
                            <td className={`mono tone-${t.pnl >= 0 ? "up" : "down"}`}>{t.pnl >= 0 ? "+" : ""}${price(t.pnl, 0)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {result.trades.length > 60 && (
                      <p className="muted small" style={{ padding: "8px 12px" }}>Showing last 60 of {result.trades.length} trades.</p>
                    )}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "up" | "down" }) {
  return (
    <div className="tile">
      <span className="eyebrow">{label}</span>
      <strong className={`mono ${tone ? `tone-${tone}` : ""}`}>{value}</strong>
      {sub && <small className="muted">{sub}</small>}
    </div>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  step = 1,
  min,
  max,
  suffix,
  prefix,
  help,
  warn,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  prefix?: string;
  help?: string;
  warn?: string;
}) {
  const isInvalid = !Number.isFinite(value) || (min !== undefined && value < min) || (max !== undefined && value > max);
  return (
    <label className={isInvalid ? "input-error" : warn ? "input-warn" : ""}>
      {label}
      <span className={prefix ? "input-prefix input-wrap" : "input-wrap"}>
        {prefix && <span className="prefix-symbol">{prefix}</span>}
        <input
          type="number"
          inputMode="decimal"
          value={Number.isFinite(value) ? value : ""}
          step={step}
          min={min}
          max={max}
          onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
        />
        {suffix && <span className="suffix">{suffix}</span>}
      </span>
      {help && !warn && <span className="field-help">{help}</span>}
      {warn && <span className="field-warn">⚠ {warn}</span>}
      {isInvalid && <span className="field-error">⛔ {min !== undefined && (!Number.isFinite(value) || value < min) ? `Minimum is ${min}` : max !== undefined && value > max ? `Maximum is ${max}` : "Invalid value"}</span>}
    </label>
  );
}
