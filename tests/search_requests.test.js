const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
    const panels = [], requests = [], messages = [], frames = [];
    let stream, startNotifications;
    function element() {
        return {
            dataset: {}, children: [], classList: { add() {}, remove() {}, toggle() {} },
            get childElementCount() { return this.children.length; },
            setAttribute(name, value) { this[name] = value; },
            addEventListener(name, callback) { this[name] = callback; },
            replaceChildren(...children) { this.children = children; },
            append(...children) { this.children.push(...children); },
            remove() { this.removed = true; },
            querySelectorAll: () => [],
            querySelector: selector => selector === '.search-results-list'
                ? { dataset: { nextStart: '41', hasMore: 'false' }, querySelectorAll: () => [] } : null
        };
    }
    function tab(keyword) {
        let list = element(), items = element();
        const content = element(), status = element(), collect = element(), refresh = element(), count = element();
        const panel = {
            id: keyword, isConnected: true, status, collect, refresh, content, count,
            get list() { return list; }, get items() { return items; },
            dataset: { keyword, mode: 'latest', searchState: 'ready', hasMore: 'true', start: '21' },
            querySelectorAll: selector => selector.includes('[data-search-refresh]') ? [refresh, collect] : [],
            querySelector(selector) {
                if (this.protected && selector.split(', ').includes(this.protected)) return {};
                return {
                    '.search-panel-content': content, '.search-results-list': list,
                    '.news-items': items, '[data-results-count]': count,
                    '[data-collection-status]': status, '[data-collect-search]': collect,
                    '[data-search-refresh]': refresh, '[data-date-since]': { value: '2026-12-17' },
                    '[data-date-until]': { value: '2026-12-18' },
                    '.panel-sentinel': list.children.find(child => !child.removed)
                }[selector];
            }
        };
        // Use mode and initial count as a stand-in for the server-rendered result list.
        content.replaceChildren = html => {
            const [mode, initial = 2] = typeof html === 'string' ? html.split('/') : ['latest'];
            list = element();
            list.dataset.mode = mode;
            items = element();
            items.after = controls => list.append(controls);
            items.children = Array.from({ length: Number(initial) }, (_, index) => ({ id: index }));
        };
        panels.push(panel);
        return panel;
    }
    const document = {
        createElement: element, querySelector: () => null, getElementById: () => null,
        querySelectorAll: selector => selector === '.tab-pane[data-keyword]' ? panels : [],
        addEventListener(name, callback) { if (name === 'DOMContentLoaded' && !startNotifications) startNotifications = callback; }
    };
    const window = {
        addEventListener() {},
        NewsResults: {parse: html => window.NewsUI.resultsFragment(html), update() {}},
        NewsCards: { create(item, term) {
            const card = { id: item.id, term };
            card.querySelector = () => ({ focus() { card.focused = true; } });
            return card;
        } },
        NewsMotion: { endLoading() {}, mountLoading() {}, syncLoading() {}, revealResults() {},
            setBusy(button, value) { button.busy = value; } },
        NewsUI: {
            resultsFragment: html => html === 'latest' ? element() : html,
            read: () => 'test-client', readArray: key => key === 'watchedKeywords' ? ['방송', '통신', '[속보] 방송'] : [], write() {},
            toast(message) { messages.push(message); },
            request(url, { signal, body }) {
                return new Promise((resolve, reject) => requests.push({ url, signal, body, reject,
                    respond(data = { html: 'period', article_count: 2, complete: true }) {
                        resolve({ text: async () => 'latest', json: async () => data });
                    }
                }));
            }
        }
    };
    const env = { window, document, FormData, AbortController, clearTimeout() {},
        setTimeout(callback, delay) { if (!delay) frames.push(callback); },
        EventSource: class { constructor() { stream = this; } },
        IntersectionObserver: class { observe() {} disconnect() {} } };
    for (const script of ['notifications', 'search_collection', 'main']) {
        vm.runInNewContext(fs.readFileSync(require.resolve(`../static/js/${script}.js`), 'utf8'), env);
    }
    startNotifications();
    return { tab, requests, messages, search: window.NewsSearch, collect: window.NewsSearchCollection.collect,
        cards: window.NewsCards,
        async nextFrame() { frames.shift()(); await new Promise(resolve => setImmediate(resolve)); },
        notify(keyword) { stream.onmessage({ data: JSON.stringify({type:'article', article_id:keyword, event_id:keyword, keyword, item:{title:'새 기사'}}) }); } };
}

