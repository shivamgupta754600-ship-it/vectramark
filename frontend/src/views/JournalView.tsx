import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  type GroupStats,
  type JournalStats,
  type JournalTrade,
  type JournalTradeInput,
  type MarketType,
} from "../api";
import { Card, Notice, Pill, Skeleton } from "../components/Card";
import { EquityChart } from "../components/EquityChart";
import { humanize, price, shortDate } from "../format";
import { MARKETS, TRADABLE } from "../markets";
import { Tile } from "./StrategyLab";

const TYPES: MarketType[] = ["spot", "futures", "index", "forex", "crypto", "stock", "other"];

function localNow(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function money(value: number | null | undefined, decimals = 2): string {
  if (value == null) return "—";
  return `${value < 0 ? "−" : ""}$${price(Math.abs(value), decimals)}`;
}

export function JournalView({ refreshKey }: { refreshKey: number }) {
  const [filter, setFilter] = useState<MarketType | "all">("all");
  const [trades, setTrades] = useState<JournalTrade[] | null>(null);
  const [stats, setStats] = useState<JournalStats | null>(null);
  const [allStats, setAllStats] = useState<JournalStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [unit, setUnit] = useState<"r" | "pnl">("r");

  const load = useCallback(async () => {
    try {
      const type = filter === "all" ? undefined : filter;
      const [list, filtered, overall] = await Promise.all([
        api.journal.list(type),
        api.journal.stats(type),
        api.journal.stats(),
      ]);
      setTrades(list);
      setStats(filtered);
      setAllStats(overall);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const counts = allStats?.by.market_type ?? {};
  const o = stats?.overall;
  const curve = useMemo(
    () => (stats?.equity_curve ?? []).map((p) => ({ time: p.time, value: unit === "r" ? p.r : p.pnl })),
    [stats, unit],
  );

  return (
    <>
      <section className="page-head">
        <div>
          <h1>Trade journal</h1>
          <p className="muted">
            Log every trade, then compare how you actually perform on spot, futures, and index markets.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowForm((v) => !v)}>
          {showForm ? "Close form" : "+ Log trade"}
        </button>
      </section>

      {showForm && (
        <TradeForm
          onSaved={() => {
            setShowForm(false);
            void load();
          }}
        />
      )}

      <div className="type-tabs" role="tablist" aria-label="Market type">
        <button type="button" role="tab" aria-selected={filter === "all"} className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
          All <span className="count">{allStats?.overall.trades ?? 0}</span>
        </button>
        {TYPES.filter((t) => counts[t] || ["spot", "futures", "index"].includes(t)).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={filter === t} className={filter === t ? "active" : ""} onClick={() => setFilter(t)}>
            {humanize(t)} <span className="count">{counts[t]?.trades ?? 0}</span>
          </button>
        ))}
      </div>

      {error && <Notice>{error}</Notice>}
      {!stats && !error && <Skeleton lines={4} />}

      {o && (
        <div className="tiles">
          <Tile label="Net P&L" value={money(o.net_pnl)} tone={o.net_pnl >= 0 ? "up" : "down"} sub={`${o.closed} closed · ${o.open} open`} />
          <Tile label="Win rate" value={o.win_rate_pct == null ? "—" : `${o.win_rate_pct}%`} />
          <Tile label="Total R" value={o.total_r == null ? "—" : `${o.total_r > 0 ? "+" : ""}${o.total_r}R`} tone={(o.total_r ?? 0) >= 0 ? "up" : "down"} sub={`avg ${o.avg_r ?? "—"}R`} />
          <Tile label="Profit factor" value={o.profit_factor?.toFixed(2) ?? "—"} />
          <Tile label="Avg win / loss" value={`${money(o.avg_win, 0)} / ${money(o.avg_loss, 0)}`} />
          <Tile label="Best / worst" value={`${money(o.best_trade, 0)} / ${money(o.worst_trade, 0)}`} />
        </div>
      )}

      {stats && (
        <div className="journal-grid">
          <Card
            title="Equity curve"
            aside={
              <div className="segmented small-seg">
                <button type="button" className={unit === "r" ? "active" : ""} onClick={() => setUnit("r")}>R</button>
                <button type="button" className={unit === "pnl" ? "active" : ""} onClick={() => setUnit("pnl")}>$</button>
              </div>
            }
          >
            {curve.length < 2 ? (
              <p className="muted">Close at least two trades to see your curve.</p>
            ) : (
              <EquityChart points={curve} baseline={0} height={240} format={(v) => (unit === "r" ? `${v.toFixed(1)}R` : `$${price(v, 0)}`)} />
            )}
          </Card>
          <Card title={filter === "all" ? "By market type" : "By symbol"}>
            <BreakdownTable groups={filter === "all" ? stats.by.market_type : stats.by.symbol} />
          </Card>
          <Card title="By strategy">
            <BreakdownTable groups={stats.by.strategy} />
          </Card>
        </div>
      )}

      {trades && (
        <Card title={`Trades (${trades.length})`}>
          {trades.length === 0 ? (
            <p className="muted">No trades yet{filter !== "all" ? ` for ${filter}` : ""}. Use “Log trade” to add one.</p>
          ) : (
            <TradesTable trades={trades} onChange={load} />
          )}
        </Card>
      )}
    </>
  );
}

function BreakdownTable({ groups }: { groups: Record<string, GroupStats> }) {
  const rows = Object.entries(groups);
  if (rows.length === 0) return <p className="muted">No trades yet.</p>;
  return (
    <div className="table-wrap">
    <table className="data-table compact">
      <thead>
        <tr>
          <th>Group</th>
          <th>Trades</th>
          <th>Win %</th>
          <th>Total R</th>
          <th>Net P&L</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, g]) => (
          <tr key={name}>
            <td>{humanize(name)}</td>
            <td className="mono">{g.trades}</td>
            <td className="mono">{g.win_rate_pct ?? "—"}</td>
            <td className={`mono tone-${(g.total_r ?? 0) >= 0 ? "up" : "down"}`}>{g.total_r ?? "—"}</td>
            <td className={`mono tone-${g.net_pnl >= 0 ? "up" : "down"}`}>{money(g.net_pnl)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

function TradesTable({ trades, onChange }: { trades: JournalTrade[]; onChange: () => void }) {
  const [closing, setClosing] = useState<number | null>(null);
  const [exitPrice, setExitPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setClosing(null);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <Notice>{error}</Notice>}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Market</th>
              <th>Side</th>
              <th>Entry</th>
              <th>Exit</th>
              <th>R</th>
              <th>P&L</th>
              <th>Strategy</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id} title={t.notes ?? undefined}>
                <td className="mono">{shortDate(t.entry_time)}</td>
                <td>
                  <strong>{t.symbol}</strong> <Pill tone="info">{t.market_type}</Pill>
                </td>
                <td>
                  <Pill tone={t.side === "long" ? "up" : "down"}>{t.side}</Pill>
                </td>
                <td className="mono">{t.entry_price}</td>
                <td className="mono">
                  {t.status === "closed" ? (
                    t.exit_price
                  ) : closing === t.id ? (
                    <span className="inline-close">
                      <input
                        type="number"
                        inputMode="decimal"
                        placeholder="Exit price"
                        value={exitPrice}
                        onChange={(e) => setExitPrice(e.target.value)}
                        aria-label="Exit price"
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={busy || !exitPrice}
                        onClick={() =>
                          act(() =>
                            api.journal.update(t.id, {
                              exit_price: Number(exitPrice),
                              exit_time: localNow(),
                            }),
                          )
                        }
                      >
                        Save
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setClosing(t.id);
                        setExitPrice("");
                      }}
                    >
                      Close trade
                    </button>
                  )}
                </td>
                <td className={`mono tone-${(t.r_multiple ?? 0) >= 0 ? "up" : "down"}`}>{t.r_multiple ?? "—"}</td>
                <td className={`mono tone-${(t.pnl ?? 0) >= 0 ? "up" : "down"}`}>{money(t.pnl)}</td>
                <td className="muted">
                  {t.strategy ?? "—"}
                  {t.tags.length > 0 && <small className="tags"> {t.tags.map((g) => `#${g}`).join(" ")}</small>}
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Delete ${t.symbol} trade`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Delete this ${t.symbol} trade? This cannot be undone.`)) {
                        void act(() => api.journal.remove(t.id));
                      }
                    }}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function TradeForm({ onSaved }: { onSaved: () => void }) {
  const [form, setForm] = useState({
    symbol: "XAUUSD",
    market_type: "spot" as MarketType,
    side: "long" as "long" | "short",
    entry_time: localNow(),
    entry_price: "",
    stop_price: "",
    quantity: "1",
    point_value: "100",
    exit_time: "",
    exit_price: "",
    fees: "0",
    strategy: "",
    tags: "",
    notes: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const pickSymbol = (symbol: string) => {
    const known = MARKETS.find((m) => m.symbol === symbol.toUpperCase());
    setForm((f) => ({
      ...f,
      symbol,
      market_type: (known?.type as MarketType) ?? f.market_type,
      point_value: known?.contracts?.[0] ? String(known.contracts[0].pointValue) : f.point_value,
    }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const payload: JournalTradeInput = {
      symbol: form.symbol.trim(),
      market_type: form.market_type,
      side: form.side,
      entry_time: form.entry_time,
      entry_price: Number(form.entry_price),
      quantity: Number(form.quantity),
      point_value: Number(form.point_value),
      stop_price: num(form.stop_price),
      exit_time: form.exit_price ? form.exit_time || localNow() : null,
      exit_price: num(form.exit_price),
      fees: Number(form.fees || 0),
      strategy: form.strategy.trim() || null,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      notes: form.notes.trim() || null,
    };
    try {
      await api.journal.add(payload);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Log a trade">
      <form className="form form-4" onSubmit={submit}>
        <label>
          Symbol
          <input list="journal-symbols" value={form.symbol} onChange={(e) => pickSymbol(e.target.value)} required maxLength={20} />
          <datalist id="journal-symbols">
            {TRADABLE.map((m) => (
              <option key={m.symbol} value={m.symbol}>
                {m.name}
              </option>
            ))}
          </datalist>
        </label>
        <label>
          Market type
          <select value={form.market_type} onChange={(e) => set("market_type", e.target.value)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Side
          <select value={form.side} onChange={(e) => set("side", e.target.value)}>
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
        </label>
        <label>
          Entry time
          <input type="datetime-local" value={form.entry_time} onChange={(e) => set("entry_time", e.target.value)} required />
        </label>
        <label>
          Entry price
          <input type="number" step="any" min="0" value={form.entry_price} onChange={(e) => set("entry_price", e.target.value)} required />
        </label>
        <label>
          Stop price
          <input type="number" step="any" min="0" value={form.stop_price} onChange={(e) => set("stop_price", e.target.value)} placeholder="for R multiple" />
        </label>
        <label>
          Quantity
          <input type="number" step="any" min="0" value={form.quantity} onChange={(e) => set("quantity", e.target.value)} required />
        </label>
        <label>
          $ per 1.00 move
          <input type="number" step="any" min="0" value={form.point_value} onChange={(e) => set("point_value", e.target.value)} required />
        </label>
        <label>
          Exit price
          <input type="number" step="any" min="0" value={form.exit_price} onChange={(e) => set("exit_price", e.target.value)} placeholder="leave empty if open" />
        </label>
        <label>
          Exit time
          <input type="datetime-local" value={form.exit_time} onChange={(e) => set("exit_time", e.target.value)} disabled={!form.exit_price} />
        </label>
        <label>
          Fees
          <input type="number" step="any" min="0" value={form.fees} onChange={(e) => set("fees", e.target.value)} />
        </label>
        <label>
          Strategy
          <input value={form.strategy} onChange={(e) => set("strategy", e.target.value)} maxLength={80} placeholder="e.g. 20-Day Breakout" />
        </label>
        <label className="span-2">
          Tags
          <input value={form.tags} onChange={(e) => set("tags", e.target.value)} placeholder="comma separated: london, a+, news" />
        </label>
        <label className="span-2">
          Notes
          <input value={form.notes} onChange={(e) => set("notes", e.target.value)} maxLength={4000} placeholder="Why you took it, what you'd do differently" />
        </label>
        <div className="form-actions span-4">
          {error && <Notice>{error}</Notice>}
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving…" : "Save trade"}
          </button>
        </div>
      </form>
    </Card>
  );
}
