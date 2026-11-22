import type { InstrumentType } from "./api";

export interface MarketMeta {
  symbol: string;
  label: string;
  name: string;
  ticker: string;
  type: InstrumentType;
  decimals: number;
}

export const MARKET_GROUPS: { title: string; markets: MarketMeta[] }[] = [
  {
    title: "Spot & Index",
    markets: [
      { symbol: "XAUUSD", label: "XAUUSD", name: "Gold Spot", ticker: "XAU/USD", type: "spot", decimals: 2 },
      { symbol: "XAGUSD", label: "XAGUSD", name: "Silver Spot", ticker: "XAG/USD", type: "spot", decimals: 3 },
      { symbol: "NAS100", label: "NAS100", name: "Nasdaq-100 Index", ticker: "^NDX", type: "index", decimals: 2 },
    ],
  },
  {
    title: "Futures",
    markets: [
      { symbol: "GOLD_FUT", label: "GC", name: "Gold Futures", ticker: "GC=F", type: "futures", decimals: 2 },
      { symbol: "SILVER_FUT", label: "SI", name: "Silver Futures", ticker: "SI=F", type: "futures", decimals: 3 },
      { symbol: "NASDAQ100", label: "NQ", name: "Nasdaq-100 E-mini", ticker: "NQ=F", type: "futures", decimals: 2 },
      { symbol: "SP500", label: "ES", name: "S&P 500 E-mini", ticker: "ES=F", type: "futures", decimals: 2 },
      { symbol: "DJIA", label: "YM", name: "Dow E-mini", ticker: "YM=F", type: "futures", decimals: 0 },
    ],
  },
];

export const MARKETS: MarketMeta[] = MARKET_GROUPS.flatMap((group) => group.markets);

export function findMarket(symbol: string | null): MarketMeta {
  return MARKETS.find((market) => market.symbol === symbol) ?? MARKETS[0];
}
