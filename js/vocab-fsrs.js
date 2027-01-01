// ==========================================
// vocab-fsrs.js：把 fsrs.js（FSRS-6 記憶曲線算法）接進單字系統
//
// 每個單字有自己的記憶狀態（穩定度 s、難度 d、複習次數…），存在獨立的 localStorage 項目 fsrsCards，
// 以單字編號（id）對應，所以修改、搬移單字內容都不會弄丟複習進度，也會跟著備份檔匯出入。
//   fsrsCards[單字id] = { s, d, reps, lapses, lastReview(當天 UTC 零點的毫秒), dueDate('YYYY-MM-DD') }
//
// 以「日」為單位：到期日是日期（跟著「換日時間」），複習用當天零點當作時間，
// 所以隔天一定看得到到期的單字，不會因為「差幾個小時還沒滿 24 小時」而等到後天。
//
// 評分：Again 1 不熟｜Hard 2 模糊｜Good 3 熟｜Easy 4 很熟。
//   單字卡有四顆按鈕；選擇題、拼寫、聽寫答對 = Good、答錯 = Again。
//   同一次練習裡，同一個單字不管答了幾題，只算一次複習，取最差的那一題的評分。
// ==========================================
const DB_FSRS_CARDS = `fsrsCards_${DB_VERSION}`;
const DB_FSRS_RETENTION = `fsrsRetention_${DB_VERSION}`;
const DB_FSRS_MAXINT = `fsrsMaxInterval_${DB_VERSION}`;
const DB_FSRS_DAILYCAP = `fsrsDailyCap_${DB_VERSION}`;     // 每日複習上限（0 = 不限制）
const DB_FSRS_BALANCE = `fsrsBalance_${DB_VERSION}`;       // 自動平衡複習日：on | off（預設 on）
const DB_FSRS_REST = `fsrsRest_${DB_VERSION}`;             // 休息日 [{ from, to }]
const DB_FSRS_DONE = `fsrsDoneToday_${DB_VERSION}`;        // 今天已經複習了幾個「到期」的單字 { date, n }

// FSRS 卡片精簡儲存格式：{ v:2, ids:[單字編號...], cards:[[s,d,reps,lapses,lastReview,dueDate]...] }
// 不儲存重複的欄位名稱，再用 LZ 無損壓縮；舊的物件格式仍可直接讀取。
function serializeFsrsCardsForStorage(cards) {
    const src = (cards && typeof cards === 'object') ? cards : {};
    const ids = [];
    const rows = [];
    Object.keys(src).forEach(id => {
        const card = src[id];
        if (!card || typeof card !== 'object') return;
        ids.push(id);
        rows.push([
            Number(card.s) || 0,
            Number(card.d) || 0,
            Number(card.reps) || 0,
            Number(card.lapses) || 0,
            Number(card.lastReview) || 0,
            String(card.dueDate || '')
        ]);
    });
    return JSON.stringify({ v: 2, ids: ids, cards: rows });
}

function parseFsrsCardsStored(text) {
    if (!text) return {};
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { return {}; }
    if (!parsed || typeof parsed !== 'object') return {};
    if (Array.isArray(parsed.ids) && Array.isArray(parsed.cards)) {
        const out = {};
        parsed.ids.forEach((id, i) => {
            const row = parsed.cards[i];
            if (!id || !Array.isArray(row)) return;
            out[id] = {
                s: Number(row[0]) || 0,
                d: Number(row[1]) || 0,
                reps: Number(row[2]) || 0,
                lapses: Number(row[3]) || 0,
                lastReview: Number(row[4]) || 0,
                dueDate: String(row[5] || '')
            };
        });
        return out;
    }
    const out = {};
    Object.keys(parsed).forEach(id => {
        const card = parsed[id];
        if (!card || typeof card !== 'object') return;
        out[id] = Object.assign({}, card);
    });
    return out;
}

let fsrsCards = {};
try {
    const stored = (typeof storeGetItem === 'function') ? storeGetItem(DB_FSRS_CARDS) : localStorage.getItem(DB_FSRS_CARDS);
    fsrsCards = parseFsrsCardsStored(stored || '');
} catch (e) { fsrsCards = {}; }

function fsrsReady() { return typeof FSRS !== 'undefined' && FSRS && typeof FSRS.reviewCard === 'function'; }

function saveFsrsCards() {
    const text = serializeFsrsCardsForStorage(fsrsCards);
    if (typeof storeSetItem === 'function') storeSetItem(DB_FSRS_CARDS, text);
    else localStorage.setItem(DB_FSRS_CARDS, text);
}

