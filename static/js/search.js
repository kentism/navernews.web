const searches = new Map();
const readKey = 'navernews_read_ids';
const defaultsKey = 'navernews_default_keywords';
let readIds = new Set(storedKeywords(readKey));

function buildQuery(base, include, exclude) {
    const terms = [base.trim()];
    for (const [sign, field] of [['+', include], ['-', exclude]]) {
        for (const line of field.split(/\r?\n/)) {
            if (line.trim()) terms.push(sign + JSON.stringify(line.trim()));
        }
    }
    return terms.join(' ').trim();
}

function defaultKeywords() {
    if (localStorage.getItem(defaultsKey) === null) {
        return ['방송미디어통신심의위원회', '방송미디어통신위원회', '과방위'];
    }
    return storedKeywords(defaultsKey);
}

function saveDefaults(keywords) {
    const values = [...new Set(keywords.map(k => k.trim()).filter(Boolean))];
    localStorage.setItem(defaultsKey, JSON.stringify(values));
}

function action(text, fn) {
    const button = element('button', 'btn-small', text);
    button.type = 'button';
    button.addEventListener('click', fn);
    return button;
}

function initSearchTools() {
    const list = document.getElementById('defaultKeywords');
    function addRow(value) {
        const row = element('div', 'default-row');
        const input = element('input');
        input.value = value;
        input.maxLength = 512;
        input.setAttribute('aria-label', '시작 검색어');
        row.append(input, action('위로', () => row.previousElementSibling?.before(row)),
            action('아래로', () => row.nextElementSibling?.after(row)),
            action('삭제', () => row.remove()));
        list.append(row);
        return input;
    }
    defaultKeywords().forEach(addRow);
    document.getElementById('addDefault').addEventListener('click', () => addRow('').focus());
    document.getElementById('saveDefaults').addEventListener('click', () => {
        saveDefaults([...list.querySelectorAll('input')].map(input => input.value));
        list.replaceChildren();
        defaultKeywords().forEach(addRow);
        showToast('시작 검색어를 저장했습니다.');
    });
    document.addEventListener('clippings-changed', renderSearches);
    window.addEventListener('storage', event => {
        if (event.key === readKey || event.key === null) {
            readIds = new Set(storedKeywords(readKey));
            renderSearches();
        }
    });
}

function pageInfo(headers, start) {
    const [raw, total, next, more] = ['X-Raw-Count', 'X-Total', 'X-Next-Start', 'X-Has-More']
        .map(key => headers.get(key));
    if (![raw, total, next].every(v => /^\d+$/.test(v) && Number.isSafeInteger(Number(v))) ||
        !(more === '0' && Number(next) === 0 || more === '1' && Number(next) > start && Number(raw) > 0)) {
        throw new Error(apiMessages.get('upstream'));
    }
    return {raw: Number(raw), total: Number(total), next: Number(next)};
}

async function requestResults(keyword, start, refresh = false, signal) {
    const body = new FormData();
    body.append('keyword', keyword);
    body.append('start', start);
    if (refresh) body.append('refresh', 'true');
    try {
        const response = await apiRequest('/search-results', {method: 'POST', body, signal});
        const results = safeFragment(await response.text(), 'search');
        if (!results.querySelector('.news-card, .empty-state')) throw new Error(apiMessages.get('upstream'));
        if (response.headers.has('X-Has-More')) results.page = pageInfo(response.headers, start);
        return results;
    } finally {
        if (!signal?.aborted) refreshStatus();
    }
}

function beginRequest(state) {
    cancelRequest(state);
    state.controller = new AbortController();
    return state.controller.signal;
}

function cancelRequest(state) {
    state.controller?.abort();
    state.controller = null;
    state.observer?.disconnect();
    state.observer = null;
    clearTimeout(state.autoTimer);
}

function articleAliases(data) {
    return [...new Set([data.articleId, ...(data.aliases || '').split(',')].filter(Boolean))];
}

