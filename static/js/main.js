(function () {
    'use strict';
    const ui = window.NewsUI;
    const motion = window.NewsMotion;
    const observers = new Map();
    let counter = 0;
    let batchPromise = null;
    let batchRunning = false;
    let failedKeywords = [];
    let failedRange = null;
    let lastBatch = null;
    let batchPanels = new Set();

    function setSearchState(panel, state) {
        panel.dataset.searchState = state;
        window.NewsOverview?.update();
        panel.querySelector('.search-results-list')?.setAttribute('aria-busy', String(state === 'loading'));
        const button = document.querySelector(`.tabs-nav [data-tab="${panel.id}"]`);
        if (button) button.dataset.searchState = state;
        window.NewsSearchTabs?.update();
        motion.syncLoading(panel);
    }

    function disconnect(panel) {
        observers.get(panel.id)?.disconnect();
        observers.delete(panel.id);
    }
    // Each tab owns its request. A notification can yield to a manual action, never the reverse.
    function beginRequest(panel, kind) {
        panel.searchController?.abort();
        panel.searchController = new AbortController();
        const previous = panel.dataset.requestKind;
        panel.dataset.requestKind = kind;
        window.NewsOverview?.update();
        if (kind === 'notification') return panel.searchController;
        disconnect(panel);
        if (previous === 'period') {
            const status = panel.querySelector('[data-collection-status]');
            if (status) status.textContent = '';
        }
        if (previous === 'latest' && kind === 'period') setSearchState(panel, 'ready');
        motion.endLoading(panel);
        if (kind === 'period' && !panel.querySelector('.search-results-list')) {
            motion.mountLoading(panel);
            setSearchState(panel, 'loading');
        }
        panel.querySelectorAll('[data-search-refresh], [data-collect-search]').forEach(button => {
            button.disabled = false; motion.setBusy(button, false);
        });
        panel.querySelector('.search-results-list')?.setAttribute('aria-busy', 'true');
        return panel.searchController;
    }
    function finishRequest(panel, controller) {
        if (controller !== panel.searchController) return;
        const kind = panel.dataset.requestKind;
        const keyword = panel.dataset.keyword;
        const info = panel.resultInfo;
        const matches = failedRange ? kind === 'period' &&
            info?.since === failedRange.since && info?.until === failedRange.until : kind === 'latest';
        if (!batchRunning && matches && lastBatch && failedKeywords.includes(keyword) &&
                panel.dataset.searchState === 'ready' && !panel.dataset.failedRequest) {
            failedKeywords = failedKeywords.filter(item => item !== keyword);
            if (!document.getElementById('batchSearchStatus').hidden) {
                updateBatchStatus({ ...lastBatch, failed: failedKeywords });
            }
        }
        delete panel.dataset.requestKind;
        window.NewsOverview?.update();
        panel.searchController = null;
        panel.querySelector('.search-results-list')?.setAttribute('aria-busy', 'false');
    }
    function canRefreshFromNotification(panel) {
        return panel.isConnected && !panel.paged && panel.dataset.mode === 'latest' && panel.dataset.searchState === 'ready' &&
            !panel.dataset.failedRequest &&
            !panel.querySelector('[data-title-confirm]:disabled, [data-title-result]:not([hidden]), [data-use-confirmed-title]:checked, .clip-popup-menu.show');
    }
    function applyLayout() {
        const grid = ui.read('navernews_search_layout') === 'grid';
        document.querySelectorAll('.search-results-list').forEach(list => list.classList.toggle('layout-grid', grid));
        document.querySelectorAll('.layout-toggle-btn').forEach(button => {
            const active = (button.dataset.layout === 'grid') === grid;
            button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
        });
    }
    window.setSearchLayout = layout => { ui.write('navernews_search_layout', layout); applyLayout(); };

    function switchTab(id) {
        const previous = document.querySelector('.tab-pane.active');
        const next = document.getElementById(id);
        if (!next) return;
        if (previous && previous !== next) motion.deactivate(previous);
        document.querySelectorAll('.tab-pane').forEach(pane => pane.classList.toggle('active', pane.id === id));
        document.querySelectorAll('.tabs-nav-wrapper .tab-btn').forEach(button => button.classList.toggle('active', button.dataset.tab === id));
        window.NewsResults.syncControls();
        if (id === 'clippings') window.loadClippingsTab();
        if (id === 'homeTab') window.NewsOverview?.update();
        if (previous !== next) motion.reveal(next);
        motion.syncLoading(next);
        motion.scrollTab(document.querySelector(`.tabs-nav [data-tab="${id}"]`));
        motion.updateIndicator();
        window.NewsSearchTabs?.update();
    }
    window.switchTab = switchTab;

    function replaceResults(panel, html, headers) {
        const fragment = window.NewsResults.parse(html, headers, 1);
        disconnect(panel);
        motion.endLoading(panel);
        panel.querySelector('.search-panel-content').replaceChildren(fragment);
        const list = panel.querySelector('.search-results-list');
        panel.dataset.start = list.dataset.nextStart || '1';
        panel.dataset.hasMore = list.dataset.hasMore || 'false';
        panel.dataset.mode = list.dataset.mode || 'latest';
        panel.resultInfo = { mode: panel.dataset.mode, time: Date.now(), checked: list.dataset.checked };
        delete panel.failedPeriod;
        delete panel.dataset.failedRequest;
        setSearchState(panel, 'ready');
        window.syncVisibleWatchCheckboxes?.();
        applyLayout();
        window.NewsSearchCollection.initialize(panel);
        window.NewsResults.update();
        panel.paged = false;
        installSentinel(panel);
        motion.revealResults(panel);
    }

    function sentinelMessage(panel, text, action) {
        const sentinel = panel.querySelector('.panel-sentinel');
        sentinel.replaceChildren();
        const label = document.createElement('span');
        label.textContent = text;
        sentinel.append(label);
        if (action) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn-small';
            button.textContent = '더 불러오기';
            button.addEventListener('click', () => loadMore(panel));
            sentinel.append(button);
        }
    }

    function installSentinel(panel, auto = true) {
        disconnect(panel);
        if (panel.dataset.mode !== 'latest') return;
        panel.querySelector('.panel-sentinel')?.remove();
        const sentinel = document.createElement('div');
        sentinel.className = 'panel-sentinel';
        panel.querySelector('.search-results-list').append(sentinel);
        if (panel.dataset.hasMore !== 'true') {
            const limit = panel.querySelector('.search-results-list').dataset.limitReached === 'true';
            sentinelMessage(panel, limit ? '조회 한도에 도달했습니다. 검색어를 구체화해 다시 조회해주세요.' : '더 이상 결과가 없습니다.');
            return;
        }
        sentinelMessage(panel, '', true);
        if (batchRunning || !auto || !window.IntersectionObserver ||
            !panel.querySelector('.news-card:not([hidden])')) return;
        const observer = new IntersectionObserver(entries => {
            if (observers.get(panel.id) === observer && entries.some(entry => entry.isIntersecting)) loadMore(panel);
        }, { rootMargin: '300px' });
        observers.set(panel.id, observer);
        observer.observe(sentinel);
    }

    async function loadMore(panel) {
        if (panel.dataset.hasMore !== 'true' || (panel.dataset.requestKind && panel.dataset.requestKind !== 'notification')) return;
        const controller = beginRequest(panel, 'more');
        const form = new FormData();
        form.set('keyword', panel.dataset.keyword);
        form.set('start', panel.dataset.start);
        sentinelMessage(panel, '결과를 불러오는 중...');
        try {
            const response = await ui.request('/search-results', { method: 'POST', body: form, signal: controller?.signal });
            const html = await response.text();
            if (controller !== panel.searchController || !panel.isConnected) return;
            const wrapper = window.NewsResults.parse(html, response.headers, Number(panel.dataset.start));
            const next = wrapper.querySelector('.search-results-list');
            const current = panel.querySelector('.search-results-list');
            const added = [...next.querySelectorAll('.news-card')];
            if (added.length) window.NewsResults.mergeCards(current.querySelector('.news-items'), added);
            panel.paged = true;
            panel.dataset.start = next.dataset.nextStart;
            panel.dataset.hasMore = next.dataset.hasMore;
            current.dataset.limitReached = next.dataset.limitReached;
            if (added.length) current.querySelector('.empty-state')?.remove();
            else if (next.dataset.hasMore !== 'true' && current.querySelector('.empty-state')) {
                current.querySelector('.empty-state').textContent = '검색 결과가 없습니다.';
            }
            panel.resultInfo = { mode: 'latest', time: Date.now(), checked: next.dataset.checked };
            if (panel.dataset.failedRequest === 'more') delete panel.dataset.failedRequest;
            window.NewsResults.update();
            installSentinel(panel, added.some(card => !card.hidden));
            motion.revealResults(panel, added);
        } catch (error) {
            if (error.name !== 'AbortError' && controller === panel.searchController) {
                panel.dataset.failedRequest = 'more';
                sentinelMessage(panel, error.message, true);
            }
        } finally { finishRequest(panel, controller); }
    }

    function initialError(panel, error, action) {
        setSearchState(panel, 'failed');
        const content = panel.querySelector('.search-panel-content');
        const message = document.createElement('p');
        message.textContent = error.message;
        message.setAttribute('role', 'alert');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn-small';
        retry.textContent = '다시 검색';
        retry.addEventListener('click', action);
        const errorState = document.createElement('div');
        errorState.className = 'search-error-state';
        errorState.append(message, retry);
        content.replaceChildren(errorState);
    }

    async function refreshLatest(panel, automatic = false) {
        if (automatic && (panel.dataset.requestKind || !canRefreshFromNotification(panel))) return 'skipped';
        const controller = beginRequest(panel, automatic ? 'notification' : 'latest');
        if (!automatic) {
            motion.mountLoading(panel);
            setSearchState(panel, 'loading');
            const button = panel.querySelector('[data-search-refresh]');
            if (button) { button.disabled = true; motion.setBusy(button, true); }
        }
        const form = new FormData();
        form.set('keyword', panel.dataset.keyword);
        form.set('start', '1');
        form.set('refresh', 'true');
        try {
            const response = await ui.request('/search-results', { method: 'POST', body: form, signal: controller.signal });
            const html = await response.text();
            if (controller !== panel.searchController || !panel.isConnected) return 'cancelled';
            // The user may have started checking or selected a title during the fetch.
            if (automatic && !canRefreshFromNotification(panel)) return 'skipped';
            replaceResults(panel, html, response.headers);
            return 'loaded';
        } catch (error) {
            if (error.name === 'AbortError' || controller !== panel.searchController) return 'cancelled';
            ui.toast(error.message);
            if (automatic) return 'failed';
            panel.dataset.failedRequest = 'latest';
            if (!panel.querySelector('.search-results-list')) {
                initialError(panel, error, () => refreshLatest(panel));
            } else {
                setSearchState(panel, 'failed');
                installSentinel(panel);
            }
            return 'failed';
        } finally {
            const refresh = panel.querySelector('[data-search-refresh]');
            if (!automatic && refresh && controller === panel.searchController) {
                refresh.disabled = false; motion.setBusy(refresh, false);
            }
            finishRequest(panel, controller);
        }
    }

    window.refreshSearchTab = id => {
        const panel = document.getElementById(id);
        if (!panel) return;
        return panel.dataset.mode === 'period' ? window.NewsSearchCollection.collect(panel) : refreshLatest(panel);
    };

    function rememberKeyword(keyword) {
        ui.write('navernews_recent_keywords', JSON.stringify([keyword, ...ui.readArray('navernews_recent_keywords').filter(item => item !== keyword)].slice(0, 10)));
        recentKeywords();
    }

    function ensureSearchPanel(keyword) {
        const existing = [...document.querySelectorAll('.tab-pane')].find(panel => panel.dataset.keyword === keyword);
        if (existing) return existing;
        const id = `search-${++counter}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tab-btn';
        button.dataset.tab = id;
        button.title = keyword;
        const label = document.createElement('span');
        label.className = 'tab-btn-label';
        label.textContent = keyword;
        const close = document.createElement('span');
        close.className = 'tab-btn-close';
        close.append(ui.icon('x'));
        close.setAttribute('role', 'button');
        close.setAttribute('tabindex', '0');
        close.setAttribute('aria-label', `${keyword} 탭 닫기`);
        const panel = document.createElement('div');
        panel.id = id;
        panel.className = 'tab-pane';
        panel.dataset.keyword = keyword;
        const shell = document.createElement('div');
        shell.className = 'search-panel-shell';
        const content = document.createElement('div');
        content.className = 'search-panel-content';
        shell.append(content);
        panel.append(shell);
        motion.mountLoading(panel);
        function remove(event) {
            event.stopPropagation();
            disconnect(panel);
            panel.searchController?.abort();
            motion.deactivate(panel);
            const wasActive = panel.classList.contains('active');
            panel.remove(); button.remove();
            window.NewsResults.update();
            window.NewsOverview?.update();
            if (wasActive) switchTab(document.querySelector('.tabs-nav .tab-btn:last-child')?.dataset.tab || 'homeTab');
            window.NewsSearchTabs?.update();
            motion.scheduleIndicator();
        }
        close.addEventListener('click', remove);
        close.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); remove(event); } });
        button.append(label, close);
        document.querySelector('.tabs-nav').append(button);
        document.querySelector('.tabs-content').append(panel);
        setSearchState(panel, 'queued');
        motion.scheduleIndicator();
        return panel;
    }

    async function loadInitial(panel) {
        if (!panel.isConnected) return 'cancelled';
        if (panel.initialSearch) return panel.initialSearch;
        panel.initialSearch = refreshLatest(panel);
        try { return await panel.initialSearch; }
        finally { panel.initialSearch = null; }
    }

    async function openSearch(keyword, activate = true) {
        keyword = keyword.trim();
        if (!keyword || keyword.length > 300) { ui.toast('검색어는 1~300자로 입력해주세요.'); return 'failed'; }
        rememberKeyword(keyword);
        const panel = ensureSearchPanel(keyword);
        const id = panel.id;
        if (activate) switchTab(id);
        if (batchRunning && batchPanels.has(panel) && panel.dataset.searchState === 'queued') return 'queued';
        if (panel.initialSearch || ['queued', 'failed'].includes(panel.dataset.searchState)) return loadInitial(panel);
        return 'reused';
    }

    function recentKeywordDeleteButton(keyword) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'icon-button'; button.append(ui.icon('x'));
        button.setAttribute('aria-label', `${keyword} 최근 검색어 삭제`); button.title = '최근 검색어 삭제';
        button.addEventListener('click', () => {
            const remaining = ui.readArray('navernews_recent_keywords').filter(item => item !== keyword);
            if (!ui.write('navernews_recent_keywords', JSON.stringify(remaining))) {
                ui.toast('최근 검색어를 삭제하지 못했습니다. 브라우저 저장 공간 설정을 확인해주세요.');
                return;
            }
            recentKeywords();
        });
        return button;
    }

    function recentKeywords() {
        const container = document.getElementById('recentKeywords');
        container.replaceChildren();
        const header = document.createElement('div');
        header.className = 'recent-keywords-header';
        header.textContent = '최근 검색어';
        container.append(header);
        ui.readArray('navernews_recent_keywords').forEach(keyword => {
            const row = document.createElement('div');
            row.className = 'recent-keyword-item';
            const button = document.createElement('button');
            button.type = 'button'; button.textContent = keyword;
            button.addEventListener('click', () => {
                container.classList.remove('show'); openSearch(keyword);
            });
            row.append(button, recentKeywordDeleteButton(keyword)); container.append(row);
        });
        const home = document.getElementById('homeRecentKeywords');
        home.replaceChildren();
        const recent = ui.readArray('navernews_recent_keywords');
        if (!recent.length) {
            const empty = document.createElement('li'); empty.className = 'empty-msg';
            empty.textContent = '최근 검색 내역이 없습니다.'; home.append(empty);
        }
        recent.forEach(keyword => {
            const row = document.createElement('li');
            row.className = 'home-recent-row';
            const button = document.createElement('button'); button.type = 'button';
            button.className = 'home-recent-search';
            const label = document.createElement('span'); label.textContent = keyword;
            button.append(label, ui.icon('arrow-up-right'));
            button.addEventListener('click', () => openSearch(keyword));
            row.append(button, recentKeywordDeleteButton(keyword)); home.append(row);
        });
    }

    window.handleSearch = async function () {
        const input = document.getElementById('keyword');
        const base = input.value.trim();
        if (!base) { ui.toast('검색어를 입력하세요.'); return; }
        const {buildQuery, phrases} = window.NewsResults;
        const keyword = buildQuery(base, phrases(document.getElementById('advInclude').value, false),
            phrases(document.getElementById('advExclude').value, true));
        document.getElementById('recentKeywords').classList.remove('show');
        document.getElementById('advancedSearchPanel').classList.remove('show');
        document.getElementById('advancedSearchToggleBtn').setAttribute('aria-expanded', 'false');
        input.value = '';
        await openSearch(keyword);
    };

    function updateTheme() {
        const dark = document.body.classList.contains('dark-mode');
        const label = dark ? '라이트 모드로 전환' : '다크 모드로 전환';
        const button = document.querySelector('.theme-btn');
        button.setAttribute('aria-label', label); button.title = label;
        button.replaceChildren(ui.icon(dark ? 'sun' : 'moon'));
        document.querySelector('.toastui-editor-defaultUI')?.classList.toggle('toastui-editor-dark', dark);
    }
    window.toggleTheme = () => { document.body.classList.toggle('dark-mode'); ui.write('theme', document.body.classList.contains('dark-mode') ? 'dark' : 'light'); updateTheme(); };
    function updateBatchStatus(state) {
        const bar = document.getElementById('batchSearchStatus');
        bar.hidden = false;
        const done = state.completed === state.total;
        const parts = [`검색 ${state.completed} / ${state.total} 처리${done ? ' 완료' : ' 중'}`];
        if (state.reused) parts.push(`기존 탭 ${state.reused}개 재사용`);
        if (state.failed.length) parts.push(`실패 ${state.failed.length}개`);
        if (state.cancelled) parts.push(`취소 ${state.cancelled}개`);
        document.getElementById('batchSearchMessage').textContent = parts.join(' · ');
        const progress = document.getElementById('batchSearchProgress');
        progress.max = Math.max(1, state.total); progress.value = state.completed;
        motion.progress(document.getElementById('batchSearchProgressFill'), state.completed / Math.max(1, state.total));
        const retry = document.getElementById('retryFailedSearchesBtn');
        retry.hidden = !done || !state.failed.length;
        retry.querySelector('span').textContent = `실패 ${state.failed.length}개 재시도`;
        document.getElementById('dismissBatchStatusBtn').hidden = !done;
    }

    /** Share one running batch so repeated clicks cannot create overlapping request queues. */
    function openMany(keywords, range = null) {
        if (batchPromise) return batchPromise;
        const unique = window.NewsSearchBatch.normalizeKeywords(keywords);
        if (!unique.length) return Promise.resolve();
        batchRunning = true;
        document.dispatchEvent(new CustomEvent('news:batch-state', { detail: { running: true } }));
        const panels = unique.map(keyword => { rememberKeyword(keyword); return ensureSearchPanel(keyword); });
        batchPanels = new Set(panels);
        if (!range) switchTab(panels[0].id);
        else switchTab('homeTab');
        batchPromise = (async () => {
            try {
                const result = await window.NewsSearchBatch.runBatch(unique, async (_, index) => {
                    const panel = panels[index];
                    if (!panel.isConnected) return 'cancelled';
                    if (range) {
                        if (panel.dataset.requestKind && panel.dataset.requestKind !== 'notification') return 'failed';
                        return window.NewsSearchCollection.collect(panel, range);
                    }
                    if (panel.dataset.searchState === 'ready') return 'reused';
                    return loadInitial(panel);
                }, updateBatchStatus);
                failedKeywords = result.failed;
                failedRange = range;
                lastBatch = result;
                return result;
            } finally {
                batchPromise = null; batchRunning = false;
                batchPanels.clear();
                document.dispatchEvent(new CustomEvent('news:batch-state', { detail: { running: false } }));
                document.querySelectorAll('.tab-pane[data-keyword]').forEach(panel => {
                    if (panel.dataset.mode === 'latest' && !panel.dataset.requestKind && panel.dataset.failedRequest !== 'more') {
                        installSentinel(panel);
                    }
                });
            }
        })();
        return batchPromise;
    }
    window.NewsSearch = { beginRequest, finishRequest, replaceResults, disconnect, openSearch, openMany, initialError,
        latest: refreshLatest, more: loadMore, onNotification: panel => refreshLatest(panel, true), resume: installSentinel };

    document.addEventListener('DOMContentLoaded', () => {
        document.body.classList.toggle('dark-mode', ui.read('theme') === 'dark');
        updateTheme();
        document.getElementById('homeLink').addEventListener('click', event => {
            event.preventDefault();
            switchTab('homeTab');
        });
        document.querySelector('.theme-btn').addEventListener('click', window.toggleTheme);
        document.getElementById('logoutForm').addEventListener('submit', event => {
            event.preventDefault();
            ui.logout();
        });
        document.getElementById('apiDetails').addEventListener('toggle', event => {
            if (event.target.open) ui.refreshStatus();
        });
        document.getElementById('searchBtn').addEventListener('click', window.handleSearch);
        for (const id of ['keyword', 'advInclude', 'advExclude']) {
            document.getElementById(id).addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) window.handleSearch(); });
        }
        document.getElementById('keyword').addEventListener('focus', () => {
            recentKeywords();
            if (ui.readArray('navernews_recent_keywords').length) document.getElementById('recentKeywords').classList.add('show');
        });
        recentKeywords();
        document.getElementById('retryFailedSearchesBtn').addEventListener('click', () => openMany(failedKeywords, failedRange));
        document.getElementById('dismissBatchStatusBtn').addEventListener('click', () => { document.getElementById('batchSearchStatus').hidden = true; });
        const filterButton = document.getElementById('advancedSearchToggleBtn');
        filterButton.addEventListener('click', () => {
            const expanded = document.getElementById('advancedSearchPanel').classList.toggle('show');
            filterButton.setAttribute('aria-expanded', String(expanded));
        });
        document.querySelector('.tabs-nav-wrapper').addEventListener('click', event => {
            const button = event.target.closest('button[data-tab]');
            if (button) switchTab(button.dataset.tab);
        });
        document.addEventListener('click', event => {
            const layout = event.target.closest('[data-layout]');
            if (layout) window.setSearchLayout(layout.dataset.layout);
            const refresh = event.target.closest('[data-search-refresh]');
            if (refresh) window.refreshSearchTab(refresh.closest('.tab-pane').id);
            if (!event.target.closest('.search-box')) {
                document.getElementById('recentKeywords').classList.remove('show');
                document.getElementById('advancedSearchPanel').classList.remove('show');
                filterButton.setAttribute('aria-expanded', 'false');
            }
        });
        document.getElementById('scrollTopBtn').addEventListener('click', () => window.scrollTo({ top: 0, behavior: motion.scrollBehavior() }));
        document.getElementById('scrollBottomBtn').addEventListener('click', () => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: motion.scrollBehavior() }));
        window.addEventListener('scroll', () => document.getElementById('scrollControls').classList.toggle('show', window.scrollY > 300), { passive: true });
    });
}());
