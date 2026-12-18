import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime

from app_config import MAX_NOTIFICATION_HISTORY, NOTIFICATION_HISTORY_TTL_SECONDS, POLLING_INTERVAL, WATCHER_STALE_SECONDS
from app_logging import get_logger
from services.news_service import NewsServiceError, fetch_news, get_naver_api_headers, request_timeout_budget
from utils.article_urls import normalize_article_url

logger = get_logger("monitoring")
MAX_PARALLEL_WATCHES = 3


@dataclass
class MonitoringState:
    last_urls: dict[str, set[str]] = field(default_factory=dict)
    watch_registry: dict[str, set[str]] = field(default_factory=dict)
    sse_connections: dict[str, set[asyncio.Queue]] = field(default_factory=dict)
    last_seen_clients: dict[str, float] = field(default_factory=dict)
    notification_history: list[tuple[float, str, str]] = field(default_factory=list)
    poll_running: bool = False
    poll_in_progress: bool = False
    last_success_at: datetime | None = None

    def remove_watcher(self, keyword: str, client_id: str) -> bool:
        watchers = self.watch_registry.get(keyword)
        if not watchers or client_id not in watchers:
            return False
        watchers.remove(client_id)
        if not watchers:
            del self.watch_registry[keyword]
            self.last_urls.pop(keyword, None)
            self.notification_history[:] = [row for row in self.notification_history if row[1] != keyword]
        return True


state = MonitoringState()


def monitoring_status() -> dict:
    """Return process-local health without search terms or client identifiers."""
    return {
        "poll_running": state.poll_running,
        "poll_in_progress": state.poll_in_progress,
        "last_success_at": state.last_success_at.isoformat() if state.last_success_at else None,
    }


def _expire_offline_watchers(now: float):
    for keyword, watchers in list(state.watch_registry.items()):
        for client_id in watchers.difference(state.sse_connections):
            last_seen = state.last_seen_clients.get(client_id)
            if last_seen is None or now - last_seen >= WATCHER_STALE_SECONDS:
                state.remove_watcher(keyword, client_id)
    for client_id, last_seen in list(state.last_seen_clients.items()):
        if client_id not in state.sse_connections and now - last_seen >= WATCHER_STALE_SECONDS:
            del state.last_seen_clients[client_id]


async def _poll_keyword(keyword: str, watchers: set[str], client):
    async with asyncio.timeout(request_timeout_budget()):
        items = await fetch_news(keyword, await get_naver_api_headers(), client=client)
    urls = {normalize_article_url(item.originallink or item.link) for item in items}
    state.last_success_at = datetime.now(UTC)
    # A watch may have ended and been registered again during the upstream request.
    if state.watch_registry.get(keyword) is not watchers:
        return
    previous = state.last_urls.get(keyword)
    state.last_urls[keyword] = urls
    # None means uninitialized. An empty set is a successful search with zero matches.
    if previous is None or not urls.difference(previous):
        return
    message = f"[{keyword}] 관련 새 기사가 감지되었습니다."
    state.notification_history.append((asyncio.get_running_loop().time(), keyword, message))
    del state.notification_history[:max(0, len(state.notification_history) - MAX_NOTIFICATION_HISTORY)]
    for client_id in watchers:
        for queue in state.sse_connections.get(client_id, ()):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(message)


async def _poll_worker(pending, client):
    for keyword in pending:
        watchers = state.watch_registry.get(keyword)
        if not watchers or watchers.isdisjoint(state.sse_connections):
            continue
        try:
            await _poll_keyword(keyword, watchers, client)
        except (NewsServiceError, TimeoutError):
            logger.warning("Watched search temporarily unavailable")
        except Exception as exc:
            # Keep unrelated watches alive without logging credentials or raw articles.
            logger.error("Watched search failed", extra={"error_type": type(exc).__name__})


async def _poll_once(client=None):
    now = asyncio.get_running_loop().time()
    state.notification_history[:] = [item for item in state.notification_history
                                     if now - item[0] < NOTIFICATION_HISTORY_TTL_SECONDS]
    _expire_offline_watchers(now)
    keywords = [key for key, watchers in state.watch_registry.items()
                if not watchers.isdisjoint(state.sse_connections)]
    if not keywords:
        return
    # One shared iterator on this event loop keeps the number of waiting tasks bounded.
    pending = iter(keywords)
    state.poll_in_progress = True
    try:
        async with asyncio.TaskGroup() as group:
            for _ in range(min(MAX_PARALLEL_WATCHES, len(keywords))):
                group.create_task(_poll_worker(pending, client))
    finally:
        state.poll_in_progress = False


async def poll_naver_news_task(client=None):
    """Poll watched searches; one failed keyword does not stop the others."""
    state.poll_running = True
    state.last_success_at = None
    try:
        while True:
            await _poll_once(client)
            await asyncio.sleep(POLLING_INTERVAL)
    finally:
        state.poll_running = False
