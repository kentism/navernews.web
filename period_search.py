import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from email.utils import parsedate_to_datetime

from scraper import KST, Failure, NewsItem, fetch_news, policy, published


def date_range(since, until):
    try:
        first = date.fromisoformat(since)
        last = date.fromisoformat(until) if until else datetime.now(KST).date()
        if first > last:
            raise ValueError
        return (datetime.combine(first, datetime.min.time(), KST),
                datetime.combine(last + timedelta(days=1), datetime.min.time(), KST))
    except (ValueError, OverflowError):
        raise Failure("invalid_request") from None


@dataclass
class Collection:
    items: list[NewsItem]
    checked_count: int = 0
    invalid_date_count: int = 0
    duplicate_count: int = 0
    complete: bool = False


async def collect_articles(keyword, since, until):
    first, end = date_range(since, until)
    mode = policy(time.time())
    size = 100 if mode == "legacy" else 20
    start = 1
    result = Collection([])
    # Relevance order can put recent matches after older articles.
    for _ in range(10):
        if policy(time.time()) != mode:
            break
        page = await fetch_news(keyword, start=start, display=size)
        result.checked_count += page.raw_count
        for item in page.items:
            try:
                stamp = parsedate_to_datetime(item.pubDate)
                if stamp.tzinfo is None:
                    raise ValueError
            except (ValueError, TypeError, OverflowError, IndexError):
                result.invalid_date_count += 1
                continue
            if first <= stamp < end:
                result.items.append(item)
        if not page.has_more:
            result.complete = page.source_exhausted
            break
        start = page.next_start

    seen = set()
    unique = []
    for item in sorted(result.items, key=lambda item: published(item.pubDate), reverse=True):
        if seen.isdisjoint(item.aliases):
            unique.append(item)
        else:
            result.duplicate_count += 1
        seen.update(item.aliases)
    result.items = unique
    return result
