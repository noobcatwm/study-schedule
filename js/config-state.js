// APP_VERSION 定義在 js/version.js（要先載入）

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
const DB_TEST_DAY = `testDayOffset_${DB_VERSION}`;  // 測試用「明天」按鈕：把今天往後推幾天（0 = 今天）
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
// 測試用「明天」按鈕：路徑畫面可以快轉到隔天，檢查單元解鎖與 FSRS 到期
function getTestDayOffsetDays() {
  const n = parseInt(localStorage.getItem(DB_TEST_DAY), 10);
  return (Number.isFinite(n) && n > 0) ? Math.min(n, 3650) : 0;
}
function setTestDayOffsetDays(n) {
  const v = Math.max(0, parseInt(n, 10) || 0);
  if (v > 0) localStorage.setItem(DB_TEST_DAY, String(v));
  else localStorage.removeItem(DB_TEST_DAY);
}
// 「App 的現在」：凌晨還沒到換日時間時，仍算前一天；測試用偏移會把整天往後推
function appNow() { return new Date(Date.now() - getDayOffsetMin() * 60000 + getTestDayOffsetDays() * 86400000); }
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
try { lazySeries = JSON.parse(storeGetItem(DB_LAZY) || '[]'); } catch (e) { lazySeries = []; }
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
// 單字庫壓縮儲存：內建單字庫全部載入後超過 localStorage 配額（約 5MB），
// 改存成 'LZ1:' + LZSS 壓縮後的 Latin-1 字串；舊的純 JSON 格式仍可讀取。
const VOCAB_STORE_PREFIX = 'LZ1:';
const VOCAB_STORE_COMPRESS_MIN = 2048;
let cachedVocabStoreJson = null;
let cachedVocabStoreValue = null;

function bytesToBinaryString(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x4000) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x4000));
    }
    return out;
}

function binaryStringToBytes(str) {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 255;
    return bytes;
}

function lzCompressBytes(bytes) {
    const n = bytes.length;
    const out = new Uint8Array(4 + n + Math.ceil(n / 8) + 64);
    out[0] = n & 255;
    out[1] = (n >> 8) & 255;
    out[2] = (n >> 16) & 255;
    out[3] = (n >>> 24) & 255;
    let op = 4;
    let ctrlPos = -1, ctrl = 0, tokenInGroup = 0;
    const head = new Int32Array(65536).fill(-1);
    const prev = new Int32Array(n);
    let i = 0;
    const hashAt = (p) => ((bytes[p] << 10) ^ (bytes[p + 1] << 5) ^ bytes[p + 2]) & 0xffff;
    const startToken = () => {
        if (tokenInGroup === 0) { ctrlPos = op; out[op++] = 0; ctrl = 0; }
        tokenInGroup = (tokenInGroup + 1) & 7;
    };
    const setMatchBit = (isMatch) => {
        if (isMatch) ctrl |= (1 << ((tokenInGroup + 7) & 7));
        out[ctrlPos] = ctrl;
    };
    while (i < n) {
        let bestLen = 0, bestDist = 0;
        if (i + 3 < n) {
            const h = hashAt(i);
            let cand = head[h];
            let chain = 0;
            const limit = Math.max(0, i - 65535);
            while (cand >= limit && cand >= 0 && chain < 48) {
                let len = 0;
                const maxLen = Math.min(258, n - i);
                while (len < maxLen && bytes[cand + len] === bytes[i + len]) len++;
                if (len > bestLen && len >= 4) { bestLen = len; bestDist = i - cand; }
                cand = prev[cand];
                chain++;
            }
        }
        startToken();
        if (bestLen >= 4) {
            setMatchBit(true);
            out[op++] = bestDist & 255;
            out[op++] = (bestDist >> 8) & 255;
            out[op++] = (bestLen - 3) & 255;
            const end = i + bestLen;
            for (let p = i; p < end && p + 3 < n; p++) {
                const hh = hashAt(p);
                prev[p] = head[hh];
                head[hh] = p;
            }
            i = end;
        } else {
            setMatchBit(false);
            out[op++] = bytes[i];
            if (i + 3 < n) {
                const hh = hashAt(i);
                prev[i] = head[hh];
                head[hh] = i;
            }
            i++;
        }
    }
    return out.subarray(0, op);
}

