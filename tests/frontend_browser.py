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
        env.filters.update(highlight=lambda v, k: v, time_ago=str, title_confirmation=lambda item:None)
        index = env.get_template("index.html").render(
            csrf_token="fixture", default_keywords=["하나","둘"], url_for=lambda name, path: "/static/" + path)
        body = index[index.index("<body"):].split("<script ")[0]
        result = env.get_template("search_results.html")
        item = dict(article_id="A", aliases=["A", "B"], title='한글 "</button><img>',
                    source="서울", pubDate="2026-02-01T03:00:00Z", link="https://example.invalid/")
        pages = [
            result.render(mode="latest",keyword="하나", items=[]),
            result.render(mode="latest",keyword="하나", items=[item]),
            result.render(mode="latest",keyword="둘", items=[dict(item, article_id="C", aliases=["B", "C"])]),
        ]
        sources = BeautifulSoup(index, "html.parser")
        scripts = [tag["src"].removeprefix("/static/").split("?")[0] for tag in sources.select('script[src^="/static/js/"]')]
        css = [tag["href"].removeprefix("/static/").split("?")[0] for tag in sources.select('link[href^="/static/css/"]')]
        style = "\n".join((ROOT / "static" / path).read_text(encoding="utf8") for path in css)
        code = "\n".join((ROOT / "static" / path).read_text(encoding="utf8") for path in scripts)
        html = """<!DOCTYPE html><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
            <meta name="csrf-token" content="fixture"><style>""" + style + "</style>" + body
        html += "<script>const pages=" + json.dumps(pages) + ";\n" + """
            localStorage.setItem('navernews_default_keywords','[]');
            window.IntersectionObserver = null;
            window.NewsEditorLoader = undefined;
            const streams = [];
            Object.defineProperty(navigator,'locks',{value:{request: async (name,fn) => fn()}});
            window.EventSource = class extends EventTarget {
                constructor(url) { super(); this.url = url; streams.push(this); }
                close() { this.closed = true; }
                emit(data) { this.onmessage({data: JSON.stringify(data)}); }
            };
            window.Notification = class extends EventTarget {
                static permission = 'granted';
                constructor() { super(); window.desktop = this; }
                close() {}
            };
            window.fetch = async (url, options) => {
                if (url === '/clippings-tab') return new Response('<div id="editor"></div><button id="copyTextBtn"></button><button id="copyTextWithoutUrlsBtn"></button><button id="downloadClippingBtn"></button><button id="clearTextBtn"></button><details class="inline-alert-panel"><div id="streamStatus"></div><details id="inbox"><div id="inboxItems"></div></details></details>');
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
                window.NewsEditorLoader = null;
                const panel = key => [...document.querySelectorAll('.tab-pane[data-keyword]')].find(p => p.dataset.keyword === key);
                const cards = p => [...p.querySelectorAll('.news-card')];
                const tick = () => new Promise(resolve => setTimeout(resolve, 50));
                check(NewsSavedKeywords.current().join(',') === '하나,둘', 'defaults');
                document.querySelector('.saved-keyword-row input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',altKey:true}));
                check(NewsSavedKeywords.current().join(',') === '둘,하나', 'reorder');
                check(!panel('하나'), 'no automatic search');
                document.getElementById('keyword').value = '하나';
                await handleSearch();
                const first = panel('하나');
                check(first.dataset.start === '2' && first.querySelector('.panel-sentinel button'), 'filtered page');
                await NewsSearch.more(first);
                check(cards(first).length === 1 && !cards(first)[0].hidden, 'second page');
                check(!first.querySelector('.panel-sentinel button'), 'end button');
                check(!first.querySelector('img'), 'unsafe html');
                first.querySelector('[data-layout="grid"]').click();
                check(first.querySelector('.layout-grid'), 'layout');
                first.querySelector('.watch-checkbox').click();
                await tick();
                await NewsSearch.openSearch('둘');
                const second = panel('둘');
                check(cards(second)[0].hidden, 'duplicate');
                document.querySelector('.tab-btn-close').click();
                check(!cards(second)[0].hidden && NewsAlerts.watching(), 'transfer');
                const link = second.querySelector('a[href]');
                link.addEventListener('click', event => event.preventDefault());
                link.click();
                check(NewsUI.readArray('navernews_read_ids').includes('C'), 'read');
                window.isClipped = () => true;
                second.resultFilters = {clipped:'no'};
                document.dispatchEvent(new Event('clippings-changed'));
                check(cards(second)[0].hidden, 'clipping integration');
                const realRequest = NewsUI.request;
                let resolveOld;
                NewsUI.request = () => new Promise(resolve => { resolveOld = resolve; });
                const pending = NewsSearch.onNotification(second);
                NewsUI.request = realRequest;
                await refreshSearchTab(second.id);
                resolveOld(new Response(pages[0]));
                await pending;
                check(cards(second).length === 1 && !second.dataset.failedRequest, 'stale refresh');
                const stream = streams.at(-1);
                stream.emit({type:'connected', replay_seconds:120, replay_limit:100});
                stream.emit({type:'ping'});
                const data = {type:'article', article_id:'D', event_id:'event1', keyword:'하나',
                    item:{title:'새 기사',link:'javascript:alert(1)',aliases:['D']}};
                stream.emit(data);
                stream.emit(data);
                await tick();
                desktop.dispatchEvent(new Event('click'));
                await tick();
                check(document.getElementById('streamStatus').textContent.includes('120초'), 'heartbeat');
                check(document.querySelectorAll('#inboxItems p').length === 1, 'duplicate SSE');
                check(!document.querySelector('#inboxItems a[href]'), 'unsafe notification URL');
                check(document.getElementById('inbox').open, 'notification click');
                window.dispatchEvent(new Event('pagehide'));
                window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
                check(stream.closed && streams.at(-1).url.includes('last_event_id=event1'), 'reconnect cursor');
                window.confirm = () => true;
                await clearAllAlerts();
                check(!NewsAlerts.watching(), 'explicit stop');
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
