/**
 * main.js
 *
 * Core logic for the Naver News Web Application.
 * Handles search, tab management, infinite scrolling, and clipping (text-based).
 */

// ==============================================================================
// 1. CONFIGURATION & GLOBALS
// ==============================================================================

const RECENT_KEYWORDS_KEY = 'navernews_recent_keywords';
// CLIPPING_TEXT_KEY is now managed globally or in clipping_service.js

// Global state
let searchTabCounter = 0;
const panelObservers = new Map(); // Stores IntersectionObservers for infinite scroll
// Get or Create Persistent Client ID
window.sseClientId = localStorage.getItem('navernews_client_id') ||
                     'client_' + Math.random().toString(36).substr(2, 9) + Date.now().toString(36);
localStorage.setItem('navernews_client_id', window.sseClientId);
window.keywordWatchSet = new Set(storedKeywords('watchedKeywords'));


// ==============================================================================
// 2. UTILITY FUNCTIONS
// ==============================================================================

/**
 * Displays a temporary toast message.
 */
function showToast(message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;

    container.appendChild(toast);

    // Trigger animation
    setTimeout(() => toast.classList.add('show'), 10);

    // Remove after 3 seconds
    setTimeout(() => toast.remove(), 3000);
}
window.showToast = showToast;

window.toggleKeywordWatch = async function(el) {
    const keyword = el.dataset.keyword;
    const isChecked = el.checked;
    const clientId = window.sseClientId;

    const url = isChecked ? '/api/watch' : '/api/unwatch';
    const formData = new FormData();
    formData.append('keyword', keyword);
    formData.append('client_id', clientId);

    try {
        await apiRequest(url, { method: 'POST', body: formData });
        if (isChecked) {
            window.keywordWatchSet.add(keyword);
            showToast(`🔔 [${keyword}] 실시간 알림을 시작합니다.`);
        } else {
            window.keywordWatchSet.delete(keyword);
            showToast(`🔕 [${keyword}] 실시간 알림을 중단합니다.`);
        }
        localStorage.setItem('watchedKeywords', JSON.stringify(Array.from(window.keywordWatchSet)));

        // 🔄 Update manager UI if it exists
        renderActiveAlerts();
        refreshStatus();
    } catch (error) {
        showToast(error.message);
        el.checked = !isChecked;
    }
};

/**
 * Renders the active alerts list in the Clippings tab.
 */
function renderActiveAlerts() {
    const listContainer = document.getElementById('activeAlertList');
    if (!listContainer) return;

    listContainer.replaceChildren();
    if (!window.keywordWatchSet.size) {
        listContainer.append(element('p', 'empty-msg', '활성화된 알림이 없습니다.'));
    }
    window.keywordWatchSet.forEach(keyword => {
        const item = element('div', 'alert-item');
        const remove = element('button', 'btn-remove-alert', '×');
        remove.title = '알림 끄기';
        remove.addEventListener('click', () => removeAlertFromManager(keyword));
        item.append(element('span', '', keyword), remove);
        listContainer.appendChild(item);
    });
}

/**
 * Removes an alert from the central manager.
 */
window.removeAlertFromManager = async function(keyword) {
    if (!confirm(`[${keyword}] 알림을 중단하시겠습니까?`)) return;

    if (!await syncAlertsWithServer([...window.keywordWatchSet].filter(k => k !== keyword))) return;
    window.keywordWatchSet.delete(keyword);
    localStorage.setItem('watchedKeywords', JSON.stringify(Array.from(window.keywordWatchSet)));

    // Update UI
    renderActiveAlerts();

    // Sync any visible checkboxes in search tabs
    document.querySelectorAll('.watch-checkbox').forEach(cb => {
        if (cb.dataset.keyword === keyword) cb.checked = false;
    });

    showToast(`🔕 [${keyword}] 알림이 중단되었습니다.`);
};

/**
 * Clears all active alerts.
 */
async function clearAllAlerts() {
    if (window.keywordWatchSet.size === 0) return;
    if (!confirm('정말로 모든 실시간 알림을 초기화하시겠습니까?')) return;

    if (!await syncAlertsWithServer([])) return;
    window.keywordWatchSet.clear();
    localStorage.setItem('watchedKeywords', JSON.stringify([]));

    // Update UI
    renderActiveAlerts();

    // Sync all visible checkboxes
    document.querySelectorAll('.watch-checkbox').forEach(cb => {
        cb.checked = false;
    });

    showToast('🗑️ 모든 실시간 알림이 초기화되었습니다.');
}

