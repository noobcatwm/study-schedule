// tasks / vocabBanks 已由 config-state.js 載入，這裡只載入其餘設定
capacities = JSON.parse(localStorage.getItem(DB_CAPS) || '[5,5,5,5,5,5,5]');
recentColors = JSON.parse(localStorage.getItem(DB_COLORS) || '["#7d9d98", "#d0a977", "#a99bb8"]');
quickPresets = [];
try { quickPresets = JSON.parse(storeGetItem(DB_PRESETS) || '[]'); } catch (e) { quickPresets = []; }
if (!Array.isArray(quickPresets)) quickPresets = [];
let selectedDateStr = "";

let currentWorkingTask = null; // 當前操作的任務
let activeVocabSession = { words: [], unlearnedNext: [], currentIndex: 0, vocabFont: 'default', taskId: null };
let currentManagingGroupId = null; // 進階設定目前管理的單字組
let currentWorkingBankId = null;
let reviewTask = null;
let justCompletedId = null;  // 剛打勾完成的任務，讓它播放完成動畫

// 畫面切換：today(今天) / calendar(日曆) / vocab(單字)
let currentView = 'today';
let calendarInitScrolled = false;
let addTaskOrigin = 'day';   // 新增計畫是從哪裡開的：'day'(日期視窗) | 'today'(今天畫面)
let lastRenderedDate = '';   // 上次渲染「今天」時的日期，跨日回到 App 時用來判斷要不要重畫

function doubleFind(arg1, arg2 = null) {
    const vocabGroups = vocabBanks; // 一律使用全域記憶體資料，修改後呼叫 saveVocabBanks() 存檔

    // 狀況 1：如果只傳了一個參數（代表這是一個孤立的 bankId，用來相容舊 task）
    if (arg2 === null) {
        const targetBankId = arg1;
        for (const group of vocabGroups) {
            const foundUnit = (group.units || []).find(u => u.id === targetBankId);
            if (foundUnit) {
                return foundUnit; // 直接回傳該單字庫物件，行為跟原本的 .find() 完全一模一樣！
            }
        }
        return null; // 找不到就回傳 null
    }

    // 狀況 2：傳了兩個參數（標準的 groupId + unitId 雙層尋找）
    const groupId = arg1;
    const unitId = arg2;

    const targetGroup = vocabGroups.find(g => g.groupId === groupId);
    if (!targetGroup) return null;

    const targetUnit = (targetGroup.units || []).find(u => u.id === unitId);
    return targetUnit || null;
}

// 萬能雙層推入工具：根據新單元的 groupId 自動歸類或建立新群組
function doublePush(vocabGroups, newUnit) {
    // 確保有傳入 groupId
    const gId = newUnit.groupId;
    if (!gId) {
        console.error("doublePush 失敗：newUnit 缺少 groupId", newUnit);
        return vocabGroups; // 原封不動回傳
    }

    // 1. 尋找有沒有這個 groupId 的群組
    let targetGroup = vocabGroups.find(g => g.groupId === gId);

    if (targetGroup) {
        // 找到了：直接推入該群組的 units 陣列
        if (!targetGroup.units) {
            targetGroup.units = [];
        }
        targetGroup.units.push(newUnit);
    } else {
        // 找不到：建立新群組，並把單元塞進去
        const newGroup = {
            groupId: gId,
            groupName: newUnit.groupName || '未命名群組',
            units: [newUnit]
        };
        vocabGroups.push(newGroup);
    }

    // 回傳更新後的雙層陣列（方便呼叫端直接拿去存檔）
    return vocabGroups;
}

function findUnitByName(unitName) {
    for (const group of vocabBanks) {
        const unit = (group.units || []).find(u => u.name === unitName);
        if (unit) return unit;
    }
    return null;
}

function ensureUpgradedWords(wordsInput) {
  if (!Array.isArray(wordsInput)) return [];
  return wordsInput.map(item => normalizeWordEntry(item));
}

// 'YYYY-MM-DD' → 本地時區 00:00（new Date('YYYY-MM-DD') 會被當成 UTC，在部分時區差一天）
function parseDateStr(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
}

function formatDate(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function renderCapacities() {
    const days = ['日', '一', '二', '三', '四', '五', '六'];
    const row = document.getElementById('capacity-row');
    row.innerHTML = days.map((day, idx) => `
    <div class="capacity-col">
        <span class="capacity-label">${day}</span>
        <input type="number" min="0" step="any" value="${capacities[idx]}" onchange="updateCapacity(${idx}, this.value, this)">
    </div>
    `).join('');
}

function updateCapacity(index, val, inputEl) {
    const n = parseFloat(val);
    capacities[index] = (Number.isFinite(n) && n >= 0) ? Math.round(n * 100) / 100 : 0;
    localStorage.setItem(DB_CAPS, JSON.stringify(capacities));
    if (inputEl) inputEl.value = capacities[index];   // 填了負數或亂碼時，把格子改回實際生效的值
    // 日曆的熱度圖、懶惰填充預覽、今天畫面的「今日上限」、開著的日期視窗都要馬上跟著變
    saveAndRefresh();
}

function renderRecentColors() {
    const container = document.getElementById('recent-colors');
    container.innerHTML = recentColors.map(color => `
    <div class="color-swatch" style="background-color: ${color}" onclick="selectColor('${color}')"></div>
    `).join('');
}

function selectColor(color) { document.getElementById('task-color').value = color; }

function addRecentColor(color) {
    if (!recentColors.includes(color)) {
    recentColors.unshift(color);
    if (recentColors.length > 5) recentColors.pop();
    localStorage.setItem(DB_COLORS, JSON.stringify(recentColors));
    renderRecentColors();
    }
}

// 更新考試倒數計時橫幅
function updateExamCountdown() {
    const banner = document.getElementById('countdown-banner');
    const todayStr = todayString();
    
    // 找出未來最近的一場考試
    let upcomingExams = tasks.filter(t => t.type === 'exam' && t.dueDate >= todayStr)
                            .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
                            
    if (upcomingExams.length === 0) {
    banner.className = 'exam-countdown-banner empty';
    banner.innerHTML = '<span>尚無近期考試</span>';
    return;
    }
    
    let nextExam = upcomingExams[0];
    let examDate = parseDateStr(nextExam.dueDate);
    let today = parseDateStr(todayString());
    
    let diffTime = examDate - today;
    let diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
    
    banner.className = 'exam-countdown-banner' + (diffDays <= 3 ? ' urgent' : '');
    if (diffDays === 0) {
    banner.innerHTML = `<span>[倒數] ${escapeHtml(nextExam.title)} 就在今天！</span><span>考試加油！</span>`;
    } else {
    banner.innerHTML = `<span>[倒數] ${escapeHtml(nextExam.title)}</span><span>還有 ${diffDays} 天 (${nextExam.dueDate})</span>`;
    }
}

// 日曆往前、往後顯示到幾個月（相對本月的月份偏移）。滑到接近盡頭時自動接上更多，所以沒有上限。
let calMonthStart = -1;
let calMonthEnd = 11;
const CAL_CHUNK = 6;   // 每次補幾個月

// 多選模式的狀態（要放在最前面：renderCalendar 一開始就會用到）
let selectMode = false;
const selectedDates = new Set();    // 選取的日期（YYYY-MM-DD）
let selectIncludeExams = false;     // 批量操作要不要包含重大考試

function calendarContext() {
    const todayStr = todayString();
    const today = parseDateStr(todayStr);
    return {
        today: today,
        todayStr: todayStr,
        heatOn: isHeatOn(),              // 負荷熱度圖
        lazyPreview: (() => { try { return getLazyPreview(); } catch (e) { console.error(e); return new Map(); } })(),   // 懶惰填充：今天之後七天預計填充的計畫
        fsrsCounts: (() => { try { return (typeof getFsrsCalendarCounts === 'function') ? getFsrsCalendarCounts() : new Map(); } catch (e) { console.error(e); return new Map(); } })()   // 單字複習：每天預計幾個
    };
}

// 產生 fromOffset ~ toOffset（含）這幾個月的月份標題與日期格子
function buildCalendarMonths(fromOffset, toOffset, ctx) {
    const frag = document.createDocumentFragment();
    const { today, todayStr, heatOn, lazyPreview, fsrsCounts } = ctx;
    for (let m = fromOffset; m <= toOffset; m++) {
    let currentMonth = new Date(today.getFullYear(), today.getMonth() + m, 1);
    let year = currentMonth.getFullYear();
    let month = currentMonth.getMonth();
    
    const monthTitle = document.createElement('div');
    monthTitle.className = 'month-divider';
    monthTitle.innerText = `${year}年 ${month + 1}月`;
    frag.appendChild(monthTitle);
    
    let firstDayIndex = new Date(year, month, 1).getDay();
    let daysInMonth = new Date(year, month + 1, 0).getDate();
    
    for (let i = 0; i < firstDayIndex; i++) frag.appendChild(document.createElement('div'));
    
    for (let d = 1; d <= daysInMonth; d++) {
        let dateObj = new Date(year, month, d);
        dateObj.setHours(0,0,0,0);
        let dateStr = formatDate(dateObj);
        
        let cell = document.createElement('div');
        cell.className = 'day-cell';
        if (dateObj.getDay() === 6) cell.classList.add('week-last');
        if (d === daysInMonth) cell.classList.add('month-end');
        cell.setAttribute('data-date', dateStr);
        
        // 判斷是否為過去日期
        if (dateObj < today) {
        cell.classList.add('past-day');
        }
        
        if (dateStr === todayStr) {
        cell.classList.add('today');
        }
        
        let dayTasks = tasks.filter(t => t.dueDate === dateStr);
        if (dayTasks.some(t => t.type === 'exam')) {
        cell.classList.add('exam-day');
        }
        
        // 判斷當天是否所有任務皆已完成
        if (dateStr === todayStr && (dayTasks.length === 0 || dayTasks.every(t => t.isCompleted))) {
        cell.classList.add('all-completed');
        }
        
        // 同一個群組（groupId）的計畫，同一天最多只顯示一個點
        const seenGroupIds = new Set();
        let dotsHtml = dayTasks.filter(t => t.type !== 'exam').filter(t => {
            if (!t.groupId) return true;
            if (seenGroupIds.has(t.groupId)) return false;
            seenGroupIds.add(t.groupId);
            return true;
        }).map(t => 
        `<div class="dot" style="background-color: ${t.color}"></div>`
        ).join('');

        // 預計填充（尚未排入）：空心圓點，同一系列同一天也只顯示一個
        dotsHtml += (lazyPreview.get(dateStr) || []).filter(t => {
            if (!t.groupId) return true;
            if (seenGroupIds.has(t.groupId)) return false;
            seenGroupIds.add(t.groupId);
            return true;
        }).map(t => `<div class="dot hollow" style="border-color: ${t.color}"></div>`).join('');
        
        // 負荷熱度圖：今天起每天的「剩餘負荷 / 當天上限」。底色越深越滿，超過上限會有一圈警示光。
        // 今天之後七天會把懶惰填充預計排入的計畫一起算進去，看得出會不會擠在一起、哪天有空。
        let heatHtml = '';
        if (heatOn && dateObj >= today) {
            const previewLoad = (lazyPreview.get(dateStr) || []).reduce((s, t) => s + (t.weight || 0), 0);
            const load = getDailyLoad(dateStr) + previewLoad;
            const cap = capacities[dateObj.getDay()];
            const ratio = cap > 0 ? load / cap : (load > LOAD_EPS ? 2 : 0);
            if (load > LOAD_EPS) {
                const over = ratio > 1 + 1e-9;
                cell.classList.add('has-heat');
                cell.style.setProperty('--heat', Math.min(ratio, 1).toFixed(2));
                if (over) cell.classList.add('heat-over');
                heatHtml = `<div class="heat-bar${over ? ' over' : ''}"><i style="width:${Math.min(100, Math.round(ratio * 100))}%"></i></div>`;
            }
        }

        const fsrsN = (dateObj >= today) ? (fsrsCounts.get(dateStr) || 0) : 0;
        const fsrsHtml = fsrsN > 0 ? `<div class="fsrs-badge" title="單字複習 ${fsrsN} 個">${fsrsN}字</div>` : '';
        cell.innerHTML = `<div class="day-num">${d}</div><div class="dots-container">${dotsHtml}</div>${heatHtml}${fsrsHtml}`;
        if (selectMode && selectedDates.has(dateStr)) cell.classList.add('selected');
        cell.onclick = () => onCalendarCellClick(dateStr);
        frag.appendChild(cell);
    }
    }
    return frag;
}

function renderCalendar() {
    updateExamCountdown();
    const grid = document.getElementById('calendar-grid');
    grid.innerHTML = '';
    grid.appendChild(buildCalendarMonths(calMonthStart, calMonthEnd, calendarContext()));
    updateSelectionBar();
}

// 無限捲動：接近最下面就往後補月份；接近最上面就往前補月份（補完要把捲動位置往下推，畫面才不會跳）
function extendCalendarIfNeeded() {
    const sc = document.getElementById('calendar-scroll');
    const grid = document.getElementById('calendar-grid');
    if (!sc || !grid || !sc.clientHeight) return;   // 日曆畫面隱藏時量不到高度

    if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 800) {
        const from = calMonthEnd + 1;
        calMonthEnd += CAL_CHUNK;
        grid.appendChild(buildCalendarMonths(from, calMonthEnd, calendarContext()));
    }
    if (sc.scrollTop < 400) {
        const to = calMonthStart - 1;
        calMonthStart -= CAL_CHUNK;
        const frag = buildCalendarMonths(calMonthStart, to, calendarContext());
        const h0 = sc.scrollHeight, t0 = sc.scrollTop;
        grid.insertBefore(frag, grid.firstChild);
        sc.scrollTop = t0 + (sc.scrollHeight - h0);
    }
}

(function setupCalendarInfiniteScroll() {
    const sc = document.getElementById('calendar-scroll');
    if (!sc) return;
    let ticking = false;
    sc.addEventListener('scroll', () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => { ticking = false; extendCalendarIfNeeded(); });
    }, { passive: true });
})();


// ==========================================
// 日曆多選（批量操作）
//   點格子 = 選取 / 取消；長按後拖曳（滑鼠則直接拖曳）= 連續選取或取消；
//   「含重大考試」決定考試任務要不要一起算；動作：標記完成、移動日期、刪除。
// ==========================================
let selSuppressClickUntil = 0;
let selDrag = null;   // { mode: 'add' | 'remove', lastDate, x, y }
let selLongPress = null;

function getSelectedTasks() {
    return tasks.filter(t => selectedDates.has(t.dueDate) && (selectIncludeExams || t.type !== 'exam'));
}

