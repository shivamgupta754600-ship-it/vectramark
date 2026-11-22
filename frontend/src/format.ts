export function price(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function percent(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}%`;
}

export function signed(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${price(value, decimals)}`;
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "time unknown";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const LABELS: Record<string, string> = {
  price_vs_sma20: "Price vs SMA 20",
  price_vs_ema20: "Price vs EMA 20",
  price_vs_sma50: "Price vs SMA 50",
  price_vs_sma200: "Price vs SMA 200",
  rsi14: "RSI 14",
  macd_histogram: "MACD histogram",
  horizon_return: "Period return",
  ohlc_valid: "OHLC values valid",
  timestamps_valid: "Timestamps valid",
  duplicates_absent: "No duplicate candles",
  sufficient_history: "Enough history",
  freshness: "Data is fresh",
  near_price: "Near price",
};

export function humanize(key: string): string {
  return LABELS[key] ?? key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function toneOf(direction: string | null | undefined): "up" | "down" | "flat" {
  if (direction === "bullish" || direction === "support") return "up";
  if (direction === "bearish" || direction === "resistance") return "down";
  return "flat";
}
