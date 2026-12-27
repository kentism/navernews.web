(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./clipping_document.js'), require('./clipping_copy_formatter.js'));
    } else {
        root.ClippingReview = factory(root.ClippingDocument, root.ClippingCopyFormatter, root);
    }
}(typeof window !== 'undefined' ? window : {}, function (doc, formatter, env) {
    'use strict';
    const labels = { source: '매체 누락', title: '제목 누락', date: '날짜 누락 또는 오류', url: 'URL 누락 또는 오류' };

    function monthDay(match) {
        if (!match) return '';
        const month = Number(match[1]), day = Number(match[2]);
        const max = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
        return day > 0 && day <= max ? `${match[1].padStart(2, '0')}.${match[2].padStart(2, '0')}.` : '';
    }

    // Keep original Markdown line numbers. Only a standalone URL directly after an article belongs to it.
    function parse(text) {
        const lines = String(text ?? '').split(/\r?\n/);
        const entries = [], issues = [], seen = new Map();
        for (let i = 0; i < lines.length; i++) {
            if (!lines[i].includes('▷')) continue;
            const heading = formatter.formatClippingText(lines[i]);
            if (!heading.startsWith('▷')) continue;
            const line = i + 1;
            const suffix = heading.match(/\((\d{1,2})\.(\d{1,2})\.?\)$/);
            const body = heading.slice(1, suffix?.index).trim();
            const colon = body.search(/[:：]/);
            const source = colon < 0 ? '' : body.slice(0, colon).trim();
            const title = body.slice(colon + 1).trim();
            let next = i + 1;
            while (next < lines.length && !lines[next].trim()) next++;
            const url = doc.normalizeUrl(doc.extractStandaloneUrl(lines[next]));
            const entry = { line, title, source: source === '출처 미상' ? '' : source, date: monthDay(suffix), url };
            entries.push(entry);
            for (const code of Object.keys(labels)) {
                if (!entry[code]) issues.push({ line, title, code });
            }
            if (url && seen.has(url)) issues.push({ line, title, code: 'duplicate', firstLine: seen.get(url) });
            else if (url) seen.set(url, line);
        }
        return { entries, issues };
    }

    function locate(text, line) {
        if (text !== env.getClippingText()) {
            env.NewsUI.toast('초안이 바뀌었습니다. 다시 검사한 뒤 줄을 찾아주세요.');
            return false;
        }
        const lines = text.split('\n');
        if (!Number.isInteger(line) || line < 1 || line > lines.length) return false;
        const end = lines.slice(0, line).join('\n').length;
        const area = env.document.getElementById('clippingTextArea');
        if (area) {
            area.focus();
            area.setSelectionRange(end - lines[line - 1].length, end);
            area.scrollIntoView({ block: 'center' });
            return true;
        }
        // Formatted text can span nodes. Select the marker only when its order is unambiguous.
        const editable = [...env.document.querySelectorAll('#editor [contenteditable="true"]')]
            .find(node => node.getClientRects().length);
        if (editable) {
            const start = end - lines[line - 1].length;
            const index = text.slice(0, start).split('▷').length - 1;
            const walker = env.document.createTreeWalker(editable, env.NodeFilter.SHOW_TEXT);
            const marks = [];
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                for (const match of node.data.matchAll(/▷/g)) marks.push({ node, offset: match.index });
            }
            if (marks[index] && marks.length === text.split('▷').length - 1) {
                const { node, offset } = marks[index];
                const range = env.document.createRange();
                range.setStart(node, offset);
                range.setEnd(node, offset + 1);
                const selection = env.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                const pane = node.parentElement.closest('.toastui-editor-ww-container, .toastui-editor-md-container');
                if (pane) pane.scrollTop += range.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2;
                (pane || node.parentElement).scrollIntoView({ block: 'center' });
                return true;
            }
        }
        env.NewsUI.toast('편집기 위치를 확인할 수 없습니다. 브라우저 찾기에서 기사 제목을 검색해주세요.');
        return false;
    }

    function review() {
        const text = env.getClippingText();
        const { entries, issues } = parse(text);
        const document = env.document;
        const list = document.getElementById('clippingReviewItems');
        const grouped = new Map();
        for (const issue of issues) {
            if (!grouped.has(issue.line)) grouped.set(issue.line, { title: issue.title, reasons: [] });
            grouped.get(issue.line).reasons.push(issue.code === 'duplicate' ?
                `URL 중복(${issue.firstLine}행과 동일)` : labels[issue.code]);
        }
        list.replaceChildren();
        for (const [line, { title, reasons }] of grouped) {
            const row = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = title || '제목 없음';
            const reason = document.createElement('small');
            reason.textContent = reasons.join(' · ');
            const find = document.createElement('button');
            find.type = 'button';
            find.className = 'btn-small';
            find.textContent = `${line}행 찾기`;
            find.addEventListener('click', () => locate(text, line));
            row.append(find, label, reason);
            list.append(row);
        }
        document.getElementById('clippingReview').hidden = false;
        document.getElementById('clippingReviewBtn').setAttribute('aria-expanded', 'true');
        document.getElementById('clippingReviewSummary').textContent = !entries.length ?
            '▷로 시작하는 기사를 찾지 못했습니다.' : grouped.size ?
                `기사 ${entries.length}건 중 ${grouped.size}건을 확인해주세요.` :
                `기사 ${entries.length}건에서 누락된 항목이나 중복 URL을 찾지 못했습니다.`;
    }

    env?.document.addEventListener('click', event => {
        if (event.target.closest('#clippingReviewBtn')) review();
        if (event.target.closest('#closeClippingReviewBtn')) {
            env.document.getElementById('clippingReview').hidden = true;
            env.document.getElementById('clippingReviewItems').replaceChildren();
            const button = env.document.getElementById('clippingReviewBtn');
            button.setAttribute('aria-expanded', 'false');
            button.focus();
        }
    });
    return { parse, locate };
}));
