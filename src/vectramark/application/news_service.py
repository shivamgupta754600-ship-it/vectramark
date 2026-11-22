"""Application service for market-specific news retrieval."""

from datetime import UTC, datetime, timedelta
from functools import lru_cache

from vectramark.core.exceptions import ResearchError
from vectramark.data.market_config import get_market
from vectramark.infrastructure.news.rss_news_provider import (
    NewsArticle,
    RSSNewsProvider,
)

# Keyed by news group: spot and futures on the same underlying share coverage.
# Queries target price drivers rather than quote pages. "when:3d" asks the
# feed for recent coverage so freshness filtering has enough material.
MARKET_NEWS_TERMS: dict[str, str] = {
    "GOLD": (
        '("gold prices" OR "spot gold" OR "gold futures" OR bullion) '
        "(Fed OR inflation OR dollar OR yields OR rates) when:3d"
    ),
    "SILVER": (
        '("silver prices" OR "spot silver" OR "silver futures") '
        '(Fed OR dollar OR inflation OR "industrial demand" OR gold) when:3d'
    ),
    "NASDAQ": (
        '("Nasdaq 100" OR "Nasdaq-100" OR "Nasdaq futures" OR "tech stocks") '
        "(Fed OR earnings OR yields OR stocks) when:3d"
    ),
    "SP500": (
        '("S&P 500 futures" OR "stock futures" OR "S&P 500") '
        "(Fed OR earnings OR inflation OR yields) when:3d"
    ),
    "DXY": (
        '("dollar index" OR DXY OR "US dollar") '
        "(Fed OR inflation OR yields OR rates) when:3d"
    ),
    "US10Y": (
        '("Treasury yields" OR "10-year yield" OR "bond yields") '
        "(Fed OR inflation OR auction OR rates) when:3d"
    ),
    "DJIA": (
        '("Dow futures" OR "Dow Jones" OR "stock futures") '
        "(Fed OR earnings OR economy OR yields) when:3d"
    ),
}

# Evergreen quote and chart landing pages are not news events.
NON_NEWS_TITLE_MARKERS: tuple[str, ...] = (
    "price today",
    "live spot price",
    "spot chart",
    "charts, data & news",
    "futures overview",
    "price per ounce",
)


def is_quote_page(title: str) -> bool:
    """Return whether a headline looks like a quote page, not a news story."""
    lowered = title.casefold()
    return any(marker in lowered for marker in NON_NEWS_TITLE_MARKERS)


class NewsService:
    """Retrieve, normalize, deduplicate, and filter market news."""

    def __init__(self, provider: RSSNewsProvider | None = None) -> None:
        self.provider = provider or RSSNewsProvider()

    def get_market_news(
        self,
        symbol: str,
        limit: int = 10,
        freshness_hours: int = 72,
    ) -> list[NewsArticle]:
        """Return recent articles and articles with unknown publication dates."""

        normalized_symbol = symbol.strip().upper()

        try:
            market = get_market(normalized_symbol)
        except (ValueError, KeyError) as exc:
            raise ValueError("Unsupported market symbol.") from exc

        if not 1 <= limit <= 30:
            raise ValueError("Limit must be between 1 and 30.")
        if not 1 <= freshness_hours <= 720:
            raise ValueError("Freshness must be between 1 and 720 hours.")

        query = MARKET_NEWS_TERMS.get(market.news_group)
        if query is None:
            raise ValueError("No news search terms are configured for this market.")

        try:
            articles = self.provider.fetch(query=query, limit=limit)
        except ResearchError:
            raise
        except Exception as exc:
            raise ResearchError("News retrieval failed.") from exc

        now = datetime.now(UTC)
        cutoff = now - timedelta(hours=freshness_hours)
        unique: dict[str, NewsArticle] = {}

        for article in articles:
            normalized_url = article.url.strip().rstrip("/")
            if not normalized_url or is_quote_page(article.title):
                continue

            published_at = article.published_at
            if published_at is not None:
                if published_at.tzinfo is None:
                    published_at = published_at.replace(tzinfo=UTC)
                published_at = published_at.astimezone(UTC)

                # Exclude stale articles and implausibly future-dated articles.
                if published_at < cutoff or published_at > now + timedelta(hours=1):
                    continue

            key = normalized_url.casefold()
            if key not in unique:
                unique[key] = NewsArticle(
                    title=article.title.strip()[:500],
                    url=normalized_url[:2000],
                    source=article.source.strip()[:200] if article.source else None,
                    published_at=published_at,
                    summary=article.summary.strip()[:2000] if article.summary else None,
                )

        sorted_articles = sorted(
            unique.values(),
            key=lambda item: (
                item.published_at is not None,
                item.published_at or datetime.min.replace(tzinfo=UTC),
            ),
            reverse=True,
        )
        return sorted_articles[:limit]


@lru_cache(maxsize=1)
def get_news_service() -> NewsService:
    """Return the shared news application service."""

    return NewsService()
