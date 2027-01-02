// ==========================================
// builtin-browser.js：內建單字庫瀏覽
//   第一層：語言（英文／日文），格式同單字庫，可切單欄／雙欄
//   第二層：該語言的 LV 列表（格式同單字庫，只有「進入」按鈕）
//   第三層：該 LV 的關卡路徑（側視立體按鈕、單元進度、獎章）
// 單字庫的實際內容（每級 40 字 × 25 單元）沿用 BUILTIN_VOCAB_LEVELS；
// 進度由 FSRS 單字卡（blv{level}_{index}）計算，不另存一份進度。
// ==========================================

const BUILTIN_PATH_OFFSETS = [0, -46, -68, -46, 0, 46, 68, 46];
const BUILTIN_PATH_STAR_D = 'M12 2.6l2.86 5.8 6.4.93-4.63 4.51 1.09 6.37L12 17.2l-5.72 3.01 1.09-6.37L2.74 9.33l6.4-.93z';

let builtinBrowserState = { layer: 1, langKey: null, level: null };
let builtinPathToastTimer = null;
let builtinPathSessionWatch = null;

// ------------------------------------------
// 語言與 LV 基本資料
// ------------------------------------------
function builtinBrowserLanguageGroups() {
    const order = [];
    const map = {};
    (BUILTIN_VOCAB_LEVELS || []).forEach(meta => {
        const key = (meta.lang === 'ja') ? 'ja' : 'en';
        if (!map[key]) {
            map[key] = { key: key, name: key === 'ja' ? '日文' : '英文', levels: [] };
            order.push(map[key]);
        }
        map[key].levels.push(meta);
    });
    return order;
}

function getBuiltinBrowserLang(key) {
    return builtinBrowserLanguageGroups().find(lang => lang.key === key) || null;
}

function getBuiltinBrowserLangStats(lang) {
    if (!lang) return { levelCount: 0, words: 0, units: 0 };
    return {
        levelCount: lang.levels.length,
        words: lang.levels.reduce((sum, meta) => sum + (meta.wordCount || 0), 0),
        units: lang.levels.reduce((sum, meta) => sum + builtinPathTotalUnitCount(meta), 0)
    };
}

function getBuiltinBrowserMeta(level) {
    return (BUILTIN_VOCAB_LEVELS || []).find(meta => meta.level === Number(level)) || null;
}

function builtinBrowserLangKeyOf(meta) {
    return (meta && meta.lang === 'ja') ? 'ja' : 'en';
}

function builtinPathUnitCount(meta) {
    return (meta && meta.unitCount) || Math.ceil(((meta && meta.wordCount) || 0) / BUILTIN_VOCAB_UNIT_SIZE) || 0;
}

// 英文詞彙的關卡路徑每 4 個字彙單元插入 1 個片語單元
function builtinPathTotalUnitCount(meta) {
    const phraseUnits = (typeof builtinPhraseUnitCount === 'function') ? builtinPhraseUnitCount(meta) : 0;
    return builtinPathUnitCount(meta) + phraseUnits;
}

function builtinPathLevelTag(meta) {
    const m = String((meta && meta.name) || '').match(/LV\s*\d+/i);
    return m ? m[0].toUpperCase().replace(/\s+/g, '') : '';
}

// ------------------------------------------
// 路徑設定（每條路徑各自保存）：單元天數、各單元開始與完成日期
//   日期使用 todayString()，因此會跟著「換日時間」
// ------------------------------------------
const DB_BUILTIN_PATH_META = `builtinPathMeta_${DB_VERSION}`;
const BUILTIN_PATH_DAYS_MAX = 7;

function builtinPathMetaKeyForLevel(meta) {
    return 'lv_' + (meta ? meta.level : '');
}

function builtinPathMetaKeyForMixed(langKey) {
    return 'mixed_' + langKey;
}

function builtinPathMetaKeyForCustom(groupId) {
    return 'custom_' + groupId;
}

function getBuiltinPathMetaStore() {
    try {
        const saved = JSON.parse(storeGetItem(DB_BUILTIN_PATH_META) || 'null');
        if (saved && saved.version === 1 && saved.paths && typeof saved.paths === 'object') return saved;
    } catch (e) { /* 損壞時重建 */ }
    return { version: 1, paths: {} };
}

function saveBuiltinPathMetaStore(store) {
    try { storeSetItem(DB_BUILTIN_PATH_META, JSON.stringify(store)); } catch (e) { /* 空間不足時仍可繼續使用 */ }
}

function getBuiltinPathMetaEntry(pathKey) {
    const store = getBuiltinPathMetaStore();
    if (!store.paths || typeof store.paths !== 'object') store.paths = {};
    let entry = store.paths[pathKey];
    let changed = false;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        entry = { days: 1, started: {}, completed: {}, added: {}, lastStudy: '', stages: {}, decision: '' };
        store.paths[pathKey] = entry;
        changed = true;
    }
    if (!Number.isInteger(entry.days) || entry.days < 1) { entry.days = 1; changed = true; }
    if (entry.days > BUILTIN_PATH_DAYS_MAX) { entry.days = BUILTIN_PATH_DAYS_MAX; changed = true; }
    if (!entry.started || typeof entry.started !== 'object' || Array.isArray(entry.started)) { entry.started = {}; changed = true; }
    if (!entry.completed || typeof entry.completed !== 'object' || Array.isArray(entry.completed)) { entry.completed = {}; changed = true; }
    if (!entry.added || typeof entry.added !== 'object' || Array.isArray(entry.added)) { entry.added = {}; changed = true; }
    if (!entry.stages || typeof entry.stages !== 'object' || Array.isArray(entry.stages)) { entry.stages = {}; changed = true; }
    if (entry.decision !== 'continue' && entry.decision !== 'ended') entry.decision = '';
    if (Object.prototype.hasOwnProperty.call(entry, 'extras')) { delete entry.extras; changed = true; }
    if (typeof entry.lastStudy !== 'string') { entry.lastStudy = ''; changed = true; }
    return { store: store, entry: entry, changed: changed };
}

function getBuiltinPathDays(pathKey) {
    return getBuiltinPathMetaEntry(pathKey).entry.days;
}

function builtinPathMarkStarted(pathKey, unitKey) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    if (!today) return;
    if (!data.entry.started[unitKey]) {
        data.entry.started[unitKey] = today;
        saveBuiltinPathMetaStore(data.store);
    }
}

function builtinPathMarkCompleted(pathKey, unitKey) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    if (!today) return;
    if (!data.entry.completed[unitKey]) {
        data.entry.completed[unitKey] = today;
        saveBuiltinPathMetaStore(data.store);
    }
}

function builtinPathCompletedOn(pathKey, unitKey) {
    return getBuiltinPathMetaEntry(pathKey).entry.completed[unitKey] || '';
}

function builtinPathStartedOn(pathKey, unitKey) {
    return getBuiltinPathMetaEntry(pathKey).entry.started[unitKey] || '';
}

function builtinPathLastStudyOn(pathKey) {
    return getBuiltinPathMetaEntry(pathKey).entry.lastStudy || '';
}

function builtinPathStudyLockedToday(pathKey) {
    const today = (typeof todayString === 'function') ? todayString() : '';
    return !!today && builtinPathLastStudyOn(pathKey) === today;
}

function builtinPathMarkStudied(pathKey) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    if (!today) return;
    data.entry.lastStudy = today;
    saveBuiltinPathMetaStore(data.store);
}

function builtinPathMarkUnitAdded(pathKey, unitKey) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    if (!today) return;
    data.entry.added[unitKey] = today;
    saveBuiltinPathMetaStore(data.store);
}

// n 天只能新增一個單元：把各單元的新增日期（或額外傳入的日期）取最新一筆來比對
function builtinPathAddGate(pathKey, extraDates) {
    const days = getBuiltinPathDays(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    const entry = getBuiltinPathMetaEntry(pathKey).entry;
    const dates = Object.values(entry.added || {}).filter(Boolean);
    (extraDates || []).forEach(d => { if (d) dates.push(d); });
    dates.sort();
    const last = dates.length ? dates[dates.length - 1] : '';
    if (!last || !today || typeof daysBetweenStr !== 'function') return { allowed: true, remaining: 0, days: days };
    const diff = daysBetweenStr(last, today);
    if (diff >= days) return { allowed: true, remaining: 0, days: days };
    const remaining = Math.max(1, days - Math.max(0, diff));
    return { allowed: false, remaining: remaining, days: days };
}

function builtinPathAddGateLabel(gate) {
    if (!gate || gate.allowed) return '';
    return gate.remaining <= 1 ? '明天解鎖' : `${gate.remaining} 天後解鎖`;
}

function builtinPathRingInfo(pathKey, unitKey) {
    const days = getBuiltinPathDays(pathKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    const started = builtinPathStartedOn(pathKey, unitKey) || today;
    let elapsed = 1;
    if (started && today && typeof daysBetweenStr === 'function') elapsed = daysBetweenStr(started, today) + 1;
    if (!Number.isFinite(elapsed) || elapsed < 1) elapsed = 1;
    return { days: days, day: Math.max(1, Math.min(days, elapsed)) };
}

// 環：維持整圈，只裁掉超出路徑圓柱左右邊界（±BUILTIN_PATH_COLUMN_HALF）的部分；
// 多節時斷處在正上方，從正上方起順時針填充（用實際弧線畫，每一節分開）。
function builtinPathRingPoint(angleDeg) {
    const rad = angleDeg * Math.PI / 180;
    return [70 + 61 * Math.sin(rad), 62 - 49 * Math.cos(rad)];
}

function builtinPathRingSvg(ring, off) {
    const days = Math.max(1, Math.min(BUILTIN_PATH_DAYS_MAX, Number(ring && ring.days) || 1));
    const filled = Math.max(0, Math.min(days, Number(ring && ring.day) || 0));
    let segments = '';
    if (days <= 1) {
        segments = `<ellipse cx="70" cy="62" rx="61" ry="49" class="${filled >= 1 ? 'on' : ''}"/>`;
    } else {
        const step = 360 / days;
        const gapDeg = Math.min(11, step * 0.24);
        for (let i = 0; i < days; i++) {
            const a1 = i * step + gapDeg / 2;
            const a2 = (i + 1) * step - gapDeg / 2;
            const p1 = builtinPathRingPoint(a1);
            const p2 = builtinPathRingPoint(a2);
            segments += `<path d="M ${p1[0].toFixed(2)} ${p1[1].toFixed(2)} A 61 49 0 0 1 ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}" class="${i < filled ? 'on' : ''}"/>`;
        }
    }
    const ox = Number(off) || 0;
    const leftCut = Math.max(0, Math.round(-BUILTIN_PATH_COLUMN_HALF - (ox - 70)));
    const rightCut = Math.max(0, Math.round(ox + 70 - BUILTIN_PATH_COLUMN_HALF));
    const clipStyle = (leftCut || rightCut)
        ? ` style="clip-path:inset(-12px ${rightCut}px -12px ${leftCut}px);"`
        : '';
    return `<span class="bp-ring" title="單元進度"><svg viewBox="0 0 140 124" aria-hidden="true"${clipStyle}>${segments}</svg></span>`;
}

function builtinPathDaysSelectHtml(pathKey) {
    const current = getBuiltinPathDays(pathKey);
    const options = Array.from({ length: BUILTIN_PATH_DAYS_MAX }, (_, i) => i + 1)
        .map(n => `<option value="${n}"${n === current ? ' selected' : ''}>${n} 天</option>`).join('');
    return `<div class="bp-pace-row">
        <label>每個單元天數</label>
        <select onchange="changeBuiltinPathDays(this.dataset.pathKey, this.value)" data-path-key="${escapeHtml(pathKey)}">${options}</select>
    </div>`;
}

function changeBuiltinPathDays(pathKey, value) {
    const days = Math.max(1, Math.min(BUILTIN_PATH_DAYS_MAX, parseInt(value, 10) || 1));
    const data = getBuiltinPathMetaEntry(pathKey);
    data.entry.days = days;
    saveBuiltinPathMetaStore(data.store);
    refreshBuiltinPathView();
}

// ------------------------------------------
// 路徑單元的 FSRS 複習單字：自動穿插在新單字之間一起出現
//   scope.wordIds：只取這條路徑自己的單字；scope.langKey / groupId 保留舊用法
// ------------------------------------------
function builtinPathDueReviewWords(scope) {
    if (typeof getFsrsDue !== 'function') return [];
    let groups = [];
    try { groups = getFsrsDue() || []; } catch (e) { return []; }
    const idSet = scope && scope.wordIds
        ? (scope.wordIds instanceof Set ? scope.wordIds : new Set(scope.wordIds))
        : null;
    const out = [];
    const seen = new Set();
    groups.forEach(groupEntry => {
        const gid = groupEntry && groupEntry.group && groupEntry.group.groupId;
        let match = !!idSet;
        if (!idSet) {
            if (scope && scope.langKey) {
                const lv = (typeof builtinLevelFromGroupId === 'function') ? builtinLevelFromGroupId(gid) : null;
                const meta = lv !== null ? (BUILTIN_VOCAB_LEVELS || []).find(m => m.level === lv) : null;
                if (meta && builtinBrowserLangKeyOf(meta) === scope.langKey) match = true;
                if (gid === 'builtin_mixed_' + scope.langKey) match = true;
            } else if (scope && scope.groupId) {
                match = gid === scope.groupId;
            }
        }
        if (!match) return;
        (groupEntry.items || []).forEach(item => {
            const w = item && item.word;
            if (!w || !w.id) return;
            if (idSet && !idSet.has(w.id)) return;
            if (seen.has(w.id)) return;
            seen.add(w.id);
            out.push(w);
        });
    });
    return out;
}

function builtinPathInterleaveWords(newWords, scope) {
    const base = Array.isArray(newWords) ? newWords.slice() : [];
    const seen = new Set(base.map(w => w && w.id).filter(Boolean));
    const reviews = builtinPathDueReviewWords(scope).filter(w => w && w.id && !seen.has(w.id));
    if (!reviews.length) return base;
    if (!base.length) return reviews;
    const out = [];
    let ri = 0;
    for (let i = 0; i < base.length; i++) {
        out.push(base[i]);
        const target = Math.floor((i + 1) * reviews.length / base.length);
        while (ri < target && ri < reviews.length) out.push(reviews[ri++]);
    }
    while (ri < reviews.length) out.push(reviews[ri++]);
    return out;
}

// ------------------------------------------
// 路徑進度：每個單元有 n 關（n = 每個單元天數），一天只能完成一關。
//   第 1 關：學這個單元的新單字（＋該路徑今天到期的 FSRS 複習）
//   第 2～n 關：只複習該路徑今天到期的 FSRS 單字；沒有到期單字可按「今天沒單字」完成當天關卡
//   全部單元完成後路徑顯示「此路徑已完結」，下面接一個沒有環的「複習單元」每日複習。
// ------------------------------------------
const BUILTIN_PATH_COLUMN_HALF = 121;   // 路徑圓柱平面的左右邊界（環超出這裡的部分會被裁掉）

function pathDayStartMs(dateStr) {
    if (typeof fsrsDayMs === 'function') return fsrsDayMs(dateStr);
    const parts = String(dateStr || '').split('-').map(Number);
    return Date.UTC(parts[0] || 1970, (parts[1] || 1) - 1, parts[2] || 1);
}

function pathAnyReviewedToday(words) {
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    const today = (typeof todayString === 'function') ? todayString() : '';
    const todayMs = today ? pathDayStartMs(today) : 0;
    if (!todayMs) return false;
    return (words || []).some(w => {
        const card = w && cards[w.id];
        return !!(card && card.lastReview && card.lastReview >= todayMs);
    });
}

function pathDueReviewWordsForIds(idSet) {
    if (!idSet || !idSet.size || typeof getFsrsDue !== 'function') return [];
    let groups = [];
    try { groups = getFsrsDue() || []; } catch (e) { return []; }
    const seen = new Set();
    const out = [];
    groups.forEach(entry => (entry.items || []).forEach(item => {
        const w = item && item.word;
        if (!w || !w.id || seen.has(w.id) || !idSet.has(w.id)) return;
        seen.add(w.id);
        out.push(w);
    }));
    return out;
}

async function pathEnsureReviewWordsReady() {
    try { if (typeof ensureFsrsBuiltinWords === 'function') await ensureFsrsBuiltinWords(); } catch (e) { /* 讀不到時用現有資料 */ }
    try { if (typeof hydrateAllMixedGroups === 'function') await hydrateAllMixedGroups(); } catch (e) { /* 略過 */ }
}

// 該路徑單字中今天到期的 FSRS 單字 id（依最逾期、穩定度低優先）
function pathDueReviewIds(idSet) {
    if (!idSet || !idSet.size) return [];
    const today = (typeof todayString === 'function') ? todayString() : '';
    if (!today) return [];
    if (typeof isFsrsRestDay === 'function' && isFsrsRestDay(today)) return [];
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    const items = [];
    idSet.forEach(id => {
        const card = cards[id];
        if (!card || !(card.reps > 0) || !card.dueDate) return;
        const due = (typeof fsrsEffectiveDue === 'function') ? fsrsEffectiveDue(card.dueDate) : card.dueDate;
        if (due > today) return;
        items.push({ id: id, due: due, s: card.s || 0 });
    });
    items.sort((a, b) => a.due.localeCompare(b.due) || (a.s - b.s));
    return items.map(x => x.id);
}

// 取得今天到期複習的完整單字內容（先確保內建／混成單字的內容已載入）
async function pathLoadDueReviewWords(idSet) {
    await pathEnsureReviewWordsReady();
    const dueIds = pathDueReviewIds(idSet);
    if (!dueIds.length) return [];
    const byId = new Map();
    (vocabBanks || []).forEach(group => (group.units || []).forEach(unit => (unit.words || []).forEach(w => {
        if (w && w.id && !byId.has(w.id)) byId.set(w.id, w);
    })));
    const words = [];
    dueIds.forEach(id => {
        const w = byId.get(id);
        if (w) words.push(normalizeWordEntry(w));
    });
    return words;
}

function openEffortDemo() {
    const frame = document.getElementById('effort-demo-frame');
    if (frame && !frame.getAttribute('src')) frame.src = 'vocab-effort-mockup.html';
    if (typeof openModal === 'function') openModal('effort-demo-modal');
}

// 測試用：顯示 localStorage（本機儲存）各項用量與目前載入記憶體的資料量
function memoryBytesLabel(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return bytes + ' B';
}

function memoryKeyLabel(key) {
    const k = String(key || '');
    const map = [
        [/^vocabBanks/, '單字庫資料（含壓縮）'],
        [/^fsrsCards/, 'FSRS 複習進度'],
        [/^builtinMixedPath/, '混成路徑進度'],
        [/^builtinPathMeta/, '路徑關卡進度'],
        [/^builtinPickProgress/, '熟悉度挑選進度'],
        [/^calendarTasks/, '計畫任務'],
        [/^lazySeries/, '懶惰填充'],
        [/^calendarCaps/, '每日負荷'],
        [/^calendarTheme|^calendarThemeMode/, '主題設定'],
        [/^quickPresets/, '快捷選擇'],
        [/^recentColors/, '常用顏色'],
        [/^fsrs/, '單字複習設定'],
        [/^dayStart/, '換日時間'],
        [/^testDayOffset/, '測試用快轉天數']
    ];
    for (const [re, label] of map) if (re.test(k)) return label;
    return '';
}

function renderMemoryInfo() {
    const body = document.getElementById('memory-info-body');
    if (!body) return;
    const rows = [];
    let total = 0;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key === null) continue;
            const value = localStorage.getItem(key) || '';
            const bytes = (key.length + value.length) * 2;   // UTF-16 位元組估算
            total += bytes;
            rows.push({ key: key, value: value, bytes: bytes });
        }
    } catch (e) { /* 讀不到儲存空間 */ }
    rows.sort((a, b) => b.bytes - a.bytes);
    const limit = 5 * 1024 * 1024;
    const pct = Math.min(999, Math.round(total / limit * 1000) / 10);
    const groups = Array.isArray(vocabBanks) ? vocabBanks : [];
    let unitCount = 0;
    let wordCount = 0;
    let builtinWordCount = 0;
    groups.forEach(group => {
        const builtin = !!(group && (group.builtin || /^builtin_/.test(String(group.groupId || ''))));
        (group.units || []).forEach(unit => {
            unitCount++;
            const n = (unit.words || []).length;
            wordCount += n;
            if (builtin) builtinWordCount += n;
        });
    });
    const fsrsCount = (typeof fsrsCards === 'object' && fsrsCards) ? Object.keys(fsrsCards).length : 0;
    let fsrsBytes = 0;
    try {
        const fsrsKey = (typeof DB_FSRS_CARDS !== 'undefined') ? DB_FSRS_CARDS : 'fsrsCards_V5';
        fsrsBytes = (localStorage.getItem(fsrsKey) || '').length * 2;
    } catch (e) { /* 略過 */ }
    const heap = (typeof performance !== 'undefined' && performance && performance.memory)
        ? performance.memory
        : null;

    const listHtml = rows.length
        ? rows.map(item => {
            const label = memoryKeyLabel(item.key);
            return `<div style="display:flex; justify-content:space-between; gap:8px; padding:5px 0; border-bottom:1px solid var(--border);">
                <div style="min-width:0; overflow-wrap:anywhere;">
                    <div>${escapeHtml(label || item.key)}</div>
                    ${label ? `<div style="font-size:0.68rem; opacity:0.55; overflow-wrap:anywhere;">${escapeHtml(item.key)}</div>` : ''}
                </div>
                <strong style="flex:0 0 auto; white-space:nowrap;">${memoryBytesLabel(item.bytes)}</strong>
            </div>`;
        }).join('')
        : '<div style="opacity:0.6; padding:8px 0;">目前沒有儲存的資料</div>';

    body.innerHTML = `
        <div style="padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--bg); margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <strong>本機儲存（localStorage）總用量</strong>
                <strong style="color:var(--primary-ink);">${memoryBytesLabel(total)}</strong>
            </div>
            <div class="bp-bar" style="margin-top:8px;"><i style="width:${Math.min(100, pct)}%;"></i></div>
            <div style="display:flex; justify-content:space-between; margin-top:5px; font-size:0.7rem; opacity:0.7;">
                <span>約佔 5 MB 上限的 ${pct}%</span>
                <span>${rows.length} 個項目</span>
            </div>
            <div style="font-size:0.68rem; opacity:0.55; margin-top:5px; line-height:1.5;">以 UTF-16 位元組估算（Safari 的實際配額與換算可能略有不同）。</div>
        </div>
        <div style="padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--bg); margin-bottom:10px;">
            <div style="font-weight:700; margin-bottom:6px;">目前載入記憶體的資料</div>
            <div style="display:grid; grid-template-columns:1fr auto; gap:4px 10px;">
                <span>單字庫群組</span><strong>${groups.length}</strong>
                <span>單元數</span><strong>${unitCount.toLocaleString()}</strong>
                <span>已載入單字數（單字庫內）</span><strong>${wordCount.toLocaleString()}</strong>
                <span>其中內建／混成單字數</span><strong>${builtinWordCount.toLocaleString()}</strong>
                <span>FSRS 卡片數</span><strong>${fsrsCount.toLocaleString()}</strong>
                <span>FSRS 儲存大小</span><strong>${memoryBytesLabel(fsrsBytes)}</strong>
                <span>計畫任務數</span><strong>${(typeof tasks !== 'undefined' && Array.isArray(tasks)) ? tasks.length : 0}</strong>
            </div>
            <div style="font-size:0.68rem; opacity:0.55; margin-top:6px; line-height:1.5;">
                ${heap
                    ? `JS 記憶體：已用 ${memoryBytesLabel(heap.usedJSHeapSize || 0)}／上限 ${memoryBytesLabel(heap.jsHeapSizeLimit || 0)}`
                    : '此裝置的瀏覽器沒有提供 JS 記憶體數據（iOS Safari 不提供），上面是本 App 實際載入的資料量。'}
            </div>
        </div>
        <div style="font-weight:700; margin-bottom:4px;">本機儲存各項目用量</div>
        <div style="max-height:38vh; overflow-y:auto;">${listHtml}</div>
    `;
}

