// tasks / vocabBanks 已由 config-state.js 載入，這裡只載入其餘設定
capacities = JSON.parse(localStorage.getItem(DB_CAPS) || '[5,5,5,5,5,5,5]');
recentColors = JSON.parse(localStorage.getItem(DB_COLORS) || '["#7d9d98", "#d0a977", "#a99bb8"]');
quickPresets = [];
try { quickPresets = JSON.parse(localStorage.getItem(DB_PRESETS) || '[]'); } catch (e) { quickPresets = []; }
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
        <input type="number" value="${capacities[idx]}" onchange="updateCapacity(${idx}, this.value)">
    </div>
    `).join('');
}

function updateCapacity(index, val) {
    capacities[index] = parseInt(val) || 0;
    localStorage.setItem(DB_CAPS, JSON.stringify(capacities));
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
    const todayStr = formatDate(new Date());
    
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
    let today = new Date();
    today.setHours(0,0,0,0);
    
    let diffTime = examDate - today;
    let diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
    
    banner.className = 'exam-countdown-banner' + (diffDays <= 3 ? ' urgent' : '');
    if (diffDays === 0) {
    banner.innerHTML = `<span>[倒數] ${escapeHtml(nextExam.title)} 就在今天！</span><span>考試加油！</span>`;
    } else {
    banner.innerHTML = `<span>[倒數] ${escapeHtml(nextExam.title)}</span><span>還有 ${diffDays} 天 (${nextExam.dueDate})</span>`;
    }
}

function renderCalendar() {
    updateExamCountdown();
    const grid = document.getElementById('calendar-grid');
    grid.innerHTML = '';
    const today = new Date();
    today.setHours(0,0,0,0);
    const todayStr = formatDate(today);
    
    let startMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    
    for (let m = 0; m < 13; m++) {
    let currentMonth = new Date(startMonth.getFullYear(), startMonth.getMonth() + m, 1);
    let year = currentMonth.getFullYear();
    let month = currentMonth.getMonth();
    
    const monthTitle = document.createElement('div');
    monthTitle.className = 'month-divider';
    monthTitle.innerText = `${year}年 ${month + 1}月`;
    grid.appendChild(monthTitle);
    
    let firstDayIndex = new Date(year, month, 1).getDay();
    let daysInMonth = new Date(year, month + 1, 0).getDate();
    
    for (let i = 0; i < firstDayIndex; i++) grid.appendChild(document.createElement('div'));
    
    for (let d = 1; d <= daysInMonth; d++) {
        let dateObj = new Date(year, month, d);
        dateObj.setHours(0,0,0,0);
        let dateStr = formatDate(dateObj);
        
        let cell = document.createElement('div');
        cell.className = 'day-cell';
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
        
        cell.innerHTML = `<div class="day-num">${d}</div><div class="dots-container">${dotsHtml}</div>`;
        cell.onclick = () => openDayModal(dateStr);
        grid.appendChild(cell);
    }
    }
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
    localStorage.setItem(DB_PRESETS, JSON.stringify(quickPresets));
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
    document.getElementById('task-type').value = p.type || 'study';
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

function openAddTaskModal(origin = 'day') {
    addTaskOrigin = origin;
    // 從「今天」畫面新增時，沒有經過日期視窗，日期要自己指定為今天
    if (origin === 'today') selectedDateStr = formatDate(new Date());
    closeModal('day-modal');
    document.getElementById('task-type').value = 'study';
    document.getElementById('task-title').value = '';
    document.getElementById('preset-name').value = '';
    renderPresetSelect('');
    toggleFormFields();
    openModal('add-modal');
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
function buildTaskItemsHtml(dayTasks, draggable) {
    const entries = [];
    const groupEntries = new Map();
    dayTasks.forEach(t => {
        if (!t.groupId) { entries.push({ items: [t] }); return; }
        let g = groupEntries.get(t.groupId);
        if (!g) { g = { groupId: t.groupId, items: [] }; groupEntries.set(t.groupId, g); entries.push(g); }
        g.items.push(t);
    });
    return entries.map((entry, i) => (
        entry.items.length < 2
            ? renderSingleTaskItem(entry.items[0], i, draggable)
            : renderTaskGroup(entry, i, draggable)
    )).join('');
}

function renderTaskGroup(entry, i, draggable) {
    const items = entry.items;
    const key = `${items[0].dueDate}|${entry.groupId}`;
    const name = (items.find(t => t.groupName) || {}).groupName || items[0].title;
    const total = items.length;
    const done = items.filter(t => t.isCompleted).length;
    const allDone = done === total;
    const weightSum = items.reduce((s, t) => s + (Number(t.weight) || 0), 0);
    const color = items[0].color;
    const open = expandedTaskGroups.has(key);
    const children = items.map((t, j) => renderSingleTaskItem(t, j, draggable)).join('');

    return `
    <div class="task-group ${open ? 'open' : ''} ${allDone ? 'all-done' : ''}" data-gkey="${escapeHtml(key)}" style="--i:${i}">
        <div class="task-item task-group-head ${allDone ? 'completed' : ''}" style="border-left-color: ${color}" onclick="toggleTaskGroup(this.closest('.task-group'))">
            <div class="task-info">
                <div class="task-title">${escapeHtml(name)}</div>
                <div class="task-meta">${total} 個計畫 | 已完成 ${done}/${total} | 負荷: ${weightSum}</div>
            </div>
        </div>
        <button class="task-group-toggle" style="border-left-color: ${color}" onclick="toggleTaskGroup(this.closest('.task-group'))" aria-label="展開或收合"><span>▾</span></button>
        <div class="task-group-body">${children}</div>
    </div>
    `;
}

function renderSingleTaskItem(t, i, draggable) {
    let badge = t.type === 'exam' ? '[警戒] 考試' : (t.type === 'periodic' ? `[階段 ${t.stage}]` : '[讀書]');
    let colorStyle = t.type !== 'exam' ? t.color : 'var(--exam-red)';
    const dragAttrs = draggable
        ? `onmousedown="initDrag(event, '${t.id}')" ontouchstart="initDrag(event, '${t.id}')"`
        : '';

    // 進場動畫（stagger）會把透明度動畫成 1，播完移除後已完成的項目才瞬間變淡。
    // 已完成的項目直接不播進場動畫，一開始就是淡色；剛打勾的那一項保留完成動畫。
    const noEnterAnim = (t.isCompleted && t.id !== justCompletedId) ? ' animation: none;' : '';

    return `
    <div class="task-item ${t.isCompleted ? 'completed' : ''} ${t.id === justCompletedId ? 'just-done' : ''}" style="--i:${i}; border-left-color: ${colorStyle};${noEnterAnim}" ${dragAttrs}>
        <div class="task-info">
        <div class="task-title">${escapeHtml(t.title)}</div>
        <div class="task-meta">${badge} | 負荷: ${t.weight || 0}</div>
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
    
    if (dayTasks.length === 0) {
    list.innerHTML = '<div style="color:var(--sub-text); text-align:center;">無排定計畫。</div>';
    return;
    }

    list.innerHTML = buildTaskItemsHtml(dayTasks, true);
}

