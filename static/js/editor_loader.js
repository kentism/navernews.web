(function (root) {
    'use strict';
    const base = 'https://uicdn.toast.com/editor/3.2.2/';

    function createEditorLoader(env) {
        let pending;
        async function loadAssets() {
            const document = env.document;
            const assets = [];
            let timer;
            function load(name) {
                return new Promise((resolve, reject) => {
                    const style = name.endsWith('.css');
                    const node = document.createElement(style ? 'link' : 'script');
                    assets.push(node);
                    node.onload = resolve;
                    node.onerror = reject;
                    if (style) {
                        node.rel = 'stylesheet';
                        node.href = base + name;
                        document.head.insertBefore(node, document.head.querySelector('link[href*="/static/css/style.css"]'));
                    } else {
                        node.src = base + name;
                        document.head.append(node);
                    }
                });
            }
            try {
                const timeout = new Promise((_, reject) => { timer = env.setTimeout(reject, 3000); });
                await Promise.race([timeout, Promise.all([
                    load('toastui-editor.min.css'), load('theme/toastui-editor-dark.min.css'), load('toastui-editor-all.min.js')
                ])]);
                if (env.toastui?.Editor) return env.toastui.Editor;
            } catch (_) {
                // Keep the plain editor for this page even if the CDN finishes later.
            } finally {
                env.clearTimeout(timer);
                for (const asset of assets) asset.onload = asset.onerror = null;
            }
            for (const asset of assets) asset.remove();
            return null;
        }
        return { load() { return pending ??= loadAssets(); } };
    }

    if (typeof module !== 'undefined') module.exports = { createEditorLoader };
    else root.NewsEditorLoader = createEditorLoader(root);
}(typeof window !== 'undefined' ? window : {}));
