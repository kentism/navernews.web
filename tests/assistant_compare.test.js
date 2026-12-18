const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parse } = require('../static/js/clipping_review.js');

const template = fs.readFileSync(require.resolve('../templates/assistant_compare.html'), 'utf8');
const script = fs.readFileSync(require.resolve('../static/js/assistant_compare.js'), 'utf8');
const titles = ['안건 의결 예정 <img>', '안건 의결 보류'];
const draft = [
    '■ 기타', '내부 메모', '▷ 가매체 : **안건 의결 예정** <img> (12.18.)', '<https://example.org/a?utm_source=x>',
    '▷ 나매체 : 안건 의결 보류 (12.17.)', 'https://example.org/b', '다른 메모'
].join('\n');
const pair = { left: 1, right: 2, left_quote: '의결 예정', right_quote: '의결 보류' };
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(text = draft) {
    const events = {}, nodes = {}, requests = [], locations = [], timers = new Map();
    const on = (name, callback) => { events[name] = callback; };
    function node(tag) {
        return {
            tag, children: [],
            addEventListener(name, fn) { this[name] = fn; },
            append(...children) { this.children.push(...children); },
            replaceChildren(...children) { this.children = children; },
            setAttribute(name, value) { this[name] = value; },
            focus() { this.focused = true; },
            set innerHTML(_) { assert.fail('외부 문자열을 HTML로 처리했습니다.'); }
        };
    }
    const document = {
        addEventListener: on, createElement: node, getElementById: id => nodes[id.slice('assistantCompare'.length)]
    };
    const window = {
        addEventListener: on, text, reads: 0,
        getClippingText() { this.reads++; return this.text; },
        ClippingReview: { parse, locate: (...args) => locations.push(args) },
        NewsUI: { request(url, options) {
            return new Promise((resolve, reject) => requests.push({
                url, options, reject, respond: data => resolve({ json: async () => data })
            }));
        } }
    };
    vm.runInNewContext(script, {
        window, document, AbortController,
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); }
    });
    // The editor fragment is inserted only after the script has been evaluated.
    for (const [_, tag, id] of template.matchAll(/<(\w+)[^>]* id="assistantCompare(\w+)"/g)) nodes[id] = node(tag);
    const click = id => events.click({ target: { closest: selector => selector === '#assistantCompare' + id } });
    function consent() {
        nodes.Consent.checked = true;
        events.change({ target: nodes.Consent });
    }
    function start() { click('Btn'); consent(); click('Send'); }
    return { nodes, events, window, requests, locations, timers, click, consent, start };
}

test('미리보기와 동의 뒤에만 제목 전체를 순서대로 한 번 보내고 링크는 초안에서 가져온다', async () => {
    const f = fixture();
    assert.equal(f.window.reads, 0);
    f.click('Btn');
    assert.equal(f.nodes.Titles.tag, 'ol');
    assert.deepEqual(f.nodes.Titles.children.map(row => row.textContent), titles);
    assert.equal(f.nodes.Send.disabled, true);
    f.click('Send');
    f.consent();
    assert.equal(f.requests.length, 0);
    f.click('Send');
    f.click('Send');
    f.click('Btn');
    assert.equal(f.requests.length, 1);
    const request = f.requests[0];
    assert.equal(request.url, '/api/assistant/compare');
    assert.equal(request.options.method, 'POST');
    assert.deepEqual(JSON.parse(request.options.body), { titles, consent: true });
    request.respond({ pairs: [{ ...pair, url: 'https://untrusted.test' }] });
    await settle();
    assert.equal(f.nodes.Results.hidden, false);
    const sides = f.nodes.Pairs.children[0].children;
    assert.deepEqual(sides.map(side => side.children[1].children[1].textContent), ['의결 예정', '의결 보류']);
    assert.equal(sides[0].children[1].children[2], ' <img>');
    assert.deepEqual(sides.map(side => side.children[0].children[2].href), ['https://example.org/a', 'https://example.org/b']);
    sides[1].children[0].children[1].click();
    assert.deepEqual(f.locations, [[draft, 5]]);
    assert.equal(f.window.text, draft);
    f.click('Btn');
    assert.equal(f.nodes.Consent.checked, false);
    assert.equal(f.nodes.Send.disabled, true);
    assert.equal(f.nodes.Pairs.children.length, 0);
});

