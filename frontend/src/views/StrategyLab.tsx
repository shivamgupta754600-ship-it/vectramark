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
  starting_balance: 100000,
};

export function StrategyLab({ symbol, onSymbol }: { symbol: string; onSymbol: (s: string) => void }) {
  const strategies = useAsync(() => api.strategies(), []);
  const [selected, setSelected] = useState("donchian_breakout");
  const [params, setParams] = useState<Params>(DEFAULTS);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState(false);
  const tradable = TRADABLE.some((m) => m.symbol === symbol) ? symbol : "GOLD_FUT";

  const run = async () => {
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
  const info = strategies.data?.find((s) => s.id === selected);
  const m = result?.metrics;
  const decimals = findMarket(result?.symbol ?? tradable).decimals;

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
            Backtest classic rule-based strategies on daily data with realistic fills, ATR stops, and fixed
            risk per trade.
          </p>
        </div>
      </section>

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
          </button>
        ))}
      </div>

      <div className="lab">
        <Card title="Setup" className="lab-form">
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
            </label>
            <label>
              History
              <select value={params.period} onChange={(e) => set("period", e.target.value)}>
                <option value="2y">2 years</option>
                <option value="5y">5 years</option>
                <option value="10y">10 years</option>
              </select>
            </label>
            <label>
              Direction
              <select value={params.direction} onChange={(e) => set("direction", e.target.value)}>
                <option value="both">Long & short</option>
                <option value="long_only">Long only</option>
                <option value="short_only">Short only</option>
              </select>
            </label>
            <NumberField label="Risk per trade %" value={params.risk_pct} step={0.25} min={0.1} max={5} onChange={(v) => set("risk_pct", v)} />
            <NumberField label="Stop (× ATR)" value={params.stop_atr} step={0.25} min={0.5} max={6} onChange={(v) => set("stop_atr", v)} />
            <NumberField label="Target (R)" value={params.take_profit_r} step={0.5} min={0.5} max={10} onChange={(v) => set("take_profit_r", v)} />
            <NumberField label="Costs (bps per side)" value={params.cost_bps} step={0.5} min={0} max={20} onChange={(v) => set("cost_bps", v)} />
            <NumberField label="Starting balance" value={params.starting_balance} step={10000} min={1000} max={10000000} onChange={(v) => set("starting_balance", v)} />
          </div>
          <button type="button" className="btn btn-primary" onClick={run} disabled={running}>
            {running ? "Running…" : `Run backtest on ${findMarket(tradable).label}`}
          </button>
          {tradable !== symbol && (
            <p className="muted small">Macro series are not tradable; using Gold Futures.</p>
          )}
          {info && (
            <div className="rules">
              <span className="eyebrow">Rules</span>
              <ul>
                {info.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <p className="small">
                <strong>Works best:</strong> {info.best_for}
              </p>
              <p className="small">
                <strong>Watch out:</strong> {info.risks}
              </p>
            </div>
          )}
        </Card>

        <div className="lab-results">
          {error && <Notice>{error}</Notice>}
          {!result && !error && (
            <Card title="Results">
              <p className="muted">Pick a strategy and market, then run the backtest.</p>
            </Card>
          )}
          {result && m && (
            <>
              <div className="tiles">
                <Tile label="Total return" value={percent(m.total_return_pct)} tone={m.total_return_pct >= 0 ? "up" : "down"} sub={`Buy & hold ${percent(m.buy_and_hold_pct)}`} />
                <Tile label="Win rate" value={m.win_rate_pct == null ? "—" : `${m.win_rate_pct}%`} sub={`${m.trades} trades`} />
                <Tile label="Expectancy" value={m.expectancy_r == null ? "—" : `${m.expectancy_r > 0 ? "+" : ""}${m.expectancy_r}R`} tone={(m.expectancy_r ?? 0) > 0 ? "up" : "down"} sub="per trade" />
                <Tile label="Profit factor" value={m.profit_factor?.toFixed(2) ?? "—"} sub={`Sharpe ${m.sharpe ?? "—"}`} />
                <Tile label="Max drawdown" value={`${m.max_drawdown_pct}%`} tone="down" sub={`${m.max_consecutive_losses} losses in a row`} />
                <Tile label="Avg win / loss" value={`${m.avg_win_r ?? "—"}R / ${m.avg_loss_r ?? "—"}R`} sub={`${m.trades_per_month ?? "—"} trades / month`} />
              </div>

              <Card
                title={`Equity · ${result.strategy.name} · ${findMarket(result.symbol).name}`}
                aside={
                  <button type="button" className="btn" onClick={exportStats} disabled={!m.trades}>
                    {exported ? "Sent to Prop Eval ✓" : "Use stats in Prop Eval"}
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
                  <p className="muted">No trades triggered in this period.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Side</th>
                          <th>Entry</th>
                          <th>Exit</th>
                          <th>Reason</th>
                          <th>R</th>
                          <th>P&L</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...result.trades].reverse().slice(0, 60).map((t) => (
                          <tr key={t.entry_time}>
                            <td><Pill tone={t.side === "long" ? "up" : "down"}>{t.side}</Pill></td>
                            <td className="mono">{shortDate(t.entry_time)} @ {price(t.entry_price, decimals)}</td>
                            <td className="mono">{shortDate(t.exit_time)} @ {price(t.exit_price, decimals)}</td>
                            <td className="muted">{t.exit_reason.replace("_", " ")}</td>
                            <td className={`mono tone-${t.r_multiple >= 0 ? "up" : "down"}`}>{t.r_multiple.toFixed(2)}</td>
                            <td className={`mono tone-${t.pnl >= 0 ? "up" : "down"}`}>{price(t.pnl, 0)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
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
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <label>
      {label}
      <span className="input-wrap">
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
    </label>
  );
}
