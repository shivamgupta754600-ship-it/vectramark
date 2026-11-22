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
            Size every trade from a fixed risk, learn the math that keeps accounts alive, and simulate how
            likely you are to pass a funded-account challenge before paying for one.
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

/* ---------- Position size calculator ---------- */

function PositionSizer({ symbol }: { symbol: string }) {
  const initial = TRADABLE.some((m) => m.symbol === symbol) ? symbol : "XAUUSD";
  const [market, setMarket] = useState(initial);
  const [account, setAccount] = useState(100000);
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
  const valid = Number.isFinite(distance) && distance > 0 && !wrongSide;
  const sign = side === "long" ? 1 : -1;

  return (
    <Card title="Position size calculator">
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
          Direction
          <select value={side} onChange={(e) => setSide(e.target.value as "long" | "short")}>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
        </label>
        <NumberField label="Account balance" value={account} step={1000} onChange={setAccount} />
        <NumberField label="Risk per trade" value={riskPct} step={0.25} suffix="%" onChange={setRiskPct} />
        <NumberField label="Entry price" value={entry} step={1 / 10 ** meta.decimals} onChange={setEntry} />
        <NumberField label="Stop price" value={stop} step={1 / 10 ** meta.decimals} onChange={setStop} />
      </div>

      {!valid ? (
        <Notice tone="warn">
          {wrongSide ? `For a ${side}, the stop must be ${side === "long" ? "below" : "above"} entry.` : "Enter an entry and stop price."}
        </Notice>
      ) : (
        <>
          <div className="sizer-summary">
            <div>
              <span className="eyebrow">Cash at risk</span>
              <strong className="mono">${price(riskCash, 0)}</strong>
            </div>
            <div>
              <span className="eyebrow">Stop distance</span>
              <strong className="mono">{price(distance, meta.decimals)}</strong>
            </div>
          </div>
          <div className="table-wrap">
          <table className="data-table compact">
            <thead>
              <tr>
                <th>Contract</th>
                <th>$ per 1.00 move</th>
                <th>Size</th>
                <th>Actual risk</th>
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
                      {size === 0 ? "below 1 unit" : `$${price(size * distance * c.pointValue, 0)}`}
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
          {meta.contracts?.some((c) => c.note) && <p className="muted small">{meta.contracts.find((c) => c.note)?.note}.</p>}
        </>
      )}
    </Card>
  );
}

/* ---------- Money management guide ---------- */

