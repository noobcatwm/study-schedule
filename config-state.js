// APP_VERSION 定義在 version.js（要先載入）

const modalContent = document.querySelector('#tools-modal .modal-content');
if (modalContent) {
  modalContent.insertAdjacentHTML('beforeend', `
    <div style="text-align: center; margin-top: 20px; font-size: 0.8rem; opacity: 0.5;">
      ${APP_VERSION}
    </div>
  `);
}

const DB_VERSION = 'V5';
const DB_TASKS = `calendarTasks_${DB_VERSION}`;
const DB_VOCAB_BANKS = `vocabBanks_${DB_VERSION}`;
const DB_CAPS = `calendarCaps_${DB_VERSION}`;
const DB_COLORS = `recentColors_${DB_VERSION}`;
const DB_THEME = `calendarTheme_${DB_VERSION}`;
const DB_PRESETS = `quickPresets_${DB_VERSION}`; // 新增計畫的「快捷選擇」清單
const DB_VOCAB_LAYOUT = `vocabLayout_${DB_VERSION}`; // 單字輸入/編輯視窗的版面偏好：row(直排) | stack(橫排)
const DB_PALETTE = `uiPalette_${DB_VERSION}`; // 配色：morandi(高對比) | soft(柔和)
const DB_ANIM = `uiAnimations_${DB_VERSION}`;   // 動畫：on | off
const DB_LAZY = `lazySeries_${DB_VERSION}`;     // 懶惰填充中的週期計畫（還沒排進日曆的部分）
const DB_DAY_START = `dayStart_${DB_VERSION}`;  // 換日時間（從 00:00 起算的分鐘數，0 = 午夜換日）
const PALETTES = ['morandi', 'soft'];   // 高對比 | 柔和
// 舊版的 paper / dusk / book（墨綠紙、靜謐藍紫、書頁）已併入「柔和」
function normalizePalette(p) {
    if (PALETTES.includes(p)) return p;
    return (p === 'paper' || p === 'dusk' || p === 'book') ? 'soft' : 'morandi';
}

// 換日時間：例如設成 04:00，凌晨四點前「今天」仍算前一天
function getDayOffsetMin() {
  const n = parseInt(localStorage.getItem(DB_DAY_START), 10);
  return Number.isFinite(n) ? Math.min(720, Math.max(0, n)) : 0;
}
// 「App 的現在」：凌晨還沒到換日時間時，仍算前一天
function appNow() { return new Date(Date.now() - getDayOffsetMin() * 60000); }
function todayString() { return formatDate(appNow()); }

// 負荷可以是小數或 0：比較時留一點誤差，顯示時去掉浮點數的尾巴（0.1 + 0.2 不會顯示成 0.30000000000000004）
const LOAD_EPS = 1e-9;
function fmtLoad(n) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    return String(v);
}

// 舊版 Key (用於向下相容相依性檢查)
const OLD_DB_TASKS_V4 = 'calendarTasksV4';

// 全域資料狀態
let tasks = [];
let vocabBanks = [];
let capacities = [];
let recentColors = [];

// 懶惰填充：只在當天才把計畫排進日曆，還沒排入的部分存在這裡。
// 每個項目 = 一個週期計畫系列：
//   { groupId, groupName, color, weight, enableVocab, interval, startDate,
//     units: [{ title, vocabBankId }], next: 下一個還沒開始的單元索引,
//     counter: 間隔計數器, delayed: 到期但負荷不夠而被留著, lastDay: 上次處理的日期,
//     pending: [{ unitIdx, stage, earliest }]  // 已開始的單元，下一個階段最早可排的日期
//   }
let lazySeries = [];
try { lazySeries = JSON.parse(localStorage.getItem(DB_LAZY) || '[]'); } catch (e) { lazySeries = []; }
if (!Array.isArray(lazySeries)) lazySeries = [];