// Union aliases before choosing owners. A later page can bridge two earlier groups.
function articleGroups(rows) {
    const parents = new Map();
    const owners = new Map();
    function root(row) {
        while (parents.has(row)) {
            const next = parents.get(row);
            if (parents.has(next)) parents.set(row, parents.get(next));
            row = next;
        }
        return row;
    }
    for (const row of rows) {
        for (const alias of articleAliases(row)) {
            if (owners.has(alias)) {
                const a = root(row), b = root(owners.get(alias));
                if (a !== b) parents.set(a, b);
            } else owners.set(alias, row);
        }
    }
    const groups = new Map(), first = new Map();
    for (const row of rows) {
        const key = root(row);
        if (!first.has(key)) first.set(key, row);
        groups.set(row, first.get(key));
    }
    return groups;
}

function markRead(ids, read) {
    readIds = new Set(storedKeywords(readKey));
    for (const id of ids) {
        if (read) readIds.add(id);
        else readIds.delete(id);
    }
    localStorage.setItem(readKey, JSON.stringify([...readIds].slice(-10000)));
    renderSearches();
}

function matchesFilters(data, filters, read, clipped) {
    if (filters.source && filters.source !== data.source) return false;
    if (filters.read && read !== (filters.read === 'yes')) return false;
    if (filters.clipped && clipped !== (filters.clipped === 'yes')) return false;
    if (filters.from || filters.to) {
        const time = Date.parse(data.pubdate);
        if (!Number.isFinite(time)) return false;
        const day = new Date(time + 9 * 3600000).toISOString().slice(0, 10);
        if (filters.from && day < filters.from || filters.to && day > filters.to) return false;
    }
    return true;
}

function createSearchState(panel) {
    const area = panel.querySelector('.search-panel-content');
    const controls = element('div', 'search-filters');
    const state = {
        panel, cards: [], next: 1, received: 0, filters: {}, watch: element('div'),
        list: element('div', 'search-results-list'), summary: element('p', 'result-summary'),
        notice: element('p', 'search-notice'), more: action('더 보기', () => loadPage(state, state.retry || 'page'))
    };
    state.notice.setAttribute('role', 'status');
    for (const [key, label, choices] of [
        ['from','시작일'], ['to','종료일'], ['source','언론사',[]],
        ['read','읽음 상태',['읽음','안 읽음']], ['clipped','클립 상태',['클립함','미클립']],
        ['duplicates','다른 탭 중복',['표시','숨김']]
    ]) {
        const field = element('label', '', label);
        const input = element(choices ? 'select' : 'input');
        if (choices) {
            if (key !== 'duplicates') input.add(new Option('전체',''));
            for (const [i, name] of choices.entries()) input.add(new Option(name, i ? 'no' : 'yes'));
            if (key === 'duplicates') input.value = 'no';
            if (key === 'source') state.source = input;
        } else input.type = 'date';
        input.addEventListener('change', () => {
            state.filters[key] = input.value;
            renderSearches();
        });
        field.append(input);
        controls.append(field);
    }
    controls.append(action('필터 초기화', () => {
        state.filters = {};
        controls.querySelectorAll('input,select').forEach(field => {
            field.value = field.options?.[0]?.value === 'yes' ? 'no' : '';
        });
        renderSearches();
    }));
    area.replaceChildren(element('h2','query-label',panel.dataset.keyword), state.watch, controls,
        element('small','','날짜(한국 시간)·언론사·읽음·클립 필터와 최신순 정렬은 받은 범위에만 적용됩니다.'),
        state.summary, state.list, state.notice, state.more);
    searches.set(panel.id, state);
    return state;
}

function prepareCard(card) {
    const toggle = action('읽음 표시', () => markRead(card.groupIds, !card.read));
    card.readButton = toggle;
    card.querySelector('.news-actions').append(toggle);
    function onOpen(event) {
        if (event.target.closest('a[href]')) markRead(card.groupIds, true);
    }
    card.addEventListener('click', onOpen);
    card.addEventListener('auxclick', onOpen);
    card.time = Date.parse(card.dataset.pubdate) || 0;
}