test('2~50건과 제목 400자 경계를 지키며 URL·빈 제목·제어 문자가 있으면 전체 전송을 막는다', () => {
    const build = count => Array.from({ length: count }, (_, i) => '▷ 매체 : 기사 ' + i).join('\n');
    for (const text of [build(0), build(1), build(51), ...[
        '', '가'.repeat(401), '예시 HTTPS://example.org/a', '기사 http://example.org',
        '안내 www.example.com', '제목\u0001제어', '메모 test.example.org'
    ].map(title => draft + '\n▷ 매체 : ' + title)]) {
        const f = fixture(text);
        f.start();
        assert.equal(f.requests.length, 0);
        assert.equal(f.nodes.Preview.hidden, true);
    }
    const f = fixture(build(49) + '\n▷ 매체 : ' + '😀'.repeat(400));
    f.click('Btn');
    assert.equal(f.nodes.Titles.children.length, 50);
    assert.equal(f.nodes.Titles.children[49].textContent, '😀'.repeat(400));
});

test('기사 번호와 인용이 맞지 않는 쌍은 일부 결과도 표시하지 않는다', async () => {
    for (const invalid of [
        { left: 0 }, { left: 3 }, { right: 1 }, { left: '1' }, { left_quote: '' },
        { right_quote: '의결 예정' }, { left_quote: '추측' }, { left_quote: '안건', right_quote: '안건' }
    ]) {
        const f = fixture();
        f.start();
        f.requests[0].respond({ pairs: [{ ...pair, ...invalid }] });
        await settle();
        assert.equal(f.nodes.Pairs.children.length, 0);
        assert.match(f.nodes.Status.textContent, /확인할 수 없/);
    }
    const f = fixture(draft + '\n▷ 세번째 매체 : 보도 내용');
    f.start();
    f.requests[0].respond({ pairs: [pair, { ...pair, right: 3 }] });
    await settle();
    assert.equal(f.nodes.Pairs.children.length, 0);
    assert.equal(f.nodes.Results.hidden, true);
});

test('전송 전후에 초안이 달라지면 동의와 결과를 폐기한다', async () => {
    const f = fixture();
    f.click('Btn');
    f.consent();
    f.window.text += '\n다른 내용';
    f.click('Send');
    assert.equal(f.requests.length, 0);
    f.start();
    f.window.text = draft;
    f.requests[0].respond({ pairs: [pair] });
    await settle();
    assert.equal(f.nodes.Pairs.children.length, 0);
    assert.match(f.nodes.Status.textContent, /바뀌/);
    f.start();
    f.requests[1].respond({ pairs: [pair] });
    await settle();
    assert.equal(f.nodes.Pairs.children.length, 1);
    f.events.input({ target: { closest: selector => selector === '#editor' } });
    assert.equal(f.nodes.Pairs.children.length, 0);
});

test('닫기나 편집으로 중단한 요청의 늦은 응답은 다음 결과를 덮지 않는다', async () => {
    const f = fixture();
    f.start();
    f.events.input({ target: { closest: () => true } });
    assert.equal(f.requests[0].options.signal.aborted, true);
    f.start();
    f.click('Close');
    assert.equal(f.requests[1].options.signal.aborted, true);
    assert.equal(f.nodes.Panel.hidden, true);
    f.start();
    f.requests[2].respond({ pairs: [] });
    f.requests[1].respond({ pairs: [pair] });
    f.requests[0].reject(new Error('이전 요청 실패'));
    await settle();
    assert.match(f.nodes.Status.textContent, /찾지 못/);
    assert.equal(f.nodes.Pairs.children.length, 0);
    assert.equal(f.timers.size, 0);
});

test('35초 뒤 대기를 중단하고 인증 실패도 자동 재전송하지 않는다', async () => {
    const f = fixture();
    f.start();
    const [[timeout, ms]] = f.timers;
    assert.equal(ms, 35000);
    timeout();
    assert.equal(f.requests[0].options.signal.aborted, true);
    assert.match(f.nodes.Status.textContent, /35초/);
    f.start();
    f.requests[1].reject({ status: 401 });
    await settle();
    assert.match(f.nodes.Status.textContent, /로그인/);
    assert.equal(f.requests.length, 2);
    assert.equal(f.nodes.Consent.checked, false);
});
