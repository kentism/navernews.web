"""Optional local Chromium check. Inline fixtures only, no server, network or user profile."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from jinja2 import Environment, FileSystemLoader
from bs4 import BeautifulSoup


ROOT = Path(__file__).resolve().parents[1]
CHROME = shutil.which("chromium") or shutil.which("google-chrome") or (
    "C:/Program Files/Google/Chrome/Application/chrome.exe")


@unittest.skipUnless(Path(CHROME).is_file(), "Chromium not installed")
class Browser(unittest.TestCase):
    def test_search_flow(self):
        env = Environment(loader=FileSystemLoader(ROOT / "templates"), autoescape=True)
        env.filters.update(highlight=lambda v, k: v, time_ago=str)
        index = env.get_template("index.html").render(
            csrf_token="fixture", url_for=lambda name, path: path)
        body = index.split("<body>")[1].split("<!-- Scripts -->")[0]
        result = env.get_template("search_results.html")
        item = dict(article_id="A", aliases=["A", "B"], title='한글 "</button><img>',
                    source="서울", pubDate="2026-02-01T03:00:00Z", link="https://example.invalid/")
        pages = [
            result.render(keyword="하나", items=[]),
            result.render(keyword="하나", items=[item]),
            result.render(keyword="둘", items=[dict(item, article_id="C", aliases=["B", "C"])]),
        ]
        sources = BeautifulSoup(index, "html.parser")
        scripts = [tag["src"].removeprefix("/static/") for tag in sources.select('script[src^="/static/js/"]')]
        css = [tag["href"].removeprefix("/static/") for tag in sources.select('link[href^="/static/css/"]')]
        style = "\n".join((ROOT / "static" / path).read_text(encoding="utf8") for path in css)
        code = "\n".join((ROOT / "static" / path).read_text(encoding="utf8") for path in scripts)
        html = """<!DOCTYPE html><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
            <meta name="csrf-token" content="fixture"><style>""" + style + "</style><body>" + body
        html += "<script>const pages=" + json.dumps(pages) + ";\n" + """
            localStorage.setItem('navernews_default_keywords','[]');
            window.IntersectionObserver = null;
            window.EventSource = class extends EventTarget {
                constructor(url) { super(); this.url = url; }
                close() { this.closed = true; }
                emit(data) { this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(data)})); }
            };
            window.Notification = class extends EventTarget {
                static permission = 'granted';
                constructor() { super(); window.desktop = this; }
                close() {}
            };
            window.fetch = async (url, options) => {
                if (url !== '/search-results') return Response.json({});
                const index = options.body.get('keyword') === '둘' ? 2 :
                    options.body.get('start') === '1' ? 0 : 1;
                return new Response(pages[index],{headers:{'X-Raw-Count':'1','X-Total':'2',
                    'X-Has-More':index ? '0' : '1','X-Next-Start':index ? '0' : '2'}});
            };
        """ + code + """
        document.addEventListener('DOMContentLoaded', async () => {
            const check = (ok, message) => { if (!ok) throw Error(message); };
            try {
                document.getElementById('keyword').value = '하나';
                await handleSearch();
                const first = [...searches.values()][0];
                check(first.next === 2 && !first.more.hidden, 'filtered page');
                await loadPage(first,'page');
                check(first.cards.length === 1 && !first.cards[0].hidden, 'second page');
                check(getComputedStyle(first.more).display === 'none', 'end button');
                check(!first.list.querySelector('img'), 'unsafe html');
                await toggleKeywordWatch({checked:true,dataset:{keyword:'하나'}});
                document.getElementById('keyword').value = '둘';
                await handleSearch();
                const second = [...searches.values()][1];
                check(second.cards[0].hidden, 'duplicate');
                removeSearchTab(first.panel.id);
                check(!second.cards[0].hidden && keywordWatchSet.has('하나'), 'transfer');
                second.cards[0].readButton.click();
                check(second.cards[0].read, 'read');
                window.isClipped = () => true;
                second.filters.clipped = 'no';
                document.dispatchEvent(new Event('clippings-changed'));
                check(second.cards[0].hidden, 'clipping integration');
                const realRequest = requestResults;
                let resolveOld;
                requestResults = () => new Promise(resolve => { resolveOld = resolve; });
                const pending = loadPage(second, 'auto');
                requestResults = realRequest;
                await refreshSearchTab(second.panel.id);
                resolveOld(safeFragment(pages[0], 'search'));
                await pending;
                check(second.cards.length === 1 && !second.notice.textContent.includes('실패'), 'stale refresh');
                const stream = window.eventSource;
                stream.emit({type:'connected', replay_seconds:120, replay_limit:100});
                stream.emit({type:'ping'});
                check(document.getElementById('streamStatus').textContent.includes('120초'), 'heartbeat');
                const data = {type:'article', article_id:'D', event_id:'event1', keyword:'하나',
                    item:{title:'새 기사',link:'javascript:alert(1)',aliases:['D']}};
                stream.emit(data);
                stream.emit(data);
                await new Promise(resolve => setTimeout(resolve, 50));
                check(document.querySelectorAll('.inbox-card').length === 1, 'duplicate SSE');
                check(!document.querySelector('.inbox-card a[href]'), 'unsafe notification URL');
                window.desktop.dispatchEvent(new Event('click'));
                check(document.getElementById('inbox').classList.contains('active'), 'notification click');
                connectStream();
                check(stream.closed && window.eventSource.url.includes('last_event_id=event1'), 'reconnect cursor');
                await toggleKeywordWatch({checked:false,dataset:{keyword:'하나'}});
                check(!keywordWatchSet.has('하나'), 'explicit stop');
                document.body.textContent = 'browser-flow-ok';
            } catch (error) { document.body.textContent = 'failed: ' + error.message; }
        });
        </script></body>"""
        with tempfile.TemporaryDirectory(dir=ROOT / "tests", prefix="frontend_browser_") as tmp:
            page = Path(tmp) / "fixture.html"
            page.write_text(html, encoding="utf8")
            run = subprocess.run([
                CHROME, "--headless", "--disable-background-networking", "--disable-sync",
                "--disable-extensions", "--no-first-run", "--no-default-browser-check",
                "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=127.0.0.1:1",
                "--user-data-dir=" + str(Path(tmp) / "profile"), "--dump-dom",
                "--virtual-time-budget=3000", page.as_uri()
            ], capture_output=True, timeout=30, check=True)
            text = BeautifulSoup(run.stdout.decode("utf8"), "html.parser").body.get_text(strip=True)
            self.assertEqual(text[:100], "browser-flow-ok")
