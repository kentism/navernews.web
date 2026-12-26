// The client ID belongs to this page, while watch preferences belong to this browser.
window.sseClientId = 'client_' + (window.crypto?.randomUUID?.() ||
    Date.now().toString(36) + Math.random().toString(36).slice(2));
const watchKey = 'watchedKeywords';
window.keywordWatchSet = new Set(storedKeywords(watchKey));
let watchQueue = Promise.resolve();
let watchError = '';
let connection = '연결 중';
let recovery = '복구 범위 확인 중';
let lastReceived = '없음';
let lastArticle = '없음';
let cursor = '';
let reconnectTimer, watchdog, syncRetry;
const inbox = [];

function updateStreamStatus() {
    const line = document.getElementById('streamStatus');
    if (line) line.textContent = ['알림 ' + connection, '관심 검색어 ' + window.keywordWatchSet.size + '개',
        recovery, '마지막 수신 ' + lastReceived, '최근 기사 ' + lastArticle, watchError].filter(Boolean).join(' · ');
}

async function syncAlertsWithServer(keywords = [...window.keywordWatchSet]) {
    try {
        await apiRequest('/api/sync-watch', {
            method: 'POST',
            signal: window.AbortSignal?.timeout?.(10000),
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({client_id: window.sseClientId, keywords})
        });
        watchError = '';
        refreshStatus();
        return true;
    } catch (error) {
        watchError = '알림 동기화 실패 · ' + error.message;
        showToast(watchError);
        return false;
    } finally {
        updateStreamStatus();
    }
}

function renderActiveAlerts() {
    document.querySelectorAll('.watch-checkbox').forEach(input => {
        input.checked = window.keywordWatchSet.has(input.dataset.keyword);
    });
    for (const id of ['activeAlertList', 'inboxWatches']) {
        const list = document.getElementById(id);
        if (!list) continue;
        list.replaceChildren();
        if (!window.keywordWatchSet.size) list.append(element('p','empty-msg','활성화된 알림이 없습니다.'));
        for (const keyword of window.keywordWatchSet) {
            const row = element('div','alert-item');
            row.append(element('span','',keyword), action('알림 중단', () => {
                if (confirm('[' + keyword + '] 알림을 중단하시겠습니까?')) changeWatches(set => set.delete(keyword));
            }));
            list.append(row);
        }
    }
    updateStreamStatus();
}

function withLock(name, callback) {
    return window.navigator?.locks ? navigator.locks.request(name, callback) : callback();
}

// Re-read shared state inside the lock. A delayed reconnect cannot overwrite a newer edit.
function changeWatches(edit) {
    watchQueue = watchQueue.then(async () => {
        if (sessionEnded) return;
        window.keywordWatchSet = await withLock('news-watches', () => {
            const current = new Set(storedKeywords(watchKey));
            if (edit) {
                edit(current);
                localStorage.setItem(watchKey, JSON.stringify([...current]));
            }
            return current;
        });
        renderActiveAlerts();
        clearTimeout(syncRetry);
        if (!await syncAlertsWithServer() && !sessionEnded) {
            syncRetry = setTimeout(() => changeWatches(), 15000);
        }
    }).catch(() => {
        watchError = '알림 설정을 저장하지 못했습니다.';
        renderActiveAlerts();
    });
    return watchQueue;
}

function toggleKeywordWatch(input) {
    const {keyword} = input.dataset;
    const enabled = input.checked;
    return changeWatches(set => enabled ? set.add(keyword) : set.delete(keyword));
}

function clearAllAlerts() {
    if (confirm('모든 실시간 알림을 중단하시겠습니까?')) return changeWatches(set => set.clear());
}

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
        const recent = new Set(storedKeywords(key));
        const fresh = !ids.some(id => recent.has(id));
        for (const id of ids) recent.add(id);
        localStorage.setItem(key, JSON.stringify([...recent].slice(-2000)));
        return fresh;
    });
}

function openInbox() {
    switchTab('inbox');
    window.scrollTo({top:0});
}

function updatePermission() {
    const button = document.getElementById('notificationPermission');
    const permission = window.Notification?.permission;
    button.textContent = {granted:'알림 허용됨', denied:'알림 차단됨 · 브라우저 설정', default:'알림 권한 요청'}[permission] || '알림 미지원';
    button.disabled = permission !== 'default';
}

