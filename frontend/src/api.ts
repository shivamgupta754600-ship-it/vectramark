// Typed client for the VectraMark FastAPI backend.

export type InstrumentType = "spot" | "futures" | "index";
export type Bias = "bullish" | "bearish" | "neutral";
export type Timeframe = "daily" | "weekly" | "monthly" | "yearly";

export interface Candle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface Instrument {
  internal_symbol: string;
  name: string;
  instrument_type: InstrumentType;
  provider_name: string;
  provider_symbol: string;
  description: string;
}

export interface History {
  symbol: string;
  count: number;
  data: Candle[];
  instrument: Instrument;
}

export interface Section<T> {
  status: "ok" | "error";
  generated_at: string;
  data: T | null;
  error_code: string | null;
  message: string | null;
}

export interface BiasSignal {
  name: string;
  value: number | null;
  unit: string;
  direction: Bias;
  explanation: string;
}

export interface BiasResult {
  latest_close: number;
  as_of: string;
  bias: Bias;
  score: number;
  explanation: string;
  signals: BiasSignal[];
}

export interface Level {
  price: number;
  zone_low: number;
  zone_high: number;
  kind: "support" | "resistance" | "near_price";
  touch_count: number;
  explanation: string;
}

export interface LevelsResult {
  latest_close: number;
  levels: Level[];
}

export interface NewsItem {
  title: string;
  url: string;
  source: string | null;
  published_at: string | null;
  theme: string;
  confidence: "low" | "medium" | "high";
  interpretation: string;
}

export interface SafetyResult {
  status: "review_required" | "no_flags_detected";
  review_required: boolean;
  flags: string[];
  checked_articles: number;
}

export interface QualityResult {
  status: "good" | "warning" | "invalid";
  candle_count: number;
  last_candle_timestamp: string | null;
  data_age_seconds: number | null;
  checks: Record<string, boolean>;
  issues: string[];
  warnings: string[];
}

export interface Snapshot {
  symbol: string;
  timeframe: Timeframe;
  bias: Section<BiasResult>;
  support_resistance: Section<LevelsResult>;
  news_context: Section<unknown>;
  news_safety: Section<SafetyResult>;
  data_quality: Section<QualityResult>;
  disclaimer: string;
}

export interface BriefLevel {
  kind: Level["kind"];
  price: number;
  touch_count: number | null;
  distance_pct: number | null;
}

export interface Brief {
  symbol: string;
  market_name: string;
  instrument_type: InstrumentType;
  provider_symbol: string;
  generated_at: string;
  as_of: string | null;
  latest_close: number | null;
  bias: Bias | null;
  headline: string;
  summary: string;
  watch_items: string[];
  key_levels: BriefLevel[];
  review_required: boolean;
  data_quality: string | null;
  unavailable_sections: string[];
  writer: "llm" | "rule_based";
  fallback_reason: string | null;
  disclaimer: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const API = "/api/v1";
const TTL_MS = 60_000;
const inflight = new Map<string, { at: number; promise: Promise<unknown> }>();

/** GET JSON, sharing identical requests made within a minute. */
async function get<T>(path: string, { fresh = false } = {}): Promise<T> {
  const url = `${API}${path}`;
  const hit = inflight.get(url);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.promise as Promise<T>;

  const promise = fetch(url).then(async (response) => {
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = typeof body.detail === "string" ? body.detail : response.statusText;
      throw new ApiError(detail || `Request failed (${response.status})`, response.status);
    }
    return response.json() as Promise<T>;
  });
  inflight.set(url, { at: Date.now(), promise });
  promise.catch(() => inflight.delete(url));
  return promise;
}