function lzDecompressBytes(bytes) {
    const n = (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
    const out = new Uint8Array(n);
    let op = 0, i = 4;
    while (i < bytes.length && op < n) {
        const ctrl = bytes[i++];
        for (let b = 0; b < 8 && i < bytes.length && op < n; b++) {
            if (ctrl & (1 << b)) {
                const dist = bytes[i] | (bytes[i + 1] << 8);
                const len = bytes[i + 2] + 3;
                i += 3;
                if (!dist || dist > op || op + len > n) throw new Error('單字庫壓縮資料損壞');
                for (let k = 0; k < len; k++) { out[op] = out[op - dist]; op++; }
            } else {
                out[op++] = bytes[i++];
            }
        }
    }
    if (op !== n) throw new Error('單字庫壓縮資料長度不符');
    return out;
}

function compressVocabBanksJson(json) {
    if (typeof TextEncoder !== 'function' || typeof TextDecoder !== 'function') return json;
    const bytes = new TextEncoder().encode(json);
    return VOCAB_STORE_PREFIX + bytesToBinaryString(lzCompressBytes(bytes));
}

function decompressVocabBanksJson(stored) {
    if (!stored.startsWith(VOCAB_STORE_PREFIX)) return stored;
    if (typeof TextDecoder !== 'function') throw new Error('此瀏覽器不支援解壓縮單字庫資料');
    const bytes = binaryStringToBytes(stored.slice(VOCAB_STORE_PREFIX.length));
    return new TextDecoder().decode(lzDecompressBytes(bytes));
}

function parseStoredVocabBanks(stored) {
    return JSON.parse(decompressVocabBanksJson(stored));
}

// ==========================================
// 通用壓縮儲存（所有大型 JSON 資料都共用同一套 LZ 無損壓縮）
//   舊的純文字 JSON 仍可直接讀取；解壓失敗時退回原字串，不影響資料。
// ==========================================
function compressStoreText(text) {
    const str = String(text ?? '');
    const lzPrefix = 'LZ1:';
    if (str.startsWith(lzPrefix)) return str;   // 已經是壓縮格式（例如單字庫）
    if (str.length < 1200) return str;
    if (typeof TextEncoder !== 'function' || typeof TextDecoder !== 'function') return str;
    try {
        const bytes = new TextEncoder().encode(str);
        const packed = lzPrefix + bytesToBinaryString(lzCompressBytes(bytes));
        return packed.length < str.length ? packed : str;
    } catch (e) {
        return str;
    }
}

function decompressStoreText(stored) {
    const lzPrefix = 'LZ1:';
    if (typeof stored !== 'string' || !stored.startsWith(lzPrefix)) return stored;
    if (typeof TextDecoder !== 'function') return stored;
    try {
        return new TextDecoder().decode(lzDecompressBytes(binaryStringToBytes(stored.slice(lzPrefix.length))));
    } catch (e) {
        return stored;
    }
}

function storeGetItem(key) {
    let raw = null;
    try { raw = localStorage.getItem(key); } catch (e) { return null; }
    if (raw === null) return null;
    return decompressStoreText(raw);
}

function storeSetItem(key, value) {
    const text = String(value ?? '');
    const packed = compressStoreText(text);
    try {
        localStorage.setItem(key, packed);
        return packed.length;
    } catch (e) {
        // 配額不足時再確認一次能不能壓得更小
        if (packed === text) {
            try {
                const z = compressStoreText(text);
                if (z !== text) { localStorage.setItem(key, z); return z.length; }
            } catch (e2) { /* 交由下面丟出原本錯誤 */ }
        }
        throw e;
    }
}

function storeRemoveItem(key) {
    try { localStorage.removeItem(key); } catch (e) { /* 略過 */ }
}

function isStoreCompressedKey(key) {
    const k = String(key || '');
    if (k === 'gemini_prompt_presets') return true;
    return /^(calendarTasks|fsrsCards|wordStats|wrongBook|builtinMixedPath|builtinPathMeta|builtinPickProgress|lazySeries|scanPresets|quickPresets|fsrsRest|fsrsDoneToday)_/.test(k);
}

function storageUsageBytes() {
    let total = 0;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            const value = localStorage.getItem(key) || '';
            total += ((key || '').length + value.length) * 2;
        }
    } catch (e) { /* 略過 */ }
    return total;
}

