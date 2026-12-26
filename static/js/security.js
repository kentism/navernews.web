// Shared by the search and clipping tabs. Only call with application routes.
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

let sessionEnded = false;

function endSession() {
    if (sessionEnded) return;
    sessionEnded = true;
    window.eventSource?.close();
    location.replace('/login');
}

async function apiRequest(path, options = {}) {
    if (sessionEnded) throw new Error(apiMessages.get('unauthorized'));
    const headers = {...options.headers};
    if (options.method === 'POST') {
        const token = document.querySelector('meta[name="csrf-token"]')?.content;
        if (!token) throw new Error(apiMessages.get('csrf'));
        headers['X-CSRF-Token'] = token;
    }
    let response;
    try {
        response = await fetch(path, {...options, headers, mode: 'same-origin', redirect: 'error', cache: 'no-store'});
    } catch {
        throw new Error(apiMessages.get('network'));
    }
    if (response.ok) return response;
    const data = await response.json().catch(() => null);
    const code = response.status === 401 ? 'unauthorized' :
        data?.error || (response.status === 403 ? 'csrf' : 'internal');
    if (code === 'unauthorized') endSession();
    throw new Error(apiMessages.get(code) || apiMessages.get('internal'));
}

async function logout() {
    try {
        await apiRequest('/logout', {method: 'POST'});
        endSession();
    } catch (error) {
        showToast(error.message);
    }
}

let statusVersion = 0;
async function refreshStatus() {
    const version = ++statusVersion;
    const status = document.getElementById('apiStatus');
    if (!status || sessionEnded) return;
    try {
        const response = await apiRequest('/api/status');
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

function storedKeywords(key) {
    try {
        const list = JSON.parse(localStorage.getItem(key));
        return Array.isArray(list) ? list.filter(k => typeof k === 'string' && k.trim()) : [];
    } catch {
        return [];
    }
}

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

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Parse into inert template content. Only rebuilt HTML nodes enter the live document.
// Editor content cannot supply application classes, IDs, or action data.
const fragmentTags = new Set('div span button input label a h2 h3 p mark hr br'.split(' '));
const editorTags = new Set(('p div span br hr a strong b em i s del u pre code blockquote ul ol li ' +
    'h1 h2 h3 h4 h5 h6 table thead tbody tr th td img').split(' '));
const fragmentAttributes = new Set(('class data-keyword data-category data-title data-link data-source ' +
    'data-pubdate data-originallink data-domain data-article-id data-aliases').split(' '));
const clippingIds = new Set(['editor', 'alertManagerSection', 'activeAlertList', 'clearAllAlertsBtn', 'copyTextBtn', 'clearTextBtn']);

function safeFragment(html, kind) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const editor = kind === 'editor';
    const allowed = editor ? editorTags : fragmentTags;
    function copy(source, parent) {
        for (const child of source.childNodes) {
            if (child.nodeType === 3) {
                parent.append(child.textContent);
                continue;
            }
            const tag = child.localName;
            if (!allowed.has(tag) || child.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
            const node = element(tag);
            if (!editor) {
                for (const {name, value} of child.attributes) {
                    if (fragmentAttributes.has(name)) {
                        node.setAttribute(name, ['data-link', 'data-originallink'].includes(name) ? safeUrl(value) : value);
                    }
                }
                if (kind === 'clippings' && clippingIds.has(child.id)) node.id = child.id;
                if (tag === 'input') node.type = 'checkbox';
                if (tag === 'button') node.type = 'button';
            }
            if (tag === 'a') {
                const url = safeUrl(child.getAttribute('href'));
                if (url) {
                    node.href = url;
                    node.target = '_blank';
                    node.rel = 'noopener noreferrer';
                }
            }
            if (tag === 'img') {
                const url = safeUrl(child.getAttribute('src'));
                if (!url) continue;
                node.src = url;
                node.alt = child.alt;
            }
            copy(child, node);
            parent.append(node);
        }
    }
    const fragment = document.createDocumentFragment();
    copy(template.content, fragment);
    return fragment;
}

function sanitizeEditorHTML(html) {
    const container = element('div');
    container.append(safeFragment(html, 'editor'));
    return container.innerHTML;
}
