const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app(storage = new Map()) {
    const ctx = vm.createContext({
        URL, Response, FormData, AbortController, crypto, console, setTimeout, clearTimeout,
        navigator: {}, document: {addEventListener(){}, querySelectorAll:()=>[], getElementById:()=>null},
        localStorage: {getItem:k=>storage.get(k)??null, setItem:(k,v)=>storage.set(k,v)}
    });
    ctx.window = ctx;
    for (const file of ['security','search','alerts','main']) {
        const path = 'static/js/'+file+'.js';
        if (fs.existsSync(path)) vm.runInContext(fs.readFileSync(path,'utf8'),ctx);
    }
    return ctx;
}

test('advanced phrases preserve quotes, internal spaces, punctuation and operator boundaries', () => {
    const ctx = app();
    assert.equal(ctx.buildQuery(' A-B +C++ -old ', '한국  "뉴스"\nA+B', 'x\\y\n-서울 역'),
        'A-B +C++ -old +"한국  \\"뉴스\\"" +"A+B" -"x\\\\y" -"-서울 역"');
    assert.equal(ctx.buildQuery('기본', '\n  ', ''),'기본');
});
test('raw pagination advances through empty filtered pages, stops on end or invalid loop', () => {
    const ctx = app();
    const headers = (next,more) => new Headers({'X-Raw-Count':7,'X-Total':39,'X-Next-Start':next,'X-Has-More':more});
    assert.equal(ctx.pageInfo(headers(8,1),1).next,8);
    assert.equal(ctx.pageInfo(headers(0,0),8).next,0);
    assert.throws(()=>ctx.pageInfo(headers(8,1),8));
});
test('stale initial, paging and auto requests cannot win against refresh or close', () => {
    const ctx = app(), state = {};
    for (let i=0;i<3;i++) {
        const old = ctx.beginRequest(state);
        const current = ctx.beginRequest(state);
        assert.ok(old.aborted);
        assert.ok(!current.aborted);
    }
    ctx.cancelRequest(state);
    assert.ok(!state.controller);
});
test('transitive aliases across pages transfer ownership after a tab closes', () => {
    const ctx = app();
    const a={articleId:'a',aliases:'a,b'}, b={articleId:'c'}, c={articleId:'c',aliases:'b,c'};
    const groups = ctx.articleGroups([a,b,c]);
    assert.equal(groups.get(a),groups.get(b));
    assert.equal(groups.get(c),groups.get(a));
    assert.equal(ctx.articleGroups([b,c]).get(c),b);
});
test('inclusive date filters in Seoul, source, read and clipping state', () => {
    const ctx = app();
    const row={source:'가',pubdate:'2026-03-01T15:01:00Z'};
    const f={from:'2026-03-02',to:'2026-03-02',source:'가',read:'yes',clipped:'no'};
    assert.ok(ctx.matchesFilters(row,f,true,false));
    assert.ok(!ctx.matchesFilters(row,f,false,false));
    assert.ok(!ctx.matchesFilters(row,f,true,true));
    assert.ok(!ctx.matchesFilters({...row,source:'나'},f,true,false));
    assert.ok(!ctx.matchesFilters({...row,pubdate:'bad'},f,true,false));
});
test('saved defaults can be reordered, deduplicated or explicitly emptied', () => {
    const ctx = app();
    assert.equal(ctx.defaultKeywords().length,3);
    ctx.saveDefaults(['과방위','KBS','과방위','']);
    assert.deepEqual([...ctx.defaultKeywords()],['과방위','KBS']);
    ctx.saveDefaults([]);
    assert.equal(ctx.defaultKeywords().length,0);
});
test('separate pages share watches and suppress duplicate alerts through aliases', async () => {
    const storage=new Map([['watchedKeywords','["한글"]']]);
    const a=app(storage),b=app(storage);
    assert.notEqual(a.sseClientId,b.sseClientId);
    assert.ok(b.keywordWatchSet.has('한글'));
    assert.ok(await a.claimAlert(['id1','id2']));
    assert.ok(!await b.claimAlert(['id2','id3']));
    assert.ok(!await a.claimAlert(['id3']));
});
test('SSE accepts structured heartbeats and article events, rejects malformed data', () => {
    const ctx=app();
    assert.equal(ctx.parseStream('{"type":"ping"}').type,'ping');
    assert.equal(ctx.parseStream('bad'),null);
    assert.equal(ctx.parseStream('{"type":"article"}'),null);
    const event={type:'article',event_id:'1',keyword:'키워드',article_id:'x',timestamp:123,item:{title:'예시'}};
    assert.equal(ctx.parseStream(JSON.stringify(event)).event_id,'1');
});