// 「今天」畫面：等同於原本在日曆點今天會看到的內容
function renderToday() {
    const todayStr = formatDate(new Date());
    lastRenderedDate = todayStr;

    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    const dateEl = document.getElementById('today-date');
    if (dateEl) dateEl.innerText = `今天　${todayStr}（${weekdays[new Date().getDay()]}）`;

    const list = document.getElementById('today-task-list');
    if (!list) return;
    const dayTasks = tasks.filter(t => t.dueDate === todayStr);

    if (dayTasks.length === 0) {
    list.innerHTML = '<div style="color:var(--sub-text); text-align:center;">今天沒有排定計畫。</div>';
    return;
    }
    list.innerHTML = buildTaskItemsHtml(dayTasks, false);
}

// 底部切換列：今天 / 日曆 / 單字
function switchView(name) {
    currentView = name;
    ['today', 'calendar', 'vocab'].forEach(v => {
        document.getElementById('view-' + v).classList.toggle('active', v === name);
    });
    document.querySelectorAll('#bottom-nav .nav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.view === name);
    });

    document.getElementById('bottom-nav').style.setProperty('--idx', ['today', 'calendar', 'vocab'].indexOf(name));

    if (name === 'today') { staggerIn(document.getElementById('today-task-list')); renderToday(); }
    if (name === 'vocab' && typeof renderVocabManager === 'function') {
        staggerIn(document.getElementById('vocab-group-list'));
        renderVocabManager();
    }
    if (name === 'calendar' && !calendarInitScrolled) {
        // 日曆畫面第一次顯示時才捲動（隱藏狀態下設定 scrollTop 無效）
        calendarInitScrolled = true;
        document.getElementById('calendar-scroll').scrollTop = 200;
    }
}

