import { useCallback, useEffect, useState } from "react";
import type { Timeframe } from "./api";
import { Watchlist } from "./components/Watchlist";
import { findMarket } from "./markets";
import { JournalView } from "./views/JournalView";
import { MarketsView } from "./views/MarketsView";
import { RiskView } from "./views/RiskView";
import { StrategyLab } from "./views/StrategyLab";

const TIMEFRAMES: Timeframe[] = ["daily", "weekly", "monthly", "yearly"];

const VIEWS = [
  { id: "markets", label: "Markets" },
  { id: "strategies", label: "Strategy Lab" },
  { id: "risk", label: "Risk & Prop Eval" },
  { id: "journal", label: "Journal" },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

function useUrlState() {
  const params = new URLSearchParams(window.location.search);
  const [symbol, setSymbol] = useState(findMarket(params.get("symbol")).symbol);
  const initialTf = params.get("tf") as Timeframe | null;
  const [timeframe, setTimeframe] = useState<Timeframe>(
    initialTf && TIMEFRAMES.includes(initialTf) ? initialTf : "daily",
  );
  const initialView = params.get("view") as ViewId | null;
  const [view, setView] = useState<ViewId>(
    initialView && VIEWS.some((v) => v.id === initialView) ? initialView : "markets",
  );

  useEffect(() => {
    const next = new URLSearchParams({ view, symbol, tf: timeframe });
    window.history.replaceState(null, "", `?${next}`);
  }, [view, symbol, timeframe]);

  return { symbol, setSymbol, timeframe, setTimeframe, view, setView };
}

export default function App() {
  const { symbol, setSymbol, timeframe, setTimeframe, view, setView } = useUrlState();
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const selectMarket = (next: string) => {
    setSymbol(next);
    if (view === "journal") setView("markets");
  };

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

        <nav className="tabs" aria-label="Sections">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={v.id === view ? "active" : ""}
              aria-current={v.id === view ? "page" : undefined}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </nav>

        <div className="topbar-actions">
          {view === "markets" && (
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
          )}
          <button type="button" className="btn" onClick={refresh}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
            </svg>
            Refresh
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <Watchlist selected={symbol} onSelect={selectMarket} refreshKey={refreshKey} />
      </aside>

      <main className="main">
        {view === "markets" && <MarketsView symbol={symbol} timeframe={timeframe} refreshKey={refreshKey} />}
        {view === "strategies" && <StrategyLab symbol={symbol} onSymbol={setSymbol} />}
        {view === "risk" && <RiskView symbol={symbol} />}
        {view === "journal" && <JournalView refreshKey={refreshKey} />}
      </main>
    </div>
  );
}