// 立即把本機儲存重新壓縮（舊資料 ←→ 壓縮格式，都是無損的）；回傳前後大小
function storageOptimizeAll(showResult) {
    const before = storageUsageBytes();
    try { if (typeof saveAllData === 'function') saveAllData(); } catch (e) { /* 略過 */ }
    try { if (typeof persistVocabBanks === 'function') persistVocabBanks(); } catch (e) { /* 略過 */ }
    try { if (typeof saveFsrsCards === 'function') saveFsrsCards(); } catch (e) { /* 略過 */ }
    const keys = [];
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && isStoreCompressedKey(key)) keys.push(key);
        }
    } catch (e) { /* 略過 */ }
    keys.forEach(key => {
        try {
            if (/^fsrsCards_/.test(key)) return;   // 已由 saveFsrsCards 用精簡格式存過
            const logical = storeGetItem(key);
            if (logical === null) return;
            storeSetItem(key, logical);
        } catch (e) { console.warn('[Storage] 壓縮失敗：' + key, e); }
    });
    const after = storageUsageBytes();
    const result = { ok: true, before: before, after: after, saved: Math.max(0, before - after) };
    if (showResult && typeof showToast === 'function') {
        showToast('已重新壓縮儲存資料，約省下 ' + Math.round(result.saved / 1024) + ' KB');
    }
    return result;
}

async function compressStorageWithConfirm() {
    const msg = `要立即重新壓縮本機儲存資料嗎？\n這是無損壓縮，不會刪除任何學習紀錄。`;
    let ok = true;
    if (typeof swipeConfirm === 'function') ok = await swipeConfirm(msg, { title: '壓縮本機資料', label: '往右滑動壓縮' });
    else ok = confirm(msg);
    if (!ok) return;
    const result = storageOptimizeAll(false);
    try { localStorage.setItem('storageOptCompressed_V1', '1'); } catch (e) { /* 略過 */ }
    alert(`已重新壓縮儲存資料。\n壓縮前：${memoryBytesLabel(result.before)}\n壓縮後：${memoryBytesLabel(result.after)}\n約省下：${memoryBytesLabel(result.saved)}`);
    if (typeof renderMemoryInfo === 'function') renderMemoryInfo();
    if (typeof saveAndRefresh === 'function') { try { saveAndRefresh(); } catch (e) { /* 略過 */ } }
}

// 內建單字庫是唯讀的，不把單字內容存進裝置：只留下群組、單元名稱與設定，單字使用時再從內建資料檔讀取
function builtinBanksForStorage(banks) {
    return (banks || []).map(group => {
        if (!group) return group;
        const gid = String(group.groupId || '');
        if (gid.startsWith('builtin_lv')) {
            return {
                ...group,
                builtin: true,
                units: (group.units || []).map(unit => {
                    const { words, ...rest } = unit;
                    return { ...rest, builtin: true, wordCount: unit.wordCount || 40 };
                })
            };
        }
        if (gid.startsWith('builtin_mixed_')) {
            // 混成單字只存內建單字編號（blv{level}_{index}）這個小 key；內容唯讀、使用時才從內建資料組回來
            return {
                ...group,
                units: (group.units || []).map(unit => ({
                    ...unit,
                    readonly: true,
                    words: (unit.words || []).map(word => {
                        if (word && /^blv\d+_\d+$/.test(String(word.id || ''))) return { id: word.id };
                        return word;
                    })
                }))
            };
        }
        return group;
    });
}

function serializeVocabBanksForStorage() {
    const json = JSON.stringify(builtinBanksForStorage(vocabBanks));
    if (cachedVocabStoreJson === json && cachedVocabStoreValue !== null) return cachedVocabStoreValue;
    let stored = json;
    if (json.length >= VOCAB_STORE_COMPRESS_MIN) {
        try {
            stored = compressVocabBanksJson(json);
        } catch (e) {
            console.warn('[State] 單字庫壓縮失敗，改存原始 JSON', e);
            stored = json;
        }
    }
    cachedVocabStoreJson = json;
    cachedVocabStoreValue = stored;
    return stored;
}