test('여러 검색어 기간 조회는 최신순 탭을 재사용해도 지정한 기간으로 새로 요청한다', async () => {
    const f = fixture(), panel = f.tab('K-콘텐츠');
    const range = { since: '2026-10-01', until: '2026-11-01' };
    const request = f.collect(panel, range);
    assert.equal(f.requests.length, 1);
    const data = f.requests[0].body;
    assert.equal(data.get('since'), range.since);
    assert.equal(data.get('until'), range.until);
    assert.equal(data.get('chunked'), 'true');
    f.requests[0].respond({ html: 'period/0', article_count: 0, checked_count: 600, complete: true });
    assert.equal(await request, 'loaded');
    assert.equal(panel.resultInfo.count, 0);
    assert.equal(panel.resultInfo.checked, 600);
    assert.equal(panel.resultInfo.since, range.since);
    const next = f.collect(panel, { since: '2026-11-02', until: '2026-11-03' });
    f.requests[1].reject(new Error('조회 실패'));
    assert.equal(await next, 'failed');
    assert.equal(panel.failedPeriod.since, '2026-11-02');
    assert.equal(panel.resultInfo.since, range.since);
});

test('대괄호가 들어 있는 검색어에도 해당 탭의 알림이 도착한다', async () => {
    const f = fixture();
    f.tab('[속보] 방송');
    f.notify('[속보] 방송');
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].body.get('keyword'), '[속보] 방송');
    f.requests[0].respond();
});

test('기간 조회 중 알림은 토스트만 표시하고 다른 최신순 탭은 갱신한다', async () => {
    const f = fixture(), first = f.tab('방송'), other = f.tab('통신');
    const period = f.collect(first);
    f.notify('방송'); f.notify('통신');
    assert.equal(first.list['aria-busy'], 'true');
    assert.equal(first.collect.busy, true);
    assert.equal(f.messages.length, 2);
    assert.deepEqual(f.requests.map(r => r.url), ['/api/search/collect', '/search-results']);
    assert.equal(f.requests[0].signal.aborted, false);
    assert.equal(f.requests[1].body.get('keyword'), '통신');
    f.requests.forEach(request => request.respond());
    await period;
    assert.equal(first.dataset.mode, 'period');
    assert.equal(first.collect.disabled, false);
    assert.equal(first.list['aria-busy'], 'false');
    assert.equal(other.dataset.mode, 'latest');
    assert.equal(await f.search.onNotification(first), 'skipped');
});

async function collectPeriod(f, panel, total) {
    const result = f.collect(panel);
    f.requests.at(-1).respond({
        html: `period/${Math.min(100, total)}`, article_count: total, complete: true, highlight_term: 'K-콘텐츠',
        remaining: Array.from({ length: Math.max(0, total - 100) }, (_, index) => ({ id: index + 100 }))
    });
    await result;
}

test('기간 조회는 처음 100건과 남은 기사 수를 구분하고 추가 요청 없이 받은 순서대로 펼친다', async () => {
    const f = fixture(), panel = f.tab('방송');
    await collectPeriod(f, panel, 217);
    const [more, all] = panel.querySelector('.panel-sentinel').children;
    assert.equal(more.type, 'button');
    assert.equal(all.type, 'button');
    assert.equal(panel.count.textContent, '총 217건 중 100건 표시');
    await more.click();
    assert.equal(panel.count.textContent, '총 217건 중 200건 표시');
    assert.equal(panel.items.children[100].term, 'K-콘텐츠');
    assert.equal(panel.items.children[100].focused, true);
    assert.equal(more.textContent, '17건 더보기');
    await more.click();
    assert.equal(panel.count.textContent, '총 217건 중 217건 표시');
    assert.deepEqual(panel.items.children.map(card => card.id), Array.from({ length: 217 }, (_, index) => index));
    assert.equal(panel.querySelector('.panel-sentinel'), undefined);
    assert.equal(f.requests.length, 1);
});

test('전체 펼치기는 100건씩 양보하고 중복 클릭을 무시한다', async () => {
    const f = fixture(), panel = f.tab('통신');
    await collectPeriod(f, panel, 315);
    const [more, all] = panel.querySelector('.panel-sentinel').children;
    const task = all.click();
    assert.equal(panel.items.children.length, 200);
    assert.equal(more.disabled, true);
    await more.click();
    assert.equal(panel.items.children.length, 200);
    await f.nextFrame();
    assert.equal(panel.items.children.length, 300);
    await f.nextFrame();
    await task;
    assert.equal(panel.items.children.length, 315);
    assert.equal(panel.items['aria-busy'], 'false');
    assert.equal(f.requests.length, 1);
});

test('100건 이하는 즉시 표시하고 최신순으로 돌아가면 기간 건수를 남기지 않는다', async () => {
    const f = fixture(), panel = f.tab('방송');
    await collectPeriod(f, panel, 100);
    assert.equal(panel.count.textContent, '총 100건 중 100건 표시');
    assert.equal(panel.querySelector('.panel-sentinel'), undefined);
    const latest = f.search.latest(panel);
    f.requests.at(-1).respond();
    assert.equal(await latest, 'loaded');
    assert.equal(panel.count.textContent, '2건 표시');
});

