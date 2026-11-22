import type { Brief, BiasResult, Level, NewsItem, QualityResult, SafetyResult, Section } from "../api";
import { explainSectionError } from "../api";
import { humanize, percent, price, relativeTime, shortDate, toneOf } from "../format";
import type { AsyncState } from "../useAsync";
import { SetAlertButton } from "./Alerts";
import { Card, Notice, Pill, Skeleton } from "./Card";

function SectionError({ section }: { section: Section<unknown> }) {
  return <Notice>{explainSectionError(section.error_code)}</Notice>;
}

/* ---------- AI brief ---------- */

export function BriefPanel({ state, onRetry }: { state: AsyncState<Brief>; onRetry: () => void }) {
  const brief = state.data;
  const aside = brief ? (
    <span className="meta">
      <Pill tone="info">{brief.writer === "llm" ? "AI" : "Rules"}</Pill>
      <span className="muted">{relativeTime(brief.generated_at)}</span>
    </span>
  ) : null;

  return (
    <Card title="Daily brief" aside={aside} className="brief">
      {state.status === "loading" && <Skeleton lines={4} />}
      {state.status === "error" && (
        <Notice>
          {state.error.message}{" "}
          <button type="button" className="link" onClick={onRetry}>
            Retry
          </button>
        </Notice>
      )}
      {brief && (
        <>
          <h3 className={`brief-headline tone-${toneOf(brief.bias)}`}>{brief.headline}</h3>
          <p className="brief-summary">{brief.summary}</p>
          {brief.watch_items.length > 0 && (
            <div className="watch-items">
              <span className="eyebrow">What to watch</span>
              <ul>
                {brief.watch_items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {brief.unavailable_sections.length > 0 && (
            <Notice tone="warn">
              Written without: {brief.unavailable_sections.map(humanize).join(", ")}.
            </Notice>
          )}
        </>
      )}
    </Card>
  );
}

/* ---------- Technical bias ---------- */

export function BiasPanel({ section }: { section?: Section<BiasResult> }) {
  return (
    <Card title="Technical bias">
      {!section && <Skeleton />}
      {section?.status === "error" && <SectionError section={section} />}
      {section?.data && <BiasBody bias={section.data} />}
    </Card>
  );
}

function BiasBody({ bias }: { bias: BiasResult }) {
  const max = Math.max(bias.signals.length, 1);
  const position = ((bias.score + max) / (2 * max)) * 100;
  return (
    <>
      <div className="bias-top">
        <Pill tone={toneOf(bias.bias)}>{bias.bias.toUpperCase()}</Pill>
        <span className="mono muted">
          score {bias.score > 0 ? "+" : ""}
          {bias.score} / {max}
        </span>
      </div>
      <div className="meter" role="img" aria-label={`Bias score ${bias.score} of ${max}`}>
        <div className="meter-track" />
        <div className="meter-knob" style={{ left: `${position}%` }} />
        <div className="meter-labels">
          <span>Bearish</span>
          <span>Neutral</span>
          <span>Bullish</span>
        </div>
      </div>
      <ul className="signals">
        {bias.signals.map((signal) => (
          <li key={signal.name} title={signal.explanation}>
            <span>{humanize(signal.name)}</span>
            <span className={`mono tone-${toneOf(signal.direction)}`}>
              {signal.value == null ? "—" : price(signal.value)} <small>{signal.unit.replaceAll("_", " ")}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ---------- Key levels ---------- */

export function LevelsPanel({
  levels,
  close,
  decimals,
  error,
  symbol,
}: {
  levels?: Level[];
  close?: number;
  decimals: number;
  error?: Section<unknown>;
  symbol?: string;
}) {
  return (
    <Card title="Key levels">
      {error && <SectionError section={error} />}
      {!error && !levels && <Skeleton lines={4} />}
      {levels && levels.length === 0 && <p className="muted">No clear levels in this period.</p>}
      {levels && levels.length > 0 && (
        <table className="levels">
          <thead>
            <tr>
              <th>Type</th>
              <th>Price</th>
              <th>Distance</th>
              <th>Touches</th>
              {symbol && <th aria-label="Alert" />}
            </tr>
          </thead>
          <tbody>
            {[...levels]
              .sort((a, b) => b.price - a.price)
              .map((level) => {
                const distance = close ? ((level.price - close) / close) * 100 : null;
                return (
                  <tr key={`${level.kind}-${level.price}`} title={level.explanation}>
                    <td>
                      <Pill tone={toneOf(level.kind)}>{humanize(level.kind)}</Pill>
                    </td>
                    <td className="mono">{price(level.price, decimals)}</td>
                    <td className="mono muted">{percent(distance)}</td>
                    <td className="mono muted">{level.touch_count}×</td>
                    {symbol && (
                      <td>
                        <SetAlertButton symbol={symbol} defaultPrice={level.price} compact />
                      </td>
                    )}
                  </tr>
                );
              })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

/* ---------- Data quality ---------- */

export function QualityPanel({ section, provider }: { section?: Section<QualityResult>; provider?: string }) {
  const q = section?.data;
  const tone = q?.status === "good" ? "up" : q?.status === "warning" ? "flat" : "down";
  return (
    <Card title="Data quality" aside={q ? <Pill tone={tone}>{q.status.toUpperCase()}</Pill> : null}>
      {!section && <Skeleton />}
      {section?.status === "error" && <SectionError section={section} />}
      {q && (
        <>
          <p className="muted small">
            {q.candle_count} candles · last {shortDate(q.last_candle_timestamp)}
            {provider ? ` · ${provider}` : ""}
          </p>
          <ul className="checks">
            {Object.entries(q.checks).map(([name, ok]) => (
              <li key={name}>
                <span className={`check ${ok ? "ok" : "bad"}`} aria-hidden="true">
                  {ok ? "✓" : "✕"}
                </span>
                {humanize(name)}
              </li>
            ))}
          </ul>
          {[...q.issues, ...q.warnings].map((w) => (
            <Notice key={w} tone="warn">
              {w}
            </Notice>
          ))}
        </>
      )}
    </Card>
  );
}

/* ---------- News ---------- */

export function NewsPanel({
  items,
  error,
  safety,
}: {
  items?: NewsItem[];
  error?: Section<unknown>;
  safety?: SafetyResult | null;
}) {
  return (
    <Card
      title="News context"
      className="news"
      aside={items ? <span className="muted small">{items.length} recent headlines</span> : null}
    >
      {safety?.review_required && (
        <Notice tone="warn">
          <strong>Review before relying on news.</strong> {safety.flags.map(humanize).join(" · ")}
        </Notice>
      )}
      {error && <SectionError section={error} />}
      {!error && !items && <Skeleton lines={5} />}
      {items && items.length === 0 && <p className="muted">No fresh headlines in the last 72 hours.</p>}
      {items && items.length > 0 && (
        <ul className="news-list">
          {items.map((item) => (
            <li key={item.url}>
              <a href={/^https?:\/\//.test(item.url) ? item.url : "#"} target="_blank" rel="noopener noreferrer">
                {item.title}
              </a>
              <div className="news-meta">
                <span>{item.source ?? "Unknown source"}</span>
                <span>{relativeTime(item.published_at)}</span>
                <Pill tone={item.theme === "uncertain" ? "flat" : "info"}>{humanize(item.theme)}</Pill>
                <span className={`conf conf-${item.confidence}`}>{item.confidence} confidence</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
