const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { compare } = require('../static/js/clipping_compare.js');
const review = require('../static/js/clipping_review.js');
const article = (title, id) => `▷ 매체 : ${title} (12.18.)\nhttps://example.org/view?id=${id}`;

test('제목 변경, 추가, 빠진 URL을 구분하고 비슷한 기사나 다른 식별값은 그대로 둔다', () => {
    const before = [article('이전 제목', '1&utm_source=naver'), article('같은 제목', 2), article('유지', 3)].join('\r\n');
    const after = [article('같은 제목', 4), article('**유지**', 3), article('수정 제목', 1)].join('\n');
    const result = compare(before, after);
    assert.equal(result.previousCount, 3);
    assert.equal(result.currentCount, 3);
    assert.equal(result.changed.length, 1);
    assert.equal(result.changed[0].before[0].title, '이전 제목');
    assert.equal(result.changed[0].after[0].title, '수정 제목');
    assert.equal(result.changed[0].after[0].line, 5);
    assert.deepEqual(result.added.map(group => group.url), ['https://example.org/view?id=4']);
    assert.deepEqual(result.removed.map(group => group.url), ['https://example.org/view?id=2']);
    assert.deepEqual(result.warnings, []);
});

test('중복 URL은 제목 순서가 달라도 같은 내용이면 변경으로 세지 않고 각 행을 보존한다', () => {
    const before = article('A', 1) + '\n' + article('B', 1);
    const after = article('B', 1) + '\n' + article('A', 1);
    assert.equal(compare(before, after).changed.length, 0);
    const result = compare(before, after + '\n' + article('C', 1));
    assert.equal(result.currentCount, 1);
    assert.deepEqual(result.changed[0].before.map(x => x.title), ['A', 'B']);
    assert.deepEqual(result.changed[0].after.map(x => x.title), ['B', 'A', 'C']);
    assert.equal(result.warnings.length, 2);
});

test('기사 형식 오류, URL 제외 복사본, URL 일부 누락을 구별한다', () => {
    const valid = article('기사', 1);
    const noUrl = '▷ 매체 : 기사 (12.18.)';
    assert.match(compare('메모\nhttps://example.org', valid).error, /▷/);
    assert.match(compare(noUrl, valid).error, /URL을 포함/);
    assert.match(compare(valid, noUrl).error, /현재 초안/);
    const partial = compare(valid + '\n' + noUrl, valid);
    assert.match(partial.warnings[0], /이전 파일.*3행/);
    assert.equal(partial.removed.length, 0);
    const empty = compare(valid, '■ 기타');
    assert.equal(empty.removed.length, 1);
    assert.match(empty.warnings[0], /현재 초안/);
});

function fixture() {
    const elements = {}, events = {};
    function element() {
        return {
            classList: { add() {}, remove() {} },
            children: [], textContent: '',
            append(...nodes) { this.children.push(...nodes); },
            replaceChildren() { this.children = []; },
            set innerHTML(_) { assert.fail('클리핑 내용을 HTML로 삽입했습니다.'); },
            focus() { this.focused = true; }
        };
    }
    const input = { ...element(), id: 'clippingCompareFile', files: [], set value(v) { if (!v) this.files = []; } };
    elements.clippingCompareFile = input;
    for (const id of ['clippingCompareStatus', 'clippingCompareBtn', 'clippingCompareReset', 'clippingCompareResults']) {
        elements[id] = element();
    }
    const document = {
        addEventListener(event, handler) { events[event] = handler; },
        getElementById(id) { return elements[id]; },
        createElement: element
    };
    const window = {
        ClippingReview: review, document, reads: 0,
        getClippingText() { this.reads++; return article('현재 제목', 1); }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../static/js/clipping_compare.js'), 'utf8'), { window, TextDecoder });
    return {
        window, input, status: elements.clippingCompareStatus, result: elements.clippingCompareResults,
        select(name, arrayBuffer) { input.files = [{ name, arrayBuffer }]; events.change({ target: input }); },
        click(id = 'clippingCompareBtn') { return events.click({ target: { closest: selector => selector === '#' + id } }); }
    };
}

test('파일 선택만으로 내용을 읽지 않고 버튼을 눌러야 비교하며 외부 제목을 평문으로 표시한다', async () => {
    const f = fixture();
    let reads = 0;
    f.select('old.TXT', async () => { reads++; return Buffer.from('\uFEFF' + article('<img onerror=alert(1)>', 1)); });
    assert.equal(reads, 0);
    assert.equal(f.window.reads, 0);
    await f.click();
    assert.equal(reads, 1);
    assert.equal(f.window.reads, 1);
    assert.match(f.status.textContent, /제목 변경 1건/);
    const [old, current] = f.result.children[1].children[0].children;
    assert.match(old.textContent, /<img onerror=alert\(1\)>/);
    assert.match(current.textContent, /현재 제목/);
    f.click('clippingCompareReset');
    assert.equal(f.result.children.length, 0);
    assert.equal(f.status.textContent, '');
    assert.equal(f.input.files.length, 0);
});

test('잘못된 파일 안내와 읽는 중 선택이 바뀐 파일의 결과 폐기', async () => {
    const f = fixture();
    f.select('old.pdf', () => assert.fail('TXT 외 파일을 읽었습니다.'));
    await f.click();
    assert.match(f.status.textContent, /TXT 파일을 선택/);
    f.select('old.txt', async () => Buffer.from([0xff, 0xfe, 0x00]));
    await f.click();
    assert.match(f.status.textContent, /UTF-8/);
    let resolve;
    f.select('first.txt', () => new Promise(done => { resolve = done; }));
    const pending = f.click();
    f.select('second.txt', async () => Buffer.from(article('둘째', 2)));
    resolve(Buffer.from(article('첫째', 1)));
    await pending;
    assert.equal(f.window.reads, 0);
    assert.equal(f.result.children.length, 0);
    assert.equal(f.status.textContent, '');
});
