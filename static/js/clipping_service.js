(function () {
    'use strict';
    const ui = window.NewsUI;
    const doc = window.ClippingDocument;
    const tools = window.ReportTools;
    let reports = window.reports;
    let issue = reports ? '' : 'unreadable';
    let unsaved = false;
    let pending = 0;
    let failedBatch = null;
    const warn = error => {
        issue = reports ? 'failed' : 'unreadable';
        try { if (reports?.changed()) issue = 'conflict'; } catch (_) { issue = 'unreadable'; }
        updateStatus();
        ui.toast(warnings[issue]);
        return false;
    };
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
        const warning = warnings[issue] || (failedBatch && warnings.failed);
        const notice = document.getElementById('clippingDraftNotice');
        if (notice) {
            notice.hidden = !warning;
            const message = document.getElementById('clippingDraftMessage');
            if (message.textContent !== (warning || '')) message.textContent = warning || '';
            document.getElementById('downloadStoredDraft').hidden = issue !== 'conflict';
            document.getElementById('reloadStoredDraft').hidden = issue !== 'conflict';
            document.getElementById('retryClippingSave').hidden = issue === 'conflict';
        }
        if (unsaved || pending || failedBatch) window.addEventListener('beforeunload', warnBeforeLeaving);
        else window.removeEventListener('beforeunload', warnBeforeLeaving);
        const status = document.getElementById('clippingSaveStatus');
        if (!status) return;
        status.textContent = warning ? '자동 저장 중단 · 상단에서 파일로 보관해주세요' :
            pending ? '브라우저 저장 중' :
            reports.current().manual !== null ? reports.data.active + ' · 자유 편집본 유지 중' :
            reports.current().items.length ? reports.data.active + ' · 브라우저 저장 완료' : '새 초안 · 편집 시 자동 저장';
        status.classList.toggle('save-failed', Boolean(warning));
    }
    function rawEditor() {
        return editor?.getMarkdown() ?? document.getElementById('clippingTextArea')?.value;
    }
    function currentText() {
        if (!editor?.getHTML) return rawEditor() ?? reports?.text() ?? '';
        const body = document.createElement('template');
        body.innerHTML = tools.sanitizeEditorHTML(editor.getHTML());
        for (const br of body.content.querySelectorAll('br')) br.replaceWith('\n');
        return [...body.content.childNodes].map(node => node.textContent === '\n' ? '' : node.textContent).join('\n');
    }
    window.getClippingText = currentText;

    function display() {
        if (!reports) return;
        const value = doc.compactArticleSpacing(reports.text());
        initializing = true;
        try {
            if (editor) editor.setMarkdown(tools.editorValue(value));
            const area = document.getElementById('clippingTextArea');
            if (area) area.value = value;
            displayedText = rawEditor();
        } finally { initializing = false; }
    }

    // Serialize writes across tabs. The store checks the previous snapshot again inside the lock.
    async function modify(action, edit = false) {
        if (failedBatch && !edit) {
            ui.toast('먼저 저장에 실패한 기사를 다시 저장해주세요.');
            return false;
        }
        if (!reports || (unsaved && !edit)) return warn();
        pending++;
        updateStatus();
        function write() {
            if (issue === 'conflict' || (!edit && unsaved)) return false;
            const before = reports.text(), markdown = reports.current().markdown;
            const result = action();
            if (result === false) return false;
            if (edit) unsaved = false;
            else if (before !== reports.text() || markdown !== reports.current().markdown) display();
            issue = '';
            tools.renderControls();
            if (!edit) document.dispatchEvent(new Event('clippings-changed'));
            return true;
        }
        try {
            return navigator.locks ? await navigator.locks.request('news.reports.v1', write) : write();
        } catch (error) {
            if (edit) unsaved = true;
            return warn(error);
        } finally { pending--; updateStatus(); }
    }
    window.modifyClippingReport = modify;

    function captureEdit(force = false) {
        if (initializing || displayedText === undefined) return;
        const value = rawEditor();
        if (force !== true && value === displayedText) return;
        displayedText = value;
        const plain = currentText();
        modify(() => reports.edit(plain, editor ? value : null), true);
    }

    function syncDraft() {
        if (pending || unsaved || failedBatch) return;
        try {
            if (!reports || reports.changed()) {
                tools.reload();
                reports = window.reports;
                issue = '';
                display();
                tools.renderControls();
                document.dispatchEvent(new Event('clippings-changed'));
            }
            updateStatus();
        } catch (error) { warn(error); }
    }

    async function clipArticles(items, category, button) {
        if (failedBatch) return false;
        syncDraft();
        const day = reports?.data.active;
        let added = 0;
        const saved = await modify(() => {
            if (reports.data.active !== day) throw Error('보고 날짜가 변경됐습니다.');
            for (const item of items) {
                if (reports.add({title:item.title, link:item.link, source:item.source,
                    pubdate:item.pubDate, originallink:item.originalLink,
                    aliases:item.aliases || button?.closest('.news-card')?.dataset?.aliases
                }, category || '기타')) added++;
            }
            return added > 0;
        });
        if (saved) {
            const note = reports.current().manual === null ? '' : ' 자유 편집본은 유지됩니다. 보고서 관리에서 목록을 확인하세요.';
            ui.toast(`[${category || '기타'}] 기사 ${added}건을 추가했습니다.` + note);
            if (button) window.NewsMotion.success(button);
        } else if (issue === 'failed') {
            failedBatch = {items, category, day};
            updateStatus();
        } else if (!issue) ui.toast('이미 클리핑한 기사입니다.');
        return saved ? added : 0;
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
        const day = reports?.data.active || 'local';
        ui.download(window.ClippingCopyFormatter.formatClippingText(value, { includeUrls: true }), `clipping-${day}${suffix}.txt`);
    }
    document.getElementById('downloadLocalDraft')?.addEventListener('click', () => {
        const extra = failedBatch?.items.map(item => item.title + '\n' + (item.originalLink || item.link)).join('\n');
        download([currentText(), extra].filter(Boolean).join('\n\n'), '-local');
    });
    document.getElementById('downloadStoredDraft')?.addEventListener('click', () => ui.download(localStorage.getItem('news.reports.v1') || '', 'stored-reports.json','application/json'));
    document.getElementById('reloadStoredDraft')?.addEventListener('click', () => {
        if (!confirm('저장본을 불러오면 이 탭의 변경 내용이 사라집니다. 필요한 파일을 보관했나요?')) return;
        unsaved = false;
        failedBatch = null;
        reports = null;
        syncDraft();
    });
    document.getElementById('retryClippingSave')?.addEventListener('click', () => {
        if (unsaved) captureEdit(true);
        else if (failedBatch) {
            if (reports.changed() || reports.data.active !== failedBatch.day) return warn();
            const {items, category} = failedBatch;
            failedBatch = null;
            clipArticles(items, category);
        } else syncDraft();
    });
    window.addEventListener('storage', event => {
        if (event.key === 'news.reports.v1' || event.key === null) syncDraft();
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
                if (!reports) throw new Error(window.reportLoadError || warnings.unreadable);
                const initialText = doc.compactArticleSpacing(reports.text());
                tools.renderControls();
                if (Editor) {
                    initializing = true;
                    try {
                        editor = new Editor({
                            el: document.getElementById('editor'), height: '600px',
                            initialEditType: 'wysiwyg', previewStyle: 'vertical',
                            theme: document.body.classList.contains('dark-mode') ? 'dark' : '',
                            initialValue: tools.editorValue(initialText),
                            customHTMLSanitizer: tools.sanitizeEditorHTML,
                            linkAttributes: {target: '_blank', rel: 'noopener noreferrer'},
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
                displayedText = rawEditor();
                document.getElementById('copyTextBtn').addEventListener('click', event => copy(true, event.currentTarget));
                document.getElementById('copyTextWithoutUrlsBtn').addEventListener('click', event => copy(false, event.currentTarget));
                document.getElementById('downloadClippingBtn').addEventListener('click', () => download(currentText()));
                document.getElementById('clearTextBtn').addEventListener('click', () => {
                    if (confirm('작성 중인 클리핑을 비울까요? 필요한 내용은 먼저 파일로 보관해주세요.')) modify(() => reports.clear());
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
                save.addEventListener('click', () => {
        const extra = failedBatch?.items.map(item => item.title + '\n' + (item.originalLink || item.link)).join('\n');
        download([currentText(), extra].filter(Boolean).join('\n\n'), '-local');
    });
                pane.append(message, retry, save);
            } finally { loading = null; }
        })();
        return loading;
    }
    window.loadClippingsTab = loadClippingsTab;
}());