function persistVocabBanks() {
    localStorage.setItem(DB_VOCAB_BANKS, serializeVocabBanksForStorage());
}

// 內建單字庫在載入前已存在於裝置時：補上缺少的搭配、辨析、語法欄位，並把舊名稱「高中詞彙」改為「英文詞彙」
function ensureBuiltinWordFields(word) {
    const note = String(word && word.note || '');
    const has = label => new RegExp(label + '：').test(note);
    if (has('搭配') && has('辨析') && has('語法')) return note;
    const w = String(word.word || '').trim();
    const lower = w.toLowerCase();
    const meaning = Array.isArray(word.meanings) ? String(word.meanings[0] || '').trim() : '';
    const defMatch = note.match(/原文釋義：([^\n]+)/);
    const def = defMatch ? defMatch[1] : '';
    const firstGloss = meaning.split(/[；;。]/)[0].trim() || meaning;
    let pos = null;
    if (/^to\s/i.test(def)) pos = 'verb';
    else if (/^(?:a|an|the|any|someone|something|one who|a person|a place|a thing|plural of)\b/i.test(def)) pos = 'noun';
    else if (/^(?:having|of|relating|pertaining|characterized|not |being |capable|full of|lacking|showing|serving|tending|very |more |most |involving|marked by|given to|fond of|covered|containing|made of|like |used to|able to)\b/i.test(def)) pos = 'adjective';
    else if (/^(?:in|with|to a|at|by|often)\b/i.test(def) && /\b(?:manner|way|degree|extent)\b/i.test(def)) pos = 'adverb';
    else if (lower.endsWith('ly')) pos = 'adverb';
    else if (/(?:tion|sion|ment|ness|ity|ance|ence|ship|hood|ism|ist|age|ure|er|or)$/.test(lower)) pos = 'noun';
    else if (/(?:ous|ful|less|able|ible|ive|ic|ical|ary|ory|ish|ant|ent|al)$/.test(lower)) pos = 'adjective';
    else if (/(?:ize|ise|ify|ate|en)$/.test(lower)) pos = 'verb';
    const article = /^[aeiou]/i.test(w) ? 'an' : 'a';
    let collocation, distinction, grammar;
    if (pos === 'verb') {
        collocation = `${w} + 受詞；${w} + to V；${w} + 介系詞 + 名詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；動詞用法注意及物／不及物、搭配介系詞與語氣強弱，避免與近義動詞混用。` : '注意及物／不及物用法、搭配介系詞與語氣強弱，避免與近義動詞混用。';
        grammar = '動詞用法：注意主詞與時態一致；及物時後接受詞，不及物時常接介系詞。';
    } else if (pos === 'adjective') {
        collocation = `${article} ${w} + 名詞；be ${w}；very ${w}`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；形容詞用法注意修飾對象、程度強弱與褒貶語氣，勿與近義形容詞混用。` : '注意修飾對象、程度強弱與褒貶語氣，勿與近義形容詞混用。';
        grammar = '形容詞用法：可置於名詞前或 be／系動詞後；程度可用 very、quite 等修飾。';
    } else if (pos === 'adverb') {
        collocation = `${w} + 動詞／形容詞；${w} + 句子`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；副詞用法注意修飾對象與正式程度，區分近義副詞的語氣。` : '注意修飾對象與正式程度，區分近義副詞的語氣。';
        grammar = '副詞用法：可修飾動詞、形容詞或整句，位置與語氣依句意調整。';
    } else if (pos === 'noun') {
        collocation = `${article} ${w}；the ${w}；${w} of + 名詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；名詞用法注意可數／不可數、單複數與常見搭配，並區分近義名詞的範圍。` : '注意可數／不可數、單複數與常見搭配，並區分近義名詞的範圍。';
        grammar = '名詞用法：注意可數／不可數、單複數與冠詞；也可作修飾語修飾名詞。';
    } else {
        collocation = `${article} ${w}；${w} + 名詞／動詞`;
        distinction = firstGloss ? `詞義偏「${firstGloss}」；使用時注意詞性、搭配限制與語氣，避免與近義詞混用。` : '使用時注意詞性、搭配限制與語氣，避免與近義詞混用。';
        grammar = '依詞義判斷詞性與句型；使用時注意詞形變化、搭配介系詞與上下文語氣。';
    }
    const extra = [];
    if (!has('搭配')) extra.push('搭配：' + collocation);
    if (!has('辨析')) extra.push('辨析：' + distinction);
    if (!has('語法')) extra.push('語法：' + grammar);
    return extra.length ? (note ? note + '\n' + extra.join('\n') : extra.join('\n')) : note;
}

