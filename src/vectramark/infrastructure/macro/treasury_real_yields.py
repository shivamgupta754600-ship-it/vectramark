"""Daily 10-year TIPS real yield from the US Treasury's free CSV download."""

import csv
import io
import logging
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pandas as pd

from vectramark.core.exceptions import ResearchError

logger = logging.getLogger(__name__)

URL = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{year}/all"
)
CACHE_TTL_SECONDS = 6 * 3600
MAX_BYTES = 2_000_000

Fetcher = Callable[[str], bytes]


def _fetch(url: str) -> bytes:
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 (VectraMark)"})
    with urlopen(request, timeout=30) as response:
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ResearchError("Treasury response is too large.")
    return body


def year_url(year: int) -> str:
    query = urlencode(
        {
            "type": "daily_treasury_real_yield_curve",
            "field_tdr_date_value": str(year),
            "_format": "csv",
        }
    )
    return f"{URL.format(year=year)}?{query}"


def parse_csv(payload: bytes, column: str = "10 YR") -> pd.Series:
    reader = csv.DictReader(io.StringIO(payload.decode("utf-8-sig")))
    if (
        not reader.fieldnames
        or "Date" not in reader.fieldnames
        or column not in reader.fieldnames
    ):
        raise ResearchError("Treasury CSV is missing expected columns.")
    values: dict[pd.Timestamp, float] = {}
    for row in reader:
        try:
            when = pd.Timestamp(datetime.strptime(row["Date"], "%m/%d/%Y"), tz=UTC)
            values[when] = float(row[column])
        except (ValueError, TypeError):
            continue
    return pd.Series(values, dtype=float).sort_index()


class TreasuryRealYields:
    def __init__(
        self,
        cache_dir: Path | str | None = None,
        fetcher: Fetcher | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._cache_dir = Path(cache_dir) / "treasury" if cache_dir else None
        self._fetch = fetcher or _fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._memory: dict[int, tuple[float, bytes]] = {}

    def ten_year(self, years: int = 2) -> pd.Series:
        """10-year real yield for the current and previous ``years - 1`` years."""
        current = datetime.now(UTC).year
        parts = [
            parse_csv(self._year(y)) for y in range(current - years + 1, current + 1)
        ]
        series = pd.concat(parts).sort_index()
        series = series[~series.index.duplicated(keep="last")]
        if series.empty:
            raise ResearchError("No real-yield data was returned.")
        return series

    def _year(self, year: int) -> bytes:
        with self._lock:
            now = self._clock()
            # Past years never change; only the current year needs refreshing.
            ttl = CACHE_TTL_SECONDS if year == datetime.now(UTC).year else float("inf")
            cached = self._memory.get(year)
            disk = self._cache_dir / f"real_{year}.csv" if self._cache_dir else None
            if cached is None and disk is not None and disk.exists():
                cached = (disk.stat().st_mtime, disk.read_bytes())
            if cached and now - cached[0] < ttl:
                return cached[1]
            try:
                payload = self._fetch(year_url(year))
                parse_csv(payload)
            except Exception as exc:
                if cached:
                    logger.warning("Treasury refresh failed; serving cached copy")
                    return cached[1]
                raise ResearchError("Treasury real yields are unavailable.") from exc
            self._memory[year] = (now, payload)
            if disk is not None:
                disk.parent.mkdir(parents=True, exist_ok=True)
                disk.write_bytes(payload)
            return payload
