import { useEffect, useMemo, useState } from "react";
import { api, type EvalRules, type PropEvalResponse, type TraderProfile } from "../api";
import { Card, Notice, Pill } from "../components/Card";
import { price } from "../format";
import { TRADABLE, findMarket } from "../markets";
import { loadStrategyStats } from "../shared";
import { useAsync } from "../useAsync";
import { NumberField, Tile } from "./StrategyLab";

export function RiskView({ symbol }: { symbol: string }) {
  return (
    <>
      <section className="page-head">
        <div>
          <h1>Risk &amp; Prop Eval</h1>
          <p className="muted">
            Size every trade by risking a fixed dollar amount, not gut feeling. Then simulate a funded
            account challenge to see if your edge is good enough — before paying for one.
          </p>
        </div>
      </section>
      <div className="risk-top">
        <PositionSizer symbol={symbol} />
        <MoneyRules />
      </div>
      <EvalSimulator />
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Position size calculator
───────────────────────────────────────────────────────────────────────── */

function PositionSizer({ symbol }: { symbol: string }) {
  const initial = TRADABLE.some((m) => m.symbol === symbol) ? symbol : "XAUUSD";
  const [market, setMarket] = useState(initial);
  const [account, setAccount] = useState(100_000);
  const [riskPct, setRiskPct] = useState(1);
  const [entry, setEntry] = useState(NaN);
  const [stop, setStop] = useState(NaN);
  const [side, setSide] = useState<"long" | "short">("long");
  const meta = findMarket(market);
  const history = useAsync(() => api.history(market), [market]);

  useEffect(() => {
    const last = history.data?.data.at(-1)?.close;
    if (last) {
      setEntry(Number(last.toFixed(meta.decimals)));
      setStop(Number((side === "long" ? last * 0.99 : last * 1.01).toFixed(meta.decimals)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history.data]);

  const riskCash = (account * riskPct) / 100;
  const distance = Math.abs(entry - stop);
  const wrongSide = side === "long" ? stop >= entry : stop <= entry;
  const valid = Number.isFinite(distance) && distance > 0 && !wrongSide
    && Number.isFinite(account) && account > 0
    && Number.isFinite(riskPct) && riskPct > 0;
  const sign = side === "long" ? 1 : -1;

  // Validate inputs
  const errors: string[] = [];
  const warns: string[] = [];
  if (Number.isFinite(entry) && Number.isFinite(stop) && wrongSide) {
    errors.push(`For a ${side} trade, your stop must be ${side === "long" ? "BELOW" : "ABOVE"} your entry price.`);
  }
  if (Number.isFinite(riskPct) && riskPct > 2) {
    warns.push(`${riskPct}% risk per trade is high. Most funded-account rules allow 4–5% daily loss — that's just ${Math.floor(5 / riskPct)} losing trades before hitting the daily limit.`);
  }
  if (Number.isFinite(account) && account < 1000) {
    errors.push("Account balance must be at least $1,000.");
  }

  return (
    <Card title="Position size calculator">
      <div style={{ marginBottom: 10, padding: "8px 12px", background: "var(--accent-soft)", borderRadius: 8, fontSize: 12, color: "var(--text-dim)", lineHeight: 1.5 }}>
        <strong>How to use:</strong> Enter your account size, choose how much % of it you want to risk, then enter where you'd enter and where your stop-loss would be. The calculator tells you exactly how many contracts or lots to buy.
      </div>

      <div className="form form-2">
        <label>
          Market
          <select value={market} onChange={(e) => setMarket(e.target.value)}>
            {TRADABLE.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.label} · {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Trade direction
          <select value={side} onChange={(e) => setSide(e.target.value as "long" | "short")}>
            <option value="long">Long (buying — expect price to go up)</option>
            <option value="short">Short (selling — expect price to go down)</option>
          </select>
        </label>
        <NumberField
          label="Account balance"
          prefix="$"
          value={account}
          step={1000}
          min={1000}
          onChange={setAccount}
          help="Your total trading capital in US dollars."
        />
        <NumberField
          label="Risk per trade"
          value={riskPct}
          step={0.25}
          min={0.1}
          max={10}
          suffix="%"
          onChange={setRiskPct}
          help={Number.isFinite(account) && Number.isFinite(riskPct) ? `= $${((account * riskPct) / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })} at risk on this trade` : "% of your account you are willing to lose if the stop is hit"}
          warn={Number.isFinite(riskPct) && riskPct > 2 ? `${riskPct}% per trade — consider 0.5–1% for prop challenges` : undefined}
        />
        <NumberField
          label="Entry price"
          prefix={meta.type === "futures" || meta.type === "index" ? undefined : "$"}
          value={entry}
          step={1 / 10 ** meta.decimals}
          onChange={setEntry}
          help={`The price at which you plan to ${side === "long" ? "buy" : "sell short"}. Auto-filled with latest ${meta.label} price.`}
        />
        <NumberField
          label="Stop-loss price"
          prefix={meta.type === "futures" || meta.type === "index" ? undefined : "$"}
          value={stop}
          step={1 / 10 ** meta.decimals}
          onChange={setStop}
          help={side === "long"
            ? "Your stop-loss must be BELOW entry. If price falls here, you exit with a controlled loss."
            : "Your stop-loss must be ABOVE entry. If price rises here, you exit with a controlled loss."}
          warn={wrongSide && Number.isFinite(stop) ? `Stop must be ${side === "long" ? "below" : "above"} entry for a ${side} trade` : undefined}
        />
      </div>

      {errors.map((e) => <Notice key={e} tone="error">{e}</Notice>)}
      {warns.map((w) => <div key={w} className="risk-warning">⚠ {w}</div>)}

      {valid && (
        <>
          <div className="sizer-summary">
            <div>
              <span className="eyebrow">Cash at risk</span>
              <strong className="mono">${price(riskCash, 0)}</strong>
              <span className="sizer-hint">{riskPct}% of your ${account.toLocaleString("en-US", { maximumFractionDigits: 0 })} account</span>
            </div>
            <div>
              <span className="eyebrow">Stop distance</span>
              <strong className="mono">{price(distance, meta.decimals)}</strong>
              <span className="sizer-hint">{((distance / entry) * 100).toFixed(2)}% from entry</span>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table compact">
              <thead>
                <tr>
                  <th>Contract type</th>
                  <th>$ per 1-point move</th>
                  <th>Size to trade</th>
                  <th>Actual $ at risk</th>
                </tr>
              </thead>
              <tbody>
                {(meta.contracts ?? []).map((c) => {
                  const raw = riskCash / (distance * c.pointValue);
                  const isLot = c.unit.includes("lot");
                  const size = isLot ? Math.floor(raw * 100) / 100 : Math.floor(raw);
                  return (
                    <tr key={c.unit} title={c.note}>
                      <td>{c.unit}</td>
                      <td className="mono">${price(c.pointValue, c.pointValue < 1 ? 2 : 0)}</td>
                      <td className="mono">
                        <strong>{size}</strong>
                      </td>
                      <td className={`mono ${size === 0 ? "tone-down" : "muted"}`}>
                        {size === 0
                          ? "⚠ Below 1 unit — account too small or stop too tight"
                          : `$${price(size * distance * c.pointValue, 0)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="targets">
            {[1, 2, 3].map((r) => (
              <span key={r} className="target">
                <small>{r}R target</small>
                <span className="mono">{price(entry + sign * distance * r, meta.decimals)}</span>
                <small className="tone-up">+${price(riskCash * r, 0)}</small>
              </span>
            ))}
          </div>
          {meta.contracts?.some((c) => c.note) && (
            <p className="muted small">{meta.contracts.find((c) => c.note)?.note}.</p>
          )}
        </>
      )}
    </Card>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Money management guide
───────────────────────────────────────────────────────────────────────── */

export function lossStreakProbability(winRate: number, streak: number, trades: number): number {
  const p = Math.min(Math.max(winRate, 0), 1);
  const q = 1 - p;
  let dist = new Array<number>(streak).fill(0);
  dist[0] = 1;
  let reached = 0;
  for (let t = 0; t < trades; t += 1) {
    const next = new Array<number>(streak).fill(0);
    for (let s = 0; s < streak; s += 1) {
      next[0] += dist[s] * p;
      if (s + 1 === streak) reached += dist[s] * q;
      else next[s + 1] += dist[s] * q;
    }
    dist = next;
  }
  return reached;
}

function MoneyRules() {
  const [winRate, setWinRate] = useState(45);
  const [risk, setRisk] = useState(1);
  const p = winRate / 100;
  const streaks = [5, 8, 10].map((n) => ({
    n,
    chance: lossStreakProbability(p, n, 100),
    drawdown: (1 - (1 - risk / 100) ** n) * 100,
  }));

  return (
    <Card title="Money management essentials">
      <ul className="principles">
        <li>
          <strong>Risk a fixed 0.5–1% per trade.</strong> Always size from your stop-loss distance, never
          from a gut feeling. This is the single most important rule.
        </li>
        <li>
          <strong>Set a personal daily stop at half the account's daily limit.</strong> If the challenge
          allows 5% daily loss, stop trading at −2.5% for the day.
        </li>
        <li>
          <strong>Think in R (risk multiples).</strong> A 40% win rate is profitable at 2R targets.
          Break-even win rate = 1 ÷ (1 + R). You don't need to win most trades.
        </li>
        <li>
          <strong>Losing streaks are mathematically guaranteed.</strong> At 50% win rate, 5 losses in a
          row will happen in almost every 100-trade sample. Plan for it, don't panic.
        </li>
      </ul>

      <p className="eyebrow" style={{ marginBottom: 8 }}>Losing streak probability calculator</p>
      <div className="form form-2" style={{ marginBottom: 12 }}>
        <NumberField
          label="Your win rate"
          value={winRate}
          step={1}
          min={1}
          max={99}
          suffix="%"
          onChange={setWinRate}
          help="Enter your historical or expected win rate. e.g. 45 means you win 45% of trades."
        />
        <NumberField
          label="Risk per trade"
          value={risk}
          step={0.25}
          min={0.1}
          max={10}
          suffix="%"
          onChange={setRisk}
          help="Your risk per trade as % of account. Used to calculate drawdown from each streak."
        />
      </div>
      <div className="table-wrap">
        <table className="data-table compact">
          <thead>
            <tr>
              <th>Losing streak</th>
              <th>Probability in 100 trades</th>
              <th>Drawdown it causes</th>
            </tr>
          </thead>
          <tbody>
            {streaks.map((s) => (
              <tr key={s.n}>
                <td>{s.n} losses in a row</td>
                <td className="mono">
                  <strong className={s.chance > 0.5 ? "tone-down" : s.chance > 0.2 ? "tone-flat" : ""}>
                    {Number.isFinite(s.chance) ? `${(s.chance * 100).toFixed(0)}%` : "—"}
                  </strong>
                </td>
                <td className="mono tone-down">−{s.drawdown.toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginTop: 8 }}>
        A {streaks[0].chance > 0.5 ? "likely" : "possible"} {streaks[0].n}-loss streak at {winRate}% win rate
        causes {streaks[0].drawdown.toFixed(1)}% drawdown at {risk}% risk per trade.
        {streaks[0].drawdown > 10 && " That would breach most prop evaluation drawdown limits."}
      </p>
      <div className="breakeven">
        {[1, 1.5, 2, 3].map((r) => (
          <span key={r}>
            <small>{r}R target needs at least</small>
            <strong className="mono">{(100 / (1 + r)).toFixed(0)}% wins</strong>
          </span>
        ))}
      </div>
    </Card>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Prop evaluation simulator
───────────────────────────────────────────────────────────────────────── */

const DEFAULT_RULES: EvalRules = {
  account_size: 100_000,
  profit_target_pct: 10,
  max_daily_loss_pct: 5,
  max_drawdown_pct: 10,
  drawdown_type: "static",
  min_trading_days: 4,
  max_trading_days: 60,
};

const DEFAULT_TRADER: TraderProfile = {
  win_rate: 0.45,
  reward_risk: 2,
  risk_pct: 1,
  trades_per_day: 2,
  daily_stop_pct: 2.5,
};

function validateEvalInputs(rules: EvalRules, trader: TraderProfile): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Hard errors — these will produce nonsense results
  if (!Number.isFinite(rules.account_size) || rules.account_size < 1000) {
    errors.push("Account size must be at least $1,000.");
  }
  if (!Number.isFinite(rules.profit_target_pct) || rules.profit_target_pct <= 0) {
    errors.push("Profit target % must be greater than 0.");
  }
  if (!Number.isFinite(rules.max_daily_loss_pct) || rules.max_daily_loss_pct <= 0) {
    errors.push("Max daily loss % must be greater than 0.");
  }
  if (!Number.isFinite(rules.max_drawdown_pct) || rules.max_drawdown_pct <= 0) {
    errors.push("Max drawdown % must be greater than 0.");
  }
  if (rules.max_daily_loss_pct >= rules.max_drawdown_pct) {
    errors.push("Max daily loss should be less than max drawdown — otherwise a single bad day ends the challenge.");
  }
  if (!Number.isFinite(trader.win_rate) || trader.win_rate <= 0 || trader.win_rate >= 1) {
    errors.push("Win rate must be between 1% and 99%.");
  }
  if (!Number.isFinite(trader.reward_risk) || trader.reward_risk <= 0) {
    errors.push("Reward:risk must be greater than 0. e.g. enter 2 for 2:1 (target twice the stop).");
  }
  if (!Number.isFinite(trader.risk_pct) || trader.risk_pct <= 0) {
    errors.push("Risk per trade % must be greater than 0.");
  }
  if (!Number.isFinite(trader.trades_per_day) || trader.trades_per_day <= 0) {
    errors.push("Trades per day must be greater than 0.");
  }

  // Warnings — not broken but risky
  const expectancy = trader.win_rate * trader.reward_risk - (1 - trader.win_rate);
  if (expectancy <= 0) {
    warnings.push(`Negative expectancy: ${expectancy.toFixed(3)}R per trade. At ${(trader.win_rate * 100).toFixed(0)}% win rate + ${trader.reward_risk}R target, you need a win rate above ${(100 / (1 + trader.reward_risk)).toFixed(0)}% to be profitable. Improve your edge before simulating.`);
  }
  const tradesBeforeDailyBreach = Math.floor(rules.max_daily_loss_pct / trader.risk_pct);
  if (tradesBeforeDailyBreach < 3) {
    warnings.push(`Only ${tradesBeforeDailyBreach} consecutive losses hit the daily loss limit at ${trader.risk_pct}% risk. Reduce risk to ${(rules.max_daily_loss_pct / 3).toFixed(2)}% or lower.`);
  }
  if (trader.risk_pct * 10 > rules.max_drawdown_pct) {
    warnings.push(`${trader.risk_pct}% risk means 10 losing trades = ${(trader.risk_pct * 10).toFixed(1)}% drawdown, which exceeds your ${rules.max_drawdown_pct}% max drawdown.`);
  }
  if (trader.daily_stop_pct != null && trader.daily_stop_pct >= rules.max_daily_loss_pct) {
    warnings.push(`Personal daily stop (${trader.daily_stop_pct}%) should be LESS than the challenge's daily loss limit (${rules.max_daily_loss_pct}%). Set it to around ${(rules.max_daily_loss_pct / 2).toFixed(1)}%.`);
  }
  if (rules.min_trading_days > rules.max_trading_days) {
    errors.push("Minimum trading days cannot exceed maximum trading days.");
  }

  return { errors, warnings };
}

function EvalSimulator() {
  const presets = useAsync(() => api.evalPresets(), []);
  const [rules, setRules] = useState<EvalRules>(DEFAULT_RULES);
  const [trader, setTrader] = useState<TraderProfile>(DEFAULT_TRADER);
  const [result, setResult] = useState<PropEvalResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const strategyStats = loadStrategyStats();

  const setRule = <K extends keyof EvalRules>(k: K, v: EvalRules[K]) => setRules((r) => ({ ...r, [k]: v }));
  const setTrade = <K extends keyof TraderProfile>(k: K, v: TraderProfile[K]) => setTrader((t) => ({ ...t, [k]: v }));

  const { errors: evalErrors, warnings: evalWarns } = validateEvalInputs(rules, trader);

  const run = async () => {
    if (evalErrors.length > 0) return;
    setRunning(true);
    setError(null);
    try {
      setResult(await api.simulateEval({ rules, trader, simulations: 5000, sample_paths: 40 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const importStats = () => {
    if (!strategyStats) return;
    setTrader((t) => ({
      ...t,
      win_rate: Number(strategyStats.win_rate.toFixed(3)),
      reward_risk: Number(strategyStats.reward_risk.toFixed(2)),
      trades_per_day: Number(Math.max(0.2, strategyStats.trades_per_day).toFixed(2)),
    }));
    setImported(strategyStats.source);
  };

  // Live expectancy for display
  const liveExpectancy = Number.isFinite(trader.win_rate) && Number.isFinite(trader.reward_risk)
    ? trader.win_rate * trader.reward_risk - (1 - trader.win_rate)
    : null;

  return (
    <Card title="Prop challenge simulator" className="eval">
      {/* Explainer */}
      <div style={{ marginBottom: 16, padding: "10px 14px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, fontSize: 12, lineHeight: 1.6, color: "var(--text-dim)" }}>
        <strong style={{ color: "var(--text)" }}>How this works:</strong> Enter the challenge rules your prop firm sets, then enter YOUR trading statistics. The simulator runs 5,000 random attempts using your stats to estimate your probability of passing. Run a backtest in Strategy Lab first, then click "Use in Prop Eval" to auto-fill your stats.
      </div>

      <div className="eval-layout">
        <div className="eval-inputs">
          {/* ── Challenge rules ── */}
          <span className="section-divider">Challenge rules (set by your prop firm)</span>

          <label>
            Challenge preset
            <select
              defaultValue=""
              onChange={(e) => {
                const preset = presets.data?.[e.target.value];
                if (preset) setRules({ ...preset.rules, account_size: rules.account_size });
              }}
            >
              <option value="" disabled>Choose a typical rule set…</option>
              {Object.entries(presets.data ?? {}).map(([id, p]) => (
                <option key={id} value={id}>{p.name}</option>
              ))}
            </select>
            <span className="field-help">Pick a preset to auto-fill challenge rules, then adjust as needed.</span>
          </label>

          <div className="form form-2">
            <NumberField
              label="Account size"
              prefix="$"
              value={rules.account_size}
              step={5000}
              min={1000}
              onChange={(v) => setRule("account_size", v)}
              help="The funded account size in US dollars. e.g. 100000 = $100k account."
            />
            <NumberField
              label="Profit target"
              value={rules.profit_target_pct}
              step={0.5}
              min={0.5}
              max={50}
              suffix="%"
              onChange={(v) => setRule("profit_target_pct", v)}
              help={`Must grow account by this % to pass. e.g. 10% = need $${Number.isFinite(rules.account_size) ? (rules.account_size * rules.profit_target_pct / 100).toLocaleString("en-US", { maximumFractionDigits: 0 }) : "—"} profit.`}
            />
            <NumberField
              label="Max daily loss"
              value={rules.max_daily_loss_pct}
              step={0.5}
              min={0.5}
              max={50}
              suffix="%"
              onChange={(v) => setRule("max_daily_loss_pct", v)}
              help={`If you lose more than ${Number.isFinite(rules.account_size) && Number.isFinite(rules.max_daily_loss_pct) ? `$${(rules.account_size * rules.max_daily_loss_pct / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "this amount"} in one day, you fail. Typical: 4–5%.`}
            />
            <NumberField
              label="Max total drawdown"
              value={rules.max_drawdown_pct}
              step={0.5}
              min={1}
              max={50}
              suffix="%"
              onChange={(v) => setRule("max_drawdown_pct", v)}
              help={`Your account can never drop more than ${rules.max_drawdown_pct}% from start (static) or peak (trailing). Typical: 8–12%.`}
            />
            <label>
              Drawdown type
              <select value={rules.drawdown_type} onChange={(e) => setRule("drawdown_type", e.target.value as EvalRules["drawdown_type"])}>
                <option value="static">Static — from starting balance only</option>
                <option value="trailing">Trailing — follows your highest balance</option>
              </select>
              <span className="field-help">Static is more forgiving. Trailing drawdown shrinks as you profit — the floor moves up with your peak balance.</span>
            </label>
            <NumberField
              label="Min trading days"
              value={rules.min_trading_days}
              min={0}
              max={30}
              onChange={(v) => setRule("min_trading_days", v)}
              help="Must trade at least this many days before you can reach the profit target."
            />
            <NumberField
              label="Max trading days"
              value={rules.max_trading_days}
              min={1}
              max={250}
              onChange={(v) => setRule("max_trading_days", v)}
              help="Must pass within this many calendar/trading days or you fail by timeout."
            />
          </div>

          {/* ── Your trading stats ── */}
          <span className="section-divider">Your trading statistics</span>

          {strategyStats && (
            <button type="button" className="btn btn-ghost" onClick={importStats} style={{ fontSize: 12 }}>
              📊 Import from Strategy Lab · {strategyStats.source}
            </button>
          )}
          {!strategyStats && (
            <p className="field-help" style={{ marginTop: 0 }}>
              Run a backtest in Strategy Lab and click "Use in Prop Eval" to auto-fill these fields.
            </p>
          )}
          {imported && <p className="small muted">✓ Using stats from: {imported}.</p>}

          <div className="form form-2">
            <NumberField
              label="Your win rate"
              value={Math.round(trader.win_rate * 1000) / 10}
              step={1}
              min={1}
              max={99}
              suffix="%"
              onChange={(v) => setTrade("win_rate", v / 100)}
              help={`Out of 100 trades, how many do you win? e.g. 45 = win 45 trades, lose 55. Break-even for ${trader.reward_risk}R target = ${(100 / (1 + (Number.isFinite(trader.reward_risk) ? trader.reward_risk : 2))).toFixed(0)}% wins needed.`}
              warn={liveExpectancy !== null && liveExpectancy < 0
                ? `Negative edge at this win rate. Need >${(100 / (1 + (trader.reward_risk || 2))).toFixed(0)}% wins.`
                : undefined}
            />
            <NumberField
              label="Reward to risk ratio"
              value={trader.reward_risk}
              step={0.25}
              min={0.1}
              max={20}
              suffix="R"
              onChange={(v) => setTrade("reward_risk", v)}
              help={`Your average winner ÷ average loser. 2R = you make $200 when you win and lose $100 when you lose. ${Number.isFinite(trader.reward_risk) ? `Break-even win rate = ${(100 / (1 + trader.reward_risk)).toFixed(0)}%` : ""}`}
            />
            <NumberField
              label="Risk per trade"
              value={trader.risk_pct}
              step={0.25}
              min={0.05}
              max={10}
              suffix="%"
              onChange={(v) => setTrade("risk_pct", v)}
              help={`% of account risked per trade. ${Number.isFinite(rules.account_size) && Number.isFinite(trader.risk_pct) ? `= $${(rules.account_size * trader.risk_pct / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })} on a $${rules.account_size.toLocaleString("en-US", { maximumFractionDigits: 0 })} account` : "Controls how fast the equity moves"}`}
            />
            <NumberField
              label="Average trades per day"
              value={trader.trades_per_day}
              step={0.5}
              min={0.2}
              max={20}
              onChange={(v) => setTrade("trades_per_day", v)}
              help="How many trades you typically take per day. e.g. 1 = one trade a day, 0.5 = one trade every 2 days. For swing traders, 0.3–0.5 is realistic."
            />
            <NumberField
              label="Personal daily stop"
              value={trader.daily_stop_pct ?? NaN}
              step={0.5}
              min={0.1}
              max={50}
              suffix="%"
              onChange={(v) => setTrade("daily_stop_pct", Number.isFinite(v) && v > 0 ? v : null)}
              help={`Stop ALL trading for the day if you lose this % in one session. Set to half the daily loss limit. Recommended: ${Number.isFinite(rules.max_daily_loss_pct) ? (rules.max_daily_loss_pct / 2).toFixed(1) : "2.5"}%.`}
              warn={Number.isFinite(trader.daily_stop_pct) && Number.isFinite(rules.max_daily_loss_pct) && (trader.daily_stop_pct ?? 0) >= rules.max_daily_loss_pct
                ? "Personal stop should be LESS than the daily loss limit — otherwise it provides no buffer."
                : undefined}
            />
          </div>

          {/* Live expectancy hint */}
          {liveExpectancy !== null && (
            <div style={{
              padding: "8px 12px",
              borderRadius: 8,
              background: liveExpectancy > 0 ? "color-mix(in srgb, var(--up) 10%, transparent)" : "color-mix(in srgb, var(--down) 10%, transparent)",
              border: `1px solid ${liveExpectancy > 0 ? "color-mix(in srgb, var(--up) 25%, transparent)" : "color-mix(in srgb, var(--down) 25%, transparent)"}`,
              fontSize: 12,
              lineHeight: 1.5,
            }}>
              <strong>Live expectancy:</strong> {liveExpectancy > 0 ? "+" : ""}{liveExpectancy.toFixed(3)}R per trade
              {liveExpectancy > 0
                ? ` — edge looks positive. At ${trader.trades_per_day} trades/day, expected ${(liveExpectancy * trader.trades_per_day * 20 * trader.risk_pct).toFixed(1)}% per month.`
                : " — negative edge. You will lose money on average with these stats."}
            </div>
          )}

          {/* Validation */}
          {evalErrors.length > 0 && (
            <div className="val-banner error">
              <strong>⛔ Fix these before simulating:</strong>
              <ul>{evalErrors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
          {evalWarns.length > 0 && evalErrors.length === 0 && (
            <div className="val-banner warn">
              <strong>⚠ Heads up:</strong>
              <ul>{evalWarns.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary"
            onClick={run}
            disabled={running || evalErrors.length > 0}
          >
            {running ? "Simulating 5,000 challenges…" : "Simulate challenge"}
          </button>
          {error && <Notice>{error}</Notice>}
        </div>

        <div className="eval-results">
          {!result ? (
            <div className="eval-empty">
              <p className="muted">
                Fill in the challenge rules on the left and your trading stats, then run the simulation.
                It will show your estimated pass probability and which risk setting is optimal.
              </p>
              <p className="muted small" style={{ marginTop: 8 }}>
                💡 Tip: First run a backtest in Strategy Lab → then click "Use in Prop Eval" to import your stats automatically.
              </p>
            </div>
          ) : (
            <EvalResults response={result} rules={rules} trader={trader} />
          )}
        </div>
      </div>
    </Card>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Eval results (unchanged logic, improved labels)
───────────────────────────────────────────────────────────────────────── */

function EvalResults({ response, rules, trader }: { response: PropEvalResponse; rules: EvalRules; trader: TraderProfile }) {
  const r = response.result;
  const rec = response.recommended;
  const passTone = r.pass_rate >= 0.6 ? "up" : r.pass_rate >= 0.35 ? "flat" : "down";
  const breakdown = [
    { label: "Passed ✓", value: r.pass_rate, cls: "seg-pass" },
    { label: "Hit daily loss limit", value: r.fail_daily_loss_rate, cls: "seg-daily" },
    { label: "Hit max drawdown", value: r.fail_drawdown_rate, cls: "seg-dd" },
    { label: "Ran out of time", value: r.timeout_rate, cls: "seg-time" },
  ];

  return (
    <>
      <div className="pass-hero">
        <div className={`pass-ring tone-${passTone}`} style={{ "--p": r.pass_rate } as React.CSSProperties}>
          <span className="mono">{(r.pass_rate * 100).toFixed(0)}%</span>
          <small>pass chance</small>
        </div>
        <div className="tiles tiles-3">
          <Tile label="Median days to pass" value={r.median_days_to_pass?.toString() ?? "—"} sub={r.p25_days_to_pass != null ? `${r.p25_days_to_pass}–${r.p75_days_to_pass} day range` : undefined} />
          <Tile label="Expectancy" value={`${r.expectancy_r > 0 ? "+" : ""}${r.expectancy_r}R`} tone={r.expectancy_r > 0 ? "up" : "down"} sub={`need >${(r.breakeven_win_rate * 100).toFixed(0)}% win rate to break even`} />
          <Tile label="Trades to reach target" value={r.trades_to_target_estimate?.toString() ?? "never"} sub="at current edge" />
        </div>
      </div>

      <div className="breakdown" role="img" aria-label="Outcome breakdown">
        {breakdown.map((b) => (
          <span key={b.label} className={b.cls} style={{ width: `${b.value * 100}%` }} title={`${b.label}: ${(b.value * 100).toFixed(1)}%`} />
        ))}
      </div>
      <div className="breakdown-legend small">
        {breakdown.map((b) => (
          <span key={b.label}>
            <i className={b.cls} /> {b.label} {(b.value * 100).toFixed(1)}%
          </span>
        ))}
      </div>

      <div className="eval-charts">
        <div>
          <span className="eyebrow">Pass rate by risk % per trade</span>
          <SweepChart rows={response.risk_sweep} current={trader.risk_pct} best={rec?.risk_pct} />
          <p className="muted small">Green bar = recommended risk setting.</p>
        </div>
        <div>
          <span className="eyebrow">40 simulated challenge attempts</span>
          <PathsChart paths={r.sample_paths} rules={rules} />
          <p className="muted small">Green = passed. Red = failed. Each line = one attempt.</p>
        </div>
      </div>

      <GamePlan response={response} rules={rules} trader={trader} />
      <p className="muted small">{response.disclaimer}</p>
    </>
  );
}

function SweepChart({ rows, current, best }: { rows: PropEvalResponse["risk_sweep"]; current: number; best?: number }) {
  const W = 360;
  const H = 170;
  const bw = W / rows.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + 24}`} className="sweep" role="img" aria-label="Pass rate by risk">
      {[0.25, 0.5, 0.75, 1].map((g) => (
        <line key={g} x1={0} x2={W} y1={H - g * H} y2={H - g * H} className="gridline" />
      ))}
      {rows.map((row, i) => {
        const h = row.pass_rate * H;
        const isBest = row.risk_pct === best;
        const isCurrent = row.risk_pct === current;
        return (
          <g key={row.risk_pct}>
            <rect
              x={i * bw + 4}
              y={H - h}
              width={bw - 8}
              height={Math.max(h, 1)}
              rx={4}
              className={isBest ? "bar best" : isCurrent ? "bar current" : "bar"}
            >
              <title>{`${row.risk_pct}% risk per trade → ${(row.pass_rate * 100).toFixed(1)}% chance of passing`}</title>
            </rect>
            <text x={i * bw + bw / 2} y={H - h - 5} textAnchor="middle" className="bar-label">
              {(row.pass_rate * 100).toFixed(0)}
            </text>
            <text x={i * bw + bw / 2} y={H + 16} textAnchor="middle" className="axis-label">
              {row.risk_pct}%
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function PathsChart({ paths, rules }: { paths: (number | null)[][]; rules: EvalRules }) {
  const W = 360;
  const H = 190;
  const target = rules.account_size * (1 + rules.profit_target_pct / 100);
  const floor = rules.account_size * (1 - rules.max_drawdown_pct / 100);
  const values = paths.flat().filter((v): v is number => v != null);
  const lo = Math.min(floor, ...values) * 0.995;
  const hi = Math.max(target, ...values) * 1.005;
  const days = paths[0]?.length ?? 1;
  const x = (i: number) => (i / Math.max(days - 1, 1)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;

  const lines = useMemo(
    () =>
      paths.map((row) => {
        let d = "";
        let lastV: number | null = null;
        row.forEach((v, i) => {
          if (v == null) return;
          d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
          lastV = v;
        });
        const outcome = lastV == null ? "mid" : lastV >= target ? "win" : lastV <= floor ? "lose" : "mid";
        return { d, outcome };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paths, rules],
  );

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="paths" role="img" aria-label="Sample equity paths">
      <line x1={0} x2={W} y1={y(target)} y2={y(target)} className="target-line" />
      <line x1={0} x2={W} y1={y(floor)} y2={y(floor)} className="floor-line" />
      <line x1={0} x2={W} y1={y(rules.account_size)} y2={y(rules.account_size)} className="gridline" />
      {lines.map((l, i) => (
        <path key={i} d={l.d} className={`path path-${l.outcome}`} />
      ))}
      <text x={W - 4} y={y(target) - 4} textAnchor="end" className="axis-label">
        pass: ${price(target, 0)}
      </text>
      <text x={W - 4} y={y(floor) + 12} textAnchor="end" className="axis-label">
        {rules.drawdown_type === "trailing" ? "initial floor" : "fail floor"}: ${price(floor, 0)}
      </text>
    </svg>
  );
}

function GamePlan({ response, rules, trader }: { response: PropEvalResponse; rules: EvalRules; trader: TraderProfile }) {
  const rec = response.recommended;
  const r = response.result;
  const steps: { tone: "up" | "down" | "flat" | "info"; text: string }[] = [];

  if (r.expectancy_r <= 0) {
    steps.push({
      tone: "down",
      text: `Your edge is negative (${r.expectancy_r}R per trade). No risk setting can fix this — you need to improve your strategy first. Either increase your win rate above ${(r.breakeven_win_rate * 100).toFixed(0)}% or take higher R trades.`,
    });
  } else if (rec) {
    const same = rec.risk_pct === trader.risk_pct;
    steps.push({
      tone: "up",
      text: same
        ? `Your ${trader.risk_pct}% risk per trade is already near-optimal (${(rec.pass_rate * 100).toFixed(0)}% pass chance).`
        : `Switch to ${rec.risk_pct}% risk per trade: pass chance improves from ${(r.pass_rate * 100).toFixed(0)}% → ${(rec.pass_rate * 100).toFixed(0)}%, median ${rec.median_days_to_pass ?? "—"} days to pass.`,
    });
  }
  if (rec && rec.risk_pct >= 2 && r.expectancy_r > 0) {
    steps.push({
      tone: "down",
      text: `Caution: ${rec.risk_pct}% per trade only scores best because of the time limit. At that size, only ${Math.ceil(rules.max_drawdown_pct / rec.risk_pct)} consecutive losses end the challenge. Safer fix: take more setups per week, or choose a challenge with no time limit.`,
    });
  }
  const dailyStop = Math.min(rules.max_daily_loss_pct / 2, (rec?.risk_pct ?? trader.risk_pct) * 2.5);
  steps.push({
    tone: "info",
    text: `Stop trading for the day once you've lost ${dailyStop.toFixed(1)}% — that's half the ${rules.max_daily_loss_pct}% daily limit. ${(r.fail_daily_loss_rate * 100).toFixed(1)}% of simulated attempts failed from daily-loss breaches.`,
  });
  if (rules.drawdown_type === "trailing") {
    steps.push({
      tone: "flat",
      text: "Trailing drawdown: your allowed floor rises as your balance peaks. Lock in gains slowly and avoid giving back open profits — that counts as drawdown even if you haven't closed the trade.",
    });
  }
  if (r.timeout_rate > 0.1) {
    steps.push({
      tone: "flat",
      text: `${(r.timeout_rate * 100).toFixed(0)}% of attempts ran out of time (hit the ${rules.max_trading_days}-day limit). Take more A-grade setups per week or choose a challenge without a time cap.`,
    });
  }
  if (r.trades_to_target_estimate) {
    steps.push({
      tone: "info",
      text: `You need roughly ${Math.ceil(r.trades_to_target_estimate)} winning trades to reach the ${rules.profit_target_pct}% target, plus a minimum of ${rules.min_trading_days} trading days.`,
    });
  }

  return (
    <div className="game-plan">
      <span className="eyebrow">Game plan to pass</span>
      <ol>
        {steps.map((s) => (
          <li key={s.text}>
            <Pill tone={s.tone}>{s.tone === "down" ? "Caution" : s.tone === "up" ? "Sizing" : "Rule"}</Pill>
            <span>{s.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