/** Probability of at least one run of `streak` losses within `trades` trades. */
export function lossStreakProbability(winRate: number, streak: number, trades: number): number {
  const p = Math.min(Math.max(winRate, 0), 1);
  const q = 1 - p;
  // dist[s] = probability the current losing run has length s (no full run yet).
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
          <strong>Risk a fixed 0.5–1% per trade.</strong> Size from the stop, never from a gut feeling about
          the setup.
        </li>
        <li>
          <strong>Set a personal daily stop</strong> at about half of any account&apos;s daily loss limit, then
          walk away for the day.
        </li>
        <li>
          <strong>Think in R.</strong> A 40% win rate is profitable at 2R targets; break-even win rate is
          1 / (1 + R).
        </li>
        <li>
          <strong>Expect losing streaks.</strong> They are normal, not a sign the strategy broke.
        </li>
      </ul>

      <div className="form form-2">
        <NumberField label="Your win rate" value={winRate} step={1} suffix="%" onChange={setWinRate} />
        <NumberField label="Risk per trade" value={risk} step={0.25} suffix="%" onChange={setRisk} />
      </div>
      <div className="table-wrap">
      <table className="data-table compact">
        <thead>
          <tr>
            <th>Losing streak</th>
            <th>Chance in 100 trades</th>
            <th>Drawdown it causes</th>
          </tr>
        </thead>
        <tbody>
          {streaks.map((s) => (
            <tr key={s.n}>
              <td>{s.n} in a row</td>
              <td className="mono">{Number.isFinite(s.chance) ? `${(s.chance * 100).toFixed(0)}%` : "—"}</td>
              <td className="mono tone-down">−{s.drawdown.toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="breakeven">
        {[1, 1.5, 2, 3].map((r) => (
          <span key={r}>
            <small>{r}R needs</small>
            <strong className="mono">{(100 / (1 + r)).toFixed(0)}%</strong>
          </span>
        ))}
      </div>
    </Card>
  );
}

/* ---------- Prop evaluation simulator ---------- */

const DEFAULT_RULES: EvalRules = {
  account_size: 100000,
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

  const run = async () => {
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

  return (
    <Card title="Prop challenge simulator" className="eval">
      <div className="eval-layout">
        <div className="eval-inputs">
          <span className="eyebrow">Challenge rules</span>
          <label>
            Preset
            <select
              defaultValue=""
              onChange={(e) => {
                const preset = presets.data?.[e.target.value];
                if (preset) setRules({ ...preset.rules, account_size: rules.account_size });
              }}
            >
              <option value="" disabled>
                Choose a typical rule set…
              </option>
              {Object.entries(presets.data ?? {}).map(([id, p]) => (
                <option key={id} value={id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <div className="form form-2">
            <NumberField label="Account size" value={rules.account_size} step={5000} onChange={(v) => setRule("account_size", v)} />
            <NumberField label="Profit target" value={rules.profit_target_pct} step={0.5} suffix="%" onChange={(v) => setRule("profit_target_pct", v)} />
            <NumberField label="Max daily loss" value={rules.max_daily_loss_pct} step={0.5} suffix="%" onChange={(v) => setRule("max_daily_loss_pct", v)} />
            <NumberField label="Max drawdown" value={rules.max_drawdown_pct} step={0.5} suffix="%" onChange={(v) => setRule("max_drawdown_pct", v)} />
            <label>
              Drawdown type
              <select value={rules.drawdown_type} onChange={(e) => setRule("drawdown_type", e.target.value as EvalRules["drawdown_type"])}>
                <option value="static">Static (from start)</option>
                <option value="trailing">Trailing (from peak)</option>
              </select>
            </label>
            <NumberField label="Min trading days" value={rules.min_trading_days} onChange={(v) => setRule("min_trading_days", v)} />
            <NumberField label="Max trading days" value={rules.max_trading_days} onChange={(v) => setRule("max_trading_days", v)} />
          </div>

          <span className="eyebrow">Your trading</span>
          {strategyStats && (
            <button type="button" className="btn btn-ghost" onClick={importStats}>
              Import from Strategy Lab · {strategyStats.source}
            </button>
          )}
          {imported && <p className="small muted">Using stats from {imported}.</p>}
          <div className="form form-2">
            <NumberField label="Win rate" value={Math.round(trader.win_rate * 1000) / 10} step={1} suffix="%" onChange={(v) => setTrade("win_rate", v / 100)} />
            <NumberField label="Reward : risk" value={trader.reward_risk} step={0.25} suffix="R" onChange={(v) => setTrade("reward_risk", v)} />
            <NumberField label="Risk per trade" value={trader.risk_pct} step={0.25} suffix="%" onChange={(v) => setTrade("risk_pct", v)} />
            <NumberField label="Trades per day" value={trader.trades_per_day} step={0.5} onChange={(v) => setTrade("trades_per_day", v)} />
            <NumberField
              label="Personal daily stop"
              value={trader.daily_stop_pct ?? NaN}
              step={0.5}
              suffix="%"
              onChange={(v) => setTrade("daily_stop_pct", Number.isFinite(v) && v > 0 ? v : null)}
            />
          </div>
          <button type="button" className="btn btn-primary" onClick={run} disabled={running}>
            {running ? "Simulating 5,000 challenges…" : "Simulate challenge"}
          </button>
          {error && <Notice>{error}</Notice>}
        </div>

        <div className="eval-results">
          {!result ? (
            <div className="eval-empty">
              <p className="muted">
                Set the challenge rules and your trading stats, then run 5,000 simulated attempts to see your
                pass probability and the risk setting that maximises it.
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

function EvalResults({ response, rules, trader }: { response: PropEvalResponse; rules: EvalRules; trader: TraderProfile }) {
  const r = response.result;
  const rec = response.recommended;
  const passTone = r.pass_rate >= 0.6 ? "up" : r.pass_rate >= 0.35 ? "flat" : "down";
  const breakdown = [
    { label: "Passed", value: r.pass_rate, cls: "seg-pass" },
    { label: "Daily loss breach", value: r.fail_daily_loss_rate, cls: "seg-daily" },
    { label: "Drawdown breach", value: r.fail_drawdown_rate, cls: "seg-dd" },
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
          <Tile label="Median days to pass" value={r.median_days_to_pass?.toString() ?? "—"} sub={r.p25_days_to_pass != null ? `${r.p25_days_to_pass}–${r.p75_days_to_pass} typical` : undefined} />
          <Tile label="Expectancy" value={`${r.expectancy_r > 0 ? "+" : ""}${r.expectancy_r}R`} tone={r.expectancy_r > 0 ? "up" : "down"} sub={`break-even win rate ${(r.breakeven_win_rate * 100).toFixed(0)}%`} />
          <Tile label="Trades to target" value={r.trades_to_target_estimate?.toString() ?? "never"} sub="on average" />
        </div>
      </div>

      <div className="breakdown" role="img" aria-label="Outcome breakdown">
        {breakdown.map((b) => (
          <span key={b.label} className={b.cls} style={{ width: `${b.value * 100}%` }} title={`${b.label} ${(b.value * 100).toFixed(1)}%`} />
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
          <span className="eyebrow">Pass chance by risk per trade</span>
          <SweepChart rows={response.risk_sweep} current={trader.risk_pct} best={rec?.risk_pct} />
        </div>
        <div>
          <span className="eyebrow">40 simulated attempts</span>
          <PathsChart paths={r.sample_paths} rules={rules} />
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
              <title>{`${row.risk_pct}% risk → ${(row.pass_rate * 100).toFixed(1)}% pass`}</title>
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
        target ${price(target, 0)}
      </text>
      <text x={W - 4} y={y(floor) + 12} textAnchor="end" className="axis-label">
        {rules.drawdown_type === "trailing" ? "initial floor" : "floor"} ${price(floor, 0)}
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
      text: `Your edge is negative (${r.expectancy_r}R per trade). No risk setting fixes that: improve the win rate above ${(r.breakeven_win_rate * 100).toFixed(0)}% or the reward:risk before paying for a challenge.`,
    });
  } else if (rec) {
    const same = rec.risk_pct === trader.risk_pct;
    steps.push({
      tone: "up",
      text: same
        ? `Your ${trader.risk_pct}% risk per trade is already near the best setting (${(rec.pass_rate * 100).toFixed(0)}% pass).`
        : `Risk ${rec.risk_pct}% per trade instead of ${trader.risk_pct}%: pass chance ${(rec.pass_rate * 100).toFixed(0)}% vs ${(r.pass_rate * 100).toFixed(0)}%, median ${rec.median_days_to_pass ?? "—"} days.`,
    });
  }
  if (rec && rec.risk_pct >= 2 && r.expectancy_r > 0) {
    steps.push({
      tone: "down",
      text: `Caution: ${rec.risk_pct}% per trade only scores best because of the time limit. At that size, ${Math.ceil(
        rules.max_drawdown_pct / rec.risk_pct,
      )} straight losses end the challenge. Safer fixes: more qualifying trades per day, or a challenge with no time limit.`,
    });
  }
  const dailyStop = Math.min(rules.max_daily_loss_pct / 2, (rec?.risk_pct ?? trader.risk_pct) * 2.5);
  steps.push({
    tone: "info",
    text: `Stop trading for the day after losing ${dailyStop.toFixed(1)}% (half the ${rules.max_daily_loss_pct}% daily limit). Daily-loss breaches caused ${(r.fail_daily_loss_rate * 100).toFixed(1)}% of attempts to fail.`,
  });
  if (rules.drawdown_type === "trailing") {
    steps.push({
      tone: "flat",
      text: "Trailing drawdown follows your peak: bank early profit slowly and avoid giving back open gains.",
    });
  }
  if (r.timeout_rate > 0.1) {
    steps.push({
      tone: "flat",
      text: `${(r.timeout_rate * 100).toFixed(0)}% of attempts ran out of days. Take more A-grade setups per week or choose a challenge without a time limit.`,
    });
  }
  if (r.trades_to_target_estimate) {
    steps.push({
      tone: "info",
      text: `Plan for roughly ${Math.ceil(r.trades_to_target_estimate)} trades to reach the ${rules.profit_target_pct}% target, and at least ${rules.min_trading_days} trading days.`,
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