function openMemoryInfo() {
    renderMemoryInfo();
    if (typeof openModal === 'function') openModal('memory-modal');
}

function pathInterleaveWords(baseWords, reviewWords) {
    const base = Array.isArray(baseWords) ? baseWords.slice() : [];
    const seen = new Set(base.map(w => w && w.id).filter(Boolean));
    const reviews = (reviewWords || []).filter(w => w && w.id && !seen.has(w.id));
    if (!reviews.length) return base;
    if (!base.length) return reviews;
    const out = [];
    let ri = 0;
    for (let i = 0; i < base.length; i++) {
        out.push(base[i]);
        const target = Math.floor((i + 1) * reviews.length / base.length);
        while (ri < target && ri < reviews.length) out.push(reviews[ri++]);
    }
    while (ri < reviews.length) out.push(reviews[ri++]);
    return out;
}

function pathStageNoteHtml(stageDays, finished, ended) {
    if (ended) return '<p class="bp-review-note">此路徑已結束：打開下面的「複習單元」可以按「繼續路徑」再接著複習。</p>';
    if (finished) return '<p class="bp-review-note">此路徑已完結：下面有一個「複習單元」，可以選擇結束路徑，或繼續每天複習到期的單字。</p>';
    return stageDays > 1
        ? `<p class="bp-review-note">每 ${stageDays} 天一個單元，一天只能過一關：第 1 天學新字（含到期複習），第 2～${stageDays} 天複習本路徑到期的單字。</p>`
        : '<p class="bp-review-note">每個單元 1 關：完成單元新字就換下一個單元，學習時會一起複習本路徑到期的單字。</p>';
}

function pathDecisionOf(pathKey) {
    return getBuiltinPathMetaEntry(pathKey).entry.decision || '';
}

function pathSetDecision(pathKey, decision) {
    const data = getBuiltinPathMetaEntry(pathKey);
    data.entry.decision = (decision === 'continue' || decision === 'ended') ? decision : '';
    saveBuiltinPathMetaStore(data.store);
}

function pathFindChooserRestartHtml(ended, continueHandler, endHandler) {
    if (ended) {
        return `<button type="button" class="bp-cta primary" onclick="${continueHandler}">繼續路徑</button>`;
    }
    return `<button type="button" class="bp-cta ghost" onclick="${endHandler}">結束路徑</button>`;
}

function pathFinalReviewNodeHtml(waiting, off, onclickName, locked) {
    const bubble = (locked || waiting) ? '' : '<div class="bp-bubble">每日複習</div>';
    const stateClass = locked ? 'locked' : 'current';
    const icon = locked ? builtinPathLockIcon() : builtinPathStarIcon();
    return '<div class="bp-row' + (locked ? '' : ' current-row') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node ' + stateClass + '" onclick="' + onclickName + '" aria-label="複習單元，每日複習">' +
        builtinPathShapeSvg() + icon +
        '</button>' +
        '</div>' +
        '<div class="bp-label ' + stateClass + '">複習單元</div>' +
        '</div>' +
        '</div>';
}

// 舊資料遷移與階段讀寫：path meta 的 stages[unitKey] 記錄這個單元完成了幾關
function builtinPathStageOf(pathKey, unitKey, learnedAll) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const n = data.entry.days;
    const raw = data.entry.stages[unitKey];
    if (Number.isInteger(raw)) return Math.max(0, Math.min(n, raw));
    if (!learnedAll) return 0;
    const stage = Math.min(n, data.entry.completed[unitKey] ? n : 1);
    data.entry.stages[unitKey] = stage;
    if (stage >= n && !data.entry.completed[unitKey]) data.entry.completed[unitKey] = todayString();
    saveBuiltinPathMetaStore(data.store);
    return stage;
}

function builtinPathAdvanceStage(pathKey, unitKey) {
    const data = getBuiltinPathMetaEntry(pathKey);
    const n = data.entry.days;
    const cur = Number.isInteger(data.entry.stages[unitKey]) ? data.entry.stages[unitKey] : 0;
    const next = Math.min(n, cur + 1);
    data.entry.stages[unitKey] = next;
    if (next >= n && !data.entry.completed[unitKey]) data.entry.completed[unitKey] = todayString();
    saveBuiltinPathMetaStore(data.store);
    return next;
}

// 完成今天的關卡（「今天沒單字」按鈕用）：記下今天已學習並推進一關
function pathCompleteStageToday(pathKey, unitKey) {
    builtinPathMarkStarted(pathKey, unitKey);
    builtinPathMarkStudied(pathKey);
    return builtinPathAdvanceStage(pathKey, unitKey);
}

// 測試用「明天」按鈕：按鈕已從畫面移除（函式保留，需要時可在 console 呼叫 pathTestNextDay()）
function pathTestDayRowHtml() {
    if (typeof getTestDayOffsetDays !== 'function') return '';
    const offset = getTestDayOffsetDays();
    const note = offset > 0
        ? `已快轉 ${offset} 天，目前視為 ${escapeHtml(todayString())}`
        : '測試用：快轉一天，查看下一關解鎖與 FSRS 到期';
    return `<div class="bp-pace-row bp-testday-row">
        <button type="button" class="bp-banner-btn" onclick="pathTestNextDay()">明天（測試）</button>
        <span>${note}</span>
        ${offset > 0 ? '<button type="button" class="bp-banner-btn" onclick="pathTestResetDay()">回到今天</button>' : ''}
    </div>`;
}

function refreshAfterPathTestDayChange() {
    refreshBuiltinPathView();
    try { if (typeof renderToday === 'function') renderToday(); } catch (e) { /* 測試按鈕不影響其他畫面 */ }
    try { if (typeof renderCalendar === 'function' && document.getElementById('calendar-grid')) renderCalendar(); } catch (e) { /* 略過 */ }
    try { if (typeof renderVocabManager === 'function' && typeof currentView !== 'undefined' && currentView === 'vocab') renderVocabManager(); } catch (e) { /* 略過 */ }
    try { if (typeof renderStats === 'function' && typeof currentView !== 'undefined' && currentView === 'stats') renderStats(); } catch (e) { /* 略過 */ }
}

function pathTestNextDay() {
    if (typeof setTestDayOffsetDays !== 'function') return;
    setTestDayOffsetDays(getTestDayOffsetDays() + 1);
    refreshAfterPathTestDayChange();
    showBuiltinPathToast(`已快轉到明天（${todayString()}）`);
}

function pathTestResetDay() {
    if (typeof setTestDayOffsetDays !== 'function') return;
    setTestDayOffsetDays(0);
    refreshAfterPathTestDayChange();
    showBuiltinPathToast(`已回到今天（${todayString()}）`);
}

// 內建 LV 路徑自己的單字編號（該級的單字＋英文片語）
function builtinPathWordIdSet(meta) {
    const set = new Set();
    const total = Math.max(0, (meta && meta.wordCount) || 0);
    for (let i = 0; i < total; i++) set.add('blv' + meta.level + '_' + i);
    const phraseCount = (typeof builtinPhraseUnitCount === 'function') ? builtinPhraseUnitCount(meta) : 0;
    if (phraseCount > 0) {
        const totalPhrases = (typeof BUILTIN_PHRASE_LEVEL_SIZE === 'number') ? BUILTIN_PHRASE_LEVEL_SIZE : 250;
        for (let i = 0; i < totalPhrases; i++) set.add('blp' + meta.level + '_' + i);
    }
    return set;
}

// ------------------------------------------
// 開啟／返回／關閉
// ------------------------------------------

function openBuiltinBrowser() {
    builtinBrowserState = { layer: 1, langKey: null, level: null };
    renderBuiltinBrowser();
    openModal('builtin-browser-modal');
}

function closeBuiltinBrowser() {
    closeBuiltinPathSheet();
    if (typeof clearBuiltinMixedCache === 'function') clearBuiltinMixedCache();
    if (builtinPathSessionWatch) {
        clearInterval(builtinPathSessionWatch);
        builtinPathSessionWatch = null;
    }
    const content = document.getElementById('builtin-browser-content');
    if (content) content.classList.remove('is-path');
    const modal = document.getElementById('builtin-browser-modal');
    if (modal) modal.classList.remove('path-mode');
    closeModal('builtin-browser-modal');
    const vocabScroll = document.querySelector('#view-vocab .view-scroll');
    if (vocabScroll) vocabScroll.scrollTop = 0;
    builtinBrowserState = { layer: 1, langKey: null, level: null };
}

// 路徑右上角的「學習模式」：把學習模式設定與單元列表從路徑畫面搬到固定標題列
function openBuiltinBrowserModeSettings() {
    const st = builtinBrowserState;
    if (!st || st.layer !== 3) return;
    closeBuiltinPathSheet();
    if (st.customGroupId) {
        if (typeof openVocabUnitsModal === 'function') openVocabUnitsModal(st.customGroupId);
        return;
    }
    if (st.mixed) {
        const lang = getBuiltinBrowserLang(st.langKey);
        if (!lang) return;
        const group = builtinMixedGroupForLang(lang.key);
        if (group && typeof openVocabUnitsModal === 'function') openVocabUnitsModal(group.groupId);
        return;
    }
    const meta = getBuiltinBrowserMeta(st.level);
    if (!meta) return;
    const group = ensureBuiltinBrowserGroup(meta);
    if (group && typeof openVocabUnitsModal === 'function') openVocabUnitsModal(group.groupId);
}

function enterCustomPath(groupId) {
    const group = (typeof vocabBanks !== 'undefined' ? vocabBanks : []).find(g => g.groupId === groupId);
    if (!group) { alert('找不到這個單字庫。'); return; }
    builtinBrowserState = { layer: 3, customGroupId: groupId, langKey: null, level: null };
    renderBuiltinBrowser();
    openModal('builtin-browser-modal');
}

function builtinBrowserBack() {
    const st = builtinBrowserState;
    if (st.customGroupId) {
        closeBuiltinBrowser();
        if (typeof renderVocabManager === 'function') renderVocabManager();
        return;
    }
    if (st.layer === 3) {
        if (st.mixed && typeof clearBuiltinMixedCache === 'function') clearBuiltinMixedCache();
        const meta = getBuiltinBrowserMeta(st.level);
        builtinBrowserState = { layer: 2, langKey: meta ? builtinBrowserLangKeyOf(meta) : st.langKey, level: null };
        renderBuiltinBrowser();
    } else if (st.layer === 2) {
        builtinBrowserState = { layer: 1, langKey: null, level: null };
        renderBuiltinBrowser();
    } else {
        closeBuiltinBrowser();
    }
}

function openBuiltinLanguage(langKey) {
    if (!getBuiltinBrowserLang(langKey)) return;
    builtinBrowserState = { layer: 2, langKey: langKey, level: null };
    renderBuiltinBrowser();
}

function enterBuiltinLevel(level) {
    const meta = getBuiltinBrowserMeta(level);
    if (!meta) return;
    builtinBrowserState = { layer: 3, langKey: builtinBrowserLangKeyOf(meta), level: meta.level };
    renderBuiltinBrowser();
}

function toggleBuiltinBrowserCols() {
    localStorage.setItem(DB_VOCAB_COLS, getVocabCols() === 2 ? '1' : '2');
    if (typeof updateVocabColsButton === 'function') updateVocabColsButton();
    if (typeof renderVocabManager === 'function') renderVocabManager();
    renderBuiltinBrowser();
}

// ------------------------------------------
// 第一層／第二層畫面
// ------------------------------------------
function renderBuiltinBrowser() {
    const content = document.getElementById('builtin-browser-content');
    const titleEl = document.getElementById('builtin-browser-title');
    const subEl = document.getElementById('builtin-browser-sub');
    const body = document.getElementById('builtin-browser-body');
    const colsBtn = document.getElementById('builtin-browser-cols-btn');
    const modeBtn = document.getElementById('builtin-browser-mode-btn');
    if (!content || !titleEl || !subEl || !body) return;

    const st = builtinBrowserState;
    const modal = document.getElementById('builtin-browser-modal');
    if (modal) modal.classList.toggle('path-mode', st.layer === 3);
    content.classList.toggle('is-path', st.layer === 3);
    if (colsBtn) {
        colsBtn.classList.toggle('hidden', st.layer === 3);
        const nextSingle = getVocabCols() === 2;
        const label = nextSingle ? '切換成單欄' : '切換成雙欄';
        if (typeof iconSvg === 'function') colsBtn.innerHTML = iconSvg(nextSingle ? 'columns1' : 'columns2');
        colsBtn.title = label;
        colsBtn.setAttribute('aria-label', label);
    }
    if (modeBtn) modeBtn.classList.toggle('hidden', st.layer !== 3);

    if (st.layer === 1) {
        const langs = builtinBrowserLanguageGroups();
        const totalLv = langs.reduce((sum, lang) => sum + lang.levels.length, 0);
        titleEl.textContent = '內建單字庫';
        subEl.textContent = `共 ${langs.length} 種語言 · ${totalLv} 個 LV`;
        body.innerHTML = builtinBrowserLanguageHtml(langs);
        return;
    }

    if (st.layer === 2) {
        const lang = getBuiltinBrowserLang(st.langKey);
        if (!lang) {
            builtinBrowserState = { layer: 1, langKey: null, level: null };
            renderBuiltinBrowser();
            return;
        }
        const stats = getBuiltinBrowserLangStats(lang);
        titleEl.textContent = lang.name + '詞彙';
        subEl.textContent = `共 ${stats.levelCount} 個 LV · ${stats.words.toLocaleString()} 個字 · ${stats.units} 個單元`;
        body.innerHTML = builtinBrowserLevelHtml(lang);
        return;
    }

    if (st.customGroupId) {
        const customGroup = (vocabBanks || []).find(g => g.groupId === st.customGroupId);
        if (!customGroup) {
            closeBuiltinBrowser();
            return;
        }
        const units = customGroup.units || [];
        const totalWords = units.reduce((sum, unit) => sum + ((unit.words || []).length || 0), 0);
        titleEl.textContent = customGroup.groupName || '自訂單字庫';
        subEl.textContent = `${units.length} 個單元 · ${totalWords.toLocaleString()} 個字`;
        renderCustomPathPage(customGroup, body);
        return;
    }

    if (st.mixed) {
        const mixedLang = getBuiltinBrowserLang(st.langKey);
        if (!mixedLang) {
            builtinBrowserState = { layer: 1, langKey: null, level: null };
            renderBuiltinBrowser();
            return;
        }
        titleEl.textContent = mixedLang.name + '混成';
        subEl.textContent = '混成路徑 · 每個單元的單字在打開時才挑選';
        renderBuiltinMixedPathPage(mixedLang, body);
        return;
    }

    const meta = getBuiltinBrowserMeta(st.level);
    if (!meta) {
        builtinBrowserState = { layer: 1, langKey: null, level: null };
        renderBuiltinBrowser();
        return;
    }
    titleEl.textContent = meta.name;
    subEl.textContent = `${builtinPathTotalUnitCount(meta)} 個單元 · ${(meta.wordCount || 0).toLocaleString()} 個字`;
    renderBuiltinPathPage(meta, body, false);
}

function builtinBrowserLanguageHtml(langs) {
    const cols = getVocabCols() === 1 ? ' cols-1' : '';
    return `<div class="builtin-grid${cols}">` + langs.map(lang => {
        const stats = getBuiltinBrowserLangStats(lang);
        return `
            <div class="vocab-item-row">
                <div class="vg-info">
                    <strong>${escapeHtml(lang.name)}</strong>
                    <span class="vg-sub">共 ${stats.levelCount} 個 LV</span>
                    <span class="vg-sub">${stats.words.toLocaleString()} 個字，${stats.units} 個單元</span>
                </div>
                <div class="vg-actions">
                    <button type="button" class="action-btn builtin-enter-btn" onclick="openBuiltinLanguage('${lang.key}')">進入</button>
                </div>
            </div>`;
    }).join('') + '</div>';
}

function builtinBrowserLevelHtml(lang) {
    const cols = getVocabCols() === 1 ? ' cols-1' : '';
    const mixedRow = `
        <div class="vocab-item-row">
            <div class="vg-info">
                <strong>混成</strong>
                <span class="vg-sub">混合 ${escapeHtml(lang.name)} ${lang.levels.length} 個等級，單元單字在打開時才挑選</span>
            </div>
            <div class="vg-actions">
                <button type="button" class="action-btn builtin-enter-btn" onclick="enterBuiltinMixed('${lang.key}')">進入</button>
            </div>
        </div>`;
    return `<div class="builtin-grid${cols}">` + mixedRow + lang.levels.map(meta => `
        <div class="vocab-item-row">
            <div class="vg-info">
                <strong>${escapeHtml(meta.name)}</strong>
                <span class="vg-sub">${(meta.wordCount || 0).toLocaleString()} 個字，${builtinPathTotalUnitCount(meta)} 個單元</span>
            </div>
            <div class="vg-actions">
                <button type="button" class="action-btn builtin-enter-btn" onclick="enterBuiltinLevel(${meta.level})">進入</button>
            </div>
        </div>`).join('') + '</div>';
}

// ------------------------------------------
// 第三層：關卡進度
// ------------------------------------------
function getBuiltinPathProgress(meta) {
    const unitCount = builtinPathUnitCount(meta);
    const unitSize = BUILTIN_VOCAB_UNIT_SIZE;
    const totalWords = Math.max(0, (meta && meta.wordCount) || unitCount * unitSize);
    const cards = (typeof fsrsCards !== 'undefined' && fsrsCards && typeof fsrsCards === 'object') ? fsrsCards : {};
    const today = (typeof todayString === 'function') ? todayString() : '';
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const stageDays = getBuiltinPathDays(pathKey);
    const studyLockedToday = !!(today && builtinPathLastStudyOn(pathKey) === today);
    const units = [];
    let learnedTotal = 0;
    let masteredTotal = 0;
    let dueTotal = 0;

    for (let unitNo = 1; unitNo <= unitCount; unitNo++) {
        const start = (unitNo - 1) * unitSize;
        const total = Math.max(0, Math.min(unitSize, totalWords - start));
        let learned = 0;
        let mastered = 0;
        let due = 0;
        for (let i = 0; i < total; i++) {
            const card = cards['blv' + meta.level + '_' + (start + i)];
            if (!card || !(card.reps > 0)) continue;
            learned++;
            if ((card.s || 0) >= 30) mastered++;
            if (today && card.dueDate && card.dueDate <= today) due++;
        }
        const learnedAll = total > 0 && learned === total;
        const stagesDone = builtinPathStageOf(pathKey, 'u' + unitNo, learnedAll);
        const complete = stagesDone >= stageDays;
        units.push({
            unitNo: unitNo,
            total: total,
            learned: learned,
            mastered: mastered,
            due: due,
            learnedAll: learnedAll,
            stagesDone: stagesDone,
            complete: complete,
            gold: complete && mastered === total
        });
        learnedTotal += learned;
        masteredTotal += mastered;
        dueTotal += due;
    }

    const phrasePoints = (typeof builtinPhraseInsertPoints === 'function') ? builtinPhraseInsertPoints(meta) : [];
    const phraseUnits = [];
    let totalPhrases = 0;
    let learnedPhrases = 0;
    let masteredPhrases = 0;
    let duePhrases = 0;
    for (let i = 0; i < phrasePoints.length; i++) {
        const phraseNo = i + 1;
        const range = (typeof builtinPhraseUnitRange === 'function') ? builtinPhraseUnitRange(meta, phraseNo) : { start: 0, count: 0 };
        const total = range.count;
        let learned = 0;
        let mastered = 0;
        let due = 0;
        for (let j = 0; j < total; j++) {
            const card = cards['blp' + meta.level + '_' + (range.start + j)];
            if (!card || !(card.reps > 0)) continue;
            learned++;
            if ((card.s || 0) >= 30) mastered++;
            if (today && card.dueDate && card.dueDate <= today) due++;
        }
        const learnedAll = total > 0 && learned === total;
        const stagesDone = builtinPathStageOf(pathKey, 'p' + phraseNo, learnedAll);
        const complete = stagesDone >= stageDays;
        const every = (typeof BUILTIN_PHRASE_INSERT_EVERY === 'number') ? BUILTIN_PHRASE_INSERT_EVERY : 4;
        phraseUnits.push({
            phraseNo: phraseNo,
            afterUnitNo: phrasePoints[i],
            fromUnitNo: Math.max(1, phrasePoints[i] - every + 1),
            total: total,
            learned: learned,
            mastered: mastered,
            due: due,
            learnedAll: learnedAll,
            stagesDone: stagesDone,
            complete: complete,
            gold: complete && mastered === total
        });
        totalPhrases += total;
        learnedPhrases += learned;
        masteredPhrases += mastered;
        duePhrases += due;
    }

    const order = [];
    let phraseCursor = 0;
    for (let unitNo = 1; unitNo <= unitCount; unitNo++) {
        order.push({ type: 'unit', unitNo: unitNo, item: units[unitNo - 1] });
        while (phraseCursor < phraseUnits.length && phraseUnits[phraseCursor].afterUnitNo === unitNo) {
            const phrase = phraseUnits[phraseCursor];
            order.push({ type: 'phrase', phraseNo: phrase.phraseNo, item: phrase });
            phraseCursor++;
        }
    }
    let current = null;
    for (const node of order) {
        if (node.item.complete) continue;
        current = node;
        break;
    }

    let currentNo = null;
    for (const unit of units) {
        if (unit.complete) unit.state = unit.gold ? 'mastered' : 'done';
        else if (current && current.type === 'unit' && current.unitNo === unit.unitNo) {
            unit.state = 'current';
            unit.waiting = studyLockedToday;
            unit.ring = { days: stageDays, day: unit.stagesDone };
            currentNo = unit.unitNo;
        } else unit.state = 'locked';
    }
    for (const phrase of phraseUnits) {
        if (phrase.complete) phrase.state = phrase.gold ? 'mastered' : 'done';
        else if (current && current.type === 'phrase' && current.phraseNo === phrase.phraseNo) {
            phrase.state = 'current';
            phrase.waiting = studyLockedToday;
            phrase.ring = { days: stageDays, day: phrase.stagesDone };
        } else phrase.state = 'locked';
    }
    let currentNodeLabel = '';
    if (current) currentNodeLabel = current.type === 'unit' ? `第 ${current.unitNo} 單元` : `片語 ${current.phraseNo}`;

    const completed = units.filter(unit => unit.complete).length;
    const phraseCompleted = phraseUnits.filter(unit => unit.complete).length;
    const totalItems = totalWords + totalPhrases;
    const learnedItems = learnedTotal + learnedPhrases;
    const percent = totalItems ? Math.round(learnedItems / totalItems * 100) : 0;
    const allComplete = unitCount > 0 && order.every(node => node.item.complete);
    return {
        meta: meta,
        units: units,
        phraseUnits: phraseUnits,
        phrasePoints: phrasePoints,
        unitCount: unitCount,
        totalWords: totalWords,
        totalPhrases: totalPhrases,
        learned: learnedTotal,
        mastered: masteredTotal,
        due: dueTotal,
        learnedPhrases: learnedPhrases,
        masteredPhrases: masteredPhrases,
        duePhrases: duePhrases,
        totalItems: totalItems,
        learnedItems: learnedItems,
        completed: completed,
        phraseCompleted: phraseCompleted,
        pathUnitCount: unitCount + phraseUnits.length,
        pathCompleted: completed + phraseCompleted,
        stageDays: stageDays,
        studyLockedToday: studyLockedToday,
        currentNo: currentNo,
        currentNode: current,
        currentNodeLabel: currentNodeLabel,
        allComplete: allComplete,
        finished: allComplete,
        percent: percent
    };
}

