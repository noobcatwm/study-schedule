// ==========================================
// vocab-manage.js：單字輸入、刷單字、單字庫管理
// 資料來源一律是全域 vocabBanks（config-state.js），
// 修改後呼叫 saveVocabBanks() 寫回 localStorage。
// ==========================================

let currentSelectedGroupId = null; // 單字庫管理：目前選中的主題 groupId

// 路徑學習視窗是否「整輪做完」（按到最後一張／答完最後一題），還是中途按了退出。
// 中途退出不算完成今天的關卡，可以同一天再回來繼續；真的做完才會鎖住今天。
let pathSessionCompleted = false;
function resetPathSessionCompleted() { pathSessionCompleted = false; }
function markPathSessionCompleted() { pathSessionCompleted = true; }
function isPathSessionCompleted() { return pathSessionCompleted; }

// ------------------------------------------
// 取得任務對應的單字
// ------------------------------------------
function getWordsForTask(task) {
    // 錯題本複習：直接給定單字清單
    if (task.customWords) return task.customWords;
    // 待複習單字任務：直接使用自己的 unlearnedWords
    if (task.type === 'vocab_review') {
        return task.unlearnedWords || [];
    }
    // 一般任務：透過 vocabBankId 找單字庫
    if (task.vocabBankId) {
        const bank = doubleFind(task.vocabBankId);
        return bank ? (bank.words || []) : [];
    }
    return [];
}

function getVocabWordbankForTask(task) {
    if (task.vocabBankId) return doubleFind(task.vocabBankId);
    return null;
}

// ------------------------------------------
// 學習模式（每個單字庫 / 主題一份）：四個分段控制器
//   單字卡 card      0 關 | 1 開（開了之後，「開始」就只出單字卡，其他三個控制器變暗）
//   選擇題 choice    0 不出 | 1 部分 | 2 全部（單字與意思一對一）| 3 所有（單字與意思一對多）
//   聽寫   dictation 0 不出 | 1 部分 | 2 全部 | 3 與 2 相同（保留）
//   拼寫   spelling  0 不出 | 1 部分 | 2 全部（一對一）| 3 所有（一個單字的每個意思都出）
//   「部分」預設出一半的題數，並受 maxQuestions（最大題數）限制；2、3 檔不受限制。
//   三個測驗類型都在 0 檔時，自動開啟單字卡。
//   各檔位的出題數量見 vocab-quiz.js 與說明頁。
//   拼寫與聽寫另有 spellTarget：word 拼單字（例如背英文）| reading 拼讀音（例如背日文）
// 設定存在主題（group）物件的 studyLevels / maxQuestions / spellTarget 欄位。
// 舊版的 studyMode（flashcard / choice / spelling / mixed / dictation）沒有 studyLevels 時自動換算。
// ------------------------------------------
const VOCAB_LEVEL_KEYS = ['card', 'choice', 'dictation', 'spelling'];
const VOCAB_LEVEL_MAX = { card: 1, choice: 3, dictation: 3, spelling: 3 };
// 方塊上顯示的檔位名稱（檔位 0 1 2 3）；聽寫的 3 檔目前和 2 檔相同，標成「全部＋」
const VOCAB_LEVEL_LABELS = {
    card: ['關', '開'],
    choice: ['關', '部分', '全部', '所有'],
    dictation: ['關', '部分', '全部', '全部＋'],
    spelling: ['關', '部分', '全部', '所有']
};   // 聽寫 3 檔目前和 2 檔完全一樣（保留給之後的功能）

function findGroupByUnitId(unitId) {
    if (!unitId) return null;
    return vocabBanks.find(g => (g.units || []).some(u => u.id === unitId)) || null;
}

// 舊版單一學習模式 → 四個控制器的檔位
function legacyStudyLevels(mode) {
    switch (mode) {
        case 'choice':    return { card: 0, choice: 3, dictation: 0, spelling: 0 };
        case 'spelling':  return { card: 0, choice: 0, dictation: 0, spelling: 3 };
        case 'mixed':     return { card: 0, choice: 3, dictation: 0, spelling: 3 };
        case 'dictation': return { card: 0, choice: 0, dictation: 2, spelling: 0 };
        default:          return { card: 1, choice: 0, dictation: 0, spelling: 0 };
    }
}

// 取得主題目前的檔位（一律回傳合法值；測驗全部是 0 時視為單字卡開啟）
function getGroupLevels(group) {
    const raw = (group && group.studyLevels && typeof group.studyLevels === 'object')
        ? group.studyLevels
        : legacyStudyLevels(group && group.studyMode);
    const lv = {};
    VOCAB_LEVEL_KEYS.forEach(k => {
        const n = parseInt(raw[k], 10);
        lv[k] = Number.isFinite(n) ? Math.min(VOCAB_LEVEL_MAX[k], Math.max(0, n)) : 0;
    });
    if (!lv.card && lv.choice + lv.dictation + lv.spelling === 0) lv.card = 1;
    return lv;
}

// 最大題數：0 = 不限制
function getGroupMaxQuestions(group) {
    const n = parseInt(group && group.maxQuestions, 10);
    return (Number.isFinite(n) && n > 0) ? n : 0;
}

function getGroupSpellTarget(group) {
    return (group && group.spellTarget === 'reading') ? 'reading' : 'word';
}

// 拼單字的提示難度：easy 簡單（預設）| hard 困難
function getGroupSpellDifficulty(group) {
    return (group && group.spellDifficulty === 'hard') ? 'hard' : 'easy';
}

// 這個任務是不是走單字卡流程（否則走 vocab-quiz.js 的測驗）
function isFlashcardTask(task) {
    return getGroupLevels(findGroupByUnitId(task.vocabBankId)).card === 1;
}

// 顯示在主題列表上的模式說明
function describeVocabMode(group) {
    const lv = getGroupLevels(group);
    if (lv.card) return '單字卡';
    const target = getGroupSpellTarget(group) === 'reading' ? '讀音' : '單字';
    const hard = (getGroupSpellDifficulty(group) === 'hard') ? '・困難' : '';
    const parts = [];
    if (lv.choice) parts.push(`選擇題${lv.choice}`);
    if (lv.dictation) parts.push(`聽寫${lv.dictation}`);
    if (lv.spelling) parts.push(`拼${target}${lv.spelling}${hard}`);
    const max = getGroupMaxQuestions(group);
    return parts.join('・') + (max ? `（最多 ${max} 題）` : '');
}

// 依目前主題的設定，更新單元列表上方的控制項
function syncVocabModeControls(group) {
    const lv = getGroupLevels(group);

    VOCAB_LEVEL_KEYS.forEach(key => {
        const tile = document.getElementById('vocab-seg-' + key);
        if (!tile) return;
        const level = lv[key];
        const levelEl = tile.querySelector('.mt-level');
        if (levelEl) levelEl.textContent = VOCAB_LEVEL_LABELS[key][level];
        tile.classList.toggle('on', level > 0);
        // 單字卡開啟時，其他三個測驗方塊變淡（仍可點：點下去會自動關掉單字卡、改用測驗）
        if (key !== 'card') tile.classList.toggle('dim', lv.card === 1);
        tile.title = (key !== 'card' && lv.card === 1) ? '點一下會關閉單字卡，改用這個題型' : '';
    });

    const maxInput = document.getElementById('vocab-max-questions');
    if (maxInput) maxInput.value = getGroupMaxQuestions(group) || '';

    const targetSelect = document.getElementById('vocab-spell-target-select');
    if (targetSelect) targetSelect.value = getGroupSpellTarget(group);

    const difficultySelect = document.getElementById('vocab-spell-difficulty-select');
    if (difficultySelect) difficultySelect.value = getGroupSpellDifficulty(group);

    // 拼寫內容與難度：只在有拼寫或聽寫時出現
    const targetRow = document.getElementById('vocab-spell-target-row');
    if (targetRow) targetRow.classList.toggle('hidden', lv.card === 1 || (lv.dictation === 0 && lv.spelling === 0));

    const setTgl = (id, on) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('on', !!on);
        el.setAttribute('aria-checked', on ? 'true' : 'false');
    };
    setTgl('vocab-autoflip-btn', group && group.autoFlip);
    setTgl('vocab-autoplay-btn', group && group.autoPlay);
    setTgl('vocab-readingfirst-btn', group && group.readingFirst);
}

// 點方塊：切到下一檔，到最後一檔再點回「關」
function cycleVocabLevel(key) {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group || !VOCAB_LEVEL_KEYS.includes(key)) return;
    const next = (getGroupLevels(group)[key] + 1) % (VOCAB_LEVEL_MAX[key] + 1);
    setVocabLevel(key, next);
}

// 把某一項調到指定檔位
function setVocabLevel(key, level) {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group || !VOCAB_LEVEL_KEYS.includes(key)) return;
    const lv = getGroupLevels(group);
    const parsed = Math.min(VOCAB_LEVEL_MAX[key], Math.max(0, parseInt(level, 10) || 0));
    // 單字卡開啟時點其他題型：自動關掉單字卡，改用測驗
    if (key !== 'card' && parsed > 0 && lv.card === 1) lv.card = 0;
    lv[key] = parsed;

    const testSum = lv.choice + lv.dictation + lv.spelling;
    if (key === 'card') {
        // 關掉單字卡時，如果三個測驗都是 0，會沒有東西可出：選擇題先設成 1（部分）
        if (lv.card === 0 && testSum === 0) lv.choice = 1;
    } else if (lv.card === 0 && testSum === 0) {
        lv.card = 1;   // 三個測驗都調到 0：自動開啟單字卡
    }

    group.studyLevels = lv;
    delete group.studyMode;   // 舊欄位已由 studyLevels 取代
    saveVocabBanks();
    syncVocabModeControls(group);
    renderVocabManager(); // 單字庫清單上會顯示學習模式，一併更新
}

// 最大題數（留空或 0 = 不限制）：只限制「1 檔」，2、3 檔不受影響
function changeVocabMaxQuestions() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    const n = parseInt(document.getElementById('vocab-max-questions').value, 10);
    group.maxQuestions = (Number.isFinite(n) && n > 0) ? n : 0;
    saveVocabBanks();
    syncVocabModeControls(group);
    renderVocabManager();
}

function changeVocabSpellDifficulty() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    group.spellDifficulty = (document.getElementById('vocab-spell-difficulty-select').value === 'hard') ? 'hard' : 'easy';
    saveVocabBanks();
    syncVocabModeControls(group);
    renderVocabManager();
}

function changeVocabAutoFlip() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    group.autoFlip = !group.autoFlip;
    saveVocabBanks();
    syncVocabModeControls(group);
}

// 自動播放：測驗答完一題就播放；單字卡模式在翻到背面時播放
function changeVocabAutoPlay() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    group.autoPlay = !group.autoPlay;
    saveVocabBanks();
    syncVocabModeControls(group);
}

// 優先播放讀音：有填讀音就念讀音，沒有才念單字（自動播放與 🔊 按鈕都適用）
function changeVocabReadingFirst() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    group.readingFirst = !group.readingFirst;
    saveVocabBanks();
    syncVocabModeControls(group);
}

function changeVocabSpellTarget() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return;
    group.spellTarget = (document.getElementById('vocab-spell-target-select').value === 'reading') ? 'reading' : 'word';
    saveVocabBanks();
    syncVocabModeControls(group);
    renderVocabManager();
}

// ------------------------------------------
// 單字列版面：直排檢視(row) / 橫排檢視(stack)
//   直排：一個單字一行，只顯示 單字 | 意思（讀音與補充的資料仍保留，只是不顯示）
//   橫排：一個單字四橫行，單字 / 意思 / 讀音 / 補充(可換行) 上下排列
// 版面只靠容器的 layout-stack class 切換，不重建資料列，所以切換不會遺失已輸入內容。
// 偏好存在 localStorage，輸入視窗與編輯視窗共用。
// ------------------------------------------
const VOCAB_ROW_CONTAINERS = ['vocab-input-rows-container', 'vocab-rows-container'];

function getVocabLayout() {
    return localStorage.getItem(DB_VOCAB_LAYOUT) === 'stack' ? 'stack' : 'row';
}

function applyVocabLayout() {
    const isStack = getVocabLayout() === 'stack';

    VOCAB_ROW_CONTAINERS.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('layout-stack', isStack);
    });

    // 欄位標題行只在直排檢視需要（橫排時每個欄位有自己的 placeholder）
    ['vocab-input-header', 'vocab-detail-header'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (id === 'vocab-detail-header') {
            const detailModal = document.getElementById('vocab-detail-modal');
            if (detailModal && detailModal.classList.contains('vocab-readonly')) { el.classList.add('hidden'); return; }
        }
        el.classList.toggle('hidden', isStack);
    });

    // 按鈕文字顯示「按下後會切換成什麼」
    ['vocab-input-layout-btn', 'vocab-detail-layout-btn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = isStack ? '切換為直排檢視' : '切換為橫排檢視';
    });

    refreshVocabTextareas(); // 版面改變後欄寬不同，重算補充欄高度
}

function toggleVocabLayout() {
    localStorage.setItem(DB_VOCAB_LAYOUT, getVocabLayout() === 'stack' ? 'row' : 'stack');
    applyVocabLayout();
}

// ------------------------------------------
// 補充：換行處理
// ------------------------------------------
function normalizeNoteText(text) {
    return String(text ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\\n/g, '\n'); // 舊資料若手打了字面上的 \n，一律視為換行
}

// 補充欄是 textarea，依內容自動增高（最高 160px，超過改為捲動）
function autoGrowTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const h = ta.scrollHeight;
    if (!h) return; // 所在視窗目前是隱藏的，之後開啟時會再重算
    const MAX = 160;
    ta.style.height = Math.min(h + 2, MAX) + 'px'; // +2 = 上下邊框
    ta.style.overflowY = (h + 2 > MAX) ? 'auto' : 'hidden';
}

function refreshVocabTextareas() {
    document.querySelectorAll('.vocab-row .input-note').forEach(autoGrowTextarea);
}

// ------------------------------------------
// 動態單字列（輸入視窗與編輯視窗共用）
// containerId 明確指定要放進哪個容器
// ------------------------------------------
// 意思欄：每個單字可有多個意思（一字多義）
function refreshMeaningUI(meaningsEl) {
    const items = meaningsEl.querySelectorAll('.vocab-meaning-item');
    meaningsEl.classList.toggle('single', items.length <= 1); // 只剩一個時隱藏刪除鈕
    items.forEach((item, i) => {
        const input = item.querySelector('.input-meaning');
        if (input) input.placeholder = items.length > 1 ? `意思 ${i + 1}` : '意思';
    });
}

function addMeaningField(meaningsEl, value = '') {
    const item = document.createElement('div');
    item.className = 'vocab-meaning-item';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'vocab-field input-meaning';
    input.value = value || '';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'vocab-meaning-del';
    del.textContent = '✕';
    del.title = '刪除這個意思';
    del.onclick = () => {
        if (meaningsEl.querySelectorAll('.vocab-meaning-item').length <= 1) return; // 至少保留一欄
        item.remove();
        refreshMeaningUI(meaningsEl);
    };

    item.appendChild(input);
    item.appendChild(del);

    const addBtn = meaningsEl.querySelector('.vocab-meaning-add');
    if (addBtn) meaningsEl.insertBefore(item, addBtn);
    else meaningsEl.appendChild(item);

    refreshMeaningUI(meaningsEl);
    return input;
}