function replaceFsrsCards(obj) {
    fsrsCards = (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    saveFsrsCards();
}

// ---------- 設定 ----------
function getFsrsRetention() {
    const n = parseFloat(localStorage.getItem(DB_FSRS_RETENTION));
    return (Number.isFinite(n) && n >= 0.7 && n <= 0.99) ? n : 0.9;
}

function getFsrsMaxInterval() {
    const n = parseInt(localStorage.getItem(DB_FSRS_MAXINT), 10);
    return (Number.isFinite(n) && n >= 1) ? Math.min(n, 3650) : 365;
}

function getFsrsDailyCap() {
    const n = parseInt(localStorage.getItem(DB_FSRS_DAILYCAP), 10);
    return (Number.isFinite(n) && n >= 1) ? n : 0;
}

function isFsrsBalanceOn() { return localStorage.getItem(DB_FSRS_BALANCE) !== 'off'; }

// 休息日：這段期間不出現單字複習，到期的單字順延到休息結束後
let fsrsRestCache = null;
function getFsrsRest() {
    if (fsrsRestCache) return fsrsRestCache;
    let arr = [];
    try { arr = JSON.parse(storeGetItem(DB_FSRS_REST) || '[]'); } catch (e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    fsrsRestCache = arr.filter(r => r && /^\d{4}-\d\d-\d\d$/.test(r.from) && /^\d{4}-\d\d-\d\d$/.test(r.to) && r.from <= r.to);
    return fsrsRestCache;
}
function saveFsrsRest(arr) {
    fsrsRestCache = null;
    storeSetItem(DB_FSRS_REST, JSON.stringify(arr));
}
function isFsrsRestDay(d) { return getFsrsRest().some(r => r.from <= d && d <= r.to); }
// 到期日落在休息日裡，實際上要等到休息結束的隔天
function fsrsEffectiveDue(d) {
    const rest = getFsrsRest();
    if (rest.length === 0) return d;
    let changed = true, guard = 0;
    while (changed && guard++ < 50) {
        changed = false;
        for (const r of rest) {
            if (r.from <= d && d <= r.to) { d = addDaysStr(r.to, 1); changed = true; }
        }
    }
    return d;
}

// 今天已經複習了幾個到期的單字（用來扣每日上限）
function getFsrsDoneToday() {
    try {
        const o = JSON.parse(storeGetItem(DB_FSRS_DONE) || 'null');
        if (o && o.date === todayString() && Number.isFinite(o.n)) return o.n;
    } catch (e) { /* 當作 0 */ }
    return 0;
}
function addFsrsDone(n) {
    storeSetItem(DB_FSRS_DONE, JSON.stringify({ date: todayString(), n: getFsrsDoneToday() + n }));
}
function fsrsQuotaLeft() {
    const cap = getFsrsDailyCap();
    return cap > 0 ? Math.max(0, cap - getFsrsDoneToday()) : Infinity;
}

function setFsrsDailyCap(v) {
    const n = parseInt(v, 10);
    if (Number.isFinite(n) && n >= 1) localStorage.setItem(DB_FSRS_DAILYCAP, String(Math.min(n, 9999)));
    else localStorage.removeItem(DB_FSRS_DAILYCAP);
    syncFsrsSettingsControls();
    refreshFsrsViews();
}

function setFsrsBalance(on) {
    localStorage.setItem(DB_FSRS_BALANCE, on ? 'on' : 'off');
}

function addFsrsRest(fromStr, toStr) {
    const today = todayString();
    const from = fromStr || document.getElementById('fsrs-rest-from').value;
    const to = toStr || document.getElementById('fsrs-rest-to').value || from;
    if (!from) return alert('請選擇休息的開始日期。');
    if (to < from) return alert('結束日期不能早於開始日期。');
    if (to < today) return alert('休息日要是今天或之後。');
    const list = getFsrsRest().filter(r => r.to >= today);
    list.push({ from: from, to: to });
    list.sort((a, b) => a.from.localeCompare(b.from));
    saveFsrsRest(list);
    syncFsrsSettingsControls();
    refreshFsrsViews();
}
function addFsrsRestToday() { const t = todayString(); addFsrsRest(t, t); }

function removeFsrsRest(i) {
    const list = getFsrsRest().slice();
    list.splice(i, 1);
    saveFsrsRest(list);
    syncFsrsSettingsControls();
    refreshFsrsViews();
}

function renderFsrsRestList() {
    const el = document.getElementById('fsrs-rest-list');
    if (!el) return;
    const today = todayString();
    const rows = getFsrsRest().map((r, i) => ({ r, i })).filter(x => x.r.to >= today);
    el.innerHTML = rows.length > 0
        ? rows.map(({ r, i }) => `<div class="opt-row"><span>${r.from === r.to ? r.from : r.from + ' ~ ' + r.to}</span>${iconBtn('x', '刪除休息日', `removeFsrsRest(${i})`, { cls: 'delete-btn' })}</div>`).join('')
        : '<div style="font-size: 0.75rem; opacity: 0.6; padding: 0 2px;">目前沒有設定休息日</div>';
}

// 設定改變後，重畫跟複習量有關的畫面
function refreshFsrsViews() {
    renderFsrsCard();
    if (typeof renderCalendar === 'function' && document.getElementById('calendar-grid')) renderCalendar();
    if (typeof currentView !== 'undefined' && currentView === 'stats' && typeof renderStats === 'function') renderStats();
    const m = document.getElementById('fsrs-modal');
    if (m && m.classList.contains('active')) openFsrsModal();
}

function setFsrsRetention(v) {
    const n = parseFloat(v);
    if (Number.isFinite(n) && n >= 0.7 && n <= 0.99) localStorage.setItem(DB_FSRS_RETENTION, String(n));
    syncFsrsSettingsControls();
}

function setFsrsMaxInterval(v) {
    const n = parseInt(v, 10);
    if (Number.isFinite(n) && n >= 1) localStorage.setItem(DB_FSRS_MAXINT, String(Math.min(n, 3650)));
    else localStorage.removeItem(DB_FSRS_MAXINT);
    syncFsrsSettingsControls();
}

function syncFsrsSettingsControls() {
    const sel = document.getElementById('fsrs-retention-select');
    if (sel) sel.value = String(getFsrsRetention());
    const inp = document.getElementById('fsrs-maxint-input');
    if (inp) inp.value = String(getFsrsMaxInterval());
    const cap = document.getElementById('fsrs-cap-input');
    if (cap) cap.value = String(getFsrsDailyCap());
    const bal = document.getElementById('fsrs-balance-toggle');
    if (bal) bal.checked = isFsrsBalanceOn();
    const today = todayString();
    ['fsrs-rest-from', 'fsrs-rest-to'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.min = today;
        if (!el.value) el.value = today;   // 預設帶入今天，日期欄看得到內容也有標籤說明
    });
    renderFsrsRestList();
}

async function resetFsrsProgress() {
    const n = Object.keys(fsrsCards).length;
    if (n === 0) return alert('目前沒有任何複習進度。');
    if (!(await swipeConfirm(`要重設所有單字的複習進度嗎？\n共 ${n} 個單字的記憶狀態會被清除（單字本身、錯題本與統計不受影響），之後重新答題才會重新開始排程。`, { title: '重設複習進度', label: '往右滑動重設', danger: true }))) return;
    fsrsPending.clear();
    replaceFsrsCards({});
    renderFsrsCard();
    if (typeof renderStats === 'function' && currentView === 'stats') renderStats();
}

// ---------- 核心 ----------
function fsrsDayMs(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
}

function fsrsOptions(dateStr) {
    return { now: fsrsDayMs(dateStr), desiredRetention: getFsrsRetention(), maxInterval: getFsrsMaxInterval() };
}

// 平衡：間隔 7 天以上時，在 FSRS 算出的間隔前後一點點（約 ±10%，30 天以上 ±5%）的範圍內，
// 挑「當天到期單字最少」的一天（避開休息日；一樣少就挑最接近原本間隔的）。load：日期 → 當天已經有幾個單字到期
function fsrsPickDate(dateStr, interval, load) {
    if (interval < 7) return addDaysStr(dateStr, interval);
    const maxI = getFsrsMaxInterval();
    const delta = Math.max(1, Math.round(interval * (interval < 30 ? 0.1 : 0.05)));
    let best = null, bestN = 0, bestOff = 0;
    for (let off = -delta; off <= delta; off++) {
        const i = interval + off;
        if (i < 2 || i > maxI) continue;
        const d = addDaysStr(dateStr, i);
        if (isFsrsRestDay(d)) continue;
        const n = load.get(d) || 0;
        if (best === null || n < bestN || (n === bestN && Math.abs(off) < bestOff)) { best = d; bestN = n; bestOff = Math.abs(off); }
    }
    return best || addDaysStr(dateStr, interval);
}

// 目前每天有幾個單字到期（原始到期日，不含順延）；exclude：這次要重算的單字不算
function fsrsLoadMap(exclude) {
    const load = new Map();
    fsrsLiveEntries().forEach(e => {
        if (exclude && exclude.has(e.word.id)) return;
        load.set(e.card.dueDate, (load.get(e.card.dueDate) || 0) + 1);
    });
    return load;
}

function fsrsApply(wordId, grade, dateStr, load) {
    const prev = fsrsCards[wordId] || null;
    const intervals = fsrsAdjustedIntervals(prev, dateStr);
    const r = FSRS.reviewCard(prev, grade, fsrsOptions(dateStr));
    const card = r.fsrs;
    const interval = intervals ? intervals[grade] : r.intervalDays;
    card.dueDate = load ? fsrsPickDate(dateStr, interval, load) : addDaysStr(dateStr, interval);
    if (load) load.set(card.dueDate, (load.get(card.dueDate) || 0) + 1);
    fsrsCards[wordId] = card;
}

// 這一次練習裡累計的評分：同一個單字取最差的一次，結束練習時才一次寫入
const fsrsPending = new Map();

function fsrsNote(entry, grade) {
    if (!fsrsReady() || !entry || !entry.id) return;
    const g = Math.min(4, Math.max(1, parseInt(grade, 10) || 3));
    const p = fsrsPending.get(entry.id);
    if (!p) fsrsPending.set(entry.id, { grade: g, date: todayString() });
    else if (g < p.grade) p.grade = g;
}

function fsrsFlush() {
    if (!fsrsReady() || fsrsPending.size === 0) return 0;
    const load = isFsrsBalanceOn() ? fsrsLoadMap(new Set(fsrsPending.keys())) : null;
    let n = 0, dueDone = 0;
    fsrsPending.forEach((p, id) => {
        const old = fsrsCards[id];
        if (old && old.dueDate && old.dueDate <= p.date) dueDone++;   // 這是到期的複習，要扣每日上限
        fsrsApply(id, p.grade, p.date, load);
        n++;
    });
    fsrsPending.clear();
    saveFsrsCards();
    if (dueDone > 0) addFsrsDone(dueDone);
    refreshFsrsViews();
    return n;
}

// 切到背景（或被系統收掉之前）先把已經答的存起來
document.addEventListener('visibilitychange', () => { if (document.hidden) fsrsFlush(); });
window.addEventListener('pagehide', fsrsFlush);

// ---------- 顯示用 ----------
function fmtFsrsDays(d) {
    if (d < 30) return d + ' 天';
    if (d < 365) return Math.round(d / 30) + ' 個月';
    return (d / 365).toFixed(1).replace(/\.0$/, '') + ' 年';
}

// 四顆按鈕預估的間隔：FSRS 對剛開始記的單字可能算出四個一樣的 1 天，
// 這裡讓四個評分至少依序差 1 天（實際排程也用同一組數字），按鈕才看得出差別。
function fsrsAdjustedIntervals(card, dateStr) {
    if (!fsrsReady()) return null;
    let raw;
    try { raw = FSRS.previewIntervals(card || null, fsrsOptions(dateStr)); }
    catch (e) { return null; }
    const out = { 1: Math.max(1, Math.round(raw[1] || 1)) };
    for (let g = 2; g <= 4; g++) {
        out[g] = Math.max(Math.round(raw[g] || 1), out[g - 1] + 1);
    }
    return out;
}

// 單字卡四顆按鈕按下去之後，多久會再出現：{1: 天, 2: 天, 3: 天, 4: 天}
function fsrsPreview(entry) {
    if (!fsrsReady() || !entry || !entry.id) return null;
    return fsrsAdjustedIntervals(fsrsCards[entry.id] || null, todayString());
}

// ---------- 到期的單字 ----------
// 只算單字還存在的複習進度（單字被刪掉，進度就不算）
function fsrsLiveEntries() {
    const out = [];
    vocabBanks.forEach(group => (group.units || []).forEach(unit => (unit.words || []).forEach(w => {
        const c = w && fsrsCards[w.id];
        if (c && c.dueDate) out.push({ word: w, group: group, unit: unit, card: c });
    })));
    return out;
}

function fsrsGroupItems(items) {
    const map = new Map();
    items.forEach(it => {
        if (!map.has(it.group.groupId)) map.set(it.group.groupId, { group: it.group, items: [] });
        map.get(it.group.groupId).items.push(it);
    });
    return vocabBanks.map(g => map.get(g.groupId)).filter(Boolean);
}

function fsrsMakeItem(e) {
    return { word: normalizeWordEntry(e.word), unit: e.unit, group: e.group, dueDate: e.card.dueDate, s: e.card.s };
}

function fsrsSortItems(items) {
    items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (a.s - b.s));   // 最逾期的優先，一樣逾期就先複習記得比較不牢的
    return items;
}