function toggleComplete(id) {
    let t = tasks.find(x => x.id === id);
    if (t) { t.isCompleted = !t.isCompleted; if (t.isCompleted) justCompletedId = id; }
    saveAndRefresh();
    justCompletedId = null;
}

function deleteTask(id) {
    if(confirm('確定要刪除？')) {
    tasks = tasks.filter(x => x.id !== id);
    saveAndRefresh();
    }
}

function getDailyLoad(dateStr, pendingTasks = []) {
    let load1 = tasks.filter(t => t.dueDate === dateStr && !t.isCompleted && t.type !== 'exam')
                .reduce((sum, t) => sum + (t.weight || 0), 0);
    let load2 = pendingTasks.filter(t => t.dueDate === dateStr && !t.isCompleted && t.type !== 'exam')
                .reduce((sum, t) => sum + (t.weight || 0), 0);
    return load1 + load2;
}

function findAvailableDate(targetDateObj, weightToAdd, pendingTasks = []) {
    let curr = new Date(targetDateObj);
    // 最多往後找 2 年；若負荷設定讓任何一天都放不下，就退回原本的目標日
    for (let i = 0; i < 730; i++) {
        let dateStr = formatDate(curr);
        let maxCap = capacities[curr.getDay()];
        if (getDailyLoad(dateStr, pendingTasks) + weightToAdd <= maxCap) return dateStr;
        curr.setDate(curr.getDate() + 1);
    }
    return formatDate(targetDateObj);
}

