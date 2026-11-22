"""Weekly economic calendar from the free Forex Factory JSON export.

The export only covers the current week and the publisher asks clients not
to poll it often, so results are cached in memory and on disk for an hour.
"""

import json
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

from vectramark.core.exceptions import ResearchError

logger = logging.getLogger(__name__)

CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
CACHE_TTL_SECONDS = 3600
MAX_BYTES = 2_000_000
IMPACT_LEVELS = ("High", "Medium", "Low", "Holiday")


@dataclass(frozen=True)
class EconomicEvent:
    title: str
    currency: str
    impact: str
    time: datetime
    forecast: str | None
    previous: str | None


Fetcher = Callable[[], bytes]


def _fetch() -> bytes:
    request = Request(CALENDAR_URL, headers={"User-Agent": "VectraMark/0.1"})
    with urlopen(request, timeout=15) as response:
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ResearchError("Economic calendar response is too large.")
    return body


def parse_events(payload: bytes) -> list[EconomicEvent]:
    """Parse the export into events with UTC timestamps."""
    try:
        rows = json.loads(payload)
    except ValueError as exc:
        raise ResearchError("Economic calendar returned invalid JSON.") from exc
    if not isinstance(rows, list):
        raise ResearchError("Economic calendar returned an unexpected format.")

    events: list[EconomicEvent] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        try:
            when = datetime.fromisoformat(str(row["date"])).astimezone(UTC)
        except (KeyError, ValueError):
            continue
        impact = str(row.get("impact") or "")
        events.append(
            EconomicEvent(
                title=str(row.get("title") or "").strip()[:200],
                currency=str(row.get("country") or "").strip().upper()[:8],
                impact=impact if impact in IMPACT_LEVELS else "Low",
                time=when,
                forecast=(str(row.get("forecast")).strip() or None)
                if row.get("forecast") is not None
                else None,
                previous=(str(row.get("previous")).strip() or None)
                if row.get("previous") is not None
                else None,
            )
        )
    return sorted(events, key=lambda event: event.time)


class ForexFactoryCalendar:
    """Cached access to this week's economic events."""

    def __init__(
        self,
        cache_dir: Path | str | None = None,
        fetcher: Fetcher | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._cache_file = (
            Path(cache_dir) / "calendar" / "ff_thisweek.json" if cache_dir else None
        )
        self._fetch = fetcher or _fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._payload: bytes | None = None
        self._fetched_at: float = 0.0

    def events(self) -> tuple[list[EconomicEvent], datetime]:
        """Return events and when they were fetched."""
        with self._lock:
            now = self._clock()
            if self._payload is None and self._cache_file and self._cache_file.exists():
                self._payload = self._cache_file.read_bytes()
                self._fetched_at = self._cache_file.stat().st_mtime

            if self._payload is None or now - self._fetched_at > CACHE_TTL_SECONDS:
                try:
                    payload = self._fetch()
                    parse_events(payload)  # validate before replacing the cache
                    self._payload, self._fetched_at = payload, now
                    if self._cache_file:
                        self._cache_file.parent.mkdir(parents=True, exist_ok=True)
                        self._cache_file.write_bytes(payload)
                except (URLError, TimeoutError, OSError, ResearchError) as exc:
                    if self._payload is None:
                        raise ResearchError(
                            "Economic calendar is temporarily unavailable."
                        ) from exc
                    logger.warning("Calendar refresh failed; serving cached copy")

            return parse_events(self._payload), datetime.fromtimestamp(
                self._fetched_at, UTC
            )