function updateSelectionBar() {
    const bar = document.getElementById('select-bar');
    const btn = document.getElementById('cal-select-btn');
    const hint = document.getElementById('cal-select-hint');
    if (!bar) return;
    bar.classList.toggle('show', selectMode);
    if (btn) btn.classList.toggle('on', selectMode);
    if (hint) hint.textContent = selectMode ? '點選日期，或長按後拖曳連續選取' : '';
    document.body.classList.toggle('select-mode', selectMode);
    if (!selectMode) return;

    const picked = getSelectedTasks();
    const countEl = document.getElementById('sb-count');
    if (countEl) countEl.textContent = `已選 ${selectedDates.size} 天・${picked.length} 個任務`;
    const tgl = document.getElementById('sb-exam-tgl');
    if (tgl) { tgl.classList.toggle('on', selectIncludeExams); tgl.setAttribute('aria-checked', selectIncludeExams ? 'true' : 'false'); }
    ['sb-complete', 'sb-move', 'sb-delete'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.disabled = picked.length === 0; el.style.opacity = picked.length === 0 ? '.4' : ''; }
    });
}

function toggleCalendarSelectMode(force) {
    selectMode = (typeof force === 'boolean') ? force : !selectMode;
    if (!selectMode) selectedDates.clear();
    document.querySelectorAll('#calendar-grid .day-cell.selected').forEach(c => { if (!selectMode) c.classList.remove('selected'); });
    updateSelectionBar();
}

function clearCalendarSelection() {
    selectedDates.clear();
    document.querySelectorAll('#calendar-grid .day-cell.selected').forEach(c => c.classList.remove('selected'));
    updateSelectionBar();
}

function toggleSelectExams() {
    selectIncludeExams = !selectIncludeExams;
    updateSelectionBar();
}

function setDateSelected(dateStr, on) {
    if (on) selectedDates.add(dateStr); else selectedDates.delete(dateStr);
    const cell = document.querySelector(`#calendar-grid .day-cell[data-date="${dateStr}"]`);
    if (cell) cell.classList.toggle('selected', on);
}

function onCalendarCellClick(dateStr) {
    if (!selectMode) return openDayModal(dateStr);
    if (Date.now() < selSuppressClickUntil) return;   // 剛拖曳完，不要再當成點擊
    setDateSelected(dateStr, !selectedDates.has(dateStr));
    updateSelectionBar();
}

// ----- 拖曳連續選取 -----
function calCellFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    return el ? el.closest('#calendar-grid .day-cell') : null;
}

// 從上次碰到的日期到現在這格之間的所有格子都套用同樣的動作（手指滑太快也不會漏格）
function selDragApply(cell) {
    if (!selDrag || !cell) return;
    const cells = Array.from(document.querySelectorAll('#calendar-grid .day-cell'));
    const idx = cells.indexOf(cell);
    if (idx < 0) return;
    let last = cells.findIndex(c => c.dataset.date === selDrag.lastDate);
    if (last < 0) last = idx;
    const lo = Math.min(last, idx), hi = Math.max(last, idx);
    for (let i = lo; i <= hi; i++) setDateSelected(cells[i].dataset.date, selDrag.mode === 'add');
    selDrag.lastDate = cell.dataset.date;
    updateSelectionBar();
}

function selDragStart(cell, x, y) {
    if (!cell) return;
    selDrag = { mode: selectedDates.has(cell.dataset.date) ? 'remove' : 'add', lastDate: cell.dataset.date, x: x, y: y };
    selDragApply(cell);
    selDragAutoScroll();
}

function selDragEnd() {
    clearTimeout(selLongPress);
    selLongPress = null;
    if (selDrag) selSuppressClickUntil = Date.now() + 450;
    selDrag = null;
}