/** Non-GET request that never shares results. */
async function send<T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = Array.isArray(payload.detail)
      ? payload.detail.map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).slice(-1)}: ${d.msg}`).join("; ")
      : payload.detail;
    throw new ApiError(detail || `Request failed (${response.status})`, response.status);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const api = {
  history: (symbol: string, period = "1y", fresh = false) =>
    get<History>(`/market-data/history/${symbol}?period=${period}&interval=1d`, { fresh }),
  snapshot: (symbol: string, timeframe: Timeframe, fresh = false) =>
    get<Snapshot>(`/analytics/snapshot/${symbol}?timeframe=${timeframe}`, { fresh }),
  brief: (symbol: string, timeframe: Timeframe, fresh = false) =>
    get<Brief>(`/analytics/brief/${symbol}?timeframe=${timeframe}`, { fresh }),
  indicators: (symbol: string, fresh = false) =>
    get<Indicators>(`/analytics/indicators/${symbol}?period=1y`, { fresh }),
  confluence: (symbol: string, fresh = false) =>
    get<Confluence>(`/analytics/confluence/${symbol}`, { fresh }),
  macro: (symbol: string, fresh = false) => get<Macro>(`/analytics/macro/${symbol}`, { fresh }),
  calendar: (fresh = false) => get<Calendar>(`/calendar?impact=High&impact=Medium`, { fresh }),
  strategies: () => get<StrategyInfo[]>(`/strategies`),
  backtest: (id: string, symbol: string, params: Record<string, string | number>) =>
    get<BacktestResult>(
      `/strategies/${id}/backtest/${symbol}?${new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      )}`,
    ),
  evalPresets: () => get<Record<string, { name: string; rules: EvalRules }>>(`/risk/prop-eval/presets`),
  simulateEval: (body: { rules: EvalRules; trader: TraderProfile; simulations?: number; sample_paths?: number }) =>
    send<PropEvalResponse>("POST", `/risk/prop-eval/simulate`, body),
  journal: {
    list: (marketType?: string) =>
      fetchJson<JournalTrade[]>(`/journal/trades${marketType ? `?market_type=${marketType}` : ""}`),
    stats: (marketType?: string) =>
      fetchJson<JournalStats>(`/journal/stats${marketType ? `?market_type=${marketType}` : ""}`),
    add: (trade: JournalTradeInput) => send<JournalTrade>("POST", `/journal/trades`, trade),
    update: (id: number, changes: Partial<JournalTradeInput>) =>
      send<JournalTrade>("PATCH", `/journal/trades/${id}`, changes),
    remove: (id: number) => send<void>("DELETE", `/journal/trades/${id}`),
  },
  overview: (fresh = false) => get<Overview>(`/overview${fresh ? "?fresh=true" : ""}`, { fresh }),
  overviewBrief: (fresh = false) => get<OverviewBrief>(`/overview/brief`, { fresh }),
  positioning: (symbol: string, fresh = false) =>
    get<Positioning>(`/analytics/positioning/${symbol}`, { fresh }),
  volatility: (symbol: string, fresh = false) =>
    get<Volatility>(`/analytics/volatility/${symbol}`, { fresh }),
  seasonality: (symbol: string) => get<Seasonality>(`/analytics/seasonality/${symbol}`),
  realYield: (symbol?: string) => get<RealYield>(`/macro/real-yield${symbol ? `?symbol=${symbol}` : ""}`),
  alerts: {
    list: () => fetchJson<PriceAlert[]>(`/alerts`),
    create: (symbol: string, price: number, note?: string) =>
      send<PriceAlert>("POST", `/alerts`, { symbol, price, note: note || null }),
    remove: (id: number) => send<void>("DELETE", `/alerts/${id}`),
    check: () => send<PriceAlert[]>("POST", `/alerts/check`),
  },
};

/** Uncached GET for data the user edits (the journal). */
async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`);
  if (!response.ok) throw new ApiError(`Request failed (${response.status})`, response.status);
  return response.json() as Promise<T>;
}

/** The snapshot returns news either flat or as {article, context} pairs. */
export function normalizeNews(data: unknown): NewsItem[] {
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { data?: unknown })?.data)
      ? (data as { data: unknown[] }).data
      : [];
  return items.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const flat =
      "article" in item || "context" in item
        ? { ...(item.article as object), ...(item.context as object) }
        : item;
    return [flat as unknown as NewsItem];
  });
}

/** Turn backend error codes into a sentence a trader can act on. */
export function explainSectionError(code: string | null): string {
  switch (code) {
    case "ProviderNotConfiguredError":
      return "This market needs a free Twelve Data API key. Add TWELVE_DATA_API_KEY to .env and restart the server.";
    case "ProviderUnavailableError":
      return "The free data feed is busy right now. Try again in a minute; downloaded data is cached.";
    default:
      return "This section is temporarily unavailable.";
  }
}

/* ---------- Market insights ---------- */

export interface Point {
  time: string;
  value: number;
}

