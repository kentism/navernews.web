const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');
const scripts = ['ui_common', 'search_results', 'notifications', 'main', 'news_cards', 'search_collection'].map(name => 'static/js/' + name + '.js');

function app(stored = {}) {
    const listeners = [], writes = [], redirects = [], calls = [];
    const document = { dispatchEvent(){},
        querySelector: () => ({content:'test-token'}),
        getElementById: () => null,
        addEventListener(type, fn) { if (type === 'DOMContentLoaded') listeners.push(fn); }
    };
    const notice = {hidden:true};
    document.getElementById = id => id === 'sessionNotice' ? notice : null;
    const ctx = vm.createContext({document, Event, navigator:{}, URL, FormData, Response, calls, writes, redirects, notice,
        addEventListener(){}, removeEventListener(){}, clearTimeout, setTimeout,
        location: {replace: path => redirects.push(path)},
        localStorage: {getItem: k => stored[k] ?? null, setItem: (k,v) => {stored[k]=v; writes.push([k,v]);}},
        fetch: async (path, opts) => {calls.push([path,opts]); return ctx.response;}
    });
    ctx.window = ctx;
    for (const file of [...scripts, 'static/js/clipping_document.js','static/js/reports.js','static/js/clipping_service.js']) {
        vm.runInContext(read(file), ctx);

    }
    return Object.assign(ctx, ctx.NewsUI, {apiRequest:ctx.NewsUI.request});
}
test('templates use CSRF, safe new tabs and delegated actions', () => {
    const html = fs.readdirSync('templates').map(f => read('templates/' + f)).join('');
    assert.ok(!/\son\w+\s*=/i.test(html));
    assert.match(html, /name="csrf_token" value="{{ csrf_token }}"/);
    assert.match(html, /name="csrf-token" content="{{ csrf_token }}"/);
    assert.deepEqual([...app().ClippingDocument.categories],['위원회 관련','방송·통신 관련','유관기관 관련','기타']);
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
    ctx.clipArticleFromData('뉴스','https://example.org/', '', '언론','2025-05-02T12:00:00',ctx.safeUrl('javascript:alert(1)'),null,'기타');
    const text = ctx.getClippingText();
    assert.ok(text.includes(legacy.trim()));
    assert.equal(ctx.reports.current().items[0].title,'뉴스');
    assert.ok(!text.includes('javascript:'));
    if (ctx.reports) {
        assert.equal(reports().length,0);
        assert.equal(ctx.reports.text(),legacy);
        assert.equal(ctx.reports.current().items[0].category,'기타');
    } else assert.equal(reports().at(-1)[1],text);
});
test('malformed lists and hostile strings are data', () => {
    const value = '"]<img onerror=alert(1)>';
    const ctx = app({watchedKeywords:'{', navernews_recent_keywords:JSON.stringify([1,null,value])});
    assert.deepEqual([...ctx.readArray('navernews_recent_keywords')],[value]);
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
    assert.equal(ctx.notice.hidden,false);
    assert.deepEqual(ctx.redirects,[]); // Keep the draft open while signing in in another tab.
});
test('status shows budget, last success, interval and limits as text', async () => {
    const ctx = app(), el = {};
    ctx.document.getElementById = () => el;
    ctx.response = Response.json({used:12,remaining:88,limit:100,last_success:'2026-03-01T00:00:00Z',
        interval_seconds:120,limited:true,error:'quota',active_keywords:3,policy:'<policy>'});
    await ctx.refreshStatus();
    for (const value of ['12','88','100','2026','120','제한','<policy>']) assert.ok(el.textContent.includes(value));
});

test('editor normalization never rewrites the stored report until a real edit', async () => {
    const ctx = app({clippedTextContent:'■ 기타 관련\n\n'});
    let normalized, change;
    ctx.NewsEditorLoader = {load:async () => class {
        constructor(opts) { normalized = opts.initialValue.trimEnd(); change = opts.events.change; change(); }
        getMarkdown() { return normalized; }
    }};
    ctx.document.body = {classList:{contains:()=>false}};
    ctx.document.getElementById = id => /^(copy|download|clear)/.test(id) ? {addEventListener(){}} : null;
    ctx.document.querySelectorAll = () => [];
    ctx.response = new Response('<div></div>');
    await ctx.loadClippingsTab();
    change();
    const reports = () => ctx.writes.filter(([k]) => k === 'clippedTextContent');
    assert.equal(reports().length, 0);
    normalized += '\n입력';
    change();
    assert.equal(ctx.getClippingText(),normalized);
    if (ctx.reports) {
        assert.deepEqual(reports(), []);
        assert.equal(ctx.reports.text(),normalized);
    } else assert.equal(reports().at(-1)[1],normalized);
});
test('missing CSRF stops POST, network errors show Korean text, JSON sync keeps headers', async () => {
    const ctx = app({watchedKeywords:'["키워드"]'});
    ctx.response = new Response(null,{status:204});
    await ctx.NewsAlerts.sync();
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
    const list = {querySelector: selector => selector.includes('.empty-state') || selector === '.news-items'};
    const root = {querySelectorAll:()=>[],querySelector:()=>list,replaceChildren(){}};
    ctx.document.createElement = () => ({content:root});
    assert.equal(ctx.resultsFragment('<div class="empty-state"></div>'),root);
    root.querySelector = () => null;
    assert.throws(()=>ctx.resultsFragment('bad html'),/응답/);
});
test('invalid request routes never receive the csrf token', async () => {
    const ctx = app();
    for (const path of ['//example.org', '/\\example.org', 'https://example.org', 'data:text/plain,x']) {
        await assert.rejects(ctx.request(path,{method:'POST'}));
    }
    assert.equal(ctx.calls.length,0);
});

test('login posts only the form to the same origin, translates failures and follows a successful 303', async () => {
    let submit, response, message;
    const button = {before:node => { message = node; }};
    const form = {matches:()=>true,querySelector:()=>button};
    const location = {replace:path=>location.path=path};
    const ctx = {document:{addEventListener:(name,fn)=>{submit=fn;},getElementById:()=>null,
        createElement:()=>({setAttribute(){}})},location, FormData:class { constructor(value){this.source=value;} },
        fetch:async (path,options) => {
            assert.equal(path,'/login');
            assert.equal(options.mode,'same-origin');
            assert.equal(options.method,'POST');
            assert.equal(options.body.source,form);
            return response;
        }};
    vm.runInNewContext(read('static/js/login.js'),ctx);
    for (const [status,text] of [[401,/비밀번호/],[403,/만료/],[429,/잠시 후/],[503,/실패/]]) {
        response = {status};
        await submit({target:form,preventDefault(){}});
        assert.match(message.textContent,text);
        assert.equal(button.disabled,false);
        assert.equal(location.path,undefined);
    }
    response = {type:'opaqueredirect'};
    await submit({target:form,preventDefault(){}});
    assert.equal(location.path,'/');
});