// ------------------------------------------
// 第三層：關卡路徑畫面
// ------------------------------------------
function builtinPathShapeSvg() {
    return '<svg class="bp-btn-bg" viewBox="0 0 100 88" aria-hidden="true">' +
        '<path class="bp-btn-side" d="M4 36 A46 32 0 0 1 96 36 L96 50 A46 32 0 0 1 4 50 Z"/>' +
        '<ellipse class="bp-btn-face" cx="50" cy="36" rx="42.5" ry="28.5"/>' +
        '</svg>';
}

function builtinPathStarIcon() {
    return '<svg class="bp-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="' + BUILTIN_PATH_STAR_D + '" fill="currentColor"/></svg>';
}

function builtinPathLockIcon() {
    return '<svg class="bp-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.6" y="10.6" width="14.8" height="9.8" rx="3"/><path d="M8.2 10.6V8a3.8 3.8 0 0 1 7.6 0v2.6"/><circle cx="12" cy="15.4" r="1.15" fill="currentColor" stroke="none"/></svg>';
}

function builtinPathTrophyIcon() {
    return '<svg class="bp-ico bp-trophy-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8"/><path d="M12 17.5V21"/><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4.2a2.8 2.8 0 0 0 2.8 4H7"/><path d="M17 6h2.8A2.8 2.8 0 0 0 17 10h-.2"/></svg>';
}

function builtinPathLockBadgeSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="bp-lb-bg" cx="12" cy="12" r="10.4"/><rect class="bp-lb-stroke" x="7.4" y="11.4" width="9.2" height="7.6" rx="2"/><path class="bp-lb-stroke" d="M9.2 11.4V9.6a2.8 2.8 0 0 1 5.6 0v1.8"/></svg>';
}

function builtinPathStarRow(count) {
    let out = '';
    for (let i = 0; i < 3; i++) {
        out += '<svg class="bp-star' + (i < count ? ' on' : '') + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + BUILTIN_PATH_STAR_D + '" fill="currentColor"/></svg>';
    }
    return '<span class="bp-stars-line">' + out + '</span>';
}

function builtinPathPhraseIcon() {
    return '<svg class="bp-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 5.5h15A1.5 1.5 0 0 1 21 7v8.5A1.5 1.5 0 0 1 19.5 17H10l-4.5 3.5V17H4.5A1.5 1.5 0 0 1 3 15.5V7a1.5 1.5 0 0 1 1.5-1.5z" fill="currentColor"/><path d="M7.5 9h9M7.5 12h6" stroke="#fff" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>';
}

function builtinPathUnitHtml(node, off) {
    const isCurrent = node.state === 'current';
    const waiting = !!node.waiting;
    const label = '第 ' + node.unitNo + ' 單元';
    const stageDays = (node.ring && node.ring.days) || 1;
    const stageDone = node.stagesDone || 0;
    const stageNo = stageDone + 1;
    const waitText = stageDone === 0 ? '明天解鎖' : '明天繼續';
    const stateText = node.state === 'mastered' ? '已精熟' : node.state === 'done' ? '已完成' : isCurrent ? (waiting ? waitText : '進行中') : '尚未解鎖';
    const icon = node.state === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon();
    const bubbleText = waiting ? waitText : (stageDays > 1 ? (stageDone === 0 ? ('開始第 ' + node.unitNo + ' 單元') : ('第 ' + stageNo + '/' + stageDays + ' 關')) : ('開始第 ' + node.unitNo + ' 單元'));
    const bubble = isCurrent ? ('<div class="bp-bubble' + (waiting ? ' waiting' : '') + '">' + bubbleText + '</div>') : '';
    return '<div class="bp-row' + (isCurrent ? ' current-row' : '') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node ' + node.state + '" onclick="openBuiltinPathUnit(' + node.unitNo + ')" aria-label="' + label + '，' + stateText + '">' +
        builtinPathShapeSvg() + icon +
        '</button>' +
        (node.ring ? builtinPathRingSvg(node.ring, off) : '') +
        '</div>' +
        '<div class="bp-label ' + node.state + '">' + label + '</div>' +
        '</div>' +
        '</div>';
}

function builtinPathPhraseHtml(node, off) {
    const isCurrent = node.state === 'current';
    const waiting = !!node.waiting;
    const label = '片語 ' + node.phraseNo;
    const stageDays = (node.ring && node.ring.days) || 1;
    const stageDone = node.stagesDone || 0;
    const stageNo = stageDone + 1;
    const waitText = stageDone === 0 ? '明天解鎖' : '明天繼續';
    const stateText = node.state === 'mastered' ? '已精熟' : node.state === 'done' ? '已完成' : isCurrent ? (waiting ? waitText : '進行中') : '尚未解鎖';
    const icon = node.state === 'locked' ? builtinPathLockIcon() : builtinPathPhraseIcon();
    const bubbleText = waiting ? waitText : (stageDays > 1 ? (stageDone === 0 ? ('開始片語 ' + node.phraseNo) : ('第 ' + stageNo + '/' + stageDays + ' 關')) : ('開始片語 ' + node.phraseNo));
    const bubble = isCurrent ? ('<div class="bp-bubble' + (waiting ? ' waiting' : '') + '">' + bubbleText + '</div>') : '';
    return '<div class="bp-row' + (isCurrent ? ' current-row' : '') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node phrase ' + node.state + '" onclick="openBuiltinPathPhrase(' + node.phraseNo + ')" aria-label="' + label + '，' + stateText + '">' +
        builtinPathShapeSvg() + icon +
        '</button>' +
        (node.ring ? builtinPathRingSvg(node.ring, off) : '') +
        '</div>' +
        '<div class="bp-label ' + node.state + '">' + label + '</div>' +
        '</div>' +
        '</div>';
}

function builtinPathTrophyHtml(prog, node, off) {
    const tag = builtinPathLevelTag(prog.meta);
    const unlocked = node.state === 'ready';
    const showReview = !!prog.allComplete;
    const showBubble = showReview && pathDecisionOf(builtinPathMetaKeyForLevel(prog.meta)) !== 'ended' && !prog.studyLockedToday;
    const bubble = showBubble ? '<div class="bp-bubble">每日複習</div>' : '';
    return '<div class="bp-row bp-trophy-row' + (showReview ? ' current-row' : '') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node mastered bp-trophy-node" onclick="openBuiltinPathTrophy()" aria-label="完成 ' + escapeHtml(prog.meta.name) + ' 獎章，' + (unlocked ? '已達成' : '尚未達成') + '">' +
        builtinPathShapeSvg() + builtinPathTrophyIcon() +
        (unlocked ? '' : '<span class="bp-lock-badge">' + builtinPathLockBadgeSvg() + '</span>') +
        '</button>' +
        '</div>' +
        '<div class="bp-label ' + (unlocked ? 'ready' : 'locked') + '">完成 ' + escapeHtml(tag || 'LV') + '</div>' +
        '</div>' +
        '</div>';
}

function builtinPathNextCardHtml(nextMeta, unlocked) {
    return '<div class="bp-next-card' + (unlocked ? ' unlocked' : '') + '" onclick="builtinPathNextCard(' + nextMeta.level + ', ' + (unlocked ? 'true' : 'false') + ')">' +
        '<div class="bp-next-orb">' + escapeHtml(builtinPathLevelTag(nextMeta) || 'NEXT') + '</div>' +
        '<div class="bp-next-info"><b>' + escapeHtml(nextMeta.name) + '</b><span>' + (nextMeta.wordCount || 0).toLocaleString() + ' 個字 · ' + builtinPathTotalUnitCount(nextMeta) + ' 個單元</span></div>' +
        (unlocked ? '' : '<svg class="bp-next-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.6" y="10.6" width="14.8" height="9.8" rx="3"/><path d="M8.2 10.6V8a3.8 3.8 0 0 1 7.6 0v2.6"/></svg>') +
        '</div>';
}

function builtinPathFinalReviewHtml(prog, off) {
    const ended = pathDecisionOf(builtinPathMetaKeyForLevel(prog.meta)) === 'ended';
    const waiting = !!prog.studyLockedToday || ended;
    const bubble = waiting ? '' : '<div class="bp-bubble">每日複習</div>';
    return '<div class="bp-row current-row">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node current" onclick="openBuiltinPathFinalReview()" aria-label="複習單元，每日複習">' +
        builtinPathShapeSvg() + builtinPathStarIcon() +
        '</button>' +
        '</div>' +
        '<div class="bp-label current">複習單元</div>' +
        '</div>' +
        '</div>';
}

function builtinPathNodesHtml(prog) {
    const nodes = [];
    const phraseByAfter = new Map((prog.phraseUnits || []).map(item => [item.afterUnitNo, item]));
    for (let unitNo = 1; unitNo <= prog.unitCount; unitNo++) {
        const unit = prog.units[unitNo - 1];
        nodes.push({ type: 'unit', unitNo: unitNo, state: unit.state, waiting: !!unit.waiting, ring: unit.ring || null, stagesDone: unit.stagesDone || 0 });
        const phrase = phraseByAfter.get(unitNo);
        if (phrase) nodes.push({ type: 'phrase', phraseNo: phrase.phraseNo, state: phrase.state, waiting: !!phrase.waiting, ring: phrase.ring || null, stagesDone: phrase.stagesDone || 0 });
    }
    nodes.push({ type: 'trophy', state: prog.allComplete ? 'ready' : 'locked' });

    let html = '';
    for (let i = 0; i < nodes.length; i++) {
        const off = BUILTIN_PATH_OFFSETS[i % BUILTIN_PATH_OFFSETS.length];
        const node = nodes[i];
        if (node.type === 'unit') html += builtinPathUnitHtml(node, off);
        else if (node.type === 'phrase') html += builtinPathPhraseHtml(node, off);
        else if (node.type === 'finalReview') html += builtinPathFinalReviewHtml(prog, off);
        else html += builtinPathTrophyHtml(prog, node, off);
    }
    return html;
}

function renderBuiltinPathPage(meta, container, keepScroll) {
    const prog = getBuiltinPathProgress(meta);
    const lang = getBuiltinBrowserLang(builtinBrowserLangKeyOf(meta));
    const nextMeta = lang ? lang.levels.find(item => item.level > meta.level) : null;
    const tag = builtinPathLevelTag(meta);
    const oldScroller = container.querySelector('.bp-scroll');
    const keptScrollTop = keepScroll && oldScroller ? oldScroller.scrollTop : 0;
    const percent = Math.max(0, Math.min(100, prog.percent));
    const pathKey = builtinPathMetaKeyForLevel(meta);

    container.innerHTML = `
        <div class="bp-page">
            <div class="bp-scroll">
                <section class="bp-banner">
                    <div class="bp-banner-top">
                        <span class="bp-code">${escapeHtml(lang ? lang.name : '')}${tag ? '・' + escapeHtml(tag) : ''}</span>
                        <span class="bp-chip">${escapeHtml(tag || meta.name)}</span>
                    </div>
                    <h2>${escapeHtml(meta.name)}</h2>
                    <div class="bp-card-progress">
                        <div class="bp-sp-row"><span>已掌握</span><b>${prog.learnedItems.toLocaleString()} / ${prog.totalItems.toLocaleString()} 字與片語（${prog.percent}%）</b></div>
                        <div class="bp-bar"><i style="width:${percent}%"></i></div>
                        <div class="bp-card-meta"><span>已完成 <b>${prog.pathCompleted}</b> / ${prog.pathUnitCount} 個單元</span></div>
                    </div>
                    ${builtinPathDaysSelectHtml(pathKey)}
                    <div class="bp-banner-actions">
                        <button type="button" class="bp-banner-btn" onclick="openBuiltinBrowserModeSettings()">學習模式</button>
                    </div>
                </section>
                <div class="bp-path">${builtinPathNodesHtml(prog)}</div>
                ${nextMeta ? builtinPathNextCardHtml(nextMeta, prog.allComplete) : ''}
            </div>
            <button type="button" class="bp-fab" aria-label="回到目前單元" onclick="scrollToBuiltinPathCurrent()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v15"/><path d="M6 13l6 6 6-6"/></svg>
            </button>
            <div class="bp-backdrop" id="bp-backdrop" onclick="closeBuiltinPathSheet()"></div>
            <section class="bp-sheet" id="bp-sheet" role="dialog" aria-modal="true" aria-label="單元詳情">
                <div class="bp-handle"></div>
                <div id="bp-sheet-body"></div>
            </section>
            <div class="bp-toast" id="bp-toast" role="status" aria-live="polite"></div>
        </div>`;

    schedulePathScrollToCurrent();
}

function findPathCurrentTarget(scroller) {
    if (!scroller) return null;
    const rows = scroller.querySelectorAll('.bp-row.current-row .bp-node');
    let fallback = null;
    for (const btn of rows) {
        if (!fallback) fallback = btn;
        const onclick = btn.getAttribute('onclick') || '';
        if (onclick.indexOf('NewUnit') >= 0) continue;   // 優先對準目前單元／複習單元，而不是「新增單元」
        return btn;
    }
    return fallback;
}

function scrollToBuiltinPathCurrent(instant) {
    const scroller = document.querySelector('#builtin-browser-body .bp-scroll');
    if (!scroller) return;
    const target = findPathCurrentTarget(scroller);
    if (!target) {
        if (instant) scroller.scrollTop = 0;
        else scroller.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }
    const scRect = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (!scRect.height || !rect.height) return;
    const contentTopOf = el => el.getBoundingClientRect().top - scRect.top + scroller.scrollTop;
    const contentBottomOf = el => el.getBoundingClientRect().bottom - scRect.top + scroller.scrollTop;
    const targetTop = contentTopOf(target);
    const targetBottom = contentBottomOf(target);
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const center = targetTop + rect.height / 2;
    let top = Math.max(0, center - scroller.clientHeight * 0.5);

    // 只停在卡片／單元列的邊界上：要嘛路徑說明卡片完整顯示，要嘛整張收上去，
    // 不要切到卡片或星形單元節點的一半；同時確保目前單元仍在畫面內。
    const candidates = [0];
    const banner = scroller.querySelector('.bp-banner');
    if (banner) candidates.push(contentBottomOf(banner) + 12);
    scroller.querySelectorAll('.bp-row').forEach(row => {
        candidates.push(contentTopOf(row));
        candidates.push(contentBottomOf(row));
    });
    let best = null;
    candidates.forEach(c => {
        if (c < 0 || c > maxScroll) return;
        if (targetTop < c - 1 || targetBottom > c + scroller.clientHeight + 1) return;
        if (best === null || Math.abs(c - top) < Math.abs(best - top)) best = c;
    });
    if (best === null) {
        const banner = scroller.querySelector('.bp-banner');
        const bannerEnd = banner ? contentBottomOf(banner) + 12 : 0;
        // 捲不到能把說明卡片整張收上去的位置時，就停在頂端，不要只切掉卡片的一半
        top = (bannerEnd > 0 && maxScroll < bannerEnd) ? 0 : Math.min(maxScroll, Math.max(0, top));
    } else {
        top = best;
    }
    if (instant) scroller.scrollTop = top;
    else scroller.scrollTo({ top: top, behavior: 'smooth' });
}

// 路徑一打開（或重新整理）就直接停在目前單元的位置，不用使用者慢慢滑
function schedulePathScrollToCurrent() {
    const tryScroll = () => {
        const modal = document.getElementById('builtin-browser-modal');
        if (!modal || !modal.classList.contains('active')) return false;
        const scroller = document.querySelector('#builtin-browser-body .bp-scroll');
        if (!scroller) return false;
        const rect = scroller.getBoundingClientRect();
        if (!rect.width || !rect.height) return false;
        scrollToBuiltinPathCurrent(true);
        return true;
    };
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { if (!tryScroll()) setTimeout(tryScroll, 90); });
    }
    setTimeout(tryScroll, 140);
    setTimeout(tryScroll, 420);
    setTimeout(tryScroll, 900);
}

// ------------------------------------------
// 第三層：底部詳情面板
// ------------------------------------------
function showBuiltinPathSheet(html) {
    const sheet = document.getElementById('bp-sheet');
    const backdrop = document.getElementById('bp-backdrop');
    const body = document.getElementById('bp-sheet-body');
    const page = document.querySelector('#builtin-browser-body .bp-page');
    if (!sheet || !backdrop || !body) return;
    body.innerHTML = html;
    sheet.classList.add('open');
    backdrop.classList.add('open');
    if (page) page.classList.add('bp-sheet-open');
}

function closeBuiltinPathSheet() {
    const sheet = document.getElementById('bp-sheet');
    const backdrop = document.getElementById('bp-backdrop');
    const page = document.querySelector('#builtin-browser-body .bp-page');
    if (sheet) sheet.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
    if (page) page.classList.remove('bp-sheet-open');
}

