// Home is a view over the loaded tabs and local report. It never calls Naver.
window.renderWork = function () {
    const counts = document.getElementById('workCounts');
    if (!counts) return;
    if (reports) {
        const items = reports.current().items;
        document.getElementById('workDate').textContent =
            reports.data.active + '  ·  총 ' + items.length + '건' +
            (reports.data.active === koreaDay(new Date()) ? '' : '  ·  오늘과 다른 날짜에 저장 중');
        counts.replaceChildren(...sections.map(section => {
            const block = element('div','',section);
            block.append(element('strong','',items.filter(i=>i.category === section).length+'건'));
            return block;
        }));
        document.getElementById('clippingsBtn').textContent = '클리핑 모음 · ' + items.length;
    } else counts.textContent = window.reportLoadError;
    const tabs = document.getElementById('workTabs');
    tabs.replaceChildren(...[...searches].map(([id,state])=>{
        const btn = action(state.panel.dataset.keyword,()=>switchTab(id));
        btn.append(element('span','',state.total === undefined ? state.notice.textContent || '조회 중' :
            '표시 ' + state.visible + '건 · 안 읽음 ' + state.cards.filter(c=>!c.hidden && !c.read).length+'건'));
        return btn;
    }));
    if (!tabs.childElementCount) tabs.textContent = '상단에서 검색하거나 시작 검색어를 저장하세요.';
};

document.addEventListener('DOMContentLoaded',()=>{
    const open = document.getElementById('openReport');
    if (!open) return;
    open.addEventListener('click',()=>document.getElementById('clippingsBtn').click());
    const stream = document.getElementById('streamStatus');
    const api = document.getElementById('apiStatus');
    function health() {
        const summary = document.getElementById('healthText');
        const issue = /실패|오류|제한 중|끊김|소진|문제|너무 많|네트워크/.test(stream.textContent+api.textContent);
        summary.classList.toggle('attention',issue);
        const remaining = api.textContent.match(/남은 횟수 (\d+)/);
        summary.textContent = (issue ? '확인 필요' : stream.textContent.split(' · ')[0]) +
            (remaining ? ' · API 잔여 ' + remaining[1] : '') + ' · 상세';
    }
    const observer = new MutationObserver(health);
    for (const node of [stream,api]) observer.observe(node,{childList:true});
    health();
    renderWork();
});