// meaning 可傳字串（單一意思）或陣列（多個意思）
// 四個欄位：單字、意思（可多個）、讀音（單行）、補充（可換行）
function addVocabRow(word = '', meaning = '', reading = '', containerId = 'vocab-rows-container', note = '', id = '') {
    const container = document.getElementById(containerId);
    if (!container) {
        console.warn('找不到單字列容器：', containerId);
        return null;
    }

    const row = document.createElement('div');
    row.className = 'vocab-row';
    row.dataset.wordId = id || ''; // 既有單字沿用原編號，新增的列存檔時才配新編號

    // 用 DOM 屬性設定 value，單字含引號或 < > 時也不會破壞 HTML
    const wordInput = document.createElement('input');
    wordInput.type = 'text';
    wordInput.className = 'vocab-field input-word';
    wordInput.placeholder = '單字';
    wordInput.value = word || '';

    // 意思區：至少一欄，用這一列最右邊的「＋」圖示新增
    const meaningsEl = document.createElement('div');
    meaningsEl.className = 'vocab-meanings';

    let meaningList = (Array.isArray(meaning) ? meaning : [meaning])
        .map(m => String(m ?? '')).filter(m => m.trim() !== '');
    if (meaningList.length === 0) meaningList = [''];
    meaningList.forEach(m => addMeaningField(meaningsEl, m));

    // 讀音：單行（拼寫讀音模式會拿它當標準答案）
    const readingInput = document.createElement('input');
    readingInput.type = 'text';
    readingInput.className = 'vocab-field input-reading';
    readingInput.placeholder = '讀音';
    readingInput.value = String(reading ?? '').replace(/\r\n?|\n/g, ' ').trim();

    // 補充：可直接按 Enter 換行，刷卡時會照樣換行
    const noteInput = document.createElement('textarea');
    noteInput.className = 'vocab-field input-note';
    noteInput.rows = 1;
    noteInput.placeholder = '補充（可直接換行）';
    noteInput.value = normalizeNoteText(note);
    noteInput.addEventListener('input', () => autoGrowTextarea(noteInput));

    // 最右邊的操作區：上移、下移、新增意思、刪除這個單字（都是圖示）
    const actions = document.createElement('div');
    actions.className = 'vocab-actions';
    const mkAct = (cls, icon, label, handler) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'vocab-act ' + cls;
        b.title = label;
        b.setAttribute('aria-label', label);
        b.innerHTML = iconSvg(icon);
        b.onclick = handler;
        return b;
    };
    actions.appendChild(mkAct('act-up', 'chevronUp', '上移', () => moveVocabRow(row, -1)));
    actions.appendChild(mkAct('act-add', 'plus', '新增意思', () => addMeaningField(meaningsEl, '').focus()));
    actions.appendChild(mkAct('act-down', 'chevronDown', '下移', () => moveVocabRow(row, 1)));
    actions.appendChild(mkAct('act-del', 'x', '刪除這個單字', () => row.remove()));

    // 編號（1. 2. 3.）由 CSS counter 依列順序自動產生，新增 / 刪除單字後會自動重排
    const numEl = document.createElement('div');
    numEl.className = 'vocab-row-num';
    numEl.setAttribute('aria-hidden', 'true');

    row.appendChild(numEl);
    row.appendChild(wordInput);
    row.appendChild(meaningsEl);
    row.appendChild(readingInput);
    row.appendChild(noteInput);
    row.appendChild(actions);
    container.appendChild(row);

    autoGrowTextarea(noteInput);
    return row;
}

// 單字上下移動：只換 DOM 順序，編號（1. 2. 3.）由 CSS 計數器自動更新，存檔時依目前順序儲存
function moveVocabRow(row, dir) {
    const sib = dir < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!sib || !sib.classList.contains('vocab-row')) return;
    if (dir < 0) row.parentNode.insertBefore(row, sib);
    else row.parentNode.insertBefore(sib, row);
    row.scrollIntoView({ block: 'nearest' });
}

// 「＋ 新增一行單字」按鈕：新增空白列、捲到可見處並聚焦單字欄
function appendBlankVocabRow(containerId) {
    const row = addVocabRow('', '', '', containerId);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    const first = row.querySelector('.input-word');
    if (first) first.focus();
}

// 讀取容器內所有列 → [{word, meanings, reading, note}]（全空的列略過；空白的意思欄忽略）
// 直排檢視時讀音與補充欄雖然看不到，資料仍然會一併讀取與保留。
function collectVocabRows(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return [];
    const result = [];
    container.querySelectorAll('.vocab-row').forEach(row => {
        const word = row.querySelector('.input-word')?.value.trim() || '';
        const meanings = Array.from(row.querySelectorAll('.input-meaning'))
            .map(input => input.value.trim())
            .filter(m => m !== '');
        const reading = (row.querySelector('.input-reading')?.value || '').trim();
        const note = normalizeNoteText(row.querySelector('.input-note')?.value || '')
            .replace(/[ \t]+\n/g, '\n') // 每行行尾空白去掉
            .trim();                    // 頭尾空行去掉，中間換行保留
        if (word || meanings.length > 0 || reading || note) {
            if (!row.dataset.wordId) row.dataset.wordId = newWordId();
            result.push({ id: row.dataset.wordId, word, meanings, reading, note });
        }
    });
    return result;
}

// 把單字陣列填進容器（沒有單字時給一行空白）
function fillVocabRows(containerId, words) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';
    const list = ensureUpgradedWords(words || []);
    if (list.length === 0) {
        addVocabRow('', '', '', containerId);
        return;
    }
    list.forEach(w => addVocabRow(w.word, w.meanings, w.reading, containerId, w.note, w.id));
}

// ------------------------------------------
// 任務 → 輸入單字
// ------------------------------------------
async function openVocabInput(taskId) {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    currentWorkingTask = task;
    await ensureBuiltinUnitLoaded(task.vocabBankId);

    const titleEl = document.getElementById('vocab-input-title');
    if (titleEl) titleEl.textContent = `輸入單字：${task.title}`;

    const inputBank = task.vocabBankId ? doubleFind(task.vocabBankId) : null;
    const readonly = !!(inputBank && isBuiltinUnitId(inputBank.id));
    setRowsWordFont('vocab-input-rows-container', (inputBank && inputBank.vocabFont) || task.vocabFont);
    fillVocabRows('vocab-input-rows-container', getWordsForTask(task));
    if (titleEl) titleEl.textContent = readonly ? `檢視單字（唯讀）：${task.title}` : `輸入單字：${task.title}`;
    const modal = document.getElementById('vocab-input-modal');
    if (modal) {
        modal.querySelectorAll('#vocab-input-rows-container input, #vocab-input-rows-container textarea, #vocab-input-rows-container .vocab-act')
            .forEach(el => { el.disabled = readonly; });
    }
    openModal('vocab-input-modal');
    applyVocabLayout();
}

function saveVocabInput() {
    const newWords = collectVocabRows('vocab-input-rows-container');

    if (currentWorkingTask) {
        // 自訂路徑的「新增單元」：輸入或拍照抓完單字後才建立單元
        if (currentWorkingTask.__customPathGroupId) {
            const group = vocabBanks.find(g => g.groupId === currentWorkingTask.__customPathGroupId);
            if (!group) {
                alert('找不到這個單字庫，無法新增單元。');
                return;
            }
            if (newWords.length === 0) {
                alert('請至少輸入一個單字。');
                return;
            }
            group.units = group.units || [];
            const unit = {
                groupId: group.groupId,
                groupName: group.groupName || '單字庫',
                id: currentWorkingTask.vocabBankId,
                name: currentWorkingTask.__customPathUnitName || customPathNextUnitName(group),
                words: newWords,
                createdAt: Date.now(),
                vocabFont: currentWorkingTask.vocabFont || group.vocabFont || 'default'
            };
            group.units = group.units.filter(u => u.id !== unit.id);
            group.units.push(unit);
            saveVocabBanks();
            if (typeof builtinPathMarkUnitAdded === 'function') {
                builtinPathMarkUnitAdded(builtinPathMetaKeyForCustom(group.groupId), unit.id);
            }
            currentWorkingTask = null;
            closeModal('vocab-input-modal');
            if (typeof saveAndRefresh === 'function') saveAndRefresh();
            if (typeof refreshBuiltinPathView === 'function') refreshBuiltinPathView();
            return;
        }
        const bankId = currentWorkingTask.vocabBankId;
        if (isBuiltinUnitId(bankId)) {
            closeModal('vocab-input-modal');
            return;
        }
        const bank = bankId ? doubleFind(bankId) : null;

        if (!bank) {
            alert('找不到對應的單字庫，無法儲存。');
            return;
        }

        const prevWords = bank.words || [];
        bank.words = newWords;
        saveVocabBanks();
        syncReviewTasksWithBank(bankId, prevWords, newWords); // 待複習單字跟著更新

        // 同一單元的第一階段任務：有單字才算「可開始」
        tasks.forEach(t => {
            if (t.vocabBankId === bankId && t.stage === 1 && t.type !== 'vocab_review') {
                t.vocabState = newWords.length > 0 ? 'ready' : 'need_input';
            }
        });

        saveAndRefresh();
    }

    closeModal('vocab-input-modal');
}

// ------------------------------------------
// 刷單字（熟 / 不熟）
// ------------------------------------------
async function startVocabSession(taskId) {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;
    await ensureBuiltinUnitLoaded(task.vocabBankId);
    launchVocabSession(task);
}

// 從「單字」畫面的單元直接開始測驗（沒有對應的計畫）：
// 用一個暫時的「練習」任務走同一套流程（依主題的學習模式：單字卡，或選擇題 / 聽寫 / 拼寫），
// 結束時不會標記任何計畫完成，也不會新增待複習單字任務。
async function startVocabUnitSession(unitId) {
    await ensureBuiltinUnitLoaded(unitId);
    const unit = doubleFind(unitId);
    if (!unit) {
        alert('找不到該單字庫！');
        return;
    }
    // 把單元列表收起來，答題畫面才不會和下面的設定疊在一起
    const unitsModal = document.getElementById('vocab-units-modal');
    if (unitsModal) unitsModal.classList.remove('active', 'closing');
    // 確保測驗視窗疊在單元列表視窗之上
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });
    // noFsrs：從單字庫直接按「開始」的練習，不寫入 FSRS 複習排程
    launchVocabSession({ id: null, isPractice: true, type: 'practice', vocabBankId: unit.id, noFsrs: true });
}

function launchVocabSession(task) {
    const wordsList = getWordsForTask(task);
    if (wordsList.length === 0) {
        alert('這個單元還沒有單字喔！請先輸入單字。');
        return;
    }

    resetPathSessionCompleted();
    if (typeof fsrsFlush === 'function') fsrsFlush();   // 上一次練習還沒寫入的複習結果

    // 單字卡沒開：選擇題 / 聽寫 / 拼寫交給 vocab-quiz.js
    if (!isFlashcardTask(task)) {
        startQuizSession(task);
        return;
    }

    const bank = getVocabWordbankForTask(task);
    const speakGroup = findGroupByUnitId(task.vocabBankId);

    activeVocabSession = {
        taskId: task.id,
        type: task.type || '',
        pathUnit: !!task.pathUnit,
        practice: !!task.isPractice,
        noFsrs: !!task.noFsrs,
        autoPlay: !!(speakGroup && speakGroup.autoPlay),           // 翻到背面時自動播放
        readingFirst: !!(speakGroup && speakGroup.readingFirst),   // 優先念讀音
        unlearnedWords: limitFlashcardWords(ensureUpgradedWords(wordsList), task),
        unlearnedNext: [],
        currentIndex: 0,
        grades: [],
        advancing: false,
        vocabFont: task.vocabFont || (bank && bank.vocabFont) || 'default'
    };

    // 每次開始都從正面、沒有回饋的乾淨卡片開始
    const cardEl = document.getElementById('main-flashcard');
    if (cardEl) cardEl.classList.remove('is-flipped');
    clearVocabFeedback();
    openModal('vocab-flashcard-modal');
    showNextWord();
}

// 單字卡 1 檔 = 全部單字，但受「最大題數」限制：超過就隨機抽這麼多張（待複習單字任務不受限）
// 舊版「待複習單字」任務與 FSRS 複習不受最大題數限制
function isUncappedTask(task) {
    return task.type === 'vocab_review' || task.type === 'fsrs_review' || !!task.pathUnit;
}

function limitFlashcardWords(words, task) {
    const max = getGroupMaxQuestions(findGroupByUnitId(task.vocabBankId));
    if (!max || isUncappedTask(task) || words.length <= max) return words;
    return shuffleArray(words).slice(0, max);
}

// 單字輸入欄（編輯畫面與輸入畫面）的字體：跟著該單字庫的字體設定，換字體時立刻更新
function setRowsWordFont(containerId, font) {
    const el = document.getElementById(containerId);
    if (el) el.dataset.wordFont = (font === 'jp') ? 'jp' : 'default';
}

function getCustomFontClass(vocabFont) {
    return vocabFont === 'jp' ? 'font-jp' : 'font-default';
}

// 切到下一張：瞬間翻回正面（不播放動畫），之後點擊仍有 3D 翻面
function showNextWord() {
    const session = activeVocabSession;
    if (!session) return;

    if (session.currentIndex >= session.unlearnedWords.length) {
        finishVocabSession();
        return;
    }

    const card = document.getElementById('main-flashcard');
    if (card) {
        card.style.transition = 'none';
        card.classList.remove('is-flipped');
        void card.offsetWidth; // 強制 reflow，讓關閉動畫立即生效
        card.style.transition = '';
    }
    clearVocabFeedback();
    setGradeButtonsDisabled(false);

    updateCardDOMContent();
    updateFlashcardGradeButtons();

    const progressEl = document.getElementById('vocab-progress');
    if (progressEl) {
        progressEl.innerText = `${session.currentIndex + 1} / ${session.unlearnedWords.length}`;
    }
}

// 避免文字在單字中間被切斷：先用原字級排版，若有單一字詞比可用寬度還寬，就逐步縮小字級（最多縮到原本的一半）。
// baseFontSize 為原字級（例如 '2.2rem'）；options.self 為 true 時，以元素本身（例如按鈕）的內容寬度為準，
// 否則以父元素的內容寬度為準。
function fitTextToWidth(el, baseFontSize, options = {}) {
    if (!el) return;
    const minScale = options.minScale || 0.5;

    el.style.fontSize = baseFontSize;   // 先還原成原字級（清掉上一題縮小的結果）

    const box = options.self ? el : el.parentElement;
    if (!box || !box.clientWidth) return; // 視窗尚未顯示，無法量測

    const baseSize = parseFloat(getComputedStyle(el).fontSize);
    if (!baseSize) return;

    const boxStyle = getComputedStyle(box);
    const available = box.clientWidth - parseFloat(boxStyle.paddingLeft) - parseFloat(boxStyle.paddingRight);

    // 量文字實際佔用的寬度（最寬的那一行）
    const range = document.createRange();
    const contentWidth = () => {
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width;
    };

    const previousWrap = el.style.overflowWrap;
    el.style.overflowWrap = 'normal';   // 量測時不允許從單字中間斷開，太寬的字才會顯示出來

    const SAFETY = 2;                   // 留 2px 安全邊界，避免差不到 1px 時仍被切斷
    const minSize = baseSize * minScale;
    let size = baseSize;
    while (contentWidth() > available - SAFETY && size > minSize) {
        size = Math.max(minSize, size - Math.max(1, baseSize * 0.04));
        el.style.fontSize = size + 'px';
    }

    el.style.overflowWrap = previousWrap;
}