function showBuiltinPathToast(message) {
    const el = document.getElementById('bp-toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(builtinPathToastTimer);
    builtinPathToastTimer = setTimeout(function () { el.classList.remove('show'); }, 1900);
}

function openBuiltinPathUnit(unitNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const prog = getBuiltinPathProgress(meta);
    const unit = prog.units[unitNo - 1];
    if (!unit) return;
    const state = unit.state;
    const waiting = !!unit.waiting;
    const n = prog.stageDays;
    const stageNo = unit.stagesDone + 1;
    const isReviewDay = !unit.complete && unit.stagesDone >= 1 && unit.stagesDone < n;
    const status = unit.complete ? (unit.gold ? '已精熟' : '已完成')
        : state === 'locked' ? '尚未解鎖'
        : waiting ? '明天再來'
        : (n > 1 ? `第 ${stageNo}/${n} 關` : '進行中');
    const chip = state === 'locked' ? 'muted' : state === 'current' ? 'strong' : 'soft';
    const pct = unit.total ? Math.round(unit.learned / unit.total * 100) : 0;
    const stars = unit.total && unit.learned > 0
        ? (unit.mastered === unit.total ? 3 : (unit.learned === unit.total ? 2 : 1))
        : 0;
    const barClass = state === 'locked' ? 'muted' : '';
    const icon = state === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon();
    let cta = '';
    if (state === 'locked') {
        cta = `<button type="button" class="bp-cta primary disabled" disabled>${prog.currentNodeLabel ? `完成「${prog.currentNodeLabel}」後解鎖` : '尚未解鎖'}</button>`;
    } else if (unit.complete) {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathPractice('u', ${unitNo})">再練一次</button>`;
    } else if (waiting) {
        cta = `<button type="button" class="bp-cta primary disabled" disabled>今天已完成，明天再來</button>`;
    } else if (isReviewDay) {
        const dueCount = pathDueReviewIds(builtinPathWordIdSet(meta)).length;
        cta = dueCount > 0
            ? `<button type="button" class="bp-cta primary" onclick="builtinPathStartUnit(${unitNo})">開始複習（${dueCount} 字）</button>`
            : `<button type="button" class="bp-cta primary" onclick="builtinPathCompleteNoWordsToday('u', ${unitNo})">今天沒單字</button>`;
    } else {
        const startLabel = unit.learned > 0 ? '繼續學習' : '開始學習';
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathStartUnit(${unitNo})">${startLabel}</button>`;
    }
    const viewBtn = state !== 'locked' ? `<button type="button" class="bp-cta ghost" onclick="builtinPathViewUnit(${unitNo})">查看單字</button>` : '';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${state}">${icon}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${chip}">${status}</span>
                <h3>第 ${unitNo} 單元</h3>
                <p>${escapeHtml(meta.name)} · ${unit.total} 個字${n > 1 ? ` · 第 ${Math.min(stageNo, n)}/${n} 關` : ''}</p>
            </div>
        </div>
        <div class="bp-sheet-progress">
            <div class="bp-sp-row"><span>已熟悉單字</span><b>${unit.learned} / ${unit.total}</b></div>
            <div class="bp-sp-bar ${barClass}"><i style="width:${pct}%"></i></div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>待複習</span><b>${state === 'locked' ? '—' : unit.due}</b></div>
            <div class="bp-stat"><span>精熟星等</span><b>${builtinPathStarRow(stars)}</b></div>
            <div class="bp-stat"><span>單元字數</span><b>${unit.total}</b></div>
        </div>
        ${cta}
        ${viewBtn}
    `);
}

function openBuiltinPathPhrase(phraseNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const prog = getBuiltinPathProgress(meta);
    const unit = (prog.phraseUnits || [])[phraseNo - 1];
    if (!unit) return;
    const state = unit.state;
    const waiting = !!unit.waiting;
    const n = prog.stageDays;
    const stageNo = unit.stagesDone + 1;
    const isReviewDay = !unit.complete && unit.stagesDone >= 1 && unit.stagesDone < n;
    const status = unit.complete ? (unit.gold ? '已精熟' : '已完成')
        : state === 'locked' ? '尚未解鎖'
        : waiting ? '明天再來'
        : (n > 1 ? `第 ${stageNo}/${n} 關` : '進行中');
    const chip = state === 'locked' ? 'muted' : state === 'current' ? 'strong' : 'soft';
    const pct = unit.total ? Math.round(unit.learned / unit.total * 100) : 0;
    const stars = unit.total && unit.learned > 0
        ? (unit.mastered === unit.total ? 3 : (unit.learned === unit.total ? 2 : 1))
        : 0;
    const barClass = state === 'locked' ? 'muted' : '';
    const icon = state === 'locked' ? builtinPathLockIcon() : builtinPathPhraseIcon();
    let cta = '';
    if (state === 'locked') {
        cta = `<button type="button" class="bp-cta primary disabled" disabled>完成第 ${unit.fromUnitNo}–${unit.afterUnitNo} 單元後解鎖</button>`;
    } else if (unit.complete) {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathPractice('p', ${phraseNo})">再練一次</button>`;
    } else if (waiting) {
        cta = `<button type="button" class="bp-cta primary disabled" disabled>今天已完成，明天再來</button>`;
    } else if (isReviewDay) {
        const dueCount = pathDueReviewIds(builtinPathWordIdSet(meta)).length;
        cta = dueCount > 0
            ? `<button type="button" class="bp-cta primary" onclick="builtinPathStartPhrase(${phraseNo})">開始複習（${dueCount} 字）</button>`
            : `<button type="button" class="bp-cta primary" onclick="builtinPathCompleteNoWordsToday('p', ${phraseNo})">今天沒單字</button>`;
    } else {
        const startLabel = unit.learned > 0 ? '繼續學習' : '開始學習';
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathStartPhrase(${phraseNo})">${startLabel}</button>`;
    }
    const viewBtn = state !== 'locked' ? `<button type="button" class="bp-cta ghost" onclick="builtinPathViewPhrase(${phraseNo})">查看片語</button>` : '';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${state}">${icon}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${chip}">${status}</span>
                <h3>片語單元 ${phraseNo}</h3>
                <p>${escapeHtml(meta.name)} · 英文片語 LV${meta.level} · ${unit.total} 個片語${n > 1 ? ` · 第 ${Math.min(stageNo, n)}/${n} 關` : ''}</p>
            </div>
        </div>
        <div class="bp-sheet-progress">
            <div class="bp-sp-row"><span>已熟悉片語</span><b>${unit.learned} / ${unit.total}</b></div>
            <div class="bp-sp-bar ${barClass}"><i style="width:${pct}%"></i></div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>待複習</span><b>${state === 'locked' ? '—' : unit.due}</b></div>
            <div class="bp-stat"><span>精熟星等</span><b>${builtinPathStarRow(stars)}</b></div>
            <div class="bp-stat"><span>片語數量</span><b>${unit.total}</b></div>
        </div>
        ${cta}
        ${viewBtn}
    `);
}

function builtinPathCompleteNoWordsToday(kind, no) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const prog = getBuiltinPathProgress(meta);
    if (prog.studyLockedToday) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const item = kind === 'p' ? (prog.phraseUnits || [])[no - 1] : prog.units[no - 1];
    if (!item || item.complete) return;
    pathCompleteStageToday(pathKey, (kind === 'p' ? 'p' : 'u') + no);
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
}

function openBuiltinPathFinalReview() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const prog = getBuiltinPathProgress(meta);
    if (!prog.allComplete) return;
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const ended = pathDecisionOf(pathKey) === 'ended';
    const studyLocked = !!prog.studyLockedToday;
    const dueCount = pathDueReviewIds(builtinPathWordIdSet(meta)).length;
    let cta = '';
    if (ended) {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinPathContinuePath()">繼續路徑</button>';
    } else if (studyLocked) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已學習，明天再來</button>';
    } else if (dueCount > 0) {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathStartFinalReview()">開始複習（${dueCount} 字）</button>`;
    } else {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinPathFinalReviewNoWords()">今天沒單字</button>';
    }
    const endBtn = ended ? '' : '<button type="button" class="bp-cta ghost" onclick="builtinPathEndPath()">結束路徑</button>';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${ended ? 'locked' : 'current'}">${ended ? builtinPathLockIcon() : builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${ended ? 'muted' : 'strong'}">${ended ? '已結束' : '複習單元'}</span>
                <h3>複習單元</h3>
                <p>${escapeHtml(meta.name)} · ${ended ? '路徑已結束，可按繼續路徑再複習' : '依 FSRS 每日複習到期的單字'}</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>今日到期</span><b>${dueCount}</b></div>
            <div class="bp-stat"><span>已學單字</span><b>${prog.learnedItems.toLocaleString()}</b></div>
            <div class="bp-stat"><span>複習天數</span><b>不限</b></div>
        </div>
        <p class="bp-desc">複習單元沒有環，也沒有完成的一天：每天打開複習這條路徑當天到期的單字；今天沒有到期的單字時按「今天沒單字」即可。也可以選擇結束這條路徑，之後還能在這裡按「繼續路徑」。</p>
        ${cta}
        ${endBtn}
    `);
}

function builtinPathEndPath() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    pathSetDecision(builtinPathMetaKeyForLevel(meta), 'ended');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('已結束這條路徑');
}

function builtinPathContinuePath() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    pathSetDecision(builtinPathMetaKeyForLevel(meta), 'continue');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('繼續這條路徑');
}

function builtinPathFinalReviewNoWords() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (meta) builtinPathMarkStudied(builtinPathMetaKeyForLevel(meta));
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的複習');
}

async function builtinPathStartFinalReview() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const prog = getBuiltinPathProgress(meta);
    if (!prog.allComplete) return;
    if (prog.studyLockedToday) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    closeBuiltinPathSheet();
    const group = ensureBuiltinBrowserGroup(meta);
    const bankUnitId = (group && group.units && group.units[0] && group.units[0].id) || ('builtin_lv' + meta.level + '_u1');
    try {
        const dueWords = await pathLoadDueReviewWords(builtinPathWordIdSet(meta));
        if (!dueWords.length) {
            builtinPathFinalReviewNoWords();
            return;
        }
        ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
            const el = document.getElementById(id);
            if (el) document.body.appendChild(el);
        });
        launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: bankUnitId, customWords: dueWords, pathUnit: true });
        watchBuiltinPathSession(function (completed) {
            if (completed) builtinPathMarkStudied(pathKey);
        });
    } catch (err) {
        alert('讀取複習單字失敗：' + (err && err.message ? err.message : err));
    }
}

function openBuiltinPathTrophy() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const prog = getBuiltinPathProgress(meta);
    const tag = builtinPathLevelTag(meta);
    if (!prog.allComplete) {
        const remaining = Math.max(0, prog.pathUnitCount - prog.pathCompleted);
        const pct = prog.pathUnitCount ? Math.round(prog.pathCompleted / prog.pathUnitCount * 100) : 0;
        const desc = `還差 <b>${remaining} 個單元</b>。把 ${escapeHtml(meta.name)} 全部 ${prog.totalItems.toLocaleString()} 個字與片語走完，就能拿到這座獎章。`;
        showBuiltinPathSheet(`
            <div class="bp-sheet-head">
                <div class="bp-sheet-icon bp-trophy-orb">${builtinPathTrophyIcon()}</div>
                <div class="bp-sheet-info">
                    <span class="bp-chip muted">尚未達成</span>
                    <h3>完成 ${escapeHtml(tag || meta.name)} 獎章</h3>
                    <p>完成全部 ${prog.unitCount} 個單元即可獲得</p>
                </div>
            </div>
            <div class="bp-sheet-progress">
                <div class="bp-sp-row"><span>已完成單元</span><b>${prog.pathCompleted} / ${prog.pathUnitCount}</b></div>
                <div class="bp-sp-bar"><i style="width:${pct}%"></i></div>
            </div>
            <div class="bp-desc">${desc}</div>
            <button type="button" class="bp-cta muted disabled" disabled>還差 ${remaining} 個單元</button>
        `);
        return;
    }
    // 全部單元完成後，複習單元併在這最後一個關卡（完成獎章）裡
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const ended = pathDecisionOf(pathKey) === 'ended';
    const studyLocked = !!prog.studyLockedToday;
    const dueCount = pathDueReviewIds(builtinPathWordIdSet(meta)).length;
    let cta = '';
    if (ended) {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinPathContinuePath()">繼續路徑</button>';
    } else if (studyLocked) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已學習，明天再來</button>';
    } else if (dueCount > 0) {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinPathStartFinalReview()">開始複習（${dueCount} 字）</button>`;
    } else {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinPathFinalReviewNoWords()">今天沒單字</button>';
    }
    const endBtn = ended ? '' : '<button type="button" class="bp-cta ghost" onclick="builtinPathEndPath()">結束路徑</button>';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon bp-trophy-orb">${builtinPathTrophyIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${ended ? 'muted' : 'strong'}">${ended ? '已結束' : '複習單元'}</span>
                <h3>完成 ${escapeHtml(tag || meta.name)} 獎章</h3>
                <p>${escapeHtml(meta.name)} · 全部 ${prog.pathUnitCount} 個單元完成</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>今日到期</span><b>${dueCount}</b></div>
            <div class="bp-stat"><span>已學字與片語</span><b>${prog.learnedItems.toLocaleString()}</b></div>
            <div class="bp-stat"><span>複習天數</span><b>不限</b></div>
        </div>
        ${cta}
        ${endBtn}
    `);
}

function builtinPathNextCard(level, unlocked) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    const nextMeta = getBuiltinBrowserMeta(level);
    if (unlocked) {
        enterBuiltinLevel(level);
        return;
    }
    if (meta && nextMeta) showBuiltinPathToast(`完成 ${meta.name} 後解鎖 ${nextMeta.name}`);
}

// ------------------------------------------
// 進入實際單元：開始練習、查看單字、查看單字表
// ------------------------------------------
function ensureBuiltinBrowserGroup(meta) {
    if (!meta) return null;
    const groupId = 'builtin_lv' + meta.level;
    let group = (vocabBanks || []).find(g => g.groupId === groupId);
    let changed = false;
    if (!group) {
        group = { groupId: groupId, groupName: meta.groupName || meta.name, builtin: true, units: [] };
        vocabBanks.push(group);
        changed = true;
    }
    if (!group.builtin) { group.builtin = true; changed = true; }
    if (!group.groupName) { group.groupName = meta.groupName || meta.name; changed = true; }
    group.units = group.units || [];
    const unitPrefix = meta.unitPrefix || meta.name;
    const unitTotal = builtinPathUnitCount(meta);
    for (let unitNo = 1; unitNo <= unitTotal; unitNo++) {
        const unitId = groupId + '_u' + unitNo;
        if (group.units.some(unit => unit.id === unitId)) continue;
        const unitName = unitPrefix + ' ' + unitNo;
        if (group.units.some(unit => (unit.name || unit.title) === unitName)) continue;
        const start = (unitNo - 1) * BUILTIN_VOCAB_UNIT_SIZE;
        const wordCount = Math.max(0, Math.min(BUILTIN_VOCAB_UNIT_SIZE, (meta.wordCount || 0) - start));
        group.units.push({
            groupId: groupId,
            groupName: group.groupName || meta.name,
            id: unitId,
            name: unitName,
            builtin: true,
            wordCount: wordCount || BUILTIN_VOCAB_UNIT_SIZE,
            words: [],
            vocabFont: meta.font || 'default'
        });
        changed = true;
    }
    if (typeof ensureBuiltinPhraseUnits === 'function' && ensureBuiltinPhraseUnits(group, meta)) changed = true;
    if (changed) {
        try { saveVocabBanks(); } catch (e) { /* 空間不足時仍可繼續使用 */ }
    }
    return group;
}

async function builtinPathRunStage(meta, kind, no, unitId, bankUnitId) {
    const pathKey = builtinPathMetaKeyForLevel(meta);
    const prog = getBuiltinPathProgress(meta);
    const item = kind === 'p' ? (prog.phraseUnits || [])[no - 1] : prog.units[no - 1];
    if (!item) return;
    const beforeStages = item.stagesDone || 0;
    if (item.state === 'locked') {
        closeBuiltinPathSheet();
        showBuiltinPathToast('尚未解鎖');
        return;
    }
    if (item.complete) {
        closeBuiltinPathSheet();
        return;
    }
    if (prog.studyLockedToday || item.waiting) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const key = (kind === 'p' ? 'p' : 'u') + no;
    const isReviewStage = item.stagesDone >= 1;
    closeBuiltinPathSheet();
    ensureBuiltinBrowserGroup(meta);
    try {
        await ensureBuiltinUnitLoaded(unitId);
        const unit = doubleFind(unitId);
        if (!isReviewStage && (!unit || !(unit.words || []).length)) {
            alert(kind === 'p' ? '這個片語單元還沒有片語喔！' : '這個單元還沒有單字喔！');
            return;
        }
        let words;
        if (!isReviewStage) {
            await pathEnsureReviewWordsReady();
            const dueWords = await pathLoadDueReviewWords(builtinPathWordIdSet(meta));
            words = pathInterleaveWords(unit.words, dueWords);
        } else {
            words = await pathLoadDueReviewWords(builtinPathWordIdSet(meta));
            if (!words.length) {
                pathCompleteStageToday(pathKey, key);
                refreshBuiltinPathView();
                showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
                return;
            }
        }
        if (!words.length) {
            alert(kind === 'p' ? '這個片語單元還沒有片語喔！' : '這個單元還沒有單字喔！');
            return;
        }
        ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
            const el = document.getElementById(id);
            if (el) document.body.appendChild(el);
        });
        builtinPathMarkStarted(pathKey, key);
        launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: bankUnitId, customWords: words, pathUnit: true });
        watchBuiltinPathSession(function (completed) {
            if (!isReviewStage) {
                // 第 1 關：單元單字全部學會後，getBuiltinPathProgress 會自動記成第 1 關
                const after = getBuiltinPathProgress(meta);
                const cur = kind === 'p' ? (after.phraseUnits || [])[no - 1] : after.units[no - 1];
                if (cur && cur.stagesDone > beforeStages) builtinPathMarkStudied(pathKey);
            } else if (completed && pathAnyReviewedToday(words)) {
                const after = getBuiltinPathProgress(meta);
                const cur = kind === 'p' ? (after.phraseUnits || [])[no - 1] : after.units[no - 1];
                if (cur && cur.stagesDone < after.stageDays) {
                    builtinPathAdvanceStage(pathKey, key);
                    builtinPathMarkStudied(pathKey);
                }
            }
        });
    } catch (err) {
        alert((kind === 'p' ? '讀取片語失敗：' : '讀取單元失敗：') + (err && err.message ? err.message : err));
    }
}

async function builtinPathStartUnit(unitNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const unitId = 'builtin_lv' + meta.level + '_u' + unitNo;
    await builtinPathRunStage(meta, 'u', unitNo, unitId, unitId);
}

async function builtinPathStartPhrase(phraseNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const unitId = 'builtin_lv' + meta.level + '_p' + phraseNo;
    await builtinPathRunStage(meta, 'p', phraseNo, unitId, unitId);
}

// 已完成的內建單元／片語單元可以「再練一次」：不改動路徑關卡進度
async function builtinPathPractice(kind, no) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const unitId = 'builtin_lv' + meta.level + '_' + (kind === 'p' ? 'p' : 'u') + no;
    closeBuiltinPathSheet();
    ensureBuiltinBrowserGroup(meta);
    try {
        await ensureBuiltinUnitLoaded(unitId);
        const unit = doubleFind(unitId);
        const words = ((unit && unit.words) || []).slice();
        if (!words.length) {
            alert(kind === 'p' ? '這個片語單元還沒有片語喔！' : '這個單元還沒有單字喔！');
            return;
        }
        ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
            const el = document.getElementById(id);
            if (el) document.body.appendChild(el);
        });
        launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: unitId, customWords: words, pathUnit: true });
        watchBuiltinPathSession(function () { /* 再練一次不推進關卡 */ });
    } catch (err) {
        alert((kind === 'p' ? '讀取片語失敗：' : '讀取單元失敗：') + (err && err.message ? err.message : err));
    }
}

function watchBuiltinPathSession(onClosed) {
    if (builtinPathSessionWatch) clearInterval(builtinPathSessionWatch);
    let sawOpen = false;
    builtinPathSessionWatch = setInterval(function () {
        const fc = document.getElementById('vocab-flashcard-modal');
        const qz = document.getElementById('vocab-quiz-modal');
        const open = (fc && fc.classList.contains('active')) || (qz && qz.classList.contains('active'));
        if (open) { sawOpen = true; return; }
        if (!sawOpen) return;
        clearInterval(builtinPathSessionWatch);
        builtinPathSessionWatch = null;
        const completed = (typeof isPathSessionCompleted === 'function') ? !!isPathSessionCompleted() : false;
        if (typeof onClosed === 'function') {
            try { onClosed(completed); } catch (e) { /* 進度記錄失敗不影響畫面 */ }
        }
        refreshBuiltinPathView();
    }, 500);
}

function refreshBuiltinPathView() {
    if (builtinBrowserState.layer !== 3) return;
    const modal = document.getElementById('builtin-browser-modal');
    if (!modal || !modal.classList.contains('active')) return;
    const body = document.getElementById('builtin-browser-body');
    if (!body) return;
    if (builtinBrowserState.customGroupId) {
        const group = (vocabBanks || []).find(g => g.groupId === builtinBrowserState.customGroupId);
        if (group) renderCustomPathPage(group, body);
        return;
    }
    if (builtinBrowserState.mixed) {
        const mixedLang = getBuiltinBrowserLang(builtinBrowserState.langKey);
        if (mixedLang) renderBuiltinMixedPathPage(mixedLang, body);
        return;
    }
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    renderBuiltinPathPage(meta, body, true);
}

async function builtinPathViewUnit(unitNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const unitId = 'builtin_lv' + meta.level + '_u' + unitNo;
    closeBuiltinPathSheet();
    ensureBuiltinBrowserGroup(meta);
    try {
        await openVocabBankDetail(unitId);
    } catch (err) {
        alert('讀取單字失敗：' + (err && err.message ? err.message : err));
    }
}

async function builtinPathViewPhrase(phraseNo) {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    const unitId = 'builtin_lv' + meta.level + '_p' + phraseNo;
    closeBuiltinPathSheet();
    ensureBuiltinBrowserGroup(meta);
    try {
        await openVocabBankDetail(unitId);
    } catch (err) {
        alert('讀取片語失敗：' + (err && err.message ? err.message : err));
    }
}

async function builtinPathViewBank() {
    const meta = getBuiltinBrowserMeta(builtinBrowserState.level);
    if (!meta) return;
    closeBuiltinPathSheet();
    const group = ensureBuiltinBrowserGroup(meta);
    if (!group) return;
    await openVocabUnitsModal(group.groupId);
}


// ------------------------------------------
// 混成路徑（每個單元的單字在打開時才從語言內各級混合挑選）
// ------------------------------------------
const DB_BUILTIN_MIXED_PATH = `builtinMixedPath_${DB_VERSION}`;
const BUILTIN_MIXED_DEFAULT_CARDS = 20;

let builtinMixedLevelCache = new Map();
let builtinMixedLevelPromises = new Map();
const BUILTIN_MIXED_CACHE_LEVELS = 2;
let builtinMixedSession = null;

function enterBuiltinMixed(langKey) {
    if (!getBuiltinBrowserLang(langKey)) return;
    builtinBrowserState = { layer: 3, langKey: langKey, level: null, mixed: true };
    renderBuiltinBrowser();
}

function builtinMixedNewId() {
    return (typeof newWordId === 'function')
        ? newWordId()
        : (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString()));
}

function builtinMixedShuffle(length) {
    const order = Array.from({ length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

// 固定種子的洗牌：儲存時只留 seed，需要時用同一個 seed 重建完全相同的順序
function builtinMixedRandomSeed() {
    return (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
}

function builtinMixedShuffleSeeded(length, seed) {
    let s = (seed >>> 0) || 1;
    const rand = function () {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const order = Array.from({ length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

function builtinMixedNewOrderProgress(count) {
    const seed = builtinMixedRandomSeed();
    return { seed: seed, order: builtinMixedShuffleSeeded(count, seed), cursor: 0 };
}

// 混成路徑不一次載入所有等級：目前等級、低一等、高一等、高兩等（共四個等級，邊界則取現有等級）
// 每個等級各自保存洗牌順序與游標；實際卡片用到哪一級才讀該級檔案（最多保留 2 級在記憶體）
function builtinMixedPoolForLevel(lang, currentLevel) {
    if (!lang || !lang.levels.length) {
        return { levels: [], total: 0, currentIndex: -1, currentLevel: null, currentMeta: null, currentLabel: '', labels: [], poolLevels: [] };
    }
    let currentIndex = lang.levels.findIndex(meta => meta.level === Number(currentLevel));
    if (currentIndex < 0) currentIndex = 0;
    const indexes = [...new Set([currentIndex - 1, currentIndex, currentIndex + 1, currentIndex + 2].filter(i => i >= 0 && i < lang.levels.length))].sort((a, b) => a - b);
    const levels = indexes.map(index => {
        const meta = lang.levels[index];
        return { meta: meta, level: meta.level, label: meta.pickLabel || meta.name, count: Math.max(0, meta.wordCount || 0) };
    });
    const currentMeta = lang.levels[currentIndex];
    return {
        levels: levels,
        total: levels.reduce((sum, entry) => sum + entry.count, 0),
        currentIndex: currentIndex,
        currentLevel: currentMeta ? currentMeta.level : null,
        currentMeta: currentMeta,
        currentLabel: currentMeta ? (currentMeta.pickLabel || currentMeta.name) : '',
        labels: levels.map(entry => entry.label),
        poolLevels: levels.map(entry => entry.level)
    };
}

function builtinMixedEnsureLevelProgress(state, meta) {
    const level = meta.level;
    const count = Math.max(0, meta.wordCount || 0);
    const progress = state.levelProgress[level];
    // 由種子儲存的順序：載入後用同一個 seed 重建
    if (progress && Number.isInteger(progress.seed) && !Array.isArray(progress.order)) {
        progress.order = builtinMixedShuffleSeeded(count, progress.seed);
        if (!Number.isInteger(progress.cursor) || progress.cursor < 0 || progress.cursor > count) {
            progress.cursor = 0;
            return true;
        }
        return false;
    }
    const validOrder = progress && Array.isArray(progress.order) && progress.order.length === count
        && progress.order.every(value => Number.isInteger(value) && value >= 0 && value < count);
    if (!validOrder) {
        state.levelProgress[level] = builtinMixedNewOrderProgress(count);
        return true;
    }
    if (!Number.isInteger(progress.cursor) || progress.cursor < 0 || progress.cursor > count) {
        progress.cursor = 0;
        return true;
    }
    return false;
}

function builtinMixedEnsurePoolProgress(lang, state, currentLevel) {
    const pool = builtinMixedPoolForLevel(lang, currentLevel);
    let changed = false;
    pool.levels.forEach(entry => { if (builtinMixedEnsureLevelProgress(state, entry.meta)) changed = true; });
    return { pool: pool, changed: changed };
}

function builtinMixedPoolSummary(state, pool) {
    const rows = pool.levels.map(entry => {
        const progress = state.levelProgress[entry.level] || { cursor: 0 };
        const seen = Math.max(0, Math.min(entry.count, Number.isInteger(progress.cursor) ? progress.cursor : 0));
        const percent = entry.count ? Math.round(seen / entry.count * 100) : 0;
        return { entry: entry, seen: seen, total: entry.count, percent: percent, complete: entry.count > 0 && seen >= entry.count };
    });
    const seenTotal = rows.reduce((sum, row) => sum + row.seen, 0);
    return { rows: rows, seenTotal: seenTotal, total: pool.total, percent: pool.total ? Math.round(seenTotal / pool.total * 100) : 0 };
}

function builtinMixedTotal(langKey) {
    return ensureBuiltinMixedLangState(langKey).pool.total;
}

function clearBuiltinMixedCache() {
    builtinMixedLevelCache.clear();
    builtinMixedLevelPromises.clear();
}

function touchBuiltinMixedCache(level, records) {
    if (builtinMixedLevelCache.has(level)) builtinMixedLevelCache.delete(level);
    builtinMixedLevelCache.set(level, records);
    while (builtinMixedLevelCache.size > BUILTIN_MIXED_CACHE_LEVELS) {
        const oldest = builtinMixedLevelCache.keys().next().value;
        builtinMixedLevelCache.delete(oldest);
    }
}

async function loadBuiltinMixedLevelRecords(level) {
    if (builtinMixedLevelCache.has(level)) {
        const records = builtinMixedLevelCache.get(level);
        touchBuiltinMixedCache(level, records);
        return records;
    }
    const meta = BUILTIN_VOCAB_LEVELS.find(item => item.level === level);
    if (!meta) throw new Error('找不到等級 ' + level);
    let promise = builtinMixedLevelPromises.get(level);
    if (!promise) {
        promise = fetchBuiltinVocabRecords(meta).then(records => {
            touchBuiltinMixedCache(level, records);
            return records;
        }).finally(() => { builtinMixedLevelPromises.delete(level); });
        builtinMixedLevelPromises.set(level, promise);
    }
    return promise;
}

async function builtinMixedResolvePicks(picks) {
    const groups = new Map();
    picks.forEach((pick, pos) => {
        if (!groups.has(pick.level)) groups.set(pick.level, { label: pick.label, entries: [] });
        groups.get(pick.level).entries.push({ pos: pos, index: pick.index });
    });
    const results = new Array(picks.length).fill(null);
    for (const [level, group] of groups) {
        const records = await loadBuiltinMixedLevelRecords(level);
        group.entries.forEach(entry => {
            const record = records[entry.index];
            if (record) results[entry.pos] = { level: level, label: group.label, index: entry.index, record: record };
        });
    }
    return results.filter(Boolean);
}

function getBuiltinMixedStore() {
    try {
        const saved = JSON.parse(storeGetItem(DB_BUILTIN_MIXED_PATH) || 'null');
        if (saved && saved.version === 1 && saved.langs && typeof saved.langs === 'object') return saved;
    } catch (e) { /* 損壞時重建 */ }
    return { version: 1, langs: {} };
}

// 儲存時把「由種子產生的洗牌順序」只留 seed（載入時用同一個種子重建順序），再用 LZ 無損壓縮
function saveBuiltinMixedStore(store) {
    let payload = store;
    try {
        const outLangs = {};
        Object.keys(store.langs || {}).forEach(langKey => {
            const st = store.langs[langKey];
            if (!st || typeof st !== 'object') { outLangs[langKey] = st; return; }
            const progressOut = {};
            Object.keys(st.levelProgress || {}).forEach(levelKey => {
                const progress = st.levelProgress[levelKey];
                if (progress && Number.isInteger(progress.seed) && Array.isArray(progress.order)) {
                    const copy = Object.assign({}, progress);
                    delete copy.order;
                    progressOut[levelKey] = copy;
                } else {
                    progressOut[levelKey] = progress;
                }
            });
            outLangs[langKey] = Object.assign({}, st, { levelProgress: progressOut });
        });
        payload = Object.assign({}, store, { langs: outLangs });
    } catch (e) { payload = store; }
    storeSetItem(DB_BUILTIN_MIXED_PATH, JSON.stringify(payload));
}

function ensureBuiltinMixedLangState(langKey) {
    const lang = getBuiltinBrowserLang(langKey);
    const store = getBuiltinMixedStore();
    let state = store.langs[langKey];
    let changed = false;
    if (!lang || !lang.levels.length) return { store: store, state: state || null, pool: builtinMixedPoolForLevel(lang, 0) };
    if (!state || typeof state !== 'object') {
        state = { currentLevel: null, startLevel: null, levelProgress: {}, effortByLevel: {}, units: [], updatedAt: 0 };
        store.langs[langKey] = state;
        changed = true;
    }
    if (!state.levelProgress || typeof state.levelProgress !== 'object' || Array.isArray(state.levelProgress)) {
        state.levelProgress = {};
        changed = true;
    }
    if (!Array.isArray(state.units)) { state.units = []; changed = true; }
    const beforeUnits = state.units.length;
    state.units = state.units.filter(unit => unit && Number.isInteger(unit.no) && unit.no > 0);
    if (state.units.length !== beforeUnits) changed = true;
    if (!lang.levels.some(meta => meta.level === Number(state.currentLevel))) {
        state.currentLevel = lang.levels[0].level;
        changed = true;
    }
    if (!state.effortByLevel || typeof state.effortByLevel !== 'object' || Array.isArray(state.effortByLevel)) {
        state.effortByLevel = {};
        changed = true;
    }
    ['deck', 'cursor', 'cycle', 'poolLevels'].forEach(key => {
        if (Object.prototype.hasOwnProperty.call(state, key)) { delete state[key]; changed = true; }
    });
    const ensured = builtinMixedEnsurePoolProgress(lang, state, state.currentLevel);
    if (ensured.changed) changed = true;
    // 努力紀錄的舊資料：用各級已翻卡片數補上
    lang.levels.forEach(meta => {
        const p = state.levelProgress[meta.level];
        const used = p && Number.isInteger(p.cursor) ? p.cursor : 0;
        if (used > 0 && !state.effortByLevel[meta.level]) {
            state.effortByLevel[meta.level] = { cards: used, familiar: 0, unfamiliar: 0 };
            changed = true;
        }
    });
    // 記錄一開始選的等級
    if (!lang.levels.some(meta => meta.level === Number(state.startLevel))) {
        let inferred = null;
        lang.levels.forEach(meta => {
            const e = state.effortByLevel[meta.level];
            const used = e ? ((Number(e.cards) || 0) + (Number(e.familiar) || 0) + (Number(e.unfamiliar) || 0)) : 0;
            if (used > 0 && (inferred === null || meta.level < inferred)) inferred = meta.level;
        });
        state.startLevel = inferred !== null ? inferred : state.currentLevel;
        changed = true;
    }
    if (state.units.length === 0 && Number(state.startLevel) !== Number(state.currentLevel)) {
        state.startLevel = state.currentLevel;
        changed = true;
    }
    if (builtinMixedCleanupLegacyReviewUnits(lang, state)) changed = true;
    if (changed) {
        try { saveBuiltinMixedStore(store); } catch (e) { /* 空間不足時仍可繼續使用 */ }
    }
    return { store: store, state: state, pool: ensured.pool };
}

function changeBuiltinMixedCurrentLevel(value) {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const level = Number(value);
    if (!lang.levels.some(meta => meta.level === level)) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    if (!data.state || data.state.currentLevel === level) return;
    data.state.currentLevel = level;
    if ((data.state.units || []).length === 0) data.state.startLevel = level;
    data.state.updatedAt = Date.now();
    try { saveBuiltinMixedStore(data.store); } catch (e) { /* 空間不足時仍可繼續使用 */ }
    const body = document.getElementById('builtin-browser-body');
    if (body) renderBuiltinMixedPathPage(lang, body);
}

function builtinMixedGroupForLang(langKey) {
    const lang = getBuiltinBrowserLang(langKey);
    const groupId = 'builtin_mixed_' + langKey;
    const groupName = (lang ? lang.name : langKey) + '混成';
    let group = (vocabBanks || []).find(item => item.groupId === groupId);
    if (!group) {
        group = { groupId: groupId, groupName: groupName, units: [] };
        vocabBanks.push(group);
    }
    group.units = group.units || [];
    if (!group.groupName) group.groupName = groupName;
    return group;
}

function builtinMixedVocabUnit(langKey, unitId) {
    const group = (vocabBanks || []).find(item => item.groupId === 'builtin_mixed_' + langKey);
    if (!group) return null;
    return (group.units || []).find(unit => unit.id === unitId) || null;
}

function builtinMixedWordIdSet(langKey, state) {
    const set = new Set();
    ((state && state.units) || []).forEach(entry => {
        const unit = builtinMixedVocabUnit(langKey, entry.unitId);
        ((unit && unit.words) || []).forEach(w => { if (w && w.id) set.add(w.id); });
    });
    return set;
}

function builtinMixedUnitProgress(langKey, entry) {
    const unit = builtinMixedVocabUnit(langKey, entry.unitId);
    const words = (unit && unit.words) || [];
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    let learned = 0;
    let mastered = 0;
    let due = 0;
    const today = (typeof todayString === 'function') ? todayString() : '';
    words.forEach(word => {
        const card = word && cards[word.id];
        if (!card || !(card.reps > 0)) return;
        learned++;
        if ((card.s || 0) >= 30) mastered++;
        if (today && card.dueDate && card.dueDate <= today) due++;
    });
    const total = words.length;
    const learnedAll = total === 0 || learned === total;
    const pathKey = builtinPathMetaKeyForMixed(langKey);
    const stageDays = getBuiltinPathDays(pathKey);
    const stagesDone = builtinPathStageOf(pathKey, 'u' + entry.no, learnedAll);
    const complete = total === 0 || stagesDone >= stageDays;
    return { total: total, learned: learned, mastered: mastered, due: due, learnedAll: learnedAll, stagesDone: stagesDone, stageDays: stageDays, complete: complete, gold: complete && total > 0 && mastered === total };
}

// 移除上一版自動延長的複習單元（改用單元多關＋最後一個複習單元）
function builtinMixedCleanupLegacyReviewUnits(lang, state) {
    if (!lang || !state || !Array.isArray(state.units)) return false;
    let changed = false;
    const removed = new Set();
    const before = state.units.length;
    state.units = state.units.filter(entry => {
        if (entry && entry.review) { removed.add(entry.unitId); return false; }
        return true;
    });
    if (state.units.length !== before) changed = true;
    if (removed.size) {
        const group = (vocabBanks || []).find(g => g.groupId === 'builtin_mixed_' + lang.key);
        if (group && Array.isArray(group.units)) {
            const count = group.units.length;
            group.units = group.units.filter(unit => !(unit && (removed.has(unit.id) || unit.pathReview)));
            if (group.units.length !== count) {
                changed = true;
                if (typeof saveVocabBanks === 'function') saveVocabBanks();
            }
        }
    }
    return changed;
}

function builtinMixedPlusIcon() {
    return '<svg class="bp-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
}

// 混成單元的單字只存 builtin 單字編號（blv{level}_{index}）這個小 key，內容使用時才從內建資料讀取
function builtinMixedWordRefInfo(id) {
    const m = /^blv(\d+)_(\d+)$/.exec(String(id || ''));
    return m ? { level: parseInt(m[1], 10), index: parseInt(m[2], 10) } : null;
}

async function hydrateMixedGroupBrief(group) {
    if (!group || !/^builtin_mixed_/.test(String(group.groupId || ''))) return;
    if (typeof loadBuiltinBriefLevel !== 'function') return;
    const refs = [];
    (group.units || []).forEach(unit => {
        (unit.words || []).forEach(word => {
            if (!word) return;
            if (word.word) return;
            const info = builtinMixedWordRefInfo(word.id);
            if (info) refs.push({ word: word, level: info.level, index: info.index });
        });
    });
    if (!refs.length) return;
    const levels = [...new Set(refs.map(ref => ref.level))];
    for (const level of levels) {
        let brief = [];
        try { brief = await loadBuiltinBriefLevel(level); } catch (e) { brief = []; }
        refs.filter(ref => ref.level === level).forEach(ref => {
            const rec = brief[ref.index];
            if (!rec) return;
            ref.word.word = rec.word;
            ref.word.meanings = rec.meaning ? rec.meaning.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
            ref.word.__briefOnly = true;
        });
    }
}

async function hydrateAllMixedGroupsBrief() {
    const groups = (vocabBanks || []).filter(group => /^builtin_mixed_/.test(String(group.groupId || '')));
    for (const group of groups) await hydrateMixedGroupBrief(group);
}

async function hydrateMixedGroup(group) {
    if (!group || !/^builtin_mixed_/.test(String(group.groupId || ''))) return;
    const refs = [];
    (group.units || []).forEach(unit => {
        (unit.words || []).forEach(word => {
            if (!word) return;
            if (word.word && !word.__briefOnly) return;
            const info = builtinMixedWordRefInfo(word.id);
            if (info) refs.push({ word: word, level: info.level, index: info.index });
        });
    });
    if (!refs.length) return;
    const byLevel = new Map();
    refs.forEach(ref => {
        if (!byLevel.has(ref.level)) byLevel.set(ref.level, []);
        byLevel.get(ref.level).push(ref);
    });
    for (const [level, list] of byLevel) {
        let records = [];
        try { records = await loadBuiltinMixedLevelRecords(level); } catch (e) { records = []; }
        list.forEach(ref => {
            const record = records[ref.index];
            if (!record) return;
            const full = builtinVocabWord(record, ref.word.id);
            ref.word.word = full.word;
            ref.word.meanings = full.meanings;
            ref.word.reading = full.reading;
            ref.word.note = full.note;
            delete ref.word.__briefOnly;
        });
    }
}

async function hydrateAllMixedGroups() {
    const groups = (vocabBanks || []).filter(group => /^builtin_mixed_/.test(String(group.groupId || '')));
    for (const group of groups) await hydrateMixedGroup(group);
}

function builtinMixedUnitStateMap(langKey, state) {
    const pathKey = builtinPathMetaKeyForMixed(langKey);
    const today = (typeof todayString === 'function') ? todayString() : '';
    const lockedToday = !!(today && builtinPathLastStudyOn(pathKey) === today);
    const map = {};
    let activeAssigned = false;
    (state.units || []).forEach(entry => {
        const progress = builtinMixedUnitProgress(langKey, entry);
        let stateClass = 'locked';
        let waiting = false;
        let ring = null;
        if (progress.complete) {
            stateClass = progress.gold ? 'mastered' : 'done';
        } else if (!activeAssigned) {
            activeAssigned = true;
            stateClass = 'current';
            waiting = lockedToday;
            ring = { days: progress.stageDays, day: progress.stagesDone };
        }
        map[entry.no] = { entry: entry, progress: progress, state: stateClass, waiting: waiting, ring: ring };
    });
    const extraDates = (state.units || []).filter(unit => !unit || !unit.review).map(unit => {
        if (!unit || !unit.createdAt) return '';
        try { return formatDate(new Date(unit.createdAt)); } catch (e) { return ''; }
    }).filter(Boolean);
    const addGate = builtinPathAddGate(pathKey, extraDates);
    return { pathKey: pathKey, map: map, newWaiting: !addGate.allowed, addGate: addGate, newLabel: builtinPathAddGateLabel(addGate) };
}

function builtinMixedUnitNodeHtml(node, off) {
    const state = node.state;
    const isCurrent = state === 'current';
    const waiting = !!node.waiting;
    const label = '混成 ' + node.entry.no;
    const stageDays = (node.ring && node.ring.days) || (node.progress && node.progress.stageDays) || 1;
    const stageDone = (node.progress && node.progress.stagesDone) || 0;
    const stageNo = stageDone + 1;
    const waitText = stageDone === 0 ? '明天解鎖' : '明天繼續';
    const stateText = state === 'mastered' ? '已精熟' : state === 'done' ? '已完成' : isCurrent ? (waiting ? waitText : '進行中') : '尚未解鎖';
    const icon = state === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon();
    let bubble = '';
    if (isCurrent) {
        if (waiting) bubble = '<div class="bp-bubble waiting">' + waitText + '</div>';
        else if (stageDays > 1) bubble = '<div class="bp-bubble">' + (stageDone === 0 ? ('開始混成 ' + node.entry.no) : ('第 ' + stageNo + '/' + stageDays + ' 關')) + '</div>';
        else bubble = '<div class="bp-bubble">開始混成 ' + node.entry.no + '</div>';
    }
    return '<div class="bp-row' + (isCurrent ? ' current-row' : '') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node ' + state + '" onclick="openBuiltinMixedUnit(' + node.entry.no + ')" aria-label="' + label + '，' + stateText + '">' +
        builtinPathShapeSvg() + icon +
        '</button>' +
        (node.ring ? builtinPathRingSvg(node.ring, off) : '') +
        '</div>' +
        '<div class="bp-label ' + state + '">' + label + '</div>' +
        '</div>' +
        '</div>';
}

function builtinMixedNewNodeHtml(node, off) {
    const waiting = !!(node && node.waiting);
    const waitLabel = node && node.label ? node.label : '明天解鎖';
    const label = waiting ? waitLabel : '新增單元';
    const state = waiting ? 'locked' : 'current';
    return '<div class="bp-row' + (waiting ? '' : ' current-row') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        (waiting ? '' : '<div class="bp-bubble">新增混成單元</div>') +
        '<button type="button" class="bp-node ' + state + '" onclick="openBuiltinMixedNewUnit()" aria-label="新增混成單元">' +
        builtinPathShapeSvg() + (waiting ? builtinPathLockIcon() : builtinMixedPlusIcon()) +
        '</button>' +
        '</div>' +
        '<div class="bp-label ' + state + '">' + label + '</div>' +
        '</div>' +
        '</div>';
}

function renderBuiltinMixedPathPage(lang, container) {
    if (!lang) return;
    const key = lang.key;
    const data = ensureBuiltinMixedLangState(key);
    const saved = data.state;
    const pool = data.pool;
    const total = pool.total;
    if (!total) {
        container.innerHTML = '<div class="bp-page"><div class="bp-scroll"><div class="builtin-pick-message"><p>這個語言目前沒有可用的內建單字。</p></div></div></div>';
        return;
    }
    const summary = builtinMixedPoolSummary(saved, pool);
    const subEl = document.getElementById('builtin-browser-sub');
    if (subEl) {
        const currentTag = builtinPathLevelTag(pool.currentMeta) || pool.currentLabel;
        const poolTags = pool.levels.map(entry => builtinPathLevelTag(entry.meta) || entry.label);
        const nums = poolTags.map(tag => { const m = /LV(\d+)/.exec(tag); return m ? parseInt(m[1], 10) : null; });
        const contiguous = nums.length > 1 && nums.every(n => n !== null) && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
        const poolLabel = contiguous ? `LV${nums[0]}–LV${nums[nums.length - 1]}` : poolTags.join('、');
        subEl.textContent = `目前等級 ${currentTag} · 混合 ${poolLabel}`;
    }
    const percent = summary.percent;
    const pathState = builtinMixedUnitStateMap(key, saved);
    const stageDays = getBuiltinPathDays(pathState.pathKey);
    const allDone = saved.units.length > 0 && saved.units.every(entry => {
        const node = pathState.map[entry.no];
        return !!(node ? node.progress.complete : builtinMixedUnitProgress(key, entry).complete);
    });
    const exhausted = builtinMixedIsExhausted(lang, saved, pool);
    const finished = allDone && exhausted;
    const ended = pathDecisionOf(pathState.pathKey) === 'ended';
    const nodes = saved.units.map(entry => pathState.map[entry.no] || { entry: entry, progress: builtinMixedUnitProgress(key, entry), state: 'current', waiting: false, ring: null });
    let nodesHtml = '';
    nodes.forEach((node, index) => {
        nodesHtml += builtinMixedUnitNodeHtml(node, BUILTIN_PATH_OFFSETS[index % BUILTIN_PATH_OFFSETS.length]);
    });
    if (exhausted) {
        const finalWaiting = ended || builtinPathStudyLockedToday(pathState.pathKey);
        nodesHtml += pathFinalReviewNodeHtml(finalWaiting, BUILTIN_PATH_OFFSETS[nodes.length % BUILTIN_PATH_OFFSETS.length], 'openBuiltinMixedFinalReview()', !allDone);
    } else {
        nodesHtml += builtinMixedNewNodeHtml({ waiting: pathState.newWaiting, label: pathState.newLabel }, BUILTIN_PATH_OFFSETS[nodes.length % BUILTIN_PATH_OFFSETS.length]);
    }
    const poolNextMeta = pool.currentIndex < lang.levels.length - 1 ? lang.levels[pool.currentIndex + 1] : null;
    const levelRowsHtml = summary.rows.map(row => `
        <div class="builtin-mixed-level-row">
            <span class="builtin-mixed-level-name" title="${escapeHtml(row.entry.label)}">${escapeHtml(builtinPathLevelTag(row.entry.meta) || row.entry.label)}</span>
            <div class="builtin-mixed-level-bar"><i style="width:${row.percent}%"></i></div>
            <span class="builtin-mixed-level-pct">${row.seen} / ${row.total}（${row.percent}%）</span>
        </div>`).join('');
    const levelOptions = lang.levels.map(meta => `<option value="${meta.level}"${meta.level === pool.currentLevel ? ' selected' : ''}>${escapeHtml(meta.pickLabel || meta.name)}</option>`).join('');

    container.innerHTML = `
        <div class="bp-page">
            <div class="bp-scroll">
                <section class="bp-banner">
                    <div class="bp-banner-top">
                        <span class="bp-code">${escapeHtml(lang.name)}</span>
                        <span class="bp-chip">混成</span>
                    </div>
                    <h2>${escapeHtml(lang.name)}混成</h2>
                    <div class="builtin-mixed-level-picker">
                        <label for="builtin-mixed-current-level">目前等級</label>
                        <select id="builtin-mixed-current-level" onchange="changeBuiltinMixedCurrentLevel(this.value)">${levelOptions}</select>
                    </div>
                    <div class="bp-card-progress">
                        <div class="bp-sp-row"><span>已翻卡片</span><b>${summary.seenTotal} / ${total}（${percent}%）</b></div>
                        <div class="bp-bar"><i style="width:${percent}%"></i></div>
                        <div class="bp-card-meta"><span>已建立 <b>${saved.units.length}</b> 個單元</span></div>
                    </div>
                    <div class="builtin-mixed-levels" aria-label="各等級完成率">
                        ${levelRowsHtml}
                    </div>
                    ${builtinPathDaysSelectHtml(pathState.pathKey)}
                    <div class="bp-banner-actions">
                        <button type="button" class="bp-banner-btn" onclick="openBuiltinBrowserModeSettings()">學習模式</button>
                        <button type="button" class="bp-banner-btn" onclick="openBuiltinMixedEffort()">努力圖表</button>
                    </div>
                </section>
                <div class="bp-path">${nodesHtml}</div>
            </div>
            <div class="bp-backdrop" id="bp-backdrop" onclick="closeBuiltinPathSheet()"></div>
            <section class="bp-sheet" id="bp-sheet" role="dialog" aria-modal="true" aria-label="混成單元詳情">
                <div class="bp-handle"></div>
                <div id="bp-sheet-body"></div>
            </section>
            <div class="bp-toast" id="bp-toast" role="status" aria-live="polite"></div>
        </div>`;
    schedulePathScrollToCurrent();
}

function renderBuiltinMixedRetry() {
    if (!builtinBrowserState.mixed) return;
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    const body = document.getElementById('builtin-browser-body');
    if (lang && body) renderBuiltinMixedPathPage(lang, body);
}

function openBuiltinMixedNewUnit() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    const pool = data.pool;
    const total = pool.total;
    if (!total) return;
    const pathState = builtinMixedUnitStateMap(lang.key, state);
    if (pathState.newWaiting) {
        closeBuiltinPathSheet();
        const remain = pathState.addGate ? pathState.addGate.remaining : 1;
        showBuiltinPathToast(remain <= 1 ? '明天才能新增下一個單元' : `再過 ${remain} 天才能新增下一個單元`);
        return;
    }
    const nextNo = state.units.reduce((max, unit) => Math.max(max, unit.no || 0), 0) + 1;
    const summary = builtinMixedPoolSummary(state, pool);
    const remaining = Math.max(0, summary.total - summary.seenTotal);
    const available = remaining > 0 ? remaining : total;
    const defaultCount = Math.min(BUILTIN_MIXED_DEFAULT_CARDS, Math.max(1, available));
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon current">${builtinMixedPlusIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip strong">新增單元</span>
                <h3>混成單元 ${nextNo}</h3>
                <p>${escapeHtml(lang.name)}混成 · 目前等級 ${escapeHtml(pool.currentLabel)} · 先決定要收幾個不熟的字</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>本輪剩餘</span><b>${remaining}</b></div>
            <div class="bp-stat"><span>單字總數</span><b>${total}</b></div>
            <div class="bp-stat"><span>已建立單元</span><b>${state.units.length}</b></div>
        </div>
        <label for="builtin-mixed-card-count" style="display:block;font-weight:600;margin:10px 0 6px;">這次要收幾個不熟的字？</label>
        <input id="builtin-mixed-card-count" type="number" min="1" max="${available}" step="1" value="${defaultCount}" style="width:100%;box-sizing:border-box;padding:10px;font:inherit;border:1px solid var(--border);border-radius:10px;background:var(--card-bg);color:inherit;">
        <p class="bp-desc">卡片取自 ${escapeHtml(pool.labels.join('、'))}。翻到「不熟」的字才會收進這個單元，熟的字只會略過；收滿設定的不熟字數就結束。點一下卡片可翻面看詞義，也可以直接向左滑標熟、向右滑標不熟。${remaining > 0 ? '' : ' 本輪已全部看過，開始時會重新洗牌。'}</p>
        <button type="button" class="bp-cta primary" onclick="startBuiltinMixedUnit()">開始翻卡</button>
    `);
}

