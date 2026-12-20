// ==========================================
// extras.js：統計、完成回饋、今日進度環、重點色、自動深淺色、離線 App（PWA）
// 要放在 config-state.js 之後、main.js 之前載入（函式都是執行時才被呼叫，所以順序只要比 main.js 前面即可）
// ==========================================

const DB_WORDSTATS = `wordStats_${DB_VERSION}`;           // 每個單字的答題統計 { 單字id: { c: 答對, w: 答錯, s: 連續答對, t: 最後作答時間 } }
const DB_ACCENT = `accentColor_${DB_VERSION}`;            // 自選重點色（#rrggbb），沒有就用配色預設
const DB_THEME_MODE = `themeMode_${DB_VERSION}`;          // 深淺色：manual | system | schedule
const DB_THEME_SCHEDULE = `themeSchedule_${DB_VERSION}`;  // 依時間：{ from: '18:00', to: '06:00' }（這段時間用深色）
const DB_HEAT = `loadHeat_${DB_VERSION}`;                 // 日曆負荷熱度圖：on | off
const DB_FONT = `fontSize_${DB_VERSION}`;                 // 字體大小：small（預設）| medium | large

// ------------------------------------------
// 字體大小
// ------------------------------------------
function getFontSize() {
    const f = localStorage.getItem(DB_FONT);
    return (f === 'medium' || f === 'large') ? f : 'small';
}

function applyFontSize() {
    document.documentElement.setAttribute('data-font', getFontSize());
    document.querySelectorAll('#font-seg button').forEach(b => b.classList.toggle('active', b.dataset.font === getFontSize()));
}

function setFontSize(size) {
    localStorage.setItem(DB_FONT, size);
    applyFontSize();
}
applyFontSize();   // 載入時先套用，避免畫面先小後大地閃一下

// ------------------------------------------
// 單字答題統計
// ------------------------------------------
function getWordStats() {
    try {
        const o = JSON.parse(localStorage.getItem(DB_WORDSTATS) || '{}');
        return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
    } catch (e) {
        return {};
    }
}

function saveWordStats(o) {
    localStorage.setItem(DB_WORDSTATS, JSON.stringify(o));
}

// 每次作答（單字卡自評、選擇題、拼寫、聽寫）都會記一筆
function bumpWordStats(entry, isCorrect) {
    if (!entry || !entry.id) return;
    const all = getWordStats();
    const e = all[entry.id] || { c: 0, w: 0, s: 0, t: 0 };
    if (isCorrect) { e.c++; e.s++; } else { e.w++; e.s = 0; }
    e.t = Date.now();
    all[entry.id] = e;
    saveWordStats(all);
}

const WORD_LEVELS = [
    { name: '還沒測過', color: 'var(--border)' },
    { name: '學習中', color: 'var(--exam-red)' },
    { name: '熟悉', color: 'var(--warning-orange)' },
    { name: '精熟', color: 'var(--success-green)' }
];

// 0 還沒測過 | 1 學習中（記憶穩定度 7 天以內）| 2 熟悉（7~30 天）| 3 精熟（30 天以上）
// 穩定度 = FSRS 估計「記憶保留率從 100% 掉到 90%」要幾天；還沒有 FSRS 資料、但答過題的單字算學習中
function getWordLevel(id, st) {
    const c = (typeof fsrsCards !== 'undefined') ? fsrsCards[id] : null;
    if (c && c.reps) return c.s >= 30 ? 3 : (c.s >= 7 ? 2 : 1);
    if (st && (st.c + st.w) > 0) return 1;
    return 0;
}

// ------------------------------------------
// 今日進度
// ------------------------------------------
function allTasksOn(dateStr) {
    return tasks.filter(t => t.dueDate === dateStr && t.type !== 'exam');
}

const RING_R = 26;
const RING_C = 2 * Math.PI * RING_R;

