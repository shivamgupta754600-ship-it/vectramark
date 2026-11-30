import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  { id: "strategies", label: "Strategy" },
  { id: "risk", label: "Risk" },
  { id: "journal", label: "Journal" },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

const VIEW_ICONS: Record<ViewId, ReactNode> = {
  today: (
    <svg viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  ),
  markets: (
    <svg viewBox="0 0 24 24">
      <path d="M3 3v18h18" />
      <path d="M7 16l4-5 4 4 5-7" />
    </svg>
  ),
  strategies: (
    <svg viewBox="0 0 24 24">
      <path d="M10 2v7.53a2 2 0 01-.21.9L4.72 20.55a1 1 0 00.9 1.45h12.76a1 1 0 00.9-1.45l-5.07-10.12A2 2 0 0114 9.53V2" />
      <path d="M8.5 2h7" />
    </svg>
  ),
  risk: (
    <svg viewBox="0 0 24 24">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  ),
  journal: (
    <svg viewBox="0 0 24 24">
      <path d="M4 19.5A2.5 2.5 0 016.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
    </svg>
  ),
};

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

function use3DTilt(containerRef: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) return;

    const handleMove = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest(".card, .heat-tile, .strategy-card, .session");
      if (!target || !(target instanceof HTMLElement)) return;
      const rect = target.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const y = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      target.style.transform = `perspective(800px) rotateY(${x * 2.5}deg) rotateX(${-y * 2.5}deg) translateY(-2px)`;
    };

    const handleLeave = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest(".card, .heat-tile, .strategy-card, .session");
      if (!target || !(target instanceof HTMLElement)) return;
      target.style.transform = "";
    };

    container.addEventListener("mousemove", handleMove);
    container.addEventListener("mouseleave", handleLeave, true);
    return () => {
      container.removeEventListener("mousemove", handleMove);
      container.removeEventListener("mouseleave", handleLeave, true);
    };
  }, deps);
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
  const mainRef = useRef<HTMLDivElement>(null);

  use3DTilt(mainRef, [view, refreshKey]);

  const openMarket = useCallback(
    (next: string) => {
      setSymbol(next);
      if (view === "journal" || view === "today" || view === "risk") setView("markets");
      mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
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
      {/* Animated background */}
      <div className="bg-mesh" aria-hidden="true">
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <div className="orb orb-3" />
      </div>
      <div className="bg-grid" aria-hidden="true" />

      {/* Vertical nav rail */}
      <nav className="nav-rail" aria-label="Sections">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M3 17l5-6 4 4 8-10" />
              <path d="M15 5h5v5" />
            </svg>
          </span>
        </div>
        <div className="nav-items">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={`nav-item ${v.id === view ? "active" : ""}`}
              aria-current={v.id === view ? "page" : undefined}
              onClick={() => setView(v.id)}
            >
              {VIEW_ICONS[v.id]}
              <span>{v.label}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* Sidebar with watchlist */}
      <aside className="sidebar">
        <Watchlist selected={symbol} onSelect={openMarket} refreshKey={refreshKey} />
      </aside>

      {/* Content area */}
      <div className="content-wrap">
        <header className="toolbar">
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
          <div className="toolbar-right">
            <AlertBell />
            <button type="button" className="icon-button" onClick={refresh} aria-label="Refresh data" title="Refresh data">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
              </svg>
            </button>
          </div>
        </header>

        <main className="main" key={view} ref={mainRef}>
          {view === "today" && <TodayView refreshKey={refreshKey} onOpen={openMarket} />}
          {view === "markets" && <MarketsView symbol={symbol} timeframe={timeframe} refreshKey={refreshKey} />}
          {view === "strategies" && <StrategyLab symbol={symbol} onSymbol={setSymbol} />}
          {view === "risk" && <RiskView symbol={symbol} />}
          {view === "journal" && <JournalView refreshKey={refreshKey} />}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
    </div>
  );
}
