import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import call, patch

import httpx

from main import lifespan
from services.news_service import NewsServiceError, fetch_news_page, request_timeout_budget
from services.search_collection import collect_articles

HEADERS = {'X-Naver-Client-Id': 'test', 'X-Naver-Client-Secret': 'test'}


class NewsServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_lifespan_shares_client_across_pages_and_stops_poller_before_closing(self):
        starts = []
        stopped = []

        def handle(request):
            self.assertEqual(request.url.host, 'openapi.naver.com')
            start = int(request.url.params['start'])
            starts.append(start)
            item = {'title': '기사', 'link': f'https://example.com/{start}',
                    'pubDate': 'Fri, 18 Dec 2026 09:00:00 +0900'}
            return httpx.Response(200, json={'items': [item], 'total': 2})

        async def poll(client):
            try:
                await asyncio.Event().wait()
            finally:
                stopped.append((client, client.is_closed))

        app = SimpleNamespace(state=SimpleNamespace(sessions={}))
        shared = httpx.AsyncClient(transport=httpx.MockTransport(handle))
        with patch('services.news_service.httpx.AsyncClient', return_value=shared) as factory, \
                patch('main.poll_naver_news_task', poll):
            async with lifespan(app):
                await asyncio.sleep(0)
                self.assertIs(app.state.naver_client, shared)
                await fetch_news_page('기사', HEADERS, client=app.state.naver_client)
                result = await collect_articles('기사', HEADERS, '2026-12-18', '2026-12-18',
                                                page_size=1, client=app.state.naver_client)
                self.assertEqual(len(result.items), 2)
                self.assertFalse(shared.is_closed)
                factory.assert_called_once()
        self.assertEqual(starts, [1, 1, 2])
        self.assertEqual(stopped, [(shared, False)])
        self.assertTrue(shared.is_closed)
        self.assertFalse(hasattr(app.state, 'naver_client'))

    async def test_retry_budget_and_upstream_status_rules(self):
        statuses = iter([429, 503, 200, 401])

        def handle(request):
            return httpx.Response(next(statuses), json={'items': []})

        self.enterContext(patch('services.news_service.HTTP_RETRY_COUNT', 3))
        self.enterContext(patch('services.news_service.HTTP_TIMEOUT_SECONDS', 10))
        sleep = self.enterContext(patch('services.news_service.asyncio.sleep'))
        self.assertAlmostEqual(request_timeout_budget(), 31.2)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            page = await fetch_news_page('기사', HEADERS, client=client)
            self.assertEqual(page.raw_count, 0)
            self.assertEqual(sleep.await_args_list, [call(0.4), call(0.8)])
            with self.assertRaises(NewsServiceError):
                await fetch_news_page('기사', HEADERS, client=client)
            self.assertEqual(sleep.await_count, 2)

    async def test_missing_credentials_fail_explicitly(self):
        with self.assertRaises(NewsServiceError):
            await fetch_news_page('기사', {})

    async def test_transport_failure_is_not_empty_results(self):
        def handler(request):
            raise httpx.ConnectError('mock failure', request=request)
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch('services.news_service.httpx.AsyncClient', return_value=client), patch('services.news_service.HTTP_RETRY_COUNT', 1):
            with self.assertRaises(NewsServiceError):
                await fetch_news_page('기사', HEADERS)

    async def test_malformed_responses_are_service_errors_instead_of_empty_pages(self):
        valid = {'title': '기사', 'link': 'https://example.com/news', 'description': '요약'}
        cases = [
            None, {'items': {}}, {'items': [None]}, {'items': [valid], 'total': -1},
            {'items': [valid, {**valid, 'title': None}]},
            {'items': [{**valid, 'link': 123}]},
            {'items': [{**valid, 'description': []}]},
            {'items': [{**valid, 'pubDate': {}}]},
            {'items': [{**valid, 'link': 'https://[bad-url'}]},
        ]
        for data in cases:
            with self.subTest(data=data):
                transport = httpx.MockTransport(lambda request: httpx.Response(200, json=data))
                client = httpx.AsyncClient(transport=transport)
                with patch('services.news_service.httpx.AsyncClient', return_value=client):
                    with self.assertRaises(NewsServiceError):
                        await fetch_news_page('기사', HEADERS)

    async def test_non_http_article_urls_are_not_rendered(self):
        def handler(request):
            return httpx.Response(200, json={'total': 1, 'items': [
                {'title': '기사', 'description': '', 'link': 'javascript:alert(1)'}]})
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch('services.news_service.httpx.AsyncClient', return_value=client):
            page = await fetch_news_page('기사', HEADERS)
        self.assertEqual(page.raw_count, 1)
        self.assertEqual(page.items, [])
