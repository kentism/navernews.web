const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const settle = () => new Promise(resolve => setImmediate(resolve));
const response = status => ({ status, ok: status < 400, json: async () => ({}) });

function fixture() {
    const events = {}, timers = new Map(), messages = [], streams = [], requests = [], writes = [];
    const notice = { hidden: true };
    const boxes = ['방송', '통신'].map(keyword => ({ dataset: { keyword }, matches: () => true }));
    const storage = { navernews_client_id: 'same-client', watchedKeywords: '["방송"]' };
    const config = { writable: true, reply: () => response(204) };
    const window = { addEventListener(name, callback) { events[name] = callback; } };
    const env = {
        window, AbortController,
        document: {
            createElement: () => ({content:{querySelector: () => ({content:'renewed'})}}),
            querySelector: () => ({ content: 'fixture' }),
            getElementById: id => id === 'sessionNotice' ? notice : null,
            querySelectorAll: selector => selector === '.watch-checkbox' ? boxes : [],
            addEventListener: window.addEventListener
        },
        localStorage: {
            getItem(key) { return storage[key] ?? null; },
            setItem(key, value) {
                if (!config.writable) throw new Error('quota');
                writes.push(key);
                storage[key] = value;
            }
        },
        EventSource: class {
            constructor(url) { this.url = url; streams.push(this); }
            close() { this.closed = true; }
            connected() { this.onmessage({ data: JSON.stringify({type:'connected',replay_seconds:120,replay_limit:100}) }); }
        },
        setTimeout(callback, ms) { timers.set(callback, ms); return callback; },
        clearTimeout(callback) { timers.delete(callback); },
        async fetch(url, options) {
            if (url === '/') return {ok:true, text:async () => ''};
            requests.push({ url, options, keywords: options.body && JSON.parse(options.body).keywords });
            return config.reply(url);
        }
    };
    for (const script of ['ui_common', 'notifications']) {
        vm.runInNewContext(fs.readFileSync(require.resolve(`../static/js/${script}.js`), 'utf8'), env);
    }
    window.NewsUI.toast = message => messages.push(message);
    events.DOMContentLoaded();
    return {
        config, events, timers, messages, streams, requests, writes, notice, boxes, storage,
        timer(ms) {
            const found = [...timers].find(([, delay]) => delay === ms);
            assert.ok(found, `missing ${ms}ms timer`);
            timers.delete(found[0]);
            found[0]();
        },
        otherTab(values) {
            storage.watchedKeywords = JSON.stringify(values);
            events.storage({ key: 'watchedKeywords', newValue: storage.watchedKeywords });
        },
        add() {
            boxes[1].checked = true;
            events.change({ target: boxes[1] });
        }
    };
}

test('SSE 인증 만료는 안내를 표시하고 포커스 복귀 시에만 확인 후 다시 연결한다', async () => {
    const f = fixture();
    f.config.reply = () => response(401);
    f.streams[0].onerror();
    await settle();
    assert.equal(f.notice.hidden, false);
    assert.equal(f.streams[0].closed, true);
    assert.equal(f.requests[0].url, '/api/session');
    assert.equal(f.requests[0].options.cache, 'no-store');
    assert.equal(f.timers.size, 0);
    f.events.focus();
    f.events.focus();
    await settle();
    assert.equal(f.requests.length, 2);
    assert.equal(f.streams.length, 1);
    assert.equal(f.timers.size, 0);
    f.config.reply = () => response(204);
    f.events.focus();
    await settle();
    assert.equal(f.notice.hidden, true);
    assert.equal(f.streams.length, 2);
    f.streams[1].connected();
    assert.deepEqual(f.requests.at(-1).keywords, ['방송']);
});

test('연결 직후 감시 목록 동기화가 401이면 세션 만료로 멈춘다', async () => {
    const f = fixture();
    f.config.reply = () => response(401);
    f.streams[0].connected();
    await settle();
    assert.equal(f.notice.hidden, false);
    assert.equal(f.streams[0].closed, true);
    assert.equal(f.timers.size, 0);
});

test('일시적 통신 오류는 재시도하고 이전 연결에서 온 뒤늦은 오류는 무시한다', async () => {
    const f = fixture();
    f.config.reply = () => { throw new Error('offline'); };
    f.streams[0].onerror();
    await settle();
    assert.equal(f.notice.hidden, true);
    f.timer(10000);
    f.streams[0].onerror();
    assert.equal(f.streams.length, 2);
    assert.equal(f.streams[1].closed, undefined);
    assert.equal(f.requests.length, 1);
});

test('다른 탭의 변경을 다시 저장하거나 연결을 반복하지 않고 복귀 시 최신 목록을 사용한다', () => {
    const f = fixture();
    f.otherTab(['통신']);
    f.events.focus();
    assert.deepEqual(f.boxes.map(box => box.checked), [false, true]);
    assert.equal(f.requests.length, 0);
    assert.equal(f.streams.length, 1);
    f.events.pagehide();
    f.storage.watchedKeywords = '["방송","통신"]';
    f.events.pageshow({ persisted: true });
    f.streams[1].connected();
    assert.deepEqual(f.requests.at(-1).keywords, ['방송', '통신']);
    f.otherTab([]);
    assert.equal(f.streams[1].closed, true);
    f.otherTab(['통신']);
    assert.equal(f.streams.length, 3);
    assert.equal(f.writes.length, 0);
});

test('저장 실패 뒤 포커스와 재접속을 거쳐도 예전 설정으로 되돌리지 않는다', async () => {
    const f = fixture();
    f.config.writable = false;
    f.add();
    await settle();
    assert.ok(f.messages.some(message => message.includes('저장하지 못했습니다')));
    f.events.focus();
    f.streams[0].onerror();
    await settle();
    f.timer(10000);
    f.streams[1].connected();
    assert.equal(f.storage.watchedKeywords, '["방송"]');
    assert.deepEqual(f.requests.at(-1).keywords, ['방송', '통신']);
    assert.deepEqual(f.boxes.map(box => box.checked), [true, true]);
});

test('늦은 동기화 실패가 다른 탭에서 저장한 새 목록을 덮지 않는다', async () => {
    const f = fixture();
    let finish;
    f.config.reply = () => new Promise(resolve => { finish = resolve; });
    f.add();
    f.otherTab(['통신']);
    finish(response(503));
    await settle();
    assert.deepEqual(f.boxes.map(box => box.checked), [false, true]);
    assert.equal(f.storage.watchedKeywords, '["통신"]');
    assert.deepEqual(f.writes, ['watchedKeywords']);
});

test('서로 다른 탭 ID, JSON 재연결 커서, 중복 수신과 감시 목록 변경', async () => {
    const f = fixture(), other = fixture(), first = f.streams[0];
    assert.notEqual(first.url, other.streams[0].url);
    first.connected();
    await settle();
    f.otherTab(['통신']);
    await settle();
    assert.deepEqual(f.requests.at(-1).keywords, ['통신']);
    assert.equal(f.requests.at(-1).options.headers['X-CSRF-Token'], 'fixture');
    const message = {type:'article',event_id:'id +1',article_id:'a',keyword:'통신',item:{title:'뉴스',aliases:['a','b']}};
    first.onmessage({data:JSON.stringify(message)});
    first.onmessage({data:JSON.stringify({...message,article_id:'b'})});
    first.onmessage({data:JSON.stringify({type:'ping'})});
    await settle();
    assert.equal(f.messages.length,1);
    f.timer(45000);
    assert.ok(first.closed);
    assert.ok(f.streams[1].url.includes('last_event_id=id%20%2B1'));
});