// 拖到日曆上下緣時自動捲動，並持續套用到手指下方的格子
function selDragAutoScroll() {
    const sc = document.getElementById('calendar-scroll');
    const tick = () => {
        if (!selDrag || !sc) return;
        const r = sc.getBoundingClientRect();
        let dy = 0;
        if (selDrag.y < r.top + 50) dy = -Math.ceil((r.top + 50 - selDrag.y) / 6);
        else if (selDrag.y > r.bottom - 50) dy = Math.ceil((selDrag.y - (r.bottom - 50)) / 6);
        if (dy) {
            sc.scrollTop += dy;
            selDragApply(calCellFromPoint(selDrag.x, selDrag.y));
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

(function setupCalendarSelection() {
    const grid = document.getElementById('calendar-grid');
    if (!grid) return;
    let startX = 0, startY = 0;

    // 觸控：長按約 0.3 秒才開始拖曳選取，之前移動超過一點點就當成一般捲動
    grid.addEventListener('touchstart', (e) => {
        if (!selectMode || e.touches.length !== 1) return;
        const t = e.touches[0];
        startX = t.clientX; startY = t.clientY;
        const cell = calCellFromPoint(t.clientX, t.clientY);
        clearTimeout(selLongPress);
        selLongPress = setTimeout(() => { selLongPress = null; selDragStart(cell, startX, startY); }, 300);
    }, { passive: true });

    grid.addEventListener('touchmove', (e) => {
        if (!selectMode) return;
        const t = e.touches[0];
        if (!selDrag) {
            if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) { clearTimeout(selLongPress); selLongPress = null; }
            return;
        }
        e.preventDefault();   // 拖曳選取中，不要讓畫面跟著捲動
        selDrag.x = t.clientX; selDrag.y = t.clientY;
        selDragApply(calCellFromPoint(t.clientX, t.clientY));
    }, { passive: false });

    grid.addEventListener('touchend', selDragEnd);
    grid.addEventListener('touchcancel', selDragEnd);

    // 滑鼠：按住格子後移到別格就開始連續選取
    let mouseStartCell = null;
    grid.addEventListener('mousedown', (e) => {
        if (!selectMode || e.button !== 0) return;
        mouseStartCell = e.target.closest('.day-cell');
    });
    grid.addEventListener('mousemove', (e) => {
        if (!selectMode || !(e.buttons & 1) || !mouseStartCell) return;
        const cell = e.target.closest('.day-cell');
        if (!cell) return;
        if (!selDrag) {
            if (cell === mouseStartCell) return;
            selDragStart(mouseStartCell, e.clientX, e.clientY);
        }
        selDrag.x = e.clientX; selDrag.y = e.clientY;
        selDragApply(cell);
    });
    document.addEventListener('mouseup', () => { mouseStartCell = null; if (selDrag) selDragEnd(); });
})();

// ----- 批量動作 -----
function selectedComplete() {
    const picked = getSelectedTasks();
    // 輔助記憶（背單字）的計畫要透過「開始」的流程完成，批量標記會略過
    const targets = picked.filter(t => !t.enableVocab && !t.isCompleted);
    const skippedVocab = picked.filter(t => t.enableVocab && !t.isCompleted).length;
    if (targets.length === 0) {
        return alert(skippedVocab > 0 ? `選到的未完成計畫都是背單字的計畫（${skippedVocab} 個），請從「開始」完成它們。` : '沒有需要標記完成的任務。');
    }
    targets.forEach(t => { t.isCompleted = true; });
    clearCalendarSelection();
    saveAndRefresh();
    if (skippedVocab > 0) alert(`已標記 ${targets.length} 個任務完成；另有 ${skippedVocab} 個背單字的計畫已略過。`);
}

function selectedMove() {
    const picked = getSelectedTasks();
    if (picked.length === 0) return;
    const input = prompt(`要把選取的 ${picked.length} 個任務移動幾天？\n正數往後、負數往前（例如 1、-2）`, '1');
    if (input === null) return;
    const n = parseInt(input, 10);
    if (!Number.isFinite(n) || n === 0) return alert('請輸入不是 0 的整數。');
    picked.forEach(t => { t.dueDate = addDaysStr(t.dueDate, n); });
    clearCalendarSelection();
    saveAndRefresh();
}

async function selectedDelete() {
    const picked = getSelectedTasks();
    if (picked.length === 0) return;
    if (!(await swipeConfirm(`要刪除選取的 ${picked.length} 個任務嗎？刪除後無法復原。`, { title: '刪除任務', label: '往右滑動刪除', danger: true }))) return;
    const ids = new Set(picked.map(t => t.id));
    tasks = tasks.filter(t => !ids.has(t.id));
    clearCalendarSelection();
    saveAndRefresh();
}

// ---------- 使用說明（多頁） ----------
function showHelpPage(name) {
    document.querySelectorAll('#help-modal .help-page').forEach(p => p.classList.toggle('active', p.dataset.page === name));
    document.querySelectorAll('#help-tabs .help-tab').forEach(t => {
        const on = t.dataset.page === name;
        t.classList.toggle('active', on);
        if (on) t.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
    const content = document.querySelector('#help-modal .modal-content');
    if (content) content.scrollTop = 0;
    if (name === 'releases' && typeof renderReleaseNotes === 'function') renderReleaseNotes();
}

function openHelp() {
    showHelpPage('start');
    openModal('help-modal');
}

function openModal(modalId) {
    const el = document.getElementById(modalId);
    el.classList.remove('closing');
    el.classList.add('active');
}
function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el.classList.contains('active') || el.classList.contains('closing')) return;
    if (document.body.classList.contains('no-anim')) { el.classList.remove('active'); return; }
    el.classList.add('closing');
    // 退場期間若又被重新開啟（openModal 會移除 closing），就不要關掉
    setTimeout(() => { if (el.classList.contains('closing')) el.classList.remove('active', 'closing'); }, 180);
}

function openDayModal(dateStr) {
    selectedDateStr = dateStr;
    document.getElementById('day-modal-title').innerText = dateStr;
    staggerIn(document.getElementById('task-list'));
    renderTaskList(dateStr);
    openModal('day-modal');
}

// ---------- 快捷選擇 ----------
function savePresets() {
    storeSetItem(DB_PRESETS, JSON.stringify(quickPresets));
}

function renderPresetSelect(selectedId = '') {
    const sel = document.getElementById('preset-select');
    sel.innerHTML = '<option value="">— 不使用 —</option>' + quickPresets.map(p =>
        `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`
    ).join('');
    sel.value = selectedId;
    document.getElementById('preset-delete-btn').classList.toggle('hidden', !selectedId);
}

// 選擇快捷選擇：自動填入「任務類型」、「計畫名稱」與「主題標籤顏色」
// fillTitle 為 false 時不動計畫名稱（新增快捷選擇後使用，避免蓋掉使用者已輸入的名稱）
function applyPreset(fillTitle = true) {
    const id = document.getElementById('preset-select').value;
    document.getElementById('preset-delete-btn').classList.toggle('hidden', !id);
    const p = quickPresets.find(x => x.id === id);
    if (!p) return;
    if (!editingTarget) document.getElementById('task-type').value = p.type || 'study';   // 編輯時任務類型不能改
    document.getElementById('task-color').value = p.color;
    if (fillTitle) document.getElementById('task-title').value = p.name;
    toggleFormFields();
}

// 新增快捷選擇：類別名稱 + 標籤顏色；任務類型取用表單當下選的類型
function addPreset() {
    const nameInput = document.getElementById('preset-name');
    const name = nameInput.value.trim();
    if (!name) return alert('請輸入類別名稱');
    const color = document.getElementById('preset-color').value;
    const type = document.getElementById('task-type').value;
    const preset = { id: Date.now().toString(), name: name, color: color, type: type };
    quickPresets.push(preset);
    savePresets();
    nameInput.value = '';
    renderPresetSelect(preset.id);
    applyPreset(false);
}

function deletePreset() {
    const id = document.getElementById('preset-select').value;
    const p = quickPresets.find(x => x.id === id);
    if (!p || !confirm(`確定要刪除快捷選擇「${p.name}」嗎？`)) return;
    quickPresets = quickPresets.filter(x => x.id !== id);
    savePresets();
    renderPresetSelect('');
}

// 編輯中的目標：null = 新增計畫；{ kind: 'task', id } = 編輯單一計畫；{ kind: 'series', groupId, initialInterval } = 編輯週期計畫（在進階工具裡）
let editingTarget = null;
let addFormFromEdit = false;   // 表單裡還留著編輯時填入的值，下次開新增要還原
const INTERVAL_HINT_ADD = '相鄰單元的間隔，可以填小數（0.5 = 一天排兩個單元）或 0（同一天全部排入）。';
const INTERVAL_HINT_EDIT = '只影響還沒開始的單元（日期在今天之後、還沒完成），已經開始的不動：它們會依新間隔重新排（最早從明天）。可以填小數或 0。';

// 讀取「預估負荷」：可以是小數或 0；空白或負數當作 0
function readWeightInput() {
    const n = parseFloat(document.getElementById('task-weight').value);
    return (Number.isFinite(n) && n >= 0) ? Math.round(n * 100) / 100 : 0;
}

// 新增與編輯共用同一個表單：編輯時換標題與按鈕文字、鎖住任務類型、藏起編輯用不到的欄位
function setAddModalMode(editing) {
    document.getElementById('add-modal-title').innerText = editing ? '編輯計畫' : '新增計畫';
    document.getElementById('add-confirm-btn').innerText = editing ? '儲存變更' : '確認新增';
    document.getElementById('task-type').disabled = editing;
    const kind = (editing && editingTarget) ? editingTarget.kind : '';
    const isSeries = kind === 'series';
    const isUnitPlan = kind === 'unitplan';   // 從單字庫的單元建立單獨計畫：只有名稱、負荷、顏色
    const hideExtra = isSeries || isUnitPlan;
    document.getElementById('periodic-units-row').style.display = hideExtra ? 'none' : 'flex';
    document.getElementById('periodic-lazy-box').style.display = hideExtra ? 'none' : '';
    document.getElementById('periodic-interval-box').style.display = isUnitPlan ? 'none' : '';
    document.getElementById('interval-hint').innerText = isSeries ? INTERVAL_HINT_EDIT : INTERVAL_HINT_ADD;
    if (isUnitPlan) {
        document.getElementById('add-modal-title').innerText = '建立單元計畫';
        document.getElementById('add-confirm-btn').innerText = '建立計畫';
    }
}

// 從編輯模式回到新增時，把欄位還原成預設值，避免殘留剛剛編輯的內容
function resetAddFormValues() {
    document.getElementById('task-weight').value = 1;
    document.getElementById('task-color').value = recentColors[0] || '#7d9d98';
    document.getElementById('task-interval').value = 2;
    document.getElementById('task-start-unit').value = 1;
    document.getElementById('task-units').value = 5;
    document.getElementById('exam-duration').value = 1;
    document.getElementById('enable-lazy').checked = false;
}

function openAddTaskModal(origin = 'day') {
    editingTarget = null;
    addTaskOrigin = origin;
    // 從「今天」畫面新增時，沒有經過日期視窗，日期要自己指定為今天
    if (origin === 'today') selectedDateStr = todayString();
    closeModal('day-modal');
    setAddModalMode(false);
    if (addFormFromEdit) { resetAddFormValues(); addFormFromEdit = false; }
    document.getElementById('task-type').value = 'study';
    document.getElementById('task-title').value = '';
    document.getElementById('preset-name').value = '';
    renderPresetSelect('');
    toggleFormFields();
    openModal('add-modal');
}

// 從單字庫的單元建立「只有這一個單元」的學習計畫（一個任務）。版面與新增計畫相同。學完之後單字會自動進入 FSRS 複習。
function openUnitPlanModal(unitId) {
    const unit = doubleFind(unitId);
    if (!unit) return;
    const hasPlan = tasks.some(t => (t.type === 'periodic' || t.type === 'unitplan') && t.vocabBankId === unitId);
    if (hasPlan && !confirm(`單元「${unit.name}」已經有學習計畫了，還要再建立一個嗎？`)) return;

    addTaskOrigin = 'vocab';
    editingTarget = { kind: 'unitplan', unitId: unitId };
    addFormFromEdit = true;
    selectedDateStr = todayString();
    closeModal('vocab-units-modal');   // 單字庫的單元視窗在畫面上層，先收起來，建立完再打開
    setAddModalMode(true);
    renderPresetSelect('');
    document.getElementById('preset-name').value = '';
    document.getElementById('task-type').value = 'periodic';
    document.getElementById('task-title').value = unit.name || unit.title || '';
    document.getElementById('task-weight').value = 1;
    document.getElementById('task-color').value = recentColors[0] || '#7d9d98';
    toggleFormFields();
    openModal('add-modal');
}

// 儲存：為單一單元建立學習計畫（一個任務，從今天起找有空的日子）
function saveUnitPlan(title, weight, color) {
    const unitId = editingTarget.unitId;
    const unit = doubleFind(unitId);
    if (!unit) { editingTarget = null; closeModal('add-modal'); return; }
    addRecentColor(color);

    const ds = findAvailableDate(parseDateStr(todayString()), weight, []);
    // 獨立計畫類型 'unitplan'：不屬於任何週期系列，所以不會出現在「週期計畫管理」
    const t = makePlanTask(
        { groupId: null, groupName: title, color: color, weight: weight, enableVocab: true, interval: 0 },
        { title: title, vocabBankId: unitId }, ds);
    t.type = 'unitplan';
    delete t.groupId;
    delete t.groupName;
    tasks.push(t);

    editingTarget = null;
    closeModal('add-modal');
    saveAndRefresh();
    alert(`已為「${title}」建立學習計畫（${ds}）。學完之後，單字會自動進入 FSRS 複習排程。`);
    if (typeof openVocabUnitsModal === 'function' && currentSelectedGroupId) openVocabUnitsModal(currentSelectedGroupId);
}

// 編輯一般讀書或考試計畫（版面與新增相同）。週期計畫要到「進階工具」編輯。
function openEditTask(id) {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    addTaskOrigin = document.getElementById('day-modal').classList.contains('active') ? 'day' : 'today';
    editingTarget = { kind: 'task', id: id };
    addFormFromEdit = true;
    closeModal('day-modal');
    setAddModalMode(true);
    renderPresetSelect('');
    document.getElementById('preset-name').value = '';
    document.getElementById('task-type').value = t.type;
    document.getElementById('task-title').value = t.title;
    document.getElementById('task-weight').value = fmtLoad(t.weight);
    if (t.type !== 'exam' && /^#[0-9a-fA-F]{6}$/.test(t.color || '')) document.getElementById('task-color').value = t.color;
    toggleFormFields();
    openModal('add-modal');
}

// 編輯整個週期計畫系列（進階工具 > 週期計畫管理）
function openEditSeries(groupId) {
    const series = lazySeries.find(x => x.groupId === groupId);
    const list = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    const sample = series || list.find(t => !t.isCompleted) || list[0];
    if (!sample) return;
    const interval = getGroupIntervalValue(groupId);
    addTaskOrigin = 'tools';
    editingTarget = { kind: 'series', groupId: groupId, initialInterval: interval };
    addFormFromEdit = true;
    setAddModalMode(true);
    renderPresetSelect('');
    document.getElementById('preset-name').value = '';
    document.getElementById('task-type').value = 'periodic';
    document.getElementById('task-title').value = sample.groupName || '';
    document.getElementById('task-weight').value = fmtLoad(sample.weight);
    document.getElementById('task-interval').value = interval;
    if (/^#[0-9a-fA-F]{6}$/.test(sample.color || '')) document.getElementById('task-color').value = sample.color;
    toggleFormFields();
    openModal('add-modal');
}

// 儲存編輯
function saveEditedPlan() {
    const title = document.getElementById('task-title').value.trim();
    const weight = readWeightInput();
    const color = document.getElementById('task-color').value;
    if (!title) return alert('請輸入名稱');

    if (editingTarget.kind === 'unitplan') return saveUnitPlan(title, weight, color);

    if (editingTarget.kind === 'task') {
        const t = tasks.find(x => x.id === editingTarget.id);
        if (t) {
            t.title = title;
            if (t.type !== 'exam') {
                t.weight = weight;
                t.color = color;
                addRecentColor(color);
            }
        }
        editingTarget = null;
        closeModal('add-modal');
        saveAndRefresh();
        if (addTaskOrigin === 'day') openDayModal(selectedDateStr);
        return;
    }

    // 週期計畫系列
    const groupId = editingTarget.groupId;
    const series = lazySeries.find(x => x.groupId === groupId);
    const groupTasks = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    const sample = series || groupTasks[0];
    if (!sample) { editingTarget = null; closeModal('add-modal'); return; }

    const iv = parseFloat(document.getElementById('task-interval').value);
    if (!Number.isFinite(iv) || iv < 0) return alert('生成間隔要是 0 或正數。');
    if (series && weight > Math.max(...capacities) + LOAD_EPS) {
        return alert('預估負荷比每週任何一天的負荷上限都大，懶惰填充永遠排不進去。請調高每日負荷上限，或降低預估負荷。');
    }

    // 名稱：系列名稱與每個單元標題的前綴一起換（單字庫裡的單元名稱不動）
    const oldName = sample.groupName || '';
    if (title !== oldName) {
        const prefix = oldName + ' ';
        const rename = (str) => (oldName && String(str) === oldName) ? title
            : (oldName && String(str).startsWith(prefix)) ? title + ' ' + String(str).slice(prefix.length) : str;   // 單元計畫的標題就等於計畫名稱
        groupTasks.forEach(t => { t.groupName = title; t.title = rename(t.title); });
        if (series) {
            series.groupName = title;
            series.units.forEach(u => { u.title = rename(u.title); });
        }
    }

    // 顏色：全部套用；負荷：只改還沒完成的（已完成的不動）；懶惰填充還沒排入的部分也一起改
    groupTasks.forEach(t => {
        t.color = color;
        if (!t.isCompleted) t.weight = weight;
    });
    if (series) { series.color = color; series.weight = weight; }
    addRecentColor(color);

    // 生成間隔：有改才重排（用到上面已經更新的負荷）
    let note = '';
    if (Math.abs(iv - editingTarget.initialInterval) > 1e-9) note = applyGroupInterval(groupId, iv);

    editingTarget = null;
    closeModal('add-modal');
    saveAndRefresh();
    openToolsModal();
    if (note) alert(note);
}

function toggleFormFields() {
    const type = document.getElementById('task-type').value;
    const pFields = document.getElementById('periodic-fields');
    const eFields = document.getElementById('exam-fields');
    const wGroup = document.getElementById('weight-group');
    const cGroup = document.getElementById('color-group');
    const tLabel = document.getElementById('title-label');

    if (type === 'exam') {
    pFields.classList.add('hidden'); eFields.classList.remove('hidden');
    wGroup.classList.remove('hidden'); cGroup.classList.add('hidden');
    tLabel.innerText = "考試科目 / 名稱";
    } else if (type === 'periodic') {
    pFields.classList.remove('hidden'); eFields.classList.add('hidden');
    wGroup.classList.remove('hidden'); cGroup.classList.remove('hidden');
    tLabel.innerText = "主題名稱前綴 (例: 英文單字 Unit)";
    } else {
    pFields.classList.add('hidden'); eFields.classList.add('hidden');
    wGroup.classList.remove('hidden'); cGroup.classList.remove('hidden');
    tLabel.innerText = "讀書計畫名稱";
    }

    // 編輯考試：每個考試日是獨立的一筆，只能改名稱（沒有考試長度與負荷）
    if (editingTarget && type === 'exam') {
        eFields.classList.add('hidden');
        wGroup.classList.add('hidden');
    }
}

// 任務列表 HTML（日期視窗與「今天」畫面共用）；draggable 為 true 時才綁定長按拖曳（只有日期視窗能拖到別天）
// 目前展開中的合併計畫（key = 日期|groupId），重新渲染後維持展開
const expandedTaskGroups = new Set();

function toggleTaskGroup(el) {
    if (!el) return;
    const key = el.dataset.gkey;
    const open = !expandedTaskGroups.has(key);
    if (open) expandedTaskGroups.add(key); else expandedTaskGroups.delete(key);
    // 同一組可能同時出現在「今天」和日期視窗，一起切換
    document.querySelectorAll('.task-group').forEach(g => {
        if (g.dataset.gkey === key) g.classList.toggle('open', open);
    });
}

// 同一天、同一個系列（groupId）有兩個以上的計畫時，合併成一張卡，下方的箭頭可展開
// mergeAcrossDates：true 時同一系列不分日期全部合併成一張卡（「今天」畫面：逾期 + 今天）
function buildTaskItemsHtml(dayTasks, draggable, mergeAcrossDates = false) {
    const entries = [];
    const groupEntries = new Map();
    dayTasks.forEach(t => {
        if (!t.groupId) { entries.push({ items: [t] }); return; }
        const gk = mergeAcrossDates ? `*|${t.groupId}` : `${t.dueDate}|${t.groupId}`;   // 預設只合併同一天的同系列
        let g = groupEntries.get(gk);
        if (!g) { g = { groupId: t.groupId, items: [], key: gk }; groupEntries.set(gk, g); entries.push(g); }
        g.items.push(t);
    });
    if (mergeAcrossDates) {
        entries.forEach(e => { if (e.items.length > 1) e.items.sort((a, b) => a.dueDate.localeCompare(b.dueDate)); });
    }
    return entries.map((entry, i) => (
        entry.items.length < 2
            ? renderSingleTaskItem(entry.items[0], i, draggable)
            : renderTaskGroup(entry, i, draggable)
    )).join('');
}

function renderTaskGroup(entry, i, draggable) {
    const items = entry.items;
    const key = entry.key || `${items[0].dueDate}|${entry.groupId}`;
    const name = (items.find(t => t.groupName) || {}).groupName || items[0].title;
    const total = items.length;
    const done = items.filter(t => t.isCompleted).length;
    const allDone = done === total;
    const weightSum = items.reduce((s, t) => s + (Number(t.weight) || 0), 0);
    const overdueCount = items.filter(t => getOverdueDays(t) > 0).length;
    const overdueMeta = overdueCount > 0
        ? ` | <span style="color: var(--warning-orange); font-weight: bold;">含逾期 ${overdueCount} 個</span>`
        : '';
    const color = items[0].color;
    const open = expandedTaskGroups.has(key);
    const children = items.map((t, j) => renderSingleTaskItem(t, j, draggable)).join('');

    return `
    <div class="task-group ${open ? 'open' : ''} ${allDone ? 'all-done' : ''}" data-gkey="${escapeHtml(key)}" style="--i:${i}">
        <div class="task-item task-group-head ${allDone ? 'completed' : ''}" style="border-left-color: ${color}" onclick="toggleTaskGroup(this.closest('.task-group'))">
            <div class="task-info">
                <div class="task-title">${escapeHtml(name)}</div>
                <div class="task-meta">${total} 個計畫 | 已完成 ${done}/${total} | 負荷: ${fmtLoad(weightSum)}${overdueMeta}</div>
            </div>
        </div>
        <button class="task-group-toggle" style="border-left-color: ${color}" onclick="toggleTaskGroup(this.closest('.task-group'))" aria-label="展開或收合"><span>▾</span></button>
        <div class="task-group-body">${children}</div>
    </div>
    `;
}

function renderSingleTaskItem(t, i, draggable) {
    let badge = t.type === 'exam' ? '[警戒] 考試' : (t.type === 'unitplan' ? '[單字學習]' : (t.type === 'periodic' ? ((t.stage || 1) > 1 ? `[階段 ${t.stage}]` : (t.enableVocab ? '[單字學習]' : '[計畫]')) : '[讀書]'));
    let colorStyle = t.type !== 'exam' ? t.color : 'var(--exam-red)';
    const dragAttrs = draggable
        ? `onmousedown="initDrag(event, '${t.id}')" ontouchstart="initDrag(event, '${t.id}')"`
        : '';

    // 進場動畫（stagger）會把透明度動畫成 1，播完移除後已完成的項目才瞬間變淡。
    // 已完成的項目直接不播進場動畫，一開始就是淡色；剛打勾的那一項保留完成動畫。
    const noEnterAnim = (t.isCompleted && t.id !== justCompletedId) ? ' animation: none;' : '';

    const overdueDays = getOverdueDays(t);
    const overdueTag = overdueDays > 0 ? ` | <span style="color: var(--warning-orange); font-weight: bold;">逾期 ${overdueDays} 天</span>` : '';

    return `
    <div class="task-item ${t.isCompleted ? 'completed' : ''} ${t.id === justCompletedId ? 'just-done' : ''}" style="--i:${i}; border-left-color: ${colorStyle};${noEnterAnim}" ${dragAttrs}>
        <div class="task-info">
        <div class="task-title">${escapeHtml(t.title)}</div>
        <div class="task-meta">${badge} | 負荷: ${fmtLoad(t.weight)}${overdueTag}</div>
        </div>
        <div class="task-actions">
        ${renderTaskButtons(t)}
        </div>
    </div>
    `;
}

function renderTaskList(dateStr) {
    const list = document.getElementById('task-list');
    const dayTasks = tasks.filter(t => t.dueDate === dateStr);
    const previewTasks = getLazyPreview().get(dateStr) || [];
    const fsrsN = (dateStr >= todayString() && typeof getFsrsCalendarCounts === 'function') ? (getFsrsCalendarCounts().get(dateStr) || 0) : 0;
    const fsrsNote = fsrsN > 0 ? `<div class="lazy-preview-note">單字複習：預計 ${fsrsN} 個單字（依每日上限與休息日估算）</div>` : '';

    if (dayTasks.length === 0 && previewTasks.length === 0) {
    list.innerHTML = fsrsNote + '<div style="color:var(--sub-text); text-align:center;">無排定計畫。</div>';
    return;
    }

    list.innerHTML = fsrsNote
        + (dayTasks.length > 0 ? buildTaskItemsHtml(dayTasks, true) : '')
        + renderLazyPreviewHtml(previewTasks, dayTasks.length);
}

// 懶惰填充的「預計填充」項目：虛線框，只能看、不能操作（當天才會真正排入）
function renderLazyPreviewHtml(previewTasks, startIndex = 0) {
    if (!previewTasks || previewTasks.length === 0) return '';
    const items = previewTasks.map((t, i) => `
    <div class="task-item lazy-preview" style="--i:${startIndex + i}; border-left-color: ${t.color}">
        <div class="task-info">
        <div class="task-title">${escapeHtml(t.title)}</div>
        <div class="task-meta">${t.enableVocab ? '[單字學習]' : '[計畫]'} | 負荷: ${fmtLoad(t.weight)} | 預計填充</div>
        </div>
    </div>`).join('');
    return `<div class="lazy-preview-note">預計填充（懶惰填充；還沒排入，到當天才會真正排入，負荷不夠會順延）</div>${items}`;
}

// 「今天」畫面：等同於原本在日曆點今天會看到的內容
// ---------- 逾期計畫 ----------
// 逾期 = 日期早於今天、還沒完成、而且不是考試
const DB_SHOW_OVERDUE = `showOverdue_${DB_VERSION}`;

// 「顯示逾期」開關（進階設定）：預設開啟；關閉時今天畫面與計畫列表都跟沒有逾期功能時一樣
function isShowOverdue() {
    return localStorage.getItem(DB_SHOW_OVERDUE) !== 'off';
}

function toggleShowOverdue() {
    localStorage.setItem(DB_SHOW_OVERDUE, isShowOverdue() ? 'off' : 'on');
    updateShowOverdueButton();
    saveAndRefresh();
}

function updateShowOverdueButton() {
    const btn = document.getElementById('show-overdue-btn');
    if (btn) {
        btn.textContent = isShowOverdue() ? '顯示逾期：開' : '顯示逾期：關';
        btn.classList.toggle('off', !isShowOverdue());
    }
}

function getOverdueDays(t, todayStr = todayString()) {
    if (!isShowOverdue()) return 0;
    if (t.isCompleted || t.type === 'exam' || !t.dueDate || t.dueDate >= todayStr) return 0;
    return Math.round((parseDateStr(todayStr) - parseDateStr(t.dueDate)) / 86400000);
}

function getOverdueTasks(todayStr = todayString()) {
    return tasks
        .filter(t => getOverdueDays(t, todayStr) > 0)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

async function moveOverdueToToday() {
    const todayStr = todayString();
    const overdue = getOverdueTasks(todayStr);
    if (overdue.length === 0) return;
    if (!(await swipeConfirm(`要把 ${overdue.length} 個逾期未完成的計畫全部移到今天嗎？`, { title: '移到今天', label: '往右滑動確認' }))) return;
    overdue.forEach(t => { t.dueDate = todayStr; });
    saveAndRefresh();
}

function renderToday() {
    const todayStr = todayString();
    lastRenderedDate = todayStr;

    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    const dateEl = document.getElementById('today-date');
    if (dateEl) dateEl.innerText = `今天　${todayStr}（${weekdays[parseDateStr(todayStr).getDay()]}）`;

    const list = document.getElementById('today-task-list');
    if (!list) return;
    const dayTasks = tasks.filter(t => t.dueDate === todayStr);
    const overdue = getOverdueTasks(todayStr);

    // 逾期的計畫如果跟今天的計畫屬於同一個系列，就併進今天那張系列卡；
    // 其餘逾期計畫（沒有系列、或系列今天沒有排定）放在最上方的「逾期未完成」區塊
    const todayGroupIds = new Set(dayTasks.filter(t => t.groupId).map(t => t.groupId));
    const mergedOverdue = overdue.filter(t => t.groupId && todayGroupIds.has(t.groupId));
    const sectionOverdue = overdue.filter(t => !(t.groupId && todayGroupIds.has(t.groupId)));

    let html = '';
    if (overdue.length > 0) {
        html += `
        <div class="overdue-section">
            <div class="overdue-head">
                <span>逾期未完成（共 ${overdue.length} 個）</span>
                <button class="action-btn" onclick="moveOverdueToToday()">全部移到今天</button>
            </div>
            ${buildTaskItemsHtml(sectionOverdue, false, true)}
            ${mergedOverdue.length > 0 ? `<div style="font-size: 0.78rem; opacity: 0.7;">另有 ${mergedOverdue.length} 個逾期計畫已併在下方今天的系列卡裡</div>` : ''}
        </div>`;
    }

    if (dayTasks.length === 0) {
        html += '<div style="color:var(--sub-text); text-align:center;">今天沒有排定計畫。</div>';
    } else {
        html += buildTaskItemsHtml(dayTasks.concat(mergedOverdue), false, true);
    }
    list.innerHTML = html;
    if (typeof renderTodayStats === 'function') renderTodayStats();
    try {
        const paths = typeof getActiveLearningPaths === 'function' ? getActiveLearningPaths() : [];
        const count = document.getElementById('active-path-count');
        if (count) count.textContent = String(paths.length);
    } catch (e) { /* 路徑入口不影響今天畫面 */ }
    try { if (typeof renderFsrsCard === 'function') renderFsrsCard(); } catch (e) { console.error(e); }
}

// 底部切換列：今天 / 日曆 / 單字
function switchView(name) {
    if (name !== 'calendar' && selectMode) toggleCalendarSelectMode(false);   // 離開日曆就結束多選
    currentView = name;
    const VIEWS = ['today', 'calendar', 'vocab', 'stats'];
    VIEWS.forEach(v => {
        document.getElementById('view-' + v).classList.toggle('active', v === name);
    });
    document.querySelectorAll('#bottom-nav .nav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.view === name);
    });

    document.getElementById('bottom-nav').style.setProperty('--idx', VIEWS.indexOf(name));

    // 切換分頁時回到頂端，避免被固定標題列遮住上面的按鈕
    const activeScroll = document.querySelector('#view-' + name + ' .view-scroll');
    if (activeScroll) activeScroll.scrollTop = 0;

    if (name === 'today') { staggerIn(document.getElementById('today-task-list')); renderToday(); }
    if (name === 'vocab' && typeof renderVocabManager === 'function') {
        staggerIn(document.getElementById('vocab-group-list'));
        renderVocabManager();
    }
    if (name === 'stats' && typeof renderStats === 'function') renderStats();
    if (name === 'calendar' && !calendarInitScrolled) {
        // 日曆畫面第一次顯示時才捲動（隱藏狀態下設定 scrollTop 無效）
        calendarInitScrolled = true;
        document.getElementById('calendar-scroll').scrollTop = 200;
    }
}

function toggleComplete(id) {
    let t = tasks.find(x => x.id === id);
    if (t) {
        t.isCompleted = !t.isCompleted;
        if (t.isCompleted) { justCompletedId = id; if (typeof celebrateComplete === 'function') celebrateComplete(t); }
    }
    saveAndRefresh();
    justCompletedId = null;
}

async function deleteTask(id) {
    if (!(await swipeConfirm('要刪除這個任務嗎？刪除後無法復原。', { title: '刪除任務', label: '往右滑動刪除', danger: true }))) return;
    tasks = tasks.filter(x => x.id !== id);
    saveAndRefresh();
}

function getDailyLoad(dateStr, pendingTasks = []) {
    let load1 = tasks.filter(t => t.dueDate === dateStr && !t.isCompleted && t.type !== 'exam')
                .reduce((sum, t) => sum + (t.weight || 0), 0);
    let load2 = pendingTasks.filter(t => t.dueDate === dateStr && !t.isCompleted && t.type !== 'exam')
                .reduce((sum, t) => sum + (t.weight || 0), 0);
    return load1 + load2;
}

// 懶惰填充用的負荷：當天排定的全部計畫（不管完成了沒），這樣打勾完成不會讓空位變多、改變填充結果
function getPlannedLoad(dateStr) {
    return tasks.filter(t => t.dueDate === dateStr && t.type !== 'exam')
                .reduce((sum, t) => sum + (t.weight || 0), 0);
}

function findAvailableDate(targetDateObj, weightToAdd, pendingTasks = []) {
    // 負荷 0 的計畫不佔空位，直接排在目標日
    if (!(weightToAdd > LOAD_EPS)) return formatDate(targetDateObj);
    let curr = new Date(targetDateObj);
    // 最多往後找 2 年；若負荷設定讓任何一天都放不下，就退回原本的目標日
    for (let i = 0; i < 730; i++) {
        let dateStr = formatDate(curr);
        let maxCap = capacities[curr.getDay()];
        if (getDailyLoad(dateStr, pendingTasks) + weightToAdd <= maxCap + LOAD_EPS) return dateStr;
        curr.setDate(curr.getDate() + 1);
    }
    return formatDate(targetDateObj);
}

// ==========================================
// 週期計畫：單元起始日（間隔計數器）
// ==========================================
// 計數器預設 0；計數器 <= 0 就放下一個單元的第一個計畫，並讓計數器加上間隔天數；
// 之後每過一天計數器減 1。所以間隔可以是 0、小數（例如 0.5 = 一天放兩個單元）。
// 回傳每個單元的起始日偏移（距離起始日幾天）。
const COUNTER_EPS = 1e-9;

function computeUnitOffsets(count, interval, initialCounter = 0) {
    const offsets = [];
    let day = 0;
    let counter = Math.max(0, initialCounter);
    for (let i = 0; i < count; i++) {
        while (counter > COUNTER_EPS) { day++; counter -= 1; }
        offsets.push(day);
        counter += interval;
    }
    return offsets;
}

// ==========================================
// 固定間隔計畫的共用工具
// 週期計畫只剩「批次建立」：一次建立很多單元，每個單元一個計畫，相鄰單元相隔固定天數。
// 單字的後續複習不再用固定階段，改由 FSRS 依每個單字的記憶狀態安排（見 vocab-fsrs.js）。
// ==========================================
function addDaysStr(dateStr, n) {
    const d = parseDateStr(dateStr);
    d.setDate(d.getDate() + n);
    return formatDate(d);
}

function daysBetweenStr(a, b) {
    return Math.round((parseDateStr(b) - parseDateStr(a)) / 86400000);
}

// s：系列資訊 { groupId, groupName, color, weight, enableVocab, interval }；unit：{ title, vocabBankId }
function makePlanTask(s, unit, dateStr) {
    const t = {
        id: Date.now().toString() + Math.random().toString(),
        groupId: s.groupId,
        groupName: s.groupName,
        type: 'periodic',
        title: unit.title,
        stage: 1,
        enableVocab: !!s.enableVocab,
        isVocab: !!s.enableVocab,
        vocabBankId: s.enableVocab ? unit.vocabBankId : null,
        dueDate: dateStr,
        weight: s.weight,
        color: s.color,
        interval: s.interval,   // 生成間隔（只用來在週期計畫管理顯示）
        isCompleted: false
    };
    if (s.enableVocab) {
        const bank = unit.vocabBankId ? doubleFind(unit.vocabBankId) : null;
        const bankWordCount = bank ? ((typeof isBuiltinUnitId === 'function' && isBuiltinUnitId(bank.id)) ? (bank.wordCount || 40) : (bank.words || []).length) : 0;
        t.vocabState = bankWordCount > 0 ? 'ready' : 'need_input';
    }
    return t;
}

// ==========================================
// 懶惰填充
// ==========================================
// 啟用後，新增固定間隔計畫時只會排「當天」的計畫，其餘先保留（存在 lazySeries），
// 每天第一次開啟 App 時才排當天的：
//   - 當天負荷不夠就留著，等之後有空的日子再放出
//   - 不同單元的起始，保持「生成間隔」以上（計數器邏輯同 computeUnitOffsets）
//   - 單字複習仍由 FSRS 依每個單字的記憶狀態安排
const LAZY_PREVIEW_DAYS = 7;

// v2 = 現在這種「每個單元一個計畫」的懶惰填充；沒有 v2 的舊資料是 v1.4.0 以前的階段式懶惰填充（由遷移處理）
function isLazySeriesV2(s) { return !!(s && s.v === 2); }

function makeLazyTask(s, unitIdx, dateStr) {
    return makePlanTask(s, s.units[unitIdx], dateStr);
}

// 還沒排進日曆的單元數（用在週期計畫管理的進度）
function lazyRemainingCount(s) {
    return Math.max(0, (s.units || []).length - (s.next || 0));
}

// 處理「某一天」：真正填充與預覽共用同一套規則。
//   list：懶惰填充系列陣列；ctx.load(日期)：該日已有負荷；ctx.place(任務)：排入一個計畫
function runLazyDay(list, day, ctx) {
    const active = list.filter(s => s.startDate <= day && s.lastDay !== day);
    if (active.length === 0) return;
    const cap = capacities[parseDateStr(day).getDay()];
    const fits = (w) => !(w > LOAD_EPS) || ctx.load(day) + w <= cap + LOAD_EPS;

    // 1) 計數器往前走。有單元「到期但被留著」時，等有空的那天直接放，不補扣；
    //    中間隔了好幾天沒開 App 也不補扣成負數，避免一次塞一大堆單元。
    active.forEach(s => {
        if (!s.lastDay) return;
        const elapsed = daysBetweenStr(s.lastDay, day);
        if (s.delayed) {
            s.counter = 0;
        } else {
            s.counter -= elapsed;
            if (elapsed > 1 && s.counter < 0) s.counter = 0;
        }
    });

    // 2) 新單元：計數器 <= 0 才放；放完計數器加上間隔天數
    active.forEach(s => {
        s.delayed = false;
        while (s.next < s.units.length && s.counter <= COUNTER_EPS) {
            if (!fits(s.weight || 0)) { s.delayed = true; break; }   // 負荷不夠：留著
            const idx = s.next++;
            ctx.place(makeLazyTask(s, idx, day));
            s.counter += (s.interval || 0);
        }
        s.lastDay = day;
    });
}

// 真正填充「今天」。每天只處理一次（同一天重複呼叫不會再塞）。回傳這次排入的計畫數。
function processLazySeries(todayStr = todayString()) {
    if (lazySeries.length === 0) return 0;
    let placed = 0;
    runLazyDay(lazySeries, todayStr, {
        load: (d) => getPlannedLoad(d),
        place: (t) => { tasks.push(t); placed++; }
    });
    lazySeries = lazySeries.filter(s => s.next < s.units.length);
    saveLazySeries();
    if (placed > 0) saveAllData();
    return placed;
}

// 預覽：今天之後七天「預計」會填充哪些計畫（不會真的改動資料）。回傳 Map(日期 → 任務陣列)
function getLazyPreview() {
    const result = new Map();
    if (lazySeries.length === 0) return result;
    const clone = JSON.parse(JSON.stringify(lazySeries));
    const extra = new Map();   // 預覽中已排入的負荷，讓後面的日子一起考慮
    const ctx = {
        load: (d) => getPlannedLoad(d) + (extra.get(d) || 0),
        place: (t) => {
            extra.set(t.dueDate, (extra.get(t.dueDate) || 0) + (t.weight || 0));
            if (!result.has(t.dueDate)) result.set(t.dueDate, []);
            result.get(t.dueDate).push(t);
        }
    };
    const todayStr = todayString();
    for (let i = 1; i <= LAZY_PREVIEW_DAYS; i++) runLazyDay(clone, addDaysStr(todayStr, i), ctx);
    return result;
}

// 舊版（v1.4.0 以前）資料的遷移：
//  1) 每個單元的所有階段（1-3-7-14-30）收成「一個」固定間隔計畫（保留最早階段的日期與完成狀態）。
//  2) 單字依日曆上已完成的階段決定進度：只要這個單元有完成過的階段，單字全部當成「熟」加入 FSRS，
//     穩定度 = 最後完成的階段到下一階段（原本排定的日期）相隔的天數，下次複習日 = 原本下一階段的日期；
//     已經全部完成的單元，穩定度 30 天、從最後完成的那天起算 30 天後複習。
//  3) 懶惰填充中還沒排入的單元，直接排成一般的固定間隔計畫；已開始單元尚未排入的下一階段日期，當作下次複習日。
// 啟動時與匯入舊備份時各跑一次；沒有舊資料就什麼都不做（所以可以重複執行）。
let lazyMigrationNote = '';
let migratedOriginals = [];   // 這次遷移的單字與原本的到期日，等一下使用者可以改「一天最多幾個」再攤開一次
let migrationError = '';

// 安全包裝：FSRS 沒載入時完全不動舊資料；遷移途中出錯就整個還原，不會留下做一半的資料
function migrateLegacySchedule() {
    if (typeof fsrsReady !== 'function' || typeof fsrsCards === 'undefined' || !fsrsReady()) return 0;   // fsrs.js / vocab-fsrs.js 沒載入：先不動舊資料，下次再遷移
    const snap = { tasks: JSON.stringify(tasks), cards: JSON.stringify(fsrsCards), lazy: JSON.stringify(lazySeries) };
    try {
        return migrateLegacyScheduleCore();
    } catch (err) {
        console.error('[Migrate]', err);
        tasks = JSON.parse(snap.tasks);
        fsrsCards = JSON.parse(snap.cards);
        lazySeries = JSON.parse(snap.lazy);
        lazyMigrationNote = '';
        migratedOriginals = [];
        migrationError = String((err && err.message) || err);
        return 0;
    }
}

function migrateLegacyScheduleCore() {
    // 新版懶惰填充（v2）不動；只有 v1.4.0 以前的階段式懶惰填充要遷移
    const legacyLazy = (lazySeries || []).filter(s => s && !isLazySeriesV2(s));
    const keepLazy = (lazySeries || []).filter(isLazySeriesV2);
    const hasLazy = legacyLazy.length > 0;
    const hasStages = tasks.some(t => t.type === 'periodic' && (t.stage || 1) > 1);
    if (!hasLazy && !hasStages) {
        lazySeries = keepLazy;
        if (keepLazy.length > 0) saveLazySeries(); else localStorage.removeItem(DB_LAZY);
        return 0;
    }

    // 懶惰填充中「已開始單元」尚未排入的下一階段：最早可排的日期
    const pendingByUnit = new Map();
    legacyLazy.forEach(s => (s.pending || []).forEach(p => {
        const u = (s.units || [])[p.unitIdx];
        if (!u) return;
        const k = s.groupId + '|' + u.title;
        const cur = pendingByUnit.get(k);
        if (!cur || p.earliest < cur) pendingByUnit.set(k, p.earliest);
    }));

    const units = new Map();
    tasks.filter(t => t.type === 'periodic' && t.groupId).forEach(t => {
        const k = t.groupId + '|' + t.title;
        if (!units.has(k)) units.set(k, []);
        units.get(k).push(t);
    });

    let cardCount = 0, collapsed = 0;
    const migrated = [];   // 這次遷移的單字：{ id, dueDate }，等一下依「一天最多幾個」重新分配日期
    const drop = new Set();
    units.forEach((list, k) => {
        if (!list.some(t => (t.stage || 1) > 1) && !pendingByUnit.has(k)) return;   // 新版計畫，不用動
        list.sort((a, b) => (a.stage || 1) - (b.stage || 1));
        const done = list.filter(t => t.isCompleted);
        const lastDone = done[done.length - 1];
        const bankTask = list.find(t => t.vocabBankId);
        const bank = bankTask ? doubleFind(bankTask.vocabBankId) : null;

        if (lastDone && bank && typeof fsrsReady === 'function' && fsrsReady()) {
            const lastStage = lastDone.stage || 1;
            const next = list.filter(t => !t.isCompleted && (t.stage || 1) > lastStage).map(t => t.dueDate).sort()[0]
                || pendingByUnit.get(k) || null;
            let stab = next ? Math.max(1, daysBetweenStr(lastDone.dueDate, next)) : 30;
            stab = Math.min(stab, getFsrsMaxInterval());
            const dueDate = (next && next > lastDone.dueDate) ? next : addDaysStr(lastDone.dueDate, stab);
            (bank.words || []).forEach(w => {
                if (!w || !w.id || fsrsCards[w.id]) return;
                let prev = null;
                done.forEach(t => {   // 每個完成的階段都當成「熟」複習過一次，累計次數與難度
                    const d = (prev && t.dueDate < prev) ? prev : t.dueDate;
                    prev = d;
                    fsrsApply(w.id, 3, d);
                });
                fsrsCards[w.id].s = stab;
                fsrsCards[w.id].dueDate = dueDate;
                migrated.push({ id: w.id, dueDate: dueDate });
                cardCount++;
            });
        }

        // 收成一個計畫
        const keep = list[0];
        keep.stage = 1;
        if (bank && keep.enableVocab) keep.vocabState = (bank.words || []).length > 0 ? 'ready' : 'need_input';
        list.slice(1).forEach(t => { drop.add(t); collapsed++; });
    });
    tasks = tasks.filter(t => !drop.has(t));

    // 為避免所有舊單字擠在同一天：先用「一天最多 30 個」攤開（逾期的從今天算起，原本到期日早的排前面）。
    // 畫面出來之後會再問使用者要不要改這個數字（不在啟動時跳對話框，否則畫面還沒出來會變成一片黑）。
    const cap = 30;
    migratedOriginals = migrated.map(x => ({ id: x.id, dueDate: x.dueDate }));
    if (migrated.length > 0) fsrsSpreadList(migratedOriginals, cap);
    if (cardCount > 0) saveFsrsCards();

    // 懶惰填充中還沒排入的單元：直接排成固定間隔計畫
    const todayStr = todayString();
    const placed = [];
    legacyLazy.forEach(s => {
        const rest = (s.units || []).slice(s.next || 0);
        if (rest.length === 0) return;
        const base = parseDateStr(s.startDate && s.startDate > todayStr ? s.startDate : todayStr);
        const offsets = computeUnitOffsets(rest.length, s.interval || 0, s.delayed ? 0 : (s.counter || 0));
        rest.forEach((unit, i) => {
            const target = new Date(base);
            target.setDate(target.getDate() + offsets[i]);
            const ds = findAvailableDate(target, s.weight || 0, placed);
            placed.push(makePlanTask(s, unit, ds));
        });
    });
    tasks = tasks.concat(placed);
    lazySeries = keepLazy;
    if (keepLazy.length > 0) saveLazySeries(); else localStorage.removeItem(DB_LAZY);
    saveAllData();

    lazyMigrationNote = 'v1.4.0：舊的間隔複習已全部改成固定間隔計畫（每個單元一個計畫）。'
        + (cardCount > 0 ? `依日曆上已完成的階段，${cardCount} 個舊單字已當成「熟」加入 FSRS 複習排程（複習日沿用原本下一階段的日期，目前每天最多 ${cap} 個，超過的順延）。` : '')
        + (placed.length > 0 ? `原本懶惰填充中還沒排入的 ${placed.length} 個單元，已排進日曆。` : '');
    return collapsed + placed.length;
}

// 舊版從單字庫「建立計畫」建立的單一單元計畫（type: 'periodic'、group_id 以 P_ 開頭）
// 改用獨立的 'unitplan' 類型，不再佔用「進階工具 > 週期計畫管理」
function migrateUnitPlansToOwnType() {
    let changed = false;
    tasks.forEach(t => {
        if (t.type === 'periodic' && t.vocabBankId && typeof t.groupId === 'string' && t.groupId.startsWith('P_')) {
            t.type = 'unitplan';
            delete t.groupId;
            delete t.groupName;
            changed = true;
        }
    });
    return changed;
}

// v1.5.0：新增計畫的「啟用輔助記憶（背單字）」已移除。
// 舊版用它建立的週期計畫一律轉回一般的固定間隔計畫：拿掉與單字庫的連結，單字庫本身與 FSRS 進度都保留，
// 已完成的計畫維持完成狀態，所屬系列也留著（仍可在「週期計畫管理」調整間隔）。
// 從單字庫單元建立的 unitplan 仍保留與單元的連結，不在此轉換。
function migrateLegacyVocabPlansToNormal() {
    let changed = false;
    const groups = new Map();
    tasks.forEach(t => {
        const legacyVocabPlan = t && t.type === 'periodic' && (t.enableVocab || t.isVocab || t.vocabBankId || t.vocabState || t.unlearnedWords);
        if (!legacyVocabPlan) return;
        const oldGroupId = t.groupId || ('legacy_vocab_' + String(t.vocabBankId || t.id));
        let groupId = groups.get(oldGroupId);
        if (!groupId) {
            groupId = 'G_migrated_' + String(t.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_');
            groups.set(oldGroupId, groupId);
        }
        t.type = 'periodic';
        t.groupId = groupId;
        t.groupName = t.groupName || t.title || '舊單字計畫';
        t.stage = 1;
        t.enableVocab = false;
        t.isVocab = false;
        delete t.vocabBankId;
        delete t.vocabState;
        delete t.unlearnedWords;
        if (!Number.isFinite(t.interval)) t.interval = 1;
        changed = true;
    });
    (lazySeries || []).forEach(s => {
        if (s && s.enableVocab) { s.enableVocab = false; changed = true; }
    });
    return changed;
}

function saveNewTask() {
    const type = document.getElementById('task-type').value;
    const title = document.getElementById('task-title').value.trim();
    const weight = readWeightInput();
    const color = document.getElementById('task-color').value;

    if (editingTarget) return saveEditedPlan();   // 編輯模式：儲存變更，不新增
    if (!title) return alert("請輸入名稱");
    if (type !== 'exam') addRecentColor(color);

    if (type === 'study') {
        tasks.push({
            id: Date.now().toString(), type: type, title: title, dueDate: selectedDateStr,
            weight: weight, color: color, isCompleted: false
        });
    } 
    else if (type === 'exam') {
        const duration = parseInt(document.getElementById('exam-duration').value) || 1;
        let currD = parseDateStr(selectedDateStr);
        for(let i = 0; i < duration; i++) {
            tasks.push({
            id: Date.now().toString() + i, type: 'exam', 
            title: title + (duration > 1 ? ` (Day ${i+1})` : ''), 
            dueDate: formatDate(currD), weight: 0, color: 'var(--exam-red)', isCompleted: false
            });
            currD.setDate(currD.getDate() + 1);
        }
    } 
    else if (type === 'periodic') {
        const startUnit = parseInt(document.getElementById('task-start-unit').value) || 1;
        const units = parseInt(document.getElementById('task-units').value) || 1;
        // 間隔可以是 0 或小數；空白或負數才退回 1
        const intervalRaw = parseFloat(document.getElementById('task-interval').value);
        const interval = (Number.isFinite(intervalRaw) && intervalRaw >= 0) ? intervalRaw : 1;
        const enableLazy = document.getElementById('enable-lazy')?.checked || false;

        if (enableLazy && weight > Math.max(...capacities) + LOAD_EPS) {
            return alert('預估負荷比每週任何一天的負荷上限都大，懶惰填充永遠排不進去。請調高每日負荷上限，或降低預估負荷。');
        }

        let baseDate = parseDateStr(selectedDateStr);
        let groupId = "G_" + Date.now().toString();
        let newTasks = [];
        let maxDate = new Date(baseDate);

        const unitOffsets = computeUnitOffsets(units, interval);   // 每個單元的日期偏移
        const series = { groupId: groupId, groupName: title, color: color, weight: weight, enableVocab: false, interval: interval };
        const lazyUnits = [];      // 懶惰填充：所有單元（之後才逐步排入）

        for (let u = startUnit; u < startUnit + units; u++) {
            let unitTitle = `${title} ${u}`; // 例如: "N3 核心單字 1"

            // 懶惰填充：先不排，只記下單元，之後每天依負荷逐步放出
            if (enableLazy) {
                lazyUnits.push({ title: unitTitle, vocabBankId: null });
                continue;
            }

            let target = new Date(baseDate);
            target.setDate(target.getDate() + unitOffsets[u - startUnit]);
            const ds = findAvailableDate(target, weight, newTasks);   // 當天負荷滿了就順延
            if (parseDateStr(ds) > maxDate) maxDate = parseDateStr(ds);
            newTasks.push(makePlanTask(series, { title: unitTitle }, ds));
        }

        if (enableLazy) {
            lazySeries.push({
                v: 2,
                groupId: groupId, groupName: title, color: color, weight: weight,
                enableVocab: false, interval: interval, startDate: selectedDateStr,
                units: lazyUnits, next: 0, counter: 0, delayed: false, lastDay: null
            });
            const placedNow = processLazySeries();
            const startNote = selectedDateStr > todayString() ? `從 ${selectedDateStr} 開始填充，`
                : (placedNow > 0 ? `今天已排入 ${placedNow} 個計畫，` : '今天的負荷不夠，先保留，');
            alert(`已建立懶惰填充計畫（共 ${units} 個單元）。${startNote}其餘會每天依負荷逐步放出；接下來七天預計填充的計畫會以虛線框與空心點顯示。`);
            closeModal('add-modal');
            saveAndRefresh();
            if (addTaskOrigin === 'day') openDayModal(selectedDateStr);
            return;
        }

        let twelveMonthsLater = new Date();
        twelveMonthsLater.setMonth(twelveMonthsLater.getMonth() + 12);
        if (maxDate > twelveMonthsLater) {
            if (!confirm(`警告：因為負荷量考量，此系列排程最晚將跨越到 ${formatDate(maxDate)}，超過一年！確定要繼續嗎？`)) return;
        }

        tasks = tasks.concat(newTasks);
        alert(`成功排入 ${units} 個單元！`);
    }

    closeModal('add-modal');
    saveAndRefresh();
    // 從日期視窗新增的才回到日期視窗；從「今天」畫面新增的，直接看到更新後的今天
    if (addTaskOrigin === 'day') openDayModal(selectedDateStr);
}

// 這個系列目前的生成間隔文字：有記錄的用精確值，舊計畫沒有記錄就推算（標「約」）
function getGroupIntervalText(groupId) {
    const series = lazySeries.find(s => s.groupId === groupId);
    if (series) return String(series.interval);
    const list = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    const rec = list.find(t => typeof t.interval === 'number');
    if (rec) return String(rec.interval);
    const dates = list.filter(t => (t.stage || 1) === 1).map(t => t.dueDate).sort();
    if (dates.length < 2) return '未知';
    const gaps = [];
    for (let i = 1; i < dates.length; i++) gaps.push(daysBetweenStr(dates[i - 1], dates[i]));
    gaps.sort((a, b) => a - b);
    return '約 ' + gaps[Math.floor(gaps.length / 2)];
}

// 目前的生成間隔（數字）：有記錄的用精確值，舊計畫沒有記錄就用各單元第一個計畫的日期差中位數推算
function getGroupIntervalValue(groupId) {
    const series = lazySeries.find(s => s.groupId === groupId);
    if (series) return series.interval;
    const list = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    const rec = list.find(t => typeof t.interval === 'number');
    if (rec) return rec.interval;
    const dates = list.filter(t => (t.stage || 1) === 1).map(t => t.dueDate).sort();
    if (dates.length < 2) return 1;
    const gaps = [];
    for (let i = 1; i < dates.length; i++) gaps.push(daysBetweenStr(dates[i - 1], dates[i]));
    gaps.sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)];
}

// 更改生成間隔（在「編輯」裡改）。只影響還沒開始的單元（日期在今天之後、還沒完成的單元計畫）：
// 它們會依新間隔重新排日期（最早從明天），已經開始的不動。只改資料，存檔與重畫由呼叫端處理。
// 回傳空字串表示有改；否則回傳要告訴使用者的說明。
function applyGroupInterval(groupId, iv) {
    const series = lazySeries.find(s => s.groupId === groupId);
    if (series) {
        if (series.next >= series.units.length) {
            return '這個系列的單元都已經開始了，生成間隔沒有更改（改了也不會有影響）。其他修改已儲存。';
        }
        // 下一個單元還要等的天數，跟著新舊間隔的差一起增減（不會小於 0）
        if (!series.delayed) series.counter = Math.max(0, series.counter + (iv - series.interval));
        series.interval = iv;
        return '';
    }

    const todayStr = todayString();
    const groupTasks = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId && (t.stage || 1) === 1);
    const unstarted = groupTasks.filter(t => !t.isCompleted && t.dueDate > todayStr).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (unstarted.length === 0) {
        return '這個系列還沒開始的單元已經沒有了，生成間隔沒有更改（改了也不會有影響）。其他修改已儲存。';
    }
    const startedDates = groupTasks.filter(t => !unstarted.includes(t)).map(t => t.dueDate).sort();
    const lastStarted = startedDates.length > 0 ? startedDates[startedDates.length - 1] : null;

    const unstartedSet = new Set(unstarted);
    tasks = tasks.filter(t => !unstartedSet.has(t));   // 先拿掉，重排時才不會被自己原本的位置擋住

    // 有已開始單元：從最後一個已開始單元之後隔新間隔起算（最早明天）；全部都還沒開始：維持第一個單元原本的日期
    let base, counter = 0;
    const tomorrow = parseDateStr(addDaysStr(todayStr, 1));
    if (lastStarted) {
        base = parseDateStr(todayStr);
        counter = Math.max(0, iv - daysBetweenStr(lastStarted, todayStr));
    } else {
        base = parseDateStr(unstarted[0].dueDate);
    }
    const offsets = computeUnitOffsets(unstarted.length, iv, counter);
    const placed = [];
    unstarted.forEach((t, i) => {
        let target = new Date(base);
        target.setDate(target.getDate() + offsets[i]);
        if (target < tomorrow) target = new Date(tomorrow);
        t.dueDate = findAvailableDate(target, t.weight || 0, placed);
        placed.push(t);
    });
    tasks = tasks.concat(placed);
    tasks.forEach(t => { if (t.type === 'periodic' && t.groupId === groupId) t.interval = iv; });
    return '';
}

// ==========================================
// 即時切換：一般填充 <-> 懶惰填充（週期計畫管理）
// ==========================================
function toggleGroupLazy(groupId) {
    const series = lazySeries.find(s => s.groupId === groupId);
    const ok = series ? convertLazyToNormal(series) : convertNormalToLazy(groupId);
    if (!ok) return;
    saveAndRefresh();
    openToolsModal();
}

// 一般 -> 懶惰：今天之後、還沒完成的計畫先從日曆拿掉，變成「還沒排入」，之後每天依負荷逐步放回來。
// 已完成的、今天以前的計畫不動。
function convertNormalToLazy(groupId) {
    const todayStr = todayString();
    const groupTasks = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    if (groupTasks.length === 0) return false;
    const movable = groupTasks.filter(t => !t.isCompleted && t.dueDate > todayStr);
    if (movable.length === 0) {
        alert('這個系列在今天之後已經沒有未完成的計畫，不需要改成懶惰填充。');
        return false;
    }
    const weight = movable[0].weight || 0;
    if (weight > Math.max(...capacities) + LOAD_EPS) {
        alert('這個系列的預估負荷比每週任何一天的負荷上限都大，懶惰填充永遠排不進去。請先調高每日負荷上限。');
        return false;
    }
    if (!confirm(`改成懶惰填充：今天之後、還沒完成的 ${movable.length} 個計畫會先從日曆拿掉，之後每天依負荷逐步放回來（接下來七天預計的會以虛線顯示）。已完成與今天以前的計畫不受影響。確定嗎？`)) return false;

    const raw = prompt('懶惰填充要用「生成間隔（天）」決定新單元的節奏，可以填 0 或小數：', String(getGroupIntervalValue(groupId)));
    if (raw === null) return false;
    const interval = parseFloat(raw);
    if (!Number.isFinite(interval) || interval < 0) {
        alert('生成間隔要是 0 或正數。');
        return false;
    }

    const movableSet = new Set(movable);
    const byUnit = new Map();   // 單元標題 -> 該單元的計畫
    groupTasks.forEach(t => {
        if (!byUnit.has(t.title)) byUnit.set(t.title, []);
        byUnit.get(t.title).push(t);
    });

    const started = [];     // 第一個計畫已經排進日曆（且不會被拿掉）的單元
    const unstarted = [];
    byUnit.forEach((list, title) => {
        const kept = list.filter(t => !movableSet.has(t));
        const firstDate = list.map(t => t.dueDate).sort()[0] || '';
        const bankTask = list.find(t => t.vocabBankId);
        const info = { title: title, vocabBankId: bankTask ? bankTask.vocabBankId : null, firstDate: firstDate };
        (kept.length > 0 ? started : unstarted).push(info);
    });
    started.sort((a, b) => a.firstDate.localeCompare(b.firstDate));
    unstarted.sort((a, b) => a.firstDate.localeCompare(b.firstDate));

    const units = started.concat(unstarted).map(u => ({ title: u.title, vocabBankId: u.vocabBankId }));
    const lastStart = started.length > 0 ? started[started.length - 1].firstDate : null;
    const counter = lastStart ? Math.max(0, interval - daysBetweenStr(lastStart, todayStr)) : 0;
    const sample = movable[0];

    tasks = tasks.filter(t => !movableSet.has(t));
    lazySeries.push({
        v: 2,
        groupId: groupId, groupName: sample.groupName, color: sample.color, weight: weight,
        enableVocab: !!sample.enableVocab, interval: interval, startDate: todayStr,
        units: units, next: started.length, counter: counter, delayed: false,
        lastDay: todayStr   // 今天的已經排好了，從明天開始逐日填充
    });
    return true;
}

// 懶惰 -> 一般：把還沒排入的單元立刻全部排進日曆（依每日負荷順延，規則和一般填充相同）。
function convertLazyToNormal(s) {
    if (!confirm(`改成一般填充：還沒排入的單元（${lazyRemainingCount(s)} 個）會立刻全部排進日曆，依每日負荷順延。確定嗎？`)) return false;
    const todayStr = todayString();
    const remaining = lazyRemainingCount(s);
    const newTasks = [];
    if (remaining > 0) {
        const base = parseDateStr(s.startDate > todayStr ? s.startDate : todayStr);
        const offsets = computeUnitOffsets(remaining, s.interval || 0, s.delayed ? 0 : (s.counter || 0));
        for (let i = 0; i < remaining; i++) {
            const target = new Date(base);
            target.setDate(target.getDate() + offsets[i]);
            const ds = findAvailableDate(target, s.weight || 0, newTasks);
            newTasks.push(makePlanTask(s, s.units[s.next + i], ds));
        }
        tasks = tasks.concat(newTasks);
    }
    tasks.forEach(t => { if (t.type === 'periodic' && t.groupId === s.groupId) t.interval = s.interval; });
    lazySeries = lazySeries.filter(x => x !== s);
    return true;
}

// 進階工具：依大標題分頁（外觀／單字複習／AI 掃描／全域操作／週期計畫）
function setToolsTab(tab) {
    const modal = document.getElementById('tools-modal');
    if (!modal) return;
    modal.querySelectorAll('.tools-tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    modal.querySelectorAll('.tools-panel').forEach(panel => {
        panel.classList.toggle('active', panel.dataset.tab === tab);
    });
    const content = modal.querySelector('.modal-content');
    if (content) content.scrollTop = 0;
    // 切到 AI 掃描頁時，把已儲存的 Key 與提示詞帶進輸入框
    if (tab === 'scan' && typeof refreshToolsScanSettings === 'function') refreshToolsScanSettings();
}

function openToolsModal() {
    const pmList = document.getElementById('periodic-manager-list');
    let groups = {};
    
    tasks.forEach(t => {
        if (t.type === 'periodic' && t.groupId) {
        if (!groups[t.groupId]) groups[t.groupId] = { name: t.groupName, total: 0, completed: 0, color: t.color };
        groups[t.groupId].total++;
        if (t.isCompleted) groups[t.groupId].completed++;
        }
    });

    // 懶惰填充中、還沒排進日曆的部分也算進系列的總進度
    lazySeries.forEach(s => {
        if (!groups[s.groupId]) groups[s.groupId] = { name: s.groupName, total: 0, completed: 0, color: s.color };
        groups[s.groupId].total += lazyRemainingCount(s);
        groups[s.groupId].lazy = true;
    });
    
    const groupKeys = Object.keys(groups);
    if(groupKeys.length === 0) {
    pmList.innerHTML = '<div style="color:var(--sub-text); text-align:center;">目前無週期計畫。</div>';
    } else {
    pmList.innerHTML = groupKeys.map(gId => {
        let g = groups[gId];
        return `
            <div class="task-item" style="border-left-color: ${g.color}; flex-direction: column; align-items: flex-start; gap: 10px;">
            <div style="display:flex; justify-content:space-between; width:100%;">
                <span style="font-weight:bold;">${escapeHtml(g.name)}${g.lazy ? '（懶惰填充中）' : ''}</span>
                <span style="font-size:0.8rem; color:var(--sub-text);">總進度: ${g.completed}/${g.total}</span>
            </div>
            <div style="font-size:0.8rem; color:var(--sub-text);">生成間隔：${getGroupIntervalText(gId)}${getGroupIntervalText(gId) === '未知' ? '' : ' 天'}</div>
            ${renderSeriesUnitsHtml(gId)}
            <div style="display:flex; gap:10px; width:100%;">
                ${iconBtn('pencil', '編輯', `openEditSeries('${gId}')`, { style: 'flex:1; border:1px solid var(--border);' })}
                ${g.lazy
                    ? iconBtn('calendarCheck', '改成一般填充', `toggleGroupLazy('${gId}')`, { style: 'flex:1; border:1px solid var(--border);' })
                    : iconBtn('hourglass', '改成懶惰填充', `toggleGroupLazy('${gId}')`, { style: 'flex:1; border:1px solid var(--border);' })}
                ${iconBtn('trash', '刪除整個群組', `deletePeriodicGroup('${gId}')`, { cls: 'delete-btn', style: 'flex:1;' })}
            </div>
            </div>
        `;
    }).join('');
    }
    
    updateBackupInfo();
    updateShowOverdueButton();
    if (typeof syncFsrsSettingsControls === 'function') syncFsrsSettingsControls();
    if (typeof refreshToolsScanSettings === 'function') refreshToolsScanSettings();
    setToolsTab('appearance');
    openModal('tools-modal');
}


async function delayAllTasks() {
    if (!(await swipeConfirm('要把今天起所有未完成的計畫（不含考試）順延一天嗎？', { title: '順延一天', label: '往右滑動順延' }))) return;
    const todayStr = todayString();
    tasks.forEach(t => {
    if (t.type !== 'exam' && !t.isCompleted && t.dueDate >= todayStr) {
        let d = parseDateStr(t.dueDate);
        d.setDate(d.getDate() + 1);
        t.dueDate = formatDate(d);
    }
    });
    // 懶惰填充中還沒排入的部分一起順延：未來的起始日往後一天，下一個單元要等的一天也加回來
    lazySeries.forEach(s => {
        if (s.startDate >= todayStr) s.startDate = addDaysStr(s.startDate, 1);
        if (!s.delayed && s.lastDay) s.counter += 1;
    });
    saveAndRefresh();
    alert("計畫已全數順延！好好休息。");
}

async function deletePeriodicGroup(groupId) {
    // 刪除週期計畫只會移除行事曆上的任務，單字庫會保留
    const hasVocab = tasks.some(t => t.groupId === groupId && t.vocabBankId) || lazySeries.some(s => s.groupId === groupId && s.enableVocab);
    const note = hasVocab ? "\n\n單字庫不會被刪除，如需刪除請到底部的「單字」畫面。" : "";
    if (!(await swipeConfirm('要刪除這個週期計畫嗎？所有與此相關的已排定、未排定任務都會移除。' + note, { title: '刪除週期計畫', label: '往右滑動刪除', danger: true }))) return;
    tasks = tasks.filter(t => t.groupId !== groupId);
    lazySeries = lazySeries.filter(s => s.groupId !== groupId);   // 懶惰填充中還沒排入的部分也一併移除
    saveAndRefresh();
    openToolsModal();
}

function saveAndRefresh() {
    storeSetItem(DB_TASKS, JSON.stringify(tasks));
    if (typeof saveLazySeries === 'function') saveLazySeries();
    renderCalendar();
    renderToday();
    if (document.getElementById('day-modal').classList.contains('active')) {
        renderTaskList(selectedDateStr);
    }
    if (currentView === 'vocab' && typeof renderVocabManager === 'function') renderVocabManager();
    if (currentView === 'stats' && typeof renderStats === 'function') renderStats();
}

// 切換主題函式
function toggleTheme() {
    // 自動切換深淺色時，手動按下就改回「手動」
    if (typeof getThemeMode === 'function' && getThemeMode() !== 'manual') {
        localStorage.setItem(DB_THEME_MODE, 'manual');
        syncAppearanceExtraControls();
    }
    const body = document.body;
    body.classList.toggle('light-theme');
    const isLight = body.classList.contains('light-theme');
    
    localStorage.setItem(DB_THEME, isLight ? 'light' : 'dark');
    updateThemeButtonText();
    if (typeof applyAccentColor === 'function') applyAccentColor();
}

function updateThemeButtonText() {
    const isLight = document.body.classList.contains('light-theme');
    const btn = document.getElementById('theme-btn');
    if (!btn) return;
    const icon = isLight ? 'moon' : 'sun';
    const label = isLight ? '切換深色' : '切換淺色';
    if (typeof iconSvg === 'function') btn.innerHTML = iconSvg(icon);
    btn.setAttribute('aria-label', label);
    btn.title = label;
}

// ---------- 備份提醒 ----------
const DB_LAST_BACKUP = `lastBackup_${DB_VERSION}`;       // 上次成功匯出備份的時間
const DB_BACKUP_SNOOZE = `backupSnooze_${DB_VERSION}`;   // 「稍後再說」到期時間
const BACKUP_REMIND_DAYS = 30;   // 超過幾天沒備份就提醒
const BACKUP_SNOOZE_DAYS = 7;    // 按「稍後」後幾天內不再提醒

function getLastBackupTime() {
    const n = parseInt(localStorage.getItem(DB_LAST_BACKUP), 10);
    return Number.isFinite(n) ? n : null;
}

function daysSinceBackup(ts) {
    return Math.floor((Date.now() - ts) / 86400000);
}

// 進階工具視窗裡顯示「上次備份」
function updateBackupInfo() {
    const el = document.getElementById('last-backup-info');
    if (!el) return;
    const last = getLastBackupTime();
    if (last === null) { el.textContent = '尚未備份過'; return; }
    const d = daysSinceBackup(last);
    el.textContent = `上次備份：${formatDate(new Date(last))}（${d === 0 ? '今天' : d + ' 天前'}）`;
}

function hideBackupBanner() {
    const el = document.getElementById('backup-banner');
    if (el) el.remove();
}

function snoozeBackupReminder() {
    localStorage.setItem(DB_BACKUP_SNOOZE, String(Date.now() + BACKUP_SNOOZE_DAYS * 86400000));
    hideBackupBanner();
}

async function backupFromBanner() {
    await exportData();   // 成功匯出後會自動收起提示
}

function showBackupBanner(last) {
    if (document.getElementById('backup-banner')) return;
    const msg = last === null
        ? '你還沒有備份過資料。手機的網站資料有可能被清掉，建議現在備份一次。'
        : `已經 ${daysSinceBackup(last)} 天沒有備份了，建議備份一次。`;
    const el = document.createElement('div');
    el.id = 'backup-banner';
    el.className = 'backup-banner';
    el.innerHTML = `
        <div style="font-size: 0.9rem; line-height: 1.5; margin-bottom: 10px;">${msg}</div>
        <div style="display: flex; gap: 8px;">
            <button class="action-btn" style="flex: 1;" onclick="snoozeBackupReminder()">稍後再說</button>
            <button class="action-btn" style="flex: 1; background: var(--primary); color: #fff; border-color: transparent;" onclick="backupFromBanner()">立即備份</button>
        </div>
    `;
    document.body.appendChild(el);
}

// 啟動時檢查：有資料、且距離上次備份超過 BACKUP_REMIND_DAYS 天（或從沒備份過）才提醒
function checkBackupReminder() {
    if (tasks.length === 0 && vocabBanks.length === 0) return;
    const snooze = parseInt(localStorage.getItem(DB_BACKUP_SNOOZE), 10);
    if (Number.isFinite(snooze) && Date.now() < snooze) return;
    const last = getLastBackupTime();
    if (last !== null && daysSinceBackup(last) < BACKUP_REMIND_DAYS) return;
    showBackupBanner(last);
}

function markBackupDone() {
    localStorage.setItem(DB_LAST_BACKUP, String(Date.now()));
    localStorage.removeItem(DB_BACKUP_SNOOZE);
    hideBackupBanner();
    updateBackupInfo();
}

function isIOSDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 回傳 true 表示備份已交出去（下載或存到檔案）；使用者取消則回傳 false
async function exportData() {
    const data = {
        tasks: tasks,
        capacities: capacities,
        recentColors: recentColors,
        quickPresets: quickPresets,
        lazySeries: lazySeries, // 懶惰填充中、還沒排入日曆的計畫
        fsrsCards: fsrsCards, // 每個單字的 FSRS 記憶狀態
        fsrsSettings: { retention: getFsrsRetention(), maxInterval: getFsrsMaxInterval(), dailyCap: getFsrsDailyCap(), balance: isFsrsBalanceOn() ? 'on' : 'off', rest: getFsrsRest() },
        vocabBanks_V5: vocabBanks, // 直接打包整個雙層單字庫
        wrongBook: getWrongBook(), // 錯題本
        scanPromptPresets: getScanPresets(), // AI 提示詞預設集（不含 API Key）
        theme: localStorage.getItem(DB_THEME) || 'dark',
        palette: normalizePalette(localStorage.getItem(DB_PALETTE)),
        animations: localStorage.getItem(DB_ANIM) || 'on',
        wordStats: getWordStats(),   // 單字答題統計
        accentColor: localStorage.getItem(DB_ACCENT) || '',
        themeMode: getThemeMode(),
        themeSchedule: getThemeSchedule(),
        loadHeat: isHeatOn() ? 'on' : 'off',
        fontSize: getFontSize(),
        dayStart: getDayOffsetMin()
    }; 

    const json = JSON.stringify(data, null, 2);
    const fileName = `我的行事曆與單字庫完整備份_${formatDate(new Date())}.json`;
    const blob = new Blob([json], { type: 'application/json' });

    try {
        // iPhone / iPad（含主畫面 App）：用分享表單，可以直接「儲存到檔案」或 iCloud 雲碟
        const file = new File([json], fileName, { type: 'application/json' });
        if (isIOSDevice() && navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: fileName });
        } else {
            triggerDownload(blob, fileName);
        }
    } catch (err) {
        if (err && err.name === 'AbortError') return false;   // 使用者關掉分享表單，不算備份完成
        triggerDownload(blob, fileName);                       // 分享失敗就改用一般下載
    }

    markBackupDone();
    return true;
}

