(function () {
'use strict';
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

const editorTags = new Set(('p div span br hr a strong b em i s del u pre code blockquote ul ol li ' +
    'h1 h2 h3 h4 h5 h6 table thead tbody tr th td').split(' '));

function sanitizeEditorHTML(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const clean = element('div');
    function copy(source,parent) {
        for (const child of source.childNodes) {
            if (child.nodeType === 3) { parent.append(child.textContent); continue; }
            if (!editorTags.has(child.localName) || child.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
            const node = element(child.localName);
            if (child.localName === 'a') {
                const url = safeUrl(child.getAttribute('href'));
                if (url) { node.href = url; node.target = '_blank'; node.rel = 'noopener noreferrer'; }
            }
            copy(child,node);
            parent.append(node);
        }
    }
    copy(template.content,clean);
    return clean.innerHTML;
}

// A generated report and its optional hand-edited version are separate documents.
const sections = ['위원회 관련', '방송·통신 관련', '유관기관 관련', '기타'];
const reportsKey = 'news.reports.v1';
const blankReport = () => ({items: [], manual: null});
const koreaDay = date => new Date(+date + 9 * 3600000).toISOString().slice(0, 10);
const validDay = day => /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
const oneLine = text => String(text || '').replace(/[\r\n\t]+/g, ' ').trim();

function renderReport(report) {
    return sections.map(section => {
        const lines = ['■ ' + section];
        for (const row of report.items.filter(a => a.category === section)) {
            const date = new Date(row.published);
            const stamp = Number.isFinite(+date) ? ' (' + koreaDay(date).slice(5).replace('-', '.') + '.)' : '';
            lines.push('▷ ' + oneLine(row.source) + ' : ' + oneLine(row.title) + stamp, row.original || row.naver);
        }
        return lines.join('\n') + '\n\n';
    }).join('');
}

function validateBackup(data) {
    const invalid = () => { throw new Error('보고서 형식이 올바르지 않습니다. 원본을 보존했습니다.'); };
    if (typeof data?.active !== "string" || data?.version !== 1 || !validDay(data.active) || !data.days?.[data.active] ||
        (data.legacy !== null && typeof data.legacy !== 'string')) invalid();
    for (const [day, report] of Object.entries(data.days)) {
        if (!validDay(day) || !Array.isArray(report?.items) ||
            (report.markdown != null && typeof report.markdown !== 'string') ||
            (report.manual !== null && typeof report.manual !== 'string')) invalid();
        const seen = new Set();
        for (const row of report.items) {
            if (!row || !sections.includes(row.category) ||
                !['title','source','published','original','naver','created','memo'].every(k => typeof row[k] === 'string') ||
                !(row.naver || row.original) || !Number.isFinite(Date.parse(row.created)) ||
                !Array.isArray(row.aliases) || !row.aliases.every(id => /^[a-f0-9]{64}$/.test(id)) ||
                [row.naver,row.original].some(url => url && !safeUrl(url))) invalid();
            const keys = [...row.aliases, row.naver, row.original].filter(Boolean);
            if (keys.some(key => seen.has(key))) invalid();
            keys.forEach(key => seen.add(key));
        }
    }
    return data;
}

function createReports() {
    let saved = localStorage.getItem(reportsKey);
    const legacy = localStorage.getItem('clippedTextContent');
    const today = koreaDay(new Date());
    let data = saved === null ? {version:1, legacy, active:today, days:{
        [today]: {items:[], manual:legacy === renderReport(blankReport()) ? null : legacy}
    }} : validateBackup(JSON.parse(saved));
    let previous = null;
    const current = () => data.days[data.active];
    const text = () => current().manual ?? renderReport(current());
    function commit(next, allowUndo = true) {
        const raw = JSON.stringify(next);
        validateBackup(JSON.parse(raw));
        if (localStorage.getItem(reportsKey) !== saved)
            throw new Error('다른 탭에서 보고서가 바뀌었습니다. 편집 내용을 복사하고 새로고침해 주세요.');
        localStorage.setItem(reportsKey,raw);
        if (localStorage.getItem(reportsKey) !== raw) throw new Error('저장 확인 실패');
        previous = allowUndo ? data : null;
        saved = raw;
        data = next;
    }
    function update(fn) {
        const next = JSON.parse(JSON.stringify(data));
        fn(next.days[next.active], next);
        commit(next);
    }
    function has(card) {
        const keys = [safeUrl(card.link), safeUrl(card.originallink), ...(card.aliases || '').split(',')].filter(Boolean);
        const normalize = value => window.ClippingDocument?.normalizeUrl(value) || value;
        const urls = keys.filter(safeUrl).map(normalize);
        if (current().manual && window.ClippingDocument && current().manual.split(/\r?\n/).some(line =>
            urls.includes(normalize(window.ClippingDocument.extractStandaloneUrl(line))))) return true;
        return current().items.some(row => urls.includes(normalize(row.original)) || urls.includes(normalize(row.naver)) || keys.some(key => row.aliases.includes(key) || key === row.original || key === row.naver));
    }
    return {
        changed: () => localStorage.getItem(reportsKey) !== saved,
        current, text, has, get data(){ return data; }, get canUndo(){ return !!previous; },
        add(card,category) {
            if (has(card)) return false;
            const original = safeUrl(card.originallink), naver = safeUrl(card.link);
            if (!original && !naver) throw new Error('사용할 수 있는 기사 링크가 없습니다.');
            update(report => report.items.push({title:oneLine(card.title), source:oneLine(card.source),
                published:card.pubdate || '', original, naver, category, created:new Date().toISOString(),
                aliases:(card.aliases || '').split(',').filter(Boolean), memo:''}));
            return true;
        },
        edit: (value,markdown=null) => update(r => {r.manual = value; r.markdown = markdown;}),
        change: (i,values) => update(r => Object.assign(r.items[i],values)),
        remove: i => update(r => r.items.splice(i,1)),
        move(i,step) {
            const items = current().items;
            let j = i + step;
            while (items[j] && items[j].category !== items[i].category) j += step;
            if (items[j]) update(r => { [r.items[i],r.items[j]] = [r.items[j],r.items[i]]; });
        },
        select(day,clone=false) {
            if (typeof day !== 'string' || !validDay(day)) throw new Error('보고 날짜를 확인해 주세요.');
            if (clone && data.days[day]) throw new Error('복제할 날짜에 이미 보고서가 있습니다.');
            update((r,next) => {
                next.days[day] ??= clone ? JSON.parse(JSON.stringify(r)) : blankReport();
                next.active = day;
            });
        },
        clear: () => update((r,next) => {next.days[next.active] = blankReport();}),
        undo: () => { if (previous) commit(previous,false); },
        export: () => JSON.stringify(data,null,2),
        restore: raw => commit(validateBackup(JSON.parse(raw)))
    };
}

let reports;
try {
    window.reports = reports = createReports();
} catch {
    window.reportLoadError = '기존 저장소를 읽지 못했습니다. 원본을 보존하기 위해 저장을 중지했습니다.';
}
window.isClipped = card => reports?.has(card) || false;

function reportError(error) {
    window.NewsUI.toast(window.reportLoadError || error.message);
}
function modifyReport(action) { return window.modifyClippingReport(action); }
function downloadReport(name, body, type) {
    const anchor = element('a');
    anchor.href = URL.createObjectURL(new Blob([body],{type}));
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href),1000);
}

function renderControls() {
    const root = document.getElementById('report-controls');
    if (!root) return;
    const {active,days,legacy} = reports.data;
    const report = reports.current();
    const status = element('p','report-status');
    status.id = 'report-status';
    status.setAttribute('role','status');
    status.textContent = active + ' · ' + report.items.length + '건 · ' +
        (report.manual === null ? '기사 목록과 연동 중' : '자유 편집본 사용 중 · 기사 목록 변경은 편집본에 자동 반영되지 않습니다.');
    const tools = element('div','report-tools');
    function button(parent,label,action) {
        const btn = element('button','btn-small report-action',label);
        btn.type = 'button';
        btn.addEventListener('click',action);
        parent.append(btn);
        return btn;
    }
    const date = element('input');
    date.type = 'date';
    date.value = active;
    date.setAttribute('aria-label','열거나 복제할 보고 날짜');
    tools.append(date);
    button(tools,'열기 / 새 초안',()=>modifyReport(()=>reports.select(date.value)));
    button(tools,'해당 날짜로 복제',()=>modifyReport(()=>reports.select(date.value,true)));
    const query = element('input');
    query.type = 'search';
    query.placeholder = '날짜·제목·본문·메모 검색';
    query.setAttribute('aria-label','저장한 보고서 검색');
    const list = element('select');
    list.setAttribute('aria-label','보고서 목록');
    function find() {
        list.replaceChildren(new Option('지난 보고서 선택',''));
        for (const day of Object.keys(days).sort().reverse()) {
            const r = days[day];
            const haystack = [day,r.manual,renderReport(r),...r.items.map(i=>i.memo)].join(' ').toLowerCase();
            if (haystack.includes(query.value.toLowerCase())) list.add(new Option(day+' · '+r.items.length+'건',day));
        }
    }
    find();
    query.addEventListener('input',find);
    list.addEventListener('change',()=>list.value && modifyReport(()=>reports.select(list.value)));
    tools.append(query,list);
    button(tools,'되돌리기',()=>modifyReport(()=>reports.undo())).disabled = !reports.canUndo;
    if (report.manual !== null) {
        button(tools,'목록을 텍스트로 저장',()=>downloadReport(active+'-목록.txt',renderReport(report),'text/plain;charset=utf-8'));
        button(tools,'목록 연동으로 전환',()=>{
            if (confirm('자유 편집본을 기사 목록 양식으로 교체할까요? 전환 직후 되돌릴 수 있습니다.'))
                modifyReport(()=>reports.edit(null));
        });
    }
    if (legacy !== null) button(tools,'기존 원문 복원',()=>{
        if (confirm('이 날짜의 편집본에 기존 클리핑 원문을 복원할까요?')) modifyReport(()=>reports.edit(legacy));
    });
    button(tools,'텍스트 저장',()=>downloadReport(active+'.txt',reports.text(),'text/plain;charset=utf-8'));
    button(tools,'전체 JSON 백업',()=>downloadReport('뉴스클리핑-'+active+'.json',reports.export(),'application/json'));
    const file = element('input');
    file.type = 'file';
    file.accept = '.json';
    file.addEventListener('change',async()=>{
        try {
            if (!file.files[0]) return;
            const raw = (await file.files[0].text()).replace(/^\uFEFF/,'');
            const parsed = validateBackup(JSON.parse(raw));
            if (confirm(Object.keys(parsed.days).length+'일분으로 전체 보고서를 교체할까요? 현재 내용을 먼저 다운로드합니다.')) {
                downloadReport('복원전-'+active+'.json',reports.export(),'application/json');
                modifyReport(()=>reports.restore(raw));
            }
        } catch(error) { reportError(error); }
        finally { file.value = ''; }
    });
    button(tools,'JSON 복원',()=>file.click());
    const rows = element('div','report-rows');
    for (const category of sections) {
        report.items.forEach((item,i)=>{
            if (item.category !== category) return;
            const row = element('div','report-row');
            const title = element('a','report-title',item.source+' · '+item.title);
            title.href = item.original || item.naver;
            title.target = '_blank';
            title.rel = 'noopener noreferrer';
            const select = element('select');
            select.setAttribute('aria-label','분류 변경');
            sections.forEach(s=>select.add(new Option(s,s,false,s===category)));
            select.addEventListener('change',()=>modifyReport(()=>reports.change(i,{category:select.value})));
            const memo = element('input');
            memo.placeholder = '내부 메모';
            memo.setAttribute('aria-label','내부 메모');
            memo.value = item.memo;
            memo.addEventListener('change',()=>{
                try { reports.change(i,{memo:memo.value}); }
                catch(error) { reportError(error); }
            });
            row.append(title,select,memo);
            button(row,'↑',()=>modifyReport(()=>reports.move(i,-1))).setAttribute('aria-label','위로 이동');
            button(row,'↓',()=>modifyReport(()=>reports.move(i,1))).setAttribute('aria-label','아래로 이동');
            button(row,'삭제',()=>modifyReport(()=>reports.remove(i)));
            rows.append(row);
        });
    }
    root.replaceChildren(status,tools,rows);
}


function editorValue(text) {
    return reports.current().markdown ?? text.replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/([\\*_`~\[\]|])/g,'\\$1');
}


window.ReportTools = {
    renderControls, sanitizeEditorHTML, editorValue,
    reload() { reports = window.reports = createReports(); }
};
})();
