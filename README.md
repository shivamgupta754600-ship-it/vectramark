# VectraMark

**AI-Powered Market Intelligence and Analytics Platform**

**GitHub Repository:** [View VectraMark source code](https://github.com/shivamgupta754600-ship-it/vectramark)

VectraMark is a market intelligence project for gold, silver, and US index markets (spot, futures, and cash indices). It analyzes market data, identifies technical trends, tracks positioning and volatility, explores relevant news, and provides structured research insights.

The project focuses on building a modular, maintainable, and safety-aware foundation for market analysis, with explicit instrument identification, data validation, and transparent handling of uncertainty.

> **Disclaimer:** VectraMark is an educational and analytical software project. Its outputs are not financial advice, investment recommendations, or guarantees of future market performance.

## Supported Markets

VectraMark supports spot, cash-index, and futures markets. Each internal ID maps to exactly one instrument type:

| Market | Internal ID | Provider Ticker | Instrument Type | Data Provider |
|---|---|---|---|---|
| Gold Spot | `XAUUSD` | `XAU/USD` | Spot | Twelve Data (free API key) |
| Silver Spot | `XAGUSD` | `XAGUSD` | Spot | Dukascopy (free, no key) |
| Nasdaq-100 Index | `NAS100` | `^NDX` | Cash index | Yahoo Finance |
| Gold Futures | `GOLD_FUT` | `GC=F` | Futures | Yahoo Finance |
| Silver Futures | `SILVER_FUT` | `SI=F` | Futures | Yahoo Finance |
| Nasdaq-100 E-mini Futures | `NASDAQ100` | `NQ=F` | Futures | Yahoo Finance |
| E-mini S&P 500 Futures | `SP500` | `ES=F` | Futures | Yahoo Finance |
| E-mini Dow Futures | `DJIA` | `YM=F` | Futures | Yahoo Finance |
| US Dollar Index | `DXY` | `DX-Y.NYB` | Index (macro driver) | Yahoo Finance |
| US 10-Year Yield | `US10Y` | `^TNX` | Index (macro driver) | Yahoo Finance |

**Instrument distinction:** `XAUUSD` and `XAGUSD` are spot prices, not futures. Gold and silver futures use `GOLD_FUT` and `SILVER_FUT`. `NAS100` is the Nasdaq-100 cash index, while `NASDAQ100` is the E-mini futures contract. Every API response includes `instrument_type` and `provider_symbol` so the instrument is never ambiguous.

Futures prices differ from spot and cash-index values, and continuous futures series (`=F`) jump when the front-month contract rolls. Spot metals have no exchange volume, so spot candles carry no volume.

### Spot Data Setup

**Silver (`XAGUSD`)** comes from Dukascopy's free public historical feed. No key is needed. Daily candles are built from bid prices in UTC days, and the latest candle is the last completed day. The feed is often busy (HTTP 503), so downloads are retried and every completed file is cached in `data/cache/` (git-ignored); the first load can take a few minutes and later loads are fast. Twelve Data's free plan does not include XAG/USD.

**Gold (`XAUUSD`)** comes from [Twelve Data](https://twelvedata.com/pricing). The free plan is enough:

1. Create a free account and copy your API key.
2. Add it to `.env`:

   ```bash
   TWELVE_DATA_API_KEY=your_key_here
   ```

3. Restart the server.

Without the key, `XAUUSD` returns HTTP 503 with setup instructions; every other market keeps working.

## Current Features

### 1. Technical Market Analysis

- Technical bias classification.
- Indicator-based analysis using market candles.
- Support and resistance level identification.
- Analysis across configurable periods and intervals.

### 2. News Context Analysis

- News context associated with market research.
- Rule-based headline classification and confidence assessment.
- Visibility into uncertain or unclassified headlines.

### 3. Market Safety Guardrails

- Flags for uncertain news classifications.
- Review-required states when the available evidence is insufficient.
- Structured responses intended to make limitations visible.

### 4. Market Data Quality Checks

- Checks for market-data quality and completeness.
- Validation of important candle-data properties.
- Data-quality status included in the research output.

### 5. Unified Research Snapshot API

- Combines technical bias, support and resistance, news context, news safety, and data-quality results.
- Uses FastAPI to expose structured API responses.
- Provides a foundation for future market research features.

### 6. AI Daily Brief

- `GET /api/v1/analytics/brief/{symbol}` summarizes the snapshot in plain English.
- Written by an LLM (Groq) when configured, with a rule-based fallback.
- Built only from snapshot facts, names the instrument type, and rejects text that reads like trading instructions.

### 7. Web Dashboard

- React, TypeScript, and Vite app in `frontend/`, served by FastAPI at `/dashboard/`.
- Watchlist with live quotes and sparklines for every market.
- Candlestick chart (TradingView Lightweight Charts) with volume and support/resistance lines.
- AI brief, technical bias meter, key levels, data-quality checks, and news context.
- Responsive down to phone width, with dark and light themes.

### 8. Market Insights

- Chart indicators: EMA 20/50/200, Bollinger Bands, RSI 14, and MACD panels.
- Multi-timeframe confluence: the bias rules run on daily, weekly, and monthly candles.
- Macro drivers: 30/90-day correlation with the US Dollar Index and 10-year yield, plus the spot-vs-futures gap.
- Economic calendar (Forex Factory weekly export, cached for an hour) with a warning banner before high-impact USD events; the AI brief mentions them too.

### 9. Strategy Lab

- Four rule-based strategies: EMA trend, 20-day breakout, RSI pullback, and Bollinger reversion.
- Backtests fill at the next bar's open, use ATR stops, assume the stop hits first on ambiguous bars, fill gaps at the open, and charge costs.
- Reports win rate, expectancy in R, profit factor, drawdown, Sharpe, and buy-and-hold comparison, with the equity curve and every trade.

### 10. Risk Management and Prop Evaluation

- Position-size calculator with contract specs for spot lots, CFDs, and standard and micro futures.
- Losing-streak and break-even win-rate math for money management.
- Monte Carlo simulator for funded-account challenges: profit target, daily loss limit, static or trailing drawdown, minimum and maximum days, and a personal daily stop.
- Sweeps risk per trade to find the setting with the best pass probability and writes a plain-English game plan. Strategy Lab results can be imported directly.

### 11. Trade Journal

- Log trades with entry, stop, exit, size, fees, strategy, tags, and notes; P&L and R multiples are calculated automatically.
- Filter and compare performance by market type (spot, futures, index, forex, crypto, stock), symbol, and strategy.
- Stored locally in SQLite at `data/journal/journal.db` (git-ignored).

### 12. Today Page and Pro Insights

- **Today** (the dashboard home): trading-session clock, an AI cross-market brief, a market heatmap (1D/1W/1M/3M/YTD), and a regime board showing trend, volatility percentile, expected daily move, bias, and COT crowding for every market.
- **COT positioning** from the free CFTC API: managed money for gold and silver; leveraged funds and asset managers for Nasdaq, S&P, Dow, and the dollar index. Includes a 3-year COT index (0-100) and crowded-long/short flags.
- **Volatility and expected move**: 20-day realized volatility, its 1-year percentile, and 1-sigma daily and weekly ranges, compared with implied volatility from CBOE indexes (VIX, VXN, VXD, GVZ).
- **Seasonality**: average return and win rate for each calendar month over up to 10 years.
- **Real yields**: the 10-year TIPS yield from the US Treasury, with its correlation to the market.
- **Price alerts**: set from any market or key level; checked in the background every 5 minutes, with in-app toasts and optional desktop notifications. Stored in `data/journal/alerts.db`.
- **Command palette** (`⌘K` / `Ctrl+K`) to jump to any market, page, or action.

Free data sources added in this release need no API keys: CFTC Socrata API, US Treasury daily rates CSV, and CBOE volatility indexes via Yahoo Finance.

## Technology Stack

- **Language:** Python 3.12
- **Package and Environment Management:** uv
- **Backend API:** FastAPI
- **Data Analysis:** Pandas and NumPy
- **Machine Learning:** Scikit-learn
- **LLM and Agent Frameworks:** LangChain
- **LLM Provider:** Groq
- **Testing:** pytest
- **Code Quality:** Ruff
- **Frontend:** React, TypeScript, Vite, and TradingView Lightweight Charts

Technology listed for planned features does not necessarily mean that the corresponding feature is fully integrated or operational.

## Project Architecture

VectraMark follows a modular architecture to separate responsibilities and make future changes easier.

- **API Layer:** Handles HTTP requests, routes, and response schemas.
- **Application Layer:** Coordinates market-analysis workflows.
- **Domain Layer:** Contains market-data validation and analytical logic.
- **Configuration Layer:** Centralizes application settings and market configuration.

This separation helps keep API handling, business workflows, analytical rules, and configuration independent.

## Development Setup

### Prerequisites

- Python 3.12
- [uv](https://docs.astral.sh/uv/)
- Node.js 20 or newer (for the dashboard)
- Git

### 1. Clone the Repository

```bash
git clone https://github.com/shivamgupta754600-ship-it/vectramark.git
cd vectramark
```

If you already have the project locally, open its existing directory instead.

### 2. Install Dependencies

```bash
uv sync
```

### 3. Run the Development Server

```bash
uv run uvicorn --app-dir src vectramark.api.main:app --reload
```

The API should be available at:

- **API base URL:** http://127.0.0.1:8000
- **Interactive API documentation:** http://127.0.0.1:8000/docs
- **Dashboard:** http://127.0.0.1:8000/dashboard/ (after building the frontend)

### Build the Dashboard

Build once; FastAPI then serves it at `/dashboard/`:

```bash
cd frontend
npm install
npm run build
```

For frontend development with hot reload, keep the API running on port 8000 and start Vite in another terminal:

```bash
cd frontend
npm run dev
```

Then open http://localhost:5173/dashboard/. API calls are proxied to the backend.

### 4. Run Tests

```bash
uv run pytest
```

### 5. Check Code Quality

```bash
uv run ruff check .
uv run ruff format --check .
```

## Configuration and Security

- Keep API keys and other secrets in local environment variables.
- Do not commit `.env` files or credentials to Git.
- Use `.env.example` to document required environment-variable names without real secret values, when needed.
- Validate external data before using it in analytical workflows.
- Verify that the actual market-data source matches the intended instrument type.
- Treat uncertain analysis and news classifications cautiously.
- Do not interpret an analytical score or market bias as a guaranteed prediction.

## Development Roadmap

Planned areas for future development include:

- Improved market-news relevance and classification.
- More robust analysis across different time horizons.
- Historical strategy evaluation and backtesting.
- A strategy-building workflow with measurable performance metrics.
- Further testing, monitoring, and reliability improvements.
- Verification of futures-series data, historical CSV provenance, and contract-roll behavior.

Features in this roadmap are planned and should not be considered complete until implemented and validated.

## Project Status

**Status:** Active development.

VectraMark is being developed incrementally, with an emphasis on modular design, testing, validation, explicit identification of futures instruments, and careful handling of uncertain results.