function importData(event) {
    const file = event.target.files[0]; 
    if (!file) return; 
    
    const reader = new FileReader(); 
    reader.onload = function(e) { 
        try { 
            const data = JSON.parse(e.target.result); 
            if (data.tasks && Array.isArray(data.tasks)) { 
                // 1. 還原行事曆與其他設定
                tasks = data.tasks; 
                if (data.capacities) { capacities = data.capacities; localStorage.setItem(DB_CAPS, JSON.stringify(capacities)); } 
                if (data.recentColors) { recentColors = data.recentColors; localStorage.setItem(DB_COLORS, JSON.stringify(recentColors)); } 
                
                if (Array.isArray(data.quickPresets)) { quickPresets = data.quickPresets; savePresets(); }

                // 2. 直接還原雙層單字庫 (如果備份檔裡有就直接覆蓋)
                if (Array.isArray(data.vocabBanks_V5)) {
                    vocabBanks = data.vocabBanks_V5;
                    saveVocabBanks();
                }

                if (data.wrongBook && typeof data.wrongBook === 'object' && !Array.isArray(data.wrongBook)) {
                    saveWrongBook(data.wrongBook);
                }

                if (Array.isArray(data.scanPromptPresets)) saveScanPresets(data.scanPromptPresets.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.prompt === 'string'));

                // 舊版備份的單字欄位（meaning）升級為 meanings
                migrateWordShapes();

                // FSRS 複習進度（舊備份沒有就清空）
                replaceFsrsCards(data.fsrsCards);
                if (data.fsrsSettings && typeof data.fsrsSettings === 'object') {
                    if (data.fsrsSettings.retention) localStorage.setItem(DB_FSRS_RETENTION, String(data.fsrsSettings.retention));
                    if (data.fsrsSettings.maxInterval) localStorage.setItem(DB_FSRS_MAXINT, String(data.fsrsSettings.maxInterval));
                    if (data.fsrsSettings.dailyCap) localStorage.setItem(DB_FSRS_DAILYCAP, String(data.fsrsSettings.dailyCap)); else localStorage.removeItem(DB_FSRS_DAILYCAP);
                    if (data.fsrsSettings.balance === 'on' || data.fsrsSettings.balance === 'off') localStorage.setItem(DB_FSRS_BALANCE, data.fsrsSettings.balance);
                    if (Array.isArray(data.fsrsSettings.rest)) saveFsrsRest(data.fsrsSettings.rest);
                }

                // v1.4.0 以前的備份：舊的階段計畫收成固定間隔計畫，單字依已完成的階段加入 FSRS
                lazySeries = Array.isArray(data.lazySeries) ? data.lazySeries : [];
                migrateLegacySchedule();
                migrateUnitPlansToOwnType();
                migrateLegacyVocabPlansToNormal();
                if (typeof migrateLegacyVocabBanksToPaths === 'function') migrateLegacyVocabBanksToPaths();
                lazyMigrationNote = '';
                migratedOriginals = [];
                if (migrationError) { alert('舊資料遷移失敗（備份的資料沒有被改動）：' + migrationError); migrationError = ''; }
                processLazySeries();   // 備份裡的懶惰填充：排入今天到期的單元

                // 3. 處理主題顏色 
                if (data.theme) { 
                    localStorage.setItem(DB_THEME, data.theme); 
                    if (data.theme === 'light') document.body.classList.add('light-theme'); 
                    else document.body.classList.remove('light-theme'); 
                    if (typeof updateThemeButtonText === 'function') updateThemeButtonText(); 
                } 
                
                if (typeof data.palette === 'string') localStorage.setItem(DB_PALETTE, normalizePalette(data.palette));
                if (data.animations === 'on' || data.animations === 'off') localStorage.setItem(DB_ANIM, data.animations);
                if (data.wordStats && typeof data.wordStats === 'object' && !Array.isArray(data.wordStats)) saveWordStats(data.wordStats);
                if (typeof data.accentColor === 'string') {
                    if (/^#[0-9a-fA-F]{6}$/.test(data.accentColor)) localStorage.setItem(DB_ACCENT, data.accentColor);
                    else localStorage.removeItem(DB_ACCENT);
                }
                if (['manual', 'system', 'schedule'].includes(data.themeMode)) localStorage.setItem(DB_THEME_MODE, data.themeMode);
                if (data.themeSchedule && /^\d\d:\d\d$/.test(data.themeSchedule.from) && /^\d\d:\d\d$/.test(data.themeSchedule.to)) {
                    localStorage.setItem(DB_THEME_SCHEDULE, JSON.stringify(data.themeSchedule));
                }
                if (data.loadHeat === 'on' || data.loadHeat === 'off') localStorage.setItem(DB_HEAT, data.loadHeat);
                if (['small', 'medium', 'large'].includes(data.fontSize)) localStorage.setItem(DB_FONT, data.fontSize);
                if (Number.isFinite(data.dayStart) && data.dayStart > 0) localStorage.setItem(DB_DAY_START, String(data.dayStart));
                else localStorage.removeItem(DB_DAY_START);
                applyAppearance();
                initAppearanceExtras_afterImport();

                // 4. 儲存並重新渲染所有畫面 
                saveAndRefresh(); 
                renderCapacities(); 
                renderRecentColors(); 
                
                if (typeof renderVocabManager === 'function') {
                    renderVocabManager(); // 如果有單字庫總覽頁面，順便重新渲染
                }

                alert("完整資料（含行事曆與單字庫）還原成功！"); 
                closeModal('tools-modal'); 
            } else { 
                alert("無效的備份檔案格式！"); 
            } 
        } catch (err) { 
            alert("讀取檔案失敗，檔案可能損毀。"); 
        } 
    }; 
    reader.readAsText(file); 
    event.target.value = ''; 
}