// 一般單字卡各元素的 id；選擇題 / 拼寫答題後出現的卡片使用另一組 id
const FLASHCARD_IDS = {
    word: 'card-word-text',
    meaning: 'card-meaning-text',
    reading: 'card-reading-text',
    note: 'card-note-text',
    card: 'main-flashcard'
};

// 把一個單字填進單字卡（正面單字、背面意思 / 讀音 / 補充）
function renderFlashcardContent(entry, vocabFont, ids = FLASHCARD_IDS, readingFirst = false) {
    const item = normalizeWordEntry(entry);

    const wordEl = document.getElementById(ids.word);
    const meaningEl = document.getElementById(ids.meaning);
    const readingEl = document.getElementById(ids.reading);
    const noteEl = document.getElementById(ids.note);

    if (wordEl) {
        wordEl.innerText = item.word || '';
        wordEl.className = `flashcard-word ${getCustomFontClass(vocabFont)}`;
        fitTextToWidth(wordEl, '2.2rem');
    }
    if (meaningEl) {
        meaningEl.innerHTML = renderMeaningsHtml(item.meanings, vocabFont);
        fitTextToWidth(meaningEl, item.meanings.length > 1 ? '1.25rem' : '1.5rem');
    }
    if (readingEl) {
        readingEl.innerHTML = parseMixedFontText(item.reading, vocabFont);
        fitTextToWidth(readingEl, '1.1rem');
    }
    if (noteEl) {
        noteEl.innerHTML = parseMixedFontText(normalizeNoteText(item.note), vocabFont);
        fitTextToWidth(noteEl, '0.95rem');
    }

    const card = document.getElementById(ids.card);
    if (card) {
        card.classList.toggle('font-jp', vocabFont === 'jp');
        // 發音按鈕要念的內容
        card.dataset.speakWord = item.word || '';
        card.dataset.speakReading = item.reading || '';
        card.dataset.speakReadingFirst = readingFirst ? '1' : '';
        card.dataset.speakFont = vocabFont || 'default';
    }
}

// ------------------------------------------
// 單字發音（瀏覽器內建語音，不需網路與額外檔案）
// ------------------------------------------
// 依內容判斷語言：有假名 → 日文；日文字體的單字庫裡只有漢字 → 日文；只有漢字 → 中文；其他 → 英文
function guessSpeechLang(text, vocabFont) {
    if (/[\u3040-\u30ff]/.test(text)) return 'ja-JP';
    if (/[\u4e00-\u9fff]/.test(text)) return vocabFont === 'jp' ? 'ja-JP' : 'zh-TW';
    return 'en-US';
}

function speakText(text, vocabFont) {
    if (!('speechSynthesis' in window) || !text) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = guessSpeechLang(text, vocabFont);
    u.rate = 0.9;
    synth.speak(u);
}

// 讀音欄可以用 / 、 , ; 或換行寫多個讀音，念第一個；*…* 是字體標記，念的時候去掉
function firstReadingOf(reading) {
    const alts = String(reading ?? '').replace(/\*/g, '')
        .split(/[\/／、,，;；\n]/).map(x => x.trim()).filter(x => x !== '');
    return alts.length > 0 ? alts[0] : '';
}

// 這個單字要念什麼：優先播放讀音時，有讀音就念讀音，否則念單字
function getSpeakTarget(entry, readingFirst) {
    const item = normalizeWordEntry(entry);
    if (readingFirst) {
        const reading = firstReadingOf(item.reading);
        if (reading) return reading;
    }
    return item.word || '';
}

function speakFromCardEl(card) {
    if (!card) return;
    const reading = (card.dataset.speakReadingFirst === '1') ? firstReadingOf(card.dataset.speakReading) : '';
    speakText(reading || card.dataset.speakWord, card.dataset.speakFont);
}

function speakFromCard(event, cardId) {
    event.stopPropagation();   // 不要觸發卡片翻面
    speakFromCardEl(document.getElementById(cardId));
}

// 這個瀏覽器不支援語音就把按鈕藏起來
if (!('speechSynthesis' in window)) {
    document.querySelectorAll('.speak-btn').forEach(b => { b.style.display = 'none'; });
}

function updateCardDOMContent() {
    const session = activeVocabSession;
    if (!session || session.currentIndex >= session.unlearnedWords.length) return;
    renderFlashcardContent(session.unlearnedWords[session.currentIndex], session.vocabFont || 'default', FLASHCARD_IDS, !!session.readingFirst);
}

// 意思的顯示：沒有 → 提示文字；一個 → 直接顯示；多個 → 分行並加編號
function renderMeaningsHtml(meanings, vocabFont) {
    if (!meanings || meanings.length === 0) {
        return escapeHtml('（無填寫意思）');
    }
    if (meanings.length === 1) {
        return parseMixedFontText(meanings[0], vocabFont);
    }
    return meanings.map((m, i) =>
        `<div class="meaning-line"><span class="meaning-index">${i + 1}.</span> ${parseMixedFontText(m, vocabFont)}</div>`
    ).join('');
}

// 單字卡四顆評分按鈕下方的小字：按下去之後多久會再複習（FSRS 預估）
function updateFlashcardGradeButtons() {
    const s = activeVocabSession;
    if (!s || s.currentIndex >= s.unlearnedWords.length) return;
    const pv = (typeof fsrsPreview === 'function') ? fsrsPreview(s.unlearnedWords[s.currentIndex]) : null;
    [1, 2, 3, 4].forEach(g => {
        const el = document.getElementById('fc-int-' + g);
        if (el) el.textContent = pv ? fmtFsrsDays(pv[g]) : '';
    });
}

function setGradeButtonsDisabled(disabled) {
    document.querySelectorAll('#vocab-flashcard-modal .grade-btn').forEach(b => { b.disabled = !!disabled; });
}

// 評分後立刻出現的小回饋（已標記什麼、多久後再複習）
function showVocabFeedback(text, grade) {
    const el = document.getElementById('vocab-feedback');
    if (!el) return;
    el.textContent = text;
    el.className = 'vocab-feedback show g' + (grade || 3);
}
function clearVocabFeedback() {
    const el = document.getElementById('vocab-feedback');
    if (!el) return;
    el.textContent = '';
    el.className = 'vocab-feedback';
}

// grade：1 不熟｜2 模糊｜3 熟｜4 很熟（也接受舊的 true / false）
function answerVocab(arg) {
    const session = activeVocabSession;
    if (!session || session.advancing || session.currentIndex >= session.unlearnedWords.length) return;

    const grade = (typeof arg === 'boolean') ? (arg ? 3 : 1) : (parseInt(arg, 10) || 3);
    const isKnown = grade >= 2;
    const entry = session.unlearnedWords[session.currentIndex];
    const pv = (typeof fsrsPreview === 'function' && !session.noFsrs) ? fsrsPreview(entry) : null;
    const intervalDays = pv ? pv[grade] : null;
    session.grades.push(grade);
    session.advancing = true;
    recordWordResult(entry, isKnown, grade, session.noFsrs);

    if (!isKnown) session.unlearnedNext.push(entry);
    session.currentIndex++;
    setGradeButtonsDisabled(true);
    const gradeNames = { 1: '不熟', 2: '模糊', 3: '熟', 4: '很熟' };
    const intervalText = (intervalDays && typeof fmtFsrsDays === 'function') ? `${fmtFsrsDays(intervalDays)}後再複習` : '';
    showVocabFeedback(`已標記「${gradeNames[grade]}」${intervalText ? ' · ' + intervalText : ''}`, grade);

    // 留一點時間讓使用者看到回饋，再換下一張（最後一張則進入結算）
    const delay = (typeof document !== 'undefined' && document.body.classList.contains('no-anim')) ? 180 : 520;
    setTimeout(() => {
        if (activeVocabSession !== session) return;
        session.advancing = false;
        showNextWord();
    }, delay);
}

// 單字卡模式刷完：把「不熟」的單字交給共用結算
function exitFlashcardSession() {
    if (typeof fsrsFlush === 'function') fsrsFlush();
    const card = document.getElementById('main-flashcard');
    if (card) card.classList.remove('is-flipped');
    clearVocabFeedback();
    activeVocabSession = null;
    closeModal('vocab-flashcard-modal');
}

function finishVocabSession() {
    if (typeof fsrsFlush === 'function') fsrsFlush();
    const session = activeVocabSession;
    if (session && session.pathUnit) markPathSessionCompleted();
    activeVocabSession = null;
    closeModal('vocab-flashcard-modal');
    if (!session) return;

    const total = session.unlearnedWords.length;
    const unlearnedCount = session.unlearnedNext.length;
    const knownCount = total - unlearnedCount;
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    (session.grades || []).forEach(g => { if (counts[g] != null) counts[g]++; });
    const stats = [
        { label: '本輪單字', value: total },
        { label: '熟悉', value: knownCount, tone: 'good' },
        { label: '待加強', value: unlearnedCount, tone: unlearnedCount > 0 ? 'warn' : '' }
    ];
    const isFsrs = session.type === 'fsrs_review';
    const note = unlearnedCount > 0
        ? (session.noFsrs ? '不熟的單字已記在錯題本。' : '不熟的單字會由 FSRS 提早安排再出現。')
        : '全部標記為熟悉，做得很好。';
    if (session.practice) {
        const dueLeft = (typeof countFsrsDue === 'function') ? countFsrsDue() : 0;
        showVocabComplete({
            title: unlearnedCount > 0 ? '本輪完成' : '太棒了，全部熟悉',
            sub: session.pathUnit ? '路徑學習' : (isFsrs ? '單字複習' : '單字練習'),
            stats: stats,
            note: note,
            extra: isFsrs ? (dueLeft > 0 ? `今天還有 ${dueLeft} 個到期單字` : '今天到期的單字都完成了') : ''
        });
        return;
    }

    if (!session.taskId) return;
    completeVocabTask(session.taskId, session.unlearnedNext, {
        withMiss: `完成！有 ${unlearnedCount} 個不熟的單字，會在單字複習中提早再出現。`,
        allGood: '太棒了！所有單字皆已掌握。'
    });
}

// 共用結算（單字卡 / 測驗）：原任務標為完成。不熟的單字不再另外建立任務，改由 FSRS 提早安排複習
// unlearnedWords 為單字物件陣列；messages.withMiss / messages.allGood 為完成時的提示文字
// 完成結算畫面（單字卡 / 測驗共用）
function showVocabComplete(opts) {
    const o = opts || {};
    const titleEl = document.getElementById('vocab-complete-title');
    const subEl = document.getElementById('vocab-complete-sub');
    const statsEl = document.getElementById('vocab-complete-stats');
    const noteEl = document.getElementById('vocab-complete-note');
    if (titleEl) titleEl.textContent = o.title || '完成了';
    if (subEl) subEl.textContent = o.sub || '';
    if (statsEl) {
        statsEl.innerHTML = (o.stats || []).map(s =>
            `<div class="complete-stat${s.tone ? ' ' + s.tone : ''}"><b>${escapeHtml(String(s.value))}</b><span>${escapeHtml(s.label)}</span></div>`
        ).join('');
    }
    if (noteEl) {
        const extra = o.extra ? `<span class="complete-extra">${escapeHtml(o.extra)}</span>` : '';
        noteEl.innerHTML = extra + (o.note ? `<span>${escapeHtml(o.note)}</span>` : '');
    }
    const modal = document.getElementById('vocab-complete-modal');
    if (modal) document.body.appendChild(modal);   // 疊在剛關閉的答題視窗之上
    openModal('vocab-complete-modal');
}

function closeVocabComplete() {
    closeModal('vocab-complete-modal');
    if (typeof renderFsrsCard === 'function') renderFsrsCard();
    if (typeof updateWrongBookButton === 'function') updateWrongBookButton();
}

function completeVocabTask(taskId, unlearnedWords, messages) {
    const currentTask = tasks.find(t => t.id === taskId);
    const unlearnedCount = unlearnedWords.length;

    if (currentTask) {
        currentTask.isCompleted = true;
        if (typeof celebrateComplete === 'function') celebrateComplete(currentTask);

        // 待複習任務做完就結束，不再衍生新任務
        if (currentTask.type === 'vocab_review') {
            saveAndRefresh();
            return;
        }

        saveAndRefresh(); // 同時刷新日曆、今天畫面與開著的日期視窗
    }

    alert(unlearnedCount > 0 ? messages.withMiss : messages.allGood);
}

function toggleCardFlip(containerElement) {
    const card = containerElement.querySelector('.flashcard');
    if (!card) return;
    card.classList.toggle('is-flipped');
    // 單字卡模式：翻到背面（看答案）時自動播放（測驗答完題的卡片由測驗自己處理）
    if (card.id === FLASHCARD_IDS.card && card.classList.contains('is-flipped')
        && activeVocabSession && activeVocabSession.autoPlay) {
        speakFromCardEl(card);
    }
}

// 先轉義，再把 *文字* 套上日文字體
function parseMixedFontText(rawText, vocabFont) {
    if (!rawText) return '';
    const escaped = escapeHtml(rawText);
    const fontClassName = getCustomFontClass(vocabFont);
    return escaped.replace(/\*([^*]+)\*/g, `<span class="${fontClassName}">$1</span>`);
}

// ------------------------------------------
// 任務 → 檢視 / 編輯該任務的單字
// ------------------------------------------
function viewVocabWords(taskId) {
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    reviewTask = (task.type === 'vocab_review') ? task : null;
    openVocabGroupDetail(taskId);
}

async function openVocabGroupDetail(taskId) {
    closeModal('vocab-units-modal');

    const task = tasks.find(t => t.id === taskId);
    if (!task) {
        console.error('找不到對應的任務 ID:', taskId);
        return;
    }

    let bank = task.vocabBankId ? doubleFind(task.vocabBankId) : null;
    if (!bank && task.vocabBankId) {
        await ensureBuiltinUnitLoaded(task.vocabBankId);
        bank = doubleFind(task.vocabBankId);
    }
    if (!bank) {
        alert('這個任務尚未綁定任何單字庫，或單字庫已被移除！');
        return;
    }

    currentWorkingBankId = bank.id;
    const readonly = task.type !== 'vocab_review' && isReadonlyVocabBank(bank);
    let words = getWordsForTask(task);
    if (readonly) {
        const briefWords = await readonlyBriefWordsForBank(bank);
        if (briefWords) words = briefWords;
        else {
            await ensureBuiltinUnitLoaded(task.vocabBankId);
            words = getWordsForTask(task);
        }
    } else if (task.vocabBankId) {
        await ensureBuiltinUnitLoaded(task.vocabBankId);
        words = getWordsForTask(task);
    }

    const titleEl = document.getElementById('vocab-detail-title');
    if (titleEl) {
        titleEl.innerText = (task.type === 'vocab_review')
            ? `編輯單字庫：待複習單字 (${bank.name})`
            : (readonly ? `檢視單字庫（唯讀）：${bank.name}` : `編輯單字庫：${bank.name}`);
    }

    const fontSelect = document.getElementById('vocab-font-select');
    if (fontSelect) fontSelect.value = bank.vocabFont || 'default';

    setRowsWordFont('vocab-rows-container', bank.vocabFont);
    if (readonly) renderReadonlyVocabGrid(words, bank.vocabFont);
    else fillVocabRows('vocab-rows-container', words);
    setVocabDetailReadonly(readonly);
    openModal('vocab-detail-modal');
    applyVocabLayout();
}

// ------------------------------------------
// 「單字」畫面 → 單字庫管理（三層：主題 → 單元 → 單字）
// ------------------------------------------

