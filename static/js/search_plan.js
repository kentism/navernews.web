(function (root) {
    'use strict';
    function dateValid(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
        const date = new Date(value + 'T00:00:00Z');
        return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
    }
    function parsePlan(text, since, until) {
        const keywords = [...new Set(text.split(/\r?\n/).map(k => k.trim()).filter(Boolean))];
        if (!keywords.length) return { error: '검색어를 입력하거나 저장 검색어를 불러오세요.' };
        if (keywords.length > 15 || keywords.some(item => item.length > 300)) {
            return { error: '검색어는 각 300자 이내, 최대 15개로 입력해주세요.' };
        }
        if (!dateValid(since) || !dateValid(until) || since > until || until === '9999-12-31') {
            return { error: '시작일과 종료일을 확인해주세요.' };
        }
        return { keywords, since, until };
    }
    function validateSuggestion(data) {
        if (!Array.isArray(data?.keywords) || data.keywords.some(k => typeof k !== 'string' || /[\r\n]/.test(k))) return null;
        const result = parsePlan(data.keywords.join('\n'), data.since, data.until);
        return !result.error && result.keywords.length === data.keywords.length ? result : null;
    }
    if (typeof module !== 'undefined') { module.exports = { parsePlan, validateSuggestion }; return; }

    document.addEventListener('DOMContentLoaded', () => {
        const byId = id => document.getElementById(id);
        const fields = byId('planKeywords'), since = byId('planSince'), until = byId('planUntil');
        const size = byId('planSize'), run = byId('planRun'), suggest = byId('planSuggest');
        let batch = false, requesting = false;
        function preview() {
            const plan = parsePlan(fields.value, since.value, until.value);
            size.textContent = plan.error || plan.keywords.length + '개 검색어 · 최대 ' + (plan.keywords.length * 10) +
                '페이지 조회 (재시도 제외)';
            run.disabled = batch || requesting || Boolean(plan.error);
            if (suggest) suggest.disabled = batch || requesting;
            return plan;
        }
        function setPlan(plan) {
            fields.value = plan.keywords.join('\n');
            since.value = plan.since;
            until.value = plan.until;
            preview();
        }
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
        setPlan({ keywords: [], since: today, until: today });
        byId('planSaved').addEventListener('click', () => {
            const saved = root.NewsSavedKeywords.current();
            if (!saved.length) { root.NewsUI.toast('저장한 검색어가 없습니다.'); return; }
            fields.value = saved.join('\n');
            preview();
        });
        byId('planForm').addEventListener('input', preview);
        byId('planForm').addEventListener('submit', event => {
            event.preventDefault();
            const plan = preview();
            if (run.disabled) return;
            root.NewsSearch.openMany(plan.keywords, { since: plan.since, until: plan.until });
            requestAnimationFrame(() => byId('searchOverview').scrollIntoView({ block: 'start' }));
        });
        document.addEventListener('news:batch-state', event => { batch = event.detail.running; preview(); });
        byId('planAssistant')?.addEventListener('submit', async event => {
            event.preventDefault();
            const prompt = byId('planPrompt');
            const feedback = byId('planFeedback');
            const request = prompt.value.trim();
            if (batch || requesting) return;
            if (!request) { feedback.textContent = '요청문을 입력해주세요.'; return; }
            requesting = true;
            feedback.textContent = '검색식을 작성하고 있습니다.';
            const controls = [prompt, fields, since, until, byId('planSaved')];
            controls.forEach(input => { input.disabled = true; });
            preview();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 35000);
            try {
                const response = await root.NewsUI.request('/api/assistant/plan', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal, body: JSON.stringify({ request, consent: true })
                });
                const proposal = validateSuggestion(await response.json());
                if (!proposal) throw new Error('검색식을 확인할 수 없습니다. 직접 입력해주세요.');
                setPlan(proposal);
                feedback.textContent = '아래 검색어와 날짜를 확인한 뒤 기간 조회를 실행하세요.';
            } catch (error) {
                feedback.textContent = error.name === 'AbortError' ? '응답 시간이 초과되었습니다. 직접 검색할 수 있습니다.' : error.message;
            } finally {
                clearTimeout(timer);
                requesting = false;
                controls.forEach(input => { input.disabled = false; });
                preview();
            }
        });
    });
}(typeof window !== 'undefined' ? window : {}));