// 單字資料的標準格式：{ id: 編號, word: 單字, meanings: [意思, ...], reading: 讀音（單行）, note: 補充（可多行） }
// 相容舊格式：
//   - 純字串
//   - 單一 meaning 字串的物件
//   - 沒有 note 欄位的舊資料：「讀音/補充」原本合在同一欄，遷移時整段都放進補充，讀音留空
// 每個單字有固定編號（id）：單字庫與「待複習單字」靠它對應同一個單字，單字庫修改後才能同步
function newWordId() {
  return 'w_' + (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2)));
}

function normalizeWordEntry(item) {
  if (typeof item === 'string') {
    return { id: newWordId(), word: item, meanings: [], reading: '', note: '' };
  }
  item = item || {};

  let meanings = [];
  if (Array.isArray(item.meanings)) {
    meanings = item.meanings;
  } else if (item.meaning) {
    meanings = [item.meaning];
  }
  meanings = meanings.map(m => String(m ?? '').trim()).filter(m => m !== '');

  let reading = '';
  let note;
  if (typeof item.note === 'string') {
    reading = String(item.reading ?? '');
    note = item.note;
  } else {
    // 舊版資料（沒有 note 欄位）：「讀音/補充」整段移到補充，不自動填到讀音。
    // 字面上的 \n 也視為換行。
    note = String(item.reading ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\\n/g, '\n')
      .split('\n')
      .map(l => l.trim())
      .join('\n')
      .trim();
  }

  return {
    id: item.id || newWordId(),
    word: item.word || '',
    meanings: meanings,
    reading: reading,
    note: note
  };
}

function normalizeWords(wordsArray) {
  if (!Array.isArray(wordsArray)) return [];
  return wordsArray.map(item => normalizeWordEntry(item));
}

// HTML 轉義（防止標題/單字含 < > & 或引號時破壞畫面）
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// vocabBanks V5
// {
// groupMap[gId] = {
//     groupId:,
//     groupName:,
//     units: [ [
//         groupId:,
//         groupName:,
//         id:,
//         name:,
//         words:,
//         vocabFont:
//         ],
//         [...]
//       ]
// };

// ==========================================
// 2. 資料載入與自動遷移 (正規化完美版)
// ==========================================
function loadAndMigrateData() {
    const savedTasksV5 = localStorage.getItem(DB_TASKS);
    const savedVocabBanksV5 = localStorage.getItem(DB_VOCAB_BANKS);

    // 情況 A：已經存在 V5 最新格式
    if (savedTasksV5 && savedVocabBanksV5) {
        tasks = JSON.parse(savedTasksV5);
        vocabBanks = JSON.parse(savedVocabBanksV5); // 這裡的 vocabBanks 現在會是雙層 Group 陣列！
        console.log('[State] 成功載入 V5 雙層巢狀資料結構');
        return;
    }

    // 情況 B：找不到 V5，但發現舊版 V4 資料 ➔ 進行「雙層結構」升級遷移
    const oldDataJson = localStorage.getItem(OLD_DB_TASKS_V4);
    if (oldDataJson) {
        console.log('[State] 偵測到 V4 舊版，啟動雙層巢狀結構自動遷移...');
        const parsedData = JSON.parse(oldDataJson);
        const oldTasks = Array.isArray(parsedData.tasks) ? parsedData.tasks : [];
        
        tasks = [];
        
        // 核心改變：用一個暫時的物件來把單字庫依 groupId 分群
        const groupMap = {}; 
        let unitTotalCount = 0;

        oldTasks.forEach((oldTask, index) => {
            // 1. 處理單字庫 (轉為雙層結構的 Unit)
            if (oldTask.enableVocab === true && oldTask.stage === 1) {
                const assignedBankId = `vb_${Date.now()}_${index}`;
                
                // 決定群組 ID 與 名稱（如果舊資料沒有 groupId，用名字切或給預設值）
                const gId = oldTask.groupId || `G_${Date.now()}`;
                const gName = oldTask.groupName || (oldTask.title ? oldTask.title.replace(/[\d\s-_]+$/, '').trim() : "未分類");

                // 如果這個群組還沒建立過，先開一個抽屜
                if (!groupMap[gId]) {
                    groupMap[gId] = {
                        groupId: gId,
                        groupName: gName,
                        units: []
                    };
                }

                // 把這個單元塞進該群組的 units 陣列裡
                groupMap[gId].units.push({
                    groupId: gId,
                    groupName: gName,
                    id: assignedBankId,
                    name: oldTask.title ? oldTask.title : `單元 ${index + 1}`,
                    words: normalizeWords(oldTask.words),
                    vocabFont: oldTask.vocabFont || 'default'
                });

                unitTotalCount++;
                
                // 讓 task 本體記錄對應的 vocabBankId
                const cleanTask = { ...oldTask };
                delete cleanTask.words;
                if (cleanTask.type != "vocab_review") delete cleanTask.unlearnedWords;
                if (cleanTask.unlearnedWords && Array.isArray(cleanTask.unlearnedWords)) {
                    cleanTask.unlearnedWords = normalizeWords(cleanTask.unlearnedWords);
                }
                cleanTask.vocabBankId = assignedBankId;
                tasks.push(cleanTask);
            } else {
                // 普通任務直接保留
                const cleanTask = { ...oldTask };
                tasks.push(cleanTask);
            }
        });

        // 把 groupMap 轉回陣列指定給 vocabBanks (此時 vocabBanks 就是 Group 陣列)
        vocabBanks = Object.values(groupMap);

        // 儲存其他全域設定
        if (parsedData.capacities) localStorage.setItem(DB_CAPS, JSON.stringify(parsedData.capacities));
        if (parsedData.recentColors) localStorage.setItem(DB_COLORS, JSON.stringify(parsedData.recentColors));
        if (parsedData.theme) localStorage.setItem(DB_THEME, JSON.stringify(parsedData.theme));

        // 寫入 V5
        saveAllData();
        console.log(`[State] V4 ➔ V5 雙層巢狀結構遷移與正規化完成！`);
        console.log(`任務總數: ${tasks.length}`);
        console.log(`總群組數: ${vocabBanks.length} 個大主題`);
        console.log(`獨立單元總數: ${unitTotalCount} 個單字庫單元`);
        return;
    }

    // 情況 C：全新使用者
    tasks = [];
    vocabBanks = []; // 全新環境下，這裡也會是空的 Group 陣列
    console.log('[State] 初始化全新乾淨環境 (V5 雙層結構)');
}

