(function () {
    'use strict';
    function read(key, fallback = '') {
        try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; }
    }
    function write(key, value) {
        try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
    }
    function readArray(key) {
        try {
            const value = JSON.parse(read(key, '[]'));
            return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
        } catch (_) { return []; }
    }
    function toast(message) {
        const container = document.getElementById('toastContainer');
        if (!container) return;
        const item = document.createElement('div');
        item.className = 'toast';
        item.textContent = message;
        container.append(item);
        while (container.children.length > 2) container.firstElementChild.remove();
        requestAnimationFrame(() => item.classList.add('show'));
        setTimeout(() => { item.classList.remove('show'); setTimeout(() => item.remove(), 300); }, 4500);
    }
    const apiMessages = new Map(Object.entries({
        unauthorized: '로그인이 만료되었습니다. 다시 로그인해 주세요.',
        csrf: '보안 토큰이 만료되었습니다. 페이지를 새로고침해 주세요.',
        invalid_request: '검색어나 요청 내용을 확인해 주세요.',
        naver_auth: '네이버 API 인증에 실패했습니다. 관리자에게 문의해 주세요.',
        quota: 'API 사용 한도를 모두 소진했습니다.',
        rate_limit: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
        network: '네트워크 연결을 확인한 후 다시 시도해 주세요.',
        upstream: '네이버 뉴스 응답에 문제가 있습니다. 잠시 후 다시 시도해 주세요.',
        internal: '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
    }));

    function safeUrl(value) {
        if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) ||
            /[\s\x00-\x1f\x7f\\<>"`]/.test(value)) return '';
        try {
            const parsed = new URL(value);
            return parsed.hostname && !parsed.username && !parsed.password ? value : '';
        } catch {
            return '';
        }
    }


    let expired = false;

    function failure(code, status) {
        return Object.assign(new Error(apiMessages.get(code) || apiMessages.get('internal')), { status });
    }

    async function request(url, options = {}) {
        if (!/^\/[a-z0-9/-]+$/.test(url) || url.startsWith('//')) throw failure('invalid_request');
        if (expired && url !== '/api/session') throw failure('unauthorized', 401);
        const headers = {...options.headers};
        if (options.method?.toUpperCase() === 'POST') {
            const token = document.querySelector('meta[name="csrf-token"]')?.content;
            if (!token) throw failure('csrf', 403);
            headers['X-CSRF-Token'] = token;
        }
        let response;
        try {
            response = await fetch(url, {...options, headers, mode:'same-origin', redirect:'manual', cache:'no-store'});
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            throw failure('network');
        }
        const notice = document.getElementById('sessionNotice');
        if (response.status === 401 || response.redirected || response.type === 'opaqueredirect') {
            expired = true;
            if (notice) notice.hidden = false;
            window.NewsAlerts?.pause();
            throw failure('unauthorized', 401);
        }
        if (!response.ok) {
            const data = await response.json().catch(() => null);
            throw failure(data?.error || (response.status === 403 ? 'csrf' : 'internal'), response.status);
        }
        if (expired && url === '/api/session') {
            // A new login in another tab rotates the token. Keep this page's draft intact.
            const home = await fetch('/', {mode:'same-origin', cache:'no-store', redirect:'error'});
            const template = document.createElement('template');
            template.innerHTML = await home.text();
            const token = template.content.querySelector('meta[name="csrf-token"]')?.content;
            if (!home.ok || !token) throw failure('unauthorized', 401);
            document.querySelector('meta[name="csrf-token"]').content = token;
            expired = false;
            if (notice) notice.hidden = true;
        }
        return response;
    }

    async function logout() {
        try {
            const response = await request('/logout', {method:'POST'});
            if (response.status !== 204) throw failure('internal');
            expired = true;
            window.NewsAlerts?.pause();
            location.replace('/login');
        } catch (error) { toast(error.message); }
    }

    // Allow only the elements in the result template and local sprite references.
    function resultsFragment(html) {
        const template = document.createElement('template');
        template.innerHTML = html;
        const root = template.content;
        for (const node of root.querySelectorAll('*')) {
            const tag = node.localName;
            if (['svg', 'use'].includes(tag)) {
                if (node.namespaceURI !== 'http://www.w3.org/2000/svg') { node.remove(); continue; }
            } else if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
                !/^(section|div|span|button|form|label|input|a|h2|h3|p|mark|b|strong)$/.test(tag)) {
                node.remove();
                continue;
            }
            for (const {name, value} of [...node.attributes]) {
                if (/^(class|viewBox|role|type|value|title|required|disabled|focusable|aria-[\w-]+|data-[\w-]+)$/.test(name)) continue;
                if (tag === 'use' && name === 'href' && /^\/static\/icons\.svg\?v=motion-1#[a-z0-9-]+$/.test(value)) continue;
                if (tag === 'a' && name === 'href' && safeUrl(value)) continue;
                node.removeAttribute(name);
            }
            if (tag === 'a') {
                if (!node.hasAttribute('href')) node.remove();
                node.target = '_blank';
                node.rel = 'noopener noreferrer';
            }
            if (node.classList.contains('news-card')) {
                node.dataset.link = safeUrl(node.dataset.link);
                node.dataset.originallink = safeUrl(node.dataset.originallink);
            }
        }
        const list = root.querySelector('.search-results-list');
        if (!list?.querySelector('.news-items') || !list.querySelector('.news-card, .empty-state')) {
            throw failure('upstream');
        }
        root.replaceChildren(list);
        return root;
    }

    let statusVersion = 0;
    async function refreshStatus() {
        const version = ++statusVersion;
        const status = document.getElementById('apiStatus');
        if (!status || expired) return;
        try {
            const response = await request('/api/status');
            const data = await response.json();
            if (version !== statusVersion) return;
            const last = data.last_success ? new Date(data.last_success).toLocaleString('ko-KR') : '없음';
            status.textContent = [
                'API ' + (data.limited ? '제한 중' : '제한 없음'),
                '사용 ' + data.used + ' / ' + data.limit + '회 (남은 횟수 ' + data.remaining + ')',
                '마지막 성공 ' + last, '알림 ' + data.active_keywords + '개',
                '확인 간격 ' + data.interval_seconds + '초', data.policy,
                data.error && (apiMessages.get(data.error) || apiMessages.get('internal'))
            ].filter(Boolean).join(' · ');
        } catch (error) {
            if (version !== statusVersion) return;
            status.textContent = 'API 상태 확인 실패 · ' + (error instanceof SyntaxError ? apiMessages.get('internal') : error.message);
        }
    }

    function download(text, filename, type = 'text/plain;charset=utf-8') {
        const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function icon(name) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add('icon'); svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `/static/icons.svg?v=motion-1#${name}`); svg.append(use);
        return svg;
    }
    window.NewsUI = { read, write, readArray, toast, request, download, icon, safeUrl, resultsFragment, refreshStatus, logout };
    window.addEventListener('focus', () => {
        if (expired && !window.NewsAlerts?.watching()) request('/api/session').catch(() => {});
    });
    window.showToast = toast;
}());
