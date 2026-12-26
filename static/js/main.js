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

function createSearchTab(keyword, activate = true) {
    const id = 'search-' + (++searchTabCounter) + '-' + Date.now().toString(36);

    // 1. Create Tab Button
    const btn = document.createElement('button');
    btn.className = 'tab-btn';
    btn.dataset.tab = id;
    btn.title = keyword;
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
        const state = searches.get(id);
        if (state) cancelRequest(state);
        searches.delete(id);
        renderSearches();
        panel.remove();
    }

    // Switch to the last remaining tab
    const remainingTabs = document.querySelectorAll('.tabs-nav .tab-btn');
    const lastSearchTab = Array.from(remainingTabs).filter(t => t.id !== 'clippingsBtn').pop();

    if (lastSearchTab) {
        switchTab(lastSearchTab.dataset.tab);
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

    if (tabBtn) {
        tabBtn.classList.add('active');
        tabBtn.scrollIntoView({block:'nearest', inline:'nearest'});
    }
    window.scrollTo({top:0, behavior:'instant'});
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
// 5. Search

async function handleSearch() {
    const input = document.getElementById('keyword');
    if (!input) return;

    const keyword = buildQuery(input.value, document.getElementById('advInclude').value,
        document.getElementById('advExclude').value);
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

        document.getElementById('applySearch').addEventListener('click', handleSearch);
        advancedPanel.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                handleSearch();
            }
        });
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
        const keywords = defaultKeywords();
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

    initSearchTools();
    initAlerts();

    // Load default search tabs on startup
    loadDefaultSearch();
});
