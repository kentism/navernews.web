(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.ClippingDocument = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const categories = ['위원회 관련', '방송·통신 관련', '유관기관 관련', '기타'];
    const emptyText = categories.map(category => `■ ${category}\n\n`).join('');
    const isHeader = line => /^\s*(?:\*\*)?■/.test(line);

    function extractStandaloneUrl(line) {
        const trimmed = String(line || '').trim();
        const markdown = trimmed.match(/^\[[^\]]*\]\((.*)\)$/);
        const url = (markdown ? markdown[1].trim() : trimmed).replace(/^<|>$/g, '');
        return /^https?:\/\/\S+$/i.test(url) ? url : '';
    }

    /** Remove spacer lines inside clipping entries, not between notes or sections. */
    function compactArticleSpacing(text) {
        const lines = [];
        let previous = '';
        let blanks = 0;
        for (const line of text.split(/\r?\n/)) {
            if (!line.trim()) {
                lines.push(line);
                blanks++;
                continue;
            }
            const kind = isHeader(line) ? 'header' : /^\s*(?:\*\*)?▷/.test(line) ? 'title' :
                extractStandaloneUrl(line) ? 'url' : 'note';
            if ((kind === 'title' && ['header', 'title', 'url'].includes(previous)) ||
                (kind === 'url' && previous === 'title')) {
                lines.length -= blanks;
            } else if (kind === 'header' && previous === 'url' && blanks > 1) {
                lines.length -= blanks - 1;
            }
            lines.push(line);
            previous = kind;
            blanks = 0;
        }
        return lines.join('\n');
    }

    function normalizeUrl(value) {
        try {
            const url = new URL(String(value || '').trim());
            if (!['https:', 'http:'].includes(url.protocol)) return '';
            for (const key of [...url.searchParams.keys()]) {
                if (key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key);
            }
            return url.toString();
        } catch (_) { return ''; }
    }
    function buildEntry(item) {
        const date = new Date(item.pubDate || '');
        let suffix = '';
        if (!Number.isNaN(date.getTime())) {
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit'
            }).formatToParts(date);
            suffix = ` (${parts.find(part => part.type === 'month').value}.${parts.find(part => part.type === 'day').value}.)`;
        }
        const title = String(item.title || '').replace(/[\r\n]+/g, ' ');
        const source = String(item.source || '출처 미상').replace(/[\r\n]+/g, ' ');
        return `▷ ${source} : ${title}${suffix}\n<${normalizeUrl(item.originalLink || item.link)}>`;
    }
    /** Append a batch in one editor update, preserving other sections and article order. */
    function insertArticles(currentText, articles, category) {
        const target = categories.includes(category) ? category : '기타';
        const text = currentText || emptyText;
        const lines = text.split(/\r?\n/);
        const urls = new Set();
        for (const line of lines) {
            const url = extractStandaloneUrl(line);
            if (url) urls.add(normalizeUrl(url));
        }
        const entries = [];
        for (const item of articles) {
            const url = normalizeUrl(item.originalLink || item.link);
            if (!url || urls.has(url)) continue;
            urls.add(url);
            entries.push(buildEntry(item));
        }
        if (!entries.length) return { text, added: 0 };
        const header = lines.findIndex(line => isHeader(line) && line.includes(target));
        const block = entries.join('\n');
        if (header === -1) {
            const updated = `${text.trimEnd()}\n\n■ ${target}\n${block}\n`;
            return { text: compactArticleSpacing(updated), added: entries.length };
        }
        let end = header + 1;
        while (end < lines.length && !isHeader(lines[end])) end++;
        while (end > header + 1 && !lines[end - 1].trim()) end--;
        lines.splice(end, 0, block);
        return { text: compactArticleSpacing(lines.join('\n')), added: entries.length };
    }
    return { categories, emptyText, normalizeUrl, extractStandaloneUrl, compactArticleSpacing, buildEntry, insertArticles };
}));