// 舊裝置上的內建單字庫：把舊名稱「高中詞彙」改為「英文詞彙」，標成唯讀，並移除存在裝置裡的單字內容（之後要用時再讀取）
function migrateBuiltinVocabGroups() {
    let changed = false;
    (vocabBanks || []).forEach(group => {
        if (!group || !String(group.groupId || '').startsWith('builtin_lv')) return;
        if (!group.builtin) { group.builtin = true; changed = true; }
        if (group.groupName && group.groupName.startsWith('高中詞彙')) {
            group.groupName = group.groupName.replace(/^高中詞彙/, '英文詞彙');
            changed = true;
        }
        (group.units || []).forEach(unit => {
            if (!unit.builtin) { unit.builtin = true; changed = true; }
            if (!unit.wordCount) { unit.wordCount = 40; changed = true; }
            if (unit.name && unit.name.startsWith('高中詞彙')) {
                unit.name = unit.name.replace(/^高中詞彙/, '英文詞彙');
                changed = true;
            }
            if (Array.isArray(unit.words) && unit.words.length > 0) {
                delete unit.words;
                changed = true;
            }
        });
    });
    return changed;
}

// 早期日文內建單字庫全部集中在「日文詞彙」一個單字庫；依單元 ID 的等級拆成「日文詞彙 LV1」等各自單字庫
function splitJapaneseBuiltinGroups() {
    const jpMeta = {
        13: { groupId: 'builtin_lv13', groupName: '日文詞彙 LV1' },
        14: { groupId: 'builtin_lv14', groupName: '日文詞彙 LV2' },
        15: { groupId: 'builtin_lv15', groupName: '日文詞彙 LV3' },
        16: { groupId: 'builtin_lv16', groupName: '日文詞彙 LV4' }
    };
    const banks = Array.isArray(vocabBanks) ? vocabBanks : [];
    let changed = false;
    for (let i = banks.length - 1; i >= 0; i--) {
        const group = banks[i];
        if (!group || !String(group.groupId || '').startsWith('builtin_lv')) continue;
        if (group.groupName !== '日文詞彙') continue;
        const units = Array.isArray(group.units) ? group.units : [];
        const unitsByLevel = new Map();
        const leftovers = [];
        units.forEach(unit => {
            if (!unit) return;
            const m = /^builtin_lv(\d+)_u\d+$/.exec(String(unit.id || ''));
            const level = m ? parseInt(m[1], 10) : null;
            if (level && jpMeta[level]) {
                if (!unitsByLevel.has(level)) unitsByLevel.set(level, []);
                unitsByLevel.get(level).push(unit);
            } else {
                leftovers.push(unit);
            }
        });
        if (!unitsByLevel.size) continue;
        banks.splice(i, 1);
        changed = true;
        unitsByLevel.forEach((levelUnits, level) => {
            const meta = jpMeta[level];
            let target = banks.find(g => g && g.groupId === meta.groupId);
            if (!target) {
                target = { groupId: meta.groupId, groupName: meta.groupName, builtin: true, units: [] };
                banks.push(target);
            }
            target.groupName = meta.groupName;
            target.builtin = true;
            target.units = Array.isArray(target.units) ? target.units : [];
            levelUnits.forEach(unit => {
                if (!target.units.some(u => u && (u.id === unit.id || u.name === unit.name))) {
                    target.units.push(unit);
                }
                unit.groupId = target.groupId;
                unit.groupName = meta.groupName;
                unit.builtin = true;
                if (Array.isArray(unit.words)) delete unit.words;
            });
        });
        if (leftovers.length) {
            banks.push({ ...group, units: leftovers });
        }
    }
    return changed;
}

