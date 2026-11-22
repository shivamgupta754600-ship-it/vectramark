"""SQLite persistence for price alerts."""

import sqlite3
import threading
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('above', 'below')),
    price REAL NOT NULL,
    reference_price REAL NOT NULL,
    created_day_high REAL,
    created_day_low REAL,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'triggered')),
    created_at TEXT NOT NULL,
    triggered_at TEXT,
    triggered_price REAL
);
CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts (status);
"""


class AlertStore:
    def __init__(self, path: Path | str) -> None:
        path = str(path)
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._conn:
            self._conn.executescript(SCHEMA)

    def add(self, values: dict[str, Any]) -> dict[str, Any]:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "INSERT INTO alerts (symbol, direction, price, reference_price, "
                "created_day_high, created_day_low, note, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    values["symbol"],
                    values["direction"],
                    values["price"],
                    values["reference_price"],
                    values.get("created_day_high"),
                    values.get("created_day_low"),
                    values.get("note"),
                    values["created_at"],
                ),
            )
            row = self._conn.execute(
                "SELECT * FROM alerts WHERE id = ?", (cursor.lastrowid,)
            ).fetchone()
        return dict(row)

    def list(self, status: str | None = None) -> list[dict[str, Any]]:
        query = "SELECT * FROM alerts"
        params: tuple = ()
        if status:
            query += " WHERE status = ?"
            params = (status,)
        query += " ORDER BY COALESCE(triggered_at, created_at) DESC, id DESC"
        with self._lock:
            rows = self._conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]

    def mark_triggered(self, alert_id: int, when: str, price: float) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE alerts SET status = 'triggered', triggered_at = ?, "
                "triggered_price = ? WHERE id = ? AND status = 'active'",
                (when, price, alert_id),
            )

    def delete(self, alert_id: int) -> bool:
        with self._lock, self._conn:
            cursor = self._conn.execute("DELETE FROM alerts WHERE id = ?", (alert_id,))
        return cursor.rowcount > 0