/**
 * Authoritative sync with server
 */
async function syncAlertsWithServer(keywords = [...window.keywordWatchSet]) {
    try {
        await apiRequest('/api/sync-watch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_id: window.sseClientId, keywords })
        });
        refreshStatus();
        return true;
    } catch (error) {
        showToast(error.message);
        return false;
    }
}

// ==============================================================================
// 3. DATA MANAGEMENT (RECENT KEYWORDS)
// ==============================================================================

function getRecentKeywords() {
    return storedKeywords(RECENT_KEYWORDS_KEY).slice(0, 10);
}

function saveRecentKeyword(keyword) {
    if (!keyword) return;
    let keywords = getRecentKeywords();
    // Remove duplicate if exists, then add to front
    keywords = keywords.filter(k => k !== keyword);
    keywords.unshift(keyword);
    // Keep only last 10
    if (keywords.length > 10) keywords.pop();
    localStorage.setItem(RECENT_KEYWORDS_KEY, JSON.stringify(keywords));
}

function deleteRecentKeyword(keyword, event) {
    if (event) event.stopPropagation();
    let keywords = getRecentKeywords();
    keywords = keywords.filter(k => k !== keyword);
    localStorage.setItem(RECENT_KEYWORDS_KEY, JSON.stringify(keywords));
    renderRecentKeywords();
}
window.deleteRecentKeyword = deleteRecentKeyword;

function renderRecentKeywords() {
    const container = document.getElementById('recentKeywords');
    if (!container) return;

    const keywords = getRecentKeywords();
    const header = element('div', 'recent-keywords-header');
    header.append(element('span', '', '최근 검색어'));
    container.replaceChildren(header);
    if (!keywords.length) {
        container.append(element('div', 'recent-keywords-empty', '최근 검색어가 없습니다'));
        return;
    }
    const clear = element('button', 'clear-all-btn', '모두 지우기');
    clear.addEventListener('click', clearAllRecentKeywords);
    header.append(clear);
    for (const keyword of keywords) {
        const row = element('div', 'recent-keyword-item');
        row.addEventListener('click', () => handleRecentKeywordClick(keyword));
        const remove = element('span', 'delete-btn', '×');
        remove.addEventListener('click', event => deleteRecentKeyword(keyword, event));
        row.append(element('span', '', keyword), remove);
        container.append(row);
    }
}

function handleRecentKeywordClick(keyword) {
    const input = document.getElementById('keyword');
    if (input) {
        input.value = keyword;
        handleSearch();
        const el = document.getElementById('recentKeywords');
        if (el) el.classList.remove('show');
    }
}
window.handleRecentKeywordClick = handleRecentKeywordClick;

function clearAllRecentKeywords(event) {
    if (event) event.stopPropagation();

    if (!confirm('모든 최근 검색어를 삭제하시겠습니까?')) {
        return;
    }

    localStorage.removeItem(RECENT_KEYWORDS_KEY);

    const el = document.getElementById('recentKeywords');
    if (el) el.classList.remove('show');
}
window.clearAllRecentKeywords = clearAllRecentKeywords;


// ==============================================================================
// 4. UI COMPONENTS & TAB MANAGEMENT
// ==============================================================================

function showLoading(area) {
    area.replaceChildren();
    for (let i = 0; i < 2; i++) {
        const card = element('div', 'skeleton-card');
        for (const style of ['skeleton-title', 'skeleton-text', 'skeleton-text short']) {
            card.append(element('div', 'skeleton ' + style));
        }
        area.append(card);
    }
}