function saveNewTask() {
    const type = document.getElementById('task-type').value;
    const title = document.getElementById('task-title').value.trim();
    const weight = parseInt(document.getElementById('task-weight').value) || 0;
    const color = document.getElementById('task-color').value;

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
        const interval = parseInt(document.getElementById('task-interval').value) || 1;
        const enableVocab = document.getElementById('enable-vocab').checked || false;
        
        let baseDate = parseDateStr(selectedDateStr);
        let groupId = "G_" + Date.now().toString();
        let newTasks = [];
        let maxDate = new Date(baseDate);
        
        const createdUnitIds = []; // 本次新建的單元，使用者取消時要還原

        for (let u = startUnit; u < startUnit + units; u++) {
            let unitTitle = `${title} ${u}`; // 例如: "N3 核心單字 1"
            
            // 關鍵修正：每一個單元獨立處理自己的 vocabBank
            let vocabBankId = null;
            if (enableVocab) {
                let existingBank = findUnitByName(unitTitle);
                
                if (existingBank) {
                    vocabBankId = existingBank.id;
                } else {
                    vocabBankId = crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString());
                    const newBank = {
                        groupId: groupId,
                        groupName: title,
                        id: vocabBankId,
                        name: unitTitle, // 用精準的單元名稱命名
                        words: [],       // 初始空白單字
                        vocabFont: document.getElementById('vocab-font-type')?.value || 'default'
                    };
                    vocabBanks = doublePush(vocabBanks, newBank);
                    createdUnitIds.push(vocabBankId);
                }
            }

            let firstStudyDate = new Date(baseDate);
            firstStudyDate.setDate(firstStudyDate.getDate() + (u - startUnit) * interval);
            
            let actualFirstDateStr = findAvailableDate(firstStudyDate, weight, newTasks);
            let lastScheduledDateObj = parseDateStr(actualFirstDateStr);
            let lastIntervalDays = 0;
            
            REVIEW_INTERVALS.forEach((intervalDays, stageIndex) => {
                let daysToAdd = intervalDays - lastIntervalDays;
                let idealReviewDate = new Date(lastScheduledDateObj);
                idealReviewDate.setDate(idealReviewDate.getDate() + daysToAdd);
                
                let scheduledReviewDateStr = findAvailableDate(idealReviewDate, weight, newTasks);
                let scheduledDateObj = parseDateStr(scheduledReviewDateStr);
                if(scheduledDateObj > maxDate) maxDate = scheduledDateObj;
                
                // 每個階段的任務，都要綁定屬於該單元的 vocabBankId
                newTasks.push({
                    id: Date.now().toString() + Math.random().toString(),
                    groupId: groupId, 
                    groupName: title, 
                    type: 'periodic', 
                    title: unitTitle, 
                    stage: stageIndex + 1, 
                    enableVocab: enableVocab, 
                    isVocab: enableVocab && stageIndex === 0,
                    vocabBankId: enableVocab ? vocabBankId : null, 
                    dueDate: scheduledReviewDateStr, 
                    weight: weight, 
                    color: color, 
                    isCompleted: false
                });
                
                lastScheduledDateObj = scheduledDateObj;
                lastIntervalDays = intervalDays;
            });
        }
        
        let twelveMonthsLater = new Date();
        twelveMonthsLater.setMonth(twelveMonthsLater.getMonth() + 12);
        if (maxDate > twelveMonthsLater) {
            if (!confirm(`警告：因為負荷量考量，此系列排程最晚將跨越到 ${formatDate(maxDate)}，超過一年！確定要繼續嗎？`)) {
                // 取消：把剛建立的空單字庫移除，避免留下孤兒資料
                vocabBanks.forEach(g => { g.units = (g.units || []).filter(u => !createdUnitIds.includes(u.id)); });
                vocabBanks = vocabBanks.filter(g => (g.units || []).length > 0);
                return;
            }
        }

        if (createdUnitIds.length > 0) saveVocabBanks();
        tasks = tasks.concat(newTasks);
        // 記得儲存 tasks 與重新整理介面
        alert(`成功排入 ${units} 個單元！`);
    }

    closeModal('add-modal');
    saveAndRefresh();
    // 從日期視窗新增的才回到日期視窗；從「今天」畫面新增的，直接看到更新後的今天
    if (addTaskOrigin === 'day') openDayModal(selectedDateStr);
}

function openToolsModal() {
    const today = new Date();
    document.getElementById('clear-month-input').value = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}`;
    
    const pmList = document.getElementById('periodic-manager-list');
    let groups = {};
    
    tasks.forEach(t => {
        if (t.type === 'periodic' && t.groupId) {
        if (!groups[t.groupId]) groups[t.groupId] = { name: t.groupName, total: 0, completed: 0, color: t.color };
        groups[t.groupId].total++;
        if (t.isCompleted) groups[t.groupId].completed++;
        }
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
                <span style="font-weight:bold;">${escapeHtml(g.name)}</span>
                <span style="font-size:0.8rem; color:var(--sub-text);">總進度: ${g.completed}/${g.total}</span>
            </div>
            <div style="display:flex; gap:10px; width:100%;">
                <button class="action-btn delete-btn" style="flex:1;" onclick="deletePeriodicGroup('${gId}')">刪除整個群組</button>
            </div>
            </div>
        `;
    }).join('');
    }
    
    openModal('tools-modal');
}