// 今天要複習的單字，依單字庫分組。休息日是空的；有設每日上限時，只拿「今天剩下的額度」那麼多（其餘自動順延）
function getFsrsDue() {
    const today = todayString();
    if (isFsrsRestDay(today)) return [];
    let items = [];
    fsrsLiveEntries().forEach(e => { if (fsrsEffectiveDue(e.card.dueDate) <= today) items.push(fsrsMakeItem(e)); });
    fsrsSortItems(items);
    const q = fsrsQuotaLeft();
    if (Number.isFinite(q)) items = items.slice(0, q);
    return fsrsGroupItems(items);
}

function countFsrsDue() {
    return getFsrsDue().reduce((s, g) => s + g.items.length, 0);
}

// 提前複習：今天沒排進來（上限或休息日順延），或者 days 天內才到期的單字
function getFsrsAhead(days) {
    const today = todayString();
    const limit = addDaysStr(today, days);
    const inToday = new Set();
    getFsrsDue().forEach(g => g.items.forEach(it => inToday.add(it.word.id)));
    const items = [];
    fsrsLiveEntries().forEach(e => {
        if (inToday.has(e.word.id)) return;
        if (fsrsEffectiveDue(e.card.dueDate) <= limit) items.push(fsrsMakeItem(e));
    });
    return fsrsGroupItems(fsrsSortItems(items));
}

