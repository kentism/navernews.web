import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from bs4 import BeautifulSoup

from main import app
from routers.auth import SESSION_SECONDS
from services.news_service import NewsItem, NewsPage, NewsServiceError
from services.search_collection import CollectionResult
from utils.template_filters import highlight_keyword

TEST_KEY = '테스트 전용 비밀번호'


class AppTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch('routers.auth.APP_ACCESS_KEY', TEST_KEY))
        self.client = TestClient(app)
        self.addCleanup(app.state.sessions.clear)

    def tearDown(self):
        self.client.close()

    def login(self):
        response = self.client.post('/login', data={'password': TEST_KEY}, follow_redirects=False)
        self.assertEqual(response.headers['location'], '/')

    def test_login_uses_shared_ui_and_preserves_password_form(self):
        response = self.client.get('/login')
        self.assertEqual(response.status_code, 200)
        page = BeautifulSoup(response.text, 'html.parser')
        self.assertIn('login-page', page.body.get('class', []))
        self.assertIsNone(page.find('style'))
        self.assertTrue(page.select('svg use[href="/static/icons.svg?v=motion-1#newspaper"]'))
        form = page.select_one('form[action="/login"][method="POST"]')
        password = form.select_one('input[name="password"][type="password"]')
        self.assertEqual(password['autocomplete'], 'current-password')
        self.assertEqual(password['maxlength'], '256')
        self.assertTrue(password.has_attr('required'))
        self.assertEqual(page.select_one('label[for="loginPassword"]').get_text(), '비밀번호')
        self.assertIsNone(page.select_one('[role="alert"]'))
        self.assertIsNotNone(page.select_one('a[href="mailto:knh@kocsc.or.kr"]'))

    def test_login_error_is_accessible_and_does_not_render_query_text(self):
        response = self.client.get('/login', params={'error': '<script>unexpected()</script>'})
        page = BeautifulSoup(response.text, 'html.parser')
        error = page.select_one('#loginError[role="alert"]')
        self.assertEqual(error.get_text(strip=True), '비밀번호를 확인해주세요.')
        password = page.select_one('input[name="password"]')
        self.assertEqual(password['aria-invalid'], 'true')
        self.assertEqual(password['aria-describedby'], 'loginError')
        self.assertNotIn('unexpected()', response.text)

    def test_login_still_rejects_an_incorrect_password(self):
        response = self.client.post('/login', data={'password': TEST_KEY + '-invalid'}, follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/login?error=Invalid+Password')
        self.assertNotIn('access_token', self.client.cookies)

    def test_login_still_accepts_configured_password_and_sets_http_only_cookie(self):
        response = self.client.post('/login', data={'password': TEST_KEY}, follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers['location'], '/')
        self.assertNotEqual(self.client.cookies['access_token'], TEST_KEY)
        self.assertIn(f'Max-Age={SESSION_SECONDS}', response.headers['set-cookie'])
        self.assertIn('HttpOnly', response.headers['set-cookie'])
        self.assertIn('SameSite=lax', response.headers['set-cookie'])

    def test_session_probe_does_not_cache_refresh_or_disclose_session_data(self):
        self.assertEqual(self.client.get('/api/session').status_code, 401)
        self.login()
        token = self.client.cookies['access_token']
        deadline = app.state.sessions[token]
        response = self.client.get('/api/session')
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.content, b'')
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertNotIn('set-cookie', response.headers)
        self.assertEqual(app.state.sessions[token], deadline)
        app.state.sessions[token] = 0
        expired = self.client.get('/api/session')
        self.assertEqual(expired.status_code, 401)
        self.assertEqual(expired.headers['cache-control'], 'no-store')
        self.assertNotIn(token, app.state.sessions)

    def test_expiration_rotation_and_logout_revoke_sessions(self):
        self.login()
        first = self.client.cookies['access_token']
        self.login()
        token = self.client.cookies['access_token']
        self.assertNotEqual(token, first)
        self.assertNotIn(first, app.state.sessions)
        app.state.sessions[token] = 0
        self.assertEqual(self.client.post('/api/sync-watch', json={'client_id': 'test', 'keywords': []}).status_code, 401)
        self.login()
        token = self.client.cookies['access_token']
        self.assertEqual(self.client.post('/logout', headers={'Origin': 'https://other.test'}).status_code, 403)
        self.assertEqual(self.client.post('/logout', follow_redirects=False).headers['location'], '/login')
        self.assertNotIn('access_token', self.client.cookies)
        self.client.cookies.set('access_token', token)
        self.assertEqual(self.client.get('/', follow_redirects=False).headers['location'], '/login')

    def test_missing_key_and_legacy_password_cookie_fail_closed(self):
        with patch('routers.auth.APP_ACCESS_KEY', ''):
            self.assertEqual(self.client.post('/login', data={'password': 'any'}).status_code, 503)
        with patch('routers.auth.APP_ACCESS_KEY', 'mock-access'):
            self.client.cookies.set('access_token', 'mock-access')
            self.assertEqual(self.client.get('/api/stream/notifications?client_id=test').status_code, 401)
        with TestClient(app, base_url='https://testserver') as client:
            response = client.post('/login', data={'password': TEST_KEY}, follow_redirects=False)
            self.assertIn('Secure', response.headers['set-cookie'])

    def test_notification_and_archive_endpoints_require_authentication(self):
        for url in ['/api/stream/notifications?client_id=test', '/api/storage/export', '/api/storage/status']:
            self.assertEqual(self.client.get(url).status_code, 401, url)
        self.assertEqual(self.client.post('/api/search/collect', data={'keyword': '기사', 'since': '2026-10-23'}).status_code, 401)

    def test_retired_endpoints_cannot_fetch_arbitrary_urls_or_modify_learning(self):
        self.login()
        self.assertEqual(self.client.get('/api/article', params={'url': 'http://127.0.0.1/'}).status_code, 404)
        self.assertEqual(self.client.post('/api/clipping-finalizations', json={'content': 'test'}).status_code, 404)
        self.assertEqual(self.client.post('/api/storage/restore', json={'confirm_replace': True}).status_code, 404)

    def test_home_and_clipping_have_no_learning_controls(self):
        self.login()
        home = self.client.get('/').text
        self.assertNotIn('candidatesBtn', home)
        clipping = self.client.get('/clippings-tab').text
        self.assertNotIn('finalizeLearningBtn', clipping)
        self.assertIn('downloadClippingBtn', clipping)

    def test_home_has_saved_search_workspace_and_local_icons(self):
        self.login()
        home = BeautifulSoup(self.client.get('/').text, 'html.parser')
        for control in ['homeKeywordList', 'homeKeywordInput', 'searchSavedKeywordsBtn', 'homeRecentKeywords',
                        'searchTabsMenuBtn', 'searchTabsFilter', 'batchSearchMessage', 'retryFailedSearchesBtn',
                        'activeTabIndicator', 'batchSearchProgressFill']:
            self.assertIsNotNone(home.find(id=control), control)
        self.assertTrue(home.select('svg use[href="/static/icons.svg?v=motion-1#search"]'))
        self.assertFalse(home.select('.storage-notice'))
        scripts = [tag.get('src', '') for tag in home.select('script[src]')]
        batch_index = next(i for i, src in enumerate(scripts) if '/js/search_batch.js' in src)
        home_index = next(i for i, src in enumerate(scripts) if '/js/home_keywords.js' in src)
        self.assertLess(batch_index, home_index)
        motion_index = next(i for i, src in enumerate(scripts) if '/js/ui_motion.js' in src)
        main_index = next(i for i, src in enumerate(scripts) if '/js/main.js' in src)
        self.assertLess(motion_index, main_index)

    def test_local_tools_work_with_ai_disabled_and_consent_controls_are_opt_in(self):
        self.login()
        for enabled in (False, True):
            with patch('routers.pages.ASSISTANT_ENABLED', enabled):
                home = BeautifulSoup(self.client.get('/').text, 'html.parser')
                clipping = BeautifulSoup(self.client.get('/clippings-tab').text, 'html.parser')
                for name in ('planForm', 'planRun', 'searchOverview', 'sessionNotice', 'clippingDraftNotice'):
                    self.assertIsNotNone(home.find(id=name))
                self.assertIsNotNone(clipping.select_one('#clippingReviewBtn'))
                self.assertIsNotNone(clipping.select_one('#clippingCompareBtn'))
                self.assertEqual(bool(home.find(id='planPrompt')), enabled)
                self.assertEqual(bool(clipping.find(id='assistantCompareBtn')), enabled)
                self.assertEqual(bool(home.select('script[src*="assistant_compare.js"]')), enabled)
                self.assertFalse(home.select('[src*="uicdn.toast.com"], [href*="uicdn.toast.com"]'))

    def test_search_toolbar_is_outside_article_grid_without_selection_controls(self):
        self.login()
        item = NewsItem(title='기사', link='https://example.com/new', description='요약')
        with patch('routers.search.fetch_news_page', new=AsyncMock(return_value=NewsPage([item], 1, 1, 1, 20))):
            response = self.client.post('/search-results', data={'keyword': '기사'})
        html = BeautifulSoup(response.text, 'html.parser')
        articles = html.select_one('.news-items')
        self.assertEqual(len(articles.select('.news-card')), 1)
        self.assertFalse(articles.select('.results-toolbar, .search-workbench'))
        self.assertFalse(html.select('.news-select, [data-select-all], [data-clip-selected]'))
        self.assertEqual(len(html.select('.search-period-controls input[type="date"]')), 2)

    def test_search_failure_is_502_not_an_empty_success(self):
        self.login()
        with patch('routers.search.fetch_news_page', new=AsyncMock(side_effect=NewsServiceError('검색 실패'))):
            response = self.client.post('/search-results', data={'keyword': '기사'})
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()['error'], '검색 실패')

    def test_filtered_empty_page_preserves_pagination(self):
        self.login()
        page = NewsPage([], 80, 20, 1, 20)
        with patch('routers.search.fetch_news_page', new=AsyncMock(return_value=page)):
            response = self.client.post('/search-results', data={'keyword': '기사'})
        self.assertIn('data-has-more="true"', response.text)
        self.assertIn('data-next-start="21"', response.text)

    def test_refresh_requests_new_results_instead_of_reusing_cache(self):
        self.login()
        item = NewsItem(title='새 기사', link='https://example.com/new', description='')
        pages = [NewsPage([], 0, 0, 1, 20), NewsPage([item], 1, 1, 1, 20)]
        with patch('routers.search.fetch_news_page', new=AsyncMock(side_effect=pages)) as fetch:
            self.client.post('/search-results', data={'keyword': '기사'})
            response = self.client.post('/search-results', data={'keyword': '기사', 'refresh': 'true'})
        self.assertEqual(fetch.await_count, 2)
        self.assertIn('새 기사', response.text)

    def test_period_collection_reports_truncation_and_renders_controls(self):
        self.login()
        result = CollectionResult([], 1000, 0, 0, False, True)
        with patch('routers.search.collect_articles', new=AsyncMock(return_value=result)):
            response = self.client.post('/api/search/collect', data={'keyword': '기사', 'since': '2026-10-22'})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['limit_reached'])
        self.assertFalse(response.json()['complete'])
        self.assertIn('data-date-since', response.json()['html'])
        self.assertNotIn('data-select-all', response.json()['html'])

    def test_invalid_period_is_a_validation_error(self):
        self.login()
        response = self.client.post('/api/search/collect', data={'keyword': '기사', 'since': '2026-10-24', 'until': '2026-10-23'})
        self.assertEqual(response.status_code, 400)

    def test_startup_does_not_contact_backup_provider(self):
        with patch('httpx.AsyncClient.send', new=AsyncMock(side_effect=AssertionError('Unexpected network'))):
            with TestClient(app) as client:
                status = client.get('/healthz').json()
                self.assertEqual(status['mode'], 'search_clipping')
                self.assertTrue(status['monitoring']['poll_running'])
                self.assertFalse(status['monitoring']['poll_in_progress'])

    def test_external_html_is_escaped_before_highlighting(self):
        result = str(highlight_keyword('<img src=x onerror=alert(1)> 정책', '정책'))
        self.assertNotIn('<img', result)
        self.assertIn('&lt;img', result)
        self.assertIn('<mark>정책</mark>', result)
