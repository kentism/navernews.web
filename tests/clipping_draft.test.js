const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createDraft } = require('../static/js/clipping_draft.js');
const { createEditorLoader } = require('../static/js/editor_loader.js');
const doc = require('../static/js/clipping_document.js');
const formatter = require('../static/js/clipping_copy_formatter.js');
const service = fs.readFileSync(require.resolve('../static/js/reports.js'), 'utf8') + '\n' + fs.readFileSync(require.resolve('../static/js/clipping_service.js'), 'utf8');

function store(value = null) {
    return {
        value, writes: 0,
        getItem(key) {
            assert.equal(key, 'clippedTextContent');
            if (this.blockRead) throw new Error('blocked');
            return this.value;
        },
        setItem(key, text) {
            assert.equal(key, 'clippedTextContent');
            if (this.blockWrite) throw new Error('quota');
            this.writes++;
            this.value = text;
        }
    };
}

test('두 탭이 같은 초안을 바꿔도 쓰기 잠금 안에서 변경을 감지한다', async () => {
    const localStorage = store('원본');
    const queue = [];
    const locks = { request(key, action) {
        assert.equal(key, 'clippedTextContent');
        return new Promise(resolve => queue.push(() => resolve(action())));
    } };
    const env = { localStorage, navigator: { locks } };
    const a = createDraft(env, ''), b = createDraft(env, '');
    const first = a.save('A'), second = b.save('B');
    assert.equal(localStorage.value, '원본');
    queue.shift()();
    queue.shift()();
    assert.equal(await first, true);
    assert.equal(await second, false);
    assert.equal(b.phase, 'conflict');
    assert.equal(b.text, 'B');
    assert.equal(b.stored, 'A');
    assert.equal(localStorage.writes, 1);
});

test('읽기 오류와 키 없음, 빈 문자열을 구분하며 기존 초안을 덮지 않는다', async () => {
    const localStorage = store('');
    const empty = createDraft({ localStorage }, doc.emptyText);
    assert.equal(empty.text, '');
    localStorage.value = null;
    empty.refresh();
    assert.equal(empty.phase, 'empty');
    assert.equal(empty.text, doc.emptyText);
    localStorage.value = '기존 초안';
    localStorage.blockRead = true;
    const d = createDraft({ localStorage }, doc.emptyText);
    assert.equal(d.phase, 'unreadable');
    assert.equal(await d.save('새 내용'), false);
    localStorage.blockRead = false;
    assert.equal(await d.save('수정 내용'), false);
    assert.equal(d.phase, 'conflict');
    assert.equal(localStorage.value, '기존 초안');
    assert.equal(d.text, '수정 내용');
    assert.equal(localStorage.writes, 0);
});

function tab(storage, request = async () => ({ text: async () => '' })) {
    const localStorage = {
        getItem(key) {
            if (key === 'clippedTextContent') return null;
            assert.equal(key, 'news.reports.v1');
            if (storage.raw && storage.value === storage.snapshot) return storage.raw;
            if (storage.value === null) return null;
            return JSON.stringify({version:1, active:'2026-12-27', legacy:null,
                days:{'2026-12-27':{items:[],manual:storage.value}}});
        },
        setItem(key, raw) {
            assert.equal(key,'news.reports.v1');
            if (storage.blockWrite) throw Error('quota');
            const data = JSON.parse(raw);
            storage.raw = raw;
            storage.value = storage.snapshot = data.days[data.active].manual;
            storage.writes++;
        }
    };
    const elements = {};
    const handlers = new Map(), downloads = [], messages = [];
    function element() {
        return {
            classList: { toggle() {} }, setAttribute() {},
            addEventListener(event, handler) { this[event] = handler; },
            replaceChildren(child) { elements[child.id] = child; }
        };
    }
    for (const id of ['clippingDraftNotice', 'clippingDraftMessage', 'downloadLocalDraft',
        'downloadStoredDraft', 'reloadStoredDraft', 'retryClippingSave']) elements[id] = element();
    const pane = {
        set innerHTML(value) {
            for (const id of ['editor', 'clippingSaveStatus', 'copyTextBtn', 'copyTextWithoutUrlsBtn',
                'downloadClippingBtn', 'clearTextBtn']) elements[id] = element();
        },
        replaceChildren() {},
        append(...nodes) { elements.errorActions = nodes; }
    };
    const document = {
        getElementById(id) { return elements[id]; },
        dispatchEvent(){}, createElement: element, querySelector: () => pane, addEventListener() {},
        body: { classList: { contains: () => false } }
    };
    const window = {
        localStorage,
        ClippingDocument: doc, ClippingCopyFormatter: formatter, ClippingDraft: { createDraft },
        NewsUI: { request, toast: value => messages.push(value), download: (text, name) => downloads.push({ text, name }) },
        addEventListener(event, handler) { handlers.set(event, handler); },
        removeEventListener(event) { handlers.delete(event); }
    };
    vm.runInNewContext(service, { window, document, URL, Event, localStorage, navigator:{}, confirm: () => true });
    return { window, elements, downloads, messages, handlers };
}