async function startBuiltinMixedUnit() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const store = data.store;
    const state = data.state;
    const pool = data.pool;
    const total = pool.total;
    if (!total) return;
    const input = document.getElementById('builtin-mixed-card-count');
    const targetUnfamiliar = parseInt(input && input.value, 10);
    const levelEntries = pool.levels.map(entry => ({
        entry: entry,
        label: entry.label,
        level: entry.level,
        progress: state.levelProgress[entry.level],
        cursor: state.levelProgress[entry.level].cursor,
        count: entry.count
    }));
    let remaining = levelEntries.reduce((sum, item) => sum + (item.count - item.cursor), 0);
    if (remaining <= 0) {
        levelEntries.forEach(item => {
            const fresh = builtinMixedNewOrderProgress(item.count);
            item.progress.seed = fresh.seed;
            item.progress.order = fresh.order;
            item.progress.cursor = 0;
            item.cursor = 0;
        });
        remaining = total;
        try { saveBuiltinMixedStore(store); } catch (e) { /* 空間不足時不影響這次翻卡 */ }
    }
    if (!Number.isSafeInteger(targetUnfamiliar) || targetUnfamiliar < 1) return alert('請輸入要收幾個不熟的字（1 個以上）。');
    if (targetUnfamiliar > remaining) return alert(`目前剩餘 ${remaining} 張卡，不熟的字最多收 ${remaining} 個。`);
    closeBuiltinPathSheet();
    const showLoader = typeof showHourglassLoading === 'function' && typeof hideHourglassLoading === 'function';
    const levels = [...new Set(levelEntries.map(item => item.level))];
    const totalWords = levels.reduce((sum, level) => {
        const meta = BUILTIN_VOCAB_LEVELS.find(item => item.level === level);
        return sum + ((meta && meta.wordCount) || 0);
    }, 0);
    if (showLoader) showHourglassLoading('正在準備混成卡片...', '正在讀取這個單元需要的字卡，請稍候', totalWords > 0 ? { loaded: 0, total: totalWords } : null);
    const recordsByLevel = {};
    try {
        let loadedWords = 0;
        const loaded = await Promise.all(levels.map(async level => {
            const records = await loadBuiltinMixedLevelRecords(level);
            loadedWords += (records || []).length;
            if (showLoader && totalWords > 0 && typeof setHourglassLoadingProgress === 'function') {
                setHourglassLoadingProgress(Math.min(totalWords, loadedWords), totalWords);
            }
            return records;
        }));
        levels.forEach((level, idx) => { recordsByLevel[level] = loaded[idx] || []; });
    } catch (error) {
        if (showLoader) hideHourglassLoading();
        alert('讀取混成卡片失敗：' + (error && error.message ? error.message : error));
        return;
    }
    if (showLoader) hideHourglassLoading();
    const nextNo = state.units.reduce((max, unit) => Math.max(max, unit.no || 0), 0) + 1;
    const modal = document.getElementById('builtin-mixed-modal');
    if (modal) document.body.appendChild(modal);
    openModal('builtin-mixed-modal');
    builtinMixedSession = {
        langKey: lang.key,
        langName: lang.name,
        unitNo: nextNo,
        targetUnfamiliar: targetUnfamiliar,
        levels: levelEntries,
        recordsByLevel: recordsByLevel,
        usedByLevel: {},
        cards: [],
        index: 0,
        revealed: false,
        revealedOnce: false,
        familiarCount: 0,
        unfamiliarCount: 0,
        saved: false,
        exhausted: false
    };
    if (!builtinMixedDrawNextCard(builtinMixedSession)) {
        finishBuiltinMixedSession(true);
        return;
    }
    renderBuiltinMixedCard();
}