function renderTodayStats() {
    const box = document.getElementById('today-stats');
    if (!box) return;
    const todayStr = todayString();
    const list = allTasksOn(todayStr);
    const total = list.length;
    const done = list.filter(t => t.isCompleted).length;
    const todayDone = total > 0 && done === total;
    const cap = capacities[appNow().getDay()];
    const left = getDailyLoad(todayStr);

    // 圓環只建一次，之後只改數值，這樣完成時圓環會順順地跑過去
    if (!box.dataset.ready) {
        box.innerHTML = `
        <div class="today-ring" id="today-ring">
            <svg viewBox="0 0 64 64" aria-hidden="true">
                <circle class="ring-bg" cx="32" cy="32" r="${RING_R}"></circle>
                <circle class="ring-fg" id="ring-fg" cx="32" cy="32" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}"></circle>
            </svg>
            <span class="ring-text" id="ring-text">0/0</span>
        </div>
        <div class="today-stats-text">
            <div class="ts-title" id="ts-title"></div>
            <div class="ts-line" id="ts-load"></div>
        </div>`;
        box.dataset.ready = '1';
    }

    const frac = total > 0 ? done / total : 0;
    document.getElementById('ring-fg').setAttribute('stroke-dashoffset', String(RING_C * (1 - frac)));
    document.getElementById('ring-text').textContent = total > 0 ? `${done}/${total}` : '—';
    document.getElementById('today-ring').classList.toggle('complete', todayDone);
    document.getElementById('ts-title').textContent = total === 0 ? '今天沒有計畫' : (todayDone ? '今天全部完成！' : `今日進度（還剩 ${total - done} 個）`);
    document.getElementById('ts-load').textContent = total > 0 ? `未完成負荷 ${fmtLoad(left)} / 今日上限 ${fmtLoad(cap)}` : '';
}

