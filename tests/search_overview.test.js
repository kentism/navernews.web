const test = require('node:test');
const assert = require('node:assert/strict');
const { describe } = require('../static/js/search_overview.js');

test('홈은 최신순 0건과 추가 조회, 종료, 한도를 구분한다', () => {
    const panel = { dataset: { start: '21', hasMore: 'true' }, resultInfo: { mode: 'latest', time: 0 },
        querySelector: () => ({ querySelectorAll:()=>[], childElementCount: 0, dataset: { limitReached: 'false' } }) };
    assert.match(describe(panel).detail, /20건 확인 · 0건 표시/);
    assert.equal(describe(panel).state, '추가 조회 가능');
    panel.dataset.hasMore = 'false';
    assert.equal(describe(panel).state, '조회 완료');
    panel.querySelector = () => ({ querySelectorAll:()=>[], childElementCount: 3, dataset: { limitReached: 'true' } });
    assert.equal(describe(panel).state, '한도 도달');
});

test('기간 조회는 실제 조회 범위를 보존하며 조회 실패와 이전 결과를 구분한다', () => {
    const panel = { dataset: {}, resultInfo: { mode: 'period', time: 0, since: '2026-12-01',
        until: '2026-12-12', checked: 1000, count: 658, complete: false, invalid: 3, duplicates: 2 } };
    assert.match(describe(panel).caption, /2026-12-01 ~ 2026-12-12/);
    assert.match(describe(panel).detail, /658건.*3건 제외.*2건 정리/);
    assert.equal(describe(panel).warning, true);
    panel.dataset.failedRequest = 'period';
    panel.failedPeriod = { since: '2026-12-13', until: '2026-12-15' };
    assert.match(describe(panel).detail, /이전 결과/);
    assert.match(describe(panel).state, /실패.*2026-12-13/);
    assert.equal(describe(panel).retry, 'period');
    panel.dataset.requestKind = 'period';
    assert.equal(describe(panel).retry, '');
    assert.equal(describe(panel).state, '기간 조회 중');
});

test('조회한 적이 없는 대기·실패 탭은 0건으로 표시하지 않는다', () => {
    assert.equal(describe({ dataset: { searchState: 'queued' } }).state, '대기');
    const failed = describe({ dataset: { searchState: 'failed' } });
    assert.equal(failed.detail, '');
    assert.equal(failed.retry, 'latest');
});

test('마지막 페이지 커서 0은 확인 건수와 구분하고 숨긴 중복은 세지 않는다', () => {
    const panel = { dataset:{start:'0', hasMore:'false'}, resultInfo:{mode:'latest',time:0,checked:27},
        querySelector: () => ({childElementCount:4, querySelectorAll:()=>[{}],dataset:{limitReached:'false'}}) };
    assert.match(describe(panel).detail,/27건 확인 · 3건 표시/);
});