// 單字庫列表：每個單字庫一張獨立的卡片，可切換單欄 / 雙欄（偏好存在 localStorage）
const DB_VOCAB_COLS = `vocabCols_${DB_VERSION}`;
function getVocabCols() { return localStorage.getItem(DB_VOCAB_COLS) === '1' ? 1 : 2; }
function toggleVocabCols() {
    localStorage.setItem(DB_VOCAB_COLS, getVocabCols() === 2 ? '1' : '2');
    renderVocabManager();
}
function updateVocabColsButton() {
    const b = document.getElementById('vocab-cols-btn');
    if (!b) return;
    const nextSingle = getVocabCols() === 2;
    const label = nextSingle ? '切換成單欄' : '切換成雙欄';
    if (typeof iconSvg === 'function') b.innerHTML = iconSvg(nextSingle ? 'columns1' : 'columns2');
    b.title = label;
    b.setAttribute('aria-label', label);
}

function openVocabGroupView(groupId) {
    const group = vocabBanks.find(g => g.groupId === groupId);
    if (!group) return;
    if (!isBuiltinGroup(group) && typeof enterCustomPath === 'function') {
        enterCustomPath(groupId);
        return;
    }
    openVocabUnitsModal(groupId);
}

// 單字庫列表只顯示使用者自己新建的單字庫：內建（英文／日文詞彙 LV）與混成單字庫都不列在清單上，
// 改從「內建單字庫」入口查看；熟悉度挑選收錄的「混級單字」仍會顯示。
function isVocabListHiddenGroup(group) {
    if (!group) return true;
    if (isBuiltinGroup(group)) return true;
    const gid = String(group.groupId || '');
    if (gid === 'builtin_mixed_pick') return false;
    return gid.startsWith('builtin_');
}

// 自訂單字庫裡，上一版自動產生的「複習單元」保留在資料中（裡面的字仍算複習範圍），但不再列成一般單元
function visibleVocabUnits(group) {
    const units = (group && Array.isArray(group.units)) ? group.units : [];
    if (!group || isBuiltinGroup(group)) return units;
    return units.filter(u => !(u && u.reviewUnit));
}

// 第一層：主題列表（直接畫在「單字」畫面上，不再是 Modal）
function renderVocabManager() {
    const listContainer = document.getElementById('vocab-group-list');
    if (!listContainer) return;
    listContainer.innerHTML = '';
    updateWrongBookButton();
    if (typeof updateFsrsButton === 'function') updateFsrsButton();
    onVocabSearch();

    listContainer.classList.toggle('cols-1', getVocabCols() === 1);
    updateVocabColsButton();

    // 內建單字庫入口：放在單字庫列表最上方，使用主題色
    const builtinLangCounts = { en: 0, ja: 0 };
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        builtinLangCounts[meta.lang === 'ja' ? 'ja' : 'en']++;
    });
    const builtinParts = [];
    if (builtinLangCounts.en) builtinParts.push(`英文 ${builtinLangCounts.en} LV`);
    if (builtinLangCounts.ja) builtinParts.push(`日文 ${builtinLangCounts.ja} LV`);

    const builtinEntry = document.createElement('button');
    builtinEntry.type = 'button';
    builtinEntry.className = 'builtin-entry-btn';
    builtinEntry.setAttribute('aria-label', '內建單字庫');
    builtinEntry.onclick = function () { openBuiltinBrowser(); };
    builtinEntry.innerHTML = `
        <span class="be-text">
            <span class="be-title">內建單字庫</span>
            <span class="be-sub">${escapeHtml(builtinParts.join('・'))}</span>
        </span>
        <span class="be-arrow" aria-hidden="true">›</span>`;
    listContainer.appendChild(builtinEntry);

    const visibleGroups = vocabBanks.filter(group => !isVocabListHiddenGroup(group));

    if (visibleGroups.length === 0) {
        const empty = document.createElement('p');
        empty.style.cssText = 'text-align:center; opacity:0.5; padding:20px 0;';
        empty.textContent = '目前沒有任何單字庫';
        listContainer.appendChild(empty);
    }

    visibleGroups.forEach((group, gi) => {
        const unitCount = visibleVocabUnits(group).length;

        const row = document.createElement('div');
        row.className = 'vocab-item-row';
        row.style.setProperty('--i', gi);
        row.innerHTML = `
            <div class="vg-info">
                <strong>${escapeHtml(group.groupName || '未命名群組')}</strong>
                <span style="display: block; font-size: 0.85rem; opacity: 0.7;">${unitCount} 個單元，${describeVocabMode(group)}</span>
            </div>
            <div class="vg-actions">
                ${movePairHtml(`moveVocabGroup('${group.groupId}', -1)`, `moveVocabGroup('${group.groupId}', 1)`, gi === 0, gi === visibleGroups.length - 1)}
                ${iconBtn('list', '進入路徑', `openVocabGroupView('${group.groupId}')`, { style: 'flex: 1;' })}
                ${iconBtn('checkCircle', '標記熟練（批次）', `openMasteryModal('${group.groupId}')`, { style: 'flex: 1;' })}
                ${iconBtn('trash', '刪除', `deleteVocabGroup('${group.groupId}')`, { cls: 'delete-btn', style: 'flex: 1;' })}
            </div>
        `;
        listContainer.appendChild(row);
    });
}

// 單字庫（主題）上下移動
function moveVocabGroup(groupId, dir) {
    const visible = vocabBanks.filter(group => !isVocabListHiddenGroup(group));
    const i = visible.findIndex(g => g.groupId === groupId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= visible.length) return;
    const a = vocabBanks.indexOf(visible[i]);
    const b = vocabBanks.indexOf(visible[j]);
    [vocabBanks[a], vocabBanks[b]] = [vocabBanks[b], vocabBanks[a]];
    saveVocabBanks();
    renderVocabManager();
}

// 單元在主題內上下移動
function moveVocabUnit(unitId, dir) {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group || !Array.isArray(group.units)) return;
    if (isBuiltinGroup(group)) return alert('內建單字庫是唯讀的，不能調整單元順序。');
    const i = group.units.findIndex(u => u.id === unitId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= group.units.length) return;
    [group.units[i], group.units[j]] = [group.units[j], group.units[i]];
    saveVocabBanks();
    openVocabUnitsModal(currentSelectedGroupId);
}

// 「單字」畫面 → 新增單字庫：建立單字庫後進入自訂路徑，單元再用輸入或拍照抓單字新增
function openVocabCreateModal() {
    document.getElementById('vocab-create-name').value = '';
    document.getElementById('vocab-create-font').value = 'default';
    openModal('vocab-create-modal');
}

function saveNewVocabBank() {
    const name = document.getElementById('vocab-create-name').value.trim();
    const font = document.getElementById('vocab-create-font').value || 'default';

    if (!name) return alert('請輸入單字庫名稱');

    const existingGroup = vocabBanks.find(g => g.groupName === name && !isBuiltinGroup(g));
    if (existingGroup) {
        closeModal('vocab-create-modal');
        if (typeof enterCustomPath === 'function') enterCustomPath(existingGroup.groupId);
        return;
    }

    const groupId = 'G_' + Date.now().toString();
    vocabBanks.push({
        groupId: groupId,
        groupName: name,
        units: [],
        vocabFont: font
    });
    saveVocabBanks();
    closeModal('vocab-create-modal');
    renderVocabManager();
    if (typeof enterCustomPath === 'function') enterCustomPath(groupId);
}

