(function () {
    'use strict';
    const element = name => document.getElementById('assistantCompare' + name);
    const changed = '초안이 바뀌었습니다. 전송할 제목을 다시 확인해주세요.';
    const urlPattern = /[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:|\/\/[\p{L}\p{N}_.-]+\/|(?:[a-z0-9-]+\.)+[a-z]{2,63}(?=[/:?#\s]|$)/iu;
    let current = null;

    function reset(message = '') {
        if (current?.request) {
            clearTimeout(current.timer);
            current.request.abort();
        }
        current = null;
        if (!element('Panel')) return;
        element('Btn').disabled = false;
        element('Btn').setAttribute('aria-expanded', String(Boolean(message)));
        element('Panel').hidden = !message;
        element('Status').textContent = message;
        element('Preview').hidden = element('Results').hidden = true;
        element('Consent').checked = false;
        element('Send').disabled = true;
        element('Titles').replaceChildren();
        element('Pairs').replaceChildren();
    }

    function unchanged(view) {
        if (!view || current !== view) return false;
        if (view.panel === element('Panel') && view.text === window.getClippingText()) return true;
        reset(changed);
        return false;
    }

    function preview() {
        if (current?.request) return;
        const text = window.getClippingText();
        const { entries } = window.ClippingReview.parse(text);
        if (entries.length < 2 || entries.length > 50) {
            reset('제목 대조는 기사 2~50건에 사용할 수 있습니다.');
            return;
        }
        for (const { title, line } of entries) {
            if (!title.trim() || Array.from(title).length > 400 || urlPattern.test(title) ||
                    /(?! )[\p{C}\p{Z}]/u.test(title)) {
                reset(`초안 ${line}행의 제목을 확인해주세요. URL 없이 1~400자로 작성해야 합니다.`);
                return;
            }
        }
        reset(`전송 전 확인 · 제목 ${entries.length}건`);
        current = { panel: element('Panel'), text, entries };
        for (const { title } of entries) {
            const row = document.createElement('li');
            row.textContent = title;
            element('Titles').append(row);
        }
        element('Preview').hidden = false;
        element('Titles').scrollTop = 0;
    }

    function side(view, number, quote) {
        const entry = view.entries[number - 1];
        const box = document.createElement('div');
        const links = document.createElement('div');
        links.className = 'compare-links';
        const label = document.createElement('strong');
        label.textContent = `${number}번 제목`;
        const locate = document.createElement('button');
        locate.className = 'btn-small';
        locate.type = 'button';
        locate.textContent = '초안에서 찾기';
        locate.addEventListener('click', () => {
            if (unchanged(view)) window.ClippingReview.locate(view.text, entry.line);
        });
        links.append(label, locate);
        // Only use the local parser's HTTP(S) link. Provider output never creates a URL.
        if (/^https?:\/\//i.test(entry.url)) {
            const link = document.createElement('a');
            link.className = 'btn-small';
            link.href = entry.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = '원문 보기';
            link.addEventListener('click', event => { if (!unchanged(view)) event.preventDefault(); });
            links.append(link);
        }
        const title = document.createElement('div');
        title.className = 'compare-title';
        const offset = entry.title.indexOf(quote);
        const mark = document.createElement('mark');
        mark.textContent = quote;
        title.append(entry.title.slice(0, offset), mark, entry.title.slice(offset + quote.length));
        box.append(links, title);
        return box;
    }

    function showPairs(view, data) {
        if (!Array.isArray(data?.pairs)) throw new Error('Invalid pairs');
        const seen = new Set();
        function valid(number, quote) {
            return Number.isInteger(number) && typeof quote === 'string' && quote.trim() &&
                view.entries[number - 1]?.title.includes(quote);
        }
        const rows = data.pairs.map(pair => {
            if (!valid(pair.left, pair.left_quote) || !valid(pair.right, pair.right_quote) ||
                    pair.left_quote.trim() === pair.right_quote.trim() ||
                    view.entries[pair.left - 1].title === view.entries[pair.right - 1].title) {
                throw new Error('Invalid citation');
            }
            const key = [pair.left, pair.right].sort().join(',');
            if (seen.has(key)) throw new Error('Duplicate pair');
            seen.add(key);
            const row = document.createElement('div');
            row.className = 'compare-pair';
            row.append(side(view, pair.left, pair.left_quote), side(view, pair.right, pair.right_quote));
            return row;
        });
        element('Pairs').replaceChildren(...rows);
        element('Status').textContent = rows.length ? `표현을 확인할 제목 ${rows.length}쌍` : '대조할 표현을 찾지 못했습니다.';
        element('Results').hidden = false;
    }

    async function send() {
        const view = current;
        if (!view || view.request || element('Preview').hidden || !element('Consent').checked || !unchanged(view)) return;
        element('Consent').checked = false;
        element('Btn').disabled = element('Send').disabled = true;
        element('Preview').hidden = true;
        element('Status').textContent = '제목을 대조하고 있습니다. 최대 35초 걸립니다.';
        view.request = new AbortController();
        view.timer = setTimeout(() => {
            if (current === view) reset('35초가 지나 대기를 중단했습니다. 제목을 확인한 뒤 다시 시도해주세요.');
        }, 35000);
        try {
            const response = await window.NewsUI.request('/api/assistant/compare', {
                method: 'POST', signal: view.request.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ titles: view.entries.map(entry => entry.title), consent: true })
            });
            const data = await response.json();
            if (unchanged(view)) showPairs(view, data);
        } catch (error) {
            if (unchanged(view)) reset(error.status === 401 ? '다시 로그인한 뒤 제목을 확인해주세요.' :
                '제목 대조 결과를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.');
        } finally {
            clearTimeout(view.timer);
            view.request = null;
            if (current === view) element('Btn').disabled = false;
        }
    }

    // The clipping editor and this panel are loaded after the page scripts.
    document.addEventListener('click', event => {
        if (event.target.closest('#assistantCompareBtn')) preview();
        else if (event.target.closest('#assistantCompareSend')) send();
        else if (event.target.closest('#assistantCompareClose')) {
            reset();
            element('Btn').focus();
        } else if (current) unchanged(current);
    });
    document.addEventListener('change', event => {
        if (event.target === element('Consent') && unchanged(current)) element('Send').disabled = !event.target.checked;
    });
    document.addEventListener('input', event => {
        if (current && event.target.closest('#editor')) reset(changed);
    }, true);
    for (const event of ['focus', 'storage', 'pageshow']) {
        window.addEventListener(event, () => { if (current) unchanged(current); });
    }
    window.addEventListener('pagehide', () => { if (current) reset(); });
}());
