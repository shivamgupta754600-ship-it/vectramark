import { useEffect, useMemo, useRef, useState } from "react";
import { MARKETS } from "../markets";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  keywords?: string;
  run: () => void;
}

function score(command: Command, query: string): number {
  if (!query) return 1;
  const text = `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""}`.toLowerCase();
  const q = query.toLowerCase().trim();
  if (command.label.toLowerCase().startsWith(q)) return 3;
  if (text.includes(q)) return 2;
  // Loose subsequence match ("xau" -> "XAUUSD").
  let i = 0;
  for (const ch of text) if (ch === q[i]) i += 1;
  return i === q.length ? 1 : 0;
}

export function CommandPalette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const results = useMemo(
    () =>
      commands
        .map((c) => ({ c, s: score(c, query) }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 12)
        .map((r) => r.c),
    [commands, query],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      window.setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => setIndex(0), [query]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;

  const run = (command?: Command) => {
    if (!command) return;
    onClose();
    command.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="palette-input">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={input}
            value={query}
            placeholder="Search markets, pages, actions…"
            aria-label="Search commands"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(results[index]);
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <ul ref={list} className="palette-list" role="listbox">
          {results.length === 0 && <li className="empty muted">No matches</li>}
          {results.map((c, i) => (
            <li
              key={c.id}
              role="option"
              aria-selected={i === index}
              data-index={i}
              className={i === index ? "active" : ""}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                run(c);
              }}
            >
              <span className="palette-group">{c.group}</span>
              <span className="palette-label">{c.label}</span>
              {c.hint && <span className="palette-hint muted">{c.hint}</span>}
            </li>
          ))}
        </ul>
        <div className="palette-foot muted">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
        </div>
      </div>
    </div>
  );
}

export function marketCommands(onOpen: (symbol: string) => void): Command[] {
  return MARKETS.map((m) => ({
    id: `market-${m.symbol}`,
    label: `${m.label} · ${m.name}`,
    hint: `${m.type} · ${m.ticker}`,
    group: "Market",
    keywords: `${m.symbol} ${m.ticker} ${m.type}`,
    run: () => onOpen(m.symbol),
  }));
}
