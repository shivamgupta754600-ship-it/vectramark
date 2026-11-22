import { useMemo, useState } from "react";
import { api, normalizeNews, type Timeframe } from "../api";
import { Notice, Pill } from "../components/Card";
import { SetAlertButton } from "../components/Alerts";
import { CalendarPanel, ConfluencePanel, EventBanner, MacroPanel } from "../components/Insights";
import { PositioningPanel, SeasonalityPanel, VolatilityPanel } from "../components/ProPanels";
import { BiasPanel, BriefPanel, LevelsPanel, NewsPanel, QualityPanel } from "../components/Panels";
import { PriceChart } from "../components/PriceChart";
import { percent, price, shortDate, signed } from "../format";
import { findMarket } from "../markets";
import { useAsync } from "../useAsync";

const TYPE_LABEL = { spot: "Spot", futures: "Futures", index: "Cash index" } as const;

interface MarketsViewProps {
  symbol: string;
  timeframe: Timeframe;
  refreshKey: number;
}

export function MarketsView({ symbol, timeframe, refreshKey }: MarketsViewProps) {
  const [briefKey, setBriefKey] = useState(0);
  const market = findMarket(symbol);
  const fresh = refreshKey > 0;

  const history = useAsync(() => api.history(symbol, "1y", fresh), [symbol, refreshKey]);
  const indicators = useAsync(() => api.indicators(symbol, fresh), [symbol, refreshKey]);
  const snapshot = useAsync(() => api.snapshot(symbol, timeframe, fresh), [symbol, timeframe, refreshKey]);
  const brief = useAsync(
    () => api.brief(symbol, timeframe, fresh || briefKey > 0),
    [symbol, timeframe, refreshKey, briefKey],
  );
  const confluence = useAsync(() => api.confluence(symbol, fresh), [symbol, refreshKey]);
  const macro = useAsync(() => api.macro(symbol, fresh), [symbol, refreshKey]);
  const positioning = useAsync(() => api.positioning(symbol, fresh), [symbol, refreshKey]);
  const volatility = useAsync(() => api.volatility(symbol, fresh), [symbol, refreshKey]);
  const seasonality = useAsync(() => api.seasonality(symbol), [symbol]);
  const realYield = useAsync(() => api.realYield(symbol), [symbol]);
  const calendar = useAsync(() => api.calendar(fresh), [refreshKey]);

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
    <>
      <EventBanner calendar={calendar.data} />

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
        <div className="market-actions">
          <SetAlertButton symbol={symbol} defaultPrice={last?.close} />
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
        {history.status === "ok" && (
          <PriceChart
            candles={candles}
            levels={levels ?? []}
            decimals={market.decimals}
            indicators={indicators.data}
          />
        )}
      </section>

      <BriefPanel state={brief} onRetry={() => setBriefKey((k) => k + 1)} />

      <div className="grid">
        <ConfluencePanel state={confluence} />
        <MacroPanel state={macro} decimals={market.decimals} realYield={realYield.data} />
        <CalendarPanel state={calendar} />
      </div>

      <div className="grid">
        <VolatilityPanel state={volatility} decimals={market.decimals} />
        <PositioningPanel state={positioning} />
        <SeasonalityPanel state={seasonality} />
      </div>

      <div className="grid">
        <BiasPanel section={snap?.bias} />
        <LevelsPanel
          symbol={symbol}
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
    </>
  );
}