function createSearchTab(keyword, activate = true) {
    const id = 'search-' + (++searchTabCounter) + '-' + Date.now().toString(36);

    // 1. Create Tab Button
    const btn = document.createElement('button');
    btn.className = 'tab-btn';
    btn.dataset.tab = id;
    // Truncate long keywords
    btn.textContent = keyword.length > 20 ? keyword.slice(0, 17) + '…' : keyword;

    const close = document.createElement('span');
    close.textContent = ' ×';
    close.style.marginLeft = '8px';
    close.addEventListener('click', (e) => {
        e.stopPropagation();
        removeSearchTab(id);
    });
    btn.appendChild(close);

    // Insert button before the refresh button
    const navContainer = document.querySelector('.tabs-nav');
    const refreshBtn = document.getElementById('globalRefreshBtn');
    if (navContainer && refreshBtn) {
        navContainer.insertBefore(btn, refreshBtn);
    } else if (navContainer) {
        navContainer.appendChild(btn);
    }

    // 2. Create Tab Panel
    const panel = document.createElement('div');
    panel.className = 'tab-pane';
    panel.id = id;
    panel.dataset.keyword = keyword;
    panel.append(element('div', 'search-panel-content'));
    document.querySelector('.tabs-content').appendChild(panel);

    // Activate and Setup
    if (activate) {
        switchTab(id);
    }
    return panel;
}

function removeSearchTab(id) {
    const btn = document.querySelector(`.tabs-nav [data-tab="${id}"]`);
    const panel = document.getElementById(id);

    if (btn) btn.remove();
    if (panel) {
        // Handle unwatch if it was being watched
        const checkbox = panel.querySelector('.watch-checkbox');
        if (checkbox && checkbox.checked) {
            const keyword = checkbox.dataset.keyword;
            const formData = new FormData();
            formData.append('keyword', keyword);
            formData.append('client_id', window.sseClientId);
            apiRequest('/api/unwatch', { method: 'POST', body: formData }).then(() => {
                window.keywordWatchSet.delete(keyword);
                localStorage.setItem('watchedKeywords', JSON.stringify([...window.keywordWatchSet]));
                renderActiveAlerts();
                refreshStatus();
            }).catch(error => showToast(error.message));
        }

        // Clean up observer
        if (panelObservers.has(id)) {
            try { panelObservers.get(id).disconnect(); } catch (e) { }
            panelObservers.delete(id);
        }
        panel.remove();
    }

    // Switch to the last remaining tab
    const remainingTabs = document.querySelectorAll('.tabs-nav .tab-btn');
    const lastSearchTab = Array.from(remainingTabs).filter(t => t.id !== 'clippingsBtn').pop();

    if (lastSearchTab) {
        switchTab(lastSearchTab.dataset.tab);
    }
}

async function requestResults(keyword, start, refresh = false) {
    const body = new FormData();
    body.append('keyword', keyword);
    body.append('start', start);
    if (refresh) body.append('refresh', 'true');
    try {
        const response = await apiRequest('/search-results', {method: 'POST', body});
        const results = safeFragment(await response.text(), 'search');
        if (!results.querySelector('.news-card, .empty-state')) {
            throw new Error(apiMessages.get('upstream'));
        }
        return results;
    } finally {
        refreshStatus();
    }
}

async function refreshSearchTab(id, refresh = true) {
    const panel = document.getElementById(id);
    if (!panel || panel.dataset.loading) return;
    panel.dataset.loading = 'true';
    panelObservers.get(id)?.disconnect();
    panelObservers.delete(id);
    const area = panel.querySelector('.search-panel-content');
    showLoading(area);
    try {
        const results = await requestResults(panel.dataset.keyword, 1, refresh);
        if (!panel.isConnected) return;
        area.replaceChildren(results);
        const checkbox = area.querySelector('.watch-checkbox');
        if (checkbox) checkbox.checked = window.keywordWatchSet.has(checkbox.dataset.keyword);
        if (!area.querySelector('.news-card')) return;
        const sentinel = element('div', 'panel-sentinel');
        sentinel.append(element('div', 'spinner'), element('span', '', '결과를 불러오는 중...'));
        area.append(sentinel);
        panel.dataset.start = '21';
        setupInfiniteScrollForPanel(panel);
    } catch (error) {
        const message = '검색 실패 · ' + error.message;
        area.replaceChildren(element('p', 'error-state', message));
        showToast(message);
    } finally {
        delete panel.dataset.loading;
    }
}

