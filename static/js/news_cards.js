(function (root) {
    'use strict';
    const { document } = root;

    function highlight(node, text, term) {
        if (!term) { node.textContent = text; return; }
        const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        let start = 0;
        for (const match of text.matchAll(pattern)) {
            const mark = document.createElement('mark');
            mark.textContent = match[0];
            node.append(text.slice(start, match.index), mark);
            start = match.index + match[0].length;
        }
        node.append(text.slice(start));
    }

    function setLink(anchor, value) {
        if (!root.NewsUI.safeUrl(value)) { anchor.remove(); return; }
        anchor.href = value;
    }

    function create(item, term) {
        const card = document.getElementById('newsCardTemplate').content.firstElementChild.cloneNode(true);
        Object.assign(card.dataset, { articleId: item.article_id || '', aliases: (item.aliases || []).join(','),
            title: item.title, link: root.NewsUI.safeUrl(item.link), originallink: root.NewsUI.safeUrl(item.originallink),
            source: item.source, pubdate: item.pubDate, domain: item.domain });
        card.querySelector('.news-source').textContent = item.source;
        const date = card.querySelector('.news-date');
        date.title = item.formatted_pubdate;
        date.textContent = item.time_ago;
        highlight(card.querySelector('.news-title'), item.title, term);
        highlight(card.querySelector('.news-desc'), item.description, term);
        setLink(card.querySelector('[data-news-link]'), item.link);
        setLink(card.querySelector('[data-original-link]'), item.originallink);
        const button = card.querySelector('[data-title-confirm]');
        button.dataset.titleToken = item.confirmation?.token || '';
        button.dataset.titleKey = item.confirmation?.key || '';
        return card;
    }

    // One movable menu for all cards, including cards added after the initial search.
    function closeMenu(restoreFocus = false) {
        const menu = document.querySelector('.clip-popup-menu.show');
        if (!menu) return;
        const trigger = menu.parentElement.querySelector('.btn-clip-trigger');
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({ preventScroll: true });
        menu.remove();
    }

    function openMenu(trigger) {
        const menu = document.createElement('div');
        menu.className = 'clip-popup-menu show';
        for (const category of root.ClippingDocument.categories) {
            const choice = document.createElement('button');
            choice.type = 'button';
            choice.textContent = category;
            choice.addEventListener('click', () => {
                const item = trigger.closest('.news-card').dataset;
                root.clipArticleFromData(item.title, item.link, '', item.source, item.pubdate, item.originallink, trigger, category);
                closeMenu(true);
            });
            menu.append(choice);
        }
        trigger.parentElement.append(menu);
        trigger.setAttribute('aria-expanded', 'true');
    }

    document.addEventListener('click', event => {
        const trigger = event.target.closest('.btn-clip-trigger');
        const wasOpen = trigger?.getAttribute('aria-expanded') === 'true';
        closeMenu();
        if (trigger && !wasOpen) openMenu(trigger);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeMenu(true);
    });
    root.NewsCards = { create };
}(window));