// 匯入備份後，重新套用自動深淺色與重點色（不重複註冊計時器）
function initAppearanceExtras_afterImport() {
    applyFontSize();
    setThemeMode(getThemeMode());
    applyAccentColor();
    syncAppearanceExtraControls();
}

const savedTheme = localStorage.getItem(DB_THEME);
if (savedTheme === 'light') {
    document.body.classList.add('light-theme');
}
updateThemeButtonText();

migrateLegacySchedule();   // 舊版間隔複習 / 懶惰填充：轉成固定間隔計畫（沒有舊資料就不做事）
if (migrateUnitPlansToOwnType()) saveAllData();   // 舊的單一單元計畫改成獨立類型
if (migrateLegacyVocabPlansToNormal()) saveAllData();
processLazySeries();       // 懶惰填充：排入今天到期的單元（沒有懶惰填充系列就不做事）
renderCapacities();
renderRecentColors();
renderCalendar();
applyAppearance();
initAppearanceExtras();   // 自動深淺色、重點色、離線 App
bindProgressBar('vocab-progress', 'vocab-progress-fill');
bindProgressBar('quiz-progress', 'quiz-progress-fill');
switchView('today');
setTimeout(() => {
    try {
        const paths = typeof getActiveLearningPaths === 'function' ? getActiveLearningPaths() : [];
        const count = document.getElementById('active-path-count');
        if (count) count.textContent = String(paths.length);
    } catch (e) { /* 路徑入口不影響今天畫面 */ }
}, 0);
setTimeout(checkBackupReminder, 1200);
if (migrationError || lazyMigrationNote) setTimeout(() => {
    if (migrationError) {
        alert('舊資料遷移失敗，資料沒有被改動，下次開啟會再試一次。\n原因：' + migrationError);
        migrationError = '';
        return;
    }
    const note = lazyMigrationNote;
    lazyMigrationNote = '';
    if (migratedOriginals.length > 0) {
        const raw = prompt(note + '\n\n舊單字目前是「一天最多複習 30 個」。想改成一天最多幾個？（按取消就維持 30）', '30');
        const n = parseInt(raw, 10);
        if (Number.isFinite(n) && n >= 1 && n !== 30) { fsrsSpreadList(migratedOriginals, n); saveFsrsCards(); refreshFsrsViews(); }
        migratedOriginals = [];
    } else {
        alert(note);
    }
}, 800);