// ------------------------------------------
// 內建單字庫：英文詞彙 Level 1–12、日文詞彙 Level 1–6
//   資料檔 data/builtin-vocab/en-level-N.json、ja-level-N.json（每筆：單字、詞義、讀音、搭配、辨析、語法、例句）
//   日文詞彙與英文詞彙使用相同的物件陣列格式；保留由常用到不常用的順序，讀音中的片假名維持片假名
//   每個單字庫每 40 個字切成一個單元；單字、意思、讀音放到原本的欄位，其餘放進「補充」
//   各詞來源不放入「補充」，統一列於說明頁「詞庫來源」
// ------------------------------------------
const BUILTIN_VOCAB_UNIT_SIZE = 40;
const BUILTIN_VOCAB_LEVELS = [
    { level: 1, name: '英文詞彙 LV1', file: 'data/builtin-vocab/en-level-1.json', wordCount: 1000, unitCount: 25 },
    { level: 2, name: '英文詞彙 LV2', file: 'data/builtin-vocab/en-level-2.json', wordCount: 1000, unitCount: 25 },
    { level: 3, name: '英文詞彙 LV3', file: 'data/builtin-vocab/en-level-3.json', wordCount: 1000, unitCount: 25 },
    { level: 4, name: '英文詞彙 LV4', file: 'data/builtin-vocab/en-level-4.json', wordCount: 1000, unitCount: 25 },
    { level: 5, name: '英文詞彙 LV5', file: 'data/builtin-vocab/en-level-5.json', wordCount: 1000, unitCount: 25 },
    { level: 6, name: '英文詞彙 LV6', file: 'data/builtin-vocab/en-level-6.json', wordCount: 1000, unitCount: 25 },
    { level: 7, name: '英文詞彙 LV7', file: 'data/builtin-vocab/en-level-7.json', wordCount: 1000, unitCount: 25 },
    { level: 8, name: '英文詞彙 LV8', file: 'data/builtin-vocab/en-level-8.json', wordCount: 1000, unitCount: 25 },
    { level: 9, name: '英文詞彙 LV9', file: 'data/builtin-vocab/en-level-9.json', wordCount: 1000, unitCount: 25 },
    { level: 10, name: '英文詞彙 LV10', file: 'data/builtin-vocab/en-level-10.json', wordCount: 1000, unitCount: 25 },
    { level: 11, name: '英文詞彙 LV11', file: 'data/builtin-vocab/en-level-11.json', wordCount: 1000, unitCount: 25 },
    { level: 12, name: '英文詞彙 LV12', file: 'data/builtin-vocab/en-level-12.json', wordCount: 1000, unitCount: 25 },
    { level: 13, name: '日文詞彙 LV1', unitPrefix: '日文詞彙 LV1', pickLabel: '日文 LV1', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-1.json', wordCount: 1000, unitCount: 25 },
    { level: 14, name: '日文詞彙 LV2', unitPrefix: '日文詞彙 LV2', pickLabel: '日文 LV2', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-2.json', wordCount: 1000, unitCount: 25 },
    { level: 15, name: '日文詞彙 LV3', unitPrefix: '日文詞彙 LV3', pickLabel: '日文 LV3', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-3.json', wordCount: 1000, unitCount: 25 },
    { level: 16, name: '日文詞彙 LV4', unitPrefix: '日文詞彙 LV4', pickLabel: '日文 LV4', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-4.json', wordCount: 1000, unitCount: 25 },
    { level: 17, name: '日文詞彙 LV5', unitPrefix: '日文詞彙 LV5', pickLabel: '日文 LV5', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-5.json', wordCount: 1000, unitCount: 25 },
    { level: 18, name: '日文詞彙 LV6', unitPrefix: '日文詞彙 LV6', pickLabel: '日文 LV6', lang: 'ja', font: 'jp', file: 'data/builtin-vocab/ja-level-6.json', wordCount: 1050, unitCount: 27 }
];

// ------------------------------------------
// 英文片語：3000 筆分成 12 級（每級 250 筆），對應英文詞彙 LV1–12
//   在英文詞彙的內建關卡路徑中，每 4 個字彙單元插入 1 個片語單元
//   25 個字彙單元 → 6 個片語單元（每級 250 筆平均分配到這 6 個單元）
//   片語資料沿用 data/english-phrases/*.tsv（由 index.json 依序合併）
// ------------------------------------------
const BUILTIN_PHRASE_LEVEL_SIZE = 250;
const BUILTIN_PHRASE_INSERT_EVERY = 4;
const BUILTIN_PHRASE_BASE = 'data/english-phrases/';

function builtinPhraseInsertPoints(meta) {
    if (!meta || meta.lang === 'ja') return [];
    const total = meta.unitCount || Math.ceil((meta.wordCount || 0) / BUILTIN_VOCAB_UNIT_SIZE);
    const points = [];
    for (let n = BUILTIN_PHRASE_INSERT_EVERY; n < total; n += BUILTIN_PHRASE_INSERT_EVERY) points.push(n);
    return points;
}

function builtinPhraseUnitCount(meta) {
    return builtinPhraseInsertPoints(meta).length;
}

function builtinPhraseUnitSizes(meta) {
    const count = builtinPhraseUnitCount(meta);
    if (!count) return [];
    const base = Math.floor(BUILTIN_PHRASE_LEVEL_SIZE / count);
    const rem = BUILTIN_PHRASE_LEVEL_SIZE % count;
    return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

function builtinPhraseUnitRange(meta, phraseNo) {
    const sizes = builtinPhraseUnitSizes(meta);
    let start = 0;
    for (let i = 0; i < phraseNo - 1; i++) start += sizes[i] || 0;
    return { start: start, count: sizes[phraseNo - 1] || 0 };
}

function builtinPhraseUnitInfo(unitId) {
    const m = /^builtin_lv(\d+)_p(\d+)$/.exec(String(unitId || ''));
    return m ? { level: parseInt(m[1], 10), phraseNo: parseInt(m[2], 10) } : null;
}

function ensureBuiltinPhraseUnits(group, meta) {
    if (!group || !meta || meta.lang === 'ja') return false;
    group.units = group.units || [];
    const points = builtinPhraseInsertPoints(meta);
    const sizes = builtinPhraseUnitSizes(meta);
    let changed = false;
    points.forEach((afterUnitNo, idx) => {
        const phraseNo = idx + 1;
        const unitId = 'builtin_lv' + meta.level + '_p' + phraseNo;
        if (group.units.some(unit => unit.id === unitId)) return;
        const unitPrefix = meta.unitPrefix || meta.name;
        group.units.push({
            groupId: group.groupId,
            groupName: group.groupName || meta.name,
            id: unitId,
            name: unitPrefix + ' 片語 ' + phraseNo,
            builtin: true,
            phrase: true,
            afterUnitNo: afterUnitNo,
            wordCount: sizes[idx],
            words: [],
            vocabFont: meta.font || 'default'
        });
        changed = true;
    });
    return changed;
}

const builtinPhraseCache = { all: null, promise: null };

function fetchAllBuiltinPhrases() {
    if (builtinPhraseCache.all) return Promise.resolve(builtinPhraseCache.all);
    if (!builtinPhraseCache.promise) {
        builtinPhraseCache.promise = (async () => {
            const indexRes = await fetch(BUILTIN_PHRASE_BASE + 'index.json');
            if (!indexRes.ok) throw new Error('英文片語索引讀取失敗（HTTP ' + indexRes.status + '）');
            const names = await indexRes.json();
            const shardTexts = await Promise.all(names.map(async name => {
                const res = await fetch(BUILTIN_PHRASE_BASE + encodeURIComponent(name));
                if (!res.ok) throw new Error(name + ' 讀取失敗（HTTP ' + res.status + '）');
                return res.text();
            }));
            const records = [];
            shardTexts.forEach(text => {
                const lines = text.replace(/\r/g, '').split('\n').filter(line => line.trim());
                if (lines.length && lines[0].startsWith('片語\t')) lines.shift();
                lines.forEach(line => {
                    const cols = line.split('\t');
                    records.push({
                        '單字': (cols[0] || '').trim(),
                        '詞義': (cols[1] || '').trim(),
                        '讀音': '',
                        '搭配': (cols[2] || '').trim(),
                        '辨析': (cols[3] || '').trim(),
                        '語法': (cols[4] || '').trim(),
                        '例句': (cols[5] || '').trim()
                    });
                });
            });
            builtinPhraseCache.all = records;
            return records;
        })().finally(() => { builtinPhraseCache.promise = null; });
    }
    return builtinPhraseCache.promise;
}

function fillBuiltinPhraseUnit(group, meta, phraseNo, records) {
    const unit = (group.units || []).find(item => item.id === 'builtin_lv' + meta.level + '_p' + phraseNo);
    if (!unit) return 0;
    const range = builtinPhraseUnitRange(meta, phraseNo);
    const levelStart = (meta.level - 1) * BUILTIN_PHRASE_LEVEL_SIZE;
    const chunk = records.slice(levelStart + range.start, levelStart + range.start + range.count);
    unit.words = chunk.map((rec, i) => builtinVocabWord(rec, 'blp' + meta.level + '_' + (range.start + i)));
    unit.builtin = true;
    unit.wordCount = unit.words.length || range.count;
    return unit.words.length;
}

function builtinVocabBatches(meta) {
    return Array.isArray(meta.batches) && meta.batches.length
        ? meta.batches
        : [{ file: meta.file, unitOffset: 0, wordOffset: 0 }];
}

async function fetchBuiltinVocabBatch(meta, batch) {
    const res = await fetch(batch.file);
    if (!res.ok) throw new Error(`${meta.name} 讀取失敗（HTTP ${res.status}）`);
    const records = await res.json();
    if (!Array.isArray(records)) throw new Error(`${meta.name} 的資料格式不正確`);
    if (meta.lang === 'ja' && records.length && Array.isArray(records[0])) {
        return records.map(row => {
            const [word, meaning, reading, collocation, distinction, grammar, example] = Array.isArray(row) ? row : [];
            return {
                '單字': String(word ?? '').trim(),
                '詞義': String(meaning ?? '').trim(),
                '讀音': String(reading ?? '').trim(),
                '搭配': String(collocation ?? '').trim(),
                '辨析': String(distinction ?? '').trim(),
                '語法': String(grammar ?? '').trim(),
                '例句': String(example ?? '').trim()
            };
        });
    }
    return records;
}

async function fetchBuiltinVocabRecords(meta) {
    const recordsByBatch = await Promise.all(builtinVocabBatches(meta).map(batch => fetchBuiltinVocabBatch(meta, batch)));
    const records = recordsByBatch.flat();
    if (meta.lang === 'ja') return records;
    const normalize = w => String(w ?? '').trim().toLowerCase();
    const seen = new Set();
    const unique = records.filter(rec => {
        const key = normalize(rec['單字']);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    unique.sort((a, b) => String(a['單字'] ?? '').localeCompare(String(b['單字'] ?? ''), 'en', { sensitivity: 'base' }));
    return unique;
}

// 內建單字庫是唯讀的：單字不存進裝置，只在要用到某一級時才從資料檔讀進來
const builtinRecordsCache = new Map();
const builtinRecordPromises = new Map();

// 每一份內建單字庫另有一份只有「單字、詞義」的 brief JSON，搜尋與唯讀清單先用它，不讀原始大檔
function builtinBriefFileOf(meta) {
    return String((meta && meta.file) || '').replace(/\.json$/i, '') + '-brief.json';
}

function normalizeBuiltinBriefRecords(records) {
    return (Array.isArray(records) ? records : []).map(rec => {
        if (Array.isArray(rec)) {
            return { word: String(rec[0] ?? '').trim(), meaning: String(rec[1] ?? '').trim() };
        }
        const obj = rec || {};
        return {
            word: String(obj['單字'] ?? obj.word ?? '').trim(),
            meaning: String(obj['詞義'] ?? obj.meaning ?? '').trim()
        };
    });
}

const builtinBriefCache = new Map();
const builtinBriefPromises = new Map();

async function loadBuiltinBriefLevel(level) {
    if (builtinBriefCache.has(level)) return builtinBriefCache.get(level);
    const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === Number(level));
    if (!meta) return [];
    let promise = builtinBriefPromises.get(level);
    if (!promise) {
        promise = (async () => {
            try {
                const res = await fetch(builtinBriefFileOf(meta));
                if (res.ok) {
                    const data = await res.json();
                    return normalizeBuiltinBriefRecords(data);
                }
            } catch (e) { /* 讀取失敗時退回原始資料檔 */ }
            const records = await fetchBuiltinVocabRecords(meta);
            return normalizeBuiltinBriefRecords(records);
        })().then(brief => {
            builtinBriefCache.set(Number(level), brief);
            return brief;
        }).finally(() => { builtinBriefPromises.delete(level); });
        builtinBriefPromises.set(level, promise);
    }
    return promise;
}

async function loadAllBuiltinBriefLevels() {
    await Promise.all(BUILTIN_VOCAB_LEVELS.map(meta => loadBuiltinBriefLevel(meta.level).catch(() => [])));
}

async function fetchBuiltinRecordsCached(level) {
    if (builtinRecordsCache.has(level)) return builtinRecordsCache.get(level);
    const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === Number(level));
    if (!meta) return [];
    if (!builtinRecordPromises.has(level)) {
        const p = fetchBuiltinVocabRecords(meta).then(records => {
            builtinRecordsCache.set(level, records);
            return records;
        }).finally(() => { builtinRecordPromises.delete(level); });
        builtinRecordPromises.set(level, p);
    }
    return builtinRecordPromises.get(level);
}

function isBuiltinGroupId(groupId) {
    return /^builtin_lv\d+$/.test(String(groupId || ''));
}

function isBuiltinUnitId(unitId) {
    return /^builtin_lv\d+_(?:u|p)\d+$/.test(String(unitId || ''));
}

function isBuiltinGroup(group) {
    return !!(group && (group.builtin || isBuiltinGroupId(group.groupId)));
}

function builtinLevelFromGroupId(groupId) {
    const m = /^builtin_lv(\d+)$/.exec(String(groupId || ''));
    return m ? parseInt(m[1], 10) : null;
}

function builtinLevelFromUnitId(unitId) {
    const m = /^builtin_lv(\d+)_(?:u|p)\d+$/.exec(String(unitId || ''));
    return m ? parseInt(m[1], 10) : null;
}

async function fillBuiltinGroupWords(group, level, records, onProgress) {
    if (!group) return;
    const units = group.units || [];
    const total = Array.isArray(records) ? records.length : 0;
    for (let index = 0; index < units.length; index++) {
        const unit = units[index];
        if (/_p\d+$/.test(String(unit.id || ''))) continue;   // 片語單元由片語資料另行載入
        const m = /_u(\d+)$/.exec(String(unit.id || ''));
        const unitNo = m ? parseInt(m[1], 10) : (index + 1);
        const start = (unitNo - 1) * BUILTIN_VOCAB_UNIT_SIZE;
        const chunk = records.slice(start, start + BUILTIN_VOCAB_UNIT_SIZE);
        unit.words = chunk.map((rec, i) => builtinVocabWord(rec, 'blv' + level + '_' + (start + i)));
        unit.builtin = true;
        unit.wordCount = unit.words.length || BUILTIN_VOCAB_UNIT_SIZE;
        if (typeof onProgress === 'function') {
            onProgress(Math.min(total, start + chunk.length), total);
            if (typeof nextHourglassFrame === 'function') await nextHourglassFrame();
        }
    }
    group.builtin = true;
}

let builtinLoadingCount = 0;

async function loadBuiltinLevel(level, options = {}) {
    const group = (vocabBanks || []).find(g => g.groupId === 'builtin_lv' + level);
    if (!group) return [];
    if (builtinRecordsCache.has(level)) {
        const records = builtinRecordsCache.get(level);
        if ((group.units || []).some(unit => !(unit.words && unit.words.length))) await fillBuiltinGroupWords(group, level, records);
        return records;
    }
    const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === level);
    if (!meta) return [];
    const showLoader = !options.silent && typeof showHourglassLoading === 'function' && typeof hideHourglassLoading === 'function';
    const startedAt = Date.now();
    if (showLoader) {
        builtinLoadingCount++;
        showHourglassLoading('正在讀取內建單字庫...', `正在準備 ${meta.name} 的單字，請稍候`);
    }
    try {
        const records = await fetchBuiltinRecordsCached(level);
        if (showLoader && typeof setHourglassLoadingProgress === 'function') {
            setHourglassLoadingProgress(0, records.length);
            await fillBuiltinGroupWords(group, level, records, setHourglassLoadingProgress);
        } else {
            await fillBuiltinGroupWords(group, level, records);
        }
        return records;
    } finally {
        if (showLoader) {
            const left = 350 - (Date.now() - startedAt);
            if (left > 0) await new Promise(resolve => setTimeout(resolve, left));
            builtinLoadingCount = Math.max(0, builtinLoadingCount - 1);
            if (builtinLoadingCount === 0) hideHourglassLoading();
        }
    }
}

async function ensureBuiltinGroupLoaded(groupId) {
    const level = builtinLevelFromGroupId(groupId);
    if (level === null) return;
    await loadBuiltinLevel(level).catch(() => []);
}

async function loadBuiltinPhraseUnit(level, phraseNo, options = {}) {
    const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === level);
    const group = (vocabBanks || []).find(g => g.groupId === 'builtin_lv' + level);
    if (!meta || !group) return 0;
    ensureBuiltinPhraseUnits(group, meta);
    const unit = (group.units || []).find(u => u.id === 'builtin_lv' + level + '_p' + phraseNo);
    if (unit && unit.words && unit.words.length) return unit.words.length;
    const showLoader = !options.silent && typeof showHourglassLoading === 'function' && typeof hideHourglassLoading === 'function';
    const startedAt = Date.now();
    if (showLoader) {
        builtinLoadingCount++;
        showHourglassLoading('正在讀取內建片語...', `正在準備 ${meta.name} 的片語，請稍候`);
    }
    try {
        const records = await fetchAllBuiltinPhrases();
        return fillBuiltinPhraseUnit(group, meta, phraseNo, records);
    } finally {
        if (showLoader) {
            const left = 350 - (Date.now() - startedAt);
            if (left > 0) await new Promise(resolve => setTimeout(resolve, left));
            builtinLoadingCount = Math.max(0, builtinLoadingCount - 1);
            if (builtinLoadingCount === 0) hideHourglassLoading();
        }
    }
}

async function ensureBuiltinUnitLoaded(unitId) {
    const group = findGroupByUnitId(unitId);
    if (group && /^builtin_mixed_/.test(String(group.groupId || ''))) {
        if (typeof hydrateMixedGroup === 'function') await hydrateMixedGroup(group).catch(() => {});
        return;
    }
    const phrase = builtinPhraseUnitInfo(unitId);
    if (phrase) {
        await loadBuiltinPhraseUnit(phrase.level, phrase.phraseNo).catch(() => 0);
        return;
    }
    const level = builtinLevelFromUnitId(unitId);
    if (level === null) return;
    await loadBuiltinLevel(level).catch(() => []);
}

function builtinFsrsLevels() {
    const levels = new Set();
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    Object.keys(cards).forEach(id => {
        const m = /^(?:blv|blp)(\d+)_/.exec(id);
        if (m) levels.add(parseInt(m[1], 10));
    });
    return [...levels];
}

async function ensureBuiltinFsrsLoaded(options = {}) {
    const cards = (typeof fsrsCards === 'object' && fsrsCards) ? fsrsCards : {};
    const levels = builtinFsrsLevels().filter(level => (vocabBanks || []).some(g => g.groupId === 'builtin_lv' + level));
    await Promise.all(levels.map(level => loadBuiltinLevel(level, options).catch(() => [])));
    const phraseJobs = [];
    let changed = false;
    (vocabBanks || []).forEach(group => {
        if (!isBuiltinGroup(group)) return;
        const level = builtinLevelFromGroupId(group.groupId);
        if (level === null) return;
        const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === level);
        if (!meta || meta.lang === 'ja') return;
        if (ensureBuiltinPhraseUnits(group, meta)) changed = true;
        (group.units || []).filter(unit => unit && unit.phrase).forEach(unit => {
            const info = builtinPhraseUnitInfo(unit.id);
            if (!info) return;
            const range = builtinPhraseUnitRange(meta, info.phraseNo);
            let hasCard = false;
            for (let i = 0; i < range.count; i++) {
                if (cards['blp' + level + '_' + (range.start + i)]) { hasCard = true; break; }
            }
            if (hasCard) phraseJobs.push(loadBuiltinPhraseUnit(level, info.phraseNo, options).catch(() => 0));
        });
    });
    if (changed) {
        try { saveVocabBanks(); } catch (e) { /* 空間不足時仍可繼續使用 */ }
    }
    await Promise.all(phraseJobs);
}

async function ensureAllBuiltinLoaded() {
    const levels = [...new Set((vocabBanks || []).filter(isBuiltinGroup)
        .map(g => builtinLevelFromGroupId(g.groupId)).filter(v => v !== null))];
    await Promise.all(levels.map(level => loadBuiltinLevel(level).catch(() => [])));
}

async function bootstrapBuiltinVocab() {
    try { if (typeof hydrateAllMixedGroupsBrief === 'function') await hydrateAllMixedGroupsBrief(); } catch (e) { /* 讀取失敗時維持原狀 */ }
    try { await ensureBuiltinFsrsLoaded({ silent: true }); } catch (e) { /* 讀取失敗時維持原狀 */ }
    if (typeof refreshFsrsViews === 'function') { try { refreshFsrsViews(); } catch (e) {} }
    if (typeof renderVocabManager === 'function' && typeof currentView !== 'undefined' && currentView === 'vocab') renderVocabManager();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(bootstrapBuiltinVocab, 0));
else setTimeout(bootstrapBuiltinVocab, 0);

function openBuiltinVocabModal() {
    const list = document.getElementById('vocab-builtin-list');
    if (!list) return;
    list.innerHTML = BUILTIN_VOCAB_LEVELS.map(meta => {
        const units = meta.unitCount || Math.ceil(meta.wordCount / BUILTIN_VOCAB_UNIT_SIZE);
        return `
        <label style="display:flex; gap:10px; align-items:flex-start; padding:9px 0; border-bottom:1px solid var(--border); cursor:pointer;">
            <input type="checkbox" class="builtin-vocab-pick" value="${meta.level}" checked style="margin-top: 4px;">
            <span>
                <b>${escapeHtml(meta.name)}</b>
                <span style="display:block; font-size:0.8rem; opacity:0.7;">${meta.wordCount} 個字，${units} 個單元（每單元 ${BUILTIN_VOCAB_UNIT_SIZE} 個字）</span>
            </span>
        </label>`;
    }).join('');
    openModal('vocab-builtin-modal');
}

function toggleAllBuiltinVocab(checked) {
    document.querySelectorAll('#vocab-builtin-list .builtin-vocab-pick').forEach(el => { el.checked = checked; });
}

// 一筆內建資料 → 單字庫的單字格式：單字、意思、讀音之外的欄位全部放進補充
function builtinVocabAutoFields(rec) {
    const word = String(rec['單字'] ?? '').trim();
    const lower = word.toLowerCase();
    const def = String(rec['原文釋義'] ?? '').trim();
    const meaning = String(rec['詞義'] ?? '').trim();
    const tags = Array.isArray(rec['標籤']) ? rec['標籤'].join(' ') : '';
    const firstGloss = meaning.split(/[；;。]/)[0].trim() || meaning;
    let pos = null;
    if (/動詞/.test(tags) || /^(?:\(?\s*)?v\./i.test(meaning)) pos = 'verb';
    else if (/形容詞/.test(tags) || /^(?:\(?\s*)?adj\./i.test(meaning)) pos = 'adjective';
    else if (/副詞/.test(tags) || /^(?:\(?\s*)?adv\./i.test(meaning)) pos = 'adverb';
    else if (/名詞/.test(tags) || /^(?:\(?\s*)?n\./i.test(meaning)) pos = 'noun';
    else if (/^to\s/i.test(def)) pos = 'verb';
    else if (/^(?:a|an|the|any|someone|something|one who|a person|a place|a thing|plural of)\b/i.test(def)) pos = 'noun';
    else if (/^(?:having|of|relating|pertaining|characterized|not |being |capable|full of|lacking|showing|serving|tending|very |more |most |involving|marked by|given to|fond of|covered|containing|made of|like |used to|able to)\b/i.test(def)) pos = 'adjective';
    else if (/^(?:in|with|to a|at|by|often)\b/i.test(def) && /\b(?:manner|way|degree|extent)\b/i.test(def)) pos = 'adverb';
    else if (lower.endsWith('ly')) pos = 'adverb';
    else if (/(?:tion|sion|ment|ness|ity|ance|ence|ship|hood|ism|ist|age|ure|er|or)$/.test(lower)) pos = 'noun';
    else if (/(?:ous|ful|less|able|ible|ive|ic|ical|ary|ory|ish|ant|ent|al)$/.test(lower)) pos = 'adjective';
    else if (/(?:ize|ise|ify|ate|en)$/.test(lower)) pos = 'verb';

    const article = /^[aeiou]/i.test(word) ? 'an' : 'a';
    let collocation;
    let distinction;
    let grammar;
    if (pos === 'verb') {
        collocation = `${word} + 受詞；${word} + to V；${word} + 介系詞 + 名詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；動詞用法注意及物／不及物、搭配介系詞與語氣強弱，避免與近義動詞混用。` : '注意及物／不及物用法、搭配介系詞與語氣強弱，避免與近義動詞混用。';
        grammar = '動詞用法：注意主詞與時態一致；及物時後接受詞，不及物時常接介系詞。';
    } else if (pos === 'adjective') {
        collocation = `${article} ${word} + 名詞；be ${word}；very ${word}`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；形容詞用法注意修飾對象、程度強弱與褒貶語氣，勿與近義形容詞混用。` : '注意修飾對象、程度強弱與褒貶語氣，勿與近義形容詞混用。';
        grammar = '形容詞用法：可置於名詞前或 be／系動詞後；程度可用 very、quite 等修飾。';
    } else if (pos === 'adverb') {
        collocation = `${word} + 動詞／形容詞；${word} + 句子`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；副詞用法注意修飾對象與正式程度，區分近義副詞的語氣。` : '注意修飾對象與正式程度，區分近義副詞的語氣。';
        grammar = '副詞用法：可修飾動詞、形容詞或整句，位置與語氣依句意調整。';
    } else if (pos === 'noun') {
        collocation = `${article} ${word}；the ${word}；${word} of + 名詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；名詞用法注意可數／不可數、單複數與常見搭配，並區分近義名詞的範圍。` : '注意可數／不可數、單複數與常見搭配，並區分近義名詞的範圍。';
        grammar = '名詞用法：注意可數／不可數、單複數與冠詞；也可作修飾語修飾名詞。';
    } else {
        collocation = `${article} ${word}；${word} + 名詞／動詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；使用時注意詞性、搭配限制與語氣，避免與近義詞混用。` : '使用時注意詞性、搭配限制與語氣，避免與近義詞混用。';
        grammar = '依詞義判斷詞性與句型；使用時注意詞形變化、搭配介系詞與上下文語氣。';
    }
    return {
        '搭配': collocation,
        '辨析': distinction,
        '語法': grammar
    };
}

function builtinVocabWord(rec, id) {
    const auto = builtinVocabAutoFields(rec);
    const noteLines = [
        ['原文釋義', rec['原文釋義']],
        ['搭配', rec['搭配'] || auto['搭配']],
        ['辨析', rec['辨析'] || auto['辨析']],
        ['語法', rec['語法'] || auto['語法']],
        ['例句', rec['例句']]
    ].filter(([, v]) => v).map(([label, v]) => `${label}：${v}`);
    if (Array.isArray(rec['標籤']) && rec['標籤'].length) noteLines.push(`標籤：${rec['標籤'].join('、')}`);
    const meaning = String(rec['詞義'] ?? '').trim();
    return {
        id: id,
        word: String(rec['單字'] ?? '').trim(),
        meanings: meaning ? meaning.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [],
        reading: String(rec['讀音'] ?? '').trim(),
        note: noteLines.join('\n')
    };
}

async function loadBuiltinVocab() {
    const picks = [...document.querySelectorAll('#vocab-builtin-list .builtin-vocab-pick:checked')].map(el => parseInt(el.value, 10));
    if (picks.length === 0) return alert('請先勾選要讀取的單字庫。');

    const btn = document.getElementById('vocab-builtin-load-btn');
    const modal = document.getElementById('vocab-builtin-modal');
    const btnText = btn ? btn.textContent : '';
    const startedAt = Date.now();
    if (btn) { btn.disabled = true; btn.textContent = '讀取中…'; }
    if (modal) modal.classList.remove('active', 'closing');   // 讀取時只留沙漏遮罩，避免兩層視窗疊在一起
    showHourglassLoading('正在讀取內建單字庫...', '正在準備單字、詞義與讀音，請稍候');

    const snapshot = JSON.stringify(vocabBanks);   // 讀取失敗或儲存空間不足時可以還原
    let addedUnits = 0, addedWords = 0, skippedUnits = 0;
    let failure = null;
    const totalPlanWords = picks.reduce((sum, level) => {
        const m = BUILTIN_VOCAB_LEVELS.find(item => item.level === level);
        return sum + (m ? (m.wordCount || 0) : 0);
    }, 0);
    let plannedWordsDone = 0;
    let unitsSinceYield = 0;
    if (totalPlanWords > 0 && typeof setHourglassLoadingProgress === 'function') {
        setHourglassLoadingProgress(0, totalPlanWords);
    }

    try {
        for (const level of picks) {
            const meta = BUILTIN_VOCAB_LEVELS.find(m => m.level === level);
            if (!meta) continue;

            const groupName = meta.groupName || meta.name;
            let group = vocabBanks.find(g => g.groupId === 'builtin_lv' + level || g.groupName === groupName);
            if (!group) {
                group = { groupId: 'builtin_lv' + level, groupName: groupName, builtin: true, units: [] };
                vocabBanks.push(group);
            }
            group.builtin = true;
            group.units = group.units || [];

            const unitPrefix = meta.unitPrefix || meta.name;
            const unitTotal = meta.unitCount || Math.ceil((meta.wordCount || 0) / BUILTIN_VOCAB_UNIT_SIZE);
            for (let unitNo = 1; unitNo <= unitTotal; unitNo++) {
                const unitName = `${unitPrefix} ${unitNo}`;
                const start = (unitNo - 1) * BUILTIN_VOCAB_UNIT_SIZE;
                const wordCount = Math.max(0, Math.min(BUILTIN_VOCAB_UNIT_SIZE, (meta.wordCount || 0) - start));
                plannedWordsDone += wordCount;
                if (findUnitByName(unitName)) {
                    skippedUnits++;
                } else {
                    // 只建立單元骨架；單字在開始使用這一級時才從資料檔讀進來
                    const unit = {
                        groupId: group.groupId,
                        groupName: groupName,
                        id: 'builtin_lv' + level + '_u' + unitNo,
                        name: unitName,
                        builtin: true,
                        wordCount: wordCount || BUILTIN_VOCAB_UNIT_SIZE,
                        words: [],
                        vocabFont: meta.font || 'default'
                    };
                    group.units.push(unit);
                    addedUnits++;
                    addedWords += wordCount;
                }
                if (totalPlanWords > 0 && typeof setHourglassLoadingProgress === 'function') {
                    setHourglassLoadingProgress(Math.min(totalPlanWords, plannedWordsDone), totalPlanWords);
                }
                if (typeof nextHourglassFrame === 'function' && ++unitsSinceYield >= 4) {
                    unitsSinceYield = 0;
                    await nextHourglassFrame();
                }
            }
            if (builtinRecordsCache.has(level)) await fillBuiltinGroupWords(group, level, builtinRecordsCache.get(level));
        }
        saveVocabBanks();
    } catch (e) {
        vocabBanks = JSON.parse(snapshot);   // 還原到讀取前的狀態
        failure = e;
    }

    // 沙漏至少顯示一下，避免快取命中時一閃而過看不到動畫
    const left = 500 - (Date.now() - startedAt);
    if (left > 0) await new Promise(resolve => setTimeout(resolve, left));
    hideHourglassLoading();
    if (btn) { btn.disabled = false; btn.textContent = btnText; }

    if (failure) {
        if (modal) openModal('vocab-builtin-modal');
        return alert('讀取內建單字庫失敗：' + (failure && failure.message ? failure.message : failure));
    }

    closeModal('vocab-builtin-modal');
    renderVocabManager();
    alert(`已新增 ${addedUnits} 個單元、${addedWords} 個單字（唯讀，使用時才讀取）。` + (skippedUnits ? `另有 ${skippedUnits} 個同名單元已存在而略過。` : ''));
}

// 在目前的主題底下自由新增一個單元（名稱可自訂，不用照編號規則）
function addVocabUnitToGroup() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return alert('找不到這個單字庫，請重新開啟。');
    if (isBuiltinGroup(group)) return alert('內建單字庫是唯讀的，不能新增單元。');
    const units = group.units || [];
    const groupName = group.groupName || '單字庫';

    // 預設名稱：沿用最後一個單元的編號 +1；沒有編號就用單元數 +1
    let defName = `${groupName} ${units.length + 1}`;
    let maxN = -1, prefix = '';
    units.forEach(u => {
        const mt = String(u.name || u.title || '').match(/^(.*?)(\d+)\s*$/);
        if (mt && parseInt(mt[2], 10) > maxN) { maxN = parseInt(mt[2], 10); prefix = mt[1]; }
    });
    if (maxN >= 0) defName = prefix + (maxN + 1);

    const input = prompt('新單元的名稱：', defName);
    if (input === null) return;
    const name = input.trim();
    if (!name) return alert('請輸入單元名稱。');
    if (findUnitByName(name)) return alert('已經有同名的單元了，請換一個名稱。');

    group.units = units;
    group.units.push({
        groupId: group.groupId,
        groupName: groupName,
        id: crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString()),
        name: name,
        words: [],
        vocabFont: (units[0] && units[0].vocabFont) || 'default'
    });
    saveVocabBanks();
    openVocabUnitsModal(group.groupId);
}

// 修改單一單元的名稱
function renameVocabUnit(unitId) {
    const unit = doubleFind(unitId);
    if (!unit) return;
    if (isBuiltinUnitId(unitId)) return alert('內建單字庫是唯讀的，不能重新命名。');
    const oldName = unit.name || unit.title || '';
    const input = prompt('新的單元名稱：', oldName);
    if (input === null) return;
    const name = input.trim();
    if (!name) return alert('請輸入單元名稱。');
    if (name === oldName) return;
    if (findUnitByName(name)) return alert('已經有同名的單元了，請換一個名稱。');
    unit.name = name;
    saveVocabBanks();
    openVocabUnitsModal(currentSelectedGroupId);
}

// 批次新增單元：可用名稱清單，也可用「前綴 + 數字下界到上界」自動產生
function openBatchAddVocabUnitsModal() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return alert('找不到這個單字庫，請重新開啟。');
    if (isBuiltinGroup(group)) return alert('內建單字庫是唯讀的，不能新增單元。');
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('vocab-batch-add-names', '');
    setVal('vocab-batch-prefix', group.groupName || '');
    setVal('vocab-batch-min', '');
    setVal('vocab-batch-max', '');
    openModal('vocab-batch-add-modal');
}

function saveBatchVocabUnits() {
    const group = vocabBanks.find(g => g.groupId === currentSelectedGroupId);
    if (!group) return alert('找不到這個單字庫，請重新開啟。');
    if (isBuiltinGroup(group)) return alert('內建單字庫是唯讀的，不能新增單元。');
    const val = id => ((document.getElementById(id) || {}).value || '').trim();

    // 1. 名稱清單
    const raw = (document.getElementById('vocab-batch-add-names') || {}).value || '';
    const names = raw.split(/\r?\n|[,，、]/).map(s => s.trim()).filter(Boolean);

    // 2. 數字範圍：有填下界或上界就產生「前綴 數字」
    const minRaw = val('vocab-batch-min');
    const maxRaw = val('vocab-batch-max');
    let rangeNames = [];
    if (minRaw !== '' || maxRaw !== '') {
        if (minRaw === '' || maxRaw === '') return alert('數字範圍請同時填寫下界和上界。');
        const min = parseInt(minRaw, 10);
        const max = parseInt(maxRaw, 10);
        if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0) return alert('數字下界和上界請輸入 0 以上的整數。');
        if (max < min) return alert('數字上界不能小於下界。');
        if (max - min + 1 > 200) return alert('一次最多新增 200 個單元，請縮小範圍。');
        const prefix = val('vocab-batch-prefix');
        for (let n = min; n <= max; n++) {
            rangeNames.push(prefix ? `${prefix} ${n}` : String(n));
        }
    }

    const allNames = [...names, ...rangeNames];
    if (allNames.length === 0) return alert('請輸入單元名稱，或填寫數字範圍。');
    if (allNames.length > 200) return alert('一次最多新增 200 個單元。');

    group.units = group.units || [];
    const font = (group.units[0] && group.units[0].vocabFont) || 'default';
    const seen = new Set();
    let added = 0;
    let dup = 0;
    allNames.forEach(name => {
        if (seen.has(name) || findUnitByName(name)) { dup++; return; }
        seen.add(name);
        group.units.push({
            groupId: group.groupId,
            groupName: group.groupName || '單字庫',
            id: crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString() + Math.random().toString()),
            name: name,
            words: [],
            vocabFont: font
        });
        added++;
    });

    if (added === 0) return alert('這些名稱都已經有同名單元，沒有新增任何單元。');
    saveVocabBanks();
    closeModal('vocab-batch-add-modal');
    openVocabUnitsModal(group.groupId);
    if (dup > 0) alert(`已新增 ${added} 個單元，另有 ${dup} 個同名單元已存在而略過。`);
}

// 第二層：某主題底下的單元列表
async function openVocabUnitsModal(groupId) {
    currentSelectedGroupId = groupId;

    await ensureBuiltinGroupLoaded(groupId);

    const group = vocabBanks.find(g => g.groupId === groupId);
    const readonly = isBuiltinGroup(group) || /^builtin_mixed_/.test(String(groupId || ''));

    const titleEl = document.getElementById('vocab-units-title');
    if (titleEl) titleEl.innerText = group ? (group.groupName + (readonly ? '（唯讀）' : '')) : '單元列表';

    syncVocabModeControls(group);

    const listContainer = document.getElementById('vocab-unit-list');
    if (!listContainer) return;
    listContainer.innerHTML = '';

    const units = visibleVocabUnits(group);

    if (units.length === 0) {
        listContainer.innerHTML = '<p style="text-align:center; opacity:0.5; padding: 20px 0;">此主題下無單元</p>';
    } else {
        units.forEach((unit, ui) => {
            const wordCount = (unit.words || []).length || unit.wordCount || 0;
            const displayName = unit.name || unit.title || '未命名單元';

            // 標題自成一行（太長會換成多行），按鈕獨立排在下一行
            const row = document.createElement('div');
            row.className = 'vocab-item-row';
            row.style.flexDirection = 'column';
            row.style.alignItems = 'stretch';
            row.style.gap = '10px';
            row.innerHTML = `
                <div style="min-width: 0; word-break: normal; overflow-wrap: anywhere; display: flex; align-items: center; flex-wrap: wrap; gap: 6px;">
                    <strong>${escapeHtml(displayName)}</strong>
                    <span style="font-size: 0.85rem; opacity: 0.7; white-space: nowrap;">(${wordCount} 個單字)</span>
                    ${readonly ? '' : iconBtn('squarePen', '重新命名', `renameVocabUnit('${unit.id}')`, { style: 'flex: none;' })}
                </div>
                <div style="display: flex; gap: 8px; align-items: center;">
                    ${readonly ? '' : movePairHtml(`moveVocabUnit('${unit.id}', -1)`, `moveVocabUnit('${unit.id}', 1)`, ui === 0, ui === units.length - 1)}
                    ${iconBtn('pencil', readonly ? '檢視單字' : '檢視/編輯單字', `openVocabBankDetail('${unit.id}')`, { style: 'flex: 1;' })}
                    ${iconBtn('play', '開始', `startVocabUnitSession('${unit.id}')`, { style: 'flex: 1;' })}
                    ${iconBtn('calendarPlus', '建立計畫', `openUnitPlanModal('${unit.id}')`, { style: 'flex: 1;' })}
                    ${iconBtn('checkCircle', '標記熟練（批次）', `openMasteryModal('${currentSelectedGroupId}', '${unit.id}')`, { style: 'flex: 1;' })}
                    ${readonly ? '' : iconBtn('trash', '刪除', `deleteVocabUnit('${unit.id}')`, { cls: 'delete-btn', style: 'flex: 1;' })}
                </div>
            `;
            listContainer.appendChild(row);
        });
    }

    document.querySelectorAll('#vocab-units-modal [onclick="addVocabUnitToGroup()"], #vocab-units-modal [onclick="openBatchAddVocabUnitsModal()"]')
        .forEach(el => { el.style.display = readonly ? 'none' : ''; });

    openModal('vocab-units-modal');
}

// 解除任務與單元的綁定：該單元的「待複習單字」任務移除，其餘任務變回一般任務
function detachTasksFromUnits(unitIds) {
    const ids = new Set(unitIds);
    tasks = tasks.filter(t => !(ids.has(t.vocabBankId) && t.type === 'vocab_review'));
    tasks.forEach(t => {
        if (ids.has(t.vocabBankId)) {
            t.vocabBankId = null;
            t.enableVocab = false;
            t.isVocab = false;
            delete t.vocabState;
        }
    });
}

function countTasksBoundToUnits(unitIds) {
    const ids = new Set(unitIds);
    return tasks.filter(t => t.vocabBankId && ids.has(t.vocabBankId)).length;
}

function boundTasksNote(count) {
    if (count <= 0) return '';
    return `\n\n行事曆中有 ${count} 個任務綁定了這些單字：「待複習單字」任務會一併移除，其餘任務會變成一般任務。`;
}

// 刪除單一單元
async function deleteVocabUnit(unitId) {
    const unit = doubleFind(unitId);
    if (!unit) return;
    if (isBuiltinUnitId(unitId)) return alert('內建單字庫是唯讀的，不能刪除單元。');

    const msg = `要刪除單元「${unit.name}」嗎？\n共 ${(unit.words || []).length} 個單字，刪除後無法復原。`
        + boundTasksNote(countTasksBoundToUnits([unitId]));
    if (!(await swipeConfirm(msg, { title: '刪除單元', label: '往右滑動刪除', danger: true }))) return;

    // 從所屬群組移除；群組空了就整組移除
    vocabBanks.forEach(g => { g.units = (g.units || []).filter(u => u.id !== unitId); });
    vocabBanks = vocabBanks.filter(g => (g.units || []).length > 0);
    saveVocabBanks();

    detachTasksFromUnits([unitId]);
    saveAndRefresh();

    // 重新整理畫面
    if (vocabBanks.some(g => g.groupId === currentSelectedGroupId)) {
        openVocabUnitsModal(currentSelectedGroupId);
    } else {
        closeModal('vocab-units-modal');
        renderVocabManager();
    }
}

// 刪除整個單字庫（主題，連同底下所有單元）
async function deleteVocabGroup(groupId) {
    const group = vocabBanks.find(g => g.groupId === groupId);
    if (!group) return;

    const units = group.units || [];
    const unitIds = units.map(u => u.id);
    const wordCount = units.reduce((sum, u) => sum + ((u.words && u.words.length) || u.wordCount || 0), 0);

    const msg = `要刪除整個單字庫「${group.groupName || '未命名群組'}」嗎？\n包含 ${units.length} 個單元、共 ${wordCount} 個單字，刪除後無法復原。`
        + boundTasksNote(countTasksBoundToUnits(unitIds));
    if (!(await swipeConfirm(msg, { title: '刪除單字庫', label: '往右滑動刪除', danger: true }))) return;

    vocabBanks = vocabBanks.filter(g => g.groupId !== groupId);
    saveVocabBanks();

    detachTasksFromUnits(unitIds);
    saveAndRefresh();

    if (currentSelectedGroupId === groupId) currentSelectedGroupId = null;
    renderVocabManager(); // 重新整理主題列表
}

// 第三層：從單元列表進入，檢視 / 編輯單字（內建單字庫只讀）
async function openVocabBankDetail(unitId) {
    reviewTask = null;

    let bank = doubleFind(unitId);
    if (!bank) {
        await ensureBuiltinUnitLoaded(unitId);
        bank = doubleFind(unitId);
    }
    if (!bank) {
        alert('找不到該單字庫！');
        return;
    }

    currentWorkingBankId = bank.id;
    const readonly = isReadonlyVocabBank(bank);
    let words = bank.words || [];
    if (readonly) {
        const briefWords = await readonlyBriefWordsForBank(bank);
        if (briefWords) words = briefWords;
        else {
            await ensureBuiltinUnitLoaded(unitId);
            const loaded = doubleFind(unitId);
            if (loaded) words = loaded.words || [];
        }
    } else {
        await ensureBuiltinUnitLoaded(unitId);
        const loaded = doubleFind(unitId);
        if (loaded) words = loaded.words || [];
    }

    const titleEl = document.getElementById('vocab-detail-title');
    if (titleEl) titleEl.innerText = readonly ? `檢視單字庫（唯讀）：${bank.name}` : `編輯單字庫：${bank.name}`;

    const fontSelect = document.getElementById('vocab-font-select');
    if (fontSelect) fontSelect.value = bank.vocabFont || 'default';

    setRowsWordFont('vocab-rows-container', bank.vocabFont);
    if (readonly) renderReadonlyVocabGrid(words, bank.vocabFont);
    else fillVocabRows('vocab-rows-container', words);
    setVocabDetailReadonly(readonly);
    openModal('vocab-detail-modal');
    applyVocabLayout();
}

function isReadonlyVocabBank(bank) {
    if (!bank) return false;
    if (bank.readonly || bank.builtin) return true;
    if (isBuiltinUnitId(bank.id)) return true;
    const group = findGroupByUnitId(bank.id);
    return !!(group && /^builtin_mixed_/.test(String(group.groupId || '')));
}

function builtinWordRefFromId(id) {
    const m = /^blv(\d+)_(\d+)$/.exec(String(id || ''));
    return m ? { level: parseInt(m[1], 10), index: parseInt(m[2], 10) } : null;
}

// 唯讀清單只需要 brief JSON（單字＋詞義），原始單字庫 JSON 等點開單字細節才讀
async function readonlyBriefWordsForBank(bank) {
    if (!bank) return null;
    const id = String(bank.id || '');
    const builtinUnit = /^builtin_lv(\d+)_u(\d+)$/.exec(id);
    if (builtinUnit) {
        const level = parseInt(builtinUnit[1], 10);
        const unitNo = parseInt(builtinUnit[2], 10);
        const brief = await loadBuiltinBriefLevel(level);
        const start = (unitNo - 1) * BUILTIN_VOCAB_UNIT_SIZE;
        const count = Math.min(bank.wordCount || BUILTIN_VOCAB_UNIT_SIZE, Math.max(0, brief.length - start));
        return brief.slice(start, start + count).map((rec, i) => ({
            id: 'blv' + level + '_' + (start + i),
            word: rec.word,
            meanings: rec.meaning ? rec.meaning.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [],
            reading: '',
            note: '',
            __builtinRef: { level: level, index: start + i }
        }));
    }
    if (/^builtin_lv\d+_p\d+$/.test(id)) return null;   // 片語單元走原本的片語資料

    const group = findGroupByUnitId(id);
    if (group && /^builtin_mixed_/.test(String(group.groupId || ''))) {
        const source = Array.isArray(bank.words) ? bank.words : [];
        const results = new Array(source.length).fill(null);
        const refs = [];
        source.forEach((raw, pos) => {
            const ref = raw && builtinWordRefFromId(raw.id);
            if (ref) refs.push({ ref: ref, pos: pos, id: raw.id });
            else results[pos] = normalizeWordEntry(raw);
        });
        const levels = [...new Set(refs.map(item => item.ref.level))];
        await Promise.all(levels.map(async level => {
            let brief = [];
            try { brief = await loadBuiltinBriefLevel(level); } catch (e) { brief = []; }
            refs.filter(item => item.ref.level === level).forEach(item => {
                const rec = brief[item.ref.index] || { word: '', meaning: '' };
                results[item.pos] = {
                    id: item.id,
                    word: rec.word,
                    meanings: rec.meaning ? rec.meaning.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [],
                    reading: '',
                    note: '',
                    __builtinRef: { level: item.ref.level, index: item.ref.index }
                };
            });
        }));
        return results.map((word, i) => word || normalizeWordEntry(source[i]));
    }
    return null;
}

async function ensureReadonlyWordFull(word) {
    if (!word || !word.__builtinRef || word.__fullLoaded) return word;
    const ref = word.__builtinRef;
    const records = await fetchBuiltinRecordsCached(ref.level);
    const record = records[ref.index];
    if (record) {
        const full = builtinVocabWord(record, word.id || ('blv' + ref.level + '_' + ref.index));
        word.word = full.word;
        word.meanings = full.meanings;
        word.reading = full.reading;
        word.note = full.note;
    }
    word.__fullLoaded = true;
    return word;
}

// 唯讀單字檢視：很多扁平單字卡，點一下看細節
let readonlyVocabWords = [];

function renderReadonlyVocabGrid(words, vocabFont) {
    const grid = document.getElementById('vocab-readonly-grid');
    if (!grid) return;
    readonlyVocabWords = Array.isArray(words) ? words : [];
    const fontClass = getCustomFontClass(vocabFont);
    grid.innerHTML = readonlyVocabWords.length
        ? readonlyVocabWords.map((word, index) => `<button type="button" class="vocab-readonly-card ${fontClass}" onclick="openReadonlyVocabWord(${index})">${escapeHtml(word.word || '（未填單字）')}</button>`).join('')
        : '<div class="vocab-readonly-empty">這個單元沒有單字。</div>';
}

function showVocabWordDetail(word) {
    const body = document.getElementById('vocab-word-detail-body');
    if (!body || !word) return;
    const meanings = Array.isArray(word.meanings) ? word.meanings.filter(m => String(m || '').trim()) : [];
    const meaningHtml = meanings.length
        ? meanings.map(m => `<div class="vocab-word-detail-meaning">${escapeHtml(m)}</div>`).join('')
        : '<div class="vocab-word-detail-muted">（沒有提供詞義）</div>';
    const note = String(word.note || '').trim();
    body.innerHTML = `
        <div class="vocab-word-detail-head">
            <div class="vocab-word-detail-word">${escapeHtml(word.word || '')}</div>
            ${word.reading ? `<div class="vocab-word-detail-reading">${escapeHtml(word.reading)}</div>` : ''}
        </div>
        <section class="vocab-word-detail-section">
            <div class="vocab-word-detail-label">詞義</div>
            ${meaningHtml}
        </section>
        ${note ? `<section class="vocab-word-detail-section">
            <div class="vocab-word-detail-label">補充</div>
            <div class="vocab-word-detail-note">${escapeHtml(note)}</div>
        </section>` : ''}
    `;
    openModal('vocab-word-detail-modal');
}

async function openReadonlyVocabWord(index) {
    const word = readonlyVocabWords[index];
    if (!word) return;
    if (word.__builtinRef && !word.__fullLoaded) {
        const showLoader = typeof showHourglassLoading === 'function' && typeof hideHourglassLoading === 'function';
        if (showLoader) showHourglassLoading('正在讀取單字詳細...', '正在讀取原本的單字庫資料，請稍候');
        try { await ensureReadonlyWordFull(word); }
        catch (e) {
            if (showLoader) hideHourglassLoading();
            alert('讀取單字詳細失敗：' + (e && e.message ? e.message : e));
            return;
        }
        if (showLoader) hideHourglassLoading();
    }
    showVocabWordDetail(word);
}

function setVocabDetailReadonly(readonly) {
    const modal = document.getElementById('vocab-detail-modal');
    if (!modal) return;
    modal.classList.toggle('vocab-readonly', !!readonly);
    modal.querySelectorAll('#vocab-rows-container input, #vocab-rows-container textarea, #vocab-rows-container .vocab-act')
        .forEach(el => { el.disabled = !!readonly; });
    modal.querySelectorAll('.vocab-row-edit-only').forEach(el => { el.style.display = readonly ? 'none' : ''; });
    const grid = document.getElementById('vocab-readonly-grid');
    const rows = document.getElementById('vocab-rows-container');
    const header = document.getElementById('vocab-detail-header');
    const layoutBtn = document.getElementById('vocab-detail-layout-btn');
    if (grid) grid.classList.toggle('hidden', !readonly);
    if (rows) rows.classList.toggle('hidden', !!readonly);
    if (layoutBtn) layoutBtn.classList.toggle('hidden', !!readonly);
    if (readonly && header) header.classList.add('hidden');
}

function saveVocabDetailModal() {
    if (!currentWorkingBankId) {
        alert('找不到當前編輯的單字庫，請重新點擊編輯。');
        return;
    }

    // 內建／混成單字庫唯讀：只關閉視窗，不改動單字內容
    if (!reviewTask && isReadonlyVocabBank(doubleFind(currentWorkingBankId))) {
        closeModal('vocab-detail-modal');
        return;
    }

    const newWords = collectVocabRows('vocab-rows-container');

    if (reviewTask) {
        // 待複習任務：只改該任務自己的 unlearnedWords，不動單字庫母體
        reviewTask.unlearnedWords = newWords;
    } else {
        const bank = doubleFind(currentWorkingBankId);
        if (!bank) {
            alert('找不到單字庫，無法儲存。');
            return;
        }
        const prevWords = bank.words || [];
        bank.words = newWords;
        saveVocabBanks();
        syncReviewTasksWithBank(bank.id, prevWords, newWords); // 單字異動時同步舊的待複習任務
    }

    saveAndRefresh();
    closeModal('vocab-detail-modal');

    // 若底下的單元列表或自訂路徑還開著，刷新畫面
    if (typeof builtinBrowserState !== 'undefined' && builtinBrowserState && builtinBrowserState.customGroupId) {
        if (typeof refreshBuiltinPathView === 'function') refreshBuiltinPathView();
    } else {
        const unitsModal = document.getElementById('vocab-units-modal');
        if (unitsModal && unitsModal.classList.contains('active') && currentSelectedGroupId) {
            openVocabUnitsModal(currentSelectedGroupId);
        }
    }
}

// 單字詳細視窗右上角：切換該單字庫的字體
function changeVocabGroupFont() {
    const font = document.getElementById('vocab-font-select').value;
    setRowsWordFont('vocab-rows-container', font);   // 單字欄的字體馬上跟著換
    const bank = currentWorkingBankId ? doubleFind(currentWorkingBankId) : null;
    if (!bank) return;

    bank.vocabFont = font;
    saveVocabBanks();
}

// 載入時套用上次選擇的版面
applyVocabLayout();


// ==========================================
// 批次貼上單字
// 每行一個單字；欄位用 Tab 或 | 分隔：單字 | 意思 | 讀音 | 補充；多個意思用 ； 或 ; 分隔
// ==========================================
let vocabPasteContainerId = null;

function parseVocabPaste(text) {
    const result = [];
    String(text ?? '').split(/\r?\n/).forEach(line => {
        if (!line.trim()) return;
        const parts = line.split(/\t|\||｜/).map(p => p.trim());
        const word = parts[0] || '';
        const meanings = (parts[1] || '').split(/[;；]/).map(m => m.trim()).filter(m => m !== '');
        const reading = parts[2] || '';
        const note = parts.slice(3).join(' ').trim();
        if (word || meanings.length || reading || note) result.push({ word, meanings, reading, note });
    });
    return result;
}

function openVocabPaste(containerId) {
    vocabPasteContainerId = containerId;
    document.getElementById('vocab-paste-text').value = '';
    updateVocabPastePreview();
    openModal('vocab-paste-modal');
}

function updateVocabPastePreview() {
    const n = parseVocabPaste(document.getElementById('vocab-paste-text').value).length;
    document.getElementById('vocab-paste-preview').textContent = n > 0 ? `將加入 ${n} 個單字` : '貼上內容後，這裡會顯示將加入的單字數';
}

function confirmVocabPaste() {
    const list = parseVocabPaste(document.getElementById('vocab-paste-text').value);
    if (list.length === 0) return alert('沒有可以加入的單字');
    const container = document.getElementById(vocabPasteContainerId);
    if (!container) return;

    // 先把完全空白的列拿掉（例如剛開啟時預設的那一行空白）
    container.querySelectorAll('.vocab-row').forEach(row => {
        const empty = Array.from(row.querySelectorAll('.vocab-field')).every(f => !f.value.trim());
        if (empty) row.remove();
    });

    let firstRow = null;
    list.forEach(w => {
        const row = addVocabRow(w.word, w.meanings, w.reading, vocabPasteContainerId, w.note);
        if (!firstRow) firstRow = row;
    });

    closeModal('vocab-paste-modal');
    if (firstRow) firstRow.scrollIntoView({ block: 'nearest' });
    refreshVocabTextareas();
}

// ==========================================
// 錯題本
// 單字答錯（選擇題 / 拼寫 / 單字卡「不熟」）就累計；之後連續答對 3 次自動移出。
// 只記單字編號與次數，單字內容永遠讀單字庫目前的版本。
// ==========================================
const DB_WRONGBOOK = `wrongBook_${DB_VERSION}`;
const WRONGBOOK_CLEAR_STREAK = 3;

function getWrongBook() {
    try {
        const o = JSON.parse(storeGetItem(DB_WRONGBOOK) || '{}');
        return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
    } catch (e) {
        return {};
    }
}

function saveWrongBook(book) {
    storeSetItem(DB_WRONGBOOK, JSON.stringify(book));
}

function recordWordResult(entry, isCorrect, grade, skipFsrs) {
    if (!entry || !entry.id) return;
    bumpWordStats(entry, isCorrect);   // 統計頁用：每次作答都累計
    if (!skipFsrs && typeof fsrsNote === 'function') fsrsNote(entry, grade || (isCorrect ? 3 : 1));   // FSRS：練習結束時一次寫入
    const book = getWrongBook();
    let e = book[entry.id];
    if (!isCorrect) {
        e = e || { count: 0, streak: 0, last: 0 };
        e.count++;
        e.streak = 0;
        e.last = Date.now();
        book[entry.id] = e;
    } else {
        if (!e) return;   // 沒答錯過的單字不用記
        e.streak = (e.streak || 0) + 1;
        if (e.streak >= WRONGBOOK_CLEAR_STREAK) delete book[entry.id];
    }
    saveWrongBook(book);
    updateWrongBookButton();
}

// 依單字編號到單字庫找出單字、所在單元與主題
function findWordInBanks(wordId) {
    for (const group of vocabBanks) {
        for (const unit of (group.units || [])) {
            const w = (unit.words || []).find(x => x.id === wordId);
            if (w) return { word: normalizeWordEntry(w), unit, group };
        }
    }
    return null;
}

// 錯題本目前的內容（已刪除的單字順便清掉），錯得多、最近錯的排前面
function getWrongBookItems() {
    const book = getWrongBook();
    const items = [];
    let pruned = false;
    Object.keys(book).forEach(id => {
        const found = findWordInBanks(id);
        if (!found) { delete book[id]; pruned = true; return; }
        items.push({ id, stat: book[id], ...found });
    });
    if (pruned) saveWrongBook(book);
    items.sort((a, b) => (b.stat.count - a.stat.count) || (b.stat.last - a.stat.last));
    return items;
}

function updateWrongBookButton() {
    const btn = document.getElementById('wrongbook-btn');
    if (!btn) return;
    const n = Object.keys(getWrongBook()).length;
    btn.textContent = n > 0 ? `錯題本（${n}）` : '錯題本';
}

function openWrongBookModal() {
    renderWrongBookList();
    openModal('wrongbook-modal');
}

function renderWrongBookList() {
    const items = getWrongBookItems();
    const listEl = document.getElementById('wrongbook-list');
    const startBtn = document.getElementById('wrongbook-start-btn');
    const clearBtn = document.getElementById('wrongbook-clear-btn');
    updateWrongBookButton();

    startBtn.disabled = clearBtn.disabled = (items.length === 0);
    startBtn.textContent = items.length > 0 ? `開始複習（${items.length} 個）` : '開始複習';

    if (items.length === 0) {
        listEl.innerHTML = '<p style="text-align:center; opacity:0.5; padding: 20px 0;">錯題本是空的。答錯的單字會自動記在這裡。</p>';
        return;
    }

    listEl.innerHTML = items.map(it => {
        const meaning = it.word.meanings.join('；');
        return `
        <div class="vocab-item-row" style="flex-direction: column; align-items: stretch; gap: 6px;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px;">
                <div style="min-width: 0; overflow-wrap: anywhere;">
                    <strong>${escapeHtml(it.word.word)}</strong>
                    <span style="opacity: 0.8; margin-left: 6px;">${escapeHtml(meaning)}</span>
                </div>
                ${iconBtn('x', '從錯題本移除', `removeFromWrongBook('${escapeHtml(it.id)}')`, { cls: 'delete-btn', style: 'flex-shrink: 0;' })}
            </div>
            <div style="font-size: 0.78rem; opacity: 0.7;">答錯 ${it.stat.count} 次 ・ 連續答對 ${it.stat.streak || 0}/${WRONGBOOK_CLEAR_STREAK} ・ ${escapeHtml(it.group.groupName || '')} › ${escapeHtml(it.unit.name || '')}</div>
        </div>`;
    }).join('');
}

function removeFromWrongBook(wordId) {
    const book = getWrongBook();
    delete book[wordId];
    saveWrongBook(book);
    renderWrongBookList();
}

async function clearWrongBook() {
    if (!(await swipeConfirm('要清空整個錯題本嗎？（單字庫裡的單字不會被刪除）', { title: '清空錯題本', label: '往右滑動清空', danger: true }))) return;
    saveWrongBook({});
    renderWrongBookList();
}

// 用錯題本的單字開始測驗：依「錯題最多的主題」的學習模式出題，選擇題的干擾選項取自這些單字所屬的主題
async function startWrongBookReview() {
    const items = getWrongBookItems();
    if (items.length === 0) return alert('錯題本是空的');

    const groupCount = new Map();
    const fontCount = new Map();
    items.forEach(it => {
        groupCount.set(it.group, (groupCount.get(it.group) || 0) + 1);
        const f = it.unit.vocabFont || 'default';
        fontCount.set(f, (fontCount.get(f) || 0) + 1);
    });
    const topGroup = [...groupCount.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const topFont = [...fontCount.entries()].sort((a, b) => b[1] - a[1])[0][0];

    await Promise.all([...groupCount.keys()].filter(isBuiltinGroup).map(g => ensureBuiltinGroupLoaded(g.groupId)));

    const pool = [];
    const seen = new Set();
    groupCount.forEach((_, group) => {
        (group.units || []).forEach(unit => {
            normalizeWords(unit.words || []).forEach(w => {
                if (!seen.has(w.id)) { seen.add(w.id); pool.push(w); }
            });
        });
    });

    closeModal('wrongbook-modal');
    // 確保測驗視窗疊在其他視窗之上
    ['vocab-flashcard-modal', 'vocab-quiz-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) document.body.appendChild(el);
    });

    launchVocabSession({
        id: null,
        isPractice: true,
        type: 'practice',
        vocabBankId: (topGroup.units && topGroup.units[0]) ? topGroup.units[0].id : null,   // 用來取得學習模式設定
        vocabFont: topFont,
        customWords: items.map(it => it.word),
        poolWords: pool
    });
}

// ==========================================
// 單字搜尋（只搜單字與意思，並自動包含內建單字；內建只讀 brief JSON）
// ==========================================
function searchNorm(s) {
    return String(s ?? '').normalize('NFKC').toLowerCase();
}

async function onVocabSearch() {
    const input = document.getElementById('vocab-search-input');
    const listEl = document.getElementById('vocab-group-list');
    const resEl = document.getElementById('vocab-search-results');
    if (!input || !listEl || !resEl) return;

    const q = searchNorm(input.value).trim();
    if (!q) {
        resEl.classList.add('hidden');
        resEl.innerHTML = '';
        listEl.classList.remove('hidden');
        return;
    }
    listEl.classList.add('hidden');
    resEl.classList.remove('hidden');
    resEl.innerHTML = '<p style="text-align:center; opacity:0.5; padding: 20px 0;">搜尋中…</p>';

    await loadAllBuiltinBriefLevels();
    if (searchNorm(input.value).trim() !== q) return;   // 等待期間使用者又改了關鍵字

    const LIMIT = 60;
    const hits = [];
    let total = 0;

    // 自訂單字庫（不重複掃內建與混成，內建由 brief JSON 提供）
    vocabBanks.forEach(group => {
        const gid = String(group.groupId || '');
        if (isBuiltinGroup(group) || /^builtin_lv\d+$/.test(gid) || /^builtin_mixed_/.test(gid)) return;
        (group.units || []).forEach(unit => {
            (unit.words || []).forEach(raw => {
                const w = normalizeWordEntry(raw);
                const hay = searchNorm([w.word, ...w.meanings].join('\n'));
                if (!hay.includes(q)) return;
                total++;
                if (hits.length < LIMIT) hits.push({ kind: 'vocab', w: w, unit: unit, group: group });
            });
        });
    });

    // 內建單字庫：使用只有單字與意思的 brief JSON
    BUILTIN_VOCAB_LEVELS.forEach(meta => {
        const brief = builtinBriefCache.get(meta.level) || [];
        brief.forEach((rec, index) => {
            if (!rec) return;
            const hay = searchNorm(rec.word + '\n' + rec.meaning);
            if (!hay.includes(q)) return;
            total++;
            if (hits.length < LIMIT) {
                hits.push({
                    kind: 'builtin', meta: meta, level: meta.level, index: index,
                    word: rec.word, meaning: rec.meaning,
                    unitNo: Math.floor(index / BUILTIN_VOCAB_UNIT_SIZE) + 1
                });
            }
        });
    });

    if (total === 0) {
        resEl.innerHTML = '<p style="text-align:center; opacity:0.5; padding: 20px 0;">找不到符合的單字</p>';
        return;
    }

    resEl.innerHTML = hits.map(h => {
        if (h.kind === 'builtin') {
            return `
        <div class="vocab-item-row vocab-hit" style="flex-direction: column; align-items: stretch; gap: 4px; cursor: pointer;"
             data-kind="builtin" data-level="${h.level}" data-index="${h.index}" onclick="openVocabSearchHit(this)">
            <div style="overflow-wrap: anywhere;">
                <strong>${escapeHtml(h.word)}</strong>
                <span style="opacity: 0.8; margin-left: 6px;">${escapeHtml(h.meaning)}</span>
            </div>
            <div style="font-size: 0.78rem; opacity: 0.65;">${escapeHtml(h.meta.name)} › 第 ${h.unitNo} 單元</div>
        </div>`;
        }
        return `
        <div class="vocab-item-row vocab-hit" style="flex-direction: column; align-items: stretch; gap: 4px; cursor: pointer;"
             data-kind="vocab" data-unit-id="${escapeHtml(h.unit.id)}" data-word-id="${escapeHtml(h.w.id)}" onclick="openVocabSearchHit(this)">
            <div style="overflow-wrap: anywhere;">
                <strong>${escapeHtml(h.w.word)}</strong>
                <span style="opacity: 0.8; margin-left: 6px;">${escapeHtml(h.w.meanings.join('；'))}</span>
            </div>
            <div style="font-size: 0.78rem; opacity: 0.65;">${escapeHtml(h.group.groupName || '')} › ${escapeHtml(h.unit.name || '')}</div>
        </div>`;
    }).join('') +
        (total > LIMIT ? `<p style="text-align:center; opacity:0.6; font-size:0.85rem;">共 ${total} 筆，只顯示前 ${LIMIT} 筆，請輸入更多字縮小範圍</p>` : '');
}

// 點搜尋結果：自訂單字庫開啟該單元並捲到單字；內建單字才讀取原本的單字庫 JSON 顯示細節
async function openVocabSearchHit(el) {
    if (el.dataset.kind === 'builtin') {
        const level = parseInt(el.dataset.level, 10);
        const index = parseInt(el.dataset.index, 10);
        const showLoader = typeof showHourglassLoading === 'function' && typeof hideHourglassLoading === 'function';
        if (showLoader) showHourglassLoading('正在讀取單字詳細...', '正在讀取原本的單字庫資料，請稍候');
        try {
            const records = await fetchBuiltinRecordsCached(level);
            const record = records[index];
            if (!record) throw new Error('找不到這個單字');
            const word = builtinVocabWord(record, 'blv' + level + '_' + index);
            if (showLoader) hideHourglassLoading();
            showVocabWordDetail(word);
        } catch (e) {
            if (showLoader) hideHourglassLoading();
            alert('讀取單字詳細失敗：' + (e && e.message ? e.message : e));
        }
        return;
    }
    const unitId = el.dataset.unitId;
    const wordId = el.dataset.wordId;
    await openVocabBankDetail(unitId);
    const row = Array.from(document.querySelectorAll('#vocab-rows-container .vocab-row'))
        .find(r => r.dataset.wordId === wordId);
    if (row) {
        row.scrollIntoView({ block: 'center' });
        row.classList.add('vocab-row-flash');
        setTimeout(() => row.classList.remove('vocab-row-flash'), 1800);
    }
}