function saveLazySeries() {
  localStorage.setItem(DB_LAZY, JSON.stringify(lazySeries));
}

function saveAllData() {
  localStorage.setItem(DB_TASKS, JSON.stringify(tasks));
  localStorage.setItem(DB_VOCAB_BANKS, JSON.stringify(vocabBanks));
}

// 啟動時執行
loadAndMigrateData();

// 把已儲存的單字（單字庫與待複習任務）統一升級為 meanings 陣列格式
function migrateWordShapes() {
  let changed = false;
  const upgrade = (arr) => arr.map(w => {
    const n = normalizeWordEntry(w);
    if (JSON.stringify(n) !== JSON.stringify(w)) changed = true;
    return n;
  });

  vocabBanks.forEach(group => {
    (group.units || []).forEach(unit => {
      if (Array.isArray(unit.words)) unit.words = upgrade(unit.words);
    });
  });
  // 舊版「待複習單字」是沒有編號的複製品：用單字文字對回單字庫裡的同一個單字，並套用單字庫目前的內容
  tasks.forEach(t => {
    if (!Array.isArray(t.unlearnedWords)) return;
    let bank = null;
    if (t.vocabBankId) {
      vocabBanks.forEach(g => { (g.units || []).forEach(u => { if (u.id === t.vocabBankId) bank = u; }); });
    }
    t.unlearnedWords = t.unlearnedWords.map(w => {
      if (w && typeof w === 'object' && w.id) return w;
      const entry = normalizeWordEntry(w);
      const match = bank && (bank.words || []).find(b => b.word === entry.word);
      if (match) Object.assign(entry, normalizeWordEntry(match));
      changed = true;
      return entry;
    });
    t.unlearnedWords = upgrade(t.unlearnedWords);
  });

  if (changed) saveAllData();
  return changed;
}
migrateWordShapes();