// App 放在背景或開著過了換日時間時，「今天」與日曆的標記要跟著換日
function checkDayRollover() {
    if (todayString() === lastRenderedDate) return;
    processLazySeries();   // 換日了：懶惰填充排入新的一天到期的單元
    renderCalendar();
    renderToday();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkDayRollover(); });
setInterval(checkDayRollover, 60000);

// ============================================
// 長按拖曳核心邏輯 (Drag and Drop)
// ============================================
let dragTimer = null;
let isDragging = false;
let dragGhost = null;
let draggedTaskId = null;
let targetDateStr = null;
let startX = 0, startY = 0;

function initDrag(e, taskId) {
    if (e.target.tagName.toLowerCase() === 'button') return;
    
    draggedTaskId = taskId;
    let touch = e.type.includes('touch') ? e.touches[0] : e;
    startX = touch.clientX;
    startY = touch.clientY;
    let targetEl = e.currentTarget;

    dragTimer = setTimeout(() => {
    isDragging = true;
    if (navigator.vibrate) navigator.vibrate(50);
    
    document.getElementById('day-modal').style.opacity = '0';
    document.getElementById('day-modal').style.pointerEvents = 'none';
    
    dragGhost = targetEl.cloneNode(true);
    dragGhost.className = 'task-item drag-ghost';
    dragGhost.style.width = targetEl.offsetWidth + 'px';
    document.body.appendChild(dragGhost);
    
    moveGhost(startX, startY);

    document.addEventListener('touchmove', handleDragMove, {passive: false});
    document.addEventListener('touchend', handleDragEnd);
    document.addEventListener('mousemove', handleDragMove, {passive: false});
    document.addEventListener('mouseup', handleDragEnd);
    }, 400);

    document.addEventListener('touchmove', cancelDrag, {once: true});
    document.addEventListener('touchend', cancelDrag, {once: true});
    document.addEventListener('mousemove', cancelDrag, {once: true});
    document.addEventListener('mouseup', cancelDrag, {once: true});
}

