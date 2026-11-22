import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type PriceAlert } from "../api";
import { price, relativeTime } from "../format";
import { findMarket } from "../markets";

interface Toast {
  id: number;
  title: string;
  body: string;
  tone: "up" | "down" | "info";
}

interface AlertsContextValue {
  alerts: PriceAlert[];
  unseen: number;
  create: (symbol: string, level: number, note?: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  markSeen: () => void;
  toast: (t: Omit<Toast, "id">) => void;
  notificationsEnabled: boolean;
  enableNotifications: () => void;
}

const AlertsContext = createContext<AlertsContextValue | null>(null);
const SEEN_KEY = "vectramark.alerts.seen";
const POLL_MS = 60_000;

function loadSeen(): Set<number> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as number[]);
  } catch {
    return new Set();
  }
}

function saveSeen(ids: Set<number>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-200)));
  } catch {
    /* storage unavailable */
  }
}

export function AlertsProvider({ children }: { children: ReactNode }) {
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [seen, setSeen] = useState<Set<number>>(loadSeen);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const announced = useRef<Set<number>>(new Set(loadSeen()));
  const first = useRef(true);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all, { ...t, id }].slice(-4));
    window.setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 7000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await api.alerts.list();
      setAlerts(list);
      const fresh = list.filter((a) => a.status === "triggered" && !announced.current.has(a.id));
      fresh.forEach((a) => announced.current.add(a.id));
      // Do not replay old triggers when the page first loads.
      if (first.current) {
        first.current = false;
        return;
      }
      for (const a of fresh) {
        const m = findMarket(a.symbol);
        const title = `${m.label} ${a.direction === "above" ? "rose above" : "fell below"} ${price(a.price, m.decimals)}`;
        toast({ title, body: a.note ?? m.name, tone: a.direction === "above" ? "up" : "down" });
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification(`VectraMark · ${title}`, { body: a.note ?? m.name, tag: `alert-${a.id}` });
        }
      }
    } catch {
      /* backend offline; try again next poll */
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const create = useCallback(
    async (symbol: string, level: number, note?: string) => {
      const alert = await api.alerts.create(symbol, level, note);
      const m = findMarket(symbol);
      toast({
        title: `Alert set on ${m.label}`,
        body: `When price goes ${alert.direction} ${price(alert.price, m.decimals)}`,
        tone: "info",
      });
      await refresh();
    },
    [refresh, toast],
  );

  const remove = useCallback(
    async (id: number) => {
      await api.alerts.remove(id);
      await refresh();
    },
    [refresh],
  );

  const triggered = alerts.filter((a) => a.status === "triggered");
  const unseen = triggered.filter((a) => !seen.has(a.id)).length;

  const markSeen = useCallback(() => {
    const next = new Set(seen);
    triggered.forEach((a) => next.add(a.id));
    setSeen(next);
    saveSeen(next);
  }, [seen, triggered]);

  const enableNotifications = useCallback(() => {
    if (typeof Notification === "undefined") return;
    void Notification.requestPermission().then(setPermission);
  }, []);

  const value = useMemo<AlertsContextValue>(
    () => ({
      alerts,
      unseen,
      create,
      remove,
      markSeen,
      toast,
      notificationsEnabled: permission === "granted",
      enableNotifications,
    }),
    [alerts, unseen, create, remove, markSeen, toast, permission, enableNotifications],
  );

  return (
    <AlertsContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <strong>{t.title}</strong>
            <span>{t.body}</span>
          </div>
        ))}
      </div>
    </AlertsContext.Provider>
  );
}

export function useAlerts(): AlertsContextValue {
  const ctx = useContext(AlertsContext);
  if (!ctx) throw new Error("useAlerts must be used inside AlertsProvider");
  return ctx;
}

/* ---------- Bell + drawer ---------- */

