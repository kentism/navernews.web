const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlan, validateSuggestion } = require('../static/js/search_plan.js');
const since = '2026-12-31', until = '2027-01-01';

test('기간 계획은 검색식과 순서를 유지하고 같은 검색어만 정리한다', () => {
    const result = parsePlan(' K-콘텐츠\r\n과방위 +"뉴스" -예능\nK-콘텐츠\n', since, until);
    assert.deepEqual(result, { keywords: ['K-콘텐츠', '과방위 +"뉴스" -예능'], since, until });
});
test('과도한 검색어와 날짜 오류는 조용히 잘라내지 않는다', () => {
    for (const queries of ['', 'a'.repeat(301), Array.from({ length: 16 }, (_, i) => i).join('\n')]) {
        assert.ok(parsePlan(queries, since, until).error);
    }
    for (const date of ['2026-02-29', '2026-13-01', '', '2027-01-02']) {
        assert.ok(parsePlan('방송', date, until).error);
    }
});
test('AI 결과의 추가 명령을 무시하고 잘못된 목록이나 날짜를 거부한다', () => {
    for (const keywords of [null, [], ['A', ''], ['A\nB'], [42], ['A', 'A']]) {
        assert.equal(validateSuggestion({ keywords, since, until }), null);
    }
    const plan = { keywords: ['검색'], since, until };
    assert.equal(validateSuggestion({ ...plan, since: '2027-02-01' }), null);
    assert.deepEqual(validateSuggestion({ ...plan, execute: true }), plan);
});
