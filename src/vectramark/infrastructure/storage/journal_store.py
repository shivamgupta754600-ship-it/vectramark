"""SQLite persistence for the trade journal."""

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    market_type TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('long', 'short')),
    entry_time TEXT NOT NULL,
    exit_time TEXT,
    entry_price REAL NOT NULL,
    exit_price REAL,
    stop_price REAL,
    quantity REAL NOT NULL,
    point_value REAL NOT NULL DEFAULT 1,
    fees REAL NOT NULL DEFAULT 0,
    strategy TEXT,
    tags TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_trades_market_type ON trades (market_type);
CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades (symbol);
"""

COLUMNS = (
    "symbol",
    "market_type",
    "side",
    "entry_time",
    "exit_time",
    "entry_price",
    "exit_price",
    "stop_price",
    "quantity",
    "point_value",
    "fees",
    "strategy",
    "tags",
    "notes",
)


class JournalStore:
    def __init__(self, path: Path | str) -> None:
        self._path = str(path)
        if self._path != ":memory:":
            Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        # One shared connection keeps ":memory:" databases alive for tests.
        self._conn = sqlite3.connect(self._path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._conn:
            self._conn.executescript(SCHEMA)

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock, self._conn:
            yield self._conn

    def add(self, values: dict[str, Any]) -> dict[str, Any]:
        cols = [c for c in COLUMNS if c in values]
        with self._tx() as conn:
            cursor = conn.execute(
                f"INSERT INTO trades ({', '.join(cols)}) "
                f"VALUES ({', '.join('?' for _ in cols)})",
                [values[c] for c in cols],
            )
            row = conn.execute(
                "SELECT * FROM trades WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
        return dict(row)

    def update(self, trade_id: int, values: dict[str, Any]) -> dict[str, Any] | None:
        cols = [c for c in COLUMNS if c in values]
        with self._tx() as conn:
            if cols:
                conn.execute(
                    f"UPDATE trades SET {', '.join(f'{c} = ?' for c in cols)}, "
                    "updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?",
                    [values[c] for c in cols] + [trade_id],
                )
            row = conn.execute(
                "SELECT * FROM trades WHERE id = ?", (trade_id,)
            ).fetchone()
        return dict(row) if row else None

    def delete(self, trade_id: int) -> bool:
        with self._tx() as conn:
            cursor = conn.execute("DELETE FROM trades WHERE id = ?", (trade_id,))
        return cursor.rowcount > 0

    def get(self, trade_id: int) -> dict[str, Any] | None:
        with self._tx() as conn:
            row = conn.execute(
                "SELECT * FROM trades WHERE id = ?", (trade_id,)
            ).fetchone()
        return dict(row) if row else None

    def list(
        self, market_type: str | None = None, symbol: str | None = None
    ) -> list[dict[str, Any]]:
        query = "SELECT * FROM trades"
        clauses, params = [], []
        if market_type:
            clauses.append("market_type = ?")
            params.append(market_type)
        if symbol:
            clauses.append("symbol = ?")
            params.append(symbol)
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY entry_time DESC, id DESC"
        with self._tx() as conn:
            rows = conn.execute(query, params).fetchall()
        return [dict(row) for row in rows]