function builtinMixedDrawNextCard(session) {
    if (!session || !Array.isArray(session.levels)) return null;
    let totalRemaining = 0;
    session.levels.forEach(item => {
        const used = session.usedByLevel[item.level] || 0;
        item.remaining = Math.max(0, item.count - (item.cursor + used));
        totalRemaining += item.remaining;
    });
    if (totalRemaining <= 0) return null;
    let target = Math.random() * totalRemaining;
    let chosen = null;
    for (const item of session.levels) {
        if (item.remaining <= 0) continue;
        if (target < item.remaining) { chosen = item; break; }
        target -= item.remaining;
    }
    if (!chosen) return null;
    const used = session.usedByLevel[chosen.level] || 0;
    const position = chosen.cursor + used;
    const index = chosen.progress.order[position];
    const records = session.recordsByLevel[chosen.level] || [];
    const record = records[index];
    if (!record) return null;
    session.usedByLevel[chosen.level] = used + 1;
    const card = { item: { level: chosen.level, label: chosen.label, index: index, record: record }, familiar: null };
    session.cards.push(card);
    session.index = session.cards.length - 1;
    session.revealed = false;
    return card;
}

function renderBuiltinMixedCard() {
    const container = document.getElementById('builtin-mixed-session');
    const session = builtinMixedSession;
    if (!container || !session) return;
    const card = session.cards[session.index];
    if (!card) { finishBuiltinMixedSession(true); return; }
    const record = card.item.record || {};
    const word = String(record['單字'] ?? '').trim();
    const reading = String(record['讀音'] ?? '').trim();
    const meaning = String(record['詞義'] ?? '').trim();
    const swipeHint = '向左滑：熟・略過　／　向右滑：不熟・收單元';
    container.innerHTML = `
        <div class="builtin-pick-count">已標不熟 ${session.unfamiliarCount} / ${session.targetUnfamiliar} 張・已翻 ${session.cards.length} 張</div>
        <div class="builtin-mixed-card${session.revealed ? ' flipped' : ''}" id="builtin-mixed-card" aria-label="第 ${session.cards.length} 張卡片，點一下翻面，左右滑動選擇熟或不熟">
            <div class="builtin-mixed-card-inner">
                <div class="builtin-mixed-face front">
                    <span class="builtin-pick-level">${escapeHtml(card.item.label || '')}</span>
                    <div class="builtin-pick-word">${escapeHtml(word)}</div>
                    <div class="builtin-pick-hint">點一下翻面看詞義<br>${swipeHint}</div>
                </div>
                <div class="builtin-mixed-face back">
                    <div class="builtin-pick-reading" style="font-weight:700;">${escapeHtml(word)}</div>
                    ${reading ? `<div class="builtin-pick-reading">${escapeHtml(reading)}</div>` : ''}
                    <div class="builtin-pick-meaning">${escapeHtml(meaning) || '（沒有提供詞義）'}</div>
                    <div class="builtin-pick-hint">點一下翻回正面<br>${swipeHint}</div>
                </div>
            </div>
            <div class="builtin-mixed-mark known">熟</div>
            <div class="builtin-mixed-mark unknown">不熟</div>
        </div>
        <div class="builtin-pick-actions">
            <button type="button" class="action-btn" id="builtin-mixed-known" onclick="classifyBuiltinMixedCard(false)">熟，略過</button>
            <button type="button" class="action-btn complete-btn" id="builtin-mixed-unknown" onclick="classifyBuiltinMixedCard(true)">不熟，收進單元</button>
        </div>`;
    bindBuiltinMixedSwipe();
}

function bindBuiltinMixedSwipe() {
    const card = document.getElementById('builtin-mixed-card');
    if (!card) return;
    let startX = 0, startY = 0, pointerId = null, horizontal = false, vertical = false, moved = false;

    const resetCard = () => {
        card.classList.remove('dragging');
        card.style.transform = '';
        card.style.opacity = '';
        const known = card.querySelector('.builtin-mixed-mark.known');
        const unknown = card.querySelector('.builtin-mixed-mark.unknown');
        if (known) known.style.opacity = '';
        if (unknown) unknown.style.opacity = '';
    };

    card.addEventListener('pointerdown', event => {
        if (!builtinMixedSession || event.button !== 0) return;
        startX = event.clientX;
        startY = event.clientY;
        pointerId = event.pointerId;
        horizontal = false;
        vertical = false;
        moved = false;
        card.classList.add('dragging');
        if (card.setPointerCapture) card.setPointerCapture(pointerId);
    });

    card.addEventListener('pointermove', event => {
        if (pointerId !== event.pointerId) return;
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        if (!moved) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            moved = true;
            if (Math.abs(dy) > Math.abs(dx)) {
                vertical = true;
                card.classList.remove('dragging');
                return;
            }
            horizontal = true;
        }
        if (!horizontal) return;
        card.style.transform = `translateX(${dx}px) rotate(${dx / 24}deg)`;
        card.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 320));
        const strength = String(Math.min(1, Math.abs(dx) / 75));
        const known = card.querySelector('.builtin-mixed-mark.known');
        const unknown = card.querySelector('.builtin-mixed-mark.unknown');
        if (known) known.style.opacity = dx < 0 ? strength : '0';
        if (unknown) unknown.style.opacity = dx > 0 ? strength : '0';
    });

    card.addEventListener('pointerup', event => {
        if (pointerId !== event.pointerId) return;
        pointerId = null;
        const dx = event.clientX - startX;
        card.classList.remove('dragging');
        if (horizontal && Math.abs(dx) >= 75) {
            if (dx < 0) classifyBuiltinMixedCard(false);
            else classifyBuiltinMixedCard(true);
            return;
        }
        resetCard();
        if (!moved) flipBuiltinMixedCard();
    });

    card.addEventListener('pointercancel', () => {
        pointerId = null;
        resetCard();
    });
}

function flipBuiltinMixedCard() {
    const session = builtinMixedSession;
    if (!session) return;
    session.revealed = !session.revealed;
    const cardEl = document.getElementById('builtin-mixed-card');
    if (cardEl) cardEl.classList.toggle('flipped', session.revealed);
}

function classifyBuiltinMixedCard(isUnfamiliar) {
    const session = builtinMixedSession;
    if (!session || session.index < 0 || session.index >= session.cards.length) return;
    const card = session.cards[session.index];
    if (card.familiar !== null) return;
    card.familiar = !isUnfamiliar;
    if (isUnfamiliar) session.unfamiliarCount++;
    else session.familiarCount++;
    session.revealed = false;
    if (session.unfamiliarCount >= session.targetUnfamiliar) {
        finishBuiltinMixedSession();
        return;
    }
    if (!builtinMixedDrawNextCard(session)) {
        finishBuiltinMixedSession(true);
        return;
    }
    renderBuiltinMixedCard();
}

function finishBuiltinMixedSession(exhausted) {
    const session = builtinMixedSession;
    const container = document.getElementById('builtin-mixed-session');
    if (!session || !container || session.saved) return;
    if (exhausted) session.exhausted = true;
    const lang = getBuiltinBrowserLang(session.langKey);
    const sessionData = ensureBuiltinMixedLangState(session.langKey);
    const total = sessionData.pool.total;
    if (!lang || !total) return;
    const vocabSnapshot = JSON.stringify(vocabBanks);
    const storeSnapshot = storeGetItem(DB_BUILTIN_MIXED_PATH);
    let result = null;
    try {
        const data = sessionData;
        const store = data.store;
        const state = data.state;
        const group = builtinMixedGroupForLang(session.langKey);
        let unitNo = session.unitNo;
        while (group.units.some(unit => (unit.name || unit.title) === `${lang.name}混成 ${unitNo}`)) unitNo++;
        const unitName = `${lang.name}混成 ${unitNo}`;
        const words = session.cards
            .filter(card => card.familiar === false && card.item)
            .map(card => ({ id: 'blv' + card.item.level + '_' + card.item.index }));
        const unitObj = {
            groupId: group.groupId,
            groupName: group.groupName,
            id: builtinMixedNewId(),
            name: unitName,
            words: words,
            readonly: true,
            vocabFont: lang.key === 'ja' ? 'jp' : 'default'
        };
        group.units.push(unitObj);
        if (typeof saveVocabBanks === 'function') saveVocabBanks();
        builtinPathMarkUnitAdded(builtinPathMetaKeyForMixed(session.langKey), unitObj.id);
        state.units.push({
            no: unitNo,
            unitId: unitObj.id,
            name: unitName,
            cards: session.cards.length,
            familiar: session.familiarCount,
            unfamiliar: words.length,
            createdAt: Date.now()
        });
        // 努力紀錄：各級翻卡、熟與不熟（累計）
        if (!state.effortByLevel || typeof state.effortByLevel !== 'object' || Array.isArray(state.effortByLevel)) state.effortByLevel = {};
        const effortCounts = new Map();
        session.cards.forEach(card => {
            const level = card.item && card.item.level;
            if (!Number.isInteger(level)) return;
            const e = effortCounts.get(level) || { cards: 0, familiar: 0, unfamiliar: 0 };
            e.cards++;
            if (card.familiar) e.familiar++;
            else if (card.familiar === false) e.unfamiliar++;
            effortCounts.set(level, e);
        });
        effortCounts.forEach((e, level) => {
            const cur = state.effortByLevel[level] || { cards: 0, familiar: 0, unfamiliar: 0 };
            state.effortByLevel[level] = {
                cards: (Number(cur.cards) || 0) + e.cards,
                familiar: (Number(cur.familiar) || 0) + e.familiar,
                unfamiliar: (Number(cur.unfamiliar) || 0) + e.unfamiliar
            };
        });
        const countsByLevel = new Map();
        session.cards.forEach(card => {
            const level = card.item && card.item.level;
            if (Number.isInteger(level)) countsByLevel.set(level, (countsByLevel.get(level) || 0) + 1);
        });
        countsByLevel.forEach((used, level) => {
            const meta = lang.levels.find(item => item.level === level);
            if (!meta) return;
            if (!state.levelProgress || typeof state.levelProgress !== 'object') state.levelProgress = {};
            if (!state.levelProgress[level] || (!Array.isArray(state.levelProgress[level].order) && !Number.isInteger(state.levelProgress[level].seed))) {
                state.levelProgress[level] = builtinMixedNewOrderProgress(meta.wordCount || 0);
            } else {
                builtinMixedEnsureLevelProgress(state, meta);
            }
            const progress = state.levelProgress[level];
            const cap = Math.max(0, meta.wordCount || 0);
            progress.cursor = Math.min(cap, progress.cursor + used);
        });
        const promoted = [];
        for (let guard = 0; guard < lang.levels.length; guard++) {
            const checkPool = builtinMixedPoolForLevel(lang, state.currentLevel);
            if (checkPool.currentIndex >= lang.levels.length - 1) break;
            const lowest = checkPool.levels[0];
            if (!lowest || lowest.count <= 0) break;
            const progress = state.levelProgress[lowest.level];
            if (!progress || progress.cursor < lowest.count) break;
            const nextMeta = lang.levels[checkPool.currentIndex + 1];
            state.currentLevel = nextMeta.level;
            promoted.push(nextMeta.pickLabel || nextMeta.name);
            builtinMixedEnsurePoolProgress(lang, state, state.currentLevel);
        }
        state.updatedAt = Date.now();
        saveBuiltinMixedStore(store);
        session.saved = true;
        session.resultUnitId = unitObj.id;
        const latest = ensureBuiltinMixedLangState(session.langKey);
        const nowExhausted = builtinMixedIsExhausted(lang, latest.state, latest.pool);
        result = { unitNo: unitNo, name: unitName, cards: session.cards.length, familiar: session.familiarCount, unfamiliar: words.length, target: session.targetUnfamiliar, exhausted: !!session.exhausted, promoted: promoted, nowExhausted: nowExhausted };
    } catch (error) {
        try { vocabBanks = JSON.parse(vocabSnapshot); } catch (e) { /* 還原失敗時維持現狀 */ }
        try {
            if (storeSnapshot === null) storeRemoveItem(DB_BUILTIN_MIXED_PATH);
            else storeSetItem(DB_BUILTIN_MIXED_PATH, storeSnapshot);
        } catch (e) { /* 空間不足 */ }
        container.innerHTML = `
            <div class="builtin-pick-message">
                <p>儲存混成單元失敗：${escapeHtml(error && error.message ? error.message : error)}</p>
                <button type="button" class="action-btn" onclick="finishBuiltinMixedSession()">再試一次</button>
                <button type="button" class="action-btn" onclick="closeBuiltinMixedSession()">關閉</button>
            </div>`;
        return;
    }

    container.innerHTML = `
        <div class="builtin-pick-message">
            <h3>混成單元 ${result.unitNo} 完成</h3>
            <p>翻了 ${result.cards} 張卡：熟 ${result.familiar} 張、不熟 ${result.unfamiliar} 張${result.exhausted ? '（已翻完本輪卡片）' : `（目標 ${result.target} 張）`}。<br>已建立「${escapeHtml(result.name)}」。${result.promoted && result.promoted.length ? `<br><b>已自動升級至「${escapeHtml(result.promoted[result.promoted.length - 1])}」！</b>` : ''}${result.nowExhausted ? '<br><b>已升到最高級、沒有單字可以出了：新增單元變成複習單元。</b>' : ''}</p>
            ${result.nowExhausted ? '' : `<button type="button" class="action-btn" onclick="closeBuiltinMixedSession(); openBuiltinMixedNewUnit();">再新增一個單元</button>`}
            ${result.nowExhausted
                ? `<button type="button" class="action-btn" onclick="closeBuiltinMixedSession(); openBuiltinMixedFinalReview();">查看複習單元</button>`
                : ''}
            <button type="button" class="action-btn" onclick="closeBuiltinMixedSession(); builtinMixedOpenStudy(${result.unitNo});">開始學習</button>
            <button type="button" class="primary-btn" onclick="closeBuiltinMixedSession()">完成</button>
        </div>`;
}

async function builtinMixedOpenStudy(no) {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    if (!data.pool.total) return;
    const entry = state.units.find(unit => unit.no === no);
    if (!entry) return;
    const pathKey = builtinPathMetaKeyForMixed(lang.key);
    const pathState = builtinMixedUnitStateMap(lang.key, state);
    const unitState = pathState.map[no];
    const progress = unitState ? unitState.progress : builtinMixedUnitProgress(lang.key, entry);
    if (progress.complete) return;
    if (unitState && unitState.state === 'locked') { showBuiltinPathToast('尚未解鎖'); return; }
    if (builtinPathStudyLockedToday(pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const unit = builtinMixedVocabUnit(lang.key, entry.unitId);
    if (!unit || !(unit.words || []).length) { alert('這個單元沒有不熟的單字。'); return; }
    closeBuiltinPathSheet();
    try { await ensureBuiltinUnitLoaded(unit.id); } catch (e) { /* 讀取失敗時仍用現有資料 */ }
    const isReviewStage = progress.stagesDone >= 1;
    const beforeStages = progress.stagesDone || 0;
    let words;
    if (!isReviewStage) {
        const dueWords = await pathLoadDueReviewWords(builtinMixedWordIdSet(lang.key, state));
        words = pathInterleaveWords(unit.words, dueWords);
    } else {
        words = await pathLoadDueReviewWords(builtinMixedWordIdSet(lang.key, state));
        if (!words.length) {
            pathCompleteStageToday(pathKey, 'u' + no);
            refreshBuiltinPathView();
            showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
            return;
        }
    }
    if (!words.length) { alert('這個單元沒有不熟的單字。'); return; }
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    builtinPathMarkStarted(pathKey, 'u' + no);
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: unit.id, customWords: words, pathUnit: true });
    watchBuiltinPathSession(function (completed) {
        if (!isReviewStage) {
            const cur = builtinMixedUnitProgress(lang.key, entry);   // 全部學會後會自動記成第 1 關
            if (cur.stagesDone > beforeStages) builtinPathMarkStudied(pathKey);
        } else if (completed && pathAnyReviewedToday(words)) {
            const cur = builtinMixedUnitProgress(lang.key, entry);
            if (cur.stagesDone < cur.stageDays) {
                builtinPathAdvanceStage(pathKey, 'u' + no);
                builtinPathMarkStudied(pathKey);
            }
        }
    });
}

