"""Offline template tests with a stub for the backend's escaping highlight filter."""
from pathlib import Path
import unittest

from jinja2 import Environment, FileSystemLoader
from markupsafe import Markup


class FrontendTemplates(unittest.TestCase):
    def setUp(self):
        self.env = Environment(autoescape=True, loader=FileSystemLoader(
            Path(__file__).resolve().parents[1] / "templates"))
        self.env.filters.update(
            highlight=lambda value, keyword: Markup("<mark>{}</mark>").format(value),
            time_ago=str, title_confirmation=lambda item: None)

    def test_results_preserve_mark_and_escape_data(self):
        value = '"><img src=x onerror=alert(1)>'
        item = dict(article_id="a", aliases=["a", "b"], title=value, description=value, source=value,
                    link="javascript:alert(1)", originallink="data:text/html,x")
        html = self.env.get_template("search_results.html").render(items=[item], keyword=value)
        self.assertIn("<mark>&#34;&gt;&lt;img", html)
        self.assertIn('data-article-id="a"', html)
        self.assertIn('data-aliases="a,b"', html)
        self.assertNotIn("<img", html)
        self.assertNotIn('href="javascript:', html)
        self.assertNotIn('href="data:', html)

    def test_empty_results(self):
        html = self.env.get_template("search_results.html").render(items=[], keyword="검색")
        self.assertIn("검색 결과가 없습니다", html)
        self.assertNotIn("news-card", html)

    def test_csrf_and_script_policy(self):
        for name in ("index.html", "login.html"):
            with self.subTest(name=name):
                html = self.env.get_template(name).render(
                    url_for=lambda *args, **kwargs: "/static", default_keywords=["K-콘텐츠"], csrf_token='"><script>')
                self.assertIn("&#34;&gt;&lt;script&gt;", html)
                self.assertIn("Content-Security-Policy", html)
                self.assertNotIn("unsafe-inline", html)
                self.assertIn("img-src 'self' data: blob:", html)
                self.assertNotRegex(html, r"\son\w+\s*=")
                self.assertNotIn("<script>", html)