// 模擬今天起 days 天每天要複習幾個：套用每日上限（做不完的順延到隔天）與休息日（整天 0 個、全部順延）。
// 回傳 [{ date, count, backlog }]，backlog = 當天結束後還積著幾個
function fsrsSimulate(days) {
    const today = todayString();
    const buckets = new Map();
    let backlog = 0;
    fsrsLiveEntries().forEach(e => {
        const d = fsrsEffectiveDue(e.card.dueDate);
        if (d <= today) backlog++; else buckets.set(d, (buckets.get(d) || 0) + 1);
    });
    const cap = getFsrsDailyCap();
    const res = [];
    for (let i = 0; i < days; i++) {
        const date = addDaysStr(today, i);
        const avail = backlog + (i === 0 ? 0 : (buckets.get(date) || 0));
        let count = 0;
        if (!isFsrsRestDay(date)) count = Math.min(avail, cap > 0 ? (i === 0 ? fsrsQuotaLeft() : cap) : Infinity);
        backlog = avail - count;
        res.push({ date: date, count: count, backlog: backlog });
    }
    return res;
}

function getFsrsForecast(days) {
    return fsrsSimulate(days).map(x => ({ date: x.date, count: x.count }));
}

// 日曆用：今天起每天預計複習幾個（只留大於 0 的日子）。範圍到最後一個到期日（有每日上限時，再加上做完積壓需要的天數）
function getFsrsCalendarCounts() {
    const map = new Map();
    const entries = fsrsLiveEntries();
    if (entries.length === 0) return map;
    const today = todayString();
    let maxDue = today;
    entries.forEach(e => { const d = fsrsEffectiveDue(e.card.dueDate); if (d > maxDue) maxDue = d; });
    const cap = getFsrsDailyCap();
    const extra = cap > 0 ? Math.ceil(entries.length / cap) + 2 : 2;
    const days = Math.min(900, daysBetweenStr(today, maxDue) + extra + 1);
    fsrsSimulate(days).forEach(x => { if (x.count > 0) map.set(x.date, x.count); });
    return map;
}

