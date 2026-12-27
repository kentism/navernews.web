const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function fixture(legacy = null) {
    const storage = new Map();
    if (legacy !== null) storage.set('clippedTextContent', legacy);
    function open() {
        const ctx = vm.createContext({URL, document:{addEventListener(){}}, localStorage:{
            getItem:k=>storage.get(k) ?? null, setItem:(k,v)=>storage.set(k,v)
        }});
        ctx.window = ctx;
        for (const path of ['clipping_document','reports'])
            vm.runInContext(fs.readFileSync('static/js/'+path+'.js','utf8'),ctx);
        return ctx.reports;
    }
    return {storage,open};
}
const item = {title:'한글',source:'일보',pubdate:'invalid',link:'https://news.example/a',originallink:'javascript:x'};
test('deduplicate both URLs, invalid dates, fallback, move, memo, delete and undo',()=>{
    const r = fixture().open();
    r.add(item,'기타');
    assert.equal(r.text(),'■ 위원회 관련\n\n■ 방송·통신 관련\n\n■ 유관기관 관련\n\n■ 기타\n▷ 일보 : 한글\nhttps://news.example/a\n\n');
    assert.equal(r.add({...item,originallink:'https://example.org/b'},'기타'),false);
    r.add({...item,link:'https://example.org/c',pubdate:'2026-01-31T18:00:00Z'},'기타');
    r.move(1,-1);
    assert.match(r.text(),/02\.01\./);
    r.change(0,{category:'위원회 관련',memo:'확인'});
    r.remove(0);
    r.undo();
    assert.equal(r.current().items[0].memo,'확인');
    assert.match(r.text(),/^■ 위원회 관련\n▷/);
});
test('legacy is immutable, manual draft survives changes, clone, backup and undo',()=>{
    const original = '기존\r\n보고서  ';
    const {open,storage} = fixture(original);
    const r = open();
    assert.equal(r.text(),original);
    r.edit('직접 입력');
    r.add(item,'기타');
    r.change(0,{category:'위원회 관련'});
    assert.equal(r.text(),'직접 입력');
    r.select('2026-01-01',true);
    const backup = r.export();
    r.clear();
    r.undo();
    assert.equal(r.text(),'직접 입력');
    r.clear();
    r.restore(backup);
    assert.equal(open().text(),'직접 입력');
    assert.equal(storage.get('clippedTextContent'),original);
    assert.equal(JSON.parse(backup).legacy,original);
    assert.throws(()=>r.restore(backup.replace(item.link,'javascript:bad')));
    assert.equal(r.export(),backup);
});
test('stale writes and damaged storage fail closed',()=>{
    const {open,storage} = fixture();
    const a=open(), b=open();
    a.add(item,'기타');
    assert.throws(()=>b.edit('stale'));
    storage.set('news.reports.v1','{');
    assert.equal(open(),undefined);
    assert.equal(storage.get('news.reports.v1'),'{');
});

test('production Markdown stays available to the editor without changing the original',()=>{
    const raw = '**보고서**\n<https://example.org/>';
    const {open,storage} = fixture(raw);
    const r = open();
    assert.equal(r.current().markdown,raw);
    assert.equal(storage.get('clippedTextContent'),raw);
    assert.equal(storage.has('news.reports.v1'),false);
});