function builtinMixedCompleteNoWordsToday(no) {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    const entry = state.units.find(unit => unit.no === no);
    if (!entry) return;
    const pathKey = builtinPathMetaKeyForMixed(lang.key);
    if (builtinPathStudyLockedToday(pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const progress = builtinMixedUnitProgress(lang.key, entry);
    if (progress.complete) return;
    pathCompleteStageToday(pathKey, 'u' + no);
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
}

function builtinMixedAllDone(langKey, state) {
    return !!(state && Array.isArray(state.units) && state.units.length > 0
        && state.units.every(entry => builtinMixedUnitProgress(langKey, entry).complete));
}

// 混成路徑：使用者升到最高級，且這一輪可用的單字卡都翻完（沒有單字可以出了）
function builtinMixedIsExhausted(lang, state, pool) {
    if (!lang || !state || !pool || !Array.isArray(pool.levels) || !pool.levels.length) return false;
    const lastLevel = lang.levels[lang.levels.length - 1].level;
    if (Number(state.currentLevel) !== lastLevel) return false;
    return pool.levels.every(entry => {
        const progress = state.levelProgress && state.levelProgress[entry.level];
        const cursor = progress && Number.isInteger(progress.cursor) ? progress.cursor : 0;
        return cursor >= entry.count;
    });
}

function builtinMixedEffortData(lang, state, pool) {
    const levels = lang.levels || [];
    const fallback = levels[0] ? levels[0].level : 1;
    const startLevel = levels.some(meta => meta.level === Number(state.startLevel)) ? Number(state.startLevel) : fallback;
    const currentLevel = levels.some(meta => meta.level === Number(state.currentLevel)) ? Number(state.currentLevel) : startLevel;
    const startMeta = levels.find(meta => meta.level === startLevel) || levels[0];
    const currentMeta = levels.find(meta => meta.level === currentLevel) || startMeta;
    const effort = (state.effortByLevel && typeof state.effortByLevel === 'object') ? state.effortByLevel : {};
    const rows = levels.map(meta => {
        const e = effort[meta.level] || {};
        const progress = state.levelProgress && state.levelProgress[meta.level];
        const cursor = progress && Number.isInteger(progress.cursor) ? progress.cursor : 0;
        const cards = Math.max(Number(e.cards) || 0, meta.level >= startLevel ? cursor : 0);
        return {
            meta: meta,
            level: meta.level,
            label: meta.pickLabel || meta.name,
            cards: cards,
            familiar: Number(e.familiar) || 0,
            unfamiliar: Number(e.unfamiliar) || 0
        };
    });
    const maxCards = Math.max(1, ...rows.map(row => row.cards));
    const totalCards = rows.reduce((sum, row) => sum + row.cards, 0);
    const totalFamiliar = rows.reduce((sum, row) => sum + row.familiar, 0);
    const totalUnfamiliar = rows.reduce((sum, row) => sum + row.unfamiliar, 0);
    const pathKey = builtinPathMetaKeyForMixed(lang.key);
    const metaEntry = getBuiltinPathMetaEntry(pathKey).entry;
    const dates = new Set();
    [metaEntry.started, metaEntry.completed, metaEntry.added].forEach(map => {
        Object.keys(map || {}).forEach(key => { if (map[key]) dates.add(map[key]); });
    });
    (state.units || []).forEach(unit => {
        if (unit && unit.createdAt) {
            try { dates.add(formatDate(new Date(unit.createdAt))); } catch (e) { /* 略過 */ }
        }
    });
    const climbed = levels.filter(meta => meta.level >= startLevel && meta.level <= currentLevel).length - 1;
    const remaining = pool ? builtinMixedPoolSummary(state, pool).rows.reduce((sum, row) => sum + Math.max(0, row.total - row.seen), 0) : 0;
    return {
        lang: lang,
        startLevel: startLevel,
        startMeta: startMeta,
        currentLevel: currentLevel,
        currentMeta: currentMeta,
        rows: rows,
        maxCards: maxCards,
        totalCards: totalCards,
        totalFamiliar: totalFamiliar,
        totalUnfamiliar: totalUnfamiliar,
        days: dates.size,
        units: (state.units || []).length,
        climbed: Math.max(0, climbed),
        remaining: remaining
    };
}

function builtinMixedEffortChartHtml(lang, state, pool) {
    const d = builtinMixedEffortData(lang, state, pool);
    const cols = d.rows.map(row => {
        const height = row.cards > 0 ? Math.max(4, Math.round(row.cards / d.maxCards * 100)) : 0;
        const active = row.cards > 0 || row.level >= d.startLevel;
        const isStart = row.level === d.startLevel;
        const isCurrent = row.level === d.currentLevel;
        return `<div class="bp-effort-col${active ? '' : ' dim'}${isStart ? ' start' : ''}${isCurrent ? ' now' : ''}">
            <div class="bp-effort-bar-wrap"><i style="height:${active ? height : 0}%"></i></div>
            <span class="bp-effort-val">${row.cards > 0 ? row.cards : ''}</span>
            <span class="bp-effort-lv">${escapeHtml(row.label)}</span>
            <span class="bp-effort-tag${isStart ? ' start' : (isCurrent ? ' now' : ' blank')}">${isStart ? '起點' : (isCurrent ? '現在' : '')}</span>
        </div>`;
    }).join('');
    const highestMeta = d.lang.levels[d.lang.levels.length - 1];
    return `<div class="bp-effort-box">
        <div class="bp-effort-head">
            <div style="min-width:0;">
                <div class="bp-effort-title">努力紀錄</div>
                <div class="bp-effort-sub">從 ${escapeHtml(d.startMeta.pickLabel || d.startMeta.name)} 起步，一路升到 ${escapeHtml(d.currentMeta.pickLabel || d.currentMeta.name)}</div>
            </div>
            <span class="bp-chip soft">${d.climbed > 0 ? '升了 ' + d.climbed + ' 級' : '起步中'}</span>
        </div>
        <div class="bp-effort-chart" role="img" aria-label="各等級翻卡努力長條圖">${cols}</div>
        <div class="bp-effort-legend"><span><i class="bp-effort-dot"></i>翻過的卡片數（各級累計）</span><span>${d.remaining > 0 ? '本輪剩 ' + d.remaining + ' 張' : '本輪已翻完'}</span></div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>起始等級</span><b>${escapeHtml(d.startMeta.pickLabel || d.startMeta.name)}</b></div>
            <div class="bp-stat"><span>目前等級</span><b>${escapeHtml(d.currentMeta.pickLabel || d.currentMeta.name)}</b></div>
            <div class="bp-stat"><span>最高等級</span><b>${escapeHtml(highestMeta.pickLabel || highestMeta.name)}</b></div>
            <div class="bp-stat"><span>建立單元</span><b>${d.units}</b></div>
            <div class="bp-stat"><span>累計翻卡</span><b>${d.totalCards.toLocaleString()}</b></div>
            <div class="bp-stat"><span>學習天數</span><b>${d.days}</b></div>
            <div class="bp-stat"><span>標熟悉</span><b>${d.totalFamiliar.toLocaleString()}</b></div>
            <div class="bp-stat"><span>收不熟</span><b>${d.totalUnfamiliar.toLocaleString()}</b></div>
            <div class="bp-stat"><span>走過等級</span><b>${d.rows.filter(r => r.level >= d.startLevel && r.level <= d.currentLevel).length} 級</b></div>
        </div>
    </div>`;
}

function openBuiltinMixedEffort() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    if (!data.state) return;
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon current">${builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip strong">努力紀錄</span>
                <h3>${escapeHtml(lang.name)}混成</h3>
                <p>從一開始選的等級到現在的努力圖表</p>
            </div>
        </div>
        ${builtinMixedEffortChartHtml(lang, data.state, data.pool)}
        <button type="button" class="bp-cta ghost" onclick="closeBuiltinPathSheet()">關閉</button>
    `);
}

function builtinMixedEndPath() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    pathSetDecision(builtinPathMetaKeyForMixed(lang.key), 'ended');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('已結束這條路徑');
}

function builtinMixedContinuePath() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    pathSetDecision(builtinPathMetaKeyForMixed(lang.key), 'continue');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('繼續這條路徑');
}

function openBuiltinMixedFinalReview() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    const pool = data.pool;
    if (!builtinMixedIsExhausted(lang, state, pool)) return;
    const pathKey = builtinPathMetaKeyForMixed(lang.key);
    const allDone = builtinMixedAllDone(lang.key, state);
    const ended = pathDecisionOf(pathKey) === 'ended';
    const studyLocked = builtinPathStudyLockedToday(pathKey);
    const dueCount = pathDueReviewIds(builtinMixedWordIdSet(lang.key, state)).length;
    const effortHtml = builtinMixedEffortChartHtml(lang, state, pool);
    if (!allDone) {
        showBuiltinPathSheet(`
            <div class="bp-sheet-head">
                <div class="bp-sheet-icon locked">${builtinPathLockIcon()}</div>
                <div class="bp-sheet-info">
                    <span class="bp-chip muted">尚未解鎖</span>
                    <h3>複習單元</h3>
                    <p>${escapeHtml(lang.name)}混成 · 升到最高級、本輪單字卡也翻完了</p>
                </div>
            </div>
            <p class="bp-desc">先完成目前的混成單元，全部完成後就會轉成複習單元，每天複習這條路徑到期的單字。</p>
            ${effortHtml}
            <button type="button" class="bp-cta ghost" onclick="closeBuiltinPathSheet()">關閉</button>
        `);
        return;
    }
    const totalWords = builtinMixedWordIdSet(lang.key, state).size;
    let cta = '';
    if (ended) {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinMixedContinuePath()">繼續路徑</button>';
    } else if (studyLocked) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已學習，明天再來</button>';
    } else if (dueCount > 0) {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinMixedStartFinalReview()">開始複習（${dueCount} 字）</button>`;
    } else {
        cta = '<button type="button" class="bp-cta primary" onclick="builtinMixedFinalReviewNoWords()">今天沒單字</button>';
    }
    const endBtn = ended ? '' : '<button type="button" class="bp-cta ghost" onclick="builtinMixedEndPath()">結束路徑</button>';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${ended ? 'locked' : 'current'}">${ended ? builtinPathLockIcon() : builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${ended ? 'muted' : 'strong'}">${ended ? '已結束' : '複習單元'}</span>
                <h3>複習單元</h3>
                <p>${escapeHtml(lang.name)}混成 · ${ended ? '路徑已結束，可按繼續路徑再複習' : '依 FSRS 每日複習到期的單字'}</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>今日到期</span><b>${dueCount}</b></div>
            <div class="bp-stat"><span>已學單字</span><b>${totalWords}</b></div>
            <div class="bp-stat"><span>複習天數</span><b>不限</b></div>
        </div>
        ${effortHtml}
        <p class="bp-desc">複習單元沒有環，也沒有完成的一天：每天打開複習這條路徑當天到期的單字；今天沒有到期的單字時按「今天沒單字」即可。也可以選擇結束這條路徑，之後還能在這裡按「繼續路徑」。</p>
        ${cta}
        ${endBtn}
    `);
}

function builtinMixedFinalReviewNoWords() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (lang) builtinPathMarkStudied(builtinPathMetaKeyForMixed(lang.key));
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的複習');
}

async function builtinMixedStartFinalReview() {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    if (!builtinMixedAllDone(lang.key, state)) return;
    const pathKey = builtinPathMetaKeyForMixed(lang.key);
    if (builtinPathStudyLockedToday(pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    closeBuiltinPathSheet();
    const words = await pathLoadDueReviewWords(builtinMixedWordIdSet(lang.key, state));
    if (!words.length) { builtinMixedFinalReviewNoWords(); return; }
    const firstEntry = (state.units || [])[0];
    const bankUnitId = firstEntry ? firstEntry.unitId : null;
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: bankUnitId, customWords: words, pathUnit: true });
    watchBuiltinPathSession(function (completed) {
        if (completed) builtinPathMarkStudied(pathKey);
    });
}

function closeBuiltinMixedSession() {
    closeModal('builtin-mixed-modal');
    builtinMixedSession = null;
    const container = document.getElementById('builtin-mixed-session');
    if (container) container.innerHTML = '';
    if (builtinBrowserState.layer === 3 && builtinBrowserState.mixed) {
        const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
        const body = document.getElementById('builtin-browser-body');
        if (lang && body) renderBuiltinMixedPathPage(lang, body);
    }
}

function openBuiltinMixedUnit(no) {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    if (!data.pool.total) return;
    const entry = state.units.find(unit => unit.no === no);
    if (!entry) return;
    const pathState = builtinMixedUnitStateMap(lang.key, state);
    const node = pathState.map[no] || { progress: builtinMixedUnitProgress(lang.key, entry), state: 'locked', waiting: false };
    const progress = node.progress;
    const n = progress.stageDays;
    const stageNo = progress.stagesDone + 1;
    const isReviewDay = !progress.complete && progress.stagesDone >= 1 && progress.stagesDone < n;
    const stateClass = node.state;
    const status = progress.complete ? (progress.gold ? '已精熟' : '已完成')
        : stateClass === 'locked' ? '尚未解鎖'
        : node.waiting ? '明天再來'
        : (n > 1 ? `第 ${stageNo}/${n} 關` : '進行中');
    const pct = progress.total ? Math.round(progress.learned / progress.total * 100) : 100;
    const stars = progress.total && progress.learned > 0
        ? (progress.mastered === progress.total ? 3 : (progress.learned === progress.total ? 2 : 1))
        : 0;
    let cta = '';
    if (stateClass === 'locked') {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>尚未解鎖</button>';
    } else if (progress.complete) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>已完成</button>';
    } else if (node.waiting) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已完成，明天再來</button>';
    } else if (isReviewDay) {
        const dueCount = pathDueReviewIds(builtinMixedWordIdSet(lang.key, state)).length;
        cta = dueCount > 0
            ? `<button type="button" class="bp-cta primary" onclick="builtinMixedStartStudy(${entry.no})">開始複習（${dueCount} 字）</button>`
            : `<button type="button" class="bp-cta primary" onclick="builtinMixedCompleteNoWordsToday(${entry.no})">今天沒單字</button>`;
    } else {
        cta = `<button type="button" class="bp-cta primary" onclick="builtinMixedStartStudy(${entry.no})">${progress.learned > 0 ? '繼續學習' : '開始學習'}</button>`;
    }
    const viewBtn = progress.total && stateClass !== 'locked'
        ? `<button type="button" class="bp-cta ghost" onclick="builtinMixedViewUnit(${entry.no})">查看單字</button>`
        : '';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${stateClass}">${stateClass === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${stateClass === 'locked' ? 'muted' : (progress.complete ? 'soft' : 'strong')}">${status}</span>
                <h3>混成 ${entry.no}</h3>
                <p>${escapeHtml(lang.name)}混成 · ${progress.total} 個單字${n > 1 ? ` · 第 ${Math.min(stageNo, n)}/${n} 關` : ''}</p>
            </div>
        </div>
        <div class="bp-sheet-progress">
            <div class="bp-sp-row"><span>已熟悉單字</span><b>${progress.learned} / ${progress.total}</b></div>
            <div class="bp-sp-bar${stateClass === 'locked' ? ' muted' : ''}"><i style="width:${pct}%"></i></div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>待複習</span><b>${stateClass === 'locked' ? '—' : progress.due}</b></div>
            <div class="bp-stat"><span>精熟星等</span><b>${builtinPathStarRow(stars)}</b></div>
            <div class="bp-stat"><span>翻卡張數</span><b>${entry.cards || 0}</b></div>
        </div>
        ${progress.total ? cta : '<p class="bp-desc">這個單元沒有不熟的字。</p>'}
        ${viewBtn}
    `);
}

function builtinMixedStartStudy(no) {
    closeBuiltinPathSheet();
    builtinMixedOpenStudy(no);
}

function builtinMixedViewUnit(no) {
    const lang = getBuiltinBrowserLang(builtinBrowserState.langKey);
    if (!lang) return;
    const data = ensureBuiltinMixedLangState(lang.key);
    const state = data.state;
    if (!data.pool.total) return;
    const entry = state.units.find(unit => unit.no === no);
    if (!entry) return;
    closeBuiltinPathSheet();
    openVocabBankDetail(entry.unitId).catch(error => alert('讀取單字失敗：' + (error && error.message ? error.message : error)));
}



// ------------------------------------------
// 自訂單字庫路徑（與混成路徑相同的形式；新增單元用原本的輸入或拍照抓單字）
// ------------------------------------------
function customPathCurrentGroup() {
    if (!builtinBrowserState.customGroupId) return null;
    return (vocabBanks || []).find(g => g.groupId === builtinBrowserState.customGroupId) || null;
}

// 自訂路徑的一般單元：舊版自動產生的「複習單元」保留在資料與複習字集裡，但不列進路徑節點
function customPathUnits(group) {
    if (!group || !Array.isArray(group.units)) return [];
    return group.units.filter(unit => !(unit && unit.reviewUnit));
}

function customUnitProgress(unit) {
    const words = (unit && unit.words) || [];
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    const today = (typeof todayString === 'function') ? todayString() : '';
    let learned = 0, mastered = 0, due = 0;
    words.forEach(word => {
        const card = word && cards[word.id];
        if (!card || !(card.reps > 0)) return;
        learned++;
        if ((card.s || 0) >= 30) mastered++;
        if (today && card.dueDate && card.dueDate <= today) due++;
    });
    const total = words.length;
    const learnedAll = total > 0 && learned === total;
    return { total: total, learned: learned, mastered: mastered, due: due, learnedAll: learnedAll };
}

function customPathWordIdSet(group) {
    const set = new Set();
    ((group && group.units) || []).forEach(unit => (unit.words || []).forEach(w => { if (w && w.id) set.add(w.id); }));
    return set;
}

// 移除上一版自動延長的複習單元（改用單元多關＋最後一個複習單元）
function customPathCleanupLegacyReviewUnits(group) {
    // 舊版複習單元仍保留在單字庫；路徑 UI 可以忽略它們，但不得在讀取時刪除使用者資料。
    return false;
}

function customPathStateMap(group) {
    customPathCleanupLegacyReviewUnits(group);
    const pathKey = builtinPathMetaKeyForCustom(group.groupId);
    const today = (typeof todayString === 'function') ? todayString() : '';
    const stageDays = getBuiltinPathDays(pathKey);
    const lockedToday = !!(today && builtinPathLastStudyOn(pathKey) === today);
    const map = {};
    let activeAssigned = false;
    customPathUnits(group).forEach((unit, index) => {
        const stats = customUnitProgress(unit);
        const stagesDone = builtinPathStageOf(pathKey, unit.id, stats.learnedAll);
        const complete = stats.total > 0 && stagesDone >= stageDays;
        const gold = complete && stats.mastered === stats.total;
        let stateClass = 'locked';
        let waiting = false;
        let ring = null;
        if (complete) {
            stateClass = gold ? 'mastered' : 'done';
        } else if (!activeAssigned) {
            activeAssigned = true;
            stateClass = 'current';
            waiting = lockedToday;
            ring = { days: stageDays, day: stagesDone };
        }
        map[unit.id] = {
            unit: unit,
            index: index,
            progress: Object.assign({}, stats, { stagesDone: stagesDone, stageDays: stageDays, complete: complete, gold: gold }),
            state: stateClass,
            waiting: waiting,
            ring: ring
        };
    });
    const extraDates = customPathUnits(group).filter(unit => unit && !unit.reviewUnit).map(unit => {
        if (!unit || !unit.createdAt) return '';
        try { return formatDate(new Date(unit.createdAt)); } catch (e) { return ''; }
    }).filter(Boolean);
    const addGate = builtinPathAddGate(pathKey, extraDates);
    return { pathKey: pathKey, stageDays: stageDays, map: map, newWaiting: !addGate.allowed, addGate: addGate, newLabel: builtinPathAddGateLabel(addGate) };
}

function customPathUnitNodeHtml(node, off) {
    const state = node.state;
    const isCurrent = state === 'current';
    const waiting = !!node.waiting;
    const label = '第 ' + (node.index + 1) + ' 單元';
    const stageDays = (node.ring && node.ring.days) || (node.progress && node.progress.stageDays) || 1;
    const stageDone = (node.progress && node.progress.stagesDone) || 0;
    const stageNo = stageDone + 1;
    const waitText = stageDone === 0 ? '明天解鎖' : '明天繼續';
    const stateText = state === 'mastered' ? '已精熟' : state === 'done' ? '已完成' : isCurrent ? (waiting ? waitText : '進行中') : '尚未解鎖';
    const icon = state === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon();
    let bubble = '';
    if (isCurrent) {
        if (waiting) bubble = '<div class="bp-bubble waiting">' + waitText + '</div>';
        else if (stageDays > 1) bubble = '<div class="bp-bubble">' + (stageDone === 0 ? ('開始第 ' + (node.index + 1) + ' 單元') : ('第 ' + stageNo + '/' + stageDays + ' 關')) + '</div>';
        else bubble = '<div class="bp-bubble">開始第 ' + (node.index + 1) + ' 單元</div>';
    }
    return '<div class="bp-row' + (isCurrent ? ' current-row' : '') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        bubble +
        '<button type="button" class="bp-node ' + state + '" onclick="openCustomPathUnit(' + node.index + ')" aria-label="' + label + '，' + stateText + '">' +
        builtinPathShapeSvg() + icon +
        '</button>' +
        (node.ring ? builtinPathRingSvg(node.ring, off) : '') +
        '</div>' +
        '<div class="bp-label ' + state + '">' + label + '</div>' +
        '</div>' +
        '</div>';
}

function customPathNewNodeHtml(waiting, waitLabel, off) {
    const state = waiting ? 'locked' : 'current';
    const label = waiting ? (waitLabel || '明天解鎖') : '新增單元';
    return '<div class="bp-row' + (waiting ? '' : ' current-row') + '">' +
        '<div class="bp-unit" style="--bp-ox:' + off + 'px">' +
        '<div class="bp-shell">' +
        (waiting ? '' : '<div class="bp-bubble">輸入或拍照抓單字</div>') +
        '<button type="button" class="bp-node ' + state + '" onclick="openCustomPathNewNodeSheet()" aria-label="新增單元">' +
        builtinPathShapeSvg() + (waiting ? builtinPathLockIcon() : builtinMixedPlusIcon()) +
        '</button>' +
        '</div>' +
        '<div class="bp-label ' + state + '">' + escapeHtml(label) + '</div>' +
        '</div>' +
        '</div>';
}

