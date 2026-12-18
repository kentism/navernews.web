import asyncio
import unittest
from unittest.mock import AsyncMock, Mock, patch

from routers.notifications import SyncWatchRequest, sse_notifications, sync_watch
from routers.search import search_results
from services.monitoring import MonitoringState, _poll_once, monitoring_status, poll_naver_news_task
from services.news_service import NewsItem, NewsPage, NewsServiceError


def article(slug, original=""):
    return NewsItem(title="같은 제목", link=f"https://example.com/{slug}", originallink=original, description="")


class MonitoringTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.state = MonitoringState()
        for module in ('services.monitoring', 'routers.notifications'):
            self.enterContext(patch(f'{module}.state', self.state))
        self.enterContext(patch('services.monitoring.get_naver_api_headers', return_value={}))
        self.fetch = self.enterContext(patch('services.monitoring.fetch_news'))

    def watch(self, keyword="정상"):
        queue = asyncio.Queue()
        self.state.sse_connections.setdefault('client', set()).add(queue)
        self.state.watch_registry[keyword] = {'client'}
        return queue

    async def test_first_success_sets_baseline_then_empty_to_one_sends_once(self):
        queue = self.watch()
        self.fetch.side_effect = [NewsServiceError("실패"), [article(1)], [], [article(2)], [article(2)]]
        await _poll_once()
        self.assertIsNone(monitoring_status()['last_success_at'])
        self.assertNotIn('정상', self.state.last_urls)
        await _poll_once()
        await _poll_once()
        self.assertEqual(self.state.last_urls['정상'], set())
        self.assertTrue(queue.empty())
        await _poll_once()
        await _poll_once()
        self.assertEqual(queue.qsize(), 1)

    async def test_reordering_and_tracking_changes_do_not_hide_new_urls_below_first(self):
        queue = self.watch()
        first = article(1, "https://press.test/a?utm_source=test")
        same = article(3, "https://press.test/a")
        self.fetch.side_effect = [[first, article(2)], [article(2), same], [article(2), same, article(4)]]
        await _poll_once()
        await _poll_once()
        self.assertTrue(queue.empty())
        await _poll_once()
        self.assertEqual(queue.qsize(), 1)

    async def test_manual_search_does_not_suppress_a_watch_notification(self):
        queue = self.watch()
        new = article(2)
        self.fetch.side_effect = [[article(1)], [new]]
        await _poll_once()
        with patch('routers.search.require_auth', return_value=None), \
                patch('routers.search.fetch_news_page', return_value=NewsPage([new], 1, 1, 1, 20)):
            await search_results(Mock(), keyword="정상", start=1, headers={})
        await _poll_once()
        self.assertEqual(queue.qsize(), 1)

    async def test_failed_keyword_does_not_block_another_keyword_notification(self):
        queue = self.watch('실패')
        self.state.watch_registry.update({'형식 오류': {'client'}, '정상': {'client'}})
        self.fetch.side_effect = [[article(1)], [], [], NewsServiceError('mock'), TypeError('mock'), [article(2)]]
        await _poll_once()
        await _poll_once()
        self.assertEqual(self.state.last_urls['실패'], {article(1).link})
        self.assertIn('[정상]', queue.get_nowait())

    async def test_poll_status_while_fetching_sleeping_and_after_cancellation(self):
        self.watch()
        statuses = []

        async def fetch(*args, **kwargs):
            statuses.append(monitoring_status())
            return []

        async def stop(*args):
            statuses.append(monitoring_status())
            raise asyncio.CancelledError

        self.fetch.side_effect = fetch
        with patch('services.monitoring.asyncio.sleep', stop), self.assertRaises(asyncio.CancelledError):
            await poll_naver_news_task()
        self.assertEqual(statuses[0], {'poll_running': True, 'poll_in_progress': True, 'last_success_at': None})
        self.assertTrue(statuses[1]['poll_running'])
        self.assertFalse(statuses[1]['poll_in_progress'])
        self.assertTrue(statuses[1]['last_success_at'].endswith('+00:00'))
        self.assertFalse(monitoring_status()['poll_running'])

    async def test_only_three_requests_can_run_and_all_use_the_shared_client(self):
        self.watch("0")
        self.state.watch_registry.update({str(i): {'client'} for i in range(1, 9)})
        entered = asyncio.Event()
        release = asyncio.Event()
        active = peak = 0
        clients = []

        async def fetch(keyword, headers, *, client):
            nonlocal active, peak
            clients.append(client)
            active += 1
            peak = max(peak, active)
            if active == 3:
                entered.set()
            await release.wait()
            active -= 1
            return []

        self.fetch.side_effect = fetch
        shared = object()
        task = asyncio.create_task(_poll_once(shared))
        try:
            await asyncio.wait_for(entered.wait(), timeout=1)
            self.assertEqual(self.fetch.await_count, 3)
        finally:
            release.set()
            await asyncio.wait_for(task, timeout=1)
        self.assertEqual(peak, 3)
        self.assertEqual(clients, [shared] * 9)
        self.assertEqual(set(self.state.last_urls), set(self.state.watch_registry))

    async def test_timeout_preserves_old_results_and_other_keywords_progress(self):
        queue = self.watch("지연")
        self.state.watch_registry.update({str(i): {'client'} for i in range(5)})
        self.state.last_urls.update({"지연": {article(1).link}, "4": set()})
        cancelled = asyncio.Event()

        async def fetch(keyword, headers, *, client):
            if keyword == "지연":
                try:
                    await asyncio.Event().wait()
                finally:
                    cancelled.set()
            return [article(2)]

        self.fetch.side_effect = fetch
        with patch('services.monitoring.request_timeout_budget', return_value=0.03):
            await asyncio.wait_for(_poll_once(), timeout=1)
        self.assertTrue(cancelled.is_set())
        self.assertEqual(self.state.last_urls["지연"], {article(1).link})
        self.assertIn("[4]", queue.get_nowait())
        self.assertEqual(self.fetch.await_count, 6)
        self.assertFalse(monitoring_status()['poll_in_progress'])

    async def test_cancel_stops_all_active_requests_before_shutdown(self):
        self.watch()
        self.state.watch_registry.update({str(i): {'client'} for i in range(6)})
        entered = asyncio.Event()
        stopped = []

        async def fetch(keyword, headers, *, client):
            if self.fetch.await_count == 3:
                entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.append(keyword)

        self.fetch.side_effect = fetch
        task = asyncio.create_task(poll_naver_news_task())
        try:
            await asyncio.wait_for(entered.wait(), timeout=1)
        finally:
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(len(stopped), 3)
        self.assertFalse(monitoring_status()['poll_in_progress'])
        self.assertFalse(monitoring_status()['poll_running'])

    async def test_two_tabs_receive_updates_and_closing_one_preserves_the_other(self):
        request = Mock(is_disconnected=AsyncMock(return_value=False))
        self.enterContext(patch('routers.notifications.require_auth', return_value=None))
        self.enterContext(patch('routers.notifications.session_valid', return_value=True))
        first = (await sse_notifications(request, 'client')).body_iterator
        second = (await sse_notifications(request, 'client')).body_iterator
        self.addAsyncCleanup(first.aclose)
        self.addAsyncCleanup(second.aclose)
        await anext(first)
        await anext(second)
        sync = SyncWatchRequest(client_id='client', keywords=['정상'])
        await sync_watch(request, sync)
        self.fetch.side_effect = [[], [article(1)], [article(2)]]
        await _poll_once()
        await sync_watch(request, sync)
        await _poll_once()
        self.assertEqual(len(self.state.sse_connections['client']), 2)
        self.assertIn('[정상]', await asyncio.wait_for(anext(first), timeout=1))
        self.assertIn('[정상]', await asyncio.wait_for(anext(second), timeout=1))
        await second.aclose()
        self.assertEqual(len(self.state.sse_connections['client']), 1)
        await _poll_once()
        self.assertIn('[정상]', await asyncio.wait_for(anext(first), timeout=1))
        await first.aclose()
        self.assertEqual(self.state.sse_connections, {})
        await sync_watch(request, SyncWatchRequest(client_id='client', keywords=[]))
        self.assertEqual(self.state.last_urls, {})
        self.assertEqual(self.state.notification_history, [])

    async def test_unwatch_while_fetching_discards_late_response(self):
        queue = self.watch()
        self.state.last_urls['정상'] = set()

        async def remove(*args, **kwargs):
            self.state.remove_watcher('정상', 'client')
            self.state.watch_registry['정상'] = {'client'}
            return [article(1)]

        self.fetch.side_effect = remove
        await _poll_once()
        self.assertTrue(queue.empty())
        self.assertEqual(self.state.last_urls, {})

    async def test_offline_stale_watch_does_not_make_api_calls(self):
        self.state.watch_registry['오프라인'] = {'client'}
        with patch('services.monitoring.WATCHER_STALE_SECONDS', 10**12):
            await _poll_once()
        self.fetch.assert_not_awaited()
        self.assertEqual(self.state.watch_registry, {})

    async def test_recent_offline_watch_waits_for_reconnection(self):
        self.state.watch_registry['재연결'] = {'client'}
        self.state.last_seen_clients['client'] = asyncio.get_running_loop().time()
        await _poll_once()
        self.fetch.assert_not_awaited()
        self.assertEqual(self.state.watch_registry, {'재연결': {'client'}})

    async def test_expired_offline_watch_is_removed(self):
        self.state.watch_registry['만료'] = {'client'}
        self.state.last_urls['만료'] = {article(1).link}
        self.state.last_seen_clients['client'] = asyncio.get_running_loop().time() - 121
        with patch('services.monitoring.WATCHER_STALE_SECONDS', 120):
            await _poll_once()
        self.fetch.assert_not_awaited()
        self.assertEqual(self.state.watch_registry, {})
        self.assertEqual(self.state.last_seen_clients, {})
        self.assertEqual(self.state.last_urls, {})
