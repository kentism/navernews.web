(function () {
    'use strict';
    const ui = window.NewsUI;
    const doc = window.ClippingDocument;
    const draft = window.ClippingDraft.createDraft(window, doc.emptyText);
    const warnings = {
        conflict: '다른 탭에서 초안이 바뀌어 자동 저장을 멈췄습니다. 이 탭을 닫기 전에 두 초안을 파일로 보관해주세요.',
        unreadable: '브라우저 초안을 읽을 수 없습니다. 이 탭의 내용을 파일로 보관해주세요.',
        failed: '브라우저 저장에 실패했습니다. 이 탭을 닫기 전에 초안을 파일로 보관해주세요.'
    };
    let editor = null;
    let displayedText;
    let initializing = false;
    let loading = null;

    function warnBeforeLeaving(event) {
        event.preventDefault();
        event.returnValue = true;
    }
    function updateStatus() {
        const warning = warnings[draft.phase];
        const notice = document.getElementById('clippingDraftNotice');
        if (notice) {
            notice.hidden = !warning;
            const message = document.getElementById('clippingDraftMessage');
            if (message.textContent !== (warning || '')) message.textContent = warning || '';
            document.getElementById('downloadStoredDraft').hidden = draft.phase !== 'conflict';
            document.getElementById('reloadStoredDraft').hidden = draft.phase !== 'conflict';
            document.getElementById('retryClippingSave').hidden = draft.phase === 'conflict';
        }
        if (draft.dirty) window.addEventListener('beforeunload', warnBeforeLeaving);
        else window.removeEventListener('beforeunload', warnBeforeLeaving);
        const status = document.getElementById('clippingSaveStatus');
        if (!status) return;
        status.textContent = warning ? '자동 저장 중단 · 상단에서 파일로 보관해주세요' :
            draft.phase === 'empty' ? '새 초안 · 편집 시 자동 저장' :
            draft.phase === 'saving' ? '브라우저 저장 중' : '브라우저 저장 완료';
        status.classList.toggle('save-failed', Boolean(warning));
    }
    function currentText() {
        return editor?.getMarkdown() ?? document.getElementById('clippingTextArea')?.value ?? draft.text;
    }
    window.getClippingText = currentText;
    function persist(value) {
        const saving = draft.save(value);
        updateStatus();
        saving.then(updateStatus);
        return saving;
    }
    function display(value) {
        if (editor) {
            initializing = true;
            try { editor.setMarkdown(value); } finally { initializing = false; }
        }
        const area = document.getElementById('clippingTextArea');
        if (area) area.value = value;
        if (editor || area) displayedText = currentText();
    }
    function captureEdit() {
        if (initializing || displayedText === undefined) return;
        const value = currentText();
        if (value === displayedText) return;
        displayedText = value;
        persist(value);
    }
    function syncDraft() {
        captureEdit();
        const previous = draft.text;
        draft.refresh();
        if (previous !== draft.text) display(doc.compactArticleSpacing(draft.text));
        updateStatus();
    }
    function setText(value) {
        const saving = persist(value);
        display(value);
        return saving;
    }
    function clipArticles(items, category, button) {
        syncDraft();
        const result = doc.insertArticles(currentText(), items, category);
        if (result.added) {
            setText(result.text).then(saved => {
                if (!saved) return;
                ui.toast(`[${category || '기타'}] 기사 ${result.added}건을 추가했습니다.`);
                if (button) window.NewsMotion.success(button);
            });
        } else ui.toast('이미 클리핑한 기사입니다.');
        return result.added;
    }
    window.clipArticles = clipArticles;
    window.clipArticleFromData = function (title, link, content, source, pubDate, originalLink, button, category) {
        title = window.NewsArticleTitles?.clippingTitle(button, title) ?? title;
        clipArticles([{ title, link, source, pubDate, originalLink }], category, button);
    };

    async function copy(includeUrls, button) {
        const value = window.ClippingCopyFormatter.formatClippingText(currentText(), { includeUrls });
        try {
            if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
            else {
                const area = document.createElement('textarea');
                area.value = value;
                document.body.append(area);
                area.select();
                try { if (!document.execCommand('copy')) throw new Error('copy failed'); }
                finally { area.remove(); }
            }
            ui.toast(includeUrls ? '클리핑 텍스트를 복사했습니다.' : 'URL을 제외한 클리핑 텍스트를 복사했습니다.');
            window.NewsMotion.success(button);
        } catch (_) { ui.toast('복사하지 못했습니다. 파일 저장을 이용해주세요.'); }
    }

    function download(value, suffix = '') {
        const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
        ui.download(window.ClippingCopyFormatter.formatClippingText(value, { includeUrls: true }), `clipping-${day}${suffix}.txt`);
    }
    document.getElementById('downloadLocalDraft')?.addEventListener('click', () => download(currentText(), '-local'));
    document.getElementById('downloadStoredDraft')?.addEventListener('click', () => download(draft.stored, '-stored'));
    document.getElementById('reloadStoredDraft')?.addEventListener('click', () => {
        if (!confirm('저장본을 불러오면 이 탭의 변경 내용이 사라집니다. 필요한 파일을 보관했나요?')) return;
        draft.reload();
        if (!draft.dirty) display(doc.compactArticleSpacing(draft.text));
        updateStatus();
    });
    document.getElementById('retryClippingSave')?.addEventListener('click', () => {
        syncDraft();
        if (draft.dirty) persist(draft.text);
    });
    window.addEventListener('storage', event => {
        if (event.key === draft.key || event.key === null) syncDraft();
    });
    window.addEventListener('focus', syncDraft);
    window.addEventListener('pageshow', syncDraft);
    updateStatus();

    async function loadClippingsTab() {
        syncDraft();
        if (document.getElementById('editor')) return;
        if (loading) return loading;
        loading = (async () => {
            const pane = document.querySelector('#clippings .tab-content-inner');
            try {
                const [html, Editor] = await Promise.all([
                    ui.request('/clippings-tab').then(response => response.text()),
                    window.NewsEditorLoader?.load()
                ]);
                pane.innerHTML = html;
                window.renderActiveAlerts?.();
                syncDraft();
                const initialText = doc.compactArticleSpacing(draft.text);
                if (Editor) {
                    initializing = true;
                    try {
                        editor = new Editor({
                            el: document.getElementById('editor'), height: '600px',
                            initialEditType: 'wysiwyg', previewStyle: 'vertical',
                            theme: document.body.classList.contains('dark-mode') ? 'dark' : '',
                            initialValue: initialText,
                            toolbarItems: [['heading', 'bold', 'italic', 'strike'], ['hr', 'quote'],
                                ['ul', 'ol', 'task'], ['table', 'link'], ['code', 'codeblock']],
                            events: { change: captureEdit }
                        });
                        window.clippingEditor = editor;
                    } catch (_) { editor = null; }
                    finally { initializing = false; }
                }
                if (!editor) {
                    const area = document.createElement('textarea');
                    area.id = 'clippingTextArea';
                    area.className = 'clipping-plain-editor';
                    area.setAttribute('aria-label', '클리핑 편집');
                    area.value = initialText;
                    area.addEventListener('input', captureEdit);
                    document.getElementById('editor').replaceChildren(area);
                }
                displayedText = currentText();
                document.getElementById('copyTextBtn').addEventListener('click', event => copy(true, event.currentTarget));
                document.getElementById('copyTextWithoutUrlsBtn').addEventListener('click', event => copy(false, event.currentTarget));
                document.getElementById('downloadClippingBtn').addEventListener('click', () => download(currentText()));
                document.getElementById('clearTextBtn').addEventListener('click', () => {
                    if (confirm('작성 중인 클리핑을 비울까요? 필요한 내용은 먼저 파일로 보관해주세요.')) setText(doc.emptyText);
                });
                document.getElementById('clearAllAlertsBtn')?.addEventListener('click', () => window.clearAllAlerts());
                updateStatus();
            } catch (error) {
                pane.replaceChildren();
                const message = document.createElement('p');
                message.textContent = error.message;
                const retry = document.createElement('button');
                retry.textContent = '다시 불러오기';
                retry.className = 'btn-small';
                retry.addEventListener('click', loadClippingsTab);
                const save = document.createElement('button');
                save.type = 'button';
                save.textContent = '이 탭 TXT 저장';
                save.className = 'btn-small';
                save.addEventListener('click', () => download(currentText(), '-local'));
                pane.append(message, retry, save);
            } finally { loading = null; }
        })();
        return loading;
    }
    window.loadClippingsTab = loadClippingsTab;
}());