function cancelDrag(e) {
    if (e && e.type.includes('move')) {
    let touch = e.type.includes('touch') ? e.touches[0] : e;
    if (Math.abs(touch.clientX - startX) < 10 && Math.abs(touch.clientY - startY) < 10) return;
    }
    clearTimeout(dragTimer);
}

function moveGhost(x, y) {
    if (!dragGhost) return;
    dragGhost.style.left = (x - (dragGhost.offsetWidth / 2)) + 'px';
    dragGhost.style.top = (y - 30) + 'px'; 
}

function handleDragMove(e) {
    if (!isDragging) return;
    e.preventDefault(); 
    let touch = e.type.includes('touch') ? e.touches[0] : e;
    moveGhost(touch.clientX, touch.clientY);

    dragGhost.style.display = 'none'; 
    let elemUnder = document.elementFromPoint(touch.clientX, touch.clientY);
    dragGhost.style.display = 'flex';

    document.querySelectorAll('.day-cell').forEach(c => c.classList.remove('drag-over'));
    if (elemUnder) {
    let cell = elemUnder.closest('.day-cell');
    if (cell) {
        cell.classList.add('drag-over');
        targetDateStr = cell.getAttribute('data-date');
    } else {
        targetDateStr = null;
    }
    }
}

function handleDragEnd(e) {
    if (!isDragging) return;
    isDragging = false;
    
    if (dragGhost) {
    dragGhost.remove();
    dragGhost = null;
    }
    dragGhost = null;
    document.querySelectorAll('.day-cell').forEach(c => c.classList.remove('drag-over'));
    
    const modal = document.getElementById('day-modal');
    modal.style.opacity = '1';
    modal.style.pointerEvents = '';

    document.removeEventListener('touchmove', handleDragMove);
    document.removeEventListener('touchend', handleDragEnd);
    document.removeEventListener('mousemove', handleDragMove);
    document.removeEventListener('mouseup', handleDragEnd);

    if (targetDateStr && targetDateStr !== selectedDateStr) {
    let task = tasks.find(t => t.id === draggedTaskId);
    if (task) {
        task.dueDate = targetDateStr;
        saveAndRefresh();
        
        document.getElementById('day-modal').style.pointerEvents = '';
        closeModal('day-modal'); 
    }
    } else {
    document.getElementById('day-modal').style.opacity = '1';
    document.getElementById('day-modal').style.pointerEvents = '';
    }
}