test('탭 닫기와 새 기간 결과 교체 후에는 이전 전체 펼치기를 중단한다', async () => {
    for (const close of [true, false]) {
        const f = fixture(), panel = f.tab('통신');
        await collectPeriod(f, panel, 340);
        const previous = panel.items;
        const task = panel.querySelector('.panel-sentinel').children[1].click();
        if (close) panel.isConnected = false;
        else await collectPeriod(f, panel, 0);
        await f.nextFrame();
        await task;
        assert.equal(previous.children.length, 200);
        if (!close) {
            assert.equal(panel.count.textContent, '총 0건 중 0건 표시');
            assert.equal(panel.querySelector('.panel-sentinel'), undefined);
        }
    }
});

test('기간 재조회 실패와 카드 생성 실패 후에도 기존 목록과 더보기를 유지한다', async () => {
    const f = fixture(), panel = f.tab('통신');
    await collectPeriod(f, panel, 105);
    const retry = f.collect(panel);
    f.requests.at(-1).reject(new Error('기간 재조회 실패'));
    await retry;
    const more = panel.querySelector('.panel-sentinel').children[0];
    const original = f.cards.create;
    f.cards.create = () => { throw new Error('모의 카드 생성 실패'); };
    await more.click();
    assert.equal(panel.items.children.length, 100);
    assert.equal(more.disabled, false);
    f.cards.create = original;
    await more.click();
    assert.equal(panel.items.children.length, 105);
    assert.equal(f.requests.length, 2);
});

test('알림 응답이 늦더라도 먼저 시작한 자동 조회는 수동 기간 조회를 덮지 않는다', async () => {
    const f = fixture(), panel = f.tab('방송');
    const automatic = f.search.onNotification(panel);
    const period = f.collect(panel);
    assert.equal(f.requests[0].signal.aborted, true);
    f.requests[0].respond();
    assert.equal(await automatic, 'cancelled');
    assert.equal(panel.list['aria-busy'], 'true');
    assert.equal(panel.collect.disabled, true);
    f.requests[1].respond();
    await period;
    assert.equal(panel.dataset.mode, 'period');
});

test('기간 조회 실패 후 기존 결과와 안내를 유지하고 다시 시도할 수 있다', async () => {
    const f = fixture(), panel = f.tab('방송');
    const latest = f.search.latest(panel);
    assert.equal(await f.search.onNotification(panel), 'skipped');
    const period = f.collect(panel);
    f.requests[0].respond();
    assert.equal(await latest, 'cancelled');
    f.requests[1].reject(new Error('기간 조회 오류'));
    await period;
    assert.equal(panel.dataset.mode, 'latest');
    assert.equal(panel.dataset.searchState, 'ready');
    assert.equal(panel.status.textContent, '기간 조회 오류');
    assert.equal(panel.collect.busy, false);
    assert.equal(panel.refresh.busy, false);
    assert.equal(panel.list['aria-busy'], 'false');
    assert.equal(await f.search.onNotification(panel), 'skipped');
    const retry = f.collect(panel);
    f.requests[2].respond();
    await retry;
    assert.equal(panel.dataset.failedRequest, undefined);
    assert.match(panel.status.textContent, /조회 완료/);
});

test('더보기 진행과 실패를 알림이 지우지 않고 같은 페이지 재시도 후 정상화한다', async () => {
    const f = fixture(), panel = f.tab('방송');
    f.search.resume(panel);
    const more = () => panel.querySelector('.panel-sentinel').children.at(-1).click();
    const loading = more();
    f.notify('방송');
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].signal.aborted, false);
    f.requests[0].reject(new Error('추가 조회 오류'));
    await loading;
    assert.equal(panel.list['aria-busy'], 'false');
    assert.equal(await f.search.onNotification(panel), 'skipped');
    const retry = more();
    assert.equal(f.requests[1].body.get('start'), '21');
    f.requests[1].respond();
    await retry;
    assert.equal(panel.dataset.start, '41');
    assert.equal(panel.dataset.failedRequest, undefined);
    assert.equal(panel.dataset.requestKind, undefined);
});

test('제목 확인 중·결과 열림·접힌 확인 제목 선택은 알림 시작과 응답 양쪽에서 보호한다', async () => {
    for (const selector of ['[data-title-confirm]:disabled', '[data-title-result]:not([hidden])', '[data-use-confirmed-title]:checked']) {
        const f = fixture(), panel = f.tab('방송');
        panel.protected = selector;
        assert.equal(await f.search.onNotification(panel), 'skipped');
        assert.equal(f.requests.length, 0);
        panel.protected = null;
        const automatic = f.search.onNotification(panel);
        panel.protected = selector;
        f.requests[0].respond();
        assert.equal(await automatic, 'skipped');
        assert.equal(panel.list.dataset.mode, undefined);
        assert.equal(panel.dataset.requestKind, undefined);
        const manual = f.search.latest(panel);
        f.requests[1].respond();
        assert.equal(await manual, 'loaded');
    }
});