const item = { title: '기사', link: 'https://example.org/1', source: '매체' };

test('다른 탭에서 추가한 뒤 클리핑 화면을 처음 열어도 최신본을 읽기만 한다', async () => {
    const storage = store(), a = tab(storage), b = tab(storage);
    a.window.clipArticles([item], '기타');
    const saved = storage.value;
    await b.window.loadClippingsTab();
    assert.match(b.window.getClippingText(), /example.org\/1/);
    assert.equal(storage.value, saved);
    assert.equal(storage.writes, 1);
    storage.value = '변경\n\n■ 기타\n\n▷ 기사\n\n<https://example.org/2>';
    b.handlers.get('storage')({ key: 'news.reports.v1' });
    assert.equal(b.window.getClippingText(), doc.compactArticleSpacing(storage.value));
    assert.equal(storage.writes, 1);
});

test('클리핑 화면이 로딩되는 동안 바뀐 초안도 반영한다', async () => {
    const storage = store('기존 내용');
    let resolve;
    const a = tab(storage, () => new Promise(done => { resolve = done; }));
    const ready = a.window.loadClippingsTab();
    storage.value = '최신 내용';
    resolve({ text: async () => '' });
    await ready;
    assert.equal(a.window.getClippingText(), '최신 내용');
    assert.equal(storage.writes, 0);
});

test('세션 만료로 편집기를 열 수 없어도 브라우저 초안은 TXT로 보관한다', async () => {
    const storage = store('세션 만료 전 메모');
    const a = tab(storage, async () => { throw new Error('인증이 만료되었습니다.'); });
    await a.window.loadClippingsTab();
    a.elements.errorActions.find(node => node.textContent === '이 탭 TXT 저장').click();
    assert.equal(a.downloads[0].text, '세션 만료 전 메모');
    assert.equal(storage.writes, 0);
});

test('검색 중 저장 실패를 전역에 알리고 화면 요청 없이 TXT 내보내기와 재시도를 제공한다', async () => {
    const storage = store('메모');
    storage.blockWrite = true;
    const a = tab(storage, () => assert.fail('unexpected request'));
    a.window.clipArticles([item], '기타');
    await Promise.resolve();
    assert.equal(a.elements.clippingDraftNotice.hidden, false);
    assert.match(a.elements.clippingDraftMessage.textContent, /저장에 실패/);
    assert.equal(a.handlers.has('beforeunload'), true);
    assert.match(a.messages[0], /저장에 실패/);
    a.elements.downloadLocalDraft.click();
    assert.match(a.downloads[0].name, /-local\.txt$/);
    assert.match(a.downloads[0].text, /메모[\s\S]*https:\/\/example.org\/1/);
    assert.equal(storage.value, '메모');
    storage.blockWrite = false;
    const day = a.window.reports.data.active;
    await a.window.modifyClippingReport(()=>a.window.reports.select('2025-01-02'));
    assert.equal(a.window.reports.data.active,day);
    await a.window.modifyClippingReport(()=>a.window.reports.edit('수정'), true);
    assert.equal(a.elements.clippingDraftNotice.hidden,false);
    a.elements.retryClippingSave.click();
    assert.equal(storage.value, a.window.getClippingText());
    assert.equal(a.window.reports.current().items[0].naver,item.link);
    assert.equal(a.handlers.has('beforeunload'), false);
    assert.equal(a.elements.clippingDraftNotice.hidden, true);
});

