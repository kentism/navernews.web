(function (root) {
    'use strict';
    const clock = new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });

    // Use the range of the completed request, never unsubmitted date fields.
    function describe(panel) {
        const data = panel.dataset;
        const info = panel.resultInfo;
        let state = '', caption = '', detail = '', warning = false, retry = '';
        if (info?.mode === 'period') {
            caption = info.since === info.until ? info.since : info.since + ' ~ ' + info.until;
            detail = info.checked + '건 확인 · 기간 내 ' + info.count + '건';
            if (info.invalid) detail += ' · 날짜 미상 ' + info.invalid + '건 제외';
            if (info.duplicates) detail += ' · 동일 URL ' + info.duplicates + '건 정리';
            state = info.complete ? '조회 완료' : '한도 도달';
            warning = !info.complete || Boolean(info.invalid);
        } else if (info) {
            caption = '최신순';
            const items = panel.querySelector('.news-items');
            const shown = items.childElementCount - items.querySelectorAll('.news-card[hidden]').length;
            detail = (info.checked ?? Math.max(0, Number(data.start) - 1)) + '건 확인 · ' + shown + '건 표시';
            warning = panel.querySelector('.search-results-list').dataset.limitReached === 'true';
            state = warning ? '한도 도달' : data.hasMore === 'true' ? '추가 조회 가능' : '조회 완료';
        }
        if (info) caption += ' · ' + clock.format(info.time);
        if (data.requestKind || data.searchState === 'loading' || data.searchState === 'queued') {
            state = data.requestKind === 'period' ? '기간 조회 중' :
                data.searchState === 'queued' ? '대기' : '조회 중';
            warning = false;
        } else if (data.failedRequest || data.searchState === 'failed') {
            retry = data.failedRequest || 'latest';
            state = { period: '기간 조회 실패', more: '추가 조회 실패', latest: '최신순 조회 실패' }[retry];
            if (info) detail = '이전 결과 · ' + detail;
            if (retry === 'period' && panel.failedPeriod) {
                state += ' (' + panel.failedPeriod.since + ' ~ ' + panel.failedPeriod.until + ')';
            }
            warning = true;
        }
        return { state, detail, caption, warning, retry };
    }

    function render() {
        const section = document.getElementById('searchOverview');
        if (!section || !document.getElementById('homeTab').classList.contains('active')) return;
        const list = document.getElementById('overviewRows');
        const panels = [...document.querySelectorAll('.tab-pane[data-keyword]')];
        section.hidden = !panels.length;
        const focused = document.activeElement;
        const focusKey = list.contains(focused) ? focused.dataset.focusKey : null;
        let warnings = 0;
        list.replaceChildren();
        for (const panel of panels) {
            const row = document.createElement('li');
            const info = describe(panel);
            if (info.warning) warnings++;
            const open = document.createElement('button');
            open.type = 'button';
            open.dataset.focusKey = panel.id;
            open.className = 'overview-link';
            open.textContent = panel.dataset.keyword;
            open.addEventListener('click', () => root.switchTab(panel.id));
            const detail = document.createElement('span');
            detail.textContent = info.detail;
            const caption = document.createElement('small');
            caption.textContent = info.caption;
            detail.append(caption);
            const status = document.createElement('span');
            status.textContent = info.state;
            if (info.warning) status.className = 'status-warning';
            row.append(open, detail, status);
            if (info.retry) {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.focusKey = panel.id + '-retry';
                button.className = 'btn-small';
                button.textContent = '재시도';
                button.setAttribute('aria-label', panel.dataset.keyword + ' 재시도');
                button.addEventListener('click', () => {
                    if (panel.dataset.requestKind || !panel.isConnected) return;
                    if (info.retry === 'period') root.NewsSearchCollection.collect(panel, panel.failedPeriod);
                    else if (info.retry === 'more') root.NewsSearch.more(panel);
                    else root.NewsSearch.latest(panel);
                });
                row.append(button);
            }
            list.append(row);
        }
        if (focusKey) list.querySelector('[data-focus-key="' + focusKey + '"]')?.focus({ preventScroll: true });
        document.getElementById('overviewSummary').textContent = panels.length + '개 탭 · 확인 필요 ' + warnings + '개';
    }

    let frame = null;
    function update() {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => { frame = null; render(); });
    }
    if (typeof module !== 'undefined') module.exports = { describe };
    else root.NewsOverview = { update };
}(typeof window !== 'undefined' ? window : {}));
