import type { Calendar, CalendarEvent, Confluence, Macro, RealYield } from "../api";
import { percent, price } from "../format";
import type { AsyncState } from "../useAsync";
import { Card, Notice, Pill, Skeleton } from "./Card";

function countdown(minutes: number): string {
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `in ${hours}h ${minutes % 60}m`;
  return `in ${Math.round(hours / 24)}d`;
}

function eventTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** Red bar across the top of the market page when a high-impact event is near. */
export function EventBanner({ calendar }: { calendar?: Calendar }) {
  const next = calendar?.next_high_impact;
  if (!next || next.minutes_until > 48 * 60) return null;
  const urgent = next.minutes_until <= 180;
  return (
    <div className={`event-banner ${urgent ? "urgent" : ""}`} role="status">
      <span className="pulse" aria-hidden="true" />
      <strong>{next.currency} high-impact:</strong> {next.title} {countdown(next.minutes_until)}
      <span className="muted"> · {eventTime(next.time)} · expect volatility</span>
    </div>
  );
}

export function CalendarPanel({ state }: { state: AsyncState<Calendar> }) {
  const data = state.data;
  const upcoming = data?.events.filter((e) => e.status === "upcoming") ?? [];
  const recent = data?.events.filter((e) => e.status === "past").slice(-4).reverse() ?? [];
  return (
    <Card title="Economic calendar" aside={<span className="muted small">USD · High & Medium</span>}>
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {data && (
        <>
          {upcoming.length > 0 ? (
            <EventList events={upcoming.slice(0, 6)} />
          ) : (
            <p className="muted small">{data.note}</p>
          )}
          {recent.length > 0 && (
            <>
              <span className="eyebrow">Recently released</span>
              <EventList events={recent} past />
            </>
          )}
        </>
      )}
    </Card>
  );
}

function EventList({ events, past = false }: { events: CalendarEvent[]; past?: boolean }) {
  return (
    <ul className={`events ${past ? "past" : ""}`}>
      {events.map((event) => (
        <li key={`${event.time}-${event.title}`}>
          <span className={`impact impact-${event.impact.toLowerCase()}`} title={`${event.impact} impact`} />
          <span className="event-title">
            {event.title}
            <small>
              {eventTime(event.time)}
              {!past && ` · ${countdown(event.minutes_until)}`}
            </small>
          </span>
          <span className="event-values mono">
            <small>F {event.forecast ?? "—"}</small>
            <small>P {event.previous ?? "—"}</small>
          </span>
        </li>
      ))}
    </ul>
  );
}

const TF_LABEL = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" } as const;

export function ConfluencePanel({ state }: { state: AsyncState<Confluence> }) {
  const data = state.data;
  return (
    <Card title="Timeframe confluence">
      {state.status === "loading" && <Skeleton />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {data && (
        <>
          <div className="confluence">
            {data.rows.map((row) => {
              const tone = row.bias === "bullish" ? "up" : row.bias === "bearish" ? "down" : "flat";
              return (
                <div key={row.timeframe} className={`tf tf-${tone}`} title={row.explanation}>
                  <span className="eyebrow">{TF_LABEL[row.timeframe]}</span>
                  <strong className={`tone-${tone}`}>{row.bias}</strong>
                  <span className="mono muted small">
                    {row.score > 0 ? "+" : ""}
                    {row.score} / {row.max_score}
                  </span>
                </div>
              );
            })}
          </div>
          <p className="small muted confluence-summary">{data.summary}</p>
        </>
      )}
    </Card>
  );
}

function corrLabel(value: number | null | undefined): string {
  if (value == null) return "—";
  const strength = Math.abs(value) >= 0.6 ? "strong" : Math.abs(value) >= 0.3 ? "moderate" : "weak";
  return `${value.toFixed(2)} · ${strength} ${value < 0 ? "inverse" : "positive"}`;
}

export function MacroPanel({
  state,
  decimals,
  realYield,
}: {
  state: AsyncState<Macro>;
  decimals: number;
  realYield?: RealYield;
}) {
  const data = state.data;
  const b = data?.basis;
  return (
    <Card title="Macro drivers">
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && <Notice>{state.error.message}</Notice>}
      {data && (
        <>
          <ul className="drivers">
            {data.drivers.map((d) => (
              <li key={d.symbol}>
                <div>
                  <strong>{d.name}</strong>
                  {d.error ? (
                    <small className="muted">unavailable</small>
                  ) : (
                    <small className="mono">
                      {price(d.last, 3)}{" "}
                      <span className={(d.change_5d_pct ?? 0) >= 0 ? "tone-up" : "tone-down"}>
                        {percent(d.change_5d_pct)} 5d
                      </span>
                    </small>
                  )}
                </div>
                {!d.error && (
                  <div className="corr">
                    <CorrBar value={d.correlation_90d ?? null} />
                    <small className="muted">90d corr {corrLabel(d.correlation_90d)}</small>
                  </div>
                )}
              </li>
            ))}
            {realYield && (
              <li>
                <div>
                  <strong title={realYield.source}>10Y real yield (TIPS)</strong>
                  <small className="mono">
                    {realYield.last.toFixed(2)}%{" "}
                    {realYield.change_5d_bp != null && (
                      <span className={realYield.change_5d_bp >= 0 ? "tone-up" : "tone-down"}>
                        {realYield.change_5d_bp > 0 ? "+" : ""}
                        {realYield.change_5d_bp.toFixed(0)}bp 5d
                      </span>
                    )}
                  </small>
                </div>
                {realYield.correlation_90d !== undefined && (
                  <div className="corr">
                    <CorrBar value={realYield.correlation_90d ?? null} />
                    <small className="muted">90d corr {corrLabel(realYield.correlation_90d)}</small>
                  </div>
                )}
              </li>
            )}
          </ul>
          {b && !b.error && b.basis != null && (
            <div className="basis">
              <span className="eyebrow">Spot vs futures gap</span>
              <div className="basis-row mono">
                <span>
                  {b.spot_symbol} {price(b.spot_close, decimals)}
                </span>
                <span className="muted">vs</span>
                <span>
                  {b.futures_ticker} {price(b.futures_close, decimals)}
                </span>
                <Pill tone={b.basis >= 0 ? "info" : "flat"}>
                  {b.basis >= 0 ? "+" : ""}
                  {price(b.basis, decimals)} ({percent(b.basis_pct)})
                </Pill>
              </div>
              <small className="muted">{b.note}</small>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function CorrBar({ value }: { value: number | null }) {
  const width = value == null ? 0 : Math.abs(value) * 50;
  return (
    <span className="corrbar" aria-hidden="true">
      <span
        className={value != null && value < 0 ? "neg" : "pos"}
        style={value != null && value < 0 ? { right: "50%", width: `${width}%` } : { left: "50%", width: `${width}%` }}
      />
    </span>
  );
}
