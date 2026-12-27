(function () {
    'use strict';
    const ui = window.NewsUI;
    const PAGE_SIZE = 100;
    function updateCount(panel) {
        const label = panel.querySelector('[data-results-count]');
        if (!label) return;
        const items = panel.querySelector('.news-items');
        const visible = items.childElementCount - items.querySelectorAll('.news-card[hidden]').length;
        const total = panel.querySelector('.search-results-list').dataset.totalArticles;
        label.textContent = total === undefined ? `${visible}건 표시` : `총 ${total}건 중 ${visible}건 표시`;
        if (panel.hiddenDuplicates) label.textContent += ' · 중복 ' + panel.hiddenDuplicates + '건 제외';
    }
    /** Remaining articles belong only to this result list. Rendering never fetches another page. */
    function mountPeriodResults(panel, { article_count: total, remaining = [], highlight_term: term }) {
        const list = panel.querySelector('.search-results-list');
        list.dataset.totalArticles = String(total);
        updateCount(panel);
        if (!remaining.length) return;
        const items = panel.querySelector('.news-items');
        const controls = document.createElement('div');
        controls.className = 'panel-sentinel';
        const more = document.createElement('button');
        const all = document.createElement('button');
        more.type = all.type = 'button';
        more.className = all.className = 'btn-small';
        all.textContent = '전체 펼치기';
        const pending = remaining.slice();
        function updateControls() {
            if (!pending.length) { controls.remove(); return; }
            more.textContent = `${Math.min(PAGE_SIZE, pending.length)}건 더보기`;
            more.disabled = all.disabled = false;
        }
        function current() {
            return panel.isConnected && !panel.dataset.requestKind && panel.querySelector('.search-results-list') === list;
        }
        async function reveal(expandAll) {
            if (more.disabled || !pending.length || !current()) return;
            more.disabled = all.disabled = true;
            items.setAttribute('aria-busy', 'true');
            let first = true;
            try {
                do {
                    const cards = pending.slice(0, PAGE_SIZE).map(item => window.NewsCards.create(item, term));
                    items.append(...cards);
                    pending.splice(0, cards.length);
                    window.NewsResults.update();
                    updateCount(panel);
                    if (first) {
                        const heading = cards[0].querySelector('.news-title');
                        if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
                        first = false;
                    }
                    if (!expandAll || !pending.length) break;
                    await new Promise(resolve => setTimeout(resolve, 0));
                } while (current());
            } catch (_) {
                ui.toast('기사 표시 중 오류가 발생했습니다. 다시 시도해주세요.');
            } finally {
                items.setAttribute('aria-busy', 'false');
                updateControls();
            }
        }
        more.addEventListener('click', () => reveal(false));
        all.addEventListener('click', () => reveal(true));
        controls.append(more, all);
        items.after(controls);
        updateControls();
    }
    function initialize(panel) {
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
        const yesterday = new Date(`${today}T00:00:00+09:00`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        const since = panel.querySelector('[data-date-since]');
        const until = panel.querySelector('[data-date-until]');
        if (!since.value) since.value = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(yesterday);
        if (!until.value) until.value = today;
        updateCount(panel);
    }
    async function collect(panel, range) {
        const since = range?.since ?? panel.querySelector('[data-date-since]').value;
        const until = (range?.until ?? panel.querySelector('[data-date-until]').value) ||
            new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
        if (!since) { ui.toast('조회 시작일을 입력해주세요.'); return; }
        if (until && since > until) { ui.toast('종료일은 시작일보다 빠를 수 없습니다.'); return; }
        const form = new FormData();
        form.set('keyword', panel.dataset.keyword); form.set('since', since); form.set('until', until);
        form.set('chunked', 'true');
        const controller = window.NewsSearch.beginRequest(panel, 'period');
        const button = panel.querySelector('[data-collect-search]');
        if (button) { button.disabled = true; window.NewsMotion.setBusy(button, true); }
        const status = panel.querySelector('[data-collection-status]');
        if (status) {
            status.textContent = '기간 내 기사를 조회하는 중...';
            status.classList.remove('status-warning');
        }
        try {
            const response = await ui.request('/api/search/collect', { method: 'POST', body: form, signal: controller.signal });
            const data = await response.json();
            if (controller !== panel.searchController || !panel.isConnected) return 'cancelled';
            window.NewsSearch.replaceResults(panel, data.html);
            panel.resultInfo = { mode: 'period', time: Date.now(), since, until,
                count: data.article_count, checked: data.checked_count, complete: data.complete,
                invalid: data.invalid_date_count, duplicates: data.duplicate_count };
            mountPeriodResults(panel, data);
            const nextStatus = panel.querySelector('[data-collection-status]');
            const parts = [`기간 내 기사 ${data.article_count}건`, data.complete ? '조회 완료' : '조회 한도 도달 · 기간 전체를 확인하지 못했습니다'];
            if (data.duplicate_count) parts.push(`동일 URL ${data.duplicate_count}건 정리`);
            if (data.invalid_date_count) parts.push(`발행일 확인 불가 ${data.invalid_date_count}건 제외`);
            nextStatus.textContent = parts.join(' · ');
            nextStatus.classList.toggle('status-warning', !data.complete || data.invalid_date_count > 0);
            return 'loaded';
        } catch (error) {
            if (error.name !== 'AbortError' && controller === panel.searchController) {
                panel.dataset.failedRequest = 'period';
                panel.failedPeriod = { since, until };
                if (status) {
                    status.textContent = error.message;
                    status.classList.add('status-warning');
                } else {
                    window.NewsSearch.initialError(panel, error, () => collect(panel, { since, until }));
                }
                ui.toast(error.message);
                window.NewsSearch.resume(panel);
                return 'failed';
            }
            return 'cancelled';
        } finally {
            if (controller === panel.searchController) {
                window.NewsSearch.finishRequest(panel, controller);
                const current = panel.querySelector('[data-collect-search]');
                if (current) { current.disabled = false; window.NewsMotion.setBusy(current, false); }
            }
        }
    }
    document.addEventListener('submit', event => {
        if (!event.target.matches('.search-period-controls')) return;
        event.preventDefault();
        collect(event.target.closest('.tab-pane'));
    });
    document.addEventListener('click', event => {
        const panel = event.target.closest('.tab-pane');
        if (!panel) return;
        if (event.target.closest('[data-show-latest]')) window.NewsSearch.latest(panel);
    });
    window.NewsSearchCollection = { initialize, updateCount, collect };
}());
