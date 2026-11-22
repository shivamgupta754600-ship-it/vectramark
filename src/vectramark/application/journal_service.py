"""Trade journal: validation, P&L and R calculation, and grouped statistics."""

from collections import defaultdict
from datetime import datetime
from typing import Any

from vectramark.infrastructure.market_data.symbol_mapping import PROVIDER_INSTRUMENTS
from vectramark.infrastructure.storage.journal_store import JournalStore

MARKET_TYPES = ("spot", "futures", "index", "forex", "crypto", "stock", "other")


def default_market_type(symbol: str) -> str:
    instrument = PROVIDER_INSTRUMENTS.get(symbol.strip().upper())
    return instrument.instrument_type if instrument else "other"


def enrich(trade: dict[str, Any]) -> dict[str, Any]:
    """Add status, P&L, R multiple, and holding time to a stored trade."""
    sign = 1 if trade["side"] == "long" else -1
    closed = trade.get("exit_price") is not None and trade.get("exit_time")
    result = dict(trade)
    result["tags"] = [t for t in (trade.get("tags") or "").split(",") if t]
    result["status"] = "closed" if closed else "open"
    risk_points = (
        abs(trade["entry_price"] - trade["stop_price"])
        if trade.get("stop_price") is not None
        else None
    )
    result["risk_amount"] = (
        round(risk_points * trade["quantity"] * trade["point_value"], 2)
        if risk_points
        else None
    )
    if closed:
        points = sign * (trade["exit_price"] - trade["entry_price"])
        gross = points * trade["quantity"] * trade["point_value"]
        result["pnl"] = round(gross - (trade.get("fees") or 0), 2)
        result["r_multiple"] = (
            round(result["pnl"] / result["risk_amount"], 2)
            if result["risk_amount"]
            else None
        )
        try:
            held = datetime.fromisoformat(trade["exit_time"]) - datetime.fromisoformat(
                trade["entry_time"]
            )
            result["hold_hours"] = round(held.total_seconds() / 3600, 1)
        except ValueError:
            result["hold_hours"] = None
    else:
        result["pnl"] = None
        result["r_multiple"] = None
        result["hold_hours"] = None
    return result


def stats_for(trades: list[dict[str, Any]]) -> dict[str, Any]:
    closed = [t for t in trades if t["status"] == "closed"]
    pnls = [t["pnl"] for t in closed]
    rs = [t["r_multiple"] for t in closed if t["r_multiple"] is not None]
    wins = [p for p in pnls if p > 0]
    losses = [p for p in pnls if p <= 0]
    gross_loss = -sum(losses)
    return {
        "trades": len(trades),
        "open": len(trades) - len(closed),
        "closed": len(closed),
        "win_rate_pct": round(len(wins) / len(closed) * 100, 1) if closed else None,
        "net_pnl": round(sum(pnls), 2),
        "avg_win": round(sum(wins) / len(wins), 2) if wins else None,
        "avg_loss": round(sum(losses) / len(losses), 2) if losses else None,
        "profit_factor": round(sum(wins) / gross_loss, 2) if gross_loss > 0 else None,
        "total_r": round(sum(rs), 2) if rs else None,
        "avg_r": round(sum(rs) / len(rs), 2) if rs else None,
        "best_trade": round(max(pnls), 2) if pnls else None,
        "worst_trade": round(min(pnls), 2) if pnls else None,
    }


class JournalService:
    def __init__(self, store: JournalStore) -> None:
        self._store = store

    @staticmethod
    def _prepare(values: dict[str, Any], partial: bool = False) -> dict[str, Any]:
        nullable = ("exit_price", "exit_time", "stop_price")
        data = {k: v for k, v in values.items() if v is not None or k in nullable}
        if "symbol" in data:
            data["symbol"] = str(data["symbol"]).strip().upper()
            if not data.get("market_type"):
                data["market_type"] = default_market_type(data["symbol"])
        if data.get("market_type") and data["market_type"] not in MARKET_TYPES:
            raise ValueError(f"market_type must be one of: {', '.join(MARKET_TYPES)}.")
        if "tags" in data and isinstance(data["tags"], list):
            data["tags"] = ",".join(t.strip() for t in data["tags"] if t.strip())
        for key in ("entry_time", "exit_time"):
            if data.get(key) is not None:
                data[key] = datetime.fromisoformat(str(data[key])).isoformat()
        exit_mismatch = (data.get("exit_price") is None) != (
            data.get("exit_time") is None
        )
        if exit_mismatch and not partial:
            raise ValueError("exit_price and exit_time must be given together.")
        return data

    def add(self, values: dict[str, Any]) -> dict[str, Any]:
        return enrich(self._store.add(self._prepare(values)))

    def update(self, trade_id: int, values: dict[str, Any]) -> dict[str, Any] | None:
        row = self._store.update(trade_id, self._prepare(values, partial=True))
        return enrich(row) if row else None

    def delete(self, trade_id: int) -> bool:
        return self._store.delete(trade_id)

    def list(
        self, market_type: str | None = None, symbol: str | None = None
    ) -> list[dict]:
        return [
            enrich(t)
            for t in self._store.list(
                market_type=market_type, symbol=symbol and symbol.upper()
            )
        ]

    def stats(self, market_type: str | None = None) -> dict[str, Any]:
        trades = self.list(market_type=market_type)
        groups: dict[str, dict[str, list]] = {
            "market_type": defaultdict(list),
            "symbol": defaultdict(list),
            "strategy": defaultdict(list),
            "side": defaultdict(list),
        }
        for trade in trades:
            groups["market_type"][trade["market_type"]].append(trade)
            groups["symbol"][trade["symbol"]].append(trade)
            groups["strategy"][trade.get("strategy") or "Unlabelled"].append(trade)
            groups["side"][trade["side"]].append(trade)

        closed = sorted(
            (t for t in trades if t["status"] == "closed"), key=lambda t: t["exit_time"]
        )
        running_pnl = running_r = 0.0
        curve = []
        for trade in closed:
            running_pnl += trade["pnl"]
            running_r += trade["r_multiple"] or 0
            curve.append(
                {
                    "time": trade["exit_time"],
                    "pnl": round(running_pnl, 2),
                    "r": round(running_r, 2),
                }
            )

        return {
            "filter": {"market_type": market_type},
            "overall": stats_for(trades),
            "by": {
                name: {key: stats_for(items) for key, items in sorted(group.items())}
                for name, group in groups.items()
            },
            "equity_curve": curve,
        }
