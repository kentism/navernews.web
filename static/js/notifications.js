(function () {
    'use strict';
    const ui = window.NewsUI;
    const watchKey = 'watchedKeywords';
    const watched = new Set(ui.readArray(watchKey));
    let saved = JSON.stringify([...watched]);
    let revision = 0;
    const clientId = 'client_' + (window.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2));
    let cursor = '';
    let connected = false;
    let lastReceived = '없음';
    let recovery = '';
    let syncError = '';
    let syncing = null;
    let syncRetry;
    const inbox = [];
    let stream = null;
    let retryTimer = null;
    let watchdog = null;
    let checking = null;
    let loginRequired = false;
    let pageHidden = false;
    function parseStream(text) {
        let data;
        try { data = JSON.parse(text); } catch { return null; }
        if (data?.type === 'ping') return data;
        if (data?.type === 'connected' && Number.isFinite(data.replay_seconds) && Number.isFinite(data.replay_limit)) return data;
        if (data?.type === 'article' && data.event_id != null && typeof data.keyword === 'string' &&
            typeof data.article_id === 'string' && data.article_id && typeof data.item?.title === 'string') return data;
        return null;
    }

    function claimAlert(ids) {
        return withLock('news-alerts', () => {
            const key = 'navernews_notified_ids';
            const recent = new Set(ui.readArray(key));
            const fresh = !ids.some(id => recent.has(id));
            for (const id of ids) recent.add(id);
            ui.write(key, JSON.stringify([...recent].slice(-2000)));
            return fresh;
        });
    }


    function withLock(name, callback) {
        return window.navigator?.locks ? window.navigator.locks.request(name, callback) : callback();
    }

    function status() {
        const line = document.getElementById('streamStatus');
        const permission = {granted:'허용', denied:'차단', default:'미결정'}[window.Notification?.permission] || '미지원';
        if (line) line.textContent = [!watched.size ? '대기 중' : connected ? '연결됨' : '연결 대기',
            recovery, '마지막 수신 ' + lastReceived, '데스크톱 알림 ' + permission, syncError].filter(Boolean).join(' · ');
    }

    function renderInbox() {
        const list = document.getElementById('inboxItems');
        if (!list) return;
        list.replaceChildren();
        for (const {item, keyword} of inbox) {
            const href = ui.safeUrl(item.originallink) || ui.safeUrl(item.link);
            const row = document.createElement('p');
            const title = document.createElement(href ? 'a' : 'span');
            title.textContent = '[' + keyword + '] ' + item.title;
            if (href) {
                title.href = href;
                title.target = '_blank';
                title.rel = 'noopener noreferrer';
            }
            row.append(title);
            list.append(row);
        }
    }

    async function openInbox() {
        window.focus();
        window.switchTab('clippings');
        await window.loadClippingsTab();
        const details = document.getElementById('inbox');
        if (!details) return;
        details.closest('.inline-alert-panel').open = true;
        details.open = true;
        details.scrollIntoView({block:'center'});
    }

    function receive(data) {
        const {keyword, item} = data;
        if (!watched.has(keyword)) return;
        const ids = [data.article_id, ...(Array.isArray(item.aliases) ? item.aliases.filter(id => typeof id === 'string' && id) : [])];
        const duplicate = inbox.find(entry => ids.some(id => entry.ids.has(id)));
        if (duplicate) {
            ids.forEach(id => duplicate.ids.add(id));
            Promise.resolve(claimAlert(ids)).catch(() => {});
            return;
        }
        inbox.unshift({keyword, item, ids:new Set(ids)});
        if (inbox.length > 100) inbox.pop();
        renderInbox();
        document.querySelectorAll('.tab-pane[data-keyword]').forEach(panel => {
            if (panel.dataset.keyword === keyword) window.NewsSearch.onNotification(panel);
        });
        function notify(fresh) {
            if (!fresh || !watched.has(keyword) || loginRequired) return;
            const message = '[' + keyword + '] ' + item.title;
            ui.toast(message);
            if (window.Notification?.permission !== 'granted') return;
            try {
                const notification = new Notification('뉴스 클리핑', { body: message, tag: data.article_id });
                notification.addEventListener('click', () => { notification.close(); openInbox(); });
                setTimeout(() => notification.close(), 8000);
            } catch { ui.toast('새 기사는 실시간 알림 관리에서 확인해주세요.'); }
        }
        const result = claimAlert(ids);
        if (typeof result === 'boolean') notify(result);
        else result.then(notify).catch(() => ui.toast('알림 중복 확인에 실패했습니다.'));
    }

    function syncVisibleWatchCheckboxes() {
        document.querySelectorAll('.watch-checkbox').forEach(box => { box.checked = watched.has(box.dataset.keyword); });
    }
    function renderActiveAlerts() {
        status();
        renderInbox();
        const list = document.getElementById('activeAlertList');
        if (!list) return;
        list.replaceChildren();
        document.getElementById('alertSummaryBadge').textContent = `${watched.size}개 활성`;
        if (!watched.size) {
            const message = document.createElement('p');
            message.className = 'empty-msg'; message.textContent = '활성화된 알림이 없습니다.'; list.append(message);
        }
        for (const keyword of watched) {
            const row = document.createElement('div'); row.className = 'alert-item';
            const label = document.createElement('span'); label.textContent = keyword;
            const button = document.createElement('button'); button.type = 'button';
            button.className = 'btn-remove-alert icon-button'; button.append(ui.icon('x')); button.title = `${keyword} 알림 끄기`;
            button.setAttribute('aria-label', `${keyword} 알림 끄기`);
            button.addEventListener('click', () => changeWatch(keyword, false));
            row.append(label, button); list.append(row);
        }
    }
    function render() {
        syncVisibleWatchCheckboxes(); renderActiveAlerts();
    }
    function replaceWatch(values) {
        watched.clear();
        for (const keyword of values) watched.add(keyword);
        revision++;
        render();
    }
    function readChanges(removed = false) {
        // Compare with the last successful write, not unsaved changes in this tab.
        const value = ui.read(watchKey, removed ? '[]' : saved);
        if (value === saved) return;
        let values;
        try { values = JSON.parse(value); } catch (_) { return; }
        if (!Array.isArray(values) || !values.every(keyword => typeof keyword === 'string')) return;
        saved = value;
        replaceWatch(values);
    }
    function saveChanges() {
        const value = JSON.stringify([...watched]);
        if (value === saved) return;
        if (ui.write(watchKey, value)) saved = value;
        else ui.toast('알림 설정을 저장하지 못했습니다. 이 탭에만 변경 사항을 유지합니다.');
    }
    function disconnect() {
        connected = false;
        status();
        clearTimeout(syncRetry);
        clearTimeout(retryTimer);
        clearTimeout(watchdog);
        stream?.close();
        stream = null;
        checking?.abort();
        checking = null;
    }
    function pauseIfExpired(error) {
        if (error.status !== 401) return false;
        loginRequired = true;
        disconnect();
        return true;
    }
    async function pushWatch() {
        const version = revision;
        try {
            await ui.request('/api/sync-watch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                signal: window.AbortSignal?.timeout?.(10000),
                body: JSON.stringify({ client_id: clientId, keywords: [...watched] }) });
            clearTimeout(syncRetry);
            syncError = '';
            loginRequired = false;
        } catch (error) {
            syncError = error.message;
            if (!pauseIfExpired(error) && revision === version && watched.size) {
                clearTimeout(syncRetry);
                syncRetry = setTimeout(() => sync().catch(() => {}), 15000);
            }
            throw error;
        } finally { status(); }
    }
    function sync() {
        const task = syncing ? syncing.catch(() => {}).then(pushWatch) : pushWatch();
        syncing = task;
        const done = () => { if (syncing === task) syncing = null; };
        task.then(done, done);
        return task;
    }
    async function checkSession(resume) {
        if (checking || pageHidden || !watched.size) return;
        const controller = checking = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
            await ui.request('/api/session', { cache: 'no-store', signal: controller.signal });
            if (controller !== checking) return;
            loginRequired = false;
        } catch (error) {
            if (controller !== checking || pauseIfExpired(error)) return;
            resume = false;
        } finally {
            clearTimeout(timeout);
            if (controller === checking) checking = null;
        }
        if (resume) connect();
        else if (!loginRequired) retryTimer = setTimeout(connect, 10000);
    }
    function ensureConnection() {
        if (!watched.size) disconnect();
        else if (!stream && !checking && !loginRequired && !pageHidden) connect();
    }
    function connect() {
        disconnect();
        readChanges();
        if (!watched.size || loginRequired || pageHidden) return;
        if (typeof EventSource === 'undefined') {
            syncError = '이 브라우저에서는 실시간 알림을 지원하지 않습니다.';
            status();
            return;
        }
        const after = cursor ? '&last_event_id=' + encodeURIComponent(cursor) : '';
        const source = stream = new EventSource('/api/stream/notifications?client_id=' + encodeURIComponent(clientId) + after);
        const resetWatchdog = () => {
            if (source !== stream) return;
            clearTimeout(watchdog);
            watchdog = setTimeout(connect, 45000);
        };
        resetWatchdog();
        source.onopen = resetWatchdog;
        source.onmessage = event => {
            if (source !== stream) return;
            const data = parseStream(event.data);
            if (!data) return;
            resetWatchdog();
            lastReceived = new Date().toLocaleTimeString('ko-KR');
            if (data.type === 'connected') {
                connected = true;
                recovery = '복구 최대 ' + data.replay_seconds + '초 / ' + data.replay_limit + '건';
                readChanges();
                if (!watched.size) { disconnect(); return; }
                sync().catch(error => ui.toast(error.message));
            } else if (data.type === 'article') {
                cursor = event.lastEventId || String(data.event_id);
                receive(data);
            }
            status();
        };
        source.onerror = () => {
            if (source !== stream) return;
            disconnect();
            checkSession(false);
        };
    }
    async function updateWatch(values, message) {
        const previous = [...watched];
        replaceWatch(values);
        const change = revision;
        saveChanges();
        try {
            await sync();
            if (message && revision === change) ui.toast(message);
        } catch (error) {
            readChanges();
            if (revision === change) {
                replaceWatch(previous);
                saveChanges();
            }
            ui.toast(error.message);
        }
        ensureConnection();
    }
    function changeWatch(keyword, enabled) {
        return withLock('news-watches', () => {
            readChanges();
            const next = new Set(watched);
            if (enabled) next.add(keyword); else next.delete(keyword);
            return updateWatch(next, `[${keyword}] 알림을 ${enabled ? '시작' : '중단'}했습니다.`);
        });
    }
    window.clearAllAlerts = async function () {
        readChanges();
        if (!watched.size || !confirm('모든 검색어 알림을 중단할까요?')) return;
        await withLock('news-watches', () => {
            readChanges();
            return updateWatch([]);
        });
    };
    document.addEventListener('change', event => {
        if (!event.target.matches('.watch-checkbox')) return;
        if (event.target.checked && 'Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().then(status).catch(() => {});
        }
        changeWatch(event.target.dataset.keyword, event.target.checked);
    });
    document.addEventListener('DOMContentLoaded', () => { render(); connect(); });
    window.addEventListener('storage', event => {
        if (event.key !== watchKey && event.key !== null) return;
        const before = revision;
        readChanges(event.newValue === null);
        if (connected && before !== revision) sync().catch(error => ui.toast(error.message));
        ensureConnection();
    });
    function resume() {
        status();
        const before = revision;
        readChanges();
        if (connected && before !== revision) sync().catch(error => ui.toast(error.message));
        if (loginRequired) checkSession(true);
        else ensureConnection();
    }
    window.addEventListener('focus', resume);
    window.addEventListener('pagehide', () => { pageHidden = true; disconnect(); });
    window.addEventListener('pageshow', event => {
        if (event.persisted) { pageHidden = false; resume(); }
    });
    window.NewsAlerts = {clientId, parseStream, claimAlert, sync, watching: () => watched.size > 0,
        pause() { loginRequired = true; disconnect(); }};
    window.renderActiveAlerts = renderActiveAlerts;
    window.syncVisibleWatchCheckboxes = syncVisibleWatchCheckboxes;
}());