function renderInbox() {
    document.getElementById('openInbox').textContent = '새 기사 (' + inbox.length + ')';
    const list = document.getElementById('inboxItems');
    list.replaceChildren();
    for (const entry of inbox) {
        const {item} = entry;
        const card = element('article','inbox-card');
        const title = element('a','',item.title);
        const url = safeUrl(item.originallink) || safeUrl(item.link);
        if (url) {
            title.href = url;
            title.target = '_blank';
            title.rel = 'noopener noreferrer';
            title.addEventListener('click', () => markRead(entry.ids, true));
        }
        card.append(element('small','',[...entry.keywords].join(' · ') + ' / ' + (item.source || '') +
            ' / ' + (item.pubDate || entry.received)), title);
        list.append(card);
    }
}

async function receiveArticle(data) {
    const {keyword, item} = data;
    if (!window.keywordWatchSet.has(keyword)) return;
    const ids = [data.article_id, ...(Array.isArray(item.aliases) ? item.aliases.filter(id => typeof id === 'string' && id) : [])];
    const existing = inbox.find(entry => ids.some(id => entry.ids.has(id)));
    if (existing) {
        for (const id of ids) existing.ids.add(id);
        existing.keywords.add(keyword);
    } else {
        inbox.unshift({item, ids:new Set(ids), keywords:new Set([keyword]), received:new Date().toLocaleString('ko-KR')});
        if (inbox.length > 100) inbox.pop();
    }
    renderInbox();
    // Coalesce bursts. Do not replace a manual request or discard a paged reading position.
    if (!existing) {
        for (const state of searches.values()) {
            if (state.panel.dataset.keyword !== keyword || state.controller || state.paged) continue;
            clearTimeout(state.autoTimer);
            state.autoTimer = setTimeout(() => {
                if (!state.controller && state.panel.isConnected && window.keywordWatchSet.has(keyword)) loadPage(state, 'auto');
            }, 1000);
        }
    }
    if (!await claimAlert(ids) || existing || sessionEnded || !window.keywordWatchSet.has(keyword)) return;
    showToast('🔔 [' + keyword + '] ' + item.title);
    if (window.Notification?.permission !== 'granted') return;
    try {
        const notification = new Notification('새 기사 · ' + keyword, {body:item.title, tag:data.article_id});
        notification.addEventListener('click', () => {
            window.focus();
            openInbox();
            notification.close();
        });
    } catch {
        showToast('데스크톱 알림을 표시할 수 없습니다. 새 기사에서 확인하세요.');
    }
}

function connectStream() {
    if (sessionEnded) return;
    clearTimeout(reconnectTimer);
    window.eventSource?.close();
    const params = new URLSearchParams({client_id:window.sseClientId});
    if (cursor) params.set('last_event_id', cursor);
    const stream = new EventSource('/api/stream/notifications?' + params);
    window.eventSource = stream;

    function retry() {
        if (window.eventSource !== stream || sessionEnded) return;
        clearTimeout(watchdog);
        stream.close();
        window.eventSource = null;
        connection = '연결 끊김 · 재연결 대기';
        updateStreamStatus();
        refreshStatus();
        reconnectTimer = setTimeout(connectStream, 5000);
    }
    function resetWatchdog() {
        clearTimeout(watchdog);
        watchdog = setTimeout(retry, 45000);
    }
    resetWatchdog();
    stream.addEventListener('error', retry);
    stream.addEventListener('message', event => {
        if (window.eventSource !== stream || sessionEnded) return;
        const data = parseStream(event.data);
        if (!data) return;
        resetWatchdog();
        lastReceived = new Date().toLocaleTimeString('ko-KR');
        if (data.type === 'connected') {
            connection = '연결됨';
            recovery = '복구 최대 ' + data.replay_seconds + '초 / ' + data.replay_limit + '건';
            changeWatches();
        } else if (data.type === 'article') {
            lastArticle = lastReceived;
            cursor = event.lastEventId || String(data.event_id);
            receiveArticle(data).catch(() => showToast('새 기사 알림을 처리하지 못했습니다.'));
        }
        updateStreamStatus();
    });
}

function initAlerts() {
    document.getElementById('openInbox').addEventListener('click', openInbox);
    document.getElementById('notificationPermission').addEventListener('click', async () => {
        try { await Notification.requestPermission(); }
        catch { showToast('브라우저 알림 권한을 확인해 주세요.'); }
        updatePermission();
    });
    updatePermission();
    window.addEventListener('focus', updatePermission);
    window.addEventListener('storage', event => {
        if (event.key === watchKey || event.key === null) changeWatches();
    });
    renderActiveAlerts();
    if (!window.EventSource) {
        connection = '실시간 수신 미지원';
        updateStreamStatus();
        return;
    }
    // Register prior to the first stream so replay can use this new page's watches.
    changeWatches().then(connectStream);
}