test('저장 알림 전 입력이 충돌하면 양쪽 초안을 각각 내려받고 선택해 불러온다', async () => {
    const storage = store('최초');
    const a = tab(storage);
    await a.window.loadClippingsTab();
    storage.value = '다른 탭';
    const area = a.elements.clippingTextArea;
    area.value = '이 탭';
    area.input();
    assert.equal(a.elements.downloadStoredDraft.hidden, false);
    a.handlers.get('focus')();
    a.elements.downloadLocalDraft.click();
    a.elements.downloadStoredDraft.click();
    assert.equal(a.downloads[0].text,'이 탭');
    const backup = JSON.parse(a.downloads[1].text);
    assert.equal(backup.days[backup.active].manual,'다른 탭');
    assert.equal(a.downloads[1].name,'stored-reports.json');
    assert.equal(a.window.getClippingText(), '이 탭');
    a.elements.reloadStoredDraft.click();
    assert.equal(a.window.getClippingText(), '다른 탭');
    assert.equal(a.elements.clippingDraftNotice.hidden, true);
    assert.equal(storage.writes, 0);
});

test('편집기가 표시 형식을 바꾸며 늦게 보낸 change는 저장하지 않는다', async () => {
    const storage = store('원본');
    const a = tab(storage);
    a.window.NewsEditorLoader = { load: () => class {
        constructor({ initialValue, events }) { this.events = events; this.setMarkdown(initialValue); }
        getMarkdown() { return this.value; }
        setMarkdown(text) { this.value = text + '\n'; this.events.change(); }
    } };
    await a.window.loadClippingsTab();
    const editor = a.window.clippingEditor;
    editor.events.change();
    assert.equal(storage.writes, 0);
    storage.value = '다른 문서';
    a.handlers.get('focus')();
    editor.events.change();
    assert.equal(storage.writes, 0);
    editor.value = '수정';
    editor.events.change();
    assert.equal(storage.value, '수정');
});

function loaderFixture() {
    const assets = [];
    let timeout;
    const env = {
        document: {
            head: { querySelector: () => null, insertBefore(node) { assets.push(node); }, append(node) { assets.push(node); } },
            createElement(tag) { return { tag, remove() { this.removed = true; } }; }
        },
        setTimeout(fn, delay) { assert.equal(delay, 3000); timeout = fn; return 1; },
        clearTimeout() { timeout = null; }
    };
    return { loader: createEditorLoader(env), env, assets, expire: () => timeout() };
}

test('편집기 파일은 첫 요청 때만 읽고 완료 전후 중복 요청을 공유한다', async () => {
    const { loader, env, assets } = loaderFixture();
    assert.equal(assets.length, 0);
    const first = loader.load();
    assert.equal(loader.load(), first);
    assert.deepEqual(assets.map(node => node.tag), ['link', 'link', 'script']);
    assert.match(assets[1].href, /toastui-editor-dark\.min\.css$/);
    assert.match(assets[2].src, /toastui-editor-all\.min\.js$/);
    env.toastui = { Editor: class {} };
    assets.forEach(node => node.onload());
    assert.equal(await first, env.toastui.Editor);
    assert.equal(await loader.load(), env.toastui.Editor);
    assert.equal(assets.length, 3);
});

for (const mode of ['시간 초과', '스타일 오류']) {
    test(`편집기 ${mode} 후 늦게 스크립트가 로드돼도 평문 입력을 보존한다`, async () => {
        const { loader, env, assets, expire } = loaderFixture();
        const a = tab(store());
        a.window.NewsEditorLoader = loader;
        a.window.clipArticles([item], '기타');
        assert.equal(assets.length, 0);
        const ready = a.window.loadClippingsTab();
        if (mode === '시간 초과') expire();
        else assets[0].onerror();
        await ready;
        assert.ok(assets.every(node => node.removed));
        const area = a.elements.clippingTextArea;
        assert.match(area.value, /example.org\/1/);
        area.value = '평문으로 작성한 내용';
        area.input();
        env.toastui = { Editor: class {} };
        assert.equal(await loader.load(), null);
        await a.window.loadClippingsTab();
        assert.equal(a.window.getClippingText(), area.value);
        assert.equal(a.window.clippingEditor, undefined);
        a.elements.downloadClippingBtn.click();
        assert.equal(a.downloads[0].text, area.value);
    });
}