// ---------- 重新分配 ----------
// 把所有單字的到期日重新攤開：每天最多 cap 個、避開休息日；只會往後挪，不會提前。
async function redistributeFsrs() {
    await ensureFsrsBuiltinWords();
    const entries = fsrsLiveEntries();
    if (entries.length === 0) return alert('目前沒有任何複習進度。');
    let cap = getFsrsDailyCap();
    if (!cap) {
        const raw = prompt('一天最多複習幾個單字？（超過的會順延到下一天）', '30');
        if (raw === null) return;
        const n = parseInt(raw, 10);
        if (!(n >= 1)) return alert('請輸入 1 以上的整數。');
        cap = n;
    }
    if (!confirm(`要重新分配 ${entries.length} 個單字的複習日嗎？\n每天最多 ${cap} 個，逾期與擠在同一天的單字會往後攤開（只會延後，不會提前）。`)) return;

    const today = todayString();
    const list = entries.map(e => ({ e: e, d: fsrsEffectiveDue(e.card.dueDate) })).sort((a, b) => a.d.localeCompare(b.d) || (a.e.card.s - b.e.card.s));
    const load = new Map();
    let moved = 0;
    list.forEach(x => {
        let d = x.d < today ? today : x.d;
        while ((load.get(d) || 0) >= cap || isFsrsRestDay(d)) d = addDaysStr(d, 1);
        load.set(d, (load.get(d) || 0) + 1);
        if (d !== x.e.card.dueDate) { x.e.card.dueDate = d; moved++; }
    });
    saveFsrsCards();
    refreshFsrsViews();
    alert(moved > 0 ? `已重新分配：${moved} 個單字的複習日被調整。` : '目前的分配已經符合上限，沒有需要調整的單字。');
}