function switchTab(tabId) {
    if (!tabId) return;

    // Deactivate all
    document.querySelectorAll('.tabs-nav .tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));

    // Activate target
    const tabBtn = document.querySelector(`.tabs-nav [data-tab="${tabId}"]`);
    const panel = document.getElementById(tabId);

    if (tabBtn) tabBtn.classList.add('active');
    if (panel) {
        panel.classList.add('active');
        // Sync toggle state from registry
        const checkbox = panel.querySelector('.watch-checkbox');
        if (checkbox && window.keywordWatchSet) {
            checkbox.checked = window.keywordWatchSet.has(checkbox.dataset.keyword);
        }
    }

    // Toggle Global Refresh Button visibility
    const refreshBtn = document.getElementById('globalRefreshBtn');
    if (refreshBtn) {
        // Only show refresh button for search tabs (not clippings)
        const isSearchTabActive = tabBtn && tabBtn.dataset.tab.startsWith('search-');
        refreshBtn.style.display = isSearchTabActive ? 'block' : 'none';
    }

    // Toggle Initial Message
    const hasSearchResults = !!document.querySelector('.tabs-nav button[data-tab^="search-"]');
    const initialMessage = document.getElementById('initialSearchMessage');
    if (initialMessage) {
        initialMessage.style.display = hasSearchResults ? 'none' : 'block';
    }
}


// ==============================================================================
// 5. INFINITE SCROLL LOGIC
// ==============================================================================

function setupInfiniteScrollForPanel(panel) {
    const sentinel = panel.querySelector('.panel-sentinel');
    if (!sentinel) return;

    // Remove existing observer if any
    if (panelObservers.has(panel.id)) {
        try { panelObservers.get(panel.id).disconnect(); } catch (e) { }
        panelObservers.delete(panel.id);
    }

    let loading = false;
    const observer = new IntersectionObserver(async (entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            if (loading) return;

            loading = true;
            const keyword = panel.dataset.keyword;
            let start = parseInt(panel.dataset.start || '1', 10);

            try {
                const results = await requestResults(keyword, start);
                results.querySelector('.watch-toggle-container')?.remove();
                if (!results.querySelector('.news-card')) {
                    sentinel.textContent = '더 이상 결과가 없습니다';
                    observer.disconnect();
                    return;
                }
                sentinel.before(results);
                panel.dataset.start = String(start + 20);
                loading = false;
            } catch (error) {
                sentinel.textContent = '추가 검색 실패 · ' + error.message;
                observer.disconnect();
            }
        }
    }, {
        root: null,
        rootMargin: '400px'
    });

    observer.observe(sentinel);
    panelObservers.set(panel.id, observer);
}


// ==============================================================================
// 6. SEARCH LOGIC
// ==============================================================================

async function handleSearch() {
    const input = document.getElementById('keyword');
    if (!input) return;

    let keyword = input.value.trim();

    // Aggregating advanced search fields
    const advInclude = document.getElementById('advInclude');
    const advExclude = document.getElementById('advExclude');

    let isAdvancedUsed = false;

    if (advInclude && advInclude.value.trim()) {
        keyword += ` +"${advInclude.value.trim()}"`;
        isAdvancedUsed = true;
    }
    if (advExclude && advExclude.value.trim()) {
        const excludes = advExclude.value.trim().split(/\s+/);
        excludes.forEach(ex => {
            keyword += ` -${ex}`;
        });
        isAdvancedUsed = true;
    }

    if (!keyword.trim()) {
        showToast('검색어를 입력하세요.');
        return;
    }

    // Hide advanced search panel if it was open
    const advancedPanel = document.getElementById('advancedSearchPanel');
    if (advancedPanel) advancedPanel.classList.remove('show');

    // Save to recent keywords (only the base search term)
    saveRecentKeyword(input.value.trim() || keyword);
    const el = document.getElementById('recentKeywords');
    if (el) el.classList.remove('show');

    // Check if tab already exists
    const existingTab = Array.from(document.querySelectorAll('.tab-pane')).find(p => p.dataset.keyword === keyword);
    if (existingTab) {
        switchTab(existingTab.id);
        showToast(`'${keyword}' 탭으로 이동했습니다.`);
        input.value = '';
        return;
    }

    // Create new tab
    const panel = createSearchTab(keyword);
    input.value = '';
    await refreshSearchTab(panel.id, false);
}
window.handleSearch = handleSearch;


// Clipping Logic moved to clipping_service.js


