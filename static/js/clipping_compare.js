(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./clipping_review.js'));
    else factory(root.ClippingReview, root);
}(typeof window !== 'undefined' ? window : {}, function (review, env) {
    'use strict';

    function byUrl(text) {
        const { entries } = review.parse(text);
        const groups = new Map(), missing = [];
        for (const entry of entries) {
            if (!entry.url) { missing.push(entry.line); continue; }
            if (!groups.has(entry.url)) groups.set(entry.url, []);
            groups.get(entry.url).push(entry);
        }
        return { groups, missing, count: entries.length, repeated: entries.length - missing.length - groups.size };
    }

    // Compare title sets for each URL, keeping every original row for display.
    function changedTitles(before, after) {
        const previous = new Set(before.map(entry => entry.title));
        const current = new Set(after.map(entry => entry.title));
        return previous.size !== current.size || after.some(entry => !previous.has(entry.title));
    }

    function compare(previousText, currentText) {
        const previous = byUrl(previousText);
        if (!previous.count) return { error: '이전 파일에서 ▷로 시작하는 기사를 찾지 못했습니다. 클리핑 TXT 파일을 선택해주세요.' };
        if (!previous.groups.size) return { error: '이전 파일에 유효한 기사 URL이 없습니다. URL을 포함해 저장한 TXT 파일을 선택해주세요.' };
        const current = byUrl(currentText);
        if (current.count && !current.groups.size) return { error: '현재 초안에 유효한 기사 URL이 없습니다. 마감 검사에서 주소를 확인해주세요.' };
        const warnings = [];
        for (const [label, data] of [['이전 파일', previous], ['현재 초안', current]]) {
            if (data.missing.length) {
                const lines = data.missing.slice(0, 5).join(', ') + (data.missing.length > 5 ? '행 외' : '행');
                warnings.push(`${label}에서 URL이 없거나 잘못된 ${data.missing.length}건(${lines})을 제외했습니다.`);
            }
            if (data.repeated) warnings.push(`${label}에서 중복된 URL ${data.repeated}건을 같은 주소로 묶었습니다.`);
        }
        if (!current.count) warnings.push('현재 초안에서 ▷로 시작하는 기사를 찾지 못해 이전 파일의 모든 기사를 빠진 항목으로 표시합니다.');
        const added = [], removed = [], changed = [];
        for (const [url, after] of current.groups) {
            const before = previous.groups.get(url);
            if (!before) added.push({ url, before: [], after });
            else if (changedTitles(before, after)) changed.push({ url, before, after });
        }
        for (const [url, before] of previous.groups) {
            if (!current.groups.has(url)) removed.push({ url, before, after: [] });
        }
        return { changed, added, removed, warnings, previousCount: previous.groups.size, currentCount: current.groups.size };
    }

    function showGroup(container, label, groups) {
        if (!groups.length) return;
        const document = env.document;
        const heading = document.createElement('h3');
        heading.textContent = `${label} ${groups.length}건`;
        const list = document.createElement('ul');
        for (const { url, before, after } of groups) {
            const row = document.createElement('li');
            for (const [where, entries] of [['이전', before], ['현재', after]]) {
                for (const entry of entries) {
                    const title = document.createElement('p');
                    title.textContent = `${where} ${entry.line}행 · ${entry.source || '매체 미상'} · ${entry.title || '제목 없음'}`;
                    row.append(title);
                }
            }
            const address = document.createElement('small');
            address.textContent = url;
            row.append(address);
            list.append(row);
        }
        container.append(heading, list);
    }

    let generation = 0;
    function reset() {
        generation++;
        const document = env.document;
        const file = document.getElementById('clippingCompareFile').files[0];
        document.getElementById('clippingCompareReset').hidden = !file;
        document.getElementById('clippingCompareBtn').disabled = false;
        document.getElementById('clippingCompareResults').replaceChildren();
        const status = document.getElementById('clippingCompareStatus');
        status.classList.remove('status-warning');
        status.textContent = '';
        return file;
    }

    async function run() {
        const document = env.document;
        const file = reset();
        const id = generation;
        const status = document.getElementById('clippingCompareStatus');
        const button = document.getElementById('clippingCompareBtn');
        const output = document.getElementById('clippingCompareResults');
        function warn(message) {
            status.classList.add('status-warning');
            status.textContent = message;
        }
        if (!file || !/\.txt$/i.test(file.name)) return warn('이전 클리핑 TXT 파일을 선택해주세요.');
        button.disabled = true;
        status.textContent = '파일을 읽는 중입니다.';
        try {
            const bytes = await file.arrayBuffer();
            if (id !== generation) return;
            const previous = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            const result = compare(previous, env.getClippingText());
            if (result.error) return warn(result.error);
            const { added, removed, changed, warnings, previousCount, currentCount } = result;
            const summary = `URL 기준 · 이전 ${previousCount}건, 현재 ${currentCount}건 · 제목 변경 ${changed.length}건 · 추가 ${added.length}건 · 빠짐 ${removed.length}건`;
            if (warnings.length) warn(`${summary}. ${warnings.join(' ')}`);
            else status.textContent = summary;
            showGroup(output, '같은 URL에서 제목 변경', changed);
            showGroup(output, '현재 초안에만 있음', added);
            showGroup(output, '이전 파일에만 있음', removed);
        } catch (_) {
            if (id === generation) warn('이전 파일을 읽을 수 없습니다. UTF-8로 저장한 클리핑 TXT 파일인지 확인해주세요.');
        } finally {
            if (id === generation) button.disabled = false;
        }
    }

    env?.document.addEventListener('change', event => {
        if (event.target.id === 'clippingCompareFile') reset();
    });
    env?.document.addEventListener('click', event => {
        if (event.target.closest('#clippingCompareBtn')) return run();
        if (event.target.closest('#clippingCompareReset')) {
            const input = env.document.getElementById('clippingCompareFile');
            input.value = '';
            reset();
            input.focus();
        }
    });

    return { compare };
}));
