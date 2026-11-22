import { useEffect, useState } from "react";
import { api, type Candle } from "../api";
import { percent, price } from "../format";
import { MARKET_GROUPS, type MarketMeta } from "../markets";

interface Quote {
  last: number;
  change: number;
  closes: number[];
}

type QuoteState = Quote | "loading" | "error";

function toQuote(candles: Candle[]): Quote | "error" {
  if (candles.length < 2) return "error";
  const last = candles[candles.length - 1].close;
  const previous = candles[candles.length - 2].close;
  return {
    last,
    change: ((last - previous) / previous) * 100,
    closes: candles.slice(-30).map((c) => c.close),
  };
}

/** Load quotes a few at a time so free-tier providers are not flooded. */
function useQuotes(markets: MarketMeta[], refreshKey: number) {
  const [quotes, setQuotes] = useState<Record<string, QuoteState>>({});

  useEffect(() => {
    let active = true;
    const queue = [...markets];
    setQuotes(Object.fromEntries(markets.map((m) => [m.symbol, "loading" as const])));

    const worker = async () => {
      for (let market = queue.shift(); market; market = queue.shift()) {
        const symbol = market.symbol;
        let quote: QuoteState;
        try {
          quote = toQuote((await api.history(symbol, "1y", refreshKey > 0)).data);
        } catch {
          quote = "error";
        }
        if (active) setQuotes((q) => ({ ...q, [symbol]: quote }));
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => {
      active = false;
    };
  }, [markets, refreshKey]);

  return quotes;
}

function Sparkline({ values, tone }: { values: number[]; tone: "up" | "down" }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * 64},${20 - ((v - min) / span) * 18 - 1}`)
    .join(" ");
  return (
    <svg className={`spark spark-${tone}`} viewBox="0 0 64 20" aria-hidden="true">
      <polyline points={points} fill="none" strokeWidth="1.5" />
    </svg>
  );
}

const ALL = MARKET_GROUPS.flatMap((g) => g.markets);

interface WatchlistProps {
  selected: string;
  onSelect: (symbol: string) => void;
  refreshKey: number;
}

export function Watchlist({ selected, onSelect, refreshKey }: WatchlistProps) {
  const quotes = useQuotes(ALL, refreshKey);

  return (
    <nav className="watchlist" aria-label="Markets">
      {MARKET_GROUPS.map((group) => (
        <div key={group.title} className="watch-group">
          <h3>{group.title}</h3>
          <ul>
            {group.markets.map((market) => {
              const quote = quotes[market.symbol];
              const ready = quote && typeof quote === "object";
              const tone = ready && quote.change < 0 ? "down" : "up";
              return (
                <li key={market.symbol}>
                  <button
                    type="button"
                    className={`watch-row ${market.symbol === selected ? "active" : ""}`}
                    onClick={() => onSelect(market.symbol)}
                    aria-label={`${market.label} ${market.name}${
                      ready ? `, ${price(quote.last, market.decimals)}, ${percent(quote.change)}` : ""
                    }`}
                    aria-current={market.symbol === selected ? "true" : undefined}
                  >
                    <span className="watch-id">
                      <strong>{market.label}</strong>
                      <small>{market.name}</small>
                    </span>
                    {ready ? (
                      <>
                        <Sparkline values={quote.closes} tone={tone} />
                        <span className="watch-quote">
                          <span className="mono">{price(quote.last, market.decimals)}</span>
                          <small className={`mono tone-${tone}`}>{percent(quote.change)}</small>
                        </span>
                      </>
                    ) : (
                      <span className="watch-quote muted">{quote === "error" ? "n/a" : "···"}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