// ------------------------------------------
// 完成回饋：光暈環 + 粒子爆開；今天全部完成時更盛大
// ------------------------------------------
let lastPointer = null;
document.addEventListener('pointerdown', (e) => { lastPointer = { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);

function fxEnabled() {
    return !document.body.classList.contains('no-anim');
}

function getFxLayer() {
    let layer = document.getElementById('fx-layer');
    if (!layer) {
        layer = document.createElement('div');
        layer.id = 'fx-layer';
        document.body.appendChild(layer);
    }
    return layer;
}

function burstAt(x, y, count = 14, dist = 64) {
    const layer = getFxLayer();
    const ring = document.createElement('span');
    ring.className = 'fx-ring';
    ring.style.left = x + 'px';
    ring.style.top = y + 'px';
    layer.appendChild(ring);
    setTimeout(() => ring.remove(), 800);

    const colors = ['var(--primary-ink)', 'var(--success-green)', 'var(--warning-orange)'];
    for (let i = 0; i < count; i++) {
        const a = (Math.PI * 2 * i) / count + Math.random() * 0.5;
        const r = dist * (0.55 + Math.random() * 0.8);
        const p = document.createElement('span');
        p.className = 'fx-particle';
        const size = 4 + Math.random() * 5;
        p.style.left = x + 'px';
        p.style.top = y + 'px';
        p.style.width = p.style.height = size + 'px';
        p.style.background = colors[i % colors.length];
        p.style.setProperty('--dx', Math.cos(a) * r + 'px');
        p.style.setProperty('--dy', Math.sin(a) * r + 'px');
        layer.appendChild(p);
        setTimeout(() => p.remove(), 900);
    }
}

function showToast(text) {
    const old = document.querySelector('.fx-toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.className = 'fx-toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2800);
}

// 在打勾完成一個計畫時呼叫
function celebrateComplete(task) {
    if (!fxEnabled()) return;
    const recent = lastPointer && (Date.now() - lastPointer.t < 1500);
    const p = recent ? lastPointer : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    burstAt(p.x, p.y, 14, 64);
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { /* 不支援就算了 */ } }

    const todayStr = todayString();
    const list = allTasksOn(todayStr);
    if (list.length > 0 && list.every(t => t.isCompleted)) {
        const w = window.innerWidth;
        [0.25, 0.5, 0.75].forEach((f, i) => setTimeout(() => burstAt(w * f, window.innerHeight * 0.32, 22, 110), i * 160));
        showToast('今天全部完成！');
    }
}

// ------------------------------------------
// 統計頁
// ------------------------------------------
function weekStartStr(dateStr) {
    const d = parseDateStr(dateStr);
    return addDaysStr(dateStr, -d.getDay());   // 週日開頭，跟日曆一致
}

function renderStats() {
    const root = document.getElementById('stats-root');
    if (!root) return;
    const todayStr = todayString();

    // ---- 每週完成率（最近 8 週；只算到今天為止到期的計畫）----
    const thisWeek = weekStartStr(todayStr);
    const weeks = [];
    for (let i = 7; i >= 0; i--) {
        const ws = addDaysStr(thisWeek, -7 * i);
        const we = addDaysStr(ws, 6);
        const list = tasks.filter(t => t.type !== 'exam' && t.dueDate >= ws && t.dueDate <= we && t.dueDate <= todayStr);
        const done = list.filter(t => t.isCompleted).length;
        weeks.push({ ws, total: list.length, done, rate: list.length > 0 ? done / list.length : null });
    }
    const cur = weeks[weeks.length - 1];

    // ---- 單字熟悉度 ----
    const stats = getWordStats();
    const levelCounts = [0, 0, 0, 0];
    let totalWords = 0, sumC = 0, sumW = 0;
    const existing = new Set();
    vocabBanks.forEach(g => (g.units || []).forEach(u => (u.words || []).forEach(w => {
        if (!w || !w.id) return;
        totalWords++;
        existing.add(w.id);
        const st = stats[w.id];
        levelCounts[getWordLevel(w.id, st)]++;
        if (st) { sumC += st.c; sumW += st.w; }
    })));
    const accuracy = (sumC + sumW) > 0 ? Math.round(sumC / (sumC + sumW) * 100) : null;

    // ---- 最常答錯 ----
    const wrongTop = Object.keys(stats)
        .filter(id => stats[id].w > 0 && existing.has(id))
        .sort((a, b) => (stats[b].w - stats[a].w) || (stats[b].t - stats[a].t))
        .slice(0, 10)
        .map(id => ({ id, st: stats[id], found: findWordInBanks(id) }))
        .filter(x => x.found);
    const maxWrong = wrongTop.length > 0 ? wrongTop[0].st.w : 1;

    // ---- 複習預報（未來 7 天每天有幾個單字到期）----
    const fc = (typeof getFsrsForecast === 'function') ? getFsrsForecast(7) : [];
    const fcMax = Math.max(1, ...fc.map(x => x.count));
    const fcTotal = fc.reduce((n, x) => n + x.count, 0);

    const pct = (r) => r === null ? '—' : Math.round(r * 100) + '%';
    const fmtWeek = (ws) => { const d = parseDateStr(ws); return `${d.getMonth() + 1}/${d.getDate()}`; };

    const tiles = `
    <div class="stat-tiles">
        <div class="stat-tile"><div class="st-num">${cur.done}/${cur.total}</div><div class="st-label">本週完成數</div></div>
        <div class="stat-tile"><div class="st-num">${pct(cur.rate)}</div><div class="st-label">本週完成率</div></div>
        <div class="stat-tile"><div class="st-num">${totalWords}</div><div class="st-label">單字總數</div></div>
        <div class="stat-tile"><div class="st-num">${accuracy === null ? '—' : accuracy + '%'}</div><div class="st-label">答題正確率</div></div>
    </div>`;

    const bars = weeks.map((w, i) => {
        const h = w.rate === null ? 0 : Math.max(3, Math.round(w.rate * 100));
        return `<div class="bar-col ${w.rate === null ? 'empty' : ''} ${i === weeks.length - 1 ? 'current' : ''}">
            <div class="bar-val">${pct(w.rate)}</div>
            <div class="bar-track"><i style="height:${h}%; --d:${i * 50}ms"></i></div>
            <div class="bar-label">${fmtWeek(w.ws)}</div>
        </div>`;
    }).join('');

    const stack = totalWords > 0
        ? levelCounts.map((n, i) => n > 0 ? `<i style="flex:${n}; background:${WORD_LEVELS[i].color}" title="${WORD_LEVELS[i].name} ${n}"></i>` : '').join('')
        : '';
    const legend = levelCounts.map((n, i) =>
        `<span class="legend-item"><i style="background:${WORD_LEVELS[i].color}"></i>${WORD_LEVELS[i].name} ${n}</span>`
    ).join('');

    const wrongRows = wrongTop.length > 0 ? wrongTop.map(x => {
        const meaning = (x.found.word.meanings && x.found.word.meanings[0]) || '';
        return `<div class="wrong-row">
            <div class="wr-main"><span class="wr-word">${escapeHtml(x.found.word.word)}</span><span class="wr-meaning">${escapeHtml(meaning)}</span></div>
            <div class="wr-bar"><i style="width:${Math.max(8, Math.round(x.st.w / maxWrong * 100))}%"></i></div>
            <div class="wr-count">${x.st.w} 次</div>
        </div>`;
    }).join('') : '<div class="stat-empty">還沒有答錯的紀錄。做幾次單字測驗後，最常答錯的單字會出現在這裡。</div>';

    root.innerHTML = `
    ${tiles}
    <div class="stat-card">
        <div class="stat-card-title">每週完成率（最近 8 週）</div>
        <div class="chart-bars">${bars}</div>
        <div class="stat-note">只計算到今天為止到期的計畫（不含考試）；最右邊是本週。</div>
    </div>
    <div class="stat-card">
        <div class="stat-card-title">單字複習預報（未來 7 天）</div>
        ${fcTotal > 0 ? `<div class="chart-bars" style="height:120px;">${fc.map((x, i) => `<div class="bar-col ${i === 0 ? 'current' : ''}">
            <div class="bar-val">${x.count}</div>
            <div class="bar-track"><i style="height:${x.count ? Math.max(4, Math.round(x.count / fcMax * 100)) : 0}%; --d:${i * 50}ms"></i></div>
            <div class="bar-label">${i === 0 ? '今天' : fmtWeek(x.date)}</div>
        </div>`).join('')}</div>` : '<div class="stat-empty">未來 7 天沒有到期的單字。</div>'}
        <div class="stat-note">「今天」包含已經逾期、還沒複習的單字；已套用每日上限與休息日（做不完的會順延到隔天）。</div>
    </div>
    <div class="stat-card">
        <div class="stat-card-title">單字熟悉度</div>
        ${totalWords > 0 ? `<div class="stack-bar">${stack}</div><div class="stat-legend">${legend}</div>` : '<div class="stat-empty">還沒有單字。</div>'}
        <div class="stat-note">依 FSRS 估計的記憶穩定度分級：7 天以上算熟悉、30 天以上算精熟；答錯會讓穩定度大幅下降。</div>
    </div>
    <div class="stat-card">
        <div class="stat-card-title">最常答錯的單字</div>
        ${wrongRows}
    </div>`;
}

// ------------------------------------------
// 負荷熱度圖（日曆）
// ------------------------------------------
function isHeatOn() {
    return localStorage.getItem(DB_HEAT) !== 'off';
}

function setHeat(on) {
    localStorage.setItem(DB_HEAT, on ? 'on' : 'off');
    renderCalendar();
}

// ------------------------------------------
// 重點色
// ------------------------------------------
function hexToRgb(hex) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function relLuminance(hex) {
    const c = hexToRgb(hex).map(v => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function contrastWithWhite(hex) {
    return 1.05 / (relLuminance(hex) + 0.05);
}

// 按鈕上是白字：太亮的顏色會看不清楚，就逐步調暗到對比夠為止
function ensureReadableAccent(hex) {
    let [r, g, b] = hexToRgb(hex);
    for (let i = 0; i < 30 && contrastWithWhite(rgbToHex(r, g, b)) < 4.2; i++) {
        r *= 0.93; g *= 0.93; b *= 0.93;
    }
    return rgbToHex(r, g, b);
}

// 進階工具「全域操作」的四個按鈕：依目前的重點色，從淺到深排列（匯出 → 匯入 → 順延 → 顯示逾期）
function mixHex(a, b, t) {
    const x = hexToRgb(a), y = hexToRgb(b);
    return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

function readableOn(bg) {
    const L = relLuminance(bg);
    const withWhite = 1.05 / (L + 0.05);
    const withInk = (L + 0.05) / (relLuminance('#0a0e12') + 0.05);
    return withWhite >= withInk ? '#ffffff' : '#0a0e12';
}

function applyToolButtonColors() {
    const st = document.body.style;
    const raw = getComputedStyle(document.body).getPropertyValue('--primary').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(raw)) return;
    const steps = [
        ['export',  mixHex(raw, '#ffffff', 0.62)],
        ['import',  mixHex(raw, '#ffffff', 0.32)],
        ['delay',   raw],
        ['overdue', mixHex(raw, '#000000', 0.38)]
    ];
    steps.forEach(([name, color]) => {
        st.setProperty('--btn-' + name, color);
        st.setProperty('--btn-' + name + '-fg', readableOn(color));
    });
}

function applyAccentColor() {
    const st = document.body.style;
    const hex = localStorage.getItem(DB_ACCENT);
    const props = ['--primary', '--accent', '--primary-ink', '--neon'];
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
        props.forEach(p => st.removeProperty(p));
    } else {
        const base = ensureReadableAccent(hex);
        const isLight = document.body.classList.contains('light-theme');
        st.setProperty('--primary', base);
        st.setProperty('--accent', base);
        st.setProperty('--primary-ink', isLight ? `color-mix(in srgb, ${base} 78%, black)` : `color-mix(in srgb, ${base} 45%, white)`);
        st.setProperty('--neon', isLight ? base : `color-mix(in srgb, ${base} 55%, white)`);
    }
    syncThemeColorMeta();
    applyToolButtonColors();
}

function setAccentColor(hex) {
    localStorage.setItem(DB_ACCENT, hex);
    applyAccentColor();
}

function resetAccentColor() {
    localStorage.removeItem(DB_ACCENT);
    applyAccentColor();
    syncAppearanceExtraControls();
}

// 網址列／狀態列的顏色跟著主題背景走（加到主畫面時最明顯）
function syncThemeColorMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    if (bg) {
        meta.setAttribute('content', bg);
        // 狀態列後面、下拉回彈時露出的底色：跟著目前配色，不要露出預設的白底或別的顏色
        document.documentElement.style.backgroundColor = bg;
    }
}

// ------------------------------------------
// 依時間 / 依系統自動切換深淺色
// ------------------------------------------
function getThemeMode() {
    const m = localStorage.getItem(DB_THEME_MODE);
    return (m === 'system' || m === 'schedule') ? m : 'manual';
}

function getThemeSchedule() {
    try {
        const o = JSON.parse(localStorage.getItem(DB_THEME_SCHEDULE) || 'null');
        if (o && /^\d\d:\d\d$/.test(o.from) && /^\d\d:\d\d$/.test(o.to)) return o;
    } catch (e) { /* 用預設 */ }
    return { from: '18:00', to: '06:00' };
}

function timeToMinutes(s) {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + m;
}

function isDarkNow() {
    if (getThemeMode() === 'system') {
        return !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    const sch = getThemeSchedule();
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const from = timeToMinutes(sch.from), to = timeToMinutes(sch.to);
    if (from === to) return true;
    return from < to ? (cur >= from && cur < to) : (cur >= from || cur < to);   // from > to：跨過午夜（例如 18:00 ~ 06:00）
}

function applyAutoTheme() {
    if (getThemeMode() === 'manual') return;
    const wantLight = !isDarkNow();
    if (document.body.classList.contains('light-theme') !== wantLight) {
        document.body.classList.toggle('light-theme', wantLight);
        if (typeof updateThemeButtonText === 'function') updateThemeButtonText();
        applyAccentColor();
    }
}

function setThemeMode(mode) {
    localStorage.setItem(DB_THEME_MODE, mode);
    if (mode === 'manual') {
        document.body.classList.toggle('light-theme', localStorage.getItem(DB_THEME) === 'light');
        if (typeof updateThemeButtonText === 'function') updateThemeButtonText();
        applyAccentColor();
    } else {
        applyAutoTheme();
    }
    syncAppearanceExtraControls();
}

function setThemeSchedule() {
    const from = document.getElementById('dark-from').value || '18:00';
    const to = document.getElementById('dark-to').value || '06:00';
    localStorage.setItem(DB_THEME_SCHEDULE, JSON.stringify({ from, to }));
    applyAutoTheme();
}

// 換日時間（進階工具）：設定後「今天」、日曆、懶惰填充都依它換日
function setDayStart(v) {
    const m = /^(\d\d):(\d\d)$/.exec(v || '');
    const min = m ? Math.min(720, +m[1] * 60 + +m[2]) : 0;
    if (min === 0) localStorage.removeItem(DB_DAY_START);
    else localStorage.setItem(DB_DAY_START, String(min));
    syncAppearanceExtraControls();
    saveAndRefresh();
}

function syncAppearanceExtraControls() {
    const ds = document.getElementById('day-start-input');
    if (ds) { const m = getDayOffsetMin(); ds.value = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
    const mode = getThemeMode();
    const modeSel = document.getElementById('theme-mode-select');
    if (modeSel) modeSel.value = mode;
    const row = document.getElementById('theme-schedule-row');
    if (row) row.classList.toggle('hidden', mode !== 'schedule');
    const sch = getThemeSchedule();
    const f = document.getElementById('dark-from'), t = document.getElementById('dark-to');
    if (f) f.value = sch.from;
    if (t) t.value = sch.to;

    applyFontSize();
    const heat = document.getElementById('heat-toggle');
    if (heat) heat.checked = isHeatOn();

    const input = document.getElementById('accent-input');
    if (input) {
        const saved = localStorage.getItem(DB_ACCENT);
        if (saved && /^#[0-9a-fA-F]{6}$/.test(saved)) {
            input.value = saved;
        } else {
            const cur = getComputedStyle(document.body).getPropertyValue('--primary').trim();
            if (/^#[0-9a-fA-F]{6}$/.test(cur)) input.value = cur;
        }
    }
}

// 啟動時（main.js 最後）呼叫
function initAppearanceExtras() {
    applyAutoTheme();
    applyAccentColor();
    syncAppearanceExtraControls();
    setInterval(applyAutoTheme, 60000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') applyAutoTheme(); });
    if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = () => applyAutoTheme();
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
    }
}

// ------------------------------------------
// 離線與加到主畫面（PWA）：只有用 https:// 或 localhost 開啟時才會註冊
// ------------------------------------------
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js').catch(() => { /* 註冊失敗不影響使用 */ });
    });
}

// ==========================================
// iOS 主畫面 App 的版面保險：
// 從背景回來、旋轉、收起鍵盤之後，有時頁面會被推高幾十像素，底部露出一塊空白（懸空）。
// body 已經用 position: fixed 釘滿螢幕，這裡再把可能被偷偷捲動的位置歸零。
// ==========================================
(function () {
    const standalone = window.navigator.standalone === true
        || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (standalone) document.documentElement.classList.add('standalone');

    const reset = () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); };
    const resetSoon = () => { reset(); setTimeout(reset, 120); setTimeout(reset, 400); };
    window.addEventListener('pageshow', resetSoon);
    window.addEventListener('resize', resetSoon);
    window.addEventListener('orientationchange', resetSoon);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) resetSoon(); });
    document.addEventListener('focusout', () => setTimeout(reset, 80));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', resetSoon);
    resetSoon();
})();

