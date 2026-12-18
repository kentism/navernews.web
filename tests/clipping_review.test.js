const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const doc = require('../static/js/clipping_document.js');
const formatter = require('../static/js/clipping_copy_formatter.js');
const { parse } = require('../static/js/clipping_review.js');

test('초안과 URL 포함 TXT에서 같은 기사 정보를 얻고 메모와 독립 URL은 제외한다', () => {
    const text = [
        '■ 기타', '', '메모 ▷ 참고용', 'https://example.org/memo', '',
        '**▷ 언론사 : 첫 기사: 후속 보도 (02.29.)**', '', '[원문](https://example.org/1?utm_ref=x&id=2)',
        '▷ 다른 매체 : **둘째 기사** (12.18.)', '<https://example.org/2>', '메모'
    ].join('\r\n');
    const { entries, issues } = parse(text);
    assert.deepEqual(issues, []);
    assert.deepEqual(entries, [
        { line: 6, title: '첫 기사: 후속 보도', source: '언론사', date: '02.29.', url: 'https://example.org/1?id=2' },
        { line: 9, title: '둘째 기사', source: '다른 매체', date: '12.18.', url: 'https://example.org/2' }
    ]);
    const plain = parse(formatter.formatClippingText(text));
    assert.deepEqual(plain.entries.map(({ line, ...rest }) => rest), entries.map(({ line, ...rest }) => rest));
    assert.deepEqual(parse(doc.emptyText), { entries: [], issues: [] });
});

test('날짜, 매체, 제목, 독립 URL을 각각 검사하고 다음 메모의 URL을 가져오지 않는다', () => {
    const text = [
        '▷ 매체 : (02.31.)', '', '메모', 'https://example.org/memo',
        '▷ 출처 미상 : 제목', 'javascript:alert(1)',
        '▷ 매체 없음 (2.9)', 'https://example.org/1',
        '▷ : 제목 (13.01.)', '<https://example.org/2>',
        '▷ 매체：정상 (01.01.)', '[링크](https://example.org/3)'
    ].join('\n');
    const { entries, issues } = parse(text);
    assert.deepEqual(issues.map(x => [x.line, x.code]), [
        [1, 'title'], [1, 'date'], [1, 'url'], [5, 'source'], [5, 'date'], [5, 'url'],
        [7, 'source'], [9, 'source'], [9, 'date']
    ]);
    assert.equal(entries[0].url, '');
    assert.equal(entries[2].date, '02.09.');
    assert.equal(entries[4].source, '매체');
});

test('중복 URL은 첫 제목 줄과 연결하고 제목이 같아도 URL이 다르면 유지한다', () => {
    const item = '▷ 매체 : 같은 제목 (12.18.)';
    const text = [
        item, '<https://example.org/news?id=1&utm_source=naver>',
        item, 'https://example.org/news?id=2',
        '■ 다른 분류', item, '[원문](https://example.org/news?id=1)',
        item, 'https://example.org/news?id=1'
    ].join('\n');
    const { entries, issues } = parse(text);
    assert.equal(entries.length, 4);
    assert.deepEqual(issues, [
        { line: 6, title: '같은 제목', code: 'duplicate', firstLine: 1 },
        { line: 8, title: '같은 제목', code: 'duplicate', firstLine: 1 }
    ]);
});

function fixture(text) {
    const nodes = {};
    function make() {
        return {
            children: [],
            append(...children) { this.children.push(...children); },
            replaceChildren() { this.children = []; },
            setAttribute(name, value) { this[name] = value; },
            addEventListener(event, handler) { this[event] = handler; },
            set innerHTML(_) { assert.fail('외부 문자열을 HTML로 삽입했습니다.'); },
            focus() { this.focused = true; }, scrollIntoView() {},
            setSelectionRange(start, end) { this.selection = [start, end]; }
        };
    }
    for (const id of ['clippingReview', 'clippingReviewBtn', 'clippingReviewSummary',
        'clippingReviewItems', 'clippingTextArea']) nodes[id] = make();
    const document = {
        addEventListener(event, handler) { this[event] = handler; },
        getElementById: id => nodes[id],
        createElement: make
    };
    const messages = [];
    const window = {
        document, ClippingDocument: doc, ClippingCopyFormatter: formatter,
        NewsUI: { toast: m => messages.push(m) },
        reads: 0, text,
        getClippingText() { this.reads++; return this.text; }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../static/js/clipping_review.js'), 'utf8'), { window });
    function click(id) { document.click({ target: { closest: selector => selector === '#' + id } }); }
    return { window, document, click, nodes, messages };
}

test('클릭할 때만 검사하고 외부 제목을 평문으로 표시하며 원래 제목 줄을 선택한다', () => {
    const heading = '▷ 매체 : <img onerror=alert(1)>';
    const text = '■ 기타\n\n' + heading + '\n메모';
    const { window, nodes, click, messages } = fixture(text);
    assert.equal(window.reads, 0);
    click('clippingReviewBtn');
    assert.equal(window.reads, 1);
    assert.equal(nodes.clippingReviewItems.children.length, 1);
    const [find, label, reason] = nodes.clippingReviewItems.children[0].children;
    assert.equal(find.textContent, '3행 찾기');
    assert.equal(label.textContent, '<img onerror=alert(1)>');
    assert.match(reason.textContent, /날짜.*URL/);
    find.click();
    assert.equal(text.slice(...nodes.clippingTextArea.selection), heading);
    assert.equal(window.text, text);
    window.text = '수정\n' + text;
    find.click();
    assert.match(messages[0], /다시 검사/);
    click('closeClippingReviewBtn');
    assert.equal(nodes.clippingReview.hidden, true);
    assert.equal(nodes.clippingReviewItems.children.length, 0);
});

test('서식 편집기에서 같은 제목을 구분하고 화면 기호 수가 다르면 위치를 추측하지 않는다', () => {
    const text = '▷ 매체 : 기사\n▷ 매체 : 기사';
    const { window, document, nodes, messages } = fixture(text);
    delete nodes.clippingTextArea;
    const editable = { getClientRects: () => [1], closest: () => null, scrollIntoView() {} };
    window.NodeFilter = { SHOW_TEXT: 4 };
    document.querySelectorAll = () => [editable];
    document.createTreeWalker = () => {
        const data = [1, 2].map(id => ({ id, data: '▷ 매체 : 기사', parentElement: editable }));
        return { nextNode: () => data.shift() };
    };
    let selected;
    document.createRange = () => ({
        setStart(node, offset) { this.node = node; this.offset = offset; }, setEnd() {}
    });
    window.getSelection = () => ({ removeAllRanges() {}, addRange(range) { selected = range; } });
    assert.equal(window.ClippingReview.locate(text, 2), true);
    assert.equal(selected.node.id, 2);
    assert.equal(selected.offset, 0);
    document.createTreeWalker = () => ({ nextNode: () => null });
    assert.equal(window.ClippingReview.locate(text, 2), false);
    assert.match(messages[0], /브라우저 찾기/);
});