// 2. 渲染任務列表中按鈕的判定 logic (替換原本 Modal 內的任務渲染)
function renderTaskButtons(task) {
    // 開啟輔助記憶（單字背誦）的任務
    if (task.enableVocab) {
        // 第一階段且尚未輸入單字：只能先輸入單字
        const needsInput = task.stage === 1 && (!task.vocabState || /^need[_-]input$/.test(task.vocabState));
        if (needsInput) {
            return iconBtn('squarePen', '輸入單字', `openVocabInput('${task.id}')`)
                + iconBtn('trash', '刪除', `deleteTask('${task.id}')`, { cls: 'delete-btn' });
        }
        // 其餘情形（包含第一階段輸入完單字後）一律為：檢視 / 開始 / 刪除
        return iconBtn('eye', '檢視單字', `viewVocabWords('${task.id}')`)
            + iconBtn('play', '開始', `startVocabSession('${task.id}')`)
            + iconBtn('trash', '刪除', `deleteTask('${task.id}')`, { cls: 'delete-btn' });
    }

    if (task.type === 'vocab_review') {
        // 不另外包一層容器，讓按鈕直接排在 .task-actions 裡，間距與其他任務一致
        return iconBtn('eye', '檢視單字', `viewVocabWords('${task.id}')`)
            + iconBtn(task.isCompleted ? 'checkCircle' : 'check', task.isCompleted ? '已完成' : '完成', `toggleTaskComplete('${task.id}')`, { style: task.isCompleted ? 'opacity: 0.6;' : '' })
            + iconBtn('trash', '刪除', `deleteTask('${task.id}')`, { cls: 'delete-btn' });
    }

    // 一般讀書與考試：可以編輯（週期計畫要到「進階工具」編輯）
    const editBtn = (task.type === 'study' || task.type === 'exam')
        ? iconBtn('pencil', '編輯', `openEditTask('${task.id}')`)
        : '';
    return iconBtn(task.isCompleted ? 'checkCircle' : 'check', task.isCompleted ? '已完成' : '完成', `toggleComplete('${task.id}')`, { style: task.isCompleted ? 'opacity: 0.6;' : '' })
        + editBtn
        + iconBtn('trash', '刪除', `deleteTask('${task.id}')`, { cls: 'delete-btn' });
}

function toggleTaskComplete(taskId) {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  task.isCompleted = !task.isCompleted;
  if (task.isCompleted) {
    justCompletedId = taskId;
    if (typeof celebrateComplete === 'function') celebrateComplete(task);   // 光環 + 粒子（今天全部完成更盛大）
  }
  // saveAndRefresh 會一併刷新日曆、今天畫面與（若開著的）日期視窗
  saveAndRefresh();
  justCompletedId = null;
}


// ============================================
// 外觀：配色與動畫（設定在「進階工具」）
// ============================================
function applyAppearance() {
    const stored = localStorage.getItem(DB_PALETTE);
    const palette = normalizePalette(stored);
    if (stored && stored !== palette) localStorage.setItem(DB_PALETTE, palette);   // 舊版的墨綠紙／靜謐藍紫／書頁 → 柔和
    const animOff = localStorage.getItem(DB_ANIM) === 'off';

    document.body.dataset.palette = palette;
    document.body.classList.toggle('no-anim', animOff);
    document.querySelectorAll('.palette-opt').forEach(b => b.classList.toggle('active', b.dataset.palette === palette));
    const toggle = document.getElementById('anim-toggle');
    if (toggle) toggle.checked = !animOff;
    if (typeof syncThemeColorMeta === 'function') syncThemeColorMeta();
    if (typeof applyToolButtonColors === 'function') applyToolButtonColors();
    if (typeof notifyAppearanceChanged === 'function') notifyAppearanceChanged();
}

function setPalette(name) {
    localStorage.setItem(DB_PALETTE, name);
    applyAppearance();
}

function setAnimations(on) {
    localStorage.setItem(DB_ANIM, on ? 'on' : 'off');
    applyAppearance();
}

// 列表第一次出現時讓項目依序進場（之後的重新渲染不再重播，避免打勾時整排閃動）
function staggerIn(el) {
    if (!el) return;
    el.classList.add('stagger');
    clearTimeout(el._staggerTimer);
    el._staggerTimer = setTimeout(() => el.classList.remove('stagger'), 900);
}

// 進度條：監看「3 / 10」這類進度文字，不必改動出題邏輯
function bindProgressBar(textId, fillId) {
    const text = document.getElementById(textId);
    const fill = document.getElementById(fillId);
    if (!text || !fill) return;
    const update = () => {
        const m = text.textContent.match(/(\d+)\s*\/\s*(\d+)/);
        fill.style.width = m && +m[2] > 0 ? Math.min(100, (+m[1] / +m[2]) * 100) + '%' : '0%';
    };
    new MutationObserver(update).observe(text, { childList: true, characterData: true, subtree: true });
    update();
}

// 說明頁的圖示對照表
renderStaticIcons();


// ============================================
// 週期計畫：隨時新增或刪除單元（進階工具 > 週期計畫管理 > 單元清單）
// ============================================
const expandedSeriesUnits = new Set();

function toggleSeriesUnitsOpen(groupId, open) {
    if (open) expandedSeriesUnits.add(groupId); else expandedSeriesUnits.delete(groupId);
}

// 系列目前的單元：日曆上有計畫的單元，加上懶惰填充中還沒排入的單元（依第一個計畫的日期排序）
function getSeriesUnits(groupId) {
    const byTitle = new Map();
    tasks.filter(t => t.type === 'periodic' && t.groupId === groupId).forEach(t => {
        let u = byTitle.get(t.title);
        if (!u) { u = { title: t.title, vocabBankId: null, first: t.dueDate }; byTitle.set(t.title, u); }
        if (t.vocabBankId) u.vocabBankId = t.vocabBankId;
        if (t.dueDate < u.first) u.first = t.dueDate;
    });
    const units = Array.from(byTitle.values()).sort((a, b) => a.first.localeCompare(b.first));
    const s = lazySeries.find(x => x.groupId === groupId);
    if (s) (s.units || []).slice(s.next || 0).forEach(u => {
        if (!byTitle.has(u.title)) units.push({ title: u.title, vocabBankId: u.vocabBankId || null, first: '9999', lazy: true });
    });
    return units;
}

function renderSeriesUnitsHtml(groupId) {
    const units = getSeriesUnits(groupId);
    const rows = units.map((u, i) => `
        <div style="display:flex; align-items:center; gap:8px; padding:4px 0; border-bottom:1px dashed var(--border);">
            <span style="flex:1; min-width:0; overflow-wrap:anywhere; font-size:0.85rem;">${escapeHtml(u.title)}${u.lazy ? '（尚未排入）' : ''}</span>
            ${iconBtn('trash', '刪除單元', `deleteSeriesUnit('${groupId}', ${i})`, { cls: 'delete-btn' })}
        </div>`).join('');
    return `<details class="scan-adv" style="width:100%;"${expandedSeriesUnits.has(groupId) ? ' open' : ''} ontoggle="toggleSeriesUnitsOpen('${groupId}', this.open)">
        <summary>單元（${units.length}）</summary>
        <div style="margin-top:8px;">${rows || '<div style="opacity:.6; font-size:.85rem;">沒有單元</div>'}
            <button type="button" class="action-btn" style="width:100%; margin-top:8px; border:1px dashed var(--border);" onclick="addSeriesUnit('${groupId}')">＋ 新增單元</button>
        </div>
    </details>`;
}

function addSeriesUnit(groupId) {
    const s = lazySeries.find(x => x.groupId === groupId);
    const groupTasks = tasks.filter(t => t.type === 'periodic' && t.groupId === groupId);
    const sample = s || groupTasks.find(t => !t.isCompleted) || groupTasks[0];
    if (!sample) return;
    const units = getSeriesUnits(groupId);
    const groupName = sample.groupName || '';
    const enableVocab = !!sample.enableVocab;

    // 預設名稱：「前綴 + 最大編號 + 1」；單元名稱沒有編號就用單元數 + 1
    let defTitle = `${groupName} ${units.length + 1}`;
    let maxN = -1, prefix = '';
    units.forEach(u => {
        const mt = String(u.title).match(/^(.*?)(\d+)\s*$/);
        if (mt && parseInt(mt[2], 10) > maxN) { maxN = parseInt(mt[2], 10); prefix = mt[1]; }
    });
    if (maxN >= 0) defTitle = prefix + (maxN + 1);

    const input = prompt('新單元的名稱：', defTitle);
    if (input === null) return;
    const title = input.trim();
    if (!title) return alert('請輸入單元名稱。');
    if (units.some(u => u.title === title)) return alert('這個系列已經有同名的單元了。');

    // 輔助記憶：沿用同名單字庫單元，沒有就建立（放在同系列的單字庫主題底下）
    let vocabBankId = null;
    if (enableVocab) {
        const existing = findUnitByName(title);
        if (existing) {
            vocabBankId = existing.id;
        } else {
            const sib = units.find(u => u.vocabBankId);
            const sibGroup = sib ? findGroupByUnitId(sib.vocabBankId) : null;
            const sibUnit = sib ? doubleFind(sib.vocabBankId) : null;
            vocabBankId = crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString());
            vocabBanks = doublePush(vocabBanks, {
                groupId: sibGroup ? sibGroup.groupId : groupId,
                groupName: sibGroup ? sibGroup.groupName : groupName,
                id: vocabBankId, name: title, words: [],
                vocabFont: (sibUnit && sibUnit.vocabFont) || 'default'
            });
            saveVocabBanks();
        }
    }

    let message;
    if (s) {
        s.units.push({ title: title, vocabBankId: vocabBankId });   // 懶惰填充：接在最後，之後依負荷逐步放出
        message = `已新增單元「${title}」，會依每日負荷逐步排入。`;
    } else {
        // 排在系列最後一個單元之後隔一個生成間隔（最早今天），當天負荷滿了就順延
        const todayStr = todayString();
        const iv = getGroupIntervalValue(groupId);
        const lastDate = groupTasks.filter(t => (t.stage || 1) === 1).map(t => t.dueDate).sort().pop();
        let target = todayStr;
        if (lastDate) {
            const cand = addDaysStr(lastDate, Math.ceil(iv));
            if (cand > target) target = cand;
        }
        const ds = findAvailableDate(parseDateStr(target), sample.weight || 0, []);
        tasks.push(makePlanTask(
            { groupId: groupId, groupName: groupName, color: sample.color, weight: sample.weight || 0, enableVocab: enableVocab, interval: iv },
            { title: title, vocabBankId: vocabBankId }, ds));
        message = `已新增單元「${title}」，排在 ${ds}。`;
    }
    saveAndRefresh();
    openToolsModal();
    alert(message);
}

async function deleteSeriesUnit(groupId, idx) {
    const u = getSeriesUnits(groupId)[idx];
    if (!u) return;
    if (!(await swipeConfirm(`要刪除單元「${u.title}」嗎？\n它在日曆上所有的計畫（含待複習單字任務）都會移除。單字庫不會被刪除。`, { title: '刪除單元', label: '往右滑動刪除', danger: true }))) return;
    const reviewTitle = `待複習單字 (${u.title})`;
    tasks = tasks.filter(t => !(t.groupId === groupId && ((t.type === 'periodic' && t.title === u.title) || (t.type === 'vocab_review' && t.title === reviewTitle))));

    const s = lazySeries.find(x => x.groupId === groupId);
    if (s) {
        for (let i = s.units.length - 1; i >= 0; i--) {
            if (s.units[i].title !== u.title) continue;
            if (i >= s.next) s.units.splice(i, 1);   // 還沒排入：直接拿掉（已排入的保留位置，索引才不會錯）
        }
        if (s.next >= s.units.length) lazySeries = lazySeries.filter(x => x !== s);
    }
    saveAndRefresh();
    openToolsModal();
}
