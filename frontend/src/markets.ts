import type { InstrumentType } from "./api";

/** Dollar value of a 1.00 price move for one unit, per contract size. */
export interface ContractSpec {
  unit: string;
  pointValue: number;
  note?: string;
}

export interface MarketMeta {
  symbol: string;
  label: string;
  name: string;
  ticker: string;
  type: InstrumentType;
  decimals: number;
  contracts?: ContractSpec[];
}

export const MARKET_GROUPS: { title: string; markets: MarketMeta[] }[] = [
  {
    title: "Spot & Index",
    markets: [
      {
        symbol: "XAUUSD", label: "XAUUSD", name: "Gold Spot", ticker: "XAU/USD", type: "spot", decimals: 2,
        contracts: [{ unit: "lot (100 oz)", pointValue: 100 }, { unit: "micro lot (1 oz)", pointValue: 1 }],
      },
      {
        symbol: "XAGUSD", label: "XAGUSD", name: "Silver Spot", ticker: "XAG/USD", type: "spot", decimals: 3,
        contracts: [{ unit: "lot (5,000 oz)", pointValue: 5000 }, { unit: "micro lot (50 oz)", pointValue: 50 }],
      },
      {
        symbol: "NAS100", label: "NAS100", name: "Nasdaq-100 Index", ticker: "^NDX", type: "index", decimals: 2,
        contracts: [{ unit: "CFD contract", pointValue: 1, note: "CFD point value varies by broker" }],
      },
    ],
  },
  {
    title: "Futures",
    markets: [
      {
        symbol: "GOLD_FUT", label: "GC", name: "Gold Futures", ticker: "GC=F", type: "futures", decimals: 2,
        contracts: [{ unit: "GC contract", pointValue: 100 }, { unit: "MGC micro", pointValue: 10 }],
      },
      {
        symbol: "SILVER_FUT", label: "SI", name: "Silver Futures", ticker: "SI=F", type: "futures", decimals: 3,
        contracts: [{ unit: "SI contract", pointValue: 5000 }, { unit: "SIL micro", pointValue: 1000 }],
      },
      {
        symbol: "NASDAQ100", label: "NQ", name: "Nasdaq-100 E-mini", ticker: "NQ=F", type: "futures", decimals: 2,
        contracts: [{ unit: "NQ contract", pointValue: 20 }, { unit: "MNQ micro", pointValue: 2 }],
      },
      {
        symbol: "SP500", label: "ES", name: "S&P 500 E-mini", ticker: "ES=F", type: "futures", decimals: 2,
        contracts: [{ unit: "ES contract", pointValue: 50 }, { unit: "MES micro", pointValue: 5 }],
      },
      {
        symbol: "DJIA", label: "YM", name: "Dow E-mini", ticker: "YM=F", type: "futures", decimals: 0,
        contracts: [{ unit: "YM contract", pointValue: 5 }, { unit: "MYM micro", pointValue: 0.5 }],
      },
    ],
  },
  {
    title: "Macro",
    markets: [
      { symbol: "DXY", label: "DXY", name: "US Dollar Index", ticker: "DX-Y.NYB", type: "index", decimals: 3 },
      { symbol: "US10Y", label: "US10Y", name: "10-Year Yield %", ticker: "^TNX", type: "index", decimals: 3 },
    ],
  },
];

/** Markets you can place trades on (excludes macro reference series). */
export const TRADABLE = MARKET_GROUPS.slice(0, 2).flatMap((group) => group.markets);

export const MARKETS: MarketMeta[] = MARKET_GROUPS.flatMap((group) => group.markets);

export function findMarket(symbol: string | null): MarketMeta {
  return MARKETS.find((market) => market.symbol === symbol) ?? MARKETS[0];
}