async function ensureFsrsBuiltinWords() {
    if (typeof ensureBuiltinFsrsLoaded === 'function') await ensureBuiltinFsrsLoaded();
}

// ---------- 開始複習 ----------
async function startFsrsReview(groupId, aheadDays) {
    await ensureFsrsBuiltinWords();
    const src = aheadDays > 0 ? getFsrsAhead(aheadDays) : getFsrsDue();
    const entry = src.find(x => x.group.groupId === groupId);
    if (!entry) return alert('這個單字庫目前沒有可以複習的單字。');

    const fontCount = new Map();
    entry.items.forEach(it => {
        const f = it.unit.vocabFont || 'default';
        fontCount.set(f, (fontCount.get(f) || 0) + 1);
    });
    const topFont = [...fontCount.entries()].sort((a, b) => b[1] - a[1])[0][0];

    // 選擇題的干擾選項取自同一個單字庫底下所有單元的單字
    const pool = [];
    (entry.group.units || []).forEach(unit => normalizeWords(unit.words || []).forEach(w => pool.push(w)));

    closeModal('fsrs-modal');
    // 確保測驗視窗疊在其他視窗之上
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });

    launchVocabSession({
        id: null,
        isPractice: true,
        type: 'fsrs_review',   // 提前複習也一樣
        
        vocabBankId: entry.group.units[0].id,   // 用來取得這個單字庫的學習模式設定
        vocabFont: topFont,
        customWords: entry.items.map(it => it.word),
        poolWords: pool
    });
}

// 「今天」畫面的按鈕：只有一個單字庫到期就直接開始，多個就讓使用者選
async function startFsrsReviewAuto() {
    await ensureFsrsBuiltinWords();
    const due = getFsrsDue();
    if (due.length === 0) return alert('今天沒有到期的單字。');
    if (due.length === 1) return startFsrsReview(due[0].group.groupId);
    openFsrsModal();
}

async function openFsrsModal() {
    await ensureFsrsBuiltinWords();
    const due = getFsrsDue();
    const list = document.getElementById('fsrs-list');
    if (!list) return;
    const sim = fsrsSimulate(8);
    if (due.length === 0) {
        const next = sim.slice(1).find(x => x.count > 0);
        const today = todayString();
        let msg;
        if (isFsrsRestDay(today)) msg = '今天是休息日，單字複習順延。';
        else if (Object.keys(fsrsCards).length === 0) msg = '還沒有單字進入複習排程。學習單字（單字卡或測驗）之後，就會自動排程。';
        else if (sim[0].backlog > 0) msg = `今天的複習上限已經完成，還有 ${sim[0].backlog} 個順延到之後。`;
        else msg = '今天沒有到期的單字。';
        list.innerHTML = '<p style="text-align:center; opacity:0.6; padding: 20px 0;">' + msg
            + (next ? `<br>${next.date.slice(5).replace('-', '/')} 預計 ${next.count} 個。` : '') + '</p>';
    } else {
        list.innerHTML = due.map(g => `
        <div class="vocab-item-row">
            <div style="min-width: 0; overflow-wrap: anywhere;">
                <strong>${escapeHtml(g.group.groupName || '未命名群組')}</strong>
                <span style="display: block; font-size: 0.85rem; opacity: 0.7;">到期 ${g.items.length} 個</span>
            </div>
            ${iconBtn('play', '開始複習', `startFsrsReview('${escapeHtml(g.group.groupId)}')`)}
        </div>`).join('') + (sim[0].backlog > 0
            ? `<div style="font-size: 0.78rem; opacity: 0.7; text-align: center;">另有 ${sim[0].backlog} 個因為每日上限順延到之後</div>` : '');
    }
    renderFsrsAheadList();
    openModal('fsrs-modal');
}