// ==============================================================================
// 8. INITIALIZATION
// ==============================================================================

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('logoutBtn').addEventListener('click', logout);
    document.querySelector('.theme-btn').addEventListener('click', () => window.toggleTheme());
    document.querySelector('.btn-hero-cta')?.addEventListener('click', () => input.focus());
    document.querySelector('.tabs-content').addEventListener('change', event => {
        if (event.target.matches('.watch-checkbox')) toggleKeywordWatch(event.target);
    });
    refreshStatus();
    setInterval(refreshStatus, 60000);

    // 1. Search Bar Event Listeners
    const searchBtn = document.getElementById('searchBtn');
    const input = document.getElementById('keyword');
    const recentKeywords = document.getElementById('recentKeywords');

    if (searchBtn) searchBtn.addEventListener('click', handleSearch);

    if (input) {
        input.addEventListener('keypress', (e) => { if (e.key === 'Enter') handleSearch(); });

        input.addEventListener('focus', () => {
            renderRecentKeywords();
            if (getRecentKeywords().length > 0) recentKeywords.classList.add('show');
        });

        input.addEventListener('blur', () => {
            // Delay hiding to allow click events on items
            setTimeout(() => { recentKeywords.classList.remove('show'); }, 200);
        });
    }

    // 1-1. Advanced Search Toggle
    const advancedToggleBtn = document.getElementById('advancedSearchToggleBtn');
    const advancedPanel = document.getElementById('advancedSearchPanel');

    if (advancedToggleBtn && advancedPanel) {
        advancedToggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            advancedPanel.classList.toggle('show');
            if (recentKeywords) recentKeywords.classList.remove('show');
        });

        // Prevent clicks inside panel from closing the panel accidentally or bubbling up
        advancedPanel.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        // Listeners for advanced inputs enter key
        const advInclude = document.getElementById('advInclude');
        const advExclude = document.getElementById('advExclude');
        if (advInclude) advInclude.addEventListener('keypress', (e) => { if (e.key === 'Enter') handleSearch(); });
        if (advExclude) advExclude.addEventListener('keypress', (e) => { if (e.key === 'Enter') handleSearch(); });
    }

    // Close dropdowns when clicking outside
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-box') && !e.target.closest('#advancedSearchPanel')) {
            if (advancedPanel) advancedPanel.classList.remove('show');
        }
    });

    // 2. Tab Navigation
    const tabsNav = document.querySelector('.tabs-nav');
    if (tabsNav) {
        tabsNav.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-tab]');
            if (!btn) return;

            const tabId = btn.dataset.tab;
            if (tabId === 'clippings') loadClippingsTab();
            switchTab(tabId);
        });
    }

    // 3. Global Refresh Button
    const globalRefreshBtn = document.getElementById('globalRefreshBtn');
    if (globalRefreshBtn) {
        globalRefreshBtn.addEventListener('click', () => {
            const activeTab = document.querySelector('.tab-pane.active');
            if (activeTab && activeTab.id && activeTab.id.startsWith('search-')) {
                refreshSearchTab(activeTab.id);
            }
        });
    }

    // 4. Load Default Search Tabs
    async function loadDefaultSearch() {
        const keywords = ['방송미디어통신심의위원회', '방송미디어통신위원회', '과방위'];
        for (const kw of keywords) {
            if (sessionEnded) break;
            if ([...document.querySelectorAll('.tab-pane')].some(p => p.dataset.keyword === kw)) continue;
            await refreshSearchTab(createSearchTab(kw, false).id, false);
        }
    }


    // 5. Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (document.activeElement === input) {
                input.blur();
            }
        }
    });

    // 5-1. Scroll Controls Logic
    const scrollControls = document.getElementById('scrollControls');
    const scrollTopBtn = document.getElementById('scrollTopBtn');
    const scrollBottomBtn = document.getElementById('scrollBottomBtn');

    if (scrollControls) {
        window.addEventListener('scroll', () => {
            if (window.scrollY > 300) {
                scrollControls.classList.add('show');
            } else {
                scrollControls.classList.remove('show');
            }
        });
    }

    if (scrollTopBtn) {
        scrollTopBtn.addEventListener('click', () => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    if (scrollBottomBtn) {
        scrollBottomBtn.addEventListener('click', () => {
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        });
    }

    // 6. Theme Toggle (Dark Mode)
    window.toggleTheme = function () {
        document.body.classList.toggle('dark-mode');
        const isDark = document.body.classList.contains('dark-mode');
        localStorage.setItem('theme', isDark ? 'dark' : 'light');

        const btn = document.querySelector('.theme-btn');
        if (btn) btn.textContent = isDark ? '☀️' : '🌙';

        // Toggle Toast UI Editor theme class if it exists
        if (window.clippingEditor) {
            const editorUI = document.querySelector('.toastui-editor-defaultUI');
            if (editorUI) {
                if (isDark) {
                    editorUI.classList.add('toastui-editor-dark');
                } else {
                    editorUI.classList.remove('toastui-editor-dark');
                }
            }
        }
    };

    // Load saved theme
    const savedTheme = localStorage.getItem('theme');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
        const btn = document.querySelector('.theme-btn');
        if (btn) btn.textContent = '☀️';
    }

    // 7. SSE Notifications & Desktop Alerts
    function showBrowserNotification(message) {
        if (!("Notification" in window)) return;

        if (Notification.permission === "granted") {
            const notification = new Notification("뉴스 클리핑 알림", {
                body: message,
                icon: '/static/img/logo.png'
            });
            notification.addEventListener('click', function() {
                window.focus();
                this.close();
            });
        }
    }

    let sseWatchdog = null;
    const RECENT_NOTIF_CACHE = new Set(); // To prevent duplicate toasts during catch-up

    function initSSE() {
        if (sessionEnded) return;
        if (window.eventSource) {
            window.eventSource.close();
        }

        const url = `/api/stream/notifications?client_id=${encodeURIComponent(window.sseClientId)}`;
        const eventSource = new EventSource(url);
        window.eventSource = eventSource;

        const resetWatchdog = () => {
            if (sseWatchdog) clearTimeout(sseWatchdog);
            sseWatchdog = setTimeout(() => {
                console.warn('SSE Watchdog: No activity for 45s, reconnecting...');
                initSSE();
            }, 45000);
        };

        eventSource.onopen = () => {
            console.log('SSE connection opened');
            resetWatchdog();
        };

        eventSource.onmessage = function (event) {
            resetWatchdog();
            if (event.data) {
                // Heartbeat check (skip ": ping")
                if (event.data === 'ping') return;

                // Client ID Confirmation
                if (event.data.startsWith('connected:')) {
                    const cid = event.data.split(':')[1];
                    console.log('SSE Connected as:', cid);

                    // 🔄 Absolute Sync: Send the ENTIRE current watch list to the server
                    // This ensures any ghost keywords are removed on the server side
                    if (window.keywordWatchSet) {
                        syncAlertsWithServer();
                        renderActiveAlerts();
                    }
                    return;
                }

                // 3. Auto-Refresh Logic
                const match = event.data.match(/\[(.*?)\]/);
                if (match && match[1]) {
                    const notifyKeyword = match[1];

                    // Only show notifications and refresh if the user HAS enabled alerts for this keyword
                    if (window.keywordWatchSet && window.keywordWatchSet.has(notifyKeyword)) {

                        // Prevent duplicate toasts (especially during catch-up)
                        const notifKey = `${notifyKeyword}:${event.data}`;
                        if (RECENT_NOTIF_CACHE.has(notifKey)) return;

                        RECENT_NOTIF_CACHE.add(notifKey);
                        setTimeout(() => RECENT_NOTIF_CACHE.delete(notifKey), 10000); // 10s expiry

                        // 1. UI Toast
                        showToast('🔔 ' + event.data);

                        // 2. Browser Desktop Notification
                        showBrowserNotification(event.data);

                        // 3. Auto-Refresh matching tabs
                        document.querySelectorAll('.tab-pane').forEach(panel => {
                            if (panel.dataset.keyword === notifyKeyword) {
                                console.log(`Auto-refreshing tab ${panel.id} for keyword: ${notifyKeyword}`);
                                refreshSearchTab(panel.id);
                            }
                        });
                    }
                }
            }
        };

        eventSource.onerror = (e) => {
            console.warn('SSE connection error, will retry...', e);
            if (sseWatchdog) clearTimeout(sseWatchdog);
            eventSource.close();
            refreshStatus();
            setTimeout(initSSE, 5000);
        };
    }

    try {
        initSSE();

        // Request Permission on first user interaction
        const requestPermissionOnce = () => {
            if ("Notification" in window && Notification.permission === "default") {
                Notification.requestPermission();
            }
            document.removeEventListener('click', requestPermissionOnce);
        };
        document.addEventListener('click', requestPermissionOnce);

    } catch (e) {
        console.error('SSE initialization error:', e);
    }

    // Load default search tabs on startup
    loadDefaultSearch();
});