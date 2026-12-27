(function () {
    'use strict';
    const ui = window.NewsUI;
    const readKey = 'navernews_read_ids';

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


    function pageInfo(headers, start) {
        const [raw, total, next, more] = ['X-Raw-Count','X-Total','X-Next-Start','X-Has-More'].map(key => headers.get(key));
        if (![raw,total,next].every(v => /^\d+$/.test(v) && Number.isSafeInteger(Number(v))) ||
            !(more === '0' && Number(next) === 0 || more === '1' && Number(next) > start && Number(raw) > 0)) {
            throw new Error('페이지 응답을 확인할 수 없습니다.');
        }
        return {raw:Number(raw), total:Number(total), next:Number(next)};
    }

    function parse(html, headers, start) {
        const fragment = ui.resultsFragment(html);
        const list = fragment.querySelector('.search-results-list');
        if (headers?.has('X-Has-More')) {
            const page = pageInfo(headers, start);
            list.dataset.checked = String(start - 1 + page.raw);
            list.dataset.nextStart = String(page.next);
            list.dataset.hasMore = String(page.next > 0);
        }
        const next = Number(list.dataset.nextStart);
        if (list.dataset.hasMore === 'true' && (!Number.isSafeInteger(next) || next <= start)) {
            throw new Error('다음 페이지 위치를 확인할 수 없습니다.');
        }
        return fragment;
    }

    function buildQuery(base, include, exclude) {
        const terms = [base.trim()];
        for (const [sign, field] of [['+',include], ['-',exclude]]) {
            for (const line of field.split(/\r?\n/)) {
                if (line.trim()) terms.push(sign + JSON.stringify(line.trim()));
            }
        }
        return terms.join(' ');
    }

    // Preserve the production single-phrase include and whitespace-separated exclusions.
    function phrases(value, splitWords) {
        const terms = [];
        let term = '', quoted = false;
        const flush = () => { if (term.trim()) terms.push(term.trim()); term = ''; };
        for (let i = 0; i < value.length; i++) {
            const char = value[i];
            if (char === '\\' && /[",\\]/.test(value[i+1])) term += value[++i];
            else if (char === '"' && (quoted || !term.trim()) && (quoted || value.indexOf('"',i+1) >= 0)) quoted = !quoted;
            else if (!quoted && (char === ',' || splitWords && /\s/.test(char))) flush();
            else term += char;
        }
        flush();
        return terms.join('\n');
    }

    function update() {
        const panels = [...document.querySelectorAll('.tab-pane[data-keyword]')];
        const rows = panels.map(panel => ({panel, cards:[...panel.querySelectorAll('.news-items .news-card')]}));
        const groups = articleGroups(rows.flatMap(row => row.cards.map(card => card.dataset)));
        const ids = new Map();
        const reads = new Set(ui.readArray(readKey));
        for (const [data, group] of groups) {
            if (!ids.has(group)) ids.set(group, new Set());
            for (const id of articleAliases(data)) ids.get(group).add(id);
        }
        const shown = new Set();
        for (const {panel, cards} of rows) {
            const filters = panel.resultFilters || {};
            const local = new Set();
            let duplicates = 0;
            for (const card of cards) {
                const group = groups.get(card.dataset);
                card.articleIds = ids.get(group);
                const read = [...card.articleIds].some(id => reads.has(id));
                const clipped = filters.clipped && window.isClipped?.(card.dataset);
                card.hidden = !matchesFilters(card.dataset,filters,read,Boolean(clipped));
                if (card.hidden) continue;
                if (local.has(group) || shown.has(group) && filters.duplicates !== 'yes') {
                    duplicates++;
                    card.hidden = true;
                } else {
                    shown.add(group);
                    local.add(group);
                }
            }
            panel.hiddenDuplicates = duplicates;
            window.NewsSearchCollection.updateCount(panel);
        }
        window.NewsOverview?.update();
    }

    function active() { return document.querySelector('.tab-pane.active[data-keyword]'); }

    function syncControls() {
        const panel = active();
        const details = document.getElementById('resultFilters');
        details.hidden = !panel;
        for (const field of details.querySelectorAll('[data-filter]')) field.value = panel?.resultFilters?.[field.dataset.filter] || '';
    }

    document.addEventListener('clippings-changed', update);
    window.addEventListener('storage', event => { if (event.key === readKey || event.key === null) update(); });
    document.addEventListener('change', event => {
        const key = event.target.dataset.filter;
        const panel = active();
        if (key && panel) {
            panel.resultFilters ??= {};
            panel.resultFilters[key] = event.target.value;
            update();
        }
    });
    function recordRead(event) {
        const card = event.target.closest('.news-card a[href]')?.closest('.news-card');
        if (!card) return;
        const ids = new Set(ui.readArray(readKey));
        for (const id of card.articleIds || articleAliases(card.dataset)) ids.add(id);
        ui.write(readKey, JSON.stringify([...ids].slice(-10000)));
        update();
    }
    document.addEventListener('click', recordRead);
    document.addEventListener('auxclick', recordRead);
    function mergeCards(list, added) {
        const timestamp = card => {
            const time = Date.parse(card.dataset.pubdate);
            return Number.isFinite(time) ? time : -Infinity;
        };
        const cards = [...list.querySelectorAll('.news-card'), ...added];
        list.append(...cards.sort((a,b) => timestamp(b) - timestamp(a)));
    }
    window.NewsResults = {mergeCards, parse, pageInfo, buildQuery, phrases, articleGroups, matchesFilters, update, syncControls};
}());