function renderSearches() {
    const cards = [...searches.values()].flatMap(state => state.cards);
    const groups = articleGroups(cards.map(card => card.dataset));
    const ids = new Map();
    for (const [data, group] of groups) {
        if (!ids.has(group)) ids.set(group, new Set());
        articleAliases(data).forEach(id => ids.get(group).add(id));
    }
    const shown = new Set();
    for (const state of searches.values()) {
        const local = new Set();
        let visible = 0, duplicates = 0;
        for (const card of state.cards) {
            const group = groups.get(card.dataset);
            card.groupIds = ids.get(group);
            card.read = [...card.groupIds].some(id => readIds.has(id));
            card.readButton.textContent = card.read ? '안 읽음 표시' : '읽음 표시';
            card.classList.toggle('is-read', card.read);
            const clipped = Boolean(window.isClipped?.(card.dataset));
            const trigger = card.querySelector('.btn-clip-trigger');
            if (trigger) trigger.textContent = clipped ? '✓ 클립함' : '클립';
            card.hidden = !matchesFilters(card.dataset, state.filters, card.read, clipped);
            if (card.hidden) continue;
            if (local.has(group) || shown.has(group) && state.filters.duplicates !== 'yes') {
                card.hidden = true;
                duplicates++;
                continue;
            }
            shown.add(group);
            local.add(group);
            visible++;
        }
        state.visible = visible;
        const {from, to} = state.filters;
        const counts = '원본 ' + state.received + ' / ' + state.total + '건 · 표시 ' + visible + '건 · 중복 제외 ' + duplicates + '건';
        state.summary.textContent = from && to && from > to ? '시작일과 종료일을 확인하세요.' :
            state.total === undefined ? '' : counts + (visible ? '' : state.received ?
                ' · 받은 범위에 표시할 기사가 없습니다.' : ' · 검색 결과가 없습니다.');
    }
    window.renderWork?.();
}

async function refreshSearchTab(id, refresh = true) {
    const panel = document.getElementById(id);
    if (!panel) return;
    const state = searches.get(id) || createSearchState(panel);
    return loadPage(state, refresh ? 'refresh' : 'initial');
}

async function loadPage(state, mode) {
    const append = mode === 'page';
    if (append && (!state.next || state.controller)) return;
    const start = append ? state.next : 1;
    const signal = beginRequest(state);
    state.notice.textContent = '기사를 불러오는 중…';
    state.more.disabled = true;
    try {
        const fragment = await requestResults(state.panel.dataset.keyword, start,
            mode === 'refresh', signal);
        if (signal.aborted || !state.panel.isConnected) return;
        const cards = [...fragment.querySelectorAll('.news-card')];
        const page = fragment.page;
        if (!page) throw new Error(apiMessages.get('upstream'));
        cards.forEach(prepareCard);
        if (!append) {
            const watch = fragment.querySelector('.watch-toggle-container');
            if (watch) state.watch.replaceChildren(watch);
            renderActiveAlerts();
            state.cards = [];
            state.received = 0;
        }
        state.paged = append;
        state.received += page.raw;
        state.next = page.next;
        state.total = page.total;
        state.cards.push(...cards);
        state.cards.sort((a,b) => b.time - a.time);
        state.list.replaceChildren(...state.cards);
        const sources = new Set(state.cards.map(card => card.dataset.source).filter(Boolean));
        if (state.filters.source) sources.add(state.filters.source);
        state.source.replaceChildren(new Option('전체',''));
        for (const source of [...sources].sort()) state.source.add(new Option(source,source));
        state.source.value = state.filters.source || '';
        renderSearches();
        state.retry = null;
        state.more.hidden = !page.next;
        state.more.textContent = '더 보기';
        state.notice.textContent = !page.next ? '받을 수 있는 마지막 결과입니다.' :
            !cards.length ? '이번 범위에는 조건에 맞는 기사가 없습니다. 다음 범위를 확인하세요.' : '';
        // Never burn through empty or duplicate-only pages in the background.
        if (page.next && cards.some(card => !card.hidden) && window.IntersectionObserver) {
            const observer = new IntersectionObserver(entries => {
                if (state.observer === observer && !signal.aborted && entries.some(entry => entry.isIntersecting)) {
                    loadPage(state, 'page');
                }
            }, {rootMargin:'200px'});
            state.observer = observer;
            observer.observe(state.more);
        }
    } catch (error) {
        if (signal.aborted) return;
        state.notice.textContent = '검색 실패 · ' + error.message;
        state.more.hidden = false;
        state.more.textContent = '다시 시도';
        state.retry = mode;
    } finally {
        if (!signal.aborted) {
            state.more.disabled = false;
            state.controller = null;
        }
    }
}
