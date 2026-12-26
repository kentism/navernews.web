const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');
const scripts = ['security', 'clipping_service', 'search', 'alerts', 'main'].map(name => 'static/js/' + name + '.js');

function app(stored = {}) {
    const listeners = [], writes = [], redirects = [], calls = [];
    const document = {
        querySelector: () => ({content:'test-token'}),
        getElementById: () => null,
        addEventListener(type, fn) { if (type === 'DOMContentLoaded') listeners.push(fn); }
    };
    const ctx = vm.createContext({document, URL, FormData, Response, calls, writes, redirects,
        location: {replace: path => redirects.push(path)},
        localStorage: {getItem: k => stored[k] ?? null, setItem: (k,v) => {stored[k]=v; writes.push([k,v]);}},
        fetch: async (path, opts) => {calls.push([path,opts]); return ctx.response;}
    });
    ctx.window = ctx;
    for (const file of scripts.filter(fs.existsSync)) {
        vm.runInContext(read(file), ctx);
        if (file.includes('clipping_service')) listeners.splice(0).forEach(fn => fn());
    }
    return ctx;
}
test('templates use CSRF, safe new tabs and delegated actions', () => {
    const html = fs.readdirSync('templates').map(f => read('templates/' + f)).join('');
    assert.ok(!/\son\w+\s*=/i.test(html));
    assert.match(html, /name="csrf_token" value="{{ csrf_token }}"/);
    assert.match(html, /name="csrf-token" content="{{ csrf_token }}"/);
    assert.equal((html.match(/data-category=/g)||[]).length, 4);
    for (const a of html.match(/<a [^>]*target="_blank"[^>]*>/g)) assert.match(a,/noopener noreferrer/);
});
test('no live HTML sinks or independent fetches in UI code', () => {
    for (const file of scripts.slice(1)) assert.ok(!/innerHTML|insertAdjacentHTML|\bfetch\(|\bonclick\s*=/.test(read(file)));
});
test('opening page leaves legacy report untouched, clipping preserves section', () => {
    const legacy = '■ 기타 관련\n기존 메모\n';
    const ctx = app({clippedTextContent:legacy});
    const reports = () => ctx.writes.filter(([k]) => k === 'clippedTextContent');
    assert.equal(reports().length,0);
    ctx.clipArticleFromData('뉴스','https://example.org/', '', '언론','2025-05-02T12:00:00','javascript:alert(1)',null,'기타');
    assert.equal(reports().length,0);
    assert.equal(ctx.reports.text(),legacy);
    assert.equal(ctx.reports.current().items[0].category,'기타');
});
test('malformed lists and hostile strings are data', () => {
    const value = '"]<img onerror=alert(1)>';
    const ctx = app({watchedKeywords:'{', navernews_recent_keywords:JSON.stringify([1,null,value])});
    assert.deepEqual([...ctx.getRecentKeywords()],[value]);
});
test('article and editor URLs only allow absolute HTTP(S)', () => {
    const ctx = app();
    for (const url of ['javascript:alert(1)','//host','data:text/html,x','https://user@host','https:\\evil','https://a\nb','/relative'])
        assert.equal(ctx.safeUrl(url),'');
    assert.equal(ctx.safeUrl('https://example.org/a?x=1&y=2'),'https://example.org/a?x=1&y=2');
});
test('logout posts token before redirect', async () => {
    const ctx = app();
    ctx.response = new Response(null,{status:204});
    await ctx.logout();
    assert.equal(ctx.calls[0][0],'/logout');
    assert.equal(ctx.calls[0][1].method,'POST');
    assert.equal(ctx.calls[0][1].headers['X-CSRF-Token'],'test-token');
    assert.deepEqual(ctx.redirects,['/login']);
});
test('errors stay distinct from empty results and expired session stops requests', async () => {
    const ctx = app();
    const errors = new Set();
    for (const error of ['csrf','invalid_request','naver_auth','quota','rate_limit','network','upstream','internal','unauthorized']) {
        ctx.response = Response.json({error},{status:error==='unauthorized'?401:403});
        await assert.rejects(ctx.apiRequest('/search-results',{method:'POST'}),e=>{
            assert.match(e.message,/[가-힣]/);
            assert.doesNotMatch(e.message,/검색 결과가 없습니다/);
            errors.add(e.message);
            return true;
        });
    }
    assert.equal(errors.size,9);
    await assert.rejects(ctx.apiRequest('/api/status'));
    assert.equal(ctx.calls.length,9);
    assert.deepEqual(ctx.redirects,['/login']);
});
test('status shows budget, last success, interval and limits as text', async () => {
    const ctx = app(), el = {};
    ctx.document.getElementById = () => el;
    ctx.response = Response.json({used:12,remaining:88,limit:100,last_success:'2026-03-01T00:00:00Z',
        interval_seconds:120,limited:true,error:'quota',active_keywords:3,policy:'<policy>'});
    await ctx.refreshStatus();
    for (const value of ['12','88','100','2026','120','제한','<policy>']) assert.ok(el.textContent.includes(value));
});

test('editor normalization never rewrites the stored report until a real edit', () => {
    const ctx = app();
    let normalized;
    ctx.clippingEditor = {
        setMarkdown(value) {
            normalized = value.trimEnd();
            ctx.saveEditorChange();
        },
        getMarkdown: () => normalized
    };
    ctx.updateEditor('■ 기타 관련\n\n');
    ctx.saveEditorChange();
    const reports = () => ctx.writes.filter(([k]) => k === 'clippedTextContent');
    assert.equal(reports().length, 0);
    normalized += '\n입력';
    ctx.saveEditorChange();
    assert.deepEqual(reports(), []);
    assert.equal(ctx.reports.text(),normalized);
});
test('missing CSRF stops POST, network errors show Korean text, JSON sync keeps headers', async () => {
    const ctx = app();
    ctx.response = new Response(null,{status:204});
    await ctx.syncAlertsWithServer(['키워드']);
    const [url,opts] = ctx.calls[0];
    assert.equal(url, '/api/sync-watch');
    assert.equal(opts.headers['Content-Type'],'application/json');
    assert.equal(opts.headers['X-CSRF-Token'],'test-token');
    ctx.document.querySelector = () => null;
    await assert.rejects(ctx.apiRequest('/api/watch',{method:'POST'}),/보안 토큰/);
    assert.equal(ctx.calls.length, 1);
    ctx.fetch = () => {throw new Error('raw details');};
    await assert.rejects(ctx.apiRequest('/api/status'),/네트워크/);
});
test('empty SSR result is valid, unknown markup is an upstream error', async () => {
    const ctx = app();
    ctx.response = new Response('<div class="empty-state"></div>');
    const empty = {querySelector: selector => selector.includes('.empty-state')};
    ctx.safeFragment = () => empty;
    assert.equal(await ctx.requestResults('검색',1), empty);
    ctx.response = new Response('bad html');
    ctx.safeFragment = () => ({querySelector: () => null});
    await assert.rejects(ctx.requestResults('검색',1),/응답/);
});