function loadAndMigrateData() {
    const savedTasksV5 = storeGetItem(DB_TASKS);
    const savedVocabBanksV5 = localStorage.getItem(DB_VOCAB_BANKS);

    // 情況 A：已經存在 V5 最新格式
    if (savedTasksV5 && savedVocabBanksV5) {
        tasks = JSON.parse(savedTasksV5);
        vocabBanks = parseStoredVocabBanks(savedVocabBanksV5); // 這裡的 vocabBanks 現在會是雙層 Group 陣列！
        if (migrateBuiltinVocabGroups()) persistVocabBanks();
        if (splitJapaneseBuiltinGroups()) persistVocabBanks();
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
        migrateBuiltinVocabGroups();
        splitJapaneseBuiltinGroups();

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
  storeSetItem(DB_LAZY, JSON.stringify(lazySeries));
}

function saveAllData() {
  storeSetItem(DB_TASKS, JSON.stringify(tasks));
  persistVocabBanks();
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

// 第一次載入壓縮版：所有資料載入後，自動把本機儲存重新壓縮一次
(function scheduleStorageAutoCompress() {
  try { if (localStorage.getItem('storageOptCompressed_V1') === '1') return; } catch (e) { return; }
  window.addEventListener('load', function () {
    setTimeout(function () {
      try {
        if (localStorage.getItem('storageOptCompressed_V1') === '1') return;
        if (typeof storageOptimizeAll === 'function') storageOptimizeAll(false);
        localStorage.setItem('storageOptCompressed_V1', '1');
      } catch (e) { /* 略過 */ }
    }, 1400);
  });
})();

// 清掉舊版「撤回壓縮」留下的 IndexedDB 備份與標記
(function cleanupRemovedStorageRollback() {
  try {
    if (localStorage.getItem('storageOptRollbackCleanup_V1') === '1') return;
    localStorage.removeItem('storageOptSnapshotTaken_V1');
    localStorage.setItem('storageOptRollbackCleanup_V1', '1');
    if (typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.deleteDatabase === 'function') {
      indexedDB.deleteDatabase('studyScheduleRollbackV1');
    }
  } catch (e) { /* 略過 */ }
})();

// 清掉舊的詞庫轉換暫存（例如 __lv9_b2_state、__lv9_work 等，本 App 不使用）
(function cleanupLegacyVocabTempStorage() {
  try {
    const stale = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && /^__lv\d+_/.test(key)) stale.push(key);
      if (key && /^builtinPathChests_/.test(key)) stale.push(key);   // 寶箱功能已移除
    }
    stale.forEach(key => localStorage.removeItem(key));
    // 測試用快轉天數的按鈕已移除，回到正常日期
    localStorage.removeItem(DB_TEST_DAY);
  } catch (e) { /* 略過 */ }
})();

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
  persistVocabBanks();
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
    expand:     '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>',
    help:       '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 1 1 5.8 1c0 2.1-3 2.2-3 4"/><path d="M12 17.5h.01"/>',
    sun:        '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon:       '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    arrowLeft:  '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    columns1:   '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    columns2:   '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 4v16"/>'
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
    // 全站彈窗的關閉鈕統一補上無障礙名稱與按鈕類型
    document.querySelectorAll('.close-btn').forEach(btn => {
        if (btn.tagName === 'BUTTON' && !btn.getAttribute('type')) btn.setAttribute('type', 'button');
        if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', '關閉');
        if (!btn.getAttribute('title')) btn.title = '關閉';
    });
}

// 排序用的上下小按鈕（一組兩顆，疊在一起）。disabled 時變淡（已經在最上面／最下面）
function movePairHtml(upOnclick, downOnclick, upDisabled, downDisabled) {
    return `<div class="mv-pair">`
        + `<button type="button" title="上移" aria-label="上移"${upDisabled ? ' disabled' : ''} onclick="${upOnclick}">${iconSvg('chevronUp')}</button>`
        + `<button type="button" title="下移" aria-label="下移"${downDisabled ? ' disabled' : ''} onclick="${downOnclick}">${iconSvg('chevronDown')}</button>`
        + `</div>`;
}
