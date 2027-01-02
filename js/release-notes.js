// 更新紀錄畫面：資料來自 js/release-info.js（建置時會驗證與 APP_VERSION 同步）。
// APP_VERSION 定義在 js/version.js，RELEASE_INFO 由 scripts/build.mjs 在發佈時確認版本一致。
function releaseMonthDay(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    return m ? `${m[1]} 年 ${Number(m[2])} 月 ${Number(m[3])} 日` : String(dateStr || '');
}

function renderReleaseNotes() {
    const root = document.getElementById('release-notes-root');
    if (!root) return;
    const list = (typeof RELEASE_INFO !== 'undefined' && Array.isArray(RELEASE_INFO)) ? RELEASE_INFO : [];
    if (list.length === 0) {
        root.innerHTML = '<div class="release-empty">目前沒有更新紀錄。</div>';
        return;
    }
    root.innerHTML = list.map(entry => {
        const current = entry.version === (typeof APP_VERSION === 'string' ? APP_VERSION : '');
        const range = entry.range && entry.range !== entry.version ? `<span class="release-range">${escapeHtml(entry.range)}</span>` : '';
        const items = (entry.items || []).map(text => `<li>${escapeHtml(text)}</li>`).join('');
        return `<article class="release-entry${current ? ' current' : ''}">
            <div class="release-head">
                <span class="release-version">${escapeHtml(entry.version || '')}</span>
                ${current ? '<span class="release-current-badge">目前版本</span>' : ''}
                ${range}
                <span class="release-date">${escapeHtml(releaseMonthDay(entry.date))}</span>
            </div>
            <div class="release-title">${escapeHtml(entry.title || '')}</div>
            <ul class="release-items">${items}</ul>
        </article>`;
    }).join('');
    if (typeof RELEASE_BUILD_AT === 'string' && RELEASE_BUILD_AT) {
        root.insertAdjacentHTML('beforeend', `<div class="release-built">本頁資料產自 ${escapeHtml(RELEASE_BUILD_AT)} 的建置</div>`);
    }
}