function delayAllTasks() {
    if(!confirm("確定要將今天起的所有計畫 (不含考試) 順延一天嗎？")) return;
    const todayStr = formatDate(new Date());
    tasks.forEach(t => {
    if (t.type !== 'exam' && !t.isCompleted && t.dueDate >= todayStr) {
        let d = parseDateStr(t.dueDate);
        d.setDate(d.getDate() + 1);
        t.dueDate = formatDate(d);
    }
    });
    saveAndRefresh();
    alert("計畫已全數順延！好好休息。");
}

function clearSpecificMonth() {
    const monthVal = document.getElementById('clear-month-input').value; 
    if(!monthVal) return alert("請選擇月份");
    if(!confirm(`確定要清除 [ ${monthVal} ] 的所有計畫嗎？(考試將被保留)`)) return;
    
    tasks = tasks.filter(t => {
    if (t.dueDate.startsWith(monthVal) && t.type !== 'exam') return false;
    return true;
    });
    saveAndRefresh();
    alert(`${monthVal} 的計畫已清除！`);
    openToolsModal();
}

function deletePeriodicGroup(groupId) {
    // 刪除週期計畫只會移除行事曆上的任務，單字庫會保留
    const hasVocab = tasks.some(t => t.groupId === groupId && t.vocabBankId);
    const note = hasVocab ? "\n\n單字庫不會被刪除，如需刪除請到底部的「單字」畫面。" : "";
    if(!confirm("確定要刪除此週期計畫嗎？(所有與此相關的已排定、未排定任務都會移除)" + note)) return;
    tasks = tasks.filter(t => t.groupId !== groupId);
    saveAndRefresh();
    openToolsModal();
}

function saveAndRefresh() {
    localStorage.setItem(DB_TASKS, JSON.stringify(tasks));
    renderCalendar();
    renderToday();
    if (document.getElementById('day-modal').classList.contains('active')) {
        renderTaskList(selectedDateStr);
    }
    if (currentView === 'vocab' && typeof renderVocabManager === 'function') renderVocabManager();
}

// 切換主題函式
function toggleTheme() {
    const body = document.body;
    body.classList.toggle('light-theme');
    const isLight = body.classList.contains('light-theme');
    
    localStorage.setItem(DB_THEME, isLight ? 'light' : 'dark');
    updateThemeButtonText();
}

function updateThemeButtonText() {
    const isLight = document.body.classList.contains('light-theme');
    const btn = document.getElementById('theme-btn');
    if (btn) {
    btn.innerText = isLight ? '深色' : '淺色';
    }
}

function exportData() {
    const data = {
        tasks: tasks,
        capacities: capacities,
        recentColors: recentColors,
        quickPresets: quickPresets,
        vocabBanks_V5: vocabBanks, // 直接打包整個雙層單字庫
        theme: localStorage.getItem(DB_THEME) || 'dark',
        palette: localStorage.getItem(DB_PALETTE) || 'morandi',
        animations: localStorage.getItem(DB_ANIM) || 'on'
    }; 

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); 
    const url = URL.createObjectURL(blob); 
    const a = document.createElement('a'); 
    a.href = url; 
    a.download = `我的行事曆與單字庫完整備份_${formatDate(new Date())}.json`; 
    a.click(); 
    URL.revokeObjectURL(url); 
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

                // 舊版備份的單字欄位（meaning）升級為 meanings
                migrateWordShapes();

                // 3. 處理主題顏色 
                if (data.theme) { 
                    localStorage.setItem(DB_THEME, data.theme); 
                    if (data.theme === 'light') document.body.classList.add('light-theme'); 
                    else document.body.classList.remove('light-theme'); 
                    if (typeof updateThemeButtonText === 'function') updateThemeButtonText(); 
                } 
                
                if (PALETTES.includes(data.palette)) localStorage.setItem(DB_PALETTE, data.palette);
                if (data.animations === 'on' || data.animations === 'off') localStorage.setItem(DB_ANIM, data.animations);
                applyAppearance();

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

