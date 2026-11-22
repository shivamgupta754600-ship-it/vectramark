import { useCallback, useEffect, useMemo, useState } from "react";
import { api, normalizeNews, type Timeframe } from "./api";
import { Notice, Pill } from "./components/Card";
import { BiasPanel, BriefPanel, LevelsPanel, NewsPanel, QualityPanel } from "./components/Panels";
import { PriceChart } from "./components/PriceChart";
import { Watchlist } from "./components/Watchlist";
import { percent, price, shortDate, signed } from "./format";
import { findMarket } from "./markets";
import { useAsync } from "./useAsync";

const TIMEFRAMES: Timeframe[] = ["daily", "weekly", "monthly", "yearly"];
const TYPE_LABEL = { spot: "Spot", futures: "Futures", index: "Cash index" } as const;

function useUrlState() {
  const params = new URLSearchParams(window.location.search);
  const [symbol, setSymbol] = useState(findMarket(params.get("symbol")).symbol);
  const initialTf = params.get("tf") as Timeframe | null;
  const [timeframe, setTimeframe] = useState<Timeframe>(
    initialTf && TIMEFRAMES.includes(initialTf) ? initialTf : "daily",
  );

  useEffect(() => {
    const next = new URLSearchParams({ symbol, tf: timeframe });
    window.history.replaceState(null, "", `?${next}`);
  }, [symbol, timeframe]);

  return { symbol, setSymbol, timeframe, setTimeframe };
}

export default function App() {
  const { symbol, setSymbol, timeframe, setTimeframe } = useUrlState();
  const [refreshKey, setRefreshKey] = useState(0);
  const [briefKey, setBriefKey] = useState(0);
  const market = findMarket(symbol);
  const fresh = refreshKey > 0;

  const history = useAsync(() => api.history(symbol, "1y", fresh), [symbol, refreshKey]);
  const snapshot = useAsync(() => api.snapshot(symbol, timeframe, fresh), [symbol, timeframe, refreshKey]);
  const brief = useAsync(
    () => api.brief(symbol, timeframe, fresh || briefKey > 0),
    [symbol, timeframe, refreshKey, briefKey],
  );

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const candles = history.data?.data ?? [];
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const change = last && prev ? last.close - prev.close : null;
  const changePct = last && prev ? ((last.close - prev.close) / prev.close) * 100 : null;
  const tone = change != null && change < 0 ? "down" : "up";

  const snap = snapshot.data;
  const levelsSection = snap?.support_resistance;
  const levels = levelsSection?.status === "ok" ? (levelsSection.data?.levels ?? []) : undefined;
  const news = useMemo(
    () => (snap?.news_context.status === "ok" ? normalizeNews(snap.news_context.data) : undefined),
    [snap],
  );
  const safety = snap?.news_safety.status === "ok" ? snap.news_safety.data : null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M3 17l5-6 4 4 8-10" />
              <path d="M15 5h5v5" />
            </svg>
          </span>
          <span>
            Vectra<b>Mark</b>
          </span>
        </div>
        <div className="topbar-actions">
          <div className="segmented" role="group" aria-label="Analysis timeframe">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                className={tf === timeframe ? "active" : ""}
                onClick={() => setTimeframe(tf)}
              >
                {tf[0].toUpperCase() + tf.slice(1)}
              </button>
            ))}
          </div>
          <button type="button" className="btn" onClick={refresh}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
            </svg>
            Refresh
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <Watchlist selected={symbol} onSelect={setSymbol} refreshKey={refreshKey} />
      </aside>

      <main className="main">
        <section className="market-head">
          <div>
            <div className="market-title">
              <h1>{market.name}</h1>
              <Pill tone="info">{TYPE_LABEL[market.type]}</Pill>
              <span className="mono muted">{history.data?.instrument.provider_symbol ?? market.ticker}</span>
            </div>
            <p className="muted small">
              {history.data
                ? `${history.data.instrument.provider_name} · daily candles · last ${shortDate(last?.timestamp)}`
                : "Loading market data…"}
            </p>
          </div>
          <div className="market-price">
            <span className="mono big">{last ? price(last.close, market.decimals) : "—"}</span>
            {change != null && (
              <span className={`mono tone-${tone}`}>
                {signed(change, market.decimals)} ({percent(changePct)})
              </span>
            )}
          </div>
        </section>

        <section className="card chart-card">
          {history.status === "loading" && <div className="chart-placeholder shimmer" />}
          {history.status === "error" && (
            <div className="chart-placeholder">
              <Notice>{history.error.message}</Notice>
            </div>
          )}
          {history.status === "ok" && <PriceChart candles={candles} levels={levels ?? []} decimals={market.decimals} />}
        </section>

        <BriefPanel state={brief} onRetry={() => setBriefKey((k) => k + 1)} />

        <div className="grid">
          <BiasPanel section={snap?.bias} />
          <LevelsPanel
            levels={levels}
            close={last?.close}
            decimals={market.decimals}
            error={levelsSection?.status === "error" ? levelsSection : undefined}
          />
          <QualityPanel section={snap?.data_quality} provider={history.data?.instrument.provider_name} />
        </div>

        <NewsPanel
          items={news}
          safety={safety}
          error={snap?.news_context.status === "error" ? snap.news_context : undefined}
        />
        {snapshot.status === "error" && <Notice>Analysis unavailable: {snapshot.error.message}</Notice>}

        <footer className="disclaimer">
          {snap?.disclaimer ??
            "For research and educational purposes only. Not financial advice or a recommendation to buy or sell."}
        </footer>
      </main>
    </div>
  );
}