// 提前複習的清單（依選的範圍）
function renderFsrsAheadList() {
    const el = document.getElementById('fsrs-ahead-list');
    if (!el) return;
    const sel = document.getElementById('fsrs-ahead-days');
    const days = sel ? parseInt(sel.value, 10) || 1 : 1;
    const ahead = getFsrsAhead(days);
    el.innerHTML = ahead.length === 0
        ? '<div style="font-size: 0.8rem; opacity: 0.6; padding: 6px 2px;">這個範圍內沒有可以提前複習的單字。</div>'
        : ahead.map(g => `
        <div class="vocab-item-row">
            <div style="min-width: 0; overflow-wrap: anywhere;">
                <strong>${escapeHtml(g.group.groupName || '未命名群組')}</strong>
                <span style="display: block; font-size: 0.85rem; opacity: 0.7;">可提前 ${g.items.length} 個</span>
            </div>
            ${iconBtn('play', '提前複習', `startFsrsReview('${escapeHtml(g.group.groupId)}', ${days})`)}
        </div>`).join('');
}

// ---------- 畫面 ----------
function updateFsrsButton() {
    const btn = document.getElementById('fsrs-btn');
    if (!btn) return;
    const n = countFsrsDue();
    btn.textContent = n > 0 ? `單字複習（${n}）` : '單字複習';
}

// 今天畫面已移除單字複習卡片，只更新「單字」畫面的「單字複習」按鈕數字
function renderFsrsCard() {
    updateFsrsButton();
}


// ---------- 攤開一批單字的到期日 ----------
// list：[{ id, dueDate }]（原本想要的到期日）。每天最多 cap 個（別的單字已經排在那天的也算），逾期的從今天算起，只會往後挪。
function fsrsSpreadList(list, cap) {
    const today = todayString();
    const ids = new Set(list.map(x => x.id));
    const load = new Map();
    fsrsLiveEntries().forEach(e => {
        if (ids.has(e.word.id)) return;
        const k = e.card.dueDate < today ? today : e.card.dueDate;
        load.set(k, (load.get(k) || 0) + 1);
    });
    list.slice().sort((a, b) => a.dueDate.localeCompare(b.dueDate)).forEach(m => {
        if (!fsrsCards[m.id]) return;
        let d = m.dueDate < today ? today : m.dueDate;
        while ((load.get(d) || 0) >= cap) d = addDaysStr(d, 1);
        load.set(d, (load.get(d) || 0) + 1);
        fsrsCards[m.id].dueDate = d;
    });
}

// ==========================================
// 批次標記「已熟練」（單字庫 → 標記熟練）
// 勾選已經很熟的單字，直接放進 FSRS 排程：第一次複習排在選定的間隔之後，並依「一天最多幾個」攤開。
// 也可以把勾選的單字移出複習排程。
// ==========================================
let masteryCtx = null;            // { groupId, unitId | null }
const masterySel = new Set();     // 勾選的單字編號

function masteryUnits() {
    if (!masteryCtx) return [];
    const group = vocabBanks.find(g => g.groupId === masteryCtx.groupId);
    if (!group) return [];
    return (group.units || []).filter(u => !masteryCtx.unitId || u.id === masteryCtx.unitId);
}

async function openMasteryModal(groupId, unitId) {
    masteryCtx = { groupId: groupId, unitId: unitId || null };
    masterySel.clear();
    if (typeof ensureBuiltinGroupLoaded === 'function') await ensureBuiltinGroupLoaded(groupId);
    const group = vocabBanks.find(g => g.groupId === groupId);
    const unit = unitId ? doubleFind(unitId) : null;
    const t = document.getElementById('mastery-title');
    if (t) t.textContent = '標記熟練：' + (unit ? unit.name : (group ? group.groupName : ''));
    const cap = document.getElementById('mastery-cap');
    if (cap) cap.value = String(getFsrsDailyCap() || 30);
    renderMasteryList();
    openModal('mastery-modal');
}

function masteryStatus(id) {
    const c = fsrsCards[id];
    return c ? `複習 ${String(c.dueDate || '').slice(5).replace('-', '/')}・穩定 ${Math.round(c.s)} 天` : '尚未排程';
}