// ==========================================
// 標題列是 fixed，把它的高度寫進 --hdr-h，下面的內容才不會被蓋住。
// 高度會變（考試倒數橫幅、字體大小、旋轉），所以用 ResizeObserver 跟著量。
// ==========================================
(function syncHeaderHeight() {
    const header = document.querySelector('.header-area');
    if (!header) return;
    const apply = () => {
        const h = Math.round(header.getBoundingClientRect().height);
        document.documentElement.style.setProperty('--hdr-h', h + 'px');
    };
    if (window.ResizeObserver) new ResizeObserver(apply).observe(header);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', () => setTimeout(apply, 120));
    apply();
})();

// ==========================================
// iOS 主畫面 App 的狀態列樣式（apple-mobile-web-app-status-bar-style）
//   black 深色不透明（預設）| default 淺色不透明 | translucent 透明（內容延伸到狀態列下面）
// iOS 26/27 會在畫面最上方蓋一層系統模糊，只有不透明、固定、滿版的標題列能讓它消失（見 style.css 的 .header-area）。
// 這個設定 iOS 通常在啟動 App 時才讀，所以改完要完全關掉再開。
// ==========================================
const DB_STATUSBAR = 'statusBarStyle_V5';

function getStatusBarStyle() {
    const v = localStorage.getItem(DB_STATUSBAR);
    return (v === 'default' || v === 'translucent') ? v : 'black';
}

