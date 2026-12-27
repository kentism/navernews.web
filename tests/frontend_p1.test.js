const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app(storage = new Map()) {
    const ctx = vm.createContext({
        URL, Response, FormData, AbortController, crypto, console, setTimeout, clearTimeout,
        navigator: {}, addEventListener(){}, NewsMotion:{endLoading(){}}, document: {addEventListener(){}, querySelectorAll:()=>[], getElementById:()=>null},
        localStorage: {getItem:k=>storage.get(k)??null, setItem:(k,v)=>storage.set(k,v)}
    });
    ctx.window = ctx;
    for (const file of ['ui_common','search_batch','search_results','notifications','main']) {
        const path = 'static/js/'+file+'.js';
        if (fs.existsSync(path)) vm.runInContext(fs.readFileSync(path,'utf8'),ctx);
    }
    return Object.assign(ctx, ctx.NewsResults, ctx.NewsAlerts);
}

test('advanced phrases preserve quotes, internal spaces, punctuation and operator boundaries', () => {
    const ctx = app();
    assert.equal(ctx.buildQuery(' A-B +C++ -old ', '한국  "뉴스"\nA+B', 'x\\y\n-서울 역'),
        'A-B +C++ -old +"한국  \\"뉴스\\"" +"A+B" -"x\\\\y" -"-서울 역"');
    assert.equal(ctx.phrases('가, 나 다',false),'가\n나 다');
    assert.equal(ctx.phrases('"나 다" 라',true),'나 다\n라');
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
    const ctx = app(), panel = {dataset:{},querySelector:()=>null,querySelectorAll:()=>[]};
    const search = ctx.NewsSearch;
    for (const kind of ['latest','more','notification']) {
        const old = search.beginRequest(panel,kind);
        const current = search.beginRequest(panel,'latest');
        assert.ok(old.signal.aborted);
        assert.ok(!current.signal.aborted);
        search.finishRequest(panel,old);
        assert.equal(panel.searchController,current);
        search.finishRequest(panel,current);
        assert.ok(!panel.searchController);
    }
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
    const {readKeywords} = require('../static/js/home_keywords.js');
    const defaults = ['과방위','KBS','언론'];
    assert.equal(readKeywords(null,defaults).length,3);
    assert.deepEqual(readKeywords('["KBS","과방위","KBS",""]',defaults),['KBS','과방위']);
    assert.deepEqual(readKeywords('[]',defaults),[]);
});
test('separate pages share watches and suppress duplicate alerts through aliases', async () => {
    const storage=new Map([['watchedKeywords','["한글"]']]);
    const a=app(storage),b=app(storage);
    assert.notEqual(a.clientId,b.clientId);
    assert.ok(b.watching());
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

test('newer second-page results are merged ahead of older cards, invalid dates last',()=>{
    const card = pubdate => ({dataset:{pubdate}});
    const prior = [card('2026-01-01'),card('invalid')];
    let ordered;
    const list = {querySelectorAll:()=>prior,append:(...nodes)=>ordered=nodes};
    const fresh = card('2026-01-02');
    app().mergeCards(list,[fresh]);
    assert.deepEqual(ordered,[fresh,...prior]);
});