function renderCustomPathPage(group, container) {
    if (!group || !container) return;
    const stateMap = customPathStateMap(group);
    const units = customPathUnits(group);
    const uniqueWords = new Map();
    (group.units || []).forEach(unit => (unit.words || []).forEach(word => {
        if (word && word.id && !uniqueWords.has(word.id)) uniqueWords.set(word.id, word);
    }));
    const totalWords = uniqueWords.size;
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    let learnedWords = 0;
    uniqueWords.forEach((word, id) => {
        const card = cards[id];
        if (card && card.reps > 0) learnedWords++;
    });
    const completedUnits = units.reduce((sum, unit) => {
        const info = stateMap.map[unit.id];
        return sum + (info && info.progress.complete ? 1 : 0);
    }, 0);
    const percent = totalWords ? Math.round(learnedWords / totalWords * 100) : 0;
    const allDone = units.length > 0 && units.every(unit => {
        const info = stateMap.map[unit.id];
        return !!(info && info.progress.complete);
    });
    const stageDays = getBuiltinPathDays(stateMap.pathKey);
    const ended = pathDecisionOf(stateMap.pathKey) === 'ended';

    const titleEl = document.getElementById('builtin-browser-title');
    if (titleEl) titleEl.textContent = group.groupName || '自訂單字庫';
    const subEl = document.getElementById('builtin-browser-sub');
    if (subEl) subEl.textContent = `${units.length} 個單元 · ${totalWords.toLocaleString()} 個字`;

    let nodesHtml = '';
    units.forEach((unit, index) => {
        const node = stateMap.map[unit.id];
        if (node) nodesHtml += customPathUnitNodeHtml(node, BUILTIN_PATH_OFFSETS[index % BUILTIN_PATH_OFFSETS.length]);
    });
    // 複習單元併在最後一個關卡：未結業時是「新增單元」關卡，結業後同一個位置變成「複習單元」關卡
    if (ended) {
        const finalWaiting = builtinPathStudyLockedToday(stateMap.pathKey);
        nodesHtml += pathFinalReviewNodeHtml(finalWaiting, BUILTIN_PATH_OFFSETS[units.length % BUILTIN_PATH_OFFSETS.length], 'openCustomPathFinalReview()');
    } else {
        nodesHtml += customPathNewNodeHtml(stateMap.newWaiting, stateMap.newLabel, BUILTIN_PATH_OFFSETS[units.length % BUILTIN_PATH_OFFSETS.length]);
    }

    container.innerHTML = `
        <div class="bp-page">
            <div class="bp-scroll">
                <section class="bp-banner">
                    <div class="bp-banner-top">
                        <span class="bp-code">自訂單字庫</span>
                        <span class="bp-chip">${units.length} 個單元</span>
                    </div>
                    <h2>${escapeHtml(group.groupName || '自訂單字庫')}</h2>
                    <div class="bp-card-progress">
                        <div class="bp-sp-row"><span>已掌握</span><b>${learnedWords.toLocaleString()} / ${totalWords.toLocaleString()} 個字（${percent}%）</b></div>
                        <div class="bp-bar"><i style="width:${percent}%"></i></div>
                        <div class="bp-card-meta"><span>已完成 <b>${completedUnits}</b> / ${units.length} 個單元</span></div>
                    </div>
                    ${builtinPathDaysSelectHtml(stateMap.pathKey)}
                    <div class="bp-banner-actions">
                        <button type="button" class="bp-banner-btn" onclick="openBuiltinBrowserModeSettings()">學習模式</button>
                    </div>
                </section>
                <div class="bp-path">${nodesHtml}</div>
            </div>
            <div class="bp-backdrop" id="bp-backdrop" onclick="closeBuiltinPathSheet()"></div>
            <section class="bp-sheet" id="bp-sheet" role="dialog" aria-modal="true" aria-label="單元詳情">
                <div class="bp-handle"></div>
                <div id="bp-sheet-body"></div>
            </section>
            <div class="bp-toast" id="bp-toast" role="status" aria-live="polite"></div>
        </div>`;
    schedulePathScrollToCurrent();
}

function openCustomPathSettings() {
    const group = customPathCurrentGroup();
    if (!group) return;
    closeBuiltinPathSheet();
    if (typeof openVocabUnitsModal === 'function') openVocabUnitsModal(group.groupId);
}

function openCustomPathUnit(index) {
    const group = customPathCurrentGroup();
    if (!group) return;
    const stateMap = customPathStateMap(group);
    const unit = customPathUnits(group)[index];
    if (!unit) return;
    currentSelectedGroupId = group.groupId;
    const node = stateMap.map[unit.id];
    const stats = customUnitProgress(unit);
    const progress = node ? node.progress : Object.assign({}, stats, { stagesDone: 0, stageDays: stateMap.stageDays, complete: false, gold: false });
    const stateClass = node ? node.state : 'locked';
    const waiting = !!(node && node.waiting);
    const n = progress.stageDays;
    const stageNo = progress.stagesDone + 1;
    const isReviewDay = !progress.complete && progress.stagesDone >= 1 && progress.stagesDone < n;
    const status = progress.complete ? (progress.gold ? '已精熟' : '已完成')
        : stateClass === 'locked' ? '尚未解鎖'
        : progress.total === 0 ? '尚未輸入單字'
        : waiting ? '明天再來'
        : (n > 1 ? `第 ${stageNo}/${n} 關` : '進行中');
    const pct = progress.total ? Math.round(progress.learned / progress.total * 100) : 0;
    const stars = progress.total && progress.learned > 0
        ? (progress.mastered === progress.total ? 3 : (progress.learned === progress.total ? 2 : 1))
        : 0;
    let cta = '';
    if (stateClass === 'locked') {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>尚未解鎖</button>';
    } else if (progress.total === 0) {
        cta = `<button type="button" class="bp-cta primary" onclick="customPathEditUnit(${index})">輸入單字</button>`;
    } else if (progress.complete) {
        cta = `<button type="button" class="bp-cta primary" onclick="customPathPracticeUnit(${index})">再練一次</button>`;
    } else if (waiting) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已完成，明天再來</button>';
    } else if (isReviewDay) {
        const dueCount = pathDueReviewIds(customPathWordIdSet(group)).length;
        cta = dueCount > 0
            ? `<button type="button" class="bp-cta primary" onclick="startCustomPathUnit(${index})">開始複習（${dueCount} 字）</button>`
            : `<button type="button" class="bp-cta primary" onclick="customPathCompleteNoWordsToday(${index})">今天沒單字</button>`;
    } else {
        const startLabel = progress.learned > 0 ? '繼續學習' : '開始學習';
        cta = `<button type="button" class="bp-cta primary" onclick="startCustomPathUnit(${index})">${startLabel}</button>`;
    }
    const editBtn = stateClass !== 'locked' && progress.total > 0
        ? `<button type="button" class="bp-cta ghost" onclick="customPathEditUnit(${index})">檢視／編輯單字</button>`
        : '';
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon ${stateClass}">${stateClass === 'locked' ? builtinPathLockIcon() : builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip ${stateClass === 'locked' ? 'muted' : (progress.complete ? 'soft' : 'strong')}">${status}</span>
                <h3>${escapeHtml(unit.name || ('第 ' + (index + 1) + ' 單元'))}</h3>
                <p>${escapeHtml(group.groupName || '')} · ${progress.total} 個單字${n > 1 ? ` · 第 ${Math.min(stageNo, n)}/${n} 關` : ''}</p>
            </div>
        </div>
        <div class="bp-sheet-progress">
            <div class="bp-sp-row"><span>已熟悉單字</span><b>${progress.learned} / ${progress.total}</b></div>
            <div class="bp-sp-bar${stateClass === 'locked' ? ' muted' : ''}"><i style="width:${pct}%"></i></div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>待複習</span><b>${stateClass === 'locked' ? '—' : progress.due}</b></div>
            <div class="bp-stat"><span>精熟星等</span><b>${builtinPathStarRow(stars)}</b></div>
            <div class="bp-stat"><span>單元字數</span><b>${progress.total}</b></div>
        </div>
        ${cta}
        ${editBtn}
    `);
}

function customPathNextUnitName(group) {
    const units = customPathUnits(group);
    let maxN = units.length;
    units.forEach(unit => {
        if (unit && unit.reviewUnit) return;
        const m = String(unit.name || unit.title || '').match(/^(.*?)(\d+)\s*$/);
        if (m) maxN = Math.max(maxN, parseInt(m[2], 10));
    });
    const base = group.groupName || '單字庫';
    let n = maxN + 1;
    let name = `${base} ${n}`;
    while (units.some(u => (u.name || u.title) === name) || (typeof findUnitByName === 'function' && findUnitByName(name))) {
        n++;
        name = `${base} ${n}`;
    }
    return name;
}

function openCustomPathNewUnit() {
    const group = customPathCurrentGroup();
    if (!group) return;
    const gate = customPathStateMap(group).addGate;
    if (gate && !gate.allowed) {
        closeBuiltinPathSheet();
        showBuiltinPathToast(gate.remaining <= 1 ? '明天才能新增下一個單元' : `再過 ${gate.remaining} 天才能新增下一個單元`);
        return;
    }
    closeBuiltinPathSheet();
    const name = customPathNextUnitName(group);
    const visibleUnits = customPathUnits(group);
    const font = (((visibleUnits[0] || (group.units && group.units[0])) || {}).vocabFont || group.vocabFont || 'default');
    const unitId = (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString()));
    if (typeof currentWorkingTask !== 'undefined') {
        currentWorkingTask = {
            id: null, isPractice: true, type: 'practice',
            title: name, vocabBankId: unitId, vocabFont: font, customWords: [],
            __customPathGroupId: group.groupId, __customPathUnitName: name
        };
    }
    const titleEl = document.getElementById('vocab-input-title');
    if (titleEl) titleEl.textContent = `新增單元：${name}`;
    if (typeof setRowsWordFont === 'function') setRowsWordFont('vocab-input-rows-container', font);
    if (typeof fillVocabRows === 'function') fillVocabRows('vocab-input-rows-container', []);
    const modal = document.getElementById('vocab-input-modal');
    if (modal) {
        document.body.appendChild(modal);
        modal.querySelectorAll('#vocab-input-rows-container input, #vocab-input-rows-container textarea, #vocab-input-rows-container .vocab-act')
            .forEach(el => { el.disabled = false; });
    }
    openModal('vocab-input-modal');
    if (typeof applyVocabLayout === 'function') applyVocabLayout();
}

// 自訂路徑的「新增單元」關卡：可以新增單元，或在可以新增單元的日子選擇「結業」（同一個關卡變成複習單元）
function openCustomPathNewNodeSheet() {
    const group = customPathCurrentGroup();
    if (!group) return;
    const stateMap = customPathStateMap(group);
    if (pathDecisionOf(stateMap.pathKey) === 'ended') { openCustomPathFinalReview(); return; }
    const waiting = !!stateMap.newWaiting;
    const units = customPathUnits(group);
    if (waiting) {
        showBuiltinPathSheet(`
            <div class="bp-sheet-head">
                <div class="bp-sheet-icon locked">${builtinPathLockIcon()}</div>
                <div class="bp-sheet-info">
                    <span class="bp-chip muted">尚未解鎖</span>
                    <h3>新增單元</h3>
                    <p>${escapeHtml(group.groupName || '自訂單字庫')} · ${escapeHtml(stateMap.newLabel || '明天解鎖')}</p>
                </div>
            </div>
            <button type="button" class="bp-cta muted" onclick="closeBuiltinPathSheet()">關閉</button>
            <button type="button" class="bp-cta ghost" onclick="customPathEndPath()">結業</button>
        `);
        return;
    }
    const nextName = customPathNextUnitName(group);
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon current">${builtinMixedPlusIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip strong">新增單元</span>
                <h3>新增單元</h3>
                <p>${escapeHtml(group.groupName || '自訂單字庫')} · ${units.length} 個單元</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>下一個單元</span><b style="font-size:.78rem;">${escapeHtml(nextName)}</b></div>
            <div class="bp-stat"><span>目前單元</span><b>${units.length}</b></div>
            <div class="bp-stat"><span>路徑字數</span><b>${customPathWordIdSet(group).size.toLocaleString()}</b></div>
        </div>
        <button type="button" class="bp-cta primary" onclick="openCustomPathNewUnit()">新增單元</button>
        <button type="button" class="bp-cta ghost" onclick="customPathEndPath()">結業</button>
    `);
}

function customPathEditUnit(index) {
    const group = customPathCurrentGroup();
    if (!group) return;
    const unit = customPathUnits(group)[index];
    if (!unit) return;
    currentSelectedGroupId = group.groupId;
    closeBuiltinPathSheet();
    if (typeof openVocabBankDetail === 'function') {
        openVocabBankDetail(unit.id).catch(error => alert('讀取單字失敗：' + (error && error.message ? error.message : error)));
    }
}

function customPathCompleteNoWordsToday(index) {
    const group = customPathCurrentGroup();
    if (!group) return;
    const stateMap = customPathStateMap(group);
    const unit = customPathUnits(group)[index];
    if (!unit) return;
    if (builtinPathStudyLockedToday(stateMap.pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const node = stateMap.map[unit.id];
    if (!node || node.progress.complete) return;
    pathCompleteStageToday(stateMap.pathKey, unit.id);
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
}

function customPathAllDone(group) {
    const units = customPathUnits(group);
    return units.length > 0 && units.every(unit => {
        const stats = customUnitProgress(unit);
        const pathKey = builtinPathMetaKeyForCustom(group.groupId);
        const stagesDone = builtinPathStageOf(pathKey, unit.id, stats.learnedAll);
        return stats.total > 0 && stagesDone >= getBuiltinPathDays(pathKey);
    });
}

function openCustomPathFinalReview() {
    const group = customPathCurrentGroup();
    if (!group) return;
    const pathKey = builtinPathMetaKeyForCustom(group.groupId);
    const studyLocked = builtinPathStudyLockedToday(pathKey);
    const dueCount = pathDueReviewIds(customPathWordIdSet(group)).length;
    let cta = '';
    if (studyLocked) {
        cta = '<button type="button" class="bp-cta primary disabled" disabled>今天已學習，明天再來</button>';
    } else if (dueCount > 0) {
        cta = `<button type="button" class="bp-cta primary" onclick="customPathStartFinalReview()">開始複習（${dueCount} 字）</button>`;
    } else {
        cta = '<button type="button" class="bp-cta primary" onclick="customPathFinalReviewNoWords()">今天沒單字</button>';
    }
    const totalWords = customPathWordIdSet(group).size;
    showBuiltinPathSheet(`
        <div class="bp-sheet-head">
            <div class="bp-sheet-icon current">${builtinPathStarIcon()}</div>
            <div class="bp-sheet-info">
                <span class="bp-chip strong">複習單元</span>
                <h3>複習單元</h3>
                <p>${escapeHtml(group.groupName || '自訂單字庫')} · 依 FSRS 每日複習到期的單字</p>
            </div>
        </div>
        <div class="bp-stat-grid">
            <div class="bp-stat"><span>今日到期</span><b>${dueCount}</b></div>
            <div class="bp-stat"><span>已學單字</span><b>${totalWords}</b></div>
            <div class="bp-stat"><span>複習天數</span><b>不限</b></div>
        </div>
        ${cta}
        <button type="button" class="bp-cta ghost" onclick="customPathContinuePath()">變回新增單元</button>
    `);
}

function customPathEndPath() {
    const group = customPathCurrentGroup();
    if (!group) return;
    pathSetDecision(builtinPathMetaKeyForCustom(group.groupId), 'ended');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('已結業，新增單元變成複習單元');
}

function customPathContinuePath() {
    const group = customPathCurrentGroup();
    if (!group) return;
    pathSetDecision(builtinPathMetaKeyForCustom(group.groupId), 'continue');
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('已變回新增單元');
}

function customPathFinalReviewNoWords() {
    const group = customPathCurrentGroup();
    if (group) builtinPathMarkStudied(builtinPathMetaKeyForCustom(group.groupId));
    closeBuiltinPathSheet();
    refreshBuiltinPathView();
    showBuiltinPathToast('今天沒有到期的單字，已記下今天的複習');
}

async function customPathStartFinalReview() {
    const group = customPathCurrentGroup();
    if (!group) return;
    const pathKey = builtinPathMetaKeyForCustom(group.groupId);
    if (builtinPathStudyLockedToday(pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    closeBuiltinPathSheet();
    currentSelectedGroupId = group.groupId;
    const words = await pathLoadDueReviewWords(customPathWordIdSet(group));
    if (!words.length) { customPathFinalReviewNoWords(); return; }
    const firstUnit = customPathUnits(group)[0] || (group.units || [])[0];
    const bankUnitId = firstUnit ? firstUnit.id : null;
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: bankUnitId, customWords: words, pathUnit: true });
    watchBuiltinPathSession(function (completed) {
        if (completed) builtinPathMarkStudied(pathKey);
    });
}

// 已完成的單元可以「再練一次」：複習這個單元的單字，不改動路徑關卡進度
function customPathPracticeUnit(index) {
    const group = customPathCurrentGroup();
    if (!group) return;
    const unit = customPathUnits(group)[index];
    if (!unit) return;
    const words = (unit.words || []).slice();
    if (!words.length) { alert('這個單元還沒有單字喔！'); return; }
    closeBuiltinPathSheet();
    currentSelectedGroupId = group.groupId;
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: unit.id, customWords: words, pathUnit: true });
    watchBuiltinPathSession(function () { /* 再練一次不推進關卡 */ });
}

async function startCustomPathUnit(index) {
    const group = customPathCurrentGroup();
    if (!group) return;
    const stateMap = customPathStateMap(group);
    const unit = customPathUnits(group)[index];
    if (!unit) return;
    const node = stateMap.map[unit.id];
    if (!node) return;
    const pathKey = stateMap.pathKey;
    const prog = node.progress;
    const beforeStages = prog.stagesDone || 0;
    if (prog.complete) { closeBuiltinPathSheet(); return; }
    if (node.state === 'locked') { closeBuiltinPathSheet(); showBuiltinPathToast('尚未解鎖'); return; }
    if (node.waiting || builtinPathStudyLockedToday(pathKey)) {
        closeBuiltinPathSheet();
        showBuiltinPathToast('今天已經學習過了，明天再來');
        return;
    }
    const isReviewStage = prog.stagesDone >= 1;
    closeBuiltinPathSheet();
    currentSelectedGroupId = group.groupId;
    let words;
    if (!isReviewStage) {
        const dueWords = await pathLoadDueReviewWords(customPathWordIdSet(group));
        words = pathInterleaveWords(unit.words || [], dueWords);
    } else {
        words = await pathLoadDueReviewWords(customPathWordIdSet(group));
        if (!words.length) {
            pathCompleteStageToday(pathKey, unit.id);
            refreshBuiltinPathView();
            showBuiltinPathToast('今天沒有到期的單字，已記下今天的關卡');
            return;
        }
    }
    if (!words.length) { alert('這個單元還沒有單字喔！請先輸入單字。'); return; }
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    builtinPathMarkStarted(pathKey, unit.id);
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: unit.id, customWords: words, pathUnit: true });
    watchBuiltinPathSession(function (completed) {
        if (!isReviewStage) {
            const cur = customPathStateMap(group).map[unit.id];
            if (cur && cur.progress && cur.progress.stagesDone > beforeStages) builtinPathMarkStudied(pathKey);
        } else if (completed && pathAnyReviewedToday(words)) {
            const cur = customPathStateMap(group).map[unit.id];
            if (cur && cur.progress && cur.progress.stagesDone < cur.progress.stageDays) {
                builtinPathAdvanceStage(pathKey, unit.id);
                builtinPathMarkStudied(pathKey);
            }
        }
    });
}

// ==========================================
// v1.4.2 → v1.5.0 遷移：把舊的自訂單字庫進度換算成路徑
//   舊版每個單字庫（群組）就是一條路徑；日曆上已完成/進行中的單元
//   決定路徑各單元的狀態，FSRS 進度保留不變。可重複執行，已存在的路徑不覆蓋。
// ==========================================
function migrateLegacyVocabBanksToPaths() {
    try {
        if (typeof tasks === 'undefined' || typeof vocabBanks === 'undefined') return false;
        if (typeof getBuiltinPathMetaStore !== 'function' || typeof saveBuiltinPathMetaStore !== 'function') return false;
        const store = getBuiltinPathMetaStore();
        if (!store.paths || typeof store.paths !== 'object') store.paths = {};
        const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
        const today = (typeof todayString === 'function') ? todayString() : '';
        const tasksByUnit = new Map();
        (Array.isArray(tasks) ? tasks : []).forEach(t => {
            if (!t || !t.vocabBankId || t.type === 'vocab_review') return;
            if (!tasksByUnit.has(t.vocabBankId)) tasksByUnit.set(t.vocabBankId, []);
            tasksByUnit.get(t.vocabBankId).push(t);
        });
        let changed = false;
        (Array.isArray(vocabBanks) ? vocabBanks : []).forEach(group => {
            if (!group || group.builtin || !Array.isArray(group.units) || !group.units.length) return;
            const gid = String(group.groupId || '');
            if (!gid || gid.startsWith('builtin_')) return;
            const pathKey = builtinPathMetaKeyForCustom(gid);
            if (store.paths[pathKey]) return;   // 已經有路徑進度就不覆寫
            const entry = { days: 1, started: {}, completed: {}, added: {}, lastStudy: '', stages: {}, decision: '' };
            let touched = false;
            group.units.forEach(unit => {
                if (!unit || !unit.id) return;
                const linked = tasksByUnit.get(unit.id) || [];
                const completedTasks = linked.filter(t => t.isCompleted);
                const dates = linked.map(t => t.dueDate || '').filter(Boolean).sort();
                if (completedTasks.length) {
                    entry.stages[unit.id] = 1;
                    entry.completed[unit.id] = completedTasks.map(t => t.dueDate || '').filter(Boolean).sort().pop() || today;
                    if (dates.length) entry.started[unit.id] = dates[0];
                    touched = true;
                } else if (linked.length) {
                    // 進行中的舊單元：讓路徑知道它已開始；字的學習狀態仍由 FSRS 計算
                    const words = Array.isArray(unit.words) ? unit.words : [];
                    const learnedAny = words.some(w => w && cards[w.id] && cards[w.id].reps > 0);
                    if (dates.length && (learnedAny || dates[0] <= today)) entry.started[unit.id] = dates[0];
                    touched = true;
                }
            });
            if (touched) {
                store.paths[pathKey] = entry;
                changed = true;
            }
        });
        if (changed) saveBuiltinPathMetaStore(store);
        return changed;
    } catch (err) {
        console.warn('[Migrate] 舊單字庫轉換成路徑失敗', err);
        return false;
    }
}
migrateLegacyVocabBanksToPaths();