function setStatusBarStyle(v) {
    const style = (v === 'default' || v === 'translucent') ? v : 'black';
    localStorage.setItem(DB_STATUSBAR, style);
    const meta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (meta) meta.setAttribute('content', style === 'translucent' ? 'black-translucent' : style);
    const sel = document.getElementById('statusbar-select');
    if (sel) sel.value = style;
}

(function initStatusBarSelect() {
    const sel = document.getElementById('statusbar-select');
    if (sel) sel.value = getStatusBarStyle();
})();


// ==========================================
// 展開編輯：所有可以換行的輸入欄（textarea）右上角都有一顆「展開」按鈕，
// 按下去是一個全螢幕的編輯畫面（只留最上方的標題列），欄位很長時可以滑動。
// 用 MutationObserver 自動處理，之後動態新增的欄位（單字列、AI 辨識結果…）也會自動加上。
// ==========================================
let taFull = null;   // 目前開著的全螢幕編輯 { el, ta, orig, vv, fit }

function taFieldTitle(ta) {
    if (ta.getAttribute('aria-label')) return ta.getAttribute('aria-label');
    const label = ta.closest('label');
    if (label) {
        const sp = label.querySelector('span');
        if (sp && sp.textContent.trim()) return sp.textContent.trim();
    }
    if (ta.id) {
        const l = document.querySelector(`label[for="${ta.id}"]`);
        if (l) return l.childNodes[0] ? l.childNodes[0].textContent.trim() : l.textContent.trim();
    }
    return ta.placeholder ? ta.placeholder.split('\n')[0].slice(0, 20) : '編輯文字';
}