export interface Indicators {
  symbol: string;
  series: Record<string, Point[]>;
  latest: Record<string, number | null>;
}

export interface ConfluenceRow {
  timeframe: "daily" | "weekly" | "monthly";
  bars: number;
  bias: Bias;
  score: number;
  max_score: number;
  latest_close: number;
  explanation: string;
}

export interface Confluence {
  symbol: string;
  rows: ConfluenceRow[];
  summary: string;
}

export interface MacroDriver {
  symbol: string;
  name: string;
  last?: number;
  change_5d_pct?: number | null;
  correlation_30d?: number | null;
  correlation_90d?: number | null;
  error?: string;
}

export interface Basis {
  date?: string;
  spot_close?: number;
  futures_close?: number;
  basis?: number;
  basis_pct?: number;
  spot_symbol?: string;
  futures_symbol?: string;
  futures_ticker?: string;
  note?: string;
  error?: string;
}

export interface Macro {
  symbol: string;
  drivers: MacroDriver[];
  basis: Basis | null;
}

export interface CalendarEvent {
  title: string;
  currency: string;
  impact: "High" | "Medium" | "Low" | "Holiday";
  time: string;
  forecast: string | null;
  previous: string | null;
  status: "upcoming" | "past";
  minutes_until: number;
}

export interface Calendar {
  events: CalendarEvent[];
  upcoming_count: number;
  next_high_impact: CalendarEvent | null;
  fetched_at: string;
  source: string;
  note: string | null;
}

/* ---------- Strategies ---------- */

export interface StrategyInfo {
  id: string;
  name: string;
  style: string;
  summary: string;
  rules: string[];
  best_for: string;
  risks: string;
}

export interface BacktestTrade {
  side: "long" | "short";
  entry_time: string;
  entry_price: number;
  exit_time: string;
  exit_price: number;
  stop_price: number;
  target_price: number | null;
  exit_reason: "stop" | "target" | "signal" | "end_of_data";
  r_multiple: number;
  pnl: number;
  bars_held: number;
}

export interface BacktestMetrics {
  trades: number;
  win_rate_pct: number | null;
  avg_win_r: number | null;
  avg_loss_r: number | null;
  expectancy_r: number | null;
  profit_factor: number | null;
  total_return_pct: number;
  cagr_pct: number | null;
  max_drawdown_pct: number;
  sharpe: number | null;
  best_trade_r: number | null;
  worst_trade_r: number | null;
  avg_bars_held: number | null;
  trades_per_month: number | null;
  max_consecutive_losses: number;
  buy_and_hold_pct: number;
  final_balance: number;
}

export interface BacktestResult {
  strategy: { id: string; name: string };
  symbol: string;
  period: string;
  candles: number;
  metrics: BacktestMetrics;
  equity_curve: { time: string; equity: number; drawdown_pct: number }[];
  trades: BacktestTrade[];
  disclaimer: string;
}

/* ---------- Risk & evaluation ---------- */

export interface EvalRules {
  account_size: number;
  profit_target_pct: number;
  max_daily_loss_pct: number;
  max_drawdown_pct: number;
  drawdown_type: "static" | "trailing";
  min_trading_days: number;
  max_trading_days: number;
}

export interface TraderProfile {
  win_rate: number;
  reward_risk: number;
  risk_pct: number;
  trades_per_day: number;
  daily_stop_pct: number | null;
}

export interface EvalResult {
  pass_rate: number;
  fail_daily_loss_rate: number;
  fail_drawdown_rate: number;
  timeout_rate: number;
  median_days_to_pass: number | null;
  p25_days_to_pass: number | null;
  p75_days_to_pass: number | null;
  expectancy_r: number;
  breakeven_win_rate: number;
  trades_to_target_estimate: number | null;
  simulations: number;
  sample_paths: (number | null)[][];
}

export interface SweepRow {
  risk_pct: number;
  pass_rate: number;
  fail_rate: number;
  timeout_rate: number;
  median_days_to_pass: number | null;
}

export interface PropEvalResponse {
  result: EvalResult;
  risk_sweep: SweepRow[];
  recommended: SweepRow | null;
  disclaimer: string;
}

/* ---------- Journal ---------- */

export type MarketType = "spot" | "futures" | "index" | "forex" | "crypto" | "stock" | "other";