function renderMasteryList() {
    const box = document.getElementById('mastery-list');
    if (!box) return;
    const units = masteryUnits();
    if (units.every(u => (u.words || []).length === 0)) {
        box.innerHTML = '<p style="text-align:center; opacity:0.5; padding: 20px 0;">這裡還沒有單字。</p>';
        updateMasteryCount();
        return;
    }
    box.innerHTML = units.map(u => {
        const words = (u.words || []).filter(w => w && w.id);
        if (words.length === 0) return '';
        const allOn = words.every(w => masterySel.has(w.id));
        return `<label class="mastery-unit"><input type="checkbox" ${allOn ? 'checked' : ''} onchange="masteryToggleUnit('${escapeHtml(u.id)}', this.checked)"><span>${escapeHtml(u.name || '')}（${words.length}）</span></label>`
            + words.map(raw => {
                const w = normalizeWordEntry(raw);
                return `<label class="mastery-word"><input type="checkbox" data-id="${escapeHtml(w.id)}" ${masterySel.has(w.id) ? 'checked' : ''} onchange="masteryToggle(this)"><span class="mw-main"><b>${escapeHtml(w.word)}</b> ${escapeHtml(w.meanings.join('；'))}</span><span class="mw-tag">${escapeHtml(masteryStatus(w.id))}</span></label>`;
            }).join('');
    }).join('');
    updateMasteryCount();
}

function updateMasteryCount() {
    const el = document.getElementById('mastery-count');
    if (el) el.textContent = `已選 ${masterySel.size} 個單字`;
}

function masteryToggle(input) {
    if (input.checked) masterySel.add(input.dataset.id); else masterySel.delete(input.dataset.id);
    updateMasteryCount();
}

function masteryToggleUnit(unitId, on) {
    const u = doubleFind(unitId);
    if (!u) return;
    (u.words || []).forEach(w => { if (w && w.id) { if (on) masterySel.add(w.id); else masterySel.delete(w.id); } });
    renderMasteryList();
}

// mode：all 全選｜none 全不選｜new 還沒排程的｜done 已完成學習計畫的單元
function masterySelect(mode) {
    masterySel.clear();
    masteryUnits().forEach(u => {
        if (mode === 'done' && !tasks.some(t => (t.type === 'periodic' || t.type === 'unitplan') && t.vocabBankId === u.id && t.isCompleted)) return;
        (u.words || []).forEach(w => {
            if (!w || !w.id) return;
            if (mode === 'new' && fsrsCards[w.id]) return;
            if (mode !== 'none') masterySel.add(w.id);
        });
    });
    renderMasteryList();
}

function applyMastery() {
    if (!fsrsReady()) return alert('FSRS 沒有載入（fsrs.js），無法標記。');
    const ids = Array.from(masterySel);
    if (ids.length === 0) return alert('請先勾選單字。');
    const stab = Math.min(parseInt(document.getElementById('mastery-level').value, 10) || 30, getFsrsMaxInterval());
    const capN = parseInt(document.getElementById('mastery-cap').value, 10);
    const cap = (Number.isFinite(capN) && capN >= 1) ? capN : 30;
    if (!confirm(`要把 ${ids.length} 個單字標記為已熟練嗎？\n第一次複習排在約 ${stab} 天後，每天最多 ${cap} 個。`)) return;

    const today = todayString();
    const load = fsrsLoadMap(new Set(ids));
    let first = null, last = null;
    ids.forEach(id => {
        fsrsApply(id, 3, today, null);            // 當成今天「熟」複習了一次（建立或更新複習進度）
        const c = fsrsCards[id];
        c.s = stab;
        let d = addDaysStr(today, stab);
        while ((load.get(d) || 0) >= cap || isFsrsRestDay(d)) d = addDaysStr(d, 1);
        load.set(d, (load.get(d) || 0) + 1);
        c.dueDate = d;
        if (!first || d < first) first = d;
        if (!last || d > last) last = d;
    });
    saveFsrsCards();
    refreshFsrsViews();
    renderMasteryList();
    alert(`已標記 ${ids.length} 個單字為已熟練，複習日分散在 ${first.slice(5).replace('-', '/')} ~ ${last.slice(5).replace('-', '/')}。`);
}

function removeMasteryFromSchedule() {
    const ids = Array.from(masterySel).filter(id => fsrsCards[id]);
    if (ids.length === 0) return alert('勾選的單字裡，沒有已經排程的。');
    if (!confirm(`要把 ${ids.length} 個單字移出複習排程嗎？（單字本身不會被刪除，之後再答題才會重新排程）`)) return;
    ids.forEach(id => { delete fsrsCards[id]; });
    saveFsrsCards();
    refreshFsrsViews();
    renderMasteryList();
}