function enhanceTextarea(ta) {
    if (!ta || ta.dataset.noExpand || ta.dataset.expandReady || !ta.parentNode) return;
    ta.dataset.expandReady = '1';
    const wrap = document.createElement('div');
    wrap.className = 'ta-wrap';
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ta-expand';
    btn.title = '展開編輯';
    btn.setAttribute('aria-label', '展開編輯');
    btn.innerHTML = iconSvg('expand');
    btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openTextareaFull(ta); };
    wrap.appendChild(btn);
}

function openTextareaFull(orig) {
    if (taFull) closeTextareaFull();
    const header = document.querySelector('.header-area');
    const top = header ? Math.round(header.getBoundingClientRect().bottom) : 0;

    const el = document.createElement('div');
    el.className = 'ta-full';
    el.style.top = top + 'px';
    el.innerHTML = `
        <div class="ta-full-bar">
            <span class="ta-full-title"></span>
            <button type="button" class="action-btn" style="background: var(--accent); color: #fff;">完成</button>
        </div>`;
    el.querySelector('.ta-full-title').textContent = taFieldTitle(orig);
    const ta = document.createElement('textarea');
    ta.dataset.noExpand = '1';
    ta.spellcheck = false;
    ta.value = orig.value;
    ta.placeholder = orig.placeholder || '';
    el.appendChild(ta);
    document.body.appendChild(el);

    // 輸入時同步回原本的欄位（原欄位的即時預覽、自動增高都會跟著動）
    ta.addEventListener('input', () => {
        orig.value = ta.value;
        orig.dispatchEvent(new Event('input', { bubbles: true }));
    });
    el.querySelector('button').onclick = closeTextareaFull;

    // 手機鍵盤跳出時，編輯區高度跟著縮，底部不會被鍵盤蓋住
    const vv = window.visualViewport;
    const fit = () => {
        const h = (vv ? vv.height : window.innerHeight) - top;
        el.style.height = Math.max(160, h) + 'px';
    };
    fit();
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

    taFull = { el, ta, orig, vv, fit };
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
}

function closeTextareaFull() {
    if (!taFull) return;
    const { el, ta, orig, vv, fit } = taFull;
    taFull = null;
    orig.value = ta.value;
    orig.dispatchEvent(new Event('input', { bubbles: true }));
    orig.dispatchEvent(new Event('change', { bubbles: true }));   // 有綁 onchange 的欄位（例如 System Prompt）才會儲存
    if (vv) { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); }
    ta.blur();
    el.remove();
}

(function setupTextareaExpand() {
    const scan = (node) => {
        if (!node || node.nodeType !== 1) return;
        if (node.tagName === 'TEXTAREA') enhanceTextarea(node);
        if (node.querySelectorAll) node.querySelectorAll('textarea').forEach(enhanceTextarea);
    };
    scan(document.body);
    new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true });
})();
