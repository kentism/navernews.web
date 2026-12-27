(function (root, factory) {
    const formatter = factory(typeof module === 'object' && module.exports
        ? require('./clipping_document.js') : root.ClippingDocument);

    if (typeof module === 'object' && module.exports) {
        module.exports = formatter;
    }
    if (root) {
        root.ClippingCopyFormatter = formatter;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (doc) {
    'use strict';
    const { compactArticleSpacing, extractStandaloneUrl } = doc;

    /**
     * Converts editor Markdown into the plain-text format used for clipboard output.
     * Stored editor content is not changed.
     */
    function formatClippingText(text, options = {}) {
        const includeUrls = options.includeUrls !== false;
        const lines = compactArticleSpacing(String(text || '')).split('\n');

        return lines
            .map(line => formatLine(line, includeUrls))
            .filter(line => line !== null)
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function formatLine(line, includeUrls) {
        const standaloneUrl = extractStandaloneUrl(line);
        if (standaloneUrl) {
            return includeUrls ? standaloneUrl : null;
        }

        return stripMarkdownPresentation(line);
    }

    function stripMarkdownPresentation(line) {
        return String(line || '')
            .replace(/<(https?:\/\/[^>\s]+)>/gi, '$1')
            .replace(/^(#{1,6})\s+/, '')
            .replace(/(\*\*|__)(.+?)\1/g, '$2')
            .replace(/~~(.+?)~~/g, '$1')
            .replace(/(^|[\s(])(\*|_)([^*_]+)\2(?=$|[\s).,!?:;])/g, '$1$3')
            .replace(/\\([\\`*_[\]{}()#+\-.!>])/g, '$1');
    }

    return {
        formatClippingText,
        extractStandaloneUrl
    };
}));