export function AlertBell() {
  const { alerts, unseen, remove, markSeen, notificationsEnabled, enableNotifications } = useAlerts();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    markSeen();
    const close = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const active = alerts.filter((a) => a.status === "active");
  const triggered = alerts.filter((a) => a.status === "triggered");

  return (
    <div className="bell-wrap" ref={panel}>
      <button
        type="button"
        className="icon-button"
        aria-label={`Price alerts${unseen ? `, ${unseen} new` : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unseen > 0 && <span className="badge">{unseen}</span>}
      </button>
      {open && (
        <div className="drawer" role="dialog" aria-label="Price alerts">
          <header>
            <strong>Price alerts</strong>
            <span className="muted small">{active.length} active</span>
          </header>
          {!notificationsEnabled && typeof Notification !== "undefined" && (
            <button type="button" className="btn btn-ghost full" onClick={enableNotifications}>
              Enable desktop notifications
            </button>
          )}
          {alerts.length === 0 && (
            <p className="muted small">
              No alerts yet. Use “Set alert” on a market or the bell next to a key level.
            </p>
          )}
          {active.length > 0 && <span className="eyebrow">Watching</span>}
          <ul className="alert-list">
            {active.map((a) => (
              <AlertRow key={a.id} alert={a} onRemove={() => remove(a.id)} />
            ))}
          </ul>
          {triggered.length > 0 && <span className="eyebrow">Triggered</span>}
          <ul className="alert-list">
            {triggered.slice(0, 10).map((a) => (
              <AlertRow key={a.id} alert={a} onRemove={() => remove(a.id)} />
            ))}
          </ul>
          <p className="muted tiny">Checked every 5 minutes against delayed daily candles.</p>
        </div>
      )}
    </div>
  );
}

function AlertRow({ alert, onRemove }: { alert: PriceAlert; onRemove: () => void }) {
  const m = findMarket(alert.symbol);
  return (
    <li className={alert.status}>
      <span className={`dir dir-${alert.direction}`} aria-hidden="true">
        {alert.direction === "above" ? "▲" : "▼"}
      </span>
      <span className="alert-text">
        <strong>
          {m.label} {alert.direction} <span className="mono">{price(alert.price, m.decimals)}</span>
        </strong>
        <small className="muted">
          {alert.status === "triggered"
            ? `Triggered ${relativeTime(alert.triggered_at)}`
            : `Set ${relativeTime(alert.created_at)} at ${price(alert.reference_price, m.decimals)}`}
          {alert.note ? ` · ${alert.note}` : ""}
        </small>
      </span>
      <button type="button" className="icon-btn" aria-label="Delete alert" onClick={onRemove}>
        ✕
      </button>
    </li>
  );
}

/* ---------- Quick "set alert" popover ---------- */

export function SetAlertButton({
  symbol,
  defaultPrice,
  label = "Set alert",
  compact = false,
}: {
  symbol: string;
  defaultPrice?: number;
  label?: string;
  compact?: boolean;
}) {
  const { create } = useAlerts();
  const m = findMarket(symbol);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(defaultPrice ? defaultPrice.toFixed(m.decimals) : "");
    setError(null);
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, defaultPrice, m.decimals]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await create(symbol, Number(value), note);
      setOpen(false);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="popover-wrap" ref={box}>
      <button
        type="button"
        className={compact ? "icon-btn bell-mini" : "btn"}
        aria-label={compact ? `Set alert at ${price(defaultPrice, m.decimals)}` : undefined}
        title={compact ? "Alert me at this level" : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {!compact && label}
      </button>
      {open && (
        <form className="popover" onSubmit={submit}>
          <strong>Alert on {m.label}</strong>
          <label>
            Price level
            <input
              type="number"
              step="any"
              min="0"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
              autoFocus
            />
          </label>
          <label>
            Note (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. retest of breakout" />
          </label>
          {error && <span className="tone-down small">{error}</span>}
          <button type="submit" className="btn btn-primary" disabled={busy || !value}>
            {busy ? "Saving…" : "Create alert"}
          </button>
        </form>
      )}
    </div>
  );
}