export interface JournalTradeInput {
  symbol: string;
  market_type?: MarketType | null;
  side: "long" | "short";
  entry_time: string;
  entry_price: number;
  quantity: number;
  point_value: number;
  stop_price?: number | null;
  exit_time?: string | null;
  exit_price?: number | null;
  fees?: number;
  strategy?: string | null;
  tags?: string[];
  notes?: string | null;
}

export interface JournalTrade extends Omit<JournalTradeInput, "tags"> {
  id: number;
  market_type: MarketType;
  tags: string[];
  status: "open" | "closed";
  pnl: number | null;
  r_multiple: number | null;
  risk_amount: number | null;
  hold_hours: number | null;
}

export interface GroupStats {
  trades: number;
  open: number;
  closed: number;
  win_rate_pct: number | null;
  net_pnl: number;
  avg_win: number | null;
  avg_loss: number | null;
  profit_factor: number | null;
  total_r: number | null;
  avg_r: number | null;
  best_trade: number | null;
  worst_trade: number | null;
}

export interface JournalStats {
  overall: GroupStats;
  by: Record<"market_type" | "symbol" | "strategy" | "side", Record<string, GroupStats>>;
  equity_curve: { time: string; pnl: number; r: number }[];
}

/* ---------- Pro insights ---------- */

export type Crowding = "crowded_long" | "leaning_long" | "neutral" | "leaning_short" | "crowded_short";
export type VolRegime = "calm" | "normal" | "elevated" | "extreme" | "unknown";
export type TrendLabel = "trending_up" | "trending_down" | "ranging" | "transition" | "unknown";

export interface OverviewRow {
  symbol: string;
  name: string;
  category: string;
  instrument_type: InstrumentType;
  provider_symbol: string;
  last?: number;
  as_of?: string;
  returns?: Record<"1d" | "1w" | "1m" | "3m" | "ytd", number | null>;
  trend?: { label: TrendLabel; efficiency_ratio: number | null };
  volatility?: { regime: VolRegime; percentile: number | null; realized: number | null; day_move_pct: number | null };
  bias?: { label: Bias; score: number };
  spark?: number[];
  positioning?: { cot_index: number; crowding: Crowding; net_change_1w: number } | null;
  error?: string;
}

export interface Overview {
  generated_at: string;
  markets: OverviewRow[];
}

export interface OverviewBrief {
  headline: string;
  summary: string;
  watch_items: string[];
  writer: "llm" | "rule_based";
  generated_at: string;
  disclaimer: string;
}

export interface Positioning {
  symbol: string;
  available: boolean;
  reason?: string;
  contract?: string;
  trader_group?: string;
  secondary_group?: string | null;
  as_of?: string;
  net?: number;
  net_change_1w?: number;
  net_pct_open_interest?: number | null;
  cot_index?: number;
  zscore?: number;
  crowding?: Crowding;
  secondary_net?: number;
  secondary_change_1w?: number;
  history?: { date: string; net: number }[];
  note?: string;
}

export interface MoveBand {
  move: number;
  move_pct: number;
  low: number;
  high: number;
}

export interface Volatility {
  symbol: string;
  last_close: number;
  realized_vol_20d: number | null;
  realized_vol_percentile_1y: number | null;
  regime: VolRegime;
  atr14: number | null;
  atr14_pct: number | null;
  expected_move: { day: MoveBand | null; week: MoveBand | null };
  implied: {
    index: string;
    value: number;
    day: MoveBand | null;
    week: MoveBand | null;
    premium_vs_realized: number | null;
  } | null;
  trend: { label: TrendLabel; efficiency_ratio: number | null; ema50_slope_10d_pct: number | null };
}

export interface Seasonality {
  symbol: string;
  current_month: number;
  month_to_date_pct: number | null;
  years_covered: number;
  months: {
    month: number;
    name: string;
    avg_return_pct: number | null;
    median_return_pct: number | null;
    win_rate_pct: number | null;
    years: number;
  }[];
}

export interface RealYield {
  name: string;
  last: number;
  as_of: string;
  change_5d_bp: number | null;
  correlation_90d?: number | null;
  history: Point[];
  source: string;
}

export interface PriceAlert {
  id: number;
  symbol: string;
  direction: "above" | "below";
  price: number;
  reference_price: number;
  note: string | null;
  status: "active" | "triggered";
  created_at: string;
  triggered_at: string | null;
  triggered_price: number | null;
}