// 單字庫的單字改過之後，讓綁定這個單字庫的「待複習單字」任務同步：
//   - 單字庫裡仍存在的單字：換成最新內容（改了意思、讀音、補充都會跟著變）
//   - 已從單字庫刪除的單字：從待複習移除，題數跟著減少；全部刪光的待複習任務會一併移除
//   - 待複習清單自己新增、單字庫沒有的單字：保留
// 呼叫後由呼叫端負責存檔（saveAndRefresh）
function syncReviewTasksWithBank(bankId, prevWords, newWords) {
  const prevIds = new Set((prevWords || []).map(w => w.id).filter(Boolean));
  const byId = new Map((newWords || []).map(w => [w.id, w]));
  tasks = tasks.filter(t => {
    if (t.type !== 'vocab_review' || t.vocabBankId !== bankId || !Array.isArray(t.unlearnedWords)) return true;
    const before = t.unlearnedWords.length;
    t.unlearnedWords = t.unlearnedWords.reduce((acc, w) => {
      const current = byId.get(w.id);
      if (current) acc.push(normalizeWordEntry(current));
      else if (!prevIds.has(w.id)) acc.push(w);
      return acc;
    }, []);
    return !(before > 0 && t.unlearnedWords.length === 0);
  });
}

// 獨立儲存單字庫 (當在管理介面單獨修改單字內容時呼叫)
function saveVocabBanks() {
  localStorage.setItem(DB_VOCAB_BANKS, JSON.stringify(vocabBanks));
}

// ==========================================
// 圖示按鈕：用線條圖示取代擠在一起的文字按鈕（說明頁有圖示對照表）
// ==========================================
const ICON_PATHS = {
    check:      '<path d="M20 6 9 17l-5-5"/>',
    checkCircle:'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    pencil:     '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
    squarePen:  '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z"/>',
    trash:      '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    eye:        '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    play:       '<polygon points="6 3 20 12 6 21 6 3"/>',
    calendarPlus:'<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M12 13v5"/><path d="M9.5 15.5h5"/>',
    calendarCheck:'<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>',
    list:       '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
    hourglass:  '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4A2 2 0 0 0 7 17.8V22"/><path d="M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4A2 2 0 0 0 17 6.2V2"/>',
    x:          '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    plus:       '<path d="M5 12h14"/><path d="M12 5v14"/>',
    squareCheck:'<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m9 12 2 2 4-4"/>',
    arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    chevronsRight:'<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>',
    settings:   '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    undo:       '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
    highlighter:'<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    eraser:     '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
    crop:       '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
    chevronLeft:'<path d="m15 18-6-6 6-6"/>',
    chevronRight:'<path d="m9 18 6-6-6-6"/>',
    camera:     '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    image:      '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    sliders:    '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    chevronUp:  '<path d="m18 15-6-6-6 6"/>',
    chevronDown:'<path d="m6 9 6 6 6-6"/>',
    expand:     '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>'
};

function iconSvg(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

// 圖示按鈕：label 是無障礙名稱與滑鼠停留時的提示。opts: { cls: 額外 class, style: 額外 style }
function iconBtn(name, label, onclick, opts = {}) {
    const cls = ['action-btn', 'ic', opts.cls || ''].filter(Boolean).join(' ');
    const style = opts.style ? ` style="${opts.style}"` : '';
    return `<button type="button" class="${cls}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${style} onclick="${onclick}">${iconSvg(name)}</button>`;
}

// 說明頁等靜態文字裡的 <span class="ico" data-icon="check"></span> 換成圖示
function renderStaticIcons() {
    document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = iconSvg(el.dataset.icon); });
}

// 排序用的上下小按鈕（一組兩顆，疊在一起）。disabled 時變淡（已經在最上面／最下面）
function movePairHtml(upOnclick, downOnclick, upDisabled, downDisabled) {
    return `<div class="mv-pair">`
        + `<button type="button" title="上移" aria-label="上移"${upDisabled ? ' disabled' : ''} onclick="${upOnclick}">${iconSvg('chevronUp')}</button>`
        + `<button type="button" title="下移" aria-label="下移"${downDisabled ? ' disabled' : ''} onclick="${downOnclick}">${iconSvg('chevronDown')}</button>`
        + `</div>`;
}
