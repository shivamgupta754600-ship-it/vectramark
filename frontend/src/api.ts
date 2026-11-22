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

export const api = {
  history: (symbol: string, period = "1y", fresh = false) =>
    get<History>(`/market-data/history/${symbol}?period=${period}&interval=1d`, { fresh }),
  snapshot: (symbol: string, timeframe: Timeframe, fresh = false) =>
    get<Snapshot>(`/analytics/snapshot/${symbol}?timeframe=${timeframe}`, { fresh }),
  brief: (symbol: string, timeframe: Timeframe, fresh = false) =>
    get<Brief>(`/analytics/brief/${symbol}?timeframe=${timeframe}`, { fresh }),
};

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
