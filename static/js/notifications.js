(function () {
    'use strict';
    const ui = window.NewsUI;
    const watchKey = 'watchedKeywords';
    const watched = new Set(ui.readArray(watchKey));
    let saved = JSON.stringify([...watched]);
    let revision = 0;
    const storedId = ui.read('navernews_client_id');
    const clientId = storedId || `client_${crypto.randomUUID()}`;
    if (!storedId) ui.write('navernews_client_id', clientId);
    let stream = null;
    let retryTimer = null;
    let watchdog = null;
    let checking = null;
    let loginRequired = false;
    let pageHidden = false;
    const recent = new Map();

    function syncVisibleWatchCheckboxes() {
        document.querySelectorAll('.watch-checkbox').forEach(box => { box.checked = watched.has(box.dataset.keyword); });
    }
    function renderActiveAlerts() {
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
    async function sync() {
        try {
            await ui.request('/api/sync-watch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ client_id: clientId, keywords: [...watched] }) });
            loginRequired = false;
        } catch (error) {
            pauseIfExpired(error);
            throw error;
        }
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
        const source = stream = new EventSource(`/api/stream/notifications?client_id=${encodeURIComponent(clientId)}`);
        const resetWatchdog = () => { clearTimeout(watchdog); watchdog = setTimeout(connect, 45000); };
        source.onopen = resetWatchdog;
        source.onmessage = event => {
            if (source !== stream) return;
            resetWatchdog();
            if (event.data === 'ping') return;
            if (event.data.startsWith('connected:')) {
                readChanges();
                if (!watched.size) { disconnect(); return; }
                sync().catch(error => ui.toast(error.message));
                return;
            }
            const keyword = event.data.match(/^\[(.*)\]/)?.[1];
            if (!keyword || !watched.has(keyword)) return;
            const now = Date.now();
            if (now - (recent.get(keyword) || 0) < 10000) return;
            recent.set(keyword, now);
            ui.toast(event.data);
            if ('Notification' in window && Notification.permission === 'granted') {
                const notification = new Notification('뉴스 클리핑', { body: event.data });
                setTimeout(() => notification.close(), 8000);
            }
            document.querySelectorAll('.tab-pane[data-keyword]').forEach(panel => {
                if (panel.dataset.keyword === keyword) window.NewsSearch.onNotification(panel);
            });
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
        readChanges();
        const next = new Set(watched);
        if (enabled) next.add(keyword); else next.delete(keyword);
        return updateWatch(next, `[${keyword}] 알림을 ${enabled ? '시작' : '중단'}했습니다.`);
    }
    window.clearAllAlerts = async function () {
        readChanges();
        if (!watched.size || !confirm('모든 검색어 알림을 중단할까요?')) return;
        await updateWatch([]);
    };
    document.addEventListener('change', event => {
        if (!event.target.matches('.watch-checkbox')) return;
        if (event.target.checked && 'Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
        }
        changeWatch(event.target.dataset.keyword, event.target.checked);
    });
    document.addEventListener('DOMContentLoaded', () => { render(); connect(); });
    window.addEventListener('storage', event => {
        if (event.key !== watchKey && event.key !== null) return;
        readChanges(event.newValue === null);
        ensureConnection();
    });
    function resume() {
        readChanges();
        if (loginRequired) checkSession(true);
        else ensureConnection();
    }
    window.addEventListener('focus', resume);
    window.addEventListener('pagehide', () => { pageHidden = true; disconnect(); });
    window.addEventListener('pageshow', event => {
        if (event.persisted) { pageHidden = false; resume(); }
    });
    window.renderActiveAlerts = renderActiveAlerts;
    window.syncVisibleWatchCheckboxes = syncVisibleWatchCheckboxes;
}());
