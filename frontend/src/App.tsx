import { useCallback, useEffect, useMemo, useState } from "react";
import type { Timeframe } from "./api";
import { AlertBell, AlertsProvider } from "./components/Alerts";
import { CommandPalette, marketCommands, type Command } from "./components/CommandPalette";
import { Watchlist } from "./components/Watchlist";
import { findMarket } from "./markets";
import { JournalView } from "./views/JournalView";
import { MarketsView } from "./views/MarketsView";
import { RiskView } from "./views/RiskView";
import { StrategyLab } from "./views/StrategyLab";
import { TodayView } from "./views/TodayView";

const TIMEFRAMES: Timeframe[] = ["daily", "weekly", "monthly", "yearly"];

const VIEWS = [
  { id: "today", label: "Today" },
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
    initialView && VIEWS.some((v) => v.id === initialView) ? initialView : "today",
  );

  useEffect(() => {
    const next = new URLSearchParams({ view, symbol, tf: timeframe });
    window.history.replaceState(null, "", `?${next}`);
  }, [view, symbol, timeframe]);

  return { symbol, setSymbol, timeframe, setTimeframe, view, setView };
}

export default function App() {
  return (
    <AlertsProvider>
      <Shell />
    </AlertsProvider>
  );
}

function Shell() {
  const { symbol, setSymbol, timeframe, setTimeframe, view, setView } = useUrlState();
  const [refreshKey, setRefreshKey] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const openMarket = useCallback(
    (next: string) => {
      setSymbol(next);
      if (view === "journal" || view === "today" || view === "risk") setView("markets");
      document.querySelector(".main")?.scrollTo({ top: 0, behavior: "smooth" });
    },
    [view, setSymbol, setView],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<Command[]>(
    () => [
      ...VIEWS.map((v) => ({
        id: `view-${v.id}`,
        label: v.label,
        group: "Go to",
        run: () => setView(v.id),
      })),
      ...marketCommands((s) => {
        setSymbol(s);
        setView("markets");
      }),
      {
        id: "action-backtest",
        label: `Backtest a strategy on ${findMarket(symbol).label}`,
        group: "Action",
        keywords: "strategy lab backtest",
        run: () => setView("strategies"),
      },
      {
        id: "action-size",
        label: "Position size calculator",
        group: "Action",
        keywords: "risk lot size contracts",
        run: () => setView("risk"),
      },
      {
        id: "action-log",
        label: "Log a trade",
        group: "Action",
        keywords: "journal add trade",
        run: () => setView("journal"),
      },
      { id: "action-refresh", label: "Refresh data", group: "Action", keywords: "reload", run: refresh },
    ],
    [symbol, setSymbol, setView, refresh],
  );

  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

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
          <button
            type="button"
            className="search-trigger"
            onClick={() => setPaletteOpen(true)}
            aria-label="Search markets and commands"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <span>Search</span>
            <kbd>{isMac ? "⌘" : "Ctrl"} K</kbd>
          </button>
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
          <AlertBell />
          <button type="button" className="icon-button" onClick={refresh} aria-label="Refresh data" title="Refresh data">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
            </svg>
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <Watchlist selected={symbol} onSelect={openMarket} refreshKey={refreshKey} />
      </aside>

      <main className="main" key={view}>
        {view === "today" && <TodayView refreshKey={refreshKey} onOpen={openMarket} />}
        {view === "markets" && <MarketsView symbol={symbol} timeframe={timeframe} refreshKey={refreshKey} />}
        {view === "strategies" && <StrategyLab symbol={symbol} onSymbol={setSymbol} />}
        {view === "risk" && <RiskView symbol={symbol} />}
        {view === "journal" && <JournalView refreshKey={refreshKey} />}
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
    </div>
  );
}