const savedTheme = localStorage.getItem(DB_THEME);
if (savedTheme === 'light') {
    document.body.classList.add('light-theme');
}
updateThemeButtonText();

renderCapacities();
renderRecentColors();
renderCalendar();
applyAppearance();
bindProgressBar('vocab-progress', 'vocab-progress-fill');
bindProgressBar('quiz-progress', 'quiz-progress-fill');
switchView('today');

// App 放在背景過了午夜再切回來時，「今天」與日曆的標記要跟著換日
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (formatDate(new Date()) !== lastRenderedDate) {
        renderCalendar();
        renderToday();
    }
});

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

function toggleVocabFontOption() {
    const isChecked = document.getElementById('enable-vocab').checked;
    document.getElementById('font-option-box').style.display = isChecked ? 'flex' : 'none';
}

// 2. 渲染任務列表中按鈕的判定 logic (替換原本 Modal 內的任務渲染)
function renderTaskButtons(task) {
    // 開啟輔助記憶（單字背誦）的任務
    if (task.enableVocab) {
        // 第一階段且尚未輸入單字：只能先輸入單字
        const needsInput = task.stage === 1 && (!task.vocabState || /^need[_-]input$/.test(task.vocabState));
        if (needsInput) {
            return `
                <button class="action-btn" onclick="openVocabInput('${task.id}')">輸入單字</button>
                <button class="action-btn delete-btn" onclick="deleteTask('${task.id}')">刪除</button>`;
        }
        // 其餘情形（包含第一階段輸入完單字後）一律為：檢視 / 開始 / 刪除
        return `
            <button class="action-btn" onclick="viewVocabWords('${task.id}')">檢視</button>
            <button class="action-btn" onclick="startVocabSession('${task.id}')">開始</button>
            <button class="action-btn delete-btn" onclick="deleteTask('${task.id}')">刪除</button>
        `;
    }

    if (task.type === 'vocab_review') {
        const completeBtnText = task.isCompleted ? '已完成' : '完成';
        const completeBtnStyle = task.isCompleted ? 'opacity: 0.6;' : '';

        // 不另外包一層容器，讓按鈕直接排在 .task-actions 裡，間距與其他任務一致
        return `
            <button class="action-btn" onclick="viewVocabWords('${task.id}')">檢視</button>
            <button class="action-btn" onclick="toggleTaskComplete('${task.id}')" style="${completeBtnStyle}">${completeBtnText}</button>
            <button class="action-btn delete-btn" onclick="deleteTask('${task.id}')">刪除</button>
        `;
    }

    // 原本的任務按鈕渲染
    return `
        <button class="action-btn" onclick="toggleComplete('${task.id}')">${task.isCompleted ? '已完成' : '完成'}</button>
        <button class="action-btn delete-btn" onclick="deleteTask('${task.id}')">刪除</button>
        `;
}

function toggleTaskComplete(taskId) {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;

  task.isCompleted = !task.isCompleted;
  if (task.isCompleted) justCompletedId = taskId;
  // saveAndRefresh 會一併刷新日曆、今天畫面與（若開著的）日期視窗
  saveAndRefresh();
  justCompletedId = null;
}


// ============================================
// 外觀：配色與動畫（設定在「進階工具」）
// ============================================
function applyAppearance() {
    let palette = localStorage.getItem(DB_PALETTE);
    if (!PALETTES.includes(palette)) palette = 'morandi';
    const animOff = localStorage.getItem(DB_ANIM) === 'off';

    document.body.dataset.palette = palette;
    document.body.classList.toggle('no-anim', animOff);
    document.querySelectorAll('.palette-opt').forEach(b => b.classList.toggle('active', b.dataset.palette === palette));
    const toggle = document.getElementById('anim-toggle');
    if (toggle) toggle.checked = !animOff;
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
