"""Weekly Commitments of Traders (COT) data from the CFTC public API.

Two free Socrata datasets are used:

* Disaggregated futures (``72hh-3qpy``): "managed money" for metals.
* Traders in Financial Futures (``gpe5-46if``): "leveraged funds" and
  "asset managers" for equity indices and the dollar index.

Reports are weekly (positions as of Tuesday, published Friday), so results
are cached in memory and on disk for twelve hours.
"""

import json
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pandas as pd

from vectramark.core.exceptions import ResearchError

logger = logging.getLogger(__name__)

BASE_URL = "https://publicreporting.cftc.gov/resource/{dataset}.json"
CACHE_TTL_SECONDS = 12 * 3600
MAX_BYTES = 5_000_000


@dataclass(frozen=True)
class CotContract:
    group: str  # news group / underlying, e.g. "GOLD"
    name: str
    dataset: str
    code: str
    trader_label: str
    long_field: str
    short_field: str
    second_label: str | None = None
    second_long: str | None = None
    second_short: str | None = None


_DISAGG = "72hh-3qpy"
_TFF = "gpe5-46if"

CONTRACTS: dict[str, CotContract] = {
    c.group: c
    for c in (
        CotContract(
            "GOLD",
            "Gold (COMEX)",
            _DISAGG,
            "088691",
            "Managed money",
            "m_money_positions_long_all",
            "m_money_positions_short_all",
        ),
        CotContract(
            "SILVER",
            "Silver (COMEX)",
            _DISAGG,
            "084691",
            "Managed money",
            "m_money_positions_long_all",
            "m_money_positions_short_all",
        ),
        CotContract(
            "NASDAQ",
            "Nasdaq-100 E-mini",
            _TFF,
            "209742",
            "Leveraged funds",
            "lev_money_positions_long",
            "lev_money_positions_short",
            "Asset managers",
            "asset_mgr_positions_long",
            "asset_mgr_positions_short",
        ),
        CotContract(
            "SP500",
            "S&P 500 E-mini",
            _TFF,
            "13874A",
            "Leveraged funds",
            "lev_money_positions_long",
            "lev_money_positions_short",
            "Asset managers",
            "asset_mgr_positions_long",
            "asset_mgr_positions_short",
        ),
        CotContract(
            "DJIA",
            "Dow ($5)",
            _TFF,
            "124603",
            "Leveraged funds",
            "lev_money_positions_long",
            "lev_money_positions_short",
            "Asset managers",
            "asset_mgr_positions_long",
            "asset_mgr_positions_short",
        ),
        CotContract(
            "DXY",
            "US Dollar Index",
            _TFF,
            "098662",
            "Leveraged funds",
            "lev_money_positions_long",
            "lev_money_positions_short",
            "Asset managers",
            "asset_mgr_positions_long",
            "asset_mgr_positions_short",
        ),
    )
}

Fetcher = Callable[[str], bytes]


def _fetch(url: str) -> bytes:
    request = Request(url, headers={"User-Agent": "VectraMark/0.1"})
    with urlopen(request, timeout=30) as response:
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise ResearchError("COT response is too large.")
    return body


def build_url(contract: CotContract, weeks: int) -> str:
    fields = [
        "report_date_as_yyyy_mm_dd",
        "open_interest_all",
        contract.long_field,
        contract.short_field,
    ]
    if contract.second_long and contract.second_short:
        fields += [contract.second_long, contract.second_short]
    params = {
        "$select": ",".join(fields),
        "$where": f"cftc_contract_market_code='{contract.code}'",
        "$order": "report_date_as_yyyy_mm_dd DESC",
        "$limit": str(weeks),
    }
    return f"{BASE_URL.format(dataset=contract.dataset)}?{urlencode(params)}"


def parse_rows(payload: bytes, contract: CotContract) -> pd.DataFrame:
    try:
        rows = json.loads(payload)
    except ValueError as exc:
        raise ResearchError("COT data was not valid JSON.") from exc
    if not isinstance(rows, list) or not rows:
        raise ResearchError("No COT data was returned.")

    frame = pd.DataFrame(rows)
    rename = {
        "report_date_as_yyyy_mm_dd": "date",
        "open_interest_all": "open_interest",
        contract.long_field: "long",
        contract.short_field: "short",
    }
    if contract.second_long and contract.second_short:
        rename[contract.second_long] = "long_2"
        rename[contract.second_short] = "short_2"
    missing = set(rename) - set(frame.columns)
    if missing:
        raise ResearchError("COT data is missing expected fields.")
    frame = frame[list(rename)].rename(columns=rename)
    frame["date"] = pd.to_datetime(frame["date"], utc=True, errors="coerce")
    for column in frame.columns.drop("date"):
        frame[column] = pd.to_numeric(frame[column], errors="coerce")
    frame = frame.dropna(subset=["date", "long", "short"])
    return frame.drop_duplicates("date").sort_values("date").reset_index(drop=True)


class CftcCotClient:
    def __init__(
        self,
        cache_dir: Path | str | None = None,
        fetcher: Fetcher | None = None,
        clock: Callable[[], float] = time.time,
        weeks: int = 160,
    ) -> None:
        self._cache_dir = Path(cache_dir) / "cot" if cache_dir else None
        self._fetch = fetcher or _fetch
        self._clock = clock
        self._weeks = weeks
        self._memory: dict[str, tuple[float, bytes]] = {}
        self._lock = threading.Lock()

    def history(self, group: str) -> tuple[CotContract, pd.DataFrame]:
        contract = CONTRACTS.get(group)
        if contract is None:
            raise KeyError(group)
        payload = self._payload(contract)
        return contract, parse_rows(payload, contract)

    def _payload(self, contract: CotContract) -> bytes:
        with self._lock:
            now = self._clock()
            cached = self._memory.get(contract.code)
            disk = (
                self._cache_dir / f"{contract.code}.json" if self._cache_dir else None
            )
            if cached is None and disk is not None and disk.exists():
                cached = (disk.stat().st_mtime, disk.read_bytes())
            if cached and now - cached[0] < CACHE_TTL_SECONDS:
                return cached[1]
            try:
                payload = self._fetch(build_url(contract, self._weeks))
                parse_rows(payload, contract)  # validate before caching
            except Exception as exc:
                if cached:
                    logger.warning("COT refresh failed; serving cached copy")
                    return cached[1]
                raise ResearchError("COT data is temporarily unavailable.") from exc
            self._memory[contract.code] = (now, payload)
            if disk is not None:
                disk.parent.mkdir(parents=True, exist_ok=True)
                disk.write_bytes(payload)
            return payload
